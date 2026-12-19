/*
 * 「통신판매 당사자 아님」 + 운영자 정보 — 지갑 core/store/intermediary-notice.ts(바이트 그대로 복사본)의 글자를 그대로 쓴다.
 * 12-14 페이블 법률 조건 ④: 상품이 보이는 곳·결제 화면에 작은 회색 글로 늘 붙인다. 글자는 core 한 곳에서만 고친다(번역은 song-sell-copy.ts).
 * 대표 공식 판매(OFFICIAL_SELLER_* — 아직 비어 있음)면 운영자 정보 줄만.
 */
import { copyHtml } from "./i18n";
import { INTERMEDIARY_NOTICE_KO, OPERATOR_INFO_KO, OPERATOR_MORE_KO, OPERATOR_SHORT_KO, isOfficialSeller, marketNoticeLines } from "../core/store/intermediary-notice";

/**
 * compact = 판매 화면처럼 장터 첫 화면이 아닌 곳(12-18 페이블 판정 · 시행규칙 제7조 연결 화면):
 * 「당사자 아님」 문장은 그대로 늘, 운영자 정보는 「운영 PLAY X(엑서사이즈) · 사업자 정보」 한 줄 → 눌러 펼침.
 */
export function intermediaryFooterHtml(seller: { sellerKey?: string | null; payTo?: string | null } = {}, id = "", compact = false): string {
  const official = isOfficialSeller(seller);
  if (compact) {
    const idAttr = /^[a-z0-9-]+$/.test(id) ? ` id="${id}"` : "";
    return `<footer class="rv-legal rv-legal-compact"${idAttr} role="note">${official ? "" : `<p>${copyHtml(INTERMEDIARY_NOTICE_KO)}</p>`}<details class="rv-legal-more"><summary>${copyHtml(OPERATOR_SHORT_KO)} · ${copyHtml(OPERATOR_MORE_KO)}</summary><p>${copyHtml(OPERATOR_INFO_KO)}</p></details></footer>`;
  }
  const lines = marketNoticeLines(official);
  return `<footer class="rv-legal"${/^[a-z0-9-]+$/.test(id) ? ` id="${id}"` : ""} role="note">${lines.map(l => `<p>${copyHtml(l)}</p>`).join("")}</footer>`;
}
