// Pure geometry: turns loose coast edge segments into smooth polylines, and builds closed land silhouettes
// even when land touches the map borders ('inland' and 'coast' templates). No DOM.
import { cellSetLoops, smooth, type Polyline } from '../core/cellLoops'
import { coastEdges, getMesh, isLand, type Mesh } from '../core/mesh'
import type { World } from '../core/world'
import { PathData } from './path'

export { smooth, type Polyline }

export interface LandGeometry {
  /** Apenas arestas terra↔água (para traço da costa e hachura do mar; exclui bordas secas do mapa). */
  coast: Polyline[]
  /** Loops 100% fechados da silhueta de terra (para fill/clip evenodd de água, biomas, reinos e máscara de hachura). */
  landFill: Polyline[]
}

/** Chains x1,y1,x2,y2 segments that share endpoints into polylines (closed loops where possible). */
export function chainEdges(edges: Float32Array): Polyline[] {
  const m = edges.length / 4
  const at = new Map<string, number[]>()
  const key = (x: number, y: number) => x + ',' + y
  for (let e = 0; e < m; e++) {
    for (const end of [0, 2]) {
      const k = key(edges[4 * e + end], edges[4 * e + end + 1])
      const list = at.get(k)
      if (list) list.push(e)
      else at.set(k, [e])
    }
  }
  const used = new Uint8Array(m)
  const lines: Polyline[] = []
  for (let s = 0; s < m; s++) {
    if (used[s]) continue
    used[s] = 1
    const sx = edges[4 * s]
    const sy = edges[4 * s + 1]
    const pts = [sx, sy]
    let x = edges[4 * s + 2]
    let y = edges[4 * s + 3]
    for (;;) {
      pts.push(x, y)
      const next = at.get(key(x, y))?.find((e) => !used[e])
      if (next === undefined) break
      used[next] = 1
      const flip = edges[4 * next] === x && edges[4 * next + 1] === y
      x = flip ? edges[4 * next + 2] : edges[4 * next]
      y = flip ? edges[4 * next + 3] : edges[4 * next + 1]
    }
    const closed = pts.length > 4 && pts[pts.length - 2] === sx && pts[pts.length - 1] === sy
    if (closed) pts.length -= 2 // drop the repeated start point
    lines.push({ pts, closed })
  }
  return lines
}

/** Converte uma lista de polilinhas em string SVG `d`. */
export function polylinesToPathData(lines: readonly Polyline[]): string {
  const d = new PathData()
  for (const { pts, closed } of lines) {
    if (pts.length < 4) continue
    d.moveTo(pts[0], pts[1])
    for (let k = 2; k < pts.length; k += 2) d.lineTo(pts[k], pts[k + 1])
    if (closed) d.closePath()
  }
  return d.d
}

const landGeomMemo = new WeakMap<Uint8Array, { points: Float32Array; geom: LandGeometry }>()

/**
 * Extrai a geometria de costa (`coast`) e os loops sempre fechados de terra (`landFill`).
 * Em mapas cujas bordas são 100% água (continents/archipelago/pangea), usa o caminho rápido idêntico ao original.
 * Quando a terra toca a borda do mapa (inland/coast ou escultura), cancela arestas internas dos polígonos Voronoi
 * para fechar a silhueta contra a moldura sem desenhar linha de costa nem hachura nas bordas secas.
 */
export function buildLandGeometry(world: Pick<World, 'points' | 'biome' | 'width' | 'height'>, mesh: Mesh = getMesh(world)): LandGeometry {
  const cached = landGeomMemo.get(world.biome)
  if (cached && cached.points === world.points) return cached.geom

  let touchesBorder = false
  for (let i = 0; i < mesh.n; i++) {
    if (mesh.isHull[i] && isLand(world, i)) {
      touchesBorder = true
      break
    }
  }

  let geom: LandGeometry
  if (!touchesBorder) {
    const coast = chainEdges(coastEdges(world, mesh)).map((l) => smooth(l))
    geom = { coast, landFill: coast }
  } else {
    geom = cellSetLoops(mesh, world.width, world.height, (i) => isLand(world, i))
  }

  landGeomMemo.set(world.biome, { points: world.points, geom })
  return geom
}
