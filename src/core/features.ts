// Climate, biomes, lakes and rivers, all derived from elevation (+ seed for the moisture noise).
// Brushes re-run deriveFeatures() after an elevation edit; hand-painted biomes (biomeOverride) are applied here,
// so generate, import and edits all agree.
import { createNoise2D } from 'simplex-noise'
import { Biome, classify, CLASSIC_BIOMES, FANTASY_BIOMES, FANTASY_HOSTS, NO_BIOME, relAltitude, resolveBiome } from './biomes'
import { MinHeap } from './heap'
import { DEFAULT_SIZE } from './mapSize'
import { clamp01 } from './math'
import { getMesh } from './mesh'
import { rngFor } from './rng'
import { round, type ClimateMode, type River, type World, type WorldTemplate } from './world'

export type TerrainInput = Pick<World, 'seed' | 'width' | 'height' | 'seaLevel' | 'points' | 'elevation'> &
  Partial<Pick<World, 'biomeOverride'>> & {
    /** Land biomes generation may use (GenParams.biomes); absent = the classic ones, as maps before fantasy biomes. */
    biomes?: readonly Biome[]
    /** Tipo de mundo; 'inland' não cria oceano nas bordas e drena rios pelas bordas/lagos. */
    template?: WorldTemplate
    /** Clima latitudinal; ausente = 'northCold'. */
    climate?: ClimateMode
  }

export interface Features {
  biome: Uint8Array
  rivers: River[]
}

const EPS = 1e-5 // minimum drop per cell in filled depressions, so every land cell drains somewhere
const LAKE_MIN_DEPTH = 0.008
const LAKE_MIN_CELLS = 3
/** Patch noise (0..1) above this turns a host cell into its fantasy biome: a few blobs per map. */
const PATCH_MIN = 0.72

export function deriveFeatures(t: TerrainInput): Features {
  const { nOff, nIdx, n, delaunay, isHull } = getMesh(t)
  const { elevation: elev, seaLevel } = t
  const neighbors = (i: number) => nIdx.subarray(nOff[i], nOff[i + 1])

  // 1. Ocean = below-sea water connected to the map edge. Enclosed below-sea basins become lakes later.
  // No modo 'inland', não existe oceano nas bordas: água abaixo de seaLevel vira lagos internos.
  const inland = t.template === 'inland'
  const ocean = new Uint8Array(n)
  const queue: number[] = []
  if (!inland) {
    for (const i of delaunay.hull) {
      if (elev[i] < seaLevel && !ocean[i]) {
        ocean[i] = 1
        queue.push(i)
      }
    }
    for (let q = 0; q < queue.length; q++) {
      for (const j of neighbors(queue[q])) {
        if (!ocean[j] && elev[j] < seaLevel) {
          ocean[j] = 1
          queue.push(j)
        }
      }
    }
  }
  const hasOcean = queue.length > 0

  // 2. Priority-flood from the ocean (or from the map border when there is no ocean): fills depressions and gives each land cell a downstream neighbor.
  const filled = Float64Array.from(elev)
  const down = new Int32Array(n).fill(-1)
  const done = new Uint8Array(n)
  const heap = new MinHeap()
  if (hasOcean) {
    for (let i = 0; i < n; i++) {
      if (ocean[i]) {
        done[i] = 1
        heap.push(i, elev[i])
      }
    }
  } else {
    for (let i = 0; i < n; i++) {
      if (isHull[i]) {
        done[i] = 1
        heap.push(i, elev[i])
      }
    }
  }
  const order: number[] = [] // land cells from lowest to highest filled level
  while (heap.size) {
    const i = heap.pop()
    if (!ocean[i]) order.push(i)
    for (const j of neighbors(i)) {
      if (done[j]) continue
      done[j] = 1
      filled[j] = Math.max(elev[j], filled[i] + EPS)
      down[j] = i
      heap.push(j, filled[j])
    }
  }

  // 3. Lakes: deep enough filled depressions (and, sem oceano, bacias abaixo de seaLevel), ignoring tiny puddles.
  // Células da borda do mapa nunca viram lago em mapas sem oceano, mantendo as 4 bordas secas.
  const lake = new Uint8Array(n)
  const seen = new Uint8Array(n)
  const isLakeCandidate = (c: number) =>
    !ocean[c] && (hasOcean ? filled[c] - elev[c] >= LAKE_MIN_DEPTH : !isHull[c] && (elev[c] < seaLevel || filled[c] - elev[c] >= 0.06))
  for (let s = 0; s < n; s++) {
    if (seen[s] || !isLakeCandidate(s)) continue
    const comp = [s]
    seen[s] = 1
    for (let q = 0; q < comp.length; q++) {
      for (const j of neighbors(comp[q])) {
        if (!seen[j] && isLakeCandidate(j)) {
          seen[j] = 1
          comp.push(j)
        }
      }
    }
    if (comp.length >= LAKE_MIN_CELLS) for (const c of comp) lake[c] = 1
  }

  // 4. Distance to the ocean (or lakes when inland) in cells (BFS), used for moisture.
  const dist = new Float32Array(n).fill(Infinity)
  const bfs: number[] = []
  const waterSource = hasOcean ? ocean : lake
  for (let i = 0; i < n; i++) {
    if (waterSource[i]) {
      dist[i] = 0
      bfs.push(i)
    }
  }
  if (bfs.length) {
    for (let q = 0; q < bfs.length; q++) {
      const i = bfs[q]
      for (const j of neighbors(i)) {
        if (dist[j] === Infinity) {
          dist[j] = dist[i] + 1
          bfs.push(j)
        }
      }
    }
  } else {
    // Mapa regional sem lagos: baseline moderada para evitar desertificação global.
    dist.fill(10)
  }

  // 5. Climate and biomes.
  const climate = t.climate ?? 'northCold'
  const noise = createNoise2D(rngFor(t.seed, 'moisture'))
  const allowed = t.biomes ?? CLASSIC_BIOMES
  const fantasy = FANTASY_BIOMES.filter((f) => allowed.includes(f))
  // Its own stream, so the moisture/temperature noise (and so every classic biome) is unchanged.
  const patchNoise = createNoise2D(rngFor(t.seed, 'fantasy'))
  const aspect = t.width / t.height
  // Each fantasy biome samples its own region of the noise (offset by its index), so patches don't coincide.
  const inPatch = (k: number, u: number, v: number) =>
    (patchNoise(u * aspect * 6 + 100 * k, v * 6) * 0.7 + patchNoise(u * aspect * 14 + 100 * k, v * 14 + 37) * 0.3 + 1) / 2 > PATCH_MIN
  const biome = new Uint8Array(n)
  const moisture = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    if (ocean[i]) continue // Biome.Ocean is 0
    if (lake[i]) {
      biome[i] = Biome.Lake
      continue
    }
    const u = t.points[2 * i] / t.width
    const v = t.points[2 * i + 1] / t.height
    const relAlt = relAltitude(elev[i], seaLevel)
    const wet = (noise(u * 3, v * 3) * 0.6 + noise(u * 7, v * 7) * 0.4 + 1) / 2
    moisture[i] = clamp01(0.55 * wet + 0.45 * Math.exp(-dist[i] / 10))
    const latTemp =
      climate === 'southCold'
        ? 0.1 + 0.85 * (1 - v)
        : climate === 'equatorial'
          ? 0.1 + 0.85 * (1 - Math.abs(2 * v - 1))
          : climate === 'temperate'
            ? 0.55
            : 0.1 + 0.85 * v
    const temp = clamp01(latTemp - 0.55 * relAlt + noise(u * 2 + 50, v * 2) * 0.08)
    // A painted biome wins on land; water from the relief (handled above) always wins over paint.
    const painted = t.biomeOverride?.[i] ?? NO_BIOME
    if (painted !== NO_BIOME) {
      biome[i] = painted
      continue
    }
    const raw = classify(temp, moisture[i], relAlt)
    const patch = fantasy.find((f) => FANTASY_HOSTS[f].includes(raw) && inPatch(FANTASY_BIOMES.indexOf(f), u, v))
    biome[i] = patch ?? resolveBiome(raw, allowed)
  }

  // 6. Flow accumulation, highest cells first; rain is heavier where it's wet.
  const flow = new Float64Array(n)
  for (let k = order.length - 1; k >= 0; k--) {
    const i = order[k]
    flow[i] += 0.5 + moisture[i]
    if (down[i] >= 0) flow[down[i]] += flow[i]
  }

  // Rivers drain a share of the land as it would be on a Médio map, so a bigger map gets more of them, not bigger ones.
  const landAtMedio = (order.length * DEFAULT_SIZE.width * DEFAULT_SIZE.height) / (t.width * t.height)
  return { biome, rivers: traceRivers(n, landAtMedio, ocean, lake, down, flow) }
}

