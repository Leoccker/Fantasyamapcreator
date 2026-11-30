// Markers and labels. They are drawn over the cached map every frame (and once more into PNG exports), so
// moving, renaming or deleting one never rebuilds the map, and text is sharp at any zoom.
import { DEFAULT_SHAPE_W, iconDef, SHAPE_PAINTS, type MarkerKind } from '../core/icons'
import { labelArcAngle, labelTracking, MARKER_SIZE, sameSel, type Sel } from '../core/items'
import type { Label, Marker, World } from '../core/world'
import type { Layers } from './draw'
import { MAP_FONT } from './fonts'
import { iconImage } from './iconImages'
import { INK, PAPER, SEA_INK, SHAPE_COLORS } from './palette'
import { pathFromData } from './path'

const SELECTED = '#9c2f1f'
const LABEL_HALO = 0.22 // halo width as a fraction of the label size
const MARKER_TEXT = { big: 12, other: 10 } // marker name sizes, map units
const UPLOAD_SIZE = MARKER_SIZE * 1.25 // uploaded pictures have no outline, so they get a little more room

export interface PlacesState {
  layers: Layers
  /** False until the map font is loaded: text waits rather than flashing in the fallback font. */
  textReady: boolean
  selection?: Sel | null
  /** An item being dragged, drawn at this position instead of its stored one. */
  drag?: { sel: Sel; x: number; y: number } | null
}

export function drawPlaces(ctx: CanvasRenderingContext2D, w: World, o: PlacesState): void {
  const at = <T extends Marker | Label>(it: T, type: Sel['type']): T =>
    o.drag && sameSel(o.drag.sel, { type, id: it.id }) ? { ...it, x: o.drag.x, y: o.drag.y } : it
  const isSel = (type: Sel['type'], id: number) => sameSel(o.selection, { type, id })
  // Constant on-screen width for the selection ring, whatever the zoom.
  const px = 1 / ctx.getTransform().a

  ctx.save()
  ctx.lineJoin = 'round'
  if (o.layers.labels && o.textReady) {
    for (const raw of w.labels) {
      drawLabel(ctx, at(raw, 'label'), isSel('label', raw.id), px)
    }
  }
  if (o.layers.markers) {
    const uploads = new Map(w.icons.map((i) => [i.id, i.src]))
    for (const raw of w.markers) {
      const m = at(raw, 'marker')
      const img = m.icon ? iconImage(uploads.get(m.icon)) : null
      if (img) ctx.drawImage(img, m.x - UPLOAD_SIZE / 2, m.y - UPLOAD_SIZE / 2, UPLOAD_SIZE, UPLOAD_SIZE)
      else drawIcon(ctx, m.kind, m.x, m.y)
      if (o.textReady && m.name) {
        const def = iconDef(m.kind)
        ctx.font = `${def.italic ? 'italic ' : ''}${def.big ? MARKER_TEXT.big : MARKER_TEXT.other}px ${MAP_FONT}`
        ctx.textAlign = 'center'
        ctx.textBaseline = 'top'
        haloText(ctx, m.name, m.x, m.y + MARKER_SIZE * 0.6, 3)
      }
      if (isSel('marker', m.id)) {
        circle(ctx, m.x, m.y, MARKER_SIZE * 0.85)
        ctx.strokeStyle = SELECTED
        ctx.lineWidth = 2 * px
        ctx.stroke()
      }
    }
  }
  ctx.restore()
}

function drawLabel(ctx: CanvasRenderingContext2D, l: Label, selected: boolean, px: number): void {
  const style = l.style ?? 'normal'
  const italic = style === 'sea' || style === 'region'
  const tracking = labelTracking(l.style) * l.size
  const ink = style === 'sea' ? SEA_INK : INK
  const halo = l.size * LABEL_HALO
  const theta = labelArcAngle(l.curve)

  ctx.save()
  ctx.translate(l.x, l.y)
  ctx.rotate((l.rotation * Math.PI) / 180)
  ctx.font = `${italic ? 'italic ' : ''}${l.size}px ${MAP_FONT}`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'

  if (Math.abs(theta) < 1e-3) {
    drawStraightLabel(ctx, l.text, l.size, tracking, halo, ink, selected, px)
  } else {
    drawCurvedLabel(ctx, l.text, l.size, tracking, theta, halo, ink, selected, px)
  }

  ctx.restore()
}

/** Measures each glyph and total width with extra tracking between characters. */
function measureGlyphs(ctx: CanvasRenderingContext2D, text: string, tracking: number): { chars: string[]; widths: number[]; totalW: number } {
  const chars = [...text]
  const widths = chars.map((ch) => ctx.measureText(ch).width)
  const totalW = widths.reduce((a, b) => a + b, 0) + Math.max(0, chars.length - 1) * tracking
  return { chars, widths, totalW }
}

