import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { NO_BIOME } from '../core/biomes'
import type { Brush } from '../core/brush'
import { removeItem, type Sel } from '../core/items'
import type { MeasurePoint } from '../core/measure'
import type { World } from '../core/world'
import { createBrushOverlay } from '../render/brushOverlay'
import type { Layers } from '../render/draw'
import { createMeasureOverlay } from '../render/measureOverlay'
import type { Renderer } from '../render/renderer'
import { createRiverOverlay } from '../render/riverOverlay'
import { createRouteOverlay } from '../render/routeOverlay'
import { centerOn, HOME, screenToWorld, transform, zoomAt, type View } from '../render/view'
import { placeItem } from './gestures/place'
import { createRiverDraft, type RiverDraft } from './gestures/river'
import { createRouteDraft, type RouteDraft } from './gestures/route'
import { startSelect } from './gestures/select'
import { startStroke } from './gestures/stroke'
import type { Gesture, GestureEnv } from './gestures/types'
import { toolDef, type Tool } from './tools'

/** The zoom steps shared by the +, −, 0 keys and the zoom buttons. */
export type ViewCommand = 'in' | 'out' | 'home'

/** A request to center the view on a map point; a new `n` triggers it even for the same point. */
export type Focus = { x: number; y: number; n: number }
export type RouteCommand = { type: 'finish' | 'cancel'; n: number }

export interface MapInteractionOptions {
  world: World
  tool: Tool
  brush: Brush
  onCommit(w: World, msg?: string): void
  selection: Sel | null
  onSelect(s: Sel | null): void
  focus: Focus | null
  layers: Layers
  /** Frame margin around the map, in map units (see view.framePad). */
  pad: number
  /** Called as the ruler's points or live cursor change, so the side panel can mirror the readout. */
  onMeasure?(points: MeasurePoint[], cursor: MeasurePoint | null): void
  /** Incrementing this clears any active ruler path. */
  measureReset?: number
  /** Chamado quando muda a quantidade de âncoras no rascunho da ferramenta de rotas. */
  onRouteDraft?(pointCount: number): void
  /** Comando disparado pelos botões Concluir/Cancelar do painel lateral. */
  routeCommand?: RouteCommand | null
  /** Chamado quando muda a quantidade de âncoras no rascunho da ferramenta de rios. */
  onRiverDraft?(pointCount: number): void
  /** Comando disparado pelos botões Concluir/Cancelar da ferramenta de rios. */
  riverCommand?: RouteCommand | null
  /** Botão direito com Selecionar ou Navegar: pede o menu "adicionar aqui" (ponto no mapa + posição na tela); null fecha. */
  onAddMenu?(at: AddMenuAt | null): void
}

export type AddMenuAt = { x: number; y: number; px: number; py: number }

const WHEEL_ZOOM = 0.0015 // zoom per wheel pixel
const LINE_PX = 33 // Firefox reports mouse wheel notches in lines (deltaMode 1)
const PAGE_PX = 400
const KEY_PAN = 60 // CSS px per arrow key press
const KEY_ZOOM = 1.25
const MEASURE_DRAG_PX = 5
// Arrow key -> pan direction (the map moves the opposite way to the view).
const KEY_PANS: Record<string, [number, number]> = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }

/**
 * Mouse/keyboard on the map: wheel zoom, pan (Space + drag, middle button, or the Navegar tool), and the active
 * tool's gesture (see gestures/ and tools.ts). Keys on the focused canvas: arrows pan, + / - zoom, 0 resets,
 * Esc cancels, Delete removes the selected marker/label.
 * View, gesture and cursor live in refs, so moving the mouse never re-renders React; the renderer repaints itself.
 */
