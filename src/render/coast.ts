// Pure geometry: turns loose coast edge segments into smooth polylines, and builds closed land silhouettes
// even when land touches the map borders ('inland' and 'coast' templates). No DOM.
import { coastEdges, getMesh, isLand, type Mesh } from '../core/mesh'
import type { World } from '../core/world'
import { PathData } from './path'

export interface Polyline {
  /** Flat x,y points. */
  pts: number[]
  closed: boolean
}

export interface LandGeometry {
  /** Apenas arestas terra↔água (para traço da costa e hachura do mar; exclui bordas secas do mapa). */
  coast: Polyline[]
  /** Loops 100% fechados da silhueta de terra (para fill/clip evenodd de água, biomas, reinos e máscara de hachura). */
  landFill: Polyline[]
}

/** Chains x1,y1,x2,y2 segments that share endpoints into polylines (closed loops where possible). */
export function chainEdges(edges: Float32Array): Polyline[] {
  const m = edges.length / 4
  const at = new Map<string, number[]>()
  const key = (x: number, y: number) => x + ',' + y
  for (let e = 0; e < m; e++) {
    for (const end of [0, 2]) {
      const k = key(edges[4 * e + end], edges[4 * e + end + 1])
      const list = at.get(k)
      if (list) list.push(e)
      else at.set(k, [e])
    }
  }
  const used = new Uint8Array(m)
  const lines: Polyline[] = []
  for (let s = 0; s < m; s++) {
    if (used[s]) continue
    used[s] = 1
    const sx = edges[4 * s]
    const sy = edges[4 * s + 1]
    const pts = [sx, sy]
    let x = edges[4 * s + 2]
    let y = edges[4 * s + 3]
    for (;;) {
      pts.push(x, y)
      const next = at.get(key(x, y))?.find((e) => !used[e])
      if (next === undefined) break
      used[next] = 1
      const flip = edges[4 * next] === x && edges[4 * next + 1] === y
      x = flip ? edges[4 * next + 2] : edges[4 * next]
      y = flip ? edges[4 * next + 3] : edges[4 * next + 1]
    }
    const closed = pts.length > 4 && pts[pts.length - 2] === sx && pts[pts.length - 1] === sy
    if (closed) pts.length -= 2 // drop the repeated start point
    lines.push({ pts, closed })
  }
  return lines
}

/** Chaikin corner cutting. Open lines keep their endpoints. */
export function smooth(line: Polyline, iterations = 2): Polyline {
  let p = line.pts
  for (let it = 0; it < iterations; it++) {
    const n = p.length / 2
    if (n < 3) break
    const out: number[] = []
    const segs = line.closed ? n : n - 1
    if (!line.closed) out.push(p[0], p[1])
    for (let i = 0; i < segs; i++) {
      const j = (i + 1) % n
      const [ax, ay, bx, by] = [p[2 * i], p[2 * i + 1], p[2 * j], p[2 * j + 1]]
      out.push(0.75 * ax + 0.25 * bx, 0.75 * ay + 0.25 * by, 0.25 * ax + 0.75 * bx, 0.25 * ay + 0.75 * by)
    }
    if (!line.closed) out.push(p[p.length - 2], p[p.length - 1])
    p = out
  }
  return { pts: p, closed: line.closed }
}

/** Converte uma lista de polilinhas em string SVG `d`. */
export function polylinesToPathData(lines: readonly Polyline[]): string {
  const d = new PathData()
  for (const { pts, closed } of lines) {
    if (pts.length < 4) continue
    d.moveTo(pts[0], pts[1])
    for (let k = 2; k < pts.length; k += 2) d.lineTo(pts[k], pts[k + 1])
    if (closed) d.closePath()
  }
  return d.d
}

interface DirEdge {
  x1: number
  y1: number
  x2: number
  y2: number
  k1: string
  k2: string
  onBorder: boolean
}

const landGeomMemo = new WeakMap<Uint8Array, { points: Float32Array; geom: LandGeometry }>()

const qKey = (x: number, y: number) => `${Math.round(x * 100)},${Math.round(y * 100)}`

const BORDER_EPS = 0.05

