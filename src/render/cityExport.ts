// Browser PNG and pure-vector SVG exports for city maps (reuses drawCitySheet + SvgContext).
import fontItalic from '@fontsource/im-fell-english/files/im-fell-english-latin-400-italic.woff2?inline'
import fontNormal from '@fontsource/im-fell-english/files/im-fell-english-latin-400-normal.woff2?inline'
import type { CityRecord } from '../core/city'
import { getCityLayout } from '../core/cityGen'
import type { Theme } from '../core/settings'
import { cityFramePad, drawCitySheet, type CityLayers } from './cityDraw'
import { fontsReady } from './fonts'
import { asCanvas, SvgContext } from './svgContext'

const fontFace = (style: string, src: string) =>
  `@font-face{font-family:'IM Fell English';font-style:${style};font-weight:400;src:url(${src}) format('woff2')}`

/** Renders a city map to a high-resolution PNG Blob in the browser. */
export async function renderCityPng(city: CityRecord, theme: Theme, layers: CityLayers, scale = 2): Promise<Blob> {
  await fontsReady()
  const layout = getCityLayout(city)
  const pad = cityFramePad(layout.width, layout.height, layers.frame)
  const W = layout.width + 2 * pad
  const H = layout.height + 2 * pad
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(W * scale)
  canvas.height = Math.round(H * scale)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas 2D indisponível.')
  ctx.scale(scale, scale)
  ctx.translate(pad, pad)
  drawCitySheet(ctx, city, layout, { theme, layers, textReady: true, pad })
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Falha ao gerar PNG da cidade.'))), 'image/png')
  })
}

/** Renders a city map as a 100% vector standalone SVG file with embedded IM Fell English fonts. */
export async function renderCitySvg(city: CityRecord, theme: Theme, layers: CityLayers): Promise<Blob> {
  await fontsReady()
  const layout = getCityLayout(city)
  const pad = cityFramePad(layout.width, layout.height, layers.frame)
  const svg = new SvgContext(2)
  drawCitySheet(asCanvas(svg), city, layout, { theme, layers, textReady: true, pad })
  const W = layout.width + 2 * pad
  const H = layout.height + 2 * pad
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}" viewBox="${-pad} ${-pad} ${W} ${H}">
<defs>
<style>${fontFace('normal', fontNormal)}${fontFace('italic', fontItalic)}</style>
${svg.defsXml()}
</defs>
${svg.body()}
</svg>
`
  return new Blob([xml], { type: 'image/svg+xml' })
}
