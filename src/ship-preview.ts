/** 짝 맞춘 송장을 넣기 전에 보여 주는 칸 — 데스크탑과 폰이 같이 쓴다. 저절로 넣지 않는다. */
import { fillFromGrid, fillFromText, inOrder, onlyNumbers, samePerson, type Fill, type FillResult, type WaitOrder } from "./ship-fill";

export type ShipRow = { order: string; carrier: string; number: string };
export type ShipAnswer = { done: string[]; failed: { order: string; why: string }[] };
export type BulkDeps = {
  t: (s: string) => string;
  orders: () => WaitOrder[];
  carriers: () => string[];
  /** 엑셀·CSV 를 표로. 큰 부품이라 고를 때만 부른다. */
  readSheet: (name: string, bytes: ArrayBuffer) => Promise<string[][]>;
  save: (rows: ShipRow[]) => Promise<ShipAnswer>;
  errText: (e: unknown) => string;
};
const esc = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const CARRIER_KEY = "rv-ship-carrier";
export const rememberedCarrier = (list: readonly string[]): string => { try { const v = localStorage.getItem(CARRIER_KEY) || ""; if (list.includes(v)) return v; } catch { /* 저장 못 하는 창 */ } return list[0] || ""; };
export const rememberCarrier = (v: string) => { try { localStorage.setItem(CARRIER_KEY, v); } catch { /* 저장 못 하는 창 */ } };
export const who = (o: WaitOrder) => [o.name, (o.items || []).map((i) => `${i.name || ""} × ${i.qty ?? 1}`).join(", ")].filter(Boolean).join(" · ");
export const failText = (t: (s: string) => string, a: ShipAnswer) => a.failed.length ? " · " + t("{0}건은 못 넣었어요 · {1}").replace("{0}", String(a.failed.length)).replace("{1}", [...new Set(a.failed.map((f) => t(f.why)))].join(" ")) : "";

const WHY: Record<Fill["why"], string> = { "": "", none: "맞는 이름을 찾지 못했어요", many: "맞는 주문이 여럿이에요", phone: "이름은 같은데 전화번호가 달라요", twice: "한 주문에 송장이 둘이에요" };

