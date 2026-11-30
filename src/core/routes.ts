// Estradas e rotas marítimas: pathfinding determinístico na malha, geração automática sem trechos duplicados
// e utilitários geométricos (distância, cruzamento de rios para pontes). Tudo puro, sem DOM.
import { isWaterBiome, relAltitude } from './biomes'
import { MinHeap } from './heap'
import { clamp } from './math'
import { getMesh, isLand, type Mesh } from './mesh'
import { POINT_DECIMALS, round, type Marker, type Route, type RouteKind, type World } from './world'

const MOUNTAIN_COST = 12 // montanhas custam caro para estradas contornarem por vales e passos
const SHORE_COST = 1.15 // leve folga da costa para rotas marítimas não rasparem o litoral
const SHARED_EDGE_FACTOR = 0.45 // desconto em arestas já usadas para estradas convergirem em troncos comuns
const SETTLEMENT_KINDS = new Set<Marker['kind']>(['capital', 'city', 'town', 'village', 'port'])

export type RouteMode = 'land' | 'sea'

export interface RiverCrossing {
  x: number
  y: number
  /** Direção da estrada no ponto de cruzamento, em radianos. */
  angle: number
  /** Largura visual estimada do rio nesse trecho (mesma fórmula de drawRivers). */
  riverWidth: number
}

const edgeKey = (a: number, b: number) => (a < b ? `${a}:${b}` : `${b}:${a}`)

/** Distância ao quadrado de um ponto (px, py) até o segmento (ax, ay)-(bx, by). */
export function distToSegmentSq(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax
  const dy = by - ay
  const lenSq = dx * dx + dy * dy
  if (lenSq < 1e-9) return (px - ax) ** 2 + (py - ay) ** 2
  const t = clamp(((px - ax) * dx + (py - ay) * dy) / lenSq, 0, 1)
  const cx = ax + t * dx
  const cy = ay + t * dy
  return (px - cx) ** 2 + (py - cy) ** 2
}

/** Menor distância ao quadrado de (x, y) até uma polilinha flat [x0, y0, ...]. */
export function pointToPolylineDistSq(pts: readonly number[], x: number, y: number): number {
  let best = Infinity
  for (let i = 0; i + 3 < pts.length; i += 2) {
    const d = distToSegmentSq(x, y, pts[i], pts[i + 1], pts[i + 2], pts[i + 3])
    if (d < best) best = d
  }
  return best
}

/** Comprimento total em unidades do mapa de uma polilinha flat [x0, y0, ...]. */
export function routeLengthUnits(pts: readonly number[]): number {
  let total = 0
  for (let i = 0; i + 3 < pts.length; i += 2) {
    total += Math.hypot(pts[i + 2] - pts[i], pts[i + 3] - pts[i + 1])
  }
  return total
}

/** Ponto na metade do comprimento da rota (usado para centralizar a câmera). */
export function routeMidpoint(pts: readonly number[]): { x: number; y: number } | null {
  if (pts.length < 2) return null
  if (pts.length < 4) return { x: pts[0], y: pts[1] }
  const half = routeLengthUnits(pts) / 2
  if (half <= 0) return { x: pts[0], y: pts[1] }
  let acc = 0
  for (let i = 0; i + 3 < pts.length; i += 2) {
    const [ax, ay, bx, by] = [pts[i], pts[i + 1], pts[i + 2], pts[i + 3]]
    const seg = Math.hypot(bx - ax, by - ay)
    if (acc + seg >= half && seg > 0) {
      const t = (half - acc) / seg
      return { x: ax + (bx - ax) * t, y: ay + (by - ay) * t }
    }
    acc += seg
  }
  return { x: pts[pts.length - 2], y: pts[pts.length - 1] }
}

