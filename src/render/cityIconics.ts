// Top-down architectural vector engravings for all 9 Iconic Building / Monument types.
// Uses only SvgContext-compatible Canvas2D primitives so Canvas, SVG export, PNG export,
// and Node headless MCP previews produce identical crisp vector linework.
import { buildIconicPrecinctPolygon, type PlacedIconic } from '../core/cityGen'
import { MAP_FONT } from './fonts'
import { pal } from './palette'
import { haloText } from './places'

export interface IconicPalette {
  plazaFill: string
  roofMain: string
  roofAccent: string
  stoneLight: string
  stoneDark: string
  foliage: string
  gold: string
}

function drawPolygonPath(ctx: CanvasRenderingContext2D, pts: readonly number[]): void {
  ctx.beginPath()
  ctx.moveTo(pts[0], pts[1])
  for (let i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1])
  ctx.closePath()
}

function regularPolygon(r: number, sides: number, rot = 0): number[] {
  const out: number[] = []
  for (let i = 0; i < sides; i++) {
    const a = rot + (i * Math.PI * 2) / sides
    out.push(Math.cos(a) * r, Math.sin(a) * r)
  }
  return out
}

/** Draws one placed Iconic Building or Monument (precinct, mole, shadow, top-down architecture, selection ring). */
export function drawPlacedIconic(
  ctx: CanvasRenderingContext2D,
  placed: PlacedIconic,
  colors: IconicPalette,
  selected: boolean,
): void {
  const { x, y, angle, radius: R, precinctPoly, frontExtent, iconic, mole } = placed

  ctx.save()

  // 1. Optional stone breakwater mole connecting a coastal lighthouse to shore.
  if (mole) {
    const dx = mole.x1 - mole.x0
    const dy = mole.y1 - mole.y0
    const len = Math.max(1, Math.hypot(dx, dy))
    const nx = (-dy / len) * (mole.width * 0.5)
    const ny = (dx / len) * (mole.width * 0.5)
    const poly = [
      mole.x0 + nx,
      mole.y0 + ny,
      mole.x1 + nx * 0.85,
      mole.y1 + ny * 0.85,
      mole.x1 - nx * 0.85,
      mole.y1 - ny * 0.85,
      mole.x0 - nx,
      mole.y0 - ny,
    ]
    ctx.fillStyle = colors.stoneLight
    ctx.strokeStyle = pal.ink
    ctx.lineWidth = 1.2
    drawPolygonPath(ctx, poly)
    ctx.fill()
    ctx.stroke()
  }

  // 2. Reserved opaque paved plaza matching the landmark's true architectural shape (skip over sea for coastal lighthouse).
  if (!mole && precinctPoly.length >= 6) {
    ctx.save()
    drawPolygonPath(ctx, precinctPoly)
    ctx.fillStyle = colors.plazaFill
    ctx.fill()
    ctx.strokeStyle = pal.ink
    ctx.globalAlpha = 0.42
    ctx.lineWidth = 0.95
    ctx.stroke()
    ctx.restore()
  }

  ctx.translate(x, y)
  ctx.rotate(angle)
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'

  switch (iconic.kind) {
    case 'academy':
      drawAcademy(ctx, R, colors)
      break
    case 'citadel':
      drawCitadel(ctx, R, colors)
      break
    case 'cathedral':
      drawCathedral(ctx, R, colors)
      break
    case 'arena':
      drawArena(ctx, R, colors)
      break
    case 'library':
      drawLibrary(ctx, R, colors)
      break
    case 'lighthouse':
      drawLighthouse(ctx, R, colors)
      break
    case 'monument':
      drawMonument(ctx, R, colors)
      break
    case 'sacred_tree':
      drawSacredTree(ctx, R, colors)
      break
    case 'grand_market':
      drawGrandMarket(ctx, R, colors)
      break
  }

  ctx.restore()

  // 3. Shape-matched dashed selection outline + interactive rotation handles on opposite extremities.
  if (selected) {
    const selShape = buildIconicPrecinctPolygon(iconic.kind, x, y, angle, R, 1.08)
    const handleDist = frontExtent * 1.08
    ctx.save()
    ctx.strokeStyle = pal.selected
    ctx.lineWidth = 2.2
    ctx.setLineDash([6, 4])
    drawPolygonPath(ctx, selShape.poly)
    ctx.stroke()
    ctx.setLineDash([])

    // Two rotation handle knobs along the building's axis (drag any handle or outline edge to rotate!).
    for (const dir of [1, -1]) {
      const hx = x + Math.cos(angle) * handleDist * dir
      const hy = y + Math.sin(angle) * handleDist * dir
      const hr = dir === 1 ? 6.5 : 5
      ctx.beginPath()
      ctx.arc(hx, hy, hr, 0, Math.PI * 2)
      ctx.fillStyle = pal.paper
      ctx.fill()
      ctx.strokeStyle = pal.selected
      ctx.lineWidth = 2
      ctx.stroke()
      if (dir === 1) {
        ctx.beginPath()
        ctx.arc(hx, hy, 2.8, -Math.PI * 0.7, Math.PI * 0.7)
        ctx.strokeStyle = pal.selected
        ctx.lineWidth = 1.2
        ctx.stroke()
      }
    }
    ctx.restore()
  }
}