export function useMapInteraction(canvasRef: RefObject<HTMLCanvasElement | null>, rendererRef: RefObject<Renderer | null>, opts: MapInteractionOptions) {
  const [brushOverlay] = useState(createBrushOverlay)
  const [measureOverlay] = useState(createMeasureOverlay)
  const [routeOverlay] = useState(createRouteOverlay)
  const [riverOverlay] = useState(createRiverOverlay)
  const live = useRef(opts)
  live.current = opts
  const view = useRef<View>(HOME)
  const measureRef = useRef<{ points: MeasurePoint[]; cursor: MeasurePoint | null; locked: boolean }>({ points: [], cursor: null, locked: false })
  const routeDraftRef = useRef<RouteDraft | null>(null)
  const lastRouteCount = useRef(0)
  const riverDraftRef = useRef<RiverDraft | null>(null)
  const lastRiverCount = useRef(0)

  const syncMeasure = useCallback(
    (points: MeasurePoint[], cursor: MeasurePoint | null, locked: boolean) => {
      measureRef.current = { points, cursor, locked }
      const routes = live.current.layers.roads ? live.current.world.routes : undefined
      measureOverlay.setState(points.length ? { points: [...points], cursor, settings: live.current.world.settings, routes } : null)
      live.current.onMeasure?.([...points], cursor)
      rendererRef.current?.draw(view.current)
    },
    [measureOverlay, rendererRef],
  )

  // Both read only refs, so they are stable and the listener effect below can use them.
  const zoomBy = useCallback(
    (factor: number, px: number, py: number) => {
      const { world, pad } = live.current
      const r = canvasRef.current!.getBoundingClientRect()
      view.current = zoomAt(view.current, world.width, world.height, pad, r.width, r.height, px, py, factor)
    },
    [canvasRef],
  )
  /** Zooms about the canvas centre, or back to the whole map; the caller repaints. */
  const step = useCallback(
    (c: ViewCommand) => {
      if (c === 'home') {
        view.current = HOME
        return
      }
      const r = canvasRef.current!.getBoundingClientRect()
      zoomBy(c === 'in' ? KEY_ZOOM : 1 / KEY_ZOOM, r.width / 2, r.height / 2)
    },
    [canvasRef, zoomBy],
  )

  // A new map (generate/import) has a new points array; edits and undo keep it, so they keep the view.
  useEffect(() => {
    view.current = HOME
    rendererRef.current?.draw(view.current)
  }, [opts.world.points, rendererRef])

  useEffect(() => rendererRef.current?.addOverlay(brushOverlay.overlay), [rendererRef, brushOverlay])
  useEffect(() => rendererRef.current?.addOverlay(measureOverlay.overlay), [rendererRef, measureOverlay])
  useEffect(() => rendererRef.current?.addOverlay(routeOverlay.overlay), [rendererRef, routeOverlay])
  useEffect(() => rendererRef.current?.addOverlay(riverOverlay.overlay), [rendererRef, riverOverlay])

  // Limpa o rascunho de rota ao trocar de ferramenta, tipo de rota ou mapa.
  useEffect(() => {
    routeDraftRef.current?.cancel()
  }, [opts.tool, opts.brush.routeKind, opts.world.points])

  // Limpa o rascunho/destaque de rio ao trocar ferramenta, modo, mapa, relevo, rios ou camada de rios.
  useEffect(() => {
    riverDraftRef.current?.cancel()
  }, [opts.tool, opts.brush.riverMode, opts.world.points, opts.world.elevation, opts.world.biome, opts.world.rivers, opts.layers.rivers])

  // Executa Concluir/Cancelar disparado pelo painel lateral.
  useEffect(() => {
    if (!opts.routeCommand) return
    if (opts.routeCommand.type === 'finish') routeDraftRef.current?.finish()
    else routeDraftRef.current?.cancel()
  }, [opts.routeCommand])

  useEffect(() => {
    if (!opts.riverCommand) return
    if (opts.riverCommand.type === 'finish') riverDraftRef.current?.finish()
    else riverDraftRef.current?.cancel()
  }, [opts.riverCommand])

  // Clear ruler when leaving the ruler tool or when "Limpar medição" is clicked.
  useEffect(() => {
    if (opts.tool !== 'measure' || opts.measureReset) {
      if (measureRef.current.points.length || measureRef.current.cursor) syncMeasure([], null, false)
    }
  }, [opts.tool, opts.measureReset, syncMeasure])

  // Refresh the on-canvas ruler callout if scale, grid, or routes change while a ruler line is visible.
  useEffect(() => {
    const m = measureRef.current
    if (!m.points.length) return
    const routes = opts.layers.roads ? opts.world.routes : undefined
    measureOverlay.setState({ points: [...m.points], cursor: m.cursor, settings: opts.world.settings, routes })
    rendererRef.current?.draw(view.current)
  }, [opts.world.settings, opts.world.routes, opts.layers.roads, measureOverlay, rendererRef])

  const { focus } = opts
  useEffect(() => {
    const canvas = canvasRef.current
    if (!focus || !canvas) return
    const { world, pad } = live.current
    view.current = centerOn(view.current, world.width, world.height, pad, canvas.clientWidth, canvas.clientHeight, focus.x, focus.y)
    rendererRef.current?.draw(view.current)
  }, [focus, canvasRef, rendererRef])

  useEffect(() => {
    const canvas = canvasRef.current!
    let space = false
    let pan: { x: number; y: number } | null = null
    let gesture: Gesture | null = null
    let button = -1 // the mouse button that started the current pan/gesture
    let shrinking = false // right-click / Shift: shrinks kingdom or erases painted biome
    // Kingdom and biome brushes support alternate-erase with the right button, or Shift for pens and touchpads.
    const shrinks = (e: PointerEvent) => {
      const def = toolDef(live.current.tool)
      return def.kind === 'stroke' && (def.brush === 'kingdom' || def.brush === 'biome') && (e.button === 2 || e.shiftKey)
    }

    const redraw = () => rendererRef.current?.draw(view.current)
    const local = (e: { clientX: number; clientY: number }) => {
      const r = canvas.getBoundingClientRect()
      return { px: e.clientX - r.left, py: e.clientY - r.top, w: r.width, h: r.height }
    }
    // A click on the frame margin or beside the sheet must not create an item off the map.
    const onSheet = (x: number, y: number) => x >= 0 && y >= 0 && x <= live.current.world.width && y <= live.current.world.height
    const toWorld = (e: PointerEvent) => {
      const { world, pad } = live.current
      const { px, py, w, h } = local(e)
      return screenToWorld(view.current, world.width, world.height, pad, w, h, px, py)
    }
    const env: GestureEnv = {
      world: () => live.current.world,
      brush: () => live.current.brush,
      layers: () => live.current.layers,
      renderer: () => rendererRef.current,
      commit: (w, msg) => live.current.onCommit(w, msg),
      selection: () => live.current.selection,
      select: (s) => live.current.onSelect(s),
      worldPerPx: () => {
        const { world, pad } = live.current
        return 1 / transform(view.current, world.width, world.height, pad, canvas.clientWidth, canvas.clientHeight).s
      },
    }

    const routeDraft = createRouteDraft(env, (state, count) => {
      routeOverlay.setState(state)
      if (count !== lastRouteCount.current) {
        lastRouteCount.current = count
        live.current.onRouteDraft?.(count)
      }
      redraw()
    })
    routeDraftRef.current = routeDraft

    const riverDraft = createRiverDraft(env, (state, count) => {
      riverOverlay.setState(state)
      if (count !== lastRiverCount.current) {
        lastRiverCount.current = count
        live.current.onRiverDraft?.(count)
      }
      redraw()
    })
    riverDraftRef.current = riverDraft

    /** Updates the brush circle and mouse cursor for the current state, then repaints. */
    const refresh = (e: PointerEvent | null) => {
      const def = toolDef(live.current.tool)
      const panning = pan !== null || space || def.kind === 'view'
      if (!e || panning || def.kind !== 'stroke') brushOverlay.setCursor(null)
      else {
        const [x, y] = toWorld(e)
        const b = live.current.brush
        const erasing =
          shrinking ||
          (!gesture && e.shiftKey && shrinks(e)) ||
          (def.brush === 'biome' && b.biome === NO_BIOME) ||
          (def.brush === 'kingdom' && b.state === 0)
        brushOverlay.setCursor({ x, y, r: b.radius, dashed: erasing })
      }
      canvas.style.cursor = pan ? 'grabbing' : panning ? 'grab' : def.kind === 'select' ? 'default' : 'crosshair'
      redraw()
    }
    const endGesture = (commit: boolean) => {
      gesture?.end(commit)
      gesture = null
    }

    const startMeasure = (x: number, y: number): Gesture => {
      const cur = measureRef.current
      const basePoints = cur.locked ? [{ x, y }] : [...cur.points, { x, y }]
      let last: MeasurePoint = { x, y }
      let dragged = false
      syncMeasure(basePoints, null, false)
      return {
        move(mx, my) {
          if (!dragged && Math.hypot(mx - x, my - y) >= MEASURE_DRAG_PX * env.worldPerPx()) dragged = true
          last = { x: mx, y: my }
          syncMeasure(basePoints, last, false)
        },
        end(commit) {
          if (!commit) return syncMeasure([], null, false)
          if (dragged) syncMeasure([...basePoints, last], null, true)
          else syncMeasure(basePoints, last, false)
        },
      }
    }

    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const dy = e.deltaY * (e.deltaMode === 1 ? LINE_PX : e.deltaMode === 2 ? PAGE_PX : 1)
      const { px, py } = local(e)
      live.current.onAddMenu?.(null)
      zoomBy(Math.exp(-dy * WHEEL_ZOOM), px, py)
      redraw()
    }

    const onDown = (e: PointerEvent) => {
      if (button !== -1) return // a gesture is already running
      // preventDefault below also cancels the browser's focus-on-click, so focus explicitly: map keys need it.
      canvas.focus({ preventScroll: true })
      live.current.onAddMenu?.(null)
      const def = toolDef(live.current.tool)
      if (e.button === 1 || (e.button === 0 && (space || def.kind === 'view'))) {
        e.preventDefault() // no middle-button autoscroll
        pan = { x: e.clientX, y: e.clientY }
      } else if (def.kind === 'measure' && e.button === 2 && !space) {
        syncMeasure([], null, false)
        return
      } else if ((def.kind === 'select' || def.kind === 'view') && e.button === 2 && !space) {
        const [x, y] = toWorld(e)
        const { px, py } = local(e)
        e.preventDefault() // no click-focus on the canvas, which would steal focus from the menu
        if (onSheet(x, y)) live.current.onAddMenu?.({ x, y, px, py })
        return
      } else if (def.kind === 'route' && e.button === 2 && !space) {
        routeDraft.cancel()
        return
      } else if (def.kind === 'river' && e.button === 2 && !space) {
        riverDraft.cancel()
        return
      } else if (e.button === 0 || (e.button === 2 && !space && shrinks(e))) {
        const [x, y] = toWorld(e)
        shrinking = shrinks(e)
        if (def.kind === 'stroke') gesture = startStroke(env, def.brush, x, y, shrinking)
        else if (def.kind === 'select') gesture = startSelect(env, x, y)
        else if (def.kind === 'measure') gesture = startMeasure(x, y)
        else if (def.kind === 'route') {
          const { px, py } = local(e)
          routeDraft.click(x, y, px, py)
        } else if (def.kind === 'river') {
          const { px, py } = local(e)
          riverDraft.click(x, y, px, py)
        }
        else if (def.kind === 'place' && onSheet(x, y)) placeItem(env, def.place, x, y)
        if (!gesture) return refresh(e) // a click with nothing to drag
      } else return
      button = e.button
      canvas.setPointerCapture(e.pointerId)
      refresh(e)
    }

    const onMove = (e: PointerEvent) => {
      if (pan) {
        view.current = { ...view.current, x: view.current.x + e.clientX - pan.x, y: view.current.y + e.clientY - pan.y }
        pan = { x: e.clientX, y: e.clientY }
      } else if (gesture) {
        gesture.move(...toWorld(e))
      } else if (toolDef(live.current.tool).kind === 'measure' && measureRef.current.points.length > 0 && !measureRef.current.locked) {
        const [x, y] = toWorld(e)
        syncMeasure(measureRef.current.points, { x, y }, false)
      } else if (toolDef(live.current.tool).kind === 'route') {
        const [x, y] = toWorld(e)
        routeDraft.hover(x, y)
      } else if (toolDef(live.current.tool).kind === 'river') {
        const [x, y] = toWorld(e)
        riverDraft.hover(x, y)
      }
      refresh(e)
    }

    const onUp = (e: PointerEvent) => {
      if (e.type === 'pointerup' && e.button !== button) return // another button released mid-gesture
      button = -1
      shrinking = false
      pan = null
      endGesture(e.type === 'pointerup')
      refresh(e)
    }

    const onLeave = () => {
      if (toolDef(live.current.tool).kind === 'measure' && measureRef.current.points.length > 0 && !measureRef.current.locked) {
        syncMeasure(measureRef.current.points, null, false)
      }
      if (toolDef(live.current.tool).kind === 'route') routeDraft.leave()
      if (toolDef(live.current.tool).kind === 'river') riverDraft.leave()
      refresh(null)
    }

    // Space-pan only when the map or the page itself has focus, so Space still presses a focused button.
    const spaceTarget = (t: EventTarget | null) => t === document.body || t === canvas
    const onSpace = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || !spaceTarget(e.target)) return
      e.preventDefault() // don't scroll the page
      space = e.type === 'keydown'
      refresh(null)
    }
    const onBlur = () => {
      space = false // keyup is lost if the window loses focus mid-press
      refresh(null)
    }

    // Keys on the focused canvas: the keyboard path for navigating the map.
    const onCanvasKey = (e: KeyboardEvent) => {
      const { selection, world, tool } = live.current
      if (KEY_PANS[e.key]) {
        const [dx, dy] = KEY_PANS[e.key]
        view.current = { ...view.current, x: view.current.x + dx * KEY_PAN, y: view.current.y + dy * KEY_PAN }
      } else if (e.key === '+' || e.key === '=') step('in')
      else if (e.key === '-') step('out')
      else if (e.key === '0') step('home')
      else if (e.key === 'Escape') {
        endGesture(false)
        if (tool === 'measure') syncMeasure([], null, false)
        if (tool === 'route') routeDraft.cancel()
        if (tool === 'river') riverDraft.cancel()
      } else if (e.key === 'Enter' && tool === 'route' && routeDraft.hasPoints()) {
        routeDraft.finish()
      } else if (e.key === 'Enter' && tool === 'river' && riverDraft.hasPoints()) {
        riverDraft.finish()
      } else if (e.key === 'Backspace' && tool === 'route' && routeDraft.hasPoints()) {
        routeDraft.popPoint()
      } else if (e.key === 'Backspace' && tool === 'river' && riverDraft.hasPoints()) {
        riverDraft.popPoint()
      } else if (e.key === 'Backspace' && tool === 'measure' && measureRef.current.points.length > 0) {
        const next = measureRef.current.points.slice(0, -1)
        syncMeasure(next, next.length ? measureRef.current.cursor : null, false)
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selection && selection.type !== 'state') {
        const msg = selection.type === 'route' ? 'Rota excluída.' : selection.type === 'river' ? 'Rio excluído.' : 'Removido.'
        live.current.onCommit(removeItem(world, selection), msg)
        live.current.onSelect(null)
      } else return
      e.preventDefault()
      redraw()
    }

    const listeners: [EventTarget, string, EventListener, AddEventListenerOptions?][] = [
      [canvas, 'wheel', onWheel as EventListener, { passive: false }], // React's onWheel is passive
      [canvas, 'pointerdown', onDown as EventListener],
      [canvas, 'pointermove', onMove as EventListener],
      [canvas, 'pointerup', onUp as EventListener],
      [canvas, 'pointercancel', onUp as EventListener],
      [canvas, 'pointerleave', onLeave],
      [canvas, 'keydown', onCanvasKey as EventListener],
      [canvas, 'contextmenu', (e) => e.preventDefault()], // right button erases/shrinks, clears drafts or opens the add menu
      [window, 'keydown', onSpace as EventListener],
      [window, 'keyup', onSpace as EventListener],
      [window, 'blur', onBlur],
    ]
    for (const [t, type, fn, o] of listeners) t.addEventListener(type, fn, o)
    return () => {
      for (const [t, type, fn] of listeners) t.removeEventListener(type, fn)
      endGesture(false)
      routeDraft.cancel()
      routeDraftRef.current = null
      riverDraft.cancel()
      riverDraftRef.current = null
    }
  }, [canvasRef, rendererRef, brushOverlay, routeOverlay, riverOverlay, syncMeasure, zoomBy, step])

  /** For the on-map zoom buttons: the same steps as the keys, then a repaint. */
  return {
    zoom: (c: ViewCommand) => {
      step(c)
      rendererRef.current?.draw(view.current)
    },
  }
}