/** Célula navegável mais próxima de (x, y): terra exige célula de terra; mar aceita porto costeiro (até 2 anéis). */
export function resolveRouteCell(w: World, mesh: Mesh, x: number, y: number, mode: RouteMode): number {
  const c0 = mesh.delaunay.find(x, y)
  const ok = (c: number) => (mode === 'land' ? isLand(w, c) : !isLand(w, c))
  if (ok(c0)) return c0
  if (mode === 'land') return -1

  // Porto fica em célula costeira de terra: procura a célula de água vizinha mais próxima (até 2 anéis).
  const spacing = Math.sqrt((w.width * w.height) / Math.max(1, mesh.n))
  const maxDist = spacing * 3
  const seen = new Set<number>([c0])
  let frontier = [c0]
  let best = -1
  let bestD = Infinity
  for (let depth = 0; depth < 2 && best < 0; depth++) {
    const next: number[] = []
    for (const u of frontier) {
      for (let e = mesh.nOff[u]; e < mesh.nOff[u + 1]; e++) {
        const v = mesh.nIdx[e]
        if (seen.has(v)) continue
        seen.add(v)
        const d = Math.hypot(w.points[2 * v] - x, w.points[2 * v + 1] - y)
        if (d > maxDist) continue
        if (ok(v)) {
          if (d < bestD || (d === bestD && v < best)) {
            best = v
            bestD = d
          }
        } else {
          next.push(v)
        }
      }
    }
    frontier = next
  }
  return best
}

function touchesLand(w: World, mesh: Mesh, cell: number): boolean {
  for (let e = mesh.nOff[cell]; e < mesh.nOff[cell + 1]; e++) {
    if (isLand(w, mesh.nIdx[e])) return true
  }
  return false
}

/** A* determinístico sobre a malha de Voronoi (MinHeap desempata por índice). Retorna células ou null. */
export function findCellPath(
  w: World,
  start: number,
  goal: number,
  mode: RouteMode,
  usedEdges?: ReadonlyMap<string, RouteKind>,
): number[] | null {
  const mesh = getMesh(w)
  const ok = (c: number) => (mode === 'land' ? isLand(w, c) : !isLand(w, c))
  if (start < 0 || goal < 0 || !ok(start) || !ok(goal)) return null
  if (start === goal) return [start]

  const n = mesh.n
  const gScore = new Float64Array(n).fill(Infinity)
  const prev = new Int32Array(n).fill(-1)
  const done = new Uint8Array(n)
  const heap = new MinHeap()
  const gx = w.points[2 * goal]
  const gy = w.points[2 * goal + 1]
  const hScale = usedEdges ? SHARED_EDGE_FACTOR : 1

  const dist = (a: number, b: number) => Math.hypot(w.points[2 * a] - w.points[2 * b], w.points[2 * a + 1] - w.points[2 * b + 1])

  gScore[start] = 0
  heap.push(start, Math.hypot(w.points[2 * start] - gx, w.points[2 * start + 1] - gy) * hScale)

  while (heap.size) {
    const i = heap.pop()
    if (i === goal) {
      const cells: number[] = []
      for (let c = goal; c !== -1; c = prev[c]) cells.push(c)
      cells.reverse()
      return cells
    }
    if (done[i]) continue
    done[i] = 1
    for (let e = mesh.nOff[i]; e < mesh.nOff[i + 1]; e++) {
      const j = mesh.nIdx[e]
      if (done[j] || !ok(j)) continue
      let factor = 1
      if (mode === 'land') {
        const alt = relAltitude(w.elevation[j], w.seaLevel)
        factor = 1 + MOUNTAIN_COST * alt * alt
      } else if (touchesLand(w, mesh, j)) {
        factor = SHORE_COST
      }
      if (usedEdges?.has(edgeKey(i, j))) factor *= SHARED_EDGE_FACTOR
      const ng = gScore[i] + dist(i, j) * factor
      if (ng < gScore[j]) {
        gScore[j] = ng
        prev[j] = i
        const h = Math.hypot(w.points[2 * j] - gx, w.points[2 * j + 1] - gy) * hScale
        heap.push(j, ng + h)
      }
    }
  }
  return null
}

/** Ponto inicial/final de rota marítima: se o marcador está na costa, entra um pouco na célula de água. */
function seaEndpoint(w: World, mesh: Mesh, pt: { x: number; y: number }, waterCell: number): [number, number] {
  const cx = clamp(pt.x, 0, w.width)
  const cy = clamp(pt.y, 0, w.height)
  if (!isLand(w, mesh.delaunay.find(cx, cy))) return [round(cx, POINT_DECIMALS), round(cy, POINT_DECIMALS)]
  const wx = w.points[2 * waterCell]
  const wy = w.points[2 * waterCell + 1]
  // Aproxima da costa mantendo o ponto estritamente na célula de água.
  const hx = round(0.4 * cx + 0.6 * wx, POINT_DECIMALS)
  const hy = round(0.4 * cy + 0.6 * wy, POINT_DECIMALS)
  if (!isLand(w, mesh.delaunay.find(hx, hy))) return [hx, hy]
  return [round(wx, POINT_DECIMALS), round(wy, POINT_DECIMALS)]
}

