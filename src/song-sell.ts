/*
 * 데스크탑 곡 팔기 화면(2026-12-14 · 12-17 책·디지털 파일) — 「내 상품 올리기」 안 입구 「노래·책·파일 올려 팔기」에서만 연다(스위치 src/song-sell-flag.ts).
 * 흐름·규칙은 src/song-sell-core.ts(지갑 core 그대로). 이 파일은 화면과 Rust 연결 자리만 가진다.
 *
 * 화면 약속(승인 시안 12판 #frame-7 · 12-14 2차 아스트라·네온·페이블 고침):
 *   · 곡을 놓으면 작품 카드(정사각 표지 + 18% 나온 LP · 제목·값·파일 이름 · 이 컴퓨터에서 듣기 · 촘촘한 파형(재생 진행·눌러서 옮기기) · 짧은 소개).
 *   · 「원본 보관 · 서명」: 잠근 곡은 이 컴퓨터에 · 상품 문서(제목·가격·서명)는 공개 장터에 — 둘을 나눠 적는다.
 *   · 정산 줄(판매가 · 이용료 · 받을 금액)은 문서와 같은 수수료 일정에서만 — 확인 전이면 「이용료 규칙 확인 전」.
 *   · 권리 확인 하나(안 켜면 단추 바로 위에 이유 · 서명은 불리지 않는다) → 「지갑 열고 도장 찍기」.
 *     누른 순간부터 제목·가격·기간·소개·파일은 잠긴다(서명한 값 = 보이는 값).
 *   · 올리기와 다시 읽기가 **둘 다** 끝나면 먼저 마지막 자리(접힌 확인 카드 · 아래 「팔리면 어떻게 보낼까요」)를 그리고,
 *     그 자리 위에서 도장이 내려앉은 뒤(약 900ms)에만 「도장 완료 · 장터에 올라감」과 알림. 인장은 움직이지 않는다.
 *   · 서명·보관 뒤 실패는 그렇다고 적고, 다시 누르면 같은 문서를 다시 올린다(다시 서명하지 않음). 「처음부터 다시」는 장터에 없다고 확인될 때만 치운다.
 *   · 「팔리면 어떻게 보낼까요」 고름 표시는 **실제** 자동 보내기 상태만 따른다. 눌러도 바뀌지 않고 설정 칸으로 안내한다(여기서 켜거나 끄지 않는다).
 *   · 끝나면 「다음 곡 올리기」.
 *   · 12-17 맨 위에서 노래 / 책 / 파일을 고른다. 책·파일은 파형·재생·LP 없이 단정한 파일 카드(사진 파일이면 그 사진), 노래에는 장르 칩(안 골라도 된다).
 *   · 움직임 줄이기: 큰 도장 없이 제목 옆 작은 인장만.
 * style="…" 속성은 쓰지 않는다(CSP) — 모양은 song-sell.css.
 */
import "./song-sell.css";
import { copyHtml, setCopyText, t, tf } from "./i18n";
import {
  DAY_CHOICES, DEFAULT_DAYS, INTRO_MAX, SAY, TITLE_MAX, SongSellError, atomsText, feeCeilingBps, manualDeliverQueue, priceAtoms, priceProblem, productKeyName, settlementAtBps, settlementOf, songProblems, songSellSession, unsignedZeroFee, embeddedFee, feeVerified,
  FILE_PRODUCT_EXT, MUSIC_GENRES, MUSIC_GENRE_LABELS, MUSIC_KIND, SELL_KINDS, openProblems, fileProductMime, isFileProductKind, FILE_PRODUCT_MAX_BYTES,
  type FeeContext, type PendingDraft, type SongFile, type SongSellInput, type SongSellPorts, type DiscardResult, type SellKind, type MusicGenre,
  SIGN_DECLINED, isSeedLocked,
} from "./song-sell-core";
import { readDeskProducts, type DeskProduct } from "../core/creator/auto-deliver-product";
import { orderProduct } from "./desk-probe";
import { readAutoQueue } from "../core/creator/auto-deliver";
import { intermediaryFooterHtml } from "./intermediary-footer";
import { DESK_QUEUE_EVENT, withDeskQueue } from "./desk-queue-lock";
import { decodeProductLockRequest } from "../core/creator/product-lock";
import { base64Decode, base64Encode, sha256Hex } from "../core/creator/bytes";
import type { StoreKeyPort } from "./device-connect";
import { ANNOUNCE_MAX_AGE_SEC, ANNOUNCE_REFRESH_SEC, AnnounceError, announcer, doorOfDoc, forgetShelf, productShareUrl, type Announcer } from "./product-announce";
import type { VerifiedProductLock } from "../core/creator/product-lock";
import { songPrefill } from "./mcp-local-rules";
import { openConfirm } from "./confirm-dialog";
import { fillLook, lookHtml } from "./product-look";
import { PREVIEW_SECONDS, SHOTS_MAX, coverInside, cutPreview, previewLength, previewStartMax, previewStartOf, publicImage, type PreviewCut } from "./product-public";
import type { LockTx } from "../core/creator/lock";
import { invokeTxInfo } from "./auto-deliver";

export type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
const RVN_ADDRESS = /^R[1-9A-HJ-NP-Za-km-z]{25,34}$/;
const CHUNK = 32 * 1024;
/** 이용료 높이를 기다리는 끝. 넘으면 높이 없이 실린 일정으로 간다(문서에는 일정 해시와 상한만 적힌다). */
const FEE_HEIGHT_WAIT_MS = 8_000;
const PENDING_KEY = "rv-song-sell-pending-v1";
const STALE_KEY = "rv-song-sell-stale-v1";

const browserStorage = (): Storage | null => { try { return localStorage; } catch { return null; } };

/* ── Rust 연결(포트) ──────────────────────────────────────────── */
/**
 * 정산 줄 높이 = 내 노드 팁 + 1(폰 구매 견적 quoteFee 와 같은 높이). 노드가 따라잡는 중이거나 못 읽으면 undefined —
 * 그때 정산 줄은 숫자를 지어내지 않는다(올리기는 막지 않는다: 문서에는 일정 해시와 상한만 적힌다).
 */
export const chainNextHeight = async (invoke: Invoke): Promise<number | undefined> => (await chainHeight(invoke)).height;
/** 다음 블록 높이, 모르면 까닭: off = 노드가 답하지 않음 · sync = 답은 오지만 장부를 아직 다 못 따라잡음. */
export async function chainHeight(invoke: Invoke): Promise<{ height?: number; wait?: "off" | "sync" }> {
  try {
    const o = await invoke<{ blocks?: unknown; synced?: unknown }>("chain_overview");
    const b = o?.blocks;
    return o?.synced === true && typeof b === "number" && Number.isSafeInteger(b) && b > 0 ? { height: b + 1 } : { wait: "sync" };
  } catch { return { wait: "off" }; }
}
/** 높이를 정해진 시간만 기다린다. */
async function heightSoon(invoke: Invoke): Promise<{ height?: number; wait?: "off" | "sync" }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<{ wait: "off" }>(r => { timer = setTimeout(() => r({ wait: "off" }), FEE_HEIGHT_WAIT_MS); });
  try { return await Promise.race([chainHeight(invoke), late]); } finally { clearTimeout(timer); }
}
export function tauriSongSellPorts(invoke: Invoke, storeKey: StoreKeyPort, opt: { sleep?: (ms: number) => Promise<void>; pollMs?: number; maxWaitMs?: number; storage?: Storage | null; /** 시험 빌드 전용(song-sell-flag songSellTestFee) — { unverified: true } 면 확인 전 일정, 아니면 실린 서명 일정 + 준 높이. 출하 = 실린 서명 일정 + 내 노드 높이. */ fee?: () => Promise<unknown>; /** 12-18 서명 직전 지갑 열기(main.ts ensureUnlocked). 올리기 앞에서 연 60초가 파일 보관·확인 창을 기다리는 사이 지나 「[SEED_LOCKED]」로 실패하던 것을 막는다. false = 사장이 그만둠. */ unlock?: () => Promise<boolean> } = {}): SongSellPorts & { announce: Announcer } {
  const sleep = opt.sleep ?? (ms => new Promise<void>(r => setTimeout(r, ms)));
  const storage = opt.storage === undefined ? browserStorage() : opt.storage;
  const store = async (body: Record<string, unknown>) => {
    const r = await invoke<{ status: number; body: Record<string, unknown> }>("song_sell_store", { body });
    return { status: Number(r?.status) || 0, body: (r?.body && typeof r.body === "object" ? r.body : {}) as Record<string, unknown> };
  };
  const said = (b: Record<string, unknown>, fallback: string) => new Error(typeof b.error === "string" && b.error ? b.error.slice(0, 200) : fallback);
  /** 이 컴퓨터 보관 자리에 하나 둔다(start → 조각 → finish → status). */
  async function put(cipher: Uint8Array, kind: "song-cipher" | "public", mime: string, lock?: object) {
      const started = await store({ action: "start", kind, mime, size: cipher.length, sha256: sha256Hex(cipher) });
      if (started.status !== 200 || typeof started.body.id !== "string") throw said(started.body, "이 컴퓨터에 파일을 두지 못했어요. 다시 해 주세요.");
      const id = started.body.id;
      for (let off = 0; off < cipher.length;) {
        const piece = cipher.subarray(off, Math.min(cipher.length, off + CHUNK));
        const r = await store({ action: "chunk", id, offset: off, data: base64Encode(piece) });
        if (r.status !== 200) { await store({ action: "cancel", id }).catch(() => undefined); throw said(r.body, "이 컴퓨터에 파일을 두지 못했어요. 다시 해 주세요."); }
        off += piece.length;
      }
      const fin = await store({ action: "finish", id, ...(lock ? { lock } : {}) });
      if (fin.status !== 200) throw said(fin.body, "이 컴퓨터에 파일을 두지 못했어요. 다시 해 주세요.");
      const pollMs = opt.pollMs ?? 1500, maxWait = opt.maxWaitMs ?? 3 * 60_000;
      for (let waited = 0; waited <= maxWait; waited += pollMs) {
        const r = await store({ action: "status", id });
        const st = String(r.body.status ?? "");
        if (st === "done") {
          const urls = Array.isArray(r.body.urls) ? r.body.urls.filter((u): u is string => typeof u === "string").slice(0, 3) : [];
          return { cid: String(r.body.cid ?? ""), urls, sha256: String(r.body.sha256 ?? ""), size: Number(r.body.size) || 0 };
        }
        if (st === "failed" || r.status !== 200) throw said({ error: r.body.message ?? r.body.error }, "이 컴퓨터에 파일을 두지 못했어요. 다시 해 주세요.");
        await sleep(pollMs);
      }
      throw new Error("이 컴퓨터가 오래 답하지 않아요. 다시 해 주세요.");
  }
  return {
    seller: async () => (await storeKey.info())?.storeKey ?? null,
    signerFor: (kind, body, also) => {
      const sign = storeKey.signerFor(kind, body as never, also);
      if (!opt.unlock) return sign;
      const unlock = opt.unlock;
      return async digest => {
        // 서명 바로 앞에서 다시 연다 — 앞에서 연 시간이 보관하는 사이 지났을 수 있다(열려 있으면 묻지 않는다).
        if (!(await unlock())) throw new Error(SIGN_DECLINED);
        try { return await sign(digest); }
        catch (e) {
          // 확인 창을 오래 보는 사이 지갑이 다시 잠겼다 — 한 번만 다시 열고 다시 묻는다(확인 창도 다시 뜬다: 서명 허락은 건너뛰지 않는다).
          if (!isSeedLocked(e)) throw e;
          if (!(await unlock())) throw new Error(SIGN_DECLINED);
          return await sign(digest);
        }
      };
    },
    announce: announcer(invoke as never, storeKey, storage),
    door: async () => { const d = await invoke<unknown>("song_sell_door"); return typeof d === "string" ? d : null; },
    payTo: async (key, kind) => {
      const r = await invoke<{ address?: string }>("work_pay_address", { kind, key });
      const a = String(r?.address ?? "");
      if (!RVN_ADDRESS.test(a)) throw new Error("address");
      return a;
    },
    fee: opt.fee
      ? async () => { const f = ((await opt.fee!()) ?? {}) as { unverified?: boolean; height?: number }; return f.unverified ? unsignedZeroFee() : embeddedFee(f.height); }
      : async () => { const h = await heightSoon(invoke); return { ...embeddedFee(h.height), ...(h.wait ? { wait: h.wait } : {}) }; },
    ...(opt.fee ? {} : { feeNow: () => embeddedFee() }),
    putCipher: (cipher, lock) => put(cipher, "song-cipher", "", lock),
    putPublic: (bytes, mime) => put(bytes, "public", mime),
    dropCipher: async cid => { await invoke("song_sell_store", { body: { action: "drop", cid } }); },
    keys: {
      get: async name => { const r = await invoke<{ hex?: string | null }>("lock_secret_get", { name }); return r?.hex ? Uint8Array.from(r.hex.match(/../g) ?? [], h => parseInt(h, 16)) : null; },
      put: async (name, key) => { await invoke("lock_secret_put", { name, hex: Array.from(key, b => b.toString(16).padStart(2, "0")).join("") }); },
    },
    register: async (productId, doc) => { await invoke("song_sell_register", { productId, doc }); },
    registered: async productId => {
      const r = await invoke<{ products?: Array<{ productId?: unknown; doc?: unknown }> }>("auto_deliver_state");
      const hit = (Array.isArray(r?.products) ? r.products : []).find(p => p?.productId === productId);
      return typeof hit?.doc === "string" ? hit.doc : null;
    },
    unregister: async productId => {
      const r = await invoke<{ result?: string }>("song_sell_unregister", { productId });
      return r?.result === "removed" || r?.result === "published" ? r.result : "unknown";
    },
    pending: {
      get: () => {
        try {
          const v = JSON.parse(storage?.getItem(PENDING_KEY) ?? "null") as PendingDraft | null;
          return v && /^[a-f0-9]{64}$/.test(String(v.productId)) && typeof v.storeCid === "string" ? v : null;
        } catch { return null; }
      },
      set: p => { try { if (p) storage?.setItem(PENDING_KEY, JSON.stringify(p)); else storage?.removeItem(PENDING_KEY); } catch { /* 다음 준비 때 다시 */ } },
    },
    publish: async doc => { const r = await invoke<{ status?: number; body?: unknown }>("song_sell_publish", { doc }); return { status: Number(r?.status) || 0, body: r?.body ?? null }; },
    // 장터에 없음(404 · 다른 상품) = null · 연결 끊김·서버 오류 = 던짐(모름 — 다시 보내지 않는다).
    readback: async hash => {
      const r = await invoke<{ status?: number; productId?: string; tipHash?: string }>("song_sell_readback", { hash });
      if (r?.productId && r?.tipHash) return { productId: r.productId, tipHash: r.tipHash };
      if (Number(r?.status) === 404) return null;   // 200 인데 상품 링크가 없음 = 본문을 잃음 → 모름(다시 보내지 않는다)
      throw new Error("readback-unknown");
    },
    stale: {
      get: () => {
        try {
          const v = JSON.parse(storage?.getItem(STALE_KEY) ?? "[]") as PendingDraft[];
          return Array.isArray(v) ? v.filter(x => x && /^[a-f0-9]{64}$/.test(String(x.productId)) && typeof x.storeCid === "string").slice(-50) : [];
        } catch { return []; }
      },
      set: list => { try { if (list.length) storage?.setItem(STALE_KEY, JSON.stringify(list.slice(-50))); else storage?.removeItem(STALE_KEY); } catch { /* 다음 준비 때 다시 */ } },
    },
    sleep,
  };
}

