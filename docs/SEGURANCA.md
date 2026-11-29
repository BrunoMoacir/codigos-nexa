# Nexa — Modelo de Segurança

> Auditoria e hardening de 2026-07-12. Este documento é o mapa vivo do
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

## 2. Autorização

- `require_owner` em todos os endpoints de dados: o `user_id` do path
  precisa ser o dono do token (403 caso contrário).
- Recursos aninhados verificam dono do objeto (ex: simulações do
  Architect comparam `sim.user_id` com o usuário autenticado).
- **Chat/LLM**: o `user_id` autenticado é injetado como contexto imutável
  do sistema; o agente é instruído a ignorar qualquer user_id vindo da
  mensagem (mitigação de prompt injection nas 28 tools).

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

## 4. Transporte e headers

Middleware global (`app/main.py`):
`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
`Referrer-Policy: no-referrer`, `Permissions-Policy` restritiva,
`Cross-Origin-Opener-Policy: same-origin`, CSP estrito
(`default-src 'none'`) para a API e relaxado apenas em `/docs`/`/redoc`
(Swagger usa CDN). **HSTS** (2 anos, includeSubDomains) apenas em
produção. CORS: `*` só em dev; produção exige `ALLOWED_ORIGINS` (validator
recusa boot com `*`).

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
5/min, login 10/min, refresh 20/min. Nos testes o limiter é desativado
pelo conftest (4 instâncias).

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
2. `git rm --cached .env` + commit (tira o arquivo do versionamento;
   o local continua funcionando).
3. Se o repositório for público ou for tornado público: reescrever o
   histórico (`git filter-repo --path .env --invert-paths` e equivalente
   para o example) e forçar push — com repo privado, a rotação (passo 1)
   é o mitigador suficiente.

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
