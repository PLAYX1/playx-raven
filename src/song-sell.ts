/*
 * 데스크탑 곡 팔기 화면(2026-12-14) — 「내 상품 올리기」 안 입구 「곡 올려 팔기」에서만 연다(스위치 src/song-sell-flag.ts).
 * 흐름·규칙은 src/song-sell-core.ts(지갑 core 그대로). 이 파일은 화면과 Rust 연결 자리만 가진다.
 *
 * 화면 약속(승인 시안 12판 #frame-7 · 12-14 2차 아스트라·네온·페이블 고침):
 *   · 곡을 놓으면 작품 카드(정사각 표지 + 18% 나온 LP · 제목·값·파일 이름 · 이 컴퓨터에서 듣기 · 촘촘한 파형(재생 진행·눌러서 옮기기) · 짧은 소개).
 *   · 「원본 보관 · 서명」: 잠근 곡은 이 컴퓨터에 · 상품 문서(제목·가격·서명)는 공개 장터에 — 둘을 나눠 적는다.
 *   · 정산 줄(판매가 · 이용료 · 받을 금액)은 문서와 같은 수수료 일정에서만 — 확인 전이면 「이용료 규칙 확인 전」.
 *   · 권리 확인 하나(안 켜면 단추 바로 위에 이유 · 서명은 불리지 않는다) → 「잠금 풀고 도장 찍기」.
 *     누른 순간부터 제목·가격·기간·소개·파일은 잠긴다(서명한 값 = 보이는 값).
 *   · 올리기와 다시 읽기가 **둘 다** 끝나면 먼저 마지막 자리(접힌 확인 카드 · 아래 「팔리면 어떻게 보낼까요」)를 그리고,
 *     그 자리 위에서 도장이 내려앉은 뒤(약 900ms)에만 「도장 완료 · 장터에 올라감」과 알림. 인장은 움직이지 않는다.
 *   · 서명·보관 뒤 실패는 그렇다고 적고, 다시 누르면 같은 문서를 다시 올린다(다시 서명하지 않음). 「처음부터 다시」는 장터에 없다고 확인될 때만 치운다.
 *   · 「팔리면 어떻게 보낼까요」 고름 표시는 **실제** 자동 보내기 상태만 따른다. 눌러도 바뀌지 않고 설정 칸으로 안내한다(여기서 켜거나 끄지 않는다).
 *   · 끝나면 「다음 곡 올리기」.
 *   · 움직임 줄이기: 큰 도장 없이 제목 옆 작은 인장만.
 * style="…" 속성은 쓰지 않는다(CSP) — 모양은 song-sell.css.
 */
import "./song-sell.css";
import { copyHtml, t, tf } from "./i18n";
import {
  DAY_CHOICES, DEFAULT_DAYS, INTRO_MAX, SAY, TITLE_MAX, SongSellError, atomsText, feeCeilingBps, manualDeliverQueue, priceAtoms, priceProblem, productKeyName, settlementOf, songProblems, songSellSession, unsignedZeroFee, embeddedFee, feeVerified,
  type FeeContext, type PendingDraft, type SongFile, type SongSellInput, type SongSellPorts, type DiscardResult,
} from "./song-sell-core";
import { readDeskProducts, type DeskProduct } from "../core/creator/auto-deliver-product";
import { readAutoQueue } from "../core/creator/auto-deliver";
import { intermediaryFooterHtml } from "./intermediary-footer";
import { DESK_QUEUE_EVENT, withDeskQueue } from "./desk-queue-lock";
import { decodeProductLockRequest } from "../core/creator/product-lock";
import { base64Decode, base64Encode, sha256Hex } from "../core/creator/bytes";
import type { StoreKeyPort } from "./device-connect";
import type { LockTx } from "../core/creator/lock";

export type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
const RVN_ADDRESS = /^R[1-9A-HJ-NP-Za-km-z]{25,34}$/;
const CHUNK = 32 * 1024;
const PENDING_KEY = "rv-song-sell-pending-v1";
const STALE_KEY = "rv-song-sell-stale-v1";

const browserStorage = (): Storage | null => { try { return localStorage; } catch { return null; } };

/* ── Rust 연결(포트) ──────────────────────────────────────────── */
/**
 * 정산 줄 높이 = 내 노드 팁 + 1(폰 구매 견적 quoteFee 와 같은 높이). 노드가 따라잡는 중이거나 못 읽으면 undefined —
 * 그때 정산 줄은 숫자를 지어내지 않는다(올리기는 막지 않는다: 문서에는 일정 해시와 상한만 적힌다).
 */
