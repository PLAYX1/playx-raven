/* 「자고 있어도 팔기」 판매 창구 카드(index.html #ad-card · src/auto-deliver.ts AUTO_COPY · 상태 줄) — 영·일·중. 12-06.
 * 유럽어 여섯은 public/i18n/<말>.json(AI 번역 · 검수 전). 「스트리밍」은 쓰지 않는다. */
export const AUTO_DELIVER_COPY: Record<string, [string, string, string]> = {
  "자고 있어도 팔기": ["Sell while you sleep", "寝ている間も販売", "睡觉时也能卖"],
  "자고 있어도 팔기 — 결제가 확인되면 열람 키를 저절로 보내요": [
    "Sell while you sleep — send the access key automatically once payment is confirmed",
    "寝ている間も販売 — 支払いが確認されたら閲覧キーを自動で送ります",
    "睡觉时也能卖 — 付款确认后自动发送查看密钥",
  ],
  "켜 두면 이 컴퓨터가 결제를 확인하고 구매자에게 열람 키를 저절로 보내요. 돈은 구매자 → 내 지갑으로 곧장 오고, 이 컴퓨터는 돈을 보내지 않아요.": [
    "When on, this computer checks payments and sends the buyer the access key by itself. Money goes straight from the buyer to your wallet, and this computer never sends money.",
    "オンにすると、このコンピューターが支払いを確認して購入者に閲覧キーを自動で送ります。お金は購入者から自分のウォレットへ直接届き、このコンピューターはお金を送りません。",
    "开启后，这台电脑会确认付款并自动把查看密钥发给买家。钱从买家直接到你的钱包，这台电脑不会发送任何钱。",
  ],
  "10,000 RVN 이하는 1확인, 그보다 크면 6확인 뒤에 보내요. 이용료(1%) 출력이 함께 있는 결제(레이븐볼트 지갑 결제)만 저절로 보내요.": [
    "Payments up to 10,000 RVN are sent after 1 confirmation, larger ones after 6. Only payments that include the 1% fee output (RavenVault wallet payments) are sent automatically.",
    "10,000 RVN 以下は1承認、それより大きければ6承認の後に送ります。利用料（1%）の出力を含む支払い（RavenVault ウォレットでの支払い）だけを自動で送ります。",
    "10,000 RVN 及以下在 1 次确认后发送，超过则在 6 次确认后发送。只有包含 1% 服务费输出的付款（RavenVault 钱包付款）才会自动发送。",
  ],
  "이 컴퓨터가 켜져 있고 레이븐볼트가 열려 있어야 해요(창은 닫아도 돼요). 컴퓨터가 꺼져 있으면 구매자는 켤 때까지 기다려요. 켜 둔 동안은 컴퓨터가 잠들지 않게 붙잡아요(화면은 꺼져도 돼요).": [
    "This computer must be on with RavenVault open (you can close the window). If the computer is off, buyers wait until it is back on. While this is on, the computer is kept awake (the screen may turn off).",
    "このコンピューターの電源が入っていて RavenVault が開いている必要があります（ウィンドウは閉じても大丈夫）。電源が切れていると、購入者は再び入るまで待ちます。オンの間はコンピューターがスリープしないようにします（画面は消えても大丈夫）。",
    "这台电脑需要开着并打开 RavenVault（窗口可以关闭）。电脑关机时，买家会等到它再次开机。开启期间电脑不会进入睡眠（屏幕可以关闭）。",
  ],
  "인터넷 손님과는 공개 릴레이로만 주고받아요 — 이 컴퓨터는 바깥에서 들어오는 문을 열지 않아요. 곡 링크로 산 결제는 곡마다 다른 받는 주소로 알아보고, 폰에서 올린 곡은 폰이 맡기면 함께 팔아요.": [
    "Buyers on the internet are reached only through public relays — this computer opens no incoming ports. Payments from a song link are recognised by each song's own receiving address, and songs listed on your phone are sold too once the phone hands them over.",
    "インターネットの購入者とは公開リレーだけでやり取りします — このコンピューターは外から入る口を開けません。曲リンクで買った支払いは曲ごとに違う受け取りアドレスで見分け、スマホで出品した曲はスマホが預ければ一緒に販売します。",
    "与互联网买家只通过公共中继往来 — 这台电脑不打开任何对外入口。通过歌曲链接的付款按每首歌不同的收款地址识别；在手机上发布的歌曲，手机交托后也会一起出售。",
  ],
  "앱이 잠겨 있어(대기화면·매장용) 판매 창구가 쉬는 중이에요. 받은 요청은 모아 뒀다가 잠금을 풀면 이어서 보내요.": [
    "The app is locked (standby or store mode), so the sales window is paused. Requests are kept and sent once you unlock.",
    "アプリがロック中（待機画面・店舗用）のため販売窓口は休止中です。届いたリクエストは保存し、ロックを解除すると続けて送ります。",
    "应用已锁定（待机画面·店铺用），销售窗口暂停中。收到的请求会保留，解锁后继续发送。",
  ],
  "암호 조합(RV-LOCK v1): 독립 검수 전 · 열쇠를 받은 사람이 파일을 남에게 주는 것은 기술로 막을 수 없어요. 한 번 보낸 열쇠는 거둘 수 없어요.": [
    "Encryption scheme (RV-LOCK v1): not yet independently reviewed · Technology cannot stop someone who received the key from passing the file on. A key once sent cannot be taken back.",
    "暗号の組み合わせ（RV-LOCK v1）：独立監査前 · 鍵を受け取った人がファイルを他人に渡すことは技術では防げません。一度送った鍵は取り消せません。",
    "加密组合（RV-LOCK v1）：尚未独立审查 · 无法用技术阻止拿到密钥的人把文件转给别人。密钥一旦发出就无法收回。",
  ],
  "컴퓨터를 켜면 레이븐볼트도 켜기": ["Open RavenVault when the computer starts", "コンピューターの起動時に RavenVault も開く", "电脑开机时也打开 RavenVault"],
  "판매 창구 꺼짐": ["Sales window off", "販売窓口 オフ", "销售窗口已关闭"],
  "판매 창구 쉬는 중(앱 잠김)": ["Sales window paused (app locked)", "販売窓口 休止中（アプリロック中）", "销售窗口暂停（应用已锁定）"],
  "판매 창구 켜짐 · 아직 확인 전": ["Sales window on · not checked yet", "販売窓口 オン · まだ未確認", "销售窗口已开启 · 尚未检查"],
  "판매 창구 켜짐 · 마지막 확인 방금": ["Sales window on · last checked just now", "販売窓口 オン · 最終確認 たった今", "销售窗口已开启 · 刚刚检查过"],
  "판매 창구 켜짐 · 마지막 확인 {0}분 전": ["Sales window on · last checked {0} min ago", "販売窓口 オン · 最終確認 {0}分前", "销售窗口已开启 · {0} 分钟前检查过"],
  "판매 창구 켜짐 · 마지막 확인 {0}시간 전": ["Sales window on · last checked {0} h ago", "販売窓口 オン · 最終確認 {0}時間前", "销售窗口已开启 · {0} 小时前检查过"],
  "최근 주문": ["Recent orders", "最近の注文", "最近订单"],
};
