// Data model, validation, serialization and pure mutations for procedural city maps.
// Cities link to World.markers via markerId and store compact deterministic specs in World.cities[].
import { isPaintable, Biome, type LandBiome } from './biomes'
import type { MarkerKind } from './icons'
import { clamp } from './math'
import { makeNamer, NAME_CULTURES, type NameCulture } from './names'
import { rngFor } from './rng'
import type { World } from './world'

const MAX_NAME_LEN = 120
const MAX_NOTES_LEN = 2000

export const CITY_WIDTH = 1000
export const CITY_HEIGHT = 1000
export const CITY_VERSION = 1

export const CITY_SIZES = ['village', 'town', 'city', 'capital', 'fort'] as const
export type CitySize = (typeof CITY_SIZES)[number]

export const CITY_SIZE_NAMES: Record<CitySize, string> = {
  village: 'Aldeia',
  town: 'Vila',
  city: 'Cidade',
  capital: 'Capital',
  fort: 'Forte / Cidadela',
}

export const CITY_RIVER_WIDTHS = ['narrow', 'medium', 'wide'] as const
export type CityRiverWidth = (typeof CITY_RIVER_WIDTHS)[number]

export const CITY_RIVER_WIDTH_NAMES: Record<CityRiverWidth, string> = {
  narrow: 'Estreito',
  medium: 'Médio',
  wide: 'Largo',
}

export const ICONIC_KINDS = [
  'academy',
  'citadel',
  'cathedral',
  'arena',
  'library',
  'lighthouse',
  'monument',
  'sacred_tree',
  'grand_market',
] as const
export type IconicKind = (typeof ICONIC_KINDS)[number]

export const ICONIC_KIND_NAMES: Record<IconicKind, string> = {
  academy: 'Academia Arcana',
  citadel: 'Cidadela / Palácio',
  cathedral: 'Grande Catedral',
  arena: 'Arena / Coliseu',
  library: 'Grande Biblioteca',
  lighthouse: 'Grande Farol / Colosso',
  monument: 'Monumento / Obelisco',
  sacred_tree: 'Árvore Sagrada',
  grand_market: 'Grande Mercado',
}

export const CITY_POI_KINDS = [
  'tavern',
  'guild',
  'blacksmith',
  'temple',
  'market',
  'gate',
  'dock',
  'noble',
  'arcane',
  'barracks',
  'square',
  'landmark',
] as const
export type CityPoiKind = (typeof CITY_POI_KINDS)[number]

export const CITY_POI_KIND_NAMES: Record<CityPoiKind, string> = {
  tavern: 'Taverna / Estalagem',
  guild: 'Guilda',
  blacksmith: 'Ferreiro / Artesão',
  temple: 'Templo / Capela',
  market: 'Mercado / Feira',
  gate: 'Portão',
  dock: 'Docas / Porto',
  noble: 'Mansão Nobre',
  arcane: 'Torre / Loja Arcana',
  barracks: 'Quartel / Guarda',
  square: 'Praça / Fonte',
  landmark: 'Ponto de Interesse',
}

/** Marker kinds that naturally represent settlements, forts or sanctuaries eligible for city maps. */
export const CITY_ELIGIBLE_MARKER_KINDS: ReadonlySet<MarkerKind> = new Set<MarkerKind>([
  'capital',
  'city',
  'town',
  'village',
  'port',
  'fort',
  'castle',
  'temple',
  'wizard_tower',
])

export const CITY_LIMITS = {
  cities: 200,
  iconics: 16,
  pois: 200,
  districts: 120,
  roadAngles: 6,
  density: [0.4, 1.4] as readonly [number, number],
  seed: 120,
} as const

export interface CityIconic {
  id: number
  kind: IconicKind
  name: string
  notes: string
  /** Optional explicit position in 0..1000 city coordinates; omitted = auto-placed by the generator. */
  x?: number
  y?: number
  /** Rotation in degrees (-180..180); omitted = auto-aligned. */
  rotation?: number
  auto?: true
}

export interface CityPoi {
  id: number
  kind: CityPoiKind
  x: number
  y: number
  name: string
  notes: string
  auto?: true
}

export interface CityRecord {
  markerId: number
  seed: string
  name: string
  size: CitySize
  culture: NameCulture
  biome: LandBiome
  hasWall: boolean
  hasCitadel: boolean
  hasCoast: boolean
  /** Direction from city center toward open water, in radians. */
  coastAngle: number
  hasRiver: boolean
  /** Downstream flow direction of the river across the city, in radians. */
  riverAngle: number
  riverWidth: CityRiverWidth
  /** Outbound road approach directions from the city center, in radians. */
  roadAngles: number[]
  /** Building density factor (0.4..1.4, default 1). */
  density: number
  iconics: CityIconic[]
  pois: CityPoi[]
  /** Custom district renames keyed by ward id (e.g. "ward-3"). */
  districtNames: Record<string, string>
  nextId: number
}

