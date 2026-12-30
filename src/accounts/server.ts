#!/usr/bin/env node
// Serviço das contas opcionais ("Meus mapas"): /api/* atrás do Caddy, separado do MCP anônimo.
import { fork } from 'node:child_process'
import fs from 'node:fs'
import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import zlib from 'node:zlib'
import type { AccountErrorCode, AccountInfo, AccountUser, MapList } from '../core/account'
import { parseMapDoc, toMapDoc } from '../core/mapDoc'
import type { SubmapTree } from '../core/submapTree'
import { clientIp, createQueue, minuteWindow, readBody, sendJson } from '../mcp/net'
import { BACK_LINK, createAuth, createCookies, escapeHtml, isLocal, resendMailer, sendPage, type GoogleClient, type SendLink } from './auth'
import { MAX_MAPS, openDb, Refusal, sha256, type AccountsDb, type PackedMap } from './db'

const gzip = promisify(zlib.gzip)
const gunzip = promisify<zlib.InputType, zlib.ZlibOptions, Buffer>(zlib.gunzip)

/** Abaixo do `max_size` do Caddy: quem recusa é este serviço, com o motivo em JSON. */
export const MAX_GZIP = 4 * 1024 * 1024
const MAX_JSON = 16 * 1024 * 1024
/** Objetos e listas num documento: milhões deles caberiam em poucos KB de gzip e esgotariam a memória no JSON.parse. */
const MAX_NODES = 1_000_000
/** Envios (lidos ou na fila) e, à parte, downloads ao mesmo tempo: cada um segura até 4 MB. Com 32, o pior caso passava do MemoryMax. */
const MAX_TRANSFERS = 16
const MAX_TRANSFERS_PER_USER = 4
/** Prazo para o cliente ler um mapa inteiro; é o mesmo em que o editor desiste. */
export const DOWNLOAD_MS = 60_000
const TEN_MIN = 10 * 60_000

export interface AccountsConfig {
  port: number
  /** Origem pública do site, sem barra no fim. */
  publicUrl: string
  /** Pasta do banco; null = contas desligadas. */
  stateDir: string | null
  google: GoogleClient | null
  /** null = entrar por e-mail desligado. */
  sendLink: SendLink | null
}

export function configFromEnv(env: NodeJS.ProcessEnv = process.env): AccountsConfig {
  const secret = (name: string): string => {
    if (!env.CREDENTIALS_DIRECTORY) return ''
    try {
      return fs.readFileSync(path.join(env.CREDENTIALS_DIRECTORY, name), 'utf8').trim()
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') log(`segredo ${name}`, err)
      return ''
    }
  }
  const publicUrl = new URL(env.FABLEMAP_PUBLIC_URL || 'https://fablemap.app').origin
  const [id, googleSecret, resend] = ['google_client_id', 'google_client_secret', 'resend_api_key'].map(secret)
  const devMail = env.FABLEMAP_DEV_MAIL === 'console' && isLocal(publicUrl)
  return {
    port: Number(env.FABLEMAP_ACCOUNTS_PORT) || 8788,
    publicUrl,
    stateDir: env.STATE_DIRECTORY || null,
    google: id && googleSecret ? { id, secret: googleSecret } : null,
    sendLink: devMail
      ? async (_email, link) => console.error(`[fablemap-accounts] link de acesso: ${link}`)
      : resend
        ? resendMailer(resend, env.FABLEMAP_MAIL_FROM || 'Fablemap <entrar@mail.fablemap.app>')
        : null,
  }
}

/** Só o tipo de operação e a mensagem: nunca e-mail, corpo, cookie, token ou query. */
function log(what: string, err: unknown): void {
  console.error(`[fablemap-accounts] ${what}: ${err instanceof Error ? err.message : 'erro'}`)
}

const MAP_PATH = /^\/api\/maps\/(map-[a-z0-9]{1,32})$/
/** Abertas pelo navegador em outra aba: os erros também são páginas. */
const PAGE_PATH = /^\/api\/auth\/(google(\/callback)?|email\/confirm)$/

/** Valida o documento recebido e devolve a forma canônica (o cliente pode ordenar as chaves de outro jeito). */
export async function packMap(body: Uint8Array): Promise<PackedMap> {
  let json: Buffer
  try {
    json = await gunzip(body, { maxOutputLength: MAX_JSON })
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') throw new Refusal('too_large', 'Mapa grande demais para a conta.')
    throw new Refusal('invalid', 'Mapa inválido.')
  }
  let nodes = 0
  for (let i = 0; i < json.length; i++) if (json[i] === 0x5b || json[i] === 0x7b) nodes++
  if (nodes > MAX_NODES) throw new Refusal('too_large', 'Mapa grande demais para a conta.')
  let tree: SubmapTree
  try {
    tree = parseMapDoc(JSON.parse(json.toString()))
  } catch {
    throw new Refusal('invalid', 'Mapa inválido.')
  }
  const canonical = JSON.stringify(toMapDoc(tree))
  return {
    name: tree.nodes[tree.rootId].label.slice(0, 200),
    submaps: Object.keys(tree.nodes).length - 1,
    sha: sha256(canonical),
    data: await gzip(canonical),
  }
}

