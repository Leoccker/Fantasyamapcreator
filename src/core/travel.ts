// Planejamento de rotas de viagem (terra, mar e multimodal em 2 camadas com portos). Tudo puro, sem Node/DOM.
import { MinHeap } from './heap'
import { clamp } from './math'
import { measurePath, ROAD_TIME_FACTOR, TRAVEL_SPEEDS_KM_PER_DAY, type MeasurePoint } from './measure'
import { getMesh, isLand, type Mesh } from './mesh'
import { cellDist, polylineLength } from './polyline'
import { findRiverCrossings, findRoutePath, landStepFactor, resolveRouteCell, seaStepFactor, stitchRouteLegs } from './routes'
import { POINT_DECIMALS, round, type Marker, type World } from './world'

export type TravelMode = 'land' | 'sea' | 'multimodal'
export type LandTraveler = 'foot' | 'horse'

export interface PortRef {
  id: number
  name: string
}

export interface TravelLeg {
  medium: 'land' | 'sea'
  fromPort?: PortRef
  toPort?: PortRef
  units: number
  km: number
  cells: number
  days: number
  riverCrossings: number
  roadFraction: number
  points: number[]
}

export interface TravelPlan {
  mode: TravelMode
  traveler: LandTraveler
  reachable: boolean
  reason?: string
  units: number
  km: number
  cells: number
  transfers: number
  days: {
    foot: number
    horse: number
    ship: number
    total: number
  }
  legs: TravelLeg[]
  ports: PortRef[]
  riverCrossings: number
  points: number[]
}

/** Tempo fixo em dias para embarque ou desembarque em um porto no modo multimodal. */
export const EMBARK_DAYS = 0.5

const COINCIDENT_EPS = 0.5

function clampPt(w: World, pt: MeasurePoint): [number, number] {
  return [round(clamp(pt.x, 0, w.width), POINT_DECIMALS), round(clamp(pt.y, 0, w.height), POINT_DECIMALS)]
}

function pushPoint(out: number[], x: number, y: number): void {
  const rx = round(x, POINT_DECIMALS)
  const ry = round(y, POINT_DECIMALS)
  if (out.length >= 2 && out[out.length - 2] === rx && out[out.length - 1] === ry) return
  out.push(rx, ry)
}

function flatToMeasurePoints(flat: readonly number[]): MeasurePoint[] {
  const out: MeasurePoint[] = []
  for (let i = 0; i + 1 < flat.length; i += 2) out.push({ x: flat[i], y: flat[i + 1] })
  return out
}

function unreachablePlan(mode: TravelMode, traveler: LandTraveler, reason: string): TravelPlan {
  return {
    mode,
    traveler,
    reachable: false,
    reason,
    units: 0,
    km: 0,
    cells: 0,
    transfers: 0,
    days: { foot: 0, horse: 0, ship: 0, total: 0 },
    legs: [],
    ports: [],
    riverCrossings: 0,
    points: [],
  }
}

function zeroPlan(mode: TravelMode, traveler: LandTraveler, pt: [number, number]): TravelPlan {
  return {
    mode,
    traveler,
    reachable: true,
    units: 0,
    km: 0,
    cells: 0,
    transfers: 0,
    days: { foot: 0, horse: 0, ship: 0, total: 0 },
    legs: [],
    ports: [],
    riverCrossings: 0,
    points: [pt[0], pt[1]],
  }
}

/**
 * Reduz uma polilinha flat `[x0, y0, ...]` para no máximo `maxPoints` pontos `{ x, y }`,
 * sempre preservando o primeiro e o último ponto.
 */
