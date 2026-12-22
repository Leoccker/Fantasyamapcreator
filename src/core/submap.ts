// Motor puro e determinístico de geração de submapa regional a partir de um recorte ou reino do mapa pai.
// Zero DOM, zero I/O, mantém o World pai imutável e preserva continuidade de relevo, hidrologia, biomas, reinos, rios, rotas e marcadores.
import { createNoise2D } from 'simplex-noise'
import { isWaterBiome, NO_BIOME } from './biomes'
import { deriveBasinsAndDist, deriveHydrology, type Basins, type Hydrology } from './features'
import { jitteredPoints } from './generate'
import { clampCropRect, kingdomBounds, neighborMajority, type CropRect } from './kingdoms'
import { DEFAULT_SIZE, sizeById, type SizeId } from './mapSize'
import { clamp, clamp01, smoothstep } from './math'
import { getMesh, isLand, type Mesh } from './mesh'
import { generatePlaces } from './places'
import { clipPolylineToRect, normalizeFlatPoints } from './polyline'
import { findCorridorRiverLeg, findRiverLeg, resolveCoastalWaterCell, riverPolyline, stitchRiverCells } from './rivers'
import { rngFor } from './rng'
import { niceKm } from './scale'
import { SETTINGS_LIMITS } from './settings'
import { pointInShape, shapeCells } from './shape'
import { childOutline, fitShape, kingdomShape, pruneToShape } from './submapShape'
import {
  ELEVATION_DECIMALS,
  LIMITS,
  MAX_BORDER_RUNS,
  POINT_DECIMALS,
  round,
  TEXT_LIMITS,
  WORLD_VERSION,
  type BorderLakeRun,
  type BorderOceanRun,
  type BorderSide,
  type GenParams,
  type Label,
  type Marker,
  type River,
  type Route,
  type State,
  type SubmapRegion,
  type SubmapShape,
  type World,
  type WorldTemplate,
} from './world'

export class SubmapError extends Error {
  name = 'SubmapError'
}

export interface SubmapOptions {
  crop?: CropRect
  kingdomId?: number
  /** Forma livre: vértices planos [x0, y0, ...] em coordenadas do pai; fecha sozinho. */
  polygon?: readonly number[]
  /** Só com `kingdomId`: contorna as fronteiras do reino em vez de recortar um retângulo. */
  followBorder?: boolean
  margin?: number
  size?: SizeId
  /** Intensidade de refinamento costeiro e micro-relevo em 0..1 (padrão: 0.65). 0 = interpolação fiel ao pai sem warp. */
  detail?: number
  generateTributaries?: boolean
  generateLocalPlaces?: boolean
  title?: string
  seed?: string
}

export interface SubmapLayout {
  crop: CropRect
  width: number
  height: number
  cellCount: number
  scale: number
  kmPerUnit: number
  gridKm: number
  widthKm: number
  heightKm: number
}

const LAKE_LEVEL_MERGE_EPS = 0.004

/**
 * Valida e ajusta o retângulo de recorte aos limites [0, width] × [0, height],
 * garantindo lado mínimo (>= 32, ou menor se o mapa for menor) e proporção <= 4:1.
 */
export function clampSubmapCrop(parent: Pick<World, 'width' | 'height'>, crop: CropRect): CropRect {
  return clampCropRect(
    crop,
    { minX: 0, minY: 0, maxX: parent.width, maxY: parent.height },
    { makeError: (msg) => new SubmapError(msg) },
  )
}

/** Bem além de qualquer folha; valores maiores estourariam na escala e gerariam um JSON inválido. */
const MAX_POLYGON_COORD = 1e7

export type SubmapSource = Pick<SubmapOptions, 'crop' | 'kingdomId' | 'polygon' | 'followBorder' | 'margin'>

/**
 * Resolve o recorte (e a forma, em coordenadas do pai) a partir de `crop`, `kingdomId` ou `polygon`
 * (mutuamente exclusivos).
 */
export function resolveSubmapArea(parent: World, opts: SubmapSource): { crop: CropRect; shape?: SubmapShape } {
  const sources = [opts.crop, opts.kingdomId, opts.polygon].filter((v) => v !== undefined).length
  if (sources > 1) {
    throw new SubmapError('Informe apenas crop ou kingdomId, não ambos ao mesmo tempo (polygon também é exclusivo).')
  }
  if (sources === 0) {
    throw new SubmapError('Informe crop ou kingdomId (ou polygon) para gerar um submapa.')
  }
  if (opts.followBorder && opts.kingdomId === undefined) {
    throw new SubmapError('followBorder só vale junto de kingdomId.')
  }
  if (opts.margin !== undefined && (!Number.isFinite(opts.margin) || opts.margin < 0)) {
    throw new SubmapError('Margem inválida: use um número finito maior ou igual a 0.')
  }

  let rect = opts.crop
  let shape: SubmapShape | undefined
  if (opts.kingdomId !== undefined) {
    try {
      // Também valida o reino e o território quando só o contorno interessa.
      rect = kingdomBounds(parent, opts.kingdomId, opts.margin ?? 0.1)
    } catch (err) {
      throw new SubmapError(err instanceof Error ? err.message : 'Reino inválido para submapa.')
    }
    if (opts.followBorder) shape = kingdomShape(parent, opts.kingdomId)
  } else if (opts.polygon !== undefined) {
    const p = opts.polygon
    if (p.length < 6 || p.length % 2 !== 0 || !p.every((v) => Math.abs(v) <= MAX_POLYGON_COORD)) {
      throw new SubmapError('Forma inválida: informe ao menos 3 vértices x,y com coordenadas válidas.')
    }
    shape = fitShape([[...p]])
  }

  // Os vértices não são presos ao mapa (entortaria as arestas); só o recorte é.
  if (shape) {
    let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity]
    for (const ring of shape) {
      for (let i = 0; i < ring.length; i += 2) {
        minX = Math.min(minX, ring[i])
        maxX = Math.max(maxX, ring[i])
        minY = Math.min(minY, ring[i + 1])
        maxY = Math.max(maxY, ring[i + 1])
      }
    }
    const pad = (opts.margin ?? 0.05) * Math.max(maxX - minX, maxY - minY)
    rect = { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad }
  }
  return { crop: clampSubmapCrop(parent, rect!), ...(shape ? { shape } : {}) }
}

export const resolveSubmapCrop = (parent: World, opts: SubmapSource): CropRect => resolveSubmapArea(parent, opts).crop

