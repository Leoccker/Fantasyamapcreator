// React hook for bidirectional live synchronization between the browser editor and the local MCP LiveBridge.
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  reuseUnchangedWorldData,
  type LiveMapInfo,
  type LivePushRequest,
  type LivePushResponse,
  type LiveTreeEvent,
  type LiveViewEvent,
  type LiveViewPush,
  type LiveViewState,
  type LiveWorldEvent,
} from '../core/liveProtocol'
import {
  applyRemoteEvent,
  beginPush,
  completePush,
  createLiveSyncState,
  markApplied as markAppliedState,
  pauseSync,
  planTreeReplace,
  planTreeSync,
  queuePush,
  resumeSync as resumeSyncState,
  type LiveSyncState,
  type PushOutcome,
  type RemoteEventResult,
} from '../core/liveSyncState'
import { createHistory } from '../core/history'
import { createSubmapTree, insertChild, matchesWorldIdentity, setNodeWorld, type SubmapTree } from '../core/submapTree'
import { parseWorldObject, type World } from '../core/world'

const STORAGE_KEY = 'fmc:mcp-live:v1'
const IS_PROD = import.meta.env.PROD
// Em produção (fablemap.app) o bridge vem do link do MCP (`?mcp=/mcp-live/...`); não há bridge local padrão.
const DEFAULT_BRIDGE_URL = IS_PROD ? '' : 'http://127.0.0.1:4175'
const DISCOVER_ENDPOINT = '/__mcp_live'
const DISCOVER_INTERVAL_MS = 1500

/** Espera antes de reabrir a conexão: 5 s, dobrando a cada falha seguida até 1 min (a sessão pode ter expirado de vez). */
export const reopenDelay = (failures: number): number => Math.min(5000 * 2 ** failures, 60_000)

export interface LiveInstanceInfo {
  url: string
  port: number
  token: string
  pid: number
  startedAt: number
}

interface DiscoveryPayload {
  running: boolean
  url?: string
  token?: string
  instances?: LiveInstanceInfo[]
}

/**
 * Em produção só aceita o live-preview do mesmo domínio: um `?mcp=` de terceiros receberia o mapa inteiro do usuário,
 * e um `?mcp=/api/...` faria chamadas à conta de quem está logado.
 * Retorna a URL limpa (sem barra final) ou null se recusada.
 */
export function sanitizeBridgeUrl(raw: string, prod: boolean, origin: string): string | null {
  const url = raw.trim().replace(/\/+$/, '')
  if (!url) return null
  if (!prod) return url
  try {
    const u = new URL(url, origin)
    return u.origin === origin && /^\/mcp-live\/[A-Za-z0-9_-]{16,64}$/.test(u.pathname) && !u.search && !u.hash ? url : null
  } catch {
    return null
  }
}

const allowBridgeUrl = (raw: string) => sanitizeBridgeUrl(raw, IS_PROD, typeof window === 'undefined' ? '' : window.location.origin)

async function probeLocalBridge(): Promise<DiscoveryPayload | null> {
  // `/__mcp_live` só existe no `vite dev`/`preview`; o site estático não tem autodescoberta.
  if (IS_PROD || typeof window === 'undefined' || typeof fetch === 'undefined') return null
  try {
    const res = await fetch(DISCOVER_ENDPOINT, { cache: 'no-store' })
    if (!res.ok || !res.headers.get('content-type')?.includes('application/json')) return null
    return (await res.json()) as DiscoveryPayload
  } catch {
    return null
  }
}

export type LiveConnectionState = 'disconnected' | 'connecting' | 'connected' | 'error'

export interface LiveSyncController {
  state: LiveConnectionState
  url: string
  token: string
  paused: boolean
  autoFollow: boolean
  pendingCount: number
  error: string | null
  lastActivity: string | null
  conflict: string | null
  /** Instâncias MCP ativas nesta máquina; atualizado por `refreshInstances`. */
  instances: LiveInstanceInfo[]
  refreshInstances(): void
  connect(url: string, token: string): void
  disconnect(): void
  togglePause(): void
  setAutoFollow(v: boolean): void
  pushWorld(mapId: string, world: World, reason?: string): void
  /** Envia a árvore inteira (mapa novo, ou "Enviar mapa ao MCP"). */
  pushTree(reason: string): void
  deleteMaps(ids: string[]): void
  pushView(view: LiveViewState): void
  markApplied(mapId: string, rev: number, world: World): void
  clearConflict(): void
}

