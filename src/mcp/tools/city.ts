// MCP tools for procedural city maps & iconic buildings:
// generate_city, get_city_info, edit_city, render_city_preview.
import { z } from 'zod'
import {
  addCityIconic,
  addCityPoi,
  CITY_LIMITS,
  CITY_POI_KIND_NAMES,
  CITY_POI_KINDS,
  CITY_RIVER_WIDTHS,
  CITY_SIZE_NAMES,
  CITY_SIZES,
  findCity,
  ICONIC_KIND_NAMES,
  ICONIC_KINDS,
  patchCityIconic,
  patchCityPoi,
  patchCityRecord,
  removeCity,
  removeCityIconic,
  removeCityPoi,
  renameCityDistrict,
  serializeStandaloneCity,
  upsertCity,
  type CityRecord,
} from '../../core/city'
import { createCityForMarker, getCityLayout, relocateOverlappingAutoPois, WARD_KIND_NAMES } from '../../core/cityGen'
import { NAME_CULTURES } from '../../core/names'
import { THEMES } from '../../core/settings'
import { round, TEXT_LIMITS } from '../../core/world'
import { renderCityHeadlessPng, renderCityHeadlessPngAsync, renderCityHeadlessSvg } from '../renderCityHeadless'
import { resolveSafePath } from '../session'
import type { ToolContext } from './context'
import { jsonResult, localOnly, writeFileEnsuringDir } from './shared'

function summarizeCity(city: CityRecord) {
  const layout = getCityLayout(city)
  return {
    markerId: city.markerId,
    name: city.name,
    seed: city.seed,
    size: city.size,
    sizeLabel: CITY_SIZE_NAMES[city.size],
    culture: city.culture,
    hasWall: city.hasWall,
    hasCitadel: city.hasCitadel,
    hasCoast: city.hasCoast,
    coastAngleDeg: Math.round(((city.coastAngle * 180) / Math.PI + 360) % 360),
    hasRiver: city.hasRiver,
    riverAngleDeg: Math.round(((city.riverAngle * 180) / Math.PI + 360) % 360),
    riverWidth: city.riverWidth,
    density: city.density,
    widthMeters: Math.round(layout.width * layout.metersPerUnit),
    gates: (layout.wall?.gates ?? []).map((g) => ({ name: g.name, x: round(g.x, 1), y: round(g.y, 1) })),
    bridgeCount: layout.bridges.length,
    pierCount: layout.piers.length,
    districts: layout.wards.map((w) => ({
      id: w.id,
      name: w.name,
      kind: w.kind,
      kindLabel: WARD_KIND_NAMES[w.kind],
      insideWall: w.insideWall,
      buildingCount: w.buildings.length,
      x: round(w.center[0], 1),
      y: round(w.center[1], 1),
    })),
    iconics: layout.iconics.map((ic) => ({
      id: ic.iconic.id,
      kind: ic.iconic.kind,
      kindLabel: ICONIC_KIND_NAMES[ic.iconic.kind],
      name: ic.iconic.name,
      notes: ic.iconic.notes,
      x: round(ic.x, 1),
      y: round(ic.y, 1),
      customPosition: ic.iconic.x !== undefined,
    })),
    pois: city.pois.map((p) => ({
      id: p.id,
      kind: p.kind,
      kindLabel: CITY_POI_KIND_NAMES[p.kind],
      name: p.name,
      notes: p.notes,
      x: round(p.x, 1),
      y: round(p.y, 1),
    })),
  }
}

const iconicSpecSchema = z
  .object({
    kind: z.enum(ICONIC_KINDS),
    name: z.string().max(TEXT_LIMITS.name).optional(),
    notes: z.string().max(TEXT_LIMITS.notes).optional(),
    x: z.number().min(40).max(960).optional(),
    y: z.number().min(40).max(960).optional(),
    rotation: z.number().min(-180).max(180).optional(),
  })
  .refine((v) => (v.x === undefined) === (v.y === undefined), {
    message: 'x e y devem ser informados juntos.',
  })

