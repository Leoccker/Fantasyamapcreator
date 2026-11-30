// Fantasy names from syllables, pure and seeded: the same rng gives the same names.
// Each kingdom can use its own naming culture (distinct onset/vowel/coda and suffix tables).
import { Biome } from './biomes'

export type NameKind = 'state' | 'city' | 'sea'

export const NAME_CULTURES = ['classic', 'nordic', 'elven', 'dwarven', 'desert', 'imperial', 'eastern', 'celtic'] as const
export type NameCulture = (typeof NAME_CULTURES)[number]

export const CULTURE_NAMES: Record<NameCulture, string> = {
  classic: 'Clássica',
  nordic: 'Nórdica',
  elven: 'Élfica',
  dwarven: 'Anã',
  desert: 'Desértica',
  imperial: 'Imperial',
  eastern: 'Oriental',
  celtic: 'Celta',
}

interface CultureTable {
  onsets: readonly string[]
  vowels: readonly string[]
  codas: readonly string[]
  stateSuffix: readonly string[]
  citySuffix: readonly string[]
  seaPrefix: readonly string[]
}

const CULTURES: Record<NameCulture, CultureTable> = {
  classic: {
    onsets: ['', 'b', 'br', 'c', 'd', 'dr', 'f', 'g', 'gr', 'l', 'm', 'n', 'p', 'r', 's', 'st', 't', 'th', 'v', 'z', 'qu', 'ch'],
    vowels: ['a', 'e', 'i', 'o', 'u', 'a', 'e', 'o', 'ae', 'ia', 'ei', 'au'],
    codas: ['', '', '', 'n', 'r', 'l', 's', 'm', 'th', 'nd'],
    stateSuffix: ['ia', 'or', 'andia', 'ar', 'ena', 'oria', 'eth', 'ádia'],
    citySuffix: ['', '', '', 'dor', 'vale', 'mar', 'burgo', 'heim'],
    seaPrefix: ['Mar de', 'Golfo de', 'Baía de', 'Mar de'],
  },
  nordic: {
    onsets: ['b', 'bj', 'd', 'f', 'fj', 'g', 'gr', 'h', 'hj', 'j', 'k', 'kr', 'l', 'm', 'n', 'r', 's', 'sk', 'st', 'sv', 't', 'th', 'v'],
    vowels: ['a', 'e', 'i', 'o', 'u', 'y', 'a', 'o', 'ei', 'au', 'ø'],
    codas: ['', 'r', 'n', 'nd', 'rk', 'ld', 'st', 'm', 'rn', 'k'],
    stateSuffix: ['mark', 'land', 'gard', 'heim', 'rik', 'fjord', 'vald', 'holm'],
    citySuffix: ['', 'vik', 'borg', 'stad', 'heim', 'fjord', 'nes', 'dal'],
    seaPrefix: ['Mar de', 'Fiorde de', 'Estreito de', 'Mar de'],
  },
  elven: {
    onsets: ['', 'al', 'c', 'el', 'f', 'g', 'gl', 'l', 'm', 'n', 'r', 's', 'sil', 't', 'th', 'v', 'y'],
    vowels: ['a', 'e', 'i', 'o', 'a', 'e', 'i', 'ae', 'ia', 'ea', 'ie', 'ui'],
    codas: ['', '', 'l', 'n', 'r', 's', 'th', 'l'],
    stateSuffix: ['lór', 'ien', 'ael', 'ion', 'oria', 'thal', 'mir', 'wen'],
    citySuffix: ['', 'iel', 'dor', 'lond', 'mir', 'wen', 'alas', 'ost'],
    seaPrefix: ['Mar de', 'Baía de', 'Águas de', 'Mar de'],
  },
  dwarven: {
    onsets: ['b', 'br', 'd', 'dr', 'g', 'gr', 'k', 'kh', 'kr', 'm', 'n', 'r', 't', 'th', 'z', 'vr'],
    vowels: ['a', 'o', 'u', 'a', 'o', 'u', 'e', 'i'],
    codas: ['k', 'g', 'm', 'n', 'r', 'z', 'd', 'rn', 'rk', 'm'],
    stateSuffix: ['kaz', 'dum', 'grim', 'hold', 'bar', 'grom', 'del', 'rak'],
    citySuffix: ['', 'dur', 'kaz', 'bar', 'gund', 'kar', 'khaz', 'dorn'],
    seaPrefix: ['Mar de', 'Golfo de', 'Abismo de', 'Mar de'],
  },
  desert: {
    onsets: ['', 'al', 'f', 'h', 'j', 'k', 'kh', 'm', 'n', 'q', 'r', 's', 'sh', 't', 'z'],
    vowels: ['a', 'i', 'u', 'a', 'a', 'i', 'ai', 'au', 'e'],
    codas: ['', 'r', 'n', 'm', 'd', 's', 'sh', 'q', 'l'],
    stateSuffix: ['stan', 'har', 'zar', 'mir', 'esh', 'qar', 'abad', 'ur'],
    citySuffix: ['', 'ash', 'har', 'qir', 'zar', 'mir', 'dun', ' oasis'],
    seaPrefix: ['Mar de', 'Golfo de', 'Estreito de', 'Mar de'],
  },
  imperial: {
    onsets: ['', 'au', 'c', 'cl', 'd', 'f', 'fl', 'l', 'm', 'n', 'p', 'pr', 'r', 's', 't', 'v', 'val'],
    vowels: ['a', 'e', 'i', 'o', 'u', 'a', 'e', 'o', 'ae', 'ia', 'io'],
    codas: ['', '', 'n', 'r', 's', 'l', 'm', 'nt'],
    stateSuffix: ['ia', 'ium', 'orum', 'aria', 'ena', 'ina', 'etia', 'ania'],
    citySuffix: ['', 'um', 'ia', 'polis', 'ona', 'ium', 'entum', 'ora'],
    seaPrefix: ['Mar de', 'Golfo de', 'Baía de', 'Mar de'],
  },
  eastern: {
    onsets: ['', 'ch', 'f', 'h', 'k', 'm', 'n', 'r', 's', 'sh', 't', 'w', 'y', 'z'],
    vowels: ['a', 'e', 'i', 'o', 'u', 'a', 'i', 'o', 'ai', 'ei', 'ou'],
    codas: ['', '', '', '', 'n', 'ng'],
    stateSuffix: ['koku', 'shima', 'yama', 'hara', 'gawa', 'moto', 'to', 'zhou'],
    citySuffix: ['', 'to', 'jo', 'hara', 'mura', 'kawa', 'saki', 'minato'],
    seaPrefix: ['Mar de', 'Baía de', 'Estreito de', 'Mar de'],
  },
  celtic: {
    onsets: ['', 'b', 'br', 'c', 'cr', 'd', 'f', 'g', 'gl', 'gw', 'l', 'm', 'n', 'r', 'rh', 's', 't', 'w'],
    vowels: ['a', 'e', 'i', 'o', 'u', 'y', 'ae', 'ai', 'ei', 'wy'],
    codas: ['', 'n', 'r', 'l', 'ch', 'th', 'd', 's', 'nn'],
    stateSuffix: ['wyn', 'mor', 'dun', 'glen', 'ath', 'och', 'yr', 'cia'],
    citySuffix: ['', 'caer', 'dun', 'more', 'lyn', 'ford', 'loch', 'bridge'],
    seaPrefix: ['Mar de', 'Baía de', 'Canal de', 'Mar de'],
  },
}

