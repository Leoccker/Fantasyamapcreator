// Utilitários geométricos puros para polilinhas flat [x0, y0, x1, y1, ...]. Sem DOM.
import { clamp } from './math'
import { POINT_DECIMALS, round } from './world'

/** Distância euclidiana entre os centros das células `a` e `b`. */
export const cellDist = (pts: Float32Array, a: number, b: number): number =>
  Math.hypot(pts[2 * a] - pts[2 * b], pts[2 * a + 1] - pts[2 * b + 1])

/** Distância ao quadrado de um ponto (px, py) até o segmento (ax, ay)-(bx, by). */
export function distToSegmentSq(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax
  const dy = by - ay
  const lenSq = dx * dx + dy * dy
  if (lenSq < 1e-9) return (px - ax) ** 2 + (py - ay) ** 2
  const t = clamp(((px - ax) * dx + (py - ay) * dy) / lenSq, 0, 1)
  const cx = ax + t * dx
  const cy = ay + t * dy
  return (px - cx) ** 2 + (py - cy) ** 2
}

/** Menor distância ao quadrado de (x, y) até uma polilinha flat [x0, y0, ...]. */
export function pointToPolylineDistSq(pts: readonly number[], x: number, y: number): number {
  let best = Infinity
  for (let i = 0; i + 3 < pts.length; i += 2) {
    const d = distToSegmentSq(x, y, pts[i], pts[i + 1], pts[i + 2], pts[i + 3])
    if (d < best) best = d
  }
  return best
}

/** Comprimento total em unidades do mapa de uma polilinha flat [x0, y0, ...]. */
export function polylineLength(pts: readonly number[]): number {
  let total = 0
  for (let i = 0; i + 3 < pts.length; i += 2) {
    total += Math.hypot(pts[i + 2] - pts[i], pts[i + 3] - pts[i + 1])
  }
  return total
}

/** Ponto na metade do comprimento de uma polilinha flat (usado para centralizar a câmera). */
export function polylineMidpoint(pts: readonly number[]): { x: number; y: number } | null {
  if (pts.length < 2) return null
  if (pts.length < 4) return { x: pts[0], y: pts[1] }
  const half = polylineLength(pts) / 2
  if (half <= 0) return { x: pts[0], y: pts[1] }
  let acc = 0
  for (let i = 0; i + 3 < pts.length; i += 2) {
    const [ax, ay, bx, by] = [pts[i], pts[i + 1], pts[i + 2], pts[i + 3]]
    const seg = Math.hypot(bx - ax, by - ay)
    if (acc + seg >= half && seg > 0) {
      const t = (half - acc) / seg
      return { x: ax + (bx - ax) * t, y: ay + (by - ay) * t }
    }
    acc += seg
  }
  return { x: pts[pts.length - 2], y: pts[pts.length - 1] }
}

/**
 * Normaliza pontos flat [x0, y0, ...] dentro de [0, width] x [0, height], arredonda para `POINT_DECIMALS`,
 * remove duplicatas consecutivas e limita a `maxPoints` pares. Retorna null se inválido ou < 2 pontos.
 */
export function normalizeFlatPoints(raw: readonly number[], width: number, height: number, maxPoints: number): number[] | null {
  if (raw.length < 4 || raw.length % 2 !== 0) return null
  const pts: number[] = []
  for (let i = 0; i < raw.length && pts.length < maxPoints * 2; i += 2) {
    const rx = raw[i]
    const ry = raw[i + 1]
    if (!Number.isFinite(rx) || !Number.isFinite(ry)) return null
    const x = round(clamp(rx, 0, width), POINT_DECIMALS)
    const y = round(clamp(ry, 0, height), POINT_DECIMALS)
    if (pts.length >= 2 && pts[pts.length - 2] === x && pts[pts.length - 1] === y) continue
    pts.push(x, y)
  }
  return pts.length >= 4 ? pts : null
}
