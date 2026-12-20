// db.js — слой данных HotelServe поверх Supabase.
// Один общий бэкенд на все отели; тенанты различаются по slug. Изоляция — RLS на сервере.
// Ключи здесь ПУБЛИЧНЫЕ (anon/publishable) — безопасны в браузере. Секреты (service_role, пароль БД) тут НЕ используются никогда.
//
// Подключение в HTML (перед этим файлом):
//   <script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2"></script>
//   <script src="supabase-config.js"></script>   // задаёт SUPABASE_URL, SUPABASE_KEY
//   <script src="db.js"></script>
//
// Схема: см. supabase/migrations/0001_init.sql
//   hotels(id, owner, slug, name, config jsonb)  — RLS: владелец видит/правит только свой
//   orders(id, hotel_id, payload, status)        — RLS: владелец; гость — только через RPC
//   RPC get_hotel_public(p_slug) — публичный конфиг БЕЗ паролей (config минус admin/staff)
//   RPC place_order(p_slug, p_payload) — гость кладёт заказ без входа
//   realtime: публикация supabase_realtime на orders

/* global supabase, SUPABASE_URL, SUPABASE_KEY, firebase, firebaseConfig, VAPID_KEY */
(function (global) {
  'use strict';

  if (!global.supabase || !global.supabase.createClient) {
    console.error('[db] supabase-js не загружен — подключите CDN до db.js');
    return;
  }
  if (typeof SUPABASE_URL === 'undefined' || typeof SUPABASE_KEY === 'undefined') {
    console.error('[db] нет supabase-config.js (SUPABASE_URL / SUPABASE_KEY)');
    return;
  }

  const sb = global.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: { persistSession: true, autoRefreshToken: true }
  });

  // slug из адреса: ?hotel=sunrise  (позже добавим поддомены)
  function slugFromUrl() {
    const m = location.search.match(/[?&]hotel=([a-z0-9-]+)/i);
    return m ? m[1].toLowerCase() : null;
  }

  const DB = {
    sb,
    slugFromUrl,

    // ——— Владелец отеля (аккаунт в Supabase Auth, email+пароль) ———
    // Регистрация открыта (гео-IP LK ограничивает её на уровне Netlify Edge — отдельно).
    // Подтверждение почты включено: после signUp придёт письмо, вход — после подтверждения.
    async registerOwner(email, password) {
      const { data, error } = await sb.auth.signUp({ email, password });
      if (error) throw error;
      return data; // data.user создан; если нужна верификация — data.session == null
    },
    async loginOwner(email, password) {
      const { data, error } = await sb.auth.signInWithPassword({ email, password });
      if (error) throw error;
      return data;
    },
    async logoutOwner() {
      const { error } = await sb.auth.signOut();
      if (error) throw error;
    },
    async currentOwner() {
      const { data } = await sb.auth.getUser();
      return data ? data.user : null;
    },
    onAuth(cb) {
      return sb.auth.onAuthStateChange((_e, session) => cb(session ? session.user : null));
    },

    // ——— Отель-тенант владельца (RLS пускает только к своему) ———
    async myHotel() {
      const { data, error } = await sb.from('hotels').select('*').limit(1).maybeSingle();
      if (error) throw error;
      return data; // null, если у владельца ещё нет отеля
    },
    // Создать/обновить свой отель. slug уникален; config — весь объект конструктора (вкл. admin/staff).
    async saveHotel({ id, slug, name, config }) {
      const owner = await this.currentOwner();
      if (!owner) throw new Error('нужен вход владельца');
      const row = { owner: owner.id, slug, name, config };
      if (id) row.id = id;
      const { data, error } = await sb.from('hotels').upsert(row).select().single();
      if (error) throw error;
      return data;
    },

    // ——— Гость (публично, без входа) ———
    async getHotelPublic(slug) {
      const { data, error } = await sb.rpc('get_hotel_public', { p_slug: slug });
      if (error) throw error;
      return data; // JSON без паролей, или null если нет такого отеля
    },
    // Вход гостя: логин+пароль (или из QR) проверяет сервер → {token, room, name}
    async guestLogin(slug, login, pwd) {
      const { data, error } = await sb.rpc('guest_login', { p_slug: slug, p_login: login, p_pwd: pwd });
      if (error) throw error;
      return data;
    },
    // Заказ гостя — только по токену его сессии; номер комнаты сервер берёт из сессии
    async placeOrderGuest(token, payload) {
      const { data, error } = await sb.rpc('place_order_guest', { p_token: token, p_payload: payload });
      if (error) throw error;
      return data;
    },
    // Все заказы гостя за проживание (по токену сессии)
    async guestOrders(token) {
      const { data, error } = await sb.rpc('guest_orders', { p_token: token });
      if (error) throw error;
      return data || [];
    },
    // Персонал (Ресепшн/Админ): «Оплачено» — выполненные заказы гостя → оплачены, запись оплаты
    async staffPay(token, orderIds, guest, name, room) {
      const { data, error } = await sb.rpc('staff_pay', { p_token: token, p_orders: orderIds, p_guest: guest, p_name: name, p_room: room });
      if (error) throw error;
      return data;
    },
    async staffPayments(token) {
      const { data, error } = await sb.rpc('staff_payments', { p_token: token });
      if (error) throw error;
      return data || [];
    },
    async placeOrder(slug, payload) {
      const { data, error } = await sb.rpc('place_order', { p_slug: slug, p_payload: payload });
      if (error) throw error;
      return data;
    },
    // Гость отменяет свой заказ (пока он «новый») — настоящая отмена на сервере, админ видит «отменён»
    async cancelOrder(orderId) {
      const { error } = await sb.rpc('cancel_order', { p_order: orderId });
      if (error) throw error;
    },

    // ——— Персонал (вход логин+PIN, увеличение 2) и статус заказа для гостя ———
    async staffLogin(slug, login, pwd) {
      const { data, error } = await sb.rpc('staff_login', { p_slug: slug, p_login: login, p_pwd: pwd });
      if (error) throw error;
      return data; // {token, hotel_id, role, name}
    },
    async staffOrders(token) {
      const { data, error } = await sb.rpc('staff_orders', { p_token: token });
      if (error) throw error;
      return data || [];
    },
    async staffClients(token) {
      const { data, error } = await sb.rpc('staff_clients', { p_token: token });
      if (error) throw error;
      return data || [];
    },
    async staffSetStatus(token, orderId, status, offer) {
      const { error } = await sb.rpc('staff_set_status', { p_token: token, p_order: orderId, p_status: status, p_offer: offer == null ? null : offer });
      if (error) throw error;
    },
    async orderStatus(orderId) {
      const { data, error } = await sb.rpc('order_status', { p_order: orderId });
      if (error) throw error;
      return data; // {id, status, payload} или null
    },

    // ——— Push-токены (увеличение 3) ———
    async upsertPushToken(slug, token, role) {
      const { error } = await sb.rpc('upsert_push_token', { p_slug: slug, p_token: token, p_role: role || 'guest' });
      if (error) throw error;
    },
    // Инициализация web-push (FCM). Мягкая деградация: нет поддержки/отказ → false, приложение работает дальше.
    // Требует в HTML подключённых firebase-app/messaging (compat) и firebase-config.js (firebaseConfig, VAPID_KEY).
    async initPush(slug, role) {
      try {
        if (!slug) return false;
        if (typeof firebase === 'undefined' || !firebase.messaging) return false;
        if (!('serviceWorker' in navigator) || !('Notification' in window)) return false;
        const perm = await Notification.requestPermission();
        if (perm !== 'granted') return false;
        const reg = await navigator.serviceWorker.register('firebase-messaging-sw.js');
        if (!firebase.apps.length) firebase.initializeApp(firebaseConfig);
        const token = await firebase.messaging().getToken({
          vapidKey: (typeof VAPID_KEY !== 'undefined' ? VAPID_KEY : undefined),
          serviceWorkerRegistration: reg
        });
        if (!token) return false;
        await this.upsertPushToken(slug, token, role);
        return true;
      } catch (e) { console.warn('[push]', e); return false; }
    },

    // ——— Realtime заказов (для персонала/админа своего отеля) ———
    subscribeOrders(hotelId, onChange) {
      const ch = sb
        .channel('orders-' + hotelId)
        .on('postgres_changes',
          { event: '*', schema: 'public', table: 'orders', filter: 'hotel_id=eq.' + hotelId },
          (payload) => onChange(payload))
        .subscribe();
      return () => sb.removeChannel(ch); // функция отписки
    }
  };

  global.DB = DB;
})(window);
