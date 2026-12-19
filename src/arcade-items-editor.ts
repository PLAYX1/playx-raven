/*
 * 「게임 올리기」의 「게임 안에서 팔 것」 표 — 이름·id·값을 적으면 게임 폴더에 rv-items.json 을 만들어 넣는다(서명하는 files[] 에 들어간다). (2026-12-17)
 * 이미 폴더에 있으면 읽어서 보여 준다. 파일은 「확인하기」를 누를 때만 쓴다(러스트 arcade_picked_items — 고른 폴더 · 이 이름 하나만).
 */
import { t, tf, copyHtml, setCopyText } from "./i18n";
import { fmtSats } from "./amount-ui";
import { scanOf, type FolderScan } from "./arcade-upload-rules";
import { ARCADE_ITEMS_LIMITS, GAME_SNIPPET, itemsTextOf, priceProblem, rangeOf, readItemsText, rvnField, suggestItemId, type ItemField, type ItemRow } from "./arcade-items";
import { rangeText } from "./arcade-items-ui";

type Invoke = <T = any>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const ICON_X = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>`;

/** 확인 칸에 보일 줄(값표가 없으면 빈 글). */
export function itemsConfirmRow(scan: FolderScan | null): string {
  const r = scan?.itemsText ? readItemsText(scan.itemsText) : null;
  if (!r || "problem" in r) return "";
  return `<div class="kv"><b>${copyHtml("게임 안에서 팔 것")}</b><span>${esc(tf("{0}개", r.items.length))} · ${esc(rangeText(rangeOf(r.items)!))}` +
    `</span></div><ul class="ar-iap-names">${r.items.map((i) => `<li><span translate="no">${esc(i.title)}</span><b>${esc(fmtSats(BigInt(i.priceSats)))}</b></li>`).join("")}</ul>`;
}

export function mountItemsEditor(box: HTMLElement, d: { invoke: Invoke; errText: (e: unknown) => string; getScan: () => FolderScan | null; setScan: (s: FolderScan) => void; /** 표에 고칠 값이 있나 — 있으면 「확인하기」를 끄고 초록 통과 줄을 숨긴다. */ onBad?: (bad: boolean) => void }) {
  const first = d.getScan()?.itemsText ?? "";
  const read = first ? readItemsText(first) : null;
  let rows: (ItemRow & { auto: boolean })[] = read && "items" in read ? read.items.map((i) => ({ title: i.title, id: i.id, price: rvnField(i.priceSats), auto: false })) : [];
  let dirty = false, tried = false;
  box.innerHTML =
    `<details class="ar-items"${first ? " open" : ""}><summary><b>${copyHtml("게임 안에서 팔 것 (없어도 돼요)")}</b></summary>` +
    `<p class="meta">${copyHtml("산 사람이 계속 쓸 수 있는 것(무기·스테이지 등)을 적어요. 무료 게임에도 넣을 수 있어요. 값 안에 레이븐볼트 이용료 1%가 들어 있어요.")}</p>` +
    (read && "problem" in read ? `<p class="danger">${copyHtml(read.problem)}</p>` : first ? `<p class="ok">${copyHtml("폴더에 있던 rv-items.json 을 읽었어요.")}</p>` : "") +
    `<div class="ar-items-rows" data-it-rows="1"></div>` +
    `<div class="row"><button type="button" class="ghost" data-it-add="1">${copyHtml("한 줄 더하기")}</button></div>` +
    `<p class="danger" data-it-say="1" role="status"></p>` +
    `<p class="meta">${copyHtml("고쳐 올릴 때 이미 판 것의 상품 코드는 바꾸지 마세요. 바꾸면 산 사람에게 다시 잠겨요.")} ${copyHtml("폴더에 rv-items/상품코드.png 그림이 있으면 장터와 확인 창에 함께 보여요.")}</p>` +
    `<details class="ar-items-dev"><summary>${copyHtml("게임 만드는 사람에게: 붙여 넣는 코드")}</summary>` +
    `<p class="meta">${copyHtml("게임은 id 만 보내요. 값과 이름은 이 표에서만 나오고, 결제 창은 레이븐볼트가 띄워요. 게임이 열릴 때 owns 로 먼저 물어 산 것을 열어 주세요.")}</p>` +
    `<p class="meta">${copyHtml("한 판마다 넣는 게임은 한 판을 받자마자 got 을 보내 주세요. 보내지 않는 게임은, 한 번 다시 돌려준 뒤부터 손님에게 받았는지 물어요.")}</p>` +
    `<div class="ar-code"><button type="button" class="ghost" data-it-copy="1">${copyHtml("코드 복사")}</button><pre translate="no"><code>${esc(GAME_SNIPPET)}</code></pre></div></details></details>`;
  const $ = <T extends HTMLElement>(s: string) => box.querySelector<T>(s)!;
  const say = (text: string) => { $("[data-it-say]").textContent = text; };
  const ERR = (f: ItemField) => `<small class="ar-it-err" data-it-err="${f}" role="status" hidden></small>`;
  /** 오류 글은 그 칸 바로 아래에. 적는 중에는 틀린 값만, 「확인하기」를 누른 뒤에는 빠진 칸까지 본다. */
  function mark() {
    const all = tried ? itemsTextOf(rows) : null, first = all && "problem" in all ? all : null;
    let bad = !!first;
    box.querySelectorAll<HTMLElement>("[data-it-row]").forEach((el) => {
      const i = Number(el.dataset.itRow), wrong = rows[i].price.trim() ? priceProblem(rows[i].price) : null;
      if (wrong) bad = true;
      (["title", "id", "price"] as const).forEach((f) => {
        const text = f === "price" && wrong ? wrong : first && first.row === i + 1 && first.field === f ? first.problem : "";
        const e = el.querySelector<HTMLElement>(`[data-it-err="${f}"]`)!, input = el.querySelector<HTMLInputElement>(`[data-it-${f}]`)!;
        e.hidden = !text; e.textContent = text && t(text);
        if (text) input.setAttribute("aria-invalid", "true"); else input.removeAttribute("aria-invalid");
      });
    });
    d.onBad?.(bad);
    return !bad;
  }

  function paint(focusLast = false) {
    const host = $("[data-it-rows]");
    host.innerHTML = (rows.length ? `<div class="ar-items-head" aria-hidden="true"><span>${copyHtml("이름")}</span><span>${copyHtml("상품 코드")}</span><span>${copyHtml("값 (RVN)")}</span></div>` : "") + rows.map((r, i) =>
      `<div class="ar-items-row" data-it-row="${i}">` +
      `<label><span>${copyHtml("이름")}</span><input data-it-title="1" maxlength="60" autocomplete="off" translate="no" value="${esc(r.title)}" />${ERR("title")}</label>` +
      `<label><span>${copyHtml("상품 코드")}</span><input data-it-id="1" maxlength="32" autocomplete="off" spellcheck="false" translate="no" value="${esc(r.id)}" />${ERR("id")}</label>` +
      `<label><span>${copyHtml("값 (RVN)")}</span><input data-it-price="1" inputmode="decimal" autocomplete="off" value="${esc(r.price)}" />${ERR("price")}</label>` +
      `<button type="button" class="ghost" data-it-del="1" aria-label="${esc(t("이 줄 지우기"))}" title="${esc(t("이 줄 지우기"))}">${ICON_X}</button></div>`).join("");
    host.querySelectorAll<HTMLElement>("[data-it-row]").forEach((el) => {
      const i = Number(el.dataset.itRow), r = rows[i], f = <T extends HTMLElement>(s: string) => el.querySelector<T>(s)!;
      const title = f<HTMLInputElement>("[data-it-title]"), id = f<HTMLInputElement>("[data-it-id]"), price = f<HTMLInputElement>("[data-it-price]");
      title.oninput = () => { r.title = title.value; dirty = true; say(""); if (r.auto) { r.id = title.value.trim() ? suggestItemId(title.value, i + 1, rows.filter((x) => x !== r).map((x) => x.id)) : ""; id.value = r.id; } mark(); };
      id.oninput = () => { r.id = id.value; r.auto = false; dirty = true; say(""); mark(); };
      price.oninput = () => { r.price = price.value; dirty = true; say(""); mark(); };
      f("[data-it-del]").onclick = () => { rows = rows.filter((x) => x !== r); dirty = true; say(""); paint(); };
    });
    mark();
    $<HTMLButtonElement>("[data-it-add]").disabled = rows.length >= ARCADE_ITEMS_LIMITS.items;
    if (focusLast) host.querySelector<HTMLInputElement>("[data-it-row]:last-child [data-it-title]")?.focus();
  }
  $("[data-it-add]").onclick = () => { if (rows.length < ARCADE_ITEMS_LIMITS.items) { rows.push({ title: "", id: "", price: "", auto: true }); paint(true); } };
  $("[data-it-copy]").onclick = async () => {
    const b = $("[data-it-copy]");
    try { await navigator.clipboard.writeText(GAME_SNIPPET); setCopyText(b, () => t("복사했어요")); } catch { setCopyText(b, () => t("복사하지 못했어요")); }
  };
  paint();

  return {
    /** 「확인하기」 직전: 고친 것이 있으면 폴더에 쓰고 폴더를 다시 잰다. 거짓 = 표에 고칠 것이 있다. */
    async commit(): Promise<boolean> {
      say("");
      if (!dirty) return true;
      const made = itemsTextOf(rows);
      const open = () => { $<HTMLDetailsElement>("details").open = true; box.scrollIntoView({ block: "center" }); };
      if ("problem" in made) { tried = true; open(); mark(); box.querySelector<HTMLElement>("[aria-invalid]")?.focus(); return false; }
      if (made.text !== (d.getScan()?.itemsText ?? "")) {
        try {
          const next = scanOf(await d.invoke("arcade_picked_items", { text: made.text }));
          if (!next) throw new Error(t("폴더를 읽지 못했어요."));
          d.setScan(next);
        } catch (e) { open(); say(d.errText(e)); return false; }
      }
      dirty = false;
      return true;
    },
  };
}
