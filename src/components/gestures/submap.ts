// Gesto de seleção, movimento e redimensionamento do retângulo de recorte da ferramenta Submapa.
import type { CropRect } from '../../core/kingdoms'
import { clamp } from '../../core/math'
import { clampSubmapCrop } from '../../core/submap'
import type { Gesture, GestureEnv } from './types'

export type SubmapHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'move'

const HIT_PX = 8
const DRAG_PX = 4
const MIN_DRAG_SIDE = 16

/** Testa primeiro os 4 cantos, depois as 4 bordas e por fim o interior ('move') do retângulo. */
export function hitSubmapHandle(rect: CropRect, x: number, y: number, hitRadius: number): SubmapHandle | null {
  const { minX, minY, maxX, maxY } = rect
  const r = Math.max(0, hitRadius)

  const near = (px: number, py: number) => Math.abs(x - px) <= r && Math.abs(y - py) <= r
  // Cantos primeiro para não perder prioridade para as bordas.
  if (near(minX, minY)) return 'nw'
  if (near(maxX, minY)) return 'ne'
  if (near(maxX, maxY)) return 'se'
  if (near(minX, maxY)) return 'sw'

  // Bordas horizontais e verticais.
  if (x >= minX - r && x <= maxX + r) {
    if (Math.abs(y - minY) <= r) return 'n'
    if (Math.abs(y - maxY) <= r) return 's'
  }
  if (y >= minY - r && y <= maxY + r) {
    if (Math.abs(x - minX) <= r) return 'w'
    if (Math.abs(x - maxX) <= r) return 'e'
  }

  // Interior.
  if (x >= minX && x <= maxX && y >= minY && y <= maxY) return 'move'
  return null
}

export function cursorForSubmapHandle(h: SubmapHandle | null): string {
  switch (h) {
    case 'nw':
    case 'se':
      return 'nwse-resize'
    case 'ne':
    case 'sw':
      return 'nesw-resize'
    case 'n':
    case 's':
      return 'ns-resize'
    case 'e':
    case 'w':
      return 'ew-resize'
    case 'move':
      return 'move'
    default:
      return 'crosshair'
  }
}

/**
 * Arrasta para criar um novo retângulo, move o retângulo atual ao clicar no interior ou redimensiona pelas 8 alças.
 * Durante `move` chama apenas `onPreview` (sem re-render React); no `end(true)` normaliza via `clampSubmapCrop`.
 */
export function startSubmap(
  env: GestureEnv,
  currentRect: CropRect | null,
  x: number,
  y: number,
  onPreview: (rect: CropRect | null, activeHandle?: SubmapHandle | null) => void,
  onCommitRect: (rect: CropRect | null) => void,
): Gesture {
  const world = env.world()
  const W = world.width
  const H = world.height
  const wpp = env.worldPerPx()
  const hit: SubmapHandle | null = currentRect ? hitSubmapHandle(currentRect, x, y, HIT_PX * wpp) : null
  const minSide = Math.min(MIN_DRAG_SIDE, W, H)

  // Novo recorte a partir do ponto de clique.
  if (!hit || !currentRect) {
    const ax = clamp(x, 0, W)
    const ay = clamp(y, 0, H)
    let dragged = false
    let last: CropRect | null = null

    return {
      move(mx, my) {
        const cx = clamp(mx, 0, W)
        const cy = clamp(my, 0, H)
        if (!dragged && Math.hypot(cx - ax, cy - ay) < DRAG_PX * wpp) return
        dragged = true
        last = {
          minX: Math.min(ax, cx),
          minY: Math.min(ay, cy),
          maxX: Math.max(ax, cx),
          maxY: Math.max(ay, cy),
        }
        onPreview(last, null)
      },
      end(commit) {
        if (!commit) {
          onPreview(currentRect, null)
          return
        }
        if (!dragged || !last || last.maxX - last.minX < 1 || last.maxY - last.minY < 1) {
          onCommitRect(null)
          return
        }
        try {
          onCommitRect(clampSubmapCrop(env.world(), last))
        } catch {
          onCommitRect(null)
        }
      },
    }
  }

  // Movimento ou redimensionamento de um recorte existente.
  const base = { ...currentRect }
  const bw = base.maxX - base.minX
  const bh = base.maxY - base.minY
  let last: CropRect = { ...base }
  let moved = false

  return {
    move(mx, my) {
      moved = true
      if (hit === 'move') {
        const dx = mx - x
        const dy = my - y
        const minX = clamp(base.minX + dx, 0, Math.max(0, W - bw))
        const minY = clamp(base.minY + dy, 0, Math.max(0, H - bh))
        last = { minX, minY, maxX: minX + bw, maxY: minY + bh }
      } else {
        let { minX, minY, maxX, maxY } = base
        if (hit.includes('w')) minX = clamp(mx, 0, maxX - minSide)
        if (hit.includes('e')) maxX = clamp(mx, minX + minSide, W)
        if (hit.includes('n')) minY = clamp(my, 0, maxY - minSide)
        if (hit.includes('s')) maxY = clamp(my, minY + minSide, H)
        last = { minX, minY, maxX, maxY }
      }
      onPreview(last, hit)
    },
    end(commit) {
      if (!commit) {
        onPreview(currentRect, null)
        return
      }
      if (!moved) {
        onPreview(currentRect, null)
        return
      }
      try {
        onCommitRect(clampSubmapCrop(env.world(), last))
      } catch {
        onCommitRect(currentRect)
      }
    },
  }
}
