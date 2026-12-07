# Nexa — Modelo de Segurança

> Auditoria e hardening de 2026-07-12; checkup completo em 2026-12-07
> (RLS, cifra de colunas, anti-robô, IP real atrás do proxy, headers do SPA,
> HTTPS forçado, varredura de segredos). Este documento é o mapa vivo do
> modelo de segurança: o que existe, os trade-offs conscientes e o
> baseline de riscos aceitos. Atualize-o junto com qualquer mudança de
> superfície de segurança.

## 1. Autenticação e sessão

- **Senhas**: bcrypt via passlib; hash fictício no login para equalizar o
  tempo de resposta quando o email não existe (anti-enumeração).
- **Access token**: JWT HS256, **30 minutos**, claims `sub`, `jti`, `type=access`.
- **Refresh token**: 14 dias, `type=refresh`, aceito SOMENTE em
  `POST /auth/refresh`. **Rotação com uso único**: cada refresh usado é
  revogado no ato (blacklist Redis) e um novo par é emitido; reuso → 401
  (indício de vazamento — o portador legítimo refaz login).
- **Revogação**: blacklist Redis por `jti` (logout e rotação). Redis fora
  do ar → fail-open **consciente** (disponibilidade > revogação imediata),
  mitigado pelo access de 30 min.
- **Por request**: além da assinatura, `get_current_user` verifica
  existência e `is_active` do usuário no banco; refresh token nunca é
  aceito como credencial de API.
- **Política de senha** (`problema_na_senha`, cadastro e reset): mínimo de 8
  caracteres, no máximo 72 bytes (o limite do bcrypt — acima disso o resto
  era ignorado em silêncio), fora da lista de senhas mais vazadas e
  diferente do próprio e-mail (inteiro ou a parte antes do `@`). O login
  recusa senha com mais de 1 KiB antes do bcrypt, que antes respondia 500.
- **E-mails de conta** ("esqueci a senha", reenvio de verificação) vão para o
  endereço **cadastrado**, nunca para o texto que veio no pedido.
- **Anti-robô** (`app/core/antibot.py`): cadastro, "esqueci a senha" e
  reenvio de verificação exigem um token do Cloudflare Turnstile
  (`X-Turnstile-Token`), conferido no `siteverify` antes de tocar no banco
  ou mandar e-mail. O token carrega a ação do formulário: o de "esqueci a
  senha" não vale no cadastro. Fecha em caso de dúvida: Cloudflare fora do
  ar → 503. **Ligado só com as duas chaves**: `TURNSTILE_SECRET_KEY`
  (backend) e `VITE_TURNSTILE_SITE_KEY` (build do frontend). Só o segredo,
  sem a site key, recusa todo cadastro. Antes de ligar no app nativo,
  confira se o widget carrega no WebView (o hostname do Capacitor precisa
  estar liberado na Cloudflare).

## 2. Autorização

- `require_owner` em todos os endpoints de dados: o `user_id` do path
  precisa ser o dono do token (403 caso contrário).
- Recursos aninhados verificam dono do objeto (ex: simulações do
  Architect comparam `sim.user_id` com o usuário autenticado).
- **Chat/LLM**: o `user_id` autenticado é injetado como contexto imutável
  do sistema; o agente é instruído a ignorar qualquer user_id vindo da
  mensagem (mitigação de prompt injection nas 28 tools).

### Row Level Security (Postgres) — a segunda tranca

A checagem acima é por rota: basta uma rota nova esquecer o
`require_owner` para um usuário ler o dado de outro. O RLS fecha isso no
banco (migração `1021115f17d6`, `app/core/rls.py`):

- **Toda tabela com `user_id`** do schema tem RLS ligado e **forçado**
  (vale também para o dono da tabela), com a política
  `isolamento_por_usuario`: com usuário na sessão, só as linhas dele são
  vistas, inseridas, alteradas ou apagadas; trocar o dono de uma linha
  falha.
- **De onde vem o usuário**: `get_current_user` o grava num ContextVar, e
  cada transação do SQLAlchemy faz `set_config('app.user_id', …, true)` —
  local à transação, não vaza para a próxima requisição que pegar a mesma
  conexão do pool.
