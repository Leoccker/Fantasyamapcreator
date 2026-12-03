// Pure search, filtering, sorting, and pagination over map places (markers and labels).
import { markerCategory, type IconGroupId, type MarkerKind } from './icons'
import { stateAt } from './items'
import { POINT_DECIMALS, round, type LabelStyle, type State, type World } from './world'

export type PlaceType = 'marker' | 'label'
export type PlaceSort = 'id' | 'name' | 'distance'

export interface PlaceQuery {
  /** Substring search (case- and accent-insensitive) across marker name/notes or label text. */
  text?: string
  /** Item types to include (default: both). Marker-only filters (`kinds`, `categories`, `hasNotes`) automatically exclude labels. */
  types?: PlaceType[]
  kinds?: MarkerKind[]
  categories?: IconGroupId[]
  ids?: number[]
  /**
   * Owning kingdom id (`0` = unclaimed land / water).
   * For markers that are a kingdom's capital (`state.capital === marker.id`), that kingdom takes precedence;
   * otherwise ownership falls back to `stateAt(w, x, y)`. For labels, ownership always uses `stateAt(w, x, y)`.
   */
  kingdomId?: number
  bounds?: { minX: number; maxX: number; minY: number; maxY: number }
  near?: { x: number; y: number; radius: number }
  /** For markers: `marker.notes.trim().length > 0`. Excludes labels when defined. */
  hasNotes?: boolean
  auto?: boolean
  /** Default: `'distance'` when `near` is present, otherwise `'id'`. `'distance'` without `near` throws. */
  sort?: PlaceSort
  /** Default: 50, max: 200. */
  limit?: number
  /** Default: 0. */
  offset?: number
}

export interface MarkerPlaceHit {
  type: 'marker'
  id: number
  kind: MarkerKind
  category: IconGroupId
  name: string
  notes: string
  x: number
  y: number
  auto: boolean
  icon: { id: number; name: string } | null
  kingdom: { id: number; name: string } | null
  capitalOf: number | null
  distance?: number
}

export interface LabelPlaceHit {
  type: 'label'
  id: number
  text: string
  style: LabelStyle
  size: number
  rotation: number
  curve: number
  x: number
  y: number
  auto: boolean
  kingdom: { id: number; name: string } | null
  distance?: number
}

export type PlaceHit = MarkerPlaceHit | LabelPlaceHit

export interface PlaceQueryResult {
  total: number
  offset: number
  limit: number
  items: PlaceHit[]
}

const DEFAULT_LIMIT = 50
const MAX_LIMIT = 200

/** Normalizes text for accent- and case-insensitive substring matching. */
export function foldText(s: string): string {
  return s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
}

