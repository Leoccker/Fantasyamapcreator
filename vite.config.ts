import react from '@vitejs/plugin-react'
import type { Plugin, ViteDevServer, PreviewServer } from 'vite'
import { defineConfig } from 'vitest/config'
import { listInstances } from './src/mcp/liveRegistry.ts'

/** Expõe os bridges MCP locais no mesmo origin (`/__mcp_live`) para abas já abertas conectarem sem abrir outro link. */
function mcpLiveDiscoveryPlugin(): Plugin {
  const attach = (server: ViteDevServer | PreviewServer) => {
    server.middlewares.use('/__mcp_live', (_req, res) => {
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.setHeader('Cache-Control', 'no-store')
      const instances = listInstances().map(({ url, port, token, pid, startedAt }) => ({ url, port, token, pid, startedAt }))
      const main = instances[0] // a instância iniciada por último
      res.end(JSON.stringify(main ? { running: true, url: main.url, token: main.token, instances } : { running: false, instances }))
    })
  }
  return {
    name: 'fmc-mcp-live-discovery',
    configureServer: attach,
    configurePreviewServer: attach,
  }
}

export default defineConfig({
  plugins: [react(), mcpLiveDiscoveryPlugin()],
  // contas (opcional): `npm run accounts:start`; sem ele, /api falha e o editor segue sem conta
  server: { proxy: { '/api/': 'http://127.0.0.1:8788' } },
  // gerar mundos grandes passa dos 5 s padrão numa máquina ocupada ou no CI
  test: { environment: 'node', testTimeout: 30_000 },
})
