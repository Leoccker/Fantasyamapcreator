// MCP server composition root: creates session, live bridge, and wires all tools, resources, and prompts.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { LiveBridge } from './liveBridge'
import { registerPrompts } from './prompts'
import { registerResources } from './resources'
import { MapSession } from './session'
import { registerAuditLayout } from './tools/auditLayout'
import { registerCityTools } from './tools/city'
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
import { registerSubmapTool } from './tools/submap'

/** Ferramentas de CPU pesada: no modo hospedado rodam uma por vez na fila global do processo. */
const HEAVY_TOOLS = new Set([
  'create_submap',
  'generate_city',
  'generate_world',
  'import_svg_outline',
  'regenerate_kingdoms',
  'regenerate_places',
  'render_city_preview',
  'render_preview',
])

export interface RemoteOptions {
  /** Origem pública do editor (ex.: https://fablemap.app). */
  publicUrl: string
  /** Prefixo do live-preview desta sessão (ex.: /mcp-live/<chave>). */
  mount: string
  /** Token do live-preview de uma sessão restaurada; ausente = novo. */
  token?: string
  /** Fila global de operações pesadas, compartilhada por todas as sessões. */
  run<T>(fn: () => Promise<T>): Promise<T>
  /** Limite de taxa: false recusa a chamada de ferramenta. */
  allowCall(): boolean
  historyLimit?: number
  /** Máximo de mapas (raiz + submapas) por sessão. */
  maxMaps?: number
}

export interface CreateServerOptions {
  session?: MapSession
  liveBridge?: LiveBridge
  /** Optional directory jail for load/save/export paths (defaults to process.env.MAP_MCP_WORKDIR). */
  workdir?: string
  /** Modo hospedado para visitantes anônimos (ver src/mcp/http.ts). */
  remote?: RemoteOptions
}

export function createMapMcpServer(options: CreateServerOptions = {}): { server: McpServer; session: MapSession; liveBridge: LiveBridge } {
  const { remote } = options
  const session = options.session ?? new MapSession(remote?.historyLimit, remote?.maxMaps)
  const liveBridge = options.liveBridge ?? new LiveBridge(session)
  const workdir = remote ? undefined : (options.workdir ?? process.env.MAP_MCP_WORKDIR)
  if (remote) liveBridge.attach({ mount: remote.mount, appUrl: remote.publicUrl, token: remote.token })

  const server = new McpServer({
    name: 'fantasy-map-creator',
    version: '0.2.0',
  })

  if (remote) {
    // Envolve todo registerTool: limite de taxa por chamada e fila para as pesadas, sem editar cada ferramenta.
    const register = server.registerTool.bind(server) as (name: string, config: unknown, cb: (...args: unknown[]) => unknown) => unknown
    server.registerTool = ((name: string, config: unknown, cb: (...args: unknown[]) => unknown) =>
      register(name, config, async (...args: unknown[]) => {
        if (!remote.allowCall()) throw new Error('Limite de chamadas por minuto excedido; aguarde um pouco e tente de novo.')
        return HEAVY_TOOLS.has(name) ? remote.run(async () => cb(...args)) : cb(...args)
      })) as typeof server.registerTool
  }

  const ctx: ToolContext = { server, session, liveBridge, workdir, remote: !!remote }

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
  registerSubmapTool(ctx)
  registerCityTools(ctx)
  registerRenderTools(ctx)
  registerLiveTools(ctx)
  registerEditorView(ctx)
  registerResources(ctx)
  registerPrompts(ctx)

  return { server, session, liveBridge }
}
