import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import type { AccountBoot } from '../core/accountSync'
import type { KV } from '../core/autosave'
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
import { generateKingdoms, type CropRect } from '../core/kingdoms'
import { describeLiveReason, highlightCenter, reuseUnchangedWorldData, type LiveViewEvent, type LiveWorldEvent } from '../core/liveProtocol'
import { radiusDefault, radiusMax, scaleRadius, sizeById, sizeOfWorld } from '../core/mapSize'
import { formatDistanceKm, measurePath, type MeasurePoint } from '../core/measure'
import { generatePlaces } from '../core/places'
import { generateAllRoutes } from '../core/routes'
import { patchSettings } from '../core/settings'
import { computeSubmapLayout, createSubmap, resolveSubmapArea, type SubmapLayout, type SubmapSource } from '../core/submap'
import {
  addChildSubmap,
  ancestorsOf,
  childrenOf,
  createSubmapTree,
  getActiveNode,
  hasEditedInSubtree,
  hasEditedInTree,
  insertChild,
  removeSubmapNode,
  selectNode,
  setNodeWorld,
  syncActiveNode,
  worldLabel,
  type ActiveNodeSnapshot,
  type SubmapTree,
} from '../core/submapTree'
import { LIMITS, parseWorld, parseWorldObject, ROUTE_KIND_NAMES, serializeWorld, type World } from '../core/world'
import { DEFAULT_LAYERS, type Layers } from '../render/draw'
import { renderPng, type SubmapInset } from '../render/renderer'
import type { View } from '../render/view'
import { AccountConfirm, AccountNotice, accountProblem, accountStatus } from './AccountMenu'
import { BiomeLegend } from './BiomeLegend'
import { CityView } from './CityView'
import { ConfirmDiscard, ReplacedMap } from './ConfirmDiscard'
import { GeneratorPanel, type GenForm } from './GeneratorPanel'
import { LayerToggles } from './LayerToggles'
import { MapSettingsPanel } from './MapSettingsPanel'
import { MapCanvas, type LivePulse } from './MapCanvas'
import type { SubmapMode } from './useMapInteraction'
import { PlacesPanel } from './PlacesPanel'
import { Section } from './Section'
import { Sidebar } from './Sidebar'
import type { Status } from './StatusMessage'
import { ToolPanel, type SubmapConfig } from './ToolPanel'
import { TopBar, type TopBarCityItem, type TopBarSubmapItem } from './TopBar'
import { ThemePicker } from './ThemePicker'
import { loadPreferences, savePreferences, ZOOM_SPEEDS, type Preferences } from './preferences'
import { PreferencesPanel } from './PreferencesPanel'
import { DockPanel, MapDock } from './MapDock'
import { isTyping } from './dom'
import { fileToIconSrc, iconName } from './iconUpload'
import { svgToLandMask } from './svgRaster'
import { replacesSameRoot, useAccount } from './useAccount'
import { bootFromAutosave, browserStorage, useAutosave, type Boot } from './useAutosave'
import { useLiveSync, type LiveSyncController, type RemoteTreeChange } from './useLiveSync'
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

