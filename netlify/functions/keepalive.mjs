// keep-alive: не даём бесплатному проекту Supabase «заснуть» от простоя (~неделя).
// Раз в сутки дёргаем публичный RPC — лёгкий запрос к БД, держит проект активным.
// Ключи берём из окружения Netlify (SUPABASE_URL, SUPABASE_ANON_KEY); anon-ключ публичный.
export const config = { schedule: "@daily" };

export default async () => {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_ANON_KEY;
  if (!url || !key) {
    return new Response("нет SUPABASE_URL/SUPABASE_ANON_KEY в окружении", { status: 500 });
  }
  try {
    const r = await fetch(`${url}/rest/v1/rpc/get_hotel_public`, {
      method: "POST",
      headers: { apikey: key, "Content-Type": "application/json" },
      body: JSON.stringify({ p_slug: "__keepalive__" })
    });
    return new Response(`keepalive ok: HTTP ${r.status}`, { status: 200 });
  } catch (e) {
    return new Response(`keepalive error: ${e}`, { status: 502 });
  }
};
