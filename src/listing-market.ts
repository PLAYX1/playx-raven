/*
 * 0.9.17 맞교환 장터 화면 · 「장터에 올리기」 · 「내 글」.
 *
 * 러스트 명령(swap.rs · market 쪽)은 따로 만든다. 여기는 보여 주고 누르는 것만.
 *   market_publish_listing({offerHex, title, summary, category, image?, genre?}) → {eventId, d, listing}
 *   market_browse({category?, limit?})       → ListingView[]
 *   market_my_listings()                     → ListingView[]
 *   market_cancel_listing({d, passphrase?})  → {txid, eventId}
 *   swap_take_listing({listing, broadcast, passphrase?, expect}) → 미리보기 | {txid}  (broadcast=true 면 expect=미리보기 check — 다르면 안 보냄)
 *   talk_my_posts({limit})                   → talk_read 와 같은 글 목록
 *
 * 🔴 돈이 나가는 일(사기·내리기)은 **사람이 한 번 더 누를 때만** 보낸다. 미리보기 없이 보내는 길은 없다.
 * 🔴 남이 적은 글자(제목·설명·자산 이름·글)는 번역하지 않는다(translate="no") — 사장이 적은 말 그대로.
 * 🔴 답의 모양을 믿지 않는다 — 배열이 아니면 빈 목록, 숫자가 아니면 그 줄을 안 그린다(지어낸 숫자를 보이지 않는다).
 */
import "./listing-market.css";
import { marketMoney } from "./desk-v2";
import { isOfficialSeller } from "../core/store/intermediary-notice";
import { t, tf, copyHtml, setCopyText } from "./i18n";
import { openConfirm } from "./confirm-dialog";
import { W, isUniqueLot, row, wireAgree } from "./buy-words";
import { imageInfo } from "./listing-image";
import { KIND_LABEL, kindArt } from "./kind-art";
import type { ProductCard, ProductShelf } from "./product-announce";
import { fmtRvn } from "./amount-ui";
import { MUSIC_GENRES, MUSIC_GENRE_LABELS, isMusicGenre, type MusicGenre } from "../core/creator/music-genre";

type Invoke = <T = any>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

export interface ListingDeps {
  invoke: Invoke;
  /** 잠긴 지갑이면 암호를 묻고 잠깐 연다. 취소하면 false. (main.ts 의 ensureUnlocked) */
  ensureUnlocked: (why: string) => Promise<boolean>;
  errText: (e: unknown) => string;
  fmtQty: (n: number) => string;
  /** 0.9.60 올리기 전 복구 단어 경고(seed-leak.ts). false 면 올리지 않는다. 없으면 묻지 않는다. */
  seedGuard?: (text: string) => Promise<boolean>;
  /** 올려 판 상품을 사고 받을 수 있는 앱인가. 아니면 그 상품을 보이지 않는다 — 사도 받을 수 없으면 안 된다. */
  canBuy?: boolean;
  onPaid?: () => void;
}

export const LISTING_CATEGORIES: readonly (readonly [string, string])[] = [
  ["music", "노래"], ["game", "게임"], ["image", "이미지"], ["book", "책"],
  ["ticket", "티켓"], ["work", "작품"], ["other", "기타"],
];
const CATEGORY_LABEL = new Map(LISTING_CATEGORIES.map(([id, ko]) => [id, ko]));
const USED = "used";
const CATEGORIES = [["", "전체"], ["game", "게임"], ["music", "노래"], ["book", "책·파일"], [USED, "중고"]] as const;
const MORE = LISTING_CATEGORIES.filter(([id]) => !CATEGORIES.some(([key]) => key === id));

export interface ListingView {
  d: string; pubkey: string; eventId: string; title: string; summary: string; category: string;
  asset: string; amount: number; priceRvn: number; pay: unknown; outpoint: { txid: string; vout: number };
  swap: unknown; image: string; publishedAt: number; status: string; mine: boolean; check: { ok: boolean; reason: string };
  /** 12-17 판매자가 고른 음악 장르. 음악이 아니거나 모르는 값이면 칸이 없다. */
  genre?: MusicGenre;
}

function esc(s: unknown): string {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
}
const num = (v: unknown): number | null => {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) ? n : null;
};
/** 처음 나온 숫자 값. 없으면 null — 0 으로 바꾸지 않는다(모르는 값을 0 으로 보이면 거짓말이다). */
function pickNum(o: any, keys: string[]): number | null {
  if (!o || typeof o !== "object") return null;
  for (const k of keys) { const n = num(o[k]); if (n !== null) return n; }
  return null;
}
const isSentUnknown = (e: unknown) => /SENT_UNKNOWN/.test(String(e));

/** 답 하나를 화면이 쓰는 모양으로. 빠진 칸은 빈 값 — 지어 넣지 않는다. */
export function normalizeListing(raw: any): ListingView | null {
  if (!raw || typeof raw !== "object") return null;
  const op = raw.outpoint && typeof raw.outpoint === "object" ? raw.outpoint : {};
  const check = raw.check && typeof raw.check === "object" ? raw.check : {};
  return {
    d: String(raw.d ?? ""), pubkey: String(raw.pubkey ?? ""), eventId: String(raw.eventId ?? raw.event_id ?? ""),
    title: String(raw.title ?? ""), summary: String(raw.summary ?? ""), category: String(raw.category ?? "other"),
    asset: String(raw.asset ?? ""), amount: num(raw.amount) ?? 0, priceRvn: num(raw.priceRvn ?? raw.price_rvn) ?? 0,
    pay: raw.pay, outpoint: { txid: String(op.txid ?? ""), vout: num(op.vout) ?? 0 },
    swap: raw.swap, image: String(raw.image ?? ""), publishedAt: num(raw.publishedAt ?? raw.published_at) ?? 0,
    status: String(raw.status ?? ""), mine: raw.mine === true,
    // check 가 없으면 「살 수 있다」로 두지 않는다 — 러스트가 확인한 것만 믿는다.
    check: { ok: check.ok === true, reason: String(check.reason ?? "") },
    ...(raw.category === "music" && isMusicGenre(raw.genre) ? { genre: raw.genre } : {}),
    // 원본은 그대로 들고 다닌다 — swap_take_listing 에는 받은 그대로 돌려준다.
    __raw: raw,
  } as ListingView & { __raw: unknown };
}
const rawOf = (l: ListingView): unknown => (l as any).__raw ?? l;
const listOf = (r: unknown): ListingView[] =>
  (Array.isArray(r) ? r : []).map(normalizeListing).filter((x): x is ListingView => !!x);

