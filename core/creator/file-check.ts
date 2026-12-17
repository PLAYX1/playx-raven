import { sha256Hex } from './bytes';
import { cipherFetchTargets, cipherLocationProblem, isSellerFileUrl, type CipherLocation } from './media-ref';
import { productLockCipherSize, type ProductLockSection } from './product-lock-shape';

/*
 * 결제 전 곡 파일(암호문) 확보 점검 — 결정문 §38 「Fable 절충안을 최소선」. 순수 함수 + 주입형 네트워크(fetchRange). fetch 를 직접 부르지 않는다.
 *
 *   · 암호문 크기 ≤ FILE_CHECK_FULL_MAX_BYTES(8MiB): 전체를 받아 크기·sha256 이 서명된 cipher 칸과 같은지.
 *   · 그보다 크면: 첫 조각·끝 조각(각 FILE_CHECK_EDGE_BYTES = 64KiB)을 HTTP Range 로 받아, 응답 전체 크기(Content-Range 의 total)가
 *     서명된 크기와 같은지·받은 길이가 요청한 길이와 같은지만 본다. 이때는 내용 해시를 맞춰 볼 수 없다.
 *     RV-LOCK 조각은 AEAD(열쇠가 있어야 인증 확인) 라 결제 전(열쇠 없음)에는 조각 인증을 쓸 수 없다 — 조각 인증·전체 해시는
 *     결제 뒤 받기(lock.ts decryptToSink)와 verifyDownloadedCipher 가 본다.
 *   · 위치가 여럿이면 순서대로 시험하고 **하나라도 통과하면 ok**(통과한 위치를 돌려준다). CORS 막힘·죽은 링크(§38 2차 위험)는 fetchRange 가
 *     던지는 오류로 오고 'unreachable' 로 센다.
 *   · 「통과」는 파일이 그 자리에 있다는 뜻일 뿐이다 — 올바른 곡·올바른 열쇠라는 뜻이 아니다(§38 Sol). 화면도 그렇게 말한다.
 *   · IPFS 위치(선택 칸 ipfs, 레인 U): 판매자 https 다음에 `<게이트웨이>/ipfs/<cid>` 주소를 같은 규칙으로 시험한다(media-ref cipherFetchTargets).
 *     게이트웨이는 믿지 않는다 — 판정은 위와 똑같이 서명된 sha256·크기로만. 전부 실패하면 'relay-unreachable'(판매자 컴퓨터·연결 통로 문제일 수 있다는
 *     정직한 안내), 받을 길(판매자 https·게이트웨이)이 하나도 없으면 'no-relay'(앱·문서 모두 게이트웨이 없음).
 */

/** 전체 해시로 점검하는 상한(바이트, 이하 포함). 🔶 §38 Fable 절충 값 — 대표 확인 전 파라미터. */
export const FILE_CHECK_FULL_MAX_BYTES = 8 * 1024 * 1024;
/** 큰 파일에서 받는 첫·끝 조각 길이(바이트). */
export const FILE_CHECK_EDGE_BYTES = 64 * 1024;

/** 받은 응답. status = HTTP 상태, totalSize = 206 이면 Content-Range 의 전체 크기, 200 이면 Content-Length(모르면 null). */
export type RangeReply = { status: number; bytes: Uint8Array; totalSize: number | null };
/**
 * 주입 네트워크. range = null 이면 전체(GET), 아니면 start..end(양 끝 포함) Range 요청. 연결 실패·CORS 막힘·시간 초과는 **던진다**.
 * 구현은 range 가 있는데 200(전체)이 오면 그 자리에서 받기를 멈추는 편이 좋다(큰 파일을 통째로 받지 않게).
 */
export type FetchRange = (url: string, range: { start: number; end: number } | null, signal?: AbortSignal) => Promise<RangeReply>;

export type FileCheckCode = 'ok' | 'unreachable' | 'hash-mismatch' | 'size-mismatch' | 'range-unsupported' | 'ssrf-blocked';
export type FileCheckFailCode = Exclude<FileCheckCode, 'ok'> | 'no-location' | 'relay-unreachable' | 'no-relay';
export type FileCheckMode = 'full' | 'edge';
export type LocationCheck = { url: string; code: FileCheckCode; mode: FileCheckMode | null };
export type FileCheckResult =
  | { ok: true; code: 'ok'; url: string; mode: FileCheckMode; tried: LocationCheck[] }
  | { ok: false; code: FileCheckFailCode; tried: LocationCheck[] };

