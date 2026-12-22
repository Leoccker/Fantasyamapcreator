// Screen renderer: the static map is cached in an offscreen canvas and only rebuilt when the world,
// layers or pixel ratio change; each frame blits it with the current View, then runs live overlays.
// When zoomed in and idle, the visible part is re-drawn at screen resolution ("detail") so it stays sharp.
// Markers and labels are not in the cache: they are drawn every frame (see places.ts).
import type { Sel } from '../core/items'
import type { CropRect } from '../core/kingdoms'
import { sizeById } from '../core/mapSize'
import { smoothstep } from '../core/math'
import { getMesh } from '../core/mesh'
import type { World } from '../core/world'
import { drawAnnotations, drawMapContent, drawMapFurniture } from './decor'
import { patchRects } from './dirtyRect'
import { drawWorld, MAP_LAYERS, type Layers } from './draw'
import { fontsReady, MAP_FONT } from './fonts'
import { iconsReady, onIconLoad } from './iconImages'
import { applyTheme, pal } from './palette'
import type { PlacesState } from './places'
import { traceShape } from './shape'
import { framePad, HOME, transform, type View } from './view'

export type Overlay = (ctx: CanvasRenderingContext2D, view: View) => void

export interface SubmapInset {
  id: string
  label: string
  crop: CropRect
  world: World
}

/** Fração do viewport em que o submapa começa a aparecer sobre o mapa pai. */
export const LOD_FADE_START = 0.14
/** Fração do viewport em que o submapa fica 100% opaco sobre o mapa pai. */
export const LOD_FADE_FULL = 0.42

export interface Renderer {
  setWorld(w: World): void
  /**
   * A brush-stroke frame: redraws only the cached map around `cells` (the rest may be slightly off) and holds the
   * sharp zoomed re-draw. The next setWorld, with the real world, renders everything again.
   */
  preview(w: World, cells: number[]): void
  setLayers(l: Layers): void
  invalidate(): void
  draw(view?: View): void
  setSelection(s: Sel | null): void
  /** Draws one marker/label at a temporary position while it is dragged; cleared by the next setWorld. */
  setDrag(d: PlacesState['drag']): void
  /** Define os submapas filhos exibidos como molduras/insets LOD progressivos sobre o mapa pai. */
  setSubmaps(insets: readonly SubmapInset[], interactiveLod?: boolean): void
  /** Returns a function that removes the overlay. */
  addOverlay(fn: Overlay): () => void
  destroy(): void
}

// Browsers fail silently on very large canvases, so nothing we draw exceeds this per side.
export const MAX_CANVAS = 8192
// Maps longer than Grande have their cached map drawn at 1x whatever the pixel ratio.
const BIG_MAP = sizeById('large').width
// How long the view must stay still before the sharp re-draw (it costs a full drawWorld).
const DETAIL_DELAY_MS = 350 // longer than the gap between wheel notches, so it doesn't fire mid-zoom

/**
 * Runs `use` on each outline layer of a shaped inset, traced where the child sits on the parent. The transform is
 * restored first, so line widths and dashes stay in parent units.
 */
function eachInsetLayer(ctx: CanvasRenderingContext2D, { crop, world }: SubmapInset, use: () => void) {
  const m = ctx.getTransform()
  for (const layer of world.params.region!.outline!) {
    ctx.translate(crop.minX, crop.minY)
    ctx.scale((crop.maxX - crop.minX) / world.width, (crop.maxY - crop.minY) / world.height)
    traceShape(ctx, layer)
    ctx.setTransform(m)
    use()
  }
}

/** Draws the map at `scale` with a `pad` (map units) margin around it, for the frame. */
export function renderTo(w: World, scale: number, layers: Layers, canvas = document.createElement('canvas'), pad = 0, baseOnly = false) {
  canvas.width = Math.round((w.width + 2 * pad) * scale)
  canvas.height = Math.round((w.height + 2 * pad) * scale)
  drawWorld(canvas.getContext('2d')!, w, scale, layers, pad * scale, pad * scale, baseOnly)
  return canvas
}

/** World fields the cached map is drawn from; anything else (markers, labels...) doesn't need a rebuild. */
const MAP_KEYS = ['points', 'elevation', 'biome', 'rivers', 'stateId', 'states', 'seaLevel'] as const
const mapChanged = (a: World | null, b: World) => !a || MAP_KEYS.some((k) => a[k] !== b[k]) || a.settings.theme !== b.settings.theme

