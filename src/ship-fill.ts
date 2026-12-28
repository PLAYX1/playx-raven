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
  /** 왜 못 정했나: none 맞는 주문 없음 · many 여럿이 맞음 · phone 이름은 같은데 전화가 다름 · twice 한 주문에 송장이 둘 */
  why: "" | "none" | "many" | "phone" | "twice";
  /** 고를 때 먼저 보여 줄 주문. */
  near: string[];
};
export type FillResult = { fills: Fill[]; /** 엑셀이 6.01E+11 처럼 줄여 버려 못 읽은 칸 수 */ cut: number };

const digits = (s: string) => s.replace(/\D/g, "");
const flat = (s: string) => s.normalize("NFKC").toLowerCase();
const key = (s: string) => flat(s).replace(/[^\p{L}\p{N}]/gu, "");

const PHONE = /^(01[016789]\d{7,8}|02\d{7,8}|0[3-6]\d{8,9}|050\d{8,9}|0[78]0\d{7,8}|1[568]\d{6})$/;
const isPhone = (d: string) => PHONE.test(d);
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
/** 글에서 송장번호로 보이는 것. 전화·날짜시각은 뺀다. */
export function trackingIn(text: string): Num[] {
  const out: Num[] = [];
  // 「6012 3456 7890」처럼 띄어 쓴 것은 네댓 자리 묶음일 때만 한 번호로 본다.
  for (const m of text.matchAll(/(?<![\d-])(?:\d{3,5}(?: \d{4}){2}(?: \d{1,2})?(?![\d-])|\d+(?:-\d+)*(?![\d-]))/g)) {
    const d = digits(m[0]);
    if (d.length < 10 || d.length > 13 || isPhone(d)) continue;
    out.push({ at: m.index!, end: m.index! + m[0].length, digits: d });
  }
  return out;
}

type Clue = { text: string; words: string[]; phones: string[]; last4: Set<string>; masked: string[] };
function clue(raw: string): Clue {
  const text = flat(homePhone(raw));
  const phones: string[] = [], last4 = new Set<string>();
  for (const m of text.matchAll(/(?<!\d)\d{2,4}[-. )]{0,2}\d{3,4}[-. ]?\d{4}(?!\d)/g)) { const d = digits(m[0]); if (isPhone(d)) { phones.push(d); last4.add(d.slice(-4)); } }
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

type Hit = { order: string; points: number; ok: boolean; clash: boolean };
function hits(c: Clue, orders: readonly WaitOrder[]): Hit[] {
  const out: Hit[] = [];
  for (const o of orders) {
    const p = digits(homePhone(o.phone || ""));
    const full = p.length >= 8 && c.phones.includes(p), tail = p.length >= 4 && c.last4.has(p.slice(-4));
    const name = hasName(c, o.name), veiled = !name && maskedName(c, o.name);
    const points = (full ? 16 : 0) + (name ? 8 : veiled ? 4 : 0) + (!full && tail ? 2 : 0);
    if (!points) continue;
    const item = (o.items || []).some((i) => key(i.name || "").length > 1 && key(c.text).includes(key(i.name || "")));
    const clash = !full && !tail && p.length >= 4 && c.last4.size > 0;
    out.push({ order: o.order, points: points + (item ? 1 : 0), ok: full || name || (veiled && tail), clash });
  }
  return out.sort((a, b) => b.points - a.points);
}

