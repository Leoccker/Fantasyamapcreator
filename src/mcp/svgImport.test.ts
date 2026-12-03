import { describe, expect, it } from 'vitest'
import { ImportMapError, svgSizeFrom } from '../core/importMask'
import { assertSafeSvg, blitUnpremultipliedRgba, MAX_SVG_BYTES, rasterizeSvgMask } from './svgImport'

describe('svgSizeFrom', () => {
  it('prefere viewBox quando presente e recorre a width/height em px', () => {
    expect(svgSizeFrom((a) => ({ viewBox: '0 0 400 300', width: '100', height: '100' }[a] ?? null))).toEqual({ w: 400, h: 300 })
    expect(svgSizeFrom((a) => ({ width: '640px', height: '480px' }[a] ?? null))).toEqual({ w: 640, h: 480 })
    expect(svgSizeFrom((a) => ({ width: '50%', height: '50%' }[a] ?? null))).toBeNull()
  })
})

describe('assertSafeSvg', () => {
  it.each([
    ['vazio', '   '],
    ['<image href="/etc/passwd">', '<svg viewBox="0 0 100 100"><image href="/etc/passwd" width="100" height="100"/></svg>'],
    ['<svg:image>', '<svg viewBox="0 0 100 100"><svg:image xlink:href="/etc/passwd"/></svg>'],
    ['prefixo XML com ponto (<p.q:image x.l:href>)', '<svg xmlns="http://www.w3.org/2000/svg" xmlns:p.q="http://www.w3.org/2000/svg" xmlns:x.l="http://www.w3.org/1999/xlink" viewBox="0 0 10 10"><p.q:image x.l:href="/etc/passwd" width="10" height="10"/></svg>'],
    ['prefixo XML não-ASCII (<é:image é:href>)', '<svg xmlns="http://www.w3.org/2000/svg" xmlns:é="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><é:image é:href="/etc/passwd" width="10" height="10"/></svg>'],
    ['x.l:href externo em <use>', '<svg xmlns="http://www.w3.org/2000/svg" xmlns:x.l="http://www.w3.org/1999/xlink" viewBox="0 0 10 10"><use x.l:href="file:///etc/passwd"/></svg>'],
    ['<feImage>', '<svg viewBox="0 0 100 100"><filter id="f"><feImage href="/etc/passwd"/></filter></svg>'],
    ['<foreignObject>', '<svg viewBox="0 0 100 100"><foreignObject width="10" height="10"><div/></foreignObject></svg>'],
    ['<script>', '<svg viewBox="0 0 100 100"><script>alert(1)</script></svg>'],
    ['<!DOCTYPE>', '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://evil"><svg viewBox="0 0 10 10"/>'],
    ['<!ENTITY>', '<!ENTITY xxe SYSTEM "file:///etc/passwd"><svg viewBox="0 0 10 10"/>'],
    ['href="file:///etc/passwd"', '<svg viewBox="0 0 100 100"><use href="file:///etc/passwd"/></svg>'],
    ['xlink:href externo', '<svg viewBox="0 0 100 100"><use xlink:href="https://evil.test/x.svg#a"/></svg>'],
    ['href data:', '<svg viewBox="0 0 100 100"><use href="data:image/png;base64,AAAA"/></svg>'],
    ['url(http://...)', '<svg viewBox="0 0 100 100"><rect fill="url(http://evil.test/bg.png)" width="10" height="10"/></svg>'],
    ['url("file:///...")', '<svg viewBox="0 0 100 100"><rect fill=\'url("file:///etc/passwd")\' width="10" height="10"/></svg>'],
    ['@import', '<svg viewBox="0 0 100 100"><style>@import url("https://evil.test/a.css");</style></svg>'],
  ])('rejeita %s com ImportMapError', (_, svg) => {
    expect(() => assertSafeSvg(svg)).toThrow(ImportMapError)
  })

  it('rejeita SVG maior que 5 MB', () => {
    const huge = `<svg viewBox="0 0 10 10">${' '.repeat(MAX_SVG_BYTES)}</svg>`
    expect(() => assertSafeSvg(huge)).toThrow(ImportMapError)
  })

  it('aceita referências internas #id em href e url(...)', () => {
    const safe = `
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
        <defs>
          <linearGradient id="g"><stop offset="0%" stop-color="#000"/><stop offset="100%" stop-color="#222"/></linearGradient>
          <circle id="c" cx="50" cy="50" r="30"/>
        </defs>
        <use href="#c" fill="url(#g)"/>
        <use xlink:href="#c" fill='url("#g")'/>
      </svg>
    `
    expect(() => assertSafeSvg(safe)).not.toThrow()
  })
})

