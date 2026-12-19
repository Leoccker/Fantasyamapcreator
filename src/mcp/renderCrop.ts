// ViewBox calculation, kingdom bounding boxes, and OOM-safe raster sizing for headless rendering.
import { clampCropRect, kingdomBounds, type CropRect } from '../core/kingdoms'
import type { World } from '../core/world'

export { kingdomBounds, type CropRect }

export interface ViewBox {
  x: number
  y: number
  w: number
  h: number
}

const MAX_RASTER_DIM = 4096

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

  const clamped = clampCropRect(
    rect,
    { minX: sheetMinX, minY: sheetMinY, maxX: sheetMaxX, maxY: sheetMaxY },
    {
      invalidMessage: 'Retângulo de recorte (crop) inválido: use coordenadas finitas com maxX > minX e maxY > minY.',
      outsideMessage: 'Área de recorte (crop) não intercepta os limites da folha do mapa.',
    },
  )

  return {
    viewBox: { x: clamped.minX, y: clamped.minY, w: clamped.maxX - clamped.minX, h: clamped.maxY - clamped.minY },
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
