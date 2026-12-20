import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { Biome } from '../core/biomes'
import type { Brush } from '../core/brush'
import { CITY_SIZE_NAMES, findCity, removeCity, upsertCity, type CityRecord } from '../core/city'
import { createCityForMarker } from '../core/cityGen'
import { generateGazetteer } from '../core/gazetteer'
import { DEFAULTS, generate, type GenInput } from '../core/generate'
import { createHistory, type History } from '../core/history'
import { generateFromMask } from '../core/importMask'
import type { PlaceCategory } from '../core/icons'
import { addIcon, addState, findItem, hasHandEdits, itemCenter, itemExists, patchItem, removeIcon, removeItem, rerollStateNames, type Sel } from '../core/items'
import { generateKingdoms, kingdomBounds, type CropRect } from '../core/kingdoms'
import { describeLiveReason, highlightCenter, reuseUnchangedWorldData, type LiveViewEvent, type LiveWorldEvent } from '../core/liveProtocol'
import { radiusDefault, radiusMax, scaleRadius, sizeById, sizeOfWorld } from '../core/mapSize'
import { formatDistanceKm, measurePath, type MeasurePoint } from '../core/measure'
import { generatePlaces } from '../core/places'
import { generateAllRoutes } from '../core/routes'
import { patchSettings } from '../core/settings'
import { clampSubmapCrop, computeSubmapLayout, createSubmap, type SubmapLayout } from '../core/submap'
import {
  addChildSubmap,
  ancestorsOf,
  childrenOf,
  createSubmapTree,
  getActiveNode,
  hasEditedInSubtree,
  hasEditedInTree,
  removeSubmapNode,
  resolveRemoteTreeSync,
  selectNode,
  syncActiveNode,
  worldLabel,
  type ActiveNodeSnapshot,
  type SubmapTree,
} from '../core/submapTree'
import { LIMITS, parseWorld, parseWorldObject, ROUTE_KIND_NAMES, serializeWorld, type World } from '../core/world'
import { DEFAULT_LAYERS, type Layers } from '../render/draw'
import { renderPng, type SubmapInset } from '../render/renderer'
import type { View } from '../render/view'
import { BiomeLegend } from './BiomeLegend'
import { CityView } from './CityView'
import { ConfirmDiscard } from './ConfirmDiscard'
import { GeneratorPanel, type GenForm } from './GeneratorPanel'
import { LayerToggles } from './LayerToggles'
import { MapSettingsPanel } from './MapSettingsPanel'
import { MapCanvas, type LivePulse } from './MapCanvas'
import { PlacesPanel } from './PlacesPanel'
import { Section } from './Section'
import type { Status } from './StatusMessage'
import { ToolPanel, type SubmapConfig } from './ToolPanel'
import { TopBar, type TopBarCityItem, type TopBarSubmapItem } from './TopBar'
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

const REPLACE_REASONS = new Set(['generate_world', 'load_world', 'import_svg_outline', 'sync', 'resync', 'browser_replace'])

const DEFAULT_SUBMAP_CONFIG: SubmapConfig = {
  size: 'medium',
  detail: 0.65,
  tributaries: false,
  localPlaces: false,
  title: '',
}

function inferCropFromRegion(parent: World, child: World): CropRect | undefined {
  const cr = child.params.region
  if (!cr) return undefined
  const pr = parent.params.region
  const pu0 = pr ? pr.u0 : 0
  const pv0 = pr ? pr.v0 : 0
  const pu1 = pr ? pr.u1 : 1
  const pv1 = pr ? pr.v1 : 1
  const pw = pu1 - pu0
  const ph = pv1 - pv0
  if (pw <= 0 || ph <= 0) return undefined
  const minX = ((cr.u0 - pu0) / pw) * parent.width
  const maxX = ((cr.u1 - pu0) / pw) * parent.width
  const minY = ((cr.v0 - pv0) / ph) * parent.height
  const maxY = ((cr.v1 - pv0) / ph) * parent.height
  if (
    !Number.isFinite(minX) ||
    !Number.isFinite(minY) ||
    !Number.isFinite(maxX) ||
    !Number.isFinite(maxY) ||
    minX < 0 ||
    minY < 0 ||
    maxX > parent.width ||
    maxY > parent.height ||
    minX >= maxX ||
    minY >= maxY
  ) {
    return undefined
  }
  return { minX, minY, maxX, maxY }
}

