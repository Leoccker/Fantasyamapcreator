// Controlador do rascunho interativo da ferramenta Rio (desenhar clique-clique descendo o relevo ou apagar rio existente).
import { addRiver, hitTest, removeItem, sameSel } from '../../core/items'
import { getMesh, isLand } from '../../core/mesh'
import {
  autoDrainRiverCells,
  cellsToFlatPoints,
  existingRiverCells,
  findRiverLeg,
  isRiverMouthCell,
  riverPolyline,
  snapRiverTarget,
  stitchRiverCells,
} from '../../core/rivers'
import type { River, World } from '../../core/world'
import type { RiverOverlayState } from '../../render/riverOverlay'
import type { GestureEnv } from './types'

const SNAP_PX = 14
const ERASE_HIT_PX = 6
const DBLCLICK_MS = 350
const DBLCLICK_PX = 8
const CLOSE_ANCHOR_PX = 8

export interface RiverDraft {
  click(x: number, y: number, screenX: number, screenY: number): void
  hover(x: number, y: number): void
  leave(): void
  popPoint(): boolean
  finish(): boolean
  cancel(): void
  hasPoints(): boolean
}

export function createRiverDraft(
  env: GestureEnv,
  onSync: (overlay: RiverOverlayState | null, anchorCount: number) => void,
): RiverDraft {
  let anchors: { x: number; y: number; cell: number }[] = []
  let legs: number[][] = []
  let stitchedCells: number[] = []
  let stitchedPoints: number[] = []
  let preview: number[] | null = null
  let unreachable: { x: number; y: number } | null = null
  let snap: { x: number; y: number; label: string } | null = null
  let eraseHoverId: number | null = null
  let eraseHoverPts: number[] | null = null
  let lastHoverKey = ''
  let lastClick: { time: number; sx: number; sy: number } | null = null
  let hoverFrame = 0
  let pendingHover: [number, number] | null = null

  const mode = () => env.brush().riverMode ?? 'draw'

  const cancelHoverFrame = () => {
    if (hoverFrame) {
      cancelAnimationFrame(hoverFrame)
      hoverFrame = 0
    }
    pendingHover = null
  }

  const findHoveredRiver = (w: World, x: number, y: number): River | null => {
    if (!env.layers().rivers || !w.rivers.length) return null
    const sel = hitTest(w, x, y, ERASE_HIT_PX * env.worldPerPx(), {
      markers: false,
      labels: false,
      roads: false,
      seaRoutes: false,
      rivers: true,
    })
    return sel?.type === 'river' ? (w.rivers.find((r) => r.id === sel.id) ?? null) : null
  }

  const emit = () => {
    const m = mode()
    if (m === 'erase') {
      if (!eraseHoverPts) onSync(null, 0)
      else onSync({ mode: 'erase', anchors: [], points: [], preview: null, unreachable: null, snap: null, eraseHover: eraseHoverPts }, 0)
      return
    }
    if (!anchors.length && !snap) onSync(null, 0)
    else {
      onSync(
        {
          mode: 'draw',
          anchors: anchors.map(({ x, y }) => ({ x, y })),
          points: stitchedPoints,
          preview,
          unreachable,
          snap,
          eraseHover: null,
        },
        anchors.length,
      )
    }
  }

  const clear = () => {
    cancelHoverFrame()
    anchors = []
    legs = []
    stitchedCells = []
    stitchedPoints = []
    preview = null
    unreachable = null
    snap = null
    eraseHoverId = null
    eraseHoverPts = null
    lastHoverKey = ''
    lastClick = null
    emit()
  }

  const rebuildStitched = (w: World) => {
    if (!anchors.length) {
      stitchedCells = []
      stitchedPoints = []
      return
    }
    stitchedCells = legs.length ? stitchRiverCells(legs) : [anchors[0].cell]
    stitchedPoints = stitchedCells.length >= 2 ? cellsToFlatPoints(w, stitchedCells) : []
  }

  const finish = (): boolean => {
    cancelHoverFrame()
    if (!anchors.length) {
      clear()
      return false
    }
    const w = env.world()
    const baseCells = stitchedCells.length ? stitchedCells : [anchors[0].cell]
    const cells = autoDrainRiverCells(w, baseCells)
    const waypoints = anchors.length >= 2 ? anchors.flatMap((a) => [a.x, a.y]) : undefined
    const added = addRiver(w, cells, { width: env.brush().riverWidth ?? 'medium', waypoints })
    clear()
    if (!added) return false
    const [next, sel] = added
    env.commit(next, 'Rio criado.')
    env.select(sel)
    return true
  }

  const click = (x: number, y: number, screenX: number, screenY: number) => {
    cancelHoverFrame()
    const w = env.world()
    if (x < 0 || y < 0 || x > w.width || y > w.height) return

    if (mode() === 'erase') {
      const hit = findHoveredRiver(w, x, y)
      if (!hit) return
      eraseHoverId = null
      eraseHoverPts = null
      const hitSel = { type: 'river' as const, id: hit.id }
      env.commit(removeItem(w, hitSel), 'Rio excluído.')
      if (sameSel(env.selection(), hitSel)) env.select(null)
      emit()
      return
    }

    const now = performance.now()
    if (lastClick && now - lastClick.time < DBLCLICK_MS && Math.hypot(screenX - lastClick.sx, screenY - lastClick.sy) < DBLCLICK_PX) {
      lastClick = null
      if (anchors.length >= 1) finish()
      return
    }
    lastClick = { time: now, sx: screenX, sy: screenY }

    const mesh = getMesh(w)
    const target = anchors.length ? snapRiverTarget(w, x, y, SNAP_PX * env.worldPerPx()) : null
    const cell = target ? target.cell : mesh.delaunay.find(x, y)
    const pt = target ? { x: target.x, y: target.y, cell } : { x, y, cell }
    snap = target ? { x: target.x, y: target.y, label: target.label } : null

    if (anchors.length >= 1) {
      const prev = anchors[anchors.length - 1]
      if (Math.hypot(pt.x - prev.x, pt.y - prev.y) < CLOSE_ANCHOR_PX * env.worldPerPx()) {
        finish()
        return
      }
    }

    if (!anchors.length) {
      if (!isLand(w, cell)) {
        snap = null
        unreachable = { x, y }
        emit()
        return
      }
      anchors = [pt]
      legs = []
      rebuildStitched(w)
      preview = null
      unreachable = null
      lastHoverKey = ''
      emit()
      return
    }

    const fromCell = anchors[anchors.length - 1].cell
    const leg = findRiverLeg(w, fromCell, cell, new Set(stitchedCells))
    if (!leg || leg.length < 2) {
      preview = null
      snap = null
      unreachable = { x: pt.x, y: pt.y }
      emit()
      return
    }

    anchors = [...anchors, pt]
    legs = [...legs, leg]
    rebuildStitched(w)
    preview = null
    unreachable = null
    lastHoverKey = ''

    const rCells = existingRiverCells(w)
    if (isRiverMouthCell(w, mesh, cell, rCells)) {
      finish()
      return
    }
    emit()
  }

  const runHover = (x: number, y: number) => {
    const w = env.world()
    if (x < 0 || y < 0 || x > w.width || y > w.height) {
      leave()
      return
    }

    if (mode() === 'erase') {
      const hit = findHoveredRiver(w, x, y)
      const nextId = hit?.id ?? null
      if (nextId !== eraseHoverId) {
        eraseHoverId = nextId
        eraseHoverPts = hit ? riverPolyline(w, hit) : null
        emit()
      }
      return
    }

    const mesh = getMesh(w)
    const target = anchors.length ? snapRiverTarget(w, x, y, SNAP_PX * env.worldPerPx()) : null
    const nextSnap = target ? { x: target.x, y: target.y, label: target.label } : null
    const cell = target ? target.cell : mesh.delaunay.find(x, y)

    if (!anchors.length) {
      if (snap?.x !== nextSnap?.x || snap?.y !== nextSnap?.y) {
        snap = nextSnap
        emit()
      }
      return
    }

    const from = anchors[anchors.length - 1]
    if (cell === from.cell) {
      snap = nextSnap
      preview = null
      unreachable = null
      lastHoverKey = ''
      emit()
      return
    }

    const hoverKey = `${cell}:${target?.kind ?? ''}`
    if (hoverKey === lastHoverKey) {
      if (unreachable) {
        unreachable = { x, y }
        snap = null
        emit()
      }
      return
    }
    lastHoverKey = hoverKey
    const leg = findRiverLeg(w, from.cell, cell, new Set(stitchedCells))
    if (leg && leg.length >= 2) {
      preview = cellsToFlatPoints(w, leg)
      snap = nextSnap
      unreachable = null
    } else {
      preview = null
      snap = null
      unreachable = { x, y }
    }
    emit()
  }

  const hover = (x: number, y: number) => {
    pendingHover = [x, y]
    if (hoverFrame) return
    hoverFrame = requestAnimationFrame(() => {
      hoverFrame = 0
      const p = pendingHover
      pendingHover = null
      if (p) runHover(p[0], p[1])
    })
  }

  const leave = () => {
    cancelHoverFrame()
    if (!preview && !unreachable && !snap && !eraseHoverPts) return
    preview = null
    unreachable = null
    snap = null
    eraseHoverId = null
    eraseHoverPts = null
    lastHoverKey = ''
    emit()
  }

  const popPoint = (): boolean => {
    cancelHoverFrame()
    if (!anchors.length) return false
    anchors = anchors.slice(0, -1)
    legs = legs.slice(0, Math.max(0, anchors.length - 1))
    rebuildStitched(env.world())
    preview = null
    unreachable = null
    lastHoverKey = ''
    emit()
    return true
  }

  return {
    click,
    hover,
    leave,
    popPoint,
    finish,
    cancel: clear,
    hasPoints: () => anchors.length > 0,
  }
}
