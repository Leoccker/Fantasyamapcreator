// Deterministic world generation: same GenInput -> same World.
import { createNoise2D } from 'simplex-noise'
import { biomeSet, LAND_BIOMES, NO_BIOME, type LandBiome } from './biomes'
import { deriveFeatures } from './features'
import { generateKingdoms } from './kingdoms'
import { DEFAULT_SIZE } from './mapSize'
import { smoothstep } from './math'
import { generatePlaces } from './places'
import { rngFor } from './rng'
import { DEFAULT_SETTINGS } from './settings'
import {
  ELEVATION_DECIMALS,
  POINT_DECIMALS,
  round,
  WORLD_VERSION,
  type ClimateMode,
  type GenParams,
  type PlaceDensity,
  type World,
  type WorldTemplate,
} from './world'

export interface GenInput {
  seed: string
  width: number
  height: number
  continents: number
  waterPct: number
  cellCount: number
  /** Kingdoms to create; 0 or absent = none. */
  kingdoms?: number
  /** Land biomes generation may use; absent = all of them. */
  biomes?: LandBiome[]
  /** Tipo de mundo; ausente = 'continents'. */
  template?: WorldTemplate
  /** Padrão climático; ausente = 'northCold'. */
  climate?: ClimateMode
  /** Densidade de lugares gerados automaticamente; ausente = 'normal'. */
  placesDensity?: PlaceDensity
}

export const DEFAULTS: Required<GenInput> = {
  seed: 'fantasy',
  width: DEFAULT_SIZE.width,
  height: DEFAULT_SIZE.height,
  continents: 3,
  waterPct: 60,
  cellCount: DEFAULT_SIZE.cells,
  kingdoms: 5,
  biomes: [...LAND_BIOMES],
  template: 'continents',
  climate: 'northCold',
  placesDensity: 'normal',
}

export function generate(input: GenInput): World {
  const {
    seed,
    width: w,
    height: h,
    continents,
    waterPct,
    cellCount,
    kingdoms = 0,
    template = 'continents',
    climate = 'northCold',
    placesDensity = 'normal',
  } = input
  const biomes = biomeSet(input.biomes)
  const points = jitteredPoints(rngFor(seed, 'points'), w, h, cellCount)
  const elevation = elevationField(points, w, h, seed, continents, template)
  const seaLevel = seaLevelFor(elevation, waterPct)
  // No modo Interior, garante que as 4 bordas do mapa fiquem sempre em terra (sem mar nas bordas),
  // no nível raso logo acima de seaLevel para que vales continuem drenando livremente pelas bordas.
  if (template === 'inland') {
    const floor = round(Math.min(1, seaLevel + 0.008), ELEVATION_DECIMALS)
    for (let i = 0; i < elevation.length; i++) {
      const u = points[2 * i] / w
      const v = points[2 * i + 1] / h
      if (Math.min(u, 1 - u, v, 1 - v) < 0.05 && elevation[i] < floor) elevation[i] = floor
    }
  }
  const terrain = { seed, width: w, height: h, seaLevel, points, elevation }
  const params: GenParams = {
    continents,
    waterPct,
    cellCount,
    kingdoms,
    biomes,
    ...(template === 'continents' ? {} : { template }),
    ...(climate === 'northCold' ? {} : { climate }),
    ...(placesDensity === 'normal' ? {} : { placesDensity }),
  }
  return worldFromTerrain(terrain, params)
}

export type Terrain = Pick<World, 'seed' | 'width' | 'height' | 'seaLevel' | 'points' | 'elevation'>

/** A fresh World on the given terrain: derived biomes and rivers, kingdoms if asked for, and auto places. */
export function worldFromTerrain(terrain: Terrain, params: GenParams): World {
  const n = terrain.points.length / 2
  const base: World = {
    version: WORLD_VERSION,
    ...terrain,
    params,
    ...deriveFeatures({ ...terrain, biomes: params.biomes, template: params.template, climate: params.climate }),
    biomeOverride: new Uint8Array(n).fill(NO_BIOME),
    stateId: new Uint16Array(n),
    states: [],
    markers: [],
    labels: [],
    routes: [],
    nextId: 1,
    icons: [],
    settings: DEFAULT_SETTINGS,
  }
  let world = params.kingdoms > 0 ? generateKingdoms(base, params.kingdoms) : base
  const density = params.placesDensity ?? 'normal'
  if (density !== 'none') world = generatePlaces(world, { density })
  return world
}