function countDescendants(tree: SubmapTree, nodeId: string): number {
  const start = tree.nodes[nodeId]
  if (!start) return 0
  let count = 0
  const visited = new Set<string>([nodeId])
  const stack = [...start.childIds]
  while (stack.length > 0) {
    const id = stack.pop()!
    if (visited.has(id)) continue
    visited.add(id)
    const node = tree.nodes[id]
    if (!node) continue
    count++
    for (const cid of node.childIds) stack.push(cid)
  }
  return count
}

function focusMapCanvas() {
  if (typeof document === 'undefined') return
  requestAnimationFrame(() => document.querySelector<HTMLElement>('.map-canvas')?.focus({ preventScroll: true }))
}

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
  const [submapRect, setSubmapRect] = useState<CropRect | null>(null)
  const [submapConfig, setSubmapConfig] = useState<SubmapConfig>(DEFAULT_SUBMAP_CONFIG)
  const [activeCityMarkerId, setActiveCityMarkerId] = useState<number | null>(null)
  const [toolsOpenKey, setToolsOpenKey] = useState(0)
  const [pendingView, setPendingView] = useState<{ view: View; n: number } | null>(null)
  const pendingViewSeq = useRef(0)
  const kingdomVariant = useRef(0) // each "Gerar reinos" click gives a new layout
  const placesVariant = useRef(0) // each "Gerar lugares" click gives a fresh layout
  const rerollSalt = useRef(0) // each "Sortear nomes" click gives fresh names
  // Snapshots are World references (edits never mutate a World), so history costs no copies.
  // Every history change goes with a setWorld (or replaceHistory), which re-renders the undo/redo buttons.
  const [history, setHistory] = useState<History<World>>(() => createHistory<World>())
  const historyRef = useRef<History<World>>(history)
  const replaceHistory = (h: History<World>) => {
    historyRef.current = h
    setHistory(h)
  }
  const [submapTree, setSubmapTreeState] = useState<SubmapTree>(() => createSubmapTree(initial.world, initial.edited, history))
  const submapTreeRef = useRef<SubmapTree>(submapTree)
  const setSubmapTree = (next: SubmapTree) => {
    submapTreeRef.current = next
    setSubmapTreeState(next)
  }
  const activeSnap = (): ActiveNodeSnapshot => ({
    world: worldRef.current,
    edited: edited.current,
    history: historyRef.current,
  })
  // An action (generate/import/sync) waiting for the user to confirm discarding hand edits.
  const [pendingDiscard, setPendingDiscard] = useState<{ onConfirm(): void; onCancel?(): void } | null>(null)
  const liveSyncRef = useRef<LiveSyncController | null>(null)
  const remoteViewRef = useRef<(ev: LiveViewEvent) => void>(() => {})

  const say = (text: string, error = false) => setStatus({ text, error })
  const autosave = useAutosave(storage, world, edited, initial.canSave)

  /** Activates a target node from `nextTree`, keeping history, edited flag, brush scale, selection, measure, submap, pendingView and form in sync. */
  function activateTree(nextTree: SubmapTree, opts?: { nextView?: View }) {
    const prev = worldRef.current
    const target = getActiveNode(nextTree)
    const next = target.world
    setSubmapTree(nextTree)
    replaceHistory(target.history)
    edited.current = target.edited
    if (prev.width !== next.width || prev.height !== next.height) {
      setBrush((b) => ({ ...b, radius: scaleRadius(b.radius, prev, next) }))
    }
    setSelection(null)
    setActiveCityMarkerId(null)
    setMeasure({ points: [], cursor: null })
    setMeasureReset((n) => n + 1)
    setSubmapRect(null)
    setSubmapConfig((c) => (c.title ? { ...c, title: '' } : c))
    if (opts?.nextView) {
      setPendingView({ view: opts.nextView, n: ++pendingViewSeq.current })
    }
    setWorld(next)
    setForm(toForm(next))
  }

  /** Applies an incoming World update pushed by the MCP live-preview bridge; undoable via the app's history. */
  function applyRemoteWorld(ev: LiveWorldEvent, follow: boolean, worldObj?: Record<string, unknown>) {
    if (!worldObj && !ev.worldJson) return
    try {
      const parsed = worldObj ? parseWorldObject(worldObj) : parseWorld(ev.worldJson!)
      const apply = () => {
        const prev = worldRef.current
        const merged = reuseUnchangedWorldData(prev, parsed)
        const syncResult = resolveRemoteTreeSync({
          tree: submapTreeRef.current,
          snap: activeSnap(),
          parsed,
          mergedWithPrev: merged,
          reason: ev.reason,
          replaced: ev.replaced,
          isReplaceReason: REPLACE_REASONS.has(ev.reason),
          inferCrop: inferCropFromRegion,
          reuseWorld: reuseUnchangedWorldData,
        })

        if (syncResult.kind === 'tree') {
          activateTree(syncResult.tree)
        } else {
          if (prev.width !== merged.width || prev.height !== merged.height) {
            setBrush((b) => ({ ...b, radius: scaleRadius(b.radius, prev, merged) }))
            setSubmapRect(null)
          }
          historyRef.current.push(prev)
          setWorld(merged)
          if (ev.replaced || merged.points !== prev.points || merged.seed !== prev.seed) {
            setForm(toForm(merged))
            setSelection(null)
          } else {
            setSelection((sel) => (itemExists(merged, sel) ? sel : null))
          }
        }
        liveSyncRef.current?.markApplied(ev.rev, syncResult.appliedWorld)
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

  /** Replaces the map with a new one (generate/import): history and submap tree belong to the old map. */
  function show(w: World) {
    activateTree(createSubmapTree(w, false, createHistory<World>()))
    liveSync.pushWorld(w, 'browser_replace')
  }

  function startKingdomSubmap(stateId: number) {
    try {
      const st = world.states.find((s) => s.id === stateId)
      const rect = clampSubmapCrop(world, kingdomBounds(world, stateId, 0.1))
      setSubmapRect(rect)
      setSubmapConfig((c) => ({ ...c, title: st?.name ?? '' }))
      setTool('submap')
      setToolsOpenKey((n) => n + 1)
      const cx = (rect.minX + rect.maxX) / 2
      const cy = (rect.minY + rect.maxY) / 2
      setFocus((f) => ({ x: cx, y: cy, n: (f?.n ?? 0) + 1 }))
      say(`Área do submapa definida para ${st?.name ?? 'o reino'}. Ajuste o recorte e clique em “Gerar submapa”.`)
    } catch (err) {
      say((err as Error).message, true)
    }
  }

  function generateSubmapFromRect() {
    if (!submapRect) return
    const rect = submapRect
    const cfg = submapConfig
    if (pendingDiscard) {
      pendingDiscard.onCancel?.()
      setPendingDiscard(null)
    }
    try {
      const t = performance.now()
      const sub = createSubmap(worldRef.current, {
        crop: rect,
        size: cfg.size,
        detail: cfg.detail,
        generateTributaries: cfg.tributaries,
        generateLocalPlaces: cfg.localPlaces,
        title: cfg.title.trim() || undefined,
      })
      const ms = Math.round(performance.now() - t)
      activateTree(addChildSubmap(submapTreeRef.current, activeSnap(), { world: sub, crop: rect, label: worldLabel(sub) }))
      setTool('navigate')
      say(`Submapa gerado em ${ms} ms · ${sub.points.length / 2} células · ${sub.rivers.length} rios`)
      liveSync.pushWorld(sub, 'browser_submap')
      focusMapCanvas()
    } catch (err) {
      say(`Não foi possível gerar o submapa: ${(err as Error).message}`, true)
    }
  }

  function returnToParent() {
    const tree = submapTreeRef.current
    const ancestors = ancestorsOf(tree)
    const parent = ancestors[0]
    if (!parent) return
    if (pendingDiscard) {
      pendingDiscard.onCancel?.()
      setPendingDiscard(null)
    }
    const nextParentDepth = ancestors.length - 1
    activateTree(selectNode(tree, parent.id, activeSnap()))
    say(`Retornou ao mapa pai: ${parent.label}`)
    liveSync.pushWorld(parent.world, 'browser_return_parent')
    if (nextParentDepth === 0) focusMapCanvas()
  }

  function openChildSubmap(id: string) {
    const tree = submapTreeRef.current
    const target = tree.nodes[id]
    if (!target || id === tree.activeId) return
    if (pendingDiscard) {
      pendingDiscard.onCancel?.()
      setPendingDiscard(null)
    }
    activateTree(selectNode(tree, id, activeSnap()))
    setTool('navigate')
    say(`Submapa: ${target.label}`)
    liveSync.pushWorld(target.world, 'browser_enter_child')
    focusMapCanvas()
  }

  function zoomEnterSubmap(id: string, nextView: View) {
    const tree = submapTreeRef.current
    const target = tree.nodes[id]
    if (!target || id === tree.activeId) return
    if (pendingDiscard) {
      pendingDiscard.onCancel?.()
      setPendingDiscard(null)
    }
    activateTree(selectNode(tree, id, activeSnap()), { nextView })
    say(`Submapa: ${target.label}`)
    liveSync.pushWorld(target.world, 'browser_enter_child')
  }

  function zoomExitSubmap(nextView: View) {
    const tree = submapTreeRef.current
    const parent = ancestorsOf(tree)[0]
    if (!parent) return
    if (pendingDiscard) {
      pendingDiscard.onCancel?.()
      setPendingDiscard(null)
    }
    activateTree(selectNode(tree, parent.id, activeSnap()), { nextView })
    say(`Mapa pai: ${parent.label}`)
    liveSync.pushWorld(parent.world, 'browser_return_parent')
  }

  function deleteChildSubmap(id: string) {
    if (pendingDiscard) {
      pendingDiscard.onCancel?.()
      setPendingDiscard(null)
    }
    const synced = syncActiveNode(submapTreeRef.current, activeSnap())
    const node = synced.nodes[id]
    if (!node || id === synced.rootId) return
    const run = () => {
      const latest = syncActiveNode(submapTreeRef.current, activeSnap())
      const target = latest.nodes[id]
      if (!target || id === latest.rootId) return
      setSubmapTree(removeSubmapNode(latest, id))
      say(`Submapa “${target.label}” excluído.`)
    }
    if (hasEditedInSubtree(synced, id)) setPendingDiscard({ onConfirm: run })
    else run()
  }

  /**
   * Runs `action` now, or first asks (in a strip under the top bar) when it would throw away hand edits, including imported ones
   * or edits in any node of the submap tree. Display settings don't count: a new map keeps them.
   */
  function unlessEdited(action: () => void) {
    if (pendingDiscard) {
      pendingDiscard.onCancel?.()
      setPendingDiscard(null)
    }
    if (hasEditedInTree(submapTreeRef.current, { world: worldRef.current, edited: edited.current })) {
      setPendingDiscard({ onConfirm: action })
    } else action()
  }

  /**
   * One undo step. An edit that changed nothing (same World back) is ignored. `handEdit` false is for display
   * settings, which regenerating keeps anyway, so they don't make "Gerar" ask before discarding.
   */
  function commit(w: World, msg = 'Mapa editado.', handEdit = true) {
    if (w === worldRef.current) return
    if (handEdit) edited.current = true
    historyRef.current.push(worldRef.current)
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
    const prev = worldRef.current
    const w = historyRef.current.undo(prev)
    if (!w) return
    if (w.width !== prev.width || w.height !== prev.height) {
      setBrush((b) => ({ ...b, radius: scaleRadius(b.radius, prev, w) }))
      setSubmapRect(null)
    }
    setWorld(w)
    say('Desfeito.')
    liveSync.pushWorld(w, 'browser_undo')
  }

  function redo() {
    const prev = worldRef.current
    const w = historyRef.current.redo(prev)
    if (!w) return
    if (w.width !== prev.width || w.height !== prev.height) {
      setBrush((b) => ({ ...b, radius: scaleRadius(b.radius, prev, w) }))
      setSubmapRect(null)
    }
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
  let submapLayout: SubmapLayout | null = null
  if (submapRect) {
    try {
      submapLayout = computeSubmapLayout(world, submapRect, submapConfig.size)
    } catch {
      submapLayout = null
    }
  }
  const activeNode = submapTree.nodes[submapTree.activeId]
  const ancestors = useMemo(() => ancestorsOf(submapTree), [submapTree])
  const parentNode = ancestors[0]
  const parentDepth = ancestors.length
  const parentLabel = parentNode?.label
  const parentContext = useMemo(() => {
    if (!parentNode || !activeNode?.crop) return null
    return { world: parentNode.world, crop: activeNode.crop }
  }, [parentNode, activeNode?.crop])
  const directChildren = useMemo(() => childrenOf(submapTree), [submapTree])
  const submapInsets = useMemo<SubmapInset[]>(
    () =>
      directChildren
        .filter((c): c is typeof c & { crop: CropRect } => !!c.crop)
        .map((c) => ({ id: c.id, label: c.label, crop: c.crop, world: c.world })),
    [directChildren],
  )
  const childSubmaps = useMemo<TopBarSubmapItem[]>(
    () =>
      directChildren.map((c) => ({
        id: c.id,
        label: c.label,
        sizeText: `${formatDistanceKm(c.world.width * c.world.settings.kmPerUnit)} × ${formatDistanceKm(c.world.height * c.world.settings.kmPerUnit)}`,
        descendantCount: countDescendants(submapTree, c.id),
      })),
    [submapTree, directChildren],
  )

  const topBarCities = useMemo<TopBarCityItem[]>(
    () =>
      (world.cities ?? []).map((c) => ({
        markerId: c.markerId,
        name: c.name,
        sizeLabel: CITY_SIZE_NAMES[c.size],
        iconicCount: c.iconics.length,
      })),
    [world.cities],
  )

  const openCityForMarker = (markerId: number) => {
    const marker = world.markers.find((m) => m.id === markerId)
    if (!marker) return
    const existing = findCity(world, markerId)
    if (existing) {
      setActiveCityMarkerId(markerId)
      say(`Mapa urbano de ${existing.name} aberto.`)
      return
    }
    const created = createCityForMarker(world, marker)
    commit(upsertCity(world, created), `Mapa da cidade "${created.name}" gerado.`)
    setActiveCityMarkerId(markerId)
  }

  const deleteCityByMarker = (markerId: number) => {
    const existing = findCity(world, markerId)
    if (!existing) return
    commit(removeCity(world, markerId), `Mapa da cidade "${existing.name}" excluído.`)
    if (activeCityMarkerId === markerId) setActiveCityMarkerId(null)
  }

  const activeCity = activeCityMarkerId !== null ? findCity(world, activeCityMarkerId) : undefined

  if (activeCity) {
    return (
      <CityView
        city={activeCity}
        theme={world.settings.theme}
        worldLabel={worldLabel(world)}
        canUndo={history.canUndo()}
        canRedo={history.canRedo()}
        status={status}
        onUndo={undo}
        onRedo={redo}
        onTheme={(theme) => commit(patchSettings(world, { theme }), 'Estilo do mapa alterado.', false)}
        onCommitCity={(nextCity: CityRecord, msg?: string) => commit(upsertCity(world, nextCity), msg)}
        onDeleteCity={() => deleteCityByMarker(activeCity.markerId)}
        onReturnToWorld={() => {
          setActiveCityMarkerId(null)
          say(`De volta ao mapa ${worldLabel(world)}.`)
        }}
        onStatus={say}
      />
    )
  }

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
          parentDepth={parentDepth}
          parentLabel={parentLabel}
          onReturnToParent={returnToParent}
          childSubmaps={childSubmaps}
          onOpenSubmap={openChildSubmap}
          onDeleteSubmap={deleteChildSubmap}
          cities={topBarCities}
          onOpenCity={openCityForMarker}
          onDeleteCity={deleteCityByMarker}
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
        <Section id="tools" title="Ferramentas" defaultOpen openWhen={toolsOpenKey}>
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
            submapRect={submapRect}
            submapLayout={submapLayout}
            submapConfig={submapConfig}
            onSubmapConfig={setSubmapConfig}
            onGenerateSubmap={generateSubmapFromRect}
            onClearSubmap={() => setSubmapRect(null)}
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
            onCreateKingdomSubmap={startKingdomSubmap}
            onOpenCity={openCityForMarker}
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
        submapRect={submapRect}
        onSubmapRect={setSubmapRect}
        onConfirmSubmap={generateSubmapFromRect}
        submapInsets={submapInsets}
        parentContext={parentContext}
        pendingView={pendingView}
        onZoomEnterSubmap={zoomEnterSubmap}
        onZoomExitSubmap={zoomExitSubmap}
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
