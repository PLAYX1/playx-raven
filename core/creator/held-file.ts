/**
 * 결제 전에 잠긴 파일을 통째로 받아 이 기기에 들고 있기(12-17) — 「돈은 나갔는데 파일이 없다」를 없앤다. 폰·웹·데스크탑이 같이 쓰는 규칙.
 *   ① 서명된 문서의 크기·sha256 과 **전체 바이트**가 같을 때만 ② 저장한 것을 다시 읽어 같을 때만 「들고 있다」.
 *   산 뒤에는 이 사본으로 연다 → 판매자가 상품을 내리거나 사이트·판매자 컴퓨터가 꺼져도 이미 산 사람은 열쇠만 오면 끝까지 받는다.
 * 여기 있는 것은 잠긴 바이트뿐이다(열쇠·평문 없음). 저장 바탕·받기는 부르는 쪽이 넣는다. 순수 규칙.
 */
import { sha256Hex } from './bytes';
import type { VerifiedProductLock } from './product-lock';

/** 저장 바탕 — 이름 = 암호문 sha256. room = 지금 더 쓸 수 있는 바이트(모르면 null). */
export type HeldStore = {
  put(sha256: string, bytes: Uint8Array): Promise<void>;
  get(sha256: string): Promise<Uint8Array | null>;
  list(): Promise<{ sha256: string; at: number }[]>;
  drop(sha256: string): Promise<void>;
  room?(): Promise<number | null>;
  /** 지금 열린 보관함에 묶인 같은 자리 — 도중에 보관함이 바뀌면 던진다(여러 걸음짜리 정리에 쓴다). 없으면 보관함이 하나뿐인 곳. */
  pinned?(): HeldStore;
};
export type CipherFile = { sha256: string; size: number };
export type HoldProgress = (done: number, total: number) => void;
/** 전체를 받는 길(사이트 중계·판매자 주소). 크기가 다르거나 못 받으면 던진다. */
export type FetchCipher = (product: VerifiedProductLock, onProgress?: HoldProgress, signal?: AbortSignal) => Promise<Uint8Array>;

export const HOLD_TEXT = {
  unreachable: '파일을 끝까지 받지 못해 결제를 멈췄어요. 돈은 나가지 않았어요. 조금 뒤 다시 해 주세요.',
  mismatch: '받은 파일이 판매자가 서명한 파일과 달라 결제를 멈췄어요. 돈은 나가지 않았어요.',
  space: '이 기기에 저장 공간이 모자라 결제를 멈췄어요. 돈은 나가지 않았어요. 공간을 비운 뒤 다시 해 주세요.',
} as const;
export type HoldCode = keyof typeof HOLD_TEXT;
export class HoldError extends Error { constructor(readonly code: HoldCode) { super(HOLD_TEXT[code]); this.name = 'HoldError'; } }

/** 확인된 상품의 잠긴 파일 하나. 크기·지문이 문서에 없으면 null(미리 맞춰 볼 수 없다 = 팔 수 없다). */
export function cipherFileOf(product: VerifiedProductLock): CipherFile | null {
  const files = product.holder.lock.files as readonly { cipher?: { sha256?: unknown; size?: unknown } }[], c = files.length === 1 ? files[0].cipher : undefined;
  return c && typeof c.sha256 === 'string' && /^[a-f0-9]{64}$/.test(c.sha256) && Number.isSafeInteger(c.size) && (c.size as number) > 0 ? { sha256: c.sha256, size: c.size as number } : null;
}
/** 큰 파일은 브라우저의 빠른 해시로(화면이 멈추지 않게), 없으면 순수 구현. */
async function digest(b: Uint8Array): Promise<string> {
  const subtle = (globalThis as { crypto?: { subtle?: { digest?(name: string, data: Uint8Array): Promise<ArrayBuffer> } } }).crypto?.subtle;
  if (b.length > 1024 * 1024 && subtle?.digest) try { return [...new Uint8Array(await subtle.digest('SHA-256', b))].map(x => x.toString(16).padStart(2, '0')).join(''); } catch { /* 아래로 */ }
  return sha256Hex(b);
}
const same = async (b: Uint8Array | null, f: CipherFile): Promise<boolean> => !!b && b.length === f.size && await digest(b) === f.sha256;
/** 들고 있는 사본(지문이 맞을 때만). */
export async function heldCipher(store: HeldStore, product: VerifiedProductLock): Promise<Uint8Array | null> {
  const f = cipherFileOf(product);
  if (!f) return null;
  const b = await store.get(f.sha256).catch(() => null);
  return await same(b, f) ? b : null;
}
/**
 * 통째로 받아 맞춰 보고 저장하고 다시 읽어 본다. 하나라도 안 되면 HoldError — 부르는 쪽은 **돈을 보내지 않는다**.
 * 공간은 잠긴 사본 + 연 사본 둘을 둘 만큼 있는지 먼저 본다.
 */
