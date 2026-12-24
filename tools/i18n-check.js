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

// ---- client.html (гость): en встроен в client.html, остальные языки — i18n/client.<язык>.js ----
{
  const s = read('client.html');
  const T = ev('{' + between(s, 'const T={', '\n};\n') + '}');
  const X = ev('{' + between(s, 'const T_EXTRA={', '\n};\n') + '}');
  const SC = ev('{' + between(s, 'const SCANT={', '\n};\n') + '}');
  const ETA = ev(between(s, 'const ETA_DAY_TR=', ';\n'));
  const AB = ev(line(s, 'const ABOUT=')).tr;
  const DTR = ev(between(s, 'const DEMO_TR=', ';\n'));
  const ALL = ev(between(s, 'const ALL_LANGS=', ';'));
  // файлы языков: ровно ALL_LANGS без en, каждый вызывает HS_I18N('<свой язык>', {T, T_EXTRA, SCANT, ETA_DAY_TR, DEMO_TR?, ABOUT_TR})
  const dir = path.join(ROOT, 'i18n'), files = fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => /^client\.[a-z]{2}\.js$/.test(f)) : [];
  const want = ALL.filter(l => l !== 'en').map(l => 'client.' + l + '.js');
  const fp = want.filter(f => !files.includes(f)).map(f => 'нет ' + f).concat(files.filter(f => !want.includes(f)).map(f => 'лишний ' + f));
  for (const f of files) {
    const l = f.split('.')[1]; let got = null;
    try { new Function('HS_I18N', read(path.join('i18n', f)))((ll, d) => { if (ll !== l) fp.push(f + ': HS_I18N(\'' + ll + '\')'); got = d; }); } catch (e) { fp.push(f + ': ' + e.message); continue; }
    if (!got) { fp.push(f + ': нет вызова HS_I18N'); continue; }
    T[l] = got.T; X[l] = got.T_EXTRA; SC[l] = got.SCANT; ETA[l] = got.ETA_DAY_TR; AB[l] = got.ABOUT_TR; if (got.DEMO_TR) DTR[l] = got.DEMO_TR;
    const extra = Object.keys(got).filter(k => !['T', 'T_EXTRA', 'SCANT', 'ETA_DAY_TR', 'DEMO_TR', 'ABOUT_TR'].includes(k)); if (extra.length) fp.push(f + ': лишние разделы ' + extra.join(','));
  }
  bad += fp.length;
  report.push(`${fp.length ? '✗' : '✓'} i18n/client.*.js: ${files.length} файлов (все языки, кроме встроенного en)` + (fp.length ? '\n    ' + fp.join('\n    ') : ''));
  check('client T_EXTRA', X, 'en', GUEST);
  for (const l of Object.keys(X)) if (T[l]) T[l] = Object.assign({}, T[l], X[l]);
  check('client T (+T_EXTRA)', T, 'en', GUEST);
  check('client SCANT (вход по QR)', SC, 'en', GUEST);
  check('client ABOUT', AB, 'en', GUEST);
  { const e = {}; for (const l of Object.keys(ETA)) e[l] = Object.assign({}, ETA[l]); check('client ETA_DAY_TR', e, 'en', GUEST); }
  const LANG = ev(between(s, 'const LANG=', ';'));
  const lack = ALL.filter(l => !LANG[l] || !T[l]);
  if (lack.length) { bad++; report.push('✗ client.html ALL_LANGS без названия/словаря: ' + lack.join(',')); } else report.push(`✓ client.html ALL_LANGS: ${ALL.join(',')}`);
  const DEMO = ev('{' + between(s, 'const DEMO={', '\n};\n') + '}');
  for (const l of Object.keys(DTR)) {
    const p = [];
    for (const sec of Object.keys(DEMO)) DEMO[sec].forEach((it, i) => {
      for (const f of ['name', 'short', 'long', 'q', 'a']) if (it[f] && !(DTR[l][sec] && DTR[l][sec][i] && String(DTR[l][sec][i][f] || '').trim())) p.push(`${sec}.${i}.${f}`);
    });
    bad += p.length;
    report.push(`${p.length ? '✗' : '✓'} client DEMO_TR.${l}: ` + (p.length ? 'нет ' + p.join(',') : 'все тексты демо-набора'));
  }
  // межъязыковые копии в client.html (распознавание сохранённых названий) = словарям языков
  const TX = ev(between(s, 'const T_X=', ';\n')), DN = ev(between(s, 'const DEMO_NAMES=', ';\n')), xp = [];
  for (const l of ALL) for (const k of ['secExt', 'extHead']) if (!TX[l] || !T[l] || TX[l][k] !== T[l][k]) xp.push(`T_X.${l}.${k} ≠ T.${l}.${k}`);
  for (const l of Object.keys(TX)) if (!ALL.includes(l)) xp.push('T_X: лишний язык ' + l);
  for (const l of ALL.filter(l => l !== 'ru')) for (const sec of Object.keys(DEMO)) DEMO[sec].forEach((it, i) => { const v = DTR[l] && DTR[l][sec] && DTR[l][sec][i] && DTR[l][sec][i].name; if (!DN[l] || !DN[l][sec] || DN[l][sec][i] !== (v || '')) xp.push(`DEMO_NAMES.${l}.${sec}.${i} ≠ DEMO_TR`); });
  bad += xp.length;
  report.push(`${xp.length ? '✗' : '✓'} client T_X / DEMO_NAMES = словари языков` + (xp.length ? '\n    ' + xp.slice(0, 10).join('\n    ') : ''));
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
// ---- staff.html (персонал) ----
{
  const s = read('staff.html');
  check('staff.html TX (экран персонала)', ev('{' + between(s, 'const TX={', '\n};\n') + '}'), 'ru', PANEL);
  const arr3 = (name, obj, keys) => { // {ключ данных (ru): [en, si, ta]}
    const d = { en: {}, si: {}, ta: {} };
    for (const k of Object.keys(obj)) ['en', 'si', 'ta'].forEach((l, i) => { d[l][k] = Array.isArray(obj[k]) ? (obj[k][i] || '') : ''; });
    check(name, d, 'en', ['en', 'si', 'ta']);
    const lack = (keys || []).filter(k => !obj[k]);
    if (lack.length) { bad++; report.push(`✗ ${name}: нет перевода для ${lack.join(',')}`); }
  };
  arr3('staff.html TIMES_TR (время отклика)', ev(between(s, 'const TIMES_TR=', ';')), ev(between(s, 'const TIMES=', ';')));
  arr3('staff.html ROLE_TR (роли)', ev(between(s, 'const ROLE_TR=', ';')));
}
// ---- index.html (лендинг) ----
check('index.html T (лендинг)', ev('{' + between(read('index.html'), 'const T={', '\n};\n') + '}'), 'ru', PANEL);
// ---- оповещения ----
check('notify NT (пуш/Telegram)', ev('{' + between(read('supabase/functions/notify/index.ts'), 'const NT: Record<string, NTx> = {', '\n};\n') + '}'), 'ru', PANEL);
check('tg-webhook TG_TEXT (бот)', ev('{' + between(read('supabase/functions/tg-webhook/index.ts'), '}> = {', '\n};\n') + '}'), 'ru', PANEL);

