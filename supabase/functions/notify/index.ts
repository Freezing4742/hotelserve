// HotelServe — Edge Function `notify`: на НОВЫЙ заказ шлёт (а) FCM-пуш персоналу/владельцу,
// (б) сообщение в Telegram-группу отеля, (в) ВНЕШНЕМУ исполнителю — на его мессенджер:
//     WhatsApp (главный путь, на номер) + Telegram (запасной, по коду через общий бот).
// Запускается вебхуком Supabase (INSERT в public.orders).
// Секреты — ТОЛЬКО из переменных окружения функции, НИКОГДА в коде/репозитории:
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, FIREBASE_SERVICE_ACCOUNT (весь JSON строкой),
//   TELEGRAM_BOT_TOKEN, WHATSAPP_TOKEN, WHATSAPP_PHONE_ID (WhatsApp Business API, Meta Cloud API)
// Деплой и настройка вебхука — см. PUSH_BOT.md. Ошибка одного канала не роняет другой.

interface OrderRec { id: string; hotel_id: string; payload?: Record<string, unknown>; status?: string }

const b64url = (buf: ArrayBuffer): string =>
  btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

function pemToDer(pem: string): ArrayBuffer {
  const body = pem.replace(/-----BEGIN [^-]+-----/, "").replace(/-----END [^-]+-----/, "").replace(/\s+/g, "");
  const bin = atob(body);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

// OAuth-токен Google для FCM HTTP v1 из service account (подпись JWT RS256 через Web Crypto).
async function googleAccessToken(sa: { client_email: string; private_key: string }): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const enc = (o: unknown) => b64url(new TextEncoder().encode(JSON.stringify(o)).buffer);
  const unsigned = `${enc({ alg: "RS256", typ: "JWT" })}.${enc({
    iss: sa.client_email,
    scope: "https://www.googleapis.com/auth/firebase.messaging",
    aud: "https://oauth2.googleapis.com/token",
    iat: now, exp: now + 3600,
  })}`;
  const key = await crypto.subtle.importKey(
    "pkcs8", pemToDer(sa.private_key), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"],
  );
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned));
  const jwt = `${unsigned}.${b64url(sig)}`;
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${jwt}`,
  });
  const j = await r.json();
  if (!j.access_token) throw new Error("google token: " + JSON.stringify(j));
  return j.access_token as string;
}

/* правило маршрутизации выбирается по СМЫСЛУ (тип заявки ↔ категория заказа), а не по месту в списке:
   стандартные типы кабинета (ключ и переводы, которые могли сохраниться) и слова в своём названии владельца.
   Перестановка/удаление правил не меняет получателя других категорий; нет правила для категории — Ресепшн. Зеркало: staff.html ruleFor */
const RULE_TYPE: Record<string, string> ={'Уборка / бельё / полотенца':'отель','Cleaning / linen / towels':'отель','පිරිසිදු කිරීම / ඇඳ ඇතිරිලි / තුවා':'отель','சுத்தம் / விரிப்பு / துவாய்':'отель',
  'Еда и напитки в номер':'завтрак','Food & drinks to the room':'завтрак','කාමරයට කෑම බීම':'завтрак','அறைக்கு உணவும் பானங்களும்':'завтрак',
  'Ресторан — заказы':'ресторан','Restaurant orders':'ресторан','අවන්හල් ඇණවුම්':'ресторан','உணவக ஆர்டர்கள்':'ресторан',
  'Трансфер / сторонние':'сторонние','Transfer / third-party':'сторонние','ප්‍රවාහන / තෙවන පාර්ශ්ව':'сторонние','போக்குவரத்து / வெளிச் சேவைகள்':'сторонние'};
const RULE_WORD: Record<string, string> ={'уборк':'отель','полотен':'отель','clean':'отель','towel':'отель','linen':'отель','housekeep':'отель','පිරිසිදු':'отель','சுத்தம்':'отель',
  'завтрак':'завтрак','ужин':'завтрак','breakfast':'завтрак','dinner':'завтрак','උදේ ආහාර':'завтрак','උදෑසන ආහාර':'завтрак','රාත්‍රී ආහාර':'завтрак','காலை உணவு':'завтрак','இரவு உணவு':'завтрак',
  'ресторан':'ресторан','restaurant':'ресторан','අවන්හල':'ресторан','உணவக':'ресторан',
  'сторон':'сторонние','трансфер':'сторонние','third-party':'сторонние','external':'сторонние','transfer':'сторонние','බාහිර':'сторонние','ප්‍රවාහන':'сторонние','வெளிச்':'сторонние','போக்குவரத்து':'сторонние'};
type Rule = { type?: string; role?: string; roles?: string[]; channel?: string; channels?: string[] };
function ruleFor(cat: string, rules: Rule[] | undefined): Rule | null {
  const r = (rules || []).filter((x) => x && typeof x === "object"), t = (x: Rule) => String(x.type || "").trim();
  const lt: Record<string, string> = {}; Object.keys(RULE_TYPE).forEach((k) => { lt[k.toLowerCase()] = RULE_TYPE[k]; });
  return r.find((x) => lt[t(x).toLowerCase()] === cat) ||
    r.find((x) => { const v = t(x).toLowerCase(); return Object.keys(RULE_WORD).some((w) => RULE_WORD[w] === cat && v.indexOf(w) >= 0); }) || null;
}
function routedRule(p: Record<string, unknown>, routing: { rules?: Rule[] } | undefined): Rule | null {
  return ruleFor((p.cat as string) || "отель", routing && routing.rules);
}
// Несколько ролей и несколько каналов на правило (старые правила: role/channel).
function routedRoles(p: Record<string, unknown>, routing: { rules?: Rule[] } | undefined): string[] {
  if (p.role) return [String(p.role)];
  const x = routedRule(p, routing);
  const a = x ? ((x.roles && x.roles.length) ? x.roles : (x.role ? [x.role] : [])) : [];
  return a.length ? a : ["Ресепшн"];
}
// Правило, где указана роль (заказ с payload.role отправляется этой роли — каналы берём из её правила)
function ruleForRole(role: string, rules: Rule[] | undefined): Rule | null {
  return (rules || []).find((x) => x && typeof x === "object" && ((x.roles && x.roles.includes(role)) || x.role === role)) || null;
}
function routedChannels(p: Record<string, unknown>, routing: { rules?: Rule[] } | undefined): string[] | null {
  const x = (p.role && ruleForRole(String(p.role), routing && routing.rules)) || routedRule(p, routing); // нет правила роли — правило категории
  if (!x) return null;
  if (x.channels && x.channels.length) return x.channels;
  return null; // старое правило — прежнее поведение (все каналы)
}
// Ресепшн при routing.receptionAll (по умолчанию включено) видит на доске все заказы — и оповещения получает по всем (зеркало staff.html canSee)
function receptionSeesAll(role: string, routing: { receptionAll?: boolean } | undefined): boolean {
  return role === "Ресепшн" && (!routing || routing.receptionAll !== false);
}
// Каналы Ресепшн, добавленного через receptionAll: из правила, где указана роль «Ресепшн»; такого нет — из правила категории
function receptionChannels(p: Record<string, unknown>, routing: { rules?: Rule[] } | undefined): string[] | null {
  const x = ruleForRole("Ресепшн", routing && routing.rules) || routedRule(p, routing);
  return (x && x.channels && x.channels.length) ? x.channels : null; // старое правило — все каналы
}
// Владелец (кабинет) и админ получают push по любому заказу
function isBoss(role: string): boolean { return role === "owner" || role === "Админ" || /^admin/i.test(String(role || "")); }
// Куда маршрутизируется заказ (зеркало staff.html routedRole): первая роль правила по смыслу.
function routedRole(p: Record<string, unknown>, routing: { rules?: Rule[] } | undefined): string {
  return routedRoles(p, routing)[0];
}

// Тексты оповещений на языке панели отеля (config.adminLang: ru/en/si/ta). Нет языка или он другой — English.
// cat — подписи категорий (в заказе хранится русский ключ), bf/dn — «Завтрак/Ужин» из названия заказа.
type NTx = { title: string; newOrder: string; room: string; extTitle: string; guestContact: string; note: string; bf: string; dn: string; cat: Record<string, string> };
const NT: Record<string, NTx> = {
  ru: { title: "Новый заказ · {hotel}", newOrder: "Новый заказ", room: "Комната {room}", extTitle: "🔔 Новый заказ (внешний) · {hotel}", note: "Комментарий гостя: {note}", guestContact: "Контакт гостя: {phone}", bf: "Завтрак", dn: "Ужин", cat: { "отель": "Услуги отеля", "ресторан": "Ресторан", "завтрак": "Завтрак и ужин", "сторонние": "Сторонние" } },
  en: { title: "New order · {hotel}", newOrder: "New order", room: "Room {room}", extTitle: "🔔 New order (external) · {hotel}", note: "Guest comment: {note}", guestContact: "Guest contact: {phone}", bf: "Breakfast", dn: "Dinner", cat: { "отель": "Hotel services", "ресторан": "Restaurant", "завтрак": "Breakfast & dinner", "сторонние": "External services" } },
  si: { title: "නව ඇණවුම · {hotel}", newOrder: "නව ඇණවුම", room: "කාමරය {room}", extTitle: "🔔 නව ඇණවුම (බාහිර) · {hotel}", note: "ආගන්තුකයාගේ සටහන: {note}", guestContact: "ආගන්තුක සම්බන්ධතාව: {phone}", bf: "උදෑසන ආහාරය", dn: "රාත්‍රී ආහාරය", cat: { "отель": "හෝටල් සේවා", "ресторан": "අවන්හල", "завтрак": "උදෑසන ආහාරය සහ රාත්‍රී ආහාරය", "сторонние": "බාහිර සේවා" } },
  ta: { title: "புதிய ஆர்டர் · {hotel}", newOrder: "புதிய ஆர்டர்", room: "அறை {room}", extTitle: "🔔 புதிய ஆர்டர் (வெளிச் சேவை) · {hotel}", note: "விருந்தினர் குறிப்பு: {note}", guestContact: "விருந்தினர் தொடர்பு: {phone}", bf: "காலை உணவு", dn: "இரவு உணவு", cat: { "отель": "ஹோட்டல் சேவைகள்", "ресторан": "உணவகம்", "завтрак": "காலை & இரவு உணவு", "сторонние": "வெளிச் சேவைகள்" } },
};
// Стартовые позиции и демо-набор гостя (заведены/хранятся по-русски или на языке гостя) — названия на 10 языках
// для поиска по любому языку; копия названий из HS_SEED в db.js — держать в согласии
const SEED_N: Record<string, Record<string, string>> = {
  "Ужин на террасе": { ru: "Ужин на террасе", en: "Dinner on the terrace", si: "ටෙරස් මත රාත්‍රී ආහාරය", ta: "மொட்டைமாடியில் இரவு உணவு", es: "Cena en la terraza", fr: "Dîner en terrasse", de: "Abendessen auf der Terrasse", ar: "عشاء على التراس", zh: "露台晚餐", ja: "テラスでのディナー" },
  "Смена постельного белья": { ru: "Смена постельного белья", en: "Bed linen change", si: "ඇඳ ඇතිරිලි මාරු කිරීම", ta: "படுக்கை விரிப்பு மாற்றம்", es: "Cambio de ropa de cama", fr: "Changement des draps", de: "Bettwäschewechsel", ar: "تغيير أغطية السرير", zh: "更换床单", ja: "シーツ交換" },
  "Уборка номера": { ru: "Уборка номера", en: "Room cleaning", si: "කාමරය පිරිසිදු කිරීම", ta: "அறையைச் சுத்தம் செய்தல்", es: "Limpieza de la habitación", fr: "Ménage de la chambre", de: "Zimmerreinigung", ar: "تنظيف الغرفة", zh: "客房清洁", ja: "客室清掃" },
  "Континентальный": { ru: "Континентальный", en: "Continental", si: "කොන්ටිනෙන්ටල්", ta: "கொண்டினென்டல்", es: "Continental", fr: "Continental", de: "Kontinental", ar: "كونتيننتال", zh: "欧陆式", ja: "コンチネンタル" },
  "Азиатский": { ru: "Азиатский", en: "Asian", si: "ආසියානු", ta: "ஆசிய", es: "Asiático", fr: "Asiatique", de: "Asiatisch", ar: "آسيوي", zh: "亚洲式", ja: "アジアン" },
  "Основное меню": { ru: "Основное меню", en: "Main menu", si: "ප්‍රධාන මෙනුව", ta: "பிரதான உணவுப் பட்டியல்", es: "Menú principal", fr: "Menu principal", de: "Hauptmenü", ar: "القائمة الرئيسية", zh: "主菜单", ja: "メインメニュー" },
  "Паста Карбонара": { ru: "Паста Карбонара", en: "Pasta Carbonara", si: "පැස්ටා කාබනාරා", ta: "பாஸ்தா கார்பனாரா", es: "Pasta carbonara", fr: "Pâtes carbonara", de: "Pasta Carbonara", ar: "باستا كاربونارا", zh: "卡邦尼意面", ja: "カルボナーラ" },
  "Прачечная": { ru: "Прачечная", en: "Laundry", si: "රෙදි සේදීම", ta: "சலவை", es: "Lavandería", fr: "Blanchisserie", de: "Wäscherei", ar: "غسيل الملابس", zh: "洗衣服务", ja: "ランドリー" },
  "Глажка одежды": { ru: "Глажка одежды", en: "Ironing", si: "ඇඳුම් මැදීම", ta: "ஆடைகளுக்கு இஸ்திரி", es: "Planchado", fr: "Repassage", de: "Bügelservice", ar: "كي الملابس", zh: "熨烫衣物", ja: "アイロンがけ" },
  "СПА-массаж": { ru: "СПА-массаж", en: "Spa massage", si: "ස්පා සම්බාහනය", ta: "ஸ்பா மசாஜ்", es: "Masaje en el spa", fr: "Massage au spa", de: "Spa-Massage", ar: "تدليك في السبا", zh: "水疗按摩", ja: "スパマッサージ" },
  "Трансфер": { ru: "Трансфер", en: "Transfer", si: "ප්‍රවාහන සේවය", ta: "போக்குவரத்து", es: "Traslado", fr: "Transfert", de: "Transfer", ar: "خدمة النقل", zh: "接送服务", ja: "送迎" },
  "Рыба на гриле": { ru: "Рыба на гриле", en: "Grilled fish", si: "ග්‍රිල් කළ මාළු", ta: "கிரில் மீன்", es: "Pescado a la parrilla", fr: "Poisson grillé", de: "Gegrillter Fisch", ar: "سمك مشوي", zh: "烤鱼", ja: "魚のグリル" },
  "Куриное карри": { ru: "Куриное карри", en: "Chicken curry", si: "කුකුළු මස් කරි", ta: "கோழிக் கறி", es: "Curry de pollo", fr: "Curry de poulet", de: "Hähnchen-Curry", ar: "كاري الدجاج", zh: "咖喱鸡", ja: "チキンカレー" },
  "Овощное карри": { ru: "Овощное карри", en: "Vegetable curry", si: "එළවළු කරි", ta: "மரக்கறிக் கறி", es: "Curry de verduras", fr: "Curry de légumes", de: "Gemüsecurry", ar: "كاري الخضار", zh: "蔬菜咖喱", ja: "野菜カレー" },
  "Греческий салат": { ru: "Греческий салат", en: "Greek salad", si: "ග්‍රීක සලාදය", ta: "கிரேக்க சாலட்", es: "Ensalada griega", fr: "Salade grecque", de: "Griechischer Salat", ar: "سلطة يونانية", zh: "希腊沙拉", ja: "ギリシャサラダ" },
  "Пицца Маргарита": { ru: "Пицца Маргарита", en: "Pizza Margherita", si: "පීසා මාගරීටා", ta: "பீட்சா மார்கரிட்டா", es: "Pizza Margarita", fr: "Pizza Margherita", de: "Pizza Margherita", ar: "بيتزا مارغريتا", zh: "玛格丽特披萨", ja: "マルゲリータピザ" },
  "Свежий сок": { ru: "Свежий сок", en: "Fresh juice", si: "නැවුම් පළතුරු යුෂ", ta: "புதிய பழச்சாறு", es: "Zumo natural", fr: "Jus frais", de: "Frischer Saft", ar: "عصير طازج", zh: "鲜榨果汁", ja: "フレッシュジュース" },
  "Чизкейк": { ru: "Чизкейк", en: "Cheesecake", si: "චීස්කේක්", ta: "சீஸ்கேக்", es: "Tarta de queso", fr: "Cheesecake", de: "Käsekuchen", ar: "تشيز كيك", zh: "芝士蛋糕", ja: "チーズケーキ" },
  "Английский": { ru: "Английский", en: "English", si: "ඉංග්‍රීසි", ta: "ஆங்கிலேய", es: "Inglés", fr: "Anglais", de: "Englisch", ar: "إنجليزي", zh: "英式", ja: "イングリッシュ" },
  "Трансфер в аэропорт": { ru: "Трансфер в аэропорт", en: "Airport transfer", si: "ගුවන්තොටුපළ ප්‍රවාහනය", ta: "விமான நிலையப் போக்குவரத்து", es: "Traslado al aeropuerto", fr: "Transfert aéroport", de: "Flughafentransfer", ar: "النقل إلى المطار", zh: "机场接送", ja: "空港送迎" },
  "Экскурсия по острову": { ru: "Экскурсия по острову", en: "Island tour", si: "දිවයින් සංචාරය", ta: "தீவுச் சுற்றுலா", es: "Excursión por la isla", fr: "Excursion sur l’île", de: "Inselrundfahrt", ar: "جولة في الجزيرة", zh: "环岛游览", ja: "島内観光" },
  "Аренда авто с водителем": { ru: "Аренда авто с водителем", en: "Car with driver", si: "රියදුරු සහිත වාහනයක් කුලියට", ta: "சாரதியுடன் கார் வாடகை", es: "Coche con conductor", fr: "Voiture avec chauffeur", de: "Auto mit Fahrer", ar: "سيارة مع سائق", zh: "包车（含司机）", ja: "運転手付きレンタカー" },
  "Тук-тук по городу": { ru: "Тук-тук по городу", en: "City tuk-tuk", si: "නගරයේ ත්‍රීරෝද රථය", ta: "நகரில் முச்சக்கர வண்டி", es: "Tuk-tuk por la ciudad", fr: "Tuk-tuk en ville", de: "Tuk-Tuk in der Stadt", ar: "توك توك في المدينة", zh: "市区嘟嘟车", ja: "市内トゥクトゥク" },
  "Частный гид": { ru: "Частный гид", en: "Private guide", si: "පුද්ගලික මඟපෙන්වන්නා", ta: "தனிப்பட்ட வழிகாட்டி", es: "Guía privado", fr: "Guide privé", de: "Privater Guide", ar: "مرشد خاص", zh: "私人导游", ja: "プライベートガイド" },
  "Вызов врача": { ru: "Вызов врача", en: "Doctor on call", si: "වෛද්‍යවරයෙකු කැඳවීම", ta: "வைத்தியரை அழைத்தல்", es: "Médico a domicilio", fr: "Médecin à domicile", de: "Arztbesuch", ar: "استدعاء طبيب", zh: "叫医生", ja: "医師の呼び出し" },
  "Не работает кондиционер": { ru: "Не работает кондиционер", en: "Air conditioning not working", si: "වායුසමීකරණය ක්‍රියා නොකරයි", ta: "குளிரூட்டி வேலை செய்யவில்லை", es: "El aire acondicionado no funciona", fr: "La climatisation ne fonctionne pas", de: "Klimaanlage funktioniert nicht", ar: "المكيّف لا يعمل", zh: "空调不工作", ja: "エアコンが動かない" },
  "Сантехника: протечка, засор, унитаз": { ru: "Сантехника: протечка, засор, унитаз", en: "Plumbing: leak, blockage, toilet", si: "ජලනල: කාන්දුව, අවහිරය, වැසිකිළිය", ta: "குழாய் வேலை: கசிவு, அடைப்பு, கழிப்பறை", es: "Fontanería: fuga, atasco, inodoro", fr: "Plomberie : fuite, bouchon, WC", de: "Sanitär: Leck, Verstopfung, WC", ar: "السباكة: تسرّب، انسداد، المرحاض", zh: "水管：漏水、堵塞、马桶", ja: "水回り：水漏れ・詰まり・トイレ" },
  "Нет горячей воды / нет воды": { ru: "Нет горячей воды / нет воды", en: "No hot water / no water", si: "උණු වතුර නැත / වතුර නැත", ta: "சுடுநீர் இல்லை / தண்ணீர் இல்லை", es: "No hay agua caliente / no hay agua", fr: "Pas d’eau chaude / pas d’eau", de: "Kein Warmwasser / kein Wasser", ar: "لا يوجد ماء ساخن / لا يوجد ماء", zh: "没有热水 / 停水", ja: "お湯が出ない / 水が出ない" },
  "Электричество: свет, розетки": { ru: "Электричество: свет, розетки", en: "Electricity: lights, sockets", si: "විදුලිය: ආලෝකය, සොකට්", ta: "மின்சாரம்: விளக்குகள், மின் செருகிகள்", es: "Electricidad: luces, enchufes", fr: "Électricité : éclairage, prises", de: "Strom: Licht, Steckdosen", ar: "الكهرباء: الإضاءة، المقابس", zh: "电力：灯、插座", ja: "電気：照明・コンセント" },
  "Не работает телевизор / Wi-Fi": { ru: "Не работает телевизор / Wi-Fi", en: "TV / Wi-Fi not working", si: "රූපවාහිනිය / Wi-Fi ක්‍රියා නොකරයි", ta: "தொலைக்காட்சி / Wi-Fi வேலை செய்யவில்லை", es: "No funciona la TV / el wifi", fr: "La télé / le Wi-Fi ne fonctionne pas", de: "Fernseher / WLAN funktioniert nicht", ar: "التلفاز / الواي فاي لا يعمل", zh: "电视 / Wi-Fi 无法使用", ja: "テレビ / Wi-Fiが使えない" },
  "Дверь, замок или сейф": { ru: "Дверь, замок или сейф", en: "Door, lock or safe", si: "දොර, අගුල හෝ සේප්පුව", ta: "கதவு, பூட்டு அல்லது பாதுகாப்புப் பெட்டகம்", es: "Puerta, cerradura o caja fuerte", fr: "Porte, serrure ou coffre-fort", de: "Tür, Schloss oder Safe", ar: "الباب أو القفل أو الخزنة", zh: "门、门锁或保险箱", ja: "ドア・鍵・金庫" },
  "Другая неисправность": { ru: "Другая неисправность", en: "Other problem", si: "වෙනත් දෝෂයක්", ta: "வேறு பழுது", es: "Otra avería", fr: "Autre panne", de: "Andere Störung", ar: "عطل آخر", zh: "其他故障", ja: "その他の故障" },
};
const SEED_IDX: Record<string, string> = {};
for (const k of Object.keys(SEED_N)) for (const v of Object.values(SEED_N[k])) { const q = v.trim().toLowerCase(); if (q && !SEED_IDX[q]) SEED_IDX[q] = k; }
// старые заявки «Другое» несли « (раздел)» на языке гостя — убираем (раздел есть в категории)
const EXT_SFX = ["Сторонние", "External", "බාහිර", "Externos", "Externes", "Extern", "خارجية", "外部", "வெளிச் சேவைகள்"];
// заявка «Другое» без названия: client кладёт extHead (раньше — на языке гостя, теперь русский ключ)
const EXT_HEADS = ["Сторонние услуги","External services","බාහිර සේවා","Servicios externos","Services externes","Externe Dienste","الخدمات الخارجية","外部服务","外部サービス","வெளிச் சேவைகள்"];
type Item = { name?: string; tr?: Record<string, { name?: string }> };
// Название заказа (позиция — на языке гостя, «Завтрак · … · 08:30» — по-русски) → язык панели (как в staff.html)
function orderName(raw: string, lang: string, tl: NTx, cfg: Record<string, any>): string {
  let n = String(raw || "");
  for (const x of EXT_SFX) { const t = ` (${x})`; if (n.endsWith(t)) n = n.slice(0, -t.length); }
  if (EXT_HEADS.includes(n.trim())) return tl.cat["сторонние"] || n;
  const idx: Record<string, Item> = {};
  const add = (x: Item) => { if (!x || typeof x !== "object") return; [x.name, ...Object.values(x.tr || {}).map((t) => t && t.name)].forEach((v) => { const k = String(v || "").trim().toLowerCase(); if (k && !idx[k]) idx[k] = x; }); };
  (cfg?.services || []).forEach(add); (cfg?.rest?.items || []).forEach(add); (cfg?.breakfast?.variants || []).forEach(add);
  (cfg?.dinner?.variants || []).forEach(add); (cfg?.external || []).forEach(add);
  const seed = (v: string) => { const k = SEED_IDX[String(v || "").trim().toLowerCase()]; return k ? (SEED_N[k][lang] || "") : ""; };
  const part = (p: string) => { const t = String(p || "").trim(); const x = idx[t.toLowerCase()]; if (x) { const r = String(x.tr?.[lang]?.name || "").trim(); return r || seed(String(x.name || "")) || String(x.name || "") || t; } return seed(t) || t; };
  const whole = part(n); if (whole !== n) return whole;
  return n.split(" · ").map((p, i) => i === 0 && p === "Завтрак" ? tl.bf : i === 0 && p === "Ужин" ? tl.dn : part(p)).join(" · ");
}
const fill = (t: string, v: Record<string, unknown>) => t.replace(/\{(\w+)\}/g, (m, k) => (k in v ? String(v[k]) : m));

Deno.serve(async (req) => {
  try {
    const body = await req.json().catch(() => ({}));
    const rec: OrderRec = body.record || body;
    if (!rec || !rec.hotel_id) return new Response("no record", { status: 200 });

    const SB = Deno.env.get("SUPABASE_URL")!;
    const SRK = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const h = { apikey: SRK, Authorization: `Bearer ${SRK}` };

    const hotel = (await (await fetch(
      `${SB}/rest/v1/hotels?id=eq.${rec.hotel_id}&select=name,config`, { headers: h },
    )).json())[0] || {};
    const tokens: { token: string; role: string }[] = await (await fetch(
      `${SB}/rest/v1/push_tokens?hotel_id=eq.${rec.hotel_id}&select=token,role`, { headers: h },
    )).json();

    const lang = NT[String(hotel.config?.adminLang || "")] ? String(hotel.config.adminLang) : "en";
    const tl = NT[lang];
    const hn = (hotel.name && hotel.name !== "Мой отель") ? hotel.name : "HotelService"; // «Мой отель» — стартовое имя, не имя владельца
    const title = fill(tl.title, { hotel: hn });
    const p = rec.payload || {} as Record<string, unknown>;
    const nm = (p.title || p.name) ? orderName(String(p.title || p.name), lang, tl, hotel.config || {}) : (p.cat ? (tl.cat[String(p.cat)] || String(p.cat)) : "");
    const text = ([p.room ? fill(tl.room, { room: p.room }) : "", nm, p.qty ? `× ${p.qty}` : ""]
      .filter(Boolean).join(" · ") || tl.newOrder) +
      (String(p.note || "").trim() ? "\n" + fill(tl.note, { note: String(p.note).trim().slice(0, 500) }) : ""); // комментарий гостя (позиции с opts.note)

    const results: Record<string, unknown> = {};

    // (а) FCM — только тем, кому заказ маршрутизирован (роли правила / payload.role; канал «app»), плюс владелец, админ и Ресепшн при receptionAll; гостю — никогда
    try {
      const saRaw = Deno.env.get("FIREBASE_SERVICE_ACCOUNT");
      const fRoles = routedRoles(p, hotel.config?.routing), fChs = routedChannels(p, hotel.config?.routing);
      const appOn = !fChs || fChs.includes("app");
      const rChs = receptionChannels(p, hotel.config?.routing), recApp = !rChs || rChs.includes("app");
      const staff = tokens.filter((t) => t.role !== "guest" && (isBoss(t.role) || (appOn && fRoles.includes(String(t.role))) || (recApp && receptionSeesAll(String(t.role), hotel.config?.routing))));
      if (saRaw && staff.length) {
        const sa = JSON.parse(saRaw);
        const at = await googleAccessToken(sa);
        let ok = 0, fail = 0;
        for (const t of staff) {
          const fr = await fetch(`https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`, {
            method: "POST",
            headers: { Authorization: `Bearer ${at}`, "Content-Type": "application/json" },
            body: JSON.stringify({ message: { token: t.token, notification: { title, body: text }, data: { orderId: String(rec.id) } } }),
          });
          fr.ok ? ok++ : fail++;
        }
        results.fcm = { ok, fail };
      } else results.fcm = "skip";
    } catch (e) { results.fcm = "error: " + String(e); }

    // (б) Telegram-группа отеля
    try {
      const bot = Deno.env.get("TELEGRAM_BOT_TOKEN");
      const chatId = hotel.config?.telegram?.chatId;
      if (bot && chatId) {
        const tr = await fetch(`https://api.telegram.org/bot${bot}/sendMessage`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chat_id: chatId, text: `🔔 ${title}\n${text}` }),
        });
        results.telegram = tr.ok ? "ok" : "http " + tr.status;
      } else results.telegram = "skip";
    } catch (e) { results.telegram = "error: " + String(e); }

    // (в) ВНЕШНИЙ исполнитель — заказ на его мессенджер: WhatsApp (главный) + Telegram (запасной).
    // Исполнитель никуда не вступает: WhatsApp — на его номер; Telegram — по коду (нажал «Старт» у бота).
    try {
      const roles = routedRoles(p, hotel.config?.routing);
      const chs = routedChannels(p, hotel.config?.routing);
      if (roles.includes("Внешний исполнитель")) {
        const ext = (hotel.config?.ext || {}) as { phone?: string; code?: string };
        const phone = (p.contractorPhone as string) || ext.phone;
        const code = (p.contractorCode as string) || ext.code;
        const detail = `${fill(tl.extTitle, { hotel: hn })}\n${text}` + /* комната уже в text */
          (p.phone ? `\n${fill(tl.guestContact, { phone: p.phone })}` : "");
        const ext_res: Record<string, unknown> = {};

        // WhatsApp — главный канал (Meta Cloud API). Вне 24-ч окна нужен одобренный шаблон (см. CONTRACTORS.md).
        try {
          const WT = Deno.env.get("WHATSAPP_TOKEN");
          const WP = Deno.env.get("WHATSAPP_PHONE_ID");
          if (chs && !chs.includes("whatsapp")) ext_res.whatsapp = "skip (канал выключен в маршрутизации)";
          else if (WT && WP && phone) {
            const to = String(phone).replace(/[^\d]/g, "");
            const wr = await fetch(`https://graph.facebook.com/v21.0/${WP}/messages`, {
              method: "POST",
              headers: { Authorization: `Bearer ${WT}`, "Content-Type": "application/json" },
              body: JSON.stringify({ messaging_product: "whatsapp", to, type: "text", text: { body: detail } }),
            });
            ext_res.whatsapp = wr.ok ? "ok" : "http " + wr.status;
          } else ext_res.whatsapp = phone ? "skip (нет креды платформы WHATSAPP_*)" : "skip (нет номера)";
        } catch (e) { ext_res.whatsapp = "error: " + String(e); }

        // Telegram — запасной канал: по коду исполнителя через общий бот.
        try {
          const bot = Deno.env.get("TELEGRAM_BOT_TOKEN");
          if (chs && !chs.includes("telegram")) ext_res.telegram = "skip (канал выключен в маршрутизации)";
          else if (bot && code) {
            const c = (await (await fetch(
              `${SB}/rest/v1/contractors?code=eq.${encodeURIComponent(String(code).toUpperCase())}&select=tg_chat_id`,
              { headers: h },
            )).json())[0];
            if (c?.tg_chat_id) {
              const tr = await fetch(`https://api.telegram.org/bot${bot}/sendMessage`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ chat_id: c.tg_chat_id, text: detail }),
              });
              ext_res.telegram = tr.ok ? "ok" : "http " + tr.status;
            } else ext_res.telegram = "no_chat (исполнитель не нажал «Старт»)";
          } else ext_res.telegram = code ? "skip (нет токена бота)" : "skip (нет кода)";
        } catch (e) { ext_res.telegram = "error: " + String(e); }

        results.contractor = ext_res;
      } else results.contractor = "skip (внутренний заказ)";
    } catch (e) { results.contractor = "error: " + String(e); }

    // (г) ПЕРСОНАЛЬНЫЙ Telegram штатного сотрудника — только ЕГО заказы (по его роли), индивидуально по галочке.
    try {
      const bot = Deno.env.get("TELEGRAM_BOT_TOKEN");
      const roles = routedRoles(p, hotel.config?.routing);
      const chs = routedChannels(p, hotel.config?.routing);
      const staffCfg = (hotel.config?.staff || []) as { role?: string; name?: string; tg?: string; tgOn?: boolean }[];
      const tgOn = !chs || chs.includes("telegram");
      const rChs = receptionChannels(p, hotel.config?.routing), recTg = !rChs || rChs.includes("telegram");
      const targets = staffCfg.filter((s) => s.tg && s.tgOn && ((tgOn && roles.includes(String(s.role))) || (recTg && receptionSeesAll(String(s.role), hotel.config?.routing))));
      if (bot && targets.length) {
        const detail = `🔔 ${title}\n${text}`; // комната уже в text
        const sres: Record<string, unknown> = {};
        for (const st of targets) {
          try {
            const c = (await (await fetch(
              `${SB}/rest/v1/contractors?code=eq.${encodeURIComponent(String(st.tg).toUpperCase())}&select=tg_chat_id`,
              { headers: h },
            )).json())[0];
            if (c?.tg_chat_id) {
              const tr = await fetch(`https://api.telegram.org/bot${bot}/sendMessage`, {
                method: "POST", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ chat_id: c.tg_chat_id, text: detail }),
              });
              sres[st.name || st.role || "?"] = tr.ok ? "ok" : "http " + tr.status;
            } else sres[st.name || st.role || "?"] = "no_chat (не нажал «Старт»)";
          } catch (e) { sres[st.name || st.role || "?"] = "error: " + String(e); }
        }
        results.staff_telegram = sres;
      } else results.staff_telegram = !bot ? "skip (нет токена бота)" : (chs && !chs.includes("telegram")) ? "skip (канал telegram выключен в правиле)" : "skip (нет сотрудников с галкой для этой роли)";
    } catch (e) { results.staff_telegram = "error: " + String(e); }

    return new Response(JSON.stringify(results), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    // возвращаем 200, чтобы вебхук не устраивал повторы-шторм
    return new Response("error: " + String(e), { status: 200 });
  }
});
