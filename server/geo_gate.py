#!/usr/bin/env python3
"""HotelServe geo-gate: регистрация владельца только с IP Шри-Ланки (LK).

Работает на нашем хостинге за Apache (ProxyPass /api/ -> 127.0.0.1:8787).
  POST /api/geo-signup-hook  — Supabase Auth hook «Before User Created» (HTTPS).
                               LK -> 200 {} ; иначе -> 200 {"error":{"http_code":403,...}}.
  GET  /api/geo              — {"country":"LK"|"XX","allowed":bool} для экрана регистрации.
Вход уже зарегистрированных этим не ограничивается (хук срабатывает только на создание пользователя).

Окружение:
  HOOK_SECRET  — секрет хука из Supabase («v1,whsec_...»), берётся из хранилища «Доступы».
  GEO_CSV      — DB-IP Lite country CSV (dbip-country-lite-YYYY-MM.csv), обновлять раз в месяц.
                 Лицензия CC BY 4.0: атрибуция «IP Geolocation by DB-IP» в «О приложении».
  ALLOW        — коды стран через запятую (по умолчанию LK).
Только стандартная библиотека Python 3.
"""
import base64, bisect, csv, hashlib, hmac, ipaddress, json, os, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ALLOW = {c.strip().upper() for c in os.environ.get("ALLOW", "LK").split(",") if c.strip()}
MSG = "Registration is available only from Sri Lanka / Регистрация доступна только из Шри-Ланки"


def load_ranges(path):
    """Держим в памяти только диапазоны разрешённых стран: (start, end) по версиям IP."""
    r = {4: [], 6: []}
    with open(path, newline="") as f:
        for row in csv.reader(f):
            if len(row) < 3 or row[2].strip().upper() not in ALLOW:
                continue
            a, b = ipaddress.ip_address(row[0]), ipaddress.ip_address(row[1])
            r[a.version].append((int(a), int(b)))
    for v in r:
        r[v].sort()
    return r


RANGES = load_ranges(os.environ["GEO_CSV"])
STARTS = {v: [s for s, _ in RANGES[v]] for v in RANGES}


def allowed_ip(ip):
    try:
        a = ipaddress.ip_address((ip or "").strip())
    except ValueError:
        return False
    if a.version == 6 and a.ipv4_mapped:
        a = a.ipv4_mapped
    n, v = int(a), a.version
    i = bisect.bisect_right(STARTS[v], n) - 1
    return i >= 0 and RANGES[v][i][0] <= n <= RANGES[v][i][1]


def verify(headers, body):
    """Standard Webhooks: подпись v1 = base64(HMAC-SHA256(secret, id.timestamp.body))."""
    sec = os.environ.get("HOOK_SECRET", "")
    if not sec:
        return False
    key = base64.b64decode(sec.split("whsec_", 1)[-1])
    wid, ts, sig = headers.get("webhook-id", ""), headers.get("webhook-timestamp", ""), headers.get("webhook-signature", "")
    try:
        if abs(time.time() - int(ts)) > 300:
            return False
    except ValueError:
        return False
    mac = base64.b64encode(hmac.new(key, f"{wid}.{ts}.".encode() + body, hashlib.sha256).digest()).decode()
    return any(hmac.compare_digest(mac, s.split(",", 1)[-1]) for s in sig.split())


def client_ip(h):
    # Apache (mod_proxy) ДОПИСЫВАЕТ реальный адрес посетителя в конец X-Forwarded-For;
    # начало заголовка может подделать сам клиент, поэтому берём ПОСЛЕДНИЙ адрес.
    xff = [p.strip() for p in h.headers.get("X-Forwarded-For", "").split(",") if p.strip()]
    return xff[-1] if xff else h.client_address[0]


class H(BaseHTTPRequestHandler):
    def send(self, code, obj):
        b = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def do_GET(self):
        if self.path.split("?")[0] != "/api/geo":
            return self.send(404, {})
        ok = allowed_ip(client_ip(self))
        self.send(200, {"allowed": ok, "country": "LK" if ok else "XX"})

    def do_POST(self):
        if self.path.split("?")[0] != "/api/geo-signup-hook":
            return self.send(404, {})
        body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        if not verify({k.lower(): v for k, v in self.headers.items()}, body):
            return self.send(401, {"error": {"http_code": 401, "message": "bad signature"}})
        try:
            ip = (json.loads(body).get("metadata") or {}).get("ip_address", "")
        except ValueError:
            ip = ""
        if allowed_ip(ip):
            return self.send(200, {})
        # GoTrue: на HTTP 400 отвечает 500 «Invalid payload sent to hook» (supabase/auth#2235);
        # отказ отдаём HTTP 200 с телом error — тогда клиент получает 403 с нашим текстом.
        self.send(200, {"error": {"http_code": 403, "message": MSG}})

    def log_message(self, fmt, *a):
        pass  # IP посетителей в лог не пишем


if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1", int(os.environ.get("PORT", "8787"))), H).serve_forever()
