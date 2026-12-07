// Helpers compartilhados pelos overlays ao vivo de rascunho (estradas/rotas e rios).
import { smooth } from './coast'
import { PARCHMENT } from './palette'

export const DRAFT_ACCENT = '#9c2f1f'

export function strokeFlat(ctx: CanvasRenderingContext2D, pts: readonly number[]) {
  if (pts.length < 4) return
  ctx.beginPath()
  ctx.moveTo(pts[0], pts[1])
  for (let i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1])
  ctx.stroke()
}

/** Memoiza a suavização Chaikin de uma polilinha aberta por referência do array de entrada. */
export function createSmoothCache() {
  let lastRef: number[] | null = null
  let cached: number[] = []
  return {
    update(pts: number[] | null): number[] {
      if (!pts) {
        lastRef = null
        cached = []
        return cached
      }
      if (pts !== lastRef) {
        lastRef = pts
        cached = pts.length >= 4 ? smooth({ pts, closed: false }, 2).pts : []
      }
      return cached
    },
    get(): number[] {
      return cached
    },
  }
}

export function drawUnreachableLine(ctx: CanvasRenderingContext2D, from: { x: number; y: number }, to: { x: number; y: number }, px: number) {
  ctx.setLineDash([5 * px, 5 * px])
  ctx.strokeStyle = DRAFT_ACCENT
  ctx.globalAlpha = 0.75
  ctx.lineWidth = 1.6 * px
  ctx.beginPath()
  ctx.moveTo(from.x, from.y)
  ctx.lineTo(to.x, to.y)
  ctx.stroke()
  ctx.globalAlpha = 1
  ctx.setLineDash([])
}

export function drawAnchors(ctx: CanvasRenderingContext2D, anchors: readonly { x: number; y: number }[], strokeColor: string, px: number) {
  for (const a of anchors) {
    ctx.beginPath()
    ctx.arc(a.x, a.y, 4 * px, 0, Math.PI * 2)
    ctx.fillStyle = PARCHMENT.paper
    ctx.fill()
    ctx.strokeStyle = strokeColor
    ctx.lineWidth = 2 * px
    ctx.stroke()
  }
}

export function drawSnapBadge(ctx: CanvasRenderingContext2D, x: number, y: number, label: string, ringColor: string, px: number) {
  ctx.beginPath()
  ctx.arc(x, y, 8 * px, 0, Math.PI * 2)
  ctx.strokeStyle = ringColor
  ctx.lineWidth = 1.8 * px
  ctx.stroke()
  if (!label) return
  const fontSize = 11 * px
  const padX = 5 * px
  const padY = 3 * px
  ctx.font = `${fontSize}px Georgia, serif`
  ctx.textAlign = 'left'
  ctx.textBaseline = 'top'
  const tw = ctx.measureText(label).width + 2 * padX
  const th = fontSize + 2 * padY
  const bx = x + 11 * px
  const by = y - th / 2
  ctx.fillStyle = 'rgba(241, 228, 195, 0.94)'
  ctx.fillRect(bx, by, tw, th)
  ctx.strokeStyle = PARCHMENT.ink
  ctx.lineWidth = 1 * px
  ctx.strokeRect(bx, by, tw, th)
  ctx.fillStyle = PARCHMENT.ink
  ctx.fillText(label, bx + padX, by + padY)
}
