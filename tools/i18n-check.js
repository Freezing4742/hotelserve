#!/usr/bin/env node
// Проверка словарей: у каждого языка тот же набор ключей, что у эталонного, и нет пустых значений.
//   node tools/i18n-check.js                         — приложения, лендинг, оповещения
//   node tools/i18n-check.js <папка инструкции>      — плюс тексты инструкции (content_*.js, index.html)
// Код выхода 1, если что-то не сходится.
'use strict';
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.isAbsolute(f) ? f : path.join(ROOT, f), 'utf8');
const ev = code => (0, eval)('(' + code + ')');
function between(src, a, b) { const i = src.indexOf(a); if (i < 0) throw new Error('не найдено: ' + a); const j = src.indexOf(b, i + a.length); if (j < 0) throw new Error('не найдено окончание: ' + b); return src.slice(i + a.length, j); }
function line(src, a) { const i = src.indexOf(a); if (i < 0) throw new Error('не найдено: ' + a); return src.slice(i + a.length, src.indexOf('\n', i)).replace(/;\s*$/, ''); }

let bad = 0;
const report = [];
// dict: {lang: {key: value}}; ref: эталонный язык; expect: языки, которые обязаны быть
function check(name, dict, ref, expect) {
  const langs = Object.keys(dict);
  const miss = expect.filter(l => !langs.includes(l));
  const R = Object.keys(dict[ref] || {});
  const probs = [];
  if (miss.length) probs.push('нет языков: ' + miss.join(','));
  for (const l of langs) {
    const K = Object.keys(dict[l] || {});
    const lack = R.filter(k => !K.includes(k)), extra = K.filter(k => !R.includes(k));
    const empty = K.filter(k => R.includes(k) && typeof dict[l][k] === 'string' && !dict[l][k].trim() && String(dict[ref][k]).trim());
    if (lack.length) probs.push(`${l}: нет ключей ${lack.slice(0, 8).join(',')}${lack.length > 8 ? ' …+' + (lack.length - 8) : ''}`);
    if (extra.length) probs.push(`${l}: лишние ключи ${extra.slice(0, 8).join(',')}`);
    if (empty.length) probs.push(`${l}: пустые ${empty.slice(0, 8).join(',')}`);
  }
  bad += probs.length;
  report.push(`${probs.length ? '✗' : '✓'} ${name}: ${langs.length} яз. × ${R.length} ключей` + (probs.length ? '\n    ' + probs.join('\n    ') : ''));
}
const GUEST = ['si', 'ta', 'es', 'fr', 'ru', 'en', 'de', 'ar', 'zh', 'ja'];
const PANEL = ['ru', 'en', 'si', 'ta'];

