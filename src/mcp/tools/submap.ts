// MCP tool for generating a regional submap from a crop rectangle or kingdom of the active world: create_submap.
import { z } from 'zod'
import { SETTINGS_LIMITS } from '../../core/settings'
import { createSubmap, resolveSubmapCrop } from '../../core/submap'
import { round } from '../../core/world'
import { inspectWorld } from '../spatial'
import type { ToolContext } from './context'
import { boundsSchema, jsonResult, sizeSchemaFor } from './shared'

export function registerSubmapTool({ server, session, remote }: ToolContext): void {
  server.registerTool(
    'create_submap',
    {
      title: 'Criar submapa regional',
      description:
        'Gera um submapa regional de alta resolução a partir de um recorte retangular (`crop`) ou de um reino (`kingdomId`) do mapa ativo, ' +
        'preservando continuidade de relevo, hidrologia, biomas, reinos, rios, rotas, rótulos e marcadores. ' +
        'O mapa-pai permanece no histórico de desfazer (`undo_redo` com `action: "undo"`), e o caminho de arquivo da sessão é limpo para evitar sobrescrever o JSON do pai por acidente.',
      inputSchema: {
        crop: boundsSchema
          .optional()
          .describe('Retângulo de recorte ({ minX, minY, maxX, maxY }) em coordenadas do mapa-pai. Mutuamente exclusivo com `kingdomId`.'),
        kingdomId: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe('ID de um reino no mapa-pai para gerar o submapa enquadrado em seu território. Mutuamente exclusivo com `crop`.'),
        margin: z
          .number()
          .min(0)
          .max(0.5)
          .optional()
          .describe('Margem relativa ao redor do reino quando `kingdomId` é usado (0..0.5, padrão: 0.1).'),
        size: sizeSchemaFor(remote).describe(
          remote
            ? 'Tamanho do lado maior do submapa: small (1000), medium (1600, padrão) ou large (2400).'
            : 'Tamanho do lado maior do submapa: small (1000), medium (1600, padrão), large (2400) ou huge (3200).',
        ),
        detail: z
          .number()
          .min(0)
          .max(1)
          .optional()
          .describe('Intensidade do refinamento de costa e micro-relevo em 0..1 (0 = interpolação fiel pura; padrão: 0.65).'),
        generateTributaries: z
          .boolean()
          .optional()
          .describe('Se true, gera afluentes menores nos micro-vales da nova escala (padrão: false).'),
        generateLocalPlaces: z
          .boolean()
          .optional()
          .describe('Se true, gera novos povoados locais na nova escala preservando os existentes (padrão: false).'),
        title: z
          .string()
          .max(SETTINGS_LIMITS.title)
          .optional()
          .describe('Título opcional da moldura (por padrão usa o nome do reino ou o título do mapa-pai).'),
      },
    },
    async (args) => {
      if (remote && args.size === 'huge') {
        throw new Error('Tamanho "huge" não é permitido no modo hospedado.')
      }
      const parent = session.requireWorld()
      const crop = resolveSubmapCrop(parent, {
        crop: args.crop,
        kingdomId: args.kingdomId,
        margin: args.margin,
      })
      const submap = createSubmap(parent, {
        crop: args.crop,
        kingdomId: args.kingdomId,
        margin: args.margin,
        size: args.size,
        detail: args.detail,
        generateTributaries: args.generateTributaries,
        generateLocalPlaces: args.generateLocalPlaces,
        title: args.title,
      })
      session.setFilePath(null)
      session.edit(() => submap, { reason: 'create_submap' })

      return jsonResult({
        ok: true,
        crop,
        scale: {
          kmPerUnit: submap.settings.kmPerUnit,
          gridKm: submap.settings.gridKm,
          widthKm: round(submap.width * submap.settings.kmPerUnit, 2),
          heightKm: round(submap.height * submap.settings.kmPerUnit, 2),
        },
        summary: inspectWorld(submap),
      })
    },
  )
}