export interface CityGeoContext {
  size: CitySize
  culture: NameCulture
  biome: LandBiome
  hasWall: boolean
  hasCitadel: boolean
  hasCoast: boolean
  coastAngle: number
  hasRiver: boolean
  riverAngle: number
  riverWidth: CityRiverWidth
  roadAngles: number[]
}

export interface CreateCityOptions {
  seed?: string
  name?: string
  size?: CitySize
  culture?: NameCulture
  biome?: LandBiome
  hasWall?: boolean
  hasCitadel?: boolean
  hasCoast?: boolean
  coastAngle?: number
  hasRiver?: boolean
  riverAngle?: number
  riverWidth?: CityRiverWidth
  roadAngles?: number[]
  density?: number
  /** Explicit iconic specs; if omitted, sensible iconics are chosen automatically from context. */
  iconics?: Array<IconicKind | { kind: IconicKind; name?: string; notes?: string; x?: number; y?: number; rotation?: number }>
}

export const r2 = (v: number) => Math.round(v * 100) / 100 + 0
export const r3 = (v: number) => Math.round(v * 1000) / 1000 + 0

/** Normalizes an angle to [-PI, PI). */
export function normalizeAngle(a: number): number {
  let x = a % (Math.PI * 2)
  if (x >= Math.PI) x -= Math.PI * 2
  if (x < -Math.PI) x += Math.PI * 2
  return r3(x)
}

/** Angular difference in [0, PI]. */
export function angleDiff(a: number, b: number): number {
  let d = Math.abs(a - b) % (Math.PI * 2)
  if (d > Math.PI) d = Math.PI * 2 - d
  return d
}

/** Whether a marker kind should show the "Mapa da cidade" action in the UI. */
export function isCityEligibleKind(kind: MarkerKind): boolean {
  return CITY_ELIGIBLE_MARKER_KINDS.has(kind)
}

/** Infers city size from a World marker kind. */
export function citySizeForMarkerKind(kind: MarkerKind): CitySize {
  switch (kind) {
    case 'capital':
      return 'capital'
    case 'city':
      return 'city'
    case 'town':
    case 'port':
      return 'town'
    case 'fort':
    case 'castle':
      return 'fort'
    default:
      return 'village'
  }
}

/** Default map scale (meters per city unit on the 1000x1000 city sheet). */
export function cityMetersPerUnit(size: CitySize): number {
  switch (size) {
    case 'village':
      return 0.55
    case 'fort':
      return 0.65
    case 'town':
      return 0.9
    case 'city':
      return 1.35
    case 'capital':
      return 1.85
  }
}

const ICONIC_NAME_TEMPLATES: Record<IconicKind, readonly string[]> = {
  academy: ['Academia Arcana de {c}', 'Universidade de {c}', 'Colégio das Artes de {c}', 'Arcanum de {c}'],
  citadel: ['Cidadela de {c}', 'Palácio Real de {c}', 'Alcácer de {c}', 'Fortaleza de {c}'],
  cathedral: ['Grande Catedral de {c}', 'Templo Maior de {c}', 'Basílica de {c}', 'Santuário de {c}'],
  arena: ['Arena de {c}', 'Coliseu de {c}', 'Anfiteatro de {c}', 'Circo de {c}'],
  library: ['Grande Biblioteca de {c}', 'Arquivo Imperial de {c}', 'Ateneu de {c}', 'Salão dos Tomos de {c}'],
  lighthouse: ['Grande Farol de {c}', 'Colosso de {c}', 'Farol das Marés de {c}', 'Torre do Porto de {c}'],
  monument: ['Obelisco de {c}', 'Monumento dos Fundadores', 'Coluna de {c}', 'Memorial de {c}'],
  sacred_tree: ['Árvore Sagrada de {c}', 'Bosque Ancestral de {c}', 'Grande Carvalho de {c}'],
  grand_market: ['Grande Mercado de {c}', 'Bazar Central de {c}', 'Casa da Guilda de {c}', 'Praça dos Mercadores'],
}

/** Generates a thematic cultural name for an iconic building. */
export function nameIconic(
  kind: IconicKind,
  cityName: string,
  culture: NameCulture,
  rng: () => number,
  taken: Iterable<string> = [],
): string {
  const used = new Set([...taken].map((s) => s.toLowerCase()))
  const templates = ICONIC_NAME_TEMPLATES[kind]
  const namer = makeNamer(rng, taken, culture)
  const cleanCity = cityName.trim() || namer('city', culture)
  for (let attempt = 0; attempt < 10; attempt++) {
    const tpl = templates[Math.floor(rng() * templates.length)]
    const token = attempt === 0 ? cleanCity : namer('city', culture)
    const cand = tpl.replace('{c}', token).slice(0, MAX_NAME_LEN)
    if (!used.has(cand.toLowerCase())) return cand
  }
  return `${ICONIC_KIND_NAMES[kind]} de ${cleanCity}`.slice(0, MAX_NAME_LEN)
}

