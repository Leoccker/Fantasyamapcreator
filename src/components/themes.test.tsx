import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Biome } from '../core/biomes'
import { THEME_NAMES, THEMES } from '../core/settings'
import { DEFAULT_LAYERS } from '../render/draw'
import { applyTheme, PALETTES, PARCHMENT } from '../render/palette'
import { BiomeLegend } from './BiomeLegend'
import { LayerToggles } from './LayerToggles'
import { Select } from './Select'
import { ThemePicker } from './ThemePicker'

describe('ThemePicker', () => {
  it('renders an Estilo list with all themes and current selection', () => {
    const html = renderToStaticMarkup(<ThemePicker theme="nautical" onChange={() => {}} />)

    expect(html).toContain('Estilo')
    for (const t of THEMES) expect(html).toContain(THEME_NAMES[t])
    expect(html).toMatch(/aria-selected="true">Carta náutica</)
    expect(html.match(/aria-selected="true"/g)).toHaveLength(1)
  })
})

describe('BiomeLegend', () => {
  it('uses PALETTES[theme].biomes explicitly and ignores global pal', () => {
    applyTheme('dark')
    try {
      const parchmentHtml = renderToStaticMarkup(<BiomeLegend theme="parchment" />)
      const darkHtml = renderToStaticMarkup(<BiomeLegend theme="dark" />)
      const printHtml = renderToStaticMarkup(<BiomeLegend theme="print" />)

      expect(parchmentHtml).toContain(`background:${PARCHMENT.biomes[Biome.Forest]}`)
      expect(parchmentHtml).not.toContain(`background:${PALETTES.dark.biomes[Biome.Forest]}`)
      expect(darkHtml).toContain(`background:${PALETTES.dark.biomes[Biome.Forest]}`)
      expect(printHtml).toContain(`background:${PALETTES.print.biomes[Biome.Forest]}`)
    } finally {
      applyTheme('parchment')
    }
  })
})

describe('LayerToggles', () => {
  it('trava "Cores dos reinos" só no atlas político, sem alterar layers.tint', () => {
    const layers = { ...DEFAULT_LAYERS, tint: false }
    const render = (theme: 'parchment' | 'political') => renderToStaticMarkup(<LayerToggles layers={layers} theme={theme} onChange={() => {}} />)
    const tintInput = (html: string) => html.match(/<input[^>]*>(?=Cores dos reinos)/)![0]

    expect(tintInput(render('political'))).toContain('disabled')
    expect(tintInput(render('political'))).toContain('checked')
    expect(tintInput(render('parchment'))).not.toMatch(/disabled|checked/)
    expect(layers.tint).toBe(false)
  })
})

describe('Select', () => {
  it('lê optgroup e valor numérico como o <select> nativo', () => {
    const html = renderToStaticMarkup(
      <Select value={2} onChange={() => {}}>
        <option value="">(nenhum)</option>
        <optgroup label="Grupo">
          <option value={2}>Dois</option>
        </optgroup>
      </Select>,
    )
    expect(html).toContain('<span>Dois</span>')
    expect(html).toContain('role="group" aria-label="Grupo"')
    expect(html).toMatch(/aria-selected="true">Dois</)
  })
})