/** 쉬운 한국어 안내(화면은 말() 로 번역해 그린다). */
export const FILE_CHECK_SAY: Readonly<Record<FileCheckFailCode | 'ok' | 'checking', string>> = Object.freeze({
  checking: '곡 파일이 판매자가 올린 곳에 있는지 확인하고 있어요.',
  ok: '곡 파일을 받을 수 있어요.',
  unreachable: '판매자가 올린 곳에서 곡 파일을 받지 못했어요. 링크가 끊겼거나 막혀 있어요.',
  'hash-mismatch': '올린 곳의 곡 파일이 판매자가 서명한 파일과 달라요.',
  'size-mismatch': '올린 곳의 곡 파일 크기가 판매자가 서명한 크기와 달라요.',
  'range-unsupported': '올린 곳이 파일 일부 받기를 지원하지 않아 미리 확인할 수 없어요.',
  'ssrf-blocked': '판매자가 적은 파일 주소는 쓸 수 없는 주소예요.',
  'no-location': '이 곡에는 파일을 받을 주소가 적혀 있지 않아요.',
  'relay-unreachable': '지금은 곡 파일을 받을 수 없어요. 판매자의 컴퓨터가 꺼져 있거나 연결 통로가 막혀 있을 수 있어요. 나중에 다시 해 보세요.',
  'no-relay': '이 곡 파일을 받을 연결 통로가 아직 정해지지 않았어요.',
});

/** 여러 위치가 모두 실패했을 때 대표로 보일 이유(앞일수록 우선 — 「파일이 다르다」가 「안 열린다」보다 중요하다). */
const FAIL_ORDER: readonly FileCheckCode[] = ['hash-mismatch', 'size-mismatch', 'range-unsupported', 'unreachable', 'ssrf-blocked'];

async function call(fetchRange: FetchRange, url: string, range: { start: number; end: number } | null, signal?: AbortSignal): Promise<RangeReply | null> {
  try {
    const r = await fetchRange(url, range, signal);
    return r && typeof r.status === 'number' && r.bytes instanceof Uint8Array ? r : null;
  } catch { return null; }
}

/** 받은 조각 응답 하나를 판정. null = 통과. */
function edgeProblem(r: RangeReply | null, start: number, end: number, size: number): FileCheckCode | null {
  if (!r) return 'unreachable';
  if (r.status === 416) return 'size-mismatch';                 // 범위가 파일 밖 = 파일이 서명보다 짧다
  if (r.status === 200) return 'range-unsupported';             // Range 무시(통째로 보냄)
  if (r.status !== 206) return 'unreachable';
  if (r.totalSize === null || !Number.isSafeInteger(r.totalSize)) return 'range-unsupported';
  if (r.totalSize !== size) return 'size-mismatch';
  if (r.bytes.length !== end - start + 1) return 'size-mismatch';
  return null;
}

/** 위치 하나 점검. */
export async function checkCipherAt(url: string, loc: Pick<CipherLocation, 'sha256' | 'size'>, fetchRange: FetchRange, signal?: AbortSignal): Promise<LocationCheck> {
  // 받을 수 없는 주소(내부 이름·IP·계정·포트·자격증명·http 등)는 요청 자체를 하지 않는다.
  if (!isSellerFileUrl(url)) return { url: String(url), code: 'ssrf-blocked', mode: null };
  const size = loc.size;
  if (size <= FILE_CHECK_FULL_MAX_BYTES) {
    const r = await call(fetchRange, url, null, signal);
    if (!r || r.status !== 200) return { url, code: 'unreachable', mode: 'full' };
    if (r.bytes.length !== size || (r.totalSize !== null && r.totalSize !== size)) return { url, code: 'size-mismatch', mode: 'full' };
    return { url, code: sha256Hex(r.bytes) === loc.sha256 ? 'ok' : 'hash-mismatch', mode: 'full' };
  }
  const head = { start: 0, end: FILE_CHECK_EDGE_BYTES - 1 }, tail = { start: size - FILE_CHECK_EDGE_BYTES, end: size - 1 };
  const a = edgeProblem(await call(fetchRange, url, head, signal), head.start, head.end, size);
  if (a) return { url, code: a, mode: 'edge' };
  const b = edgeProblem(await call(fetchRange, url, tail, signal), tail.start, tail.end, size);
  return { url, code: b ?? 'ok', mode: 'edge' };
}

