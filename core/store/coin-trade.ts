/*
 * 12-11 페이블 판정 — 장터에 「코인을 사고파는 글」을 올리지 않는다(맞바꾸기 법 판정의 가장 큰 구멍).
 * 중고 글은 RVN 으로 값을 매기고 이용료 1% 가 붙는다 → 「BTC 팝니다」 글이 서면 장터가 코인끼리 바꾸는 창구가 되고 이용료까지 받는다.
 * 그래서 「코인 이름 + 사고판다는 말」·「숫자 + 다른 코인 표기」만 막는다. 단어 하나로 막지 않는다:
 *   통과 — 「RVN 티셔츠」 「비트코인 책 판매」 「레이븐코인 스티커」 「이더넷 케이블」 「자전거 500 RVN」 「TRX 밴드 2개」 「RVN으로 팝니다」
 *   막음 — 「BTC 팝니다」 「비트코인을 삽니다」 「USDT 환전」 「0.01 BTC」 「sell 100 USDT」 「WTS RVN」 「RVN for cash」
 * 한 곳에서만 정한다(중고 글·상품 문서 제목이 같이 쓴다 — store/claim-words 와 같은 자리).
 */

/** 코인 이름(소문자·NFKC 뒤). 「비트」「이더」처럼 다른 뜻이 흔한 짧은 말은 넣지 않는다. */
const COIN = String.raw`(?:rvn|ravencoin|레이븐\s?코인|btc|bitcoin|비트\s?코인|usdt|usdc|tether|테더|eth|ether|ethereum|이더리움|xrp|리플|doge|dogecoin|도지\s?코인|bnb|트론|ltc|litecoin|라이트\s?코인|sol|solana|솔라나|evr|evrmore|코인|crypto|암호\s?화폐|가상\s?화폐|가상\s?자산)`;
/** 숫자와 붙으면 바로 막는 표기 — RVN 은 장터 값 표기라 빠진다(「500 RVN」은 가격). 일반 낱말 「코인」도 뺀다(「코인 3개」 노래방). */
const OTHER = String.raw`(?:btc|bitcoin|비트\s?코인|usdt|usdc|tether|테더|eth|ethereum|이더리움|xrp|doge|bnb|ltc|evr|사토시)`;
/** 1번 규칙용: 숫자 바로 뒤 RVN 은 가격 표기라 코인 매물로 보지 않는다(「자전거 500 RVN 판매」). */
const COIN_NOT_PRICE = `(?:(?<!\\d[\\d.,]*\\s*)(?:rvn|ravencoin|레이븐\\s?코인)|${COIN.replace('rvn|ravencoin|레이븐\\s?코인|', '')})`;
/** 12-13 주소 수집 규칙용: RVN 은 장터 결제 수단이라 「내 RVN 주소로 보내 주세요」는 정상 거래 글 → 뺀다(페이블). */
const ADDR_COIN = COIN.replace('rvn|ravencoin|레이븐\\s?코인|', '');
const KO_VERB = String.raw`(?:팝니다|팔아요|팔게요|팔아\s?드려요|팔\s?분|판매|삽니다|사요|살\s?분|구매|구합니다|구해요|매입|매도|교환|환전|바꿔|바꿉니다|바꿀|바꿔요|스왑|급처|처분|양도|otc)`;
const PARTICLE = String.raw`(?:을|를|이|가|은|는|도|만)?`;
/** 코인과 동사 사이에 끼어도 되는 것: 띄어쓰기·숫자·단위·통화. 「책」 같은 물건 이름이 끼면 다른 글이다. */
const NUM = String.raw`\d[\d.,]*\d|\d`;
const FILL = String.raw`(?:\s|${NUM}|[~/()\-:])*(?:개|원|만\s?원|(?:달러|원화|현금|usd|krw)(?:로|으로)?|불|\$)?(?:어치|정도|씩)?\s*`;
const EN_VERB = String.raw`(?:sell|selling|sale|buy|buying|wts|wtb|swap|swapping|exchange|exchanging|trade|trading|otc)`;

