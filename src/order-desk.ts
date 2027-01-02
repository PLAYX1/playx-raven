/* 「들어온 주문」 위 칸 — 확인이 필요한 돈 · 택배 보낼 곳(12-28 · src-tauri/src/order_desk.rs). 손님 질문은 「손님 쪽지」 탭(shop-talk.ts) 한 곳에 모인다.
 *
 * 🔴 받는 곳은 이 컴퓨터 파일에만 있다. 라비·진단·콘솔에 넘기지 않는다.
 * 🔴 손님 글은 남이 쓴 글이다 — 전부 escape 하고 링크로 만들지 않는다.
 * 🔴 1분마다 다시 읽어도 적던 답·송장번호를 지우지 않는다(적는 중이면 다시 그리지 않는다).
 */
import { DICT } from "./dict";
import { t, tf } from "./i18n";
import { ORDER_DESK_COPY } from "./order-desk-copy";
import { mountShipBulk } from "./ship-bulk";

for (const [source, values] of Object.entries(ORDER_DESK_COPY)) {
  (["en", "ja", "zh"] as const).forEach((language, index) => { DICT[language][source] ??= values[index]; });
}

type Ship = { name: string; phone: string; address: string; memo: string; refund?: string };
type Order = { order: string; at: number; items: { name?: string; qty?: number }[]; ship: Ship; got_at: number; sent: { carrier: string; number: string } | null };
/** 돈은 왔는데 모자라거나 늦은 주문 — 사장이 정한다. */
type Check = { order: string; at: number; items: Order["items"]; ship: Ship | null; got: number; want: number; short: boolean; gone?: boolean };
export type DeskView = { orders: Order[]; check: Check[]; carriers: string[]; broken?: string | null; /** 대화 주문 기록이 깨져 새로 시작했다(옮겨 둔 파일 이름) */ chat_broken?: string | null; /** 대화로 온 주문 → 그 손님 대화 */ chats?: Record<string, string> };
export type OrderDeskDeps = {
  invoke: <T = any>(name: string, args?: Record<string, unknown>) => Promise<T>;
  errText: (e: unknown) => string;
  escapeHtml: (s: string) => string;
  sure: (question: string) => Promise<boolean>;
  /** 환불 칸을 연다(받은 돈이 채워진다). 보내는 것은 사장이 누른다. */
  refund: (order: string, got: number) => void;
  /** 그 손님과의 대화를 연다. */
  chat?: (key: string) => void;
};

/** 30000.5 → 「30,000.5」 */
const rvn = (n: number) => Number(n).toLocaleString("en-US", { maximumFractionDigits: 8 });
const nowUnix = () => Math.floor(Date.now() / 1000);
/** 택배 접수 칸에 그대로 붙일 글. */
export const shipText = (s: Ship): string => [s.name, s.phone, s.address, s.memo].filter(Boolean).join("\n");

/** 엑셀·택배 접수표에 붙일 표(탭으로 나눔). 손님 글이 엑셀 식으로 읽히지 않게 앞에 ' 를 붙인다. */
export const shipTable = (orders: Pick<Order, "items" | "ship">[]): string => {
  // 엑셀은 `"` 로 시작하는 칸을 다음 `"` 까지 한 칸으로 읽어 여러 손님 줄이 섞인다 — 감싸고 안의 것은 두 번 쓴다.
  const cell = (s: string) => { const v = s.replace(/[\t\r\n]+/g, " ").trim(), w = /^[=+\-@]/.test(v) ? `'${v}` : v; return w.includes('"') ? `"${w.replace(/"/g, '""')}"` : w; };
  // 숫자만 적은 번호는 엑셀이 수로 바꿔 앞의 0 을 지운다. 줄표를 넣어 글자로 둔다.
  const phone = (s: string) => { const v = s.replace(/\s+/g, ""); if (!/^\d{8,}$/.test(v)) return s; const n = v.length === 8 ? 4 : /^02\d{7,8}$/.test(v) ? 2 : 3; return [v.slice(0, n), v.slice(n, -4), v.slice(-4)].filter(Boolean).join("-"); };
  return orders.map((o) => [o.ship.name, phone(String(o.ship.phone || "")), o.ship.address, o.items.map((i) => `${i.name || ""} x${i.qty ?? 1}`).join(", "), o.ship.memo].map((s) => cell(String(s || ""))).join("\t")).join("\n");
};

