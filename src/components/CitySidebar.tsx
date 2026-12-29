// Left sidebar for City Mode: City Generator, Iconic Buildings / Monuments, Districts & Urban POIs.
import { useState } from 'react'
import {
  CITY_LIMITS,
  CITY_POI_KIND_NAMES,
  CITY_POI_KINDS,
  CITY_RIVER_WIDTH_NAMES,
  CITY_RIVER_WIDTHS,
  CITY_SIZE_NAMES,
  CITY_SIZES,
  ICONIC_KIND_NAMES,
  ICONIC_KINDS,
  type CityIconicPatch,
  type CityPatch,
  type CityPoiKind,
  type CityPoiPatch,
  type CityRecord,
  type CityRiverWidth,
  type CitySize,
  type IconicKind,
} from '../core/city'
import { WARD_KIND_NAMES, type CityLayout, type CitySel } from '../core/cityGen'
import { CULTURE_NAMES, NAME_CULTURES, type NameCulture } from '../core/names'
import { TEXT_LIMITS } from '../core/world'
import type { CityTool } from './CityCanvas'
import { DraftInput } from './DraftInput'
import { Section } from './Section'
import { Sidebar, type SidebarProps } from './Sidebar'
import { Select } from './Select'

interface Props extends SidebarProps {
  city: CityRecord
  layout: CityLayout
  tool: CityTool
  poiKindToAdd: CityPoiKind
  selection: CitySel | null
  onTool(tool: CityTool): void
  onPoiKindToAdd(kind: CityPoiKind): void
  onSelect(sel: CitySel | null, center?: boolean): void
  onPatchCity(patch: CityPatch): void
  onRandomSeed(): void
  onAddIconic(kind: IconicKind): void
  onPatchIconic(id: number, patch: CityIconicPatch): void
  onRemoveIconic(id: number): void
  onPatchPoi(id: number, patch: CityPoiPatch): void
  onRemovePoi(id: number): void
  onRenameDistrict(wardId: string, name: string): void
  onDeleteCity(): void
}

const radToDeg = (rad: number) => Math.round(((rad * 180) / Math.PI + 360) % 360)
const degToRad = (deg: number) => ((deg % 360) * Math.PI) / 180

