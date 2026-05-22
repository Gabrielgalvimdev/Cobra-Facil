create extension if not exists "pgcrypto";

create type public.loan_status as enum ('active', 'closed', 'late');
create type public.installment_status as enum ('pending', 'overdue', 'paid', 'sent', 'answered');
create type public.pix_key_type as enum ('cpf', 'cnpj', 'email', 'phone', 'random');
create type public.message_channel as enum ('whatsapp_business');

create table public.customers (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  full_name text not null,
  phone text not null,
  tag text,
  document text,
  address text,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.loans (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  customer_id uuid not null references public.customers(id) on delete cascade,
  principal numeric(12, 2) not null check (principal > 0),
  interest_rate_daily numeric(6, 3) not null default 0,
  daily_payment numeric(12, 2) not null check (daily_payment >= 0),
  total_amount numeric(12, 2) not null check (total_amount >= principal),
  installments_count integer not null check (installments_count > 0),
  start_date date not null,
  due_date date not null,
  status public.loan_status not null default 'active',
  notes text,
  payment_method text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.installments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  customer_id uuid not null references public.customers(id) on delete cascade,
  loan_id uuid not null references public.loans(id) on delete cascade,
  sequence integer not null check (sequence > 0),
  amount numeric(12, 2) not null check (amount > 0),
  due_date date not null,
  paid_at timestamptz,
  status public.installment_status not null default 'pending',
  whatsapp_message_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (loan_id, sequence)
);

create table public.payments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  customer_id uuid not null references public.customers(id) on delete cascade,
  loan_id uuid not null references public.loans(id) on delete cascade,
  installment_id uuid not null references public.installments(id) on delete cascade,
  amount numeric(12, 2) not null check (amount > 0),
  paid_at timestamptz not null default now(),
  notes text,
  created_at timestamptz not null default now()
);

create table public.pix_keys (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  label text not null,
  key_type public.pix_key_type not null,
  key_value text not null,
  owner_name text not null,
  is_default boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.message_templates (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  body text not null,
  channel public.message_channel not null default 'whatsapp_business',
  is_default boolean not null default false,
  media_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.message_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  customer_id uuid references public.customers(id) on delete set null,
  installment_id uuid references public.installments(id) on delete set null,
  channel public.message_channel not null default 'whatsapp_business',
  provider_message_id text,
  status text not null default 'queued',
  body text not null,
  sent_at timestamptz,
  answered_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.expenses (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  amount numeric(12, 2) not null check (amount > 0),
  expense_date date not null default current_date,
  category text,
  notes text,
  created_at timestamptz not null default now()
);

create table public.backup_jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  status text not null default 'pending',
  started_at timestamptz,
  finished_at timestamptz,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index customers_user_id_idx on public.customers(user_id);
create index loans_user_id_customer_id_idx on public.loans(user_id, customer_id);
create index installments_user_id_due_date_idx on public.installments(user_id, due_date);
create index installments_status_idx on public.installments(status);
create index payments_user_id_paid_at_idx on public.payments(user_id, paid_at);
create index expenses_user_id_expense_date_idx on public.expenses(user_id, expense_date);

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger customers_set_updated_at
before update on public.customers
for each row execute function public.set_updated_at();

create trigger loans_set_updated_at
before update on public.loans
for each row execute function public.set_updated_at();

create trigger installments_set_updated_at
before update on public.installments
for each row execute function public.set_updated_at();

create trigger pix_keys_set_updated_at
before update on public.pix_keys
for each row execute function public.set_updated_at();

create trigger message_templates_set_updated_at
before update on public.message_templates
for each row execute function public.set_updated_at();

alter table public.customers enable row level security;
alter table public.loans enable row level security;
alter table public.installments enable row level security;
alter table public.payments enable row level security;
alter table public.pix_keys enable row level security;
alter table public.message_templates enable row level security;
alter table public.message_logs enable row level security;
alter table public.backup_jobs enable row level security;
alter table public.expenses enable row level security;

create policy "customers owner access" on public.customers
for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

create policy "loans owner access" on public.loans
for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

create policy "installments owner access" on public.installments
for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

create policy "payments owner access" on public.payments
for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

create policy "pix keys owner access" on public.pix_keys
for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

create policy "message templates owner access" on public.message_templates
for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

create policy "message logs owner access" on public.message_logs
for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

create policy "backup jobs owner access" on public.backup_jobs
for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

create policy "expenses owner access" on public.expenses
for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