export function simplifyPoints(flat: readonly number[], maxPoints: number): { x: number; y: number }[] {
  const count = Math.floor(flat.length / 2)
  if (count === 0) return []
  const limit = Math.max(1, Math.floor(maxPoints))
  if (count === 1 || limit === 1) return [{ x: flat[0], y: flat[1] }]
  if (count <= limit) {
    const out: { x: number; y: number }[] = new Array(count)
    for (let i = 0; i < count; i++) out[i] = { x: flat[2 * i], y: flat[2 * i + 1] }
    return out
  }
  const out: { x: number; y: number }[] = new Array(limit)
  for (let i = 0; i < limit; i++) {
    const idx = Math.round((i * (count - 1)) / (limit - 1))
    out[i] = { x: flat[2 * idx], y: flat[2 * idx + 1] }
  }
  return out
}

/** Marca em O(totalRoutePts) as células da malha atravessadas por estradas ou trilhas terrestres. */
function buildRoadCells(w: World, mesh: Mesh): Uint8Array {
  const roadCells = new Uint8Array(mesh.n)
  if (!w.routes.length) return roadCells
  const spacing = Math.sqrt((w.width * w.height) / Math.max(1, mesh.n))
  const step = Math.max(4, spacing * 0.5)
  for (const r of w.routes) {
    if (r.kind === 'sea' || r.points.length < 4) continue
    let hint = 0
    for (let i = 0; i + 3 < r.points.length; i += 2) {
      const ax = r.points[i]
      const ay = r.points[i + 1]
      const bx = r.points[i + 2]
      const by = r.points[i + 3]
      const segLen = Math.hypot(bx - ax, by - ay)
      const steps = Math.max(1, Math.min(2000, Math.ceil(segLen / step)))
      for (let s = 0; s <= steps; s++) {
        const t = s / steps
        hint = mesh.delaunay.find(ax + (bx - ax) * t, ay + (by - ay) * t, hint)
        if (hint >= 0 && hint < mesh.n) roadCells[hint] = 1
      }
    }
  }
  return roadCells
}

interface PortGraph {
  landToSea: Map<number, { seaCell: number; port: Marker }[]>
  seaToLand: Map<number, { landCell: number; port: Marker }[]>
  portByPair: Map<number, Marker>
  count: number
}

function buildPortGraph(w: World, mesh: Mesh): PortGraph {
  const n = mesh.n
  const landToSea = new Map<number, { seaCell: number; port: Marker }[]>()
  const seaToLand = new Map<number, { landCell: number; port: Marker }[]>()
  const portByPair = new Map<number, Marker>()

  const ports = w.markers.filter((m) => m.kind === 'port').sort((a, b) => a.id - b.id)
  let count = 0
  for (const m of ports) {
    const L = resolveRouteCell(w, mesh, m.x, m.y, 'land')
    const S = resolveRouteCell(w, mesh, m.x, m.y, 'sea')
    if (L < 0 || S < 0) continue
    const pairKey = L * n + S
    if (portByPair.has(pairKey)) continue
    portByPair.set(pairKey, m)
    count++

    const ls = landToSea.get(L)
    if (ls) ls.push({ seaCell: S, port: m })
    else landToSea.set(L, [{ seaCell: S, port: m }])

    const sl = seaToLand.get(S)
    if (sl) sl.push({ landCell: L, port: m })
    else seaToLand.set(S, [{ landCell: L, port: m }])
  }

  return { landToSea, seaToLand, portByPair, count }
}

function resolveMultimodalNode(w: World, mesh: Mesh, pt: MeasurePoint): { layer: 0 | 1; cell: number } | null {
  const lc = resolveRouteCell(w, mesh, pt.x, pt.y, 'land')
  if (lc >= 0) return { layer: 0, cell: lc }
  const sc = resolveRouteCell(w, mesh, pt.x, pt.y, 'sea')
  if (sc >= 0) return { layer: 1, cell: sc }
  return null
}