interface StoredConfig {
  url: string
  token: string
  autoConnect: boolean
  autoFollow: boolean
}

function makeClientId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  return `tab-${Math.random().toString(36).slice(2, 10)}`
}

function readInitialConfig(): StoredConfig {
  const fallback: StoredConfig = { url: DEFAULT_BRIDGE_URL, token: '', autoConnect: false, autoFollow: false }
  if (typeof window === 'undefined') return fallback

  // URL parameters (?mcp=...&token=...) take precedence and are immediately stripped from the address bar.
  const params = new URLSearchParams(window.location.search)
  const qUrl = params.get('mcp')?.trim()
  const qToken = params.get('token')?.trim()
  if (qUrl && qToken) {
    params.delete('mcp')
    params.delete('token')
    const rest = params.toString()
    const clean = `${window.location.pathname}${rest ? `?${rest}` : ''}${window.location.hash}`
    window.history.replaceState(null, '', clean)
  }
  const safeQueryUrl = qUrl && qToken ? allowBridgeUrl(qUrl) : null
  // No site público qualquer um gera um link válido do mesmo domínio: conectar envia o mapa aberto para quem criou a
  // sessão, então só conecta com o consentimento explícito de quem clicou no link.
  const consented = () =>
    !IS_PROD ||
    window.confirm(
      'Conectar este editor a uma sessão de IA (MCP)?\n\nO mapa aberto aqui será compartilhado com quem criou o link e poderá ser alterado por ele. Só aceite se foi você que pediu o link à sua IA.',
    )
  if (safeQueryUrl && qToken && consented()) {
    const cfg: StoredConfig = { url: safeQueryUrl, token: qToken, autoConnect: true, autoFollow: false }
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(cfg))
    } catch {
      // sessionStorage may be blocked in strict browser modes
    }
    return cfg
  }

  try {
    const raw = sessionStorage.getItem(STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<StoredConfig>
      const storedUrl = typeof parsed.url === 'string' ? allowBridgeUrl(parsed.url) : null
      return {
        url: storedUrl ?? DEFAULT_BRIDGE_URL,
        token: typeof parsed.token === 'string' ? parsed.token : '',
        autoConnect: Boolean(storedUrl && parsed.autoConnect && parsed.token),
        autoFollow: Boolean(parsed.autoFollow),
      }
    }
  } catch {
    // ignore storage errors
  }
  return fallback
}

function persistConfig(cfg: StoredConfig): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(cfg))
  } catch {
    // ignore storage errors
  }
}

/** Mudança estrutural vinda do servidor, a aplicar de uma vez na árvore local. */
export interface RemoteTreeChange {
  /** Árvore inteira do servidor, no lugar da local. */
  adopt?: SubmapTree
  add: { info: LiveMapInfo; world: World }[]
  remove: string[]
  /** Mapa a mostrar (seguindo o agente), ou null para ficar onde está. */
  show: string | null
  reason: string
  /** Quem trocou a árvore, quando ela foi adotada sem perguntar. */
  replacedBy?: LiveTreeEvent['source']
  /** Mapas excluídos no servidor mas mantidos na aba por terem edições não enviadas. */
  kept?: string[]
}

export interface UseLiveSyncOptions {
  /** Árvore da aba, já com o mapa aberto persistido no nó ativo. */
  getLocalTree(): SubmapTree
  /** Pergunta antes de trocar um mapa com edições pelo do servidor; false mantém o local. */
  confirmReplace(): Promise<boolean>
  onRemoteWorld(event: LiveWorldEvent, follow: boolean, worldObj?: Record<string, unknown>): void
  onRemoteTree(change: RemoteTreeChange): void
  onRemoteView?(event: LiveViewEvent): void
  onConflict?(message: string): void
}

export {
  applyRemoteEvent,
  beginPush,
  completePush,
  createLiveSyncState,
  markAppliedState as markApplied,
  pauseSync,
  queuePush,
  resumeSyncState as resumeSync,
  type LiveSyncState,
}

export function buildLiveStreamUrl(baseUrl: string, token: string, clientId: string): string {
  const cleanUrl = baseUrl.replace(/\/+$/, '')
  return `${cleanUrl}/events?token=${encodeURIComponent(token)}&delta=1&tree=1&clientId=${encodeURIComponent(clientId)}`
}

function activityLabel(ev: LiveWorldEvent): string {
  const label = ev.highlights?.at(-1)?.label
  return label ? `${ev.reason}: ${label}` : ev.reason
}