- **Superusuário ignora RLS.** Se a aplicação conectar com um papel
  superusuário (comum em Postgres gerenciado), cada transação assume o papel
  `nexa_app` (sem `BYPASSRLS`), criado pela migração. Se nem isso for
  possível, o modo fica "inerte" e o log grita `ERROR` na subida.
- **Sem usuário na sessão** (jobs, webhooks, migrações, scripts) a política
  deixa passar — esses caminhos não têm usuário e já resolvem o dono no
  servidor. `rls.sem_isolamento()` existe para o caso raro de uma rota com
  usuário que precisa mexer em linha de outro (hoje: transferir um aparelho
  de push que trocou de conta).
- Tabela nova com `user_id` precisa entrar na política (rode a migração
  equivalente); `tests/test_rls.py` reprova se alguma ficar de fora.
- Desligável por `DB_RLS_ENABLED=false` (só para diagnóstico).

## 3. Entrada de dados — webhook Pluggy

- `POST /transactions/webhook` exige segredo compartilhado
  (`PLUGGY_WEBHOOK_SECRET`) via header `X-Webhook-Token` ou `?token=`,
  comparado em **tempo constante**.
- Produção sem segredo configurado → **503 fail-closed** (preferimos o
  webhook fora do ar a aceitar escrita anônima).
- **Identidade nunca vem do chamador**: `item_id` do payload é resolvido
  server-side via `pluggy_items` (gravado quando o usuário autenticado
  conectou o banco). Item desconhecido → 404, nada é escrito. O query
  param `user_id` só funciona em `APP_MODE=dev` (mocks locais).

## 3b. Dados em repouso — cifra de colunas (AES-256-GCM)

O disco do banco gerenciado já é cifrado pelo provedor, mas isso não protege
contra quem lê o banco (backup vazado, dump, acesso de leitura indevido). As
colunas mais sensíveis são cifradas pela aplicação (`app/core/cifra.py`):

| Dado | Onde |
|:---|:---|
| Telefone | `users.phone` |
| Conversas com o agente | `chat_messages.content` |
| Memória do agente (LangGraph) | `checkpoint_blobs`, `checkpoint_writes` e `checkpoints.metadata.writes` |

- AES-256-GCM, nonce aleatório por valor, e o nome da coluna como dado
  autenticado: um valor copiado de uma coluna para outra não decifra.
- Formato `enc:v1:<id-da-chave>:<base64>`. **Chaveiro rotacionável** em
  `DATA_ENCRYPTION_KEYS` (`k2:<base64>,k1:<base64>`): a primeira cifra, todas
  decifram. Para rotacionar, ponha a nova na frente e rode o script de
  legado de novo.
- Valor antigo em claro continua legível; `scripts/cifrar_dados_existentes.py`
  cifra o legado (simula por padrão; grava só com `--aplicar`; idempotente).
- O export LGPD devolve o texto decifrado ao titular.
- **Obrigatória em produção** (o boot recusa sem ela). **Guarde uma cópia
  da chave fora do Railway**: perder a chave é perder os dados cifrados.
  Gere com `python -c "import os,base64;print('k1:'+base64.b64encode(os.urandom(32)).decode())"`.
- Fora do escopo: valores financeiros e descrições de transação (são
  filtrados e agregados em SQL; cifrar exigiria outro desenho) e o
  checkpointer em Redis Stack, se for ligado no lugar do Postgres.

## 4. Transporte e headers