// ---- названия стартового/демо-набора: notify SEED_N — копия названий HS_SEED (db.js), держать в согласии ----
{
  const nt = read('supabase/functions/notify/index.ts');
  const N = ev('{' + between(nt, 'const SEED_N: Record<string, Record<string, string>> = {', '\n};\n') + '}');
  const g = { window: {} }; new Function('window', 'globalThis', 'console', read('db.js') + '\n;')(g.window, g.window, { log() {}, warn() {}, error() {} });
  const S = g.window.HS_SEED || {};
  // названия = ключи HS_SEED, стоящие значением name: в стартовом наборе кабинета или в демо-наборе гостя
  const src = read('cabinet.html') + read('client.html');
  const names = Object.keys(S).filter(k => new RegExp('name:\\s*[\'"]' + k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[\'"]').test(src));
  const p = [];
  names.filter(k => !N[k]).forEach(k => p.push('нет в notify SEED_N: ' + k));
  Object.keys(N).forEach(k => { if (!S[k]) p.push('в SEED_N, но нет в HS_SEED: ' + k); else if (JSON.stringify(N[k]) !== JSON.stringify(S[k])) p.push('переводы расходятся с HS_SEED: ' + k); });
  bad += p.length;
  report.push(`${p.length ? '✗' : '✓'} notify SEED_N = названия HS_SEED (db.js): ${Object.keys(N).length} из ${names.length}` + (p.length ? '\n    ' + p.slice(0, 10).join('\n    ') : ''));
}
// ---- кириллица в коде вне словарей ----
// Строковые литералы JS с кириллицей допустимы только: в ru-словарях (ru:{…}, ru:'…', AL.ru), в комментариях,
// как ключи данных (сохранённые значения по-русски: категории, роли, TIMES, стартовые тексты — они же ключи словарей
// перевода) и из списка KNOWN ниже (с причиной). Всё прочее — возможный непереведённый текст на экране.
const KNOWN = {
  'Русский': 'название языка на нём самом',
  'Мой отель': 'стартовое имя отеля в старых данных — распознаётся, не показывается',
  'Администратор': 'имя встроенного админа в данных — показывается через перевод',
  'Админ': 'роль-ключ в данных',
  'Услуги по отелю': 'старое название раздела в данных (SECT_OLD)',
  'Нимал (горничная)': 'пример персонала старых отелей — ключ SAMPLE_N', 'Приянка (ресепшн)': 'то же', 'Кумара (room service)': 'то же', 'Дилан (бар/ресторан)': 'то же', 'Саман (техник)': 'то же', 'Асанка (охрана)': 'то же',
  'Завтрак': 'префикс названия заказа в данных', 'Ужин': 'то же', 'Завтрак ·': 'client: префикс названия заказа пишется в данные по-русски, переводится при показе (staff oname, notify orderName)', 'Ужин ·': 'то же',
  'по запросу': 'цена «по запросу» в данных', 'день': 'суффикс цены «/ день» в данных',
  'Сторонние': 'суффикс раздела в старых заявках (EXT_SFX)', 'долги': 'ключ вкладки', 'журнал': 'ключ вкладки',
  'Шри-Ланки': 'распознавание русской части отказа гео-фильтра (server/geo_gate.py)',
  'заказ': 'склонение — ветка LANG===\'ru\'', 'заказа': 'то же', 'заказов': 'то же',
  'Сторонние услуги': 'название заявки «Другое» без текста гостя (client T_X.ru.extHead) — ключ данных, переводится при показе (EXT_HEADS)',
  'Ещё': 'client: «Ещё N языков» — ветка curLang()===\'ru\'', 'язык': 'то же', 'языка': 'то же', 'языков': 'то же',
};
const KNOWN_RE = [
  [/^(skip|no_chat) \(/, 'notify: служебный статус канала в ответе функции (журнал), не текст для людей'],
];
function jsLiterals(src) { // [{v, a, b}] строковые литералы (у шаблонов — текстовые части; ${…} разбираются как код); комментарии и регулярные выражения пропускаются
  const out = []; const n = src.length;
  function code(i, stopAtBrace) { // до конца или до непарной «}» (конец ${…}); возвращает позицию
    let prev = '', dep = 0;
    while (i < n) {
      const c = src[i], d = src[i + 1];
      if (c === '/' && d === '/') { i = src.indexOf('\n', i); if (i < 0) return n; continue; }
      if (c === '/' && d === '*') { i = src.indexOf('*/', i + 2); if (i < 0) return n; i += 2; continue; }
      if (stopAtBrace) { if (c === '{') dep++; else if (c === '}') { if (dep === 0) return i; dep--; } }
      if (c === '"' || c === "'") {
        const a = i; i++; let v = '';
        while (i < n && src[i] !== c && src[i] !== '\n') { if (src[i] === '\\') { v += src[i + 1]; i += 2; continue; } v += src[i]; i++; }
        out.push({ v, a, b: i }); i++; prev = 'x'; continue;
      }
      if (c === '`') { i = tpl(i + 1); prev = 'x'; continue; }
      if (c === '/' && (prev === '' || /[(,=:[!&|?{};+\-*%<>~^]/.test(prev) || /\b(return|typeof|case)$/.test(src.slice(Math.max(0, i - 7), i)))) {
        i++; let cls = false; while (i < n) { const x = src[i]; if (x === '\\') { i += 2; continue; } if (x === '[') cls = true; else if (x === ']') cls = false; else if (x === '/' && !cls) break; else if (x === '\n') break; i++; }
        i++; while (/[a-z]/.test(src[i] || '')) i++; prev = 'x'; continue;
      }
      if (!/\s/.test(c)) prev = /[\w$]/.test(c) ? (/[\w$]/.test(src[i + 1] || '') ? prev : (src.slice(Math.max(0, i - 6), i + 1).match(/(return|typeof|case)$/) ? '(' : 'x')) : c;
      i++;
    }
    return n;
  }
  function tpl(i) { // текст шаблона до «`»; на ${ — код
    let a = i - 1, v = '';
    while (i < n && src[i] !== '`') {
      if (src[i] === '\\') { v += src[i + 1]; i += 2; continue; }
      if (src[i] === '$' && src[i + 1] === '{') { out.push({ v, a, b: i }); i = code(i + 2, true) + 1; a = i - 1; v = ''; continue; }
      v += src[i]; i++;
    }
    out.push({ v, a, b: i }); return i + 1;
  }
  code(0, false);
  return out;
}
// русские исходные данные, которые на экран идут только через перевод (с причиной)
const RU_SOURCE = {
  'client.html': [['const DEMO={', 'демо-набор гостя: на экран идёт через DEMO_TR (кроме ru)']],
  'cabinet.html': [['  about: {', 'DEFAULT.about — хранится в данных старых отелей; показывается ABOUT.tr на выбранном языке']],
};
function blockRange(src, lits, start) { const i0 = src.indexOf(start); if (i0 < 0) throw new Error('не найдено: ' + start);
  const inLit = new Int8Array(src.length); lits.forEach(l => { for (let k = l.a; k <= l.b; k++) inLit[k] = 1; });
  let i = i0 + start.length - 1, dep = 0; for (; i < src.length; i++) { if (inLit[i]) continue; if (src[i] === '{') dep++; else if (src[i] === '}' && --dep === 0) break; } return [i0, i]; }
function ruRanges(src, lits) { // диапазоны ru-словарей: ru:{…}/ru:[…]/ru:'…' и Object.assign(AL.ru,{…})
  const inLit = new Int8Array(src.length); lits.forEach(l => { for (let k = l.a; k <= l.b; k++) inLit[k] = 1; });
  const R = []; const re = /(?:(?:^|[^\w$.'"])['"]?ru['"]?\s*:\s*|Object\.assign\(AL\.ru\s*,\s*)/g; let m;
  while ((m = re.exec(src))) {
    if (inLit[m.index + m[0].length - 1] && !/['"`]/.test(src[m.index + m[0].length])) continue;
    let i = m.index + m[0].length; const o = src[i];
    if (o === '{' || o === '[') { const cl = o === '{' ? '}' : ']'; let dep = 0; for (; i < src.length; i++) { if (inLit[i]) continue; if (src[i] === o) dep++; else if (src[i] === cl && --dep === 0) break; } R.push([m.index, i]); }
    else if (/['"`]/.test(o)) { const l = lits.find(x => x.a === i); if (l) R.push([l.a, l.b]); }
  }
  return R;
}
{
  const CYR = /[А-Яа-яЁё]/;
  const files = ['client.html', 'staff.html', 'cabinet.html', 'index.html', 'db.js', 'supabase/functions/notify/index.ts', 'supabase/functions/tg-webhook/index.ts'];
  // словари гостя вне client.html: все, кроме ru (ru-словарь целиком), проверяются так же
  if (fs.existsSync(path.join(ROOT, 'i18n'))) for (const f of fs.readdirSync(path.join(ROOT, 'i18n')).sort()) if (/^client\.[a-z]{2}\.js$/.test(f) && f !== 'client.ru.js') files.push('i18n/' + f);
  const keys = new Set(Object.keys(KNOWN)); const per = {};
  for (const f of files) { // ключи данных: литералы кириллицей, стоящие ключом объекта ('…': …)
    const raw = read(f); const js = /\.html$/.test(f) ? [...raw.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map(x => x[1]).join('\n;\n') : raw;
    const lits = jsLiterals(js); per[f] = { js, lits };
    lits.forEach(l => { if (CYR.test(l.v) && /^\s*:/.test(js.slice(l.b + 1, l.b + 4))) keys.add(l.v.trim()); });
  }
  for (const f of files) {
    const { js, lits } = per[f]; const R = ruRanges(js, lits).concat((RU_SOURCE[f] || []).map(([st]) => blockRange(js, lits, st))); const hits = [];
    const inConsole = l => /console\.\w+\([^;\n]*$/.test(js.slice(Math.max(0, l.a - 120), l.a)); // отладочный вывод в консоль
    for (const l of lits) {
      if (!CYR.test(l.v)) continue;
      if (R.some(([a, b]) => l.a >= a && l.b <= b)) continue;
      if (/^\s*:/.test(js.slice(l.b + 1, l.b + 4))) continue; // ключ объекта
      if (inConsole(l)) continue;
      if (KNOWN_RE.some(([re]) => re.test(l.v))) continue;
      const v = l.v.trim(); if (keys.has(v)) continue;
      const ln = js.slice(0, l.a).split('\n').length;
      hits.push(`стр. ${ln} скрипта: ${JSON.stringify(v.length > 60 ? v.slice(0, 60) + '…' : v)}`);
    }
    bad += hits.length;
    report.push(`${hits.length ? '✗' : '✓'} ${f}: кириллица в JS вне ru-словарей/ключей данных` + (hits.length ? ' — ' + hits.length + '\n    ' + hits.slice(0, 40).join('\n    ') : ''));
  }
}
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
// client.html держит SUPABASE_URL/KEY инлайном (скорость <head>) — должны совпадать с supabase-config.js
{
  const cf = read('supabase-config.js'), cl = read('client.html'), pick = (t, k) => (t.match(new RegExp(k + '\\s*=\\s*"([^"]+)"')) || [])[1];
  const diff = ['SUPABASE_URL', 'SUPABASE_KEY'].filter(k => !pick(cf, k) || pick(cf, k) !== pick(cl, k));
  bad += diff.length;
  report.push(`${diff.length ? '✗' : '✓'} client.html: SUPABASE_URL/KEY инлайном = supabase-config.js` + (diff.length ? ' — расходятся: ' + diff.join(', ') : ''));
}
console.log(report.join('\n'));
console.log(bad ? `\nПРОБЛЕМ: ${bad}` : '\nВсе словари сходятся.');
process.exit(bad ? 1 : 0);
