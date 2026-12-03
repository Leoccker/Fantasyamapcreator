import { describe, expect, it } from 'vitest'
import { Biome } from './biomes'
import { generate } from './generate'
import { addMarker, addRoute, patchItem } from './items'
import { EMBARK_DAYS, planRoute, simplifyPoints } from './travel'
import type { MarkerKind, World } from './world'

const baseWorld = generate({ seed: 'travel-base', width: 800, height: 500, continents: 2, waterPct: 45, cellCount: 1500, kingdoms: 2 })

function addNamedMarker(w: World, kind: MarkerKind, x: number, y: number, name: string): [World, number] {
  const [next, sel] = addMarker(w, kind, x, y)
  return [patchItem(next, sel, { name }), sel.id]
}

function makeGridWorld(
  cols: number,
  rows: number,
  cellSetup?: (c: number, r: number, idx: number, biome: Uint8Array, elevation: Float32Array) => void,
): World {
  const n = cols * rows
  const points = new Float32Array(n * 2)
  const elevation = new Float32Array(n).fill(0.4)
  const biome = new Uint8Array(n).fill(Biome.Grassland)
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c
      points[2 * idx] = 20 + c * 30
      points[2 * idx + 1] = 20 + r * 30
      cellSetup?.(c, r, idx, biome, elevation)
    }
  }
  return {
    ...baseWorld,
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
    settings: { ...baseWorld.settings, kmPerUnit: 1, gridKm: 24, gridType: 'hex' },
  }
}

function makeTwoIslandsWorld(): World {
  return makeGridWorld(12, 7, (c, _r, idx, biome, elevation) => {
    if (c >= 4 && c <= 7) {
      biome[idx] = Biome.Ocean
      elevation[idx] = 0.05
    }
  })
}

