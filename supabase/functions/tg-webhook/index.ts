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

// Ответы бота исполнителю (Markdown: *код*)
const TG_TEXT: Record<string, { start: string; code: string }> = {
  ru: {
    start: "Здравствуйте! Вы подключены к HotelServe как внешний исполнитель.\n\nВаш код: *{code}*\n\nПередайте этот код отелю (или нескольким) — и заказы, назначенные вам, будут приходить сюда. Приложения и группы не нужны.",
    code: "Ваш код исполнителя: *{code}*\nПередайте его отелю, чтобы получать заказы.",
  },
  en: {
    start: "Hello! You are connected to HotelService as an external contractor.\n\nYour code: *{code}*\n\nGive this code to the hotel (or to several hotels) — orders assigned to you will arrive here. No apps or groups needed.",
    code: "Your contractor code: *{code}*\nGive it to the hotel to receive orders.",
  },
  si: {
    start: "ආයුබෝවන්! ඔබ HotelService වෙත බාහිර සේවා සපයන්නෙකු ලෙස සම්බන්ධ විය.\n\nඔබේ කේතය: *{code}*\n\nමෙම කේතය හෝටලයට (හෝ හෝටල් කිහිපයකට) දෙන්න — ඔබට පවරන ඇණවුම් මෙහි ලැබෙනු ඇත. යෙදුම් හෝ කණ්ඩායම් අවශ්‍ය නැත.",
    code: "ඔබේ සේවා සපයන්නා කේතය: *{code}*\nඇණවුම් ලබා ගැනීමට එය හෝටලයට දෙන්න.",
  },
  ta: {
    start: "வணக்கம்! நீங்கள் HotelService-இல் வெளிச் சேவை வழங்குநராக இணைக்கப்பட்டுள்ளீர்கள்.\n\nஉங்கள் குறியீடு: *{code}*\n\nஇந்தக் குறியீட்டை ஹோட்டலுக்கு (அல்லது பல ஹோட்டல்களுக்கு) வழங்குங்கள் — உங்களுக்கு ஒதுக்கப்படும் ஆர்டர்கள் இங்கே வந்து சேரும். செயலிகளோ குழுக்களோ தேவையில்லை.",
    code: "உங்கள் வழங்குநர் குறியீடு: *{code}*\nஆர்டர்களைப் பெற, இதை ஹோட்டலுக்கு வழங்குங்கள்.",
  },
};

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

    // язык ответа — язык Telegram исполнителя (ru/en/si/ta); иначе русский, как было
    const lc = String(msg.from?.language_code || "").toLowerCase().split("-")[0];
    const R = TG_TEXT[lc] || TG_TEXT.ru;
    const reply = (text.startsWith("/start") ? R.start : R.code).replace("{code}", String(code));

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
