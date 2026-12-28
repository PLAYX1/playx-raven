/** 「들어온 주문」 위 두 단추 — 송장 한꺼번에 넣기 · 폰으로 송장 찍기(12-29). 보낼 곳이 있을 때만 보인다. */
import { DICT } from "./dict";
import { t } from "./i18n";
import { SHIP_COPY } from "./ship-copy";
import { mountBulk, type ShipAnswer } from "./ship-preview";
import type { DeskView } from "./order-desk";

for (const [source, values] of Object.entries(SHIP_COPY)) (["en", "ja", "zh"] as const).forEach((language, i) => { DICT[language][source] ??= values[i]; });

type Deps = { invoke: <T = any>(name: string, args?: Record<string, unknown>) => Promise<T>; errText: (e: unknown) => string; escapeHtml: (s: string) => string; refresh: () => Promise<void> };

export function mountShipBulk(d: Deps): { show: (v: DeskView) => void } {
  let view: DeskView | null = null, open: "" | "bulk" | "phone" = "", busy = () => false, tick: ReturnType<typeof setInterval> | undefined, asked = 0;
  const host = () => document.getElementById("od-bulk"), e = d.escapeHtml;
  const waiting = () => (view?.orders || []).filter((o) => !o.sent);

  const close = () => {
    asked++;
    clearInterval(tick);
    if (open === "phone") void d.invoke("ship_box_close").catch(() => {});
    open = ""; busy = () => false; draw();
  };
  const draw = () => {
    const box = host();
    if (!box) return;
    if (!waiting().length && !open) { box.innerHTML = ""; return; }
    box.innerHTML = `<div class="card"><div style="display:flex;gap:10px;flex-wrap:wrap">
      <button type="button" data-sh="bulk" aria-expanded="${open === "bulk"}" class="${open === "bulk" ? "" : "ghost"}">${e(t("송장 한꺼번에 넣기"))}</button>
      <button type="button" data-sh="phone" aria-expanded="${open === "phone"}" class="${open === "phone" ? "" : "ghost"}">${e(t("폰으로 송장 찍기"))}</button>
      ${open ? `<button type="button" class="ghost" data-sh="">${e(t("닫기"))}</button>` : ""}</div><div data-sh-in style="margin-top:12px" ${open ? "" : "hidden"}></div></div>`;
    box.querySelectorAll<HTMLButtonElement>("[data-sh]").forEach((b) => { b.onclick = () => { const to = b.dataset.sh as typeof open, same = to === open; close(); if (to && !same) { open = to; draw(); void fill(); } }; });
  };
  const fill = async () => {
    const box = host()?.querySelector<HTMLElement>("[data-sh-in]"), mine = ++asked;
    if (!box) return;
    if (open === "bulk") {
      busy = mountBulk(box, {
        t, errText: d.errText, carriers: () => view?.carriers || [],
        used: () => new Set((view?.orders || []).flatMap((o) => (o.sent ? [o.sent.number.replace(/\D/g, "")] : []))),
        orders: () => waiting().map((o) => ({ order: o.order, name: o.ship.name, phone: o.ship.phone, items: o.items })),
        readSheet: async (name, bytes) => (await import("./cert-roster")).readGridFile(name, bytes),
        save: async (rows) => { const a = await d.invoke<ShipAnswer>("od_ship_many", { rows, nowUnix: Math.floor(Date.now() / 1000) }); await d.refresh(); return a; },
      }).busy;
      box.querySelector<HTMLTextAreaElement>("textarea")?.focus();
      return;
    }
    try {
      const r = await d.invoke<{ public: boolean; svg?: string; until?: number }>("ship_box_open");
      if (mine !== asked) { if (r.public) void d.invoke("ship_box_close").catch(() => {}); return; }
      if (!r.public) { box.innerHTML = `<p class="warnbox">${e(t("폰으로 찍으려면 손님이 여는 가게 링크가 켜져 있어야 해요. 「내 가게」에서 링크를 켠 뒤 다시 눌러 주세요."))}</p>`; return; }
      box.innerHTML = `<div style="display:flex;gap:18px;flex-wrap:wrap;align-items:center"><div data-sh-qr style="width:220px;height:220px;background:#fff;border-radius:12px;padding:8px;box-sizing:border-box"></div>
        <div style="flex:1 1 240px;min-width:0"><p style="margin-top:0">${e(t("폰 카메라로 이 QR을 찍으세요. 아이폰과 안드로이드 모두 앱 없이 열려요."))}</p>
        <p class="meta">${e(t("이 QR로는 송장만 넣을 수 있어요. 이 칸을 닫거나 두 시간이 지나면 닫혀요. 다른 사람에게 보이지 마세요."))}</p></div></div>`;
      // QR 은 우리 러스트가 그린 svg 다.
      const qr = box.querySelector<HTMLElement>("[data-sh-qr]")!;
      qr.innerHTML = r.svg || "";
      const svg = qr.querySelector("svg"); if (svg) { svg.setAttribute("width", "100%"); svg.setAttribute("height", "100%"); }
      // 폰에서 넣은 것이 곧바로 보이게. 이 컴퓨터 파일만 읽고, QR 을 닫으면 멈춘다.
      tick = setInterval(() => { if (Date.now() / 1000 >= (r.until || 0)) close(); else if (!document.hidden) void d.refresh(); }, 5000);
    } catch (err) { if (mine === asked) box.innerHTML = `<p class="warnbox">${e(d.errText(err))}</p>`; }
  };
  return {
    show: (v) => {
      const had = waiting().length > 0;
      view = v;
      if (!open || (!busy() && had !== waiting().length > 0 && !waiting().length && open === "bulk")) draw();
    },
  };
}
