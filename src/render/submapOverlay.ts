// Overlay ao vivo da ferramenta Submapa: máscara escurecida externa, moldura de recorte, 8 alças e dimensões em km.
import type { CropRect } from '../core/kingdoms'
import { formatDistanceKm } from '../core/measure'
import type { SubmapShape } from '../core/world'
import { DRAFT_ACCENT, drawAnchors, strokeFlat } from './draftOverlay'
import { PARCHMENT } from './palette'
import type { Overlay } from './renderer'
import { traceShape } from './shape'

export interface SubmapOverlayState {
  rect: CropRect
  /** Forma fechada (livre ou fronteiras): sem alças; `rect` é o recorte que a envolve. */
  shape?: SubmapShape
  widthKm: number
  heightKm: number
  activeHandle?: string | null
  worldWidth?: number
  worldHeight?: number
}

export interface SubmapDraft {
  points: readonly number[]
  /** Vértices clicados (o laço não ganha âncoras). */
  anchors: readonly { x: number; y: number }[]
  cursor: readonly [number, number] | null
}

export interface SubmapOverlay {
  overlay: Overlay
  setState(s: SubmapOverlayState | null): void
  /** Rascunho da forma livre, independente do estado fechado. */
  setDraft(d: SubmapDraft | null): void
}

const MASK_COLOR = 'rgba(30, 20, 10, 0.42)'
const HALO_COLOR = 'rgba(241, 228, 195, 0.9)'
const HANDLE_KEYS = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const

function handleCoords(rect: CropRect, key: (typeof HANDLE_KEYS)[number]): [number, number] {
  const midX = (rect.minX + rect.maxX) / 2
  const midY = (rect.minY + rect.maxY) / 2
  switch (key) {
    case 'nw':
      return [rect.minX, rect.minY]
    case 'n':
      return [midX, rect.minY]
    case 'ne':
      return [rect.maxX, rect.minY]
    case 'e':
      return [rect.maxX, midY]
    case 'se':
      return [rect.maxX, rect.maxY]
    case 's':
      return [midX, rect.maxY]
    case 'sw':
      return [rect.minX, rect.maxY]
    case 'w':
      return [rect.minX, midY]
  }
}

