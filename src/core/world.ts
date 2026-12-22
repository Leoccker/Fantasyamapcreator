// The persisted map. Only data that can't be recomputed (or that the user edits) lives here;
// the Delaunay/Voronoi mesh is rebuilt from `points` at runtime (see mesh.ts).
// biome and rivers are derivable, but are saved so the JSON is usable as game data on its own.
import { BIOME_COUNT, biomeSet, CLASSIC_BIOMES, isPaintable, isWaterBiome, NO_BIOME, type LandBiome } from './biomes'
import { CITY_LIMITS, CityParseError, parseCityRecord, type CityRecord } from './city'
import { deriveFeatures } from './features'
import { ICON_LIMITS, isIconSrc, MARKER_KINDS, type CustomIcon, type MarkerKind } from './icons'
import { NAME_CULTURES, type NameCulture } from './names'
import { CORNERS, DEFAULT_SETTINGS, GRID_TYPES, SETTINGS_LIMITS, THEMES, type MapSettings } from './settings'

export const WORLD_VERSION = 11

export const WORLD_TEMPLATES = ['continents', 'archipelago', 'pangea', 'inland', 'coast'] as const
export type WorldTemplate = (typeof WORLD_TEMPLATES)[number]
export const WORLD_TEMPLATE_NAMES: Record<WorldTemplate, string> = {
  continents: 'Continentes',
  archipelago: 'Arquipélago',
  pangea: 'Pangeia',
  inland: 'Interior (sem mar)',
  coast: 'Costa',
}

export const CLIMATE_MODES = ['northCold', 'southCold', 'equatorial', 'temperate'] as const
export type ClimateMode = (typeof CLIMATE_MODES)[number]
export const CLIMATE_MODE_NAMES: Record<ClimateMode, string> = {
  northCold: 'Frio ao norte',
  southCold: 'Frio ao sul',
  equatorial: 'Equatorial',
  temperate: 'Temperado',
}

export const PLACE_DENSITIES = ['none', 'low', 'normal', 'high'] as const
export type PlaceDensity = (typeof PLACE_DENSITIES)[number]
export const PLACE_DENSITY_NAMES: Record<PlaceDensity, string> = {
  none: 'Nenhum',
  low: 'Poucos',
  normal: 'Normal',
  high: 'Muitos',
}

/** Cells from source to mouth. The last cell is where it ends: ocean, lake, border (inland), or the river it joins. */
export interface River {
  /** Série própria 1..1e9 (como State e CustomIcon), sem alterar World.nextId. */
  id: number
  cells: number[]
  /** Accumulated flow per cell, same length as cells; drives the drawn width. */
  flow: number[]
  /** Nome opcional exibido no painel Lugares; omitido quando vazio. */
  name?: string
  /** Presente apenas em rios gerados automaticamente; rios manuais (ou editados) omitem `auto`. */
  auto?: true
  /** Âncoras em coordenadas do mapa [x0, y0, ...] nos rios manuais. */
  waypoints?: number[]
}

export const BORDER_SIDES = ['n', 's', 'w', 'e'] as const
export type BorderSide = (typeof BORDER_SIDES)[number]

export interface BorderOceanRun {
  side: BorderSide
  from: number
  to: number
}

export interface BorderLakeRun extends BorderOceanRun {
  level: number
}

/** Anéis planos [x0, y0, x1, y1, ...] em coordenadas da folha do submapa (podem cair fora dela); preenchimento nonzero. */
export type SubmapShape = number[][]

export const SHAPE_LIMITS = { layers: 8, points: 4000 } as const

export interface SubmapRegion {
  u0: number
  v0: number
  u1: number
  v1: number
  rootSeed: string
  rootAspect: number
  borderDist: [number, number, number, number]
  cellScale: number
  oceanEdges: BorderOceanRun[]
  lakeEdges: BorderLakeRun[]
  /** Recorte não retangular: um ponto é visível se estiver dentro de todas as camadas. */
  outline?: SubmapShape[]
}

/**
 * Generation inputs, exactly as requested, so generate({ seed, width, height, ...params }) reproduces the map.
 * Except for a map made from an SVG outline ("Importar mapa"): there they only fill the form for the next "Gerar".
 */
