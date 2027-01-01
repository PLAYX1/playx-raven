/**
 * 친구 초대장과 친구 요청(01-01 대표 「친구 맺기를 쉽게」).
 *
 * 초대장 값(k): 링크·QR 의 # 뒤에 붙는 「내가 보낸 초대장」 표. 내 이야기 열쇠로 계산하므로 어디에도 저장하지 않는다 —
 * 폰을 바꿔도 같은 12단어면 알아본다. 「초대장을 가졌다」만 말할 뿐 누구인지는 말하지 않는다. 그래서 저절로 받지 않고 사람이 누른다.
 *   k = <만든 때(초) 36진수>.<HMAC-SHA256 앞 16바이트 base64url>
 * 30일이 지나거나 「초대장 새로 만들기」를 누르기 전에 만든 것은 내 것으로 치지 않는다(요청은 「모르는 사람 요청」으로 간다).
 *
 * 요청·받음은 1:1 쪽지(NIP-17) 세 줄이다 — 보낸 사람은 봉투 서명이 말한다(글 속 이름은 믿지 않는다). 옛 앱은 위 두 줄을 그냥 글로 읽는다.
 *   친구 하고 싶어요. / 새 레이븐볼트에서 … / rvfriend:v1:{"k":"…","t":"ask"}
 *   친구로 받았어요.  / 새 레이븐볼트에서 … / rvfriend:v1:{"r":"<요청 쪽지 번호>","t":"yes"}
 * 거절은 보내지 않는다(상대는 모른다).
 */
import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha256';
import { utf8ToBytes } from '@noble/hashes/utils';

export const FRIEND_MARK = 'rvfriend:v1:', ASK_LINE = '친구 하고 싶어요.', YES_LINE = '친구로 받았어요.', FRIEND_OLD_LINE = '새 레이븐볼트에서 열면 한 번에 친구가 될 수 있어요.';
export const INVITE_DAYS = 30;
const DAY = 86_400, TOKEN = /^([0-9a-z]{6,8})\.([A-Za-z0-9_-]{22})$/, HEX64 = /^[a-f0-9]{64}$/;
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
function base64url(bytes: Uint8Array): string {
  let out = '', bits = 0, acc = 0;
  for (const x of bytes) { acc = (acc << 8) | x; bits += 8; while (bits >= 6) { bits -= 6; out += B64[(acc >> bits) & 63]; } acc &= (1 << bits) - 1; }
  return bits ? out + B64[(acc << (6 - bits)) & 63] : out;
}
const seal = (key: Uint8Array, at: number): string => base64url(hmac(sha256, key, utf8ToBytes(`ravenvault friend invite v1:${at}`)).slice(0, 16));
export const isInviteToken = (v: unknown): v is string => typeof v === 'string' && TOKEN.test(v);

/** 지금 나눠 줄 초대장 값. 하루 동안은 같은 값(QR 이 그릴 때마다 바뀌지 않게). since = 「새로 만들기」를 누른 때. */
export function inviteToken(key: Uint8Array, now: number, since = 0): string {
  const at = Math.max(Math.floor(now / DAY) * DAY, since <= now ? since : 0);
  return `${at.toString(36)}.${seal(key, at)}`;
}
/** 내가 만든, 아직 살아 있는 초대장인가. */
export function isMyInvite(key: Uint8Array, token: unknown, now: number, since = 0): boolean {
  const m = typeof token === 'string' ? TOKEN.exec(token) : null;
  if (!m) return false;
  const at = parseInt(m[1], 36);
  if (at.toString(36) !== m[1] || at < since || at > now + DAY || now - at > INVITE_DAYS * DAY) return false;
  const want = seal(key, at);
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ m[2].charCodeAt(i);
  return diff === 0;
}

export type FriendNote = { t: 'ask'; k: string } | { t: 'yes'; r: string };
export function encodeFriendAsk(token = ''): string { return `${ASK_LINE}\n${FRIEND_OLD_LINE}\n${FRIEND_MARK}${JSON.stringify(isInviteToken(token) ? { k: token, t: 'ask' } : { t: 'ask' })}`; }
export function encodeFriendYes(askId: string): string {
  if (!HEX64.test(askId)) throw new Error('친구 요청을 찾지 못했어요.');
  return `${YES_LINE}\n${FRIEND_OLD_LINE}\n${FRIEND_MARK}${JSON.stringify({ r: askId, t: 'yes' })}`;
}
/** 우리가 쓴 모양 그대로일 때만 읽는다(다시 만들어 글자까지 같은지 본다) — 표시 줄 앞에 다른 글을 숨기지 못하게. */
export function friendNoteOf(text: unknown): FriendNote | null {
  if (typeof text !== 'string' || text.length > 400 || !text.includes('\n' + FRIEND_MARK)) return null;
  try {
    const o = JSON.parse(text.slice(text.lastIndexOf('\n' + FRIEND_MARK) + 1 + FRIEND_MARK.length)) as { t?: unknown; k?: unknown; r?: unknown };
    if (o.t === 'ask') { const k = isInviteToken(o.k) ? o.k : ''; return encodeFriendAsk(k) === text ? { t: 'ask', k } : null; }
    if (o.t === 'yes' && typeof o.r === 'string' && HEX64.test(o.r)) return encodeFriendYes(o.r) === text ? { t: 'yes', r: o.r } : null;
  } catch { /* 아래 null */ }
  return null;
}