function pushPoint(out: number[], x: number, y: number) {
  const rx = round(x, POINT_DECIMALS)
  const ry = round(y, POINT_DECIMALS)
  if (out.length >= 2 && out[out.length - 2] === rx && out[out.length - 1] === ry) return
  out.push(rx, ry)
}

/** Calcula o caminho de menor custo entre dois pontos do mapa no modo da rota, em coordenadas flat [x0, y0, ...]. */
export function findRoutePath(
  w: World,
  kind: RouteKind,
  from: { x: number; y: number },
  to: { x: number; y: number },
): number[] | null {
  const mode: RouteMode = kind === 'sea' ? 'sea' : 'land'
  const mesh = getMesh(w)
  const s = resolveRouteCell(w, mesh, from.x, from.y, mode)
  const g = resolveRouteCell(w, mesh, to.x, to.y, mode)
  if (s < 0 || g < 0) return null

  const startPt: [number, number] =
    mode === 'sea' ? seaEndpoint(w, mesh, from, s) : [round(clamp(from.x, 0, w.width), POINT_DECIMALS), round(clamp(from.y, 0, w.height), POINT_DECIMALS)]
  const endPt: [number, number] =
    mode === 'sea' ? seaEndpoint(w, mesh, to, g) : [round(clamp(to.x, 0, w.width), POINT_DECIMALS), round(clamp(to.y, 0, w.height), POINT_DECIMALS)]

  if (s === g) {
    if (Math.hypot(endPt[0] - startPt[0], endPt[1] - startPt[1]) < 0.5) return null
    return [startPt[0], startPt[1], endPt[0], endPt[1]]
  }

  const cells = findCellPath(w, s, g, mode)
  if (!cells || cells.length < 2) return null

  const pts: number[] = []
  pushPoint(pts, startPt[0], startPt[1])
  for (let k = 1; k < cells.length - 1; k++) {
    const c = cells[k]
    pushPoint(pts, w.points[2 * c], w.points[2 * c + 1])
  }
  pushPoint(pts, endPt[0], endPt[1])
  return pts.length >= 4 ? pts : null
}

/** Decompõe um conjunto de arestas únicas em cadeias máximas sem sobreposição (quebra em entroncamentos e troca de tipo). */
function edgesToRoutes(
  w: World,
  usedEdges: ReadonlyMap<string, RouteKind>,
  anchors: ReadonlyMap<number, [number, number]>,
  startId: number,
): { routes: Route[]; nextId: number } {
  const adj = new Map<number, { to: number; kind: RouteKind; key: string }[]>()
  for (const [key, kind] of usedEdges) {
    const sep = key.indexOf(':')
    const a = Number(key.slice(0, sep))
    const b = Number(key.slice(sep + 1))
    const la = adj.get(a)
    if (la) la.push({ to: b, kind, key })
    else adj.set(a, [{ to: b, kind, key }])
    const lb = adj.get(b)
    if (lb) lb.push({ to: a, kind, key })
    else adj.set(b, [{ to: a, kind, key }])
  }

  const nodes = [...adj.keys()].sort((a, b) => a - b)
  for (const u of nodes) adj.get(u)!.sort((x, y) => x.to - y.to)

  const isSplit = (u: number) => {
    const list = adj.get(u)!
    return list.length !== 2 || list[0].kind !== list[1].kind
  }

  const visited = new Set<string>()
  const routes: Route[] = []
  let nextId = startId

  const walk = (start: number, first: { to: number; kind: RouteKind; key: string }) => {
    visited.add(first.key)
    const chain = [start, first.to]
    let cur = first.to
    while (!isSplit(cur)) {
      const next = adj.get(cur)!.find((e) => !visited.has(e.key) && e.kind === first.kind)
      if (!next) break
      visited.add(next.key)
      chain.push(next.to)
      cur = next.to
    }
    const pts: number[] = []
    for (let k = 0; k < chain.length; k++) {
      const c = chain[k]
      const anchor = (k === 0 || k === chain.length - 1) ? anchors.get(c) : undefined
      if (anchor) pushPoint(pts, anchor[0], anchor[1])
      else pushPoint(pts, w.points[2 * c], w.points[2 * c + 1])
    }
    if (pts.length >= 4) {
      routes.push({ id: nextId++, kind: first.kind, points: pts, auto: true })
    }
  }

  // Primeiro: todas as cadeias que partem de pontas ou bifurcações.
  for (const u of nodes) {
    if (!isSplit(u)) continue
    for (const e of adj.get(u)!) {
      if (!visited.has(e.key)) walk(u, e)
    }
  }
  // Depois: eventuais ciclos puros (todos os vértices com grau 2 e mesmo tipo).
  for (const u of nodes) {
    for (const e of adj.get(u)!) {
      if (!visited.has(e.key)) walk(u, e)
    }
  }

  return { routes, nextId }
}

