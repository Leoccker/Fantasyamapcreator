// Cartographic Watabou-style city map renderer shared across Canvas2D, SVG export and Node headless MCP.
// Strictly uses SvgContext-compatible Canvas2D primitives so vector SVG and live Canvas match pixel-for-pixel.
import { Biome } from '../core/biomes'
import type { CityPoi, CityPoiKind, CityRecord } from '../core/city'
import type { CityLayout, CitySel, CityWard, WardKind } from '../core/cityGen'
import type { Theme } from '../core/settings'
import { drawIconicLabel, drawPlacedIconic, type IconicPalette } from './cityIconics'
import { MAP_FONT } from './fonts'
import { applyTheme, pal, PALETTES } from './palette'
import { haloText } from './places'

export interface CityLayers {
  farmland: boolean
  districts: boolean
  streets: boolean
  buildings: boolean
  walls: boolean
  iconics: boolean
  districtLabels: boolean
  pois: boolean
  scale: boolean
  compass: boolean
  frame: boolean
}

export const DEFAULT_CITY_LAYERS: CityLayers = {
  farmland: true,
  districts: false,
  streets: true,
  buildings: true,
  walls: true,
  iconics: true,
  districtLabels: true,
  pois: true,
  scale: true,
  compass: true,
  frame: true,
}

export const CITY_LAYER_LABELS: readonly [keyof CityLayers, string][] = [
  ['farmland', 'Campos e árvores'],
  ['districts', 'Cores dos bairros'],
  ['streets', 'Ruas e pontes'],
  ['buildings', 'Prédios'],
  ['walls', 'Muralhas e torres'],
  ['iconics', 'Prédios icônicos'],
  ['districtLabels', 'Nomes dos bairros'],
  ['pois', 'POIs urbanos'],
  ['scale', 'Escala métrica'],
  ['compass', 'Bússola'],
  ['frame', 'Moldura'],
]

export interface CityDrawState {
  theme: Theme
  layers: CityLayers
  selection?: CitySel | null
  textReady?: boolean
  pad?: number
}

interface CityPalette {
  ground: string
  farmA: string
  farmB: string
  farmLine: string
  streetFill: string
  streetEdge: string
  plazaFill: string
  roofPal: readonly string[]
  wallFill: string
  bridgeFill: string
  pierFill: string
  foliage: string
  iconic: IconicPalette
  wards: Record<WardKind, string>
}

const WARD_TINTS_WARM: Record<WardKind, string> = {
  citadel: '#b97b6d',
  market: '#d9b56c',
  docks: '#7ea6b5',
  temple: '#c7a4c4',
  noble: '#c8b288',
  craftsmen: '#b59a7b',
  residential: '#b8b38d',
  slums: '#9b8d7a',
  park: '#8eb380',
  suburb: '#c6be99',
  farmland: '#d1c99e',
}

function cityPaletteFor(theme: Theme): CityPalette {
  const p = PALETTES[theme]
  if (theme === 'dark') {
    return {
      ground: '#2b2620',
      farmA: '#312c24',
      farmB: '#28241d',
      farmLine: 'rgba(180, 160, 125, 0.16)',
      streetFill: '#3b342b',
      streetEdge: 'rgba(20, 16, 12, 0.65)',
      plazaFill: '#453c31',
      roofPal: ['#6e5645', '#624d3e', '#7a604c', '#58483c', '#735b49'],
      wallFill: '#8b7e6b',
      bridgeFill: '#7c705f',
      pierFill: '#5d4a38',
      foliage: '#4f6848',
      iconic: {
        plazaFill: '#473e33',
        roofMain: '#85654f',
        roofAccent: '#a86b4c',
        stoneLight: '#8e8270',
        stoneDark: '#695f50',
        foliage: '#5a7a52',
        gold: '#d8b25c',
      },
      wards: WARD_TINTS_WARM,
    }
  }
  if (theme === 'print') {
    return {
      ground: '#ffffff',
      farmA: '#f7f7f7',
      farmB: '#efefef',
      farmLine: 'rgba(20, 20, 20, 0.16)',
      streetFill: '#ffffff',
      streetEdge: 'rgba(20, 20, 20, 0.45)',
      plazaFill: '#f3f3f3',
      roofPal: ['#e4e4e4', '#d8d8d8', '#ececec', '#d0d0d0', '#e0e0e0'],
      wallFill: '#cccccc',
      bridgeFill: '#dedede',
      pierFill: '#d6d6d6',
      foliage: '#e6e6e6',
      iconic: {
        plazaFill: '#f3f3f3',
        roofMain: '#d4d4d4',
        roofAccent: '#b8b8b8',
        stoneLight: '#e6e6e6',
        stoneDark: '#bdbdbd',
        foliage: '#dcdcdc',
        gold: '#ededed',
      },
      wards: {
        citadel: '#c0c0c0',
        market: '#d8d8d8',
        docks: '#cfcfcf',
        temple: '#d4d4d4',
        noble: '#e0e0e0',
        craftsmen: '#d6d6d6',
        residential: '#e6e6e6',
        slums: '#c9c9c9',
        park: '#dcdcdc',
        suburb: '#ebebeb',
        farmland: '#f2f2f2',
      },
    }
  }
  if (theme === 'nautical') {
    return {
      ground: '#e9ede4',
      farmA: '#e0e6d8',
      farmB: '#d8e0cf',
      farmLine: 'rgba(29, 58, 82, 0.14)',
      streetFill: '#f3f5ef',
      streetEdge: 'rgba(29, 58, 82, 0.32)',
      plazaFill: '#eceee6',
      roofPal: ['#c2a88c', '#b79e86', '#9aaab5', '#c8b298', '#8d9fa9'],
      wallFill: '#d7ddd4',
      bridgeFill: '#cfd7cf',
      pierFill: '#a89278',
      foliage: '#a8be9a',
      iconic: {
        plazaFill: '#eceee6',
        roofMain: '#b88f72',
        roofAccent: '#7f98ab',
        stoneLight: '#dce2da',
        stoneDark: '#aeb9b5',
        foliage: '#99b88e',
        gold: '#e0bc66',
      },
      wards: WARD_TINTS_WARM,
    }
  }
  // Parchment & Political (warm classic medieval fantasy cartography)
  return {
    ground: p.paper,
    farmA: '#e6d8b3',
    farmB: '#dfd0a8',
    farmLine: 'rgba(89, 62, 34, 0.16)',
    streetFill: '#f6ecd3',
    streetEdge: 'rgba(74, 52, 32, 0.35)',
    plazaFill: '#efe2c1',
    roofPal: ['#cfa47d', '#c4946e', '#d6b28d', '#b88a68', '#ccb08a'],
    wallFill: '#dfd2b4',
    bridgeFill: '#d8c9a8',
    pierFill: '#b59268',
    foliage: p.treeFill,
    iconic: {
      plazaFill: '#efe2c1',
      roofMain: '#c98d66',
      roofAccent: '#a85e46',
      stoneLight: '#e3d5b7',
      stoneDark: '#bba989',
      foliage: p.treeFill,
      gold: '#e3bd5c',
    },
    wards: WARD_TINTS_WARM,
  }
}