export interface GenParams {
  continents: number
  waterPct: number
  /** Requested count; the real count is points.length / 2 (rounded up to a full grid). */
  cellCount: number
  /** Kingdoms requested when generating (the real ones live in World.states). */
  kingdoms: number
  /** Land biomes generation may use, ascending ids; also used when an edit re-derives the biomes. */
  biomes: LandBiome[]
  /** Tipo de mundo; omitido quando 'continents' (padrão). */
  template?: WorldTemplate
  /** Clima latitudinal; omitido quando 'northCold' (padrão). */
  climate?: ClimateMode
  /** Densidade de lugares gerados automaticamente; omitido quando 'normal' (padrão). */
  placesDensity?: PlaceDensity
  /** Contexto regional herdado por submapas (hidrologia de borda, umidade e projeção climática no mapa raiz). */
  region?: SubmapRegion
}

/** Allowed [min, max] for GenParams; shared by the UI and import validation. */
export const LIMITS = {
  continents: [1, 6],
  waterPct: [5, 95],
  cellCount: [1000, 40000],
  kingdoms: [0, 12],
} as const satisfies Record<Exclude<keyof GenParams, 'biomes' | 'template' | 'climate' | 'placesDensity' | 'region'>, readonly [number, number]>

/** A kingdom. Its cells are the ones whose World.stateId equals its id. */
export interface State {
  id: number
  name: string
  /** #rrggbb */
  color: string
  /** Id of the capital's marker, or null. */
  capital: number | null
  /** Syllable table used for this kingdom's generated names; omitted = classic. */
  culture?: NameCulture
  /** Set only on generated items; any hand edit removes it, so "Gerar reinos" knows what it may replace. */
  auto?: true
}

export { MARKER_KINDS, type MarkerKind } from './icons'

export const LABEL_STYLES = ['normal', 'kingdom', 'sea', 'region'] as const
export type LabelStyle = (typeof LABEL_STYLES)[number]

export const LABEL_STYLE_NAMES: Record<LabelStyle, string> = {
  normal: 'Padrão',
  kingdom: 'Reino (espaçado)',
  sea: 'Mar (itálico)',
  region: 'Região (itálico espaçado)',
}

/** A point of interest, stored by position (not cell) so it survives terrain edits. */
export interface Marker {
  id: number
  kind: MarkerKind
  x: number
  y: number
  name: string
  notes: string
  /** Id of an uploaded icon (World.icons) drawn instead of the kind's; the kind still sets the name style. */
  icon?: number
  auto?: true
}

/** Free text on the map. size is in map units (it scales with the map), rotation in degrees, curve in -100..100. */
export interface Label {
  id: number
  text: string
  x: number
  y: number
  size: number
  rotation: number
  /** Typographic style (omitted = 'normal'). */
  style?: LabelStyle
  /** Arc curvature from -100 (smiles up) to +100 (arches up); 0 or omitted = straight. */
  curve?: number
  auto?: true
}

export const ROUTE_KINDS = ['road', 'trail', 'sea'] as const
export type RouteKind = (typeof ROUTE_KINDS)[number]

export const ROUTE_KIND_NAMES: Record<RouteKind, string> = {
  road: 'Estrada',
  trail: 'Trilha',
  sea: 'Rota marítima',
}

/** Uma estrada, trilha ou rota marítima guardada em coordenadas do mapa (sobrevive a edição de terreno). */
export interface Route {
  id: number
  kind: RouteKind
  /** Pontos flat [x0, y0, x1, y1, ...] em unidades do mapa (>= 2 pontos). */
  points: number[]
  /** Nome opcional exibido na lista de lugares; omitido quando vazio. */
  name?: string
  auto?: true
}

/** Caps for untrusted files and for the editors. */
export const TEXT_LIMITS = {
  name: 120,
  notes: 2000,
  label: 200,
  labelSize: [4, 200],
  labelCurve: [-100, 100],
  items: 5000,
  states: 1000,
  routes: 2000,
  routePoints: 2000,
  rivers: 2000,
  riverCells: 5000,
  riverWaypoints: 200,
} as const

export interface World {
  version: number
  seed: string
  width: number
  height: number
  params: GenParams
  seaLevel: number
  /** Flat [x0, y0, x1, y1, ...]; cell i = point i. */
  points: Float32Array
  /** Per-cell elevation, 0..1. Land is elevation >= seaLevel. */
  elevation: Float32Array
  /** Per-cell Biome id (see biomes.ts). Ocean and Lake are water. Already includes the painted biomes. */
  biome: Uint8Array
  /** Hand-painted land biome per cell, NO_BIOME where unpainted. Survives elevation edits; water still wins. */
  biomeOverride: Uint8Array
  rivers: River[]
  /** Kingdom id per cell (0 = none). Water cells are always 0. */
  stateId: Uint16Array
  states: State[]
  markers: Marker[]
  labels: Label[]
  routes: Route[]
  /** Next id for a marker, label or route. Never reused, so undo/selection can't land on a different item. */
  nextId: number
  /** Uploaded marker icons. Kept when a new map is generated, like the settings. */
  icons: CustomIcon[]
  /** Optional procedural city maps attached to World.markers by markerId (omitted when empty). */
  cities?: CityRecord[]
  settings: MapSettings
}