const DEFAULT_SUBMAP_CONFIG: SubmapConfig = {
  size: 'medium',
  detail: 0.65,
  tributaries: false,
  localPlaces: false,
  title: '',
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

/** O mapa que o boot da conta abriu; o autosave só diz se é seguro gravar por cima do que já está guardado. */
function bootFromAccount(storage: KV | null, tree: SubmapTree): Boot {
  const { world, edited, label } = getActiveNode(tree)
  const saved = bootFromAutosave(storage, () => [world, { text: '', error: false }])
  const status = saved.status.error ? saved.status : { text: `Mapa aberto: ${label}`, error: false }
  return { world, edited, status, canSave: saved.canSave }
}

/** `boot`: o que a conta abriu antes de o editor montar; null = sem conta ou sem item, como sempre foi. */
export function App({ boot = null }: { boot?: AccountBoot | null }) {
  const [storage] = useState(browserStorage)
  const [initial] = useState(() => (boot?.opened ? bootFromAccount(storage, boot.opened.tree) : bootFromAutosave(storage, () => timedGenerate(DEFAULTS))))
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
  const [preferences, setPreferences] = useState(() => loadPreferences(storage))
  const changePreferences = (p: Preferences) => {
    setPreferences(p)
    savePreferences(storage, p)
  }
  const setSidebar = (sidebar: boolean) => changePreferences({ ...preferences, sidebar })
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
  const [submapMode, setSubmapMode] = useState<SubmapMode>('rect')
  const [submapSource, setSubmapSource] = useState<SubmapSource | null>(null)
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
  const [history, setHistory] = useState<History<World>>(() => (boot?.opened ? getActiveNode(boot.opened.tree).history : createHistory<World>()))
  const historyRef = useRef<History<World>>(history)
  const replaceHistory = (h: History<World>) => {
    historyRef.current = h
    setHistory(h)
  }
  const [submapTree, setSubmapTreeState] = useState<SubmapTree>(() => boot?.opened?.tree ?? createSubmapTree(initial.world, initial.edited, history))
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
  /** A árvore em tela, com o mapa aberto persistido no nó ativo. */
  const currentTree = () => syncActiveNode(submapTreeRef.current, activeSnap())
  // A local action (generate/import/delete) waiting for the user to confirm discarding hand edits.
  const [pendingDiscard, setPendingDiscard] = useState<{ onConfirm(): void } | null>(null)
  /** "Apagar dados salvos" esperando resposta: o elemento que volta a ter o foco. */
  const [clearAsking, setClearAsking] = useState<HTMLElement | null>(null)
  // The server's question (replace this tab's map?) stays apart: only an explicit answer or a new map settles it.
  const remoteAnswer = useRef<((accept: boolean) => void) | null>(null)
  const [remoteAsking, setRemoteAsking] = useState(false)
  /** The tab's edited tree that was replaced without asking, offered back until dismissed. */
  const [replaced, setReplaced] = useState<{ tree: SubmapTree; source: 'mcp' | 'browser' } | null>(null)
  const liveSyncRef = useRef<LiveSyncController | null>(null)
  const remoteViewRef = useRef<(ev: LiveViewEvent) => void>(() => {})

  const say = (text: string, error = false) => setStatus({ text, error })
  const autosave = useAutosave(storage, world, edited, initial.canSave, submapTree.activeId)
  const account = useAccount({
    boot,
    bootGenerated: !boot?.opened && !initial.edited,
    getTree: currentTree,
    openTree: replaceTree,
    unlessEdited,
    say,
  })
  // Depois de useAccount, que cria o sincronizador e diz a ele a que item pertence o mapa inicial.
  useEffect(() => account.changed(currentTree()), [world, submapTree])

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
    setSubmapSource(null)
    setSubmapConfig((c) => (c.title ? { ...c, title: '' } : c))
    if (opts?.nextView) {
      setPendingView({ view: opts.nextView, n: ++pendingViewSeq.current })
    }
    setWorld(next)
    setForm(toForm(next))
  }

  /** A new size makes any chosen region meaningless; new cells also do for shapes (the rectangle still frames the same place). */
  function dropSubmapArea(prev: World, next: World) {
    if (prev.width !== next.width || prev.height !== next.height) setSubmapSource(null)
    else if (prev.points !== next.points) setSubmapSource((s) => (s?.crop ? s : null))
  }

  function pulseHighlights(ev: LiveWorldEvent, follow: boolean) {
    const highlights = ev.highlights ?? []
    if (!highlights.length) return
    setLivePulse((p) => ({ highlights, n: (p?.n ?? 0) + 1 }))
    if (follow) {
      const pt = highlightCenter(highlights[highlights.length - 1])
      setFocus((f) => ({ ...pt, n: (f?.n ?? 0) + 1 }))
    }
  }

  /** Applies an incoming World update pushed by the MCP live-preview bridge; undoable via that map's history. */
  function applyRemoteWorld(ev: LiveWorldEvent, follow: boolean, worldObj?: Record<string, unknown>) {
    if (!worldObj && !ev.worldJson) return
    try {
      const parsed = worldObj ? parseWorldObject(worldObj) : parseWorld(ev.worldJson!)
      const tree = submapTreeRef.current
      const message = describeLiveReason(ev.reason, ev.highlights?.at(-1))

      if (ev.mapId && ev.mapId !== tree.activeId) {
        // A map that is not shown: the edit goes into its node; the tab only moves there when following the agent.
        const node = tree.nodes[ev.mapId]
        if (!node) return
        const merged = reuseUnchangedWorldData(node.world, parsed)
        node.history.push(node.world)
        const next = setNodeWorld(syncActiveNode(tree, activeSnap()), node.id, merged)
        if (node.id === tree.rootId && merged.points !== node.world.points) account.adopted(next)
        liveSyncRef.current?.markApplied(node.id, ev.rev, merged)
        if (follow && ev.source === 'mcp') {
          activateTree({ ...next, activeId: node.id })
          say(message)
          pulseHighlights(ev, true)
        } else {
          setSubmapTree(next)
          say(`${message} (no mapa “${node.label}”)`)
        }
        return
      }

      const prev = worldRef.current
      const merged = reuseUnchangedWorldData(prev, parsed)
      if (prev.width !== merged.width || prev.height !== merged.height) {
        setBrush((b) => ({ ...b, radius: scaleRadius(b.radius, prev, merged) }))
      }
      dropSubmapArea(prev, merged)
      historyRef.current.push(prev)
      setWorld(merged)
      if (tree.activeId === tree.rootId && merged.points !== prev.points) account.adopted(currentTree())
      if (ev.replaced || merged.points !== prev.points || merged.seed !== prev.seed) {
        setForm(toForm(merged))
        setSelection(null)
      } else {
        setSelection((sel) => (itemExists(merged, sel) ? sel : null))
      }
      liveSyncRef.current?.markApplied(tree.activeId, ev.rev, merged)
      say(message)
      pulseHighlights(ev, follow)
    } catch (err) {
      say(`Erro ao aplicar atualização do MCP: ${(err as Error).message}`, true)
    }
  }

  /** Applies a structural change of the server's submap tree; the shown map only changes if the change says so. */
  function applyRemoteTree(change: RemoteTreeChange) {
    const shown = submapTreeRef.current.activeId
    if (change.replacedBy && hasLocalEdits()) {
      setReplaced({ tree: syncActiveNode(submapTreeRef.current, activeSnap()), source: change.replacedBy })
    }
    let tree = change.adopt ?? syncActiveNode(submapTreeRef.current, activeSnap())
    for (const id of change.remove) tree = removeSubmapNode(tree, id)
    for (const { info, world } of change.add) {
      if (info.parentId && tree.nodes[info.parentId] && !tree.nodes[info.id]) {
        tree = insertChild(tree, info.parentId, { id: info.id, world, crop: info.crop })
      }
    }
    if (change.show && tree.nodes[change.show]) tree = { ...tree, activeId: change.show }
    if (change.adopt && replacesSameRoot(currentTree(), tree)) account.adopted(tree)
    if (change.adopt || tree.activeId !== shown) activateTree(tree)
    else setSubmapTree(tree)
    const kept = (change.kept ?? []).map((id) => `“${tree.nodes[id]?.label}”`)
    if (!kept.length) say(describeLiveReason(change.reason))
    else if (kept.length === 1) say(`O submapa ${kept[0]} tinha edições suas não enviadas e foi mantido.`)
    else say(`Os submapas ${kept.join(', ')} tinham edições suas não enviadas e foram mantidos.`)
  }

  function hasLocalEdits() {
    return hasEditedInTree(submapTreeRef.current, { world: worldRef.current, edited: edited.current }) || hasHandEdits(worldRef.current)
  }

  function answerRemote(accept: boolean) {
    const resolve = remoteAnswer.current
    remoteAnswer.current = null
    setRemoteAsking(false)
    resolve?.(accept)
  }

  /** Asks (when there are hand edits) before the server's map takes the place of this tab's. */
  function confirmReplace(): Promise<boolean> {
    answerRemote(false) // a question left over from an earlier connection
    if (!hasLocalEdits()) return Promise.resolve(true)
    return new Promise((resolve) => {
      remoteAnswer.current = resolve
      setRemoteAsking(true)
    })
  }

  const liveSync = useLiveSync({
    getLocalTree: currentTree,
    confirmReplace,
    onRemoteWorld: applyRemoteWorld,
    onRemoteTree: applyRemoteTree,
    onRemoteView: (ev) => remoteViewRef.current(ev),
    onConflict: (msg) => say(msg, true),
  })
  liveSyncRef.current = liveSync

  const handleRemoteView = useLiveView({
    worldRef,
    mapId: submapTree.activeId,
    selection,
    layers,
    connected: liveSync.state === 'connected',
    pushView: liveSync.pushView,
    setSelection,
    setLayers,
  })
  remoteViewRef.current = handleRemoteView

  /** Another whole tree on screen, by the user's choice: the live session gets it too. */
  function replaceTree(tree: SubmapTree) {
    setPendingDiscard(null)
    setReplaced(null)
    activateTree(tree)
    answerRemote(false)
    liveSync.pushTree('browser_replace')
  }

  /** Replaces the map with a new one: history and submap tree belong to the old map. A generated one only joins the account's list once changed. */
  function show(w: World, how: 'generated' | 'imported') {
    const tree = createSubmapTree(w, false, createHistory<World>())
    if (how === 'generated') account.generated(tree)
    replaceTree(tree)
  }

  function restoreReplaced() {
    if (!replaced) return
    replaceTree(replaced.tree)
    say('Mapa anterior restaurado.')
    focusMapCanvas()
  }

  function startKingdomSubmap(stateId: number) {
    try {
      const st = world.states.find((s) => s.id === stateId)
      const source: SubmapSource = { kingdomId: stateId, followBorder: true }
      const rect = resolveSubmapArea(world, source).crop
      setSubmapMode('kingdom')
      setSubmapSource(source)
      setTool('submap')
      setToolsOpenKey((n) => n + 1)
      const cx = (rect.minX + rect.maxX) / 2
      const cy = (rect.minY + rect.maxY) / 2
      setFocus((f) => ({ x: cx, y: cy, n: (f?.n ?? 0) + 1 }))
      say(`O submapa vai seguir as fronteiras de ${st?.name ?? 'o reino'}. Clique em “Gerar submapa” ou troque a Forma.`)
    } catch (err) {
      say((err as Error).message, true)
    }
  }

  function chooseSubmapMode(mode: SubmapMode) {
    setSubmapMode(mode)
    // The rectangle keeps the current framing as an editable crop; a shape starts from nothing.
    setSubmapSource(mode === 'rect' && submapArea ? { crop: submapArea.crop } : null)
  }

  function chooseSubmapKingdom(stateId: number) {
    setSubmapSource({ kingdomId: stateId, followBorder: true })
  }

  function generateSubmapFromRect() {
    if (!submapSource || !submapArea) return
    const rect = submapArea.crop
    const cfg = submapConfig
    setPendingDiscard(null)
    try {
      const t = performance.now()
      const sub = createSubmap(worldRef.current, {
        ...submapSource,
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
      liveSync.pushWorld(submapTreeRef.current.activeId, sub, 'browser_submap')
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
    setPendingDiscard(null)
    const nextParentDepth = ancestors.length - 1
    activateTree(selectNode(tree, parent.id, activeSnap()))
    say(`Retornou ao mapa pai: ${parent.label}`)
    if (nextParentDepth === 0) focusMapCanvas()
  }

  function openChildSubmap(id: string) {
    const tree = submapTreeRef.current
    const target = tree.nodes[id]
    if (!target || id === tree.activeId) return
    setPendingDiscard(null)
    activateTree(selectNode(tree, id, activeSnap()))
    setTool('navigate')
    say(`Submapa: ${target.label}`)
    focusMapCanvas()
  }

  function zoomEnterSubmap(id: string, nextView: View) {
    const tree = submapTreeRef.current
    const target = tree.nodes[id]
    if (!target || id === tree.activeId) return
    setPendingDiscard(null)
    activateTree(selectNode(tree, id, activeSnap()), { nextView })
    say(`Submapa: ${target.label}`)
  }

  function zoomExitSubmap(nextView: View) {
    const tree = submapTreeRef.current
    const parent = ancestorsOf(tree)[0]
    if (!parent) return
    setPendingDiscard(null)
    activateTree(selectNode(tree, parent.id, activeSnap()), { nextView })
    say(`Mapa pai: ${parent.label}`)
  }

  function deleteChildSubmap(id: string) {
    setPendingDiscard(null)
    const synced = syncActiveNode(submapTreeRef.current, activeSnap())
    const node = synced.nodes[id]
    if (!node || id === synced.rootId) return
    const run = () => {
      const latest = syncActiveNode(submapTreeRef.current, activeSnap())
      const target = latest.nodes[id]
      if (!target || id === latest.rootId) return
      const next = removeSubmapNode(latest, id)
      setSubmapTree(next)
      liveSync.deleteMaps(Object.keys(latest.nodes).filter((nodeId) => !next.nodes[nodeId]))
      say(`Submapa “${target.label}” excluído.`)
    }
    if (hasEditedInSubtree(synced, id)) setPendingDiscard({ onConfirm: run })
    else run()
  }

  /**
   * Runs `action` now, or first asks (in a strip under the top bar) when it would throw away hand edits, including imported ones
   * or edits in any node of the submap tree. Display settings don't count: a new map keeps them. Nothing is lost when
   * the account holds exactly this map, so then it doesn't ask.
   */
  function unlessEdited(action: () => void, atRisk = false) {
    setPendingDiscard(null)
    const handEdits = hasEditedInTree(submapTreeRef.current, { world: worldRef.current, edited: edited.current })
    if (atRisk || (handEdits && !account.isSaved(currentTree()))) {
      setPendingDiscard({ onConfirm: action })
    } else action()
  }

  /**
   * One undo step. An edit that changed nothing (same World back) is ignored. `handEdit` false is for display
   * settings, which regenerating keeps anyway, so they don't make "Gerar" ask before discarding.
   */
  function commit(w: World, msg = 'Mapa editado.', handEdit = true) {
    if (w === worldRef.current) return
    // Following the agent can switch maps mid-gesture: a world built on the previous one must not land on this one.
    if (w.points !== worldRef.current.points) return say('O mapa mudou durante a edição; repita a ação.', true)
    if (handEdit) edited.current = true
    historyRef.current.push(worldRef.current)
    setWorld(w)
    say(msg)
    liveSync.pushWorld(submapTreeRef.current.activeId, w, 'browser_edit')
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
    }
    dropSubmapArea(prev, w)
    setWorld(w)
    say('Desfeito.')
    liveSync.pushWorld(submapTreeRef.current.activeId, w, 'browser_undo')
  }

  function redo() {
    const prev = worldRef.current
    const w = historyRef.current.redo(prev)
    if (!w) return
    if (w.width !== prev.width || w.height !== prev.height) {
      setBrush((b) => ({ ...b, radius: scaleRadius(b.radius, prev, w) }))
    }
    dropSubmapArea(prev, w)
    setWorld(w)
    say('Refeito.')
    liveSync.pushWorld(submapTreeRef.current.activeId, w, 'browser_redo')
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
      show({ ...w, settings: world.settings, icons: world.icons }, 'generated') // a new map keeps your settings and uploaded icons
      setStatus(s)
    })
  }

  function dismissClear() {
    clearAsking?.focus()
    setClearAsking(null)
  }

  /** "Apagar dados salvos": o autosave e as cópias locais da conta; os mapas da conta ficam nela. */
  async function clearSaved(force = false) {
    const from = clearAsking ?? (document.activeElement as HTMLElement | null) ?? document.body
    if (clearAsking) dismissClear()
    if (!(await account.controller.clearLocal(force))) return setClearAsking(from)
    autosave.clear()
    say(storage ? 'Dados salvos neste navegador apagados. O mapa volta a ser salvo na próxima edição.' : 'Este navegador não permite salvar dados locais.')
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
      const mapId = submapTreeRef.current.activeId
      const src = await fileToIconSrc(file)
      if (submapTreeRef.current.activeId !== mapId) throw new Error('o mapa mudou durante o envio; tente de novo.')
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
        show({ ...w, settings, icons }, 'imported')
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
        show(w, 'imported')
        say(`Importado: ${file.name}`)
      })
    } catch (err) {
      say(`Não foi possível importar: ${(err as Error).message}`, true)
    }
  }

  const measuredPts = measure.cursor ? [...measure.points, measure.cursor] : measure.points
  const measurement = measuredPts.length >= 2 ? measurePath(measuredPts, world.settings, layers.roads ? world.routes : undefined) : null
  // Only what the outline depends on: a kingdom's border is not traced again on every edit of places or labels.
  const [submapArea, submapError] = useMemo((): [ReturnType<typeof resolveSubmapArea> | null, string | null] => {
    if (!submapSource) return [null, null]
    try {
      return [resolveSubmapArea(world, submapSource), null]
    } catch (err) {
      return [null, (err as Error).message]
    }
  }, [submapSource, world.points, world.stateId, world.biome])
  const submapRect: CropRect | null = submapArea?.crop ?? null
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

  // The city view has no top bar, so there the account's problems go to its status line.
  const accountState = account.controller.state
  const inCity = !!activeCity
  useEffect(() => {
    if (!inCity) return
    const problem = accountProblem(account.controller)
    if (problem) say(problem, true)
    else if (accountState === 'offline') say(accountStatus(account.controller)!)
  }, [inCity, accountState])

  if (activeCity) {
    return (
      <CityView
        city={activeCity}
        theme={world.settings.theme}
        zoomButtons={preferences.zoomButtons}
        wheelSpeed={ZOOM_SPEEDS[preferences.zoomSpeed]}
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
        sidebar={preferences.sidebar}
        onSidebar={setSidebar}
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
          autosave={{ available: !!storage, failing: autosave.failing, backup: autosave.backup, account: !!account.controller.info?.user }}
          onClearSaved={() => void clearSaved()}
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
            answerRemote(false) // sending this map is the answer to a pending question
            liveSync.pushTree('browser_sync')
            say('Mapa atual enviado ao servidor MCP.')
          }}
          account={account.controller}
        />
        {clearAsking && (
          <AccountConfirm action="Apagar mesmo assim" onConfirm={() => void clearSaved(true)} onCancel={dismissClear}>
            Há mudanças que ainda não chegaram à conta e podem se perder. Apagar os dados salvos neste navegador mesmo assim?
          </AccountConfirm>
        )}
        <AccountNotice account={account.controller} onDone={focusMapCanvas} />
        {pendingDiscard ? (
          <ConfirmDiscard
            key="local"
            onConfirm={() => {
              setPendingDiscard(null)
              pendingDiscard.onConfirm()
            }}
            onCancel={() => setPendingDiscard(null)}
          />
        ) : (
          remoteAsking && liveSync.state === 'connected' && (
            <ConfirmDiscard
              key="remote"
              onConfirm={() => answerRemote(true)}
              onCancel={() => {
                say('Edições locais mantidas.')
                answerRemote(false)
              }}
            />
          )
        )}
        {replaced && <ReplacedMap source={replaced.source} onRestore={restoreReplaced} onDismiss={() => setReplaced(null)} />}
      </div>
      <Sidebar sidebar={preferences.sidebar} onSidebar={setSidebar}>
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
            submapMode={submapMode}
            onSubmapMode={chooseSubmapMode}
            submapKingdom={submapSource?.kingdomId ?? null}
            onSubmapKingdom={chooseSubmapKingdom}
            submapError={submapError}
            submapRect={submapRect}
            submapLayout={submapLayout}
            submapConfig={submapConfig}
            onSubmapConfig={setSubmapConfig}
            onGenerateSubmap={generateSubmapFromRect}
            onClearSubmap={() => setSubmapSource(null)}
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
      </Sidebar>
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
        submapMode={submapMode}
        submapRect={submapRect}
        submapShape={submapArea?.shape ?? null}
        onSubmapRect={(crop) => setSubmapSource(crop && { crop })}
        onSubmapPolygon={(polygon) => setSubmapSource(polygon && { polygon })}
        onConfirmSubmap={generateSubmapFromRect}
        submapInsets={submapInsets}
        parentContext={parentContext}
        pendingView={pendingView}
        showSubmaps={preferences.showSubmaps}
        onZoomEnterSubmap={preferences.submapZoom ? zoomEnterSubmap : undefined}
        onZoomExitSubmap={preferences.submapZoom ? zoomExitSubmap : undefined}
        zoomButtons={preferences.zoomButtons}
        wheelSpeed={ZOOM_SPEEDS[preferences.zoomSpeed]}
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
        <DockPanel title="Configurações">
          <PreferencesPanel preferences={preferences} onChange={changePreferences} />
        </DockPanel>
        <ThemePicker theme={world.settings.theme} onChange={(theme) => commit(patchSettings(world, { theme }), 'Estilo do mapa alterado.', false)} />
      </MapDock>
    </>
  )
}