**API** — middleware global (`app/main.py`):
`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
`Referrer-Policy: no-referrer`, `Permissions-Policy` restritiva,
`Cross-Origin-Opener-Policy: same-origin`, CSP estrito
(`default-src 'none'`) para a API e relaxado apenas em `/docs`/`/redoc`
(Swagger usa CDN). **HSTS** (2 anos, includeSubDomains) apenas em
produção. CORS: `*` só em dev; produção exige `ALLOWED_ORIGINS` (validator
recusa boot com `*`).

- **Swagger/OpenAPI desligados em produção** (o mapa da API não fica
  público). Religue com `API_DOCS_IN_PRODUCTION=true` se precisar.
- **Corpo limitado** a `MAX_REQUEST_BODY_BYTES` (1 MiB): 413 pelo
  `Content-Length` declarado ou contando o que chega (chunked). O nginx
  também corta em 1 MiB no `/api/`.
- `X-Request-ID` só é ecoado se for curto e sem caracteres especiais
  (era injeção de log).
- Erro de sincronização da Pluggy não devolve mais a mensagem interna da
  exceção ao usuário.

**Interface (SPA)** — `frontend-react/nginx/seguranca.conf`, incluído no
`server` e em cada `location` (no nginx, um `add_header` dentro da location
descartava todos os herdados; o `index.html` saía sem header nenhum):
`X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`
(só o microfone do ditado), HSTS e uma **CSP sem script inline**. O widget
da Pluggy roda num iframe `srcdoc`, que herda a CSP; por isso a lógica dele
saiu do HTML para `public/pluggy-frame.js` e o token vai num atributo
`data-` escapado (antes era interpolado dentro do `<script>`). Validado num
Chromium real: app e widget sem violação; script inline barrado. O CI roda
`nginx -t` na imagem.

**HTTPS forçado** em duas camadas: o nginx responde 308 para `https://`
quando a borda (Railway) diz que o pedido chegou em http, e a API faz o
mesmo em produção (`RedirecionaParaHttps`). Sem o header da borda (o
healthcheck interno) não redireciona.

**IP do cliente** (`app/core/ip_cliente.py`): o uvicorn confiava no
`X-Forwarded-For` mais à esquerda, que o próprio cliente escreve — bastava
mandar um IP diferente a cada pedido para escapar do rate limit e do
bloqueio de login. Agora conta `TRUSTED_PROXY_HOPS` proxies da direita para
a esquerda (Railway = 1; Railway + nginx do frontend continua 1, porque o
nginx repassa o XFF que recebeu da borda em vez de acrescentar). Usado no
rate limit, no login, nos webhooks e na trilha de auditoria.

## 5. LGPD — direitos do titular

- `GET /privacy/export/{user_id}` — portabilidade (art. 18 V): todos os
  dados do titular em JSON, tabela a tabela, sem hash de senha.
- `DELETE /privacy/erase/{user_id}` — eliminação (art. 18 VI):
  irreversível, exige a frase `EXCLUIR MEUS DADOS`, apaga o inventário
  completo (`app/privacy/service.py::_DATA_INVENTORY` — **inclua tabelas
  novas com user_id lá**) + estado DuckDB de notificações + a conta.
- Ambos exigem token do próprio titular e geram evento de auditoria
  (`PRIVACY_EXPORT` / `PRIVACY_DELETION`).
- **PII em logs**: emails são mascarados (`g*****l@dominio`) na trilha de
  auditoria; o logger `nexa.audit` deve apontar para sink imutável em prod.

## 6. Rate limiting

Global 60/min por IP (storage Redis — efetivo multi-instância), registro
5/min, login 10/min (mais o bloqueio por conta após falhas seguidas),
refresh 20/min, "esqueci a senha" 5/min, reenvio de verificação 3/min. Nos
testes o limiter é desativado pelo conftest.

O IP é o da borda, não o que o cliente declara (§4, `TRUSTED_PROXY_HOPS`):
antes, um `X-Forwarded-For` inventado por pedido zerava o limite. Contra
script distribuído em muitos IPs, a camada é o Turnstile (§1).

**Validação de entrada**: os corpos são modelos Pydantic com tamanho máximo
nos campos livres (ex.: mensagem do chat até 4000 caracteres, `session_id`
só `[A-Za-z0-9_-]`, até 100). **SQL** é sempre parametrizado;
`tests/test_sql_parametrizado.py` varre `app/` e `demo/` e reprova qualquer
SQL montado por interpolação que não esteja na lista justificada (nomes de
tabela do catálogo, placeholders gerados, constantes).

## 7. Dependências (SCA)

