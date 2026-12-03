// Live-preview control MCP tool: live_preview.
import { z } from 'zod'
import type { ToolContext } from './context'
import { jsonResult } from './shared'

export function registerLiveTools({ server, liveBridge }: ToolContext): void {
  server.registerTool(
    'live_preview',
    {
      title: 'Controlar live-preview no navegador',
      description:
        'Inicia, para ou consulta o servidor local de live-preview (127.0.0.1) para sincronização bidirecional em tempo real com o editor web no navegador. ' +
        'Uma aba já aberta no link padrão (`http://localhost:5173`) conecta automaticamente sem precisar abrir outra aba nem passar token na URL; só peça para o usuário abrir `http://localhost:5173` se `alreadyOpenTabConnected` for false.',
      inputSchema: {
        action: z.enum(['start', 'stop', 'status']).describe('Ação no canal de live-preview.'),
        port: z.number().int().min(0).max(65535).optional().describe('Porta local opcional em 127.0.0.1 (padrão: 4175; 0 escolhe porta livre).'),
        appUrl: z.string().url().optional().describe('URL do editor web (padrão: http://localhost:5173).'),
      },
    },
    async ({ action, port, appUrl }) => {
      if (action === 'start') {
        await liveBridge.start({
          port,
          appUrl,
          token: process.env.MAP_MCP_LIVE_TOKEN,
        })
        // Dá tempo curto para uma aba já aberta em localhost conectar automaticamente (pula em port: 0 de testes).
        if (port !== 0 && liveBridge.status().clients === 0) {
          await liveBridge.waitForClient(2500)
        }
        const status = liveBridge.status()
        const alreadyOpenTabConnected = status.clients > 0
        return jsonResult({
          ok: true,
          ...status,
          alreadyOpenTabConnected,
          note: alreadyOpenTabConnected
            ? `Conectado automaticamente à aba já aberta em ${status.appUrl}. Pode editar direto sem abrir outro link.`
            : `Nenhuma aba aberta detectada ainda. Abra o link padrão ${status.appUrl} (conecta automaticamente).`,
        })
      }
      if (action === 'stop') {
        await liveBridge.stop()
        return jsonResult({ ok: true, ...liveBridge.status(), alreadyOpenTabConnected: false })
      }
      const status = liveBridge.status()
      return jsonResult({ ok: true, ...status, alreadyOpenTabConnected: status.clients > 0 })
    },
  )
}
