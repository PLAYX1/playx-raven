import { hexToBytes } from '@noble/hashes/utils';
import { hex } from './bytes';
import { checkEvent, publicKeyOf, signEvent, type NostrEvent, HEX64 } from '../talk/event';
import { conversationKey, decrypt, encrypt } from '../talk/nip44';

/*
 * 잠긴 파일 함께 보관하기(12-06 대표 「같이 보관하기도 되지?」「지정한 컴퓨터가 자동으로 해 줄 순 없나?」「내 컴퓨터를 내 휴대폰과 여러 대 연결할 수도 있잖아」).
 *
 * 파는 파일(곡·상품)은 언제나 RV-LOCK 암호문이다. 보관하는 컴퓨터는 암호문만 붙잡고 판매자 게이트웨이 길(/ipfs/<cid>)로 내준다 — 열 수 없다.
 * 열쇠는 판매 창구의 Nostr 열쇠 글로만 간다. 받는 사람은 크기·sha256 을 다시 보므로 어느 컴퓨터가 내주든 믿을 필요가 없다.
 *
 *   ① 보관 컴퓨터 지정(31409, 판매 창구 열쇠 서명): 폰에서 고른 목록. 역할 두 가지
 *      · keep    = 보관만. 누구 컴퓨터든 된다. 그 판매자의 모든 상품 암호문을 저절로 붙잡는다(새로 올린 것도).
 *      · deliver = 보관 + 자동 전달. **폰에 연결된 내 컴퓨터만**(연결은 내 지갑이 있어야 된다) + 두 번째 확인.
 *        창구 열쇠와 상품 열쇠를 그 컴퓨터 열쇠로 잠가 건넨다(sealDeliverBundle). 같은 창구 열쇠라 손님은 한 문만 본다.
 *   ② 보관 신호(31410, 보관 컴퓨터 자기 열쇠 서명): gw · 붙잡은 수 · 크기 · 오늘 전달 수 · 시각. 판매자 폰이 「보관 중 · 3대 · 마지막 확인 2분 전」을 만든다.
 *   ③ 돕기(role 'help', 기본 꺼짐): 남의 상품 암호문을 스스로 골라 붙잡는 컴퓨터. 보상·결제 없음 — 고마움 수만.
 *   손님이 받는 순서 = 판매자 컴퓨터 → 지정 보관 컴퓨터 → 돕기 컴퓨터(그 cid 를 가진다고 알린 곳).
 *   여러 내 컴퓨터가 자동 전달해도 손님 쪽 상태 글은 (창구 공개키, d) 로 하나만 남고, 늦은 컴퓨터는 이미 전달된 주문을 덮지 않는다
 *   (데스크탑 auto_deliver_door::peer_delivered). 판매 집계는 주문(txid·lockPub)으로 한 번만 센다(salesDedupe).
 * 새 암호 없음(NIP-44 · 🔴 RV-LOCK v1 독립 검수 전). 돈은 보내지 않는다. 지갑 비밀(시드·지갑 열쇠)은 건네지 않는다.
 */

export const KEEPER_LIST_KIND = 31409;
export const KEEPER_BEAT_KIND = 31410;
export const KEEPER_BUNDLE_KIND = 31411;
export const KEEPER_TAG = 'rv-keepers';
export const KEEPER_FILES_MAX = 500;
export const KEEPER_LIST_D = 'rv-keepers:1';
export const KEEPER_MAX = 16;
export const KEEPER_FRESH_SEC = 12 * 60;
export const HELP_CIDS_MAX = 200;
const CID = /^(Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{58,100})$/;
const GW = /^https:\/\/[a-z0-9.-]{1,200}(?::\d{1,5})?$/;

export type KeeperRole = 'keep' | 'deliver';
export type KeeperEntry = { pub: string; role: KeeperRole; label?: string };
/** files = 이 판매자가 보관을 바라는 잠긴 파일 전부(암호문 cid · 크기). 새로 올린 곡도 판매 창구가 다시 서명해 올린다 → 보관 컴퓨터가 저절로 붙잡는다. */
export type KeeperFile = { cid: string; size: number };
export type KeeperList = { v: 1; seller: string; keepers: KeeperEntry[]; files?: KeeperFile[]; at: number };

/**
 * 폰에서 고른 보관 컴퓨터 목록. linkedDesks = 이 폰에 연결된 내 컴퓨터들(연결 키) — deliver 는 여기 든 컴퓨터만,
 * 그리고 confirmDeliver(두 번째 확인)를 눌렀을 때만. 아니면 던진다.
 */
