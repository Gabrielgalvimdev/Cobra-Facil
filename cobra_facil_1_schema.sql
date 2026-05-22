create extension if not exists "pgcrypto";

create table if not exists public.users (
  id uuid primary key references auth.users(id) on delete cascade,
  phone text not null unique,
  name text,
  created_at timestamptz not null default now()
);

create table if not exists public.clients (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  name text not null,
  phone text not null,
  tag text,
  notes text,
  created_at timestamptz not null default now()
);

create table if not exists public.loans (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  principal_amount numeric(12, 2) not null check (principal_amount > 0),
  interest_rate numeric(8, 4) not null default 0,
  interest_type text not null default 'diario'
    check (interest_type in ('diario', 'simples', 'fixo')),
  total_amount numeric(12, 2) not null default 0,
  paid_amount numeric(12, 2) not null default 0,
  remaining_amount numeric(12, 2) not null default 0,
  start_date date not null default current_date,
  due_date date not null,
  status text not null default 'pendente'
    check (status in ('pendente', 'atraso', 'pago', 'respondido', 'enviado', 'cancelado')),
  notes text,
  created_at timestamptz not null default now()
);

create table if not exists public.installments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  loan_id uuid not null references public.loans(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  installment_number integer not null check (installment_number > 0),
  amount numeric(12, 2) not null check (amount > 0),
  due_date date not null,
  paid_date timestamptz,
  status text not null default 'pendente'
    check (status in ('pendente', 'atraso', 'pago', 'respondido', 'enviado', 'cancelado')),
  payment_method text default 'PIX'
    check (payment_method in ('PIX', 'dinheiro', 'transferencia')),
  created_at timestamptz not null default now(),
  unique (loan_id, installment_number)
);

create table if not exists public.payments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  loan_id uuid not null references public.loans(id) on delete cascade,
  installment_id uuid references public.installments(id) on delete set null,
  amount numeric(12, 2) not null check (amount > 0),
  payment_method text not null default 'PIX'
    check (payment_method in ('PIX', 'dinheiro', 'transferencia')),
  paid_at timestamptz not null default now(),
  notes text,
  created_at timestamptz not null default now()
);

create table if not exists public.message_templates (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  type text not null
    check (type in ('cobranca', 'pix', 'confirmacao_pagamento', 'atraso', 'resposta')),
  title text not null,
  content text not null,
  media_url text,
  created_at timestamptz not null default now(),
  unique (user_id, type, title)
);

create table if not exists public.whatsapp_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  client_id uuid references public.clients(id) on delete set null,
  loan_id uuid references public.loans(id) on delete set null,
  message_type text not null default 'cobranca',
  status text not null default 'pendente'
    check (status in ('pendente', 'enviado', 'respondido', 'erro')),
  sent_at timestamptz,
  replied_at timestamptz,
  response_text text,
  created_at timestamptz not null default now()
);

create table if not exists public.pix_settings (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  pix_key text not null,
  pix_name text not null,
  bank_name text,
  city text,
  created_at timestamptz not null default now(),
  unique (user_id)
);

create index if not exists clients_user_id_idx on public.clients(user_id);
create index if not exists clients_phone_idx on public.clients(phone);
create index if not exists loans_user_client_idx on public.loans(user_id, client_id);
create index if not exists loans_status_idx on public.loans(status);
create index if not exists installments_loan_idx on public.installments(loan_id, installment_number);
create index if not exists installments_user_due_status_idx on public.installments(user_id, due_date, status);
create index if not exists payments_user_paid_at_idx on public.payments(user_id, paid_at);
create index if not exists whatsapp_logs_user_client_idx on public.whatsapp_logs(user_id, client_id, created_at);

create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.users (id, phone, name)
  values (
    new.id,
    coalesce(new.phone, new.raw_user_meta_data->>'phone', ''),
    coalesce(new.raw_user_meta_data->>'name', 'Usuário principal')
  )
  on conflict (id) do update set
    phone = excluded.phone,
    name = coalesce(public.users.name, excluded.name);

  return new;
end;
$$;

drop trigger if exists on_auth_user_created_cobra_facil on auth.users;
create trigger on_auth_user_created_cobra_facil
after insert on auth.users
for each row execute function public.handle_new_auth_user();

