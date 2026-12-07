import { Fragment, useId } from 'react'
import { THEME_NAMES, type Theme } from '../core/settings'
import { LAYERS, type LayerId, type Layers } from '../render/draw'
import { PALETTES } from '../render/palette'

interface Props {
  layers: Layers
  theme: Theme
  onChange(layers: Layers): void
}

export function LayerToggles({ layers, theme, onChange }: Props) {
  const tintHintId = useId()
  const kingdomsAlways = PALETTES[theme].kingdomsAlways
  const tintHint = `No tema ${THEME_NAMES[theme]}, as cores dos reinos ficam sempre ativas.`

  return (
    <div className="layers">
      {(Object.keys(LAYERS) as LayerId[]).map((id) => {
        const forced = id === 'tint' && kingdomsAlways
        return (
          <Fragment key={id}>
            <label className="check">
              <input
                type="checkbox"
                checked={forced || layers[id]}
                disabled={forced}
                aria-describedby={forced ? tintHintId : undefined}
                onChange={(e) => onChange({ ...layers, [id]: e.target.checked })}
              />
              {LAYERS[id]}
            </label>
            {forced && (
              <p className="hint" id={tintHintId}>
                {tintHint}
              </p>
            )}
          </Fragment>
        )
      })}
    </div>
  )
}
