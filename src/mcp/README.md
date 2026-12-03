# Fantasy Map Creator — Servidor MCP

Servidor **MCP (Model Context Protocol)** via `stdio` que permite a IAs gerar, inspecionar geograficamente, esculpir, popular com reinos/marcadores/lore, renderizar prévias (PNG/SVG), sincronizar ao vivo com o navegador e salvar mapas `.json` 100% compatíveis com o editor web do Fantasy Map Creator.

## Build

```bash
npm run mcp:build
```

O bundle executável é gerado em `dist-mcp/index.js`.

## Configuração em clientes MCP

Exemplo para **Claude Desktop**, **Cursor**, **Antigravity** ou qualquer cliente MCP `stdio`:

```json
{
  "mcpServers": {
    "fantasy-map-creator": {
      "command": "node",
      "args": ["/caminho/absoluto/para/Fantasyamapcreator/dist-mcp/index.js"],
      "env": {
        "MAP_MCP_WORKDIR": "/caminho/opcional/para/pasta-dos-mapas",
        "MAP_MCP_LIVE_PORT": "4175"
      }
    }
  }
}
```

> - `MAP_MCP_WORKDIR` é opcional. Quando definido, todos os caminhos relativos de `load_world`, `save_world`, `import_svg_outline`, `manage_icons` e `render_preview` são resolvidos dentro dessa pasta e caminhos fora dela são bloqueados.
> - `MAP_MCP_LIVE_PORT` é opcional. Quando definido, o servidor já inicia o bridge local de **Live-Preview** (`127.0.0.1`) ao subir. Você também pode iniciar/parar sob demanda pela ferramenta `live_preview`.
> - `MAP_MCP_LIVE_TOKEN` e `MAP_MCP_APP_URL` (padrão `http://localhost:5173`) também são opcionais.
> - A fonte cartográfica `IM Fell English` (`@fontsource/im-fell-english`) é resolvida em tempo de execução a partir de `node_modules` para paridade tipográfica no render headless (`render_preview`).

## Live-Preview no Navegador (tempo real bidirecional)

1. Inicie o editor web em um terminal:
   ```bash
   npm run dev
   ```
2. Abra o link padrão **`http://localhost:5173`** (uma aba já aberta funciona normalmente — não precisa abrir outro link nem colar token).
3. Quando o servidor MCP sobe (ou quando a IA chama `live_preview`), a aba aberta em `http://localhost:5173` detecta o servidor automaticamente e começa a sincronizar:
   - Se o MCP ainda não tem mapa carregado, a aba envia automaticamente o mapa que já está aberto nela para a IA editar.
   - Edições incrementais trafegam como **deltas** leves em vez de reenviar o mapa completo a cada clique, e a **seleção atual / camadas ativas** do navegador ficam acessíveis via `editor_view`.
   - Se o MCP gera ou edita o mapa, a aba aberta atualiza ao vivo (com pulso visual e opção de seguir com a câmera). `Ctrl+Z` no navegador desfaz edições recebidas da IA.
   - Para desativar o live-preview automático ao iniciar o MCP, defina `MAP_MCP_LIVE_PORT=off`.

## Ferramentas disponíveis (24)

- **Ciclo de vida e importação:** `generate_world` (suporta `template`: `continents`, `archipelago`, `pangea`, `inland`, `coast`; `climate`: `northCold`, `southCold`, `equatorial`, `temperate`; e `placesDensity`: `none`, `low`, `normal`, `high`), `import_svg_outline` (importa um contorno SVG como massa de terra), `load_world`, `save_world`, `undo_redo`
- **Consulta geográfica, rotas e auditoria:** `inspect_world`, `sample_point`, `find_locations`, `query_places` (filtra marcadores/rótulos com busca sem acento, paginação e leitura completa de `notes`), `measure_route` (calcula distância, travessias de rios e tempo de viagem nos modos `land`, `sea`, `both` e `multimodal` via portos), `audit_layout` (detecta marcadores na água, portos longe da costa, rótulos sobrepostos ou sobre bússola/escala e capitais fora do reino)
- **Escultura e reinos:** `brush_stroke`, `regenerate_kingdoms`, `regenerate_places` (regera lugares automáticos por densidade e/ou categoria preservando relevo, reinos, capitais e marcadores manuais), `manage_kingdoms`
- **Lugares, ícones, rotas, rios e configurações:** `manage_markers` (com suporte a `icon` customizado), `manage_labels`, `manage_icons` (lista, envia PNG/JPEG/GIF normalizado para 64×64 e remove ícones customizados), `manage_routes` (gera estradas/rotas marítimas, cria entre marcadores ou pontos, lista e remove), `manage_rivers` (adiciona rios manuais que sobrevivem a edições de relevo, renomeia, lista e remove), `update_settings`
- **Visualização e tempo real:** `render_preview` (PNG inline / exporta `.png` ou `.svg` com fonte embutida e suporte a recorte por `crop` ou `focusKingdomId`), `live_preview` (inicia/para o canal local de sincronização com o navegador), `editor_view` (lê e altera a seleção atual e as camadas ativas do editor no navegador)

## Resources disponíveis (2)

- `world://summary` (`application/json`) — resumo estruturado do mapa ativo e status da sessão
- `world://gazetteer.md` (`text/markdown`) — almanaque/gazetteer completo do mundo com reinos, lugares, notas e distâncias

## Prompts de worldbuilding disponíveis (3)

- `populate_kingdom` — roteiro guiado para povoar um reino com coerência geográfica e auditoria final
- `enrich_lore` — roteiro para identificar lugares sem notas (`query_places`) e enriquecer o lore em lotes
- `audit_and_fix_layout` — roteiro para auditar o mapa (`audit_layout`), inspecionar recortes com zoom (`render_preview`) e corrigir problemas de layout

## Exemplo de prompt para a IA

> "Ative o `live_preview` e me passe o link para eu acompanhar no navegador. Depois crie um mapa médio chamado *Arquipélago de Solis* com 3 continentes, 65% de água e 4 reinos. Encontre uma boa baía costeira para fundar um porto comercial, uma montanha alta para um covil de dragão e uma fronteira entre dois reinos para um forte — preenchendo as notas de cada marcador com ganchos de RPG. Salve em `solis.json`."