function drawStraightLabel(
  ctx: CanvasRenderingContext2D,
  text: string,
  size: number,
  tracking: number,
  halo: number,
  ink: string,
  selected: boolean,
  px: number,
): void {
  const canLetterSpace = typeof (ctx as unknown as { letterSpacing?: unknown }).letterSpacing === 'string'
  if (tracking <= 0 || canLetterSpace) {
    if (canLetterSpace) ctx.letterSpacing = tracking > 0 ? `${tracking}px` : '0px'
    haloText(ctx, text, 0, 0, halo, ink)
    if (selected) {
      const wd = ctx.measureText(text).width
      ctx.strokeStyle = SELECTED
      ctx.lineWidth = 1.5 * px
      ctx.strokeRect(-wd / 2 - 4, -size / 2 - 3, wd + 8, size + 6)
    }
    if (canLetterSpace) ctx.letterSpacing = '0px'
    return
  }

  // Fallback for environments without CanvasRenderingContext2D.letterSpacing
  const { chars, widths, totalW } = measureGlyphs(ctx, text, tracking)
  const positions: number[] = []
  let cursor = -totalW / 2
  for (let i = 0; i < chars.length; i++) {
    positions.push(cursor + widths[i] / 2)
    cursor += widths[i] + tracking
  }
  ctx.strokeStyle = PAPER
  ctx.lineWidth = halo
  for (let i = 0; i < chars.length; i++) ctx.strokeText(chars[i], positions[i], 0)
  ctx.fillStyle = ink
  for (let i = 0; i < chars.length; i++) ctx.fillText(chars[i], positions[i], 0)

  if (selected) {
    ctx.strokeStyle = SELECTED
    ctx.lineWidth = 1.5 * px
    ctx.strokeRect(-totalW / 2 - 4, -size / 2 - 3, totalW + 8, size + 6)
  }
}

/**
 * Draws text along a circular arc centered so the midpoint stays at (0, 0).
 * Strokes all halos before filling ink so neighboring halos never paint over adjacent letters.
 */
function drawCurvedLabel(
  ctx: CanvasRenderingContext2D,
  text: string,
  size: number,
  tracking: number,
  theta: number,
  halo: number,
  ink: string,
  selected: boolean,
  px: number,
): void {
  if (typeof (ctx as unknown as { letterSpacing?: unknown }).letterSpacing === 'string') ctx.letterSpacing = '0px'
  const { chars, widths, totalW } = measureGlyphs(ctx, text, tracking)
  if (totalW <= 1) {
    haloText(ctx, text, 0, 0, halo, ink)
    return
  }

  // Signed radius: positive curves ends downward (arch up), negative curves ends upward (smile).
  const r = totalW / theta
  const placements: { ch: string; x: number; y: number; ang: number }[] = []
  let cursor = -totalW / 2
  for (let i = 0; i < chars.length; i++) {
    const s = cursor + widths[i] / 2
    const ang = s / r
    placements.push({ ch: chars[i], x: r * Math.sin(ang), y: r * (1 - Math.cos(ang)), ang })
    cursor += widths[i] + tracking
  }

  for (const pass of ['stroke', 'fill'] as const) {
    if (pass === 'stroke') {
      ctx.strokeStyle = PAPER
      ctx.lineWidth = halo
    } else {
      ctx.fillStyle = ink
    }
    for (const p of placements) {
      ctx.save()
      ctx.translate(p.x, p.y)
      ctx.rotate(p.ang)
      if (pass === 'stroke') ctx.strokeText(p.ch, 0, 0)
      else ctx.fillText(p.ch, 0, 0)
      ctx.restore()
    }
  }

  if (selected) {
    const absR = Math.abs(r)
    const halfH = size / 2 + 3
    const padAng = 4 / Math.max(absR, 1)
    const halfSpan = Math.abs(theta) / 2 + padAng
    const baseAng = r > 0 ? -Math.PI / 2 : Math.PI / 2
    const rOut = absR + halfH
    const rIn = Math.max(2, absR - halfH)
    ctx.beginPath()
    ctx.arc(0, r, rOut, baseAng - halfSpan, baseAng + halfSpan)
    ctx.arc(0, r, rIn, baseAng + halfSpan, baseAng - halfSpan, true)
    ctx.closePath()
    ctx.strokeStyle = SELECTED
    ctx.lineWidth = 1.5 * px
    ctx.stroke()
  }
}

/** Ink text with a paper halo, so it stays readable over hatching, forests and borders. */
export function haloText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, halo: number, ink = INK) {
  ctx.strokeStyle = PAPER
  ctx.lineWidth = halo
  ctx.strokeText(text, x, y)
  ctx.fillStyle = ink
  ctx.fillText(text, x, y)
}

/** Starts a new path holding one circle. */
function circle(ctx: CanvasRenderingContext2D, x: number, y: number, r: number) {
  ctx.beginPath()
  ctx.arc(x, y, r, 0, Math.PI * 2)
}

const shapePaths = new Map<string, Path2D>()

/** A catalog icon (see core/icons.ts), centered on (x, y), MARKER_SIZE map units across. */
export function drawIcon(ctx: CanvasRenderingContext2D, kind: MarkerKind, x: number, y: number): void {
  const r = MARKER_SIZE / 2
  ctx.save()
  ctx.translate(x, y)
  ctx.scale(r, r)
  for (const [d, style, w = DEFAULT_SHAPE_W] of iconDef(kind).shapes) {
    let p = shapePaths.get(d)
    if (!p) shapePaths.set(d, (p = pathFromData(d)))
    ctx.lineWidth = w / r
    for (const [letter, paint, color] of SHAPE_PAINTS) {
      if (!style.includes(letter)) continue
      if (paint === 'fill') {
        ctx.fillStyle = SHAPE_COLORS[color]
        ctx.fill(p)
      } else {
        ctx.strokeStyle = SHAPE_COLORS[color]
        ctx.stroke(p)
      }
    }
  }
  ctx.restore()
}
