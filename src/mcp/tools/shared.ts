// Shared helpers, schemas, and constants used across MCP tool modules.
import { randomUUID } from 'node:crypto'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { LAND_BIOMES, type LandBiome } from '../../core/biomes'
import type { BrushTool } from '../../core/brush'
import { patchItem, removeItem, SEL_TYPES, type Patch, type Sel } from '../../core/items'
import type { LiveHighlight } from '../../core/liveProtocol'
import { SIZES } from '../../core/mapSize'
import { SETTINGS_LIMITS, THEMES } from '../../core/settings'
import { CLIMATE_MODES, LIMITS, PLACE_DENSITIES, WORLD_TEMPLATES, type World } from '../../core/world'
import { LAYER_IDS, type LayerId } from '../../render/draw'
import type { MapSession } from '../session'
import { LAND_BIOME_KEYS, parseLandBiome, type Quadrant, type TerrainFilter } from '../spatial'

export { LAYER_IDS, SEL_TYPES }
export const SIZE_IDS = SIZES.map((s) => s.id) as ['small', 'medium', 'large', 'huge']
export const TERRAIN_FILTERS = [
  'any',
  'land',
  'water',
  'ocean',
  'lake',
  'coast',
  'mountain',
  'lowland',
  'river',
  'river_mouth',
] as const satisfies readonly TerrainFilter[]
export const QUADRANTS = ['nw', 'ne', 'sw', 'se', 'n', 's', 'w', 'e', 'center'] as const satisfies readonly Quadrant[]
export const BRUSH_TOOLS = ['raise', 'lower', 'smooth', 'biome', 'kingdom'] as const satisfies readonly BrushTool[]

export function parseBiomeList(names?: readonly string[]): LandBiome[] {
  if (!names?.length) return [...LAND_BIOMES]
  return names.map((b) => {
    const parsed = parseLandBiome(b)
    if (parsed === null) throw new Error(`Bioma de terra inválido: "${b}". Válidos: ${LAND_BIOME_KEYS.join(', ')}.`)
    return parsed
  })
}

export const layersShape = Object.fromEntries(LAYER_IDS.map((id) => [id, z.boolean().optional()])) as Record<
  LayerId,
  z.ZodOptional<z.ZodBoolean>
>

export const pointSchema = z.object({
  x: z.number(),
  y: z.number(),
})

export const boundsSchema = z.object({
  minX: z.number(),
  maxX: z.number(),
  minY: z.number(),
  maxY: z.number(),
})

const HOSTED_SIZE_IDS = SIZE_IDS.filter((id) => id !== 'huge') as ['small', 'medium', 'large']

const fullSizeSchema = z
  .enum(SIZE_IDS)
  .optional()
  .describe('Preset de tamanho: small (1000x625), medium (1600x1000), large (2400x1500), huge (3200x2000).')

/** Schema de preset de tamanho; omite `huge` no modo hospedado (só o enum em runtime muda). */
export function sizeSchemaFor(remote: boolean | undefined): typeof fullSizeSchema {
  if (!remote) return fullSizeSchema
  return z
    .enum(HOSTED_SIZE_IDS)
    .optional()
    .describe('Preset de tamanho: small (1000x625), medium (1600x1000), large (2400x1500).') as unknown as typeof fullSizeSchema
}

export const genInputShape = {
  seed: z.string().min(1).max(120).optional().describe('Seed determinística do mapa (ex.: "arquipelago-norte").'),
  size: fullSizeSchema,
  template: z
    .enum(WORLD_TEMPLATES)
    .optional()
    .describe(
      'Tipo de mundo: continents (padrão), archipelago (várias ilhas pequenas), pangea (supercontinente), inland (mapa regional sem mar nas bordas) ou coast (terra no sul e mar ao norte).',
    ),
  climate: z
    .enum(CLIMATE_MODES)
    .optional()
    .describe(
      'Padrão climático: northCold (frio ao norte, padrão), southCold (frio ao sul), equatorial (quente no centro, frio nos polos) ou temperate (temperado, apenas altitude e ruído).',
    ),
  continents: z.number().int().min(LIMITS.continents[0]).max(LIMITS.continents[1]).optional().describe('Quantidade de continentes (1..6).'),
  waterPct: z
    .number()
    .int()
    .min(LIMITS.waterPct[0])
    .max(LIMITS.waterPct[1])
    .optional()
    .describe('Porcentagem aproximada de água (5..95; no modo inland vira lagos internos, padrão 15).'),
  kingdoms: z.number().int().min(LIMITS.kingdoms[0]).max(LIMITS.kingdoms[1]).optional().describe('Quantidade de reinos iniciais (0..12).'),
  placesDensity: z
    .enum(PLACE_DENSITIES)
    .optional()
    .describe('Densidade de lugares automáticos (povoados, fortificações, sagrado/magia, perigos): none, low, normal (padrão) ou high.'),
  biomes: z.array(z.string().max(40)).max(32).optional().describe(`Subconjunto de biomas de terra permitidos: ${LAND_BIOME_KEYS.join(', ')}.`),
  title: z.string().max(SETTINGS_LIMITS.title).optional().describe('Título opcional exibido na moldura do mapa.'),
  theme: z
    .enum(THEMES)
    .optional()
    .describe('Tema visual opcional do mapa: parchment (pergaminho, padrão), nautical (carta náutica), dark (sombrio), political (atlas político) ou print (preto e branco).'),
}