export class WorldParseError extends Error {
  name = 'WorldParseError'
}

// Decimals kept on disk; generate() rounds to the same so save -> load is exact.
export const POINT_DECIMALS = 2
export const ELEVATION_DECIMALS = 3

export const round = (v: number, d: number) => {
  const k = 10 ** d
  return Math.round(v * k) / k + 0 // + 0 turns -0 into 0, which is what JSON gives back
}

const ENCODED_WORLD_KEYS = ['points', 'elevation', 'biome', 'biomeOverride', 'stateId'] as const satisfies readonly (keyof World)[]

function serializeWorldField(w: World, key: keyof World): unknown {
  switch (key) {
    case 'points':
      return Array.from(w.points, (v) => round(v, POINT_DECIMALS))
    case 'elevation':
      return Array.from(w.elevation, (v) => round(v, ELEVATION_DECIMALS))
    case 'biome':
      return Array.from(w.biome)
    case 'biomeOverride':
      return sparseOverride(w.biomeOverride)
    case 'stateId':
      return Array.from(w.stateId)
    case 'cities':
      return w.cities ?? []
    default:
      return w[key]
  }
}

export function serializeWorldKeys(w: World, keys: readonly (keyof World)[]): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const key of keys) out[key] = serializeWorldField(w, key)
  return out
}

export function toSerializable(w: World): Record<string, unknown> {
  return { ...w, ...serializeWorldKeys(w, ENCODED_WORLD_KEYS) }
}

export function serializeWorld(w: World): string {
  return JSON.stringify(toSerializable(w))
}

/** Flat [cell0, biome0, cell1, biome1, ...] of painted cells only; [] for an unedited map. */
function sparseOverride(o: Uint8Array): number[] {
  const out: number[] = []
  for (let i = 0; i < o.length; i++) if (o[i] !== NO_BIOME) out.push(i, o[i])
  return out
}

/** Parses and fully validates a saved world JSON string. Throws WorldParseError; never returns a half-valid World. */
export function parseWorld(json: string): World {
  let raw: unknown
  try {
    raw = JSON.parse(json)
  } catch {
    throw new WorldParseError('O arquivo não é um JSON válido.')
  }
  return parseWorldObject(raw)
}

