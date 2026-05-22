# Cobra Fácil 1.0 - Supabase

Use `cobra_facil_1_schema.sql` para criar a estrutura principal com os nomes finais:

- `users`
- `clients`
- `loans`
- `installments`
- `payments`
- `message_templates`
- `whatsapp_logs`
- `pix_settings`

O schema inclui RLS por usuário, cálculo automático de juros, atualização de valores pagos/restantes e funções auxiliares para mensagens PIX.

## Variáveis das Edge Functions

Configure no Supabase:

- `WHATSAPP_TOKEN`
- `WHATSAPP_PHONE_NUMBER_ID`
- `WHATSAPP_BUSINESS_ACCOUNT_ID`
- `WHATSAPP_NUMBER`
- `SUPABASE_URL`
- `SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY`
- `WHATSAPP_WEBHOOK_VERIFY_TOKEN`
- `PIX_KEY`
- `PIX_NAME`
- `DEFAULT_INTEREST_RATE`

## Edge Functions

- `send-collection`: envia uma cobrança individual.
- `send-collection-batch`: envia cobranças pendentes/em atraso em lote.
- `send-whatsapp-message`: função genérica usada pelo app para texto, imagem e figurinha.
- `send-daily-automatic`: função pronta para cron diário de cobranças pendentes.
- `whatsapp-webhook`: registra respostas recebidas do WhatsApp e muda status para `respondido`.
