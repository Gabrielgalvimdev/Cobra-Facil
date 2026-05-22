create table if not exists public.expenses (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  title text not null,
  amount numeric(12,2) not null check (amount >= 0),
  expense_date date not null default current_date,
  category text,
  notes text,
  created_at timestamptz not null default now()
);

create index if not exists expenses_user_id_expense_date_idx
  on public.expenses(user_id, expense_date);

alter table public.expenses enable row level security;

drop policy if exists "expenses owner access" on public.expenses;

create policy "expenses owner access"
on public.expenses
for all
using (auth.uid() = user_id)
with check (auth.uid() = user_id);
