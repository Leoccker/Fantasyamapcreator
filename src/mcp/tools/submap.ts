// MCP tools for the submap tree: manage_submaps (list/open/delete) and create_submap (rectangle, kingdom or free shape).
import { z } from 'zod'
import { SETTINGS_LIMITS } from '../../core/settings'
import { createSubmap, resolveSubmapCrop } from '../../core/submap'
import { hasEditedInSubtree } from '../../core/submapTree'
import { round } from '../../core/world'
import { inspectWorld } from '../spatial'
import type { ToolContext } from './context'
import { boundsSchema, jsonResult, pointSchema, sizeSchema } from './shared'

export function registerSubmapTool({ server, session, liveBridge }: ToolContext): void {
  server.registerTool(
    'manage_submaps',
    {
      title: 'Listar, abrir ou excluir submapas',
      description:
        'Navega pela árvore de submapas. `list` mostra todos os mapas (com o atual e quantas abas do editor veem cada um); ' +
        '`open` move você para um mapa (id, `parent` ou `root`): as demais ferramentas passam a agir nele; ' +
        '`delete` exclui um submapa e os descendentes, sem desfazer. Antes de excluir, peça confirmação ao usuário.',
      inputSchema: {
        action: z.enum(['list', 'open', 'delete']).describe('Ação sobre a árvore de submapas.'),
        mapId: z.string().max(64).optional().describe('Id devolvido por `list` (`open` também aceita `parent` ou `root`).'),
        force: z
          .boolean()
          .optional()
          .describe('Para `delete`: obrigatório se o submapa tiver edições feitas no editor; use só com a confirmação do usuário.'),
      },
    },
    async ({ action, mapId, force }) => {
      const tree = session.tree
      if (action === 'list') {
        return jsonResult({
          ok: true,
          currentMapId: session.mapId,
          limit: session.maxMaps,
          maps: Object.values(tree?.nodes ?? {}).map((n) => ({
            id: n.id,
            label: n.label,
            parentId: n.parentId,
            crop: n.crop ?? null,
            width: n.world.width,
            height: n.world.height,
            kmPerUnit: n.world.settings.kmPerUnit,
            current: n.id === session.mapId,
            edited: n.edited,
            viewedByTabs: liveBridge.tabsOn(n.id),
          })),
        })
      }

      if (!tree) session.requireWorld()
      if (!mapId) throw new Error(`Em \`${action}\`, informe o \`mapId\`.`)
      const current = tree!.nodes[tree!.activeId]
      let id = mapId
      if (action === 'open' && mapId === 'root') id = tree!.rootId
      if (action === 'open' && mapId === 'parent') {
        if (current.parentId === null) throw new Error('O mapa atual é a raiz; não há mapa pai.')
        id = current.parentId
      }
      if (!Object.hasOwn(tree!.nodes, id)) throw new Error(`Mapa não encontrado: ${id}. Use \`action: "list"\`.`)

      if (action === 'open') {
        session.openMap(id)
        const node = session.tree!.nodes[id]
        return jsonResult({ ok: true, mapId: id, parentId: node.parentId, label: node.label, summary: inspectWorld(node.world) })
      }

      if (!force && tree!.nodes[id].parentId !== null && hasEditedInSubtree(tree!, id)) {
        throw new Error('Este submapa tem edições feitas no editor. Peça confirmação ao usuário e só então repita com `force: true`.')
      }
      session.deleteMap(id)
      return jsonResult({
        ok: true,
        removed: Object.keys(tree!.nodes).filter((n) => !session.worldOf(n)),
        currentMapId: session.mapId,
      })
    },
  )

  server.registerTool(
    'create_submap',
    {
      title: 'Criar submapa regional',
      description:
        'Gera um submapa regional de alta resolução do mapa ativo. Informe exatamente um entre `crop`, `kingdomId` e `polygon`: ' +
        '`crop` = recorte retangular; `kingdomId` = reino enquadrado num retângulo, com os vizinhos visíveis; ' +
        '`kingdomId` + `followBorder: true` = só o reino, no contorno das fronteiras dele; `polygon` = forma livre. ' +
        'Fora do contorno (fronteiras ou forma livre) fica pergaminho vazio e sem lugares. O resultado traz `outlined`. ' +
        'Preserva continuidade de relevo, hidrologia, biomas, reinos, rios, rotas, rótulos e marcadores. ' +
        'O mapa-pai é preservado e você passa a editar o submapa; volte com `manage_submaps` (ou `undo_redo` logo após criar, que mantém o submapa). ' +
        'O submapa começa sem caminho de arquivo, para não sobrescrever o JSON do pai.',
      inputSchema: {
        crop: boundsSchema
          .optional()
          .describe('Retângulo de recorte ({ minX, minY, maxX, maxY }) em coordenadas do mapa-pai. Exclusivo com `kingdomId` e `polygon`.'),
        kingdomId: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe('ID de um reino no mapa-pai para gerar o submapa enquadrado em seu território. Exclusivo com `crop` e `polygon`.'),
        followBorder: z
          .boolean()
          .optional()
          .describe('Só com `kingdomId`: contorna as fronteiras do reino; fora fica pergaminho vazio (padrão: false = retângulo).'),
        polygon: z
          .array(pointSchema)
          .min(3)
          .max(500)
          .optional()
          .describe('Forma livre: vértices { x, y } em coordenadas do mapa-pai, em ordem; fecha sozinho. Exclusivo com `crop` e `kingdomId`.'),
        margin: z
          .number()
          .min(0)
          .max(0.5)
          .optional()
          .describe(
            'Margem relativa ao redor do reino ou da forma (0..0.5; padrão: 0.1 no retângulo de `kingdomId`, 0.05 em `followBorder` e `polygon`). Ignorada com `crop`.',
          ),
        size: sizeSchema.describe('Tamanho do lado maior do submapa: small (1000), medium (1600, padrão), large (2400) ou huge (3200).'),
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
      const parent = session.requireWorld()
      const parentId = session.mapId
      session.assertRoom() // antes do trabalho pesado
      const source = {
        crop: args.crop,
        kingdomId: args.kingdomId,
        polygon: args.polygon?.flatMap((p) => [p.x, p.y]),
        followBorder: args.followBorder,
        margin: args.margin,
      }
      const crop = resolveSubmapCrop(parent, source)
      const submap = createSubmap(parent, {
        ...source,
        size: args.size,
        detail: args.detail,
        generateTributaries: args.generateTributaries,
        generateLocalPlaces: args.generateLocalPlaces,
        title: args.title,
      })
      const mapId = session.addSubmap(submap, crop, { reason: 'create_submap' })

      return jsonResult({
        ok: true,
        mapId,
        parentId,
        crop,
        outlined: submap.params.region?.outline !== undefined,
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
