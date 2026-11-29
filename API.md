# Contratos HTTP

A demonstração atende em `http://127.0.0.1:3000`. Envie JSON com `Content-Type: application/json`. Vendedores e administradores usam `Authorization: Bearer <token>`. Identificadores de usuários e contas são UUIDs. As respostas usam centavos de real. Agregados, limites de conta e IDs de auditoria são strings decimais para preservar a precisão dos inteiros do PostgreSQL.

## Criar e consultar uma cobrança

A demonstração tem dois painéis. O vendedor entra por `GET /` e acessa `/loja/*`. Cada consulta usa a identidade do vendedor autenticado. A instância explícita de demonstração em loopback oferece acesso direto a um vendedor de teste. O administrador entra por `GET /administracao`. Todas as leituras e alterações em `/panel/*` exigem token administrativo, inclusive no computador local. Ambos os painéis exigem `X-Pix-Panel: 1` nas chamadas de dados.

| Recurso do vendedor | Uso |
|---|---|
| `GET /loja/overview?days=7` | Contadores, carteira própria e série de 7 ou 30 dias |
| `GET /loja/payments` | Filtros por `q`, `status`, `from`, `to` e `page`. Use `status=open` para todas as pendentes, inclusive em criação. As datas de emissão são inclusivas no fuso de São Paulo. |
| `GET /loja/export.csv` | Exporta até 10.000 linhas com os mesmos filtros. Acima do limite, a API solicita um intervalo menor. |
| `GET /loja/ledger` | Extrato exclusivo dos créditos líquidos do vendedor |
| `POST /loja/payments`, `GET /loja/payments/{id}` | Emissão e consulta do próprio pedido |
| `POST /loja/payments/{id}/simulate` | Confirmação fictícia da própria cobrança no sandbox |
| `GET /panel/audit?before=123` | Histórico administrativo paginado, exclusivo do administrador |

**POST /create-payment** · Vendedor. A combinação de vendedor, valor e `external_id` deve ser a mesma em todas as tentativas. O identificador externo aceita até 120 letras ASCII, dígitos, hífens ou sublinhados. O valor máximo é 99.999.999 centavos e deve superar a tarifa do nível.

Entrada de um pedido de R$ 100,00:

```json
{"external_id":"pedido-42","amount_cents":10000}
```

Resposta `201` para uma nova cobrança disponível. Os dois campos de QR estão abreviados no exemplo.

```json
{
  "external_id":"pedido-42",
  "txid":"8b072e7c54bc41fc8ba2170b620c754e",
  "status":"pending",
  "amount_cents":10000,
  "net_cents":9950,
  "paid_at":null,
  "end_to_end_id":null,
  "pix_copy_paste":"000201...",
  "qr_png_data_url":"data:image/png;base64,iVBOR..."
}
```

A repetição retorna `200` quando o estado já está disponível. Se o PSP ainda não respondeu, o gateway retorna `202` com `status: "creating"` e ambos os campos de QR nulos. Consulte o pedido pelo identificador original. Conflito de parâmetros, conta indisponível ou limite diário esgotado retornam `409`. Valor igual ou inferior à tarifa retorna `422`.

**GET /payments/{external_id}** · Vendedor. Requisição sem corpo. Retorna `200` com os mesmos campos, limitada ao próprio vendedor. Exemplo após confirmação:

```json
{
  "external_id":"pedido-42",
  "txid":"8b072e7c54bc41fc8ba2170b620c754e",
  "status":"paid",
  "amount_cents":10000,
  "net_cents":9950,
  "paid_at":"2026-11-28T18:05:22.000Z",
  "end_to_end_id":"E00000000202611281805abcdefghijk",
  "pix_copy_paste":null,
  "qr_png_data_url":null
}
```

## Receber um webhook

**POST /webhook** ou **POST /webhook/pix** · PSP. A allowlist CIDR considera o endereço do socket. O modo bancário exige mTLS com CA de cliente configurada. O corpo JSON deve ter no máximo 64 KiB e incluir de 1 a 100 itens em `pix`.

```json
{"pix":[{"txid":"8b072e7c54bc41fc8ba2170b620c754e"}]}
```

O emissor envia `X-Pix-Timestamp` com o tempo Unix em segundos e `X-Pix-Signature` com a assinatura Ed25519 em base64 padrão. Os bytes assinados são o timestamp ASCII, um ponto ASCII e o corpo bruto em UTF-8, nessa ordem. A tolerância é de 300 segundos para ambos os lados. A chave pública de verificação é configurada no ambiente. A assinatura deve ser recalculada ao reenviar após essa janela. Repetições dentro da janela chegam ao mesmo processamento idempotente.

