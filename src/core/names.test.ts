import { describe, expect, it } from 'vitest'
import { Biome } from './biomes'
import { MARKER_KINDS } from './icons'
import { cultureForGeography, makeNamer, makePlaceNamer, NAME_CULTURES } from './names'
import { rngFor } from './rng'

describe('nomes', () => {
  it('mesma seed dá os mesmos nomes', () => {
    const a = makeNamer(rngFor('x', 'n'))
    const b = makeNamer(rngFor('x', 'n'))
    for (const k of ['state', 'city', 'sea', 'city'] as const) expect(a(k)).toBe(b(k))
  })

  it('300 nomes de cada tipo, todos diferentes e não vazios', () => {
    const name = makeNamer(rngFor('y', 'n'))
    for (const k of ['state', 'city', 'sea'] as const) {
      const got = Array.from({ length: 300 }, () => name(k))
      expect(new Set(got.map((g) => g.toLowerCase())).size).toBe(300)
      expect(got.every((g) => g.trim().length > 1)).toBe(true)
    }
  })

  it('nunca repete um nome já usado, sem diferenciar maiúsculas', () => {
    const first = makeNamer(rngFor('z', 'n'))('city')
    const again = makeNamer(rngFor('z', 'n'), [first.toUpperCase()])('city')
    expect(again.toLowerCase()).not.toBe(first.toLowerCase())
  })

  it('cada cultura gera nomes determinísticos, válidos e distintos entre culturas', () => {
    const samples = new Set<string>()
    for (const culture of NAME_CULTURES) {
      const a = makeNamer(rngFor('cult', culture), [], culture)
      const b = makeNamer(rngFor('cult', culture), [], culture)
      const stateName = a('state')
      expect(stateName).toBe(b('state'))
      expect(stateName.trim().length).toBeGreaterThan(2)
      expect(a('city').trim().length).toBeGreaterThan(2)
      expect(a('sea').trim().length).toBeGreaterThan(4)
      samples.add(stateName)
    }
    expect(samples.size).toBe(NAME_CULTURES.length)
  })

  it('escolhe cultura coerente com a geografia do reino', () => {
    expect(cultureForGeography(Biome.Snow, 0.1)).toBe('nordic')
    expect(cultureForGeography(Biome.Forest, 0.1)).toBe('elven')
    expect(cultureForGeography(Biome.Desert, 0.1)).toBe('desert')
    expect(cultureForGeography(Biome.Grassland, 0.5)).toBe('dwarven')
    expect(cultureForGeography(Biome.Swamp, 0.1)).toBe('celtic')
  })

  it('makePlaceNamer gera nomes temáticos determinísticos e únicos para todos os tipos e culturas', () => {
    const a = makePlaceNamer(rngFor('places-name', 'test'))
    const b = makePlaceNamer(rngFor('places-name', 'test'))
    const seen = new Set<string>()
    for (const kind of MARKER_KINDS) {
      for (const culture of NAME_CULTURES) {
        const na = a(kind, culture)
        const nb = b(kind, culture)
        expect(na).toBe(nb)
        expect(na.trim().length).toBeGreaterThan(2)
        expect(na.length).toBeLessThanOrEqual(120)
        expect(seen.has(na.toLowerCase())).toBe(false)
        seen.add(na.toLowerCase())
      }
    }
  })
})
