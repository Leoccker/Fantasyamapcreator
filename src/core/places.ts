// Procedural generation of all built-in marker kinds (excluding capitals owned by kingdoms.ts and generic 'poi').
// Pure, deterministic, zero DOM: builds a single O(N) geographic index and places markers in 6 dependency passes.
import { Biome, isWaterBiome, relAltitude } from './biomes'
import { markerCategory, PLACE_CATEGORIES, type IconGroupId, type MarkerKind, type PlaceCategory } from './icons'
import { clamp } from './math'
import { getMesh, type Mesh } from './mesh'
import { cultureForGeography, makePlaceNamer, type NameCulture } from './names'
import { rngFor } from './rng'
import { inBox, overlayBoxes } from './settings'
import { shapeCells } from './shape'
import { POINT_DECIMALS, round, TEXT_LIMITS, type Marker, type PlaceDensity, type World } from './world'

export interface GeneratePlacesOptions {
  /** Density preset; defaults to world.params.placesDensity ?? 'normal'. 'none' removes matching auto places. */
  density?: PlaceDensity
  /** Categories to regenerate; omitted = all 4 PLACE_CATEGORIES. */
  categories?: readonly PlaceCategory[]
  /** Variation index: 0 is the seed default used by generate(); UI/MCP regeneration increments it. */
  variant?: number
  /** Quando true, preserva todos os marcadores existentes (inclusive `auto`) e os inclui no grid espacial e nomes usados. */
  preserveExisting?: boolean
  /** Quando informado, gera apenas os tipos de marcador listados. */
  kinds?: readonly MarkerKind[]
}

type GeneratedKind = Exclude<MarkerKind, 'capital' | 'poi'>
type PoolName = 'land' | 'coast' | 'shallowWater' | 'river' | 'border' | 'high' | 'woodland' | 'fantasy' | 'wild'

interface DensitySpec {
  mult: number
  gap: number
}

const DENSITY_SPECS: Record<Exclude<PlaceDensity, 'none'>, DensitySpec> = {
  low: { mult: 0.48, gap: 76 },
  normal: { mult: 1.0, gap: 56 },
  high: { mult: 1.7, gap: 42 },
}

const HUB_KINDS = new Set<MarkerKind>(['capital', 'city', 'town', 'port'])
const SETTLEMENT_REF_KINDS = new Set<MarkerKind>(['capital', 'city', 'town', 'village', 'port'])
const WOODLAND_BIOMES = new Set<number>([Biome.Forest, Biome.Taiga, Biome.MagicForest, Biome.MushroomForest])
const FANTASY_BIOME_SET = new Set<number>([Biome.MagicForest, Biome.CursedLand, Biome.CrystalField, Biome.MushroomForest])

interface WorldGeo {
  n: number
  landCount: number
  alt: Float32Array
  /** Bit 1: land touching Ocean; Bit 2: land touching Lake >= 12 cells. */
  isCoast: Uint8Array
  /** 1: Ocean cell touching land (shallow coastal sea for shipwrecks). */
  waterCoast: Uint8Array
  /** 1: touches another kingdom; 2: kingdom cell touching unclaimed land. */
  isBorder: Uint8Array
  /** 1: river cell; 2: river mouth; 3: high-flow interior river cell. */
  onRiver: Uint8Array
  /** 1: on river or adjacent to a river cell. */
  nearRiver: Uint8Array
  /** 1: alt >= 0.52 and highest among neighbors. */
  isLocalPeak: Uint8Array
  /** 1: mountain pass (0.22..0.62 flanked by >=2 high and >=2 lower neighbors). */
  isPass: Uint8Array
  /** Count of water neighbors for land cells (sheltered bay / headland signal). */
  waterNeighbors: Uint8Array
  pools: Record<PoolName, number[]>
  stateCulture: Map<number, NameCulture>
}

interface Pt {
  x: number
  y: number
  kind: MarkerKind
}

class SpatialGrid {
  private readonly cellSize: number
  private readonly cells = new Map<number, Pt[]>()
  private readonly stride = 65536

  constructor(cellSize: number) {
    this.cellSize = Math.max(16, cellSize)
  }

  private key(cx: number, cy: number): number {
    return (cx + 16384) * this.stride + (cy + 16384)
  }

  add(pt: Pt): void {
    const cx = Math.floor(pt.x / this.cellSize)
    const cy = Math.floor(pt.y / this.cellSize)
    const k = this.key(cx, cy)
    const list = this.cells.get(k)
    if (list) list.push(pt)
    else this.cells.set(k, [pt])
  }

  fits(x: number, y: number, minAny: number, kind: MarkerKind, minSame: number): boolean {
    const maxR = Math.max(minAny, minSame)
    const span = Math.ceil(maxR / this.cellSize)
    const cx = Math.floor(x / this.cellSize)
    const cy = Math.floor(y / this.cellSize)
    const minAnySq = minAny * minAny
    const minSameSq = minSame * minSame
    for (let dx = -span; dx <= span; dx++) {
      for (let dy = -span; dy <= span; dy++) {
        const list = this.cells.get(this.key(cx + dx, cy + dy))
        if (!list) continue
        for (const p of list) {
          const d2 = (p.x - x) ** 2 + (p.y - y) ** 2
          if (d2 < minAnySq) return false
          if (p.kind === kind && d2 < minSameSq) return false
        }
      }
    }
    return true
  }
}

interface RuleCtx {
  w: World
  geo: WorldGeo
  minDist: number
  capitals: readonly Pt[]
  hubs: readonly Pt[]
  settlements: readonly Pt[]
  ports: readonly Pt[]
}