export function CitySidebar({
  sidebar,
  onSidebar,
  city,
  layout,
  tool,
  poiKindToAdd,
  selection,
  onTool,
  onPoiKindToAdd,
  onSelect,
  onPatchCity,
  onRandomSeed,
  onAddIconic,
  onPatchIconic,
  onRemoveIconic,
  onPatchPoi,
  onRemovePoi,
  onRenameDistrict,
  onDeleteCity,
}: Props) {
  const [newIconicKind, setNewIconicKind] = useState<IconicKind>('academy')

  const selectedIconic = selection?.type === 'iconic' ? city.iconics.find((i) => i.id === selection.id) : undefined
  const selectedPoi = selection?.type === 'poi' ? city.pois.find((p) => p.id === selection.id) : undefined
  const selectedWard = selection?.type === 'ward' ? layout.wards.find((w) => w.id === selection.id) : undefined

  return (
    <Sidebar sidebar={sidebar} onSidebar={onSidebar}>
      <Section id="city-gen" title="Cidade" defaultOpen>
        <div className="gen-form">
          <DraftInput
            label="Nome da cidade"
            value={city.name}
            maxLength={TEXT_LIMITS.name}
            onCommit={(name) => name.trim() && onPatchCity({ name })}
          />
          <label>
            Seed do traçado
            <div className="row">
              <DraftInput
                label=""
                value={city.seed}
                maxLength={CITY_LIMITS.seed}
                onCommit={(seed) => seed.trim() && onPatchCity({ seed })}
              />
              <button type="button" onClick={onRandomSeed} title="Gera uma nova variação de ruas e quarteirões">
                Sortear
              </button>
            </div>
          </label>
          <label>
            Porte
            <Select value={city.size} onChange={(e) => onPatchCity({ size: e.target.value as CitySize })}>
              {CITY_SIZES.map((s) => (
                <option key={s} value={s}>
                  {CITY_SIZE_NAMES[s]}
                </option>
              ))}
            </Select>
          </label>
          <label>
            Cultura de nomes
            <Select value={city.culture} onChange={(e) => onPatchCity({ culture: e.target.value as NameCulture })}>
              {NAME_CULTURES.map((c) => (
                <option key={c} value={c}>
                  {CULTURE_NAMES[c]}
                </option>
              ))}
            </Select>
          </label>
          <label>
            <span>Densidade urbana: {Math.round(city.density * 100)}%</span>
            <input
              type="range"
              min={CITY_LIMITS.density[0]}
              max={CITY_LIMITS.density[1]}
              step={0.05}
              value={city.density}
              onChange={(e) => onPatchCity({ density: Number(e.target.value) })}
            />
          </label>
          <div className="layers">
            <label className="check">
              <input type="checkbox" checked={city.hasWall} onChange={(e) => onPatchCity({ hasWall: e.target.checked })} />
              Muralha e portões
            </label>
            <label className="check">
              <input type="checkbox" checked={city.hasCitadel} onChange={(e) => onPatchCity({ hasCitadel: e.target.checked })} />
              Bairro da cidadela
            </label>
            <label className="check">
              <input type="checkbox" checked={city.hasCoast} onChange={(e) => onPatchCity({ hasCoast: e.target.checked })} />
              Costa e porto
            </label>
            {city.hasCoast && (
              <label>
                <span>Direção do mar: {radToDeg(city.coastAngle)}°</span>
                <input
                  type="range"
                  min={0}
                  max={355}
                  step={5}
                  value={radToDeg(city.coastAngle)}
                  onChange={(e) => onPatchCity({ coastAngle: degToRad(Number(e.target.value)) })}
                />
              </label>
            )}
            <label className="check">
              <input type="checkbox" checked={city.hasRiver} onChange={(e) => onPatchCity({ hasRiver: e.target.checked })} />
              Rio cortando a cidade
            </label>
            {city.hasRiver && (
              <>
                <label>
                  <span>Curso do rio: {radToDeg(city.riverAngle)}°</span>
                  <input
                    type="range"
                    min={0}
                    max={355}
                    step={5}
                    value={radToDeg(city.riverAngle)}
                    onChange={(e) => onPatchCity({ riverAngle: degToRad(Number(e.target.value)) })}
                  />
                </label>
                <label>
                  Largura do rio
                  <Select value={city.riverWidth} onChange={(e) => onPatchCity({ riverWidth: e.target.value as CityRiverWidth })}>
                    {CITY_RIVER_WIDTHS.map((w) => (
                      <option key={w} value={w}>
                        {CITY_RIVER_WIDTH_NAMES[w]}
                      </option>
                    ))}
                  </Select>
                </label>
              </>
            )}
          </div>
          <p className="hint">
            Escala: ~{Math.round(layout.width * layout.metersPerUnit)} m · {layout.wards.length} bairros
          </p>
          <button type="button" onClick={onDeleteCity} title="Remove este mapa de cidade (mantendo o marcador no mapa mundial)">
            Excluir mapa da cidade
          </button>
        </div>
      </Section>

      <Section id="city-iconics" title={`Prédios Icônicos (${city.iconics.length})`} defaultOpen openWhen={selectedIconic?.id}>
        <div className="places">
          <div className="row">
            <Select
              aria-label="Tipo de prédio icônico"
              value={newIconicKind}
              onChange={(e) => setNewIconicKind(e.target.value as IconicKind)}
            >
              {ICONIC_KINDS.map((k) => (
                <option key={k} value={k}>
                  {ICONIC_KIND_NAMES[k]}
                </option>
              ))}
            </Select>
            <button
              type="button"
              disabled={city.iconics.length >= CITY_LIMITS.iconics}
              onClick={() => onAddIconic(newIconicKind)}
              title="Adiciona um prédio icônico com planta arquitetônica própria"
            >
              + Adicionar
            </button>
          </div>
          <p className="hint">
            Arraste o centro para mover (ruas e bairros se adaptam ao redor) ou segure e arraste as extremidades do anel selecionado para girar.
          </p>

          {city.iconics.length > 0 ? (
            <ul>
              {city.iconics.map((ic) => (
                <li key={ic.id}>
                  <button
                    type="button"
                    className="place-row"
                    aria-pressed={selection?.type === 'iconic' && selection.id === ic.id}
                    onClick={() => onSelect({ type: 'iconic', id: ic.id }, true)}
                  >
                    <span className="kind">{ICONIC_KIND_NAMES[ic.kind].split(' ')[0]}</span>
                    {ic.name}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="hint">Nenhum prédio icônico nesta cidade ainda.</p>
          )}

          {selectedIconic && (
            <div className="editor" role="group" aria-label="Editar prédio icônico" key={`ic-${selectedIconic.id}`}>
              <DraftInput
                label="Nome"
                value={selectedIconic.name}
                maxLength={TEXT_LIMITS.name}
                onCommit={(name) => name.trim() && onPatchIconic(selectedIconic.id, { name })}
              />
              <label>
                Arquitetura
                <Select
                  value={selectedIconic.kind}
                  onChange={(e) => onPatchIconic(selectedIconic.id, { kind: e.target.value as IconicKind })}
                >
                  {ICONIC_KINDS.map((k) => (
                    <option key={k} value={k}>
                      {ICONIC_KIND_NAMES[k]}
                    </option>
                  ))}
                </Select>
              </label>
              <label>
                <span>Rotação: {Math.round(selectedIconic.rotation ?? 0)}°</span>
                <input
                  type="range"
                  min={-180}
                  max={180}
                  step={5}
                  value={Math.round(selectedIconic.rotation ?? 0)}
                  onChange={(e) => onPatchIconic(selectedIconic.id, { rotation: Number(e.target.value) })}
                />
              </label>
              <DraftInput
                label="Notas de RPG"
                multiline
                value={selectedIconic.notes}
                maxLength={TEXT_LIMITS.notes}
                onCommit={(notes) => onPatchIconic(selectedIconic.id, { notes })}
              />
              <div className="row">
                {selectedIconic.x !== undefined && (
                  <button
                    type="button"
                    onClick={() => onPatchIconic(selectedIconic.id, { x: null, y: null })}
                    title="Devolve o posicionamento ao gerador automático"
                  >
                    Auto-posicionar
                  </button>
                )}
                <button type="button" onClick={() => onRemoveIconic(selectedIconic.id)}>
                  Excluir
                </button>
              </div>
            </div>
          )}
        </div>
      </Section>

      <Section id="city-places" title="Bairros e POIs (RPG)" defaultOpen openWhen={selectedPoi?.id ?? selectedWard?.id}>
        <div className="places">
          <div className="tool-buttons" role="group" aria-label="Ferramentas da cidade">
            <button type="button" aria-pressed={tool === 'select'} onClick={() => onTool('select')}>
              Selecionar / Mover
            </button>
            <button type="button" aria-pressed={tool === 'add_poi'} onClick={() => onTool('add_poi')}>
              + Adicionar POI
            </button>
          </div>

          {tool === 'add_poi' && (
            <label>
              Tipo do novo POI (clique no mapa)
              <Select value={poiKindToAdd} onChange={(e) => onPoiKindToAdd(e.target.value as CityPoiKind)}>
                {CITY_POI_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {CITY_POI_KIND_NAMES[k]}
                  </option>
                ))}
              </Select>
            </label>
          )}

          <div className="place-group">
            <div className="place-head">
              <h3>POIs Urbanos ({city.pois.length})</h3>
            </div>
            {city.pois.length > 0 ? (
              <ul>
                {city.pois.map((p) => (
                  <li key={p.id}>
                    <button
                      type="button"
                      className="place-row"
                      aria-pressed={selection?.type === 'poi' && selection.id === p.id}
                      onClick={() => onSelect({ type: 'poi', id: p.id }, true)}
                    >
                      <span className="kind">{CITY_POI_KIND_NAMES[p.kind].split(' ')[0]}</span>
                      {p.name}
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="hint">Use “+ Adicionar POI” para marcar tavernas, guildas e locais.</p>
            )}
          </div>

          {selectedPoi && (
            <div className="editor" role="group" aria-label="Editar POI urbano" key={`poi-${selectedPoi.id}`}>
              <DraftInput
                label="Nome do local"
                value={selectedPoi.name}
                maxLength={TEXT_LIMITS.name}
                onCommit={(name) => name.trim() && onPatchPoi(selectedPoi.id, { name })}
              />
              <label>
                Tipo
                <Select value={selectedPoi.kind} onChange={(e) => onPatchPoi(selectedPoi.id, { kind: e.target.value as CityPoiKind })}>
                  {CITY_POI_KINDS.map((k) => (
                    <option key={k} value={k}>
                      {CITY_POI_KIND_NAMES[k]}
                    </option>
                  ))}
                </Select>
              </label>
              <DraftInput
                label="Notas de RPG"
                multiline
                value={selectedPoi.notes}
                maxLength={TEXT_LIMITS.notes}
                onCommit={(notes) => onPatchPoi(selectedPoi.id, { notes })}
              />
              <button type="button" onClick={() => onRemovePoi(selectedPoi.id)}>
                Excluir POI
              </button>
            </div>
          )}

          <div className="place-group">
            <div className="place-head">
              <h3>Bairros ({layout.wards.length})</h3>
            </div>
            <ul>
              {layout.wards.map((w) => (
                <li key={w.id}>
                  <button
                    type="button"
                    className="place-row"
                    aria-pressed={selection?.type === 'ward' && selection.id === w.id}
                    onClick={() => onSelect({ type: 'ward', id: w.id }, true)}
                  >
                    <span className="kind">{WARD_KIND_NAMES[w.kind]}</span>
                    {w.name}
                  </button>
                </li>
              ))}
            </ul>
          </div>

          {selectedWard && (
            <div className="editor" role="group" aria-label="Renomear bairro" key={`ward-${selectedWard.id}`}>
              <DraftInput
                label={`Nome do bairro (${WARD_KIND_NAMES[selectedWard.kind]})`}
                value={selectedWard.name}
                maxLength={TEXT_LIMITS.name}
                onCommit={(name) => onRenameDistrict(selectedWard.id, name)}
              />
              {city.districtNames[selectedWard.id] && (
                <button type="button" onClick={() => onRenameDistrict(selectedWard.id, '')}>
                  Restaurar nome original
                </button>
              )}
            </div>
          )}
        </div>
      </Section>
    </Sidebar>
  )
}
