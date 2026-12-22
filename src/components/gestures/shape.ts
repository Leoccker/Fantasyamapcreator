// Gesto da forma livre do Submapa: laço (arrastar, soltar fecha) e vértices clicados (duplo clique, Enter ou o 1º vértice fecham).
import type { SubmapDraft } from '../../render/submapOverlay'
import type { Gesture, GestureEnv } from './types'

const DRAG_PX = 4
const STEP_PX = 3 // um ponto do laço a cada tantos pixels
const CLOSE_PX = 8
const DBLCLICK_MS = 350

export interface ShapeDraft {
  start(x: number, y: number): Gesture
  hover(x: number, y: number): void
  leave(): void
  popPoint(): boolean
  finish(): boolean
  cancel(): void
  hasPoints(): boolean
}

export function createShapeDraft(
  env: GestureEnv,
  onSync: (draft: SubmapDraft | null) => void,
  onClose: (polygon: number[] | null) => void,
): ShapeDraft {
  let points: number[] = []
  let anchors: { x: number; y: number }[] = []
  let cursor: [number, number] | null = null
  let lastClick = 0
  let closedBy: { x: number; y: number; t: number } | null = null // clique que fechou a última forma
  let pressed = false // Backspace no meio de um gesto descasaria `points` de `anchors`
  let generation = 0 // um arrasto em andamento morre quando o rascunho é fechado ou cancelado

  const emit = () => onSync(points.length ? { points: [...points], anchors: [...anchors], cursor } : null)
  const clear = () => {
    generation++
    pressed = false
    points = []
    anchors = []
    cursor = null
    lastClick = 0
    emit()
  }
  const near = (x: number, y: number, ax: number, ay: number) => Math.hypot(x - ax, y - ay) <= CLOSE_PX * env.worldPerPx()

  const finish = (): boolean => {
    if (points.length < 6) return false
    const polygon = points
    clear()
    onClose(polygon)
    return true
  }

  return {
    start(x, y) {
      // O segundo clique de um duplo clique que já fechou a forma não começa outra.
      if (!points.length && closedBy && performance.now() - closedBy.t < DBLCLICK_MS && near(x, y, closedBy.x, closedBy.y)) {
        return { move() {}, end() {} }
      }
      pressed = true
      const gen = generation
      const before = points.length
      let dragged = false
      let [lx, ly] = [x, y]
      if (!before) onClose(null) // um desenho novo descarta a forma anterior
      return {
        move(mx, my) {
          if (gen !== generation) return
          const wpp = env.worldPerPx()
          if (!dragged) {
            if (Math.hypot(mx - x, my - y) <= DRAG_PX * wpp) return
            dragged = true
            points.push(x, y)
          }
          cursor = [mx, my]
          if (Math.hypot(mx - lx, my - ly) >= STEP_PX * wpp) {
            points.push(mx, my)
            ;[lx, ly] = [mx, my]
          }
          emit()
        },
        end(commit) {
          if (gen !== generation) return
          pressed = false
          if (!commit) {
            points.length = before
            cursor = null
            emit()
            return
          }
          if (dragged) {
            if (cursor && (cursor[0] !== lx || cursor[1] !== ly)) points.push(...cursor)
            if (!finish()) clear()
            return
          }
          const now = performance.now()
          const last = anchors.at(-1)
          const double = !!last && now - lastClick < DBLCLICK_MS && near(x, y, last.x, last.y)
          const first = anchors[0]
          lastClick = now
          if (double || (first && near(x, y, first.x, first.y))) {
            if (finish()) closedBy = { x, y, t: now }
            return
          }
          points.push(x, y)
          anchors.push({ x, y })
          cursor = null
          emit()
        },
      }
    },
    hover(x, y) {
      if (!points.length) return
      cursor = [x, y]
      emit()
    },
    leave() {
      if (!cursor) return
      cursor = null
      emit()
    },
    popPoint() {
      if (!points.length || pressed) return false
      points.length -= 2
      anchors.pop()
      emit()
      return true
    },
    finish,
    cancel: clear,
    hasPoints: () => points.length > 0,
  }
}