create or replace function public.calculate_loan_total(
  principal numeric,
  interest_rate numeric,
  interest_type text,
  start_date date,
  due_date date
)
returns numeric
language plpgsql
immutable
as $$
declare
  days_count integer;
begin
  days_count := greatest((due_date - start_date) + 1, 1);

  if interest_type = 'fixo' then
    return round(principal + interest_rate, 2);
  end if;

  if interest_type = 'simples' then
    return round(principal + (principal * interest_rate / 100), 2);
  end if;

  return round(principal + (principal * interest_rate / 100 * days_count), 2);
end;
$$;

create or replace function public.prepare_loan_amounts()
returns trigger
language plpgsql
as $$
begin
  new.total_amount := public.calculate_loan_total(
    new.principal_amount,
    new.interest_rate,
    new.interest_type,
    new.start_date,
    new.due_date
  );
  new.paid_amount := coalesce(new.paid_amount, 0);
  new.remaining_amount := greatest(new.total_amount - new.paid_amount, 0);

  if new.remaining_amount = 0 then
    new.status := 'pago';
  elsif new.due_date < current_date and new.status not in ('respondido', 'enviado') then
    new.status := 'atraso';
  elsif new.status is null then
    new.status := 'pendente';
  end if;

  return new;
end;
$$;

drop trigger if exists loans_prepare_amounts on public.loans;
create trigger loans_prepare_amounts
before insert or update of principal_amount, interest_rate, interest_type, start_date, due_date, paid_amount
on public.loans
for each row execute function public.prepare_loan_amounts();

create or replace function public.prepare_installment_status()
returns trigger
language plpgsql
as $$
begin
  if new.paid_date is not null then
    new.status := 'pago';
  elsif new.due_date < current_date and new.status in ('pendente', 'enviado') then
    new.status := 'atraso';
  end if;

  return new;
end;
$$;

drop trigger if exists installments_prepare_status on public.installments;
create trigger installments_prepare_status
before insert or update of due_date, paid_date, status
on public.installments
for each row execute function public.prepare_installment_status();

