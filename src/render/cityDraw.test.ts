import { describe, expect, it } from 'vitest'
import { ICONIC_KINDS } from '../core/city'
import { createCityForMarker, getCityLayout } from '../core/cityGen'
import { generate } from '../core/generate'
import { addMarker } from '../core/items'
import { THEMES } from '../core/settings'
import { DEFAULT_CITY_LAYERS, drawCitySheet } from './cityDraw'
import { asCanvas, SvgContext } from './svgContext'

describe('renderizador vetorial de mapa de cidade', () => {
  it('renderiza todos os 5 temas e todos os 9 prédios icônicos via SvgContext sem erro', () => {
    const base = generate({ seed: 'city-render', width: 500, height: 350, continents: 2, waterPct: 55, cellCount: 1400, kingdoms: 2 })
    const [w, sel] = addMarker(base, 'capital', 250, 175)
    const marker = w.markers.find((m) => m.id === sel.id)!
    const city = createCityForMarker(w, marker, {
      name: 'Aurelia do Porto',
      size: 'capital',
      hasWall: true,
      hasCitadel: true,
      hasCoast: true,
      hasRiver: true,
      iconics: [...ICONIC_KINDS],
    })
    const layout = getCityLayout(city)

    for (const theme of THEMES) {
      const svg = new SvgContext(2)
      drawCitySheet(asCanvas(svg), city, layout, {
        theme,
        layers: { ...DEFAULT_CITY_LAYERS, districts: true },
        selection: { type: 'iconic', id: city.iconics[0].id },
        textReady: true,
      })
      const body = svg.body()
      expect(body.length).toBeGreaterThan(2000)
      expect(body).toContain('Aurelia do Porto')
      expect(body).toContain(city.iconics[0].name)
    }
  })
})