/**
 * Gera estradas e trilhas automáticas ligando capitais às cidades do mesmo reino e capitais de reinos vizinhos.
 * Preserva rotas manuais e rotas marítimas. Determinístico.
 */
export function generateRoads(w: World): World {
  const mesh = getMesh(w)
  const kept = w.routes.filter((r) => !(r.auto && r.kind !== 'sea'))
  const markerById = new Map(w.markers.map((m) => [m.id, m]))
  const anchors = new Map<number, [number, number]>()
  const landCellOf = (m: Marker): number => {
    const c = resolveRouteCell(w, mesh, m.x, m.y, 'land')
    if (c >= 0 && !anchors.has(c)) anchors.set(c, [round(m.x, POINT_DECIMALS), round(m.y, POINT_DECIMALS)])
    return c
  }

  const pairs: { a: number; b: number; kind: 'road' | 'trail'; dist: number }[] = []
  const seenPair = new Set<string>()
  const addPair = (a: number, b: number, kind: 'road' | 'trail') => {
    if (a < 0 || b < 0 || a === b) return
    const key = edgeKey(a, b)
    if (seenPair.has(key)) return
    seenPair.add(key)
    const dist = Math.hypot(w.points[2 * a] - w.points[2 * b], w.points[2 * a + 1] - w.points[2 * b + 1])
    pairs.push({ a, b, kind, dist })
  }

  // 1. Capitais de reinos com fronteira terrestre em comum -> estrada principal.
  const neighborKingdoms = new Set<string>()
  for (let i = 0; i < mesh.n; i++) {
    const si = w.stateId[i]
    if (!si || !isLand(w, i)) continue
    for (let e = mesh.nOff[i]; e < mesh.nOff[i + 1]; e++) {
      const j = mesh.nIdx[e]
      const sj = w.stateId[j]
      if (sj && sj !== si && isLand(w, j)) neighborKingdoms.add(edgeKey(si, sj))
    }
  }
  const stateById = new Map(w.states.map((s) => [s.id, s]))
  const borderPairs = [...neighborKingdoms].sort()
  for (const bp of borderPairs) {
    const [sa, sb] = bp.split(':').map(Number)
    const ca = stateById.get(sa)?.capital
    const cb = stateById.get(sb)?.capital
    const ma = ca != null ? markerById.get(ca) : undefined
    const mb = cb != null ? markerById.get(cb) : undefined
    if (ma && mb) addPair(landCellOf(ma), landCellOf(mb), 'road')
  }

  // 2. Dentro de cada reino: capital <-> cidades/vilas/portos do reino.
  const settlements = w.markers
    .filter((m) => SETTLEMENT_KINDS.has(m.kind))
    .sort((a, b) => a.id - b.id)

  const statesSorted = [...w.states].sort((a, b) => a.id - b.id)
  if (statesSorted.length > 0) {
    for (const st of statesSorted) {
      const capMarker = st.capital != null ? markerById.get(st.capital) : undefined
      const capCell = capMarker ? landCellOf(capMarker) : -1
      const inState = settlements.filter((m) => m.id !== st.capital && w.stateId[mesh.delaunay.find(m.x, m.y)] === st.id)
      if (capCell >= 0) {
        for (const m of inState) {
          addPair(capCell, landCellOf(m), m.kind === 'village' ? 'trail' : 'road')
        }
      } else if (inState.length >= 2) {
        // Reino sem capital: conecta povoados em árvore geradora mínima por proximidade.
        connectMstLand(inState.map(landCellOf).filter((c) => c >= 0), w, (a, b) => addPair(a, b, 'trail'))
      }
    }
  } else if (settlements.length >= 2) {
    // Mapa sem reinos: conecta povoados terrestres entre si.
    connectMstLand(settlements.map(landCellOf).filter((c) => c >= 0), w, (a, b) => addPair(a, b, 'road'))
  }

  // Estradas principais primeiro (mais curtas antes) para que rotas mais longas reaproveitem os troncos.
  pairs.sort((x, y) => {
    if (x.kind !== y.kind) return x.kind === 'road' ? -1 : 1
    return x.dist - y.dist || x.a - y.a || x.b - y.b
  })

  const usedEdges = new Map<string, RouteKind>()
  for (const p of pairs) {
    const cells = findCellPath(w, p.a, p.b, 'land', usedEdges)
    if (!cells) continue
    for (let k = 1; k < cells.length; k++) {
      const key = edgeKey(cells[k - 1], cells[k])
      // Estrada principal prevalece sobre trilha no trecho compartilhado.
      if (usedEdges.get(key) !== 'road') usedEdges.set(key, p.kind)
    }
  }

  const { routes: generated, nextId } = edgesToRoutes(w, usedEdges, anchors, w.nextId)
  if (generated.length === 0 && kept.length === w.routes.length) return w
  return { ...w, routes: [...kept, ...generated], nextId }
}

