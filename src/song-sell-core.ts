/*
 * 데스크탑 곡 팔기(2026-12-14) — 흐름과 규칙(화면 없음 · node 시험이 그대로 부른다).
 *
 * 폰 `phone/screens/musicSession.ts postSong` 을 그대로 옮겼다(새 암호·새 계산 없음 — 전부 지갑 core 함수):
 *   칸 검사(songProblems · upload-limits) → 상품 초안(draftProduct 와 같은 칸) → x.songSource(· 소개가 있으면 x.translations)
 *   → 상품 ID(잠금 칸을 뺀 본문 해시 — 잠그기 전에 정해진다) → 곡 잠그기(newProductKey · sealLockedFile)
 *   → 잠근 곡을 내 곡 보관 자리에 두기(폰 putSong 이 두는 그 자리 · 크기·sha256 다시 확인) → 잠금 칸(buildLockSection · withDownloadTerms · withCipherLocation)
 *   → 상품 열쇠 K 를 `p.<상품 ID>` 에 보관하고 다시 읽어 확인(**서명·공개보다 먼저**) → 가게 열쇠로 서명(Rust store_sign_doc) → core 로 다시 확인
 *   → 판매 창구 목록에 등록(폰이 맡긴 상품과 같은 자리) → 올리기(POST /api/publish) → /r/<판 해시> 로 다시 읽어 상품 ID·판 해시가 같은지 확인.
 *
 * 폰과 다른 점(사실대로):
 *   · 곡 주소: 폰은 데스크탑이 준 바깥 주소를 registerSellerLocations 로 Range 확인한다. 여기는 그 데스크탑 자신이라, 보관 자리(song_store.rs)가
 *     바깥 주소 중 그 CID 를 실제로 Range(206)로 내주는 곳만 돌려준 것을 쓰고, 목록의 크기·sha256 을 내 암호문과 다시 맞춘다. 잠금 칸의 cid 는 폰과 같이 cidV1RawOf(암호문 sha256).
 *   · 제목 번역: 폰은 라비로 10개 언어 제목을 붙여 보려다 안 되면 뺀다. 여기는 붙이지 않는다(= 폰의 「안 되면 뺀다」 쪽). 소개를 적으면 x.translations.ko 한 칸.
 *   · 12-17 표지·맛보기 그림(media 칸)과 미리듣기(preview 칸 — 최대 30초 조각 · 잠그지 않은 공개 파일). 원본은 계속 잠긴다. 안 고르면 칸 없음 = 폰 postSong 과 같은 바이트.
 *   · 같은 상품 ID 의 열쇠가 이미 이 컴퓨터에 있으면(취소 뒤 다시 누름) 그 열쇠로 잠근다 — 데스크탑 ensureProductKey 와 같은 규칙. 다른 열쇠를 쓰려 하면 Rust 가 EXISTS 로 거절한다.
 * 12-17 책·디지털 파일: 곡과 **같은 길**(지갑 폰 musicSession.postFile 과 같다). 다른 것은 넷뿐 — 파일 검사 fileProductProblem(80MB) · 경로 fileProductPath ·
 *   잠금 칸에 format 없음(옛 앱이 모르는 값을 거절한다 — 경로의 확장자가 형식) · 이용료 종류(kind). 곡은 칸·바이트·상품 ID 가 예전 그대로이고, 장르를 고른 때만 x.genre 가 붙는다.
 * 🔴 스위치(src/song-sell-flag.ts)가 꺼져 있으면 아무것도 부르지 않는다. 권리 확인이 없으면 서명을 부르지 않는다.
 */
import { sha256Hex } from "../core/creator/bytes";
import { buildLockSection, newProductKey, sealLockedFile, lockKeyId, type Rng } from "../core/creator/lock";
import { attachProductLock, productLockAsset, verifyProductLock, withCipherLocation, withDownloadTerms, type VerifiedProductLock } from "../core/creator/product-lock";
import { encodeProductDoc, productDocHash, productIdOf, signProductDoc, validateProductDoc, orderFee, MIN_FEE_OUTPUT_ATOMS, PRODUCT_FEE_CAP_ATOMS, ProductError, FEE_TRACK_FORMAT, type ProductBody, type ProductDoc } from "../core/creator/product-doc";
import { feeKindOf, feeTrackV2Hash, isVerifiedFeeTrackV2, validateFeeTrackV2, type FeeTrackV2 } from "../core/creator/fee-track-v2";
import { EMBEDDED_FEE_TRACK, EMBEDDED_FEE_TRACK_LAUNCH_HEIGHT } from "../core/creator/fee-track-embedded";
import { candidateCeilingBps, feeActivation, kindAppliedBps } from "../core/creator/fee-policy";
import { ProductExtError, validateProductExt, verifyProductDocExt } from "../core/product-ext/ext";
import { DOWNLOAD_DAY_CHOICES, DOWNLOAD_DEFAULT_DAYS, isDownloadDays, songFormatOf, type SongFormat } from "../core/creator/download-terms";
import { cidV1RawOf, type MediaHashItem } from "../core/creator/media-ref";
import { productPreviewProblem } from "../core/creator/product-preview";
import { PRODUCT_IMAGES_MAX, imageMimeOf, publicFileProblem } from "../core/media/product-media";
import { introProblem, type IntroProblem } from "../core/market/product-info";
import { songMediaFileOf, withSongMedia } from "../core/media/song-extras";
import { songSourceOf, withProductExt } from "../core/creator/product-translations";
import { magicProblem, songUploadProblem } from "../core/creator/upload-limits";
import { judgeProductAuto } from "../core/creator/auto-deliver-product";
import { applyAutoStep, enqueueAutoRequest, ledgerOfQueue, type AutoOrder, type AutoQueue } from "../core/creator/auto-deliver";
import type { LedgerEntry, LockLedger, LockTx } from "../core/creator/lock";
import type { SignDigest } from "../core/signer/signmessage";
import { FILE_PRODUCT_MAX_BYTES, fileProductPath, fileProductProblem, isFileProductKind, type FileProductKind } from "../core/creator/product-file";
import { withMusicGenre, type MusicGenre } from "../core/creator/music-genre";
import type { AlsoAnnounce } from "./device-connect";
import { bindingSig, type Binding } from "./product-announce";
import { isDeliverDoor, withDeliverDoor } from "../core/creator/deliver-door";
import { SONG_SELL_ENABLED } from "./song-sell-flag";

export const MUSIC_KIND = "music" as const;
/** 이 화면에서 올릴 수 있는 종류. */
export type SellKind = typeof MUSIC_KIND | FileProductKind;
export const SELL_KINDS: readonly SellKind[] = [MUSIC_KIND, "book", "digital"];
export { FILE_PRODUCT_MAX_BYTES };
export { FILE_PRODUCT_EXT, fileProductMime, isFileProductKind } from "../core/creator/product-file";
export { MUSIC_GENRES, MUSIC_GENRE_LABELS, type MusicGenre } from "../core/creator/music-genre";
export const SONG_MAX_BYTES = 200 * 1024 * 1024;
export const DAY_CHOICES = DOWNLOAD_DAY_CHOICES;
export const DEFAULT_DAYS = DOWNLOAD_DEFAULT_DAYS;
export const INTRO_MAX = 300;
export const TITLE_MAX = 80;
export type SongFile = { name: string; mime: string; bytes: Uint8Array };
export type SongSellInput = { title: string; priceText: string; downloadDays: number; intro?: string; song: SongFile | null; rights: boolean;
  aiMade?: boolean; lyrics?: Uint8Array;
  /** 종류(없으면 곡). song 칸에는 종류와 상관없이 고른 파일이 온다. */ kind?: SellKind;
  /** 곡 장르(선택). 안 고르면 칸 없음 = 옛 바이트 그대로. 책·파일에는 싣지 않는다. */ genre?: MusicGenre | null;
  /** 공개 그림(첫 장 = 표지 · 모두 4장까지). product-public.ts 가 다시 그린 바이트. */ images?: readonly Uint8Array[];
  /** 공개 미리듣기 조각(곡만). */ preview?: { bytes: Uint8Array; seconds: number } | null };
