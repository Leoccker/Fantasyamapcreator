// Rios desenhados à mão: pathfinding fluvial assimétrico na malha, auto-escoamento até a foz,
// cálculo de vazão e largura compatíveis com drawRivers, polilinha compartilhada e reconciliação após escultura.
// Tudo puro, sem DOM e sem dependência circular.
import { isWaterBiome, relAltitude } from './biomes'
import { MinHeap } from './heap'
import { getMesh, isLand, type Mesh } from './mesh'
import { cellDist, distToSegmentSq, normalizeFlatPoints, polylineLength, polylineMidpoint } from './polyline'
import { round, TEXT_LIMITS, type River, type World } from './world'

export const RIVER_WIDTHS = ['narrow', 'medium', 'wide'] as const
export type RiverWidth = (typeof RIVER_WIDTHS)[number]
export const RIVER_WIDTH_NAMES: Record<RiverWidth, string> = {
  narrow: 'Riacho',
  medium: 'Rio',
  wide: 'Grande rio',
}

const WIDTH_FACTOR: Record<RiverWidth, number> = {
  narrow: 0.22,
  medium: 0.5,
  wide: 0.95,
}

const MIN_SLOPE_FACTOR = 0.65

/** Vazão máxima de referência entre os rios do mapa (mínimo 1). Compartilhada por drawRivers e pontes. */
export function riverMaxFlow(rivers: readonly River[]): number {
  let max = 1
  for (const r of rivers) {
    const v = r.flow[r.flow.length - 1] ?? 0
    if (v > max) max = v
  }
  return max
}

/** Classifica um rio pela vazão na foz relativa à maior vazão do mapa (alinhada a `WIDTH_FACTOR`). */
export function riverWidthClass(r: Pick<River, 'flow'>, maxFlow: number): RiverWidth {
  const ratio = (r.flow[r.flow.length - 1] ?? 0) / Math.max(1, maxFlow)
  if (ratio >= 0.58) return 'wide'
  if (ratio >= 0.28) return 'medium'
  return 'narrow'
}

/** Largura visual de um segmento de rio (mesma fórmula em Canvas, SVG e detecção de pontes). */
export const riverStrokeWidth = (flow: number, maxFlow: number): number => 0.6 + 2.4 * Math.sqrt(flow / maxFlow)

/** Custo direcional de escoamento de `i` para `j`: barato descendo, fortemente penalizado subindo morro. */
function stepCost(w: Pick<World, 'points' | 'elevation' | 'seaLevel'>, i: number, j: number): number {
  const dh = w.elevation[j] - w.elevation[i]
  const alt = relAltitude(w.elevation[j], w.seaLevel)
  const slope = dh <= 0 ? Math.max(MIN_SLOPE_FACTOR, 1 + 2.5 * dh) : 1 + 32 * dh + 180 * dh * dh
  return cellDist(w.points, i, j) * (slope + 2.5 * alt * alt)
}

/** Verifica se o mapa tem ao menos uma célula de água (oceano ou lago). */
function hasAnyWater(w: Pick<World, 'biome'>): boolean {
  for (let i = 0; i < w.biome.length; i++) if (isWaterBiome(w.biome[i])) return true
  return false
}

/** Verdadeiro se a célula de água `cell` é costeira (possui ao menos um vizinho em terra). */
function isCoastalWaterCell(w: Pick<World, 'biome'>, mesh: Mesh, cell: number): boolean {
  if (isLand(w, cell)) return false
  for (let e = mesh.nOff[cell]; e < mesh.nOff[cell + 1]; e++) {
    if (isLand(w, mesh.nIdx[e])) return true
  }
  return false
}

/**
 * Se `cell` for água em alto-mar/interior de lago, resolve para a célula de água costeira (adjacente a terra)
 * mais próxima dentro do mesmo corpo d'água; retorna -1 se não houver terra adjacente.
 */
