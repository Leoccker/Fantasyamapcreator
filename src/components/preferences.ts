import type { KV } from '../core/autosave'

const KEY = 'fmc.preferences'

export const ZOOM_SPEEDS = { slow: 0.5, normal: 1, fast: 2 } as const
export type ZoomSpeed = keyof typeof ZOOM_SPEEDS

/** How the editor behaves in this browser; never part of the map (that is MapSettings). */
export interface Preferences {
  /** Zooming in on a submap opens it, and zooming out of it returns to the parent. */
  submapZoom: boolean
  /** Child submaps are drawn on their parent (frame and name, plus a preview while submapZoom is on). */
  showSubmaps: boolean
  zoomButtons: boolean
  zoomSpeed: ZoomSpeed
  /** The left side panel is shown (world and city). */
  sidebar: boolean
}

export const DEFAULT_PREFERENCES: Preferences = { submapZoom: true, showSubmaps: true, zoomButtons: true, zoomSpeed: 'normal', sidebar: true }

/** The saved preferences; anything missing or invalid falls back to its default. */
export function loadPreferences(s: KV | null): Preferences {
  const d = DEFAULT_PREFERENCES
  try {
    const p = JSON.parse(s?.getItem(KEY) ?? 'null')
    const bool = (k: 'submapZoom' | 'showSubmaps' | 'zoomButtons' | 'sidebar') => (typeof p?.[k] === 'boolean' ? p[k] : d[k])
    return {
      submapZoom: bool('submapZoom'),
      showSubmaps: bool('showSubmaps'),
      zoomButtons: bool('zoomButtons'),
      zoomSpeed: Object.hasOwn(ZOOM_SPEEDS, p?.zoomSpeed) ? p.zoomSpeed : d.zoomSpeed,
      sidebar: bool('sidebar'),
    }
  } catch {
    return d
  }
}

export function savePreferences(s: KV | null, p: Preferences) {
  try {
    s?.setItem(KEY, JSON.stringify(p))
  } catch {
    // only a preference: forgetting it is harmless
  }
}
