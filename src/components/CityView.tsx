// Full City Mode view: TopBar, CitySidebar, interactive CityCanvas, and MapDock (layers + theme).
import { useMemo, useRef, useState } from 'react'
import {
  addCityIconic,
  addCityPoi,
  generateCityGazetteer,
  parseStandaloneCity,
  patchCityIconic,
  patchCityPoi,
  patchCityRecord,
  removeCityIconic,
  removeCityPoi,
  renameCityDistrict,
  serializeStandaloneCity,
  type CityIconicPatch,
  type CityPatch,
  type CityPoiKind,
  type CityPoiPatch,
  type CityRecord,
  type IconicKind,
} from '../core/city'
import { getCityLayout, relocateOverlappingAutoPois, WARD_KIND_NAMES, type CitySel } from '../core/cityGen'
import type { Theme } from '../core/settings'
import { CITY_LAYER_LABELS, DEFAULT_CITY_LAYERS, type CityLayers } from '../render/cityDraw'
import { renderCityPng, renderCitySvg } from '../render/cityExport'
import { CityCanvas, type CityFocus, type CityTool } from './CityCanvas'
import { CitySidebar } from './CitySidebar'
import { DockPanel, MapDock } from './MapDock'
import type { SidebarProps } from './Sidebar'
import { StatusMessage, type Status } from './StatusMessage'
import { ThemePicker } from './ThemePicker'

interface Props extends SidebarProps {
  city: CityRecord
  theme: Theme
  zoomButtons: boolean
  wheelSpeed: number
  worldLabel: string
  canUndo: boolean
  canRedo: boolean
  status: Status
  onUndo(): void
  onRedo(): void
  onTheme(theme: Theme): void
  onCommitCity(next: CityRecord, message?: string): void
  onDeleteCity(): void
  onReturnToWorld(): void
  onStatus(text: string, error?: boolean): void
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  Object.assign(document.createElement('a'), { href: url, download: filename }).click()
  setTimeout(() => URL.revokeObjectURL(url), 0)
}

const slugify = (s: string) => s.replace(/[^\w-]+/g, '_').replace(/^_+|_+$/g, '') || 'cidade'

const CITY_SHORTCUTS = [
  'Roda do mouse: zoom',
  'Arrastar área vazia ou Espaço + arrastar: mover o mapa',
  'Selecionar: clique em um prédio icônico, POI ou bairro',
  'Mover e girar: arraste o centro de um prédio icônico para mover (ruas e bairros se adaptam ao redor) ou segure e arraste a borda/alças do anel tracejado para girar (Shift trava em 15°)',
  'Adicionar POI: ative "+ Adicionar POI" na barra lateral e clique no ponto desejado',
  'Com o mapa focado: + / − zoom, 0 centraliza, setas movem, Esc limpa seleção, Delete apaga o item selecionado',
  'Ctrl+Z desfaz, Ctrl+Shift+Z ou Ctrl+Y refaz',
]

