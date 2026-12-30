import { afterEach, describe, expect, it, vi } from 'vitest'
import { generate } from '../core/generate'
import { addLabel, addMarker } from '../core/items'
import { changedWorldKeys, type LiveWorldEvent } from '../core/liveProtocol'
import { createHistory } from '../core/history'
import { createSubmapTree, insertChild, removeSubmapNode, type SubmapTree } from '../core/submapTree'
import { parseWorldObject, serializeWorld, serializeWorldKeys, type World } from '../core/world'
import { LiveBridge } from '../mcp/liveBridge'
import { MapSession } from '../mcp/session'
import {
  applyRemoteEvent,
  beginPush,
  buildLiveStreamUrl,
  completePush,
  createLiveSyncState,
  markApplied,
  pauseSync,
  queuePush,
  reopenDelay,
  resumeSync,
  sanitizeBridgeUrl,
  type RemoteTreeChange,
} from './useLiveSync'

const world = generate({ seed: 'sync-test', width: 800, height: 500, continents: 2, waterPct: 55, cellCount: 1000, kingdoms: 1 })

const fullEvent = (w: World, rev: number): LiveWorldEvent => ({
  rev,
  baseRev: null,
  sessionId: 'sess-a',
  source: 'mcp',
  reason: 'manage_markers',
  replaced: false,
  worldJson: serializeWorld(w),
})

const deltaEvent = (prev: World, next: World, rev: number, baseRev: number): LiveWorldEvent => ({
  rev,
  baseRev,
  sessionId: 'sess-a',
  source: 'mcp',
  reason: 'manage_markers',
  replaced: false,
  worldJson: null,
  delta: { set: serializeWorldKeys(next, changedWorldKeys(prev, next)) },
})

describe('useLiveSync state & stream helpers', () => {
  it('builds SSE URL with token, delta=1, tree=1, and clientId', () => {
    const url = buildLiveStreamUrl('http://127.0.0.1:4175/', 'tok+1', 'tab-abc')
    expect(url).toBe('http://127.0.0.1:4175/events?token=tok%2B1&delta=1&tree=1&clientId=tab-abc')
  })

  it('pushes local edits on resume, drops held-back remote updates, and keeps pre-pause uiRev for conflict detection', () => {
    const state = createLiveSyncState()
    applyRemoteEvent(state, fullEvent(world, 3), 'tab-1')
    markApplied(state, 3, world)
    pauseSync(state)

    const [remoteW] = addMarker(world, 'city', 200, 150)
    expect(applyRemoteEvent(state, deltaEvent(world, remoteW, 4, 3), 'tab-1')).toEqual({ kind: 'queued', pendingCount: 1 })
    expect(state.uiRev).toBe(3)
    expect(state.mirror.rev).toBe(4)

    const [localW] = addLabel(world, 300, 200)
    expect(queuePush(state, localW, 'browser_edit')).toBe(false)
    expect(state.queuedPush?.world).toBe(localW)

    expect(resumeSync(state)).toEqual({ action: 'push' })
    expect(state.paused).toBe(false)
    expect(state.pendingCount).toBe(0)
    expect(state.uiRev).toBe(3) // stale vs server rev 4 so the server reports a conflict

    const firstTry = beginPush(state, 'tab-1')
    expect(firstTry?.baseRev).toBe(3)
    expect(firstTry?.sentFull).toBe(false)

    // Server replies 409 needFull -> client retries full with the exact same baseRev (3)
    const retry = completePush(state, 'tab-1', {
      status: 409,
      response: { ok: false, rev: 4, conflict: true, needFull: true, sessionId: 'sess-a' },
    })
    expect(retry.kind).toBe('retryFull')
    if (retry.kind === 'retryFull') {
      expect(retry.payload.baseRev).toBe(3)
      expect(retry.payload.sentFull).toBe(true)
    }
  })

  it('applies consolidated held-back deltas on resume when no local edit happened during pause', () => {
    const state = createLiveSyncState()
    applyRemoteEvent(state, fullEvent(world, 3), 'tab-1')
    markApplied(state, 3, world)
    pauseSync(state)

    const [w4] = addMarker(world, 'port', 220, 180)
    const [w5] = addLabel(w4, 340, 210)
    expect(applyRemoteEvent(state, deltaEvent(world, w4, 4, 3), 'tab-1')).toEqual({ kind: 'queued', pendingCount: 1 })
    expect(applyRemoteEvent(state, deltaEvent(w4, w5, 5, 4), 'tab-1')).toEqual({ kind: 'queued', pendingCount: 2 })
    expect(state.uiRev).toBe(3)

    const resumed = resumeSync(state)
    expect(resumed.action).toBe('apply')
    if (resumed.action === 'apply') {
      expect(resumed.event.rev).toBe(5)
      expect(parseWorldObject(resumed.worldObj)).toEqual(w5)
      markApplied(state, 5, w5)
    }
    expect(state.paused).toBe(false)
    expect(state.uiRev).toBe(5)
    expect(state.pendingCount).toBe(0)
  })

  it('queues and pushes local edits on resume even when no remote event arrived during pause', () => {
    const state = createLiveSyncState()
    applyRemoteEvent(state, fullEvent(world, 3), 'tab-1')
    markApplied(state, 3, world)
    pauseSync(state)

    const [edited] = addMarker(world, 'castle', 180, 140)
    expect(queuePush(state, edited, 'browser_edit')).toBe(false)
    expect(resumeSync(state)).toEqual({ action: 'push' })
    expect(state.uiRev).toBe(3)
    expect(state.queuedPush?.world).toBe(edited)
  })
})

