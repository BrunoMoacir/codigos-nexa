# Preparação do login com Google — etapa 1

Esta etapa configura o cliente OAuth no Google Cloud e registra o ID público
nos ambientes do projeto. Ainda não habilita o login: a validação do token e
a criação/vinculação de contas serão implementadas nas etapas seguintes.

## Cliente OAuth Web

No Google Cloud Console, selecione ou crie o projeto da Nexa e configure a
tela de consentimento OAuth:

- Tipo de usuário: **Externo** para permitir contas Google fora da organização.
- Durante os testes, mantenha o app em modo de teste e adicione como usuários
  de teste somente as contas que participarão da validação.
- Nome do app e e-mail de suporte: use os dados oficiais da Nexa.
- Escopos: limitar a `openid`, `email` e `profile`; não solicitar acesso ao
  Gmail, Drive ou outros dados.

Crie uma credencial OAuth do tipo **Aplicativo da Web**. Para o fluxo planejado
(botão do Google com retorno de ID token ao frontend, enviado ao backend para
validação), configure as **origens JavaScript autorizadas**:

| Ambiente | Origem |
|---|---|
| Desenvolvimento | `http://localhost:3000` |
| Desenvolvimento (quando acessado pelo IP local) | `http://127.0.0.1:3000` |
| Produção | adicionar a origem HTTPS exata do frontend após confirmar o domínio |

Esse fluxo não usa redirecionamento OAuth de servidor, portanto não requer
**URIs de redirecionamento autorizados**. Não adicione curingas, caminhos ou
URLs HTTP de produção. Se a implementação futura mudar para um fluxo de
redirecionamento, revisar esta configuração antes de habilitá-lo.

## Configuração da aplicação

O Google Client ID é identificador público, não é uma senha. Configure o mesmo
valor nos ambientes correspondentes:

- Backend local (`backend/.env`, arquivo ignorado pelo Git):
  `GOOGLE_CLIENT_ID=<client-id>.apps.googleusercontent.com`
- Frontend local (`frontend-react/.env.development`):
  `VITE_GOOGLE_CLIENT_ID=<client-id>.apps.googleusercontent.com`
- Railway: `GOOGLE_CLIENT_ID` no serviço backend e
  `VITE_GOOGLE_CLIENT_ID` no serviço frontend antes de gerar o bundle.

O projeto mantém esses campos vazios por padrão; não copie credenciais reais
para arquivos versionados. O fluxo planejado não precisa de `client_secret`.
Se o Google Cloud Console gerar um segredo, não o inclua no frontend, em
arquivos `.env.example`, no Git ou em mensagens.

## Pendências para concluir esta etapa

- Criar/configurar o projeto Google Cloud, tela de consentimento e cliente Web.
- Confirmar o domínio de produção do frontend; o exemplo Railway atual ainda
  usa um domínio placeholder, então nenhuma origem de produção foi inventada.
- Preencher os dois Client IDs nos ambientes locais e os equivalentes no
  Railway. O frontend requer rebuild depois de alterar `VITE_GOOGLE_CLIENT_ID`.
- Testar a abertura do botão/origem nos ambientes configurados quando a
  implementação do login estiver pronta.