/** Suggests default iconic buildings tailored to the city's size, coast, biome and marker kind. */
export function defaultIconicKinds(ctx: CityGeoContext, markerKind?: MarkerKind): IconicKind[] {
  const picks: IconicKind[] = []
  const add = (k: IconicKind) => {
    if (!picks.includes(k)) picks.push(k)
  }

  if (markerKind === 'wizard_tower') {
    add('academy')
    return picks
  }
  if (markerKind === 'temple') {
    add('cathedral')
    return picks
  }
  if (ctx.size === 'fort') {
    add('citadel')
    return picks
  }
  if (ctx.size === 'capital') {
    add('citadel')
    add('cathedral')
    if (ctx.biome === Biome.MagicForest || ctx.biome === Biome.CrystalField) add('academy')
    else if (ctx.hasCoast) add('lighthouse')
    else add('arena')
    return picks
  }
  if (ctx.size === 'city') {
    if (ctx.hasCitadel) add('citadel')
    else add('grand_market')
    if (ctx.hasCoast) add('lighthouse')
    else if (ctx.biome === Biome.MagicForest || ctx.biome === Biome.CrystalField) add('academy')
    else add('cathedral')
    return picks
  }
  if (markerKind === 'port') {
    add('lighthouse')
    add('grand_market')
    return picks
  }
  if (ctx.size === 'town') {
    if (ctx.hasCoast) add('lighthouse')
    else if (ctx.biome === Biome.MagicForest) add('sacred_tree')
    else add('grand_market')
    return picks
  }
  // Village
  if (ctx.biome === Biome.MagicForest || ctx.biome === Biome.Forest) add('sacred_tree')
  else if (ctx.biome === Biome.CrystalField) add('monument')
  return picks
}

const POI_ADJECTIVES = ['Dourado', 'Antigo', 'do Norte', 'da Ponte', 'do Porto', 'de Ferro', 'das Brumas', 'Real', 'do Corvo', 'Rubro'] as const
const POI_TEMPLATES: Record<CityPoiKind, readonly string[]> = {
  tavern: ['Taverna do {a} {b}', 'Estalagem de {w}', 'O {a} {b}', 'Caneca de {w}'],
  guild: ['Guilda de {w}', 'Casa dos Mercadores', 'Companhia de {w}'],
  blacksmith: ['Forja de {w}', 'Bigorna {b}', 'Ferreiro de {w}'],
  temple: ['Capela de {w}', 'Santuário {b}', 'Templo de {w}'],
  market: ['Feira de {w}', 'Bazar {b}', 'Praça do Comércio'],
  gate: ['Portão de {w}', 'Guarita {b}'],
  dock: ['Cais de {w}', 'Docas {b}', 'Armazém do Porto'],
  noble: ['Solar de {w}', 'Mansão de {w}', 'Casa {w}'],
  arcane: ['Botica Arcana de {w}', 'Torre de {w}', 'Empório Místico'],
  barracks: ['Quartel da Guarda', 'Guarnição de {w}', 'Torre de Vigia'],
  square: ['Praça de {w}', 'Fonte {b}', 'Largo de {w}'],
  landmark: ['Marco de {w}', 'Mirante {b}'],
}
const TAVERN_NOUNS = ['Dragão', 'Grifo', 'Javali', 'Leão', 'Cervo', 'Cálice', 'Âncora', 'Corvo', 'Lobo', 'Escudo'] as const

/** Generates a flavorful PT-BR name for an urban POI. */
export function nameCityPoi(kind: CityPoiKind, culture: NameCulture, rng: () => number, taken: Iterable<string> = []): string {
  const used = new Set([...taken].map((s) => s.toLowerCase()))
  const namer = makeNamer(rng, taken, culture)
  const templates = POI_TEMPLATES[kind]
  for (let i = 0; i < 16; i++) {
    const tpl = templates[Math.floor(rng() * templates.length)]
    const a = TAVERN_NOUNS[Math.floor(rng() * TAVERN_NOUNS.length)]
    const b = POI_ADJECTIVES[Math.floor(rng() * POI_ADJECTIVES.length)]
    const w = namer('city', culture)
    const cand = tpl.replace('{a}', a).replace('{b}', b).replace('{w}', w).slice(0, MAX_NAME_LEN)
    if (!used.has(cand.toLowerCase())) return cand
  }
  return `${CITY_POI_KIND_NAMES[kind]}`.slice(0, MAX_NAME_LEN)
}