export async function chainNextHeight(invoke: Invoke): Promise<number | undefined> {
  try {
    const o = await invoke<{ blocks?: unknown; synced?: unknown }>("chain_overview");
    const b = o?.blocks;
    return o?.synced === true && typeof b === "number" && Number.isSafeInteger(b) && b > 0 ? b + 1 : undefined;
  } catch { return undefined; }
}
export function tauriSongSellPorts(invoke: Invoke, storeKey: StoreKeyPort, opt: { sleep?: (ms: number) => Promise<void>; pollMs?: number; maxWaitMs?: number; storage?: Storage | null; /** 시험 빌드 전용(song-sell-flag songSellTestFee) — { unverified: true } 면 확인 전 일정, 아니면 실린 서명 일정 + 준 높이. 출하 = 실린 서명 일정 + 내 노드 높이. */ fee?: () => Promise<unknown> } = {}): SongSellPorts {
  const sleep = opt.sleep ?? (ms => new Promise<void>(r => setTimeout(r, ms)));
  const storage = opt.storage === undefined ? browserStorage() : opt.storage;
  const store = async (body: Record<string, unknown>) => {
    const r = await invoke<{ status: number; body: Record<string, unknown> }>("song_sell_store", { body });
    return { status: Number(r?.status) || 0, body: (r?.body && typeof r.body === "object" ? r.body : {}) as Record<string, unknown> };
  };
  const said = (b: Record<string, unknown>, fallback: string) => new Error(typeof b.error === "string" && b.error ? b.error.slice(0, 200) : fallback);
  return {
    seller: async () => (await storeKey.info())?.storeKey ?? null,
    signerFor: (kind, body) => storeKey.signerFor(kind, body as never),
    payTo: async key => {
      const r = await invoke<{ address?: string }>("work_pay_address", { kind: "music", key });
      const a = String(r?.address ?? "");
      if (!RVN_ADDRESS.test(a)) throw new Error("address");
      return a;
    },
    fee: opt.fee
      ? async () => { const f = ((await opt.fee!()) ?? {}) as { unverified?: boolean; height?: number }; return f.unverified ? unsignedZeroFee() : embeddedFee(f.height); }
      : async () => embeddedFee(await chainNextHeight(invoke)),
    async putCipher(cipher) {
      const started = await store({ action: "start", kind: "song-cipher", mime: "", size: cipher.length, sha256: sha256Hex(cipher) });
      if (started.status !== 200 || typeof started.body.id !== "string") throw said(started.body, "이 컴퓨터에 곡을 두지 못했어요. 다시 해 주세요.");
      const id = started.body.id;
      for (let off = 0; off < cipher.length;) {
        const piece = cipher.subarray(off, Math.min(cipher.length, off + CHUNK));
        const r = await store({ action: "chunk", id, offset: off, data: base64Encode(piece) });
        if (r.status !== 200) { await store({ action: "cancel", id }).catch(() => undefined); throw said(r.body, "이 컴퓨터에 곡을 두지 못했어요. 다시 해 주세요."); }
        off += piece.length;
      }
      const fin = await store({ action: "finish", id });
      if (fin.status !== 200) throw said(fin.body, "이 컴퓨터에 곡을 두지 못했어요. 다시 해 주세요.");
      const pollMs = opt.pollMs ?? 1500, maxWait = opt.maxWaitMs ?? 3 * 60_000;
      for (let waited = 0; waited <= maxWait; waited += pollMs) {
        const r = await store({ action: "status", id });
        const st = String(r.body.status ?? "");
        if (st === "done") {
          const urls = Array.isArray(r.body.urls) ? r.body.urls.filter((u): u is string => typeof u === "string").slice(0, 3) : [];
          return { cid: String(r.body.cid ?? ""), urls, sha256: String(r.body.sha256 ?? ""), size: Number(r.body.size) || 0 };
        }
        if (st === "failed" || r.status !== 200) throw said({ error: r.body.message ?? r.body.error }, "이 컴퓨터에 곡을 두지 못했어요. 다시 해 주세요.");
        await sleep(pollMs);
      }
      throw new Error("이 컴퓨터가 오래 답하지 않아요. 다시 해 주세요.");
    },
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
  ports: SongSellPorts;
  /** 스위치(기본 = src/song-sell-flag.ts). 시험 빌드만 켠다. */
  enabled: boolean;
  /** 노드 지갑 잠금 풀기(main.ts ensureUnlocked — 새 잠금 화면을 만들지 않는다). false = 취소. */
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
const dayLabel = (n: number) => (n % 365 === 0 ? tf("{0}년", n / 365) : tf("{0}일", n));
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const AUDIO_PROBLEM = "이 파일을 소리로 읽지 못했어요. 1초 이상 재생되는 곡 파일을 골라 주세요.";
const AUDIO_READING = "곡을 읽는 중이에요.";
const BARS = 52;

const sealSvg = (gid: string) => `<svg viewBox="0 0 64 64" aria-hidden="true"><defs><radialGradient id="${gid}" cx="38%" cy="32%" r="70%"><stop offset="0" stop-color="#f6dc9c"/><stop offset=".55" stop-color="#c9973f"/><stop offset="1" stop-color="#7d5a1f"/></radialGradient></defs>
<path d="M32 2l5 4 6-1 3 5 6 2v6l4 5-3 5 1 6-5 3-2 6h-6l-5 4-5-3-6 1-3-5-6-2v-6l-4-5 3-5-1-6 5-3 2-6h6z" fill="url(#${gid})" stroke="#5c4112" stroke-width="1"/>
<circle cx="32" cy="32" r="17" fill="none" stroke="#5c4112" stroke-width="1.4" opacity=".7"/><path d="M32 20l9 8-4 14h-10l-4-14z" fill="#5c4112" opacity=".75"/></svg>`;
const SEAL_OUTLINE = `<svg viewBox="0 0 64 64" aria-hidden="true"><path d="M32 2l5 4 6-1 3 5 6 2v6l4 5-3 5 1 6-5 3-2 6h-6l-5 4-5-3-6 1-3-5-6-2v-6l-4-5 3-5-1-6 5-3 2-6h6z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-dasharray="3 3"/></svg>`;
const PLAY = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 3l8 5-8 5z" fill="currentColor"/></svg>`;
const PAUSE = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 3h3v10H4zM9 3h3v10H9z" fill="currentColor"/></svg>`;

const MARKUP = `
  <h1>${copyHtml("곡 올려 팔기")}</h1>
  <p class="meta">${copyHtml("곡 파일을 놓고, 권리를 확인하고, 도장을 한 번 찍으면 장터에 올라가요.")}</p>
  <div class="ss-grid">
    <section class="ss-card" id="ss-work" aria-label="${esc(t("작품 카드"))}">
      <div class="ss-head"><span class="ss-head-title">${copyHtml("작품 카드")}</span><span class="ss-pill" id="ss-state-pill">${copyHtml("파일 놓기 대기")}</span></div>
      <label class="ss-drop" id="ss-drop">
        <span class="ss-drop-big">${copyHtml("곡 파일을 여기에 놓아 주세요")}</span>
        <span class="ss-drop-sub"><span>WAV · FLAC · MP3 · M4A</span><span>${copyHtml("놓으면 바로 알아봐요")}</span></span>
        <span class="ss-btn ss-ghost">${copyHtml("파일 고르기")}</span>
        <input type="file" id="ss-file" accept="audio/*,.wav,.flac,.mp3,.m4a" />
      </label>
      <div class="ss-filled" id="ss-filled" hidden>
        <div class="ss-meta-row">
          <div class="ss-cover-wrap" aria-hidden="true"><span class="ss-cover-disc"></span><span class="ss-cover"><span class="ss-cover-moon"></span></span></div>
          <div class="ss-meta">
            <input class="ss-title" id="ss-title" type="text" maxlength="${TITLE_MAX}" aria-label="${esc(t("곡 제목"))}" placeholder="${esc(t("곡 제목"))}" />
            <div class="ss-price"><input id="ss-price" type="text" inputmode="decimal" aria-label="${esc(t("판매가"))}" placeholder="5" /><span>RVN</span></div>
            <div class="ss-file-name mono" id="ss-file-name"></div>
          </div>
        </div>
        <div class="ss-player">
          <button type="button" class="ss-play" id="ss-play" aria-label="${esc(t("이 컴퓨터에서 듣기"))}" aria-pressed="false">${PLAY}</button>
          <div class="ss-wave" id="ss-wave" role="slider" tabindex="0" aria-label="${esc(t("재생 위치"))}" aria-valuemin="0" aria-valuemax="0" aria-valuenow="0"></div>
          <span class="ss-time mono" id="ss-time">0:00 / 0:30</span>
        </div>
        <p class="ss-note">${copyHtml("듣기는 이 컴퓨터 안에서만 해요. 미리듣기 파일은 올리지 않아요.")}</p>
        <textarea class="ss-intro" id="ss-intro" maxlength="${INTRO_MAX}" rows="2" aria-label="${esc(t("짧은 소개(선택)"))}" placeholder="${esc(t("짧은 소개(선택)"))}"></textarea>
        <div class="ss-days-row">
          <div class="ss-days" role="radiogroup" aria-label="${esc(t("산 뒤 다시 받기 기간"))}">
            <span class="ss-days-label">${copyHtml("산 뒤 다시 받기")}</span>
            ${DAY_CHOICES.map(n => `<button type="button" class="ss-chip" role="radio" data-days="${n}" aria-checked="${n === DEFAULT_DAYS}">${esc(dayLabel(n))}</button>`).join("")}
          </div>
          <button type="button" class="ss-btn ss-ghost ss-swap" id="ss-swap">${copyHtml("다른 파일로")}</button>
        </div>
      </div>
      <div class="ss-storage">
        <div class="ss-storage-head"><span>${copyHtml("원본 보관 · 서명")}</span><span class="ss-badge" id="ss-storage-badge">${copyHtml("도장 전")}</span></div>
        <p class="ss-storage-sub">${copyHtml("잠근 곡은 이 컴퓨터에 보관해요 · 회사 서버가 아니에요")}</p>
        <p class="ss-storage-sub">${copyHtml("상품 문서(제목·가격·서명)는 공개 장터에 올라가요")}</p>
        <p class="ss-storage-sub">${copyHtml("이 컴퓨터가 켜져 있는 동안 받아 갈 수 있어요")}</p>
      </div>
    </section>
    <div class="ss-right" id="ss-right">
      <section class="ss-confirm" id="ss-confirm" aria-label="${esc(t("확인하고 도장 찍기"))}">
        <div class="ss-stamp-layer" id="ss-stamp" aria-hidden="true"><div class="ss-ring"></div><div class="ss-wax">${sealSvg("ss-brass-big")}</div></div>
        <div class="ss-confirm-head">
          <span class="ss-head-seal" id="ss-head-seal">${SEAL_OUTLINE}</span>
          <div class="ss-confirm-words"><div class="ss-confirm-title" id="ss-confirm-title">${copyHtml("내 컴퓨터에서 확인하고 도장 찍기")}</div>
          <div class="ss-confirm-sub" id="ss-confirm-sub">${copyHtml("가게 서명으로 바로 올라가요")}</div></div>
        </div>
        <div class="ss-collapsed-meta"><span id="ss-collapsed-meta"></span><button type="button" class="ss-btn ss-ghost ss-peek" id="ss-peek" aria-expanded="false" aria-controls="ss-sum">${copyHtml("내용 보기")}</button></div>
        <dl class="ss-sum" id="ss-sum">
          <div><dt>${copyHtml("품목")}</dt><dd id="ss-sum-item">—</dd></div>
          <div><dt>${copyHtml("판매가")}</dt><dd class="mono" id="ss-sum-price">—</dd></div>
          <div><dt>${copyHtml("이용료")}</dt><dd id="ss-sum-fee">—</dd></div>
          <div><dt>${copyHtml("받을 금액")}</dt><dd id="ss-sum-get">—</dd></div>
          <div><dt>${copyHtml("산 뒤 다시 받기")}</dt><dd id="ss-sum-days">—</dd></div>
        </dl>
        <label class="ss-rights"><input type="checkbox" id="ss-rights" /> <span>${copyHtml("이 노래는 내가 만들었거나 팔 권리가 있어요")}</span></label>
        <p class="ss-gate-hint" id="ss-gate" hidden></p>
        <button type="button" class="ss-btn ss-stamp-btn" id="ss-go" disabled>${copyHtml("잠금 풀고 도장 찍기")}</button>
        <p class="ss-say" id="ss-say" role="status" aria-live="polite"></p>
        <ul class="ss-problems" id="ss-problems"></ul>
        <div class="ss-after">
          <button type="button" class="ss-btn ss-ghost" id="ss-discard" hidden>${copyHtml("처음부터 다시")}</button>
          <button type="button" class="ss-btn ss-ghost" id="ss-next" hidden>${copyHtml("다음 곡 올리기")}</button>
        </div>
        ${intermediaryFooterHtml({}, "ss-legal")}
      </section>
      <section class="ss-delivery" id="ss-delivery" hidden aria-label="${esc(t("팔리면 어떻게 보낼까요"))}">
        <div class="ss-head"><span class="ss-head-title">${copyHtml("팔리면 어떻게 보낼까요")}</span><span class="ss-pill ss-mint" id="ss-delivery-pill">${copyHtml("장터에 올라감")}</span></div>
        <p class="ss-auto-now" id="ss-auto-now" role="status"></p>
        <p class="ss-note" id="ss-auto-note">${copyHtml("팔리면 알림, 내가 눌러야 산 사람이 받아요")}</p>
        <button type="button" class="ss-link-row" id="ss-auto-open"><span class="ss-link-text"><strong>${copyHtml("자동으로 보내기 설정 열기")}</strong><span>${copyHtml("이 컴퓨터가 켜져 있고 잠금이 풀려 있는 동안만 바로, 꺼져 있으면 산 사람이 기다려요")}</span></span><svg class="ss-chev" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
      </section>
      <section class="ss-inbox" id="ss-inbox" aria-label="${esc(t("받은 구매 요청"))}">
        <div class="ss-head"><span class="ss-head-title">${copyHtml("받은 구매 요청")}</span><button type="button" class="ss-btn ss-ghost" id="ss-inbox-refresh">${copyHtml("새로 보기")}</button></div>
        <p class="ss-note">${copyHtml("자동으로 보내기가 꺼져 있어도 요청은 여기에 쌓여요. 결제를 확인한 뒤 내가 눌러 보내요.")}</p>
        <ul class="ss-inbox-list" id="ss-inbox-list"></ul>
        <details class="ss-hand" id="ss-hand">
          <summary>${copyHtml("요청 글 붙여 넣어 보내기")}</summary>
          <p class="ss-note">${copyHtml("산 사람이 보낸 요청 글을 붙여 넣으면, 결제를 확인한 뒤 전곡을 여는 글을 만들어요.")}</p>
          <textarea id="ss-hand-in" rows="3" aria-label="${esc(t("구매 요청 글"))}"></textarea>
          <button type="button" class="ss-btn" id="ss-hand-go">${copyHtml("결제 확인하고 보내기")}</button>
          <p class="ss-say" id="ss-hand-say" role="status"></p>
          <textarea id="ss-hand-out" rows="3" readonly hidden aria-label="${esc(t("산 사람에게 보낼 글"))}"></textarea>
          <button type="button" class="ss-btn ss-ghost ss-copy" id="ss-hand-copy" hidden>${copyHtml("글 복사")}</button>
        </details>
      </section>
    </div>
  </div>
  <div class="ss-toast" id="ss-toast" role="status" aria-live="polite" hidden><span class="ss-toast-dot"></span><span>${copyHtml("장터에 올렸어요 · 팔리면 알림이 오고 아래 받은 구매 요청에 떠요")}</span></div>
`;

export function mountSongSell(host: HTMLElement, deps: SongSellScreenDeps) {
  host.classList.add("ss-page");
  host.innerHTML = MARKUP;
  const $ = <T extends HTMLElement = HTMLElement>(id: string) => host.querySelector<T>(`#${id}`)!;
  const session = songSellSession(deps.ports, { enabled: deps.enabled });
  const reduced = () => deps.reducedMotion?.() ?? (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches);
  let song: SongFile | null = null, days = DEFAULT_DAYS, busy = false, done = false, audio: HTMLAudioElement | null = null, url = "", seconds = 0;
  let fee: FeeContext | null = null, autoOn: boolean | null = null, toastTimer = 0, landing = false, recheckTimer = 0, rechecks = 0;
  /** 곡을 소리로 읽었나(null = 읽는 중). 1초 이상 재생되는 곡만 도장을 찍을 수 있다(아스트라 P1-5: 0초·깨진 WAV). */
  let audioOk: boolean | null = null;
  void deps.ports.fee().then(f => { fee = f; paint(); }).catch(() => undefined);

  const say = (text: string, cls = "") => { const e = $("ss-say"); e.textContent = text; e.className = `ss-say ${cls}`; };
  /** 도장을 누른 때의 값(누른 뒤로는 이 값만 쓰고 · 화면 칸도 이 값으로 되돌린다 — 서명한 값 = 보이는 값). */
  let frozen: SongSellInput | null = null;
  const fieldsInput = (): SongSellInput => frozen ?? ({ title: $<HTMLInputElement>("ss-title").value, priceText: $<HTMLInputElement>("ss-price").value, downloadDays: days, intro: $<HTMLTextAreaElement>("ss-intro").value, song, rights: $<HTMLInputElement>("ss-rights").checked });
  /** 서명까지 끝났지만 아직 장터 확인 전(다시 누르면 같은 문서를 다시 올린다). */
  const signed = () => !!session.current() && !session.isPublished();
  /** 장터가 이미 받았다(다시 읽기 확인만 남음). */
  const acceptedOnly = () => session.isAccepted();
  /** 도장을 누른 순간부터 · 서명한 뒤 · 끝난 뒤에는 칸을 잠근다(서명한 값 = 보이는 값). */
  const locked = () => busy || done || !!session.current();

  function applyLock() {
    const l = locked();
    for (const id of ["ss-title", "ss-price", "ss-intro"]) $<HTMLInputElement>(id).readOnly = l;
    for (const id of ["ss-rights", "ss-file", "ss-swap"]) $<HTMLInputElement>(id).disabled = l;
    host.querySelectorAll<HTMLButtonElement>(".ss-chip").forEach(c => { c.disabled = l; });
    host.classList.toggle("ss-locked", l);
  }

  function paint() {
    const i = fieldsInput();
    if (frozen) {
      $<HTMLInputElement>("ss-title").value = frozen.title; $<HTMLInputElement>("ss-price").value = frozen.priceText;
      $<HTMLTextAreaElement>("ss-intro").value = frozen.intro ?? ""; $<HTMLInputElement>("ss-rights").checked = frozen.rights;
    }
    const atoms = priceAtoms(i.priceText);
    const title = i.title.trim();
    $("ss-sum-item").textContent = title ? `${title} (${t("곡")})` : "—";
    $("ss-sum-price").textContent = atoms ? `${atomsText(atoms)} RVN` : "—";
    // 이용료: 서명 문서에 적히는 상한(feeBps)을 「최대 N%」로 · 실제 금액은 확인된 일정 + 지금 높이일 때만(지어내지 않는다).
    const st = settlementOf(fee, atoms);
    const maxFee = tf("이용료 최대 {0}%", feeCeilingBps() / 100);
    if (!atoms) { $("ss-sum-fee").textContent = maxFee; $("ss-sum-get").textContent = "—"; }
    else if (!st.verified) { $("ss-sum-fee").textContent = `${maxFee}${feeVerified(fee) ? "" : ` · ${t("규칙 확인 전")}`}`; $("ss-sum-get").textContent = t("이용료 규칙 확인 뒤 정해져요"); }
    else { $("ss-sum-fee").textContent = st.feeAtoms === "0" && st.feeBps > 0 ? `${t("0 RVN (적은 금액이라 이용료 없음)")} · ${maxFee}` : `${atomsText(st.feeAtoms)} RVN (${st.feeBps / 100}%) · ${maxFee}`; $("ss-sum-get").textContent = `${atomsText(st.sellerAtoms)} RVN`; }
    $("ss-sum-days").textContent = dayLabel(days);
    $("ss-collapsed-meta").textContent = [title, atoms ? `${atomsText(atoms)} RVN` : "", dayLabel(days)].filter(Boolean).join(" · ");
    const problems = song ? songProblems(song, true, days) : [];
    if (song && !title) problems.push("제목을 적어 주세요.");
    const pp = song ? priceProblem(i.priceText) : null;
    if (pp) problems.push(pp);
    if (song && audioOk === false) problems.push(AUDIO_PROBLEM);
    if (song && audioOk === null) problems.push(AUDIO_READING);
    const isSigned = signed();
    const isAccepted = acceptedOnly();
    // 12-14 5차(아스트라 P2): 보냈는데 답을 못 받은 판 = 「장터 확인 다시 하기」(다시 누르면 장터부터 본다 — 단추 글·상태 글이 같은 말).
    const isSent = session.isSent();
    const feeOk = feeVerified(fee);
    $("ss-problems").innerHTML = isSigned ? "" : problems.map(p => `<li>${esc(t(p))}</li>`).join("");
    // 권리 확인이 꺼져 있으면 단추는 잠긴다(서명은 불리지 않는다) — 이유는 단추 바로 위에.
    const go = $<HTMLButtonElement>("ss-go");
    go.disabled = !deps.enabled || busy || done || !song || !feeOk || session.isConflict() || (!isSigned && (!i.rights || problems.length > 0));
    go.textContent = isAccepted || isSent ? t("장터 확인 다시 하기") : isSigned ? t("장터에 다시 올리기") : t("잠금 풀고 도장 찍기");
    // 단추가 왜 잠겼는지 바로 위에: 이용료 규칙 확인 전 → 권리 확인.
    const gate = $("ss-gate");
    const gateText = !deps.enabled || !song || busy || done || isSigned ? "" : !feeOk ? SAY.fee : !i.rights && problems.length === 0 ? "바로 위 권리 확인 칸을 한 번 눌러 주세요" : "";
    gate.textContent = gateText ? t(gateText) : ""; gate.hidden = !gateText;
    // 장터가 받은 판은 버리지 않는다 — 「처음부터 다시」를 보이지 않는다.
    $("ss-discard").hidden = !(isSigned && !isAccepted && !busy && !done);
    // 「다음 곡 올리기」 자리는 도장 전에 미리 잡아 둔다(보이지만 않게) — 도장 뒤에 아래 카드가 밀리지 않게.
    $("ss-next").hidden = !(done || landing);
    $("ss-next").classList.toggle("ss-invisible", !done || busy);
    // 도장이 내려앉는 동안(landing)은 왼쪽도 「도장 찍는 중」 — 오른쪽 「장터에 올라감」은 완료 뒤에만.
    $("ss-state-pill").textContent = done ? t("도장 완료") : landing ? t("도장 찍는 중") : isAccepted || isSent ? t("장터 확인 중") : isSigned ? t("올리기 전") : song ? t("도장 대기") : t("파일 놓기 대기");
    const badge = $("ss-storage-badge");
    badge.textContent = done || landing ? t("원본 보관 완료") : isAccepted ? t("장터가 받음 · 확인 중") : isSent ? t("보냄 · 장터 답 기다림") : isSigned ? t("서명·보관 끝 · 올리기 전") : t("도장 전");
    badge.classList.toggle("ss-ok", done || landing);
    $("ss-delivery-pill").hidden = !done;
    const priceInput = $<HTMLInputElement>("ss-price");
    priceInput.size = Math.max(2, Math.min(14, priceInput.value.trim().length + 1));
    applyLock();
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
  function stopAudio() { audio?.pause(); $("ss-play").innerHTML = PLAY; $("ss-play").setAttribute("aria-pressed", "false"); host.classList.remove("is-playing"); }
  /** 12-14 6차(아스트라 P2): 앞 곡 해독이 늦게 끝나도 새 곡 길이·파형을 덮지 않는다(곡마다 번호). */
  let decodeGen = 0;
  async function waveOf(bytes: Uint8Array) {
    const g = ++decodeGen;
    const mine = () => g === decodeGen && song?.bytes === bytes;
    let raw: number[] = Array.from({ length: BARS }, () => 0);
    let ok = false;
    try {
      const Ctx = (globalThis as unknown as { AudioContext?: new () => AudioContext }).AudioContext;
      if (Ctx && bytes.length <= 80 * 1024 * 1024) {
        const ctx = new Ctx();
        try {
          const buf = await ctx.decodeAudioData(bytes.slice().buffer as ArrayBuffer);
          if (!mine()) return;
          seconds = buf.duration;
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
    audioOk = ok; paint();
    paintProgress();
  }

  function resetDraft(keepSay = false) {
    stopAudio(); if (url) URL.revokeObjectURL(url); url = ""; audio = null; seconds = 0;
    song = null; done = false; landing = false; days = DEFAULT_DAYS; frozen = null; audioOk = null;
    clearTimeout(recheckTimer); rechecks = 0;
    clearHand(); void paintInbox();                          // 앞 곡의 요청·보낸 글을 남기지 않는다
    $("ss-confirm").classList.remove("ss-peeking"); $("ss-peek").setAttribute("aria-expanded", "false"); $("ss-peek").textContent = t("내용 보기");
    session.reset();
    for (const id of ["ss-title", "ss-price", "ss-intro"]) $<HTMLInputElement>(id).value = "";
    $<HTMLInputElement>("ss-rights").checked = false;
    $<HTMLInputElement>("ss-file").value = "";
    host.querySelectorAll<HTMLButtonElement>(".ss-chip").forEach(c => c.setAttribute("aria-checked", String(Number(c.dataset.days) === DEFAULT_DAYS)));
    $("ss-drop").hidden = false; $("ss-filled").hidden = true; $("ss-file-name").textContent = ""; $("ss-wave").innerHTML = "";
    const confirm = $("ss-confirm"); confirm.classList.remove("ss-collapsed", "ss-stamping");
    const seal = $("ss-head-seal"); seal.innerHTML = SEAL_OUTLINE; seal.classList.remove("ss-sealed");
    $("ss-confirm-title").textContent = t("내 컴퓨터에서 확인하고 도장 찍기");
    $("ss-confirm-sub").textContent = t("가게 서명으로 바로 올라가요");
    $("ss-delivery").hidden = true;
    $("ss-toast").hidden = true; clearTimeout(toastTimer);
    host.classList.remove("ss-done");
    if (!keepSay) say("");
    paint();
  }

  /** 곡 하나를 카드에 올린다. 다른 곡으로 바꾸면 제목·소개·권리 확인은 새로(앞 곡의 확인을 물려받지 않는다). */
  async function takeBytes(name: string, mime: string, bytes: Uint8Array) {
    if (busy) return;
    if (signed()) { say(t("도장을 찍은 곡이 있어요. 「장터에 다시 올리기」나 「처음부터 다시」를 눌러 주세요."), "ss-bad"); return; }
    const next: SongFile = { name, mime, bytes };
    const bad = songProblems(next, true, days);
    if (bad.length) { say(t(bad[0]), "ss-bad"); return; }     // 곡이 아니면 앞의 곡을 그대로 둔다
    if (done) resetDraft();                                   // 올린 뒤 새 곡을 놓으면 = 다음 곡
    stopAudio(); if (url) URL.revokeObjectURL(url);
    song = next; session.reset(); seconds = 0; frozen = null; audioOk = null;
    clearHand(); void paintInbox();
    url = URL.createObjectURL(new Blob([bytes.slice().buffer as ArrayBuffer], { type: next.mime }));
    audio = new Audio(url);
    audio.ontimeupdate = () => { if (audio) paintProgress(); };
    audio.onended = () => { if (!audio) return; audio.currentTime = 0; stopAudio(); paintProgress(); };
    audio.onended = () => { stopAudio(); paintProgress(); };
    $("ss-drop").hidden = true; $("ss-filled").hidden = false;
    $("ss-file-name").textContent = name;
    $<HTMLInputElement>("ss-title").value = name.replace(/\.[^.]+$/, "").replace(/[_]+/g, " ").slice(0, TITLE_MAX);
    $<HTMLTextAreaElement>("ss-intro").value = "";
    $<HTMLInputElement>("ss-rights").checked = false;
    say("");
    paint();
    await waveOf(bytes);
  }
  /** 12-14 7차(아스트라 P2): 파일 읽기 번호 — 앞 파일 읽기가 늦게 끝나도 나중에 고른 곡을 바꾸지 않는다. */
  let readGen = 0;
  async function takeFile(f: File) {
    const g = ++readGen;
    const ext = /\.([a-z0-9]{1,5})$/i.exec(f.name)?.[1]?.toLowerCase() ?? "";
    const bytes = new Uint8Array(await f.arrayBuffer());
    if (g !== readGen) return;
    await takeBytes(f.name, f.type || MIME_BY_EXT[ext] || "", bytes);
  }
  /** 데스크탑 창에 놓은 파일(Tauri 는 경로만 준다) — 러스트가 「방금 놓은 것」만 읽는다(creator_dropped_read). */
  async function dropPaths(paths: string[]) {
    const p = paths.find(x => AUDIO_PATH.test(x));
    if (!p) { say(t("소리 파일(mp3·m4a·wav 등)만 올릴 수 있어요."), "ss-bad"); return; }
    if (busy) return;
    const g = ++readGen;
    try {
      const r = await deps.invoke<{ data?: string }>("creator_dropped_read", { root: p, rel: "" });
      if (g !== readGen) return;
      const name = p.split(/[\\/]/).pop() || "song";
      const ext = /\.([a-z0-9]{1,5})$/i.exec(name)?.[1]?.toLowerCase() ?? "";
      await takeBytes(name, MIME_BY_EXT[ext] || "", base64Decode(String(r?.data ?? "")));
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
  for (const chip of host.querySelectorAll<HTMLButtonElement>(".ss-chip")) chip.onclick = () => {
    if (locked()) return;
    days = Number(chip.dataset.days) || DEFAULT_DAYS;
    host.querySelectorAll<HTMLButtonElement>(".ss-chip").forEach(c => c.setAttribute("aria-checked", String(c === chip)));
    paint();
  };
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
    $("ss-confirm-title").textContent = t("도장 찍는 중");
    $("ss-confirm-sub").textContent = t("내 서명을 찍고 있어요");
    const seal = $("ss-head-seal"); seal.innerHTML = sealSvg("ss-brass-head"); seal.classList.add("ss-sealed");
    $("ss-delivery").hidden = false;
    void paintAuto();
  }
  /** 3) 도장이 내려앉은 뒤에만: 완료 문구 · 알림. */
  function confirmDone(productId: string) {
    done = true; landing = false;
    host.classList.add("ss-done");
    $("ss-confirm-title").textContent = t("도장 완료 · 장터에 올라감");
    // 짧은 ID 는 한 덩어리(좁은 폭에서 「…」에서 갈라지지 않게).
    const [pre, post = ""] = tf("내 서명으로 올라감 · {0}", "\u0000").split("\u0000");
    const id = document.createElement("span"); id.className = "ss-id mono"; id.textContent = `${productId.slice(0, 6)}…${productId.slice(-4)}`;
    $("ss-confirm-sub").replaceChildren(pre, id, post);
    say("");
    void paintInbox();
    const toast = $("ss-toast"); toast.hidden = false;
    clearTimeout(toastTimer); toastTimer = window.setTimeout(() => { toast.hidden = true; }, 6000);
  }
  async function goPress() {
    if (busy || done) return;
    clearTimeout(recheckTimer);
    const again = signed(), recheck = acceptedOnly();
    const input = fieldsInput();
    if (!again && !input.rights) { paint(); return; }       // 권리 확인 없이는 아무것도 부르지 않는다
    frozen = input;
    busy = true; paint();                                    // ← 이 순간부터 칸이 잠긴다
    say(recheck || session.isSent() ? t("장터에서 확인하는 중") : again ? t("같은 문서를 다시 올리는 중") : t("도장 찍는 중"), "ss-working");
    try {
      if (!again && !(await deps.ensureUnlocked(t("곡에 도장을 찍으려면 지갑을 열어야 해요.")))) { say(t("도장을 찍지 않았어요. 아무것도 올라가지 않았어요."), "ss-bad"); return; }
      const posted = await session.post(input);
      placeFinal();
      paint();
      const landed = stampMotion();
      await landed;
      confirmDone(posted.productId);
    } catch (e) {
      // 장터가 이미 받았다(200 ok) — 「안 올라갔어요」라고 쓰지 않는다. 잠시 뒤 스스로 다시 확인한다.
      if (e instanceof SongSellError && e.accepted) {
        say(t(SAY.accepted), "ss-working");
        if (rechecks < 6) { rechecks++; recheckTimer = window.setTimeout(() => { if (acceptedOnly() && !busy) void goPress(); }, 20_000); }
        return;
      }
      const msg = e instanceof SongSellError ? e.message : /잠겨/.test(String((e as Error)?.message ?? e)) ? "앱 잠금을 풀고 다시 눌러 주세요." : "도장을 찍지 못했어요. 다시 눌러 주세요.";
      // 서명·보관·등록이 이미 끝났으면 그렇다고 적는다(「도장 전」이 아니다). 다시 누르면 같은 문서를 다시 올린다.
      if (e instanceof SongSellError && e.sent) say(t(msg), "ss-working");   // 보냈는데 답이 없다 — 「안 올라갔어요」라고 단정하지 않는다
      else if (signed()) say(`${t("서명과 보관은 끝났어요. 장터에는 아직 안 올라갔어요.")} ${t(msg)}`, "ss-bad");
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
    busy = true; paint(); say(t("장터에 있는지 확인하는 중"), "ss-working");
    let r: DiscardResult = "unknown";
    try { r = await session.discard(); } catch { r = "unknown"; }
    busy = false;
    if (r === "conflict") { say(t(SAY.conflict), "ss-bad"); paint(); return; }
    if (r === "recent") { say(t("방금 장터에 보낸 판이라 몇 분 동안은 지우지 않아요. 「장터 확인 다시 하기」를 먼저 눌러 주세요."), "ss-working"); paint(); return; }
    if (r === "removed") { resetDraft(true); say(t("올리지 않은 문서를 이 컴퓨터 목록에서 뺐어요. 처음부터 다시 할 수 있어요.")); }
    else if (r === "published") { say(t("이 곡은 장터가 이미 받았어요. 「장터 확인 다시 하기」를 눌러 주세요."), "ss-working"); paint(); }
    else { say(t("장터에 있는지 확인하지 못해서 그대로 두었어요. 인터넷을 확인하고 다시 눌러 주세요."), "ss-bad"); paint(); }
  };
  $("ss-next").onclick = () => { if (!busy) resetDraft(); };

  /* 팔리면 어떻게 보낼까요 — 지금 상태(auto_deliver_state.on)를 한 줄로만 보인다. 여기서는 켜거나 끄지 않는다(바꾸는 곳은 「자고 있어도 팔기」 칸 하나). */
  async function paintAuto() {
    try { autoOn = !!(await deps.invoke<{ on?: boolean }>("auto_deliver_state"))?.on; } catch { autoOn = null; }
    $("ss-auto-now").textContent = autoOn === null ? t("지금 보내는 방식을 읽지 못했어요.") : autoOn ? t("지금: 자동으로 보내기") : t("지금: 내가 보고 보내기");
    $("ss-auto-note").textContent = autoOn ? t("결제가 확인되면 이 컴퓨터가 바로 보내요. 꺼져 있으면 산 사람이 기다려요.") : t("팔리면 알림, 내가 눌러야 산 사람이 받아요");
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
        const product = readDeskProducts(st?.products ?? []).get(req.productId);
        if (!product) { show(t("이 컴퓨터에서 올린 곡의 요청이 아니에요.")); return; }
        const kr = await deps.invoke<{ hex?: string | null }>("lock_secret_get", { name: productKeyName(req.productId) });
        if (!kr?.hex) { show(t("이 곡의 잠금 정보가 이 컴퓨터에 없어요.")); return; }
        const key = Uint8Array.from(kr.hex.match(/../g) ?? [], h => parseInt(h, 16));
        let tx: LockTx | null = null;
        try {
          const r = await deps.invoke<{ txid: string; confirmations: number; blockHeight: number | null; inputAddresses: string[]; outputs: Array<{ atoms: string; scriptHex: string }> }>("lock_tx_info", { txid: req.request.txid });
          tx = r?.txid === req.request.txid ? { txid: r.txid, confirmations: Number(r.confirmations) || 0, blockHeight: r.blockHeight ?? null, inputAddresses: r.inputAddresses ?? [], outputs: r.outputs ?? [] } : null;
        } catch { tx = null; }
        let r: ReturnType<typeof manualDeliverQueue>;
        try { r = manualDeliverQueue({ queue: readAutoQueue(st?.queue ?? null), requestText: text, product, key, tx, nowMs: deps.now?.() ?? Date.now() }); }
        finally { key.fill(0); }
        if (!r.id) { show(t("기다리는 요청이 너무 많아요. 잠시 뒤 다시 눌러 주세요.")); return; }
        await deps.invoke("auto_deliver_store", { queue: JSON.stringify(r.queue) });   // 장부·열쇠 글을 먼저 적는다(화면이 바뀌었어도 적는 것은 맞다)
        if (r.grant) {
          if (inboxId) await deps.invoke("auto_deliver_inbox_drop", { ids: [inboxId] }).catch(() => undefined);
          if (!show(t("보냈어요. 산 사람이 판매자 문에서 받아요. 직접 전하려면 아래 글을 보내 주세요."), true)) return;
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
  async function copyOut(outEl: HTMLTextAreaElement, btn: HTMLButtonElement) {
    let ok = false;
    try { await (deps.clipboard ?? ((s: string) => navigator.clipboard.writeText(s)))(outEl.value); ok = true; }
    catch { try { outEl.select(); ok = document.execCommand("copy"); } catch { ok = false; } }
    btn.textContent = ok ? t("복사했어요") : t("복사하지 못했어요");
    window.setTimeout(() => { if (btn.isConnected) btn.textContent = t("글 복사"); }, 1800);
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
        + `<p class="ss-say${sent ? " ss-ok" : ""}" role="status">${sent ? esc(t("보냈어요. 산 사람이 판매자 문에서 받아요. 직접 전하려면 아래 글을 보내 주세요.")) : ""}</p>`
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
  $("ss-peek").onclick = () => {
    const c = $("ss-confirm"), open = !c.classList.contains("ss-peeking");
    c.classList.toggle("ss-peeking", open); $("ss-peek").setAttribute("aria-expanded", String(open));
    $("ss-peek").textContent = open ? t("내용 접기") : t("내용 보기");
  };

  paint();
  void paintInbox();
  return {
    /** 화면에 다시 들어올 때 — 설정 칸에서 자동 보내기를 바꾸고 돌아와도 실제 상태로 다시 그린다. */
    enter() { paint(); void paintInbox(); if (!$("ss-delivery").hidden) void paintAuto(); },
    dropPaths,
    /** 시험용: 지금 상태. */
    state: () => ({ done, busy, hasSong: !!song, signed: signed() }),
  };
}
