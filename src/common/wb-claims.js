// Жалобы правообладателя на Wildberries («Цифровой арбитраж»), 04.12.2026 — просьба Марка
// «на каждого продавца отдельная жалоба, это нужно автоматизировать».
//
// Как устроено на ВБ (справка WB Partners «Цифровой арбитраж», проверено 04.12.2026):
//  • одно обращение — один продавец (продавца ВБ определяет по артикулам); несколько артикулов одного продавца — в одно;
//  • к обращению прикладывается претензия, адресованная ПРОДАВЦУ (не ВБ), подписанная уполномоченным лицом,
//    с печатью или пометкой, что печати нет; электронную подпись ВБ «пока не может распознать» — только графическая
//    (печатаем, подписываем ручкой, сканируем);
//  • у продавца 10 календарных дней на ответ; не ответил — «Просрочено», можно жаловаться дальше;
//    ответ не устроил — «Ответ некорректен», обращение уходит юристам ВБ (до 30 дней).
//
// Здесь — чистые функции (без файлов и сети, покрыты тестами): кого включить, текст претензии и
// приложения с доказательствами (HTML → PDF делает приложение на компьютере), журнал сроков.
// Подпись (06.12.2026, просьба Марка): в документах есть невидимые метки «место для подписи» (`sigSlot`) —
// по ним робот подписи (pc/sign.js, src/common/facsimile.js) ставит факсимиле после проверки документов (этап 4).
// Кнопку «Отправить» на ВБ робот нажимает только в режиме «по-настоящему» (настройка в окне приложения, этап 6).

import { SOURCES_DEFAULT_DIR, baseName } from './sources.js';
import { SLOT_PREFIX } from './facsimile.js';

// Срок ответа продавца, календарных дней.
export const CLAIM_DAYS = 10;

// Данные правообладателя для претензии — заполняет Марк на вкладке «Wildberries» (блок «Жалобы на продавцов ВБ»).
export const DEFAULT_PROFILE = {
  holder: '',      // ФИО или наименование правообладателя (заявителя), например «ИП Иванов Иван Иванович»
  inn: '',
  ogrn: '',        // ОГРН / ОГРНИП
  address: '',
  phone: '',
  email: '',       // обязателен в форме ВБ
  signer: '',      // кто подписывает: ФИО
  position: '',    // должность (для ИП — «Индивидуальный предприниматель»)
  noSeal: true,    // печати нет — в претензии будет «Печать отсутствует» (ВБ просит печать или сведения о её отсутствии)
  object: 'фотографии и инфографику карточек товаров',
  rightDoc: '',    // реквизиты документа о праве: договор с фотографом/дизайнером, акт, свидетельство…
  violation: 'размещении в карточках товаров продавца фотографий и инфографики, исключительное право на которые принадлежит правообладателю, без его согласия',
  demand: 'в течение 10 календарных дней удалить из карточек товаров с указанными артикулами фотографии и инфографику правообладателя и прекратить их использование',
  attachments: 'Документ, подтверждающий исключительное право правообладателя\nФиксация нарушения: фото из карточек продавца рядом с оригиналами, ссылки на карточки\nВыписка из ЕГРИП / ЕГРЮЛ',
  // Папка исходников на компьютере Марка (04.12.2026): робот сам подбирает файл-исходник к каждой копии.
  sourcesDir: SOURCES_DEFAULT_DIR,
};

const LIMITS = { holder: 200, inn: 12, ogrn: 15, address: 300, phone: 30, email: 120, signer: 120, position: 120, object: 300, rightDoc: 600, violation: 800, demand: 800, attachments: 1500, sourcesDir: 500 };

export function normalizeProfile(input = {}) {
  const d = DEFAULT_PROFILE;
  if (!input || typeof input !== 'object') input = {};
  const out = {};
  for (const [k, max] of Object.entries(LIMITS)) out[k] = String(input[k] ?? d[k]).replace(/\r/g, '').trim().slice(0, max);
  out.inn = out.inn.replace(/\D/g, '');
  out.ogrn = out.ogrn.replace(/\D/g, '');
  out.noSeal = input.noSeal === undefined ? d.noSeal : Boolean(input.noSeal);
  // Пустые «шаблонные» поля возвращаем к тексту по умолчанию.
  for (const k of ['object', 'violation', 'demand', 'attachments']) if (!out[k]) out[k] = d[k];
  return out;
}

// Чего не хватает, чтобы претензия была полной (пустые места в PDF останутся линиями — можно дописать ручкой).
export function profileGaps(p) {
  const names = { holder: 'правообладатель', address: 'адрес', email: 'e-mail', signer: 'кто подписывает', rightDoc: 'документ о праве' };
  return Object.entries(names).filter(([k]) => !String(p[k] || '').trim()).map(([, v]) => v);
}

// Ключ продавца в журнале: номер продавца ВБ, без него — название.
export function claimKey(id, name) {
  const i = String(id ?? '').trim();
  return i ? i : `name:${String(name || '').trim().toLowerCase()}`;
}

const isWb = (s) => s?.mp === 'wb' || /^wb/.test(String(s?.sku ?? ''));
const nmOf = (s) => String(s?.nm ?? String(s?.sku ?? '').replace(/^wb/, '')).trim();

