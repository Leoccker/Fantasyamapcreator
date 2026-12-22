// Brush editing, pure. A stroke edits private copies (a BrushSession) and only commitSession() builds a new
// World, so committed Worlds are never mutated and undo can keep plain references to them.
import { Biome, isWaterBiome, NO_BIOME } from './biomes'
import { deriveFeatures } from './features'
import { withoutAuto } from './items'
import { clamp01 } from './math'
import { settleStates, shrinkState } from './kingdoms'
import { getMesh, type Mesh } from './mesh'
import { mergeDerivedRivers, type RiverWidth } from './rivers'
import { shapeCells } from './shape'
import { ELEVATION_DECIMALS, round, type MarkerKind, type RouteKind, type World } from './world'

export type BrushTool = 'raise' | 'lower' | 'smooth' | 'biome' | 'kingdom'

export interface Brush {
  /** Radius in world units (map pixels). */
  radius: number
  /** 0..1 */
  strength: number
  /** Biome painted by the 'biome' tool; NO_BIOME erases back to the automatic climate biome. */
  biome: Biome | typeof NO_BIOME
  /** Kingdom painted by the 'kingdom' tool; 0 erases. */
  state: number
  /** Kind placed by the marker tool. */
  marker: MarkerKind
  /** Uploaded icon (World.icons id) placed by the marker tool instead of the kind's own. */
  icon?: number
  /** Tipo ativo na ferramenta de traçar rotas (padrão: 'road'). */
  routeKind?: RouteKind
  /** Modo ativo na ferramenta de rio: desenhar novo rio ou apagar existente (padrão: 'draw'). */
  riverMode?: 'draw' | 'erase'
  /** Largura desejada para rios desenhados à mão (padrão: 'medium'). */
  riverWidth?: RiverWidth
}

export interface BrushSession {
  base: World
  tool: BrushTool
  elevation: Float32Array
  biome: Uint8Array
  override: Uint8Array
  /** Automatic climate biomes (without overrides), computed lazily when the biome eraser runs. */
  naturalBiome?: Uint8Array
  stateId: Uint16Array
  touched: Set<number>
  /** Cells touched since the last drainFresh(): what the stroke preview must redraw. */
  fresh: Set<number>
  /** 'kingdom': shrink the brush's kingdom; 'biome': erase painted biome back to automatic climate. */
  shrink: boolean
  /** Where the last dab landed; the next dabs continue from here at a fixed spacing. */
  last: [number, number] | null
}

const RAISE_PER_DAB = 0.04

export function startSession(base: World, tool: BrushTool, shrink = false): BrushSession {
  return {
    base,
    tool,
    elevation: Float32Array.from(base.elevation),
    biome: Uint8Array.from(base.biome),
    override: Uint8Array.from(base.biomeOverride),
    stateId: Uint16Array.from(base.stateId),
    touched: new Set(),
    fresh: new Set(),
    shrink,
    last: null,
  }
}

/** Smoothstep falloff: 1 at the center, 0 at the edge. */
export function falloff(d: number, r: number): number {
  if (d >= r) return 0
  const t = 1 - d / r
  return t * t * (3 - 2 * t)
}

/** Cells whose center is within r of (x, y), with their falloff weight. Walks neighbors out from the nearest cell. */
export function cellsInRadius(mesh: Mesh, points: Float32Array, x: number, y: number, r: number): [cell: number, weight: number][] {
  const start = mesh.delaunay.find(x, y)
  const seen = new Set([start])
  const queue = [start]
  const out: [number, number][] = []
  for (let q = 0; q < queue.length; q++) {
    const i = queue[q]
    const d = Math.hypot(points[2 * i] - x, points[2 * i + 1] - y)
    if (d < r) out.push([i, falloff(d, r)])
    else if (i !== start) continue // outside: don't expand further (the start cell always expands)
    for (let k = mesh.nOff[i]; k < mesh.nOff[i + 1]; k++) {
      const j = mesh.nIdx[k]
      if (!seen.has(j)) {
        seen.add(j)
        queue.push(j)
      }
    }
  }
  return out
}

/** Moves the brush to (x, y), dabbing every radius/4 along the way so the result doesn't depend on event rate. */
export function strokeTo(s: BrushSession, x: number, y: number, b: Brush): void {
  if (!s.last) {
    dab(s, x, y, b)
    s.last = [x, y]
    return
  }
  const [lx, ly] = s.last
  const dist = Math.hypot(x - lx, y - ly)
  const step = Math.max(b.radius / 4, 1)
  const n = Math.floor(dist / step)
  for (let k = 1; k <= n; k++) dab(s, lx + ((x - lx) * k * step) / dist, ly + ((y - ly) * k * step) / dist, b)
  if (n > 0) s.last = [lx + ((x - lx) * n * step) / dist, ly + ((y - ly) * n * step) / dist]
}

function touch(s: BrushSession, i: number) {
  s.touched.add(i)
  s.fresh.add(i)
}

