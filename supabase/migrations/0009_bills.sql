-- 0009: «Мои заказы» гостя и «Счета гостей» у персонала (макет A3eDiDktE2rofNt6XZNfHi утверждён 21.12).
-- Заказ привязывается к ГОСТЮ (логин из сессии), а не только к номеру: долги разных гостей одного номера не смешиваются.
-- Оплату отмечает персонал (Ресепшн/Админ): заказы → 'paid', запись в payments (кто принял, когда, сколько).

create table if not exists public.payments (
  id          uuid primary key default gen_random_uuid(),
  hotel_id    uuid not null references public.hotels(id) on delete cascade,
  guest_login text,
  guest_name  text not null default '',
  room        text not null default '',
  amount      bigint not null default 0,
  order_ids   uuid[] not null default '{}',
  staff_name  text not null default '',
  staff_role  text not null default '',
  created_at  timestamptz not null default now()
);
alter table public.payments enable row level security;  -- политик нет: только через функции ниже

-- Сумма заказа из payload.price ("1 200", "4500 LKR", "Бесплатно" → 0)
create or replace function public.order_amount(p jsonb)
returns bigint language sql immutable set search_path = public as $$
  select coalesce(nullif(regexp_replace(coalesce(p->>'price',''), '\D', '', 'g'), '')::bigint, 0)
$$;

-- Заказ гостя: номер и логин гостя — из сессии
create or replace function public.place_order_guest(p_token uuid, p_payload jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare s record; oid uuid;
begin
  select hotel_id, room, login into s from public.guest_sessions where token = p_token;
  if s.hotel_id is null then raise exception 'bad session'; end if;
  insert into public.orders(hotel_id, payload, status)
  values (s.hotel_id,
          jsonb_set(jsonb_set(coalesce(p_payload,'{}'::jsonb), '{room}', to_jsonb(s.room)), '{guest}', to_jsonb(s.login)),
          'new')
  returning id into oid;
  return oid;
end; $$;

-- Все заказы гостя за проживание (новые — по логину гостя; старые, без логина, — по номеру с даты заезда)
create or replace function public.guest_orders(p_token uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare s record; cl jsonb; since timestamptz;
begin
  select hotel_id, room, login into s from public.guest_sessions where token = p_token;
  if s.hotel_id is null then raise exception 'bad session'; end if;
  select x into cl from public.hotels h, jsonb_array_elements(coalesce(h.config->'clients','[]'::jsonb)) x
   where h.id = s.hotel_id and lower(x->>'login') = lower(s.login) limit 1;
  since := case when coalesce(cl->>'cin','') ~ '^\d{4}-\d{2}-\d{2}' then (substr(cl->>'cin',1,10))::date - 1 else now() - interval '14 days' end;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', o.id, 'status', o.status, 'payload', o.payload - 'guest',
             'ts', (extract(epoch from o.created_at)*1000)::bigint,
             'paid_ts', (select (extract(epoch from p.created_at)*1000)::bigint from public.payments p
                          where p.hotel_id = o.hotel_id and o.id = any(p.order_ids) order by p.created_at desc limit 1))
           order by o.created_at desc)
    from public.orders o
    where o.hotel_id = s.hotel_id
      and (lower(coalesce(o.payload->>'guest','')) = lower(s.login)
           or (o.payload->>'guest' is null and o.payload->>'room' = s.room and o.created_at >= since))), '[]'::jsonb);
end; $$;

-- Персонал: список гостей теперь с логином (без пароля) — чтобы счёт вёлся по гостю
create or replace function public.staff_clients(p_token uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare hid uuid;
begin
  select hotel_id into hid from public.staff_sessions where token = p_token;
  if hid is null then raise exception 'bad session'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
      'login', c->>'login', 'room', c->>'room', 'name', coalesce(c->>'name',''), 'cin', c->>'cin', 'cout', c->>'cout',
      'country', c->>'country', 'comment', coalesce(c->>'comment',''))
      order by c->>'cin' nulls last, c->>'room')
    from public.hotels h, jsonb_array_elements(coalesce(h.config->'clients','[]'::jsonb)) c
    where h.id = hid), '[]'::jsonb);
end; $$;

-- «Оплачено»: только Ресепшн/Админ; оплачиваются выполненные заказы из списка; пишется запись оплаты
create or replace function public.staff_pay(p_token uuid, p_orders uuid[], p_guest text, p_name text, p_room text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare ss record; ids uuid[]; amt bigint;
begin
  select hotel_id, role, name into ss from public.staff_sessions where token = p_token;
  if ss.hotel_id is null then raise exception 'bad session'; end if;
  if ss.role not in ('Ресепшн','Админ') then raise exception 'forbidden'; end if;
  select array_agg(id), coalesce(sum(public.order_amount(payload)),0) into ids, amt
    from public.orders where hotel_id = ss.hotel_id and id = any(p_orders) and status = 'done';
  if ids is null then raise exception 'nothing to pay'; end if;
  update public.orders set status = 'paid', updated_at = now() where id = any(ids);
  insert into public.payments(hotel_id, guest_login, guest_name, room, amount, order_ids, staff_name, staff_role)
  values (ss.hotel_id, p_guest, coalesce(p_name,''), coalesce(p_room,''), amt, ids, coalesce(ss.name,''), ss.role);
  return jsonb_build_object('amount', amt, 'count', array_length(ids,1));
end; $$;

-- История оплат за 60 дней (Ресепшн/Админ)
create or replace function public.staff_payments(p_token uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare ss record;
begin
  select hotel_id, role into ss from public.staff_sessions where token = p_token;
  if ss.hotel_id is null then raise exception 'bad session'; end if;
  if ss.role not in ('Ресепшн','Админ') then raise exception 'forbidden'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
      'id', id, 'guest', guest_login, 'name', guest_name, 'room', room, 'amount', amount,
      'count', coalesce(array_length(order_ids,1),0), 'staff', staff_name, 'role', staff_role,
      'ts', (extract(epoch from created_at)*1000)::bigint) order by created_at desc)
    from public.payments where hotel_id = ss.hotel_id and created_at > now() - interval '60 days'), '[]'::jsonb);
end; $$;

revoke all on function public.guest_orders(uuid) from public;
revoke all on function public.staff_pay(uuid, uuid[], text, text, text) from public;
revoke all on function public.staff_payments(uuid) from public;
grant execute on function public.guest_orders(uuid) to anon, authenticated;
grant execute on function public.staff_pay(uuid, uuid[], text, text, text) to anon, authenticated;
grant execute on function public.staff_payments(uuid) to anon, authenticated;
