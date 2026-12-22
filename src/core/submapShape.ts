// Formas de recorte de submapas: contorno de um reino, composição com as camadas do pai e poda do que fica fora.
import { Biome, isWaterBiome } from './biomes'
import { cellSetLoops } from './cellLoops'
import { neighborMajority, type CropRect } from './kingdoms'
import { clamp } from './math'
import { getMesh } from './mesh'
import { clipPolylineToRect } from './polyline'
import { pointInShape, shapeCells } from './shape'
import { LIMITS, round, SHAPE_LIMITS, type SubmapShape, type World } from './world'

/** Anéis de mar em volta do reino, em células do pai: a costa refinada do filho se desloca e não pode ser cortada. */
const SEA_BAND = 2

/** Contorno de um reino em coordenadas do mapa: terra do reino, faixa de mar e lagos vizinhos. */
export function kingdomShape(w: World, kingdomId: number): SubmapShape {
  const mesh = getMesh(w)
  const owner = Uint16Array.from(w.stateId)
  // Na borda do mapa o Delaunay liga células distantes; só conta quem se toca dentro da folha.
  const majority = (i: number): number => {
    if (!neighborMajority(owner, mesh, i)) return 0
    const nIdx = Int32Array.from(mesh.voronoi.neighbors(i))
    return neighborMajority(owner, { nOff: Int32Array.of(0, nIdx.length), nIdx }, 0)
  }
  // Água disputada vai para o reino com mais vizinhos; escreve após a rodada para não depender da ordem.
  const grow = (water: Biome): boolean => {
    const assigned: [number, number][] = []
    for (let i = 0; i < mesh.n; i++) {
      if (w.biome[i] !== water || owner[i]) continue
      const best = majority(i)
      if (best) assigned.push([i, best])
    }
    for (const [i, s] of assigned) owner[i] = s
    return assigned.length > 0
  }
  for (let ring = 0; ring < SEA_BAND; ring++) grow(Biome.Ocean)
  while (grow(Biome.Lake));
  return fitShape(cellSetLoops(mesh, w.width, w.height, (i) => owner[i] === kingdomId).landFill.map((l) => l.pts))
}

/** Reduz os anéis por passo uniforme até caber em `SHAPE_LIMITS.points`; descarta anéis com menos de 3 pontos. */
export function fitShape(rings: SubmapShape): SubmapShape {
  const total = rings.reduce((sum, ring) => sum + ring.length / 2, 0)
  for (let stride = Math.max(1, Math.ceil(total / SHAPE_LIMITS.points)); ; stride++) {
    const out = rings
      .map((ring) => ring.filter((_, i) => (i >> 1) % stride === 0))
      .filter((ring) => ring.length >= 6)
    if (out.reduce((sum, ring) => sum + ring.length / 2, 0) <= SHAPE_LIMITS.points) return out
  }
}

/**
 * Camadas do filho: as do pai que cortam o recorte, mais a forma nova (`shape`, em coordenadas do pai),
 * todas levadas à folha do filho.
 */
export function childOutline(
  parent: World,
  crop: CropRect,
  shape: SubmapShape | undefined,
  toX: (x: number) => number,
  toY: (y: number) => number,
): SubmapShape[] | undefined {
  const cx = (crop.minX + crop.maxX) / 2
  const cy = (crop.minY + crop.maxY) / 2
  const layers = (parent.params.region?.outline ?? []).filter(
    (layer) =>
      !pointInShape([layer], cx, cy) ||
      layer.some((ring) => clipPolylineToRect([...ring, ring[0], ring[1]], crop.minX, crop.minY, crop.maxX, crop.maxY).length > 0),
  )
  if (shape) layers.push(shape)
  if (!layers.length) return undefined
  if (layers.length > SHAPE_LIMITS.layers) throw new Error(`Submapa com formas aninhadas demais (máximo de ${SHAPE_LIMITS.layers}).`)
  // `+ 0` evita -0, que não sobrevive ao JSON.
  return layers.map((layer) => fitShape(layer.map((ring) => ring.map((v, i) => round(i % 2 ? toY(v) : toX(v), 2) + 0))))
}

/** Remove reinos, lugares, rios e rotas fora do contorno (o terreno fica). Com `owner`, toda a terra visível é dele. */
export function pruneToShape(w: World, owner?: number): World {
  const cells = shapeCells(w)
  if (!cells) return w
  const outline = w.params.region!.outline
  const mesh = getMesh(w)

  const stateId = w.stateId.map((s, i) => (!cells[i] ? 0 : owner !== undefined && !isWaterBiome(w.biome[i]) ? owner : s))
  const present = new Set<number>()
  for (let i = 0; i < mesh.n; i++) if (cells[i] === 2) present.add(stateId[i])
  if (owner !== undefined) present.add(owner)
  for (let i = 0; i < mesh.n; i++) if (!present.has(stateId[i])) stateId[i] = 0

  const inside = (p: { x: number; y: number }) => pointInShape(outline, p.x, p.y)
  const markers = w.markers.filter(inside)
  const kept = new Set(markers.map((m) => m.id))
  const states = w.states
    .filter((s) => present.has(s.id))
    .map((s) => (s.capital !== null && !kept.has(s.capital) ? { ...s, capital: null } : s))

  const step = Math.sqrt((w.width * w.height) / mesh.n)
  const touches = (pts: readonly number[]) => {
    for (let i = 0; i < pts.length; i += 2) {
      const [x, y] = [pts[i], pts[i + 1]]
      const [nx, ny] = i + 2 < pts.length ? [pts[i + 2], pts[i + 3]] : [x, y]
      const n = Math.max(1, Math.ceil(Math.hypot(nx - x, ny - y) / step))
      for (let k = 0; k < n; k++) if (pointInShape(outline, x + ((nx - x) * k) / n, y + ((ny - y) * k) / n)) return true
    }
    return false
  }

  const { cities, ...rest } = w
  const keptCities = cities?.filter((c) => kept.has(c.markerId))
  return {
    ...rest,
    params: { ...w.params, kingdoms: clamp(states.length, LIMITS.kingdoms[0], LIMITS.kingdoms[1]) },
    stateId,
    states,
    markers,
    labels: w.labels.filter(inside),
    rivers: w.rivers.filter((r) => r.cells.some((c) => cells[c] === 2)),
    routes: w.routes.filter((r) => touches(r.points)),
    ...(keptCities?.length ? { cities: keptCities } : {}),
  }
}
