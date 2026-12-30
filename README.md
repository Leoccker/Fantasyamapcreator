# Fantasy Map Creator

Editor web para criar mapas de fantasia em múltiplos estilos visuais (pergaminho, carta náutica, sombrio, atlas político e preto e branco para impressão): biomas em aquarela, montanhas e florestas desenhadas, rios, reinos com fronteiras tracejadas, estradas com pontes, rotas marítimas, cidades e rótulos.

## Funcionalidades

- **Geração procedural** de continentes e ilhas (malha de Voronoi + ruído), com tamanho do mapa, quantidade de água e semente configuráveis.
- **Temas visuais**: 5 estilos (Pergaminho, Carta náutica, Sombrio, Atlas político e Preto e branco para impressão) aplicados no editor e nas exportações PNG/SVG.
- **Pincéis** para esculpir terreno e pintar biomas.
- **Reinos** gerados automaticamente ou editados à mão, com cores e fronteiras.
- **Estradas e rotas marítimas**: geração automática entre cidades, capitais e portos (com pontes sobre rios) ou traçado manual pelo menor custo.
- **Lugares**: marcadores (cidades, castelos, masmorras…), ícones próprios e rótulos com notas.
- **Camadas** liga/desliga, grade, escala, rosa dos ventos e moldura.
- **Configurações** do editor, salvas no navegador: mostrar submapas no mapa, entrar e sair deles com o zoom, botões e velocidade do zoom.
- **Barra lateral** ocultável pela flecha no canto dela, no mapa e nas cidades.
- **Importar SVG** como contorno da terra.
- **Exportar** em PNG, SVG ou `.json` (reabre no editor); salvamento automático no navegador.
- **Conta opcional** (Google ou link por e-mail): guarda até 50 mapas no servidor, com os submapas, na lista "Meus mapas". Sem conta, o editor funciona por inteiro e os mapas ficam só no navegador.
- **Desfazer/refazer** (`Ctrl+Z` / `Ctrl+Shift+Z` ou `Ctrl+Y`).
- **Servidor MCP** para IAs criarem e editarem mapas, com sincronização ao vivo no navegador — veja [src/mcp/README.md](src/mcp/README.md).

## Temas visuais

O seletor **Estilo**, no bloco do canto inferior direito da tela (junto de Camadas, Mapa, Legenda e Configurações), alterna o tema visual do mapa (cada troca entra no histórico de desfazer/refazer e é preservada ao gerar outro mapa no editor):

| Estilo | Chave (`settings.theme`) | Visual |
|---|---|---|
| **Pergaminho** | `parchment` | Estilo padrão: tinta marrom sobre papel bege com textura e biomas em aquarela. |
| **Carta náutica** | `nautical` | Papel claro com tinta azul-marinho, água mais marcada e rotas marítimas destacadas. |
| **Sombrio** | `dark` | Fundo escuro com tinta clara, biomas noturnos e vinheta acentuada. |
| **Atlas político** | `political` | Destaca os territórios com cores dos reinos sempre ativas sobre biomas suaves. |
| **Preto e branco (impressão)** | `print` | Alto contraste em tons de cinza e sem textura de papel para economizar toner; ícones enviados pelo usuário continuam coloridos. |

### Formato do arquivo (v11)

Os arquivos `.json` exportados usam o formato **v11** e gravam o tema escolhido em `settings.theme` (`"parchment" | "nautical" | "dark" | "political" | "print"`). Mapas salvos em versões anteriores (v1–v10), sem esse campo, abrem normalmente no estilo **Pergaminho** (`"parchment"`).

## Como rodar

Requer Node.js 20+.

```bash
npm install
npm run dev        # abre em http://localhost:5173
```

## Scripts

| Comando | O que faz |
|---|---|
| `npm run dev` | Servidor de desenvolvimento (Vite) |
| `npm run build` | Verifica tipos e gera a versão de produção em `dist/` |
| `npm run preview` | Serve o build de produção localmente |
| `npm test` | Roda os testes (Vitest) |
| `npm run typecheck` | Só a verificação de tipos |
| `npm run mcp:build` | Gera o servidor MCP e o serviço de contas em `dist-mcp/` |
| `npm run mcp:start` | Inicia o servidor MCP |
| `npm run accounts:start` | Inicia o serviço de contas ([como usar](src/mcp/README.md#desenvolvimento-local)) |

## Estrutura

```
src/
  core/        geração do mundo, biomas, reinos, pincéis, histórico (sem DOM)
  render/      desenho em canvas, exportação SVG/PNG, vista e zoom
  components/  interface React (painéis, barra superior, gestos)
  mcp/         servidor MCP e ponte de live-preview
  accounts/    serviço de contas e "Meus mapas" (opcional)
```

## Tecnologias

React 19, TypeScript, Vite, Canvas 2D, d3-delaunay, simplex-noise, Model Context Protocol SDK.
