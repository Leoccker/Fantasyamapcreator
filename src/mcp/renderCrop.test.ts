import { describe, expect, it } from 'vitest'
import { generate } from '../core/generate'
import { addState } from '../core/items'
import { getMesh } from '../core/mesh'
import { kingdomBounds, rasterSizeForViewBox, resolveViewBox } from './renderCrop'

describe('renderCrop', () => {
  const world = generate({
    seed: 'crop-test',
    width: 1000,
    height: 625,
    cellCount: 1500,
    continents: 2,
    waterPct: 55,
    kingdoms: 3,
  })

  it('returns the full padded sheet when neither crop nor focusKingdomId is provided', () => {
    const { viewBox, cropped } = resolveViewBox(world, 38)
    expect(cropped).toBe(false)
    expect(viewBox).toEqual({ x: -38, y: -38, w: 1076, h: 701 })

    const sz = rasterSizeForViewBox(viewBox, 1024, false)
    expect(sz.targetWidth).toBe(1024)
    expect(sz.scale).toBeCloseTo(1024 / 1076, 5)
  })

  it('rejects passing both crop and focusKingdomId at the same time', () => {
    const kId = world.states[0].id
    expect(() =>
      resolveViewBox(world, 20, {
        crop: { minX: 100, minY: 100, maxX: 400, maxY: 300 },
        focusKingdomId: kId,
      }),
    ).toThrow(/crop.*focusKingdomId/i)
  })

  it('computes kingdomBounds from actual Voronoi polygon vertices and validates missing/empty kingdoms', () => {
    const kId = world.states[0].id
    const mesh = getMesh(world)
    let rawMinX = Infinity
    let rawMinY = Infinity
    let rawMaxX = -Infinity
    let rawMaxY = -Infinity
    for (let i = 0; i < mesh.n; i++) {
      if (world.stateId[i] !== kId) continue
      const poly = mesh.polys[i]
      if (!poly) continue
      for (let k = 0; k < poly.length; k += 2) {
        if (poly[k] < rawMinX) rawMinX = poly[k]
        if (poly[k] > rawMaxX) rawMaxX = poly[k]
        if (poly[k + 1] < rawMinY) rawMinY = poly[k + 1]
        if (poly[k + 1] > rawMaxY) rawMaxY = poly[k + 1]
      }
    }

    const marginFrac = 0.1
    const expectedMargin = Math.max(20, marginFrac * Math.max(rawMaxX - rawMinX, rawMaxY - rawMinY))
    const bounds = kingdomBounds(world, kId, marginFrac)
    expect(bounds.minX).toBeCloseTo(rawMinX - expectedMargin, 4)
    expect(bounds.minY).toBeCloseTo(rawMinY - expectedMargin, 4)
    expect(bounds.maxX).toBeCloseTo(rawMaxX + expectedMargin, 4)
    expect(bounds.maxY).toBeCloseTo(rawMaxY + expectedMargin, 4)

    expect(() => kingdomBounds(world, 9999)).toThrow(/não encontrado/)

    const [withEmptyState, sel] = addState(world)
    expect(() => kingdomBounds(withEmptyState, sel.id)).toThrow(/não possui território/)
  })

  it('enforces minimum crop size, clamps aspect ratio on extreme 1x4000 crops, and caps raster height <= 4096', () => {
    const tallWorld = { ...world, width: 4000, height: 4000 }
    const { viewBox, cropped } = resolveViewBox(tallWorld, 0, {
      crop: { minX: 100, maxX: 101, minY: 0, maxY: 4000 },
    })
    expect(cropped).toBe(true)
    expect(viewBox.w).toBeGreaterThanOrEqual(32)
    expect(viewBox.h).toBeGreaterThanOrEqual(32)
    expect(viewBox.h / viewBox.w).toBeLessThanOrEqual(4 + 1e-9)
    expect(viewBox.x).toBeGreaterThanOrEqual(0)
    expect(viewBox.x + viewBox.w).toBeLessThanOrEqual(4000)

    const raster = rasterSizeForViewBox(viewBox, 4096, true)
    expect(raster.targetWidth).toBeGreaterThanOrEqual(1)
    expect(raster.targetWidth * (viewBox.h / viewBox.w)).toBeLessThanOrEqual(4096)

    // Tiny crop near edge expands to >= 32 and stays clamped inside sheet.
    const tiny = resolveViewBox(world, 0, { crop: { minX: 0, maxX: 4, minY: 0, maxY: 4 } })
    expect(tiny.viewBox.x).toBe(0)
    expect(tiny.viewBox.y).toBe(0)
    expect(tiny.viewBox.w).toBe(32)
    expect(tiny.viewBox.h).toBe(32)
  })

  it('rejects empty intersections and invalid crop rectangles', () => {
    expect(() =>
      resolveViewBox(world, 20, { crop: { minX: 2000, maxX: 2500, minY: 0, maxY: 200 } }),
    ).toThrow(/não intercepta/)

    expect(() =>
      resolveViewBox(world, 20, { crop: { minX: 300, maxX: 100, minY: 0, maxY: 200 } }),
    ).toThrow(/inválido/)

    expect(() =>
      resolveViewBox(world, 20, { crop: { minX: Number.NaN, maxX: 100, minY: 0, maxY: 200 } }),
    ).toThrow(/inválido/)
  })
})
