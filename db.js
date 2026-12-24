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
//   Storage: бакет hotel-photos (фото отеля, миграция 0012), RPC get_hotel_head(p_slug) — лёгкая шапка гостя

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
  // стандартные названия разделов услуг (поле sect; в данных — на языке владельца, без tr.sect) — переводятся при показе гостю и в кабинете
  const SX = {
    "Услуги отеля": { ru:"Услуги отеля", en:"Hotel services", si:"හෝටල් සේවා", ta:"ஹோட்டல் சேவைகள்", es:"Servicios del hotel", fr:"Services de l’hôtel", de:"Hotelservices", ar:"خدمات الفندق", zh:"酒店服务", ja:"ホテルサービス" },
    "Трансферы и экскурсии": { ru:"Трансферы и экскурсии", en:"Transfers & tours", si:"ප්‍රවාහන සහ සංචාර", ta:"போக்குவரத்தும் சுற்றுலாக்களும்", es:"Traslados y excursiones", fr:"Transferts et excursions", de:"Transfers & Ausflüge", ar:"التنقلات والجولات", zh:"接送与游览", ja:"送迎・ツアー" }
  };
  const ALL = Object.assign({}, S, SX);
  // обратный индекс: текст на любом из 10 языков → ключ (в заказе название хранится на языке гостя)
  const IDX = {}; Object.keys(ALL).forEach(k => Object.keys(ALL[k]).forEach(l => { const v = String(ALL[k][l]).trim().toLowerCase(); if (v && !IDX[v]) IDX[v] = k; }));
  // перевод стартового/демо текста (на любом языке) на язык l; '' — если это не такой текст
  global.HS_SEED_T = function (s, l) { const k = IDX[String(s == null ? '' : s).trim().toLowerCase()]; return (k && ALL[k][l]) || ''; };
})(typeof window !== 'undefined' ? window : globalThis);

