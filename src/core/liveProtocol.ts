// Shared types and pure helpers for live synchronization between the MCP server and the browser editor.
// Runs in both Node and browser with zero platform-specific imports.
import type { Sel } from './items'
import type { CropRect } from './kingdoms'
import type { GenParams, SubmapRegion, World } from './world'

const WORLD_KEY_MAP = {
  version: 1,
  seed: 1,
  width: 1,
  height: 1,
  params: 1,
  seaLevel: 1,
  points: 1,
  elevation: 1,
  biome: 1,
  biomeOverride: 1,
  rivers: 1,
  stateId: 1,
  states: 1,
  markers: 1,
  labels: 1,
  routes: 1,
  nextId: 1,
  icons: 1,
  cities: 1,
  settings: 1,
} as const satisfies Record<keyof World, 1>

export const WORLD_KEYS: readonly (keyof World)[] = Object.keys(WORLD_KEY_MAP) as (keyof World)[]

export const WORLD_KEY_SET: ReadonlySet<string> = new Set(WORLD_KEYS)

/** Returns top-level World keys whose reference identity changed between immutable snapshots. */
export function changedWorldKeys(prev: World, next: World): (keyof World)[] {
  const changed: (keyof World)[] = []
  for (const k of WORLD_KEYS) {
    if (prev[k] !== next[k]) changed.push(k)
  }
  return changed
}

export interface WorldDelta {
  set: Record<string, unknown>
}

export type LiveHighlight =
  | { kind: 'point'; x: number; y: number; label?: string }
  | { kind: 'stroke'; points: { x: number; y: number }[]; radius: number; label?: string }
  | { kind: 'area'; x: number; y: number; radius: number; label?: string }

/** Um mapa da árvore de submapas do servidor. */
export interface LiveMapInfo {
  id: string
  parentId: string | null
  crop?: CropRect
  /** Revisão global da última mudança de conteúdo deste mapa. */
  rev: number
}

/** SSE `event: tree`. */
export interface LiveTreeEvent {
  sessionId: string
  /** Global revision when emitted. */
  rev: number
  agentMapId: string | null
  /** Parents first; [] = empty server. */
  maps: LiveMapInfo[]
  source: 'mcp' | 'browser'
  clientId?: string
  /** 'sync' on connect. */
  reason: string
}

export interface LiveWorldEvent {
  rev: number
  baseRev?: number | null
  sessionId?: string
  source: 'mcp' | 'browser'
  clientId?: string
  reason: string
  replaced: boolean
  worldJson: string | null
  delta?: WorldDelta
  highlights?: LiveHighlight[]
  mapId?: string
}

export interface LivePushRequest {
  worldJson?: string
  delta?: WorldDelta
  sessionId?: string
  baseRev?: number
  clientId?: string
  reason?: string
  mapId?: string
  /** Where to insert a map the server does not know yet; parentId null = new root. */
  node?: { parentId: string | null; crop?: CropRect }
}

export interface LivePushResponse {
  ok: boolean
  rev: number
  conflict: boolean
  needFull?: boolean
  sessionId?: string
  error?: string
}

export interface LiveHealthResponse {
  ok: boolean
  rev: number
  hasWorld: boolean
  clients: number
  sessionId?: string
}

export interface LiveViewState {
  selection: Sel | null
  layers: Record<string, boolean>
  mapId?: string
}

export interface LiveViewPush extends LiveViewState {
  sessionId?: string
  clientId: string
  mapRev?: number
}

export interface LiveViewRecord extends LiveViewState {
  clientId: string
  mapRev?: number
  updatedAt: number
}

export interface LiveViewEvent {
  sessionId?: string
  targetClientId?: string
  selection?: Sel | null
  layers?: Record<string, boolean>
  mapId?: string
}

function typedEqual(a: Float32Array | Uint8Array | Uint16Array, b: Float32Array | Uint8Array | Uint16Array): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

