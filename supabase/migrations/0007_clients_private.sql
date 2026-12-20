-- 0007: данные гостей и черновики (пароли) больше не уходят гостю через get_hotel_public.
-- Персонал получает список гостей (без логинов/паролей) отдельной RPC staff_clients по своему токену.
create or replace function public.get_hotel_public(p_slug text)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', id, 'name', name,
    'config', (config - 'admin' - 'staff' - 'clients' - 'clientDraft' - 'staffDraft' - 'draft' - 'faqDraft'))
  from public.hotels where slug = p_slug;
$$;

create or replace function public.staff_clients(p_token uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare hid uuid;
begin
  select hotel_id into hid from public.staff_sessions where token = p_token;
  if hid is null then raise exception 'bad session'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
      'room', c->>'room', 'name', coalesce(c->>'name',''), 'cin', c->>'cin', 'cout', c->>'cout',
      'country', c->>'country', 'comment', coalesce(c->>'comment',''))
      order by c->>'cin' nulls last, c->>'room')
    from public.hotels h, jsonb_array_elements(coalesce(h.config->'clients','[]'::jsonb)) c
    where h.id = hid), '[]'::jsonb);
end; $$;
revoke all on function public.staff_clients(uuid) from public;
grant execute on function public.staff_clients(uuid) to anon, authenticated;