export function resolveCoastalWaterCell(
  w: Pick<World, 'points' | 'biome' | 'width' | 'height'>,
  mesh: Mesh,
  cell: number,
): number {
  if (isLand(w, cell)) return cell
  if (isCoastalWaterCell(w, mesh, cell)) return cell
  const seen = new Uint8Array(mesh.n)
  seen[cell] = 1
  const queue = [cell]
  const sx = w.points[2 * cell]
  const sy = w.points[2 * cell + 1]
  let best = -1
  let bestDSq = Infinity
  // Expande por anéis BFS em água e retorna a célula costeira mais próxima no primeiro anel em que encontrar terra.
  let levelEnd = 1
  for (let q = 0; q < queue.length; q++) {
    const u = queue[q]
    for (let e = mesh.nOff[u]; e < mesh.nOff[u + 1]; e++) {
      const v = mesh.nIdx[e]
      if (seen[v] || isLand(w, v)) continue
      seen[v] = 1
      if (isCoastalWaterCell(w, mesh, v)) {
        const dSq = (w.points[2 * v] - sx) ** 2 + (w.points[2 * v + 1] - sy) ** 2
        if (dSq < bestDSq || (dSq === bestDSq && v < best)) {
          bestDSq = dSq
          best = v
        }
      } else if (best < 0) {
        queue.push(v)
      }
    }
    if (q + 1 === levelEnd) {
      if (best >= 0) return best
      levelEnd = queue.length
    }
  }
  return best
}

/** Células pertencentes a rios existentes (exceto `excludeRiverId`, se informado). */
export function existingRiverCells(w: Pick<World, 'rivers'>, excludeRiverId?: number): Set<number> {
  const out = new Set<number>()
  for (const r of w.rivers) {
    if (excludeRiverId !== undefined && r.id === excludeRiverId) continue
    for (const c of r.cells) out.add(c)
  }
  return out
}

/**
 * Verdadeiro se `cell` é um ponto válido de foz: água (oceano/lago), célula de outro rio,
 * ou borda do mapa no modo Interior (ou quando não há água no mapa).
 */
export function isRiverMouthCell(
  w: Pick<World, 'biome' | 'rivers' | 'params' | 'points' | 'width' | 'height'>,
  mesh: Mesh,
  cell: number,
  riverCells?: ReadonlySet<number>,
): boolean {
  if (!isLand(w, cell)) return true
  if (riverCells?.has(cell)) return true
  if ((w.params.template === 'inland' || !hasAnyWater(w)) && mesh.isHull[cell] === 1) return true
  return false
}

interface RiverCorridor {
  ax: number
  ay: number
  bx: number
  by: number
  maxCorridor: number
}

/**
 * A* fluvial unificado sobre a malha de Voronoi.
 * Com `corridor`, usa estruturas esparsas (Map/Set) para custo O(células visitadas) em vez de O(n).
 * Sem `corridor`, usa arrays densos para travessias longas sem limite espacial.
 */
