// Local HTTP + SSE bridge on 127.0.0.1 for real-time bidirectional sync between MapSession and the browser editor.
import crypto from 'node:crypto'
import fs from 'node:fs'
import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { SEL_TYPES, type Sel } from '../core/items'
import {
  changedWorldKeys,
  WORLD_KEY_SET,
  type LiveHealthResponse,
  type LivePushRequest,
  type LivePushResponse,
  type LiveViewEvent,
  type LiveViewRecord,
  type LiveWorldEvent,
} from '../core/liveProtocol'
import { parseWorld, parseWorldObject, serializeWorld, serializeWorldKeys, toSerializable, type World } from '../core/world'
import { LAYERS } from '../render/draw'
import type { MapSession, SessionChangeEvent } from './session'

export const DEFAULT_LIVE_PORT = 4175
export const DEFAULT_APP_URL = 'http://localhost:5173'
export const LIVE_DISCOVERY_FILE = path.join(os.tmpdir(), 'fantasy-map-creator-live.json')
const MAX_BODY_BYTES = 20 * 1024 * 1024 // 20 MB safety cap for huge maps + custom icons
const MAX_VIEW_BODY_BYTES = 64 * 1024 // 64 KB cap for selection/layers updates
const MAX_VIEW_CLIENTS = 16
const HEARTBEAT_MS = 25_000
const LOOPBACK_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i
const SEL_TYPE_SET = new Set<string>(SEL_TYPES)

export interface LiveBridgeStartOptions {
  /** Preferred localhost port (default 4175). Pass 0 for an OS-assigned ephemeral port. */
  port?: number
  /** Session auth token (auto-generated if omitted). */
  token?: string
  /** Browser editor base URL used to build the clickable connectUrl. */
  appUrl?: string
  /** If true (default), falls back to an ephemeral port when the preferred port is busy. */
  fallbackToEphemeral?: boolean
  /** Arquivo local de autodescoberta para o editor em localhost conectar automaticamente; null desabilita. */
  discoveryFile?: string | null
}

export interface LiveBridgeStatus {
  running: boolean
  url: string | null
  port: number | null
  token: string | null
  clients: number
  appUrl: string
  connectUrl: string | null
}

interface SseClient {
  res: ServerResponse
  clientId?: string
  supportsDelta: boolean
}

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a)
  const bb = Buffer.from(b)
  if (ba.length !== bb.length) return false
  return crypto.timingSafeEqual(ba, bb)
}

function buildConnectUrl(appUrl: string, bridgeUrl: string, token: string): string {
  const base = appUrl.replace(/\/+$/, '')
  return `${base}/?mcp=${encodeURIComponent(bridgeUrl)}&token=${encodeURIComponent(token)}`
}

function readJsonBody(req: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<unknown> {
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
        reject(new Error(`Corpo da requisição excedeu o limite permitido (${limitLabel}).`))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (aborted) return
      try {
        const text = Buffer.concat(chunks).toString('utf8')
        resolve(text ? JSON.parse(text) : {})
      } catch {
        reject(new Error('JSON inválido no corpo da requisição.'))
      }
    })
    req.on('error', (err) => {
      if (!aborted) reject(err)
    })
  })
}