/** Draws the iconic building's title label cleanly below its precinct. */
export function drawIconicLabel(
  ctx: CanvasRenderingContext2D,
  placed: PlacedIconic,
  selected: boolean,
): void {
  const name = placed.iconic.name.trim()
  if (!name) return
  ctx.save()
  ctx.font = `italic 600 13px ${MAP_FONT}`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'top'
  const y = placed.y + placed.radius + 7
  haloText(ctx, name, placed.x, y, 3.2, selected ? pal.selected : pal.ink)
  ctx.restore()
}

// ---------------------------------------------------------------------------
// 1. Academia Arcana / Universidade — cloister courtyard + wings + observatory dome
// ---------------------------------------------------------------------------
function drawAcademy(ctx: CanvasRenderingContext2D, R: number, c: IconicPalette): void {
  const w = R * 0.95
  const h = R * 0.72
  const wing = R * 0.25

  // Drop shadow
  ctx.fillStyle = pal.shadow
  ctx.fillRect(-w + 3, -h + 3, w * 2, h * 2)

  // Outer quadrangle wings
  ctx.fillStyle = c.roofMain
  ctx.strokeStyle = pal.ink
  ctx.lineWidth = 1.3
  ctx.fillRect(-w, -h, w * 2, h * 2)
  ctx.strokeRect(-w, -h, w * 2, h * 2)

  // Roof ridge lines along all 4 quadrangle wings
  ctx.strokeStyle = pal.ink
  ctx.globalAlpha = 0.55
  ctx.lineWidth = 0.85
  ctx.strokeRect(-w + wing * 0.5, -h + wing * 0.5, w * 2 - wing, h * 2 - wing)
  ctx.globalAlpha = 1

  // Inner cloister courtyard & botanical garden
  const cw = w - wing
  const ch = h - wing
  ctx.fillStyle = c.plazaFill
  ctx.fillRect(-cw, -ch, cw * 2, ch * 2)
  ctx.strokeStyle = pal.ink
  ctx.lineWidth = 1
  ctx.strokeRect(-cw, -ch, cw * 2, ch * 2)

  // Cloister garden cross paths + corner greenery
  ctx.fillStyle = c.foliage
  ctx.globalAlpha = 0.75
  const gx = cw * 0.52
  const gy = ch * 0.52
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      ctx.fillRect(sx > 0 ? cw * 0.14 : -cw * 0.14 - gx * 0.7, sy > 0 ? ch * 0.14 : -ch * 0.14 - gy * 0.7, gx * 0.7, gy * 0.7)
    }
  }
  ctx.globalAlpha = 1

  // Central Arcane Observatory Tower (octagonal dome)
  const tr = R * 0.32
  const oct = regularPolygon(tr, 8, Math.PI / 8)
  ctx.fillStyle = pal.shadow
  ctx.save()
  ctx.translate(2, 2.5)
  drawPolygonPath(ctx, oct)
  ctx.fill()
  ctx.restore()

  ctx.fillStyle = c.roofAccent
  ctx.strokeStyle = pal.ink
  ctx.lineWidth = 1.25
  drawPolygonPath(ctx, oct)
  ctx.fill()
  ctx.stroke()

  // Celestial 4-point star emblem on dome
  ctx.beginPath()
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4
    const rr = i % 2 === 0 ? tr * 0.65 : tr * 0.22
    if (i === 0) ctx.moveTo(Math.cos(a) * rr, Math.sin(a) * rr)
    else ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr)
  }
  ctx.closePath()
  ctx.fillStyle = c.gold
  ctx.fill()
  ctx.strokeStyle = pal.ink
  ctx.lineWidth = 0.6
  ctx.stroke()

  // 4 small corner turrets
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      ctx.beginPath()
      ctx.arc(sx * w, sy * h, R * 0.12, 0, Math.PI * 2)
      ctx.fillStyle = c.roofAccent
      ctx.fill()
      ctx.strokeStyle = pal.ink
      ctx.lineWidth = 1
      ctx.stroke()
    }
  }
}

