/**
 * 송장 한꺼번에 넣기 — 엑셀·표·문자에서 송장번호를 찾아 보낼 곳과 짝을 맞춘다(12-29).
 *
 * 🔴 전부 기기 안에서 글자만 비교한다. 이름·전화를 AI 나 바깥으로 보내지 않는다.
 * 🔴 틀린 짝은 남의 물건이 간 것처럼 보인다. 하나로 좁혀지지 않으면 넣지 않고 사람에게 묻는다.
 */
export type WaitOrder = { order: string; name: string; /** 전체 번호 또는 끝 네 자리 */ phone: string; items?: { name?: string; qty?: number }[] };
export type Fill = {
  number: string;
  carrier: string;
  /** 화면에 보여 줄 원래 글(짧게). */
  seen: string;
  /** 이 송장을 넣을 주문. 비었으면 사람이 고른다. */
  orders: string[];
  /** 왜 못 정했나: none 맞는 주문 없음 · many 여럿이 맞음 · phone 이름은 같은데 전화가 다름 · name 전화는 같은데 이름이 다름
   *  · twice 한 주문에 송장이 둘 · two 한 줄에 번호가 둘 · side 이름이 번호 앞의 것인지 뒤의 것인지 모름 */
  why: "" | "none" | "many" | "phone" | "name" | "twice" | "two" | "side";
  /** 고를 때 먼저 보여 줄 주문. */
  near: string[];
  /** 택배사가 글에 없어 위에서 고른 것을 썼다 — 고른 것을 바꾸면 따라 바뀐다. */
  guess?: boolean;
  /** 전화는 적혀 있지 않아 이름만 보고 맞췄다. */
  byName?: boolean;
};
export type FillResult = { fills: Fill[]; /** 엑셀이 6.01E+11 처럼 줄여 버려 못 읽은 칸 수 */ cut: number; /** 이미 다른 주문에 넣어 뺀 송장 수 */ old: number };
const NONE: ReadonlySet<string> = new Set();

const digits = (s: string) => s.replace(/\D/g, "");
const flat = (s: string) => s.normalize("NFKC").toLowerCase();
const key = (s: string) => flat(s).replace(/[^\p{L}\p{N}]/gu, "");

const PHONE = /^(01[016789]\d{7,8}|02\d{7,8}|0[3-6]\d{8,9}|050\d{8,9}|0[78]0\d{7,8}|1[568]\d{6})$/;
const isPhone = (d: string) => PHONE.test(d);
/** 엑셀이 휴대전화의 맨 앞 0 을 지운 것(1012345678)을 되살린다. */
const zero = (d: string) => (/^10\d{8}$/.test(d) ? "0" + d : d);
/** 외국식으로 적은 한국 번호를 국내 모양으로. */
const homePhone = (s: string) => s.replace(/\+\s?82[\s-]*(?:\(0\)|0)?[\s-]*/g, "0");