export async function holdCipher(p: { store: HeldStore; product: VerifiedProductLock; fetch: FetchCipher; onProgress?: HoldProgress; signal?: AbortSignal }): Promise<CipherFile> {
  const f = cipherFileOf(p.product);
  if (!f) throw new HoldError('mismatch');
  if (await heldCipher(p.store, p.product)) { p.onProgress?.(f.size, f.size); return f; }
  const room = await p.store.room?.().catch(() => null) ?? null;
  if (room !== null && room < f.size * 2 + 1024 * 1024) throw new HoldError('space');
  let bytes: Uint8Array;
  try { bytes = await p.fetch(p.product, p.onProgress, p.signal); } catch { throw new HoldError('unreachable'); }
  if (!await same(bytes, f)) throw new HoldError('mismatch');
  try { await p.store.put(f.sha256, bytes); } catch { throw new HoldError('space'); }
  if (!await heldCipher(p.store, p.product)) { await p.store.drop(f.sha256).catch(() => {}); throw new HoldError('space'); }
  return f;
}
/** 조각 읽기(offset, length) → 전체 바이트. 조각은 셋씩 나란히, 하나라도 실패하면 던진다(다시 해 보기는 읽는 쪽이 한다). */
export async function fetchInParts(read: (offset: number, length: number, signal?: AbortSignal) => Promise<Uint8Array>, size: number, o: { onProgress?: HoldProgress; signal?: AbortSignal; part?: number; parallel?: number } = {}): Promise<Uint8Array> {
  const part = o.part ?? 1024 * 1024, out = new Uint8Array(size), count = Math.ceil(size / part);
  let next = 0, done = 0, stop = false;
  const worker = async () => {
    while (next < count && !stop) {
      const n = next++, at = n * part, length = Math.min(part, size - at);
      if (o.signal?.aborted) throw new Error('aborted');
      const b = await read(at, length, o.signal).catch(e => { stop = true; throw e; });
      if (b.length !== length) { stop = true; throw new Error('part-size'); }
      out.set(b, at); done += length; o.onProgress?.(done, size);
    }
  };
  await Promise.all(Array.from({ length: Math.min(o.parallel ?? 3, count) }, worker));
  return out;
}
export const HELD_KEEP_MS = 24 * 60 * 60_000;
/** 결제하지 않고 남은 사본 치우기 — 끝나지 않은 주문이 쓰는 것과 하루 안에 받은 것은 남긴다. */
export async function tidyHeld(store: HeldStore, inUse: ReadonlySet<string>, now: number): Promise<void> {
  for (const x of await store.list()) if (!inUse.has(x.sha256) && now - x.at > HELD_KEEP_MS) await store.drop(x.sha256).catch(() => {});
}
/** 메모리 바탕(시험·네이티브 자리표시). */
export function memoryHeldStore(now: () => number = () => Date.now()): HeldStore & { size(): number } {
  const m = new Map<string, { at: number; bytes: Uint8Array }>();
  return { put: async (s, b) => { m.set(s, { at: now(), bytes: b.slice() }); }, get: async s => m.get(s)?.bytes.slice() ?? null, list: async () => [...m].map(([sha256, v]) => ({ sha256, at: v.at })), drop: async s => { m.delete(s); }, size: () => m.size };
}