- Job `security-audit` no CI, em dois passos:
  1. `pip-audit` sobre os pins exatos do `requirements.txt` (`--no-deps`).
     **Qualquer CVE novo fora do baseline abaixo quebra o build.**
  2. Catraca da árvore **resolvida** (`scripts/audit_arvore_completa.py`):
     falha se o total subir em relação a `backend/security_baseline.json`.
- Rodada de 2026-11-29 (suíte inteira verde num ambiente igual ao do CI):
  - o `pip install -r requirements.txt` voltou a resolver (o pacote
    `langchain` 0.2, que não era importado, travava o numpy em <2 contra o
    SALib);
  - `python-jose` → **PyJWT 2.15** (o python-jose está sem manutenção e tinha
    CVE sem correção; saíram junto `ecdsa` e `pyasn1`);
  - aiohttp 3.14.4, anyio 4.14.2, msgpack 1.2.3, pillow 13.0.0,
    setuptools 84.1.0, tornado 6.6.1, urllib3 2.8.0, black 26.10.1,
    numpy 2.4.6;
  - **fora da família langchain/langgraph a árvore resolvida está em zero**
    (eram 156 CVEs em 33 pacotes em 2026-08; 33 em 14 pacotes antes desta
    rodada). Restam 34 avisos, todos na família abaixo.
- Política de versão: só entra versão publicada há pelo menos duas semanas.
- **Varredura de segredos** no CI (`backend/scripts/varrer_segredos.py`):
  chaves de OpenAI, Anthropic, Stripe, AWS, Google, GitHub, Slack,
  SendGrid, Sentry, chave privada PEM, URL de banco com senha e `.env`
  versionado reprovam o build. `--historico` varre o git inteiro (manual —
  o histórico antigo ainda tem achados, ver §8).
- **Frontend**: `npm audit --omit=dev --audit-level=high` no CI (dependências
  que vão para o navegador; hoje 0). As de build/teste têm 17 avisos
  (cross-spawn, tar, brace-expansion, vitest, typescript-eslint…), todos com
  correção publicada há menos de duas semanas em 2026-12-07 — **revisar a
  partir de 2026-12-14**. O `npm audit fix` do npm 10.9 quebra
  (`edgesOut`); use `npm update <pacote>` com a versão escolhida.

### Baseline aceito (ignores no CI — revisar a cada trimestre)

Todos na família langgraph/langchain 0.2.x, e todos com correção só na linha
1.x (migração do agente). Nenhum vetor está no caminho de uso:

| ID | Pacote | Por que não alcança a HIVE |
|----|--------|----------------------------|
| PYSEC-2026-83, PYSEC-2026-1527, PYSEC-2026-2573 | langgraph / langgraph-checkpoint | Desserialização de checkpoint: exige escrever no banco/Redis do checkpointer, que já é fronteira de confiança |
| PYSEC-2026-2574 | langgraph-checkpoint | RCE na camada de **cache** do LangGraph — o projeto não liga cache |
| PYSEC-2026-2194 | langgraph | SDK cliente de servidores LangGraph — não usado |
| PYSEC-2026-3635, CVE-2026-115883 | langgraph-checkpoint-postgres | Colisão de namespace do **store** — o projeto só usa o checkpointer |
| PYSEC-2026-2556 | langchain-anthropic | Confinamento de caminho em loaders de arquivo — não usados |
| PYSEC-2026-76 | langchain-openai | SSRF na contagem de tokens de **imagem** — o agente não manda imagem |

As transitivas da mesma família (langchain-core, langsmith, langgraph-sdk)
entram só na catraca. **Dívida planejada:** migrar o agente para
langchain/langgraph 1.x zera o baseline e a catraca.

## 8. Incidente conhecido — chaves vazadas no git (2026-07-12)

`.env` (raiz, **tracked**) e `backend/.env.example` continham chaves
reais de OpenAI e Anthropic. Os arquivos foram sanitizados, e o
`.gitignore` passou a cobrir `.env` — mas **o histórico do git preserva
as chaves**.

Revisão de 2026-11: o histórico também tem um `backend/.env` (commits de
jan–mar/2026) com o **segredo da Pluggy**, uma **chave da OpenAI** e a
**`DATABASE_URL` com senha**, e o `.env` da raiz com uma chave da
Anthropic (mai/2026). **O repositório no GitHub é público**, então essas
credenciais devem ser tratadas como expostas. Ações obrigatórias do operador:

