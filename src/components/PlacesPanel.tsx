import { useRef, useState, type ReactNode } from 'react'
import { findCity, isCityEligibleKind } from '../core/city'
import { ICON_GROUP_NAMES, ICON_GROUPS, markerCategory, type IconGroupId } from '../core/icons'
import { markerKindName, sameSel, selKey, type Patch, type Sel } from '../core/items'
import { formatDistanceKm, formatTravelDays, measureUnits } from '../core/measure'
import { getMesh } from '../core/mesh'
import { CULTURE_NAMES, NAME_CULTURES, type NameCulture } from '../core/names'
import { foldText } from '../core/placeQuery'
import { RIVER_WIDTH_NAMES, riverLengthUnits, riverMaxFlow, riverWidthClass, type RiverWidth } from '../core/rivers'
import { routeLengthUnits } from '../core/routes'
import { LABEL_STYLE_NAMES, LABEL_STYLES, ROUTE_KIND_NAMES, ROUTE_KINDS, TEXT_LIMITS, type LabelStyle, type RouteKind, type World } from '../core/world'
import { DraftInput } from './DraftInput'
import { IconPicker } from './IconPicker'
import { Select } from './Select'

interface Props {
  world: World
  selection: Sel | null
  onSelect(s: Sel, center: boolean): void
  onPatch(s: Sel, p: Patch): void
  onDelete(s: Sel): void
  onAddState(): void
  onRerollStateNames(stateId: number): void
  onCreateKingdomSubmap(stateId: number): void
  onOpenCity?(markerId: number): void
}

type PlaceGroupId = 'states' | 'markers' | 'routes' | 'rivers' | 'labels'

const MARKER_FILTER_OPTIONS: readonly { id: IconGroupId; label: string }[] = ICON_GROUPS.map((g) => ({
  id: g.id,
  label: g.name,
}))
const ROUTE_FILTER_OPTIONS: readonly { id: RouteKind; label: string }[] = ROUTE_KINDS.map((id) => ({
  id,
  label: ROUTE_KIND_NAMES[id],
}))
const RIVER_FILTER_OPTIONS: readonly { id: RiverWidth; label: string }[] = [
  { id: 'wide', label: 'Grandes' },
  { id: 'medium', label: 'Médios' },
  { id: 'narrow', label: 'Pequenos' },
]

/** Editor input guards: ignore empty names/texts and non-numbers. */
const nonEmpty = (f: (v: string) => void) => (v: string) => v.trim() && f(v.trim())

