/* 「들어온 주문」 위 칸 — 택배 보낼 곳 · 손님 질문(12-28 · src-tauri/src/order_desk.rs).
 *
 * 🔴 받는 곳과 질문은 이 컴퓨터 파일에만 있다. 라비·진단·콘솔에 넘기지 않는다.
 * 🔴 손님 글은 남이 쓴 글이다 — 전부 escape 하고 링크로 만들지 않는다.
 * 🔴 1분마다 다시 읽어도 적던 답·송장번호를 지우지 않는다(적는 중이면 다시 그리지 않는다).
 */
import { DICT } from "./dict";
import { t, tf } from "./i18n";
import { ORDER_DESK_COPY } from "./order-desk-copy";

for (const [source, values] of Object.entries(ORDER_DESK_COPY)) {
  (["en", "ja", "zh"] as const).forEach((language, index) => { DICT[language][source] ??= values[index]; });
}

type Ship = { name: string; phone: string; address: string; memo: string };
type Order = { order: string; at: number; items: { name?: string; qty?: number }[]; ship: Ship; got_at: number; sent: { carrier: string; number: string } | null };
type Ask = { id: number; item: string; last: number; open: boolean; msgs: { who: "c" | "s"; text: string; at: number }[] };
export type DeskView = { orders: Order[]; asks: Ask[]; carriers: string[] };
export type OrderDeskDeps = {
  invoke: <T = any>(name: string, args?: Record<string, unknown>) => Promise<T>;
  errText: (e: unknown) => string;
  escapeHtml: (s: string) => string;
  sure: (question: string) => Promise<boolean>;
  seedGuard: (text: string) => Promise<boolean>;
};

const nowUnix = () => Math.floor(Date.now() / 1000);
export const openAsks = (v: DeskView): number => v.asks.filter((q) => q.open).length;
/** 택배 접수 칸에 그대로 붙일 글. */
export const shipText = (s: Ship): string => [s.name, s.phone, s.address, s.memo].filter(Boolean).join("\n");

export function deskHtml(v: DeskView, esc: (s: string) => string): string {
  const what = (o: Order) => (o.items || []).map((i) => `${esc(String(i.name || ""))} × ${esc(String(i.qty ?? 1))}`).join(", ");
  const orderCard = (o: Order) => `<div class="od-row" style="border-top:1px solid var(--line);padding:12px 0">
      <b>${what(o)}</b>
      <div style="white-space:pre-wrap;overflow-wrap:anywhere;user-select:text">${esc(shipText(o.ship))}</div>
      <div class="row" style="margin-top:8px;display:flex;gap:8px;align-items:center;flex-wrap:wrap">${o.sent
        ? `<span class="meta">${esc(tf("보냈어요 · {0} {1}", o.sent.carrier, o.sent.number))}${o.got_at ? ` · ${esc(t("손님이 받았어요"))}` : ""}</span>`
        : `<select data-odc="${esc(o.order)}" aria-label="${esc(t("택배사"))}">${v.carriers.map((c) => `<option>${esc(c)}</option>`).join("")}</select>
           <input data-odn="${esc(o.order)}" inputmode="numeric" placeholder="${esc(t("송장번호"))}" aria-label="${esc(t("송장번호"))}" style="width:170px" />
           <button type="button" data-ods="${esc(o.order)}">${esc(t("송장 넣기"))}</button>`}
        <button type="button" class="ghost" data-odcopy="${esc(o.order)}">${esc(t("받는 곳 복사"))}</button></div>
    </div>`;
  const askCard = (q: Ask) => `<div class="od-row" style="border-top:1px solid var(--line);padding:12px 0">
      ${q.item ? `<b>${esc(q.item)}</b>` : ""}
      ${q.msgs.map((m) => `<div style="white-space:pre-wrap;overflow-wrap:anywhere"><span class="meta">${esc(t(m.who === "s" ? "판매자" : "손님"))}</span> ${esc(m.text)}</div>`).join("")}
      <div class="row" style="margin-top:8px;display:flex;gap:8px;align-items:center"><input data-oda="${q.id}" maxlength="500" placeholder="${esc(t("답을 적어 주세요"))}" aria-label="${esc(t("답을 적어 주세요"))}" style="flex:1;min-width:0" />
      <button type="button" data-odgo="${q.id}">${esc(t("답하기"))}</button><button type="button" class="ghost" data-oddel="${q.id}">${esc(t("삭제"))}</button></div>
    </div>`;
  const wait = v.orders.filter((o) => !o.sent), sent = v.orders.filter((o) => o.sent);
  const open = v.asks.filter((q) => q.open), old = v.asks.filter((q) => !q.open);
  return (v.orders.length ? `<div class="card"><h3>${esc(t("보낼 곳"))}</h3>
      <p class="meta">${esc(tf("보내지 않은 주문 {0}건", wait.length))} · ${esc(t("보낸 뒤 90일이 지나면 받는 곳은 저절로 지워져요. 이 컴퓨터에만 있어요."))}</p>
      ${wait.map(orderCard).join("")}${sent.length ? `<details><summary>${esc(t("발송함"))} ${sent.length}</summary>${sent.map(orderCard).join("")}</details>` : ""}</div>` : "")
    + (v.asks.length ? `<div class="card"><h3>${esc(t("손님 질문"))}</h3>${open.map(askCard).join("")}
      ${old.length ? `<details><summary>${esc(tf("지난 질문 {0}개", old.length))}</summary>${old.map(askCard).join("")}</details>` : ""}</div>` : "")
    + `<p class="meta" id="od-say" role="status"></p>`;
}

export function wireOrderDesk(d: OrderDeskDeps): { refresh: () => Promise<void> } {
  let drawn = "";
  const say = (text: string) => { const el = document.getElementById("od-say"); if (el) el.textContent = text; };
  const typing = (box: HTMLElement) => [...box.querySelectorAll<HTMLInputElement>("input")].some((i) => i.value.trim() !== "" || i === document.activeElement);

  async function refresh(force = false): Promise<void> {
    const box = document.getElementById("od-box");
    if (!box) return;
    let v: DeskView;
    try { v = await d.invoke<DeskView>("od_list", { nowUnix: nowUnix() }); }
    catch (e) { if (!typing(box)) { drawn = ""; box.innerHTML = `<p class="warnbox">${d.escapeHtml(d.errText(e))}</p>`; } return; }
    const badge = document.getElementById("od-badge");
    if (badge) { const n = openAsks(v); badge.hidden = !n; badge.textContent = `? ${n}`; }
    const html = v.orders.length || v.asks.length ? deskHtml(v, d.escapeHtml) : "";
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
    on("odcopy", async (order) => {
      const o = v.orders.find((x) => x.order === order);
      if (o) { await navigator.clipboard.writeText(shipText(o.ship)); say(t("복사했어요")); }
    });
    on("odgo", async (id) => {
      const text = field<HTMLInputElement>("oda", id)?.value.trim() || "";
      if (!text) { say(t("답을 적어 주세요")); return; }
      if (!(await d.seedGuard(text))) return;
      await d.invoke("od_answer", { id: Number(id), text, nowUnix: nowUnix() });
      await refresh(true);
    });
    on("oddel", async (id) => {
      if (!(await d.sure(t("이 질문을 지울까요?")))) return;
      await d.invoke("od_ask_delete", { id: Number(id) });
      await refresh(true);
    });
  }
  return { refresh: () => refresh() };
}
