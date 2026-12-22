// React hook synchronizing editor selection and layer visibility with the MCP live-preview bridge.
import { useCallback, useEffect, useRef, type Dispatch, type RefObject, type SetStateAction } from 'react'
import { itemExists, sameSel, type Sel } from '../core/items'
import type { LiveViewEvent, LiveViewState } from '../core/liveProtocol'
import type { World } from '../core/world'
import { LAYER_IDS, type LayerId, type Layers } from '../render/draw'

const VIEW_DEBOUNCE_MS = 150

function viewSignature(mapId: string, selection: Sel | null, layers: Layers): string {
  const selPart = selection ? `${selection.type}:${selection.id}` : 'null'
  const layersPart = LAYER_IDS.map((k) => (layers[k] ? '1' : '0')).join('')
  return `${mapId}|${selPart}|${layersPart}`
}

function extractValidLayerPatch(raw: Record<string, boolean> | undefined): Partial<Layers> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const patch: Partial<Layers> = {}
  let hasAny = false
  for (const key of LAYER_IDS) {
    if (Object.hasOwn(raw, key) && typeof raw[key] === 'boolean') {
      patch[key] = raw[key]
      hasAny = true
    }
  }
  return hasAny ? patch : null
}

export interface UseLiveViewOptions {
  worldRef: RefObject<World>
  /** Mapa mostrado na aba. */
  mapId: string
  selection: Sel | null
  layers: Layers
  connected: boolean
  pushView(view: LiveViewState): void
  setSelection(sel: Sel | null): void
  setLayers: Dispatch<SetStateAction<Layers>>
}

/**
 * Synchronizes local selection & layers to the MCP bridge (debounced 150 ms, re-sent on connect)
 * and returns a handler for incoming `event: view` SSE updates without echoing them back.
 */
export function useLiveView({
  worldRef,
  mapId,
  selection,
  layers,
  connected,
  pushView,
  setSelection,
  setLayers,
}: UseLiveViewOptions): (event: LiveViewEvent) => void {
  const selectionRef = useRef<Sel | null>(selection)
  selectionRef.current = selection
  const mapIdRef = useRef(mapId)
  mapIdRef.current = mapId
  const layersRef = useRef<Layers>(layers)
  layersRef.current = layers
  const suppressNextPushRef = useRef(false)
  const wasConnectedRef = useRef(false)

  const sig = viewSignature(mapId, selection, layers)

  useEffect(() => {
    if (!connected) {
      wasConnectedRef.current = false
      return
    }
    const justConnected = !wasConnectedRef.current
    wasConnectedRef.current = true

    if (!justConnected && suppressNextPushRef.current) {
      suppressNextPushRef.current = false
      return
    }
    suppressNextPushRef.current = false

    if (justConnected) {
      pushView({ mapId: mapIdRef.current, selection: selectionRef.current, layers: layersRef.current })
      return
    }

    const timer = setTimeout(() => {
      pushView({ mapId: mapIdRef.current, selection: selectionRef.current, layers: layersRef.current })
    }, VIEW_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [connected, sig, pushView])

  return useCallback(
    (ev: LiveViewEvent) => {
      let changed = false

      // A seleção é de um mapa: a de outro não vale para o mostrado.
      const selection = ev.mapId && ev.mapId !== mapIdRef.current ? undefined : ev.selection
      if (selection === null) {
        if (selectionRef.current !== null) {
          changed = true
          setSelection(null)
        }
      } else if (selection !== undefined && itemExists(worldRef.current, selection)) {
        if (!sameSel(selectionRef.current, selection)) {
          changed = true
          setSelection(selection)
        }
      }

      const layerPatch = extractValidLayerPatch(ev.layers)
      if (layerPatch) {
        const cur = layersRef.current
        const anyLayerDiff = (Object.keys(layerPatch) as LayerId[]).some((k) => cur[k] !== layerPatch[k])
        if (anyLayerDiff) {
          changed = true
          setLayers((prev) => ({ ...prev, ...layerPatch }))
        }
      }

      if (changed) {
        suppressNextPushRef.current = true
      }
    },
    [worldRef, setSelection, setLayers],
  )
}