/** Calcula dimensões, contagem de células e escala física do submapa preservando a proporção do recorte. */
export function computeSubmapLayout(parent: World, crop: CropRect, size: SizeId = 'medium'): SubmapLayout {
  const c = clampSubmapCrop(parent, crop)
  const cropW = c.maxX - c.minX
  const cropH = c.maxY - c.minY
  const longSide = sizeById(size).width

  let width: number
  let height: number
  if (cropW >= cropH) {
    width = longSide
    height = Math.max(100, Math.round((longSide * cropH) / cropW))
  } else {
    height = longSide
    width = Math.max(100, Math.round((longSide * cropW) / cropH))
  }

  const cellCount = clamp(Math.round((width * height) / 200 / 100) * 100, LIMITS.cellCount[0], LIMITS.cellCount[1])
  const scale = width / cropW
  const kmPerUnit = round(clamp((cropW * parent.settings.kmPerUnit) / width, ...SETTINGS_LIMITS.kmPerUnit), 4)
  const scaleRatio = kmPerUnit / parent.settings.kmPerUnit
  const rawGridKm = parent.settings.gridKm * scaleRatio
  const gridKm = round(clamp(niceKm(rawGridKm * 1.25) || rawGridKm, ...SETTINGS_LIMITS.gridKm), 4)
  const widthKm = round(width * kmPerUnit, 2)
  const heightKm = round(height * kmPerUnit, 2)

  return { crop: c, width, height, cellCount, scale, kmPerUnit, gridKm, widthKm, heightKm }
}

/** Hash determinístico FNV-1a 32-bit em 6 dígitos hexadecimais. */
function hash6(input: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(16).padStart(8, '0').slice(0, 6)
}

function makeSubmapSeed(parent: World, crop: CropRect, size: SizeId, detail: number, explicit?: string, shape?: SubmapShape): string {
  if (explicit !== undefined) {
    const trimmed = explicit.trim().slice(0, 200)
    if (trimmed.length > 0) return trimmed
  }
  const base = parent.seed.replace(/-sub-[0-9a-f]{6}$/i, '').slice(0, 189) || 'submap'
  const sig = `${parent.seed}|${round(crop.minX, 2)}|${round(crop.minY, 2)}|${round(crop.maxX, 2)}|${round(crop.maxY, 2)}|${size}|${round(detail, 3)}`
  // A forma só entra quando existe, para não mudar as seeds dos submapas retangulares.
  const shapeSig = shape ? `|${JSON.stringify(shape.map((ring) => ring.map((v) => round(v, 2))))}` : ''
  return `${base}-sub-${hash6(sig + shapeSig)}`
}

interface VertTriIndex {
  off: Int32Array
  idx: Int32Array
}

/** Constrói índice CSR de triângulos Delaunay incidentes a cada vértice. */
function buildVertTriIndex(n: number, triangles: ArrayLike<number>): VertTriIndex {
  const counts = new Int32Array(n)
  for (let i = 0; i < triangles.length; i++) counts[triangles[i]]++
  const off = new Int32Array(n + 1)
  for (let i = 0; i < n; i++) off[i + 1] = off[i] + counts[i]
  const cursor = Int32Array.from(off)
  const idx = new Int32Array(triangles.length)
  for (let t = 0; t < triangles.length; t += 3) {
    const tri = (t / 3) | 0
    idx[cursor[triangles[t]]++] = tri
    idx[cursor[triangles[t + 1]]++] = tri
    idx[cursor[triangles[t + 2]]++] = tri
  }
  return { off, idx }
}

/** Interpola elevação baricentricamente no triângulo Delaunay contendo `(x, y)` (fallback IDW fora do fecho convexo). */
function sampleElevationBary(
  points: Float32Array,
  elevation: Float32Array,
  mesh: Mesh,
  triIdx: VertTriIndex,
  x: number,
  y: number,
  nearest: number,
): number {
  const tris = mesh.delaunay.triangles
  for (let k = triIdx.off[nearest]; k < triIdx.off[nearest + 1]; k++) {
    const t = triIdx.idx[k] * 3
    const a = tris[t]
    const b = tris[t + 1]
    const c = tris[t + 2]
    const ax = points[2 * a]
    const ay = points[2 * a + 1]
    const bx = points[2 * b]
    const by = points[2 * b + 1]
    const cx = points[2 * c]
    const cy = points[2 * c + 1]
    const denom = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy)
    if (Math.abs(denom) < 1e-12) continue
    const l0 = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / denom
    const l1 = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / denom
    const l2 = 1 - l0 - l1
    if (l0 >= -1e-5 && l1 >= -1e-5 && l2 >= -1e-5) {
      const w0 = Math.max(0, l0)
      const w1 = Math.max(0, l1)
      const w2 = Math.max(0, l2)
      const sum = w0 + w1 + w2 || 1
      return (w0 * elevation[a] + w1 * elevation[b] + w2 * elevation[c]) / sum
    }
  }

  // Fallback IDW nos vizinhos fora do fecho convexo.
  let num = 0
  let den = 0
  const check = (v: number) => {
    const d2 = (points[2 * v] - x) ** 2 + (points[2 * v + 1] - y) ** 2
    if (d2 < 1e-9) return elevation[v]
    const w = 1 / d2
    num += w * elevation[v]
    den += w
    return null
  }
  const exact0 = check(nearest)
  if (exact0 !== null) return exact0
  for (let e = mesh.nOff[nearest]; e < mesh.nOff[nearest + 1]; e++) {
    const exact = check(mesh.nIdx[e])
    if (exact !== null) return exact
  }
  return den > 0 ? num / den : elevation[nearest]
}