// ---------------------------------------------------------------------------
// 2. Cidadela / Palácio Real — fortified inner curtain wall, corner bastions & keep
// ---------------------------------------------------------------------------
function drawCitadel(ctx: CanvasRenderingContext2D, R: number, c: IconicPalette): void {
  const outer = regularPolygon(R * 0.98, 6, Math.PI / 6)

  // Drop shadow
  ctx.save()
  ctx.translate(3.5, 4)
  drawPolygonPath(ctx, outer)
  ctx.fillStyle = pal.shadow
  ctx.fill()
  ctx.restore()

  // Inner courtyard filled with pale stone
  drawPolygonPath(ctx, outer)
  ctx.fillStyle = c.stoneLight
  ctx.fill()
  ctx.strokeStyle = pal.ink
  ctx.lineWidth = 3.2
  ctx.stroke()
  ctx.strokeStyle = c.plazaFill
  ctx.lineWidth = 1.2
  ctx.stroke()

  // 6 round defensive bastion towers on the corners
  for (let i = 0; i < outer.length; i += 2) {
    const tx = outer[i]
    const ty = outer[i + 1]
    ctx.beginPath()
    ctx.arc(tx, ty, R * 0.16, 0, Math.PI * 2)
    ctx.fillStyle = c.stoneDark
    ctx.fill()
    ctx.strokeStyle = pal.ink
    ctx.lineWidth = 1.2
    ctx.stroke()
    ctx.beginPath()
    ctx.arc(tx, ty, R * 0.06, 0, Math.PI * 2)
    ctx.fillStyle = pal.ink
    ctx.fill()
  }

  // Grand rectangular Royal Keep in the center
  const kw = R * 0.44
  const kh = R * 0.34
  ctx.fillStyle = pal.shadow
  ctx.fillRect(-kw + 2.5, -kh + 3, kw * 2, kh * 2)

  ctx.fillStyle = c.roofAccent
  ctx.strokeStyle = pal.ink
  ctx.lineWidth = 1.4
  ctx.fillRect(-kw, -kh, kw * 2, kh * 2)
  ctx.strokeRect(-kw, -kh, kw * 2, kh * 2)

  // Pitched roof ridges on the keep
  ctx.beginPath()
  ctx.moveTo(-kw, -kh)
  ctx.lineTo(-kw * 0.45, 0)
  ctx.lineTo(kw * 0.45, 0)
  ctx.lineTo(kw, -kh)
  ctx.moveTo(-kw, kh)
  ctx.lineTo(-kw * 0.45, 0)
  ctx.moveTo(kw, kh)
  ctx.lineTo(kw * 0.45, 0)
  ctx.strokeStyle = pal.ink
  ctx.lineWidth = 0.85
  ctx.stroke()

  // Central keep turret
  ctx.beginPath()
  ctx.arc(0, 0, R * 0.14, 0, Math.PI * 2)
  ctx.fillStyle = c.stoneLight
  ctx.fill()
  ctx.strokeStyle = pal.ink
  ctx.lineWidth = 1.1
  ctx.stroke()
}