export function cityFramePad(width: number, height: number, frame: boolean): number {
  return frame ? Math.round(Math.min(width, height) * 0.05) : 0
}

function tracePoly(ctx: CanvasRenderingContext2D, pts: readonly number[]): void {
  if (pts.length < 4) return
  ctx.beginPath()
  ctx.moveTo(pts[0], pts[1])
  for (let i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1])
  ctx.closePath()
}

function tracePolyline(ctx: CanvasRenderingContext2D, pts: readonly number[]): void {
  if (pts.length < 4) return
  ctx.beginPath()
  ctx.moveTo(pts[0], pts[1])
  for (let i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1])
}

/** Draws the entire city sheet (paper, farmland, water, streets, buildings, walls, iconics, POIs, furniture). */
export function drawCitySheet(
  ctx: CanvasRenderingContext2D,
  city: CityRecord,
  layout: CityLayout,
  state: CityDrawState,
): void {
  applyTheme(state.theme)
  const cp = cityPaletteFor(state.theme)
  const { layers, selection } = state
  const textReady = state.textReady !== false
  const pad = state.pad ?? cityFramePad(layout.width, layout.height, layers.frame)

  ctx.save()

  // 0. Sheet background
  ctx.fillStyle = cp.ground
  ctx.fillRect(-pad, -pad, layout.width + 2 * pad, layout.height + 2 * pad)

  // Clip interior city content to [0..width, 0..height]
  ctx.save()
  ctx.beginPath()
  ctx.rect(0, 0, layout.width, layout.height)
  ctx.clip()

  // 1. Subtle biome tint + medieval patchwork farmland
  if (layers.farmland) {
    drawFarmland(ctx, city, layout, cp)
  }

  // 2. Water: coastal bay & meandering river + piers + harbor ships
  drawWater(ctx, layout, cp)

  // 3. Optional district watercolor wash
  if (layers.districts) {
    drawDistrictTints(ctx, layout, cp, selection)
  } else if (selection?.type === 'ward') {
    const selWard = layout.wards.find((w) => w.id === selection.id)
    if (selWard) drawSelectedWardHighlight(ctx, selWard)
  }

  // 4. Streets, plazas & stone bridges
  if (layers.streets) {
    drawStreetsAndPlazas(ctx, layout, cp)
  }

  // 5. Regular medieval buildings + ward trees
  if (layers.buildings) {
    drawBuildings(ctx, layout, cp)
  }

  // 6. Outer countryside trees & ward courtyard trees
  if (layers.farmland) {
    drawTrees(ctx, city, layout, cp)
  }

  // 7. City walls, projecting bastion towers & gatehouses
  if (layers.walls && layout.wall) {
    drawWalls(ctx, layout, cp)
  }

  // 8. Bridges drawn cleanly above water & wall crossings
  if (layers.streets && layout.bridges.length) {
    drawBridges(ctx, layout, cp)
  }

  // 9. Iconic Buildings / Monuments (signature top-down floorplans!)
  if (layers.iconics) {
    for (const ic of layout.iconics) {
      const sel = selection?.type === 'iconic' && selection.id === ic.iconic.id
      drawPlacedIconic(ctx, ic, cp.iconic, sel)
    }
  }

  // 10. District labels (respecting iconic footprints, iconic labels & POIs)
  if (layers.districtLabels && textReady) {
    drawDistrictLabels(ctx, city, layout, selection)
  }

  // 11. Iconic building labels
  if (layers.iconics && textReady) {
    for (const ic of layout.iconics) {
      const sel = selection?.type === 'iconic' && selection.id === ic.iconic.id
      drawIconicLabel(ctx, ic, sel)
    }
  }

  // 12. Urban POIs (badges + labels)
  if (layers.pois) {
    for (const poi of city.pois) {
      const sel = selection?.type === 'poi' && selection.id === poi.id
      drawCityPoi(ctx, poi, sel, textReady)
    }
  }

  ctx.restore() // end interior clip

  // 13. Map furniture: metric scale bar, compass rose & ornamental frame
  if (layers.scale) drawMetricScaleBar(ctx, layout, textReady)
  if (layers.compass) drawCityCompass(ctx, layout, textReady)
  if (layers.frame && pad > 0) drawCityFrame(ctx, city, layout, pad, textReady)

  ctx.restore()
}

