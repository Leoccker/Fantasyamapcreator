import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { afterEach, describe, expect, it } from 'vitest'
import { generate } from '../../core/generate'
import { addIcon, addMarker, addRiver, addRoute, patchItem } from '../../core/items'
import type { LiveViewEvent } from '../../core/liveProtocol'
import { LiveBridge } from '../liveBridge'
import { MapSession } from '../session'
import { registerEditorView } from './editorView'

const SAMPLE_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg=='

function parseTextContent(result: Awaited<ReturnType<Client['callTool']>>) {
  const content = result.content as { type: string; text?: string }[]
  const text = content.find((c) => c.type === 'text')?.text
  expect(text).toBeDefined()
  return JSON.parse(text!)
}

async function openSse(url: string): Promise<{ nextFrame(): Promise<{ event: string; data: unknown }>; close(): void }> {
  const controller = new AbortController()
  const res = await fetch(url, { signal: controller.signal })
  if (!res.ok || !res.body) throw new Error(`SSE failed: ${res.status}`)

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  const queue: { event: string; data: unknown }[] = []
  const waiters: ((f: { event: string; data: unknown }) => void)[] = []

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
          const event = lines.find((l) => l.startsWith('event:'))?.slice(6).trim() ?? 'message'
          const dataLine = lines
            .filter((l) => l.startsWith('data:'))
            .map((l) => l.slice(5).trim())
            .join('\n')
          if (dataLine) {
            const frame = { event, data: JSON.parse(dataLine) }
            const w = waiters.shift()
            if (w) w(frame)
            else queue.push(frame)
          }
          idx = buffer.indexOf('\n\n')
        }
      }
    } catch {
      // closed
    }
  }
  void pump()

  return {
    nextFrame() {
      const queued = queue.shift()
      if (queued) return Promise.resolve(queued)
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Timeout waiting for SSE')), 4000)
        waiters.push((f) => {
          clearTimeout(timer)
          resolve(f)
        })
      })
    },
    close() {
      controller.abort()
    },
  }
}