/** Extrai trechos contínuos de oceano e lago nas 4 bordas do recorte do mapa pai. */
function extractBorderEdges(
  parent: World,
  parentMesh: Mesh,
  ocean: Uint8Array,
  lake: Uint8Array,
  filled: Float64Array,
  crop: CropRect,
  parentSpacing: number,
): { oceanEdges: BorderOceanRun[]; lakeEdges: BorderLakeRun[] } {
  const oceanEdges: BorderOceanRun[] = []
  const lakeEdges: BorderLakeRun[] = []
  const sides: BorderSide[] = ['n', 's', 'w', 'e']

  for (const side of sides) {
    const sideLen = side === 'n' || side === 's' ? crop.maxX - crop.minX : crop.maxY - crop.minY
    const samples = clamp(Math.ceil(sideLen / Math.max(1, parentSpacing * 0.4)), 24, 200)
    let curOcean: BorderOceanRun | null = null
    let curLake: BorderLakeRun | null = null

    const flushOcean = () => {
      if (curOcean && oceanEdges.length < MAX_BORDER_RUNS) oceanEdges.push(curOcean)
      curOcean = null
    }
    const flushLake = () => {
      if (curLake && lakeEdges.length < MAX_BORDER_RUNS) lakeEdges.push(curLake)
      curLake = null
    }

    for (let k = 0; k < samples; k++) {
      const from = k / samples
      const to = (k + 1) / samples
      const mid = (from + to) / 2
      let px: number
      let py: number
      if (side === 'n') {
        px = crop.minX + mid * (crop.maxX - crop.minX)
        py = crop.minY
      } else if (side === 's') {
        px = crop.minX + mid * (crop.maxX - crop.minX)
        py = crop.maxY
      } else if (side === 'w') {
        px = crop.minX
        py = crop.minY + mid * (crop.maxY - crop.minY)
      } else {
        px = crop.maxX
        py = crop.minY + mid * (crop.maxY - crop.minY)
      }

      const c = parentMesh.delaunay.find(px, py)
      if (ocean[c] === 1) {
        flushLake()
        if (curOcean) curOcean.to = to
        else curOcean = { side, from, to }
      } else if (lake[c] === 1) {
        flushOcean()
        const level = clamp01(Math.max(parent.seaLevel, filled[c]))
        if (curLake && Math.abs(curLake.level - level) <= LAKE_LEVEL_MERGE_EPS) {
          curLake.to = to
          if (level > curLake.level) curLake.level = level
        } else {
          flushLake()
          curLake = { side, from, to, level }
        }
      } else {
        flushOcean()
        flushLake()
      }
    }
    flushOcean()
    flushLake()
  }

  return { oceanEdges, lakeEdges }
}

/** BFS limitada (até `maxRings`) procurando uma célula compatível com o predicado `accept`. */
function findNearbyCell(
  points: Float32Array,
  mesh: Mesh,
  startCell: number,
  targetX: number,
  targetY: number,
  maxRings: number,
  accept: (c: number) => boolean,
): number {
  if (accept(startCell)) return startCell
  const seen = new Set<number>([startCell])
  let frontier = [startCell]
  for (let ring = 0; ring < maxRings && frontier.length > 0; ring++) {
    const next: number[] = []
    let best = -1
    let bestDSq = Infinity
    for (const u of frontier) {
      for (let e = mesh.nOff[u]; e < mesh.nOff[u + 1]; e++) {
        const v = mesh.nIdx[e]
        if (seen.has(v)) continue
        seen.add(v)
        if (accept(v)) {
          const dSq = (points[2 * v] - targetX) ** 2 + (points[2 * v + 1] - targetY) ** 2
          if (dSq < bestDSq || (dSq === bestDSq && v < best)) {
            best = v
            bestDSq = dSq
          }
        } else {
          next.push(v)
        }
      }
    }
    if (best >= 0) return best
    frontier = next
  }
  return -1
}

function isCoastalLand(biome: Uint8Array, mesh: Mesh, c: number): boolean {
  if (isWaterBiome(biome[c])) return false
  for (let e = mesh.nOff[c]; e < mesh.nOff[c + 1]; e++) {
    if (isWaterBiome(biome[mesh.nIdx[e]])) return true
  }
  return false
}

/** Interpola valores escalares ao longo de uma lista de células proporcionalmente à distância acumulada. */
function interpolateFlowAlongCells(points: Float32Array, cells: readonly number[], startVal: number, endVal: number): number[] {
  const n = cells.length
  if (n === 0) return []
  if (n === 1) return [round(Math.max(0, startVal), 2)]
  const cum: number[] = [0]
  for (let i = 1; i < n; i++) {
    const a = cells[i - 1]
    const b = cells[i]
    cum.push(cum[i - 1] + Math.hypot(points[2 * b] - points[2 * a], points[2 * b + 1] - points[2 * a + 1]))
  }
  const total = cum[n - 1] || 1
  return cum.map((d) => round(Math.max(0, startVal + (endVal - startVal) * (d / total)), 2))
}

/** Compõe recursivamente o `SubmapRegion` do filho a partir do pai e das bacias calculadas. */
function composeSubmapRegion(
  parent: World,
  parentMesh: Mesh,
  parentBasins: Basins,
  crop: CropRect,
  parentSpacing: number,
  childSpacingInParent: number,
): SubmapRegion {
  const pr = parent.params.region
  const u0 = clamp01(pr ? pr.u0 + (crop.minX / parent.width) * (pr.u1 - pr.u0) : crop.minX / parent.width)
  const v0 = clamp01(pr ? pr.v0 + (crop.minY / parent.height) * (pr.v1 - pr.v0) : crop.minY / parent.height)
  const u1 = clamp01(pr ? pr.u0 + (crop.maxX / parent.width) * (pr.u1 - pr.u0) : crop.maxX / parent.width)
  const v1 = clamp01(pr ? pr.v0 + (crop.maxY / parent.height) * (pr.v1 - pr.v0) : crop.maxY / parent.height)
  const safeU1 = u1 > u0 ? u1 : Math.min(1, u0 + 1e-6)
  const safeV1 = v1 > v0 ? v1 : Math.min(1, v0 + 1e-6)
  const safeU0 = safeU1 > u0 ? u0 : Math.max(0, safeU1 - 1e-6)
  const safeV0 = safeV1 > v0 ? v0 : Math.max(0, safeV1 - 1e-6)

  const sampleDist = (px: number, py: number) => {
    const c = parentMesh.delaunay.find(px, py)
    const d = parentBasins.dist[c]
    return Number.isFinite(d) && d >= 0 ? d : 10
  }
  const borderDist: [number, number, number, number] = [
    sampleDist(crop.minX, crop.minY),
    sampleDist(crop.maxX, crop.minY),
    sampleDist(crop.minX, crop.maxY),
    sampleDist(crop.maxX, crop.maxY),
  ]
  const { oceanEdges, lakeEdges } = extractBorderEdges(
    parent,
    parentMesh,
    parentBasins.ocean,
    parentBasins.lake,
    parentBasins.filled,
    crop,
    parentSpacing,
  )
  const cellScale = (pr?.cellScale ?? 1) * (childSpacingInParent / Math.max(1e-6, parentSpacing))
  const rawRootSeed = (pr?.rootSeed ?? parent.seed).slice(0, 200)
  const rootSeed = rawRootSeed.length ? rawRootSeed : 'submap'

  return {
    u0: safeU0,
    v0: safeV0,
    u1: safeU1,
    v1: safeV1,
    rootSeed,
    rootAspect: pr?.rootAspect ?? parent.width / parent.height,
    borderDist,
    cellScale,
    oceanEdges,
    lakeEdges,
  }
}

