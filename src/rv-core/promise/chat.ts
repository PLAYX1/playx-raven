/**
 * 대화 속 약속 카드(1:1 · 돈 없는 약속만). 쪽지 글 세 줄로 보낸다 — 옛 앱에는 첫 줄이 사람 말로 보인다.
 *   도서관 앞에서 만나요 · 2027. 1. 9. 15:00
 *   새 레이븐볼트에서 카드로 보여요.
 *   rvpromise:v1:{카드 + 보낸 사람 서명}
 * 답(약속해요·만났어요 …)은 짧은 쪽지 한 통. 모두 보낸 사람의 대화 열쇠로 서명하고, 카드 해시에 묶는다.
 * 상태는 어디에도 저장하지 않고 쪽지들에서 매번 다시 계산한다. 안 지킨 수를 세는 곳은 없다.
 */
import { schnorr } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils';
import { OLD_APP_LINE } from '../doc-card/card';
import { canonicalize } from './proof';

const HEX64 = /^[0-9a-f]{64}$/, HEX128 = /^[0-9a-f]{128}$/;
export const PROMISE_MARK = 'rvpromise:v1:', SAY_MARK = 'rvpromise-say:v1:';
export const SAY_LINE = '약속에 답했어요.';
export const WHAT_MAX = 60;
/** 단톡은 30명까지 — 나와 받는 사람을 뺀 수. */
const MORE_MAX = 28;
/** 답 없이 이만큼 지나면 조용히 접는다. */
export const QUIET_AFTER = 7 * 86_400;
/** 두 폰의 시계 차이를 이만큼 봐준다. 이보다 앞선 시각의 카드·답은 그때까지 세지 않는다. */
const AHEAD_MAX = 3 * 366 * 86_400, CLOCK_SLACK = 3600;
/** 한 카드에 한 사람이 보낸 답 · 카드를 아직 못 본 답을 말풍선 없이 조용히 두는 수. 넘으면 보여서 누가 보내는지 알게 한다. 계산에서는 빼지 않는다(빼면 답을 쏟아부어 진짜 답을 밀어낼 수 있다). */
const SAYS_MAX = 30, STRAY_MAX = 20;

/** a 약속하자고 한 사람 · b 상대 · by 하는 사람(both 함께 만남) · due 초 · day 1=그날까지(시각 없음) · z 보낸 사람 시간대(분) · prev 바꾸기 전 카드 · more 같은 약속을 따로 보낸 다른 사람 수(이름은 적지 않는다) */
export type ChatPromise = Readonly<{ v: 1; a: string; b: string; by: 'both' | 'a' | 'b'; what: string; due: number; day?: 1; z: number; at: number; prev?: string; more?: number }>;
export type FoundPromise = Readonly<{ card: ChatPromise; hash: string }>;
export const SAYS = ['agree', 'decline', 'cancel', 'yes', 'no', 'close'] as const;
export type Say = (typeof SAYS)[number];
export type Said = Readonly<{ h: string; do: Say; p: string; t: number; s: string }>;

// 안 보이는 글자·방향 바꿈·한글 채움·태그 글자. 빈 카드나 뒤집힌 글을 만들지 못하게.
const HIDDEN = /[\u0000-\u001f\u007f\u00ad\u061c\u115f\u1160\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\u2800\u3164\ufe00-\ufe0e\ufeff\uffa0\ufff9-\ufffb\u{e0000}-\u{e0fff}]|\p{M}{5}/u;
const READABLE = /[\p{L}\p{N}]/u;
export const cleanWhat = (s: string): string => s.normalize('NFC').replace(/\s+/g, ' ').trim();
/**
 * 돈 이야기는 이 카드로 새로 만들지 않는다(첫 판). **만들 때만** 본다 — 받은 카드에서 보면, 나중에 이 식을 고쳤을 때 이미 한 약속이 사라진다.
 * 「이자카야·책 대출·신입사원·구원 예배」는 돈이 아니다.
 */
