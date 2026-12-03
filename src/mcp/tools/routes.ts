// Route management MCP tool: manage_routes.
import { z } from 'zod'
import { addRoute, removeItem } from '../../core/items'
import type { LiveHighlight } from '../../core/liveProtocol'
import { findRoutePath, generateAllRoutes, generateRoads, generateSeaRoutes, stitchRouteLegs } from '../../core/routes'
import { ROUTE_KIND_NAMES, ROUTE_KINDS, TEXT_LIMITS, type RouteKind } from '../../core/world'
import { summarizeRoutes } from '../spatial'
import type { ToolContext } from './context'
import { flatToObjects, jsonResult, pointSchema } from './shared'

export function registerRouteTools({ server, session }: ToolContext): void {
  server.registerTool(
    'manage_routes',
    {
      title: 'Gerenciar estradas e rotas marítimas',
      description:
        'Gera estradas e rotas marítimas automáticas (`generate`), cria uma rota manual por pontos ou entre dois marcadores (`add`, calculando o menor caminho), remove (`remove`) ou lista (`list`) as rotas do mapa.',
      inputSchema: {
        action: z.enum(['generate', 'add', 'remove', 'list']).describe('Ação a executar.'),
        scope: z.enum(['all', 'land', 'sea']).optional().describe('Para action="generate": quais rotas automáticas gerar (padrão: "all").'),
        id: z.number().int().min(1).optional().describe('ID da rota (obrigatório quando action="remove").'),
        kind: z
          .enum(ROUTE_KINDS as unknown as [RouteKind, ...RouteKind[]])
          .optional()
          .describe('Tipo da rota em action="add": road, trail ou sea (padrão: "road").'),
        name: z.string().max(TEXT_LIMITS.name).optional().describe('Nome opcional da rota.'),
        fromId: z.number().int().min(1).optional().describe('ID do marcador de origem (usado com toId em action="add").'),
        toId: z.number().int().min(1).optional().describe('ID do marcador de destino (usado com fromId em action="add").'),
        points: z
          .array(pointSchema)
          .min(2)
          .max(500)
          .optional()
          .describe('Sequência de pontos (x, y) da rota em action="add" (alternativa a fromId/toId).'),
        snapToTerrain: z
          .boolean()
          .optional()
          .describe('Em action="add" com `points`: se true (padrão), calcula o menor caminho na malha entre pontos consecutivos; se false, liga diretamente.'),
      },
    },
    async (args) => {
      if (args.action === 'list') {
        const w = session.requireWorld()
        return jsonResult({ ok: true, ...summarizeRoutes(w) })
      }
      if (args.action === 'generate') {
        const scope = args.scope ?? 'all'
        const inScope = (r: { auto?: true; kind: RouteKind }) =>
          Boolean(r.auto) && (scope === 'all' || (scope === 'sea' ? r.kind === 'sea' : r.kind !== 'sea'))
        const editMeta: { reason: string; highlights?: LiveHighlight[] } = { reason: 'manage_routes' }
        const { world, changed } = session.edit((w) => {
          const next = scope === 'land' ? generateRoads(w) : scope === 'sea' ? generateSeaRoutes(w) : generateAllRoutes(w)
          const scoped = next.routes.filter(inScope)
          if (scoped.length) {
            editMeta.highlights = scoped.slice(0, 12).map((r) => ({
              kind: 'stroke',
              points: flatToObjects(r.points),
              radius: 6,
              label: r.name ?? ROUTE_KIND_NAMES[r.kind],
            }))
          }
          return next
        }, editMeta)
        const summary = summarizeRoutes(world)
        return jsonResult({
          ok: true,
          changed,
          ids: world.routes.filter(inScope).map((r) => r.id),
          ...summary,
        })
      }
      if (args.action === 'remove') {
        if (!args.id) throw new Error('Informe `id` quando action="remove".')
        const { world, changed } = session.edit(
          (w) => {
            if (!w.routes.some((r) => r.id === args.id)) throw new Error(`Rota id=${args.id} não encontrada.`)
            return removeItem(w, { type: 'route', id: args.id! })
          },
          { reason: 'manage_routes' },
        )
        return jsonResult({ ok: true, changed, id: args.id, totalRoutes: world.routes.length })
      }

      // action === 'add'
      const kind: RouteKind = args.kind ?? 'road'
      let createdId = 0
      const editMeta: { reason: string; highlights?: LiveHighlight[] } = { reason: 'manage_routes' }
      const { world, changed } = session.edit((w) => {
        let flat: number[]
        if (args.fromId !== undefined || args.toId !== undefined) {
          if (args.fromId === undefined || args.toId === undefined) {
            throw new Error('Informe ambos `fromId` e `toId` para ligar dois marcadores.')
          }
          const from = w.markers.find((m) => m.id === args.fromId)
          const to = w.markers.find((m) => m.id === args.toId)
          if (!from) throw new Error(`Marcador de origem id=${args.fromId} não encontrado.`)
          if (!to) throw new Error(`Marcador de destino id=${args.toId} não encontrado.`)
          const pathPts = findRoutePath(w, kind, from, to)
          if (!pathPts) throw new Error(`Não há caminho ${kind === 'sea' ? 'marítimo' : 'terrestre'} entre "${from.name}" e "${to.name}".`)
          flat = pathPts
        } else if (args.points?.length && args.points.length >= 2) {
          if (args.snapToTerrain === false) {
            flat = args.points.flatMap((p) => [p.x, p.y])
          } else {
            const legs: number[][] = []
            for (let i = 1; i < args.points.length; i++) {
              const leg = findRoutePath(w, kind, args.points[i - 1], args.points[i])
              if (!leg) throw new Error(`Trecho ${i} inalcançável no modo "${kind}".`)
              legs.push(leg)
            }
            flat = stitchRouteLegs(legs)
          }
        } else {
          throw new Error('Informe `fromId` e `toId`, ou uma lista `points` com ao menos 2 pontos.')
        }

        const added = addRoute(w, kind, flat, args.name)
        if (!added) throw new Error('Não foi possível criar a rota (pontos insuficientes ou limite atingido).')
        const [next, sel] = added
        createdId = sel.id
        const route = next.routes.find((r) => r.id === createdId)!
        editMeta.highlights = [
          { kind: 'stroke', points: flatToObjects(route.points), radius: 6, label: route.name ?? ROUTE_KIND_NAMES[route.kind] },
        ]
        return next
      }, editMeta)

      const route = world.routes.find((r) => r.id === createdId) ?? null
      return jsonResult({ ok: true, changed, id: createdId, route, totalRoutes: world.routes.length })
    },
  )
}
