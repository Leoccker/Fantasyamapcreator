import { describe, expect, it } from 'vitest'
import { Biome, isWaterBiome } from './biomes'
import { generate } from './generate'
import { kingdomBounds } from './kingdoms'
import { getMesh } from './mesh'
import { pointInShape } from './shape'
import { fitShape, kingdomShape, pruneToShape } from './submapShape'
import { SHAPE_LIMITS, type State, type World } from './world'

const base = generate({ seed: 'contorno', width: 1000, height: 625, cellCount: 2000, continents: 1, waterPct: 30, kingdoms: 0 })
const mesh = getMesh(base)
const state = (id: number): State => ({ id, name: `R${id}`, color: '#000000', capital: null })
const x = (i: number) => base.points[2 * i]
const y = (i: number) => base.points[2 * i + 1]
const land = (i: number) => !isWaterBiome(base.biome[i])
const near = (cx: number, cy: number) => (i: number) => Math.hypot(x(i) - cx, y(i) - cy) < 60

/** Reino 1 em toda a terra que satisfaz `own`; o resto da terra é do reino 2. */
function painted(own: (i: number) => boolean): World {
  const stateId = new Uint16Array(mesh.n)
  for (let i = 0; i < mesh.n; i++) if (land(i)) stateId[i] = own(i) ? 1 : 2
  return { ...base, stateId, states: [state(1), state(2)] }
}

describe('kingdomShape', () => {
  it('mantém todos os pedaços disjuntos e deixa o enclave de fora', () => {
    const landCells = [...Array(mesh.n).keys()].filter((i) => land(i) && [...mesh.nIdx.subarray(mesh.nOff[i], mesh.nOff[i + 1])].every(land))
    const a = landCells[0]
    const b = landCells[landCells.length - 1]
    const hole = landCells.find((i) => Math.hypot(x(i) - x(a), y(i) - y(a)) < 5)!
    const w = painted((i) => (near(x(a), y(a))(i) || near(x(b), y(b))(i)) && Math.hypot(x(i) - x(hole), y(i) - y(hole)) >= 20)
    const shape = kingdomShape(w, 1)
    expect(pointInShape([shape], x(b), y(b))).toBe(true)
    expect(pointInShape([shape], x(hole), y(hole))).toBe(false)
  })

  it('inclui uma faixa de mar em volta da costa e fecha o contorno na borda do mapa', () => {
    const w = painted((i) => x(i) < 500)
    const shape = kingdomShape(w, 1)
    const shore = [...Array(mesh.n).keys()].find(
      (i) => w.biome[i] === Biome.Ocean && [...mesh.nIdx.subarray(mesh.nOff[i], mesh.nOff[i + 1])].some((j) => w.stateId[j] === 1),
    )!
    expect(pointInShape([shape], x(shore), y(shore))).toBe(true)

    const all: World = { ...base, biome: base.biome.map(() => Biome.Grassland), stateId: new Uint16Array(mesh.n).fill(1), states: [state(1)] }
    const full = kingdomShape(all, 1)
    for (const [px, py] of [[2, 2], [998, 2], [2, 623], [998, 623], [500, 312]]) expect(pointInShape([full], px, py)).toBe(true)
  })

  it('a faixa de mar não salta para células distantes pela borda do mapa', () => {
    const w = generate({ seed: 'almoco', width: 1000, height: 625, cellCount: 3000, continents: 3, waterPct: 60, kingdoms: 4 })
    const band = 4 * Math.sqrt((w.width * w.height) / getMesh(w).n)
    for (const { id } of w.states) {
      const b = kingdomBounds(w, id, 0) // já com a margem mínima de 20
      for (const ring of kingdomShape(w, id)) {
        for (let i = 0; i < ring.length; i += 2) {
          expect(ring[i]).toBeGreaterThanOrEqual(b.minX - band)
          expect(ring[i]).toBeLessThanOrEqual(b.maxX + band)
          expect(ring[i + 1]).toBeGreaterThanOrEqual(b.minY - band)
          expect(ring[i + 1]).toBeLessThanOrEqual(b.maxY + band)
        }
      }
    }
  })
})

describe('fitShape', () => {
  const circle = (n: number) => Array.from({ length: n }, (_, k) => [Math.cos((k / n) * 2 * Math.PI), Math.sin((k / n) * 2 * Math.PI)]).flat()

  it('dizima até o limite de pontos da camada e descarta anéis degenerados', () => {
    const out = fitShape([circle(9001), circle(3001), [0, 0, 1, 1]])
    expect(out).toHaveLength(2)
    const total = out.reduce((s, r) => s + r.length / 2, 0)
    expect(total).toBeLessThanOrEqual(SHAPE_LIMITS.points)
    expect(total).toBeGreaterThan(SHAPE_LIMITS.points / 2)
  })
})

describe('pruneToShape', () => {
  it('não muda um mundo sem forma', () => {
    expect(pruneToShape(base)).toBe(base)
  })

  it('remove o que está fora e dá a terra visível ao dono', () => {
    const region = {
      u0: 0, v0: 0, u1: 1, v1: 1, rootSeed: 'contorno', rootAspect: 1.6,
      borderDist: [0, 0, 0, 0] as [number, number, number, number], cellScale: 1, oceanEdges: [], lakeEdges: [],
      outline: [[[0, 0, 500, 0, 500, 625, 0, 625]]],
    }
    const w: World = {
      ...painted((i) => x(i) < 100),
      params: { ...base.params, region },
      markers: [
        { id: 10, kind: 'town', x: 100, y: 100, name: 'dentro', notes: '' },
        { id: 11, kind: 'capital', x: 900, y: 100, name: 'fora', notes: '' },
      ],
      labels: [{ id: 12, text: 'fora', x: 900, y: 100, size: 20, rotation: 0 }],
      routes: [
        { id: 13, kind: 'road', points: [700, 100, 900, 100] },
        { id: 14, kind: 'road', points: [900, 300, 100, 300] },
      ],
      cities: [],
    }
    w.states = [{ ...w.states[0], capital: 11 }, w.states[1]]
    const out = pruneToShape(w, 1)
    expect(out.markers.map((m) => m.id)).toEqual([10])
    expect(out.labels).toEqual([])
    expect(out.routes.map((r) => r.id)).toEqual([14])
    expect(out.states).toEqual([{ ...state(1), capital: null }])
    for (let i = 0; i < mesh.n; i++) {
      if (x(i) > 600) expect(out.stateId[i]).toBe(0)
      else if (x(i) < 500 && land(i)) expect(out.stateId[i]).toBe(1)
    }
    expect('cities' in out).toBe(false)
  })
})
