/*
 * 게임 안 아이템 — 장터 화면 조각: 카드·상세의 「게임 안에서 살 것 있음」과 값 범위 · 결제 확인 창 → 보내기. (2026-12-17)
 * 🔴 보내는 길은 arcade-pay.ts payArcade 하나(한 판 넣기와 같은 길): 값표를 다시 확인 → 러스트 준비 → 확인 창(사람이 눌러야) → 지갑 열기 → 보내기.
 *    러스트가 서명 문서·값표를 스스로 다시 받아 값을 정한다. 「묻지 않기」는 없다.
 * 🔴 판매자가 적은 이름은 번역하지 않는다(translate="no").
 */
import { tf, copyHtml } from "./i18n";
import { fmtSats } from "./amount-ui";
import { bytesOfBase64, coverUrl, itemImageUrl, type ArcadeProduct } from "./arcade-model";
import { docHashOf, prepareItemPay, rangeOf, sellsInside, tableOf, type ArcadeItem, type ArcadeItems, type ItemAnswer, type ItemRange } from "./arcade-items";
import { otherHtml, paidLine, payArcade, showLost, showResult, txHtml, unsureHtml, type PayDeps } from "./arcade-pay";

type Invoke = <T = any>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const ICON_BAG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.5 8.5h13l1 11h-15z"/><path d="M8.8 8.5V7a3.2 3.2 0 0 1 6.4 0v1.5"/></svg>`;

export const rangeText = (r: ItemRange): string => r.min === r.max ? fmtSats(BigInt(r.min)) : `${fmtSats(BigInt(r.min)).replace(/\s*RVN$/, "")}~${fmtSats(BigInt(r.max))}`;

/** 값표(확인된 것만) 기억 — 열쇠는 문서 CID(바뀌면 새 문서). 못 받은 것은 기억하지 않는다(판매자 컴퓨터가 켜지면 다시). */
const tables = new Map<string, ArcadeItems>();
export async function loadTable(invoke: Invoke, p: ArcadeProduct): Promise<ArcadeItems | null> {
  if (!sellsInside(p)) return null;
  const had = tables.get(p.docCid);
  if (had) return had;
  try {
    const bytes = bytesOfBase64(await invoke<string>("arcade_items_table", { docCid: p.docCid, docHash: docHashOf(p) }));
    const table = bytes && tableOf(p, bytes);
    if (table) tables.set(p.docCid, table);
    return table || null;
  } catch { return null; }
}

/** 카드의 알약(상세는 paintItemList 의 한 줄이 같은 말을 한다). 값 범위는 값표를 받은 뒤 채운다(fillRanges) — 못 받으면 「있음」만. */
export const itemsPill = (p: ArcadeProduct): string => !sellsInside(p) ? "" :
  `<span class="ar-iap" data-ar-iap="${esc(p.id)}">${ICON_BAG}<span>${copyHtml("게임 안에서 살 것 있음")}</span></span><span class="ar-iap-range" data-ar-iap-range="${esc(p.id)}" hidden></span>`;
export async function fillRanges(root: HTMLElement, invoke: Invoke, find: (id: string) => ArcadeProduct | undefined): Promise<void> {
  const spots = [...root.querySelectorAll<HTMLElement>("[data-ar-iap-range][hidden]")];
  // 한 번에 셋까지만 물어본다(게임이 많아도 노드·사이트를 몰아치지 않게).
  await Promise.all([0, 1, 2].map(async () => {
    for (let el = spots.shift(); el; el = spots.shift()) {
      const p = find(el.dataset.arIapRange || ""), table = p && el.isConnected ? await loadTable(invoke, p) : null;
      const r = table && rangeOf(table.items.values());
      if (r) { el.textContent = rangeText(r); el.hidden = false; }
    }
  }));
}

/** 산 것 묻기 — 값표의 물건을 **한 번에 묶어** 묻고 잠깐 기억한다(물건이 50개여도 노드에 묻는 것은 한 번). 🔴 영수증(러스트)에서만. */
export type Owned = { has(id: string): boolean | null; txid(id: string): string | null };
const OWNED_MS = 30_000;
const ownedNow = new Map<string, { at: number; list: Promise<Owned> }>();
export function readOwned(invoke: Invoke, p: ArcadeProduct, table: ArcadeItems, fresh = false): Promise<Owned> {
  const had = ownedNow.get(p.docCid);
  if (!fresh && had && Date.now() - had.at < OWNED_MS) return had.list;
  const list = invoke<any>("arcade_item_owned", { productKey: p.id, itemIds: [...table.items.keys()] }).then((r): Owned => {
    const own = new Set<string>(Array.isArray(r?.owned) ? r.owned : []), un = new Map<string, string | null>((Array.isArray(r?.unsure) ? r.unsure : []).map((x: any) => [String(x?.id), x?.txid ?? null]));
    return { has: (id) => own.has(id) ? true : un.has(id) ? null : false, txid: (id) => un.get(id) ?? null };
  });
  const row = { at: Date.now(), list };
  ownedNow.set(p.docCid, row);
  list.catch(() => { if (ownedNow.get(p.docCid) === row) ownedNow.delete(p.docCid); });
  return list;
}

