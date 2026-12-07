// Overlay ao vivo da ferramenta de desenhar/apagar rios (fora do SVG/PNG exportado).
import { createSmoothCache, DRAFT_ACCENT, drawAnchors, drawSnapBadge, drawUnreachableLine, strokeFlat } from './draftOverlay'
import { PARCHMENT } from './palette'
import type { Overlay } from './renderer'

export interface RiverOverlayState {
  mode: 'draw' | 'erase'
  anchors: { x: number; y: number }[]
  /** Pontos já confirmados do rascunho [x0, y0, ...]. */
  points: number[]
  /** Prévia do trecho até o cursor [x0, y0, ...], ou null. */
  preview: number[] | null
  /** Cursor quando o ponto/trecho é inválido ou inalcançável. */
  unreachable: { x: number; y: number } | null
  /** Snap magnético sobre confluência ou água. */
  snap: { x: number; y: number; label: string } | null
  /** Polilinha do rio sob o ponteiro no modo apagar (destaque vermelho). */
  eraseHover: number[] | null
}

export interface RiverOverlay {
  overlay: Overlay
  setState(s: RiverOverlayState | null): void
}

export function createRiverOverlay(): RiverOverlay {
  let state: RiverOverlayState | null = null
  const pointsCache = createSmoothCache()
  const previewCache = createSmoothCache()
  const eraseCache = createSmoothCache()

  const overlay: Overlay = (ctx) => {
    if (!state) return
    const px = 1 / ctx.getTransform().a

    ctx.save()
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'

    if (state.mode === 'erase') {
      const smoothErase = eraseCache.get()
      if (smoothErase.length >= 4) {
        ctx.setLineDash([])
        ctx.strokeStyle = DRAFT_ACCENT
        ctx.globalAlpha = 0.55
        ctx.lineWidth = Math.max(4, 5 * px)
        strokeFlat(ctx, smoothErase)
        ctx.globalAlpha = 1
        ctx.lineWidth = Math.max(1.8, 2.2 * px)
        strokeFlat(ctx, smoothErase)
      }
      ctx.restore()
      return
    }

    const smoothPoints = pointsCache.get()
    const smoothPreview = previewCache.get()

    if (smoothPoints.length >= 4) {
      ctx.setLineDash([])
      ctx.strokeStyle = 'rgba(241, 228, 195, 0.85)'
      ctx.lineWidth = Math.max(3.6, 4.6 * px)
      strokeFlat(ctx, smoothPoints)
      ctx.strokeStyle = PARCHMENT.river
      ctx.lineWidth = Math.max(2.2, 2.4 * px)
      strokeFlat(ctx, smoothPoints)
    }

    if (smoothPreview.length >= 4) {
      ctx.setLineDash([])
      ctx.strokeStyle = 'rgba(241, 228, 195, 0.7)'
      ctx.lineWidth = Math.max(3, 3.8 * px)
      strokeFlat(ctx, smoothPreview)
      ctx.setLineDash([6 * px, 4 * px])
      ctx.strokeStyle = PARCHMENT.river
      ctx.globalAlpha = 0.88
      ctx.lineWidth = Math.max(1.8, 2.1 * px)
      strokeFlat(ctx, smoothPreview)
      ctx.globalAlpha = 1
      ctx.setLineDash([])
    } else if (state.unreachable && state.anchors.length) {
      drawUnreachableLine(ctx, state.anchors[state.anchors.length - 1], state.unreachable, px)
    }

    drawAnchors(ctx, state.anchors, PARCHMENT.river, px)
    if (state.snap) drawSnapBadge(ctx, state.snap.x, state.snap.y, state.snap.label, PARCHMENT.river, px)

    ctx.restore()
  }

  return {
    overlay,
    setState(s) {
      state = s
      pointsCache.update(s ? s.points : null)
      previewCache.update(s ? s.preview : null)
      eraseCache.update(s ? s.eraseHover : null)
    },
  }
}
