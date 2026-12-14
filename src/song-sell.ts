/*
 * 데스크탑 곡 팔기 화면(2026-12-14) — 「내 상품 올리기」 안 입구 「곡 올려 팔기」에서만 연다(스위치 src/song-sell-flag.ts).
 * 흐름·규칙은 src/song-sell-core.ts(지갑 core 그대로). 이 파일은 화면과 Rust 연결 자리만 가진다.
 *
 * 화면 약속(승인 시안 12판 #frame-7):
 *   · 곡을 놓으면 작품 카드(표지·제목·값·파일 이름·이 컴퓨터에서 듣기·짧은 소개). 「원본 보관 · 서명」 줄.
 *   · 권리 확인 하나(안 켜면 도장 단추가 잠기고 서명은 불리지 않는다) → 「잠금 풀고 도장 찍기」.
 *   · 그동안은 「도장 찍는 중」. 올리기와 다시 읽기가 **둘 다** 끝나고 도장이 내려앉은 뒤(약 900ms)에만 「도장 완료 · 장터에 올라감」과 알림.
 *   · 그다음 「팔리면 어떻게 보낼까요」(기본 「내가 보고 보내기」). 자동 보내기는 여기서 켜지 않는다 — 지금 상태만 보이고 기존 설정 칸으로 안내한다.
 *   · 움직임 줄이기: 큰 도장 없이 제목 옆 작은 인장만.
 * style="…" 속성은 쓰지 않는다(CSP) — 모양은 song-sell.css.
 */
import "./song-sell.css";
import { copyHtml, t, tf } from "./i18n";
import {
  DAY_CHOICES, DEFAULT_DAYS, INTRO_MAX, TITLE_MAX, SongSellError, atomsText, handDeliver, priceAtoms, productKeyName, songProblems, songSellSession, unsignedZeroFee,
  type SongFile, type SongSellPorts,
} from "./song-sell-core";
import { readDeskProducts, type DeskProduct } from "../core/creator/auto-deliver-product";
import { decodeProductLockRequest } from "../core/creator/product-lock";
import { base64Encode, sha256Hex } from "../core/creator/bytes";
import type { StoreKeyPort } from "./device-connect";
import type { LedgerEntry, LockLedger, LockTx } from "../core/creator/lock";

export type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
const RVN_ADDRESS = /^R[1-9A-HJ-NP-Za-km-z]{25,34}$/;
const CHUNK = 32 * 1024;

