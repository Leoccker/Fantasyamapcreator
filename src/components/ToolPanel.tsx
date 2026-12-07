import { useRef } from 'react'
import { BIOME_NAMES, LAND_BIOMES, NO_BIOME, type Biome } from '../core/biomes'
import type { Brush } from '../core/brush'
import { ICON_LIMITS, type CustomIcon } from '../core/icons'
import { RADIUS_MIN } from '../core/mapSize'
import { formatDistanceKm, formatGridCells, formatTravelDays, TRAVEL_SPEEDS_KM_PER_DAY, type MeasureResult } from '../core/measure'
import { RIVER_WIDTH_NAMES, RIVER_WIDTHS, type RiverWidth } from '../core/rivers'
import { ROUTE_KIND_NAMES, ROUTE_KINDS, type RouteKind, type State } from '../core/world'
import { IconPicker } from './IconPicker'
import { toolDef, TOOLS, type Tool } from './tools'
import { Select } from './Select'

interface Props {
  tool: Tool
  onTool(t: Tool): void
  brush: Brush
  onBrush(b: Brush): void
  /** Largest brush radius for this map's size. */
  maxRadius: number
  states: State[]
  icons: CustomIcon[]
  onUploadIcon(file: File): void
  onDeleteIcon(id: number): void
  measurement: MeasureResult | null
  measurePointCount: number
  onClearMeasure(): void
  routePointCount: number
  onFinishRoute(): void
  onCancelRoute(): void
  riverPointCount: number
  onFinishRiver(): void
  onCancelRiver(): void
}

