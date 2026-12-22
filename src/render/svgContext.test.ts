import { beforeAll, describe, expect, it, vi } from 'vitest'
import { generate } from '../core/generate'
import { addLabel, addMarker, addRiver, addRoute, patchItem } from '../core/items'
import { findRiverPath } from '../core/rivers'
import { generateRoads } from '../core/routes'
import { patchSettings } from '../core/settings'
import { PathData } from './path'
import { PALETTES, PARCHMENT } from './palette'
import { asCanvas, esc, SvgContext } from './svgContext'

// Node has no Path2D; the recorder only needs it to exist (it reads paths back through makePath).
beforeAll(() => {
  vi.stubGlobal(
    'Path2D',
    class {
      moveTo() {}
      lineTo() {}
      quadraticCurveTo() {}
      arc() {}
      rect() {}
      closePath() {}
    },
  )
})

const tags = (xml: string, re: RegExp) => xml.match(re)?.length ?? 0

describe('gravador SVG', () => {
  it('escapa texto do usuário e tira caracteres de controle', () => {
    expect(esc('<b>"Rei" & \'Rainha\'\x07')).toBe('&lt;b&gt;&quot;Rei&quot; &amp; &#39;Rainha&#39;')
  })

  it('arcos: círculo completo vira dois meios arcos; arco parcial liga no ponto atual', () => {
    const p = new PathData()
    p.arc(0, 0, 10, 0, Math.PI * 2)
    expect(p.d).toBe('M10 0A10 10 0 1 1 -10 0A10 10 0 1 1 10 0')
    const q = new PathData()
    q.moveTo(-10, 5)
    q.arc(0, 5, 10, Math.PI, 0)
    expect(q.d).toBe('M-10 5L-10 5A10 10 0 0 1 10 5')
  })

  it('transformações e recortes viram grupos que fecham no restore; rgba vira cor + opacidade', () => {
    const s = new SvgContext()
    const c = asCanvas(s)
    c.save()
    c.translate(5, 6)
    c.rotate(Math.PI / 2)
    c.beginPath()
    c.rect(0, 0, 10, 10)
    c.clip()
    c.fillStyle = 'rgba(10, 20, 30, 0.5)'
    c.globalAlpha = 0.5
    c.fillRect(0, 0, 1, 1)
    c.restore()
    c.fillRect(0, 0, 1, 1)
    const out = s.body()
    expect(out).toContain('translate(5 6)')
    expect(out).toContain('rotate(90)')
    expect(out).toContain('fill="rgb(10,20,30)" fill-opacity="0.25"')
    expect(tags(out, /<g /g)).toBe(3)
    expect(tags(out, /<\/g>/g)).toBe(3)
    expect(out.trim().endsWith('<rect x="0" y="0" width="1" height="1" fill="#000"/>')).toBe(true) // after restore: default paint
  })

  it('mapa com forma: um recorte por camada nas linhas e no conteúdo, e o fio de tinta na borda', async () => {
    const { drawLineWork, DEFAULT_LAYERS } = await import('./draw')
    const { drawMapContent } = await import('./decor')
    const g = generate({ seed: 'svg', width: 600, height: 400, continents: 2, waterPct: 50, cellCount: 500, kingdoms: 1 })
    const outline = [[[10, 10, 500, 10, 10, 390]], [[0, 0, 300, 0, 300, 300]]]
    const w = { ...g, params: { ...g.params, region: { outline } } } as unknown as typeof g
    const s = new SvgContext()
    drawLineWork(asCanvas(s), w, DEFAULT_LAYERS)
    drawMapContent(asCanvas(s), w, { layers: DEFAULT_LAYERS, textReady: true, pad: 0 } as Parameters<typeof drawMapContent>[2])
    const triangle = 'M10 10L500 10L10 390Z'
    expect(s.defsXml().split(triangle).length - 1).toBe(2) // line work + map content
    expect(s.body()).toContain(`<path d="${triangle}" fill="none" stroke="${PARCHMENT.ink}" stroke-width="3"`)
    expect(tags(s.body(), /<g /g)).toBe(tags(s.body(), /<\/g>/g))
  })

  it('o mapa inteiro (linhas, marcadores, rótulos, grade, escala, rosa e moldura) grava sem NaN e com grupos fechados', async () => {
    const { drawLineWork, DEFAULT_LAYERS } = await import('./draw')
    const { drawAnnotations } = await import('./decor')
    const g = generate({ seed: 'svg', width: 600, height: 400, continents: 2, waterPct: 50, cellCount: 1500, kingdoms: 3 })
    const [m, sel] = addMarker(g, 'wizard_tower', 100, 100)
    const w = patchItem(m, sel, { name: '<Torre & "Cia">' })
    const layers = { ...DEFAULT_LAYERS, grid: true }
    const s = new SvgContext(2)
    drawLineWork(asCanvas(s), w, layers)
    drawAnnotations(asCanvas(s), w, { layers, textReady: true, pad: 24 })
    const out = s.body() + s.defsXml()
    expect(out).not.toMatch(/NaN|undefined|Infinity/)
    expect(tags(out, /<g /g)).toBe(tags(out, /<\/g>/g))
    expect(out).toContain('&lt;Torre &amp; &quot;Cia&quot;&gt;')
    expect(out).toContain('stroke-dasharray="6 4"') // kingdom borders
    expect(out).toContain('fill-rule="evenodd"') // frame ring
    expect(out).toContain('letter-spacing=') // spaced kingdom labels
    expect(tags(out, /<text /g)).toBeGreaterThan(2 * w.markers.length) // halo + ink per name
  })

  it('grava rótulos curvos e em itálico sem NaN e com grupos fechados', async () => {
    const { DEFAULT_LAYERS } = await import('./draw')
    const { drawAnnotations } = await import('./decor')
    let w = generate({ seed: 'curvo', width: 600, height: 400, continents: 2, waterPct: 50, cellCount: 1500, kingdoms: 1 })
    const [a, seaSel] = addLabel(w, 200, 100)
    w = patchItem(a, seaSel, { text: 'Mar do Sul', style: 'sea', curve: 45, size: 22 })
    const s = new SvgContext(2)
    drawAnnotations(asCanvas(s), w, { layers: DEFAULT_LAYERS, textReady: true, pad: 24 })
    const out = s.body() + s.defsXml()
    expect(out).not.toMatch(/NaN|undefined|Infinity/)
    expect(tags(out, /<g /g)).toBe(tags(out, /<\/g>/g))
    expect(out).toContain('font-style="italic"')
    expect(out).toContain('rotate(')
  })

  it('inclui traços de estradas, trilhas, rotas marítimas, pontes e seleção com camadas ligadas e omite quando desligadas', async () => {
    const { DEFAULT_LAYERS } = await import('./draw')
    const { drawAnnotations } = await import('./decor')
    let w = generateRoads(generate({ seed: 'svg-rotas', width: 600, height: 400, continents: 2, waterPct: 50, cellCount: 1500, kingdoms: 3 }))
    w = addRoute(w, 'sea', [20, 20, 80, 40, 140, 30])![0]
    // Adiciona uma trilha cruzando o rio mais longo para exercitar trilha + ponte + seleção no SVG.
    const rv = [...w.rivers].sort((a, b) => b.cells.length - a.cells.length)[0]
    const mid = Math.max(1, Math.floor(rv.cells.length / 2))
    const [c0, c1] = [rv.cells[mid - 1], rv.cells[mid]]
    const mx = (w.points[2 * c0] + w.points[2 * c1]) / 2
    const my = (w.points[2 * c0 + 1] + w.points[2 * c1 + 1]) / 2
    const dx = w.points[2 * c1] - w.points[2 * c0]
    const dy = w.points[2 * c1 + 1] - w.points[2 * c0 + 1]
    const len = Math.hypot(dx, dy) || 1
    const [withTrail, trailSel] = addRoute(w, 'trail', [mx - (dy / len) * 20, my + (dx / len) * 20, mx + (dy / len) * 20, my - (dx / len) * 20])!
    w = withTrail

    const on = new SvgContext(2)
    drawAnnotations(asCanvas(on), w, { layers: { ...DEFAULT_LAYERS, roads: true, seaRoutes: true, rivers: true }, textReady: true, pad: 0, selection: trailSel })
    const xmlOn = on.body() + on.defsXml()
    expect(xmlOn).not.toMatch(/NaN|undefined|Infinity/)
    expect(tags(xmlOn, /<g /g)).toBe(tags(xmlOn, /<\/g>/g))
    expect(xmlOn).toContain(`stroke="${PARCHMENT.roadInk}"`)
    expect(xmlOn).toContain('stroke-dasharray="4 3.5"') // trilha
    expect(xmlOn).toContain('stroke-dasharray="8 6"') // rota marítima
    expect(xmlOn).toContain('stroke="#9c2f1f"') // seleção da rota
    expect(xmlOn).toContain('stroke-width="3.6"') // vão da ponte
    expect(PARCHMENT.seaRouteInk).toContain('rgba(')

    // Sem camada de rios, pontes não são desenhadas
    const noRivers = new SvgContext(2)
    drawAnnotations(asCanvas(noRivers), w, { layers: { ...DEFAULT_LAYERS, roads: true, seaRoutes: true, rivers: false }, textReady: true, pad: 0 })
    expect(noRivers.body()).not.toContain('stroke-width="3.6"')

    const off = new SvgContext(2)
    drawAnnotations(asCanvas(off), w, { layers: { ...DEFAULT_LAYERS, roads: false, seaRoutes: false }, textReady: true, pad: 0 })
    const xmlOff = off.body() + off.defsXml()
    expect(xmlOff).not.toContain(`stroke="${PARCHMENT.roadInk}"`)
    expect(xmlOff).not.toContain('stroke-dasharray="4 3.5"')
    expect(xmlOff).not.toContain('stroke-dasharray="8 6"')
  })

  it('inclui rio manual e destaque de seleção no SVG quando a camada de rios está ligada', async () => {
    const { drawLineWork, DEFAULT_LAYERS } = await import('./draw')
    const { drawAnnotations } = await import('./decor')
    const g = generate({ seed: 'svg-rio-manual', width: 500, height: 350, continents: 2, waterPct: 50, cellCount: 1500 })
    // Remove rios automáticos para isolar exclusivamente o rio manual no SVG.
    const clean = { ...g, rivers: [] }
    let best = 0
    for (let i = 0; i < clean.elevation.length; i++) if (clean.elevation[i] > clean.elevation[best]) best = i
    const cells = findRiverPath(clean, [{ x: clean.points[2 * best], y: clean.points[2 * best + 1] }], true)!
    const [withManual, riverSel] = addRiver(clean, cells, { name: 'Rio Azul' })!

    const on = new SvgContext(2)
    drawLineWork(asCanvas(on), withManual, { ...DEFAULT_LAYERS, rivers: true })
    drawAnnotations(asCanvas(on), withManual, { layers: { ...DEFAULT_LAYERS, rivers: true }, textReady: true, pad: 0, selection: riverSel })
    const xmlOn = on.body() + on.defsXml()
    expect(xmlOn).not.toMatch(/NaN|undefined|Infinity/)
    expect(tags(xmlOn, /<g /g)).toBe(tags(xmlOn, /<\/g>/g))
    expect(xmlOn).toContain(`stroke="${PARCHMENT.river}"`)
    expect(xmlOn).toContain('stroke="#9c2f1f"')

    const off = new SvgContext(2)
    drawLineWork(asCanvas(off), withManual, { ...DEFAULT_LAYERS, rivers: false })
    drawAnnotations(asCanvas(off), withManual, { layers: { ...DEFAULT_LAYERS, rivers: false }, textReady: true, pad: 0, selection: riverSel })
    expect(off.body()).not.toContain(`stroke="${PARCHMENT.river}"`)
  })

  it('aplica o tema do mundo em drawLineWork e drawAnnotations sem deixar a paleta presa', async () => {
    const { drawLineWork, DEFAULT_LAYERS } = await import('./draw')
    const { drawAnnotations } = await import('./decor')
    const base = generateRoads(generate({ seed: 'svg-tema', width: 600, height: 400, continents: 2, waterPct: 50, cellCount: 1500, kingdoms: 3 }))
    const darkWorld = patchSettings(base, { theme: 'dark' })

    const sDark = new SvgContext(2)
    drawLineWork(asCanvas(sDark), darkWorld, DEFAULT_LAYERS)
    drawAnnotations(asCanvas(sDark), darkWorld, { layers: DEFAULT_LAYERS, textReady: true, pad: 24 })
    const xmlDark = sDark.body()
    expect(xmlDark).toContain(`fill="${PALETTES.dark.paper}"`)
    expect(xmlDark).toContain(`stroke="${PALETTES.dark.ink}"`)
    expect(xmlDark).toContain(`stroke="${PALETTES.dark.river}"`)
    expect(xmlDark).not.toContain(PARCHMENT.ink)

    const sParchment = new SvgContext(2)
    drawLineWork(asCanvas(sParchment), base, DEFAULT_LAYERS)
    drawAnnotations(asCanvas(sParchment), base, { layers: DEFAULT_LAYERS, textReady: true, pad: 24 })
    const xmlParchment = sParchment.body()
    expect(xmlParchment).toContain(`fill="${PARCHMENT.paper}"`)
    expect(xmlParchment).toContain(`stroke="${PARCHMENT.ink}"`)
    expect(xmlParchment).not.toContain(PALETTES.dark.ink)
  })

  it('deduplica imagens iguais em <defs> e referencia com <use> no corpo', () => {
    const s = new SvgContext()
    const c = asCanvas(s)
    const iconA = { src: 'data:image/png;base64,AAAA' } as HTMLImageElement
    const iconB = { src: 'data:image/png;base64,BBBB' } as HTMLImageElement

    c.drawImage(iconA, 10, 20, 24, 24)
    c.globalAlpha = 0.5
    c.drawImage(iconA, 80, 90, 24, 24)
    c.globalAlpha = 1
    c.drawImage(iconB, 120, 40, 24, 24)

    const defs = s.defsXml()
    const body = s.body()
    expect(tags(defs, /<image id="img\d+"/g)).toBe(2)
    expect(defs).toContain('<image id="img0" width="24" height="24" xlink:href="data:image/png;base64,AAAA"/>')
    expect(defs).toContain('<image id="img1" width="24" height="24" xlink:href="data:image/png;base64,BBBB"/>')
    expect(tags(body, /<use /g)).toBe(3)
    expect(body).toContain('<use xlink:href="#img0" x="10" y="20"/>')
    expect(body).toContain('<use xlink:href="#img0" x="80" y="90" opacity="0.5"/>')
    expect(body).toContain('<use xlink:href="#img1" x="120" y="40"/>')
    expect(body).not.toContain('<image ')
  })
})