// ---------------------------------------------------------------------------
// Layer drawers
// ---------------------------------------------------------------------------

function drawFarmland(ctx: CanvasRenderingContext2D, city: CityRecord, layout: CityLayout, cp: CityPalette): void {
  const biomeTint = pal.biomes[city.biome]
  if (biomeTint) {
    ctx.save()
    ctx.fillStyle = biomeTint
    ctx.globalAlpha = 0.14 * pal.biomeStrength
    ctx.fillRect(0, 0, layout.width, layout.height)
    ctx.restore()
  }

  for (const f of layout.farms) {
    if (f.polygon.length < 6) continue
    ctx.save()
    tracePoly(ctx, f.polygon)
    ctx.fillStyle = f.shade < 0.5 ? cp.farmA : cp.farmB
    ctx.globalAlpha = 0.65
    ctx.fill()
    ctx.globalAlpha = 0.45
    ctx.strokeStyle = cp.farmLine
    ctx.lineWidth = 0.9
    ctx.stroke()

    // Delicate plowed furrow lines clipped to the field polygon.
    ctx.clip()
    const ca = Math.cos(f.furrowAngle)
    const sa = Math.sin(f.furrowAngle)
    let minU = Infinity
    let maxU = -Infinity
    let minV = Infinity
    let maxV = -Infinity
    for (let i = 0; i < f.polygon.length; i += 2) {
      const x = f.polygon[i]
      const y = f.polygon[i + 1]
      const u = x * ca + y * sa
      const v = -x * sa + y * ca
      if (u < minU) minU = u
      if (u > maxU) maxU = u
      if (v < minV) minV = v
      if (v > maxV) maxV = v
    }
    ctx.strokeStyle = cp.farmLine
    ctx.globalAlpha = 0.7
    ctx.lineWidth = 0.65
    ctx.beginPath()
    for (let v = minV + 5; v < maxV; v += 6.5) {
      const x0 = minU * ca - v * sa
      const y0 = minU * sa + v * ca
      const x1 = maxU * ca - v * sa
      const y1 = maxU * sa + v * ca
      ctx.moveTo(x0, y0)
      ctx.lineTo(x1, y1)
    }
    ctx.stroke()
    ctx.restore()
  }
}

