// Marker and label MCP tools: manage_markers, manage_labels.
import { z } from 'zod'
import { MARKER_KINDS, type MarkerKind } from '../../core/icons'
import { addLabel, addMarker, patchItem } from '../../core/items'
import { LABEL_STYLES, TEXT_LIMITS } from '../../core/world'
import type { ToolContext } from './context'
import { jsonResult, runItemBatch } from './shared'

export function registerItemTools({ server, session }: ToolContext): void {
  server.registerTool(
    'manage_markers',
    {
      title: 'Gerenciar marcadores',
      description:
        'Adiciona, atualiza ou remove marcadores no mapa (suporta lote via `operations`). ' +
        `Tipos válidos (kind): ${MARKER_KINDS.join(', ')}.`,
      inputSchema: {
        operations: z
          .array(
            z.discriminatedUnion('action', [
              z.object({
                action: z.literal('add'),
                kind: z.enum(MARKER_KINDS as [MarkerKind, ...MarkerKind[]]).describe('Tipo do ícone do marcador.'),
                x: z.number(),
                y: z.number(),
                name: z.string().max(TEXT_LIMITS.name).optional().describe('Nome do local (se omitido, gera automaticamente).'),
                notes: z.string().max(TEXT_LIMITS.notes).optional().describe('Notas/lore de RPG sobre o local.'),
                icon: z
                  .number()
                  .int()
                  .min(1)
                  .optional()
                  .describe('ID opcional de um ícone customizado cadastrado via manage_icons.'),
                capitalOfKingdomId: z
                  .number()
                  .int()
                  .min(1)
                  .optional()
                  .describe('Opcional: vincula este novo marcador como capital do reino informado.'),
              }),
              z.object({
                action: z.literal('update'),
                id: z.number().int().min(1),
                kind: z.enum(MARKER_KINDS as [MarkerKind, ...MarkerKind[]]).optional(),
                x: z.number().optional(),
                y: z.number().optional(),
                name: z.string().max(TEXT_LIMITS.name).optional(),
                notes: z.string().max(TEXT_LIMITS.notes).optional(),
                icon: z
                  .number()
                  .int()
                  .min(0)
                  .nullable()
                  .optional()
                  .describe('ID do ícone customizado (0 ou null volta ao ícone padrão do tipo).'),
              }),
              z.object({
                action: z.literal('remove'),
                id: z.number().int().min(1),
              }),
            ]),
          )
          .min(1)
          .max(100),
      },
    },
    async ({ operations }) => {
      const { world, changed, results } = runItemBatch(session, operations, {
        reason: 'manage_markers',
        type: 'marker',
        notFound: 'Marcador não encontrado.',
        list: (w) => w.markers,
        label: (m) => m.name,
        add: (w, op) => {
          if (op.capitalOfKingdomId !== undefined && !w.states.some((s) => s.id === op.capitalOfKingdomId)) {
            return { error: `Reino id=${op.capitalOfKingdomId} não encontrado para vincular capital.` }
          }
          if (op.icon !== undefined && !w.icons.some((ic) => ic.id === op.icon)) {
            return { error: `Ícone id=${op.icon} não encontrado.` }
          }
          let [next, sel] = addMarker(w, op.kind, op.x, op.y, op.icon)
          if (op.name !== undefined || op.notes !== undefined) {
            next = patchItem(next, sel, { name: op.name, notes: op.notes })
          }
          if (op.capitalOfKingdomId !== undefined) {
            next = patchItem(next, { type: 'state', id: op.capitalOfKingdomId }, { capital: sel.id })
          }
          return { world: next, id: sel.id }
        },
        validateUpdate: (w, op) => {
          if (op.icon !== undefined && op.icon !== null && op.icon > 0 && !w.icons.some((ic) => ic.id === op.icon)) {
            return `Ícone id=${op.icon} não encontrado.`
          }
          return null
        },
        updatePatch: (op) => ({
          kind: op.kind,
          x: op.x,
          y: op.y,
          name: op.name,
          notes: op.notes,
          ...(op.icon !== undefined ? { icon: op.icon === null ? 0 : op.icon } : {}),
        }),
      })
      return jsonResult({ ok: true, changed, results, totalMarkers: world.markers.length })
    },
  )

  server.registerTool(
    'manage_labels',
    {
      title: 'Gerenciar rótulos',
      description: 'Adiciona, atualiza ou remove rótulos de texto livre no mapa (nomes de oceanos, cordilheiras, regiões, reinos).',
      inputSchema: {
        operations: z
          .array(
            z.discriminatedUnion('action', [
              z.object({
                action: z.literal('add'),
                x: z.number(),
                y: z.number(),
                text: z.string().min(1).max(TEXT_LIMITS.label).optional(),
                size: z.number().min(TEXT_LIMITS.labelSize[0]).max(TEXT_LIMITS.labelSize[1]).optional(),
                rotation: z.number().min(-180).max(180).optional(),
                style: z
                  .enum(LABEL_STYLES)
                  .optional()
                  .describe('Estilo tipográfico: normal, kingdom (espaçado), sea (itálico), region (itálico espaçado).'),
                curve: z
                  .number()
                  .min(TEXT_LIMITS.labelCurve[0])
                  .max(TEXT_LIMITS.labelCurve[1])
                  .optional()
                  .describe('Curvatura do arco (-100..100; 0 = reto).'),
              }),
              z.object({
                action: z.literal('update'),
                id: z.number().int().min(1),
                x: z.number().optional(),
                y: z.number().optional(),
                text: z.string().min(1).max(TEXT_LIMITS.label).optional(),
                size: z.number().min(TEXT_LIMITS.labelSize[0]).max(TEXT_LIMITS.labelSize[1]).optional(),
                rotation: z.number().min(-180).max(180).optional(),
                style: z.enum(LABEL_STYLES).optional(),
                curve: z.number().min(TEXT_LIMITS.labelCurve[0]).max(TEXT_LIMITS.labelCurve[1]).optional(),
              }),
              z.object({
                action: z.literal('remove'),
                id: z.number().int().min(1),
              }),
            ]),
          )
          .min(1)
          .max(100),
      },
    },
    async ({ operations }) => {
      const { world, changed, results } = runItemBatch(session, operations, {
        reason: 'manage_labels',
        type: 'label',
        notFound: 'Rótulo não encontrado.',
        list: (w) => w.labels,
        label: (l) => l.text,
        add: (w, op) => {
          let [next, sel] = addLabel(w, op.x, op.y)
          if (op.text !== undefined || op.size !== undefined || op.rotation !== undefined || op.style !== undefined || op.curve !== undefined) {
            next = patchItem(next, sel, { text: op.text, size: op.size, rotation: op.rotation, style: op.style, curve: op.curve })
          }
          return { world: next, id: sel.id }
        },
        updatePatch: (op) => ({ x: op.x, y: op.y, text: op.text, size: op.size, rotation: op.rotation, style: op.style, curve: op.curve }),
      })
      return jsonResult({ ok: true, changed, results, totalLabels: world.labels.length })
    },
  )
}
