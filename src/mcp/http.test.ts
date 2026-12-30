// End-to-end tests for the hosted Streamable HTTP entrypoint: isolation, limits, idle sweep and per-session live-preview routes.
import fs from 'node:fs'
import net, { type AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { configFromEnv, createHttpApp, type HttpConfig } from './http'
import { createQueue, ipKey } from './net'
import { parseTextContent } from './testHarness'

const apps: ReturnType<typeof createHttpApp>[] = []
const clients: Client[] = []

afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close().catch(() => {})))
  for (const app of apps.splice(0)) {
    await app.closeAll()
    app.server.closeAllConnections()
    await new Promise<void>((r) => app.server.close(() => r()))
  }
})

async function startApp(overrides: Partial<HttpConfig> = {}, now?: () => number) {
  const cfg: HttpConfig = { ...configFromEnv({}), publicUrl: 'https://fablemap.test', ...overrides }
  const app = createHttpApp(cfg, now)
  apps.push(app)
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
  return { app, base }
}

async function connect(base: string, ip = '203.0.113.7') {
  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
    requestInit: { headers: { 'x-forwarded-for': ip } },
  })
  const client = new Client({ name: 'http-test', version: '0.1.0' })
  await client.connect(transport)
  clients.push(client)
  return { client, transport }
}

function rawInitialize(base: string, ip: string) {
  return fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'x-forwarded-for': ip },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'raw', version: '1' } },
    }),
  }).then(async (res) => {
    await res.body?.cancel()
    return res.status
  })
}