/** Builds a CityRecord from an already-extracted geographic context (pure, zero world mesh dependency). */
export function buildCityRecordFromContext(
  markerId: number,
  markerName: string,
  markerKind: MarkerKind,
  worldSeed: string,
  ctx: CityGeoContext,
  opts: CreateCityOptions = {},
): CityRecord {
  const seed = (opts.seed?.trim() || `${worldSeed}:city:${markerId}`).slice(0, CITY_LIMITS.seed)
  const name = (opts.name?.trim() || markerName.trim() || 'Cidade').slice(0, MAX_NAME_LEN)
  const size = opts.size ?? ctx.size
  const culture = opts.culture ?? ctx.culture
  const biome = opts.biome ?? ctx.biome
  const hasWall = opts.hasWall ?? ctx.hasWall
  const hasCitadel = opts.hasCitadel ?? ctx.hasCitadel
  const hasCoast = opts.hasCoast ?? ctx.hasCoast
  const coastAngle = opts.coastAngle !== undefined ? normalizeAngle(opts.coastAngle) : ctx.coastAngle
  const hasRiver = opts.hasRiver ?? ctx.hasRiver
  const riverAngle = opts.riverAngle !== undefined ? normalizeAngle(opts.riverAngle) : ctx.riverAngle
  const riverWidth = opts.riverWidth ?? ctx.riverWidth
  const roadAngles = (opts.roadAngles ?? ctx.roadAngles).slice(0, CITY_LIMITS.roadAngles).map(normalizeAngle)
  const density = r2(clamp(opts.density ?? 1, CITY_LIMITS.density[0], CITY_LIMITS.density[1]))

  const effectiveCtx: CityGeoContext = {
    size,
    culture,
    biome,
    hasWall,
    hasCitadel,
    hasCoast,
    coastAngle,
    hasRiver,
    riverAngle,
    riverWidth,
    roadAngles,
  }

  const rng = rngFor(seed, 'city-init')
  const taken: string[] = []
  let nextId = 1
  const iconics: CityIconic[] = []

  const requestedIconics = opts.iconics ?? defaultIconicKinds(effectiveCtx, markerKind)
  for (const spec of requestedIconics.slice(0, CITY_LIMITS.iconics)) {
    const kind = typeof spec === 'string' ? spec : spec.kind
    const iconicName =
      typeof spec === 'string' || !spec.name?.trim()
        ? nameIconic(kind, name, culture, rng, taken)
        : spec.name.trim().slice(0, MAX_NAME_LEN)
    taken.push(iconicName)
    const hasCoords = typeof spec !== 'string' && spec.x !== undefined && spec.y !== undefined
    const iconic: CityIconic = {
      id: nextId++,
      kind,
      name: iconicName,
      notes: typeof spec === 'string' ? '' : (spec.notes ?? '').slice(0, MAX_NOTES_LEN),
      ...(hasCoords ? { x: r2(clamp(spec.x!, 40, CITY_WIDTH - 40)), y: r2(clamp(spec.y!, 40, CITY_HEIGHT - 40)) } : {}),
      ...(typeof spec !== 'string' && spec.rotation !== undefined ? { rotation: r2(clamp(spec.rotation, -180, 180)) } : {}),
      ...(opts.iconics ? {} : { auto: true as const }),
    }
    iconics.push(iconic)
  }

  return {
    markerId,
    seed,
    name,
    size,
    culture,
    biome,
    hasWall,
    hasCitadel,
    hasCoast,
    coastAngle,
    hasRiver,
    riverAngle,
    riverWidth,
    roadAngles,
    density,
    iconics,
    pois: [],
    districtNames: {},
    nextId,
  }
}

// ---------------------------------------------------------------------------
// Pure World <-> City mutations
// ---------------------------------------------------------------------------

/** Finds the CityRecord attached to `markerId`, if any. */
export function findCity(w: World, markerId: number): CityRecord | undefined {
  return w.cities?.find((c) => c.markerId === markerId)
}

/** Inserts or replaces a CityRecord inside `World.cities`. */
export function upsertCity(w: World, city: CityRecord): World {
  const list = w.cities ?? []
  const idx = list.findIndex((c) => c.markerId === city.markerId)
  const cities = idx >= 0 ? list.map((c, i) => (i === idx ? city : c)) : [...list, city]
  return { ...w, cities }
}

/** Removes the CityRecord for `markerId` (omits `World.cities` when empty). */
export function removeCity(w: World, markerId: number): World {
  if (!w.cities?.some((c) => c.markerId === markerId)) return w
  const cities = w.cities.filter((c) => c.markerId !== markerId)
  if (!cities.length) {
    const copy = { ...w }
    delete copy.cities
    return copy
  }
  return { ...w, cities }
}

