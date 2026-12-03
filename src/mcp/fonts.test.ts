import { existsSync, statSync } from 'node:fs'
import { Resvg } from '@resvg/resvg-js'
import { describe, expect, it } from 'vitest'
import { mapFontFaceCss, mapFontFiles } from './fonts'

describe('headless map fonts', () => {
  it('provides memoized TTF/OTF font files that Resvg renders without system fonts', () => {
    const files = mapFontFiles()
    expect(files).toHaveLength(2)
    expect(mapFontFiles()).toBe(files)
    for (const file of files) {
      expect(existsSync(file)).toBe(true)
      expect(statSync(file).size).toBeGreaterThan(10_000)
    }

    const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="320" height="80" viewBox="0 0 320 80">
  <text x="16" y="42" font-family="IM Fell English" font-size="28" fill="#1a1209">Reino de Eldoria</text>
  <text x="16" y="70" font-family="IM Fell English" font-style="italic" font-size="22" fill="#1a1209">Mar das Brumas</text>
</svg>`

    const rendered = new Resvg(svg, {
      font: {
        fontFiles: files,
        loadSystemFonts: false,
      },
    }).render()

    const pixels = rendered.pixels
    let nonEmptyPixels = 0
    for (let i = 3; i < pixels.length; i += 4) {
      if (pixels[i] > 0) nonEmptyPixels++
    }
    expect(nonEmptyPixels).toBeGreaterThan(200)

    // Sanity check: without fontFiles and without system fonts, Resvg renders 0 glyph pixels.
    const empty = new Resvg(svg, {
      font: {
        fontFiles: [],
        loadSystemFonts: false,
      },
    }).render()
    const emptyBuf = empty.pixels
    let emptyPixels = 0
    for (let i = 3; i < emptyBuf.length; i += 4) {
      if (emptyBuf[i] > 0) emptyPixels++
    }
    expect(emptyPixels).toBe(0)
  })

  it('builds memoized @font-face CSS with normal and italic WOFF2 data URLs', () => {
    const css = mapFontFaceCss()
    expect(mapFontFaceCss()).toBe(css)
    expect(css).toContain("font-family:'IM Fell English'")
    expect(css).toContain('font-style:normal')
    expect(css).toContain('font-style:italic')
    expect(css).toContain('data:font/woff2;base64,')
    expect(css.length).toBeGreaterThan(50_000)
  })
})
