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
 *   · 미리듣기: 폰 postSong 은 곡 미리듣기 칸을 싣지 않는다 → 여기도 싣지 않는다(화면의 재생은 이 컴퓨터 안에서 원본을 듣는 것뿐).
 *   · 같은 상품 ID 의 열쇠가 이미 이 컴퓨터에 있으면(취소 뒤 다시 누름) 그 열쇠로 잠근다 — 데스크탑 ensureProductKey 와 같은 규칙. 다른 열쇠를 쓰려 하면 Rust 가 EXISTS 로 거절한다.
 * 🔴 스위치(src/song-sell-flag.ts)가 꺼져 있으면 아무것도 부르지 않는다. 권리 확인이 없으면 서명을 부르지 않는다.
 */
import { sha256Hex } from "../core/creator/bytes";
import { buildLockSection, newProductKey, sealLockedFile, lockKeyId, type Rng } from "../core/creator/lock";
import { attachProductLock, productLockAsset, verifyProductLock, withCipherLocation, withDownloadTerms, type VerifiedProductLock } from "../core/creator/product-lock";
import { encodeProductDoc, productDocHash, productIdOf, signProductDoc, validateProductDoc, ProductError, FEE_TRACK_FORMAT, type ProductBody, type ProductDoc } from "../core/creator/product-doc";
import { feeKindOf, feeTrackV2Hash, validateFeeTrackV2, type FeeTrackV2 } from "../core/creator/fee-track-v2";
import { candidateCeilingBps } from "../core/creator/fee-policy";
import { ProductExtError, validateProductExt, verifyProductDocExt } from "../core/product-ext/ext";
import { DOWNLOAD_DAY_CHOICES, DOWNLOAD_DEFAULT_DAYS, isDownloadDays, songFormatOf, type SongFormat } from "../core/creator/download-terms";
import { cidV1RawOf } from "../core/creator/media-ref";
import { songSourceOf, withProductExt } from "../core/creator/product-translations";
import { magicProblem, songUploadProblem } from "../core/creator/upload-limits";
import { judgeProductAuto } from "../core/creator/auto-deliver-product";
import type { LedgerEntry, LockLedger, LockTx } from "../core/creator/lock";
import type { SignDigest } from "../core/signer/signmessage";
import { SONG_SELL_ENABLED } from "./song-sell-flag";

export const MUSIC_KIND = "music" as const;
export const SONG_MAX_BYTES = 200 * 1024 * 1024;
export const DAY_CHOICES = DOWNLOAD_DAY_CHOICES;
export const DEFAULT_DAYS = DOWNLOAD_DEFAULT_DAYS;
export const INTRO_MAX = 300;
export const TITLE_MAX = 80;
export type SongFile = { name: string; mime: string; bytes: Uint8Array };
export type SongSellInput = { title: string; priceText: string; downloadDays: number; intro?: string; song: SongFile | null; rights: boolean };

/* ── 수수료 일정(폰과 같은 자리 · 같은 대체값) ─────────────────────────── */
export type FeeContext = { track: FeeTrackV2; verified: boolean; launchHeight: number };
/**
 * 폰 network/real/index.ts feeTrack: 서명 확인된 일정이 없으면(연결 전·서명 없음) 「수수료 0 의 확인 안 된 일정」을 쓴다 — 수수료를 지어내지 않는다.
 * 데스크탑에는 아직 일정 주소가 없다(폰도 설정값 없음) → 이 값 그대로. 상품 문서의 feeSchedule = 이 일정의 해시, feeBps = 종류의 후보 상한(core).
 */
export const ZERO_TRACK = { format: FEE_TRACK_FORMAT, version: 2, steps: [{ kind: "other", bps: 0, announcedHeight: 1, effectiveHeight: 1 }] };
export const unsignedZeroFee = (): FeeContext => ({ track: validateFeeTrackV2(ZERO_TRACK), verified: false, launchHeight: 1 });

