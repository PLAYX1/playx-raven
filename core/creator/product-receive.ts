/**
 * 산 파일(곡·책·디지털) 받기 — 잠긴 상품 읽기·결제 전 파일 점검·열람 요청·열쇠 확인·열기·받기 상태. 폰·웹·데스크탑이 같이 쓰는 한 벌.
 * 12-17 phone/ui/store 의 music-adapter·file-adapter 에서 **그대로** 옮겼다(규칙·문구 안 바뀜). 새 암호·새 계산 없음.
 * 네트워크는 부르는 쪽이 넣는다(fetchRange·read). 열람 개인키·상품 열쇠는 기록하지 않고 다 쓰면 지운다.
 */
import { x25519 } from '@noble/curves/ed25519';
import { deliveryConfirmations } from './auto-deliver';
import type { DownloadWindow } from './download-terms';
import { FILE_CHECK_SAY, checkLockFiles, type FetchRange, type FileCheckFailCode } from './file-check';
import { LockError, createLockRequest, decryptToMemory, newLockKeypair, type LockKeypair, type Rng } from './lock';
import type { OrderPreimage } from './product-doc';
import type { FileProductKind } from './product-file';
import { encodeProductLockRequest, openProductLockGrant, productDownloadWindow, productLockAsset, verifyProductLock, type VerifiedProductLock } from './product-lock';
import type { ProductLockSection } from './product-lock-shape';
import { DISPLAY_MIN_CONFIRMATIONS, FINAL_MIN_CONFIRMATIONS } from '../receipts';

/** 곡 파일 크기 상한 = core 매니페스트 lock 칸의 plainSize 상한(200MB)과 같은 값. */
export const SONG_MAX_BYTES = 200 * 1024 * 1024;
/** 6 확인이 된 뒤 판매자 열쇠를 이만큼 기다려도 안 오면 「파일이 안 열려요」 안내로 바꾼다. 기본 24시간(판매자 앱이 켜져 있어야 열쇠가 나간다). 대표 결정. */
export const SONG_KEY_WAIT_MS = 24 * 60 * 60 * 1000;
/** 잠금 이름 = core productLockAsset(「RVP1:<상품 ID>」, lock 의 asset 자리). */
export const songLockLabel = (productId: string): string => productLockAsset(productId);

/* ── 잠긴 상품 읽기·결제 전 파일 점검 ───────────────────────────── */

/** 구매 확인 화면의 곡 파일 상태. checking = 확인 중, ok = 받을 수 있어요, fail = 받을 수 없어요(이유). */
export type SongFileCheck = { state: 'checking' } | { state: 'ok'; url: string } | { state: 'fail'; code: FileCheckFailCode; reason: string };
export const SONG_FILE_CHECKING: SongFileCheck = Object.freeze({ state: 'checking' });
/** 점검 결과 문구(한국어 원문 — 화면이 말() 로 번역). */
export const SONG_FILE_TEXT = FILE_CHECK_SAY;
/**
 * 확인된 잠긴 곡 문서의 파일 위치를 core checkLockFiles 로 점검한다(네트워크는 주입 fetchRange). fetchRange 가 없으면 받을 수 없음(unreachable).
 * 문서가 잠긴 곡이 아니거나 서명이 맞지 않으면 'no-location'.
 */
