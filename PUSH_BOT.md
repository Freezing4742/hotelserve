# HotelServe — Push (FCM) и Telegram-бот

Уведомления о новых заказах: **FCM web-push** персоналу/владельцу + сообщение в **Telegram-группу** отеля.
Единый серверный отправитель — Supabase Edge Function `notify` — срабатывает по вебхуку на новый заказ.

Код в репозитории готов. Ниже — шаги **go-live** (выполняются с доступом и секретами; **в этой сборке ничего не задеплоено**).

> **Внешние исполнители** (трансфер/гид/врач — заказ им на WhatsApp/Telegram, без приложений и групп) — см. отдельный файл **`CONTRACTORS.md`**.

## Что уже в коде
- `supabase/migrations/0003_push_and_notify.sql` — таблица `push_tokens` + RPC `upsert_push_token`.
- `firebase-messaging-sw.js` — service worker фоновых push (проект hotelprod-e895b, ключи из `firebase-config.js`).
- `db.js` — `DB.initPush(slug, role)` (регистрация токена, мягкая деградация) и `DB.upsertPushToken`.
- `client.html` / `staff.html` — подключают Firebase и регистрируют push (гость / персонал).
- `index.html` — поле «Telegram-группа (chat id)» в настройках отеля → `config.telegram.chatId`.
- `supabase/functions/notify/index.ts` — отправитель (FCM HTTP v1 + Telegram), секреты только из env.

## Секреты (НЕ в репозитории — только в секретах функции)
Задать в Supabase (Dashboard → Edge Functions → notify → Secrets, или `supabase secrets set`):
- `FIREBASE_SERVICE_ACCOUNT` — весь JSON сервисного аккаунта Firebase (Project settings → Service accounts → Generate new private key). **Секрет, не коммитить.**
- `TELEGRAM_BOT_TOKEN` — токен бота от BotFather. **Секрет.**
- `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` — обычно доступны функции автоматически; если нет — задать.

## Шаги go-live
1. **Миграция:** применить `0003_push_and_notify.sql` в Supabase (SQL editor) — как 0001/0002.
2. **Бот:** BotFather → `/newbot` → получить токен. Создать Telegram-группу персонала/партнёров, добавить бота. Узнать `chatId` группы (добавить бота `@RawDataBot`, либо `getUpdates`: `https://api.telegram.org/bot<ТОКЕН>/getUpdates` после сообщения в группе — поле `chat.id`, для групп отрицательное). Детали регистрации бота — в `НАСТРОЙКА.md`.
3. **Chat id в отель:** в конструкторе (index.html) → настройки «Оповещения» → поле «Telegram-группа (chat id)» → сохранить (уедет в `config.telegram.chatId`).
4. **Функция:** `supabase functions deploy notify` (с установленным Supabase CLI и привязанным проектом). Задать секреты (см. выше).
5. **Вебхук на новый заказ:** Supabase → Database → Webhooks → New hook: таблица `public.orders`, событие `INSERT`, тип HTTP Request, POST на `https://grqzrzhqhddcspkrsivt.supabase.co/functions/v1/notify`, заголовок `Authorization: Bearer <SERVICE_ROLE_KEY>`.
6. **Проверка:** сделать заказ в client.html → персонал получает push, в группе появляется сообщение.

## Примечания
- Публичные ключи клиента (apiKey, VAPID) — в `firebase-config.js`, это безопасно.
- Сервисный JSON Firebase и токен бота — **секреты**, живут только в секретах функции.
- Push требует HTTPS и разрешения в браузере; при отказе приложение работает без пуша (мягкая деградация).