// ---- client.html (гость) ----
{
  const s = read('client.html');
  const T = ev('{' + between(s, 'const T={', '\n};\n') + '}');
  const X = ev('{' + between(s, 'const T_EXTRA={', '\n};\n') + '}');
  for (const l of Object.keys(X)) if (T[l]) Object.assign(T[l], X[l]);
  check('client.html T (+T_EXTRA)', T, 'en', GUEST);
  check('client.html SCANT (вход по QR)', ev('{' + between(s, 'const SCANT={', '\n};\n') + '}'), 'en', GUEST);
  check('client.html ABOUT', ev(line(s, 'const ABOUT=')).tr, 'en', GUEST);
  const ALL = ev(between(s, 'const ALL_LANGS=', ';'));
  const LANG = ev(between(s, 'const LANG=', ';'));
  const lack = ALL.filter(l => !LANG[l] || !T[l]);
  if (lack.length) { bad++; report.push('✗ client.html ALL_LANGS без названия/словаря: ' + lack.join(',')); } else report.push(`✓ client.html ALL_LANGS: ${ALL.join(',')}`);
  const DEMO = ev('{' + between(s, 'const DEMO={', '\n};\n') + '}');
  const DTR = ev(between(s, 'const DEMO_TR=', ';\n'));
  for (const l of Object.keys(DTR)) {
    const p = [];
    for (const sec of Object.keys(DEMO)) DEMO[sec].forEach((it, i) => {
      for (const f of ['name', 'short', 'long', 'q', 'a']) if (it[f] && !(DTR[l][sec] && DTR[l][sec][i] && String(DTR[l][sec][i][f] || '').trim())) p.push(`${sec}.${i}.${f}`);
    });
    bad += p.length;
    report.push(`${p.length ? '✗' : '✓'} client.html DEMO_TR.${l}: ` + (p.length ? 'нет ' + p.join(',') : 'все тексты демо-набора'));
  }
}
// ---- cabinet.html (владелец) ----
{
  const s = read('cabinet.html');
  globalThis.AL = undefined;
  (0, eval)('globalThis.AL =' + between(s, 'const AL =', 'function A(k)').replace(/Object\.assign\(AL/g, 'Object.assign(globalThis.AL'));
  check('cabinet.html AL (панель)', globalThis.AL, 'ru', PANEL);
  const STD = ev('{' + between(s, 'const STD_TR = {', '\n};\n') + '}');
  const std = {}; for (const ru of Object.keys(STD)) for (const l of Object.keys(STD[ru])) (std[l] = std[l] || {})[ru] = STD[ru][l];
  check('cabinet.html STD_TR (роли и типы заявок)', std, 'en', ['en', 'si', 'ta']);
  check('cabinet.html экран входа (TX)', ev('{' + between(s, '  const TX={', '}};\n') + '}}'), 'ru', PANEL);
  check('cabinet.html ABOUT', ev(line(s, 'const ABOUT=')).tr, 'en', GUEST);
  const L9 = ev(between(s, 'const LANGS9 = ', ';'));
  const LR = ev(between(s, 'const LANG_RU = ', ';'));
  const lack = L9.filter(l => !LR[l]);
  if (lack.length) { bad++; report.push('✗ cabinet.html LANGS9 без названия: ' + lack.join(',')); } else report.push(`✓ cabinet.html LANGS9: ${L9.join(',')}`);
}
// ---- index.html (лендинг) ----
check('index.html T (лендинг)', ev('{' + between(read('index.html'), 'const T={', '\n};\n') + '}'), 'ru', PANEL);
// ---- оповещения ----
check('notify NT (пуш/Telegram)', ev('{' + between(read('supabase/functions/notify/index.ts'), '}> = {', '\n};\n') + '}'), 'ru', PANEL);
check('tg-webhook TG_TEXT (бот)', ev('{' + between(read('supabase/functions/tg-webhook/index.ts'), '}> = {', '\n};\n') + '}'), 'ru', PANEL);

// ---- инструкция (вне репозитория) ----
const G = process.argv[2];
if (G) {
  const LG = ['si', 'ru', 'en', 'ta'];
  for (const p of ['intro', 'demo', 'steps']) {
    global.window = { HS_CONTENT: {} };
    (0, eval)(read(path.join(G, 'content_' + p + '.js')).replace(/^window\.HS_CONTENT[^\n]*\n/, 'var HS_CONTENT = window.HS_CONTENT;\n'));
    const obj = window.HS_CONTENT[p]; let n = 0; const probs = [];
    (function walk(x, at) {
      if (!x || typeof x !== 'object') return;
      if (!Array.isArray(x) && typeof x.en === 'string' && 'si' in x) {
        n++; const lack = LG.filter(l => typeof x[l] !== 'string' || (!x[l].trim() && x.en.trim()));
        if (lack.length) probs.push(at + ': нет ' + lack.join(','));
        return;
      }
      for (const k in x) walk(x[k], at + '.' + k);
    })(obj, p);
    bad += probs.length;
    report.push(`${probs.length ? '✗' : '✓'} инструкция content_${p}.js: ${n} текстов × ${LG.join('/')}` + (probs.length ? '\n    ' + probs.slice(0, 10).join('\n    ') : ''));
  }
  const g = read(path.join(G, 'index.html'));
  const UI = ev('{' + between(g, 'var UI = {', '\n};\n') + '}');
  const ui = {}; for (const k of Object.keys(UI)) for (const l of Object.keys(UI[k])) (ui[l] = ui[l] || {})[k] = UI[k][l];
  check('инструкция index.html UI', ui, 'en', LG);
}
console.log(report.join('\n'));
console.log(bad ? `\nПРОБЛЕМ: ${bad}` : '\nВсе словари сходятся.');
process.exit(bad ? 1 : 0);