1. **Revogar/rotacionar** a chave da OpenAI, a da Anthropic, o client
   secret da Pluggy e a senha do banco que estava na URL (feito? ☐).
   Tornar o repositório privado não desfaz a exposição; só a rotação desfaz.
2. ~~`git rm --cached .env`~~ — feito: nenhum `.env` com segredo está mais
   versionado, e o CI reprova se voltar.
3. Reescrever o histórico (abaixo) — opcional depois da rotação, mas
   recomendado com o repositório público.

**Revisão de 2026-12-07** (`varrer_segredos.py --historico`): 5 achados.

| Commit | Arquivo | Tipo |
|:---|:---|:---|
| `2e943bd` | `.env` | Anthropic |
| `e5146b0` | `backend/.env.example` | Anthropic e OpenAI |
| `8b1f93c` | `backend/.env.example` | OpenAI |
| `86694d2` | `backend/.env` | OpenAI |
| `84aede4` | `FIX_RAILWAY_ERROR.md` | OpenAI (novo — o arquivo foi apagado em `3e39bce`, mas segue no histórico) |

- Trate as duas chaves (Anthropic e OpenAI) como ativas até revogá-las no
  provedor — revogada a da Anthropic? ☐  a da OpenAI? ☐

**Reescrita do histórico** (não executada — o repositório é de outra conta
e a reescrita afeta todos os clones; combinar com o dono antes):

```bash
# num clone NOVO (espelho), com git-filter-repo instalado
git clone --mirror https://github.com/<dono>/codigos-nexa.git
cd codigos-nexa.git
git filter-repo --invert-paths \
  --path .env --path backend/.env --path FIX_RAILWAY_ERROR.md
# backend/.env.example tem conteúdo legítimo: em vez de apagar, troque só
# os valores (um --replace-text com as chaves reais → ***REMOVIDO***)
git push --force --mirror
```

