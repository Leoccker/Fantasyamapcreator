// Distance and travel-time calculations (pure) for the ruler tool and gazetteer reference.
import { pointToPolylineDistSq } from './routes'
import type { GridType, MapSettings } from './settings'
import type { Route } from './world'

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

/** Fator de tempo em estrada/trilha a pé ou a cavalo (40% mais rápido). */
export const ROAD_TIME_FACTOR = 0.6
const ROAD_HIT_RADIUS = 8
const ROAD_SAMPLE_STEP = 6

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
  /** Fração do trajeto (0..1) que segue estradas/trilhas terrestres. */
  roadFraction: number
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
export function measureUnits(units: number, settings: Pick<MapSettings, 'kmPerUnit' | 'gridKm' | 'gridType'>, roadFraction = 0): MeasureResult {
  const safeUnits = Number.isFinite(units) && units > 0 ? units : 0
  const rf = Number.isFinite(roadFraction) ? Math.min(1, Math.max(0, roadFraction)) : 0
  const km = safeUnits * settings.kmPerUnit
  const effLandKm = km * (1 - rf + rf * ROAD_TIME_FACTOR)
  const cells = settings.gridKm > 0 ? km / settings.gridKm : 0
  return {
    units: safeUnits,
    km,
    cells,
    gridType: settings.gridType,
    days: {
      foot: effLandKm / TRAVEL_SPEEDS_KM_PER_DAY.foot,
      horse: effLandKm / TRAVEL_SPEEDS_KM_PER_DAY.horse,
      ship: km / TRAVEL_SPEEDS_KM_PER_DAY.ship,
    },
    roadFraction: rf,
  }
}

interface LandRouteBox {
  pts: number[]
  minX: number
  minY: number
  maxX: number
  maxY: number
}

const landBoxMemo = new WeakMap<readonly Route[], LandRouteBox[]>()

function landRouteBoxes(routes: readonly Route[]): LandRouteBox[] {
  let boxes = landBoxMemo.get(routes)
  if (!boxes) {
    boxes = []
    for (const r of routes) {
      if (r.kind === 'sea' || r.points.length < 4) continue
      let minX = Infinity
      let minY = Infinity
      let maxX = -Infinity
      let maxY = -Infinity
      for (let i = 0; i < r.points.length; i += 2) {
        const x = r.points[i]
        const y = r.points[i + 1]
        if (x < minX) minX = x
        if (y < minY) minY = y
        if (x > maxX) maxX = x
        if (y > maxY) maxY = y
      }
      boxes.push({ pts: r.points, minX: minX - ROAD_HIT_RADIUS, minY: minY - ROAD_HIT_RADIUS, maxX: maxX + ROAD_HIT_RADIUS, maxY: maxY + ROAD_HIT_RADIUS })
    }
    landBoxMemo.set(routes, boxes)
  }
  return boxes
}

export function measurePath(
  points: readonly MeasurePoint[],
  settings: Pick<MapSettings, 'kmPerUnit' | 'gridKm' | 'gridType'>,
  routes?: readonly Route[],
): MeasureResult {
  const total = pathDistanceUnits(points)
  if (!routes?.length || total <= 0 || points.length < 2) return measureUnits(total, settings)

  const land = landRouteBoxes(routes)
  if (!land.length) return measureUnits(total, settings)

  const hitSq = ROAD_HIT_RADIUS * ROAD_HIT_RADIUS
  let roadUnits = 0
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]
    const b = points[i]
    const seg = Math.hypot(b.x - a.x, b.y - a.y)
    if (seg <= 0) continue
    const sMinX = Math.min(a.x, b.x)
    const sMaxX = Math.max(a.x, b.x)
    const sMinY = Math.min(a.y, b.y)
    const sMaxY = Math.max(a.y, b.y)
    const candidates = land.filter((r) => !(sMaxX < r.minX || sMinX > r.maxX || sMaxY < r.minY || sMinY > r.maxY))
    if (!candidates.length) continue
    const steps = Math.max(1, Math.ceil(seg / ROAD_SAMPLE_STEP))
    let hits = 0
    for (let s = 0; s < steps; s++) {
      const t = (s + 0.5) / steps
      const sx = a.x + (b.x - a.x) * t
      const sy = a.y + (b.y - a.y) * t
      for (const r of candidates) {
        if (sx < r.minX || sx > r.maxX || sy < r.minY || sy > r.maxY) continue
        if (pointToPolylineDistSq(r.pts, sx, sy) <= hitSq) {
          hits++
          break
        }
      }
    }
    roadUnits += (hits / steps) * seg
  }
  return measureUnits(total, settings, roadUnits / total)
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
