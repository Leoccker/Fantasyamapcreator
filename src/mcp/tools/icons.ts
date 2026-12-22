// MCP tool for managing custom marker icons: manage_icons.
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { ICON_LIMITS, type CustomIcon } from '../../core/icons'
import { addIcon, removeIcon } from '../../core/items'
import { TEXT_LIMITS } from '../../core/world'
import { MAX_ICON_BYTES, normalizeIconToPng } from '../iconNormalize'
import { resolveSafePath } from '../session'
import type { ToolContext } from './context'
import { jsonResult, localOnly } from './shared'

function decodeBase64Src(src: string): Buffer {
  const trimmed = src.trim()
  let b64 = trimmed
  if (/^data:/i.test(trimmed)) {
    const m = /^data:image\/[a-z0-9.+-]+;base64,([A-Za-z0-9+/=\s]+)$/i.exec(trimmed)
    if (!m) {
      throw new Error('Data URL inválida em `src`. Use `data:image/<tipo>;base64,...` ou base64 puro.')
    }
    b64 = m[1]
  }
  const clean = b64.replace(/\s+/g, '')
  if (!clean || !/^[A-Za-z0-9+/]*={0,2}$/.test(clean) || clean.length % 4 === 1) {
    throw new Error('Base64 inválido em `src`.')
  }
  if (Math.floor((clean.length * 3) / 4) > MAX_ICON_BYTES) {
    throw new Error('Ícone grande demais (máx. 5 MB).')
  }
  return Buffer.from(clean, 'base64')
}

export function registerIcons({ server, session, workdir, remote }: ToolContext): void {
  server.registerTool(
    'manage_icons',
    {
      title: 'Gerenciar ícones customizados',
      description:
        'Lista, adiciona ou remove ícones customizados de marcadores (normalizados para PNG 64x64). ' +
        `Em \`add\`, aceita PNG, JPEG ou GIF via ${remote ? '' : '`filePath` ou '}\`src\` (base64 puro ou data URL). ` +
        `Limite: ${ICON_LIMITS.count} ícones por mapa.`,
      inputSchema: {
        action: z.enum(['list', 'add', 'remove']).describe('Ação a executar sobre o catálogo de ícones customizados.'),
        id: z.number().int().min(1).optional().describe('ID do ícone customizado (obrigatório em `remove`).'),
        name: z.string().max(TEXT_LIMITS.name).optional().describe('Nome do ícone (usado em `add`).'),
        ...localOnly(remote, {
          filePath: z.string().min(1).optional().describe('Caminho de imagem PNG/JPEG/GIF no workspace (alternativa a `src` em `add`).'),
        }),
        src: z
          .string()
          .min(1)
          .max(7_000_000) // ~5 MB decodificados em base64
          .optional()
          .describe(
            `Imagem em base64 puro ou data URL \`data:image/...;base64,...\`${remote ? ' (usado em `add`).' : ' (alternativa a `filePath` em `add`).'}`,
          ),
      },
    },
    async (args) => {
      if (args.action === 'list') {
        const w = session.requireWorld()
        return jsonResult({
          ok: true,
          count: w.icons.length,
          limit: ICON_LIMITS.count,
          icons: w.icons.map((ic) => ({
            id: ic.id,
            name: ic.name,
            bytes: ic.src.length,
            usedBy: w.markers.filter((m) => m.icon === ic.id).map((m) => m.id),
          })),
        })
      }

      if (args.action === 'add') {
        const current = session.requireWorld()
        const mapId = session.mapId! // o editor pode tirar o agente deste mapa durante a leitura
        if (current.icons.length >= ICON_LIMITS.count) {
          throw new Error(`O mapa já atingiu o limite máximo de ${ICON_LIMITS.count} ícones customizados.`)
        }

        const hasFile = args.filePath !== undefined
        const hasSrc = args.src !== undefined
        if (hasFile === hasSrc) {
          throw new Error(remote ? 'Em `add`, informe a imagem em `src`.' : 'Em `add`, informe exatamente um de `filePath` ou `src`.')
        }

        let bytes: Buffer
        let defaultName = 'Ícone'
        if (args.filePath !== undefined) {
          const resolved = resolveSafePath(args.filePath, workdir)
          const info = await stat(resolved)
          if (info.size > MAX_ICON_BYTES) {
            throw new Error('Ícone grande demais (máx. 5 MB).')
          }
          bytes = await readFile(resolved)
          defaultName = path.basename(resolved, path.extname(resolved)) || 'Ícone'
        } else {
          bytes = decodeBase64Src(args.src!)
        }

        const pngSrc = normalizeIconToPng(bytes)
        const iconName = args.name ?? defaultName
        let created: CustomIcon | undefined
        const { world } = session.edit(
          (w) => {
            if (w.icons.length >= ICON_LIMITS.count) {
              throw new Error(`O mapa já atingiu o limite máximo de ${ICON_LIMITS.count} ícones customizados.`)
            }
            const added = addIcon(w, iconName, pngSrc)
            if (!added) {
              throw new Error('Não foi possível adicionar o ícone: imagem inválida ou acima do limite permitido.')
            }
            const [next, id] = added
            created = next.icons.find((ic) => ic.id === id)
            return next
          },
          { reason: 'manage_icons', mapId },
        )

        return jsonResult({
          ok: true,
          action: 'add',
          icon: created ? { id: created.id, name: created.name, bytes: created.src.length } : null,
          count: world.icons.length,
          limit: ICON_LIMITS.count,
        })
      }

      // action === 'remove'
      if (args.id === undefined) {
        throw new Error('Em `remove`, informe o `id` do ícone customizado.')
      }
      const targetId = args.id
      let affectedMarkers = 0
      const { world } = session.edit(
        (w) => {
          if (!w.icons.some((ic) => ic.id === targetId)) {
            throw new Error(`Ícone id=${targetId} não encontrado.`)
          }
          affectedMarkers = w.markers.filter((m) => m.icon === targetId).length
          return removeIcon(w, targetId)
        },
        { reason: 'manage_icons' },
      )

      return jsonResult({
        ok: true,
        action: 'remove',
        id: targetId,
        affectedMarkers,
        count: world.icons.length,
        limit: ICON_LIMITS.count,
      })
    },
  )
}
