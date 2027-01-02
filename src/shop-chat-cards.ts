/* 가게 대화 속 주문 카드(01-02) — 손님이 대화로 참여하면 가게 쪽 대화에 보인다. 글자를 만드는 순수 함수만.
 * 🔴 받는 곳은 여기 오지 않는다(러스트가 뺀다). 보낼 곳은 「들어온 주문」 한 곳에만. */
import { DICT } from "./dict";
import { lang, t, tf } from "./i18n";
import { SHOP_CHAT_COPY } from "./shop-chat-copy";

for (const [source, values] of Object.entries(SHOP_CHAT_COPY)) {
  (["en", "ja", "zh"] as const).forEach((language, index) => { DICT[language][source] ??= values[index]; });
}

export type Note = { t: "item" | "ask" | "pay" | "no" | "state" | "got"; id?: string; item?: string; name?: string; price?: string; cur?: string; n?: number; courier?: boolean; rvn?: string; s?: string; why?: string; ship?: { c: string; no: string } | null; back?: string; have?: number; min?: number };
export type ChatOrder = { order: string; s: string; why?: string | null; rvn?: string | null; got?: string | null; back?: string | null; have: number; min: number; ship?: { c: string; no: string } | null };
export type ChatItem = { item: string; name: string; price: string; cur: string; image?: string | null };

const comma = (x: string) => { const [a, b] = String(x).split("."); return a.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (b ? `.${b}` : ""); };
/** 1/1억 RVN 단위 정수 글 → 「61,000」. */
export function rvnText(atoms: string | null | undefined): string {
  const s = /^\d+$/.test(String(atoms ?? "")) ? String(atoms).padStart(9, "0") : "000000000";
  const f = s.slice(-8).replace(/0+$/, "");
  return comma(s.slice(0, -8)) + (f ? `.${f}` : "");
}
/** 상품 값 하나. 원화는 「원」, 나머지는 통화 이름. */
export function priceText(price: string, cur: string): string {
  return cur === "KRW" ? (lang === "ko" ? `${comma(price)}원` : `₩${comma(price)}`) : `${comma(price)} ${cur}`;
}

/** 가게가 볼 이 참여의 지금. good = 끝난 일, warn = 사장이 볼 일. */
export function stepOf(o: ChatOrder | undefined): { text: string; tone: "calm" | "good" | "warn" } {
  switch (o?.s) {
    case "pay": return { text: t("손님이 RVN을 보낼 차례예요"), tone: "calm" };
    case "over": return { text: t("낼 시간이 지났어요"), tone: "calm" };
    case "paid": return { text: o.min > 1 && o.have < o.min ? tf("참여했어요 · {0}/{1}개 모이는 중", o.have, o.min) : t("참여했어요 · 보낼 차례예요"), tone: "good" };
    case "sent": return { text: t("보냈어요"), tone: "good" };
    case "got": return { text: t("손님이 받았어요"), tone: "good" };
    case "short": return { text: t("돈이 모자라게 왔어요"), tone: "warn" };
    case "late": return { text: t("정한 시간이 지난 뒤 돈이 왔어요"), tone: "warn" };
    case "refund": return { text: t("돈을 돌려줬어요"), tone: "calm" };
    case "end": return { text: t("끝난 주문이에요"), tone: "calm" };
    case "no": return { text: t("참여를 받지 못했어요"), tone: "calm" };
    default: return { text: t("낼 돈을 알려 주는 중이에요"), tone: "calm" };
  }
}
const WHY: Record<string, string> = { closed: "지금은 주문을 받지 않는 때예요", gone: "다 팔렸거나 마감됐어요", changed: "그사이 값이 바뀌었어요", busy: "참여가 몰려 잠시 쉬었어요", late: "이 컴퓨터가 꺼져 있을 때 온 참여예요", ship: "받는 곳이 맞지 않았어요", unpaid: "아직 내지 않은 참여가 두 개 있어요", other: "주문을 만들지 못했어요" };