describe('editor_view MCP tool', () => {
  const bridges: LiveBridge[] = []

  afterEach(async () => {
    await Promise.all(bridges.splice(0).map((b) => b.stop()))
  })

  async function setup() {
    const session = new MapSession()
    const liveBridge = new LiveBridge(session, 'http://localhost:5173')
    bridges.push(liveBridge)
    const server = new McpServer({ name: 'test-editor-view', version: '0.1.0' })
    registerEditorView({ server, session, liveBridge })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'test-client', version: '0.1.0' })
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
    return { client, session, liveBridge }
  }

  it('returns connected: false when no browser tab is connected and rejects set', async () => {
    const { client } = await setup()
    const getRes = parseTextContent(await client.callTool({ name: 'editor_view', arguments: { action: 'get' } }))
    expect(getRes).toEqual({ ok: true, connected: false, clients: 0, view: null, item: null })

    const setRes = await client.callTool({ name: 'editor_view', arguments: { action: 'set', layers: { grid: true } } })
    expect(setRes.isError).toBe(true)
  })

  it('resolves selected markers (with notes/icon), summarizes routes/rivers, and ignores stale mapRev', async () => {
    const { client, session, liveBridge } = await setup()
    let world = generate({ seed: 'view-tool', width: 800, height: 500, cellCount: 1000, continents: 2, waterPct: 55, kingdoms: 2 })
    const [withIcon, iconId] = addIcon(world, 'Escudo', SAMPLE_PNG)!
    const [withMarker, markerSel] = addMarker(withIcon, 'castle', 300, 220, iconId)
    world = patchItem(withMarker, markerSel, { name: 'Forte Real', notes: 'Guarda o passo norte.' })
    const [withRoute, routeSel] = addRoute(world, 'road', [50, 50, 120, 90, 200, 140], 'Estrada do Rei')!
    const [withRiver, riverSel] = addRiver(withRoute, [0, 1, 2, 3], { name: 'Rio Claro', waypoints: [10, 10, 90, 90] })!
    session.setWorld(withRiver, null, { reason: 'generate_world' })

    const status = await liveBridge.start({ port: 0 })
    const sse = await openSse(`${status.url}/events?token=${encodeURIComponent(status.token!)}&delta=1&clientId=tab-1`)
    try {
      await sse.nextFrame() // initial sync

      const postView = (selection: unknown, mapRev = session.rev) =>
        fetch(`${status.url}/view`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${status.token}` },
          body: JSON.stringify({
            clientId: 'tab-1',
            mapRev,
            selection,
            layers: { rivers: true, grid: false, tint: true },
          }),
        })

      // 1. Marker selection -> full marker with notes and icon
      expect((await postView(markerSel)).status).toBe(200)
      const markerView = parseTextContent(await client.callTool({ name: 'editor_view', arguments: { action: 'get' } }))
      expect(markerView.ok).toBe(true)
      expect(markerView.connected).toBe(true)
      expect(markerView.clients).toBe(1)
      expect(markerView.item).toMatchObject({
        type: 'marker',
        id: markerSel.id,
        name: 'Forte Real',
        notes: 'Guarda o passo norte.',
        icon: iconId,
      })

      // 2. Route selection -> concise summary without points array
      expect((await postView(routeSel)).status).toBe(200)
      const routeView = parseTextContent(await client.callTool({ name: 'editor_view', arguments: { action: 'get' } }))
      expect(routeView.item).toEqual({
        type: 'route',
        id: routeSel.id,
        kind: 'road',
        name: 'Estrada do Rei',
        pointCount: 3,
      })
      expect(routeView.item.points).toBeUndefined()

      // 3. River selection -> concise summary without cells/flow arrays
      expect((await postView(riverSel)).status).toBe(200)
      const riverView = parseTextContent(await client.callTool({ name: 'editor_view', arguments: { action: 'get' } }))
      expect(riverView.item).toEqual({
        type: 'river',
        id: riverSel.id,
        name: 'Rio Claro',
        cellCount: 4,
        waypointCount: 2,
      })
      expect(riverView.item.cells).toBeUndefined()
      expect(riverView.item.flow).toBeUndefined()

      // 4. Stale mapRev from another map -> view returned, item is null
      expect((await postView(markerSel, 0)).status).toBe(200)
      const staleView = parseTextContent(await client.callTool({ name: 'editor_view', arguments: { action: 'get' } }))
      expect(staleView.view.selection).toEqual(markerSel)
      expect(staleView.item).toBeNull()

      // 5. set with valid selection & layers -> delivers SSE view event and updates mapRev so get resolves item even after stale mapRev
      const setOk = parseTextContent(
        await client.callTool({
          name: 'editor_view',
          arguments: { action: 'set', selection: markerSel, layers: { grid: true, tint: false } },
        }),
      )
      expect(setOk).toEqual({ ok: true, delivered: 1 })
      const frame = await sse.nextFrame()
      expect(frame.event).toBe('view')
      expect(frame.data as LiveViewEvent).toMatchObject({
        sessionId: session.id,
        selection: markerSel,
        layers: { grid: true, tint: false },
      })
      const afterSet = parseTextContent(await client.callTool({ name: 'editor_view', arguments: { action: 'get' } }))
      expect(afterSet.view.selection).toEqual(markerSel)
      expect(afterSet.item).toMatchObject({ type: 'marker', id: markerSel.id, name: 'Forte Real' })

      // 6. set with non-existent item -> error in Portuguese
      const badSel = await client.callTool({
        name: 'editor_view',
        arguments: { action: 'set', selection: { type: 'marker', id: 999999 } },
      })
      expect(badSel.isError).toBe(true)
      const errText = (badSel.content as { type: string; text?: string }[])[0]?.text ?? ''
      expect(errText).toContain('não existe')

      // 7. Seleção de uma aba em outro mapa é resolvida no mapa dela, não no do agente.
      const rootId = session.mapId!
      const child = generate({ seed: 'view-child', width: 800, height: 500, cellCount: 1000, continents: 1, waterPct: 45, kingdoms: 1 })
      const childId = session.addSubmap(child, { minX: 0, minY: 0, maxX: 100, maxY: 100 })
      await fetch(`${status.url}/view`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${status.token}` },
        body: JSON.stringify({ clientId: 'tab-1', mapId: rootId, mapRev: 1, selection: markerSel, layers: {} }),
      })
      expect(session.mapId).toBe(childId)
      const other = parseTextContent(await client.callTool({ name: 'editor_view', arguments: { action: 'get' } }))
      expect(other.map).toEqual({ id: rootId, label: 'view-tool', current: false })
      expect(other.item).toMatchObject({ name: 'Forte Real' })
    } finally {
      sse.close()
    }
  })
})