/** Grid of about `count` points, each jittered inside its grid cell. Actual count is cols*rows. */
export function jitteredPoints(rng: () => number, w: number, h: number, count: number): Float32Array {
  const cols = Math.ceil(Math.sqrt((count * w) / h))
  const rows = Math.ceil(count / cols)
  const dx = w / cols
  const dy = h / rows
  const pts = new Float32Array(cols * rows * 2)
  let k = 0
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      pts[k++] = round((c + 0.5 + (rng() - 0.5) * 0.8) * dx, POINT_DECIMALS)
      pts[k++] = round((r + 0.5 + (rng() - 0.5) * 0.8) * dy, POINT_DECIMALS)
    }
  }
  return pts
}

interface Continent {
  cx: number
  cy: number
  r: number
  sx: number
  sy: number
}

/** Continent centers, spread out by dart-throwing. Coordinates normalized to 0..1. */
function placeContinents(rng: () => number, k: number): Continent[] {
  const minDist = 0.35 / Math.sqrt(k)
  const margin = 0.12
  const blobs: Continent[] = []
  for (let b = 0; b < k; b++) {
    let cx = 0
    let cy = 0
    for (let t = 0; t < 20; t++) {
      cx = margin + rng() * (1 - 2 * margin)
      cy = margin + rng() * (1 - 2 * margin)
      if (blobs.every((o) => Math.sqrt((o.cx - cx) ** 2 + (o.cy - cy) ** 2) >= minDist)) break
    }
    const r = ((0.16 + rng() * 0.1) / Math.sqrt(k)) * 1.6
    blobs.push({ cx, cy, r, sx: 0.8 + rng() * 0.45, sy: 0.8 + rng() * 0.45 })
  }
  return blobs
}

/** Fractal (5-octave) noise over normalized map coordinates, in 0..1. `aspect` keeps features round. */
export function fractalNoise(noise: (x: number, y: number) => number, aspect: number): (u: number, v: number) => number {
  return (u, v) => {
    let sum = 0
    let amp = 1
    let norm = 0
    let f = 2.5
    for (let o = 0; o < 5; o++) {
      sum += amp * noise(u * aspect * f, v * f)
      norm += amp
      amp *= 0.5
      f *= 2
    }
    return (sum / norm + 1) / 2
  }
}

/** Blobs menores e espalhados para o tipo Arquipélago (muitas ilhas sem grande massa contínua). */
function placeArchipelago(rng: () => number, continents: number): Continent[] {
  const count = Math.max(14, continents * 6)
  const minDist = 0.24 / Math.sqrt(count)
  const margin = 0.1
  const blobs: Continent[] = []
  for (let b = 0; b < count; b++) {
    let cx = 0
    let cy = 0
    for (let t = 0; t < 24; t++) {
      cx = margin + rng() * (1 - 2 * margin)
      cy = margin + rng() * (1 - 2 * margin)
      if (blobs.every((o) => Math.hypot(o.cx - cx, o.cy - cy) >= minDist)) break
    }
    const r = 0.065 + rng() * 0.055
    blobs.push({ cx, cy, r, sx: 0.75 + rng() * 0.5, sy: 0.75 + rng() * 0.5 })
  }
  return blobs
}

/** Supercontinente único com lóbulos acoplados para o tipo Pangeia. */
function placePangea(rng: () => number): Continent[] {
  const cx = 0.46 + rng() * 0.08
  const cy = 0.46 + rng() * 0.08
  const blobs: Continent[] = [{ cx, cy, r: 0.42, sx: 1.05 + rng() * 0.2, sy: 0.9 + rng() * 0.2 }]
  for (let k = 0; k < 3; k++) {
    const a = (k * Math.PI * 2) / 3 + rng() * 1.2
    const d = 0.14 + rng() * 0.09
    blobs.push({
      cx: cx + Math.cos(a) * d,
      cy: cy + Math.sin(a) * d,
      r: 0.22 + rng() * 0.07,
      sx: 0.85 + rng() * 0.35,
      sy: 0.85 + rng() * 0.35,
    })
  }
  return blobs
}

function blobMask(blobs: readonly Continent[], aspect: number): (u: number, v: number) => number {
  return (u, v) => {
    let m = 0
    for (const b of blobs) {
      const du = ((u - b.cx) * aspect) / b.sx
      const dv = (v - b.cy) / b.sy
      const f = Math.max(0, 1 - (du * du + dv * dv) / (b.r * b.r))
      m = Math.max(m, f * f) // max, not sum: overlapping blobs merge without a ridge
    }
    return m
  }
}

