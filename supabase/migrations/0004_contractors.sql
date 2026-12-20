-- HotelServe — увеличение 4: реестр ВНЕШНИХ исполнителей (платформенный, не по отелям).
-- Исполнитель (трансфер/гид/врач…) ОДИН раз жмёт «Старт» у общего бота (@Hotelservice94_bot),
-- получает КОД и отдаёт его отелю(ям). Внешние заказы приходят ему в Telegram — без приложений и групп.
-- Один исполнитель с одним кодом обслуживает хоть 500 отелей. Применять в Supabase (SQL editor). Идемпотентно.
-- Доступ к таблице — только server-side (service_role / Edge). Политик RLS нет намеренно.

create table if not exists public.contractors (
  id         uuid primary key default gen_random_uuid(),
  code       text unique not null,
  tg_chat_id bigint unique,
  name       text,
  created_at timestamptz not null default now()
);
alter table public.contractors enable row level security;

-- Регистрация/поиск исполнителя по его Telegram chat_id (вызывает вебхук бота под service_role).
-- Есть запись с таким chat_id — вернуть её код; иначе сгенерить уникальный 6-симв. код
-- (A-Z,2-9 без похожих 0/O/1/I/L) и создать запись. Возвращает код.
create or replace function public.register_contractor(p_chat_id bigint, p_name text default null)
returns text language plpgsql security definer set search_path = public as $$
declare existing text; newcode text; chars text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; i int; tries int := 0;
begin
  select code into existing from public.contractors where tg_chat_id = p_chat_id;
  if existing is not null then
    if p_name is not null then update public.contractors set name = p_name where tg_chat_id = p_chat_id; end if;
    return existing;
  end if;
  loop
    tries := tries + 1;
    newcode := '';
    for i in 1..6 loop newcode := newcode || substr(chars, 1 + floor(random()*length(chars))::int, 1); end loop;
    begin
      insert into public.contractors(code, tg_chat_id, name) values (newcode, p_chat_id, p_name);
      return newcode;
    exception when unique_violation then
      -- коллизия кода или гонка по chat_id: при гонке по chat_id вернуть уже сохранённый код
      select code into existing from public.contractors where tg_chat_id = p_chat_id;
      if existing is not null then return existing; end if;
      if tries > 25 then raise exception 'cannot generate unique contractor code'; end if;
    end;
  end loop;
end; $$;

-- Доступ к реестру — только служебной роли (Edge-функции), не гостям/авторизованным.
revoke all on function public.register_contractor(bigint, text) from public;
grant execute on function public.register_contractor(bigint, text) to service_role;