export function queryPlaces(w: World, q: PlaceQuery = {}): PlaceQueryResult {
  const sort: PlaceSort = q.sort ?? (q.near ? 'distance' : 'id')
  if (sort === 'distance' && !q.near) {
    throw new Error('Ordenação por "distance" exige o parâmetro "near" ({ x, y, radius }).')
  }

  const limit = Math.max(1, Math.min(MAX_LIMIT, Math.trunc(q.limit ?? DEFAULT_LIMIT)))
  const offset = Math.max(0, Math.trunc(q.offset ?? 0))

  const wantMarkers = q.types ? q.types.includes('marker') : true
  const hasMarkerOnlyFilter = q.kinds !== undefined || q.categories !== undefined || q.hasNotes !== undefined
  const wantLabels = (q.types ? q.types.includes('label') : true) && !hasMarkerOnlyFilter

  const needle = q.text !== undefined ? foldText(q.text.trim()) : ''
  const kindSet = q.kinds !== undefined ? new Set<MarkerKind>(q.kinds) : null
  const categorySet = q.categories !== undefined ? new Set<IconGroupId>(q.categories) : null
  const idSet = q.ids !== undefined ? new Set<number>(q.ids) : null
  const bounds = q.bounds
  const near = q.near

  // Index capital ownership and custom icons once per query.
  const capitalOwner = new Map<number, State>()
  for (const st of w.states) {
    if (st.capital !== null) capitalOwner.set(st.capital, st)
  }
  const iconById = new Map(w.icons.map((ic) => [ic.id, ic]))

  interface Entry {
    hit: PlaceHit
    sortName: string
    rawDist: number
  }

  const matches: Entry[] = []

  if (wantMarkers) {
    for (const m of w.markers) {
      if (idSet && !idSet.has(m.id)) continue
      if (kindSet && !kindSet.has(m.kind)) continue
      const category = markerCategory(m.kind)
      if (categorySet && !categorySet.has(category)) continue
      if (q.hasNotes !== undefined && (m.notes.trim().length > 0) !== q.hasNotes) continue
      if (q.auto !== undefined && Boolean(m.auto) !== q.auto) continue
      if (bounds && (m.x < bounds.minX || m.x > bounds.maxX || m.y < bounds.minY || m.y > bounds.maxY)) continue

      let rawDist = 0
      if (near) {
        rawDist = Math.hypot(m.x - near.x, m.y - near.y)
        if (rawDist > near.radius) continue
      }

      if (needle && !foldText(m.name).includes(needle) && !foldText(m.notes).includes(needle)) continue

      // Capital ownership takes precedence over cell ownership; otherwise fall back to stateAt(w, m.x, m.y).
      const capState = capitalOwner.get(m.id)
      const ownerState = capState ?? stateAt(w, m.x, m.y)
      const ownerId = ownerState?.id ?? 0
      if (q.kingdomId !== undefined && ownerId !== q.kingdomId) continue

      const customIcon = m.icon !== undefined ? iconById.get(m.icon) : undefined
      const hit: MarkerPlaceHit = {
        type: 'marker',
        id: m.id,
        kind: m.kind,
        category,
        name: m.name,
        notes: m.notes,
        x: m.x,
        y: m.y,
        auto: Boolean(m.auto),
        icon: customIcon ? { id: customIcon.id, name: customIcon.name } : null,
        kingdom: ownerState ? { id: ownerState.id, name: ownerState.name } : null,
        capitalOf: capState ? capState.id : null,
        ...(near ? { distance: round(rawDist, POINT_DECIMALS) } : {}),
      }
      matches.push({ hit, sortName: foldText(m.name), rawDist })
    }
  }

  if (wantLabels) {
    for (const l of w.labels) {
      if (idSet && !idSet.has(l.id)) continue
      if (q.auto !== undefined && Boolean(l.auto) !== q.auto) continue
      if (bounds && (l.x < bounds.minX || l.x > bounds.maxX || l.y < bounds.minY || l.y > bounds.maxY)) continue

      let rawDist = 0
      if (near) {
        rawDist = Math.hypot(l.x - near.x, l.y - near.y)
        if (rawDist > near.radius) continue
      }

      if (needle && !foldText(l.text).includes(needle)) continue

      // Labels always derive kingdom ownership from their map coordinates.
      const ownerState = stateAt(w, l.x, l.y)
      const ownerId = ownerState?.id ?? 0
      if (q.kingdomId !== undefined && ownerId !== q.kingdomId) continue

      const hit: LabelPlaceHit = {
        type: 'label',
        id: l.id,
        text: l.text,
        style: l.style ?? 'normal',
        size: l.size,
        rotation: l.rotation,
        curve: l.curve ?? 0,
        x: l.x,
        y: l.y,
        auto: Boolean(l.auto),
        kingdom: ownerState ? { id: ownerState.id, name: ownerState.name } : null,
        ...(near ? { distance: round(rawDist, POINT_DECIMALS) } : {}),
      }
      matches.push({ hit, sortName: foldText(l.text), rawDist })
    }
  }

  if (sort === 'distance') {
    matches.sort((a, b) => a.rawDist - b.rawDist || a.hit.id - b.hit.id)
  } else if (sort === 'name') {
    matches.sort((a, b) => a.sortName.localeCompare(b.sortName, 'pt-BR') || a.hit.id - b.hit.id)
  } else {
    matches.sort((a, b) => a.hit.id - b.hit.id)
  }

  const total = matches.length
  const items = matches.slice(offset, offset + limit).map((e) => e.hit)
  return { total, offset, limit, items }
}
