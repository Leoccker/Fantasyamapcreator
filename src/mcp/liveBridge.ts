// HTTP + SSE bridge for real-time bidirectional sync between MapSession and the browser editor (own 127.0.0.1 listener, or attached to a hosted server).
import crypto from 'node:crypto'
import fs from 'node:fs'
import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { SEL_TYPES, type Sel } from '../core/items'
import {
  changedWorldKeys,
  type LiveTreeEvent,
  WORLD_KEY_SET,
  type LiveHealthResponse,
  type LivePushRequest,
  type LivePushResponse,
  type LiveViewEvent,
  type LiveViewRecord,
  type LiveWorldEvent,
} from '../core/liveProtocol'
import { matchesWorldIdentity } from '../core/submapTree'
import { parseWorld, parseWorldObject, serializeWorld, serializeWorldKeys, toSerializable } from '../core/world'
import { LAYERS } from '../render/draw'
import { instanceFile, LIVE_REGISTRY_DIR, readInstance, type LiveInstance } from './liveRegistry'
import { BROWSER_REPLACE_REASONS, type MapSession, type SessionChangeEvent, type SessionExternalMeta } from './session'

export const DEFAULT_LIVE_PORT = 4175
export const DEFAULT_APP_URL = 'http://localhost:5173'
const MAX_BODY_BYTES = 20 * 1024 * 1024 // 20 MB safety cap for huge maps + custom icons
const MAX_VIEW_BODY_BYTES = 64 * 1024 // 64 KB cap for selection/layers updates
const MAX_VIEW_CLIENTS = 16
const HEARTBEAT_MS = 25_000
const LOOPBACK_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i
const SEL_TYPE_SET = new Set<string>(SEL_TYPES)
const MAP_ID = /^map-[a-z0-9]{1,32}$/

export interface LiveBridgeStartOptions {
  /** Preferred localhost port (default 4175). Pass 0 for an OS-assigned ephemeral port. */
  port?: number
  /** Session auth token (auto-generated if omitted). */
  token?: string
  /** Browser editor base URL used to build the clickable connectUrl. */
  appUrl?: string
  /** Se a porta estiver com outra instância do fantasy-map-creator, pede que ela libere antes de escutar. */
  takeover?: boolean
  /** Pasta do registro de autodescoberta (um arquivo por porta); null desabilita. */
  registryDir?: string | null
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
  /** Conhece a árvore de submapas (`tree=1`); abas antigas só recebem o mapa do agente. */
  tree: boolean
}

/** Confirma via /health que o dono registrado da porta é mesmo um bridge nosso respondendo. */
async function findOwner(dir: string, port: number): Promise<LiveInstance | null> {
  const owner = readInstance(dir, port)
  if (!owner) return null
  try {
    const res = await fetch(`${owner.url}/health`, { headers: { Authorization: `Bearer ${owner.token}` }, signal: AbortSignal.timeout(1000) })
    return res.ok ? owner : null
  } catch {
    return null
  }
}

function portBusyError(port: number, owner: LiveInstance | null): Error {
  const who = owner ? `outra instância do fantasy-map-creator (pid ${owner.pid})` : 'outro processo (ou uma instância antiga do fantasy-map-creator)'
  const takeover = owner ? 'use `takeover: true` para assumir a porta (a outra instância perde o live-preview), ' : 'encerre o processo que a ocupa, '
  return new Error(
    `Porta ${port} em uso por ${who}; live-preview NÃO iniciado. Uma aba aberta no editor pode estar conectada àquela instância. ` +
      `Opções: ${takeover}ou informe outra \`port\` e conecte o editor a ela.`,
  )
}

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a)
  const bb = Buffer.from(b)
  if (ba.length !== bb.length) return false
  return crypto.timingSafeEqual(ba, bb)
}

export function sendJson(res: ServerResponse, status: number, data: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers })
  res.end(JSON.stringify(data))
}

function buildConnectUrl(appUrl: string, bridgeUrl: string, token: string): string {
  const base = appUrl.replace(/\/+$/, '')
  return `${base}/?mcp=${encodeURIComponent(bridgeUrl)}&token=${encodeURIComponent(token)}`
}