/** Interpola relevo do pai com domain warp amortecido perto de marcadores e micro-fBm amortecido na costa. */
function refineTerrain(
  parent: World,
  parentMesh: Mesh,
  triIdx: VertTriIndex,
  childPoints: Float32Array,
  layout: SubmapLayout,
  seed: string,
  detail: number,
  parentSpacing: number,
  childSpacingInParent: number,
): { childElevation: Float32Array; parentSample: Int32Array } {
  const { crop } = layout
  const cropW = crop.maxX - crop.minX
  const cropH = crop.maxY - crop.minY
  const childN = childPoints.length / 2

  const markerPad = parentSpacing * 1.2
  const nearMarkers: { x: number; y: number }[] = []
  for (const m of parent.markers) {
    if (m.x >= crop.minX - markerPad && m.x <= crop.maxX + markerPad && m.y >= crop.minY - markerPad && m.y <= crop.maxY + markerPad) {
      nearMarkers.push({ x: m.x, y: m.y })
    }
  }
  const dampRadius = 0.85 * parentSpacing
  const dampRadiusSq = dampRadius * dampRadius
  const alphaZ = clamp(0.45 + 0.55 * (1 - Math.min(1, childSpacingInParent / Math.max(1e-6, parentSpacing))), 0.35, 1)
  const warpAmp = detail * alphaZ * 0.35 * parentSpacing
  const warpNoise = createNoise2D(rngFor(seed, 'submap-warp'))
  const detailNoise = createNoise2D(rngFor(seed, 'submap-detail'))
  const fWarp = 1 / Math.max(1, parentSpacing * 1.4)
  const fDetail = 1 / Math.max(1, parentSpacing * 0.85)

  const childElevation = new Float32Array(childN)
  const parentSample = new Int32Array(childN)

  for (let i = 0; i < childN; i++) {
    const px = crop.minX + (childPoints[2 * i] / layout.width) * cropW
    const py = crop.minY + (childPoints[2 * i + 1] / layout.height) * cropH

    let markerDamp = 1
    if (detail > 0 && nearMarkers.length > 0 && dampRadius > 0) {
      let minDSq = dampRadiusSq
      for (let k = 0; k < nearMarkers.length; k++) {
        const dx = nearMarkers[k].x - px
        const dy = nearMarkers[k].y - py
        const dSq = dx * dx + dy * dy
        if (dSq < minDSq) minDSq = dSq
      }
      markerDamp = smoothstep(0, dampRadius, Math.sqrt(minDSq))
    }

    let wx = px
    let wy = py
    if (detail > 0 && warpAmp > 0 && markerDamp > 0) {
      const amp = warpAmp * markerDamp
      const dx =
        warpNoise(px * fWarp, py * fWarp) * 0.6 +
        warpNoise(px * fWarp * 2 + 17, py * fWarp * 2 + 3) * 0.3 +
        warpNoise(px * fWarp * 4 + 41, py * fWarp * 4 + 19) * 0.1
      const dy =
        warpNoise(px * fWarp + 73, py * fWarp + 29) * 0.6 +
        warpNoise(px * fWarp * 2 + 97, py * fWarp * 2 + 53) * 0.3 +
        warpNoise(px * fWarp * 4 + 131, py * fWarp * 4 + 89) * 0.1
      wx = clamp(px + dx * amp, 0, parent.width)
      wy = clamp(py + dy * amp, 0, parent.height)
    }

    const nearest = parentMesh.delaunay.find(wx, wy)
    parentSample[i] = nearest
    const baseElev = sampleElevationBary(parent.points, parent.elevation, parentMesh, triIdx, wx, wy, nearest)

    let elev = baseElev
    if (detail > 0) {
      const micro =
        detailNoise(px * fDetail, py * fDetail) * 0.55 +
        detailNoise(px * fDetail * 2 + 23, py * fDetail * 2 + 11) * 0.3 +
        detailNoise(px * fDetail * 4 + 59, py * fDetail * 4 + 37) * 0.15
      const coastDamp = smoothstep(0.015, 0.09, Math.abs(baseElev - parent.seaLevel))
      elev = baseElev + micro * 0.045 * detail * coastDamp
    }
    childElevation[i] = round(clamp01(elev), ELEVATION_DECIMALS)
  }

  return { childElevation, parentSample }
}

/** Transfere território de reinos com 1 passada de limpeza de células isoladas. */
function transferKingdoms(
  parent: World,
  parentMesh: Mesh,
  childMesh: Mesh,
  childBiome: Uint8Array,
  parentSample: Int32Array,
): { stateId: Uint16Array; presentStates: Set<number> } {
  const childN = childBiome.length
  const childStateId = new Uint16Array(childN)
  for (let i = 0; i < childN; i++) {
    if (isWaterBiome(childBiome[i])) continue
    const pc = parentSample[i]
    let sid = parent.stateId[pc]
    if (sid === 0 && isWaterBiome(parent.biome[pc])) {
      let bestD = Infinity
      for (let e = parentMesh.nOff[pc]; e < parentMesh.nOff[pc + 1]; e++) {
        const nb = parentMesh.nIdx[e]
        if (isWaterBiome(parent.biome[nb])) continue
        const s = parent.stateId[nb]
        if (s > 0) {
          const d = (parent.points[2 * nb] - parent.points[2 * pc]) ** 2 + (parent.points[2 * nb + 1] - parent.points[2 * pc + 1]) ** 2
          if (d < bestD) {
            bestD = d
            sid = s
          }
        }
      }
    }
    childStateId[i] = sid
  }

  // Limpeza de célula isolada em 1 passada usando leitura do buffer anterior.
  const cleanedStateId = Uint16Array.from(childStateId)
  const presentStates = new Set<number>()
  for (let i = 0; i < childN; i++) {
    const s = childStateId[i]
    if (s === 0 || isWaterBiome(childBiome[i])) continue
    let same = 0
    for (let e = childMesh.nOff[i]; e < childMesh.nOff[i + 1]; e++) {
      if (childStateId[childMesh.nIdx[e]] === s) {
        same++
        break
      }
    }
    if (same === 0) {
      const maj = neighborMajority(childStateId, childMesh, i)
      if (maj > 0) cleanedStateId[i] = maj
    }
    presentStates.add(cleanedStateId[i])
  }

  return { stateId: cleanedStateId, presentStates }
}

