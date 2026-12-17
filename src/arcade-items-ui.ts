/*
 * 게임 안 아이템 — 장터 화면 조각: 카드·상세의 「게임 안에서 살 것 있음」과 값 범위 · 결제 확인 창 → 보내기. (2026-12-17)
 * 🔴 보내는 길은 여기 buyItem 하나: 값표를 다시 확인 → 공통 결제 확인 시트(사람이 눌러야) → 지갑 열기 → 러스트 arcade_item_pay.
 *    러스트가 서명 문서·값표를 스스로 다시 받아 맞춘 뒤에만 보낸다. 「묻지 않기」는 없다.
 * 🔴 판매자가 적은 이름은 번역하지 않는다(translate="no").
 */
import { t, tf, copyHtml, setCopyText } from "./i18n";
import { fmtSats } from "./amount-ui";
import { bytesOfBase64, type ArcadeProduct } from "./arcade-model";
import { docHashOf, prepareItemPay, rangeOf, sellsInside, tableOf, type ArcadeItem, type ArcadeItems, type ItemAnswer, type ItemRange } from "./arcade-items";
import type { PaySheet } from "./pay-confirm";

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

/** 카드·상세의 알약. 값 범위는 값표를 받은 뒤 채운다(fillRanges) — 못 받으면 「있음」만. */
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

/** 상세의 목록: 이름 · 값 · 「샀어요」. 값표를 못 받았으면 그렇다고 말한다. */
export async function paintItemList(box: HTMLElement, invoke: Invoke, p: ArcadeProduct): Promise<void> {
  if (!sellsInside(p)) { box.innerHTML = ""; return; }
  const table = await loadTable(invoke, p);
  if (!box.isConnected) return;
  if (!table) { box.innerHTML = `<p class="meta">${copyHtml("게임 안에서 파는 것의 값은 지금 받을 수 없어요.")}</p>`; return; }
  const list = [...table.items.values()];
  const own = new Set(await invoke<string[]>("arcade_item_owned", { productKey: p.id, itemIds: list.map((i) => i.id) }).catch(() => [] as string[]));
  if (!box.isConnected) return;
  box.innerHTML = `<details class="ar-iap-list"${list.length <= 5 ? " open" : ""}><summary>${esc(tf("게임 안에서 살 것 {0}개", list.length))}</summary><ul>` +
    list.map((i) => `<li><span translate="no">${esc(i.title)}</span><b>${own.has(i.id) ? copyHtml("샀어요") : esc(fmtSats(BigInt(i.priceSats)))}</b></li>`).join("") +
    `</ul><p class="meta">${copyHtml("한 번 사면 계속 열려요. 사는 단추는 게임 안에 있고, 살 때마다 내가 확인해요.")}</p></details>`;
}

export type BuyDeps = {
  invoke: Invoke; ensureUnlocked: (why: string) => Promise<boolean>; errText: (e: unknown) => string;
  confirmPay: (s: PaySheet) => Promise<boolean>;
  /** 게임 위 작은 칸(진행·결과 글). */ say: HTMLElement;
  /** 아직 이 게임 판이 열려 있나 — 닫혔으면 보내지 않는다. */ alive: () => boolean;
};
/** 아이템 하나 사기. 사람이 확인 창에서 누르기 전에는 아무것도 보내지 않는다. */
export async function buyItem(p: ArcadeProduct, table: ArcadeItems, item: ArcadeItem, d: BuyDeps): Promise<ItemAnswer> {
  const { say } = d;
  const show = (html: string) => {
    say.hidden = false;
    say.innerHTML = `<div class="ar-confirm ar-iap-say" role="status"><div>${html}</div><button type="button" class="ghost" data-ar-iap-close="1">${copyHtml("닫기")}</button></div>`;
    say.querySelector<HTMLElement>("[data-ar-iap-close]")!.onclick = () => { say.hidden = true; say.innerHTML = ""; };
  };
  say.hidden = true; say.innerHTML = "";
  let plan;
  try { plan = prepareItemPay(p, table, item.id); } catch { show(`<p class="danger">${copyHtml("게임의 값표를 다시 확인하지 못해 결제를 준비하지 않았어요.")}</p>`); return { owned: false, reason: "failed" }; }
  const yes = await d.confirmPay({
    title: "게임 안에서 사기", receive: plan.title, from: p.title, qty: null, priceAtoms: plan.priceAtoms, feeAtoms: plan.feeAtoms, feeIncluded: true,
    payTo: plan.payTo, payToName: p.sellerName, payToVerified: p.verified, armMs: 700,
    extraNote: "한 번 사면 이 컴퓨터에서 계속 열려요. 공개 장부에는 무엇을 샀는지 적히지 않아서, 컴퓨터를 바꾸거나 앱을 새로 깔면 되살리지 못할 수 있어요.",
  });
  if (!yes || !d.alive()) return { owned: false, reason: "declined" };
  if (!(await d.ensureUnlocked(t("RVN을 보내려면 지갑을 열어야 합니다."))) || !d.alive()) return { owned: false, reason: "declined" };
  say.hidden = false; setCopyText(say, () => t("보내는 중…"));
  const unsure = () => { show(`<p class="danger">${copyHtml("보냈는지 확인하지 못했어요. 다시 내지 말고, 지갑의 거래 내역에서 먼저 확인해 주세요.")}</p><p class="meta">${copyHtml("보낸 것이 확인되면 다음에 게임을 열 때 저절로 열려요.")}</p>`); return { owned: false, reason: "failed" } as const; };
  try {
    const r = await d.invoke<any>("arcade_item_pay", { requestId: crypto.randomUUID(), docCid: plan.docCid, docHash: plan.docHash, itemId: plan.itemId,
      priceAtoms: plan.priceAtoms, title: plan.title, payTo: plan.payTo, passphrase: null });
    const txid = String(r?.txid ?? "");
    if (!/^[0-9a-f]{64}$/i.test(txid)) return unsure();
    show(`<p class="ok">${copyHtml(r?.replayed ? "이미 산 것이라 다시 보내지 않았어요." : "샀어요. 게임에서 바로 열려요.")}</p><p class="meta ar-txid">${copyHtml("거래 번호")} <code translate="no">${esc(txid)}</code></p>`);
    return { owned: true };
  } catch (e) {
    if (/SENT_UNKNOWN/.test(String((e as Error)?.message ?? e))) return unsure();
    show(`<p class="danger">${esc(d.errText(e))}</p>`);
    return { owned: false, reason: "failed" };
  }
}