describe('reopenDelay', () => {
  it('starts at 5 s and doubles up to one minute, however long the server refuses', () => {
    expect([0, 1, 2, 3, 4, 5000].map(reopenDelay)).toEqual([5000, 10_000, 20_000, 40_000, 60_000, 60_000])
  })
})

describe('sanitizeBridgeUrl', () => {
  const origin = 'https://fablemap.app'
  it('accepts only same-origin bridges in production', () => {
    expect(sanitizeBridgeUrl('/mcp-live/abcdefghijklmnop/', true, origin)).toBe('/mcp-live/abcdefghijklmnop')
    expect(sanitizeBridgeUrl('https://fablemap.app/mcp-live/abcdefghijklmnop', true, origin)).toBe('https://fablemap.app/mcp-live/abcdefghijklmnop')
    for (const path of ['/api', '/api/maps', '/mcp-live/abcdefghijklmnop/../../api', '/mcp-live/abcdefghijklmnop?x=/api', '/mcp-live/abcdefghijklmnop#x', '/mcp-live/..%2fapi%2fmaps12345'])
      expect(sanitizeBridgeUrl(path, true, origin)).toBeNull()
    expect(sanitizeBridgeUrl('https://evil.example/mcp-live/abc', true, origin)).toBeNull()
    expect(sanitizeBridgeUrl('//evil.example/x', true, origin)).toBeNull()
    expect(sanitizeBridgeUrl('/\\evil.example/x', true, origin)).toBeNull()
    expect(sanitizeBridgeUrl('http://127.0.0.1:4175', true, origin)).toBeNull()
    expect(sanitizeBridgeUrl('   ', true, origin)).toBeNull()
  })
  it('keeps any URL in dev (local bridge on 127.0.0.1)', () => {
    expect(sanitizeBridgeUrl('http://127.0.0.1:4175/', false, origin)).toBe('http://127.0.0.1:4175')
  })
})