export async function checkSongFile(doc: unknown, productId: string, fetchRange: FetchRange | undefined, signal?: AbortSignal, gateways?: readonly string[]): Promise<SongFileCheck> {
  const fail = (code: FileCheckFailCode): SongFileCheck => ({ state: 'fail', code, reason: FILE_CHECK_SAY[code] });
  const v = readSongProduct(doc, productId);
  if (!v) return fail('no-location');
  if (!fetchRange) return fail('unreachable');
  const r = await checkLockFiles(v.holder.lock as ProductLockSection, fetchRange, signal, gateways);
  if (r.ok) { const first = r.files[0]?.result; return { state: 'ok', url: first && first.ok ? first.url : '' }; }
  return fail(r.code === 'ok' ? 'unreachable' : r.code);
}
/** 받은 상품 문서 → 서명·상품 ID 를 core 로 확인한 잠긴 곡(파일 하나). 맞지 않으면 null. */
export function readSongProduct(doc: unknown, productId: string): VerifiedProductLock | null {
  try {
    const v = verifyProductLock(doc, { expectedId: productId });
    const f = v.holder.lock.files;
    return f.length === 1 && f[0].plainSize <= SONG_MAX_BYTES ? v : null;
  } catch { return null; }
}
/** 이 곡에 필요한 확인 수(서명 확인된 상품 문서의 값으로 — 12-05 공통 규칙). 문서를 못 읽으면 FINAL(6). */
export function songDeliveryNeed(doc: unknown, productId: string): number {
  const v = readSongProduct(doc, productId);
  return v ? deliveryConfirmations(v.doc.price) : FINAL_MIN_CONFIRMATIONS;
}
export function songDownloadWindow(doc: unknown, productId: string, paidAt: number, now: number): DownloadWindow | null {
  const v = readSongProduct(doc, productId);
  return v ? productDownloadWindow(v, paidAt, now) : null;
}

/* ── 받기 상태 ───────────────────────────────────────────────────── */

export type DeliveryStage = 'sent' | 'confirming' | 'waiting-key' | 'openable' | 'opened' | 'stuck';
export type DeliveryInput = { confirmations: number; grantReady: boolean; opened: boolean; openFailed: string | null; finalSinceMs: number | null;
  /** 열쇠를 기다릴 확인 수(core/market/song-sale-rules songDeliveryConfirmations — 10,000 RVN 이하 1). 없으면 FINAL(6). */ need?: number };
export type DeliveryView = {
  stage: DeliveryStage; confirmations: number; need: number; shown: boolean; reason: string | null;
  /** 다시 받기 기간(core downloadWindow). 없으면(옛 화면 값) 칸을 숨긴다. */
  download?: DownloadWindow | null;
  /** 이 기기 보관함에 받아 둔 사본이 있나. null = 이 기기는 보관 기능이 없음. */
  saved?: boolean | null;
  fileKind?: FileProductKind; ext?: string; // 12-17 책·디지털 파일이면 종류와 확장자(곡이면 없음)
};
/** 열기 가능이 되면 한 번 자동으로 내려받아 보관한다 — 아직 시도하지 않았고, 기간이 닫히지 않았고, 아직 보관 사본이 없을 때만. */
export const shouldAutoSave = (v: DeliveryView | null, tried: boolean): boolean =>
  !!v && !tried && v.stage === 'openable' && v.download?.status !== 'closed' && v.saved !== true;
/**
 * 받기 상태. 확인 수 기준은 core 한 곳: 화면 표시 DISPLAY(1) · 확정 = 곡 값으로(core auto-deliver deliveryConfirmations — 10,000 RVN 이하 1, 넘으면 FINAL 6). 0 확인은 어느 쪽에서도 통과가 아니다.
 * 열쇠는 그 확인 뒤에만 판매자 앱·판매 창구가 내준다. 열기 실패·오래 기다림 = stuck.
 */
export function deliveryView(d: DeliveryInput): DeliveryView {
  const n = Math.max(0, Math.floor(Number.isFinite(d.confirmations) ? d.confirmations : 0));
  const need = Number.isSafeInteger(d.need) && d.need! >= DISPLAY_MIN_CONFIRMATIONS && d.need! <= FINAL_MIN_CONFIRMATIONS ? d.need! : FINAL_MIN_CONFIRMATIONS;
  const base = { confirmations: Math.min(n, need), need, shown: n >= DISPLAY_MIN_CONFIRMATIONS, reason: null };
  if (d.opened) return { ...base, stage: 'opened' };
  if (d.openFailed) return { ...base, stage: 'stuck', reason: d.openFailed };
  if (n < DISPLAY_MIN_CONFIRMATIONS) return { ...base, stage: 'sent' };
  // 12-05: need = 곡 값 기준(작은 값 1확인). 그 전에는 열쇠가 와도 열기 단계가 아니다(기준 전 열쇠는 믿지 않는다).
  if (n < need) return { ...base, stage: 'confirming' };
  if (d.grantReady) return { ...base, stage: 'openable' };
  if (d.finalSinceMs !== null && d.finalSinceMs >= SONG_KEY_WAIT_MS) return { ...base, stage: 'stuck', reason: '판매자가 아직 열쇠를 보내지 않았어요.' };
  return { ...base, stage: 'waiting-key' };
}

