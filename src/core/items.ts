// Places on the map (kingdoms, markers, labels): pure edits that return a new World, plus hit-testing.
import { isWaterBiome, NO_BIOME } from './biomes'
import { clamp } from './math'
import { KINGDOM_COLORS, stateCenter } from './kingdoms'
import { iconDef, isIconSrc, ICON_LIMITS, type CustomIcon } from './icons'
import { getMesh } from './mesh'
import { makeNamer, makePlaceNamer, NAME_CULTURES, type NameCulture, type NameKind } from './names'
import { normalizeFlatPoints } from './polyline'
import { computeManualRiverFlow, nextRiverId, normalizeRiverWaypoints, riverMidpoint, riverPolyline, type RiverWidth } from './rivers'
import { rngFor } from './rng'
import { pointToPolylineDistSq, routeMidpoint } from './routes'
import {
  LABEL_STYLES,
  POINT_DECIMALS,
  round,
  ROUTE_KINDS,
  TEXT_LIMITS,
  type Label,
  type LabelStyle,
  type Marker,
  type MarkerKind,
  type River,
  type Route,
  type RouteKind,
  type State,
  type World,
} from './world'

export const SEL_TYPES = ['state', 'marker', 'label', 'route', 'river'] as const
export type Sel = { type: (typeof SEL_TYPES)[number]; id: number }

/** Marker icon size in map units. */
export const MARKER_SIZE = 12
export const DEFAULT_LABEL_SIZE = 22

export const sameSel = (a: Sel | null | undefined, b: Sel) => a?.type === b.type && a.id === b.id
export const selKey = (s: Sel) => `${s.type}-${s.id}`

/** The item a selection points at, or undefined if it no longer exists (e.g. after undo). */
export function findItem(w: World, sel: Sel): State | Marker | Label | Route | River | undefined {
  const list: (State | Marker | Label | Route | River)[] =
    sel.type === 'marker'
      ? w.markers
      : sel.type === 'label'
        ? w.labels
        : sel.type === 'route'
          ? w.routes
          : sel.type === 'river'
            ? w.rivers
            : w.states
  return list.find((it) => it.id === sel.id)
}

export const itemExists = (w: World, sel: Sel | null): sel is Sel => sel !== null && findItem(w, sel) !== undefined

/** Where to look for an item: a marker/label's position, a route/river's midpoint, or a kingdom's capital/middle. */
export function itemCenter(w: World, sel: Sel): { x: number; y: number } | null {
  if (sel.type === 'state') {
    const c = stateCenter(w, sel.id)
    return c && { x: c[0], y: c[1] }
  }
  if (sel.type === 'route') {
    const r = w.routes.find((x) => x.id === sel.id)
    return r ? routeMidpoint(r.points) : null
  }
  if (sel.type === 'river') {
    const r = w.rivers.find((x) => x.id === sel.id)
    return r ? riverMidpoint(w, r) : null
  }
  const it = findItem(w, sel) as Marker | Label | undefined
  return it ? { x: it.x, y: it.y } : null
}

/** Copy without the `auto` flag: a hand-edited item is no longer "generated". */
export function withoutAuto<T extends { auto?: true }>(x: T): T {
  const copy = { ...x }
  delete copy.auto
  return copy
}

const wrapDegrees = (d: number) => ((((d + 180) % 360) + 360) % 360) - 180
const takenNames = (w: World) => [...w.states.map((s) => s.name), ...w.markers.map((m) => m.name), ...w.labels.map((l) => l.text)]
/** A fresh name for new item `id`, seeded by the map and the id, unique on this map. */
const nameFor = (w: World, id: string | number, kind: NameKind, culture?: NameCulture) =>
  makeNamer(rngFor(w.seed, `name:${id}`), takenNames(w), culture)(kind)
const onMap = (w: World, x: number, y: number) => ({
  x: round(clamp(x, 0, w.width), POINT_DECIMALS),
  y: round(clamp(y, 0, w.height), POINT_DECIMALS),
})

/** Extra letter-spacing fraction of font size for each label style (shared by renderer and hit-test). */
export function labelTracking(style?: LabelStyle): number {
  if (style === 'kingdom') return 0.22
  if (style === 'region') return 0.14
  if (style === 'sea') return 0.08
  return 0
}

/** Total arc sweep angle in radians for a label curve in [-100, 100]. */
export function labelArcAngle(curve?: number): number {
  return ((curve ?? 0) / 100) * ((2 * Math.PI) / 3)
}