export type CityPatch = Partial<
  Pick<
    CityRecord,
    | 'seed'
    | 'name'
    | 'size'
    | 'culture'
    | 'biome'
    | 'hasWall'
    | 'hasCitadel'
    | 'hasCoast'
    | 'coastAngle'
    | 'hasRiver'
    | 'riverAngle'
    | 'riverWidth'
    | 'roadAngles'
    | 'density'
  >
>

export function patchCityRecord(city: CityRecord, patch: CityPatch): CityRecord {
  return {
    ...city,
    ...(patch.seed !== undefined ? { seed: (patch.seed.trim() || city.seed).slice(0, CITY_LIMITS.seed) } : {}),
    ...(patch.name !== undefined ? { name: (patch.name.trim() || city.name).slice(0, MAX_NAME_LEN) } : {}),
    ...(patch.size !== undefined ? { size: patch.size } : {}),
    ...(patch.culture !== undefined ? { culture: patch.culture } : {}),
    ...(patch.biome !== undefined ? { biome: patch.biome } : {}),
    ...(patch.hasWall !== undefined ? { hasWall: patch.hasWall } : {}),
    ...(patch.hasCitadel !== undefined ? { hasCitadel: patch.hasCitadel } : {}),
    ...(patch.hasCoast !== undefined ? { hasCoast: patch.hasCoast } : {}),
    ...(patch.coastAngle !== undefined ? { coastAngle: normalizeAngle(patch.coastAngle) } : {}),
    ...(patch.hasRiver !== undefined ? { hasRiver: patch.hasRiver } : {}),
    ...(patch.riverAngle !== undefined ? { riverAngle: normalizeAngle(patch.riverAngle) } : {}),
    ...(patch.riverWidth !== undefined ? { riverWidth: patch.riverWidth } : {}),
    ...(patch.roadAngles !== undefined
      ? { roadAngles: patch.roadAngles.slice(0, CITY_LIMITS.roadAngles).map(normalizeAngle) }
      : {}),
    ...(patch.density !== undefined ? { density: r2(clamp(patch.density, CITY_LIMITS.density[0], CITY_LIMITS.density[1])) } : {}),
  }
}

export function addCityIconic(
  city: CityRecord,
  kind: IconicKind,
  opts: { name?: string; notes?: string; x?: number; y?: number; rotation?: number } = {},
): [CityRecord, CityIconic] | null {
  if (city.iconics.length >= CITY_LIMITS.iconics) return null
  const id = city.nextId
  const rng = rngFor(city.seed, `iconic:${id}`)
  const taken = [...city.iconics.map((i) => i.name), ...city.pois.map((p) => p.name)]
  const hasCoords = opts.x !== undefined && opts.y !== undefined
  const iconic: CityIconic = {
    id,
    kind,
    name: (opts.name?.trim() || nameIconic(kind, city.name, city.culture, rng, taken)).slice(0, MAX_NAME_LEN),
    notes: (opts.notes ?? '').slice(0, MAX_NOTES_LEN),
    ...(hasCoords ? { x: r2(clamp(opts.x!, 40, CITY_WIDTH - 40)), y: r2(clamp(opts.y!, 40, CITY_HEIGHT - 40)) } : {}),
    ...(opts.rotation !== undefined ? { rotation: r2(clamp(opts.rotation, -180, 180)) } : {}),
  }
  return [{ ...city, iconics: [...city.iconics, iconic], nextId: id + 1 }, iconic]
}

export interface CityIconicPatch {
  kind?: IconicKind
  name?: string
  notes?: string
  /** Set a number to place explicitly, or null to return to automatic placement. */
  x?: number | null
  y?: number | null
  rotation?: number | null
}

export function patchCityIconic(city: CityRecord, iconicId: number, patch: CityIconicPatch): CityRecord {
  const old = city.iconics.find((i) => i.id === iconicId)
  if (!old) return city
  const next: CityIconic = { ...old }
  delete next.auto
  if (patch.kind !== undefined) next.kind = patch.kind
  if (patch.name !== undefined && patch.name.trim()) next.name = patch.name.trim().slice(0, MAX_NAME_LEN)
  if (patch.notes !== undefined) next.notes = patch.notes.slice(0, MAX_NOTES_LEN)
  if (patch.x === null || patch.y === null) {
    delete next.x
    delete next.y
  } else if (patch.x !== undefined && patch.y !== undefined) {
    next.x = r2(clamp(patch.x, 40, CITY_WIDTH - 40))
    next.y = r2(clamp(patch.y, 40, CITY_HEIGHT - 40))
  } else if (old.x !== undefined && old.y !== undefined) {
    // Allow single-axis update only when the iconic already has valid (x, y) coordinates.
    if (patch.x !== undefined) next.x = r2(clamp(patch.x, 40, CITY_WIDTH - 40))
    if (patch.y !== undefined) next.y = r2(clamp(patch.y, 40, CITY_HEIGHT - 40))
  }
  if (patch.rotation === null) delete next.rotation
  else if (patch.rotation !== undefined) next.rotation = r2(clamp(patch.rotation, -180, 180))

  return { ...city, iconics: city.iconics.map((i) => (i.id === iconicId ? next : i)) }
}

