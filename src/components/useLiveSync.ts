// React hook for bidirectional live synchronization between the browser editor and the local MCP LiveBridge.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { LivePushResponse, LiveViewEvent, LiveViewPush, LiveViewState, LiveWorldEvent } from '../core/liveProtocol'
import {
  applyRemoteEvent,
  beginPush,
  completePush,
  createLiveSyncState,
  discardQueued as discardQueuedState,
  markApplied as markAppliedState,
  pauseSync,
  queuePush,
  resumeSync as resumeSyncState,
  type LiveSyncState,
  type PushOutcome,
  type RemoteEventResult,
} from '../core/liveSyncState'
import type { World } from '../core/world'

const STORAGE_KEY = 'fmc:mcp-live:v1'
const IS_PROD = import.meta.env.PROD
// Em produção (fablemap.app) o bridge vem do link do MCP (`?mcp=/mcp-live/...`); não há bridge local padrão.
const DEFAULT_BRIDGE_URL = IS_PROD ? '' : 'http://127.0.0.1:4175'
const DISCOVER_ENDPOINT = '/__mcp_live'
const DISCOVER_INTERVAL_MS = 1500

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
 * Em produção só aceita bridge do mesmo domínio: um `?mcp=` de terceiros receberia o mapa inteiro do usuário.
 * Retorna a URL limpa (sem barra final) ou null se recusada.
 */