export function useLiveSync(options: UseLiveSyncOptions): LiveSyncController {
  const [initial] = useState(readInitialConfig)
  const [url, setUrl] = useState(initial.url)
  const [token, setToken] = useState(initial.token)
  const [active, setActive] = useState(initial.autoConnect)
  const [manualDisconnect, setManualDisconnect] = useState(false)
  const [state, setState] = useState<LiveConnectionState>(initial.autoConnect ? 'connecting' : 'disconnected')
  const [paused, setPaused] = useState(false)
  const [autoFollow, setAutoFollowState] = useState(initial.autoFollow)
  const [pendingCount, setPendingCount] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const failuresRef = useRef(0)
  const [lastActivity, setLastActivity] = useState<string | null>(null)
  const [conflict, setConflict] = useState<string | null>(null)
  const [instances, setInstances] = useState<LiveInstanceInfo[]>([])
  const refreshInstances = useCallback(() => {
    void probeLocalBridge().then((info) => setInstances(info?.instances ?? []))
  }, [])

  const clientIdRef = useRef<string>(makeClientId())
  /** Um estado de sincronização por mapa; a ordem de inserção é a de envio (pais antes dos filhos). */
  const mapsRef = useRef(new Map<string, LiveSyncState>())
  const sessionRef = useRef<string | null>(null)
  const deletedRef = useRef(new Set<string>())
  const pausedRef = useRef(false)
  /** Falso até o primeiro `tree` da conexão: antes disso um push poderia substituir o mapa do servidor. */
  const syncedRef = useRef(false)
  /** Muda a cada (re)conexão, para abandonar trabalho assíncrono da anterior. */
  const genRef = useRef(0)
  const treeRef = useRef<LiveTreeEvent | null>(null)
  const treeBusyRef = useRef(-1)
  const adoptingRef = useRef(-1)
  const agentMapRef = useRef<string | null>(null)
  const flushingRef = useRef(false)
  const pullsRef = useRef(new Map<string, Promise<boolean>>())
  const autoFollowRef = useRef(autoFollow)
  autoFollowRef.current = autoFollow
  const callbacksRef = useRef(options)
  callbacksRef.current = options
  const connRef = useRef({ active, url, token, state })
  connRef.current = { active, url, token, state }

  const stateFor = useCallback((mapId: string) => {
    let sync = mapsRef.current.get(mapId)
    if (!sync) {
      sync = { ...createLiveSyncState(), sessionId: sessionRef.current, paused: pausedRef.current }
      mapsRef.current.set(mapId, sync)
    }
    return sync
  }, [])

  const countPending = useCallback(() => {
    let n = 0
    for (const s of mapsRef.current.values()) n += s.pendingCount
    if (pausedRef.current && treeRef.current && treeRef.current.clientId !== clientIdRef.current) n++
    setPendingCount(n)
  }, [])

  const reportConflict = useCallback(() => {
    const msg = 'Conflito de edição: sua alteração prevaleceu sobre uma atualização recente do MCP.'
    setConflict(msg)
    callbacksRef.current.onConflict?.(msg)
  }, [])

  /** Entrega um mapa remoto à UI, a menos que ele ainda não exista na aba ou que haja edição local por enviar. */
  const deliver = useCallback((mapId: string, event: LiveWorldEvent, worldObj: Record<string, unknown>) => {
    if (adoptingRef.current === genRef.current) return
    const node = callbacksRef.current.getLocalTree().nodes[mapId]
    const sync = mapsRef.current.get(mapId)
    if (!node || !sync || sync.queuedPush) return
    if (!syncedRef.current && sync.lastPushedWorld && node.world !== sync.lastPushedWorld) return
    setLastActivity(activityLabel(event))
    callbacksRef.current.onRemoteWorld({ ...event, mapId }, autoFollowRef.current, worldObj)
  }, [])

  const bridgeFetch = useCallback((endpoint: string, init?: RequestInit) => {
    const { url: curUrl, token: curToken } = connRef.current
    const cleanUrl = curUrl.replace(/\/+$/, '')
    const headers: Record<string, string> = { Authorization: `Bearer ${curToken}` }
    if (init?.body !== undefined) headers['Content-Type'] = 'application/json'
    return fetch(`${cleanUrl}${endpoint}`, {
      ...init,
      credentials: 'omit',
      headers: { ...headers, ...(init?.headers as Record<string, string> | undefined) },
    })
  }, [])

  /** Único envio em andamento, mapa a mapa. */
  const flushPush = useCallback(async () => {
    if (flushingRef.current) return
    flushingRef.current = true
    try {
      for (;;) {
        const next = [...mapsRef.current].find(([, s]) => s.queuedPush && !s.paused && !s.inFlight)
        if (!next) return
        const [mapId, sync] = next
        const node = callbacksRef.current.getLocalTree().nodes[mapId]
        if (!node) {
          sync.queuedPush = null
          continue
        }
        let payload = beginPush(sync, clientIdRef.current)

        while (payload) {
          const { active: isActive, url: curUrl, token: curToken } = connRef.current
          if (!isActive || !curUrl || !curToken) {
            sync.inFlight = null
            sync.queuedPush = null
            break
          }

          let outcome: PushOutcome
          try {
            const body: LivePushRequest = {
              ...payload.body,
              mapId,
              ...(sync.mirror.rev < 0 ? { node: { parentId: node.parentId, ...(node.crop ? { crop: node.crop } : {}) } } : {}),
            }
            const res = await bridgeFetch('/world', { method: 'POST', body: JSON.stringify(body) })
            let data: LivePushResponse
            try {
              data = (await res.json()) as LivePushResponse
            } catch {
              data = { ok: false, rev: sync.uiRev, conflict: false, error: `Falha ao sincronizar com MCP (HTTP ${res.status}).` }
            }
            outcome = { status: res.status, response: data }
          } catch {
            outcome = { networkError: 'Não foi possível enviar a edição para o servidor MCP.' }
          }

          const done = completePush(sync, clientIdRef.current, outcome)
          if (done.kind === 'retryFull') {
            payload = done.payload
            continue
          }
          payload = null
          if (done.kind === 'applyMirror') {
            setError(done.error ?? null)
            if (done.conflict) reportConflict()
            deliver(mapId, done.event, done.worldObj)
          } else if (done.kind === 'error') {
            setError(done.error)
          } else {
            setError(null)
            if (done.conflict) reportConflict()
          }
        }
      }
    } finally {
      flushingRef.current = false
    }
  }, [bridgeFetch, deliver, reportConflict])

  const applyOutcome = useCallback(
    (mapId: string, res: RemoteEventResult, origin?: Pick<LiveWorldEvent, 'source' | 'reason' | 'highlights'>) => {
      if (res.kind === 'queued') countPending()
      if (res.kind !== 'apply') return
      // Um mapa completo buscado por causa de um evento mantém a origem e os destaques dele.
      const event = origin ? { ...res.event, source: origin.source, reason: origin.reason, highlights: origin.highlights } : res.event
      deliver(mapId, event, res.worldObj)
    },
    [countPending, deliver],
  )

  /** Busca o mapa completo até o espelho alcançar `minRev`; um de cada vez por mapa. False se não existe. */
  const pull = useCallback(
    (mapId: string, minRev: number, origin?: LiveWorldEvent) => {
      const run = async () => {
        for (let tries = 0; tries < 3; tries++) {
          if (deletedRef.current.has(mapId) || !connRef.current.active) return false
          const { mirror } = stateFor(mapId)
          if (mirror.obj !== null && mirror.rev >= minRev) return true
          const r = await bridgeFetch(`/world?mapId=${encodeURIComponent(mapId)}`, { cache: 'no-store' })
          if (r.status === 404) return false
          if (!r.ok) throw new Error(`HTTP ${r.status}`)
          const ev = (await r.json()) as LiveWorldEvent
          const res = applyRemoteEvent(stateFor(mapId), { ...ev, clientId: undefined }, clientIdRef.current)
          // Sem evento de origem (mesclagem da árvore) a busca não é uma edição do agente: a aba não o segue.
          applyOutcome(mapId, res, origin ?? { source: 'browser', reason: ev.reason })
        }
        return stateFor(mapId).mirror.obj !== null
      }
      const next = (pullsRef.current.get(mapId) ?? Promise.resolve(true)).then(run).catch(() => {
        setError('Falha ao ressincronizar o mapa completo com o MCP.')
        return false
      })
      pullsRef.current.set(mapId, next)
      return next
    },
    [applyOutcome, bridgeFetch, stateFor],
  )

  const queueTree = useCallback(
    (reason: string, sameTree = reason === 'browser_sync') => {
      // Um mapa novo (ou o que o usuário preferiu manter) substitui o do servidor: nenhum nó está confirmado.
      if (!sameTree) mapsRef.current.clear()
      for (const node of Object.values(callbacksRef.current.getLocalTree().nodes)) {
        queuePush(stateFor(node.id), node.world, reason, true)
      }
      void flushPush()
    },
    [flushPush, stateFor],
  )

  /** Mundo do espelho, já marcado como aplicado; `prev` preserva a malha (e a câmera) se for o mesmo mapa. */
  const takeMirror = useCallback(
    (mapId: string, prev: World | null = null) => {
      const sync = stateFor(mapId)
      if (!sync.mirror.obj) return null
      const world = reuseUnchangedWorldData(prev, parseWorldObject(sync.mirror.obj))
      markAppliedState(sync, sync.mirror.rev, world)
      return world
    },
    [stateFor],
  )

  const adoptTree = useCallback(
    async (ev: LiveTreeEvent, gen: number, ask: boolean) => {
      const rootId = callbacksRef.current.getLocalTree().rootId
      // Reconectou, ou o usuário trocou de mapa no meio: este evento não vale mais.
      const stale = () => gen !== genRef.current || callbacksRef.current.getLocalTree().rootId !== rootId
      adoptingRef.current = gen
      syncedRef.current = false
      try {
        for (const info of ev.maps) await pull(info.id, info.rev)
        if (stale()) return
        const accept = !ask || (await callbacksRef.current.confirmReplace())
        if (stale()) return

        const local = callbacksRef.current.getLocalTree()
        const active = local.nodes[local.activeId]
        const [root, ...rest] = ev.maps
        const showId = ev.agentMapId ?? root.id
        const rootWorld = takeMirror(root.id, showId === root.id ? active.world : null)
        if (!rootWorld) return
        let tree = createSubmapTree(rootWorld, false, createHistory<World>(), root.id)
        for (const info of rest) {
          if (!info.parentId || !tree.nodes[info.parentId]) continue
          const world = takeMirror(info.id, showId === info.id ? active.world : null)
          if (world) tree = insertChild(tree, info.parentId, { id: info.id, world, crop: info.crop })
        }
        syncedRef.current = true
        adoptingRef.current = -1

        const single = Object.keys(local.nodes).length === 1
        const match = accept || !single ? undefined : Object.values(tree.nodes).find((n) => matchesWorldIdentity(n.world, active.world))
        if (!accept && !match) {
          queueTree('browser_keep')
          return
        }
        let show = tree.nodes[showId] ? showId : root.id
        if (match) {
          tree = setNodeWorld(tree, match.id, active.world, true)
          tree = { ...tree, nodes: { ...tree.nodes, [match.id]: { ...tree.nodes[match.id], history: active.history } } }
          show = match.id
        }
        for (const id of [...mapsRef.current.keys()]) if (!tree.nodes[id]) mapsRef.current.delete(id)
        const replacedBy = ask ? undefined : ev.source
        callbacksRef.current.onRemoteTree({ adopt: { ...tree, activeId: show }, add: [], remove: [], show, reason: ev.reason, replacedBy })
        if (match) {
          queuePush(stateFor(match.id), active.world, 'browser_keep', true)
          void flushPush()
        }
      } finally {
        if (adoptingRef.current === gen) adoptingRef.current = -1
      }
    },
    [flushPush, pull, queueTree, stateFor, takeMirror],
  )

  const deleteOnServer = useCallback(
    async (ids: string[]) => {
      for (const mapId of ids) {
        try {
          const res = await bridgeFetch('/delete', { method: 'POST', body: JSON.stringify({ mapId, clientId: clientIdRef.current }) })
          if (!res.ok) setError(`Falha ao excluir o submapa no MCP (HTTP ${res.status}).`)
        } catch {
          setError('Não foi possível excluir o submapa no servidor MCP.')
        }
      }
    },
    [bridgeFetch],
  )

  const applyTree = useCallback(
    async (ev: LiveTreeEvent, gen: number) => {
      const local = callbacksRef.current.getLocalTree()
      const plan = planTreeSync(mapsRef.current, local, deletedRef.current, ev)
      if (plan.kind === 'wait') return
      if (plan.kind === 'upload') {
        syncedRef.current = true
        agentMapRef.current = null
        mapsRef.current.clear()
        queueTree('browser_sync')
        return
      }
      if (plan.kind === 'adopt') {
        await adoptTree(ev, gen, plan.ask)
        if (gen === genRef.current) agentMapRef.current = ev.agentMapId // a pergunta pode durar mais que a conexão
        return
      }

      syncedRef.current = true
      void deleteOnServer(plan.redelete)
      for (const id of plan.push) {
        const node = local.nodes[id]
        const sync = stateFor(id)
        if (sync.inFlight?.world !== node.world && sync.queuedPush?.world !== node.world) queuePush(sync, node.world, 'browser_edit')
      }
      // Estado novo (sem revisão) faz o envio levar `node`, e o servidor reinsere o mapa; pais antes dos filhos.
      for (const id of plan.restore) mapsRef.current.delete(id)
      for (const id of plan.restore) queuePush(stateFor(id), local.nodes[id].world, 'browser_edit', true)
      void flushPush()

      const add: RemoteTreeChange['add'] = []
      for (const info of plan.pull) {
        const found = await pull(info.id, info.rev)
        if (gen !== genRef.current) return
        if (!found || deletedRef.current.has(info.id) || callbacksRef.current.getLocalTree().nodes[info.id]) continue
        const world = takeMirror(info.id)
        if (world) add.push({ info, world })
      }
      for (const id of plan.remove) mapsRef.current.delete(id)

      const moved = ev.source === 'mcp' && ev.agentMapId !== agentMapRef.current
      agentMapRef.current = ev.agentMapId
      const show = moved && autoFollowRef.current ? ev.agentMapId : null
      if (add.length || plan.remove.length || plan.kept.length || show) {
        callbacksRef.current.onRemoteTree({ add, remove: plan.remove, show, reason: ev.reason, kept: plan.kept })
      }
    },
    [adoptTree, deleteOnServer, flushPush, pull, queueTree, stateFor, takeMirror],
  )

  /** Eventos de árvore em série; enquanto ocupado ou pausado só o último fica guardado. */
  const processTrees = useCallback(async () => {
    const gen = genRef.current
    if (treeBusyRef.current === gen) return
    treeBusyRef.current = gen
    while (gen === genRef.current && !pausedRef.current && treeRef.current) {
      const ev = treeRef.current
      treeRef.current = null
      try {
        await applyTree(ev, gen)
      } catch {
        setError('Falha ao sincronizar os submapas com o MCP.')
      }
    }
    if (treeBusyRef.current === gen) treeBusyRef.current = -1
  }, [applyTree])

  const receiveTree = useCallback(
    (ev: LiveTreeEvent) => {
      if (ev.sessionId !== sessionRef.current) {
        sessionRef.current = ev.sessionId
        mapsRef.current.clear()
        deletedRef.current.clear()
        agentMapRef.current = null
      }
      const held = treeRef.current
      treeRef.current = held
        ? { ...ev, reason: held.reason === 'sync' ? 'sync' : ev.reason, source: held.source === 'mcp' ? 'mcp' : ev.source }
        : ev
      if (pausedRef.current) countPending()
      else void processTrees()
    },
    [countPending, processTrees],
  )

  const pushWorld = useCallback(
    (mapId: string, world: World, reason = 'browser_edit') => {
      const { active: isActive, state: curState } = connRef.current
      // Antes do primeiro `tree` a edição fica só local; a mesclagem a envia.
      if (!isActive || curState !== 'connected' || !syncedRef.current) return
      queuePush(stateFor(mapId), world, reason)
      void flushPush()
    },
    [flushPush, stateFor],
  )

  const deleteMaps = useCallback(
    (ids: string[]) => {
      for (const id of ids) {
        deletedRef.current.add(id)
        mapsRef.current.delete(id)
      }
      const { active: isActive, state: curState } = connRef.current
      // Desconectado, o próximo `tree` traz o mapa de volta na lista e ele é excluído de novo.
      if (isActive && curState === 'connected') void deleteOnServer(ids)
    },
    [deleteOnServer],
  )

  const pushTree = useCallback(
    (reason: string) => {
      const local = callbacksRef.current.getLocalTree()
      // Um submapa excluído antes volta a valer se a árvore aberta agora o tem.
      for (const id of Object.keys(local.nodes)) deletedRef.current.delete(id)
      // Também desconectado: a reconexão mescla pelo que está marcado aqui.
      const gone = reason === 'browser_replace' ? planTreeReplace(mapsRef.current, local) : null
      if (gone) deleteMaps(gone)
      const { active: isActive, state: curState } = connRef.current
      if (!isActive || curState !== 'connected') return
      // Pedido do usuário: a árvore local passa a valer, mesmo que uma adoção do servidor estivesse pendente.
      syncedRef.current = true
      queueTree(reason, gone ? true : undefined)
    },
    [deleteMaps, queueTree],
  )

  const pushView = useCallback(
    (view: LiveViewState) => {
      const { active: isActive, url: curUrl, token: curToken, state: curState } = connRef.current
      if (!isActive || curState !== 'connected' || !curUrl || !curToken) return
      const body: LiveViewPush = {
        ...(sessionRef.current ? { sessionId: sessionRef.current } : {}),
        clientId: clientIdRef.current,
        mapRev: (view.mapId ? mapsRef.current.get(view.mapId)?.uiRev : undefined) ?? 0,
        mapId: view.mapId,
        selection: view.selection,
        layers: view.layers,
      }
      void bridgeFetch('/view', { method: 'POST', body: JSON.stringify(body) }).catch(() => {
        // View sync is best-effort and must not disrupt editing
      })
    },
    [bridgeFetch],
  )

  const markApplied = useCallback(
    (mapId: string, rev: number, world: World) => markAppliedState(stateFor(mapId), rev, world),
    [stateFor],
  )

  const togglePause = useCallback(() => {
    pausedRef.current = !pausedRef.current
    setPaused(pausedRef.current)
    if (pausedRef.current) {
      for (const s of mapsRef.current.values()) pauseSync(s)
      return
    }
    for (const [mapId, s] of [...mapsRef.current]) {
      const res = resumeSyncState(s)
      if (res.action === 'apply') deliver(mapId, res.event, res.worldObj)
    }
    setPendingCount(0)
    void flushPush()
    // Um `tree` segurado vale como reconexão: trocar um mapa com edições pergunta antes.
    if (treeRef.current) treeRef.current = { ...treeRef.current, reason: 'sync' }
    void processTrees()
  }, [deliver, flushPush, processTrees])

  /** (Re)conexão manual. Os estados por mapa ficam: sem eles, cópias velhas seriam reenviadas. */
  const resetTransient = useCallback(() => {
    genRef.current++
    syncedRef.current = false
    pausedRef.current = false
    treeRef.current = null
    pullsRef.current.clear()
    for (const s of mapsRef.current.values()) {
      s.paused = false
      s.pendingCount = 0
      s.pendingReplaced = false
      s.queuedPush = null
      // Atualização segurada e nunca aplicada: volta o espelho para ela ser buscada de novo.
      if (s.mirror.rev > s.uiRev && !s.inFlight) s.mirror = { rev: s.uiRev, obj: null, event: null }
    }
    setPaused(false)
    setPendingCount(0)
  }, [])

  const connect = useCallback((nextUrl: string, nextToken: string) => {
    const cleanUrl = allowBridgeUrl(nextUrl)
    const cleanToken = nextToken.trim()
    if (!cleanUrl || !cleanToken) {
      setError(
        nextUrl.trim() && cleanToken && !cleanUrl
          ? 'A URL do MCP precisa ser deste mesmo site (abra o link gerado pelo MCP).'
          : 'Informe a URL e o token do servidor MCP.',
      )
      return
    }
    failuresRef.current = 0
    setManualDisconnect(false)
    setUrl(cleanUrl)
    setToken(cleanToken)
    resetTransient()
    setConflict(null)
    setError(null)
    setActive(true)
    persistConfig({ url: cleanUrl, token: cleanToken, autoConnect: true, autoFollow: autoFollowRef.current })
  }, [resetTransient])

  // Autodescoberta no mesmo origin (`/__mcp_live`): conecta abas já abertas no link padrão sem abrir outra aba.
  useEffect(() => {
    if (active || manualDisconnect || typeof window === 'undefined') return
    let cancelled = false
    let timer: ReturnType<typeof setInterval> | null = null

    const stopPolling = () => {
      if (timer !== null) {
        clearInterval(timer)
        timer = null
      }
    }

    const check = async () => {
      if (cancelled || (typeof document !== 'undefined' && document.hidden)) return
      const info = await probeLocalBridge()
      if (cancelled) return
      if (info === null) {
        // App servido estaticamente sem o middleware do Vite: interrompe o polling.
        stopPolling()
        return
      }
      if (info.running && info.url && info.token) {
        stopPolling()
        connect(info.url, info.token)
      }
    }

    void check()
    timer = setInterval(() => void check(), DISCOVER_INTERVAL_MS)
    const onWake = () => void check()
    window.addEventListener('focus', onWake)
    document.addEventListener('visibilitychange', onWake)
    return () => {
      cancelled = true
      stopPolling()
      window.removeEventListener('focus', onWake)
      document.removeEventListener('visibilitychange', onWake)
    }
  }, [active, manualDisconnect, connect])

  useEffect(() => {
    if (!active || !url || !token || typeof EventSource === 'undefined') {
      setState('disconnected')
      return
    }
    const cleanUrl = url.replace(/\/+$/, '')
    const streamUrl = buildLiveStreamUrl(cleanUrl, token, clientIdRef.current)
    setState('connecting')
    setError(null)

    let closed = false
    let reopen: ReturnType<typeof setTimeout> | undefined
    const es = new EventSource(streamUrl)

    es.onopen = () => {
      failuresRef.current = 0
      genRef.current++
      syncedRef.current = false
      treeRef.current = null
      connRef.current.state = 'connected'
      setState('connected')
      setError(null)
    }

    es.addEventListener('tree', (rawEvent) => {
      try {
        receiveTree(JSON.parse((rawEvent as MessageEvent<string>).data) as LiveTreeEvent)
      } catch {
        setError('Evento recebido do MCP está corrompido.')
      }
    })

    es.addEventListener('world', (rawEvent) => {
      try {
        const ev = JSON.parse((rawEvent as MessageEvent<string>).data) as LiveWorldEvent
        if (!ev.mapId) {
          const msg = 'Servidor MCP desatualizado: rode `npm run mcp:build` e reinicie.'
          es.close()
          setManualDisconnect(true)
          setActive(false)
          setState('disconnected')
          setError(msg)
          callbacksRef.current.onConflict?.(msg)
          return
        }
        if (deletedRef.current.has(ev.mapId)) return
        const res = applyRemoteEvent(stateFor(ev.mapId), ev, clientIdRef.current)
        if (res.kind === 'needFull') void pull(ev.mapId, ev.rev, ev)
        else applyOutcome(ev.mapId, res)
      } catch {
        setError('Evento recebido do MCP está corrompido.')
      }
    })

    es.addEventListener('view', (rawEvent) => {
      try {
        const ev = JSON.parse((rawEvent as MessageEvent<string>).data) as LiveViewEvent
        if (ev.targetClientId && ev.targetClientId !== clientIdRef.current) return
        callbacksRef.current.onRemoteView?.(ev)
      } catch {
        // Ignore malformed view events
      }
    })

    es.onerror = () => {
      connRef.current.state = 'error'
      setState('error')
      setError('Sem conexão com o servidor MCP (reconectando...).')
      // Uma resposta de erro (502 num reinício) fecha o EventSource de vez; só a queda da conexão ele retoma sozinho.
      if (es.readyState === EventSource.CLOSED) reopen = setTimeout(() => setAttempt((n) => n + 1), reopenDelay(failuresRef.current++))
      // Se o servidor MCP parou ou reiniciou com outro token, atualiza automaticamente sem precisar abrir outro link.
      void probeLocalBridge().then((info) => {
        if (closed || !info) return
        // Nosso servidor segue registrado: falha passageira, não pula para outra instância.
        if (info.instances?.some((i) => i.url === cleanUrl && i.token === token)) return
        if (!info.running) {
          setActive(false)
          setState('disconnected')
          setError(null)
          persistConfig({ url: cleanUrl, token: '', autoConnect: false, autoFollow: autoFollowRef.current })
        } else if (info.url && info.token && (info.url.replace(/\/+$/, '') !== cleanUrl || info.token !== token)) {
          connect(info.url, info.token)
        }
      })
    }

    return () => {
      closed = true
      clearTimeout(reopen)
      es.close()
    }
  }, [active, url, token, attempt, connect, applyOutcome, pull, receiveTree, stateFor])

  const disconnect = useCallback(() => {
    setManualDisconnect(true)
    setActive(false)
    setState('disconnected')
    resetTransient()
    setError(null)
    persistConfig({ url: connRef.current.url, token: connRef.current.token, autoConnect: false, autoFollow: autoFollowRef.current })
  }, [resetTransient])

  const setAutoFollow = useCallback((v: boolean) => {
    setAutoFollowState(v)
    persistConfig({ url: connRef.current.url, token: connRef.current.token, autoConnect: connRef.current.active, autoFollow: v })
  }, [])

  const clearConflict = useCallback(() => setConflict(null), [])

  return {
    state,
    url,
    token,
    paused,
    autoFollow,
    pendingCount,
    error,
    lastActivity,
    conflict,
    instances,
    refreshInstances,
    connect,
    disconnect,
    togglePause,
    setAutoFollow,
    pushWorld,
    pushTree,
    deleteMaps,
    pushView,
    markApplied,
    clearConflict,
  }
}