export const kindOf = (i: Pick<SongSellInput, "kind">): SellKind => i.kind ?? MUSIC_KIND;

/* ── 수수료 일정(폰과 같은 자리 · 같은 대체값) ─────────────────────────── */
export type FeeContext = { track: FeeTrackV2; verified: boolean; launchHeight: number; /** 지금 체인 높이(알면). 정산 줄은 이 높이에 **적용 중인** 단계로 계산한다. */ height?: number; /** 높이를 모르는 까닭(화면 문구용). */ wait?: "off" | "sync" };
/**
 * 폰 network/real/index.ts feeTrack: 실린 대표 서명 일정조차 운영 키로 확인되지 않을 때만 「수수료 0 의 확인 안 된 일정」 — 수수료를 지어내지 않는다.
 * 그때는 올리기를 막는다(아래 prepare). 상품 문서의 feeSchedule = 쓰는 일정의 해시, feeBps = 종류의 후보 상한(core).
 */
export const ZERO_TRACK = { format: FEE_TRACK_FORMAT, version: 2, steps: [{ kind: "other", bps: 0, announcedHeight: 1, effectiveHeight: 1 }] };
export const unsignedZeroFee = (): FeeContext => ({ track: validateFeeTrackV2(ZERO_TRACK), verified: false, launchHeight: 1 });
/**
 * 12-14 지갑 #53(페이블 판정): 앱에 실린 대표 서명 이용료 일정(core fee-track-embedded — 운영 키 637b441883754c03 로 확인된 것)을 쓴다.
 * 폰 network/real/index.ts feeTrack 의 바닥과 같은 일정 → 데스크탑 문서 feeSchedule = 폰이 구매 때 확인하는 일정(track-mismatch 없음).
 * 실린 일정이 운영 키로 확인되지 않으면 예전처럼 확인 전 일정(올리기 막힘). height = 지금 팁 + 1(폰 구매 견적과 같은 높이) · 모르면 비움.
 */
export function embeddedFee(height?: number): FeeContext {
  if (!EMBEDDED_FEE_TRACK || EMBEDDED_FEE_TRACK_LAUNCH_HEIGHT === null) return unsignedZeroFee();
  const h = typeof height === "number" && Number.isSafeInteger(height) && height > 0 ? { height } : {};
  return { track: EMBEDDED_FEE_TRACK, verified: true, launchHeight: EMBEDDED_FEE_TRACK_LAUNCH_HEIGHT, ...h };
}
/** 일정이 정말 운영 키로 확인된 것인가(core 표식). 화면 표시 flag 만 켠 일정은 올리지 않는다. */
export const feeVerified = (fee: FeeContext | null): boolean => !!fee && fee.verified && isVerifiedFeeTrackV2(fee.track);

/** 서명 문서에 적히는 이용료 상한(문서 feeBps = 종류의 후보 상한 · core). 화면은 「이용료 최대 N%」로만 쓴다. */
export const feeCeilingBps = (kind: SellKind = MUSIC_KIND): number => candidateCeilingBps(feeKindOf(kind));
/**
 * 정산 한 줄(판매가 · 이용료 · 받을 금액). 문서와 같은 수수료 일정 · **지금 높이에 적용 중인** 단계(core kindAppliedBps · feeActivation —
 * 폰 구매 견적 quoteFee 와 같은 함수)에서만 계산한다. 일정이 서명 확인 전이거나 높이를 모르면 숫자를 지어내지 않는다.
 */
export type Settlement = { verified: false } | { verified: true; feeBps: number; feeAtoms: string; sellerAtoms: string };
/**
 * 12-14 4차(아스트라 P2): 장터 주문 분할과 같은 식(product-ext/split.ts computeShareSplit → orderFee) — 올림·상한·
 * 최소 출력(0.01 RVN 미만이면 이용료 0) 그대로. 예: 0.5 RVN·1% → 0.005 < 0.01 이라 이용료 0, 받을 금액 0.5.
 */
export function settlementAtBps(atoms: string, bps: number): { feeBps: number; feeAtoms: string; sellerAtoms: string } {
  const { amounts, fee: f } = orderFee(BigInt(atoms), bps, {}, { capAtoms: PRODUCT_FEE_CAP_ATOMS, minOutputAtoms: MIN_FEE_OUTPUT_ATOMS });
  return { feeBps: bps, feeAtoms: String(f.actualAtoms), sellerAtoms: String(amounts.totalAtoms - f.actualAtoms) };
}
export function settlementOf(fee: FeeContext | null, atoms: string | null, sell: SellKind = MUSIC_KIND): Settlement {
  if (!fee || !feeVerified(fee) || !atoms || !Number.isSafeInteger(fee.height)) return { verified: false };
  const height = fee.height as number;
  try {
    const kind = feeKindOf(sell);
    const bps = Math.min(kindAppliedBps({ kind, track: fee.track, height, activation: feeActivation({ height, launchHeight: fee.launchHeight }) }), candidateCeilingBps(kind));
    return { verified: true, ...settlementAtBps(atoms, bps) };
  } catch { return { verified: false }; }
}

