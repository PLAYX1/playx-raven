/**
 * 라비에게 던진 글에서 상품 칸을 읽는다(01-02 대표 「그냥 첨부하거나 입력 던져놔도 알아서」).
 *
 * 🔴 전부 기기 안에서 글자만 본다. AI 를 부르지 않는다 — 키가 없어도 되고, 지어낸 값이 들어갈 수 없다.
 * 🔴 헷갈리면 비워 둔다. 틀린 값으로 올라가는 것보다 한 번 묻는 편이 낫다(값이 둘, 수량이 둘, 지난 날짜).
 */
export type InfoKey = "origin" | "amount" | "maker" | "storage" | "expiry" | "ship";
export type Words = { name?: string; price?: string; currency?: string; max?: string; min?: string; deadline?: string; pickup?: string; info: Partial<Record<InfoKey, string>>; /** 적혀 있지만 못 믿을 칸(지난 날짜·없는 날짜·둘 이상) — 저절로 채우지 말고 묻는다. */ unsure?: Asked[]; /** 「까지·마감」 없이 날짜만 적혀 마감으로 본 것. */ loose?: boolean };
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
  for (const m of text.matchAll(/(?<![\d./])(1[0-2]|0?[1-9])\/(3[01]|[12]\d|0?[1-9])(?![\d/])/g)) put(m, near(+m[1], +m[2]));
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
  for (const m of text.matchAll(/(\d[\d,]*(?:\.\d+)?)\s*만\s*(?:(\d+)\s*천\s*)?(?:(\d{1,4})\s*)?(원|엔)?/g)) put(m, Number(num(m[1])) * 10_000 + Number(m[2] || 0) * 1000 + Number(m[3] || 0), curOf(m[4] || "원"));
  for (const m of text.matchAll(/(\d+)\s*천\s*(?:(\d{1,3})\s*)?(원|엔)/g)) put(m, Number(m[1]) * 1000 + Number(m[2] || 0), curOf(m[3]));
  for (const m of text.matchAll(/([₩$¥€])\s*(\d[\d,]*(?:\.\d+)?)/g)) put(m, Number(num(m[2])), curOf(m[1]));
  for (const m of text.matchAll(/(\d[\d,]*(?:\.\d+)?)\s*(원|KRW|RVN|레이븐코인|레이븐|달러|USD|엔|円|JPY|유로|EUR)(?![a-z])/gi)) put(m, Number(num(m[1])), curOf(m[2]));
  return out.sort((a, b) => a.at - b.at);
}

// ── 수량 ──
const UNIT = "개|상자|박스|병|봉지|봉|장|마리|포기|권|벌|켤레|자루|통|팩|포대|포|송이|판|단|묶음|세트|boxes|box|pcs|pieces|bottles|packs";
const COUNT = new RegExp(`(\\d[\\d,]*)\\s*(${UNIT})(?!\\s*(?:입|들이|짜리|세트|묶음|이상|씩)|[a-z])`, "gi");