// ---------------------------------------------------------------------------
// 3. Grande Catedral / Templo — Latin cross nave, transept, apse, buttresses & twin towers
// ---------------------------------------------------------------------------
function drawCathedral(ctx: CanvasRenderingContext2D, R: number, c: IconicPalette): void {
  const naveLen = R * 0.92
  const naveW = R * 0.28
  const transLen = R * 0.72
  const transW = R * 0.25
  const transX = R * 0.16

  const drawCross = (ox: number, oy: number) => {
    ctx.beginPath()
    ctx.rect(-naveLen * 0.85 + ox, -naveW + oy, naveLen * 1.55, naveW * 2)
    ctx.rect(transX - transW + ox, -transLen + oy, transW * 2, transLen * 2)
    ctx.arc(naveLen * 0.7 + ox, oy, naveW * 0.92, -Math.PI / 2, Math.PI / 2)
  }

  // Drop shadow
  ctx.fillStyle = pal.shadow
  drawCross(3, 3.5)
  ctx.fill()

  // Main cruciform cathedral roof
  ctx.fillStyle = c.roofMain
  ctx.strokeStyle = pal.ink
  ctx.lineWidth = 1.35
  // Draw nave, apse and transept as clean merged silhouette
  ctx.beginPath()
  ctx.moveTo(-naveLen * 0.85, -naveW)
  ctx.lineTo(transX - transW, -naveW)
  ctx.lineTo(transX - transW, -transLen)
  ctx.lineTo(transX + transW, -transLen)
  ctx.lineTo(transX + transW, -naveW)
  ctx.lineTo(naveLen * 0.7, -naveW)
  ctx.arc(naveLen * 0.7, 0, naveW, -Math.PI / 2, Math.PI / 2)
  ctx.lineTo(transX + transW, naveW)
  ctx.lineTo(transX + transW, transLen)
  ctx.lineTo(transX - transW, transLen)
  ctx.lineTo(transX - transW, naveW)
  ctx.lineTo(-naveLen * 0.85, naveW)
  ctx.closePath()
  ctx.fill()
  ctx.stroke()

  // Cruciform roof ridge & buttress ribs
  ctx.strokeStyle = pal.ink
  ctx.lineWidth = 0.95
  ctx.beginPath()
  ctx.moveTo(-naveLen * 0.85, 0)
  ctx.lineTo(naveLen * 0.7 + naveW * 0.8, 0)
  ctx.moveTo(transX, -transLen)
  ctx.lineTo(transX, transLen)
  ctx.stroke()

  // Buttress ticks along the nave
  ctx.lineWidth = 0.8
  for (let bx = -naveLen * 0.6; bx < transX - transW - 2; bx += R * 0.22) {
    ctx.beginPath()
    ctx.moveTo(bx, -naveW - 3.5)
    ctx.lineTo(bx, -naveW)
    ctx.moveTo(bx, naveW)
    ctx.lineTo(bx, naveW + 3.5)
    ctx.stroke()
  }

  // Twin western bell towers
  const tw = R * 0.22
  for (const sy of [-1, 1]) {
    ctx.fillStyle = c.roofAccent
    ctx.fillRect(-naveLen * 0.88, sy * (naveW * 0.55) - tw * 0.5, tw, tw)
    ctx.strokeStyle = pal.ink
    ctx.lineWidth = 1.1
    ctx.strokeRect(-naveLen * 0.88, sy * (naveW * 0.55) - tw * 0.5, tw, tw)
  }

  // Crossing spire / lantern
  ctx.beginPath()
  ctx.arc(transX, 0, R * 0.14, 0, Math.PI * 2)
  ctx.fillStyle = c.gold
  ctx.fill()
  ctx.strokeStyle = pal.ink
  ctx.lineWidth = 1
  ctx.stroke()
}