const MONEY = new RegExp([
  /\d[\d,.]*\s*(?:[십백천만억]+\s*)?원(?!룸|탁|장|정|형)/, /(?<![가-힣])[일이삼사오육칠팔구수몇]?[십백천만억][일이삼사오육칠팔구십백천만억]*\s*원(?=$|[\s,.을은이도만씩]|짜리|정도)(?!\s*버스)/,
  /\d\s*(?:달러|달라|불|유로|엔|위안|파운드)(?![가-힣]{2}|\s*케이크)/, /[$₩€¥£]\s*\d|\d\s*[$₩€¥£]/,
  /\d\s*(?:rvn|btc|eth|usdt?|krw|eur|jpy|xrp|sol|sats?)(?![a-z])/, /(?<![a-z])(?:rvn|btc|eth|usdt|비트코인|레이븐코인|이더리움|코인|테더)(?![a-z])\s*(?:[을를만좀도]\s*)?(?:\d|보내|줘|주|드|드려|빌|갚|넘)(?!차)/,
  /(?<![가-힣])돈(?!\s*내기)(?:을|이|만|은|도|좀)?(?=$|\s|빌|갚|보내|줄|줘|주|드|내(?!기))/, /\d\s*[천만억](?=$|\s)(?!\s*(?:보(?![내낼])|명|개|번|권|장|평|살))/, /용돈|현금|회비|카카오페이|토스로|\d\s*dollars?|\bmoney\b/, /송금|입금|(?<!아)이체(?!험)|계좌|월세|빚(?![어은])|외상|대출금|대출\s*(?:을\s*)?(?:받|갚)|(?<![가-힣])이자(?!카야|리)|갚(?:을|아|기|는)/,
].map(r => r.source).join('|'), 'i');
export const talksMoney = (s: string): boolean => MONEY.test(s);

/** 이 기기에서 새로 만들 때. 받은 카드보다 엄하게 본다. 바꾸는 카드는 옛 카드보다 늘 뒤 시각이다(폰 시계가 느려도). */
export function newChatPromise(d: Omit<ChatPromise, 'v'>, old?: ChatPromise): ChatPromise {
  if (talksMoney(cleanWhat(d.what))) throw new Error('돈이 오가는 약속은 아직 만들 수 없어요.');
  return makeChatPromise({ ...d, at: old ? Math.max(d.at, old.at + 1) : d.at });
}
/** 여러 사람에게 같은 약속을 따로따로: 한 사람에 카드 한 장. 승인·날짜 바꾸기·지킴은 모두 그 사람과만 센다. */
export function newChatPromises(d: Omit<ChatPromise, 'v' | 'b' | 'prev' | 'more'>, to: readonly string[]): ChatPromise[] {
  const people = [...new Set(to)];
  if (!people.length) throw new Error('누구와 약속할지 골라 주세요.');
  if (people.length > MORE_MAX + 1) throw new Error('한 번에 29명까지 고를 수 있어요.');
  return people.map(b => newChatPromise({ ...d, b, ...(people.length > 1 ? { more: people.length - 1 } : {}) }));
}
export function makeChatPromise(d: Omit<ChatPromise, 'v'>): ChatPromise {
  if (!HEX64.test(d.a) || !HEX64.test(d.b) || d.a === d.b) throw new Error('약속할 사람을 찾지 못했어요.');
  if (d.by !== 'both' && d.by !== 'a' && d.by !== 'b') throw new Error('누가 하는 약속인지 골라 주세요.');
  const what = cleanWhat(d.what);
  if (!what) throw new Error('무엇을 할지 적어 주세요.');
  if ([...what].length > WHAT_MAX || HIDDEN.test(what) || !READABLE.test(what)) throw new Error([...what].length > WHAT_MAX ? '조금 짧게 적어 주세요.' : '쓸 수 없는 글자가 있어요.');
  if (!Number.isSafeInteger(d.at) || !Number.isSafeInteger(d.due) || d.due <= d.at || d.due > d.at + AHEAD_MAX) throw new Error('앞으로 올 날짜를 골라 주세요.');
  if (!Number.isInteger(d.z) || Math.abs(d.z) > 840) throw new Error('앞으로 올 날짜를 골라 주세요.');
  // 「그날까지」는 만든 사람 시간대로 그날 23:59. 보이는 날짜와 실제 기한이 다르면 안 된다.
  if (d.day === 1 && (((d.due + d.z * 60) % 86_400) + 86_400) % 86_400 !== 86_340) throw new Error('앞으로 올 날짜를 골라 주세요.');
  if (d.prev !== undefined && !HEX64.test(d.prev)) throw new Error('카드를 다시 열어 주세요.');
  if (d.more !== undefined && (!Number.isInteger(d.more) || d.more < 1 || d.more > MORE_MAX)) throw new Error('약속할 사람을 찾지 못했어요.');
  return Object.freeze({ v: 1, a: d.a, b: d.b, by: d.by, what, due: d.due, ...(d.day === 1 ? { day: 1 as const } : {}), z: d.z, at: d.at, ...(d.prev ? { prev: d.prev } : {}), ...(d.more ? { more: d.more } : {}) });
}
export const promiseHash = (c: ChatPromise): string => bytesToHex(sha256(utf8ToBytes('ravenvault/promise/v1/card:' + canonicalize(c))));

