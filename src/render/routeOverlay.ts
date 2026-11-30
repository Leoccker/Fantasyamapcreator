// Overlay ao vivo da ferramenta de traçar estradas e rotas marítimas (fora do SVG/PNG exportado).
import type { RouteKind } from '../core/world'
import { smooth } from './coast'
import { INK, PAPER, ROAD_INK, SEA_ROUTE_INK, TRAIL_INK } from './palette'
import type { Overlay } from './renderer'

export interface RouteOverlayState {
  kind: RouteKind
  anchors: { x: number; y: number }[]
  /** Trechos já confirmados entre âncoras consecutivas (flat [x0, y0, ...]). */
  legs: number[][]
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

const ACCENT = '#9c2f1f'

function colorFor(kind: RouteKind): string {
  return kind === 'road' ? ROAD_INK : kind === 'trail' ? TRAIL_INK : SEA_ROUTE_INK
}

function strokeFlat(ctx: CanvasRenderingContext2D, pts: number[]) {
  if (pts.length < 4) return
  ctx.beginPath()
  ctx.moveTo(pts[0], pts[1])
  for (let i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1])
  ctx.stroke()
}

export function createRouteOverlay(): RouteOverlay {
  let state: RouteOverlayState | null = null

  const overlay: Overlay = (ctx) => {
    if (!state) return
    const px = 1 / ctx.getTransform().a
    const color = colorFor(state.kind)

    ctx.save()
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'

    // Trechos já confirmados
    if (state.legs.length) {
      const stitched: number[] = []
      for (const leg of state.legs) {
        const start = stitched.length >= 2 && leg[0] === stitched[stitched.length - 2] && leg[1] === stitched[stitched.length - 1] ? 2 : 0
        for (let i = start; i < leg.length; i++) stitched.push(leg[i])
      }
      const sm = smooth({ pts: stitched, closed: false }, 2).pts
      ctx.setLineDash([])
      ctx.strokeStyle = 'rgba(241, 228, 195, 0.85)'
      ctx.lineWidth = Math.max(3.4, 4.5 * px)
      strokeFlat(ctx, sm)
      if (state.kind === 'trail') ctx.setLineDash([4, 3.5])
      else if (state.kind === 'sea') ctx.setLineDash([8, 6])
      ctx.strokeStyle = color
      ctx.lineWidth = Math.max(state.kind === 'road' ? 1.8 : 1.3, 2.2 * px)
      strokeFlat(ctx, sm)
      ctx.setLineDash([])
    }

    // Prévia ao vivo até o cursor
    if (state.preview && state.preview.length >= 4) {
      const sm = smooth({ pts: state.preview, closed: false }, 2).pts
      ctx.strokeStyle = 'rgba(241, 228, 195, 0.7)'
      ctx.lineWidth = Math.max(3, 3.8 * px)
      strokeFlat(ctx, sm)
      ctx.setLineDash([6 * px, 4 * px])
      ctx.strokeStyle = color
      ctx.globalAlpha = 0.85
      ctx.lineWidth = Math.max(1.5, 2 * px)
      strokeFlat(ctx, sm)
      ctx.globalAlpha = 1
      ctx.setLineDash([])
    } else if (state.unreachable && state.anchors.length) {
      const last = state.anchors[state.anchors.length - 1]
      ctx.setLineDash([5 * px, 5 * px])
      ctx.strokeStyle = ACCENT
      ctx.globalAlpha = 0.75
      ctx.lineWidth = 1.6 * px
      ctx.beginPath()
      ctx.moveTo(last.x, last.y)
      ctx.lineTo(state.unreachable.x, state.unreachable.y)
      ctx.stroke()
      ctx.globalAlpha = 1
      ctx.setLineDash([])
    }

    // Pontos de âncora clicados
    for (const a of state.anchors) {
      ctx.beginPath()
      ctx.arc(a.x, a.y, 4 * px, 0, Math.PI * 2)
      ctx.fillStyle = PAPER
      ctx.fill()
      ctx.strokeStyle = ACCENT
      ctx.lineWidth = 2 * px
      ctx.stroke()
    }

    // Anel de snap magnético sobre marcador
    if (state.snap) {
      const { x, y, name } = state.snap
      ctx.beginPath()
      ctx.arc(x, y, 8 * px, 0, Math.PI * 2)
      ctx.strokeStyle = ACCENT
      ctx.lineWidth = 1.8 * px
      ctx.stroke()
      if (name) {
        const fontSize = 11 * px
        const padX = 5 * px
        const padY = 3 * px
        ctx.font = `${fontSize}px Georgia, serif`
        ctx.textAlign = 'left'
        ctx.textBaseline = 'top'
        const tw = ctx.measureText(name).width + 2 * padX
        const th = fontSize + 2 * padY
        const bx = x + 11 * px
        const by = y - th / 2
        ctx.fillStyle = 'rgba(241, 228, 195, 0.94)'
        ctx.fillRect(bx, by, tw, th)
        ctx.strokeStyle = INK
        ctx.lineWidth = 1 * px
        ctx.strokeRect(bx, by, tw, th)
        ctx.fillStyle = INK
        ctx.fillText(name, bx + padX, by + padY)
      }
    }

    ctx.restore()
  }

  return {
    overlay,
    setState(s) {
      state = s
    },
  }
}
