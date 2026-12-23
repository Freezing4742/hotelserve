// HotelServe — Edge Function `notify`: на НОВЫЙ заказ шлёт (а) FCM-пуш персоналу/владельцу,
// (б) сообщение в Telegram-группу отеля, (в) ВНЕШНЕМУ исполнителю — на его мессенджер:
//     WhatsApp (главный путь, на номер) + Telegram (запасной, по коду через общий бот).
// Запускается вебхуком Supabase (INSERT в public.orders).
// Секреты — ТОЛЬКО из переменных окружения функции, НИКОГДА в коде/репозитории:
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, FIREBASE_SERVICE_ACCOUNT (весь JSON строкой),
//   TELEGRAM_BOT_TOKEN, WHATSAPP_TOKEN, WHATSAPP_PHONE_ID (WhatsApp Business API, Meta Cloud API)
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

// Правило маршрутизации по категории (зеркало staff.html): индекс правила по категории заказа.
type Rule = { role?: string; roles?: string[]; channel?: string; channels?: string[] };
function routedRule(p: Record<string, unknown>, routing: { rules?: Rule[] } | undefined): Rule | null {
  const r = (routing && routing.rules) || [];
  const cat = (p.cat as string) || "отель";
  const i = cat === "ресторан" ? 2 : cat === "завтрак" ? 1 : cat === "сторонние" ? 4 : 0;
  return r[i] || null;
}
// Несколько ролей и несколько каналов на правило (старые правила: role/channel).
function routedRoles(p: Record<string, unknown>, routing: { rules?: Rule[] } | undefined): string[] {
  if (p.role) return [String(p.role)];
  const x = routedRule(p, routing);
  const a = x ? ((x.roles && x.roles.length) ? x.roles : (x.role ? [x.role] : [])) : [];
  return a.length ? a : ["Ресепшн"];
}
function routedChannels(p: Record<string, unknown>, routing: { rules?: Rule[] } | undefined): string[] | null {
  const x = routedRule(p, routing);
  if (!x) return null;
  if (x.channels && x.channels.length) return x.channels;
  return null; // старое правило — прежнее поведение (все каналы)
}
// Куда маршрутизируется заказ (зеркало staff.html routedRole): по категории через routing.rules.
function routedRole(p: Record<string, unknown>, routing: { rules?: { role?: string }[] } | undefined): string {
  if (p.role) return String(p.role);
  const r = (routing && routing.rules) || [];
  const byIdx = (i: number) => (r[i] && r[i].role) || "Ресепшн";
  const cat = (p.cat as string) || "отель";
  if (cat === "ресторан") return byIdx(2);
  if (cat === "завтрак") return byIdx(1);
  if (cat === "сторонние") return byIdx(4);
  return byIdx(0);
}