const two = (n: number): string => String(n).padStart(2, '0');
/** 만든 사람 시간대로 적은 날짜. 두 사람의 폰 설정과 상관없이 같은 글이어야 옛 앱 줄을 대조할 수 있다. */
export function plainWhen(c: Pick<ChatPromise, 'due' | 'day' | 'z'>): string {
  const d = new Date((c.due + c.z * 60) * 1000), date = `${d.getUTCFullYear()}. ${d.getUTCMonth() + 1}. ${d.getUTCDate()}.`;
  return c.day ? date : `${date} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`;
}
export const promiseLine = (c: ChatPromise): string => `${c.what} · ${plainWhen(c)}`;

const payload = (hash: string, say: Say, t: number): Uint8Array => sha256(utf8ToBytes(`ravenvault/promise/v1/say:${hash}:${say}:${t}`));
function sign(secret: Uint8Array, pub: string, hash: string, say: Say, t: number): Said {
  const said = { h: hash, do: say, p: pub, t, s: bytesToHex(schnorr.sign(payload(hash, say, t), secret)) };
  if (!validSaid(said)) throw new Error('이 대화에서는 답하지 못했어요.');
  return said;
}
function validSaid(x: Said): boolean {
  if (!HEX64.test(x.h) || !HEX64.test(x.p) || !HEX128.test(x.s) || !SAYS.includes(x.do) || !Number.isSafeInteger(x.t) || x.t <= 0) return false;
  try { return schnorr.verify(hexToBytes(x.s), payload(x.h, x.do, x.t), hexToBytes(x.p)); } catch { return false; }
}
function object(json: string, keys: string): Record<string, unknown> | null {
  try {
    const o = JSON.parse(json) as Record<string, unknown>;
    return o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).sort().join() === keys ? o : null;
  } catch { return null; }
}

/** 카드를 만든 사람만 보낼 수 있고, 보내는 것이 곧 「나는 약속해요」다. */
export function encodePromise(secret: Uint8Array, card: ChatPromise): string {
  const s = sign(secret, card.a, promiseHash(card), 'agree', card.at).s;
  return `${promiseLine(card)}\n${OLD_APP_LINE}\n${PROMISE_MARK}${canonicalize({ c: card, s })}`;
}
/** 쪽지 → 카드. 보낸 사람·서명·앞 두 줄이 모두 맞아야 한다(옛 앱에 다른 말을 보여 주는 카드 막기). */
export function promiseOfMessage(text: string, sender?: string): FoundPromise | null {
  if (typeof text !== 'string' || text.length > 1200 || !text.includes(PROMISE_MARK)) return null;
  const lines = text.trimEnd().split('\n');
  if (lines.length !== 3 || !lines[2].startsWith(PROMISE_MARK)) return null;
  const json = lines[2].slice(PROMISE_MARK.length), o = object(json, 'c,s');
  if (!o || typeof o.c !== 'object' || !o.c || typeof o.s !== 'string') return null;
  try {
    const card = makeChatPromise(o.c as ChatPromise), hash = promiseHash(card);
    if (canonicalize({ c: card, s: o.s }) !== json || lines[0] !== promiseLine(card) || lines[1] !== OLD_APP_LINE) return null;
    if (sender !== undefined && sender !== card.a) return null;
    return validSaid({ h: hash, do: 'agree', p: card.a, t: card.at, s: o.s }) ? { card, hash } : null;
  } catch { return null; }
}

