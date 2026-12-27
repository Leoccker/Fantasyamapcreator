import type { Preferences, ZoomSpeed } from './preferences'
import { Select } from './Select'

const TOGGLES = {
  showSubmaps: 'Mostrar submapas no mapa',
  submapZoom: 'Entrar e sair de submapas com o zoom',
  zoomButtons: 'Mostrar botões de zoom',
} as const

const ZOOM_SPEED_NAMES: Record<ZoomSpeed, string> = { slow: 'Lenta', normal: 'Normal', fast: 'Rápida' }

interface Props {
  preferences: Preferences
  onChange(p: Preferences): void
}

/** Editor preferences, kept in this browser (map settings are in MapSettingsPanel). */
export function PreferencesPanel({ preferences, onChange }: Props) {
  return (
    <div className="preferences">
      <div className="layers">
        {(Object.keys(TOGGLES) as (keyof typeof TOGGLES)[]).map((k) => (
          <label key={k} className="check">
            <input type="checkbox" checked={preferences[k]} onChange={(e) => onChange({ ...preferences, [k]: e.target.checked })} />
            {TOGGLES[k]}
          </label>
        ))}
      </div>
      <label>
        Velocidade do zoom na roda do mouse
        <Select value={preferences.zoomSpeed} onChange={(e) => onChange({ ...preferences, zoomSpeed: e.target.value as ZoomSpeed })}>
          {(Object.keys(ZOOM_SPEED_NAMES) as ZoomSpeed[]).map((k) => (
            <option key={k} value={k}>
              {ZOOM_SPEED_NAMES[k]}
            </option>
          ))}
        </Select>
      </label>
      <p className="hint">Estas opções ficam salvas neste navegador.</p>
    </div>
  )
}