function parseViewPayload(raw: unknown): { clientId: string; selection: Sel | null; layers: Record<string, boolean>; mapRev?: number } {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('Corpo da requisição deve ser um objeto JSON.')
  }
  const o = raw as Record<string, unknown>

  if (typeof o.clientId !== 'string') {
    throw new Error('Campo `clientId` obrigatório (texto de 1 a 100 caracteres).')
  }
  const clientId = o.clientId.trim()
  if (clientId.length < 1 || clientId.length > 100) {
    throw new Error('Campo `clientId` deve ter entre 1 e 100 caracteres.')
  }

  let selection: Sel | null
  if (o.selection === null) {
    selection = null
  } else if (typeof o.selection === 'object' && o.selection !== null && !Array.isArray(o.selection)) {
    const sel = o.selection as Record<string, unknown>
    if (typeof sel.type !== 'string' || !SEL_TYPE_SET.has(sel.type)) {
      throw new Error('Campo `selection.type` inválido.')
    }
    if (typeof sel.id !== 'number' || !Number.isInteger(sel.id) || sel.id < 1 || sel.id > 1e9) {
      throw new Error('Campo `selection.id` deve ser inteiro >= 1.')
    }
    selection = { type: sel.type as Sel['type'], id: sel.id }
  } else {
    throw new Error('Campo `selection` deve ser null ou { type, id }.')
  }

  if (typeof o.layers !== 'object' || o.layers === null || Array.isArray(o.layers)) {
    throw new Error('Campo `layers` deve ser um objeto de camadas booleanas.')
  }
  const rawLayers = o.layers as Record<string, unknown>
  const layers: Record<string, boolean> = {}
  for (const k of Object.keys(rawLayers)) {
    if (!Object.hasOwn(LAYERS, k)) {
      throw new Error(`Camada desconhecida em \`layers\`: ${k}.`)
    }
    if (typeof rawLayers[k] !== 'boolean') {
      throw new Error(`Camada \`layers.${k}\` deve ser booleana.`)
    }
    layers[k] = rawLayers[k]
  }

  let mapRev: number | undefined
  if (o.mapRev !== undefined) {
    if (typeof o.mapRev !== 'number' || !Number.isInteger(o.mapRev) || o.mapRev < 0) {
      throw new Error('Campo `mapRev` deve ser um inteiro >= 0.')
    }
    mapRev = o.mapRev
  }

  return { clientId, selection, layers, mapRev }
}

export class LiveBridge {
  private server: http.Server | null = null
  private clients = new Set<SseClient>()
  private clientWaiters = new Set<() => void>()
  private unsubSession: (() => void) | null = null
  private heartbeat: ReturnType<typeof setInterval> | null = null
  private activePort: number | null = null
  private activeToken: string | null = null
  private activeAppUrl: string
  private discoveryPath: string | null = null
  private onProcessExit: (() => void) | null = null
  private lastSent: { rev: number; world: World } | null = null
  private mapBaseRev = 0
  private views = new Map<string, LiveViewRecord>()

  constructor(
    private readonly session: MapSession,
    defaultAppUrl = process.env.MAP_MCP_APP_URL ?? DEFAULT_APP_URL,
  ) {
    this.activeAppUrl = defaultAppUrl
  }

  get running(): boolean {
    return this.server !== null
  }

  status(): LiveBridgeStatus {
    const url = this.activePort !== null ? `http://127.0.0.1:${this.activePort}` : null
    const connectUrl = url && this.activeToken ? buildConnectUrl(this.activeAppUrl, url, this.activeToken) : null
    return {
      running: this.running,
      url,
      port: this.activePort,
      token: this.activeToken,
      clients: this.clients.size,
      appUrl: this.activeAppUrl,
      connectUrl,
    }
  }

  getView(clientId?: string): LiveViewRecord | null {
    if (clientId !== undefined) {
      const rec = this.views.get(clientId)
      return rec ? { ...rec, layers: { ...rec.layers } } : null
    }
    let latest: LiveViewRecord | null = null
    for (const rec of this.views.values()) {
      if (!latest || rec.updatedAt >= latest.updatedAt) latest = rec
    }
    return latest ? { ...latest, layers: { ...latest.layers } } : null
  }

  isViewForCurrentMap(view: LiveViewRecord): boolean {
    if (view.mapRev === undefined) return true
    return view.mapRev >= this.mapBaseRev && view.mapRev <= this.session.rev
  }