describe('planejamento de rotas de viagem (travel.ts)', () => {
  it('rota multimodal entre 2 ilhas com portos devolve pernas [land, sea, land] com ports e transfers === 2', () => {
    let w = makeTwoIslandsWorld()
    ;[w] = addNamedMarker(w, 'port', 20 + 3 * 30, 20 + 3 * 30, 'Porto Oeste')
    ;[w] = addNamedMarker(w, 'port', 20 + 8 * 30, 20 + 3 * 30, 'Porto Leste')

    const cityWest = { x: 20 + 1 * 30, y: 20 + 3 * 30 }
    const cityEast = { x: 20 + 10 * 30, y: 20 + 3 * 30 }

    const plan = planRoute(w, [cityWest, cityEast], 'multimodal', 'horse')
    expect(plan.reachable).toBe(true)
    expect(plan.transfers).toBe(2)
    expect(plan.legs.map((l) => l.medium)).toEqual(['land', 'sea', 'land'])
    expect(plan.ports.map((p) => p.name)).toEqual(['Porto Oeste', 'Porto Leste'])
    expect(plan.legs[0].toPort?.name).toBe('Porto Oeste')
    expect(plan.legs[1].fromPort?.name).toBe('Porto Oeste')
    expect(plan.legs[1].toPort?.name).toBe('Porto Leste')
    expect(plan.legs[2].fromPort?.name).toBe('Porto Leste')
    expect(plan.days.horse).toBeGreaterThan(0)
    expect(plan.days.ship).toBeGreaterThan(0)
    expect(plan.days.total).toBeCloseTo(plan.days.horse + plan.days.ship + 2 * EMBARK_DAYS, 6)
    expect(plan.points[0]).toBe(cityWest.x)
    expect(plan.points[1]).toBe(cityWest.y)
    expect(plan.points[plan.points.length - 2]).toBe(cityEast.x)
    expect(plan.points[plan.points.length - 1]).toBe(cityEast.y)
  })

  it('sem portos entre ilhas diferentes retorna reachable: false', () => {
    const w = makeTwoIslandsWorld()
    const cityWest = { x: 20 + 1 * 30, y: 20 + 3 * 30 }
    const cityEast = { x: 20 + 10 * 30, y: 20 + 3 * 30 }

    const multi = planRoute(w, [cityWest, cityEast], 'multimodal', 'horse')
    expect(multi.reachable).toBe(false)
    expect(multi.reason).toBeTruthy()
    expect(multi.legs).toEqual([])

    const landOnly = planRoute(w, [cityWest, cityEast], 'land', 'horse')
    expect(landOnly.reachable).toBe(false)
    expect(landOnly.reason).toBeTruthy()
  })

  it('em terra contínua, multimodal escolhe perna única terrestre sem embarque desnecessário', () => {
    // Linha 0 é mar, linhas 1..6 são terra contínua; dois portos costeiros próximos não justificam embarcar.
    let w = makeGridWorld(10, 7, (_c, r, idx, biome, elevation) => {
      if (r === 0) {
        biome[idx] = Biome.Ocean
        elevation[idx] = 0.05
      }
    })
    ;[w] = addNamedMarker(w, 'port', 20 + 2 * 30, 20 + 1 * 30, 'Porto A')
    ;[w] = addNamedMarker(w, 'port', 20 + 7 * 30, 20 + 1 * 30, 'Porto B')

    const start = { x: 20 + 1 * 30, y: 20 + 4 * 30 }
    const end = { x: 20 + 8 * 30, y: 20 + 4 * 30 }

    const plan = planRoute(w, [start, end], 'multimodal', 'horse')
    expect(plan.reachable).toBe(true)
    expect(plan.transfers).toBe(0)
    expect(plan.ports).toEqual([])
    expect(plan.legs).toHaveLength(1)
    expect(plan.legs[0].medium).toBe('land')
    expect(plan.days.ship).toBe(0)
    expect(plan.days.total).toBeCloseTo(plan.days.horse, 6)
  })

  it('estrada reduz tempo em dias (roadFraction > 0 e menos dias)', () => {
    const wNoRoad = makeGridWorld(10, 5)
    const start = { x: 20 + 1 * 30, y: 20 + 2 * 30 }
    const end = { x: 20 + 8 * 30, y: 20 + 2 * 30 }

    const offRoad = planRoute(wNoRoad, [start, end], 'land', 'horse')
    expect(offRoad.reachable).toBe(true)
    expect(offRoad.legs[0].roadFraction).toBe(0)

    const [wWithRoad] = addRoute(wNoRoad, 'road', offRoad.points, 'Estrada Real')!
    const onRoadLand = planRoute(wWithRoad, [start, end], 'land', 'horse')
    expect(onRoadLand.reachable).toBe(true)
    expect(onRoadLand.legs[0].roadFraction).toBeGreaterThan(0.8)
    expect(onRoadLand.days.total).toBeLessThan(offRoad.days.total)
    expect(onRoadLand.days.foot).toBeLessThan(offRoad.days.foot)

    const onRoadMulti = planRoute(wWithRoad, [start, end], 'multimodal', 'horse')
    expect(onRoadMulti.legs[0].roadFraction).toBeGreaterThan(0.8)
    expect(onRoadMulti.days.total).toBeLessThan(offRoad.days.total)
  })

  it('contabiliza travessias de rio em rotas terrestres e multimodais', () => {
    const cols = 10
    const rows = 7
    const riverCells = Array.from({ length: rows }, (_, r) => r * cols + 5)
    const w: World = {
      ...makeGridWorld(cols, rows),
      rivers: [{ id: 1, cells: riverCells, flow: riverCells.map((_, i) => i + 1), name: 'Rio Claro' }],
    }
    const start = { x: 20 + 1 * 30, y: 20 + 3 * 30 }
    const end = { x: 20 + 8 * 30, y: 20 + 3 * 30 }

    const landPlan = planRoute(w, [start, end], 'land', 'foot')
    expect(landPlan.reachable).toBe(true)
    expect(landPlan.riverCrossings).toBeGreaterThan(0)
    expect(landPlan.legs[0].riverCrossings).toBe(landPlan.riverCrossings)

    const multiPlan = planRoute(w, [start, end], 'multimodal', 'foot')
    expect(multiPlan.reachable).toBe(true)
    expect(multiPlan.riverCrossings).toBeGreaterThan(0)
  })

  it('modo marítimo mede sem estradas e zera dias terrestres e travessias de rio', () => {
    const w = makeTwoIslandsWorld()
    const portW = { x: 20 + 3 * 30, y: 20 + 3 * 30 }
    const portE = { x: 20 + 8 * 30, y: 20 + 3 * 30 }

    const sea = planRoute(w, [portW, portE], 'sea', 'horse')
    expect(sea.reachable).toBe(true)
    expect(sea.legs).toHaveLength(1)
    expect(sea.legs[0].medium).toBe('sea')
    expect(sea.legs[0].roadFraction).toBe(0)
    expect(sea.riverCrossings).toBe(0)
    expect(sea.days.foot).toBe(0)
    expect(sea.days.horse).toBe(0)
    expect(sea.days.ship).toBeGreaterThan(0)
    expect(sea.days.total).toBeCloseTo(sea.days.ship, 6)
  })

  it('pontos coincidentes retornam reachable: true com km: 0 e days.total: 0', () => {
    const w = makeTwoIslandsWorld()
    const landPt = { x: 20 + 1 * 30, y: 20 + 3 * 30 }
    const nearPt = { x: landPt.x + 0.1, y: landPt.y + 0.1 }
    const seaPt = { x: 20 + 5 * 30, y: 20 + 3 * 30 }

    for (const mode of ['land', 'multimodal'] as const) {
      const plan = planRoute(w, [landPt, nearPt], mode, 'horse')
      expect(plan.reachable).toBe(true)
      expect(plan.km).toBe(0)
      expect(plan.days.total).toBe(0)
    }

    const seaSame = planRoute(w, [seaPt, seaPt], 'sea', 'horse')
    expect(seaSame.reachable).toBe(true)
    expect(seaSame.km).toBe(0)
    expect(seaSame.days.total).toBe(0)
  })

  it('é determinístico entre chamadas idênticas e simplifyPoints preserva extremos', () => {
    let w = makeTwoIslandsWorld()
    ;[w] = addNamedMarker(w, 'port', 20 + 3 * 30, 20 + 2 * 30, 'Porto Norte')
    ;[w] = addNamedMarker(w, 'port', 20 + 3 * 30, 20 + 4 * 30, 'Porto Sul')
    ;[w] = addNamedMarker(w, 'port', 20 + 8 * 30, 20 + 3 * 30, 'Porto Leste')

    const a = { x: 20 + 1 * 30, y: 20 + 3 * 30 }
    const b = { x: 20 + 10 * 30, y: 20 + 3 * 30 }

    const p1 = planRoute(w, [a, b], 'multimodal', 'foot')
    const p2 = planRoute(w, [a, b], 'multimodal', 'foot')
    expect(p1).toEqual(p2)

    const simplified = simplifyPoints(p1.points, 4)
    expect(simplified).toHaveLength(4)
    expect(simplified[0]).toEqual({ x: p1.points[0], y: p1.points[1] })
    expect(simplified[3]).toEqual({ x: p1.points[p1.points.length - 2], y: p1.points[p1.points.length - 1] })
  })
})