function drawWater(ctx: CanvasRenderingContext2D, layout: CityLayout, cp: CityPalette): void {
  const waterFill = `rgba(${pal.waterRgb}, ${(pal.waterAlpha * 1.45).toFixed(3)})`
  const rippleStroke = `rgb(${pal.hatchRgb})`

  // 1. River
  if (layout.riverPoly && layout.riverPoly.length >= 6) {
    ctx.save()
    tracePoly(ctx, layout.riverPoly)
    ctx.fillStyle = waterFill
    ctx.fill()
    ctx.strokeStyle = pal.river
    ctx.globalAlpha = 0.55
    ctx.lineWidth = 1.4
    ctx.stroke()
    // Subtle current line down the middle
    if (layout.riverCenterline) {
      ctx.strokeStyle = pal.paper
      ctx.globalAlpha = 0.25
      ctx.lineWidth = 1
      ctx.setLineDash([12, 10])
      tracePolyline(ctx, layout.riverCenterline)
      ctx.stroke()
      ctx.setLineDash([])
    }
    ctx.restore()
  }

  // 2. Coastal bay + concentric water ripples + quay shoreline (drawn cleanly over the river mouth!)
  if (layout.coastPoly && layout.coastPoly.length >= 6) {
    ctx.save()
    tracePoly(ctx, layout.coastPoly)
    // Paint opaque ground underneath first so the river mouth merges smoothly into the bay without double-alpha seam.
    ctx.fillStyle = cp.ground
    ctx.fill()
    ctx.fillStyle = waterFill
    ctx.fill()

    // Water contour ripples clipped inside the sea polygon.
    if (layout.coastShoreline) {
      ctx.save()
      tracePoly(ctx, layout.coastPoly)
      ctx.clip()
      ctx.strokeStyle = rippleStroke
      ctx.lineJoin = 'round'
      ctx.lineCap = 'round'
      for (const [w, a] of [
        [24, 0.06],
        [13, 0.1],
        [5, 0.16],
      ] as const) {
        ctx.globalAlpha = a
        ctx.lineWidth = w
        tracePolyline(ctx, layout.coastShoreline)
        ctx.stroke()
      }
      ctx.restore()

      // Crisp hand-inked shoreline edge
      ctx.strokeStyle = pal.ink
      ctx.lineWidth = 1.6
      tracePolyline(ctx, layout.coastShoreline)
      ctx.stroke()
    }
    ctx.restore()
  }

  // 3. Timber piers & moored sailing ships
  for (const pier of layout.piers) {
    const dx = pier.x1 - pier.x0
    const dy = pier.y1 - pier.y0
    const len = Math.max(1, Math.hypot(dx, dy))
    const nx = (-dy / len) * (pier.width * 0.5)
    const ny = (dx / len) * (pier.width * 0.5)
    ctx.save()
    tracePoly(ctx, [
      pier.x0 + nx,
      pier.y0 + ny,
      pier.x1 + nx,
      pier.y1 + ny,
      pier.x1 - nx,
      pier.y1 - ny,
      pier.x0 - nx,
      pier.y0 - ny,
    ])
    ctx.fillStyle = cp.pierFill
    ctx.fill()
    ctx.strokeStyle = pal.ink
    ctx.lineWidth = 0.9
    ctx.stroke()
    ctx.restore()
  }

  for (const ship of layout.ships) {
    ctx.save()
    ctx.translate(ship.x, ship.y)
    ctx.rotate(ship.angle)
    const l = ship.length * 0.5
    const w = ship.length * 0.24
    ctx.beginPath()
    ctx.moveTo(l, 0)
    ctx.quadraticCurveTo(l * 0.25, w, -l, w * 0.72)
    ctx.lineTo(-l, -w * 0.72)
    ctx.quadraticCurveTo(l * 0.25, -w, l, 0)
    ctx.closePath()
    ctx.fillStyle = pal.paper
    ctx.fill()
    ctx.strokeStyle = pal.ink
    ctx.lineWidth = 0.95
    ctx.stroke()
    // Cross-yard mast line
    ctx.beginPath()
    ctx.moveTo(0, -w * 1.15)
    ctx.lineTo(0, w * 1.15)
    ctx.strokeStyle = pal.ink
    ctx.lineWidth = 0.85
    ctx.stroke()
    ctx.restore()
  }
}

function drawDistrictTints(
  ctx: CanvasRenderingContext2D,
  layout: CityLayout,
  cp: CityPalette,
  selection?: CitySel | null,
): void {
  for (const w of layout.wards) {
    if (w.polygon.length < 6) continue
    const selected = selection?.type === 'ward' && selection.id === w.id
    ctx.save()
    tracePoly(ctx, w.polygon)
    ctx.fillStyle = cp.wards[w.kind]
    ctx.globalAlpha = selected ? 0.42 : 0.24
    ctx.fill()
    if (selected) {
      ctx.globalAlpha = 0.9
      ctx.strokeStyle = pal.selected
      ctx.lineWidth = 2
      ctx.setLineDash([5, 4])
      ctx.stroke()
      ctx.setLineDash([])
    }
    ctx.restore()
  }
}

function drawSelectedWardHighlight(ctx: CanvasRenderingContext2D, ward: CityWard): void {
  if (ward.polygon.length < 6) return
  ctx.save()
  tracePoly(ctx, ward.polygon)
  ctx.fillStyle = pal.selected
  ctx.globalAlpha = 0.14
  ctx.fill()
  ctx.globalAlpha = 0.85
  ctx.strokeStyle = pal.selected
  ctx.lineWidth = 2
  ctx.setLineDash([6, 4])
  ctx.stroke()
  ctx.setLineDash([])
  ctx.restore()
}

function drawStreetsAndPlazas(ctx: CanvasRenderingContext2D, layout: CityLayout, cp: CityPalette): void {
  ctx.save()
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'

  // Pass 1: Street curbs/edges
  ctx.strokeStyle = cp.streetEdge
  for (const s of layout.streets) {
    ctx.lineWidth = s.width + 1.8
    tracePolyline(ctx, s.points)
    ctx.stroke()
  }

  // Pass 2: Street stone surface
  ctx.strokeStyle = cp.streetFill
  for (const s of layout.streets) {
    ctx.lineWidth = s.width
    tracePolyline(ctx, s.points)
    ctx.stroke()
  }

  // Paved plazas
  for (const pl of layout.plazas) {
    tracePoly(ctx, pl.polygon)
    ctx.fillStyle = cp.plazaFill
    ctx.fill()
    ctx.strokeStyle = cp.streetEdge
    ctx.lineWidth = 0.9
    ctx.stroke()
  }
  ctx.restore()
}