/** Parses and fully validates an already-parsed world object. Throws WorldParseError; never returns a half-valid World. */
export function parseWorldObject(raw: unknown): World {
  const o = obj(raw, 'mapa')
  const version = num(o.version, 'version')
  if (version > WORLD_VERSION) throw new WorldParseError(`Versão ${version} é mais nova que este app (${WORLD_VERSION}).`)
  if (version < 1 || !Number.isInteger(version)) throw new WorldParseError(`Versão inválida: ${version}.`)
  if (typeof o.seed !== 'string') throw new WorldParseError('seed deve ser texto.')
  const width = range(o.width, 'width', 100, 8000)
  const height = range(o.height, 'height', 100, 8000)
  const p = obj(o.params, 'params')
  const optEnum = <T extends string>(v: unknown, name: string, list: readonly T[], def: T): T | undefined => {
    if (v === undefined) return undefined
    if (typeof v !== 'string' || !list.includes(v as T)) throw new WorldParseError(`${name} deve ser ${list.join(', ')}.`)
    return v === def ? undefined : (v as T)
  }
  const template = optEnum(p.template, 'params.template', WORLD_TEMPLATES, 'continents')
  const climate = optEnum(p.climate, 'params.climate', CLIMATE_MODES, 'northCold')
  // v1-v3 files predate markers/places: keep 'none' so regenerating from params reproduces the empty map.
  const placesDensity = version < 4 ? 'none' : optEnum(p.placesDensity, 'params.placesDensity', PLACE_DENSITIES, 'normal')
  const region = p.region === undefined ? undefined : parseSubmapRegion(p.region)
  const params: GenParams = {
    continents: int(p.continents, 'params.continents', ...LIMITS.continents),
    waterPct: int(p.waterPct, 'params.waterPct', ...LIMITS.waterPct),
    cellCount: int(p.cellCount, 'params.cellCount', ...LIMITS.cellCount),
    kingdoms: version >= 4 ? int(p.kingdoms, 'params.kingdoms', ...LIMITS.kingdoms) : 0,
    // v1-v6 maps were made before fantasy biomes: the classic ones keep re-derived biomes as they were.
    biomes: version >= 7 ? parseBiomeSet(p.biomes) : [...CLASSIC_BIOMES],
    ...(template === undefined ? {} : { template }),
    ...(climate === undefined ? {} : { climate }),
    ...(placesDensity === undefined ? {} : { placesDensity }),
    ...(region === undefined ? {} : { region }),
  }
  const seaLevel = range(o.seaLevel, 'seaLevel', 0, 1)

  const pts = numArray(o.points, 'points')
  const n = pts.length / 2
  const maxCells = 2 * LIMITS.cellCount[1] // the real grid count can exceed the requested one a little
  if (!Number.isInteger(n) || n < 3 || n > maxCells)
    throw new WorldParseError(`points deve ter pares x,y (de 3 a ${maxCells} células).`)
  for (let i = 0; i < pts.length; i += 2) {
    if (pts[i] < 0 || pts[i] > width || pts[i + 1] < 0 || pts[i + 1] > height)
      throw new WorldParseError(`Ponto ${i / 2} está fora do mapa.`)
  }
  const h = numArray(o.elevation, 'elevation', n)
  if (h.some((v) => v < 0 || v > 1)) throw new WorldParseError('elevation deve estar entre 0 e 1.')

  // v1/v2 files have no painted biomes.
  const biomeOverride = version >= 3 ? parseOverride(o.biomeOverride, n) : new Uint8Array(n).fill(NO_BIOME)
  const terrain = { seed: o.seed, width, height, seaLevel, points: Float32Array.from(pts), elevation: Float32Array.from(h), biomeOverride }
  // v1 files have no biomes/rivers: derive them, exactly as generate() would.
  const { biome, rivers } =
    version === 1 ? deriveFeatures(terrain) : { biome: parseBiome(o.biome, n), rivers: parseRivers(o.rivers, version, n, width, height) }

  // v1-v3 files have no kingdoms or places (their reserved lists were always empty): load them empty.
  // Kingdoms are not generated here: that would silently change a saved map; "Gerar reinos" does it, undoably.
  const places = version >= 4 ? parsePlaces(o, version, n, width, height, biome) : emptyPlaces(n)

  // v1-v4 files have no settings: use the defaults.
  const settings = version >= 5 ? parseSettings(o.settings, version) : { ...DEFAULT_SETTINGS }

  // Optional procedural city maps linked to World.markers.
  const cities = parseCities(o.cities, places.markers)

  return { version: WORLD_VERSION, ...terrain, params, biome, rivers, ...places, ...(cities ? { cities } : {}), settings }
}

function parseCities(v: unknown, markers: readonly Marker[]): CityRecord[] | undefined {
  if (v === undefined) return undefined
  if (!Array.isArray(v)) throw new WorldParseError('cities deve ser uma lista.')
  if (v.length > CITY_LIMITS.cities) throw new WorldParseError(`cities: no máximo ${CITY_LIMITS.cities} cidades.`)
  if (!v.length) return undefined
  const validMarkers = new Set(markers.map((m) => m.id))
  const seen = new Set<number>()
  const out: CityRecord[] = []
  for (let i = 0; i < v.length; i++) {
    try {
      const city = parseCityRecord(v[i], `cities[${i}]`, validMarkers)
      if (seen.has(city.markerId)) throw new WorldParseError(`cities[${i}]: já existe uma cidade para o marcador ${city.markerId}.`)
      seen.add(city.markerId)
      out.push(city)
    } catch (err) {
      if (err instanceof CityParseError) throw new WorldParseError(err.message)
      throw err
    }
  }
  return out
}

export const MAX_BORDER_RUNS = 512

function parseBorderSide(v: unknown, name: string): BorderSide {
  if (typeof v !== 'string' || !BORDER_SIDES.includes(v as BorderSide)) {
    throw new WorldParseError(`${name} deve ser ${BORDER_SIDES.join(', ')}.`)
  }
  return v as BorderSide
}