function planSingleMedium(
  w: World,
  waypoints: readonly MeasurePoint[],
  mode: 'land' | 'sea',
  traveler: LandTraveler,
): TravelPlan {
  const mesh = getMesh(w)
  const routeKind = mode === 'sea' ? 'sea' : 'road'
  const rawLegs: number[][] = []

  for (let i = 1; i < waypoints.length; i++) {
    const a = waypoints[i - 1]
    const b = waypoints[i]
    const s = resolveRouteCell(w, mesh, a.x, a.y, mode)
    const g = resolveRouteCell(w, mesh, b.x, b.y, mode)
    if (s < 0) {
      return unreachablePlan(
        mode,
        traveler,
        mode === 'land'
          ? `Ponto de origem do trecho ${i} não está em terra firme.`
          : `Ponto de origem do trecho ${i} não tem acesso à água navegável.`,
      )
    }
    if (g < 0) {
      return unreachablePlan(
        mode,
        traveler,
        mode === 'land'
          ? `Ponto de destino do trecho ${i} não está em terra firme.`
          : `Ponto de destino do trecho ${i} não tem acesso à água navegável.`,
      )
    }

    const leg = findRoutePath(w, routeKind, a, b)
    if (!leg) {
      // Caso degenerado: mesma célula ou pontos coincidentes (< 0.5 u).
      if (s === g || Math.hypot(b.x - a.x, b.y - a.y) < COINCIDENT_EPS) continue
      return unreachablePlan(
        mode,
        traveler,
        mode === 'land'
          ? `Não há caminho terrestre contínuo no trecho ${i} (massas de terra separadas por água).`
          : `Não há rota marítima contínua no trecho ${i} (corpos d'água desconectados).`,
      )
    }
    rawLegs.push(leg)
  }

  if (rawLegs.length === 0) {
    return zeroPlan(mode, traveler, clampPt(w, waypoints[0]))
  }

  const pts = stitchRouteLegs(rawLegs)
  if (pts.length < 4) {
    return zeroPlan(mode, traveler, clampPt(w, waypoints[0]))
  }

  if (mode === 'land') {
    const m = measurePath(flatToMeasurePoints(pts), w.settings, w.routes)
    const riverCrossings = findRiverCrossings(w, pts).length
    const legDays = traveler === 'foot' ? m.days.foot : m.days.horse
    const leg: TravelLeg = {
      medium: 'land',
      units: m.units,
      km: m.km,
      cells: m.cells,
      days: legDays,
      riverCrossings,
      roadFraction: m.roadFraction,
      points: pts,
    }
    return {
      mode,
      traveler,
      reachable: true,
      units: m.units,
      km: m.km,
      cells: m.cells,
      transfers: 0,
      days: {
        foot: m.days.foot,
        horse: m.days.horse,
        ship: 0,
        total: legDays,
      },
      legs: [leg],
      ports: [],
      riverCrossings,
      points: pts,
    }
  }

  // mode === 'sea' (sem passar w.routes)
  const m = measurePath(flatToMeasurePoints(pts), w.settings)
  const leg: TravelLeg = {
    medium: 'sea',
    units: m.units,
    km: m.km,
    cells: m.cells,
    days: m.days.ship,
    riverCrossings: 0,
    roadFraction: 0,
    points: pts,
  }
  return {
    mode,
    traveler,
    reachable: true,
    units: m.units,
    km: m.km,
    cells: m.cells,
    transfers: 0,
    days: {
      foot: 0,
      horse: 0,
      ship: m.days.ship,
      total: m.days.ship,
    },
    legs: [leg],
    ports: [],
    riverCrossings: 0,
    points: pts,
  }
}

interface RawLegDraft {
  medium: 'land' | 'sea'
  fromPort?: PortRef
  toPort?: PortRef
  points: number[]
}

/**
 * Executa Dijkstra determinístico em 2 camadas (0 = terra, 1 = mar/água) entre `startNode` e `goalNode`,
 * com arestas de embarque/desembarque nos portos costeiros custando `EMBARK_DAYS`.
 */
