// Headless pure-SVG + PNG map renderer for Node (no DOM / browser required).
// Reuses the app's exact line work (coast, rivers, relief, borders) and annotations (grid, markers, labels,
// scale bar, compass, frame) via SvgContext, plus vector polygon fills for sea, land, biomes and kingdom tints.
import { renderAsync, Resvg, type RenderedImage, type ResvgRenderOptions } from '@resvg/resvg-js'
import type { LandBiome } from '../core/biomes'
import { getMesh, isLand } from '../core/mesh'
import type { World } from '../core/world'
import { buildLandGeometry, polylinesToPathData } from '../render/coast'
import { drawAnnotations } from '../render/decor'
import { DEFAULT_LAYERS, drawLineWork, type Layers } from '../render/draw'
import { PALETTES, toGray } from '../render/palette'
import { fmt } from '../render/path'
import { asCanvas, esc, SvgContext } from '../render/svgContext'
import { framePad } from '../render/view'
import { mapFontFaceCss, mapFontFiles } from './fonts'
import { rasterSizeForViewBox, resolveViewBox, scaleForViewBox, type CropRect, type ViewBox } from './renderCrop'

export interface RenderOptions {
  layers?: Partial<Layers>
  /** Target output width in pixels for PNG rasterization (default 1024, clamped 256..4096). */
  maxWidth?: number
  /** Optional rectangular crop in map coordinates (mutually exclusive with focusKingdomId). */
  crop?: CropRect
  /** Optional kingdom id to focus on (mutually exclusive with crop). */
  focusKingdomId?: number
  /** Relative margin around the focused kingdom (default 0.08). */
  margin?: number
  /** Embed @font-face (base64 WOFF2) inside <defs> for standalone SVG exports (default false). */
  embedFonts?: boolean
  /** Scan host system fonts during PNG rasterization (default true; hosted mode passes false). */
  systemFonts?: boolean
}

function buildCoastAndLandData(w: World): { coastD: string; landD: string } {
  const { coast, landFill } = buildLandGeometry(w)
  const coastD = polylinesToPathData(coast)
  const landD = landFill === coast ? coastD : polylinesToPathData(landFill)
  return { coastD, landD }
}

function groupCellPolygons(w: World, colorOf: (cell: number) => string | undefined): Map<string, string> {
  const mesh = getMesh(w)
  const buckets = new Map<string, string[]>()
  for (let i = 0; i < mesh.n; i++) {
    if (!isLand(w, i)) continue
    const color = colorOf(i)
    const poly = mesh.polys[i]
    if (!color || !poly || poly.length < 6) continue
    let list = buckets.get(color)
    if (!list) buckets.set(color, (list = []))
    let seg = `M${fmt(poly[0])} ${fmt(poly[1])}`
    for (let k = 2; k < poly.length; k += 2) seg += `L${fmt(poly[k])} ${fmt(poly[k + 1])}`
    seg += 'Z'
    list.push(seg)
  }
  const out = new Map<string, string>()
  for (const [color, segs] of buckets) out.set(color, segs.join(''))
  return out
}

