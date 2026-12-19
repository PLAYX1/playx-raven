/* 장터 「중고」 칸(src/used-market.ts) — 영·일·중. 12-07.
 * 유럽어 여섯은 사전에 없으면 영어로 나온다. 금지어(스트리밍·보상·수익·투자·시세·보장·보호·에스크로·안심·안전거래·당근)는 쓰지 않는다. */
export const USED_MARKET_COPY: Record<string, [string, string, string]> = {
  "중고": ["Used goods", "中古", "二手"],
  "폰·웹 지갑에 올라온 중고 물건이에요. 묻고 사는 일은 폰이나 웹 지갑에서 해요.": [
    "Used goods posted from the phone and web wallet. Asking and buying happen in the phone or web wallet.",
    "スマホ・ウェブのウォレットに出された中古品です。質問や購入はスマホかウェブのウォレットで行います。",
    "这些是手机和网页钱包里发布的二手物品。咨询和购买请在手机或网页钱包里进行。",
  ],
  "중고 물건 가져오는 중…": ["Loading used goods…", "中古品を取得しています…", "正在获取二手物品…"],
  "잠시 뒤 다시 눌러 주세요.": ["Please try again in a moment.", "しばらくしてからもう一度押してください。", "请稍后再试。"],
  "중고 물건을 읽지 못했어요.": ["Couldn’t load used goods.", "中古品を読み込めませんでした。", "无法读取二手物品。"],
  "나눔": ["Free", "ゆずります", "免费送"],
  "예약 중": ["Reserved", "予約中", "已预订"],
  "택배 가능": ["Can ship", "配送可", "可快递"],
  "사진 {0}장": ["{0} photo(s)", "写真 {0}枚", "{0} 张照片"],
  "웹 지갑에서 보기": ["Open in web wallet", "ウェブウォレットで見る", "在网页钱包中查看"],
  "기본 브라우저에서 열려요": ["Opens in your browser", "既定のブラウザで開きます", "在默认浏览器中打开"],
  "브라우저를 열지 못했어요.": ["Couldn’t open the browser.", "ブラウザを開けませんでした。", "无法打开浏览器。"],
  "레이븐볼트는 거래 당사자가 아니에요.": ["RavenVault is not a party to the trade.", "RavenVault は取引の当事者ではありません。", "RavenVault 不是交易的当事方。"],
  "새로 읽기": ["Refresh", "読み込み直す", "刷新"],
};