/* ── 열람 요청·열쇠 확인·열기 ───────────────────────────────────── */

/**
 * 열람 요청 글(구매자가 판매자에게 보내는 RVPQ1 글) = 결제한 주소가 서명한 열람 요청(core createLockRequest) + 주문 원문(판매자가 메모·출력을 대조).
 */
export async function songRequest(p: { productId: string; txid: string; order: OrderPreimage; nowSec: number; sign: (m: string) => Promise<string>; rng?: Rng; keypair?: LockKeypair | null }): Promise<{ text: string; keypair: LockKeypair }> {
  const keypair = p.keypair ?? newLockKeypair(p.rng);
  const request = await createLockRequest({ asset: songLockLabel(p.productId), txid: p.txid, lockPub: keypair.pub, at: p.nowSec, sign: p.sign });
  return { text: encodeProductLockRequest(request, p.order), keypair };
}
/** 보관한 열람 개인키 → 공개키(core newLockKeypair 와 같은 X25519 공개키 계산). */
export const lockPubOf = (priv: Uint8Array): string => Array.from(x25519.getPublicKey(priv), b => b.toString(16).padStart(2, '0')).join('');
const OPEN_PROBLEM: Partial<Record<LockError['code'], string>> = {
  grant: '받은 열쇠 글이 이 구매와 맞지 않아요. 판매자에게 다시 받아 주세요.',
  'wrong-key': '판매자가 보낸 열쇠가 이 곡과 맞지 않아요.',
  asset: '다른 상품의 열쇠예요.',
  chunk: '파일이 깨졌거나 바뀌었어요. 다시 받아 볼게요.',
  'plain-hash': '파일이 깨졌거나 바뀌었어요. 다시 받아 볼게요.',
  'too-big': '이 기기에서 열기에는 파일이 너무 커요.',
};
export const openProblem = (e: unknown): string => e instanceof LockError && OPEN_PROBLEM[e.code] || '파일을 열지 못했어요. 다시 해 주세요.';
/**
 * 열쇠 글을 풀고(core openProductLockGrant — 서명된 상품 문서의 잠금·결제 txid·열쇠 지문 묶음 확인) 곡을 메모리로 연다(core decryptToMemory — 조각 인증·전체 해시).
 */
export async function openSong(p: { product: VerifiedProductLock; txid: string; grantText: string; lockPriv: Uint8Array; read: (offset: number, length: number) => Promise<Uint8Array> }): Promise<Uint8Array> {
  const key = openProductLockGrant({ grantText: p.grantText, product: p.product, txid: p.txid, lockPriv: p.lockPriv });
  try { return await decryptToMemory({ key, asset: p.product.holder.asset, file: p.product.holder.lock.files[0], read: p.read }); } finally { key.fill(0); }
}
/** 12-17 받은 열쇠 글이 정말 이 상품·이 결제의 것인지만 본다(core 가 확인, 열쇠는 바로 지운다). 아니면 던진다 — 틀린 열쇠를 보관하지 않으려고. */
export function checkSongGrant(p: { product: VerifiedProductLock; txid: string; grantText: string; lockPriv: Uint8Array }): void {
  try { openProductLockGrant(p).fill(0); } catch { throw new Error('받은 열쇠 글이 이 구매와 맞지 않아요. 판매자에게 다시 받아 주세요.'); }
}
