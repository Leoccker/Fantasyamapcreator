// Live ruler overlay drawn over the map: polyline, waypoints, and a compact distance/travel-time callout.
import { formatDistanceKm, formatGridCells, formatTravelDays, measurePath, type MeasurePoint, type MeasureResult } from '../core/measure'
import type { MapSettings } from '../core/settings'
import type { Route } from '../core/world'
import { PARCHMENT } from './palette'
import type { Overlay } from './renderer'

export interface MeasureOverlayState {
  points: MeasurePoint[]
  /** Live cursor position while actively plotting the next segment, or null when locked. */
  cursor: MeasurePoint | null
  settings: Pick<MapSettings, 'kmPerUnit' | 'gridKm' | 'gridType'>
  routes?: readonly Route[]
}

export interface MeasureOverlay {
  overlay: Overlay
  setState(s: MeasureOverlayState | null): void
}

const ACCENT = '#9c2f1f'

export function createMeasureOverlay(): MeasureOverlay {
  let state: MeasureOverlayState | null = null
  let cached: MeasureResult | null = null

  const overlay: Overlay = (ctx) => {
    if (!state || state.points.length === 0) return
    const pts = state.cursor ? [...state.points, state.cursor] : state.points
    const px = 1 / ctx.getTransform().a

    ctx.save()
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'

    if (pts.length >= 2) {
      // Committed segments (solid)
      if (state.points.length >= 2) {
        ctx.beginPath()
        ctx.moveTo(state.points[0].x, state.points[0].y)
        for (let i = 1; i < state.points.length; i++) ctx.lineTo(state.points[i].x, state.points[i].y)
        ctx.lineWidth = 4.5 * px
        ctx.strokeStyle = 'rgba(241, 228, 195, 0.9)'
        ctx.stroke()
        ctx.lineWidth = 2 * px
        ctx.strokeStyle = ACCENT
        ctx.stroke()
      }
      // Preview segment to cursor (dashed)
      if (state.cursor) {
        const last = state.points[state.points.length - 1]
        ctx.beginPath()
        ctx.moveTo(last.x, last.y)
        ctx.lineTo(state.cursor.x, state.cursor.y)
        ctx.lineWidth = 4 * px
        ctx.strokeStyle = 'rgba(241, 228, 195, 0.85)'
        ctx.stroke()
        ctx.setLineDash([7 * px, 5 * px])
        ctx.lineWidth = 1.8 * px
        ctx.strokeStyle = ACCENT
        ctx.stroke()
        ctx.setLineDash([])
      }
    }

    // Waypoint dots
    for (let i = 0; i < state.points.length; i++) {
      const p = state.points[i]
      ctx.beginPath()
      ctx.arc(p.x, p.y, 4 * px, 0, Math.PI * 2)
      ctx.fillStyle = PARCHMENT.paper
      ctx.fill()
      ctx.lineWidth = 2 * px
      ctx.strokeStyle = ACCENT
      ctx.stroke()
    }

    // Floating callout near the final point once there is a segment
    if (pts.length >= 2 && cached) {
      const m = cached
      const end = pts[pts.length - 1]
      const roadTag = m.roadFraction > 0.05 ? ' · estrada' : ''
      const line1 = `${formatDistanceKm(m.km)} · ${formatGridCells(m.cells, m.gridType)}${roadTag}`
      const line2 = `Pé: ${formatTravelDays(m.days.foot)} · Cavalo: ${formatTravelDays(m.days.horse)} · Barco: ${formatTravelDays(m.days.ship)}`
      const fontSize = 12 * px
      const padX = 8 * px
      const padY = 6 * px
      const gap = 4 * px
      ctx.font = `${fontSize}px Georgia, serif`
      ctx.textAlign = 'left'
      ctx.textBaseline = 'top'
      const w = Math.max(ctx.measureText(line1).width, ctx.measureText(line2).width) + 2 * padX
      const h = fontSize * 2 + gap + 2 * padY
      const bx = end.x + 12 * px
      const by = end.y - h - 10 * px

      ctx.fillStyle = 'rgba(241, 228, 195, 0.94)'
      ctx.fillRect(bx, by, w, h)
      ctx.lineWidth = 1.2 * px
      ctx.strokeStyle = PARCHMENT.ink
      ctx.strokeRect(bx, by, w, h)

      ctx.fillStyle = PARCHMENT.ink
      ctx.fillText(line1, bx + padX, by + padY)
      ctx.fillText(line2, bx + padX, by + padY + fontSize + gap)
    }

    ctx.restore()
  }

  return {
    overlay,
    setState(s) {
      state = s
      if (!s || s.points.length === 0) {
        cached = null
        return
      }
      const pts = s.cursor ? [...s.points, s.cursor] : s.points
      cached = pts.length >= 2 ? measurePath(pts, s.settings, s.routes) : null
    },
  }
}
