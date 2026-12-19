// Pan/zoom math, pure. One definition of "where the map is on screen", shared by painting and mouse input.
// `pad` is the frame margin around the W x H map, in map units: the whole sheet (map + margin) is fitted to the
// canvas, while world coordinates stay map coordinates ((0, 0) is still the map's top-left corner).
import type { CropRect } from '../core/kingdoms'

export interface View {
  /** Pan in CSS pixels, added after centering. */
  x: number
  y: number
  /** Multiplies the scale that fits the whole sheet in the canvas. */
  zoom: number
}

export const HOME: View = { x: 0, y: 0, zoom: 1 }
export const ZOOM_MIN = 0.5
export const ZOOM_MAX = 8

/** Frame margin in map units; the single place that decides it. 0 when the frame layer is off. */
export const framePad = (w: { width: number; height: number }, frameOn: boolean) => (frameOn ? Math.round(Math.min(w.width, w.height) * 0.06) : 0)

/**
 * World -> screen transform: screen = o + s * world. cw/ch are in the same pixel unit as the result;
 * r converts the view's CSS-pixel pan into that unit (devicePixelRatio for the canvas, 1 for CSS).
 * The frame is symmetric around the map, so it only changes the fit, not the centering.
 */
export function transform(v: View, W: number, H: number, pad: number, cw: number, ch: number, r = 1) {
  const fit = Math.min(cw / (W + 2 * pad), ch / (H + 2 * pad))
  return {
    s: fit * v.zoom,
    ox: (cw - W * fit) / 2 + v.x * r,
    oy: (ch - H * fit) / 2 + v.y * r,
  }
}

/** CSS pixel (relative to the canvas) -> world coordinates. */
export function screenToWorld(v: View, W: number, H: number, pad: number, cssW: number, cssH: number, px: number, py: number): [number, number] {
  const { s, ox, oy } = transform(v, W, H, pad, cssW, cssH)
  return [(px - ox) / s, (py - oy) / s]
}

/** Zooms by `factor` keeping the world point under (px, py) fixed on screen. */
export function zoomAt(v: View, W: number, H: number, pad: number, cssW: number, cssH: number, px: number, py: number, factor: number): View {
  const zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, v.zoom * factor))
  const k = zoom / v.zoom
  const { ox: bx, oy: by } = transform(HOME, W, H, pad, cssW, cssH) // centering offset, without pan
  return { zoom, x: px - bx - (px - bx - v.x) * k, y: py - by - (py - by - v.y) * k }
}

/** Pans (and zooms in to at least `minZoom`) so world point (wx, wy) lands in the middle of the canvas. */
export function centerOn(v: View, W: number, H: number, pad: number, cssW: number, cssH: number, wx: number, wy: number, minZoom = 2): View {
  const zoom = Math.max(v.zoom, minZoom)
  const { s, ox, oy } = transform({ x: 0, y: 0, zoom }, W, H, pad, cssW, cssH)
  return { zoom, x: cssW / 2 - (ox + s * wx), y: cssH / 2 - (oy + s * wy) }
}

export interface CropScreenMetrics {
  /** Maior razão entre o tamanho do crop na tela e o viewport: max(screenW/cssW, screenH/cssH). */
  coverage: number
  screenW: number
  screenH: number
  /** Se o centro do viewport cai dentro do crop. */
  centerInside: boolean
  /** Se o retângulo do crop intersecta o viewport. */
  intersects: boolean
}

/** Calcula cobertura, dimensões em pixels CSS e visibilidade de um `crop` do mapa sob a câmera `v`. */
export function cropScreenMetrics(
  v: View,
  W: number,
  H: number,
  pad: number,
  cssW: number,
  cssH: number,
  crop: CropRect,
): CropScreenMetrics {
  const { s, ox, oy } = transform(v, W, H, pad, cssW, cssH, 1)
  const x0 = ox + crop.minX * s
  const y0 = oy + crop.minY * s
  const x1 = ox + crop.maxX * s
  const y1 = oy + crop.maxY * s
  const screenW = Math.max(0, x1 - x0)
  const screenH = Math.max(0, y1 - y0)
  const coverage = cssW > 0 && cssH > 0 ? Math.max(screenW / cssW, screenH / cssH) : 0
  const cx = cssW / 2
  const cy = cssH / 2
  return {
    coverage,
    screenW,
    screenH,
    centerInside: cx >= x0 && cx <= x1 && cy >= y0 && cy <= y1,
    intersects: x1 > 0 && x0 < cssW && y1 > 0 && y0 < cssH,
  }
}

/** Converte a câmera do mapa pai para a câmera equivalente no submapa filho (mantendo o centro da tela no mesmo pixel). */
export function parentViewToChildView(
  vParent: View,
  parent: { width: number; height: number },
  padParent: number,
  child: { width: number; height: number },
  padChild: number,
  crop: CropRect,
  cssW: number,
  cssH: number,
): View {
  const tP = transform(vParent, parent.width, parent.height, padParent, cssW, cssH, 1)
  const cropW = crop.maxX - crop.minX
  const cropH = crop.maxY - crop.minY
  const fitC = Math.min(cssW / (child.width + 2 * padChild), cssH / (child.height + 2 * padChild))
  const scaleRatio = (child.width / cropW + child.height / cropH) / 2
  const targetS = tP.s / scaleRatio
  const zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, targetS / fitC))
  const wxP = (cssW / 2 - tP.ox) / tP.s
  const wyP = (cssH / 2 - tP.oy) / tP.s
  const wxC = (wxP - crop.minX) * (child.width / cropW)
  const wyC = (wyP - crop.minY) * (child.height / cropH)
  const sC = fitC * zoom
  const baseOxC = (cssW - child.width * fitC) / 2
  const baseOyC = (cssH - child.height * fitC) / 2
  return { zoom, x: cssW / 2 - baseOxC - sC * wxC, y: cssH / 2 - baseOyC - sC * wyC }
}

/** Inversa exata de `parentViewToChildView`: converte a câmera do submapa filho para a câmera equivalente no mapa pai. */
export function childViewToParentView(
  vChild: View,
  child: { width: number; height: number },
  padChild: number,
  parent: { width: number; height: number },
  padParent: number,
  crop: CropRect,
  cssW: number,
  cssH: number,
): View {
  const tC = transform(vChild, child.width, child.height, padChild, cssW, cssH, 1)
  const cropW = crop.maxX - crop.minX
  const cropH = crop.maxY - crop.minY
  const fitP = Math.min(cssW / (parent.width + 2 * padParent), cssH / (parent.height + 2 * padParent))
  const scaleRatio = (child.width / cropW + child.height / cropH) / 2
  const targetS = tC.s * scaleRatio
  const zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, targetS / fitP))
  const wxC = (cssW / 2 - tC.ox) / tC.s
  const wyC = (cssH / 2 - tC.oy) / tC.s
  const wxP = crop.minX + wxC * (cropW / child.width)
  const wyP = crop.minY + wyC * (cropH / child.height)
  const sP = fitP * zoom
  const baseOxP = (cssW - parent.width * fitP) / 2
  const baseOyP = (cssH - parent.height * fitP) / 2
  return { zoom, x: cssW / 2 - baseOxP - sP * wxP, y: cssH / 2 - baseOyP - sP * wyP }
}