export function sanitizeBridgeUrl(raw: string, prod: boolean, origin: string): string | null {
  const url = raw.trim().replace(/\/+$/, '')
  if (!url) return null
  if (!prod) return url
  try {
    return new URL(url, origin).origin === origin ? url : null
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
  pause(): void
  resume(): void
  discardQueued(): void
  setAutoFollow(v: boolean): void
  pushWorld(world: World, reason?: string): void
  pushView(view: LiveViewState): void
  markApplied(rev: number, world: World): void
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

export interface UseLiveSyncOptions {
  onRemoteWorld(event: LiveWorldEvent, follow: boolean, worldObj?: Record<string, unknown>): void
  onRemoteView?(event: LiveViewEvent): void
  onConflict?(message: string): void
  /** Mapa atualmente aberto na aba, enviado automaticamente quando o MCP conecta sem mapa carregado. */
  getCurrentWorld?(): World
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
  return `${cleanUrl}/events?token=${encodeURIComponent(token)}&delta=1&clientId=${encodeURIComponent(clientId)}`
}

function activityLabel(ev: LiveWorldEvent): string {
  const label = ev.highlights?.at(-1)?.label
  return label ? `${ev.reason}: ${label}` : ev.reason
}

export function useLiveSync({ onRemoteWorld, onRemoteView, onConflict, getCurrentWorld }: UseLiveSyncOptions): LiveSyncController {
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
  const [lastActivity, setLastActivity] = useState<string | null>(null)
  const [conflict, setConflict] = useState<string | null>(null)
  const [instances, setInstances] = useState<LiveInstanceInfo[]>([])
  const refreshInstances = useCallback(() => {
    void probeLocalBridge().then((info) => setInstances(info?.instances ?? []))
  }, [])

  const clientIdRef = useRef<string>(makeClientId())
  const syncRef = useRef<LiveSyncState>(createLiveSyncState())
  const resyncingRef = useRef(false)
  const autoFollowRef = useRef(autoFollow)
  autoFollowRef.current = autoFollow
  const callbacksRef = useRef({ onRemoteWorld, onRemoteView, onConflict, getCurrentWorld })
  callbacksRef.current = { onRemoteWorld, onRemoteView, onConflict, getCurrentWorld }
  const connRef = useRef({ active, url, token, state })
  connRef.current = { active, url, token, state }

  const reportConflict = useCallback(() => {
    const msg = 'Conflito de edição: sua alteração prevaleceu sobre uma atualização recente do MCP.'
    setConflict(msg)
    callbacksRef.current.onConflict?.(msg)
  }, [])

  const deliver = useCallback((event: LiveWorldEvent, worldObj: Record<string, unknown>) => {
    setLastActivity(activityLabel(event))
    callbacksRef.current.onRemoteWorld(event, autoFollowRef.current, worldObj)
  }, [])

  const bridgeFetch = useCallback((endpoint: string, init?: RequestInit) => {
    const { url: curUrl, token: curToken } = connRef.current
    const cleanUrl = curUrl.replace(/\/+$/, '')
    const headers: Record<string, string> = { Authorization: `Bearer ${curToken}` }
    if (init?.body !== undefined) headers['Content-Type'] = 'application/json'
    return fetch(`${cleanUrl}${endpoint}`, {
      ...init,
      headers: { ...headers, ...(init?.headers as Record<string, string> | undefined) },
    })
  }, [])

  const flushPush = useCallback(async () => {
    const sync = syncRef.current
    let payload = beginPush(sync, clientIdRef.current)
    if (!payload) return

    while (payload) {
      const { active: isActive, url: curUrl, token: curToken } = connRef.current
      if (!isActive || !curUrl || !curToken) {
        sync.inFlight = null
        sync.queuedPush = null
        return
      }

      let outcome: PushOutcome
      try {
        const res = await bridgeFetch('/world', { method: 'POST', body: JSON.stringify(payload.body) })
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

      if (done.kind === 'applyMirror') {
        setError(done.error ?? null)
        if (done.conflict) reportConflict()
        deliver(done.event, done.worldObj)
        return
      }

      if (done.kind === 'error') {
        setError(done.error)
        payload = done.flushNext ? beginPush(sync, clientIdRef.current) : null
        continue
      }

      setError(null)
      if (done.conflict) reportConflict()
      payload = done.flushNext ? beginPush(sync, clientIdRef.current) : null
    }
  }, [bridgeFetch, deliver, reportConflict])

  const applyOutcome = useCallback(
    (res: RemoteEventResult, allowResync: boolean) => {
      if (res.kind === 'ignore') return
      if (res.kind === 'needFull') {
        if (!allowResync || resyncingRef.current) return
        const { active: isActive, url: curUrl, token: curToken } = connRef.current
        if (!isActive || !curUrl || !curToken) return
        resyncingRef.current = true
        void bridgeFetch('/world', { cache: 'no-store' })
          .then(async (r) => {
            if (!r.ok) throw new Error(`HTTP ${r.status}`)
            return (await r.json()) as LiveWorldEvent
          })
          .then((ev) => {
            if (!connRef.current.active) return
            const nextRes = applyRemoteEvent(syncRef.current, ev, clientIdRef.current)
            applyOutcome(nextRes, false)
          })
          .catch(() => {
            setError('Falha ao ressincronizar o mapa completo com o MCP.')
          })
          .finally(() => {
            resyncingRef.current = false
          })
        return
      }
      if (res.kind === 'serverEmpty') {
        connRef.current.state = 'connected'
        const current = callbacksRef.current.getCurrentWorld?.()
        if (current && queuePush(syncRef.current, current, 'browser_sync', true)) {
          void flushPush()
        }
        return
      }
      if (res.kind === 'queued') {
        setPendingCount(res.pendingCount)
        return
      }
      deliver(res.event, res.worldObj)
    },
    [bridgeFetch, deliver, flushPush],
  )

  const pushWorld = useCallback(
    (world: World, reason = 'browser_edit') => {
      const { active: isActive, state: curState } = connRef.current
      if (!isActive || curState !== 'connected') return
      if (queuePush(syncRef.current, world, reason)) void flushPush()
    },
    [flushPush],
  )

  const pushView = useCallback(
    (view: LiveViewState) => {
      const { active: isActive, url: curUrl, token: curToken, state: curState } = connRef.current
      if (!isActive || curState !== 'connected' || !curUrl || !curToken) return
      const body: LiveViewPush = {
        ...(syncRef.current.sessionId ? { sessionId: syncRef.current.sessionId } : {}),
        clientId: clientIdRef.current,
        mapRev: syncRef.current.uiRev,
        selection: view.selection,
        layers: view.layers,
      }
      void bridgeFetch('/view', { method: 'POST', body: JSON.stringify(body) }).catch(() => {
        // View sync is best-effort and must not disrupt editing
      })
    },
    [bridgeFetch],
  )

  const markApplied = useCallback((rev: number, world: World) => {
    markAppliedState(syncRef.current, rev, world)
  }, [])

  const discardQueued = useCallback(() => {
    discardQueuedState(syncRef.current)
  }, [])

  const pause = useCallback(() => {
    if (syncRef.current.paused) return
    pauseSync(syncRef.current)
    setPaused(true)
  }, [])

  const resume = useCallback(() => {
    if (!syncRef.current.paused) return
    const res = resumeSyncState(syncRef.current)
    setPaused(false)
    setPendingCount(0)
    if (res.action === 'push') {
      void flushPush()
    } else if (res.action === 'apply') {
      deliver(res.event, res.worldObj)
    }
  }, [deliver, flushPush])

  const togglePause = useCallback(() => {
    if (syncRef.current.paused) resume()
    else pause()
  }, [pause, resume])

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
    setManualDisconnect(false)
    setUrl(cleanUrl)
    setToken(cleanToken)
    syncRef.current = createLiveSyncState()
    resyncingRef.current = false
    setPaused(false)
    setPendingCount(0)
    setConflict(null)
    setError(null)
    setActive(true)
    persistConfig({ url: cleanUrl, token: cleanToken, autoConnect: true, autoFollow: autoFollowRef.current })
  }, [])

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
    const es = new EventSource(streamUrl)

    es.onopen = () => {
      connRef.current.state = 'connected'
      setState('connected')
      setError(null)
    }

    es.addEventListener('world', (rawEvent) => {
      try {
        const ev = JSON.parse((rawEvent as MessageEvent<string>).data) as LiveWorldEvent
        const outcome = applyRemoteEvent(syncRef.current, ev, clientIdRef.current)
        applyOutcome(outcome, true)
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
      es.close()
    }
  }, [active, url, token, connect, applyOutcome])

  const disconnect = useCallback(() => {
    setManualDisconnect(true)
    setActive(false)
    setState('disconnected')
    syncRef.current = createLiveSyncState()
    resyncingRef.current = false
    setPaused(false)
    setPendingCount(0)
    setError(null)
    persistConfig({ url: connRef.current.url, token: connRef.current.token, autoConnect: false, autoFollow: autoFollowRef.current })
  }, [])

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
    pause,
    resume,
    discardQueued,
    setAutoFollow,
    pushWorld,
    pushView,
    markApplied,
    clearConflict,
  }
}