export function ToolPanel({
  tool,
  onTool,
  brush,
  onBrush,
  maxRadius,
  states,
  icons,
  onUploadIcon,
  onDeleteIcon,
  measurement,
  measurePointCount,
  onClearMeasure,
  routePointCount,
  onFinishRoute,
  onCancelRoute,
  riverPointCount,
  onFinishRiver,
  onCancelRiver,
}: Props) {
  const controls = toolDef(tool).controls
  const fileRef = useRef<HTMLInputElement>(null)
  const uploadRef = useRef<HTMLButtonElement>(null)
  const routeKindRef = useRef<HTMLButtonElement>(null)
  const riverModeRef = useRef<HTMLButtonElement>(null)
  const full = icons.length >= ICON_LIMITS.count
  const uploaded = icons.find((i) => i.id === brush.icon)
  return (
    <div className="tools">
      <div className="tool-buttons" role="group" aria-label="Ferramenta ativa">
        {TOOLS.map(({ id, label }) => (
          <button key={id} type="button" aria-pressed={tool === id} onClick={() => onTool(id)}>
            {label}
          </button>
        ))}
      </div>
      {controls.includes('measure') && (
        <div className="measure-box" role="status" aria-live="polite">
          {measurement && measurement.units > 0 ? (
            <dl className="measure-list">
              <dt>Distância</dt>
              <dd>{formatDistanceKm(measurement.km)}</dd>
              <dt>Grade</dt>
              <dd>{formatGridCells(measurement.cells, measurement.gridType)}</dd>
              <dt title={`${TRAVEL_SPEEDS_KM_PER_DAY.foot} km/dia`}>A pé</dt>
              <dd>{formatTravelDays(measurement.days.foot)}</dd>
              <dt title={`${TRAVEL_SPEEDS_KM_PER_DAY.horse} km/dia`}>A cavalo</dt>
              <dd>{formatTravelDays(measurement.days.horse)}</dd>
              <dt title={`${TRAVEL_SPEEDS_KM_PER_DAY.ship} km/dia`}>De barco</dt>
              <dd>{formatTravelDays(measurement.days.ship)}</dd>
            </dl>
          ) : (
            <p className="hint">Clique em pontos do mapa ou arraste para medir distâncias e tempos de viagem.</p>
          )}
          {measurement && measurement.roadFraction > 0.05 && (
            <p className="hint">Trecho em estrada ({Math.round(measurement.roadFraction * 100)}%): tempo a pé e a cavalo reduzido em 40%.</p>
          )}
          {measurePointCount > 0 && (
            <button type="button" onClick={onClearMeasure}>
              Limpar medição
            </button>
          )}
          <p className="hint">Clique para somar trechos; arraste para medir direto. Botão direito ou Esc limpa; Backspace desfaz o último ponto.</p>
        </div>
      )}
      {controls.includes('radius') && (
        <label>
          <span>Raio: {brush.radius}</span>
          <input type="range" min={RADIUS_MIN} max={maxRadius} step={1} value={brush.radius} onChange={(e) => onBrush({ ...brush, radius: Number(e.target.value) })} />
        </label>
      )}
      {controls.includes('strength') && (
        <label>
          <span>Força: {Math.round(brush.strength * 100)}%</span>
          <input type="range" min={5} max={100} step={5} value={Math.round(brush.strength * 100)} onChange={(e) => onBrush({ ...brush, strength: Number(e.target.value) / 100 })} />
        </label>
      )}
      {controls.includes('biome') && (
        <>
          <label>
            Bioma
            <Select value={brush.biome} onChange={(e) => onBrush({ ...brush, biome: Number(e.target.value) as Biome | typeof NO_BIOME })}>
              {LAND_BIOMES.map((b) => (
                <option key={b} value={b}>
                  {BIOME_NAMES[b]}
                </option>
              ))}
              <option value={NO_BIOME}>Apagar bioma (automático do clima)</option>
            </Select>
          </label>
          <p className="hint">Botão direito ou Shift: apaga a pintura e volta ao bioma do clima.</p>
        </>
      )}
      {controls.includes('state') && (
        <>
          <label>
            Reino
            <Select value={brush.state} onChange={(e) => onBrush({ ...brush, state: Number(e.target.value) })}>
              {states.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
              <option value={0}>Apagar reino (sem dono)</option>
            </Select>
          </label>
          <p className="hint">Botão direito ou Shift: tira células do reino (vão para o vizinho).</p>
        </>
      )}
      {controls.includes('route') && (
        <>
          <label>
            Tipo de rota
            <Select
              ref={routeKindRef}
              value={brush.routeKind ?? 'road'}
              onChange={(e) => onBrush({ ...brush, routeKind: e.target.value as RouteKind })}
            >
              {ROUTE_KINDS.map((k) => (
                <option key={k} value={k}>
                  {ROUTE_KIND_NAMES[k]}
                </option>
              ))}
            </Select>
          </label>
          {routePointCount > 0 && (
            <div className="row">
              <button
                type="button"
                disabled={routePointCount < 2}
                onClick={() => {
                  onFinishRoute()
                  routeKindRef.current?.focus()
                }}
              >
                Concluir rota
              </button>
              <button
                type="button"
                onClick={() => {
                  onCancelRoute()
                  routeKindRef.current?.focus()
                }}
              >
                Cancelar
              </button>
            </div>
          )}
          <p className="hint">
            Clique em pontos do mapa para traçar pelo menor custo (encaixa em marcadores). Enter ou duplo clique conclui; Backspace desfaz o último ponto; Esc ou botão direito cancela.
          </p>
        </>
      )}
      {controls.includes('river') && (
        <>
          <label>
            Modo
            <Select
              ref={riverModeRef}
              value={brush.riverMode ?? 'draw'}
              onChange={(e) => onBrush({ ...brush, riverMode: e.target.value as 'draw' | 'erase' })}
            >
              <option value="draw">Desenhar rio</option>
              <option value="erase">Apagar rio</option>
            </Select>
          </label>
          {(brush.riverMode ?? 'draw') === 'draw' ? (
            <>
              <label>
                Largura
                <Select
                  value={brush.riverWidth ?? 'medium'}
                  onChange={(e) => onBrush({ ...brush, riverWidth: e.target.value as RiverWidth })}
                >
                  {RIVER_WIDTHS.map((w) => (
                    <option key={w} value={w}>
                      {RIVER_WIDTH_NAMES[w]}
                    </option>
                  ))}
                </Select>
              </label>
              {riverPointCount > 0 && (
                <div className="row">
                  <button
                    type="button"
                    onClick={() => {
                      onFinishRiver()
                      riverModeRef.current?.focus()
                    }}
                  >
                    Concluir rio
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onCancelRiver()
                      riverModeRef.current?.focus()
                    }}
                  >
                    Cancelar
                  </button>
                </div>
              )}
              <p className="hint">
                Clique na nascente (em terra) e depois nos pontos até a foz (água, outro rio ou borda). Enter ou duplo clique conclui escoando até a foz; Backspace desfaz; Esc ou botão direito cancela.
              </p>
            </>
          ) : (
            <p className="hint">Clique em qualquer rio (manual ou gerado) para apagá-lo. Ctrl+Z desfaz.</p>
          )}
        </>
      )}
      {controls.includes('marker') && (
        <>
          <IconPicker label="Ícone do marcador" kind={brush.marker} icon={brush.icon} icons={icons} onChange={(marker, icon) => onBrush({ ...brush, marker, icon })} />
          <div className="row">
            <button
              ref={uploadRef}
              type="button"
              disabled={full}
              title={full ? `Limite de ${ICON_LIMITS.count} ícones atingido: exclua um para enviar outro` : undefined}
              onClick={() => fileRef.current?.click()}
            >
              Enviar ícone…
            </button>
            {uploaded && (
              <button
                type="button"
                onClick={() => {
                  onDeleteIcon(uploaded.id)
                  uploadRef.current?.focus() // this button goes away; keep keyboard users nearby
                }}
                title={`Excluir “${uploaded.name}”; os marcadores com ele voltam ao ícone do tipo`}
              >
                Excluir ícone
              </button>
            )}
          </div>
          <input
            ref={fileRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = '' // allow sending the same file again
              if (file) onUploadIcon(file)
            }}
          />
          <p className="hint">
            PNG, JPG, WebP ou GIF. A imagem é reduzida para 64 px e salva no mapa (até {ICON_LIMITS.count} ícones).
          </p>
        </>
      )}
    </div>
  )
}