/** Transfere marcadores (com snap BFS curto se terra/água ou costa mudou) e rótulos escalados. */
function transferMarkersAndLabels(
  parent: World,
  parentMesh: Mesh,
  childMesh: Mesh,
  childPoints: Float32Array,
  childBiome: Uint8Array,
  layout: SubmapLayout,
  toChildX: (px: number) => number,
  toChildY: (py: number) => number,
  outline: SubmapShape[] | undefined,
): { markers: Marker[]; labels: Label[]; keptMarkerIds: Set<number>; nextId: number; bumpId: (id: number) => void } {
  const { crop } = layout
  const markers: Marker[] = []
  const keptMarkerIds = new Set<number>()
  let nextId = parent.nextId
  const bumpId = (id: number) => {
    if (id >= nextId) nextId = id + 1
  }

  const place = (x: number, y: number) => ({
    x: round(clamp(x, 0, layout.width), POINT_DECIMALS),
    y: round(clamp(y, 0, layout.height), POINT_DECIMALS),
  })
  const inShape = (p: { x: number; y: number }) => pointInShape(outline, p.x, p.y)

  for (const m of parent.markers) {
    if (m.x < crop.minX || m.x > crop.maxX || m.y < crop.minY || m.y > crop.maxY) continue
    // Quem decide se o marcador está na forma é a posição original, não a ajustada à costa refinada.
    const original = place(toChildX(m.x), toChildY(m.y))
    if (!inShape(original)) continue
    const pc = parentMesh.delaunay.find(m.x, m.y)
    const parentLand = !isWaterBiome(parent.biome[pc])
    let cx = clamp(toChildX(m.x), 0, layout.width)
    let cy = clamp(toChildY(m.y), 0, layout.height)
    const c0 = childMesh.delaunay.find(cx, cy)
    const childLand = !isWaterBiome(childBiome[c0])

    if (m.kind === 'port' && parentLand) {
      if (!isCoastalLand(childBiome, childMesh, c0)) {
        let target = findNearbyCell(childPoints, childMesh, c0, cx, cy, 3, (c) => isCoastalLand(childBiome, childMesh, c))
        if (target < 0 && !childLand) {
          target = findNearbyCell(childPoints, childMesh, c0, cx, cy, 3, (c) => !isWaterBiome(childBiome[c]))
        }
        if (target >= 0) {
          cx = childPoints[2 * target]
          cy = childPoints[2 * target + 1]
        }
      }
    } else if (childLand !== parentLand) {
      const target = findNearbyCell(childPoints, childMesh, c0, cx, cy, 3, (c) => !isWaterBiome(childBiome[c]) === parentLand)
      if (target >= 0) {
        cx = childPoints[2 * target]
        cy = childPoints[2 * target + 1]
      }
    }

    const snapped = place(cx, cy)
    markers.push({ ...m, ...(inShape(snapped) ? snapped : original) })
    keptMarkerIds.add(m.id)
    bumpId(m.id)
  }

  const labelScale = Math.pow(Math.max(1, layout.scale), 0.25)
  const labels: Label[] = []
  for (const l of parent.labels) {
    if (l.x < crop.minX || l.x > crop.maxX || l.y < crop.minY || l.y > crop.maxY) continue
    labels.push({
      ...l,
      x: round(clamp(toChildX(l.x), 0, layout.width), POINT_DECIMALS),
      y: round(clamp(toChildY(l.y), 0, layout.height), POINT_DECIMALS),
      size: clamp(Math.round(l.size * labelScale), ...TEXT_LIMITS.labelSize),
    })
    bumpId(l.id)
  }

  return { markers, labels, keptMarkerIds, nextId, bumpId }
}

/** Transfere rotas recortadas com Liang–Barsky e reparo costeiro curto. */
function transferRoutes(
  parent: World,
  childMesh: Mesh,
  childPoints: Float32Array,
  childBiome: Uint8Array,
  layout: SubmapLayout,
  toChildX: (px: number) => number,
  toChildY: (py: number) => number,
  usedIds: Set<number>,
  initialNextId: number,
): { routes: Route[]; nextId: number } {
  const { crop } = layout
  let nextId = initialNextId
  const routes: Route[] = []

  const allocItemId = (preferred?: number): number => {
    if (preferred !== undefined && !usedIds.has(preferred)) {
      usedIds.add(preferred)
      if (preferred >= nextId) nextId = preferred + 1
      return preferred
    }
    while (usedIds.has(nextId)) nextId++
    const id = nextId++
    usedIds.add(id)
    return id
  }

  for (const r of parent.routes) {
    const clipped = clipPolylineToRect(r.points, crop.minX, crop.minY, crop.maxX, crop.maxY)
    const isSea = r.kind === 'sea'
    clipped.forEach((seg, idx) => {
      if (routes.length >= TEXT_LIMITS.routes) return
      const projected: number[] = new Array(seg.points.length)
      for (let i = 0; i < seg.points.length; i += 2) {
        let vx = toChildX(seg.points[i])
        let vy = toChildY(seg.points[i + 1])
        const c0 = childMesh.delaunay.find(clamp(vx, 0, layout.width), clamp(vy, 0, layout.height))
        const ok = isSea ? isWaterBiome(childBiome[c0]) : !isWaterBiome(childBiome[c0])
        if (!ok) {
          const snapped = findNearbyCell(
            childPoints,
            childMesh,
            c0,
            vx,
            vy,
            2,
            (c) => (isSea ? isWaterBiome(childBiome[c]) : !isWaterBiome(childBiome[c])),
          )
          if (snapped >= 0) {
            vx = childPoints[2 * snapped]
            vy = childPoints[2 * snapped + 1]
          }
        }
        projected[i] = vx
        projected[i + 1] = vy
      }
      const norm = normalizeFlatPoints(projected, layout.width, layout.height, TEXT_LIMITS.routePoints)
      if (!norm) return
      const id = allocItemId(idx === 0 ? r.id : undefined)
      routes.push({
        id,
        kind: r.kind,
        points: norm,
        ...(r.name === undefined ? {} : { name: r.name }),
        ...(r.auto ? { auto: true } : {}),
      })
    })
  }

  return { routes, nextId }
}

/**
 * Recorta e reconstrói rios herdados por corredor fluvial A*.
 * Nunca cria arestas desconexas: se nenhum caminho válido existir até a próxima âncora,
 * encerra o trecho conectado atual e inicia um novo trecho caso haja outra âncora em terra.
 */