/* ── 칸 검사(폰 music-adapter songProblems 와 같은 말) ─────────────────── */
export const DOWNLOAD_DAYS_PROBLEM = "다시 받기 기간을 30일부터 3650일 사이의 날 수로 정해 주세요.";
export const RIGHTS_PROBLEM = "내가 만들었거나 허락받은 곡인지 확인해 주세요.";
export function songProblems(song: SongFile | null, rights: boolean, downloadDays: unknown): string[] {
  const out: string[] = [];
  if (!isDownloadDays(downloadDays)) out.push(DOWNLOAD_DAYS_PROBLEM);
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
/** 파일 이름 → 잠금 안의 경로(폰 songPath 와 같다). */
export const songPath = (name: string): string => `song.${/\.([a-z0-9]{1,5})$/i.exec(name)?.[1]?.toLowerCase() ?? "audio"}`;

/** 「5」「12.5」「1,000」 → 원자 단위(1e-8) 글. 소수 8자리까지. 아니면 null. (폰 parseAmountInput 의 한국어 규칙과 같은 결과) */
export function priceAtoms(text: string): string | null {
  const t = String(text ?? "").trim().replace(/,/g, "");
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
export function draftSongBody(input: { title: string; priceText: string }, at: { seller: string; payTo: string; fee: FeeContext }): { ok: true; value: ProductBody } | { ok: false; problems: string[] } {
  const title = input.title.trim().normalize("NFC"), problems: string[] = [];
  if (!title) problems.push("제목을 적어 주세요.");
  const price = priceAtoms(input.priceText);
  if (!price) problems.push("가격을 숫자로 적어 주세요. 예: 12.5");
  if (problems.length || !price) return { ok: false, problems };
  const body: ProductBody = {
    v: 1, kind: MUSIC_KIND, seller: at.seller, payTo: at.payTo, title, price, media: [],
    feeBps: candidateCeilingBps(feeKindOf(MUSIC_KIND)), feeSchedule: feeTrackV2Hash(at.fee.track), rev: 0, id: null, prev: null,
  };
  try { validateProductDoc({ ...body, sig: "" }); validateProductExt(body); }
  catch (e) { return { ok: false, problems: [(e instanceof ProductError || e instanceof ProductExtError) && PRODUCT_PROBLEM[(e as { code: string }).code] || "상품 정보를 다시 확인해 주세요."] }; }
  return { ok: true, value: body };
}

/** 잠그기 전 본문: x.songSource(곡 지문) · 소개가 있으면 x.translations.ko(제목·소개). 상품 ID 는 이 본문에서 나온다. */
export function withSongExt(body: ProductBody, song: SongFile, intro?: string): ProductBody {
  let draft = withProductExt(body as ProductBody & { x?: Record<string, never> }, "songSource", songSourceOf(song.bytes)) as ProductBody;
  const i = (intro ?? "").trim();
  if (i) draft = withProductExt(draft as ProductBody & { x?: Record<string, never> }, "translations", { ko: { title: draft.title, description: i } }) as ProductBody;
  return draft;
}

export type LockedSong = { key: Uint8Array; label: string; path: string; cipher: Uint8Array; plainSize: number; plainSha256: string; keyId: string };
/** 곡을 상품 열쇠 K 로 잠근다(폰 lockSong 과 같다 — key 를 주면 그 열쇠로). */
export function lockSong(p: { productId: string; song: SongFile; key?: Uint8Array; rng?: Rng }): LockedSong {
  const label = productLockAsset(p.productId), path = songPath(p.song.name);
  const key = p.key ? p.key.slice() : newProductKey(p.rng);
  const sealed = sealLockedFile({ key, asset: label, path, bytes: p.song.bytes, rng: p.rng });
  return { key, label, path, cipher: sealed.cipher, plainSize: sealed.plainSize, plainSha256: sealed.plainSha256, keyId: lockKeyId(label, key) };
}
/** 잠금 칸(폰 songLockSection 과 같다). */
export function songLockSection(l: LockedSong, cid: string, urls: readonly string[], terms: { downloadDays: number; format: SongFormat }) {
  const base = buildLockSection({ asset: l.label, key: l.key, files: [{ path: l.path, plainSize: l.plainSize, plainSha256: l.plainSha256, cid }], deliver: ["manual"] });
  const termed = withDownloadTerms(base, { downloadDays: terms.downloadDays, formats: { [l.path]: terms.format } });
  return withCipherLocation(termed, l.path, l.cipher, urls);
}

/* ── 연결 자리(포트) ─────────────────────────────────────────────── */
export type StoredCipher = { cid: string; urls: string[]; sha256: string; size: number };
export type PublishReply = { status: number; body: unknown };
export type SongSellPorts = {
  /** 가게 열쇠 공개키(Rust store_key_info). 없으면 null. */
  seller(): Promise<string | null>;
  /** 가게 열쇠 서명(Rust store_sign_doc · 확인 창). 본문의 seller 가 가게 열쇠가 아니면 Rust 가 거절한다. */
  signerFor(kind: "product", body: ProductBody): SignDigest;
  /** 이 곡만의 받는 주소(Rust work_pay_address — 있으면 다시 쓰고 없을 때만 만든다). */
  payTo(key: string): Promise<string>;
  fee(): Promise<FeeContext>;
  /** 잠근 곡을 내 곡 보관 자리에 둔다 → { cid(보관 자리 CID), urls(바깥에서 받을 주소), sha256, size(목록 값) }. */
  putCipher(cipher: Uint8Array): Promise<StoredCipher>;
  /** 올리지 않기로 한 잠근 곡을 보관 자리에서 뺀다. */
  dropCipher(cid: string): Promise<void>;
  keys: { get(name: string): Promise<Uint8Array | null>; put(name: string, key: Uint8Array): Promise<void> };
  /** 판매 창구 목록에 상품 문서 글을 둔다(Rust song_sell_register). */
  register(productId: string, docText: string): Promise<void>;
  publish(doc: ProductDoc): Promise<PublishReply>;
  /** /r/<해시> 를 다시 읽어 상품 ID·판 해시. 못 읽으면 null. */
  readback(hash: string): Promise<{ productId: string; tipHash: string } | null>;
  rng?: Rng;
  sleep?: (ms: number) => Promise<void>;
};

export const productKeyName = (productId: string) => `p.${productId}`;
export class SongSellError extends Error {
  constructor(readonly code: "closed" | "problems" | "seller" | "store" | "store-urls" | "key" | "key-exists" | "sign" | "verify" | "register" | "publish" | "readback", message: string, readonly problems: string[] = []) { super(message); }
}
export const SAY = {
  closed: "곡 팔기는 아직 열리지 않았어요.",
  seller: "가게 서명을 준비하지 못했어요. 지갑과 노드가 켜져 있는지 확인해 주세요.",
  payTo: "받는 주소를 만들지 못했어요. 지갑과 노드가 켜져 있는지 확인한 뒤 다시 눌러 주세요.",
  store: "이 컴퓨터에 곡을 두지 못했어요. 다시 해 주세요.",
  storeUrls: "이 컴퓨터에 곡은 두었지만, 바깥에서 받을 주소가 아직 열리지 않았어요. 바깥 연결(테일스케일·터널)을 확인해 주세요.",
  key: "이 컴퓨터에 잠금 정보를 저장하지 못했어요. 올리지 않았어요.",
  keyExists: "이 곡에는 이미 다른 잠금 정보가 있어요. 덮어쓰지 않았고 올리지 않았어요.",
  sign: "도장을 찍지 않았어요. 아무것도 올라가지 않았어요.",
  verify: "상품 정보를 다시 확인해 주세요. 올리지 않았어요.",
  register: "이 컴퓨터의 판매 목록에 넣지 못했어요. 올리지 않았어요.",
  busy: "잠시 후 다시 해 주세요.",
  unavailable: "지금은 장터에 올리지 못했어요. 인터넷을 확인하고 다시 눌러 주세요.",
  invalid: "이 상품 문서를 확인할 수 없어요.",
  conflict: "같은 상품의 다른 판이 이미 올라가 있어서 올리지 못했어요.",
  readback: "올렸지만 장터에서 아직 확인되지 않았어요. 잠시 뒤 다시 눌러 주세요.",
} as const;

const HEX64 = /^[a-f0-9]{64}$/;
const eq = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

export type Prepared = { productId: string; doc: ProductDoc; docHash: string; bytes: Uint8Array; verified: VerifiedProductLock; cid: string; storeCid: string; urls: string[]; fingerprint: string };
export type Posted = Prepared & { state: "published" };

/** 같은 곡·같은 칸이면 같은 준비물(다시 누를 때 새로 잠그지 않고 같은 바이트를 다시 올린다). */
export const inputFingerprint = (i: SongSellInput) => sha256Hex(new TextEncoder().encode(JSON.stringify([i.title.trim(), i.priceText.trim(), i.downloadDays, (i.intro ?? "").trim(), i.song ? sha256Hex(i.song.bytes) : null, i.song?.name ?? null])));

export function songSellSession(ports: SongSellPorts, opts: { enabled?: boolean } = {}) {
  const enabled = opts.enabled ?? SONG_SELL_ENABLED;
  let prepared: Prepared | null = null;
  let published: Posted | null = null;
  const sleep = ports.sleep ?? (ms => new Promise<void>(r => setTimeout(r, ms)));

  async function prepare(input: SongSellInput): Promise<Prepared> {
    if (!enabled) throw new SongSellError("closed", SAY.closed);
    const problems = songProblems(input.song, input.rights, input.downloadDays);
    if (problems.length || !input.song || !input.rights) throw new SongSellError("problems", problems[0] ?? RIGHTS_PROBLEM, problems);
    const song = input.song;
    const fp = inputFingerprint(input);
    if (prepared && prepared.fingerprint === fp) return prepared;
    const seller = await ports.seller().catch(() => null);
    if (!seller) throw new SongSellError("seller", SAY.seller);
    let payTo: string;
    try { payTo = await ports.payTo(`desk/${sha256Hex(song.bytes).slice(0, 24)}`); } catch { throw new SongSellError("seller", SAY.payTo); }
    const c = draftSongBody(input, { seller, payTo, fee: await ports.fee() });
    if (!c.ok) throw new SongSellError("problems", c.problems[0], c.problems);
    let draft: ProductBody;
    try { draft = withSongExt(c.value, song, (input.intro ?? "").slice(0, INTRO_MAX)); } catch { throw new SongSellError("problems", "소개를 300자 안으로 다시 적어 주세요.", ["소개를 300자 안으로 다시 적어 주세요."]); }
    const productId = productIdOf(draft);
    const name = productKeyName(productId);
    const had = await ports.keys.get(name).catch(() => { throw new SongSellError("key", SAY.key); });
    const locked = lockSong({ productId, song, key: had ?? undefined, rng: ports.rng });
    had?.fill(0);
    let stored: StoredCipher | null = null;
    const giveUp = async () => { if (stored) await ports.dropCipher(stored.cid).catch(() => undefined); };
    try {
      try { stored = await ports.putCipher(locked.cipher); } catch (e) { throw new SongSellError("store", e instanceof Error && e.message ? e.message : SAY.store); }
      // 보관 자리가 적은 크기·sha256 = 내 암호문(바뀌거나 잘리면 산 사람이 열 수 없다).
      const sha = sha256Hex(locked.cipher);
      if (stored.size !== locked.cipher.length || stored.sha256 !== sha) { await giveUp(); throw new SongSellError("store", SAY.store); }
      if (!stored.urls.length) { await giveUp(); throw new SongSellError("store-urls", SAY.storeUrls); }
      const cid = cidV1RawOf(sha);
      let body: ProductBody;
      try { body = attachProductLock(draft, songLockSection(locked, cid, stored.urls, { downloadDays: input.downloadDays, format: songFormatOf(song.name, song.mime) })); }
      catch { await giveUp(); throw new SongSellError("store-urls", SAY.storeUrls); }
      // K 보관이 서명·공개보다 먼저 — 다시 읽어 같은지 본다. 다른 열쇠가 이미 있으면 Rust 가 거절(EXISTS) → 올리지 않는다.
      if (!had) {
        try { await ports.keys.put(name, locked.key); }
        catch (e) { await giveUp(); throw /EXISTS/.test(String((e as Error)?.message ?? e)) ? new SongSellError("key-exists", SAY.keyExists) : new SongSellError("key", SAY.key); }
      }
      const back = await ports.keys.get(name).catch(() => null);
      const same = !!back && eq(back, locked.key);
      back?.fill(0);
      if (!same) { await giveUp(); throw new SongSellError(back ? "key-exists" : "key", back ? SAY.keyExists : SAY.key); }
      let doc: ProductDoc;
      try { doc = await signProductDoc(ports.signerFor("product", body), body); }
      catch { await giveUp(); throw new SongSellError("sign", SAY.sign); }
      let verified: VerifiedProductLock;
      try {
        verifyProductDocExt(doc, { expectedId: productId });
        verified = verifyProductLock(doc, { expectedId: productId, expectedSeller: seller });
      } catch { await giveUp(); throw new SongSellError("verify", SAY.verify); }
      if (verified.productId !== productId) { await giveUp(); throw new SongSellError("verify", SAY.verify); }
      const bytes = encodeProductDoc(doc);
      try { await ports.register(productId, new TextDecoder().decode(bytes)); } catch { await giveUp(); throw new SongSellError("register", SAY.register); }
      prepared = { productId, doc, docHash: productDocHash(doc), bytes, verified, cid, storeCid: stored.cid, urls: stored.urls, fingerprint: fp };
      return prepared;
    } finally { locked.key.fill(0); }
  }

  /** 올리기 + 다시 읽기. 같은 바이트를 몇 번 보내도 서버는 한 번만 담는다(내용 주소). 성공해야만 「published」. */
  async function publish(p: Prepared): Promise<Posted> {
    if (!enabled) throw new SongSellError("closed", SAY.closed);
    if (published && published.docHash === p.docHash) return published;
    let r: PublishReply;
    try { r = await ports.publish(p.doc); } catch { throw new SongSellError("publish", SAY.unavailable); }
    const b = (r.body && typeof r.body === "object" ? r.body : {}) as { ok?: unknown; id?: unknown; tip?: unknown };
    if (r.status === 429) throw new SongSellError("publish", SAY.busy);
    if (r.status === 409) throw new SongSellError("publish", SAY.conflict);
    if (r.status === 400 || r.status === 413 || r.status === 422) throw new SongSellError("publish", SAY.invalid);
    if (r.status !== 200 || b.ok !== true || typeof b.id !== "string" || !HEX64.test(b.id) || b.id !== p.productId || b.tip !== p.docHash) throw new SongSellError("publish", SAY.unavailable);
    for (let i = 0; i < 3; i++) {
      const back = await ports.readback(p.docHash).catch(() => null);
      if (back && back.productId === p.productId && back.tipHash === p.docHash) { published = { ...p, state: "published" }; return published; }
      if (i < 2) await sleep(1500);
    }
    throw new SongSellError("readback", SAY.readback);
  }

  return {
    prepare, publish,
    /** 준비(서명까지) → 올리기 → 확인. 실패해도 준비물은 남는다(다시 누르면 같은 바이트). */
    async post(input: SongSellInput): Promise<Posted> { return publish(await prepare(input)); },
    current: () => prepared,
    isPublished: () => !!published,
    reset() { prepared = null; published = null; },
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
