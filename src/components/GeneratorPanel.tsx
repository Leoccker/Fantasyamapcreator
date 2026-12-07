import { useState, type FormEvent } from 'react'
import { BIOME_NAMES, LAND_BIOMES, type LandBiome } from '../core/biomes'
import { ICON_GROUP_NAMES, PLACE_CATEGORIES, type PlaceCategory } from '../core/icons'
import { SIZES, sizeById, type SizeId } from '../core/mapSize'
import {
  CLIMATE_MODE_NAMES,
  CLIMATE_MODES,
  LIMITS,
  PLACE_DENSITIES,
  PLACE_DENSITY_NAMES,
  WORLD_TEMPLATE_NAMES,
  WORLD_TEMPLATES,
  type ClimateMode,
  type PlaceDensity,
  type WorldTemplate,
} from '../core/world'
import { PARCHMENT } from '../render/palette'
import { Select } from './Select'

/** Raw input strings (App clamps them to LIMITS when generating), plus the map size, template, climate and land biomes. */
export type GenForm = {
  seed: string
  size: SizeId
  biomes: LandBiome[]
  template: WorldTemplate
  climate: ClimateMode
  placesDensity: PlaceDensity
} & Record<keyof typeof LIMITS, string>

interface Props {
  form: GenForm
  onChange(form: GenForm): void
  onGenerate(): void
  onRandomSeed(): void
  /** Re-creates only the kingdoms (and their generated places), keeping relief and hand-made places. */
  onGenerateKingdoms(): void
  /** Regera apenas os lugares automáticos (ou categorias escolhidas), mantendo relevo, reinos e itens manuais. */
  onGeneratePlaces(categories: PlaceCategory[]): void
  /** Gera estradas entre cidades/capitais e rotas marítimas entre portos, preservando rotas manuais. */
  onGenerateRoads(): void
}