A resposta de sucesso é `204`, com corpo vazio. Um aviso assinado para um identificador desconhecido gera auditoria. Dados do pagador e valor presentes na notificação não autorizam créditos. Uma consulta ao PSP determina o estado. Origem ou certificado recusado retorna `403`, assinatura inválida retorna `401` e indisponibilidade ou processamento concorrente retorna `503`. O emissor pode repetir o lote em caso de falha parcial.

## Administração

Todos os endpoints desta seção exigem o token administrativo.

| Método e caminho | Entrada | Resposta JSON de sucesso |
|---|---|---|
| GET `/admin/profit` | Sem corpo | `{"gross_fee_revenue_cents":"50","paid_count":"1"}` |
| PUT `/admin/fees/premium` | `{"fee_cents":35}` | `{"tier":"premium","fee_cents":35}` |
| PUT `/admin/users/{seller_id}/tier` | `{"tier":"premium"}` | `{"seller_id":"00000000-0000-4000-8000-000000000002","tier":"premium"}` |
| POST `/admin/accounts` | `{"seller_id":"00000000-0000-4000-8000-000000000002","key_ref":"LOJA","daily_limit_cents":5000000}` | `201` com o objeto de conta mostrado abaixo |
| GET `/admin/accounts?limit=50` | Sem corpo. Use `after=<uuid>` com o último ID recebido para avançar | `{"items":[...]}` com os objetos de conta |
| DELETE `/admin/accounts/{id}` | Sem corpo | `{"id":"19bd4693-1989-413b-8546-837dc9acc51e","active":false}` |
| GET `/admin/suspicious?limit=50` | Sem corpo. Use `before=<id>` com o último ID recebido para avançar | `{"items":[...]}` com eventos de auditoria |
 
**Objeto de conta** retornado na criação e na listagem:

```json
{
  "id":"19bd4693-1989-413b-8546-837dc9acc51e",
  "seller_id":"00000000-0000-4000-8000-000000000002",
  "profile":"BANCO",
  "daily_limit_cents":"5000000",
  "active":true
}
```

A referência `LOJA` deve estar previamente associada no ambiente ao vendedor, à chave Pix e ao perfil do PSP. A inserção falha com `409` se já houver conta ativa para o vendedor ou se a chave já tiver sido cadastrada. A remoção é lógica. Os limites de paginação aceitam valores de 1 a 100 e usam 50 como padrão. A soma em `/admin/profit` considera a tarifa histórica de cada pagamento confirmado, inclusive quando as tarifas variam por nível.

**Exemplo de ocorrência** na listagem administrativa:

```json
{
  "items":[{
    "id":"18",
    "event":"payment_review",
    "actor_id":null,
    "transaction_id":"75f04291-72db-467c-81f9-f7aae6cc7f21",
    "created_at":"2026-11-28T18:04:13.000Z",
    "details":{"reason":"receipt_mismatch_or_refund"}
  }]
}
```

O log inclui também `large_amount`, `capacity_denied`, `invalid_webhook_signature` e `unmatched_webhook`. Investigue uma divergência usando o `txid`, o extrato do PSP e os lançamentos da cobrança. O sistema preserva em `review` os casos que precisam de decisão operacional.

## Operação e simulador

| Método e caminho | Acesso e entrada | Saída |
|---|---|---|
| GET `/ready` | Sem autenticação ou corpo | `200 {"ready":true}` quando PostgreSQL e Redis respondem |
| POST `/sandbox/receipts/{txid}` | Administrador, apenas em sandbox, sem corpo | `200 {"txid":"8b072e7c54bc41fc8ba2170b620c754e","end_to_end_id":"E00000000202611281805abcdefghijk"}` |

O simulador confirma o recebimento no lado do PSP de testes. O webhook ou o worker ainda precisa consultar esse registro para efetuar os créditos.

## Erros

O envelope de erro tem a forma `{"error":"daily_capacity_exceeded"}`. As respostas omitem tokens, dados do pagador, chaves Pix e mensagens internas do PostgreSQL ou do PSP.

| HTTP | Quando ocorre |
|---|---|
| 400 | Campos inválidos, JSON malformado ou formato incompatível |
| 401 / 403 | Credencial inválida, papel insuficiente ou origem do callback recusada |
| 404 | Recurso desconhecido ou cobrança fora do escopo do vendedor |
| 409 | Conflito de identificador, titularidade ativa ou capacidade da conta/vendedor |
| 413 / 415 | Corpo acima do limite, tipo de webhook ou codificação incompatível |
| 422 | Recebedor sem vínculo configurado ou valor insuficiente para a tarifa |
| 503 | Dependência indisponível ou confirmação simultânea em andamento |