/** Kingdom owning map point (x, y), or undefined if unclaimed / water. */
export function stateAt(w: World, x: number, y: number): State | undefined {
  const sid = w.stateId[getMesh(w).delaunay.find(x, y)]
  return sid ? w.states.find((s) => s.id === sid) : undefined
}

/** A new marker of `kind`, or drawn with uploaded icon `iconId` (ignored if that icon is gone). */
export function addMarker(w: World, kind: MarkerKind, x: number, y: number, iconId?: number): [World, Sel] {
  const id = w.nextId
  const custom = w.icons.find((i) => i.id === iconId)
  const culture = stateAt(w, x, y)?.culture
  const name = custom ? custom.name : iconDef(kind).named ? nameFor(w, id, 'city', culture) : iconDef(kind).name
  const m: Marker = { id, kind, ...onMap(w, x, y), name, notes: '', ...(custom && { icon: custom.id }) }
  return [{ ...w, markers: [...w.markers, m], nextId: id + 1 }, { type: 'marker', id }]
}

/** What a marker is, for lists and search: its uploaded icon's name, or its kind's. */
export const markerKindName = (w: World, m: Marker) => (m.icon && w.icons.find((i) => i.id === m.icon)?.name) || iconDef(m.kind).name

/** Adds an uploaded icon. Null when the map is full or the image breaks the file rules (it could not be saved). */
export function addIcon(w: World, name: string, src: string): [World, number] | null {
  if (w.icons.length >= ICON_LIMITS.count || !isIconSrc(src)) return null
  // Its own id series: reusing a deleted icon's id is harmless, since undo restores whole Worlds.
  const id = Math.max(0, ...w.icons.map((i) => i.id)) + 1
  const icon: CustomIcon = { id, name: name.trim().slice(0, TEXT_LIMITS.name) || 'Ícone', src }
  return [{ ...w, icons: [...w.icons, icon] }, id]
}

/** Removes an uploaded icon; its markers go back to their kind's icon. One undo step. */
export function removeIcon(w: World, id: number): World {
  if (!w.icons.some((i) => i.id === id)) return w
  const markers = w.markers.map((m) => (m.icon === id ? withoutIcon(m) : m))
  return { ...w, icons: w.icons.filter((i) => i.id !== id), markers }
}

function withoutIcon(m: Marker): Marker {
  const copy = { ...m }
  delete copy.icon
  return copy
}

export function addLabel(w: World, x: number, y: number): [World, Sel] {
  const id = w.nextId
  const onWater = isWaterBiome(w.biome[getMesh(w).delaunay.find(x, y)])
  const l: Label = {
    id,
    text: onWater ? nameFor(w, id, 'sea') : 'Novo rótulo',
    ...onMap(w, x, y),
    size: DEFAULT_LABEL_SIZE,
    rotation: 0,
    ...(onWater ? { style: 'sea' as const } : {}),
  }
  return [{ ...w, labels: [...w.labels, l], nextId: id + 1 }, { type: 'label', id }]
}

/** Adiciona uma estrada, trilha ou rota marítima manual. Retorna null se houver menos de 2 pontos válidos ou atingir o limite. */
export function addRoute(w: World, kind: RouteKind, rawPoints: readonly number[], name?: string): [World, Sel] | null {
  if (!ROUTE_KINDS.includes(kind) || w.routes.length >= TEXT_LIMITS.routes) return null
  const pts = normalizeFlatPoints(rawPoints, w.width, w.height, TEXT_LIMITS.routePoints)
  if (!pts) return null
  const id = w.nextId
  const cleanName = name?.trim().slice(0, TEXT_LIMITS.name)
  const route: Route = { id, kind, points: pts, ...(cleanName ? { name: cleanName } : {}) }
  return [{ ...w, routes: [...w.routes, route], nextId: id + 1 }, { type: 'route', id }]
}

/** Adiciona um rio desenhado à mão (sem `auto`, sobrevive a edições de relevo). Retorna null se inválido ou no limite. */
export function addRiver(
  w: World,
  rawCells: readonly number[],
  opts?: { name?: string; width?: RiverWidth; waypoints?: readonly number[] },
): [World, Sel] | null {
  const n = w.points.length / 2
  if (w.rivers.length >= TEXT_LIMITS.rivers || rawCells.length < 2 || rawCells.length > TEXT_LIMITS.riverCells) return null
  const cells: number[] = []
  for (const c of rawCells) {
    if (!Number.isInteger(c) || c < 0 || c >= n) return null
    if (cells.length && cells[cells.length - 1] === c) continue
    cells.push(c)
  }
  if (cells.length < 2) return null
  const id = nextRiverId(w)
  const flow = computeManualRiverFlow(w, cells, opts?.width ?? 'medium')
  const cleanName = opts?.name?.trim().slice(0, TEXT_LIMITS.name)
  const waypoints = normalizeRiverWaypoints(w, opts?.waypoints)
  const river: River = {
    id,
    cells,
    flow,
    ...(cleanName ? { name: cleanName } : {}),
    ...(waypoints ? { waypoints } : {}),
  }
  return [{ ...w, rivers: [...w.rivers, river] }, { type: 'river', id }]
}

