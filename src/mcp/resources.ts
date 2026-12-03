// MCP resources exposing read-only views of the active world (`world://summary`, `world://gazetteer.md`).
import { generateGazetteer } from '../core/gazetteer'
import { inspectWorld } from './spatial'
import type { ToolContext } from './tools/context'

const NO_WORLD_GAZETTEER = '# Nenhum mapa ativo\n\nUse `generate_world` ou `load_world` para iniciar um mapa.\n'

export function registerResources({ server, session }: ToolContext): void {
  server.registerResource(
    'world-summary',
    'world://summary',
    {
      title: 'Resumo do mapa ativo',
      description: 'Resumo estruturado em JSON do estado atual da sessão e do mapa ativo (dimensões, biomas, reinos, rios, marcadores, rótulos e rotas).',
      mimeType: 'application/json',
    },
    async (uri) => {
      const world = session.world
      const payload = world
        ? { hasWorld: true, status: session.status(), rev: session.rev, summary: inspectWorld(world) }
        : { hasWorld: false, status: session.status() }
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify(payload),
          },
        ],
      }
    },
  )

  server.registerResource(
    'world-gazetteer',
    'world://gazetteer.md',
    {
      title: 'Gazetteer do mapa (Markdown)',
      description: 'Gazetteer completo em Markdown com reinos, lugares, notas de lore, geografia e tabela de tempos de viagem do mapa ativo.',
      mimeType: 'text/markdown',
    },
    async (uri) => {
      const world = session.world
      const text = world ? generateGazetteer(world) : NO_WORLD_GAZETTEER
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'text/markdown',
            text,
          },
        ],
      }
    },
  )
}