function findMultimodalNodes(
  w: World,
  mesh: Mesh,
  startNode: number,
  goalNode: number,
  traveler: LandTraveler,
  roadCells: Uint8Array,
  ports: PortGraph,
): number[] | null {
  if (startNode === goalNode) return [startNode]
  const n = mesh.n
  const totalNodes = 2 * n
  const dist = new Float64Array(totalNodes).fill(Infinity)
  const prev = new Int32Array(totalNodes).fill(-1)
  const done = new Uint8Array(totalNodes)
  const heap = new MinHeap()

  const kmPerUnit = w.settings.kmPerUnit > 0 ? w.settings.kmPerUnit : 1
  const landSpeed = TRAVEL_SPEEDS_KM_PER_DAY[traveler]
  const shipSpeed = TRAVEL_SPEEDS_KM_PER_DAY.ship

  dist[startNode] = 0
  heap.push(startNode, 0)

  while (heap.size) {
    const u = heap.pop()
    if (u === goalNode) {
      const nodes: number[] = []
      for (let cur = goalNode; cur !== -1; cur = prev[cur]) nodes.push(cur)
      nodes.reverse()
      return nodes
    }
    if (done[u]) continue
    done[u] = 1

    const du = dist[u]
    if (u < n) {
      // Camada 0: terra
      const cell = u
      for (let e = mesh.nOff[cell]; e < mesh.nOff[cell + 1]; e++) {
        const j = mesh.nIdx[e]
        if (done[j] || !isLand(w, j)) continue
        let step = (cellDist(w.points, cell, j) * kmPerUnit * landStepFactor(w, j)) / landSpeed
        if (roadCells[j]) step *= ROAD_TIME_FACTOR
        const nd = du + step
        if (nd < dist[j]) {
          dist[j] = nd
          prev[j] = u
          heap.push(j, nd)
        }
      }
      const transfers = ports.landToSea.get(cell)
      if (transfers) {
        for (const tr of transfers) {
          const v = n + tr.seaCell
          if (done[v]) continue
          const nd = du + EMBARK_DAYS
          if (nd < dist[v]) {
            dist[v] = nd
            prev[v] = u
            heap.push(v, nd)
          }
        }
      }
    } else {
      // Camada 1: mar/água
      const cell = u - n
      for (let e = mesh.nOff[cell]; e < mesh.nOff[cell + 1]; e++) {
        const j = mesh.nIdx[e]
        const v = n + j
        if (done[v] || isLand(w, j)) continue
        const step = (cellDist(w.points, cell, j) * kmPerUnit * seaStepFactor(w, mesh, j)) / shipSpeed
        const nd = du + step
        if (nd < dist[v]) {
          dist[v] = nd
          prev[v] = u
          heap.push(v, nd)
        }
      }
      const transfers = ports.seaToLand.get(cell)
      if (transfers) {
        for (const tr of transfers) {
          const v = tr.landCell
          if (done[v]) continue
          const nd = du + EMBARK_DAYS
          if (nd < dist[v]) {
            dist[v] = nd
            prev[v] = u
            heap.push(v, nd)
          }
        }
      }
    }
  }
  return null
}