/**
 * packMap num processo que vive só para um envio: o pior documento ocupa a CPU por mais de meio segundo, e a memória
 * volta inteira ao sistema no fim (com worker_threads ela crescia a cada envio, e NODE_OPTIONS vencia resourceLimits).
 * Só funciona no bundle, que é um arquivo único. Num deploy, o pai antigo cria filhos do arquivo novo até reiniciar:
 * a mensagem trocada (corpo → PackedMap ou recusa) tem de continuar compatível.
 */
function packInChild(body: Uint8Array): Promise<PackedMap> {
  return new Promise((resolve, reject) => {
    const child = fork(fileURLToPath(import.meta.url), ['pack'], {
      env: {},
      execArgv: ['--max-old-space-size=192', '--max-semi-space-size=8'],
      serialization: 'advanced',
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      timeout: 15_000,
    })
    child.once('message', (out: PackedMap | { code: AccountErrorCode; message: string }) =>
      'code' in out ? reject(new Refusal(out.code, out.message)) : resolve(out),
    )
    child.on('error', reject)
    // Sem efeito se já respondeu. SIGABRT é o V8 sem memória.
    child.once('exit', (code, signal) =>
      reject(signal === 'SIGABRT' ? new Refusal('too_large', 'Mapa grande demais para a conta.') : new Error(`validação interrompida (${signal ?? code})`)),
    )
    child.send(body)
  })
}

interface AppDeps {
  now?: () => number
  fetch?: typeof fetch
  pack?: typeof packMap
  backup?: (db: AccountsDb) => Promise<void> // injetável só para o teste segurar o backup e provar que o drain espera
}

/** Vagas para transferências; `take` devolve a função que libera a vaga. */
function createSlots() {
  const users: string[] = []
  return {
    take(userId: string): () => void {
      if (users.length >= MAX_TRANSFERS || users.filter((u) => u === userId).length >= MAX_TRANSFERS_PER_USER) {
        throw new Refusal('busy', 'Servidor ocupado; tente novamente em instantes.', 503)
      }
      users.push(userId)
      return () => void users.splice(users.indexOf(userId), 1)
    },
  }
}

