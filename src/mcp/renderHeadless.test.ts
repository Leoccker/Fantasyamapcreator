import { describe, expect, it } from 'vitest'
import { generate } from '../core/generate'
import { addIcon, addMarker, addRiver, addRoute } from '../core/items'
import { findRiverPath } from '../core/rivers'
import { generateRoads } from '../core/routes'
import { patchSettings } from '../core/settings'
import { RIVER, ROAD_INK } from '../render/palette'
import { renderWorldPng, renderWorldSvg } from './renderHeadless'

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
// Minimal valid 1x1 PNG data URL to verify uploaded icons do not crash headless rendering in Node.
const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

describe('renderHeadless', () => {
  const base = patchSettings(
    generate({ seed: 'render-test', width: 1000, height: 625, cellCount: 3000, continents: 2, waterPct: 58, kingdoms: 3 }),
    { title: 'Reino de Eldoria' },
  )

  it('renders a standalone SVG with map layers, title, and the uploaded custom icon', () => {
    const withIcon = addIcon(base, 'Brasão', TINY_PNG)!
    const [world] = addMarker(withIcon[0], 'castle', 500, 300, withIcon[1])

    const svg = renderWorldSvg(world, { layers: { tint: true, grid: true } })
    expect(svg.startsWith('<?xml version="1.0"')).toBe(true)
    expect(svg).toContain('<svg ')
    expect(svg).toContain('</svg>')
    expect(svg).toContain('Reino de Eldoria')
    expect(svg).toContain('mcpLandClip')
    expect(svg).toContain(`xlink:href="${TINY_PNG}"`) // the uploaded icon, not the kind's fallback
  })

  it('rasterizes a valid PNG buffer at requested maxWidth', () => {
    const { png, width, height } = renderWorldPng(base, { maxWidth: 640 })
    expect(png.subarray(0, 8).equals(PNG_MAGIC)).toBe(true)
    expect(width).toBe(640)
    expect(height).toBeGreaterThan(300)
    expect(png.byteLength).toBeGreaterThan(5_000)
  })

  it('includes roads and sea routes in headless SVG only when their layers are enabled', () => {
    let w = generateRoads(base)
    w = addRoute(w, 'sea', [40, 40, 120, 60, 200, 50])![0]
    const withRoutes = renderWorldSvg(w, { layers: { roads: true, seaRoutes: true } })
    expect(withRoutes).toContain(`stroke="${ROAD_INK}"`)
    expect(withRoutes).toContain('stroke-dasharray="8 6"')

    const withoutRoutes = renderWorldSvg(w, { layers: { roads: false, seaRoutes: false } })
    expect(withoutRoutes).not.toContain(`stroke="${ROAD_INK}"`)
    expect(withoutRoutes).not.toContain('stroke-dasharray="8 6"')
  })

  it('renders manual rivers and inland/coast templates in headless SVG and PNG', () => {
    const clean = { ...base, rivers: [] }
    let best = 0
    for (let i = 0; i < clean.elevation.length; i++) if (clean.elevation[i] > clean.elevation[best]) best = i
    const cells = findRiverPath(clean, [{ x: clean.points[2 * best], y: clean.points[2 * best + 1] }], true)!
    const [withRiver] = addRiver(clean, cells, { name: 'Rio Headless' })!

    const svgOn = renderWorldSvg(withRiver, { layers: { rivers: true } })
    expect(svgOn).toContain(`stroke="${RIVER}"`)
    const svgOff = renderWorldSvg(withRiver, { layers: { rivers: false } })
    expect(svgOff).not.toContain(`stroke="${RIVER}"`)

    for (const template of ['inland', 'coast'] as const) {
      const w = generate({ seed: `headless-${template}`, width: 800, height: 500, cellCount: 1500, continents: 2, waterPct: template === 'inland' ? 15 : 50, template })
      const svg = renderWorldSvg(w)
      expect(svg).toContain('mcpLandClip')
      expect(svg).not.toMatch(/NaN|undefined|Infinity/)
      const { png } = renderWorldPng(w, { maxWidth: 400 })
      expect(png.subarray(0, 8).equals(PNG_MAGIC)).toBe(true)
    }
  }, 15_000)
})