describe('hosted MCP over HTTP', () => {
  it('hides disk paths, supports huge maps, caps render width and serves the live-preview of its own session only', async () => {
    const { base } = await startApp()
    const { client } = await connect(base)

    const { tools } = await client.listTools()
    for (const tool of tools) {
      const props = Object.keys((tool.inputSchema as { properties?: object }).properties ?? {})
      expect(props, tool.name).not.toContain('filePath')
      expect(props, tool.name).not.toContain('outputPath')
    }
    for (const name of ['generate_world', 'create_submap', 'import_svg_outline']) {
      const tool = tools.find((t) => t.name === name)!
      const sizeProp = (tool.inputSchema as { properties?: { size?: { enum?: string[] } } }).properties?.size
      expect(sizeProp?.enum, name).toContain('huge')
    }

    const huge = parseTextContent(
      await client.callTool({ name: 'generate_world', arguments: { size: 'huge', seed: 'h-huge', kingdoms: 1, placesDensity: 'none' } }),
    )
    expect(huge.ok).toBe(true)
    expect(huge.summary.meta.width).toBe(3200)
    expect(huge.summary.meta.height).toBe(2000)
    expect(huge.summary.meta.cellCount).toBeGreaterThanOrEqual(30000)

    const hugeSubmap = parseTextContent(
      await client.callTool({
        name: 'create_submap',
        arguments: { crop: { minX: 100, minY: 100, maxX: 1100, maxY: 725 }, size: 'huge', detail: 0 },
      }),
    )
    expect(hugeSubmap.ok).toBe(true)
    expect(hugeSubmap.summary.meta.width).toBe(3200)
    expect(hugeSubmap.summary.meta.height).toBe(2000)

    const nestedSubmap = parseTextContent(
      await client.callTool({
        name: 'create_submap',
        arguments: { crop: { minX: 100, minY: 100, maxX: 1100, maxY: 725 }, size: 'small', detail: 0 },
      }),
    )
    expect(nestedSubmap.ok).toBe(true)
    expect(nestedSubmap.summary.meta.width).toBe(1000)
    // Hosted mode keeps only the immediate parent across topology replacements to bound RAM.
    const undoToParent = parseTextContent(await client.callTool({ name: 'undo_redo', arguments: { action: 'undo' } }))
    expect(undoToParent.changed).toBe(true)
    expect(undoToParent.status.canUndo).toBe(false)
    const undoAgain = parseTextContent(await client.callTool({ name: 'undo_redo', arguments: { action: 'undo' } }))
    expect(undoAgain.changed).toBe(false)

    const hugeSvg = parseTextContent(
      await client.callTool({
        name: 'import_svg_outline',
        arguments: {
          svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 100"><ellipse cx="80" cy="50" rx="60" ry="35" fill="#000"/></svg>',
          size: 'huge',
          seed: 'h-svg',
          kingdoms: 1,
          placesDensity: 'none',
        },
      }),
    )
    expect(hugeSvg.ok).toBe(true)
    expect(Math.max(hugeSvg.summary.meta.width, hugeSvg.summary.meta.height)).toBe(3200)
    expect(hugeSvg.summary.meta.cellCount).toBeGreaterThanOrEqual(30000)

    const tooWide = await client.callTool({ name: 'generate_world', arguments: { size: 'small', seed: 'h1' } }).then(() =>
      client.callTool({ name: 'render_preview', arguments: { maxWidth: 3000 } }),
    )
    expect(tooWide.isError).toBe(true)

    const saved = parseTextContent(await client.callTool({ name: 'save_world', arguments: {} }))
    expect(saved.json).toContain('"points"')
    const loaded = await client.callTool({ name: 'load_world', arguments: { json: saved.json } })
    expect(loaded.isError).toBeFalsy()

    const live = parseTextContent(await client.callTool({ name: 'live_preview', arguments: { action: 'start' } }))
    expect(live.connectUrl).toMatch(/^https:\/\/fablemap\.test\/\?mcp=%2Fmcp-live%2F[\w-]+&token=/)
    const link = new URL(live.connectUrl)
    const mount = link.searchParams.get('mcp')!
    const token = link.searchParams.get('token')!

    const ok = await fetch(`${base}${mount}/world`, { headers: { Authorization: `Bearer ${token}` } })
    expect(ok.status).toBe(200)
    expect(ok.headers.get('access-control-allow-origin')).toBeNull()
    expect((await ok.json()).worldJson).toContain('"points"')
    expect((await fetch(`${base}${mount}/world`, { headers: { Authorization: 'Bearer errado' } })).status).toBe(401)
    expect((await fetch(`${base}${mount}/release`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } })).status).toBe(404)
    expect((await fetch(`${base}/mcp-live/AAAAAAAAAAAAAAAAAAAAAAAA/world`, { headers: { Authorization: `Bearer ${token}` } })).status).toBe(404)

    // A second visitor gets an independent, empty session.
    const other = await connect(base, '198.51.100.9')
    const otherSave = await other.client.callTool({ name: 'save_world', arguments: {} })
    expect(otherSave.isError).toBe(true)
  }, 60_000)

  it('resumes sessions after a restart: same MCP client, live-preview link, maps and revisions', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fmc-state-'))
    try {
      const first = await startApp()
      const { client, transport } = await connect(first.base)
      await client.callTool({ name: 'generate_world', arguments: { size: 'small', seed: 'h-restart', kingdoms: 2 } })
      await client.callTool({ name: 'create_submap', arguments: { crop: { minX: 100, minY: 100, maxX: 500, maxY: 350 }, size: 'small', detail: 0 } })
      const maps = await client.callTool({ name: 'manage_submaps', arguments: { action: 'list' } })
      const live = new URL(parseTextContent(await client.callTool({ name: 'live_preview', arguments: {} })).connectUrl)
      const world = (base: string) =>
        fetch(`${base}${live.searchParams.get('mcp')}/world`, { headers: { Authorization: `Bearer ${live.searchParams.get('token')}` } }).then(async (r) => {
          const ev = await r.json()
          return { ...ev, worldJson: JSON.parse(ev.worldJson) } // a ordem das chaves pode mudar
        })
      const before = await world(first.base)
      expect(before.worldJson.points.length).toBeGreaterThan(0)

      first.app.saveSessions(dir)
      const port = Number(new URL(first.base).port)
      first.app.server.closeAllConnections()
      await new Promise<void>((r) => first.app.server.close(() => r()))
      await new Promise((r) => setTimeout(r, 50)) // o cliente percebe as conexões fechadas
      fs.writeFileSync(path.join(dir, 'ruim.json'), '{quebrado')

      const app = createHttpApp({ ...configFromEnv({}), publicUrl: 'https://fablemap.test' })
      apps.push(app)
      await app.restoreSessions(dir)
      expect(fs.readdirSync(dir)).toEqual([])
      await new Promise<void>((r) => app.server.listen(port, '127.0.0.1', r))

      // O mesmo cliente, sem novo initialize.
      const sessionId = transport.sessionId
      expect(await client.callTool({ name: 'manage_submaps', arguments: { action: 'list' } })).toEqual(maps)
      expect(transport.sessionId).toBe(sessionId)
      expect(await world(first.base)).toEqual(before)
      const edit = await client.callTool({ name: 'update_settings', arguments: { title: 'Depois do reinício' } })
      expect(edit.isError).toBeFalsy()
      expect((await world(first.base)).rev).toBeGreaterThan(before.rev)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }, 30_000)

  it('drain finishes calls in progress, even on a connection that had not sent its request yet', async () => {
    const { app, base } = await startApp()
    const { client } = await connect(base)
    const accepted = new Promise((r) => app.server.once('connection', r))
    const late = net.connect(Number(new URL(base).port), '127.0.0.1')
    await accepted
    const call = client.callTool({ name: 'generate_world', arguments: { size: 'small', seed: 'h-drain', kingdoms: 1 } })
    await new Promise((r) => app.server.once('request', r))

    let reply = ''
    late.on('data', (d) => (reply += d))
    const lateClosed = new Promise((r) => late.once('close', r))
    const drained = app.drain(20_000)
    late.write('POST /mcp HTTP/1.1\r\nhost: x\r\nconnection: close\r\ncontent-length: 2\r\n\r\n{}')
    await drained
    await lateClosed
    expect((await call).isError).toBeFalsy()
    expect(reply).toContain('400 Bad Request') // sem sessão: recusada pelo servidor, não cortada
    const refused = await new Promise((r) => net.connect(Number(new URL(base).port), '127.0.0.1').once('error', r).once('connect', r))
    expect(refused).toMatchObject({ code: 'ECONNREFUSED' })
  }, 30_000)

  it('drain waits for short reads but not for open streams, and gives up on a stuck one', async () => {
    const { app, base } = await startApp()
    await connect(base)
    const [entry] = app.entries
    let answer = () => {}
    const handler = vi.spyOn(entry.bridge, 'handleRequest').mockImplementation(async (_req, res, route) => {
      if (route === '/events') res.writeHead(200, { 'content-type': 'text/event-stream' }).flushHeaders()
      else answer = () => res.end('mapa')
    })
    const events = await fetch(`${base}/mcp-live/${entry.key}/events?token=x`)
    const world = fetch(`${base}/mcp-live/${entry.key}/world`).then((r) => r.text())
    await vi.waitFor(() => expect(handler).toHaveBeenCalledTimes(2))

    await app.drain(200) // consulta presa: desiste no limite
    let done = false
    const drained = app.drain(20_000).then(() => (done = true))
    await new Promise((r) => setTimeout(r, 300))
    expect(done).toBe(false)
    answer()
    expect(await world).toBe('mapa')
    await drained // o stream continua aberto
    await events.body?.cancel()
  }, 10_000)

  it('drain waits for a client ending its session', async () => {
    const { app, base } = await startApp()
    const { transport } = await connect(base)
    const [entry] = app.entries
    let ended = false
    const handler = vi.spyOn(entry.transport, 'handleRequest').mockImplementation(async (_req, res) => {
      setTimeout(() => { ended = true; res.end() }, 300)
    })
    const deleted = transport.terminateSession()
    await vi.waitFor(() => expect(handler.mock.calls.some(([req]) => req.method === 'DELETE')).toBe(true))
    await app.drain(20_000)
    expect(ended).toBe(true)
    await deleted
  }, 10_000)

  it('does not bring back a session that went idle while the server was down', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fmc-state-'))
    try {
      let t = 1_000_000
      const { app, base } = await startApp({ idleMs: 60_000 }, () => t)
      await connect(base)
      app.saveSessions(dir)
      t += 61_000
      const next = createHttpApp({ ...configFromEnv({}), idleMs: 60_000 }, () => t)
      apps.push(next)
      await next.restoreSessions(dir)
      expect(next.entries.size).toBe(0)
      expect(fs.readdirSync(dir)).toEqual([])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('frees the slot of a session that fails to come back, and still restores the others', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fmc-state-'))
    const connectSpy = vi.spyOn(McpServer.prototype, 'connect')
    try {
      const { app, base } = await startApp()
      await connect(base)
      await connect(base)
      app.saveSessions(dir)
      const next = createHttpApp(configFromEnv({}))
      apps.push(next)
      connectSpy.mockRejectedValueOnce(new Error('falha simulada'))
      await next.restoreSessions(dir)
      expect(next.entries.size).toBe(1)
      expect(fs.readdirSync(dir)).toEqual([])
    } finally {
      connectSpy.mockRestore()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('caps the number of maps per session', async () => {
    const { base } = await startApp({ maxMaps: 2 })
    const { client } = await connect(base)
    await client.callTool({ name: 'generate_world', arguments: { size: 'small', seed: 'h-limit', kingdoms: 1 } })
    const args = { crop: { minX: 100, minY: 100, maxX: 500, maxY: 350 }, size: 'small', detail: 0 }
    expect((await client.callTool({ name: 'create_submap', arguments: args })).isError).toBeFalsy()
    const over = await client.callTool({ name: 'create_submap', arguments: args })
    expect(over.isError).toBe(true)
    expect(JSON.stringify(over.content)).toContain('Limite de 2 mapas')
  }, 30_000)

  it('limits sessions per IP and in total', async () => {
    const { base } = await startApp({ perIp: 2, maxSessions: 3 })
    expect(await rawInitialize(base, '203.0.113.1')).toBe(200)
    expect(await rawInitialize(base, '203.0.113.1')).toBe(200)
    expect(await rawInitialize(base, '203.0.113.1')).toBe(429)
    expect(await rawInitialize(base, '203.0.113.2')).toBe(200)
    expect(await rawInitialize(base, '203.0.113.3')).toBe(503)
  })

  it('groups IPv6 clients by /64', async () => {
    const { base } = await startApp({ perIp: 1 })
    expect(await rawInitialize(base, '2001:db8:1:2::1')).toBe(200)
    expect(await rawInitialize(base, '2001:db8:1:2:ffff::9')).toBe(429)
  })

  it('rate-limits tool calls per session', async () => {
    const { base } = await startApp({ callsPerMin: 2 })
    const { client } = await connect(base)
    expect((await client.callTool({ name: 'live_preview', arguments: {} })).isError).toBeFalsy()
    expect((await client.callTool({ name: 'live_preview', arguments: {} })).isError).toBeFalsy()
    const third = await client.callTool({ name: 'live_preview', arguments: {} })
    expect(third.isError).toBe(true)
    expect(JSON.stringify(third.content)).toContain('Limite de chamadas')
  })

  it('sweeps idle sessions and frees their live-preview route', async () => {
    let t = 1_000_000
    const { app, base } = await startApp({ idleMs: 60_000 }, () => t)
    const { client, transport } = await connect(base)
    const live = parseTextContent(await client.callTool({ name: 'live_preview', arguments: {} }))
    const mount = new URL(live.connectUrl).searchParams.get('mcp')!
    expect(app.entries.size).toBe(1)

    t += 61_000
    await app.sweep()
    expect(app.entries.size).toBe(0)
    expect((await fetch(`${base}${mount}/health`)).status).toBe(404)
    const stale = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-session-id': transport.sessionId! },
      body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/list' }),
    })
    expect(stale.status).toBe(404)
  })

  it('rate-limits new sessions and raw requests per IP', async () => {
    const { base } = await startApp({ initsPerMinPerIp: 2, requestsPerMinPerIp: 4 })
    expect(await rawInitialize(base, '203.0.113.20')).toBe(200)
    expect(await rawInitialize(base, '203.0.113.20')).toBe(200)
    expect(await rawInitialize(base, '203.0.113.20')).toBe(429) // 3ª sessão nova no mesmo minuto
    expect(await rawInitialize(base, '203.0.113.20')).toBe(429) // 4ª requisição: ainda dentro do teto geral
    const live = await fetch(`${base}/mcp-live/AAAAAAAAAAAAAAAAAAAAAAAA/world`, { headers: { 'x-forwarded-for': '203.0.113.20' } })
    expect(live.status).toBe(429) // 5ª requisição: teto geral também cobre o live-preview
  })

  it('rejects oversized bodies and requests without a session', async () => {
    const { base } = await startApp()
    // Sem sessão, o teto é de 64 KB (não os 12 MB de uma sessão válida).
    const big = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pad: 'x'.repeat(100 * 1024) }),
    })
    expect(big.status).toBe(413)
    const noSession = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    })
    expect(noSession.status).toBe(400)
  })
})