export function createSubmapOverlay(): SubmapOverlay {
  let state: SubmapOverlayState | null = null

  let draft: SubmapDraft | null = null

  const drawDraft = (ctx: CanvasRenderingContext2D) => {
    if (!draft) return
    const px = 1 / ctx.getTransform().a
    const pts = draft.cursor ? [...draft.points, ...draft.cursor] : draft.points
    ctx.save()
    ctx.lineJoin = 'round'
    for (const [width, color] of [[4.5, HALO_COLOR], [2, DRAFT_ACCENT]] as const) {
      ctx.lineWidth = width * px
      ctx.strokeStyle = color
      strokeFlat(ctx, pts)
    }
    // Aresta que fechará a forma.
    ctx.setLineDash([4 * px, 4 * px])
    ctx.lineWidth = 1 * px
    strokeFlat(ctx, [...pts.slice(-2), ...pts.slice(0, 2)])
    ctx.setLineDash([])
    drawAnchors(ctx, draft.anchors, DRAFT_ACCENT, px)
    ctx.restore()
  }

  const drawState = (ctx: CanvasRenderingContext2D) => {
    if (!state) return
    const { shape, rect, widthKm, heightKm, activeHandle, worldWidth, worldHeight } = state
    const rw = rect.maxX - rect.minX
    const rh = rect.maxY - rect.minY
    if (rw <= 0 || rh <= 0) return

    const px = 1 / ctx.getTransform().a

    ctx.save()

    if (shape) {
      // Preenchimento nonzero: um dim evenodd escureceria as sobreposições do laço.
      traceShape(ctx, shape)
      ctx.fillStyle = 'rgba(156, 47, 31, 0.16)'
      ctx.fill()
      ctx.lineJoin = 'round'
      ctx.lineWidth = 4.5 * px
      ctx.strokeStyle = HALO_COLOR
      ctx.stroke()
      ctx.lineWidth = 2 * px
      ctx.strokeStyle = DRAFT_ACCENT
      ctx.stroke()
    } else {
      // Máscara escurecida fora do recorte cobrindo a folha do mapa [0, W] × [0, H].
      if (worldWidth && worldHeight && worldWidth > 0 && worldHeight > 0) {
        ctx.beginPath()
        ctx.rect(0, 0, worldWidth, worldHeight)
        ctx.rect(rect.minX, rect.minY, rw, rh)
        ctx.fillStyle = MASK_COLOR
        ctx.fill('evenodd')
      }

      // Guias sutis de terços para ajudar no enquadramento.
      if (rw >= 24 * px && rh >= 24 * px) {
        ctx.beginPath()
        for (const f of [1 / 3, 2 / 3]) {
          const gx = rect.minX + rw * f
          const gy = rect.minY + rh * f
          ctx.moveTo(gx, rect.minY)
          ctx.lineTo(gx, rect.maxY)
          ctx.moveTo(rect.minX, gy)
          ctx.lineTo(rect.maxX, gy)
        }
        ctx.setLineDash([4 * px, 4 * px])
        ctx.lineWidth = 1 * px
        ctx.strokeStyle = 'rgba(241, 228, 195, 0.5)'
        ctx.stroke()
        ctx.setLineDash([])
      }

      // Borda do retângulo: halo claro + traço principal DRAFT_ACCENT.
      ctx.lineJoin = 'miter'
      ctx.lineWidth = 4.5 * px
      ctx.strokeStyle = HALO_COLOR
      ctx.strokeRect(rect.minX, rect.minY, rw, rh)

      ctx.lineWidth = 2 * px
      ctx.strokeStyle = DRAFT_ACCENT
      ctx.strokeRect(rect.minX, rect.minY, rw, rh)

      // 8 alças de redimensionamento constantes na tela.
      for (const key of HANDLE_KEYS) {
        const [hx, hy] = handleCoords(rect, key)
        const active = activeHandle === key
        const size = (active ? 10 : 8) * px
        const half = size / 2
        ctx.fillStyle = active ? DRAFT_ACCENT : PARCHMENT.paper
        ctx.fillRect(hx - half, hy - half, size, size)
        ctx.lineWidth = (active ? 2 : 1.8) * px
        ctx.strokeStyle = active ? PARCHMENT.paper : DRAFT_ACCENT
        ctx.strokeRect(hx - half, hy - half, size, size)
      }
    }

    // Badge flutuante com as dimensões físicas do recorte.
    const label = `${formatDistanceKm(widthKm)} × ${formatDistanceKm(heightKm)}`
    const fontSize = 12 * px
    const padX = 8 * px
    const padY = 4 * px
    ctx.font = `${fontSize}px Georgia, serif`
    ctx.textAlign = 'left'
    ctx.textBaseline = 'top'
    const bw = ctx.measureText(label).width + 2 * padX
    const bh = fontSize + 2 * padY
    let bx = rect.minX + (rw - bw) / 2
    if (worldWidth && worldWidth > 0) {
      bx = Math.max(4 * px, Math.min(worldWidth - bw - 4 * px, bx))
    }
    const aboveY = rect.minY - bh - 8 * px
    const by = aboveY >= 4 * px ? aboveY : rect.minY + 8 * px

    ctx.fillStyle = 'rgba(241, 228, 195, 0.94)'
    ctx.fillRect(bx, by, bw, bh)
    ctx.lineWidth = 1.2 * px
    ctx.strokeStyle = PARCHMENT.ink
    ctx.strokeRect(bx, by, bw, bh)

    ctx.fillStyle = PARCHMENT.ink
    ctx.fillText(label, bx + padX, by + padY)

    ctx.restore()
  }

  const overlay: Overlay = (ctx) => {
    drawState(ctx)
    drawDraft(ctx)
  }

  return {
    overlay,
    setState(s) {
      state = s
    },
    setDraft(d) {
      draft = d
    },
  }
}
