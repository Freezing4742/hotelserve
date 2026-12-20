-- 0010: история и счёт гостя — строго с даты ЕГО заезда.
-- По умолчанию логин гостя «room-<номер>» одинаков у всех, кто жил в этом номере: без этого новый гость
-- увидел бы заказы прошлого, а счета разных гостей слились бы. Сессия теперь помнит заезд именно того гостя,
-- чей логин+пароль подошёл, а заказ хранит дату заезда гостя.
alter table public.guest_sessions add column if not exists cin text;

create or replace function public.guest_login(p_slug text, p_login text, p_pwd text)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare hid uuid; c jsonb; t uuid;
begin
  select h.id, x into hid, c
    from public.hotels h, jsonb_array_elements(coalesce(h.config->'clients','[]'::jsonb)) x
   where h.slug = p_slug
     and lower(x->>'login') = lower(btrim(coalesce(p_login,'')))
     and coalesce(x->>'pwd','') <> '' and x->>'pwd' = coalesce(p_pwd,'')
   order by x->>'cin' desc nulls last
   limit 1;
  if hid is null then perform pg_sleep(0.7); raise exception 'bad login'; end if;
  insert into public.guest_sessions(hotel_id, room, login, cin)
  values (hid, coalesce(c->>'room',''), c->>'login', c->>'cin') returning token into t;
  return jsonb_build_object('token', t, 'room', coalesce(c->>'room',''), 'name', coalesce(c->>'name',''));
end; $$;

create or replace function public.place_order_guest(p_token uuid, p_payload jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare s record; oid uuid; p jsonb;
begin
  select hotel_id, room, login, cin into s from public.guest_sessions where token = p_token;
  if s.hotel_id is null then raise exception 'bad session'; end if;
  p := jsonb_set(jsonb_set(coalesce(p_payload,'{}'::jsonb), '{room}', to_jsonb(s.room)), '{guest}', to_jsonb(s.login));
  if s.cin is not null then p := jsonb_set(p, '{guestCin}', to_jsonb(s.cin)); end if;
  insert into public.orders(hotel_id, payload, status) values (s.hotel_id, p, 'new') returning id into oid;
  return oid;
end; $$;

create or replace function public.guest_orders(p_token uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare s record; since timestamptz;
begin
  select hotel_id, room, login, cin into s from public.guest_sessions where token = p_token;
  if s.hotel_id is null then raise exception 'bad session'; end if;
  since := case when coalesce(s.cin,'') ~ '^\d{4}-\d{2}-\d{2}' then (substr(s.cin,1,10))::date - 1 else now() - interval '14 days' end;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', o.id, 'status', o.status, 'payload', o.payload - 'guest' - 'guestCin',
             'ts', (extract(epoch from o.created_at)*1000)::bigint,
             'paid_ts', (select (extract(epoch from p.created_at)*1000)::bigint from public.payments p
                          where p.hotel_id = o.hotel_id and o.id = any(p.order_ids) order by p.created_at desc limit 1))
           order by o.created_at desc)
    from public.orders o
    where o.hotel_id = s.hotel_id and o.created_at >= since
      and (lower(coalesce(o.payload->>'guest','')) = lower(s.login)
           or (o.payload->>'guest' is null and o.payload->>'room' = s.room))), '[]'::jsonb);
end; $$;
