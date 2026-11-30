// Controlador do rascunho interativo da ferramenta de estradas/rotas (clique-clique com menor custo e snap em marcadores).
import { addRoute } from '../../core/items'
import { getMesh } from '../../core/mesh'
import { findRoutePath, resolveRouteCell } from '../../core/routes'
import type { Marker, RouteKind, World } from '../../core/world'
import type { RouteOverlayState } from '../../render/routeOverlay'
import type { GestureEnv } from './types'

const SNAP_PX = 14
const DBLCLICK_MS = 350
const DBLCLICK_PX = 8
const CLOSE_ANCHOR_PX = 8

export interface RouteDraft {
  click(x: number, y: number, screenX: number, screenY: number): void
  hover(x: number, y: number): void
  leave(): void
  popPoint(): boolean
  finish(): boolean
  cancel(): void
  hasPoints(): boolean
}

function stitchLegs(legs: number[][]): number[] {
  const out: number[] = []
  for (const leg of legs) {
    const start = out.length >= 2 && leg[0] === out[out.length - 2] && leg[1] === out[out.length - 1] ? 2 : 0
    for (let i = start; i < leg.length; i++) out.push(leg[i])
  }
  return out
}

export function createRouteDraft(
  env: GestureEnv,
  onSync: (overlay: RouteOverlayState | null, anchorCount: number) => void,
): RouteDraft {
  let anchors: { x: number; y: number }[] = []
  let legs: number[][] = []
  let preview: number[] | null = null
  let unreachable: { x: number; y: number } | null = null
  let snap: { x: number; y: number; name: string } | null = null
  let lastHoverKey = ''
  let lastClick: { time: number; sx: number; sy: number } | null = null

  const kind = (): RouteKind => env.brush().routeKind ?? 'road'

  const findSnap = (w: World, x: number, y: number, k: RouteKind): Marker | null => {
    if (!env.layers().markers || !w.markers.length) return null
    const maxD = SNAP_PX * env.worldPerPx()
    const maxDSq = maxD * maxD
    const mesh = getMesh(w)
    const mode = k === 'sea' ? 'sea' : 'land'
    let best: Marker | null = null
    let bestD = maxDSq
    for (const m of w.markers) {
      const d = (m.x - x) ** 2 + (m.y - y) ** 2
      if (d > bestD) continue
      if (resolveRouteCell(w, mesh, m.x, m.y, mode) < 0) continue
      best = m
      bestD = d
    }
    return best
  }

  const emit = () => {
    if (!anchors.length && !snap) onSync(null, 0)
    else onSync({ kind: kind(), anchors: [...anchors], legs: [...legs], preview, unreachable, snap }, anchors.length)
  }

  const clear = () => {
    anchors = []
    legs = []
    preview = null
    unreachable = null
    snap = null
    lastHoverKey = ''
    lastClick = null
    emit()
  }

  const finish = (): boolean => {
    if (anchors.length < 2 || !legs.length) {
      clear()
      return false
    }
    const w = env.world()
    const k = kind()
    const added = addRoute(w, k, stitchLegs(legs))
    clear()
    if (!added) return false
    const [next, sel] = added
    env.commit(next, k === 'sea' ? 'Rota marítima criada.' : k === 'trail' ? 'Trilha criada.' : 'Estrada criada.')
    env.select(sel)
    return true
  }

  const click = (x: number, y: number, screenX: number, screenY: number) => {
    const w = env.world()
    if (x < 0 || y < 0 || x > w.width || y > w.height) return

    const now = performance.now()
    if (lastClick && now - lastClick.time < DBLCLICK_MS && Math.hypot(screenX - lastClick.sx, screenY - lastClick.sy) < DBLCLICK_PX) {
      lastClick = null
      if (anchors.length >= 2) finish()
      return
    }
    lastClick = { time: now, sx: screenX, sy: screenY }

    const k = kind()
    const hit = findSnap(w, x, y, k)
    const pt = hit ? { x: hit.x, y: hit.y } : { x, y }
    snap = hit ? { x: hit.x, y: hit.y, name: hit.name } : null

    if (anchors.length >= 2) {
      const prev = anchors[anchors.length - 1]
      if (Math.hypot(pt.x - prev.x, pt.y - prev.y) < CLOSE_ANCHOR_PX * env.worldPerPx()) {
        finish()
        return
      }
    }

    const mode = k === 'sea' ? 'sea' : 'land'
    if (resolveRouteCell(w, getMesh(w), pt.x, pt.y, mode) < 0) {
      if (anchors.length) {
        preview = null
        unreachable = pt
        emit()
      }
      return
    }

    if (!anchors.length) {
      anchors = [pt]
      legs = []
      preview = null
      unreachable = null
      lastHoverKey = ''
      emit()
      return
    }

    const from = anchors[anchors.length - 1]
    const leg = findRoutePath(w, k, from, pt)
    if (!leg) {
      preview = null
      unreachable = pt
      emit()
      return
    }
    anchors = [...anchors, pt]
    legs = [...legs, leg]
    preview = null
    unreachable = null
    lastHoverKey = ''
    emit()
  }

  const hover = (x: number, y: number) => {
    const w = env.world()
    if (x < 0 || y < 0 || x > w.width || y > w.height) {
      leave()
      return
    }
    const k = kind()
    const hit = findSnap(w, x, y, k)
    const nextSnap = hit ? { x: hit.x, y: hit.y, name: hit.name } : null
    const pt = hit ? { x: hit.x, y: hit.y } : { x, y }

    if (!anchors.length) {
      if (snap?.x !== nextSnap?.x || snap?.y !== nextSnap?.y) {
        snap = nextSnap
        emit()
      }
      return
    }

    const cell = getMesh(w).delaunay.find(pt.x, pt.y)
    const hoverKey = `${k}:${cell}:${hit?.id ?? ''}`
    if (hoverKey === lastHoverKey) {
      // Dentro da mesma célula, apenas atualiza a ponta visual se o trecho for inalcançável.
      if (unreachable) {
        unreachable = pt
        snap = nextSnap
        emit()
      }
      return
    }
    lastHoverKey = hoverKey
    snap = nextSnap
    const from = anchors[anchors.length - 1]
    const leg = findRoutePath(w, k, from, pt)
    if (leg) {
      preview = leg
      unreachable = null
    } else {
      preview = null
      unreachable = pt
    }
    emit()
  }

  const leave = () => {
    if (!preview && !unreachable && !snap) return
    preview = null
    unreachable = null
    snap = null
    lastHoverKey = ''
    emit()
  }

  const popPoint = (): boolean => {
    if (!anchors.length) return false
    anchors = anchors.slice(0, -1)
    legs = legs.slice(0, Math.max(0, anchors.length - 1))
    preview = null
    unreachable = null
    lastHoverKey = ''
    emit()
    return true
  }

  return {
    click,
    hover,
    leave,
    popPoint,
    finish,
    cancel: clear,
    hasPoints: () => anchors.length > 0,
  }
}
