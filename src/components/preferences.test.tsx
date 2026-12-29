import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Biome } from '../core/biomes'
import { DEFAULTS, generate } from '../core/generate'
import { DEFAULT_LAYERS } from '../render/draw'
import { MapCanvas } from './MapCanvas'
import { DEFAULT_PREFERENCES, loadPreferences, savePreferences, type Preferences } from './preferences'
import { PreferencesPanel } from './PreferencesPanel'

function memory(raw?: string) {
  const m = new Map<string, string>(raw === undefined ? [] : [['fmc.preferences', raw]])
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) }
}

type Field = ReactElement<{ type?: string; value?: string; children?: ReactNode; onChange?(e: unknown): void }>
/** Every element with an onChange, in order (the panel has no hooks, so it can be called directly). */
function fields(node: ReactNode): Field[] {
  if (Array.isArray(node)) return node.flatMap(fields)
  if (!isValidElement(node)) return []
  const el = node as Field
  return el.props.onChange ? [el] : fields(el.props.children)
}

describe('preferências do editor', () => {
  it('salva e lê de volta', () => {
    const s = memory()
    const p: Preferences = { submapZoom: false, showSubmaps: false, zoomButtons: false, zoomSpeed: 'fast', sidebar: false }
    savePreferences(s, p)
    expect(loadPreferences(s)).toEqual(p)
  })

  it('usa o padrão para o que faltar ou for inválido', () => {
    for (const s of [null, memory(), memory('{quebrado'), memory('null'), memory('3')]) expect(loadPreferences(s)).toEqual(DEFAULT_PREFERENCES)
    expect(loadPreferences(memory('{"submapZoom":false,"showSubmaps":"não","zoomSpeed":"toString"}'))).toEqual({ ...DEFAULT_PREFERENCES, submapZoom: false })
  })

  it('o painel reflete cada opção', () => {
    const html = renderToStaticMarkup(<PreferencesPanel preferences={{ ...DEFAULT_PREFERENCES, submapZoom: false }} onChange={() => {}} />)
    expect(html).toMatch(/checked=""[^>]*\/>Mostrar submapas no mapa/)
    expect(html).toMatch(/<input type="checkbox"\/>Entrar e sair de submapas com o zoom/)
  })

  it('cada campo muda só a sua opção', () => {
    const seen: Preferences[] = []
    const all = fields(PreferencesPanel({ preferences: DEFAULT_PREFERENCES, onChange: (p) => seen.push(p) }))
    expect(all).toHaveLength(4)
    for (const f of all) f.props.onChange!({ target: f.props.type === 'checkbox' ? { checked: false } : { value: 'slow' } })
    expect(seen).toEqual([
      { ...DEFAULT_PREFERENCES, showSubmaps: false },
      { ...DEFAULT_PREFERENCES, submapZoom: false },
      { ...DEFAULT_PREFERENCES, zoomButtons: false },
      { ...DEFAULT_PREFERENCES, zoomSpeed: 'slow' },
    ])
  })

  it('MapCanvas mostra os botões de zoom só com a opção ligada', () => {
    const world = generate({ ...DEFAULTS, width: 400, height: 300, cellCount: 500, kingdoms: 1, seed: 'ui-prefs' })
    const render = (zoomButtons: boolean) =>
      renderToStaticMarkup(
        <MapCanvas
          world={world}
          layers={DEFAULT_LAYERS}
          tool="navigate"
          brush={{ radius: 40, strength: 0.5, biome: Biome.Forest, state: 0, marker: 'city', routeKind: 'road', riverMode: 'draw', riverWidth: 'medium' }}
          onCommit={() => {}}
          selection={null}
          onSelect={() => {}}
          focus={null}
          showSubmaps
          zoomButtons={zoomButtons}
          wheelSpeed={1}
        />,
      )
    expect(render(true)).toContain('zoom-controls')
    expect(render(false)).not.toContain('zoom-controls')
  })
})