interface PlaceRule {
  kind: GeneratedKind
  pool: PoolName
  fallback?: PoolName
  /** Expected count on a Medium map (1600x1000, ~40% land) at density='normal'. */
  base: number
  /** Hard cap on a Medium map at normal density (scales gently with map size & density). */
  max: number
  /** Same-kind spacing multiplier over `minDist`. */
  sameMul?: number
  /** Minimum distance from capitals as a multiplier over `minDist`. */
  capitalClearMul?: number
  /** Prefer spreading across kingdoms evenly. */
  balanceKingdoms?: true
  /** Returns score > 0 if cell is eligible, or <= 0 to reject. */
  score: (cell: number, ctx: RuleCtx) => number
}

function nearestDist(pts: readonly Pt[], x: number, y: number): number {
  let best = Infinity
  for (const p of pts) {
    const d = Math.hypot(p.x - x, p.y - y)
    if (d < best) best = d
  }
  return best
}

function twoNearestDist(pts: readonly Pt[], x: number, y: number): [number, number] {
  let d1 = Infinity
  let d2 = Infinity
  for (const p of pts) {
    const d = Math.hypot(p.x - x, p.y - y)
    if (d < d1) {
      d2 = d1
      d1 = d
    } else if (d < d2) {
      d2 = d
    }
  }
  return [d1, d2]
}