/** A new, empty kingdom to paint with the kingdom brush. */
export function addState(w: World): [World, Sel] {
  const id = Math.max(0, ...w.states.map((s) => s.id)) + 1
  const used = new Set(w.states.map((s) => s.color))
  const color = KINGDOM_COLORS.find((c) => !used.has(c)) ?? KINGDOM_COLORS[id % KINGDOM_COLORS.length]
  const usedCultures = new Set(w.states.map((s) => s.culture).filter(Boolean))
  const culture = NAME_CULTURES.find((c) => !usedCultures.has(c)) ?? NAME_CULTURES[(id - 1) % NAME_CULTURES.length]
  const s: State = { id, name: nameFor(w, `state:${id}`, 'state', culture), color, capital: null, culture }
  return [{ ...w, states: [...w.states, s] }, { type: 'state', id }]
}

/**
 * Generates fresh names in the kingdom's culture for the kingdom itself, any label matching its old name,
 * and named settlement markers inside its territory (or linked as its capital). One undo step.
 */
export function rerollStateNames(w: World, stateId: number, salt = 0): World {
  const st = w.states.find((s) => s.id === stateId)
  if (!st) return w
  const culture = st.culture ?? 'classic'
  const mesh = getMesh(w)
  const ownedMarkerIds = new Set<number>()
  for (const m of w.markers) {
    // Reroll all named settlements (including manual) and all auto-generated thematic places inside the kingdom.
    if (!iconDef(m.kind).named && !m.auto) continue
    if (m.id === st.capital || w.stateId[mesh.delaunay.find(m.x, m.y)] === stateId) ownedMarkerIds.add(m.id)
  }
  const taken = [
    ...w.states.filter((s) => s.id !== stateId).map((s) => s.name),
    ...w.markers.filter((m) => !ownedMarkerIds.has(m.id)).map((m) => m.name),
    ...w.labels.filter((l) => l.text !== st.name).map((l) => l.text),
  ]
  const rng = rngFor(w.seed, `reroll:${stateId}:${culture}:${salt}`)
  const namer = makeNamer(rng, taken, culture)
  const newName = namer('state')
  const placeNamer = makePlaceNamer(rngFor(w.seed, `reroll:${stateId}:${culture}:${salt}:places`), [...taken, newName], culture)
  const states = w.states.map((s) => (s.id === stateId ? withoutAuto({ ...s, name: newName }) : s))
  const labels = w.labels.map((l) => (l.text === st.name ? withoutAuto({ ...l, text: newName }) : l))
  const markers = w.markers.map((m) => (ownedMarkerIds.has(m.id) ? withoutAuto({ ...m, name: placeNamer(m.kind, culture) }) : m))
  return { ...w, states, labels, markers }
}

/** For markers, `icon: 0` means "back to the kind's own icon". */
export type Patch = Partial<
  Pick<Marker, 'name' | 'notes' | 'kind' | 'x' | 'y'> & { icon: number; routeKind: RouteKind } & Pick<Label, 'text' | 'size' | 'rotation' | 'style' | 'curve'> &
    Pick<State, 'color' | 'capital' | 'culture'>
>

/** Clamps/rounds positions, sizes and angles and caps text lengths. */
function normalize(w: World, p: Patch): Patch {
  const n: Patch = { ...p }
  if (p.x !== undefined) n.x = onMap(w, p.x, 0).x
  if (p.y !== undefined) n.y = onMap(w, 0, p.y).y
  if (p.size !== undefined) n.size = Math.round(clamp(p.size, ...TEXT_LIMITS.labelSize))
  if (p.rotation !== undefined) n.rotation = Math.round(wrapDegrees(p.rotation))
  if (p.curve !== undefined) n.curve = Math.round(clamp(p.curve, ...TEXT_LIMITS.labelCurve))
  if (p.style !== undefined && !LABEL_STYLES.includes(p.style)) delete n.style
  if (p.name !== undefined) n.name = p.name.slice(0, TEXT_LIMITS.name)
  if (p.notes !== undefined) n.notes = p.notes.slice(0, TEXT_LIMITS.notes)
  if (p.text !== undefined) n.text = p.text.slice(0, TEXT_LIMITS.label)
  if (p.color !== undefined) n.color = p.color.toLowerCase() // parseWorld only accepts lowercase
  if (p.culture !== undefined && !NAME_CULTURES.includes(p.culture)) delete n.culture
  if (p.routeKind !== undefined && !ROUTE_KINDS.includes(p.routeKind)) delete n.routeKind
  return n
}

