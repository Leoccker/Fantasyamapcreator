// Headless font loader for IM Fell English (@fontsource/im-fell-english):
// - mapFontFiles(): decodes bundled WOFF 1.0 normal+italic to temporary TTF/OTF files for @resvg/resvg-js.
// - mapFontFaceCss(): returns inline @font-face CSS with WOFF2 base64 for exported standalone SVGs.
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { woffToSfnt } from './woff'

const FONT_STYLES = ['normal', 'italic'] as const
const OTTO_FLAVOR = 0x4f54544f // 'OTTO'

let cachedFontFiles: string[] | null = null
let cachedFontFaceCss: string | null = null

function resolveFontFilesDir(): string {
  const req = createRequire(import.meta.url)
  let pkgEntry: string
  try {
    pkgEntry = req.resolve('@fontsource/im-fell-english')
  } catch {
    pkgEntry = req.resolve('@fontsource/im-fell-english/package.json')
  }
  return path.join(path.dirname(pkgEntry), 'files')
}

/**
 * Returns local TTF/OTF paths for IM Fell English (normal + italic), memoized per process.
 * Falls back to `[]` with a warning on `stderr` if fonts cannot be prepared.
 */
export function mapFontFiles(): string[] {
  if (cachedFontFiles !== null) return cachedFontFiles

  let tmpDir: string | null = null
  try {
    const filesDir = resolveFontFilesDir()
    const decoded = FONT_STYLES.map((style) => {
      const woff = readFileSync(path.join(filesDir, `im-fell-english-latin-400-${style}.woff`))
      const sfnt = woffToSfnt(woff)
      const ext = sfnt.readUInt32BE(0) === OTTO_FLAVOR ? 'otf' : 'ttf'
      return { filename: `im-fell-english-latin-400-${style}.${ext}`, sfnt }
    })

    tmpDir = mkdtempSync(path.join(os.tmpdir(), 'fmc-fonts-'))
    chmodSync(tmpDir, 0o700)

    const paths: string[] = []
    for (const item of decoded) {
      const filePath = path.join(tmpDir, item.filename)
      writeFileSync(filePath, item.sfnt, { mode: 0o600 })
      paths.push(filePath)
    }

    const dirToClean = tmpDir
    process.once('exit', () => {
      try {
        rmSync(dirToClean, { recursive: true, force: true })
      } catch {
        // ignore cleanup errors at process exit
      }
    })

    cachedFontFiles = paths
    return cachedFontFiles
  } catch (err) {
    if (tmpDir) {
      try {
        rmSync(tmpDir, { recursive: true, force: true })
      } catch {
        // ignore
      }
    }
    const msg = err instanceof Error ? err.message : String(err)
    process.stderr.write(`[fantasy-map-creator] aviso: falha ao carregar fontes IM Fell English: ${msg}\n`)
    cachedFontFiles = []
    return cachedFontFiles
  }
}

/**
 * Returns `@font-face` CSS embedding IM Fell English (normal + italic) as base64 WOFF2, memoized per process.
 * Returns `''` on failure (logging to `stderr`).
 */
export function mapFontFaceCss(): string {
  if (cachedFontFaceCss !== null) return cachedFontFaceCss

  try {
    const filesDir = resolveFontFilesDir()
    const rules = FONT_STYLES.map((style) => {
      const woff2 = readFileSync(path.join(filesDir, `im-fell-english-latin-400-${style}.woff2`))
      const b64 = woff2.toString('base64')
      return `@font-face{font-family:'IM Fell English';font-style:${style};font-weight:400;src:url(data:font/woff2;base64,${b64}) format('woff2')}`
    })
    cachedFontFaceCss = rules.join('')
    return cachedFontFaceCss
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    process.stderr.write(`[fantasy-map-creator] aviso: falha ao gerar @font-face de IM Fell English: ${msg}\n`)
    cachedFontFaceCss = ''
    return cachedFontFaceCss
  }
}
