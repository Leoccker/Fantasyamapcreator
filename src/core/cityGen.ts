// Watabou-inspired deterministic Voronoi city layout generator (pure TypeScript, no DOM).
// Produces urban wards, organic walls/towers/gates, meandering river/bridges, coast/harbor/piers,
// arterial & secondary streets, recursive block subdivision into medieval building footprints,
// patchwork farmland outside the walls, and dedicated precincts for Iconic Buildings.
import { Delaunay } from 'd3-delaunay'
import { Biome, isPaintable, isWaterBiome, type LandBiome } from './biomes'
import {
  addCityPoi,
  angleDiff,
  buildCityRecordFromContext,
  CITY_HEIGHT,
  CITY_LIMITS,
  CITY_WIDTH,
  cityMetersPerUnit,
  citySizeForMarkerKind,
  normalizeAngle,
  type CityGeoContext,
  type CityIconic,
  type CityPoiKind,
  type CityRecord,
  type CityRiverWidth,
  type CitySize,
  type CreateCityOptions,
  type IconicKind,
} from './city'
import { stateAt } from './items'
import { clamp } from './math'
import { getMesh, isLand } from './mesh'
import { makeNamer, type NameCulture } from './names'
import { riverMaxFlow, riverPolyline, riverWidthClass } from './rivers'
import { rngFor } from './rng'
import type { Marker, World } from './world'

export const WARD_KINDS = [
  'citadel',
  'market',
  'docks',
  'temple',
  'noble',
  'craftsmen',
  'residential',
  'slums',
  'park',
  'suburb',
  'farmland',
] as const
export type WardKind = (typeof WARD_KINDS)[number]

export const WARD_KIND_NAMES: Record<WardKind, string> = {
  citadel: 'Cidadela',
  market: 'Mercado',
  docks: 'Docas',
  temple: 'Templos',
  noble: 'Bairro Nobre',
  craftsmen: 'Artesãos',
  residential: 'Residencial',
  slums: 'Bairro Baixo',
  park: 'Jardins',
  suburb: 'Subúrbio',
  farmland: 'Campos',
}

export interface CityBuilding {
  /** Closed polygon flat [x0, y0, x1, y1, ...]. */
  polygon: number[]
  /** Roof ridge angle in radians (aligned with the building's long axis). */
  ridgeAngle: number
  /** Deterministic roof shade variation 0..1. */
  shade: number
  /** Optional L-cut courtyard style / roof pitch weight. */
  importance: number
}

export interface CityWard {
  id: string
  kind: WardKind
  name: string
  /** Closed polygon flat [x0, y0, ...]. */
  polygon: number[]
  center: [number, number]
  area: number
  insideWall: boolean
  buildings: CityBuilding[]
  trees: [number, number, number][]
}

export interface CityStreet {
  /** Flat polyline [x0, y0, x1, y1, ...]. */
  points: number[]
  width: number
  kind: 'arterial' | 'ring' | 'street' | 'spur'
}

export interface CityBridge {
  x: number
  y: number
  angle: number
  length: number
  width: number
}

export interface CityGate {
  x: number
  y: number
  angle: number
  name: string
}

export interface CityWall {
  /** Closed or waterfront-open polygon flat [x0, y0, ...]. */
  segments: number[][]
  closed: boolean
  towers: { x: number; y: number; r: number }[]
  gates: CityGate[]
}

export interface CityPier {
  x0: number
  y0: number
  x1: number
  y1: number
  width: number
}

export interface CityShip {
  x: number
  y: number
  angle: number
  length: number
}

export interface CityFarmField {
  polygon: number[]
  furrowAngle: number
  shade: number
}

export interface PlacedIconic {
  iconic: CityIconic
  x: number
  y: number
  /** Orientation angle in radians. */
  angle: number
  /** Visual architectural footprint radius. */
  radius: number
  /** Cleared bounding radius around the iconic building (for coarse checks & label placement). */
  precinctR: number
  /** Closed CCW convex polygon [x0, y0, ...] of the iconic's shape-matched plaza / perimeter avenue. */
  precinctPoly: number[]
  /** Front-to-center half-extent along `angle` (used to position rotation handles on the selection outline). */
  frontExtent: number
  /** Optional waterfront breakwater mole connecting a coastal lighthouse to shore. */
  mole?: { x0: number; y0: number; x1: number; y1: number; width: number }
}

export interface CityLayout {
  width: number
  height: number
  metersPerUnit: number
  coreRadius: number
  coastPoly?: number[]
  coastShoreline?: number[]
  riverPoly?: number[]
  riverCenterline?: number[]
  riverHalfWidth: number
  piers: CityPier[]
  ships: CityShip[]
  wall?: CityWall
  wards: CityWard[]
  streets: CityStreet[]
  bridges: CityBridge[]
  plazas: { polygon: number[]; center: [number, number] }[]
  iconics: PlacedIconic[]
  farms: CityFarmField[]
  outsideTrees: [number, number, number][]
}

export type CitySel =
  | { type: 'iconic'; id: number }
  | { type: 'poi'; id: number }
  | { type: 'ward'; id: string }

const CX = CITY_WIDTH / 2
const CY = CITY_HEIGHT / 2

function coreRadiusForSize(size: CitySize): number {
  switch (size) {
    case 'village':
      return 140
    case 'fort':
      return 160
    case 'town':
      return 210
    case 'city':
      return 268
    case 'capital':
      return 320
  }
}

/**
 * Builds the closed CCW convex plaza polygon tailored to each Iconic Building's architecture
 * (rectangles for Academy/Cathedral/Market, hexagon for Citadel, chamfered rect for Library,
 * ellipse for Arena, octagon for Monument/Lighthouse, circle for Sacred Tree), rotated by `angle`.
 */
export function buildIconicPrecinctPolygon(
  kind: IconicKind,
  x: number,
  y: number,
  angle: number,
  R: number,
  scale = 1,
): { poly: number[]; frontExtent: number; maxR: number } {
  const local: number[] = []
  let frontExtent = R * 1.32 * scale
  let maxR = frontExtent

  const pushRect = (hw: number, hh: number) => {
    local.push(-hw, -hh, hw, -hh, hw, hh, -hw, hh)
    frontExtent = hw
    maxR = Math.hypot(hw, hh)
  }

  const pushRegular = (rad: number, sides: number, rot0: number) => {
    for (let i = 0; i < sides; i++) {
      const a = rot0 + (i * Math.PI * 2) / sides
      local.push(Math.cos(a) * rad, Math.sin(a) * rad)
    }
    // Distance along local +X axis to the polygon boundary
    frontExtent = rad * Math.cos(rot0 === 0 ? 0 : Math.PI / sides)
    maxR = rad
  }

  switch (kind) {
    case 'academy':
      pushRect(R * 1.32 * scale, R * 1.04 * scale)
      break
    case 'cathedral':
      pushRect(R * 1.34 * scale, R * 1.04 * scale)
      break
    case 'grand_market':
      pushRect(R * 1.24 * scale, R * 1.12 * scale)
      break
    case 'library': {
      const hw = R * 1.36 * scale
      const hh = R * 1.02 * scale
      const ch = R * 0.28 * scale
      local.push(
        -hw + ch,
        -hh,
        hw - ch,
        -hh,
        hw,
        -hh + ch,
        hw,
        hh - ch,
        hw - ch,
        hh,
        -hw + ch,
        hh,
        -hw,
        hh - ch,
        -hw,
        -hh + ch,
      )
      frontExtent = hw
      maxR = Math.hypot(hw - ch, hh)
      break
    }
    case 'citadel':
      pushRegular(R * 1.38 * scale, 6, Math.PI / 6)
      break
    case 'monument':
      pushRegular(R * 1.36 * scale, 8, Math.PI / 8)
      break
    case 'lighthouse':
      pushRegular(R * 1.32 * scale, 8, Math.PI / 8)
      break
    case 'arena': {
      const rx = R * 1.38 * scale
      const ry = R * 1.04 * scale
      const n = 20
      for (let i = 0; i < n; i++) {
        const a = (i * Math.PI * 2) / n
        local.push(Math.cos(a) * rx, Math.sin(a) * ry)
      }
      frontExtent = rx
      maxR = rx
      break
    }
    case 'sacred_tree': {
      const rad = R * 1.34 * scale
      const n = 20
      for (let i = 0; i < n; i++) {
        const a = (i * Math.PI * 2) / n
        local.push(Math.cos(a) * rad, Math.sin(a) * rad)
      }
      frontExtent = rad
      maxR = rad
      break
    }
  }

  const ca = Math.cos(angle)
  const sa = Math.sin(angle)
  const poly: number[] = []
  for (let i = 0; i < local.length; i += 2) {
    const lx = local[i]
    const ly = local[i + 1]
    poly.push(x + lx * ca - ly * sa, y + lx * sa + ly * ca)
  }
  return { poly: ensureCCW(poly), frontExtent, maxR }
}

/** Distance from point (x, y) to the closed perimeter of `poly`. */
export function distToPolygonEdge(x: number, y: number, poly: readonly number[]): number {
  const n = poly.length / 2
  let best = Infinity
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n
    const d = pointToSegDist(x, y, poly[2 * i], poly[2 * i + 1], poly[2 * j], poly[2 * j + 1])
    if (d < best) best = d
  }
  return best
}

function pointInsideOrNearPoly(x: number, y: number, poly: readonly number[], pad: number): boolean {
  if (poly.length < 6) return false
  if (pointInPolygon(x, y, poly)) return true
  return pad > 0 && distToPolygonEdge(x, y, poly) < pad
}

export function iconicRadius(kind: IconicKind, size: CitySize): number {
  const scale = size === 'capital' ? 1.12 : size === 'city' ? 1.04 : size === 'village' ? 0.86 : 0.96
  switch (kind) {
    case 'citadel':
      return 48 * scale
    case 'arena':
      return 44 * scale
    case 'academy':
      return 42 * scale
    case 'cathedral':
      return 40 * scale
    case 'grand_market':
      return 38 * scale
    case 'library':
      return 36 * scale
    case 'sacred_tree':
      return 32 * scale
    case 'lighthouse':
      return 24 * scale
    case 'monument':
      return 26 * scale
  }
}

// ---------------------------------------------------------------------------
// 2D polygon geometry helpers (pure, flat [x0, y0, ...] representation)
// ---------------------------------------------------------------------------

function polyAreaSigned(p: readonly number[]): number {
  const n = p.length / 2
  if (n < 3) return 0
  let s = 0
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n
    s += p[2 * i] * p[2 * j + 1] - p[2 * j] * p[2 * i + 1]
  }
  return s * 0.5
}