/* ── 화면 ─────────────────────────────────────────────────────── */
export type SongSellScreenDeps = {
  invoke: Invoke;
  ports: SongSellPorts & { announce?: Announcer };
  /** 스위치(기본 = src/song-sell-flag.ts). 시험 빌드만 켠다. */
  enabled: boolean;
  /** 노드 지갑 잠금 풀기(main.ts ensureUnlockedStrict — 새 잠금 화면을 만들지 않는다). false = 사장이 취소 · 열지 못하면 던진다(오류 창은 이미 보였다). */
  ensureUnlocked: (why: string) => Promise<boolean>;
  /** 기존 「자고 있어도 팔기」 칸(#ad-card)으로 데려간다. 켜거나 끄지는 않는다. */
  openAutoSetting: () => void;
  /** 「글 복사」에 쓰는 클립보드(시험·Tauri 주입용). 없으면 navigator.clipboard. */
  clipboard?: (text: string) => Promise<void>;
  reducedMotion?: () => boolean;
  now?: () => number;
};

const esc = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const MIME_BY_EXT: Record<string, string> = { wav: "audio/wav", flac: "audio/flac", mp3: "audio/mpeg", m4a: "audio/mp4", ogg: "audio/ogg", opus: "audio/ogg", aiff: "audio/aiff", aif: "audio/aiff" };
const AUDIO_PATH = /\.(wav|flac|mp3|m4a|ogg|opus|aiff?)$/i;
const extName = (name: string) => /\.([a-z0-9]{1,5})$/i.exec(name)?.[1]?.toLowerCase() ?? "";
/** 놓은 파일의 형식 이름(브라우저가 준 값 · 없으면 확장자로). 책·파일은 core 표. */
const mimeFor = (kind: SellKind, name: string, given = "") => (isFileProductKind(kind) ? fileProductMime(extName(name)) : given || MIME_BY_EXT[extName(name)] || "");
const takesPath = (kind: SellKind, path: string) => (isFileProductKind(kind) ? FILE_PRODUCT_EXT[kind].includes(extName(path)) : AUDIO_PATH.test(path));
const PICTURE = /^image\/(png|jpeg|webp|gif)$/;
/** 종류마다 다른 말 한 곳. */
const KIND_COPY: Record<SellKind, { tab: string; noun: string; drop: string; formats: string; accept: string; title: string; keep: string; rights: string; next: string; /** 소개 칸에 흐리게 보이는 예시 한 줄. */ intro: string; /** 맛보기 그림 안내. */ shots: string; unlock: string; wrong: string; stamped: string; taken: string }> = {
  music: { tab: "노래", noun: "곡", drop: "곡 파일을 여기에 놓아 주세요", formats: "WAV · FLAC · MP3 · M4A", accept: "audio/*,.wav,.flac,.mp3,.m4a", title: "곡 제목",
    keep: "원본은 잠가서 이 컴퓨터에 둬요. 켜져 있을 때 산 사람이 받아요. 컴퓨터를 잃으면 이미 판 곡도 다시 보낼 수 없어요.", rights: "이 노래는 내가 만들었거나 팔 권리가 있어요", next: "다음 곡 올리기", intro: "예: 비 오는 밤 버스에서 쓴 노래예요", shots: "맛보기 그림은 3장까지 더할 수 있어요.", unlock: "곡을 올리려면 지갑을 열어야 해요.",
    wrong: "소리 파일(mp3·m4a·wav 등)만 올릴 수 있어요.", stamped: "올리던 곡이 있어요. 「링크 다시 만들기」나 「처음부터 다시」를 눌러 주세요.", taken: "이 곡은 이미 올라갔어요. 「링크 확인 다시 하기」를 눌러 주세요." },
  book: { tab: "책", noun: "책", drop: "책 파일을 여기에 놓아 주세요", formats: "PDF · EPUB · 80MB 까지", accept: ".pdf,.epub", title: "책 제목",
    keep: "원본은 잠가서 이 컴퓨터에 둬요. 켜져 있을 때 산 사람이 받아요. 컴퓨터를 잃으면 이미 판 파일도 다시 보낼 수 없어요.", rights: "내가 만들었거나 팔아도 된다고 허락받은 파일이에요", next: "다음 책 올리기", intro: "예: 걸어서 한 시간, 골목 열두 곳 이야기", shots: "앞쪽 몇 쪽을 찍은 그림을 3장까지 더하면 사기 쉬워요.", unlock: "파일을 올리려면 지갑을 열어야 해요.",
    wrong: "책은 PDF·EPUB 파일만 올릴 수 있어요.", stamped: "올리던 파일이 있어요. 「링크 다시 만들기」나 「처음부터 다시」를 눌러 주세요.", taken: "이 파일은 이미 올라갔어요. 「링크 확인 다시 하기」를 눌러 주세요." },
  digital: { tab: "파일", noun: "파일", drop: "팔 파일을 여기에 놓아 주세요", formats: "PDF · EPUB · ZIP · 사진 · 소리 · 영상(MP4) · 80MB 까지", accept: FILE_PRODUCT_EXT.digital.map(e => `.${e}`).join(","), title: "상품 이름",
    keep: "원본은 잠가서 이 컴퓨터에 둬요. 켜져 있을 때 산 사람이 받아요. 컴퓨터를 잃으면 이미 판 파일도 다시 보낼 수 없어요.", rights: "내가 만들었거나 팔아도 된다고 허락받은 파일이에요", next: "다음 파일 올리기", intro: "예: 바로 쓰는 손글씨 글꼴 열두 벌이에요", shots: "안을 보여 주는 화면 그림을 3장까지 더하면 사기 쉬워요.", unlock: "파일을 올리려면 지갑을 열어야 해요.",
    wrong: "PDF·EPUB·ZIP·사진·소리·영상(MP4) 파일만 올릴 수 있어요.", stamped: "올리던 파일이 있어요. 「링크 다시 만들기」나 「처음부터 다시」를 눌러 주세요.", taken: "이 파일은 이미 올라갔어요. 「링크 확인 다시 하기」를 눌러 주세요." },
};
const sizeText = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
const dayLabel = (n: number) => (n % 365 === 0 ? tf("{0}년", n / 365) : tf("{0}일", n));
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const AUDIO_PROBLEM = "이 파일을 소리로 읽지 못했어요. 1초 이상 재생되는 곡 파일을 골라 주세요.";
const AUDIO_READING = "곡을 읽는 중이에요.";
const BARS = 52;
/** 「파일을 어떻게 보낼까요」를 물었다는 표시(이 컴퓨터). */
const ASKED_SEND = "rv-sell-send-asked";

const sealSvg = (gid: string) => `<svg viewBox="0 0 64 64" aria-hidden="true"><defs><radialGradient id="${gid}" cx="38%" cy="32%" r="70%"><stop offset="0" stop-color="#f6dc9c"/><stop offset=".55" stop-color="#c9973f"/><stop offset="1" stop-color="#7d5a1f"/></radialGradient></defs>
<path d="M32 2l5 4 6-1 3 5 6 2v6l4 5-3 5 1 6-5 3-2 6h-6l-5 4-5-3-6 1-3-5-6-2v-6l-4-5 3-5-1-6 5-3 2-6h6z" fill="url(#${gid})" stroke="#5c4112" stroke-width="1"/>
<circle cx="32" cy="32" r="17" fill="none" stroke="#5c4112" stroke-width="1.4" opacity=".7"/><path d="M32 20l9 8-4 14h-10l-4-14z" fill="#5c4112" opacity=".75"/></svg>`;
const SEAL_OUTLINE = `<svg viewBox="0 0 64 64" aria-hidden="true"><path d="M32 2l5 4 6-1 3 5 6 2v6l4 5-3 5 1 6-5 3-2 6h-6l-5 4-5-3-6 1-3-5-6-2v-6l-4-5 3-5-1-6 5-3 2-6h6z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-dasharray="3 3"/></svg>`;
const PLAY = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 3l8 5-8 5z" fill="currentColor"/></svg>`;
const PAUSE = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 3h3v10H4zM9 3h3v10H9z" fill="currentColor"/></svg>`;

