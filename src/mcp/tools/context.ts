// Shared dependency context passed to every MCP tool, resource, and prompt registration module.
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { LiveBridge } from '../liveBridge'
import type { MapSession } from '../session'

export interface ToolContext {
  server: McpServer
  session: MapSession
  liveBridge: LiveBridge
  /** Optional directory jail for file operations (defaults to process.env.MAP_MCP_WORKDIR). */
  workdir?: string
  /** Modo hospedado (público): sem acesso a disco, limites mais baixos e live-preview anexado ao servidor HTTP. */
  remote?: boolean
}