// 「롯데캐슬」·「한진우」·「우편번호」·「우체국 앞」은 택배사가 아니다 — 낱말이 거기서 끝나거나 「택배」가 붙을 때만 본다.
const co = (full: string, alone: string) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${full}|(?:${alone})(?![ \\t]*[\\p{L}]))`, "iu");
const CARRIER: [RegExp, string][] = [
  [co("cj[ \\t]*(?:대한[ \\t]*통운|택배|gls|logistics)|대한[ \\t]*통운", "cj"), "CJ대한통운"],
  [co("우체국[ \\t]*(?:택배|소포|등기)|등기(?:번호|우편)|epost|korea[ \\t]*post", "우체국|등기|우편"), "우체국"],
  [co("롯데[ \\t]*(?:택배|글로벌)|lotte[ \\t]*global", "롯데|lotte"), "롯데택배"],
  [co("한진[ \\t]*택배|hanjin[ \\t]*express", "한진|hanjin"), "한진택배"], [co("로젠[ \\t]*택배", "로젠|logen"), "로젠택배"],
];
export const carrierIn = (s: string): string => CARRIER.find(([re]) => re.test(s))?.[1] ?? "";
/** 자릿수로 아는 택배사는 그것으로(우체국 13 · 로젠 11). 나머지는 고른 택배사. */
export const carrierFor = (number: string, chosen: string): string => number.length === 13 ? "우체국" : number.length === 11 ? "로젠택배" : chosen;

type Num = { at: number; end: number; digits: string };
/** 번호 바로 앞에 이런 말이 있으면 송장이 아니다. */
const NOT_TRACK = /(?:(?:주문|고객|회원|상품|order)[ \t]*(?:번호|no|id)|사업자[ \t]*(?:등록)?[ \t]*(?:번호)?|계좌[ \t]*(?:번호)?)[ \t:：#.|]*$/i;
/** 글에서 송장번호로 보이는 것. 전화·날짜시각은 뺀다. */
export function trackingIn(text: string): Num[] {
  const out: Num[] = [];
  // 「6012 3456 7890」처럼 띄어 쓴 것은 네댓 자리 묶음일 때만 한 번호로 본다.
  for (const m of text.matchAll(/(?<![\d-])(?:\d{3,5}(?: \d{4}){2}(?: \d{1,2})?(?![\d-])|\d+(?:-\d+)*(?![\d-]))/g)) {
    const d = digits(m[0]);
    if (d.length < 10 || d.length > 13 || isPhone(zero(d)) || NOT_TRACK.test(text.slice(Math.max(0, m.index! - 24), m.index!))) continue;
    out.push({ at: m.index!, end: m.index! + m[0].length, digits: d });
  }
  return out;
}

type Clue = { text: string; words: string[]; phones: string[]; last4: Set<string>; masked: string[] };
function clue(raw: string): Clue {
  const text = flat(homePhone(raw));
  const phones: string[] = [], last4 = new Set<string>();
  for (const m of text.matchAll(/(?<!\d)\d{2,4}[-. )]{0,2}\d{3,4}[-. ]?\d{4}(?!\d)/g)) { const d = zero(digits(m[0])); if (isPhone(d)) { phones.push(d); last4.add(d.slice(-4)); } }
  for (const m of text.matchAll(/(?<!\d)01\d[-. ]?[\d*x○●]{3,4}[-. ]?(\d{4})(?!\d)/g)) if (/[*x○●]/.test(m[0])) last4.add(m[1]);
  const words = text.split(/[^\p{L}\p{N}*○●]+/u).filter(Boolean);
  return { text, words, phones, last4, masked: words.map(bare).filter((w) => /[*○●]/.test(w) && /\p{L}/u.test(w)) };
}
const bare = (w: string) => w.replace(/(고객님|손님|님|씨|귀하)(의|께|께서|은|이|을)?$/u, "") || w;

function hasName(c: Clue, name: string): boolean {
  const want = key(name);
  if (want.length < 2) return false;
  // 낱말 그대로, 또는 띄어 쓴 두세 낱말을 이은 것. 「김하」가 「김하늘」에 맞으면 안 된다.
  for (let i = 0; i < c.words.length; i++) for (let j = i, joined = ""; j < Math.min(i + 4, c.words.length); j++) {
    joined += c.words[j];
    if (joined === want || bare(joined) === want) return true;
  }
  return false;
}
const maskedName = (c: Clue, name: string) => {
  const want = [...key(name)];
  return c.masked.some((m) => { const g = [...m]; return g.length === want.length && g.every((ch, i) => /[*○●]/.test(ch) || ch === want[i]); });
};

/** 이름이 아닌 것이 분명한 낱말. 「전화영」「송장현」 같은 이름이 걸리지 않게 낱말 전체로 본다. */
const LABEL = /^(?:(?:받는|받으시는|받으실|수하|수화|수취|수령|고객|연락|전화|휴대|휴대폰|핸드폰|번호|송장|운송|운송장|등기|택배|배송|발송|접수|완료|상품|품목|주소|성함|성명|이름|총)(?:분|인|사람|번호|처|명|님|전화|폰|완료|중|사|지|는|은)*|분|님|tracking|waybill|invoice|number|tel|phone|name|no|x|\d+\p{L}{1,2}|\S*니다)$/u;
const nameish = (w: string) => /\p{L}/u.test(w) && !LABEL.test(w) && !carrierIn(w);
const hasWords = (c: Clue) => c.words.some(nameish);

/** 괄호 없이 「한진」만 적힌 줄은 택배사인지 한진 씨인지 모른다. */
const SHORT = /^(?:한진|롯데|로젠|우체국)님?$/;

type Hit = { order: string; points: number; ok: boolean; clash: boolean; named: boolean; byName: boolean };
function hits(c: Clue, orders: readonly WaitOrder[]): Hit[] {
  const out: Hit[] = [], words = hasWords(c) || c.words.some((w) => SHORT.test(w));
  for (const o of orders) {
    const p = digits(homePhone(o.phone || ""));
    const full = p.length >= 8 && c.phones.includes(p), tail = p.length >= 4 && c.last4.has(p.slice(-4));
    const name = hasName(c, o.name), veiled = !name && maskedName(c, o.name);
    const points = (full ? 16 : 0) + (name ? 8 : veiled ? 4 : 0) + (!full && tail ? 2 : 0);
    if (!points) continue;
    const item = (o.items || []).some((i) => key(i.name || "").length > 1 && key(c.text).includes(key(i.name || "")));
    const clash = !full && !tail && p.length >= 4 && c.last4.size > 0;
    out.push({ order: o.order, points: points + (item ? 1 : 0), ok: full || name || (veiled && tail), clash, named: name || veiled || !words, byName: name && !full && !tail });
  }
  return out.sort((a, b) => b.points - a.points);
}

function decide(raw: string, orders: readonly WaitOrder[]): Pick<Fill, "orders" | "why" | "near" | "byName"> {
  const h = hits(clue(raw), orders), top = h.filter((x) => x.points === h[0]?.points), near = h.map((x) => x.order);
  if (!top.length || !top[0].ok) return { orders: [], why: near.length ? "many" : "none", near };
  if (top.length > 1) return { orders: [], why: "many", near };
  if (top[0].clash) return { orders: [], why: "phone", near };
  // 전화는 같은데 다른 이름이 적혀 있다 — 가족이 전화 하나로 주문했을 수 있다.
  if (!top[0].named) return { orders: [], why: "name", near };
  return { orders: [top[0].order], why: "", near, byName: top[0].byName };
}

/** 같은 송장이 두 번 있으면 한 번만, 한 주문에 다른 송장이 둘이면 사람에게 묻는다. */
function tidy(fills: Fill[]): Fill[] {
  const byNumber = new Map<string, Fill>();
  for (const f of fills) {
    const old = byNumber.get(f.number);
    // 같은 번호가 두 사람에게 적혀 있으면 누구 것인지 묻는다.
    if (old?.orders.length && f.orders.length && old.orders[0] !== f.orders[0]) byNumber.set(f.number, { ...old, orders: [], why: "many", near: [...new Set([...old.orders, ...f.orders, ...old.near])] });
    else if (!old || (!old.orders.length && f.orders.length && old.why !== "many")) byNumber.set(f.number, f);
  }
  const list = [...byNumber.values()], count = new Map<string, number>();
  for (const f of list) for (const o of f.orders) count.set(o, (count.get(o) || 0) + 1);
  return list.map((f) => (f.orders.some((o) => count.get(o)! > 1) ? { ...f, near: [...new Set([...f.orders, ...f.near])], orders: [], why: "twice" as const } : f));
}

const short = (s: string) => { const v = s.replace(/\s+/g, " ").trim(); return v.length > 80 ? v.slice(0, 79) + "…" : v; };

const H_TRACK = /운송장|송장|등기번호|tracking|waybill/, H_SENDER = /보내는|보내시는|보내신|보낸|송하인|송화인|발송인|발송자|발송처|의뢰인|화주|주문자|구매자|sender|shipper/;
const H_OTHER = /받는|받으|수하|수화|수취|수령|이름|성명|고객|전화|연락|휴대|핸드폰|주소|택배사|상품|품목|수량|주문|name|phone|address/;
/** 엑셀·표. 첫 줄들에 머리글이 있으면 그 칸을 믿고, 보내는 사람 칸은 보지 않는다. */
export function fillFromGrid(grid: readonly (readonly string[])[], orders: readonly WaitOrder[], chosen: string, used: ReadonlySet<string> = NONE): FillResult {
  const rows = grid.map((r) => r.map((c) => String(c ?? "").replace(/^'/, "").trim()));
  let head = -1, col = -1, best = 0;
  const wide = rows.some((r) => r.filter(Boolean).length > 1);
  for (let r = 0; r < Math.min(rows.length, 15); r++) {
    // 번호가 들어 있는 줄은 머리글이 아니다. 칸이 하나뿐인 줄은 「송장 출력 내역」 같은 제목이다. 「송장번호」가 「송장 출력일」보다 먼저다.
    if (rows[r].some((c) => trackingIn(c).length) || (wide && rows[r].filter(Boolean).length < 2)) continue;
    const score = (c: string) => { const k = key(c); return H_TRACK.test(k) ? (/번호|number|no$/.test(k) ? 2 : 1) : 0; };
    const top = Math.max(0, ...rows[r].map(score));
    if (!top) continue;
    // 다른 칸 이름(받는분·전화…)이 많은 줄이 머리글이다. 메모 속의 「송장」 한마디에 속지 않는다.
    const total = top * 2 + rows[r].filter((c) => H_OTHER.test(key(c)) && c.length < 20).length;
    if (total > best && (top === 2 || total > 2)) { best = total; head = r; col = rows[r].findIndex((c) => score(c) === top); }
  }
  // 보내는 사람 칸(합친 칸이면 그 옆 빈 칸까지)과, 다른 사람 이름이 섞일 수 있는 주소(「김하늘 빌딩」)·메모 칸은 보지 않는다.
  // 「받는분」 칸이 따로 있으면 이름은 그 칸(과 전화·물건 칸)에서만 본다 — 배송기사·담당자 이름에 속지 않게.
  const H_PHONE = /전화|연락|휴대|핸드폰|tel|phone|mobile/, H_TO = /받는|받으|수하|수화|수취|수령|recipient|receiver|consignee/;
  const named = head >= 0 && rows[head].some((c) => H_TO.test(key(c)) && !H_PHONE.test(key(c)) && !/주소|우편|번호|address|(?:곳|지|방법|일|일자|시간)$/.test(key(c)));
  const skip = new Set(head < 0 ? [] : rows[head].flatMap((c, i, all) => { const k = key(c); if (/주소|메모|메시지|요청|비고|기사|담당|대리점|영업소|address|memo/.test(k) || (named && k && !H_TO.test(k) && !H_PHONE.test(k) && !H_SENDER.test(k) && !/상품|품목|품명|옵션|물건|item|product/.test(k))) return [i]; if (!H_SENDER.test(key(c))) return []; const out = [i]; while (i + 1 < all.length && !all[i + 1]) out.push(++i); return out; }));
  const carrierCol = head < 0 ? -1 : rows[head].findIndex((c) => /택배사|운송사|배송사|배송업체|carrier|courier/.test(key(c)));
  const fills: Fill[] = [];
  let cut = 0;
  for (const cells of rows.slice(head + 1)) {
    const cell = col >= 0 ? cells[col] || "" : "", own = /^\d{1,3}(,\d{3})+$/.test(cell) ? digits(cell) : cell;
    if (/^\d[.,]?\d*e\+?\d+$/i.test(own) || (col < 0 && cells.some((c) => /^\d[.,]\d+e\+?1\d$/i.test(c)))) { cut++; continue; }
    const seen = col >= 0 ? (/^[\d\s-]+$/.test(own) && digits(own).length >= 9 && digits(own).length <= 14 ? [digits(own)] : trackingIn(own).slice(0, 1).map((n) => n.digits)) : [...new Set(trackingIn(cells.join(" | ")).map((n) => n.digits))];
    if (!seen.length) continue;
    const rest = cells.filter((_, i) => i !== col && !skip.has(i));
    // 칸 사이는 이어지지 않게 끊는다(앞 칸 끝 글자와 뒤 칸 첫 글자가 한 이름이 되지 않게).
    const text = rest.join(" | ");
    const mine = decideCells(rest, orders);
    for (const number of seen) fills.push({ number, ...ship(carrierIn(carrierCol >= 0 ? cells[carrierCol] || "" : head < 0 ? text : ""), number, chosen), seen: short(rest.filter(Boolean).join(" · ")),
      // 머리글이 없는 표에서 한 줄에 번호가 둘이면 하나는 주문번호다. 어느 쪽인지 사람이 고른다.
      ...(seen.length > 1 ? { orders: [], why: "two" as const, near: mine.near } : mine) });
  }
  return finish(fills, cut, used);
}
/** 택배사: 적힌 것이 먼저, 없으면 자릿수, 그것도 아니면 위에서 고른 것. */
const ship = (written: string, number: string, chosen: string) => ({ carrier: written || carrierFor(number, chosen), guess: !written && carrierFor(number, "") === "" });
/** 이미 다른 주문에 넣은 번호는 뺀다 — 어제 줄까지 든 엑셀의 옛 송장이 같은 손님의 새 주문에 들어가면 안 된다. */
function finish(all: Fill[], cut: number, used: ReadonlySet<string>): FillResult {
  const fresh = all.filter((f) => !used.has(f.number));
  return { fills: tidy(fresh), cut, old: new Set(all.filter((f) => used.has(f.number)).map((f) => f.number)).size };
}
/** 칸마다 따로 이름을 찾되 전화는 줄 전체에서 본다. */
function decideCells(cells: string[], orders: readonly WaitOrder[]) {
  return decide(cells.join(" \u0001x\u0001 "), orders);
}

/** 머리말·인사에만 쓰는 낱말. 하나라도 다른 낱말이 있으면 모르는 사람의 이름일 수 있다고 본다. */
const HEADER = /^(?:내역|결과|목록|안내|명단|출력|문의|주문|출고|오늘|어제|내일|감사|\S{2,}(?:내역|결과|목록|안내|명단|완료|출력|문의|주문|출고|센터|번호|발송분)|\S+(?:세요|해요))$/;
/** 이 글에 받는 사람이 적혀 있을 수 있나. */
const mayName = (text: string, orders: readonly WaitOrder[]) => text.split("\n").some((l) => { const c = clue(l); return c.words.some((w) => (nameish(w) && !HEADER.test(w)) || (SHORT.test(w) && !/[[\]【】]/.test(l))) || (c.last4.size > 0 && !/문의|센터|대표/.test(l)) || hits(c, orders).length > 0; });

const SENDER = /보내(?:시)?는[ \t]*(?:분|사람)|보내신[ \t]*(?:분|사람)|보낸[ \t]*(?:분|사람)|송하인|송화인|발송인/, RECEIVER = /받는|받으|수하인|수화인|수취인|수령/;
/** 문자 속 「보내는분: …」은 받는 사람이 아니다. 칸 이름만 있는 줄이면 받는 사람 칸·번호·빈 줄이 나올 때까지 지운다. 송장번호는 남긴다. */
function noSender(text: string): string {
  let drop = false;
  return text.split("\n").map((line) => {
    if (drop && line.trim() && !RECEIVER.test(line) && !trackingIn(line).length) return "";
    drop = false;
    const m = SENDER.exec(line);
    if (!m) return line;
    const after = line.slice(m.index + m[0].length), to = after.search(RECEIVER), gone = to < 0 ? after : after.slice(0, to);
    drop = to < 0 && !/[\p{L}\p{N}]/u.test(after);
    return `${line.slice(0, m.index)} ${trackingIn(gone).map((n) => n.digits).join(" ")} ${to < 0 ? "" : after.slice(to)}`;
  }).join("\n");
}
const TO_LINE = /(?:받는|받으시는|받으실)[ \t]*(?:분|사람)(?![ \t]*(?:전화|연락|주소|번호|휴대))[ \t:：]*|(?:수령|수취|수하|수화)인(?![ \t]*(?:전화|연락|주소|번호|휴대))[ \t:：]*/;
/** 송장으로 쓰지는 않지만 송장일 수 있는 번호(해외 우편·14자리·점으로 끊은 것). 글을 끊는 자리로는 쓴다. */
const unread = (line: string) => /(?<![a-z\d])[a-z]{2}\d{9}[a-z]{2}(?![a-z\d])/i.test(line)
  || [...line.matchAll(/\d+(?:[-.]\d+)*/g)].some((m) => { const d = digits(m[0]); return d.length >= 9 && !isPhone(zero(d)) && !NOT_TRACK.test(line.slice(0, m.index)); });

type Pick1 = ReturnType<typeof decide> & { seen: string; near1: string };
/**
 * 번호와 이름이 다른 자리에 번갈아 적힌 글. gaps[i] 는 i 번째 번호 앞, gaps[i+1] 은 뒤의 글이다.
 * 🔴 앞으로 읽나 뒤로 읽나는 양 끝만 다르다: 첫 번호 앞에 이름이 있으면 이름이 먼저인 글, 마지막 번호 뒤에 있으면 번호가 먼저인 글이다.
 *    양쪽 다이거나 둘 다 아니면 알 수 없다 — 맞힌 수가 많은 쪽을 고르면 송장이 한 칸씩 밀려 남에게 갈 수 있으므로 묻는다.
 */
function readRun(count: number, gaps: readonly string[], orders: readonly WaitOrder[]): Pick1[] {
  const lead = mayName(gaps[0], orders), trail = mayName(gaps[count], orders);
  return Array.from({ length: count }, (_, i) => {
    if (lead !== trail) {
      const near1 = gaps[lead ? i : i + 1], d = decide(near1, orders);
      // 맨 앞·맨 뒤의 글에는 인사말·꼬리말이 섞인다(「…김하늘님은 내일」). 번호에 가장 가까운 이름 줄의 사람일 때만 믿는다.
      if (d.orders.length && i === (lead ? 0 : count - 1)) {
        const all = near1.split("\n").filter((l) => mayName(l, orders)), worded = all.filter((l) => clue(l).words.some((w) => nameish(w) || SHORT.test(w)));
        // 전화만 있는 줄은 그 옆 이름 줄의 것이다. 이름 줄이 하나도 없을 때만 전화로 본다.
        const named = worded.length ? worded : all, closest = named[lead ? named.length - 1 : 0] || "";
        if (decide(closest, orders).orders[0] !== d.orders[0]) return { orders: [], why: "side" as const, near: d.near, seen: near1, near1 };
      }
      return { ...d, seen: near1, near1 };
    }
    const near = [...new Set([gaps[i], gaps[i + 1]].flatMap((g) => decide(g, orders).near))];
    return { orders: [], why: near.length ? "side" as const : "none" as const, near, seen: `${gaps[i]} … ${gaps[i + 1]}`, near1: "" };
  });
}

/** 문자·카톡처럼 그냥 적힌 글. 이름이 번호와 같은 줄에 있으면 그 줄만 믿고, 아니면 번갈아 적힌 글로 읽는다. */
export function fillFromText(raw: string, orders: readonly WaitOrder[], chosen: string, used: ReadonlySet<string> = NONE): FillResult {
  const all = homePhone(raw.replace(/\r\n?/g, "\n")), full = all.split("\n").filter((l) => l.trim());
  if (full.length && full.filter((l) => l.includes("\t")).length * 2 >= full.length) return fillFromGrid(unquote(all), orders, chosen, used);
  const text = noSender(all), lines = text.split("\n").filter((l) => l.trim());
  // 맨 위나 맨 아래 줄(「[롯데택배]」 같은 머리말)에만 택배사가 적혀 있으면 글 전체의 택배사다.
  const heads = lines.filter((l) => !trackingIn(l).length), edge = [lines[0] || "", lines[lines.length - 1] || ""].filter((l) => !trackingIn(l).length).map(carrierIn).find(Boolean) || "";
  const oneCarrier = edge && CARRIER.filter(([re]) => heads.some((l) => re.test(l))).length === 1 ? edge : "";
  const fills: Fill[] = [];
  const push = (number: string, line: string, p: Pick1) => { if (!number) return; const { near1, seen, ...rest } = p; fills.push({ number, ...ship(carrierIn(line) || carrierIn(near1) || oneCarrier, number, chosen), ...rest, seen: short(seen) }); };
  // 한 건짜리 접수 문자: 송장이 하나뿐이고 「받는 분: 홍길동」이 한 줄이면 다른 줄은 볼 것 없이 그 사람이다.
  const only = lines.flatMap((l) => trackingIn(l)), to = lines.filter((l) => TO_LINE.test(l));
  if (only.length === 1 && to.length === 1 && !lines.some((l) => !trackingIn(l).length && unread(l))) {
    const mine = to[0].replace(TO_LINE, " ").replace(only[0].digits, " "), tel = lines.filter((l) => l !== to[0] && RECEIVER.test(l) && clue(l).last4.size).join("\n"), near1 = `${mine}\n${tel}`;
    if (hasWords(clue(mine))) { push(only[0].digits, lines.find((l) => trackingIn(l).length)!, { ...decide(near1, orders), seen: near1, near1: lines.find((l) => /택배사|배송사/.test(l)) || "" }); return finish(fills, 0, used); }
  }
  let run: { number: string; line: string }[] = [], gaps = [""];
  const flush = () => { if (run.length) readRun(run.length, gaps, orders).forEach((p, i) => push(run[i].number, run[i].line, p)); run = []; gaps = [""]; };
  for (const line of lines) {
    const nums = trackingIn(line);
    if (!nums.length && unread(line)) { if (hasWords(clue(line.replace(/[a-z]{2}\d{9}[a-z]{2}/i, "")))) flush(); else { run.push({ number: "", line: "" }); gaps.push(""); } continue; }
    if (!nums.length) { gaps[gaps.length - 1] += line + "\n"; continue; }
    const parts = [...nums, null].map((n, i) => line.slice(nums[i - 1]?.end ?? 0, n?.at)), rest = parts.join(" \u0001 "), c = clue(rest);
    if (!hasWords(c) && !c.last4.size && !(c.words.some((w) => SHORT.test(w)) && !/[[\]【】]/.test(rest))) { for (const n of nums) { run.push({ number: n.digits, line: rest }); gaps.push(""); } continue; }
    // 이름 같은 말이 번호와 한 줄에 있다 — 앞뒤 줄의 이름을 가져오지 않는다.
    flush();
    if (nums.length === 1) push(nums[0].digits, rest, { ...decide(rest, orders), seen: rest.replace(/\u0001/g, " "), near1: rest });
    else readRun(nums.length, parts, orders).forEach((p, i) => push(nums[i].digits, "", p));
  }
  flush();
  return finish(fills, (text.match(/\b\d[.,]\d+e\+1\d\b/gi) || []).length, used);
}

/** 엑셀에서 복사한 탭 글 — 따옴표로 감싼 칸 안의 줄바꿈을 지킨다. */
function unquote(text: string): string[][] {
  const out: string[][] = [[""]];
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i], row = out[out.length - 1], cell = row[row.length - 1];
    if (quoted) { if (ch !== '"') row[row.length - 1] += ch; else if (text[i + 1] === '"') { row[row.length - 1] += '"'; i++; } else quoted = false; }
    else if (ch === '"' && !cell) quoted = true;
    else if (ch === "\t") row.push("");
    else if (ch === "\n") out.push([""]);
    else row[row.length - 1] += ch;
  }
  return out;
}

/** 이름이 하나도 없는 번호 목록인가 — 그때만 「차례로 맞추기」를 권한다. */
export const onlyNumbers = (r: FillResult): boolean => r.fills.length > 0 && r.fills.every((f) => f.why === "none");
/** 번호 목록을 보낼 곳 순서대로 짝짓는다. 사람이 눌렀을 때만 부른다. */
export const inOrder = (fills: readonly Fill[], orders: readonly WaitOrder[]): Fill[] =>
  fills.map((f, i) => (orders[i] ? { ...f, orders: [orders[i].order], why: "" as const } : f));
/** 같은 사람의 다른 주문(한 상자에 담았을 때 같이 고르게). */
export const samePerson = (orders: readonly WaitOrder[], order: string): string[] => {
  const o = orders.find((x) => x.order === order), me = o && personKey(o);
  return me ? orders.filter((x) => personKey(x) === me).map((x) => x.order) : [];
};
const personKey = (o: WaitOrder) => { const d = digits(o.phone || ""); return d.length >= 4 ? `${key(o.name)}|${d.slice(-4)}` : ""; };
/** 주문이 둘 이상인 사람들의 묶음(한 상자). 주문이 많아도 한 번만 훑는다. */
export function sharedBoxes(orders: readonly WaitOrder[]): string[][] {
  const by = new Map<string, string[]>();
  for (const o of orders) { const k = personKey(o); if (k) by.set(k, [...(by.get(k) || []), o.order]); }
  return [...by.values()].filter((g) => g.length > 1);
}