/** 서명된 암호문 위치(cipher 칸) 하나를 점검한다. 위치를 순서대로 보고 처음 통과한 곳에서 멈춘다. expectedSize = 평문으로 정해지는 암호문 크기(주면 다시 맞춘다). */
export async function checkCipherLocation(loc: unknown, fetchRange: FetchRange, opts: { expectedSize?: number; signal?: AbortSignal; gateways?: readonly string[] } = {}): Promise<FileCheckResult> {
  const c = loc as CipherLocation;
  const size = opts.expectedSize ?? (c && typeof c === 'object' ? c.size : -1);
  if (cipherLocationProblem(loc, size) !== null) {
    // 모양이 틀린 칸: 주소가 거절된 것이면 그 이유, 아니면 「주소 없음」.
    const urls = Array.isArray(c?.urls) ? (c.urls as unknown[]) : [];
    const blocked = urls.length > 0 && urls.every(u => !isSellerFileUrl(u));
    return { ok: false, code: blocked ? 'ssrf-blocked' : 'no-location', tried: blocked ? urls.map(u => ({ url: String(u), code: 'ssrf-blocked' as const, mode: null })) : [] };
  }
  const targets = cipherFetchTargets(c, opts.gateways);
  if (!targets.length) return { ok: false, code: c.ipfs ? 'no-relay' : 'no-location', tried: [] };
  const tried: LocationCheck[] = [];
  for (const { url } of targets) {
    if (opts.signal?.aborted) break;
    const r = await checkCipherAt(url, c, fetchRange, opts.signal);
    tried.push(r);
    if (r.code === 'ok' && r.mode) return { ok: true, code: 'ok', url, mode: r.mode, tried };
  }
  const code = FAIL_ORDER.find(k => tried.some(t => t.code === k)) ?? 'unreachable';
  // IPFS 길이 있었는데 아무 데서도 못 받았다 = 판매자 컴퓨터가 꺼졌거나 게이트웨이가 막힘. 「링크가 끊겼다」고 단정하지 않는다.
  return { ok: false, code: (code === 'unreachable' && c.ipfs ? 'relay-unreachable' : code) as FileCheckFailCode, tried };
}

export type LockFilesCheck = { ok: boolean; code: FileCheckCode | FileCheckFailCode; files: Array<{ path: string; result: FileCheckResult }> };
/** 잠금 칸의 모든 파일을 점검한다. 모든 파일이 통과해야 ok. 위치 칸이 없는 파일이 있으면 'no-location'. */
export async function checkLockFiles(lock: Pick<ProductLockSection, 'files'> | null | undefined, fetchRange: FetchRange, signal?: AbortSignal, gateways?: readonly string[]): Promise<LockFilesCheck> {
  const files = Array.isArray(lock?.files) ? lock!.files : [];
  if (!files.length) return { ok: false, code: 'no-location', files: [] };
  const out: LockFilesCheck['files'] = [];
  for (const f of files) {
    const result = f.cipher ? await checkCipherLocation(f.cipher, fetchRange, { expectedSize: productLockCipherSize(f.plainSize), signal, gateways })
      : { ok: false as const, code: 'no-location' as const, tried: [] };
    out.push({ path: f.path, result });
    if (!result.ok) return { ok: false, code: result.code, files: out };
  }
  return { ok: true, code: 'ok', files: out };
}

/** 결제 뒤: 다 받은 암호문 전체의 크기·sha256 을 서명된 칸과 맞춘다(§38 「전체 해시는 결제 뒤 반드시 확인」). */
export function verifyDownloadedCipher(loc: Pick<CipherLocation, 'sha256' | 'size'>, bytes: Uint8Array): 'ok' | 'size-mismatch' | 'hash-mismatch' {
  if (!(bytes instanceof Uint8Array) || bytes.length !== loc.size) return 'size-mismatch';
  return sha256Hex(bytes) === loc.sha256 ? 'ok' : 'hash-mismatch';
}
