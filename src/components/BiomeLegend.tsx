import { BIOME_NAMES, LAND_BIOMES } from '../core/biomes'
import type { Theme } from '../core/settings'
import { PALETTES } from '../render/palette'

interface Props {
  theme: Theme
}

/** Swatches for the land biomes that have a color (titled by its Section in the panel). */
export function BiomeLegend({ theme }: Props) {
  const biomes = PALETTES[theme].biomes
  return (
    <ul className="legend">
      {LAND_BIOMES.map((b) => (
        <li key={b}>
          <span className="swatch" style={{ background: biomes[b] }} aria-hidden="true" />
          {BIOME_NAMES[b]}
        </li>
      ))}
    </ul>
  )
}
