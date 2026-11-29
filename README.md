# Fluxo Pix

Gateway de cobranças Pix com uma área para o vendedor e outra para a administração. A demonstração local permite emitir um QR Code, simular o pagamento e acompanhar o crédito na carteira. O backend usa Node.js, TypeScript, Express, PostgreSQL e Redis.

![Painel do vendedor no sandbox com gráfico de recebimentos e histórico de cobranças](docs/painel-vendedor.jpg)

| Para explorar | Onde começar |
|---|---|
| Subir a demonstração local | [Instruções com Docker Compose](#rodar-a-demonstração) |
| Integrar um cliente HTTP | [Rotas e exemplos JSON](API.md) |
| Entender o fluxo de confirmação e split | [Arquitetura](#arquitetura) e [esquema PostgreSQL](sql/001_gateway.sql) |
| Verificar idempotência, conciliação e permissões | [Testes](#verificação) |

## Rodar a demonstração

Requisitos locais para este caminho são Node.js 22.12+ e Docker com Compose v2. Execute na raiz do projeto.

```sh
npm run setup:demo
docker compose up --build -d
docker compose ps -a
```

O primeiro comando gera um `.env` exclusivo e se recusa a sobrescrever um existente. O Compose sobe PostgreSQL 16, Redis 7, uma inicialização de cadastros, a API e o worker. O bootstrap termina com código zero após criar o administrador, um vendedor, suas carteiras e uma conta de demonstração. O SQL de inicialização é aplicado a um volume PostgreSQL novo. Para subir somente os serviços de dados, use `docker compose up -d postgres redis` após gerar o ambiente.

Abra a [área do vendedor](http://127.0.0.1:3000/) para criar uma cobrança, consultar pendências, filtrar por data e status, exportar os resultados em CSV e imprimir o comprovante de um pagamento simulado. O extrato identifica somente os créditos da própria carteira. No Compose, entre com o `SELLER_TOKEN` do vendedor. O iniciador local vinculado a loopback abre a loja de demonstração diretamente.

A [área administrativa](http://127.0.0.1:3000/administracao) exige o `ADMIN_TOKEN` inclusive em localhost. Ali ficam receitas, tarifas, gestão de contas, alertas e a trilha de auditoria. **Sair** encerra o acesso da aba. O navegador guarda a credencial apenas em memória. Para copiar o token no PowerShell, execute o comando abaixo na pasta que contém o `.env` da instância.

```powershell
(Get-Content .env -Raw | ConvertFrom-StringData).ADMIN_TOKEN | Set-Clipboard
```

Para usar a API diretamente no PowerShell, use o token local para criar a cobrança e acompanhe os dois créditos.

```powershell
$apiBase = 'http://127.0.0.1:3000'
$pixConfig = Get-Content .env -Raw | ConvertFrom-StringData
$sellerHeaders = @{ Authorization = "Bearer $($pixConfig.SELLER_TOKEN)" }
$adminHeaders = @{ Authorization = "Bearer $($pixConfig.ADMIN_TOKEN)" }
$payment = Invoke-RestMethod "$apiBase/create-payment" -Method Post -Headers $sellerHeaders -ContentType 'application/json' -Body '{"external_id":"pedido-42","amount_cents":10000}'
$payment | Select-Object external_id, txid, status, net_cents
docker compose exec -T api node scripts/pay-demo.mjs $payment.txid
Invoke-RestMethod "$apiBase/payments/pedido-42" -Headers $sellerHeaders
Invoke-RestMethod "$apiBase/admin/profit" -Headers $adminHeaders
```

O saldo de taxas retorna `"50"` após o primeiro recebimento desse exemplo em um banco novo. Para simular um webhook perdido, crie outro pedido e execute `docker compose exec -T api node scripts/pay-demo.mjs TXID --sem-webhook`. O pedido aparece como pago após o worker consultar o PSP simulado. O QR do sandbox codifica um identificador local exclusivo para a cobrança. Para obter um QR pagável, configure um PSP.

## Arquitetura

```mermaid
flowchart LR
  V[Vendedor] --> E[API Express]
  A[Administrador] --> E
  P[PSP recebedor] -->|webhook autenticado| E
  E --> S[Serviços de cobrança e confirmação]
  W[Worker a cada 5 minutos] --> S
  S -->|lock com expiração| R[(Redis)]
  S -->|cobrança e consulta por txid| P
  S --> D[Repositórios]
  D --> G[(PostgreSQL)]
```

| Componente | Responsabilidade |
|---|---|
| `src/controllers` | Autenticação por papel, transporte HTTP, validação do cliente TLS e limites de corpo |
| `src/services` | Casos de uso de cobrança, administração, webhook e conciliação |
| `src/repositories` | Reservas, consultas com parâmetros, bloqueios, lançamentos e auditoria |
| `src/providers` | PSP simulado persistente e adaptador bancário de cobrança imediata |
| `sql/001_gateway.sql` | Entidades, chaves estrangeiras, índices, restrições e visão de saldo |
| `src/worker.ts` | Busca por vencimento em lotes de 16, com réplicas coordenadas por `SKIP LOCKED` |

### Do pedido ao crédito

1. A reserva usa `external_id` globalmente único. A mesma solicitação do mesmo vendedor retorna o mesmo `txid`. A API rejeita alterações de valor ou a reutilização por outro vendedor. Na mesma transação, fixa a tarifa vigente e compromete a capacidade diária do vendedor e da conta.
2. Cada vendedor tem uma conta ativa previamente vinculada. Ao esgotar o teto, a API retorna `409 daily_capacity_exceeded` e registra a ocorrência. O orçamento agregado acompanha o vendedor mesmo quando um administrador substitui sua conta. O dia da reserva usa o fuso `America/Sao_Paulo`. Uma reserva consome capacidade pelo restante daquele dia, inclusive quando a cobrança expira.
3. A chamada ao PSP ocorre fora da transação SQL. O gateway consulta o `txid` e cria a cobrança com `PUT` se ela ainda estiver em criação e o PSP responder 404. O QR entregue ao vendedor codifica o `pixCopiaECola` do PSP. Se a resposta se perder, o cliente recebe `202 creating` e pode consultar o mesmo pedido.
4. O webhook autentica a origem, verifica a assinatura sobre o corpo bruto e extrai os identificadores. O valor e a situação financeira vêm de uma nova consulta autenticada. Divergências de chave, valor, identidade ou recibo encaminham a cobrança para `review` e geram auditoria.
5. O lock Redis tem dono aleatório, TTL de 60 s e liberação condicional por Lua. A decisão financeira usa bloqueio de linha no PostgreSQL, unicidade do identificador de ponta a ponta e unicidade por cobrança e tipo de crédito. Um único commit grava os dois lançamentos, atualiza os saldos, marca a cobrança como paga e registra a auditoria. Falhas anteriores ao commit revertem todo o split.
6. O worker varre cobranças `creating` e `pending` nas janelas de cinco minutos. Cada lote recebe a próxima data de verificação antes das chamadas externas. Uma réplica que cair deixa o trabalho disponível na janela seguinte. O worker e o webhook executam o mesmo serviço de confirmação.

### Modelo financeiro e limites operacionais

Todos os valores de entrada são inteiros em centavos. O campo `fee_cents` de cada cobrança preserva a taxa histórica mesmo após alterações no nível do vendedor. A receita administrativa soma os lançamentos `admin_fee` efetivamente confirmados. A visão `wallet_balances` agrega até 64 linhas por carteira, distribuindo a contenção das atualizações da carteira administrativa. O limite diário ainda serializa reservas do mesmo vendedor para garantir que elas caibam na cota.

O split entregue é escritural. O Pix externo liquida integralmente na conta recebedora cadastrada no PSP. Um produto que também movimente a tarifa para outra conta bancária precisa de split nativo do PSP ou de um fluxo próprio de repasses e conciliação desses repasses. A receita de tarifas exclui despesas operacionais e custos bancários. Devoluções identificadas antes do crédito ficam em revisão. Estornos posteriores, MED e movimentação de saque exigem fluxos contábeis adicionais.

Os estados são `creating` (reserva durável), `pending` (cobrança emitida), `paid` (split contabilizado), `review` (divergência a investigar) e `closed` (remoção confirmada pelo PSP). Uma remoção preserva os dados e uma nova notificação autenticada ainda consulta o PSP. Se uma cobrança expirada continuar `ATIVA` no provedor, o worker mantém a consulta até uma situação conclusiva.

## Integração com PSP

O adaptador bancário usa OAuth2 client credentials, autenticação Basic do cliente no endpoint de token, escopos `cob.read cob.write`, mTLS e as operações `GET /cob/{txid}` e `PUT /cob/{txid}`. O perfil deve devolver `pixCopiaECola` e detalhar `pix[]` na consulta de uma cobrança concluída. Configure o prefixo completo da API do seu PSP em `PSP_BANCO_API_URL`. O contrato de cobrança e os detalhes de segurança dependem do PSP escolhido. [Especificação oficial da API Pix](https://github.com/bacen/pix-api/blob/master/openapi.yaml) · [Manual de Padrões para Iniciação do Pix](https://www.bcb.gov.br/content/estabilidadefinanceira/pix/Regulamento_Pix/II_ManualdePadroesparaIniciacaodoPix.pdf)

Use `.env.example` como inventário das variáveis do modo `bank`.

- **Credenciais e chaves.** Forneça o certificado, a chave privada e a CA como PEM codificado em base64. As chaves de cifra e de índice têm 32 bytes independentes em base64. A aplicação persiste chaves Pix e código copia e cola com AES-256-GCM, IV aleatório e contexto do registro como dado autenticado. A impressão HMAC permite detectar repetição de chave. Credenciais OAuth ficam na memória do processo, e o banco armazena o hash dos tokens de API de alta entropia. Proteja também os volumes e backups que contêm metadados financeiros.
- **Contas.** A equipe cadastra no ambiente `RECEIVER_<REF>_SELLER_ID`, `RECEIVER_<REF>_PROFILE` e `RECEIVER_<REF>_PIX_KEY` após verificar a titularidade com o PSP. O endpoint administrativo aceita a referência. Para provisionar outro vendedor, execute novamente o bootstrap com novo `SELLER_ID`, `SELLER_TOKEN`, limite e referência de recebedor. O bootstrap preserva cadastros existentes. Para desativar uma conta, use o endpoint administrativo e mantenha suas credenciais disponíveis para conciliar cobranças anteriores.
- **Rede.** O cliente bancário estabelece TLS diretamente com os endereços HTTPS configurados. No ambiente bancário, use egress com IP fixo declarado ao PSP. A API de entrada em modo `bank` serve HTTPS, exige cliente mTLS autorizado no webhook e verifica o IP do socket. Use encaminhamento de camada 4 que preserve o IP de origem ou terminação TLS na própria aplicação. Os cabeçalhos `X-Forwarded-For` não influenciam a decisão.
- **Webhooks.** Registre a URL no PSP para cada chave. O gateway aceita o sufixo `/pix` usado no callback. A assinatura de corpo Ed25519 no formato descrito em `API.md` é um contrato adicional desta implementação. Confirme o formato em homologação. Um PSP com outro esquema de assinatura precisa de adaptação do verificador. A CA de cliente deve ser dedicada ao emissor autorizado. O sandbox gera o par de assinatura localmente.
- **Operação.** A imagem aceita réplicas independentes de API e worker. O Compose usa uma porta de host fixa e uma instância por serviço para desenvolvimento. No ambiente de implantação, configure balanceador, um orçamento total de conexões PostgreSQL, Redis com failover, backups testados e alarmes por idade da cobrança pendente. Use papéis de banco distintos para migração e execução. Restrinja alteração e exclusão de lançamentos e auditoria pela conta da aplicação. Disponha de um plano de rotação e retenção das chaves antes de substituí-las, pois registros antigos dependem delas.

## Verificação

```sh
npm ci
npm test
```

A suíte unitária cobre assinatura e replay temporal, allowlist, cifra e interpretação do recibo. Para incluir o teste de integração, configure `TEST_DATABASE_URL` e `TEST_REDIS_URL` para serviços de teste. O executor cria e remove um schema PostgreSQL exclusivo e usa locks com identificadores aleatórios no Redis. O usuário de teste precisa de permissão para criar schemas. O teste de integração é marcado como ignorado quando essas URLs estão ausentes.

Com os dois serviços do Compose locais já ativos, em PowerShell:

```powershell
$pixConfig = Get-Content .env -Raw | ConvertFrom-StringData
$env:TEST_DATABASE_URL = $pixConfig.DATABASE_URL
$env:TEST_REDIS_URL = $pixConfig.REDIS_URL
npm ci
npm test
```

O teste de integração exercita a API HTTP com o PSP simulado, webhook concorrente com a conciliação, alteração de tarifa, replay, limite de capacidade e falha provocada entre os dois créditos. Com OpenSSL 3 disponível no PATH ou em `OPENSSL_BIN`, a suíte também testa o adaptador bancário contra um servidor HTTPS local com mTLS. Esse servidor aceita a criação e interrompe a resposta. O teste exige que a tentativa seguinte recupere a cobrança sem emitir uma segunda. A homologação com credenciais reais e a medição de vazão no ambiente de destino são etapas independentes.

Consulte [os contratos HTTP e os exemplos JSON](API.md).
