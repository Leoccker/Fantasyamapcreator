// HTTP helpers shared by the hosted MCP, the live bridge and the accounts service.
import type { IncomingMessage, ServerResponse } from 'node:http'

const MAX_BODY_BYTES = 20 * 1024 * 1024 // 20 MB safety cap for huge maps + custom icons

/**
 * Fila global: uma operação pesada por vez no processo inteiro.
 * shortcut: CPU síncrona não é preemptiva (um generate_world trava o event loop); mover para worker_threads se o lag p95 passar de ~1 s.
 */
export function createQueue(maxWaiting: number): <T>(fn: () => Promise<T>) => Promise<T> {
  let busy = false
  const waiters: (() => void)[] = []
  return async function run<T>(fn: () => Promise<T>): Promise<T> {
    if (busy) {
      if (waiters.length >= maxWaiting) throw new Error('Servidor ocupado; tente novamente em instantes.')
      await new Promise<void>((resolve) => waiters.push(resolve)) // a vaga é repassada direto: `busy` continua true
    } else {
      busy = true
    }
    try {
      return await fn()
    } finally {
      const next = waiters.shift()
      if (next) next()
      else busy = false
    }
  }
}

/** Janela deslizante (1 minuto por padrão). */
export function minuteWindow(limit: number, now: () => number, ms = 60_000) {
  const hits: number[] = []
  const prune = () => {
    const cutoff = now() - ms
    while (hits.length && hits[0] <= cutoff) hits.shift()
  }
  return {
    full: () => (prune(), hits.length >= limit),
    hit: () => void hits.push(now()),
    idle: () => (prune(), hits.length === 0),
  }
}

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

/** Agrupa IPv6 pelo /64 (um cliente costuma ter o /64 inteiro); IPv4 e IPv4-mapeado ficam como estão. */
export function ipKey(ip: string): string {
  const addr = ip.split('%')[0]
  if (!addr.includes(':')) return addr
  if (/^::ffff:\d+\.\d+\.\d+\.\d+$/i.test(addr)) return addr.slice(7)
  const [head, tail] = addr.split('::')
  const h = head ? head.split(':') : []
  const t = tail !== undefined && tail !== '' ? tail.split(':') : []
  const groups = [...h, ...Array<string>(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t]
  return `${groups.slice(0, 4).map((g) => parseInt(g || '0', 16).toString(16)).join(':')}::/64`
}

/** IP do visitante: X-Forwarded-For só vale quando a conexão vem do Caddy local, por loopback ou socket Unix (sem endereço); ele sobrescreve o cabeçalho. */
export function clientIp(req: IncomingMessage): string {
  const peer = req.socket.remoteAddress ?? ''
  const xff = req.headers['x-forwarded-for']
  if ((!peer || LOOPBACK.has(peer)) && typeof xff === 'string' && xff.trim()) {
    return ipKey(xff.split(',').pop()!.trim())
  }
  return ipKey(peer)
}

export function sendJson(res: ServerResponse, status: number, data: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers })
  res.end(JSON.stringify(data))
}

export function readBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    let aborted = false
    req.on('data', (chunk: Buffer) => {
      if (aborted) return
      size += chunk.length
      if (size > maxBytes) {
        aborted = true
        const limitLabel = maxBytes >= 1024 * 1024 ? `${Math.round(maxBytes / (1024 * 1024))} MB` : `${Math.round(maxBytes / 1024)} KB`
        const err: NodeJS.ErrnoException = new Error(`Corpo da requisição excedeu o limite permitido (${limitLabel}).`)
        err.code = 'BODY_TOO_LARGE' // distingue do stream interrompido, que é transitório
        reject(err)
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (!aborted) resolve(Buffer.concat(chunks))
    })
    req.on('error', (err) => {
      if (!aborted) reject(err)
    })
  })
}

export async function readJsonBody(req: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<unknown> {
  const text = (await readBody(req, maxBytes)).toString('utf8')
  try {
    return text ? JSON.parse(text) : {}
  } catch {
    throw new Error('JSON inválido no corpo da requisição.')
  }
}
