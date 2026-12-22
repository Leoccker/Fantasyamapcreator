import { describe, expect, it } from 'vitest'
import { cellSetLoops } from './cellLoops'
import { buildMesh } from './mesh'

// Grade 10x10 com linhas alternadas deslocadas (evita Delaunay degenerado), folha de 100x100.
const points = Float32Array.from(Array.from({ length: 100 }, (_, i) => [(i % 10) * 10 + (Math.floor(i / 10) % 2 ? 7 : 3), Math.floor(i / 10) * 10 + 5]).flat())
const mesh = buildMesh(points, 100, 100)
const dist = (i: number) => Math.hypot(points[2 * i] - 50, points[2 * i + 1] - 50)
const area = (p: number[]) => {
  let a = 0
  for (let i = 0; i < p.length; i += 2) a += p[i] * p[(i + 3) % p.length] - p[(i + 2) % p.length] * p[i + 1]
  return a / 2
}

describe('cellSetLoops', () => {
  it('anel de células: contorno e buraco saem em sentidos opostos, ambos como costa fechada', () => {
    const { coast, landFill } = cellSetLoops(mesh, 100, 100, (i) => dist(i) > 12 && dist(i) < 38)
    expect(coast).toHaveLength(2)
    expect(coast.every((l) => l.closed)).toBe(true)
    const areas = landFill.map((l) => area(l.pts)).sort((a, b) => a - b)
    expect(areas[0]).toBeLessThan(0)
    expect(areas[1]).toBeGreaterThan(-areas[0])
  })

  it('conjunto encostado na borda: o preenchimento vai até o canto e a costa fica só no lado interno', () => {
    const { coast, landFill } = cellSetLoops(mesh, 100, 100, (i) => points[2 * i] < 40)
    expect(landFill).toHaveLength(1)
    const corners = landFill[0].pts.flatMap((v, k, p) => (k % 2 ? [] : [`${v},${p[k + 1]}`]))
    expect(corners).toEqual(expect.arrayContaining(['0,0', '0,100']))
    expect(coast).toHaveLength(1)
    expect(coast[0].closed).toBe(false)
    expect(Math.min(...coast[0].pts.filter((_, k) => k % 2 === 0))).toBeGreaterThan(20)
  })

  it('todas as células: só a moldura do mapa, sem costa; nenhuma célula: nada', () => {
    const all = cellSetLoops(mesh, 100, 100, () => true)
    expect(all.coast).toEqual([])
    expect(all.landFill).toHaveLength(1)
    expect(Math.abs(area(all.landFill[0].pts))).toBeCloseTo(10000)
    expect(cellSetLoops(mesh, 100, 100, () => false)).toEqual({ coast: [], landFill: [] })
  })
})