function numArrayEqual(a: readonly number[], b: readonly number[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

function shallowEqual(a: object, b: object): boolean {
  if (a === b) return true
  const ra = a as Record<string, unknown>
  const rb = b as Record<string, unknown>
  const keys = Object.keys(ra)
  if (keys.length !== Object.keys(rb).length) return false
  for (const k of keys) {
    if (!Object.hasOwn(rb, k)) return false
    const va = ra[k]
    const vb = rb[k]
    if (va === vb) continue
    if (Array.isArray(va) && Array.isArray(vb)) {
      if (!numArrayEqual(va as number[], vb as number[])) return false
      continue
    }
    return false
  }
  return true
}

function listEqual<T extends object>(a: readonly T[], b: readonly T[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (!shallowEqual(a[i], b[i])) return false
  return true
}

function regionEqual(a: SubmapRegion | undefined, b: SubmapRegion | undefined): boolean {
  if (a === b) return true
  if (!a || !b) return false
  if (
    a.u0 !== b.u0 ||
    a.v0 !== b.v0 ||
    a.u1 !== b.u1 ||
    a.v1 !== b.v1 ||
    a.rootSeed !== b.rootSeed ||
    a.rootAspect !== b.rootAspect ||
    a.cellScale !== b.cellScale
  ) {
    return false
  }
  if (!numArrayEqual(a.borderDist, b.borderDist)) return false
  if (!listEqual(a.oceanEdges, b.oceanEdges)) return false
  if (!listEqual(a.lakeEdges, b.lakeEdges)) return false
  if (JSON.stringify(a.outline) !== JSON.stringify(b.outline)) return false
  return true
}

function paramsEqual(a: GenParams, b: GenParams): boolean {
  if (a === b) return true
  if (
    a.continents !== b.continents ||
    a.waterPct !== b.waterPct ||
    a.cellCount !== b.cellCount ||
    a.kingdoms !== b.kingdoms ||
    a.template !== b.template ||
    a.climate !== b.climate ||
    a.placesDensity !== b.placesDensity
  ) {
    return false
  }
  if (!numArrayEqual(a.biomes, b.biomes)) return false
  return regionEqual(a.region, b.region)
}

/**
 * Reuses identical typed-array, river, state, route, marker, label, icon, settings, and params references from `prev`
 * when deserializing an updated World.
 * This prevents unnecessary Delaunay mesh rebuilds, offscreen canvas redraws, camera resets, and spurious delta keys.
 */
export function reuseUnchangedWorldData(prev: World | null, next: World): World {
  if (!prev) return next
  const sameSize = prev.width === next.width && prev.height === next.height
  const points = sameSize && typedEqual(prev.points, next.points) ? prev.points : next.points
  const elevation = points === prev.points && typedEqual(prev.elevation, next.elevation) ? prev.elevation : next.elevation
  const biome = points === prev.points && typedEqual(prev.biome, next.biome) ? prev.biome : next.biome
  const biomeOverride = points === prev.points && typedEqual(prev.biomeOverride, next.biomeOverride) ? prev.biomeOverride : next.biomeOverride
  const stateId = points === prev.points && typedEqual(prev.stateId, next.stateId) ? prev.stateId : next.stateId
  const rivers = points === prev.points && listEqual(prev.rivers, next.rivers) ? prev.rivers : next.rivers
  const states = listEqual(prev.states, next.states) ? prev.states : next.states
  const routes = listEqual(prev.routes, next.routes) ? prev.routes : next.routes
  const markers = listEqual(prev.markers, next.markers) ? prev.markers : next.markers
  const labels = listEqual(prev.labels, next.labels) ? prev.labels : next.labels
  const icons = listEqual(prev.icons, next.icons) ? prev.icons : next.icons
  const cities =
    prev.cities === next.cities ||
    (prev.cities !== undefined && next.cities !== undefined && JSON.stringify(prev.cities) === JSON.stringify(next.cities))
      ? prev.cities
      : next.cities
  const settings = shallowEqual(prev.settings, next.settings) ? prev.settings : next.settings
  const params = paramsEqual(prev.params, next.params) ? prev.params : next.params
  if (
    points === next.points &&
    elevation === next.elevation &&
    biome === next.biome &&
    biomeOverride === next.biomeOverride &&
    stateId === next.stateId &&
    rivers === next.rivers &&
    states === next.states &&
    routes === next.routes &&
    markers === next.markers &&
    labels === next.labels &&
    icons === next.icons &&
    cities === next.cities &&
    settings === next.settings &&
    params === next.params
  ) {
    return next
  }
  const merged: World = { ...next, points, elevation, biome, biomeOverride, stateId, rivers, states, routes, markers, labels, icons, settings, params }
  if (cities !== undefined) merged.cities = cities
  else delete merged.cities
  return merged
}

/** Focal point of a visual highlight, used for optional camera centering. */
export function highlightCenter(h: LiveHighlight): { x: number; y: number } {
  if (h.kind === 'stroke') {
    if (!h.points.length) return { x: 0, y: 0 }
    let sx = 0
    let sy = 0
    for (const p of h.points) {
      sx += p.x
      sy += p.y
    }
    return { x: sx / h.points.length, y: sy / h.points.length }
  }
  return { x: h.x, y: h.y }
}

const REASON_LABELS: Record<string, string> = {
  generate_world: 'IA gerou um novo mapa.',
  load_world: 'IA carregou um mapa.',
  import_svg_outline: 'IA importou um contorno SVG.',
  brush_stroke: 'IA esculpiu o mapa com pincel.',
  regenerate_kingdoms: 'IA regerou os reinos.',
  regenerate_places: 'IA regerou os lugares do mapa.',
  manage_markers: 'IA atualizou marcadores.',
  manage_labels: 'IA atualizou rótulos.',
  manage_kingdoms: 'IA atualizou reinos.',
  manage_routes: 'IA atualizou estradas e rotas.',
  manage_rivers: 'IA atualizou os rios.',
  manage_icons: 'IA atualizou os ícones personalizados.',
  update_settings: 'IA alterou configurações do mapa.',
  create_submap: 'IA gerou um submapa regional.',
  open_submap: 'IA abriu um submapa.',
  delete_submap: 'IA excluiu um submapa.',
  generate_city: 'IA gerou um mapa de cidade.',
  'edit_city:patch_city': 'IA atualizou os parâmetros da cidade.',
  'edit_city:add_iconic': 'IA adicionou um prédio icônico à cidade.',
  'edit_city:update_iconic': 'IA atualizou um prédio icônico da cidade.',
  'edit_city:remove_iconic': 'IA removeu um prédio icônico da cidade.',
  'edit_city:add_poi': 'IA adicionou um POI urbano à cidade.',
  'edit_city:update_poi': 'IA atualizou um POI urbano da cidade.',
  'edit_city:remove_poi': 'IA removeu um POI urbano da cidade.',
  'edit_city:rename_district': 'IA renomeou um bairro da cidade.',
  'edit_city:delete_city': 'IA removeu um mapa de cidade.',
  undo: 'IA desfez a última alteração.',
  redo: 'IA refez a alteração.',
  browser_edit: 'Mapa sincronizado com outra aba.',
  browser_undo: 'Alteração desfeita no navegador.',
  browser_redo: 'Alteração refeita no navegador.',
  browser_replace: 'Novo mapa sincronizado com outra aba.',
  browser_submap: 'Submapa regional gerado.',
  browser_delete: 'Submapa excluído em outra aba.',
  browser_sync: 'Mapa sincronizado com o navegador.',
  browser_keep: 'Alterações locais mantidas no navegador.',
  resync: 'Mapa ressincronizado com o servidor MCP.',
}

export function describeLiveReason(reason: string, highlight?: LiveHighlight): string {
  const base = REASON_LABELS[reason] ?? 'Mapa atualizado via MCP.'
  return highlight?.label ? `${base.replace(/\.$/, '')}: ${highlight.label}.` : base
}
