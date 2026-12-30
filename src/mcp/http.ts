#!/usr/bin/env node
// Hosted entrypoint: Streamable HTTP MCP for anonymous visitors plus per-session live-preview, served on 127.0.0.1 behind Caddy.
import { randomBytes, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js'
import { readJsonBody, sendJson, type LiveBridge } from './liveBridge'
import { createMapMcpServer } from './server'
import { MapSession, type SessionSnapshot } from './session'

export interface HttpConfig {
  port: number
  /** Origem pública do site (editor + MCP), ex.: https://fablemap.app */
  publicUrl: string
  maxSessions: number
  perIp: number
  idleMs: number
  callsPerMin: number
  callsPerMinPerIp: number
  /** Todas as requisições HTTP (MCP + live-preview) por IP por minuto. */
  requestsPerMinPerIp: number
  /** Novas sessões (initialize) por IP por minuto. */
  initsPerMinPerIp: number
  maxBodyBytes: number
  historyLimit: number
  /** Mapas (raiz + submapas) por sessão. */
  maxMaps: number
  /** Operações pesadas aguardando na fila global antes de recusar com "servidor ocupado". */
  maxWaiting: number
  /** Pasta onde as sessões esperam um reinício (o systemd define RUNTIME_DIRECTORY); null = perdem-se. */
  stateDir: string | null
}

/** Um `initialize` real tem poucos KB; sem sessão válida não há motivo para aceitar corpos grandes. */
const MAX_PRE_SESSION_BODY = 64 * 1024

export function configFromEnv(env: NodeJS.ProcessEnv = process.env): HttpConfig {
  const int = (name: string, fallback: number) => {
    const n = Number(env[name])
    return Number.isInteger(n) && n > 0 ? n : fallback
  }
  return {
    port: int('MAP_MCP_HTTP_PORT', 8787),
    publicUrl: (env.MAP_MCP_PUBLIC_URL || 'https://fablemap.app').replace(/\/+$/, ''),
    maxSessions: int('MAP_MCP_MAX_SESSIONS', 30),
    perIp: int('MAP_MCP_PER_IP', 3),
    idleMs: int('MAP_MCP_IDLE_MIN', 30) * 60_000,
    callsPerMin: int('MAP_MCP_CALLS_PER_MIN', 60),
    callsPerMinPerIp: int('MAP_MCP_CALLS_PER_MIN_PER_IP', 120),
    requestsPerMinPerIp: int('MAP_MCP_REQUESTS_PER_MIN_PER_IP', 600),
    initsPerMinPerIp: int('MAP_MCP_INITS_PER_MIN_PER_IP', 10),
    maxBodyBytes: int('MAP_MCP_MAX_BODY_MB', 12) * 1024 * 1024,
    historyLimit: int('MAP_MCP_HISTORY', 10),
    maxMaps: int('MAP_MCP_MAX_MAPS', 10),
    maxWaiting: int('MAP_MCP_MAX_WAITING', 8),
    stateDir: env.RUNTIME_DIRECTORY || null,
  }
}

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

type Window = ReturnType<typeof minuteWindow>

/** Janela deslizante de 1 minuto. */
function minuteWindow(limit: number, now: () => number) {
  const hits: number[] = []
  const prune = () => {
    const cutoff = now() - 60_000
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

/** IP do visitante: X-Forwarded-For só vale quando a conexão vem do Caddy local (ele sobrescreve o cabeçalho). */
export function clientIp(req: IncomingMessage): string {
  const peer = req.socket.remoteAddress ?? ''
  const xff = req.headers['x-forwarded-for']
  if (LOOPBACK.has(peer) && typeof xff === 'string' && xff.trim()) {
    return ipKey(xff.split(',').pop()!.trim())
  }
  return ipKey(peer)
}

interface Entry {
  id?: string
  key: string
  ip: string
  last: number
  closed: boolean
  transport: StreamableHTTPServerTransport
  bridge: LiveBridge
  session: MapSession
}

/** Um arquivo por sessão em `stateDir`. */
interface SavedSession {
  id: string
  key: string
  ip: string
  last: number
  token: string
  session: SessionSnapshot
}

/**
 * Deixa o transporte como se o `initialize` já tivesse acontecido, para o cliente seguir com o id que tem.
 * O SDK não oferece isso; o teste de reinício em http.test.ts acusa se uma versão nova mudar esses campos.
 */
function resumeTransport(transport: StreamableHTTPServerTransport, id: string): void {
  const inner = (transport as unknown as { _webStandardTransport: { sessionId?: string; _initialized: boolean } })._webStandardTransport
  inner.sessionId = id
  inner._initialized = true
}

function rpcError(res: ServerResponse, status: number, message: string, headers?: Record<string, string>): void {
  sendJson(res, status, { jsonrpc: '2.0', error: { code: -32000, message }, id: null }, headers)
}

/** Streams SSE de longa duração: só acabam com o processo, então o reinício não espera por eles. */
const STREAM_URL = /^\/(mcp|mcp-live\/[^/?]+\/events)(\?|$)/
const LIVE_PATH = /^\/mcp-live\/([A-Za-z0-9_-]{16,64})(\/[a-z]+)$/

export function createHttpApp(cfg: HttpConfig, now: () => number = Date.now) {
  const entries = new Set<Entry>()
  const byId = new Map<string, Entry>()
  const byKey = new Map<string, Entry>()
  const ipLimits = new Map<string, { calls: Window; requests: Window; inits: Window }>()
  const run = createQueue(cfg.maxWaiting)

  function limitsFor(ip: string) {
    let lim = ipLimits.get(ip)
    if (!lim) {
      lim = {
        calls: minuteWindow(cfg.callsPerMinPerIp, now),
        requests: minuteWindow(cfg.requestsPerMinPerIp, now),
        inits: minuteWindow(cfg.initsPerMinPerIp, now),
      }
      ipLimits.set(ip, lim)
    }
    return lim
  }

  async function dispose(e: Entry): Promise<void> {
    if (e.closed) return
    e.closed = true
    entries.delete(e)
    byKey.delete(e.key)
    if (e.id) byId.delete(e.id)
    await e.bridge.stop()
    await e.transport.close().catch(() => {})
  }

  async function createSession(req: IncomingMessage, res: ServerResponse, body: unknown, ip: string): Promise<void> {
    if (entries.size >= cfg.maxSessions) {
      return rpcError(res, 503, 'Servidor cheio; tente novamente em alguns minutos.', { 'Retry-After': '60' })
    }
    let fromIp = 0
    for (const other of entries) if (other.ip === ip) fromIp++
    if (fromIp >= cfg.perIp) {
      return rpcError(res, 429, `Limite de ${cfg.perIp} sessões simultâneas por IP; feche uma conexão antes de abrir outra.`)
    }
    const lim = limitsFor(ip)
    if (lim.inits.full()) return rpcError(res, 429, 'Muitas conexões novas em pouco tempo; aguarde um minuto.')
    lim.inits.hit()

    const { e, mcp } = openEntry(ip)
    try {
      await mcp.connect(e.transport)
      await e.transport.handleRequest(req, res, body)
    } catch (err) {
      await dispose(e)
      if (!res.headersSent) rpcError(res, 500, err instanceof Error ? err.message : 'Erro interno.')
      return
    }
    if (!e.id) await dispose(e) // initialize recusado pelo transporte: não ocupa vaga
  }

  /** Cria a sessão (ou recria uma salva) e já a registra, então inicializações concorrentes contam nos limites. */
  function openEntry(ip: string, saved?: SavedSession) {
    const lim = limitsFor(ip)
    const calls = minuteWindow(cfg.callsPerMin, now)
    const key = saved?.key ?? randomBytes(18).toString('base64url')
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id) => {
        e.id = id
        byId.set(id, e)
      },
    })
    const { server: mcp, session, liveBridge } = createMapMcpServer({
      session: saved && MapSession.restore(saved.session, cfg.historyLimit, cfg.maxMaps),
      remote: {
        publicUrl: cfg.publicUrl,
        mount: `/mcp-live/${key}`,
        token: saved?.token,
        historyLimit: cfg.historyLimit,
        maxMaps: cfg.maxMaps,
        run,
        allowCall: () => {
          if (calls.full() || lim.calls.full()) return false
          calls.hit()
          lim.calls.hit()
          return true
        },
      },
    })
    const e: Entry = { id: saved?.id, key, ip, last: saved?.last ?? now(), closed: false, transport, bridge: liveBridge, session }
    if (saved) {
      resumeTransport(transport, saved.id)
      byId.set(saved.id, e)
    }
    entries.add(e)
    byKey.set(key, e)
    transport.onclose = () => void dispose(e)
    return { e, mcp }
  }

  /** Síncrono de propósito: nenhuma edição entra entre salvar e encerrar o processo. */
  function saveSessions(dir: string): void {
    for (const { id, key, ip, last, bridge, session } of entries) {
      const token = bridge.status().token
      if (!id || !token) continue
      try {
        const saved: SavedSession = { id, key, ip, last, token, session: session.snapshot() }
        fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify(saved), { mode: 0o600 })
      } catch (err) {
        console.error('[fantasy-map-creator-http] sessão não salva:', err)
      }
    }
  }

  async function restoreSessions(dir: string): Promise<void> {
    for (const name of fs.readdirSync(dir).filter((n) => n.endsWith('.json'))) {
      const file = path.join(dir, name)
      let e: Entry | undefined
      try {
        const raw = fs.readFileSync(file, 'utf8')
        fs.unlinkSync(file) // antes de interpretar: um arquivo ruim não pode derrubar o serviço em laço
        const saved = JSON.parse(raw) as SavedSession
        if (now() - saved.last > cfg.idleMs) continue
        const opened = openEntry(saved.ip, saved)
        e = opened.e
        await opened.mcp.connect(e.transport)
      } catch (err) {
        if (e) await dispose(e) // não ocupa vaga
        console.error('[fantasy-map-creator-http] sessão não restaurada:', err)
      }
    }
  }

  async function handleMcp(req: IncomingMessage, res: ServerResponse, ip: string): Promise<void> {
    const sid = req.headers['mcp-session-id']
    const e = typeof sid === 'string' ? byId.get(sid) : undefined
    if (typeof sid === 'string' && !e) return rpcError(res, 404, 'Sessão MCP não encontrada ou expirada; reconecte.')

    let body: unknown
    if (req.method === 'POST') {
      const limit = e ? cfg.maxBodyBytes : MAX_PRE_SESSION_BODY
      if (Number(req.headers['content-length']) > limit) return rpcError(res, 413, 'Corpo da requisição grande demais.')
      try {
        body = await readJsonBody(req, limit)
      } catch (err) {
        return rpcError(res, 400, err instanceof Error ? err.message : 'Corpo inválido.')
      }
    }

    if (e) {
      e.last = now()
      return e.transport.handleRequest(req, res, body)
    }
    if (req.method !== 'POST' || !isInitializeRequest(body)) {
      return rpcError(res, 400, 'Requisição sem `mcp-session-id`: envie `initialize` primeiro.')
    }
    return createSession(req, res, body, ip)
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (url.pathname === '/healthz') return sendJson(res, 200, { ok: true, sessions: entries.size })
    const live = LIVE_PATH.exec(url.pathname)
    if (url.pathname !== '/mcp' && !live) return sendJson(res, 404, { ok: false, error: 'Endpoint não encontrado.' })

    // Teto geral por IP: cobre também rotas que não passam pelo limite de ferramentas (live-preview, initialize).
    const ip = clientIp(req)
    const { requests } = limitsFor(ip)
    if (requests.full()) return sendJson(res, 429, { ok: false, error: 'Muitas requisições; aguarde um pouco.' }, { 'Retry-After': '30' })
    requests.hit()

    if (!live) return handleMcp(req, res, ip)

    const e = byKey.get(live[1])
    if (!e) return sendJson(res, 404, { ok: false, error: 'Live-preview não encontrado ou sessão expirada.' })
    // Um SSE aberto não renova a sessão; só ações reais (push, view, resync) contam como atividade.
    if (live[2] !== '/events') e.last = now()
    return e.bridge.handleRequest(req, res, live[2])
  }

  let pending = 0
  const server = http.createServer((req, res) => {
    if (req.method !== 'GET' || !STREAM_URL.test(req.url ?? '')) {
      pending++
      res.once('close', () => pending--)
    }
    handle(req, res).catch((err: unknown) => {
      console.error('[fantasy-map-creator-http] erro na requisição:', err)
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: 'Erro interno.' })
      else res.end()
    })
  })
  server.headersTimeout = 20_000
  server.requestTimeout = 60_000
  server.maxConnections = 512

  /** Fecha sessões ociosas e esquece contadores de IP sem uso. */
  async function sweep(): Promise<void> {
    const t = now()
    for (const e of [...entries]) if (t - e.last > cfg.idleMs) await dispose(e)
    const active = new Set([...entries].map((e) => e.ip))
    for (const [ip, lim] of ipLimits) {
      if (!active.has(ip) && lim.calls.idle() && lim.requests.idle() && lim.inits.idle()) ipLimits.delete(ip)
    }
  }

  async function closeAll(): Promise<void> {
    await Promise.all([...entries].map(dispose))
  }

  /** Para de aceitar conexões e espera as requisições em andamento, menos os streams SSE. */
  async function drain(maxMs: number): Promise<void> {
    net.Server.prototype.close.call(server) // o close() do http derrubaria conexões que ainda não enviaram a chamada
    const deadline = Date.now() + maxMs
    // A primeira espera dá tempo de ler a chamada de uma conexão que acabou de entrar.
    do await new Promise((r) => setTimeout(r, 50))
    while (pending > 0 && Date.now() < deadline)
  }

  return { server, sweep, closeAll, drain, saveSessions, restoreSessions, entries }
}

async function main(): Promise<void> {
  const cfg = configFromEnv()
  const app = createHttpApp(cfg)
  setInterval(() => void app.sweep(), 30_000).unref()
  const shutdown = async () => {
    await app.drain(20_000)
    // Sem fechar as sessões uma a uma: um 404 nesse meio-tempo faria o cliente desistir da sessão salva.
    if (cfg.stateDir) app.saveSessions(cfg.stateDir)
    process.exit(0)
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
  if (cfg.stateDir) await app.restoreSessions(cfg.stateDir)
  // Com fablemap-mcp.socket, a porta é do systemd (descritor 3): num reinício, as conexões esperam na fila em vez de falhar.
  app.server.listen(Number(process.env.LISTEN_FDS) > 0 ? { fd: 3 } : { port: cfg.port, host: '127.0.0.1' }, () => {
    console.error(`[fantasy-map-creator-http] ouvindo em ${JSON.stringify(app.server.address())} (público: ${cfg.publicUrl})`)
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error('[fantasy-map-creator-http] erro fatal:', err)
    process.exit(1)
  })
}