function runRiverAStar(
  w: Pick<World, 'points' | 'elevation' | 'seaLevel' | 'biome' | 'width' | 'height'>,
  startCell: number,
  goalCell: number,
  opts?: { blocked?: ReadonlySet<number>; corridor?: RiverCorridor },
): number[] | null {
  const mesh = getMesh(w)
  const n = mesh.n
  if (startCell < 0 || startCell >= n || goalCell < 0 || goalCell >= n) return null
  if (!isLand(w, startCell)) return null
  if (startCell === goalCell) return [startCell]

  const blocked = opts?.blocked
  const corridor = opts?.corridor
  const maxCorridorSq = corridor ? corridor.maxCorridor * corridor.maxCorridor : 0
  const corridorScale = corridor ? Math.max(1, corridor.maxCorridor) : 1

  const sparse = corridor !== undefined
  const gMap = sparse ? new Map<number, number>() : null
  const pMap = sparse ? new Map<number, number>() : null
  const cSet = sparse ? new Set<number>() : null
  const gArr = sparse ? null : new Float64Array(n).fill(Infinity)
  const pArr = sparse ? null : new Int32Array(n).fill(-1)
  const cArr = sparse ? null : new Uint8Array(n)

  const getG = (i: number) => (gMap ? (gMap.get(i) ?? Infinity) : gArr![i])
  const setG = (i: number, v: number) => {
    if (gMap) gMap.set(i, v)
    else gArr![i] = v
  }
  const getP = (i: number) => (pMap ? (pMap.get(i) ?? -1) : pArr![i])
  const setP = (i: number, v: number) => {
    if (pMap) pMap.set(i, v)
    else pArr![i] = v
  }
  const isClosed = (i: number) => (cSet ? cSet.has(i) : cArr![i] === 1)
  const markClosed = (i: number) => {
    if (cSet) cSet.add(i)
    else cArr![i] = 1
  }

  const heap = new MinHeap()
  setG(startCell, 0)
  heap.push(startCell, cellDist(w.points, startCell, goalCell) * MIN_SLOPE_FACTOR)

  while (heap.size) {
    const i = heap.pop()
    if (isClosed(i)) continue
    markClosed(i)
    if (i === goalCell) break

    const gi = getG(i)
    for (let e = mesh.nOff[i]; e < mesh.nOff[i + 1]; e++) {
      const j = mesh.nIdx[e]
      if (isClosed(j)) continue
      let distPenalty = 0
      if (j !== goalCell) {
        if (!isLand(w, j)) continue
        if (blocked?.has(j)) continue
        if (corridor) {
          const dSq = distToSegmentSq(w.points[2 * j], w.points[2 * j + 1], corridor.ax, corridor.ay, corridor.bx, corridor.by)
          if (dSq > maxCorridorSq) continue
          distPenalty = (Math.sqrt(dSq) / corridorScale) * 0.65 * cellDist(w.points, i, j)
        }
      }
      const ng = gi + stepCost(w, i, j) + distPenalty
      if (ng < getG(j)) {
        setG(j, ng)
        setP(j, i)
        const h = cellDist(w.points, j, goalCell) * MIN_SLOPE_FACTOR
        heap.push(j, ng + h)
      }
    }
  }

  if (getP(goalCell) === -1) return null
  const cells: number[] = []
  for (let cur = goalCell; cur !== -1; cur = getP(cur)) cells.push(cur)
  cells.reverse()
  return cells
}

/**
 * A* fluvial determinístico sobre a malha de Voronoi.
 * `startCell` precisa ser terra; células intermediárias ficam em terra; `goalCell` pode ser terra ou água costeira.
 * Não altera `world.elevation`.
 */
export function findRiverCellPath(
  w: Pick<World, 'points' | 'elevation' | 'seaLevel' | 'biome' | 'width' | 'height'>,
  startCell: number,
  goalCell: number,
  blocked?: ReadonlySet<number>,
): number[] | null {
  return runRiverAStar(w, startCell, goalCell, blocked ? { blocked } : undefined)
}

/** Busca um trecho de rio tentando primeiro evitar `usedCells` (sem auto-laços), com fallback irrestrito. */
export function findRiverLeg(
  w: Pick<World, 'points' | 'elevation' | 'seaLevel' | 'biome' | 'width' | 'height'>,
  fromCell: number,
  toCell: number,
  usedCells?: ReadonlySet<number>,
): number[] | null {
  if (usedCells?.size) {
    const blocked = new Set(usedCells)
    blocked.delete(fromCell)
    blocked.delete(toCell)
    const leg = findRiverCellPath(w, fromCell, toCell, blocked)
    if (leg) return leg
  }
  return findRiverCellPath(w, fromCell, toCell)
}

