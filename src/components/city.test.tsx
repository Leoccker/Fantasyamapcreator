import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { CITY_SIZE_NAMES, parseStandaloneCity, serializeStandaloneCity, upsertCity } from '../core/city'
import { createCityForMarker, getCityLayout } from '../core/cityGen'
import { generate } from '../core/generate'
import { addMarker } from '../core/items'
import { computeRotatedDeg, hitIconicRotateZone, normalizeDeg } from './CityCanvas'
import { CityView } from './CityView'
import { PlacesPanel } from './PlacesPanel'
import { TopBar } from './TopBar'
import type { LiveSyncController } from './useLiveSync'

const noop = () => {}

const dummyLive: LiveSyncController = {
  state: 'disconnected',
  url: '',
  token: '',
  paused: false,
  autoFollow: false,
  pendingCount: 0,
  error: null,
  lastActivity: null,
  conflict: null,
  instances: [],
  refreshInstances: noop,
  connect: noop,
  disconnect: noop,
  togglePause: noop,
  setAutoFollow: noop,
  pushWorld: noop,
  pushTree: noop,
  deleteMaps: noop,
  pushView: noop,
  markApplied: noop,
  clearConflict: noop,
}

describe('interface de mapas de cidades', () => {
  it('PlacesPanel exibe "Gerar mapa da cidade" em marcador elegível e "Abrir mapa da cidade" após criado', () => {
    const w0 = generate({ seed: 'ui-city', width: 400, height: 300, continents: 2, waterPct: 55, cellCount: 1200, kingdoms: 1 })
    const [w1, sel] = addMarker(w0, 'city', 200, 150)

    const before = renderToStaticMarkup(
      <PlacesPanel
        world={w1}
        selection={sel}
        onSelect={noop}
        onPatch={noop}
        onDelete={noop}
        onAddState={noop}
        onRerollStateNames={noop}
        onCreateKingdomSubmap={noop}
        onOpenCity={noop}
      />,
    )
    expect(before).toContain('Gerar mapa da cidade')

    const marker = w1.markers.find((m) => m.id === sel.id)!
    const w2 = upsertCity(w1, createCityForMarker(w1, marker))
    const after = renderToStaticMarkup(
      <PlacesPanel
        world={w2}
        selection={sel}
        onSelect={noop}
        onPatch={noop}
        onDelete={noop}
        onAddState={noop}
        onRerollStateNames={noop}
        onCreateKingdomSubmap={noop}
        onOpenCity={noop}
      />,
    )
    expect(after).toContain('Abrir mapa da cidade')
  })

  it('TopBar exibe menu Cidades (N) quando o mapa possui cidades salvas', () => {
    const html = renderToStaticMarkup(
      <TopBar
        onExportPng={noop}
        onExportSvg={noop}
        onExportJson={noop}
        onExportGazetteer={noop}
        onImport={noop}
        autosave={{ available: true, failing: null, backup: false }}
        onClearSaved={noop}
        canUndo={false}
        canRedo={false}
        onUndo={noop}
        onRedo={noop}
        parentDepth={0}
        onReturnToParent={noop}
        childSubmaps={[]}
        onOpenSubmap={noop}
        onDeleteSubmap={noop}
        cities={[{ markerId: 7, name: 'Valdor', sizeLabel: CITY_SIZE_NAMES.capital, iconicCount: 3 }]}
        onOpenCity={noop}
        onDeleteCity={noop}
        status={{ text: 'OK', error: false }}
        live={dummyLive}
        onPushLive={noop}
      />,
    )
    expect(html).toContain('Cidades (1)')
    expect(html).toContain('Valdor')
    expect(html).toContain('3 icônicos')
  })

  it('CityView renderiza barra superior, seção de Prédios Icônicos, Bairros/POIs e controles de exportação', () => {
    const w0 = generate({ seed: 'ui-city-view', width: 400, height: 300, continents: 2, waterPct: 55, cellCount: 1200, kingdoms: 1 })
    const [w1, sel] = addMarker(w0, 'capital', 200, 150)
    const marker = w1.markers.find((m) => m.id === sel.id)!
    const city = createCityForMarker(w1, marker, { name: 'Solária', iconics: ['academy', 'cathedral'] })

    const render = (zoomButtons: boolean, sidebar = true) => renderToStaticMarkup(
      <CityView
        city={city}
        theme="parchment"
        zoomButtons={zoomButtons}
        wheelSpeed={1}
        worldLabel="Mundo Teste"
        canUndo
        canRedo={false}
        status={{ text: 'Pronto', error: false }}
        onUndo={noop}
        onRedo={noop}
        onTheme={noop}
        onCommitCity={noop}
        onDeleteCity={noop}
        onReturnToWorld={noop}
        onStatus={noop}
        sidebar={sidebar}
        onSidebar={noop}
      />,
    )
    const html = render(true)
    expect(html).toContain('Solária')
    expect(html).toContain('Voltar ao mapa')
    expect(html).toContain('class="map-area"')
    expect(html).toContain('Ver mapa inteiro')
    expect(render(false)).not.toContain('zoom-controls')
    expect(html).toMatch(/<div id="sidebar" class="panel">/)
    expect(render(true, false)).toMatch(/<div id="sidebar" class="panel" hidden="">/)
    expect(render(true, false)).toContain('title="Mostrar barra lateral"')
    expect(html).toContain('Prédios Icônicos (2)')
    expect(html).toContain('Bairros e POIs (RPG)')
    expect(html).toContain('Exportar PNG')
    expect(html).toContain('Exportar SVG')
    expect(html).toContain('Gazetteer')
  })

  it('helpers de rotação do CityCanvas detectam alças/bordas, travam em 15° com Shift e preservam import/export standalone', () => {
    const w0 = generate({ seed: 'ui-city-rot', width: 400, height: 300, continents: 2, waterPct: 55, cellCount: 1200, kingdoms: 1 })
    const [w1, sel] = addMarker(w0, 'capital', 200, 150)
    const marker = w1.markers.find((m) => m.id === sel.id)!
    const city = createCityForMarker(w1, marker, {
      name: 'Valdoria',
      iconics: [{ kind: 'academy', x: 500, y: 500, rotation: 0 }],
    })
    const layout = getCityLayout(city)
    const ic = layout.iconics[0]

    // Centro do prédio icônico NÃO ativa a zona de rotação (ativa arraste de movimento)
    expect(hitIconicRotateZone(ic, ic.x, ic.y, 1)).toBe(false)
    // Alça frontal e alça traseira ativam a zona de rotação
    const handleDist = ic.frontExtent * 1.08
    expect(hitIconicRotateZone(ic, ic.x + handleDist, ic.y, 1)).toBe(true)
    expect(hitIconicRotateZone(ic, ic.x - handleDist, ic.y, 1)).toBe(true)
    // Longe do prédio não ativa
    expect(hitIconicRotateZone(ic, ic.x + 250, ic.y, 1)).toBe(false)

    // Cálculo de ângulo normalizado e snap de 15° com Shift
    expect(normalizeDeg(185)).toBe(-175)
    expect(normalizeDeg(-180)).toBe(180)
    expect(computeRotatedDeg(0, 0, (22 * Math.PI) / 180, false)).toBe(22)
    expect(computeRotatedDeg(0, 0, (22 * Math.PI) / 180, true)).toBe(15)
    expect(computeRotatedDeg(0, 0, (26 * Math.PI) / 180, true)).toBe(30)

    // Fluxo de exportação/importação standalone preserva todos os campos
    const imported = parseStandaloneCity(serializeStandaloneCity(city))
    expect(imported).toEqual(city)
  })
})
