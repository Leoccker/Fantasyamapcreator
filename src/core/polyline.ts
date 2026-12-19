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

export interface ClippedPolyline {
  points: number[]
  values?: number[]
}

/**
 * Recorta uma polilinha flat [x0, y0, ...] ao retângulo [minX, maxX] × [minY, maxY] via Liang–Barsky exato.
 * Retorna 0, 1 ou mais sub-polilinhas contínuas caso o traçado saia e reentre no retângulo.
 * Quando `values` (1 número por vértice) é informado, interpola linearmente nos cortes.
 */
export function clipPolylineToRect(
  pts: readonly number[],
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
  values?: readonly number[],
): ClippedPolyline[] {
  const n = Math.floor(pts.length / 2)
  if (n < 2) return []
  const hasValues = values !== undefined && values.length >= n
  const out: ClippedPolyline[] = []
  let curPts: number[] = []
  let curVals: number[] | undefined

  const pushPt = (x: number, y: number, val?: number) => {
    const len = curPts.length
    if (len >= 2 && curPts[len - 2] === x && curPts[len - 1] === y) return
    curPts.push(x, y)
    if (hasValues && curVals) curVals.push(val ?? 0)
  }

  const flush = () => {
    if (curPts.length >= 4) {
      out.push(hasValues && curVals ? { points: curPts, values: curVals } : { points: curPts })
    }
    curPts = []
    curVals = hasValues ? [] : undefined
  }

  const startRun = () => {
    curPts = []
    curVals = hasValues ? [] : undefined
  }

  const clipSegment = (x0: number, y0: number, x1: number, y1: number): [number, number] | null => {
    const dx = x1 - x0
    const dy = y1 - y0
    let t0 = 0
    let t1 = 1
    const checks: [number, number][] = [
      [-dx, x0 - minX],
      [dx, maxX - x0],
      [-dy, y0 - minY],
      [dy, maxY - y0],
    ]
    for (const [p, q] of checks) {
      if (p === 0) {
        if (q < 0) return null
      } else {
        const r = q / p
        if (p < 0) {
          if (r > t1) return null
          if (r > t0) t0 = r
        } else {
          if (r < t0) return null
          if (r < t1) t1 = r
        }
      }
    }
    return [t0, t1]
  }

  for (let i = 0; i < n - 1; i++) {
    const x0 = pts[2 * i]
    const y0 = pts[2 * i + 1]
    const x1 = pts[2 * i + 2]
    const y1 = pts[2 * i + 3]
    const seg = clipSegment(x0, y0, x1, y1)
    if (!seg) {
      if (curPts.length > 0) flush()
      continue
    }
    const [t0, t1] = seg
    const ax = t0 === 0 ? x0 : x0 + (x1 - x0) * t0
    const ay = t0 === 0 ? y0 : y0 + (y1 - y0) * t0
    const bx = t1 === 1 ? x1 : x0 + (x1 - x0) * t1
    const by = t1 === 1 ? y1 : y0 + (y1 - y0) * t1
    const v0 = hasValues ? values[i] : 0
    const v1 = hasValues ? values[i + 1] : 0
    const va = hasValues ? v0 + (v1 - v0) * t0 : undefined
    const vb = hasValues ? v0 + (v1 - v0) * t1 : undefined

    if (curPts.length === 0) {
      startRun()
      pushPt(ax, ay, va)
    } else if (t0 > 0) {
      flush()
      startRun()
      pushPt(ax, ay, va)
    }
    pushPt(bx, by, vb)
    if (t1 < 1) flush()
  }
  if (curPts.length > 0) flush()
  return out
}
