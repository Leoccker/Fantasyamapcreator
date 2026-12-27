import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DEFAULT_PREFERENCES, loadPreferences, savePreferences, type Preferences } from './preferences'
import { PreferencesPanel } from './PreferencesPanel'

function memory(raw?: string) {
  const m = new Map<string, string>(raw === undefined ? [] : [['fmc.preferences', raw]])
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) }
}

describe('preferências do editor', () => {
  it('salva e lê de volta', () => {
    const s = memory()
    const p: Preferences = { submapZoom: false, showSubmaps: false, zoomButtons: false, zoomSpeed: 'fast' }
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
})