// Кого включать в жалобы: только находки ВБ, которые Марк подтвердил «Проверкой глазами» (статус «Копия, жалобы нет»),
// карточка ещё есть, не в архиве. После «Подано» находки получают статус «Жалоба подана» и сюда больше не попадают.
// skip — множество артикулов, которые убрать (свои). Группы — по продавцу, больше копий — выше.
// sourceOf(sku) — исходник, подобранный к находке (pickSource из sources.js), если есть.
export function claimGroups(suspects, skip = new Set(), sourceOf = () => null) {
  const map = new Map();
  const noSeller = [];
  for (const s of Object.values(suspects || {})) {
    if (!isWb(s) || s.status !== 'confirmed' || s.state === 'removed' || s.archived) continue;
    const nm = nmOf(s);
    if (!/^\d{5,12}$/.test(nm) || skip.has(nm)) continue;
    const fromUrl = (String(s.sellerUrl || '').match(/\/seller\/([^/?#]+)/) || [])[1] || '';
    const id = String(s.sellerId ?? '').trim() || fromUrl;
    const name = String(s.seller || '').trim();
    if (!id && !name) { noSeller.push(nm); continue; }
    const key = claimKey(id, name);
    let g = map.get(key);
    if (!g) { g = { key, id, name: name || `продавец ${id}`, items: [] }; map.set(key, g); }
    if (g.items.some((x) => x.nm === nm)) continue;
    g.items.push({
      nm,
      sku: String(s.sku),
      url: s.url || `https://www.wildberries.ru/catalog/${nm}/detail.aspx`,
      title: s.title || '',
      theirs: s.pair?.theirs || s.image || '',
      mine: s.pair?.mine || '',
      mineLabel: s.mineFile || '',
      originalSku: String(s.originalSku || ''),
      originalTitle: s.originalTitle || '',
      photo: Number(s.photoPercent) || 0,
      foundAt: s.foundAt || '',
      source: sourceOf(String(s.sku)) || null,
    });
  }
  const groups = [...map.values()].sort((a, b) => b.items.length - a.items.length || a.name.localeCompare(b.name, 'ru'));
  return { groups, noSeller };
}

// --- Даты ---
export function addDays(day, n) {
  const t = Date.parse(`${day}T00:00:00Z`);
  return new Date(t + n * 86_400_000).toISOString().slice(0, 10);
}
const ru = (day) => (day ? String(day).split('-').reverse().join('.') : '');
const ruLong = (day) => {
  if (!day) return '«___» __________ 20__ г.';
  const [y, m, d] = day.split('-').map(Number);
  const months = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
  return `«${String(d).padStart(2, '0')}» ${months[m - 1]} ${y} г.`;
};

// Имя папки для Windows: без запрещённых знаков, не длиннее 80.
export function safeName(v) {
  return String(v || '').replace(/[<>:"/\\|?*\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 80) || 'продавец';
}
export function folderName(i, g) {
  return safeName(`${String(i + 1).padStart(2, '0')} ${g.name}${g.id ? ` (${g.id})` : ''}`);
}

// --- Документы ---
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Пустое поле — линия, чтобы дописать от руки.
const blank = (v, w = 60) => (String(v || '').trim() ? esc(v) : `<span class="line" style="min-width:${w}mm"></span>`);

const CSS = `
@page { size: A4; margin: 14mm 14mm 14mm 20mm; }
* { box-sizing: border-box; }
body { font: 11.5pt/1.35 "Times New Roman", Times, serif; color: #000; margin: 0; }
.doc { page-break-after: always; }
.doc:last-child { page-break-after: auto; }
.to { margin-left: 50%; margin-bottom: 5mm; }
.to p { margin: 0 0 1mm; text-align: left; }
h1 { font-size: 14pt; text-align: center; margin: 4mm 0 1mm; letter-spacing: 1px; }
h2 { font-size: 12pt; text-align: center; font-weight: normal; margin: 0 0 4mm; }
h3 { font-size: 13pt; margin: 0 0 3mm; }
p { margin: 0 0 2.2mm; text-align: justify; }
.indent { text-indent: 10mm; }
.line { display: inline-block; border-bottom: 1px solid #000; height: 1.1em; vertical-align: bottom; }
.nms { font-family: Consolas, "Courier New", monospace; font-size: 11pt; word-spacing: 2mm; }
ol, ul { margin: 0 0 3mm; padding-left: 8mm; }
.end { page-break-inside: avoid; }
.sign { margin-top: 9mm; display: grid; grid-template-columns: 1fr 1fr; gap: 6mm 10mm; align-items: end; }
.sign-slot { display: block; height: 20mm; color: transparent; text-decoration: none; }
.sign .cap { font-size: 9pt; text-align: center; border-top: 1px solid #000; padding-top: 1mm; }
.seal { margin-top: 4mm; }
.ev { width: 100%; border-collapse: collapse; font-size: 10pt; table-layout: fixed; }
.ev col.n { width: 7mm; } .ev col.a { width: 52mm; } .ev col.p { width: 42mm; } .ev col.s { width: 18mm; }
.ev th, .ev td { border: 1px solid #555; padding: 1.5mm; vertical-align: top; text-align: left; }
.ev tr { page-break-inside: avoid; }
.ev img { width: 38mm; height: 50mm; object-fit: cover; display: block; background: #eee; }
/* с колонкой «Исходник» — уже */
.ev.src col.a { width: 40mm; } .ev.rights col.a { width: 95mm; } .ev.src col.p { width: 34mm; } .ev.src img { width: 31mm; height: 42mm; object-fit: contain; background: #fff; }
.ev .u { word-break: break-all; font-size: 8.5pt; }
.small { font-size: 9.5pt; color: #333; }
/* Претензия — на одном листе (06.12.2026, Марк: «уместить всё на одном листе»): мельче шрифт и отступы, дата рядом с подписью */
.claim { font-size: 10.5pt; line-height: 1.25; }
.claim .to { margin-bottom: 3mm; }
.claim .to p { margin: 0 0 0.6mm; }
.claim h1 { font-size: 13pt; margin: 2mm 0 0; }
.claim h2 { font-size: 11pt; margin: 0 0 2.5mm; }
.claim p { margin: 0 0 1.4mm; }
.claim .nms { font-size: 10pt; word-spacing: 1.2mm; }
.claim ol { margin: 0 0 1.5mm; }
.claim .sign { margin-top: 3mm; gap: 1mm 10mm; }
.claim .sign-slot { height: 16mm; }
.claim .date { align-self: end; padding-bottom: 1mm; }
.claim .seal { margin-top: 2mm; }
/* Права-исходники: фото продавца и элементы из папки «Исходники» товара (06.12.2026) */
.src-block { page-break-inside: avoid; border: 1px solid #555; padding: 3mm; margin: 0 0 4mm; }
.src-block h4 { font-size: 11.5pt; margin: 0 0 1.5mm; }
.src-block figure { margin: 0; }
.src-block figcaption { font-size: 8.5pt; color: #333; margin-top: 0.6mm; line-height: 1.2; }
.src-pair { display: grid; grid-template-columns: 1fr 1fr; gap: 4mm; margin: 2mm 0; }
.src-pair img { width: 100%; height: 62mm; object-fit: contain; background: #fff; border: 1px solid #ccc; display: block; }
.tea-grid { display: grid; grid-template-columns: 52mm 1fr; gap: 4mm; margin: 2mm 0; align-items: start; }
.tea-grid .seller img { width: 100%; height: 70mm; object-fit: contain; background: #fff; border: 1px solid #ccc; display: block; }
.els { display: grid; grid-template-columns: repeat(3, 1fr); gap: 2.5mm; }
.els img { width: 100%; height: 38mm; object-fit: contain; background: #f4f4f4; border: 1px solid #ccc; display: block; }
.icons { display: grid; grid-template-columns: repeat(6, 1fr); gap: 2.5mm; margin: 1.5mm 0 2mm; }
.icons img { width: 100%; height: 22mm; object-fit: contain; background: #8c8c8c; border: 1px solid #ccc; display: block; padding: 1.5mm; box-sizing: border-box; }
`;

// Место для факсимиле: внутренняя ссылка на саму себя. В PDF от Chrome это аннотация с координатами — по ней робот
// подписи находит место на нужной странице. kind — вид документа, g — продавец (метки разных продавцов не совпадают).
export function sigSlot(kind, g) {
  let h = 2166136261;
  for (const ch of String(g?.key || g?.name || '')) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619) >>> 0; }
  const id = `${SLOT_PREFIX}-${kind}-${h.toString(36)}`;
  return `<a class="sign-slot" id="${id}" href="#${id}">&nbsp;</a>`;
}

// Блок подписи внизу приложений (доказательства, права): место для подписи, ФИО и должность.
function signBlock(kind, g, p, lead) {
  return `<div class="end">${lead ? `<p class="small">${lead}</p>` : ''}
  <div class="sign">
    <div>${sigSlot(kind, g)}</div><div><br></div>
    <div class="cap">подпись</div>
    <div class="cap">${p.signer ? esc(p.signer) : 'Ф.И.О.'}${p.position ? `, ${esc(p.position)}` : ''}</div>
  </div></div>`;
}

export function htmlPage(title, body) {
  return `<!DOCTYPE html><html lang="ru"><head><meta charset="utf-8"><title>${esc(title)}</title><style>${CSS}</style></head><body>${body}</body></html>`;
}

// Претензия продавцу по шаблону ВБ («Претензия о нарушении исключительного права»).
// Подпись — пустое место с меткой: робот подписи ставит туда факсимиле (или Марк подписывает ручкой). Дата — день подготовки.
export function claimBody(g, p, day) {
  const nms = g.items.map((x) => x.nm);
  const att = String(p.attachments || '').split('\n').map((x) => x.trim()).filter(Boolean);
  return `<section class="doc claim">
  <div class="to">
    <p>Продавцу на Wildberries:<br><b>${esc(g.name)}</b>${g.id ? `<br>номер продавца на Wildberries: ${esc(g.id)}` : ''}</p>
    <p>от ${blank(p.holder, 70)}</p>
    <p>адрес: ${blank(p.address, 70)}</p>
    <p>телефон: ${blank(p.phone, 35)}, e-mail: ${blank(p.email, 40)}</p>
    <p>ИНН: ${blank(p.inn, 30)}${p.ogrn ? `, ОГРН (ОГРНИП): ${esc(p.ogrn)}` : ''}</p>
  </div>
  <h1>ПРЕТЕНЗИЯ</h1>
  <h2>о нарушении исключительного права</h2>
  <p class="indent">${blank(p.holder, 70)} является обладателем исключительного права на ${esc(p.object)} в соответствии с ${blank(p.rightDoc, 90)}.</p>
  <p class="indent">Нам стало известно о нарушении вами исключительного права, принадлежащего правообладателю, выразившемся в ${esc(p.violation)}.</p>
  <p class="indent">Артикулы карточек товаров на Wildberries, содержащих материалы, нарушающие исключительное право (${nms.length} шт.):</p>
  <p class="nms">${nms.join(' ')}</p>
  <p class="indent">Правовое обоснование заявленных требований: статьи 1229, 1250, 1252, 1255, 1259, 1270, 1301 Гражданского кодекса Российской Федерации — использование объекта авторского права без согласия правообладателя является незаконным и влечёт ответственность, в том числе выплату компенсации.</p>
  <p class="indent">На основании вышеизложенного прошу ${esc(p.demand)}.</p>
  <p>Приложения:</p>
  <ol>${att.map((a) => `<li>${esc(a)}</li>`).join('')}</ol>
  <div class="end">
  <div class="sign">
    <div>${sigSlot('claim', g)}</div><div class="date">${ruLong(day)}</div>
    <div class="cap">подпись</div>
    <div class="cap">${p.signer ? esc(p.signer) : 'Ф.И.О.'}${p.position ? `, ${esc(p.position)}` : ''}</div>
  </div>
  <p class="seal">${p.noSeal ? 'Печать отсутствует.' : 'М.П.'}</p>
  </div>
</section>`;
}

// Приложение «фиксация нарушения»: каждая копия — ссылка, их фото рядом с нашим оригиналом, совпадение.
export function evidenceBody(g, p, day) {
  // Колонка «Исходник» — если к копиям подобраны файлы из папки исходников правообладателя.
  const withSrc = g.items.some((x) => x.source);
  const srcCell = (x) => {
    const s = x.source;
    if (!s) return '<td>—</td>';
    const meta = [s.date ? `создан ${esc(ru(s.date.slice(0, 10)))}${s.date.length > 10 ? ` ${esc(s.date.slice(11))}` : ''}` : '', s.camera ? esc(s.camera) : ''].filter(Boolean).join(', ');
    return `<td>${s.img ? `<img src="${esc(s.img)}" alt="">` : ''}<span class="small">файл «${esc(baseName(s.rel))}»${meta ? `<br>${meta}` : ''}</span></td>`;
  };
  const rows = g.items.map((x, i) => `<tr>
    <td>${i + 1}</td>
    <td><b>${esc(x.nm)}</b><br><span class="u">${esc(x.url)}</span>${x.title ? `<br><span class="small">${esc(x.title.slice(0, 140))}</span>` : ''}${x.foundAt ? `<br><span class="small">обнаружено ${esc(ru(x.foundAt))}</span>` : ''}</td>
    <td>${x.theirs ? `<img src="${esc(x.theirs)}" alt="">` : '—'}<span class="small">в карточке продавца</span></td>
    <td>${x.mine ? `<img src="${esc(x.mine)}" alt="">` : x.mineLabel ? `<span class="small">${esc(x.mineLabel)}</span>` : '—'}<span class="small">оригинал правообладателя${x.originalSku ? ` (${esc(x.originalSku)})` : ''}</span></td>
    ${withSrc ? srcCell(x) : ''}
  </tr>`).join('');
  return `<section class="doc">
  <h3>Приложение к претензии: фиксация нарушения</h3>
  <p class="small">Продавец: <b>${esc(g.name)}</b>${sellerRef(g)}. Правообладатель: ${esc(p.holder || '—')}. Дата фиксации: ${esc(ru(day))}.
  Слева — фото из карточки продавца на Wildberries, справа — оригинал правообладателя${withSrc ? ' и исходный файл из архива правообладателя (дата создания — по данным файла)' : ''}.</p>
  <table class="ev${withSrc ? ' src' : ''}"><colgroup><col class="n"><col class="a"><col class="p"><col class="p">${withSrc ? '<col class="p">' : ''}</colgroup><thead><tr><th>№</th><th>Артикул и ссылка</th><th>Фото продавца</th><th>Оригинал</th>${withSrc ? '<th>Исходник</th>' : ''}</tr></thead><tbody>${rows}</tbody></table>
  ${signBlock('evidence', g, p, `Сведения верны. Правообладатель: ${esc(p.holder || '—')}, ${esc(ru(day))}.`)}
</section>`;
}

// Подтверждение права по исходникам (05.12.2026; переделано 06.12.2026, Марк: «доказательства — элементы исходников: плашки, фото чая,
// карта; процент сходства, SHA-256 и путь к файлу убрать»).
// Главное доказательство авторства — исходные элементы дизайна из рабочей папки товара («<чай>\Исходники»): из них собран макет,
// продавцу их взять неоткуда. Блок — на каждый товар (папку чая), даже если он у продавца в нескольких карточках:
// фото продавца слева, элементы из «Исходников» справа (с датой создания по данным файла), ниже — готовый макет карточки
// из архива правообладателя и его другие версии. Если папки «Исходники» у товара нет — блок по готовому макету (как раньше).
// Плашки (06.12.2026): item.icons [{ rel, date, img }] — файлы папки «Иконки», найденные на подобранном макете.
// item.tea: { name, elements: [{ rel, date, img }] }; item.source: { rel, date, camera, img, modified, versions: [{ rel, date }] }.
// Номер продавца со ссылкой на его витрину ВБ (06.12.2026, Марк: «откуда номер и как проверить?»): номер — поле supplierId
// из ответа поиска ВБ по этому товару; витрина wildberries.ru/seller/<номер> открывается с названием магазина.
export function sellerRef(g) {
  if (!g?.id) return '';
  const id = String(g.id);
  return /^\d+$/.test(id) ? ` (номер продавца ${esc(id)}, витрина: www.wildberries.ru/seller/${esc(id)})` : ` (номер продавца ${esc(id)})`;
}
export function sourceKind(rel, camera) {
  const ext = String(rel || '').split('.').pop().toLowerCase();
  if (ext === 'psd' || ext === 'psb') return 'рабочий файл макета Photoshop (со слоями)';
  if (ext === 'ai' || ext === 'eps') return 'рабочий файл макета Illustrator';
  if (['cr2', 'cr3', 'nef', 'arw', 'dng', 'raf', 'orf', 'rw2'].includes(ext)) return 'исходная фотография с камеры (RAW)';
  if (camera) return 'исходная фотография с камеры';
  return 'файл из рабочего архива макетов';
}
export function rightsBody(g, p, day) {
  const items = g.items.filter((x) => x.source?.rel || x.tea?.elements?.length);
  if (!items.length) return '';
  const date = (d) => (d ? `${esc(ru(String(d).slice(0, 10)))}${String(d).length > 10 ? ` ${esc(String(d).slice(11, 16))}` : ''}` : '');
  // Один товар (папка чая) — один блок; без папки — один готовый макет — один блок.
  const by = new Map();
  for (const x of items) {
    const k = x.tea?.elements?.length ? `tea:${x.tea.name}` : `src:${x.source.rel}`;
    const b = by.get(k) || { tea: x.tea?.elements?.length ? x.tea : null, srcs: new Map(), items: [], icons: new Map() };
    b.items.push(x);
    for (const ic of x.icons || []) if (ic.rel && ic.img && !b.icons.has(ic.rel)) b.icons.set(ic.rel, ic);
    if (x.source?.rel) b.srcs.set(x.source.rel, x.source);
    by.set(k, b);
  }
  const fig = (img, cap, cls = '') => `<figure class="${cls}">${img ? `<img src="${esc(img)}" alt="">` : ''}<figcaption>${cap}</figcaption></figure>`;
  const html = [...by.values()].map((b, i) => {
    const first = b.items.find((x) => x.theirs) || b.items[0];
    const srcs = [...b.srcs.values()];
    const made = srcs.map((s) => {
      const facts = [sourceKind(s.rel, s.camera), s.date ? `создан ${date(s.date)}` : '', s.camera ? `камера ${esc(s.camera)}` : ''].filter(Boolean).join(', ');
      const versions = (s.versions || []).filter((v) => v.rel && v.rel !== s.rel);
      return `«${esc(baseName(s.rel))}» — ${facts}${versions.length ? `; другие версии этого макета: ${versions.map((v) => `«${esc(baseName(v.rel))}»${v.date ? ` (${date(v.date)})` : ''}`).join(', ')}` : ''}`;
    });
    const nms = `Карточки продавца: <b>${b.items.map((x) => esc(x.nm)).join(', ')}</b>.`;
    const icons = [...b.icons.values()];
    const iconsHtml = icons.length ? `<p class="small">Плашки и иконки на этой карточке взяты из папки правообладателя «Иконки» (файлы плашек, которыми оформлены его карточки):</p>
    <div class="icons">${icons.map((e, k) => fig(e.img, `плашка ${k + 1}${e.date ? `, файл от ${date(String(e.date).slice(0, 10))}` : ''}`)).join('')}</div>` : '';
    if (b.tea) {
      return `<div class="src-block">
    <h4>${i + 1}. «${esc(b.tea.name)}» — исходные элементы дизайна правообладателя</h4>
    <p class="small">${nms} Элементы ниже взяты из рабочей папки этого товара в архиве правообладателя («${esc(b.tea.name)}» → «Исходники»):
      из них собран макет карточки, который размещён у продавца.</p>
    <div class="tea-grid">
      ${fig(first.theirs, `фото в карточке продавца, артикул ${esc(first.nm)}`, 'seller')}
      <div class="els">${b.tea.elements.map((e, k) => fig(e.img, `элемент ${k + 1}${e.date ? `, создан ${date(e.date)}` : ''}`)).join('')}</div>
    </div>
    ${iconsHtml}
    ${made.length ? `<p class="small">Готовый макет карточки в архиве правообладателя: ${made.join('; ')}.</p>` : ''}
  </div>`;
    }
    const s = srcs[0];
    return `<div class="src-block">
    <h4>${i + 1}. Готовый макет «${esc(baseName(s.rel))}»</h4>
    <p class="small">${nms} ${made[0]}.</p>
    <div class="src-pair">
      ${fig(s.img, 'исходный файл правообладателя')}
      ${fig(first.theirs, `фото в карточке продавца, артикул ${esc(first.nm)}`)}
    </div>
    ${iconsHtml}
  </div>`;
  }).join('');
  return `<section class="doc">
  <h3>Подтверждение исключительного права: исходные материалы правообладателя</h3>
  <p class="small">Правообладатель: <b>${esc(p.holder || '—')}</b>. Продавец: ${esc(g.name)}${sellerRef(g)}. Дата составления: ${esc(ru(day))}.
  Изображения в карточках продавца созданы правообладателем. Ниже по каждому товару — исходные элементы дизайна и готовые макеты
  из рабочего архива правообладателя с датой создания по данным самих файлов. Оригиналы в полном размере хранятся у правообладателя
  и будут предоставлены по запросу.${p.rightDoc ? ` Право подтверждается также: ${esc(p.rightDoc)}.` : ''}</p>
  ${html}
  ${signBlock('rights', g, p, '')}
</section>`;
}

// Претензия как файл Word (.doc): Word открывает HTML и даёт его исправить, если нужно поменять формулировки.
export function wordDoc(title, body) {
  return `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40"><head><meta charset="utf-8"><title>${esc(title)}</title><style>${CSS}</style></head><body>${body}</body></html>`;
}

// Памятка в папке продавца: что куда загружать в форме ВБ.
export function readmeText(g, p, day) {
  return [
    `Жалоба на продавца «${g.name}»${g.id ? ` (номер продавца ${g.id})` : ''}, подготовлено ${ru(day)}.`,
    `Артикулов: ${g.items.length}.`,
    '',
    'Что дальше (этапы 4–6, окно «Антивор» → вкладка «Wildberries» → «Жалобы на продавцов ВБ»):',
    '4. Проверьте документы этой папки и нажмите «Проверено» у продавца.',
    '5. Робот подписи поставит факсимиле в «претензия-для-подписи.pdf» (станет «претензия-подписана.pdf»),',
    '   «доказательства.pdf» и «права-исходники.pdf». Файл подписи указывается в окне приложения.',
    '   Без факсимиле: распечатайте претензию, подпишите ручкой и положите скан сюда файлом со словом «подпис» в имени.',
    '6. «Отправить подписанные в ВБ» — робот заполнит форму ВБ по каждому продавцу. Отправит сам только в режиме',
    '   «По-настоящему»; в режиме «Пробный прогон» он всё заполнит и остановится перед «Отправить».',
    'Если отправляли без робота — нажмите «Подано» в том же списке, чтобы пошёл отсчёт 10 дней.',
    '',
    'Форма ВБ: https://seller.wildberries.ru/copyright-owner/new-appeal',
    '  Жалоба на нарушение: «Авторских прав – текста, фото, дизайна и пр.»',
    '  Суть жалобы: «Незаконно используются объекты авторского права (фото, инфографика или иное) в карточке товара»',
    `  E-mail: ${p.email || '(укажите)'}`,
    '  Артикулы — из файла «артикулы.txt»',
    '  Документы: подписанная претензия; «доказательства.pdf»; документы на права (папка «Документы на права»); выписка или доверенность (папка «Полномочия»).',
  ].join('\r\n');
}

// --- Журнал жалоб (сроки) ---
// Запись: { key, id, name, nms, folder, preparedAt, checkedAt, signedAt, filledAt, filedAt, deadline, ticket, closedAt, status, history[] }
// status (06.12.2026 — шесть этапов, см. claimStages): prepared — документы готовы, ждут проверки Марка (этап 4);
//         checked — Марк проверил, ждут подписи (этап 5); signed — подписаны факсимиле, ждут отправки (этап 6);
//         filled — робот заполнил форму, ждёт «Отправить»; filed — подано, идёт срок;
//         closed — решено (продавец убрал фото / договорились / юрист ВБ ответил).
export const CLAIM_STATUS = {
  prepared: 'Документы готовы — не проверено',
  checked: 'Проверено — ждёт подписи',
  signed: 'Подписано — ждёт отправки',
  filled: 'Форма заполнена — нажмите «Отправить»',
  filed: 'Подано',
  closed: 'Закрыто',
  cleared: 'Убран из списка',
};

export function markClaim(log, key, action, opt = {}) {
  const day = opt.day;
  const cur = log[key] || { key, id: opt.id || '', name: opt.name || '', nms: [], history: [] };
  const e = { ...cur, history: [...(cur.history || [])] };
  if (opt.name) e.name = opt.name;
  if (opt.id) e.id = opt.id;
  if (Array.isArray(opt.nms) && opt.nms.length) e.nms = [...new Set([...(action === 'prepared' ? [] : e.nms || []), ...opt.nms.map(String)])];
  if (action === 'prepared') {
    // Новая подготовка после закрытой/поданной жалобы — новый круг.
    Object.assign(e, { status: 'prepared', preparedAt: day, folder: opt.folder || '', checkedAt: '', signedAt: '', filledAt: '', filedAt: '', deadline: '', ticket: '', closedAt: '', problem: '', problemAt: '' });
    delete e.clearedFrom; delete e.clearedNms;
    e.history.push({ at: day, text: `Документы подготовлены (${e.nms.length} арт.)` });
  } else if (action === 'checked') {
    // Этап 4: Марк просмотрел документы. Подписывать и отправлять можно только проверенное.
    if (e.status !== 'prepared') throw Object.assign(new Error(`«Проверено» ставится только документам, которые ждут проверки (сейчас: ${CLAIM_STATUS[e.status] || e.status})`), { status: 409 });
    Object.assign(e, { status: 'checked', checkedAt: day, problem: '' });
    e.history.push({ at: day, text: 'Документы проверены' });
  } else if (action === 'rejected') {
    // «Ошибки» (06.12.2026, Марк: «либо всё хорошо, либо есть ошибки»): в документах ошибка. Статус прежний («ждут проверки»), причина видна у продавца,
    // пока документы не подготовят заново.
    if (e.status !== 'prepared' && !(e.status === 'filled' && !e.signedAt)) throw Object.assign(new Error('«Ошибки» ставятся только документам, которые ждут проверки'), { status: 409 });
    const why = String(opt.note || '').trim().slice(0, 300);
    if (!why) throw Object.assign(new Error('Напишите, что не так в документах'), { status: 400 });
    Object.assign(e, { problem: why, problemAt: day });
    e.history.push({ at: day, text: `Ошибки: ${why}` });
  } else if (action === 'unchecked') {
    if (e.status !== 'checked' && e.status !== 'signed') throw Object.assign(new Error('Снять «Проверено» можно только до отправки'), { status: 409 });
    Object.assign(e, { status: 'prepared', checkedAt: '', signedAt: '' });
    e.history.push({ at: day, text: 'Отметка «Проверено» снята — документы снова ждут проверки' });
  } else if (action === 'signed') {
    // Этап 5: робот подписи поставил факсимиле (только после «Проверено»).
    if (e.status !== 'checked') throw Object.assign(new Error('Подписываются только проверенные документы'), { status: 409 });
    Object.assign(e, { status: 'signed', signedAt: day });
    e.history.push({ at: day, text: `Подписано факсимиле${opt.note ? `: ${String(opt.note).slice(0, 200)}` : ''}` });
  } else if (action === 'dry') {
    // Пробный прогон отправки (этап 6): статус не меняется, только запись в истории.
    e.history.push({ at: day, text: `Пробная отправка: форма заполнена, «Отправить» не нажата${opt.note ? ` (${String(opt.note).slice(0, 200)})` : ''}` });
  } else if (action === 'filled') {
    if (e.status !== 'filed' && e.status !== 'closed') e.status = 'filled';
    e.filledAt = day;
    e.history.push({ at: day, text: 'Робот заполнил форму ВБ (без отправки)' });
  } else if (action === 'filed') {
    const d = /^\d{4}-\d{2}-\d{2}$/.test(String(opt.date || '')) ? opt.date : day;
    Object.assign(e, { status: 'filed', filedAt: d, deadline: addDays(d, CLAIM_DAYS), closedAt: '' });
    if (opt.ticket !== undefined) e.ticket = String(opt.ticket).slice(0, 80);
    e.history.push({ at: day, text: `Подано ${ru(d)}${e.ticket ? `, № ${e.ticket}` : ''}; ответ продавца до ${ru(e.deadline)}` });
  } else if (action === 'closed') {
    Object.assign(e, { status: 'closed', closedAt: day });
    e.history.push({ at: day, text: `Закрыто${opt.note ? `: ${String(opt.note).slice(0, 200)}` : ''}` });
  } else if (action === 'reopen') {
    Object.assign(e, { status: e.filedAt ? 'filed' : 'prepared', closedAt: '' });
    e.history.push({ at: day, text: 'Снова открыто' });
  } else {
    throw Object.assign(new Error('Неизвестное действие'), { status: 400 });
  }
  if (opt.note !== undefined && !['closed', 'signed', 'dry', 'rejected'].includes(action)) e.note = String(opt.note).slice(0, 300);
  e.history = e.history.slice(-30);
  return { ...log, [key]: e };
}

// «Начать проверку заново» (23.12.2026, Марк): снять у всех «Проверено», «Подписано» и «Ошибки» — все снова ждут проверки на этапе 4.
// Документы остаются. Не трогаем поданные и закрытые жалобы и «Форма заполнена»: её могли уже отправить вручную.
export const isResettable = (e) => ['checked', 'signed'].includes(e?.status) || (e?.status === 'prepared' && Boolean(e.problem));
export function resetChecks(log, day) {
  const next = { ...log }; let count = 0;
  for (const [key, e] of Object.entries(log || {})) {
    if (!isResettable(e)) continue;
    count++;
    next[key] = { ...e, status: 'prepared', checkedAt: '', signedAt: '', problem: '', problemAt: '',
      history: [...(e.history || []), { at: day, text: 'Проверка начата заново — документы снова ждут проверки' }].slice(-30) };
  }
  return { log: next, count };
}

// «Очистить раздел» (23.12.2026, Марк: «мне нужно очистить раздел 4, а я не могу»): продавцы уходят из списка этапа 4 или 5.
// Ничего не удаляется: документы остаются на компьютере, прежний статус — в clearedFrom, вернуть можно restoreCleared.
// Обратно продавец приходит сам, если его документы подготовили заново или у него нашлись новые копии (артикул не из clearedNms).
// ready — продавцы с подтверждёнными копиями (claimGroups().groups): без документов они тоже стоят на этапе 4.
const hasNew = (e, g) => { const known = e.status === 'cleared' ? e.clearedNms || [] : e.nms || []; return (g.items || []).some((x) => !known.includes(x.nm)); };
export function clearStage(log, stage, day, ready = []) {
  const next = { ...log }; const groups = new Map(ready.map((g) => [g.key, g])); let count = 0;
  const put = (e, from) => {
    count++;
    const nms = (groups.get(e.key)?.items || []).map((x) => x.nm);
    next[e.key] = { ...e, status: 'cleared', clearedFrom: from, clearedNms: [...new Set([...(e.nms || []), ...(e.clearedNms || []), ...nms])],
      history: [...(e.history || []), { at: day, text: `Убран из списка (раздел ${stage === 'sign' ? 5 : 4} очищен)` }].slice(-30) };
  };
  for (const e of Object.values(log || {})) {
    if (stage === 'sign' ? e.status === 'checked' : e.status === 'prepared' || (e.status === 'filled' && !e.signedAt)) put(e, e.status);
    else if (stage === 'prepare' && e.status === 'cleared' && groups.has(e.key) && hasNew(e, groups.get(e.key))) put(e, e.clearedFrom);
  }
  if (stage === 'prepare') for (const g of ready) if (!next[g.key]) put({ key: g.key, id: g.id || '', name: g.name || '', nms: [], history: [] }, '');
  return { log: next, count };
}
export function restoreCleared(log, day) {
  const next = { ...log }; let count = 0;
  for (const [key, e] of Object.entries(log || {})) {
    if (e.status !== 'cleared') continue;
    count++;
    if (!e.clearedFrom) { delete next[key]; continue; } // документов ещё не было — снова «Документы не готовы»
    const { clearedFrom, clearedNms, ...rest } = e;
    next[key] = { ...rest, status: clearedFrom, history: [...(e.history || []), { at: day, text: 'Возвращён в список' }].slice(-30) };
  }
  return { log: next, count };
}

// Строки для таблицы на странице: сколько дней осталось, просрочено ли. Сначала то, что требует действия.
export function claimRows(log, today) {
  const order = { overdue: 0, filled: 1, signed: 2, checked: 3, prepared: 4, filed: 5, closed: 6 };
  return Object.values(log || {}).map((e) => {
    let left = null; let phase = e.status;
    if (e.status === 'filed' && e.deadline) {
      left = Math.round((Date.parse(e.deadline) - Date.parse(today)) / 86_400_000);
      if (left < 0) phase = 'overdue';
    }
    const hint = phase === 'overdue'
      ? 'Срок ответа прошёл. Если продавец не ответил или ответ не устроил — в кабинете ВБ («Исходящие») нажмите «Ответ некорректен»: обращение уйдёт юристам ВБ (до 30 дней).'
      : phase === 'filed' ? `Продавец должен ответить до ${ru(e.deadline)}${left === 0 ? ' (сегодня)' : ` — осталось ${left} дн.`}`
        : phase === 'filled' ? (e.signedAt ? 'Робот заполнил форму. Проверьте и нажмите «Отправить» в окне ВБ, затем — «Подано».'
          : 'Документы сделаны старой версией (до 06.12.2026), в них нет места для подписи — подготовьте их заново, затем проверьте.')
          : phase === 'prepared' ? '«Открыть и проверить»: просмотрите документы и нажмите «Проверено ✓» или «Ошибки».'
            : phase === 'checked' ? 'Этап 5: робот подписи поставит факсимиле (файл подписи — этап 1) — или «Подписать».'
              : phase === 'signed' ? 'Этап 6: «Отправить подписанные в ВБ» — робот заполнит форму и отправит (или пробный прогон, по настройке).'
            : '';
    return { ...e, phase, left, hint, statusText: phase === 'overdue' ? 'Срок ответа прошёл' : CLAIM_STATUS[e.status] || e.status };
  }).sort((a, b) => (order[a.phase] ?? 9) - (order[b.phase] ?? 9) || String(a.deadline || a.preparedAt || '').localeCompare(String(b.deadline || b.preparedAt || '')));
}

// --- Форма ВБ: что выбирать (тексты пунктов — как в форме 04.12.2026) ---
export const WB_FORM = {
  url: 'https://seller.wildberries.ru/copyright-owner/new-appeal',
  type: 'Авторских прав',
  essence: 'Незаконно используются объекты авторского права',
  holder: 'Я правообладатель',
  // Кнопки, которые робот не нажимает никогда (отправку делает Марк сам).
  forbidden: /отправить|подать обращение|отправка/i,
};

// Какой файл в какое поле «Документы» формы ВБ (по подписи рядом с полем). null — непонятно, робот не трогает.
export function docSlot(label) {
  const t = String(label || '').toLowerCase();
  if (/доверенн|полномоч|выписк|егрю|егрип/.test(t)) return 'authority';
  if (/претенз|жалоб|письм/.test(t)) return 'claim';
  if (/фиксац|нарушени|скриншот|закупк/.test(t)) return 'evidence';
  if (/прав|свидетельств|договор|лиценз|патент/.test(t)) return 'rights';
  return null;
}

// --- Статистика по продавцам и артикулам (04.12.2026, просьба Марка «вести статистику: найдено, жалоба подана,
// удалено или нет, статус») ---
// log — журнал жалоб, suspects — все находки. По каждому продавцу журнала — каждый артикул с текущим состоянием.
export function claimStats(log, suspects) {
  const stateText = (s) => (!s ? 'нет в списке находок' : s.state === 'removed' ? 'удалена / фото заменили' : 'карточка на месте');
  return Object.values(log || {}).filter((e) => !(e.status === 'cleared' && !e.clearedFrom)).map((e) => {
    const skus = (e.nms || []).map((nm) => {
      const s = suspects?.[`wb${nm}`];
      return {
        nm, foundAt: s?.foundAt || '', complaintDate: s?.complaintDate || '', ticket: s?.ticket || '',
        removed: s?.state === 'removed', removedAt: s?.removedAt || '', lastCheckAt: s?.lastCheckAt || '', stateText: stateText(s),
      };
    });
    return {
      key: e.key, id: e.id || '', name: e.name, status: e.status, preparedAt: e.preparedAt || '', filedAt: e.filedAt || '',
      deadline: e.deadline || '', closedAt: e.closedAt || '', total: skus.length, removed: skus.filter((x) => x.removed).length, skus,
    };
  });
}

// Та же статистика таблицей для Excel (CSV с «;», UTF-8 с BOM — как «Скачать список (Excel)»).
export function statsCsv(stats) {
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [['Продавец', 'Номер продавца', 'Статус жалобы', 'Документы готовы', 'Подано', 'Ответ до', 'Закрыто', 'Артикул', 'Найдена', 'Состояние карточки', 'Удалена', 'Последняя проверка'].map(q).join(';')];
  for (const r of stats) for (const x of r.skus) {
    lines.push([r.name, r.id, CLAIM_STATUS[r.status] || r.status, ru(r.preparedAt), ru(r.filedAt), ru(r.deadline), ru(r.closedAt), x.nm, ru(x.foundAt), x.stateText, ru(x.removedAt), ru(x.lastCheckAt)].map(q).join(';'));
  }
  return `﻿${lines.join('\r\n')}\r\n`;
}

// Кого перепроверять «по известным» (сценарий «перепроверить уже найденное», без нового поиска):
// находки ВБ с поданной жалобой или подтверждённые, карточка ещё на месте. Сначала давно не проверенные.
export function recheckTargets(suspects, { onlyComplained = false } = {}) {
  return Object.values(suspects || {})
    .filter((s) => isWb(s) && s.state !== 'removed' && !s.archived && (s.status === 'complained' || (!onlyComplained && s.status === 'confirmed')))
    .sort((a, b) => String(a.lastCheckAt || '').localeCompare(String(b.lastCheckAt || '')))
    .map((s) => ({ sku: String(s.sku), nm: nmOf(s), url: s.url || `https://www.wildberries.ru/catalog/${nmOf(s)}/detail.aspx` }));
}

// --- Шесть этапов «Антивора» на ВБ (06.12.2026, просьба Марка; порядок уточнён в тот же день: «каждый этап — своя плашка») ---
// 1 настройка → 2 поиск копий → 3 ручной контроль (Y/N) → 4 документы и их проверка (окно просмотра, «Проверено ✓» / «Ошибки»)
// → 5 подпись факсимиле → 6 отправка в форму ВБ.
// Для плашек этапов на странице: сколько на каждом этапе ждёт и короткая строка состояния. suspects — все находки, log — журнал жалоб,
// ready — продавцы, готовые к документам (claimGroups().groups), gaps — незаполненные поля претензии (profileGaps).
export const STAGES = [
  { n: 1, id: 'setup', title: 'Настройка' },
  { n: 2, id: 'search', title: 'Поиск копий' },
  { n: 3, id: 'review', title: 'Ручной контроль (Y / N)' },
  { n: 4, id: 'prepare', title: 'Документы и проверка' },
  { n: 5, id: 'sign', title: 'Подпись' },
  { n: 6, id: 'send', title: 'Отправка в ВБ' },
];
export function claimStages(suspects, log, ready = [], gaps = []) {
  const wb = Object.values(suspects || {}).filter((s) => isWb(s) && !s.archived);
  const entries = Object.values(log || {});
  const by = (st) => entries.filter((e) => e.status === st).length;
  // Продавцы, у которых документы ещё не готовили или находки добавились после подготовки.
  const fresh = ready.filter((g) => {
    const e = log?.[g.key];
    return !e || e.status === 'closed' || (e.status !== 'filed' && hasNew(e, g));
  });
  // «Форма заполнена» без подписи — документы старой версии (до 06.12.2026): их надо подготовить заново (этап 4 покажет).
  const oldFilled = entries.filter((e) => e.status === 'filled' && !e.signedAt).length;
  const wait = {
    setup: gaps.length,
    search: 0,
    review: wb.filter((s) => s.status === 'new' && s.state !== 'removed').length,
    prepare: fresh.length + by('prepared') + oldFilled,
    sign: by('checked'),
    send: by('signed') + by('filled') - oldFilled,
  };
  const info = {
    setup: gaps.length ? `не заполнено: ${gaps.join(', ')}` : 'данные для претензии заполнены',
    search: `найдено копий: ${wb.length}`,
    review: `подтверждено: ${wb.filter((s) => s.status === 'confirmed' || s.status === 'complained').length}`,
    prepare: `подготовить: ${fresh.length}, проверить: ${by('prepared') + oldFilled}`,
    sign: `ждут подписи: ${by('checked')}`,
    send: `отправить: ${wait.send}, подано: ${by('filed') + by('closed')}`,
  };
  return STAGES.map((x) => ({ ...x, wait: wait[x.id], info: info[x.id] }));
}