export function removeCityIconic(city: CityRecord, iconicId: number): CityRecord {
  if (!city.iconics.some((i) => i.id === iconicId)) return city
  return { ...city, iconics: city.iconics.filter((i) => i.id !== iconicId) }
}

export function addCityPoi(
  city: CityRecord,
  kind: CityPoiKind,
  x: number,
  y: number,
  opts: { name?: string; notes?: string; auto?: true } = {},
): [CityRecord, CityPoi] | null {
  if (city.pois.length >= CITY_LIMITS.pois) return null
  const id = city.nextId
  const rng = rngFor(city.seed, `poi:${id}`)
  const taken = [...city.iconics.map((i) => i.name), ...city.pois.map((p) => p.name)]
  const poi: CityPoi = {
    id,
    kind,
    x: r2(clamp(x, 20, CITY_WIDTH - 20)),
    y: r2(clamp(y, 20, CITY_HEIGHT - 20)),
    name: (opts.name?.trim() || nameCityPoi(kind, city.culture, rng, taken)).slice(0, MAX_NAME_LEN),
    notes: (opts.notes ?? '').slice(0, MAX_NOTES_LEN),
    ...(opts.auto ? { auto: true as const } : {}),
  }
  return [{ ...city, pois: [...city.pois, poi], nextId: id + 1 }, poi]
}

export interface CityPoiPatch {
  kind?: CityPoiKind
  x?: number
  y?: number
  name?: string
  notes?: string
}

export function patchCityPoi(city: CityRecord, poiId: number, patch: CityPoiPatch): CityRecord {
  const old = city.pois.find((p) => p.id === poiId)
  if (!old) return city
  const next: CityPoi = { ...old }
  delete next.auto
  if (patch.kind !== undefined) next.kind = patch.kind
  if (patch.x !== undefined) next.x = r2(clamp(patch.x, 20, CITY_WIDTH - 20))
  if (patch.y !== undefined) next.y = r2(clamp(patch.y, 20, CITY_HEIGHT - 20))
  if (patch.name !== undefined && patch.name.trim()) next.name = patch.name.trim().slice(0, MAX_NAME_LEN)
  if (patch.notes !== undefined) next.notes = patch.notes.slice(0, MAX_NOTES_LEN)
  return { ...city, pois: city.pois.map((p) => (p.id === poiId ? next : p)) }
}

export function removeCityPoi(city: CityRecord, poiId: number): CityRecord {
  if (!city.pois.some((p) => p.id === poiId)) return city
  return { ...city, pois: city.pois.filter((p) => p.id !== poiId) }
}

export function renameCityDistrict(city: CityRecord, wardId: string, name: string): CityRecord {
  const clean = name.trim().slice(0, MAX_NAME_LEN)
  const districtNames = { ...city.districtNames }
  if (!clean) {
    if (!(wardId in districtNames)) return city
    delete districtNames[wardId]
  } else {
    if (districtNames[wardId] === clean) return city
    if (!(wardId in districtNames) && Object.keys(districtNames).length >= CITY_LIMITS.districts) return city
    districtNames[wardId] = clean
  }
  return { ...city, districtNames }
}

// ---------------------------------------------------------------------------
// Parsing & serialization (shared by World.cities[] and standalone .city.json)
// ---------------------------------------------------------------------------

export class CityParseError extends Error {
  name = 'CityParseError'
}

function asObj(v: unknown, label: string): Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new CityParseError(`${label} deve ser um objeto.`)
  return v as Record<string, unknown>
}

function asNum(v: unknown, label: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new CityParseError(`${label} deve ser um número.`)
  return v
}

function asRange(v: unknown, label: string, min: number, max: number): number {
  const n = asNum(v, label)
  if (n < min || n > max) throw new CityParseError(`${label} deve estar entre ${min} e ${max}.`)
  return n
}

function asInt(v: unknown, label: string, min: number, max: number): number {
  const n = asRange(v, label, min, max)
  if (!Number.isInteger(n)) throw new CityParseError(`${label} deve ser inteiro.`)
  return n
}

function asStr(v: unknown, label: string, max: number): string {
  if (typeof v !== 'string') throw new CityParseError(`${label} deve ser texto.`)
  if (v.length > max) throw new CityParseError(`${label}: no máximo ${max} caracteres.`)
  return v
}

