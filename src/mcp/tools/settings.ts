// Map settings MCP tool: update_settings.
import { z } from 'zod'
import { CORNERS, GRID_TYPES, patchSettings, SETTINGS_LIMITS, THEMES } from '../../core/settings'
import type { ToolContext } from './context'
import { jsonResult } from './shared'

export function registerSettingsTools({ server, session }: ToolContext): void {
  server.registerTool(
    'update_settings',
    {
      title: 'Atualizar configurações do mapa',
      description:
        'Altera título na moldura, tema visual (parchment, nautical, dark, political, print), tipo e tamanho da grade (hex/square), escala em km/unidade e posição da bússola e barra de escala.',
      inputSchema: {
        title: z.string().max(SETTINGS_LIMITS.title).optional(),
        theme: z
          .enum(THEMES)
          .optional()
          .describe('Tema visual do mapa: parchment (pergaminho, padrão), nautical (carta náutica), dark (sombrio), political (atlas político) ou print (preto e branco).'),
        gridType: z.enum(GRID_TYPES).optional(),
        gridKm: z.number().min(SETTINGS_LIMITS.gridKm[0]).max(SETTINGS_LIMITS.gridKm[1]).optional(),
        kmPerUnit: z.number().min(SETTINGS_LIMITS.kmPerUnit[0]).max(SETTINGS_LIMITS.kmPerUnit[1]).optional(),
        scaleCorner: z.enum(CORNERS).optional(),
        compassCorner: z.enum(CORNERS).optional(),
      },
    },
    async (args) => {
      const { world, changed } = session.edit((w) => patchSettings(w, args), { reason: 'update_settings' })
      return jsonResult({ ok: true, changed, settings: world.settings })
    },
  )
}