function polyCentroid(p: readonly number[]): [number, number] {
  const n = p.length / 2
  if (n === 0) return [CX, CY]
  const a = polyAreaSigned(p)
  if (Math.abs(a) < 1e-4) {
    let sx = 0
    let sy = 0
    for (let i = 0; i < n; i++) {
      sx += p[2 * i]
      sy += p[2 * i + 1]
    }
    return [sx / n, sy / n]
  }
  let cx = 0
  let cy = 0
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n
    const c = p[2 * i] * p[2 * j + 1] - p[2 * j] * p[2 * i + 1]
    cx += (p[2 * i] + p[2 * j]) * c
    cy += (p[2 * i + 1] + p[2 * j + 1]) * c
  }
  return [cx / (6 * a), cy / (6 * a)]
}

function ensureCCW(p: number[]): number[] {
  if (polyAreaSigned(p) >= 0) return p
  const out: number[] = []
  for (let i = p.length - 2; i >= 0; i -= 2) out.push(p[i], p[i + 1])
  return out
}

export function pointInPolygon(x: number, y: number, p: readonly number[]): boolean {
  const n = p.length / 2
  let inside = false
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = p[2 * i]
    const yi = p[2 * i + 1]
    const xj = p[2 * j]
    const yj = p[2 * j + 1]
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-12) + xi
    if (intersect) inside = !inside
  }
  return inside
}

/** Insets a convex CCW polygon inward by `d` units using half-plane intersection (Sutherland-Hodgman). */
function insetConvexPolygon(poly: readonly number[], d: number): number[] {
  let curr = ensureCCW([...poly])
  const n0 = curr.length / 2
  if (n0 < 3) return []
  const orig = curr
  for (let i = 0; i < n0; i++) {
    const j = (i + 1) % n0
    const ax = orig[2 * i]
    const ay = orig[2 * i + 1]
    const bx = orig[2 * j]
    const by = orig[2 * j + 1]
    const ex = bx - ax
    const ey = by - ay
    const len = Math.hypot(ex, ey)
    if (len < 1e-4) continue
    // Inward normal for CCW polygon is (-ey/len, ex/len)
    const nx = -ey / len
    const ny = ex / len
    const ox = ax + nx * d
    const oy = ay + ny * d
    curr = clipByHalfPlane(curr, ox, oy, nx, ny)
    if (curr.length < 6) return []
  }
  return curr
}

/** Clips polygon to half-plane (p - o) . n >= 0. */
function clipByHalfPlane(poly: readonly number[], ox: number, oy: number, nx: number, ny: number): number[] {
  const n = poly.length / 2
  if (n < 3) return []
  const out: number[] = []
  let prevX = poly[2 * (n - 1)]
  let prevY = poly[2 * (n - 1) + 1]
  let prevD = (prevX - ox) * nx + (prevY - oy) * ny
  for (let i = 0; i < n; i++) {
    const curX = poly[2 * i]
    const curY = poly[2 * i + 1]
    const curD = (curX - ox) * nx + (curY - oy) * ny
    if (curD >= 0) {
      if (prevD < 0) {
        const t = prevD / (prevD - curD)
        out.push(prevX + t * (curX - prevX), prevY + t * (curY - prevY))
      }
      out.push(curX, curY)
    } else if (prevD >= 0) {
      const t = prevD / (prevD - curD)
      out.push(prevX + t * (curX - prevX), prevY + t * (curY - prevY))
    }
    prevX = curX
    prevY = curY
    prevD = curD
  }
  return out
}

/** Finds longest edge / principal axis of a polygon for OBB splitting. */
function principalAxis(poly: readonly number[]): { angle: number; minU: number; maxU: number; minV: number; maxV: number } {
  const n = poly.length / 2
  let bestAngle = 0
  let bestLen = -1
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n
    const dx = poly[2 * j] - poly[2 * i]
    const dy = poly[2 * j + 1] - poly[2 * i + 1]
    const len = dx * dx + dy * dy
    if (len > bestLen) {
      bestLen = len
      bestAngle = Math.atan2(dy, dx)
    }
  }
  const ca = Math.cos(bestAngle)
  const sa = Math.sin(bestAngle)
  let minU = Infinity
  let maxU = -Infinity
  let minV = Infinity
  let maxV = -Infinity
  for (let i = 0; i < n; i++) {
    const x = poly[2 * i]
    const y = poly[2 * i + 1]
    const u = x * ca + y * sa
    const v = -x * sa + y * ca
    if (u < minU) minU = u
    if (u > maxU) maxU = u
    if (v < minV) minV = v
    if (v > maxV) maxV = v
  }
  return { angle: bestAngle, minU, maxU, minV, maxV }
}

/** Splits a convex polygon along its longest OBB dimension with an optional `gap` alley between halves. */
function splitConvexPolygon(poly: readonly number[], gap: number, rng: () => number): [number[], number[]] | null {
  const { angle, minU, maxU, minV, maxV } = principalAxis(poly)
  const spanU = maxU - minU
  const spanV = maxV - minV
  const cutAlongU = spanU >= spanV
  const ca = Math.cos(angle)
  const sa = Math.sin(angle)
  // Slight organic tilt (+/- 4 deg) so medieval blocks feel hand-surveyed.
  const tilt = (rng() - 0.5) * 0.14
  const a2 = angle + tilt
  const ca2 = Math.cos(a2)
  const sa2 = Math.sin(a2)

  // Normal of the cutting plane: perpendicular to the split axis.
  const nx = cutAlongU ? ca2 : -sa2
  const ny = cutAlongU ? sa2 : ca2
  const ratio = 0.4 + rng() * 0.2
  const [cx, cy] = polyCentroid(poly)
  const uMid = minU + spanU * ratio
  const vMid = minV + spanV * ratio
  const ox = cutAlongU ? uMid * ca - ((minV + maxV) * 0.5) * sa : ((minU + maxU) * 0.5) * ca - vMid * sa
  const oy = cutAlongU ? uMid * sa + ((minV + maxV) * 0.5) * ca : ((minU + maxU) * 0.5) * sa + vMid * ca
  const mx = ox * 0.7 + cx * 0.3
  const my = oy * 0.7 + cy * 0.3

  const halfGap = gap * 0.5
  const left = clipByHalfPlane(poly, mx - nx * halfGap, my - ny * halfGap, -nx, -ny)
  const right = clipByHalfPlane(poly, mx + nx * halfGap, my + ny * halfGap, nx, ny)
  if (left.length < 6 || right.length < 6) return null
  return [left, right]
}

function pointToSegDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const abx = bx - ax
  const aby = by - ay
  const lenSq = abx * abx + aby * aby
  if (lenSq < 1e-8) return Math.hypot(px - ax, py - ay)
  const t = clamp(((px - ax) * abx + (py - ay) * aby) / lenSq, 0, 1)
  return Math.hypot(px - (ax + t * abx), py - (ay + t * aby))
}

function distToPolyline(px: number, py: number, pts: readonly number[]): number {
  let best = Infinity
  for (let i = 0; i + 3 < pts.length; i += 2) {
    const d = pointToSegDist(px, py, pts[i], pts[i + 1], pts[i + 2], pts[i + 3])
    if (d < best) best = d
  }
  return best
}

function segmentIntersect(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): [number, number] | null {
  const rX = bx - ax
  const rY = by - ay
  const sX = dx - cx
  const sY = dy - cy
  const denom = rX * sY - rY * sX
  if (Math.abs(denom) < 1e-8) return null
  const u = ((cx - ax) * rY - (cy - ay) * rX) / denom
  const t = ((cx - ax) * sY - (cy - ay) * sX) / denom
  if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return [ax + t * rX, ay + t * rY]
  return null
}

// ---------------------------------------------------------------------------
// Hydrology: organic coastline & meandering river
// ---------------------------------------------------------------------------

interface WaterModel {
  isCoastWater(x: number, y: number): boolean
  isRiverWater(x: number, y: number, pad?: number): boolean
  isAnyWater(x: number, y: number, pad?: number): boolean
  coastShorePoint(t: number): [number, number]
  coastPoly?: number[]
  coastShoreline?: number[]
  riverPoly?: number[]
  riverCenterline?: number[]
  riverHalfWidth: number
  piers: CityPier[]
  ships: CityShip[]
}