function parseSubmapRegion(v: unknown): SubmapRegion {
  const o = obj(v, 'params.region')
  const u0 = range(o.u0, 'params.region.u0', 0, 1)
  const v0 = range(o.v0, 'params.region.v0', 0, 1)
  const u1 = range(o.u1, 'params.region.u1', 0, 1)
  const v1 = range(o.v1, 'params.region.v1', 0, 1)
  if (!(u0 < u1)) throw new WorldParseError('params.region.u0 deve ser menor que u1.')
  if (!(v0 < v1)) throw new WorldParseError('params.region.v0 deve ser menor que v1.')
  const rootSeed = str(o.rootSeed, 'params.region.rootSeed', 200)
  if (!rootSeed.length) throw new WorldParseError('params.region.rootSeed não pode ser vazio.')
  const rootAspect = num(o.rootAspect, 'params.region.rootAspect')
  if (!(rootAspect > 0)) throw new WorldParseError('params.region.rootAspect deve ser maior que zero.')
  const bd = numArray(o.borderDist, 'params.region.borderDist', 4)
  if (bd.some((d) => d < 0)) throw new WorldParseError('params.region.borderDist não pode ter valores negativos.')
  const borderDist: [number, number, number, number] = [bd[0], bd[1], bd[2], bd[3]]
  const cellScale = num(o.cellScale, 'params.region.cellScale')
  if (!(cellScale > 0)) throw new WorldParseError('params.region.cellScale deve ser maior que zero.')

  if (!Array.isArray(o.oceanEdges)) throw new WorldParseError('params.region.oceanEdges deve ser uma lista.')
  if (o.oceanEdges.length > MAX_BORDER_RUNS) throw new WorldParseError(`params.region.oceanEdges: no máximo ${MAX_BORDER_RUNS} trechos.`)
  const oceanEdges: BorderOceanRun[] = o.oceanEdges.map((item, k) => {
    const label = `params.region.oceanEdges[${k}]`
    const r = obj(item, label)
    const side = parseBorderSide(r.side, `${label}.side`)
    const from = range(r.from, `${label}.from`, 0, 1)
    const to = range(r.to, `${label}.to`, 0, 1)
    if (!(from < to)) throw new WorldParseError(`${label}: from deve ser menor que to.`)
    return { side, from, to }
  })

  if (!Array.isArray(o.lakeEdges)) throw new WorldParseError('params.region.lakeEdges deve ser uma lista.')
  if (o.lakeEdges.length > MAX_BORDER_RUNS) throw new WorldParseError(`params.region.lakeEdges: no máximo ${MAX_BORDER_RUNS} trechos.`)
  const lakeEdges: BorderLakeRun[] = o.lakeEdges.map((item, k) => {
    const label = `params.region.lakeEdges[${k}]`
    const r = obj(item, label)
    const side = parseBorderSide(r.side, `${label}.side`)
    const from = range(r.from, `${label}.from`, 0, 1)
    const to = range(r.to, `${label}.to`, 0, 1)
    if (!(from < to)) throw new WorldParseError(`${label}: from deve ser menor que to.`)
    const level = range(r.level, `${label}.level`, 0, 1)
    return { side, from, to, level }
  })

  const outline = o.outline === undefined ? undefined : parseOutline(o.outline)

  return { u0, v0, u1, v1, rootSeed, rootAspect, borderDist, cellScale, oceanEdges, lakeEdges, ...(outline ? { outline } : {}) }
}

function parseOutline(v: unknown): SubmapShape[] {
  const name = 'params.region.outline'
  if (!Array.isArray(v) || v.length < 1 || v.length > SHAPE_LIMITS.layers) {
    throw new WorldParseError(`${name} deve ter de 1 a ${SHAPE_LIMITS.layers} camadas.`)
  }
  return v.map((layer, i) => {
    if (!Array.isArray(layer) || !layer.length) throw new WorldParseError(`${name}[${i}] deve ter ao menos um anel.`)
    let total = 0
    return layer.map((item, k) => {
      const ring = numArray(item, `${name}[${i}][${k}]`)
      if (ring.length % 2 || ring.length < 6) throw new WorldParseError(`${name}[${i}][${k}] deve ter ao menos 3 pares x,y.`)
      total += ring.length / 2
      if (total > SHAPE_LIMITS.points) throw new WorldParseError(`${name}[${i}]: no máximo ${SHAPE_LIMITS.points} pontos.`)
      return ring
    })
  })
}

