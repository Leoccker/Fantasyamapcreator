import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import react from '@vitejs/plugin-react'
import type { Plugin, ViteDevServer, PreviewServer } from 'vite'
import { defineConfig } from 'vitest/config'

const LIVE_DISCOVERY_FILE = path.join(os.tmpdir(), 'fantasy-map-creator-live.json')

/** Expõe o bridge MCP local no mesmo origin (`/__mcp_live`) para abas já abertas conectarem sem abrir outro link. */
function mcpLiveDiscoveryPlugin(): Plugin {
  const attach = (server: ViteDevServer | PreviewServer) => {
    server.middlewares.use('/__mcp_live', (_req, res) => {
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.setHeader('Cache-Control', 'no-store')
      try {
        const raw = JSON.parse(fs.readFileSync(LIVE_DISCOVERY_FILE, 'utf8')) as { url?: string; token?: string; pid?: number }
        if (raw.url && raw.token && typeof raw.pid === 'number') {
          process.kill(raw.pid, 0) // valida se o processo do servidor MCP ainda está vivo
          res.end(JSON.stringify({ running: true, url: raw.url, token: raw.token }))
          return
        }
      } catch {
        // sem servidor MCP ativo ou arquivo obsoleto
      }
      res.end(JSON.stringify({ running: false }))
    })
  }
  return {
    name: 'fmc-mcp-live-discovery',
    configureServer: attach,
    configurePreviewServer: attach,
  }
}

export default defineConfig({ plugins: [react(), mcpLiveDiscoveryPlugin()], test: { environment: 'node' } })
