alter table public.whatsapp_logs
add column if not exists message_id text,
add column if not exists from_phone text,
add column if not exists to_phone text,
add column if not exists installment_id uuid references public.installments(id) on delete set null,
add column if not exists message_text text,
add column if not exists raw_payload jsonb;

alter table public.whatsapp_logs
drop constraint if exists whatsapp_logs_status_check;

alter table public.whatsapp_logs
add constraint whatsapp_logs_status_check
check (status in ('pendente', 'enviado', 'respondido', 'erro', 'aguardando_confirmacao', 'entregue', 'lido'));

alter table public.message_templates
drop constraint if exists message_templates_type_check;

alter table public.message_templates
add constraint message_templates_type_check
check (type in ('cobranca', 'pix', 'confirmacao_pagamento', 'confirmacao_midia', 'atraso', 'resposta'));

alter table public.installments
drop constraint if exists installments_status_check;

alter table public.installments
add constraint installments_status_check
check (status in ('pendente', 'atraso', 'pago', 'respondido', 'enviado', 'aguardando_confirmacao', 'cancelado'));

alter table public.loans
drop constraint if exists loans_status_check;

alter table public.loans
add constraint loans_status_check
check (status in ('pendente', 'atraso', 'pago', 'respondido', 'enviado', 'aguardando_confirmacao', 'cancelado'));

create unique index if not exists whatsapp_logs_message_id_idx
  on public.whatsapp_logs(message_id)
  where message_id is not null;

create index if not exists whatsapp_logs_from_phone_idx
  on public.whatsapp_logs(from_phone, created_at);

create index if not exists whatsapp_logs_installment_idx
  on public.whatsapp_logs(installment_id);

create table if not exists public.whatsapp_webhook_events (
  id uuid primary key default gen_random_uuid(),
  event_id text not null unique,
  user_id uuid references public.users(id) on delete set null,
  client_id uuid references public.clients(id) on delete set null,
  loan_id uuid references public.loans(id) on delete set null,
  installment_id uuid references public.installments(id) on delete set null,
  event_type text not null,
  message_id text,
  from_phone text,
  to_phone text,
  message_text text,
  status text,
  error_message text,
  raw_payload jsonb not null,
  created_at timestamptz not null default now()
);

create index if not exists whatsapp_webhook_events_created_at_idx
  on public.whatsapp_webhook_events(created_at desc);

create index if not exists whatsapp_webhook_events_user_idx
  on public.whatsapp_webhook_events(user_id, created_at desc);

create table if not exists public.last_customer_replies (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  loan_id uuid references public.loans(id) on delete set null,
  installment_id uuid references public.installments(id) on delete set null,
  from_phone text not null,
  message_id text,
  message_text text,
  reply_status text not null default 'respondido',
  replied_at timestamptz not null default now(),
  raw_payload jsonb,
  created_at timestamptz not null default now(),
  unique (client_id)
);

create index if not exists last_customer_replies_user_idx
  on public.last_customer_replies(user_id, replied_at desc);

alter table public.whatsapp_webhook_events enable row level security;
alter table public.last_customer_replies enable row level security;

drop policy if exists "whatsapp_webhook_events owner access" on public.whatsapp_webhook_events;
create policy "whatsapp_webhook_events owner access"
on public.whatsapp_webhook_events
for select
using (auth.uid() = user_id);

drop policy if exists "last_customer_replies owner access" on public.last_customer_replies;
create policy "last_customer_replies owner access"
on public.last_customer_replies
for all
using (auth.uid() = user_id)
with check (auth.uid() = user_id);