export function GeneratorPanel({ form, onChange, onGenerate, onRandomSeed, onGenerateKingdoms, onGeneratePlaces, onGenerateRoads }: Props) {
  const [placeCats, setPlaceCats] = useState<PlaceCategory[]>([...PLACE_CATEGORIES])
  const set = (k: Exclude<keyof GenForm, 'biomes' | 'size' | 'template' | 'climate' | 'placesDensity'>) => (e: { target: { value: string } }) =>
    onChange({ ...form, [k]: e.target.value })
  const submit = (e: FormEvent) => {
    e.preventDefault()
    onGenerate()
  }
  const usesContinents = form.template === 'continents' || form.template === 'archipelago'
  const isInland = form.template === 'inland'

  const handleTemplateChange = (next: WorldTemplate) => {
    let waterPct = form.waterPct
    // Sugere menos água ao entrar no modo Interior (lagos internos), sem travar o controle.
    if (next === 'inland' && Number(form.waterPct) > 25) waterPct = '15'
    else if (form.template === 'inland' && next !== 'inland' && Number(form.waterPct) <= 20) waterPct = '60'
    onChange({ ...form, template: next, waterPct })
  }

  return (
    // noValidate: App clamps and rounds the values, so the browser must not block e.g. 8200 cells over step=500.
    <form className="gen-form" onSubmit={submit} noValidate>
      <div className="field">
        <label htmlFor="seed">Seed</label>
        <span className="row">
          <input id="seed" type="text" value={form.seed} onChange={set('seed')} />
          <button type="button" onClick={onRandomSeed} title="Seed aleatória" aria-label="Seed aleatória">
            🎲
          </button>
        </span>
      </div>
      <label>
        Tamanho
        <Select
          value={form.size}
          // The cell count follows, so cells keep their size; it can still be changed below.
          onChange={(e) => {
            const s = sizeById(e.target.value)
            onChange({ ...form, size: s.id, cellCount: String(s.cells) })
          }}
        >
          {SIZES.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label} ({s.width}×{s.height})
            </option>
          ))}
        </Select>
      </label>
      <label>
        Tipo de mundo
        <Select value={form.template} onChange={(e) => handleTemplateChange(e.target.value as WorldTemplate)}>
          {WORLD_TEMPLATES.map((t) => (
            <option key={t} value={t}>
              {WORLD_TEMPLATE_NAMES[t]}
            </option>
          ))}
        </Select>
      </label>
      <label>
        Clima
        <Select value={form.climate} onChange={(e) => onChange({ ...form, climate: e.target.value as ClimateMode })}>
          {CLIMATE_MODES.map((c) => (
            <option key={c} value={c}>
              {CLIMATE_MODE_NAMES[c]}
            </option>
          ))}
        </Select>
      </label>
      <label>
        Continentes
        <input
          type="number"
          step={1}
          min={LIMITS.continents[0]}
          max={LIMITS.continents[1]}
          value={form.continents}
          disabled={!usesContinents}
          title={usesContinents ? undefined : 'O formato escolhido define o desenho da massa de terra'}
          onChange={set('continents')}
        />
      </label>
      <label>
        <span>
          {isInland ? 'Lagos' : 'Água'}: {form.waterPct}%
        </span>
        <input type="range" step={1} min={LIMITS.waterPct[0]} max={LIMITS.waterPct[1]} value={form.waterPct} onChange={set('waterPct')} />
      </label>
      {isInland && <p className="hint">No modo Interior não há mar nas bordas: a água forma lagos internos e rios podem sair pelas bordas.</p>}
      <label>
        Células
        <input type="number" step={500} min={LIMITS.cellCount[0]} max={LIMITS.cellCount[1]} value={form.cellCount} onChange={set('cellCount')} />
      </label>
      <label>
        Reinos
        <input type="number" step={1} min={LIMITS.kingdoms[0]} max={LIMITS.kingdoms[1]} value={form.kingdoms} onChange={set('kingdoms')} />
      </label>
      <label>
        Lugares automáticos
        <Select value={form.placesDensity} onChange={(e) => onChange({ ...form, placesDensity: e.target.value as PlaceDensity })}>
          {PLACE_DENSITIES.map((d) => (
            <option key={d} value={d}>
              {PLACE_DENSITY_NAMES[d]}
            </option>
          ))}
        </Select>
      </label>
      <fieldset className="biome-set">
        <legend>Biomas que podem aparecer</legend>
        {LAND_BIOMES.map((b) => {
          const on = form.biomes.includes(b)
          return (
            <label key={b} className="check">
              <input
                type="checkbox"
                checked={on}
                disabled={on && form.biomes.length === 1} // at least one land biome stays
                onChange={() => onChange({ ...form, biomes: LAND_BIOMES.filter((x) => (x === b ? !on : form.biomes.includes(x))) })}
              />
              <span className="swatch" style={{ background: PARCHMENT.biomes[b] }} aria-hidden="true" />
              {BIOME_NAMES[b]}
            </label>
          )
        })}
        <p className="hint">Um bioma desmarcado vira o mais parecido que estiver marcado.</p>
      </fieldset>
      <div className="row">
        <button type="submit">Gerar</button>
        <button type="button" onClick={onGenerateKingdoms} title="Refaz só os reinos, sem mexer no relevo nem no que você colocou à mão">
          Gerar reinos
        </button>
      </div>
      <div className="row">
        <button
          type="button"
          onClick={() => onGeneratePlaces(placeCats)}
          title="Regera apenas os lugares automáticos das categorias marcadas, mantendo relevo, reinos, capitais e marcadores manuais"
        >
          Gerar lugares
        </button>
        <button
          type="button"
          onClick={onGenerateRoads}
          title="Gera estradas entre cidades e capitais e rotas marítimas entre portos, mantendo as rotas feitas à mão"
        >
          Gerar estradas
        </button>
      </div>
      <details className="place-cats">
        <summary>
          Categorias de lugares ({placeCats.length}/{PLACE_CATEGORIES.length})
        </summary>
        <div className="place-cats-list">
          {PLACE_CATEGORIES.map((cat) => {
            const on = placeCats.includes(cat)
            return (
              <label key={cat} className="check">
                <input
                  type="checkbox"
                  checked={on}
                  disabled={on && placeCats.length === 1}
                  onChange={() => setPlaceCats(PLACE_CATEGORIES.filter((c) => (c === cat ? !on : placeCats.includes(c))))}
                />
                {ICON_GROUP_NAMES[cat]}
              </label>
            )
          })}
          <p className="hint">Escolha quais grupos o botão “Gerar lugares” vai regerar.</p>
        </div>
      </details>
    </form>
  )
}