/** Applies `fields` of the patch to item `id`; the same array back when nothing changes. */
function update<T extends { id: number; auto?: true }>(items: T[], id: number, p: Patch, fields: (keyof Patch & keyof T)[]): T[] {
  const old = items.find((it) => it.id === id)
  const changed = old && fields.filter((f) => p[f] !== undefined && p[f] !== old[f])
  if (!old || !changed?.length) return items
  const next = withoutAuto({ ...old, ...Object.fromEntries(changed.map((f) => [f, p[f]])) })
  return items.map((it) => (it === old ? next : it))
}

function cleanLabel(l: Label): Label {
  const copy = { ...l }
  if (copy.style === 'normal') delete copy.style
  if (copy.curve === 0) delete copy.curve
  return copy
}

/**
 * Applies a patch to one item (normalized, `auto` removed). Returns the same World when nothing changes,
 * so a blur without an edit adds no history step.
 */
export function patchItem(w: World, sel: Sel, patch: Patch): World {
  const p = normalize(w, patch)
  if (sel.type === 'marker') {
    const old = w.markers.find((m) => m.id === sel.id)
    if (p.icon !== undefined && p.icon !== 0 && !w.icons.some((i) => i.id === p.icon)) delete p.icon
    if (p.icon === 0 && old?.icon === undefined) delete p.icon // already on its kind's icon: no edit
    const markers = update(w.markers, sel.id, p, ['name', 'notes', 'kind', 'x', 'y', 'icon'])
    if (markers === w.markers) return w
    // icon 0 is stored as no icon at all, so save -> load stays exact.
    return { ...w, markers: markers.map((m) => (m.icon === 0 ? withoutIcon(m) : m)) }
  }
  if (sel.type === 'label') {
    const old = w.labels.find((l) => l.id === sel.id)
    if (p.style === 'normal' && old?.style === undefined) delete p.style
    if (p.curve === 0 && old?.curve === undefined) delete p.curve
    const labels = update(w.labels, sel.id, p, ['text', 'size', 'rotation', 'style', 'curve', 'x', 'y'])
    return labels === w.labels ? w : { ...w, labels: labels.map((l) => (l.id === sel.id ? cleanLabel(l) : l)) }
  }
  if (sel.type === 'route') {
    const old = w.routes.find((r) => r.id === sel.id)
    if (!old) return w
    const nextKind = p.routeKind ?? old.kind
    const rawName = p.name !== undefined ? p.name.trim() : undefined
    const nextName = rawName === undefined ? old.name : rawName || undefined
    if (nextKind === old.kind && nextName === old.name) return w
    const updated: Route = withoutAuto({ ...old, kind: nextKind })
    if (nextName === undefined) delete updated.name
    else updated.name = nextName
    return { ...w, routes: w.routes.map((r) => (r === old ? updated : r)) }
  }
  if (sel.type === 'river') {
    const old = w.rivers.find((r) => r.id === sel.id)
    if (!old) return w
    const rawName = p.name !== undefined ? p.name.trim() : undefined
    const nextName = rawName === undefined ? old.name : rawName || undefined
    if (nextName === old.name) return w
    const updated: River = withoutAuto({ ...old })
    if (nextName === undefined) delete updated.name
    else updated.name = nextName
    return { ...w, rivers: w.rivers.map((r) => (r === old ? updated : r)) }
  }
  if (p.capital !== undefined && p.capital !== null && !w.markers.some((m) => m.id === p.capital)) delete p.capital
  const states = update(w.states, sel.id, p, ['name', 'color', 'capital', 'culture'])
  return states === w.states ? w : { ...w, states }
}

export const moveItem = (w: World, sel: Sel, x: number, y: number) => patchItem(w, sel, { x, y })

