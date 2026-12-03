// MCP server composition root: creates session, live bridge, and wires all tools, resources, and prompts.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { LiveBridge } from './liveBridge'
import { registerPrompts } from './prompts'
import { registerResources } from './resources'
import { MapSession } from './session'
import { registerAuditLayout } from './tools/auditLayout'
import type { ToolContext } from './tools/context'
import { registerEditorView } from './tools/editorView'
import { registerIcons } from './tools/icons'
import { registerImportSvg } from './tools/importSvg'
import { registerItemTools } from './tools/items'
import { registerKingdomTools } from './tools/kingdoms'
import { registerLifecycleTools } from './tools/lifecycle'
import { registerLiveTools } from './tools/live'
import { registerMeasureRoute } from './tools/measureRoute'
import { registerQueryTools } from './tools/query'
import { registerQueryPlaces } from './tools/queryPlaces'
import { registerRenderTools } from './tools/render'
import { registerRiverTools } from './tools/rivers'
import { registerRouteTools } from './tools/routes'
import { registerSculptTools } from './tools/sculpt'
import { registerSettingsTools } from './tools/settings'

export interface CreateServerOptions {
  session?: MapSession
  liveBridge?: LiveBridge
  /** Optional directory jail for load/save/export paths (defaults to process.env.MAP_MCP_WORKDIR). */
  workdir?: string
}

export function createMapMcpServer(options: CreateServerOptions = {}): { server: McpServer; session: MapSession; liveBridge: LiveBridge } {
  const session = options.session ?? new MapSession()
  const liveBridge = options.liveBridge ?? new LiveBridge(session)
  const workdir = options.workdir ?? process.env.MAP_MCP_WORKDIR

  const server = new McpServer({
    name: 'fantasy-map-creator',
    version: '0.2.0',
  })

  const ctx: ToolContext = { server, session, liveBridge, workdir }

  registerLifecycleTools(ctx)
  registerQueryTools(ctx)
  registerQueryPlaces(ctx)
  registerMeasureRoute(ctx)
  registerAuditLayout(ctx)
  registerSculptTools(ctx)
  registerKingdomTools(ctx)
  registerItemTools(ctx)
  registerIcons(ctx)
  registerImportSvg(ctx)
  registerRouteTools(ctx)
  registerRiverTools(ctx)
  registerSettingsTools(ctx)
  registerRenderTools(ctx)
  registerLiveTools(ctx)
  registerEditorView(ctx)
  registerResources(ctx)
  registerPrompts(ctx)

  return { server, session, liveBridge }
}
