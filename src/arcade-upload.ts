/*
 * 「게임 올리기」 화면 — 장터 「바로 해 보는 게임」의 판매자 쪽. (2026-11-13, 대표 승인)
 *
 * 순서: ① 게임 폴더 고르기(이 컴퓨터 대화상자 — 러스트가 고른 폴더만 기억) → ② 검사(문서 한도·공유 사이트 게임 CSP·파일 4MB)
 *   → ③ 적기(가게·이름·장르·값·받는 주소·시작 파일) → ④ 확인 칸(소각 RVN·공개 IPFS·되돌릴 수 없음 — 「읽었어요」 표시해야 단추가 켜진다)
 *   → ⑤ 사람이 「올리기」를 누르면: 폴더 붙잡기 → 문서 서명(노드 signmessage = sign_message · attachArcadeSignature 로 다시 확인)
 *     → 문서 붙잡기(ipfs_add_file) → 자산 발행(issue_asset, 고유 RVLT/<가게>#<꼬리표>) 또는 재발행(reissue, RVLT/<가게>/<상품>, 수량 0 · 문서만 바꿈).
 *   → 다 되면 장터 목록(arcade-catalog 길)을 새로 읽는다.
 * 🔴 공개(IPFS)·소각(체인)은 ④ 를 지난 뒤에만. 그만두면 아무것도 나가지 않는다. 「보냈는지 모름」(SENT_UNKNOWN)이면 다시 올리는 단추를 살리지 않는다.
 * 🔴 판매자가 적은 글(제목·설명)은 번역하지 않는다(translate="no").
 *
 * 11-13 대표 승인 「누구나 0 RVN」: 첫 칸 = 「일반 판매자로 올리기」 — 체인 자산·소각 없음. 폴더·문서는 IPFS, 알림 쪽지(kind 31405)는 공개 릴레이
 *   (길 = arcade-open.ts runOpenUpload). RVLT/<가게> 주인 표가 있으면 그 아래로 올려 「확인 판매자」가 된다(아래 옛 길 그대로).
 *   내가 올린 일반 판매자 게임은 같은 화면에서 「고치기」(더 높은 판) · 「내리기」(내림 쪽지).
 */
import { t, tf, copyHtml, setCopyText } from "./i18n";
import { ARCADE_GENRES, ARCADE_GENRE_LABELS, arcadeDocHash, arcadeSigningMessage, attachArcadeSignature, encodeArcadeProduct, type ArcadeGenre } from "../core/creator/arcade-product";
import {
  PLACEHOLDER_CID, atomsOfRvnText, buildBody, checkFolder, entryCandidates, idFromTag, scanOf, sellerPlaces, suggestTag, targetName,
  type FolderScan, type Target,
} from "./arcade-upload-rules";
import type { ArcadeProduct } from "./arcade-model";
import { publishListing, runOpenUpload, type OpenStep } from "./arcade-open";
import type { PhoneMeta } from "./arcade-phone-upload";
import { mountMaker } from "./arcade-maker";
import { itemsConfirmRow, mountItemsEditor } from "./arcade-items-editor";
import { payoutDefault, payoutLabel, shortAddr, type Payout } from "./money-places";
import { goReady, previewUrl } from "./mcp-local-rules";

type Invoke = <T = any>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
export interface UploadDeps { invoke: Invoke; ensureUnlocked: (why: string) => Promise<boolean>; errText: (e: unknown) => string }

const SELLER_KEY = "rv-arcade-seller";
function esc(s: unknown): string {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
}
const isSentUnknown = (e: unknown) => /SENT_UNKNOWN/.test(String(e));
/** 확인 칸의 「첫 판」 줄(유료 게임만). */
const firstFreeRow = (priceSats: string, on: boolean) => priceSats === "0" ? "" :
  `<div class="kv"><b>${copyHtml("첫 판")}</b><span>${copyHtml(on ? "무료 (사는 사람이 먼저 한 판 해 봐요)" : "유료 (처음부터 한 판 값)")}</span></div>`;
const fmtSize = (n: number) => n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;

/** 폰에서 보낸 게임(가게 이름으로 올리기) — 받은 폴더·글을 채워 연다. 확인 칸·소각은 이 화면 그대로(사람이 눌러야 나간다).
 *  12-09 fromAi = AI 연결(MCP)이 넣은 초안(src-tauri mcp_local.rs) — 「AI가 넣은 초안」 표시 · 미리보기를 실제로 열어야 · 「내가 만들었거나 팔 권리가 있어요」 체크해야 「올리기」가 켜진다. */
