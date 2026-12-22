import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Biome } from '../core/biomes'
import { DEFAULTS, generate } from '../core/generate'
import { computeSubmapLayout } from '../core/submap'
import { ReplacedMap } from './ConfirmDiscard'
import { MapSettingsPanel } from './MapSettingsPanel'
import { PlacesPanel } from './PlacesPanel'
import { ToolPanel } from './ToolPanel'
import { TopBar } from './TopBar'
import type { LiveSyncController } from './useLiveSync'

const fakeLive: LiveSyncController = {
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
  refreshInstances: () => {},
  connect: () => {},
  disconnect: () => {},
  togglePause: () => {},
  setAutoFollow: () => {},
  pushWorld: () => {},
  pushTree: () => {},
  deleteMaps: () => {},
  pushView: () => {},
  markApplied: () => {},
  clearConflict: () => {},
}

const baseToolProps = {
  tool: 'submap' as const,
  onTool: () => {},
  brush: { radius: 40, strength: 0.5, biome: Biome.Forest, state: 0, marker: 'city' as const },
  onBrush: () => {},
  maxRadius: 200,
  states: [],
  icons: [],
  onUploadIcon: () => {},
  onDeleteIcon: () => {},
  measurement: null,
  measurePointCount: 0,
  onClearMeasure: () => {},
  routePointCount: 0,
  onFinishRoute: () => {},
  onCancelRoute: () => {},
  riverPointCount: 0,
  onFinishRiver: () => {},
  onCancelRiver: () => {},
  submapConfig: {
    size: 'medium' as const,
    detail: 0.65,
    tributaries: false,
    localPlaces: false,
    title: '',
  },
  onSubmapConfig: () => {},
  onGenerateSubmap: () => {},
  onClearSubmap: () => {},
  submapMode: 'rect' as const,
  onSubmapMode: () => {},
  submapKingdom: null,
  onSubmapKingdom: () => {},
  submapError: null,
}