/* ── Rust 연결(포트) ──────────────────────────────────────────── */
export function tauriSongSellPorts(invoke: Invoke, storeKey: StoreKeyPort, opt: { sleep?: (ms: number) => Promise<void>; pollMs?: number; maxWaitMs?: number } = {}): SongSellPorts {
  const sleep = opt.sleep ?? (ms => new Promise<void>(r => setTimeout(r, ms)));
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
    fee: async () => unsignedZeroFee(),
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
    publish: async doc => { const r = await invoke<{ status?: number; body?: unknown }>("song_sell_publish", { doc }); return { status: Number(r?.status) || 0, body: r?.body ?? null }; },
    readback: async hash => {
      const r = await invoke<{ productId?: string; tipHash?: string }>("song_sell_readback", { hash });
      return r?.productId && r?.tipHash ? { productId: r.productId, tipHash: r.tipHash } : null;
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
  /** 기존 「자고 있어도 팔기」 칸(#ad-card)으로 데려간다. 켜지는 않는다. */
  openAutoSetting: () => void;
  reducedMotion?: () => boolean;
  storage?: Storage | null;
  now?: () => number;
};

const esc = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const MIME_BY_EXT: Record<string, string> = { wav: "audio/wav", flac: "audio/flac", mp3: "audio/mpeg", m4a: "audio/mp4", ogg: "audio/ogg", opus: "audio/ogg", aiff: "audio/aiff", aif: "audio/aiff" };
const dayLabel = (n: number) => (n % 365 === 0 ? tf("{0}년", n / 365) : tf("{0}일", n));
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const PREVIEW_SECONDS = 30;

const sealSvg = (gid: string) => `<svg viewBox="0 0 64 64" aria-hidden="true"><defs><radialGradient id="${gid}" cx="38%" cy="32%" r="70%"><stop offset="0" stop-color="#f6dc9c"/><stop offset=".55" stop-color="#c9973f"/><stop offset="1" stop-color="#7d5a1f"/></radialGradient></defs>
<path d="M32 2l5 4 6-1 3 5 6 2v6l4 5-3 5 1 6-5 3-2 6h-6l-5 4-5-3-6 1-3-5-6-2v-6l-4-5 3-5-1-6 5-3 2-6h6z" fill="url(#${gid})" stroke="#5c4112" stroke-width="1"/>
<circle cx="32" cy="32" r="17" fill="none" stroke="#5c4112" stroke-width="1.4" opacity=".7"/><path d="M32 20l9 8-4 14h-10l-4-14z" fill="#5c4112" opacity=".75"/></svg>`;
const SEAL_OUTLINE = `<svg viewBox="0 0 64 64" aria-hidden="true"><path d="M32 2l5 4 6-1 3 5 6 2v6l4 5-3 5 1 6-5 3-2 6h-6l-5 4-5-3-6 1-3-5-6-2v-6l-4-5 3-5-1-6 5-3 2-6h6z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-dasharray="3 3"/></svg>`;
const DISC = `<svg viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="30" fill="#0f1013"/><circle cx="32" cy="32" r="22" fill="none" stroke="#2a2c33"/><circle cx="32" cy="32" r="15" fill="none" stroke="#2a2c33"/><circle cx="32" cy="32" r="8" fill="#c9973f"/><circle cx="32" cy="32" r="2" fill="#0f1013"/></svg>`;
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
        <span class="ss-drop-sub">${copyHtml("WAV · FLAC · MP3 · M4A · 놓으면 바로 알아봐요")}</span>
        <span class="ss-btn ss-ghost">${copyHtml("파일 고르기")}</span>
        <input type="file" id="ss-file" accept="audio/*,.wav,.flac,.mp3,.m4a" />
      </label>
      <div class="ss-filled" id="ss-filled" hidden>
        <div class="ss-meta-row">
          <div class="ss-cover">${DISC}</div>
          <div class="ss-meta">
            <input class="ss-title" id="ss-title" type="text" maxlength="${TITLE_MAX}" aria-label="${esc(t("곡 제목"))}" placeholder="${esc(t("곡 제목"))}" />
            <div class="ss-price"><input id="ss-price" type="text" inputmode="decimal" aria-label="${esc(t("판매가"))}" placeholder="5" /><span>RVN</span></div>
            <div class="ss-file-name mono" id="ss-file-name"></div>
          </div>
        </div>
        <div class="ss-player">
          <button type="button" class="ss-play" id="ss-play" aria-label="${esc(t("이 컴퓨터에서 듣기"))}" aria-pressed="false">${PLAY}</button>
          <div class="ss-wave" id="ss-wave" aria-hidden="true"></div>
          <span class="ss-time mono" id="ss-time">0:00 / 0:30</span>
        </div>
        <p class="ss-note">${copyHtml("듣기는 이 컴퓨터 안에서만 해요. 미리듣기 파일은 올리지 않아요.")}</p>
        <textarea class="ss-intro" id="ss-intro" maxlength="${INTRO_MAX}" rows="2" aria-label="${esc(t("짧은 소개(선택)"))}" placeholder="${esc(t("짧은 소개(선택)"))}"></textarea>
        <div class="ss-days" role="radiogroup" aria-label="${esc(t("산 뒤 다시 받기 기간"))}">
          <span class="ss-days-label">${copyHtml("산 뒤 다시 받기")}</span>
          ${DAY_CHOICES.map(n => `<button type="button" class="ss-chip" role="radio" data-days="${n}" aria-checked="${n === DEFAULT_DAYS}">${esc(dayLabel(n))}</button>`).join("")}
        </div>
        <button type="button" class="ss-btn ss-ghost ss-swap" id="ss-swap">${copyHtml("다른 파일로")}</button>
      </div>
      <div class="ss-storage">
        <div class="ss-storage-head"><span>${copyHtml("원본 보관 · 서명")}</span><span class="ss-badge" id="ss-storage-badge">${copyHtml("도장 전")}</span></div>
        <p class="ss-storage-sub">${copyHtml("잠근 곡과 상품 문서를 이 컴퓨터에 둬요 · 회사 서버가 아니에요")}</p>
        <p class="ss-storage-sub">${copyHtml("이 컴퓨터가 켜져 있는 동안 받아 갈 수 있어요")}</p>
      </div>
    </section>
    <div class="ss-right" id="ss-right">
      <section class="ss-delivery" id="ss-delivery" hidden aria-label="${esc(t("팔리면 어떻게 보낼까요"))}">
        <div class="ss-head"><span class="ss-head-title">${copyHtml("팔리면 어떻게 보낼까요")}</span><span class="ss-pill ss-mint">${copyHtml("장터에 올라감")}</span></div>
        <div class="ss-radios" role="radiogroup">
          <button type="button" class="ss-radio" id="ss-mode-manual" role="radio" aria-checked="true"><span class="ss-dot"></span><span><strong>${copyHtml("내가 보고 보내기")} <em>${copyHtml("(기본)")}</em></strong><span>${copyHtml("팔리면 알림, 내가 눌러야 산 사람이 받아요")}</span></span></button>
          <button type="button" class="ss-radio" id="ss-mode-auto" role="radio" aria-checked="false"><span class="ss-dot"></span><span><strong>${copyHtml("자동으로 보내기")}</strong><span>${copyHtml("이 컴퓨터가 켜져 있고 잠금이 풀려 있는 동안만 바로, 꺼져 있으면 산 사람이 기다려요")}</span></span></button>
        </div>
        <p class="ss-auto-now" id="ss-auto-now" role="status"></p>
        <p class="ss-auto-go" id="ss-auto-go" hidden><span>${copyHtml("자동으로 보내려면 「자고 있어도 팔기」 칸에서 직접 켜 주세요.")}</span> <button type="button" class="ss-btn ss-ghost" id="ss-auto-open">${copyHtml("설정 칸으로 가기")}</button></p>
        <details class="ss-hand" id="ss-hand">
          <summary>${copyHtml("받은 구매 요청 직접 보내기")}</summary>
          <p class="ss-note">${copyHtml("산 사람이 보낸 요청 글을 붙여 넣으면, 결제를 확인한 뒤 전곡을 여는 글을 만들어요.")}</p>
          <textarea id="ss-hand-in" rows="3" aria-label="${esc(t("구매 요청 글"))}"></textarea>
          <button type="button" class="ss-btn" id="ss-hand-go">${copyHtml("결제 확인하고 보내기")}</button>
          <p class="ss-say" id="ss-hand-say" role="status"></p>
          <textarea id="ss-hand-out" rows="3" readonly hidden aria-label="${esc(t("산 사람에게 보낼 글"))}"></textarea>
        </details>
      </section>
      <section class="ss-confirm" id="ss-confirm" aria-label="${esc(t("확인하고 도장 찍기"))}">
        <div class="ss-stamp-layer" id="ss-stamp" aria-hidden="true"><div class="ss-ring"></div><div class="ss-wax">${sealSvg("ss-brass-big")}</div></div>
        <div class="ss-confirm-head">
          <span class="ss-head-seal" id="ss-head-seal">${SEAL_OUTLINE}</span>
          <div><div class="ss-confirm-title" id="ss-confirm-title">${copyHtml("내 컴퓨터에서 확인하고 도장 찍기")}</div>
          <div class="ss-confirm-sub" id="ss-confirm-sub">${copyHtml("가게 서명으로 바로 올라가요")}</div></div>
        </div>
        <dl class="ss-sum" id="ss-sum">
          <div><dt>${copyHtml("품목")}</dt><dd id="ss-sum-item">—</dd></div>
          <div><dt>${copyHtml("판매가")}</dt><dd class="mono" id="ss-sum-price">—</dd></div>
          <div><dt>${copyHtml("산 뒤 다시 받기")}</dt><dd id="ss-sum-days">—</dd></div>
        </dl>
        <label class="ss-rights"><input type="checkbox" id="ss-rights" /> <span>${copyHtml("이 노래는 내가 만들었거나 팔 권리가 있어요")}</span></label>
        <button type="button" class="ss-btn ss-stamp-btn" id="ss-go" disabled>${copyHtml("잠금 풀고 도장 찍기")}</button>
        <p class="ss-say" id="ss-say" role="status" aria-live="polite"></p>
        <ul class="ss-problems" id="ss-problems"></ul>
      </section>
    </div>
  </div>
  <div class="ss-toast" id="ss-toast" role="status" aria-live="polite" hidden><span class="ss-toast-dot"></span><span>${copyHtml("장터에 올렸어요 · 팔리면 어떻게 보낼지 위에서 골라 주세요")}</span></div>
`;

export function mountSongSell(host: HTMLElement, deps: SongSellScreenDeps) {
  host.classList.add("ss-page");
  host.innerHTML = MARKUP;
  const $ = <T extends HTMLElement = HTMLElement>(id: string) => host.querySelector<T>(`#${id}`)!;
  const session = songSellSession(deps.ports, { enabled: deps.enabled });
  const reduced = () => deps.reducedMotion?.() ?? (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches);
  let song: SongFile | null = null, days = DEFAULT_DAYS, busy = false, done = false, audio: HTMLAudioElement | null = null, url = "", seconds = 0;

  const say = (text: string, cls = "") => { const e = $("ss-say"); e.textContent = text; e.className = `ss-say ${cls}`; };
  const fieldsInput = () => ({ title: $<HTMLInputElement>("ss-title").value, priceText: $<HTMLInputElement>("ss-price").value, downloadDays: days, intro: $<HTMLTextAreaElement>("ss-intro").value, song, rights: $<HTMLInputElement>("ss-rights").checked });

  function paint() {
    const i = fieldsInput();
    const atoms = priceAtoms(i.priceText);
    $("ss-sum-item").textContent = i.title.trim() ? `${i.title.trim()} (${t("곡")})` : "—";
    $("ss-sum-price").textContent = atoms ? `${atomsText(atoms)} RVN` : "—";
    $("ss-sum-days").textContent = dayLabel(days);
    const problems = song ? songProblems(song, true, days) : [];
    if (song && !i.title.trim()) problems.push("제목을 적어 주세요.");
    if (song && !atoms) problems.push("가격을 숫자로 적어 주세요. 예: 12.5");
    $("ss-problems").innerHTML = problems.map(p => `<li>${esc(t(p))}</li>`).join("");
    // 권리 확인이 꺼져 있으면 단추는 잠긴다(서명은 불리지 않는다).
    $<HTMLButtonElement>("ss-go").disabled = !deps.enabled || busy || done || !song || !i.rights || problems.length > 0;
    $("ss-state-pill").textContent = done ? t("도장 완료") : song ? t("도장 대기") : t("파일 놓기 대기");
  }

  function stopAudio() { audio?.pause(); $("ss-play").innerHTML = PLAY; $("ss-play").setAttribute("aria-pressed", "false"); }
  async function waveOf(bytes: Uint8Array) {
    const bars = 36, wave = $("ss-wave");
    let peaks: number[] = Array.from({ length: bars }, () => 0.15);
    try {
      const Ctx = (globalThis as unknown as { AudioContext?: new () => AudioContext }).AudioContext;
      if (Ctx && bytes.length <= 80 * 1024 * 1024) {
        const ctx = new Ctx();
        try {
          const buf = await ctx.decodeAudioData(bytes.slice().buffer as ArrayBuffer);
          seconds = buf.duration;
          const ch = buf.getChannelData(0), span = Math.max(1, Math.floor(Math.min(ch.length, buf.sampleRate * PREVIEW_SECONDS) / bars));
          peaks = Array.from({ length: bars }, (_, b) => { let m = 0; for (let k = b * span; k < (b + 1) * span && k < ch.length; k += 16) m = Math.max(m, Math.abs(ch[k])); return Math.min(1, 0.12 + m); });
        } finally { void ctx.close?.(); }
      }
    } catch { /* 읽지 못하는 형식은 납작한 막대 */ }
    wave.innerHTML = peaks.map(p => `<i data-h="${Math.round(p * 10)}"></i>`).join("");
    $("ss-time").textContent = `0:00 / ${mmss(Math.min(PREVIEW_SECONDS, seconds || PREVIEW_SECONDS))}`;
  }

  async function takeFile(f: File) {
    if (busy || done) return;
    const ext = /\.([a-z0-9]{1,5})$/i.exec(f.name)?.[1]?.toLowerCase() ?? "";
    const bytes = new Uint8Array(await f.arrayBuffer());
    const next: SongFile = { name: f.name, mime: f.type || MIME_BY_EXT[ext] || "", bytes };
    const bad = songProblems(next, true, days);
    if (bad.length) { say(t(bad[0]), "ss-bad"); return; }     // 곡이 아니면 앞의 곡을 그대로 둔다
    stopAudio(); if (url) URL.revokeObjectURL(url);
    song = next; session.reset(); seconds = 0;
    url = URL.createObjectURL(new Blob([bytes.slice().buffer as ArrayBuffer], { type: next.mime }));
    audio = new Audio(url);
    audio.ontimeupdate = () => { if (!audio) return; if (audio.currentTime >= PREVIEW_SECONDS) { audio.pause(); audio.currentTime = 0; stopAudio(); } $("ss-time").textContent = `${mmss(audio.currentTime)} / ${mmss(Math.min(PREVIEW_SECONDS, seconds || PREVIEW_SECONDS))}`; };
    audio.onended = () => stopAudio();
    $("ss-drop").hidden = true; $("ss-filled").hidden = false;
    $("ss-file-name").textContent = f.name;
    const title = $<HTMLInputElement>("ss-title");
    if (!title.value.trim()) title.value = f.name.replace(/\.[^.]+$/, "").replace(/[_]+/g, " ").slice(0, TITLE_MAX);
    say("");
    void waveOf(bytes);
    paint();
  }

  /* 놓기 · 고르기 */
  $<HTMLInputElement>("ss-file").onchange = e => { const f = (e.target as HTMLInputElement).files?.[0]; if (f) void takeFile(f); };
  host.addEventListener("dragover", e => { e.preventDefault(); host.classList.add("ss-dragging"); });
  host.addEventListener("dragleave", () => host.classList.remove("ss-dragging"));
  host.addEventListener("drop", e => { e.preventDefault(); host.classList.remove("ss-dragging"); const f = e.dataTransfer?.files?.[0]; if (f) void takeFile(f); });
  $("ss-swap").onclick = () => { if (busy || done) return; $<HTMLInputElement>("ss-file").value = ""; $<HTMLInputElement>("ss-file").click(); };
  $("ss-play").onclick = () => {
    if (!audio) return;
    if (audio.paused) { void audio.play().then(() => { $("ss-play").innerHTML = PAUSE; $("ss-play").setAttribute("aria-pressed", "true"); }).catch(() => say(t("이 컴퓨터에서 이 형식을 재생하지 못했어요."), "ss-bad")); }
    else stopAudio();
  };
  for (const chip of host.querySelectorAll<HTMLButtonElement>(".ss-chip")) chip.onclick = () => {
    if (busy || done) return;
    days = Number(chip.dataset.days) || DEFAULT_DAYS;
    host.querySelectorAll<HTMLButtonElement>(".ss-chip").forEach(c => c.setAttribute("aria-checked", String(c === chip)));
    paint();
  };
  for (const id of ["ss-title", "ss-price", "ss-intro", "ss-rights"]) $(id).addEventListener("input", paint), $(id).addEventListener("change", paint);

  /* 도장 */
  function stampMotion(): Promise<void> {
    const confirm = $("ss-confirm");
    if (reduced()) return Promise.resolve();
    // 도장이 내려앉은 뒤 제목 옆 인장 자리로 줄어들 거리(CSSOM — CSP 가 막지 않는다).
    const c = confirm.getBoundingClientRect(), seal = $("ss-head-seal").getBoundingClientRect();
    if (c.width) {
      confirm.style.setProperty("--ss-dock-x", `${Math.round(seal.left + seal.width / 2 - (c.left + c.width / 2))}px`);
      confirm.style.setProperty("--ss-dock-y", `${Math.round(seal.top + seal.height / 2 - (c.top + c.height * 0.44))}px`);
    }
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
  function showDone(productId: string) {
    done = true;
    $("ss-head-seal").innerHTML = sealSvg("ss-brass-head"); $("ss-head-seal").classList.add("ss-sealed");
    $("ss-confirm").classList.add("ss-collapsed");
    $("ss-confirm-title").textContent = t("도장 완료 · 장터에 올라감");
    $("ss-confirm-sub").textContent = tf("내 서명으로 올라감 · {0}", `${productId.slice(0, 6)}…${productId.slice(-4)}`);
    $("ss-storage-badge").textContent = t("원본 보관 완료"); $("ss-storage-badge").classList.add("ss-ok");
    $("ss-delivery").hidden = false;
    say("");
    const toast = $("ss-toast"); toast.hidden = false;
    setTimeout(() => { toast.hidden = true; }, 6000);
    void paintAuto();
    paint();
  }
  $("ss-go").onclick = async () => {
    if (busy || done) return;
    const input = fieldsInput();
    if (!input.rights) { paint(); return; }       // 권리 확인 없이는 아무것도 부르지 않는다
    busy = true; paint();
    say(t("도장 찍는 중"), "ss-working");
    try {
      if (!(await deps.ensureUnlocked(t("곡에 도장을 찍으려면 지갑을 열어야 해요.")))) { say(t("도장을 찍지 않았어요. 아무것도 올라가지 않았어요."), "ss-bad"); return; }
      const posted = await session.post(input);
      const landed = stampMotion();
      await landed;
      showDone(posted.productId);
    } catch (e) {
      const msg = e instanceof SongSellError ? e.message : /잠겨/.test(String((e as Error)?.message ?? e)) ? "앱 잠금을 풀고 다시 눌러 주세요." : "도장을 찍지 못했어요. 다시 눌러 주세요.";
      say(t(msg), "ss-bad");
    } finally { busy = false; paint(); }
  };

  /* 팔리면 어떻게 보낼까요 — 고르는 것은 이 화면의 안내뿐. 자동 보내기 스위치(is_on)는 바꾸지 않는다. */
  async function paintAuto() {
    let on: boolean | null = null;
    try { on = !!(await deps.invoke<{ on?: boolean }>("auto_deliver_state"))?.on; } catch { on = null; }
    $("ss-auto-now").textContent = on === null ? "" : on ? t("지금 자동으로 보내기가 켜져 있어요.") : t("지금은 내가 보고 보내기예요. 자동으로 보내기는 꺼져 있어요.");
  }
  const pick = (auto: boolean) => {
    $("ss-mode-manual").setAttribute("aria-checked", String(!auto)); $("ss-mode-auto").setAttribute("aria-checked", String(auto));
    $("ss-auto-go").hidden = !auto;
  };
  $("ss-mode-manual").onclick = () => pick(false);
  $("ss-mode-auto").onclick = () => pick(true);
  $("ss-auto-open").onclick = () => deps.openAutoSetting();

  /* 받은 구매 요청 직접 보내기 — 판매 창구 자동 판정과 같은 규칙(handDeliver). */
  const ledgerKey = "rv-song-sell-ledger-v1";
  const ledger = (): LockLedger & { add(e: LedgerEntry): void } => {
    const store = deps.storage === undefined ? (() => { try { return localStorage; } catch { return null; } })() : deps.storage;
    const read = (): LedgerEntry[] => { try { const a = JSON.parse(store?.getItem(ledgerKey) ?? "[]"); return Array.isArray(a) ? a : []; } catch { return []; } };
    return { list: (asset, txid) => read().filter(e => e.asset === asset && e.txid === txid), add(e) { try { store?.setItem(ledgerKey, JSON.stringify([...read(), e].slice(-2000))); } catch { /* 다음에 다시 */ } } };
  };
  $("ss-hand-go").onclick = async () => {
    const text = $<HTMLTextAreaElement>("ss-hand-in").value.trim(), out = $<HTMLTextAreaElement>("ss-hand-out"), hs = $("ss-hand-say");
    out.hidden = true; out.value = "";
    const req = decodeProductLockRequest(text);
    if (!req) { hs.textContent = t("구매 요청 글이 아니에요. 받은 글 전체를 붙여 넣어 주세요."); return; }
    try {
      const st = await deps.invoke<{ products?: DeskProduct[] }>("auto_deliver_state");
      const product = readDeskProducts(st?.products ?? []).get(req.productId);
      if (!product) { hs.textContent = t("이 컴퓨터에서 올린 곡의 요청이 아니에요."); return; }
      const kr = await deps.invoke<{ hex?: string | null }>("lock_secret_get", { name: productKeyName(req.productId) });
      if (!kr?.hex) { hs.textContent = t("이 곡의 잠금 정보가 이 컴퓨터에 없어요."); return; }
      const key = Uint8Array.from(kr.hex.match(/../g) ?? [], h => parseInt(h, 16));
      let tx: LockTx | null = null;
      try {
        const r = await deps.invoke<{ txid: string; confirmations: number; blockHeight: number | null; inputAddresses: string[]; outputs: Array<{ atoms: string; scriptHex: string }> }>("lock_tx_info", { txid: req.request.txid });
        tx = r?.txid === req.request.txid ? { txid: r.txid, confirmations: Number(r.confirmations) || 0, blockHeight: r.blockHeight ?? null, inputAddresses: r.inputAddresses ?? [], outputs: r.outputs ?? [] } : null;
      } catch { tx = null; }
      const L = ledger();
      const g = handDeliver({ requestText: text, product, key, tx, ledger: L, now: Math.floor((deps.now?.() ?? Date.now()) / 1000) });
      key.fill(0);
      if (!g.ok) { hs.textContent = g.wait ? t("아직 결제가 확인되지 않았어요. 조금 뒤 다시 눌러 주세요.") : t("이 결제로는 보낼 수 없어요. 결제 금액과 이용료를 확인해 주세요."); return; }
      L.add(g.entry);
      out.value = g.grant; out.hidden = false;
      hs.textContent = t("산 사람에게 아래 글을 보내 주세요. 이 글로 전곡을 열 수 있어요.");
    } catch { hs.textContent = t("확인하지 못했어요. 다시 눌러 주세요."); }
  };

  paint();
  return {
    enter() { paint(); },
    /** 시험용: 지금 상태. */
    state: () => ({ done, busy, hasSong: !!song }),
  };
}