const LABEL: [InfoKey, RegExp][] = [
  ["origin", /(?:원산지|산지)\s*[:：은는]?\s*(.+)/], ["maker", /(?:만든\s*(?:곳|사람)|제조사|제조원|생산자)\s*[:：은는]?\s*(.+)/],
  ["storage", /(?:보관\s*(?:방법|법)?)\s*[:：은는]?\s*(.+)/], ["expiry", /(?:소비\s*기한|유통\s*기한)\s*[:：은는]?\s*(.+)/], ["amount", /(?:용량|중량|크기)\s*[:：은는]?\s*(.+)/],
];
const SHIP = /(?:택배비|배송비|배송료|택배)/;
const FREE = /무료\s*배송|무배|(?:택배비|배송비|배송료)\s*(?:는|은)?\s*[:：]?\s*(?:무료|없|포함|가격에|공짜|0\s*원)/;
/** 상품 이름이 아닌 말. 낱말째로만 지운다. */
const FILL = /^(?:공동구매(?:로|에|를)?|공구(?:로|에)?|올려\S*|올릴\S*|올리\S*|팔아\S*|팔고|팔래\S*|팔게\S*|팔\s*거\S*|팝니다|판매\S*|해\s*줘\S*|해\s*주세요|줘|주세요|부탁\S*|싶어\S*|가격\S*|값\S*|수량\S*|한정|선착순|총|모두|전부|딱|개당|한|에|을|를|은|는|이|가|로|까지\S*|마감\S*|부터|동안|받(?:는|을)\s*날\S*|받는|날은?|발송\S*|도착\S*|수령\S*|택배\S*|배송\S*|포함\S*|무료\S*|착불\S*|최소|이상|모이면\S*|진행\S*|상품|이름|이름은|이거|이것|사진\S*|라비\S*|sell|for|by|each|please)$/i;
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
  const out: Words = { info: {} };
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
    const free = FREE.exec(s);
    if (free) { out.info.ship = "가격에 포함"; s = wipe(s, free.index, free[0].length); }
    else if (SHIP.test(s)) {
      const k = SHIP.exec(s)!, m = moneyIn(s).find((x) => x.at >= k.index && x.at - (k.index + k[0].length) < 8);
      if (m) { out.info.ship = `${/착불|받을\s*때/.test(s) ? "받을 때 " : ""}${say(m)}`; s = wipe(wipe(s, m.at, m.len), k.index, k[0].length); }
      else if (/착불/.test(s)) { out.info.ship = "받을 때 내요(착불)"; s = s.replace(/착불/, "  "); }
    }
    for (const f of daysIn(s, today)) {
      const after = s.slice(f.at + f.len, f.at + f.len + 9), before = s.slice(Math.max(0, f.at - 9), f.at);
      const kind = /^\s*(?:까지|마감|동안)/.test(after) || /동안$/.test(s.slice(f.at, f.at + f.len)) || /마감\S*\s*$/.test(before) || /\bby/i.test(s.slice(f.at, f.at + 3)) ? "deadline" : /^\s*(?:에\s*)?(?:받|발송|보내|배송|도착|수령)/.test(after) || /(?:받는\s*날\S*|발송\S*|배송\S*|도착\S*|수령\S*)\s*$/.test(before) ? "pickup" : "";
      days.push({ day: f.day, kind }); s = wipe(s, f.at, f.len);
    }
    for (const m of moneyIn(s)) { price.push(m); s = wipe(s, m.at, m.len); }
    const min = /(?:최소|적어도)\s*(\d[\d,]*)\s*(?:개|상자|박스|병|명|분)?(?:\s*(?:이상|모이면))*|(\d[\d,]*)\s*(?:개|상자|박스|병|명|분)(?:가|이)?\s*(?:이상\s*)?모이면/.exec(s);
    if (min) { out.min = String(Number(num(min[1] || min[2]))); s = wipe(s, min.index, min[0].length); }
    for (const m of [...s.matchAll(COUNT)]) {
      if (/^(?:입|세트)/.test(s.slice(m.index! + m[0].length))) continue;
      counts.push({ n: String(Number(num(m[1]))), strong: /(?:총|모두|전부|딱|수량\S*)\s*$/.test(s.slice(0, m.index)) || /^\s*(?:한정|선착순|까지|만)/.test(s.slice(m.index! + m[0].length)) });
      s = wipe(s, m.index!, m[0].length);
    }
    const called = /^\s*(?:상품\s*)?이름\s*(?:은|는|[:：])?\s*(.+)$/.exec(s), words = tidy(called ? called[1] : s).filter((w) => !FILL.test(w));
    const name = words.map((w, i) => (i === words.length - 1 ? noJosa(w) : w)).join(" ").replace(/^[\s.!~\-:：]+|[\s.!~\-:：]+$/g, "");
    if (/[가-힣A-Za-z0-9ぁ-んァ-ン一-龥]/.test(name)) called ? names.unshift(name) : names.push(name);
  }
  if (names[0] && names[0].length <= 60) out.name = names[0];
  const kinds = new Map(price.map((m) => [`${m.value} ${m.cur}`, m]));
  if (kinds.size === 1) { out.price = price[0].value; out.currency = price[0].cur; }
  const strong = counts.filter((c) => c.strong), pick = strong.length ? strong : counts;
  if (new Set(pick.map((c) => c.n)).size === 1 && Number(pick[0].n) > 0) out.max = pick[0].n;
  const due = days.filter((d) => d.kind === "deadline"), got = days.filter((d) => d.kind === "pickup"), bare = days.filter((d) => !d.kind);
  if (due.length === 1) { if (due[0].day) out.deadline = due[0].day; } else if (!due.length && bare.length === 1) { out.loose = true; if (bare[0].day) out.deadline = bare[0].day; }
  if (got.length === 1 && got[0].day) out.pickup = got[0].day;
  const unsure: Asked[] = [...(!out.deadline && (due.length || bare.length) ? ["deadline" as const] : []), ...(!out.pickup && got.length ? ["pickup" as const] : [])];
  if (unsure.length) out.unsure = unsure;
  return out;
}
const say = (m: Money) => m.cur === "KRW" ? `${Number(m.value).toLocaleString("en-US")}원` : `${Number(m.value).toLocaleString("en-US")} ${m.cur}`;