function asBool(v: unknown, label: string): boolean {
  if (typeof v !== 'boolean') throw new CityParseError(`${label} deve ser booleano.`)
  return v
}

function asEnum<T extends string>(v: unknown, label: string, list: readonly T[]): T {
  if (typeof v !== 'string' || !list.includes(v as T)) throw new CityParseError(`${label} deve ser ${list.join(', ')}.`)
  return v as T
}

export function parseCityRecord(raw: unknown, label = 'city', validMarkerIds?: ReadonlySet<number>): CityRecord {
  const o = asObj(raw, label)
  const markerId = asInt(o.markerId, `${label}.markerId`, 1, 1e9)
  if (validMarkerIds && !validMarkerIds.has(markerId)) {
    throw new CityParseError(`${label}.markerId (${markerId}) aponta para um marcador que não existe.`)
  }
  const seed = asStr(o.seed, `${label}.seed`, CITY_LIMITS.seed)
  if (!seed.length) throw new CityParseError(`${label}.seed não pode ser vazio.`)
  const name = asStr(o.name, `${label}.name`, MAX_NAME_LEN)
  const size = asEnum(o.size, `${label}.size`, CITY_SIZES)
  const culture = asEnum(o.culture, `${label}.culture`, NAME_CULTURES)
  const biomeNum = asInt(o.biome, `${label}.biome`, 0, 32)
  if (!isPaintable(biomeNum)) throw new CityParseError(`${label}.biome inválido.`)
  const hasWall = asBool(o.hasWall, `${label}.hasWall`)
  const hasCitadel = asBool(o.hasCitadel, `${label}.hasCitadel`)
  const hasCoast = asBool(o.hasCoast, `${label}.hasCoast`)
  const coastAngle = asRange(o.coastAngle, `${label}.coastAngle`, -Math.PI * 2, Math.PI * 2)
  const hasRiver = asBool(o.hasRiver, `${label}.hasRiver`)
  const riverAngle = asRange(o.riverAngle, `${label}.riverAngle`, -Math.PI * 2, Math.PI * 2)
  const riverWidth = asEnum(o.riverWidth, `${label}.riverWidth`, CITY_RIVER_WIDTHS)
  if (!Array.isArray(o.roadAngles) || o.roadAngles.length > CITY_LIMITS.roadAngles) {
    throw new CityParseError(`${label}.roadAngles deve ter até ${CITY_LIMITS.roadAngles} ângulos.`)
  }
  const roadAngles = o.roadAngles.map((a, i) => asRange(a, `${label}.roadAngles[${i}]`, -Math.PI * 2, Math.PI * 2))
  const density = asRange(o.density, `${label}.density`, CITY_LIMITS.density[0], CITY_LIMITS.density[1])
  const nextId = asInt(o.nextId, `${label}.nextId`, 1, 1e9)

  const usedIds = new Set<number>()
  const uniqueId = (v: unknown, nameStr: string) => {
    const id = asInt(v, nameStr, 1, nextId - 1)
    if (usedIds.has(id)) throw new CityParseError(`${nameStr}: id ${id} repetido.`)
    usedIds.add(id)
    return id
  }

  if (!Array.isArray(o.iconics) || o.iconics.length > CITY_LIMITS.iconics) {
    throw new CityParseError(`${label}.iconics deve ser uma lista com até ${CITY_LIMITS.iconics} itens.`)
  }
  const iconics: CityIconic[] = o.iconics.map((item, k) => {
    const l = `${label}.iconics[${k}]`
    const r = asObj(item, l)
    const id = uniqueId(r.id, `${l}.id`)
    const kind = asEnum(r.kind, `${l}.kind`, ICONIC_KINDS)
    const iconicName = asStr(r.name, `${l}.name`, MAX_NAME_LEN)
    const notes = asStr(r.notes, `${l}.notes`, MAX_NOTES_LEN)
    const x = r.x === undefined ? undefined : asRange(r.x, `${l}.x`, 0, CITY_WIDTH)
    const y = r.y === undefined ? undefined : asRange(r.y, `${l}.y`, 0, CITY_HEIGHT)
    if ((x === undefined) !== (y === undefined)) {
      throw new CityParseError(`${l}: x e y devem ser informados juntos.`)
    }
    const rotation = r.rotation === undefined ? undefined : asRange(r.rotation, `${l}.rotation`, -360, 360)
    if (r.auto !== undefined && r.auto !== true) throw new CityParseError(`${l}.auto deve ser true ou ausente.`)
    return {
      id,
      kind,
      name: iconicName,
      notes,
      ...(x !== undefined && y !== undefined ? { x, y } : {}),
      ...(rotation !== undefined ? { rotation } : {}),
      ...(r.auto ? { auto: true as const } : {}),
    }
  })

  if (!Array.isArray(o.pois) || o.pois.length > CITY_LIMITS.pois) {
    throw new CityParseError(`${label}.pois deve ser uma lista com até ${CITY_LIMITS.pois} itens.`)
  }
  const pois: CityPoi[] = o.pois.map((item, k) => {
    const l = `${label}.pois[${k}]`
    const r = asObj(item, l)
    const id = uniqueId(r.id, `${l}.id`)
    const kind = asEnum(r.kind, `${l}.kind`, CITY_POI_KINDS)
    const x = asRange(r.x, `${l}.x`, 0, CITY_WIDTH)
    const y = asRange(r.y, `${l}.y`, 0, CITY_HEIGHT)
    const poiName = asStr(r.name, `${l}.name`, MAX_NAME_LEN)
    const notes = asStr(r.notes, `${l}.notes`, MAX_NOTES_LEN)
    if (r.auto !== undefined && r.auto !== true) throw new CityParseError(`${l}.auto deve ser true ou ausente.`)
    return {
      id,
      kind,
      x,
      y,
      name: poiName,
      notes,
      ...(r.auto ? { auto: true as const } : {}),
    }
  })

  const rawDistricts = asObj(o.districtNames ?? {}, `${label}.districtNames`)
  const districtEntries = Object.entries(rawDistricts)
  if (districtEntries.length > CITY_LIMITS.districts) {
    throw new CityParseError(`${label}.districtNames: no máximo ${CITY_LIMITS.districts} nomes.`)
  }
  const districtNames: Record<string, string> = {}
  for (const [k, v] of districtEntries) {
    if (!k.length || k.length > 40) throw new CityParseError(`${label}.districtNames chave inválida.`)
    districtNames[k] = asStr(v, `${label}.districtNames.${k}`, MAX_NAME_LEN)
  }

  return {
    markerId,
    seed,
    name,
    size,
    culture,
    biome: biomeNum,
    hasWall,
    hasCitadel,
    hasCoast,
    coastAngle,
    hasRiver,
    riverAngle,
    riverWidth,
    roadAngles,
    density,
    iconics,
    pois,
    districtNames,
    nextId,
  }
}

