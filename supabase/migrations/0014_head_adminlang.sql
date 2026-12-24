-- 0014: лёгкая шапка отеля отдаёт и язык панели персонала (config.adminLang) — R5-2.
-- Панель персонала на новом устройстве сразу показывается на языке панели отеля,
-- а не на языке браузера до прихода полного конфига. 'lang' (язык гостя по умолчанию) — без изменений.

create or replace function public.get_hotel_head(p_slug text)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', id,
    'name', coalesce(nullif(config #>> '{hotel,name}', ''), name),
    'lang', config #>> '{hotel,lang}',
    'adminLang', config ->> 'adminLang',
    'langs', coalesce(config -> 'langs', '[]'::jsonb))
  from public.hotels where slug = p_slug;
$$;
grant execute on function public.get_hotel_head(text) to anon, authenticated;