export function createAccountsApp(cfg: AccountsConfig, { now = Date.now, fetch: fetchFn = fetch, pack = packMap, backup = (d) => d.backup() }: AppDeps = {}) {
  const cookies = createCookies(cfg.publicUrl)

  let db: AccountsDb | null = null
  let dbFailed = false
  if (cfg.stateDir && (cfg.google || cfg.sendLink)) {
    try {
      db = openDb(cfg.stateDir, now)
    } catch (err) {
      dbFailed = true
      log('banco não abriu; contas desligadas', err)
    }
  }
  const auth = db && createAuth({ ...cfg, db, cookies, now, fetch: fetchFn, log })

  const newLimits = () => ({
    requests: minuteWindow(120, now),
    links: minuteWindow(5, now, TEN_MIN),
    // o teto de envios do dia é de todos: um endereço só não pode gastá-lo
    linksToday: minuteWindow(15, now, 24 * 60 * 60_000),
    logins: minuteWindow(20, now, TEN_MIN),
  })
  const ipLimits = new Map<string, ReturnType<typeof newLimits>>()
  const saves = new Map<string, ReturnType<typeof minuteWindow>>()
  const uploads = createSlots()
  const downloads = createSlots()
  const enqueue = createQueue(Infinity) // quem limita a espera são as vagas de envio

  function count(window: ReturnType<typeof minuteWindow>): void {
    if (window.full()) throw new Refusal('busy', 'Muitas requisições; aguarde um pouco.')
    window.hit()
  }

  function requireOrigin(req: IncomingMessage): void {
    if (req.headers.origin !== cfg.publicUrl) throw new Refusal('origin', 'Origem não permitida. Abra o Fablemap neste navegador e tente de novo.')
  }

  function requireType(req: IncomingMessage, type: string): void {
    if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== type) throw new Refusal('invalid', 'Tipo de conteúdo não aceito.', 415)
  }

  /** Dono do cookie; `X-User` acusa uma aba que ficou aberta com outra conta. */
  function requireUser(req: IncomingMessage, store: AccountsDb): { user: AccountUser; token: string } {
    const token = cookies.read(req, 'fm_session')
    const user = token && store.session(token)
    if (!user) throw new Refusal('session', 'Entre na conta para continuar.')
    if (req.headers['x-user'] !== user.id) throw new Refusal('other_user', 'Este navegador entrou com outra conta.')
    return { user, token }
  }

  function me(req: IncomingMessage, res: ServerResponse): void {
    const token = db && cookies.read(req, 'fm_session')
    const user = token && db!.session(token)
    const expires = user && db!.renewSession(token)
    if (expires) cookies.set(res, 'fm_session', token, expires - now())
    const info: AccountInfo = {
      enabled: !!db,
      google: !!db && !!cfg.google,
      email: !!db && !!cfg.sendLink,
      user: user ? { id: user.id, email: user.email } : null,
    }
    sendJson(res, 200, info)
  }

  async function putMap(req: IncomingMessage, res: ServerResponse, store: AccountsDb, id: string): Promise<void> {
    const { user, token } = requireUser(req, store)
    requireOrigin(req)
    let window = saves.get(user.id)
    if (!window) saves.set(user.id, (window = minuteWindow(30, now)))
    count(window)
    requireType(req, 'application/json')
    if (req.headers['content-encoding'] !== 'gzip') throw new Refusal('invalid', 'O mapa precisa vir em gzip.', 415)
    const base = req.headers['x-base-rev']
    if (typeof base !== 'string' || !/^\d{1,15}$/.test(base)) throw new Refusal('invalid', 'X-Base-Rev inválido.', 400)
    if (Number(req.headers['content-length']) > MAX_GZIP) throw new Refusal('too_large', 'Mapa grande demais para a conta.')
    const release = uploads.take(user.id)
    try {
      const body = await readBody(req, MAX_GZIP).catch((err: unknown) => {
        if ((err as NodeJS.ErrnoException).code === 'BODY_TOO_LARGE') throw new Refusal('too_large', 'Mapa grande demais para a conta.')
        throw new Refusal('error', 'Envio interrompido; tente de novo.', 500) // transitório: o cliente reenvia
      })
      const rev = await enqueue(async () => store.putMap(token, user.id, id, Number(base), await pack(body)))
      sendJson(res, 200, { rev })
    } finally {
      release()
    }
  }

  function getMap(req: IncomingMessage, res: ServerResponse, store: AccountsDb, id: string): void {
    const { user } = requireUser(req, store)
    // Antes de ler o mapa: um cliente que não lê a resposta a mantém na memória.
    const release = downloads.take(user.id)
    const deadline = setTimeout(() => res.destroy(), DOWNLOAD_MS)
    res.once('close', () => {
      clearTimeout(deadline)
      release()
    })
    const map = store.getMap(user.id, id)
    if (!map) throw new Refusal('deleted', 'Este mapa não está mais na conta.')
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Encoding': 'gzip',
      'Content-Length': map.data.length,
      'Cache-Control': 'no-store',
      'X-Rev': map.rev,
    })
    res.end(map.data)
  }

  async function handle(req: IncomingMessage, res: ServerResponse, pathname: string, query: URLSearchParams): Promise<void> {
    const ip = clientIp(req)
    let limits = ipLimits.get(ip)
    if (!limits) ipLimits.set(ip, (limits = newLimits()))
    count(limits.requests)

    const route = `${req.method} ${pathname}`
    if (route === 'GET /api/me') return me(req, res)
    if (!db || !auth) throw new Refusal('error', 'As contas estão desligadas neste servidor.', 503)

    switch (route) {
      case 'GET /api/auth/google':
        count(limits.logins)
        return auth.startGoogle(res)
      case 'GET /api/auth/google/callback':
        count(limits.logins)
        return auth.googleCallback(req, res, query)
      case 'POST /api/auth/email':
        requireOrigin(req)
        requireType(req, 'application/json')
        count(limits.links)
        count(limits.linksToday)
        return auth.requestLink(req, res)
      case 'GET /api/auth/email/confirm':
        return auth.confirmPage(res, query.get('token') ?? '')
      case 'POST /api/auth/email/confirm':
        requireOrigin(req)
        requireType(req, 'application/x-www-form-urlencoded')
        count(limits.logins)
        return auth.confirm(req, res)
      case 'POST /api/auth/logout': {
        requireOrigin(req)
        const token = cookies.read(req, 'fm_session')
        if (token) db.endSession(token)
        cookies.set(res, 'fm_session', '', 0)
        return void res.writeHead(204).end()
      }
      case 'DELETE /api/account': {
        const { user } = requireUser(req, db)
        requireOrigin(req)
        db.deleteUser(user)
        cookies.set(res, 'fm_session', '', 0)
        return void res.writeHead(204).end()
      }
      case 'GET /api/maps': {
        const list: MapList = { maps: db.listMaps(requireUser(req, db).user.id), maxMaps: MAX_MAPS }
        return sendJson(res, 200, list)
      }
    }

    const id = MAP_PATH.exec(pathname)?.[1]
    if (id && req.method === 'PUT') return putMap(req, res, db, id)
    if (id && req.method === 'GET') return getMap(req, res, db, id)
    if (id && req.method === 'DELETE') {
      const { user } = requireUser(req, db)
      requireOrigin(req)
      db.deleteMap(user.id, id)
      return void res.writeHead(204).end()
    }
    throw new Refusal('error', 'Endpoint não encontrado.', 404)
  }

  let pending = 0
  const server = http.createServer((req, res) => {
    pending++
    res.once('close', () => pending--)
    res.setHeader('X-Content-Type-Options', 'nosniff')
    const [pathname, query = ''] = (req.url ?? '/').split('?', 2)
    handle(req, res, pathname, new URLSearchParams(query)).catch((err: unknown) => {
      if (!(err instanceof Refusal)) log(`${req.method} ${MAP_PATH.test(pathname) ? '/api/maps/:id' : pathname}`, err)
      if (res.headersSent) return void res.end()
      const { status, code, message } = err instanceof Refusal ? err : new Refusal('error', 'Erro interno. Tente de novo em instantes.')
      if (code === 'busy') res.setHeader('Retry-After', '30')
      if (PAGE_PATH.test(pathname)) sendPage(res, status, 'Não foi possível entrar', `<p>${escapeHtml(message)}</p>${BACK_LINK}`)
      else sendJson(res, status, { ok: false, code, error: message })
    })
  })
  server.headersTimeout = 20_000
  server.requestTimeout = 60_000
  server.maxConnections = 512

  let nextUpkeep = 0
  let upkeep: Promise<void> | null = null // limpeza/backup em andamento; o drain espera antes de fechar o banco
  /** Esquece contadores sem uso e, uma vez por hora, limpa o que venceu e confere o backup do dia. */
  async function sweep(): Promise<void> {
    for (const [ip, l] of ipLimits) if (Object.values(l).every((window) => window.idle())) ipLimits.delete(ip)
    for (const [user, window] of saves) if (window.idle()) saves.delete(user)
    if (!db || now() < nextUpkeep) return
    nextUpkeep = now() + 60 * 60_000
    const job = (async () => {
      try {
        db!.purge()
        await backup(db!)
      } catch (err) {
        log('limpeza e backup', err)
      }
    })()
    upkeep = job
    await job
    if (upkeep === job) upkeep = null
  }

  /** Para de aceitar conexões, espera as requisições em andamento e fecha o banco. */
  async function drain(maxMs: number): Promise<void> {
    net.Server.prototype.close.call(server) // o close() do http derrubaria conexões que ainda não enviaram a chamada
    const deadline = Date.now() + maxMs
    // A primeira espera dá tempo de ler a chamada de uma conexão que acabou de entrar.
    do await new Promise((r) => setTimeout(r, 50))
    while ((pending > 0 || upkeep) && Date.now() < deadline)
    db?.close()
    db = null
  }

  return { server, sweep, drain, dbFailed }
}

async function main(): Promise<void> {
  const cfg = configFromEnv()
  const app = createAccountsApp(cfg, { pack: packInChild })
  if (app.dbFailed) process.exit(1) // o motivo já está no log; o systemd tenta de novo
  void app.sweep()
  setInterval(() => void app.sweep(), 60_000).unref()
  const shutdown = async () => {
    await app.drain(20_000)
    process.exit(0)
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
  // Em produção o socket é do systemd (descritor 3): num reinício, as conexões esperam na fila em vez de falhar.
  app.server.listen(Number(process.env.LISTEN_FDS) > 0 ? { fd: 3 } : { port: cfg.port, host: '127.0.0.1' }, () => {
    console.error(`[fablemap-accounts] ouvindo em ${JSON.stringify(app.server.address())} (público: ${cfg.publicUrl})`)
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === 'pack') {
    process.once('message', (body: Uint8Array) => {
      void packMap(body)
        .catch((err: unknown) => {
          if (!(err instanceof Refusal)) throw err
          return { code: err.code, message: err.message }
        })
        .then((out) => process.send!(out, () => process.disconnect!()))
    })
  } else {
    main().catch((err) => {
      log('erro fatal', err)
      process.exit(1)
    })
  }
}
