// Editor view synchronization MCP tool: editor_view (selection & visible layers, outside World/undo).
import { z } from 'zod'
import { findItem, itemExists, type Sel } from '../../core/items'
import type { Label, Marker, River, Route, State, World } from '../../core/world'
import type { ToolContext } from './context'
import { jsonResult, layersShape, SEL_TYPES } from './shared'

function resolveSelectedItem(world: World, sel: Sel): Record<string, unknown> | null {
  const found = findItem(world, sel)
  if (!found) return null
  if (sel.type === 'marker') {
    const m = found as Marker
    return {
      type: 'marker',
      id: m.id,
      kind: m.kind,
      x: m.x,
      y: m.y,
      name: m.name,
      notes: m.notes,
      ...(m.icon !== undefined ? { icon: m.icon } : {}),
      ...(m.auto ? { auto: true } : {}),
    }
  }
  if (sel.type === 'label') {
    const l = found as Label
    return { type: 'label', ...l }
  }
  if (sel.type === 'state') {
    const s = found as State
    return { type: 'state', ...s }
  }
  if (sel.type === 'route') {
    const r = found as Route
    return {
      type: 'route',
      id: r.id,
      kind: r.kind,
      ...(r.name !== undefined ? { name: r.name } : {}),
      pointCount: r.points.length / 2,
      ...(r.auto ? { auto: true } : {}),
    }
  }
  const rv = found as River
  return {
    type: 'river',
    id: rv.id,
    ...(rv.name !== undefined ? { name: rv.name } : {}),
    cellCount: rv.cells.length,
    ...(rv.waypoints !== undefined ? { waypointCount: rv.waypoints.length / 2 } : {}),
    ...(rv.auto ? { auto: true } : {}),
  }
}

export function registerEditorView({ server, session, liveBridge }: ToolContext): void {
  server.registerTool(
    'editor_view',
    {
      title: 'Ler ou atualizar seleção e camadas do editor',
      description:
        'Consulta (`get`) ou altera (`set`) o item selecionado e as camadas visíveis no editor web conectado ao live-preview. ' +
        'Estado efêmero de visualização (fora do arquivo do mapa e do histórico de desfazer).',
      inputSchema: {
        action: z.enum(['get', 'set']).describe('`get` lê a seleção/camadas atuais do editor; `set` envia alterações de seleção e/ou camadas para a aba.'),
        clientId: z.string().max(100).optional().describe('Identificador opcional de uma aba específica conectada ao live-preview.'),
        selection: z
          .object({
            type: z.enum(SEL_TYPES),
            id: z.number().int().min(1),
          })
          .nullable()
          .optional()
          .describe('Para `set`: item a selecionar no editor, ou `null` para limpar a seleção.'),
        layers: z.object(layersShape).optional().describe('Para `set`: subconjunto de camadas a ligar/desligar no editor.'),
      },
    },
    async (args) => {
      const status = liveBridge.status()

      if (args.action === 'get') {
        if (!status.running || status.clients === 0) {
          return jsonResult({ ok: true, connected: false, clients: 0, view: null, item: null })
        }
        const view = liveBridge.getView(args.clientId)
        const mapId = view?.mapId ?? session.mapId
        const world = mapId ? session.worldOf(mapId) : undefined
        const map = view && world ? { id: mapId!, label: session.tree!.nodes[mapId!].label, current: mapId === session.mapId } : null
        const item =
          view?.selection && world && liveBridge.isViewForCurrentMap(view) ? resolveSelectedItem(world, view.selection) : null
        return jsonResult({
          ok: true,
          connected: true,
          clients: status.clients,
          view,
          map,
          item,
        })
      }

      if (!status.running || status.clients === 0) {
        throw new Error('Nenhuma aba conectada ao live-preview. Inicie o live_preview e conecte o editor antes de alterar a visualização.')
      }

      if (args.selection !== undefined && args.selection !== null) {
        const world = session.requireWorld()
        const { type, id } = args.selection
        if (!itemExists(world, args.selection)) {
          throw new Error(`Item selecionado não existe no mapa (${type} #${id}).`)
        }
      }

      let cleanLayers: Record<string, boolean> | undefined
      if (args.layers) {
        const entries = Object.entries(args.layers).filter(([, v]) => typeof v === 'boolean') as [string, boolean][]
        if (entries.length > 0) cleanLayers = Object.fromEntries(entries)
      }

      const delivered = liveBridge.sendView({
        ...(args.clientId !== undefined ? { targetClientId: args.clientId } : {}),
        ...(args.selection !== undefined ? { selection: args.selection } : {}),
        ...(cleanLayers !== undefined ? { layers: cleanLayers } : {}),
      })

      return jsonResult({ ok: true, delivered })
    },
  )
}
