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

// Стартовые позиции нового отеля (раньше были заведены только по-русски): тексты на 10 языках гостя.
// Ключ — прежний русский текст. Нужны кабинету (заполнить стартовый набор) и гостю/персоналу —
// перевести при показе такие же позиции в уже созданных отелях (их данные не меняются).
(function (global) {
  const S = {
    'Ужин на террасе': { ru:'Ужин на террасе', en:'Dinner on the terrace', si:'ටෙරස් මත රාත්‍රී ආහාරය', ta:'மொட்டைமாடியில் இரவு உணவு', es:'Cena en la terraza', fr:'Dîner en terrasse', de:'Abendessen auf der Terrasse', ar:'عشاء على التراس', zh:'露台晚餐', ja:'テラスでのディナー' },
    'Ужин при свечах на террасе': { ru:'Ужин при свечах на террасе', en:'Candlelit dinner on the terrace', si:'ටෙරස් මත ඉටිපන්දම් එළියෙන් රාත්‍රී ආහාරය', ta:'மொட்டைமாடியில் மெழுகுவர்த்தி ஒளியில் இரவு உணவு', es:'Cena a la luz de las velas en la terraza', fr:'Dîner aux chandelles en terrasse', de:'Candle-Light-Dinner auf der Terrasse', ar:'عشاء على ضوء الشموع على التراس', zh:'露台烛光晚餐', ja:'テラスでのキャンドルディナー' },
    'Смена постельного белья': { ru:'Смена постельного белья', en:'Bed linen change', si:'ඇඳ ඇතිරිලි මාරු කිරීම', ta:'படுக்கை விரிப்பு மாற்றம்', es:'Cambio de ropa de cama', fr:'Changement des draps', de:'Bettwäschewechsel', ar:'تغيير أغطية السرير', zh:'更换床单', ja:'シーツ交換' },
    'Меняем раз в 3 дня и по запросу.': { ru:'Меняем раз в 3 дня и по запросу.', en:'We change it every 3 days and on request.', si:'දින 3කට වරක් සහ ඉල්ලීම මත මාරු කරමු.', ta:'3 நாட்களுக்கு ஒருமுறையும் கோரிக்கையின் பேரிலும் மாற்றுகிறோம்.', es:'La cambiamos cada 3 días y cuando lo solicite.', fr:'Nous les changeons tous les 3 jours et sur demande.', de:'Wir wechseln sie alle 3 Tage und auf Wunsch.', ar:'نغيّرها كل 3 أيام وعند الطلب.', zh:'每3天更换一次，也可按需更换。', ja:'3日ごと、またはご希望に応じて交換いたします。' },
    'Уборка номера': { ru:'Уборка номера', en:'Room cleaning', si:'කාමරය පිරිසිදු කිරීම', ta:'அறையைச் சுத்தம் செய்தல்', es:'Limpieza de la habitación', fr:'Ménage de la chambre', de:'Zimmerreinigung', ar:'تنظيف الغرفة', zh:'客房清洁', ja:'客室清掃' },
    'Ежедневно с 10:00 до 14:00. Табличка «не беспокоить» — пропускаем.': { ru:'Ежедневно с 10:00 до 14:00. Табличка «не беспокоить» — пропускаем.', en:'Daily from 10:00 to 14:00. If the “Do not disturb” sign is up, we skip the room.', si:'දිනපතා 10:00 සිට 14:00 දක්වා. «බාධා නොකරන්න» පුවරුව ඇත්නම් — කාමරය පිරිසිදු නොකරමු.', ta:'தினமும் 10:00 முதல் 14:00 வரை. ‘தொந்தரவு செய்ய வேண்டாம்’ அட்டை இருந்தால் — தவிர்ப்போம்.', es:'Todos los días de 10:00 a 14:00. Si cuelga el cartel «No molestar», no entramos.', fr:'Tous les jours de 10:00 à 14:00. Si l’affichette « Ne pas déranger » est accrochée, nous n’entrons pas.', de:'Täglich von 10:00 bis 14:00 Uhr. Hängt das Schild „Bitte nicht stören“, lassen wir das Zimmer aus.', ar:'يوميًا من 10:00 إلى 14:00. إذا عُلّقت لافتة «الرجاء عدم الإزعاج» فلن ندخل الغرفة.', zh:'每天10:00至14:00。挂有“请勿打扰”牌时我们不进入。', ja:'毎日10:00〜14:00。「起こさないでください」の札がある場合はお伺いしません。' },
    'Континентальный': { ru:'Континентальный', en:'Continental', si:'කොන්ටිනෙන්ටල්', ta:'கொண்டினென்டல்', es:'Continental', fr:'Continental', de:'Kontinental', ar:'كونتيننتال', zh:'欧陆式', ja:'コンチネンタル' },
    'Выпечка, масло, джем, сыр, йогурт, фрукты, кофе/чай': { ru:'Выпечка, масло, джем, сыр, йогурт, фрукты, кофе/чай', en:'Pastries, butter, jam, cheese, yogurt, fruit, coffee/tea', si:'පේස්ට්‍රි, බටර්, ජෑම්, චීස්, යෝගට්, පලතුරු, කෝපි/තේ', ta:'வெதுப்பக உணவுகள், வெண்ணெய், ஜாம், சீஸ், யோகட், பழங்கள், கோப்பி/தேநீர்', es:'Bollería, mantequilla, mermelada, queso, yogur, fruta, café/té', fr:'Viennoiseries, beurre, confiture, fromage, yaourt, fruits, café/thé', de:'Gebäck, Butter, Marmelade, Käse, Joghurt, Obst, Kaffee/Tee', ar:'معجنات، زبدة، مربى، جبن، زبادي، فواكه، قهوة/شاي', zh:'糕点、黄油、果酱、奶酪、酸奶、水果、咖啡/茶', ja:'ペストリー、バター、ジャム、チーズ、ヨーグルト、フルーツ、コーヒー/紅茶' },
    'Азиатский': { ru:'Азиатский', en:'Asian', si:'ආසියානු', ta:'ஆசிய', es:'Asiático', fr:'Asiatique', de:'Asiatisch', ar:'آسيوي', zh:'亚洲式', ja:'アジアン' },
    'Рис с далом и карри, роти, самбол, тропические фрукты': { ru:'Рис с далом и карри, роти, самбол, тропические фрукты', en:'Rice with dal and curry, roti, sambol, tropical fruit', si:'පරිප්පු සහ කරි සමඟ බත්, රොටී, සම්බෝල, නිවර්තන පලතුරු', ta:'பருப்பு, கறியுடன் சோறு, ரொட்டி, சம்பல், வெப்பவலயப் பழங்கள்', es:'Arroz con dal y curry, roti, sambol, fruta tropical', fr:'Riz au dal et au curry, roti, sambol, fruits tropicaux', de:'Reis mit Dal und Curry, Roti, Sambol, tropische Früchte', ar:'أرز مع الدال والكاري، روتي، سامبول، فواكه استوائية', zh:'米饭配扁豆糊和咖喱、罗蒂饼、参巴辣酱、热带水果', ja:'ダルとカレーを添えたご飯、ロティ、サンボル、トロピカルフルーツ' },
    'Основное меню': { ru:'Основное меню', en:'Main menu', si:'ප්‍රධාන මෙනුව', ta:'பிரதான உணவுப் பட்டியல்', es:'Menú principal', fr:'Menu principal', de:'Hauptmenü', ar:'القائمة الرئيسية', zh:'主菜单', ja:'メインメニュー' },
    'Горячее блюдо на выбор, гарнир, салат, напиток': { ru:'Горячее блюдо на выбор, гарнир, салат, напиток', en:'Choice of hot dish, side dish, salad, drink', si:'කැමති උණුසුම් ආහාරයක්, අතුරු ආහාරයක්, සලාදයක්, පානයක්', ta:'தெரிவுக்கு ஒரு சூடான உணவு, பக்க உணவு, சாலட், பானம்', es:'Plato caliente a elegir, guarnición, ensalada, bebida', fr:'Plat chaud au choix, accompagnement, salade, boisson', de:'Warmes Gericht nach Wahl, Beilage, Salat, Getränk', ar:'طبق ساخن من اختيارك، طبق جانبي، سلطة، مشروب', zh:'自选热菜、配菜、沙拉、饮品', ja:'お好みの温かい料理、付け合わせ、サラダ、ドリンク' },
    'Паста Карбонара': { ru:'Паста Карбонара', en:'Pasta Carbonara', si:'පැස්ටා කාබනාරා', ta:'பாஸ்தா கார்பனாரா', es:'Pasta carbonara', fr:'Pâtes carbonara', de:'Pasta Carbonara', ar:'باستا كاربونارا', zh:'卡邦尼意面', ja:'カルボナーラ' }
,
    // названия демо-набора гостя (client.html DEMO/DEMO_TR) — гость мог заказать их, пока у отеля нет своих позиций
    "Прачечная": { ru:"Прачечная", en:"Laundry", si:"රෙදි සේදීම", ta:"சலவை", es:"Lavandería", fr:"Blanchisserie", de:"Wäscherei", ar:"غسيل الملابس", zh:"洗衣服务", ja:"ランドリー" },
    "Глажка одежды": { ru:"Глажка одежды", en:"Ironing", si:"ඇඳුම් මැදීම", ta:"ஆடைகளுக்கு இஸ்திரி", es:"Planchado", fr:"Repassage", de:"Bügelservice", ar:"كي الملابس", zh:"熨烫衣物", ja:"アイロンがけ" },
    "СПА-массаж": { ru:"СПА-массаж", en:"Spa massage", si:"ස්පා සම්බාහනය", ta:"ஸ்பா மசாஜ்", es:"Masaje en el spa", fr:"Massage au spa", de:"Spa-Massage", ar:"تدليك في السبا", zh:"水疗按摩", ja:"スパマッサージ" },
    "Трансфер": { ru:"Трансфер", en:"Transfer", si:"ප්‍රවාහන සේවය", ta:"போக்குவரத்து", es:"Traslado", fr:"Transfert", de:"Transfer", ar:"خدمة النقل", zh:"接送服务", ja:"送迎" },
    "Рыба на гриле": { ru:"Рыба на гриле", en:"Grilled fish", si:"ග්‍රිල් කළ මාළු", ta:"கிரில் மீன்", es:"Pescado a la parrilla", fr:"Poisson grillé", de:"Gegrillter Fisch", ar:"سمك مشوي", zh:"烤鱼", ja:"魚のグリル" },
    "Куриное карри": { ru:"Куриное карри", en:"Chicken curry", si:"කුකුළු මස් කරි", ta:"கோழிக் கறி", es:"Curry de pollo", fr:"Curry de poulet", de:"Hähnchen-Curry", ar:"كاري الدجاج", zh:"咖喱鸡", ja:"チキンカレー" },
    "Овощное карри": { ru:"Овощное карри", en:"Vegetable curry", si:"එළවළු කරි", ta:"மரக்கறிக் கறி", es:"Curry de verduras", fr:"Curry de légumes", de:"Gemüsecurry", ar:"كاري الخضار", zh:"蔬菜咖喱", ja:"野菜カレー" },
    "Греческий салат": { ru:"Греческий салат", en:"Greek salad", si:"ග්‍රීක සලාදය", ta:"கிரேக்க சாலட்", es:"Ensalada griega", fr:"Salade grecque", de:"Griechischer Salat", ar:"سلطة يونانية", zh:"希腊沙拉", ja:"ギリシャサラダ" },
    "Пицца Маргарита": { ru:"Пицца Маргарита", en:"Pizza Margherita", si:"පීසා මාගරීටා", ta:"பீட்சா மார்கரிட்டா", es:"Pizza Margarita", fr:"Pizza Margherita", de:"Pizza Margherita", ar:"بيتزا مارغريتا", zh:"玛格丽特披萨", ja:"マルゲリータピザ" },
    "Свежий сок": { ru:"Свежий сок", en:"Fresh juice", si:"නැවුම් පළතුරු යුෂ", ta:"புதிய பழச்சாறு", es:"Zumo natural", fr:"Jus frais", de:"Frischer Saft", ar:"عصير طازج", zh:"鲜榨果汁", ja:"フレッシュジュース" },
    "Чизкейк": { ru:"Чизкейк", en:"Cheesecake", si:"චීස්කේක්", ta:"சீஸ்கேக்", es:"Tarta de queso", fr:"Cheesecake", de:"Käsekuchen", ar:"تشيز كيك", zh:"芝士蛋糕", ja:"チーズケーキ" },
    "Английский": { ru:"Английский", en:"English", si:"ඉංග්‍රීසි", ta:"ஆங்கிலேய", es:"Inglés", fr:"Anglais", de:"Englisch", ar:"إنجليزي", zh:"英式", ja:"イングリッシュ" },
    "Трансфер в аэропорт": { ru:"Трансфер в аэропорт", en:"Airport transfer", si:"ගුවන්තොටුපළ ප්‍රවාහනය", ta:"விமான நிலையப் போக்குவரத்து", es:"Traslado al aeropuerto", fr:"Transfert aéroport", de:"Flughafentransfer", ar:"النقل إلى المطار", zh:"机场接送", ja:"空港送迎" },
    "Экскурсия по острову": { ru:"Экскурсия по острову", en:"Island tour", si:"දිවයින් සංචාරය", ta:"தீவுச் சுற்றுலா", es:"Excursión por la isla", fr:"Excursion sur l’île", de:"Inselrundfahrt", ar:"جولة في الجزيرة", zh:"环岛游览", ja:"島内観光" },
    "Аренда авто с водителем": { ru:"Аренда авто с водителем", en:"Car with driver", si:"රියදුරු සහිත වාහනයක් කුලියට", ta:"சாரதியுடன் கார் வாடகை", es:"Coche con conductor", fr:"Voiture avec chauffeur", de:"Auto mit Fahrer", ar:"سيارة مع سائق", zh:"包车（含司机）", ja:"運転手付きレンタカー" },
    "Тук-тук по городу": { ru:"Тук-тук по городу", en:"City tuk-tuk", si:"නගරයේ ත්‍රීරෝද රථය", ta:"நகரில் முச்சக்கர வண்டி", es:"Tuk-tuk por la ciudad", fr:"Tuk-tuk en ville", de:"Tuk-Tuk in der Stadt", ar:"توك توك في المدينة", zh:"市区嘟嘟车", ja:"市内トゥクトゥク" },
    "Частный гид": { ru:"Частный гид", en:"Private guide", si:"පුද්ගලික මඟපෙන්වන්නා", ta:"தனிப்பட்ட வழிகாட்டி", es:"Guía privado", fr:"Guide privé", de:"Privater Guide", ar:"مرشد خاص", zh:"私人导游", ja:"プライベートガイド" },
    "Вызов врача": { ru:"Вызов врача", en:"Doctor on call", si:"වෛද්‍යවරයෙකු කැඳවීම", ta:"வைத்தியரை அழைத்தல்", es:"Médico a domicilio", fr:"Médecin à domicile", de:"Arztbesuch", ar:"استدعاء طبيب", zh:"叫医生", ja:"医師の呼び出し" },
    // «Сообщить о неисправности»: раздел и типовые неисправности стартового набора (role «Техник», комментарий гостя)
    "Сообщить о неисправности": { ru:"Сообщить о неисправности", en:"Report a problem", si:"දෝෂයක් වාර්තා කරන්න", ta:"பழுதைத் தெரிவிக்கவும்", es:"Informar de una avería", fr:"Signaler une panne", de:"Störung melden", ar:"الإبلاغ عن عطل", zh:"报修", ja:"故障の連絡" },
    "Не работает кондиционер": { ru:"Не работает кондиционер", en:"Air conditioning not working", si:"වායුසමීකරණය ක්‍රියා නොකරයි", ta:"குளிரூட்டி வேலை செய்யவில்லை", es:"El aire acondicionado no funciona", fr:"La climatisation ne fonctionne pas", de:"Klimaanlage funktioniert nicht", ar:"المكيّف لا يعمل", zh:"空调不工作", ja:"エアコンが動かない" },
    "Сантехника: протечка, засор, унитаз": { ru:"Сантехника: протечка, засор, унитаз", en:"Plumbing: leak, blockage, toilet", si:"ජලනල: කාන්දුව, අවහිරය, වැසිකිළිය", ta:"குழாய் வேலை: கசிவு, அடைப்பு, கழிப்பறை", es:"Fontanería: fuga, atasco, inodoro", fr:"Plomberie : fuite, bouchon, WC", de:"Sanitär: Leck, Verstopfung, WC", ar:"السباكة: تسرّب، انسداد، المرحاض", zh:"水管：漏水、堵塞、马桶", ja:"水回り：水漏れ・詰まり・トイレ" },
    "Нет горячей воды / нет воды": { ru:"Нет горячей воды / нет воды", en:"No hot water / no water", si:"උණු වතුර නැත / වතුර නැත", ta:"சுடுநீர் இல்லை / தண்ணீர் இல்லை", es:"No hay agua caliente / no hay agua", fr:"Pas d’eau chaude / pas d’eau", de:"Kein Warmwasser / kein Wasser", ar:"لا يوجد ماء ساخن / لا يوجد ماء", zh:"没有热水 / 停水", ja:"お湯が出ない / 水が出ない" },
    "Электричество: свет, розетки": { ru:"Электричество: свет, розетки", en:"Electricity: lights, sockets", si:"විදුලිය: ආලෝකය, සොකට්", ta:"மின்சாரம்: விளக்குகள், மின் செருகிகள்", es:"Electricidad: luces, enchufes", fr:"Électricité : éclairage, prises", de:"Strom: Licht, Steckdosen", ar:"الكهرباء: الإضاءة، المقابس", zh:"电力：灯、插座", ja:"電気：照明・コンセント" },
    "Не работает телевизор / Wi-Fi": { ru:"Не работает телевизор / Wi-Fi", en:"TV / Wi-Fi not working", si:"රූපවාහිනිය / Wi-Fi ක්‍රියා නොකරයි", ta:"தொலைக்காட்சி / Wi-Fi வேலை செய்யவில்லை", es:"No funciona la TV / el wifi", fr:"La télé / le Wi-Fi ne fonctionne pas", de:"Fernseher / WLAN funktioniert nicht", ar:"التلفاز / الواي فاي لا يعمل", zh:"电视 / Wi-Fi 无法使用", ja:"テレビ / Wi-Fiが使えない" },
    "Дверь, замок или сейф": { ru:"Дверь, замок или сейф", en:"Door, lock or safe", si:"දොර, අගුල හෝ සේප්පුව", ta:"கதவு, பூட்டு அல்லது பாதுகாப்புப் பெட்டகம்", es:"Puerta, cerradura o caja fuerte", fr:"Porte, serrure ou coffre-fort", de:"Tür, Schloss oder Safe", ar:"الباب أو القفل أو الخزنة", zh:"门、门锁或保险箱", ja:"ドア・鍵・金庫" },
    "Другая неисправность": { ru:"Другая неисправность", en:"Other problem", si:"වෙනත් දෝෂයක්", ta:"வேறு பழுது", es:"Otra avería", fr:"Autre panne", de:"Andere Störung", ar:"عطل آخر", zh:"其他故障", ja:"その他の故障" },
    "Опишите проблему в комментарии — придёт техник.": { ru:"Опишите проблему в комментарии — придёт техник.", en:"Describe the problem in a comment — a technician will come.", si:"ගැටලුව සටහනක විස්තර කරන්න — කාර්මිකයෙකු පැමිණෙනු ඇත.", ta:"பிரச்சினையைக் குறிப்பில் விவரிக்கவும் — தொழில்நுட்பவியலாளர் வருவார்.", es:"Describa el problema en un comentario: vendrá un técnico.", fr:"Décrivez le problème dans un commentaire — un technicien passera.", de:"Beschreiben Sie das Problem im Kommentar – ein Techniker kommt vorbei.", ar:"صِف المشكلة في تعليق وسيأتي فنّي.", zh:"请在备注中描述问题，技术人员会上门处理。", ja:"コメントに症状をご記入ください。技術スタッフが伺います。" }
  };
  global.HS_SEED = S;
  // обратный индекс: текст на любом из 10 языков → ключ (в заказе название хранится на языке гостя)
  const IDX = {}; Object.keys(S).forEach(k => Object.keys(S[k]).forEach(l => { const v = String(S[k][l]).trim().toLowerCase(); if (v && !IDX[v]) IDX[v] = k; }));
  // перевод стартового/демо текста (на любом языке) на язык l; '' — если это не такой текст
  global.HS_SEED_T = function (s, l) { const k = IDX[String(s == null ? '' : s).trim().toLowerCase()]; return (k && S[k][l]) || ''; };
})(typeof window !== 'undefined' ? window : globalThis);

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
      if (!owner) throw new Error('owner_login_required'); // код ошибки — текст на языке панели даёт кабинет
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
