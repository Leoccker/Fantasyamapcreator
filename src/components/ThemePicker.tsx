import { Select } from './Select'
import { THEME_NAMES, THEMES, type Theme } from '../core/settings'

/** Map style selector (in the MapDock). */
export function ThemePicker({ theme, onChange }: { theme: Theme; onChange(theme: Theme): void }) {
  return (
    <label className="theme-picker">
      Estilo
      <Select value={theme} onChange={(e) => onChange(e.target.value as Theme)}>
        {THEMES.map((t) => (
          <option key={t} value={t}>
            {THEME_NAMES[t]}
          </option>
        ))}
      </Select>
    </label>
  )
}
