// Overlay ao vivo da ferramenta de traçar estradas e rotas marítimas (fora do SVG/PNG exportado).
import type { RouteKind } from '../core/world'
import { createSmoothCache, DRAFT_ACCENT, drawAnchors, drawSnapBadge, drawUnreachableLine, strokeFlat } from './draftOverlay'
import type { Overlay } from './renderer'
import { PARCHMENT } from './palette'
import { ROUTE_INK, ROUTE_STYLE } from './routes'

export interface RouteOverlayState {
  kind: RouteKind
  anchors: { x: number; y: number }[]
  /** Pontos já costurados dos trechos confirmados (flat [x0, y0, ...]). */
  points: number[]
  /** Prévia do trecho até o cursor (flat [x0, y0, ...]), ou null. */
  preview: number[] | null
  /** Cursor quando o trecho até ele é inalcançável no modo atual. */
  unreachable: { x: number; y: number } | null
  /** Marcador sob snap magnético. */
  snap: { x: number; y: number; name: string } | null
}

export interface RouteOverlay {
  overlay: Overlay
  setState(s: RouteOverlayState | null): void
}

export function createRouteOverlay(): RouteOverlay {
  let state: RouteOverlayState | null = null
  const pointsCache = createSmoothCache()
  const previewCache = createSmoothCache()

  const overlay: Overlay = (ctx) => {
    if (!state) return
    const px = 1 / ctx.getTransform().a
    const st = ROUTE_STYLE[state.kind]
    const smoothPoints = pointsCache.get()
    const smoothPreview = previewCache.get()

    ctx.save()
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'

    if (smoothPoints.length >= 4) {
      ctx.setLineDash([])
      ctx.strokeStyle = 'rgba(241, 228, 195, 0.85)'
      ctx.lineWidth = Math.max(3.4, 4.5 * px)
      strokeFlat(ctx, smoothPoints)
      ctx.setLineDash(st.dash)
      ctx.strokeStyle = PARCHMENT[ROUTE_INK[state.kind]]
      ctx.lineWidth = Math.max(st.width, 2.2 * px)
      strokeFlat(ctx, smoothPoints)
      ctx.setLineDash([])
    }

    if (smoothPreview.length >= 4) {
      ctx.strokeStyle = 'rgba(241, 228, 195, 0.7)'
      ctx.lineWidth = Math.max(3, 3.8 * px)
      strokeFlat(ctx, smoothPreview)
      ctx.setLineDash([6 * px, 4 * px])
      ctx.strokeStyle = PARCHMENT[ROUTE_INK[state.kind]]
      ctx.globalAlpha = 0.85
      ctx.lineWidth = Math.max(1.5, 2 * px)
      strokeFlat(ctx, smoothPreview)
      ctx.globalAlpha = 1
      ctx.setLineDash([])
    } else if (state.unreachable && state.anchors.length) {
      drawUnreachableLine(ctx, state.anchors[state.anchors.length - 1], state.unreachable, px)
    }

    drawAnchors(ctx, state.anchors, DRAFT_ACCENT, px)
    if (state.snap) drawSnapBadge(ctx, state.snap.x, state.snap.y, state.snap.name, DRAFT_ACCENT, px)

    ctx.restore()
  }

  return {
    overlay,
    setState(s) {
      state = s
      pointsCache.update(s ? s.points : null)
      previewCache.update(s ? s.preview : null)
    },
  }
}