/** 답을 적는 시각. 내 폰 시계가 느려도 카드보다 앞서지 않는다(앞서면 답이 버려진다). */
export const sayTime = (card: ChatPromise, now: number): number => Math.max(now, card.at);
export function encodeSay(secret: Uint8Array, pub: string, hash: string, say: Say, t: number): string {
  return `${SAY_LINE}\n${SAY_MARK}${canonicalize(sign(secret, pub, hash, say, t))}`;
}
export function saidOfMessage(text: string, sender?: string): Said | null {
  if (typeof text !== 'string' || text.length > 600 || !text.startsWith(SAY_LINE + '\n' + SAY_MARK)) return null;
  const o = object(text.slice(SAY_LINE.length + 1 + SAY_MARK.length).trim(), 'do,h,p,s,t');
  if (!o) return null;
  const x = o as unknown as Said;
  return (sender === undefined || sender === x.p) && validSaid(x) ? { h: x.h, do: x.do, p: x.p, t: x.t, s: x.s } : null;
}
export const isPromiseMessage = (text: string): boolean => typeof text === 'string' && (text.includes('\n' + PROMISE_MARK) || text.startsWith(SAY_LINE + '\n' + SAY_MARK));
/** 목록·알림 한 줄. 답의 내용은 말하지 않는다. */
export const promisePreview = (text: string): string => text.split('\n')[0];

export type Phase =
  | 'ask'        // 상대 답을 기다림
  | 'agreed'     // 둘이 약속함(아직 그 시간 전)
  | 'due'        // 시간이 지나 답을 묻는 중
  | 'kept' | 'missed' | 'differ'
  | 'declined' | 'cancelled' | 'closed'
  | 'late'       // 답하기 전에 시간이 지남
  | 'quiet'      // 답 없이 7일
  | 'replaced';  // 새 날짜가 아래에 있음
export type PromiseView = Readonly<{
  phase: Phase;
  /** 내가 지금 답할 차례인가(약속할지 · 만났는지) */
  myTurn: boolean;
  /** 지켰는지 답하는 사람인가. 혼자 하는 약속은 받는 쪽만. */
  iAnswer: boolean;
  myAnswer?: 'yes' | 'no';
  otherAnswered: boolean;
  /** 둘 다 답한 뒤에만 채운다. */
  otherAnswer?: 'yes' | 'no';
  /** 취소한 사람 */
  endedBy?: string;
}>;

/**
 * 쪽지들에서 이 카드의 지금을 계산한다. 쪽지가 온 순서와 상관없이 같은 답이 나온다.
 * 답의 시각은 보낸 사람이 적는 값이라 믿지 않는다. 그래서 —
 * · 둘 다 「지켰다」가 되면 굳는다(뒤에 온 거절·취소·다른 답이 지우지 못한다).
 * · 약속한다는 답은 한 번이면 된다(뒤에 온 거절이 지우지 못한다).
 * · 취소는 그 밖에는 늘 센다 — 누가 취소했는지 이름이 함께 보인다. 취소한 약속을 상대가 답 하나로 되살리지 못한다.
 * · 「이대로 끝내기」는 답할 사람이 다 답한 뒤에만 센다.
 */