function buildWaterModel(city: CityRecord, coreR: number, rng: () => number): WaterModel {
  const riverHalfWidth = city.hasRiver ? (city.riverWidth === 'wide' ? 28 : city.riverWidth === 'medium' ? 19 : 12) : 0

  // 1. Coastline
  const ca = city.coastAngle
  const ux = Math.cos(ca)
  const uy = Math.sin(ca)
  const tx = -uy
  const ty = ux
  const shoreDistBase = coreR * (city.size === 'village' ? 0.48 : 0.56)
  const p1 = rng() * Math.PI * 2
  const p2 = rng() * Math.PI * 2
  const p3 = rng() * Math.PI * 2
  const bayCurve = 0.00024 + rng() * 0.00018

  const shoreOffset = (s: number): number =>
    shoreDistBase +
    Math.sin(s * 0.0055 + p1) * 32 +
    Math.sin(s * 0.014 + p2) * 14 +
    Math.sin(s * 0.029 + p3) * 5 -
    s * s * bayCurve

  const isCoastWater = (x: number, y: number): boolean => {
    if (!city.hasCoast) return false
    const dx = x - CX
    const dy = y - CY
    const along = dx * ux + dy * uy
    const across = dx * tx + dy * ty
    return along > shoreOffset(across)
  }

  let coastPoly: number[] | undefined
  let coastShoreline: number[] | undefined
  const coastShorePoint = (s: number): [number, number] => {
    const off = shoreOffset(s)
    return [CX + ux * off + tx * s, CY + uy * off + ty * s]
  }

  if (city.hasCoast) {
    const samples = 72
    const shore: number[] = []
    for (let i = 0; i <= samples; i++) {
      const s = -850 + (1700 * i) / samples
      const [sx, sy] = coastShorePoint(s)
      shore.push(sx, sy)
    }
    coastShoreline = shore
    // Close water polygon far into the sea side.
    const poly = [...shore]
    const far = 1100
    poly.push(CX + ux * far + tx * 850, CY + uy * far + ty * 850)
    poly.push(CX + ux * far - tx * 850, CY + uy * far - ty * 850)
    coastPoly = poly
  }

  // 2. River
  let riverCenterline: number[] | undefined
  let riverPoly: number[] | undefined
  if (city.hasRiver) {
    const ra = city.riverAngle
    const rux = Math.cos(ra)
    const ruy = Math.sin(ra)
    const rtx = -ruy
    const rty = rux
    // Slight offset from exact city center so the main square sits on one bank cleanly.
    const lateralShift = (rng() < 0.5 ? 1 : -1) * (coreR * 0.14 + rng() * coreR * 0.14)
    const rp1 = rng() * Math.PI * 2
    const rp2 = rng() * Math.PI * 2
    const amp1 = 36 + rng() * 32
    const amp2 = 14 + rng() * 14
    const center: number[] = []
    const leftBank: number[] = []
    const rightBank: number[] = []
    const steps = 64
    for (let i = 0; i <= steps; i++) {
      const t = -760 + (1520 * i) / steps
      const wobble = lateralShift + Math.sin(t * 0.0052 + rp1) * amp1 + Math.sin(t * 0.013 + rp2) * amp2
      const x = CX + rux * t + rtx * wobble
      const y = CY + ruy * t + rty * wobble
      center.push(x, y)
    }
    // Trim open-ocean portions from BOTH ends when coastal, keeping the longest dry-land span + 1 sample into the bay mouth.
    let startIdx = 0
    let endIdx = steps
    if (city.hasCoast) {
      let bestStart = -1
      let bestEnd = -1
      let runStart = -1
      for (let i = 0; i <= steps; i++) {
        const wet = isCoastWater(center[2 * i], center[2 * i + 1])
        if (!wet) {
          if (runStart === -1) runStart = i
          if (i - runStart > bestEnd - bestStart) {
            bestStart = runStart
            bestEnd = i
          }
        } else {
          runStart = -1
        }
      }
      if (bestStart === -1) {
        // River lies entirely in open sea: omit it cleanly.
        startIdx = 1
        endIdx = 0
      } else {
        startIdx = Math.max(0, bestStart - 1)
        endIdx = Math.min(steps, bestEnd + 1)
      }
    }
    const trimmedCount = endIdx - startIdx + 1
    if (trimmedCount >= 2) {
      const trimmedCenter = center.slice(startIdx * 2, (endIdx + 1) * 2)
      for (let i = 0; i < trimmedCount; i++) {
        const x = trimmedCenter[2 * i]
        const y = trimmedCenter[2 * i + 1]
        const i0 = Math.max(0, i - 1)
        const i1 = Math.min(trimmedCount - 1, i + 1)
        const dx = trimmedCenter[2 * i1] - trimmedCenter[2 * i0]
        const dy = trimmedCenter[2 * i1 + 1] - trimmedCenter[2 * i0 + 1]
        const len = Math.max(1e-4, Math.hypot(dx, dy))
        const nx = -dy / len
        const ny = dx / len
        const mouthBoost = city.hasCoast && isCoastWater(x + rux * 45, y + ruy * 45) ? 1.35 : 1
        const w = riverHalfWidth * mouthBoost * (0.92 + 0.16 * Math.sin((startIdx + i) * 0.35 + rp1))
        leftBank.push(x + nx * w, y + ny * w)
        rightBank.push(x - nx * w, y - ny * w)
      }
      const rPoly = [...leftBank]
      for (let i = rightBank.length - 2; i >= 0; i -= 2) rPoly.push(rightBank[i], rightBank[i + 1])
      riverCenterline = trimmedCenter
      riverPoly = rPoly
    }
  }

  const isRiverWater = (x: number, y: number, pad = 0): boolean => {
    if (!riverCenterline) return false
    return distToPolyline(x, y, riverCenterline) <= riverHalfWidth + pad
  }

  const isAnyWater = (x: number, y: number, pad = 0): boolean => isCoastWater(x, y) || isRiverWater(x, y, pad)

  // 3. Harbor piers & anchored boats along the urban shoreline
  const piers: CityPier[] = []
  const ships: CityShip[] = []
  if (city.hasCoast) {
    const pierCount = city.size === 'capital' ? 6 : city.size === 'city' ? 5 : city.size === 'town' ? 4 : 2
    const span = coreR * 0.95
    for (let k = 0; k < pierCount; k++) {
      const frac = (k / (pierCount - 1)) * 2 - 1
      const s = frac * span + (rng() - 0.5) * 26
      const [sx, sy] = coastShorePoint(s)
      if (isRiverWater(sx, sy, 14)) continue
      const len = 34 + rng() * 34
      const x1 = sx + ux * len
      const y1 = sy + uy * len
      piers.push({ x0: sx - ux * 6, y0: sy - uy * 6, x1, y1, width: 6 + rng() * 3 })
      // Add a moored sailing vessel near some piers.
      if (rng() < 0.72) {
        const side = rng() < 0.5 ? 1 : -1
        ships.push({
          x: x1 + ux * (14 + rng() * 24) + tx * side * (16 + rng() * 14),
          y: y1 + uy * (14 + rng() * 24) + ty * side * (16 + rng() * 14),
          angle: ca + Math.PI * 0.5 + (rng() - 0.5) * 0.5,
          length: 14 + rng() * 8,
        })
      }
    }
  }

  return {
    isCoastWater,
    isRiverWater,
    isAnyWater,
    coastShorePoint,
    coastPoly,
    coastShoreline,
    riverPoly,
    riverCenterline,
    riverHalfWidth,
    piers,
    ships,
  }
}

// ---------------------------------------------------------------------------
// Voronoi urban ward mesh + wall extraction + Dijkstra street network
// ---------------------------------------------------------------------------

interface RawWardCell {
  index: number
  poly: number[]
  cx: number
  cy: number
  area: number
  water: boolean
  inner: boolean
  suburb: boolean
  neighbors: number[]
}

function generateVoronoiMesh(city: CityRecord, coreR: number, water: WaterModel, rng: () => number): RawWardCell[] {
  const pts: number[] = []
  const coreWardTarget =
    city.size === 'capital' ? 38 : city.size === 'city' ? 28 : city.size === 'town' ? 19 : city.size === 'fort' ? 12 : 10
  // Explicit land-based iconic buildings carve their own Voronoi plaza site so surrounding wards & streets wrap around them!
  const pinnedIconics: { x: number; y: number; clearR: number }[] = []
  for (const ic of city.iconics) {
    if (ic.x === undefined || ic.y === undefined) continue
    if (water.isAnyWater(ic.x, ic.y, 4)) continue
    const rad = iconicRadius(ic.kind, city.size)
    pinnedIconics.push({ x: ic.x, y: ic.y, clearR: rad * 1.48 * 1.28 })
  }

  // Golden-angle spiral inside core + suburbs + countryside for crisp radial medieval layout.
  const golden = Math.PI * (3 - Math.sqrt(5))
  const totalRings = coreWardTarget + 44
  for (let i = 0; i < totalRings; i++) {
    let r: number
    if (i < coreWardTarget) {
      r = Math.sqrt((i + 0.35) / coreWardTarget) * coreR * 0.96
    } else {
      const k = i - coreWardTarget
      r = coreR * 1.05 + Math.pow((k + 0.5) / 44, 0.85) * (590 - coreR)
    }
    const a = i * golden + (rng() - 0.5) * 0.28
    const jr = r * (0.9 + rng() * 0.2)
    let x = clamp(CX + Math.cos(a) * jr, 18, CITY_WIDTH - 18)
    let y = clamp(CY + Math.sin(a) * jr, 18, CITY_HEIGHT - 18)
    // Gently push spiral sites out of explicit iconic precincts so neighboring blocks frame the plaza cleanly.
    for (const pin of pinnedIconics) {
      const dx = x - pin.x
      const dy = y - pin.y
      const d = Math.hypot(dx, dy)
      if (d < pin.clearR) {
        const ang = d > 1e-3 ? Math.atan2(dy, dx) : a
        x = clamp(pin.x + Math.cos(ang) * (pin.clearR + 8), 18, CITY_WIDTH - 18)
        y = clamp(pin.y + Math.sin(ang) * (pin.clearR + 8), 18, CITY_HEIGHT - 18)
      }
    }
    pts.push(x, y)
  }

  // Append dedicated pinned Voronoi sites for explicit iconics.
  const firstPinnedIdx = pts.length / 2
  for (const pin of pinnedIconics) {
    pts.push(pin.x, pin.y)
  }

  // 1 pass of Lloyd relaxation inside the urban core (keeping pinned iconic sites fixed!).
  let delaunay = new Delaunay(pts)
  let voronoi = delaunay.voronoi([0, 0, CITY_WIDTH, CITY_HEIGHT])
  for (let i = 0; i < coreWardTarget; i++) {
    if (i >= firstPinnedIdx) break
    const cell = voronoi.cellPolygon(i)
    if (!cell || cell.length < 4) continue
    const flat: number[] = []
    for (let k = 0; k < cell.length - 1; k++) flat.push(cell[k][0], cell[k][1])
    const [cx, cy] = polyCentroid(flat)
    let nx = clamp(pts[2 * i] * 0.35 + cx * 0.65, 18, CITY_WIDTH - 18)
    let ny = clamp(pts[2 * i + 1] * 0.35 + cy * 0.65, 18, CITY_HEIGHT - 18)
    for (const pin of pinnedIconics) {
      const dx = nx - pin.x
      const dy = ny - pin.y
      const d = Math.hypot(dx, dy)
      if (d < pin.clearR) {
        const ang = d > 1e-3 ? Math.atan2(dy, dx) : 0
        nx = clamp(pin.x + Math.cos(ang) * (pin.clearR + 4), 18, CITY_WIDTH - 18)
        ny = clamp(pin.y + Math.sin(ang) * (pin.clearR + 4), 18, CITY_HEIGHT - 18)
      }
    }
    pts[2 * i] = nx
    pts[2 * i + 1] = ny
  }
  delaunay = new Delaunay(pts)
  voronoi = delaunay.voronoi([0, 0, CITY_WIDTH, CITY_HEIGHT])

  // Perturbed inner-city radius profile so the wall has an authentic organic shape.
  const wp1 = rng() * Math.PI * 2
  const wp2 = rng() * Math.PI * 2
  const wallRadiusAt = (ang: number): number =>
    coreR * (0.95 + 0.09 * Math.sin(ang * 2 + wp1) + 0.06 * Math.sin(ang * 3 + wp2))

  const n = pts.length / 2
  const cells: RawWardCell[] = []
  for (let i = 0; i < n; i++) {
    const raw = voronoi.cellPolygon(i)
    const flat: number[] = []
    if (raw && raw.length >= 4) {
      for (let k = 0; k < raw.length - 1; k++) flat.push(raw[k][0], raw[k][1])
    }
    const poly = ensureCCW(flat)
    const [cx, cy] = polyCentroid(poly)
    const area = Math.abs(polyAreaSigned(poly))
    const isCoast = water.isCoastWater(cx, cy)
    const isRiver = water.isRiverWater(cx, cy, -2)
    const isWater = isCoast || isRiver
    const ang = Math.atan2(cy - CY, cx - CX)
    const dist = Math.hypot(cx - CX, cy - CY)
    // Include river-spanning cells inside the wall radius so the city wall encircles both banks smoothly!
    const inner = !isCoast && dist <= wallRadiusAt(ang)
    cells.push({
      index: i,
      poly,
      cx,
      cy,
      area,
      water: isWater,
      inner,
      suburb: false,
      neighbors: [...delaunay.neighbors(i)],
    })
  }

  // Keep only the main connected component of inner cells (containing the closest land cell to center).
  let seedIdx = -1
  let bestDist = Infinity
  for (const c of cells) {
    if (c.water) continue
    const d = Math.hypot(c.cx - CX, c.cy - CY)
    if (d < bestDist) {
      bestDist = d
      seedIdx = c.index
    }
  }
  if (seedIdx >= 0) {
    cells[seedIdx].inner = true
    const keep = new Set<number>([seedIdx])
    const q = [seedIdx]
    while (q.length) {
      const u = q.pop()!
      for (const v of cells[u].neighbors) {
        if (!keep.has(v) && cells[v].inner) {
          keep.add(v)
          q.push(v)
        }
      }
    }
    for (const c of cells) {
      if (c.inner && !keep.has(c.index)) c.inner = false
    }
  }

  // Mark extramural suburbs: land cells adjacent to inner cells, biased along road approaches.
  for (const c of cells) {
    if (c.inner || c.water) continue
    if (!c.neighbors.some((nb) => cells[nb].inner)) continue
    const ang = Math.atan2(c.cy - CY, c.cx - CX)
    const nearRoad = city.roadAngles.some((ra) => angleDiff(ra, ang) < 0.42)
    const dist = Math.hypot(c.cx - CX, c.cy - CY)
    if ((nearRoad && dist < coreR * 1.55) || (city.size === 'capital' && dist < coreR * 1.38 && rng() < 0.65)) {
      c.suburb = true
    }
  }

  return cells
}

