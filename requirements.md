# Terminal — requisitos do produto

## Objetivo

Aplicativo móvel em português brasileiro para motorista de aplicativo cobrar corridas rapidamente, com interface preta premium e destaques em verde `#22C55E`.

## Requisitos funcionais

1. Início mostra saldo de hoje, quantidade de corridas, corrida finalizada com valor e ação “Receber agora”.
2. Receber corrida mostra o valor e oferece Pix com QR Code, Dinheiro e Cartão por aproximação desativado com etiqueta “EM BREVE” posicionada abaixo do texto.
3. Dinheiro mostra valor entregue, valor da corrida e troco destacado.
4. Recibo mostra valor, forma de pagamento, data, nome do motorista e ação para enviar no WhatsApp.
5. Meta do dia mostra valor feito, meta, barra de progresso e porcentagem na mesma linha da barra.
6. Cobrança dividida mostra dois passageiros pagando metade cada um e Pix separado.
7. Histórico agrupa corridas por aplicativo com valores alinhados à direita e cores fixas: 99 amarelo, RapidoCar azul, LOG Urbano laranja, MooveCar roxo, Urbano Norte verde, Te Levo azul claro e Particular vermelho.
8. Configurações mostram ação para conectar a conta própria do Mercado Pago e interruptores dos aplicativos em que o motorista trabalha.
9. O Pix deve ser apresentado dentro do aplicativo, com payload e QR Code vinculados ao valor da corrida. A autorização oficial OAuth do Mercado Pago deve ser concluída antes do uso de produção.

## Restrições de conteúdo

- Não mencionar valor por minuto.
- Não prometer teste grátis.
- Não incluir Uber em nenhuma tela, texto ou divulgação.
- Usar português brasileiro com acentos corretos.
- Não prometer abertura do Point Tap com valor inserido enquanto a confirmação oficial não existir.

## Fluxo Android de leitura automática

- Depois que o motorista finaliza a corrida no aplicativo de origem, o serviço nativo Android observa somente eventos de conteúdo/finalização e procura o texto do valor final.
- Ao encontrar um valor válido em um contexto de finalização, o serviço abre o Rápido Cash por deep link e preenche o valor na tela de recebimento Pix.
- O serviço não executa cliques, gestos ou decisões autônomas e não deve capturar mensagens, contatos, localização, senhas ou conteúdo não relacionado ao valor final.
- Antes da ativação, o app exibe uma divulgação em destaque explicando o que é lido, a finalidade, o que não é lido e como desligar em Configurações → Acessibilidade → Rápido Cash. O usuário precisa marcar o consentimento e habilitar o serviço manualmente no Android.
- A implementação usa um config plugin Expo que gera o `AccessibilityService`, seu manifesto e o XML de configuração durante o prebuild Android. A publicação exige declaração específica da Accessibility API na Play Console e pode ser recusada pela política da Google Play.

## Critérios de experiência

- Layout responsivo e confortável em portrait.
- Uma ação primária clara por tela.
- Valores monetários com `R$` e formatação brasileira.
- Cartões arredondados, alto contraste e navegação inferior consistente.