export function registerCityTools({ server, session, workdir, remote }: ToolContext): void {
  server.registerTool(
    'generate_city',
    {
      title: 'Gerar mapa de cidade',
      description:
        'Gera (ou regenera) o mapa urbano estilo Watabou para um marcador do mapa ativo, herdando automaticamente costa, rio, ângulos das estradas, bioma, porte e cultura de nomes, com suporte a Prédios Icônicos / Monumentos e POIs urbanos de RPG. Salvo dentro do World.cities[] (undoável via undo_redo).',
      inputSchema: {
        markerId: z.number().int().min(1).describe('ID do marcador no mapa ativo ao qual a cidade pertence.'),
        seed: z.string().min(1).max(CITY_LIMITS.seed).optional().describe('Seed opcional do traçado urbano.'),
        name: z.string().min(1).max(TEXT_LIMITS.name).optional().describe('Nome exibido no título do mapa da cidade.'),
        size: z.enum(CITY_SIZES).optional().describe('Porte da cidade: village, town, city, capital ou fort.'),
        culture: z.enum(NAME_CULTURES).optional().describe('Cultura de nomes para bairros, prédios icônicos e POIs.'),
        hasWall: z.boolean().optional().describe('Se true, cerca o núcleo urbano com muralha, torres e portões.'),
        hasCitadel: z.boolean().optional().describe('Se true, reserva um bairro/cidadela fortificada.'),
        hasCoast: z.boolean().optional().describe('Se true, adiciona linha costeira, cais, píeres e navios.'),
        coastAngleDeg: z.number().min(0).max(360).optional().describe('Direção do mar em graus (0=leste, 90=sul, 180=oeste, 270=norte).'),
        hasRiver: z.boolean().optional().describe('Se true, traça um rio serpenteante cortando a cidade com pontes.'),
        riverAngleDeg: z.number().min(0).max(360).optional().describe('Direção da correnteza do rio em graus.'),
        riverWidth: z.enum(CITY_RIVER_WIDTHS).optional().describe('Largura do rio: narrow, medium ou wide.'),
        density: z
          .number()
          .min(CITY_LIMITS.density[0])
          .max(CITY_LIMITS.density[1])
          .optional()
          .describe('Densidade urbana de prédios (0.4..1.4, padrão 1.0).'),
        iconics: z
          .array(z.union([z.enum(ICONIC_KINDS), iconicSpecSchema]))
          .max(CITY_LIMITS.iconics)
          .optional()
          .describe(
            `Lista opcional de prédios icônicos (${ICONIC_KINDS.join(', ')}); omita para seleção automática baseada no contexto.`,
          ),
      },
    },
    async (args) => {
      const world = session.requireWorld()
      const marker = world.markers.find((m) => m.id === args.markerId)
      if (!marker) throw new Error(`Marcador ${args.markerId} não encontrado no mapa ativo.`)

      const city = createCityForMarker(world, marker, {
        seed: args.seed,
        name: args.name,
        size: args.size,
        culture: args.culture,
        hasWall: args.hasWall,
        hasCitadel: args.hasCitadel,
        hasCoast: args.hasCoast,
        ...(args.coastAngleDeg !== undefined ? { coastAngle: (args.coastAngleDeg * Math.PI) / 180 } : {}),
        hasRiver: args.hasRiver,
        ...(args.riverAngleDeg !== undefined ? { riverAngle: (args.riverAngleDeg * Math.PI) / 180 } : {}),
        riverWidth: args.riverWidth,
        density: args.density,
        iconics: args.iconics,
      })

      session.edit((w) => upsertCity(w, city), {
        reason: 'generate_city',
        highlights: [{ kind: 'point', x: marker.x, y: marker.y, label: city.name }],
      })

      return jsonResult({ ok: true, city: summarizeCity(city) })
    },
  )

  server.registerTool(
    'get_city_info',
    {
      title: 'Consultar mapa de cidade',
      description:
        'Lista todas as cidades já geradas no mapa ativo (se markerId for omitido) ou retorna bairros, prédios icônicos, portões e POIs urbanos de uma cidade específica.',
      inputSchema: {
        markerId: z.number().int().min(1).optional().describe('ID do marcador da cidade. Omita para listar todas as cidades do mapa.'),
      },
    },
    async ({ markerId }) => {
      const world = session.requireWorld()
      if (markerId === undefined) {
        return jsonResult({
          ok: true,
          cities: (world.cities ?? []).map((c) => ({
            markerId: c.markerId,
            name: c.name,
            size: c.size,
            sizeLabel: CITY_SIZE_NAMES[c.size],
            iconicCount: c.iconics.length,
            poiCount: c.pois.length,
          })),
        })
      }
      const city = findCity(world, markerId)
      if (!city) throw new Error(`Nenhuma cidade gerada para o marcador ${markerId}. Use generate_city primeiro.`)
      return jsonResult({ ok: true, city: summarizeCity(city) })
    },
  )

  server.registerTool(
    'edit_city',
    {
      title: 'Editar mapa de cidade',
      description:
        'Edita parâmetros, Prédios Icônicos (adicionar/atualizar/remover/mover), POIs urbanos (adicionar/atualizar/remover/mover), nomes de bairros ou remove o mapa da cidade.',
      inputSchema: {
        markerId: z.number().int().min(1).describe('ID do marcador da cidade.'),
        action: z
          .enum([
            'patch_city',
            'add_iconic',
            'update_iconic',
            'remove_iconic',
            'add_poi',
            'update_poi',
            'remove_poi',
            'rename_district',
            'delete_city',
          ])
          .describe('Operação a executar na cidade.'),
        // patch_city fields
        name: z.string().max(TEXT_LIMITS.name).optional(),
        seed: z.string().min(1).max(CITY_LIMITS.seed).optional(),
        size: z.enum(CITY_SIZES).optional(),
        culture: z.enum(NAME_CULTURES).optional(),
        hasWall: z.boolean().optional(),
        hasCitadel: z.boolean().optional(),
        hasCoast: z.boolean().optional(),
        coastAngleDeg: z.number().min(0).max(360).optional(),
        hasRiver: z.boolean().optional(),
        riverAngleDeg: z.number().min(0).max(360).optional(),
        riverWidth: z.enum(CITY_RIVER_WIDTHS).optional(),
        density: z.number().min(CITY_LIMITS.density[0]).max(CITY_LIMITS.density[1]).optional(),
        // iconic / poi fields
        id: z.number().int().min(1).optional().describe('ID do prédio icônico ou POI (para update/remove).'),
        iconicKind: z.enum(ICONIC_KINDS).optional().describe('Tipo de prédio icônico.'),
        poiKind: z.enum(CITY_POI_KINDS).optional().describe('Tipo de POI urbano.'),
        notes: z.string().max(TEXT_LIMITS.notes).optional(),
        x: z.number().min(20).max(980).nullable().optional().describe('Posição X (0..1000); null devolve icônico ao auto-posicionamento.'),
        y: z.number().min(20).max(980).nullable().optional().describe('Posição Y (0..1000); null devolve icônico ao auto-posicionamento.'),
        rotation: z.number().min(-180).max(180).nullable().optional().describe('Rotação do prédio icônico em graus.'),
        // district rename
        wardId: z.string().min(1).max(40).optional().describe('ID do bairro (ex.: "ward-3", obtido via get_city_info).'),
      },
    },
    async (args) => {
      const world = session.requireWorld()
      const current = findCity(world, args.markerId)
      if (!current) throw new Error(`Nenhuma cidade gerada para o marcador ${args.markerId}.`)

      if (args.action === 'delete_city') {
        session.edit((w) => removeCity(w, args.markerId), { reason: 'edit_city:delete_city' })
        return jsonResult({ ok: true, deleted: true, markerId: args.markerId })
      }

      let next: CityRecord = current
      switch (args.action) {
        case 'patch_city':
          next = patchCityRecord(current, {
            name: args.name,
            seed: args.seed,
            size: args.size,
            culture: args.culture,
            hasWall: args.hasWall,
            hasCitadel: args.hasCitadel,
            hasCoast: args.hasCoast,
            ...(args.coastAngleDeg !== undefined ? { coastAngle: (args.coastAngleDeg * Math.PI) / 180 } : {}),
            hasRiver: args.hasRiver,
            ...(args.riverAngleDeg !== undefined ? { riverAngle: (args.riverAngleDeg * Math.PI) / 180 } : {}),
            riverWidth: args.riverWidth,
            density: args.density,
          })
          break
        case 'add_iconic': {
          if (!args.iconicKind) throw new Error('iconicKind é obrigatório para add_iconic.')
          const hasX = typeof args.x === 'number'
          const hasY = typeof args.y === 'number'
          if (hasX !== hasY) throw new Error('x e y devem ser informados juntos para add_iconic.')
          const res = addCityIconic(current, args.iconicKind, {
            name: args.name,
            notes: args.notes,
            ...(hasX && hasY ? { x: args.x as number, y: args.y as number } : {}),
            ...(typeof args.rotation === 'number' ? { rotation: args.rotation } : {}),
          })
          if (!res) throw new Error('Limite de prédios icônicos atingido.')
          next = relocateOverlappingAutoPois(res[0])
          break
        }
        case 'update_iconic': {
          if (!args.id) throw new Error('id é obrigatório para update_iconic.')
          const existingIconic = current.iconics.find((i) => i.id === args.id)
          if (!existingIconic) throw new Error(`Prédio icônico ${args.id} não encontrado.`)
          if (args.x !== null && args.y !== null) {
            const hasX = typeof args.x === 'number'
            const hasY = typeof args.y === 'number'
            if (hasX !== hasY && (existingIconic.x === undefined || existingIconic.y === undefined)) {
              throw new Error('x e y devem ser informados juntos ao posicionar um prédio icônico sem coordenadas.')
            }
          }
          const updated = patchCityIconic(current, args.id, {
            kind: args.iconicKind,
            name: args.name,
            notes: args.notes,
            x: args.x,
            y: args.y,
            rotation: args.rotation,
          })
          const shouldRelocate =
            args.x !== undefined || args.y !== undefined || args.iconicKind !== undefined || args.rotation !== undefined
          next = shouldRelocate ? relocateOverlappingAutoPois(updated) : updated
          break
        }
        case 'remove_iconic': {
          if (!args.id) throw new Error('id é obrigatório para remove_iconic.')
          if (!current.iconics.some((i) => i.id === args.id)) {
            throw new Error(`Prédio icônico ${args.id} não encontrado.`)
          }
          next = removeCityIconic(current, args.id)
          break
        }
        case 'add_poi': {
          if (!args.poiKind) throw new Error('poiKind é obrigatório para add_poi.')
          if (typeof args.x !== 'number' || typeof args.y !== 'number') {
            throw new Error('x e y numéricos são obrigatórios para add_poi.')
          }
          const res = addCityPoi(current, args.poiKind, args.x, args.y, { name: args.name, notes: args.notes })
          if (!res) throw new Error('Limite de POIs urbanos atingido.')
          next = res[0]
          break
        }
        case 'update_poi': {
          if (!args.id) throw new Error('id é obrigatório para update_poi.')
          if (!current.pois.some((p) => p.id === args.id)) {
            throw new Error(`POI urbano ${args.id} não encontrado.`)
          }
          next = patchCityPoi(current, args.id, {
            kind: args.poiKind,
            name: args.name,
            notes: args.notes,
            ...(typeof args.x === 'number' ? { x: args.x } : {}),
            ...(typeof args.y === 'number' ? { y: args.y } : {}),
          })
          break
        }
        case 'remove_poi': {
          if (!args.id) throw new Error('id é obrigatório para remove_poi.')
          if (!current.pois.some((p) => p.id === args.id)) {
            throw new Error(`POI urbano ${args.id} não encontrado.`)
          }
          next = removeCityPoi(current, args.id)
          break
        }
        case 'rename_district': {
          if (!args.wardId) throw new Error('wardId é obrigatório para rename_district.')
          next = renameCityDistrict(current, args.wardId, args.name ?? '')
          break
        }
      }

      session.edit((w) => upsertCity(w, next), { reason: `edit_city:${args.action}` })
      return jsonResult({ ok: true, city: summarizeCity(next) })
    },
  )

  server.registerTool(
    'render_city_preview',
    {
      title: 'Renderizar prévia do mapa de cidade',
      description:
        'Renderiza uma imagem PNG do mapa da cidade (em modo headless puro SVG + Resvg) para inspeção visual, e opcionalmente grava PNG, SVG vetorial ou JSON da cidade em disco no modo local.',
      inputSchema: {
        markerId: z.number().int().min(1).describe('ID do marcador da cidade.'),
        theme: z.enum(THEMES).optional().describe('Tema visual (padrão: tema atual do mapa).'),
        maxWidth: z.number().int().min(256).max(2048).optional().describe('Largura em pixels (padrão: 1024).'),
        showDistrictTints: z.boolean().optional().describe('Se true, exibe cores translúcidas por bairro.'),
        ...localOnly(remote, {
          outputPath: z
            .string()
            .min(1)
            .optional()
            .describe('Caminho opcional para salvar .png, .svg ou .json da cidade em disco.'),
        }),
      },
    },
    async (args) => {
      const world = session.requireWorld()
      const city = findCity(world, args.markerId)
      if (!city) throw new Error(`Nenhuma cidade gerada para o marcador ${args.markerId}.`)

      const theme = args.theme ?? world.settings.theme
      const layers = args.showDistrictTints ? { districts: true } : undefined
      const maxWidth = args.maxWidth ?? 1024
      const result = remote
        ? await renderCityHeadlessPngAsync(city, { theme, layers, maxWidth, systemFonts: false })
        : renderCityHeadlessPng(city, { theme, layers, maxWidth })

      let savedPath: string | undefined
      if (!remote && args.outputPath) {
        const resolved = resolveSafePath(args.outputPath, workdir)
        if (resolved.endsWith('.svg')) {
          const svg = renderCityHeadlessSvg(city, { theme, layers, maxWidth, embedFonts: true })
          await writeFileEnsuringDir(resolved, svg)
        } else if (resolved.endsWith('.json')) {
          await writeFileEnsuringDir(resolved, serializeStandaloneCity(city))
        } else {
          await writeFileEnsuringDir(resolved, result.png)
        }
        savedPath = resolved
      }

      return {
        content: [
          { type: 'image' as const, data: result.png.toString('base64'), mimeType: 'image/png' },
          {
            type: 'text' as const,
            text: JSON.stringify({
              ok: true,
              markerId: city.markerId,
              name: city.name,
              width: result.width,
              height: result.height,
              ...(savedPath ? { savedPath } : {}),
            }),
          },
        ],
      }
    },
  )
}
