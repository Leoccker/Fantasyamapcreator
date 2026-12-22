// MCP tool for importing an SVG silhouette as a new map outline: import_svg_outline.
import { readFile, stat } from 'node:fs/promises'
import { z } from 'zod'
import { DEFAULTS } from '../../core/generate'
import { generateFromMask, ImportMapError } from '../../core/importMask'
import { sizeById } from '../../core/mapSize'
import { patchSettings } from '../../core/settings'
import { resolveSafePath } from '../session'
import { inspectWorld, LAND_BIOME_KEYS } from '../spatial'
import { MAX_SVG_BYTES, rasterizeSvgMask } from '../svgImport'
import type { ToolContext } from './context'
import { genInputShape, jsonResult, localOnly, parseBiomeList } from './shared'

export function registerImportSvg({ server, session, workdir, remote }: ToolContext): void {
  const { seed, size, continents, kingdoms, placesDensity, biomes, title, theme } = genInputShape
  server.registerTool(
    'import_svg_outline',
    {
      title: 'Importar contorno SVG',
      description:
        `Gera um novo mapa usando um desenho SVG (${remote ? '`svg` inline' : 'via `filePath` ou `svg` inline'}) como silhueta de terra. ` +
        'Preserva `settings` e `icons` do mapa ativo (se houver) e descarta os submapas. ' +
        'Nota: `template`, `climate` e `waterPct` não se aplicam porque a costa e proporção de mar vêm do desenho. ' +
        `Biomas de terra válidos: ${LAND_BIOME_KEYS.join(', ')}.`,
      inputSchema: {
        ...localOnly(remote, {
          filePath: z.string().min(1).optional().describe('Caminho de um arquivo .svg no workspace (alternativa a `svg`).'),
        }),
        svg: z
          .string()
          .min(1)
          .max(MAX_SVG_BYTES)
          .optional()
          .describe(remote ? 'Conteúdo SVG inline.' : 'Conteúdo SVG inline (alternativa a `filePath`).'),
        seed,
        size,
        continents,
        kingdoms,
        placesDensity,
        biomes,
        title,
        theme,
      },
    },
    async (args) => {
      const hasFile = args.filePath !== undefined
      const hasSvg = args.svg !== undefined
      if (hasFile === hasSvg) {
        throw new Error(remote ? 'Informe o conteúdo SVG em `svg`.' : 'Informe exatamente um de `filePath` ou `svg`.')
      }

      let svgText: string
      if (args.filePath !== undefined) {
        const resolved = resolveSafePath(args.filePath, workdir)
        const info = await stat(resolved)
        if (info.size > MAX_SVG_BYTES) {
          throw new ImportMapError('SVG grande demais (máx. 5 MB).')
        }
        svgText = await readFile(resolved, 'utf8')
      } else {
        svgText = args.svg!
      }

      const preset = sizeById(args.size ?? 'medium')
      const chosenBiomes = parseBiomeList(args.biomes)

      const chosenSeed = args.seed ?? `svg-${Math.random().toString(36).slice(2, 10)}`
      const mask = rasterizeSvgMask(svgText, preset.width, !remote)
      let world = generateFromMask(
        {
          ...DEFAULTS,
          seed: chosenSeed,
          width: preset.width,
          height: preset.height,
          cellCount: preset.cells,
          continents: args.continents ?? DEFAULTS.continents,
          kingdoms: args.kingdoms ?? DEFAULTS.kingdoms,
          biomes: chosenBiomes,
          placesDensity: args.placesDensity ?? DEFAULTS.placesDensity,
        },
        mask,
      )

      // Parity with the web editor (App.tsx): preserve current settings and custom icons when replacing by SVG outline.
      const prev = session.world
      if (prev) {
        world = { ...world, settings: prev.settings, icons: prev.icons }
      }
      if (args.title !== undefined || args.theme !== undefined) {
        world = patchSettings(world, {
          ...(args.title !== undefined ? { title: args.title } : {}),
          ...(args.theme !== undefined ? { theme: args.theme } : {}),
        })
      }

      session.setWorld(world, null, { reason: 'import_svg_outline' })
      return jsonResult({ ok: true, summary: inspectWorld(world) })
    },
  )
}