/**
 * A* fluvial restrito a um corredor ao redor do segmento (segAx, segAy)-(segBx, segBy).
 * Reutiliza o custo assimétrico de elevação de `stepCost` somado a uma penalidade suave pela distância ao segmento,
 * garantindo traçado fiel aos novos micro-vales sem cortar montanhas ou cruzar baías.
 */
export function findCorridorRiverLeg(
  w: Pick<World, 'points' | 'elevation' | 'seaLevel' | 'biome' | 'width' | 'height'>,
  fromCell: number,
  toCell: number,
  segAx: number,
  segAy: number,
  segBx: number,
  segBy: number,
  maxCorridor: number,
  avoid?: ReadonlySet<number>,
): number[] | null {
  return runRiverAStar(w, fromCell, toCell, {
    blocked: avoid,
    corridor: { ax: segAx, ay: segAy, bx: segBx, by: segBy, maxCorridor },
  })
}

/**
 * Escoa o rio automaticamente a partir de `startCell` seguindo o caminho de menor custo (descendo vales)
 * até encontrar água, outro rio existente ou a borda do mapa (em mapas Interior ou sem água).
 */
export function drainRiverToMouth(
  w: Pick<World, 'points' | 'elevation' | 'seaLevel' | 'biome' | 'rivers' | 'params' | 'width' | 'height'>,
  startCell: number,
  blocked?: ReadonlySet<number>,
  excludeRiverId?: number,
): number[] | null {
  const mesh = getMesh(w)
  const n = mesh.n
  if (startCell < 0 || startCell >= n || !isLand(w, startCell)) return null

  const rCells = existingRiverCells(w, excludeRiverId)
  const allowBorder = w.params.template === 'inland' || !hasAnyWater(w)
  const isTarget = (c: number) => !isLand(w, c) || rCells.has(c) || (allowBorder && mesh.isHull[c] === 1)

  const dist = new Float64Array(n).fill(Infinity)
  const prev = new Int32Array(n).fill(-1)
  const closed = new Uint8Array(n)
  const heap = new MinHeap()

  dist[startCell] = 0
  heap.push(startCell, 0)

  let found = -1
  while (heap.size) {
    const i = heap.pop()
    if (closed[i]) continue
    closed[i] = 1
    if (i !== startCell && isTarget(i)) {
      found = i
      break
    }
    if (i !== startCell && !isLand(w, i)) continue
    for (let e = mesh.nOff[i]; e < mesh.nOff[i + 1]; e++) {
      const j = mesh.nIdx[e]
      if (closed[j] || blocked?.has(j)) continue
      const nd = dist[i] + stepCost(w, i, j)
      if (nd < dist[j]) {
        dist[j] = nd
        prev[j] = i
        heap.push(j, nd)
      }
    }
  }

  if (found < 0) return null
  const cells: number[] = []
  for (let cur = found; cur !== -1; cur = prev[cur]) cells.push(cur)
  cells.reverse()
  return cells
}

/** Se o final de `cells` ainda for terra fora de foz, estende automaticamente até água/rio/borda. */
export function autoDrainRiverCells(
  w: Pick<World, 'points' | 'elevation' | 'seaLevel' | 'biome' | 'rivers' | 'params' | 'width' | 'height'>,
  cells: readonly number[],
  excludeRiverId?: number,
): number[] {
  if (!cells.length) return []
  const mesh = getMesh(w)
  const last = cells[cells.length - 1]
  const rCells = existingRiverCells(w, excludeRiverId)
  if (!isLand(w, last) || isRiverMouthCell(w, mesh, last, rCells)) return [...cells]
  const blocked = new Set(cells.slice(0, -1))
  let tail = drainRiverToMouth(w, last, blocked, excludeRiverId)
  if (!tail) tail = drainRiverToMouth(w, last, undefined, excludeRiverId)
  return tail && tail.length >= 2 ? stitchRiverCells([cells, tail]) : [...cells]
}

