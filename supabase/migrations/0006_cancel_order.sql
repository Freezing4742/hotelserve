-- Настоящая отмена заказа гостем: статус 'cancelled' на сервере (только пока заказ «новый»).
-- UUID заказа неугадываем — гость зовёт по своему srvId, как order_status.
create or replace function public.cancel_order(p_order uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  update public.orders set status = 'cancelled', updated_at = now()
   where id = p_order and status = 'new';
end; $$;
grant execute on function public.cancel_order(uuid) to anon, authenticated;
