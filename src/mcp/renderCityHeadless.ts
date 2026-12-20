// Headless pure-SVG + PNG city map renderer for Node (no DOM / browser required).
// Reuses drawCitySheet directly via SvgContext and rasterizes PNGs with @resvg/resvg-js.
import { renderAsync, Resvg, type RenderedImage, type ResvgRenderOptions } from '@resvg/resvg-js'
import type { CityRecord } from '../core/city'
import { getCityLayout } from '../core/cityGen'
import { clamp } from '../core/math'
import type { Theme } from '../core/settings'
import { cityFramePad, DEFAULT_CITY_LAYERS, drawCitySheet, type CityLayers } from '../render/cityDraw'
import { asCanvas, SvgContext } from '../render/svgContext'
import { mapFontFaceCss, mapFontFiles } from './fonts'

export interface CityRenderOptions {
  theme?: Theme
  layers?: Partial<CityLayers>
  /** Target PNG width in pixels (default 1024, clamped 256..2048). */
  maxWidth?: number
  /** Embed base64 WOFF2 fonts inside standalone SVG (default false). */
  embedFonts?: boolean
  /** Scan system fonts during PNG rasterization (default true; hosted mode passes false). */
  systemFonts?: boolean
}

export interface CityPngResult {
  png: Buffer
  width: number
  height: number
}

/** Renders a CityRecord to a standalone pure-vector SVG string in Node. */
export function renderCityHeadlessSvg(city: CityRecord, opts: CityRenderOptions = {}): string {
  const theme: Theme = opts.theme ?? 'parchment'
  const layers: CityLayers = { ...DEFAULT_CITY_LAYERS, ...opts.layers }
  const layout = getCityLayout(city)
  const pad = cityFramePad(layout.width, layout.height, layers.frame)
  const W = layout.width + 2 * pad
  const H = layout.height + 2 * pad
  const scale = opts.maxWidth ? clamp(opts.maxWidth / W, 0.25, 4) : 1

  const svg = new SvgContext(scale)
  drawCitySheet(asCanvas(svg), city, layout, { theme, layers, textReady: true, pad })
  const fontCss = opts.embedFonts ? mapFontFaceCss() : ''
  const defs = [fontCss ? `<style>${fontCss}</style>` : '', svg.defsXml()].filter(Boolean).join('\n')

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}" viewBox="${-pad} ${-pad} ${W} ${H}">
<defs>
${defs}
</defs>
${svg.body()}
</svg>
`
}

function prepareCityPng(city: CityRecord, opts: CityRenderOptions): { svg: string; resvgOpts: ResvgRenderOptions } {
  const targetWidth = Math.round(clamp(opts.maxWidth ?? 1024, 256, 2048))
  const svg = renderCityHeadlessSvg(city, { ...opts, maxWidth: targetWidth, embedFonts: false })
  const resvgOpts: ResvgRenderOptions = {
    fitTo: { mode: 'width', value: targetWidth },
    font: {
      fontFiles: mapFontFiles(),
      loadSystemFonts: opts.systemFonts ?? true,
      defaultFontFamily: 'serif',
    },
  }
  return { svg, resvgOpts }
}

const toResult = (img: RenderedImage): CityPngResult => ({
  png: Buffer.from(img.asPng()),
  width: img.width,
  height: img.height,
})

export function renderCityHeadlessPng(city: CityRecord, opts: CityRenderOptions = {}): CityPngResult {
  const { svg, resvgOpts } = prepareCityPng(city, opts)
  return toResult(new Resvg(svg, resvgOpts).render())
}

export async function renderCityHeadlessPngAsync(city: CityRecord, opts: CityRenderOptions = {}): Promise<CityPngResult> {
  const { svg, resvgOpts } = prepareCityPng(city, opts)
  return toResult(await renderAsync(svg, resvgOpts))
}