  sendView(ev: Omit<LiveViewEvent, 'sessionId'>): number {
    const payload: LiveViewEvent = {
      sessionId: this.session.id,
      ...(ev.targetClientId !== undefined ? { targetClientId: ev.targetClientId } : {}),
      ...(ev.selection !== undefined ? { selection: ev.selection } : {}),
      ...(ev.layers !== undefined ? { layers: ev.layers } : {}),
    }
    const frame = `event: view\ndata: ${JSON.stringify(payload)}\n\n`
    let delivered = 0
    for (const client of [...this.clients]) {
      if (client.res.writableEnded) {
        this.removeClient(client)
        continue
      }
      if (ev.targetClientId && client.clientId !== ev.targetClientId) continue
      client.res.write(frame)
      delivered++
    }

    const now = Date.now()
    const patchView = (cid: string, existing: LiveViewRecord) => {
      this.views.set(cid, {
        ...existing,
        selection: ev.selection !== undefined ? ev.selection : existing.selection,
        layers: ev.layers !== undefined ? { ...existing.layers, ...ev.layers } : existing.layers,
        ...(ev.selection !== undefined ? { mapRev: this.session.rev } : {}),
        updatedAt: now,
      })
    }
    if (ev.targetClientId) {
      const existing = this.views.get(ev.targetClientId)
      if (existing) patchView(ev.targetClientId, existing)
    } else {
      for (const [cid, existing] of this.views) patchView(cid, existing)
    }
    return delivered
  }

  async start(opts: LiveBridgeStartOptions = {}): Promise<LiveBridgeStatus> {
    if (opts.appUrl) this.activeAppUrl = opts.appUrl
    if (this.server) return this.status()

    const preferredPort = opts.port ?? DEFAULT_LIVE_PORT
    const fallback = opts.fallbackToEphemeral ?? true
    const token = opts.token?.trim() || crypto.randomBytes(16).toString('hex')
    this.activeToken = token

    const server = http.createServer((req, res) => {
      void this.handleRequest(req, res)
    })

    const listenOn = (port: number) =>
      new Promise<number>((resolve, reject) => {
        const onError = (err: NodeJS.ErrnoException) => {
          server.off('listening', onListening)
          reject(err)
        }
        const onListening = () => {
          server.off('error', onError)
          const addr = server.address() as AddressInfo | null
          resolve(addr?.port ?? port)
        }
        server.once('error', onError)
        server.once('listening', onListening)
        server.listen(port, '127.0.0.1')
      })

    try {
      this.activePort = await listenOn(preferredPort)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (fallback && code === 'EADDRINUSE' && preferredPort !== 0) {
        this.activePort = await listenOn(0)
      } else {
        this.activeToken = null
        throw err
      }
    }

    this.server = server
    this.mapBaseRev = this.session.world ? this.session.rev : 0
    this.lastSent = null
    this.unsubSession = this.session.onChange((ev) => this.onSessionChange(ev))
    this.heartbeat = setInterval(() => {
      for (const client of [...this.clients]) {
        if (client.res.writableEnded) {
          this.removeClient(client)
          continue
        }
        client.res.write(': ping\n\n')
      }
    }, HEARTBEAT_MS)
    this.heartbeat.unref()

    // Publica arquivo local de autodescoberta para abas já abertas no link padrão (exceto testes efêmeros port: 0).
    const disc = opts.discoveryFile === undefined ? (preferredPort !== 0 ? LIVE_DISCOVERY_FILE : null) : opts.discoveryFile
    if (disc) this.writeDiscovery(disc)

    return this.status()
  }

  /** Aguarda até `timeoutMs` pela conexão de uma aba já aberta (resolve imediatamente se já houver cliente). */
  waitForClient(timeoutMs = 2500): Promise<boolean> {
    if (this.clients.size > 0) return Promise.resolve(true)
    if (!this.server || timeoutMs <= 0) return Promise.resolve(false)
    return new Promise<boolean>((resolve) => {
      const done = (connected: boolean) => {
        clearTimeout(timer)
        this.clientWaiters.delete(onConnect)
        resolve(connected)
      }
      const onConnect = () => done(true)
      const timer = setTimeout(() => done(this.clients.size > 0), timeoutMs)
      timer.unref()
      this.clientWaiters.add(onConnect)
    })
  }

  private writeDiscovery(filePath: string): void {
    try {
      const payload = JSON.stringify({
        url: `http://127.0.0.1:${this.activePort}`,
        port: this.activePort,
        token: this.activeToken,
        appUrl: this.activeAppUrl,
        pid: process.pid,
      })
      const tmp = `${filePath}.${process.pid}.tmp`
      fs.writeFileSync(tmp, payload, { mode: 0o600 })
      fs.renameSync(tmp, filePath)
      this.discoveryPath = filePath
      this.onProcessExit = () => this.clearDiscovery()
      process.once('exit', this.onProcessExit)
    } catch {
      // autodescoberta é melhor-esforço; falha em FS não impede o bridge
    }
  }

