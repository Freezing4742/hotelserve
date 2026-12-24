#!/usr/bin/env node
// Разовый перенос фото отеля из конфига (base64 в hotels.config) в Supabase Storage (бакет hotel-photos, миграция 0012).
// То же делает кабинет при следующем сохранении владельцем; скрипт — чтобы перенести сразу (например, демо-отель).
// Node 18+ (fetch, Blob). По умолчанию — ПРОБНЫЙ прогон: только показывает, что будет сделано, ничего не пишет.
//
//   SUPABASE_SERVICE_KEY=…  node tools/migrate-photos.mjs demo            — показать (ничего не пишет)
//   SUPABASE_SERVICE_KEY=…  node tools/migrate-photos.mjs demo --apply    — загрузить фото и переписать config
//   SUPABASE_ACCESS_TOKEN=sbp_…  …                                         — вместо ключа: личный токен Management API
//                                                                            (ключ service_role берётся через API проекта)
//   OWNER_EMAIL=… OWNER_PASSWORD=…  …                                      — или вход владельца отеля (RLS, без служебных ключей)
//   … --export ./backup-demo                                               — скачать все фото отеля из Storage в папку (резервная копия)
//
// Ужатие: как в кабинете — превью 400px и большой 1280px в WebP + средний цвет. Нужен пакет sharp
// (поставить рядом с запуском: cd /tmp/x && npm i sharp && node <repo>/tools/migrate-photos.mjs demo).
// Без sharp — только с флагом --no-resize: картинка грузится как есть (src = big), размер берётся из заголовка JPEG/PNG.
// Перед записью config сохраняется в hotel-<slug>-config-backup-<время>.json в текущей папке (для отката).
// Адрес проекта — из supabase-config.js (или SUPABASE_URL).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const cfgSrc = fs.readFileSync(path.join(HERE, '..', 'supabase-config.js'), 'utf8');
const URL_ = (process.env.SUPABASE_URL || cfgSrc.match(/SUPABASE_URL\s*=\s*"([^"]+)"/)[1]).replace(/\/+$/, '');
const PUB_KEY = cfgSrc.match(/SUPABASE_KEY\s*=\s*"([^"]+)"/)[1];
const REF = (URL_.match(/^https:\/\/([a-z0-9]+)\.supabase\.co/) || [])[1] || '';
const BUCKET = 'hotel-photos';
const args = process.argv.slice(2);
const slug = args.find(a => !a.startsWith('--') && !/^[.\/]/.test(a) && a !== argVal('--export'));
const APPLY = args.includes('--apply'), NO_RESIZE = args.includes('--no-resize'), EXPORT = argVal('--export');
function argVal(k) { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; }
const log = (...a) => console.log(...a);
const kb = n => (n / 1024).toFixed(1) + ' KB';