/** 러스트(clean_image)와 같은 규칙: 비었거나 https:// · ipfs:// 로 시작하고 빈칸·따옴표·꺾쇠가 없다. */
export function validImageAddress(raw: string): boolean {
  const s = raw.trim();
  return !s || (/^(https|ipfs):\/\/[^\s"'<>]+$/.test(s) && s.length <= 500);
}

function imageHtml(raw: string): string {
  const info = imageInfo(raw);
  if (!info) return "";
  if (info.auto) return `<div class="lm-pic"><img src="${esc(info.src)}" alt="" loading="lazy" data-onfail="remove" /></div>`;
  return `<div class="lm-pic lm-pic-ask"><button type="button" class="ghost" data-lm-pic="${esc(info.src)}">${copyHtml("그림 보기")}</button>` +
    `<span class="meta">${copyHtml("그림을 열면 그림이 있는 서버가 내 컴퓨터 주소(IP)를 알게 돼요.")}</span></div>`;
}
function wirePics(host: HTMLElement) {
  host.querySelectorAll<HTMLButtonElement>("[data-lm-pic]").forEach((b) => {
    b.onclick = () => {
      const img = document.createElement("img");
      img.src = String(b.dataset.lmPic || ""); img.alt = ""; img.dataset.onfail = "remove";
      b.parentElement?.replaceChildren(img);
    };
  });
}

/* ── 카드 ──────────────────────────────────────────────────────── */
function statusLabel(s: string): string {
  const v = s.toLowerCase();
  if (!v || /^(open|active|listed|live)$/.test(v)) return "올라가 있음";
  if (/^(sold|taken|spent|filled)$/.test(v)) return "팔렸음";
  if (/^(cancel+ed|withdrawn|closed|removed)$/.test(v)) return "내렸음";
  return s;
}
const isOpen = (l: ListingView) => statusLabel(l.status) === "올라가 있음";

function cardHtml(l: ListingView, deps: ListingDeps, mode: "browse" | "mine" | "preview", key = ""): string {
  const off = mode === "browse" && !l.check.ok;
  const mineBad = mode === "mine" && isOpen(l) && !l.check.ok && !!l.check.reason;
  const cat = CATEGORY_LABEL.get(l.category) || "기타";
  const head =
    `<div class="lm-top"><span class="lm-cat">${copyHtml(cat)}</span>` +
    (l.genre ? ` <span class="lm-cat">${copyHtml(MUSIC_GENRE_LABELS[l.genre])}</span>` : "") +
    (mode === "mine" ? ` <span class="lm-status">${copyHtml(statusLabel(l.status))}</span>` : "") +
    (mode === "browse" && l.mine ? ` <span class="lm-status">${copyHtml("내가 올린 것")}</span>` : "") +
    `</div>`;
  const body =
    `<h3 translate="no">${esc(l.title)}</h3>` +
    (l.summary ? `<p class="lm-sum" translate="no">${esc(l.summary)}</p>` : "") +
    // 12-03: 개발비 1% 는 한 점(#, 1개)만. 수량형 자산 글에는 그 말을 적지 않는다.
    `<p class="lm-price"><b>${esc(fmtRvn(l.priceRvn))}</b>${isUniqueLot(l.asset, l.amount) ? ` <span class="lm-fee">${copyHtml(W.feeOutShort)}</span>` : ""}</p>`;
  const why = off || mineBad
    ? `<p class="lm-why"><b>${copyHtml("살 수 없어요")}</b>${l.check.reason ? ` — ${esc(t(l.check.reason))}` : ""}</p>`
    : "";
  const acts =
    mode === "browse" && l.check.ok && !l.mine ? `<div class="row lm-acts"><button type="button" data-lm-buy="${esc(key)}">${copyHtml("구매하기")}</button></div>`
    : mode === "mine" && isOpen(l) ? `<div class="row lm-acts"><button type="button" class="ghost" data-lm-cancel="${esc(key)}">${copyHtml("내리기")}</button></div>`
    : "";
  // 자산 이름·수량은 카드에서는 「자세히」 안에(구매 확인 창에는 그대로 보인다).
  const code = `<details class="lm-more"><summary>${copyHtml("자세히")}</summary><p class="lm-asset"><span translate="no">${esc(l.asset)}</span> · ${esc(deps.fmtQty(l.amount))}${copyHtml("개")}</p></details>`;
  // 거래 당사자 고지는 구매 확인 창에 한 번만(카드마다 되풀이하지 않는다).
  return `<li class="card lm-card${off ? " lm-off" : ""}" data-lm-key="${esc(key)}">${imageHtml(l.image)}<div class="lm-body">${head}${body}${why}${code}${acts}` +
    `<div class="lm-step" data-lm-step="${esc(key)}"></div></div></li>`;
}

const atomsRvn = (atoms: string): string => fmtRvn(Number(atoms) / 1e8);
/** 이미 확인된 활성 상품만 사용한다. 받는 주소는 같은 문서에서 만든 순위 자료에 있다. */
export function marketSelection(shelf: ProductShelf | null, kind: "all" | ProductCard["kind"] | null) {
  const cards = (shelf?.cards ?? []).filter(c => kind === "all" || c.kind === kind || (kind === "book" && c.kind === "digital"));
  const official = new Set<string>();
  let newest: ProductCard | undefined;
  for (const card of cards) {
    if (!card.seller || !isOfficialSeller({ sellerKey: card.seller })) continue; // 12-21 페이블: 상품은 서명 키로만
    official.add(card.productId);
    if (card.kind === "music" && (!newest || card.at > newest.at)) newest = card;
  }
  return { cards, official, newest };
}

function officialBadge() {
  return `<span class="tr-badge">${copyHtml("공식 판매")}</span>`;
}

function featureHtml(c: ProductCard): string {
  const id = esc(c.productId), price = atomsRvn(c.priceAtoms);
  const age = Date.now() / 1000 - c.at;
  const wave = Array.from({ length: 48 }, (_, i) => {
    const h = 12 + ((i * 23 + i * i * 7) % 31);
    return `<rect x="${i * 9}" y="${24 - h / 2}" width="5" height="${h}" rx="2.5"/>`;
  }).join("");
  return `<div class="lm-feature-cover"${c.cover ? ` data-pb-cover="${id}"` : ""}>${kindArt(c.kind)}</div>` +
    `<div class="lm-feature-info"><span class="lm-new">${copyHtml(age >= 0 && age <= 7 * 86400 ? "이번 주 새 노래" : "새 노래")}</span><h3 translate="no">${esc(c.title)}</h3>` +
    `<div>PLAY X · ${copyHtml(c.genre ? MUSIC_GENRE_LABELS[c.genre] : KIND_LABEL[c.kind])}${c.fileType ? " · " + esc(c.fileType) : ""}<br><span class="lm-delivery" role="status">${copyHtml("사면 파일을 이 앱에서 받아요")}</span></div>` +
    `<div class="lm-cost"><strong>${esc(price)}</strong><small data-tr-rvn="${Number(c.priceAtoms) / 1e8}"></small>${officialBadge()}</div>` +
    `<div class="lm-feature-actions"><button type="button" data-lm-prodbuy="${id}">${copyHtml("구매하기")}</button>` +
    `<button type="button" data-lm-look="${id}">${copyHtml("상품 보기")}</button></div></div>` +
    (c.preview ? `<div class="lm-feature-preview"><button type="button" data-pb-hear="${id}" aria-label="${esc(tf("{0} 미리듣기", c.title))}"></button>` +
      `<svg viewBox="0 0 432 48" aria-hidden="true">${wave}</svg><span>${copyHtml("30초 미리듣기")}</span><time data-pb-time>0:00 / 0:30</time></div>` : "");
}

/** 올려 판 상품 카드. 값·제목·표지 지문은 서명된 지금 판 문서에서 온 것이다(살 때 다시 확인한다 — product-buy.ts). */
function productCardHtml(c: ProductCard, official: boolean): string {
  return `<li class="card lm-card lm-prod" data-lm-prod="${esc(c.productId)}" data-lm-g="${esc(c.genre ?? "other")}">` +
    `<div class="lm-coverbox"><button type="button" class="lm-cover" data-lm-look="${esc(c.productId)}" aria-label="${esc(tf("{0} 자세히 보기", c.title))}"${c.cover ? ` data-pb-cover="${esc(c.productId)}"` : ""}>${kindArt(c.kind)}</button>` +
    (c.preview ? `<button type="button" class="pb-hearbtn lm-coverhear" data-pb-hear="${esc(c.productId)}" aria-label="${esc(tf("{0} 미리듣기", c.title))}"></button>` : "") + `</div><div class="lm-body">` +
    `<div class="lm-top"><span class="lm-cat">${copyHtml(KIND_LABEL[c.kind])}</span>${official ? officialBadge() : ""}${c.genre ? ` <span class="lm-cat">${copyHtml(MUSIC_GENRE_LABELS[c.genre])}</span>` : ""}</div>` +
    `<h3 translate="no">${esc(c.title)}</h3>` + (c.intro ? `<p class="lm-sum" translate="no">${esc(c.intro)}</p>` : "") +
    `<p class="lm-price"><b>${esc(atomsRvn(c.priceAtoms))}</b> <span class="lm-fee">${copyHtml(W.feeInShort)}</span></p>` +
    `<div class="row lm-acts"><button type="button" data-lm-prodbuy="${esc(c.productId)}">${copyHtml("구매하기")}</button><button type="button" class="ghost" data-lm-look="${esc(c.productId)}">${copyHtml("보기")}</button></div></div></li>`;
}

/* ── 구매: 미리보기 → 가운데 확인 창 → 「N RVN 보내고 구매」 ─────────────────── */
async function buyFlow(l: ListingView, step: HTMLElement, deps: ListingDeps, onDone: () => void, back: HTMLElement | null = null) {
  if (!(await deps.ensureUnlocked(t("살 때 내 몫을 서명하려면 지갑을 열어야 합니다.")))) return;
  const dlg = openConfirm({ title: t("구매 전에 확인해 주세요"), back });
  const say = (cls: string, text: string) => `<p class="${cls}" role="status">${text}</p>`;
  const shut = `<div class="cd-acts"><button type="button" class="ghost" data-lm-stop="1">${copyHtml("닫기")}</button></div>`;
  const head = (asset: string, amount: number) => `<p class="cd-kicker">${copyHtml("구매 전에 확인해 주세요")}</p><h3 translate="no">${esc(l.title || asset)}</h3>` +
    `<p class="cd-code"><span translate="no">${esc(asset)}</span> · ${esc(deps.fmtQty(amount))}${copyHtml("개")}</p>`;
  const wireStop = () => { dlg.box.querySelector<HTMLButtonElement>("[data-lm-stop]")!.onclick = () => dlg.close(); };
  /** 끝난 결과는 창과 카드 두 곳에 — 창을 닫아도 거래 번호가 사라지지 않게. */
  const finish = (html: string) => { dlg.busy(false); step.innerHTML = html; if (dlg.open) { dlg.box.innerHTML = head(l.asset, l.amount) + html + shut; wireStop(); dlg.box.querySelector<HTMLButtonElement>("[data-lm-stop]")!.focus(); } };
  dlg.box.innerHTML = head(l.asset, l.amount) + say("meta", copyHtml("거래를 만들어 확인하는 중…")) + shut; wireStop();
  let p: any, balance: number | null = null;
  try {
    const money = deps.invoke<any>("wallet_balance").then((w) => num(w?.confirmed), () => null);   // 못 읽으면 그 줄을 안 그린다
    p = await deps.invoke<any>("swap_take_listing", { listing: rawOf(l), broadcast: false, passphrase: null, expect: null });
    balance = await money;
  } catch (e) {
    if (dlg.open) { dlg.box.innerHTML = head(l.asset, l.amount) + say("cd-bad", esc(deps.errText(e))) + shut; wireStop(); }
    return;
  }
  if (!dlg.open) return;                                     // 만드는 동안 닫았다 — 늦게 온 답은 버린다
  // 러스트 답: { check: swap_check 결과(price·fee=개발비·total=price+개발비), take: swap_take 미리보기(fee=공개 장부 수수료·dev_fee) }.
  //   모양이 바뀌어도 아는 숫자만 그린다 — 모르는 칸은 0 이 아니라 「안 그림」.
  const chk = p?.check && typeof p.check === "object" ? p.check : {};
  const take = p?.take && typeof p.take === "object" ? p.take : {};
  const asset = String(chk.asset || take.asset || l.asset);
  const amount = pickNum(chk, ["amount"]) ?? pickNum(take, ["amount"]) ?? l.amount;
  const price = pickNum(chk, ["price"]) ?? pickNum(take, ["price"]) ?? l.priceRvn;
  const dev = pickNum(chk, ["fee"]) ?? pickNum(take, ["dev_fee", "devFee"]);
  const net = pickNum(take, ["fee"]);
  const sub = pickNum(chk, ["total"]) ?? (dev !== null ? price + dev : null);
  // 「합계」 = 상품값 + 이용료 + 네트워크 수수료. 하나라도 모르면 「합계」를 안 그린다.
  const total = sub !== null && net !== null ? Math.round((sub + net) * 1e8) / 1e8 : null;
  dlg.box.innerHTML = `<div class="lm-confirm">` + head(asset, amount) +
    `<dl class="cd-rows">` + row(W.price, esc(fmtRvn(price))) +
    (dev !== null && dev > 0 ? row(W.feeOut, esc(fmtRvn(dev))) : "") +
    (net !== null ? row(W.net, esc(fmtRvn(net))) : "") +
    (total !== null ? row(W.total, esc(fmtRvn(total)), "cd-total") : "") + (balance !== null ? row(W.balance, esc(fmtRvn(balance)), "pb-part") : "") + `</dl>` +
    `<p>${copyHtml("돈과 작품이 한 거래 안에서 동시에 오가요. 먼저 보내지 않아요.")}</p>` +
    `<p class="cd-warn">${copyHtml(W.warn)}</p>` +
    // 11-10 대표: 「책임은 본인에게」 — 읽었다고 눌러야 보내는 단추가 켜진다. 당사자 고지는 이 창에 한 번만.
    `<label class="cd-check"><input type="checkbox" data-lm-agree="1" /> <span>${copyHtml(W.agree)}</span></label><p class="cd-need" data-lm-need="1">${copyHtml(W.need)}</p>` +
    `<div class="cd-acts"><button type="button" class="cd-go" data-lm-go="1" disabled>${total !== null ? esc(tf("{0} 보내고 구매", fmtRvn(total))) : copyHtml("보내고 구매")}</button>` +
    `<button type="button" class="ghost" data-lm-stop="1">${copyHtml("그만두기")}</button></div>` +
    `<p data-lm-say="1" role="status"></p></div>`;
  wireStop();
  const go = dlg.box.querySelector<HTMLButtonElement>("[data-lm-go]")!;
  const stop = dlg.box.querySelector<HTMLButtonElement>("[data-lm-stop]")!;
  const line = dlg.box.querySelector<HTMLElement>("[data-lm-say]")!;
  const agree = dlg.box.querySelector<HTMLInputElement>("[data-lm-agree]")!;
  agree.focus({ preventScroll: true });
  wireAgree(agree, go, dlg.box.querySelector<HTMLElement>("[data-lm-need]")!);
  const unknown = say("cd-bad", copyHtml("보냈는지 확인하지 못했어요. 같은 것을 다시 사지 말고, 지갑의 거래 내역에서 먼저 확인해 주세요."));
  go.onclick = async () => {
    if (!agree.checked || go.disabled) return;
    // 두 번 눌러 두 번 사지 않게 — 누르는 즉시 막는다.
    const hold = (on: boolean) => { go.disabled = stop.disabled = agree.disabled = on; dlg.busy(on); };
    hold(true);
    line.className = ""; setCopyText(line, () => t("보내는 중…"));
    try {
      if (!(await deps.ensureUnlocked(t("살 때 내 몫을 서명하려면 지갑을 열어야 합니다.")))) { hold(false); line.textContent = ""; return; }
      // 11-10 점검 R3: 미리 본 값을 같이 넘긴다 — 러스트가 지금 값과 사토시까지 같을 때만 보낸다.
      const r = await deps.invoke<any>("swap_take_listing", { listing: rawOf(l), broadcast: true, passphrase: null, expect: chk });
      const txid = String(r?.txid ?? "");
      if (!txid) { finish(unknown); return; }
      finish(say("cd-good ok", copyHtml("보냈어요. 확정까지 몇 분 걸려요.")) + `<p class="meta lm-txid">${copyHtml("거래 번호")} <code translate="no">${esc(txid)}</code></p>`);
      onDone();
    } catch (e) {
      if (isSentUnknown(e)) { finish(unknown); return; }      // 보냈을 수도 있다 — 다시 사는 단추를 살리지 않는다.
      hold(false);
      line.className = "cd-bad"; line.textContent = deps.errText(e);
    }
  };
}

/* ── 내리기: 화면 안에서 한 번 더 묻기(창을 띄우지 않는다) ─────────────── */
function cancelFlow(l: ListingView, step: HTMLElement, deps: ListingDeps, onDone: () => void) {
  step.innerHTML =
    `<div class="lm-confirm" role="group"><p>${copyHtml("정말 내릴까요? 내리면 이 제안에 묶어 둔 자산을 내 지갑으로 되돌리는 거래를 보내요. 네트워크 수수료가 조금 들어요.")}</p>` +
    `<div class="row"><button type="button" data-lm-yes="1">${copyHtml("네, 내리기")}</button>` +
    `<button type="button" class="ghost" data-lm-no="1">${copyHtml("그만두기")}</button></div>` +
    `<p class="meta" data-lm-say="1" role="status"></p></div>`;
  const yes = step.querySelector<HTMLButtonElement>("[data-lm-yes]")!;
  const no = step.querySelector<HTMLButtonElement>("[data-lm-no]")!;
  const say = step.querySelector<HTMLElement>("[data-lm-say]")!;
  no.onclick = () => { step.innerHTML = ""; };
  yes.onclick = async () => {
    yes.disabled = true; no.disabled = true;
    if (!(await deps.ensureUnlocked(t("내리려면 지갑을 열어야 합니다.")))) { yes.disabled = false; no.disabled = false; return; }
    setCopyText(say, () => t("내리는 중…"));
    try {
      const r = await deps.invoke<any>("market_cancel_listing", { d: l.d, passphrase: null });
      const txid = String(r?.txid ?? "");
      step.innerHTML = `<p class="ok">${copyHtml("내렸어요.")}</p>` +
        (txid ? `<p class="meta lm-txid">${copyHtml("거래 번호")} <code translate="no">${esc(txid)}</code></p>` : "") +
        (r?.warn ? `<p class="meta warn">${esc(t(String(r.warn)))}</p>` : "");
      onDone();
    } catch (e) {
      if (isSentUnknown(e)) { step.innerHTML = `<p class="danger">${esc(deps.errText(e))}</p>`; return; }
      yes.disabled = false; no.disabled = false;
      say.innerHTML = `<span class="danger">${esc(deps.errText(e))}</span>`;
    }
  };
}

/* ── 장터 화면 ───────────────────────────────────────────────────── */
export function mountListingMarket(page: HTMLElement, deps: ListingDeps) {
  let tab: "browse" | "bought" | "mine" = "browse";
  let cat = "";
  let genre: MusicGenre | null = null;
  let musicView: "new" | "chart" | "digital" = "new";
  let seq = 0;
  const tabs = page.querySelector<HTMLElement>("#lm-tabs")!;
  const chips = page.querySelector<HTMLElement>("#lm-chips")!;
  const music = page.querySelector<HTMLElement>("#lm-music")!;
  const chart = page.querySelector<HTMLElement>("#lm-chart")!;
  const list = page.querySelector<HTMLUListElement>("#lm-list")!;
  const feature = page.querySelector<HTMLElement>("#lm-feature")!;
  const search = page.querySelector<HTMLInputElement>("#tr-query")!;
  const filterTitles = () => {
    const q = search.value.trim().toLowerCase();
    for (const row of [feature, ...list.children]) {
      const title = row.querySelector("h3, .lk-b-name b")?.textContent ?? "";
      row.classList.toggle("tr-filtered", !!q && !title.toLowerCase().includes(q));
    }
  };
  search.addEventListener("input", filterTitles);
  const say = page.querySelector<HTMLElement>("#lm-say")!;
  const refresh = page.querySelector<HTMLButtonElement>("#lm-refresh")!;

  /** 고른 칩이 좁은 화면에서 가장자리에 가리지 않게 가운데로. */
  const centerOn = (row: HTMLElement | null) => {
    const b = row?.querySelector<HTMLElement>("[aria-pressed='true'], select:has(option:checked:not(:disabled))");
    if (row && b && row.scrollWidth > row.clientWidth) row.scrollLeft += b.getBoundingClientRect().left - row.getBoundingClientRect().left - (row.clientWidth - b.offsetWidth) / 2;
  };
  const used = page.querySelector<HTMLElement>("#um-box");
  const bar = page.querySelector<HTMLElement>(".lm-strip")!;
  const scroll = page.querySelector<HTMLButtonElement>("#lm-scroll")!;
  const updateScroll = () => {
    const available = bar.clientWidth + (scroll.hidden ? 0 : scroll.offsetWidth);
    scroll.hidden = chips.offsetWidth <= available;
    const back = bar.scrollLeft >= bar.scrollWidth - bar.clientWidth - 1;
    scroll.classList.toggle("lm-back", back);
    scroll.setAttribute("aria-label", t(back ? "장터 메뉴 처음으로" : "장터 메뉴 더 보기"));
  };
  scroll.onclick = () => {
    bar.scrollLeft = scroll.classList.contains("lm-back") ? 0 : bar.scrollLeft + bar.clientWidth;
  };
  bar.addEventListener("scroll", updateScroll);
  const sizing = new ResizeObserver(updateScroll);
  for (const el of [bar, tabs, chips]) sizing.observe(el);
  const balance = page.querySelector<HTMLElement>("#tr-balance")!;
  const paintMoney = () => {
    const money = marketMoney(), n = money.balance;
    balance.hidden = n === null;
    balance.innerHTML = n === null ? "" : `${copyHtml("내 잔액")} ${esc(fmtRvn(n))} <small>${esc(money.approximate(n))}</small>`;
    page.querySelectorAll<HTMLElement>("[data-tr-rvn]").forEach(el => {
      el.textContent = money.approximate(Number(el.dataset.trRvn));
    });
  };
  document.addEventListener("market-money", paintMoney);

  const browse = (id: string) => {
    tab = "browse"; cat = id; genre = null; musicView = "new";
    void paint();
  };
  chips.innerHTML = CATEGORIES.map(([id, ko]) =>
    `<button type="button" data-lm-cat="${id}">${copyHtml(ko)}</button>`).join("") +
    `<select aria-label="${esc(t("그 밖"))}"><option value="" disabled>${copyHtml("그 밖")}</option>` +
    MORE.map(([id, ko]) => `<option value="${id}">${copyHtml(ko)}</option>`).join("") + "</select>";
  const more = chips.querySelector("select")!;
  more.onchange = () => browse(more.value);
  chips.querySelectorAll<HTMLElement>("[data-lm-cat]").forEach(b => {
    b.onclick = () => browse(b.dataset.lmCat!);
  });
  tabs.innerHTML = (deps.canBuy ? `<button type="button" data-lm-tab="bought">${copyHtml("구매 내역")}</button>` : "") +
    `<button type="button" data-lm-tab="mine">${copyHtml("내 판매 글")}</button>`;
  tabs.querySelectorAll<HTMLElement>("button").forEach(b => {
    b.onclick = () => { tab = b.dataset.lmTab === "mine" ? "mine" : "bought"; void paint(); };
  });
  const paintTabs = () => {
    const all = tab === "browse" && !cat;
    page.dataset.market = all ? "all" : tab === "browse" ? cat : tab;
    if (used) used.hidden = !(all || (tab === "browse" && cat === USED));
    more.value = tab === "browse" && MORE.some(([id]) => id === cat) ? cat : "";
    page.querySelectorAll<HTMLButtonElement>("[data-lm-cat], [data-lm-tab]").forEach(b => {
      b.setAttribute("aria-pressed", String(tab === "browse" ? b.dataset.lmCat === cat : b.dataset.lmTab === tab));
    });
    updateScroll();
    centerOn(bar);
    paintMoney();
  };

  // 11-10 「빠른가?」: 칸·종류를 누를 때마다 릴레이+체인 확인을 처음부터 다시 했다(한 번에 수 초).
  //   같은 칸은 1분 안에는 받아 둔 것을 곧바로 보인다. 사거나 내리면 비운다.
  const cache = new Map<string, { at: number; r: unknown }>();
  const FRESH_MS = 60_000;
  let hintExpiry: number | undefined;
  const hints = new Map<string, { at: number; result: ReturnType<typeof import("./product-buy").deliveryHint> }>();
  async function showDelivery(door: string, line: HTMLElement) {
    try {
      const { deliveryHint } = await import("./product-buy");
      if (!line.isConnected) return;
      const now = Date.now();
      for (const [key, hint] of hints) if (now - hint.at >= FRESH_MS) hints.delete(key);
      const hint = hints.get(door) ?? { at: now, result: deliveryHint(deps.invoke, door) };
      hints.set(door, hint);
      const { state, text } = await hint.result;
      if (!line.isConnected || Date.now() - hint.at >= FRESH_MS) return;
      const buy = feature.querySelector<HTMLElement>("[data-lm-prodbuy]")!;
      if (state === "off") setCopyText(buy, () => t("켜지면 받기로 구매"));
      line.dataset.live = state;
      setCopyText(line, () => t(text));
      // 열린 화면에서도 오래된 신호는 지운다. 다시 묻는 것은 다음 방문 때만.
      if (state !== "unknown") hintExpiry = window.setTimeout(() => {
        delete line.dataset.live;
        if (state === "off") setCopyText(buy, () => t("구매하기"));
        setCopyText(line, () => t("사면 파일을 이 앱에서 받아요"));
      }, hint.at + FRESH_MS - Date.now());
    } catch { /* 신호를 읽지 못하면 처음 안내 그대로 */ }
  }
  const head = refresh.closest<HTMLElement>(".lm-head")!;
  /** 올려 판 상품을 찾을 종류. 그 밖의 칸(게임·티켓 …)에는 없다. */
  const shelfKind = (): "all" | ProductCard["kind"] | null => (tab !== "browse" || !deps.canBuy ? null : cat === "" ? "all" : cat === "music" || cat === "book" ? cat : null);
  /** 올려 판 상품 단추: 「구매」 = 확인 창 바로 · 「자세히」·표지 = 상품 모습부터. 사는 화면은 누를 때 내려받는다. */
  const swapDone = () => { cache.clear(); deps.onPaid?.(); };
  const buyDeps = () => ({ onBought: deps.onPaid, invoke: deps.invoke, ensureUnlocked: deps.ensureUnlocked, errText: deps.errText, goBought: () => { tab = "bought"; void paint(); tabs.scrollIntoView({ block: "start" }); } });
  const wireProducts = (host: HTMLElement) => {
    const open = (b: HTMLElement, id: string, step: "look" | "buy") => void import("./product-buy-ui").then((m) => m.openProduct(id, buyDeps(), { step, back: b }));
    host.querySelectorAll<HTMLElement>("[data-lm-prodbuy]").forEach((b) => { b.onclick = () => open(b, String(b.dataset.lmProdbuy), "buy"); });
    host.querySelectorAll<HTMLElement>("[data-lm-look]").forEach((b) => { b.onclick = () => { const id = String(b.dataset.lmLook); if (!(host === chart && pickSide(id))) open(b, id, "look"); }; });
    if (host.querySelector("[data-pb-cover], [data-pb-hear]")) void import("./product-buy-ui").then((m) => { m.watchCovers(host, deps.invoke); m.wireHear(host, deps.invoke); });
  };
  /** 순위 옆 칸(넓은 창에서만) — 고른 것을 창 없이 그 자리에서. 올려 판 상품 = 상세, 맞교환 글 = 그 카드. 옆 칸이 안 보이는 폭이면 false. */
  const pickSide = (row: string, l?: ListingView): boolean => {
    const side = chart.querySelector<HTMLElement>("#lm-side");
    if (!side || getComputedStyle(side).display === "none") return false;
    chart.querySelectorAll<HTMLElement>(".lm-song").forEach((li) => { const on = li.dataset.lmRow === row; li.classList.toggle("lm-picked", on); li.querySelector(".lm-see")?.toggleAttribute("aria-current", on); });
    if (!l) { void import("./product-buy-ui").then((m) => m.paintSide(side, row, buyDeps())); return true; }
    if (side.dataset.at === row) return true;
    side.dataset.at = row; side.innerHTML = `<ul class="lm-list lm-one">${cardHtml(l, deps, "browse", "side")}</ul>`; wirePics(side);
    const b = side.querySelector<HTMLElement>("[data-lm-buy]"), step = side.querySelector<HTMLElement>("[data-lm-step]");
    if (b && step) b.onclick = () => void buyFlow(l, step, deps, swapDone, b);
    return true;
  };
  let fresh = false;
  const shelfSay = document.createElement("p"); shelfSay.className = "lm-shelf-say"; shelfSay.hidden = true; list.after(shelfSay);
  /** 올려 판 상품 안내 — 카드마다 되풀이하지 않고 목록 위에 한 번만. */
  const when = document.createElement("p"); when.className = "lm-when"; when.hidden = true; chart.before(when); setCopyText(when, () => t("노래·책·파일은 판매자 컴퓨터가 켜져 있을 때 받아요"));

  async function paint() {
    const my = ++seq;
    paintTabs();
    clearTimeout(hintExpiry);
    head.hidden = false;
    const heading = head.querySelector("h3")!;
    setCopyText(heading, () => t(tab === "bought" ? "구매 내역" : "노래·책·파일·작품"));
    say.classList.remove("lm-bought-empty", "tr-empty");
    feature.hidden = true; feature.replaceChildren();
    list.innerHTML = ""; list.hidden = false;
    shelfSay.hidden = true; shelfSay.innerHTML = ""; when.hidden = true;
    const want = shelfKind(), again = fresh; fresh = false;
    if (tab === "bought") {
      say.classList.remove("lm-noused");
      music.hidden = chart.hidden = true; music.innerHTML = chart.innerHTML = "";
      say.classList.remove("tr-empty"); setCopyText(say, () => t("산 파일을 확인하는 중…"));
      try {
        const n = await (await import("./product-buy-ui")).paintBought(list, buyDeps(), () => my === seq);
        if (my !== seq) return;
        filterTitles();
        say.classList.toggle("tr-empty", !n);
        if (n) {
          say.textContent = "";
          setCopyText(heading, () => tf("구매 내역 {0}개", n));
        } else {
          head.hidden = true;
          say.classList.add("lm-bought-empty");
          say.innerHTML = `<svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h16l1 13H3zM8 10V6a4 4 0 0 1 8 0v4"/></svg>` +
            `<strong>${copyHtml("아직 산 것이 없어요")}</strong><span>${copyHtml("이 앱에서 산 노래·책·파일이 여기에 보여요")}</span>` +
            `<button type="button">${copyHtml("장터 둘러보기")}</button>`;
          say.querySelector("button")!.onclick = () => browse("");
        }
      } catch (e) { if (my === seq) say.innerHTML = `<span class="danger">${copyHtml("산 파일을 읽지 못했어요.")} ${esc(deps.errText(e))}</span>`; }
      return;
    }
    if (tab === "browse" && cat === USED) {
      music.hidden = chart.hidden = list.hidden = true; music.innerHTML = chart.innerHTML = "";
      say.classList.add("tr-empty", "lm-noused"); setCopyText(say, () => t("이 종류에는 아직 없어요."));   // 물건이 있으면 CSS 가 감춘다
      return;
    }
    say.classList.remove("lm-noused");
    const shelf: Promise<ProductShelf | null> = want ? import("./product-announce").then((m) => m.loadShelf(deps.invoke, again)).catch(() => null) : Promise.resolve(null);
    music.hidden = chart.hidden = true; music.innerHTML = chart.innerHTML = "";
    setCopyText(say, () => t("장터 가져오는 중…"));
    let items: ListingView[];
    try {
      const key = tab === "mine" ? "mine" : `browse:${cat}`;
      const hit = cache.get(key);
      let r: unknown;
      if (hit && Date.now() - hit.at < FRESH_MS) r = hit.r;
      else {
        r = tab === "mine"
          ? await deps.invoke<unknown>("market_my_listings")
          : await deps.invoke<unknown>("market_browse", { category: cat || null, limit: 30 });
        cache.set(key, { at: Date.now(), r });
      }
      items = listOf(r);
    } catch (e) {
      if (my !== seq) return;
      say.innerHTML = `<span class="danger">${copyHtml(tab === "mine" ? "내 판매 글을 읽지 못했어요." : "장터를 읽지 못했어요.")} ${esc(deps.errText(e))}</span>`;
      return;
    }
    if (my !== seq) return;
    // 러스트가 종류로 거르지 않아도 화면이 한 번 더 거른다.
    if (tab === "browse" && cat) items = items.filter((l) => l.category === cat);
    // 올려 판 상품은 늦게 와도 목록을 기다리게 하지 않는다. 맞교환 글이 하나도 없을 때만 기다렸다가 빈 칸인지 정한다.
    let selection = marketSelection(null, want);
    // 「전체」는 잠깐(0.8초) 같이 기다린다 — 표지·미리듣기가 있는 상품이 맞교환 글 뒤로 밀려 첫 화면에서 안 보이지 않게. 늦으면 기다리지 않고 아래에 붙인다.
    if (!items.length && want) { selection = marketSelection(await shelf, want); if (my !== seq) return; }
    else if (want === "all" && tab === "browse") { selection = marketSelection(await Promise.race([shelf, new Promise<null>((r) => setTimeout(() => r(null), 800))]), want); if (my !== seq) return; }
    const early = selection.cards.length > 0 && want === "all";
    void shelf.then((s) => {
      if (my !== seq || !want || (s && !s.unread)) return;
      shelfSay.hidden = false;
      shelfSay.innerHTML = `${copyHtml("올려 판 노래·책·파일 일부를 지금은 못 읽었어요.")} <button type="button" class="ghost" data-lm-again="1">${copyHtml("다시 읽기")}</button>`;
      shelfSay.querySelector<HTMLElement>("[data-lm-again]")!.onclick = () => { fresh = true; void paint(); };
    });
    // 12-02 v4: 빈 상태는 카드 한 장(게임·열린 장터와 같은 모양).
    const none = !items.length && !selection.cards.length;
    say.classList.toggle("tr-empty", none);
    if (none) {
      setCopyText(say, () => t(tab === "mine" ? "아직 올린 판매 글이 없어요." : cat === "game" ? "바로 해 보는 게임은 이 화면 위쪽에 있어요." : cat ? "이 종류에는 아직 없어요." : "아직 파는 것이 없어요."));
      return;
    }
    say.textContent = "";
    // 살 수 있는 것이 위, 살 수 없는 것은 아래(회색).
    if (tab === "browse") items = [...items].sort((a, b) => Number(b.check.ok) - Number(a.check.ok) || b.publishedAt - a.publishedAt);
    list.innerHTML = items.map((l, i) => cardHtml(l, deps, tab === "mine" ? "mine" : "browse", String(i))).join("");
    wirePics(list);
    filterTitles();
    const redraw: { music?: (p: ProductCard[]) => void } = {};
    const addProducts = () => {
      const { cards, newest, official } = selection;
      if (!cards.length) return;
      const hero = want === "all" ? newest : undefined;
      when.hidden = !!hero && cards.length === 1;
      if (hero) {
        feature.innerHTML = featureHtml(hero);
        feature.hidden = false;
        wireProducts(feature);
        paintMoney();
        if (hero.door) void showDelivery(hero.door, feature.querySelector<HTMLElement>(".lm-delivery")!);
        if (cards.length === 1 && !items.length) {
          setCopyText(heading, () => t("노래·책·파일"));
          setCopyText(say, () => t("새 노래·책·파일이 올라오면 여기에 보여요"));
        }
      }
      // 추천 곡은 위에서 한 번만 보여 준다.
      const html = cards.filter(c => c !== hero).map(c => productCardHtml(c, official.has(c.productId))).join(""), off = list.querySelector(".lm-off");
      if (early) list.insertAdjacentHTML("afterbegin", html);
      else if (off) off.insertAdjacentHTML("beforebegin", html);
      else list.insertAdjacentHTML("beforeend", html);
      wireProducts(list); filterTitles(); redraw.music?.(cards);
    };
    if (selection.cards.length) addProducts();
    else if (want) void shelf.then(s => {
      if (my !== seq) return;
      selection = marketSelection(s, want);
      addProducts();
    });
    list.querySelectorAll<HTMLElement>("[data-lm-buy]").forEach((b) => {
      b.onclick = () => {
        const k = String(b.dataset.lmBuy);
        const step = list.querySelector<HTMLElement>(`[data-lm-step="${k}"]`);
        if (step) void buyFlow(items[Number(k)], step, deps, swapDone, b);
      };
    });
    list.querySelectorAll<HTMLElement>("[data-lm-cancel]").forEach((b) => {
      b.onclick = () => {
        const k = String(b.dataset.lmCancel);
        const step = list.querySelector<HTMLElement>(`[data-lm-step="${k}"]`);
        if (step) cancelFlow(items[Number(k)], step, deps, () => { cache.clear(); b.remove(); });
      };
    });
    if (want && want !== "all") void paintMusic(items, my, want, shelf, () => selection.cards, redraw);
  }

  /** 12-17 「노래」·「책·파일」 칸 — 최신(노래는 장르로 거르기) / 주간 많이 산 것. 카드는 다시 그리지 않고 가리기만 한다(사던 중인 확인 칸이 사라지지 않게). 순위는 눌렀을 때만 센다. */
  async function paintMusic(items: ListingView[], my: number, category: ProductCard["kind"], shelf: Promise<ProductShelf | null>, prods: () => ProductCard[], redraw: { music?: (p: ProductCard[]) => void }) {
    const m = await import("./market-music");
    if (my !== seq) return;
    const cardOf = (i: number) => list.querySelector<HTMLElement>(`[data-lm-key="${i}"]`);
    let drawn = 0;
    const draw = async () => {
      const mine = ++drawn, g = genre;
      const kind = musicView === "digital" ? "digital" : category;
      music.innerHTML = m.viewTabsHtml(musicView, category) + (kind === "music" ? m.genreChipsHtml(m.itemGenres([...items, ...prods()]), g) : "");
      music.hidden = false;
      music.querySelectorAll<HTMLElement>("[data-lm-view]").forEach(b => {
        b.onclick = () => {
          const view = b.dataset.lmView;
          musicView = view === "chart" || view === "digital" ? view : "new";
          void draw();
          music.querySelector<HTMLElement>(`[data-lm-view="${musicView}"]`)?.focus();
        };
      });
      music.querySelectorAll<HTMLElement>("[data-lm-genre]").forEach((b) => { b.onclick = () => { const v = b.dataset.lmGenre; genre = isMusicGenre(v) ? v : null; void draw(); music.querySelector<HTMLElement>(`[data-lm-genre="${genre ?? ""}"]`)?.focus({ preventScroll: true }); }; });
      centerOn(music.querySelector(".lm-genres"));
      items.forEach((l, i) => { const c = cardOf(i); if (c) c.hidden = !!g && m.genreOfItem(l) !== g; });
      list.querySelectorAll<HTMLElement>(".lm-prod").forEach((c) => { c.hidden = !!g && c.dataset.lmG !== g; });
      const ranking = musicView !== "new";
      list.hidden = ranking; chart.hidden = !ranking;
      if (!ranking) return;
      chart.innerHTML = `<p class="meta">${copyHtml("세는 중…")}</p>`;
      const view = await m.loadCharts(deps.invoke, () => shelf).then((v) => m.viewFor(v[kind], kind === "music" ? items : [], g), () => m.onlyNew(items, m.chartWeekOf(Date.now()), g));
      if (my !== seq || mine !== drawn) return;
      chart.innerHTML = m.chartHtml(view, items, g, prods(), kind);
      wireProducts(chart);
      const first = chart.querySelector<HTMLElement>("[data-lm-row]:not([data-lm-row=''])"), row = String(first?.dataset.lmRow ?? "");
      if (first) pickSide(row, row.startsWith("s:") ? items[Number(row.slice(2))] : undefined);
      chart.querySelectorAll<HTMLElement>("[data-lm-see]").forEach((b) => {
        b.onclick = () => {
          const i = Number(b.dataset.lmSee);
          if (pickSide(`s:${i}`, items[i])) return;
          musicView = "new"; genre = null; void draw();
          const c = cardOf(i);
          if (c) { c.tabIndex = -1; c.scrollIntoView({ block: "center" }); c.focus({ preventScroll: true }); }
        };
      });
    };
    redraw.music = () => { if (my === seq) void draw(); };
    void draw();
  }

  refresh.onclick = () => { cache.clear(); fresh = true; void paint(); }; // 「새로 읽기」는 늘 처음부터
  return {
    enter(open?: "browse" | "bought" | "mine") { if (open === "browse") return browse(""); if (open) tab = open; void paint(); },
  };
}

/* ── 맞교환 → 「장터에 올리기」 ─────────────────────────────────────── */
export function mountPublishForm(host: HTMLElement, offer: { hex: string; asset: string; amount: number; price: number }, deps: ListingDeps, goMarket: (tab: "browse" | "mine") => void) {
  const catOptions = LISTING_CATEGORIES.map(([id, ko]) => `<option value="${id}">${copyHtml(ko)}</option>`).join("");
  host.innerHTML =
    `<div class="lm-publish">` +
    `<button type="button" id="lm-pub-open">${copyHtml("장터에 올리기")}</button>` +
    `<div id="lm-pub-form" hidden>` +
    `<p class="meta">${copyHtml("이 제안을 장터에 올리면 누구나 보고 살 수 있어요. 산 사람이 RVN 을 붙여야 거래가 돼요.")}</p>` +
    `<label>${copyHtml("제목")}<input id="lm-pub-title" maxlength="100" autocomplete="off" placeholder="${esc(t("예: 1집 한정판"))}" /></label>` +
    `<label>${copyHtml("설명")}<textarea id="lm-pub-summary" rows="3" maxlength="300" placeholder="${esc(t("어떤 것인지 짧게 적어 주세요"))}"></textarea></label>` +
    `<label>${copyHtml("종류")}<select id="lm-pub-cat">${catOptions}</select></label>` +
    `<label id="lm-pub-genre-row">${copyHtml("장르(선택)")}<select id="lm-pub-genre"><option value="">${copyHtml("고르지 않음")}</option>${MUSIC_GENRES.map((g) => `<option value="${g}">${copyHtml(MUSIC_GENRE_LABELS[g])}</option>`).join("")}</select></label>` +
    `<label>${copyHtml("그림 주소 (없어도 돼요)")}<input id="lm-pub-image" maxlength="500" spellcheck="false" autocomplete="off" placeholder="ipfs://… · https://…" /></label>` +
    `<div class="row"><button type="button" class="ghost" id="lm-pub-preview">${copyHtml("미리 보기")}</button></div>` +
    `<p class="meta" id="lm-pub-say" role="status"></p>` +
    `</div>` +
    `<div id="lm-pub-check" hidden></div>` +
    `</div>`;
  const $ = <T extends HTMLElement>(id: string) => host.querySelector<T>("#" + id)!;
  const form = $("lm-pub-form"), check = $("lm-pub-check"), say = $("lm-pub-say");
  const catSel = $<HTMLSelectElement>("lm-pub-cat"), genreSel = $<HTMLSelectElement>("lm-pub-genre");
  catSel.onchange = () => { $("lm-pub-genre-row").hidden = catSel.value !== "music"; };
  const field = () => ({
    genre: catSel.value === "music" && isMusicGenre(genreSel.value) ? genreSel.value : null,
    title: $<HTMLInputElement>("lm-pub-title").value.trim(),
    summary: $<HTMLTextAreaElement>("lm-pub-summary").value.trim(),
    category: $<HTMLSelectElement>("lm-pub-cat").value || "other",
    image: $<HTMLInputElement>("lm-pub-image").value.trim(),
  });
  $("lm-pub-open").onclick = () => { $("lm-pub-open").hidden = true; form.hidden = false; $<HTMLInputElement>("lm-pub-title").focus(); };
  $("lm-pub-preview").onclick = () => {
    const f = field();
    if (!f.title) { setCopyText(say, () => t("제목을 적어 주세요.")); return; }
    if (!validImageAddress(f.image)) { setCopyText(say, () => t("그림 주소는 ipfs:// 나 https:// 로 시작해야 해요.")); return; }
    say.textContent = "";
    const preview: ListingView = {
      d: "", pubkey: "", eventId: "", title: f.title, summary: f.summary, category: f.category, asset: offer.asset,
      amount: offer.amount, priceRvn: offer.price, pay: null, outpoint: { txid: "", vout: 0 }, swap: null,
      image: f.image, publishedAt: 0, status: "", mine: true, check: { ok: true, reason: "" },
      ...(f.genre ? { genre: f.genre } : {}),
    };
    form.hidden = true;
    check.hidden = false;
    check.innerHTML =
      `<p class="meta">${copyHtml("아래처럼 보여요. 맞으면 「올리기」를 누르세요.")}</p>` +
      `<ul class="lm-list">${cardHtml(preview, deps, "preview")}</ul>` +
      `<div class="row"><button type="button" id="lm-pub-go">${copyHtml("올리기")}</button>` +
      `<button type="button" class="ghost" id="lm-pub-edit">${copyHtml("고치기")}</button></div>` +
      `<p class="meta" id="lm-pub-gosay" role="status"></p>`;
    wirePics(check);
    const go = $<HTMLButtonElement>("lm-pub-go"), edit = $<HTMLButtonElement>("lm-pub-edit"), gosay = $("lm-pub-gosay");
    edit.onclick = () => { check.hidden = true; check.innerHTML = ""; form.hidden = false; };
    go.onclick = async () => {
      if (deps.seedGuard && !(await deps.seedGuard(`${f.title}\n${f.summary}`))) return;
      go.disabled = true; edit.disabled = true;
      setCopyText(gosay, () => t("장터에 올리는 중…"));
      try {
        await deps.invoke<any>("market_publish_listing", {
          offerHex: offer.hex, title: f.title, summary: f.summary, category: f.category, image: f.image || null, genre: f.genre,
        });
        check.innerHTML = `<p class="ok">${copyHtml("장터에 올렸어요.")}</p>` +
          `<div class="row"><button type="button" class="ghost" id="lm-pub-see">${copyHtml("장터에서 보기")}</button></div>`;
        $("lm-pub-see").onclick = () => goMarket("mine");
      } catch (e) {
        go.disabled = false; edit.disabled = false;
        gosay.innerHTML = `<span class="danger">${esc(deps.errText(e))}</span>`;
      }
    };
  };
}

/* ── 내 소개 → 「내 글」 ────────────────────────────────────────────── */
let myPostsSeq = 0;
export async function paintMyPosts(host: HTMLElement, deps: Pick<ListingDeps, "invoke" | "errText">, openFeed: () => void): Promise<void> {
  const my = ++myPostsSeq;
  setCopyText(host, () => t("내 글 가져오는 중…"));
  let list: any[];
  try {
    const r = await deps.invoke<unknown>("talk_my_posts", { limit: 30 });
    list = Array.isArray(r) ? r.filter((e) => e && typeof e === "object") : [];
  } catch (e) {
    if (my !== myPostsSeq) return;
    host.innerHTML = `<p class="meta danger">${copyHtml("내 글을 읽지 못했어요.")} ${esc(deps.errText(e))}</p>`;
    return;
  }
  if (my !== myPostsSeq) return;
  if (!list.length) { host.innerHTML = `<p class="meta">${copyHtml("아직 올린 글이 없어요.")}</p>`; return; }
  const items = [...list].sort((a, b) => (num(b.created_at) ?? 0) - (num(a.created_at) ?? 0));
  host.innerHTML =
    `<ul class="lm-posts">` +
    items.map((e) => {
      const ms = (num(e.created_at) ?? 0) * 1000;
      const when = ms ? new Date(ms).toLocaleString() : "";
      return `<li><time class="meta">${esc(when)}</time><p translate="no">${esc(String(e.content ?? ""))}</p></li>`;
    }).join("") +
    `</ul><div class="row"><button type="button" class="ghost" id="lm-posts-feed">${copyHtml("피드에서 보기")}</button></div>`;
  host.querySelector<HTMLButtonElement>("#lm-posts-feed")!.onclick = openFeed;
}
