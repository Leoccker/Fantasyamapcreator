import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { Biome } from '../core/biomes'
import type { Brush } from '../core/brush'
import { generateGazetteer } from '../core/gazetteer'
import { DEFAULTS, generate, type GenInput } from '../core/generate'
import { createHistory } from '../core/history'
import { generateFromMask } from '../core/importMask'
import type { PlaceCategory } from '../core/icons'
import { addIcon, addState, findItem, hasHandEdits, itemCenter, itemExists, patchItem, removeIcon, removeItem, rerollStateNames, type Sel } from '../core/items'
import { generateKingdoms } from '../core/kingdoms'
import { describeLiveReason, highlightCenter, reuseUnchangedWorldData, type LiveViewEvent, type LiveWorldEvent } from '../core/liveProtocol'
import { radiusDefault, radiusMax, scaleRadius, sizeById, sizeOfWorld } from '../core/mapSize'
import { measurePath, type MeasurePoint } from '../core/measure'
import { generatePlaces } from '../core/places'
import { generateAllRoutes } from '../core/routes'
import { patchSettings } from '../core/settings'
import { LIMITS, parseWorld, parseWorldObject, ROUTE_KIND_NAMES, serializeWorld, type World } from '../core/world'
import { DEFAULT_LAYERS, type Layers } from '../render/draw'
import { renderPng } from '../render/renderer'
import { BiomeLegend } from './BiomeLegend'
import { ConfirmDiscard } from './ConfirmDiscard'
import { GeneratorPanel, type GenForm } from './GeneratorPanel'
import { LayerToggles } from './LayerToggles'
import { MapSettingsPanel } from './MapSettingsPanel'
import { MapCanvas, type LivePulse } from './MapCanvas'
import { PlacesPanel } from './PlacesPanel'
import { Section } from './Section'
import type { Status } from './StatusMessage'
import { ToolPanel } from './ToolPanel'
import { TopBar } from './TopBar'
import { ThemePicker } from './ThemePicker'
import { DockPanel, MapDock } from './MapDock'
import { isTyping } from './dom'
import { fileToIconSrc, iconName } from './iconUpload'
import { svgToLandMask } from './svgRaster'
import { bootFromAutosave, browserStorage, useAutosave } from './useAutosave'
import { useLiveSync, type LiveSyncController } from './useLiveSync'
import { useLiveView } from './useLiveView'
import type { Tool } from './tools'
import type { Focus, RouteCommand } from './useMapInteraction'

const PARAM_KEYS = Object.keys(LIMITS) as (keyof typeof LIMITS)[]

const toForm = (w: World): GenForm => ({
  seed: w.seed,
  size: sizeOfWorld(w).id,
  continents: String(w.params.continents),
  waterPct: String(w.params.waterPct),
  cellCount: String(w.params.cellCount),
  kingdoms: String(w.params.kingdoms),
  biomes: w.params.biomes,
  template: w.params.template ?? 'continents',
  climate: w.params.climate ?? 'northCold',
  placesDensity: w.params.placesDensity ?? 'normal',
})

function fromForm(f: GenForm): Required<GenInput> {
  const { width, height } = sizeById(f.size)
  const input = {
    ...DEFAULTS,
    seed: f.seed.trim() || DEFAULTS.seed,
    width,
    height,
    biomes: f.biomes,
    template: f.template,
    climate: f.climate,
    placesDensity: f.placesDensity,
  }
  for (const k of PARAM_KEYS) {
    const n = f[k].trim() === '' ? NaN : Math.round(Number(f[k]))
    const [min, max] = LIMITS[k]
    input[k] = Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : DEFAULTS[k]
  }
  return input
}

/** Makes a map and says how long it took ("<what> em N ms · ..."), the same way for generate and import. */
function timed(what: string, make: () => World): [World, Status] {
  const t = performance.now()
  const w = make()
  const ms = Math.round(performance.now() - t)
  return [w, { text: `${what} em ${ms} ms · ${w.points.length / 2} células · ${w.rivers.length} rios`, error: false }]
}