// O hook contra o servidor MCP de verdade; React de mentira (um render só), porque o estado vivo está em refs.
describe('trocar a árvore por outra de mesma raiz', () => {
  let bridge: LiveBridge | null = null
  let cleanups: (() => void)[] = []
  afterEach(async () => {
    for (const clean of cleanups.splice(0)) clean()
    await bridge?.stop()
    vi.doUnmock('react')
    vi.resetModules()
    vi.unstubAllGlobals()
  })

  /** EventSource mínimo sobre fetch, com queda e volta da conexão sob controle do teste. */
  class Stream {
    static last: Stream
    readyState = 1
    onopen = () => {}
    onerror = () => {}
    private listeners = new Map<string, (ev: { data: string }) => void>()
    private abort = new AbortController()
    constructor(private url: string) {
      Stream.last = this
      void this.open()
    }
    addEventListener(type: string, fn: (ev: { data: string }) => void) {
      this.listeners.set(type, fn)
    }
    async open() {
      this.abort = new AbortController()
      try {
        const res = await fetch(this.url, { signal: this.abort.signal })
        this.onopen()
        let text = ''
        for await (const chunk of res.body!.pipeThrough(new TextDecoderStream())) {
          const blocks = (text + chunk).split('\n\n')
          text = blocks.pop()!
          for (const block of blocks) {
            const [, type, data] = /^event: (\w+)\ndata: (.*)$/s.exec(block) ?? []
            if (type) this.listeners.get(type)?.({ data })
          }
        }
      } catch {
        // conexão encerrada pelo teste
      }
    }
    drop() {
      this.abort.abort()
      this.onerror()
    }
    close() {
      this.abort.abort()
    }
  }

  async function connect(tree: SubmapTree) {
    const session = new MapSession()
    bridge = new LiveBridge(session, 'http://localhost:5173')
    const { url, token } = await bridge.start({ port: 0 })
    const stored = JSON.stringify({ url, token, autoConnect: true, autoFollow: false })
    const target = { addEventListener: () => {}, removeEventListener: () => {} }
    vi.stubGlobal('window', { ...target, location: { search: '', pathname: '/', hash: '', origin: 'http://localhost:5173' } })
    vi.stubGlobal('document', target)
    vi.stubGlobal('sessionStorage', { getItem: () => stored, setItem: () => {} })
    vi.stubGlobal('EventSource', Object.assign(Stream, { CLOSED: 2 }))
    vi.resetModules()
    vi.doMock('react', () => ({
      useRef: (current: unknown) => ({ current }),
      useState: (init: unknown) => [typeof init === 'function' ? (init as () => unknown)() : init, () => {}],
      useCallback: (fn: unknown) => fn,
      useEffect: (run: () => void | (() => void)) => void cleanups.push(run() ?? (() => {})),
    }))
    const { useLiveSync } = await import('./useLiveSync')
    const conflicts: string[] = []
    const tab = { tree }
    const live = useLiveSync({
      getLocalTree: () => tab.tree,
      confirmReplace: async () => true,
      onRemoteWorld: () => {},
      onRemoteTree(change: RemoteTreeChange) {
        if (change.adopt) tab.tree = change.adopt
        for (const id of change.remove) tab.tree = removeSubmapNode(tab.tree, id)
        for (const { info, world } of change.add) tab.tree = insertChild(tab.tree, info.parentId!, { id: info.id, world })
      },
      onConflict: (msg) => void conflicts.push(msg),
    })
    const serverMaps = () => Object.keys(session.tree?.nodes ?? {}).sort()
    await vi.waitFor(() => expect(serverMaps()).toEqual(Object.keys(tree.nodes).sort()))
    return { live, session, tab, conflicts, serverMaps }
  }

  const root = createSubmapTree(world, true, createHistory<World>(), 'map-root')
  const child = (tree: SubmapTree, id: string) => insertChild(tree, 'map-root', { id, world })
  const mine = child(child(root, 'map-a'), 'map-b')
  const saved = child(child(root, 'map-a'), 'map-c')
  /** Um submapa novo da IA faz o servidor mandar a árvore inteira dele. */
  const aiAdds = async (session: MapSession, tab: { tree: SubmapTree }) => {
    session.openMap('map-root')
    const id = session.addSubmap(world, undefined)
    await vi.waitFor(() => expect(tab.tree.nodes[id]).toBeDefined())
    return id
  }

  it('os submapas que saíram não voltam do servidor, e os que voltam à tela voltam a valer', async () => {
    const { live, session, tab, conflicts, serverMaps } = await connect(mine)
    tab.tree = saved
    live.pushTree('browser_replace')
    await vi.waitFor(() => expect(serverMaps()).toEqual(['map-a', 'map-c', 'map-root']))
    const added = await aiAdds(session, tab)
    expect(Object.keys(tab.tree.nodes).sort()).toEqual(['map-a', 'map-c', 'map-root', added].sort())

    tab.tree = mine
    live.pushTree('browser_replace')
    await vi.waitFor(() => expect(serverMaps()).toEqual(['map-a', 'map-b', 'map-root']))
    const again = await aiAdds(session, tab)
    expect(serverMaps()).toEqual(['map-a', 'map-b', 'map-root', again].sort())
    expect(Object.keys(tab.tree.nodes).sort()).toEqual(serverMaps())
    expect(conflicts).toEqual([])
  })

  it('trocada sem conexão, a reconexão também não traz os antigos', async () => {
    const { live, session, tab, serverMaps } = await connect(mine)
    Stream.last.drop()
    tab.tree = saved
    live.pushTree('browser_replace')
    expect(serverMaps()).toEqual(['map-a', 'map-b', 'map-root'])
    void Stream.last.open()
    await vi.waitFor(() => expect(serverMaps()).toEqual(['map-a', 'map-c', 'map-root']))
    await aiAdds(session, tab)
    expect(tab.tree.nodes['map-b']).toBeUndefined()
  })
})
