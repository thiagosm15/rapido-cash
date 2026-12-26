# Rápido Cash — arquitetura e design

## Arquitetura

- **Stack Mobile**: Expo SDK 58, Expo Router, React Native, TypeScript, NativeWind e cliente tRPC com autenticação Bearer (nativo) / cookie (web).
- **Identificação do app**: nome `Rápido Cash`, slug EAS `terminal`, pacote Android/iOS `com.rapidocash.app`, scheme de deep link `manuscomrapidocashapp`.
- **Backend produtivo**: Express + tRPC + Drizzle ORM (MySQL gerenciado) servido em `https://terminal-uqstoze4.manus.space` (porta local `3000` no preview).
- **Segurança de segredos**:
  - `RAPIDO_CASH_MP_CLIENT_ID`, `RAPIDO_CASH_MP_CLIENT_SECRET`, `RAPIDO_CASH_MP_WEBHOOK_SECRET` e `RAPIDO_CASH_TOKEN_ENCRYPTION_KEY` existem exclusivamente no ambiente do servidor.
  - Tokens OAuth (`access_token` e `refresh_token`) de cada motorista são armazenados criptografados com AES-256-GCM (chave de 32 bytes derivada via HKDF-SHA256) na tabela `mp_accounts`.
- **Fluxo OAuth do Mercado Pago**:
  - O motorista autenticado solicita `mercadopago.startOAuth`; o servidor cria um `state` aleatório de uso único (`mp_oauth_states`, expiração de 10 minutos) e retorna a URL oficial `https://auth.mercadopago.com/authorization`.
  - O callback `GET /api/mercadopago/oauth/callback` valida e consome o `state` (fail-closed), troca o `code` em `POST https://api.mercadopago.com/oauth/token` (`test_token: "false"`), consulta `GET /users/me`, descobre ou provisiona loja/caixa (Store/POS) para o modo QR dinâmico e redireciona o motorista de volta ao aplicativo (`manuscomrapidocashapp://mp-callback?status=connected`).
- **Fluxo de QR Code Dinâmico e Webhook**:
  - `mercadopago.createPixCharge` renova o token se necessário, garante o `external_pos_id` da conta do motorista e cria um pedido dinâmico via `POST https://api.mercadopago.com/v1/orders` (`type: "qr"`, `config.qr.mode: "dynamic"`), persistindo a cobrança como `pending` em `charges` com o `qr_data` real.
  - `POST /api/mercadopago/webhook` valida a assinatura HMAC-SHA256 do cabeçalho `x-signature` com `RAPIDO_CASH_MP_WEBHOOK_SECRET` (fail-closed: rejeita assinaturas inválidas ou ausência de segredo), consulta o estado autoritativo em `GET https://api.mercadopago.com/v1/orders/{id}` e atualiza a cobrança para `paid` de forma idempotente.
  - A tela de Pix acompanha o status pelo servidor (`mercadopago.getChargeStatus`) e abre o Recibo automaticamente quando o pagamento é confirmado.
- **Captura Android via AccessibilityService**:
  - O config plugin `plugins/withRapidocashAccessibility.js` gera `RapidocashAccessibilityService.kt`, o manifesto e `rapidocash_accessibility_service_config.xml`.
  - O deep link `manuscomrapidocashapp://capture?amount=...&sourcePackage=...` preenche o valor real da corrida e abre a tela de cobrança Pix.

## Design

### Movimento

**Caixa noturno utilitário**: interface financeira de alto contraste para leitura rápida durante o turno do motorista, com fundo preto profundo (`#080A09`), cartões arredondados e verde proprietário `#22C55E`.

### Princípios

1. Ação imediata: CTAs grandes, fluxo linear e zero ruído visual.
2. Números reais em destaque: valores monetários em `R$` com formatação brasileira e contraste máximo.
3. Transparência de estado: conexão do Mercado Pago, aguardando confirmação Pix e histórico filtrado por aplicativos ligados sempre refletem o estado real do servidor.

### Wordmark, logo e cor proprietária

A marca usa a logo oficial do Rápido Cash (`assets/images/rapidocash-logo.png`: fundo preto, raio verde, símbolo monetário e nome Rápido Cash) tanto nos ícones nativos quanto no cabeçalho do aplicativo. A cor proprietária é `#22C55E`.
