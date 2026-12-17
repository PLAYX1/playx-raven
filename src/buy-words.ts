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
  /** 표시하기 전에는 구매 단추가 왜 안 눌리는지 말해 준다. */ need: "위 칸에 표시하면 구매할 수 있어요",
  /** 값 옆의 이용료 한마디 — 카드·순위가 같은 자리에 같은 모양으로 적는다. */ feeInShort: "이용료 포함", feeOutShort: "이용료 1% 별도",
} as const;
/** 책임 칸에 표시했을 때만 구매 단추를 켠다. 켜지면 안내를 감춘다(자리는 그대로 — 단추가 밀리지 않게). */
export function wireAgree(agree: HTMLInputElement, go: HTMLButtonElement, need: HTMLElement) {
  const sync = () => { go.disabled = !agree.checked; need.style.visibility = agree.checked ? "hidden" : ""; };
  agree.onchange = sync; sync();
}
/** 표 한 줄. 이름은 번역 원문, 값은 이미 안전한 HTML. */
export const row = (label: string, v: string, cls = ""): string => `<div${cls ? ` class="${cls}"` : ""}><dt>${copyHtml(label)}</dt><dd>${v}</dd></div>`;
/** core/market/auction.ts `isUniqueLot` 과 같은 규칙(무거운 core 를 끌어오지 않으려고 한 줄로). 개발비 1% 가 붙는 것 — 이름에 #(맨 앞 아님) · 1개. */
export const isUniqueLot = (asset: string, amount = 1): boolean => asset.includes("#") && !asset.startsWith("#") && amount === 1;
