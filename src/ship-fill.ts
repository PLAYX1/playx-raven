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

const CARRIER: [RegExp, string][] = [
  [/cj|대한\s*통운/i, "CJ대한통운"], [/우체국|우편|등기|epost|koreapost/i, "우체국"], [/롯데|lotte/i, "롯데택배"],
  [/한진|hanjin/i, "한진택배"], [/로젠|logen/i, "로젠택배"],
];
export const carrierIn = (s: string): string => CARRIER.find(([re]) => re.test(s))?.[1] ?? "";
/** 자릿수로 아는 택배사는 그것으로(우체국 13 · 로젠 11). 나머지는 고른 택배사. */
export const carrierFor = (number: string, chosen: string): string => number.length === 13 ? "우체국" : number.length === 11 ? "로젠택배" : chosen;

type Num = { at: number; end: number; digits: string };
/** 번호 바로 앞에 이런 말이 있으면 송장이 아니다. */
const NOT_TRACK = /(주문|사업자|계좌|고객|회원|상품|order)\s*(등록)?\s*(번호|no|id)?\s*[:：#.|]*\s*$/i;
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
const bare = (w: string) => w.replace(/(고객님|손님|님|씨|귀하)$/u, "") || w;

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

/** 이름일 수도 있는 낱말이 하나라도 있나. 택배사·칸 이름은 이름이 아니다. */
const LABEL = /^(받는|받으|수하|수화|수취|고객|연락|전화|휴대|핸드폰|번호|송장|운송|등기|택배|배송|발송|접수|tel|phone|no$|x$)/;
const hasWords = (c: Clue) => c.words.some((w) => /\p{L}/u.test(w) && !LABEL.test(w) && !carrierIn(w));

type Hit = { order: string; points: number; ok: boolean; clash: boolean; named: boolean; byName: boolean };
function hits(c: Clue, orders: readonly WaitOrder[]): Hit[] {
  const out: Hit[] = [], words = hasWords(c);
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
  for (const f of fills) { const old = byNumber.get(f.number); if (!old || (!old.orders.length && f.orders.length)) byNumber.set(f.number, f); }
  const list = [...byNumber.values()], count = new Map<string, number>();
  for (const f of list) for (const o of f.orders) count.set(o, (count.get(o) || 0) + 1);
  return list.map((f) => (f.orders.some((o) => count.get(o)! > 1) ? { ...f, near: [...new Set([...f.orders, ...f.near])], orders: [], why: "twice" as const } : f));
}

const short = (s: string) => { const v = s.replace(/\s+/g, " ").trim(); return v.length > 80 ? v.slice(0, 79) + "…" : v; };

const H_TRACK = /운송장|송장|등기번호|tracking|waybill/, H_SENDER = /보내는|보낸|송하인|송화인|발송인|발송자|발송처|의뢰인|화주|주문자|구매자|sender|shipper/;
/** 엑셀·표. 첫 줄들에 머리글이 있으면 그 칸을 믿고, 보내는 사람 칸은 보지 않는다. */
export function fillFromGrid(grid: readonly (readonly string[])[], orders: readonly WaitOrder[], chosen: string, used: ReadonlySet<string> = NONE): FillResult {
  const rows = grid.map((r) => r.map((c) => String(c ?? "").replace(/^'/, "").trim()));
  let head = -1, col = -1, numbered = false;
  for (let r = 0; r < Math.min(rows.length, 15) && head < 0; r++) {
    // 번호가 들어 있는 줄은 머리글이 아니다(맨 위의 사업자번호 줄일 수 있으니 아래는 더 본다). 「송장번호」가 「송장 출력일」보다 먼저다.
    if (rows[r].some((c) => trackingIn(c).length)) { numbered = true; continue; }
    const score = (c: string) => { const k = key(c); return H_TRACK.test(k) ? (/번호|number|no$/.test(k) ? 2 : 1) : 0; };
    const best = Math.max(0, ...rows[r].map(score));
    // 번호가 든 줄 아래에서는 「송장번호」처럼 또렷하고 칸이 여럿인 줄만 머리글로 본다 — 메모 속의 「송장」에 속지 않게.
    if (best && (!numbered || (best === 2 && rows[r].filter(Boolean).length > 1))) { head = r; col = rows[r].findIndex((c) => score(c) === best); }
  }
  const skip = new Set(head < 0 ? [] : rows[head].flatMap((c, i) => (H_SENDER.test(key(c)) ? [i] : [])));
  const carrierCol = head < 0 ? -1 : rows[head].findIndex((c) => /택배사|운송사|배송사|배송업체|carrier|courier/.test(key(c)));
  const fills: Fill[] = [];
  let cut = 0;
  for (const cells of rows.slice(head + 1)) {
    const cell = col >= 0 ? cells[col] || "" : "", own = /^\d{1,3}(,\d{3})+$/.test(cell) ? digits(cell) : cell;
    if (/^\d[.,]?\d*e\+?\d+$/i.test(own) || (col < 0 && cells.some((c) => /^\d[.,]\d+e\+?1\d$/i.test(c)))) { cut++; continue; }
    const seen = col >= 0 ? (/^[\d\s-]+$/.test(own) && digits(own).length >= 8 && digits(own).length <= 20 ? [digits(own)] : trackingIn(own).slice(0, 1).map((n) => n.digits)) : [...new Set(trackingIn(cells.join(" | ")).map((n) => n.digits))];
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

/** 문자·카톡처럼 그냥 적힌 글. 이름이 번호와 같은 줄에 있는지, 앞에 있는지, 뒤에 있는지 셋 중 가장 많이 맞는 쪽으로 읽는다. */
export function fillFromText(raw: string, orders: readonly WaitOrder[], chosen: string, used: ReadonlySet<string> = NONE): FillResult {
  const text = homePhone(raw.replace(/\r\n?/g, "\n"));
  const lines = text.split("\n").filter((l) => l.trim());
  if (lines.filter((l) => l.includes("\t")).length * 2 >= lines.length && lines.length) return fillFromGrid(unquote(text), orders, chosen, used);
  const nums = trackingIn(text);
  // 번호와 다른 줄(「[롯데택배]」 같은 머리말)에 택배사가 하나만 적혀 있으면 글 전체의 택배사다.
  const heads = lines.filter((l) => !trackingIn(l).length).join("\n"), oneCarrier = CARRIER.filter(([re]) => re.test(heads)).length === 1 ? carrierIn(heads) : "";
  const part = (i: number, mode: "line" | "before" | "after") => {
    const n = nums[i], before = text.slice(nums[i - 1]?.end ?? 0, n.at), after = text.slice(n.end, nums[i + 1]?.at ?? text.length);
    if (mode === "before") return before;
    if (mode === "after") return after;
    const left = before.slice(before.lastIndexOf("\n") + 1), stop = after.indexOf("\n");
    // 한 줄에 번호가 여럿이면 번호 앞의 글만 그 번호의 것이다.
    const alone = stop >= 0 || i === nums.length - 1;
    return left.trim() && !alone ? left : left + " \u0001 " + (alone ? after.slice(0, stop < 0 ? undefined : stop) : after);
  };
  const reads = (["line", "before", "after"] as const).map((mode) => {
    const fills = nums.map((n, i): Fill => { const near = part(i, mode); return { number: n.digits, ...ship(carrierIn(near) || oneCarrier, n.digits, chosen), seen: short(near.replace(/\u0001/g, " ")), ...decide(near, orders) }; });
    return { mode, fills, got: new Set(fills.flatMap((f) => f.orders)).size };
  });
  const top = Math.max(...reads.map((r) => r.got)), tied = reads.filter((r) => r.got === top);
  let best = tied[0].fills;
  // 번호와 이름이 한 줄에 있으면 그것이 답이다. 아니면 앞으로 읽어도 뒤로 읽어도 똑같이 맞는 글이 있다
  // (마지막 사람이 보낼 곳에 없을 때). 그때 하나를 고르면 송장이 한 칸씩 밀려 남에게 간다 — 엇갈리는 줄은 묻는다.
  const inline = tied[0].mode === "line" && lines.every((l) => trackingIn(l).length < 2);
  if (top > 0 && !inline && tied.length > 1) {
    const numberOf = new Map<string, Set<string>>(), orderOf = new Map<string, Set<string>>();
    const add = (m: Map<string, Set<string>>, k: string, v: string) => { m.set(k, (m.get(k) || new Set()).add(v)); };
    for (const r of tied) for (const f of r.fills) for (const o of f.orders) { add(numberOf, o, f.number); add(orderOf, f.number, o); }
    best = best.map((f, i) => {
      const all = [...(orderOf.get(f.number) || [])];
      if (all.length < 2 && all.every((o) => numberOf.get(o)!.size < 2)) return f.orders.length || !all.length ? f : tied.find((r) => r.fills[i].orders.length)!.fills[i];
      return { ...f, orders: [], why: "side" as const, byName: false, near: [...new Set([...all, ...f.near])], seen: short(`${part(i, "before")} … ${part(i, "after")}`.replace(/\u0001/g, " ")) };
    });
  }
  return finish(best, (text.match(/\b\d[.,]\d+e\+1\d\b/gi) || []).length, used);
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
