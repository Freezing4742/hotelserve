-- HotelServe — Supabase схема, увеличение 3: push-токены и серверные уведомления.
-- Применять в Supabase (SQL editor) владельцем проекта. Идемпотентно.

-- Токены web-push устройств (гость/персонал/владелец). Читаются только server-side (service_role) и RPC ниже.
create table if not exists public.push_tokens (
  id         uuid primary key default gen_random_uuid(),
  hotel_id   uuid not null references public.hotels(id) on delete cascade,
  role       text not null default 'guest',
  token      text not null unique,
  created_at timestamptz not null default now()
);
alter table public.push_tokens enable row level security;
-- политик намеренно нет: anon/authenticated напрямую не читают; только через RPC и серверную функцию

-- Устройство кладёт свой push-токен (без входа). Апсерт по token.
create or replace function public.upsert_push_token(p_slug text, p_token text, p_role text default 'guest')
returns void language plpgsql security definer set search_path = public as $$
declare hid uuid;
begin
  select id into hid from public.hotels where slug = p_slug;
  if hid is null then raise exception 'hotel not found'; end if;
  insert into public.push_tokens(hotel_id, role, token)
    values (hid, coalesce(p_role,'guest'), p_token)
    on conflict (token) do update set hotel_id = excluded.hotel_id, role = excluded.role;
end; $$;

grant execute on function public.upsert_push_token(text, text, text) to anon, authenticated;

-- КАК ЗАПУСКАЕТСЯ ОТПРАВИТЕЛЬ НА НОВЫЙ ЗАКАЗ (НЕ SQL-триггер, http отсюда не шлём):
--   Supabase Dashboard → Database → Webhooks → New hook:
--     table = public.orders, events = INSERT, type = HTTP Request, method = POST,
--     URL = https://grqzrzhqhddcspkrsivt.supabase.co/functions/v1/notify
--     header Authorization: Bearer <SERVICE_ROLE_KEY> (или anon; функция читает БД своим service-ключом из env)
--   Тело вебхука Supabase: { "type":"INSERT", "table":"orders", "record":{...новый заказ...} }.
-- Телеграм-группа отеля хранится в hotels.config->'telegram'->>'chatId' (задаётся в конструкторе).