// ---------------------------------------------------------------------------
// 4. Arena / Coliseu — elliptical double-ring amphitheater with tiered seating ribs
// ---------------------------------------------------------------------------
function drawArena(ctx: CanvasRenderingContext2D, R: number, c: IconicPalette): void {
  ctx.save()
  ctx.scale(1.16, 0.86)

  // Drop shadow
  ctx.beginPath()
  ctx.arc(2.5, 3.5, R * 0.92, 0, Math.PI * 2)
  ctx.fillStyle = pal.shadow
  ctx.fill()

  // Outer seating tier ring
  ctx.beginPath()
  ctx.arc(0, 0, R * 0.92, 0, Math.PI * 2)
  ctx.fillStyle = c.stoneDark
  ctx.fill()
  ctx.strokeStyle = pal.ink
  ctx.lineWidth = 1.5
  ctx.stroke()

  // Middle concentric seating ring
  ctx.beginPath()
  ctx.arc(0, 0, R * 0.72, 0, Math.PI * 2)
  ctx.fillStyle = c.stoneLight
  ctx.fill()
  ctx.strokeStyle = pal.ink
  ctx.lineWidth = 0.85
  ctx.stroke()

  // 16 radial seating aisle ribs
  ctx.strokeStyle = pal.ink
  ctx.globalAlpha = 0.6
  ctx.lineWidth = 0.75
  for (let i = 0; i < 16; i++) {
    const a = (i * Math.PI * 2) / 16
    ctx.beginPath()
    ctx.moveTo(Math.cos(a) * R * 0.52, Math.sin(a) * R * 0.52)
    ctx.lineTo(Math.cos(a) * R * 0.92, Math.sin(a) * R * 0.92)
    ctx.stroke()
  }
  ctx.globalAlpha = 1

  // Sandy central arena floor
  ctx.beginPath()
  ctx.arc(0, 0, R * 0.52, 0, Math.PI * 2)
  ctx.fillStyle = c.plazaFill
  ctx.fill()
  ctx.strokeStyle = pal.ink
  ctx.lineWidth = 1.2
  ctx.stroke()

  // 4 cardinal entrance gates
  ctx.fillStyle = c.roofAccent
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2
    const gx = Math.cos(a) * R * 0.88
    const gy = Math.sin(a) * R * 0.88
    ctx.fillRect(gx - 4, gy - 4, 8, 8)
    ctx.strokeRect(gx - 4, gy - 4, 8, 8)
  }

  ctx.restore()
}

// ---------------------------------------------------------------------------
// 5. Grande Biblioteca / Arquivo — rotunda dome + colonnade ring + reading wings
// ---------------------------------------------------------------------------
function drawLibrary(ctx: CanvasRenderingContext2D, R: number, c: IconicPalette): void {
  const wingW = R * 1.05
  const wingH = R * 0.34

  // Shadow
  ctx.fillStyle = pal.shadow
  ctx.fillRect(-wingW + 2.5, -wingH + 3, wingW * 2, wingH * 2)
  ctx.beginPath()
  ctx.arc(2.5, 3, R * 0.68, 0, Math.PI * 2)
  ctx.fill()

  // Flanking reading hall wings
  ctx.fillStyle = c.roofMain
  ctx.strokeStyle = pal.ink
  ctx.lineWidth = 1.25
  ctx.fillRect(-wingW, -wingH, wingW * 2, wingH * 2)
  ctx.strokeRect(-wingW, -wingH, wingW * 2, wingH * 2)
  ctx.beginPath()
  ctx.moveTo(-wingW, 0)
  ctx.lineTo(wingW, 0)
  ctx.strokeStyle = pal.ink
  ctx.lineWidth = 0.8
  ctx.stroke()

  // Circular colonnade plinth
  ctx.beginPath()
  ctx.arc(0, 0, R * 0.68, 0, Math.PI * 2)
  ctx.fillStyle = c.stoneLight
  ctx.fill()
  ctx.strokeStyle = pal.ink
  ctx.lineWidth = 1.2
  ctx.stroke()

  // Colonnade pillars around rim
  for (let i = 0; i < 12; i++) {
    const a = (i * Math.PI * 2) / 12
    ctx.beginPath()
    ctx.arc(Math.cos(a) * R * 0.6, Math.sin(a) * R * 0.6, 1.8, 0, Math.PI * 2)
    ctx.fillStyle = pal.ink
    ctx.fill()
  }

  // Grand central rotunda dome with radiating ribs
  ctx.beginPath()
  ctx.arc(0, 0, R * 0.5, 0, Math.PI * 2)
  ctx.fillStyle = c.roofAccent
  ctx.fill()
  ctx.strokeStyle = pal.ink
  ctx.lineWidth = 1.2
  ctx.stroke()

  ctx.strokeStyle = pal.ink
  ctx.globalAlpha = 0.55
  ctx.lineWidth = 0.75
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4
    ctx.beginPath()
    ctx.moveTo(0, 0)
    ctx.lineTo(Math.cos(a) * R * 0.5, Math.sin(a) * R * 0.5)
    ctx.stroke()
  }
  ctx.globalAlpha = 1

  ctx.beginPath()
  ctx.arc(0, 0, R * 0.13, 0, Math.PI * 2)
  ctx.fillStyle = c.gold
  ctx.fill()
  ctx.strokeStyle = pal.ink
  ctx.lineWidth = 0.9
  ctx.stroke()
}

