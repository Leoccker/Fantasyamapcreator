// MCP tool `query_places`: rich search, filtering, sorting, and pagination over map markers and labels.
import { z } from 'zod'
import { ICON_GROUP_IDS, MARKER_KINDS, type MarkerKind } from '../../core/icons'
import { queryPlaces } from '../../core/placeQuery'
import { quadrantBounds } from '../spatial'
import type { ToolContext } from './context'
import { boundsSchema, jsonResult, QUADRANTS } from './shared'

export function registerQueryPlaces({ server, session }: ToolContext): void {
  server.registerTool(
    'query_places',
    {
      title: 'Consultar lugares (marcadores e rótulos)',
      description:
        'Busca, filtra, ordena e pagina marcadores e rótulos do mapa ativo, retornando as notas completas (`notes`), ' +
        'reino proprietário, ícone customizado (id/nome) e distância opcional. ' +
        'Use para localizar lugares por nome/lore (sem acento), filtrar por reino/categoria/tipo, listar locais sem notas (`hasNotes: false`) ou inspecionar uma região.',
      inputSchema: {
        text: z
          .string()
          .optional()
          .describe('Busca por substring sem diferenciar maiúsculas ou acentos em nome/notas de marcadores e texto de rótulos.'),
        types: z
          .array(z.enum(['marker', 'label']))
          .optional()
          .describe('Tipos de itens a incluir: "marker", "label" (padrão: ambos). Filtros exclusivos de marcadores (`kinds`, `categories`, `hasNotes`) excluem rótulos automaticamente.'),
        kinds: z
          .array(z.enum(MARKER_KINDS as [MarkerKind, ...MarkerKind[]]))
          .optional()
          .describe(`Filtra marcadores por tipo específico (${MARKER_KINDS.join(', ')}).`),
        categories: z
          .array(z.enum(ICON_GROUP_IDS))
          .optional()
          .describe(`Filtra marcadores por categoria (${ICON_GROUP_IDS.join(', ')}).`),
        ids: z.array(z.number().int().min(1)).optional().describe('Lista de IDs específicos de marcadores ou rótulos.'),
        kingdomId: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe('ID do reino proprietário (0 = terras sem reino / mar). Para capitais, prioriza o reino do qual o marcador é capital.'),
        quadrant: z
          .enum(QUADRANTS)
          .optional()
          .describe('Região do mapa: nw, ne, sw, se, n, s, w, e, center. Se combinado com `bounds`, aplica a interseção de ambos.'),
        bounds: boundsSchema.optional().describe('Retângulo delimitador opcional { minX, maxX, minY, maxY } em unidades do mapa.'),
        near: z
          .object({
            x: z.number().describe('Coordenada X de referência em unidades do mapa.'),
            y: z.number().describe('Coordenada Y de referência em unidades do mapa.'),
            radius: z.number().min(0).describe('Raio máximo de busca em unidades do mapa.'),
          })
          .optional()
          .describe('Filtra lugares dentro do raio especificado ao redor de (x, y) e inclui `distance` em cada resultado.'),
        hasNotes: z
          .boolean()
          .optional()
          .describe('Filtra marcadores com notas preenchidas (true) ou sem notas (false). Exclui rótulos.'),
        auto: z
          .boolean()
          .optional()
          .describe('Filtra itens gerados automaticamente (true) ou criados/editados manualmente (false).'),
        sort: z
          .enum(['id', 'name', 'distance'])
          .optional()
          .describe('Ordenação: "id", "name" ou "distance" (padrão: "distance" se `near` informado, senão "id").'),
        limit: z.number().int().min(1).max(200).optional().describe('Quantidade máxima de itens retornados (padrão: 50, máx: 200).'),
        offset: z.number().int().min(0).optional().describe('Deslocamento inicial para paginação (padrão: 0).'),
      },
    },
    async (args) => {
      const world = session.requireWorld()
      let effectiveBounds = args.bounds
      if (args.quadrant) {
        const qb = quadrantBounds(world, args.quadrant)
        effectiveBounds = effectiveBounds
          ? {
              minX: Math.max(effectiveBounds.minX, qb.minX),
              maxX: Math.min(effectiveBounds.maxX, qb.maxX),
              minY: Math.max(effectiveBounds.minY, qb.minY),
              maxY: Math.min(effectiveBounds.maxY, qb.maxY),
            }
          : qb
      }

      const result = queryPlaces(world, {
        text: args.text,
        types: args.types,
        kinds: args.kinds,
        categories: args.categories,
        ids: args.ids,
        kingdomId: args.kingdomId,
        bounds: effectiveBounds,
        near: args.near,
        hasNotes: args.hasNotes,
        auto: args.auto,
        sort: args.sort,
        limit: args.limit,
        offset: args.offset,
      })
      return jsonResult(result)
    },
  )
}