Depois: todo mundo reclona (clones antigos reintroduzem as chaves num push),
e pedir ao GitHub a limpeza de caches/PRs antigos (suporte → "sensitive
data removal"). Forks e clones de terceiros não são alcançados — por isso a
rotação é o que de fato resolve.

## 9. Cobrança, app nativo e integrações (2026-11)

| Superfície | Proteção |
|:---|:---|
| **Webhook Stripe** | Assinatura verificada (fail-closed em produção). Não confia no corpo do evento: relê a assinatura no Stripe. Dedupe por `event.id`. Conflito de dono (metadata × registro) não altera nada. Erro interno → 500 genérico, sem detalhe |
| **IDs do Stripe em URL** | `cs_…`/`sub_…` validados por regex antes de virarem caminho na API do Stripe com a nossa chave (sem path injection) |
| **Confirmação do Checkout** | `POST /billing/checkout/{id}/confirm` só aceita sessão criada para o mesmo usuário (403 se for de outra conta) |
| **Enforcement** | Só bloqueia com o Stripe configurado. Flag ligada sem chave não tranca ninguém sem caminho de pagamento |
| **Pluggy `POST /pluggy/items`** | `item_id` com formato UUID (sem path injection na API da Pluggy). O item precisa ter `clientUserId` igual ao usuário logado: antes, quem obtivesse o id do item de outra pessoa vinculava o banco dela à própria conta |
| **Web Push (SSRF)** | O endpoint de inscrição só é aceito em https:443 de um serviço de push conhecido (FCM, Mozilla, Apple, WNS). O host é lido pelo `urlparse` e pelo parser do urllib3 (o que conecta), e os dois têm de concordar; `\`, `@`, credencial na URL, espaço, controle e não-ASCII são recusados, porque é nessas URLs que os dois parsers divergem. O envio não segue redirecionamento. Antes, qualquer URL virava uma requisição do servidor; endpoints antigos fora da regra são revogados no próximo envio |
| **Token do widget nativo** | `hwt_` + 32 bytes aleatórios; só o SHA-256 no banco; escopo de uma rota (`GET /widget/margem`); 90 dias; um por aparelho; revogado no logout, `logout-all`, **reset de senha** e exclusão LGPD, e recusado se for anterior ao último corte de sessão (`sessions_valid_from`) ou se a conta estiver inativa. O reset de senha e o `logout-all` também revogam os aparelhos de push nativo. O JWT não abre a rota do widget e o token do widget não abre nenhuma outra |
| **Imagem Docker da API** | O `.dockerignore` só excluía `.env` e `finance.duckdb` da **raiz**, e o `Dockerfile` copia `backend/` inteiro: quem fizesse o build na própria máquina levava o `backend/.env` (todas as chaves) e o banco local para dentro da imagem. Agora `**/.env*`, bancos, chaves de assinatura e configs do Firebase ficam fora em qualquer pasta |
| **Schema só por migração** | `pluggy_items` (conexões Open Finance) não tinha migração e só existia porque a API roda `create_all` ao subir; um banco montado com `alembic upgrade head` ficava sem ela. A migração `e8a4c2f6b1d3` cria a tabela quando falta e não toca nas existentes |
| **Push FCM** | Conta de serviço só em variável de ambiente (segredo); notificação com visibilidade privada na tela de bloqueio; URL de destino forçada a rota interna; token inválido revogado sozinho; token transferido quando o aparelho troca de conta |
| **App nativo** | Sem código remoto (`server.url`), sem navegação para fora do WebView, sem texto puro, backup desligado, credenciais do widget no Keystore/Keychain (`ThisDeviceOnly`). Detalhes em [APP_NATIVO.md](APP_NATIVO.md) |
| **Agente de IA** | Ferramentas de plano superior respondem "RECURSO DO PLANO X" em vez de entregar o recurso pelo chat (o gating vale também pela conversa) |
| **Dependências do frontend** | `npm audit --omit=dev` = 0. Atualizações escolhidas só entre versões com ≥ 2 semanas de publicação e com proveniência verificada (axios publicado por GitHub Actions com SLSA) — defesa contra pacote comprometido recém-publicado |

## 10. Pendências conhecidas (não bloqueiam, anotadas)

- Rotação de SECRET_KEY sem derrubar sessões (exige suporte a múltiplas
  chaves de verificação) — baixa prioridade em monolito.
- Migração langchain 1.x (zera o baseline de CVEs).
- Retenção formal de logs de auditoria (definir prazo e sink imutável
  antes do primeiro usuário externo).
- Push iOS no navegador depende de instalar o PWA (limitação de plataforma); no app nativo vai pelo FCM.
- App nativo: o refresh token fica no `localStorage` do WebView (sandbox do
  app), não no Keychain/Keystore; certificate pinning não implementado — ver
  [APP_NATIVO.md](APP_NATIVO.md#riscos-residuais-decisões-conscientes).
- **Sessão do navegador em `localStorage`**: o app não usa cookie de sessão
  (por isso não há cookie a proteger nem CSRF), mas access e refresh ficam
  em `localStorage`, ao alcance de um XSS. A CSP sem script inline (§4) é a
  mitigação atual. O passo seguinte é o refresh em cookie `HttpOnly;
  Secure; SameSite=Strict` restrito a `/api/v1/auth/refresh` — mexe no
  `client.ts`, no `/auth/refresh` e no app nativo; decidir junto.
- **`GET /auth/check-email`** responde se um e-mail tem conta (passo 1 do
  cadastro). É enumeração consciente, limitada a 20/min por IP; o
  "esqueci a senha" e o reenvio não vazam. Se incomodar, mover a checagem
  para o `/register` (que já recusa duplicado) e tirar a rota.
- **Uploads**: não há rota que receba arquivo. O "adicionar imagem" do chat
  só mostra a pré-visualização no navegador e não envia nada. Quando passar
  a enviar, a rota precisa de tipo por assinatura (não pela extensão),
  tamanho máximo (o limite global de corpo é 1 MiB) e armazenamento fora do
  diretório servido.
- **Validação do Turnstile no app nativo** antes de ligar as chaves (§1).
