// Pure WOFF 1.0 -> SFNT (TTF/OTF) decoder in memory using node:zlib.
// Needed because @resvg/resvg-js 2.6.2 loads .ttf/.otf via fontFiles and ignores .woff/.woff2.
import { inflateSync } from 'node:zlib'

const WOFF_SIGNATURE = 0x774f4646 // 'wOFF'
const WOFF_HEADER_SIZE = 44
const WOFF_ENTRY_SIZE = 20
const SFNT_HEADER_SIZE = 12
const SFNT_ENTRY_SIZE = 16

interface DecodedTable {
  tag: Buffer
  tagUint: number
  origChecksum: number
  origLength: number
  data: Buffer
}

/** Converts a WOFF 1.0 buffer into an uncompressed SFNT (TTF/OTF) buffer. */
export function woffToSfnt(woff: Buffer): Buffer {
  if (woff.length < WOFF_HEADER_SIZE) {
    throw new Error('WOFF inválido: buffer menor que o cabeçalho mínimo de 44 bytes.')
  }
  const signature = woff.readUInt32BE(0)
  if (signature !== WOFF_SIGNATURE) {
    throw new Error(`WOFF inválido: assinatura esperada 'wOFF' (0x774f4646), obtida 0x${signature.toString(16)}.`)
  }
  const flavor = woff.readUInt32BE(4)
  const numTables = woff.readUInt16BE(12)
  if (numTables === 0) {
    throw new Error('WOFF inválido: numTables deve ser maior que zero.')
  }
  const dirEnd = WOFF_HEADER_SIZE + numTables * WOFF_ENTRY_SIZE
  if (dirEnd > woff.length) {
    throw new Error('WOFF inválido: diretório de tabelas ultrapassa o tamanho do buffer.')
  }

  const tables: DecodedTable[] = []
  for (let i = 0; i < numTables; i++) {
    const pos = WOFF_HEADER_SIZE + i * WOFF_ENTRY_SIZE
    const tag = woff.subarray(pos, pos + 4)
    const tagUint = woff.readUInt32BE(pos)
    const offset = woff.readUInt32BE(pos + 4)
    const compLength = woff.readUInt32BE(pos + 8)
    const origLength = woff.readUInt32BE(pos + 12)
    const origChecksum = woff.readUInt32BE(pos + 16)

    if (compLength > origLength) {
      throw new Error(`WOFF inválido: tabela '${tag.toString('ascii')}' tem compLength (${compLength}) > origLength (${origLength}).`)
    }
    if (offset + compLength > woff.length) {
      throw new Error(`WOFF inválido: tabela '${tag.toString('ascii')}' ultrapassa o fim do buffer.`)
    }

    const raw = woff.subarray(offset, offset + compLength)
    const data = compLength < origLength ? inflateSync(raw) : raw
    if (data.length !== origLength) {
      throw new Error(
        `WOFF inválido: tabela '${tag.toString('ascii')}' descomprimiu para ${data.length} bytes (esperado ${origLength}).`,
      )
    }
    tables.push({ tag, tagUint, origChecksum, origLength, data })
  }

  tables.sort((a, b) => a.tagUint - b.tagUint)

  let maxPow2 = 1
  let entrySelector = 0
  while (maxPow2 * 2 <= numTables) {
    maxPow2 *= 2
    entrySelector++
  }
  const searchRange = maxPow2 * 16
  const rangeShift = numTables * 16 - searchRange

  const sfntDirEnd = SFNT_HEADER_SIZE + numTables * SFNT_ENTRY_SIZE
  let totalSize = sfntDirEnd
  for (const t of tables) {
    totalSize += (t.data.length + 3) & ~3
  }

  const out = Buffer.alloc(totalSize)
  out.writeUInt32BE(flavor, 0)
  out.writeUInt16BE(numTables, 4)
  out.writeUInt16BE(searchRange, 6)
  out.writeUInt16BE(entrySelector, 8)
  out.writeUInt16BE(rangeShift, 10)

  let dataOffset = sfntDirEnd
  for (let i = 0; i < tables.length; i++) {
    const t = tables[i]
    const rec = SFNT_HEADER_SIZE + i * SFNT_ENTRY_SIZE
    t.tag.copy(out, rec)
    out.writeUInt32BE(t.origChecksum, rec + 4)
    out.writeUInt32BE(dataOffset, rec + 8)
    out.writeUInt32BE(t.origLength, rec + 12)
    t.data.copy(out, dataOffset)
    dataOffset += (t.data.length + 3) & ~3
  }

  return out
}