create or replace function public.refresh_loan_balance(target_loan_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  total_paid numeric;
  total_due numeric;
  has_open_overdue boolean;
begin
  select coalesce(sum(amount), 0)
  into total_paid
  from public.payments
  where loan_id = target_loan_id;

  select total_amount
  into total_due
  from public.loans
  where id = target_loan_id;

  select exists (
    select 1
    from public.installments
    where loan_id = target_loan_id
      and status <> 'pago'
      and due_date < current_date
  )
  into has_open_overdue;

  update public.loans
  set
    paid_amount = total_paid,
    remaining_amount = greatest(total_due - total_paid, 0),
    status = case
      when greatest(total_due - total_paid, 0) = 0 then 'pago'
      when has_open_overdue then 'atraso'
      else status
    end
  where id = target_loan_id;
end;
$$;

create or replace function public.after_payment_refresh_balances()
returns trigger
language plpgsql
as $$
begin
  if new.installment_id is not null then
    update public.installments
    set
      status = 'pago',
      paid_date = coalesce(new.paid_at, now()),
      payment_method = new.payment_method
    where id = new.installment_id;
  end if;

  perform public.refresh_loan_balance(new.loan_id);
  return new;
end;
$$;

drop trigger if exists payments_refresh_balances on public.payments;
create trigger payments_refresh_balances
after insert or update of amount, payment_method, paid_at
on public.payments
for each row execute function public.after_payment_refresh_balances();

create or replace function public.after_payment_delete_refresh_balances()
returns trigger
language plpgsql
as $$
begin
  perform public.refresh_loan_balance(old.loan_id);
  return old;
end;
$$;

drop trigger if exists payments_delete_refresh_balances on public.payments;
create trigger payments_delete_refresh_balances
after delete on public.payments
for each row execute function public.after_payment_delete_refresh_balances();

create or replace function public.after_whatsapp_log_update_status()
returns trigger
language plpgsql
as $$
begin
  if new.status = 'respondido' then
    update public.installments
    set status = 'respondido'
    where id = (
      select id
      from public.installments
      where loan_id = new.loan_id
        and client_id = new.client_id
        and status in ('pendente', 'enviado', 'atraso')
      order by due_date asc
      limit 1
    );

    update public.loans
    set status = 'respondido'
    where id = new.loan_id and status <> 'pago';
  elsif new.status = 'enviado' then
    update public.installments
    set status = 'enviado'
    where id = (
      select id
      from public.installments
      where loan_id = new.loan_id
        and client_id = new.client_id
        and status in ('pendente', 'atraso')
      order by due_date asc
      limit 1
    );

    update public.loans
    set status = 'enviado'
    where id = new.loan_id and status not in ('pago', 'respondido');
  end if;

  return new;
end;
$$;

drop trigger if exists whatsapp_logs_update_status on public.whatsapp_logs;
create trigger whatsapp_logs_update_status
after insert or update of status
on public.whatsapp_logs
for each row execute function public.after_whatsapp_log_update_status();

create or replace function public.generate_pix_message(
  target_user_id uuid,
  target_client_id uuid,
  target_loan_id uuid,
  target_installment_id uuid default null
)
returns text
language plpgsql
stable
as $$
declare
  template_content text;
  client_name text;
  installment_amount numeric;
  pix_key text;
  pix_name text;
  bank_name text;
  message text;
begin
  select content into template_content
  from public.message_templates
  where user_id = target_user_id and type = 'pix'
  order by created_at desc
  limit 1;

  select name into client_name
  from public.clients
  where id = target_client_id;

  select amount into installment_amount
  from public.installments
  where id = target_installment_id;

  if installment_amount is null then
    select remaining_amount into installment_amount
    from public.loans
    where id = target_loan_id;
  end if;

  select p.pix_key, p.pix_name, p.bank_name
  into pix_key, pix_name, bank_name
  from public.pix_settings p
  where p.user_id = target_user_id
  limit 1;

  message := coalesce(
    template_content,
    'Olá, {{client_name}}. Valor: R$ {{amount}}. PIX: {{pix_key}}. Titular: {{pix_name}}.'
  );

  message := replace(message, '{{client_name}}', coalesce(client_name, 'cliente'));
  message := replace(message, '{{amount}}', coalesce(to_char(installment_amount, 'FM999999990.00'), '0.00'));
  message := replace(message, '{{pix_key}}', coalesce(pix_key, 'PIX não cadastrado'));
  message := replace(message, '{{pix_name}}', coalesce(pix_name, ''));
  message := replace(message, '{{bank_name}}', coalesce(bank_name, ''));

  return message;
end;
$$;

create or replace function public.seed_default_message_templates(target_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.message_templates (user_id, type, title, content)
  values
    (target_user_id, 'cobranca', 'Cobrança diária', 'Olá, {{client_name}}. Sua parcela de R$ {{amount}} vence hoje. PIX: {{pix_key}}.'),
    (target_user_id, 'pix', 'Mensagem com PIX', 'PIX: {{pix_key}}\nTitular: {{pix_name}}\nBanco: {{bank_name}}\nValor: R$ {{amount}}'),
    (target_user_id, 'confirmacao_pagamento', 'Confirmação de pagamento', 'Pagamento confirmado, {{client_name}}. Obrigado!'),
    (target_user_id, 'atraso', 'Cobrança em atraso', 'Olá, {{client_name}}. Existe uma parcela em atraso de R$ {{amount}}. PIX: {{pix_key}}.')
  on conflict (user_id, type, title) do nothing;
end;
$$;

alter table public.users enable row level security;
alter table public.clients enable row level security;
alter table public.loans enable row level security;
alter table public.installments enable row level security;
alter table public.payments enable row level security;
alter table public.message_templates enable row level security;
alter table public.whatsapp_logs enable row level security;
alter table public.pix_settings enable row level security;

drop policy if exists "users owner access" on public.users;
create policy "users owner access" on public.users
for all using (auth.uid() = id) with check (auth.uid() = id);

drop policy if exists "clients owner access" on public.clients;
create policy "clients owner access" on public.clients
for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "loans owner access" on public.loans;
create policy "loans owner access" on public.loans
for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "installments owner access" on public.installments;
create policy "installments owner access" on public.installments
for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "payments owner access" on public.payments;
create policy "payments owner access" on public.payments
for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "message templates owner access" on public.message_templates;
create policy "message templates owner access" on public.message_templates
for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "whatsapp logs owner access" on public.whatsapp_logs;
create policy "whatsapp logs owner access" on public.whatsapp_logs
for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "pix settings owner access" on public.pix_settings;
create policy "pix settings owner access" on public.pix_settings
for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