// Тексты оповещений на языке панели отеля (config.adminLang: ru/en/si/ta). Нет языка или он другой — русский, как было.
const NT: Record<string, { title: string; newOrder: string; room: string; extTitle: string; guestContact: string }> = {
  ru: { title: "Новый заказ · {hotel}", newOrder: "Новый заказ", room: "Комната {room}", extTitle: "🔔 Новый заказ (внешний) · {hotel}", guestContact: "Контакт гостя: {phone}" },
  en: { title: "New order · {hotel}", newOrder: "New order", room: "Room {room}", extTitle: "🔔 New order (external) · {hotel}", guestContact: "Guest contact: {phone}" },
  si: { title: "නව ඇණවුම · {hotel}", newOrder: "නව ඇණවුම", room: "කාමරය {room}", extTitle: "🔔 නව ඇණවුම (බාහිර) · {hotel}", guestContact: "ආගන්තුක සම්බන්ධතාව: {phone}" },
  ta: { title: "புதிய ஆர்டர் · {hotel}", newOrder: "புதிய ஆர்டர்", room: "அறை {room}", extTitle: "🔔 புதிய ஆர்டர் (வெளிச் சேவை) · {hotel}", guestContact: "விருந்தினர் தொடர்பு: {phone}" },
};
const fill = (t: string, v: Record<string, unknown>) => t.replace(/\{(\w+)\}/g, (m, k) => (k in v ? String(v[k]) : m));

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

    const tl = NT[String(hotel.config?.adminLang || "ru")] || NT.ru;
    const hn = hotel.name || "HotelService";
    const title = fill(tl.title, { hotel: hn });
    const p = rec.payload || {} as Record<string, unknown>;
    const text = [p.room ? fill(tl.room, { room: p.room }) : "", p.title || p.name || p.cat || "", p.qty ? `× ${p.qty}` : ""]
      .filter(Boolean).join(" · ") || tl.newOrder;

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

    // (в) ВНЕШНИЙ исполнитель — заказ на его мессенджер: WhatsApp (главный) + Telegram (запасной).
    // Исполнитель никуда не вступает: WhatsApp — на его номер; Telegram — по коду (нажал «Старт» у бота).
    try {
      const roles = routedRoles(p, hotel.config?.routing);
      const chs = routedChannels(p, hotel.config?.routing);
      if (roles.includes("Внешний исполнитель")) {
        const ext = (hotel.config?.ext || {}) as { phone?: string; code?: string };
        const phone = (p.contractorPhone as string) || ext.phone;
        const code = (p.contractorCode as string) || ext.code;
        const detail = `${fill(tl.extTitle, { hotel: hn })}\n${text}` +
          (p.room ? `\n${fill(tl.room, { room: p.room })}` : "") + (p.phone ? `\n${fill(tl.guestContact, { phone: p.phone })}` : "");
        const ext_res: Record<string, unknown> = {};

        // WhatsApp — главный канал (Meta Cloud API). Вне 24-ч окна нужен одобренный шаблон (см. CONTRACTORS.md).
        try {
          const WT = Deno.env.get("WHATSAPP_TOKEN");
          const WP = Deno.env.get("WHATSAPP_PHONE_ID");
          if (chs && !chs.includes("whatsapp")) ext_res.whatsapp = "skip (канал выключен в маршрутизации)";
          else if (WT && WP && phone) {
            const to = String(phone).replace(/[^\d]/g, "");
            const wr = await fetch(`https://graph.facebook.com/v21.0/${WP}/messages`, {
              method: "POST",
              headers: { Authorization: `Bearer ${WT}`, "Content-Type": "application/json" },
              body: JSON.stringify({ messaging_product: "whatsapp", to, type: "text", text: { body: detail } }),
            });
            ext_res.whatsapp = wr.ok ? "ok" : "http " + wr.status;
          } else ext_res.whatsapp = phone ? "skip (нет креды платформы WHATSAPP_*)" : "skip (нет номера)";
        } catch (e) { ext_res.whatsapp = "error: " + String(e); }

        // Telegram — запасной канал: по коду исполнителя через общий бот.
        try {
          const bot = Deno.env.get("TELEGRAM_BOT_TOKEN");
          if (chs && !chs.includes("telegram")) ext_res.telegram = "skip (канал выключен в маршрутизации)";
          else if (bot && code) {
            const c = (await (await fetch(
              `${SB}/rest/v1/contractors?code=eq.${encodeURIComponent(String(code).toUpperCase())}&select=tg_chat_id`,
              { headers: h },
            )).json())[0];
            if (c?.tg_chat_id) {
              const tr = await fetch(`https://api.telegram.org/bot${bot}/sendMessage`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ chat_id: c.tg_chat_id, text: detail }),
              });
              ext_res.telegram = tr.ok ? "ok" : "http " + tr.status;
            } else ext_res.telegram = "no_chat (исполнитель не нажал «Старт»)";
          } else ext_res.telegram = code ? "skip (нет токена бота)" : "skip (нет кода)";
        } catch (e) { ext_res.telegram = "error: " + String(e); }

        results.contractor = ext_res;
      } else results.contractor = "skip (внутренний заказ)";
    } catch (e) { results.contractor = "error: " + String(e); }

    // (г) ПЕРСОНАЛЬНЫЙ Telegram штатного сотрудника — только ЕГО заказы (по его роли), индивидуально по галочке.
    try {
      const bot = Deno.env.get("TELEGRAM_BOT_TOKEN");
      const roles = routedRoles(p, hotel.config?.routing);
      const chs = routedChannels(p, hotel.config?.routing);
      const staffCfg = (hotel.config?.staff || []) as { role?: string; name?: string; tg?: string; tgOn?: boolean }[];
      const targets = (chs && !chs.includes("telegram")) ? [] : staffCfg.filter((s) => s.tg && s.tgOn && roles.includes(String(s.role)));
      if (bot && targets.length) {
        const detail = `🔔 ${title}\n${text}` + (p.room ? `\n${fill(tl.room, { room: p.room })}` : "");
        const sres: Record<string, unknown> = {};
        for (const st of targets) {
          try {
            const c = (await (await fetch(
              `${SB}/rest/v1/contractors?code=eq.${encodeURIComponent(String(st.tg).toUpperCase())}&select=tg_chat_id`,
              { headers: h },
            )).json())[0];
            if (c?.tg_chat_id) {
              const tr = await fetch(`https://api.telegram.org/bot${bot}/sendMessage`, {
                method: "POST", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ chat_id: c.tg_chat_id, text: detail }),
              });
              sres[st.name || st.role || "?"] = tr.ok ? "ok" : "http " + tr.status;
            } else sres[st.name || st.role || "?"] = "no_chat (не нажал «Старт»)";
          } catch (e) { sres[st.name || st.role || "?"] = "error: " + String(e); }
        }
        results.staff_telegram = sres;
      } else results.staff_telegram = bot ? "skip (нет сотрудников с галкой для этой роли)" : "skip (нет токена бота)";
    } catch (e) { results.staff_telegram = "error: " + String(e); }

    return new Response(JSON.stringify(results), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    // возвращаем 200, чтобы вебхук не устраивал повторы-шторм
    return new Response("error: " + String(e), { status: 200 });
  }
});
