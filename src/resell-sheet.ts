/* 12-02 되팔기 시트 — 자산 상세에서 산·가진 자산을 「팔기 · 경매 · 맞교환 · 보내기」 한 시트에서 고른다.
 *
 * 각 길은 이미 있는 화면을 그대로 부른다(새 거래 길을 만들지 않는다):
 *   맞교환 = 자산 화면의 맞교환 칸(돈과 자산이 한 거래 안에서) · 경매 = 기존 경매 입구(auction-ui) ·
 *   가게에서 바로 팔기 = 기존 판매 QR 시트 · 보내기 = 기존 보내기.
 * 1% 이용료는 판매(맞교환·경매·가게 판매)에만 붙는다고 한 줄로 말한다(누가 얹는지는 길마다 달라 여기서 말하지 않는다). 보내기에는 없다.
 * 채운 단추 없음 — 고르는 시트다. Esc·바깥 누르기 = 닫기.
 */
import "./pay-confirm.css";
import { t, tf } from "./i18n";

export type ResellChoice = "swap" | "auction" | "shop" | "send";
export type ResellOptions = {
  asset: string;
  /** 보유 수(사람이 읽는 글자). */
  have: string;
  /** 경매로 올릴 수 있는 자산인가(발행 권한 ! 등은 아니다). */
  auctionable: boolean;
  pick: (c: ResellChoice) => void;
};

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function openResellSheet(o: ResellOptions): void {
  if (document.querySelector(".pc-wrap")) return;
  const rows: [ResellChoice, string, string][] = [
    ["swap", "맞교환으로 팔기", "돈과 자산이 한 거래 안에서 함께 오가요. 처음 보는 분과도 안전해요."],
    ...(o.auctionable ? [["auction", "경매", "마감 시간까지 가장 높게 부른 분에게 팔아요."] as [ResellChoice, string, string]] : []),
    ["shop", "가게에서 바로 팔기", "값을 정하고 QR 로 받아요. 돈이 들어오면 자산이 자동으로 가요."],
    ["send", "보내기", "아는 분에게 그냥 보내요. 이용료가 없어요."],
  ];
  const wrap = document.createElement("div");
  wrap.className = "pc-wrap";
  wrap.innerHTML =
    `<div class="askbox pc-box rs-box" role="dialog" aria-modal="true" aria-labelledby="rs-title">` +
    `<h3 id="rs-title" translate="no">${esc(o.asset)}</h3>` +
    `<p class="msg">${esc(tf("보유 {0}", o.have))}</p>` +
    `<div class="rs-list">` +
    rows.map(([k, title, say]) => `<button type="button" class="ghost rs-choice" data-rs="${k}"><b>${esc(t(title))}</b><span>${esc(t(say))}</span></button>`).join("") +
    `</div>` +
    `<p class="pc-note">${esc(t("팔 때만 레이븐볼트 이용료 1%가 붙어요. 보내기에는 없어요."))}</p>` +
    `<div class="askrow"><button type="button" class="ghost" data-rs-close>${esc(t("닫기"))}</button></div></div>`;
  const close = () => { window.removeEventListener("keydown", onKey, true); wrap.remove(); };
  const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); } };
  wrap.querySelectorAll<HTMLButtonElement>("[data-rs]").forEach((b) => { b.onclick = () => { close(); o.pick(b.dataset.rs as ResellChoice); }; });
  wrap.querySelector<HTMLButtonElement>("[data-rs-close]")!.onclick = close;
  wrap.addEventListener("mousedown", (e) => { if (e.target === wrap) close(); });
  window.addEventListener("keydown", onKey, true);
  document.body.append(wrap);
  setTimeout(() => wrap.querySelector<HTMLButtonElement>("[data-rs]")?.focus(), 0);
}
