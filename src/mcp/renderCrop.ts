// ViewBox calculation, kingdom bounding boxes, and OOM-safe raster sizing for headless rendering.
import { getMesh } from '../core/mesh'
import type { World } from '../core/world'

export interface CropRect {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

export interface ViewBox {
  x: number
  y: number
  w: number
  h: number
}

const MIN_CROP_SIDE = 32
const MAX_ASPECT_RATIO = 4
const MAX_RASTER_DIM = 4096

/** Computes the polygon bounding box of a kingdom's territory expanded by a margin. */
export function kingdomBounds(w: World, kingdomId: number, marginFrac = 0.08): CropRect {
  if (!w.states.some((st) => st.id === kingdomId)) {
    throw new Error(`Reino id=${kingdomId} não encontrado.`)
  }
  const mesh = getMesh(w)
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let found = false

  for (let i = 0; i < mesh.n; i++) {
    if (w.stateId[i] !== kingdomId) continue
    const poly = mesh.polys[i]
    if (!poly || poly.length < 2) continue
    found = true
    for (let k = 0; k < poly.length; k += 2) {
      const px = poly[k]
      const py = poly[k + 1]
      if (px < minX) minX = px
      if (px > maxX) maxX = px
      if (py < minY) minY = py
      if (py > maxY) maxY = py
    }
  }

  if (!found) {
    throw new Error(`Reino id=${kingdomId} não possui território no mapa.`)
  }

  const bw = maxX - minX
  const bh = maxY - minY
  const margin = Math.max(20, marginFrac * Math.max(bw, bh))
  return {
    minX: minX - margin,
    minY: minY - margin,
    maxX: maxX + margin,
    maxY: maxY + margin,
  }
}

function expandToSpan(a: number, b: number, targetSpan: number, lo: number, hi: number): [number, number] {
  const span = Math.min(targetSpan, hi - lo)
  if (b - a >= span) return [a, b]
  const mid = (a + b) / 2
  let na = mid - span / 2
  let nb = mid + span / 2
  if (na < lo) {
    na = lo
    nb = lo + span
  } else if (nb > hi) {
    nb = hi
    na = hi - span
  }
  return [na, nb]
}

/**
 * Resolves the SVG viewBox for the map sheet, optionally cropped to a rectangle or a focused kingdom.
 * Clamps to the sheet bounds, guarantees at least 32 units per side, and caps aspect ratio at 4:1.
 */
export function resolveViewBox(
  w: World,
  pad: number,
  opts?: { crop?: CropRect; focusKingdomId?: number; margin?: number },
): { viewBox: ViewBox; cropped: boolean } {
  const sheetMinX = -pad + 0
  const sheetMinY = -pad + 0
  const sheetMaxX = w.width + pad
  const sheetMaxY = w.height + pad

  if (opts?.crop !== undefined && opts?.focusKingdomId !== undefined) {
    throw new Error('Informe apenas crop ou focusKingdomId, não ambos ao mesmo tempo.')
  }

  if (opts?.crop === undefined && opts?.focusKingdomId === undefined) {
    return {
      viewBox: { x: sheetMinX, y: sheetMinY, w: w.width + 2 * pad, h: w.height + 2 * pad },
      cropped: false,
    }
  }

  let rect: CropRect
  if (opts.focusKingdomId !== undefined) {
    const marginFrac = opts.margin ?? 0.08
    if (!Number.isFinite(marginFrac) || marginFrac < 0) {
      throw new Error('Margem (margin) inválida: deve ser um número finito maior ou igual a 0.')
    }
    rect = kingdomBounds(w, opts.focusKingdomId, marginFrac)
  } else {
    rect = opts.crop!
  }

  if (
    !Number.isFinite(rect.minX) ||
    !Number.isFinite(rect.minY) ||
    !Number.isFinite(rect.maxX) ||
    !Number.isFinite(rect.maxY) ||
    rect.maxX <= rect.minX ||
    rect.maxY <= rect.minY
  ) {
    throw new Error('Retângulo de recorte (crop) inválido: use coordenadas finitas com maxX > minX e maxY > minY.')
  }

  let x0 = Math.max(sheetMinX, rect.minX)
  let y0 = Math.max(sheetMinY, rect.minY)
  let x1 = Math.min(sheetMaxX, rect.maxX)
  let y1 = Math.min(sheetMaxY, rect.maxY)

  if (x1 <= x0 || y1 <= y0) {
    throw new Error('Área de recorte (crop) não intercepta os limites da folha do mapa.')
  }

  ;[x0, x1] = expandToSpan(x0, x1, MIN_CROP_SIDE, sheetMinX, sheetMaxX)
  ;[y0, y1] = expandToSpan(y0, y1, MIN_CROP_SIDE, sheetMinY, sheetMaxY)

  const vw = x1 - x0
  const vh = y1 - y0
  if (vw / vh > MAX_ASPECT_RATIO) {
    ;[y0, y1] = expandToSpan(y0, y1, vw / MAX_ASPECT_RATIO, sheetMinY, sheetMaxY)
  } else if (vh / vw > MAX_ASPECT_RATIO) {
    ;[x0, x1] = expandToSpan(x0, x1, vh / MAX_ASPECT_RATIO, sheetMinX, sheetMaxX)
  }

  return {
    viewBox: { x: x0 + 0, y: y0 + 0, w: x1 - x0, h: y1 - y0 },
    cropped: true,
  }
}

/** Hairline scale (pixels per map unit) for rendering `vb` at `targetWidth` pixels. */
export function scaleForViewBox(targetWidth: number, vb: ViewBox): number {
  return Math.max(0.25, Math.min(16, targetWidth / vb.w))
}

/** Computes target raster width and hairline scale for a viewBox with OOM protection (height <= 4096). */
export function rasterSizeForViewBox(vb: ViewBox, maxWidth: number, cropped: boolean): { targetWidth: number; scale: number } {
  const clampedMaxW = Math.round(Math.max(256, Math.min(MAX_RASTER_DIM, maxWidth)))
  const density = cropped ? 8 : 2
  let targetWidth = Math.max(1, Math.min(clampedMaxW, Math.round(vb.w * density)))
  if (targetWidth * (vb.h / vb.w) > MAX_RASTER_DIM) {
    targetWidth = Math.max(1, Math.floor(MAX_RASTER_DIM * (vb.w / vb.h)))
  }
  return { targetWidth, scale: scaleForViewBox(targetWidth, vb) }
}