function isOnMapBorder(x1: number, y1: number, x2: number, y2: number, W: number, H: number): boolean {
  return (
    (Math.abs(x1) <= BORDER_EPS && Math.abs(x2) <= BORDER_EPS) ||
    (Math.abs(x1 - W) <= BORDER_EPS && Math.abs(x2 - W) <= BORDER_EPS) ||
    (Math.abs(y1) <= BORDER_EPS && Math.abs(y2) <= BORDER_EPS) ||
    (Math.abs(y1 - H) <= BORDER_EPS && Math.abs(y2 - H) <= BORDER_EPS)
  )
}

/** Remove pontos intermediários colineares de um trecho de borda, preservando extremos e cantos do mapa. */
function simplifyCollinear(pts: number[], closed: boolean): number[] {
  const n = pts.length / 2
  if (n < 3) return pts
  const out: number[] = []
  for (let i = 0; i < n; i++) {
    if (!closed && (i === 0 || i === n - 1)) {
      out.push(pts[2 * i], pts[2 * i + 1])
      continue
    }
    const prev = (i - 1 + n) % n
    const next = (i + 1) % n
    const ax = pts[2 * i] - pts[2 * prev]
    const ay = pts[2 * i + 1] - pts[2 * prev + 1]
    const bx = pts[2 * next] - pts[2 * i]
    const by = pts[2 * next + 1] - pts[2 * i + 1]
    if (Math.abs(ax * by - ay * bx) > 1e-2) out.push(pts[2 * i], pts[2 * i + 1])
  }
  return out.length >= 4 ? out : pts
}

/**
 * Extrai a geometria de costa (`coast`) e os loops sempre fechados de terra (`landFill`).
 * Em mapas cujas bordas são 100% água (continents/archipelago/pangea), usa o caminho rápido idêntico ao original.
 * Quando a terra toca a borda do mapa (inland/coast ou escultura), cancela arestas internas dos polígonos Voronoi
 * para fechar a silhueta contra a moldura sem desenhar linha de costa nem hachura nas bordas secas.
 */
export function buildLandGeometry(world: Pick<World, 'points' | 'biome' | 'width' | 'height'>, mesh: Mesh = getMesh(world)): LandGeometry {
  const cached = landGeomMemo.get(world.biome)
  if (cached && cached.points === world.points) return cached.geom

  let touchesBorder = false
  for (let i = 0; i < mesh.n; i++) {
    if (mesh.isHull[i] && isLand(world, i)) {
      touchesBorder = true
      break
    }
  }

  let geom: LandGeometry
  if (!touchesBorder) {
    const coast = chainEdges(coastEdges(world, mesh)).map((l) => smooth(l))
    geom = { coast, landFill: coast }
  } else {
    geom = buildBorderAwareGeometry(world, mesh)
  }

  landGeomMemo.set(world.biome, { points: world.points, geom })
  return geom
}

