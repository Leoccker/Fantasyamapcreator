import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { generate } from '../core/generate'
import { addMarker } from '../core/items'
import { changedWorldKeys, type LiveViewEvent, type LiveWorldEvent } from '../core/liveProtocol'
import { createSubmap } from '../core/submap'
import { parseWorld, serializeWorld, serializeWorldKeys } from '../core/world'
import { LiveBridge } from './liveBridge'
import { instanceFile, listInstances } from './liveRegistry'
import { MapSession } from './session'

interface SseFrame<T = unknown> {
  event: string
  data: T
}

async function openSse(url: string): Promise<{
  nextFrame(): Promise<SseFrame>
  nextEvent(): Promise<LiveWorldEvent>
  close(): void
}> {
  const controller = new AbortController()
  const res = await fetch(url, { signal: controller.signal })
  if (!res.ok || !res.body) throw new Error(`SSE failed: ${res.status}`)

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  const queue: SseFrame[] = []
  const waiters: ((ev: SseFrame) => void)[] = []

  const pump = async () => {
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        let idx = buffer.indexOf('\n\n')
        while (idx !== -1) {
          const block = buffer.slice(0, idx)
          buffer = buffer.slice(idx + 2)
          const lines = block.split('\n')
          const eventLine = lines.find((l) => l.startsWith('event:'))
          const event = eventLine ? eventLine.slice(6).trim() : 'message'
          const dataLine = lines
            .filter((l) => l.startsWith('data:'))
            .map((l) => l.slice(5).trim())
            .join('\n')
          if (dataLine) {
            const frame: SseFrame = { event, data: JSON.parse(dataLine) }
            const waiter = waiters.shift()
            if (waiter) waiter(frame)
            else queue.push(frame)
          }
          idx = buffer.indexOf('\n\n')
        }
      }
    } catch {
      // stream closed on teardown
    }
  }
  void pump()

  const nextFrame = () => {
    const queued = queue.shift()
    if (queued) return Promise.resolve(queued)
    return new Promise<SseFrame>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timeout waiting for SSE event')), 4000)
      waiters.push((ev) => {
        clearTimeout(timer)
        resolve(ev)
      })
    })
  }

  return {
    nextFrame,
    async nextEvent() {
      const f = await nextFrame()
      return f.data as LiveWorldEvent
    },
    close() {
      controller.abort()
    },
  }
}