/** Removes a marker, label, route, river, or kingdom (clearing the deleted kingdom's cells to unclaimed land). */
export function removeItem(w: World, sel: Sel): World {
  if (!findItem(w, sel)) return w
  if (sel.type === 'state') {
    const stateId = Uint16Array.from(w.stateId)
    for (let i = 0; i < stateId.length; i++) if (stateId[i] === sel.id) stateId[i] = 0
    return { ...w, states: w.states.filter((s) => s.id !== sel.id), stateId }
  }
  if (sel.type === 'label') return { ...w, labels: w.labels.filter((l) => l.id !== sel.id) }
  if (sel.type === 'route') return { ...w, routes: w.routes.filter((r) => r.id !== sel.id) }
  if (sel.type === 'river') return { ...w, rivers: w.rivers.filter((r) => r.id !== sel.id) }
  const states = w.states.map((s) => (s.capital === sel.id ? { ...s, capital: null } : s))
  const next: World = { ...w, markers: w.markers.filter((m) => m.id !== sel.id), states }
  if (w.cities?.some((c) => c.markerId === sel.id)) {
    const cities = w.cities.filter((c) => c.markerId !== sel.id)
    if (cities.length) next.cities = cities
    else delete next.cities
  }
  return next
}

/**
 * What is under (x, y): markers first (top-most), then labels (rotated box or curved arc; width estimated from
 * the text, no canvas needed), then routes, rivers, and finally the kingdom of the cell. `slop` widens the hit area, in map units.
 */
export function hitTest(
  w: World,
  x: number,
  y: number,
  slop: number,
  shown: { markers: boolean; labels: boolean; roads?: boolean; seaRoutes?: boolean; rivers?: boolean } = {
    markers: true,
    labels: true,
    roads: true,
    seaRoutes: true,
    rivers: true,
  },
): Sel | null {
  for (let k = shown.markers ? w.markers.length - 1 : -1; k >= 0; k--) {
    const m = w.markers[k]
    if (Math.hypot(m.x - x, m.y - y) <= MARKER_SIZE * 0.7 + slop) return { type: 'marker', id: m.id }
  }
  for (let k = shown.labels ? w.labels.length - 1 : -1; k >= 0; k--) {
    const l = w.labels[k]
    const a = (-l.rotation * Math.PI) / 180
    const dx = x - l.x
    const dy = y - l.y
    const lx = dx * Math.cos(a) - dy * Math.sin(a)
    const ly = dx * Math.sin(a) + dy * Math.cos(a)
    const chars = Math.max(1, [...l.text].length)
    const width = chars * l.size * 0.52 + Math.max(0, chars - 1) * l.size * labelTracking(l.style)
    const theta = labelArcAngle(l.curve)
    if (Math.abs(theta) < 1e-3 || width < 1) {
      if (Math.abs(lx) <= width / 2 + slop && Math.abs(ly) <= l.size / 2 + slop) return { type: 'label', id: l.id }
    } else {
      const r = width / theta // signed radius; circle center is at (0, r)
      const sign = Math.sign(r)
      const absR = Math.abs(r)
      const distFromCenter = Math.hypot(lx, ly - r)
      if (Math.abs(distFromCenter - absR) <= l.size / 2 + slop) {
        const ang = Math.atan2(lx * sign, (r - ly) * sign)
        if (Math.abs(ang * absR) <= width / 2 + slop) return { type: 'label', id: l.id }
      }
    }
  }
  const routeSlopSq = (4 + slop) ** 2
  for (let k = w.routes.length - 1; k >= 0; k--) {
    const r = w.routes[k]
    const visible = r.kind === 'sea' ? shown.seaRoutes !== false : shown.roads !== false
    if (!visible) continue
    if (pointToPolylineDistSq(r.points, x, y) <= routeSlopSq) return { type: 'route', id: r.id }
  }
  if (shown.rivers !== false) {
    const mesh = getMesh(w)
    const riverSlopSq = (4.5 + slop) ** 2
    for (let k = w.rivers.length - 1; k >= 0; k--) {
      const r = w.rivers[k]
      if (pointToPolylineDistSq(riverPolyline(w, r, mesh), x, y) <= riverSlopSq) return { type: 'river', id: r.id }
    }
  }
  const s = w.stateId[getMesh(w).delaunay.find(x, y)]
  return s && w.states.some((st) => st.id === s) ? { type: 'state', id: s } : null
}

/** True when the map holds hand-made content that regenerating would lose. */
export function hasHandEdits(w: World): boolean {
  return (
    w.biomeOverride.some((b) => b !== NO_BIOME) ||
    w.states.some((s) => !s.auto) ||
    w.markers.some((m) => !m.auto) ||
    w.labels.some((l) => !l.auto) ||
    w.routes.some((r) => !r.auto) ||
    w.rivers.some((r) => !r.auto) ||
    Boolean(w.cities?.length)
  )
}
