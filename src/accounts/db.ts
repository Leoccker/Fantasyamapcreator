// Banco das contas opcionais (node:sqlite): usuários, sessões, links de login e mapas salvos, com backup diário.
// Tudo síncrono: não pode haver await dentro de uma transação, então nenhuma requisição se intercala.
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { backup, DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { AccountApiError, type AccountErrorCode, type AccountUser, type MapSummary } from '../core/account'

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
export const LINK_MS = 15 * MINUTE
export const SESSION_MS = 30 * DAY
const SESSION_MAX_MS = 180 * DAY
export const MAX_MAPS = 50
const MAX_ACCOUNT_BYTES = 50 * 1024 * 1024
/** Com os 7 backups e a cópia em andamento, o disco (dividido com outro site) gasta até 9 vezes isto. */
const MAX_DB_BYTES = 2 * 1024 * 1024 * 1024
const KEEP_BACKUPS = 7

const STATUS: Record<AccountErrorCode, number> = {
  offline: 503,
  session: 401,
  other_user: 401,
  origin: 403,
  conflict: 409,
  deleted: 404,
  full: 409,
  too_large: 413,
  busy: 429,
  invalid: 422,
  mail: 502,
  error: 500,
}

/** Recusa prevista: a mensagem vai para quem pediu e nunca para o log. */
export class Refusal extends AccountApiError {
  constructor(
    code: AccountErrorCode,
    message: string,
    readonly status = STATUS[code],
  ) {
    super(code, message)
  }
}

/** Um mapa validado, pronto para gravar. */
export interface PackedMap {
  name: string
  submaps: number
  /** sha256 do JSON canônico. */
  sha: Uint8Array
  /** O JSON canônico em gzip. */
  data: Uint8Array
}

/** Só mudanças aditivas: o código anterior precisa funcionar com o esquema novo (rollback). */
const MIGRATIONS = [
  `CREATE TABLE users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    google_sub TEXT UNIQUE,
    created_at INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE sessions (
    token_hash BLOB PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX sessions_user ON sessions(user_id);
  CREATE TABLE login_tokens (
    token_hash BLOB PRIMARY KEY,
    email TEXT NOT NULL,
    created_at INTEGER NOT NULL, -- o link vale 15 min; a linha fica 24 h para os limites de envio
    used_at INTEGER
  ) STRICT;
  CREATE INDEX login_tokens_email ON login_tokens(email, created_at);
  CREATE INDEX login_tokens_created ON login_tokens(created_at);
  CREATE TABLE maps (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    submaps INTEGER NOT NULL,
    rev INTEGER NOT NULL,
    sha BLOB NOT NULL, -- sha256 do JSON canônico
    bytes INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    data BLOB NOT NULL, -- gzip; por último, senão ler as outras colunas percorre o blob inteiro
    PRIMARY KEY (user_id, id)
  ) STRICT;`,
]

export const sha256 = (data: string): Buffer => createHash('sha256').update(data).digest()
export const newToken = (): string => randomBytes(32).toString('base64url')

export type AccountsDb = ReturnType<typeof openDb>

/** Lança se o banco não abrir; nunca apaga nem recria um arquivo existente. */
export function openDb(dir: string, now: () => number = Date.now, maxBytes = MAX_DB_BYTES) {
  const backups = path.join(dir, 'backups')
  fs.mkdirSync(backups, { recursive: true, mode: 0o700 })
  const file = path.join(dir, 'accounts.db')
  // Sem o banco, mas com backups: alguém o moveu ou a restauração falhou. Criar um vazio esconderia a perda.
  if (!fs.statSync(file, { throwIfNoEntry: false })?.size && fs.readdirSync(backups).some((n) => n.endsWith('.db'))) {
    throw new Error('accounts.db sumiu ou está vazio, mas há backups; restaure um deles')
  }
  const db = new DatabaseSync(file, { timeout: 2000 })

  const get = <T>(sql: string, ...args: SQLInputValue[]) => db.prepare(sql).get(...args) as T | undefined
  const run = (sql: string, ...args: SQLInputValue[]) => db.prepare(sql).run(...args)

  function tx<T>(fn: () => T): T {
    db.exec('BEGIN IMMEDIATE')
    try {
      const out = fn()
      db.exec('COMMIT')
      return out
    } catch (err) {
      if (db.isTransaction) db.exec('ROLLBACK')
      throw err
    }
  }

  try {
    db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON')
    // Uma versão maior que a conhecida é aceita: é um rollback do código.
    for (let v = get<{ user_version: number }>('PRAGMA user_version')!.user_version; v < MIGRATIONS.length; v++) {
      tx(() => db.exec(`${MIGRATIONS[v]}; PRAGMA user_version=${v + 1}`))
    }
  } catch (err) {
    db.close()
    throw err
  }

  /** Apaga de fato o que foi excluído: sem isto o WAL ainda guarda as páginas antigas. */
  const checkpoint = () => db.exec('PRAGMA wal_checkpoint(TRUNCATE)')

  const session = (token: string) =>
    get<AccountUser & { created_at: number; expires_at: number }>(
      `SELECT u.id, u.email, s.created_at, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?`,
      sha256(token),
      now(),
    )

  return {
    tx,
    session,
    close: () => db.close(),

    userByEmail: (email: string) =>
      get<AccountUser & { google_sub: string | null }>('SELECT id, email, google_sub FROM users WHERE email = ?', email),
    userBySub: (sub: string) => get<AccountUser>('SELECT id, email FROM users WHERE google_sub = ?', sub),
    linkGoogle: (userId: string, sub: string) => void run('UPDATE users SET google_sub = ? WHERE id = ?', sub, userId),
    createUser(email: string, googleSub: string | null): AccountUser {
      const id = randomUUID()
      run('INSERT INTO users (id, email, google_sub, created_at) VALUES (?, ?, ?, ?)', id, email, googleSub, now())
      return { id, email }
    },
    deleteUser({ id, email }: AccountUser): void {
      tx(() => {
        // Sem o endereço, mas ainda contando no teto diário de envios.
        run("UPDATE login_tokens SET email = '', used_at = ? WHERE email = ?", now(), email)
        run('DELETE FROM users WHERE id = ?', id)
      })
      checkpoint()
    },

    startSession(userId: string): string {
      const token = newToken()
      run('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)', sha256(token), userId, now(), now() + SESSION_MS)
      return token
    },
    endSession: (token: string) => void run('DELETE FROM sessions WHERE token_hash = ?', sha256(token)),
    /** Renova no máximo uma vez por dia, até 180 dias depois do login; devolve o novo vencimento se mudou. */
    renewSession(token: string): number | null {
      const s = session(token)
      if (!s) return null
      const expires = Math.min(now() + SESSION_MS, s.created_at + SESSION_MAX_MS)
      if (expires - s.expires_at < DAY) return null
      run('UPDATE sessions SET expires_at = ? WHERE token_hash = ?', expires, sha256(token))
      return expires
    },

    linksToday: () => get<{ n: number }>('SELECT count(*) n FROM login_tokens WHERE created_at > ?', now() - DAY)!.n,
    linksLastHour: (email: string) =>
      get<{ n: number }>('SELECT count(*) n FROM login_tokens WHERE email = ? AND created_at > ?', email, now() - 60 * MINUTE)!.n,
    createLink(email: string): string {
      const token = newToken()
      run('INSERT INTO login_tokens (token_hash, email, created_at) VALUES (?, ?, ?)', sha256(token), email, now())
      return token
    },
    dropLink: (token: string) => void run('DELETE FROM login_tokens WHERE token_hash = ?', sha256(token)),
    /** E-mail de um link ainda válido, sem gastá-lo. */
    peekLink: (token: string) =>
      get<{ email: string }>(
        'SELECT email FROM login_tokens WHERE token_hash = ? AND used_at IS NULL AND created_at > ?',
        sha256(token),
        now() - LINK_MS,
      )?.email,
    useLink: (token: string) =>
      get<{ email: string }>(
        'UPDATE login_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND created_at > ? RETURNING email',
        now(),
        sha256(token),
        now() - LINK_MS,
      )?.email,

    listMaps: (userId: string) =>
      db
        .prepare('SELECT id, name, submaps, rev, bytes, updated_at updatedAt FROM maps WHERE user_id = ? ORDER BY updated_at DESC')
        .all(userId) as unknown as MapSummary[],
    getMap: (userId: string, id: string) =>
      get<{ rev: number; data: Uint8Array }>('SELECT rev, data FROM maps WHERE user_id = ? AND id = ?', userId, id),
    deleteMap: (userId: string, id: string) => void run('DELETE FROM maps WHERE user_id = ? AND id = ?', userId, id),
    /** `baseRev` 0 cria. Devolve a revisão gravada; o mesmo conteúdo devolve a atual, mesmo com base velha. */
    putMap(token: string, userId: string, id: string, baseRev: number, map: PackedMap): number {
      return tx(() => {
        // A sessão ou a conta podem ter acabado enquanto o corpo era lido.
        if (session(token)?.id !== userId) throw new Refusal('session', 'Sessão encerrada; entre de novo.')
        const row = get<{ rev: number; sha: Uint8Array; bytes: number }>('SELECT rev, sha, bytes FROM maps WHERE user_id = ? AND id = ?', userId, id)
        if (row && Buffer.compare(map.sha, row.sha) === 0) return row.rev
        if (row && row.rev !== baseRev) throw new Refusal('conflict', 'Este mapa foi alterado em outro aparelho ou aba.')
        if (!row && baseRev > 0) throw new Refusal('deleted', 'Este mapa foi excluído da conta.')

        const others = get<{ n: number; bytes: number }>(
          'SELECT count(*) n, coalesce(sum(bytes), 0) bytes FROM maps WHERE user_id = ? AND id <> ?',
          userId,
          id,
        )!
        if (!row && others.n >= MAX_MAPS) throw new Refusal('full', `Lista cheia (${MAX_MAPS} mapas). Exclua um para salvar este.`)
        if (others.bytes + map.data.length > MAX_ACCOUNT_BYTES) {
          throw new Refusal('full', 'O espaço da conta acabou. Exclua um mapa para salvar este.')
        }
        const { bytes } = get<{ bytes: number }>(
          'SELECT (page_count - freelist_count) * page_size bytes FROM pragma_page_count, pragma_freelist_count, pragma_page_size',
        )!
        // Com o banco cheio, quem já tem o mapa ainda salva edições que não o aumentam.
        const growth = map.data.length - (row?.bytes ?? 0)
        if (growth > 0 && bytes + growth > maxBytes) throw new Refusal('full', 'O servidor está sem espaço para novos mapas.', 507)

        const rev = baseRev + 1
        run(
          `INSERT INTO maps (user_id, id, name, submaps, rev, sha, bytes, created_at, updated_at, data)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (user_id, id) DO UPDATE SET name = excluded.name, submaps = excluded.submaps, rev = excluded.rev,
             sha = excluded.sha, bytes = excluded.bytes, updated_at = excluded.updated_at, data = excluded.data`,
          userId, id, map.name, map.submaps, rev, map.sha, map.data.length, now(), now(), map.data,
        )
        return rev
      })
    },

    /** Sessões e links vencidos. */
    purge(): void {
      run('DELETE FROM sessions WHERE expires_at <= ?', now())
      run('DELETE FROM login_tokens WHERE created_at <= ?', now() - DAY)
      checkpoint()
    },
    /** Uma cópia por dia em `backups/AAAA-MM-DD.db`; ficam as 7 mais novas. */
    async backup(): Promise<void> {
      // Sobra de um processo interrompido: guardaria dados além dos 7 dias.
      for (const n of fs.readdirSync(backups)) if (n.includes('.db.tmp')) fs.rmSync(path.join(backups, n))
      const file = path.join(backups, `${new Date(now()).toISOString().slice(0, 10)}.db`)
      if (fs.existsSync(file)) return
      const tmp = `${file}.tmp`
      try {
        await backup(db, tmp)
        fs.renameSync(tmp, file)
      } finally {
        fs.rmSync(tmp, { force: true })
      }
      const days = fs.readdirSync(backups).filter((n) => /^\d{4}-\d\d-\d\d\.db$/.test(n)).sort()
      for (const old of days.slice(0, -KEEP_BACKUPS)) fs.unlinkSync(path.join(backups, old))
    },
  }
}