function drawBuildings(ctx: CanvasRenderingContext2D, layout: CityLayout, cp: CityPalette): void {
  // Pass 1: Directional drop shadows
  ctx.save()
  ctx.fillStyle = pal.shadow
  for (const ward of layout.wards) {
    for (const b of ward.buildings) {
      if (b.polygon.length < 6) continue
      ctx.beginPath()
      ctx.moveTo(b.polygon[0] + 1.8, b.polygon[1] + 2.1)
      for (let i = 2; i < b.polygon.length; i += 2) ctx.lineTo(b.polygon[i] + 1.8, b.polygon[i + 1] + 2.1)
      ctx.closePath()
      ctx.fill()
    }
  }
  ctx.restore()

  // Pass 2: Rooftops, crisp ink outlines & roof ridges
  ctx.save()
  ctx.lineJoin = 'round'
  for (const ward of layout.wards) {
    for (const b of ward.buildings) {
      if (b.polygon.length < 6) continue
      const roofIdx = Math.min(cp.roofPal.length - 1, Math.floor(b.shade * cp.roofPal.length))
      tracePoly(ctx, b.polygon)
      ctx.fillStyle = cp.roofPal[roofIdx]
      ctx.fill()
      ctx.strokeStyle = pal.ink
      ctx.lineWidth = 0.85
      ctx.stroke()

      // Subtle roof ridge line along the building's principal axis
      let sx = 0
      let sy = 0
      const n = b.polygon.length / 2
      for (let i = 0; i < n; i++) {
        sx += b.polygon[2 * i]
        sy += b.polygon[2 * i + 1]
      }
      const cx = sx / n
      const cy = sy / n
      const ca = Math.cos(b.ridgeAngle)
      const sa = Math.sin(b.ridgeAngle)
      let minU = Infinity
      let maxU = -Infinity
      for (let i = 0; i < n; i++) {
        const u = (b.polygon[2 * i] - cx) * ca + (b.polygon[2 * i + 1] - cy) * sa
        if (u < minU) minU = u
        if (u > maxU) maxU = u
      }
      const span = (maxU - minU) * 0.28
      if (span > 2.2) {
        ctx.beginPath()
        ctx.moveTo(cx - ca * span, cy - sa * span)
        ctx.lineTo(cx + ca * span, cy + sa * span)
        ctx.strokeStyle = pal.ink
        ctx.globalAlpha = 0.32
        ctx.lineWidth = 0.65
        ctx.stroke()
        ctx.globalAlpha = 1
      }
    }
  }
  ctx.restore()
}

function drawTrees(ctx: CanvasRenderingContext2D, city: CityRecord, layout: CityLayout, cp: CityPalette): void {
  const foliage =
    city.biome === Biome.MagicForest
      ? pal.magicFill
      : city.biome === Biome.MushroomForest
        ? pal.mushroomFill
        : city.biome === Biome.CrystalField
          ? pal.crystalFill
          : cp.foliage
  const isConifer = city.biome === Biome.Taiga || city.biome === Biome.Snow || city.biome === Biome.Tundra
  const isPalm = city.biome === Biome.Desert

  const drawTree = (x: number, y: number, r: number) => {
    // Shadow
    ctx.beginPath()
    ctx.arc(x + 1.4, y + 1.6, r * 0.95, 0, Math.PI * 2)
    ctx.fillStyle = pal.shadow
    ctx.fill()

    if (isPalm) {
      // Starburst desert palm rosette
      ctx.strokeStyle = pal.ink
      ctx.lineWidth = 0.85
      for (let k = 0; k < 6; k++) {
        const a = (k * Math.PI) / 3
        ctx.beginPath()
        ctx.moveTo(x, y)
        ctx.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r)
        ctx.stroke()
      }
      ctx.beginPath()
      ctx.arc(x, y, r * 0.28, 0, Math.PI * 2)
      ctx.fillStyle = foliage
      ctx.fill()
      return
    }

    if (isConifer) {
      // Spiky evergreen star crown
      ctx.beginPath()
      for (let k = 0; k < 12; k++) {
        const a = (k * Math.PI) / 6
        const rr = k % 2 === 0 ? r : r * 0.62
        if (k === 0) ctx.moveTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr)
        else ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr)
      }
      ctx.closePath()
      ctx.fillStyle = foliage
      ctx.fill()
      ctx.strokeStyle = pal.ink
      ctx.lineWidth = 0.75
      ctx.stroke()
      return
    }

    // Classic rounded deciduous canopy
    ctx.beginPath()
    ctx.arc(x, y, r, 0, Math.PI * 2)
    ctx.fillStyle = foliage
    ctx.fill()
    ctx.strokeStyle = pal.ink
    ctx.lineWidth = 0.75
    ctx.stroke()
  }

  ctx.save()
  for (const [x, y, r] of layout.outsideTrees) drawTree(x, y, r)
  for (const ward of layout.wards) {
    for (const [x, y, r] of ward.trees) drawTree(x, y, r)
  }
  ctx.restore()
}

