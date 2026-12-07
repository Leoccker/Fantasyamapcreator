import { describe, expect, it } from 'vitest'
import { LAND_BIOMES } from '../core/biomes'
import { THEMES } from '../core/settings'
import { PALETTES, toGray } from './palette'
import { RGBA_RE } from './svgContext'

function collectStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') {
    out.push(value)
  } else if (value && typeof value === 'object') {
    for (const v of Object.values(value)) collectStrings(v, out)
  }
  return out
}

const isGrayHex = (hex: string) => {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/.exec(hex)
  return m !== null && m[1] === m[2] && m[2] === m[3]
}

describe('palette', () => {
  it('toGray converts #rrggbb into a neutral grayscale hex (r = g = b)', () => {
    const g = toGray('#b5523b')
    expect(isGrayHex(g)).toBe(true)
    expect(g).toBe('#6d6d6d')
    expect(toGray('#ffffff')).toBe('#ffffff')
    expect(toGray('#000000')).toBe('#000000')
  })

  it('all biomes in PALETTES.print.biomes are grayscale', () => {
    for (const b of LAND_BIOMES) {
      expect(isGrayHex(PALETTES.print.biomes[b])).toBe(true)
    }
  })

  it('every rgba() string in every palette matches the SvgContext regex', () => {
    for (const theme of THEMES) {
      const strings = collectStrings(PALETTES[theme])
      const rgbaStrings = strings.filter((s) => s.includes('rgba('))
      expect(rgbaStrings.length).toBeGreaterThan(0)
      for (const color of rgbaStrings) {
        expect(color, `${theme}: ${color}`).toMatch(RGBA_RE)
      }
    }
  })
})
