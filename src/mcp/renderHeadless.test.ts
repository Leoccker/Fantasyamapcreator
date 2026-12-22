import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { Resvg } from '@resvg/resvg-js'
import { afterEach, describe, expect, it } from 'vitest'
import { generate } from '../core/generate'
import { addIcon, addMarker, addRiver, addRoute } from '../core/items'
import { findRiverPath } from '../core/rivers'
import { generateRoads } from '../core/routes'
import { patchSettings } from '../core/settings'
import { PARCHMENT, toGray } from '../render/palette'
import { renderWorldPng, renderWorldSvg } from './renderHeadless'
import { MapSession } from './session'
import { registerRenderTools } from './tools/render'

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
// Minimal valid 1x1 PNG data URL to verify uploaded icons do not crash headless rendering in Node.
const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const TINY_WEBP = 'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA='

describe('renderHeadless', () => {
  const tempDirs: string[] = []
  afterEach(async () => {
    await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
  })

  const base = patchSettings(
    generate({ seed: 'render-test', width: 1000, height: 625, cellCount: 3000, continents: 2, waterPct: 58, kingdoms: 3 }),
    { title: 'Reino de Eldoria' },
  )

  it('renders a standalone SVG with map layers, title, and deduplicated uploaded custom icon', () => {
    const withIcon = addIcon(base, 'Brasão', TINY_PNG)!
    const [w1] = addMarker(withIcon[0], 'castle', 500, 300, withIcon[1])
    const [world] = addMarker(w1, 'castle', 540, 320, withIcon[1])

    const svg = renderWorldSvg(world, { layers: { tint: true, grid: true } })
    expect(svg.startsWith('<?xml version="1.0"')).toBe(true)
    expect(svg).toContain('<svg ')
    expect(svg).toContain('</svg>')
    expect(svg).toContain('Reino de Eldoria')
    expect(svg).toContain('mcpLandClip')
    expect(svg).toContain(`xlink:href="${TINY_PNG}"`) // the uploaded icon, not the kind's fallback
    expect(svg.match(/<image id="img\d+"/g)?.length).toBe(1)
    expect(svg.match(/<use xlink:href="#img0"/g)?.length).toBe(2)
    expect(svg).not.toContain('@font-face')
  })

  it('shaped submap: nested clip per layer and blank paper outside the outline', () => {
    const outline = [[[300, 200, 700, 200, 500, 450]], [[0, 0, 1000, 0, 1000, 625, 0, 625]]]
    const shaped = { ...base, params: { ...base.params, region: { outline } } } as unknown as typeof base
    const layers = { frame: false, scale: false, compass: false, markers: false, labels: false }
    const svg = renderWorldSvg(shaped, { layers })
    expect(svg).toContain('<g clip-path="url(#mcpShape0)">\n<g clip-path="url(#mcpShape1)">')
    expect(renderWorldSvg(base, { layers })).not.toContain('mcpShape')
    const { pixels } = new Resvg(svg).render()
    const paper = PARCHMENT.paper.match(/[0-9a-f]{2}/gi)!.map((h) => parseInt(h, 16))
    expect([...pixels.subarray(0, 3)]).toEqual(paper)
  })

  it('embeds @font-face only when embedFonts is true', () => {
    const svgPlain = renderWorldSvg(base)
    expect(svgPlain).not.toContain('@font-face')

    const svgWithFonts = renderWorldSvg(base, { embedFonts: true })
    expect(svgWithFonts).toContain("<style>@font-face{font-family:'IM Fell English'")
    expect(svgWithFonts).toContain('font-style:italic')
    expect(svgWithFonts).toContain('data:font/woff2;base64,')
  })

  it('supports crop and focusKingdomId in SVG and PNG rendering', () => {
    const croppedSvg = renderWorldSvg(base, { crop: { minX: 200, minY: 150, maxX: 500, maxY: 350 } })
    expect(croppedSvg).toContain('width="300" height="200" viewBox="200 150 300 200"')

    const croppedPng = renderWorldPng(base, { crop: { minX: 200, minY: 150, maxX: 500, maxY: 350 }, maxWidth: 600 })
    expect(croppedPng.png.subarray(0, 8).equals(PNG_MAGIC)).toBe(true)
    expect(croppedPng.width).toBe(600)
    expect(croppedPng.height).toBe(400)
    expect(croppedPng.viewBox).toEqual({ x: 200, y: 150, w: 300, h: 200 })

    const kId = base.states[0].id
    const focused = renderWorldPng(base, { focusKingdomId: kId, margin: 0.1, maxWidth: 640 })
    expect(focused.png.subarray(0, 8).equals(PNG_MAGIC)).toBe(true)
    expect(focused.viewBox.w).toBeLessThan(base.width)
    expect(focused.width).toBeLessThanOrEqual(640)
    expect(focused.height).toBeLessThanOrEqual(4096)
  })

  it('exposes crop, focusKingdomId, embedFonts on SVG export, and WebP icon warning in render_preview tool', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'fmc-render-tool-'))
    tempDirs.push(dir)

    const withWebp = addIcon(base, 'Escudo WebP', TINY_WEBP)!
    const [world] = addMarker(withWebp[0], 'castle', 300, 250, withWebp[1])

    const server = new McpServer({ name: 'test-render', version: '0.1.0' })
    const session = new MapSession()
    session.setWorld(world)
    registerRenderTools({ server, session, liveBridge: {} as never, workdir: dir })

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'test-client', version: '0.1.0' })
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])

    // SVG-only export with crop embeds @font-face, returns rounded cropped dimensions + viewBox + WebP warning
    const res = await client.callTool({
      name: 'render_preview',
      arguments: {
        crop: { minX: 200, minY: 150, maxX: 500, maxY: 350 },
        outputPath: 'crop.svg',
        returnImage: false,
      },
    })
    const text = (res.content as { type: string; text?: string }[]).find((c) => c.type === 'text')?.text!
    const payload = JSON.parse(text)
    expect(payload.ok).toBe(true)
    expect(payload.width).toBe(300)
    expect(payload.height).toBe(200)
    expect(payload.viewBox).toEqual({ x: 200, y: 150, w: 300, h: 200 })
    expect(payload.savedFormat).toBe('svg')
    expect(payload.warnings).toHaveLength(1)
    expect(payload.warnings[0]).toContain('WebP')

    const savedSvg = await readFile(path.join(dir, 'crop.svg'), 'utf8')
    expect(savedSvg).toContain('@font-face')
    expect(savedSvg).toContain('viewBox="200 150 300 200"')
  })

  it('rasterizes a valid PNG buffer at requested maxWidth', () => {
    const { png, width, height, viewBox } = renderWorldPng(base, { maxWidth: 640 })
    expect(png.subarray(0, 8).equals(PNG_MAGIC)).toBe(true)
    expect(width).toBe(640)
    expect(height).toBeGreaterThan(300)
    expect(viewBox.w).toBeGreaterThan(base.width)
    expect(png.byteLength).toBeGreaterThan(5_000)
  })

  it('includes roads and sea routes in headless SVG only when their layers are enabled', () => {
    let w = generateRoads(base)
    w = addRoute(w, 'sea', [40, 40, 120, 60, 200, 50])![0]
    const withRoutes = renderWorldSvg(w, { layers: { roads: true, seaRoutes: true } })
    expect(withRoutes).toContain(`stroke="${PARCHMENT.roadInk}"`)
    expect(withRoutes).toContain('stroke-dasharray="8 6"')

    const withoutRoutes = renderWorldSvg(w, { layers: { roads: false, seaRoutes: false } })
    expect(withoutRoutes).not.toContain(`stroke="${PARCHMENT.roadInk}"`)
    expect(withoutRoutes).not.toContain('stroke-dasharray="8 6"')
  })

  it('renders manual rivers and inland/coast templates in headless SVG and PNG', () => {
    const clean = { ...base, rivers: [] }
    let best = 0
    for (let i = 0; i < clean.elevation.length; i++) if (clean.elevation[i] > clean.elevation[best]) best = i
    const cells = findRiverPath(clean, [{ x: clean.points[2 * best], y: clean.points[2 * best + 1] }], true)!
    const [withRiver] = addRiver(clean, cells, { name: 'Rio Headless' })!

    const svgOn = renderWorldSvg(withRiver, { layers: { rivers: true } })
    expect(svgOn).toContain(`stroke="${PARCHMENT.river}"`)
    const svgOff = renderWorldSvg(withRiver, { layers: { rivers: false } })
    expect(svgOff).not.toContain(`stroke="${PARCHMENT.river}"`)

    for (const template of ['inland', 'coast'] as const) {
      const w = generate({ seed: `headless-${template}`, width: 800, height: 500, cellCount: 1500, continents: 2, waterPct: template === 'inland' ? 15 : 50, template })
      const svg = renderWorldSvg(w)
      expect(svg).toContain('mcpLandClip')
      expect(svg).not.toMatch(/NaN|undefined|Infinity/)
      const { png } = renderWorldPng(w, { maxWidth: 400 })
      expect(png.subarray(0, 8).equals(PNG_MAGIC)).toBe(true)
    }
  }, 15_000)

  it('applies theme palette to headless base layers (dark, political, print)', () => {
    // dark: fundo escuro
    const darkSvg = renderWorldSvg(patchSettings(base, { theme: 'dark' }))
    expect(darkSvg).toContain('fill="#1f232b"')

    // political com tint: false ainda pinta os reinos com state.color
    const politicalSvg = renderWorldSvg(patchSettings(base, { theme: 'political' }), { layers: { tint: false } })
    expect(base.states.length).toBeGreaterThan(0)
    for (const st of base.states) {
      expect(politicalSvg).toContain(`fill="${st.color}"`)
    }

    // print: reinos em cinza sem alterar world.states, mantendo ícones enviados
    const withIcon = addIcon(patchSettings(base, { theme: 'print' }), 'Brasão', TINY_PNG)!
    const [printWorld] = addMarker(withIcon[0], 'castle', 500, 300, withIcon[1])
    const colorsBefore = printWorld.states.map((st) => st.color)

    const printSvg = renderWorldSvg(printWorld, { layers: { tint: true } })
    for (const st of printWorld.states) {
      expect(printSvg).not.toContain(st.color)
      expect(printSvg).toContain(toGray(st.color))
    }
    expect(printWorld.states.map((st) => st.color)).toEqual(colorsBefore)
    expect(printSvg).toContain(`xlink:href="${TINY_PNG}"`)
  })
})
