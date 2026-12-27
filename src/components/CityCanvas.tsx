// Interactive pan/zoom/select/drag canvas for City Mode.
import { useEffect, useMemo, useRef, useState } from 'react'
import { CITY_HEIGHT, CITY_WIDTH, type CityRecord } from '../core/city'
import {
  buildIconicPrecinctPolygon,
  distToPolygonEdge,
  getCityLayout,
  hitTestCity,
  relocateOverlappingAutoPois,
  type CitySel,
  type PlacedIconic,
} from '../core/cityGen'
import { clamp } from '../core/math'
import type { Theme } from '../core/settings'
import { cityFramePad, drawCitySheet, type CityLayers } from '../render/cityDraw'
import { fontsReady } from '../render/fonts'
import { isTyping } from './dom'

export type CityTool = 'select' | 'add_poi'

export interface CityFocus {
  x: number
  y: number
  n: number
}

interface Props {
  city: CityRecord
  theme: Theme
  zoomButtons: boolean
  /** Multiplies the wheel zoom. */
  wheelSpeed: number
  layers: CityLayers
  tool: CityTool
  selection: CitySel | null
  focus: CityFocus | null
  onSelect(sel: CitySel | null): void
  onMoveIconic(id: number, x: number, y: number): void
  onRotateIconic(id: number, rotationDeg: number): void
  onMovePoi(id: number, x: number, y: number): void
  onPlacePoi(x: number, y: number): void
  onDeleteSelected(): void
}

interface Cam {
  x: number
  y: number
  zoom: number
}

const ZOOM_MIN = 0.55
const ZOOM_MAX = 8

export function normalizeDeg(deg: number): number {
  let d = ((deg + 180) % 360 + 360) % 360 - 180
  if (d === -180) d = 180
  return Math.round(d)
}

/** Computes the new normalized rotation (in degrees, -180..180) when dragging around an iconic's center. */
export function computeRotatedDeg(
  startAngleRad: number,
  startPointerAngle: number,
  curPointerAngle: number,
  snap15: boolean,
): number {
  const rawDeg = ((startAngleRad + (curPointerAngle - startPointerAngle)) * 180) / Math.PI
  const snapped = snap15 ? Math.round(rawDeg / 15) * 15 : rawDeg
  return normalizeDeg(snapped)
}

/** True when pointer (cx, cy) is on the outer dashed selection outline / rotation handles of a selected iconic building. */
export function hitIconicRotateZone(ic: PlacedIconic, cx: number, cy: number, zoom: number): boolean {
  const handleDist = ic.frontExtent * 1.08
  const handleSlop = 12 / Math.max(0.5, zoom)
  for (const dir of [1, -1]) {
    const hx = ic.x + Math.cos(ic.angle) * handleDist * dir
    const hy = ic.y + Math.sin(ic.angle) * handleDist * dir
    if (Math.hypot(cx - hx, cy - hy) <= handleSlop) return true
  }
  const selOutline = buildIconicPrecinctPolygon(ic.iconic.kind, ic.x, ic.y, ic.angle, ic.radius, 1.08).poly
  const band = Math.max(10, 12 / Math.max(0.5, zoom))
  return distToPolygonEdge(cx, cy, selOutline) <= band
}