  private clearDiscovery(): void {
    const p = this.discoveryPath
    this.discoveryPath = null
    if (this.onProcessExit) {
      process.off('exit', this.onProcessExit)
      this.onProcessExit = null
    }
    if (!p) return
    try {
      const raw = JSON.parse(fs.readFileSync(p, 'utf8')) as { pid?: number }
      if (raw.pid === process.pid) fs.unlinkSync(p)
    } catch {
      // já removido ou pertence a outro processo
    }
  }

  async stop(): Promise<void> {
    this.clearDiscovery()
    if (this.heartbeat) {
      clearInterval(this.heartbeat)
      this.heartbeat = null
    }
    if (this.unsubSession) {
      this.unsubSession()
      this.unsubSession = null
    }
    for (const client of this.clients) {
      if (!client.res.writableEnded) client.res.end()
    }
    this.clients.clear()
    this.clientWaiters.clear()
    this.views.clear()
    this.lastSent = null

    const srv = this.server
    this.server = null
    this.activePort = null
    this.activeToken = null
    if (srv) {
      await new Promise<void>((resolve) => srv.close(() => resolve()))
    }
  }

  private removeClient(client: SseClient): void {
    if (!this.clients.delete(client)) return
    if (client.clientId) {
      let stillConnected = false
      for (const other of this.clients) {
        if (other.clientId === client.clientId) {
          stillConnected = true
          break
        }
      }
      if (!stillConnected) this.views.delete(client.clientId)
    }
    if (this.clients.size === 0) {
      this.lastSent = null
    }
  }

  private setViewRecord(record: LiveViewRecord): void {
    if (!this.views.has(record.clientId) && this.views.size >= MAX_VIEW_CLIENTS) {
      let oldestKey: string | null = null
      let oldestTime = Infinity
      for (const [key, val] of this.views) {
        if (val.updatedAt < oldestTime) {
          oldestTime = val.updatedAt
          oldestKey = key
        }
      }
      if (oldestKey !== null) this.views.delete(oldestKey)
    }
    this.views.set(record.clientId, record)
  }

  private onSessionChange(ev: SessionChangeEvent): void {
    if (ev.replaced) {
      this.mapBaseRev = ev.rev
      for (const [cid, view] of this.views) {
        if (ev.reason === 'browser_sync' && ev.clientId && ev.clientId === cid) {
          this.views.set(cid, { ...view, mapRev: ev.rev })
        } else if (view.selection !== null) {
          this.views.set(cid, { ...view, selection: null })
        }
      }
    }

    if (this.clients.size === 0) {
      this.lastSent = null
      return
    }

    const prevSent = this.lastSent
    const mustSendFull =
      ev.replaced ||
      !prevSent ||
      prevSent.rev !== ev.rev - 1 ||
      ev.world.points !== prevSent.world.points ||
      ev.world.width !== prevSent.world.width ||
      ev.world.height !== prevSent.world.height

    if (mustSendFull) {
      const payload: LiveWorldEvent = {
        rev: ev.rev,
        baseRev: null,
        sessionId: this.session.id,
        source: ev.source,
        clientId: ev.clientId,
        reason: ev.reason,
        replaced: ev.replaced,
        worldJson: serializeWorld(ev.world),
        highlights: ev.highlights,
      }
      const frame = `event: world\ndata: ${JSON.stringify(payload)}\n\n`
      for (const client of [...this.clients]) {
        if (client.res.writableEnded) {
          this.removeClient(client)
          continue
        }
        client.res.write(frame)
      }
    } else {
      const keys = changedWorldKeys(prevSent.world, ev.world)
      let deltaFrame: string | null = null
      let fullFrame: string | null = null
      for (const client of [...this.clients]) {
        if (client.res.writableEnded) {
          this.removeClient(client)
          continue
        }
        if (client.supportsDelta) {
          if (deltaFrame === null) {
            const deltaPayload: LiveWorldEvent = {
              rev: ev.rev,
              baseRev: prevSent.rev,
              sessionId: this.session.id,
              source: ev.source,
              clientId: ev.clientId,
              reason: ev.reason,
              replaced: false,
              worldJson: null,
              delta: { set: serializeWorldKeys(ev.world, keys) },
              highlights: ev.highlights,
            }
            deltaFrame = `event: world\ndata: ${JSON.stringify(deltaPayload)}\n\n`
          }
          client.res.write(deltaFrame)
        } else {
          if (fullFrame === null) {
            const fullPayload: LiveWorldEvent = {
              rev: ev.rev,
              baseRev: null,
              sessionId: this.session.id,
              source: ev.source,
              clientId: ev.clientId,
              reason: ev.reason,
              replaced: false,
              worldJson: serializeWorld(ev.world),
              highlights: ev.highlights,
            }
            fullFrame = `event: world\ndata: ${JSON.stringify(fullPayload)}\n\n`
          }
          client.res.write(fullFrame)
        }
      }
    }

    this.lastSent = this.clients.size > 0 ? { rev: ev.rev, world: ev.world } : null
  }

