import { describe, expect, it } from 'vitest'
import { formatDistanceKm, formatGridCells, formatTravelDays, measurePath, measureUnits, pathDistanceUnits, ROAD_TIME_FACTOR, TRAVEL_SPEEDS_KM_PER_DAY } from './measure'
import type { Route } from './world'

describe('régua e tempo de viagem', () => {
  it('soma trechos de uma rota em unidades do mapa', () => {
    expect(pathDistanceUnits([])).toBe(0)
    expect(pathDistanceUnits([{ x: 10, y: 20 }])).toBe(0)
    expect(pathDistanceUnits([{ x: 0, y: 0 }, { x: 3, y: 4 }, { x: 3, y: 14 }])).toBe(15)
  })

  it('converte distância em km, casas da grade e dias por meio de transporte usando kmPerUnit', () => {
    const m = measurePath(
      [
        { x: 0, y: 0 },
        { x: 60, y: 0 },
      ],
      { kmPerUnit: 2, gridKm: 24, gridType: 'hex' },
    )
    expect(m.units).toBe(60)
    expect(m.km).toBe(120)
    expect(m.cells).toBe(5)
    expect(m.days.foot).toBeCloseTo(120 / TRAVEL_SPEEDS_KM_PER_DAY.foot)
    expect(m.days.horse).toBeCloseTo(120 / TRAVEL_SPEEDS_KM_PER_DAY.horse)
    expect(m.days.ship).toBeCloseTo(120 / TRAVEL_SPEEDS_KM_PER_DAY.ship)
  })

  it('trata valores inválidos ou zero sem NaN', () => {
    const m = measureUnits(-5, { kmPerUnit: 1, gridKm: 50, gridType: 'square' })
    expect(m.km).toBe(0)
    expect(m.cells).toBe(0)
    expect(m.days).toEqual({ foot: 0, horse: 0, ship: 0 })
  })

  it('formata km, casas/hexágonos e horas/dias em português', () => {
    expect(formatDistanceKm(0)).toBe('0 km')
    expect(formatDistanceKm(4.5)).toBe('4,5 km')
    expect(formatDistanceKm(1250)).toBe('1.250 km')
    expect(formatGridCells(1, 'hex')).toBe('1 hexágono')
    expect(formatGridCells(3.4, 'hex')).toBe('3,4 hexágonos')
    expect(formatGridCells(1, 'square')).toBe('1 casa')
    expect(formatGridCells(12, 'square')).toBe('12 casas')
    expect(formatTravelDays(0.25)).toBe('6 h')
    expect(formatTravelDays(1)).toBe('1 dia')
    expect(formatTravelDays(2.5)).toBe('2,5 dias')
    expect(formatTravelDays(14.4)).toBe('14 dias')
  })

  it('reduz tempo de viagem a pé e a cavalo em trechos sobre estradas (mantendo barco igual)', () => {
    const settings = { kmPerUnit: 1, gridKm: 24, gridType: 'hex' as const }
    const pts = [
      { x: 0, y: 0 },
      { x: 120, y: 0 },
    ]
    const road: Route = { id: 1, kind: 'road', points: [0, 0, 120, 0] }
    const offRoad = measurePath(pts, settings, [])
    const onRoad = measurePath(pts, settings, [road])
    expect(onRoad.roadFraction).toBeCloseTo(1)
    expect(onRoad.days.foot).toBeCloseTo(offRoad.days.foot * ROAD_TIME_FACTOR)
    expect(onRoad.days.horse).toBeCloseTo(offRoad.days.horse * ROAD_TIME_FACTOR)
    expect(onRoad.days.ship).toBeCloseTo(offRoad.days.ship)
  })
})
