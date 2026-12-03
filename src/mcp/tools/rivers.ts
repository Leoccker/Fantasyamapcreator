// River management MCP tool: manage_rivers.
import { z } from 'zod'
import { addRiver, patchItem, removeItem } from '../../core/items'
import type { LiveHighlight } from '../../core/liveProtocol'
import { findRiverPath, RIVER_WIDTHS, riverPolyline, type RiverWidth } from '../../core/rivers'
import { TEXT_LIMITS } from '../../core/world'
import { summarizeRivers } from '../spatial'
import type { ToolContext } from './context'
import { flatToObjects, jsonResult, pointSchema } from './shared'

export function registerRiverTools({ server, session }: ToolContext): void {
  server.registerTool(
    'manage_rivers',
    {
      title: 'Gerenciar rios',
      description:
        'Adiciona um rio desenhado à mão (que sobrevive a edições de relevo) traçando pelo menor custo de escoamento (`add`), renomeia um rio (`update`), remove um rio manual ou gerado (`remove`), ou lista todos os rios do mapa (`list`).',
      inputSchema: {
        action: z.enum(['list', 'add', 'update', 'remove']).describe('Ação a executar.'),
        id: z.number().int().min(1).optional().describe('ID do rio (obrigatório em action="update" ou "remove").'),
        name: z.string().max(TEXT_LIMITS.name).optional().describe('Nome opcional do rio.'),
        points: z
          .array(pointSchema)
          .min(1)
          .max(TEXT_LIMITS.riverWaypoints)
          .optional()
          .describe('Sequência de pontos (x, y) da nascente até a foz (em action="add").'),
        autoDrain: z
          .boolean()
          .optional()
          .describe('Se true (padrão), escoa automaticamente do último ponto até água, outro rio ou borda (em inland).'),
        width: z
          .enum(RIVER_WIDTHS)
          .optional()
          .describe('Largura visual do rio manual (em action="add"): narrow (riacho), medium (rio, padrão) ou wide (grande rio).'),
      },
    },
    async (args) => {
      if (args.action === 'list') {
        const w = session.requireWorld()
        return jsonResult({ ok: true, ...summarizeRivers(w) })
      }
      if (args.action === 'remove') {
        if (!args.id) throw new Error('Informe `id` quando action="remove".')
        const { world, changed } = session.edit(
          (w) => {
            if (!w.rivers.some((r) => r.id === args.id)) throw new Error(`Rio id=${args.id} não encontrado.`)
            return removeItem(w, { type: 'river', id: args.id! })
          },
          { reason: 'manage_rivers' },
        )
        return jsonResult({ ok: true, changed, id: args.id, totalRivers: world.rivers.length })
      }
      if (args.action === 'update') {
        if (!args.id) throw new Error('Informe `id` quando action="update".')
        if (args.name === undefined) throw new Error('Informe `name` quando action="update" (use "" para limpar o nome).')
        const editMeta: { reason: string; highlights?: LiveHighlight[] } = { reason: 'manage_rivers' }
        const { world, changed } = session.edit((w) => {
          const old = w.rivers.find((r) => r.id === args.id)
          if (!old) throw new Error(`Rio id=${args.id} não encontrado.`)
          const next = patchItem(w, { type: 'river', id: args.id! }, { name: args.name })
          const updated = next.rivers.find((r) => r.id === args.id)!
          editMeta.highlights = [
            { kind: 'stroke', points: flatToObjects(riverPolyline(next, updated)), radius: 6, label: updated.name ?? `Rio #${updated.id}` },
          ]
          return next
        }, editMeta)
        const river = world.rivers.find((r) => r.id === args.id)!
        return jsonResult({
          ok: true,
          changed,
          id: args.id,
          river: { id: river.id, name: river.name ?? null, auto: Boolean(river.auto), cells: river.cells.length },
        })
      }

      // action === 'add'
      if (!args.points?.length) throw new Error('Informe `points` com ao menos 1 ponto (nascente em terra) para action="add".')
      let createdId = 0
      const editMeta: { reason: string; highlights?: LiveHighlight[] } = { reason: 'manage_rivers' }
      const { world, changed } = session.edit((w) => {
        const autoDrain = args.autoDrain ?? true
        const cells = findRiverPath(w, args.points!, autoDrain)
        if (!cells) throw new Error('Não foi possível traçar o rio (a nascente deve estar em terra e o percurso precisa ser alcançável).')
        const waypoints = args.points!.length >= 2 ? args.points!.flatMap((p) => [p.x, p.y]) : undefined
        const added = addRiver(w, cells, { name: args.name, width: (args.width ?? 'medium') as RiverWidth, waypoints })
        if (!added) throw new Error('Não foi possível criar o rio (pontos insuficientes ou limite atingido).')
        const [next, sel] = added
        createdId = sel.id
        const river = next.rivers.find((r) => r.id === createdId)!
        editMeta.highlights = [
          { kind: 'stroke', points: flatToObjects(riverPolyline(next, river)), radius: 6, label: river.name ?? `Rio #${river.id}` },
        ]
        return next
      }, editMeta)
      const river = world.rivers.find((r) => r.id === createdId)!
      return jsonResult({
        ok: true,
        changed,
        id: createdId,
        river: { id: river.id, name: river.name ?? null, auto: Boolean(river.auto), cells: river.cells.length },
        totalRivers: world.rivers.length,
      })
    },
  )
}
