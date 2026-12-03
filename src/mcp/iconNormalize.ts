// Headless custom-icon normalizer for MCP: validates magic bytes and rasterizes to a 64x64 PNG data URL via resvg.
import { Resvg } from '@resvg/resvg-js'
import { ICON_LIMITS, ICON_PX, isIconSrc } from '../core/icons'

export const MAX_ICON_BYTES = 5_000_000

type SupportedIconMime = 'image/png' | 'image/jpeg' | 'image/gif'

function detectIconMime(bytes: Buffer): SupportedIconMime {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png'
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  if (bytes.length >= 6) {
    const sig = bytes.subarray(0, 6).toString('ascii')
    if (sig === 'GIF87a' || sig === 'GIF89a') return 'image/gif'
  }
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP') {
    throw new Error('Formato WebP não é suportado no renderizador headless (resvg 2.6.2); converta o ícone para PNG ou JPEG.')
  }
  throw new Error('Formato de ícone não suportado. Apenas imagens PNG, JPEG e GIF são aceitas.')
}

/**
 * Validates raw image bytes (PNG, JPEG, or GIF) and normalizes them into a 64x64 PNG data URL
 * accepted by `isIconSrc`.
 */
export function normalizeIconToPng(bytes: Buffer): string {
  if (!bytes || bytes.length === 0) {
    throw new Error('Arquivo de ícone vazio.')
  }
  if (bytes.length > MAX_ICON_BYTES) {
    throw new Error('Ícone grande demais (máx. 5 MB).')
  }

  const mime = detectIconMime(bytes)
  const wrapper = `<svg xmlns="http://www.w3.org/2000/svg" width="${ICON_PX}" height="${ICON_PX}" viewBox="0 0 ${ICON_PX} ${ICON_PX}"><image href="data:${mime};base64,${bytes.toString('base64')}" width="${ICON_PX}" height="${ICON_PX}" preserveAspectRatio="xMidYMid meet"/></svg>`

  let rendered: ReturnType<Resvg['render']>
  try {
    const resvg = new Resvg(wrapper, { font: { loadSystemFonts: false } })
    rendered = resvg.render()
  } catch (err) {
    throw new Error(`Não foi possível decodificar o ícone: ${(err as Error).message}`)
  }

  // Read rendered.pixels ONCE (resvg copies the full buffer per getter call).
  const px = rendered.pixels
  let hasVisiblePixel = false
  for (let i = 3; i < px.length; i += 4) {
    if (px[i] > 0) {
      hasVisiblePixel = true
      break
    }
  }
  if (!hasVisiblePixel) {
    throw new Error('Não foi possível decodificar o ícone: a imagem está vazia ou corrompida.')
  }

  const pngBuf = Buffer.from(rendered.asPng())
  const src = `data:image/png;base64,${pngBuf.toString('base64')}`
  if (!isIconSrc(src)) {
    throw new Error(`Ícone normalizado excedeu o limite máximo de ${ICON_LIMITS.src} caracteres em base64.`)
  }
  return src
}