export function deskHtml(v: DeskView, esc: (s: string) => string): string {
  const what = (o: { items: Order["items"] }) => (o.items || []).map((i) => `${esc(String(i.name || ""))} × ${esc(String(i.qty ?? 1))}`).join(", ");
  const form = (o: Order, hidden: boolean) => `<span data-odform="${esc(o.order)}" ${hidden ? "hidden" : ""} style="display:${hidden ? "none" : "contents"}">
           <select data-odc="${esc(o.order)}" aria-label="${esc(t("택배사"))}">${v.carriers.map((c) => `<option ${o.sent?.carrier === c ? "selected" : ""}>${esc(c)}</option>`).join("")}</select>
           <input data-odn="${esc(o.order)}" inputmode="numeric" placeholder="${esc(t("송장번호"))}" aria-label="${esc(t("송장번호"))}" style="width:170px" />
           <button type="button" data-ods="${esc(o.order)}">${esc(t("송장 넣기"))}</button></span>`;
  const talk = (order: string) => v.chats?.[order] ? `<button type="button" class="ghost" data-odchat="${esc(order)}">${esc(t("대화하기"))}</button>` : "";
  const checkCard = (o: Check) => `<div class="od-row" style="border-top:1px solid var(--line);padding:12px 0">
      <b>${what(o)}</b>
      <div class="warn">${esc(t(o.gone ? "물건이나 자리가 다른 손님에게 먼저 갔어요" : o.short ? "돈이 모자라게 왔어요" : "정한 시간이 지난 뒤 돈이 왔어요"))}</div>
      <div>${esc(tf("받은 돈 {0} RVN", rvn(o.got)))}${o.want > 0 ? ` · ${esc(tf("받을 돈 {0} RVN", rvn(o.want)))}` : ""}</div>
      ${o.ship ? `<div style="white-space:pre-wrap;overflow-wrap:anywhere;user-select:text">${esc(shipText(o.ship))}</div>` : ""}
      <div class="row" style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap">${o.short && v.chats?.[o.order] ? talk(o.order).replace('class="ghost" ', "") : ""}<button type="button" class="${o.short ? "ghost" : ""}" data-odok="${esc(o.order)}">${esc(t("이대로 받기"))}</button>
      <button type="button" class="ghost" data-odrefund="${esc(o.order)}">${esc(t("환불"))}</button>
      <button type="button" class="ghost" data-odclose="${esc(o.order)}">${esc(t("목록에서 내리기"))}</button>${o.short ? "" : talk(o.order)}</div>
    </div>`;
  const orderCard = (o: Order) => `<div class="od-row" style="border-top:1px solid var(--line);padding:12px 0">
      <b>${what(o)}</b>
      <div style="white-space:pre-wrap;overflow-wrap:anywhere;user-select:text">${esc(shipText(o.ship))}</div>
      <div class="row" style="margin-top:8px;display:flex;gap:8px;align-items:center;flex-wrap:wrap">${o.sent
        ? `<span class="meta">${esc(tf("보냈어요 · {0} {1}", o.sent.carrier, o.sent.number))}${o.got_at ? ` · ${esc(t("손님이 받았어요"))}` : ""}</span>`
        + `<button type="button" class="ghost" data-odfix="${esc(o.order)}">${esc(t("송장 고치기"))}</button>` + form(o, true)
        : form(o, false)}
        <button type="button" class="ghost" data-odcopy="${esc(o.order)}">${esc(t("받는 곳 복사"))}</button>${talk(o.order)}${o.sent ? "" : `<button type="button" class="ghost" data-odclose="${esc(o.order)}">${esc(t("목록에서 내리기"))}</button>`}</div>
    </div>`;
  const wait = v.orders.filter((o) => !o.sent), sent = v.orders.filter((o) => o.sent);
  return (v.broken ? `<p class="warnbox">${esc(tf("주문 서랍 파일이 깨져서 따로 옮겨 두고 새로 시작했어요 · {0}", v.broken))}</p>` : "")
    + (v.chat_broken ? `<p class="warnbox">${esc(tf("대화 주문 기록이 깨져서 따로 옮겨 두고 새로 시작했어요. 그전에 대화로 온 주문은 소식이 저절로 가지 않으니 손님에게 직접 알려 주세요 · {0}", v.chat_broken))}</p>` : "")
    + (v.check.length ? `<div class="card"><h3>${esc(t("확인이 필요한 돈"))}</h3>${v.check.map(checkCard).join("")}</div>` : "")
    + (v.orders.length ? `<div class="card"><h3>${esc(t("보낼 곳"))}</h3>
      <p class="meta">${esc(tf("보내지 않은 주문 {0}건", wait.length))} · ${esc(t("보낸 뒤 90일이 지나면 이 목록에서 받는 곳이 지워져요. 대화로 온 주문은 잠긴 쪽지에 남아요."))}</p>
      ${wait.length > 1 ? `<button type="button" class="ghost" data-odall="1">${esc(t("보낼 곳 모두 복사(엑셀에 붙이기)"))}</button>` : ""}
      ${wait.map(orderCard).join("")}${sent.length ? `<details><summary>${esc(t("발송함"))} ${sent.length}</summary>${sent.map(orderCard).join("")}</details>` : ""}</div>` : "")
    + `<p class="meta" id="od-say" role="status"></p>`;
}