export function serializeStandaloneCity(city: CityRecord): string {
  return JSON.stringify({ format: 'fantasy-map-city', version: CITY_VERSION, city }, null, 2)
}

export function parseStandaloneCity(json: string): CityRecord {
  let raw: unknown
  try {
    raw = JSON.parse(json)
  } catch {
    throw new CityParseError('O arquivo de cidade não é um JSON válido.')
  }
  const o = asObj(raw, 'arquivo de cidade')
  if (o.format === 'fantasy-map-city' && o.city) {
    return parseCityRecord(o.city, 'city')
  }
  return parseCityRecord(o, 'city')
}

export interface CityGazetteerInput {
  city: CityRecord
  districts: ReadonlyArray<{ id: string; name: string; kindLabel: string }>
  gates: ReadonlyArray<{ name: string }>
}

/** Generates a Markdown RPG gazetteer for a city (districts, iconic monuments, gates, and POIs). */
export function generateCityGazetteer({ city, districts, gates }: CityGazetteerInput): string {
  const lines: string[] = []
  lines.push(`# ${city.name}`)
  lines.push('')
  const traits: string[] = [CITY_SIZE_NAMES[city.size]]
  if (city.hasWall) traits.push('Murada')
  if (city.hasCitadel) traits.push('Com Cidadela')
  if (city.hasCoast) traits.push('Costeira / Portuária')
  if (city.hasRiver) traits.push('Cortada por Rio')
  lines.push(`**Características:** ${traits.join(' · ')}`)
  lines.push('')

  if (city.iconics.length) {
    lines.push('## Prédios Icônicos e Monumentos')
    lines.push('')
    for (const ic of city.iconics) {
      lines.push(`- **${ic.name}** *(${ICONIC_KIND_NAMES[ic.kind]})*${ic.notes ? ` — ${ic.notes}` : ''}`)
    }
    lines.push('')
  }

  if (districts.length) {
    lines.push('## Bairros e Distritos')
    lines.push('')
    for (const d of districts) {
      lines.push(`- **${d.name}** *(${d.kindLabel})*`)
    }
    lines.push('')
  }

  if (gates.length) {
    lines.push('## Portões')
    lines.push('')
    for (const g of gates) {
      lines.push(`- ${g.name}`)
    }
    lines.push('')
  }

  if (city.pois.length) {
    lines.push('## Locais de Interesse (POIs)')
    lines.push('')
    for (const p of city.pois) {
      lines.push(`- **${p.name}** *(${CITY_POI_KIND_NAMES[p.kind]})*${p.notes ? ` — ${p.notes}` : ''}`)
    }
    lines.push('')
  }

  return lines.join('\n')
}
