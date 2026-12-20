-- HotelServe — увеличение 5: табличные гранты для service_role.
-- Миграции 0001-0004 применялись через Management API (роль postgres), из-за чего
-- дефолт-привилегии Supabase для service_role на новые таблицы не проставились,
-- и Edge-функция notify (работает под service_role) не могла читать hotels/push_tokens/contractors.
-- Восстанавливаем стандартную посадку прав. Идемпотентно.
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant all on sequences to service_role;