export function buildKeeperList(p: { seller: string; entries: readonly KeeperEntry[]; linkedDesks: ReadonlySet<string>; confirmDeliver: boolean; at: number; files?: readonly KeeperFile[] }): KeeperList {
  if (!HEX64.test(p.seller)) throw new Error('seller');
  if (p.entries.length > KEEPER_MAX) throw new Error('too-many');
  const seen = new Set<string>(), keepers: KeeperEntry[] = [];
  for (const e of p.entries) {
    if (!HEX64.test(e.pub) || seen.has(e.pub) || e.pub === p.seller) throw new Error('keeper');
    if (e.role !== 'keep' && e.role !== 'deliver') throw new Error('role');
    if (e.role === 'deliver' && !p.linkedDesks.has(e.pub)) throw new Error('deliver-not-own');
    if (e.role === 'deliver' && !p.confirmDeliver) throw new Error('deliver-confirm');
    seen.add(e.pub);
    keepers.push({ pub: e.pub, role: e.role, ...(e.label ? { label: e.label.slice(0, 40) } : {}) });
  }
  const files = keeperFiles(p.files ?? []);
  return { v: 1, seller: p.seller, keepers, ...(files.length ? { files } : {}), at: p.at };
}
/** 파일 칸 정리(모양 맞는 것 · 같은 cid 한 번 · 최대 500). */
export function keeperFiles(list: readonly KeeperFile[]): KeeperFile[] {
  const seen = new Set<string>(), out: KeeperFile[] = [];
  for (const f of list) if (f && CID.test(f.cid) && Number.isSafeInteger(f.size) && f.size > 0 && !seen.has(f.cid) && out.length < KEEPER_FILES_MAX) { seen.add(f.cid); out.push({ cid: f.cid, size: f.size }); }
  return out;
}

/** 판매 창구 열쇠로 서명해 올리는 지정 글(덮어쓰기). 빈 목록 = 모두 해제. */
export function signKeeperList(doorSecret: Uint8Array, list: KeeperList): NostrEvent {
  if (publicKeyOf(doorSecret) !== list.seller) throw new Error('seller');
  // p = 지정된 컴퓨터마다(보관 컴퓨터가 「나를 지정한 목록」을 #p 로 찾는다) · t = 돕기 컴퓨터가 찾는 표.
  return signEvent(doorSecret, { created_at: list.at, kind: KEEPER_LIST_KIND, tags: [['d', KEEPER_LIST_D], ['t', KEEPER_TAG], ...list.keepers.map(k => ['p', k.pub])], content: JSON.stringify(list) });
}
export function readKeeperList(raw: unknown, sellerPub: string): KeeperList | null {
  const e = checkEvent(raw);
  if (!e || e.kind !== KEEPER_LIST_KIND || e.pubkey !== sellerPub || !e.tags.some(t => t[0] === 'd' && t[1] === KEEPER_LIST_D)) return null;
  try {
    const v = JSON.parse(e.content) as KeeperList;
    if (v.v !== 1 || v.seller !== sellerPub || !Array.isArray(v.keepers) || v.keepers.length > KEEPER_MAX) return null;
    if (!v.keepers.every(k => HEX64.test(k.pub) && (k.role === 'keep' || k.role === 'deliver'))) return null;
    if (v.files !== undefined && (!Array.isArray(v.files) || keeperFiles(v.files).length !== v.files.length)) return null;
    return v;
  } catch { return null; }
}
/** 여러 릴레이 답 중 가장 새 지정 글. */
export function latestKeeperList(events: readonly unknown[], sellerPub: string): KeeperList | null {
  let best: KeeperList | null = null;
  for (const r of events) { const l = readKeeperList(r, sellerPub); if (l && (!best || l.at > best.at)) best = l; }
  return best;
}

export type KeeperBeat = { v: 1; seller: string; role: 'keep' | 'deliver' | 'help'; gw: string | null; kept: number; bytes: number; delivered: number; at: number; cids?: string[] };