function dab(s: BrushSession, x: number, y: number, b: Brush): void {
  const mesh = getMesh(s.base)
  const inside = shapeCells(s.base) // fora do contorno do submapa o pincel não faz nada
  const all = cellsInRadius(mesh, s.base.points, x, y, b.radius)
  const hits = inside ? all.filter(([i]) => inside[i]) : all
  const e = s.elevation
  if (s.tool === 'kingdom') {
    // A kingdom that no longer exists (after "Gerar reinos" or undo) would make the saved file unloadable.
    if (b.state !== 0 && !s.base.states.some((st) => st.id === b.state)) return
    if (s.shrink) {
      const land = hits.map(([i]) => i).filter((i) => !isWaterBiome(s.base.biome[i]))
      for (const i of shrinkState(s.stateId, mesh, land, b.state)) touch(s, i)
      return
    }
    for (const [i] of hits) {
      // Land-only, and only real changes: repainting a cell with its own kingdom is not an edit.
      if (isWaterBiome(s.base.biome[i]) || s.stateId[i] === b.state) continue
      s.stateId[i] = b.state
      touch(s, i)
    }
    return
  }
  if (s.tool === 'biome') {
    const erase = s.shrink || b.biome === NO_BIOME
    if (erase) {
      for (const [i] of hits) {
        if (isWaterBiome(s.base.biome[i]) || s.override[i] === NO_BIOME) continue
        s.naturalBiome ??= deriveFeatures({
          ...s.base,
          biomeOverride: undefined,
          biomes: s.base.params.biomes,
          template: s.base.params.template,
          climate: s.base.params.climate,
          region: s.base.params.region,
        }).biome
        s.override[i] = NO_BIOME
        s.biome[i] = s.naturalBiome[i]
        touch(s, i)
      }
      return
    }
    for (const [i] of hits) {
      if (isWaterBiome(s.base.biome[i]) || (s.override[i] === b.biome && s.biome[i] === b.biome)) continue // paint is land-only
      s.biome[i] = b.biome
      s.override[i] = b.biome
      touch(s, i)
    }
    return
  }
  if (s.tool === 'smooth') {
    // Read every neighbor average before writing, so the result doesn't depend on cell order.
    const next = hits.map(([i, w]) => {
      let sum = 0
      for (let k = mesh.nOff[i]; k < mesh.nOff[i + 1]; k++) sum += e[mesh.nIdx[k]]
      const avg = sum / (mesh.nOff[i + 1] - mesh.nOff[i])
      return e[i] + (avg - e[i]) * b.strength * w
    })
    hits.forEach(([i], k) => {
      e[i] = clamp01(next[k])
      touch(s, i)
    })
    return
  }
  const sign = s.tool === 'raise' ? 1 : -1
  for (const [i, w] of hits) {
    e[i] = clamp01(e[i] + sign * b.strength * RAISE_PER_DAB * w)
    touch(s, i)
  }
}

/** The cells touched since the last call, for the renderer to redraw. */
export function drainFresh(s: BrushSession): number[] {
  const cells = [...s.fresh]
  s.fresh.clear()
  return cells
}

/**
 * A cheap stand-in for commitSession while dragging. Terrain tools only flip the touched cells that crossed sea
 * level, so relief and coast follow the brush; rivers, lakes and biomes wait for the real commit on release.
 */
export function previewSession(s: BrushSession): World | null {
  if (s.tool === 'biome' || s.tool === 'kingdom' || s.touched.size === 0) return commitSession(s)
  const { base } = s
  const mesh = getMesh(base)
  const biome = Uint8Array.from(base.biome)
  for (const i of s.touched) {
    const below = s.elevation[i] < base.seaLevel
    if (below === base.elevation[i] < base.seaLevel) continue // a lake above sea level stays a lake
    if (below) biome[i] = base.params.template === 'inland' || base.params.region?.oceanEdges.length === 0 ? Biome.Lake : Biome.Ocean
    else if (isWaterBiome(base.biome[i])) {
      // New land looks like its first land neighbor; the real biome comes with the commit.
      biome[i] = Biome.Grassland
      for (let k = mesh.nOff[i]; k < mesh.nOff[i + 1]; k++) {
        const n = base.biome[mesh.nIdx[k]]
        if (!isWaterBiome(n)) {
          biome[i] = n
          break
        }
      }
    }
  }
  const stateId = Uint16Array.from(base.stateId)
  settleStates(stateId, biome, { biome: base.biome, mesh })
  return { ...base, elevation: Float32Array.from(s.elevation), biome, stateId }
}

/** Builds the edited World (same points array, so the mesh cache still hits), or null if nothing changed. */
export function commitSession(s: BrushSession): World | null {
  if (s.touched.size === 0) return null
  const { base } = s
  if (s.tool === 'biome') return { ...base, biome: s.biome, biomeOverride: s.override }
  if (s.tool === 'kingdom') {
    // The kingdoms that gained or lost cells are now hand-edited.
    const affected = new Set<number>()
    for (const i of s.touched) affected.add(base.stateId[i]).add(s.stateId[i])
    const states = base.states.map((st) => (affected.has(st.id) && st.auto ? withoutAuto(st) : st))
    return { ...base, stateId: s.stateId, states }
  }
  const elevation = s.elevation.map((v) => round(v, ELEVATION_DECIMALS))
  const features = deriveFeatures({
    ...base,
    elevation,
    biomes: base.params.biomes,
    template: base.params.template,
    climate: base.params.climate,
    region: base.params.region,
  })
  const inside = shapeCells(base)
  const merged = mergeDerivedRivers(base.rivers, features.biome, features.rivers)
  // Rio desenhado à mão nunca é descartado, mesmo fora do contorno.
  const rivers = inside ? merged.filter((r) => !r.auto || r.cells.some((c) => inside[c] === 2)) : merged
  const stateId = Uint16Array.from(base.stateId)
  settleStates(stateId, features.biome, { biome: base.biome, mesh: getMesh(base) })
  return { ...base, elevation, biome: features.biome, rivers, stateId }
}

