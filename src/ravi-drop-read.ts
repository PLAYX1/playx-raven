/**
 * 라비에게 던진 글에서 상품 칸을 읽는다(01-02 대표 「그냥 첨부하거나 입력 던져놔도 알아서」).
 *
 * 🔴 전부 기기 안에서 글자만 본다. AI 를 부르지 않는다 — 키가 없어도 되고, 지어낸 값이 들어갈 수 없다.
 * 🔴 헷갈리면 비워 둔다. 틀린 값으로 올라가는 것보다 한 번 묻는 편이 낫다(값이 둘, 수량이 둘, 지난 날짜).
 */
export type InfoKey = "origin" | "amount" | "maker" | "storage" | "expiry" | "ship";
export type Words = { name?: string; price?: string; currency?: string; max?: string; min?: string; deadline?: string; pickup?: string; info: Partial<Record<InfoKey, string>>; /** 적혀 있지만 못 믿을 칸(지난 날짜·없는 날짜·둘 이상) — 저절로 채우지 말고 묻는다. */ unsure?: Asked[]; /** 「까지·마감」 없이 날짜만 적힌 것. 마감으로 넘겨짚지 않는다 — 날짜를 물은 답일 때만 쓴다. */ day?: string };
export type Asked = "name" | "price" | "max" | "ship" | "deadline" | "pickup";

const DAY = 86_400_000;
const utc = (s: string) => { const [y, m, d] = s.split("-").map(Number); return Date.UTC(y, m - 1, d); };
const ymd = (n: number) => new Date(n).toISOString().slice(0, 10);
const plus = (s: string, n: number) => ymd(utc(s) + n * DAY);
const num = (s: string) => s.replace(/,/g, "");

// ── 날짜 ──
const WEEK = "일월화수목금토";
type Found = { at: number; len: number; day: string };
/** 글 속 날짜. 못 읽거나 이미 지난 날이면 day 는 "". */
function daysIn(text: string, today: string): Found[] {
  const out: Found[] = [], dow = new Date(utc(today)).getUTCDay(), now = utc(today);
  const put = (m: RegExpMatchArray, day: string) => {
    const at = m.index!; if (out.some((f) => at < f.at + f.len && f.at < at + m[0].length)) return;
    out.push({ at, len: m[0].length, day: day && day >= today ? day : "" });
  };
  const real = (y: number, mo: number, d: number) => { const v = Date.UTC(y, mo - 1, d), x = new Date(v); return x.getUTCMonth() === mo - 1 && x.getUTCDate() === d ? v : NaN; };
  // 해가 없으면 가까운 앞날. 지난 지 반년이 안 됐으면 잘못 적은 것으로 보고 비워 둔다(1월 2일에 「1월 1일」을 내년으로 읽지 않는다).
  const near = (mo: number, d: number) => { const y = new Date(now).getUTCFullYear(), v = real(y, mo, d); return Number.isNaN(v) ? "" : v >= now ? ymd(v) : now - v > 180 * DAY && !Number.isNaN(real(y + 1, mo, d)) ? ymd(real(y + 1, mo, d)) : ""; };
  for (const m of text.matchAll(/(20\d\d)\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})일?/g)) { const v = real(+m[1], +m[2], +m[3]); put(m, Number.isNaN(v) ? "" : ymd(v)); }
  for (const m of text.matchAll(/(\d{1,2})\s*월\s*(\d{1,2})\s*일/g)) put(m, near(+m[1], +m[2]));
  // 「15일까지」「다음 달 5일」「이번 달 말까지」. 이번 달의 그날이 지났으면 비워 두고 묻는다.
  const at = new Date(now), month = (n: number, d: number) => { const first = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + n, 1)); if (!d) return ymd(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)); const v = real(first.getUTCFullYear(), first.getUTCMonth() + 1, d); return Number.isNaN(v) ? "" : ymd(v); };
  for (const m of text.matchAll(/(이번|다음)\s*달\s*(?:(\d{1,2})\s*일|말일?)|(?:월말|말일)(?=\s*까지)/g)) put(m, month(m[1] === "다음" ? 1 : 0, +(m[2] || 0)));
  for (const m of text.matchAll(/(?<![\d월달]\s*)(\d{1,2})\s*일(?=\s*(?:까지|마감))/g)) put(m, month(0, +m[1]));
  for (const m of text.matchAll(/(?<![\d./])(1[0-2]|0?[1-9])\/(3[01]|[12]\d|0?[1-9])(?![\d/])(?!\s*(?:마리|쪽|컵|모|인분|개|박스|상자|판|통|포기|크기|사이즈|등분))/g)) put(m, near(+m[1], +m[2]));
  for (const m of text.matchAll(/(이번\s*주|다음\s*주|담주|이번|다음)?\s*([일월화수목금토])요일/g)) {
    const want = WEEK.indexOf(m[2]), week = (m[1] || "").replace(/\s/g, ""), mon = (dow + 6) % 7, to = (want + 6) % 7;
    put(m, /^다음|담주/.test(week) ? plus(today, 7 - mon + to) : week === "이번주" ? plus(today, to - mon) : plus(today, (to - mon + 7) % 7));
  }
  for (const m of text.matchAll(/(\d{1,2})\s*일\s*(?:뒤|후|동안)|일주일(?:\s*(?:뒤|후|동안))?|보름(?:\s*(?:뒤|후|동안))?/g)) put(m, plus(today, m[1] ? +m[1] : m[0].startsWith("보름") ? 15 : 7));
  for (const m of text.matchAll(/오늘|내일모레|모레|글피|내일/g)) put(m, plus(today, { 오늘: 0, 내일: 1, 모레: 2, 내일모레: 2, 글피: 3 }[m[0]]!));
  for (const m of text.matchAll(/\bby\s+(mon|tues|wednes|thurs|fri|satur|sun)day\b/gi)) { const w = ["sun", "mon", "tues", "wednes", "thurs", "fri", "satur"].indexOf(m[1].toLowerCase()); put(m, plus(today, (w - dow + 7) % 7)); }
  return out.sort((a, b) => a.at - b.at);
}