  private applyCors(req: IncomingMessage, res: ServerResponse): void {
    const origin = req.headers.origin
    if (origin && LOOPBACK_ORIGIN.test(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin)
      res.setHeader('Vary', 'Origin')
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type')
    }
  }

  private isAuthorized(req: IncomingMessage, url: URL): boolean {
    if (!this.activeToken) return false
    const auth = req.headers.authorization
    if (auth?.startsWith('Bearer ')) {
      return safeEqual(auth.slice(7).trim(), this.activeToken)
    }
    const queryToken = url.searchParams.get('token')
    if (queryToken) return safeEqual(queryToken, this.activeToken)
    return false
  }

  private sendJson(res: ServerResponse, status: number, data: unknown): void {
    const body = JSON.stringify(data)
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    })
    res.end(body)
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    this.applyCors(req, res)
    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }

    const url = new URL(req.url ?? '/', `http://127.0.0.1:${this.activePort ?? 0}`)
    if (!this.isAuthorized(req, url)) {
      this.sendJson(res, 401, { ok: false, error: 'Token de sessão inválido ou ausente.' })
      return
    }

    if (req.method === 'GET' && url.pathname === '/health') {
      const payload: LiveHealthResponse = {
        ok: true,
        rev: this.session.rev,
        hasWorld: this.session.world !== null,
        clients: this.clients.size,
        sessionId: this.session.id,
      }
      this.sendJson(res, 200, payload)
      return
    }

    if (req.method === 'GET' && url.pathname === '/world') {
      const payload: LiveWorldEvent = {
        rev: this.session.rev,
        baseRev: null,
        sessionId: this.session.id,
        source: 'mcp',
        reason: 'resync',
        replaced: false,
        worldJson: this.session.world ? serializeWorld(this.session.world) : null,
      }
      this.sendJson(res, 200, payload)
      return
    }

    if (req.method === 'GET' && url.pathname === '/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      })
      res.flushHeaders?.()

      const rawClientId = url.searchParams.get('clientId')?.trim()
      const clientId = rawClientId && rawClientId.length <= 100 ? rawClientId : undefined
      const supportsDelta = url.searchParams.get('delta') === '1'
      const client: SseClient = { res, clientId, supportsDelta }
      this.clients.add(client)
      for (const notify of [...this.clientWaiters]) notify()

      const initial: LiveWorldEvent = {
        rev: this.session.rev,
        baseRev: null,
        sessionId: this.session.id,
        source: 'mcp',
        reason: 'sync',
        replaced: true,
        worldJson: this.session.world ? serializeWorld(this.session.world) : null,
      }
      if (this.session.world) {
        this.lastSent = { rev: this.session.rev, world: this.session.world }
      }
      res.write(`event: world\ndata: ${JSON.stringify(initial)}\n\n`)

      req.on('close', () => {
        this.removeClient(client)
      })
      return
    }

    if (req.method === 'POST' && url.pathname === '/world') {
      try {
        const body = (await readJsonBody(req)) as Partial<LivePushRequest>
        const hasWorldJson = typeof body.worldJson === 'string' && body.worldJson.trim().length > 0
        const hasDelta = !hasWorldJson && body.delta !== undefined

        if (!hasWorldJson && !hasDelta) {
          this.sendJson(res, 400, {
            ok: false,
            rev: this.session.rev,
            conflict: false,
            sessionId: this.session.id,
            error: 'Campo `worldJson` ou `delta` obrigatório.',
          } satisfies LivePushResponse)
          return
        }

        const clientId = typeof body.clientId === 'string' ? body.clientId : undefined
        const reason = typeof body.reason === 'string' ? body.reason : 'browser_edit'

        if (hasDelta) {
          if (typeof body.sessionId === 'string' && body.sessionId !== this.session.id) {
            this.sendJson(res, 409, {
              ok: false,
              rev: this.session.rev,
              conflict: true,
              needFull: true,
              sessionId: this.session.id,
              error: 'Sessão MCP mudou; reenvie o mapa completo.',
            } satisfies LivePushResponse)
            return
          }
          if (!this.session.world || typeof body.baseRev !== 'number' || body.baseRev !== this.session.rev) {
            this.sendJson(res, 409, {
              ok: false,
              rev: this.session.rev,
              conflict: true,
              needFull: true,
              sessionId: this.session.id,
              error: 'Revisão base desatualizada para delta; reenvie o mapa completo.',
            } satisfies LivePushResponse)
            return
          }
          const rawSet = body.delta?.set
          if (typeof rawSet !== 'object' || rawSet === null || Array.isArray(rawSet)) {
            this.sendJson(res, 400, {
              ok: false,
              rev: this.session.rev,
              conflict: false,
              sessionId: this.session.id,
              error: 'Campo `delta.set` deve ser um objeto.',
            } satisfies LivePushResponse)
            return
          }
          const safeSet: Record<string, unknown> = Object.create(null)
          for (const k of Object.keys(rawSet)) {
            if (!Object.hasOwn(rawSet, k) || !WORLD_KEY_SET.has(k)) {
              this.sendJson(res, 400, {
                ok: false,
                rev: this.session.rev,
                conflict: false,
                sessionId: this.session.id,
                error: `Chave inválida no delta: ${k}.`,
              } satisfies LivePushResponse)
              return
            }
            safeSet[k] = (rawSet as Record<string, unknown>)[k]
          }
          const mergedObj = { ...toSerializable(this.session.world), ...safeSet }
          const parsed = parseWorldObject(mergedObj)
          const applied = this.session.applyExternal(parsed, { source: 'browser', clientId, reason })
          const resp: LivePushResponse = { ok: true, rev: applied.rev, conflict: false, sessionId: this.session.id }
          this.sendJson(res, 200, resp)
          return
        }

        const parsed = parseWorld(body.worldJson!)
        const prevRev = this.session.rev
        const sessionMismatch = typeof body.sessionId === 'string' && body.sessionId !== this.session.id
        const conflict = sessionMismatch || (typeof body.baseRev === 'number' && body.baseRev !== prevRev)
        const applied = this.session.applyExternal(parsed, { source: 'browser', clientId, reason })
        const resp: LivePushResponse = { ok: true, rev: applied.rev, conflict, sessionId: this.session.id }
        this.sendJson(res, 200, resp)
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        const resp: LivePushResponse = { ok: false, rev: this.session.rev, conflict: false, sessionId: this.session.id, error: message }
        this.sendJson(res, 400, resp)
      }
      return
    }

    if (req.method === 'POST' && url.pathname === '/view') {
      try {
        const raw = await readJsonBody(req, MAX_VIEW_BODY_BYTES)
        const parsed = parseViewPayload(raw)
        this.setViewRecord({
          clientId: parsed.clientId,
          selection: parsed.selection,
          layers: parsed.layers,
          ...(parsed.mapRev !== undefined ? { mapRev: parsed.mapRev } : {}),
          updatedAt: Date.now(),
        })
        this.sendJson(res, 200, { ok: true, sessionId: this.session.id })
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        this.sendJson(res, 400, { ok: false, sessionId: this.session.id, error: message })
      }
      return
    }

    this.sendJson(res, 404, { ok: false, error: 'Endpoint não encontrado.' })
  }
}
