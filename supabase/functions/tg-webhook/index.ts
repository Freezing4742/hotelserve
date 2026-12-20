// HotelServe — Edge Function `tg-webhook`: приём апдейтов ОБЩЕГО Telegram-бота (@Hotelservice94_bot).
// ВНЕШНИЙ исполнитель (трансфер/гид/врач…) один раз жмёт «Старт» → регистрируем его chat_id и
// выдаём КОД, который он отдаёт отелю(ям). Дальше заказы приходят ему сюда. Приложений/групп не нужно.
// Секреты — ТОЛЬКО из env, НИКОГДА в коде/репозитории:
//   TELEGRAM_BOT_TOKEN, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY
//
// GO-LIVE:
//   1) supabase functions deploy tg-webhook --no-verify-jwt   (Telegram не шлёт заголовок Authorization)
//   2) задать секрет TELEGRAM_BOT_TOKEN (общий с notify)
//   3) установить вебхук Telegram:
//      https://api.telegram.org/bot<TOKEN>/setWebhook?url=https://grqzrzhqhddcspkrsivt.supabase.co/functions/v1/tg-webhook

Deno.serve(async (req) => {
  try {
    const u = await req.json().catch(() => ({}));
    const msg = u.message || u.edited_message;
    const chat = msg?.chat;
    if (!chat?.id) return new Response("ok", { status: 200 });

    const bot = Deno.env.get("TELEGRAM_BOT_TOKEN");
    const SB = Deno.env.get("SUPABASE_URL")!;
    const SRK = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const text = (msg.text || "").trim();
    const name = [chat.first_name, chat.last_name].filter(Boolean).join(" ") ||
      chat.title || chat.username || null;

    // регистрируем/находим исполнителя по chat_id, получаем его код
    const rr = await fetch(`${SB}/rest/v1/rpc/register_contractor`, {
      method: "POST",
      headers: { apikey: SRK, Authorization: `Bearer ${SRK}`, "Content-Type": "application/json" },
      body: JSON.stringify({ p_chat_id: chat.id, p_name: name }),
    });
    const code = await rr.json(); // scalar text — код исполнителя

    const reply = text.startsWith("/start")
      ? `Здравствуйте! Вы подключены к HotelServe как внешний исполнитель.\n\n` +
        `Ваш код: *${code}*\n\n` +
        `Передайте этот код отелю (или нескольким) — и заказы, назначенные вам, будут приходить сюда. ` +
        `Приложения и группы не нужны.`
      : `Ваш код исполнителя: *${code}*\nПередайте его отелю, чтобы получать заказы.`;

    if (bot) {
      await fetch(`https://api.telegram.org/bot${bot}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: chat.id, text: reply, parse_mode: "Markdown" }),
      });
    }
    return new Response("ok", { status: 200 });
  } catch (_e) {
    // всегда 200 — чтобы Telegram не ретраил штормом
    return new Response("ok", { status: 200 });
  }
});
