// Read-only cartographic layout audit MCP tool: audit_layout.
import { z } from 'zod'
import { AUDIT_CHECKS, auditLayout } from '../../core/audit'
import type { ToolContext } from './context'
import { jsonResult } from './shared'

export function registerAuditLayout({ server, session }: ToolContext): void {
  server.registerTool(
    'audit_layout',
    {
      title: 'Auditar layout do mapa',
      description:
        'Executa checagens determinísticas de coerência geográfica e cartográfica no mapa ativo: ' +
        'marcadores em água, portos afastados da costa, sobreposição de rótulos, rótulos sobre bússola/escala e consistência de capitais e reinos.',
      inputSchema: {
        checks: z
          .array(z.enum(AUDIT_CHECKS))
          .min(1)
          .optional()
          .describe(`Subconjunto de checagens a executar (padrão: todas — ${AUDIT_CHECKS.join(', ')}).`),
        maxIssues: z
          .number()
          .int()
          .min(1)
          .max(500)
          .optional()
          .describe('Quantidade máxima de ocorrências retornadas em `issues` (padrão: 100).'),
        portMaxDist: z
          .number()
          .positive()
          .optional()
          .describe('Distância máxima tolerada entre um porto e a água navegável antes de emitir aviso (em unidades do mapa).'),
      },
    },
    async (args) => {
      const world = session.requireWorld()
      return jsonResult({ ok: true, ...auditLayout(world, args) })
    },
  )
}
