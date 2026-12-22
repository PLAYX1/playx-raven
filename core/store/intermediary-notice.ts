/**
 * 「통신판매 당사자 아님」 + 운영자 정보 고정 문구 — 12-14 페이블 법률 조건 ④(대표 서명 전 필수).
 * 상품이 보이는 곳(장터·대화 상품 카드·공유 상품 페이지 /r)과 결제 화면(구매 확인·웹 구매)에 작은 회색 글로 늘 붙인다. 글자는 이 한 곳에서만 고친다.
 * 번역: phone/i18n/{en,ja,zh}-mobile.json·pack-*.json 같은 열쇠(고유명사·번호는 그대로, 한글 지명은 로마자).
 *
 * 대표(운영자) 본인이 파는 공식 상품에는 「당사자 아님」을 붙이지 않는다 — 그때는 대표가 판매자다. 운영자 정보 줄만 보인다.
 */
export const INTERMEDIARY_NOTICE_KO = '레이븐볼트는 통신판매 당사자가 아니며 거래 책임은 판매자에게 있습니다';
/** 통신판매중개자 운영자 정보(출처: 대표 공개 사이트 ex.erci.se 바닥글, 12-14). */
export const OPERATOR_INFO_KO = '운영: PLAY X(엑서사이즈) · 대표 김무송 · 사업자등록번호 138-13-13265 · 통신판매업 신고 2018-경기의왕-0032호 · 경기도 의왕시 내손동 계원대학로 34 신우프라자 4층 · 031-421-8585';

/** 12-18 페이블 판정: 좁은 화면·판매 화면은 이 한 줄 + [사업자 정보] 펼침(시행규칙 제7조 연결 화면). 장터 첫 화면에는 OPERATOR_INFO_KO 전부. 당사자 아님 고지는 줄이지 않는다. */
export const OPERATOR_SHORT_KO = '운영 PLAY X(엑서사이즈)';
export const OPERATOR_MORE_KO = '사업자 정보';

/**
 * 대표 공식 판매 키(상품 문서 seller = 압축 공개키 66 hex)·받는 주소. 🔶 아직 비어 있다 — 대표가 공식 상품에 쓰는 판매 키/주소를 알려 주면 넣는다.
 * 비어 있는 동안은 모든 상품에 「당사자 아님」 줄이 붙는다(빠뜨리는 쪽보다 안전).
 */
// 12-21 대표 확인: 키오스크 가게 키(지문 981a7b1e…d059429e)·받는 주소, 라비 게임 주소 RAkU1x…rTJu. 넣고 빼는 것은 대표 확인 뒤에만.
export const OFFICIAL_SELLER_KEYS: readonly string[] = Object.freeze(['028a73104b529ab08a3c5628d9b1f3578775eee670aa2db4266abaf189e7d1c19f']);
export const OFFICIAL_SELLER_ADDRESSES: readonly string[] = Object.freeze(['RLMuhZoStvMF7orCq3ZkUe7uNJS4LLBSrJ', 'RAkU1xmoJaCkoGemGRxhQdZ31tFDdPrTJu']);
/**
 * 12-21 페이블: 상품(서명 키가 있는 것)은 **키로만** 판정한다 — payTo 는 서명자가 마음대로 적는 칸이라 공식 주소를 적어도 공식이 아니다.
 * 키가 없는 것(오락실 게임 = 서명에서 되살린 주소 doc.seller)만 주소 목록으로 본다. 부르는 쪽은 게임이면 { payTo: doc.seller } 만 넘긴다.
 */
export const isOfficialSeller = (p: { sellerKey?: string | null; payTo?: string | null }): boolean =>
  p.sellerKey ? OFFICIAL_SELLER_KEYS.includes(p.sellerKey) : (!!p.payTo && OFFICIAL_SELLER_ADDRESSES.includes(p.payTo));

/** 화면에 붙일 고지 줄(위에서 아래로). official = 대표 본인 판매 → 운영자 정보만. */
export const marketNoticeLines = (official: boolean): readonly string[] => (official ? [OPERATOR_INFO_KO] : [INTERMEDIARY_NOTICE_KO, OPERATOR_INFO_KO]);
