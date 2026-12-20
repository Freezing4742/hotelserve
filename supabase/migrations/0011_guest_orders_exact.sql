-- 0011: заказ, сделанный гостем в его сессии, всегда его — даже до даты заезда (ранний заезд, тест).
-- Новые заказы несут логин и заезд гостя (guest + guestCin) → совпадение точное, без отсечки по дате.
-- Отсечка «с даты заезда» осталась только для старых заказов без этих полей.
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
    where o.hotel_id = s.hotel_id
      and (
        (o.payload ? 'guestCin' and lower(coalesce(o.payload->>'guest','')) = lower(s.login) and o.payload->>'guestCin' = coalesce(s.cin,''))
        or (not (o.payload ? 'guestCin') and o.created_at >= since
            and (lower(coalesce(o.payload->>'guest','')) = lower(s.login) or (o.payload->>'guest' is null and o.payload->>'room' = s.room)))
      )), '[]'::jsonb);
end; $$;