describe('createQueue', () => {
  it('runs one job at a time and refuses when too many are waiting', async () => {
    const run = createQueue(1)
    let running = 0
    let peak = 0
    const job = () =>
      run(async () => {
        running++
        peak = Math.max(peak, running)
        await new Promise((r) => setTimeout(r, 10))
        running--
        return 'ok'
      })
    const first = job()
    const second = job()
    await expect(job()).rejects.toThrow('Servidor ocupado')
    await expect(Promise.all([first, second])).resolves.toEqual(['ok', 'ok'])
    expect(peak).toBe(1)
    // A failure releases the slot.
    await expect(run(async () => Promise.reject(new Error('falhou')))).rejects.toThrow('falhou')
    await expect(job()).resolves.toBe('ok')
  })
})

describe('ipKey', () => {
  it('keeps IPv4, unwraps IPv4-mapped and groups IPv6 by /64', () => {
    expect(ipKey('203.0.113.5')).toBe('203.0.113.5')
    expect(ipKey('::ffff:203.0.113.5')).toBe('203.0.113.5')
    expect(ipKey('2001:db8:1:2::1')).toBe('2001:db8:1:2::/64')
    expect(ipKey('2001:0db8:0001:0002:aaaa:bbbb:cccc:dddd')).toBe('2001:db8:1:2::/64')
    expect(ipKey('2001:db8::1')).toBe('2001:db8:0:0::/64')
    expect(ipKey('fe80::1%eth0')).toBe('fe80:0:0:0::/64')
  })
})