const SONG_NOTE = "위 재생은 이 컴퓨터에서만 들려요.";
const HEAR_ON = "고른 {0}초는 누구나 들을 수 있어요. 나머지는 산 사람만 들어요.", HEAR_OFF = "미리듣기 없이 올려요. 들어 보고 사는 사람이 많아서 켜 두는 편이 좋아요.", HEAR_SHORT = "곡이 너무 짧아서 미리듣기는 만들지 않아요.";
const HEAR_MAKING = "미리듣기를 만드는 중이에요.", HEAR_FAILED = "미리듣기를 만들지 못했어요. 시작 지점을 바꾸거나 미리듣기를 꺼 주세요.";
const PIC_FAILED = "이 그림은 쓸 수 없어요. JPG·PNG·WEBP 그림을 골라 주세요.";
const FILE_NOTE = "산 사람이 받은 파일을 남에게 주는 것까지는 막을 수 없어요.";
const line = (d: string) => `<svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><path d="${d}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const KIND_ICON: Record<SellKind, string> = {
  music: line("M7.5 14.5V5l8-1.8v9.3M7.5 14.5a2.2 2.2 0 1 1-4.4 0 2.2 2.2 0 0 1 4.4 0ZM15.5 12.5a2.2 2.2 0 1 1-4.4 0 2.2 2.2 0 0 1 4.4 0Z"),
  book: line("M10 5.2C8.3 4 6 3.6 3 3.8v11.4c3-.2 5.3.2 7 1.4 1.7-1.2 4-1.6 7-1.4V3.8c-3-.2-5.3.2-7 1.4ZM10 5.2v11.4"),
  digital: line("M5 2.8h6.5L15.5 7v10.2H5ZM11.3 3v4.2h4"),
};
const MARKUP = `
  <h1>${copyHtml("노래·책·파일 올려 팔기")}</h1>
  <p class="meta">${copyHtml("파일을 놓고 「올리기」를 한 번 누르면 파는 링크가 생기고, 장터 목록에도 올라가요.")}</p>
  <div class="ss-kinds" id="ss-kinds" role="radiogroup" aria-label="${esc(t("무엇을 팔까요"))}">
    ${SELL_KINDS.map(k => `<button type="button" class="ss-kind" role="radio" data-kind="${k}" aria-checked="${k === MUSIC_KIND}" tabindex="${k === MUSIC_KIND ? 0 : -1}">${KIND_ICON[k]}<span>${copyHtml(KIND_COPY[k].tab)}</span></button>`).join("")}
  </div>
  <div class="ss-grid">
    <div class="ss-left">
    <section class="ss-card" id="ss-work" aria-label="${esc(t("작품 카드"))}">
      <div class="ss-head"><span class="ss-head-title">${copyHtml("작품 카드")}</span><span class="ss-pill" id="ss-state-pill" hidden></span></div>
      <label class="ss-drop" id="ss-drop">
        <span class="ss-drop-big" id="ss-drop-big">${copyHtml(KIND_COPY.music.drop)}</span>
        <span class="ss-drop-sub"><span id="ss-drop-formats">${copyHtml(KIND_COPY.music.formats)}</span><span>${copyHtml("놓으면 바로 알아봐요")}</span></span>
        <span class="ss-btn ss-ghost">${copyHtml("파일 고르기")}</span>
        <input type="file" id="ss-file" accept="audio/*,.wav,.flac,.mp3,.m4a" />
      </label>
      <div class="ss-filled" id="ss-filled" hidden>
        <div class="ss-meta-row">
          <div class="ss-doc" id="ss-doc" aria-hidden="true" hidden></div>
          <div class="ss-cover-wrap" id="ss-cover" aria-hidden="true"><span class="ss-cover-disc"></span><span class="ss-cover"><span class="ss-cover-moon"></span><img class="ss-cover-img" id="ss-cover-img" alt="" hidden /></span></div>
          <div class="ss-meta">
            <input class="ss-title" id="ss-title" type="text" maxlength="${TITLE_MAX}" aria-label="${esc(t("곡 제목"))}" placeholder="${esc(t("곡 제목"))}" />
            <div class="ss-price"><input id="ss-price" type="text" inputmode="decimal" aria-label="${esc(t("판매가"))}" placeholder="5" /><span>RVN</span></div>
            <div class="ss-file-row"><span class="ss-file-name" id="ss-file-name"></span><button type="button" class="ss-btn ss-ghost ss-swap" id="ss-swap">${copyHtml("다른 파일로")}</button></div>
          </div>
        </div>
        <div class="ss-player" id="ss-player">
          <button type="button" class="ss-play" id="ss-play" aria-label="${esc(t("이 컴퓨터에서 듣기"))}" aria-pressed="false">${PLAY}</button>
          <div class="ss-wave" id="ss-wave" role="slider" tabindex="0" aria-label="${esc(t("재생 위치"))}" aria-valuemin="0" aria-valuemax="0" aria-valuenow="0"></div>
          <span class="ss-time mono" id="ss-time">0:00 / 0:30</span>
        </div>
        <p class="ss-note" id="ss-kind-note">${copyHtml(SONG_NOTE)}</p>
        <div class="ss-hear" id="ss-hear">
          <label class="ss-hear-top"><input type="checkbox" id="ss-hear-on" checked /> <span>${copyHtml("사기 전에 들려줄 미리듣기")}</span></label>
          <div class="ss-hear-pick" id="ss-hear-pick">
            <input type="range" id="ss-hear-at" min="0" max="0" step="1" value="0" aria-label="${esc(t("미리듣기 시작 지점"))}" />
            <span class="mono ss-hear-range" id="ss-hear-range"></span>
            <button type="button" class="ss-btn ss-ghost" id="ss-hear-play">${copyHtml("들어 보기")}</button>
          </div>
          <p class="ss-note" id="ss-hear-note"></p>
        </div>
        <div class="ss-field"><label class="ss-days-label" for="ss-intro">${copyHtml("짧은 소개")}</label><span class="ss-count mono" id="ss-intro-count"></span></div>
        <textarea class="ss-intro" id="ss-intro" maxlength="${INTRO_MAX}" rows="3"></textarea>
        <div class="ss-pics" id="ss-pics">
          <div class="ss-field"><span class="ss-days-label">${copyHtml("표지와 맛보기 그림")}</span></div>
          <div class="ss-pic-row" id="ss-pic-row"></div>
          <div class="ss-pic-found" id="ss-pic-found" hidden><img id="ss-pic-found-img" alt="" /><div><p>${copyHtml("파일 안에서 찾은 그림이에요. 표지로 쓸까요?")}</p>
            <div class="ss-pic-acts"><button type="button" class="ss-btn" id="ss-pic-use">${copyHtml("표지로 쓰기")}</button><button type="button" class="ss-btn ss-ghost" id="ss-pic-skip">${copyHtml("쓰지 않기")}</button></div></div></div>
          <input type="file" id="ss-pic-file" accept="image/png,image/jpeg,image/webp" hidden />
          <p class="ss-note"><span id="ss-pic-note"></span> ${copyHtml("그림은 누구나 볼 수 있어요. 찍은 곳 정보는 지우고 줄여서 올려요.")}</p>
          <p class="ss-say ss-bad" id="ss-pic-say" role="status"></p>
        </div>
        <div class="ss-genres" id="ss-genres" role="radiogroup" aria-label="${esc(t("장르"))}">
          <span class="ss-days-label">${copyHtml("장르(선택)")}</span>
          ${MUSIC_GENRES.map(g => `<button type="button" class="ss-chip ss-genre" role="radio" data-genre="${g}" aria-checked="false">${copyHtml(MUSIC_GENRE_LABELS[g])}</button>`).join("")}
        </div>
        <div class="ss-days-row">
          <div class="ss-days" role="radiogroup" aria-label="${esc(t("산 뒤 다시 받기 기간"))}">
            <span class="ss-days-label">${copyHtml("산 뒤 다시 받기")}</span>
            ${DAY_CHOICES.map(n => `<button type="button" class="ss-chip" role="radio" data-days="${n}" aria-checked="${n === DEFAULT_DAYS}">${esc(dayLabel(n))}</button>`).join("")}
          </div>
        </div>
      </div>
      <div class="ss-storage">
        <div class="ss-storage-head"><span>${copyHtml("파일 보관과 공개 정보")}</span><span class="ss-badge" id="ss-storage-badge" hidden></span></div>
        <p class="ss-storage-sub" id="ss-keep">${copyHtml(KIND_COPY.music.keep)}</p>
        <p class="ss-storage-sub">${copyHtml("제목·가격·그림과 이야기 이름·가게·받는 주소는 누구나 볼 수 있어요.")}</p>
      </div>
    </section>
    <section class="ss-card ss-seen" id="ss-seen" aria-label="${esc(t("사는 사람이 보는 모습"))}" hidden>
      <div class="ss-head"><span class="ss-head-title">${copyHtml("사는 사람이 보는 모습")}</span></div>
      <div id="ss-seen-body"></div>
    </section>
    </div>
    <div class="ss-right" id="ss-right">
      <section class="ss-confirm" id="ss-confirm" aria-label="${esc(t("올리기 전 마지막 확인"))}">
        <div class="ss-stamp-layer" id="ss-stamp" aria-hidden="true"><div class="ss-ring"></div><div class="ss-wax">${sealSvg("ss-brass-big")}</div></div>
        <div class="ss-confirm-head">
          <span class="ss-head-seal" id="ss-head-seal">${SEAL_OUTLINE}</span>
          <div class="ss-confirm-words"><div class="ss-confirm-title" id="ss-confirm-title">${copyHtml("올리기 전 마지막 확인")}</div>
          <div class="ss-confirm-sub" id="ss-confirm-sub">${copyHtml("내 가게 이름으로 올라가요")}</div></div>
        </div>
        <div class="ss-collapsed-meta"><span id="ss-collapsed-meta"></span><button type="button" class="ss-btn ss-ghost ss-peek" id="ss-peek" aria-expanded="false" aria-controls="ss-sum">${copyHtml("내용 보기")}</button></div>
        <dl class="ss-sum" id="ss-sum">
          <div><dt>${copyHtml("품목")}</dt><dd id="ss-sum-item">—</dd></div>
          <div><dt>${copyHtml("판매가")}</dt><dd class="mono" id="ss-sum-price">—</dd></div>
          <div><dt>${copyHtml("이용료")}</dt><dd id="ss-sum-fee">—</dd></div>
          <div><dt>${copyHtml("받을 금액")}</dt><dd id="ss-sum-get">—</dd></div>
          <div><dt>${copyHtml("산 뒤 다시 받기")}</dt><dd id="ss-sum-days">—</dd></div>
        </dl>
        <div id="ss-ai" hidden>
          <b>${copyHtml("AI로 만든 곡 초안")}</b>
          <details id="ss-lyrics" hidden><summary>${copyHtml("함께 공개할 가사 보기")}</summary><pre translate="no"></pre></details>
          <button type="button" class="ss-btn ss-ghost" id="ss-reject">${copyHtml("곡 초안 버리기")}</button>
        </div>
        <label class="ss-rights"><input type="checkbox" id="ss-rights" /> <span id="ss-rights-text">${copyHtml(KIND_COPY.music.rights)}</span></label>
        <p class="ss-gate-hint" id="ss-gate" hidden></p>
        <button type="button" class="ss-btn ss-stamp-btn" id="ss-go" disabled>${copyHtml("지갑 열고 올리기")}</button>
        <p class="ss-say" id="ss-say" role="status" aria-live="polite"></p>
        <ul class="ss-problems" id="ss-problems"></ul>
        <div class="ss-link" id="ss-link" hidden>
          <code id="ss-link-url" translate="no"></code>
          <button type="button" class="ss-btn ss-ghost" id="ss-link-copy">${copyHtml("링크 복사")}</button>
          <button type="button" class="ss-btn" id="ss-announce-again" hidden>${copyHtml("다시 올리기")}</button>
        </div>
        <div class="ss-after">
          <button type="button" class="ss-btn ss-ghost" id="ss-discard" hidden>${copyHtml("처음부터 다시")}</button>
          <button type="button" class="ss-btn ss-ghost" id="ss-next" hidden>${copyHtml("다음 곡 올리기")}</button>
        </div>
        ${intermediaryFooterHtml({}, "ss-legal", true)}
      </section>
      <section class="ss-delivery" id="ss-delivery" hidden aria-label="${esc(t("파일 보내기"))}">
        <div class="ss-head"><span class="ss-head-title">${copyHtml("파일 보내기")}</span></div>
        <p class="ss-auto-now" id="ss-auto-now" role="status"></p>
        <p class="ss-note" id="ss-auto-note">${copyHtml("이 컴퓨터가 켜져 있고 앱 잠금이 풀려 있을 때만 보내요. 아니면 산 사람이 기다려요.")}</p>
        <button type="button" class="ss-btn" id="ss-auto-open">${copyHtml("파일 보내기 켜기")}</button>
      </section>
      <section class="ss-inbox" id="ss-inbox" aria-label="${esc(t("받은 구매 요청"))}">
        <div class="ss-head"><span class="ss-head-title">${copyHtml("받은 구매 요청")}</span><button type="button" class="ss-btn ss-ghost" id="ss-inbox-refresh">${copyHtml("새로 보기")}</button></div>
        <p class="ss-note">${copyHtml("파일 보내기가 꺼져 있어도 요청은 여기에 쌓여요. 결제를 확인한 뒤 내가 눌러 보내요.")}</p>
        <ul class="ss-inbox-list" id="ss-inbox-list"></ul>
        <details class="ss-hand" id="ss-hand">
          <summary>${copyHtml("요청 글 붙여 넣어 보내기")}</summary>
          <p class="ss-note">${copyHtml("산 사람이 보낸 요청 글을 붙여 넣으면, 결제를 확인한 뒤 파일을 여는 글을 만들어요.")}</p>
          <textarea id="ss-hand-in" rows="3" aria-label="${esc(t("구매 요청 글"))}"></textarea>
          <button type="button" class="ss-btn" id="ss-hand-go">${copyHtml("결제 확인하고 보내기")}</button>
          <p class="ss-say" id="ss-hand-say" role="status"></p>
          <textarea id="ss-hand-out" rows="3" readonly hidden aria-label="${esc(t("산 사람에게 보낼 글"))}"></textarea>
          <button type="button" class="ss-btn ss-ghost ss-copy" id="ss-hand-copy" hidden>${copyHtml("글 복사")}</button>
        </details>
      </section>
    </div>
    <section class="ss-mine" id="ss-mine" hidden aria-label="${esc(t("내가 올린 상품"))}">
      <div class="ss-head"><span class="ss-head-title">${copyHtml("내가 올린 상품")}</span><button type="button" class="ss-btn ss-ghost" id="ss-mine-refresh">${copyHtml("새로 보기")}</button></div>
      <p class="ss-mine-door" id="ss-mine-door" hidden><span>${copyHtml("파일 보내기가 꺼져 있어요")}</span><button type="button" class="ss-btn" id="ss-mine-door-on">${copyHtml("켜기")}</button></p>
      <ul class="ss-mine-list" id="ss-mine-list"></ul>
      <p class="ss-note" id="ss-mine-note">${copyHtml("장터 목록에는 60일 동안 보여요. 그 전에 다시 알리면 이어져요.")}</p>
    </section>
  </div>