// ── 돈 ──
const CUR: [RegExp, string][] = [[/^(원|₩|KRW)$/i, "KRW"], [/^(RVN|레이븐코인|레이븐)$/i, "RVN"], [/^(달러|\$|USD)$/i, "USD"], [/^(엔|円|¥|JPY)$/i, "JPY"], [/^(유로|€|EUR)$/i, "EUR"]];
const curOf = (s: string) => CUR.find(([re]) => re.test(s))?.[1] ?? "";
type Money = { at: number; len: number; value: string; cur: string };
function moneyIn(text: string): Money[] {
  const out: Money[] = [];
  const put = (m: RegExpMatchArray, v: number, cur: string) => { if (v > 0 && Number.isFinite(v) && !out.some((x) => m.index! < x.at + x.len && x.at < m.index! + m[0].length)) out.push({ at: m.index!, len: m[0].length, value: String(Number(v.toFixed(8))), cur }); };
  /** 「29.000원」은 29,000원이다. 원·엔의 그 밖의 소수와 「1.500 유로」는 어느 쪽인지 몰라 읽지 않는다. */
  const read = (s: string, cur: string) => { const v = num(s); if (!v.includes(".") || cur === "RVN") return Number(v); if (cur === "KRW" || cur === "JPY") return /^\d{1,3}(?:\.\d{3})+$/.test(v) ? Number(v.replace(/\./g, "")) : 0; return /\.\d{3}$/.test(v) ? 0 : Number(v); };
  // 「3만 명」「1만 개」는 돈이 아니다.
  for (const m of text.matchAll(/(\d[\d,]*(?:\.\d+)?)\s*만(?!\s*(?:명|번|회|시간|보|년|평|km|개|상자|박스|병|봉|장|마리|포기|권|벌|켤레|자루|통|팩|포|송이|판|단|묶음|세트|인))\s*(?:(\d+)\s*천\s*)?(?:(\d{1,4})\s*)?(원|엔)?/g)) put(m, Number(num(m[1])) * 10_000 + Number(m[2] || 0) * 1000 + Number(m[3] || 0), curOf(m[4] || "원"));
  for (const m of text.matchAll(/(?<![\d가-힣.])만\s*(?:(\d+)\s*천\s*)?원/g)) put(m, 10_000 + Number(m[1] || 0) * 1000, "KRW");
  for (const m of text.matchAll(/(\d+)\s*천\s*(?:(\d{1,3})\s*)?(원|엔)/g)) put(m, Number(m[1]) * 1000 + Number(m[2] || 0), curOf(m[3]));
  for (const m of text.matchAll(/([₩$¥€])\s*(\d[\d,]*(?:\.\d+)?)/g)) put(m, read(m[2], curOf(m[1])), curOf(m[1]));
  for (const m of text.matchAll(/(\d[\d,]*(?:\.\d+)*)\s*(원|KRW|RVN|레이븐코인|레이븐|달러|USD|엔|円|JPY|유로|EUR)(?![a-z])/gi)) put(m, read(m[1], curOf(m[2])), curOf(m[2]));
  return out.sort((a, b) => a.at - b.at);
}