/** "Lugares": kingdoms, markers and labels with search, plus an editor for the selected one. */
export function PlacesPanel({
  world,
  selection,
  onSelect,
  onPatch,
  onDelete,
  onAddState,
  onRerollStateNames,
  onCreateKingdomSubmap,
  onOpenCity,
}: Props) {
  const [query, setQuery] = useState('')
  const [closed, setClosed] = useState<Partial<Record<PlaceGroupId, boolean>>>({})
  const [markerFilter, setMarkerFilter] = useState<Record<IconGroupId, boolean>>({
    settlements: true,
    fortifications: true,
    sacred: true,
    dangers: true,
    other: true,
  })
  const [routeFilter, setRouteFilter] = useState<Record<RouteKind, boolean>>({ road: true, trail: true, sea: true })
  const [riverFilter, setRiverFilter] = useState<Record<RiverWidth, boolean>>({ wide: true, medium: false, narrow: false })
  const searchRef = useRef<HTMLInputElement>(null)
  // Deleting unmounts the focused button: send focus somewhere stable so keyboard users keep their place.
  const deleteAndRefocus = (s: Sel) => {
    onDelete(s)
    requestAnimationFrame(() => searchRef.current?.focus())
  }
  const q = foldText(query.trim())
  const match = (...texts: string[]) => !q || texts.some((t) => foldText(t).includes(q))
  const states = world.states.filter((s) => match(s.name, CULTURE_NAMES[s.culture ?? 'classic']))
  const markers = world.markers.filter((m) => {
    const cat = markerCategory(m.kind)
    return (q || markerFilter[cat]) && match(m.name, m.notes, markerKindName(world, m), ICON_GROUP_NAMES[cat])
  })
  const labels = world.labels.filter((l) => match(l.text))
  const routes = world.routes.filter((r) => (q || routeFilter[r.kind]) && match(r.name ?? '', ROUTE_KIND_NAMES[r.kind]))
  const maxRiverFlow = riverMaxFlow(world.rivers)
  const rivers = world.rivers.filter((r) => {
    const width = riverWidthClass(r, maxRiverFlow)
    return (q || riverFilter[width]) && match(r.name ?? `Rio #${r.id}`, r.auto ? 'automático' : 'manual', RIVER_WIDTH_NAMES[width])
  })
  const row = (sel: Sel, text: string, extra?: ReactNode) => (
    <li key={selKey(sel)}>
      <button type="button" className="place-row" aria-pressed={sameSel(selection, sel)} onClick={() => onSelect(sel, true)}>
        {extra}
        {text || '(sem nome)'}
      </button>
    </li>
  )
  const group = (id: PlaceGroupId, title: string, items: ReactNode[], action?: ReactNode) => {
    const open = !closed[id]
    return (
      <div className="place-group">
        <div className="place-head">
          <h3>
            <button
              type="button"
              className="place-toggle"
              aria-expanded={open}
              onClick={() => setClosed((c) => ({ ...c, [id]: open }))}
            >
              <span className="place-arrow" aria-hidden="true">
                {open ? '▾' : '▸'}
              </span>
              {title}
            </button>
          </h3>
          {action}
        </div>
        {open && items.length > 0 && <ul>{items}</ul>}
      </div>
    )
  }

  return (
    <div className="places">
      <input
        ref={searchRef}
        type="search"
        placeholder="Buscar…"
        aria-label="Buscar lugares"
        value={query}
        onChange={(e) => {
          const v = e.target.value
          if (!query.trim() && v.trim()) setClosed({})
          setQuery(v)
        }}
      />

      {group(
        'states',
        'Reinos',
        states.map((s) => row({ type: 'state', id: s.id }, s.name, <span className="swatch" style={{ background: s.color }} aria-hidden="true" />)),
        <button
          type="button"
          onClick={() => {
            setClosed((c) => ({ ...c, states: false }))
            onAddState()
          }}
          title="Cria um reino vazio para pintar com o pincel de reino"
        >
          + Novo reino
        </button>,
      )}
      {group(
        'markers',
        'Marcadores',
        markers.map((m) => row({ type: 'marker', id: m.id }, m.name, <span className="kind">{markerKindName(world, m)}</span>)),
        <FilterMenu
          name="marcadores"
          options={MARKER_FILTER_OPTIONS}
          selected={markerFilter}
          onToggle={(id, checked) => {
            setMarkerFilter((s) => ({ ...s, [id]: checked }))
            setClosed((c) => ({ ...c, markers: false }))
          }}
        />,
      )}
      {group(
        'routes',
        'Rotas',
        routes.map((r) => row({ type: 'route', id: r.id }, r.name || `#${r.id}`, <span className="kind">{ROUTE_KIND_NAMES[r.kind]}</span>)),
        <FilterMenu
          name="rotas"
          options={ROUTE_FILTER_OPTIONS}
          selected={routeFilter}
          onToggle={(id, checked) => {
            setRouteFilter((s) => ({ ...s, [id]: checked }))
            setClosed((c) => ({ ...c, routes: false }))
          }}
        />,
      )}
      {group(
        'rivers',
        'Rios',
        rivers.map((r) => row({ type: 'river', id: r.id }, r.name || `Rio #${r.id}`, <span className="kind">{r.auto ? 'Auto' : 'Manual'}</span>)),
        <FilterMenu
          name="rios"
          options={RIVER_FILTER_OPTIONS}
          selected={riverFilter}
          onToggle={(id, checked) => {
            setRiverFilter((s) => ({ ...s, [id]: checked }))
            setClosed((c) => ({ ...c, rivers: false }))
          }}
        />,
      )}
      {group(
        'labels',
        'Rótulos',
        labels.map((l) => row({ type: 'label', id: l.id }, l.text)),
      )}
      {!states.length && !markers.length && !routes.length && !rivers.length && !labels.length && <p className="hint">Nada encontrado.</p>}

      {selection && (
        <Editor
          key={selKey(selection)}
          world={world}
          sel={selection}
          onPatch={onPatch}
          onDelete={deleteAndRefocus}
          onRerollStateNames={onRerollStateNames}
          onCreateKingdomSubmap={onCreateKingdomSubmap}
          onOpenCity={onOpenCity}
        />
      )}
    </div>
  )
}