/** Concatena trechos de células removendo duplicatas na emenda e cortando eventuais auto-laços. */
export function stitchRiverCells(legs: readonly (readonly number[])[]): number[] {
  const out: number[] = []
  const pos = new Map<number, number>()
  for (const leg of legs) {
    for (const c of leg) {
      if (out.length && out[out.length - 1] === c) continue
      const existing = pos.get(c)
      if (existing !== undefined) {
        for (let k = existing + 1; k < out.length; k++) pos.delete(out[k])
        out.length = existing + 1
      } else {
        pos.set(c, out.length)
        out.push(c)
      }
    }
  }
  return out
}

/**
 * Traça um rio completo a partir de âncoras `(x, y)` no mapa.
 * Pontos finais em água profunda são ajustados para a célula de água costeira mais próxima.
 * Se `autoDrain` for true e o último ponto ainda não for foz, estende pelo menor custo até a foz.
 */
export function findRiverPath(
  w: Pick<World, 'points' | 'elevation' | 'seaLevel' | 'biome' | 'rivers' | 'params' | 'width' | 'height'>,
  anchors: readonly { x: number; y: number }[],
  autoDrain = true,
): number[] | null {
  if (!anchors.length) return null
  const mesh = getMesh(w)
  const anchorCells = anchors.map((a) => mesh.delaunay.find(a.x, a.y))
  if (!isLand(w, anchorCells[0])) return null

  const legs: number[][] = []
  const used = new Set<number>()
  let prevCell = anchorCells[0]

  for (let i = 1; i < anchorCells.length; i++) {
    let to = anchorCells[i]
    if (!isLand(w, to)) {
      to = resolveCoastalWaterCell(w, mesh, to)
      if (to < 0) return null
    }
    if (prevCell === to) continue
    const leg = findRiverLeg(w, prevCell, to, used)
    if (!leg) return null
    legs.push(leg)
    for (const c of leg) used.add(c)
    prevCell = to
    if (!isLand(w, to)) break
  }

  let cells = legs.length ? stitchRiverCells(legs) : [anchorCells[0]]
  if (autoDrain) cells = autoDrainRiverCells(w, cells)
  return cells.length >= 2 ? cells : null
}

/** Calcula o vetor `flow` monotônico de um rio manual calibrado à escala visual do mapa. */
export function computeManualRiverFlow(w: Pick<World, 'biome' | 'rivers'>, cells: readonly number[], width: RiverWidth = 'medium'): number[] {
  const n = cells.length
  if (n === 0) return []
  const endsInWater = n >= 2 && !isLand(w, cells[n - 1])
  const landLast = endsInWater ? n - 2 : n - 1
  const refMax = Math.max(40, riverMaxFlow(w.rivers))
  const lengthBoost = Math.min(1.15, 0.55 + Math.sqrt(Math.max(1, landLast) / 14) * 0.55)
  const mouthFlow = Math.max(14, refMax * WIDTH_FACTOR[width] * lengthBoost)
  const startFlow = Math.max(4, mouthFlow * 0.14)

  const out: number[] = new Array(n)
  for (let k = 0; k <= landLast; k++) {
    const t = landLast > 0 ? k / landLast : 1
    out[k] = round(startFlow + (mouthFlow - startFlow) * Math.pow(t, 1.25), 2)
  }
  if (endsInWater) out[n - 1] = out[landLast]
  return out
}

/** Próximo ID exclusivo de rio (série própria 1..1e9, independente de World.nextId). */
export function nextRiverId(w: Pick<World, 'rivers'>): number {
  let max = 0
  for (const r of w.rivers) if (r.id > max) max = r.id
  return max + 1
}

/** Projeta um ponto (x, y) de uma célula de borda sobre o lado mais próximo da moldura [0, W] x [0, H]. */
function projectToMapBorder(x: number, y: number, W: number, H: number): [number, number] {
  const dLeft = x
  const dRight = W - x
  const dTop = y
  const dBottom = H - y
  const m = Math.min(dLeft, dRight, dTop, dBottom)
  if (m === dLeft) return [0, y]
  if (m === dRight) return [W, y]
  if (m === dTop) return [x, 0]
  return [x, H]
}

