-- 0008: вход гостя проверяется на сервере (раньше логин/пароль и QR не проверялись вовсе:
-- любое слово с цифрами давало вход в этот номер и заказы на его счёт).
-- guest_login сверяет логин+пароль со списком «Клиенты» отеля и выдаёт токен сессии;
-- заказ принимается только по токену, номер комнаты берётся из сессии, а не из присланных данных.
create table if not exists public.guest_sessions (
  token      uuid primary key default gen_random_uuid(),
  hotel_id   uuid not null references public.hotels(id) on delete cascade,
  room       text not null,
  login      text not null,
  created_at timestamptz not null default now()
);
alter table public.guest_sessions enable row level security;  -- политик нет: доступ только через функции ниже

create or replace function public.guest_login(p_slug text, p_login text, p_pwd text)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare hid uuid; c jsonb; t uuid;
begin
  select h.id, x into hid, c
    from public.hotels h, jsonb_array_elements(coalesce(h.config->'clients','[]'::jsonb)) x
   where h.slug = p_slug
     and lower(x->>'login') = lower(btrim(coalesce(p_login,'')))
     and coalesce(x->>'pwd','') <> '' and x->>'pwd' = coalesce(p_pwd,'')
   limit 1;
  if hid is null then perform pg_sleep(0.7); raise exception 'bad login'; end if;
  insert into public.guest_sessions(hotel_id, room, login) values (hid, coalesce(c->>'room',''), c->>'login') returning token into t;
  return jsonb_build_object('token', t, 'room', coalesce(c->>'room',''), 'name', coalesce(c->>'name',''));
end; $$;

create or replace function public.place_order_guest(p_token uuid, p_payload jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare s record; oid uuid;
begin
  select hotel_id, room into s from public.guest_sessions where token = p_token;
  if s.hotel_id is null then raise exception 'bad session'; end if;
  insert into public.orders(hotel_id, payload, status)
  values (s.hotel_id, jsonb_set(coalesce(p_payload,'{}'::jsonb), '{room}', to_jsonb(s.room)), 'new')
  returning id into oid;
  return oid;
end; $$;

revoke all on function public.guest_login(text, text, text) from public;
revoke all on function public.place_order_guest(uuid, jsonb) from public;
grant execute on function public.guest_login(text, text, text) to anon, authenticated;
grant execute on function public.place_order_guest(uuid, jsonb) to anon, authenticated;
-- старый вход без проверки закрыт
revoke execute on function public.place_order(text, jsonb) from public, anon, authenticated;