function connectMstLand(cells: number[], w: World, onEdge: (a: number, b: number) => void) {
  const unique = [...new Set(cells)]
  if (unique.length < 2) return
  const connected = [unique[0]]
  const rest = unique.slice(1)
  while (rest.length) {
    let bestR = 0
    let bestC = connected[0]
    let bestD = Infinity
    for (let ri = 0; ri < rest.length; ri++) {
      const r = rest[ri]
      for (const c of connected) {
        const d = Math.hypot(w.points[2 * r] - w.points[2 * c], w.points[2 * r + 1] - w.points[2 * c + 1])
        if (d < bestD) {
          bestD = d
          bestR = ri
          bestC = c
        }
      }
    }
    const chosen = rest.splice(bestR, 1)[0]
    onEdge(bestC, chosen)
    connected.push(chosen)
  }
}

/**
 * Gera rotas marítimas entre portos (`kind: 'port'`) conectados pelo mesmo corpo d'água,
 * ligando cada porto ao mais próximo ainda desconectado por distância real de navegação (Prim na malha).
 * Preserva rotas manuais e estradas terrestres. Determinístico.
 */
export function generateSeaRoutes(w: World): World {
  const mesh = getMesh(w)
  const kept = w.routes.filter((r) => !(r.auto && r.kind === 'sea'))
  const ports = w.markers
    .filter((m) => m.kind === 'port')
    .sort((a, b) => a.id - b.id)
    .map((m) => {
      const cell = resolveRouteCell(w, mesh, m.x, m.y, 'sea')
      return cell >= 0 ? { marker: m, cell, endPt: seaEndpoint(w, mesh, m, cell) } : null
    })
    .filter((p): p is { marker: Marker; cell: number; endPt: [number, number] } => p !== null)

  // Agrupa portos pela célula de água (um por célula) e descarta se houver menos de 2.
  const portByCell = new Map<number, [number, number]>()
  for (const p of ports) if (!portByCell.has(p.cell)) portByCell.set(p.cell, p.endPt)
  const portCells = [...portByCell.keys()].sort((a, b) => a - b)

  if (portCells.length < 2) {
    return kept.length === w.routes.length ? w : { ...w, routes: kept }
  }

  // Componentes conexos de água a partir das células dos portos (descarta portos isolados em outro mar/lago).
  const comp = new Int32Array(mesh.n).fill(-1)
  const groups = new Map<number, number[]>()
  let compId = 0
  for (const start of portCells) {
    if (comp[start] !== -1) {
      groups.get(comp[start])!.push(start)
      continue
    }
    const id = compId++
    comp[start] = id
    const queue = [start]
    for (let q = 0; q < queue.length; q++) {
      const u = queue[q]
      for (let e = mesh.nOff[u]; e < mesh.nOff[u + 1]; e++) {
        const v = mesh.nIdx[e]
        if (comp[v] === -1 && !isLand(w, v)) {
          comp[v] = id
          queue.push(v)
        }
      }
    }
    groups.set(id, [start])
  }

  const usedEdges = new Map<string, RouteKind>()
  const dist = (a: number, b: number) => Math.hypot(w.points[2 * a] - w.points[2 * b], w.points[2 * a + 1] - w.points[2 * b + 1])

  // Prim por Dijkstra multi-fonte na malha d'água: conecta sempre o porto desconectado mais próximo por navegação real.
  for (const group of groups.values()) {
    if (group.length < 2) continue
    const connected = new Set<number>([group[0]])
    const remaining = new Set<number>(group.slice(1))

    while (remaining.size > 0) {
      const cost = new Float64Array(mesh.n).fill(Infinity)
      const prev = new Int32Array(mesh.n).fill(-1)
      const done = new Uint8Array(mesh.n)
      const heap = new MinHeap()
      for (const s of connected) {
        cost[s] = 0
        heap.push(s, 0)
      }
      let reached = -1
      while (heap.size) {
        const i = heap.pop()
        if (done[i]) continue
        done[i] = 1
        if (remaining.has(i)) {
          reached = i
          break
        }
        for (let e = mesh.nOff[i]; e < mesh.nOff[i + 1]; e++) {
          const j = mesh.nIdx[e]
          if (done[j] || isLand(w, j)) continue
          let factor = touchesLand(w, mesh, j) ? SHORE_COST : 1
          if (usedEdges.has(edgeKey(i, j))) factor *= SHARED_EDGE_FACTOR
          const nc = cost[i] + dist(i, j) * factor
          if (nc < cost[j]) {
            cost[j] = nc
            prev[j] = i
            heap.push(j, nc)
          }
        }
      }
      if (reached < 0) break
      for (let c = reached; prev[c] !== -1; c = prev[c]) {
        usedEdges.set(edgeKey(c, prev[c]), 'sea')
      }
      remaining.delete(reached)
      connected.add(reached)
    }
  }

  const { routes: generated, nextId } = edgesToRoutes(w, usedEdges, portByCell, w.nextId)
  if (generated.length === 0 && kept.length === w.routes.length) return w
  return { ...w, routes: [...kept, ...generated], nextId }
}