/**
 * Converte um `River` na polilinha flat `[x0, y0, ...]` efetivamente desenhada no mapa.
 * - Quando termina em água (oceano/lago), para na metade do caminho até o centro da célula de água (na margem).
 * - Quando termina em célula de borda (`mesh.isHull`) sem ser confluência de outro rio, estende até a moldura do mapa.
 */
export function riverPolyline(
  w: Pick<World, 'points' | 'biome' | 'width' | 'height' | 'rivers'>,
  r: River,
  mesh: Mesh = getMesh(w),
): number[] {
  const n = r.cells.length
  if (n < 2) return []
  const pts: number[] = new Array(n * 2)
  for (let k = 0; k < n; k++) {
    const c = r.cells[k]
    pts[2 * k] = w.points[2 * c]
    pts[2 * k + 1] = w.points[2 * c + 1]
  }
  const end = r.cells[n - 1]
  if (!isLand(w, end)) {
    pts[2 * (n - 1)] = (pts[2 * (n - 2)] + pts[2 * (n - 1)]) / 2
    pts[2 * (n - 1) + 1] = (pts[2 * (n - 2) + 1] + pts[2 * (n - 1) + 1]) / 2
  } else if (mesh.isHull[end] === 1) {
    let confluence = false
    for (const other of w.rivers) {
      if (other === r || other.id === r.id) continue
      if (other.cells.includes(end)) {
        confluence = true
        break
      }
    }
    if (!confluence) {
      const [bx, by] = projectToMapBorder(pts[2 * (n - 1)], pts[2 * (n - 1) + 1], w.width, w.height)
      pts.push(bx, by)
    }
  }
  return pts
}

/** Comprimento em unidades do mapa de um rio. */
export const riverLengthUnits = (w: Pick<World, 'points' | 'biome' | 'width' | 'height' | 'rivers'>, r: River): number =>
  polylineLength(riverPolyline(w, r))

/** Ponto na metade do comprimento de um rio (usado para centralizar a câmera). */
export const riverMidpoint = (w: Pick<World, 'points' | 'biome' | 'width' | 'height' | 'rivers'>, r: River): { x: number; y: number } | null =>
  polylineMidpoint(riverPolyline(w, r))

/** Converte lista de células em pontos flat [x0, y0, ...] para prévia visual. */
export function cellsToFlatPoints(w: Pick<World, 'points'>, cells: readonly number[]): number[] {
  const out: number[] = new Array(cells.length * 2)
  for (let i = 0; i < cells.length; i++) {
    const c = cells[i]
    out[2 * i] = w.points[2 * c]
    out[2 * i + 1] = w.points[2 * c + 1]
  }
  return out
}

export interface RiverSnapTarget {
  x: number
  y: number
  cell: number
  kind: 'river' | 'water'
  label: string
}

/**
 * Snap magnético para confluência em rio existente ou foz em célula de água costeira (adjacente a terra).
 * Em água profunda, projeta para a célula de água costeira mais próxima alcançável.
 */
export function snapRiverTarget(
  w: Pick<World, 'points' | 'biome' | 'rivers' | 'width' | 'height'>,
  x: number,
  y: number,
  maxDist: number,
): RiverSnapTarget | null {
  const maxDSq = maxDist * maxDist
  let bestRiver: RiverSnapTarget | null = null
  let bestDSq = maxDSq
  for (const r of w.rivers) {
    for (const c of r.cells) {
      if (!isLand(w, c)) continue
      const rx = w.points[2 * c]
      const ry = w.points[2 * c + 1]
      const dSq = (rx - x) ** 2 + (ry - y) ** 2
      if (dSq <= bestDSq) {
        bestDSq = dSq
        bestRiver = { x: rx, y: ry, cell: c, kind: 'river', label: r.name ? `Confluência: ${r.name}` : `Confluência: Rio #${r.id}` }
      }
    }
  }
  if (bestRiver) return bestRiver

  const mesh = getMesh(w)
  const c0 = mesh.delaunay.find(x, y)
  if (!isLand(w, c0)) {
    const coastCell = resolveCoastalWaterCell(w, mesh, c0)
    if (coastCell >= 0) {
      return { x: w.points[2 * coastCell], y: w.points[2 * coastCell + 1], cell: coastCell, kind: 'water', label: 'Foz (água)' }
    }
  }
  return null
}

