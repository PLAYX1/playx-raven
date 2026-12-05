import { sha256Hex } from './bytes';
import { decryptToMemory, openLockGrant } from './lock';
import { LOCK_CHUNK_BYTES, LOCK_DELIVER, LOCK_SCHEME, LOCK_WRAP, lockCipherSize, type LockSection } from './manifest';

/*
 * 곡 링크(/m/) 판매의 「잠긴 전곡 파일」 자리(12-06 대표 「노래는 어디에 저장되어 있어?」 · 대표 규칙: 파는 파일은 판매자 자기 데스크탑에만).
 *
 *   · 전곡은 RV-LOCK 암호문만, **판매자 자기 레이븐볼트 데스크탑 IPFS(kubo)** 에 붙잡아 둔다 — 곡을 올릴 때 이미 만든 그 암호문(매니페스트 잠금 칸 cid).
 *     대표의 N100 키오스크(24시간 켜진 두 번째 데스크탑)도 같은 CID 를 붙잡는 상시 판매자 노드로 쓸 수 있다. 사이트·회사 서버·공개 Blossom 에는 두지 않는다.
 *   · 내주는 길 = 오락실 게임과 같은 판매자 게이트웨이: 판매자 상태판(31407)의 gw 주소의 /ipfs/<cid> — 데스크탑은 자기가 붙잡은 내 곡 CID 만 내준다
 *     (arcade_gw serves · server.rs ipfs_relay offline cat). 웹 지갑은 사이트의 같은 출처 중계를 거친다(오락실 /arcade/ipfs/ 와 같은 방식).
 *   · 곡 목록·상품 칸에는 암호문 cid + sha256 + 크기 + 공개 잠금 정보만. 원본(마스터)·상품 열쇠 K 는 데스크탑 밖으로 나가지 않는다.
 *   · 열쇠는 오직 판매 창구의 Nostr 열쇠 글로. 손님 레이븐볼트는 연 뒤 자기 보관함에 사본을 둔다.
 */

const HEX64 = /^[a-f0-9]{64}$/;
const CID = /^(Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{58,100})$/;

/** 곡 목록 항목에 붙는 전달 정보(전부 공개 값). */
export type LinkDeliver = {
  v: 1;
  /** 잠금 이름 = 판매자 매니페스트 자산(열람 요청 RVLQ1 의 asset) */
  asset: string;
  /** 판매자 창구 공개키(Nostr, x-only 64 hex) — 데스크탑 auto_deliver_state.doorPub */
  door: string;
  /** 공개 잠금 칸(매니페스트 lock 그대로 — keyId·조각 크기·평문 크기·평문 sha256) */
  lock: LockSection;
  /** 판매자 데스크탑 IPFS 의 잠긴 전곡 파일(= lock.files[0].cid) */
  file: { cid: string; sha256: string; size: number };
};

/** 데스크탑: 곡 하나의 암호문(내 IPFS 에 붙잡은 그 바이트) → 곡 목록·상품 칸 deliver. 평문은 다루지 않는다. */
export function linkDeliverEntry(p: { asset: string; lock: LockSection; cipher: Uint8Array; door: string }): LinkDeliver {
  if (!HEX64.test(p.door)) throw new Error('door');
  if (!p.lock || p.lock.files.length !== 1) throw new Error('lock-files');
  const f = p.lock.files[0];
  if (p.cipher.length !== lockCipherSize(f.plainSize)) throw new Error('cipher-size');
  return { v: 1, asset: p.asset, door: p.door, lock: p.lock, file: { cid: f.cid, sha256: sha256Hex(p.cipher), size: p.cipher.length } };
}

/** 곡 목록에서 읽은 deliver 칸 검사(모양만 — 진짜 확인은 열 때 sha256·keyId·조각 인증·평문 해시). 틀리면 null. */
export function checkLinkDeliver(v: unknown): LinkDeliver | null {
  const d = v as LinkDeliver | null;
  if (!d || typeof d !== 'object' || d.v !== 1 || typeof d.asset !== 'string' || !d.asset || d.asset.length > 100 || !HEX64.test(d.door)) return null;
  const l = d.lock, f = d.file;
  if (!l || l.scheme !== LOCK_SCHEME || l.chunk !== LOCK_CHUNK_BYTES || l.wrap !== LOCK_WRAP || !/^[a-f0-9]{32}$/.test(l.keyId) || !Array.isArray(l.deliver)
    || !l.deliver.every(x => (LOCK_DELIVER as readonly string[]).includes(x)) || !Array.isArray(l.files) || l.files.length !== 1) return null;
  const lf = l.files[0];
  if (!lf || typeof lf.path !== 'string' || !Number.isSafeInteger(lf.plainSize) || lf.plainSize < 0 || !HEX64.test(lf.plainSha256)) return null;
  if (!f || !CID.test(f.cid) || f.cid !== lf.cid || !HEX64.test(f.sha256) || f.size !== lockCipherSize(lf.plainSize)) return null;
  return d;
}

/** 판매자 게이트웨이들에서 잠긴 파일을 받는다(앞에서부터 · 크기·sha256 이 맞는 첫 답). 게이트웨이는 믿지 않는다. */
export async function fetchSellerFile(p: { file: LinkDeliver['file']; gateways: readonly string[]; fetch: (url: string) => Promise<{ status: number; bytes(): Promise<Uint8Array> }> }): Promise<Uint8Array> {
  for (const gw of p.gateways) {
    try {
      const r = await p.fetch(`${gw.replace(/\/+$/, '')}/ipfs/${p.file.cid}`);
      if (r.status !== 200) continue;
      const b = await r.bytes();
      if (b.length === p.file.size && sha256Hex(b) === p.file.sha256) return b;
    } catch { /* 다음 게이트웨이 */ }
  }
  throw new Error('file-unavailable');
}

/** 손님: 열쇠 글을 받은 뒤 잠긴 파일을 받아 연다(sha256 → 열쇠 글 풀기(keyId 확인) → 조각마다 인증 → 평문 해시). 상품 열쇠는 끝나면 0 으로 지운다. */
export async function openLinkSong(p: { deliver: LinkDeliver; grant: string; txid: string; lockPriv: Uint8Array; fetchBytes: (file: LinkDeliver['file']) => Promise<Uint8Array> }): Promise<Uint8Array> {
  const d = checkLinkDeliver(p.deliver);
  if (!d) throw new Error('deliver');
  const bytes = await p.fetchBytes(d.file);
  if (bytes.length !== d.file.size || sha256Hex(bytes) !== d.file.sha256) throw new Error('file-hash');
  const holder = { asset: d.asset, lock: d.lock };
  const key = openLockGrant({ grantText: p.grant, manifest: holder, txid: p.txid, lockPriv: p.lockPriv });
  try { return await decryptToMemory({ key, asset: d.asset, file: d.lock.files[0], read: async (o, n) => bytes.slice(o, o + n) }); } finally { key.fill(0); }
}
