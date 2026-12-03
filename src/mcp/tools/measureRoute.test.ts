import { describe, expect, it } from 'vitest'
import { Biome } from '../../core/biomes'
import { generate } from '../../core/generate'
import { addMarker, patchItem } from '../../core/items'
import type { MarkerKind, World } from '../../core/world'
import { parseTextContent, setupClient } from '../testHarness'

function makeTwoIslandsWithPorts(): { world: World; cityWestId: number; cityEastId: number; portWestId: number; portEastId: number } {
  const base = generate({ seed: 'mcp-measure', width: 800, height: 500, continents: 1, waterPct: 30, cellCount: 1200, kingdoms: 1 })
  const cols = 12
  const rows = 7
  const n = cols * rows
  const points = new Float32Array(n * 2)
  const elevation = new Float32Array(n).fill(0.4)
  const biome = new Uint8Array(n).fill(Biome.Grassland)
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c
      points[2 * idx] = 20 + c * 30
      points[2 * idx + 1] = 20 + r * 30
      if (c >= 4 && c <= 7) {
        biome[idx] = Biome.Ocean
        elevation[idx] = 0.05
      }
    }
  }
  let world: World = {
    ...base,
    width: cols * 30 + 40,
    height: rows * 30 + 40,
    seaLevel: 0.2,
    points,
    elevation,
    biome,
    biomeOverride: new Uint8Array(n).fill(255),
    rivers: [],
    stateId: new Uint16Array(n),
    states: [],
    markers: [],
    labels: [],
    routes: [],
    settings: { ...base.settings, kmPerUnit: 2, gridKm: 24, gridType: 'hex' },
  }
  const addNamed = (w: World, kind: MarkerKind, x: number, y: number, name: string): [World, number] => {
    const [next, sel] = addMarker(w, kind, x, y)
    return [patchItem(next, sel, { name }), sel.id]
  }
  let cityWestId: number
  let portWestId: number
  let portEastId: number
  let cityEastId: number
  ;[world, cityWestId] = addNamed(world, 'city', 20 + 1 * 30, 20 + 3 * 30, 'Aldeia Oeste')
  ;[world, portWestId] = addNamed(world, 'port', 20 + 3 * 30, 20 + 3 * 30, 'Porto Oeste')
  ;[world, portEastId] = addNamed(world, 'port', 20 + 8 * 30, 20 + 3 * 30, 'Porto Leste')
  ;[world, cityEastId] = addNamed(world, 'city', 20 + 10 * 30, 20 + 3 * 30, 'Aldeia Leste')
  return { world, cityWestId, cityEastId, portWestId, portEastId }
}

describe('MCP tool measure_route', () => {
  it('mede rota com points e com markerIds em modo multimodal', async () => {
    const { client, session } = await setupClient()
    const { world, cityWestId, cityEastId } = makeTwoIslandsWithPorts()
    session.setWorld(world)

    const byMarkers = parseTextContent(
      await client.callTool({
        name: 'measure_route',
        arguments: { markerIds: [cityWestId, cityEastId], mode: 'multimodal', traveler: 'horse', maxPathPoints: 8 },
      }),
    )
    expect(byMarkers.ok).toBe(true)
    expect(byMarkers.mode).toBe('multimodal')
    expect(byMarkers.reachable).toBe(true)
    expect(byMarkers.transfers).toBe(2)
    expect(byMarkers.legs.map((l: { medium: string }) => l.medium)).toEqual(['land', 'sea', 'land'])
    expect(byMarkers.ports.map((p: { name: string }) => p.name)).toEqual(['Porto Oeste', 'Porto Leste'])
    expect(byMarkers.formatted.distance).toMatch(/km$/)
    expect(byMarkers.formatted.total).toBeTruthy()
    expect(byMarkers.path.length).toBeLessThanOrEqual(8)

    const byPoints = parseTextContent(
      await client.callTool({
        name: 'measure_route',
        arguments: {
          points: [
            { x: 20 + 1 * 30, y: 20 + 3 * 30 },
            { x: 20 + 10 * 30, y: 20 + 3 * 30 },
          ],
          mode: 'multimodal',
          traveler: 'horse',
          includePath: false,
        },
      }),
    )
    expect(byPoints.ok).toBe(true)
    expect(byPoints.km).toBe(byMarkers.km)
    expect(byPoints.days.total).toBe(byMarkers.days.total)
    expect(byPoints.path).toBeUndefined()
    expect(byPoints.legs[0].path).toBeUndefined()
  })

  it('compara terra e mar em mode="both" e escolhe o mais rápido', async () => {
    const { client, session } = await setupClient()
    const { world, portWestId, portEastId } = makeTwoIslandsWithPorts()
    session.setWorld(world)

    // Entre os dois portos separados por mar: mar é alcançável, terra não -> fastest = 'sea'.
    const acrossSea = parseTextContent(
      await client.callTool({
        name: 'measure_route',
        arguments: { markerIds: [portWestId, portEastId], mode: 'both', traveler: 'horse' },
      }),
    )
    expect(acrossSea.ok).toBe(true)
    expect(acrossSea.mode).toBe('both')
    expect(acrossSea.land.reachable).toBe(false)
    expect(acrossSea.sea.reachable).toBe(true)
    expect(acrossSea.fastest).toBe('sea')
    expect(acrossSea.sea.formatted.distance).toMatch(/km$/)

    // Na mesma costa da ilha oeste (ambos perto do mar): terra e mar são alcançáveis.
    const sameCoast = parseTextContent(
      await client.callTool({
        name: 'measure_route',
        arguments: {
          points: [
            { x: 20 + 3 * 30, y: 20 + 1 * 30 },
            { x: 20 + 3 * 30, y: 20 + 5 * 30 },
          ],
          mode: 'both',
          traveler: 'foot',
        },
      }),
    )
    expect(sameCoast.ok).toBe(true)
    expect(sameCoast.land.reachable).toBe(true)
    expect(sameCoast.sea.reachable).toBe(true)
    expect(sameCoast.fastest).toBe('sea')
  })

  it('rejeita XOR inválido (ambos ou nenhum) e marcador inexistente com erro em português', async () => {
    const { client, session } = await setupClient()
    const { world, cityWestId, cityEastId } = makeTwoIslandsWithPorts()
    session.setWorld(world)

    const neither = await client.callTool({ name: 'measure_route', arguments: {} })
    expect(neither.isError).toBe(true)
    expect((neither.content as { text?: string }[])[0].text).toMatch(/points.*markerIds|markerIds.*points/)

    const both = await client.callTool({
      name: 'measure_route',
      arguments: {
        points: [
          { x: 50, y: 110 },
          { x: 80, y: 110 },
        ],
        markerIds: [cityWestId, cityEastId],
      },
    })
    expect(both.isError).toBe(true)

    const missing = await client.callTool({
      name: 'measure_route',
      arguments: { markerIds: [cityWestId, 999999] },
    })
    expect(missing.isError).toBe(true)
    expect((missing.content as { text?: string }[])[0].text).toContain('999999')
    expect((missing.content as { text?: string }[])[0].text).toContain('não encontrado')
  })
})