/** Renders the map sheet (or cropped viewBox) as a standalone vector SVG string in pure Node. */
export function renderWorldSvg(w: World, opts: RenderOptions = {}): string {
  const layers: Layers = { ...DEFAULT_LAYERS, ...opts.layers }
  const pad = framePad(w, layers.frame)
  const W = w.width + 2 * pad
  const H = w.height + 2 * pad
  const { viewBox } = resolveViewBox(w, pad, {
    crop: opts.crop,
    focusKingdomId: opts.focusKingdomId,
    margin: opts.margin,
  })
  const scale = opts.maxWidth ? scaleForViewBox(opts.maxWidth, viewBox) : 1

  const { coastD, landD } = buildCoastAndLandData(w)
  const waterD = `M0 0h${fmt(w.width)}v${fmt(w.height)}h${fmt(-w.width)}Z${landD}`

  const p = PALETTES[w.settings.theme]
  // Os fatores de opacidade do headless (água ×1.1, biomas 0.58, reinos 0.28) compensam a falta de desfoque e textura.
  const baseParts: string[] = []
  baseParts.push(`<rect x="${fmt(-pad)}" y="${fmt(-pad)}" width="${fmt(W)}" height="${fmt(H)}" fill="${p.paper}"/>`)
  baseParts.push(`<g clip-path="url(#mcpMapClip)">`)
  // Shaped submap: one nested group per layer (intersection); the paper above stays whole.
  const shapes = w.params.region?.outline ?? []
  for (let k = 0; k < shapes.length; k++) baseParts.push(`<g clip-path="url(#mcpShape${k})">`)
  // Water tint outside land (and inside lakes via evenodd).
  baseParts.push(`<path d="${waterD}" fill-rule="evenodd" fill="rgb(${p.waterRgb})" fill-opacity="${+(p.waterAlpha * 1.1).toFixed(3)}"/>`)

  // Subtle sea contour ripples around coasts when hatching is enabled.
  if (layers.hatching && coastD) {
    baseParts.push(`<g mask="url(#mcpSeaMask)" fill="none" stroke="rgb(${p.hatchRgb})" stroke-linejoin="round" stroke-linecap="round">`)
    baseParts.push(`<path d="${coastD}" stroke-width="18" stroke-opacity="0.06"/>`)
    baseParts.push(`<path d="${coastD}" stroke-width="10" stroke-opacity="0.10"/>`)
    baseParts.push(`<path d="${coastD}" stroke-width="4" stroke-opacity="0.16"/>`)
    baseParts.push(`</g>`)
  }

  // Soft biome fills clipped to the smoothed land silhouette.
  if (layers.biomes && landD) {
    const biomeGroups = groupCellPolygons(w, (i) => p.biomes[w.biome[i] as LandBiome])
    baseParts.push(`<g clip-path="url(#mcpLandClip)" opacity="${+(0.58 * p.biomeStrength).toFixed(3)}">`)
    for (const [color, d] of biomeGroups) {
      baseParts.push(`<path d="${d}" fill="${esc(color)}" stroke="${esc(color)}" stroke-width="0.9" stroke-linejoin="round"/>`)
    }
    baseParts.push(`</g>`)
  }

  // Optional kingdom territory tinting (always rendered for themes like political atlas).
  if ((layers.tint || p.kingdomsAlways) && w.states.length && landD) {
    const colors = new Map(w.states.map((st) => [st.id, p.gray ? toGray(st.color) : st.color]))
    const stateGroups = groupCellPolygons(w, (i) => colors.get(w.stateId[i]))
    baseParts.push(`<g clip-path="url(#mcpLandClip)" opacity="${+(0.28 * p.kingdomStrength).toFixed(3)}">`)
    for (const [color, d] of stateGroups) {
      baseParts.push(`<path d="${d}" fill="${esc(color)}" stroke="${esc(color)}" stroke-width="0.9" stroke-linejoin="round"/>`)
    }
    baseParts.push(`</g>`)
  }
  for (let k = 0; k < shapes.length; k++) baseParts.push(`</g>`)
  baseParts.push(`</g>`)

  // Record exact line work (rivers, relief, borders, coast) and annotations (grid, markers, labels, scale, compass, frame).
  const svg = new SvgContext(scale)
  drawLineWork(asCanvas(svg), w, layers)
  drawAnnotations(asCanvas(svg), w, { layers, textReady: true, pad })

  const fontCss = opts.embedFonts ? mapFontFaceCss() : ''
  const defs = [
    fontCss ? `<style>${fontCss}</style>` : '',
    `<clipPath id="mcpMapClip"><rect x="0" y="0" width="${fmt(w.width)}" height="${fmt(w.height)}"/></clipPath>`,
    ...shapes.map((layer, k) => `<clipPath id="mcpShape${k}"><path d="${polylinesToPathData(layer.map((pts) => ({ pts, closed: true })))}"/></clipPath>`),
    landD ? `<clipPath id="mcpLandClip"><path d="${landD}" clip-rule="evenodd"/></clipPath>` : '',
    layers.hatching && coastD
      ? `<mask id="mcpSeaMask"><rect x="0" y="0" width="${fmt(w.width)}" height="${fmt(w.height)}" fill="white"/><path d="${landD}" fill-rule="evenodd" fill="black"/></mask>`
      : '',
    svg.defsXml(),
  ]
    .filter(Boolean)
    .join('\n')

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${fmt(viewBox.w)}" height="${fmt(viewBox.h)}" viewBox="${fmt(viewBox.x)} ${fmt(viewBox.y)} ${fmt(viewBox.w)} ${fmt(viewBox.h)}">
<defs>
${defs}
</defs>
${baseParts.join('\n')}
${svg.body()}
</svg>
`
}

function preparePng(w: World, opts: RenderOptions): { svg: string; resvgOpts: ResvgRenderOptions; viewBox: ViewBox } {
  const layers: Layers = { ...DEFAULT_LAYERS, ...opts.layers }
  const pad = framePad(w, layers.frame)
  const { viewBox, cropped } = resolveViewBox(w, pad, {
    crop: opts.crop,
    focusKingdomId: opts.focusKingdomId,
    margin: opts.margin,
  })
  const { targetWidth } = rasterSizeForViewBox(viewBox, opts.maxWidth ?? 1024, cropped)

  const svg = renderWorldSvg(w, { ...opts, layers, maxWidth: targetWidth, embedFonts: false })
  const resvgOpts: ResvgRenderOptions = {
    fitTo: { mode: 'width', value: targetWidth },
    font: {
      fontFiles: mapFontFiles(),
      loadSystemFonts: opts.systemFonts ?? true,
      defaultFontFamily: 'serif',
    },
  }
  return { svg, resvgOpts, viewBox }
}

export interface PngResult {
  png: Buffer
  width: number
  height: number
  viewBox: ViewBox
}

function pngResult(rendered: RenderedImage, viewBox: ViewBox): PngResult {
  return { png: Buffer.from(rendered.asPng()), width: rendered.width, height: rendered.height, viewBox }
}

/** Rasterizes the map (or cropped viewBox) to a PNG Buffer using @resvg/resvg-js. */
export function renderWorldPng(w: World, opts: RenderOptions = {}): PngResult {
  const { svg, resvgOpts, viewBox } = preparePng(w, opts)
  return pngResult(new Resvg(svg, resvgOpts).render(), viewBox)
}

/** Same as renderWorldPng, but rasterizes on the libuv pool so the event loop stays free (hosted mode). */
export async function renderWorldPngAsync(w: World, opts: RenderOptions = {}): Promise<PngResult> {
  const { svg, resvgOpts, viewBox } = preparePng(w, opts)
  return pngResult(await renderAsync(svg, resvgOpts), viewBox)
}
