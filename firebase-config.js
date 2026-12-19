// HotelServe — общий Firebase (push). Публичные клиентские ключи (безопасно хранить открыто).
// Проект: hotelprod-e895b (аккаунт Dob Vol). Сервисный JSON (отправка) — НЕ здесь, только на сервере-отправителе.
const firebaseConfig = {
  apiKey: "AIzaSyCJH7X9CFyFEsiGld01JX4GpKgu6hZ8BEU",
  authDomain: "hotelprod-e895b.firebaseapp.com",
  projectId: "hotelprod-e895b",
  storageBucket: "hotelprod-e895b.firebasestorage.app",
  messagingSenderId: "756731976466",
  appId: "1:756731976466:web:9036ac42fec81b4cc371cb",
  measurementId: "G-GBYVTNM6CR"
};
// VAPID (Web Push) публичный ключ — для getToken({ vapidKey }) на клиенте:
const VAPID_KEY = "BP0bpS02CYLI3R1K_mqMjtsbV8YzbzOApngh98cxqtfZlAnci676QVY3TlXaCYLGCnnwJ00IkTQYYBLcCaiaxrk";