/** 보관 컴퓨터 자기 열쇠로 서명하는 보관 신호(판매자마다 하나 · 덮어쓰기). 돕기는 가진 cid 를 함께 적는다. */
export function signKeeperBeat(keeperSecret: Uint8Array, b: KeeperBeat): NostrEvent {
  if (!HEX64.test(b.seller)) throw new Error('seller');
  if (b.gw !== null && !GW.test(b.gw)) throw new Error('gw');
  const cids = b.role === 'help' ? (b.cids ?? []).filter(c => CID.test(c)).slice(0, HELP_CIDS_MAX) : undefined;
  const body: KeeperBeat = { v: 1, seller: b.seller, role: b.role, gw: b.gw, kept: Math.max(0, b.kept | 0), bytes: Math.max(0, Math.floor(b.bytes)), delivered: Math.max(0, b.delivered | 0), at: b.at, ...(cids ? { cids } : {}) };
  return signEvent(keeperSecret, { created_at: b.at, kind: KEEPER_BEAT_KIND, tags: [['d', `${b.role === 'help' ? 'help' : 'keep'}:${b.seller}`], ['p', b.seller]], content: JSON.stringify(body) });
}
export function readKeeperBeat(raw: unknown): { pub: string; beat: KeeperBeat } | null {
  const e = checkEvent(raw, 32_768);
  if (!e || e.kind !== KEEPER_BEAT_KIND) return null;
  try {
    const b = JSON.parse(e.content) as KeeperBeat;
    if (b.v !== 1 || !HEX64.test(b.seller) || !['keep', 'deliver', 'help'].includes(b.role) || (b.gw !== null && !GW.test(b.gw)) || b.at !== e.created_at) return null;
    if (b.cids && (!Array.isArray(b.cids) || b.cids.length > HELP_CIDS_MAX || !b.cids.every(c => CID.test(c)))) return null;
    return { pub: e.pubkey, beat: b };
  } catch { return null; }
}

/**
 * 손님이 잠긴 파일(cid)을 받으러 갈 곳 순서: 판매자 컴퓨터 → 지정 보관 컴퓨터(목록에 있고 신호가 12분 안) → 돕기 컴퓨터(그 cid 를 알렸고 12분 안).
 * 신호는 새것부터. 겹치는 주소는 한 번만. (받은 바이트는 auto-deliver-link fetchSellerFile 이 sha256 으로 다시 본다.)
 */
export function buyerGateways(p: { sellerGw?: string | null; list: KeeperList | null; beats: readonly { pub: string; beat: KeeperBeat }[]; cid: string; now: number }): string[] {
  const out: string[] = [];
  const add = (g: string | null | undefined) => { if (g && GW.test(g) && !out.includes(g)) out.push(g); };
  add(p.sellerGw ?? null);
  const fresh = p.beats.filter(b => p.now - b.beat.at <= KEEPER_FRESH_SEC && b.beat.at <= p.now + 300).sort((a, b) => b.beat.at - a.beat.at);
  const listed = new Set(p.list?.keepers.map(k => k.pub) ?? []);
  for (const b of fresh) if (p.list && b.beat.seller === p.list.seller && listed.has(b.pub) && b.beat.role !== 'help') add(b.beat.gw);
  for (const b of fresh) if (b.beat.role === 'help' && b.beat.cids?.includes(p.cid)) add(b.beat.gw);
  return out;
}

/** 판매자 폰의 한 줄 재료: 지정한 컴퓨터 중 신호가 12분 안인 수 · 가장 최근 신호 시각. */
export function keeperSummary(list: KeeperList | null, beats: readonly { pub: string; beat: KeeperBeat }[], now: number): { listed: number; live: number; lastAt: number; kept: number; delivered: number } {
  const listed = new Set(list?.keepers.map(k => k.pub) ?? []);
  const latest = new Map<string, KeeperBeat>();
  for (const b of beats) if (listed.has(b.pub) && list && b.beat.seller === list.seller && b.beat.role !== 'help') {
    const prev = latest.get(b.pub); if (!prev || b.beat.at > prev.at) latest.set(b.pub, b.beat);
  }
  let live = 0, lastAt = 0, kept = 0, delivered = 0;
  for (const b of latest.values()) { if (now - b.at <= KEEPER_FRESH_SEC) live++; lastAt = Math.max(lastAt, b.at); kept = Math.max(kept, b.kept); delivered += b.delivered; }
  return { listed: listed.size, live, lastAt, kept, delivered };
}
/** 「보관 중 · 3대 · 마지막 확인 2분 전」(한국어 원문 — 화면은 번역표를 거친다). */
export function keeperSummaryLine(s: ReturnType<typeof keeperSummary>, now: number): string {
  if (!s.listed) return '보관 컴퓨터 없음';
  if (!s.lastAt) return `보관 컴퓨터 ${s.listed}대 · 아직 신호 없음`;
  const m = Math.max(0, Math.floor((now - s.lastAt) / 60));
  return `보관 중 · ${s.live}대 · 마지막 확인 ${m < 1 ? '방금' : m < 60 ? `${m}분 전` : `${Math.floor(m / 60)}시간 전`}`;
}