`;

export function mountSongSell(host: HTMLElement, deps: SongSellScreenDeps) {
  host.classList.add("ss-page");
  host.innerHTML = MARKUP;
  const $ = <T extends HTMLElement = HTMLElement>(id: string) => host.querySelector<T>(`#${id}`)!;
  const session = songSellSession(deps.ports, { enabled: deps.enabled });
  const reduced = () => deps.reducedMotion?.() ?? (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches);
  /** 지금 고른 종류 · 곡 장르(null = 안 고름). */
  let kind: SellKind = MUSIC_KIND, genre: MusicGenre | null = null;
  /** 공개 그림(첫 장 = 표지) · 파일 안에서 찾은 그림(판매자가 누르기 전에는 쓰지 않는다). */
  type Pic = { bytes: Uint8Array; url: string };
  let pics: Pic[] = [], found: Pic | null = null;
  /** 공개 미리듣기 조각. cut = 실제로 올라갈 소리(시작 지점을 바꾸면 다시 만든다). */
  const hear = { on: true, start: 0, cut: null as PreviewCut | null, url: "", failed: false, gen: 0, timer: 0, audio: null as HTMLAudioElement | null };
  const isSong = () => kind === MUSIC_KIND;
  let song: SongFile | null = null, days = DEFAULT_DAYS, busy = false, done = false, audio: HTMLAudioElement | null = null, url = "", seconds = 0;
  let fee: FeeContext | null = null, feeAt = 0, autoOn: boolean | null = null, landing = false, recheckTimer = 0, rechecks = 0;
  /** 곡을 소리로 읽었나(null = 읽는 중). 1초 이상 재생되는 곡만 도장을 찍을 수 있다(아스트라 P1-5: 0초·깨진 WAV). */
  let audioOk: boolean | null = null;
  /** 이용료 일정과 지금 높이. 높이를 몰랐으면(노드 꺼짐·따라잡는 중) 화면에 다시 오거나 칸을 고칠 때 다시 묻는다(10초에 한 번까지 — 저절로 되풀이하지 않는다). */
  function readFee() {
    // 12-18 키오스크 실측: 노드가 바쁘면 높이 답이 안 와서 「규칙 확인 전」에 멈추고 단추가 잠겼다. 실린 서명 일정은 높이 없이도 확인되므로 먼저 쓴다.
    if (!fee) fee = deps.ports.feeNow?.() ?? null;
    if (fee?.height || Date.now() - feeAt < 10_000) return;
    feeAt = Date.now();
    void deps.ports.fee().then(f => { fee = f; paint(); }).catch(() => undefined);
  }
  /** 올라간 뒤 장터 목록 알림이 어떻게 됐나. null = 아직 안 올림. */
  type Listed = "sending" | "listed" | "no-key" | "failed";
  /** 방금 올린 것과 같은 제목의 옛 글이 장터 목록에 남아 있나 — 같은 것이 둘이면 순위에서 빠진다(규칙은 core product-chart 그대로). */
  let twin = false;
  let listed: Listed | null = null, live: VerifiedProductLock | null = null, listSay = "";

  const say = (text: string, cls = "") => { const e = $("ss-say"); e.textContent = text; e.className = `ss-say ${cls}`; };
  /** 도장을 누른 때의 값(누른 뒤로는 이 값만 쓰고 · 화면 칸도 이 값으로 되돌린다 — 서명한 값 = 보이는 값). */
  let frozen: SongSellInput | null = null;
  let ai: { id: string; lyrics?: Uint8Array } | null = null;
  const fieldsInput = (): SongSellInput => frozen ?? ({ title: $<HTMLInputElement>("ss-title").value, priceText: $<HTMLInputElement>("ss-price").value, downloadDays: days, intro: $<HTMLTextAreaElement>("ss-intro").value, song, aiMade: !!ai, lyrics: ai?.lyrics, rights: $<HTMLInputElement>("ss-rights").checked, kind, genre: isSong() ? genre : null, images: pics.map(p => p.bytes), preview: isSong() && hear.on ? hear.cut : null });
  /** 서명까지 끝났지만 아직 장터 확인 전(다시 누르면 같은 문서를 다시 올린다). */
  const signed = () => !!session.current() && !session.isPublished();
  /** 장터가 이미 받았다(다시 읽기 확인만 남음). */
  const acceptedOnly = () => session.isAccepted();
  /** 도장을 누른 순간부터 · 서명한 뒤 · 끝난 뒤에는 칸을 잠근다(서명한 값 = 보이는 값). */
  const locked = () => busy || done || !!session.current();

  function applyLock() {
    const l = locked();
    for (const id of ["ss-title", "ss-price", "ss-intro"]) $<HTMLInputElement>(id).readOnly = l;
    for (const id of ["ss-rights", "ss-file", "ss-swap", "ss-hear-on", "ss-hear-at", "ss-pic-file", "ss-pic-use", "ss-pic-skip"]) $<HTMLInputElement>(id).disabled = l;
    host.querySelectorAll<HTMLButtonElement>(".ss-chip").forEach(c => { c.disabled = l; });
    // 종류는 도장을 누른 뒤에는 못 바꾼다. 다 올린 뒤(done)에는 고르면 새로 시작한다.
    host.querySelectorAll<HTMLButtonElement>(".ss-kind").forEach(c => { c.disabled = busy || signed(); });
    host.classList.toggle("ss-locked", l);
  }

  function paint() {
    const i = fieldsInput();
    if (frozen) {
      $<HTMLInputElement>("ss-title").value = frozen.title; $<HTMLInputElement>("ss-price").value = frozen.priceText;
      $<HTMLTextAreaElement>("ss-intro").value = frozen.intro ?? ""; $<HTMLInputElement>("ss-rights").checked = frozen.rights;
    }
    paintKind();
    const atoms = priceAtoms(i.priceText);
    const title = i.title.trim();
    $("ss-sum-item").textContent = title ? `${title} (${[t(KIND_COPY[kind].noun), i.genre ? t(MUSIC_GENRE_LABELS[i.genre]) : ""].filter(Boolean).join(" · ")})` : "—";
    $("ss-sum-price").textContent = atoms ? `${atomsText(atoms)} RVN` : "—";
    // 이용료: 확인된 일정 + 지금 높이. 높이를 아직 모르면 문서에 적히는 요율로 — 실린 일정은 시작 뒤 어느 높이에서나 그 값이다(song-sell.test 가 지킨다).
    const st = settlementOf(fee, atoms, kind);
    const feeText = (f: string, get: string) => { $("ss-sum-fee").textContent = f === "0" ? t("0 RVN (적은 금액이라 이용료 없음)") : `${atomsText(f)} RVN (${feeCeilingBps(kind) / 100}%)`; $("ss-sum-get").textContent = `${atomsText(get)} RVN`; };
    if (!atoms) { $("ss-sum-fee").textContent = `${feeCeilingBps(kind) / 100}%`; $("ss-sum-get").textContent = t("가격을 적으면 계산해요"); }
    else if (!feeVerified(fee)) { $("ss-sum-fee").textContent = t("규칙 확인 전"); $("ss-sum-get").textContent = t("이용료 규칙 확인 뒤 정해져요"); }
    else { const x = st.verified ? st : settlementAtBps(atoms, feeCeilingBps(kind)); feeText(x.feeAtoms, x.sellerAtoms); }
    $("ss-sum-days").textContent = dayLabel(days);
    $("ss-collapsed-meta").textContent = [title, atoms ? `${atomsText(atoms)} RVN` : "", dayLabel(days)].filter(Boolean).join(" · ");
    const problems = song ? songProblems(song, true, days, kind) : [];
    if (song && !title) problems.push("제목을 적어 주세요.");
    const pp = song ? priceProblem(i.priceText) : null;
    if (pp) problems.push(pp);
    if (song && isSong() && audioOk === false) problems.push(AUDIO_PROBLEM);
    if (song && isSong() && audioOk === null) problems.push(AUDIO_READING);
    if (song) problems.push(...openProblems(i));
    if (song && isSong() && audioOk && hear.on && previewLength(seconds) && !hear.cut) problems.push(hear.failed ? HEAR_FAILED : HEAR_MAKING);
    const isSigned = signed();
    const isAccepted = acceptedOnly();
    // 12-14 5차(아스트라 P2): 보냈는데 답을 못 받은 판 = 「링크 확인 다시 하기」(다시 누르면 장터부터 본다 — 단추 글·상태 글이 같은 말).
    const isSent = session.isSent();
    const feeOk = feeVerified(fee);
    $("ss-problems").innerHTML = isSigned ? "" : problems.map(p => `<li>${esc(t(p))}</li>`).join("");
    // 권리 확인이 꺼져 있으면 단추는 잠긴다(서명은 불리지 않는다) — 이유는 단추 바로 위에.
    const go = $<HTMLButtonElement>("ss-go");
    go.disabled = !deps.enabled || busy || done || !song || !feeOk || session.isConflict() || (!isSigned && (!i.rights || problems.length > 0));
    go.textContent = isAccepted || isSent ? t("링크 확인 다시 하기") : isSigned ? t("링크 다시 만들기") : t("지갑 열고 올리기");
    // 단추가 왜 잠겼는지 바로 위에: 이용료 규칙 확인 전 → 권리 확인.
    const gate = $("ss-gate");
    const gateText = !deps.enabled || !song || busy || done || isSigned ? "" : !feeOk ? SAY.fee : !i.rights && problems.length === 0 ? "위 칸에 표시하면 올릴 수 있어요" : "";
    gate.textContent = gateText ? t(gateText) : ""; gate.hidden = !gateText;
    // 장터가 받은 판은 버리지 않는다 — 「처음부터 다시」를 보이지 않는다.
    $("ss-ai").hidden = !ai || done;
    $("ss-reject").hidden = locked();
    $("ss-discard").hidden = !(isSigned && !isAccepted && !busy && !done);
    // 「다음 곡 올리기」 자리는 도장 전에 미리 잡아 둔다(보이지만 않게) — 도장 뒤에 아래 카드가 밀리지 않게.
    $("ss-next").hidden = !(done || landing);
    $("ss-next").classList.toggle("ss-invisible", !done || busy);
    // 도장이 내려앉는 동안(landing)은 왼쪽도 「도장 찍는 중」 — 오른쪽 「장터에 올라감」은 완료 뒤에만.
    // 도장 전에는 아무 상태도 붙이지 않는다 — 할 일은 오른쪽 카드 한 곳에만 적는다.
    const pill = $("ss-state-pill"), badge = $("ss-storage-badge");
    pill.textContent = landing ? t("올리는 중") : isAccepted || isSent ? t("링크 확인 중") : isSigned && !done ? t("올리기 전") : "";
    badge.textContent = done || landing ? t("원본 보관 완료") : isAccepted ? t("올라감 · 링크 확인 중") : isSent ? t("보냄 · 답 기다림") : isSigned ? t("서명·보관 끝 · 올리기 전") : "";
    pill.hidden = !pill.textContent; badge.hidden = !badge.textContent;
    badge.classList.toggle("ss-ok", done || landing);
    $("ss-intro-count").textContent = `${[...$<HTMLTextAreaElement>("ss-intro").value].length}/${INTRO_MAX}`;
    paintHear(); paintSeen(i, atoms);
    const priceInput = $<HTMLInputElement>("ss-price");
    priceInput.size = Math.max(2, Math.min(14, priceInput.value.trim().length + 1));
    applyLock(); if (wasLocked !== locked()) { wasLocked = locked(); paintPics(); }
  }
  let wasLocked = false;

  /** 종류에 따라 달라지는 말·칸(노래만: 표지 LP·재생·파형·장르). */
  function paintKind() {
    const c = KIND_COPY[kind], s = isSong();
    host.querySelectorAll<HTMLButtonElement>(".ss-kind").forEach(b => { const me = b.dataset.kind === kind; b.setAttribute("aria-checked", String(me)); b.tabIndex = me ? 0 : -1; });
    host.classList.toggle("ss-is-file", !s);
    setCopyText($("ss-drop-big"), () => t(c.drop)); setCopyText($("ss-drop-formats"), () => t(c.formats));
    $<HTMLInputElement>("ss-file").accept = c.accept;
    $<HTMLInputElement>("ss-title").placeholder = t(c.title); $("ss-title").setAttribute("aria-label", t(c.title));
    setCopyText($("ss-kind-note"), () => t(s ? SONG_NOTE : FILE_NOTE)); setCopyText($("ss-keep"), () => t(c.keep));
    setCopyText($("ss-rights-text"), () => t(c.rights)); setCopyText($("ss-next"), () => t(c.next));
    $("ss-cover").hidden = !s; $("ss-player").hidden = !s; $("ss-doc").hidden = s; $("ss-hear").hidden = !s;
    $<HTMLTextAreaElement>("ss-intro").placeholder = t(c.intro); setCopyText($("ss-pic-note"), () => t(c.shots));
    const picked = frozen ? frozen.genre ?? null : genre;
    $("ss-genres").hidden = !s || (locked() && !picked);
    host.querySelectorAll<HTMLButtonElement>(".ss-genre").forEach(b => b.setAttribute("aria-checked", String(b.dataset.genre === picked)));
  }
  /* ── 미리듣기 조각 ── */
  function dropCut() { clearTimeout(hear.timer); hear.gen++; hear.audio?.pause(); hear.audio = null; if (hear.url) URL.revokeObjectURL(hear.url); hear.url = ""; hear.cut = null; hear.failed = false; }
  function cutSoon(wait: number, ready?: AudioBuffer) {
    dropCut();
    if (!song || !isSong() || !hear.on || !previewLength(seconds)) { paint(); return; }
    const g = hear.gen, bytes = song.bytes, run = async () => {
      try { const c = await cutPreview(ready ?? bytes, hear.start); if (g !== hear.gen) return; hear.cut = c; hear.url = URL.createObjectURL(new Blob([c.bytes.slice().buffer as ArrayBuffer], { type: "audio/wav" })); }
      catch { if (g !== hear.gen) return; hear.failed = true; }
      paint();
    };
    if (ready) return run();
    hear.timer = window.setTimeout(() => void run(), wait); paint();
  }
  function paintHear() {
    const len = previewLength(seconds), usable = !!song && isSong() && audioOk === true;
    $("ss-hear-pick").hidden = !usable || !hear.on || !len;
    $<HTMLInputElement>("ss-hear-on").checked = hear.on;
    const at = $<HTMLInputElement>("ss-hear-at"); at.max = String(previewStartMax(seconds)); at.value = String(hear.start);
    $("ss-hear-range").textContent = `${mmss(hear.start)} ~ ${mmss(hear.start + len)}`; at.setAttribute("aria-valuetext", $("ss-hear-range").textContent!);
    $("ss-hear-note").textContent = usable && !len ? t(HEAR_SHORT) : hear.on ? tf(HEAR_ON, len || PREVIEW_SECONDS) : t(HEAR_OFF);
    const play = $<HTMLButtonElement>("ss-hear-play"), on = !!hear.audio && !hear.audio.paused; play.disabled = !hear.cut; play.textContent = t(on ? "멈추기" : "들어 보기");
    const from = hear.start / (seconds || 1), to = (hear.start + len) / (seconds || 1);
    $("ss-wave").querySelectorAll("i").forEach((b, n) => b.classList.toggle("ss-hearing", usable && hear.on && n / BARS >= from - 0.001 && n / BARS < to));
  }
  $("ss-hear-on").onchange = () => { if (locked()) return; hear.on = $<HTMLInputElement>("ss-hear-on").checked; void cutSoon(0); };
  $("ss-hear-at").oninput = () => { if (locked()) return; hear.start = Number($<HTMLInputElement>("ss-hear-at").value) || 0; void cutSoon(350); };
  $("ss-hear-play").onclick = () => {
    if (!hear.cut) return;
    if (hear.audio && !hear.audio.paused) { hear.audio.pause(); paintHear(); return; }
    stopAudio(); const a = hear.audio = new Audio(hear.url); a.onended = a.onpause = () => paintHear();
    void a.play().then(paintHear, () => say(t("이 컴퓨터에서 이 형식을 재생하지 못했어요."), "ss-bad"));
  };

  /* ── 표지 · 맛보기 그림 ── */
  const pic = (bytes: Uint8Array): Pic => ({ bytes, url: URL.createObjectURL(new Blob([bytes.slice().buffer as ArrayBuffer], { type: "image/jpeg" })) });
  const freePic = (p: Pic | null) => { if (p) URL.revokeObjectURL(p.url); };
  let picGen = 0;
  function dropPics() { picGen++; pics.forEach(freePic); pics = []; freePic(found); found = null; $("ss-pic-say").textContent = ""; $<HTMLInputElement>("ss-pic-file").value = ""; paintPics(); }
  function paintPics() {
    const l = locked(), cover = $<HTMLImageElement>("ss-cover-img"); cover.hidden = !pics.length; if (pics.length) cover.src = pics[0].url; else cover.removeAttribute("src");
    $("ss-pic-found").hidden = !found || l; if (found) $<HTMLImageElement>("ss-pic-found-img").src = found.url;
    $("ss-pic-row").innerHTML = pics.map((p, n) => `<figure class="ss-pic"><img src="${esc(p.url)}" alt="" /><figcaption>${n ? esc(tf("맛보기 {0}", n)) : copyHtml("표지")}</figcaption>${l ? "" : `<button type="button" class="ss-pic-out" data-pic="${n}" aria-label="${esc(tf("{0}번째 그림 빼기", n + 1))}"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg></button>`}</figure>`).join("")
      + (l || pics.length > SHOTS_MAX ? "" : `<button type="button" class="ss-btn ss-ghost ss-pic-add" id="ss-pic-add">${copyHtml(pics.length ? "맛보기 더하기" : "표지 고르기")}</button>`);
    $("ss-pic-row").querySelectorAll<HTMLButtonElement>(".ss-pic-out").forEach(b => { b.onclick = () => { const [x] = pics.splice(Number(b.dataset.pic), 1); freePic(x); paintPics(); paintDoc(); paint(); }; });
    const add = $("ss-pic-row").querySelector<HTMLButtonElement>("#ss-pic-add"); if (add) add.onclick = () => $<HTMLInputElement>("ss-pic-file").click();
  }
  async function addPic(raw: Blob) {
    const g = picGen, sayEl = $("ss-pic-say"); sayEl.textContent = "";
    try { const b = await publicImage(raw); if (g !== picGen || locked() || pics.length > SHOTS_MAX) return; pics.push(pic(b)); }
    catch { if (g === picGen) sayEl.textContent = t(PIC_FAILED); }
    if (g === picGen) { if (pics.length) { freePic(found); found = null; } paintPics(); paintDoc(); paint(); }
  }
  async function suggestCover(f: SongFile) {
    const g = picGen, raw = await coverInside(f.name, f.bytes), b = raw && await publicImage(new Blob([raw.slice().buffer as ArrayBuffer])).catch(() => null);
    if (!b || g !== picGen || pics.length || locked()) return;
    found = pic(b); paintPics();
  }
  $<HTMLInputElement>("ss-pic-file").onchange = e => { const i = e.target as HTMLInputElement, f = i.files?.[0]; if (f) void addPic(f); i.value = ""; };
  $("ss-pic-use").onclick = () => { if (!found || locked()) return; pics.unshift(found); found = null; paintPics(); paintDoc(); paint(); };
  $("ss-pic-skip").onclick = () => { freePic(found); found = null; paintPics(); };

  /* ── 사는 사람이 보는 모습(장터의 「자세히」 와 같은 그림) ── */
  let seenKey = "";
  function paintSeen(i: SongSellInput, atoms: string | null) {
    const box = $("ss-seen"); box.hidden = !song || done || landing;
    if (box.hidden) { if (seenKey) { seenKey = ""; $("ss-seen-body").replaceChildren(); } return; }
    const ext = extName(song!.name), look = { kind, title: i.title.trim() || t(KIND_COPY[kind].title), intro: (i.intro ?? "").trim() || null, priceAtoms: atoms ?? "0", format: ext, sizeBytes: song!.bytes.length, downloadDays: i.downloadDays, genre: i.genre ?? null, seller: "", previewSeconds: i.preview?.seconds ?? null, shots: Math.max(0, pics.length - 1) };
    const key = JSON.stringify([look, pics.map(p => p.url), hear.url]); if (key === seenKey) return; seenKey = key;
    const body = $("ss-seen-body"); body.innerHTML = lookHtml(look, "");
    void fillLook(body, async (what, n) => (what === "image" ? pics[n]?.url ?? null : hear.url || null));
  }

  /** 책·파일 카드: 표지를 골랐으면 표지, 사진 파일이면 그 사진, 아니면 형식 이름이 적힌 종이 한 장. */
  function paintDoc() {
    const box = $("ss-doc");
    if (!song || isSong()) { box.replaceChildren(); return; }
    if (pics.length) { const img = document.createElement("img"); img.src = pics[0].url; img.alt = ""; box.replaceChildren(img); return; }
    if (PICTURE.test(song.mime) && url) { const img = document.createElement("img"); img.src = url; img.alt = ""; img.onerror = () => { box.replaceChildren(sheet()); }; box.replaceChildren(img); }
    else box.replaceChildren(sheet());
  }
  function sheet(): HTMLElement {
    const e = document.createElement("span"); e.className = "ss-sheet"; e.innerHTML = `<i></i><i></i><i></i><b>${esc(extName(song?.name ?? "").toUpperCase())}</b>`;
    return e;
  }
  /** 노래 / 책 / 파일 바꾸기. 이미 고른 파일이 새 종류에도 맞으면 제목·가격·소개와 함께 그대로 들고 간다. 권리 확인은 새로 받는다. */
  async function pickKind(next: SellKind) {
    if (next === kind || busy || signed()) return;
    const was = done ? null : song, keep = { title: $<HTMLInputElement>("ss-title").value, price: $<HTMLInputElement>("ss-price").value, intro: $<HTMLTextAreaElement>("ss-intro").value }, keepDays = days;
    readGen++; refill = null;
    resetDraft(); kind = next; genre = null;
    if (was) {
      const mime = mimeFor(next, was.name);
      if (!songProblems({ ...was, mime }, true, keepDays, next).length) {
        days = keepDays; markDays();
        await takeBytes(was.name, mime, was.bytes);
        $<HTMLInputElement>("ss-title").value = keep.title; $<HTMLTextAreaElement>("ss-intro").value = keep.intro;
      }
      $<HTMLInputElement>("ss-price").value = keep.price;
    }
    paint();
  }

  /* 듣기 · 파형 */
  // 12-14 5차(아스트라 P2): 곡 전체 길이 그대로(이 컴퓨터 안에서만 듣는다 — 30초로 자르지 않는다).
  const duration = () => (seconds > 0 && Number.isFinite(seconds) ? seconds : audio && Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0);
  function paintProgress() {
    const at = audio ? audio.currentTime : 0, frac = duration() > 0 ? Math.max(0, Math.min(1, at / duration())) : 0;
    const lit = Math.round(frac * BARS);
    $("ss-wave").querySelectorAll("i").forEach((b, i) => b.classList.toggle("ss-played", i < lit));
    $("ss-time").textContent = `${mmss(at)} / ${mmss(duration())}`;
    const w = $("ss-wave"); w.setAttribute("aria-valuemax", String(Math.round(duration()))); w.setAttribute("aria-valuenow", String(Math.round(at))); w.setAttribute("aria-valuetext", `${mmss(at)} / ${mmss(duration())}`);
  }
  function stopAudio() { hear.audio?.pause(); audio?.pause(); $("ss-play").innerHTML = PLAY; $("ss-play").setAttribute("aria-pressed", "false"); host.classList.remove("is-playing"); }
  /** 12-14 6차(아스트라 P2): 앞 곡 해독이 늦게 끝나도 새 곡 길이·파형을 덮지 않는다(곡마다 번호). */
  let decodeGen = 0;
  async function waveOf(bytes: Uint8Array) {
    const g = ++decodeGen;
    const mine = () => g === decodeGen && song?.bytes === bytes;
    let raw: number[] = Array.from({ length: BARS }, () => 0);
    let ok = false, full: AudioBuffer | null = null;
    try {
      const Ctx = (globalThis as unknown as { AudioContext?: new () => AudioContext }).AudioContext;
      if (Ctx && bytes.length <= 80 * 1024 * 1024) {
        const ctx = new Ctx();
        try {
          const buf = await ctx.decodeAudioData(bytes.slice().buffer as ArrayBuffer);
          if (!mine()) return;
          seconds = buf.duration; full = buf;
          ok = Number.isFinite(buf.duration) && buf.duration >= 1;
          const ch = buf.getChannelData(0), span = Math.max(1, Math.floor(ch.length / BARS));
          raw = Array.from({ length: BARS }, (_, b) => { let m = 0; for (let k = b * span; k < (b + 1) * span && k < ch.length; k += 8) m = Math.max(m, Math.abs(ch[k])); return m; });
        } finally { void ctx.close?.(); }
      }
    } catch { /* 읽지 못하는 형식은 낮은 막대 */ }
    if (!mine()) return;
    // 가장 큰 봉우리에 맞춰 늘린다(작은 소리도 모양이 보이게).
    const peak = Math.max(...raw);
    const level = (m: number) => (peak > 0 ? 0.16 + 0.84 * (m / peak) : 0.16);
    $("ss-wave").innerHTML = raw.map(m => `<i data-h="${Math.max(1, Math.min(10, Math.round(level(m) * 10)))}"></i>`).join("");
    audioOk = ok; hear.start = previewStartOf(seconds);
    await cutSoon(0, full ?? undefined); full = null;
    paint();
    paintProgress();
  }

  const markDays = () => host.querySelectorAll<HTMLButtonElement>(".ss-chip[data-days]").forEach(c => c.setAttribute("aria-checked", String(Number(c.dataset.days) === days)));
  function resetDraft(keepSay = false) {
    stopAudio(); if (url) URL.revokeObjectURL(url); url = ""; audio = null; seconds = 0;
    $("ss-lyrics").hidden = true; $("ss-lyrics").querySelector("pre")!.textContent = "";
    ai = null; song = null; done = false; landing = false; days = DEFAULT_DAYS; frozen = null; audioOk = null;
    clearTimeout(recheckTimer); rechecks = 0; listed = null; live = null; twin = false; $("ss-link").hidden = true;
    clearHand(); void paintInbox();                          // 앞 곡의 요청·보낸 글을 남기지 않는다
    $("ss-confirm").classList.remove("ss-peeking"); $("ss-peek").setAttribute("aria-expanded", "false"); $("ss-peek").textContent = t("내용 보기");
    session.reset();
    for (const id of ["ss-title", "ss-price", "ss-intro"]) $<HTMLInputElement>(id).value = "";
    $<HTMLInputElement>("ss-rights").checked = false;
    $<HTMLInputElement>("ss-file").value = "";
    markDays();
    $("ss-drop").hidden = false; $("ss-filled").hidden = true; $("ss-file-name").textContent = ""; $("ss-wave").innerHTML = "";
    const confirm = $("ss-confirm"); confirm.classList.remove("ss-collapsed", "ss-stamping");
    const seal = $("ss-head-seal"); seal.innerHTML = SEAL_OUTLINE; seal.classList.remove("ss-sealed");
    $("ss-confirm-title").textContent = t("올리기 전 마지막 확인");
    $("ss-confirm-sub").textContent = t("내 가게 이름으로 올라가요");
    genre = null; hear.on = true; hear.start = 0; dropCut(); dropPics(); paintDoc();
    $("ss-delivery").hidden = true;
    host.classList.remove("ss-done");
    if (!keepSay) say("");
    paint();
  }

  /** 곡 하나를 카드에 올린다. 다른 곡으로 바꾸면 제목·소개·권리 확인은 새로(앞 곡의 확인을 물려받지 않는다). */
  type SongPreset = { id: string; lyrics?: Uint8Array; cover: Uint8Array; prefill: ReturnType<typeof songPrefill> };
  async function takeBytes(name: string, mime: string, bytes: Uint8Array, preset?: SongPreset) {
    if (busy) return;
    if (signed()) { say(t(KIND_COPY[kind].stamped), "ss-bad"); return; }
    const next: SongFile = { name, mime, bytes };
    const bad = songProblems(next, true, days, kind);
    if (bad.length) { say(t(bad[0]), "ss-bad"); return; }     // 맞지 않는 파일이면 앞의 파일을 그대로 둔다
    if (done) resetDraft();                                   // 올린 뒤 새 곡을 놓으면 = 다음 곡
    stopAudio(); if (url) URL.revokeObjectURL(url);
    ai = preset ? { id: preset.id, lyrics: preset.lyrics } : null;
    song = next; session.reset(); seconds = 0; frozen = null; audioOk = null; dropCut(); dropPics();
    clearHand(); void paintInbox();
    audio = null; url = isSong() || PICTURE.test(next.mime) ? URL.createObjectURL(new Blob([bytes.slice().buffer as ArrayBuffer], { type: next.mime })) : "";
    if (isSong()) {
      audio = new Audio(url);
      audio.ontimeupdate = () => { if (audio) paintProgress(); };
      audio.onended = () => { stopAudio(); paintProgress(); };
    } else decodeGen++;                                       // 앞 곡 해독이 늦게 끝나도 파일 카드를 건드리지 않는다
    paintDoc();
    $("ss-drop").hidden = true; $("ss-filled").hidden = false;
    $("ss-file-name").textContent = isSong() ? name : `${name} · ${sizeText(bytes.length)}`;
    $<HTMLInputElement>("ss-title").value = name.replace(/\.[^.]+$/, "").replace(/[_]+/g, " ").slice(0, TITLE_MAX);
    $<HTMLTextAreaElement>("ss-intro").value = "";
    $<HTMLInputElement>("ss-rights").checked = false;
    if (refill) { $<HTMLInputElement>("ss-title").value = refill.title; $<HTMLInputElement>("ss-price").value = refill.price; $<HTMLTextAreaElement>("ss-intro").value = refill.intro; refill = null; }
    if (preset) {
      const { cover, prefill, lyrics } = preset;
      pics.push(pic(cover));
      $<HTMLInputElement>("ss-title").value = prefill.title;
      $<HTMLInputElement>("ss-price").value = prefill.priceText;
      $<HTMLTextAreaElement>("ss-intro").value = prefill.intro;
      $<HTMLInputElement>("ss-rights").checked = prefill.rights;
      $("ss-lyrics").hidden = !lyrics;
      $<HTMLDetailsElement>("ss-lyrics").open = true;       // 가사도 공개된다 — 사람이 보고 올리게 펼쳐 둔다
      $("ss-lyrics").querySelector("pre")!.textContent = lyrics ? new TextDecoder().decode(lyrics) : "";
      paintPics();
    }
    say("");
    readFee(); paint();
    if (!preset) void suggestCover(next);
    if (isSong()) await waveOf(bytes);
  }
  /** 12-14 7차(아스트라 P2): 파일 읽기 번호 — 앞 파일 읽기가 늦게 끝나도 나중에 고른 곡을 바꾸지 않는다. */
  let readGen = 0;
  /** 다시 올리기로 들어왔을 때 파일을 놓으면 채울 값(한 번만 쓴다). */
  let refill: { title: string; price: string; intro: string } | null = null;
  async function reviewSong(id: string) {
    if (busy || signed()) throw new Error("busy");
    const gen = ++readGen;
    const files = await deps.invoke<Record<string, string>>("mcp_song_review", { id, begin: false });
    const prefill = songPrefill(base64Decode(files["rv-draft.json"]));
    const bytes = base64Decode(files["song.mp3"]);
    const lyrics = files["lyrics.lrc"] ? base64Decode(files["lyrics.lrc"]) : undefined;
    const png = files["cover.png"];
    const cover = await publicImage(new Blob([base64Decode(png || files["cover.jpg"]).slice().buffer], { type: png ? "image/png" : "image/jpeg" }));
    if (gen !== readGen || busy || signed()) throw new Error("busy");
    resetDraft();
    kind = MUSIC_KIND;
    refill = null;
    await takeBytes("song.mp3", "audio/mpeg", bytes, { id, lyrics, cover, prefill });
  }
  $("ss-reject").onclick = async () => {
    if (!ai || locked()) return;
    busy = true; paint();
    try { await deps.invoke("arcade_mcp_reject", { id: ai.id }); resetDraft(); }
    catch { say(t("곡 초안을 확인할 수 없어요. 다시 열어 주세요."), "ss-bad"); }
    finally { busy = false; paint(); }
  };
  async function takeFile(f: File) {
    const g = ++readGen;
    // 큰 파일은 읽기 전에 거른다(책·파일 80MB — 메모리에 올리지 않는다). 나머지 규칙은 core 가 바이트를 보고 정한다.
    if (!isSong() && f.size > FILE_PRODUCT_MAX_BYTES) { say(t("파일은 80MB 까지 올릴 수 있어요."), "ss-bad"); return; }
    const bytes = new Uint8Array(await f.arrayBuffer());
    if (g !== readGen) return;
    await takeBytes(f.name, mimeFor(kind, f.name, f.type), bytes);
  }
  /** 데스크탑 창에 놓은 파일(Tauri 는 경로만 준다) — 러스트가 「방금 놓은 것」만 읽는다(creator_dropped_read). */
  async function dropPaths(paths: string[]) {
    const p = paths.find(x => takesPath(kind, x));
    if (!p) { say(t(KIND_COPY[kind].wrong), "ss-bad"); return; }
    if (busy) return;
    const g = ++readGen;
    try {
      const r = await deps.invoke<{ data?: string }>("creator_dropped_read", { root: p, rel: "" });
      if (g !== readGen) return;
      const name = p.split(/[\\/]/).pop() || "file";
      await takeBytes(name, mimeFor(kind, name), base64Decode(String(r?.data ?? "")));
    } catch (e) { say(String((e as Error)?.message ?? e).slice(0, 200) || t("파일을 읽지 못했어요."), "ss-bad"); }
  }

  /* 놓기 · 고르기 */
  $<HTMLInputElement>("ss-file").onchange = e => { const f = (e.target as HTMLInputElement).files?.[0]; if (f) void takeFile(f); };
  host.addEventListener("dragover", e => { e.preventDefault(); host.classList.add("ss-dragging"); });
  host.addEventListener("dragleave", () => host.classList.remove("ss-dragging"));
  host.addEventListener("drop", e => { e.preventDefault(); host.classList.remove("ss-dragging"); const f = e.dataTransfer?.files?.[0]; if (f) void takeFile(f); });
  $("ss-swap").onclick = () => { if (locked()) return; $<HTMLInputElement>("ss-file").value = ""; $<HTMLInputElement>("ss-file").click(); };
  $("ss-play").onclick = () => {
    if (!audio) return;
    if (audio.paused) {
      void audio.play().then(() => { $("ss-play").innerHTML = PAUSE; $("ss-play").setAttribute("aria-pressed", "true"); host.classList.toggle("is-playing", !reduced()); })
        .catch(() => say(t("이 컴퓨터에서 이 형식을 재생하지 못했어요."), "ss-bad"));
    } else stopAudio();
  };
  $("ss-wave").addEventListener("click", e => {
    if (!audio) return;
    const r = $("ss-wave").getBoundingClientRect();
    if (!r.width) return;
    audio.currentTime = Math.max(0, Math.min(0.999, (e.clientX - r.left) / r.width)) * duration();
    paintProgress();
  });
  /* 12-14 4차(네온 P3): 키보드로도 재생 위치를 옮긴다(← → 5초 · Home/End). */
  $("ss-wave").addEventListener("keydown", e => {
    if (!audio) return;
    const step = e.key === "ArrowRight" || e.key === "ArrowUp" ? 5 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -5 : 0;
    if (!step && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    const to = e.key === "Home" ? 0 : e.key === "End" ? duration() * 0.999 : audio.currentTime + step;
    audio.currentTime = Math.max(0, Math.min(duration() * 0.999, to));
    paintProgress();
  });
  for (const chip of host.querySelectorAll<HTMLButtonElement>(".ss-chip[data-days]")) chip.onclick = () => {
    if (locked()) return;
    days = Number(chip.dataset.days) || DEFAULT_DAYS;
    markDays(); paint();
  };
  // 장르는 안 골라도 된다 — 고른 칩을 다시 누르면 풀린다.
  for (const chip of host.querySelectorAll<HTMLButtonElement>(".ss-genre")) chip.onclick = () => {
    if (locked()) return;
    const g = chip.dataset.genre as MusicGenre;
    genre = genre === g ? null : g; paint();
  };
  const kindTabs = [...host.querySelectorAll<HTMLButtonElement>(".ss-kind")];
  for (const tab of kindTabs) {
    tab.onclick = () => { void pickKind(tab.dataset.kind as SellKind); };
    tab.onkeydown = e => {
      const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
      if (!step) return;
      e.preventDefault();
      const to = kindTabs[(kindTabs.indexOf(tab) + step + kindTabs.length) % kindTabs.length];
      if (!to.disabled) { void pickKind(to.dataset.kind as SellKind); to.focus(); }
    };
  }
  $("ss-price").addEventListener("input", readFee);
  for (const id of ["ss-title", "ss-price", "ss-intro", "ss-rights"]) $(id).addEventListener("input", paint), $(id).addEventListener("change", paint);

  /* 도장 — 마지막 자리 먼저, 그 위에서 내려앉는다 */
  function stampMotion(): Promise<void> {
    const confirm = $("ss-confirm");
    if (reduced()) return Promise.resolve();
    // 12-14 4차(아스트라 P2): 착지 자리 = 카드 오른쪽 빈 곳 — 「도장 찍는 중 · 내 서명을 찍고 있어요」 글 위에 내려앉지 않는다.
    // 좁은 창에서는 빈 곳에 맞게 도장을 조금 줄인다(0.6배까지). 마지막에 제목 옆 인장으로 줄어드는 크기는 그대로.
    const box = confirm.getBoundingClientRect();
    let textRight = 0;
    for (const id of ["ss-confirm-title", "ss-confirm-sub"]) {
      const r = document.createRange(); r.selectNodeContents($(id));
      const b = r.getBoundingClientRect(); if (b.width) textRight = Math.max(textRight, b.right - box.left);
    }
    const R = 69, k = Math.max(0.6, Math.min(1, (confirm.clientWidth - textRight - 20) / (2 * R)));
    const cx = Math.max(textRight + R * k + 8, Math.round(confirm.clientWidth - R * k - 12));
    confirm.style.setProperty("--ss-land-x", `${Math.round(cx - 37)}px`);
    confirm.style.setProperty("--ss-wax-k", k.toFixed(3));
    confirm.classList.remove("ss-stamping"); void confirm.offsetWidth; confirm.classList.add("ss-stamping");
    // 도장이 내려앉은 때 = 도장 움직임이 끝난 때(약 900ms). 움직임 이벤트가 오지 않는 환경을 위해 3초 안전 타이머.
    return new Promise(r => {
      const wax = host.querySelector(".ss-wax");
      let over = false;
      const end = () => { if (over) return; over = true; wax?.removeEventListener("animationend", onEnd); confirm.classList.remove("ss-stamping"); r(); };
      const onEnd = (e: Event) => { if ((e as AnimationEvent).animationName === "ss-drop") end(); };
      wax?.addEventListener("animationend", onEnd);
      setTimeout(end, 3000);
    });
  }
  /** 1) 마지막 모습: 확인 카드를 접고(인장 자리 그대로) · 아래에 보내는 방식 카드 · 제목 옆 인장(흐리게 → 도장 끝에 또렷이). */
  function placeFinal() {
    landing = true;
    $("ss-confirm").classList.add("ss-collapsed");
    $("ss-confirm-title").textContent = t("올리는 중");
    $("ss-confirm-sub").textContent = t("내 가게 이름으로 올리고 있어요");
    const seal = $("ss-head-seal"); seal.innerHTML = sealSvg("ss-brass-head"); seal.classList.add("ss-sealed");
    $("ss-delivery").hidden = false;
    void paintAuto();
  }
  /** 3) 도장이 내려앉은 뒤에만: 완료 문구. 장터 목록에 올랐는지는 알림 글의 실제 답으로만 적는다. */
  function confirmDone() {
    done = true; landing = false;
    host.classList.add("ss-done");
    $("ss-confirm-title").textContent = t("올렸어요");
    say("");
    paintListed();
    void paintInbox(); void paintMine();
  }
  const LISTED_SAY: Record<Listed, string> = {
    sending: "링크는 만들었어요. 장터 목록에 올리는 중이에요.", listed: "장터 목록에 올렸어요",
    "no-key": "링크는 만들었어요. 이야기 이름이 아직 없어서 장터 목록에는 올리지 않았어요.", failed: "링크는 만들었어요. 장터 목록에는 아직 못 올렸어요",
  };
  function paintListed() {
    if (!live) return;
    // 링크 줄은 도장이 내려앉기 전에 자리를 잡는다(완료 순간 아래 카드가 밀리지 않게). 상태 글은 완료 뒤에만.
    $("ss-link").hidden = false; $("ss-link-url").textContent = productShareUrl(live.productId);
    if (!done) return;
    const now = listed ?? "failed";
    $("ss-confirm-sub").textContent = t(LISTED_SAY[now]);
    if (twin) say(t("같은 이름의 옛 글이 장터에 있어요. 옛 글을 내려야 순위에 들어가요."), "ss-working");
    const again = $<HTMLButtonElement>("ss-announce-again"); again.hidden = now === "listed" || now === "sending"; again.disabled = false;
    if (listSay && now === "failed") say(t(listSay), "ss-bad");
  }
  const ANNOUNCE_SAY: Record<AnnounceError["code"], string> = {
    "no-key": "이야기 이름이 아직 없어요. 「이야기」를 한 번 열어 이름을 만든 뒤 다시 눌러 주세요.", relay: "글을 받아 준 곳이 없었어요. 인터넷을 확인하고 다시 눌러 주세요.",
    sign: "서명하지 않아서 장터 목록은 그대로예요.", shape: "장터 목록을 바꾸지 못했어요. 다시 눌러 주세요.",
  };
  const codeOf = (e: unknown): AnnounceError["code"] => (e instanceof AnnounceError ? e.code : "shape");
  /** 링크가 확인된 상품만 장터 목록에 알린다. */
  async function announceLive(p: VerifiedProductLock) {
    live = p; listed = "sending"; listSay = ""; paintListed();
    let now: Listed;
    try { if (!deps.ports.announce) throw new AnnounceError("shape"); await deps.ports.announce.put(p, "active"); now = "listed"; forgetShelf(); }
    catch (e) { const c = codeOf(e); now = c === "no-key" ? "no-key" : "failed"; listSay = ANNOUNCE_SAY[c]; }
    if (live !== p) return;                                  // 그사이 다음 상품으로 넘어갔다
    listed = now; if (now === "listed") say(""); paintListed(); if (done) void paintMine();
  }
  $("ss-announce-again").onclick = () => { const p = live; if (!p || listed === "sending") return; say(""); if (listed === "no-key") listSay = ANNOUNCE_SAY["no-key"]; void announceLive(p).then(() => { if (listed === "no-key") say(t(ANNOUNCE_SAY["no-key"]), "ss-bad"); }); };
  $("ss-link-copy").onclick = () => { void copyText($("ss-link-url").textContent ?? "", $<HTMLButtonElement>("ss-link-copy"), "링크 복사"); };
  /**
   * 파일 보내기가 꺼진 채 처음 올릴 때 **한 번만** 묻는다(기본 선택 = 저절로 보내기). 켜는 것은 사람이 「계속」을 누른 뒤에만.
   * 「내가 보고 보내기」는 산 사람이 기다린다는 것을 확인해야 넘어간다. 이미 켜져 있거나 · 물은 적이 있거나 · 상태를 못 읽으면 묻지 않는다.
   */
  async function askSend(): Promise<boolean> {
    let on: boolean | null; try { on = !!(await deps.invoke<{ on?: boolean }>("auto_deliver_state"))?.on; } catch { on = null; }
    let asked = false; try { asked = localStorage.getItem(ASKED_SEND) === "1"; } catch { /* 저장 자리 없음 = 묻는다 */ }
    if (on !== false || asked) return true;
    return new Promise(answer => {
      let ok = false;
      const d = openConfirm({ title: t("팔리면 파일을 어떻게 보낼까요?"), back: $("ss-go"), onClose: () => answer(ok) });
      const choice = (v: string, label: string, why: string, on = false) => `<label class="cd-check ss-send"><input type="radio" name="ss-send" value="${v}"${on ? " checked" : ""} /> <span><b>${copyHtml(label)}</b><br />${copyHtml(why)}</span></label>`;
      d.box.innerHTML = `<h3>${copyHtml("팔리면 파일을 어떻게 보낼까요?")}</h3>` + choice("auto", "저절로 보내기", "결제가 확인되면 이 컴퓨터가 바로 보내요. 컴퓨터가 켜져 있을 때만 보내요.", true) + choice("hand", "내가 보고 보내기", "받은 구매 요청을 내가 하나씩 눌러 보내요.") +
        `<label class="cd-check" data-hand hidden><input type="checkbox" /> <span>${copyHtml("팔리면 내가 눌러야 산 사람이 받아요")}</span></label><p>${copyHtml("이 컴퓨터에서 파는 모든 상품에 같아요. 나중에 「보내기 설정」에서 바꿀 수 있어요.")}</p>` +
        `<div class="cd-acts"><button type="button" class="cd-go">${copyHtml("계속 올리기")}</button><button type="button" class="ghost">${copyHtml("그만두기")}</button></div><p role="status"></p>`;
      const go = d.box.querySelector<HTMLButtonElement>(".cd-go")!, no = d.box.querySelector<HTMLButtonElement>(".ghost")!, hand = d.box.querySelector<HTMLElement>("[data-hand]")!, sure = hand.querySelector("input")!, line = d.box.querySelector<HTMLElement>("[role=status]")!;
      const auto = () => d.box.querySelector<HTMLInputElement>("input[value=auto]")!.checked;
      const sync = () => { hand.hidden = auto(); go.disabled = !auto() && !sure.checked; };
      d.box.querySelectorAll("input").forEach(i => { i.onchange = sync; });
      no.onclick = () => d.close(); go.focus({ preventScroll: true });
      go.onclick = async () => {
        if (auto()) {
          go.disabled = no.disabled = true; d.busy(true);
          const now = await deps.invoke<boolean>("auto_deliver_set", { on: true }).catch(() => false);
          d.busy(false); no.disabled = false; sync();
          if (!now) { line.className = "cd-bad"; line.textContent = t("켜지 못했어요. 다시 눌러 주세요."); return; }
        }
        try { localStorage.setItem(ASKED_SEND, "1"); } catch { /* 다음에 다시 묻는다 */ }
        ok = true; d.close();
      };
    });
  }
  async function goPress() {
    if (busy || done) return;
    clearTimeout(recheckTimer);
    const again = signed(), recheck = acceptedOnly();
    const input = fieldsInput();
    if (!again && !input.rights) { paint(); return; }       // 권리 확인 없이는 아무것도 부르지 않는다
    const draftId = ai?.id;
    let claimed = !!draftId && again;                        // 서명한 뒤 다시 올리기 — 이미 맡은 초안이라 다시 검사하지 않는다(초안이 지워졌어도 서명한 문서는 올릴 수 있게)
    const report = (status: "done" | "failed") => deps.invoke("arcade_phone_report",
      { id: draftId, status, step: status, message: "", result: null }).catch(() => {});
    frozen = input;
    busy = true; paint();                                    // ← 이 순간부터 칸이 잠긴다
    say(recheck || session.isSent() ? t("링크를 확인하는 중") : again ? t("같은 문서를 다시 올리는 중") : t("올리는 중"), "ss-working");
    try {
      if (!again && !(await askSend())) { say(t("그만뒀어요. 아무것도 올라가지 않았어요."), "ss-bad"); return; }
      if (!again && !(await deps.ensureUnlocked(t(KIND_COPY[kind].unlock)))) { say(t("그만뒀어요. 아무것도 올라가지 않았어요."), "ss-bad"); return; }
      if (draftId && !again) {
        try { await deps.invoke("mcp_song_review", { id: draftId, begin: true }); claimed = true; }
        catch { say(t("곡 초안을 확인할 수 없어요. 다시 열어 주세요."), "ss-bad"); return; }
      }
      const posted = await session.post(input);
      if (claimed) { await report("done"); claimed = false; }
      // 여기까지 왔으면 링크(/r/<상품 ID>)가 열리는 것을 확인한 뒤다 — 이제 장터 목록에 알린다(도장 움직임과 나란히).
      void announceLive(posted.verified);
      placeFinal();
      paint();
      const landed = stampMotion();
      await landed;
      confirmDone();
    } catch (e) {
      if (claimed && e instanceof SongSellError && e.accepted) await report("done");
      else if (claimed && !signed()) await report("failed"); // 서명한 뒤 실패는 「올리는 중」 그대로 — 같은 문서를 다시 올린다
      // 장터가 이미 받았다(200 ok) — 「안 올라갔어요」라고 쓰지 않는다. 잠시 뒤 스스로 다시 확인한다.
      if (e instanceof SongSellError && e.accepted) {
        say(t(SAY.accepted), "ss-working");
        if (rechecks < 6) { rechecks++; recheckTimer = window.setTimeout(() => { if (acceptedOnly() && !busy) void goPress(); }, 20_000); }
        return;
      }
      const msg = e instanceof SongSellError ? e.message : (e as Error)?.message === "unlock-failed" ? "지갑을 열지 못했어요. 아무것도 올라가지 않았어요. 다시 눌러 주세요." : /잠겨/.test(String((e as Error)?.message ?? e)) ? "앱 잠금을 풀고 다시 눌러 주세요." : "올리지 못했어요. 다시 눌러 주세요.";
      // 서명·보관·등록이 이미 끝났으면 그렇다고 적는다(「도장 전」이 아니다). 다시 누르면 같은 문서를 다시 올린다.
      if (e instanceof SongSellError && e.sent) say(t(msg), "ss-working");   // 보냈는데 답이 없다 — 「안 올라갔어요」라고 단정하지 않는다
      else if (signed()) say(`${t("서명과 보관은 끝났어요. 아직 올라가지는 않았어요.")} ${t(msg)}`, "ss-bad");
      else say(t(msg), "ss-bad");
    } finally {
      busy = false;
      if (!session.current()) frozen = null;                // 서명 전에 멈췄으면 다시 고칠 수 있다
      paint();
    }
  }
  $("ss-go").onclick = () => { void goPress(); };
  $("ss-discard").onclick = async () => {
    if (busy || !signed()) return;
    busy = true; paint(); say(t("이미 올라갔는지 확인하는 중"), "ss-working");
    let r: DiscardResult = "unknown";
    try { r = await session.discard(); } catch { r = "unknown"; }
    busy = false;
    if (r === "conflict") { say(t(SAY.conflict), "ss-bad"); paint(); return; }
    if (r === "recent") { say(t("방금 보낸 것이라 몇 분 동안은 지우지 않아요. 「링크 확인 다시 하기」를 먼저 눌러 주세요."), "ss-working"); paint(); return; }
    if (ai && r !== "unknown") void deps.invoke("arcade_phone_report", { id: ai.id, status: r === "published" ? "done" : "failed", step: "", message: "", result: null }).catch(() => {});
    if (r === "removed") { resetDraft(true); say(t("올리지 않은 문서를 이 컴퓨터 목록에서 뺐어요. 처음부터 다시 할 수 있어요.")); }
    else if (r === "published") { say(t(KIND_COPY[kind].taken), "ss-working"); paint(); }
    else { say(t("이미 올라갔는지 확인하지 못해서 그대로 두었어요. 인터넷을 확인하고 다시 눌러 주세요."), "ss-bad"); paint(); }
  };
  $("ss-next").onclick = () => { if (!busy) resetDraft(); };

  /* 팔리면 어떻게 보낼까요 — 지금 상태(auto_deliver_state.on)를 한 줄로만 보인다. 여기서는 켜거나 끄지 않는다(바꾸는 곳은 「자고 있어도 팔기」 칸 · 처음 올릴 때 한 번 묻는 창 askSend). */
  async function paintAuto() {
    try { autoOn = !!(await deps.invoke<{ on?: boolean }>("auto_deliver_state"))?.on; } catch { autoOn = null; }
    $("ss-auto-now").textContent = autoOn === null ? t("파일 보내기가 켜져 있는지 읽지 못했어요.") : autoOn ? t("파일 보내기가 켜져 있어요. 결제가 확인되면 이 컴퓨터가 바로 보내요.") : t("파일 보내기가 꺼져 있어요. 팔리면 내가 눌러야 산 사람이 받아요.");
    $("ss-delivery").classList.toggle("ss-off", autoOn === false);
    const b = $("ss-auto-open"); b.textContent = autoOn ? t("보내기 설정") : t("파일 보내기 켜기"); b.classList.toggle("ss-ghost", autoOn === true);
  }
  $("ss-auto-open").onclick = () => deps.openAutoSetting();

  /* 받은 구매 요청 — 자동 보내기가 꺼져 있어도 늘 보인다(Rust 받기 문은 이 컴퓨터에서 올린 곡이 있으면 열려 있다).
   * 보내기는 자동 엔진과 같은 대기열·장부·자물쇠(manualDeliverQueue · withDeskQueue) — 열쇠 글은 주문에 한 번만, 판매자 문이 산 사람에게 준다.
   * 글은 요청(주문)마다 그 줄 안에만 보인다 — 다른 곡·다른 주문으로 넘어가면 남지 않는다. */
  type DeskState = { on?: boolean; queue?: string | null; products?: DeskProduct[]; inbox?: Array<{ id: string; text: string; at: number }> };
  type Sent = { sayEl: HTMLElement; outEl: HTMLTextAreaElement; goEl: HTMLButtonElement | null; copyEl: HTMLButtonElement | null; stateEl?: HTMLElement | null };
  /* 12-14 4차(아스트라 P1): 늦게 온 답이 다른 곡·다른 줄에 글을 다시 띄우지 않게 — 그릴 때마다 번호를 올리고, 답이 올 때 번호가 같을 때만 그린다. */
  let inboxGen = 0, handGen = 0;
  /** 이 화면에서 보낸 줄(주문 키 → 보낼 글) — 엔진 변화로 목록을 다시 그려도 「보냄 완료」·글·복사가 남는다. 다른 곡으로 가면 비운다. */
  const sentRows = new Map<string, string>();
  const rowKey = (r: { asset: string; txid: string; lockPub: string }) => `${r.asset}|${r.txid}|${r.lockPub}`;
  function clearHand() {
    handGen++;
    sentRows.clear();
    $<HTMLTextAreaElement>("ss-hand-in").value = ""; const out = $<HTMLTextAreaElement>("ss-hand-out"); out.value = ""; out.hidden = true;
    $("ss-hand-say").textContent = ""; $("ss-hand-say").className = "ss-say"; $("ss-hand-copy").hidden = true;
    const go = $<HTMLButtonElement>("ss-hand-go"); go.disabled = false; go.textContent = t("결제 확인하고 보내기");
    ($("ss-hand") as HTMLDetailsElement).open = false;
  }
  $("ss-hand-in").addEventListener("input", () => {
    handGen++;
    const out = $<HTMLTextAreaElement>("ss-hand-out"); out.value = ""; out.hidden = true; $("ss-hand-say").textContent = ""; $("ss-hand-say").className = "ss-say"; $("ss-hand-copy").hidden = true;
    const go = $<HTMLButtonElement>("ss-hand-go"); go.disabled = false; go.textContent = t("결제 확인하고 보내기");
  });
  /** 한 요청을 보낸다. 대기열에 먼저 적고(장부·열쇠 글) 나서야 글을 보여 준다. alive() 가 거짓이면(다른 곡·다시 그림) 결과를 그리지 않는다. */
  async function sendRequest(text: string, ui: Sent, inboxId: string | null, alive: () => boolean) {
    const { sayEl, outEl, goEl, copyEl, stateEl } = ui;
    const show = (msg: string, ok = false) => { if (!alive()) return false; sayEl.textContent = msg; sayEl.className = ok ? "ss-say ss-ok" : "ss-say"; return true; };
    outEl.hidden = true; outEl.value = ""; if (copyEl) copyEl.hidden = true;
    const req = decodeProductLockRequest(text.trim());
    if (!req) { show(t("구매 요청 글이 아니에요. 받은 글 전체를 붙여 넣어 주세요.")); return; }
    show(t("결제를 확인하는 중"));
    if (goEl) goEl.disabled = true;
    let done = false;
    try {
      await withDeskQueue(async () => {
        const st = await deps.invoke<DeskState>("auto_deliver_state");
        const product = orderProduct(st?.products, readDeskProducts(st?.products ?? []))(text.trim());   // 산 때의 판으로
        if (!product) { show(t("이 컴퓨터에서 올린 상품의 요청이 아니에요.")); return; }
        const kr = await deps.invoke<{ hex?: string | null }>("lock_secret_get", { name: productKeyName(req.productId) });
        if (!kr?.hex) { show(t("이 상품의 잠금 정보가 이 컴퓨터에 없어요.")); return; }
        const key = Uint8Array.from(kr.hex.match(/../g) ?? [], h => parseInt(h, 16));
        let tx: LockTx | null;
        try { tx = await invokeTxInfo(deps.invoke)(req.request.txid); }
        catch { key.fill(0); show(t("노드에서 결제를 확인하지 못했어요. 노드가 켜져 있는지 보고 잠시 뒤 다시 눌러 주세요.")); return; }
        let r: ReturnType<typeof manualDeliverQueue>;
        try { r = manualDeliverQueue({ queue: readAutoQueue(st?.queue ?? null), requestText: text, product, key, tx, nowMs: deps.now?.() ?? Date.now() }); }
        finally { key.fill(0); }
        if (!r.id) { show(t("기다리는 요청이 너무 많아요. 잠시 뒤 다시 눌러 주세요.")); return; }
        await deps.invoke("auto_deliver_store", { queue: JSON.stringify(r.queue) });   // 장부·열쇠 글을 먼저 적는다(화면이 바뀌었어도 적는 것은 맞다)
        if (r.grant) {
          if (inboxId) await deps.invoke("auto_deliver_inbox_drop", { ids: [inboxId] }).catch(() => undefined);
          if (!show(t("보냈어요. 산 사람 화면에서 바로 받아요. 직접 전하려면 아래 글을 보내 주세요."), true)) return;
          outEl.value = r.grant; outEl.hidden = false; done = true;
          if (goEl) goEl.textContent = t("보냄 완료");
          // 12-14 6차(네온 P2): 보냈다 = 결제가 확인됐다 — 줄 상태도 같은 말로.
          if (stateEl) { stateEl.textContent = t("결제 확인됨"); stateEl.classList.add("ss-ok"); sentRows.set(rowKey(req.request), r.grant); }
          if (goEl) goEl.classList.add("ss-done");
          if (copyEl) copyEl.hidden = false;
        } else show(r.wait ? t("아직 결제가 확인되지 않았어요. 조금 뒤 다시 눌러 주세요.") : t("이 결제로는 보낼 수 없어요. 결제 금액과 이용료를 확인해 주세요."));
      });
    } catch { show(t("확인하지 못했어요. 다시 눌러 주세요.")); }
    if (goEl && !done && alive()) goEl.disabled = false;
  }
  /** 「글 복사」 — 산 사람에게 직접 전할 때. 복사되면 버튼 글로만 알린다. */
  const copyOut = (outEl: HTMLTextAreaElement, btn: HTMLButtonElement) => copyText(outEl.value, btn, "글 복사", outEl);
  async function copyText(text: string, btn: HTMLButtonElement, label: string, outEl?: HTMLTextAreaElement) {
    let ok = false;
    try { await (deps.clipboard ?? ((s: string) => navigator.clipboard.writeText(s)))(text); ok = true; }
    catch { try { outEl?.select(); ok = !!outEl && document.execCommand("copy"); } catch { ok = false; } }
    btn.textContent = ok ? t("복사했어요") : t("복사하지 못했어요");
    window.setTimeout(() => { if (btn.isConnected) btn.textContent = t(label); }, 1800);
  }
  $("ss-hand-go").onclick = () => {
    const g = ++handGen, text = $<HTMLTextAreaElement>("ss-hand-in").value;
    void sendRequest(text, { sayEl: $("ss-hand-say"), outEl: $<HTMLTextAreaElement>("ss-hand-out"), goEl: $<HTMLButtonElement>("ss-hand-go"), copyEl: $<HTMLButtonElement>("ss-hand-copy") }, null, () => g === handGen);
  };
  $("ss-hand-copy").onclick = () => { void copyOut($<HTMLTextAreaElement>("ss-hand-out"), $<HTMLButtonElement>("ss-hand-copy")); };
  /** 받은 구매 요청 = 대기열(자동 보내기와 같은 한 곳)의 기다리는 주문 + 아직 대기열로 옮겨지지 않은 받은 함 글. 자동 켜짐·꺼짐과 상관없다. */
  type Row = { text: string; inboxId: string | null; code: string; d: NonNullable<ReturnType<typeof decodeProductLockRequest>> };
  // 12-14 5차(페이블 P1-c): 줄마다 결제 상태 — 판매 창구가 열쇠 없이 본 결과(paid · confirmations) · 그 밖은 「결제 확인 전」.
  const rowState = (code: string) => code === "paid" ? t("결제 확인됨") : code === "confirmations" ? t("결제 확인 중") : t("결제 확인 전");
  async function paintInbox() {
    const g = ++inboxGen;
    const list = $("ss-inbox-list");
    let st: DeskState;
    try { st = await deps.invoke<DeskState>("auto_deliver_state"); }
    catch { if (g === inboxGen) list.innerHTML = `<li class="ss-inbox-empty">${esc(t("받은 요청을 읽지 못했어요. 「새로 보기」를 눌러 주세요."))}</li>`; return; }
    if (g !== inboxGen) return;   // 그 사이 다시 그렸다
    const products = readDeskProducts(st?.products ?? []);
    const rows: Row[] = [], seen = new Set<string>();
    const add = (text: string, inboxId: string | null, code = "") => {
      const d = decodeProductLockRequest(String(text ?? "").trim());
      if (!d || !products.has(d.productId)) return;
      const k = `${d.request.asset}|${d.request.txid}|${d.request.lockPub}`;
      if (seen.has(k)) return;
      seen.add(k); rows.push({ text, inboxId, code, d });
    };
    for (const o of readAutoQueue(st?.queue ?? null).orders) {
      if (o.state === "waiting") add(o.request, null, o.code ?? "");
      else if (o.state === "delivered" && sentRows.has(`${o.asset}|${o.txid}|${o.lockPub}`)) add(o.request, null, "sent");
    }
    for (const it of Array.isArray(st?.inbox) ? st.inbox : []) add(String(it?.text ?? ""), String(it?.id ?? "") || null);
    if (!rows.length) { list.innerHTML = `<li class="ss-inbox-empty">${esc(t("아직 받은 구매 요청이 없어요."))}</li>`; return; }
    list.innerHTML = rows.map(({ d, code }, n) => {
      const p = products.get(d.productId)!;
      const sent = code === "sent", grant = sent ? sentRows.get(rowKey(d.request)) ?? "" : "";
      return `<li class="ss-inbox-item" data-n="${n}"><div class="ss-inbox-row"><span class="ss-inbox-what"><strong>${esc(p.doc.title)}</strong> <span class="mono">${esc(atomsText(String(d.order.priceAtoms ?? p.doc.price)))} RVN · ${esc(d.request.txid.slice(0, 8))}…</span> <span class="ss-inbox-state${code === "paid" || sent ? " ss-ok" : ""}">${esc(sent ? t("결제 확인됨") : rowState(code))}</span></span>`
        + `<button type="button" class="ss-btn ss-ghost ss-inbox-go${sent ? " ss-done" : ""}"${sent ? " disabled" : ""}>${esc(sent ? t("보냄 완료") : t("결제 확인하고 보내기"))}</button></div>`
        + `<p class="ss-say${sent ? " ss-ok" : ""}" role="status">${sent ? esc(t("보냈어요. 산 사람 화면에서 바로 받아요. 직접 전하려면 아래 글을 보내 주세요.")) : ""}</p>`
        + `<textarea rows="3" readonly${sent ? "" : " hidden"} aria-label="${esc(t("산 사람에게 보낼 글"))}">${esc(grant)}</textarea><button type="button" class="ss-btn ss-ghost ss-copy"${sent ? "" : " hidden"}>${esc(t("글 복사"))}</button></li>`;
    }).join("");
    list.querySelectorAll<HTMLLIElement>(".ss-inbox-item").forEach(li => {
      const x = rows[Number(li.dataset.n)];
      const outEl = li.querySelector<HTMLTextAreaElement>("textarea")!, copyEl = li.querySelector<HTMLButtonElement>(".ss-copy")!, goEl = li.querySelector<HTMLButtonElement>(".ss-inbox-go")!;
      goEl.onclick = () => { void sendRequest(x.text, { sayEl: li.querySelector<HTMLElement>(".ss-say")!, outEl, goEl, copyEl, stateEl: li.querySelector<HTMLElement>(".ss-inbox-state") }, x.inboxId, () => g === inboxGen && li.isConnected); };
      copyEl.onclick = () => { void copyOut(outEl, copyEl); };
    });
  }
  $("ss-inbox-refresh").onclick = () => { void paintInbox(); };
  // 12-14 6차(아스트라 P2): 판매 창구 엔진이 대기열을 바꾸면 열린 요청함을 다시 그린다(묻지 않음 · 이 화면이 보일 때만 ·
  // 보내는 중인 줄이 있으면 그 줄을 지우지 않게 건너뛴다 — 다음 변화나 「새로 보기」 때 그린다).
  (host.ownerDocument ?? document).addEventListener(DESK_QUEUE_EVENT, () => {
    if (!host.checkVisibility?.() && host.offsetParent === null) return;
    if ($("ss-inbox-list").querySelector(".ss-inbox-go:disabled:not(.ss-done)")) return;
    void paintInbox();
  });

  /* 내가 올린 상품 — 장터 목록에 있는지 · 내리기 · 다시 알리기(사람이 누를 때만). 글을 올리고 내리는 것뿐이라 돈·상품 문서는 그대로다. */
  let mineGen = 0;
  async function paintMine() {
    const g = ++mineGen, a = deps.ports.announce, card = $("ss-mine");
    if (!deps.enabled || !a) { card.hidden = true; return; }
    let rows: VerifiedProductLock[], states: Awaited<ReturnType<Announcer["mine"]>>, on: boolean | null;
    try { [rows, states, on] = await Promise.all([a.products(), a.mine(), deps.invoke<{ on?: boolean }>("auto_deliver_state").then(s => !!s?.on, () => null)]); } catch { return; }
    if (g !== mineGen) return;
    const nameOf = (v: VerifiedProductLock) => `${v.doc.kind}|${v.doc.title.trim().toLowerCase()}`;
    twin = !!live && rows.some(v => v.productId !== live!.productId && nameOf(v) === nameOf(live!) && states.get(v.productId)?.status === "active"); if (twin && done) paintListed();
    card.hidden = !rows.length;
    if (!rows.length) return;
    $("ss-mine-door").hidden = on !== false;
    const nowSec = Math.floor((deps.now?.() ?? Date.now()) / 1000);
    const btn = (act: string, label: string, ghost = true) => `<button type="button" class="ss-btn${ghost ? " ss-ghost" : ""}" data-act="${act}">${copyHtml(label)}</button>`;
    $("ss-mine-list").innerHTML = rows.map((v, n) => {
      const s = states.get(v.productId), age = s ? nowSec - s.at : 0, inList = s?.status === "active" && age < ANNOUNCE_MAX_AGE_SEC, old = !doorOfDoc(v.doc);
      const line = old ? "다시 올려야 팔 수 있어요" : !s ? "링크만 있어요. 장터 목록에는 없어요" : s.status === "cancelled" ? "장터 목록에서 내렸어요" : inList ? (age > ANNOUNCE_REFRESH_SEC ? "장터 목록에 있어요 · 알린 지 7일이 넘었어요" : "장터 목록에 있어요") : "60일이 지나 장터 목록에서 빠졌어요";
      const acts = old ? btn("redo", "다시 올리기", false) + (inList ? btn("down", "장터 목록에서 내리기") : "")
        : inList ? (age > ANNOUNCE_REFRESH_SEC ? btn("up", "장터에 다시 알리기", false) : "") + btn("copy", "링크 복사") + btn("down", "장터 목록에서 내리기")
        : btn("up", s ? "장터에 다시 알리기" : "장터 목록에 올리기", false) + btn("copy", "링크 복사");
      return `<li class="ss-mine-item" data-n="${n}"><div class="ss-mine-what"><strong translate="no">${esc(v.doc.title)}</strong><span>${copyHtml(KIND_COPY[v.doc.kind as SellKind].tab)} · ${esc(atomsText(v.doc.price))} RVN</span><span class="ss-mine-state${inList && !old ? " ss-ok" : old ? " ss-bad" : ""}">${copyHtml(line)}</span></div><div class="ss-mine-acts">${acts}</div><p class="ss-say" role="status"></p></li>`;
    }).join("");
    $("ss-mine-list").querySelectorAll<HTMLLIElement>(".ss-mine-item").forEach(li => {
      const v = rows[Number(li.dataset.n)], s = states.get(v.productId), sayEl = li.querySelector<HTMLElement>(".ss-say")!;
      li.querySelectorAll<HTMLButtonElement>("[data-act]").forEach(b => { b.onclick = () => {
        const act = b.dataset.act;
        if (act === "copy") void copyText(productShareUrl(v.productId), b, "링크 복사");
        else if (act === "redo") void redo(v);
        else if (act === "down") askDown(v, s?.at ?? 0, b);
        else void (async () => {
          b.disabled = true; sayEl.className = "ss-say"; sayEl.textContent = t("장터 목록에 올리는 중");
          let msg = "";
          // 링크가 지금도 열리고 같은 판일 때만 알린다.
          try { const back = await deps.ports.readback(v.docHash); if (!back || back.productId !== v.productId || back.tipHash !== v.docHash) msg = "상품 링크가 열리지 않아서 알리지 않았어요."; }
          catch { msg = "링크를 지금은 확인하지 못했어요. 인터넷을 확인하고 다시 눌러 주세요."; }
          if (!msg) { try { await a.put(v, "active", s?.at ?? 0); forgetShelf(); } catch (e) { msg = ANNOUNCE_SAY[codeOf(e)]; } }
          if (!msg) { void paintMine(); return; }
          b.disabled = false; sayEl.className = "ss-say ss-bad"; sayEl.textContent = t(msg);
        })();
      }; });
    });
  }
  /** 장터 목록에서 내리기 — 한 번 더 묻는다. */
  function askDown(v: VerifiedProductLock, at: number, back: HTMLElement) {
    const d = openConfirm({ title: t("장터 목록에서 내릴까요?"), back });
    d.box.innerHTML = `<p class="cd-kicker">${copyHtml("장터 목록에서 내릴까요?")}</p><h3 translate="no">${esc(v.doc.title)}</h3><p>${copyHtml("장터 목록에서만 빠져요. 링크는 그대로 열리고, 이미 산 사람은 계속 받을 수 있어요.")}</p>`
      + `<div class="cd-acts"><button type="button" class="cd-go">${copyHtml("내리기")}</button><button type="button" class="ghost">${copyHtml("그만두기")}</button></div><p role="status"></p>`;
    const go = d.box.querySelector<HTMLButtonElement>(".cd-go")!, no = d.box.querySelector<HTMLButtonElement>(".ghost")!, line = d.box.querySelector<HTMLElement>("[role=status]")!;
    no.onclick = () => d.close(); no.focus();
    go.onclick = async () => {
      go.disabled = no.disabled = true; d.busy(true); line.className = ""; line.textContent = t("내리는 중");
      try { await deps.ports.announce!.put(v, "cancelled", at); forgetShelf(); d.busy(false); d.close(); void paintMine(); if (live?.productId === v.productId && done) { listed = null; $("ss-confirm-sub").textContent = t("장터 목록에서 내렸어요"); } }
      catch (e) { go.disabled = no.disabled = false; d.busy(false); line.className = "cd-bad"; line.textContent = t(ANNOUNCE_SAY[codeOf(e)]); }
    };
  }
  /** 창구 칸 없이 올린 옛 상품 — 이 컴퓨터에는 잠근 파일만 있어 원본을 다시 놓아야 한다. 제목·가격·소개는 채워 준다(새 상품이 된다). */
  async function redo(v: VerifiedProductLock) {
    if (busy || signed()) { say(t(KIND_COPY[kind].stamped), "ss-bad"); return; }
    resetDraft(); kind = v.doc.kind as SellKind; refill = { title: v.doc.title, price: atomsText(v.doc.price), intro: String((v.doc as { x?: { translations?: { ko?: { description?: unknown } } } }).x?.translations?.ko?.description ?? "") };
    paint(); say(t("원본 파일을 다시 놓아 주세요. 제목과 가격은 채워 둘게요. 새 링크가 생겨요. 옛 글을 내려야 순위에 들어가요."));
    $("ss-work").scrollIntoView({ block: "start" }); $("ss-file").focus({ preventScroll: true });
  }
  $("ss-mine-refresh").onclick = () => { void paintMine(); };
  $("ss-mine-door-on").onclick = () => deps.openAutoSetting();
  $("ss-peek").onclick = () => {
    const c = $("ss-confirm"), open = !c.classList.contains("ss-peeking");
    c.classList.toggle("ss-peeking", open); $("ss-peek").setAttribute("aria-expanded", String(open));
    $("ss-peek").textContent = open ? t("내용 접기") : t("내용 보기");
  };

  readFee(); paint();
  void paintInbox();
  return {
    /** 화면에 다시 들어올 때 — 설정 칸에서 자동 보내기를 바꾸고 돌아와도 실제 상태로 다시 그린다. */
    enter() { readFee(); paint(); void paintInbox(); void paintMine(); if (!$("ss-delivery").hidden) void paintAuto(); },
    reviewSong, dropPaths,
    /** 「내 상품 올리기」에 놓은 파일로 들어올 때 — 종류를 먼저 맞춘다(도장을 찍은 초안이 있으면 그대로 둔다). */
    pickKind,
    /** 시험용: 지금 상태. */
    state: () => ({ kind, done, busy, hasSong: !!song, signed: signed() }),
  };
}