export function mountBulk(box: HTMLElement, d: BulkDeps): { busy: () => boolean } {
  const t = d.t, tf = (s: string, ...v: unknown[]) => t(s).replace(/\{(\d)\}/g, (_, i) => String(v[+i] ?? ""));
  const list = d.carriers();
  box.innerHTML = `<p class="meta">${esc(t("엑셀 파일을 고르거나, 택배사에서 온 문자·표를 통째로 붙여 넣으세요. 라비가 이름과 전화번호를 보고 주문에 맞춰 드려요."))}</p>
    <textarea data-sb-text rows="5" spellcheck="false" autocomplete="off" aria-label="${esc(t("송장 한꺼번에 넣기"))}" placeholder="${esc(t("예: 홍길동 6012-3456-7890"))}" style="width:100%;box-sizing:border-box;font:inherit;font-size:16px;padding:12px"></textarea>
    <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:8px">
      <button type="button" class="ghost" data-sb-pick>${esc(t("엑셀 파일 고르기"))}</button><input type="file" data-sb-file accept=".xlsx,.xls,.xlsm,.ods,.csv,.tsv,.txt" hidden />
      <label style="display:inline-flex;gap:8px;align-items:center;margin:0">${esc(t("택배사가 안 적힌 송장은"))}
        <select data-sb-carrier style="width:auto">${list.map((c) => `<option>${esc(c)}</option>`).join("")}</select></label></div>
    <p class="meta">${esc(t("이 기기 안에서만 맞춰 봐요. 이름과 전화번호를 AI 회사로 보내지 않아요."))}</p>
    <div data-sb-out></div><p class="meta" data-sb-say role="status"></p>`;
  const $ = <T extends HTMLElement>(k: string) => box.querySelector<T>(`[data-sb-${k}]`)!;
  const text = $<HTMLTextAreaElement>("text"), file = $<HTMLInputElement>("file"), carrier = $<HTMLSelectElement>("carrier"), out = $("out");
  const say = (s: string) => { $("say").textContent = s; };
  carrier.value = rememberedCarrier(list);
  let grid: string[][] | null = null, now: FillResult = { fills: [], cut: 0 }, orders: WaitOrder[] = [], saving = false;

  const read = () => {
    orders = d.orders();
    if (!grid && !text.value.trim()) { now = { fills: [], cut: 0 }; out.innerHTML = ""; return; }
    now = grid ? fillFromGrid(grid, orders, carrier.value) : fillFromText(text.value, orders, carrier.value);
    say("");
    paint();
  };
  const paint = () => {
    const { fills, cut } = now, taken = new Set(fills.flatMap((f) => f.orders)), ready = fills.filter((f) => f.orders.length), rest = orders.filter((o) => !taken.has(o.order));
    const choice = (f: Fill) => {
      const near = f.near.map((id) => orders.find((o) => o.order === id)).filter((o): o is WaitOrder => !!o), all = [...near, ...orders.filter((o) => !f.near.includes(o.order))];
      const boxes = [...new Set(all.map((o) => samePerson(orders, o.order)).filter((g) => g.length > 1).map((g) => g.join(",")))];
      const opt = (v: string, label: string) => `<option value="${esc(v)}" ${f.orders.join(",") === v ? "selected" : ""}>${esc(label)}</option>`;
      return `<select data-sb-who aria-label="${esc(t("누구 것인지 골라 주세요"))}" style="max-width:100%"><option value="">${esc(t(f.why ? "누구 것인지 골라 주세요" : "넣지 않기"))}</option>
        ${boxes.map((v) => opt(v, tf("{0} · 주문 {1}건 한 상자", orders.find((o) => o.order === v.split(",")[0])!.name, v.split(",").length))).join("")}${all.map((o) => opt(o.order, `${who(o)}${o.phone ? ` · ${o.phone.replace(/\D/g, "").slice(-4)}` : ""}`)).join("")}</select>`;
    };
    out.innerHTML = (cut ? `<p class="warnbox">${esc(tf("엑셀이 줄여 버린 번호 {0}개는 읽지 못했어요. 엑셀에서 그 칸을 「텍스트」로 바꿔 다시 넣어 주세요.", cut))}</p>` : "")
      + (!fills.length ? (cut ? "" : `<p class="meta">${esc(t("송장번호를 찾지 못했어요."))}</p>`)
        : `<p style="margin:10px 0"><b>${esc(tf("{0}건 맞췄어요", ready.length))}</b>${fills.length > ready.length ? ` · ${esc(tf("{0}건은 골라 주세요", fills.length - ready.length))}` : ""}</p>`
        + (onlyNumbers(now) ? `<p class="meta">${esc(t("이름 없이 번호만 있어요. 보낼 곳 순서와 같으면 차례로 맞출 수 있어요."))}</p><button type="button" class="ghost" data-sb-order>${esc(t("위에서부터 차례로 맞추기"))}</button>` : "")
        + fills.map((f, i) => ({ f, i })).sort((a, b) => +!!a.f.orders.length - +!!b.f.orders.length || a.i - b.i).map(({ f, i }) => `<div data-sb-row="${i}" style="border-top:1px solid var(--line,#ddd);padding:10px 0;display:flex;gap:8px;flex-wrap:wrap;align-items:center">
            <b style="font-variant-numeric:tabular-nums">${esc(f.number)}</b>
            <select data-sb-c aria-label="${esc(t("택배사"))}" style="width:auto">${list.map((c) => `<option ${c === f.carrier ? "selected" : ""}>${esc(c)}</option>`).join("")}</select>${choice(f)}
            ${f.why ? `<span class="warn">${esc(t(WHY[f.why]))}</span>` : ""}${f.seen ? `<span class="meta" style="flex-basis:100%;overflow-wrap:anywhere">${esc(f.seen)}</span>` : ""}</div>`).join("")
        + (rest.length ? `<p class="meta" style="overflow-wrap:anywhere">${esc(t("아직 송장이 없는 곳"))} ${rest.length} · ${esc(rest.slice(0, 8).map((o) => o.name).join(", "))}${rest.length > 8 ? " …" : ""}</p>` : "")
        + `<button type="button" data-sb-save ${ready.length ? "" : "disabled"}>${esc(tf("송장 {0}건 넣기", taken.size))}</button>`);
    const order = out.querySelector<HTMLButtonElement>("[data-sb-order]");
    if (order) order.onclick = () => { now = { ...now, fills: inOrder(now.fills, orders) }; paint(); };
    out.querySelectorAll<HTMLElement>("[data-sb-row]").forEach((row) => {
      const i = +row.dataset.sbRow!;
      row.querySelector<HTMLSelectElement>("[data-sb-c]")!.onchange = (e) => { now.fills[i] = { ...now.fills[i], carrier: (e.target as HTMLSelectElement).value }; };
      row.querySelector<HTMLSelectElement>("[data-sb-who]")!.onchange = (e) => {
        const ids = (e.target as HTMLSelectElement).value.split(",").filter(Boolean);
        // 한 주문에는 송장 하나 — 다른 줄이 갖고 있던 것은 비운다.
        now.fills = now.fills.map((f, k) => (k === i ? { ...f, orders: ids, why: "" } : f.orders.some((o) => ids.includes(o)) ? { ...f, orders: [] } : f));
        paint();
      };
    });
    const save = out.querySelector<HTMLButtonElement>("[data-sb-save]");
    if (save) save.onclick = async () => {
      save.disabled = true; saving = true;
      try {
        const a = await d.save(now.fills.flatMap((f) => f.orders.map((order) => ({ order, carrier: f.carrier, number: f.number }))));
        grid = null; text.value = ""; now = { fills: now.fills.filter((f) => !f.orders.some((o) => a.done.includes(o))), cut: 0 }; orders = d.orders();
        if (now.fills.length) paint(); else out.innerHTML = "";
        say(tf("{0}건 넣었어요", a.done.length) + failText(t, a));
      } catch (e) { say(d.errText(e)); save.disabled = false; } finally { saving = false; }
    };
  };
  let wait: ReturnType<typeof setTimeout>;
  text.oninput = () => { grid = null; clearTimeout(wait); wait = setTimeout(read, 200); };
  carrier.onchange = () => { rememberCarrier(carrier.value); read(); };
  $("pick").onclick = () => file.click();
  file.onchange = async () => {
    const f = file.files?.[0]; file.value = "";
    if (!f) return;
    try { grid = await d.readSheet(f.name, await f.arrayBuffer()); text.value = ""; read(); } catch (e) { grid = null; say(d.errText(e)); }
  };
  return { busy: () => saving || !!text.value.trim() || now.fills.length > 0 };
}