/** 돕기: 남의 상품 암호문 중 상한(바이트) 안에서 고른다(작은 것부터 · 이미 가진 것 먼저 셈). */
export function helperPick(offers: readonly { cid: string; size: number }[], capBytes: number, already: ReadonlySet<string> = new Set()): string[] {
  const uniq = new Map<string, number>();
  for (const o of offers) if (CID.test(o.cid) && Number.isSafeInteger(o.size) && o.size > 0 && !uniq.has(o.cid)) uniq.set(o.cid, o.size);
  let used = 0; const out: string[] = [];
  for (const [c, n] of uniq) if (already.has(c)) { used += n; out.push(c); }
  for (const [c, n] of [...uniq].filter(([c]) => !already.has(c)).sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1))) {
    if (used + n > capBytes) continue;
    used += n; out.push(c);
  }
  return out;
}

/** 여러 컴퓨터의 판매 기록을 주문(txid·lockPub)으로 한 번만 센다(전달됨이 이긴다). */
export function salesDedupe<T extends { txid: string; lockPub: string; state: string }>(lists: readonly (readonly T[])[]): T[] {
  const m = new Map<string, T>();
  for (const l of lists) for (const o of l) {
    const k = `${o.txid}|${o.lockPub}`, prev = m.get(k);
    if (!prev || (prev.state !== 'delivered' && o.state === 'delivered')) m.set(k, o);
  }
  return [...m.values()];
}

/* ── 보관 + 자동 전달(내 컴퓨터만): 창구 열쇠·상품 열쇠를 그 컴퓨터 열쇠로 잠가 건넨다 ── */

/** mine = 이 컴퓨터가 판정할 매니페스트 곡(자산 · 제목 · 매니페스트 cid — 데스크탑 MineItem 과 같은 칸). */
export type BundleMine = { asset: string; title: string; manifestCid: string };
export type DeliverBundle = { v: 1; door: string; keys: Record<string, string>; mine?: BundleMine[]; at: number };
const KEYNAME = /^[sp]\.[A-Za-z0-9._:-]{1,120}$/;

/** 판매 창구(문 열쇠를 가진 내 컴퓨터) → 지정 목록에서 deliver 인 내 다른 컴퓨터. */
export function sealDeliverBundle(doorSecret: Uint8Array, list: KeeperList, keeperPub: string, keys: Record<string, string>, at: number, nonce?: Uint8Array, mine: readonly BundleMine[] = []): NostrEvent {
  if (publicKeyOf(doorSecret) !== list.seller) throw new Error('seller');
  if (!list.keepers.some(k => k.pub === keeperPub && k.role === 'deliver')) throw new Error('not-deliver');
  for (const [n, h] of Object.entries(keys)) if (!KEYNAME.test(n) || !HEX64.test(h)) throw new Error('key');
  const body: DeliverBundle = { v: 1, door: hex(doorSecret), keys, ...(mine.length ? { mine: mine.slice(0, 500).map(m => ({ asset: m.asset, title: m.title.slice(0, 80), manifestCid: m.manifestCid })) } : {}), at };
  // 덮어쓰기 글(d = 받는 컴퓨터) — 릴레이가 들고 있고, 새로 건네면 바뀐다. 해제는 빈 열쇠로 다시 건넨다.
  return signEvent(doorSecret, { created_at: at, kind: KEEPER_BUNDLE_KIND, tags: [['d', `bundle:${keeperPub}`], ['p', keeperPub]], content: encrypt(JSON.stringify(body), conversationKey(doorSecret, keeperPub), nonce) });
}
/** 받는 내 컴퓨터: 지정 목록에서 내가 deliver 일 때만 연다. 창구 열쇠가 보낸 이와 같아야 한다. */
export function openDeliverBundle(keeperSecret: Uint8Array, raw: unknown, list: KeeperList): DeliverBundle | null {
  const e = checkEvent(raw, 262_144);
  const me = publicKeyOf(keeperSecret);
  if (!e || e.kind !== KEEPER_BUNDLE_KIND || e.pubkey !== list.seller || !list.keepers.some(k => k.pub === me && k.role === 'deliver')) return null;
  try {
    const b = JSON.parse(decrypt(e.content, conversationKey(keeperSecret, e.pubkey))) as DeliverBundle;
    if (b.v !== 1 || !HEX64.test(b.door) || publicKeyOf(hexToBytes(b.door)) !== list.seller) return null;
    if (!b.keys || !Object.entries(b.keys).every(([n, h]) => KEYNAME.test(n) && HEX64.test(h))) return null;
    return b;
  } catch { return null; }
}

/** 화면 경고(두 번째 확인) — 남의 컴퓨터에는 이 선택지를 보이지 않는다. */
export const DELIVER_WARNING = '이 컴퓨터에 판매 창구 열쇠와 상품 열쇠를 건네요. 이 컴퓨터를 가진 사람은 산 사람이 아니어도 곡을 열 수 있어요. 내 컴퓨터에만 켜세요. 언제든 끌 수 있지만, 이미 건넨 열쇠는 거둘 수 없어요.';