describe('blitUnpremultipliedRgba', () => {
  it('desfaz premultiplicação de pixels parcialmente transparentes e preserva alpha 0 e 255', () => {
    // 3x1 source: [alpha=0], [alpha=128 premultiplied (128, 64, 32)], [alpha=255 (10, 20, 30)]
    const src = new Uint8Array([
      99, 99, 99, 0,
      128, 64, 32, 128,
      10, 20, 30, 255,
    ])
    const dst = new Uint8ClampedArray(5 * 3 * 4)
    blitUnpremultipliedRgba(src, 3, 1, dst, 5, 3, 1, 1)

    const px = (x: number, y: number) => {
      const i = (y * 5 + x) * 4
      return [dst[i], dst[i + 1], dst[i + 2], dst[i + 3]]
    }
    expect(px(1, 1)).toEqual([0, 0, 0, 0])
    expect(px(2, 1)).toEqual([255, 128, 64, 128])
    expect(px(3, 1)).toEqual([10, 20, 30, 255])
    expect(px(0, 0)).toEqual([0, 0, 0, 0])
  })
})

describe('rasterizeSvgMask', () => {
  const landAt = (mask: ReturnType<typeof rasterizeSvgMask>, u: number, v: number) => {
    const { gw, draw } = mask.layout
    return mask.land[Math.floor(draw.y + v * draw.h) * gw + Math.floor(draw.x + u * draw.w)]
  }

  it('rasteriza desenho preto em fundo transparente virando terra no centro e mar nas bordas', () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100">
      <circle cx="100" cy="50" r="30" fill="#000000"/>
    </svg>`
    const mask = rasterizeSvgMask(svg, 600)
    expect(mask.layout.width).toBe(600)
    expect(mask.land[0]).toBe(0) // sea margin
    expect(landAt(mask, 0.5, 0.5)).toBe(1)
    expect(landAt(mask, 0.05, 0.05)).toBe(0)
  })

  it('lida corretamente com transparência parcial (desfazendo premultiplicação)', () => {
    // Solid white background with a semi-transparent white disc on top would falsely darken if premultiplied RGB
    // were fed directly into landFromRgba; with un-premultiplication it stays white (no dark contrast -> throws no land).
    const faintWhiteOnWhite = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200">
      <rect width="200" height="200" fill="#ffffff" fill-opacity="0.99"/>
      <circle cx="100" cy="100" r="50" fill="#ffffff" fill-opacity="0.5"/>
    </svg>`
    expect(() => rasterizeSvgMask(faintWhiteOnWhite, 400)).toThrow(ImportMapError)

    // Transparent background: fill-opacity 0.7 (alpha ~178 >= 128) becomes land, 0.2 (alpha ~51 < 128) stays sea.
    const partialAlpha = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100">
      <rect x="20" y="20" width="60" height="60" fill="#112233" fill-opacity="0.7"/>
      <rect x="120" y="20" width="60" height="60" fill="#112233" fill-opacity="0.2"/>
    </svg>`
    const mask = rasterizeSvgMask(partialAlpha, 400)
    expect(landAt(mask, 0.25, 0.5)).toBe(1)
    expect(landAt(mask, 0.75, 0.5)).toBe(0)
  })
})