/** Normaliza waypoints em coordenadas do mapa para persistência exata no JSON. */
export function normalizeRiverWaypoints(w: Pick<World, 'width' | 'height'>, raw?: readonly number[]): number[] | undefined {
  if (!raw) return undefined
  return normalizeFlatPoints(raw, w.width, w.height, TEXT_LIMITS.riverWaypoints) ?? undefined
}

/**
 * Reconcilia rios manuais (`!r.auto`) após edição de relevo:
 * - Remove células de água consecutivas na nascente (se a nascente afundou);
 * - Encerra na primeira célula de água após terra (nova foz);
 * - Descarta apenas se restarem menos de 2 células ou nenhuma célula de terra.
 */
export function reconcileManualRivers(nextBiome: Uint8Array, manualRivers: readonly River[]): River[] {
  const out: River[] = []
  for (const r of manualRivers) {
    let start = 0
    while (start < r.cells.length && isWaterBiome(nextBiome[r.cells[start]])) start++
    if (start >= r.cells.length) continue
    let end = start
    while (end < r.cells.length && !isWaterBiome(nextBiome[r.cells[end]])) end++
    const sliceEnd = end < r.cells.length ? end + 1 : end
    const cells = r.cells.slice(start, sliceEnd)
    if (cells.length < 2) continue
    const flow = r.flow.slice(start, sliceEnd)
    if (isWaterBiome(nextBiome[cells[cells.length - 1]])) {
      flow[flow.length - 1] = flow[flow.length - 2]
    }
    const unchanged = start === 0 && sliceEnd === r.cells.length && flow[flow.length - 1] === r.flow[r.flow.length - 1]
    out.push(unchanged ? r : { ...r, cells, flow })
  }
  return out
}

/**
 * Mescla novos rios automáticos de `deriveFeatures` com rios manuais preservados após escultura de relevo:
 * - Descarta rios automáticos com >= 50% de sobreposição em células de terra com rios manuais (evita duplicatas);
 * - Atribui IDs únicos aos automáticos sem colidir com os IDs dos rios manuais.
 */
export function mergeDerivedRivers(baseRivers: readonly River[], nextBiome: Uint8Array, derivedAuto: readonly River[]): River[] {
  const manual = reconcileManualRivers(nextBiome, baseRivers.filter((r) => !r.auto))
  if (!manual.length) return [...derivedAuto]

  const manualLand = new Set<number>()
  const usedIds = new Set<number>()
  for (const r of manual) {
    usedIds.add(r.id)
    for (const c of r.cells) if (!isWaterBiome(nextBiome[c])) manualLand.add(c)
  }

  let nextId = 1
  const allocId = () => {
    while (usedIds.has(nextId)) nextId++
    usedIds.add(nextId)
    return nextId
  }

  const keptAuto: River[] = []
  for (const r of derivedAuto) {
    let landCount = 0
    let overlap = 0
    for (const c of r.cells) {
      if (isWaterBiome(nextBiome[c])) continue
      landCount++
      if (manualLand.has(c)) overlap++
    }
    if (landCount > 0 && overlap / landCount >= 0.5) continue
    keptAuto.push({ ...r, id: allocId(), auto: true })
  }

  return [...keptAuto, ...manual]
}