/** 카드가 아닌 쪽지 한 줄(자동으로 나간 답 · 손님의 「잘 받았어요」). */
export function pastLine(n: Note): string {
  if (n.t === "pay") return tf("낼 돈 {0} RVN을 알렸어요", rvnText(n.rvn));
  if (n.t === "no") return t("지금은 받을 수 없다고 알렸어요");
  if (n.t === "got") return t("손님이 잘 받았대요");
  const s: Record<string, string> = { paid: (n.min ?? 1) > 1 && (n.have ?? 0) >= (n.min ?? 1) ? "다 모였다고 알렸어요" : "참여됐다고 알렸어요", sent: "보냈다고 알렸어요", got: "받은 것을 확인했다고 알렸어요", refund: "돈을 돌려줬다고 알렸어요", short: "돈이 모자라다고 알렸어요", late: "돈이 늦게 왔다고 알렸어요", end: "주문이 끝났다고 알렸어요" };
  return t(s[n.s ?? ""] ?? "주문이 끝났다고 알렸어요");
}

type Esc = (s: unknown) => string;
const thumb = (cid: string | null | undefined, esc: Esc) => cid ? `<img class="st-pic" src="http://127.0.0.1:8790/ipfs/${esc(encodeURI(cid))}" alt="" loading="lazy" />` : "";

/** 쪽지 하나를 카드나 한 줄로. */
export function noteHtml(n: Note, mine: boolean, orders: Record<string, ChatOrder>, items: readonly ChatItem[], esc: Esc): string {
  const cid = items.find((i) => i.item === n.item)?.image;
  if (n.t === "item") return `<div class="st-card2"><div class="st-cardrow">${thumb(cid, esc)}<div><b translate="no">${esc(n.name)}</b><div class="st-sub">${esc(priceText(n.price || "0", n.cur || "RVN"))}</div></div></div><div class="st-sub">${esc(t(mine ? "상품을 보냈어요" : "이 상품을 물어봤어요"))}</div></div>`;
  if (n.t !== "ask") return `<div class="st-past">${esc(pastLine(n))}</div>`;
  const o = orders[n.id || ""], step = stepOf(o), why = o?.s === "no" && o.why ? WHY[o.why] ?? WHY.other : "";
  const rows: [string, string][] = [];
  if (o?.s === "short" && /^\d+$/.test(`${o.got ?? ""}`) && /^\d+$/.test(`${o.rvn ?? ""}`)) {
    // 모자라게 온 돈은 셋을 나란히 — 얼마가 비는지 사장이 빼 보지 않게.
    const lack = BigInt(o.rvn!) - BigInt(o.got!);
    rows.push([t("받을 돈"), `${rvnText(o.rvn)} RVN`], [t("받은 돈"), `${rvnText(o.got)} RVN`], ...(lack > 0n ? [[t("모자란 돈"), `${rvnText(String(lack))} RVN`] as [string, string]] : []));
  } else if (o?.got && o.got !== "0") rows.push([t("받은 돈"), `${rvnText(o.got)} RVN`]); else if (o?.rvn) rows.push([t("받을 돈"), `${rvnText(o.rvn)} RVN`]);
  if (o?.back && o.back !== "0") rows.push([t("돌려준 돈"), `${rvnText(o.back)} RVN`]);
  if (o?.ship) rows.push([o.ship.c, o.ship.no]);
  const go = o?.order && ["paid", "sent", "got", "short", "late"].includes(o.s);
  return `<div class="st-card2 st-order ${step.tone}"><div class="st-step">${esc(step.text)}</div>
    <div class="st-cardrow">${thumb(cid, esc)}<div><b translate="no">${esc(n.name)}</b><div class="st-sub">${esc(tf("{0}개", n.n ?? 1))} · ${esc(t(n.courier ? "택배로 받기" : "가게에서 받기"))}</div></div></div>
    ${why ? `<div class="st-sub">${esc(t(why))}</div>` : ""}${rows.map(([a, b]) => `<div class="st-fact"><span>${esc(a)}</span><b translate="no">${esc(b)}</b></div>`).join("")}
    ${go ? `<button type="button" class="${o!.s === "paid" && n.courier ? "" : "ghost"}" data-storder="${esc(o!.order)}">${esc(t(o!.s === "paid" && n.courier ? "송장 넣기" : o!.s === "short" || o!.s === "late" ? "돈 확인하기" : "주문 보기"))}</button>` : ""}</div>`;
}
