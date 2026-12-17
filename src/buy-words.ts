/* 사는 확인 창 두 곳(맞교환 · 올려 판 상품)이 같은 말을 쓰게 한 곳에 — 값·이용료·수수료·합계·잔액과 안내. */
import { copyHtml } from "./i18n";

export const W = {
  price: "상품값",
  /** 상품값 안에서 나가는 이용료(올려 판 상품). */ feeIn: "이용료 1% · 상품값에 포함",
  /** 상품값에 더해 내는 이용료(맞교환). */ feeOut: "이용료 1% · 별도",
  net: "네트워크 수수료", total: "합계", balance: "내 잔액",
  /** 되돌릴 수 없다는 말은 창마다 여기 한 번만. */
  warn: "아직 돈은 나가지 않았어요. 아래 단추를 눌러야 보내요. 보낸 뒤에는 되돌릴 수 없어요.",
  agree: "레이븐볼트는 거래 당사자가 아닙니다. 물건·자산·대금에 대한 책임은 사고파는 두 사람에게 있습니다.",
} as const;
/** 표 한 줄. 이름은 번역 원문, 값은 이미 안전한 HTML. */
export const row = (label: string, v: string, cls = ""): string => `<div${cls ? ` class="${cls}"` : ""}><dt>${copyHtml(label)}</dt><dd>${v}</dd></div>`;
