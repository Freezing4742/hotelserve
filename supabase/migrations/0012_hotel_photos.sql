-- 0012: фото отеля — из конфига (base64 в hotels.config) в Supabase Storage.
-- Бакет hotel-photos, публичное чтение (гость без входа). Путь: <slug отеля>/<sha256 содержимого>-<размер>.webp|.jpg
-- Класть и удалять файлы может только владелец отеля, чей slug — первая папка пути (hotels.owner = auth.uid()).
-- В конфиге остаются только адреса: {src, big, w, h, c}. Старые base64-строки по-прежнему показываются, пока не перенесены
-- (кабинет переносит их при следующем сохранении владельцем; разово — tools/migrate-photos.mjs).
-- ВНИМАНИЕ: резервные копии базы Supabase НЕ включают файлы Storage — см. README.

-- objects.name явно: внутри подзапроса по hotels голое name означало бы hotels.name (название отеля), а не путь файла
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('hotel-photos', 'hotel-photos', true, 5242880, array['image/webp','image/jpeg','image/png'])
on conflict (id) do update set public = true, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- чтение — всем (в т.ч. anon): фото видит гость без входа
drop policy if exists hotel_photos_read on storage.objects;
create policy hotel_photos_read on storage.objects
  for select using (bucket_id = 'hotel-photos');

-- запись — только владелец отеля из первой папки пути
drop policy if exists hotel_photos_owner_insert on storage.objects;
create policy hotel_photos_owner_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'hotel-photos'
    and exists (select 1 from public.hotels h
                where h.slug = (storage.foldername(objects.name))[1] and h.owner = auth.uid())
  );

-- удаление — так же, только владелец
drop policy if exists hotel_photos_owner_delete on storage.objects;
create policy hotel_photos_owner_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'hotel-photos'
    and exists (select 1 from public.hotels h
                where h.slug = (storage.foldername(objects.name))[1] and h.owner = auth.uid())
  );

-- Лёгкая шапка для гостя: название и языки отеля сразу, ещё до полного конфига (без фото, без секретов).
create or replace function public.get_hotel_head(p_slug text)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', id,
    'name', coalesce(nullif(config #>> '{hotel,name}', ''), name),
    'lang', config #>> '{hotel,lang}',
    'langs', coalesce(config -> 'langs', '[]'::jsonb))
  from public.hotels where slug = p_slug;
$$;
grant execute on function public.get_hotel_head(text) to anon, authenticated;