export function viewPromise(found: FoundPromise, said: readonly Said[], me: string, now: number, replaced = false): PromiseView {
  const { card, hash } = found, other = me === card.a ? card.b : card.a;
  const mine = said.filter(x => x.h === hash && (x.p === card.a || x.p === card.b) && x.t >= card.at && x.t <= now + CLOCK_SLACK)
    .sort((x, y) => x.t - y.t || (x.s < y.s ? -1 : x.s > y.s ? 1 : 0));
  const answers = (p: string): boolean => card.by === 'both' || p === (card.by === 'a' ? card.b : card.a);
  const iAnswer = answers(me), who = [card.a, card.b].filter(answers);
  // 지켰는지 답은 그 시간이 지난 뒤 것만. 차례로 보다가 모두 「지켰다」가 되면 거기서 굳는다.
  const last = new Map<string, 'yes' | 'no'>();
  let kept = false;
  for (const x of mine) {
    if ((x.do !== 'yes' && x.do !== 'no') || !answers(x.p) || x.t < card.due) continue;
    last.set(x.p, x.do);
    if (who.every(p => last.get(p) === 'yes')) { kept = true; break; }
  }
  const a1 = last.get(me), a2 = last.get(other), both = who.every(p => last.has(p));
  const make = (phase: Phase, myTurn = false): PromiseView => ({ phase, myTurn, iAnswer, ...(a1 ? { myAnswer: a1 } : {}), otherAnswered: !!a2, ...(both && a2 ? { otherAnswer: a2 } : {}) });
  if (kept) return make('kept');
  if (replaced) return make('replaced');
  const agreed = mine.some(x => x.p === card.b && x.do === 'agree' && x.t < card.due);
  const cancel = mine.find(x => x.do === 'cancel' && x.t < card.due);
  if (cancel) return { ...make('cancelled'), endedBy: cancel.p };
  if (!agreed) return mine.some(x => x.p === card.b && x.do === 'decline') ? make('declined') : now >= card.due ? make('late') : make('ask', me === card.b);
  if (now < card.due) return make('agreed');
  if (both) return mine.some(x => x.do === 'close' && x.t >= card.due) ? make('closed') : who.every(p => last.get(p) === 'no') ? make('missed') : make('differ');
  return now >= card.due + QUIET_AFTER ? make('quiet', iAnswer && !a1) : make('due', iAnswer && !a1);
}

/** 지금 이 사람이 누를 수 있는 것. 화면과 보내기가 같은 표를 쓴다. */
export function canSay(v: PromiseView, say: Say, me: string, card: ChatPromise): boolean {
  switch (say) {
    case 'agree': case 'decline': return v.phase === 'ask' && me === card.b;
    case 'cancel': return v.phase === 'agreed' || (v.phase === 'ask' && me === card.a);
    case 'yes': case 'no': return v.iAnswer && ['due', 'quiet', 'differ', 'missed'].includes(v.phase);
    case 'close': return v.phase === 'missed' || v.phase === 'differ';
  }
}
/** 날짜를 바꾸면 새 카드가 되고 둘이 다시 약속한다. */
export const canMove = (v: PromiseView): boolean => ['ask', 'agreed', 'due', 'missed', 'late', 'declined'].includes(v.phase);

const doer = (c: ChatPromise): string => c.by === 'both' ? '' : c.by === 'a' ? c.a : c.b;
/** 서명 확인은 비싸다 — 같은 사람의 같은 글은 한 번만 본다. */
const seen = new Map<string, FoundPromise | Said | null>();
function once<T extends FoundPromise | Said>(text: string, who: string, run: (text: string, who: string) => T | null): T | null {
  const key = who + text, old = seen.get(key);
  if (old !== undefined) return old as T | null;
  if (seen.size >= 4000) for (const k of [...seen.keys()].slice(0, 1000)) seen.delete(k);
  const x = run(text, who);
  seen.set(key, x);
  return x;
}
/** 지갑을 잠그면 기억한 글도 비운다. */
export const forgetPromises = (): void => seen.clear();
const hashIn = (text: string): string => /"h":"([0-9a-f]{64})"/.exec(text)?.[1] ?? '';