// ——— Общие помощники гостя, персонала и кабинета (работают и без supabase): фото, цены, названия стран ———
(function (global) {
  const esc = s => (s == null ? '' : String(s)).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // Фото в конфиге отеля — одно из двух:
  //   строка — старый вид: data:image/…;base64 (лежит прямо в конфиге) или адрес картинки;
  //   {src, big, w, h, c} — новый вид: src — превью ~400px (списки, плитки, шапка), big — ~1280px (только подробный вид),
  //   w×h — размер превью (ширина/высота <img>), c — средний цвет (фон, пока картинка грузится).
  // Файлы нового вида — в Supabase Storage, бакет hotel-photos: <slug>/<sha256>-<размер>.webp (или .jpg).
  const PH = {
    src(p) { return !p ? '' : (typeof p === 'string' ? p : String(p.src || p.big || '')); },
    big(p) { return !p ? '' : (typeof p === 'string' ? p : String(p.big || p.src || '')); },
    isData(p) { return typeof p === 'string' && /^data:image\//i.test(p); },
    // <img>: по умолчанию loading="lazy"; o.hi — первые картинки первого экрана (fetchpriority="high", без lazy); o.big — большой размер
    img(p, o) {
      o = o || {}; const s = o.big ? PH.big(p) : PH.src(p); if (!s) return '';
      const ob = (p && typeof p === 'object') ? p : {}, w = +ob.w || 0, h = +ob.h || 0;
      let st = o.style || ''; if (/^#[0-9a-f]{3,8}$/i.test(String(ob.c || ''))) st = 'background-color:' + ob.c + ';' + st;
      return '<img src="' + esc(s) + '"' + (o.cls ? ' class="' + o.cls + '"' : '') + ' alt="' + esc(o.alt || '') + '"'
        + (o.hi ? ' fetchpriority="high"' : ' loading="lazy"') + ' decoding="async"'
        + (w && h ? ' width="' + w + '" height="' + h + '"' : '') + (st ? ' style="' + esc(st) + '"' : '') + '>';
    },
    // Браузер: картинка → два размера (превью ~400px, большой ~1280px) в WebP (JPEG, если браузер не кодирует WebP) + средний цвет
    async make(blob) {
      const bmp = await decodeImg(blob); const W = bmp.width, H = bmp.height; if (!W || !H) throw new Error('bad image');
      const c = avgColor(bmp, W, H);
      const prev = await encodeAt(bmp, W, H, Math.min(W, 400), 0.75);
      const large = W > 400 ? await encodeAt(bmp, W, H, Math.min(W, 1280), 0.82) : prev;
      if (bmp.close) try { bmp.close(); } catch (e) {}
      return { prev, large, c };
    },
    dataToBlob(d) { const m = String(d).match(/^data:([^;,]+)?(;base64)?,(.*)$/s); if (!m) throw new Error('bad data url');
      const raw = m[2] ? atob(m[3]) : decodeURIComponent(m[3]); const u = new Uint8Array(raw.length); for (let i = 0; i < raw.length; i++) u[i] = raw.charCodeAt(i);
      return new Blob([u], { type: m[1] || 'image/jpeg' }); },
    // все data:image-строки в объекте (конфиг отеля) — для ленивого переноса в Storage
    dataIn(o, out) { out = out || new Set(); if (PH.isData(o)) out.add(o); else if (o && typeof o === 'object') Object.keys(o).forEach(k => { if (k.charAt(0) !== '_') PH.dataIn(o[k], out); }); return out; },
    // заменить в объекте строки-ключи map на значения (на месте)
    replaceIn(o, map) { let n = 0; if (!o || typeof o !== 'object') return 0;
      Object.keys(o).forEach(k => { const v = o[k]; if (typeof v === 'string' && map.has(v)) { o[k] = map.get(v); n++; } else if (v && typeof v === 'object') n += PH.replaceIn(v, map); }); return n; }
  };
  async function decodeImg(blob) {
    if (typeof createImageBitmap === 'function') { try { return await createImageBitmap(blob); } catch (e) { /* ниже — через <img> */ } }
    return await new Promise((res, rej) => { const u = URL.createObjectURL(blob), im = new Image();
      im.onload = () => { res({ width: im.naturalWidth || im.width, height: im.naturalHeight || im.height, img: im, close() { URL.revokeObjectURL(u); } }); };
      im.onerror = () => { URL.revokeObjectURL(u); rej(new Error('bad image')); }; im.src = u; });
  }
  const srcOf = b => b.img || b;
  function avgColor(bmp, W, H) { try { const cv = document.createElement('canvas'); cv.width = cv.height = 1; const cx = cv.getContext('2d');
    cx.drawImage(srcOf(bmp), 0, 0, W, H, 0, 0, 1, 1); const d = cx.getImageData(0, 0, 1, 1).data;
    return '#' + [d[0], d[1], d[2]].map(x => ('0' + (x | 0).toString(16)).slice(-2)).join(''); } catch (e) { return ''; } }
  const toBlob = (cv, type, q) => new Promise(r => { try { cv.toBlob(b => r(b), type, q); } catch (e) { r(null); } });
  async function encodeAt(bmp, W, H, w, q) {
    const h = Math.max(1, Math.round(H * w / W)); const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    const cx = cv.getContext('2d'); cx.imageSmoothingQuality = 'high'; cx.drawImage(srcOf(bmp), 0, 0, w, h);
    let b = await toBlob(cv, 'image/webp', q);
    if (!b || b.type !== 'image/webp') b = await toBlob(cv, 'image/jpeg', q); /* браузер без кодировщика WebP (старый Safari) */
    if (!b) throw new Error('encode failed');
    return { blob: b, w, h };
  }
  global.HS_PH = PH;

  // Цена — один формат для гостя, персонала и предпросмотра кабинета.
  // Число из данных («1800», «1 800», «1 800 LKR») → локаль страницы + LKR; 0/пусто → «бесплатно» (подпись страницы);
  // «по запросу» (в данных на языке владельца/старого демо) → подпись страницы; «12 000 / день» → «12 000 LKR / <день>».
  // o: {loc, free, onReq, perDay, html, freeHtml}. html — сумма в <bdi>, чтобы «1 800 LKR» не разваливалось справа налево (ar).
  const ONREQ = ['по запросу', 'on request', 'கோரிக்கையின் பேரில்', 'ඉල්ලීම මත', 'a consultar', 'sur demande', 'auf anfrage', 'حسب الطلب', '按需报价', '要相談'];
  const DAY = /^([\d\s.,'\u00a0\u202f]+?)\s*\/\s*(день|сутки|நாள்|day|දිනය|día|jour|tag|يوم|天|日)$/i;
  // Число из записи цены — W5-27: раньше выбрасывались все не-цифры («1500.50» → 150050, в 100 раз больше).
  // Пробелы/апостроф — всегда разделитель тысяч. Есть и «.», и «,» — десятичный тот, что последний («1,500.00», «1.500,50»).
  // Один вид разделителя: встречается несколько раз — тысячи («1.500.000»); один раз и после него ровно 3 цифры — тысячи
  // («1,500», «1.500» — es/de), если перед ним не «0»; 1–2 цифры — десятичные («1500.50», «1500,50»). Округление до 2 знаков.
  // Берётся первое число в строке: «12 000 LKR / день» → 12000; «по запросу», '' → 0.
  function parse(p) {
    if (typeof p === 'number') return isFinite(p) ? Math.round(p * 100) / 100 : 0;
    const m = String(p == null ? '' : p).match(/\d(?:[\d.,'\u00a0\u202f ]*\d)?/); if (!m) return 0;
    let s = m[0].replace(/[\s'\u00a0\u202f]/g, '');
    const iD = s.lastIndexOf('.'), iC = s.lastIndexOf(',');
    if (iD >= 0 && iC >= 0) { const dec = iD > iC ? '.' : ','; s = s.split(dec === '.' ? ',' : '.').join(''); const k = s.lastIndexOf(dec); s = s.slice(0, k).split(dec).join('') + '.' + s.slice(k + 1); }
    else if (iD >= 0 || iC >= 0) { const sep = iD >= 0 ? '.' : ','; const parts = s.split(sep);
      if (parts.length > 2) s = parts.join('');
      else { const [a, b] = parts; s = (b.length === 3 && a !== '0') ? a + b : a + '.' + b; } }
    const n = parseFloat(s); return isFinite(n) ? Math.round(n * 100) / 100 : 0;
  }
  const num = parse;
  const hasCents = n => Math.round(Math.abs(Number(n) || 0) * 100) % 100 !== 0;
  // Число с разделителем тысяч во всех языках одинаково: useGrouping 'always' (иначе es пишет «6600» рядом с «42.000»).
  // Движок без 'always' понимает его как true, и для es 4 цифры остаются слитно — тогда разделитель вставляем сами (знак группы локали).
  // Копейки (центы): целое — без дробной части («1 500 LKR»), есть центы — ровно 2 знака («1 500,50 LKR» / «1,500.50 LKR»).
  function fmt(n, loc) { n = Math.round(Number(n || 0) * 100) / 100; const L = loc || 'en-GB'; const d = hasCents(n) ? 2 : 0; let s;
    const o = { useGrouping: 'always', minimumFractionDigits: d, maximumFractionDigits: d };
    try { s = new Intl.NumberFormat(L, o).format(n); } catch (e) { try { s = n.toLocaleString(L, { minimumFractionDigits: d, maximumFractionDigits: d }); } catch (e2) { s = n.toFixed(d); } }
    if (Math.abs(n) >= 1000 && Math.abs(n) < 10000) { const mm = s.match(/^(-?)(\d)(\d{3})(\D\d{2})?$/);
      if (mm) { let sep = '\u00a0';
        try { const g = new Intl.NumberFormat(L).formatToParts(10000000).find(x => x.type === 'group'); if (g) sep = g.value; } catch (e) {}
        s = mm[1] + mm[2] + sep + mm[3] + (mm[4] || ''); } }
    return s; }
  function money(n, loc, html) { let s; try { s = fmt(n, loc); } catch (e) { s = String(n || 0); } s += ' LKR'; return html ? '<bdi class="num">' + s + '</bdi>' : s; }
  function price(p, o) {
    o = o || {}; const h = !!o.html, t = v => h ? esc(v) : String(v == null ? '' : v);
    const s = String(p == null ? '' : p).trim().replace(/\s*LKR\b\.?/gi, '').replace(/\s+/g, ' ').trim();
    if (ONREQ.indexOf(s.toLowerCase()) >= 0) return t(o.onReq);
    const d = s.match(DAY); if (d) return money(parse(d[1]), o.loc, h) + ' / ' + t(o.perDay);
    if (/[^\d\s.,'\u00a0\u202f]/.test(s)) return t(s);
    const n = parse(s); if (!n) return h ? (o.freeHtml || t(o.free)) : t(o.free);
    return money(n, o.loc, h);
  }
  global.HS_PRICE = { price, money, num, parse, fmt, onReq: ONREQ };

  // Названия стран по-сингальски — если в движке браузера нет данных si для Intl.DisplayNames (тогда он молча даёт английский).
  // Источник — CLDR 41 (ICU 71), коды — список стран кабинета (COUNTRY_CC).
  const CC_SI = {"AD":"ඇන්ඩෝරාව","AE":"එක්සත් අරාබි එමිර් රාජ්‍යය","AF":"ඇෆ්ගනිස්ථානය","AG":"ඇන්ටිගුවා සහ බාබියුඩාව","AI":"ඇන්ගුයිලාව","AL":"ඇල්බේනියාව","AM":"ආර්මේනියාව","AO":"ඇන්ගෝලාව","AR":"ආර්ජෙන්ටිනාව","AT":"ඔස්ට්‍රියාව","AU":"ඕස්ට්‍රේලියාව","AZ":"අසර්බයිජානය","BA":"බොස්නියාව සහ හර්සගොවීනාව","BB":"බාබඩෝස්","BD":"බංග්ලාදේශය","BE":"බෙල්ජියම","BF":"බර්කිනා ෆාසෝ","BG":"බල්ගේරියාව","BH":"බහරේන්","BI":"බුරුන්දි","BJ":"බෙනින්","BN":"බෲනායි","BO":"බොලීවියාව","BR":"බ්‍රසීලය","BS":"බහමාස්","BT":"භූතානය","BW":"බොට්ස්වානා","BY":"බෙලරුස්","BZ":"බෙලීස්","CA":"කැනඩාව","CD":"කොංගෝව (ඩීආර්සී)","CF":"මධ්‍යම අප්‍රිකානු ජනරජය","CG":"කොංගො - බ්‍රසාවිල්","CH":"ස්විස්ටර්ලන්තය","CI":"කෝට් දි අයිවරි","CL":"චිලී","CM":"කැමරූන්","CN":"චීනය","CO":"කොළොම්බියාව","CR":"කොස්ටරිකාව","CU":"කියුබාව","CV":"කේප් වර්ඩ්","CY":"සයිප්‍රසය","CZ":"චෙචියාව","DE":"ජර්මනිය","DJ":"ජිබුටි","DK":"ඩෙන්මාර්කය","DM":"ඩොමිනිකාව","DO":"ඩොමිනිකා ජනරජය","DZ":"ඇල්ජීරියාව","EC":"ඉක්වදෝරය","EE":"එස්තෝනියාව","EG":"ඊජිප්තුව","ER":"එරිත්‍රියාව","ES":"ස්පාඤ්ඤය","ET":"ඉතියෝපියාව","FI":"ෆින්ලන්තය","FJ":"ෆීජී","FM":"මයික්‍රොනීසියාව","FR":"ප්‍රංශය","GA":"ගැබොන්","GB":"එක්සත් රාජධානිය","GD":"ග්‍රැනඩාව","GE":"ජෝර්ජියාව","GH":"ඝානාව","GM":"ගැම්බියාව","GN":"ගිණියාව","GQ":"සමක ගිනියාව","GR":"ග්‍රීසිය","GT":"ගෝතමාලාව","GW":"ගිනි බිසව්","GY":"ගයනාව","HK":"හොංකොං විශේෂ පරිපාලන කලාපය චීනය","HN":"හොන්ඩුරාස්","HR":"ක්‍රොඒෂියාව","HT":"හයිටි","HU":"හන්ගේරියාව","ID":"ඉන්දුනීසියාව","IE":"අයර්ලන්තය","IL":"ඊශ්‍රායලය","IN":"ඉන්දියාව","IQ":"ඉරාකය","IR":"ඉරානය","IS":"අයිස්ලන්තය","IT":"ඉතාලිය","JM":"ජැමෙයිකාව","JO":"ජෝර්දානය","JP":"ජපානය","KE":"කෙන්යාව","KG":"කිර්ගිස්තානය","KH":"කාම්බෝජය","KI":"කිරිබති","KM":"කොමොරෝස්","KN":"ශාන්ත කිට්ස් සහ නේවිස්","KP":"උතුරු කොරියාව","KR":"දකුණු කොරියාව","KW":"කුවේටය","KZ":"කසකස්තානය","LA":"ලාඕසය","LB":"ලෙබනනය","LC":"ශාන්ත ලුසියා","LI":"ලික්ටන්ස්ටයින්","LK":"ශ්‍රී ලංකාව","LR":"ලයිබීරියාව","LS":"ලෙසතෝ","LT":"ලිතුවේනියාව","LU":"ලක්ශම්බර්ග්","LV":"ලැට්වියාව","LY":"ලිබියාව","MA":"මොරොක්කෝව","MC":"මොනාකෝව","MD":"මොල්ඩෝවාව","ME":"මොන්ටෙනීග්‍රෝ","MG":"මැඩගස්කරය","MH":"මාෂල් දූපත්","MK":"උතුරු මැසිඩෝනියාව","ML":"මාලි","MM":"මියන්මාරය (බුරුමය)","MN":"මොන්ගෝලියාව","MO":"මැකාවු විශේෂ පරිපාලන කලාපය චීනය","MR":"මොරිටේනියාව","MT":"මෝල්ටාව","MU":"මුරුසිය","MV":"මාල දිවයින","MW":"මලාවි","MX":"මෙක්සිකෝව","MY":"මැලේසියාව","MZ":"මොසැම්බික්","NA":"නැමීබියාව","NE":"නයිජර්","NG":"නයිජීරියාව","NI":"නිකරගුවාව","NL":"නෙදර්ලන්තය","NO":"නෝර්වේ","NP":"නේපාලය","NR":"නාවුරු","NZ":"නවසීලන්තය","OM":"ඕමානය","PA":"පැනමාව","PE":"පේරු","PG":"පැපුවා නිව් ගිනියාව","PH":"පිලිපීනය","PK":"පාකිස්තානය","PL":"පෝලන්තය","PR":"පුවර්ටෝ රිකෝ","PS":"පලස්තීන රාජ්‍යය","PT":"පෘතුගාලය","PW":"පලාවු","PY":"පැරගුවේ","QA":"කටාර්","RO":"රුමේනියාව","RS":"සර්බියාව","RU":"රුසියාව","RW":"රුවන්ඩාව","SA":"සෞදි අරාබිය","SB":"සොලමන් දූපත්","SC":"සීශෙල්ස්","SD":"සූඩානය","SE":"ස්වීඩනය","SG":"සිංගප්පූරුව","SI":"ස්ලෝවේනියාව","SK":"ස්ලෝවැකියාව","SL":"සියරාලියෝන්","SM":"සැන් මැරිනෝ","SN":"සෙනගාලය","SO":"සෝමාලියාව","SR":"සුරිනාමය","SS":"දකුණු සුඩානය","ST":"සාඕ තෝම් සහ ප්‍රින්සිප්","SV":"එල් සැල්වදෝරය","SY":"සිරියාව","SZ":"එස්වාටිනි","TD":"චැච්","TG":"ටොගෝ","TH":"තායිලන්තය","TJ":"ටජිකිස්තානය","TL":"ටිමෝර් - ලෙස්ත්","TM":"ටර්ක්මෙනිස්ථානය","TN":"ටියුනීසියාව","TO":"ටොංගා","TR":"තුර්කිය","TT":"ට්‍රිනිඩෑඩ් සහ ටොබැගෝ","TV":"ටුවාලූ","TW":"තායිවානය","TZ":"ටැන්සානියාව","UA":"යුක්රේනය","UG":"උගන්ඩාව","US":"එක්සත් ජනපදය","UY":"උරුගුවේ","UZ":"උස්බෙකිස්ථානය","VA":"වතිකානු නගරය","VC":"ශාන්ත වින්සන්ට් සහ ග්‍රෙනඩින්ස්","VE":"වෙනිසියුලාව","VN":"වියට්නාමය","VU":"වනුවාටු","WS":"සැමෝවා","YE":"යේමනය","ZA":"දකුණු අප්‍රිකාව","ZM":"සැම්බියාව","ZW":"සිම්බාබ්වේ"};
  // Название страны по коду ISO на языке l: Intl на нужном языке, для si без данных — словарь CC_SI, иначе en-GB
  function region(cc, l) { cc = String(cc || '').toUpperCase(); if (!/^[A-Z]{2}$/.test(cc)) return cc;
    const want = l === 'si' ? ['si-LK', 'si'] : l === 'ta' ? ['ta-LK', 'ta'] : [l]; let loc = '';
    try { for (const x of want) { if (Intl.DisplayNames.supportedLocalesOf([x]).length) { loc = x; break; } } } catch (e) {}
    if (!loc && l === 'si' && CC_SI[cc]) return CC_SI[cc];
    try { return new Intl.DisplayNames([loc || 'en-GB'], { type: 'region' }).of(cc) || cc; } catch (e) { return (l === 'si' && CC_SI[cc]) || cc; } }
  global.HS_REGION = region; global.HS_CC_SI = CC_SI;

  // «21 декабря» на языке l. Если в движке нет данных si/ta для Intl (тогда он молча даёт «21 December») — свой словарь месяцев (CLDR), формат «21 දෙසැම්බර්»
  const MONTHS = {
    si: ['ජනවාරි', 'පෙබරවාරි', 'මාර්තු', 'අප්‍රේල්', 'මැයි', 'ජූනි', 'ජූලි', 'අගෝස්තු', 'සැප්තැම්බර්', 'ඔක්තෝබර්', 'නොවැම්බර්', 'දෙසැම්බර්'],
    ta: ['ஜனவரி', 'பிப்ரவரி', 'மார்ச்', 'ஏப்ரல்', 'மே', 'ஜூன்', 'ஜூலை', 'ஆகஸ்ட்', 'செப்டம்பர்', 'அக்டோபர்', 'நவம்பர்', 'டிசம்பர்']
  };
  function dayMonth(ts, l, loc) { const d = new Date(ts); if (isNaN(d)) return '';
    if (MONTHS[l]) { let ok = false; try { ok = Intl.DateTimeFormat.supportedLocalesOf(l === 'si' ? ['si-LK', 'si'] : ['ta-LK', 'ta']).length > 0; } catch (e) {}
      if (!ok) return d.getDate() + ' ' + MONTHS[l][d.getMonth()]; }
    try { return d.toLocaleDateString(loc || 'en-GB', { day: 'numeric', month: 'long' }); } catch (e) { return ''; } }
  // «21 дек., 14:00» / «21 Dec, 14:00» — дата и время на языке l (кабинет: заезд/выезд). si/ta без данных Intl — «21 දෙසැම්බර් 14:00» по словарю.
  function dateTime(ts, l, loc) { const d = new Date(ts); if (isNaN(d)) return '';
    const hm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    if (MONTHS[l]) { let ok = false; try { ok = Intl.DateTimeFormat.supportedLocalesOf(l === 'si' ? ['si-LK', 'si'] : ['ta-LK', 'ta']).length > 0; } catch (e) {}
      if (!ok) return d.getDate() + ' ' + MONTHS[l][d.getMonth()] + ' ' + hm; }
    try { return d.toLocaleString(loc || 'en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }); } catch (e) { return d.getDate() + '.' + (d.getMonth() + 1) + ' ' + hm; } }
  global.HS_DATE = { dayMonth, dateTime, months: MONTHS };
})(typeof window !== 'undefined' ? window : globalThis);

// ——— Загрузка внешнего скрипта по требованию (jsQR, Firebase): один раз на адрес, промис ———
(function (global) {
  if (typeof document === 'undefined') return;
  const P = {};
  global.HS_loadScript = function (src) {
    if (!P[src]) P[src] = new Promise((res, rej) => {
      const s = document.createElement('script'); s.src = src;
      s.onload = () => res(); s.onerror = () => { delete P[src]; rej(new Error('[load] ' + src)); };
      (document.head || document.documentElement).appendChild(s);
    });
    return P[src];
  };
})(typeof window !== 'undefined' ? window : globalThis);

/* global supabase, SUPABASE_URL, SUPABASE_KEY, firebase, firebaseConfig, VAPID_KEY */
// DB появляется, когда загружен supabase-js. Страница может подключать его синхронно до db.js (DB сразу)
// или асинхронно: <script async id="supabase-js" src="…supabase-js@2"> — тогда DB создаётся по его onload.
// window.DBReady — промис: DB (или null, если supabase-js/конфиг не загрузились).
(function (global) {
  'use strict';
  let readyRes; global.DBReady = new Promise(r => { readyRes = r; });
  const hasSb = () => !!(global.supabase && global.supabase.createClient);
  if (hasSb()) boot();
  else {
    const tag = global.document && global.document.getElementById('supabase-js');
    if (tag && global.__sbErr) { console.error('[db] supabase-js не загрузился'); readyRes(null); } // сбой случился до db.js (флаг из onerror тега)
    else if (tag) {
      tag.addEventListener('load', boot);
      tag.addEventListener('error', () => { console.error('[db] supabase-js не загрузился'); readyRes(null); });
      // CDN завис без ответа — через 25 с DBReady = null (вход покажет «приложение не загрузилось» и повторит); придёт позже — DB всё равно создастся
      setTimeout(() => { if (!global.DB) readyRes(null); }, 25000);
    } else boot(); // нет ни библиотеки, ни тега — boot() сообщит об ошибке
  }
  // Повтор, если supabase-js не загрузился с CDN (сбой сети): тег заново, затем boot(). Промис: DB или null
  let retryP = null; // одна попытка за раз (вход по QR и старт страницы могут позвать одновременно)
  global.DBRetry = function () {
    if (global.DB) return Promise.resolve(global.DB);
    if (retryP) return retryP;
    retryP = retryOnce().then(r => { retryP = null; return r; });
    return retryP;
  };
  function retryOnce() {
    if (hasSb()) { boot(); return Promise.resolve(global.DB || null); }
    return new Promise(res => {
      const old = global.document.getElementById('supabase-js'), s = global.document.createElement('script');
      s.src = (old && old.src) || 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2';
      s.onload = () => { boot(); if (global.DB) global.DBReady = Promise.resolve(global.DB); res(global.DB || null); };
      s.onerror = () => res(null);
      global.document.head.appendChild(s);
    });
  }

  function boot() {
  if (!hasSb()) {
    console.error('[db] supabase-js не загружен — подключите CDN до db.js');
    readyRes(null); return;
  }
  if (typeof SUPABASE_URL === 'undefined' || typeof SUPABASE_KEY === 'undefined') {
    console.error('[db] нет supabase-config.js (SUPABASE_URL / SUPABASE_KEY)');
    readyRes(null); return;
  }

  const sb = global.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: { persistSession: true, autoRefreshToken: true }
  });

  // Firebase для push — по требованию (не на старте страницы); уже подключённое не грузится повторно
  const FB = 'https://www.gstatic.com/firebasejs/10.12.0/';
  async function loadFirebase() {
    if (typeof firebase === 'undefined') await global.HS_loadScript(FB + 'firebase-app-compat.js');
    if (!firebase.messaging) await global.HS_loadScript(FB + 'firebase-messaging-compat.js');
    if (typeof firebaseConfig === 'undefined') await global.HS_loadScript('firebase-config.js');
  }

  const PHOTO_BUCKET = 'hotel-photos';
  // содержимое blob → ArrayBuffer (FileReader — для старых браузеров без Blob.arrayBuffer)
  function readBuf(blob) {
    if (blob && typeof blob.arrayBuffer === 'function') return blob.arrayBuffer();
    return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(r.error); r.readAsArrayBuffer(blob); });
  }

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

    // ——— Фото отеля в Supabase Storage (бакет hotel-photos, миграция 0012) ———
    // Загрузка одного файла: путь <slug>/<sha256 содержимого>-<размер>.<webp|jpg>, кэш на год (файл с таким именем не меняется).
    // Тот же файл уже есть (409) — не ошибка: имя по содержимому, просто берём его адрес.
    async uploadPhoto(slug, blob) {
      if (!slug) throw new Error('owner_login_required');
      const buf = await readBuf(blob);
      const hash = Array.from(new Uint8Array(await global.crypto.subtle.digest('SHA-256', buf))).map(b => b.toString(16).padStart(2, '0')).join('');
      const type = blob.type || 'image/jpeg', ext = type === 'image/webp' ? 'webp' : (type === 'image/png' ? 'png' : 'jpg');
      const path = slug + '/' + hash + '-' + buf.byteLength + '.' + ext;
      const { error } = await sb.storage.from(PHOTO_BUCKET).upload(path, blob, { cacheControl: '31536000', contentType: type, upsert: false });
      if (error && !/409|already exists|duplicate/i.test(String(error.statusCode || '') + ' ' + String(error.message || error.error || ''))) throw error;
      return sb.storage.from(PHOTO_BUCKET).getPublicUrl(path).data.publicUrl;
    },
    // Фото владельца (файл или blob) → {src, big, w, h, c}: ужатие в браузере (HS_PH.make) и загрузка двух размеров
    async savePhoto(slug, blob) {
      const m = await global.HS_PH.make(blob);
      const src = await this.uploadPhoto(slug, m.prev.blob);
      const big = m.large === m.prev ? src : await this.uploadPhoto(slug, m.large.blob);
      const o = { src, big, w: m.prev.w, h: m.prev.h }; if (m.c) o.c = m.c; return o;
    },
    // Ленивый перенос: все data:image-строки конфига → Storage, в конфиге (на месте) — {src, big, w, h, c}.
    // Одинаковые строки грузятся один раз; не удалось — строка остаётся как есть (гость её по-прежнему видит). Возвращает число замен.
    async migratePhotos(slug, config) {
      const list = Array.from(global.HS_PH.dataIn(config)); if (!list.length) return 0;
      const map = new Map(); let lastErr = null;
      for (const d of list) { try { map.set(d, await this.savePhoto(slug, global.HS_PH.dataToBlob(d))); } catch (e) { lastErr = e; console.warn('[photos] migrate', e); } }
      const n = map.size ? global.HS_PH.replaceIn(config, map) : 0;
      if (!n && lastErr) throw lastErr;
      return n;
    },

    // ——— Гость (публично, без входа) ———
    // Лёгкая шапка отеля (название, языки) — показать сразу, пока грузится полный конфиг. Нет функции на сервере — null.
    async getHotelHead(slug) {
      const { data, error } = await sb.rpc('get_hotel_head', { p_slug: slug });
      if (error) throw error;
      return data;
    },
    async getHotelPublic(slug) {
      const { data, error } = await sb.rpc('get_hotel_public', { p_slug: slug });
      if (error) throw error;
      return data; // JSON без паролей, или null если нет такого отеля
    },
    // Вход гостя: логин+пароль (или из QR) проверяет сервер → {token, room, name}
    async guestLogin(slug, login, pwd) {
      const { data, error, status } = await sb.rpc('guest_login', { p_slug: slug, p_login: login, p_pwd: pwd });
      if (error) { if (status != null && error.status == null) try { error.status = status; } catch (e) {} throw error; } // status: 5xx/0 — сбой сети, не «неверный пароль»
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
    // Firebase (app+messaging compat и firebase-config.js) грузится здесь, лениво — только когда разрешение на уведомления дано.
    // Разрешение браузер спрашивает только по жесту: opts.ask (вызов из обработчика действия пользователя) или активный жест
    // (navigator.userActivation). Без жеста — только если разрешение уже дано раньше; иначе тихо false.
    async initPush(slug, role, opts) {
      try {
        if (!slug) return false;
        if (!('serviceWorker' in navigator) || !window.Notification) return false;
        let perm = Notification.permission;
        if (perm === 'denied') return false;
        if (perm !== 'granted') {
          const gesture = !!(opts && opts.ask) || !!(navigator.userActivation && navigator.userActivation.isActive);
          if (!gesture) return false;
          perm = await Notification.requestPermission();
        }
        if (perm !== 'granted') return false;
        await loadFirebase();
        if (typeof firebase === 'undefined' || !firebase.messaging) return false;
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

  // Сбой сети/сервера (не ответ «неверно»): fetch упал (TypeError, Failed to fetch, NetworkError, ERR_NETWORK_CHANGED…), 5xx, таймаут
  DB.isNetErr = function (e) { if (!e) return false; const st = Number(e.status || e.http || 0);
    if (st >= 500 || st === 0 && e.name === 'TypeError') return true;
    return /failed to fetch|networkerror|network ?error|err_network|err_internet|err_connection|load failed|timeout|timed out|fetch failed|network request failed/i.test(String(e.message || '') + ' ' + String(e.details || '') + ' ' + String(e.name || '')); };
  global.DB = DB;
  readyRes(DB);
  } // boot
})(window);
