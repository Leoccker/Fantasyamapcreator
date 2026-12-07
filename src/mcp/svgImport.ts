// Safe headless SVG-to-LandMask rasterizer for MCP (Node + @resvg/resvg-js).
// Fail-closed security checks run before resvg ever sees the XML to block local file reads and external loads.
import { Resvg } from '@resvg/resvg-js'
import { ImportMapError, landFromRgba, maskLayout, svgSizeFrom, type LandMask } from '../core/importMask'

export const MAX_SVG_BYTES = 5_000_000

const FORBIDDEN_DOCTYPE_RE = /<!DOCTYPE|<!ENTITY/i
const FORBIDDEN_TAG_RE = /<\s*(?:[^\s<>/:]+:)?(?:image|feImage|foreignObject|script)(?=[\s/>])/i
const HREF_ATTR_RE = /(?:^|[\s<"'/])(?:[^\s<>/:="']+:)?href\s*=/gi
const URL_CALL_RE = /url\s*\(/gi
const CSS_IMPORT_RE = /@import/i

/** Validates an SVG string with fail-closed rules before handing it to resvg. Throws ImportMapError on violation. */
export function assertSafeSvg(text: string): void {
  if (!text || !text.trim()) throw new ImportMapError('O SVG está vazio.')
  if (Buffer.byteLength(text, 'utf8') > MAX_SVG_BYTES) throw new ImportMapError('SVG grande demais (máx. 5 MB).')
  if (FORBIDDEN_DOCTYPE_RE.test(text)) {
    throw new ImportMapError('SVG contém declarações DOCTYPE/ENTITY, não permitidas por segurança.')
  }
  if (FORBIDDEN_TAG_RE.test(text)) {
    throw new ImportMapError('SVG contém elemento proibido (image, feImage, foreignObject ou script).')
  }
  for (const m of text.matchAll(HREF_ATTR_RE)) {
    const rest = text.slice(m.index! + m[0].length)
    if (!/^\s*(?:"#|'#)/.test(rest)) {
      throw new ImportMapError('SVG contém atributo href não interno (apenas referências #id são permitidas).')
    }
  }
  for (const m of text.matchAll(URL_CALL_RE)) {
    const rest = text.slice(m.index! + m[0].length)
    if (!/^\s*(?:"#|'#|#)/.test(rest)) {
      throw new ImportMapError('SVG contém url(...) externo (apenas referências #id são permitidas).')
    }
  }
  if (CSS_IMPORT_RE.test(text)) {
    throw new ImportMapError('SVG contém @import em CSS, não permitido por segurança.')
  }
}

interface RootSvgTag {
  start: number
  end: number
  attrs: string
  selfClosing: boolean
}

/** Finds the root <svg ...> opening tag, skipping BOM, XML prolog, comments, and whitespace. */
function findRootSvgTag(text: string): RootSvgTag | null {
  let i = text.startsWith('\uFEFF') ? 1 : 0
  while (i < text.length) {
    const ws = /^\s+/.exec(text.slice(i))
    if (ws) {
      i += ws[0].length
      continue
    }
    if (text.startsWith('<?', i)) {
      const end = text.indexOf('?>', i + 2)
      if (end === -1) return null
      i = end + 2
      continue
    }
    if (text.startsWith('<!--', i)) {
      const end = text.indexOf('-->', i + 4)
      if (end === -1) return null
      i = end + 3
      continue
    }
    break
  }
  const match = /^<svg\b((?:"[^"]*"|'[^']*'|[^>"'])*)>/i.exec(text.slice(i))
  if (!match) return null
  const rawAttrs = match[1]
  const selfClosing = /\/\s*$/.test(rawAttrs)
  const attrs = selfClosing ? rawAttrs.replace(/\/\s*$/, '') : rawAttrs
  return { start: i, end: i + match[0].length, attrs, selfClosing }
}

function getSvgAttr(attrs: string, name: string): string | null {
  const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i')
  const m = re.exec(attrs)
  return m ? (m[1] ?? m[2] ?? null) : null
}

function rewriteSvgRoot(text: string, tag: RootSvgTag, size: { w: number; h: number }, drawW: number, drawH: number): string {
  const stripped = tag.attrs.replace(/(^|\s)(?:width|height)\s*=\s*(?:"[^"]*"|'[^']*')/gi, '$1').trimEnd()
  const hasViewBox = getSvgAttr(stripped, 'viewBox') !== null
  const extra = `${hasViewBox ? '' : ` viewBox="0 0 ${size.w} ${size.h}"`} width="${drawW}" height="${drawH}"`
  const rebuilt = `<svg${stripped}${extra}${tag.selfClosing ? '/>' : '>'}`
  return text.slice(0, tag.start) + rebuilt + text.slice(tag.end)
}

/**
 * Un-premultiplies premultiplied RGBA pixels from resvg into a straight-RGBA buffer at (drawX, drawY).
 * Exported for direct testing of alpha un-premultiplication behavior.
 */
export function blitUnpremultipliedRgba(
  srcPixels: ArrayLike<number>,
  srcW: number,
  srcH: number,
  dstRgba: Uint8ClampedArray,
  dstW: number,
  dstH: number,
  drawX: number,
  drawY: number,
): void {
  const copyW = Math.min(srcW, Math.max(0, dstW - drawX))
  const copyH = Math.min(srcH, Math.max(0, dstH - drawY))
  for (let y = 0; y < copyH; y++) {
    const srcRow = y * srcW * 4
    const dstRow = ((drawY + y) * dstW + drawX) * 4
    for (let x = 0; x < copyW; x++) {
      const sp = srcRow + x * 4
      const a = srcPixels[sp + 3]
      if (a === 0) continue
      const dp = dstRow + x * 4
      if (a === 255) {
        dstRgba[dp] = srcPixels[sp]
        dstRgba[dp + 1] = srcPixels[sp + 1]
        dstRgba[dp + 2] = srcPixels[sp + 2]
        dstRgba[dp + 3] = 255
      } else {
        dstRgba[dp] = Math.min(255, Math.round((srcPixels[sp] * 255) / a))
        dstRgba[dp + 1] = Math.min(255, Math.round((srcPixels[sp + 1] * 255) / a))
        dstRgba[dp + 2] = Math.min(255, Math.round((srcPixels[sp + 2] * 255) / a))
        dstRgba[dp + 3] = a
      }
    }
  }
}

/** Rasterizes a validated SVG outline in Node and converts it into a LandMask using maskLayout + landFromRgba. */
export function rasterizeSvgMask(text: string, longSide: number, systemFonts = true): LandMask {
  assertSafeSvg(text)
  const tag = findRootSvgTag(text)
  if (!tag) throw new ImportMapError('O arquivo não é um SVG válido.')

  let size = svgSizeFrom((a) => getSvgAttr(tag.attrs, a))
  if (!size) {
    try {
      const probe = new Resvg(text, { font: { loadSystemFonts: false } })
      if (probe.width > 0 && probe.height > 0 && Number.isFinite(probe.width) && Number.isFinite(probe.height)) {
        size = { w: probe.width, h: probe.height }
      }
    } catch {
      // Fall through to the explicit size/validity error below.
    }
  }
  if (!size) throw new ImportMapError('O SVG não informa seu tamanho (faltam viewBox, width e height).')

  const layout = maskLayout(size.w, size.h, longSide)
  const preparedSvg = rewriteSvgRoot(text, tag, size, layout.draw.w, layout.draw.h)

  let rendered: ReturnType<Resvg['render']>
  try {
    const resvg = new Resvg(preparedSvg, { font: { loadSystemFonts: systemFonts } })
    // Defense in depth: reject if the normalized SVG tree still contains any <image element.
    if (/<\s*image\b/i.test(resvg.toString())) {
      throw new ImportMapError('SVG contém elemento proibido (image).')
    }
    rendered = resvg.render()
  } catch (err) {
    if (err instanceof ImportMapError) throw err
    throw new ImportMapError(`Não foi possível desenhar o SVG: ${(err as Error).message}`)
  }

  // Read rendered.pixels ONCE: resvg's getter copies the full pixel buffer on every access.
  const pixels = rendered.pixels
  const rgba = new Uint8ClampedArray(layout.gw * layout.gh * 4)
  blitUnpremultipliedRgba(pixels, rendered.width, rendered.height, rgba, layout.gw, layout.gh, layout.draw.x, layout.draw.y)
  return landFromRgba(rgba, layout)
}