/** Quantizes a Voronoi vertex coordinate into a stable graph key. */
const vKey = (x: number, y: number) => `${Math.round(x * 2)},${Math.round(y * 2)}`

interface RoadGraph {
  verts: { x: number; y: number }[]
  adj: { to: number; cost: number }[][]
  vertexId(x: number, y: number): number
  nearestVertex(x: number, y: number): number
}

function buildVoronoiRoadGraph(cells: RawWardCell[], water: WaterModel): RoadGraph {
  const keyToId = new Map<string, number>()
  const verts: { x: number; y: number }[] = []
  const adj: { to: number; cost: number }[][] = []
  const edgeSeen = new Set<string>()

  const vertexId = (x: number, y: number): number => {
    const k = vKey(x, y)
    const existing = keyToId.get(k)
    if (existing !== undefined) return existing
    const id = verts.length
    verts.push({ x, y })
    adj.push([])
    keyToId.set(k, id)
    return id
  }

  for (const c of cells) {
    const p = c.poly
    const n = p.length / 2
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n
      const ax = p[2 * i]
      const ay = p[2 * i + 1]
      const bx = p[2 * j]
      const by = p[2 * j + 1]
      const u = vertexId(ax, ay)
      const v = vertexId(bx, by)
      if (u === v) continue
      const ek = u < v ? `${u}:${v}` : `${v}:${u}`
      if (edgeSeen.has(ek)) continue
      edgeSeen.add(ek)
      const mx = (ax + bx) * 0.5
      const my = (ay + by) * 0.5
      // Avoid routing through open sea; allow crossing river at higher cost so bridges stay scarce & realistic.
      if (water.isCoastWater(mx, my)) continue
      const len = Math.hypot(bx - ax, by - ay)
      const cost = water.isRiverWater(mx, my, 2) ? len * 2.6 : len
      adj[u].push({ to: v, cost })
      adj[v].push({ to: u, cost })
    }
  }

  const nearestVertex = (x: number, y: number): number => {
    let best = 0
    let bestD = Infinity
    for (let i = 0; i < verts.length; i++) {
      const d = Math.hypot(verts[i].x - x, verts[i].y - y)
      if (d < bestD) {
        bestD = d
        best = i
      }
    }
    return best
  }

  return { verts, adj, vertexId, nearestVertex }
}

function dijkstraPath(graph: RoadGraph, start: number, goal: number): number[] {
  const n = graph.verts.length
  const dist = new Float64Array(n).fill(Infinity)
  const prev = new Int32Array(n).fill(-1)
  const visited = new Uint8Array(n)
  dist[start] = 0

  for (let iter = 0; iter < n; iter++) {
    let u = -1
    let best = Infinity
    for (let i = 0; i < n; i++) {
      if (!visited[i] && dist[i] < best) {
        best = dist[i]
        u = i
      }
    }
    if (u === -1 || u === goal) break
    visited[u] = 1
    for (const e of graph.adj[u]) {
      const nd = best + e.cost
      if (nd < dist[e.to]) {
        dist[e.to] = nd
        prev[e.to] = u
      }
    }
  }
  if (!Number.isFinite(dist[goal])) return []
  const ids: number[] = []
  for (let cur = goal; cur !== -1; cur = prev[cur]) ids.push(cur)
  ids.reverse()
  const flat: number[] = []
  for (const id of ids) flat.push(graph.verts[id].x, graph.verts[id].y)
  return flat
}

/** Extracts ordered wall perimeter chains surrounding all `inner` cells. */
function extractWallPerimeter(cells: RawWardCell[], water: WaterModel): { segments: number[][]; closed: boolean } {
  // Directed boundary edges of inner cells (CCW): keep edges whose reverse does NOT appear on another inner cell.
  const dirEdges = new Map<string, { ax: number; ay: number; bx: number; by: number; aKey: string; bKey: string }>()
  for (const c of cells) {
    if (!c.inner) continue
    const p = c.poly
    const n = p.length / 2
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n
      const ax = p[2 * i]
      const ay = p[2 * i + 1]
      const bx = p[2 * j]
      const by = p[2 * j + 1]
      const aKey = vKey(ax, ay)
      const bKey = vKey(bx, by)
      if (aKey === bKey) continue
      const rev = `${bKey}->${aKey}`
      if (dirEdges.has(rev)) {
        dirEdges.delete(rev)
      } else {
        dirEdges.set(`${aKey}->${bKey}`, { ax, ay, bx, by, aKey, bKey })
      }
    }
  }

  // Drop edges inside open coastal water or crossing right through the river channel (creates clean water-gates).
  const landEdges = [...dirEdges.values()].filter((e) => {
    const mx = (e.ax + e.bx) * 0.5
    const my = (e.ay + e.by) * 0.5
    return !water.isCoastWater(mx, my) && !water.isRiverWater(mx, my, -1)
  })

  // Chain directed edges into continuous polylines.
  const byStart = new Map<string, typeof landEdges>()
  for (const e of landEdges) {
    const list = byStart.get(e.aKey) ?? []
    list.push(e)
    byStart.set(e.aKey, list)
  }
  const inDegree = new Map<string, number>()
  for (const e of landEdges) inDegree.set(e.bKey, (inDegree.get(e.bKey) ?? 0) + 1)

  const used = new Set<string>()
  const chains: number[][] = []

  const traceFrom = (startEdge: (typeof landEdges)[number]) => {
    const pts: number[] = [startEdge.ax, startEdge.ay]
    let cur: (typeof landEdges)[number] | undefined = startEdge
    while (cur) {
      const k = `${cur.aKey}->${cur.bKey}`
      if (used.has(k)) break
      used.add(k)
      pts.push(cur.bx, cur.by)
      const nextList = byStart.get(cur.bKey)
      cur = nextList?.find((e) => !used.has(`${e.aKey}->${e.bKey}`))
    }
    if (pts.length >= 6) chains.push(pts)
  }

  // Start open chains first (vertices with inDegree 0), then closed loops.
  for (const e of landEdges) {
    if ((inDegree.get(e.aKey) ?? 0) === 0 && !used.has(`${e.aKey}->${e.bKey}`)) traceFrom(e)
  }
  for (const e of landEdges) {
    if (!used.has(`${e.aKey}->${e.bKey}`)) traceFrom(e)
  }

  // Keep the longest meaningful wall chains and gently pull vertices slightly smooth.
  const segments = chains.filter((ch) => ch.length >= 6).map((ch) => smoothWallChain(ch))
  const closed =
    segments.length === 1 &&
    Math.hypot(segments[0][0] - segments[0][segments[0].length - 2], segments[0][1] - segments[0][segments[0].length - 1]) < 4
  return { segments, closed }
}

function smoothWallChain(pts: number[]): number[] {
  const n = pts.length / 2
  if (n < 4) return pts
  const isLoop = Math.hypot(pts[0] - pts[2 * (n - 1)], pts[1] - pts[2 * (n - 1) + 1]) < 3
  const out = [...pts]
  const count = isLoop ? n - 1 : n
  for (let i = 0; i < count; i++) {
    if (!isLoop && (i === 0 || i === count - 1)) continue
    const prev = (i - 1 + count) % count
    const next = (i + 1) % count
    out[2 * i] = pts[2 * i] * 0.72 + (pts[2 * prev] + pts[2 * next]) * 0.14
    out[2 * i + 1] = pts[2 * i + 1] * 0.72 + (pts[2 * prev + 1] + pts[2 * next + 1]) * 0.14
  }
  if (isLoop) {
    out[2 * (n - 1)] = out[0]
    out[2 * (n - 1) + 1] = out[1]
  }
  return out
}

function compassDirectionPt(angle: number): string {
  const deg = ((angle * 180) / Math.PI + 360) % 360
  if (deg >= 337.5 || deg < 22.5) return 'Leste'
  if (deg < 67.5) return 'Sudeste'
  if (deg < 112.5) return 'Sul'
  if (deg < 157.5) return 'Sudoeste'
  if (deg < 202.5) return 'Oeste'
  if (deg < 247.5) return 'Noroeste'
  if (deg < 292.5) return 'Norte'
  return 'Nordeste'
}

// ---------------------------------------------------------------------------
// Medieval building footprint subdivision (Watabou recursive block splitting)
// ---------------------------------------------------------------------------

