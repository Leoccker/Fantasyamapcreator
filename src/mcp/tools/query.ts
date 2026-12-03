// Read-only spatial inspection tools: inspect_world, sample_point, find_locations.
import { z } from 'zod'
import type { Biome } from '../../core/biomes'
import { BIOME_KEYS, findLocations, inspectWorld, parseBiome, samplePoint } from '../spatial'
import type { ToolContext } from './context'
import { boundsSchema, jsonResult, QUADRANTS, TERRAIN_FILTERS } from './shared'

export function registerQueryTools({ server, session }: ToolContext): void {
  server.registerTool(
    'inspect_world',
    {
      title: 'Inspecionar mapa',
      description:
        'Retorna um resumo estruturado e leve do mapa ativo: dimensões, distribuição de biomas, reinos (área, centro, fronteiras, acesso ao mar), principais rios, marcadores, rótulos e rotas.',
      inputSchema: {},
    },
    async () => {
      const world = session.requireWorld()
      return jsonResult({ status: session.status(), summary: inspectWorld(world) })
    },
  )

  server.registerTool(
    'sample_point',
    {
      title: 'Consultar ponto (x, y)',
      description: 'Inspeciona o terreno, bioma, altitude, costa, rio, reino e marcadores próximos de uma coordenada (x, y).',
      inputSchema: {
        x: z.number().describe('Coordenada X em unidades do mapa (0..width).'),
        y: z.number().describe('Coordenada Y em unidades do mapa (0..height).'),
      },
    },
    async ({ x, y }) => {
      const world = session.requireWorld()
      return jsonResult(samplePoint(world, x, y))
    },
  )

  server.registerTool(
    'find_locations',
    {
      title: 'Buscar coordenadas geográficas',
      description:
        'Encontra coordenadas bem distribuídas no mapa que satisfaçam critérios geográficos (ex.: costa de um reino, picos de montanha, foz de rio, fronteira entre dois reinos, áreas livres de outros marcadores). ' +
        'Use sempre esta ferramenta antes de posicionar cidades, portos, fortalezas ou masmorras para garantir coerência geográfica.',
      inputSchema: {
        terrain: z.enum(TERRAIN_FILTERS).optional().describe('Filtro de terreno (padrão: "land").'),
        biome: z.string().optional().describe(`Filtro de bioma específico (${BIOME_KEYS.join(', ')}).`),
        kingdomId: z.number().int().min(0).optional().describe('ID do reino (0 = terras sem reino).'),
        borderOfKingdoms: z
          .tuple([z.number().int().min(1), z.number().int().min(1)])
          .optional()
          .describe('Par [idA, idB] para encontrar pontos na fronteira entre dois reinos.'),
        quadrant: z.enum(QUADRANTS).optional().describe('Região do mapa: nw, ne, sw, se, n, s, w, e, center.'),
        bounds: boundsSchema.optional().describe('Retângulo delimitador opcional em unidades do mapa.'),
        minDistanceFromMarkers: z.number().min(0).optional().describe('Distância mínima de marcadores já existentes.'),
        minSpacing: z.number().min(0).optional().describe('Distância mínima entre os pontos retornados.'),
        avoidOverlays: z.boolean().optional().describe('Evita áreas cobertas pela bússola e barra de escala (padrão: true).'),
        limit: z.number().int().min(1).max(20).optional().describe('Quantidade máxima de locais sugeridos (padrão: 5).'),
      },
    },
    async (args) => {
      const world = session.requireWorld()
      let biome: Biome | undefined
      if (args.biome) {
        const parsed = parseBiome(args.biome)
        if (parsed === null) throw new Error(`Bioma inválido: "${args.biome}". Válidos: ${BIOME_KEYS.join(', ')}.`)
        biome = parsed
      }
      const result = findLocations(world, {
        terrain: args.terrain,
        biome,
        kingdomId: args.kingdomId,
        borderOfKingdoms: args.borderOfKingdoms,
        quadrant: args.quadrant,
        bounds: args.bounds,
        minDistanceFromMarkers: args.minDistanceFromMarkers,
        minSpacing: args.minSpacing,
        avoidOverlays: args.avoidOverlays,
        limit: args.limit,
      })
      return jsonResult(result)
    },
  )
}
