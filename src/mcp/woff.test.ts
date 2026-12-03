import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { woffToSfnt } from './woff'

const VALID_FLAVORS = new Set([0x00010000, 0x4f54544f]) // TrueType or CFF ('OTTO')

function fontFilesDir(): string {
  const req = createRequire(import.meta.url)
  return path.join(path.dirname(req.resolve('@fontsource/im-fell-english')), 'files')
}

describe('woffToSfnt', () => {
  it('converts real @fontsource/im-fell-english WOFF 1.0 files into valid SFNT buffers', () => {
    const dir = fontFilesDir()
    for (const style of ['normal', 'italic'] as const) {
      const woff = readFileSync(path.join(dir, `im-fell-english-latin-400-${style}.woff`))
      const expectedNumTables = woff.readUInt16BE(12)

      const sfnt = woffToSfnt(woff)
      const flavor = sfnt.readUInt32BE(0)
      const numTables = sfnt.readUInt16BE(4)
      const searchRange = sfnt.readUInt16BE(6)
      const entrySelector = sfnt.readUInt16BE(8)
      const rangeShift = sfnt.readUInt16BE(10)

      expect(VALID_FLAVORS.has(flavor)).toBe(true)
      expect(numTables).toBe(expectedNumTables)
      expect(numTables).toBeGreaterThan(0)
      expect(searchRange).toBe((1 << entrySelector) * 16)
      expect(rangeShift).toBe(numTables * 16 - searchRange)
      expect(sfnt.length % 4).toBe(0)

      // Every table record must point inside the SFNT buffer on a 4-byte boundary.
      for (let i = 0; i < numTables; i++) {
        const rec = 12 + i * 16
        const offset = sfnt.readUInt32BE(rec + 8)
        const length = sfnt.readUInt32BE(rec + 12)
        expect(offset % 4).toBe(0)
        expect(offset + length).toBeLessThanOrEqual(sfnt.length)
      }
    }
  })

  it('rejects invalid or truncated WOFF buffers', () => {
    expect(() => woffToSfnt(Buffer.alloc(10))).toThrow(/44 bytes/)

    const badSig = Buffer.alloc(64)
    badSig.write('NOPE', 0, 'ascii')
    expect(() => woffToSfnt(badSig)).toThrow(/wOFF/)

    const zeroTables = Buffer.alloc(44)
    zeroTables.write('wOFF', 0, 'ascii')
    zeroTables.writeUInt32BE(0x00010000, 4)
    zeroTables.writeUInt16BE(0, 12)
    expect(() => woffToSfnt(zeroTables)).toThrow(/numTables/)

    const truncatedDir = Buffer.alloc(44 + 10)
    truncatedDir.write('wOFF', 0, 'ascii')
    truncatedDir.writeUInt32BE(0x00010000, 4)
    truncatedDir.writeUInt16BE(1, 12)
    expect(() => woffToSfnt(truncatedDir)).toThrow(/diretório/)

    const badLengths = Buffer.alloc(44 + 20)
    badLengths.write('wOFF', 0, 'ascii')
    badLengths.writeUInt32BE(0x00010000, 4)
    badLengths.writeUInt16BE(1, 12)
    badLengths.write('head', 44, 'ascii')
    badLengths.writeUInt32BE(64, 48) // offset
    badLengths.writeUInt32BE(20, 52) // compLength > origLength
    badLengths.writeUInt32BE(10, 56) // origLength
    expect(() => woffToSfnt(badLengths)).toThrow(/compLength/)

    const outOfBounds = Buffer.alloc(44 + 20)
    outOfBounds.write('wOFF', 0, 'ascii')
    outOfBounds.writeUInt32BE(0x00010000, 4)
    outOfBounds.writeUInt16BE(1, 12)
    outOfBounds.write('head', 44, 'ascii')
    outOfBounds.writeUInt32BE(100, 48) // past buffer end
    outOfBounds.writeUInt32BE(4, 52)
    outOfBounds.writeUInt32BE(4, 56)
    expect(() => woffToSfnt(outOfBounds)).toThrow(/ultrapassa/)
  })
})