function subdivideWardBuildings(
  wardPoly: number[],
  kind: WardKind,
  density: number,
  water: WaterModel,
  wallSegments: readonly number[][],
  iconics: readonly PlacedIconic[],
  rng: () => number,
): { buildings: CityBuilding[]; trees: [number, number, number][] } {
  const buildings: CityBuilding[] = []
  const trees: [number, number, number][] = []

  if (kind === 'park') {
    const inner = insetConvexPolygon(wardPoly, 6)
    if (inner.length >= 6) {
      const [cx, cy] = polyCentroid(inner)
      const count = 6 + Math.floor(rng() * 8)
      for (let k = 0; k < count; k++) {
        const a = rng() * Math.PI * 2
        const r = Math.sqrt(rng()) * 36
        const tx = cx + Math.cos(a) * r
        const ty = cy + Math.sin(a) * r
        if (pointInPolygon(tx, ty, inner) && !water.isAnyWater(tx, ty, 5)) {
          trees.push([tx, ty, 4.5 + rng() * 4.5])
        }
      }
    }
    return { buildings, trees }
  }

  const streetInset = kind === 'market' || kind === 'craftsmen' ? 4.2 : kind === 'noble' ? 6.5 : 5.2
  const block = insetConvexPolygon(wardPoly, streetInset)
  if (block.length < 6) return { buildings, trees }

  const areaScale = clamp(1 / Math.max(0.5, density), 0.72, 1.8)
  const targetArea =
    (kind === 'noble'
      ? 420
      : kind === 'temple'
        ? 390
        : kind === 'citadel'
          ? 360
          : kind === 'market' || kind === 'craftsmen'
            ? 200
            : kind === 'slums'
              ? 145
              : kind === 'suburb'
                ? 210
                : 230) * areaScale

  const keepProb =
    (kind === 'suburb' ? 0.68 : kind === 'noble' ? 0.78 : kind === 'slums' ? 0.88 : kind === 'citadel' ? 0.72 : 0.92) *
    clamp(density, 0.55, 1.08)

  const alleyGap = kind === 'noble' ? 4.8 : kind === 'slums' ? 2.2 : 3.2
  const queue: { poly: number[]; depth: number }[] = [{ poly: block, depth: 0 }]

  while (queue.length > 0) {
    const item = queue.pop()!
    const area = Math.abs(polyAreaSigned(item.poly))
    if (area < 55) continue
    const { angle, minU, maxU, minV, maxV } = principalAxis(item.poly)
    const spanU = maxU - minU
    const spanV = maxV - minV
    const maxDim = Math.max(spanU, spanV)
    const minDim = Math.min(spanU, spanV)

    // Stop splitting when the lot reaches building footprint scale.
    const shouldSplit =
      item.depth < 7 &&
      (area > targetArea * (0.95 + rng() * 0.55) || maxDim > (kind === 'noble' ? 40 : 28) || maxDim / Math.max(1, minDim) > 2.6)

    if (shouldSplit) {
      const gap = item.depth === 0 && area > targetArea * 3.5 ? alleyGap + 2.2 : alleyGap
      const halves = splitConvexPolygon(item.poly, gap, rng)
      if (halves) {
        queue.push({ poly: halves[0], depth: item.depth + 1 })
        queue.push({ poly: halves[1], depth: item.depth + 1 })
        continue
      }
    }

    // Reject ultra-thin slivers or oversized odd polygons.
    if (minDim < 5.2 || area > targetArea * 3.4) continue

    const [bx, by] = polyCentroid(item.poly)
    // Skip lots that overlap water, wall masonry, or an iconic building's precinct.
    if (water.isAnyWater(bx, by, 7)) continue
    let hitsWall = false
    for (const seg of wallSegments) {
      if (distToPolyline(bx, by, seg) < 9) {
        hitsWall = true
        break
      }
    }
    if (hitsWall) continue
    let hitsIconic = false
    for (const ic of iconics) {
      if (pointInsideOrNearPoly(bx, by, ic.precinctPoly, 6)) {
        hitsIconic = true
        break
      }
    }
    if (hitsIconic) continue

    // Occasionally turn a lot into a green courtyard/garden with trees.
    if (rng() > keepProb) {
      if (kind === 'noble' || kind === 'suburb' || kind === 'residential' || rng() < 0.35) {
        trees.push([bx, by, 3.8 + rng() * 3.5])
      }
      continue
    }

    // Inset slightly so roofs don't fuse into solid blobs; preserve crisp medieval eaves.
    const footprint = insetConvexPolygon(item.poly, kind === 'slums' ? 0.6 : 1.1)
    if (footprint.length < 6 || Math.abs(polyAreaSigned(footprint)) < 38) continue

    // Check vertices and inset centroid against water and iconic precincts so buildings hug the exact plaza shape!
    let vertexBlocked = false
    const [fcx, fcy] = polyCentroid(footprint)
    for (const ic of iconics) {
      if (pointInsideOrNearPoly(fcx, fcy, ic.precinctPoly, 5.5)) {
        vertexBlocked = true
        break
      }
    }
    for (let k = 0; !vertexBlocked && k < footprint.length; k += 2) {
      const fx = footprint[k]
      const fy = footprint[k + 1]
      if (water.isAnyWater(fx, fy, 3)) {
        vertexBlocked = true
        break
      }
      for (const ic of iconics) {
        if (pointInsideOrNearPoly(fx, fy, ic.precinctPoly, 5.5)) {
          vertexBlocked = true
          break
        }
      }
    }
    if (vertexBlocked) continue

    buildings.push({
      polygon: footprint,
      ridgeAngle: spanU >= spanV ? angle : angle + Math.PI / 2,
      shade: rng(),
      importance: kind === 'noble' || kind === 'temple' ? 1 : kind === 'market' ? 0.7 : 0.4,
    })
  }

  return { buildings, trees }
}

// ---------------------------------------------------------------------------
// District naming (PT-BR thematic + cultural names)
// ---------------------------------------------------------------------------

const WARD_PREFIXES: Record<WardKind, readonly string[]> = {
  citadel: ['Cidadela', 'Bairro do Castelo', 'Alto da Guarda'],
  market: ['Praça do Mercado', 'Bairro dos Mercadores', 'Bazar Central'],
  docks: ['Docas', 'Bairro do Porto', 'Cais'],
  temple: ['Bairro dos Templos', 'Alto Sagrado', 'Praça da Fé'],
  noble: ['Bairro Nobre', 'Alto de {w}', 'Alameda de {w}'],
  craftsmen: ['Bairro dos Artesãos', 'Oficinas de {w}', 'Rua das Forjas'],
  residential: ['Vila de {w}', 'Bairro de {w}', 'Páteo de {w}'],
  slums: ['Bairro Baixo', 'Becos de {w}', 'Baixada de {w}'],
  park: ['Jardins de {w}', 'Bosque Real', 'Alameda Verde'],
  suburb: ['Arrabalde de {w}', 'Subúrbio de {w}', 'Campos de {w}'],
  farmland: ['Lavouras de {w}'],
}

// ---------------------------------------------------------------------------
// Main city layout generator + WeakMap cache
// ---------------------------------------------------------------------------

const layoutCache = new WeakMap<CityRecord, CityLayout>()

/** Returns the cached deterministic CityLayout for `city` (recomputing only when the record changes). */
export function getCityLayout(city: CityRecord): CityLayout {
  const cached = layoutCache.get(city)
  if (cached) return cached
  const built = generateCityLayout(city)
  layoutCache.set(city, built)
  return built
}

