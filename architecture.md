# Terminal — arquitetura e design

## Arquitetura

- Stack fixa: Expo Router, React Native, TypeScript e NativeWind do starter Mobile Dev.
- A experiência principal vive em `app/(tabs)/index.tsx`, com roteamento de telas internas controlado por estado local para manter o fluxo de cobrança rápido e sem transições profundas.
- A navegação persistente tem quatro destinos: Início, Histórico, Meta e Ajustes. Receber corrida, QR Code, Dinheiro, Troco, Recibo e Cobrança dividida são estados de fluxo acessados pelo Início.
- A primeira versão usa dados locais demonstrativos e uma matriz QR visual derivada do payload Pix exibido. O ponto de integração de produção é a autorização OAuth oficial do Mercado Pago no servidor, sem segredos no bundle nativo.
- O Android usa o config plugin `plugins/withRapidocashAccessibility.js` para gerar um `AccessibilityService` restrito a eventos de janela/conteúdo e marcadores de finalização. O serviço extrai apenas um valor monetário, evita gestos e abre o deep link `manuscomrapidocashapp://capture?amount=...`; o listener do app encaminha essa captura para a tela de recebimento.
- Como a Accessibility API é regulada pela Google Play, o produto mantém divulgação em destaque, consentimento acionável, ativação manual e instruções de desligamento. A declaração de política da Play Console e a validação em um APK Android real são obrigatórias antes da distribuição.
- Os listeners `api` e `metro` do template continuam sendo gerenciados pela plataforma nas portas fixas 3000 e 8081.

## Design

### Movimento

**Terminal nocturno utilitário**: uma interface de operação financeira inspirada em painéis de caixa premium, com contraste alto, hierarquia tipográfica forte e acentos verdes precisos.

### Princípios

1. O próximo toque é sempre óbvio: CTAs grandes, rótulos curtos e fluxo linear.
2. Dinheiro é o protagonista: valores em display grande, alinhados e com contraste máximo.
3. Densidade controlada: cartões arredondados agrupam contexto sem parecer planilha.
4. Confiança operacional: estados de conexão, método de pagamento e situação da cobrança ficam visíveis.

### Filosofia de cor

O preto esverdeado reduz a sensação de brilho em uso noturno e faz o verde `#22C55E` funcionar como uma luz de status: reservado para ação, confirmação e progresso. Tons neutros verdes ajudam a separar camadas sem criar ruído. Cores dos aplicativos são fixas e aparecem apenas como marcadores de origem no histórico.

### Paradigma de layout

Painel vertical com cabeçalho curto, blocos horizontais de resumo e uma única ação primária por tela. O conteúdo se ancora à esquerda para leitura com uma mão; valores e totais usam alinhamento à direita quando a comparação pede escaneabilidade.

### Elementos de assinatura

- Marca em forma de terminal: quadrado verde com símbolo `T` em negativo.
- Cartões com raio 22 e borda verde-neutra sutil.
- Linha de progresso e selos de estado usando o mesmo verde de ação.

### Interação e animação

Toques reduzem levemente a opacidade do botão; mudanças de tela devem usar entrada curta e discreta. Não há animações decorativas em dados financeiros. O QR permanece estável para facilitar leitura pela câmera.

### Tipografia

Usar a família de sistema do React Native para renderização consistente. Títulos em peso 700, corpo em 500 e valores em 800. Valores principais entre 36–48 px; texto de apoio entre 12–15 px. Acentos e capitalização seguem português brasileiro.

### Essência da marca

**Terminal é o caixa de bordo do motorista:** rápido, claro e confiável no momento da cobrança. Personalidade: direto, premium, cuidadoso.

### Voz

CTAs usam verbos objetivos — “Receber agora”, “Confirmar dinheiro”, “Enviar no WhatsApp”. Microcopy reduz ansiedade — “Pix pronto para leitura” e “Cartão por aproximação ficará disponível em breve”.

### Wordmark e cor proprietária

O wordmark é “Terminal” com a marca quadrada `T` verde, como uma janela de comando. A cor proprietária é `#22C55E`, aplicada com parcimônia para preservar o caráter premium.