function drawWalls(ctx: CanvasRenderingContext2D, layout: CityLayout, cp: CityPalette): void {
  const wall = layout.wall
  if (!wall) return

  ctx.save()
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'

  // 1. Wall shadow
  ctx.save()
  ctx.translate(2.2, 2.6)
  ctx.strokeStyle = pal.shadow
  ctx.lineWidth = 7.5
  for (const seg of wall.segments) {
    tracePolyline(ctx, seg)
    ctx.stroke()
  }
  ctx.restore()

  // 2. Heavy stone curtain wall (ink outer -> stone core -> inner battlement line)
  for (const seg of wall.segments) {
    tracePolyline(ctx, seg)
    ctx.strokeStyle = pal.ink
    ctx.lineWidth = 6.8
    ctx.stroke()
    ctx.strokeStyle = cp.wallFill
    ctx.lineWidth = 3.8
    ctx.stroke()
  }

  // 3. Round projecting bastion towers
  for (const t of wall.towers) {
    ctx.beginPath()
    ctx.arc(t.x + 1.8, t.y + 2, t.r, 0, Math.PI * 2)
    ctx.fillStyle = pal.shadow
    ctx.fill()

    ctx.beginPath()
    ctx.arc(t.x, t.y, t.r, 0, Math.PI * 2)
    ctx.fillStyle = cp.wallFill
    ctx.fill()
    ctx.strokeStyle = pal.ink
    ctx.lineWidth = 1.4
    ctx.stroke()

    ctx.beginPath()
    ctx.arc(t.x, t.y, t.r * 0.32, 0, Math.PI * 2)
    ctx.fillStyle = pal.ink
    ctx.fill()
  }

  // 4. Twin-towered fortified gatehouses
  for (const g of wall.gates) {
    ctx.save()
    ctx.translate(g.x, g.y)
    ctx.rotate(g.angle)
    // Open road passage through the wall
    ctx.fillStyle = cp.streetFill
    ctx.fillRect(-7, -5.5, 14, 11)
    // Twin flanking gate towers
    for (const sx of [-9, 9]) {
      ctx.beginPath()
      ctx.arc(sx, 0, 6.2, 0, Math.PI * 2)
      ctx.fillStyle = cp.wallFill
      ctx.fill()
      ctx.strokeStyle = pal.ink
      ctx.lineWidth = 1.4
      ctx.stroke()
      ctx.beginPath()
      ctx.arc(sx, 0, 2, 0, Math.PI * 2)
      ctx.fillStyle = pal.ink
      ctx.fill()
    }
    ctx.restore()
  }

  ctx.restore()
}

function drawBridges(ctx: CanvasRenderingContext2D, layout: CityLayout, cp: CityPalette): void {
  for (const b of layout.bridges) {
    ctx.save()
    ctx.translate(b.x, b.y)
    ctx.rotate(b.angle)
    const hl = b.length * 0.5
    const hw = b.width * 0.5

    // Shadow
    ctx.fillStyle = pal.shadow
    ctx.fillRect(-hl + 2, -hw + 2.5, b.length, b.width)

    // Stone bridge deck
    ctx.fillStyle = cp.bridgeFill
    ctx.fillRect(-hl, -hw, b.length, b.width)

    // Parapet stone walls on both sides
    ctx.strokeStyle = pal.ink
    ctx.lineWidth = 2
    ctx.beginPath()
    ctx.moveTo(-hl, -hw)
    ctx.lineTo(hl, -hw)
    ctx.moveTo(-hl, hw)
    ctx.lineTo(hl, hw)
    ctx.stroke()

    // Bridge abutment piers
    ctx.fillStyle = pal.ink
    for (const sx of [-hl, 0, hl]) {
      ctx.fillRect(sx - 1.4, -hw - 1.5, 2.8, 2.2)
      ctx.fillRect(sx - 1.4, hw - 0.7, 2.8, 2.2)
    }
    ctx.restore()
  }
}

function drawDistrictLabels(
  ctx: CanvasRenderingContext2D,
  city: CityRecord,
  layout: CityLayout,
  selection?: CitySel | null,
): void {
  ctx.save()
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'

  const placed: [number, number][] = []
  const sorted = [...layout.wards].sort((a, b) => (b.insideWall ? 1 : 0) - (a.insideWall ? 1 : 0) || b.area - a.area)

  for (const w of sorted) {
    const selected = selection?.type === 'ward' && selection.id === w.id
    if (!selected) {
      // Never draw a district name inside or overlapping an Iconic Building or its label!
      const hitsIconic = layout.iconics.some(
        (ic) =>
          Math.hypot(ic.x - w.center[0], ic.y - w.center[1]) < ic.precinctR + 18 ||
          Math.hypot(ic.x - w.center[0], ic.y + ic.radius + 14 - w.center[1]) < 30,
      )
      if (hitsIconic) continue
      const hitsPoi = city.pois.some((p) => Math.hypot(p.x - w.center[0], p.y - w.center[1]) < 34)
      if (hitsPoi) continue
      if (placed.some(([px, py]) => Math.hypot(px - w.center[0], py - w.center[1]) < 84)) continue
    }
    placed.push(w.center)
    ctx.font = w.insideWall ? `italic 12px ${MAP_FONT}` : `italic 10.5px ${MAP_FONT}`
    ctx.globalAlpha = selected ? 1 : 0.78
    haloText(ctx, w.name, w.center[0], w.center[1], 2.8, selected ? pal.selected : pal.ink)
  }
  ctx.restore()
}

// ---------------------------------------------------------------------------
// Urban POI badges (all 12 RPG POI kinds with crisp vector symbols)
// ---------------------------------------------------------------------------

