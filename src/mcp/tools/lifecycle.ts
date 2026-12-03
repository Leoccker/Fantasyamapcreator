// Lifecycle MCP tools: generate_world, load_world, save_world, undo_redo.
import { readFile } from 'node:fs/promises'
import { z } from 'zod'
import { DEFAULTS, generate } from '../../core/generate'
import { sizeById } from '../../core/mapSize'
import { patchSettings } from '../../core/settings'
import { parseWorld, serializeWorld } from '../../core/world'
import { resolveSafePath } from '../session'
import { compactWorldCounts, inspectWorld, LAND_BIOME_KEYS } from '../spatial'
import type { ToolContext } from './context'
import { genInputShape, jsonResult, parseBiomeList, writeFileEnsuringDir } from './shared'

export function registerLifecycleTools({ server, session, workdir }: ToolContext): void {
  server.registerTool(
    'generate_world',
    {
      title: 'Gerar novo mapa',
      description:
        'Gera um novo mapa procedural determinístico na sessão ativa e retorna um resumo compacto. ' +
        `Biomas de terra válidos: ${LAND_BIOME_KEYS.join(', ')}.`,
      inputSchema: genInputShape,
    },
    async (args) => {
      const preset = sizeById(args.size ?? 'medium')
      const biomes = parseBiomeList(args.biomes)
      const seed = args.seed ?? `map-${Math.random().toString(36).slice(2, 10)}`
      const template = args.template ?? DEFAULTS.template
      const defaultWater = template === 'inland' ? 15 : DEFAULTS.waterPct
      let world = generate({
        seed,
        width: preset.width,
        height: preset.height,
        cellCount: preset.cells,
        continents: args.continents ?? DEFAULTS.continents,
        waterPct: args.waterPct ?? defaultWater,
        kingdoms: args.kingdoms ?? DEFAULTS.kingdoms,
        biomes,
        template,
        climate: args.climate ?? DEFAULTS.climate,
        placesDensity: args.placesDensity ?? DEFAULTS.placesDensity,
      })
      if (args.title) world = patchSettings(world, { title: args.title })
      session.setWorld(world, null, { reason: 'generate_world' })
      return jsonResult({ ok: true, summary: inspectWorld(world) })
    },
  )

  server.registerTool(
    'load_world',
    {
      title: 'Carregar mapa JSON',
      description: 'Carrega e valida um arquivo .json salvo pelo Fantasy Map Creator na sessão ativa.',
      inputSchema: {
        filePath: z.string().min(1).describe('Caminho do arquivo .json do mapa.'),
      },
    },
    async ({ filePath }) => {
      const resolved = resolveSafePath(filePath, workdir)
      const raw = await readFile(resolved, 'utf8')
      const world = parseWorld(raw)
      session.setWorld(world, resolved, { reason: 'load_world' })
      return jsonResult({ ok: true, filePath: resolved, summary: inspectWorld(world) })
    },
  )

  server.registerTool(
    'save_world',
    {
      title: 'Salvar mapa JSON',
      description: 'Salva o mapa ativo em formato .json 100% compatível com o editor web do Fantasy Map Creator.',
      inputSchema: {
        filePath: z.string().min(1).optional().describe('Caminho de destino .json (opcional se o mapa já tiver um caminho associado).'),
      },
    },
    async ({ filePath }) => {
      const world = session.requireWorld()
      const target = filePath ? resolveSafePath(filePath, workdir) : session.filePath
      if (!target) throw new Error('Informe `filePath` para salvar um mapa novo.')
      const json = serializeWorld(world)
      await writeFileEnsuringDir(target, json)
      session.setFilePath(target)
      return jsonResult({ ok: true, filePath: target, bytes: Buffer.byteLength(json, 'utf8') })
    },
  )

  server.registerTool(
    'undo_redo',
    {
      title: 'Desfazer ou refazer edição',
      description: 'Desfaz (undo) ou refaz (redo) a última alteração no mapa ativo, retornando um resumo compacto dos contadores.',
      inputSchema: {
        action: z.enum(['undo', 'redo']).describe('Ação a executar.'),
      },
    },
    async ({ action }) => {
      const res = action === 'undo' ? session.undo() : session.redo()
      return jsonResult({
        ok: true,
        action,
        changed: res.changed,
        status: session.status(),
        counts: compactWorldCounts(res.world),
        settings: res.world.settings,
      })
    },
  )
}