function decide(raw: string, orders: readonly WaitOrder[]): Pick<Fill, "orders" | "why" | "near"> {
  const h = hits(clue(raw), orders), top = h.filter((x) => x.points === h[0]?.points), near = h.map((x) => x.order);
  if (!top.length || !top[0].ok) return { orders: [], why: near.length ? "many" : "none", near };
  if (top.length > 1) return { orders: [], why: "many", near };
  return top[0].clash ? { orders: [], why: "phone", near } : { orders: [top[0].order], why: "", near };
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

const H_TRACK = /운송장|송장|등기번호|tracking|waybill/, H_SENDER = /보내는|보낸|송하인|발송인|발송자|주문자|구매자|sender|shipper/;
/** 엑셀·표. 첫 줄들에 머리글이 있으면 그 칸을 믿고, 보내는 사람 칸은 보지 않는다. */
export function fillFromGrid(grid: readonly (readonly string[])[], orders: readonly WaitOrder[], chosen: string): FillResult {
  const rows = grid.map((r) => r.map((c) => String(c ?? "").replace(/^'/, "").trim()));
  let head = -1, col = -1;
  for (let r = 0; r < Math.min(rows.length, 15) && head < 0; r++) {
    // 번호가 들어 있는 줄은 머리글이 아니다. 「송장번호」가 「송장 출력일」보다 먼저다.
    if (rows[r].some((c) => trackingIn(c).length)) break;
    const score = (c: string) => { const k = key(c); return H_TRACK.test(k) ? (/번호|number|no$/.test(k) ? 2 : 1) : 0; };
    const best = Math.max(0, ...rows[r].map(score));
    if (best) { head = r; col = rows[r].findIndex((c) => score(c) === best); }
  }
  const skip = new Set(head < 0 ? [] : rows[head].flatMap((c, i) => (H_SENDER.test(key(c)) ? [i] : [])));
  const carrierCol = head < 0 ? -1 : rows[head].findIndex((c) => /택배사|운송사|배송사|배송업체|carrier|courier/.test(key(c)));
  const fills: Fill[] = [];
  let cut = 0;
  for (const cells of rows.slice(head + 1)) {
    const own = col >= 0 ? cells[col] || "" : "";
    if (/^\d[.,]?\d*e\+?\d+$/i.test(own) || (col < 0 && cells.some((c) => /^\d[.,]\d+e\+?1\d$/i.test(c)))) { cut++; continue; }
    const found = col >= 0 ? (/^[\d\s-]+$/.test(own) && digits(own).length >= 8 && digits(own).length <= 20 ? digits(own) : trackingIn(own)[0]?.digits) : trackingIn(cells.join(" | "))[0]?.digits;
    if (!found) continue;
    const rest = cells.filter((_, i) => i !== col && !skip.has(i));
    // 칸 사이는 이어지지 않게 끊는다(앞 칸 끝 글자와 뒤 칸 첫 글자가 한 이름이 되지 않게).
    const text = rest.join(" | ");
    fills.push({ number: found, carrier: carrierIn(carrierCol >= 0 ? cells[carrierCol] || "" : head < 0 ? text : "") || carrierFor(found, chosen), seen: short(rest.filter(Boolean).join(" · ")), ...decideCells(rest, orders) });
  }
  return { fills: tidy(fills), cut };
}
/** 칸마다 따로 이름을 찾되 전화는 줄 전체에서 본다. */
function decideCells(cells: string[], orders: readonly WaitOrder[]) {
  return decide(cells.join(" \u0001x\u0001 "), orders);
}

/** 문자·카톡처럼 그냥 적힌 글. 이름이 번호와 같은 줄에 있는지, 앞에 있는지, 뒤에 있는지 셋 중 가장 많이 맞는 쪽으로 읽는다. */
export function fillFromText(raw: string, orders: readonly WaitOrder[], chosen: string): FillResult {
  const text = homePhone(raw.replace(/\r\n?/g, "\n"));
  const lines = text.split("\n").filter((l) => l.trim());
  if (lines.filter((l) => l.includes("\t")).length * 2 >= lines.length && lines.length) return fillFromGrid(unquote(text), orders, chosen);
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
  let best: Fill[] = [], score = -1;
  for (const mode of ["line", "before", "after"] as const) {
    const fills = nums.map((n, i): Fill => { const near = part(i, mode); return { number: n.digits, carrier: carrierIn(near) || oneCarrier || carrierFor(n.digits, chosen), seen: short(near.replace(/\u0001/g, " ")), ...decide(near, orders) }; });
    const got = new Set(fills.flatMap((f) => f.orders)).size;
    if (got > score) { best = fills; score = got; }
  }
  return { fills: tidy(best), cut: (text.match(/\b\d[.,]\d+e\+1\d\b/gi) || []).length };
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
  const o = orders.find((x) => x.order === order);
  return o ? orders.filter((x) => key(x.name) === key(o.name) && digits(x.phone).slice(-4) === digits(o.phone).slice(-4) && digits(o.phone).length >= 4).map((x) => x.order) : [];
};
