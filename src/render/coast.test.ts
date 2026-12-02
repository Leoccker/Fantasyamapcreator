import { describe, expect, it } from 'vitest'
import { generate } from '../core/generate'
import { coastEdges, getMesh } from '../core/mesh'
import { buildLandGeometry, chainEdges, polylinesToPathData, smooth } from './coast'

describe('costa', () => {
  it('um quadrado vira um contorno fechado de 4 pontos', () => {
    const sq = Float32Array.from([0, 0, 1, 0, 1, 1, 1, 0, 1, 1, 0, 1, 0, 0, 0, 1])
    const lines = chainEdges(sq)
    expect(lines).toHaveLength(1)
    expect(lines[0].closed).toBe(true)
    expect(lines[0].pts).toHaveLength(8)
  })

  it('costa de um mapa gerado vira só contornos fechados, usando todas as arestas', () => {
    const w = generate({ seed: 'costa', width: 800, height: 500, continents: 3, waterPct: 55, cellCount: 3000 })
    const edges = coastEdges(w, getMesh(w))
    const lines = chainEdges(edges)
    expect(lines.every((l) => l.closed)).toBe(true)
    expect(lines.reduce((s, l) => s + l.pts.length / 2, 0)).toBe(edges.length / 4)
  })

  it('Chaikin dobra os pontos de um contorno fechado a cada passo', () => {
    const loop = { pts: [0, 0, 10, 0, 10, 10, 0, 10], closed: true }
    expect(smooth(loop, 1).pts).toHaveLength(16)
    expect(smooth(loop, 2).pts).toHaveLength(32)
  })

  it('buildLandGeometry fecha silhueta de terra nas bordas em inland e coast sem traçar costa na moldura', () => {
    const hasBorderSegment = (pts: number[], W: number, H: number) => {
      const eps = 0.05
      for (let i = 0; i + 3 < pts.length; i += 2) {
        const [x1, y1, x2, y2] = [pts[i], pts[i + 1], pts[i + 2], pts[i + 3]]
        if (
          (Math.abs(x1) <= eps && Math.abs(x2) <= eps) ||
          (Math.abs(x1 - W) <= eps && Math.abs(x2 - W) <= eps) ||
          (Math.abs(y1) <= eps && Math.abs(y2) <= eps) ||
          (Math.abs(y1 - H) <= eps && Math.abs(y2 - H) <= eps)
        ) {
          return true
        }
      }
      return false
    }

    const inland = generate({ seed: 'geom-inland', width: 400, height: 300, continents: 2, waterPct: 12, cellCount: 1500, template: 'inland' })
    const gi = buildLandGeometry(inland)
    expect(gi.landFill.length).toBeGreaterThan(0)
    expect(gi.landFill.every((l) => l.closed)).toBe(true)
    expect(polylinesToPathData(gi.landFill)).toContain('Z')
    // Em inland (terra nas 4 bordas), apenas os lagos internos aparecem em coast (todos fechados e fora da moldura).
    for (const c of gi.coast) {
      expect(c.closed).toBe(true)
      expect(hasBorderSegment(c.pts, inland.width, inland.height)).toBe(false)
    }

    const coast = generate({ seed: 'geom-coast', width: 400, height: 300, continents: 2, waterPct: 50, cellCount: 1500, template: 'coast' })
    const gc = buildLandGeometry(coast)
    expect(gc.landFill.length).toBeGreaterThan(0)
    expect(gc.landFill.every((l) => l.closed)).toBe(true)
    expect(gc.coast.length).toBeGreaterThan(0)
    expect(gc.coast.some((c) => !c.closed)).toBe(true) // linha costeira aberta encontrando a moldura
    for (const c of gc.coast) expect(hasBorderSegment(c.pts, coast.width, coast.height)).toBe(false)
    expect(polylinesToPathData(gc.landFill)).toContain('Z')
  })
})