/** genInputShape sem o tamanho `huge` no modo hospedado (o tipo é o mesmo; só o enum em runtime muda). */
export function genInputShapeFor(remote: boolean | undefined): typeof genInputShape {
  if (!remote) return genInputShape
  return {
    ...genInputShape,
    size: sizeSchemaFor(remote),
  }
}

/** Campos de caminho em disco: omitidos do schema no modo hospedado, então o modelo nem os vê e o zod os descarta. */
export function localOnly<T extends z.ZodRawShape>(remote: boolean | undefined, shape: T): T {
  return (remote ? {} : shape) as T
}

export function flatToObjects(pts: readonly number[]): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = []
  for (let i = 0; i + 1 < pts.length; i += 2) out.push({ x: pts[i], y: pts[i + 1] })
  return out
}

export function jsonResult(data: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data) }],
  }
}

export async function writeFileEnsuringDir(filePath: string, data: string | Buffer): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.${process.pid}.${randomUUID()}.tmp` // concurrent saves to one path must not share a temp file
  await writeFile(tmpPath, data)
  await rename(tmpPath, filePath)
}

export type BatchOpResult = { action: string; id?: number; ok: boolean; error?: string }

export function runItemBatch<
  TItem extends { id: number; x: number; y: number },
  TOp extends { action: 'add' } | { action: 'update'; id: number } | { action: 'remove'; id: number },
>(
  session: MapSession,
  operations: TOp[],
  cfg: {
    reason: string
    type: 'marker' | 'label'
    notFound: string
    list: (w: World) => TItem[]
    label: (item: TItem) => string
    add: (w: World, op: Extract<TOp, { action: 'add' }>) => { world: World; id: number } | { error: string }
    updatePatch: (op: Extract<TOp, { action: 'update' }>) => Patch
    validateUpdate?: (w: World, op: Extract<TOp, { action: 'update' }>) => string | null
  },
) {
  const results: BatchOpResult[] = []
  const highlights: LiveHighlight[] = []
  const { world, changed } = session.edit(
    (startWorld) => {
      let w = startWorld
      for (const op of operations) {
        if (op.action === 'add') {
          const added = cfg.add(w, op as Extract<TOp, { action: 'add' }>)
          if ('error' in added) {
            results.push({ action: 'add', ok: false, error: added.error })
            continue
          }
          w = added.world
          const created = cfg.list(w).find((it) => it.id === added.id)
          if (created) highlights.push({ kind: 'point', x: created.x, y: created.y, label: cfg.label(created) })
          results.push({ action: 'add', id: added.id, ok: true })
        } else {
          if (!cfg.list(w).some((it) => it.id === op.id)) {
            results.push({ action: op.action, id: op.id, ok: false, error: cfg.notFound })
            continue
          }
          const sel: Sel = { type: cfg.type, id: op.id }
          if (op.action === 'update') {
            const updateOp = op as Extract<TOp, { action: 'update' }>
            const err = cfg.validateUpdate?.(w, updateOp)
            if (err) {
              results.push({ action: 'update', id: op.id, ok: false, error: err })
              continue
            }
            w = patchItem(w, sel, cfg.updatePatch(updateOp))
            const updated = cfg.list(w).find((it) => it.id === op.id)
            if (updated) highlights.push({ kind: 'point', x: updated.x, y: updated.y, label: cfg.label(updated) })
          } else {
            w = removeItem(w, sel)
          }
          results.push({ action: op.action, id: op.id, ok: true })
        }
      }
      return w
    },
    { reason: cfg.reason, highlights },
  )
  return { world, changed, results }
}
