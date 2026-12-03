import { Resvg } from '@resvg/resvg-js'
import { describe, expect, it } from 'vitest'
import { ICON_PX, isIconSrc } from '../core/icons'
import { MAX_ICON_BYTES, normalizeIconToPng } from './iconNormalize'

function makeTestPng(width: number, height: number, fill = '#c0392b'): Buffer {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="${fill}"/></svg>`
  return Buffer.from(new Resvg(svg, { font: { loadSystemFonts: false } }).render().asPng())
}

describe('normalizeIconToPng', () => {
  it('normaliza um PNG 200x100 para data URL PNG 64x64 válido em isIconSrc', () => {
    const raw = makeTestPng(200, 100)
    const src = normalizeIconToPng(raw)
    expect(isIconSrc(src)).toBe(true)
    expect(src.startsWith('data:image/png;base64,')).toBe(true)

    const outBuf = Buffer.from(src.slice('data:image/png;base64,'.length), 'base64')
    // PNG IHDR width and height sit at big-endian uint32 offsets 16 and 20.
    expect(outBuf.readUInt32BE(16)).toBe(ICON_PX)
    expect(outBuf.readUInt32BE(20)).toBe(ICON_PX)
  })

  it('rejeita WebP com erro explícito mencionando resvg 2.6.2', () => {
    const fakeWebp = Buffer.from('RIFF\x24\x00\x00\x00WEBPVP8 \x18\x00\x00\x00', 'binary')
    expect(() => normalizeIconToPng(fakeWebp)).toThrow(/WebP.*resvg 2\.6\.2/i)
  })

  it('rejeita SVG com erro explícito', () => {
    const svgBuf = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><circle cx="32" cy="32" r="20"/></svg>', 'utf8')
    expect(() => normalizeIconToPng(svgBuf)).toThrow(/PNG, JPEG e GIF/i)
  })

  it('rejeita buffer corrompido, vazio ou acima do limite', () => {
    const corruptPng = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('not-a-valid-ihdr')])
    expect(() => normalizeIconToPng(corruptPng)).toThrow(/vazia ou corrompida|decodificar/i)
    expect(() => normalizeIconToPng(Buffer.alloc(0))).toThrow(/vazio/i)
    expect(() => normalizeIconToPng(Buffer.alloc(MAX_ICON_BYTES + 1))).toThrow(/5 MB/i)
  })
})