export function CityCanvas({
  city,
  theme,
  zoomButtons,
  wheelSpeed,
  layers,
  tool,
  selection,
  focus,
  onSelect,
  onMoveIconic,
  onRotateIconic,
  onMovePoi,
  onPlacePoi,
  onDeleteSelected,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const layout = useMemo(() => getCityLayout(city), [city])
  const [textReady, setTextReady] = useState(false)
  const [size, setSize] = useState({ w: 800, h: 600 })
  const [cam, setCam] = useState<Cam>({ x: CITY_WIDTH / 2, y: CITY_HEIGHT / 2, zoom: 1 })
  const [dragPreview, setDragPreview] = useState<
    | { type: 'iconic-move'; id: number; x: number; y: number }
    | { type: 'iconic-rotate'; id: number; rotation: number }
    | { type: 'poi'; id: number; x: number; y: number }
    | null
  >(null)
  const [hoverCursor, setHoverCursor] = useState<'default' | 'move' | 'grab' | 'grabbing'>('default')
  const [spaceDown, setSpaceDown] = useState(false)

  const dragRef = useRef<
    | { mode: 'pan'; startClientX: number; startClientY: number; startCamX: number; startCamY: number }
    | { mode: 'move'; kind: 'iconic' | 'poi'; id: number; offsetX: number; offsetY: number; moved: boolean }
    | { mode: 'rotate'; id: number; cx: number; cy: number; startPointerAngle: number; startAngleRad: number; moved: boolean }
    | null
  >(null)

  useEffect(() => {
    let alive = true
    fontsReady().then(() => {
      if (alive) setTextReady(true)
    })
    return () => {
      alive = false
    }
  }, [])

  // Track canvas container size via ResizeObserver.
  useEffect(() => {
    const el = canvasRef.current
    if (!el) return
    const update = () => {
      const r = el.getBoundingClientRect()
      if (r.width > 0 && r.height > 0) setSize({ w: r.width, h: r.height })
    }
    update()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Center camera when focus prop increments.
  useEffect(() => {
    if (!focus) return
    setCam((c) => ({ ...c, x: focus.x, y: focus.y, zoom: Math.max(c.zoom, 1.8) }))
  }, [focus])

  // Space-to-pan keyboard listener (also resets on window blur so pan mode can never get stuck).
  useEffect(() => {
    const onDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !isTyping(e.target)) setSpaceDown(true)
    }
    const onUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpaceDown(false)
    }
    const onBlur = () => setSpaceDown(false)
    window.addEventListener('keydown', onDown)
    window.addEventListener('keyup', onUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onDown)
      window.removeEventListener('keyup', onUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [])

  const pad = cityFramePad(layout.width, layout.height, layers.frame)
  const fitScale = Math.min(size.w / (layout.width + 2 * pad), size.h / (layout.height + 2 * pad)) * 0.96
  const scale = Math.max(1e-4, fitScale * cam.zoom)

  const clientToCity = (clientX: number, clientY: number): [number, number] => {
    const el = canvasRef.current
    if (!el) return [CITY_WIDTH / 2, CITY_HEIGHT / 2]
    const rect = el.getBoundingClientRect()
    const sx = clientX - rect.left
    const sy = clientY - rect.top
    const cx = cam.x + (sx - rect.width / 2) / scale
    const cy = cam.y + (sy - rect.height / 2) / scale
    return [cx, cy]
  }

  // Apply live drag/rotate preview over city/layout without mutating undo history until pointer up.
  const previewCity = useMemo(() => {
    if (!dragPreview) return city
    if (dragPreview.type === 'poi') {
      return {
        ...city,
        pois: city.pois.map((p) => (p.id === dragPreview.id ? { ...p, x: dragPreview.x, y: dragPreview.y } : p)),
      }
    }
    if (dragPreview.type === 'iconic-rotate') {
      return {
        ...city,
        iconics: city.iconics.map((ic) => (ic.id === dragPreview.id ? { ...ic, rotation: dragPreview.rotation } : ic)),
      }
    }
    const moved: CityRecord = {
      ...city,
      iconics: city.iconics.map((ic) => (ic.id === dragPreview.id ? { ...ic, x: dragPreview.x, y: dragPreview.y } : ic)),
    }
    return relocateOverlappingAutoPois(moved)
  }, [city, dragPreview])

  const previewLayout = useMemo(() => {
    if (!dragPreview || dragPreview.type === 'poi') return layout
    // Recompute full adapted layout on both move AND rotate so streets & surrounding blocks rotate seamlessly around the plaza!
    return getCityLayout(previewCity)
  }, [previewCity, dragPreview, layout])

  // Draw on Canvas2D whenever state/camera changes.
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const pw = Math.max(1, Math.round(size.w * dpr))
    const ph = Math.max(1, Math.round(size.h * dpr))
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw
      canvas.height = ph
    }

    ctx.save()
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.fillStyle = '#c9b58a'
    ctx.fillRect(0, 0, size.w, size.h)

    ctx.translate(size.w / 2, size.h / 2)
    ctx.scale(scale, scale)
    ctx.translate(-cam.x, -cam.y)
    drawCitySheet(ctx, previewCity, previewLayout, {
      theme,
      layers,
      selection,
      textReady,
      pad,
    })
    ctx.restore()
  }, [size, cam, scale, previewCity, previewLayout, theme, layers, selection, textReady, pad])

  const zoomAt = (factor: number, clientX?: number, clientY?: number) => {
    setCam((prev) => {
      const nextZoom = clamp(prev.zoom * factor, ZOOM_MIN, ZOOM_MAX)
      if (nextZoom === prev.zoom) return prev
      if (clientX === undefined || clientY === undefined || !canvasRef.current) {
        return { ...prev, zoom: nextZoom }
      }
      const rect = canvasRef.current.getBoundingClientRect()
      const sx = clientX - rect.left - rect.width / 2
      const sy = clientY - rect.top - rect.height / 2
      const s0 = Math.max(1e-4, fitScale * prev.zoom)
      const s1 = Math.max(1e-4, fitScale * nextZoom)
      const wx = prev.x + sx / s0
      const wy = prev.y + sy / s0
      return {
        x: wx - sx / s1,
        y: wy - sy / s1,
        zoom: nextZoom,
      }
    })
  }

  const zoomAtRef = useRef(zoomAt)
  zoomAtRef.current = zoomAt

  // Non-passive wheel listener so e.preventDefault() reliably blocks page scroll without browser warnings.
  useEffect(() => {
    const el = canvasRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const factor = Math.pow(1.0016, -e.deltaY * wheelSpeed)
      zoomAtRef.current(factor, e.clientX, e.clientY)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [wheelSpeed])

  const cancelGesture = (target?: HTMLCanvasElement, pointerId?: number) => {
    dragRef.current = null
    setDragPreview(null)
    setHoverCursor('default')
    if (target && pointerId !== undefined && target.hasPointerCapture(pointerId)) {
      target.releasePointerCapture(pointerId)
    }
  }

  return (
    <main className="map-area">
      <canvas
        ref={canvasRef}
        className="map-canvas"
        tabIndex={0}
        aria-label={`Mapa da cidade ${city.name}`}
        style={{ cursor: spaceDown ? 'grab' : tool === 'add_poi' ? 'crosshair' : hoverCursor }}
      onPointerDown={(e) => {
        e.currentTarget.focus()
        if (e.button === 1 || spaceDown) {
          dragRef.current = {
            mode: 'pan',
            startClientX: e.clientX,
            startClientY: e.clientY,
            startCamX: cam.x,
            startCamY: cam.y,
          }
          e.currentTarget.setPointerCapture(e.pointerId)
          return
        }
        if (e.button !== 0) return

        const [cx, cy] = clientToCity(e.clientX, e.clientY)
        if (tool === 'add_poi') {
          if (cx >= 10 && cx <= CITY_WIDTH - 10 && cy >= 10 && cy <= CITY_HEIGHT - 10) {
            onPlacePoi(cx, cy)
          }
          return
        }

        // 1. Check if grabbing the outer rotation ring / handles of the currently selected Iconic Building!
        if (selection?.type === 'iconic') {
          const selIc = layout.iconics.find((ic) => ic.iconic.id === selection.id)
          if (selIc && hitIconicRotateZone(selIc, cx, cy, cam.zoom)) {
            dragRef.current = {
              mode: 'rotate',
              id: selIc.iconic.id,
              cx: selIc.x,
              cy: selIc.y,
              startPointerAngle: Math.atan2(cy - selIc.y, cx - selIc.x),
              startAngleRad: selIc.angle,
              moved: false,
            }
            setHoverCursor('grabbing')
            e.currentTarget.setPointerCapture(e.pointerId)
            return
          }
        }

        const hit = hitTestCity(city, layout, cx, cy, 8 / Math.max(0.5, cam.zoom))
        if (hit && (hit.type === 'poi' || hit.type === 'iconic')) {
          onSelect(hit)
          const itemPos =
            hit.type === 'poi'
              ? city.pois.find((p) => p.id === hit.id)
              : layout.iconics.find((ic) => ic.iconic.id === hit.id)
          if (itemPos) {
            dragRef.current = {
              mode: 'move',
              kind: hit.type,
              id: hit.id,
              offsetX: itemPos.x - cx,
              offsetY: itemPos.y - cy,
              moved: false,
            }
            e.currentTarget.setPointerCapture(e.pointerId)
            return
          }
        }

        if (hit?.type === 'ward') {
          onSelect(hit)
        } else {
          onSelect(null)
        }

        dragRef.current = {
          mode: 'pan',
          startClientX: e.clientX,
          startClientY: e.clientY,
          startCamX: cam.x,
          startCamY: cam.y,
        }
        e.currentTarget.setPointerCapture(e.pointerId)
      }}
      onPointerMove={(e) => {
        const d = dragRef.current
        if (!d) {
          if (tool === 'select' && !spaceDown) {
            const [cx, cy] = clientToCity(e.clientX, e.clientY)
            if (selection?.type === 'iconic') {
              const selIc = layout.iconics.find((ic) => ic.iconic.id === selection.id)
              if (selIc && hitIconicRotateZone(selIc, cx, cy, cam.zoom)) {
                setHoverCursor('grab')
                return
              }
            }
            const hit = hitTestCity(city, layout, cx, cy, 8 / Math.max(0.5, cam.zoom))
            setHoverCursor(hit && (hit.type === 'iconic' || hit.type === 'poi') ? 'move' : 'default')
          }
          return
        }
        if (d.mode === 'pan') {
          const dx = (e.clientX - d.startClientX) / scale
          const dy = (e.clientY - d.startClientY) / scale
          setCam((c) => ({ ...c, x: d.startCamX - dx, y: d.startCamY - dy }))
          return
        }
        const [cx, cy] = clientToCity(e.clientX, e.clientY)
        if (d.mode === 'rotate') {
          const curPointerAngle = Math.atan2(cy - d.cy, cx - d.cx)
          d.moved = true
          setDragPreview({
            type: 'iconic-rotate',
            id: d.id,
            rotation: computeRotatedDeg(d.startAngleRad, d.startPointerAngle, curPointerAngle, e.shiftKey),
          })
          return
        }
        const nx = clamp(cx + d.offsetX, 30, CITY_WIDTH - 30)
        const ny = clamp(cy + d.offsetY, 30, CITY_HEIGHT - 30)
        d.moved = true
        setDragPreview(d.kind === 'iconic' ? { type: 'iconic-move', id: d.id, x: nx, y: ny } : { type: 'poi', id: d.id, x: nx, y: ny })
      }}
      onPointerUp={(e) => {
        const d = dragRef.current
        dragRef.current = null
        setHoverCursor('default')
        if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
        if (d?.mode === 'rotate' && d.moved && dragPreview?.type === 'iconic-rotate') {
          const { id, rotation } = dragPreview
          setDragPreview(null)
          onRotateIconic(id, rotation)
        } else if (d?.mode === 'move' && d.moved && dragPreview) {
          const snap = dragPreview
          setDragPreview(null)
          if (snap.type === 'iconic-move') onMoveIconic(snap.id, snap.x, snap.y)
          else if (snap.type === 'poi') onMovePoi(snap.id, snap.x, snap.y)
        } else {
          setDragPreview(null)
        }
      }}
      onPointerCancel={(e) => cancelGesture(e.currentTarget, e.pointerId)}
      onKeyDown={(e) => {
        if (e.key === '+' || e.key === '=') {
          e.preventDefault()
          zoomAt(1.22)
        } else if (e.key === '-' || e.key === '_') {
          e.preventDefault()
          zoomAt(1 / 1.22)
        } else if (e.key === '0') {
          e.preventDefault()
          setCam({ x: CITY_WIDTH / 2, y: CITY_HEIGHT / 2, zoom: 1 })
        } else if (e.key === 'Escape') {
          e.preventDefault()
          onSelect(null)
        } else if (e.key === 'Delete' || e.key === 'Backspace') {
          if (selection && selection.type !== 'ward') {
            e.preventDefault()
            onDeleteSelected()
          }
        } else if (e.key.startsWith('Arrow')) {
          e.preventDefault()
          const step = 60 / cam.zoom
          const delta: Record<string, [number, number]> = {
            ArrowLeft: [-step, 0],
            ArrowRight: [step, 0],
            ArrowUp: [0, -step],
            ArrowDown: [0, step],
          }
          const [dx, dy] = delta[e.key] ?? [0, 0]
          setCam((c) => ({ ...c, x: c.x + dx, y: c.y + dy }))
        }
      }}
      />
      {zoomButtons && (
        <div className="zoom-controls" role="group" aria-label="Zoom do mapa da cidade">
          <button type="button" onClick={() => zoomAt(1.22)} aria-label="Aumentar zoom" title="Aumentar zoom (+)">
            +
          </button>
          <button type="button" onClick={() => zoomAt(1 / 1.22)} aria-label="Diminuir zoom" title="Diminuir zoom (−)">
            −
          </button>
          <button
            type="button"
            onClick={() => setCam({ x: CITY_WIDTH / 2, y: CITY_HEIGHT / 2, zoom: 1 })}
            title="Ver mapa inteiro (0)"
          >
            Ver mapa inteiro
          </button>
        </div>
      )}
    </main>
  )
}