/** 라비가 하나를 물은 뒤의 짧은 답. 맨숫자도 그 칸으로 읽는다. 못 알아들으면 null. */
export function readAnswer(asked: Asked, raw: string, today: string, currency: string): Words | null {
  const text = raw.trim(); if (!text || text.length > 200) return null;
  const w = readWords(text, today), bare = /^(\d[\d,]*(?:\.\d+)?)\s*(?:개|상자|박스|원)?$/.exec(text)?.[1];
  if (asked === "price") return w.price ? w : bare ? { info: {}, price: String(Number(num(bare))), currency } : null;
  if (asked === "max") return w.max ? w : bare && /^[\d,]+$/.test(bare) ? { info: {}, max: String(Number(num(bare))) } : null;
  if (asked === "ship") {
    if (w.info.ship) return w;
    if (/포함|무료|없어|없음|공짜/.test(text)) return { info: { ship: "가격에 포함" } };
    const m = moneyIn(text)[0] ?? (bare && Number(num(bare)) > 0 ? { at: 0, len: 0, value: String(Number(num(bare))), cur: currency } : null);
    return m ? { info: { ship: `${/착불|받을\s*때/.test(text) ? "받을 때 " : ""}${say(m)}` } } : /착불/.test(text) ? { info: { ship: "받을 때 내요(착불)" } } : null;
  }
  if (asked === "name") return isQuestion(text) || !w.name ? null : w;
  const d = asked === "deadline" ? w.deadline ?? w.pickup : w.pickup ?? w.deadline;
  return d ? { info: {}, [asked]: d } : null;
}
export const isQuestion = (s: string) => /[?？]\s*$|(?:얼마|언제|어떻게|무엇|뭐|왜|어디|누구|몇)(?:\s|$|예|인|야|나|게|로|까|가|를|에|죠)/.test(s) || /(?:나요|까요|인가요|니|는지)\s*[.!~]*$/.test(s);
/** 사진 없이 글만으로 올려 달라는 말인가. 값과 이름이 있고 팔겠다는 말이 분명할 때만. */
export const wantsSell = (raw: string, w: Words) => !!w.name && !!w.price && /공동구매|공구|올려|팔아\s*(?:줘|주)|팔고\s*싶|팔래|팔게|판매해/.test(raw) && !/팔렸|환불|매출/.test(raw) && !isQuestion(raw);
export const wantsStop = (raw: string) => /^(?:그만|취소|그만\s*(?:할래|둘래|해|하자)|안\s*할래|취소\s*(?:해|할래)\S*)[요.!\s]*$/.test(raw.trim());
/** 읽은 칸이 하나라도 있나. */
export const anyWord = (w: Words) => !!(w.name || w.price || w.max || w.min || w.deadline || w.pickup || Object.keys(w.info).length);

export const IMAGE = /\.(jpe?g|png|webp|heic|heif|avif|bmp|gif)$/i, SHEET = /\.(xlsx|xls|xlsm|ods|csv|tsv)$/i, TEXT = /\.txt$/i;
/** 라비가 읽을 줄 아는 파일인가. 나머지는 원래 길(증명서·곡·백업)로 보낸다. */
export const raviReadsFile = (name: string) => IMAGE.test(name) || SHEET.test(name) || TEXT.test(name);
