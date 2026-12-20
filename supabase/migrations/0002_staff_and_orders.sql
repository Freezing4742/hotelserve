-- HotelServe — Supabase схема, увеличение 2
-- Добавляет: вход ПЕРСОНАЛА (логин+PIN, без почты) и чтение СТАТУСА заказа гостем.
-- Персонал не является пользователем Supabase Auth: вход проверяется server-side по hotels.config
-- (admin + staff[]), и выдаётся токен сессии. Доступ к заказам — только через эти SECURITY DEFINER RPC.
-- Применять в Supabase (SQL editor) владельцем проекта. Идемпотентно.

-- Сессии персонала (создаются при входе; читаются только через RPC)
create table if not exists public.staff_sessions (
  token      uuid primary key default gen_random_uuid(),
  hotel_id   uuid not null references public.hotels(id) on delete cascade,
  login      text not null,
  role       text not null,
  name       text not null default '',
  created_at timestamptz not null default now()
);
alter table public.staff_sessions enable row level security;
-- политик нет намеренно: anon/authenticated напрямую не читают; только через SECURITY DEFINER функции ниже

-- Вход персонала: проверка логина+пароля по hotels.config, выдача токена сессии.
-- ВНИМАНИЕ: пароли в config хранятся как есть (как в текущей модели). Улучшение на будущее — хэширование.
create or replace function public.staff_login(p_slug text, p_login text, p_pwd text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare h public.hotels%rowtype; acc jsonb; found jsonb := null; tok uuid;
begin
  select * into h from public.hotels where slug = p_slug;
  if h.id is null then raise exception 'hotel not found'; end if;

  if (h.config->'admin'->>'login') = p_login and (h.config->'admin'->>'pwd') = p_pwd then
     found := jsonb_build_object('role','Админ','name','Администратор');
  else
     for acc in select * from jsonb_array_elements(coalesce(h.config->'staff','[]'::jsonb)) loop
        if (acc->>'login') = p_login and (acc->>'pwd') = p_pwd then
           found := jsonb_build_object('role', acc->>'role', 'name', coalesce(acc->>'name',''));
           exit;
        end if;
     end loop;
  end if;

  if found is null then raise exception 'bad credentials'; end if;

  insert into public.staff_sessions(hotel_id, login, role, name)
    values (h.id, p_login, found->>'role', found->>'name') returning token into tok;
  return jsonb_build_object('token', tok, 'hotel_id', h.id, 'role', found->>'role', 'name', found->>'name');
end; $$;

-- Заказы отеля по токену сессии (персонал видит заказы своего отеля; фильтр по роли — на клиенте, как в UI)
create or replace function public.staff_orders(p_token uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare hid uuid;
begin
  select hotel_id into hid from public.staff_sessions where token = p_token;
  if hid is null then raise exception 'bad session'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', id, 'status', status, 'payload', payload,
             'ts', (extract(epoch from created_at)*1000)::bigint) order by created_at)
    from public.orders where hotel_id = hid), '[]'::jsonb);
end; $$;

-- Смена статуса заказа по токену (приём со временем отклика / «оказано» / «оплачено»)
create or replace function public.staff_set_status(p_token uuid, p_order uuid, p_status text, p_offer text default null)
returns void language plpgsql security definer set search_path = public as $$
declare hid uuid;
begin
  select hotel_id into hid from public.staff_sessions where token = p_token;
  if hid is null then raise exception 'bad session'; end if;
  update public.orders
     set status = p_status,
         payload = case when p_offer is null then payload else jsonb_set(payload, '{offer}', to_jsonb(p_offer)) end,
         updated_at = now()
   where id = p_order and hotel_id = hid;
end; $$;

-- Гость читает статус СВОЕГО заказа по id (UUID неугадываем; отдаём только статус+payload)
create or replace function public.order_status(p_order uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', id, 'status', status, 'payload', payload)
  from public.orders where id = p_order;
$$;

grant execute on function public.staff_login(text, text, text)        to anon, authenticated;
grant execute on function public.staff_orders(uuid)                    to anon, authenticated;
grant execute on function public.staff_set_status(uuid, uuid, text, text) to anon, authenticated;
grant execute on function public.order_status(uuid)                    to anon, authenticated;