/** Gera estradas terrestres e rotas marítimas automáticas preservando todas as rotas manuais. */
export function generateAllRoutes(w: World): World {
  return generateSeaRoutes(generateRoads(w))
}

interface RiverSeg {
  ax: number
  ay: number
  bx: number
  by: number
  minX: number
  minY: number
  maxX: number
  maxY: number
  width: number
}

const riverSegsMemo = new WeakMap<World['rivers'], { points: Float32Array; segs: RiverSeg[] }>()

function getRiverSegments(w: World): RiverSeg[] {
  const cached = riverSegsMemo.get(w.rivers)
  if (cached && cached.points === w.points) return cached.segs
  const maxFlow = Math.max(1, ...w.rivers.map((r) => r.flow[r.flow.length - 1] ?? 1))
  const segs: RiverSeg[] = []
  for (const r of w.rivers) {
    const n = r.cells.length
    if (n < 2) continue
    const coords: [number, number][] = r.cells.map((c) => [w.points[2 * c], w.points[2 * c + 1]])
    const end = r.cells[n - 1]
    if (!isLand(w, end)) {
      coords[n - 1] = [(coords[n - 2][0] + coords[n - 1][0]) / 2, (coords[n - 2][1] + coords[n - 1][1]) / 2]
    }
    for (let k = 1; k < n; k++) {
      const [ax, ay] = coords[k - 1]
      const [bx, by] = coords[k]
      segs.push({
        ax,
        ay,
        bx,
        by,
        minX: Math.min(ax, bx),
        minY: Math.min(ay, by),
        maxX: Math.max(ax, bx),
        maxY: Math.max(ay, by),
        width: 0.6 + 2.4 * Math.sqrt((r.flow[k] ?? 0) / maxFlow),
      })
    }
  }
  riverSegsMemo.set(w.rivers, { points: w.points, segs })
  return segs
}