/** 상세의 목록: 그림(있으면) · 이름 · 값 · 「샀어요」·「확인 못 함」. 값표를 못 받았으면 그렇다고 말한다. */
export async function paintItemList(box: HTMLElement, invoke: Invoke, p: ArcadeProduct): Promise<void> {
  if (!sellsInside(p)) { box.innerHTML = ""; return; }
  const table = await loadTable(invoke, p);
  if (!box.isConnected) return;
  if (!table) { box.innerHTML = `<p class="meta">${copyHtml("게임 안에서 파는 것의 값은 지금 받을 수 없어요.")}</p>`; return; }
  const list = [...table.items.values()], range = rangeOf(table.items.values());
  const own = await readOwned(invoke, p, table).catch(() => null);
  if (!box.isConnected) return;
  const state = (i: ArcadeItem) => own?.has(i.id) === true ? `<b class="ar-own">${copyHtml("샀어요")}</b>` : own?.has(i.id) === null ? `<b class="ar-unsure">${copyHtml("확인 못 함")}</b>` : `<b>${esc(fmtSats(BigInt(i.priceSats)))}</b>`;
  const wasOpen = box.querySelector("details")?.open ?? false;
  box.innerHTML = `<details class="ar-iap-list"${wasOpen ? " open" : ""}><summary>${ICON_BAG}<span>${esc(tf("게임 안에서 살 것 {0}개", list.length))}</span>${range ? `<b>${esc(rangeText(range))}</b>` : ""}</summary><ul>` +
    list.map((i) => { const u = itemImageUrl(p, i.id); return `<li><i class="ar-iap-pic">${ICON_BAG}${u ? `<img src="${esc(u)}" alt="" loading="lazy">` : ""}</i><span translate="no">${esc(i.title)}</span>${state(i)}</li>`; }).join("") +
    `</ul><p class="meta">${copyHtml("이 컴퓨터에서 계속 쓸 수 있어요. 사는 단추는 게임 안에 있고, 살 때마다 내가 확인해요.")}</p>` +
    (own && list.some((i) => own.has(i.id) === null) ? `<p class="meta">${copyHtml("「확인 못 함」은 산 기록이 있는데 지금 지갑에서 그 거래를 찾지 못한 것이에요. 다시 사지 말고, 살 때 쓰던 지갑인지 먼저 봐 주세요.")}</p>` : "") + `</details>`;
  box.querySelectorAll("img").forEach((i) => { i.onerror = () => i.remove(); });
}

/** 아이템 하나 사기. 사람이 확인 창에서 누르기 전에는 아무것도 보내지 않는다. */
export async function buyItem(p: ArcadeProduct, table: ArcadeItems, item: ArcadeItem, d: PayDeps): Promise<ItemAnswer> {
  d.say.hidden = true; d.say.innerHTML = "";
  let plan;
  try { plan = prepareItemPay(p, table, item.id); } catch { showResult(d.say, `<p class="danger">${copyHtml("게임의 값표를 다시 확인하지 못해 결제를 준비하지 않았어요.")}</p>`); return { owned: false, reason: "failed" }; }
  const r = await payArcade(plan, d, {
    title: "게임 안에서 사기", from: p.title, payToName: p.sellerName, payToVerified: p.verified, image: itemImageUrl(p, item.id) ?? coverUrl(p),
    extraNote: "이 컴퓨터에서 계속 쓸 수 있어요. 컴퓨터를 바꾸거나 앱을 새로 깔면 되살리지 못할 수 있어요.",
  });
  if (r.kind === "declined") { d.say.hidden = true; d.say.innerHTML = ""; return { owned: false, reason: "declined" }; }
  await readOwned(d.invoke, p, table, true).catch(() => null);
  if (r.kind === "paid") { showResult(d.say, `<p class="ok">${copyHtml("샀어요. 게임에서 바로 쓸 수 있어요.")}</p>${paidLine(r)}${txHtml(r.txid)}`); return { owned: true }; }
  if (r.kind === "have") { showResult(d.say, `<p class="ok">${copyHtml("이미 산 것이라 다시 보내지 않았어요.")}</p>${txHtml(r.txid)}`); return { owned: true }; }
  if (r.kind === "lost") showLost(d.say, r.retire, d.errText);
  else if (r.kind === "other") showResult(d.say, otherHtml(r.txid));
  else if (r.kind === "unsure" || r.kind === "ask") showResult(d.say, unsureHtml(r.txid, "보낸 것이 확인되면 다음에 게임을 열 때 바로 쓸 수 있어요."));
  else showResult(d.say, `<p class="danger">${esc(r.say)}</p>`);
  return { owned: false, reason: r.kind === "failed" ? "failed" : "unavailable" };
}