export type PromiseThread = Readonly<{
  /** 쪽지 번호 → 카드 */ cards: Map<string, FoundPromise>; said: Said[];
  /** 새 날짜로 바뀐 옛 카드(해시) */ replaced: Set<string>;
  /** 그 가운데 새 날짜를 아직 묻는 중인 것 */ asking: Set<string>;
  /** 날짜를 바꾸자고 했지만 안 돼서, 처음 약속이 그대로 살아 있는 새 카드(해시) */ kept: Set<string>;
  /** 화면에 말풍선으로 그리지 않을 쪽지 번호 */ hidden: Set<string>;
  /** 쪽지 번호 → 그 사람이 그 카드에 한 마지막 답 */ latest: Map<string, Said>;
}>;
/** 대화 전체 → 카드 · 답 · 바뀐 옛 카드. 이 두 사람의 카드만. */
export function readPromises<M extends { id: string; text: string }>(messages: readonly M[], from: (m: M) => string, pair: readonly [string, string], now: number): PromiseThread {
  const cards = new Map<string, FoundPromise>(), said: Said[] = [], hidden = new Set<string>();
  const byHash = new Map<string, { id: string; f: FoundPromise }>();
  for (const m of messages) {
    if (!m.text.includes('\n' + PROMISE_MARK)) continue;
    const f = once(m.text, from(m), promiseOfMessage);
    if (!f || !pair.includes(f.card.a) || !pair.includes(f.card.b) || f.card.at > now + CLOCK_SLACK) continue;
    // 같은 카드를 또 보냈으면 마지막 한 장만 그린다.
    const again = byHash.get(f.hash);
    if (again) { cards.delete(again.id); hidden.add(again.id); }
    cards.set(m.id, f); byHash.set(f.hash, { id: m.id, f });
  }
  const newest = new Map<string, { id: string; x: Said }>(), count = new Map<string, number>();
  let stray = 0;
  for (const m of messages) {
    if (!m.text.startsWith(SAY_LINE + '\n' + SAY_MARK)) continue;
    const who = from(m), h = hashIn(m.text), key = `${h}:${who}`;
    // 카드를 아직 안 불러온 답: 확인하지 않고 조금만 조용히 둔다.
    if (!byHash.has(h)) { if (++stray <= STRAY_MAX) hidden.add(m.id); continue; }
    const n = (count.get(key) ?? 0) + 1;
    count.set(key, n);
    const x = once(m.text, who, saidOfMessage);
    if (!x) continue;
    if (n <= SAYS_MAX) hidden.add(m.id);
    if (x.t > now + CLOCK_SLACK) continue;
    said.push(x);
    const old = newest.get(key);
    if (!old || x.t >= old.x.t) newest.set(key, { id: m.id, x });
  }
  // 날짜 바꾸기: 같은 일·같은 사람일 때만 옛 카드를 접는다. 새 날짜가 안 됐으면(거절·취소·시간 지남) 처음 약속이 그대로 산다.
  const replaced = new Set<string>(), asking = new Set<string>(), keptOld = new Set<string>(), children = new Map<string, FoundPromise[]>();
  for (const { f } of byHash.values()) {
    const old = f.card.prev ? byHash.get(f.card.prev)?.f : undefined;
    if (!old || f.card.at <= old.card.at || f.card.what !== old.card.what || doer(f.card) !== doer(old.card)) continue;
    children.set(old.hash, [...children.get(old.hash) ?? [], f]);
  }
  const phase = (f: FoundPromise): Phase => viewPromise(f, said, f.card.a, now).phase;
  const FAILED: readonly Phase[] = ['declined', 'cancelled', 'late'], DONE: readonly Phase[] = ['kept', 'cancelled', 'closed', 'differ'], LIVE: readonly Phase[] = ['ask', 'agreed', 'due', 'quiet'];
  const order = (x: FoundPromise, y: FoundPromise): number => x.card.at - y.card.at || (x.hash < y.hash ? -1 : 1);
  // 늦게 만든 카드부터 보면 아래쪽(더 새 카드)이 이미 정해져 있다.
  for (const old of [...byHash.values()].map(v => v.f).sort(order).reverse()) {
    const kids = children.get(old.hash);
    if (!kids) continue;
    const alive = kids.filter(k => replaced.has(k.hash) || !FAILED.includes(phase(k))).sort(order);
    if (!alive.length || DONE.includes(phase(old))) { if (LIVE.includes(phase(old))) for (const k of kids) keptOld.add(k.hash); continue; }
    replaced.add(old.hash);
    // 둘이 동시에 바꿨으면 하나만: 이미 약속된 것 먼저, 없으면 가장 새 것.
    const win = alive.find(k => phase(k) !== 'ask') ?? alive[alive.length - 1];
    if (phase(win) === 'ask' && !replaced.has(win.hash)) asking.add(old.hash);
    for (const k of alive) if (k !== win && !DONE.includes(phase(k))) replaced.add(k.hash);
  }
  return { cards, said, replaced, asking, kept: keptOld, hidden, latest: new Map([...newest.values()].map(v => [v.id, v.x] as const)) };
}
