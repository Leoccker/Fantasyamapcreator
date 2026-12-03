// Brush sculpting MCP tool: brush_stroke.
import { z } from 'zod'
import { Biome, NO_BIOME } from '../../core/biomes'
import { commitSession, startSession, strokeTo, type Brush } from '../../core/brush'
import { RADIUS_MIN, radiusDefault, radiusMax } from '../../core/mapSize'
import { inspectWorld, LAND_BIOME_KEYS, parseLandBiome } from '../spatial'
import type { ToolContext } from './context'
import { BRUSH_TOOLS, jsonResult, pointSchema } from './shared'

export function registerSculptTools({ server, session }: ToolContext): void {
  server.registerTool(
    'brush_stroke',
    {
      title: 'Aplicar traço de pincel',
      description:
        'Esculpe terreno (raise, lower, smooth), pinta biomas (biome) ou pinta/encolhe territórios de reinos (kingdom) ao longo de um ou mais pontos (x, y). ' +
        'Para criar ilhas/montanhas use `raise`; para canais/mares use `lower`; para suavizar costas use `smooth`.',
      inputSchema: {
        tool: z.enum(BRUSH_TOOLS).describe('Ferramenta de pincel.'),
        points: z.array(pointSchema).min(1).max(200).describe('Sequência de pontos do traço em coordenadas do mapa.'),
        radius: z.number().min(RADIUS_MIN).optional().describe('Raio do pincel em unidades do mapa.'),
        strength: z.number().min(0.05).max(1).optional().describe('Força do pincel (0.05..1, padrão: 0.6).'),
        passes: z.number().int().min(1).max(10).optional().describe('Repetições do traço para levantar montanhas/escavar mais fundo (padrão: 1).'),
        biome: z
          .string()
          .optional()
          .describe(`Para tool="biome". Biomas de terra: ${LAND_BIOME_KEYS.join(', ')}, ou "auto" para apagar e voltar ao clima.`),
        kingdomId: z.number().int().min(0).optional().describe('Obrigatório para tool="kingdom" (0 apaga território).'),
        shrink: z
          .boolean()
          .optional()
          .describe('Para tool="kingdom": remove células da borda; para tool="biome": apaga pintura e volta ao clima.'),
      },
    },
    async (args) => {
      const current = session.requireWorld()
      const radius = Math.min(radiusMax(current), Math.max(RADIUS_MIN, args.radius ?? radiusDefault(current)))
      const strength = args.strength ?? 0.6
      const passes = args.passes ?? 1

      let biome: Biome | typeof NO_BIOME = Biome.Forest
      if (args.tool === 'biome') {
        const erase = Boolean(args.shrink) || (args.biome !== undefined && ['auto', 'none', 'erase'].includes(args.biome.trim().toLowerCase()))
        if (erase) {
          biome = NO_BIOME
        } else {
          if (!args.biome) throw new Error('Informe `biome` quando tool="biome" (ou use "auto" / shrink=true para apagar).')
          const parsed = parseLandBiome(args.biome)
          if (parsed === null) throw new Error(`Bioma de terra inválido: "${args.biome}". Válidos: ${LAND_BIOME_KEYS.join(', ')}, auto.`)
          biome = parsed
        }
      }

      let state = 0
      if (args.tool === 'kingdom') {
        if (args.kingdomId === undefined) throw new Error('Informe `kingdomId` quando tool="kingdom" (0 apaga território).')
        if (args.kingdomId !== 0 && !current.states.some((s) => s.id === args.kingdomId)) {
          throw new Error(`Reino id=${args.kingdomId} não existe. Use \`manage_kingdoms\` ou \`inspect_world\`.`)
        }
        state = args.kingdomId
      }

      const brush: Brush = { radius, strength, biome, state, marker: 'city' }
      const strokeLabel =
        args.tool === 'biome'
          ? args.biome
          : args.tool === 'kingdom'
            ? current.states.find((st) => st.id === state)?.name ?? (state === 0 ? 'apagar reino' : `reino ${state}`)
            : args.tool
      let touchedCount = 0
      const { world, changed } = session.edit(
        (w) => {
          const s = startSession(w, args.tool, Boolean(args.shrink))
          for (let p = 0; p < passes; p++) {
            s.last = null
            for (const pt of args.points) strokeTo(s, pt.x, pt.y, brush)
          }
          touchedCount = s.touched.size
          return commitSession(s) ?? w
        },
        {
          reason: 'brush_stroke',
          highlights: [{ kind: 'stroke', points: args.points, radius, label: strokeLabel }],
        },
      )

      return jsonResult({
        ok: true,
        changed,
        touchedCells: touchedCount,
        meta: inspectWorld(world).meta,
      })
    },
  )
}