function parseSettings(v: unknown, version: number): MapSettings {
  const o = obj(v, 'settings')
  const oneOf = <T extends string>(x: unknown, name: string, list: readonly T[]): T => {
    if (!list.includes(x as T)) throw new WorldParseError(`settings.${name} deve ser ${list.join(', ')}.`)
    return x as T
  }
  return {
    gridType: oneOf(o.gridType, 'gridType', GRID_TYPES),
    gridKm: range(o.gridKm, 'settings.gridKm', ...SETTINGS_LIMITS.gridKm),
    kmPerUnit: range(o.kmPerUnit, 'settings.kmPerUnit', ...SETTINGS_LIMITS.kmPerUnit),
    scaleCorner: oneOf(o.scaleCorner, 'scaleCorner', CORNERS),
    compassCorner: oneOf(o.compassCorner, 'compassCorner', CORNERS),
    title: str(o.title, 'settings.title', SETTINGS_LIMITS.title),
    theme: version >= 11 ? oneOf(o.theme, 'theme', THEMES) : 'parchment',
  }
}

type Places = Pick<World, 'stateId' | 'states' | 'markers' | 'labels' | 'routes' | 'nextId' | 'icons'>

const emptyPlaces = (n: number): Places => ({ stateId: new Uint16Array(n), states: [], markers: [], labels: [], routes: [], nextId: 1, icons: [] })

function parsePlaces(o: Record<string, unknown>, version: number, n: number, width: number, height: number, biome: Uint8Array): Places {
  const nextId = int(o.nextId, 'nextId', 1, 1e9)
  const ids = new Set<number>()
  const uniqueId = (v: unknown, name: string, max: number) => {
    const id = int(v, name, 1, max)
    if (ids.has(id)) throw new WorldParseError(`${name}: id ${id} repetido.`)
    ids.add(id)
    return id
  }
  const pos = (r: Record<string, unknown>, name: string) => ({
    x: range(r.x, `${name}.x`, 0, width),
    y: range(r.y, `${name}.y`, 0, height),
  })

  // v1-v5 files have no uploaded icons. Icon ids are their own series (markers point at them, nothing selects them).
  const iconIds = new Set<number>()
  const icons =
    version >= 6
      ? list(o.icons, 'icons', ICON_LIMITS.count, (r, name): CustomIcon => {
          const id = int(r.id, `${name}.id`, 1, 1e9)
          if (iconIds.has(id)) throw new WorldParseError(`${name}: id ${id} repetido.`)
          iconIds.add(id)
          if (!isIconSrc(r.src)) throw new WorldParseError(`${name}.src deve ser uma imagem PNG ou WebP embutida (até ${ICON_LIMITS.src} caracteres).`)
          return { id, name: str(r.name, `${name}.name`, TEXT_LIMITS.name), src: r.src }
        })
      : []

  const markers = list(o.markers, 'markers', TEXT_LIMITS.items, (r, name): Marker => {
    const kind = r.kind as MarkerKind
    if (!MARKER_KINDS.includes(kind)) throw new WorldParseError(`${name}.kind desconhecido.`)
    const icon = r.icon === undefined ? undefined : int(r.icon, `${name}.icon`, 1, 1e9)
    if (icon !== undefined && !iconIds.has(icon)) throw new WorldParseError(`${name}.icon aponta para um ícone que não existe.`)
    return {
      id: uniqueId(r.id, `${name}.id`, nextId - 1),
      kind,
      ...pos(r, name),
      name: str(r.name, `${name}.name`, TEXT_LIMITS.name),
      notes: str(r.notes, `${name}.notes`, TEXT_LIMITS.notes),
      ...(icon === undefined ? {} : { icon }),
      ...auto(r, name),
    }
  })
  const labels = list(o.labels, 'labels', TEXT_LIMITS.items, (r, name): Label => {
    let style: LabelStyle | undefined
    if (r.style !== undefined) {
      if (typeof r.style !== 'string' || !LABEL_STYLES.includes(r.style as LabelStyle))
        throw new WorldParseError(`${name}.style deve ser ${LABEL_STYLES.join(', ')}.`)
      if (r.style !== 'normal') style = r.style as LabelStyle
    }
    let curve: number | undefined
    if (r.curve !== undefined) {
      const c = Math.round(range(r.curve, `${name}.curve`, ...TEXT_LIMITS.labelCurve))
      if (c !== 0) curve = c
    }
    return {
      id: uniqueId(r.id, `${name}.id`, nextId - 1),
      text: str(r.text, `${name}.text`, TEXT_LIMITS.label),
      ...pos(r, name),
      size: range(r.size, `${name}.size`, ...TEXT_LIMITS.labelSize),
      rotation: range(r.rotation, `${name}.rotation`, -360, 360),
      ...(style === undefined ? {} : { style }),
      ...(curve === undefined ? {} : { curve }),
      ...auto(r, name),
    }
  })

  // v1-v8 files have no routes: load them empty.
  const routes =
    version >= 9
      ? list(o.routes, 'routes', TEXT_LIMITS.routes, (r, name): Route => {
          const kind = r.kind as RouteKind
          if (typeof r.kind !== 'string' || !ROUTE_KINDS.includes(kind))
            throw new WorldParseError(`${name}.kind deve ser ${ROUTE_KINDS.join(', ')}.`)
          const pts = parseFlatPoints(r.points, `${name}.points`, TEXT_LIMITS.routePoints, width, height)
          let routeName: string | undefined
          if (r.name !== undefined) {
            const s = str(r.name, `${name}.name`, TEXT_LIMITS.name)
            if (s.length > 0) routeName = s
          }
          return {
            id: uniqueId(r.id, `${name}.id`, nextId - 1),
            kind,
            points: pts,
            ...(routeName === undefined ? {} : { name: routeName }),
            ...auto(r, name),
          }
        })
      : []

  const markerIds = new Set(markers.map((m) => m.id))
  const stateIds = new Set<number>()
  const states = list(o.states, 'states', TEXT_LIMITS.states, (r, name): State => {
    const id = int(r.id, `${name}.id`, 1, 65535)
    if (stateIds.has(id)) throw new WorldParseError(`${name}: id ${id} repetido.`)
    stateIds.add(id)
    if (typeof r.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(r.color)) throw new WorldParseError(`${name}.color deve ser #rrggbb.`)
    const color = r.color.toLowerCase() // files saved by older MCP builds may have uppercase hex
    const capital = r.capital === null ? null : int(r.capital, `${name}.capital`, 1, 1e9)
    if (capital !== null && !markerIds.has(capital)) throw new WorldParseError(`${name}.capital aponta para um marcador que não existe.`)
    let culture: NameCulture | undefined
    if (r.culture !== undefined) {
      if (typeof r.culture !== 'string' || !NAME_CULTURES.includes(r.culture as NameCulture))
        throw new WorldParseError(`${name}.culture deve ser ${NAME_CULTURES.join(', ')}.`)
      culture = r.culture as NameCulture
    }
    return {
      id,
      name: str(r.name, `${name}.name`, TEXT_LIMITS.name),
      color,
      capital,
      ...(culture === undefined ? {} : { culture }),
      ...auto(r, name),
    }
  })

  const raw = numArray(o.stateId, 'stateId', n)
  const stateId = new Uint16Array(n)
  for (let i = 0; i < n; i++) {
    const s = raw[i]
    if (s !== 0 && !stateIds.has(s)) throw new WorldParseError(`stateId: reino ${s} não existe.`)
    stateId[i] = isWaterBiome(biome[i]) ? 0 : s // water never belongs to a kingdom
  }
  return { stateId, states, markers, labels, routes, nextId, icons }
}