export function readJsonBody(req: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<unknown> {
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

/** O editor é um cliente não confiável no modo hospedado: ids e recortes são validados aqui. */
function parseMapId(raw: unknown, field = 'mapId'): string {
  if (typeof raw !== 'string' || !MAP_ID.test(raw)) throw new Error(`Campo \`${field}\` inválido.`)
  return raw
}

function parseNode(raw: unknown): SessionExternalMeta['node'] {
  if (raw === undefined) return undefined
  if (typeof raw !== 'object' || raw === null) throw new Error('Campo `node` deve ser um objeto.')
  const o = raw as Record<string, unknown>
  const parentId = o.parentId === null ? null : parseMapId(o.parentId, 'node.parentId')
  if (o.crop === undefined) return { parentId }
  const { minX, minY, maxX, maxY } = (typeof o.crop === 'object' && o.crop !== null ? o.crop : {}) as Record<string, unknown>
  if (![minX, minY, maxX, maxY].every(Number.isFinite) || (maxX as number) <= (minX as number) || (maxY as number) <= (minY as number)) {
    throw new Error('Campo `node.crop` deve ser um retângulo válido.')
  }
  return { parentId, crop: { minX, minY, maxX, maxY } as NonNullable<SessionExternalMeta['node']>['crop'] }
}

function parseViewPayload(raw: unknown): { clientId: string; selection: Sel | null; layers: Record<string, boolean>; mapRev?: number; mapId?: string } {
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

  const mapId = o.mapId === undefined ? undefined : parseMapId(o.mapId)

  return { clientId, selection, layers, mapRev, mapId }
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
  private mapBaseRev = 0
  private views = new Map<string, LiveViewRecord>()
  /** Prefixo público (ex.: `/mcp-live/<chave>`) quando o bridge é servido por um servidor HTTP externo (modo hospedado). */
  private mount: string | null = null

  constructor(
    private readonly session: MapSession,
    defaultAppUrl = process.env.MAP_MCP_APP_URL ?? DEFAULT_APP_URL,
  ) {
    this.activeAppUrl = defaultAppUrl
  }

  get running(): boolean {
    return this.server !== null || this.mount !== null
  }

  status(): LiveBridgeStatus {
    const url = this.mount
      ? `${this.activeAppUrl.replace(/\/+$/, '')}${this.mount}`
      : this.activePort !== null
        ? `http://127.0.0.1:${this.activePort}`
        : null
    // Hospedado: `?mcp=` relativo (mesmo domínio), o único formato que o editor em produção aceita.
    const bridgeRef = this.mount ?? url
    const connectUrl = bridgeRef && this.activeToken ? buildConnectUrl(this.activeAppUrl, bridgeRef, this.activeToken) : null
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

  /** Abas mostrando o mapa; as antigas acompanham sempre o do agente. */
  tabsOn(mapId: string): number {
    let count = 0
    for (const client of this.clients) {
      const shown = client.tree ? this.views.get(client.clientId ?? '')?.mapId : this.session.mapId
      if (shown === mapId) count++
    }
    return count
  }

  private onOtherMap(view: LiveViewRecord | undefined): boolean {
    return view?.mapId !== undefined && view.mapId !== this.session.mapId
  }

  /** Revisão do conteúdo que uma aba antiga deve ter: a do mapa do agente, ou a da última troca de mapa. */
  private agentRev(): number {
    const { mapId } = this.session
    return mapId ? Math.max(this.session.nodeRev(mapId), this.mapBaseRev) : this.session.rev
  }

  isViewForCurrentMap(view: LiveViewRecord): boolean {
    if (view.mapId !== undefined) {
      return this.session.worldOf(view.mapId) !== undefined && (view.mapRev === undefined || view.mapRev <= this.session.rev)
    }
    if (view.mapRev === undefined) return true
    return view.mapRev >= this.mapBaseRev && view.mapRev <= this.session.rev
  }

  sendView(ev: Omit<LiveViewEvent, 'sessionId'>): number {
    const payload: LiveViewEvent = {
      sessionId: this.session.id,
      ...(this.session.mapId ? { mapId: this.session.mapId } : {}),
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
      // Uma seleção não vale para abas em outro mapa (elas a ignoram).
      if (ev.selection === undefined || !this.onOtherMap(this.views.get(client.clientId ?? ''))) delivered++
    }

    const now = Date.now()
    const patchView = (cid: string, existing: LiveViewRecord) => {
      const selection = this.onOtherMap(existing) ? undefined : ev.selection
      this.views.set(cid, {
        ...existing,
        selection: selection !== undefined ? selection : existing.selection,
        layers: ev.layers !== undefined ? { ...existing.layers, ...ev.layers } : existing.layers,
        ...(selection !== undefined ? { mapRev: this.session.rev } : {}),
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
    if (this.server) {
      if (opts.port && opts.port !== this.activePort) {
        throw new Error(`Live-preview já ativo na porta ${this.activePort}; use \`stop\` antes de iniciar na porta ${opts.port}.`)
      }
      return this.status()
    }

    const preferredPort = opts.port ?? DEFAULT_LIVE_PORT
    const registryDir = opts.registryDir === undefined ? LIVE_REGISTRY_DIR : opts.registryDir
    const token = opts.token?.trim() || crypto.randomBytes(16).toString('hex')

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

    let port: number
    try {
      port = await listenOn(preferredPort)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw err
      const owner = await findOwner(registryDir ?? LIVE_REGISTRY_DIR, preferredPort)
      if (!owner || !opts.takeover) throw portBusyError(preferredPort, owner)
      const res = await fetch(`${owner.url}/release`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${owner.token}` },
        signal: AbortSignal.timeout(3000),
      })
      if (!res.ok) throw new Error(`A instância pid ${owner.pid} recusou liberar a porta ${preferredPort} (HTTP ${res.status}).`)
      port = await listenOn(preferredPort)
    }

    this.activePort = port
    this.activeToken = token
    this.server = server
    this.activate()

    // Registra a instância para abas já abertas no link padrão (portas efêmeras só com registryDir explícito, p/ testes).
    if (registryDir && (preferredPort !== 0 || opts.registryDir)) this.writeDiscovery(instanceFile(registryDir, port))

    return this.status()
  }

  /**
   * Modo hospedado: ativa o bridge sem abrir porta nem gravar registro em disco. Um servidor HTTP externo
   * encaminha as requisições de `mount` para `handle()`.
   */
  attach(opts: { mount: string; appUrl: string; token?: string }): void {
    if (this.running) throw new Error('Live-preview já ativo; use `stop` antes de reanexar.')
    this.mount = opts.mount
    this.activeAppUrl = opts.appUrl
    this.activeToken = opts.token ?? crypto.randomBytes(16).toString('hex')
    this.activate()
  }

  private activate(): void {
    this.mapBaseRev = this.session.world ? this.session.rev : 0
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
  }

  /** Aguarda até `timeoutMs` pela conexão de uma aba já aberta (resolve imediatamente se já houver cliente). */
  waitForClient(timeoutMs = 2500): Promise<boolean> {
    if (this.clients.size > 0) return Promise.resolve(true)
    if (!this.running || timeoutMs <= 0) return Promise.resolve(false)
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
        startedAt: Date.now(),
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

    const srv = this.server
    this.server = null
    this.mount = null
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

  private treeEvent(source: 'mcp' | 'browser', reason: string, clientId?: string): LiveTreeEvent {
    return {
      sessionId: this.session.id,
      rev: this.session.rev,
      agentMapId: this.session.mapId,
      maps: this.session.mapInfos(),
      source,
      clientId,
      reason,
    }
  }

  private onSessionChange(ev: SessionChangeEvent): void {
    if (ev.replaced) {
      this.mapBaseRev = ev.rev
      for (const [cid, view] of this.views) {
        if (view.mapId !== undefined) continue // quem informa o mapa não muda de mapa com o agente
        if (ev.reason === 'browser_sync' && ev.clientId && ev.clientId === cid) {
          this.views.set(cid, { ...view, mapRev: ev.rev })
        } else if (view.selection !== null) {
          this.views.set(cid, { ...view, selection: null })
        }
      }
    }

    const { prev } = ev
    const canDelta =
      !!prev && !ev.replaced && ev.world.points === prev.world.points && ev.world.width === prev.world.width && ev.world.height === prev.world.height
    const frames = new Map<string, string>()
    const frame = (key: string, event: string, build: () => unknown): string => {
      let cached = frames.get(key)
      if (cached === undefined) {
        cached = `event: ${event}\ndata: ${JSON.stringify(build())}\n\n`
        frames.set(key, cached)
      }
      return cached
    }
    const worldEvent = (baseRev: number | null): LiveWorldEvent => ({
      rev: ev.rev,
      baseRev,
      sessionId: this.session.id,
      source: ev.source,
      clientId: ev.clientId,
      reason: ev.reason,
      replaced: ev.replaced,
      mapId: ev.mapId,
      ...(baseRev === null
        ? { worldJson: serializeWorld(ev.world) }
        : { worldJson: null, delta: { set: serializeWorldKeys(ev.world, changedWorldKeys(prev!.world, ev.world)) } }),
      highlights: ev.highlights,
    })

    for (const client of [...this.clients]) {
      if (client.res.writableEnded) {
        this.removeClient(client)
        continue
      }
      if (client.tree && ev.tree) {
        client.res.write(frame('tree', 'tree', () => this.treeEvent(ev.source, ev.reason, ev.clientId)))
        continue
      }
      if (!client.tree && ev.mapId !== this.session.mapId) continue
      // A aba antiga pode ter recebido este mapa numa troca, com revisão maior que a do conteúdo.
      const baseRev = client.supportsDelta && canDelta ? (client.tree ? prev!.rev : Math.max(prev!.rev, this.mapBaseRev)) : null
      client.res.write(frame(`world:${baseRev}`, 'world', () => worldEvent(baseRev)))
    }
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

  /** Atende uma requisição; no modo hospedado o servidor externo passa `subPath` já sem o prefixo (`/events`, `/world`...). */
  async handleRequest(req: IncomingMessage, res: ServerResponse, subPath?: string): Promise<void> {
    // Hospedado o editor está no mesmo domínio: nenhum cabeçalho CORS.
    if (!this.mount) this.applyCors(req, res)
    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }

    const url = new URL(req.url ?? '/', `http://127.0.0.1:${this.activePort ?? 0}`)
    if (!this.isAuthorized(req, url)) {
      sendJson(res, 401, { ok: false, error: 'Token de sessão inválido ou ausente.' })
      return
    }
    const path = subPath ?? url.pathname

    if (req.method === 'GET' && path === '/health') {
      const payload: LiveHealthResponse = {
        ok: true,
        rev: this.session.rev,
        hasWorld: this.session.world !== null,
        clients: this.clients.size,
        sessionId: this.session.id,
      }
      sendJson(res, 200, payload)
      return
    }

    if (req.method === 'POST' && path === '/release' && !this.mount) {
      // stop() fecha a escuta de forma síncrona, então a porta já está livre quando a resposta chega.
      res.setHeader('Connection', 'close')
      void this.stop()
      sendJson(res, 200, { ok: true })
      return
    }

    if (req.method === 'GET' && path === '/world') {
      const asked = url.searchParams.get('mapId')
      const world = asked === null ? this.session.world : this.session.worldOf(asked)
      if (world === undefined) {
        sendJson(res, 404, { ok: false, sessionId: this.session.id, error: 'Este submapa não existe mais no servidor.' })
        return
      }
      const mapId = asked ?? this.session.mapId
      const payload: LiveWorldEvent = {
        rev: asked === null ? this.agentRev() : this.session.nodeRev(asked),
        baseRev: null,
        sessionId: this.session.id,
        source: 'mcp',
        reason: 'resync',
        replaced: false,
        ...(mapId ? { mapId } : {}),
        worldJson: world ? serializeWorld(world) : null,
      }
      sendJson(res, 200, payload)
      return
    }

    if (req.method === 'GET' && path === '/events') {
      if (this.clients.size >= MAX_VIEW_CLIENTS) {
        sendJson(res, 429, { ok: false, error: `Limite de ${MAX_VIEW_CLIENTS} abas conectadas atingido.` })
        return
      }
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
      const client: SseClient = { res, clientId, supportsDelta, tree: url.searchParams.get('tree') === '1' }
      this.clients.add(client)
      for (const notify of [...this.clientWaiters]) notify()

      if (client.tree) {
        res.write(`event: tree\ndata: ${JSON.stringify(this.treeEvent('mcp', 'sync'))}\n\n`)
      } else {
        const initial: LiveWorldEvent = {
          rev: this.agentRev(),
          baseRev: null,
          sessionId: this.session.id,
          source: 'mcp',
          reason: 'sync',
          replaced: true,
          ...(this.session.mapId ? { mapId: this.session.mapId } : {}),
          worldJson: this.session.world ? serializeWorld(this.session.world) : null,
        }
        res.write(`event: world\ndata: ${JSON.stringify(initial)}\n\n`)
      }

      req.on('close', () => {
        this.removeClient(client)
      })
      return
    }

    if (req.method === 'POST' && path === '/world') {
      try {
        const body = (await readJsonBody(req)) as Partial<LivePushRequest>
        const hasWorldJson = typeof body.worldJson === 'string' && body.worldJson.trim().length > 0
        const hasDelta = !hasWorldJson && body.delta !== undefined

        if (!hasWorldJson && !hasDelta) {
          sendJson(res, 400, {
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
        const mapId = body.mapId === undefined ? undefined : parseMapId(body.mapId)
        const node = mapId === undefined ? undefined : parseNode(body.node)
        const sessionMismatch = typeof body.sessionId === 'string' && body.sessionId !== this.session.id
        const fail = (status: number, error: string, extra: { conflict?: boolean; needFull?: boolean } = {}) =>
          sendJson(res, status, {
            ok: false,
            rev: this.session.rev,
            conflict: false,
            sessionId: this.session.id,
            error,
            ...extra,
          } satisfies LivePushResponse)

        // Com `mapId`, ids de outra sessão não valem nada aqui: recusa sem pedir o mapa completo.
        if (mapId !== undefined && sessionMismatch) {
          fail(409, 'Sessão MCP mudou; reconecte o editor.', { conflict: true })
          return
        }
        const current = (mapId === undefined ? this.session.world : this.session.worldOf(mapId)) ?? null
        const currentRev = mapId === undefined ? this.agentRev() : this.session.nodeRev(mapId)
        const stale = (base: number) =>
          mapId === undefined ? base < currentRev || base > this.session.rev : base !== currentRev
        const insertable = node !== undefined && (node.parentId === null || this.session.worldOf(node.parentId) !== undefined)
        if (mapId !== undefined && !current && (hasDelta || !insertable)) {
          fail(404, 'Este submapa não existe mais no servidor.')
          return
        }

        let parsed
        if (hasDelta) {
          if (sessionMismatch) {
            fail(409, 'Sessão MCP mudou; reenvie o mapa completo.', { conflict: true, needFull: true })
            return
          }
          if (!current || typeof body.baseRev !== 'number' || stale(body.baseRev)) {
            fail(409, 'Revisão base desatualizada para delta; reenvie o mapa completo.', { conflict: true, needFull: true })
            return
          }
          const rawSet = body.delta?.set
          if (typeof rawSet !== 'object' || rawSet === null || Array.isArray(rawSet)) {
            fail(400, 'Campo `delta.set` deve ser um objeto.')
            return
          }
          const safeSet: Record<string, unknown> = Object.create(null)
          for (const k of Object.keys(rawSet)) {
            if (!Object.hasOwn(rawSet, k) || !WORLD_KEY_SET.has(k)) {
              fail(400, `Chave inválida no delta: ${k}.`)
              return
            }
            safeSet[k] = (rawSet as Record<string, unknown>)[k]
          }
          parsed = parseWorldObject({ ...toSerializable(current), ...safeSet })
        } else {
          parsed = parseWorld(body.worldJson!)
        }

        // Aba antiga (sem `mapId`) que ficou em outro mapa não pode sobrescrever o do agente.
        if (mapId === undefined && current && !BROWSER_REPLACE_REASONS.has(reason) && !matchesWorldIdentity(parsed, current)) {
          fail(409, 'Recarregue a aba do editor para usar submapas.', { conflict: true })
          return
        }
        const conflict =
          !hasDelta && (sessionMismatch || (!!current && typeof body.baseRev === 'number' && stale(body.baseRev)))
        const applied = this.session.applyExternal(parsed, { source: 'browser', clientId, reason, mapId, node })
        const resp: LivePushResponse = { ok: true, rev: applied.rev, conflict, sessionId: this.session.id }
        sendJson(res, 200, resp)
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        const resp: LivePushResponse = { ok: false, rev: this.session.rev, conflict: false, sessionId: this.session.id, error: message }
        sendJson(res, 400, resp)
      }
      return
    }

    if (req.method === 'POST' && path === '/delete') {
      try {
        const body = (await readJsonBody(req, MAX_VIEW_BODY_BYTES)) as { mapId?: unknown; clientId?: unknown }
        const mapId = parseMapId(body.mapId)
        // Idempotente: o mapa pode já ter sido excluído por outra aba ou pelo agente.
        if (this.session.worldOf(mapId)) {
          const clientId = typeof body.clientId === 'string' ? body.clientId : undefined
          this.session.deleteMap(mapId, { source: 'browser', clientId, reason: 'browser_delete' })
        }
        sendJson(res, 200, { ok: true, rev: this.session.rev, conflict: false, sessionId: this.session.id } satisfies LivePushResponse)
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err)
        sendJson(res, 400, { ok: false, rev: this.session.rev, conflict: false, sessionId: this.session.id, error } satisfies LivePushResponse)
      }
      return
    }

    if (req.method === 'POST' && path === '/view') {
      try {
        const raw = await readJsonBody(req, MAX_VIEW_BODY_BYTES)
        const parsed = parseViewPayload(raw)
        this.setViewRecord({
          clientId: parsed.clientId,
          selection: parsed.selection,
          layers: parsed.layers,
          ...(parsed.mapRev !== undefined ? { mapRev: parsed.mapRev } : {}),
          ...(parsed.mapId !== undefined ? { mapId: parsed.mapId } : {}),
          updatedAt: Date.now(),
        })
        sendJson(res, 200, { ok: true, sessionId: this.session.id })
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        sendJson(res, 400, { ok: false, sessionId: this.session.id, error: message })
      }
      return
    }

    sendJson(res, 404, { ok: false, error: 'Endpoint não encontrado.' })
  }
}