/** Renders the full sheet (map, markers, labels, grid, scale, compass, frame) at `scale` into a PNG. */
export async function renderPng(w: World, scale: number, layers: Layers): Promise<Blob> {
  const pad = framePad(w, layers.frame)
  scale = Math.min(scale, MAX_CANVAS / (Math.max(w.width, w.height) + 2 * pad)) // a huge map comes out at a lower scale
  await Promise.all([fontsReady(), iconsReady(w)])
  const c = renderTo(w, scale, layers, undefined, pad)
  const ctx = c.getContext('2d')!
  ctx.setTransform(scale, 0, 0, scale, pad * scale, pad * scale)
  drawAnnotations(ctx, w, { layers, textReady: true, pad })
  return new Promise((resolve, reject) =>
    c.toBlob((b) => (b ? resolve(b) : reject(new Error('Não foi possível gerar a imagem.'))), 'image/png'),
  )
}

export function createRenderer(canvas: HTMLCanvasElement, initialLayers: Layers): Renderer {
  const ctx = canvas.getContext('2d')!
  const overlays = new Set<Overlay>()
  let destroyed = false
  let layers = initialLayers
  let world: World | null = null
  let cache: HTMLCanvasElement | null = null
  let cacheScale = 0
  let dirty = true
  let frame = 0
  let view: View = HOME
  // Sharp re-draw of the visible area; valid only for the exact transform/size it was drawn with.
  let detail: HTMLCanvasElement | null = null
  let detailKey = ''
  let detailTimer = 0
  let selection: Sel | null = null
  let drag: PlacesState['drag'] = null
  let textReady = false
  let previewing = false
  let patch: HTMLCanvasElement | null = null
  let submaps: readonly SubmapInset[] = []
  let submapsLod = false
  let iconVersion = 0
  const insetCache = new Map<string, { world: World; layersKey: string; textReady: boolean; iconVersion: number; scale: number; canvas: HTMLCanvasElement }>()

  const dpr = () => Math.min(window.devicePixelRatio || 1, 2)
  // Maps bigger than Grande are cached at 1x (an Enorme one at 2x would take ~100 MB); zoomed views get the sharp detail render.
  const scaleFor = (w: World) => {
    const long = Math.max(w.width, w.height)
    return Math.min(long > BIG_MAP ? 1 : dpr(), MAX_CANVAS / long)
  }
  const screen = (w: World) => {
    const r = dpr()
    const cw = Math.round(canvas.clientWidth * r)
    const ch = Math.round(canvas.clientHeight * r)
    const t = transform(view, w.width, w.height, framePad(w, layers.frame), cw, ch, r)
    return { cw, ch, ...t, key: `${t.s},${t.ox},${t.oy},${cw},${ch}` }
  }

  function paint() {
    frame = 0
    if (!world) return
    const { cw, ch, s, ox, oy, key } = screen(world)
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw
      canvas.height = ch
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, cw, ch)
    const scale = scaleFor(world) // changes when the window moves to another monitor or the page zoom changes
    if (dirty || !cache || scale !== cacheScale) {
      cache = renderTo(world, scale, layers, cache ?? undefined)
      cacheScale = scale
      dirty = false
    }

    const sharp = detail !== null && detailKey === key
    if (sharp) ctx.drawImage(detail!, 0, 0) // already at screen resolution, drawn without a transform
    ctx.setTransform(s, 0, 0, s, ox, oy)
    if (!sharp) {
      ctx.imageSmoothingQuality = view.zoom > 1 ? 'low' : 'high' // zoomed in it's a stand-in until the sharp re-draw
      ctx.drawImage(cache, 0, 0, world.width, world.height)
    }
    const pad = framePad(world, layers.frame)
    drawMapContent(ctx, world, { layers, textReady, selection, drag, pad })
    if (submaps.length > 0 && cw > 0 && ch > 0 && s > 0) {
      const visMinX = -ox / s
      const visMinY = -oy / s
      const visMaxX = (cw - ox) / s
      const visMaxY = (ch - oy) / s
      const childLayers: Layers = { ...layers, frame: false, scale: false, compass: false }
      const layersKey = (Object.keys(childLayers) as (keyof Layers)[])
        .sort()
        .map((k) => (childLayers[k] ? '1' : '0'))
        .join('')
      // Maiores primeiro para que submapas menores fiquem por cima em caso de sobreposição.
      const ordered = [...submaps].sort(
        (a, b) => (b.crop.maxX - b.crop.minX) * (b.crop.maxY - b.crop.minY) - (a.crop.maxX - a.crop.minX) * (a.crop.maxY - a.crop.minY),
      )
      for (const inset of ordered) {
        const cropW = inset.crop.maxX - inset.crop.minX
        const cropH = inset.crop.maxY - inset.crop.minY
        if (cropW <= 0 || cropH <= 0) continue
        if (inset.crop.maxX <= visMinX || inset.crop.minX >= visMaxX || inset.crop.maxY <= visMinY || inset.crop.minY >= visMaxY) continue
        const coverage = Math.max((cropW * s) / cw, (cropH * s) / ch)
        const shaped = !!inset.world.params.region?.outline
        const alpha = submapsLod ? smoothstep(LOD_FADE_START, LOD_FADE_FULL, coverage) : 0
        if (alpha > 0.01 && inset.world.width > 0 && inset.world.height > 0) {
          const insetScale = Math.min(scaleFor(inset.world), 1.5, MAX_CANVAS / Math.max(inset.world.width, inset.world.height))
          let entry = insetCache.get(inset.id)
          if (
            !entry ||
            entry.world !== inset.world ||
            entry.layersKey !== layersKey ||
            entry.textReady !== textReady ||
            entry.iconVersion !== iconVersion ||
            entry.scale !== insetScale
          ) {
            const c = renderTo(inset.world, insetScale, childLayers, entry?.canvas, 0)
            const ic = c.getContext('2d')!
            ic.setTransform(insetScale, 0, 0, insetScale, 0, 0)
            drawMapContent(ic, inset.world, { layers: childLayers, textReady, selection: null, drag: null, pad: 0 })
            entry = { world: inset.world, layersKey, textReady, iconVersion, scale: insetScale, canvas: c }
            insetCache.set(inset.id, entry)
          }
          ctx.save()
          ctx.beginPath()
          ctx.rect(inset.crop.minX, inset.crop.minY, cropW, cropH)
          ctx.clip()
          if (shaped) eachInsetLayer(ctx, inset, () => ctx.clip()) // the parent shows around the shape
          ctx.globalAlpha = alpha
          ctx.drawImage(entry.canvas, inset.crop.minX, inset.crop.minY, cropW, cropH)
          ctx.restore()
        }
        // Moldura cartográfica sutil dos submapas (restaura a paleta do pai após desenhar o filho).
        applyTheme(world.settings.theme)
        if (alpha < 0.92) {
          const outlineAlpha = 1 - alpha * 0.85
          ctx.save()
          ctx.lineWidth = (shaped ? 3 : 1.5) / s // a shaped frame is clipped to its inner half
          ctx.setLineDash([6 / s, 4 / s])
          ctx.strokeStyle = pal.ink
          ctx.globalAlpha = outlineAlpha * 0.72
          if (shaped) {
            ctx.save()
            ctx.beginPath()
            ctx.rect(inset.crop.minX, inset.crop.minY, cropW, cropH)
            ctx.clip()
            eachInsetLayer(ctx, inset, () => ctx.clip())
            ctx.strokeRect(inset.crop.minX, inset.crop.minY, cropW, cropH)
            eachInsetLayer(ctx, inset, () => ctx.stroke())
            ctx.restore()
          } else ctx.strokeRect(inset.crop.minX, inset.crop.minY, cropW, cropH)
          ctx.setLineDash([])
          if (cropW * s >= 64 && textReady && inset.label) {
            const fontSize = 11 / s
            const padX = 5 / s
            const padY = 2.5 / s
            ctx.font = `${fontSize}px ${MAP_FONT}`
            ctx.textAlign = 'left'
            ctx.textBaseline = 'top'
            const tw = ctx.measureText(inset.label).width
            const bx = inset.crop.minX + 4 / s
            const by = inset.crop.minY + 4 / s
            ctx.fillStyle = pal.paper
            ctx.globalAlpha = outlineAlpha * 0.88
            ctx.fillRect(bx, by, tw + padX * 2, fontSize + padY * 2)
            ctx.fillStyle = pal.ink
            ctx.globalAlpha = outlineAlpha * 0.92
            ctx.fillText(inset.label, bx + padX, by + padY)
          }
          ctx.restore()
        }
      }
    }
    applyTheme(world.settings.theme)
    drawMapFurniture(ctx, world, { layers, textReady, selection, drag, pad })
    for (const fn of overlays) fn(ctx, view)
  }

  function renderDetail() {
    detailTimer = 0
    if (destroyed || previewing || !world || view.zoom <= 1) return
    const { cw, ch, s, ox, oy, key } = screen(world)
    detail ??= document.createElement('canvas')
    if (detail.width !== cw || detail.height !== ch) {
      detail.width = cw
      detail.height = ch
    }
    const dc = detail.getContext('2d')!
    dc.setTransform(1, 0, 0, 1, 0, 0) // same size: clear it instead of reallocating it
    dc.clearRect(0, 0, cw, ch)
    drawWorld(dc, world, s, layers, ox, oy)
    detailKey = key
    schedule()
  }

  /** The view or map changed: drop the sharp image and re-arm the idle timer. */
  function viewChanged() {
    detailKey = ''
    clearTimeout(detailTimer)
    if (view.zoom > 1 && !previewing) detailTimer = window.setTimeout(renderDetail, DETAIL_DELAY_MS)
  }

  const schedule = () => {
    if (!frame && !destroyed) frame = requestAnimationFrame(paint)
  }
  const onResize = () => {
    viewChanged()
    schedule()
  }
  const resize = new ResizeObserver(onResize)
  resize.observe(canvas)
  // Moving to a monitor with another pixel ratio doesn't always resize the canvas; listen for it directly.
  let dprQuery: MediaQueryList | null = null
  const onDpr = () => {
    onResize()
    watchDpr()
  }
  const watchDpr = () => {
    dprQuery?.removeEventListener('change', onDpr)
    dprQuery = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`)
    dprQuery.addEventListener('change', onDpr)
  }
  watchDpr()
  fontsReady().then(() => {
    textReady = true
    schedule()
  })
  const offIconLoad = onIconLoad(() => {
    iconVersion++
    schedule()
  }) // uploaded icons decode after the first paint; bump version so LOD inset caches redraw too

  const invalidate = () => {
    dirty = true
    viewChanged()
    schedule()
  }

  return {
    setWorld(w) {
      const rebuild = mapChanged(world, w) || previewing // a patched cache is only approximate
      previewing = false
      world = w
      drag = null // the committed world now holds the dragged item's new position
      if (rebuild) invalidate()
      else schedule()
    },
    preview(w, cells) {
      previewing = true
      viewChanged() // drops the sharp image, which no longer matches
      const r =
        cache && !dirty && world?.points === w.points && scaleFor(w) === cacheScale
          ? patchRects(getMesh(w).polys, cells, cacheScale, cache.width, cache.height)
          : null
      world = w
      if (r) {
        // Drawn with an integer device-pixel offset, so it lines up exactly with the full render around it.
        const { outer: o, inner: i } = r
        patch ??= document.createElement('canvas')
        patch.width = o.w
        patch.height = o.h
        drawWorld(patch.getContext('2d')!, w, cacheScale, layers, -o.x, -o.y)
        cache!.getContext('2d')!.drawImage(patch, i.x - o.x, i.y - o.y, i.w, i.h, i.x, i.y, i.w, i.h)
      } else if (cells.length) dirty = true // no usable cache, or a patch as big as the map: paint() renders it all
      schedule()
    },
    setLayers(l) {
      const rebuild = MAP_LAYERS.some((k) => l[k] !== layers[k])
      layers = l
      if (rebuild) invalidate()
      else {
        viewChanged() // the frame margin may have changed, so the sharp image's place on screen did too
        schedule()
      }
    },
    invalidate,
    draw(v) {
      if (v && (v.x !== view.x || v.y !== view.y || v.zoom !== view.zoom)) {
        view = { ...v }
        viewChanged()
      }
      schedule()
    },
    setSelection(s) {
      selection = s
      schedule()
    },
    setDrag(d) {
      drag = d
      schedule()
    },
    setSubmaps(insets, interactiveLod = false) {
      submaps = [...insets]
      submapsLod = interactiveLod
      const keep = new Set(insets.map((i) => i.id))
      for (const id of insetCache.keys()) {
        if (!keep.has(id)) insetCache.delete(id)
      }
      schedule()
    },
    addOverlay(fn) {
      overlays.add(fn)
      schedule()
      return () => {
        overlays.delete(fn)
        schedule()
      }
    },
    destroy() {
      destroyed = true
      overlays.clear()
      insetCache.clear()
      cancelAnimationFrame(frame)
      clearTimeout(detailTimer)
      resize.disconnect()
      offIconLoad()
      dprQuery?.removeEventListener('change', onDpr)
    },
  }
}