function buildBorderAwareGeometry(world: Pick<World, 'points' | 'biome' | 'width' | 'height'>, mesh: Mesh): LandGeometry {
  const { width: W, height: H } = world
  const surviving = new Map<string, DirEdge>()

  for (let i = 0; i < mesh.n; i++) {
    if (!isLand(world, i)) continue
    const poly = mesh.polys[i]
    if (!poly || poly.length < 6) continue
    const m = poly.length / 2
    // Garante orientação consistente (área assinada positiva em coordenadas de tela).
    let area2 = 0
    for (let k = 0; k < m; k++) {
      const next = (k + 1) % m
      area2 += poly[2 * k] * poly[2 * next + 1] - poly[2 * next] * poly[2 * k + 1]
    }
    const rev = area2 < 0
    for (let k = 0; k < m; k++) {
      const a = rev ? (m - k) % m : k
      const b = rev ? (m - k - 1 + m) % m : (k + 1) % m
      const x1 = poly[2 * a]
      const y1 = poly[2 * a + 1]
      const x2 = poly[2 * b]
      const y2 = poly[2 * b + 1]
      const k1 = qKey(x1, y1)
      const k2 = qKey(x2, y2)
      if (k1 === k2) continue
      const revKey = `${k2}>${k1}`
      if (surviving.has(revKey)) {
        surviving.delete(revKey)
      } else {
        surviving.set(`${k1}>${k2}`, { x1, y1, x2, y2, k1, k2, onBorder: isOnMapBorder(x1, y1, x2, y2, W, H) })
      }
    }
  }

  const edges = [...surviving.values()]
  const outByStart = new Map<string, number[]>()
  for (let i = 0; i < edges.length; i++) {
    const list = outByStart.get(edges[i].k1)
    if (list) list.push(i)
    else outByStart.set(edges[i].k1, [i])
  }

  const used = new Uint8Array(edges.length)
  const coast: Polyline[] = []
  const landFill: Polyline[] = []

  for (let s = 0; s < edges.length; s++) {
    if (used[s]) continue
    const loop: DirEdge[] = []
    let cur = s
    const startKey = edges[s].k1
    while (cur >= 0 && !used[cur]) {
      used[cur] = 1
      const e = edges[cur]
      loop.push(e)
      if (e.k2 === startKey) break
      const cands = outByStart.get(e.k2)
      if (!cands) break
      // Em vértice de pinça (grau > 1), escolhe a dobra de menor ângulo à direita para evitar auto-interseção.
      let best = -1
      let bestTurn = Infinity
      const inAngle = Math.atan2(e.y2 - e.y1, e.x2 - e.x1)
      for (const idx of cands) {
        if (used[idx]) continue
        if (best < 0 && cands.length === 1) {
          best = idx
          break
        }
        const ce = edges[idx]
        const outAngle = Math.atan2(ce.y2 - ce.y1, ce.x2 - ce.x1)
        const turn = (outAngle - inAngle + Math.PI * 3) % (Math.PI * 2)
        if (turn < bestTurn) {
          bestTurn = turn
          best = idx
        }
      }
      cur = best
    }
    if (loop.length < 3) continue

    const hasBorder = loop.some((e) => e.onBorder)
    const hasCoast = loop.some((e) => !e.onBorder)

    if (!hasBorder) {
      // Ilha ou lago interno: 100% costa fechada.
      const pts: number[] = []
      for (const e of loop) pts.push(e.x1, e.y1)
      const sm = smooth({ pts, closed: true }, 2)
      coast.push(sm)
      landFill.push(sm)
    } else if (!hasCoast) {
      // Contorno 100% na borda do mapa (ex.: moldura externa de 'inland'): só entra em landFill.
      const pts: number[] = []
      for (const e of loop) pts.push(e.x1, e.y1)
      landFill.push({ pts: simplifyCollinear(pts, true), closed: true })
    } else {
      // Loop misto (costa encontrando a borda do mapa): suaviza só os trechos de costa, mantém bordas retas.
      let rot = 0
      for (let i = 0; i < loop.length; i++) {
        if (loop[i].onBorder !== loop[(i - 1 + loop.length) % loop.length].onBorder) {
          rot = i
          break
        }
      }
      const ordered = rot === 0 ? loop : [...loop.slice(rot), ...loop.slice(0, rot)]
      const fillPts: number[] = []
      let i = 0
      while (i < ordered.length) {
        const onB = ordered[i].onBorder
        const runPts = [ordered[i].x1, ordered[i].y1]
        while (i < ordered.length && ordered[i].onBorder === onB) {
          runPts.push(ordered[i].x2, ordered[i].y2)
          i++
        }
        let processed: number[]
        if (onB) {
          processed = simplifyCollinear(runPts, false)
        } else {
          const sm = smooth({ pts: runPts, closed: false }, 2)
          coast.push(sm)
          processed = sm.pts
        }
        // Evita duplicar o vértice de emenda entre corridas consecutivas.
        const startIdx = fillPts.length >= 2 && Math.abs(fillPts[fillPts.length - 2] - processed[0]) < 1e-3 && Math.abs(fillPts[fillPts.length - 1] - processed[1]) < 1e-3 ? 2 : 0
        for (let k = startIdx; k < processed.length; k++) fillPts.push(processed[k])
      }
      // Remove ponto final repetido com o inicial (loop fechado).
      if (fillPts.length >= 6 && Math.abs(fillPts[0] - fillPts[fillPts.length - 2]) < 1e-3 && Math.abs(fillPts[1] - fillPts[fillPts.length - 1]) < 1e-3) {
        fillPts.length -= 2
      }
      if (fillPts.length >= 6) landFill.push({ pts: fillPts, closed: true })
    }
  }

  return { coast, landFill }
}
