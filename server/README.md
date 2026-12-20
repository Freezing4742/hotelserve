# Гео-проверка регистрации (наш хостинг, рядом с фронтендом)
- Служба: `geo_gate.py` (только stdlib), слушает 127.0.0.1:8787.
- Apache: `ProxyPass /api/ http://127.0.0.1:8787/api/` + `ProxyPassReverse` (X-Forwarded-For ставит mod_proxy).
- systemd: `Environment=GEO_CSV=/opt/hotelserve/dbip-country-lite.csv HOOK_SECRET=…` (секрет — из хранилища «Доступы»).
- DB-IP Lite country CSV: https://db-ip.com/db/download/ip-to-country-lite — обновлять раз в месяц (cron), атрибуция CC BY 4.0.
- Supabase → Auth → Hooks → Before User Created → HTTPS `https://hotelservice.a-b.email/api/geo-signup-hook`.
- Вход уже зарегистрированных не ограничивается.