/**
 * Rivers run from source to mouth; the last cell is where it ends (ocean, lake, border when inland, or the river it joins).
 * Each river follows the biggest upstream branch, so main stems stay in one piece and tributaries join them.
 */
function traceRivers(n: number, landCount: number, ocean: Uint8Array, lake: Uint8Array, down: Int32Array, flow: Float64Array): River[] {
  const threshold = Math.max(12, landCount * 0.006)
  const isRiver = (i: number) => !ocean[i] && !lake[i] && flow[i] >= threshold
  const ups: number[][] = Array.from({ length: n }, () => [])
  const starts: [number, number][] = [] // [first river cell, where it ends (-1 = sai pela borda)]
  for (let i = 0; i < n; i++) {
    if (!isRiver(i)) continue
    const d = down[i]
    if (d >= 0 && isRiver(d)) ups[d].push(i)
    else starts.push([i, d]) // mouth into ocean/lake, or exits map border (-1)
  }
  // Biggest rivers first, so output order is stable and meaningful.
  starts.sort((a, b) => flow[b[0]] - flow[a[0]] || a[0] - b[0])

  const rivers: River[] = []
  // starts grows as tributaries are found; walk it as a queue.
  for (let s = 0; s < starts.length; s++) {
    const [mouth, end] = starts[s]
    const path = end >= 0 ? [end, mouth] : [mouth]
    for (let cur = mouth; ups[cur].length; ) {
      const [main, ...rest] = [...ups[cur]].sort((a, b) => flow[b] - flow[a] || a - b)
      for (const r of rest) starts.push([r, cur])
      path.push(main)
      cur = main
    }
    if (path.length < 3) continue
    path.reverse()
    const flows = path.map((c) => flow[c])
    // A water cell's flow is the whole basin's; the river's width at its mouth is the last land cell's.
    if (end >= 0 && (ocean[end] || lake[end])) flows[flows.length - 1] = flows[flows.length - 2]
    rivers.push({ id: rivers.length + 1, cells: path, flow: flows.map((f) => round(f, 2)), auto: true })
  }
  return rivers
}