// ---------------------------------------------------------------------------
// 6. Grande Farol / Colosso — stepped octagonal harbor tower + radiating beacon rays
// ---------------------------------------------------------------------------
function drawLighthouse(ctx: CanvasRenderingContext2D, R: number, c: IconicPalette): void {
  const baseOct = regularPolygon(R * 0.96, 8, Math.PI / 8)

  // Drop shadow
  ctx.save()
  ctx.translate(2.5, 3)
  drawPolygonPath(ctx, baseOct)
  ctx.fillStyle = pal.shadow
  ctx.fill()
  ctx.restore()

  // Stepped masonry plinth
  drawPolygonPath(ctx, baseOct)
  ctx.fillStyle = c.stoneDark
  ctx.fill()
  ctx.strokeStyle = pal.ink
  ctx.lineWidth = 1.35
  ctx.stroke()

  // Radiating beacon rays
  ctx.strokeStyle = c.gold
  ctx.globalAlpha = 0.75
  ctx.lineWidth = 1.4
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4
    ctx.beginPath()
    ctx.moveTo(Math.cos(a) * R * 0.52, Math.sin(a) * R * 0.52)
    ctx.lineTo(Math.cos(a) * R * 1.28, Math.sin(a) * R * 1.28)
    ctx.stroke()
  }
  ctx.globalAlpha = 1

  // Upper circular tower gallery
  ctx.beginPath()
  ctx.arc(0, 0, R * 0.62, 0, Math.PI * 2)
  ctx.fillStyle = c.stoneLight
  ctx.fill()
  ctx.strokeStyle = pal.ink
  ctx.lineWidth = 1.2
  ctx.stroke()

  // Glowing lantern chamber
  ctx.beginPath()
  ctx.arc(0, 0, R * 0.34, 0, Math.PI * 2)
  ctx.fillStyle = c.gold
  ctx.fill()
  ctx.strokeStyle = pal.ink
  ctx.lineWidth = 1
  ctx.stroke()
}

// ---------------------------------------------------------------------------
// 7. Monumento / Obelisco — radial stone plaza + tiered pedestal + 4-facet obelisk
// ---------------------------------------------------------------------------
function drawMonument(ctx: CanvasRenderingContext2D, R: number, c: IconicPalette): void {
  // Radial plaza stone ring & spokes
  ctx.strokeStyle = pal.ink
  ctx.globalAlpha = 0.38
  ctx.lineWidth = 0.8
  ctx.beginPath()
  ctx.arc(0, 0, R * 1.05, 0, Math.PI * 2)
  ctx.stroke()
  for (let i = 0; i < 12; i++) {
    const a = (i * Math.PI * 2) / 12
    ctx.beginPath()
    ctx.moveTo(Math.cos(a) * R * 0.58, Math.sin(a) * R * 0.58)
    ctx.lineTo(Math.cos(a) * R * 1.05, Math.sin(a) * R * 1.05)
    ctx.stroke()
  }
  ctx.globalAlpha = 1

  // Tiered octagonal pedestal
  const ped = regularPolygon(R * 0.62, 8, Math.PI / 8)
  ctx.save()
  ctx.translate(2.5, 3)
  drawPolygonPath(ctx, ped)
  ctx.fillStyle = pal.shadow
  ctx.fill()
  ctx.restore()

  drawPolygonPath(ctx, ped)
  ctx.fillStyle = c.stoneLight
  ctx.fill()
  ctx.strokeStyle = pal.ink
  ctx.lineWidth = 1.2
  ctx.stroke()

  // Square obelisk pyramid (top-down 4 triangular facets with directional shading)
  const s = R * 0.34
  const facets: { pts: number[]; fill: string }[] = [
    { pts: [-s, -s, s, -s, 0, 0], fill: c.stoneLight },
    { pts: [-s, -s, 0, 0, -s, s], fill: c.plazaFill },
    { pts: [s, -s, s, s, 0, 0], fill: c.stoneDark },
    { pts: [-s, s, 0, 0, s, s], fill: c.roofAccent },
  ]
  for (const f of facets) {
    drawPolygonPath(ctx, f.pts)
    ctx.fillStyle = f.fill
    ctx.fill()
    ctx.strokeStyle = pal.ink
    ctx.lineWidth = 0.85
    ctx.stroke()
  }
}

