// HotelServe — Edge Function `notify`: на НОВЫЙ заказ шлёт (а) FCM-пуш персоналу/владельцу,
// (б) сообщение в Telegram-группу отеля. Запускается вебхуком Supabase (INSERT в public.orders).
// Секреты — ТОЛЬКО из переменных окружения функции, НИКОГДА в коде/репозитории:
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, FIREBASE_SERVICE_ACCOUNT (весь JSON строкой), TELEGRAM_BOT_TOKEN
// Деплой и настройка вебхука — см. PUSH_BOT.md. Ошибка одного канала не роняет другой.

interface OrderRec { id: string; hotel_id: string; payload?: Record<string, unknown>; status?: string }

const b64url = (buf: ArrayBuffer): string =>
  btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

function pemToDer(pem: string): ArrayBuffer {
  const body = pem.replace(/-----BEGIN [^-]+-----/, "").replace(/-----END [^-]+-----/, "").replace(/\s+/g, "");
  const bin = atob(body);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

// OAuth-токен Google для FCM HTTP v1 из service account (подпись JWT RS256 через Web Crypto).
async function googleAccessToken(sa: { client_email: string; private_key: string }): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const enc = (o: unknown) => b64url(new TextEncoder().encode(JSON.stringify(o)).buffer);
  const unsigned = `${enc({ alg: "RS256", typ: "JWT" })}.${enc({
    iss: sa.client_email,
    scope: "https://www.googleapis.com/auth/firebase.messaging",
    aud: "https://oauth2.googleapis.com/token",
    iat: now, exp: now + 3600,
  })}`;
  const key = await crypto.subtle.importKey(
    "pkcs8", pemToDer(sa.private_key), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"],
  );
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned));
  const jwt = `${unsigned}.${b64url(sig)}`;
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${jwt}`,
  });
  const j = await r.json();
  if (!j.access_token) throw new Error("google token: " + JSON.stringify(j));
  return j.access_token as string;
}

Deno.serve(async (req) => {
  try {
    const body = await req.json().catch(() => ({}));
    const rec: OrderRec = body.record || body;
    if (!rec || !rec.hotel_id) return new Response("no record", { status: 200 });

    const SB = Deno.env.get("SUPABASE_URL")!;
    const SRK = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const h = { apikey: SRK, Authorization: `Bearer ${SRK}` };

    const hotel = (await (await fetch(
      `${SB}/rest/v1/hotels?id=eq.${rec.hotel_id}&select=name,config`, { headers: h },
    )).json())[0] || {};
    const tokens: { token: string; role: string }[] = await (await fetch(
      `${SB}/rest/v1/push_tokens?hotel_id=eq.${rec.hotel_id}&select=token,role`, { headers: h },
    )).json();

    const title = `Новый заказ · ${hotel.name || "HotelServe"}`;
    const p = rec.payload || {} as Record<string, unknown>;
    const text = [p.room ? `Комната ${p.room}` : "", p.title || p.name || p.cat || "", p.qty ? `× ${p.qty}` : ""]
      .filter(Boolean).join(" · ") || "Новый заказ";

    const results: Record<string, unknown> = {};

    // (а) FCM — только персоналу/владельцу (не гостю)
    try {
      const saRaw = Deno.env.get("FIREBASE_SERVICE_ACCOUNT");
      const staff = tokens.filter((t) => t.role !== "guest");
      if (saRaw && staff.length) {
        const sa = JSON.parse(saRaw);
        const at = await googleAccessToken(sa);
        let ok = 0, fail = 0;
        for (const t of staff) {
          const fr = await fetch(`https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`, {
            method: "POST",
            headers: { Authorization: `Bearer ${at}`, "Content-Type": "application/json" },
            body: JSON.stringify({ message: { token: t.token, notification: { title, body: text }, data: { orderId: String(rec.id) } } }),
          });
          fr.ok ? ok++ : fail++;
        }
        results.fcm = { ok, fail };
      } else results.fcm = "skip";
    } catch (e) { results.fcm = "error: " + String(e); }

    // (б) Telegram-группа отеля
    try {
      const bot = Deno.env.get("TELEGRAM_BOT_TOKEN");
      const chatId = hotel.config?.telegram?.chatId;
      if (bot && chatId) {
        const tr = await fetch(`https://api.telegram.org/bot${bot}/sendMessage`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chat_id: chatId, text: `🔔 ${title}\n${text}` }),
        });
        results.telegram = tr.ok ? "ok" : "http " + tr.status;
      } else results.telegram = "skip";
    } catch (e) { results.telegram = "error: " + String(e); }

    return new Response(JSON.stringify(results), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    // возвращаем 200, чтобы вебхук не устраивал повторы-шторм
    return new Response("error: " + String(e), { status: 200 });
  }
});
