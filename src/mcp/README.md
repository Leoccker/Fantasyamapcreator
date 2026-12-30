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

> - `MAP_MCP_WORKDIR` é opcional (modo local). Quando definido, todos os caminhos relativos de `load_world`, `save_world`, `import_svg_outline`, `manage_icons` e `render_preview` são resolvidos dentro dessa pasta e caminhos fora dela são bloqueados.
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
   - Só uma instância MCP usa cada porta. Se a 4175 estiver ocupada, o `live_preview` **falha com aviso** (não troca de porta sozinho); `takeover: true` pede à outra instância que libere a porta, ou informe outra `port`.
   - O indicador no topo do editor mostra a porta conectada; o menu dele lista as outras instâncias ativas para trocar.
   - Para desativar o live-preview automático ao iniciar o MCP, defina `MAP_MCP_LIVE_PORT=off`.

## Modo hospedado (VPS pública)

`dist-mcp/http.js` (gerado por `npm run mcp:build`) serve o MCP via **Streamable HTTP** em `/mcp` para visitantes anônimos, mais o live-preview de cada sessão em `/mcp-live/<chave>/…`, escutando só em `127.0.0.1` atrás do Caddy. O modo stdio local não muda.

- **Isolamento:** cada conexão MCP ganha a sua própria sessão de mapa (memória apenas), sem login e sem ligação com as [contas opcionais](#contas-e-meus-mapas-opcional) do editor. Não há acesso a disco: `load_world`/`save_world` trocam JSON inline, e os parâmetros `filePath`/`outputPath` não existem nesse modo.
- **Limites** (variáveis de ambiente na unit do systemd): 30 sessões no total, 3 por IP (IPv6 agrupado por /64), 10 sessões novas/min por IP, 30 min ociosa, 60 chamadas de ferramenta/min por sessão e 120 por IP, 600 requisições HTTP/min por IP, corpo de até 64 KB antes de existir sessão, render até 2048 px, desfazer até 10 passos por mapa, 10 mapas (raiz + submapas) por sessão (`MAP_MCP_MAX_MAPS`). Operações pesadas (gerar, criar submapa, importar SVG, regenerar, renderizar) rodam uma por vez numa fila global; com mais de 8 na espera, a chamada falha com "servidor ocupado".
- **Live-preview:** `live_preview` (`start` ou `status`) só retorna `connectUrl` (`https://fablemap.app/?mcp=/mcp-live/…&token=…`). Em produção o editor só aceita bridges do mesmo domínio e pede confirmação antes de conectar por link, já que o mapa aberto passa a ser compartilhado com a sessão.
- **Reinício do serviço:** `systemctl restart` não derruba ninguém. O servidor termina as chamadas em andamento (até 20 s), grava as sessões em `/run/fablemap-mcp` (RAM, só do serviço) e as recarrega ao voltar, com os mesmos ids, links e tokens; as chamadas que chegam nesse meio-tempo esperam na porta, que fica aberta no systemd (`fablemap-mcp.socket`). O histórico de desfazer não é guardado, e uma queda abrupta (falta de memória, `kill -9`) ou um `systemctl stop` ainda perde as sessões.
- **Sessão expirada:** após 30 min sem uso, `/mcp` responde 404 e o cliente precisa reconectar; o mapa da sessão é descartado (o editor conectado mantém a cópia local).

### Deploy

Todo push na `main` publica o site, o MCP e o serviço de contas ([deploy.yml](../../.github/workflows/deploy.yml)): roda os testes, compila, envia por SSH e reinicia cada serviço só se ele ou as dependências mudaram. Se algo falhar, a execução fica vermelha na aba Actions. Para voltar a uma versão anterior, use "Re-run all jobs" na execução dela.

Os arquivos de `deploy/` **não** são publicados sozinhos: aplique as mudanças deles à mão. O `deploy/Caddyfile` é um modelo: a VPS também serve outro site, então edite o `/etc/caddy/Caddyfile` em vez de copiar por cima.

Preparar a VPS (uma vez; Debian/Ubuntu com Node 20+, Caddy e rsync):

```bash
# na sua máquina: uma chave só para o deploy; a privada vai para o segredo VPS_SSH_KEY do GitHub
ssh-keygen -t ed25519 -N '' -C fablemap-deploy -f ~/.ssh/fablemap_deploy
gh secret set VPS_SSH_KEY < ~/.ssh/fablemap_deploy

# na VPS, como root: o usuário deploy só escreve nestas pastas e só reinicia este serviço
# (uid 1500: o 1000 pode já ser dono do Node em /usr/local ou de arquivos enviados com rsync -a)
useradd --uid 1500 --create-home --shell /bin/bash deploy
install -d -m 700 -o deploy -g deploy /home/deploy/.ssh
echo 'restrict <conteúdo de fablemap_deploy.pub>' > /home/deploy/.ssh/authorized_keys
chown deploy:deploy /home/deploy/.ssh/authorized_keys && chmod 600 /home/deploy/.ssh/authorized_keys
mkdir -p /opt/fablemap /var/www/fablemap && chown -R deploy:deploy /opt/fablemap /var/www/fablemap
echo 'deploy ALL=(root) NOPASSWD: /usr/bin/systemctl restart fablemap-mcp' > /etc/sudoers.d/fablemap-deploy
chmod 440 /etc/sudoers.d/fablemap-deploy && visudo -cf /etc/sudoers.d/fablemap-deploy

# com deploy/fablemap-mcp.service e deploy/fablemap-mcp.socket copiados para /etc/systemd/system/ e o bloco do fablemap.app no Caddyfile
systemctl daemon-reload && systemctl enable --now fablemap-mcp.socket && systemctl enable fablemap-mcp
caddy validate --config /etc/caddy/Caddyfile && systemctl reload caddy
```

No Claude, adicione o conector com a URL `https://fablemap.app/mcp` (sem autenticação).

### Contas e "Meus mapas" (opcional)

`dist-mcp/accounts.js` (de `src/accounts/`) é um serviço separado do MCP: outro usuário do sistema, outro disco, socket Unix que só o Caddy alcança. Ele atende `/api/*` e guarda contas e mapas num SQLite em `/var/lib/private/fablemap-accounts`. O MCP continua anônimo: não recebe o cookie da conta e nada do que passa por ele é gravado em disco. Precisa do Node 24+.

Enquanto a unit não existir na VPS, o deploy ignora as contas e o editor funciona sem elas, como antes.

#### 1. Google (entrar com Google)

1. Em <https://console.cloud.google.com>, crie um projeto e abra **Google Auth Platform**. Preencha nome do app, e-mail de suporte e contato, com público **Externo**.
2. Em **Branding**, cadastre primeiro o domínio autorizado `fablemap.app`; depois a página inicial `https://fablemap.app` e a política de privacidade `https://fablemap.app/privacidade.html`.
3. Em **Data Access**, deixe só `openid` e `email`.
4. Em **Clients**, crie um cliente **Web application** com a URL de redirecionamento exata `https://fablemap.app/api/auth/google/callback`. Para testar na sua máquina, crie outro projeto e outro cliente com `http://localhost:5173/api/auth/google/callback`.
5. Guarde o **Client secret** na hora: ele só aparece uma vez.
6. Em **Audience**, clique em **Publish app**.

Sem a verificação de marca, a tela do Google mostra só o domínio. Um cliente sem uso por 6 meses é apagado (o Google avisa por e-mail antes).

#### 2. Resend (entrar por link no e-mail)

1. Crie a conta em <https://resend.com>. Em **Domains**, adicione `mail.fablemap.app` (o remetente padrão é `entrar@mail.fablemap.app`; para outro, defina `FABLEMAP_MAIL_FROM` na unit) na região São Paulo.
2. No DNS, crie os registros **exatamente como o painel mostrar**. O formato esperado:

   | Tipo | Nome | Valor |
   |---|---|---|
   | MX (prioridade 10) | `send.mail` | `feedback-smtp.<região>.amazonses.com` |
   | TXT | `send.mail` | `v=spf1 include:amazonses.com ~all` |
   | TXT | `resend._domainkey.mail` | a chave longa do painel |
   | TXT (se ainda não houver) | `_dmarc` | `v=DMARC1; p=none;` |

   Na Cloudflare, use "DNS only". A verificação leva de minutos a 72 horas.
3. **Não** ative "Click tracking" nem "Open tracking": o link de acesso passaria por um redirecionador.
4. Em **API Keys**, crie uma chave **Sending access** restrita a esse domínio.

O plano grátis envia 100 e-mails por dia; o serviço para em 90.

#### 3. Ligar na VPS

Nesta ordem, cada passo é inofensivo para quem já usa o site. Antes do merge, troque `CONTATO_A_DEFINIR` em `public/privacidade.html` pelo contato real. Depois que o deploy da `main` terminar, como root (bash):

```bash
# segredos: digitados no prompt, não ficam no histórico; Enter vazio desliga aquele método, mas os três arquivos precisam existir
install -d -m 700 /etc/fablemap
for f in google_client_id google_client_secret resend_api_key; do
  read -rsp "$f: " v; echo; (umask 077; printf %s "$v" > "/etc/fablemap/$f"); unset v
done

# o deploy passa a poder reiniciar também este serviço
echo 'deploy ALL=(root) NOPASSWD: /usr/bin/systemctl restart fablemap-accounts' > /etc/sudoers.d/fablemap-accounts
chmod 440 /etc/sudoers.d/fablemap-accounts && visudo -cf /etc/sudoers.d/fablemap-accounts

# com deploy/fablemap-accounts.service e deploy/fablemap-accounts.socket copiados para /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now fablemap-accounts.socket
curl --unix-socket /run/fablemap-accounts.sock http://localhost/api/me   # {"enabled":true,…}; se não, journalctl -u fablemap-accounts

# Caddy: à mão, copie de deploy/Caddyfile o bloco @api e as linhas header_up/header_down do @mcp
cp /etc/caddy/Caddyfile /root/Caddyfile.antes-das-contas
nano /etc/caddy/Caddyfile
caddy validate --config /etc/caddy/Caddyfile && systemctl reload caddy
curl https://fablemap.app/api/me

# por último: a partir daqui o deploy reinicia as contas quando elas mudam e confere /api/me
systemctl enable fablemap-accounts
```

Teste os dois jeitos de entrar no site. Para trocar um segredo, grave o arquivo de novo e rode `systemctl restart fablemap-accounts`.

**Desligar**, ou antes de voltar para uma versão sem contas: `systemctl disable --now fablemap-accounts.socket fablemap-accounts`. O banco e os backups ficam no lugar, sem expirar; se for para sempre, apague `/var/lib/private/fablemap-accounts`.

#### Restaurar um backup

O serviço faz uma cópia por dia em `backups/` e guarda as 7 mais novas (o dia do nome é em UTC), no mesmo disco: elas protegem contra erro, não contra a perda da VPS. Como root:

```bash
systemctl stop fablemap-accounts.socket fablemap-accounts
cd /var/lib/private/fablemap-accounts && ls backups
dia=AAAA-MM-DD   # o dia escolhido
antes="antes-$(date +%Y%m%d-%H%M%S)"
cp "backups/$dia.db" novo.db && chown --reference=. novo.db && chmod 600 novo.db \
  && mkdir "$antes" && find . -maxdepth 1 -name 'accounts.db*' -exec mv -t "$antes" {} + \
  && mv novo.db accounts.db && systemctl start fablemap-accounts.socket
curl --unix-socket /run/fablemap-accounts.sock http://localhost/api/me
```

Contas excluídas depois daquele dia voltam junto: exclua-as de novo. Se um passo falhar, os seguintes não rodam e o serviço continua parado: resolva e repita. Quando estiver tudo certo, apague as pastas `antes-*`, que também guardam dados pessoais.

Se o banco não abrir, ou sumir havendo backups, o serviço registra o motivo (`journalctl -u fablemap-accounts`), encerra e tenta de novo a cada 2 s, sem apagar nem recriar o arquivo.

#### Desenvolvimento local

```bash
npm run mcp:build && mkdir -p .dev-accounts
STATE_DIRECTORY=.dev-accounts FABLEMAP_PUBLIC_URL=http://localhost:5173 FABLEMAP_DEV_MAIL=console npm run accounts:start
npm run dev   # em outro terminal; o Vite repassa /api para 127.0.0.1:8788
```

O link de acesso aparece no terminal em vez de ir por e-mail. Para testar o Google, crie `google_client_id` e `google_client_secret` em `.dev-accounts/` (ignorada pelo Git) e acrescente `CREDENTIALS_DIRECTORY=.dev-accounts`.

## Ferramentas disponíveis (30)

- **Ciclo de vida e importação:** `generate_world` (suporta `template`: `continents`, `archipelago`, `pangea`, `inland`, `coast`; `climate`: `northCold`, `southCold`, `equatorial`, `temperate`; `placesDensity`: `none`, `low`, `normal`, `high`; e `theme` opcional: `parchment`, `nautical`, `dark`, `political`, `print` — omitir `theme` volta para `parchment`), `create_submap` (gera um submapa regional de alta resolução a partir de um só entre `crop` (retângulo), `kingdomId` (reino enquadrado num retângulo; com `followBorder: true`, no contorno das fronteiras) e `polygon` (forma livre, 3 a 500 vértices); fora do contorno fica pergaminho vazio e sem lugares, e o resultado traz `outlined`; aceita `margin`, `size`, `detail`, `generateTributaries`, `generateLocalPlaces` e `title`; preserva o mapa-pai, leva o agente para o submapa, que começa sem `filePath`; `undo_redo` logo após criar volta ao pai; entra na fila pesada), `manage_submaps` (lista, abre e exclui submapas), `import_svg_outline` (importa um contorno SVG como massa de terra; preserva `settings` anteriores e aceita `theme` opcional para sobrescrever só o tema), `load_world`, `save_world`, `undo_redo`
- **Submapas:** a sessão guarda a árvore inteira. O agente e cada aba do editor navegam de forma independente, a menos que a aba esteja com "Centralizar câmera nas edições da IA" marcada: aí ela acompanha o agente; desfazer/refazer e `filePath` são por mapa. Gerar, carregar ou importar um mundo descarta os submapas. Excluir um submapa com edições feitas no editor exige `force` (com confirmação do usuário).
- **Mapas de cidades e prédios icônicos:** `generate_city` (gera ou regenera um mapa urbano estilo Watabou para um `markerId`, herdando automaticamente costa, rio, ângulos das estradas, bioma, porte e cultura, com suporte a 9 tipos de Prédios Icônicos / Monumentos e POIs urbanos; salvo em `World.cities[]`), `get_city_info` (lista todas as cidades do mapa ou inspeciona bairros, portões, prédios icônicos e POIs de uma cidade), `edit_city` (edita parâmetros, adiciona/atualiza/remove/move prédios icônicos e POIs urbanos, renomeia bairros ou remove o mapa da cidade), `render_city_preview` (renderiza PNG headless da cidade e no modo local também exporta `.png`, `.svg` vetorial ou `.city.json`)
- **Consulta geográfica, rotas e auditoria:** `inspect_world`, `sample_point`, `find_locations`, `query_places` (filtra marcadores/rótulos com busca sem acento, paginação e leitura completa de `notes`), `measure_route` (calcula distância, travessias de rios e tempo de viagem nos modos `land`, `sea`, `both` e `multimodal` via portos), `audit_layout` (detecta marcadores na água, portos longe da costa, rótulos sobrepostos ou sobre bússola/escala e capitais fora do reino)
- **Escultura e reinos:** `brush_stroke`, `regenerate_kingdoms`, `regenerate_places` (regera lugares automáticos por densidade e/ou categoria preservando relevo, reinos, capitais e marcadores manuais), `manage_kingdoms`
- **Lugares, ícones, rotas, rios e configurações:** `manage_markers` (com suporte a `icon` customizado), `manage_labels`, `manage_icons` (lista, envia PNG/JPEG/GIF normalizado para 64×64 e remove ícones customizados), `manage_routes` (gera estradas/rotas marítimas, cria entre marcadores ou pontos, lista e remove), `manage_rivers` (adiciona rios manuais que sobrevivem a edições de relevo, renomeia, lista e remove), `update_settings` (título, tema visual `theme`: `parchment`, `nautical`, `dark`, `political`, `print`, grade, escala e posição de bússola/escala)
- **Visualização e tempo real:** `render_preview` (PNG inline, com recorte por `crop` ou `focusKingdomId`; no modo local também exporta `.png` ou `.svg` com fonte embutida), `live_preview` (no modo local inicia/para o canal de sincronização com o navegador; no hospedado só retorna o link), `editor_view` (lê e altera a seleção atual e as camadas ativas do editor no navegador)

## Resources disponíveis (2)

- `world://summary` (`application/json`) — resumo estruturado do mapa ativo e status da sessão
- `world://gazetteer.md` (`text/markdown`) — almanaque/gazetteer completo do mundo com reinos, lugares, notas e distâncias

## Prompts de worldbuilding disponíveis (3)

- `populate_kingdom` — roteiro guiado para povoar um reino com coerência geográfica e auditoria final
- `enrich_lore` — roteiro para identificar lugares sem notas (`query_places`) e enriquecer o lore em lotes
- `audit_and_fix_layout` — roteiro para auditar o mapa (`audit_layout`), inspecionar recortes com zoom (`render_preview`) e corrigir problemas de layout

## Exemplo de prompt para a IA

> "Ative o `live_preview` e me passe o link para eu acompanhar no navegador. Depois crie um mapa médio chamado *Arquipélago de Solis* com 3 continentes, 65% de água e 4 reinos. Encontre uma boa baía costeira para fundar um porto comercial, uma montanha alta para um covil de dragão e uma fronteira entre dois reinos para um forte — preenchendo as notas de cada marcador com ganchos de RPG. Salve em `solis.json`." (no modo hospedado, peça para exportar o JSON ou salve pelo editor)