/** 6-pass declarative rule table covering all 27 generated kinds in dependency order. */
const PLACE_RULES: readonly PlaceRule[] = [
  // Pass 1: Anchor settlements (feed later rules + generateRoads / generateSeaRoutes).
  {
    kind: 'city',
    pool: 'land',
    base: 3.0,
    max: 10,
    sameMul: 2.0,
    capitalClearMul: 1.5,
    balanceKingdoms: true,
    score(c, { w, geo, capitals, minDist }) {
      const a = geo.alt[c]
      const b = w.biome[c]
      if (a >= 0.42 || b === Biome.Snow || b === Biome.CursedLand) return 0
      let s = 1.2 + (0.42 - a) * 2.0
      if (geo.onRiver[c] === 2) s += 2.6
      else if (geo.onRiver[c] > 0) s += 1.6
      else if (geo.nearRiver[c]) s += 0.9
      if (geo.isCoast[c] & 1) s += 1.2
      if (b === Biome.Grassland || b === Biome.Forest) s += 1.0
      else if (b === Biome.Desert || b === Biome.Swamp || b === Biome.Tundra) s *= 0.45
      if (w.states.length > 0 && w.stateId[c] > 0) s += 0.9
      if (capitals.length > 0) {
        const dc = nearestDist(capitals, w.points[2 * c], w.points[2 * c + 1])
        if (dc > minDist * 2.2) s += 0.5
      }
      return s
    },
  },
  {
    kind: 'port',
    pool: 'coast',
    base: 3.0,
    max: 10,
    sameMul: 1.9,
    balanceKingdoms: true,
    score(c, { w, geo }) {
      const a = geo.alt[c]
      const b = w.biome[c]
      if (!geo.isCoast[c] || a >= 0.42 || b === Biome.CursedLand) return 0
      let s = 1.0 + (0.42 - a) * 1.8
      if (geo.isCoast[c] & 1) s += 3.0 // ocean port beats lake port
      else s += 0.8
      if (geo.onRiver[c] === 2) s += 2.8 // river mouth harbor
      else if (geo.nearRiver[c]) s += 0.8
      const wn = geo.waterNeighbors[c]
      if (wn >= 2 && wn <= 4) s += 0.8 // sheltered bay / peninsula
      if (b === Biome.Snow) s *= 0.4
      if (w.states.length > 0 && w.stateId[c] > 0) s += 0.7
      return s
    },
  },
  {
    kind: 'town',
    pool: 'land',
    base: 4.0,
    max: 14,
    sameMul: 1.6,
    balanceKingdoms: true,
    score(c, { w, geo }) {
      const a = geo.alt[c]
      const b = w.biome[c]
      if (a >= 0.48 || b === Biome.CursedLand) return 0
      let s = 1.0 + (0.48 - a) * 1.5
      if (geo.nearRiver[c]) s += 1.2
      if (geo.isCoast[c]) s += 0.6
      if (b === Biome.Grassland || b === Biome.Forest || b === Biome.Taiga) s += 1.0
      else if (b === Biome.Snow || b === Biome.Swamp || b === Biome.Desert) s *= 0.4
      if (w.states.length > 0 && w.stateId[c] > 0) s += 0.7
      return s
    },
  },

  // Pass 2: Major hazards & iconic landmarks with strict terrain constraints.
  {
    kind: 'volcano',
    pool: 'high',
    base: 1.1,
    max: 3,
    sameMul: 3.5,
    capitalClearMul: 2.0,
    score(c, { w, geo }) {
      const a = geo.alt[c]
      if (a < 0.54) return 0
      let s = 0.8 + (a - 0.54) * 6.0
      if (geo.isLocalPeak[c]) s += 2.8
      const b = w.biome[c]
      if (b === Biome.CursedLand) s += 1.6
      else if (b === Biome.Desert) s += 0.7
      if (geo.isCoast[c] & 1) s += 0.7 // volcanic island / coastal peak
      return s
    },
  },
  {
    kind: 'dragon_lair',
    pool: 'high',
    base: 1.1,
    max: 3,
    sameMul: 3.5,
    capitalClearMul: 2.4,
    score(c, { w, geo }) {
      const a = geo.alt[c]
      const b = w.biome[c]
      if (a < 0.52 && b !== Biome.CursedLand && b !== Biome.CrystalField) return 0
      if (a < 0.36) return 0
      let s = 0.8 + (a - 0.36) * 4.5
      if (geo.isLocalPeak[c]) s += 2.4
      if (b === Biome.Snow || b === Biome.CursedLand || b === Biome.CrystalField) s += 1.2
      if (w.stateId[c] === 0) s += 0.7
      return s
    },
  },
  {
    kind: 'shipwreck',
    pool: 'shallowWater',
    base: 1.8,
    max: 6,
    sameMul: 2.4,
    score(c, { w, geo, ports, minDist }) {
      if (!geo.waterCoast[c]) return 0
      let s = 2.8
      if (ports.length > 0) {
        const dp = nearestDist(ports, w.points[2 * c], w.points[2 * c + 1])
        if (dp >= minDist * 1.4 && dp <= minDist * 6.0) s += 1.2
      }
      return s
    },
  },

  // Pass 3: Minor settlements reacting to Pass 1 hubs.
  {
    kind: 'village',
    pool: 'land',
    base: 4.0,
    max: 14,
    sameMul: 1.4,
    balanceKingdoms: true,
    score(c, { w, geo, hubs, minDist }) {
      const a = geo.alt[c]
      const b = w.biome[c]
      if (a >= 0.48 || b === Biome.CursedLand) return 0
      let s = 1.0 + (0.48 - a) * 1.2
      if (geo.nearRiver[c]) s += 1.2
      if (b === Biome.Grassland || b === Biome.Forest || b === Biome.Taiga) s += 1.0
      else if (b === Biome.Snow || b === Biome.Desert) s *= 0.45
      if (hubs.length > 0) {
        const d = nearestDist(hubs, w.points[2 * c], w.points[2 * c + 1])
        if (d >= minDist * 1.1 && d <= minDist * 4.5) s += 0.8
      }
      return s
    },
  },
  {
    kind: 'farm',
    pool: 'land',
    base: 2.2,
    max: 8,
    sameMul: 1.6,
    balanceKingdoms: true,
    score(c, { w, geo, settlements, minDist }) {
      const a = geo.alt[c]
      const b = w.biome[c]
      if (a >= 0.34) return 0
      if (b !== Biome.Grassland && b !== Biome.Forest && b !== Biome.Taiga) return 0
      let s = b === Biome.Grassland ? 2.4 : 1.0
      s += (0.34 - a) * 2.0
      if (geo.nearRiver[c]) s += 1.6
      if (settlements.length > 0) {
        const d = nearestDist(settlements, w.points[2 * c], w.points[2 * c + 1])
        if (d >= minDist && d <= minDist * 3.8) s += 1.5
      }
      return s
    },
  },
  {
    kind: 'tavern',
    pool: 'land',
    base: 2.0,
    max: 7,
    sameMul: 1.8,
    score(c, { w, geo, settlements, minDist }) {
      const a = geo.alt[c]
      const b = w.biome[c]
      if (a >= 0.46 || b === Biome.Snow || b === Biome.CursedLand) return 0
      let s = 0.8 + (0.46 - a)
      if (geo.nearRiver[c]) s += 0.9
      if (geo.isBorder[c] === 1) s += 0.8
      if (geo.isPass[c]) s += 0.9
      if (settlements.length >= 2) {
        const [d1, d2] = twoNearestDist(settlements, w.points[2 * c], w.points[2 * c + 1])
        // Waystation along the corridor between two settlements.
        if (d1 >= minDist && d2 <= minDist * 6.5) s += 1.8
      } else if (settlements.length === 1) {
        const d1 = nearestDist(settlements, w.points[2 * c], w.points[2 * c + 1])
        if (d1 >= minDist && d1 <= minDist * 4.0) s += 1.0
      }
      return s
    },
  },

  // Pass 4: Fortifications (rivers, passes, borders, strategic hills).
  {
    kind: 'bridge',
    pool: 'river',
    base: 2.0,
    max: 7,
    sameMul: 1.9,
    score(c, { w, geo, settlements, minDist }) {
      if (!geo.onRiver[c] || geo.onRiver[c] === 2) return 0 // skip mouth cells
      let s = geo.onRiver[c] === 3 ? 2.4 : 1.1
      if (geo.isBorder[c] === 1) s += 1.4
      if (settlements.length >= 2) {
        const [, d2] = twoNearestDist(settlements, w.points[2 * c], w.points[2 * c + 1])
        if (d2 <= minDist * 6.0) s += 1.4
      }
      return s
    },
  },
  {
    kind: 'gate',
    pool: 'border',
    fallback: 'high',
    base: 1.4,
    max: 5,
    sameMul: 2.2,
    score(c, { geo }) {
      const a = geo.alt[c]
      if (!geo.isPass[c] && geo.isBorder[c] !== 1 && (a < 0.25 || a > 0.65)) return 0
      let s = 0.6
      if (geo.isPass[c]) s += 3.0
      if (geo.isBorder[c] === 1) s += 2.2
      else if (geo.isBorder[c] === 2) s += 1.0
      if (a >= 0.25 && a <= 0.62) s += 0.9
      return s
    },
  },
  {
    kind: 'fort',
    pool: 'border',
    fallback: 'land',
    base: 2.0,
    max: 7,
    sameMul: 1.9,
    balanceKingdoms: true,
    score(c, { geo }) {
      const a = geo.alt[c]
      if (a >= 0.68) return 0
      let s = 0.7
      if (geo.isBorder[c] === 1) s += 2.8
      else if (geo.isBorder[c] === 2) s += 1.6
      if (geo.isPass[c]) s += 1.8
      if (geo.onRiver[c]) s += 0.9
      if (geo.isCoast[c] & 1) s += 0.8
      return s
    },
  },
  {
    kind: 'castle',
    pool: 'land',
    base: 2.2,
    max: 7,
    sameMul: 2.0,
    balanceKingdoms: true,
    score(c, { w, geo, capitals, minDist }) {
      const a = geo.alt[c]
      const b = w.biome[c]
      if (a < 0.14 || a > 0.62 || b === Biome.Swamp || b === Biome.CursedLand) return 0
      let s = 1.0 + (a >= 0.24 && a <= 0.52 ? 1.5 : 0.4)
      if (geo.isBorder[c] === 1) s += 1.2
      if (geo.nearRiver[c] || geo.isCoast[c]) s += 0.8
      if (w.states.length > 0 && w.stateId[c] > 0) s += 1.0
      if (capitals.length > 0) {
        const dc = nearestDist(capitals, w.points[2 * c], w.points[2 * c + 1])
        if (dc >= minDist * 1.5 && dc <= minDist * 5.0) s += 0.7
      }
      return s
    },
  },
  {
    kind: 'watchtower',
    pool: 'border',
    fallback: 'high',
    base: 2.0,
    max: 7,
    sameMul: 1.8,
    score(c, { geo }) {
      const a = geo.alt[c]
      if (a < 0.18 || a > 0.74) return 0
      let s = 0.6 + (a >= 0.3 && a <= 0.66 ? 1.2 : 0.3)
      if (geo.isBorder[c] === 1) s += 2.0
      else if (geo.isBorder[c] === 2) s += 1.2
      if (geo.isCoast[c] & 1) s += 1.2
      if (geo.isLocalPeak[c] || geo.isPass[c]) s += 1.0
      return s
    },
  },
  {
    kind: 'tower',
    pool: 'land',
    base: 1.6,
    max: 5,
    sameMul: 2.0,
    score(c, { geo }) {
      const a = geo.alt[c]
      if (a < 0.18 || a > 0.68) return 0
      let s = 0.7 + (a >= 0.28 && a <= 0.58 ? 1.1 : 0.2)
      if (geo.waterNeighbors[c] >= 3) s += 1.6 // coastal promontory / lighthouse vantage
      else if (geo.isCoast[c]) s += 0.8
      if (geo.isBorder[c]) s += 0.8
      if (geo.nearRiver[c]) s += 0.6
      return s
    },
  },

  // Pass 5: Sacred & magic sites (woodlands, fantasy patches, serene hills).
  {
    kind: 'sacred_tree',
    pool: 'woodland',
    fallback: 'river',
    base: 1.3,
    max: 4,
    sameMul: 2.6,
    score(c, { w, geo }) {
      const a = geo.alt[c]
      const b = w.biome[c]
      if (a >= 0.56) return 0
      if (b === Biome.MagicForest) return 5.0
      if (b === Biome.Forest) return 2.4 + (geo.nearRiver[c] ? 0.8 : 0)
      if (b === Biome.MushroomForest) return 1.8
      if (b === Biome.Taiga) return 1.4
      // Fallback oasis only when woodland is absent (handled via river pool).
      if (geo.pools.woodland.length === 0 && geo.onRiver[c] > 0 && b !== Biome.CursedLand && b !== Biome.Snow) return 1.0
      return 0
    },
  },
  {
    kind: 'portal',
    pool: 'fantasy',
    fallback: 'high',
    base: 1.2,
    max: 4,
    sameMul: 2.8,
    capitalClearMul: 1.8,
    score(c, { w, geo }) {
      const b = w.biome[c]
      let s = 0
      if (b === Biome.CrystalField) s = 4.5
      else if (b === Biome.MagicForest) s = 4.0
      else if (b === Biome.CursedLand) s = 3.6
      else if (b === Biome.MushroomForest) s = 3.2
      else if (geo.pools.fantasy.length === 0) {
        // Classic-only world: secluded mountain peak or desert/tundra anomaly.
        const a = geo.alt[c]
        if (a < 0.42 && b !== Biome.Desert && b !== Biome.Tundra) return 0
        s = 1.0 + a * 2.0 + (geo.isLocalPeak[c] ? 1.0 : 0)
      }
      if (s > 0 && w.stateId[c] === 0) s += 0.6
      return s
    },
  },
  {
    kind: 'wizard_tower',
    pool: 'high',
    fallback: 'fantasy',
    base: 1.4,
    max: 4,
    sameMul: 2.6,
    capitalClearMul: 1.6,
    score(c, { w, geo }) {
      const a = geo.alt[c]
      const b = w.biome[c]
      const magic = b === Biome.CrystalField || b === Biome.MagicForest || b === Biome.CursedLand
      if (a < 0.3 && !magic) return 0
      let s = 0.8 + (a >= 0.35 && a <= 0.76 ? 1.5 : 0.4)
      if (b === Biome.CrystalField) s += 2.6
      else if (b === Biome.MagicForest) s += 2.2
      else if (b === Biome.CursedLand) s += 1.4
      if (geo.isLocalPeak[c]) s += 1.2
      if (geo.waterNeighbors[c] >= 3) s += 1.2 // remote coastal spire
      return s
    },
  },
  {
    kind: 'stones',
    pool: 'land',
    base: 1.6,
    max: 5,
    sameMul: 2.2,
    capitalClearMul: 1.5,
    score(c, { w, geo }) {
      const a = geo.alt[c]
      const b = w.biome[c]
      if (a >= 0.62) return 0
      let s = 0.7
      if (b === Biome.Tundra || b === Biome.CrystalField || b === Biome.MagicForest) s += 2.2
      else if (b === Biome.Grassland || b === Biome.Taiga || b === Biome.Swamp || b === Biome.MushroomForest) s += 1.3
      if (a >= 0.16 && a <= 0.48) s += 0.7
      if (w.stateId[c] === 0) s += 0.6
      return s
    },
  },
  {
    kind: 'temple',
    pool: 'land',
    base: 1.8,
    max: 6,
    sameMul: 2.1,
    balanceKingdoms: true,
    score(c, { w, geo, hubs, minDist }) {
      const a = geo.alt[c]
      const b = w.biome[c]
      if (a >= 0.62 || b === Biome.CursedLand) return 0
      let s = 0.9 + (a >= 0.2 && a <= 0.5 ? 1.2 : 0.3)
      if (geo.nearRiver[c] || geo.isCoast[c] & 2) s += 0.8
      if (w.states.length > 0 && w.stateId[c] > 0) s += 0.9
      if (hubs.length > 0) {
        const d = nearestDist(hubs, w.points[2 * c], w.points[2 * c + 1])
        if (d >= minDist * 1.2 && d <= minDist * 4.5) s += 1.0
      }
      return s
    },
  },
  {
    kind: 'shrine',
    pool: 'land',
    base: 1.8,
    max: 6,
    sameMul: 2.0,
    score(c, { w, geo }) {
      const a = geo.alt[c]
      const b = w.biome[c]
      if (b === Biome.CursedLand) return 0
      let s = 0.7
      if (b === Biome.MagicForest || b === Biome.Forest || b === Biome.Snow || b === Biome.Taiga || b === Biome.MushroomForest) s += 1.4
      if (geo.isCoast[c] & 2) s += 1.4 // tranquil lakeshore
      if (geo.nearRiver[c]) s += 0.8
      if (a >= 0.28 && a <= 0.66) s += 0.9
      return s
    },
  },

  // Pass 6: Remaining dangers & dungeons.
  {
    kind: 'mine',
    pool: 'high',
    fallback: 'land',
    base: 2.0,
    max: 7,
    sameMul: 1.9,
    score(c, { w, geo }) {
      const a = geo.alt[c]
      const b = w.biome[c]
      if (a < 0.28 && b !== Biome.CrystalField) return 0
      if (a > 0.76) return 0
      let s = 0.8 + (a >= 0.34 && a <= 0.68 ? 1.8 : 0.5)
      if (b === Biome.CrystalField) s += 2.2
      else if (b === Biome.Tundra || b === Biome.Taiga) s += 0.7
      if (geo.stateCulture.get(w.stateId[c]) === 'dwarven') s += 1.5
      return s
    },
  },
  {
    kind: 'cave',
    pool: 'high',
    fallback: 'land',
    base: 2.2,
    max: 7,
    sameMul: 1.8,
    score(c, { w, geo }) {
      const a = geo.alt[c]
      const b = w.biome[c]
      if (a < 0.24 && b !== Biome.MushroomForest && !geo.isCoast[c]) return 0
      let s = 0.8 + (a >= 0.3 && a <= 0.68 ? 1.4 : 0.4)
      if (b === Biome.MushroomForest) s += 2.0
      else if (b === Biome.Swamp || b === Biome.Forest || b === Biome.Snow) s += 0.7
      if (geo.isCoast[c] && a >= 0.22) s += 0.9 // sea cave / rocky cliff
      return s
    },
  },
  {
    kind: 'graveyard',
    pool: 'land',
    base: 1.6,
    max: 5,
    sameMul: 2.1,
    score(c, { w, geo, settlements, minDist }) {
      const a = geo.alt[c]
      const b = w.biome[c]
      if (a >= 0.5) return 0
      let s = 0.6
      if (b === Biome.CursedLand) s += 3.2
      else if (b === Biome.Swamp) s += 2.0
      else if (b === Biome.Taiga) s += 0.6
      if (geo.isBorder[c] === 1) s += 1.0 // old battlefield
      if (settlements.length > 0) {
        const d = nearestDist(settlements, w.points[2 * c], w.points[2 * c + 1])
        if (d >= minDist && d <= minDist * 3.5) s += 1.4
      }
      return s
    },
  },
  {
    kind: 'ruin',
    pool: 'wild',
    fallback: 'land',
    base: 2.4,
    max: 8,
    sameMul: 1.8,
    capitalClearMul: 1.5,
    score(c, { w, geo }) {
      const a = geo.alt[c]
      const b = w.biome[c]
      if (a >= 0.66) return 0
      let s = 0.9
      if (b === Biome.Desert || b === Biome.CursedLand || b === Biome.Swamp) s += 1.9
      else if (b === Biome.Forest || b === Biome.MagicForest || b === Biome.Tundra) s += 1.1
      if (w.stateId[c] === 0) s += 1.3
      if (geo.isBorder[c] === 2) s += 0.7
      return s
    },
  },
  {
    kind: 'dungeon',
    pool: 'wild',
    fallback: 'high',
    base: 2.2,
    max: 7,
    sameMul: 1.9,
    capitalClearMul: 1.8,
    score(c, { w, geo }) {
      const a = geo.alt[c]
      const b = w.biome[c]
      let s = 0.7
      if (b === Biome.CursedLand) s += 2.8
      else if (b === Biome.Swamp || b === Biome.MushroomForest || b === Biome.Desert) s += 1.6
      if (a >= 0.36 && a <= 0.72) s += 1.1
      if (w.stateId[c] === 0) s += 1.0
      return s
    },
  },
  {
    kind: 'camp',
    pool: 'land',
    base: 1.8,
    max: 6,
    sameMul: 1.9,
    score(c, { w, geo, settlements, minDist }) {
      const a = geo.alt[c]
      const b = w.biome[c]
      if (a >= 0.56) return 0
      let s = 0.7
      if (w.stateId[c] === 0) s += 1.3
      if (geo.isBorder[c] > 0) s += 1.3
      if (b === Biome.Forest || b === Biome.Taiga || b === Biome.Desert || b === Biome.Tundra) s += 1.0
      if (settlements.length > 0) {
        const d = nearestDist(settlements, w.points[2 * c], w.points[2 * c + 1])
        if (d >= minDist * 1.4 && d <= minDist * 4.5) s += 0.9
      }
      return s
    },
  },
]

