import { useRef, useState, type ReactNode } from 'react'
import { markerKindName, sameSel, selKey, type Patch, type Sel } from '../core/items'
import { formatDistanceKm, formatTravelDays, measureUnits } from '../core/measure'
import { getMesh } from '../core/mesh'
import { CULTURE_NAMES, NAME_CULTURES, type NameCulture } from '../core/names'
import { riverLengthUnits } from '../core/rivers'
import { routeLengthUnits } from '../core/routes'
import { LABEL_STYLE_NAMES, LABEL_STYLES, ROUTE_KIND_NAMES, ROUTE_KINDS, TEXT_LIMITS, type LabelStyle, type RouteKind, type World } from '../core/world'
import { DraftInput } from './DraftInput'
import { IconPicker } from './IconPicker'

interface Props {
  world: World
  selection: Sel | null
  onSelect(s: Sel, center: boolean): void
  onPatch(s: Sel, p: Patch): void
  onDelete(s: Sel): void
  onAddState(): void
  onRerollStateNames(stateId: number): void
}

/** Case- and accent-insensitive "contains". */
const norm = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
/** Editor input guards: ignore empty names/texts and non-numbers. */
const nonEmpty = (f: (v: string) => void) => (v: string) => v.trim() && f(v.trim())

/** "Lugares": kingdoms, markers and labels with search, plus an editor for the selected one. */
export function PlacesPanel({ world, selection, onSelect, onPatch, onDelete, onAddState, onRerollStateNames }: Props) {
  const [query, setQuery] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)
  // Deleting unmounts the focused button: send focus somewhere stable so keyboard users keep their place.
  const deleteAndRefocus = (s: Sel) => {
    onDelete(s)
    requestAnimationFrame(() => searchRef.current?.focus())
  }
  const q = norm(query.trim())
  const match = (...texts: string[]) => !q || texts.some((t) => norm(t).includes(q))
  const states = world.states.filter((s) => match(s.name, CULTURE_NAMES[s.culture ?? 'classic']))
  const markers = world.markers.filter((m) => match(m.name, m.notes, markerKindName(world, m)))
  const labels = world.labels.filter((l) => match(l.text))
  const routes = world.routes.filter((r) => match(r.name ?? '', ROUTE_KIND_NAMES[r.kind]))
  const rivers = world.rivers.filter((r) => match(r.name ?? `Rio #${r.id}`, r.auto ? 'automático' : 'manual'))
  const row = (sel: Sel, text: string, extra?: ReactNode) => (
    <li key={selKey(sel)}>
      <button type="button" className="place-row" aria-pressed={sameSel(selection, sel)} onClick={() => onSelect(sel, true)}>
        {extra}
        {text || '(sem nome)'}
      </button>
    </li>
  )

  return (
    <div className="places">
      <input ref={searchRef} type="search" placeholder="Buscar…" aria-label="Buscar lugares" value={query} onChange={(e) => setQuery(e.target.value)} />

      <div className="row">
        <h3>Reinos</h3>
        <button type="button" onClick={onAddState} title="Cria um reino vazio para pintar com o pincel de reino">
          + Novo reino
        </button>
      </div>
      <ul>{states.map((s) => row({ type: 'state', id: s.id }, s.name, <span className="swatch" style={{ background: s.color }} aria-hidden="true" />))}</ul>
      <h3>Marcadores</h3>
      <ul>{markers.map((m) => row({ type: 'marker', id: m.id }, m.name, <span className="kind">{markerKindName(world, m)}</span>))}</ul>
      <h3>Rotas</h3>
      <ul>
        {routes.map((r) =>
          row({ type: 'route', id: r.id }, r.name || `#${r.id}`, <span className="kind">{ROUTE_KIND_NAMES[r.kind]}</span>),
        )}
      </ul>
      <h3>Rios</h3>
      <ul>
        {rivers.map((r) =>
          row({ type: 'river', id: r.id }, r.name || `Rio #${r.id}`, <span className="kind">{r.auto ? 'Auto' : 'Manual'}</span>),
        )}
      </ul>
      <h3>Rótulos</h3>
      <ul>{labels.map((l) => row({ type: 'label', id: l.id }, l.text))}</ul>
      {!states.length && !markers.length && !routes.length && !rivers.length && !labels.length && <p className="hint">Nada encontrado.</p>}

      {selection && (
        <Editor
          key={selKey(selection)}
          world={world}
          sel={selection}
          onPatch={onPatch}
          onDelete={deleteAndRefocus}
          onRerollStateNames={onRerollStateNames}
        />
      )}
    </div>
  )
}

function Editor({
  world,
  sel,
  onPatch,
  onDelete,
  onRerollStateNames,
}: {
  world: World
  sel: Sel
  onPatch: Props['onPatch']
  onDelete: Props['onDelete']
  onRerollStateNames: Props['onRerollStateNames']
}) {
  const patch = (p: Patch) => onPatch(sel, p)

  if (sel.type === 'state') {
    const s = world.states.find((x) => x.id === sel.id)
    if (!s) return null
    const mesh = getMesh(world)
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
          <select value={s.capital ?? ''} onChange={(e) => patch({ capital: e.target.value ? Number(e.target.value) : null })}>
            <option value="">(sem capital)</option>
            {inKingdom.length > 0 && outside.length > 0 ? (
              <>
                <optgroup label="Neste reino">{inKingdom.map(opt)}</optgroup>
                <optgroup label="Outros locais">{outside.map(opt)}</optgroup>
              </>
            ) : (
              world.markers.map(opt)
            )}
          </select>
        </label>
        <label>
          Cultura de nomes
          <select value={s.culture ?? 'classic'} onChange={(e) => patch({ culture: e.target.value as NameCulture })}>
            {NAME_CULTURES.map((c) => (
              <option key={c} value={c}>
                {CULTURE_NAMES[c]}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          onClick={() => onRerollStateNames(s.id)}
          title="Gera novos nomes para o reino e seus povoados usando as sílabas da cultura escolhida"
        >
          Sortear nomes (cultura)
        </button>
        <p className="hint">Pinte as terras do reino com a ferramenta “Pintar reino”.</p>
        <button type="button" onClick={() => onDelete(sel)}>
          Excluir reino
        </button>
      </div>
    )
  }
  if (sel.type === 'marker') {
    const m = world.markers.find((x) => x.id === sel.id)
    if (!m) return null
    return (
      <div className="editor" role="group" aria-label="Editar marcador">
        <DraftInput label="Nome" value={m.name} maxLength={TEXT_LIMITS.name} onCommit={(name) => patch({ name })} />
        <details className="kind-picker">
          <summary>Tipo: {markerKindName(world, m)}</summary>
          <IconPicker label="Tipo do marcador" kind={m.kind} icon={m.icon} icons={world.icons} onChange={(kind, icon) => patch({ kind, icon: icon ?? 0 })} />
        </details>
        <DraftInput label="Notas" multiline value={m.notes} maxLength={TEXT_LIMITS.notes} onCommit={(notes) => patch({ notes })} />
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
          <select value={r.kind} onChange={(e) => patch({ routeKind: e.target.value as RouteKind })}>
            {ROUTE_KINDS.map((k) => (
              <option key={k} value={k}>
                {ROUTE_KIND_NAMES[k]}
              </option>
            ))}
          </select>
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
        <select value={l.style ?? 'normal'} onChange={(e) => patch({ style: e.target.value as LabelStyle })}>
          {LABEL_STYLES.map((st) => (
            <option key={st} value={st}>
              {LABEL_STYLE_NAMES[st]}
            </option>
          ))}
        </select>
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