type Msg = { id: string; from: string; /** 받은 열쇠. */ to: string; at: number; text: string; file?: unknown };
export type FriendThread = {
  /** 상대가 나에게 한 마지막 요청. */ ask: { id: string; at: number; k: string } | null;
  /** 내가 상대에게 한 마지막 요청 쪽지 번호. */ mine: string;
  /** 그 요청을 상대가 받았다. */ accepted: boolean;
  /** 상대의 마지막 요청을 내가 받았다고 답했다(친구를 끊은 뒤 새로 부탁하면 다시 묻는다). */ answered: boolean;
  /** 요청·답 말고 상대가 쓴 글이 있다. */ talked: boolean;
};
/** 1:1 대화에서 친구 맺기가 어디까지 왔나. me = 내 이야기 열쇠— 내 중고 판매자 열쇠로 온 요청은 세지 않는다(받으면 답이 내 이야기 열쇠로 나가 누가 판매자인지 드러난다). */
export function friendThread(messages: readonly Msg[], me: string, other: string): FriendThread {
  const out: FriendThread = { ask: null, mine: '', accepted: false, answered: false, talked: false };
  const asked = new Set<string>(), theirs = new Set<string>(), yes: { from: string; r: string }[] = [];
  let mineAt = -1;
  for (const m of messages) {
    const n = friendNoteOf(m.text);
    if (!n) { if (m.from === other) out.talked = true; continue; }
    if (n.t === 'yes') { yes.push({ from: m.from, r: n.r }); continue; }
    if (m.from === other && m.to !== me) continue;
    if (m.from === other) { theirs.add(m.id); if (!out.ask || m.at >= out.ask.at) out.ask = { id: m.id, at: m.at, k: n.k }; }
    else if (m.from === me) { asked.add(m.id); if (m.at >= mineAt) { mineAt = m.at; out.mine = m.id; } }
  }
  for (const y of yes) { if (y.from === other && asked.has(y.r)) out.accepted = true; if (y.from === me && theirs.has(y.r) && y.r === out.ask?.id) out.answered = true; }
  return out;
}
/** 내가 부탁한 적 없는 「친구로 받았어요」는 뺀다 — 모르는 사람이 아무 번호로 보내 목록·안 읽은 수를 속이지 못하게. */
export function withoutFakeYes<T extends Msg>(messages: readonly T[], mine: readonly string[]): readonly T[] {
  if (!messages.some(m => !mine.includes(m.from) && friendNoteOf(m.text)?.t === 'yes')) return messages;
  const asked = new Set(messages.filter(m => mine.includes(m.from) && friendNoteOf(m.text)?.t === 'ask').map(m => m.id));
  return messages.filter(m => { const n = mine.includes(m.from) ? null : friendNoteOf(m.text); return n?.t !== 'yes' || asked.has(n.r); });
}
/** 거절한 사람이 요청 말고는 아무 말도 안 했고 나도 쓴 적이 없다 — 대화 줄로도, 안 읽은 수로도 보이지 않게. 그 뒤 말을 걸어오면 다시 보인다. */
export function onlyRefusedAsk(messages: readonly Msg[], mine: readonly string[]): boolean {
  return messages.length > 0 && messages.every(m => !mine.includes(m.from) && !m.file && friendNoteOf(m.text)?.t === 'ask');
}
export type RequestKind = 'invited' | 'unknown';
/**
 * 목록 위에 요청으로 보일 대화인가. 이미 친구·답함·거절·안 보기면 null. 초대장 값이 내 것이면 invited(큰 카드),
 * 아니면 unknown — 단, 말을 걸어온 사람은 숨기지 않는다(가게에 묻는 손님이 묻히지 않게 지금처럼 대화 줄로 둔다).
 */
export function requestKind(t: FriendThread, s: { friend: boolean; refused: boolean; iWrote: boolean; mine: (token: string) => boolean }): RequestKind | null {
  if (!t.ask || s.friend || t.answered || s.refused) return null;
  if (s.mine(t.ask.k)) return 'invited';
  return t.talked || s.iWrote ? null : 'unknown';
}