const MAX_TRIES = 40
const ROMAN = ['II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X']

/** Suggests a thematic naming culture from a kingdom's dominant biome and mountain fraction. */
export function cultureForGeography(dominantBiome: Biome, mountainShare: number): NameCulture {
  if (mountainShare >= 0.35) return 'dwarven'
  switch (dominantBiome) {
    case Biome.Snow:
    case Biome.Tundra:
    case Biome.Taiga:
    case Biome.CrystalField:
      return 'nordic'
    case Biome.MagicForest:
    case Biome.Forest:
      return 'elven'
    case Biome.Desert:
    case Biome.CursedLand:
      return 'desert'
    case Biome.Swamp:
    case Biome.MushroomForest:
      return 'celtic'
    default:
      return 'imperial'
  }
}

/**
 * Returns a function that makes names of a kind (optionally for a specific culture), never repeating
 * one it gave or one in `taken` (case-insensitive). After MAX_TRIES clashes it appends a numeral,
 * so it never loops forever.
 */
export function makeNamer(
  rng: () => number,
  taken: Iterable<string> = [],
  defaultCulture: NameCulture = 'classic',
): (kind: NameKind, culture?: NameCulture) => string {
  const used = new Set([...taken].map((t) => t.toLowerCase()))
  const pick = <T,>(a: readonly T[]) => a[Math.floor(rng() * a.length)]
  const word = (t: CultureTable, syllables: number) => {
    let w = ''
    for (let k = 0; k < syllables; k++) w += pick(t.onsets) + pick(t.vowels) + (k === syllables - 1 ? pick(t.codas) : '')
    return w.charAt(0).toUpperCase() + w.slice(1)
  }
  const make = (kind: NameKind, culture: NameCulture) => {
    const t = CULTURES[culture] ?? CULTURES.classic
    if (kind === 'state') return word(t, 2) + pick(t.stateSuffix)
    if (kind === 'sea') return `${pick(t.seaPrefix)} ${word(t, 2)}`
    return word(t, 2 + Math.floor(rng() * 2)) + pick(t.citySuffix).trim()
  }
  return (kind, culture = defaultCulture) => {
    let name = make(kind, culture)
    for (let t = 0; used.has(name.toLowerCase()) && t < MAX_TRIES; t++) name = make(kind, culture)
    for (let k = 0; used.has(name.toLowerCase()); k++) name = `${name.replace(/ [IVX]+$/, '')} ${ROMAN[k] ?? k + 2}`
    used.add(name.toLowerCase())
    return name
  }
}