function transferRivers(
  parent: World,
  parentMesh: Mesh,
  childMesh: Mesh,
  childPoints: Float32Array,
  childElevation: Float32Array,
  childBiome: Uint8Array,
  layout: SubmapLayout,
  childSpacing: number,
  toChildX: (px: number) => number,
  toChildY: (py: number) => number,
  allocRiverId: (preferred?: number) => number,
): { rivers: River[]; inheritedRiverCells: Set<number>; riverCellMaxFlow: Map<number, number> } {
  const { crop } = layout
  const riverView = {
    points: childPoints,
    elevation: childElevation,
    seaLevel: parent.seaLevel,
    biome: childBiome,
    width: layout.width,
    height: layout.height,
  }
  const rivers: River[] = []
  const inheritedRiverCells = new Set<number>()
  const riverCellMaxFlow = new Map<number, number>()

  for (const r of parent.rivers) {
    const poly = riverPolyline(parent, r, parentMesh)
    const ptCount = Math.floor(poly.length / 2)
    if (ptCount < 2) continue
    const flowValues: number[] = new Array(ptCount)
    for (let k = 0; k < ptCount; k++) {
      flowValues[k] = k < r.flow.length ? r.flow[k] : r.flow[r.flow.length - 1] ?? 1
    }
    const clipped = clipPolylineToRect(poly, crop.minX, crop.minY, crop.maxX, crop.maxY, flowValues)

    const rawWaypoints: { x: number; y: number }[] = []
    if (r.waypoints && r.waypoints.length >= 4) {
      for (let k = 0; k + 1 < r.waypoints.length; k += 2) {
        const wx = r.waypoints[k]
        const wy = r.waypoints[k + 1]
        if (wx >= crop.minX && wx <= crop.maxX && wy >= crop.minY && wy <= crop.maxY) {
          rawWaypoints.push({ x: toChildX(wx), y: toChildY(wy) })
        }
      }
    }

    const emittedForRiver: { id: number; cells: number[]; flow: number[] }[] = []
    for (const seg of clipped) {
      if (rivers.length + emittedForRiver.length >= TEXT_LIMITS.rivers) break
      const mPts = Math.floor(seg.points.length / 2)
      if (mPts < 2 || !seg.values) continue

      const anchors: { x: number; y: number; cell: number; flow: number }[] = []
      for (let k = 0; k < mPts; k++) {
        const ax = clamp(toChildX(seg.points[2 * k]), 0, layout.width)
        const ay = clamp(toChildY(seg.points[2 * k + 1]), 0, layout.height)
        const cell = childMesh.delaunay.find(ax, ay)
        anchors.push({ x: ax, y: ay, cell, flow: Math.max(0, seg.values[k]) })
      }

      let runIdx = 0
      while (runIdx < anchors.length && rivers.length + emittedForRiver.length < TEXT_LIMITS.rivers) {
        while (runIdx < anchors.length && !isLand(riverView, anchors[runIdx].cell)) runIdx++
        if (runIdx >= anchors.length) break

        const legs: number[][] = []
        const usedInRiver = new Set<number>()
        let prevAnchor = anchors[runIdx]
        let startFlow = prevAnchor.flow
        let endFlow = prevAnchor.flow
        let reachedMouth = false
        let k = runIdx + 1

        for (; k < anchors.length; k++) {
          const cur = anchors[k]
          let toCell = cur.cell
          if (!isLand(riverView, toCell)) {
            const coast = resolveCoastalWaterCell(riverView, childMesh, toCell)
            if (coast < 0) continue
            toCell = coast
          }
          if (toCell === prevAnchor.cell) {
            endFlow = cur.flow
            continue
          }
          const segLen = Math.hypot(cur.x - prevAnchor.x, cur.y - prevAnchor.y)
          const maxCorridor = Math.max(childSpacing * 5, segLen * 0.45)
          let leg = findCorridorRiverLeg(riverView, prevAnchor.cell, toCell, prevAnchor.x, prevAnchor.y, cur.x, cur.y, maxCorridor, usedInRiver)
          if (!leg) leg = findCorridorRiverLeg(riverView, prevAnchor.cell, toCell, prevAnchor.x, prevAnchor.y, cur.x, cur.y, maxCorridor)
          if (!leg) leg = findRiverLeg(riverView, prevAnchor.cell, toCell, usedInRiver)
          if (!leg) break

          legs.push(leg)
          for (const c of leg) usedInRiver.add(c)
          prevAnchor = { ...cur, cell: toCell }
          endFlow = cur.flow
          if (!isLand(riverView, toCell)) {
            reachedMouth = true
            break
          }
        }

        const cells = stitchRiverCells(legs)
        if (cells.length >= 2) {
          const trimmedCells = cells.length > TEXT_LIMITS.riverCells ? cells.slice(0, TEXT_LIMITS.riverCells) : cells
          const flow = interpolateFlowAlongCells(childPoints, trimmedCells, startFlow, endFlow)
          if (!isLand(riverView, trimmedCells[trimmedCells.length - 1])) {
            flow[flow.length - 1] = flow[flow.length - 2]
          }
          const id = allocRiverId(emittedForRiver.length === 0 ? r.id : undefined)
          emittedForRiver.push({ id, cells: trimmedCells, flow })
          for (let j = 0; j < trimmedCells.length; j++) {
            const c = trimmedCells[j]
            inheritedRiverCells.add(c)
            const prevMax = riverCellMaxFlow.get(c) ?? 0
            if (flow[j] > prevMax) riverCellMaxFlow.set(c, flow[j])
          }
        }

        if (reachedMouth) break
        runIdx = k
      }
    }

    // Atribui cada waypoint do rio manual apenas ao trecho reconstruído mais próximo (evita duplicação em rios divididos).
    const wpPerSegment: number[][] = emittedForRiver.map(() => [])
    if (rawWaypoints.length >= 2 && emittedForRiver.length > 0) {
      const maxWpDistSq = (childSpacing * 6) ** 2
      for (const wp of rawWaypoints) {
        let bestSeg = -1
        let bestD2 = maxWpDistSq
        for (let sIdx = 0; sIdx < emittedForRiver.length; sIdx++) {
          const segCells = emittedForRiver[sIdx].cells
          for (let j = 0; j < segCells.length; j++) {
            const c = segCells[j]
            const dx = childPoints[2 * c] - wp.x
            const dy = childPoints[2 * c + 1] - wp.y
            const d2 = dx * dx + dy * dy
            if (d2 <= bestD2) {
              bestD2 = d2
              bestSeg = sIdx
            }
          }
        }
        if (bestSeg >= 0) wpPerSegment[bestSeg].push(wp.x, wp.y)
      }
    }

    for (let sIdx = 0; sIdx < emittedForRiver.length; sIdx++) {
      const em = emittedForRiver[sIdx]
      const segWaypoints =
        wpPerSegment[sIdx].length >= 4
          ? (normalizeFlatPoints(wpPerSegment[sIdx], layout.width, layout.height, TEXT_LIMITS.riverWaypoints) ?? undefined)
          : undefined
      rivers.push({
        id: em.id,
        cells: em.cells,
        flow: em.flow,
        ...(r.name === undefined ? {} : { name: r.name }),
        ...(segWaypoints === undefined ? {} : { waypoints: segWaypoints }),
        ...(r.auto ? { auto: true } : {}),
      })
    }
  }

  return { rivers, inheritedRiverCells, riverCellMaxFlow }
}

