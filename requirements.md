# Rápido Cash — requisitos do produto

## Objetivo

Aplicativo móvel em português brasileiro para motorista de aplicativo cobrar corridas rapidamente, com interface preta premium, destaques em verde `#22C55E`, logo oficial (fundo preto, raio verde, nome Rápido Cash) e integração produtiva real com o Mercado Pago.

## Regras obrigatórias de dados reais

1. Saldo de hoje, quantidade de corridas, ticket médio, histórico, meta do dia e última corrida começam zerados e vazios. Nenhum dado fictício ou de demonstração é exibido.
2. O Mercado Pago permanece como **Não conectada** até a conclusão real da autorização OAuth do motorista na conta dele. Tocar no botão inicia o fluxo OAuth oficial no navegador e nunca altera o estado localmente.
3. O Pix gera QR Code dinâmico real dentro do aplicativo via servidor (Mercado Pago Orders API, solução QR Code em produção) no valor exato da corrida. A confirmação do pagamento vem do servidor por notificação de webhook validada e conciliada com a API do Mercado Pago.
4. O saldo de hoje soma apenas cobranças reais confirmadas (Pix confirmado pelo servidor ou dinheiro confirmado pelo motorista).
5. O histórico exibe somente cobranças reais confirmadas dos aplicativos ligados em Ajustes. Aplicativos desligados não aparecem no histórico.

## Telas e fluxos

1. **Início**: saldo de hoje, corridas do dia, ticket médio, última cobrança confirmada (ou estado vazio aguardando corrida) e acessos rápidos para Meta do dia e Cobrança dividida.
2. **Receber corrida**: valor capturado, opção Pix com QR Code dinâmico, Cartão por aproximação desativado com etiqueta `EM BREVE` alinhada abaixo do texto e opção Dinheiro.
3. **Pix com QR Code**: gera pedido QR dinâmico real na conta Mercado Pago conectada do motorista, exibe o QR Code e o código copia e cola reais e aguarda confirmação automática do servidor via webhook.
4. **Dinheiro e troco**: calcula o troco em destaque a partir do valor entregue pelo passageiro e registra a cobrança real ao confirmar.
5. **Recibo**: mostra valor recebido, forma de pagamento, data/hora real, nome do motorista autenticado e ação para enviar o recibo no WhatsApp.
6. **Meta do dia**: valor feito real, meta configurável pelo motorista, barra de progresso com porcentagem na mesma linha da barra e estado vazio quando nenhuma meta foi definida.
7. **Cobrança dividida**: divide o valor total igualmente entre dois passageiros, gerando um QR Code Pix dinâmico separado para cada metade.
8. **Histórico**: agrupa cobranças reais confirmadas por aplicativo habilitado nos Ajustes, com valores alinhados à direita e cores fixas: 99 amarelo, RapidoCar azul, LOG Urbano laranja, MooveCar roxo, Urbano Norte verde, Te Levo azul claro e Particular vermelho.
9. **Ajustes**: login da conta do motorista, conexão/desconexão OAuth real do Mercado Pago, acesso à leitura automática por acessibilidade e interruptores dos aplicativos em que o motorista trabalha.

## Restrições de conteúdo e segurança

- Não mencionar valor por minuto.
- Não prometer teste grátis.
- Não incluir Uber em nenhuma tela, texto ou divulgação.
- Usar português brasileiro com acentos corretos.
- Nunca incluir credenciais do Mercado Pago (`CLIENT_ID` de troca, `CLIENT_SECRET`, `WEBHOOK_SECRET` ou tokens OAuth) no bundle do aplicativo móvel; toda autenticação e chamada ao Mercado Pago acontece somente no servidor.

## Fluxo Android de leitura automática

- Depois que o motorista finaliza a corrida no aplicativo de origem, o `AccessibilityService` nativo Android observa somente eventos de conteúdo/janela em contexto de finalização e extrai o valor final.
- Ao detectar um valor válido, abre o Rápido Cash pelo deep link `manuscomrapidocashapp://capture?amount=...&sourcePackage=...` e sobe diretamente na tela de gerar Pix já com o valor preenchido (ou na tela de recebimento se o Mercado Pago ainda não estiver conectado).
- Antes de ativar, o app exibe declaração de consentimento em destaque explicando o que lê, para quê lê, o que não lê e como desligar em Configurações → Acessibilidade → Rápido Cash.