function planMultimodal(w: World, waypoints: readonly MeasurePoint[], traveler: LandTraveler): TravelPlan {
  const mesh = getMesh(w)
  const n = mesh.n
  const roadCells = buildRoadCells(w, mesh)
  const portGraph = buildPortGraph(w, mesh)

  const drafts: RawLegDraft[] = []
  const visitedPorts: PortRef[] = []
  const seenPortIds = new Set<number>()
  let transfers = 0

  const recordPort = (m: Marker): PortRef => {
    const ref: PortRef = { id: m.id, name: m.name }
    if (!seenPortIds.has(m.id)) {
      seenPortIds.add(m.id)
      visitedPorts.push(ref)
    }
    return ref
  }

  for (let segIdx = 1; segIdx < waypoints.length; segIdx++) {
    const a = waypoints[segIdx - 1]
    const b = waypoints[segIdx]
    const startRes = resolveMultimodalNode(w, mesh, a)
    const goalRes = resolveMultimodalNode(w, mesh, b)
    if (!startRes) {
      return unreachablePlan('multimodal', traveler, `Ponto de origem do trecho ${segIdx} está em uma célula inacessível.`)
    }
    if (!goalRes) {
      return unreachablePlan('multimodal', traveler, `Ponto de destino do trecho ${segIdx} está em uma célula inacessível.`)
    }

    const startNode = startRes.layer * n + startRes.cell
    const goalNode = goalRes.layer * n + goalRes.cell

    if (
      (startNode === goalNode || startRes.layer === goalRes.layer) &&
      Math.hypot(b.x - a.x, b.y - a.y) < COINCIDENT_EPS
    ) {
      continue
    }

    const nodes = findMultimodalNodes(w, mesh, startNode, goalNode, traveler, roadCells, portGraph)
    if (!nodes) {
      const reason =
        portGraph.count === 0
          ? `Não há rota multimodal disponível no trecho ${segIdx}: pontos em áreas desconectadas e não há portos costeiros no mapa.`
          : `Não há rota multimodal disponível no trecho ${segIdx}: não existe conexão terrestre ou via portos entre origem e destino.`
      return unreachablePlan('multimodal', traveler, reason)
    }

    // Divide a sequência de nós em corridas contíguas na mesma camada (0 = terra, 1 = mar).
    const runs: { layer: 0 | 1; cells: number[]; fromPort?: Marker; toPort?: Marker }[] = []
    for (const u of nodes) {
      const layer: 0 | 1 = u >= n ? 1 : 0
      const cell = layer === 1 ? u - n : u
      const last = runs[runs.length - 1]
      if (!last || last.layer !== layer) {
        runs.push({ layer, cells: [cell] })
      } else {
        last.cells.push(cell)
      }
    }

    for (let r = 0; r + 1 < runs.length; r++) {
      const cur = runs[r]
      const nxt = runs[r + 1]
      const cPrev = cur.cells[cur.cells.length - 1]
      const cNext = nxt.cells[0]
      const pairKey = cur.layer === 0 ? cPrev * n + cNext : cNext * n + cPrev
      const port = portGraph.portByPair.get(pairKey)
      if (port) {
        cur.toPort = port
        nxt.fromPort = port
        recordPort(port)
      }
      transfers++
    }

    const aPt = clampPt(w, a)
    const bPt = clampPt(w, b)

    for (let r = 0; r < runs.length; r++) {
      const run = runs[r]
      const startPt = r === 0 ? aPt : run.fromPort ? clampPt(w, run.fromPort) : [w.points[2 * run.cells[0]], w.points[2 * run.cells[0] + 1]]
      const endPt =
        r === runs.length - 1
          ? bPt
          : run.toPort
            ? clampPt(w, run.toPort)
            : [w.points[2 * run.cells[run.cells.length - 1]], w.points[2 * run.cells[run.cells.length - 1] + 1]]

      const pts: number[] = []
      pushPoint(pts, startPt[0], startPt[1])
      // Para pernas marítimas que partem/chegam em porto costeiro (em terra), inclui a célula d'água do porto para evitar cortar a costa.
      const firstInner = run.layer === 1 && run.fromPort ? 0 : 1
      const lastInner = run.layer === 1 && run.toPort ? run.cells.length - 1 : run.cells.length - 2
      for (let k = firstInner; k <= lastInner; k++) {
        const c = run.cells[k]
        pushPoint(pts, w.points[2 * c], w.points[2 * c + 1])
      }
      pushPoint(pts, endPt[0], endPt[1])

      if (pts.length < 4 || polylineLength(pts) < COINCIDENT_EPS) continue

      const medium: 'land' | 'sea' = run.layer === 0 ? 'land' : 'sea'
      const fromPort = run.fromPort ? { id: run.fromPort.id, name: run.fromPort.name } : undefined
      const toPort = run.toPort ? { id: run.toPort.id, name: run.toPort.name } : undefined

      const prevDraft = drafts[drafts.length - 1]
      if (prevDraft && prevDraft.medium === medium && !prevDraft.toPort && !fromPort) {
        prevDraft.points = stitchRouteLegs([prevDraft.points, pts])
        if (toPort) prevDraft.toPort = toPort
      } else {
        drafts.push({ medium, fromPort, toPort, points: pts })
      }
    }
  }

  if (drafts.length === 0 && transfers === 0) {
    return zeroPlan('multimodal', traveler, clampPt(w, waypoints[0]))
  }

  let totalUnits = 0
  let totalKm = 0
  let totalCells = 0
  let footDays = 0
  let horseDays = 0
  let shipDays = 0
  let totalRiverCrossings = 0
  const legs: TravelLeg[] = []

  for (const d of drafts) {
    if (d.medium === 'land') {
      const m = measurePath(flatToMeasurePoints(d.points), w.settings, w.routes)
      const rc = findRiverCrossings(w, d.points).length
      const legDays = traveler === 'foot' ? m.days.foot : m.days.horse
      totalUnits += m.units
      totalKm += m.km
      totalCells += m.cells
      footDays += m.days.foot
      horseDays += m.days.horse
      totalRiverCrossings += rc
      legs.push({
        medium: 'land',
        ...(d.fromPort ? { fromPort: d.fromPort } : {}),
        ...(d.toPort ? { toPort: d.toPort } : {}),
        units: m.units,
        km: m.km,
        cells: m.cells,
        days: legDays,
        riverCrossings: rc,
        roadFraction: m.roadFraction,
        points: d.points,
      })
    } else {
      const m = measurePath(flatToMeasurePoints(d.points), w.settings)
      totalUnits += m.units
      totalKm += m.km
      totalCells += m.cells
      shipDays += m.days.ship
      legs.push({
        medium: 'sea',
        ...(d.fromPort ? { fromPort: d.fromPort } : {}),
        ...(d.toPort ? { toPort: d.toPort } : {}),
        units: m.units,
        km: m.km,
        cells: m.cells,
        days: m.days.ship,
        riverCrossings: 0,
        roadFraction: 0,
        points: d.points,
      })
    }
  }

  const landDays = traveler === 'foot' ? footDays : horseDays
  const totalDays = landDays + shipDays + transfers * EMBARK_DAYS
  const allPoints = legs.length > 0 ? stitchRouteLegs(legs.map((l) => l.points)) : [...clampPt(w, waypoints[0])]

  return {
    mode: 'multimodal',
    traveler,
    reachable: true,
    units: totalUnits,
    km: totalKm,
    cells: totalCells,
    transfers,
    days: {
      foot: footDays,
      horse: horseDays,
      ship: shipDays,
      total: totalDays,
    },
    legs,
    ports: visitedPorts,
    riverCrossings: totalRiverCrossings,
    points: allPoints,
  }
}

/**
 * Calcula o plano de viagem entre `waypoints` consecutivos nos modos `'land'`, `'sea'` ou `'multimodal'`
 * (terra + mar conectados por portos costeiros). Determinístico e puro.
 */
export function planRoute(
  w: World,
  waypoints: readonly MeasurePoint[],
  mode: TravelMode = 'multimodal',
  traveler: LandTraveler = 'horse',
): TravelPlan {
  if (waypoints.length < 2) {
    return unreachablePlan(mode, traveler, 'Informe ao menos 2 pontos para planejar a rota.')
  }
  if (mode === 'land' || mode === 'sea') {
    return planSingleMedium(w, waypoints, mode, traveler)
  }
  return planMultimodal(w, waypoints, traveler)
}
