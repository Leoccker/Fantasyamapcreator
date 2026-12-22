import { describe, expect, it } from 'vitest'
import { generate } from './generate'
import { getMesh } from './mesh'
import { pointInShape, shapeCells } from './shape'
import type { SubmapShape, World } from './world'

const rect = (x0: number, y0: number, x1: number, y1: number) => [x0, y0, x1, y0, x1, y1, x0, y1]
const reversed = (ring: number[]) => {
  const out: number[] = []
  for (let i = ring.length - 2; i >= 0; i -= 2) out.push(ring[i], ring[i + 1])
  return out
}

describe('pointInShape', () => {
  it('aceita tudo sem outline', () => {
    expect(pointInShape(undefined, 1, 2)).toBe(true)
  })

  it('respeita buracos (anel em sentido oposto) e mantém sobreposições de mesmo sentido', () => {
    const holed: SubmapShape = [rect(0, 0, 10, 10), reversed(rect(3, 3, 7, 7))]
    expect(pointInShape([holed], 1, 1)).toBe(true)
    expect(pointInShape([holed], 5, 5)).toBe(false)
    expect(pointInShape([holed], 11, 5)).toBe(false)
    expect(pointInShape([[rect(0, 0, 10, 10), rect(5, 0, 15, 10)]], 7, 5)).toBe(true)
  })

  it('preenche os dois laços de um oito', () => {
    const eight: SubmapShape = [[0, 0, 10, 10, 10, 0, 0, 10]]
    expect(pointInShape([eight], 2, 5)).toBe(true)
    expect(pointInShape([eight], 8, 5)).toBe(true)
    expect(pointInShape([eight], 5, 1)).toBe(false)
  })

  it('exige estar dentro de todas as camadas', () => {
    const layers: SubmapShape[] = [[rect(0, 0, 10, 10)], [rect(5, 0, 15, 10)]]
    expect(pointInShape(layers, 7, 5)).toBe(true)
    expect(pointInShape(layers, 2, 5)).toBe(false)
    expect(pointInShape(layers, 12, 5)).toBe(false)
  })
})

describe('shapeCells', () => {
  const base = generate({ seed: 'forma', width: 1000, height: 625, cellCount: 1000, continents: 1, waterPct: 45, kingdoms: 0 })

  it('é null sem outline', () => {
    expect(shapeCells(base)).toBeNull()
  })

  it('marca 2 dentro, 1 nos vizinhos de fora e 0 no resto', () => {
    const region = {
      u0: 0, v0: 0, u1: 1, v1: 1, rootSeed: 'forma', rootAspect: 1.6,
      borderDist: [0, 0, 0, 0] as [number, number, number, number], cellScale: 1, oceanEdges: [], lakeEdges: [],
      outline: [[rect(0, 0, 500, 625)]],
    }
    const w: World = { ...base, params: { ...base.params, region } }
    const cells = shapeCells(w)!
    const { nOff, nIdx } = getMesh(w)
    for (let i = 0; i < cells.length; i++) {
      const nearInside = Array.from(nIdx.subarray(nOff[i], nOff[i + 1])).some((j) => cells[j] === 2)
      expect(cells[i]).toBe(w.points[2 * i] < 500 ? 2 : nearInside ? 1 : 0)
    }
    expect(new Set(cells)).toEqual(new Set([0, 1, 2]))
    expect(shapeCells(w)).toBe(cells)
  })
})
