import { describe, expect, it } from 'vitest'
import { Biome } from './biomes'
import { generateGazetteer } from './gazetteer'
import { generate } from './generate'
import { addLabel, addMarker, patchItem } from './items'
import { CULTURE_NAMES } from './names'
import { patchSettings } from './settings'

describe('gazetteer em Markdown', () => {
  it('gera documento organizado por reino com lugares, notas, mares e tabela de viagem', () => {
    let w = patchSettings(
      generate({ seed: 'gazetteer', width: 800, height: 500, continents: 2, waterPct: 55, cellCount: 2000, kingdoms: 2 }),
      { title: 'Crônicas de Valen', kmPerUnit: 2, gridKm: 50 },
    )
    const st = w.states[0]
    w = patchItem(w, { type: 'state', id: st.id }, { culture: 'elven' })
    const cap = w.markers.find((m) => m.id === st.capital)!
    w = patchItem(w, { type: 'marker', id: cap.id }, { notes: 'Cidade murada famosa pela biblioteca arcana.' })

    // Add an unclaimed sea marker and a sea label
    const oceanCell = w.biome.findIndex((b) => b === 0)
    const ox = w.points[2 * oceanCell]
    const oy = w.points[2 * oceanCell + 1]
    const [withShip, shipSel] = addMarker(w, 'shipwreck', ox, oy)
    w = patchItem(withShip, shipSel, { name: 'Naufrágio do Coral', notes: 'Tesouro submerso.' })
    const [withSea, seaSel] = addLabel(w, ox, oy)
    w = patchItem(withSea, seaSel, { text: 'Mar das Brumas', style: 'sea' })

    const md = generateGazetteer(w)
    expect(md).toContain('# Crônicas de Valen')
    expect(md).toContain('## Índice')
    expect(md).toContain(`## ${st.name}`)
    expect(md).toContain(`**Cultura de nomes:** ${CULTURE_NAMES.elven}`)
    expect(md).toContain(`### ${cap.name}`)
    expect(md).toContain('**Capital**')
    expect(md).toContain('> Cidade murada famosa pela biblioteca arcana.')
    expect(md).toContain('## Terras Livres e Mares')
    expect(md).toContain('### Naufrágio do Coral')
    expect(md).toContain('> Tesouro submerso.')
    expect(md).toContain('## Mares e Regiões')
    expect(md).toContain('*Mar das Brumas*')
    expect(md).toContain('## Referência de Viagem')
    expect(md).toContain('1.600 km × 1.000 km')
  })

  it('funciona em mapa sem reinos e sem marcadores', () => {
    const w = generate({ seed: 'vazio', width: 400, height: 300, continents: 1, waterPct: 60, cellCount: 1000, kingdoms: 0, placesDensity: 'none' })
    const md = generateGazetteer(w)
    expect(md).toContain('# vazio')
    expect(md).toContain('0 reinos · 0 lugares')
    expect(md).toContain('## Referência de Viagem')
  })
})

describe('gazetteer de submapa com forma', () => {
  const region = {
    u0: 0, v0: 0, u1: 1, v1: 1, rootSeed: 'gaz', rootAspect: 1.6,
    borderDist: [0, 0, 0, 0] as [number, number, number, number], cellScale: 1, oceanEdges: [], lakeEdges: [],
    outline: [[[0, 0, 400, 0, 400, 500, 0, 500]]],
  }

  it('calcula percentuais só sobre o que está dentro do contorno', () => {
    const base = generate({ seed: 'gaz', width: 800, height: 500, continents: 1, waterPct: 40, cellCount: 1000, kingdoms: 0 })
    const inland = { ...base, biome: base.biome.map(() => Biome.Grassland), params: { ...base.params, region } }
    expect(generateGazetteer(inland)).toContain('| Terra / Água | 100% terra · 0% água |')
  })
})