/** Single O(N) geographic analysis pass over the Voronoi mesh, building compact flags and pre-filtered candidate pools. */
function analyzeWorld(w: World, mesh: Mesh): WorldGeo {
  const n = mesh.n
  const alt = new Float32Array(n)
  const isCoast = new Uint8Array(n)
  const waterCoast = new Uint8Array(n)
  const isBorder = new Uint8Array(n)
  const onRiver = new Uint8Array(n)
  const nearRiver = new Uint8Array(n)
  const isLocalPeak = new Uint8Array(n)
  const isPass = new Uint8Array(n)
  const waterNeighbors = new Uint8Array(n)

  for (let i = 0; i < n; i++) alt[i] = relAltitude(w.elevation[i], w.seaLevel)

  // Lake component sizes (small BFS over Biome.Lake cells only) so ports/shipwrecks avoid tiny puddles.
  const lakeSize = new Int32Array(n)
  const lakeSeen = new Uint8Array(n)
  for (let i = 0; i < n; i++) {
    if (lakeSeen[i] || w.biome[i] !== Biome.Lake) continue
    const comp = [i]
    lakeSeen[i] = 1
    for (let q = 0; q < comp.length; q++) {
      const u = comp[q]
      for (let e = mesh.nOff[u]; e < mesh.nOff[u + 1]; e++) {
        const v = mesh.nIdx[e]
        if (!lakeSeen[v] && w.biome[v] === Biome.Lake) {
          lakeSeen[v] = 1
          comp.push(v)
        }
      }
    }
    for (const u of comp) lakeSize[u] = comp.length
  }

  // River membership, mouths, and high-flow interior cells.
  let maxFlow = 0
  for (const r of w.rivers) {
    for (const f of r.flow) if (f > maxFlow) maxFlow = f
  }
  const highFlow = maxFlow * 0.35
  for (const r of w.rivers) {
    const len = r.cells.length
    if (len < 2) continue
    const last = r.cells[len - 1]
    const mouthCell = !isWaterBiome(w.biome[last]) ? -1 : r.cells[len - 2]
    for (let k = 0; k < len; k++) {
      const c = r.cells[k]
      if (isWaterBiome(w.biome[c])) continue
      const f = r.flow[k] ?? 0
      if (c === mouthCell) {
        onRiver[c] = 2
      } else if (onRiver[c] !== 2) {
        onRiver[c] = k > 0 && k < len - 1 && f >= highFlow ? 3 : Math.max(onRiver[c], 1)
      }
      nearRiver[c] = 1
      for (let e = mesh.nOff[c]; e < mesh.nOff[c + 1]; e++) nearRiver[mesh.nIdx[e]] = 1
    }
  }

  const overlays = overlayBoxes(w)
  const margin = Math.max(16, Math.min(w.width, w.height) * 0.035)
  const inside = shapeCells(w)
  const insideSafe = (i: number) => {
    if (inside && inside[i] !== 2) return false
    const x = w.points[2 * i]
    const y = w.points[2 * i + 1]
    if (x < margin || x > w.width - margin || y < margin || y > w.height - margin) return false
    return !inBox(x, y, overlays.compass) && !inBox(x, y, overlays.scaleBar)
  }

  const pools: Record<PoolName, number[]> = {
    land: [],
    coast: [],
    shallowWater: [],
    river: [],
    border: [],
    high: [],
    woodland: [],
    fantasy: [],
    wild: [],
  }

  let landCount = 0
  for (let i = 0; i < n; i++) {
    const b = w.biome[i]
    const land = !isWaterBiome(b)
    if (land && (!inside || inside[i] === 2)) landCount++

    let touchesOcean = false
    let touchesBigLake = false
    let touchesLand = false
    let wn = 0
    let highest = true
    let highN = 0
    let lowN = 0
    let borderKind = 0
    const sid = w.stateId[i]
    const ai = alt[i]

    for (let e = mesh.nOff[i]; e < mesh.nOff[i + 1]; e++) {
      const j = mesh.nIdx[e]
      const bj = w.biome[j]
      if (isWaterBiome(bj)) {
        wn++
        if (bj === Biome.Ocean) touchesOcean = true
        else if (lakeSize[j] >= 12) touchesBigLake = true
      } else {
        touchesLand = true
        if (land && sid > 0) {
          const sj = w.stateId[j]
          if (sj > 0 && sj !== sid) borderKind = 1
          else if (sj === 0 && borderKind === 0) borderKind = 2
        }
      }
      const aj = alt[j]
      if (aj > ai) highest = false
      if (aj >= 0.52) highN++
      else if (aj < 0.42) lowN++
    }

    if (land) {
      waterNeighbors[i] = wn
      if (touchesOcean) isCoast[i] |= 1
      if (touchesBigLake) isCoast[i] |= 2
      isBorder[i] = borderKind
      if (highest && ai >= 0.52) isLocalPeak[i] = 1
      if (ai >= 0.22 && ai <= 0.62 && highN >= 2 && lowN >= 2) isPass[i] = 1
    } else if (touchesLand && b === Biome.Ocean) {
      waterCoast[i] = 1
    }

    if (!insideSafe(i)) continue

    if (land) {
      pools.land.push(i)
      if (isCoast[i]) pools.coast.push(i)
      if (onRiver[i] > 0 && onRiver[i] !== 2) pools.river.push(i)
      if (isBorder[i] > 0 || isPass[i]) pools.border.push(i)
      if (ai >= 0.32 || b === Biome.CrystalField) pools.high.push(i)
      if (WOODLAND_BIOMES.has(b)) pools.woodland.push(i)
      if (FANTASY_BIOME_SET.has(b)) pools.fantasy.push(i)
      if (sid === 0 || b === Biome.CursedLand || b === Biome.Swamp || b === Biome.Desert || b === Biome.MushroomForest || b === Biome.Tundra || ai >= 0.48) {
        pools.wild.push(i)
      }
    } else if (waterCoast[i]) {
      pools.shallowWater.push(i)
    }
  }

  const stateCulture = new Map<number, NameCulture>(w.states.map((s) => [s.id, s.culture ?? 'classic']))
  return { n, landCount, alt, isCoast, waterCoast, isBorder, onRiver, nearRiver, isLocalPeak, isPass, waterNeighbors, pools, stateCulture }
}

