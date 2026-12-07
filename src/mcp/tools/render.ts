// Headless preview rendering MCP tool: render_preview.
import { z } from 'zod'
import { DEFAULT_LAYERS, type Layers } from '../../render/draw'
import { framePad } from '../../render/view'
import { resolveViewBox } from '../renderCrop'
import { renderWorldPng, renderWorldPngAsync, renderWorldSvg, type PngResult } from '../renderHeadless'
import { resolveSafePath } from '../session'
import type { ToolContext } from './context'
import { boundsSchema, layersShape, localOnly, writeFileEnsuringDir } from './shared'

export function registerRenderTools({ server, session, workdir, remote }: ToolContext): void {
  const maxWidthLimit = remote ? 2048 : 4096
  server.registerTool(
    'render_preview',
    {
      title: 'Renderizar prévia visual (PNG / SVG)',
      description:
        'Renderiza o mapa atual (ou um recorte/reino específico) para visualização direta (retorna imagem PNG para você inspecionar o layout, sobreposições e estética) ' +
        (remote ? '' : 'e opcionalmente exporta o arquivo PNG ou SVG em disco.'),
      inputSchema: {
        layers: z.object(layersShape).optional().describe(`Camadas opcionais para ligar/desligar (padrão: ${JSON.stringify(DEFAULT_LAYERS)}).`),
        maxWidth: z.number().int().min(256).max(maxWidthLimit).optional().describe('Largura máxima do PNG em pixels (padrão: 1024).'),
        crop: boundsSchema
          .optional()
          .describe('Recorte retangular opcional em coordenadas do mapa ({ minX, maxX, minY, maxY }). Mutuamente exclusivo com focusKingdomId.'),
        focusKingdomId: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe('ID de reino para enquadrar automaticamente o território. Mutuamente exclusivo com crop.'),
        margin: z
          .number()
          .min(0)
          .max(0.5)
          .optional()
          .describe('Margem relativa ao redor do reino focado com focusKingdomId (0..0.5, padrão: 0.08).'),
        ...localOnly(remote, {
          outputPath: z.string().min(1).optional().describe('Caminho opcional para salvar a imagem (.png ou .svg).'),
        }),
        returnImage: z.boolean().optional().describe('Se true (padrão), inclui a imagem PNG na resposta para inspeção visual.'),
      },
    },
    async (args) => {
      const world = session.requireWorld()
      const layers = args.layers as Partial<Layers> | undefined
      const mergedLayers: Layers = { ...DEFAULT_LAYERS, ...layers }
      const pad = framePad(world, mergedLayers.frame)
      const { viewBox, cropped } = resolveViewBox(world, pad, {
        crop: args.crop,
        focusKingdomId: args.focusKingdomId,
        margin: args.margin,
      })
      const renderOpts = {
        layers,
        maxWidth: args.maxWidth,
        crop: args.crop,
        focusKingdomId: args.focusKingdomId,
        margin: args.margin,
      }

      const returnImage = args.returnImage ?? true
      let savedPath: string | null = null
      let savedFormat: 'svg' | 'png' | null = null
      let pngResult: PngResult | null = null

      if (args.outputPath) {
        savedPath = resolveSafePath(args.outputPath, workdir)
        if (savedPath.toLowerCase().endsWith('.svg')) {
          const svg = renderWorldSvg(world, { ...renderOpts, embedFonts: true })
          await writeFileEnsuringDir(savedPath, svg)
          savedFormat = 'svg'
        } else {
          pngResult = renderWorldPng(world, renderOpts)
          await writeFileEnsuringDir(savedPath, pngResult.png)
          savedFormat = 'png'
        }
      }

      if (returnImage && !pngResult) {
        // Hospedado: rasteriza fora do event loop e sem varrer as fontes do sistema.
        pngResult = remote ? await renderWorldPngAsync(world, { ...renderOpts, systemFonts: false }) : renderWorldPng(world, renderOpts)
      }

      const iconById = new Map(world.icons.map((ic) => [ic.id, ic]))
      const webpCount = world.markers.filter(
        (m) => m.icon !== undefined && iconById.get(m.icon)?.src.startsWith('data:image/webp'),
      ).length
      const warnings =
        webpCount > 0
          ? [
              `${webpCount} marcador(es) usam ícone customizado WebP (data:image/webp), que pode não ser renderizado pelo rasterizador PNG headless; prefira PNG.`,
            ]
          : []

      const content: (
        | { type: 'text'; text: string }
        | { type: 'image'; data: string; mimeType: string }
      )[] = [
        {
          type: 'text',
          text: JSON.stringify(
            {
              ok: true,
              width: pngResult?.width ?? (cropped ? Math.round(viewBox.w) : world.width),
              height: pngResult?.height ?? (cropped ? Math.round(viewBox.h) : world.height),
              ...(cropped ? { viewBox: pngResult?.viewBox ?? viewBox } : {}),
              savedPath,
              savedFormat,
              ...(warnings.length > 0 ? { warnings } : {}),
            },
            null,
            2,
          ),
        },
      ]

      if (returnImage && pngResult) {
        content.push({
          type: 'image',
          data: pngResult.png.toString('base64'),
          mimeType: 'image/png',
        })
      }

      return { content }
    },
  )
}
