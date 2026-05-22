alter table public.users
add column if not exists photo_url text;

create table if not exists public.app_settings (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade unique,
  profile_photo_url text,
  theme text not null default 'automatico',
  biometric_enabled boolean not null default false,
  pin_enabled boolean not null default false,
  backup_enabled boolean not null default true,
  sync_enabled boolean not null default true,
  notifications_enabled boolean not null default true,
  automatic_daily_enabled boolean not null default false,
  automatic_time time not null default '08:00',
  ignore_paid boolean not null default true,
  ignore_answered boolean not null default true,
  resend_overdue boolean not null default true,
  webhook_enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists app_settings_user_id_idx
  on public.app_settings(user_id);

alter table public.app_settings enable row level security;

drop policy if exists "app_settings owner access" on public.app_settings;

create policy "app_settings owner access"
on public.app_settings
for all
using (auth.uid() = user_id)
with check (auth.uid() = user_id);

create or replace function public.touch_app_settings_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists app_settings_touch_updated_at on public.app_settings;

create trigger app_settings_touch_updated_at
before update on public.app_settings
for each row execute function public.touch_app_settings_updated_at();
