// Recorte não retangular de submapas (params.region.outline): teste de ponto e máscara de células.
import { getMesh } from './mesh'
import type { SubmapShape, World } from './world'

/** Winding number do ponto em relação a todos os anéis de uma camada. */
function winding(shape: SubmapShape, x: number, y: number): number {
  let wn = 0
  for (const ring of shape) {
    for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
      const ax = ring[j]
      const ay = ring[j + 1]
      const bx = ring[i]
      const by = ring[i + 1]
      if (ay <= y === by <= y) continue // aresta não cruza a horizontal do ponto
      const side = (bx - ax) * (y - ay) - (x - ax) * (by - ay)
      if (by > y && side > 0) wn++
      else if (by <= y && side < 0) wn--
    }
  }
  return wn
}

/** Nonzero winding, inside every layer; true when outline is undefined. */
export function pointInShape(outline: readonly SubmapShape[] | undefined, x: number, y: number): boolean {
  return !outline || outline.every((shape) => winding(shape, x, y) !== 0)
}

const cache = new WeakMap<object, { points: Float32Array; cells: Uint8Array }>()

/**
 * null = no outline. 2 = center inside, 1 = neighbour of a 2, 0 = outside.
 * shortcut: células × arestas, uma vez por mapa; indexar as arestas por faixa se pesar.
 */
export function shapeCells(w: World): Uint8Array | null {
  const region = w.params.region
  if (!region?.outline) return null
  const hit = cache.get(region)
  if (hit && hit.points === w.points) return hit.cells

  const { n, nOff, nIdx } = getMesh(w)
  const cells = new Uint8Array(n)
  for (let i = 0; i < n; i++) {
    if (pointInShape(region.outline, w.points[2 * i], w.points[2 * i + 1])) cells[i] = 2
  }
  for (let i = 0; i < n; i++) {
    if (cells[i] !== 2) continue
    for (let k = nOff[i]; k < nOff[i + 1]; k++) if (!cells[nIdx[k]]) cells[nIdx[k]] = 1
  }
  cache.set(region, { points: w.points, cells })
  return cells
}