/** Deterministically generates the complete Watabou-style geometric layout of `city`. */
export function generateCityLayout(city: CityRecord): CityLayout {
  const rng = rngFor(city.seed, 'city-layout-v1')
  const coreR = coreRadiusForSize(city.size)
  const metersPerUnit = cityMetersPerUnit(city.size)

  // 1. Hydrology
  const water = buildWaterModel(city, coreR, rng)

  // 2. Voronoi urban mesh
  const cells = generateVoronoiMesh(city, coreR, water, rng)
  const innerCells = cells.filter((c) => c.inner)

  // 3. Wall perimeter (if city.hasWall)
  const wallGeom = city.hasWall ? extractWallPerimeter(cells, water) : { segments: [], closed: false }
  const wallSegments = wallGeom.segments

  // 4. Road network via Voronoi graph Dijkstra
  const graph = buildVoronoiRoadGraph(cells, water)
  // Find dry hub near center for the Market Square.
  let hubCell = innerCells[0] ?? cells[0]
  let bestHubD = Infinity
  for (const c of innerCells) {
    const d = Math.hypot(c.cx - CX, c.cy - CY)
    if (d < bestHubD && !water.isAnyWater(c.cx, c.cy, 12)) {
      bestHubD = d
      hubCell = c
    }
  }
  const hubVert = graph.nearestVertex(hubCell.cx, hubCell.cy)

  const streets: CityStreet[] = []
  const gates: CityGate[] = []
  const bridges: CityBridge[] = []

  const addBridgeIfCrossing = (pts: number[], width: number) => {
    if (!water.riverCenterline) return
    for (let i = 0; i + 3 < pts.length; i += 2) {
      const ax = pts[i]
      const ay = pts[i + 1]
      const bx = pts[i + 2]
      const by = pts[i + 3]
      for (let j = 0; j + 3 < water.riverCenterline.length; j += 2) {
        const hit = segmentIntersect(
          ax,
          ay,
          bx,
          by,
          water.riverCenterline[j],
          water.riverCenterline[j + 1],
          water.riverCenterline[j + 2],
          water.riverCenterline[j + 3],
        )
        if (!hit) continue
        if (bridges.some((b) => Math.hypot(b.x - hit[0], b.y - hit[1]) < 42)) continue
        const rdx = water.riverCenterline[j + 2] - water.riverCenterline[j]
        const rdy = water.riverCenterline[j + 3] - water.riverCenterline[j + 1]
        const riverDir = Math.atan2(rdy, rdx)
        bridges.push({
          x: hit[0],
          y: hit[1],
          angle: riverDir + Math.PI / 2,
          length: water.riverHalfWidth * 2.55,
          width: Math.max(10, width * 1.35),
        })
      }
    }
  }

  // Trace arterial roads from map edge along each roadAngle into the city hub.
  const gateNamesUsed = new Set<string>()
  for (const ra of city.roadAngles) {
    const edgeX = clamp(CX + Math.cos(ra) * 520, 12, CITY_WIDTH - 12)
    const edgeY = clamp(CY + Math.sin(ra) * 520, 12, CITY_HEIGHT - 12)
    if (water.isCoastWater(edgeX, edgeY)) continue
    const startV = graph.nearestVertex(edgeX, edgeY)
    const path = dijkstraPath(graph, startV, hubVert)
    if (path.length < 4) continue
    // Extend from outer boundary edge to first vertex cleanly.
    const full = [edgeX, edgeY, ...path]
    streets.push({ points: full, width: 7.5, kind: 'arterial' })
    addBridgeIfCrossing(full, 7.5)

    // Detect gate crossing with wall segments.
    if (city.hasWall) {
      let bestGate: { x: number; y: number; angle: number } | null = null
      for (let i = 0; i + 3 < full.length && !bestGate; i += 2) {
        for (const seg of wallSegments) {
          for (let j = 0; j + 3 < seg.length; j += 2) {
            const hit = segmentIntersect(full[i], full[i + 1], full[i + 2], full[i + 3], seg[j], seg[j + 1], seg[j + 2], seg[j + 3])
            if (hit) {
              const wdx = seg[j + 2] - seg[j]
              const wdy = seg[j + 3] - seg[j + 1]
              bestGate = { x: hit[0], y: hit[1], angle: Math.atan2(wdy, wdx) }
              break
            }
          }
          if (bestGate) break
        }
      }
      if (bestGate && !gates.some((g) => Math.hypot(g.x - bestGate!.x, g.y - bestGate!.y) < 36)) {
        const dirName = compassDirectionPt(Math.atan2(bestGate.y - CY, bestGate.x - CX))
        let gName = `Portão ${dirName}`
        if (gateNamesUsed.has(gName)) gName = `Portão do ${dirName} II`
        gateNamesUsed.add(gName)
        gates.push({ ...bestGate, name: gName })
      }
    }
  }

  // Secondary streets: shared edges between inner cells.
  const drawnEdges = new Set<string>()
  for (const c of cells) {
    if (!c.inner && !c.suburb) continue
    const p = c.poly
    const n = p.length / 2
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n
      const ax = p[2 * i]
      const ay = p[2 * i + 1]
      const bx = p[2 * j]
      const by = p[2 * j + 1]
      const ka = vKey(ax, ay)
      const kb = vKey(bx, by)
      const ek = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`
      if (drawnEdges.has(ek)) continue
      drawnEdges.add(ek)
      const mx = (ax + bx) * 0.5
      const my = (ay + by) * 0.5
      if (water.isAnyWater(mx, my, 1)) continue
      const isRing = c.inner && wallSegments.some((seg) => distToPolyline(mx, my, seg) < 6)
      streets.push({
        points: [ax, ay, bx, by],
        width: isRing ? 5.2 : c.inner ? 4.4 : 3.4,
        kind: isRing ? 'ring' : 'street',
      })
    }
  }

  // 5. Defensive towers along wall vertices (avoiding gates).
  let wall: CityWall | undefined
  if (city.hasWall && wallSegments.length > 0) {
    const towers: { x: number; y: number; r: number }[] = []
    for (const seg of wallSegments) {
      for (let i = 0; i < seg.length; i += 2) {
        const x = seg[i]
        const y = seg[i + 1]
        if (gates.some((g) => Math.hypot(g.x - x, g.y - y) < 22)) continue
        if (towers.some((t) => Math.hypot(t.x - x, t.y - y) < 36)) continue
        towers.push({ x, y, r: city.size === 'capital' || city.size === 'fort' ? 6.8 : 5.6 })
      }
    }
    wall = { segments: wallSegments, closed: wallGeom.closed, towers, gates }
  }

  // 6. Classify urban wards
  const wardKinds = new Map<number, WardKind>()
  // Citadel cell: pick inner cell near wall edge away from coast (or center for fort).
  let citadelCellIdx = -1
  if (city.hasCitadel && innerCells.length > 0) {
    let bestScore = -Infinity
    for (const c of innerCells) {
      if (c.index === hubCell.index && city.size !== 'fort') continue
      const dCenter = Math.hypot(c.cx - CX, c.cy - CY)
      const awayCoast = city.hasCoast ? -Math.cos(Math.atan2(c.cy - CY, c.cx - CX) - city.coastAngle) : 0
      const score = city.size === 'fort' ? -dCenter : dCenter * 0.8 + awayCoast * 90 + (c.area > 5500 ? 35 : 0)
      if (score > bestScore) {
        bestScore = score
        citadelCellIdx = c.index
      }
    }
  }

  for (const c of cells) {
    if (c.water) continue
    if (!c.inner) {
      wardKinds.set(c.index, c.suburb ? 'suburb' : 'farmland')
      continue
    }
    if (c.index === citadelCellIdx) {
      wardKinds.set(c.index, 'citadel')
      continue
    }
    if (c.index === hubCell.index) {
      wardKinds.set(c.index, 'market')
      continue
    }
    const dist = Math.hypot(c.cx - CX, c.cy - CY)
    const nearCoast =
      city.hasCoast &&
      Math.cos(Math.atan2(c.cy - CY, c.cx - CX) - city.coastAngle) * dist > coreR * 0.22
    if (nearCoast) {
      wardKinds.set(c.index, 'docks')
      continue
    }
    const nearWall = wallSegments.some((seg) => distToPolyline(c.cx, c.cy, seg) < 42)
    const r = rng()
    if (dist < coreR * 0.56) {
      wardKinds.set(c.index, r < 0.25 ? 'temple' : r < 0.55 ? 'noble' : 'craftsmen')
    } else if (nearWall) {
      wardKinds.set(c.index, r < 0.14 ? 'park' : r < 0.52 ? 'slums' : 'residential')
    } else {
      wardKinds.set(c.index, r < 0.12 ? 'park' : r < 0.45 ? 'craftsmen' : 'residential')
    }
  }

  // 7. Place Iconic Buildings on dedicated precincts (auto-matched by kind or explicit user coords!)
  const placedIconics: PlacedIconic[] = []
  const plazas: { polygon: number[]; center: [number, number] }[] = []

  // Central Market Plaza
  const hubInset = insetConvexPolygon(hubCell.poly, 14)
  if (hubInset.length >= 6) {
    plazas.push({ polygon: hubInset, center: [hubCell.cx, hubCell.cy] })
  }

  for (const ic of city.iconics) {
    const rad = iconicRadius(ic.kind, city.size)
    const precinctR = rad * 1.48
    let x = ic.x
    let y = ic.y
    let angle = ic.rotation !== undefined ? (ic.rotation * Math.PI) / 180 : 0
    let mole: PlacedIconic['mole']

    if (x === undefined || y === undefined) {
      if (ic.kind === 'lighthouse' && city.hasCoast) {
        // Place lighthouse on a stone breakwater mole jutting into the harbor!
        const ca = city.coastAngle
        const ux = Math.cos(ca)
        const uy = Math.sin(ca)
        const s = (rng() < 0.5 ? 1 : -1) * coreR * (0.45 + rng() * 0.22)
        const [sx, sy] = water.coastShorePoint(s)
        const moleLen = 58 + rng() * 24
        x = clamp(sx + ux * moleLen, 45, CITY_WIDTH - 45)
        y = clamp(sy + uy * moleLen, 45, CITY_HEIGHT - 45)
        angle = ca
        mole = { x0: sx - ux * 10, y0: sy - uy * 10, x1: x, y1: y, width: 12 }
      } else {
        // Score candidate inner dry wards for this iconic kind (ensuring the entire precinct stays off water).
        const preferred = preferredWardsForIconic(ic.kind)
        let bestCell: RawWardCell | null = null
        let bestScore = -Infinity
        for (const c of innerCells) {
          if (c.water) continue
          if (water.isAnyWater(c.cx, c.cy, precinctR * 0.95)) continue
          const overlap = placedIconics.some((o) => Math.hypot(o.x - c.cx, o.y - c.cy) < o.precinctR + precinctR * 0.95)
          if (overlap) continue
          const wk = wardKinds.get(c.index) ?? 'residential'
          const prefIdx = preferred.indexOf(wk)
          let score = prefIdx >= 0 ? 200 - prefIdx * 35 : 40
          score += Math.min(80, c.area / 120)
          const dCenter = Math.hypot(c.cx - CX, c.cy - CY)
          if (ic.kind === 'grand_market' || ic.kind === 'monument' || ic.kind === 'cathedral') {
            score -= dCenter * 0.4
          } else if (ic.kind === 'arena' || ic.kind === 'citadel') {
            score += dCenter * 0.25
          }
          if (score > bestScore) {
            bestScore = score
            bestCell = c
          }
        }
        if (bestCell) {
          x = bestCell.cx
          y = bestCell.cy
          angle = ic.rotation !== undefined ? (ic.rotation * Math.PI) / 180 : Math.atan2(CY - y, CX - x)
        } else {
          // Fallback: find a clear dry spot spiraling out from center.
          x = CX
          y = CY
          for (let k = 0; k < 48; k++) {
            const a = k * 0.72
            const r = 45 + k * 6
            const cx = clamp(CX + Math.cos(a) * r, 70, CITY_WIDTH - 70)
            const cy = clamp(CY + Math.sin(a) * r, 70, CITY_HEIGHT - 70)
            if (
              !water.isAnyWater(cx, cy, rad) &&
              !placedIconics.some((o) => Math.hypot(o.x - cx, o.y - cy) < o.precinctR + precinctR)
            ) {
              x = cx
              y = cy
              break
            }
          }
        }
      }
    }

    const shape = buildIconicPrecinctPolygon(ic.kind, x, y, angle, rad, 1)
    placedIconics.push({
      iconic: ic,
      x,
      y,
      angle,
      radius: rad,
      precinctR: shape.maxR,
      precinctPoly: shape.poly,
      frontExtent: shape.frontExtent,
      ...(mole ? { mole } : {}),
    })
  }

  // 7b. Adapt street network around every land-based Iconic Building using its TRUE architectural polygon:
  // Clip streets cleanly outside each precinct polygon and trace a matching perimeter avenue around the plaza!
  const landIconics = placedIconics.filter((ic) => !ic.mole)

  const adaptedStreets: CityStreet[] = []
  for (const st of streets) {
    let pieces: number[][] = [st.points]
    for (const ic of landIconics) {
      const nextPieces: number[][] = []
      for (const piece of pieces) {
        nextPieces.push(...clipPolylineOutsideConvexPolygon(piece, ic.precinctPoly))
      }
      pieces = nextPieces
      if (!pieces.length) break
    }
    for (const piece of pieces) {
      if (piece.length >= 4) adaptedStreets.push({ ...st, points: piece })
    }
  }

  // Add shape-matched perimeter avenue around each non-offshore iconic precinct + connector spur.
  for (const ic of landIconics) {
    const poly = ic.precinctPoly
    const n = poly.length / 2
    let segPts: number[] = []
    for (let k = 0; k <= n; k++) {
      const idx = k % n
      const px = poly[2 * idx]
      const py = poly[2 * idx + 1]
      const blocked =
        water.isAnyWater(px, py, 2) ||
        landIconics.some((other) => other !== ic && pointInPolygon(px, py, other.precinctPoly))
      if (blocked) {
        if (segPts.length >= 4) adaptedStreets.push({ points: segPts, width: 5.2, kind: 'ring' })
        segPts = []
      } else {
        segPts.push(px, py)
      }
    }
    if (segPts.length >= 4) adaptedStreets.push({ points: segPts, width: 5.2, kind: 'ring' })

    // Connect nearest polygon vertex to closest outside road vertex so the square connects seamlessly.
    let bestEdgePt: [number, number] | null = null
    let bestRoadV: { x: number; y: number } | null = null
    let bestD = Infinity
    for (const v of graph.verts) {
      if (pointInsideOrNearPoly(v.x, v.y, poly, 5) || water.isAnyWater(v.x, v.y, 2)) continue
      for (let i = 0; i < n; i++) {
        const vx = poly[2 * i]
        const vy = poly[2 * i + 1]
        const d = Math.hypot(v.x - vx, v.y - vy)
        if (d < bestD && d < 95) {
          bestD = d
          bestEdgePt = [vx, vy]
          bestRoadV = v
        }
      }
    }
    if (bestEdgePt && bestRoadV && !water.isAnyWater((bestEdgePt[0] + bestRoadV.x) * 0.5, (bestEdgePt[1] + bestRoadV.y) * 0.5, 2)) {
      adaptedStreets.push({ points: [bestEdgePt[0], bestEdgePt[1], bestRoadV.x, bestRoadV.y], width: 5.5, kind: 'spur' })
    }
  }
  streets.length = 0
  streets.push(...adaptedStreets)

  // 8. Build wards, subdivide buildings, and generate countryside farmland + outer trees
  const namer = makeNamer(rng, [city.name], city.culture)
  const usedDistrictNames = new Set<string>()
  const wards: CityWard[] = []
  const farms: CityFarmField[] = []
  const outsideTrees: [number, number, number][] = []

  for (const c of cells) {
    if (c.water) continue
    const wk = wardKinds.get(c.index) ?? 'farmland'
    if (wk === 'farmland') {
      // Subdivide countryside cells into medieval patchwork farm fields & woods.
      const inset = insetConvexPolygon(c.poly, 3)
      if (inset.length >= 6 && Math.abs(polyAreaSigned(inset)) > 400) {
        const isWoods = rng() < 0.32
        if (isWoods) {
          const count = 5 + Math.floor(rng() * 10)
          const { minU, maxU } = principalAxis(inset)
          const spread = Math.min(70, (maxU - minU) * 0.35)
          for (let k = 0; k < count; k++) {
            const a = rng() * Math.PI * 2
            const r = Math.sqrt(rng()) * spread
            const tx = c.cx + Math.cos(a) * r
            const ty = c.cy + Math.sin(a) * r
            if (pointInPolygon(tx, ty, inset) && !water.isAnyWater(tx, ty, 6)) {
              outsideTrees.push([tx, ty, 5 + rng() * 5])
            }
          }
        } else {
          // Split into 2-4 farmland plots with distinct plow furrow orientations.
          const plotQueue = [inset]
          const plots: number[][] = []
          while (plotQueue.length) {
            const pl = plotQueue.pop()!
            const a = Math.abs(polyAreaSigned(pl))
            if (a > 7500 && plots.length < 4) {
              const split = splitConvexPolygon(pl, 3.5, rng)
              if (split) {
                plotQueue.push(split[0], split[1])
                continue
              }
            }
            plots.push(pl)
          }
          for (const pl of plots) {
            const [pcx, pcy] = polyCentroid(pl)
            if (water.isAnyWater(pcx, pcy, 8)) continue
            const { angle } = principalAxis(pl)
            farms.push({ polygon: pl, furrowAngle: angle, shade: rng() })
            // Hedgerow tree along field edge occasionally.
            if (rng() < 0.55) {
              const tx = pl[0] * 0.7 + pcx * 0.3
              const ty = pl[1] * 0.7 + pcy * 0.3
              if (!water.isAnyWater(tx, ty, 6)) outsideTrees.push([tx, ty, 4 + rng() * 3.5])
            }
          }
        }
      }
      continue
    }

    const wardId = `ward-${c.index}`
    const defaultName = makeDistrictName(wk, namer, city.culture, usedDistrictNames, rng)
    const name = city.districtNames[wardId]?.trim() || defaultName
    const { buildings, trees } = subdivideWardBuildings(c.poly, wk, city.density, water, wallSegments, placedIconics, rng)
    wards.push({
      id: wardId,
      kind: wk,
      name,
      polygon: c.poly,
      center: [c.cx, c.cy],
      area: c.area,
      insideWall: c.inner,
      buildings,
      trees,
    })
  }

  return {
    width: CITY_WIDTH,
    height: CITY_HEIGHT,
    metersPerUnit,
    coreRadius: coreR,
    ...(water.coastPoly ? { coastPoly: water.coastPoly, coastShoreline: water.coastShoreline } : {}),
    ...(water.riverPoly ? { riverPoly: water.riverPoly, riverCenterline: water.riverCenterline } : {}),
    riverHalfWidth: water.riverHalfWidth,
    piers: water.piers,
    ships: water.ships,
    ...(wall ? { wall } : {}),
    wards,
    streets,
    bridges,
    plazas,
    iconics: placedIconics,
    farms,
    outsideTrees,
  }
}

function preferredWardsForIconic(kind: IconicKind): WardKind[] {
  switch (kind) {
    case 'citadel':
      return ['citadel', 'noble', 'residential']
    case 'grand_market':
      return ['market', 'craftsmen', 'docks']
    case 'cathedral':
      return ['temple', 'noble', 'market']
    case 'academy':
      return ['noble', 'temple', 'residential']
    case 'library':
      return ['noble', 'temple', 'market']
    case 'arena':
      return ['slums', 'craftsmen', 'residential', 'suburb']
    case 'sacred_tree':
      return ['park', 'temple', 'suburb']
    case 'monument':
      return ['market', 'noble', 'park']
    case 'lighthouse':
      return ['docks', 'suburb', 'residential']
  }
}

function makeDistrictName(
  kind: WardKind,
  namer: ReturnType<typeof makeNamer>,
  culture: CityRecord['culture'],
  used: Set<string>,
  rng: () => number,
): string {
  const templates = WARD_PREFIXES[kind]
  for (let i = 0; i < 8; i++) {
    const tpl = templates[Math.floor(rng() * templates.length)]
    const name = tpl.includes('{w}') ? tpl.replace('{w}', namer('city', culture)) : tpl
    if (!used.has(name.toLowerCase())) {
      used.add(name.toLowerCase())
      return name
    }
  }
  const fallback = `${WARD_KIND_NAMES[kind]} de ${namer('city', culture)}`
  used.add(fallback.toLowerCase())
  return fallback
}

/** Extracts coast, river, road angles, biome, culture and size for a marker on `world`. */
export function extractCityContext(world: World, marker: Marker): CityGeoContext {
  const mesh = getMesh(world)
  const cell = mesh.delaunay.find(marker.x, marker.y)
  const rawBiome = world.biome[cell]
  const biome: LandBiome = isPaintable(rawBiome) ? rawBiome : Biome.Grassland
  const culture: NameCulture = stateAt(world, marker.x, marker.y)?.culture ?? 'classic'
  const size = citySizeForMarkerKind(marker.kind)

  const spacing = Math.sqrt((world.width * world.height) / Math.max(1, mesh.n))
  const coastRadius = spacing * 2.6

  let waterDx = 0
  let waterDy = 0
  let waterHits = 0
  const visited = new Set<number>([cell])
  let frontier = [cell]
  for (let hop = 0; hop < 3; hop++) {
    const next: number[] = []
    for (const u of frontier) {
      for (let e = mesh.nOff[u]; e < mesh.nOff[u + 1]; e++) {
        const v = mesh.nIdx[e]
        if (visited.has(v)) continue
        visited.add(v)
        const vx = world.points[2 * v]
        const vy = world.points[2 * v + 1]
        const dx = vx - marker.x
        const dy = vy - marker.y
        const dist = Math.hypot(dx, dy)
        if (dist > coastRadius) continue
        if (isWaterBiome(world.biome[v])) {
          const w = 1 / Math.max(1, dist)
          waterDx += (dx / Math.max(1e-6, dist)) * w
          waterDy += (dy / Math.max(1e-6, dist)) * w
          waterHits++
        } else if (hop < 2) {
          next.push(v)
        }
      }
    }
    frontier = next
  }
  if (!isLand(world, cell)) waterHits++
  const hasCoast = marker.kind === 'port' || waterHits > 0
  const rng = rngFor(world.seed, `city-ctx:${marker.id}`)
  const coastAngle =
    waterHits > 0 && (Math.abs(waterDx) > 1e-4 || Math.abs(waterDy) > 1e-4)
      ? normalizeAngle(Math.atan2(waterDy, waterDx))
      : normalizeAngle(Math.PI * 0.45 + (rng() - 0.5) * 0.9)

  const riverSearchR = spacing * 1.9
  let bestRiverDist = riverSearchR
  let bestRiverAngle = 0
  let bestRiverWidth: CityRiverWidth = 'medium'
  let hasRiver = false
  const maxFlow = riverMaxFlow(world.rivers)

  for (const r of world.rivers) {
    const pts = riverPolyline(world, r, mesh)
    for (let i = 0; i + 3 < pts.length; i += 2) {
      const ax = pts[i]
      const ay = pts[i + 1]
      const bx = pts[i + 2]
      const by = pts[i + 3]
      const abx = bx - ax
      const aby = by - ay
      const lenSq = abx * abx + aby * aby
      if (lenSq < 1e-6) continue
      const t = clamp(((marker.x - ax) * abx + (marker.y - ay) * aby) / lenSq, 0, 1)
      const px = ax + t * abx
      const py = ay + t * aby
      const d = Math.hypot(marker.x - px, marker.y - py)
      if (d < bestRiverDist) {
        bestRiverDist = d
        bestRiverAngle = normalizeAngle(Math.atan2(aby, abx))
        bestRiverWidth = riverWidthClass(r, maxFlow)
        hasRiver = true
      }
    }
  }
  const riverAngle = hasRiver
    ? hasCoast && angleDiff(bestRiverAngle, coastAngle) > Math.PI * 0.65
      ? normalizeAngle(bestRiverAngle + Math.PI)
      : bestRiverAngle
    : normalizeAngle(coastAngle + (rng() - 0.5) * 0.6)

  const roadSearchR = spacing * 1.8
  const rawAngles: number[] = []
  for (const route of world.routes) {
    if (route.kind === 'sea') continue
    const pts = route.points
    for (let i = 0; i < pts.length; i += 2) {
      const d = Math.hypot(pts[i] - marker.x, pts[i + 1] - marker.y)
      if (d <= roadSearchR) {
        if (i >= 2) {
          const prevIdx = Math.max(0, i - 4)
          const dx = pts[prevIdx] - marker.x
          const dy = pts[prevIdx + 1] - marker.y
          if (Math.hypot(dx, dy) > 1e-3) rawAngles.push(normalizeAngle(Math.atan2(dy, dx)))
        }
        if (i + 2 < pts.length) {
          const nextIdx = Math.min(pts.length - 2, i + 4)
          const dx = pts[nextIdx] - marker.x
          const dy = pts[nextIdx + 1] - marker.y
          if (Math.hypot(dx, dy) > 1e-3) rawAngles.push(normalizeAngle(Math.atan2(dy, dx)))
        }
      }
    }
  }

  const roadAngles: number[] = []
  for (const a of rawAngles) {
    if (hasCoast && angleDiff(a, coastAngle) < 0.72) continue
    if (roadAngles.some((e) => angleDiff(e, a) < 0.5)) continue
    roadAngles.push(a)
    if (roadAngles.length >= CITY_LIMITS.roadAngles) break
  }

  const minRoads = size === 'capital' ? 4 : size === 'city' ? 3 : 2
  const baseDir = hasCoast ? normalizeAngle(coastAngle + Math.PI) : normalizeAngle(rng() * Math.PI * 2 - Math.PI)
  const fanOffsets = [0, 1.15, -1.15, 2.05, -2.05]
  for (const off of fanOffsets) {
    if (roadAngles.length >= minRoads) break
    const cand = normalizeAngle(baseDir + off + (rng() - 0.5) * 0.25)
    if (hasCoast && angleDiff(cand, coastAngle) < 0.85) continue
    if (roadAngles.some((e) => angleDiff(e, cand) < 0.55)) continue
    roadAngles.push(cand)
  }

  const hasWall = size === 'capital' || size === 'city' || size === 'fort' || (size === 'town' && rng() < 0.65)
  const hasCitadel = size === 'capital' || size === 'fort' || (size === 'city' && rng() < 0.7)

  return {
    size,
    culture,
    biome,
    hasWall,
    hasCitadel,
    hasCoast,
    coastAngle,
    hasRiver,
    riverAngle,
    riverWidth: bestRiverWidth,
    roadAngles,
  }
}

/** Creates a complete CityRecord for `marker` on `world`, inheriting geography & populating default RPG POIs. */
export function createCityForMarker(world: World, marker: Marker, opts: CreateCityOptions = {}): CityRecord {
  const ctx = extractCityContext(world, marker)
  const base = buildCityRecordFromContext(marker.id, marker.name, marker.kind, world.seed, ctx, opts)
  return populateDefaultCityPois(base)
}

/** Populates sensible initial RPG POIs (taverns, guilds, blacksmith, dock, gates, etc.) on a fresh city. */
export function populateDefaultCityPois(city: CityRecord): CityRecord {
  const layout = getCityLayout(city)
  const rng = rngFor(city.seed, 'city-auto-pois')
  let next = city

  const placed: [number, number][] = []
  const tooClose = (x: number, y: number, minD = 58) => {
    if (placed.some(([px, py]) => Math.hypot(px - x, py - y) < minD)) return true
    for (const ic of layout.iconics) {
      if (Math.hypot(ic.x - x, ic.y - y) < ic.precinctR + 28) return true
      // Also avoid sitting on the iconic building's label directly below it.
      if (Math.hypot(ic.x - x, ic.y + ic.radius + 16 - y) < 34) return true
    }
    return false
  }

  const tryAdd = (kind: CityPoiKind, x: number, y: number, name?: string) => {
    if (tooClose(x, y, 56)) return
    const res = addCityPoi(next, kind, x, y, { ...(name ? { name } : {}), auto: true })
    if (res) {
      next = res[0]
      placed.push([x, y])
    }
  }

  // 1. Pick 1-2 gates if walled.
  if (layout.wall?.gates.length) {
    const mainGate = layout.wall.gates[0]
    tryAdd('gate', mainGate.x, mainGate.y, mainGate.name)
  }

  // 2. Waterfront dock if coastal.
  if (layout.piers.length) {
    const p = layout.piers[Math.floor(layout.piers.length / 2)]
    tryAdd('dock', (p.x0 + p.x1) * 0.5, (p.y0 + p.y1) * 0.5)
  }

  // 3. Ward-matched RPG POIs.
  const desiredByWard: Partial<Record<WardKind, CityPoiKind>> = {
    market: 'tavern',
    craftsmen: 'blacksmith',
    noble: 'noble',
    temple: 'temple',
    slums: 'tavern',
    citadel: 'barracks',
    docks: 'guild',
    residential: 'square',
  }

  const maxPois = city.size === 'capital' ? 8 : city.size === 'city' ? 6 : city.size === 'town' ? 5 : 3
  const innerWards = layout.wards.filter((w) => w.insideWall)
  for (const w of innerWards) {
    if (next.pois.length >= maxPois) break
    const kind = desiredByWard[w.kind]
    if (!kind) continue
    const jitterX = w.center[0] + (rng() - 0.5) * 26
    const jitterY = w.center[1] + (rng() - 0.5) * 26
    tryAdd(kind, jitterX, jitterY)
  }

  // Always ensure at least one Tavern in every settlement (respecting iconic clearance!).
  if (!next.pois.some((p) => p.kind === 'tavern')) {
    for (const w of innerWards) {
      const tx = w.center[0] + 14
      const ty = w.center[1] - 10
      if (!tooClose(tx, ty, 38)) {
        const res = addCityPoi(next, 'tavern', tx, ty, { auto: true })
        if (res) next = res[0]
        break
      }
    }
  }

  return next
}

/**
 * Clips a flat polyline [x0,y0,...] to the exterior of a CCW convex polygon (Cyrus-Beck),
 * keeping only the segments outside the polygon and splitting cleanly at boundary intersections.
 */
function clipPolylineOutsideConvexPolygon(pts: readonly number[], poly: readonly number[]): number[][] {
  const nPts = pts.length / 2
  const nPoly = poly.length / 2
  if (nPts < 2 || nPoly < 3) return nPts >= 2 ? [[...pts]] : []
  const out: number[][] = []
  let curr: number[] = []

  const flush = () => {
    if (curr.length >= 4) out.push(curr)
    curr = []
  }

  const pushPt = (x: number, y: number) => {
    const len = curr.length
    if (len >= 2 && Math.hypot(curr[len - 2] - x, curr[len - 1] - y) < 0.25) return
    curr.push(x, y)
  }

  for (let i = 0; i < nPts - 1; i++) {
    const ax = pts[2 * i]
    const ay = pts[2 * i + 1]
    const bx = pts[2 * (i + 1)]
    const by = pts[2 * (i + 1) + 1]
    const dx = bx - ax
    const dy = by - ay

    // Cyrus-Beck interval [tEnter, tExit] where segment AB is INSIDE the CCW convex polygon.
    let tEnter = 0
    let tExit = 1
    let disjoint = false
    for (let e = 0; e < nPoly; e++) {
      const f = (e + 1) % nPoly
      const ex = poly[2 * f] - poly[2 * e]
      const ey = poly[2 * f + 1] - poly[2 * e + 1]
      // Inward normal for CCW polygon: (-ey, ex)
      const nx = -ey
      const ny = ex
      const num = (ax - poly[2 * e]) * nx + (ay - poly[2 * e + 1]) * ny
      const den = dx * nx + dy * ny
      if (Math.abs(den) < 1e-9) {
        if (num < 0) {
          disjoint = true
          break
        }
      } else {
        const t = -num / den
        if (den > 0) {
          if (t > tEnter) tEnter = t
        } else {
          if (t < tExit) tExit = t
        }
        if (tEnter > tExit) {
          disjoint = true
          break
        }
      }
    }

    if (disjoint || tEnter >= tExit - 1e-6) {
      // Completely outside polygon.
      pushPt(ax, ay)
      pushPt(bx, by)
      continue
    }

    // Keep [0 .. tEnter] if outside before entering.
    if (tEnter > 1e-4) {
      pushPt(ax, ay)
      pushPt(ax + tEnter * dx, ay + tEnter * dy)
      flush()
    } else {
      flush()
    }

    // Keep [tExit .. 1] if outside after exiting.
    if (tExit < 1 - 1e-4) {
      pushPt(ax + tExit * dx, ay + tExit * dy)
      pushPt(bx, by)
    }
  }
  flush()
  return out
}

/**
 * Nudges any auto-generated POIs that became overlapped after adding or moving an Iconic Building
 * radially outside its precinct (never touches hand-placed/edited POIs).
 */
export function relocateOverlappingAutoPois(city: CityRecord): CityRecord {
  if (!city.pois.some((p) => p.auto) || !city.iconics.length) return city
  const layout = getCityLayout(city)
  const isInWater = (x: number, y: number): boolean => {
    if (layout.coastPoly && pointInPolygon(x, y, layout.coastPoly)) return true
    if (layout.riverCenterline && distToPolyline(x, y, layout.riverCenterline) <= layout.riverHalfWidth + 6) return true
    return false
  }
  const overlapsAnyIconic = (x: number, y: number, skip?: PlacedIconic): boolean =>
    layout.iconics.some((ic) => ic !== skip && (pointInsideOrNearPoly(x, y, ic.precinctPoly, 20) || Math.hypot(x - ic.x, y - ic.y) < ic.precinctR + 14))

  let changed = false
  const nextPois = city.pois.map((poi) => {
    if (!poi.auto) return poi
    let x = poi.x
    let y = poi.y
    let moved = false
    for (let pass = 0; pass < 6; pass++) {
      let pushed = false
      for (const ic of layout.iconics) {
        const minR = ic.precinctR + 24
        const dx = x - ic.x
        const dy = y - ic.y
        const d = Math.hypot(dx, dy)
        if (d < minR || pointInsideOrNearPoly(x, y, ic.precinctPoly, 20)) {
          const baseAng = d > 1e-3 ? Math.atan2(dy, dx) : (poi.id * 1.618) % (Math.PI * 2)
          const targetR = minR + 6
          let chosenX = clamp(ic.x + Math.cos(baseAng) * targetR, 36, CITY_WIDTH - 36)
          let chosenY = clamp(ic.y + Math.sin(baseAng) * targetR, 36, CITY_HEIGHT - 36)
          // Search angles around the iconic so relocated POIs never land in coastal/river water or another iconic!
          for (let step = 0; step < 12; step++) {
            const offset = step === 0 ? 0 : (step % 2 === 1 ? 1 : -1) * Math.ceil(step / 2) * (Math.PI / 6)
            const a = baseAng + offset
            const cx = clamp(ic.x + Math.cos(a) * targetR, 36, CITY_WIDTH - 36)
            const cy = clamp(ic.y + Math.sin(a) * targetR, 36, CITY_HEIGHT - 36)
            if (!isInWater(cx, cy) && !overlapsAnyIconic(cx, cy, ic)) {
              chosenX = cx
              chosenY = cy
              break
            }
            if (step === 0 && !isInWater(cx, cy)) {
              chosenX = cx
              chosenY = cy
            }
          }
          x = chosenX
          y = chosenY
          pushed = true
          moved = true
        }
      }
      if (!pushed) break
    }
    if (!moved) return poi
    changed = true
    return { ...poi, x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100 }
  })
  return changed ? { ...city, pois: nextPois } : city
}

/** Hit-tests city coordinates `(x, y)`: POIs first, then Iconic Buildings, then Districts. */
export function hitTestCity(city: CityRecord, layout: CityLayout, x: number, y: number, slop = 6): CitySel | null {
  for (let i = city.pois.length - 1; i >= 0; i--) {
    const p = city.pois[i]
    if (Math.hypot(p.x - x, p.y - y) <= 13 + slop) return { type: 'poi', id: p.id }
  }
  for (let i = layout.iconics.length - 1; i >= 0; i--) {
    const ic = layout.iconics[i]
    if (Math.hypot(ic.x - x, ic.y - y) <= ic.radius + slop) return { type: 'iconic', id: ic.iconic.id }
  }
  for (const w of layout.wards) {
    if (pointInPolygon(x, y, w.polygon)) return { type: 'ward', id: w.id }
  }
  return null
}