const timedGenerate = (input: GenInput) => timed('Gerado', () => generate(input))

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  Object.assign(document.createElement('a'), { href: url, download: name }).click()
  setTimeout(() => URL.revokeObjectURL(url), 0)
}

const fileBase = (w: World) => `mapa-${w.seed.replace(/[^\w-]/g, '_') || 'sem-nome'}`

export function App() {
  const [storage] = useState(browserStorage)
  const [initial] = useState(() => bootFromAutosave(storage, () => timedGenerate(DEFAULTS)))
  const [world, setWorldState] = useState<World>(initial.world)
  // The latest World, also between a setWorld and the next render: async work (icon upload) must build on it.
  const worldRef = useRef(world)
  const setWorld = (w: World) => {
    worldRef.current = w
    setWorldState(w)
  }
  const [status, setStatus] = useState<Status>(initial.status)
  const [form, setForm] = useState<GenForm>(() => toForm(initial.world))
  // Hand edits since this map was made, including sculpting (which hasHandEdits can't see). Saved with the
  // autosave, so a restored map still asks before being discarded.
  const edited = useRef(initial.edited)
  const [layers, setLayers] = useState<Layers>(DEFAULT_LAYERS)
  const [tool, setTool] = useState<Tool>('navigate')
  const [brush, setBrush] = useState<Brush>(() => ({
    radius: radiusDefault(initial.world),
    strength: 0.5,
    biome: Biome.Forest,
    state: 0,
    marker: 'city',
    routeKind: 'road',
    riverMode: 'draw',
    riverWidth: 'medium',
  }))
  // Undo can remove the selected item, so the selection is checked against the current world on every render.
  const [rawSelection, setSelection] = useState<Sel | null>(null)
  const selection = itemExists(world, rawSelection) ? rawSelection : null
  const [focus, setFocus] = useState<Focus | null>(null)
  const [livePulse, setLivePulse] = useState<LivePulse | null>(null)
  const [measure, setMeasure] = useState<{ points: MeasurePoint[]; cursor: MeasurePoint | null }>({ points: [], cursor: null })
  const [measureReset, setMeasureReset] = useState(0)
  const [routePointCount, setRoutePointCount] = useState(0)
  const [routeCommand, setRouteCommand] = useState<RouteCommand | null>(null)
  const [riverPointCount, setRiverPointCount] = useState(0)
  const [riverCommand, setRiverCommand] = useState<RouteCommand | null>(null)
  const kingdomVariant = useRef(0) // each "Gerar reinos" click gives a new layout
  const placesVariant = useRef(0) // each "Gerar lugares" click gives a fresh layout
  const rerollSalt = useRef(0) // each "Sortear nomes" click gives fresh names
  // Snapshots are World references (edits never mutate a World), so history costs no copies.
  // Every history change goes with a setWorld, which re-renders the undo/redo buttons.
  const [history] = useState(() => createHistory<World>())
  // An action (generate/import/sync) waiting for the user to confirm discarding hand edits.
  const [pendingDiscard, setPendingDiscard] = useState<{ onConfirm(): void; onCancel?(): void } | null>(null)
  const liveSyncRef = useRef<LiveSyncController | null>(null)
  const remoteViewRef = useRef<(ev: LiveViewEvent) => void>(() => {})

  const say = (text: string, error = false) => setStatus({ text, error })
  const autosave = useAutosave(storage, world, edited, initial.canSave)

  /** Applies an incoming World update pushed by the MCP live-preview bridge; undoable via the app's history. */
  function applyRemoteWorld(ev: LiveWorldEvent, follow: boolean, worldObj?: Record<string, unknown>) {
    if (!worldObj && !ev.worldJson) return
    try {
      const parsed = worldObj ? parseWorldObject(worldObj) : parseWorld(ev.worldJson!)
      const apply = () => {
        const prev = worldRef.current
        const merged = reuseUnchangedWorldData(prev, parsed)
        if (prev.width !== merged.width || prev.height !== merged.height) {
          setBrush((b) => ({ ...b, radius: scaleRadius(b.radius, prev, merged) }))
        }
        history.push(prev)
        setWorld(merged)
        if (ev.replaced || merged.points !== prev.points || merged.seed !== prev.seed) {
          setForm(toForm(merged))
          setSelection(null)
        } else {
          setSelection((sel) => (itemExists(merged, sel) ? sel : null))
        }
        liveSyncRef.current?.markApplied(ev.rev, merged)
        const highlights = ev.highlights ?? []
        say(describeLiveReason(ev.reason, highlights.at(-1)))
        if (highlights.length) {
          setLivePulse((p) => ({ highlights, n: (p?.n ?? 0) + 1 }))
          if (follow) {
            const pt = highlightCenter(highlights[highlights.length - 1])
            setFocus((f) => ({ ...pt, n: (f?.n ?? 0) + 1 }))
          }
        }
      }
      if (ev.reason === 'sync' && (edited.current || hasHandEdits(worldRef.current))) {
        liveSyncRef.current?.pause()
        setPendingDiscard({
          onConfirm: () => {
            apply()
            liveSyncRef.current?.discardQueued()
            liveSyncRef.current?.resume()
          },
          onCancel: () => {
            liveSyncRef.current?.pushWorld(worldRef.current, 'browser_keep')
            liveSyncRef.current?.resume()
            say('Edições locais mantidas.')
          },
        })
      } else {
        apply()
      }
    } catch (err) {
      say(`Erro ao aplicar atualização do MCP: ${(err as Error).message}`, true)
    }
  }

  const liveSync = useLiveSync({
    onRemoteWorld: applyRemoteWorld,
    onRemoteView: (ev) => remoteViewRef.current(ev),
    onConflict: (msg) => say(msg, true),
    getCurrentWorld: () => worldRef.current,
  })
  liveSyncRef.current = liveSync

  const handleRemoteView = useLiveView({
    worldRef,
    selection,
    layers,
    connected: liveSync.state === 'connected',
    pushView: liveSync.pushView,
    setSelection,
    setLayers,
  })
  remoteViewRef.current = handleRemoteView

  /** Replaces the map with a new one (generate/import): history belongs to the old map. */
  function show(w: World) {
    const prev = worldRef.current // read now: the updater runs after setWorld below has moved the ref
    setBrush((b) => ({ ...b, radius: scaleRadius(b.radius, prev, w) }))
    history.clear()
    edited.current = false
    setSelection(null)
    setMeasure({ points: [], cursor: null })
    setMeasureReset((n) => n + 1)
    setWorld(w)
    setForm(toForm(w))
    liveSync.pushWorld(w, 'browser_replace')
  }

  /**
   * Runs `action` now, or first asks (in a strip under the top bar) when it would throw away hand edits, including imported ones.
   * Display settings don't count: a new map keeps them.
   */
  function unlessEdited(action: () => void) {
    if (pendingDiscard) {
      pendingDiscard.onCancel?.()
      setPendingDiscard(null)
    }
    if (edited.current || hasHandEdits(world)) setPendingDiscard({ onConfirm: action })
    else action()
  }

  /**
   * One undo step. An edit that changed nothing (same World back) is ignored. `handEdit` false is for display
   * settings, which regenerating keeps anyway, so they don't make "Gerar" ask before discarding.
   */
  function commit(w: World, msg = 'Mapa editado.', handEdit = true) {
    if (w === worldRef.current) return
    if (handEdit) edited.current = true
    history.push(worldRef.current)
    setWorld(w)
    say(msg)
    liveSync.pushWorld(w, 'browser_edit')
  }

  /** New kingdoms (and their generated places) on the current terrain; hand-made places are kept. Undoable. */
  function regenerateKingdoms() {
    const { kingdoms: count, placesDensity } = fromForm(form)
    const variant = ++kingdomVariant.current
    let next = generateKingdoms(world, count, variant)
    if (placesDensity !== 'none') next = generatePlaces(next, { density: placesDensity, variant: ++placesVariant.current })
    commit(next, count ? 'Reinos gerados.' : 'Reinos removidos.')
    setSelection(null)
  }

  /** Regera apenas os lugares automáticos das categorias escolhidas, preservando terreno, reinos, capitais e marcadores manuais. */
  function regeneratePlaces(categories: PlaceCategory[]) {
    const density = fromForm(form).placesDensity
    const next = generatePlaces(world, { density, categories, variant: ++placesVariant.current })
    if (next === world) {
      say(density === 'none' ? 'Nenhum lugar automático para remover.' : 'Nenhum lugar gerado neste terreno.')
      return
    }
    const autoCount = next.markers.filter((m) => m.auto && m.kind !== 'capital').length
    commit(next, density === 'none' ? 'Lugares automáticos removidos.' : `Lugares gerados (${autoCount}).`)
    setSelection(null)
  }

  /** Gera estradas entre cidades/capitais e rotas marítimas entre portos, preservando rotas manuais. */
  function regenerateRoads() {
    const next = generateAllRoutes(world)
    if (next === world) {
      say('Nenhuma rota gerada (adicione reinos, povoados ou portos).')
      return
    }
    const autoCount = next.routes.filter((r) => r.auto).length
    commit(next, autoCount ? `Rotas geradas (${autoCount}).` : 'Rotas automáticas removidas.')
  }

  function chooseTool(t: Tool) {
    setTool(t)
    // The kingdom brush needs a kingdom to paint; default to the first one.
    if (t === 'kingdom' && !world.states.some((s) => s.id === brush.state)) setBrush({ ...brush, state: world.states[0]?.id ?? 0 })
  }

  /** Selects a place: announced for screen readers, and the Lugares section opens to show its editor. */
  function select(s: Sel | null, center = false) {
    setSelection(s)
    if (!s) return
    const it = findItem(world, s)
    if (it) {
      const label =
        'text' in it
          ? it.text
          : 'points' in it
            ? it.name || ROUTE_KIND_NAMES[it.kind]
            : 'cells' in it
              ? it.name || `Rio #${it.id}`
              : it.name
      say(`Selecionado: ${label}`)
    }
    const at = center && itemCenter(world, s)
    if (at) setFocus((f) => ({ ...at, n: (f?.n ?? 0) + 1 }))
  }

  // After "Gerar reinos" or undo the brush's kingdom may be gone: paint the first one instead. Likewise an
  // uploaded icon removed by undo or import: back to the kind's own icon.
  let liveBrush = brush.state === 0 || world.states.some((s) => s.id === brush.state) ? brush : { ...brush, state: world.states[0]?.id ?? 0 }
  if (liveBrush.icon !== undefined && !world.icons.some((i) => i.id === liveBrush.icon)) liveBrush = { ...liveBrush, icon: undefined }

  function undo() {
    const w = history.undo(world)
    if (!w) return
    setWorld(w)
    say('Desfeito.')
    liveSync.pushWorld(w, 'browser_undo')
  }

  function redo() {
    const w = history.redo(world)
    if (!w) return
    setWorld(w)
    say('Refeito.')
    liveSync.pushWorld(w, 'browser_redo')
  }

  const onUndoRedoKey = useEffectEvent((e: KeyboardEvent) => {
    if (!(e.ctrlKey || e.metaKey) || isTyping(e.target)) return
    const k = e.key.toLowerCase()
    if (k === 'z' && !e.shiftKey) undo()
    else if ((k === 'z' && e.shiftKey) || k === 'y') redo()
    else return
    e.preventDefault()
  })

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => onUndoRedoKey(e)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  function regenerate(f: GenForm) {
    unlessEdited(() => {
      const [w, s] = timedGenerate(fromForm(f))
      show({ ...w, settings: world.settings, icons: world.icons }) // a new map keeps your settings and uploaded icons
      setStatus(s)
    })
  }

  async function exportPng() {
    try {
      download(await renderPng(world, 2, layers), `${fileBase(world)}.png`)
      say('PNG exportado.')
    } catch (err) {
      say((err as Error).message, true)
    }
  }

  async function exportSvg() {
    try {
      const { renderSvg } = await import('../render/svg') // carries the font files: loaded only when asked
      download(await renderSvg(world, layers), `${fileBase(world)}.svg`)
      say('SVG exportado.')
    } catch (err) {
      say((err as Error).message, true)
    }
  }

  function exportGazetteer() {
    const md = generateGazetteer(world)
    download(new Blob([md], { type: 'text/markdown;charset=utf-8' }), `${fileBase(world)}-gazetteer.md`)
    say('Gazetteer em Markdown exportado.')
  }

  async function uploadIcon(file: File) {
    try {
      const src = await fileToIconSrc(file)
      const added = addIcon(worldRef.current, iconName(file), src) // edits made while decoding are kept
      if (!added) throw new Error('O mapa já tem o máximo de ícones, ou a imagem ficou grande demais.')
      commit(added[0], 'Ícone enviado.')
      setBrush((b) => ({ ...b, icon: added[1] }))
    } catch (err) {
      say(`Não foi possível enviar o ícone: ${(err as Error).message}`, true)
    }
  }

  function deleteIcon(id: number) {
    const uses = world.markers.filter((m) => m.icon === id).length
    commit(removeIcon(world, id), `Ícone excluído${uses ? `; ${uses} marcador(es) voltaram ao ícone do tipo` : ''}. Ctrl+Z desfaz.`)
    setBrush((b) => ({ ...b, icon: undefined }))
  }

  /** "Importar mapa": a saved JSON, or an SVG drawing used as the land outline. */
  function importMap(file: File) {
    return /\.svg$/i.test(file.name) || file.type === 'image/svg+xml' ? importSvg(file) : importJson(file)
  }

  /** A new map on the drawing's outline, with the form's seed, cells and kingdoms; settings and icons stay. */
  async function importSvg(file: File) {
    try {
      const input = fromForm(form)
      const mask = await svgToLandMask(file, input.width) // the chosen size's long side
      const [w, s] = timed(`${file.name} importado`, () => generateFromMask(input, mask)) // throws before touching the current map
      unlessEdited(() => {
        const { settings, icons } = worldRef.current // the map may have changed while the file was read
        show({ ...w, settings, icons })
        setStatus(s)
      })
    } catch (err) {
      say(`Não foi possível importar o SVG: ${(err as Error).message}`, true)
    }
  }

  async function importJson(file: File) {
    try {
      const w = parseWorld(await file.text()) // throws before touching the current map
      unlessEdited(() => {
        show(w)
        say(`Importado: ${file.name}`)
      })
    } catch (err) {
      say(`Não foi possível importar: ${(err as Error).message}`, true)
    }
  }

  const measuredPts = measure.cursor ? [...measure.points, measure.cursor] : measure.points
  const measurement = measuredPts.length >= 2 ? measurePath(measuredPts, world.settings, layers.roads ? world.routes : undefined) : null

  return (
    <>
      <div className="top">
        <TopBar
          onExportPng={exportPng}
          onExportSvg={exportSvg}
          onExportJson={() => {
            download(new Blob([serializeWorld(world)], { type: 'application/json' }), `${fileBase(world)}.json`)
            say('JSON exportado.')
          }}
          onExportGazetteer={exportGazetteer}
          onImport={importMap}
          autosave={{ available: !!storage, failing: autosave.failing, backup: autosave.backup }}
          onClearSaved={() => {
            autosave.clear()
            say(storage ? 'Dados salvos neste navegador apagados. O mapa volta a ser salvo na próxima edição.' : 'Este navegador não permite salvar dados locais.')
          }}
          canUndo={history.canUndo()}
          canRedo={history.canRedo()}
          onUndo={undo}
          onRedo={redo}
          status={status}
          live={liveSync}
          onPushLive={() => {
            liveSync.pushWorld(worldRef.current, 'browser_sync')
            say('Mapa atual enviado ao servidor MCP.')
          }}
        />
        {pendingDiscard && (
          <ConfirmDiscard
            onConfirm={() => {
              const action = pendingDiscard
              setPendingDiscard(null)
              action.onConfirm()
            }}
            onCancel={() => {
              const action = pendingDiscard
              setPendingDiscard(null)
              action.onCancel?.()
            }}
          />
        )}
      </div>
      <aside className="panel">
        <Section id="generator" title="Gerador" defaultOpen>
          <GeneratorPanel
            form={form}
            onChange={setForm}
            onGenerate={() => regenerate(form)}
            // only Math.random in the app; it stays outside generate()
            onRandomSeed={() => regenerate({ ...form, seed: Math.random().toString(36).slice(2, 8) })}
            onGenerateKingdoms={regenerateKingdoms}
            onGeneratePlaces={regeneratePlaces}
            onGenerateRoads={regenerateRoads}
          />
        </Section>
        <Section id="tools" title="Ferramentas" defaultOpen>
          <ToolPanel
            tool={tool}
            onTool={chooseTool}
            brush={liveBrush}
            onBrush={setBrush}
            maxRadius={radiusMax(world)}
            states={world.states}
            icons={world.icons}
            onUploadIcon={uploadIcon}
            onDeleteIcon={deleteIcon}
            measurement={measurement}
            measurePointCount={measure.points.length}
            onClearMeasure={() => {
              setMeasure({ points: [], cursor: null })
              setMeasureReset((n) => n + 1)
            }}
            routePointCount={routePointCount}
            onFinishRoute={() => setRouteCommand((c) => ({ type: 'finish', n: (c?.n ?? 0) + 1 }))}
            onCancelRoute={() => setRouteCommand((c) => ({ type: 'cancel', n: (c?.n ?? 0) + 1 }))}
            riverPointCount={riverPointCount}
            onFinishRiver={() => setRiverCommand((c) => ({ type: 'finish', n: (c?.n ?? 0) + 1 }))}
            onCancelRiver={() => setRiverCommand((c) => ({ type: 'cancel', n: (c?.n ?? 0) + 1 }))}
          />
        </Section>
        <Section id="places" title="Lugares" openWhen={selection}>
          <PlacesPanel
            world={world}
            selection={selection}
            onSelect={select}
            onPatch={(s, p) => commit(patchItem(world, s, p))}
            onDelete={(s) => {
              const msg = s.type === 'state' ? 'Reino excluído.' : s.type === 'route' ? 'Rota excluída.' : s.type === 'river' ? 'Rio excluído.' : 'Removido.'
              commit(removeItem(world, s), msg)
              setSelection(null)
            }}
            onAddState={() => {
              const [w, s] = addState(world)
              commit(w, 'Reino criado.')
              setSelection(s)
              setBrush({ ...brush, state: s.id })
            }}
            onRerollStateNames={(id) => commit(rerollStateNames(world, id, ++rerollSalt.current), 'Nomes sorteados pela cultura.')}
          />
        </Section>
      </aside>
      <MapCanvas
        world={world}
        layers={layers}
        tool={tool}
        brush={liveBrush}
        onCommit={commit}
        selection={selection}
        onSelect={select}
        focus={focus}
        livePulse={livePulse}
        onMeasure={(points, cursor) => setMeasure({ points, cursor })}
        measureReset={measureReset}
        onRouteDraft={setRoutePointCount}
        routeCommand={routeCommand}
        onRiverDraft={setRiverPointCount}
        riverCommand={riverCommand}
      />
      <MapDock>
        <DockPanel title="Camadas">
          <LayerToggles layers={layers} theme={world.settings.theme} onChange={setLayers} />
        </DockPanel>
        <DockPanel title="Mapa">
          <MapSettingsPanel world={world} onPatch={(p) => commit(patchSettings(world, p), 'Configurações do mapa alteradas.', false)} />
        </DockPanel>
        <DockPanel title="Legenda">
          <BiomeLegend theme={world.settings.theme} />
        </DockPanel>
        <ThemePicker theme={world.settings.theme} onChange={(theme) => commit(patchSettings(world, { theme }), 'Estilo do mapa alterado.', false)} />
      </MapDock>
    </>
  )
}