function segmentIntersection(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): { x: number; y: number; t: number } | null {
  const rx = bx - ax
  const ry = by - ay
  const sx = dx - cx
  const sy = dy - cy
  const denom = rx * sy - ry * sx
  if (Math.abs(denom) < 1e-6) return null // paralelos ou colineares (estrada beirando o rio)
  const qpx = cx - ax
  const qpy = cy - ay
  const t = (qpx * sy - qpy * sx) / denom
  const u = (qpx * ry - qpy * rx) / denom
  const eps = 1e-6
  if (t < -eps || t > 1 + eps || u < -eps || u > 1 + eps) return null
  const ct = clamp(t, 0, 1)
  return { x: ax + ct * rx, y: ay + ct * ry, t: ct }
}

/**
 * Detecta onde uma polilinha terrestre cruza rios de `w.rivers` para desenhar pontes.
 * Agrupa cruzamentos muito próximos (< 10 u) na mesma rota para não duplicar pontes em vértices compartilhados.
 */
export function findRiverCrossings(w: World, pts: readonly number[]): RiverCrossing[] {
  if (pts.length < 4 || !w.rivers.length) return []
  const rSegs = getRiverSegments(w)
  if (!rSegs.length) return []

  const totalLen = routeLengthUnits(pts)
  const endMargin = totalLen > 16 ? 4 : 0
  const sx0 = pts[0]
  const sy0 = pts[1]
  const ex0 = pts[pts.length - 2]
  const ey0 = pts[pts.length - 1]

  // shortcut: testa segmentos retos do rio em vez da curva quadrática desenhada; o desvio (1-2 u) fica coberto pela ponte.
  const raw: RiverCrossing[] = []
  for (let i = 0; i + 3 < pts.length; i += 2) {
    const [ax, ay, bx, by] = [pts[i], pts[i + 1], pts[i + 2], pts[i + 3]]
    const minX = Math.min(ax, bx)
    const minY = Math.min(ay, by)
    const maxX = Math.max(ax, bx)
    const maxY = Math.max(ay, by)
    const segAngle = Math.atan2(by - ay, bx - ax)

    for (const rs of rSegs) {
      if (maxX < rs.minX || minX > rs.maxX || maxY < rs.minY || minY > rs.maxY) continue
      const hit = segmentIntersection(ax, ay, bx, by, rs.ax, rs.ay, rs.bx, rs.by)
      if (!hit) continue
      if (endMargin > 0 && (Math.hypot(hit.x - sx0, hit.y - sy0) < endMargin || Math.hypot(hit.x - ex0, hit.y - ey0) < endMargin)) {
        continue
      }
      // Se o cruzamento cai no vértice compartilhado, usa a direção média entre os dois segmentos da estrada.
      let angle = segAngle
      if (hit.t > 0.99 && i + 5 < pts.length) angle = Math.atan2(pts[i + 5] - ay, pts[i + 4] - ax)
      else if (hit.t < 0.01 && i >= 2) angle = Math.atan2(by - pts[i - 1], bx - pts[i - 2])
      raw.push({ x: hit.x, y: hit.y, angle, riverWidth: rs.width })
    }
  }

  // Deduplica cruzamentos muito próximos na mesma estrada (ex.: vértice da estrada sobre célula de rio).
  const out: RiverCrossing[] = []
  const DEDUP_SQ = 10 * 10
  for (const c of raw) {
    const dup = out.find((o) => (o.x - c.x) ** 2 + (o.y - c.y) ** 2 < DEDUP_SQ)
    if (!dup) out.push(c)
    else if (c.riverWidth > dup.riverWidth) dup.riverWidth = c.riverWidth
  }
  return out
}

/** Verifica se uma célula pertence a algum rio (útil para testes e consultas). */
export function isWaterCell(w: World, cell: number): boolean {
  return isWaterBiome(w.biome[cell])
}