// ── 수량 ──
const UNIT = "개|상자|박스|병|봉지|봉|장|마리|포기|권|벌|켤레|자루|통|팩|포대|포|송이|판|단|묶음|세트|boxes|box|pcs|pieces|bottles|packs";
const COUNT = new RegExp(`(?<![\\d/])(\\d[\\d,]*)\\s*(${UNIT})(?!\\s*(?:입|들이|짜리|세트|묶음|이상|씩)|[a-z])`, "gi");

const LABEL: [InfoKey, RegExp][] = [
  ["origin", /(?:원산지|산지)\s*[:：은는]?\s*(.+)/], ["maker", /(?:만든\s*(?:곳|사람)|제조사|제조원|생산자)\s*[:：은는]?\s*(.+)/],
  ["storage", /(?:보관\s*(?:방법|법)?)\s*[:：은는]?\s*(.+)/], ["expiry", /(?:소비\s*기한|유통\s*기한)\s*[:：은는]?\s*(.+)/], ["amount", /(?:용량|중량|크기)\s*[:：은는]?\s*(.+)/],
];
const SHIP = /(?:택배비|배송비|배송료|택배)/;
const FREE = /무료\s*배송|무배|(?:택배비|배송비|배송료)\s*(?:는|은)?\s*[:：]?\s*(?:무료|없|포함|가격에|공짜|0\s*원)/;
/** 「5만원 이상 무료배송」「무료 아니야」「포함 안 돼」「택배비 별도」 — 얼마인지는 적혀 있지 않다. 손님에게 공짜라고 약속하면 안 된다. */
const SHIP_IF = /(?:\d[\d,.]*\s*(?:만|천)?\s*(?:원|개|상자|박스)?\s*이상\S*\s*(?:구매|주문|사면)?\S*\s*)(?:무료\s*배송|무배|(?:택배비|배송비|배송료|택배)\s*\S*\s*무료|무료)\S*/;
const SHIP_NOT = /(?:(?:택배비|배송비|배송료|택배|배송)\s*(?:는|은|가|이)?\s*)?(?:(?:무료|공짜|포함)\S*\s*(?:이|가|은|는)?\s*(?:안|아니|않|못)\S*(?:\s*(?:돼|되|됨|해|함|했)\S*)?|안\s*포함\S*|미포함|불포함|별도|제외)/;
/** 「25,000~29,000원」「10~20상자」 — 어느 쪽인지 몰라 읽지 않는다. */
const RANGE = new RegExp(`\\d[\\d,.]*\\s*(?:만|천)?\\s*(원|RVN|${UNIT})?\\s*(?:[~∼〜–]|에서|-(?=\\s*\\d))\\s*\\d[\\d,.]*\\s*(?:만|천)?\\s*(원|엔|RVN|달러|유로|USD|EUR|JPY|${UNIT})`, "gi");
/** 상품 이름이 아닌 말. 낱말째로만 지운다. */
const FILL = /^(?:공동구매(?:로|에|를)?|공구(?:로|에)?|올려\S*|올릴\S*|올리\S*|팔아\S*|팔고|팔래\S*|팔게\S*|팔\s*거\S*|팝니다|판매\S*|해\s*줘\S*|해\s*주세요|줘|주세요|부탁\S*|싶어\S*|가격\S*|값\S*|수량\S*|한정|선착순|총|모두|전부|딱|개당|한|에|을|를|은|는|이|가|로|까지\S*|마감\S*|부터|동안|받(?:는|을)\s*날\S*|받는|날은?|발송\S*|도착\S*|수령\S*|택배\S*|배송\S*|포함\S*|무료\S*|착불\S*|별도\S*|제외|도서산간\S*|도서|산간|있어요?|있습니다|남았어요?|최소|이상|모이면\S*|진행\S*|상품|이름|이름은|이거|이것|사진\S*|라비\S*|sell|for|by|each|please)$/i;
const batchim = (c: string) => { const k = c.charCodeAt(0) - 0xac00; return k >= 0 && k < 11172 ? k % 28 > 0 : null; };
/** 「5kg를」「꿀사과는」 끝의 토씨. 이름의 일부(가을·노을)는 건드리지 않는다. */
function noJosa(s: string): string {
  const m = /^(.+?)(을|를|은|는)$/.exec(s); if (!m) return s;
  const last = m[1].slice(-1), b = batchim(last);
  return b === null ? (/[A-Za-z0-9]/.test(last) ? m[1] : s) : m[1].length > 1 && b === (m[2] === "을" || m[2] === "은") ? m[1] : s;
}
const wipe = (s: string, at: number, len: number) => s.slice(0, at) + " ".repeat(len) + s.slice(at + len);
const tidy = (s: string) => s.replace(/[“”"'「」『』]/g, " ").split(/\s+/).filter(Boolean);

/** 글 하나를 칸으로. 못 읽은 칸은 없다. */
export function readWords(raw: string, today: string): Words {
  const out: Words = { info: {} }; let shipUnknown = false, priceUnknown = false, maxUnknown = false, dueUnknown = false;
  // 숫자만 길게 이어진 글은 읽는 데 끝없이 걸린다. 상품 글에는 그런 숫자가 없다.
  raw = raw.slice(0, 4000).replace(/\d{16,}/g, " ");
  // 쉼표·줄·가운뎃점으로 나눈다. 숫자 사이 쉼표(29,000)는 나누지 않는다.
  const parts = raw.replace(/\r/g, "").split(/\n|[;·|]|,(?!\d{3}(?!\d))|(?<!\d),/).map((s) => s.trim()).filter(Boolean);
  const names: string[] = [], price: Money[] = [], counts: { n: string; strong: boolean }[] = [], days: { day: string; kind: "deadline" | "pickup" | "" }[] = [];
  for (const part of parts) {
    let s = part;
    const label = LABEL.find(([, re]) => re.test(s));
    if (label) {
      const m = label[1].exec(s)!, v = m[1].trim();
      // 「원산지 청송 29,000원 20상자」처럼 한 줄에 다 적었으면 값·수량 앞까지만.
      const stop = Math.min(...[moneyIn(v)[0]?.at, [...v.matchAll(COUNT)][0]?.index, label[0] === "expiry" ? undefined : daysIn(v, today)[0]?.at].filter((x): x is number => x !== undefined && x > 0), v.length);
      const value = v.slice(0, stop).trim().replace(/(?:이에요|예요|입니다|이야)$/, "").trim().slice(0, 80);
      if (value) out.info[label[0]] = value;
      s = `${s.slice(0, m.index)} ${v.slice(stop)}`;
    }
    // 「택배비 별도 4천원」은 얼마인지 적혀 있다. 「무료배송 도서산간 제외」는 공짜라고만 적으면 틀린다.
    const apart = /별도\s*\S{0,3}?\s*[₩\d]/.test(s), but = /(?:무료|무배)[\s\S]*제외/.test(s);
    for (const re of apart ? [SHIP_IF] : [SHIP_IF, SHIP_NOT]) { const m = SHIP.test(s) || /배송|무배|포함|무료/.test(s) ? re.exec(s) : null; if (m) { shipUnknown = true; s = wipe(s, m.index, m[0].length); } }
    if (but) { shipUnknown = true; s = s.replace(FREE, (x) => " ".repeat(x.length)); }
    const free = FREE.exec(s);
    if (free) { out.info.ship = "가격에 포함"; s = wipe(s, free.index, free[0].length); }
    else if (SHIP.test(s)) {
      const k = SHIP.exec(s)!, m = moneyIn(s).find((x) => x.at >= k.index && x.at - (k.index + k[0].length) < 8);
      if (m) { out.info.ship = `${/착불|받을\s*때/.test(s) ? "받을 때 " : ""}${say(m)}`; s = wipe(wipe(s, m.at, m.len), k.index, k[0].length); }
      else if (/착불/.test(s)) { out.info.ship = "받을 때 내요(착불)"; s = s.replace(/착불/, "  "); }
    }
    for (const f of daysIn(s, today)) {
      const after = s.slice(f.at + f.len, f.at + f.len + 9), before = s.slice(Math.max(0, f.at - 9), f.at);
      // 「오늘 딴 딸기」「금요일에 수확한 배추」는 파는 날이 아니라 상품 이야기다. 이름에 그대로 둔다.
      if (/^\s*(?:에\s*)?(?:딴|따온|수확|캔|잡은|만든|구운|짠|뽑은|낳은|담근|찐|볶은|아침|새벽|막\s|갓\s|들어온|도착한|입고)/.test(after)) continue;
      const kind = /^\s*(?:까지|마감|동안)/.test(after) || /동안$/.test(s.slice(f.at, f.at + f.len)) || /마감\S*\s*$/.test(before) || /\bby/i.test(s.slice(f.at, f.at + 3)) ? "deadline" : /^\s*(?:에\s*)?(?:받|발송|보내|배송|도착|수령)/.test(after) || /(?:받는\s*날\S*|발송\S*|배송\S*|도착\S*|수령\S*)\s*$/.test(before) ? "pickup" : "";
      days.push({ day: f.day, kind }); s = wipe(s, f.at, f.len);
    }
    for (const m of [...s.matchAll(RANGE)]) { if (/원|엔|RVN|달러|유로|USD|EUR|JPY/i.test(m[2])) priceUnknown = true; else maxUnknown = true; s = wipe(s, m.index!, m[0].length); }
    // 「10개에 3만원」은 한 개 값이 아니다. 「1개에 3만원」은 맞다.
    const bundle = new RegExp(`(\\d[\\d,]*)\\s*(?:${UNIT})\\s*에\\s*(?=[₩$¥€\\d])`, "i").exec(s);
    if (bundle) { const m = moneyIn(s).find((x) => x.at >= bundle.index + bundle[0].length && x.at < bundle.index + bundle[0].length + 3); if (m && Number(num(bundle[1])) > 1) { priceUnknown = true; s = wipe(s, m.at, m.len); } s = wipe(s, bundle.index, bundle[0].length); }
    for (const m of moneyIn(s)) { price.push(m); s = wipe(s, m.at, m.len); }
    const min = /(?:최소|적어도)\s*(\d[\d,]*)\s*(?:개|상자|박스|병|명|분)?(?:\s*(?:이상|모이면))*|(\d[\d,]*)\s*(?:개|상자|박스|병|명|분)(?:가|이)?\s*(?:이상\s*)?모이면/.exec(s);
    if (min) { out.min = String(Number(num(min[1] || min[2]))); s = wipe(s, min.index, min[0].length); }
    for (const m of [...s.matchAll(new RegExp(`(\\d+)\\s*만\\s*(?:${UNIT})(?![a-z])`, "gi"))]) { counts.push({ n: String(Number(m[1]) * 10_000), strong: false }); s = wipe(s, m.index!, m[0].length); }
    for (const m of [...s.matchAll(COUNT)]) {
      if (/^(?:입|세트)/.test(s.slice(m.index! + m[0].length))) continue;
      counts.push({ n: String(Number(num(m[1]))), strong: /(?:총|모두|전부|딱|수량\S*)\s*$/.test(s.slice(0, m.index)) || /^\s*(?:한정|선착순|까지|만)/.test(s.slice(m.index! + m[0].length)) });
      s = wipe(s, m.index!, m[0].length);
    }
    // 못 읽은 「…까지」는 마감을 적은 것이다. 이름에 붙이지 않고 묻는다.
    if (/\S*까지/.test(s)) { const lost = !days.length && !counts.length; if (lost) dueUnknown = true; s = s.replace(lost ? /(?:\S+\s+)까지\S*|\S*까지\S*/ : /\S*까지\S*/, " "); }
    const called = /^\s*(?:상품\s*)?이름\s*(?:은|는|[:：])?\s*(.+)$/.exec(s), words = tidy(called ? called[1] : s).filter((w) => !FILL.test(w));
    const name = words.map((w, i) => (i === words.length - 1 ? noJosa(w) : w)).join(" ").replace(/^[\s.!~\-:：]+|[\s.!~\-:：]+$/g, "");
    if (/[가-힣A-Za-z0-9ぁ-んァ-ン一-龥]/.test(name)) called ? names.unshift(name) : names.push(name);
  }
  if (names[0] && names[0].length <= 60) out.name = names[0];
  const kinds = new Map(price.map((m) => [`${m.value} ${m.cur}`, m]));
  if (kinds.size === 1 && !priceUnknown) { out.price = price[0].value; out.currency = price[0].cur; }
  const strong = counts.filter((c) => c.strong), pick = strong.length ? strong : counts;
  if (new Set(pick.map((c) => c.n)).size === 1 && Number(pick[0].n) > 0 && !maxUnknown) out.max = pick[0].n;
  const due = days.filter((d) => d.kind === "deadline"), got = days.filter((d) => d.kind === "pickup"), bare = days.filter((d) => !d.kind);
  if (due.length === 1) { if (due[0].day) out.deadline = due[0].day; } else if (!due.length && !got.length && bare.length === 1 && bare[0].day) out.day = bare[0].day;
  if (got.length === 1 && got[0].day) out.pickup = got[0].day;
  const unsure: Asked[] = [...(!out.deadline && (due.length || bare.length || dueUnknown) ? ["deadline" as const] : []), ...(!out.pickup && got.length ? ["pickup" as const] : [])];
  if (shipUnknown && !out.info.ship) unsure.push("ship");
  if (priceUnknown) unsure.push("price"); if (maxUnknown) unsure.push("max");
  if (unsure.length) out.unsure = unsure;
  return out;
}
const say = (m: Money) => m.cur === "KRW" ? `${Number(m.value).toLocaleString("en-US")}원` : `${Number(m.value).toLocaleString("en-US")} ${m.cur}`;

/** 라비가 하나를 물은 뒤의 짧은 답. 맨숫자도 그 칸으로 읽는다. 못 알아들으면 null. */
export function readAnswer(asked: Asked, raw: string, today: string, currency: string): Words | null {
  const text = raw.trim(); if (!text || text.length > 200 || isQuestion(text)) return null;
  if (asked === "ship" && /^(?:가격에\s*)?(?:무료|공짜|포함)(?:으?로)?\s*(?:해|할게|하자|해\s*줘|해\s*주세요)?요?[\s.!~]*$/.test(text)) return { info: { ship: "가격에 포함" } };
  if (isChat(text) || sendsMoney(text) || (asked !== "name" && paysSomeone(text))) return null;
  const w = readWords(text, today), bare = /^(\d[\d,]*(?:\.\d+)?)\s*(?:개|상자|박스|원)?$/.exec(text)?.[1], again: Words | null = w.unsure?.includes(asked) ? { info: {}, unsure: [asked] } : null;
  if (asked === "price") return w.price ? w : bare ? { info: {}, price: String(Number(num(bare))), currency } : again;
  if (asked === "max") return w.max ? { ...w, price: undefined, currency: undefined } : bare && /^[\d,]+$/.test(bare) ? { info: {}, max: String(Number(num(bare))) } : again;
  if (asked === "ship") {
    if (w.info.ship) return w; if (again) return again;
    if (/포함|무료|없어|없음|공짜/.test(text)) return { info: { ship: "가격에 포함" } };
    const m = moneyIn(text)[0] ?? (bare && Number(num(bare)) > 0 ? { at: 0, len: 0, value: String(Number(num(bare))), cur: currency } : null);
    return m ? { info: { ship: `${/착불|받을\s*때/.test(text) ? "받을 때 " : ""}${say(m)}` } } : /착불/.test(text) ? { info: { ship: "받을 때 내요(착불)" } } : null;
  }
  if (asked === "name") return !w.name ? null : w;
  if (!w.day && !w.deadline && !w.pickup && /\d\s*일$/.test(text)) return readAnswer(asked, `${text}까지`, today, currency);
  const d = asked === "deadline" ? w.deadline ?? w.day ?? w.pickup : w.pickup ?? w.day ?? w.deadline;
  return d ? { info: {}, [asked]: d } : again;
}
/** 「썼어·마셨네·왔는데」 — 받침 ㅆ 으로 끝나는 지난 일. 「20개 있어요·남았어요」는 답이다. */
const past = (s: string) => { const m = /([가-힣])(?:어|네|는데|지|거든|다)(?:요)?[\s.!~]*$/.exec(s); return !!m && (m[1].charCodeAt(0) - 0xac00) % 28 === 20 && !/[있겠]|남았/.test(s.slice(Math.max(0, m.index - 1), m.index + 1)); };
const HI = "고마워|고맙습니다|고맙네|감사|감사해|감사합니다|안녕|안녕하세요|응|응응|네|네네|넵|넹|예|아니|아니야|아니에요|아냐|그래|좋아|좋네|알겠어|알겠습니다|알았어|오케이|오키|ok|okay|잠깐|잠깐만|잠시만|기다려|기다려줘|헐|와|우와|와우|아하|ㅇㅋ|ㅇㅇ|hi|hello|thanks|thank|you|yes|no";
// 🔴 반복 안에 반복을 넣지 않는다 — 「ㅋㅋㅋ…」를 길게 치면 나누는 길이 두 배씩 늘어 화면이 멈췄다. 낱말로 나눠 하나씩 본다.
const HELLO = new RegExp(`^(?:[ㅎㅋㅠㅜ]+|(?:${HI})요?(?:라비(?:야|님|씨)?)?[ㅎㅋㅠㅜ]*)$`, "i");
const greets = (s: string) => { const w = s.split(/[\s,.!~]+/).filter((x) => x && !/^라비(?:야|님|씨)?$/.test(x)); return w.length > 0 && w.every((x) => HELLO.test(x)); };
/** 상품 이야기가 아니라 그냥 하는 말. 「고마워」가 상품 이름이, 「점심에 5만원 썼어」가 값이 되지 않게. 「그래놀라」는 상품이다. */
export const isChat = (s: string) => greets(s) || (past(s.trim().slice(-40)) || (!/\d|까지|요일|내일|모레|만원/.test(s) && /(?:해\s*줘|심심해|배고파|싶어|싶다|[ㅋㅎ])(?:요)?[\s.!~]*$/.test(s.trim().slice(-40)))) && !/올려|팔|공동구매|공구|가격|수량|바꿔/.test(s);
const TO = "(?<!함)(?:에게|한테|께)(?=\\s|$|\\d)";
/** 돈을 보내거나 돌려주는 이야기가 틀림없다. 라비가 값을 묻는 중이어도 가져가지 않는다 — 그 금액이 상품 값이 된다. */
export const sendsMoney = (s: string) => new RegExp(`송금|이체|부쳐|부칠|부쳤|출금|환불|빌려|갚|\\bsend\\b|\\brefund\\b|\\btransfer\\b|\\bwithdraw\\b|\\d\\s*(?:만|천)?\\s*(?:RVN|레이븐코인|레이븐|원|달러)?\\s*(?:을|를|만)?\\s*(?:전송|보내\\s*(?:$|줘|주|줄|라|기|고\\s*싶|[.!~]))|${TO}[\\s\\S]*(?:보내|전송|쏴|입금|\\d\\s*(?:만|천)?\\s*(?:원|RVN|레이븐|달러))`, "i").test(s);
/** 값을 묻는 중에 온 「500 RVN 민수 주소로 보내줘」 — 금액과 「보내」가 같이 있고 물건을 보내는 날 이야기가 아니면 답이 아니다. */
const paysSomeone = (s: string) => moneyIn(s).length > 0 && (/보내|보낼|쏴|쏠/.test(s) || new RegExp(TO).test(s)) && !/택배|배송|발송|상품|물건|\d\s*일|요일|내일|모레|다음\s*주/.test(s);
/** 그 밖에 돈·지갑 이야기로 보이는 말. 묻지 않았을 때는 상품으로 읽지 않는다. */
export const moneyTalk = (s: string) => sendsMoney(s) || new RegExp(`${TO}|입금|잔액|충전\\s*(?:해|하|좀)|보내|전송|결제|\\bpay\\b`, "i").test(s);
/** 이미 채운 상품을 고치려는 말인가. 묻지 않았을 때는 칸 이름이나 「바꿔」가 있어야 고친다. */
export const wantsEdit = (s: string) => /가격|값|금액|수량|개수|이름|마감|까지|받는\s*날|발송|택배비|배송비|배송료|원산지|산지|소비\s*기한|유통\s*기한|보관|용량|중량|크기|제조|생산자|만든\s*(?:곳|사람)|최소|바꿔|바꾸|고쳐|수정|변경|말고|(?:으로|로)\s*(?:해|할게|하자)?[\s.!~]*$|\b(?:price|name|quantity|change|deadline)\b/i.test(s) && !isQuestion(s) && !isChat(s);

/** 전화번호. 줄표·괄호·빈칸·별표로 적은 것까지. */
const PHONE = /(?<!\d)(?:\+?82[\s._/·-]*)?\(?0?1[016789]\)?[\s._/·-]*(?:\d|\*){3,4}[\s._/·-]*\d{4}(?!\d)|(?<![\d.])\(?0(?:2|[3-6]\d|70|80|50\d?)\)?[\s._/·-]*\d{3,4}[\s._/·-]+\d{4}(?![\d.])|(?<![\d.,])0(?:2\d{7,8}|[3-6]\d{8,9}|70\d{8}|80\d{7,8}|50\d{8,9})(?![\d.,])/g;
const even = (s: string) => s.normalize("NFKC").replace(/[‐‑‒–—―−]/g, "-").replace(/[・‧•ㆍ]/g, "·").replace(/([\d*])\s*\)\s*/g, "$1-").replace(/\s*-\s*/g, "-");
/** 판매 글에 적힌 문의 전화만 지운 글. 상품 칸은 기기 안에서 이것으로 읽는다. */
export const withoutPhone = (raw: string) => { const s = even(raw); return s.search(PHONE) < 0 ? raw : s.replace(/\(?\s*(?:문의|연락처|연락|전화|전번|핸드폰|휴대폰|tel|phone)\s*(?:번호)?\s*[:：]?\s*(?=[+(]?\d)/gi, " ").replace(PHONE, " "); };
/**
 * 손님 정보가 든 글로 보이나(송장 번호·전화번호·집 주소). 🔴 이런 글은 주문과 못 맞췄어도 AI 로 보내지 않는다.
 * 「우리 가게 전화번호 바꿔 줘」처럼 자기 가게 이야기가 분명한 것만 뺀다.
 */
export function carriesPersonal(raw: string): boolean {
  let s = even(raw.slice(0, 20_000)).replace(/20\d\d\s*[-./년]\s*\d{1,2}\s*[-./월]\s*\d{1,2}일?/g, " ").replace(/(?<![\d.])\d{1,3}(?:\.\d{1,3}){3}(?![\d.])/g, " ");
  s = s.replace(/(?<!\d)(?:19|20)\d\d(?:[ ,/~-]+(?:19|20)\d\d)+(?!\d)/g, " ");
  let hits = 0; s = s.replace(PHONE, () => { hits++; return " # "; });
  // 돈(1,234,567)은 지운다. 줄표·서너 자리 묶음으로 이어진 열 자리 이상은 송장 번호로 본다.
  s = s.replace(/(?<![\d,])\d{1,3}(?:,\d{3})+(?![\d,])/g, " ").replace(/(?<![\d.])\d{1,3}\.\d+(?![\d.])/g, " ");
  for (const m of s.matchAll(/(?<![A-Za-z\d])(?:[A-Za-z]{2,4}[ -]?(?=\d{10,14}(?![A-Za-z\d])))?(?:\d{3,5}(?:[ ._/·-]\d{3,5}){1,4}(?: \d{1,2})?|\d+(?:-\d+)*)(?![A-Za-z\d])/g)) if (m[0].replace(/\D/g, "").length >= 10) hits++;
  if (/(?<![A-Za-z\d])[A-Z]{2}\s?\d{9}\s?[A-Z]{2}(?![A-Za-z\d])/i.test(s)) hits++;
  if (/[가-힣]{2,}(?:시|도|군|구)(?:\s|$)/.test(s) && /[가-힣\d]+(?:로|길|동|리)\s?\d+(?:-\d+)?(?:\s|,|번|호|동|$)/.test(s)) hits++;
  if (/(?:^|\s)(?:서울|부산|대구|인천|광주|대전|울산|세종|제주|경기|강원|충북|충남|전북|전남|경북|경남)\s+[가-힣\d]{2,}(?:로|길)\s?\d+(?:-\d+)?(?:\s|,|번|호|$)/.test(s)) hits++;
  if (!hits) return false;
  const safe = !/송장|택배|운송|주문|손님|고객|받는|발송/.test(s);
  // 「블록 시간 1735689600」「해시율 …」처럼 체인의 긴 숫자를 묻는 글.
  if (hits === 1 && safe && !/(?<!\d)0\d/.test(raw) && /블록|해시|타임스탬프|난이도|논스|timestamp|nonce/i.test(s)) return false;
  return hits > 1 || !(/(?:^|\s)(?:(?:우리|내|제)\s*)?(?:가게|매장|회사)\s*(?:대표\s*)?(?:전화|번호|연락처|주소)|사업자\s*(?:등록)?\s*번호/.test(s) && safe);
}
/** 전화는 지웠는데 받는 사람이 남은 글인가 — 「김하늘님 101동 202호 꿀사과」가 상품 이름이 되면 온 세상에 보인다. */
export const namesCustomer = (s: string) => /(?:^|\s)(?!고객|회원|손님|사장|선생|이웃)[가-힣]{2,4}\s?님(?=[\s,]|$)|받는\s*(?:분|사람)|받으시는\s*분|\d\s*동\s*\d+\s*호/.test(s);
export const isQuestion = (s: string) => /[?？]\s*$|(?:얼마|언제|어떻게|무엇|뭐|왜|어디|누구|몇)(?:\s|$|예|인|야|나|게|로|까|가|를|에|죠)/.test(s) || /(?:나요|까요|인가요|니|는지)\s*[.!~]*$/.test(s);
/** 사진 없이 글만으로 올려 달라는 말인가. 값과 이름이 있고 팔겠다는 말이 분명할 때만. */
export const wantsSell = (raw: string, w: Words) => !!w.name && !!w.price && /공동구매|공구|올려|팔아\s*(?:줘|주)|팔고\s*싶|팔래|팔게|판매해/.test(raw) && !/팔렸|환불|매출/.test(raw) && (/공동구매|공구/.test(raw) ? !sendsMoney(raw) : w.currency !== "RVN" && !moneyTalk(raw) && !/노래|음악|음원|게임|전자책|소설|자산|코인|토큰|장터/.test(raw)) && !isQuestion(raw);
export const wantsStop = (raw: string) => /^(?:그만|취소|그만\s*(?:할래|둘래|해|하자)|안\s*할래|취소\s*(?:해|할래)\S*)[요.!\s]*$/.test(raw.trim());
/** 읽은 칸이 하나라도 있나. */
export const anyWord = (w: Words) => !!(w.name || w.price || w.max || w.min || w.deadline || w.pickup || Object.keys(w.info).length);

export const IMAGE = /\.(jpe?g|png|webp|heic|heif|avif|bmp|gif)$/i, SHEET = /\.(xlsx|xls|xlsm|ods|csv|tsv)$/i, TEXT = /\.txt$/i;
/** 라비가 읽을 줄 아는 파일인가. 나머지는 원래 길(증명서·곡·백업)로 보낸다. */
export const raviReadsFile = (name: string) => IMAGE.test(name) || SHEET.test(name) || TEXT.test(name);