// ——— доступ ———
async function auth() {
  const sk = process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (sk) return hdr(sk, sk);
  if (process.env.SUPABASE_ACCESS_TOKEN) {
    if (!REF) throw new Error('не удалось понять ref проекта из ' + URL_);
    const r = await fetch(`https://api.supabase.com/v1/projects/${REF}/api-keys?reveal=true`, { headers: { Authorization: 'Bearer ' + process.env.SUPABASE_ACCESS_TOKEN } });
    if (!r.ok) throw new Error('Management API api-keys: ' + r.status + ' ' + await r.text());
    const keys = await r.json();
    const k = keys.find(x => x.name === 'service_role') || keys.find(x => x.type === 'secret');
    if (!k || !k.api_key) throw new Error('в ответе Management API нет ключа service_role/secret');
    return hdr(k.api_key, k.api_key);
  }
  if (process.env.OWNER_EMAIL && process.env.OWNER_PASSWORD) {
    const r = await fetch(`${URL_}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: PUB_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: process.env.OWNER_EMAIL, password: process.env.OWNER_PASSWORD }) });
    if (!r.ok) throw new Error('вход владельца: ' + r.status + ' ' + await r.text());
    return hdr(PUB_KEY, (await r.json()).access_token);
  }
  throw new Error('нужен SUPABASE_SERVICE_KEY, или SUPABASE_ACCESS_TOKEN, или OWNER_EMAIL + OWNER_PASSWORD');
}
// новые ключи (sb_secret_…/sb_publishable_…) — только в apikey; JWT (eyJ…) — ещё и в Authorization
function hdr(apikey, bearer) { const h = { apikey }; if (/^eyJ/.test(bearer)) h.Authorization = 'Bearer ' + bearer; return h; }

// ——— фото в конфиге (та же логика, что HS_PH в db.js) ———
const isData = v => typeof v === 'string' && /^data:image\//i.test(v);
function dataIn(o, out = new Set()) { if (isData(o)) out.add(o); else if (o && typeof o === 'object') for (const k of Object.keys(o)) { if (k[0] !== '_') dataIn(o[k], out); } return out; }
function replaceIn(o, map) { let n = 0; if (!o || typeof o !== 'object') return 0;
  for (const k of Object.keys(o)) { const v = o[k]; if (typeof v === 'string' && map.has(v)) { o[k] = map.get(v); n++; } else if (v && typeof v === 'object') n += replaceIn(v, map); } return n; }
function decodeData(d) { const m = String(d).match(/^data:([^;,]+)?(;base64)?,(.*)$/s); if (!m) throw new Error('bad data url');
  return { type: m[1] || 'image/jpeg', buf: m[2] ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3]), 'binary') }; }
// размер из заголовка JPEG/PNG (для --no-resize)
function dims(buf) {
  if (buf[0] === 0x89 && buf.toString('ascii', 1, 4) === 'PNG') return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  if (buf[0] === 0xff && buf[1] === 0xd8) { let i = 2; while (i < buf.length) { if (buf[i] !== 0xff) { i++; continue; } const t = buf[i + 1], L = buf.readUInt16BE(i + 2);
    if (t >= 0xc0 && t <= 0xcf && t !== 0xc4 && t !== 0xc8 && t !== 0xcc) return { w: buf.readUInt16BE(i + 7), h: buf.readUInt16BE(i + 5) }; i += 2 + L; } }
  return { w: 0, h: 0 };
}
async function loadSharp() {
  try { return (await import('sharp')).default; } catch (e) {}
  try { return createRequire(path.join(process.cwd(), 'x.js'))('sharp'); } catch (e) {}
  return null;
}
// картинка → [{buf,type,w,h,role}], c
async function variants(sharp, buf, type) {
  if (!sharp) { const d = dims(buf); return { list: [{ buf, type: type === 'image/png' ? 'image/png' : 'image/jpeg', w: d.w, h: d.h, role: 'both' }], c: '' }; }
  const img = sharp(buf).rotate(); const meta = await img.metadata(); const W = meta.autoOrient ? meta.autoOrient.width : meta.width;
  const one = async (w, q) => { const { data, info } = await sharp(buf).rotate().resize({ width: Math.min(W, w), withoutEnlargement: true }).webp({ quality: Math.round(q * 100) }).toBuffer({ resolveWithObject: true });
    return { buf: data, type: 'image/webp', w: info.width, h: info.height }; };
  const prev = await one(400, 0.75); const large = W > 400 ? await one(1280, 0.82) : prev;
  const px = await sharp(buf).rotate().resize(1, 1, { fit: 'fill' }).removeAlpha().raw().toBuffer();
  const c = '#' + [px[0], px[1], px[2]].map(x => x.toString(16).padStart(2, '0')).join('');
  return { list: large === prev ? [Object.assign(prev, { role: 'both' })] : [Object.assign(prev, { role: 'src' }), Object.assign(large, { role: 'big' })], c };
}
const extOf = t => t === 'image/webp' ? 'webp' : t === 'image/png' ? 'png' : 'jpg';
const pathOf = (v) => `${slug}/${crypto.createHash('sha256').update(v.buf).digest('hex')}-${v.buf.length}.${extOf(v.type)}`;
const publicUrl = p => `${URL_}/storage/v1/object/public/${BUCKET}/${p}`;
async function upload(H, p, v) {
  const r = await fetch(`${URL_}/storage/v1/object/${BUCKET}/${p}`, { method: 'POST',
    headers: Object.assign({ 'Content-Type': v.type, 'cache-control': 'max-age=31536000', 'x-upsert': 'false' }, H), body: v.buf });
  if (r.ok) return 'new';
  const t = await r.text(); if (r.status === 409 || /already exists|duplicate/i.test(t)) return 'exists';
  throw new Error(`upload ${p}: ${r.status} ${t}`);
}

async function exportAll(H) {
  fs.mkdirSync(EXPORT, { recursive: true }); let n = 0, off = 0;
  for (;;) {
    const r = await fetch(`${URL_}/storage/v1/object/list/${BUCKET}`, { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, H),
      body: JSON.stringify({ prefix: slug + '/', limit: 1000, offset: off }) });
    if (!r.ok) throw new Error('list: ' + r.status + ' ' + await r.text());
    const items = (await r.json()).filter(x => x && x.id); if (!items.length) break;
    for (const it of items) { const f = await fetch(publicUrl(slug + '/' + it.name)); if (!f.ok) { log('  ✗', it.name, f.status); continue; }
      fs.writeFileSync(path.join(EXPORT, it.name), Buffer.from(await f.arrayBuffer())); n++; }
    if (items.length < 1000) break; off += items.length;
  }
  log(`скачано файлов: ${n} → ${path.resolve(EXPORT)}`);
}

async function main() {
  if (!slug) { log('использование: node tools/migrate-photos.mjs <slug> [--apply] [--no-resize] [--export <папка>]'); process.exit(2); }
  const H = await auth();
  if (EXPORT) return exportAll(H);
  const r = await fetch(`${URL_}/rest/v1/hotels?slug=eq.${encodeURIComponent(slug)}&select=id,slug,config`, { headers: H });
  if (!r.ok) throw new Error('чтение отеля: ' + r.status + ' ' + await r.text());
  const rows = await r.json(); if (!rows.length) throw new Error('отель не найден (или нет доступа): ' + slug);
  const h = rows[0], config = h.config || {}, orig = JSON.stringify(config); /* копия до замен — для отката */
  const before = Buffer.byteLength(JSON.stringify(config));
  const list = Array.from(dataIn(config));
  log(`отель ${slug} (${h.id}): config ${kb(before)}, фото base64: ${list.length} (уникальных)`);
  if (!list.length) { log('переносить нечего.'); return; }
  const sharp = NO_RESIZE ? null : await loadSharp();
  if (!sharp && !NO_RESIZE) { log('нет пакета sharp — поставьте его (npm i sharp рядом с запуском) или запустите с --no-resize (фото как есть, без превью 400px).'); process.exit(3); }
  const map = new Map(); let up = 0, same = 0, bytes = 0;
  for (const [i, d] of list.entries()) {
    const { type, buf } = decodeData(d); const { list: vs, c } = await variants(sharp, buf, type);
    const o = {}; for (const v of vs) { const p = pathOf(v); bytes += v.buf.length;
      if (APPLY) { (await upload(H, p, v)) === 'new' ? up++ : same++; }
      const u = publicUrl(p); if (v.role === 'src' || v.role === 'both') { o.src = u; o.w = v.w; o.h = v.h; } if (v.role === 'big' || v.role === 'both') o.big = u; }
    if (c) o.c = c;
    log(`  ${i + 1}/${list.length}: ${kb(buf.length)} ${type} → ${vs.map(v => v.w + '×' + v.h + ' ' + kb(v.buf.length)).join(' + ')}`);
    map.set(d, o);
  }
  const n = replaceIn(config, map); const after = Buffer.byteLength(JSON.stringify(config));
  log(`замен в config: ${n}; config ${kb(before)} → ${kb(after)}; в Storage: ${kb(bytes)}`);
  if (!APPLY) { log('пробный прогон — ничего не записано. Для записи: --apply'); return; }
  const bk = path.resolve(`hotel-${slug}-config-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(bk, orig);
  const w = await fetch(`${URL_}/rest/v1/hotels?id=eq.${h.id}`, { method: 'PATCH', headers: Object.assign({ 'Content-Type': 'application/json', Prefer: 'return=minimal' }, H),
    body: JSON.stringify({ config, updated_at: new Date().toISOString() }) });
  if (!w.ok) throw new Error('запись config: ' + w.status + ' ' + await w.text());
  log(`готово: загружено новых файлов ${up}, уже были ${same}; config записан. Копия прежнего config: ${bk}`);
}
main().catch(e => { console.error('ОШИБКА:', e.message || e); process.exit(1); });