describe('LiveBridge', () => {
  const bridges: LiveBridge[] = []

  afterEach(async () => {
    await Promise.all(bridges.splice(0).map((b) => b.stop()))
  })

  it('enforces auth, loopback CORS, streams MCP edits via legacy SSE, and accepts browser edits with conflict detection', async () => {
    const session = new MapSession()
    const bridge = new LiveBridge(session, 'http://localhost:5173')
    bridges.push(bridge)

    const status = await bridge.start({ port: 0 })
    expect(status.running).toBe(true)
    expect(status.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
    expect(status.token).toBeTruthy()
    expect(status.connectUrl).toContain('http://localhost:5173/?mcp=')

    // 1. Auth required
    const unauth = await fetch(`${status.url}/health`)
    expect(unauth.status).toBe(401)

    const wrongToken = await fetch(`${status.url}/health`, { headers: { Authorization: 'Bearer wrong' } })
    expect(wrongToken.status).toBe(401)

    // 2. Authorized health + strict loopback CORS
    const okHealth = await fetch(`${status.url}/health`, {
      headers: { Authorization: `Bearer ${status.token}`, Origin: 'http://localhost:5173' },
    })
    expect(okHealth.status).toBe(200)
    expect(okHealth.headers.get('access-control-allow-origin')).toBe('http://localhost:5173')
    expect(await okHealth.json()).toEqual({ ok: true, rev: 0, hasWorld: false, clients: 0, sessionId: session.id })

    const evilCors = await fetch(`${status.url}/health`, {
      headers: { Authorization: `Bearer ${status.token}`, Origin: 'https://evil.example' },
    })
    expect(evilCors.headers.get('access-control-allow-origin')).toBeNull()

    // 3. Connect legacy SSE client (no delta=1) and receive initial sync
    const sse = await openSse(`${status.url}/events?token=${encodeURIComponent(status.token!)}`)
    try {
      const initial = await sse.nextEvent()
      expect(initial.rev).toBe(0)
      expect(initial.sessionId).toBe(session.id)
      expect(initial.worldJson).toBeNull()

      // 4. MCP generates world -> pushed over SSE
      const w1 = generate({ seed: 'bridge-test', width: 1000, height: 625, cellCount: 1500, continents: 2, waterPct: 55, kingdoms: 2 })
      session.setWorld(w1, null, { reason: 'generate_world' })

      const genEv = await sse.nextEvent()
      expect(genEv.rev).toBe(1)
      expect(genEv.sessionId).toBe(session.id)
      expect(genEv.source).toBe('mcp')
      expect(genEv.reason).toBe('generate_world')
      expect(genEv.replaced).toBe(true)
      expect(genEv.worldJson).toBeTruthy()
      expect(parseWorld(genEv.worldJson!).seed).toBe('bridge-test')

      // 5. MCP edits with highlights -> legacy client still receives full worldJson
      session.edit((w) => addMarker(w, 'port', 420, 260)[0], {
        reason: 'manage_markers',
        highlights: [{ kind: 'point', x: 420, y: 260, label: 'Porto Vivo' }],
      })
      const editEv = await sse.nextEvent()
      expect(editEv.rev).toBe(2)
      expect(editEv.replaced).toBe(false)
      expect(editEv.worldJson).toBeTruthy()
      expect(editEv.delta).toBeUndefined()
      expect(editEv.highlights).toEqual([{ kind: 'point', x: 420, y: 260, label: 'Porto Vivo' }])

      // 6. Browser pushes edit cleanly (matching baseRev -> conflict: false)
      const [browserEdited] = addMarker(session.world!, 'castle', 500, 320)
      const pushRes = await fetch(`${status.url}/world`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${status.token}`,
        },
        body: JSON.stringify({
          worldJson: serializeWorld(browserEdited),
          baseRev: 2,
          sessionId: session.id,
          clientId: 'tab-1',
          reason: 'browser_edit',
        }),
      })
      expect(pushRes.status).toBe(200)
      const pushBody = await pushRes.json()
      expect(pushBody).toEqual({ ok: true, rev: 3, conflict: false, sessionId: session.id })
      expect(session.world?.markers.length).toBe(browserEdited.markers.length)

      // Broadcast includes clientId so tab-1 can ignore its own echo
      const echoEv = await sse.nextEvent()
      expect(echoEv.rev).toBe(3)
      expect(echoEv.clientId).toBe('tab-1')

      // Browser edit is undoable in MapSession
      expect(session.undo().changed).toBe(true)
      expect(session.world?.markers.length).toBe(browserEdited.markers.length - 1)
      await sse.nextEvent() // rev 4 (undo)

      // 7. Browser pushes with stale baseRev -> last-write-wins with conflict: true
      const stalePush = await fetch(`${status.url}/world`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${status.token}`,
        },
        body: JSON.stringify({
          worldJson: serializeWorld(browserEdited),
          baseRev: 2, // stale; session is at rev 4
          clientId: 'tab-1',
        }),
      })
      const staleBody = await stalePush.json()
      expect(staleBody).toEqual({ ok: true, rev: 5, conflict: true, sessionId: session.id })
    } finally {
      sse.close()
    }
  })

  it('streams deltas to ?delta=1 clients, serves GET /world resync, and validates POST /world deltas + 409 needFull', async () => {
    const session = new MapSession()
    const bridge = new LiveBridge(session, 'http://localhost:5173')
    bridges.push(bridge)
    const status = await bridge.start({ port: 0 })

    const w1 = generate({ seed: 'delta-test', width: 800, height: 500, cellCount: 1000, continents: 2, waterPct: 55, kingdoms: 2 })
    session.setWorld(w1, null, { reason: 'generate_world' })

    const deltaSse = await openSse(`${status.url}/events?token=${encodeURIComponent(status.token!)}&delta=1&clientId=tab-delta`)
    const legacySse = await openSse(`${status.url}/events?token=${encodeURIComponent(status.token!)}`)
    try {
      const initDelta = await deltaSse.nextEvent()
      const initLegacy = await legacySse.nextEvent()
      expect(initDelta.rev).toBe(1)
      expect(initDelta.worldJson).toBeTruthy()
      expect(initLegacy.worldJson).toBeTruthy()

      // Incremental edit -> delta client gets delta only, legacy gets full worldJson
      session.edit((w) => addMarker(w, 'city', 300, 200)[0], { reason: 'manage_markers' })
      const evDelta = await deltaSse.nextEvent()
      const evLegacy = await legacySse.nextEvent()

      expect(evDelta.rev).toBe(2)
      expect(evDelta.baseRev).toBe(1)
      expect(evDelta.sessionId).toBe(session.id)
      expect(evDelta.worldJson).toBeNull()
      expect(Object.keys(evDelta.delta!.set).sort()).toEqual(['markers', 'nextId'])

      expect(evLegacy.rev).toBe(2)
      expect(evLegacy.worldJson).toBeTruthy()
      expect(evLegacy.delta).toBeUndefined()

      // GET /world returns full snapshot with reason: 'resync'
      const resyncRes = await fetch(`${status.url}/world`, { headers: { Authorization: `Bearer ${status.token}` } })
      expect(resyncRes.status).toBe(200)
      const resyncEv = (await resyncRes.json()) as LiveWorldEvent
      expect(resyncEv.rev).toBe(2)
      expect(resyncEv.sessionId).toBe(session.id)
      expect(resyncEv.reason).toBe('resync')
      expect(resyncEv.replaced).toBe(false)
      expect(resyncEv.worldJson).toBeTruthy()
      expect(parseWorld(resyncEv.worldJson!).markers.length).toBe(session.world!.markers.length)

      // POST /world with valid delta
      const prevWorld = session.world!
      const [nextWorld] = addMarker(prevWorld, 'village', 350, 220)
      const keys = changedWorldKeys(prevWorld, nextWorld)
      const deltaPush = await fetch(`${status.url}/world`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${status.token}` },
        body: JSON.stringify({
          delta: { set: serializeWorldKeys(nextWorld, keys) },
          baseRev: 2,
          sessionId: session.id,
          clientId: 'tab-delta',
          reason: 'browser_edit',
        }),
      })
      expect(deltaPush.status).toBe(200)
      expect(await deltaPush.json()).toEqual({ ok: true, rev: 3, conflict: false, sessionId: session.id })
      expect(session.world!.markers.length).toBe(nextWorld.markers.length)
      await deltaSse.nextEvent()
      await legacySse.nextEvent()

      // POST /world with delta and stale baseRev -> 409 needFull
      const staleDelta = await fetch(`${status.url}/world`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${status.token}` },
        body: JSON.stringify({
          delta: { set: { nextId: session.world!.nextId + 1 } },
          baseRev: 2,
          sessionId: session.id,
          clientId: 'tab-delta',
        }),
      })
      expect(staleDelta.status).toBe(409)
      expect(await staleDelta.json()).toMatchObject({ ok: false, rev: 3, conflict: true, needFull: true, sessionId: session.id })

      // POST /world with delta and mismatched sessionId -> 409 needFull
      const wrongSessionDelta = await fetch(`${status.url}/world`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${status.token}` },
        body: JSON.stringify({
          delta: { set: { nextId: session.world!.nextId + 1 } },
          baseRev: 3,
          sessionId: 'other-session-id',
          clientId: 'tab-delta',
        }),
      })
      expect(wrongSessionDelta.status).toBe(409)
      expect(await wrongSessionDelta.json()).toMatchObject({ ok: false, conflict: true, needFull: true, sessionId: session.id })

      // POST /world with delta containing __proto__ or unknown key -> 400
      const protoDelta = await fetch(`${status.url}/world`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${status.token}` },
        body: `{"delta":{"set":{"__proto__":{"polluted":true}}},"baseRev":3,"sessionId":"${session.id}"}`,
      })
      expect(protoDelta.status).toBe(400)
      expect(({} as Record<string, unknown>).polluted).toBeUndefined()

      // Replaced world sends full worldJson even to delta client
      const w2 = generate({ seed: 'delta-test-2', width: 800, height: 500, cellCount: 1000, continents: 2, waterPct: 55, kingdoms: 1 })
      session.setWorld(w2, null, { reason: 'generate_world' })
      const replacedEv = await deltaSse.nextEvent()
      expect(replacedEv.replaced).toBe(true)
      expect(replacedEv.worldJson).toBeTruthy()
      expect(replacedEv.delta).toBeUndefined()
    } finally {
      deltaSse.close()
      legacySse.close()
    }
  })

  it('emits replaced: true and clears stale selection when undo/redo crosses createSubmap', async () => {
    const session = new MapSession()
    const bridge = new LiveBridge(session, 'http://localhost:5173')
    bridges.push(bridge)
    const status = await bridge.start({ port: 0 })

    const parent = generate({ seed: 'undo-submap-bridge', width: 800, height: 500, cellCount: 1200, continents: 1, waterPct: 45, kingdoms: 2 })
    session.setWorld(parent, null, { reason: 'generate_world' })

    const deltaSse = await openSse(`${status.url}/events?token=${encodeURIComponent(status.token!)}&delta=1&clientId=tab-sub`)
    try {
      await deltaSse.nextEvent() // initial rev 1

      // Edit into a submap (different points array -> replaced: true)
      const crop = { minX: 150, minY: 100, maxX: 600, maxY: 380 }
      session.addSubmap(createSubmap(parent, { crop, size: 'small', detail: 0.2 }), crop)
      const subEv = await deltaSse.nextEvent()
      expect(subEv.replaced).toBe(true)
      expect(subEv.worldJson).toBeTruthy()
      expect(subEv.delta).toBeUndefined()

      // Store a selection on the submap
      const subMarker = session.world!.markers[0] ?? { id: 1 }
      await fetch(`${status.url}/view`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${status.token}` },
        body: JSON.stringify({
          clientId: 'tab-sub',
          mapRev: subEv.rev,
          selection: { type: 'marker', id: subMarker.id },
          layers: { rivers: true },
        }),
      })
      expect(bridge.getView('tab-sub')?.selection).toEqual({ type: 'marker', id: subMarker.id })

      // Undo back to parent -> replaced: true, full worldJson, selection cleared
      expect(session.undo().changed).toBe(true)
      const undoEv = await deltaSse.nextEvent()
      expect(undoEv.replaced).toBe(true)
      expect(undoEv.worldJson).toBeTruthy()
      expect(undoEv.delta).toBeUndefined()
      expect(parseWorld(undoEv.worldJson!).seed).toBe(parent.seed)
      expect(bridge.getView('tab-sub')?.selection).toBeNull()

      // Select something on parent, then redo back into submap -> replaced: true, selection cleared
      await fetch(`${status.url}/view`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${status.token}` },
        body: JSON.stringify({
          clientId: 'tab-sub',
          mapRev: undoEv.rev,
          selection: { type: 'marker', id: parent.markers[0].id },
          layers: { rivers: true },
        }),
      })
      expect(session.redo().changed).toBe(true)
      const redoEv = await deltaSse.nextEvent()
      expect(redoEv.replaced).toBe(true)
      expect(redoEv.worldJson).toBeTruthy()
      expect(redoEv.delta).toBeUndefined()
      expect(parseWorld(redoEv.worldJson!).params.region).toBeDefined()
      expect(bridge.getView('tab-sub')?.selection).toBeNull()
    } finally {
      deltaSse.close()
    }
  })

  it('handles POST /view validation, SSE view delivery, selection reset on replaced, and cleanup on disconnect', async () => {
    const session = new MapSession()
    const bridge = new LiveBridge(session, 'http://localhost:5173')
    bridges.push(bridge)
    const status = await bridge.start({ port: 0 })

    const w1 = generate({ seed: 'view-test', width: 800, height: 500, cellCount: 1000, continents: 2, waterPct: 55, kingdoms: 2 })
    session.setWorld(w1, null, { reason: 'generate_world' })
    const marker = w1.markers[0]

    const sseA = await openSse(`${status.url}/events?token=${encodeURIComponent(status.token!)}&delta=1&clientId=tab-a`)
    const sseB = await openSse(`${status.url}/events?token=${encodeURIComponent(status.token!)}&delta=1&clientId=tab-b`)
    try {
      await sseA.nextEvent()
      await sseB.nextEvent()

      // Valid POST /view
      const okView = await fetch(`${status.url}/view`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${status.token}` },
        body: JSON.stringify({
          clientId: 'tab-a',
          mapRev: 1,
          selection: { type: 'marker', id: marker.id },
          layers: { rivers: true, grid: true, tint: false },
        }),
      })
      expect(okView.status).toBe(200)
      expect(bridge.getView('tab-a')).toMatchObject({
        clientId: 'tab-a',
        mapRev: 1,
        selection: { type: 'marker', id: marker.id },
        layers: { rivers: true, grid: true, tint: false },
      })
      expect(bridge.getView()?.clientId).toBe('tab-a')

      // Invalid POST /view payloads -> 400
      const invalidCases = [
        { clientId: '', selection: null, layers: {} },
        { clientId: 'tab-a', selection: { type: 'dragon', id: 1 }, layers: {} },
        { clientId: 'tab-a', selection: { type: 'marker', id: 0 }, layers: {} },
        { clientId: 'tab-a', selection: null, layers: { unknownLayer: true } },
        { clientId: 'tab-a', selection: null, layers: { rivers: 'yes' } },
      ]
      for (const payload of invalidCases) {
        const res = await fetch(`${status.url}/view`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${status.token}` },
          body: JSON.stringify(payload),
        })
        expect(res.status).toBe(400)
      }

      // Targeted sendView only delivers to tab-a
      const deliveredOne = bridge.sendView({ targetClientId: 'tab-a', layers: { tint: true } })
      expect(deliveredOne).toBe(1)
      const viewFrame = await sseA.nextFrame()
      expect(viewFrame.event).toBe('view')
      expect(viewFrame.data as LiveViewEvent).toEqual({
        sessionId: session.id,
        mapId: session.mapId,
        targetClientId: 'tab-a',
        layers: { tint: true },
      })
      expect(bridge.getView('tab-a')?.layers.tint).toBe(true)

      // Broadcast sendView delivers to both tabs
      const deliveredAll = bridge.sendView({ selection: null })
      expect(deliveredAll).toBe(2)
      expect((await sseA.nextFrame()).event).toBe('view')
      expect((await sseB.nextFrame()).event).toBe('view')

      // Re-select marker, then replace world -> selection cleared on stored view
      await fetch(`${status.url}/view`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${status.token}` },
        body: JSON.stringify({
          clientId: 'tab-a',
          mapRev: 1,
          selection: { type: 'marker', id: marker.id },
          layers: { rivers: true },
        }),
      })
      const w2 = generate({ seed: 'view-test-2', width: 800, height: 500, cellCount: 1000, continents: 2, waterPct: 55, kingdoms: 1 })
      session.setWorld(w2, null, { reason: 'generate_world' })
      await sseA.nextEvent()
      await sseB.nextEvent()
      expect(bridge.getView('tab-a')?.selection).toBeNull()
    } finally {
      sseA.close()
      sseB.close()
    }

    // Closing SSE removes client's view record
    await new Promise((r) => setTimeout(r, 50))
    expect(bridge.getView('tab-a')).toBeNull()
  })

  it('publishes discovery metadata, resolves waitForClient when a tab connects, and cleans up on stop', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fmc-disc-'))
    const session = new MapSession()
    const bridge = new LiveBridge(session, 'http://localhost:5173')
    bridges.push(bridge)

    try {
      const status = await bridge.start({ port: 0, registryDir: dir })
      const discFile = instanceFile(dir, status.port!)
      expect(listInstances(dir).map((i) => i.url)).toEqual([status.url])
      const saved = JSON.parse(fs.readFileSync(discFile, 'utf8'))
      expect(saved).toMatchObject({ url: status.url, token: status.token, pid: process.pid })

      // waitForClient resolves as soon as an SSE tab attaches
      const waitPromise = bridge.waitForClient(2000)
      const sse = await openSse(`${status.url}/events?token=${encodeURIComponent(status.token!)}`)
      try {
        expect(await waitPromise).toBe(true)
        expect(bridge.status().clients).toBe(1)
      } finally {
        sse.close()
      }

      await bridge.stop()
      expect(fs.existsSync(discFile)).toBe(false)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('fails loudly when the port is busy and only takes it over from another instance on request', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fmc-busy-'))
    const first = new LiveBridge(new MapSession(), 'http://localhost:5173')
    const second = new LiveBridge(new MapSession(), 'http://localhost:5173')
    bridges.push(first, second)

    try {
      const { port } = await first.start({ port: 0, registryDir: dir })

      await expect(second.start({ port: port!, registryDir: dir })).rejects.toThrow(/em uso por outra instância.*takeover/)
      expect(second.status()).toMatchObject({ running: false, port: null, token: null })
      expect(first.running).toBe(true)

      const taken = await second.start({ port: port!, registryDir: dir, takeover: true })
      expect(taken.port).toBe(port)
      expect(first.running).toBe(false)
      expect(listInstances(dir).map((i) => i.token)).toEqual([taken.token])

      await expect(second.start({ port: port! + 1 })).rejects.toThrow(/já ativo na porta/)

      // Dono desconhecido (sem registro): nunca assume a porta, mesmo com takeover.
      const empty = fs.mkdtempSync(path.join(dir, 'empty-'))
      await expect(first.start({ port: port!, registryDir: empty, takeover: true })).rejects.toThrow(/em uso por outro processo/)
      expect(second.running).toBe(true)
    } finally {
      await Promise.all([first.stop(), second.stop()])
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps agent and tab on independent maps (tree=1, ?mapId, /delete, old tabs)', async () => {
    const session = new MapSession()
    const bridge = new LiveBridge(session, 'http://localhost:5173')
    bridges.push(bridge)
    const status = await bridge.start({ port: 0 })
    const gen = (seed: string) => generate({ seed, width: 600, height: 375, cellCount: 1000, continents: 1, waterPct: 45, kingdoms: 1 })
    const parent = gen('two-owners')
    const child = gen('two-owners-child')
    session.setWorld(parent, null, { reason: 'generate_world' })
    const rootId = session.mapId!
    const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${status.token}` }
    const post = (path: string, body: unknown) => fetch(`${status.url}${path}`, { method: 'POST', headers, body: JSON.stringify(body) })
    const url = `${status.url}/events?token=${encodeURIComponent(status.token!)}&delta=1`

    const tab = await openSse(`${url}&tree=1&clientId=tab-new`)
    const old = await openSse(`${url}&clientId=tab-old`)
    try {
      expect(await tab.nextFrame()).toMatchObject({
        event: 'tree',
        data: { reason: 'sync', agentMapId: rootId, maps: [{ id: rootId, parentId: null, rev: 1 }], sessionId: session.id },
      })
      await old.nextEvent()

      const childId = session.addSubmap(child, { minX: 10, minY: 10, maxX: 200, maxY: 150 })
      expect(await tab.nextFrame()).toMatchObject({ event: 'tree', data: { reason: 'create_submap', agentMapId: childId, rev: 2 } })
      expect(await old.nextEvent()).toMatchObject({ replaced: true, mapId: childId, rev: 2 })

      // A aba edita o pai com o agente no filho: os dois mapas ficam intactos.
      const [edited] = addMarker(parent, 'castle', 100, 100)
      const delta = { set: serializeWorldKeys(edited, changedWorldKeys(parent, edited)) }
      const push = await post('/world', { delta, mapId: rootId, baseRev: 1, sessionId: session.id, clientId: 'tab-new' })
      expect(await push.json()).toEqual({ ok: true, rev: 3, conflict: false, sessionId: session.id })
      expect(session.world).toBe(child)
      expect(session.worldOf(rootId)!.markers.length).toBe(edited.markers.length)
      expect(await tab.nextFrame()).toMatchObject({ event: 'world', data: { mapId: rootId, baseRev: 1, rev: 3, worldJson: null } })

      // Edição do agente chega às duas; a antiga não viu a do pai.
      session.edit((w) => addMarker(w, 'city', 200, 100)[0])
      expect(await tab.nextFrame()).toMatchObject({ data: { mapId: childId, baseRev: 2, rev: 4 } })
      expect(await old.nextEvent()).toMatchObject({ mapId: childId, baseRev: 2, rev: 4 })

      const got = await (await fetch(`${status.url}/world?mapId=${rootId}`, { headers })).json()
      expect(got).toMatchObject({ rev: 3, mapId: rootId })
      expect((await fetch(`${status.url}/world?mapId=map-nope`, { headers })).status).toBe(404)

      // Aba antiga parada no pai não sobrescreve o filho.
      const stale = await post('/world', { worldJson: serializeWorld(edited), baseRev: 4, sessionId: session.id })
      expect(stale.status).toBe(409)
      expect((await stale.json()).error).toContain('Recarregue')
      const foreign = await post('/world', { worldJson: serializeWorld(edited), mapId: rootId, sessionId: 'other' })
      expect(foreign.status).toBe(409)
      expect((await foreign.json()).needFull).toBeUndefined()

      // Entradas inválidas do navegador.
      const worldJson = serializeWorld(child)
      const bad = [
        { mapId: '__proto__' },
        { mapId: 'map-new', node: { parentId: 'constructor' } },
        { mapId: 'map-new', node: { parentId: rootId, crop: { minX: 5, minY: 0, maxX: 1, maxY: 9 } } },
        { mapId: 'map-new', node: { parentId: rootId, crop: { minX: '0', minY: 0, maxX: 1, maxY: 9 } } },
      ]
      for (const extra of bad) expect((await post('/world', { worldJson, ...extra })).status).toBe(400)
      expect((await post('/world', { worldJson, mapId: 'map-new' })).status).toBe(404)

      // Seleção do agente não conta para a aba que está em outro mapa.
      expect((await post('/view', { clientId: 'tab-new', mapId: rootId, selection: null, layers: {} })).status).toBe(200)
      expect(bridge.tabsOn(rootId)).toBe(1)
      expect(bridge.tabsOn(childId)).toBe(1)
      expect(bridge.sendView({ selection: { type: 'marker', id: 1 } })).toBe(1)
      expect(bridge.getView('tab-new')!.selection).toBeNull()
      expect((await tab.nextFrame()).data).toMatchObject({ mapId: childId })
      await old.nextFrame()

      expect((await post('/delete', { mapId: rootId })).status).toBe(400)
      expect((await post('/delete', { mapId: 'map-nope' })).status).toBe(200)
      expect((await post('/delete', { mapId: childId, clientId: 'tab-new' })).status).toBe(200)
      expect(await tab.nextFrame()).toMatchObject({
        event: 'tree',
        data: { reason: 'browser_delete', source: 'browser', clientId: 'tab-new', agentMapId: rootId },
      })
      expect(await old.nextEvent()).toMatchObject({ mapId: rootId, replaced: true })
      expect(session.worldOf(childId)).toBeUndefined()
    } finally {
      tab.close()
      old.close()
    }
  })
})
