-- HotelServe — Supabase схема v1 (увеличение 1)
-- Модель: владелец отеля = пользователь Supabase Auth (почта+пароль). Отели изолированы через RLS.
-- Гость размещает заказ и читает меню через публичные RPC (без входа), БЕЗ прямого доступа к таблицам.
-- Пароли админа/персонала в публичном конфиге НЕ отдаются.
-- Персонал (вход по логину+PIN без почты) — увеличение 2, добавим membership + RPC проверки.

-- 1) Отели (тенанты)
create table if not exists public.hotels (
  id         uuid primary key default gen_random_uuid(),
  owner      uuid not null references auth.users(id) on delete cascade,
  slug       text unique not null,
  name       text not null default '',
  config     jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.hotels enable row level security;

-- владелец — полный доступ только к своим отелям
drop policy if exists hotels_owner_all on public.hotels;
create policy hotels_owner_all on public.hotels
  for all using (owner = auth.uid()) with check (owner = auth.uid());

-- 2) Заказы (общие данные гость↔персонал, realtime)
create table if not exists public.orders (
  id         uuid primary key default gen_random_uuid(),
  hotel_id   uuid not null references public.hotels(id) on delete cascade,
  payload    jsonb not null default '{}'::jsonb,
  status     text not null default 'new',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.orders enable row level security;

-- владелец отеля видит/меняет заказы своего отеля
drop policy if exists orders_owner_all on public.orders;
create policy orders_owner_all on public.orders
  for all using (hotel_id in (select id from public.hotels where owner = auth.uid()))
  with check (hotel_id in (select id from public.hotels where owner = auth.uid()));

-- 3) Публичное чтение меню отеля для гостя (по slug), БЕЗ секретов
create or replace function public.get_hotel_public(p_slug text)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', id,
    'name', name,
    -- отдаём конфиг без паролей: убираем admin и staff
    'config', (config - 'admin' - 'staff')
  )
  from public.hotels where slug = p_slug;
$$;

-- 4) Гость размещает заказ (по slug), без входа
create or replace function public.place_order(p_slug text, p_payload jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare h uuid; oid uuid;
begin
  select id into h from public.hotels where slug = p_slug;
  if h is null then raise exception 'hotel not found'; end if;
  insert into public.orders(hotel_id, payload, status) values (h, p_payload, 'new') returning id into oid;
  return oid;
end; $$;

grant execute on function public.get_hotel_public(text) to anon, authenticated;
grant execute on function public.place_order(text, jsonb) to anon, authenticated;

-- 5) Realtime для заказов
alter publication supabase_realtime add table public.orders;
