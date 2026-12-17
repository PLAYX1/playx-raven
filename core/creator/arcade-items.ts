import { canonicalJson, plain, sha256Hex, utf8, type Loose } from './bytes';
import { MAX_PRICE_ATOMS } from './trade-primitives';
import { splitPrice } from '../game-registry/platform-fee';
import type { VerifiedArcadeProduct } from './arcade-product';

/*
 * 오락실 게임 안 「한 번 사면 계속 열리는 것」(rv-app-item v1 · 페이블 12-07) — 값표. 순수 함수(네트워크·키·송금 없음).
 *
 * 🔴 왜 상품 문서(x.arcade.items)가 아닌가:
 *   arcade-product.ts 는 데스크탑 저장소(PLAYX1/playx-raven core/creator/vendor-sha256.json)에 해시로 고정된 파일이고,
 *   validateArcadeProduct 는 모르는 칸을 모두 거절한다(x.arcade 도 칸 목록이 정확해야 한다). 문서에 items 칸을 더하면
 *   이 판 이전의 폰·웹·데스크탑이 그 게임 문서 전체를 버린다(게임이 목록에서 사라진다).
 *   → 값표는 게임 폴더 안 파일 하나(ARCADE_ITEMS_FILE)로 둔다. 그 파일의 sha256·크기는 이미 서명된 files[] 에 들어 있어
 *     **서명이 덮는다**(바꾸면 문서 서명이 깨진다). 옛 확인기는 그냥 파일 하나로 보고 지나간다(무시). arcade-product.ts 는 한 글자도 안 바꾼다.
 *
 * 파일 모양(엄격 — 모르는 칸·빠진 칸 거절):
 *   { "format":"rv-arcade-items", "v":1, "items":[ { "id":"gold-sword", "priceSats":"50000000", "title":"Gold sword" }, … ] }
 *   · id = 게임이 부르는 이름(소문자·숫자·하이픈, 1~32자). 같은 id 두 번 안 됨.
 *   · priceSats = atoms 정수 문자열(0 안 됨 — 무료면 값표에 둘 까닭이 없다). 나누기는 게임 결제와 같은 규칙(splitPrice · 문서 feeBps).
 *   · title = 판매자가 쓴 이름(번역하지 않는다).
 *   받는 주소는 이 파일에 없다 — 늘 서명 문서의 payTo. 수수료 주소는 코드 고정.
 *   잠긴 파일(lock.paths)이면 거절(암호문이라 읽을 수 없다).
 *
 * 불변: 게임은 id 만 보낸다. 값·받는 곳·이름은 여기(서명이 덮는 파일)에서만 찾는다.
 */

export const ARCADE_ITEMS_FILE = 'rv-items.json';
export const ARCADE_ITEMS_FORMAT = 'rv-arcade-items';
export const ARCADE_ITEMS_LIMITS = Object.freeze({ fileBytes: 16 * 1024, items: 50, title: 60 });
export const ARCADE_ITEM_ID = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;

export type ArcadeItem = { id: string; priceSats: string; title: string };
/** 확인된 값표. bytes = 서명된 sha256 과 맞은 파일 바이트 그대로(결제 직전에 다시 확인할 때 쓴다). */
export type ArcadeItems = { productKey: string; items: ReadonlyMap<string, ArcadeItem>; bytes: Uint8Array };

export type ArcadeItemsErrorCode = 'items-none' | 'items-locked' | 'items-hash' | 'items-json' | 'items-shape' | 'items-id' | 'items-price' | 'items-title' | 'items-too-large';
export class ArcadeItemsError extends Error {
  constructor(readonly code: ArcadeItemsErrorCode, readonly detail = '') { super(detail ? `${code}: ${detail}` : code); this.name = 'ArcadeItemsError'; }
}
const fail = (code: ArcadeItemsErrorCode, detail = ''): never => { throw new ArcadeItemsError(code, detail); };
const SATS = /^[1-9]\d{0,17}$/;
const keysAre = (o: Record<string, Loose>, keys: string) => Object.keys(o).sort().join() === keys.split(',').sort().join();
const text = (s: unknown, max: number): s is string => typeof s === 'string' && s.length >= 1 && s.length <= max && s === s.normalize('NFC') && s.trim() === s &&
  !/[\u0000-\u001f\u007f‪-‮⁦-⁩]/.test(s);

/** 서명 문서의 files[] 에 값표 파일이 있나(있어도 잠겼으면 false). */
export function arcadeHasItems(doc: { files: readonly { path: string }[]; lock?: { paths: readonly string[] } }): boolean {
  return doc.files.some(f => f.path === ARCADE_ITEMS_FILE) && !(doc.lock?.paths ?? []).includes(ARCADE_ITEMS_FILE);
}

/**
 * 받은 파일 바이트 → 확인된 값표. 서명이 확인된 문서(v)의 files[] 에 적힌 크기·sha256 과 정확히 같아야 한다.
 * 어디서 받았는지(사이트·게이트웨이·zip)는 믿지 않는다 — 바이트는 서명된 해시로만 믿는다.
 */
export function arcadeItemsFromFile(v: VerifiedArcadeProduct, bytes: Uint8Array): ArcadeItems {
  const entry = v.doc.files.find(f => f.path === ARCADE_ITEMS_FILE);
  if (!entry) return fail('items-none');
  if ((v.doc.lock?.paths ?? []).includes(ARCADE_ITEMS_FILE)) fail('items-locked');
  if (!(bytes instanceof Uint8Array) || bytes.length !== entry.size || sha256Hex(bytes) !== entry.sha256) fail('items-hash');
  if (bytes.length > ARCADE_ITEMS_LIMITS.fileBytes) fail('items-too-large');
  let raw: unknown;
  try { raw = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)); } catch { return fail('items-json'); }
  if (!plain(raw) || !keysAre(raw, 'format,v,items') || raw.format !== ARCADE_ITEMS_FORMAT || raw.v !== 1) return fail('items-shape');
  const list = raw.items as unknown;
  if (!Array.isArray(list) || list.length < 1 || list.length > ARCADE_ITEMS_LIMITS.items) return fail('items-shape', 'count');
  const items = new Map<string, ArcadeItem>();
  for (const it of list as Loose[]) {
    if (!plain(it) || !keysAre(it, 'id,priceSats,title')) fail('items-shape', 'item');
    if (typeof it.id !== 'string' || !ARCADE_ITEM_ID.test(it.id) || items.has(it.id)) fail('items-id', String(it.id).slice(0, 40));
    if (typeof it.priceSats !== 'string' || !SATS.test(it.priceSats) || BigInt(it.priceSats) > MAX_PRICE_ATOMS) fail('items-price', it.id);
    try { splitPrice(it.priceSats, v.doc.feeBps); } catch { fail('items-price', it.id); }
    if (!text(it.title, ARCADE_ITEMS_LIMITS.title)) fail('items-title', it.id);
    items.set(it.id, { id: it.id, priceSats: it.priceSats, title: it.title });
  }
  return { productKey: v.key, items, bytes };
}

/** 값표 파일 바이트 만들기(판매자 도구·시험). 정본 JSON(키 정렬·공백 없음). */
export function encodeArcadeItems(items: readonly ArcadeItem[]): Uint8Array {
  return utf8(canonicalJson({ format: ARCADE_ITEMS_FORMAT, v: 1, items: items.map(i => ({ id: i.id, priceSats: i.priceSats, title: i.title })) }));
}