export function elevationField(
  points: Float32Array,
  w: number,
  h: number,
  seed: string,
  continents: number,
  template: WorldTemplate = 'continents',
): Float32Array {
  const noise = createNoise2D(rngFor(seed, 'noise'))
  const aspect = w / h
  const n = points.length / 2
  const out = new Float32Array(n)
  const fbm = fractalNoise(noise, aspect)

  let min = Infinity
  let max = -Infinity

  if (template === 'continents') {
    // Caminho padrão preservado byte-a-byte para compatibilidade de sementes antigas.
    const blobs = placeContinents(rngFor(seed, 'blobs'), continents)
    const mask = blobMask(blobs, aspect)
    for (let i = 0; i < n; i++) {
      const u = points[2 * i] / w
      const v = points[2 * i + 1] / h
      // Domain warp so coasts aren't perfect ellipses.
      const m = mask(u + 0.06 * noise(u * 3 + 10, v * 3), v + 0.06 * noise(u * 3, v * 3 + 10))
      const edge = smoothstep(0, 0.08, Math.min(u, 1 - u, v, 1 - v)) // map border is always sea
      const x = (m * 0.7 + fbm(u, v) * 0.3 * (0.35 + 0.65 * m)) * edge
      out[i] = x
      if (x < min) min = x
      if (x > max) max = x
    }
  } else if (template === 'archipelago') {
    const blobs = placeArchipelago(rngFor(seed, 'archipelago'), continents)
    const mask = blobMask(blobs, aspect)
    for (let i = 0; i < n; i++) {
      const u = points[2 * i] / w
      const v = points[2 * i + 1] / h
      const m = mask(u + 0.045 * noise(u * 4.5 + 10, v * 4.5), v + 0.045 * noise(u * 4.5, v * 4.5 + 10))
      const edge = smoothstep(0, 0.06, Math.min(u, 1 - u, v, 1 - v))
      const x = (m * 0.56 + fbm(u * 1.35, v * 1.35) * 0.44 * (0.22 + 0.78 * m)) * edge
      out[i] = x
      if (x < min) min = x
      if (x > max) max = x
    }
  } else if (template === 'pangea') {
    const blobs = placePangea(rngFor(seed, 'pangea'))
    const mask = blobMask(blobs, aspect)
    for (let i = 0; i < n; i++) {
      const u = points[2 * i] / w
      const v = points[2 * i + 1] / h
      const m = mask(u + 0.055 * noise(u * 3 + 10, v * 3), v + 0.055 * noise(u * 3, v * 3 + 10))
      const edge = smoothstep(0, 0.09, Math.min(u, 1 - u, v, 1 - v))
      const x = (m * 0.78 + fbm(u, v) * 0.22 * (0.3 + 0.7 * m)) * edge
      out[i] = x
      if (x < min) min = x
      if (x > max) max = x
    }
  } else if (template === 'coast') {
    // Terra ancorada na borda inferior (sul) e mar aberto no norte.
    for (let i = 0; i < n; i++) {
      const u = points[2 * i] / w
      const v = points[2 * i + 1] / h
      const warp = 0.11 * noise(u * 2.5 + 10, v * 2.5) + 0.045 * noise(u * 5.5 + 25, v * 5.5)
      const ramp = smoothstep(0.08, 0.92, v + warp)
      const northSea = smoothstep(0, 0.12, v)
      const southAnchor = smoothstep(0.84, 0.99, v) * 0.24
      const x = (ramp * 0.62 + fbm(u, v) * 0.34 + southAnchor) * northSea
      out[i] = x
      if (x < min) min = x
      if (x > max) max = x
    }
  } else {
    // 'inland': mapa regional sem mar nas bordas; bacias suaves no interior formam lagos quando waterPct > 0.
    const rng = rngFor(seed, 'inland')
    const basins = Array.from({ length: 2 }, () => ({
      cx: 0.24 + rng() * 0.52,
      cy: 0.24 + rng() * 0.52,
      r: 0.18 + rng() * 0.1,
    }))
    for (let i = 0; i < n; i++) {
      const u = points[2 * i] / w
      const v = points[2 * i + 1] / h
      const wu = u + 0.05 * noise(u * 3 + 10, v * 3)
      const wv = v + 0.05 * noise(u * 3, v * 3 + 10)
      let dip = 0
      for (const b of basins) {
        const d2 = ((wu - b.cx) * aspect) ** 2 + (wv - b.cy) ** 2
        const f = Math.max(0, 1 - d2 / (b.r * b.r))
        dip = Math.max(dip, f * f)
      }
      const low = (noise(u * aspect * 1.3, v * 1.3) + 1) / 2
      const x = low * 0.38 + fbm(u, v) * 0.62 - dip * 0.28
      out[i] = x
      if (x < min) min = x
      if (x > max) max = x
    }
  }

  const span = max - min || 1
  for (let i = 0; i < n; i++) out[i] = round((out[i] - min) / span, ELEVATION_DECIMALS)
  return out
}

/** Sea level as a height percentile, so `waterPct` of the cells end up under water. */
export function seaLevelFor(elevation: Float32Array, waterPct: number): number {
  const s = Float32Array.from(elevation).sort()
  const i = Math.min(s.length - 1, Math.max(0, Math.round((waterPct / 100) * (s.length - 1))))
  return s[i]
}
