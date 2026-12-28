/* 보낼 곳 · 손님 질문(src/order-desk.ts) 문구 — 한국어 원문이 열쇠, 값은 [영어, 일본어, 중국어]. */
export const ORDER_DESK_COPY: Record<string, [string, string, string]> = {
  "보낼 곳": ["To ship", "発送先", "待发货"],
  "손님 질문": ["Customer questions", "お客さまの質問", "顾客提问"],
  "답하기": ["Reply", "返事する", "回复"],
  "답을 적어 주세요": ["Write a reply", "返事を書いてください", "请填写回复"],
  "보내지 않은 주문 {0}건": ["{0} orders to ship", "未発送の注文 {0}件", "{0}笔订单待发货"],
  "받는 곳 복사": ["Copy address", "発送先をコピー", "复制收件信息"],
  "복사했어요": ["Copied", "コピーしました", "已复制"],
  "보냈어요 · {0} {1}": ["Shipped · {0} {1}", "発送済み・{0} {1}", "已发货・{0} {1}"],
  "손님이 받았어요": ["Received by customer", "お客さまが受け取りました", "顾客已收货"],
  "이 질문을 지울까요?": ["Delete this question?", "この質問を削除しますか？", "要删除此提问吗？"],
  "보낸 뒤 90일이 지나면 받는 곳은 저절로 지워져요. 이 컴퓨터에만 있어요.": [
    "Addresses are erased 90 days after shipping. They stay only on this computer.",
    "発送先は発送から90日後に自動で消えます。このパソコンにだけあります。",
    "收件信息在发货90天后自动删除，仅保存在这台电脑上。"],
  "판매자": ["Seller", "販売者", "卖家"],
  "손님": ["Customer", "お客さま", "顾客"],
  "지난 질문 {0}개": ["{0} earlier questions", "以前の質問 {0}件", "以往提问{0}条"],
  "답을 기다리는 손님 질문": ["Questions waiting for a reply", "返事を待っている質問", "等待回复的提问"],
  "배달 · 택배": ["Delivery", "配達・宅配", "配送・快递"],
};