export type PhonePreset = { jobId: string; scan: unknown; meta: PhoneMeta; onPublished: (docCid: string) => void; fromAi?: boolean };
/** 「AI가 넣은 초안」 표시 그림(이모지 대신 SVG). */
const AI_SVG = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="7" width="14" height="12" rx="3"/><path d="M12 7V4M9 12h.01M15 12h.01M9.5 15.5h5M2.5 12v3M21.5 12v3"/></svg>`;

export function paintUpload(host: HTMLElement, deps: UploadDeps, o: { existing: readonly ArcadeProduct[]; onBack: () => void; onPublished: () => void; preset?: PhonePreset }) {
  let scan: FolderScan | null = null;
  let places = { shops: [] as string[], products: [] as string[] };
  let busy = false;
  let maker: ReturnType<typeof mountMaker> | null = null;
  const fromAi = o.preset?.fromAi === true;

  host.innerHTML =
    `<div class="ar-head"><button type="button" class="ghost ar-back" data-up-back="1">${copyHtml("장터로")}</button><h3>${copyHtml("게임 올리기")}</h3></div>` +
    `<div class="ar-up">` +
    `<p class="meta">${copyHtml("게임 폴더(index.html 이 든 폴더)를 고르면, 장터 「바로 해 보는 게임」에 올릴 수 있는지 먼저 살펴봐요. 확인하기 전에는 아무것도 공개되지 않아요.")}</p>` +
    `<div class="row"><button type="button" data-up-pick="1">${copyHtml("게임 폴더 고르기")}</button></div>` +
    `<div data-up-mine="1"></div>` +
    `<div data-up-ai="1"></div>` +
    `<div data-up-folder="1"></div><div data-up-form="1"></div><div data-up-step="1"></div>` +
    `<div data-up-keep="1"></div>` +
    `</div>`;
  const $ = <T extends HTMLElement>(sel: string) => host.querySelector<T>(sel)!;
  $("[data-up-back]").onclick = () => { if (!busy) o.onBack(); };
  // 내 게임 보관 — 게임은 내 컴퓨터에 산다(꺼져 있으면 손님이 못 한다는 말을 숨기지 않는다).
  void import("./arcade-keep").then(({ paintMineKeep }) => paintMineKeep($("[data-up-keep]"), deps.invoke, deps.errText));

  const savedSeller = () => { try { return localStorage.getItem(SELLER_KEY) || ""; } catch { return ""; } };
  /** 이 지갑이 올린 일반 판매자 게임(판매자 주소 = 이 화면이 기억한 판매 주소). */
  const myOpen = () => { const me = savedSeller(); return me ? o.existing.filter((p) => p.listing === "open" && p.doc.seller === me) : []; };
  paintMine();
  if (o.preset) {
    const pre = o.preset;
    // 받은 폴더를 「고른 폴더」로(러스트 arcade_phone_take) — 올리기에서 arcade_pin_folder 가 다시 재서 같을 때만 붙잡는다.
    void deps.invoke("arcade_phone_take", { id: pre.jobId }).then(() => {
      scan = scanOf(pre.scan);
      if (scan) { setCopyText($("[data-up-folder]"), () => t("폰에서 보낸 게임이에요.")); paintForm(); }
      if (scan && fromAi) paintAiNote(pre.jobId);
    }).catch((e) => { $("[data-up-folder]").innerHTML = `<p class="danger">${esc(deps.errText(e))}</p>`; });
  }
  /** 12-09 AI 초안 알림 — 무엇이 AI 가 적은 것이고 무엇이 앱이 잰 것인지 + 「초안 버리기」. */
  function paintAiNote(jobId: string) {
    const box = $("[data-up-ai]");
    box.innerHTML = `<div class="ar-ai-note"><p class="ar-ai-badge">${AI_SVG}<b>${copyHtml("AI가 넣은 초안")}</b></p>` +
      `<p class="meta">${copyHtml("이름·설명·장르·값은 AI가 적은 글이에요. 파일 수·크기·검사 결과는 이 앱이 파일에서 직접 잰 값이에요. 「올리기」를 누르기 전에는 아무것도 공개되지 않아요.")}</p>` +
      `<div class="row"><button type="button" class="ghost" data-up-ai-drop="1">${copyHtml("초안 버리기")}</button></div><p class="meta" data-up-ai-say="1" role="status"></p></div>`;
    box.querySelector<HTMLButtonElement>("[data-up-ai-drop]")!.onclick = async () => {
      if (busy) return;
      try { await deps.invoke("arcade_mcp_reject", { id: jobId }); o.onBack(); }
      catch (e) { box.querySelector<HTMLElement>("[data-up-ai-say]")!.textContent = deps.errText(e); }
    };
  }
  /** 12-09 확인 칸 한 틀 — 위: 게임 이름·한 판 값·소각(큰 요약) → 작은 줄(올리는 곳·받는 곳·앱이 잰 값) → 알림 한 덩이
   *  → (AI 초안) 미리보기 → 맨 아래 띠(체크 · 「올리기」·「그만두기」 · 왜 잠겼는지). 붙박지 않는다 — 안내와 받는 곳을 가리지 않게(12-17). */
  function confirmBox(c: { title: string; priceText: string; burn: string; burnNote?: string; rows: string; notes: string[] }): string {
    return `<div class="ar-confirm ar-cf" role="group">` +
      `<div class="ar-cf-head"><h4>${copyHtml("올리기 전에 확인해 주세요")}</h4>` +
      (fromAi ? `<span class="ar-ai-badge">${AI_SVG}<b>${copyHtml("AI가 넣은 초안")}</b></span>` : "") + `</div>` +
      `<div class="ar-cf-sum"><div class="ar-cf-title" translate="no">${esc(c.title)}</div>` +
      `<div class="ar-cf-big"><div><span>${copyHtml("한 판 값")}</span><b>${esc(c.priceText)}</b></div>` +
      `<div><span>${copyHtml("등록 비용")}</span><b>${c.burn}</b>${c.burnNote ? `<small>${c.burnNote}</small>` : ""}</div></div></div>` +
      `<div class="ar-cf-rows">${c.rows}${aiRowsHtml()}</div>` +
      `<div class="ar-cf-note">${c.notes.map((n) => `<div>${n}</div>`).join("")}</div>` +
      aiPreviewHtml() +
      `<div class="ar-cf-acts">` +
      `<label class="ar-agree"><input type="checkbox" data-up-agree="1" /> <span>${copyHtml(agreeText)}</span></label>` +
      `<div class="row"><button type="button" data-up-go="1" disabled>${copyHtml("올리기")}</button><button type="button" class="ghost" data-up-stop="1">${copyHtml("그만두기")}</button>` +
      `<span class="meta ar-cf-hint" data-up-hint="1"></span></div>` +
      `<p class="meta" data-up-say="1" role="status"></p></div></div>`;
  }
  /** 12-09 AI 초안: 앱이 파일에서 잰 값(작은 줄). 사람이 고른 폴더면 빈 글. */
  function aiRowsHtml(): string {
    if (!fromAi || !scan) return "";
    const total = scan.files.reduce((n, f) => n + f.size, 0);
    return `<div class="kv"><b>${copyHtml("파일")}</b><span>${esc(tf("파일 {0}개 · {1}", scan.files.length, fmtSize(total)))} · ${copyHtml("이 앱이 직접 잰 값")}</span></div>` +
      `<div class="kv"><b>${copyHtml("폴더 검사")}</b><span>${copyHtml("통과")}</span></div>`;
  }
  /** 12-09 AI 초안: 미리보기 칸(열어 봐야 「올리기」가 켜진다). */
  function aiPreviewHtml(): string {
    if (!fromAi) return "";
    return `<div class="ar-ai-pv"><div class="ar-ai-pvbar"><button type="button" data-up-pv="1">${copyHtml("미리보기 열기")}</button>` +
      `<p class="meta" data-up-pv-say="1" role="status">${copyHtml("미리보기를 열어 게임이 실제로 도는 것을 본 뒤에 올릴 수 있어요.")}</p></div><div data-up-pv-stage="1"></div></div>`;
  }
  const agreeText = "위 내용을 읽었고, 내가 만들었거나 팔 권리가 있어요.";
  /** 확인 칸 「올리기」 문 — 체크(+ AI 초안이면 미리보기를 실제로 연 뒤). 잠긴 동안은 왜 잠겼는지 한 줄. */
  function wireGate(go: HTMLButtonElement) {
    let previewed = false;
    const agree = $<HTMLInputElement>("[data-up-agree]"), hint = $("[data-up-hint]");
    const sync = () => {
      go.disabled = busy || !goReady({ agree: agree.checked, previewed, fromAi });
      const why = busy ? "" : fromAi && !previewed ? "미리보기를 먼저 열어 주세요." : !agree.checked ? "체크하면 「올리기」가 켜져요." : "";
      if (why) setCopyText(hint, () => t(why)); else hint.textContent = "";
    };
    agree.onchange = sync;
    sync();
    $("[data-up-step]").querySelector(".ar-cf")?.scrollIntoView({ block: "start", behavior: "smooth" });
    if (!fromAi) return;
    const pv = $<HTMLButtonElement>("[data-up-pv]"), pvSay = $("[data-up-pv-say]"), stage = $("[data-up-pv-stage]");
    pv.onclick = async () => {
      pv.disabled = true;
      try {
        const entry = $<HTMLSelectElement>("[data-up-entry]").value;
        // 러스트가 시작 파일이 미리보기 칸이 실제로 내줄 HTML 인지 먼저 본다(없으면 오류 → 문은 잠긴 채).
        const open = await deps.invoke<{ base?: unknown }>("arcade_preview_open", { entry });
        const url = previewUrl(open?.base, entry);
        if (!url) throw new Error(t("미리보기를 열지 못했어요."));
        const frame = document.createElement("iframe");
        // 남이 만든 코드 — 같은 출처 권한 없이(sandbox allow-scripts 만). 미리보기 칸은 127.0.0.1:8791 열쇠 길만 내준다.
        frame.setAttribute("sandbox", "allow-scripts");
        frame.setAttribute("referrerpolicy", "no-referrer");
        frame.setAttribute("allow", "");
        frame.setAttribute("title", t("미리보기"));
        frame.className = "ar-ai-frame";
        frame.onload = () => {
          previewed = true;
          setCopyText(pvSay, () => t("미리보기를 열었어요. 게임이 잘 도는지 확인해 주세요."));
          // 연 뒤에는 보조 단추 「미리보기 다시 열기」(꺼진 회색으로 두지 않는다).
          setCopyText(pv, () => t("미리보기 다시 열기")); pv.className = "ghost"; pv.disabled = false;
          sync();
        };
        stage.replaceChildren(frame);
        frame.src = url;
      } catch (e) { pvSay.textContent = deps.errText(e); pv.disabled = false; }
    };
  }
  function paintMine() {
    const box = $("[data-up-mine]"), mine = myOpen();
    if (!mine.length) { box.innerHTML = ""; return; }
    box.innerHTML = `<div class="ar-up-mine"><h4>${copyHtml("내가 올린 일반 판매자 게임")}</h4><ul>` +
      mine.map((p) => `<li><span translate="no">${esc(p.title)}</span> <span class="meta">${esc(tf("{0}판", p.doc.version))}</span>` +
        `<button type="button" class="ghost" data-up-down="${esc(p.id)}">${copyHtml("내리기")}</button></li>`).join("") + `</ul><p class="meta" data-up-mine-say="1" role="status"></p></div>`;
    box.querySelectorAll<HTMLButtonElement>("[data-up-down]").forEach((b) => { b.onclick = () => askDown(b.dataset.upDown || ""); });
  }
  function askDown(key: string) {
    const p = myOpen().find((x) => x.id === key);
    const say = $("[data-up-mine-say]");
    if (!p || busy) return;
    say.innerHTML = `<span class="ar-warn">${esc(tf("「{0}」을 내릴까요? 장터 목록에서 사라져요. 비용은 없어요(0 RVN).", p.title))}</span> ` +
      `<button type="button" data-up-down-go="1">${copyHtml("내리기")}</button> <button type="button" class="ghost" data-up-down-stop="1">${copyHtml("그만두기")}</button>`;
    say.querySelector<HTMLElement>("[data-up-down-stop]")!.onclick = () => { say.textContent = ""; };
    say.querySelector<HTMLButtonElement>("[data-up-down-go]")!.onclick = async (e) => {
      (e.currentTarget as HTMLButtonElement).disabled = true; busy = true;
      try {
        if (!(await deps.ensureUnlocked(t("게임을 내리려면 지갑을 열어야 합니다.")))) { busy = false; say.textContent = ""; return; }
        setCopyText(say, () => t("내림 쪽지를 올리는 중…"));
        await publishListing(deps.invoke, { seller: p.doc.seller, id: p.doc.id, version: p.doc.version, docCid: p.docCid, docHash: arcadeDocHash(p.doc), state: "removed" });
        setCopyText(say, () => t("내렸어요. 몇 분 안에 장터에서 사라져요."));
        o.onPublished();
      } catch (err) { say.innerHTML = `<span class="danger">${esc(deps.errText(err))}</span>`; }
      busy = false;
    };
  }

  // 가게 목록은 미리 읽는다(주인 표 RVLT/<가게>!).
  // 폼이 이미 있으면 「어디에 올릴까요」 칸만 바꾼다(적던 글·라비가 하던 일을 지우지 않게).
  void deps.invoke<unknown>("owner_tokens").then((r) => { places = sellerPlaces(r); if (scan) repaintTargets(); }).catch(() => { places = { shops: [], products: [] }; });

  $("[data-up-pick]").onclick = async () => {
    if (busy) return;
    const box = $("[data-up-folder]");
    setCopyText(box, () => t("폴더를 살펴보는 중…"));
    try {
      const r = await deps.invoke<unknown>("arcade_pick_folder");
      if (r == null) { box.textContent = ""; return; }
      scan = scanOf(r);
      if (!scan) throw new Error(t("폴더를 읽지 못했어요."));
      paintForm();
      // 판매자 표지가 없으면 라비가 한 번 알아서 해 본다(표지가 있으면 단추만 — 판매자 것은 덮지 않는다).
      maker?.autoRun();
    } catch (e) { box.innerHTML = `<p class="danger">${esc(deps.errText(e))}</p>`; }
  };

  function targetOptionsHtml() {
    const tokens = places;
    const openOpts = `<option value="open:new">${esc(t("새 게임 · 일반 판매자 (0 RVN)"))}</option>` +
      myOpen().map((p) => `<option value="open:update:${esc(p.id)}">${esc(tf("고치기 · {0} (일반 판매자 · 0 RVN)", p.title))}</option>`).join("");
    return openOpts + tokens.shops.map((x) => `<option value="new:${esc(x)}">${esc(tf("새 게임 · 내 가게 {0} (확인 판매자)", x))}</option>`).join("") +
      tokens.products.map((x) => `<option value="update:${esc(x)}">${esc(tf("고치기 · {0} (확인 판매자)", x))}</option>`).join("");
  }
  function repaintTargets() {
    const sel = host.querySelector<HTMLSelectElement>("[data-up-target]");
    if (!sel) { paintForm(); return; }
    const keep = sel.value;
    sel.innerHTML = targetOptionsHtml();
    if ([...sel.options].some((x) => x.value === keep)) sel.value = keep;
    sel.dispatchEvent(new Event("change"));
  }
  /** 폴더 줄(이름 · 파일 수 · 크기). */
  function paintFolderLine(s: FolderScan) {
    const total = s.files.reduce((n, f) => n + f.size, 0);
    $("[data-up-folder]").innerHTML =
      `<div class="ar-up-folder"><b translate="no">${esc(s.folder)}</b> · ${esc(tf("파일 {0}개 · {1}", s.files.length, fmtSize(total)))}</div>`;
  }
  let recheckNow: () => boolean = () => false;
  /** 라비가 파일을 쓴 뒤: 새로 훑은 폴더로 바꾸고 검사를 다시 한다. 확인 칸은 닫는다(파일 목록이 바뀌었다). */
  function setScan(next: FolderScan) {
    scan = next;
    paintFolderLine(next);
    recheckNow();
    if (!busy) $("[data-up-step]").innerHTML = "";
  }

  function listHtml(items: { say: string }[], cls: string) {
    return items.length ? `<ul class="ar-up-list ${cls}">${items.map((p) => `<li>${esc(t(p.say) === p.say ? p.say : t(p.say))}</li>`).join("")}</ul>` : "";
  }

  // 11-30 지갑 탭 「판매 대금 받을 곳」이 기본값. 칸은 그대로 두어 상품마다 바꿀 수 있다. 다르면 눈에 띄게 알린다.
  let payoutDef: Payout | null = null;
  const defAddr = () => (payoutDef && payoutDef.mode !== "wallet" ? payoutDef.address : null);
  function payDiffHtml(value: string): string {
    const d = defAddr();
    if (!d || !value || value === d) return d && value === d ? `<p class="meta">${esc(tf("기본 받을 곳: {0}", payoutLabel(payoutDef!)))}</p>` : "";
    return `<p class="ar-warn">${esc(tf("기본 받을 곳({0})과 다른 주소예요. 맞는지 꼭 확인해 주세요.", shortAddr(d)))}</p>`;
  }
  function payRow(payTo: string): string {
    return `<div class="kv"><b>${copyHtml("판매 대금 받는 곳")}</b><span>${payTo ? `<code translate="no">${esc(shortAddr(payTo))}</code>` : copyHtml("이 지갑의 새 주소")}</span></div>` + payDiffHtml(payTo);
  }
  /** 값을 받는 게임이면(한 판 값 또는 게임 안에서 팔 것) 들어오는 돈이 얼마인지 한 줄. */
  const feeRow = (priceSats: string) => priceSats === "0" && !scan?.itemsText ? "" : `<p class="ar-cf-fee">${copyHtml("팔리면 이용료 1%를 뺀 금액이 들어와요.")}</p>`;
  function paintForm() {
    if (!scan) return;
    const s = scan;
    const entries = entryCandidates(s.files);
    paintFolderLine(s);
    const tokens = places;
    const shopOpts = targetOptionsHtml();
    const saved = (() => { try { return localStorage.getItem(SELLER_KEY) || ""; } catch { return ""; } })();
    $("[data-up-form]").innerHTML =
      `<div class="ar-up-form">` +
      `<div data-up-maker="1"></div>` +
      `<p class="ar-note">${copyHtml(tokens.shops.length || tokens.products.length
        ? "일반 판매자로 올리면 비용이 없어요(0 RVN). 내 가게 이름으로 올리면 「확인 판매자」 표시가 붙고 등록 비용이 들어요."
        : "가게 이름을 등록하지 않아도 일반 판매자로 비용 없이 올릴 수 있어요. 가게 이름을 등록하면 「확인 판매자」 표시가 붙어요.")}</p>` +
      `<label>${copyHtml("어디에 올릴까요")}<select data-up-target="1">${shopOpts}</select></label>` +
      `<label data-up-tagrow="1">${copyHtml("꼬리표 (# 뒤 영문 이름)")}<input data-up-tag="1" maxlength="20" autocomplete="off" spellcheck="false" placeholder="STAR_RUN" /></label>` +
      `<label>${copyHtml("게임 이름")}<input data-up-title="1" maxlength="80" autocomplete="off" translate="no" /></label>` +
      `<label>${copyHtml("설명 (없어도 돼요)")}<textarea data-up-desc="1" rows="3" maxlength="2000" translate="no"></textarea></label>` +
      `<div class="ar-up-two">` +
      `<label>${copyHtml("장르")}<select data-up-genre="1">${ARCADE_GENRES.map((g) => `<option value="${g}"${g === "arcade" ? " selected" : ""}>${copyHtml(ARCADE_GENRE_LABELS[g])}</option>`).join("")}</select></label>` +
      `<label>${copyHtml("한 판 값 (RVN · 0 = 무료)")}<input data-up-price="1" inputmode="decimal" autocomplete="off" placeholder="0.5" /></label>` +
      `<label>${copyHtml("한 판 약 몇 분")}<input data-up-min="1" inputmode="numeric" value="3" /></label>` +
      `</div>` +
      `<label class="ar-agree ar-up-ff"><input type="checkbox" data-up-ff="1" checked /> <span>${copyHtml("첫 판 무료 (사는 사람이 먼저 한 판 해 봐요)")}</span></label>` +
      `<label>${copyHtml("시작 파일")}<select data-up-entry="1">${entries.map((p) => `<option>${esc(p)}</option>`).join("")}</select></label>` +
      `<label>${copyHtml("판매 대금 받는 주소 (비우면 이 지갑의 새 주소)")}<input data-up-payto="1" maxlength="40" autocomplete="off" spellcheck="false" translate="no" value="${esc(saved)}" /></label>` +
      `<div data-up-paynote="1"></div>` +
      `<div data-up-items="1"></div>` +
      `<div data-up-check="1"></div>` +
      `<div class="row"><button type="button" data-up-review="1">${copyHtml("확인하기")}</button></div>` +
      `</div>`;
    const target = $<HTMLSelectElement>("[data-up-target]");
    const syncTag = () => { $("[data-up-tagrow]").hidden = !(target.value.startsWith("new:") || target.value === "open:new"); };
    target.onchange = syncTag; syncTag();
    { const pay = $<HTMLInputElement>("[data-up-payto]"), note = $("[data-up-paynote]");
      const syncPay = () => { note.innerHTML = payDiffHtml(pay.value.trim()); };
      pay.addEventListener("input", syncPay);
      void payoutDefault(deps.invoke).then((p) => {
        payoutDef = p;
        const d = defAddr();
        // 사람이 이미 고쳐 적은 칸은 덮지 않는다 — 비었거나 예전 저장값(판매자 주소) 그대로일 때만 기본값으로.
        if (d && (!pay.value.trim() || pay.value.trim() === saved)) pay.value = d;
        syncPay();
      }); }
    // 「첫 판 무료」는 유료 게임에서만 뜻이 있다(core: 무료 게임에는 둘 수 없다).
    const price = $<HTMLInputElement>("[data-up-price]"), ff = $<HTMLInputElement>("[data-up-ff]");
    const syncFf = () => { const a = atomsOfRvnText(price.value || "0"); ff.disabled = a === null || a === "0"; };
    price.addEventListener("input", syncFf); syncFf();
    $<HTMLSelectElement>("[data-up-genre]").addEventListener("change", (e) => { (e.currentTarget as HTMLElement).dataset.touched = "1"; });
    const title = $<HTMLInputElement>("[data-up-title]"), tag = $<HTMLInputElement>("[data-up-tag]");
    title.oninput = () => { if (!tag.dataset.touched) tag.value = suggestTag(title.value); };
    tag.oninput = () => { tag.dataset.touched = "1"; };
    const recheck = () => {
      // 라비·값표가 파일을 더한 뒤에는 새로 잰 폴더로 본다.
      const c = checkFolder(scan ?? s, $<HTMLSelectElement>("[data-up-entry]").value || null);
      $("[data-up-check]").innerHTML =
        (c.problems.length ? `<p class="danger"><b>${copyHtml("이대로는 올릴 수 없어요")}</b></p>${listHtml(c.problems, "bad")}` : `<p class="ok">${copyHtml("폴더 검사를 통과했어요.")}</p>`) +
        listHtml(c.warnings, "warn");
      return c.problems.length === 0;
    };
    $<HTMLSelectElement>("[data-up-entry]").onchange = recheck;
    recheckNow = recheck;
    recheck();
    maker = mountMaker($("[data-up-maker]"), {
      invoke: deps.invoke, errText: deps.errText, getScan: () => scan, setScan,
      field: <T extends HTMLElement>(sel: string) => host.querySelector<T>(sel),
    });
    const onBad = (bad: boolean) => { $<HTMLButtonElement>("[data-up-review]").disabled = bad; $("[data-up-check]").hidden = bad; if (bad) $("[data-up-step]").innerHTML = ""; };
    const itemsEd = mountItemsEditor($("[data-up-items]"), { invoke: deps.invoke, errText: deps.errText, getScan: () => scan, setScan, onBad });
    $("[data-up-review]").onclick = () => void itemsEd.commit().then((ok) => { if (ok) return review(recheck); $("[data-up-step]").innerHTML = ""; });
    if (o.preset) fillPreset(o.preset.meta, recheck);
  }

  /** 폰이 적은 글을 칸에 채운다(사람이 고칠 수 있다). 가게가 이 지갑에 있으면 그 가게를 고른다. */
  function fillPreset(m: PhoneMeta, recheck: () => boolean) {
    const set = (sel: string, v: string) => { const el = host.querySelector<HTMLInputElement>(sel); if (el) el.value = v; };
    set("[data-up-title]", m.title); set("[data-up-desc]", m.description ?? ""); set("[data-up-genre]", m.genre);
    set("[data-up-price]", m.priceSats === "0" ? "0" : String(Number(m.priceSats) / 1e8)); set("[data-up-min]", String(m.minutes));
    const tag = host.querySelector<HTMLInputElement>("[data-up-tag]"); if (tag) { tag.value = m.tag; tag.dataset.touched = "1"; }
    if (m.entry) set("[data-up-entry]", m.entry);
    const ff = host.querySelector<HTMLInputElement>("[data-up-ff]"); if (ff) ff.checked = m.firstFree === true;
    const target = host.querySelector<HTMLSelectElement>("[data-up-target]");
    if (target && m.mode === "shop" && m.shop && [...target.options].some((x) => x.value === `new:${m.shop}`)) { target.value = `new:${m.shop}`; target.dispatchEvent(new Event("change")); }
    recheck();
  }

  /** 일반 판매자 길의 확인 칸 — 소각 없음 · 공개 IPFS · 공개 릴레이. 「읽었어요」 전에는 「올리기」가 잠긴다. */
  function reviewOpen(tv: string, say: (k: string) => void) {
    const step = $("[data-up-step]");
    if (!scan) return;
    const prior = tv.startsWith("open:update:") ? myOpen().find((p) => p.id === tv.slice(12)) : undefined;
    if (tv.startsWith("open:update:") && !prior) { say("고칠 게임을 찾지 못했어요."); return; }
    const tag = $<HTMLInputElement>("[data-up-tag]").value.trim();
    if (!prior && !/^[A-Za-z0-9_]{1,20}$/.test(tag)) { say("꼬리표는 영문·숫자·밑줄로 적어 주세요."); return; }
    const title = $<HTMLInputElement>("[data-up-title]").value.trim();
    if (!title) { say("게임 이름을 적어 주세요."); return; }
    const priceSats = atomsOfRvnText($<HTMLInputElement>("[data-up-price]").value || "0");
    if (priceSats === null) { say("값은 숫자로 적어 주세요(예: 0.5)."); return; }
    const minutes = Math.round(Number($<HTMLInputElement>("[data-up-min]").value));
    const genre = $<HTMLSelectElement>("[data-up-genre]").value as ArcadeGenre;
    const entry = $<HTMLSelectElement>("[data-up-entry]").value;
    const description = $<HTMLTextAreaElement>("[data-up-desc]").value;
    const firstFree = priceSats !== "0" && $<HTMLInputElement>("[data-up-ff]").checked;
    const id = prior ? prior.doc.id : idFromTag(tag);
    const version = prior ? prior.doc.version + 1 : 1;
    let seller = prior ? prior.doc.seller : "";
    let payTo = $<HTMLInputElement>("[data-up-payto]").value.trim();
    const probe = "R" + "1".repeat(33);
    try { buildBody({ id, version, title, description, priceSats, seller: seller || payTo || probe, payTo: payTo || seller || probe, entry, cid: PLACEHOLDER_CID, files: scan.files, minutes, genre, assetName: "", firstFree }); }
    catch (e) { if (!/arcade-address/.test(String(e))) { step.innerHTML = `<p class="danger">${esc(t("적은 내용을 다시 확인해 주세요. 이름·값·주소 중 맞지 않는 것이 있어요."))}</p>`; console.warn("arcade-doc", e); return; } }
    const priceText = priceSats === "0" ? t("무료") : `${(Number(priceSats) / 1e8).toString()} RVN`;
    step.innerHTML = confirmBox({
      title, priceText, burn: esc(tf("{0} RVN", 0)),
      rows: `<div class="kv"><b>${copyHtml("올리는 곳")}</b><span>${copyHtml("일반 판매자")} · <code translate="no">${esc(id)}</code>${prior ? ` · ${esc(tf("{0}판", version))}` : ""}</span></div>` +
        firstFreeRow(priceSats, firstFree) + itemsConfirmRow(scan) + payRow(payTo) + feeRow(priceSats),
      notes: [`${copyHtml("「올리기」를 누르면 게임 파일과 설명이 누구나 볼 수 있게 공개돼요(공개 파일 저장 IPFS · 알림 전달 릴레이). 게임 파일은 이 컴퓨터에 있어서, 켜 두어야 사람들이 게임을 할 수 있어요.")} ${copyHtml("한 번 공개된 파일은 되돌릴 수 없어요. 내리면 장터 목록에서만 사라져요.")}`,
        copyHtml("사는 사람은 첫 결제 전에 「일반 판매자 게임이에요」 안내를 봐요. 신고가 쌓이면 레이븐볼트가 숨길 수 있어요.")],
    });
    const go = $<HTMLButtonElement>("[data-up-go]"), stop = $<HTMLButtonElement>("[data-up-stop]"), sayEl = $("[data-up-say]");
    wireGate(go);
    stop.onclick = () => { step.innerHTML = ""; };
    const words: Record<OpenStep, string> = { pin: "게임 파일을 공개하는 중…", sign: "게임 설명에 서명하는 중…", doc: "게임 설명을 공개하는 중…", listing: "장터에 알리는 중…", done: "" };
    go.onclick = async () => {
      if (busy || !scan) return;
      busy = true; go.disabled = true; stop.disabled = true;
      if (!(await deps.ensureUnlocked(t("게임을 올리려면 지갑을 열어야 합니다.")))) { busy = false; go.disabled = false; stop.disabled = false; return; }
      try {
        if (!seller) {
          seller = savedSeller();
          if (!seller) { seller = String(await deps.invoke<string>("new_address", { label: "arcade" })); try { localStorage.setItem(SELLER_KEY, seller); } catch { /* 없어도 된다 */ } }
        }
        if (!payTo) payTo = seller;
        const r = await runOpenUpload(deps.invoke, { files: scan.files, id, version, title, description, priceSats, seller, payTo, entry, minutes, genre, firstFree },
          (st) => { if (words[st]) setCopyText(sayEl, () => t(words[st])); });
        try { localStorage.setItem(SELLER_KEY, seller); } catch { /* 없어도 된다 */ }
        step.innerHTML = `<p class="ok">${copyHtml("올렸어요. 몇 분 안에 장터 「바로 해 보는 게임」에 「일반 판매자」로 보여요.")}</p>` +
          `<p class="meta ar-txid">${copyHtml("게임 설명 주소")} <code translate="no">${esc(r.docCid)}</code></p>`;
        busy = false;
        o.onPublished(); o.preset?.onPublished(r.docCid);
      } catch (e) { busy = false; go.disabled = false; stop.disabled = false; sayEl.innerHTML = `<span class="danger">${esc(deps.errText(e))}</span>`; }
    };
  }

  async function review(folderOk: () => boolean) {
    const step = $("[data-up-step]");
    const say = (k: string) => { step.innerHTML = `<p class="danger">${esc(t(k))}</p>`; };
    if (!scan || !folderOk()) { say("폴더 검사를 먼저 통과해야 해요."); return; }
    const tv = $<HTMLSelectElement>("[data-up-target]").value;
    if (!tv) { say("올릴 가게가 없어요."); return; }
    if (tv.startsWith("open:")) { reviewOpen(tv, say); return; }
    const target: Target = tv.startsWith("new:") ? { mode: "new", shop: tv.slice(4), tag: $<HTMLInputElement>("[data-up-tag]").value.trim() } : { mode: "update", asset: tv.slice(7) };
    const tn = targetName(target);
    if (tn.problems.length) { step.innerHTML = `<p class="danger">${esc(tn.problems.map((p) => t(p)).join(" · "))}</p>`; return; }
    const title = $<HTMLInputElement>("[data-up-title]").value.trim();
    if (!title) { say("게임 이름을 적어 주세요."); return; }
    const priceSats = atomsOfRvnText($<HTMLInputElement>("[data-up-price]").value || "0");
    if (priceSats === null) { say("값은 숫자로 적어 주세요(예: 0.5)."); return; }
    const minutes = Math.round(Number($<HTMLInputElement>("[data-up-min]").value));
    const genre = $<HTMLSelectElement>("[data-up-genre]").value as ArcadeGenre;
    const entry = $<HTMLSelectElement>("[data-up-entry]").value;
    const description = $<HTMLTextAreaElement>("[data-up-desc]").value;
    const firstFree = priceSats !== "0" && $<HTMLInputElement>("[data-up-ff]").checked;
    // 고치기: 체인에 있는 지금 판의 id·판매자 주소를 그대로 잇는다(같은 판매자·같은 id 의 더 높은 판).
    const prior = target.mode === "update" ? o.existing.find((p) => p.assetName === tn.name) : undefined;
    const id = prior ? prior.doc.id : idFromTag(target.mode === "new" ? target.tag : tn.name.split("/").pop()!);
    const version = prior ? prior.doc.version + 1 : 1;
    let seller = prior ? prior.doc.seller : "";
    let payTo = $<HTMLInputElement>("[data-up-payto]").value.trim();
    // 모양 먼저 확인(자리 주소·자리 CID) — 공개·서명 전에 문서가 맞는지.
    const probe = "R" + "1".repeat(33);
    try {
      buildBody({ id, version, title, description, priceSats, seller: seller || payTo || probe, payTo: payTo || seller || probe, entry, cid: PLACEHOLDER_CID, files: scan.files, minutes, genre, assetName: tn.name, firstFree });
    } catch (e) {
      if (!/arcade-address/.test(String(e))) { step.innerHTML = `<p class="danger">${esc(t("적은 내용을 다시 확인해 주세요. 이름·값·주소 중 맞지 않는 것이 있어요."))}</p>`; console.warn("arcade-doc", e); return; }
    }
    const priceText = priceSats === "0" ? t("무료") : `${(Number(priceSats) / 1e8).toString()} RVN`;
    step.innerHTML = confirmBox({
      title, priceText, burn: esc(tf("{0} RVN", tn.burnRvn)), burnNote: `+ ${copyHtml("네트워크 수수료(조금)")}`,
      rows: `<div class="kv"><b>${copyHtml("등록할 이름")}</b><span><code translate="no">${esc(tn.name)}</code></span></div>` + firstFreeRow(priceSats, firstFree) + itemsConfirmRow(scan) + payRow(payTo) + feeRow(priceSats),
      notes: [copyHtml("「올리기」를 누르면 게임 파일과 설명이 누구나 볼 수 있게 공개되고(공개 파일 저장 IPFS), 위 등록 비용이 나가요. 되돌릴 수 없어요."),
        copyHtml(target.mode === "new" ? "등록한 이름은 바꿀 수 없어요. 값을 바꾸려면 새 꼬리표로 다시 올려요." : "고치면 붙은 게임 설명만 새것으로 바뀌어요.")],
    });
    const go = $<HTMLButtonElement>("[data-up-go]"), stop = $<HTMLButtonElement>("[data-up-stop]"), sayEl = $("[data-up-say]");
    wireGate(go);
    stop.onclick = () => { step.innerHTML = ""; };
    go.onclick = async () => {
      if (busy || !scan) return;
      busy = true; go.disabled = true; stop.disabled = true;
      const fail = (e: unknown) => { busy = false; go.disabled = false; stop.disabled = false; sayEl.innerHTML = `<span class="danger">${esc(deps.errText(e))}</span>`; };
      if (!(await deps.ensureUnlocked(t("게임을 올리려면 지갑을 열어야 합니다.")))) { busy = false; go.disabled = false; stop.disabled = false; return; }
      try {
        if (!seller) {
          seller = (() => { try { return localStorage.getItem(SELLER_KEY) || ""; } catch { return ""; } })();
          if (!seller) { seller = String(await deps.invoke<string>("new_address", { label: "arcade" })); try { localStorage.setItem(SELLER_KEY, seller); } catch { /* 없어도 된다 */ } }
        }
        if (!payTo) payTo = seller;
        setCopyText(sayEl, () => t("게임 파일을 공개하는 중…"));
        const pinned = await deps.invoke<any>("arcade_pin_folder", { expect: scan.files });
        const body = buildBody({ id, version, title, description, priceSats, seller, payTo, entry, cid: String(pinned?.cid ?? ""), files: scan.files, minutes, genre, assetName: tn.name, firstFree });
        setCopyText(sayEl, () => t("게임 설명에 서명하는 중…"));
        const signed = await deps.invoke<any>("sign_message", { address: seller, message: arcadeSigningMessage(body), passphrase: null });
        const v = attachArcadeSignature(body, String(signed?.signature ?? "")); // 서명이 seller 로 되살아나야 통과
        setCopyText(sayEl, () => t("게임 설명을 공개하는 중…"));
        const docAdded = await deps.invoke<any>("ipfs_add_file", { file: { name: "product.json", bytes: Array.from(encodeArcadeProduct(v.doc)) } });
        const docCid = String(docAdded?.cid ?? "");
        if (!/^Qm[1-9A-HJ-NP-Za-km-z]{44}$/.test(docCid)) throw new Error(t("공개한 파일의 주소를 받지 못했어요."));
        setCopyText(sayEl, () => t("공개 장부에 올리는 중…"));
        const r = target.mode === "new"
          ? await deps.invoke<any>("issue_asset", { name: tn.name, qty: 1, units: 0, reissuable: false, ipfsHash: docCid, toAddress: null })
          : await deps.invoke<any>("reissue", { asset: tn.name, qty: 0, toAddress: null, keepReissuable: true, newIpfs: docCid, passphrase: null });
        const txid = String(r?.txid ?? (typeof r === "string" ? r : ""));
        try { localStorage.setItem(SELLER_KEY, seller); } catch { /* 없어도 된다 */ }
        step.innerHTML = `<p class="ok">${copyHtml("올렸어요. 공개 장부에 기록되면(몇 분) 장터 「바로 해 보는 게임」에 보여요.")}</p>` +
          `<p class="meta ar-txid">${copyHtml("거래 번호")} <code translate="no">${esc(txid)}</code></p>` +
          `<p class="meta ar-txid">${copyHtml("게임 설명 주소")} <code translate="no">${esc(docCid)}</code></p>` +
          `<p class="ar-note">${copyHtml("게임은 내 컴퓨터에 있어요. 내 컴퓨터가 꺼져 있으면 손님이 게임을 못 해요. 손님이 많은 시간에는 켜 두세요.")}</p>`;
        busy = false;
        o.onPublished(); o.preset?.onPublished(docCid);
      } catch (e) {
        if (isSentUnknown(e)) { busy = false; step.innerHTML = `<p class="danger">${copyHtml("보냈는지 확인하지 못했어요. 다시 올리지 말고, 자산 화면에서 기록됐는지 먼저 확인해 주세요.")}</p>`; return; }
        fail(e);
      }
    };
  }
}