export function CityView({
  city,
  theme,
  zoomButtons,
  wheelSpeed,
  worldLabel,
  canUndo,
  canRedo,
  status,
  onUndo,
  onRedo,
  onTheme,
  onCommitCity,
  onDeleteCity,
  onReturnToWorld,
  onStatus,
  sidebar,
  onSidebar,
}: Props) {
  const [layers, setLayers] = useState<CityLayers>(DEFAULT_CITY_LAYERS)
  const [tool, setTool] = useState<CityTool>('select')
  const [poiKindToAdd, setPoiKindToAdd] = useState<CityPoiKind>('tavern')
  const [selection, setSelection] = useState<CitySel | null>(null)
  const [focus, setFocus] = useState<CityFocus | null>(null)
  const importRef = useRef<HTMLInputElement>(null)

  const layout = useMemo(() => getCityLayout(city), [city])

  const selectAndCenter = (sel: CitySel | null, center = false) => {
    setSelection(sel)
    if (!sel || !center) return
    if (sel.type === 'poi') {
      const p = city.pois.find((x) => x.id === sel.id)
      if (p) setFocus((f) => ({ x: p.x, y: p.y, n: (f?.n ?? 0) + 1 }))
    } else if (sel.type === 'iconic') {
      const ic = layout.iconics.find((x) => x.iconic.id === sel.id)
      if (ic) setFocus((f) => ({ x: ic.x, y: ic.y, n: (f?.n ?? 0) + 1 }))
    } else {
      const w = layout.wards.find((x) => x.id === sel.id)
      if (w) setFocus((f) => ({ x: w.center[0], y: w.center[1], n: (f?.n ?? 0) + 1 }))
    }
  }

  const handlePatchCity = (patch: CityPatch) => {
    onCommitCity(patchCityRecord(city, patch), 'Cidade atualizada.')
  }

  const handleAddIconic = (kind: IconicKind) => {
    const res = addCityIconic(city, kind)
    if (!res) {
      onStatus('Limite de prédios icônicos atingido.', true)
      return
    }
    const [next, added] = res
    onCommitCity(relocateOverlappingAutoPois(next), `Adicionado: ${added.name}.`)
    setSelection({ type: 'iconic', id: added.id })
  }

  const handlePatchIconic = (id: number, patch: CityIconicPatch) => {
    const updated = patchCityIconic(city, id, patch)
    const shouldRelocate =
      patch.x !== undefined || patch.y !== undefined || patch.kind !== undefined || patch.rotation !== undefined
    onCommitCity(shouldRelocate ? relocateOverlappingAutoPois(updated) : updated)
  }

  const handleRemoveIconic = (id: number) => {
    onCommitCity(removeCityIconic(city, id), 'Prédio icônico removido.')
    if (selection?.type === 'iconic' && selection.id === id) setSelection(null)
  }

  const handlePlacePoi = (x: number, y: number) => {
    const res = addCityPoi(city, poiKindToAdd, x, y)
    if (!res) {
      onStatus('Limite de POIs urbanos atingido.', true)
      return
    }
    const [next, added] = res
    onCommitCity(next, `POI adicionado: ${added.name}.`)
    setSelection({ type: 'poi', id: added.id })
    setTool('select')
  }

  const handlePatchPoi = (id: number, patch: CityPoiPatch) => {
    onCommitCity(patchCityPoi(city, id, patch))
  }

  const handleRemovePoi = (id: number) => {
    onCommitCity(removeCityPoi(city, id), 'POI removido.')
    if (selection?.type === 'poi' && selection.id === id) setSelection(null)
  }

  const handleDeleteSelected = () => {
    if (!selection) return
    if (selection.type === 'iconic') handleRemoveIconic(selection.id)
    else if (selection.type === 'poi') handleRemovePoi(selection.id)
  }

  const handleExportPng = async () => {
    try {
      const blob = await renderCityPng(city, theme, layers, 2)
      downloadBlob(blob, `cidade-${slugify(city.name)}.png`)
      onStatus('PNG da cidade exportado.')
    } catch (e) {
      onStatus((e as Error).message, true)
    }
  }

  const handleExportSvg = async () => {
    try {
      const blob = await renderCitySvg(city, theme, layers)
      downloadBlob(blob, `cidade-${slugify(city.name)}.svg`)
      onStatus('SVG vetorial da cidade exportado.')
    } catch (e) {
      onStatus((e as Error).message, true)
    }
  }

  const handleExportJson = () => {
    downloadBlob(new Blob([serializeStandaloneCity(city)], { type: 'application/json' }), `cidade-${slugify(city.name)}.city.json`)
    onStatus('JSON da cidade exportado.')
  }

  const handleExportGazetteer = () => {
    const md = generateCityGazetteer({
      city,
      districts: layout.wards.map((w) => ({ id: w.id, name: w.name, kindLabel: WARD_KIND_NAMES[w.kind] })),
      gates: layout.wall?.gates ?? [],
    })
    downloadBlob(new Blob([md], { type: 'text/markdown;charset=utf-8' }), `gazetteer-${slugify(city.name)}.md`)
    onStatus('Gazetteer urbano exportado.')
  }

  const handleImportCity = async (file: File) => {
    try {
      const parsed = parseStandaloneCity(await file.text())
      // Bind imported city to the current markerId so it stays attached to this world marker.
      onCommitCity({ ...parsed, markerId: city.markerId }, `Cidade "${parsed.name}" importada.`)
      setSelection(null)
    } catch (e) {
      onStatus((e as Error).message, true)
    }
  }

  return (
    <>
      <div className="top">
        <header className="topbar">
          <h1>{city.name}</h1>
          <div className="row">
            <button
              type="button"
              className="return-parent"
              onClick={onReturnToWorld}
              title={`Voltar para o mapa: ${worldLabel}`}
            >
              <span aria-hidden="true">← </span>Voltar ao mapa
            </button>
          </div>
          <div className="file-actions">
            <button type="button" onClick={handleExportPng}>
              Exportar PNG
            </button>
            <button type="button" onClick={handleExportSvg}>
              Exportar SVG
            </button>
            <button type="button" onClick={handleExportJson}>
              Exportar JSON
            </button>
            <button type="button" onClick={handleExportGazetteer}>
              Gazetteer
            </button>
            <button type="button" onClick={() => importRef.current?.click()} title="Importar arquivo .city.json para esta cidade">
              Importar cidade
            </button>
            <input
              ref={importRef}
              type="file"
              accept=".json,application/json"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0]
                e.target.value = ''
                if (f) handleImportCity(f)
              }}
            />
          </div>
          <div className="row">
            <button type="button" disabled={!canUndo} onClick={onUndo} title="Ctrl+Z">
              Desfazer
            </button>
            <button type="button" disabled={!canRedo} onClick={onRedo} title="Ctrl+Shift+Z ou Ctrl+Y">
              Refazer
            </button>
          </div>
          <StatusMessage status={status} />
          <details className="pop">
            <summary aria-label="Atalhos do mapa de cidade" title="Atalhos do mapa de cidade">
              ?
            </summary>
            <ul className="pop-body shortcuts">
              {CITY_SHORTCUTS.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ul>
          </details>
        </header>
      </div>

      <CitySidebar
        sidebar={sidebar}
        onSidebar={onSidebar}
        city={city}
        layout={layout}
        tool={tool}
        poiKindToAdd={poiKindToAdd}
        selection={selection}
        onTool={setTool}
        onPoiKindToAdd={setPoiKindToAdd}
        onSelect={selectAndCenter}
        onPatchCity={handlePatchCity}
        onRandomSeed={() => handlePatchCity({ seed: `${city.name}:${Math.random().toString(36).slice(2, 7)}` })}
        onAddIconic={handleAddIconic}
        onPatchIconic={handlePatchIconic}
        onRemoveIconic={handleRemoveIconic}
        onPatchPoi={handlePatchPoi}
        onRemovePoi={handleRemovePoi}
        onRenameDistrict={(wardId, name) => onCommitCity(renameCityDistrict(city, wardId, name), 'Bairro renomeado.')}
        onDeleteCity={onDeleteCity}
      />

      <CityCanvas
        city={city}
        theme={theme}
        zoomButtons={zoomButtons}
        wheelSpeed={wheelSpeed}
        layers={layers}
        tool={tool}
        selection={selection}
        focus={focus}
        onSelect={(s) => selectAndCenter(s, false)}
        onMoveIconic={(id, x, y) => handlePatchIconic(id, { x, y })}
        onRotateIconic={(id, rotation) => handlePatchIconic(id, { rotation })}
        onMovePoi={(id, x, y) => handlePatchPoi(id, { x, y })}
        onPlacePoi={handlePlacePoi}
        onDeleteSelected={handleDeleteSelected}
      />

      <MapDock>
        <DockPanel title="Camadas">
          <div className="layers">
            {CITY_LAYER_LABELS.map(([key, label]) => (
              <label key={key} className="check">
                <input
                  type="checkbox"
                  checked={layers[key]}
                  onChange={(e) => setLayers((prev) => ({ ...prev, [key]: e.target.checked }))}
                />
                {label}
              </label>
            ))}
          </div>
        </DockPanel>
        <ThemePicker theme={theme} onChange={onTheme} />
      </MapDock>
    </>
  )
}
