// Desenho vetorial de estradas, trilhas, rotas marítimas e pontes sobre rios.
// Roda em drawAnnotations (fora do cache pesado) usando apenas chamadas suportadas pelo SvgContext.
import { sameSel, type Sel } from '../core/items'
import { findRiverCrossings, type RiverCrossing } from '../core/routes'
import type { Route, World } from '../core/world'
import { smooth } from './coast'
import type { Layers } from './draw'
import { INK, PAPER, ROAD_INK, SEA_ROUTE_INK, TRAIL_INK } from './palette'
import { makePath } from './path'

const SELECTED = '#9c2f1f'

type RouteGeom = { pts: number[]; path: Path2D }
const routeGeomMemo = new WeakMap<Route, RouteGeom>()
const crossingsMemo = new WeakMap<Route[], { rivers: World['rivers']; points: Float32Array; list: RiverCrossing[] }>()

function routeGeom(r: Route): RouteGeom {
  let g = routeGeomMemo.get(r)
  if (!g) {
    const pts = smooth({ pts: r.points, closed: false }, 2).pts
    const path = makePath((p) => {
      if (pts.length < 4) return
      p.moveTo(pts[0], pts[1])
      for (let i = 2; i < pts.length; i += 2) p.lineTo(pts[i], pts[i + 1])
    })
    g = { pts, path }
    routeGeomMemo.set(r, g)
  }
  return g
}

function worldCrossings(w: World): RiverCrossing[] {
  if (!w.rivers.length || !w.routes.length) return []
  const cached = crossingsMemo.get(w.routes)
  if (cached && cached.rivers === w.rivers && cached.points === w.points) return cached.list
  const list: RiverCrossing[] = []
  for (const r of w.routes) {
    if (r.kind === 'sea' || r.points.length < 4) continue
    list.push(...findRiverCrossings(w, routeGeom(r).pts))
  }
  crossingsMemo.set(w.routes, { rivers: w.rivers, points: w.points, list })
  return list
}

function strokeRoute(ctx: CanvasRenderingContext2D, r: Route, geom: RouteGeom, selected: boolean, px: number) {
  const baseW = r.kind === 'road' ? 1.8 : r.kind === 'trail' ? 1.2 : 1.25

  if (selected) {
    ctx.save()
    ctx.setLineDash([])
    ctx.strokeStyle = SELECTED
    ctx.globalAlpha = 0.45
    ctx.lineWidth = baseW + 3.5 * px
    ctx.stroke(geom.path)
    ctx.restore()
  }

  if (r.kind === 'road') {
    ctx.save()
    ctx.setLineDash([])
    ctx.strokeStyle = PAPER
    ctx.globalAlpha = 0.55
    ctx.lineWidth = 3.2
    ctx.stroke(geom.path)
    ctx.globalAlpha = 1
    ctx.strokeStyle = ROAD_INK
    ctx.lineWidth = 1.8
    ctx.stroke(geom.path)
    ctx.restore()
  } else if (r.kind === 'trail') {
    ctx.save()
    ctx.setLineDash([])
    ctx.strokeStyle = PAPER
    ctx.globalAlpha = 0.45
    ctx.lineWidth = 2.2
    ctx.stroke(geom.path)
    ctx.globalAlpha = 1
    ctx.setLineDash([4, 3.5])
    ctx.strokeStyle = TRAIL_INK
    ctx.lineWidth = 1.2
    ctx.stroke(geom.path)
    ctx.restore()
  } else {
    ctx.save()
    ctx.setLineDash([8, 6])
    ctx.strokeStyle = SEA_ROUTE_INK
    ctx.lineWidth = 1.25
    ctx.stroke(geom.path)
    ctx.restore()
  }

  if (selected && r.points.length >= 4) {
    const ends = [
      [r.points[0], r.points[1]],
      [r.points[r.points.length - 2], r.points[r.points.length - 1]],
    ]
    ctx.save()
    ctx.setLineDash([])
    ctx.fillStyle = PAPER
    ctx.strokeStyle = SELECTED
    ctx.lineWidth = 1.8 * px
    for (const [ex, ey] of ends) {
      ctx.beginPath()
      ctx.arc(ex, ey, 3.5 * px, 0, Math.PI * 2)
      ctx.fill()
      ctx.stroke()
    }
    ctx.restore()
  }
}

/** Símbolo cartográfico de ponte ( vão limpo em papel + parapeitos chanfrados ). 100% compatível com SvgContext. */
function drawBridge(ctx: CanvasRenderingContext2D, c: RiverCrossing) {
  const tx = Math.cos(c.angle)
  const ty = Math.sin(c.angle)
  const nx = -ty
  const ny = tx
  const half = Math.max(3.2, c.riverWidth * 0.75 + 2.2)
  const off = 2.1
  const flare = 1.1

  ctx.save()
  ctx.setLineDash([])
  // Vão em cor de papel interrompendo o traço do rio sob a ponte.
  ctx.lineCap = 'butt'
  ctx.strokeStyle = PAPER
  ctx.lineWidth = 3.6
  ctx.beginPath()
  ctx.moveTo(c.x - tx * half, c.y - ty * half)
  ctx.lineTo(c.x + tx * half, c.y + ty * half)
  ctx.stroke()

  // Leito da estrada atravessando a ponte.
  ctx.strokeStyle = ROAD_INK
  ctx.lineWidth = 1.4
  ctx.beginPath()
  ctx.moveTo(c.x - tx * half, c.y - ty * half)
  ctx.lineTo(c.x + tx * half, c.y + ty * half)
  ctx.stroke()

  // Dois parapeitos laterais com abas abertas (>===<).
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.strokeStyle = INK
  ctx.lineWidth = 0.9
  for (const s of [-1, 1]) {
    const ox = nx * off * s
    const oy = ny * off * s
    const wx = nx * (off + flare) * s
    const wy = ny * (off + flare) * s
    ctx.beginPath()
    ctx.moveTo(c.x - tx * (half + flare) + wx, c.y - ty * (half + flare) + wy)
    ctx.lineTo(c.x - tx * half + ox, c.y - ty * half + oy)
    ctx.lineTo(c.x + tx * half + ox, c.y + ty * half + oy)
    ctx.lineTo(c.x + tx * (half + flare) + wx, c.y + ty * (half + flare) + wy)
    ctx.stroke()
  }
  ctx.restore()
}

export function drawRoutes(ctx: CanvasRenderingContext2D, w: World, layers: Layers, selection?: Sel | null): void {
  if (!w.routes.length) return
  if (!layers.roads && !layers.seaRoutes) return

  const px = 1 / ctx.getTransform().a
  const isSel = (id: number) => sameSel(selection, { type: 'route', id })

  ctx.save()
  ctx.beginPath()
  ctx.rect(0, 0, w.width, w.height)
  ctx.clip()
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'

  if (layers.seaRoutes) {
    for (const r of w.routes) {
      if (r.kind === 'sea' && r.points.length >= 4) strokeRoute(ctx, r, routeGeom(r), isSel(r.id), px)
    }
  }
  if (layers.roads) {
    for (const r of w.routes) {
      if (r.kind === 'trail' && r.points.length >= 4) strokeRoute(ctx, r, routeGeom(r), isSel(r.id), px)
    }
    for (const r of w.routes) {
      if (r.kind === 'road' && r.points.length >= 4) strokeRoute(ctx, r, routeGeom(r), isSel(r.id), px)
    }
    if (layers.rivers) {
      for (const c of worldCrossings(w)) drawBridge(ctx, c)
    }
  }

  ctx.restore()
}