function FilterMenu<K extends string>({
  name,
  options,
  selected,
  onToggle,
}: {
  name: string
  options: readonly { id: K; label: string }[]
  selected: Record<K, boolean>
  onToggle(id: K, checked: boolean): void
}) {
  const active = options.filter((o) => selected[o.id])
  const label =
    active.length === options.length
      ? 'Todos'
      : active.length === 1
        ? active[0].label
        : active.length === 0
          ? 'Nenhum'
          : `Filtro (${active.length})`
  return (
    <details className="pop place-filter">
      <summary aria-label={`Filtrar ${name} (${label})`} title={`Filtrar ${name}`}>
        {label} ▾
      </summary>
      <div className="place-filter-menu" role="group" aria-label={`Filtrar ${name}`}>
        {options.map((o) => (
          <label key={o.id} className="check">
            <input type="checkbox" checked={selected[o.id]} onChange={(e) => onToggle(o.id, e.target.checked)} />
            {o.label}
          </label>
        ))}
      </div>
    </details>
  )
}

function Editor({
  world,
  sel,
  onPatch,
  onDelete,
  onRerollStateNames,
  onCreateKingdomSubmap,
  onOpenCity,
}: {
  world: World
  sel: Sel
  onPatch: Props['onPatch']
  onDelete: Props['onDelete']
  onRerollStateNames: Props['onRerollStateNames']
  onCreateKingdomSubmap: Props['onCreateKingdomSubmap']
  onOpenCity?: Props['onOpenCity']
}) {
  const patch = (p: Patch) => onPatch(sel, p)

  if (sel.type === 'state') {
    const s = world.states.find((x) => x.id === sel.id)
    if (!s) return null
    const mesh = getMesh(world)
    let hasTerritory = false
    for (let i = 0; i < world.stateId.length; i++) {
      if (world.stateId[i] === s.id) {
        hasTerritory = true
        break
      }
    }
    const inKingdom = world.markers.filter((m) => world.stateId[mesh.delaunay.find(m.x, m.y)] === s.id)
    const outside = world.markers.filter((m) => world.stateId[mesh.delaunay.find(m.x, m.y)] !== s.id)
    const opt = (m: World['markers'][number]) => (
      <option key={m.id} value={m.id}>
        {m.name || '(sem nome)'} ({markerKindName(world, m)})
      </option>
    )
    return (
      <div className="editor" role="group" aria-label="Editar reino">
        <DraftInput label="Nome do reino" value={s.name} maxLength={TEXT_LIMITS.name} onCommit={nonEmpty((name) => patch({ name }))} />
        <DraftInput label="Cor" type="color" value={s.color} onCommit={(color) => patch({ color })} />
        <label>
          Capital
          <Select value={s.capital ?? ''} onChange={(e) => patch({ capital: e.target.value ? Number(e.target.value) : null })}>
            <option value="">(sem capital)</option>
            {inKingdom.length > 0 && outside.length > 0 ? (
              <>
                <optgroup label="Neste reino">{inKingdom.map(opt)}</optgroup>
                <optgroup label="Outros locais">{outside.map(opt)}</optgroup>
              </>
            ) : (
              world.markers.map(opt)
            )}
          </Select>
        </label>
        <label>
          Cultura de nomes
          <Select value={s.culture ?? 'classic'} onChange={(e) => patch({ culture: e.target.value as NameCulture })}>
            {NAME_CULTURES.map((c) => (
              <option key={c} value={c}>
                {CULTURE_NAMES[c]}
              </option>
            ))}
          </Select>
        </label>
        <button
          type="button"
          onClick={() => onRerollStateNames(s.id)}
          title="Gera novos nomes para o reino e seus povoados usando as sílabas da cultura escolhida"
        >
          Sortear nomes (cultura)
        </button>
        <p className="hint">Pinte as terras do reino com a ferramenta “Pintar reino”.</p>
        <button
          type="button"
          disabled={!hasTerritory}
          title={hasTerritory ? 'Abre o recorte deste reino para gerar um submapa regional' : 'Este reino não possui território pintado no mapa'}
          onClick={() => onCreateKingdomSubmap(s.id)}
        >
          Criar submapa
        </button>
        <button type="button" onClick={() => onDelete(sel)}>
          Excluir reino
        </button>
      </div>
    )
  }
  if (sel.type === 'marker') {
    const m = world.markers.find((x) => x.id === sel.id)
    if (!m) return null
    const existingCity = findCity(world, m.id)
    const canHaveCity = Boolean(onOpenCity) && (Boolean(existingCity) || isCityEligibleKind(m.kind))
    return (
      <div className="editor" role="group" aria-label="Editar marcador">
        <DraftInput label="Nome" value={m.name} maxLength={TEXT_LIMITS.name} onCommit={(name) => patch({ name })} />
        <details className="kind-picker">
          <summary>Tipo: {markerKindName(world, m)}</summary>
          <IconPicker label="Tipo do marcador" kind={m.kind} icon={m.icon} icons={world.icons} onChange={(kind, icon) => patch({ kind, icon: icon ?? 0 })} />
        </details>
        <DraftInput label="Notas" multiline value={m.notes} maxLength={TEXT_LIMITS.notes} onCommit={(notes) => patch({ notes })} />
        {canHaveCity && (
          <button
            type="button"
            className="primary"
            onClick={() => onOpenCity?.(m.id)}
            title={
              existingCity
                ? 'Abre o mapa urbano salvo desta cidade com bairros, prédios icônicos e POIs'
                : 'Gera um mapa urbano detalhado herdando costa, rio, estradas e cultura deste local'
            }
          >
            {existingCity ? 'Abrir mapa da cidade' : 'Gerar mapa da cidade'}
          </button>
        )}
        <button type="button" onClick={() => onDelete(sel)}>
          Excluir marcador
        </button>
      </div>
    )
  }
  if (sel.type === 'route') {
    const r = world.routes.find((x) => x.id === sel.id)
    if (!r) return null
    const m = measureUnits(routeLengthUnits(r.points), world.settings, r.kind === 'sea' ? 0 : 1)
    const travel =
      r.kind === 'sea'
        ? `Barco: ${formatTravelDays(m.days.ship)}`
        : `A pé: ${formatTravelDays(m.days.foot)} · Cavalo: ${formatTravelDays(m.days.horse)}`
    return (
      <div className="editor" role="group" aria-label="Editar rota">
        <DraftInput label="Nome (opcional)" value={r.name ?? ''} maxLength={TEXT_LIMITS.name} onCommit={(name) => patch({ name })} />
        <label>
          Tipo
          <Select value={r.kind} onChange={(e) => patch({ routeKind: e.target.value as RouteKind })}>
            {ROUTE_KINDS.map((k) => (
              <option key={k} value={k}>
                {ROUTE_KIND_NAMES[k]}
              </option>
            ))}
          </Select>
        </label>
        <p className="hint">
          {formatDistanceKm(m.km)} · {travel}
        </p>
        <button type="button" onClick={() => onDelete(sel)}>
          Excluir rota
        </button>
      </div>
    )
  }
  if (sel.type === 'river') {
    const r = world.rivers.find((x) => x.id === sel.id)
    if (!r) return null
    const km = riverLengthUnits(world, r) * world.settings.kmPerUnit
    return (
      <div className="editor" role="group" aria-label="Editar rio">
        <DraftInput label="Nome (opcional)" value={r.name ?? ''} maxLength={TEXT_LIMITS.name} onCommit={(name) => patch({ name })} />
        <p className="hint">
          {formatDistanceKm(km)} · {r.auto ? 'Rio automático (renomear protege de edições de relevo)' : 'Rio manual'}
        </p>
        <button type="button" onClick={() => onDelete(sel)}>
          Excluir rio
        </button>
      </div>
    )
  }
  const l = world.labels.find((x) => x.id === sel.id)
  if (!l) return null
  const curve = l.curve ?? 0
  return (
    <div className="editor" role="group" aria-label="Editar rótulo">
      <DraftInput label="Texto" value={l.text} maxLength={TEXT_LIMITS.label} onCommit={nonEmpty((text) => patch({ text }))} />
      <label>
        Estilo
        <Select value={l.style ?? 'normal'} onChange={(e) => patch({ style: e.target.value as LabelStyle })}>
          {LABEL_STYLES.map((st) => (
            <option key={st} value={st}>
              {LABEL_STYLE_NAMES[st]}
            </option>
          ))}
        </Select>
      </label>
      <div className="row">
        <DraftInput label="Tamanho" type="number" value={String(l.size)} onCommit={(v) => patch({ size: Number(v) })} />
        <DraftInput label="Rotação (°)" type="number" value={String(l.rotation)} onCommit={(v) => patch({ rotation: Number(v) })} />
      </div>
      <label>
        <span>Curvatura: {curve}%</span>
        <input type="range" min={TEXT_LIMITS.labelCurve[0]} max={TEXT_LIMITS.labelCurve[1]} step={5} value={curve} onChange={(e) => patch({ curve: Number(e.target.value) })} />
      </label>
      <button type="button" onClick={() => onDelete(sel)}>
        Excluir rótulo
      </button>
    </div>
  )
}
