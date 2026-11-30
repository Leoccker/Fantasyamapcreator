// Distance and travel-time calculations (pure) for the ruler tool and gazetteer reference.
import type { GridType, MapSettings } from './settings'

export interface MeasurePoint {
  x: number
  y: number
}

/** Typical daily fantasy-campaign travel rates in km/day. */
export const TRAVEL_SPEEDS_KM_PER_DAY = {
  foot: 30,
  horse: 60,
  ship: 120,
} as const

export interface TravelTimes {
  foot: number
  horse: number
  ship: number
}

export interface MeasureResult {
  /** Total path length in map units. */
  units: number
  /** Total path length in kilometres (units * kmPerUnit). */
  km: number
  /** Distance measured in grid cells (km / gridKm). */
  cells: number
  gridType: GridType
  /** Estimated travel duration in days for each mode. */
  days: TravelTimes
}

/** Euclidean length of a polyline in map units. */
export function pathDistanceUnits(points: readonly MeasurePoint[]): number {
  let total = 0
  for (let i = 1; i < points.length; i++) {
    total += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y)
  }
  return total
}

/** Converts a map-unit distance into km, grid cells, and travel days by foot, horse, and ship. */
export function measureUnits(units: number, settings: Pick<MapSettings, 'kmPerUnit' | 'gridKm' | 'gridType'>): MeasureResult {
  const safeUnits = Number.isFinite(units) && units > 0 ? units : 0
  const km = safeUnits * settings.kmPerUnit
  const cells = settings.gridKm > 0 ? km / settings.gridKm : 0
  return {
    units: safeUnits,
    km,
    cells,
    gridType: settings.gridType,
    days: {
      foot: km / TRAVEL_SPEEDS_KM_PER_DAY.foot,
      horse: km / TRAVEL_SPEEDS_KM_PER_DAY.horse,
      ship: km / TRAVEL_SPEEDS_KM_PER_DAY.ship,
    },
  }
}

export function measurePath(points: readonly MeasurePoint[], settings: Pick<MapSettings, 'kmPerUnit' | 'gridKm' | 'gridType'>): MeasureResult {
  return measureUnits(pathDistanceUnits(points), settings)
}

function fmtNum(v: number, decimals: number): string {
  return v.toLocaleString('pt-BR', { minimumFractionDigits: 0, maximumFractionDigits: decimals })
}

export function formatDistanceKm(km: number): string {
  if (km <= 0) return '0 km'
  if (km < 1) return `${fmtNum(km, 2)} km`
  if (km < 10) return `${fmtNum(km, 1)} km`
  return `${fmtNum(Math.round(km), 0)} km`
}

export function formatGridCells(cells: number, gridType: GridType): string {
  const rounded = cells < 10 ? Math.round(cells * 10) / 10 : Math.round(cells)
  const plural = rounded !== 1
  const noun = gridType === 'hex' ? (plural ? 'hexágonos' : 'hexágono') : plural ? 'casas' : 'casa'
  return `${fmtNum(rounded, cells < 10 ? 1 : 0)} ${noun}`
}

export function formatTravelDays(days: number): string {
  if (days <= 0) return '0 h'
  if (days < 1) {
    const hours = Math.max(1, Math.round(days * 24))
    return hours >= 24 ? '1 dia' : `${hours} h`
  }
  const rounded = days < 10 ? Math.round(days * 10) / 10 : Math.round(days)
  const label = rounded === 1 ? 'dia' : 'dias'
  return `${fmtNum(rounded, days < 10 ? 1 : 0)} ${label}`
}