// ---------------------------------------------------------------------------
// 8. Árvore Sagrada — circular sanctuary grove + layered canopy + glowing crest
// ---------------------------------------------------------------------------
function drawSacredTree(ctx: CanvasRenderingContext2D, R: number, c: IconicPalette): void {
  // Sanctuary stone ring & 4 garden paths
  ctx.beginPath()
  ctx.arc(0, 0, R * 1.02, 0, Math.PI * 2)
  ctx.fillStyle = c.plazaFill
  ctx.fill()
  ctx.strokeStyle = pal.ink
  ctx.lineWidth = 1.2
  ctx.stroke()

  ctx.strokeStyle = pal.ink
  ctx.globalAlpha = 0.4
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.moveTo(-R * 1.02, 0)
  ctx.lineTo(R * 1.02, 0)
  ctx.moveTo(0, -R * 1.02)
  ctx.lineTo(0, R * 1.02)
  ctx.stroke()
  ctx.globalAlpha = 1

  // Canopy drop shadow
  ctx.beginPath()
  ctx.arc(3, 3.5, R * 0.78, 0, Math.PI * 2)
  ctx.fillStyle = pal.shadow
  ctx.fill()

  // Multi-lobed ancient tree crown
  const lobes = 7
  ctx.fillStyle = c.foliage
  ctx.strokeStyle = pal.ink
  ctx.lineWidth = 1.2
  for (let i = 0; i < lobes; i++) {
    const a = (i * Math.PI * 2) / lobes
    ctx.beginPath()
    ctx.arc(Math.cos(a) * R * 0.38, Math.sin(a) * R * 0.38, R * 0.42, 0, Math.PI * 2)
    ctx.fill()
    ctx.stroke()
  }
  ctx.beginPath()
  ctx.arc(0, 0, R * 0.48, 0, Math.PI * 2)
  ctx.fill()
  ctx.stroke()

  // Glowing sacred core blossom
  ctx.beginPath()
  ctx.arc(0, 0, R * 0.16, 0, Math.PI * 2)
  ctx.fillStyle = c.gold
  ctx.fill()
  ctx.strokeStyle = pal.ink
  ctx.lineWidth = 0.85
  ctx.stroke()
}

// ---------------------------------------------------------------------------
// 9. Grande Mercado / Guilda — vaulted market hall + colonnaded pavilions around square
// ---------------------------------------------------------------------------
function drawGrandMarket(ctx: CanvasRenderingContext2D, R: number, c: IconicPalette): void {
  const hw = R * 0.72
  const hh = R * 0.36

  // Central vaulted market hall
  ctx.fillStyle = pal.shadow
  ctx.fillRect(-hw + 2.5, -hh + 3, hw * 2, hh * 2)

  ctx.fillStyle = c.roofAccent
  ctx.strokeStyle = pal.ink
  ctx.lineWidth = 1.3
  ctx.fillRect(-hw, -hh, hw * 2, hh * 2)
  ctx.strokeRect(-hw, -hh, hw * 2, hh * 2)

  // Hip-roof ridges
  ctx.strokeStyle = pal.ink
  ctx.lineWidth = 0.85
  ctx.beginPath()
  ctx.moveTo(-hw, -hh)
  ctx.lineTo(-hw * 0.55, 0)
  ctx.lineTo(hw * 0.55, 0)
  ctx.lineTo(hw, -hh)
  ctx.moveTo(-hw, hh)
  ctx.lineTo(-hw * 0.55, 0)
  ctx.moveTo(hw, hh)
  ctx.lineTo(hw * 0.55, 0)
  ctx.stroke()

  // 4 flanking market stall pavilions (two north, two south)
  const sw = R * 0.34
  const sh = R * 0.18
  for (const sy of [-1, 1]) {
    for (const sx of [-1, 1]) {
      const x0 = sx * R * 0.42 - sw * 0.5
      const y0 = sy * (hh + R * 0.24) - sh * 0.5
      ctx.fillStyle = pal.shadow
      ctx.fillRect(x0 + 1.5, y0 + 2, sw, sh)
      ctx.fillStyle = c.roofMain
      ctx.fillRect(x0, y0, sw, sh)
      ctx.strokeStyle = pal.ink
      ctx.lineWidth = 1
      ctx.strokeRect(x0, y0, sw, sh)
    }
  }
}