export function wireOrderDesk(d: OrderDeskDeps): { refresh: () => Promise<void> } {
  let drawn = "";
  const bulk = mountShipBulk({ invoke: d.invoke, errText: d.errText, escapeHtml: d.escapeHtml, refresh: () => refresh() });
  const say = (text: string) => { const el = document.getElementById("od-say"); if (el) el.textContent = text; };
  const typing = (box: HTMLElement) => [...box.querySelectorAll<HTMLInputElement>("input")].some((i) => i.value.trim() !== "" || i === document.activeElement);

  async function refresh(force = false): Promise<void> {
    const box = document.getElementById("od-box");
    if (!box) return;
    let v: DeskView;
    try { v = await d.invoke<DeskView>("od_list"); }
    catch (e) { if (!typing(box)) { drawn = ""; box.innerHTML = `<p class="warnbox">${d.escapeHtml(d.errText(e))}</p>`; } return; }
    bulk.show(v);
    const badge = document.getElementById("od-badge");
    if (badge) { const n = v.check.length; badge.hidden = !n; badge.textContent = `! ${n}`; }
    const html = v.orders.length || v.check.length || v.broken || v.chat_broken ? deskHtml(v, d.escapeHtml) : "";
    if (!force && (html === drawn || typing(box))) return;
    drawn = html;
    const opened = [...box.querySelectorAll("details")].map((x) => x.open);
    box.innerHTML = html;
    box.querySelectorAll("details").forEach((x, i) => { x.open = !!opened[i]; });
    const on = (key: string, run: (id: string) => Promise<void>) => box.querySelectorAll<HTMLButtonElement>(`[data-${key}]`).forEach((b) => {
      b.onclick = async () => {
        b.disabled = true;
        try { await run(b.dataset[key]!); } catch (e) { say(d.errText(e)); } finally { b.disabled = false; }
      };
    });
    const field = <T extends Element>(key: string, id: string) => box.querySelector<T>(`[data-${key}="${CSS.escape(id)}"]`);
    on("ods", async (order) => {
      await d.invoke("od_ship", { order, carrier: field<HTMLSelectElement>("odc", order)?.value || "", number: field<HTMLInputElement>("odn", order)?.value || "", nowUnix: nowUnix() });
      await refresh(true);
    });
    on("odfix", async (order) => {
      const el = box.querySelector<HTMLElement>(`[data-odform="${CSS.escape(order)}"]`);
      if (el) { el.hidden = false; el.style.display = "contents"; field<HTMLInputElement>("odn", order)?.focus(); }
    });
    on("odok", async (order) => {
      const o = v.check.find((x) => x.order === order);
      if (!o || !(await d.sure(tf("받은 돈 {0} RVN으로 이 주문을 받을까요?", rvn(o.got))))) return;
      await d.invoke("order_accept", { address: order });
      await refresh(true);
    });
    on("odrefund", async (order) => { const o = v.check.find((x) => x.order === order); if (o) d.refund(order, o.got); });
    on("odchat", async (order) => { const key = v.chats?.[order]; if (key) d.chat?.(key); });
    on("odclose", async (order) => {
      if (!(await d.sure(t("이 주문을 목록에서 내릴까요? 받는 곳은 90일 뒤 지워져요.")))) return;
      await d.invoke("od_close", { order });
      await refresh(true);
    });
    on("odall", async () => { await navigator.clipboard.writeText(shipTable(v.orders.filter((o) => !o.sent))); say(t("복사했어요")); });
    on("odcopy", async (order) => {
      const o = v.orders.find((x) => x.order === order);
      if (o) { await navigator.clipboard.writeText(shipText(o.ship)); say(t("복사했어요")); }
    });
  }
  return { refresh: () => refresh() };
}
