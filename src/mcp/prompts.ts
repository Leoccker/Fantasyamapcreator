// MCP worldbuilding and layout-polishing prompts for Fantasy Map Creator.
import { z } from 'zod'
import type { ToolContext } from './tools/context'

const DENSITY_GUIDE: Record<'low' | 'normal' | 'high', string> = {
  low: 'baixa (cerca de 3 a 5 novos locais marcantes, bem espaçados)',
  normal: 'normal (cerca de 6 a 10 novos locais equilibrando povoados, fortificações, pontos sagrados e perigos)',
  high: 'alta (cerca de 12 a 18 novos locais cobrindo costas, rios, fronteiras, interior e ermos)',
}

export function registerPrompts({ server }: ToolContext): void {
  server.registerPrompt(
    'populate_kingdom',
    {
      title: 'Popular reino com lugares e lore',
      description:
        'Guia passo a passo para povoar um reino com assentamentos, fortificações, pontos sagrados e perigos geograficamente coerentes, notas ricas e auditoria de layout.',
      argsSchema: {
        kingdomId: z.string().regex(/^\d+$/).describe('ID numérico do reino a popular (ex.: "1").'),
        density: z.enum(['low', 'normal', 'high']).optional().describe('Densidade de novos locais: low, normal (padrão) ou high.'),
        style: z.string().optional().describe('Estilo ou tema narrativo opcional (ex.: "fantasia sombria", "império mercantil costeiro").'),
      },
    },
    async ({ kingdomId, density, style }) => {
      const id = Number(kingdomId)
      const chosenDensity = density ?? 'normal'
      const styleLine = style?.trim() ? `- **Estilo/tema desejado:** ${style.trim()}\n` : ''
      const text = [
        `Popule o reino de ID ${id} no mapa ativo com lugares geograficamente coerentes e notas ricas de RPG.`,
        '',
        `- **Reino alvo:** \`kingdomId = ${id}\``,
        `- **Densidade:** ${DENSITY_GUIDE[chosenDensity]}`,
        ...(styleLine ? [styleLine.trimEnd()] : []),
        '',
        'Siga este fluxo:',
        `1. **Levantamento inicial:** Leia o resumo do mundo (\`world://summary\` ou \`inspect_world\`) para conhecer a cultura, biomas, acesso ao mar e vizinhos do reino ${id}. Depois chame \`query_places({ kingdomId: ${id} })\` para listar os marcadores e rótulos já existentes e evitar duplicatas ou nomes repetidos.`,
        `2. **Escolha de coordenadas coerentes:** Use \`find_locations\` filtrando por \`kingdomId: ${id}\` e \`minDistanceFromMarkers\` adequado para achar pontos ideais:`,
        '   - `terrain: "coast"` ou `"river_mouth"` para portos (`port`) e cidades portuárias (`city`/`town`);',
        '   - `terrain: "river"` para pontes (`bridge`), vilas ribeirinhas (`village`/`town`) e tavernas de travessia (`tavern`);',
        '   - `terrain: "mountain"` para minas (`mine`), fortes (`fort`), covis (`dragon_lair`) ou cavernas (`cave`);',
        '   - `borderOfKingdoms` (com reinos vizinhos) para torres de vigia (`watchtower`), portões (`gate`) e castelos (`castle`);',
        '   - `terrain: "land"` em florestas/ermos para santuários (`shrine`), templos (`temple`), ruínas (`ruin`) e masmorras (`dungeon`).',
        '3. **Criação em lote com lore rico:** Chame `manage_markers` (`action: "add"`) em lotes, fornecendo nomes coerentes com a cultura do reino e `notes` ricos (2 a 4 frases com papel geográfico/econômico, facções locais, tensões ou ganchos de aventura).',
        '4. **Auditoria de layout:** Execute `audit_layout` ao final para detectar marcadores na água, portos longe da costa, rótulos sobrepostos ou conflitos com bússola/escala e problemas de capitais; depois use `render_preview` com `focusKingdomId` para conferir visualmente o espaçamento e evitar aglomerações de marcadores.',
      ].join('\n')

      return {
        description: `Plano para popular o reino ${id} (densidade ${chosenDensity}).`,
        messages: [{ role: 'user', content: { type: 'text', text } }],
      }
    },
  )

  server.registerPrompt(
    'enrich_lore',
    {
      title: 'Enriquecer lore de lugares sem notas',
      description:
        'Guia passo a passo para encontrar locais sem notas (`hasNotes: false`), absorver o contexto do gazetteer e preencher `notes` em lotes via `manage_markers`.',
      argsSchema: {
        kingdomId: z.string().regex(/^\d+$/).optional().describe('ID numérico opcional do reino para restringir o trabalho.'),
        tone: z.string().optional().describe('Tom narrativo opcional (ex.: "épico", "sombrio", "político", "misterioso").'),
      },
    },
    async ({ kingdomId, tone }) => {
      const scopeQuery = kingdomId
        ? `query_places({ hasNotes: false, kingdomId: ${Number(kingdomId)} })`
        : 'query_places({ hasNotes: false })'
      const scopeDesc = kingdomId ? `do reino de ID ${Number(kingdomId)}` : 'de todo o mapa ativo'
      const toneLine = tone?.trim() ? `- **Tom narrativo:** ${tone.trim()}` : '- **Tom narrativo:** fantasia evocativa e útil para sessões de RPG (equilibrando história, geografia e ganchos).'

      const text = [
        `Enriqueça o lore dos marcadores sem notas ${scopeDesc}.`,
        '',
        toneLine,
        '',
        'Siga este fluxo:',
        '1. **Contexto do mundo:** Leia o resource `world://gazetteer.md` para absorver a geografia, reinos, culturas, nomes e o lore já estabelecido, garantindo coesão entre regiões.',
        `2. **Listar lacunas:** Execute \`${scopeQuery}\` para listar todos os marcadores sem notas (use \`offset\` e \`limit\` para paginar se \`total\` for maior que o limite da página).`,
        '3. **Aprofundar geografia local (quando útil):** Para lugares importantes, use `sample_point` para confirmar bioma, relevo, proximidade de costa ou rio antes de escrever a descrição.',
        '4. **Preencher notas em lotes:** Use `manage_markers` com `action: "update"` em lotes para gravar `notes` ricos (2 a 4 frases por local, conectando o lugar ao seu reino, bioma, rotas/rios próximos e a possíveis conflitos ou segredos).',
        `5. **Verificação:** Repita \`${scopeQuery}\` para confirmar que não restaram marcadores pendentes no escopo escolhido.`,
      ].join('\n')

      return {
        description: `Plano para enriquecer notas de lore ${scopeDesc}.`,
        messages: [{ role: 'user', content: { type: 'text', text } }],
      }
    },
  )

  server.registerPrompt(
    'audit_and_fix_layout',
    {
      title: 'Auditar e corrigir layout do mapa',
      description:
        'Guia passo a passo para rodar `audit_layout`, inspecionar regiões problemáticas com `render_preview`, corrigir com `manage_markers`/`manage_labels` e re-auditar.',
      argsSchema: {},
    },
    async () => {
      const text = [
        'Faça uma auditoria completa do layout visual do mapa ativo e corrija os problemas encontrados.',
        '',
        'Siga este fluxo:',
        '1. **Auditoria inicial:** Execute `audit_layout` para obter o diagnóstico estruturado de marcadores na água, portos longe da costa, rótulos sobrepostos ou sobre bússola/escala e problemas de capitais/reinos. Aglomeração de marcadores não é verificada automaticamente: confira visualmente no passo seguinte com `render_preview`.',
        '2. **Inspeção visual focada:** Para as regiões ou reinos com alertas, chame `render_preview` usando `crop` (recorte das coordenadas afetadas) ou `focusKingdomId` para inspecionar legibilidade, espaçamento e hierarquia tipográfica.',
        '3. **Correções em lote:**',
        '   - Use `manage_markers` (`action: "update"`) para reposicionar marcadores amontoados ou mal colocados (preservando coerência geográfica com `sample_point`/`find_locations`);',
        '   - Use `manage_labels` (`action: "update"` ou `"remove"`) para ajustar `x`, `y`, `size`, `rotation` e `curve` de rótulos sobrepostos ou desalinhados.',
        '4. **Re-auditoria:** Rode `audit_layout` novamente (e um novo `render_preview` se necessário) para confirmar que os problemas críticos e de média severidade foram eliminados sem criar novas colisões.',
      ].join('\n')

      return {
        description: 'Plano iterativo de auditoria e correção de layout visual do mapa.',
        messages: [{ role: 'user', content: { type: 'text', text } }],
      }
    },
  )
}