/** Resolves the naming culture for a cell: owning kingdom's culture, adjacent coast kingdom (for sea), or local geography. */
function cultureAt(w: World, geo: WorldGeo, mesh: Mesh, cell: number): NameCulture {
  const sid = w.stateId[cell]
  if (sid > 0) return geo.stateCulture.get(sid) ?? 'classic'
  if (isWaterBiome(w.biome[cell])) {
    let fallbackBiome: Biome = Biome.Grassland
    for (let e = mesh.nOff[cell]; e < mesh.nOff[cell + 1]; e++) {
      const j = mesh.nIdx[e]
      if (isWaterBiome(w.biome[j])) continue
      if (w.stateId[j] > 0) return geo.stateCulture.get(w.stateId[j]) ?? 'classic'
      fallbackBiome = w.biome[j] as Biome
    }
    return cultureForGeography(fallbackBiome, 0)
  }
  return cultureForGeography(w.biome[cell] as Biome, geo.alt[cell] >= 0.55 ? 0.5 : 0)
}

/**
 * Generates coherent auto markers across all 4 thematic ICON_GROUPS categories (27 kinds, excluding capitals & 'poi').
 * Always preserves manual markers (`!m.auto`), all capital markers (`kind === 'capital'` or referenced by `state.capital`),
 * and auto markers outside the requested `categories`. Pure, deterministic, and returns `w` unchanged on no-op.
 */
