/* 12-02 되팔기 시트 — 자산 상세에서 산·가진 자산을 「팔기 · 경매 · 맞교환 · 보내기」 한 시트에서 고른다.
 *
 * 각 길은 이미 있는 화면을 그대로 부른다(새 거래 길을 만들지 않는다):
 *   맞교환 = 자산 화면의 맞교환 칸(돈과 자산이 한 거래 안에서) · 경매 = 기존 경매 입구(auction-ui) ·
 *   가게에서 바로 팔기 = 기존 판매 QR 시트 · 보내기 = 기존 보내기.
 * 1% 이용료는 선택지마다 한 줄 — 맞교환은 사는 분이 더 내고, 경매는 낙찰자가 더 내고, 가게 판매는 100 에 팔면 99 를 받는다. 보내기에는 없다.
 * 12-03: 그 1% 는 한 점(#, 1개)만이다. 수량형 자산은 모든 길에 「이용료가 없어요」.
 * 채운 단추 없음 — 고르는 시트다. Esc·바깥 누르기 = 닫기.
 */
import "./pay-confirm.css";
import { t, tf } from "./i18n";
/** core/market/auction.ts `isUniqueLot` 과 같은 규칙(무거운 core 를 끌어오지 않으려고 한 줄로) — 이름에 #(맨 앞 아님) · 1개. */
const isUniqueLot = (asset: string, amount = 1): boolean => asset.includes("#") && !asset.startsWith("#") && amount === 1;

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
  // 12-02 v2: 이용료 말을 선택지마다 한 줄(누가 내는지까지) — 아래 따로 적던 줄은 지웠다(같은 말 두 번 금지).
  // 12-03 대표 결정: 이용료 1% 는 한 점(#, 1개)만. 수량형 자산은 어느 길이든 이용료가 없다 —
  //   같은 「이용료가 없어요」를 넷 줄에 되풀이하지 않고(같은 말 두 번 금지) 보유 줄 옆에 한 번만 적는다.
  const unique = isUniqueLot(o.asset, 1);
  const rows: [ResellChoice, string, string, string][] = [
    ["swap", "맞교환으로 팔기", "돈과 자산이 한 거래 안에서 함께 오가요. 처음 보는 분과도 안전해요.", unique ? "사는 분이 1%를 더 내요" : ""],
    ...(o.auctionable ? [["auction", "경매", "마감 시간까지 가장 높게 부른 분에게 팔아요.", unique ? "낙찰자가 1%를 더 내요" : ""] as [ResellChoice, string, string, string]] : []),
    ["shop", "가게에서 바로 팔기", "값을 정하고 QR로 받아요. 돈이 들어오면 자산이 자동으로 가요.", unique ? "100 RVN에 팔면 99 RVN을 받아요" : ""],
    ["send", "보내기", "아는 분에게 그냥 보내요.", unique ? "이용료가 없어요" : ""],
  ];
  const wrap = document.createElement("div");
  wrap.className = "pc-wrap";
  wrap.innerHTML =
    `<div class="askbox pc-box rs-box" role="dialog" aria-modal="true" aria-labelledby="rs-title">` +
    `<h3 id="rs-title"><span translate="no">${esc(o.asset)}</span> · ${esc(t("어떻게 팔까요?"))}</h3>` +
    `<p class="msg">${esc(tf("보유 {0}", o.have))}${unique ? "" : ` · <b class="rs-free">${esc(t("이용료가 없어요"))}</b>`}</p>` +
    `<div class="rs-list">` +
    rows.map(([k, title, say, fee]) => `<button type="button" class="ghost rs-choice" data-rs="${k}"><b>${esc(t(title))}</b><span>${esc(t(say))}</span>${fee ? `<em>${esc(t(fee))}</em>` : ""}<i class="rs-go" aria-hidden="true">›</i></button>`).join("") +
    `</div>` +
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