function list<T>(v: unknown, name: string, max: number, parseOne: (r: Record<string, unknown>, name: string) => T): T[] {
  const arr = optArray(v, name)
  if (arr.length > max) throw new WorldParseError(`${name}: no máximo ${max} itens.`)
  return arr.map((r, k) => parseOne(obj(r, `${name}[${k}]`), `${name}[${k}]`))
}

function str(v: unknown, name: string, max: number): string {
  if (typeof v !== 'string') throw new WorldParseError(`${name} deve ser texto.`)
  if (v.length > max) throw new WorldParseError(`${name}: no máximo ${max} caracteres.`)
  return v
}

/** `auto` is either absent or true; writing auto: false would break the exact save -> load equality. */
function auto(r: Record<string, unknown>, name: string): { auto?: true } {
  if (r.auto === undefined) return {}
  if (r.auto !== true) throw new WorldParseError(`${name}.auto deve ser true ou ausente.`)
  return { auto: true }
}

function parseBiome(v: unknown, n: number): Uint8Array {
  const b = numArray(v, 'biome', n)
  if (!b.every((x) => Number.isInteger(x) && x >= 0 && x < BIOME_COUNT)) throw new WorldParseError('biome contém ids desconhecidos.')
  return Uint8Array.from(b)
}

function parseBiomeSet(v: unknown): LandBiome[] {
  const b = numArray(v, 'params.biomes')
  if (!b.length || new Set(b).size !== b.length || !b.every(isPaintable))
    throw new WorldParseError('params.biomes deve listar biomas de terra distintos (ao menos um).')
  return biomeSet(b)
}

