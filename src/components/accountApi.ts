// Chamadas da conta opcional ao servidor (mesma origem) e o vínculo desta aba com o último item aberto.
import { AccountApiError, type AccountApi, type AccountErrorCode, type AccountInfo, type AccountLink } from '../core/account'

const CODES: readonly string[] = [
  'session',
  'other_user',
  'origin',
  'conflict',
  'deleted',
  'full',
  'too_large',
  'busy',
  'invalid',
  'mail',
  'error',
] satisfies AccountErrorCode[]

const SHORT_MS = 15_000
const MAP_MS = 60_000

const offline = () => new AccountApiError('offline', 'Sem conexão com o servidor.')

interface Call {
  method?: 'POST' | 'PUT' | 'DELETE'
  userId?: string
  headers?: Record<string, string>
  body?: string | Blob
  ms?: number
}

async function call(path: string, { method, userId, headers, body, ms = SHORT_MS }: Call = {}): Promise<Response> {
  let res: Response
  try {
    res = await fetch(`/api/${path}`, {
      method,
      body,
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(userId ? { 'X-User': userId } : {}), ...headers },
      credentials: 'same-origin',
      // o site usa no-referrer, que apagaria o Origin conferido pelo servidor
      referrerPolicy: 'same-origin',
      cache: 'no-store',
      signal: AbortSignal.timeout(ms),
    })
  } catch {
    throw offline()
  }
  if (res.ok) return res
  const raw = (await res.json().catch(() => null)) as { code?: unknown; error?: unknown } | null
  const message = typeof raw?.error === 'string' ? raw.error : `Erro ${res.status} no servidor.`
  if (typeof raw?.code === 'string' && CODES.includes(raw.code)) throw new AccountApiError(raw.code as AccountErrorCode, message)
  // sem código: quem respondeu foi o proxy
  if (res.status === 413) throw new AccountApiError('too_large', message)
  if (res.status === 429) throw new AccountApiError('busy', message)
  if (res.status >= 500) throw offline()
  throw new AccountApiError('error', message)
}

/** Corpo cortado no meio ou que não é da API conta como falta de resposta. */
async function json<T>(res: Response, valid: (v: T) => boolean): Promise<T> {
  const value = (await res.json().catch(() => null)) as T | null
  if (value === null || !valid(value)) throw offline()
  return value
}

const isRev = (n: unknown): n is number => Number.isInteger(n) && (n as number) > 0
const mapPath = (itemId: string) => `maps/${encodeURIComponent(itemId)}`

export const accountApi: AccountApi = {
  async me() {
    const res = await call('me')
    const text = await res.text().catch(() => {
      throw offline()
    })
    try {
      const info = JSON.parse(text) as AccountInfo
      if (typeof info?.enabled === 'boolean') return info
    } catch {
      // antes de o proxy conhecer /api, quem responde é o index.html
    }
    return { enabled: false, google: false, email: false, user: null }
  },
  async sendLink(email) {
    await call('auth/email', { method: 'POST', body: JSON.stringify({ email }) })
  },
  async logout() {
    await call('auth/logout', { method: 'POST', body: '{}' })
  },
  async deleteAccount(userId) {
    await call('account', { method: 'DELETE', userId })
  },
  async list(userId) {
    return json(await call('maps', { userId }), (v) => Array.isArray(v.maps))
  },
  async load(userId, itemId) {
    const res = await call(mapPath(itemId), { userId, ms: MAP_MS })
    const rev = Number(res.headers.get('X-Rev'))
    if (!isRev(rev)) throw offline()
    return { doc: await json(res, () => true), rev }
  },
  async save(userId, itemId, doc, baseRev) {
    const gzip = new Blob([JSON.stringify(doc)]).stream().pipeThrough(new CompressionStream('gzip'))
    const res = await call(mapPath(itemId), {
      method: 'PUT',
      userId,
      headers: { 'Content-Encoding': 'gzip', 'X-Base-Rev': String(baseRev) },
      body: await new Response(gzip).blob(),
      ms: MAP_MS,
    })
    const { rev } = await json<{ rev: number }>(res, (v) => isRev(v.rev))
    return { rev }
  },
  async remove(userId, itemId) {
    await call(mapPath(itemId), { method: 'DELETE', userId })
  },
}

const LINK_KEY = 'fmc.account.link'

/** O da aba; numa aba nova, o último gravado por qualquer uma. */
export function readLink(): AccountLink | null {
  try {
    const link = JSON.parse(sessionStorage.getItem(LINK_KEY) ?? localStorage.getItem(LINK_KEY) ?? 'null') as AccountLink | null
    return typeof link?.userId === 'string' && typeof link.itemId === 'string' ? { userId: link.userId, itemId: link.itemId } : null
  } catch {
    return null
  }
}

export function writeLink(link: AccountLink | null): void {
  // grava também o null: apagar faria a aba cair no link deixado por outra
  for (const storage of ['sessionStorage', 'localStorage'] as const) {
    try {
      window[storage].setItem(LINK_KEY, JSON.stringify(link))
    } catch {
      try {
        window[storage].removeItem(LINK_KEY) // cheio: melhor sem link do que com o do mapa anterior
      } catch {
        // bloqueado: a aba só não reabre o item sozinha
      }
    }
  }
}
