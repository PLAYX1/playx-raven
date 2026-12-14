/*
 * 「통신판매 당사자 아님」 + 운영자 정보 — 지갑 core/store/intermediary-notice.ts(바이트 그대로 복사본)의 글자를 그대로 쓴다.
 * 12-14 페이블 법률 조건 ④: 상품이 보이는 곳·결제 화면에 작은 회색 글로 늘 붙인다. 글자는 core 한 곳에서만 고친다(번역은 song-sell-copy.ts).
 * 대표 공식 판매(OFFICIAL_SELLER_* — 아직 비어 있음)면 운영자 정보 줄만.
 */
import { copyHtml } from "./i18n";
import { isOfficialSeller, marketNoticeLines } from "../core/store/intermediary-notice";

export function intermediaryFooterHtml(seller: { sellerKey?: string | null; payTo?: string | null } = {}, id = ""): string {
  const lines = marketNoticeLines(isOfficialSeller(seller));
  return `<footer class="rv-legal"${/^[a-z0-9-]+$/.test(id) ? ` id="${id}"` : ""} role="note">${lines.map(l => `<p>${copyHtml(l)}</p>`).join("")}</footer>`;
}