function parseOverride(v: unknown, n: number): Uint8Array {
  const flat = numArray(v, 'biomeOverride')
  if (flat.length % 2) throw new WorldParseError('biomeOverride deve ter pares célula, bioma.')
  const out = new Uint8Array(n).fill(NO_BIOME)
  for (let k = 0; k < flat.length; k += 2) {
    const [cell, b] = [flat[k], flat[k + 1]]
    if (!Number.isInteger(cell) || cell < 0 || cell >= n) throw new WorldParseError(`biomeOverride: célula ${cell} não existe.`)
    if (!isPaintable(b)) throw new WorldParseError(`biomeOverride: bioma ${b} não pode ser pintado.`)
    if (out[cell] !== NO_BIOME) throw new WorldParseError(`biomeOverride: célula ${cell} repetida.`)
    out[cell] = b
  }
  return out
}

function parseRivers(v: unknown, version: number, n: number, width: number, height: number): River[] {
  const arr = optArray(v, 'rivers')
  if (arr.length > TEXT_LIMITS.rivers) throw new WorldParseError(`rivers: no máximo ${TEXT_LIMITS.rivers} itens.`)
  const ids = new Set<number>()
  return arr.map((r, k) => {
    const label = `rivers[${k}]`
    const o = obj(r, label)
    const id = version >= 10 || o.id !== undefined ? int(o.id, `${label}.id`, 1, 1e9) : k + 1
    if (ids.has(id)) throw new WorldParseError(`${label}: id ${id} repetido.`)
    ids.add(id)
    const cells = numArray(o.cells, `${label}.cells`)
    if (cells.length < 2 || cells.length > TEXT_LIMITS.riverCells || !cells.every((c) => Number.isInteger(c) && c >= 0 && c < n))
      throw new WorldParseError(`${label}.cells tem células inválidas.`)
    const flow = numArray(o.flow, `${label}.flow`, cells.length)
    if (flow.some((f) => f < 0)) throw new WorldParseError(`${label}.flow não pode ser negativo.`)
    let riverName: string | undefined
    if (o.name !== undefined) {
      const s = str(o.name, `${label}.name`, TEXT_LIMITS.name)
      if (s.length > 0) riverName = s
    }
    let waypoints: number[] | undefined
    if (o.waypoints !== undefined) {
      waypoints = parseFlatPoints(o.waypoints, `${label}.waypoints`, TEXT_LIMITS.riverWaypoints, width, height)
    }
    // Arquivos v1-v9 não tinham rios manuais: trata rios antigos sem `auto` como automáticos.
    const autoFlag = version < 10 && o.auto === undefined ? { auto: true as const } : auto(o, label)
    return {
      id,
      cells,
      flow,
      ...(riverName === undefined ? {} : { name: riverName }),
      ...(waypoints === undefined ? {} : { waypoints }),
      ...autoFlag,
    }
  })
}

function parseFlatPoints(v: unknown, name: string, maxPairs: number, width: number, height: number): number[] {
  const pts = numArray(v, name)
  if (pts.length < 4 || pts.length % 2 !== 0 || pts.length > maxPairs * 2)
    throw new WorldParseError(`${name} deve ter entre 2 e ${maxPairs} pares x,y.`)
  for (let i = 0; i < pts.length; i += 2) {
    if (pts[i] < 0 || pts[i] > width || pts[i + 1] < 0 || pts[i + 1] > height)
      throw new WorldParseError(`${name}[${i / 2}] está fora do mapa.`)
  }
  return pts
}

function obj(v: unknown, name: string): Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new WorldParseError(`${name} deve ser um objeto.`)
  return v as Record<string, unknown>
}

function num(v: unknown, name: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new WorldParseError(`${name} deve ser um número.`)
  return v
}

function range(v: unknown, name: string, min: number, max: number): number {
  const x = num(v, name)
  if (x < min || x > max) throw new WorldParseError(`${name} deve estar entre ${min} e ${max}.`)
  return x
}

function int(v: unknown, name: string, min: number, max: number): number {
  const x = range(v, name, min, max)
  if (!Number.isInteger(x)) throw new WorldParseError(`${name} deve ser inteiro.`)
  return x
}

function numArray(v: unknown, name: string, length?: number): number[] {
  if (!Array.isArray(v)) throw new WorldParseError(`${name} deve ser uma lista de números.`)
  if (length !== undefined && v.length !== length) throw new WorldParseError(`${name} deve ter ${length} números.`)
  if (!v.every((x) => typeof x === 'number' && Number.isFinite(x))) throw new WorldParseError(`${name} contém valores inválidos.`)
  return v
}

function optArray(v: unknown, name: string): unknown[] {
  if (v === undefined) return []
  if (!Array.isArray(v)) throw new WorldParseError(`${name} deve ser uma lista.`)
  return v
}