export function generatePlaces(w: World, options: GeneratePlacesOptions = {}): World {
  const density: PlaceDensity = options.density ?? w.params.placesDensity ?? 'normal'
  const categories = options.categories?.length ? options.categories : PLACE_CATEGORIES
  const catSet = new Set<IconGroupId>(categories)
  const kindSet = options.kinds ? new Set<MarkerKind>(options.kinds) : null
  const preserveExisting = options.preserveExisting === true
  const variant = options.variant ?? 0

  const capitalIds = new Set<number>()
  for (const st of w.states) if (st.capital !== null) capitalIds.add(st.capital)

  const kept: Marker[] = []
  const cityMarkerIds = new Set((w.cities ?? []).map((c) => c.markerId))
  let removed = 0
  for (const m of w.markers) {
    const cat = markerCategory(m.kind)
    const isProtected =
      preserveExisting ||
      !m.auto ||
      cityMarkerIds.has(m.id) ||
      m.kind === 'capital' ||
      capitalIds.has(m.id) ||
      cat === 'other' ||
      !catSet.has(cat) ||
      (kindSet !== null && !kindSet.has(m.kind))
    if (isProtected) kept.push(m)
    else removed++
  }

  if (density === 'none') {
    return removed === 0 ? w : { ...w, markers: kept }
  }

  const mesh = getMesh(w)
  const geo = analyzeWorld(w, mesh)
  if (geo.landCount === 0) {
    return removed === 0 ? w : { ...w, markers: kept }
  }

  const spec = DENSITY_SPECS[density]
  const landArea = (geo.landCount / Math.max(1, geo.n)) * (w.width * w.height)
  const sizeFactor = Math.pow(clamp(landArea / 640_000, 0.14, 4.5), 0.78)
  const minDist = Math.min(spec.gap, Math.max(24, Math.min(w.width, w.height) * 0.115))
  const labelClearSq = Math.min(28, minDist * 0.55) ** 2

  const grid = new SpatialGrid(minDist)
  const capitals: Pt[] = []
  const hubs: Pt[] = []
  const settlements: Pt[] = []
  const ports: Pt[] = []

  const trackPt = (pt: Pt) => {
    grid.add(pt)
    if (pt.kind === 'capital') capitals.push(pt)
    if (HUB_KINDS.has(pt.kind)) hubs.push(pt)
    if (SETTLEMENT_REF_KINDS.has(pt.kind)) settlements.push(pt)
    if (pt.kind === 'port') ports.push(pt)
  }
  for (const m of kept) trackPt({ x: m.x, y: m.y, kind: m.kind })

  const baseStream = variant ? `places:${variant}` : 'places'
  const taken = [
    ...w.states.map((s) => s.name),
    ...kept.map((m) => m.name),
    ...w.labels.map((l) => l.text),
  ]
  const namer = makePlaceNamer(rngFor(w.seed, `${baseStream}/names`), taken)

  const ctx: RuleCtx = { w, geo, minDist, capitals, hubs, settlements, ports }
  const added: Marker[] = []
  let nextId = w.nextId

  const nearLabel = (x: number, y: number) => {
    for (const l of w.labels) {
      if ((l.x - x) ** 2 + (l.y - y) ** 2 < labelClearSq) return true
    }
    return false
  }

  for (const rule of PLACE_RULES) {
    if (!catSet.has(markerCategory(rule.kind))) continue
    if (kindSet !== null && !kindSet.has(rule.kind)) continue
    if (kept.length + added.length >= TEXT_LIMITS.items) break

    const rng = rngFor(w.seed, `${baseStream}:${rule.kind}`)
    const expected = rule.base * sizeFactor * spec.mult
    const cap = Math.max(1, Math.ceil(rule.max * Math.max(1, sizeFactor) * Math.max(1, spec.mult)))
    const rawTarget = Math.min(cap, Math.floor(expected) + (rng() < expected - Math.floor(expected) ? 1 : 0))
    const target = Math.min(rawTarget, TEXT_LIMITS.items - kept.length - added.length)
    if (target <= 0) continue

    const primary = geo.pools[rule.pool]
    const pool = primary.length > 0 ? primary : rule.fallback ? geo.pools[rule.fallback] : primary
    if (pool.length === 0) continue

    // Bounded deterministic strided sampling keeps huge 32k-cell maps fast (~5-8 ms total).
    const sampleLimit = Math.min(pool.length, Math.max(110, target * 28))
    const strided = sampleLimit < pool.length
    const step = strided ? pool.length / sampleLimit : 1
    const offset = strided ? rng() * step : 0
    const scored: { cell: number; score: number }[] = []
    for (let k = 0; k < sampleLimit; k++) {
      const c = pool[strided ? Math.floor(offset + k * step) % pool.length : k]
      const s = rule.score(c, ctx)
      if (s > 0) scored.push({ cell: c, score: s * (0.85 + rng() * 0.3) })
    }

    if (scored.length === 0) continue
    scored.sort((a, b) => b.score - a.score || a.cell - b.cell)

    const minSame = minDist * (rule.sameMul ?? 1.7)
    const minCapSq = rule.capitalClearMul ? (minDist * rule.capitalClearMul) ** 2 : 0
    const perState = rule.balanceKingdoms && w.states.length > 1 ? new Map<number, number>() : null

    const canPlace = (c: number) => {
      const x = w.points[2 * c]
      const y = w.points[2 * c + 1]
      if (nearLabel(x, y)) return false
      if (minCapSq > 0 && capitals.some((cp) => (cp.x - x) ** 2 + (cp.y - y) ** 2 < minCapSq)) return false
      return grid.fits(x, y, minDist, rule.kind, minSame)
    }

    let placedCount = 0
    const placeCell = (c: number) => {
      const x = round(clamp(w.points[2 * c], 0, w.width), POINT_DECIMALS)
      const y = round(clamp(w.points[2 * c + 1], 0, w.height), POINT_DECIMALS)
      const name = namer(rule.kind, cultureAt(w, geo, mesh, c))
      added.push({ id: nextId++, kind: rule.kind, x, y, name, notes: '', auto: true })
      trackPt({ x, y, kind: rule.kind })
      placedCount++
    }

    // Pick candidates greedily, with a small kingdom-balance re-ranking pass when enabled.
    if (perState) {
      const used = new Uint8Array(scored.length)
      while (placedCount < target) {
        let bestIdx = -1
        let bestAdj = -1
        for (let i = 0; i < scored.length; i++) {
          if (used[i]) continue
          const c = scored[i].cell
          if (!canPlace(c)) {
            used[i] = 1
            continue
          }
          const sid = w.stateId[c]
          const cnt = sid > 0 ? (perState.get(sid) ?? 0) : 0
          const mult = sid === 0 ? 0.9 : cnt === 0 ? 1.35 : cnt >= 2 ? 0.7 : 1.0
          const adj = scored[i].score * mult
          if (adj > bestAdj) {
            bestAdj = adj
            bestIdx = i
          }
        }
        if (bestIdx < 0) break
        used[bestIdx] = 1
        const c = scored[bestIdx].cell
        placeCell(c)
        const sid = w.stateId[c]
        if (sid > 0) perState.set(sid, (perState.get(sid) ?? 0) + 1)
      }
    } else {
      for (let i = 0; i < scored.length && placedCount < target; i++) {
        if (canPlace(scored[i].cell)) placeCell(scored[i].cell)
      }
    }
  }

  if (added.length === 0 && removed === 0) return w
  return { ...w, markers: [...kept, ...added], nextId }
}
