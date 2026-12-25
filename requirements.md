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

## Critérios de experiência

- Layout responsivo e confortável em portrait.
- Uma ação primária clara por tela.
- Valores monetários com `R$` e formatação brasileira.
- Cartões arredondados, alto contraste e navegação inferior consistente.
