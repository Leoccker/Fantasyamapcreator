// Kingdom & procedural place tools: regenerate_kingdoms, regenerate_places, manage_kingdoms.
import { z } from 'zod'
import { PLACE_CATEGORIES, type PlaceCategory } from '../../core/icons'
import { addState, patchItem, removeItem } from '../../core/items'
import { generateKingdoms } from '../../core/kingdoms'
import type { LiveHighlight } from '../../core/liveProtocol'
import { NAME_CULTURES } from '../../core/names'
import { generatePlaces } from '../../core/places'
import { LIMITS, PLACE_DENSITIES, TEXT_LIMITS, type World } from '../../core/world'
import { countMarkersByCategory, inspectWorld } from '../spatial'
import type { ToolContext } from './context'
import { jsonResult } from './shared'

export function registerKingdomTools({ server, session }: ToolContext): void {
  server.registerTool(
    'regenerate_kingdoms',
    {
      title: 'Regerar reinos',
      description: 'Regera reinos, capitais e lugares automáticos no terreno atual, preservando marcadores e rótulos criados manualmente.',
      inputSchema: {
        count: z.number().int().min(LIMITS.kingdoms[0]).max(LIMITS.kingdoms[1]).describe('Quantidade de reinos (0..12).'),
        variant: z.number().int().min(0).optional().describe('Número de variação para gerar outra distribuição mantendo o mesmo terreno.'),
        placesDensity: z
          .enum(PLACE_DENSITIES)
          .optional()
          .describe('Densidade de lugares automáticos após regerar reinos (padrão: herda do mapa).'),
      },
    },
    async ({ count, variant, placesDensity }) => {
      const editMeta: { reason: string; highlights?: LiveHighlight[] } = { reason: 'regenerate_kingdoms' }
      const { world } = session.edit((w) => {
        const v = variant ?? 0
        let next = generateKingdoms(w, count, v)
        const density = placesDensity ?? w.params.placesDensity ?? 'normal'
        if (density !== 'none') next = generatePlaces(next, { density, variant: v })
        const caps: LiveHighlight[] = next.states
          .map((st) => {
            const cap = st.capital !== null ? next.markers.find((m) => m.id === st.capital) : undefined
            return cap ? ({ kind: 'point', x: cap.x, y: cap.y, label: st.name } as LiveHighlight) : null
          })
          .filter((h): h is LiveHighlight => h !== null)
        if (caps.length) editMeta.highlights = caps
        return next
      }, editMeta)
      return jsonResult({ ok: true, kingdoms: inspectWorld(world).kingdoms })
    },
  )

  server.registerTool(
    'regenerate_places',
    {
      title: 'Regerar lugares automáticos',
      description:
        'Regera marcadores automáticos (povoados, fortificações, locais sagrados/mágicos e perigos/masmorras) coerentes com o terreno, preservando relevo, reinos, capitais e marcadores criados manualmente.',
      inputSchema: {
        density: z
          .enum(PLACE_DENSITIES)
          .optional()
          .describe('Densidade: none (remove lugares automáticos das categorias), low, normal ou high. Se omitido, usa a densidade do mapa.'),
        categories: z
          .array(z.enum(PLACE_CATEGORIES))
          .min(1)
          .optional()
          .describe(`Categorias a regerar (${PLACE_CATEGORIES.join(', ')}). Se omitido, regera todas.`),
        variant: z.number().int().min(0).optional().describe('Número de variação determinística (padrão 0).'),
      },
    },
    async ({ density, categories, variant }) => {
      const editMeta: { reason: string; highlights?: LiveHighlight[] } = { reason: 'regenerate_places' }
      let addedCount = 0
      const { world, changed } = session.edit((w) => {
        const prevIds = new Set(w.markers.map((m) => m.id))
        const next = generatePlaces(w, { density, categories: categories as PlaceCategory[] | undefined, variant })
        const added = next.markers.filter((m) => !prevIds.has(m.id))
        addedCount = added.length
        if (added.length) {
          editMeta.highlights = added.slice(0, 12).map((m) => ({ kind: 'point', x: m.x, y: m.y, label: m.name }))
        }
        return next
      }, editMeta)
      return jsonResult({
        ok: true,
        changed,
        totalMarkers: world.markers.length,
        addedCount,
        byCategory: countMarkersByCategory(world.markers),
      })
    },
  )

  server.registerTool(
    'manage_kingdoms',
    {
      title: 'Gerenciar reinos',
      description:
        'Cria um novo reino vazio (para pintar depois com `brush_stroke` tool="kingdom"), atualiza nome, cor (#rrggbb), cultura de nomes e capital (`capitalId`, ID de um marcador existente ou null para desvincular), ou exclui um reino (`remove`).',
      inputSchema: {
        action: z.enum(['add', 'update', 'remove']),
        id: z.number().int().min(1).optional().describe('ID do reino (obrigatório quando action="update" ou "remove").'),
        name: z.string().min(1).max(TEXT_LIMITS.name).optional(),
        color: z
          .string()
          .regex(/^#[0-9a-fA-F]{6}$/, 'Cor deve estar no formato hexadecimal #rrggbb.')
          .optional(),
        culture: z.enum(NAME_CULTURES).optional().describe(`Cultura de nomes do reino: ${NAME_CULTURES.join(', ')}.`),
        capitalId: z
          .number()
          .int()
          .min(1)
          .nullable()
          .optional()
          .describe('ID do marcador a definir como capital do reino (ou null para deixar sem capital).'),
      },
    },
    async (args) => {
      let targetId = args.id ?? 0
      const editMeta: { reason: string; highlights?: LiveHighlight[] } = { reason: 'manage_kingdoms' }
      const { world, changed } = session.edit((w) => {
        if (args.action === 'remove') {
          if (!args.id) throw new Error('Informe `id` quando action="remove".')
          if (!w.states.some((s) => s.id === args.id)) throw new Error(`Reino id=${args.id} não encontrado.`)
          return removeItem(w, { type: 'state', id: args.id })
        }
        if (args.capitalId !== undefined && args.capitalId !== null && !w.markers.some((m) => m.id === args.capitalId)) {
          throw new Error(`Marcador id=${args.capitalId} não encontrado para definir como capital.`)
        }
        let next: World
        if (args.action === 'add') {
          const [added, sel] = addState(w)
          targetId = sel.id
          next =
            args.name || args.color || args.culture || args.capitalId !== undefined
              ? patchItem(added, sel, { name: args.name, color: args.color, culture: args.culture, capital: args.capitalId })
              : added
        } else {
          if (!args.id) throw new Error('Informe `id` quando action="update".')
          if (!w.states.some((s) => s.id === args.id)) throw new Error(`Reino id=${args.id} não encontrado.`)
          next = patchItem(
            w,
            { type: 'state', id: args.id },
            { name: args.name, color: args.color, culture: args.culture, capital: args.capitalId },
          )
        }
        const st = next.states.find((s) => s.id === targetId)
        const cap = st?.capital != null ? next.markers.find((m) => m.id === st.capital) : undefined
        if (st && cap) {
          editMeta.highlights = [{ kind: 'point', x: cap.x, y: cap.y, label: st.name }]
        }
        return next
      }, editMeta)
      const state = args.action === 'remove' ? null : (world.states.find((s) => s.id === targetId) ?? null)
      return jsonResult({ ok: true, changed, kingdom: state })
    },
  )
}
