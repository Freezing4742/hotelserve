#!/usr/bin/env node
// Добавляет тамильский (ta) в демо-отель «Ocean Breeze» (slug demo): переводы услуг, блюд, завтраков/ужинов,
// сторонних услуг и разделов «Порядок услуг» (tools/demo-ta.json) + язык ta в списке языков гостя.
// Запускать ТОЛЬКО по слову владельца, при выкладке ветки lang-tamil.
//
//   DEMO_EMAIL=… DEMO_PASSWORD=… node tools/demo-add-tamil.mjs            — показать, что изменится (ничего не пишет)
//   DEMO_EMAIL=… DEMO_PASSWORD=… node tools/demo-add-tamil.mjs --apply    — записать
//
// Пишет сам владелец демо-отеля через обычный вход (RLS), служебные ключи не нужны.
// Перед записью сохраняет текущий config в demo-config-backup-<время>.json рядом с запуском.
// Сверяет английский текст позиции с тем, что переводили: если позицию в демо успели поменять — её пропускает.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const cfgSrc = fs.readFileSync(path.join(HERE, '..', 'supabase-config.js'), 'utf8');
const URL_ = cfgSrc.match(/SUPABASE_URL\s*=\s*"([^"]+)"/)[1];
const KEY = cfgSrc.match(/SUPABASE_KEY\s*=\s*"([^"]+)"/)[1];
const TA = JSON.parse(fs.readFileSync(path.join(HERE, 'demo-ta.json'), 'utf8'));
const apply = process.argv.includes('--apply');

// Слить переводы в config (меняет объект, возвращает список отчёта)
export function mergeTamil(c) {
  const out = [];
  const lists = {
    services: c.services || [], rest: (c.rest || {}).items || [], breakfast: (c.breakfast || {}).variants || [],
    dinner: (c.dinner || {}).variants || [], external: c.external || [], faq: c.faq || [],
  };
  const baseEn = (c.hotel && c.hotel.lang) === 'en';
  for (const [id, v] of Object.entries(TA)) {
    const [sec, i, f] = id.split('.');
    const it = lists[sec] && lists[sec][+i];
    if (!it) { out.push('нет позиции ' + id); continue; }
    const cur = baseEn ? it[f] : (it.tr && it.tr.en && it.tr.en[f]);
    if (String(cur || '').trim() !== String(v.en).trim()) { out.push('пропущено (текст изменился) ' + id); continue; }
    it.tr = it.tr && typeof it.tr === 'object' ? it.tr : {};
    it.tr.ta = it.tr.ta || {};
    it.tr.ta[f] = v.ta;
  }
  const L = Array.isArray(c.langs) && c.langs.length ? c.langs : null;
  if (L && !L.includes('ta')) { const i = L.indexOf('si'); L.splice(i >= 0 ? i + 1 : L.length, 0, 'ta'); out.push('langs: + ta'); }
  return out;
}

async function main() {
  const email = process.env.DEMO_EMAIL, password = process.env.DEMO_PASSWORD;
  if (!email || !password) { console.error('нужны DEMO_EMAIL и DEMO_PASSWORD'); process.exit(2); }
  const a = await fetch(`${URL_}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) });
  if (!a.ok) { console.error('вход не удался', a.status); process.exit(1); }
  const tok = (await a.json()).access_token;
  const H = { apikey: KEY, Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' };
  const rows = await (await fetch(`${URL_}/rest/v1/hotels?slug=eq.demo&select=id,slug,config`, { headers: H })).json();
  if (!Array.isArray(rows) || rows.length !== 1) { console.error('демо-отель не найден (или не владелец)'); process.exit(1); }
  const { id, config } = rows[0];
  const before = JSON.stringify(config);
  const rep = mergeTamil(config);
  const n = Object.keys(TA).length - rep.filter(x => !x.startsWith('langs')).length;
  console.log(`переводов к записи: ${n} из ${Object.keys(TA).length}`); rep.forEach(x => console.log(' ', x));
  if (JSON.stringify(config) === before) { console.log('изменений нет'); return; }
  if (!apply) { console.log('\nПроверка без записи. Для записи — с флагом --apply'); return; }
  const bk = `demo-config-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
  fs.writeFileSync(bk, before); console.log('копия текущего config:', bk);
  const r = await fetch(`${URL_}/rest/v1/hotels?id=eq.${id}`, { method: 'PATCH', headers: Object.assign({ Prefer: 'return=minimal' }, H), body: JSON.stringify({ config }) });
  console.log(r.ok ? 'записано' : 'ошибка записи ' + r.status + ' ' + (await r.text()));
}
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) main();