function drawCityPoi(ctx: CanvasRenderingContext2D, poi: CityPoi, selected: boolean, textReady: boolean): void {
  const r = 8.5
  const ink = selected ? pal.selected : pal.ink

  ctx.save()
  ctx.translate(poi.x, poi.y)

  // Drop shadow
  ctx.beginPath()
  ctx.arc(1.2, 1.5, r, 0, Math.PI * 2)
  ctx.fillStyle = pal.shadow
  ctx.fill()

  // Parchment badge circle
  ctx.beginPath()
  ctx.arc(0, 0, r, 0, Math.PI * 2)
  ctx.fillStyle = pal.paper
  ctx.fill()
  ctx.strokeStyle = ink
  ctx.lineWidth = selected ? 2.1 : 1.35
  ctx.stroke()

  if (selected) {
    ctx.beginPath()
    ctx.arc(0, 0, r + 4.5, 0, Math.PI * 2)
    ctx.strokeStyle = pal.selected
    ctx.lineWidth = 1.6
    ctx.setLineDash([4, 3])
    ctx.stroke()
    ctx.setLineDash([])
  }

  // Distinct interior glyph
  drawPoiGlyph(ctx, poi.kind, ink)
  ctx.restore()

  if (textReady && poi.name.trim()) {
    ctx.save()
    ctx.font = `11.5px ${MAP_FONT}`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'top'
    haloText(ctx, poi.name, poi.x, poi.y + r + 3.5, 2.6, ink)
    ctx.restore()
  }
}

function drawPoiGlyph(ctx: CanvasRenderingContext2D, kind: CityPoiKind, ink: string): void {
  ctx.save()
  ctx.strokeStyle = ink
  ctx.fillStyle = ink
  ctx.lineWidth = 1.15
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'

  switch (kind) {
    case 'tavern':
      // Tankard mug
      ctx.strokeRect(-3.2, -2.8, 5, 6)
      ctx.beginPath()
      ctx.moveTo(1.8, -1.5)
      ctx.lineTo(3.8, -1.5)
      ctx.lineTo(3.8, 1.8)
      ctx.lineTo(1.8, 1.8)
      ctx.stroke()
      break
    case 'blacksmith':
      // Anvil silhouette
      ctx.beginPath()
      ctx.moveTo(-4.2, -1.8)
      ctx.lineTo(4.2, -1.8)
      ctx.lineTo(2.4, 0.5)
      ctx.lineTo(3.5, 3)
      ctx.lineTo(-3.5, 3)
      ctx.lineTo(-2.4, 0.5)
      ctx.closePath()
      ctx.fill()
      break
    case 'guild':
      // Diamond crest
      ctx.beginPath()
      ctx.moveTo(0, -4.5)
      ctx.lineTo(3.8, 0)
      ctx.lineTo(0, 4.5)
      ctx.lineTo(-3.8, 0)
      ctx.closePath()
      ctx.stroke()
      ctx.beginPath()
      ctx.arc(0, 0, 1.3, 0, Math.PI * 2)
      ctx.fill()
      break
    case 'temple':
      // Radiant cross
      ctx.beginPath()
      ctx.moveTo(0, -4.5)
      ctx.lineTo(0, 4.5)
      ctx.moveTo(-3.5, -1)
      ctx.lineTo(3.5, -1)
      ctx.stroke()
      break
    case 'market':
      // Balance scales
      ctx.beginPath()
      ctx.moveTo(0, -4)
      ctx.lineTo(0, 4)
      ctx.moveTo(-4, -2)
      ctx.lineTo(4, -2)
      ctx.moveTo(-4, -2)
      ctx.lineTo(-4.8, 1)
      ctx.lineTo(-3.2, 1)
      ctx.closePath()
      ctx.moveTo(4, -2)
      ctx.lineTo(3.2, 1)
      ctx.lineTo(4.8, 1)
      ctx.closePath()
      ctx.stroke()
      break
    case 'gate':
      // Archway
      ctx.beginPath()
      ctx.moveTo(-3.5, 4)
      ctx.lineTo(-3.5, -1)
      ctx.arc(0, -1, 3.5, Math.PI, 0)
      ctx.lineTo(3.5, 4)
      ctx.stroke()
      break
    case 'dock':
      // Anchor
      ctx.beginPath()
      ctx.moveTo(0, -4)
      ctx.lineTo(0, 4)
      ctx.moveTo(-2.5, -1.8)
      ctx.lineTo(2.5, -1.8)
      ctx.moveTo(-3.5, 1.8)
      ctx.quadraticCurveTo(0, 5, 3.5, 1.8)
      ctx.stroke()
      break
    case 'noble':
      // Crown
      ctx.beginPath()
      ctx.moveTo(-4, 2.8)
      ctx.lineTo(-4, -2.5)
      ctx.lineTo(-1.5, 0)
      ctx.lineTo(0, -3.5)
      ctx.lineTo(1.5, 0)
      ctx.lineTo(4, -2.5)
      ctx.lineTo(4, 2.8)
      ctx.closePath()
      ctx.fill()
      break
    case 'arcane':
      // 4-point arcane star
      ctx.beginPath()
      for (let i = 0; i < 8; i++) {
        const a = (i * Math.PI) / 4
        const rr = i % 2 === 0 ? 4.6 : 1.5
        if (i === 0) ctx.moveTo(Math.cos(a) * rr, Math.sin(a) * rr)
        else ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr)
      }
      ctx.closePath()
      ctx.fill()
      break
    case 'barracks':
      // Shield
      ctx.beginPath()
      ctx.moveTo(-3.6, -3.6)
      ctx.lineTo(3.6, -3.6)
      ctx.lineTo(3.6, 0.4)
      ctx.lineTo(0, 4.4)
      ctx.lineTo(-3.6, 0.4)
      ctx.closePath()
      ctx.stroke()
      break
    case 'square':
      // Concentric fountain circle
      ctx.beginPath()
      ctx.arc(0, 0, 3.8, 0, Math.PI * 2)
      ctx.stroke()
      ctx.beginPath()
      ctx.arc(0, 0, 1.4, 0, Math.PI * 2)
      ctx.fill()
      break
    default:
      // Pin dot
      ctx.beginPath()
      ctx.arc(0, 0, 2.8, 0, Math.PI * 2)
      ctx.fill()
      break
  }
  ctx.restore()
}