const RULES: readonly RegExp[] = [
  // 「BTC 팝니다」 「비트코인을 0.1개 삽니다」 「USDT 환전」
  new RegExp(`(?<![a-z])${COIN_NOT_PRICE}${PARTICLE}${FILL}${KO_VERB}`, 'u'),
  // 글 전체가 「5000 RVN 팝니다」 뿐이면 막는다(가격이 아니라 RVN 자체가 매물).
  new RegExp(`^\\s*(?:${NUM})\\s*(?:만|천|억|k|m)?\\s*(?:rvn|ravencoin|레이븐\\s?코인)${PARTICLE}\\s*(?:팝니다|팔아요|판매|삽니다|사요|구매|구합니다|매입|매도|환전|교환|바꿔요|스왑)\\S*\\s*[.!]*\\s*$`, 'u'),
  // 「환전 USDT」 「교환: BTC」 「매입 RVN」
  new RegExp(`(?:환전|교환|매입|매도|스왑|otc)\\s*[:\\-]?\\s*${FILL}${COIN}(?![a-z])`, 'u'),
  // 「sell 100 usdt」 「WTS RVN」 「swap my btc」
  new RegExp(`(?<![a-z])${EN_VERB}\\s+(?:my\\s+|your\\s+|some\\s+)?[\\d.,]*\\s*${COIN}(?=\\s*(?:$|[\\d.,!?;:()\\-]|(?:for|at|to|now|fast|cheap)(?![a-z])))`, 'u'),
  // 「rvn for cash」 「btc for sale」 「usdt otc」 「eth wanted」
  new RegExp(`(?<![a-z])${COIN}\\s*[\\d.,]*\\s*(?:for\\s+(?:sale|cash|usd|krw|paypal|btc|rvn|usdt|eth)|otc|wanted|swap|exchange)(?![a-z])`, 'u'),
  // 「0.01 BTC」 「BTC 0.5」 「100 USDT」 「1만 사토시」
  new RegExp(`\\d[\\d.,]*\\s*(?:만|천|억|k|m)?\\s*${OTHER}(?![a-z])`, 'u'),
  new RegExp(`(?<![a-z])${OTHER}\\s*[:=]?\\s*\\d`, 'u'),
  // 12-13 페이블: 토큰 나눔·에어드롭 — 「Free JackdawCash 나눔 · Solana 주소를 남기세요」는 사고판다는 말이 없어 위 규칙을 지나갔다.
  // 에어드롭이라는 말, 또는 「코인 주소를 남기라/보내라」는 말(주소 수집)을 막는다. 「무료 나눔 자전거」 「솔라나 책 나눔」은 지나간다.
  new RegExp(`(?<![a-z])(?:airdrop|air\\s?drop)s?(?![a-z])|에어\\s?드[롭랍]`, 'u'),
  new RegExp(`(?:post|send|drop|paste|leave|enter|comment|reply|share|남겨|적어|올려|보내|댓글)[^.!?\\n]{0,30}?${ADDR_COIN}\\s*(?:wallet\\s*)?(?:address|addr|주소|지갑\\s?주소)`, 'u'),
];

const norm = (s: string): string => s.normalize('NFKC').toLowerCase().replace(/[­​-‍⁠﻿]/g, '');

/** 코인을 사고파는 글로 보이면 true. 제목·설명 어디에 써도 같다. */
export function isCoinTradeText(s: unknown): boolean {
  if (typeof s !== 'string' || !s) return false;
  const t = norm(s);
  return RULES.some(r => r.test(t));
}

/** 화면 안내(차가운 오류 대신 이유를 말한다 — 네온 12-11). */
export const COIN_TRADE_MESSAGE = '코인을 사고파는 글은 올릴 수 없어요. 장터는 물건과 도움을 나누는 곳이에요.';
