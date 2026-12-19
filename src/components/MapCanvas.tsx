import { useEffect, useRef, useState } from 'react'
import { addLabel, addMarker } from '../core/items'
import type { LiveHighlight } from '../core/liveProtocol'
import type { Layers } from '../render/draw'
import { createLiveOverlay, type LiveOverlay } from '../render/liveOverlay'
import { createRenderer, type Renderer } from '../render/renderer'
import { framePad } from '../render/view'
import { IconPicker } from './IconPicker'
import { useMapInteraction, type AddMenuAt, type MapInteractionOptions } from './useMapInteraction'

export type LivePulse = { highlights: LiveHighlight[]; n: number }

type Props = Omit<MapInteractionOptions, 'pad' | 'onAddMenu'> & { layers: Layers; livePulse?: LivePulse | null }

/** Owns the imperative canvas renderer; React only tells it what to show. */
export function MapCanvas({ layers, livePulse, ...interaction }: Props) {
  const { world, selection } = interaction
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const rendererRef = useRef<Renderer | null>(null)
  const liveOverlayRef = useRef<LiveOverlay | null>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const [addMenu, setAddMenu] = useState<AddMenuAt | null>(null)

  // Declared first so it runs before useMapInteraction's effects, which need the renderer.
  useEffect(() => {
    const r = createRenderer(canvasRef.current!, layers)
    r.setSubmaps(interaction.submapInsets ?? [], interaction.tool === 'navigate' || interaction.tool === 'select')
    const liveOverlay = createLiveOverlay(() => r.draw())
    const removeLive = r.addOverlay(liveOverlay.overlay)
    rendererRef.current = r
    liveOverlayRef.current = liveOverlay
    return () => {
      removeLive()
      liveOverlay.destroy()
      liveOverlayRef.current = null
      r.destroy()
      rendererRef.current = null
    }
    // Created once; world/layers are pushed by the effects below.
  }, [])

  const { zoom } = useMapInteraction(canvasRef, rendererRef, { ...interaction, layers, pad: framePad(world, layers.frame), onAddMenu: setAddMenu })

  // The canvas closes the menu itself (useMapInteraction); a press anywhere else outside it closes it too.
  useEffect(() => {
    if (!addMenu) return
    menuRef.current?.querySelector('button')?.focus()
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node
      if (!menuRef.current?.contains(t) && t !== canvasRef.current) setAddMenu(null)
    }
    document.addEventListener('pointerdown', onDown)
    return () => document.removeEventListener('pointerdown', onDown)
  }, [addMenu])

  const closeMenu = () => {
    setAddMenu(null)
    canvasRef.current?.focus({ preventScroll: true })
  }
  const place = (what: 'marker' | 'label', kind = interaction.brush.marker, icon?: number) => {
    if (!addMenu) return
    const [w, sel] = what === 'marker' ? addMarker(world, kind, addMenu.x, addMenu.y, icon) : addLabel(world, addMenu.x, addMenu.y)
    interaction.onCommit(w, what === 'marker' ? 'Marcador criado.' : 'Rótulo criado.')
    interaction.onSelect(sel)
    closeMenu()
  }

  useEffect(() => {
    if (livePulse?.highlights.length) liveOverlayRef.current?.pulse(livePulse.highlights)
  }, [livePulse])

  useEffect(() => {
    rendererRef.current?.setWorld(world)
  }, [world])

  useEffect(() => {
    rendererRef.current?.setLayers(layers)
  }, [layers])

  useEffect(() => {
    rendererRef.current?.setSelection(selection)
  }, [selection])

  return (
    <main className="map-area">
      <canvas
        ref={canvasRef}
        className="map-canvas"
        tabIndex={0}
        role="img"
        aria-label={`Mapa do mundo “${world.seed}”. Setas movem, + e − dão zoom, 0 volta ao mapa inteiro.`}
      />
      {addMenu && (
        <div
          ref={menuRef}
          className="add-menu"
          role="dialog"
          aria-label="Adicionar neste ponto"
          // Keep it inside the map area; its size is fixed in CSS.
          style={{
            left: Math.max(0, Math.min(addMenu.px, (canvasRef.current?.clientWidth ?? 0) - 260)),
            top: Math.max(0, Math.min(addMenu.py, (canvasRef.current?.clientHeight ?? 0) - 340)),
          }}
          onKeyDown={(e) => e.key === 'Escape' && closeMenu()}
          onContextMenu={(e) => e.preventDefault()}
        >
          <button type="button" onClick={() => place('label')}>
            Adicionar rótulo
          </button>
          <IconPicker label="Adicionar marcador" kind={interaction.brush.marker} icon={interaction.brush.icon} icons={world.icons} onChange={(k, i) => place('marker', k, i)} />
        </div>
      )}
      <div className="zoom-controls" role="group" aria-label="Zoom do mapa">
        <button type="button" onClick={() => zoom('in')} aria-label="Aumentar zoom" title="Aumentar zoom (+)">
          +
        </button>
        <button type="button" onClick={() => zoom('out')} aria-label="Diminuir zoom" title="Diminuir zoom (−)">
          −
        </button>
        <button type="button" onClick={() => zoom('home')} title="Ver mapa inteiro (0)">
          Ver mapa inteiro
        </button>
      </div>
    </main>
  )
}