/** Traça afluentes locais adicionais a partir da vazão derivada do submapa. */
function traceSubmapTributaries(
  childMesh: Mesh,
  childBiome: Uint8Array,
  childHydro: Hydrology,
  layout: SubmapLayout,
  landCount: number,
  rivers: River[],
  inheritedRiverCells: Set<number>,
  riverCellMaxFlow: Map<number, number>,
  allocRiverId: () => number,
): void {
  const childN = childBiome.length
  const landAtMedio = (landCount * DEFAULT_SIZE.width * DEFAULT_SIZE.height) / Math.max(1, layout.width * layout.height)
  const threshold = Math.max(10, landAtMedio * 0.0045)
  const { down, flow: hydroFlow } = childHydro

  const candidates: number[] = []
  for (let i = 0; i < childN; i++) {
    if (isWaterBiome(childBiome[i]) || inheritedRiverCells.has(i)) continue
    if (hydroFlow[i] >= threshold) candidates.push(i)
  }
  candidates.sort((a, b) => hydroFlow[b] - hydroFlow[a] || a - b)

  const usedTribCells = new Set<number>()
  const nearInherited = new Set<number>()
  for (const c of inheritedRiverCells) {
    nearInherited.add(c)
    for (let e = childMesh.nOff[c]; e < childMesh.nOff[c + 1]; e++) nearInherited.add(childMesh.nIdx[e])
  }

  const bestUp = new Int32Array(childN).fill(-1)
  for (let i = 0; i < childN; i++) {
    if (isWaterBiome(childBiome[i]) || inheritedRiverCells.has(i)) continue
    if (hydroFlow[i] < threshold) continue
    const d = down[i]
    if (d >= 0 && !isWaterBiome(childBiome[d]) && !inheritedRiverCells.has(d)) {
      if (bestUp[d] < 0 || hydroFlow[i] > hydroFlow[bestUp[d]]) bestUp[d] = i
    }
  }

  for (const mouth of candidates) {
    if (rivers.length >= TEXT_LIMITS.rivers) break
    if (usedTribCells.has(mouth)) continue
    const d = down[mouth]
    if (d >= 0 && !isWaterBiome(childBiome[d]) && !inheritedRiverCells.has(d) && hydroFlow[d] >= threshold) continue

    const path: number[] = []
    const joinedInherited = d >= 0 && inheritedRiverCells.has(d)
    if (d >= 0) path.push(d)
    const visitedLocal = new Set<number>(path)
    let cur = mouth
    while (cur >= 0 && !visitedLocal.has(cur) && path.length < TEXT_LIMITS.riverCells) {
      visitedLocal.add(cur)
      path.push(cur)
      const nextUp = bestUp[cur]
      if (nextUp < 0 || usedTribCells.has(nextUp) || inheritedRiverCells.has(nextUp)) break
      cur = nextUp
    }

    if (path.length < 4) continue
    path.reverse()

    let landLen = 0
    let parallelCount = 0
    for (const c of path) {
      if (isWaterBiome(childBiome[c]) || inheritedRiverCells.has(c)) continue
      landLen++
      if (nearInherited.has(c)) parallelCount++
    }
    if (landLen < 2 || parallelCount / landLen >= 0.45) continue

    const rawFlows = path.map((c) => Math.max(0.1, hydroFlow[c]))
    const endCell = path[path.length - 1]
    if (isWaterBiome(childBiome[endCell])) {
      rawFlows[rawFlows.length - 1] = rawFlows[rawFlows.length - 2]
    }
    if (joinedInherited) {
      const trunkFlow = riverCellMaxFlow.get(endCell) ?? rawFlows[rawFlows.length - 1]
      const cap = Math.max(0.5, trunkFlow * 0.65)
      const lastLandFlow = rawFlows[rawFlows.length - 2] || 1
      const scaleF = lastLandFlow > cap ? cap / lastLandFlow : 1
      for (let k = 0; k < rawFlows.length - 1; k++) rawFlows[k] *= scaleF
      rawFlows[rawFlows.length - 1] = rawFlows[rawFlows.length - 2]
    }

    rivers.push({
      id: allocRiverId(),
      cells: path,
      flow: rawFlows.map((f) => round(Math.max(0, f), 2)),
      auto: true,
    })
    for (const c of path) if (!inheritedRiverCells.has(c)) usedTribCells.add(c)
  }
}

