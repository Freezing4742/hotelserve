-- 0013: сумма заказа — тот же разбор цены, что HS_PRICE.parse в db.js (W5-27).
-- Было: из payload.price выбрасывались все не-цифры → «1500.50» = 150050, «1,500.00» = 150000 (в 100 раз больше).
-- Правило: пробелы/апостроф — тысячи; есть и «.», и «,» — десятичный последний; один вид разделителя: несколько раз — тысячи,
-- один раз и после него ровно 3 цифры (а перед ним не «0») — тысячи, иначе десятичный. Берётся первое число строки; округление до 2 знаков.
-- Оплаты (payments.amount) — numeric(14,2), чтобы копейки не терялись.

create or replace function public.price_num(t text)
returns numeric language plpgsql immutable set search_path = public as $$
declare m text; parts text[]; dec text; n int;
begin
  m := substring(coalesce(t, '') from '\d(?:[\d.,'' \u00a0\u202f]*\d)?');
  if m is null then return 0; end if;
  m := regexp_replace(m, '[[:space:]''\u00a0\u202f]', '', 'g');
  if strpos(m, '.') > 0 and strpos(m, ',') > 0 then
    dec := case when strpos(reverse(m), '.') < strpos(reverse(m), ',') then '.' else ',' end;
    m := replace(m, case when dec = '.' then ',' else '.' end, '');
    parts := string_to_array(m, dec); n := array_length(parts, 1);
    m := array_to_string(parts[1:n-1], '') || '.' || parts[n];
  elsif strpos(m, '.') > 0 or strpos(m, ',') > 0 then
    dec := case when strpos(m, '.') > 0 then '.' else ',' end;
    parts := string_to_array(m, dec); n := array_length(parts, 1);
    if n > 2 then m := array_to_string(parts, '');
    elsif length(parts[2]) = 3 and parts[1] <> '0' then m := parts[1] || parts[2];
    else m := parts[1] || '.' || parts[2];
    end if;
  end if;
  return round(m::numeric, 2);
exception when others then return 0;
end; $$;

drop function if exists public.order_amount(jsonb);
create function public.order_amount(p jsonb)
returns numeric language sql immutable set search_path = public as $$
  select public.price_num(p->>'price')
$$;

alter table public.payments alter column amount type numeric(14,2);

-- «Оплачено»: как в 0009, сумма — numeric
create or replace function public.staff_pay(p_token uuid, p_orders uuid[], p_guest text, p_name text, p_room text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare ss record; ids uuid[]; amt numeric;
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