/* ── 칸 검사(폰 music-adapter songProblems 와 같은 말) ─────────────────── */
export const DOWNLOAD_DAYS_PROBLEM = "다시 받기 기간을 30일부터 3650일 사이의 날 수로 정해 주세요.";
export const RIGHTS_PROBLEM = "내가 만들었거나 허락받은 곡인지 확인해 주세요.";
export const FILE_RIGHTS_PROBLEM = "내가 만들었거나 팔아도 된다고 허락받은 파일인지 확인해 주세요.";
export const FILE_NEEDED = "팔 파일을 골라 주세요.";
export const rightsProblem = (kind: SellKind): string => (kind === MUSIC_KIND ? RIGHTS_PROBLEM : FILE_RIGHTS_PROBLEM);
export function songProblems(song: SongFile | null, rights: boolean, downloadDays: unknown, kind: SellKind = MUSIC_KIND): string[] {
  const out: string[] = [];
  if (!isDownloadDays(downloadDays)) out.push(DOWNLOAD_DAYS_PROBLEM);
  // 책·디지털: 파일 규칙은 지갑 core 한 곳(확장자 · 파일 머리 · 80MB · 압축 안 실행 파일). 폰 file-adapter fileProblems 와 같은 순서·같은 말.
  if (isFileProductKind(kind)) {
    const problem = song ? fileProductProblem(kind, song.name, song.bytes) : FILE_NEEDED;
    if (problem) out.push(problem);
    if (!rights) out.push(FILE_RIGHTS_PROBLEM);
    return out;
  }
  if (!song) out.push("곡 파일을 골라 주세요.");
  else if (!/^audio\//.test(song.mime)) out.push("소리 파일(mp3·m4a·wav 등)만 올릴 수 있어요.");
  else if (song.bytes.length < 1) out.push("빈 파일이에요. 다른 파일을 골라 주세요.");
  else if (song.bytes.length > SONG_MAX_BYTES) out.push("파일이 너무 커요. 200MB 이하로 골라 주세요.");
  if (!rights) out.push(RIGHTS_PROBLEM);
  // 내 데스크탑에 두는 곡은 판매 크기 한도·파일 머리를 잠그기 전에 본다(폰 toDesk 와 같다).
  if (song && song.bytes.length) {
    const big = songUploadProblem(song.name, song.bytes.length); if (big) out.push(big);
    const fake = magicProblem(song.name, song.bytes); if (fake) out.push(fake);
  }
  return out;
}
/** 소개 글 문제(core introProblem — 사는 화면도 같은 규칙으로 걸러 보인다) → 화면 말. */
export const INTRO_SAY: Record<IntroProblem, string> = {
  shape: "소개를 300자 안으로 다시 적어 주세요.", link: "소개에는 링크를 넣을 수 없어요.", address: "소개에는 지갑 주소를 넣을 수 없어요.",
  "coin-trade": "소개에는 코인을 사고파는 말을 넣을 수 없어요.", banned: "소개에 쓸 수 없는 말이 있어요. 다르게 적어 주세요.",
};
/** 공개되는 것(소개·그림·미리듣기) 검사 — 규칙은 core. */
export function openProblems(i: Pick<SongSellInput, "intro" | "images" | "preview">): string[] {
  const intro = (i.intro ?? "").trim(), p = intro ? introProblem(intro) : null, out = p ? [INTRO_SAY[p]] : [];
  if ((i.images?.length ?? 0) > PRODUCT_IMAGES_MAX || i.images?.some(b => publicFileProblem("image", b))) out.push("그림을 다시 골라 주세요.");
  if (i.preview && publicFileProblem("preview", i.preview.bytes)) out.push("미리듣기를 다시 만들어 주세요.");
  return out;
}
/** 파일 이름 → 잠금 안의 경로(폰 songPath 와 같다). */
export const songPath = (name: string): string => `song.${/\.([a-z0-9]{1,5})$/i.exec(name)?.[1]?.toLowerCase() ?? "audio"}`;

/**
 * 「5」「12.5」 → 원자 단위(1e-8) 글. 소수 8자리까지. 아니면 null.
 * 12-14 2차: 쉼표는 받지 않는다 — 「12,5」 가 125 로 읽히면(천 단위로 보고 지움) 산 사람이 열 배를 낸다. 소수점은 점(.)만.
 */
export const PRICE_COMMA_PROBLEM = "쉼표 없이 적어 주세요. 소수점은 점(.)으로 적어요. 예: 12.5";
export const PRICE_PROBLEM = "가격을 숫자로 적어 주세요. 예: 12.5";
export const priceProblem = (text: string): string | null => (/,/.test(String(text ?? "")) ? PRICE_COMMA_PROBLEM : priceAtoms(text) ? null : PRICE_PROBLEM);
export function priceAtoms(text: string): string | null {
  const t = String(text ?? "").trim();
  if (t.includes(",")) return null;
  const m = /^(\d{1,11})(?:\.(\d{1,8}))?$/.exec(t);
  if (!m) return null;
  const atoms = BigInt(m[1]) * 100_000_000n + BigInt((m[2] ?? "").padEnd(8, "0") || "0");
  return atoms > 0n ? atoms.toString() : null;
}
export const atomsText = (atoms: string): string => {
  const n = BigInt(atoms), whole = n / 100_000_000n, frac = (n % 100_000_000n).toString().padStart(8, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : String(whole);
};

const PRODUCT_PROBLEM: Record<string, string> = {
  "product-shape": "제목은 80자까지, 「인증·공식·보증」 같은 말 없이 적어 주세요.",
  "product-price": "가격을 다시 확인해 주세요.",
};
/** 폰 adapter.draftProduct 와 같은 칸(공유 몫 0 · 사진 없음). */
export function draftSongBody(input: { title: string; priceText: string; kind?: SellKind }, at: { seller: string; payTo: string; fee: FeeContext }): { ok: true; value: ProductBody } | { ok: false; problems: string[] } {
  const title = input.title.trim().normalize("NFC"), problems: string[] = [];
  if (!title) problems.push("제목을 적어 주세요.");
  const price = priceAtoms(input.priceText);
  if (!price) problems.push(priceProblem(input.priceText) ?? PRICE_PROBLEM);
  if (problems.length || !price) return { ok: false, problems };
  const kind = kindOf(input);
  const body: ProductBody = {
    v: 1, kind, seller: at.seller, payTo: at.payTo, title, price, media: [],
    feeBps: candidateCeilingBps(feeKindOf(kind)), feeSchedule: feeTrackV2Hash(at.fee.track), rev: 0, id: null, prev: null,
  };
  try { validateProductDoc({ ...body, sig: "" }); validateProductExt(body); }
  catch (e) { return { ok: false, problems: [(e instanceof ProductError || e instanceof ProductExtError) && PRODUCT_PROBLEM[(e as { code: string }).code] || "상품 정보를 다시 확인해 주세요."] }; }
  return { ok: true, value: body };
}

/** 잠그기 전 본문: 곡이면 x.genre(고른 때만) · x.songSource(파일 지문 — 책·디지털도 같은 칸) · 소개가 있으면 x.translations.ko(제목·소개). 상품 ID 는 이 본문에서 나온다. */
export function withSongExt(body: ProductBody, song: SongFile, intro: string | undefined, genre: MusicGenre | null | undefined, /** 판매 창구 공개키(늘 싣는다 — 산 사람이 열쇠를 누구에게 받는지 이 서명에 묶인다). */ door: string): ProductBody {
  let draft = withProductExt(withMusicGenre(body as ProductBody & { x?: Record<string, never> }, genre) as ProductBody & { x?: Record<string, never> }, "songSource", songSourceOf(song.bytes)) as ProductBody;
  const i = (intro ?? "").trim();
  if (i) draft = withProductExt(draft as ProductBody & { x?: Record<string, never> }, "translations", { ko: { title: draft.title, description: i } }) as ProductBody;
  return withDeliverDoor(draft as ProductBody & { x?: Record<string, never> }, door) as ProductBody;
}

export type LockedSong = { key: Uint8Array; label: string; path: string; cipher: Uint8Array; plainSize: number; plainSha256: string; keyId: string };
/** 곡을 상품 열쇠 K 로 잠근다(폰 lockSong 과 같다 — key 를 주면 그 열쇠로). */
export function lockSong(p: { productId: string; song: SongFile; key?: Uint8Array; rng?: Rng; /** 책·디지털 파일의 경로(core fileProductPath). 없으면 곡 경로. */ path?: string }): LockedSong {
  const label = productLockAsset(p.productId), path = p.path ?? songPath(p.song.name);
  const key = p.key ? p.key.slice() : newProductKey(p.rng);
  const sealed = sealLockedFile({ key, asset: label, path, bytes: p.song.bytes, rng: p.rng });
  return { key, label, path, cipher: sealed.cipher, plainSize: sealed.plainSize, plainSha256: sealed.plainSha256, keyId: lockKeyId(label, key) };
}
/** 잠금 칸(폰 songLockSection 과 같다). */
export function songLockSection(l: LockedSong, cid: string, urls: readonly string[], terms: { downloadDays: number; /** 곡만. 책·디지털 파일은 적지 않는다(경로의 확장자가 형식). */ format?: SongFormat }) {
  const base = buildLockSection({ asset: l.label, key: l.key, files: [{ path: l.path, plainSize: l.plainSize, plainSha256: l.plainSha256, cid }], deliver: ["manual"] });
  const termed = withDownloadTerms(base, { downloadDays: terms.downloadDays, ...(terms.format ? { formats: { [l.path]: terms.format } } : {}) });
  return withCipherLocation(termed, l.path, l.cipher, urls);
}

/* ── 연결 자리(포트) ─────────────────────────────────────────────── */
export type StoredCipher = { cid: string; urls: string[]; sha256: string; size: number };
export type PublishReply = { status: number; body: unknown };
/** 서명·등록은 했지만 아직 장터에서 확인 못 한 판(공개 값만 — 재시작해도 남는다). 다음 준비 때 치우거나(장터에 없을 때만) 그대로 둔다. */
export type PendingDraft = { productId: string; storeCid: string; /** /api/publish 가 200 ok 로 받았다(다시 읽기가 늦어도 올라간 것으로 본다 — 절대 치우지 않는다). */ accepted?: boolean;
  /** 12-14 5차(페이블 2): 올리기를 보냈는데 답이 없었다(연결 끊김·시간 초과 = status 0). 그 시각(ms) — 몇 분은 치우지 않고, 치우기 전에 장터를 다시 본다. */
  sentAt?: number; /** 판 해시(다시 읽기용) */ docHash?: string };
export type UnregisterResult = "removed" | "published" | "unknown";
/** 「처음부터 다시」 답: recent = 방금 보낸 판이라 몇 분 동안은 지우지 않는다. */
export type DiscardResult = UnregisterResult | "recent" | "conflict";
/** 보냈는데 답이 없던 판은 이 시간 동안 치우지 않는다(장터가 늦게 담았을 수 있다). */
export const SENT_HOLD_MS = 5 * 60_000;
export type SongSellPorts = {
  /** 가게 열쇠 공개키(Rust store_key_info). 없으면 null. */
  seller(): Promise<string | null>;
  /** 가게 열쇠 서명(Rust store_sign_doc · 확인 창). 본문의 seller 가 가게 열쇠가 아니면 Rust 가 거절한다. */
  signerFor(kind: "product", body: ProductBody, also?: AlsoAnnounce): SignDigest;
  /** 장터 목록 알림(src/product-announce.ts). author = 이 컴퓨터의 이야기 공개키(없으면 null → 링크만 만든다) · keep = 도장과 함께 받은 묶음 서명 보관. */
  announce?: { author(): Promise<string | null>; keep(productId: string, b: Binding): void };
  /** 판매 창구 공개키(Rust song_sell_door). 켜져 있는지와 상관없이 같은 값. */
  door(): Promise<string | null>;
  /** 이 곡만의 받는 주소(Rust work_pay_address — 있으면 다시 쓰고 없을 때만 만든다). */
  payTo(key: string, kind: SellKind): Promise<string>;
  fee(): Promise<FeeContext>;
  /** 노드에 묻지 않고 바로 아는 일정(실린 서명 일정). 화면이 높이를 기다리는 동안 쓴다. */
  feeNow?(): FeeContext;
  /** 잠근 곡을 내 곡 보관 자리에 둔다 → { cid(보관 자리 CID), urls(바깥에서 받을 주소), sha256, size(목록 값) }. */
  /** lock = 이 상품 열쇠로 잠겼는지 Rust 가 올리기 전에 확인할 값(열쇠는 넘기지 않는다 — 이미 열쇠 폴더에 있다). */
  putCipher(cipher: Uint8Array, lock: { productId: string; path: string; plainSize: number; plainSha256: string }): Promise<StoredCipher>;
  /** 잠그지 않는 공개 파일(표지·맛보기·미리듣기)을 같은 자리에 둔다. */
  putPublic(bytes: Uint8Array, mime: string): Promise<{ cid: string; urls: string[] }>;
  /** 올리지 않기로 한 잠근 곡을 보관 자리에서 뺀다(Rust: 이번에 둔 곡 · 어느 상품 문서에도 안 적힌 것만). */
  dropCipher(cid: string): Promise<void>;
  keys: { get(name: string): Promise<Uint8Array | null>; put(name: string, key: Uint8Array): Promise<void> };
  /** 판매 창구 목록에 상품 문서 글을 둔다(Rust song_sell_register — 같은 상품·같은 판에 다른 글이면 거절). */
  register(productId: string, docText: string): Promise<void>;
  /** 판매 창구 목록에 이미 있는 이 상품의 문서 글. 없으면 null. */
  registered(productId: string): Promise<string | null>;
  /** 장터(/r/<상품 ID>)에 이 상품이 **없다고 확인될 때만** 이 컴퓨터 목록에서 뺀다(Rust 가 직접 다시 본다). */
  unregister(productId: string): Promise<UnregisterResult>;
  pending: { get(): PendingDraft | null; set(p: PendingDraft | null): void };
  /** 12-14 5차(아스트라 P2): 장터에 있는지 아직 모르는 옛 판들(치울 차례를 기다림). 없으면 이 세션 메모리만. */
  stale?: { get(): PendingDraft[]; set(list: PendingDraft[]): void };
  publish(doc: ProductDoc): Promise<PublishReply>;
  /** /r/<해시> 를 다시 읽어 상품 ID·판 해시. 장터에 없으면(404) null · 확인하지 못하면(연결 끊김 등) 던진다. */
  readback(hash: string): Promise<{ productId: string; tipHash: string } | null>;
  now?: () => number;
  rng?: Rng;
  sleep?: (ms: number) => Promise<void>;
};

export const productKeyName = (productId: string) => `p.${productId}`;
/** 사장이 서명을 그만뒀다(지갑 열기 취소·확인 창 취소). 이 말만 「그만뒀어요」로 보인다. */
export const SIGN_DECLINED = "store-sign-declined";
const errText0 = (e: unknown) => String((e as Error)?.message ?? e ?? "");
/** Rust identity::SeedFailure::Locked — 서명하러 12단어를 읽을 때 노드 지갑이 잠겨 있었다. */
export const isSeedLocked = (e: unknown) => errText0(e).includes("[SEED_LOCKED]");
/** Rust storesign::ERR_DECLINED — 확인 창에서 「취소」. */
export const isSignDeclined = (e: unknown) => { const m = errText0(e); return m === SIGN_DECLINED || m.includes("서명을 허락하지 않았어요"); };

export class SongSellError extends Error {
  constructor(readonly code: "closed" | "problems" | "fee" | "seller" | "store" | "store-urls" | "key" | "key-exists" | "sign" | "verify" | "register" | "publish" | "readback" | "signed", message: string, readonly problems: string[] = []) { super(message); }
  /** 서명·보관·등록이 이미 끝난 뒤의 실패인가(다시 누르면 같은 문서를 다시 올린다 — 다시 서명하지 않는다). */
  signed = false;
  /** 장터가 이미 받았다(200 ok) — 다시 읽기만 늦어지는 중. 「안 올라갔어요」라고 쓰지 않는다. */
  accepted = false;
  /** 보냈는데 답을 못 받았다 — 다시 누르면 먼저 장터를 본다. */
  sent = false;
}
export const SAY = {
  closed: "올려 팔기는 아직 열리지 않았어요.",
  fee: "이용료 규칙이 확인된 뒤 올릴 수 있어요.",
  accepted: "올라갔어요 · 링크 확인이 늦어지고 있어요",
  seller: "가게 서명을 준비하지 못했어요. 지갑이 켜져 있는지 확인해 주세요.",
  payTo: "받는 주소를 만들지 못했어요. 지갑이 켜져 있는지 확인한 뒤 다시 눌러 주세요.",
  door: "산 사람이 파일을 받아 갈 길을 준비하지 못했어요. 지갑이 켜져 있는지 확인한 뒤 다시 눌러 주세요.",
  store: "이 컴퓨터에 곡을 두지 못했어요. 다시 해 주세요.",
  storeUrls: "이 컴퓨터에 곡은 두었지만, 바깥에서 받을 주소가 아직 열리지 않았어요. 바깥 연결(테일스케일·터널)을 확인해 주세요.",
  openStore: "표지나 미리듣기를 이 컴퓨터에 두지 못했어요. 다시 눌러 주세요. 아무것도 올라가지 않았어요.",
  key: "이 컴퓨터에 잠금 정보를 저장하지 못했어요. 올리지 않았어요.",
  keyLost: "이 컴퓨터에 이 상품의 잠금 정보가 없어요. 지금 올리면 산 사람이 파일을 열 수 없어서 올리지 않았어요.",
  keyWrong: "이 컴퓨터에 있는 잠금 정보가 전에 올린 곡과 맞지 않아요. 지금 올리면 산 사람이 곡을 열 수 없어서 올리지 않았어요.",
  keyExists: "이 곡에는 이미 다른 잠금 정보가 있어요. 덮어쓰지 않았고 올리지 않았어요.",
  sign: "그만뒀어요. 아무것도 올라가지 않았어요.",
  signFailed: "서명하지 못했어요. 지갑이 다시 잠겼거나 노드가 바빠요. 아무것도 올라가지 않았어요. 다시 눌러 주세요.",
  verify: "상품 정보를 다시 확인해 주세요. 올리지 않았어요.",
  full: "이 컴퓨터가 맡을 수 있는 상품 자리(2000개)가 다 찼어요. 새 상품은 올리지 않았어요.",
  register: "이 컴퓨터의 판매 목록에 넣지 못했어요. 올리지 않았어요.",
  signed: "올리던 것이 있어요. 그것을 다시 올리거나, 처음부터 다시 해 주세요.",
  days: "이 곡은 이미 다른 다시 받기 기간으로 올리고 있었어요. 그때 고른 기간으로 두고 다시 눌러 주세요.",
  busy: "잠시 후 다시 해 주세요.",
  unavailable: "지금은 상품 링크를 만들지 못했어요. 인터넷을 확인하고 다시 눌러 주세요.",
  sent: "보냈지만 답을 받지 못했어요. 「링크 확인 다시 하기」를 눌러 주세요.",
  checkFailed: "이미 올라갔는지 확인하지 못했어요. 인터넷을 확인하고 다시 눌러 주세요.",
  invalid: "이 상품 문서를 확인할 수 없어요.",
  conflict: "같은 상품의 다른 판이 이미 올라가 있어서 올리지 못했어요.",
  readback: "올렸지만 링크가 아직 열리지 않아요. 잠시 뒤 다시 눌러 주세요.",
} as const;
/** 책·디지털 파일일 때의 말(뜻은 SAY 와 같고 「곡」만 뺀다). */
export const FILE_SAY: Partial<Record<keyof typeof SAY, string>> = {
  store: "이 컴퓨터에 파일을 두지 못했어요. 다시 해 주세요.",
  storeUrls: "이 컴퓨터에 파일은 두었지만, 바깥에서 받을 주소가 아직 열리지 않았어요. 바깥 연결(테일스케일·터널)을 확인해 주세요.",
  keyWrong: "이 컴퓨터에 있는 잠금 정보가 전에 올린 파일과 맞지 않아요. 지금 올리면 산 사람이 파일을 열 수 없어서 올리지 않았어요.",
  keyExists: "이 파일에는 이미 다른 잠금 정보가 있어요. 덮어쓰지 않았고 올리지 않았어요.",
  days: "이 파일은 이미 다른 다시 받기 기간으로 올리고 있었어요. 그때 고른 기간으로 두고 다시 눌러 주세요.",
};
export const sayOf = (key: keyof typeof SAY, kind: SellKind): string => (kind === MUSIC_KIND ? undefined : FILE_SAY[key]) ?? SAY[key];

const HEX64 = /^[a-f0-9]{64}$/;
const eq = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

export type Prepared = { productId: string; doc: ProductDoc; docHash: string; bytes: Uint8Array; verified: VerifiedProductLock; cid: string; storeCid: string; urls: string[]; fingerprint: string; downloadDays: number; reused: boolean };
export type Posted = Prepared & { state: "published" };

/** 같은 곡·같은 칸이면 같은 준비물(다시 누를 때 새로 잠그지 않고 같은 바이트를 다시 올린다). */
export const inputFingerprint = (i: SongSellInput) => sha256Hex(new TextEncoder().encode(JSON.stringify([...(i.images ?? []).map(b => sha256Hex(b)), i.preview && kindOf(i) === MUSIC_KIND ? [sha256Hex(i.preview.bytes), i.preview.seconds] : null, i.title.trim(), i.priceText.trim(), i.downloadDays, (i.intro ?? "").trim(), i.song ? sha256Hex(i.song.bytes) : null, i.song?.name ?? null, kindOf(i), i.genre ?? null, !!i.aiMade, i.lyrics ? sha256Hex(i.lyrics) : null])));

export function songSellSession(ports: SongSellPorts, opts: { enabled?: boolean } = {}) {
  const enabled = opts.enabled ?? SONG_SELL_ENABLED;
  let prepared: Prepared | null = null;
  let published: Posted | null = null;
  const sleep = ports.sleep ?? (ms => new Promise<void>(r => setTimeout(r, ms)));
  const signedFail = (e: SongSellError) => { e.signed = true; return e; };
  const clock = () => ports.now?.() ?? Date.now();
  let memStale: PendingDraft[] = [];
  const staleGet = (): PendingDraft[] => { try { return [...(ports.stale ? ports.stale.get() : memStale)]; } catch { return []; } };
  const staleSet = (l: PendingDraft[]) => { if (ports.stale) ports.stale.set(l); else memStale = l; };
  /** 이 상품의 지난 기록(지금 판 · 치울 차례를 기다리는 옛 판). */
  const pendOf = (productId: string): PendingDraft | null => { const p = ports.pending.get(); return p?.productId === productId ? p : staleGet().find(x => x.productId === productId) ?? null; };

  /** 12-14 2차(페이블 F1): 이미 이 컴퓨터 판매 목록에 있는 상품이면 다시 잠그거나 서명하지 않는다 — 등록된 문서 바이트를 그대로 다시 올린다(옛 주문이 계속 같은 문서로 판정된다). */
  async function reuse(text: string, productId: string, seller: string, input: SongSellInput, fp: string): Promise<Prepared> {
    let doc: ProductDoc, verified: VerifiedProductLock;
    try {
      doc = JSON.parse(text) as ProductDoc;
      verifyProductDocExt(doc, { expectedId: productId });
      verified = verifyProductLock(doc, { expectedId: productId, expectedSeller: seller });
    } catch { throw new SongSellError("verify", SAY.verify); }
    const lock = (doc as unknown as { lock?: { downloadDays?: number; files?: Array<{ cid?: string; cipher?: { urls?: string[] } }> } }).lock;
    if (lock?.downloadDays !== input.downloadDays) { const say = sayOf("days", kindOf(input)); throw new SongSellError("problems", say, [say]); }
    const back = await ports.keys.get(productKeyName(productId)).catch(() => null);
    const has = !!back && back.length > 0;
    // 있기만 해선 안 된다 — 그 문서를 잠근 바로 그 열쇠여야 산 사람에게 열람 허가를 보낼 수 있다(잠글 때와 같은 이름으로 지문을 낸다).
    const same = has && back!.length === 32 && lockKeyId(verified.holder.asset, back!) === verified.holder.lock.keyId;
    back?.fill(0);
    if (!has) throw new SongSellError("key", SAY.keyLost);
    if (!same) throw new SongSellError("key-exists", sayOf("keyWrong", kindOf(input)));
    const f = lock.files?.[0];
    // 12-14 4차(아스트라 P2): 재시작 전에 보관해 둔 암호문 자리를 이어받는다 — 그래야 「처음부터 다시」가 그 암호문도 치운다.
    const pend = pendOf(productId);
    const storeCid = pend && !pend.accepted ? pend.storeCid : "";
    // 이 판은 다시 지금 판이 된다(치울 목록에서 뺀다 — 보낸 기록은 그대로 들고 온다).
    if (pend && ports.pending.get()?.productId !== productId) {
      staleSet(staleGet().filter(x => x.productId !== productId));
      const cur = ports.pending.get(); if (cur) staleSet([...staleGet(), cur]);
      ports.pending.set(pend);
    }
    return { productId, doc, docHash: productDocHash(doc), bytes: encodeProductDoc(doc), verified, cid: String(f?.cid ?? ""), storeCid, urls: f?.cipher?.urls ?? [], fingerprint: fp, downloadDays: input.downloadDays, reused: true };
  }

  /**
   * 지난번(재시작 전 포함)에 서명·등록만 하고 장터에 못 올린 판들 — 장터에 없다고 확인되면 목록에서 빼고 보관한 곡도 뺀다.
   * 12-14 5차(아스트라 P2): 확인 못 한 판은 버리지 않고 「치울 차례」 목록에 남긴다(새 곡이 지금 판 자리를 덮어도 옛 판 암호문을 잃지 않는다).
   * 보냈는데 답이 없던 판(sentAt)은 몇 분 동안 손대지 않고, 그 뒤에도 장터(/r/<판 해시>)를 먼저 본다.
   */
  async function sweepStale(currentId: string) {
    const list = staleGet();
    const old = ports.pending.get();
    if (old && old.productId !== currentId) { list.push(old); ports.pending.set(null); }
    const keep: PendingDraft[] = [], seen = new Set<string>();
    for (const e of list) {
      if (seen.has(e.productId)) continue;
      seen.add(e.productId);
      if (e.productId === currentId) { keep.push(e); continue; }
      if (e.accepted) continue;                                        // 장터가 받은 판은 치우지 않는다(올라간 것)
      if (e.sentAt) {
        if (clock() - e.sentAt < SENT_HOLD_MS) { keep.push(e); continue; }
        if (e.docHash) {
          let back: { productId: string; tipHash: string } | null;
          try { back = await ports.readback(e.docHash); } catch { keep.push(e); continue; }
          if (back && back.productId === e.productId) continue;          // 장터에 있다 — 올라간 것
        }
      }
      const r = await ports.unregister(e.productId).catch((): UnregisterResult => "unknown");
      if (r === "unknown") { keep.push(e); continue; }
      if (r === "removed" && e.storeCid) await ports.dropCipher(e.storeCid).catch(() => undefined);
    }
    staleSet(keep);
  }

  async function putOpenFiles(input: SongSellInput): Promise<Pick<ProductBody, "media" | "preview">> {
    const media: MediaHashItem[] = [];
    for (const b of input.images ?? []) {
      const sha256 = sha256Hex(b), r = await ports.putPublic(b, imageMimeOf(b)!);
      // 그림에는 주소 칸이 없다 — 지문에서 나온 번호로 찾으므로 보관한 번호가 그 번호여야 한다.
      if (r.cid !== cidV1RawOf(sha256)) throw new SongSellError("store", SAY.openStore);
      if (!media.some(m => m.sha256 === sha256)) media.push({ sha256, cid: r.cid });
    }
    if (!input.preview || kindOf(input) !== MUSIC_KIND) return { media };
    const { bytes, seconds } = input.preview, r = await ports.putPublic(bytes, "audio/wav");
    if (!r.urls.length) throw new SongSellError("store-urls", sayOf("storeUrls", kindOf(input)));
    const preview = { seconds, cipher: { urls: r.urls, sha256: sha256Hex(bytes), size: bytes.length } };
    if (productPreviewProblem(preview, MUSIC_KIND)) throw new SongSellError("store", SAY.openStore);
    return { media, preview };
  }

  async function prepare(input: SongSellInput): Promise<Prepared> {
    if (!enabled) throw new SongSellError("closed", SAY.closed);
    const kind = kindOf(input), file = isFileProductKind(kind);
    if (!SELL_KINDS.includes(kind)) throw new SongSellError("problems", SAY.verify, [SAY.verify]);
    const problems = [...songProblems(input.song, input.rights, input.downloadDays, kind), ...openProblems(input)];
    if (problems.length || !input.song || !input.rights) throw new SongSellError("problems", problems[0] ?? rightsProblem(kind), problems);
    const song = input.song;
    // 12-14 3차(아스트라 P1-1): 수수료 일정이 서명 확인 전이면 올리지 않는다. 확인 전 일정에서는 폰 구매 견적이 0% 주문을 만드는데
    // (core fee-policy kindAppliedBps → 0), 데스크탑 판매 창구 판정은 늘 1% 를 요구한다(core auto-deliver-product judgeProductAuto
    // feeBps:[OWNER_FEE_BPS] · minFeeBps:OWNER_FEE_BPS) — 산 사람이 돈을 내고도 못 받는다. core 는 고치지 않는다(지갑 원본 그대로).
    // 지갑 #53 뒤로는 앱에 실린 대표 서명 일정(embeddedFee)이 기본이라 이 문은 실린 일정이 운영 키로 확인되지 않을 때만 닫힌다.
    let fee: FeeContext;
    try { fee = await ports.fee(); } catch { throw new SongSellError("fee", SAY.fee); }
    if (!feeVerified(fee)) throw new SongSellError("fee", SAY.fee);
    const fp = inputFingerprint(input);
    if (prepared) {
      if (prepared.fingerprint === fp) return prepared;
      // 서명한 판이 있는데 칸이 바뀌었다 → 새로 잠그지 않는다(화면은 서명 뒤 칸을 잠근다 — 여기는 마지막 문).
      if (!published) throw new SongSellError("signed", SAY.signed);
      prepared = null; published = null;
    }
    const seller = await ports.seller().catch(() => null);
    if (!seller) throw new SongSellError("seller", SAY.seller);
    // 창구 공개키가 없으면 올리지 않는다 — 산 사람이 파일을 받을 곳을 알 수 없다(지갑은 이 칸이 없는 상품의 결제를 막는다).
    const door = await ports.door().catch(() => null);
    if (!isDeliverDoor(door)) throw new SongSellError("seller", SAY.door);
    let payTo: string;
    try { payTo = await ports.payTo(`desk/${sha256Hex(song.bytes).slice(0, 24)}`, kind); } catch { throw new SongSellError("seller", SAY.payTo); }
    const c = draftSongBody(input, { seller, payTo, fee });
    if (!c.ok) throw new SongSellError("problems", c.problems[0], c.problems);
    // 12-17 공개 파일(표지·맛보기 그림·미리듣기): 상품 번호가 이 칸까지 덮으므로 본문을 만들기 전에 이 컴퓨터에 먼저 둔다. 잠그지 않는 파일이라 열쇠와는 상관없다.
    let open: Pick<ProductBody, "media" | "preview">;
    try { open = await putOpenFiles(input); } catch (e) { throw e instanceof SongSellError ? e : new SongSellError("store", SAY.openStore); }
    let draft: ProductBody;
    try { draft = withSongExt({ ...c.value, ...open }, song, (input.intro ?? "").slice(0, INTRO_MAX), file ? null : input.genre, door); } catch { throw new SongSellError("problems", "소개를 300자 안으로 다시 적어 주세요.", ["소개를 300자 안으로 다시 적어 주세요."]); }
    if (!file && input.aiMade) draft = withProductExt(draft, "credit", { aiMade: true, tools: [] });
    if (!file && input.lyrics) {
      try {
        const { cid } = await ports.putPublic(input.lyrics, "text/plain");
        draft = withSongMedia(draft, { lyrics: { ...songMediaFileOf(input.lyrics, cid), format: "lrc" } });
      } catch { throw new SongSellError("store", SAY.openStore); }
    }
    const productId = productIdOf(draft);
    const name = productKeyName(productId);
    let had_doc: string | null;
    try { had_doc = await ports.registered(productId); } catch { throw new SongSellError("register", SAY.register); }
    if (had_doc) { prepared = await reuse(had_doc, productId, seller, input, fp); return prepared; }
    await sweepStale(productId);
    const had = await ports.keys.get(name).catch(() => { throw new SongSellError("key", SAY.key); });
    const locked = lockSong({ productId, song, key: had ?? undefined, rng: ports.rng, path: file ? fileProductPath(song.name) : undefined });
    had?.fill(0);
    let stored: StoredCipher | null = null;
    const giveUp = async () => { if (stored) await ports.dropCipher(stored.cid).catch(() => undefined); };
    try {
      // K 보관이 파일창고·서명·공개보다 먼저 — 다시 읽어 같은지 본다. 다른 열쇠가 이미 있으면 Rust 가 거절(EXISTS) → 올리지 않는다.
      // (12-17: 파일창고보다도 앞으로 — Rust 가 보관한 그 열쇠로 정말 잠긴 파일인지 확인한 뒤에만 파일창고에 올린다.)
      if (!had) {
        try { await ports.keys.put(name, locked.key); }
        catch (e) { throw /EXISTS/.test(String((e as Error)?.message ?? e)) ? new SongSellError("key-exists", sayOf("keyExists", kind)) : new SongSellError("key", SAY.key); }
      }
      const back = await ports.keys.get(name).catch(() => null);
      const same = !!back && eq(back, locked.key);
      back?.fill(0);
      if (!same) throw new SongSellError(back ? "key-exists" : "key", back ? sayOf("keyExists", kind) : SAY.key);
      try { stored = await ports.putCipher(locked.cipher, { productId, path: locked.path, plainSize: locked.plainSize, plainSha256: locked.plainSha256 }); } catch (e) { throw new SongSellError("store", e instanceof Error && e.message ? e.message : sayOf("store", kind)); }
      // 보관 자리가 적은 크기·sha256 = 내 암호문(바뀌거나 잘리면 산 사람이 열 수 없다).
      const sha = sha256Hex(locked.cipher);
      if (stored.size !== locked.cipher.length || stored.sha256 !== sha) { await giveUp(); throw new SongSellError("store", sayOf("store", kind)); }
      if (!stored.urls.length) { await giveUp(); throw new SongSellError("store-urls", sayOf("storeUrls", kind)); }
      const cid = cidV1RawOf(sha);
      let body: ProductBody;
      try { body = attachProductLock(draft, songLockSection(locked, cid, stored.urls, { downloadDays: input.downloadDays, format: file ? undefined : songFormatOf(song.name, song.mime) })); }
      catch { await giveUp(); throw new SongSellError("store-urls", sayOf("storeUrls", kind)); }
      let doc: ProductDoc;
      const author = await Promise.resolve(ports.announce?.author()).catch(() => null) ?? null;
      let also: { sig: string; digest: string } | null = null;
      try { doc = await signProductDoc(ports.signerFor("product", body, author ? { author, got: r => { also = r; } } : undefined), body); }
      catch (e) { await giveUp(); throw new SongSellError("sign", isSignDeclined(e) ? SAY.sign : SAY.signFailed); }
      // 알림 묶음은 없어도 상품은 올라간다(나중에 「다시 올리기」에서 따로 받는다).
      if (author && also) { try { ports.announce!.keep(productId, { author, sig: await bindingSig(productId, author, seller, also) }); } catch { /* 위와 같다 */ } }
      let verified: VerifiedProductLock;
      try {
        verifyProductDocExt(doc, { expectedId: productId });
        verified = verifyProductLock(doc, { expectedId: productId, expectedSeller: seller });
      } catch { await giveUp(); throw new SongSellError("verify", SAY.verify); }
      if (verified.productId !== productId) { await giveUp(); throw new SongSellError("verify", SAY.verify); }
      const bytes = encodeProductDoc(doc);
      try { await ports.register(productId, new TextDecoder().decode(bytes)); } catch (e) { await giveUp(); throw new SongSellError("register", /^FULL:/.test(String((e as Error)?.message ?? e)) ? SAY.full : SAY.register); }
      ports.pending.set({ productId, storeCid: stored.cid, docHash: productDocHash(doc) });
      prepared = { productId, doc, docHash: productDocHash(doc), bytes, verified, cid, storeCid: stored.cid, urls: stored.urls, fingerprint: fp, downloadDays: input.downloadDays, reused: false };
      return prepared;
    } finally { locked.key.fill(0); }
  }

  const accepted = new Set<string>();
  /** 올리기를 한 번이라도 보낸 판(답을 못 받았어도). */
  const posted = new Set<string>();
  /** 장터에 같은 상품 ID 의 **다른 판**이 있다고 확인된 판 — 다시 보내지 않는다(서버도 409). */
  const conflicted = new Set<string>();
  const markAccepted = (p: Prepared) => {
    accepted.add(p.docHash);
    const pend = ports.pending.get();
    if (pend?.productId === p.productId) ports.pending.set({ ...pend, accepted: true });
    else if (!pend) ports.pending.set({ productId: p.productId, storeCid: p.storeCid, accepted: true });
  };
  const isAccepted = (p: Prepared) => accepted.has(p.docHash) || (ports.pending.get()?.productId === p.productId && !!ports.pending.get()?.accepted);
  /** 12-14 5차(페이블 2): 보냈는데 답이 없던 판으로 적는다(재시작해도 남는다). */
  const markSent = (p: Prepared) => {
    const pend = ports.pending.get();
    const base = pend?.productId === p.productId ? pend : { productId: p.productId, storeCid: p.storeCid };
    ports.pending.set({ ...base, docHash: p.docHash, sentAt: clock() });
  };
  const sentAt = (p: Prepared): number | null => { const e = pendOf(p.productId); return e?.sentAt && !e.accepted ? e.sentAt : null; };

  /** 다시 읽어 확인(세 번까지). 맞으면 published. */
  async function confirmRead(p: Prepared): Promise<Posted | null> {
    for (let i = 0; i < 3; i++) {
      // 판 해시로 먼저, 없으면 상품 ID 로(12-14 6차 · 아스트라 P2: 장터에 이 상품이 있으면 올라간 것 — 단추·문구가 엇갈리지 않게).
      let back = await ports.readback(p.docHash).catch(() => null);
      // 12-14 7차(아스트라 P1-1): 상품 ID 로 찾았을 때는 장터의 지금 판이 **내 판(같은 판 해시)** 일 때만 올라간 것 — 다른 판이면 어긋남.
      if (!back) {
        const byId = await ports.readback(p.productId).catch(() => null);
        if (byId && byId.productId === p.productId && byId.tipHash !== p.docHash) { conflicted.add(p.docHash); return null; }
        back = byId;
      }
      if (back && back.productId === p.productId && back.tipHash === p.docHash) {
        published = { ...p, state: "published" };
        if (ports.pending.get()?.productId === p.productId) ports.pending.set(null);
        return published;
      }
      if (i < 2) await sleep(1500);
    }
    return null;
  }

  /**
   * 올리기 + 다시 읽기. 같은 바이트를 몇 번 보내도 서버는 한 번만 담는다(내용 주소). 다시 읽어 확인돼야만 「published」.
   * 12-14 3차(페이블 P1): 올리기가 200 ok(상품 ID·판 해시 일치)면 그 즉시 「장터가 받음(accepted)」으로 적는다 — 그 뒤 다시 읽기가 늦으면
   * 「올라갔어요 · 링크 확인이 늦어지고 있어요」(accepted 오류)이고, 다시 누르면 올리지 않고 다시 읽기만 한다. 받은 판은 치우지 않는다.
   */
  async function publish(p: Prepared): Promise<Posted> {
    if (!enabled) throw new SongSellError("closed", SAY.closed);
    if (published && published.docHash === p.docHash) return published;
    if (conflicted.has(p.docHash)) throw signedFail(new SongSellError("publish", SAY.conflict));
    if (!isAccepted(p)) {
      // 12-14 4차(아스트라 P2): 앞서 보낸 올리기의 답만 잃었을 수 있다(보냈는데 연결이 끊김 · 재시작 뒤 다시 누름) — 다시 보내기 전에 한 번 읽어 본다.
      // 12-14 5차: 읽기조차 확인하지 못하면(연결 끊김) 다시 보내지 않는다 — 다음에 다시 누를 때 또 읽어 본다(POST 는 장터에 없다고 확인된 때만).
      if (posted.has(p.docHash) || p.reused || sentAt(p) !== null) {
        let back: { productId: string; tipHash: string } | null;
        try { back = await ports.readback(p.docHash); }
        catch { const e = signedFail(new SongSellError("publish", SAY.checkFailed)); e.sent = sentAt(p) !== null; throw e; }
        if (back && back.productId === p.productId && back.tipHash === p.docHash) {
          markAccepted(p);
          published = { ...p, state: "published" };
          if (ports.pending.get()?.productId === p.productId) ports.pending.set(null);
          return published;
        }
        // 판 해시로는 없음 — 상품 ID 로 다른 판이 이미 있으면 보내지 않는다(어긋남).
        if (!back) {
          let byId: { productId: string; tipHash: string } | null = null;
          try { byId = await ports.readback(p.productId); } catch { const e = signedFail(new SongSellError("publish", SAY.checkFailed)); e.sent = sentAt(p) !== null; throw e; }
          if (byId && byId.productId === p.productId && byId.tipHash !== p.docHash) { conflicted.add(p.docHash); throw signedFail(new SongSellError("publish", SAY.conflict)); }
        }
      }
      posted.add(p.docHash);
      let r: PublishReply;
      // 답 없음(연결 끊김·시간 초과 = 던짐 또는 status 0) = 장터가 담았는지 모른다 → 「보냄(모름)」으로 적는다.
      const lost = () => { markSent(p); const e = signedFail(new SongSellError("publish", SAY.sent)); e.sent = true; return e; };
      try { r = await ports.publish(p.doc); } catch { throw lost(); }
      if (!r || !r.status) throw lost();
      // 12-14 6차(아스트라 P2): 200 인데 답 본문을 잃음 = 장터가 담았는지 모른다 → 「보냄(모름)」과 같게(5분 보호 · 다시 보내기 전에 읽기).
      if (r.status === 200 && (!r.body || typeof r.body !== "object")) throw lost();
      const b = (r.body && typeof r.body === "object" ? r.body : {}) as { ok?: unknown; id?: unknown; tip?: unknown };
      if (r.status === 429) throw signedFail(new SongSellError("publish", SAY.busy));
      if (r.status === 409) throw signedFail(new SongSellError("publish", SAY.conflict));
      if (r.status === 400 || r.status === 413 || r.status === 422) throw signedFail(new SongSellError("publish", SAY.invalid));
      if (r.status !== 200 || b.ok !== true || typeof b.id !== "string" || !HEX64.test(b.id) || b.id !== p.productId || b.tip !== p.docHash) throw signedFail(new SongSellError("publish", SAY.unavailable));
      markAccepted(p);
    }
    const done = await confirmRead(p);
    if (done) return done;
    if (conflicted.has(p.docHash)) throw signedFail(new SongSellError("publish", SAY.conflict));
    const e = signedFail(new SongSellError("readback", SAY.accepted)); e.accepted = true; throw e;
  }

  return {
    prepare, publish,
    /** 준비(서명까지) → 올리기 → 확인. 실패해도 준비물은 남는다(다시 누르면 같은 바이트). */
    async post(input: SongSellInput): Promise<Posted> { return publish(await prepare(input)); },
    current: () => prepared,
    isPublished: () => !!published,
    /** 장터가 받았지만 아직 다시 읽기로 확인 못 한 판인가. */
    isAccepted: () => !!prepared && !published && isAccepted(prepared),
    /** 장터에 같은 상품의 다른 판이 있다고 확인된 판인가(다시 보내지 않는다). */
    isConflict: () => !!prepared && conflicted.has(prepared.docHash),
    /** 보냈는데 답을 못 받은 판인가(다시 누르면 장터부터 본다). */
    isSent: () => !!prepared && !published && !isAccepted(prepared) && sentAt(prepared) !== null,
    /** 다음 곡: 올라간 판은 그대로 두고 화면 상태만 비운다. */
    reset() { prepared = null; published = null; },
    /**
     * 서명했지만 못 올린 판을 버리고 처음부터: 장터에 없다고 Rust 가 확인하면 목록에서 빼고 보관한 곡도 뺀다.
     * 장터에 이미 있으면(published) 버리지 않는다 — 올라간 것으로 본다. 확인 못 하면(unknown) 아무것도 바꾸지 않는다.
     */
    async discard(): Promise<DiscardResult> {
      if (!prepared || published) { prepared = null; published = null; return "removed"; }
      const p = prepared;
      if (isAccepted(p)) return "published";                  // 장터가 받은 판은 버리지 않는다
      // 12-14 5차(페이블 2): 보냈는데 답이 없던 판 — 몇 분은 지우지 않고, 그 뒤에도 장터(/r/<판 해시>)를 먼저 본다.
      const at = sentAt(p);
      if (at !== null) {
        if (clock() - at < SENT_HOLD_MS) return "recent";
        let back: { productId: string; tipHash: string } | null;
        try { back = await ports.readback(p.docHash); } catch { return "unknown"; }
        if (back && back.productId === p.productId) { markAccepted(p); return "published"; }
      }
      // 판 해시로는 없어도 장터에 이 상품 ID 가 있으면 올라간 것 — 지우지 않고 「장터가 받음」으로 둔다(단추 = 「링크 확인 다시 하기」).
      const r = await ports.unregister(p.productId).catch((): UnregisterResult => "unknown");
      const clear = () => { if (ports.pending.get()?.productId === p.productId) ports.pending.set(null); staleSet(staleGet().filter(x => x.productId !== p.productId)); };
      if (r === "removed") {
        const cid = p.storeCid || pendOf(p.productId)?.storeCid || "";
        if (cid) await ports.dropCipher(cid).catch(() => undefined);
        clear();
        prepared = null; published = null;
      } else if (r === "published") {
        // 12-14 7차(아스트라 P1-1·P2): /r/<상품 ID> 에 이 상품이 있다 — 장터의 지금 판이 내 판일 때만 「장터가 받음」.
        // 다른 판이면 어긋남(conflict): 지우지 않고 · 다시 보내지도 않는다(「링크 확인 다시 하기」가 POST 를 두 번 하지 않게).
        let back: { productId: string; tipHash: string } | null = null;
        try { back = await ports.readback(p.productId); } catch { return "unknown"; }
        if (back && back.productId === p.productId && back.tipHash !== p.docHash) { conflicted.add(p.docHash); return "conflict"; }
        clear(); markAccepted(p);
      }
      return r;
    },
  };
}

/* ── 내가 보고 보내기(손으로 보내기) ───────────────────────────────── */

/**
 * 구매자가 보낸 요청 글(RVPQ1) 하나를 사람이 보고 보낼 때 — 판매 창구 자동 판정과 **같은 core 규칙**(judgeProductAuto:
 * 서명된 상품 문서 · 주문 원문 = 체인 출력·메모 · 결제한 주소 · 이용료 1% · 확인 수)으로 본다. 맞으면 전곡을 여는 글(RVLG1)을 돌려준다.
 */
export function handDeliver(p: { requestText: string; product: VerifiedProductLock; key: Uint8Array; tx: LockTx | null; ledger: LockLedger; now: number; rng?: Rng }):
  { ok: true; grant: string; payer: string | null; entry: LedgerEntry } | { ok: false; code: string; wait: boolean } {
  const step = judgeProductAuto({ order: { request: p.requestText.trim() }, product: p.product, key: p.key, tx: p.tx, ledger: p.ledger, now: p.now, rng: p.rng });
  if (step.kind === "judged" && step.verdict.ok) return { ok: true, grant: step.verdict.grant, payer: step.verdict.payer ?? null, entry: step.verdict.entry };
  if (step.kind === "judged" && !step.verdict.ok) return { ok: false, code: step.verdict.code, wait: !!step.verdict.wait };
  return { ok: false, code: "code" in step ? String(step.code) : step.kind, wait: false };
}

/**
 * 12-14 3차(페이블 P2 · 아스트라 P1-4): 「내가 보고 보내기」를 자동 엔진과 **같은 대기열**로 — 요청을 대기열 주문으로 넣고(같은 주문은 한 번),
 * 대기열 장부로 다시 판정하고(judgeProductAuto), 결과를 applyAutoStep 으로 적는다. 열쇠 글은 주문에 **한 번만** 적히고,
 * 판매자 문(GET /lock/grant)·Nostr 문이 산 사람에게 그대로 준다. 부르는 쪽은 desk-queue-lock 안에서 읽기 → 이 함수 → 쓰기를 한다.
 */
export function manualDeliverQueue(p: { queue: AutoQueue; requestText: string; product: VerifiedProductLock; key: Uint8Array; tx: LockTx | null; nowMs: number; rng?: Rng }):
  { queue: AutoQueue; id: string | null; grant: string | null; wait: boolean; code: string | null } {
  const put = enqueueAutoRequest(p.queue, p.requestText, p.nowMs), id = put.id;
  if (!id) return { queue: p.queue, id: null, grant: null, wait: false, code: "queue" };
  // 「거래가 안 보임」은 나중에 바뀐다(노드가 늦게 따라잡음 · 거래를 다시 보냄) — 사람이 누르면 처음부터 다시 본다. 다른 거절은 그대로.
  const again = (o: AutoOrder): AutoOrder => o.id === id && o.state === "refused" && o.code === "tx-missing" ? { ...o, state: "waiting", code: undefined, received: p.nowMs, conf: 0, tries: 0, nextAt: p.nowMs } : o;
  const en = { id, queue: { ...put.queue, orders: put.queue.orders.map(again) } };
  const before = en.queue.orders.find(o => o.id === en.id)!;
  if (before.state === "delivered") return { queue: en.queue, id: en.id, grant: before.grant ?? null, wait: false, code: null };
  if (before.state === "refused") return { queue: en.queue, id: en.id, grant: null, wait: false, code: before.code ?? "refused" };
  const step = judgeProductAuto({ order: { request: p.requestText.trim() }, product: p.product, key: p.key, tx: p.tx, ledger: ledgerOfQueue(en.queue), now: Math.floor(p.nowMs / 1000), rng: p.rng });
  const queue = applyAutoStep(en.queue, en.id, step, p.nowMs);
  const after = queue.orders.find(o => o.id === en.id)!;
  return { queue, id: en.id, grant: after.state === "delivered" ? after.grant ?? null : null, wait: after.state === "waiting", code: after.code ?? null };
}