/** Gera um submapa regional completo e determinístico a partir de `parent`. */
export function createSubmap(parent: World, options: SubmapOptions): World {
  const { crop, shape } = resolveSubmapArea(parent, options)
  const size: SizeId = options.size ?? 'medium'
  const detail = clamp01(options.detail ?? 0.65)
  const layout = computeSubmapLayout(parent, crop, size)
  const seed = makeSubmapSeed(parent, crop, size, detail, options.seed, shape)

  const cropW = crop.maxX - crop.minX
  const cropH = crop.maxY - crop.minY
  const scaleX = layout.width / cropW
  const scaleY = layout.height / cropH
  const toChildX = (px: number) => (px - crop.minX) * scaleX
  const toChildY = (py: number) => (py - crop.minY) * scaleY

  // 1. Bacias e malha do mapa pai (sem recalcular clima/biomas/vazão/rios).
  const parentMesh = getMesh(parent)
  const parentBasins = deriveBasinsAndDist({
    seed: parent.seed,
    width: parent.width,
    height: parent.height,
    seaLevel: parent.seaLevel,
    points: parent.points,
    elevation: parent.elevation,
    biomeOverride: parent.biomeOverride,
    biomes: parent.params.biomes,
    template: parent.params.template,
    climate: parent.params.climate,
    region: parent.params.region,
  })
  const parentSpacing = Math.sqrt((parent.width * parent.height) / Math.max(1, parentMesh.n))
  const triIdx = buildVertTriIndex(parentMesh.n, parentMesh.delaunay.triangles)

  // 2. Malha filha.
  const childPoints = jitteredPoints(rngFor(seed, 'points'), layout.width, layout.height, layout.cellCount)
  const childN = childPoints.length / 2
  const childMesh = getMesh({ points: childPoints, width: layout.width, height: layout.height })
  const childSpacingInParent = Math.sqrt((cropW * cropH) / Math.max(1, childN))
  const childSpacing = Math.sqrt((layout.width * layout.height) / Math.max(1, childN))

  // 3. Região recursiva e relevo refinado.
  const region = composeSubmapRegion(parent, parentMesh, parentBasins, crop, parentSpacing, childSpacingInParent)
  try {
    const outline = childOutline(parent, crop, shape, toChildX, toChildY)
    if (outline?.some((layer) => !layer.length)) throw new Error('A forma não cobre nenhuma área do mapa.')
    if (outline) region.outline = outline
  } catch (err) {
    throw new SubmapError(err instanceof Error ? err.message : 'Forma de recorte inválida.')
  }
  const { childElevation, parentSample } = refineTerrain(
    parent,
    parentMesh,
    triIdx,
    childPoints,
    layout,
    seed,
    detail,
    parentSpacing,
    childSpacingInParent,
  )

  // 4. Hidrologia e biomas do filho (sem traçar rios derivados descartados).
  const childTemplate: WorldTemplate | undefined =
    region.oceanEdges.length === 0
      ? 'inland'
      : parent.params.template === 'inland'
        ? 'coast'
        : parent.params.template

  const childHydro = deriveHydrology(
    {
      seed,
      width: layout.width,
      height: layout.height,
      seaLevel: parent.seaLevel,
      points: childPoints,
      elevation: childElevation,
      biomes: parent.params.biomes,
      template: childTemplate,
      climate: parent.params.climate,
      region,
    },
    { traceRivers: false },
  )
  const childBiome = Uint8Array.from(childHydro.biome)
  const childOverride = new Uint8Array(childN).fill(NO_BIOME)

  let waterCells = 0
  for (let i = 0; i < childN; i++) {
    if (isWaterBiome(childBiome[i])) {
      waterCells++
      continue
    }
    const ov = parent.biomeOverride[parentSample[i]]
    if (ov !== NO_BIOME) {
      childOverride[i] = ov
      childBiome[i] = ov
    }
  }
  const landCount = childN - waterCells

  // 5. Reinos, ícones, marcadores, rótulos e rotas.
  const { stateId, presentStates } = transferKingdoms(parent, parentMesh, childMesh, childBiome, parentSample)
  const icons = parent.icons.map((ic) => ({ ...ic }))
  const { markers, labels, keptMarkerIds, nextId: afterPlaceId } = transferMarkersAndLabels(
    parent,
    parentMesh,
    childMesh,
    childPoints,
    childBiome,
    layout,
    toChildX,
    toChildY,
    region.outline,
  )
  const states: State[] = parent.states
    .filter((s) => presentStates.has(s.id) || (options.followBorder === true && s.id === options.kingdomId))
    .map((s) => ({
      ...s,
      capital: s.capital !== null && keptMarkerIds.has(s.capital) ? s.capital : null,
    }))

  const usedIds = new Set<number>()
  for (const m of markers) usedIds.add(m.id)
  for (const l of labels) usedIds.add(l.id)
  const { routes, nextId } = transferRoutes(parent, childMesh, childPoints, childBiome, layout, toChildX, toChildY, usedIds, afterPlaceId)

  // 6. Rios herdados e afluentes opcionais.
  const usedRiverIds = new Set<number>()
  let nextRiverIdCursor = 1
  const allocRiverId = (preferred?: number): number => {
    if (preferred !== undefined && preferred >= 1 && !usedRiverIds.has(preferred)) {
      usedRiverIds.add(preferred)
      return preferred
    }
    while (usedRiverIds.has(nextRiverIdCursor)) nextRiverIdCursor++
    const id = nextRiverIdCursor++
    usedRiverIds.add(id)
    return id
  }

  const { rivers, inheritedRiverCells, riverCellMaxFlow } = transferRivers(
    parent,
    parentMesh,
    childMesh,
    childPoints,
    childElevation,
    childBiome,
    layout,
    childSpacing,
    toChildX,
    toChildY,
    allocRiverId,
  )

  if (options.generateTributaries) {
    traceSubmapTributaries(childMesh, childBiome, childHydro, layout, landCount, rivers, inheritedRiverCells, riverCellMaxFlow, allocRiverId)
  }

  // 7. World final e lugares locais opcionais.
  const waterPct = clamp(Math.round((waterCells / Math.max(1, childN)) * 100), LIMITS.waterPct[0], LIMITS.waterPct[1])
  const params: GenParams = {
    continents: parent.params.continents,
    waterPct,
    cellCount: layout.cellCount,
    kingdoms: clamp(states.length, LIMITS.kingdoms[0], LIMITS.kingdoms[1]),
    biomes: [...parent.params.biomes],
    ...(childTemplate === undefined || childTemplate === 'continents' ? {} : { template: childTemplate }),
    ...(parent.params.climate === undefined ? {} : { climate: parent.params.climate }),
    ...(parent.params.placesDensity === undefined ? {} : { placesDensity: parent.params.placesDensity }),
    region,
  }

  const kingdomTitle =
    options.kingdomId !== undefined ? parent.states.find((s) => s.id === options.kingdomId)?.name : undefined
  const title =
    options.title !== undefined
      ? options.title.trim().slice(0, SETTINGS_LIMITS.title)
      : (kingdomTitle ?? parent.settings.title).slice(0, SETTINGS_LIMITS.title)

  const inheritedCities = parent.cities?.filter((c) => keptMarkerIds.has(c.markerId))

  let world: World = {
    version: WORLD_VERSION,
    seed,
    width: layout.width,
    height: layout.height,
    params,
    seaLevel: parent.seaLevel,
    points: childPoints,
    elevation: childElevation,
    biome: childBiome,
    biomeOverride: childOverride,
    rivers,
    stateId,
    states,
    markers,
    labels,
    routes,
    nextId,
    icons,
    ...(inheritedCities?.length ? { cities: inheritedCities } : {}),
    settings: {
      gridType: parent.settings.gridType,
      gridKm: layout.gridKm,
      kmPerUnit: layout.kmPerUnit,
      scaleCorner: parent.settings.scaleCorner,
      compassCorner: parent.settings.compassCorner,
      title,
      theme: parent.settings.theme,
    },
  }

  const inside = shapeCells(world)
  if (inside && !inside.includes(2)) throw new SubmapError('A forma não cobre nenhuma área do mapa.')
  world = pruneToShape(world, options.followBorder ? options.kingdomId : undefined)

  if (options.generateLocalPlaces) {
    world = generatePlaces(world, {
      density: 'normal',
      preserveExisting: true,
      kinds: ['town', 'village', 'farm', 'tavern', 'port', 'bridge'],
    })
  }

  return world
}
