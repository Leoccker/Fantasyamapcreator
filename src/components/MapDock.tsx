import { useEffect, useRef, useState, type ReactNode } from 'react'
import { browserStorage } from './useAutosave'

type Pos = { x: number; y: number }
const KEY = 'fmc.dock'

function readPos(): Pos | null {
  try {
    const p = JSON.parse(browserStorage()?.getItem(KEY) ?? 'null')
    return Number.isFinite(p?.x) && Number.isFinite(p?.y) ? { x: p.x, y: p.y } : null
  } catch {
    return null
  }
}

function savePos(p: Pos) {
  try {
    browserStorage()?.setItem(KEY, JSON.stringify(p))
  } catch {
    // only a preference: forgetting it is harmless
  }
}

/** Keeps the dock fully on screen. */
function fit(p: Pos, el: HTMLElement): Pos {
  const { width, height } = el.getBoundingClientRect()
  return { x: Math.round(Math.max(0, Math.min(p.x, innerWidth - width))), y: Math.round(Math.max(0, Math.min(p.y, innerHeight - height))) }
}

/** Floating view controls (layers, map settings, legend, preferences, style); drag the grip to move them. Starts at the bottom-right corner. */
export function MapDock({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const drag = useRef<Pos | null>(null)
  const [pos, setPos] = useState(readPos)

  useEffect(() => {
    const refit = () => setPos((p) => p && ref.current && fit(p, ref.current))
    refit()
    addEventListener('resize', refit)
    return () => removeEventListener('resize', refit)
  }, [])

  const moveTo = (p: Pos) => {
    const next = fit(p, ref.current!)
    setPos(next)
    return next
  }
  // Panels open towards the larger free side, so they stay on screen wherever the dock sits.
  const below = pos !== null && pos.y < innerHeight / 2
  const left = pos !== null && pos.x + (ref.current?.offsetWidth ?? 0) / 2 < innerWidth / 2

  return (
    <div
      ref={ref}
      className={`dock${below ? ' below' : ''}${left ? ' left' : ''}`}
      role="group"
      aria-label="Visualização do mapa"
      style={pos ? { left: pos.x, top: pos.y, right: 'auto', bottom: 'auto' } : undefined}
    >
      <button
        type="button"
        className="dock-grip"
        aria-label="Mover menu (setas)"
        title="Arraste para mover"
        onPointerDown={(e) => {
          const r = ref.current!.getBoundingClientRect()
          drag.current = { x: e.clientX - r.left, y: e.clientY - r.top }
          e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onPointerMove={(e) => {
          if (drag.current) moveTo({ x: e.clientX - drag.current.x, y: e.clientY - drag.current.y })
        }}
        onPointerUp={() => {
          if (!drag.current) return
          drag.current = null
          const r = ref.current!.getBoundingClientRect()
          savePos({ x: Math.round(r.left), y: Math.round(r.top) })
        }}
        onKeyDown={(e) => {
          const step = { ArrowLeft: [-20, 0], ArrowRight: [20, 0], ArrowUp: [0, -20], ArrowDown: [0, 20] }[e.key]
          if (!step) return
          e.preventDefault()
          const r = ref.current!.getBoundingClientRect()
          savePos(moveTo({ x: r.left + step[0], y: r.top + step[1] }))
        }}
      >
        ⠿
      </button>
      {children}
    </div>
  )
}

/** One dock button with its panel; name="dock" keeps a single panel open at a time. */
export function DockPanel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details
      className="pop"
      name="dock"
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !e.currentTarget.open || document.querySelector('.select-list:popover-open')) return
        e.currentTarget.open = false
        e.currentTarget.querySelector('summary')!.focus()
      }}
    >
      <summary>{title}</summary>
      <div className="pop-body">{children}</div>
    </details>
  )
}