describe('UI de Submapa', () => {
  const world = generate({ ...DEFAULTS, width: 600, height: 400, cellCount: 500, kingdoms: 2, seed: 'ui-submap' })

  it('ToolPanel exibe dica quando sem recorte e resumo/botões quando há recorte', () => {
    const emptyHtml = renderToStaticMarkup(<ToolPanel {...baseToolProps} submapRect={null} submapLayout={null} />)
    expect(emptyHtml).toContain('Arraste no mapa para selecionar a região do submapa')
    expect(emptyHtml).toMatch(/<button[^>]*disabled=""[^>]*>Gerar submapa<\/button>/)

    const rect = { minX: 100, minY: 100, maxX: 300, maxY: 250 }
    const layout = computeSubmapLayout(world, rect, 'medium')
    const activeHtml = renderToStaticMarkup(<ToolPanel {...baseToolProps} submapRect={rect} submapLayout={layout} />)
    expect(activeHtml).toContain('Região')
    expect(activeHtml).toContain('Resolução')
    expect(activeHtml).toContain('Nova escala')
    expect(activeHtml).toContain('Limpar')
    expect(activeHtml).not.toMatch(/<button[^>]*disabled=""[^>]*>Gerar submapa<\/button>/)
  })

  it('ToolPanel tem o seletor de forma; o modo fronteiras pede o reino e mostra o erro', () => {
    const rect = renderToStaticMarkup(<ToolPanel {...baseToolProps} submapRect={null} submapLayout={null} />)
    expect(rect).toContain('Forma')
    expect(rect).toContain('Fronteiras de um reino')
    expect(rect).not.toContain('Reino do submapa')

    const free = renderToStaticMarkup(<ToolPanel {...baseToolProps} submapMode="free" submapRect={null} submapLayout={null} />)
    expect(free).toContain('Desenhe a forma no mapa')

    const kingdom = renderToStaticMarkup(
      <ToolPanel {...baseToolProps} states={world.states} submapMode="kingdom" submapError="Reino sem território." submapRect={null} submapLayout={null} />,
    )
    expect(kingdom).toContain('Reino do submapa')
    expect(kingdom).toContain('Escolha um reino')
    expect(kingdom).toContain('<p class="hint error">Reino sem território.</p>')
  })

  it('PlacesPanel renderiza botão Criar submapa acima de Excluir reino', () => {
    const st = world.states[0]
    const html = renderToStaticMarkup(
      <PlacesPanel
        world={world}
        selection={{ type: 'state', id: st.id }}
        onSelect={() => {}}
        onPatch={() => {}}
        onDelete={() => {}}
        onAddState={() => {}}
        onRerollStateNames={() => {}}
        onCreateKingdomSubmap={() => {}}
      />,
    )
    const createIdx = html.indexOf('Criar submapa')
    const deleteIdx = html.indexOf('Excluir reino')
    expect(createIdx).toBeGreaterThan(-1)
    expect(deleteIdx).toBeGreaterThan(createIdx)
    expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>Criar submapa<\/button>/)
  })

  it('TopBar mostra botão Voltar ao mapa pai apenas quando parentDepth > 0', () => {
    const baseTop = {
      onExportPng: () => {},
      onExportSvg: () => {},
      onExportJson: () => {},
      onExportGazetteer: () => {},
      onImport: () => {},
      autosave: { available: false, failing: null, backup: false },
      onClearSaved: () => {},
      canUndo: false,
      canRedo: false,
      onUndo: () => {},
      onRedo: () => {},
      onReturnToParent: () => {},
      childSubmaps: [],
      onOpenSubmap: () => {},
      onDeleteSubmap: () => {},
      status: { text: '', error: false },
      live: fakeLive,
      onPushLive: () => {},
    }
    const rootHtml = renderToStaticMarkup(<TopBar {...baseTop} parentDepth={0} />)
    expect(rootHtml).not.toContain('Voltar ao mapa pai')
    expect(rootHtml).not.toContain('Submapas (')

    const nestedHtml = renderToStaticMarkup(<TopBar {...baseTop} parentDepth={2} parentLabel="Reino Antigo" />)
    expect(nestedHtml).toContain('<span aria-hidden="true">← </span>Voltar ao mapa pai (2)')
    expect(nestedHtml).toContain('aria-label="Voltar ao mapa pai: Reino Antigo (2 níveis)"')
    expect(nestedHtml).toContain('Voltar para: Reino Antigo')

    const unnamedHtml = renderToStaticMarkup(<TopBar {...baseTop} parentDepth={1} />)
    expect(unnamedHtml).toContain('<span aria-hidden="true">← </span>Voltar ao mapa pai')
    expect(unnamedHtml).toContain('aria-label="Voltar ao mapa pai"')
  })

  it('TopBar exibe menu Submapas (N) com 1 ou múltiplos irmãos, descendantCount e botões de abrir/excluir', () => {
    const baseTop = {
      onExportPng: () => {},
      onExportSvg: () => {},
      onExportJson: () => {},
      onExportGazetteer: () => {},
      onImport: () => {},
      autosave: { available: false, failing: null, backup: false },
      onClearSaved: () => {},
      canUndo: false,
      canRedo: false,
      onUndo: () => {},
      onRedo: () => {},
      onReturnToParent: () => {},
      onOpenSubmap: () => {},
      onDeleteSubmap: () => {},
      status: { text: '', error: false },
      live: fakeLive,
      onPushLive: () => {},
    }

    const singleHtml = renderToStaticMarkup(
      <TopBar
        {...baseTop}
        parentDepth={0}
        childSubmaps={[{ id: 'map-1', label: 'Reino do Norte', sizeText: '400 km × 300 km', descendantCount: 0 }]}
      />,
    )
    expect(singleHtml).not.toContain('Voltar ao mapa pai')
    expect(singleHtml).toContain('Submapas (1)')
    expect(singleHtml).toContain('class="pop submaps-pop"')
    expect(singleHtml).toContain('<span>Reino do Norte</span>')
    expect(singleHtml).toContain('<small>400 km × 300 km</small>')
    expect(singleHtml).not.toContain(' · +')
    expect(singleHtml).toContain('aria-label="Excluir submapa Reino do Norte"')
    expect(singleHtml).toContain('title="Excluir submapa da sessão"')

    const multiHtml = renderToStaticMarkup(
      <TopBar
        {...baseTop}
        parentDepth={1}
        parentLabel="Continente"
        childSubmaps={[
          { id: 'map-1', label: 'Reino do Norte', sizeText: '400 km × 300 km', descendantCount: 2 },
          { id: 'map-2', label: 'Arquipélago do Sul', sizeText: '250 km × 180 km', descendantCount: 0 },
        ]}
      />,
    )
    expect(multiHtml).toContain('<span aria-hidden="true">← </span>Voltar ao mapa pai')
    expect(multiHtml).toContain('Submapas (2)')
    expect(multiHtml).toContain('<span>Reino do Norte</span>')
    expect(multiHtml).toContain('<small>400 km × 300 km · +2</small>')
    expect(multiHtml).toContain('aria-label="Excluir submapa Reino do Norte"')
    expect(multiHtml).toContain('<span>Arquipélago do Sul</span>')
    expect(multiHtml).toContain('<small>250 km × 180 km</small>')
    expect(multiHtml).toContain('aria-label="Excluir submapa Arquipélago do Sul"')
    expect(multiHtml).toContain('Zoom no submapa:')
  })

  it('MapSettingsPanel formata escalas sub-quilométricas com formatDistanceKm', () => {
    const fineWorld = { ...world, width: 1000, height: 600, settings: { ...world.settings, kmPerUnit: 0.005, gridKm: 0.5 } }
    const html = renderToStaticMarkup(<MapSettingsPanel world={fineWorld} onPatch={() => {}} />)
    expect(html).toContain('5 km × 3 km')
  })
})

describe('faixa de mapa trocado', () => {
  it('diz quem trocou, tem rótulo acessível e não rouba o foco', () => {
    const html = renderToStaticMarkup(<ReplacedMap source="mcp" onRestore={() => {}} onDismiss={() => {}} />)
    expect(html).toContain('A IA trocou o mapa.')
    expect(html).toContain('aria-label="Mapa anterior disponível"')
    expect(html).toContain('Restaurar mapa anterior')
    expect(html).not.toContain('autofocus')
    const other = renderToStaticMarkup(<ReplacedMap source="browser" onRestore={() => {}} onDismiss={() => {}} />)
    expect(other).toContain('Outra aba trocou o mapa.')
  })
})