// ---------------------------------------------------------------------------
// City Furniture: metric scale bar, compass rose & ornamental parchment frame
// ---------------------------------------------------------------------------

function drawMetricScaleBar(ctx: CanvasRenderingContext2D, layout: CityLayout, textReady: boolean): void {
  const maxMeters = layout.width * 0.18 * layout.metersPerUnit
  const nice = [25, 50, 100, 150, 200, 250, 300, 400, 500, 750, 1000]
  let meters = nice[0]
  for (const n of nice) if (n <= maxMeters) meters = n
  const units = meters / layout.metersPerUnit
  const label = meters >= 1000 ? `${meters / 1000} km` : `${meters} m`

  const barH = 6
  const x = 26
  const y = layout.height - 28

  ctx.save()
  ctx.globalAlpha = 0.82
  ctx.fillStyle = pal.paper
  ctx.fillRect(x - 8, y - 24, units + 16, barH + 30)
  ctx.globalAlpha = 1

  const parts = 4
  for (let i = 0; i < parts; i++) {
    ctx.fillStyle = i % 2 ? pal.paper : pal.ink
    ctx.fillRect(x + (i * units) / parts, y, units / parts, barH)
  }
  ctx.strokeStyle = pal.ink
  ctx.lineWidth = 1.2
  ctx.strokeRect(x, y, units, barH)

  if (textReady) {
    ctx.font = `14px ${MAP_FONT}`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'alphabetic'
    haloText(ctx, label, x + units / 2, y - 5, 2.6)
  }
  ctx.restore()
}

function drawCityCompass(ctx: CanvasRenderingContext2D, layout: CityLayout, textReady: boolean): void {
  const r = 28
  const cx = layout.width - 54
  const cy = 62

  ctx.save()
  ctx.lineJoin = 'round'
  ctx.strokeStyle = pal.ink
  ctx.lineWidth = 1.15
  ctx.beginPath()
  ctx.arc(cx, cy, r * 0.62, 0, Math.PI * 2)
  ctx.globalAlpha = 0.82
  ctx.fillStyle = pal.paper
  ctx.fill()
  ctx.globalAlpha = 1
  ctx.stroke()

  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4 - Math.PI / 2
    const len = i % 2 ? r * 0.54 : r
    const side = len * 0.2
    for (const [dir, fill] of [
      [1, pal.ink],
      [-1, pal.paper],
    ] as const) {
      ctx.beginPath()
      ctx.moveTo(cx, cy)
      ctx.lineTo(cx + Math.cos(a) * len, cy + Math.sin(a) * len)
      ctx.lineTo(cx + Math.cos(a + (dir * Math.PI) / 2) * side, cy + Math.sin(a + (dir * Math.PI) / 2) * side)
      ctx.closePath()
      ctx.fillStyle = fill
      ctx.fill()
      ctx.stroke()
    }
  }
  if (textReady) {
    ctx.font = `17px ${MAP_FONT}`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'bottom'
    haloText(ctx, 'N', cx, cy - r - 2, 2.6)
  }
  ctx.restore()
}

function drawCityFrame(
  ctx: CanvasRenderingContext2D,
  city: CityRecord,
  layout: CityLayout,
  p: number,
  textReady: boolean,
): void {
  const { width: W, height: H } = layout
  const rect = (inset: number) => [-p + inset, -p + inset, W + 2 * (p - inset), H + 2 * (p - inset)] as const
  ctx.save()
  ctx.fillStyle = pal.mount
  ctx.fillRect(-p, -p, W + 2 * p, p)
  ctx.fillRect(-p, H, W + 2 * p, p)
  ctx.fillRect(-p, 0, p, H)
  ctx.fillRect(W, 0, p, H)

  ctx.strokeStyle = pal.ink
  ctx.lineWidth = p * 0.05
  ctx.strokeRect(...rect(p * 0.12))
  ctx.lineWidth = p * 0.015
  ctx.strokeRect(...rect(p * 0.22))
  ctx.lineWidth = p * 0.03
  ctx.strokeRect(0, 0, W, H)

  const d = p * 0.16
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      const x = sx < 0 ? -p * 0.88 : W + p * 0.88
      const y = sy < 0 ? -p * 0.88 : H + p * 0.88
      ctx.beginPath()
      ctx.moveTo(x, y - d)
      ctx.lineTo(x + d, y)
      ctx.lineTo(x, y + d)
      ctx.lineTo(x - d, y)
      ctx.closePath()
      ctx.fillStyle = pal.ink
      ctx.fill()
    }
  }

  const title = city.name.trim() || city.seed
  if (textReady && title) {
    ctx.font = `${p * 0.44}px ${MAP_FONT}`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    haloText(ctx, title, W / 2, -p * 0.4, p * 0.08)
  }
  ctx.restore()
}
