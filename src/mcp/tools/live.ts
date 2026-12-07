// Live-preview control MCP tool: live_preview.
import { z } from 'zod'
import type { ToolContext } from './context'
import { jsonResult } from './shared'

export function registerLiveTools({ server, liveBridge, remote }: ToolContext): void {
  if (remote) {
    // Hospedado: o bridge já nasce anexado ao servidor HTTP; não há porta, takeover nem parada.
    server.registerTool(
      'live_preview',
      {
        title: 'Link do live-preview no navegador',
        description:
          'Retorna o link (`connectUrl`) que conecta o editor web a este mapa em tempo real (sincronização bidirecional). ' +
          'Peça para o usuário abrir `connectUrl` no navegador; `clients` indica quantas abas já estão conectadas.',
        inputSchema: {
          action: z.enum(['start', 'status']).optional().describe('Ambas retornam o link e o estado atual.'),
        },
      },
      async () => {
        const { connectUrl, clients } = liveBridge.status()
        return jsonResult({
          ok: true,
          connectUrl,
          clients,
          alreadyOpenTabConnected: clients > 0,
          note: clients > 0 ? 'Editor já conectado a este mapa.' : 'Abra `connectUrl` no navegador para ver e editar o mapa ao vivo.',
        })
      },
    )
    return
  }

  server.registerTool(
    'live_preview',
    {
      title: 'Controlar live-preview no navegador',
      description:
        'Inicia, para ou consulta o servidor local de live-preview (127.0.0.1) para sincronização bidirecional em tempo real com o editor web no navegador. ' +
        'Uma aba já aberta no link padrão (`http://localhost:5173`) conecta automaticamente sem precisar abrir outra aba nem passar token na URL; só peça para o usuário abrir `http://localhost:5173` se `alreadyOpenTabConnected` for false. ' +
        'Se a porta estiver em uso, `start` falha sem iniciar nada: informe o usuário e só use `takeover: true` com a confirmação dele.',
      inputSchema: {
        action: z.enum(['start', 'stop', 'status']).describe('Ação no canal de live-preview.'),
        port: z.number().int().min(0).max(65535).optional().describe('Porta local opcional em 127.0.0.1 (padrão: 4175; 0 escolhe porta livre).'),
        takeover: z.boolean().optional().describe('Se a porta estiver com outra instância do fantasy-map-creator, pede que ela libere e assume a porta.'),
        appUrl: z.string().url().optional().describe('URL do editor web (padrão: http://localhost:5173).'),
      },
    },
    async ({ action, port, takeover, appUrl }) => {
      if (action === 'start') {
        await liveBridge.start({
          port,
          takeover,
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
            : `Nenhuma aba aberta detectada ainda. Abra o link padrão ${status.appUrl} (conecta automaticamente). Se uma aba já estiver conectada a outra instância, troque pelo menu MCP do editor (porta ${status.port}) ou abra \`connectUrl\`.`,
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
