/* 네 나라 말 사전 — 열쇠는 **한국어 원문 그대로**다.
 *
 * 왜 이렇게 하는지는 `i18n.ts` 맨 위에 적어 뒀다. 한 줄로 줄이면:
 * 이름표(`send_button` 같은 것)를 달면 반드시 빠뜨리고, 빠뜨린 자리만
 * 한국어로 남는다. 원문을 열쇠로 쓰면 **없을 때 한국어가 그대로 나온다.**
 *
 * ## 어떻게 모았나
 *
 * 처음엔 `main.ts` 에서 한국어가 든 문자열을 기계로 뽑았다. 645개가 나왔는데
 * 대부분 **코드 조각**이었다 — `>보존 중</span>` 이나
 * `자산 ${n}개 · 파일 있음 ${m}개` 처럼. 이런 것은 화면의 글자와 안 맞아
 * 옮겨 봐야 아무 데도 안 쓰인다.
 *
 * 그래서 **화면을 실제로 띄워 놓고 걷었다.** 483개였고, 그중 화면 파일에서
 * 이미 옮긴 것을 빼니 38개만 남았다. 645개가 아니었다.
 *
 * ⚠️ 다만 걷기에는 구멍이 있다 — **걷을 때 화면에 없던 것은 못 걷는다.**
 *    상태 문구(「보내는 중…」)·확인창(「되돌릴까요?」)·오류(「지갑을 열지
 *    못했습니다」)는 그 순간에만 뜬다. 실제로 장터에서 그 일이 났다 —
 *    빈 화면 문구 다섯 개가 배포 뒤에야 한국어로 드러났다.
 *    그래서 코드에서 **값이 안 섞인 깨끗한 문장**을 따로 골라 128개를 더했다.
 *    사장이 제일 불안한 순간에 보는 말이라 오히려 더 중요하다.
 *
 * ⚠️ 사장이 직접 적은 것(가게 이름·메뉴·자산 이름)은 여기 넣지 않는다.
 *    「제육볶음」을 우리가 옮기면 손님이 카운터에서 그 말을 하고
 *    아무도 못 알아듣는다. 사전에 없으면 그대로 나오므로 저절로 지켜진다.
 *
 * ⚠️ 값이 섞인 문장(`자산 3개 · …`)은 이 방식으로 못 옮긴다. 옮기려면
 *    코드를 고쳐야 하고, 그건 숫자를 잘못 끼울 위험을 만든다. 지금은
 *    한국어로 남겨 둔다 — 조용히 틀린 숫자보다 낫다.
 *
 * 🔴 열쇠는 **공백을 고르게 편 한 줄**이어야 한다. 원본 HTML 에서 줄바꿈으로
 *    쪼개진 문장도 찾을 때 한 줄로 펴서 비교하기 때문이다.
 */
import { AUTO_DELIVER_COPY } from "./auto-deliver-copy";
import { SELLER_TODAY_COPY } from "./seller-today-copy";
import { USED_MARKET_COPY } from "./used-market-copy";
import { SONG_PAYTO_COPY } from "./song-payto-copy";
import { SONG_SELL_COPY } from "./song-sell-copy";
import { SELL_ALL_COPY } from "./sell-all-copy";
import { MCP_LOCAL_COPY } from "./mcp-local-copy";
import { DESKTOP_COPY, PROMO_COPY, SETTINGS_TALK_090_COPY, TALK_RAVI_DISCUSS_COPY } from "./desktop-copy";
import { CREATE_COPY } from "./create-copy";
import { CERT_COPY } from "./cert-copy";
import { PAIRING_COPY } from "./pairing-copy";
import { MAP_COPY } from "./map-copy";
import { CHAIN_INFO_COPY } from "./chain-info-copy";
import { MINING_COPY } from "./mining-copy";
import { NODE_START_COPY } from "./node-start-copy";
import { RAVI_LIFECYCLE_COPY } from "./ravi-lifecycle-copy";
import { RAVI_CHAT_COPY } from "./ravi-chat-copy";
import { WALLET_LINK_COPY } from "./wallet-link-copy";
import { LISTING_MARKET_COPY } from "./listing-market-copy";
import { TALK_SOCIAL_COPY } from "./talk-social-copy";
import { TALK_DESK_COPY } from "./talk-desk-copy";
import { TALK_CHAT_COPY } from "./talk-chat-copy";
import { SHOP_TALK_COPY } from "./shop-talk-copy";
import { ARCADE_COPY } from "./arcade-copy";
import { ARCADE_ITEMS_COPY } from "./arcade-items-copy";
import { MAJU_COPY } from "./maju-copy";
import { AUCTION_COPY } from "./auction-copy";
import { PAY_QR_COPY } from "./pay-qr-copy";
import { BUNDLE1_COPY } from "./bundle1-copy";
import { STARLIGHT_COPY } from "./starlight-copy";
import { OPEN_MARKET_COPY } from "./open-market-copy";
import { SEED_SAFETY_COPY } from "./seed-safety-copy";

const ARTIST_PHOTO_COPY: Record<string, [string, string, string]> = {
  "사진 읽는 중…": ["Reading photo…", "写真を読み込み中…", "正在读取照片…"],
  "다른 방법으로 사진 읽는 중…": ["Reading photo another way…", "別の方法で写真を読み込み中…", "正在用其他方式读取照片…"],
  "다른 방법으로 사진 줄이는 중…": ["Resizing photo another way…", "別の方法で写真を縮小中…", "正在用其他方式缩小照片…"],
  "사진 미리보기 읽는 중…": ["Reading photo preview…", "写真のプレビューを読み込み中…", "正在读取照片预览…"],
  "업로드할 사진 파일 읽는 중…": ["Reading photo file for upload…", "アップロード用の写真を読み込み中…", "正在读取待上传的照片文件…"],
};

const RAVI_HOME_COPY: Record<string, [string, string, string]> = {
  "라비와 대화": ["Chat with Ravi", "ラビと会話", "与拉比聊天"],
  "대화 기록": ["Conversation history", "会話履歴", "聊天记录"],
  "새 답 ↓": ["New reply ↓", "新しい返信 ↓", "新回复 ↓"],
  "새 답이 왔어요": ["A new reply arrived", "新しい返信が届きました", "收到新回复"],
  "크게": ["Expand", "拡大", "放大"],
  "작게": ["Reduce", "縮小", "缩小"],
  "접기": ["Collapse", "折りたたむ", "收起"],
  "대화창 접기": ["Collapse conversation", "会話を折りたたむ", "收起聊天窗口"],
  "밤의 물결, 곁에 있는 라비.": ["Night ripples. Ravi by your side.", "夜のさざ波、そばにいるラビ。", "夜色涟漪，拉比在身旁。"],
  "잠듦 · 느린 숨": ["Asleep · breathing slowly", "眠っています · ゆっくり呼吸", "睡着了 · 缓缓呼吸"],
  "깨어 있음 · 곁에 있어요": ["Awake · here with you", "起きています · そばにいます", "醒着 · 在你身旁"],
  "듣는 중 · 편하게 말해 주세요": ["Listening · take your time", "聞いています · 気軽に話してください", "正在听 · 请慢慢说"],
  "생각 중 · 조각을 모아요": ["Thinking · putting pieces together", "考えています · かけらを集めています", "思考中 · 整理思绪"],
  "말하는 중 · 라비의 목소리": ["Speaking · Ravi’s voice", "話しています · ラビの声", "说话中 · 拉比的声音"],
  "기쁨 · 고마워요": ["Happy · thank you", "うれしいです · ありがとう", "开心 · 谢谢你"],
  "잠든 라비 깨우기": ["Wake sleeping Ravi", "眠っているラビを起こす", "唤醒熟睡的拉比"],
  "라비와 말하기": ["Talk with Ravi", "ラビと話す", "和拉比聊天"],
  "라비가 잠들어 있어요. 눌러서 깨워 주세요.": ["Ravi is asleep. Press to wake her.", "ラビは眠っています。押して起こしてください。", "拉比睡着了。点按唤醒她。"],
  "깨어났어요. 무엇을 도와드릴까요?": ["I’m awake. How can I help?", "起きました。何をお手伝いしましょうか？", "我醒啦。有什么可以帮你？"],
  "라비에게 말하기": ["Talk to Ravi", "ラビに話しかける", "对拉比说"],
  "라비 도구 열기": ["Open Ravi’s tools", "ラビの道具を開く", "打开拉比工具"],
  "라비 도구": ["Ravi’s tools", "ラビの道具", "拉比工具"],
  "말로 묻기": ["Ask by voice", "声で質問する", "语音提问"],
  "답 읽어 주기 꺼짐": ["Read replies aloud: off", "回答の読み上げ：オフ", "朗读回答：关"],
  "답 읽어 주기 켜짐": ["Read replies aloud: on", "回答の読み上げ：オン", "朗读回答：开"],
  "글로 물어도 답 읽어 주기": ["Read replies aloud for typed questions too", "文字で聞いても回答を読み上げる", "打字提问也朗读回答"],
  "소리로 듣기": ["Listen", "音声で聞く", "朗读"],
  "음성으로는 승인할 수 없어요": ["Voice cannot approve payments", "音声では承認できません", "语音无法批准付款"],
  "이 기기에서는 글로 물어봐 주세요": ["Please ask by typing on this device", "この機器では文字で質問してください", "请在此设备上打字提问"],
  "AI 음성": ["AI voice", "AI音声", "AI语音"],
  "라비 목소리": ["Ravi’s voice", "ラビの声", "拉比的声音"],
  "라비 목소리(기본)": ["Ravi’s voice (default)", "ラビの声（標準）", "拉比的声音（默认）"],
  "기기 목소리": ["Device voice", "端末の音声", "设备语音"],
  "라비가 답을 읽어 줄 때 쓰는 목소리예요. 「라비 목소리」는 이 컴퓨터 안에서 만드는 AI 음성이고, 인터넷으로 보내지 않아요.": ["The voice Ravi uses when reading replies aloud. “Ravi’s voice” is AI-generated speech made on this computer and is not sent over the internet.", "ラビが答えを読み上げるときの声です。「ラビの声」はこのコンピューター内で作るAI音声で、インターネットには送りません。", "拉比朗读回答时使用的声音。“拉比的声音”是在这台电脑上生成的AI语音，不会通过互联网发送。"],
  "라비 목소리 받기(약 380MB)": ["Get Ravi’s voice (about 380 MB)", "ラビの声をダウンロード（約380MB）", "下载拉比的声音（约380MB）"],
  "라비 목소리 파일은 설치 파일에 들어 있지 않아요. 동의하면 한 번만 받아요. 크기가 커서 와이파이에서 받는 걸 권해요. 받은 뒤에는 인터넷 없이 이 컴퓨터 안에서 말하고, 언제든 지울 수 있어요. 받기 전에는 기기 목소리로 말해요.": ["The Ravi voice files are not included in the installer. With your OK they are downloaded once. They are large, so Wi-Fi is recommended. After that she speaks on this computer without the internet, and you can delete them any time. Until then she uses the device voice.", "ラビの声のファイルはインストーラーに入っていません。同意すると一度だけダウンロードします。サイズが大きいのでWi-Fiをおすすめします。ダウンロード後はインターネットなしでこのコンピューター内で話し、いつでも削除できます。それまでは端末の音声で話します。", "拉比的声音文件不包含在安装包中。您同意后只下载一次。文件较大，建议使用Wi-Fi。下载后无需联网，在这台电脑上即可发声，并且可随时删除。在此之前使用设备语音。"],
  "받기": ["Download", "ダウンロード", "下载"],
  "나중에": ["Later", "あとで", "稍后"],
  "취소": ["Cancel", "キャンセル", "取消"],
  "지우기": ["Delete", "削除", "删除"],
  "다시 받기": ["Download again", "もう一度ダウンロード", "重新下载"],
  "정말 지울까요? 한 번 더 누르면 지워요": ["Delete it? Press once more to delete.", "本当に削除しますか？もう一度押すと削除します。", "确定删除吗？再按一次即删除。"],
  "라비 목소리 받는 중": ["Downloading Ravi’s voice", "ラビの声をダウンロード中", "正在下载拉比的声音"],
  "{0} 외 {1}대": ["{0} +{1} more", "{0} ほか {1} 台", "{0} 等 {1} 部"],
  "연결된 폰 · {0}": ["Linked phone · {0}", "連携スマホ・{0}", "已连接手机 · {0}"],
  "이야기 이름이 이 컴퓨터와 달라요 · 눌러서 보기": ["Talk name differs from this computer · tap to see", "トーク名がこのPCと違います・押して確認", "聊天名称与这台电脑不同 · 点按查看"],
  "이 폰은 이 컴퓨터 지갑(내 돈)을 함께 봐요": ["This phone views this computer’s wallet (My money)", "このスマホはこのPCのウォレット（マイマネー）を一緒に見ます", "这部手机与这台电脑共用钱包（我的钱）查看"],
  "업데이트 확인 중…": ["Checking for the update…", "アップデートを確認中…", "正在检查更新…"],
  "받는 중 {0}%": ["Downloading {0}%", "ダウンロード中 {0}%", "下载中 {0}%"],
  "서명 확인 중…": ["Verifying signature…", "署名を確認中…", "正在验证签名…"],
  "노드 정리 중…": ["Stopping the node…", "ノードを停止中…", "正在停止节点…"],
  "설치 중 · 곧 다시 켜져요": ["Installing · restarting soon", "インストール中・まもなく再起動", "正在安装 · 即将重启"],
  "받는 중 {0}% ({1}MB / {2}MB)": ["Downloading {0}% ({1} MB / {2} MB)", "ダウンロード中 {0}%（{1}MB / {2}MB）", "下载中 {0}%（{1}MB / {2}MB）"],
  "받았어요. 이 컴퓨터 안에서 AI 음성으로 말해요. 인터넷으로 보내지 않아요.": ["Downloaded. She speaks with AI-generated speech on this computer, and nothing is sent over the internet.", "ダウンロードしました。このコンピューター内でAI音声で話し、インターネットには送りません。", "已下载。她在这台电脑上用AI语音说话，不会通过互联网发送。"],
  "라비 목소리 받는 중 {0}%": ["Downloading Ravi’s voice {0}%", "ラビの声をダウンロード中 {0}%", "正在下载拉比的声音 {0}%"],
  "라비 목소리를 받으면 라비가 AI 음성으로 읽어 줘요(약 380MB, 한 번만). 와이파이에서 받는 걸 권해요.": ["Download Ravi’s voice and she reads aloud with AI speech (about 380 MB, once). Wi-Fi is recommended.", "ラビの声をダウンロードすると、AI音声で読み上げます（約380MB、一度だけ）。Wi-Fiをおすすめします。", "下载拉比的声音后，她会用AI语音朗读（约380MB，仅一次）。建议使用Wi-Fi。"],
  "저장 공간이 모자라 시작하지 않았어요. 약 {0}MB가 필요한데 지금 {1}MB 남아 있어요. 공간을 비운 뒤 다시 눌러 주세요. 그동안은 기기 목소리로 말해요.": ["Not enough storage, so the download did not start. About {0} MB is needed but {1} MB is free. Free up space and press again. Until then she uses the device voice.", "保存容量が足りないため開始しませんでした。約{0}MB必要ですが、残りは{1}MBです。空きを作ってからもう一度押してください。それまでは端末の音声で話します。", "存储空间不足，未开始下载。需要约{0}MB，当前仅剩{1}MB。请腾出空间后再按一次。在此之前使用设备语音。"],
  "받기를 멈췄어요. 그동안은 기기 목소리로 말해요.": ["Download stopped. She uses the device voice for now.", "ダウンロードを止めました。それまでは端末の音声で話します。", "已停止下载。目前使用设备语音。"],
  "받은 파일이 맞지 않아 지웠어요. 다시 받아 보세요. 그동안은 기기 목소리로 말해요.": ["The downloaded file did not match, so it was deleted. Please try again. She uses the device voice for now.", "ダウンロードしたファイルが一致しなかったため削除しました。もう一度試してください。それまでは端末の音声で話します。", "下载的文件不匹配，已删除。请重试。目前使用设备语音。"],
  "안전한 연결이 아니라서 받지 않았어요. 그동안은 기기 목소리로 말해요.": ["The connection was not secure, so nothing was downloaded. She uses the device voice for now.", "安全な接続ではないためダウンロードしませんでした。それまでは端末の音声で話します。", "连接不安全，未下载。目前使用设备语音。"],
  "파일을 저장하지 못했어요. 저장 공간을 확인한 뒤 다시 눌러 주세요. 그동안은 기기 목소리로 말해요.": ["Could not save the file. Check your storage and press again. She uses the device voice for now.", "ファイルを保存できませんでした。保存容量を確認してからもう一度押してください。それまでは端末の音声で話します。", "无法保存文件。请检查存储空间后再按一次。目前使用设备语音。"],
  "이미 받고 있어요.": ["Already downloading.", "すでにダウンロード中です。", "已在下载中。"],
  "인터넷이 끊겼거나 받는 곳에 닿지 못했어요. 나중에 다시 눌러 주세요. 그동안은 기기 목소리로 말해요.": ["The internet dropped or the download site could not be reached. Please press again later. She uses the device voice for now.", "インターネットが切れたか、ダウンロード元につながりませんでした。あとでもう一度押してください。それまでは端末の音声で話します。", "网络中断或无法连接下载地址。请稍后再按一次。目前使用设备语音。"],
  "나중에 받고 싶으면 여기서 「받기」를 눌러 주세요.": ["If you want it later, press “Download” here.", "あとでダウンロードしたいときは、ここで「ダウンロード」を押してください。", "以后想下载，请在此按“下载”。"],
  "지웠어요. 지금부터는 기기 목소리로 말해요. 다시 받을 수 있어요.": ["Deleted. From now on she uses the device voice. You can download it again.", "削除しました。今からは端末の音声で話します。またダウンロードできます。", "已删除。从现在起使用设备语音。可以重新下载。"],
  "지우지 못했어요. 받는 중이면 끝난 뒤에 다시 눌러 주세요.": ["Could not delete. If it is downloading, press again after it finishes.", "削除できませんでした。ダウンロード中なら、終わってからもう一度押してください。", "无法删除。如果正在下载，请在完成后再按。"],
  "라비 목소리를 아직 받지 않아서 지금은 기기 목소리로 말해요. 아래 「받기」를 누르면 받아요.": ["Ravi’s voice has not been downloaded yet, so she uses the device voice for now. Press “Download” below to get it.", "ラビの声はまだダウンロードしていないため、今は端末の音声で話します。下の「ダウンロード」を押すと入手できます。", "尚未下载拉比的声音，目前使用设备语音。按下面的“下载”即可获取。"],
};

export const DICT: Record<string, Record<string, string>> = {
  ko: {},
  en: {
    "레이븐볼트 백업":
      "RavenVault backup",
    "백업 찾기":
      "Find backups",
    "확인되지 않아 목록에서 뺀 파일 {0}개 — 손상됐거나 끝까지 저장되지 않은 백업입니다.":
      "{0} file(s) left out because they could not be verified — damaged or not fully saved.",
    "찾은 백업이 없습니다. 「백업에서 되돌리기」로 직접 고르세요.":
      "No backups found. Choose one yourself with “Restore from backup”.",
    "옛 이름":
      "old name",
    "이전 판":
      "previous copy",
    "완료 기록 없음":
      "no completion record",
    "폴더":
      "folder",
    "이 백업 열기":
      "Open this backup",
    "찾은 레이븐볼트 백업 {0}개":
      "{0} RavenVault backup(s) found",
    "최근 것이 위에 있습니다. 같은 백업이 여러 곳에 있으면 한 번만 보입니다.":
      "Newest first. A backup stored in several places is shown once.",
    "내 서류함":
      "Documents",
    "바탕화면":
      "Desktop",
    "이 파일은 레이븐볼트 백업이 아닙니다.":
      "This file is not a RavenVault backup.",
    "눌러서 깨우기": "Press to wake up",
    "저장하고 연결 확인": "Save and check connection",
    "저장된 키로 연결 확인": "Check connection with saved key",
    "연결을 확인하는 중…": "Checking connection…",
    "{0} 연결을 확인했어요. 이제 무엇이든 물어보세요.": "Connected to {0}. Ask me anything.",
    "저장 또는 연결을 확인하지 못했어요. 키와 네트워크를 확인하고 다시 눌러 주세요.": "Could not confirm saving or connection. Check the key and network, then try again.",
    "AI 키가 OS 보안 저장소 대신 이 컴퓨터의 평문 파일에 남아 있습니다(파일 권한 0600).": "An AI key remains in a plain-text file on this computer instead of the OS secure store (file permissions 0600).",
    "가게 색 미리보기 — 저장을 누르면 적용됩니다.": "Shop colour preview — press Save to apply.",
    "가게 색을 저장했습니다.": "Shop colours saved.",
    "만료된 연결을 갱신하지 못했습니다. 저장소 권한·남은 공간을 확인한 뒤 이 컴퓨터에서 폰 연결/손님 QR을 다시 열어 주세요. 새 QR은 아직 만들지 않았습니다.": "The expired connection could not be renewed. Check storage permissions and free space, then reopen Phone connection / Customer QR on this computer. No new QR has been created yet.",
    "연결 열쇠가 만료되어 새로 만들었습니다. RavenVault 폰 앱에서 새 QR을 다시 찍어 주세요.": "The expired connection keys have been renewed. Scan the new QR again in the RavenVault phone app.",
    "와이파이 숫자 이사는 백업 암호를 안전하게 전달할 수 없어 중단했습니다. 옛 컴퓨터에서 암호화 백업 파일(예: 이사.zip.pxlock)을 만들고 USB로 새 컴퓨터에 옮긴 뒤 복구하세요. 백업 암호는 파일과 따로 전달하세요. 자산을 새로 만들지 마세요.": "Wi-Fi code transfer has been stopped because it cannot safely deliver the backup password. Create an encrypted backup (for example, 이사.zip.pxlock) on the old computer, carry it by USB to the new computer, and restore it. Deliver the password separately. Do not create the assets again.",
    "RavenVault 폰 앱에서 연결 QR을 찍어 주세요.": "Scan the connection QR in the RavenVault phone app.",
    "사장": "Owner",
    "문 앞": "Door",
    "지우기": "Delete",
    "이 메모를 지울까요?": "Delete this memo?",
    "메모를 저장하지 못했습니다.": "Could not save the memo.",
    "메모는 1~300자 한 줄로 적어 주세요.": "Write a single-line memo of 1–300 characters.",
    "메모는 한 회원에 50개까지 적을 수 있습니다.": "You can add up to 50 memos per member.",
    "아직 메모가 없습니다": "No memos yet",
    "메모가 바뀌었습니다. 다시 열어 주세요.": "The memos have changed. Please reopen the member.",
    "회원 정보 설정": "Member information settings",
    "기간권은 종료 후, 횟수권과 종료일 없는 이용권은 마지막 이용 후 설정한 보관 기간이 지나면 이름·전화·메모·추가 정보를 자동 삭제합니다. 회원번호와 출입·동의 기록은 남습니다.": "After the retention period, names, phone numbers, notes and extra information are automatically deleted. Retention starts at expiry for period passes, or last use for punch cards and passes without an end date. Member numbers, visits and consent records remain.",
    "동의 내용이 바뀌었어요. 다시 읽고 동의해 주세요.": "The consent text has changed. Please read it and agree again.",
    "마지막 자동 정리: {0} · {1}명 정리": "Last automatic cleanup: {0} · {1} members redacted",
    "아직 자동 정리를 하지 않았어요": "Automatic cleanup has not run yet",
    "마지막 자동 정리가 실패했어요: {0} 하루 뒤 다시 시도해요.": "The last automatic cleanup failed: {0} We will try again in one day.",
    "회원 정보 설정 파일이 손상되었어요. 설정을 다시 저장해 주세요.": "The member information settings file is damaged. Please save the settings again.",
    "회원 정보 설정 파일이 손상되었습니다.": "The member information settings file is damaged.",
    "회원 장부를 읽지 못했습니다.": "Could not read the member ledger.",
    "정리 중 오류가 났습니다.": "An error occurred during cleanup.",
    "이 가게 컴퓨터와 그 백업에": "on this shop's computer and its backups",
    "명단은 이 가게 컴퓨터와 그 백업에 저장됩니다. 다른 기기에서는 다시 보입니다.": "The list is stored on this shop's computer and its backups. People hidden here will appear again on other devices.",
    "문 앞에서 회원으로 등록할 때 받는 정보를 정합니다.": "Choose what to collect when registering members at the door.",
    "회원 정보 받기": "Collect member information",
    "회원 정보 보관": "Member information retention",
    "이름만": "Name only",
    "이름+전화 뒷자리 4자리": "Name + last 4 phone digits",
    "이름+전화 전체": "Name + full phone number",
    "12개월": "12 months",
    "회원 정보 설정 저장": "Save member information settings",
    "회원 정보 설정을 읽지 못했습니다.": "Could not load member information settings.",
    "회원 정보 설정을 저장했습니다.": "Member information settings saved.",
    "직원 폰 암호 열쇠를 읽지 못했어요. 새 폰 앱의 회원 기능이 멈춰 있어요.": "Could not read the staff phone encryption key. Member features in the new phone app are stopped.",
    "옛 폰이나 브라우저 화면이 손님 정보를 암호 없이 보내려 해서 막았어요: {0}번 · 마지막 {1}": "An old phone or browser screen tried to send customer information without encryption and was blocked: {0} times · last {1}",
    "옛 폰이나 브라우저 화면이 손님 정보를 암호 없이 보냈어요: {0}번 · 마지막 {1}": "An old phone or browser screen sent customer information without encryption: {0} times · last {1}",
    "직원 폰 암호 설정을 읽지 못했습니다.": "Could not read the staff phone encryption settings.",
    "직원 폰 암호 설정을 저장하지 못했습니다.": "Could not save the staff phone encryption settings.",
    "옛 폰의 암호 없는 연결 막기": "Block unencrypted connections from old phones",
    "켜면 옛 폰 앱과, 폰 브라우저로 연 직원·검표 화면의 표 확인·회원 기능이 멈춥니다. 새 폰 앱은 그대로 됩니다.": "When on, ticket checks and member features stop in the old phone app and in staff/door screens opened in a phone browser. The new phone app keeps working.",
    "회원 정보 설정을 저장하지 못했습니다.": "Could not save member information settings.",
    "회원 한 명 지금 지우기": "Delete this member now",
    "이 회원의 정보와 출입 기록을 모두 지울까요? 되돌릴 수 없습니다.": "Delete all information and visit history for this member? This cannot be undone.",
    "회원 정보를 지우지 못했습니다.": "Could not delete member information.",
    "회원권과 출입 기록은 남습니다. 보관기간이 지난 개인정보는 자동 삭제됩니다.": "Passes and visit history remain. Personal information is automatically deleted after the retention period.",
    "손님이 동의했어요": "The customer has consented",
    "전화 전체": "Full phone number",
    "전화 뒷자리 4자리": "Last 4 phone digits",
    "이름·전화 뒷자리": "Name and last phone digits",
    "이름·전화": "Name and phone number",
    "이 가게는 회원 정보를 받지 않습니다.": "This shop does not collect member information.",
    "손님의 동의를 확인해 주세요.": "Please confirm the customer’s consent.",
    "이름에는 제어문자를 넣을 수 없습니다.": "Names cannot contain control characters.",
    "전화번호의 숫자를 적어 주세요.": "Enter the phone number digits.",
    "전화번호를 확인해 주세요.": "Check the phone number.",
    "나눠주기":
      "Send to holders",
    "가게 안 사진 (여러 장)":
      "Photos inside the shop",
    "사진 여러 장 고르기":
      "Choose several photos",
    "없어도 됩니다":
      "Optional",
    "장 올렸습니다. 바꾸셔도 소각은 없습니다.":
      " uploaded. Changing them costs nothing.",
    "올려 두신 사진입니다. 다시 고르시면 통째로 바뀝니다.":
      "These are your uploaded photos. Choosing again replaces all of them.",
    "RavenVault Desktop을 무엇으로 쓰실 건가요?":
      "What will you use RavenVault Desktop for?",
    "한 번만 여쭙습니다. 나중에 「이 컴퓨터」에서 바꾸실 수 있고, 바꿔도 아무것도 지워지지 않습니다.":
      "We ask once. You can change it later under “This computer”, and nothing is deleted when you do.",
    "레이븐코인을 돕고 싶어요":
      "I want to help Ravencoin",
    "켜 두기만 하면 됩니다. 이 컴퓨터가 공개 장부를 지키고, 다른 가게의 공지를 나르고, 사진을 나눠 갖습니다. 그래픽카드가 있으면 캘 수도 있습니다.":
      "Just leave it running. This computer guards the public ledger, carries other shops' notices, and shares their photos. With a graphics card it can mine too.",
    "장사에 쓸 거예요":
      "I'll use it for my business",
    "위의 것을 전부 하면서, 손님 QR·메뉴판·결제·기간권·회원까지 씁니다. 가게가 없어도 괜찮습니다 — 만드는 것부터 같이 합니다.":
      "Everything above, plus customer QR, menu, payments, passes and members. No shop yet? We'll set one up together.",
    "돕는 중":
      "Helping",
    "이 프로그램을 무엇으로 쓰시나요":
      "What do you use this program for",
    "레이븐코인 돕기":
      "Help Ravencoin",
    "장사에 쓰기":
      "Use for business",
    "공개 장부 지키기":
      "Guarding the public ledger",
    "공지 나르기":
      "Carrying notices",
    "사진 나눠 갖기":
      "Sharing photos",
    "캐기":
      "Mining",
    "하고 있습니다":
      "Running",
    "켜 두는 것만으로 이 그물이 촘촘해집니다. 가게가 늘수록 남의 릴레이가 끊겨도 서로 붙습니다.":
      "Just leaving it on tightens this net. The more shops join, the better they reach each other when someone else's relay goes down.",
    "아직 못 하고 있는 것":
      "What it cannot do yet",
    "이 노드는 아직 남의 지갑 잔액을 대신 답해 주지 못합니다. 주소 색인이 꺼져 있기 때문입니다. 켜면 이 컴퓨터가 실제로 남을 돕게 됩니다.":
      "This node cannot yet answer balance questions for other people's wallets, because the address index is off. Turning it on makes this computer genuinely useful to others.",
    "주소 색인 켜기":
      "Turn on the address index",
    "바깥 연결":
      "Outside access",
    "바깥 연결 켜짐":
      "Outside access on",
    "바깥 연결 꺼짐":
      "Outside access off",
    "바깥에서 들어올 수 있습니다":
      "Reachable from outside",
    "가게 안에서만 됩니다":
      "Only inside the shop",
    "준비물":
      "What's needed",
    "갖춰져 있습니다":
      "Ready",
    "아직 안 받았습니다":
      "Not downloaded yet",
    "손님이 가게 밖에서도 QR 로 들어옵니다.":
      "Customers can scan the QR from outside the shop too.",
    "지금은 같은 와이파이에 있는 손님만 들어옵니다. 밖에서도 받으려면 켜세요.":
      "Right now only customers on the same wifi can get in. Turn this on to take orders from outside too.",
    "컴퓨터를 켜면 저절로 시작":
      "Start automatically when the computer turns on",
    "정전이나 재시작 뒤에도 손님 QR 이 살아 있습니다.":
      "The customer QR stays alive after a power cut or restart.",
    "바깥 연결 끄기":
      "Turn outside access off",
    "준비물 받고 켜기":
      "Download and turn on",
    "주소 복사":
      "Copy address",
    "주소 색인 — 이 노드로 지갑도 열기":
      "Address index — serve wallets from this node",
    "지금은 손님 지갑이 잔액을 우리 서버 한 곳에 묻습니다. 이걸 켜면 이 컴퓨터가 직접 답합니다. 대신 한 번 다시 훑어야 하고, 그동안 입금 확인이 멈춥니다.":
      "Today customer wallets ask a single server of ours for balances. Turn this on and this computer answers directly. It has to rescan once, and payment confirmation stops while it does.",
    "한가해지면 알아서 시작하기":
      "Start on its own when business is quiet",
    "지금 시작":
      "Start now",
    "주소 색인":
      "Address index",
    "다시 훑는 중입니다":
      "Rescanning",
    "진행":
      "Progress",
    "끝날 때까지 입금 확인이 멈춥니다. 중간에 꺼져도 괜찮습니다 — 다시 켜면 이어서 합니다.":
      "Payment confirmation stops until it finishes. It is safe to shut down midway — it resumes when you start again.",
    "이 노드가 손님 지갑의 잔액 질문에 직접 답합니다. 남의 서버에 안 묻습니다.":
      "This node answers wallet balance questions directly. It asks nobody else's server.",
    "뒤부터 한가합니다":
      "from now it is quiet",
    "동안":
      "for",
    "넉넉하지는 않습니다":
      "not much room",
    "지금이 한가한 때입니다. 시작하면 좋습니다.":
      "It is quiet right now. A good time to start.",
    "가게 영업시간을 아직 안 받았습니다. 「내 가게」에서 문 여는 시간과 닫는 시간을 적어 주시면, 한가한 때를 골라 알아서 하겠습니다.":
      "We do not have your opening hours yet. Enter your opening and closing times under “My shop” and we will pick a quiet time ourselves.",
    "영업시간을 읽지 못했습니다. 「내 가게」에서 다시 봐 주세요. 아무 때나 시작하지 않겠습니다.":
      "We could not read your opening hours. Please check them under “My shop”. We will not start at a random time.",
    "쉬는 시간이 없는 가게라 한가한 때가 없습니다. 정기 휴무일을 적어 주시거나, 장사에 지장이 없는 때를 골라 「지금 시작」을 눌러 주세요.":
      "This shop never closes, so there is no quiet window. Add a regular day off, or pick a time that will not hurt business and press “Start now”.",
    "(문자·영수증·카운터 화면)을 보시고, 그":
      "(a message, a receipt, the counter screen) and type its",
    "). 이름·기간·정지는":
      "). The name, period and suspension stay",
    ", 받으신 금액에서 나뉩니다.":
      "; it is split out of what you received.",
    ", 키 없음.":
      ", no key needed.",
    "1 (고유)":
      "1 (unique)",
    "1% · 만드는 곳으로":
      "1% · to whoever builds it",
    "1. 명단을 굳힐 때를 정합니다":
      "1. Decide when to freeze the holder list",
    "100% 사장님께":
      "100% to you",
    "10분 뒤":
      "in 10 minutes",
    "127.0.0.1:8766 · 쿠키 인증":
      "127.0.0.1:8766 · cookie auth",
    "1개월":
      "1 month",
    "1년":
      "1 year",
    "1세대":
      "Gen 1",
    "1시간 뒤":
      "in 1 hour",
    "2. 예약해 둔 것":
      "2. What you have booked",
    "20초 안에 열리지 않았습니다.":
      "It did not open within 20 seconds.",
    "2세대":
      "Gen 2",
    "3. 나눠 주기":
      "3. Distribute",
    "30일":
      "30 days",
    "3개월":
      "3 months",
    "5 RVN · 약 17원":
      "5 RVN · about ₩17",
    "6개월":
      "6 months",
    "6시간 뒤":
      "in 6 hours",
    "7일":
      "7 days",
    "9월 20일 하루 쉽니다":
      "Closed for the day on 20 September",
    "AI 도우미":
      "AI helper",
    "AI 열쇠":
      "AI key",
    "AI로 채우기":
      "Fill in with AI",
    "GPU를 몇 %로 쓸까요":
      "What % of the GPU shall we use",
    "IPFS 파일창고 게이트웨이":
      "IPFS gateway",
    "Ollama는":
      "Ollama runs",
    "RavenVault Desktop 백업":
      "RavenVault Desktop backup",
    "PLAYX 수수료":
      "PLAYX fee",
    "RVN 또는 자산 이름":
      "RVN or an asset name",
    "RVN 보내기":
      "Send RVN",
    "라비에게 물어보기":
      "Ask Ravi",
    "USB 는 잃어버리고, 빌려주고, 꽂아 둔 채로 자리를 비웁니다 — 주운 사람이 가게 돈을 가져갑니다.":
      "USB sticks get lost, lent out, and left plugged in while you step away — whoever picks it up takes the shop's money.",
    "USB 백업도 잠그기":
      "Lock USB backups too",
    "playx-도매-2026":
      "playx-wholesale-2026",
    "— 돈이 들지 않습니다":
      "— it costs nothing",
    "— 이 프로그램이 꺼져 있어도 그렇습니다.":
      "— even if this program is off.",
    "— 화면을 보고 적으시면 이 확인이 아무 소용이 없기 때문입니다.":
      "— if you copy them off this screen, the check means nothing.",
    "← 가게":
      "← Shop",
    "「먼저 계산해 보기」로 몇 명에게 얼마가 가는지 확인한 뒤에만 보내기가 열립니다.":
      "Sending unlocks only after you use \"Calculate first\" to see how many people get how much.",
    "中文 (선택)":
      "Chinese (optional)",
    "日本語 (선택)":
      "Japanese (optional)",
    "가 생깁니다. 안 넣어도 가게는 보입니다.":
      ". Without them the shop still shows.",
    "가 이 프로그램을 만드는 곳으로 갑니다. 나머지 99%는 사장님 지갑으로 바로 들어옵니다.":
      "goes to whoever builds this program. The other 99% arrives straight in your wallet.",
    "가 캐고 수익만 이 지갑으로 옵니다.":
      "does the mining and only the earnings come to this wallet.",
    "가게":
      "Shop",
    "가게 결제 · 벤딩머신 · 중고 물건 사기":
      "Shop payments · vending machine · buying second-hand items",
    "가게 등록":
      "Register the shop",
    "가게 만들기":
      "Create a shop",
    "가게 소개":
      "Shop introduction",
    "가게 이름 (손님이 읽는 이름)":
      "Shop name (what customers read)",
    "가게 이름이 비어 있습니다":
      "The shop name is empty",
    "가게 정보":
      "Shop details",
    "가게 정보 · 처음 한 번":
      "Shop details · one time only",
    "가게·브랜드 (루트)":
      "Shop / brand (root)",
    "가게가 받은 총액입니다. 부가세 구분과 과세 여부는 사업자 유형에 따라 달라서 여기서 계산하지 않습니다 — 세무 담당자에게 이 파일을 그대로 주시면 됩니다.":
      "This is the total the shop received. VAT treatment depends on your business type, so we do not calculate it here — just hand this file to your accountant as it is.",
    "가게부터 만들까요?":
      "Shall we create your shop first?",
    "가게에만 씁니다":
      "Only for the shop",
    "가격":
      "Price",
    "가격 단위":
      "Currency",
    "가끔 씁니다. 잘하는 곳이 위로 오는 게 유리합니다.":
      "Used occasionally. It pays to put a capable provider on top.",
    "가는 자리":
      "Where it goes",
    "가볍게 시작합니다":
      "Start light",
    "가짜 공개 장부":
      "a practice public ledger",
    "간판 사진":
      "Storefront photo",
    "강남 로스터리":
      "Gangnam Roastery",
    "강남지점 · 2층 계산대":
      "Gangnam branch · 2nd floor till",
    "같은 와이파이 주문은 됩니다. 다만 가게 목록에는 안 뜹니다.":
      "Ordering on the same wifi still works. It just will not appear in the shop list.",
    "같이 보내는 것":
      "What is sent with it",
    "개를 지키는 중":
      "files kept",
    "개발비 1%":
      "1% development fee",
    "개발비 내기":
      "Pay the development fee",
    "거리와 길찾기":
      "distance and directions",
    "거절된 것":
      "doors that were refused",
    "건의 오류":
      " errors",
    "검토":
      "Review",
    "검표 태블릿":
      "Door tablet",
    "결제가 아닙니다.":
      "not a payment yet.",
    "계산대 컴퓨터로는":
      "On a till computer,",
    "계산대·주문만 돌리는 컴퓨터입니다. 장부를 전부 갖고 있어 가장 빠릅니다.":
      "A computer that only runs the till and orders. It keeps the whole ledger, so it is fastest.",
    "계산대에 남길 돈(RVN)":
      "Amount to leave at the till (RVN)",
    "계산대에 하루치가 쌓입니다. 정해 둔 금액을 넘으면 남는 돈이 자동으로":
      "A day's takings pile up at the till. Above the amount you set, the surplus automatically goes to",
    "고급 — 채굴 · AI 키 · 세부 설정":
      "Advanced — mining · AI keys · detailed settings",
    "고유 여러 개":
      "Several uniques",
    "고유 자산":
      "Unique asset",
    "고유 자산은 하나뿐입니다. 수량은":
      "A unique asset is one of a kind. The quantity is fixed at",
    "고치기":
      "Edit",
    "고치러 가기":
      "Go fix it",
    "공지":
      "Notices",
    "공지 보내기":
      "Send a notice",
    "구글·애플 지도에서 가게를 길게 눌러 좌표를 복사한 뒤 여기 붙이세요. 넣으면 손님 화면에":
      "Long-press your shop in Google or Apple Maps, copy the coordinates and paste them here. With them, the customer screen gains",
    "굳은 명단":
      "The frozen list",
    "그건 종이(복구 카드)나 비밀번호 금고에 두세요.":
      "Keep those on paper (the recovery card) or in a password vault.",
    "그냥 묻기":
      "Just ask",
    "그동안 이 컴퓨터의 다른 프로그램도 지갑을 쓸 수 있습니다. 가게용 지갑은":
      "During that time other programs on this computer can also use the wallet. Keep your shop wallet holding",
    "그래도 소량이나마 레이븐에 기여하고 싶을 때 켜세요. 채굴기는 우리가 넣어 두지 않았습니다 — 백신이 채굴기를 악성코드로 잡는 일이 흔해서, 넣으면 앱 전체가 격리됩니다. 아래에서 받아":
      "Turn it on if you still want to contribute a little to Ravencoin. We do not ship a miner — antivirus commonly flags miners as malware, and bundling one would quarantine the whole app. Download it below and put it in your",
    "그래도 전부 보관하기":
      "Keep everything anyway",
    "그만두기":
      "Cancel",
    "금고 주소 (이 컴퓨터가 아닌 지갑)":
      "Vault address (a wallet other than this computer)",
    "금고 주소는 켤 때 고정됩니다.":
      "The vault address is fixed at the moment you turn this on.",
    "금액":
      "Amount",
    "기간":
      "Period",
    "기간권 (한달·정기)":
      "Period pass (monthly, recurring)",
    "기본값으로":
      "Back to defaults",
    "기본값으로 되돌렸습니다.":
      "Restored to defaults.",
    "기본으로":
      "To defaults",
    "꺼 둡니다":
      "Leave it off",
    "꺼두면 수량과 설정을":
      "Leave it off and the quantity and settings can",
    "꺼짐":
      "Off",
    "끄기":
      "Turn off",
    "끄려면 공개 장부를 처음부터 다시 받아야 합니다(몇 시간).":
      "Turning it back off means downloading the public ledger from scratch (several hours).",
    "끄면 바깥 주소로는 손님 화면만 열립니다. 켜면 사장·직원 화면도 열립니다.":
      "Off: the outside address opens only the customer screen. On: the owner and staff screens open too.",
    "끄시면 열쇠 없이 바로 쓸 수 있지만, 그 USB 하나가 곧 지갑입니다.":
      "Turn it off and it works without a key, but that one USB stick is the wallet itself.",
    "끊습니다":
      "Disconnect",
    "끝 네 글자":
      "last four characters",
    "끝 네 글자를 일부러 가려 두었습니다":
      "We deliberately hid the last four characters",
    "끝나는 날":
      "End date",
    "나머지는 전부 127.0.0.1 안에서 돕니다. 입력한 문장만 가고, 지갑·개인키·자산 목록은 보내지 않습니다.":
      "Everything else runs inside 127.0.0.1. Only the sentence you type goes out; the wallet, private keys and asset list do not.",
    "나에게는 안 보내기":
      "Do not send to me",
    "나중에 더 발행할 수 있게 (재발행 가능)":
      "Allow issuing more later (reissuable)",
    "남은 블록":
      "Blocks left",
    "남이 이 컴퓨터를 만져도 목적지를 바꿀 수 없고, 사장님 지갑으로 보내는 것만 할 수 있습니다. 주소를 바꾸려면 지갑 암호가 필요합니다.":
      "Even if someone else touches this computer they cannot change the destination; they can only send to your wallet. Changing the address requires the wallet passphrase.",
    "내 가게":
      "My shop",
    "오늘 가게":
      "Shop today",
    "오늘 받은 금액":
      "Received today",
    "판매 {0}건":
      "{0} sales",
    "안 본 새 주문 {0}건":
      "{0} unseen new orders",
    "입금 대기 {0}건":
      "{0} awaiting payment",
    "내 가게 열기":
      "Open my shop",
    "AI 켜짐":
      "AI on",
    "AI 꺼짐":
      "AI off",
    "라비 열기":
      "Open Ravi",
    "공동구매 현황을 읽지 못했어요. 앱을 다시 켜 보세요.":
      "Couldn't read the group-buy status. Try restarting the app.",
    "공동구매":
      "Group buy",
    "받는 날":
      "Pickup day",
    "마감일":
      "Deadline",
    "최소":
      "Min",
    "최대":
      "Max",
    "메뉴판에 품목을 먼저 올려 주세요.":
      "Add items to the menu first.",
    "{0}: 받는 날과 마감일을 골라 주세요.":
      "{0}: choose a pickup day and a deadline.",
    "{0}: 마감일이 받는 날보다 늦어요.":
      "{0}: the deadline is after the pickup day.",
    "{0}: 최대 수량을 적어 주세요.":
      "{0}: enter the maximum quantity.",
    "저장하는 중…":
      "Saving…",
    "저장했어요.":
      "Saved.",
    "모집 중":
      "Open",
    "다 찼어요 · 대기 신청만 받아요":
      "Full · waitlist only",
    "마감 · 성사":
      "Closed · going ahead",
    "마감 · 최소 수량 미달":
      "Closed · below minimum",
    "결제 차례":
      "Their turn to pay",
    "까지":
      " until",
    "연락해 주세요":
      "please contact them",
    "기다림":
      "Waiting",
    "환불 미리보기":
      "Preview refund",
    "송장번호":
      "Tracking number",
    "송장 넣기":
      "Add tracking",
    "확정 {0} / 최대 {1} · 최소 {2}":
      "Confirmed {0} / max {1} · min {2}",
    "환불 대기 (가게 사정)":
      "Refunds due (shop's side)",
    "대기 신청":
      "Waitlist",
    "결제한 주문 · 송장":
      "Paid orders · tracking",
    "아직 공동구매 품목이 없어요. 아래에서 정해 주세요.":
      "No group-buy items yet. Set them up below.",
    "이 대기 신청을 취소할까요?":
      "Cancel this waitlist entry?",
    "공동구매 최소 수량 미달 환불":
      "Group buy below minimum — refund",
    "보내기 확인 화면을 열었습니다 — {0} {1}, 누르는 것은 사장님입니다":
      "Send review screen opened — {0} {1}. You press the button.",
    "보내기 준비를 못 했습니다 — 주소나 금액을 다시 확인해 주세요":
      "Could not prepare the send — please check the address and amount.",
    "환불 창을 열었습니다 — {0} RVN, 돌려주기는 사장님이 누릅니다":
      "Refund form opened — {0} RVN. You press the refund button.",
    "환불 준비를 못 했습니다 — 환불 대기 목록에 없는 주문입니다":
      "Could not prepare the refund — that order is not on the refund list.",
    "환불 대기(가게 사정) {0}건":
      "{0} refunds due (shop's side)",
    "결제 차례를 알릴 분 {0}명":
      "{0} people to tell it's their turn to pay",
    "송장 넣을 주문 {0}건":
      "{0} orders need tracking",
    "수령일을 2026-11-05 모양으로 적어 주세요.":
      "Write the pickup day like 2026-11-05.",
    "마감일을 2026-10-25 모양으로 적어 주세요.":
      "Write the deadline like 2026-10-25.",
    "마감일이 수령일보다 늦어요.":
      "The deadline is after the pickup day.",
    "공동구매는 최대 수량(남은 수량)을 적어야 해요.":
      "A group buy needs a maximum quantity (stock).",
    "메뉴판 품목에 받는 날·마감일·최소 수량을 붙이면 공동구매가 돼요. 최대 수량은 「남은 수량」이에요. 결제한 분부터 확정되고, 다 차면 손님은 대기 신청만 할 수 있어요. 결제한 예약은 손님이 취소할 수 없어요. 마감까지 최소 수량이 안 모이면 「환불 대기」에 떠요.":
      "Add a pickup day, deadline and minimum to a menu item to sell it as a group buy. The maximum is its stock. Paid customers are confirmed first; once full, customers can only join the waitlist. Paid reservations can't be cancelled by the customer. If the minimum isn't reached by the deadline, the orders appear under Refunds due.",
    "공동구매로 팔 품목 정하기":
      "Choose group-buy items",
    "결제 차례를 기다려 주는 시간":
      "How long a turn to pay stays open",
    "시간":
      "hours",
    "저장하고 올리기":
      "Save and publish",
    "가게 결제·물건 결제 QR·중고 물건은 1%가 개발비입니다. 자산 거래(판매·맞교환·경매)는 고유 한 점(#)만 1%이고 수량형 자산은 0%입니다. 사람 사이 송금에는 개발비가 없습니다.":
      "Shop payments, payment QRs for goods and services, and used goods carry a 1% developer fee. Asset trades (sales, swaps, auctions) carry 1% only for unique one-of-a-kind (#) assets; quantity assets are 0%. Sending to people carries no developer fee.",
    "라비에게 시키세요":
      "Tell Ravi what to do",
    "예: 수료증 120장 만들어 줘":
      "e.g. Make 120 certificates",
    "AI 꺼짐 · 정해진 안내만":
      "AI off · guided answers only",
    "AI 키를 넣으면 라비가 자유롭게 답해요. 지금은 정해진 안내만 보여줘요.":
      "Add an AI key and Ravi can answer freely. For now it only shows fixed guides.",
    "AI가 켜져 있어요. 궁금한 것을 물어보세요.":
      "AI is on. Ask anything you wonder about.",
    "매출 화면에서 확인":
      "Check on the Sales screen",
    "어두운 화면으로":
      "Switch to dark",
    "밝은 화면으로":
      "Switch to light",
    "더 보기, 안 본 소식 있음":
      "More, unseen updates",
    "더 보기":
      "More",
    "내 소개":
      "My page",
    "손님이 보는 얼굴입니다. 「이야기」의 내 이름과 다른 자리입니다 — 개인 대화와 섞이지 않습니다.":
      "This is the face customers see. It is not the name in Talk — the two are kept apart so private chat and the artist stay different people.",
    "PLAYX 주인이 올린 소개입니다":
      "Posted by the owner of PLAYX",
    "이 소개 올리기":
      "Publish this page",
    "사진 고르기":
      "Choose a photo",
    "링크 (없어도 됩니다)":
      "Link (optional)",
    "손님에게 보내기":
      "Send to a guest",
    "팔로우 토큰":
      "Follow token",
    "확인하는 중…":
      "Checking…",
    "올리는 중…":
      "Publishing…",
    "손님에게 보일 얼굴을 아직 안 올렸습니다":
      "You have not published a face for guests yet",
    "사진을 올렸습니다. 아래 단추를 눌러야 소개가 바뀝니다.":
      "Photo uploaded. Press the button below to change the page.",
    "올렸습니다. 손님이 이 얼굴·이름으로 봅니다.":
      "Published. Guests will see this face and name.",
    "이름을 비웠습니다. 손님은 자산 이름으로 봅니다.":
      "Name cleared. Guests will see the asset name.",
    "사진이 너무 큽니다. 8MB 아래로 골라 주세요.":
      "The photo is too large. Please choose one under 8MB.",
    "손님 주소를 받아 붙여넣고 보냅니다. 가게에서 계산할 때 저절로 따라가지 않습니다 — 모르게 받으면 그게 뭔지 모릅니다.":
      "Paste the guest’s address and send. It does not ride along with a shop payment — if they receive it without knowing, they will not know what it is.",
    "내 주소 채우기":
      "Fill in my address",
    "내가 만든 것":
      "Created by me",
    "내가 만든 자산의 파일입니다":
      "This file belongs to an asset you created",
    "내놓은 자산":
      "Assets put up for sale",
    "내용":
      "Message",
    "내일 이맘때":
      "this time tomorrow",
    "넘어가는 순서 바꾸기":
      "Change the fallback order",
    "노드":
      "Node",
    "노드 RPC":
      "Node RPC",
    "노드 꺼짐":
      "Node is off",
    "노드 따라잡는 중":
      "Node is catching up",
    "노드 켜짐":
      "Node is on",
    "노드·IPFS 파일창고·지갑·계산대를 한 프로그램에서 씁니다.":
      "Node, IPFS, wallet and till — all in one program.",
    "노드가 꺼져 있어요":
      "The node is off",
    "노드가 꺼져 있어요.":
      "The node is off.",
    "노드가 바로 꺼집니다.":
      "the node shuts down immediately.",
    "노드가 켜져 있는지 보시고, 잠시 뒤에 다시 눌러 주세요.":
      "Check that the node is running, then press again in a moment.",
    "서버끼리 대화":
      "Server-to-server chat",
    "노드만 켭니다. 앱까지 저절로 켜지면 아무도 없는 방에서 지갑이 열립니다.":
      "Only the node starts. If the app started by itself too, a wallet would open in an empty room.",
    "누구에게":
      "To whom",
    "눌러서 보기":
      "Press to see",
    "다 됐습니다":
      "All done",
    "다른 일도 합니다":
      "I use it for other things too",
    "다른 주소로 보내기 (비우면 기본 주소)":
      "Send to a different address (empty = default)",
    "다른 지갑":
      "a different wallet",
    "다른 폴더 고르기…":
      "Choose another folder…",
    "다른 회사 · 내 컴퓨터의 AI":
      "Other providers · AI on my own computer",
    "다시 감추기":
      "Hide again",
    "다시 열기":
      "Open again",
    "다시 열었습니다.":
      "Opened again.",
    "다시 엽니다":
      "Reopening",
    "다시 읽어오기":
      "Read it again",
    "다시 켤 때까지 가게가 멈춥니다. 영업 중에는 누르지 마세요.":
      "The shop stops until you start it again. Do not press this while open for business.",
    "다시 확인":
      "Check again",
    "다운로드 폴더":
      "Downloads folder",
    "다음":
      "Next",
    "단말기 임대료도 정산 대기도 없습니다.":
      "no terminal rental and no waiting for settlement.",
    "단어를 꺼내는 동안 이 컴퓨터에 임시 파일이 잠깐 생겼다가 지워집니다. SSD에서는 지운 흔적이 완전히 사라지지 않을 수 있습니다.":
      "While the words are extracted, a temporary file briefly appears on this computer and is then deleted. On an SSD, traces of a deleted file may not disappear completely.",
    "단위":
      "Unit",
    "단추가 여덟 개까지입니다. 하나 지우고 다시 말씀해 주세요.":
      "Up to eight buttons. Please delete one and tell me again.",
    "닫기":
      "Close",
    "닫기 (Esc)":
      "Close (Esc)",
    "달러 ($)":
      "USD ($)",
    "담아 따로 두십시오.":
      "and keep it separate.",
    "답에 따라 이 프로그램이 컴퓨터를 얼마나 쓸지 정해집니다. 나머지는 알아서 맞춥니다.":
      "Your answer decides how much of the computer this program uses. We handle the rest.",
    "대신":
      "In exchange,",
    "대화방 이름 (상대와 미리 정한 것)":
      "Room name (agreed with the other side in advance)",
    "더 찍기":
      "Mint more",
    "덮어씁니다":
      "Overwrite",
    "돈 받을 주소":
      "Address that receives the money",
    "돈·발행·설정 전부":
      "Money, issuing, all settings",
    "돕니다.":
      "working as it is.",
    "되돌리는 중…":
      "Restoring…",
    "되돌릴 백업을 고르세요":
      "Choose a backup to restore",
    "되돌릴까요?":
      "Restore it?",
    "되돌립니다":
      "Restore",
    "되읽기":
      "Reload",
    "두 곳에 묻기":
      "Ask two of them",
    "두 노드가 같은 지갑을 쓰면 같은 주소를 두 번 나눠 주고 돈을 잃습니다. 원래 컴퓨터가":
      "If two nodes use the same wallet they hand out the same address twice and money is lost. Use it only when the original computer is",
    "뒤로":
      "Back",
    "드나든 기록":
      "Entry log",
    "들어감":
      "Included",
    "들어오고 나간 것":
      "What came in and went out",
    "들어온 수익":
      "Earnings received",
    "들어온 주문":
      "Orders received",
    "등록하면":
      "Registering",
    "디스크 45 GB → 5 GB, 메모리와 연결도 줄입니다.":
      "Disk 45 GB → 5 GB, and fewer connections and less memory too.",
    "따라잡음":
      "Caught up",
    "따로 있는 GPU 기계":
      "A separate GPU machine",
    "라비":
      "Ravi",
    "라비가 틀리게 답해요":
      "Ravi answers incorrectly",
    "라비를 깨웁니다":
      "Wakes Ravi up",
    "라비에게 묻기":
      "Ask Ravi",
    "레이븐 코어와 같은 주소록":
      "the same address book as Ravencoin Core",
    "레이븐코인으로 받으면 뭐가 좋아?":
      "What is good about getting paid in Ravencoin?",
    "로 고정됩니다.":
      ".",
    "루트 자산":
      "Root asset",
    "를 적어 주세요. 앞부분이 화면과 같은지도 눈으로 맞춰 보세요.":
      ". Also check by eye that the beginning matches what is on screen.",
    "를 한 번만 넣어 주세요.":
      "just once.",
    "만드는 것":
      "What you are creating",
    "만드는 중…":
      "Creating…",
    "만들고 · 되돌리기":
      "Make and restore",
    "말로 불러 주세요":
      "Just read them out",
    "말로 알려주면 화면을 채웁니다":
      "Tell me and I will fill in the screen",
    "맞추는 중…":
      "Matching…",
    "매장 밖에서도 주문·판매 링크가 열립니다. Cloudflare를 지나갑니다.":
      "Order and sale links open from outside the shop too. Traffic passes through Cloudflare.",
    "매장·포장":
      "Dine-in · takeaway",
    "매출 · 장부":
      "Sales · ledger",
    "먼저 계산해 보기":
      "Calculate first",
    "먼저 연습해 보기":
      "Practise first",
    "먼저 예약합니다":
      "Book it first",
    "먼저 이름을 정해 주세요.":
      "Please decide a name first.",
    "메뉴 넣기":
      "Add to the menu",
    "메뉴 넣을게요. 제가 부르는 대로 메뉴판에 넣어 주세요:":
      "Let me add to the menu. Put these on the menu as I read them out:",
    "메뉴 지우기를 그만두었습니다":
      "Cancelled clearing the menu",
    "메뉴가 하나도 없습니다":
      "There is not a single menu item",
    "메뉴판":
      "Menu",
    "메뉴판 올리기":
      "Publish the menu",
    "메모":
      "Note",
    "모델":
      "Model",
    "모든 폰을 끊을까요?":
      "Disconnect every phone?",
    "무엇에 쓰실 것인지 한 줄만 더 적어 주세요.":
      "Please add one more line about what you will use it for.",
    "무엇으로 줄까요":
      "What will you pay with",
    "무엇을":
      "What",
    "무엇을 만들고 싶으신지 말로 적어 보세요":
      "Describe in words what you want to create",
    "무엇을 만들고 싶으신지 한 줄만 적어 주세요.":
      "Please write one line about what you want to create.",
    "무엇을 만들까요":
      "What shall we create",
    "무엇을 할까요? 아래를 누르거나, 그냥 말씀하세요.":
      "What shall we do? Tap something below, or just tell me.",
    "무엇이 달라지나요":
      "What changes",
    "무엇이 잘못됐나요?":
      "What went wrong?",
    "무엇이든 물어봅니다. 화면은 안 건드립니다":
      "Ask anything. I will not touch the screen",
    "문":
      "Door",
    "문 설정":
      "Door settings",
    "문 앞에 두는 화면":
      "The screen you leave at the door",
    "문 저장":
      "Save door",
    "문제 알리기":
      "Report a problem",
    "문제 알리기 창을 열었습니다":
      "Opened the report window",
    "물어보기":
      "Ask something",
    "뭐든 물어보세요":
      "Ask me anything",
    "바깥에서 계산대까지 열기":
      "Open the till from outside too",
    "바깥에서도 열리게":
      "Make it reachable from outside",
    "바꾸기는 실패해도 지금 암호가 그대로 남고, 노드도 꺼지지 않습니다.":
      "If the change fails, your current passphrase stays and the node does not shut down.",
    "바꿀 수 없습니다.":
      "be changed.",
    "밖에서 주문하러 올 주소":
      "The address customers outside come to order from",
    "받기":
      "Receive",
    "받는 분이 알려 준 원본":
      "the original the recipient gave you",
    "받는 주소":
      "Recipient address",
    "받는 중…":
      "Receiving…",
    "받은 것":
      "Received",
    "받은 공지":
      "Notices received",
    "받은 금액":
      "Amount received",
    "받을 주소 만들기":
      "Create a receiving address",
    "받을 주소록":
      "Receiving address book",
    "발행 중…":
      "Issuing…",
    "배달":
      "Delivery",
    "배당":
      "Payouts",
    "백업 둘 곳":
      "Where to keep backups",
    "백업 만들기":
      "Make a backup",
    "백업본을 다른 컴퓨터에서 동시에 켜지 마세요.":
      "Do not run a backup copy on another computer at the same time.",
    "백업에서 되돌리기":
      "Restore from a backup",
    "번 돈 금고로 옮기기":
      "Move takings to the vault",
    "번호 · 시각":
      "Number · time",
    "보내기":
      "Send",
    "보내기 전 확인":
      "Check before sending",
    "보내기가 안 돼요":
      "Sending does not work",
    "보내는 중…":
      "Sending…",
    "보내려면 그때 암호를 묻습니다":
      "You will be asked for the passphrase when sending",
    "보낸 것은 되돌릴 수 없습니다.":
      "What you send cannot be taken back.",
    "보낸 공지는":
      "A notice you have sent",
    "보낸 사람이 같은 돈을 다시 쓸 수 있습니다. 커피 한 잔은 1확인, 값비싼 물건은 더 기다리십시오.":
      "The sender can still spend the same money again. One confirmation is fine for a cup of coffee; wait longer for expensive goods.",
    "보낸 주소":
      "Sending address",
    "보낼 때마다 네트워크 수수료가 듭니다. 답장은 오지 않습니다 — 이건 방송입니다.":
      "Each send costs a network fee. No replies come back — this is a broadcast.",
    "보낼 자산":
      "Asset to send",
    "보냈습니다. 고맙습니다.":
      "Sent. Thank you.",
    "보유자 전원에게":
      "To every holder",
    "보존 중…":
      "Keeping…",
    "보존을 해제할까요?":
      "Stop keeping it?",
    "보존하지 못했습니다":
      "Could not keep it",
    "보존할 항목 없음":
      "Nothing to keep",
    "보통 내가 가진 몫은 빼고 나눕니다.":
      "Usually your own share is excluded from the split.",
    "복구 단어":
      "Recovery words",
    "복구 단어 12개는 어느 경우에도 클라우드에 올라가지 않습니다.":
      "The 12 recovery words never go to the cloud under any circumstances.",
    "복구 단어 보기":
      "Show the recovery words",
    "복구 카드 인쇄":
      "Print a recovery card",
    "복사":
      "Copy",
    "복사가 안 됩니다":
      "Copying is not working",
    "복사해서 위 칸에 붙여넣으세요.":
      "Copy it and paste it into the box above.",
    "복사했습니다":
      "Copied",
    "불러오기":
      "Load",
    "불러오는 중…":
      "Loading…",
    "붙는 곳":
      "Where it applies",
    "붙어 있는 클라우드나 외장 디스크가 없습니다.":
      "No cloud folder or external disk is attached.",
    "브라우저를 열지 못했습니다":
      "Could not open the browser",
    "브랜드 아래 상품 (하위)":
      "Product under a brand (sub)",
    "블록":
      "blocks",
    "공개 장부":
      "public ledger",
    "비우면 수량 × 10":
      "Leave empty for quantity × 10",
    "비워 두면 가게 목록에 이름만 보이고":
      "If you leave it empty, only the name shows in the shop list and",
    "비워 두면 그 요일은 쉬는 날입니다. 닫는 시각이 여는 시각보다 이르면":
      "Leave a day empty and it is a day off. If the closing time is earlier than the opening time, we treat it as",
    "비워 두면 나에게도 보냅니다":
      "Leave empty to send to yourself as well",
    "사용 가능":
      "Available",
    "사장님만":
      "Owner only",
    "사장님을 도울 때":
      "When helping you",
    "사진 올리기":
      "Upload a photo",
    "사진 저장":
      "Photo storage",
    "사진 찍지 마세요. 메모 앱에 적지 마세요. 남에게 보여주지 마세요.":
      "Do not photograph them. Do not put them in a notes app. Do not show them to anyone.",
    "상담 내용, 주의사항":
      "Consultation notes, things to watch",
    "상대가 켜져 있어야":
      "the other side must be switched on",
    "상태":
      "Status",
    "새 버전 확인":
      "Check for a new version",
    "새 암호 (10자 이상)":
      "New passphrase (10 characters or more)",
    "새 암호를 잊으면 돈과 자산은 영원히 사라집니다.":
      "If you forget the new passphrase, your money and assets are gone forever.",
    "새 이름을 공개 장부에 새깁니다. RVN이 소각됩니다.":
      "Carves a new name onto the public ledger. RVN is burned.",
    "새 자산 만들기":
      "Create a new asset",
    "새 주소에 붙일 이름":
      "A name for the new address",
    "새로고침":
      "Refresh",
    "샘플 넣기":
      "Insert an example",
    "샘플 사진 (IPFS 파일창고에 올라가 있습니다)":
      "Sample photo (already on IPFS)",
    "생각하는 중…":
      "Thinking…",
    "서로 다른 AI 두 곳에 같은 것을 묻습니다":
      "Asks the same thing of two different AIs",
    "서버 없이 두 컴퓨터가 직접 주고받습니다. 수수료도 없습니다.":
      "Two computers exchange directly with no server. There is no fee either.",
    "서울 강남구":
      "Gangnam-gu, Seoul",
    "석 달":
      "3 months",
    "설정에서":
      "In the settings",
    "설정에서 AI 열쇠를 넣으시면 라비가 골라 드립니다.":
      "Enter an AI key in the settings and Ravi will choose for you.",
    "설정에서 API 키를 넣으면 켜집니다":
      "It turns on once you enter an API key in the settings",
    "설치 중…":
      "Installing…",
    "세대":
      "Generation",
    "세부 설정":
      "Detailed settings",
    "셸리 스위치를 같은 공유기에 붙이고 셸리 앱에서 IP를 확인해 여기 적으세요. 열림 시간이 지나면":
      "Connect the Shelly switch to the same router, find its IP in the Shelly app, and enter it here. When the open time is up,",
    "셸리 아이디 · 비밀번호":
      "Shelly ID · password",
    "셸리 주소":
      "Shelly address",
    "셸리에 걸어 둔 비밀번호":
      "The password set on the Shelly",
    "소개":
      "About",
    "소비전력 (W)":
      "Power draw (W)",
    "소수점 자리":
      "Decimal places",
    "손님":
      "Customer",
    "손님 QR":
      "Customer QR",
    "손님 질문에 답할 때":
      "When answering customer questions",
    "손님 폰 서버를 켜지 못했습니다.":
      "Could not start the customer phone server.",
    "손님 폰으로 받기":
      "Take orders on customer phones",
    "손님 화면 맨 위가 빈 채로 뜹니다.":
      "The top of the customer screen appears blank.",
    "손님 화면 보기":
      "View the customer screen",
    "손님 화면에 보일 가게 소개를 써 주세요. 제 가게는":
      "Please write the shop introduction customers will see. My shop is",
    "손님에게 보일 글":
      "Text customers will read",
    "손님에게 보일 한마디 — 예: 재료가 떨어졌습니다":
      "One line customers will see — e.g. we have run out of ingredients",
    "손님에게 안 보입니다":
      "Customers will not see you",
    "손님이 QR 을 찍어도 시킬 것이 없습니다.":
      "Even if a customer scans the QR, there is nothing to order.",
    "손님이 QR을 찍어 주문합니다. 같은 wifi 안에서 됩니다.":
      "Customers scan a QR and order. It works on the same wifi.",
    "손님이 걸 수 있는 번호":
      "A number customers can call",
    "손님이 낸 돈의":
      "of what the customer paid",
    "손님이 더 내는 것이 아니라":
      "The customer does not pay extra",
    "손님이 시킨 것":
      "What customers ordered",
    "손님이 주문할 수 있어요":
      "Customers can order",
    "손님이 찾아올 수 있게 쓰세요":
      "Write it so customers can find you",
    "수량":
      "Quantity",
    "수익 계산 · 켜고 끄기":
      "Profit check · start and stop",
    "쉬는 날":
      "Closed",
    "쉬운 설정":
      "Easy setup",
    "스위치가 스스로 닫습니다":
      "the switch closes itself",
    "스위치가 이 값들을 대신 정합니다. 직접 만지실 때만 여세요.":
      "The switches above set these for you. Open this only if you want to change them yourself.",
    "시세를 못 가져왔습니다":
      "Could not fetch the exchange rate",
    "시작일":
      "Start date",
    "시험용 가게 만들기":
      "Create a test shop",
    "시험용 지우기":
      "Delete test data",
    "쓰세요.":
      "use it.",
    "쓰시는 대로 저장합니다. 나라마다 주소 모양이 달라서 쪼개지 않습니다.":
      "We save it exactly as you write it. Address formats differ by country, so we do not split it up.",
    "아래 문장을 그대로 입력하세요.":
      "Type the sentence below exactly.",
    "아래 버튼으로 만듭니다":
      "Create it with the button below",
    "아래 셋에는 열쇠가 들어 있습니다. 붙이지 말고, 찍을 때만 보여 주세요.":
      "The three below contain keys. Do not stick them up — show them only when someone is scanning.",
    "아래 아이콘은 지금 바로 됩니다. 말로 시키시려면":
      "The icons below work right now. To give me instructions in words, add",
    "아무것도 안 고르면 바탕화면에 만듭니다.":
      "If you choose nothing, we create it on the desktop.",
    "아이스 아메리카노":
      "Iced americano",
    "내 잔액 얼마야? · 노래 팔고 싶어 · 게임 찾아줘":
      "Balance? · I want to sell a song · Find a game",
    "아직 안 된 것":
      "Not ready yet",
    "아직 안 된 것이 있습니다":
      "Some things are not ready yet",
    "아직 없습니다":
      "None yet",
    "아직 정해지지 않았습니다":
      "Not decided yet",
    "안 건드리면 지금 그대로":
      "Leave it alone and it keeps",
    "안 걷습니다":
      "Not collected",
    "안 내기":
      "Do not pay",
    "안 붙는 곳":
      "Where it does not apply",
    "안 함":
      "Not included",
    "안녕하세요, 라비입니다.":
      "Hello, I am Ravi.",
    "알겠습니다":
      "Got it",
    "암호 걸기":
      "Set a passphrase",
    "암호 바꾸기":
      "Change passphrase",
    "암호 없음":
      "No passphrase",
    "암호는":
      "The passphrase protects you",
    "암호를 걸면":
      "Once you set a passphrase,",
    "암호를 잊으면 되돌릴 수 없다":
      "If I forget the passphrase it cannot be undone",
    "약 47 GB":
      "about 47 GB",
    "약 6 GB":
      "about 6 GB",
    "어느 자산 보유자에게":
      "To holders of which asset",
    "어느 화면인지·무슨 오류가 났는지는 제가 알아서 같이 보냅니다. 겪으신 것만 적어 주세요.":
      "I will send which screen you were on and what error happened. Just write what you experienced.",
    "어디":
      "Where",
    "어떤 자산의 보유자":
      "Holders of which asset",
    "언제 명단을 굳힐까요":
      "When shall we freeze the list",
    "얼마":
      "How much",
    "없어도 등록됩니다":
      "You can register without one",
    "에 두시면 찾아서 씁니다.":
      "and we will find and use it.",
    "에 있습니다. 아무도 갖고 있지 않으면 찾을 수 없게 됩니다 — 이 컴퓨터가 켜져 있으면 이 컴퓨터가 갖고 있습니다.":
      ". If nobody keeps them, they become unfindable — while this computer is on, this computer keeps them.",
    "엑셀 파일로 내보내기":
      "Export as a spreadsheet",
    "여기서 시작합니다":
      "Start here",
    "여는 시각과 닫는 시각을 둘 다 넣으셔야 나머지 요일에 옮길 수 있습니다.":
      "You need both the opening and closing time before it can be copied to the other days.",
    "여는 중…":
      "Opening…",
    "연결과 뒷일을 줄입니다":
      "Reduces connections and background work",
    "연결만 확인":
      "Just test the connection",
    "연습 시작":
      "Start practice",
    "연습용 돈을 만드는 중…":
      "Creating practice money…",
    "연습용 공개 장부를 켜는 중…":
      "Starting the practice public ledger…",
    "열려 있음":
      "Open",
    "열린 것과":
      "Doors that opened and",
    "열림 시간(초)":
      "Open time (seconds)",
    "열쇠 보기":
      "Show the key",
    "영업 중":
      "Open now",
    "영업시간":
      "Opening hours",
    "영업하는 것으로 봅니다 — 밤 6시 열고 새벽 2시 닫기.":
      "— open at 6 pm, close at 2 am.",
    "영원히":
      "never",
    "예: 강남에서 원두 직접 볶는 작은 카페, 포장만":
      "e.g. a small cafe in Gangnam that roasts its own beans, takeaway only",
    "예: 보내기를 눌렀는데 아무 일도 없어요":
      "e.g. I pressed Send and nothing happened",
    "예: 아메리카노 4500, 카페라떼 5000, 치즈케이크 6500":
      "e.g. americano 4500, cafe latte 5000, cheesecake 6500",
    "예: 우리 헬스장 3개월 회원권을 30명한테 주고 싶어요":
      "e.g. I want to give 30 people a 3-month gym membership",
    "예약":
      "Book it",
    "오늘":
      "Today",
    "오늘 얼마":
      "Today's takings",
    "오늘 팔 것만":
      "only what you will sell today",
    "오래 걸립니다":
      "This takes a while",
    "오래된 컴퓨터":
      "Older computer",
    "오래된 컴퓨터로 아끼기":
      "Save resources on an older computer",
    "오류 없음":
      "No errors",
    "올린 파일은 이 컴퓨터가 보존합니다.":
      "This computer keeps the file you upload.",
    "완전히 죽었을 때만":
      "completely dead",
    "원 (₩)":
      "KRW (₩)",
    "원두 20kg 다음 주에 가능할까요?":
      "Could you do 20 kg of beans next week?",
    "원두를 직접 볶는 작은 카페":
      "A small cafe that roasts its own beans",
    "원두를 직접 볶는 작은 카페입니다":
      "A small cafe that roasts its own beans",
    "원래대로":
      "Undo changes",
    "원본의 끝 4자리":
      "last 4 characters of the original",
    "월요일 시간을 나머지 요일에도":
      "Apply Monday's hours to the other days",
    "월요일부터 채워 주세요":
      "Please fill in Monday first",
    "위에 있는 곳부터 씁니다. 막히거나 실패하면 아래로 넘어갑니다.":
      "We use the one at the top first. If it is blocked or fails, we move down.",
    "위에 적힌 이름을 직접 입력":
      "Type the name written above",
    "위의":
      "The",
    "으로 갑니다. 컴퓨터를 잃어버려도 거기 있는 돈은 무사합니다.":
      ". Even if you lose the computer, the money there is safe.",
    "을 같이 남깁니다 — \"왜 안 열렸지\"가 카운터에서 제일 자주 나오는 질문입니다.":
      "are both recorded — \"why didn't it open\" is the question asked most often at the counter.",
    "을 해야 고쳐집니다 — 빠른 터널 주소는 켤 때마다 바뀌니 임시로만 쓰세요.":
      "to fix it — a quick tunnel address changes every time you start it, so use it only temporarily.",
    "이 가격에 내놓기":
      "List it at this price",
    "이 금액(RVN)을 넘으면":
      "When it exceeds this amount (RVN)",
    "이 기능만 이 컴퓨터 밖으로 나갑니다.":
      "This is the only feature that leaves this computer.",
    "이 노드":
      "This node",
    "이 단어를 아는 사람은 지갑 전부를 가져갈 수 있습니다.":
      "Anyone who knows these words can take the whole wallet.",
    "이 목록은":
      "This list is",
    "이 암호를 잊으면 돈과 자산은 영원히 사라집니다.":
      "If you forget this passphrase, your money and assets are gone forever.",
    "이 앱과 레이븐 코어는 같은 지갑을 씁니다. 동시에 열 수 없습니다.":
      "This app and Ravencoin Core use the same wallet. They cannot be open at the same time.",
    "이 앱도, 레이븐코인도, 누구도 되돌릴 수 없습니다. 복구 방법이 없습니다.":
      "Not this app, not Ravencoin, not anyone can undo it. There is no recovery.",
    "이 이름으로 해 보기":
      "Try it with this name",
    "이 이름은 공개 장부에 영구히 남고 누구도 다시 쓸 수 없습니다. 그대로 다시 입력하세요.":
      "This name stays on the public ledger forever and nobody can ever reuse it. Type it again exactly.",
    "이 이름을 아는 사람은 누구나 들을 수 있습니다. 비밀 대화가 아닙니다.":
      "Anyone who knows this name can listen in. This is not a private conversation.",
    "이 자물쇠의 열쇠":
      "The key to this lock",
    "이 주소는 내 지갑입니다.":
      "This address is your own wallet.",
    "내 지갑끼리 옮기기예요. 돈은 그대로이고 수수료만 나가요.":
      "This is a move between your own addresses. Your money stays yours; only the fee is spent.",
    "이 주소는 공개 장부에 올라가므로, 바뀌면":
      "This address goes onto the public ledger, so if it changes you need a",
    "이 주소로 갑니다":
      "goes to this address",
    "이 지갑의 주소만 씁니다. 직접 입력하지 않는 이유는, 잘못 붙여넣으면 매출이 남에게 갑니다.":
      "Only addresses from this wallet are used. We do not let you type one because a bad paste sends your takings to someone else.",
    "이 컴퓨터":
      "This computer",
    "이 컴퓨터 → AI 열쇠":
      "This computer → AI key",
    "이 컴퓨터 안의 사본은 잠그지 않습니다 — 여기 있는 사람은 이미 지갑을 가졌으므로 잠가도 얻는 것이 없습니다.":
      "The copy inside this computer is not locked — anyone here already has the wallet, so locking gains nothing.",
    "이 컴퓨터, 가게에만 쓰시나요?":
      "Is this computer only for the shop?",
    "이 컴퓨터가 아닌 곳에 두세요.":
      "somewhere other than this computer.",
    "이 컴퓨터로 캐지 않습니다.":
      "This computer does not mine.",
    "이 컴퓨터로도 캐기":
      "Mine on this computer too",
    "이 컴퓨터를 보고 제가 정해 드릴게요.":
      "I will look at this computer and decide for you.",
    "이 컴퓨터를 쓸 수 있는 사람은 지갑도 쓸 수 있습니다":
      "Anyone who can use this computer can use the wallet",
    "이 컴퓨터에 맞게 살펴보는 중…":
      "Checking what this computer can do…",
    "이 컴퓨터에 보존":
      "Kept on this computer",
    "이 컴퓨터에만":
      "only on this computer",
    "이 컴퓨터에서 사본이 사라집니다. 다른 곳에 사본이 없으면 되찾을 수 없습니다.":
      "The copy on this computer disappears. If there is no copy elsewhere, it cannot be recovered.",
    "이 컴퓨터에서 열지 못했습니다":
      "Could not open it on this computer",
    "이 컴퓨터의 파일 창고에서만 찾습니다. 내가 가진 자산 목록을 바깥으로 보내지 않습니다.":
      "We look only in this computer's file store. Your list of assets is never sent outside.",
    "이것 없이는 클라우드 사본을 못 엽니다.":
      "Without it, the cloud copy cannot be opened.",
    "이대로 시작하기":
      "Start as is",
    "이대로 켜기":
      "Start with these settings",
    "이라 돈이 안 나가고, 마음에 안 들면 지우고 다시 하시면 됩니다.":
      ", so no money leaves, and if you do not like it you can wipe it and start again.",
    "이름":
      "Name",
    "이름 (지점명)":
      "Name (branch name)",
    "이름 · 사진 · 주소 · 영업시간 · 등록":
      "Name · photo · address · hours · registration",
    "이름 하나면 시작됩니다. 나머지는 나중에 채우셔도 됩니다.":
      "One name is enough to start. You can fill in the rest later.",
    "이름·전화 뒷자리·회원번호 아무거나 치면 됩니다.":
      "Type a name, the last digits of a phone number, or a member number — any of them.",
    "이름이 공개 장부에 영구히 남고 RVN이 소각됩니다. 이름을 그대로 입력하세요.":
      "leaves the name on the public ledger forever and burns RVN. Type the name exactly.",
    "이미 들어 있는 것이 있습니다":
      "There is something already in there",
    "이미 만들어진 잠긴 백업은 그대로 남습니다.":
      "Locked backups already made stay as they are.",
    "이번 주 휴무 안내":
      "This week's closing notice",
    "읽기 전용":
      "Read only",
    "읽는 중…":
      "Reading…",
    "입니다. 여기서 붙인 이름이 코어에도 보이고, 코어에서 붙인 이름이 여기 보입니다.":
      ". Names you set here appear in Core, and names set in Core appear here.",
    "자격 배지":
      "Credential badge",
    "자격 증명":
      "Credential",
    "자동 발송 켜기":
      "Turn on auto-delivery",
    "자동 확인 (30초)":
      "Auto-check (30 s)",
    "자산":
      "Assets",
    "자산 만들기":
      "Create an asset",
    "자산 보내기":
      "Send an asset",
    "자산 이름":
      "Asset name",
    "자산에 붙은 그림·음악은 공개 장부가 아니라":
      "Pictures and music attached to an asset are not on the public ledger but in the",
    "자산을 가진 사람 전원에게 갑니다. 답장은 받을 수 없습니다.":
      "It goes to everyone holding the asset. You cannot receive replies.",
    "자산을 가진 사람들에게 나눠 줍니다. 회원권·조합원 토큰에 씁니다.":
      "Distributes to everyone holding an asset. Used for membership and co-op tokens.",
    "자산을 발행하려면 지갑을 열어야 합니다.":
      "You must unlock the wallet to issue an asset.",
    "자산을 불러오는 중…":
      "Loading assets…",
    "자산을 하나 만들려고 합니다. 무엇을 물어봐야 하는지부터 알려 주세요.":
      "I want to create an asset. Start by telling me what I should be asked.",
    "자정 넘겨 영업":
      "Open past midnight",
    "자정을 넘겨":
      "staying open past midnight",
    "잠겨 있을 때만":
      "only while it is locked",
    "잠금":
      "Lock",
    "장비 이름":
      "Rig name",
    "재발행 가능":
      "Reissuable",
    "재발행(RVN 소각)":
      "reissue (burning RVN)",
    "재발행을 껐으므로 수량과 파일을 영원히 못 바꿉니다":
      "Reissue is off, so the quantity and file can never be changed",
    "저장":
      "Save",
    "저장 중…":
      "Saving…",
    "저장됩니다 — 공개 장부에 올리면 지울 수 없고, 누구나 회원 명단과 계약 종료일을 볼 수 있게 됩니다.":
      "— putting them on the public ledger would make them unerasable, and anyone could see your member list and contract end dates.",
    "저장하고 다시 켜기 안내":
      "Save and restart guide",
    "저장했습니다":
      "Saved",
    "저장했습니다.":
      "Saved.",
    "전기값이 더 나갈 수 있습니다.":
      "the electricity may cost more than you earn.",
    "전기요금 (원/kWh)":
      "Electricity price (KRW/kWh)",
    "전부 이 컴퓨터에 둡니다":
      "Keep everything on this computer",
    "전원이 돌아오면 노드가 저절로 켜집니다. 앱은 켜지지 않습니다.":
      "When power returns the node starts by itself. The app does not.",
    "전체":
      "All",
    "전체 명단":
      "Full list",
    "전체 얼마":
      "Total amount",
    "전화":
      "Phone",
    "정문":
      "Front door",
    "정전 뒤 자동으로 켜기":
      "Start automatically after a power cut",
    "제 일도 하는 컴퓨터입니다. 꼭 필요한 만큼만 쓰게 합니다.":
      "A computer you also work on. We use only what is needed.",
    "제가 정해 드려요":
      "I will decide for you",
    "제목":
      "Subject",
    "제한 자산":
      "Restricted asset",
    "종류":
      "Type",
    "종이에 적어":
      "Write them on paper and keep them",
    "종이에 적어 12단어와 같이 보관하세요.":
      "Write it on paper and keep it with the 12 words.",
    "좌표 (선택)":
      "Coordinates (optional)",
    "주문 버튼이 안 생깁니다.":
      "no order button appears.",
    "주문·계산이 안 돼요":
      "Ordering or payment does not work",
    "주문·회원확인만":
      "Orders and member checks only",
    "주문마다 자동으로 만들어지는 주소는 목록에 넣지 않습니다 — 하루 장사하면 수십 줄이 되어 직접 붙인 이름이 묻힙니다.":
      "Addresses created automatically for each order are kept out of this list — one day of trading makes dozens of rows and buries the names you set yourself.",
    "주문마다 주소가 따로 생깁니다. 그 주소로 들어온 돈만 그 주문의 결제입니다.":
      "Each order gets its own address. Only money arriving at that address counts as payment for that order.",
    "주소":
      "Address",
    "주소 만들고 폰 여는 중…":
      "Creating the address and opening the phone…",
    "주소 만들기":
      "Create address",
    "주소를 만들지 못했습니다":
      "Could not create the address",
    "주소를 복사했습니다":
      "Address copied",
    "주소를 복사했습니다. 브라우저에 붙여넣어 확인하세요.":
      "Address copied. Paste it into a browser to check.",
    "주소를 읽지 못했습니다":
      "Could not read the address",
    "준비됐습니다. 「이 이름으로 해 보기」를 눌러 보세요.":
      "Ready. Try pressing \"Try it with this name\".",
    "지갑":
      "Wallet",
    "지갑 12단어·열쇠·주소·잔액은 보내지 않습니다.":
      "The wallet's 12 words, keys, addresses and balance are never sent.",
    "지갑 암호":
      "Wallet passphrase",
    "지갑 잠금":
      "Wallet lock",
    "지갑 파일도 같이 올라가지만, 잠겨 있어서 클라우드 계정이 털려도 열 수 없습니다.":
      "The wallet file goes up too, but it is locked, so even a breached cloud account cannot open it.",
    "지갑에 암호 걸기":
      "Set a passphrase on the wallet",
    "지갑을 열지 못했습니다":
      "Could not unlock the wallet",
    "지갑이 안 열려요":
      "The wallet will not open",
    "지갑이 잠겨 있습니다. 이 한 번만 열고 곧바로 다시 잠급니다.":
      "The wallet is locked. We open it just this once and lock it again immediately.",
    "지갑이 잠깐 열립니다.":
      "the wallet opens briefly.",
    "지금 결제를 바로 확인합니다":
      "Payments are confirmed instantly",
    "지금 닫기":
      "Close now",
    "지금 닫기 (시간표보다 우선)":
      "Close now (overrides opening hours)",
    "지금 상태":
      "Right now",
    "지금 설치할까요?":
      "Install it now?",
    "지금 쓰는 암호":
      "Current passphrase",
    "지금 쓸 곳":
      "What to use now",
    "지금 잠그기":
      "Lock now",
    "지금 켜기":
      "Turn it on now",
    "지금 터널 주소 넣기":
      "Use the current tunnel address",
    "지금은 걷지 않습니다. 받으신 금액이 전부 사장님 것입니다.":
      "Not collected right now. Everything you receive is yours.",
    "지금은 닫혀 있습니다":
      "Currently closed",
    "지금은 암호 없이 보낼 수 있는 상태입니다. 자리를 비우기 전에 잠그세요.":
      "Right now money can be sent without a passphrase. Lock it before you leave your seat.",
    "지금이 최신입니다.":
      "You are up to date.",
    "이 설치 방식에서는 자동으로 바꿀 수 없습니다. 새 설치 파일을 내려받아 주세요.":
      "This installation type cannot update itself. Please download the new installer.",
    "지도 앱에서 복사해 붙여넣기":
      "Copy from a maps app and paste",
    "지도 주소를 복사했습니다. 브라우저에 붙여넣으세요.":
      "Map link copied. Paste it into a browser.",
    "지도에서 확인":
      "Check on a map",
    "지우고 처음부터":
      "Wipe and start over",
    "지우는 중…":
      "Deleting…",
    "지울 수 없습니다.":
      "cannot be deleted.",
    "지웁니다":
      "Delete it",
    "지웠습니다. 「연습 시작」부터 다시 하시면 됩니다.":
      "Deleted. Start again from \"Start practice\".",
    "지점 이름 · 손님 폰 연결 · 백업 · 금고 — 매일 여실 필요 없어요":
      "Branch name · customer phone link · backup · vault — no need to open these daily",
    "지킬 것이 없습니다":
      "Nothing to keep",
    "지킵니다. 자동 판매를 켜면 잠금이 풀리고, 그동안은 암호가 없는 것과 같습니다.":
      ". Turning on auto-selling unlocks it, and during that time it is as if there were no passphrase.",
    "직원":
      "Staff",
    "직원 폰도 같이 끊깁니다. 새 QR을 다시 찍어야 합니다.":
      "Staff phones are disconnected too. They will need to scan a new QR.",
    "직접 입력":
      "Enter manually",
    "진짜 지갑은 건드리지 않습니다.":
      "Your real wallet is never touched.",
    "진짜로 보내기":
      "Send for real",
    "진짜와 똑같이 한 번 해 보실 수 있습니다.":
      "You can go through it exactly as the real thing.",
    "찾는 중…":
      "Searching…",
    "채굴":
      "Mining",
    "채굴 · 그냥 보내기 · 자산 발행":
      "Mining · plain sends · issuing assets",
    "채굴 켜기":
      "Start mining",
    "채굴기 실행 파일 이름":
      "Miner executable name",
    "채널":
      "Channel",
    "채웠습니다. 고쳐서 쓰세요.":
      "Filled in. Edit it as you like.",
    "처음 보내는 주소입니다.":
      "This is an address you are sending to for the first time.",
    "처음 한 번 하는 것들":
      "Things you do once",
    "공개 장부에 가게를 등록하지 않았습니다":
      "The shop is not registered on the public ledger",
    "공개 장부에 남을 이름":
      "The name that stays on the public ledger",
    "공개 장부에 영구히 남고 누구나 볼 수 있습니다.":
      "It stays on the public ledger forever and anyone can see it.",
    "공개 장부에 저장되는 이름은 영문 대문자만 가능합니다. 손님이 보는 이름은 위에 적은 것입니다.":
      "The name stored on the public ledger can only use capital letters. What customers see is the name you typed above.",
    "공개 장부에서 직접 확인하실 수 있습니다. 카드 수수료(2~3%)와 달리":
      "You can verify it directly on the public ledger. Unlike card fees (2–3%), there is",
    "공개 장부는 지나간 순간의 명단을 되돌려주지 않습니다. 먼저 예약해야 그 블록이 지날 때 명단이 굳습니다.":
      "The public ledger will not give you a holder list from a moment that has passed. You must book it first, and the list freezes when that block goes by.",
    "최근 거래":
      "Recent transactions",
    "출입 · 회원":
      "Entry · Members",
    "취소":
      "Cancel",
    "치즈케이크":
      "Cheesecake",
    "카운터에 붙이는 것":
      "The one you stick on the counter",
    "카운터에 붙이세요. 이 QR 에는 열쇠가 없어 누가 봐도 괜찮습니다.":
      "Stick this on the counter. This QR holds no key, so it is fine for anyone to see.",
    "카페라떼":
      "Cafe latte",
    "칸이 비어 있어요. 키를 붙여넣고 다시 눌러 주세요.":
      "The box is empty. Paste the key and press again.",
    "캘 기계의 그래픽카드":
      "Graphics card of the mining machine",
    "커피값을 4500원으로 올릴까?":
      "Shall I raise the coffee price to 4,500 won?",
    "컴퓨터가 죽으면 이 열쇠도 같이 사라집니다.":
      "If the computer dies, this key dies with it.",
    "컴퓨터를 살펴보는 중…":
      "Looking over the computer…",
    "켜 두시길 권합니다.":
      "We recommend leaving this on.",
    "켜기":
      "Turn on",
    "켜면 QR 네 개가 나옵니다 — 사장님·직원·검표·손님.":
      "Turning it on produces four QR codes — owner, staff, door check, customer.",
    "쿠폰 · 회원권":
      "Coupons · memberships",
    "쿠폰 · 회원권 · 굿즈":
      "Coupons · memberships · merch",
    "클라우드":
      "Cloud",
    "클라우드로 나가는 파일은 저희가 한 번 더 잠급니다.":
      "Files that go to the cloud are locked once more by us.",
    "키 (없으면 비움)":
      "Key (leave empty if none)",
    "테이블마다 다른 QR 을 인쇄하려면":
      "To print a different QR for each table",
    "파일":
      "File",
    "파일 고르기":
      "Choose a file",
    "파일 지키기":
      "Keep the files",
    "IPFS":
      "IPFS",
    "파일을 고르면 여기 자동으로 채워집니다":
      "This fills in automatically once you choose a file",
    "파일을 안 붙이셨습니다 — 나중에 붙이려면 재발행이 켜져 있어야 합니다":
      "You did not attach a file — to attach one later, reissue must be on",
    "파일이 자산의 얼굴입니다. 없어도 발행은 됩니다.":
      "The file is the asset's face. You can still issue without one.",
    "IPFS 꺼짐":
      "IPFS is off",
    "IPFS 켜짐":
      "IPFS is on",
    "판":
      "version",
    "판매중":
      "On sale",
    "팔고 있는 것":
      "What is on sale",
    "팔기":
      "Sell",
    "이 방식의 판매는 아직 열리지 않았어요 · 곡·파일 판매(이용료 1%)는 「팔기」에서 할 수 있어요.":
      "Selling this way is not open yet · Songs and files can be sold (1% service fee) in “Sell”.",
    "팔린 자산을 보내려면":
      "To send a sold asset,",
    "폰을 같은 와이파이에 붙이고 찍으세요":
      "Connect the phone to the same wifi and scan",
    "폰을 잃어버렸어요":
      "I lost my phone",
    "풀":
      "Pool",
    "품목 추가":
      "Add an item",
    "프로그램이 다시 시작합니다. 손님이 주문 중이면 그 화면이 끊깁니다.":
      "The program will restart. If a customer is ordering, their screen will cut out.",
    "프로그램이 안 켜져요":
      "The program will not start",
    "하고, 지나간 말은 남지 않습니다. 손님 폰에는 닿지 않습니다 — 그쪽은 위의 공지나 매장 wifi를 씁니다.":
      ", and past messages are not kept. It does not reach customer phones — for that, use the notices above or the shop wifi.",
    "하루 200번까지 옵니다. 싸고 빠른 곳이 위로 오는 게 유리합니다.":
      "Up to 200 a day arrive. It pays to put a cheap, fast provider on top.",
    "하루 자동 발송 한도 (수량)":
      "Daily auto-delivery limit (quantity)",
    "하위 자산":
      "Sub asset",
    "한 번 더":
      "Once more",
    "한 번 켜면 되돌릴 수 없습니다.":
      "Once turned on, this cannot be undone.",
    "한 번 하는 일":
      "One-time tasks",
    "한 사람에 하나 (유니크)":
      "One per person (unique)",
    "한국어 — 강남 카페":
      "Korean — Gangnam Cafe",
    "한도는 판매를 막는 것이 아니라, 뭔가 잘못됐을 때 손실이 멈추는 선입니다. 하루 100개 팔 생각이면 100으로 두세요.":
      "The limit is not there to block sales; it is the line where losses stop if something goes wrong. If you plan to sell 100 a day, set 100.",
    "한쪽만 적혀서 저장되지 않습니다":
      "Only one side filled — not saved",
    "할 말":
      "Message",
    "해시레이트 (MH/s)":
      "Hash rate (MH/s)",
    "해제하지 못했습니다":
      "Could not release it",
    "해제합니다":
      "Release",
    "홍길동 · 5678 · A7K2":
      "Jane Doe · 5678 · A7K2",
    "화면":
      "screen",
    "화면 문제":
      "Something looks wrong",
    "화면 채우기":
      "Fill in the screen",
    "확인":
      "OK",
    "확인 불가":
      "Cannot verify",
    "확인 수가 0이면 아직":
      "If the confirmation count is 0, it is",
    "확인 중…":
      "Checking…",
    "확인하지 못했습니다. 인터넷을 확인해 주세요.":
      "Could not check. Please check your internet.",
    "회원 등록":
      "Register a member",
    "회원권 번호":
      "Membership number",
    "회원번호를 공개 장부에 하나 찍습니다 (":
      "This mints one member number on the public ledger (",
    "횟수":
      "Visits",
    "횟수권 (10회 등)":
      "Count pass (e.g. 10 visits)",

    /* ── 러스트에서 올라오는 오류 40개 (2026-08-29) ─────────────────
       사장이 겁먹는 그 순간에만 뜨는 말이다. 화면을 걸어서는 못 걷는다.
       노드·지갑·가게·주문·결제·저장에서 자주 나는 것만 골랐다.
       값이 섞인 것(`{}`)은 이 방식으로 못 옮겨서 뺐다. */
    "받는 주소가 올바르지 않습니다.":
      "The recipient address is not valid.",
    "주소가 올바르지 않습니다.":
      "The address is not valid.",
    "올바른 레이븐 주소가 아닙니다.":
      "That is not a valid Ravencoin address.",
    "주소가 비어 있습니다.":
      "The address is empty.",
    "금액은 0보다 커야 합니다.":
      "The amount must be greater than 0.",
    "금액이 0보다 커야 합니다.":
      "The amount must be greater than 0.",
    "수량은 0보다 커야 합니다.":
      "The quantity must be greater than 0.",
    "보낼 금액이 0보다 커야 합니다.":
      "The amount to send must be greater than 0.",
    "주소 검사값이 맞지 않습니다. 잘못 옮겨 적으신 것 같습니다.":
      "The address checksum does not match. It looks like it was copied down incorrectly.",
    "이 지갑의 주소입니다. 다른 지갑(코어 지갑이나 개인 지갑)의 주소를 넣으세요.":
      "This address belongs to this wallet. Enter an address from another wallet (Core or a personal one).",
    "두 번 입력한 암호가 서로 다릅니다.":
      "The two passwords do not match.",
    "암호는 10자 이상이어야 합니다.":
      "The password must be at least 10 characters.",
    "암호는 10자 이상이어야 합니다. 잊지 않으면서 남이 못 맞출 것으로 정하세요.":
      "The password must be at least 10 characters. Choose one you will not forget but others cannot guess.",
    "새 암호를 두 번 다르게 입력하셨습니다.":
      "The new password was typed differently the second time.",
    "잠금 해제는 10초에서 1시간 사이만 됩니다.":
      "Unlocking is only allowed between 10 seconds and 1 hour.",
    "지갑 암호가 필요합니다.":
      "The wallet password is required.",
    "암호를 확인하지 못했습니다. 다시 해 주세요.":
      "Could not verify the password. Please try again.",
    "자산을 조회할 수 있는 서버가 없습니다. ElectrumX를 켜거나 인터넷을 확인하세요.":
      "No server is available to look up assets. Start ElectrumX or check your internet.",
    "노드가 다시 뜨지 않았습니다. 「이 컴퓨터」에서 상태를 봐 주세요.":
      "The node did not come back up. Check its status under “This computer”.",
    "ravend 를 찾지 못했습니다.":
      "Could not find ravend.",
    "이 폴더에 wallet.dat 이 없습니다. 레이븐 코어의 데이터 폴더를 골라 주세요.":
      "There is no wallet.dat in this folder. Choose the Ravencoin Core data folder.",
    "그런 폴더가 없습니다.":
      "That folder does not exist.",
    "주소를 받지 못했습니다. 인터넷 연결을 확인해 주세요.":
      "Could not get an address. Please check your internet connection.",
    "가게 이름이 없습니다.":
      "The shop name is missing.",
    "주문 주소는 https:// 여야 합니다.":
      "The order address must start with https://.",
    "결제 금액이 0보다 커야 합니다.":
      "The payment amount must be greater than 0.",
    "이 가게에는 아직 정보가 붙어 있지 않습니다.":
      "This shop has no information attached yet.",
    "수량이 올바르지 않습니다.":
      "The quantity is not valid.",
    "등록되지 않은 회원입니다.":
      "This member is not registered.",
    "이름이 필요합니다.":
      "A name is required.",
    "그런 예약이 없습니다.":
      "That booking does not exist.",
    "방금 다른 분이 그 시간을 잡았습니다. 다른 시간을 골라 주세요.":
      "Someone else just took that time. Please choose another one.",
    "지난 시각은 예약할 수 없습니다.":
      "You cannot book a time in the past.",
    "환불 금액이 0보다 커야 합니다.":
      "The refund amount must be greater than 0.",
    "환불받을 주소가 올바르지 않습니다.":
      "The refund address is not valid.",
    "그런 표가 없습니다.":
      "That ticket does not exist.",
    "폴더가 아닙니다. 저장할 폴더를 고르세요.":
      "That is not a folder. Choose a folder to save into.",
    "이 백업은 다른 컴퓨터에서 만든 것입니다. 그때 정하신 암호를 넣어 주세요.":
      "This backup was made on another computer. Enter the password you set at that time.",
    "이 백업의 열쇠가 손상됐습니다.":
      "The key in this backup is damaged.",
    "열쇠가 짧습니다. 종이에 적힌 것을 다시 봐 주세요.":
      "The key is too short. Please check the one written on your paper again.",
  },
  ja: {
    "레이븐볼트 백업":
      "RavenVault バックアップ",
    "백업 찾기":
      "バックアップを探す",
    "확인되지 않아 목록에서 뺀 파일 {0}개 — 손상됐거나 끝까지 저장되지 않은 백업입니다.":
      "確認できず一覧から外したファイル {0} 件 — 破損しているか、最後まで保存されていないバックアップです。",
    "찾은 백업이 없습니다. 「백업에서 되돌리기」로 직접 고르세요.":
      "バックアップが見つかりません。「バックアップから戻す」で直接選んでください。",
    "옛 이름":
      "旧名",
    "이전 판":
      "一つ前",
    "완료 기록 없음":
      "完了記録なし",
    "폴더":
      "フォルダ",
    "이 백업 열기":
      "このバックアップを開く",
    "찾은 레이븐볼트 백업 {0}개":
      "見つかった RavenVault バックアップ {0} 件",
    "최근 것이 위에 있습니다. 같은 백업이 여러 곳에 있으면 한 번만 보입니다.":
      "新しいものが上です。同じバックアップが複数の場所にあっても一度だけ表示します。",
    "내 서류함":
      "書類",
    "바탕화면":
      "デスクトップ",
    "이 파일은 레이븐볼트 백업이 아닙니다.":
      "このファイルは RavenVault のバックアップではありません。",
    "눌러서 깨우기": "押して起こす",
    "저장하고 연결 확인": "保存して接続を確認",
    "저장된 키로 연결 확인": "保存済みキーで接続を確認",
    "연결을 확인하는 중…": "接続を確認中…",
    "{0} 연결을 확인했어요. 이제 무엇이든 물어보세요.": "{0} への接続を確認しました。何でも聞いてください。",
    "저장 또는 연결을 확인하지 못했어요. 키와 네트워크를 확인하고 다시 눌러 주세요.": "保存または接続を確認できませんでした。キーとネットワークを確認して、もう一度押してください。",
    "AI 키가 OS 보안 저장소 대신 이 컴퓨터의 평문 파일에 남아 있습니다(파일 권한 0600).": "AI キーが OS の安全な保存場所ではなく、このコンピューターの平文ファイルに残っています（権限 0600）。",
    "가게 색 미리보기 — 저장을 누르면 적용됩니다.": "お店の色のプレビュー — 保存を押すと反映されます。",
    "가게 색을 저장했습니다.": "お店の色を保存しました。",
    "만료된 연결을 갱신하지 못했습니다. 저장소 권한·남은 공간을 확인한 뒤 이 컴퓨터에서 폰 연결/손님 QR을 다시 열어 주세요. 새 QR은 아직 만들지 않았습니다.": "期限切れの接続を更新できませんでした。保存先の権限と空き容量を確認し、このパソコンで「スマホ接続／お客様 QR」をもう一度開いてください。新しい QR はまだ作成していません。",
    "연결 열쇠가 만료되어 새로 만들었습니다. RavenVault 폰 앱에서 새 QR을 다시 찍어 주세요.": "期限切れの接続キーを更新しました。RavenVault のスマホアプリで新しい QR をもう一度読み取ってください。",
    "와이파이 숫자 이사는 백업 암호를 안전하게 전달할 수 없어 중단했습니다. 옛 컴퓨터에서 암호화 백업 파일(예: 이사.zip.pxlock)을 만들고 USB로 새 컴퓨터에 옮긴 뒤 복구하세요. 백업 암호는 파일과 따로 전달하세요. 자산을 새로 만들지 마세요.": "Wi-Fi の数字コードによる移行は、バックアップのパスワードを安全に渡せないため停止しました。古いパソコンで暗号化バックアップ（例: 이사.zip.pxlock）を作り、USB で新しいパソコンへ移して復元してください。パスワードはファイルと別に渡してください。資産を作り直さないでください。",
    "RavenVault 폰 앱에서 연결 QR을 찍어 주세요.": "RavenVault のスマホアプリで接続 QR を読み取ってください。",
    "사장": "オーナー",
    "문 앞": "入口",
    "지우기": "削除",
    "이 메모를 지울까요?": "このメモを削除しますか？",
    "메모를 저장하지 못했습니다.": "メモを保存できませんでした。",
    "메모는 1~300자 한 줄로 적어 주세요.": "メモは1〜300文字の1行で入力してください。",
    "메모는 한 회원에 50개까지 적을 수 있습니다.": "会員1人につきメモは50件までです。",
    "아직 메모가 없습니다": "メモはまだありません",
    "메모가 바뀌었습니다. 다시 열어 주세요.": "メモが変更されました。会員を開き直してください。",
    "회원 정보 설정": "会員情報の設定",
    "기간권은 종료 후, 횟수권과 종료일 없는 이용권은 마지막 이용 후 설정한 보관 기간이 지나면 이름·전화·메모·추가 정보를 자동 삭제합니다. 회원번호와 출입·동의 기록은 남습니다.": "期間券は終了後、回数券と終了日のない利用券は最終利用後、設定した保存期間が過ぎると氏名・電話・メモ・追加情報を自動削除します。会員番号と入退場・同意記録は残ります。",
    "동의 내용이 바뀌었어요. 다시 읽고 동의해 주세요.": "同意内容が変わりました。もう一度読んで同意してください。",
    "마지막 자동 정리: {0} · {1}명 정리": "前回の自動削除：{0} · {1}人の情報を削除",
    "아직 자동 정리를 하지 않았어요": "自動削除はまだ実行されていません",
    "마지막 자동 정리가 실패했어요: {0} 하루 뒤 다시 시도해요.": "前回の自動削除に失敗しました：{0} 1日後に再試行します。",
    "회원 정보 설정 파일이 손상되었어요. 설정을 다시 저장해 주세요.": "会員情報の設定ファイルが破損しています。設定を保存し直してください。",
    "회원 정보 설정 파일이 손상되었습니다.": "会員情報の設定ファイルが破損しています。",
    "회원 장부를 읽지 못했습니다.": "会員台帳を読み込めませんでした。",
    "정리 중 오류가 났습니다.": "削除中にエラーが発生しました。",
    "이 가게 컴퓨터와 그 백업에": "この店のコンピューターとそのバックアップに",
    "명단은 이 가게 컴퓨터와 그 백업에 저장됩니다. 다른 기기에서는 다시 보입니다.": "リストはこの店のコンピューターとそのバックアップに保存されます。他の端末では再び表示されます。",
    "문 앞에서 회원으로 등록할 때 받는 정보를 정합니다.": "入口で会員登録する際に収集する情報を設定します。",
    "회원 정보 받기": "会員情報の収集",
    "회원 정보 보관": "会員情報の保存期間",
    "이름만": "名前のみ",
    "이름+전화 뒷자리 4자리": "名前＋電話番号の下4桁",
    "이름+전화 전체": "名前＋電話番号全体",
    "12개월": "12か月",
    "회원 정보 설정 저장": "会員情報の設定を保存",
    "회원 정보 설정을 읽지 못했습니다.": "会員情報の設定を読み込めませんでした。",
    "회원 정보 설정을 저장했습니다.": "会員情報の設定を保存しました。",
    "직원 폰 암호 열쇠를 읽지 못했어요. 새 폰 앱의 회원 기능이 멈춰 있어요.": "スタッフ用スマホの暗号鍵を読み込めませんでした。新しいスマホアプリの会員機能は止まっています。",
    "옛 폰이나 브라우저 화면이 손님 정보를 암호 없이 보내려 해서 막았어요: {0}번 · 마지막 {1}": "古いスマホまたはブラウザ画面がお客様の情報を暗号化せずに送ろうとしたため、ブロックしました：{0}回 · 最終 {1}",
    "옛 폰이나 브라우저 화면이 손님 정보를 암호 없이 보냈어요: {0}번 · 마지막 {1}": "古いスマホまたはブラウザ画面がお客様の情報を暗号化せずに送りました：{0}回 · 最終 {1}",
    "직원 폰 암호 설정을 읽지 못했습니다.": "スタッフ用スマホの暗号設定を読み込めませんでした。",
    "직원 폰 암호 설정을 저장하지 못했습니다.": "スタッフ用スマホの暗号設定を保存できませんでした。",
    "옛 폰의 암호 없는 연결 막기": "古いスマホからの暗号化されていない接続をブロック",
    "켜면 옛 폰 앱과, 폰 브라우저로 연 직원·검표 화면의 표 확인·회원 기능이 멈춥니다. 새 폰 앱은 그대로 됩니다.": "オンにすると、古いスマホアプリと、スマホのブラウザで開いたスタッフ・入場確認画面のチケット確認・会員機能が止まります。新しいスマホアプリはそのまま使えます。",
    "회원 정보 설정을 저장하지 못했습니다.": "会員情報の設定を保存できませんでした。",
    "회원 한 명 지금 지우기": "この会員を今すぐ削除",
    "이 회원의 정보와 출입 기록을 모두 지울까요? 되돌릴 수 없습니다.": "この会員の情報と入退場履歴をすべて削除しますか？元に戻せません。",
    "회원 정보를 지우지 못했습니다.": "会員情報を削除できませんでした。",
    "회원권과 출입 기록은 남습니다. 보관기간이 지난 개인정보는 자동 삭제됩니다.": "会員券と入退場履歴は残ります。保存期間を過ぎた個人情報は自動削除されます。",
    "손님이 동의했어요": "お客様の同意を確認しました",
    "전화 전체": "電話番号全体",
    "전화 뒷자리 4자리": "電話番号の下4桁",
    "이름·전화 뒷자리": "名前・電話番号の下4桁",
    "이름·전화": "名前・電話番号",
    "이 가게는 회원 정보를 받지 않습니다.": "この店舗では会員情報を収集しません。",
    "손님의 동의를 확인해 주세요.": "お客様の同意を確認してください。",
    "이름에는 제어문자를 넣을 수 없습니다.": "名前に制御文字は使用できません。",
    "전화번호의 숫자를 적어 주세요.": "電話番号の数字を入力してください。",
    "전화번호를 확인해 주세요.": "電話番号を確認してください。",
    "나눠주기":
      "保有者に配る",
    "가게 안 사진 (여러 장)":
      "店内の写真",
    "사진 여러 장 고르기":
      "写真を複数選ぶ",
    "없어도 됩니다":
      "なくても大丈夫",
    "장 올렸습니다. 바꾸셔도 소각은 없습니다.":
      "枚アップしました。変更に費用はかかりません。",
    "올려 두신 사진입니다. 다시 고르시면 통째로 바뀝니다.":
      "アップ済みの写真です。選び直すと全部入れ替わります。",
    "RavenVault Desktop을 무엇으로 쓰실 건가요?":
      "RavenVault Desktop を何に使いますか?",
    "한 번만 여쭙습니다. 나중에 「이 컴퓨터」에서 바꾸실 수 있고, 바꿔도 아무것도 지워지지 않습니다.":
      "一度だけお尋ねします。あとで「このコンピュータ」で変更でき、変更しても何も消えません。",
    "레이븐코인을 돕고 싶어요":
      "Ravencoin を手伝いたい",
    "켜 두기만 하면 됩니다. 이 컴퓨터가 공개 장부를 지키고, 다른 가게의 공지를 나르고, 사진을 나눠 갖습니다. 그래픽카드가 있으면 캘 수도 있습니다.":
      "起動しておくだけです。このコンピュータが公開台帳を守り、他店のお知らせを運び、写真を分け合います。グラフィックカードがあれば採掘もできます。",
    "장사에 쓸 거예요":
      "商売に使います",
    "위의 것을 전부 하면서, 손님 QR·메뉴판·결제·기간권·회원까지 씁니다. 가게가 없어도 괜찮습니다 — 만드는 것부터 같이 합니다.":
      "上記すべてに加えて、お客様QR・メニュー・決済・定期券・会員まで使います。お店がなくても大丈夫です — 作るところから一緒にします。",
    "돕는 중":
      "協力中",
    "이 프로그램을 무엇으로 쓰시나요":
      "このプログラムを何に使いますか",
    "레이븐코인 돕기":
      "Ravencoin を手伝う",
    "장사에 쓰기":
      "商売に使う",
    "공개 장부 지키기":
      "公開台帳を守る",
    "공지 나르기":
      "お知らせを運ぶ",
    "사진 나눠 갖기":
      "写真を分け合う",
    "캐기":
      "採掘",
    "하고 있습니다":
      "動作中",
    "켜 두는 것만으로 이 그물이 촘촘해집니다. 가게가 늘수록 남의 릴레이가 끊겨도 서로 붙습니다.":
      "起動しておくだけでこの網が密になります。店が増えるほど、他のリレーが切れても互いにつながります。",
    "아직 못 하고 있는 것":
      "まだできないこと",
    "이 노드는 아직 남의 지갑 잔액을 대신 답해 주지 못합니다. 주소 색인이 꺼져 있기 때문입니다. 켜면 이 컴퓨터가 실제로 남을 돕게 됩니다.":
      "このノードはまだ他人のウォレット残高に代わって答えられません。アドレス索引がオフだからです。オンにすればこのコンピュータが実際に他の人を助けます。",
    "주소 색인 켜기":
      "アドレス索引をオンにする",
    "바깥 연결":
      "外部接続",
    "바깥 연결 켜짐":
      "外部接続オン",
    "바깥 연결 꺼짐":
      "外部接続オフ",
    "바깥에서 들어올 수 있습니다":
      "外部から入れます",
    "가게 안에서만 됩니다":
      "店内のみ",
    "준비물":
      "必要なもの",
    "갖춰져 있습니다":
      "そろっています",
    "아직 안 받았습니다":
      "まだ受け取っていません",
    "손님이 가게 밖에서도 QR 로 들어옵니다.":
      "お客様が店の外からもQRで入れます。",
    "지금은 같은 와이파이에 있는 손님만 들어옵니다. 밖에서도 받으려면 켜세요.":
      "今は同じWi-Fiのお客様だけ入れます。外からも受けるならオンにしてください。",
    "컴퓨터를 켜면 저절로 시작":
      "コンピュータを起動すると自動で開始",
    "정전이나 재시작 뒤에도 손님 QR 이 살아 있습니다.":
      "停電や再起動のあとも、お客様QRは生きています。",
    "바깥 연결 끄기":
      "外部接続をオフ",
    "준비물 받고 켜기":
      "必要なものを取得してオン",
    "주소 복사":
      "アドレスをコピー",
    "주소 색인 — 이 노드로 지갑도 열기":
      "アドレス索引 — このノードでウォレットも開く",
    "지금은 손님 지갑이 잔액을 우리 서버 한 곳에 묻습니다. 이걸 켜면 이 컴퓨터가 직접 답합니다. 대신 한 번 다시 훑어야 하고, 그동안 입금 확인이 멈춥니다.":
      "今はお客様のウォレットが残高を当方のサーバー1台に尋ねています。これをオンにすると、このコンピュータが直接答えます。代わりに一度読み直しが必要で、その間は入金確認が止まります。",
    "한가해지면 알아서 시작하기":
      "暇になったら自動で開始",
    "지금 시작":
      "今すぐ開始",
    "주소 색인":
      "アドレス索引",
    "다시 훑는 중입니다":
      "読み直し中",
    "진행":
      "進行",
    "끝날 때까지 입금 확인이 멈춥니다. 중간에 꺼져도 괜찮습니다 — 다시 켜면 이어서 합니다.":
      "終わるまで入金確認が止まります。途中で切れても大丈夫です — 再起動すれば続きから行います。",
    "이 노드가 손님 지갑의 잔액 질문에 직접 답합니다. 남의 서버에 안 묻습니다.":
      "このノードがウォレットの残高質問に直接答えます。他人のサーバーには尋ねません。",
    "뒤부터 한가합니다":
      "後から暇になります",
    "동안":
      "の間",
    "넉넉하지는 않습니다":
      "余裕はありません",
    "지금이 한가한 때입니다. 시작하면 좋습니다.":
      "今が暇な時間です。始めるのに良いです。",
    "가게 영업시간을 아직 안 받았습니다. 「내 가게」에서 문 여는 시간과 닫는 시간을 적어 주시면, 한가한 때를 골라 알아서 하겠습니다.":
      "まだ営業時間をいただいていません。「私のお店」で開店・閉店の時刻を入れていただければ、暇な時間をこちらで選びます。",
    "영업시간을 읽지 못했습니다. 「내 가게」에서 다시 봐 주세요. 아무 때나 시작하지 않겠습니다.":
      "営業時間を読めませんでした。「私のお店」で確認してください。勝手な時間には始めません。",
    "쉬는 시간이 없는 가게라 한가한 때가 없습니다. 정기 휴무일을 적어 주시거나, 장사에 지장이 없는 때를 골라 「지금 시작」을 눌러 주세요.":
      "休みのないお店なので暇な時間がありません。定休日を入れるか、商売に差し支えない時間を選んで「今すぐ開始」を押してください。",
    "(문자·영수증·카운터 화면)을 보시고, 그":
      "（メッセージ・レシート・カウンター画面）を見て、その",
    "). 이름·기간·정지는":
      "）。名前・期間・停止は",
    ", 받으신 금액에서 나뉩니다.":
      "、受け取った金額から分かれます。",
    ", 키 없음.":
      "、キー不要。",
    "1 (고유)":
      "1（ユニーク）",
    "1% · 만드는 곳으로":
      "1%・作るところへ",
    "1. 명단을 굳힐 때를 정합니다":
      "1. 名簿を確定する時点を決めます",
    "100% 사장님께":
      "100%が店主へ",
    "10분 뒤":
      "10分後",
    "127.0.0.1:8766 · 쿠키 인증":
      "127.0.0.1:8766・クッキー認証",
    "1개월":
      "1か月",
    "1년":
      "1年",
    "1세대":
      "第1世代",
    "1시간 뒤":
      "1時間後",
    "2. 예약해 둔 것":
      "2. 予約したもの",
    "20초 안에 열리지 않았습니다.":
      "20秒以内に開きませんでした。",
    "2세대":
      "第2世代",
    "3. 나눠 주기":
      "3. 配る",
    "30일":
      "30日",
    "3개월":
      "3か月",
    "5 RVN · 약 17원":
      "5 RVN・約17ウォン",
    "6개월":
      "6か月",
    "6시간 뒤":
      "6時間後",
    "7일":
      "7日",
    "9월 20일 하루 쉽니다":
      "9月20日は一日お休みします",
    "AI 도우미":
      "AIアシスタント",
    "AI 열쇠":
      "AIキー",
    "AI로 채우기":
      "AIで埋める",
    "GPU를 몇 %로 쓸까요":
      "GPUを何%使いますか",
    "IPFS 파일창고 게이트웨이":
      "IPFSゲートウェイ",
    "Ollama는":
      "Ollamaは",
    "RavenVault Desktop 백업":
      "RavenVault Desktop バックアップ",
    "PLAYX 수수료":
      "PLAYX手数料",
    "RVN 또는 자산 이름":
      "RVNまたはアセット名",
    "RVN 보내기":
      "RVNを送る",
    "라비에게 물어보기":
      "Raviに聞いてみる",
    "USB 는 잃어버리고, 빌려주고, 꽂아 둔 채로 자리를 비웁니다 — 주운 사람이 가게 돈을 가져갑니다.":
      "USBはなくし、貸し、挿したまま席を離れます — 拾った人がお店のお金を持って行きます。",
    "USB 백업도 잠그기":
      "USBバックアップもロックする",
    "playx-도매-2026":
      "playx-卸-2026",
    "— 돈이 들지 않습니다":
      "— お金はかかりません",
    "— 이 프로그램이 꺼져 있어도 그렇습니다.":
      "— このプログラムが終了していてもそうです。",
    "— 화면을 보고 적으시면 이 확인이 아무 소용이 없기 때문입니다.":
      "— 画面を見て書き写したのでは、この確認に意味がないからです。",
    "← 가게":
      "← お店",
    "「먼저 계산해 보기」로 몇 명에게 얼마가 가는지 확인한 뒤에만 보내기가 열립니다.":
      "「先に計算してみる」で何人にいくら行くか確認した後にだけ、送信が開きます。",
    "中文 (선택)":
      "中国語（任意）",
    "日本語 (선택)":
      "日本語（任意）",
    "가 생깁니다. 안 넣어도 가게는 보입니다.":
      "が表示されます。入れなくてもお店は表示されます。",
    "가 이 프로그램을 만드는 곳으로 갑니다. 나머지 99%는 사장님 지갑으로 바로 들어옵니다.":
      "がこのプログラムを作るところへ行きます。残り99%は店主のウォレットに直接入ります。",
    "가 캐고 수익만 이 지갑으로 옵니다.":
      "が掘り、収益だけがこのウォレットに入ります。",
    "가게":
      "お店",
    "가게 결제 · 벤딩머신 · 중고 물건 사기":
      "店舗決済・自動販売機・中古品の購入",
    "가게 등록":
      "お店を登録",
    "가게 만들기":
      "お店を作る",
    "가게 소개":
      "お店の紹介",
    "가게 이름 (손님이 읽는 이름)":
      "お店の名前（お客様が読む名前）",
    "가게 이름이 비어 있습니다":
      "お店の名前が空です",
    "가게 정보":
      "お店の情報",
    "가게 정보 · 처음 한 번":
      "お店の情報・最初の一度だけ",
    "가게·브랜드 (루트)":
      "お店・ブランド（ルート）",
    "가게가 받은 총액입니다. 부가세 구분과 과세 여부는 사업자 유형에 따라 달라서 여기서 계산하지 않습니다 — 세무 담당자에게 이 파일을 그대로 주시면 됩니다.":
      "お店が受け取った総額です。消費税の扱いは事業形態によって異なるためここでは計算しません — このファイルをそのまま税務担当者に渡してください。",
    "가게부터 만들까요?":
      "まずお店を作りましょうか？",
    "가게에만 씁니다":
      "お店専用です",
    "가격":
      "価格",
    "가격 단위":
      "通貨単位",
    "가끔 씁니다. 잘하는 곳이 위로 오는 게 유리합니다.":
      "たまに使います。優秀なところを上にするのが有利です。",
    "가는 자리":
      "送り先",
    "가볍게 시작합니다":
      "軽く始めます",
    "가짜 공개 장부":
      "練習用公開台帳",
    "간판 사진":
      "看板の写真",
    "강남 로스터리":
      "江南ロースタリー",
    "강남지점 · 2층 계산대":
      "江南支店・2階レジ",
    "같은 와이파이 주문은 됩니다. 다만 가게 목록에는 안 뜹니다.":
      "同じwifiでの注文はできます。ただしお店の一覧には出ません。",
    "같이 보내는 것":
      "一緒に送るもの",
    "개를 지키는 중":
      "件を保管中",
    "개발비 1%":
      "開発費1%",
    "개발비 내기":
      "開発費を払う",
    "거리와 길찾기":
      "距離と経路案内",
    "거절된 것":
      "断られたもの",
    "건의 오류":
      "件のエラー",
    "검토":
      "確認",
    "검표 태블릿":
      "検札タブレット",
    "결제가 아닙니다.":
      "支払いではありません。",
    "계산대 컴퓨터로는":
      "レジのパソコンでは",
    "계산대·주문만 돌리는 컴퓨터입니다. 장부를 전부 갖고 있어 가장 빠릅니다.":
      "レジと注文だけを動かすパソコンです。台帳をすべて持つので最も速いです。",
    "계산대에 남길 돈(RVN)":
      "レジに残すお金（RVN）",
    "계산대에 하루치가 쌓입니다. 정해 둔 금액을 넘으면 남는 돈이 자동으로":
      "レジには一日分がたまります。決めた金額を超えると余りが自動的に",
    "고급 — 채굴 · AI 키 · 세부 설정":
      "詳細 — マイニング・AIキー・細かい設定",
    "고유 여러 개":
      "ユニーク複数",
    "고유 자산":
      "ユニークアセット",
    "고유 자산은 하나뿐입니다. 수량은":
      "ユニークアセットは1つだけです。数量は",
    "고치기":
      "修正する",
    "고치러 가기":
      "直しに行く",
    "공지":
      "お知らせ",
    "공지 보내기":
      "お知らせを送る",
    "구글·애플 지도에서 가게를 길게 눌러 좌표를 복사한 뒤 여기 붙이세요. 넣으면 손님 화면에":
      "GoogleマップやAppleマップでお店を長押しして座標をコピーし、ここに貼り付けてください。入れるとお客様の画面に",
    "굳은 명단":
      "確定した名簿",
    "그건 종이(복구 카드)나 비밀번호 금고에 두세요.":
      "それは紙（復元カード）かパスワード金庫に置いてください。",
    "그냥 묻기":
      "ただ聞く",
    "그동안 이 컴퓨터의 다른 프로그램도 지갑을 쓸 수 있습니다. 가게용 지갑은":
      "その間、このパソコンの他のプログラムもウォレットを使えます。お店用のウォレットには",
    "그래도 소량이나마 레이븐에 기여하고 싶을 때 켜세요. 채굴기는 우리가 넣어 두지 않았습니다 — 백신이 채굴기를 악성코드로 잡는 일이 흔해서, 넣으면 앱 전체가 격리됩니다. 아래에서 받아":
      "それでも少しでもRavencoinに貢献したいときにオンにしてください。マイナーは同梱していません — ウイルス対策ソフトがマイナーをマルウェアと判定することが多く、同梱するとアプリ全体が隔離されます。下から入手して",
    "그래도 전부 보관하기":
      "それでも全部保管する",
    "그만두기":
      "やめる",
    "금고 주소 (이 컴퓨터가 아닌 지갑)":
      "金庫アドレス（このパソコン以外のウォレット）",
    "금고 주소는 켤 때 고정됩니다.":
      "金庫アドレスはオンにした時点で固定されます。",
    "금액":
      "金額",
    "기간":
      "期間",
    "기간권 (한달·정기)":
      "期間券（1か月・定期）",
    "기본값으로":
      "初期値に戻す",
    "기본값으로 되돌렸습니다.":
      "初期値に戻しました。",
    "기본으로":
      "初期値に",
    "꺼 둡니다":
      "オフにしておきます",
    "꺼두면 수량과 설정을":
      "オフのままだと数量と設定を",
    "꺼짐":
      "オフ",
    "끄기":
      "オフにする",
    "끄려면 공개 장부를 처음부터 다시 받아야 합니다(몇 시간).":
      "元に戻すには公開台帳を最初から取り直す必要があります（数時間）。",
    "끄면 바깥 주소로는 손님 화면만 열립니다. 켜면 사장·직원 화면도 열립니다.":
      "オフだと外部アドレスではお客様画面だけが開きます。オンにすると店主・スタッフ画面も開きます。",
    "끄시면 열쇠 없이 바로 쓸 수 있지만, 그 USB 하나가 곧 지갑입니다.":
      "オフにすれば鍵なしですぐ使えますが、そのUSB1本がそのままウォレットです。",
    "끊습니다":
      "切断します",
    "끝 네 글자":
      "末尾4文字",
    "끝 네 글자를 일부러 가려 두었습니다":
      "末尾4文字をわざと隠しています",
    "끝나는 날":
      "終了日",
    "나머지는 전부 127.0.0.1 안에서 돕니다. 입력한 문장만 가고, 지갑·개인키·자산 목록은 보내지 않습니다.":
      "ほかはすべて127.0.0.1の中で動きます。入力した文だけが送られ、ウォレット・秘密鍵・アセット一覧は送りません。",
    "나에게는 안 보내기":
      "自分には送らない",
    "나중에 더 발행할 수 있게 (재발행 가능)":
      "あとで追加発行できるようにする（再発行可能）",
    "남은 블록":
      "残りブロック",
    "남이 이 컴퓨터를 만져도 목적지를 바꿀 수 없고, 사장님 지갑으로 보내는 것만 할 수 있습니다. 주소를 바꾸려면 지갑 암호가 필요합니다.":
      "他人がこのパソコンを触っても送り先は変えられず、店主のウォレットに送ることしかできません。アドレスを変えるにはウォレットのパスフレーズが必要です。",
    "내 가게":
      "マイショップ",
    "오늘 가게":
      "今日のお店",
    "오늘 받은 금액":
      "今日の入金",
    "판매 {0}건":
      "販売 {0}件",
    "안 본 새 주문 {0}건":
      "未確認の新しい注文 {0}件",
    "입금 대기 {0}건":
      "入金待ち {0}件",
    "내 가게 열기":
      "マイショップを開く",
    "AI 켜짐":
      "AI オン",
    "AI 꺼짐":
      "AI オフ",
    "라비 열기":
      "ラビを開く",
    "공동구매 현황을 읽지 못했어요. 앱을 다시 켜 보세요.":
      "共同購入の状況を読み込めませんでした。アプリを再起動してください。",
    "공동구매":
      "共同購入",
    "받는 날":
      "受け取り日",
    "마감일":
      "締切日",
    "최소":
      "最小",
    "최대":
      "最大",
    "메뉴판에 품목을 먼저 올려 주세요.":
      "先にメニューに品目を追加してください。",
    "{0}: 받는 날과 마감일을 골라 주세요.":
      "{0}: 受け取り日と締切日を選んでください。",
    "{0}: 마감일이 받는 날보다 늦어요.":
      "{0}: 締切日が受け取り日より後です。",
    "{0}: 최대 수량을 적어 주세요.":
      "{0}: 最大数量を入力してください。",
    "저장하는 중…":
      "保存中…",
    "저장했어요.":
      "保存しました。",
    "모집 중":
      "募集中",
    "다 찼어요 · 대기 신청만 받아요":
      "満員 · 順番待ちのみ受付",
    "마감 · 성사":
      "締切 · 成立",
    "마감 · 최소 수량 미달":
      "締切 · 最小数量に未達",
    "결제 차례":
      "支払いの番",
    "까지":
      " まで",
    "연락해 주세요":
      "連絡してください",
    "기다림":
      "待機中",
    "환불 미리보기":
      "返金プレビュー",
    "송장번호":
      "送り状番号",
    "송장 넣기":
      "送り状を入力",
    "확정 {0} / 최대 {1} · 최소 {2}":
      "確定 {0} / 最大 {1} · 最小 {2}",
    "환불 대기 (가게 사정)":
      "返金待ち(店舗都合)",
    "대기 신청":
      "順番待ち",
    "결제한 주문 · 송장":
      "支払済み注文 · 送り状",
    "아직 공동구매 품목이 없어요. 아래에서 정해 주세요.":
      "まだ共同購入の品目がありません。下で設定してください。",
    "이 대기 신청을 취소할까요?":
      "この順番待ちを取り消しますか?",
    "공동구매 최소 수량 미달 환불":
      "共同購入の最小数量未達による返金",
    "보내기 확인 화면을 열었습니다 — {0} {1}, 누르는 것은 사장님입니다":
      "送金の確認画面を開きました — {0} {1}。押すのはオーナーです。",
    "보내기 준비를 못 했습니다 — 주소나 금액을 다시 확인해 주세요":
      "送金を準備できませんでした — アドレスと金額をご確認ください。",
    "환불 창을 열었습니다 — {0} RVN, 돌려주기는 사장님이 누릅니다":
      "返金画面を開きました — {0} RVN。返金ボタンを押すのはオーナーです。",
    "환불 준비를 못 했습니다 — 환불 대기 목록에 없는 주문입니다":
      "返金を準備できませんでした — 返金待ちの注文ではありません。",
    "환불 대기(가게 사정) {0}건":
      "返金待ち(店舗都合) {0}件",
    "결제 차례를 알릴 분 {0}명":
      "支払いの番を知らせる方 {0}名",
    "송장 넣을 주문 {0}건":
      "送り状を入れる注文 {0}件",
    "수령일을 2026-11-05 모양으로 적어 주세요.":
      "受け取り日を 2026-11-05 の形で入力してください。",
    "마감일을 2026-10-25 모양으로 적어 주세요.":
      "締切日を 2026-10-25 の形で入力してください。",
    "마감일이 수령일보다 늦어요.":
      "締切日が受け取り日より後です。",
    "공동구매는 최대 수량(남은 수량)을 적어야 해요.":
      "共同購入には最大数量(残数)が必要です。",
    "메뉴판 품목에 받는 날·마감일·최소 수량을 붙이면 공동구매가 돼요. 최대 수량은 「남은 수량」이에요. 결제한 분부터 확정되고, 다 차면 손님은 대기 신청만 할 수 있어요. 결제한 예약은 손님이 취소할 수 없어요. 마감까지 최소 수량이 안 모이면 「환불 대기」에 떠요.":
      "メニューの品目に受け取り日・締切日・最小数量を付けると共同購入になります。最大数量は「残数」です。支払った方から確定し、満員になるとお客様は順番待ちのみできます。支払済みの予約はお客様が取り消せません。締切までに最小数量に届かなければ「返金待ち」に表示されます。",
    "공동구매로 팔 품목 정하기":
      "共同購入で売る品目を決める",
    "결제 차례를 기다려 주는 시간":
      "支払いの番を待つ時間",
    "시간":
      "時間",
    "저장하고 올리기":
      "保存して公開",
    "가게 결제·물건 결제 QR·중고 물건은 1%가 개발비입니다. 자산 거래(판매·맞교환·경매)는 고유 한 점(#)만 1%이고 수량형 자산은 0%입니다. 사람 사이 송금에는 개발비가 없습니다.":
      "店舗決済・商品やサービスの支払いQR・中古品には1%の開発費がかかります。資産取引（販売・交換・オークション）は固有の一点物（#）だけ1%で、数量型の資産は0%です。人への送金に開発費はかかりません。",
    "라비에게 시키세요":
      "ラビに任せる",
    "예: 수료증 120장 만들어 줘":
      "例: 修了証を120枚作って",
    "AI 꺼짐 · 정해진 안내만":
      "AIオフ · 定型の案内のみ",
    "AI 키를 넣으면 라비가 자유롭게 답해요. 지금은 정해진 안내만 보여줘요.":
      "AIキーを入れるとラビが自由に答えます。今は決まった案内だけを表示します。",
    "AI가 켜져 있어요. 궁금한 것을 물어보세요.":
      "AIがオンです。気になることを聞いてください。",
    "매출 화면에서 확인":
      "売上画面で確認",
    "어두운 화면으로":
      "ダーク表示にする",
    "밝은 화면으로":
      "ライト表示にする",
    "더 보기, 안 본 소식 있음":
      "もっと見る、未確認の更新あり",
    "더 보기":
      "もっと見る",
    "내 소개":
      "紹介ページ",
    "손님이 보는 얼굴입니다. 「이야기」의 내 이름과 다른 자리입니다 — 개인 대화와 섞이지 않습니다.":
      "お客さまに見える顔です。「トーク」の名前とは別の場所です。個人の会話とアーティストが混ざらないようにしています。",
    "PLAYX 주인이 올린 소개입니다":
      "PLAYX の主人が載せた紹介です",
    "이 소개 올리기":
      "この紹介を載せる",
    "사진 고르기":
      "写真を選ぶ",
    "링크 (없어도 됩니다)":
      "リンク（なくてもよい）",
    "손님에게 보내기":
      "お客さまに送る",
    "팔로우 토큰":
      "フォロートークン",
    "확인하는 중…":
      "確認しています…",
    "올리는 중…":
      "載せています…",
    "손님에게 보일 얼굴을 아직 안 올렸습니다":
      "お客さまに見せる顔をまだ載せていません",
    "사진을 올렸습니다. 아래 단추를 눌러야 소개가 바뀝니다.":
      "写真を載せました。下のボタンを押さないと紹介は変わりません。",
    "올렸습니다. 손님이 이 얼굴·이름으로 봅니다.":
      "載せました。お客さまにはこの顔と名前で見えます。",
    "이름을 비웠습니다. 손님은 자산 이름으로 봅니다.":
      "名前を空にしました。お客さまにはアセット名で見えます。",
    "사진이 너무 큽니다. 8MB 아래로 골라 주세요.":
      "写真が大きすぎます。8MB以下を選んでください。",
    "손님 주소를 받아 붙여넣고 보냅니다. 가게에서 계산할 때 저절로 따라가지 않습니다 — 모르게 받으면 그게 뭔지 모릅니다.":
      "お客さまのアドレスを貼って送ります。店の会計に自動では付きません。知らないうちに受け取ると何か分かりません。",
    "내 주소 채우기":
      "自分のアドレスを入れる",
    "내가 만든 것":
      "自分が作ったもの",
    "내가 만든 자산의 파일입니다":
      "自分が作ったアセットのファイルです",
    "내놓은 자산":
      "出品したアセット",
    "내용":
      "本文",
    "내일 이맘때":
      "明日の今頃",
    "넘어가는 순서 바꾸기":
      "切り替え順を変える",
    "노드":
      "ノード",
    "노드 RPC":
      "ノードRPC",
    "노드 꺼짐":
      "ノードは停止中",
    "노드 따라잡는 중":
      "ノードが追いついています",
    "노드 켜짐":
      "ノードは稼働中",
    "노드·IPFS 파일창고·지갑·계산대를 한 프로그램에서 씁니다.":
      "ノード・IPFS・ウォレット・レジを一つのプログラムで。",
    "노드가 꺼져 있어요":
      "ノードが停止しています",
    "노드가 꺼져 있어요.":
      "ノードが停止しています。",
    "노드가 바로 꺼집니다.":
      "ノードはすぐに停止します。",
    "노드가 켜져 있는지 보시고, 잠시 뒤에 다시 눌러 주세요.":
      "ノードが起動しているか確認して、少し後にもう一度押してください。",
    "서버끼리 대화":
      "サーバー同士の会話",
    "노드만 켭니다. 앱까지 저절로 켜지면 아무도 없는 방에서 지갑이 열립니다.":
      "ノードだけを起動します。アプリまで自動起動すると、誰もいない部屋でウォレットが開いてしまいます。",
    "누구에게":
      "誰に",
    "눌러서 보기":
      "押して見る",
    "다 됐습니다":
      "完了しました",
    "다른 일도 합니다":
      "ほかの作業にも使います",
    "다른 주소로 보내기 (비우면 기본 주소)":
      "別のアドレスへ送る（空欄なら既定）",
    "다른 지갑":
      "別のウォレット",
    "다른 폴더 고르기…":
      "別のフォルダを選ぶ…",
    "다른 회사 · 내 컴퓨터의 AI":
      "他社・自分のパソコンのAI",
    "다시 감추기":
      "もう一度隠す",
    "다시 열기":
      "もう一度開ける",
    "다시 열었습니다.":
      "もう一度開けました。",
    "다시 엽니다":
      "もう一度開けます",
    "다시 읽어오기":
      "読み直す",
    "다시 켤 때까지 가게가 멈춥니다. 영업 중에는 누르지 마세요.":
      "再起動するまでお店は止まります。営業中には押さないでください。",
    "다시 확인":
      "もう一度確認",
    "다운로드 폴더":
      "ダウンロードフォルダ",
    "다음":
      "次へ",
    "단말기 임대료도 정산 대기도 없습니다.":
      "端末のレンタル料も精算待ちもありません。",
    "단어를 꺼내는 동안 이 컴퓨터에 임시 파일이 잠깐 생겼다가 지워집니다. SSD에서는 지운 흔적이 완전히 사라지지 않을 수 있습니다.":
      "単語を取り出す間、このパソコンに一時ファイルが少しの間できて削除されます。SSDでは削除の痕跡が完全には消えないことがあります。",
    "단위":
      "単位",
    "단추가 여덟 개까지입니다. 하나 지우고 다시 말씀해 주세요.":
      "ボタンは8個までです。1つ消してもう一度言ってください。",
    "닫기":
      "閉じる",
    "닫기 (Esc)":
      "閉じる（Esc）",
    "달러 ($)":
      "ドル（$）",
    "담아 따로 두십시오.":
      "入れて別に置いてください。",
    "답에 따라 이 프로그램이 컴퓨터를 얼마나 쓸지 정해집니다. 나머지는 알아서 맞춥니다.":
      "お答えによって、このプログラムがパソコンをどれだけ使うかが決まります。残りはこちらで調整します。",
    "대신":
      "その代わり",
    "대화방 이름 (상대와 미리 정한 것)":
      "ルーム名（相手と事前に決めたもの）",
    "더 찍기":
      "もっと発行",
    "덮어씁니다":
      "上書きします",
    "돈 받을 주소":
      "お金を受け取るアドレス",
    "돈·발행·설정 전부":
      "お金・発行・設定すべて",
    "돕니다.":
      "動きます。",
    "되돌리는 중…":
      "戻しています…",
    "되돌릴 백업을 고르세요":
      "戻すバックアップを選んでください",
    "되돌릴까요?":
      "戻しますか？",
    "되돌립니다":
      "戻します",
    "되읽기":
      "読み直す",
    "두 곳에 묻기":
      "2か所に聞く",
    "두 노드가 같은 지갑을 쓰면 같은 주소를 두 번 나눠 주고 돈을 잃습니다. 원래 컴퓨터가":
      "2つのノードが同じウォレットを使うと同じアドレスを二度配ってしまい、お金を失います。元のパソコンが",
    "뒤로":
      "戻る",
    "드나든 기록":
      "入退室の記録",
    "들어감":
      "含む",
    "들어오고 나간 것":
      "入ったもの・出たもの",
    "들어온 수익":
      "入ってきた収益",
    "들어온 주문":
      "届いた注文",
    "등록하면":
      "登録すると",
    "디스크 45 GB → 5 GB, 메모리와 연결도 줄입니다.":
      "ディスク45 GB → 5 GB、メモリと接続も減らします。",
    "따라잡음":
      "追いつき",
    "따로 있는 GPU 기계":
      "別にあるGPUマシン",
    "라비":
      "Ravi",
    "라비가 틀리게 답해요":
      "Raviの答えが間違っています",
    "라비를 깨웁니다":
      "Raviを起こします",
    "라비에게 묻기":
      "Raviに聞く",
    "레이븐 코어와 같은 주소록":
      "Ravencoin Coreと同じアドレス帳",
    "레이븐코인으로 받으면 뭐가 좋아?":
      "Ravencoinで受け取ると何が良い？",
    "로 고정됩니다.":
      "に固定されます。",
    "루트 자산":
      "ルートアセット",
    "를 적어 주세요. 앞부분이 화면과 같은지도 눈으로 맞춰 보세요.":
      "を入力してください。先頭部分が画面と同じかも目で確かめてください。",
    "를 한 번만 넣어 주세요.":
      "を一度だけ入力してください。",
    "만드는 것":
      "作るもの",
    "만드는 중…":
      "作成中…",
    "만들고 · 되돌리기":
      "作成・復元",
    "말로 불러 주세요":
      "口で読み上げてください",
    "말로 알려주면 화면을 채웁니다":
      "話していただければ画面を埋めます",
    "맞추는 중…":
      "照合中…",
    "매장 밖에서도 주문·판매 링크가 열립니다. Cloudflare를 지나갑니다.":
      "店舗の外からも注文・販売リンクが開きます。Cloudflareを経由します。",
    "매장·포장":
      "店内・持ち帰り",
    "매출 · 장부":
      "売上・台帳",
    "먼저 계산해 보기":
      "先に計算してみる",
    "먼저 연습해 보기":
      "先に練習してみる",
    "먼저 예약합니다":
      "先に予約します",
    "먼저 이름을 정해 주세요.":
      "先に名前を決めてください。",
    "메뉴 넣기":
      "メニューに入れる",
    "메뉴 넣을게요. 제가 부르는 대로 메뉴판에 넣어 주세요:":
      "メニューを入れます。私が読み上げるとおりにメニューへ入れてください：",
    "메뉴 지우기를 그만두었습니다":
      "メニューの削除をやめました",
    "메뉴가 하나도 없습니다":
      "メニューが一つもありません",
    "메뉴판":
      "メニュー",
    "메뉴판 올리기":
      "メニューを公開",
    "메모":
      "メモ",
    "모델":
      "モデル",
    "모든 폰을 끊을까요?":
      "すべての端末を切断しますか？",
    "무엇에 쓰실 것인지 한 줄만 더 적어 주세요.":
      "何に使うのか、もう一行だけ書いてください。",
    "무엇으로 줄까요":
      "何で配りますか",
    "무엇을":
      "何を",
    "무엇을 만들고 싶으신지 말로 적어 보세요":
      "何を作りたいか言葉で書いてみてください",
    "무엇을 만들고 싶으신지 한 줄만 적어 주세요.":
      "何を作りたいか、一行だけ書いてください。",
    "무엇을 만들까요":
      "何を作りましょうか",
    "무엇을 할까요? 아래를 누르거나, 그냥 말씀하세요.":
      "何をしましょうか？下を押すか、そのまま話しかけてください。",
    "무엇이 달라지나요":
      "何が変わりますか",
    "무엇이 잘못됐나요?":
      "何がうまくいきませんでしたか？",
    "무엇이든 물어봅니다. 화면은 안 건드립니다":
      "何でも聞けます。画面には触れません",
    "문":
      "ドア",
    "문 설정":
      "ドアの設定",
    "문 앞에 두는 화면":
      "ドアの前に置く画面",
    "문 저장":
      "ドアを保存",
    "문제 알리기":
      "問題を知らせる",
    "문제 알리기 창을 열었습니다":
      "問題を知らせる画面を開きました",
    "물어보기":
      "聞いてみる",
    "뭐든 물어보세요":
      "何でも聞いてください",
    "바깥에서 계산대까지 열기":
      "外からレジまで開く",
    "바깥에서도 열리게":
      "外からも開けるように",
    "바꾸기는 실패해도 지금 암호가 그대로 남고, 노드도 꺼지지 않습니다.":
      "変更に失敗しても現在のパスフレーズはそのまま残り、ノードも停止しません。",
    "바꿀 수 없습니다.":
      "変えられません。",
    "밖에서 주문하러 올 주소":
      "外から注文しに来るアドレス",
    "받기":
      "受け取る",
    "받는 분이 알려 준 원본":
      "受取人が知らせてくれた原本",
    "받는 주소":
      "受取アドレス",
    "받는 중…":
      "受信中…",
    "받은 것":
      "受け取ったもの",
    "받은 공지":
      "受け取ったお知らせ",
    "받은 금액":
      "受け取った金額",
    "받을 주소 만들기":
      "受取アドレスを作る",
    "받을 주소록":
      "受取アドレス帳",
    "발행 중…":
      "発行中…",
    "배달":
      "配達",
    "배당":
      "配当",
    "백업 둘 곳":
      "バックアップの保管先",
    "백업 만들기":
      "バックアップを作る",
    "백업본을 다른 컴퓨터에서 동시에 켜지 마세요.":
      "バックアップの控えを別のパソコンで同時に起動しないでください。",
    "백업에서 되돌리기":
      "バックアップから戻す",
    "번 돈 금고로 옮기기":
      "売上を金庫へ移す",
    "번호 · 시각":
      "番号・時刻",
    "보내기":
      "送る",
    "보내기 전 확인":
      "送る前の確認",
    "보내기가 안 돼요":
      "送金できません",
    "보내는 중…":
      "送信中…",
    "보내려면 그때 암호를 묻습니다":
      "送るときにパスフレーズを尋ねます",
    "보낸 것은 되돌릴 수 없습니다.":
      "送ったものは取り戻せません。",
    "보낸 공지는":
      "送ったお知らせは",
    "보낸 사람이 같은 돈을 다시 쓸 수 있습니다. 커피 한 잔은 1확인, 값비싼 물건은 더 기다리십시오.":
      "送った人が同じお金をもう一度使えます。コーヒー1杯なら1確認、高価な品物はもっと待ってください。",
    "보낸 주소":
      "送信元アドレス",
    "보낼 때마다 네트워크 수수료가 듭니다. 답장은 오지 않습니다 — 이건 방송입니다.":
      "送るたびにネットワーク手数料がかかります。返信は来ません — これは放送です。",
    "보낼 자산":
      "送るアセット",
    "보냈습니다. 고맙습니다.":
      "送りました。ありがとうございます。",
    "보유자 전원에게":
      "保有者全員へ",
    "보존 중…":
      "保管中…",
    "보존을 해제할까요?":
      "保管を解除しますか？",
    "보존하지 못했습니다":
      "保管できませんでした",
    "보존할 항목 없음":
      "保管する項目はありません",
    "보통 내가 가진 몫은 빼고 나눕니다.":
      "通常は自分の持ち分を除いて配ります。",
    "복구 단어":
      "復元用の単語",
    "복구 단어 12개는 어느 경우에도 클라우드에 올라가지 않습니다.":
      "復元用の12単語は、いかなる場合もクラウドには上がりません。",
    "복구 단어 보기":
      "復元用の単語を見る",
    "복구 카드 인쇄":
      "復元カードを印刷",
    "복사":
      "コピー",
    "복사가 안 됩니다":
      "コピーできません",
    "복사해서 위 칸에 붙여넣으세요.":
      "コピーして上の欄に貼り付けてください。",
    "복사했습니다":
      "コピーしました",
    "불러오기":
      "読み込む",
    "불러오는 중…":
      "読み込み中…",
    "붙는 곳":
      "かかるところ",
    "붙어 있는 클라우드나 외장 디스크가 없습니다.":
      "接続されたクラウドや外付けディスクがありません。",
    "브라우저를 열지 못했습니다":
      "ブラウザを開けませんでした",
    "브랜드 아래 상품 (하위)":
      "ブランド配下の商品（サブ）",
    "블록":
      "ブロック",
    "공개 장부":
      "公開台帳",
    "비우면 수량 × 10":
      "空欄にすると数量×10",
    "비워 두면 가게 목록에 이름만 보이고":
      "空欄にするとお店の一覧に名前だけが表示され、",
    "비워 두면 그 요일은 쉬는 날입니다. 닫는 시각이 여는 시각보다 이르면":
      "空欄にするとその曜日は定休日です。閉店時刻が開店時刻より早い場合は",
    "비워 두면 나에게도 보냅니다":
      "空欄にすると自分にも送ります",
    "사용 가능":
      "利用可能",
    "사장님만":
      "店主のみ",
    "사장님을 도울 때":
      "店主を手伝うとき",
    "사진 올리기":
      "写真をアップロード",
    "사진 저장":
      "写真の保存",
    "사진 찍지 마세요. 메모 앱에 적지 마세요. 남에게 보여주지 마세요.":
      "写真に撮らないでください。メモアプリに書かないでください。他人に見せないでください。",
    "상담 내용, 주의사항":
      "相談内容、注意事項",
    "상대가 켜져 있어야":
      "相手が起動している必要があり",
    "상태":
      "状態",
    "새 버전 확인":
      "新しいバージョンを確認",
    "새 암호 (10자 이상)":
      "新しいパスフレーズ（10文字以上）",
    "새 암호를 잊으면 돈과 자산은 영원히 사라집니다.":
      "新しいパスフレーズを忘れると、お金とアセットは永久に失われます。",
    "새 이름을 공개 장부에 새깁니다. RVN이 소각됩니다.":
      "新しい名前を公開台帳に刻みます。RVNが焼却されます。",
    "새 자산 만들기":
      "新しいアセットを作る",
    "새 주소에 붙일 이름":
      "新しいアドレスに付ける名前",
    "새로고침":
      "再読み込み",
    "샘플 넣기":
      "サンプルを入れる",
    "샘플 사진 (IPFS 파일창고에 올라가 있습니다)":
      "サンプル写真（IPFSに上がっています）",
    "생각하는 중…":
      "考えています…",
    "서로 다른 AI 두 곳에 같은 것을 묻습니다":
      "異なる2つのAIに同じことを聞きます",
    "서버 없이 두 컴퓨터가 직접 주고받습니다. 수수료도 없습니다.":
      "サーバーなしで2台のパソコンが直接やり取りします。手数料もかかりません。",
    "서울 강남구":
      "ソウル・江南区",
    "석 달":
      "3か月",
    "설정에서":
      "設定で",
    "설정에서 AI 열쇠를 넣으시면 라비가 골라 드립니다.":
      "設定でAIキーを入れるとRaviが選んでくれます。",
    "설정에서 API 키를 넣으면 켜집니다":
      "設定でAPIキーを入れるとオンになります",
    "설치 중…":
      "インストール中…",
    "세대":
      "世代",
    "세부 설정":
      "細かい設定",
    "셸리 스위치를 같은 공유기에 붙이고 셸리 앱에서 IP를 확인해 여기 적으세요. 열림 시간이 지나면":
      "Shellyスイッチを同じルーターに接続し、ShellyアプリでIPを確認してここに入力してください。開放時間が過ぎると",
    "셸리 아이디 · 비밀번호":
      "ShellyのID・パスワード",
    "셸리 주소":
      "ShellyのIPアドレス",
    "셸리에 걸어 둔 비밀번호":
      "Shellyに設定したパスワード",
    "소개":
      "紹介",
    "소비전력 (W)":
      "消費電力（W）",
    "소수점 자리":
      "小数点の桁",
    "손님":
      "お客様",
    "손님 QR":
      "お客様用QR",
    "손님 질문에 답할 때":
      "お客様の質問に答えるとき",
    "손님 폰 서버를 켜지 못했습니다.":
      "お客様の端末サーバーを起動できませんでした。",
    "손님 폰으로 받기":
      "お客様の端末で受ける",
    "손님 화면 맨 위가 빈 채로 뜹니다.":
      "お客様の画面の一番上が空のまま表示されます。",
    "손님 화면 보기":
      "お客様の画面を見る",
    "손님 화면에 보일 가게 소개를 써 주세요. 제 가게는":
      "お客様の画面に出るお店の紹介を書いてください。私のお店は",
    "손님에게 보일 글":
      "お客様に見せる文",
    "손님에게 보일 한마디 — 예: 재료가 떨어졌습니다":
      "お客様に見せる一言 — 例：材料が切れました",
    "손님에게 안 보입니다":
      "お客様には表示されません",
    "손님이 QR 을 찍어도 시킬 것이 없습니다.":
      "お客様がQRを読み取っても頼むものがありません。",
    "손님이 QR을 찍어 주문합니다. 같은 wifi 안에서 됩니다.":
      "お客様がQRを読み取って注文します。同じwifi内で動きます。",
    "손님이 걸 수 있는 번호":
      "お客様がかけられる番号",
    "손님이 낸 돈의":
      "お客様が払ったお金の",
    "손님이 더 내는 것이 아니라":
      "お客様が余分に払うのではなく",
    "손님이 시킨 것":
      "お客様が注文したもの",
    "손님이 주문할 수 있어요":
      "お客様が注文できます",
    "손님이 찾아올 수 있게 쓰세요":
      "お客様が来られるように書いてください",
    "수량":
      "数量",
    "수익 계산 · 켜고 끄기":
      "採算計算・起動と停止",
    "쉬는 날":
      "定休日",
    "쉬운 설정":
      "かんたん設定",
    "스위치가 스스로 닫습니다":
      "スイッチが自動で閉じます",
    "스위치가 이 값들을 대신 정합니다. 직접 만지실 때만 여세요.":
      "上のスイッチがこれらの値を代わりに決めます。ご自分で触るときだけ開いてください。",
    "시세를 못 가져왔습니다":
      "レートを取得できませんでした",
    "시작일":
      "開始日",
    "시험용 가게 만들기":
      "テスト用のお店を作る",
    "시험용 지우기":
      "テスト用を削除",
    "쓰세요.":
      "使ってください。",
    "쓰시는 대로 저장합니다. 나라마다 주소 모양이 달라서 쪼개지 않습니다.":
      "書かれたとおりに保存します。国によって住所の形が違うので分割しません。",
    "아래 문장을 그대로 입력하세요.":
      "下の文をそのまま入力してください。",
    "아래 버튼으로 만듭니다":
      "下のボタンで作ります",
    "아래 셋에는 열쇠가 들어 있습니다. 붙이지 말고, 찍을 때만 보여 주세요.":
      "下の3つには鍵が入っています。貼らずに、読み取るときだけ見せてください。",
    "아래 아이콘은 지금 바로 됩니다. 말로 시키시려면":
      "下のアイコンは今すぐ使えます。言葉で指示するには",
    "아무것도 안 고르면 바탕화면에 만듭니다.":
      "何も選ばなければデスクトップに作ります。",
    "아이스 아메리카노":
      "アイスアメリカーノ",
    "내 잔액 얼마야? · 노래 팔고 싶어 · 게임 찾아줘":
      "残高は？ · 曲を売りたい · ゲームを探して",
    "아직 안 된 것":
      "まだできていないこと",
    "아직 안 된 것이 있습니다":
      "まだできていないことがあります",
    "아직 없습니다":
      "まだありません",
    "아직 정해지지 않았습니다":
      "まだ決まっていません",
    "안 건드리면 지금 그대로":
      "触らなければ今のまま",
    "안 걷습니다":
      "徴収しません",
    "안 내기":
      "払わない",
    "안 붙는 곳":
      "かからないところ",
    "안 함":
      "含まない",
    "안녕하세요, 라비입니다.":
      "こんにちは、Raviです。",
    "알겠습니다":
      "わかりました",
    "암호 걸기":
      "パスフレーズを設定",
    "암호 바꾸기":
      "パスフレーズを変える",
    "암호 없음":
      "パスフレーズなし",
    "암호는":
      "パスフレーズは",
    "암호를 걸면":
      "パスフレーズを設定すると",
    "암호를 잊으면 되돌릴 수 없다":
      "パスフレーズを忘れたら元に戻せない",
    "약 47 GB":
      "約47 GB",
    "약 6 GB":
      "約6 GB",
    "어느 자산 보유자에게":
      "どのアセットの保有者に",
    "어느 화면인지·무슨 오류가 났는지는 제가 알아서 같이 보냅니다. 겪으신 것만 적어 주세요.":
      "どの画面か・どんなエラーかは私が一緒に送ります。起きたことだけ書いてください。",
    "어디":
      "場所",
    "어떤 자산의 보유자":
      "どのアセットの保有者",
    "언제 명단을 굳힐까요":
      "いつ名簿を確定しますか",
    "얼마":
      "いくら",
    "없어도 등록됩니다":
      "なくても登録できます",
    "에 두시면 찾아서 씁니다.":
      "に置けば、探して使います。",
    "에 있습니다. 아무도 갖고 있지 않으면 찾을 수 없게 됩니다 — 이 컴퓨터가 켜져 있으면 이 컴퓨터가 갖고 있습니다.":
      "にあります。誰も持っていないと見つけられなくなります — このパソコンが起動している間は、このパソコンが持っています。",
    "엑셀 파일로 내보내기":
      "表計算ファイルで書き出す",
    "여기서 시작합니다":
      "ここから始めます",
    "여는 시각과 닫는 시각을 둘 다 넣으셔야 나머지 요일에 옮길 수 있습니다.":
      "開店時刻と閉店時刻の両方を入れないと、ほかの曜日に移せません。",
    "여는 중…":
      "開いています…",
    "연결과 뒷일을 줄입니다":
      "接続と裏の処理を減らします",
    "연결만 확인":
      "接続だけ確認",
    "연습 시작":
      "練習を始める",
    "연습용 돈을 만드는 중…":
      "練習用のお金を作成中…",
    "연습용 공개 장부를 켜는 중…":
      "練習用公開台帳を起動中…",
    "열려 있음":
      "開いています",
    "열린 것과":
      "開いたものと",
    "열림 시간(초)":
      "開放時間（秒）",
    "열쇠 보기":
      "鍵を見る",
    "영업 중":
      "営業中",
    "영업시간":
      "営業時間",
    "영업하는 것으로 봅니다 — 밤 6시 열고 새벽 2시 닫기.":
      "営業していると見なします — 夜6時開店、深夜2時閉店。",
    "영원히":
      "永久に",
    "예: 강남에서 원두 직접 볶는 작은 카페, 포장만":
      "例：江南で豆を自家焙煎する小さなカフェ、持ち帰りのみ",
    "예: 보내기를 눌렀는데 아무 일도 없어요":
      "例：送るを押しても何も起きません",
    "예: 아메리카노 4500, 카페라떼 5000, 치즈케이크 6500":
      "例：アメリカーノ4500、カフェラテ5000、チーズケーキ6500",
    "예: 우리 헬스장 3개월 회원권을 30명한테 주고 싶어요":
      "例：うちのジムの3か月会員券を30人に配りたいです",
    "예약":
      "予約",
    "오늘":
      "今日",
    "오늘 얼마":
      "今日の売上",
    "오늘 팔 것만":
      "今日売る分だけを",
    "오래 걸립니다":
      "時間がかかります",
    "오래된 컴퓨터":
      "古いパソコン",
    "오래된 컴퓨터로 아끼기":
      "古いパソコンで節約する",
    "오류 없음":
      "エラーなし",
    "올린 파일은 이 컴퓨터가 보존합니다.":
      "アップロードしたファイルはこのパソコンが保管します。",
    "완전히 죽었을 때만":
      "完全に壊れたときだけ",
    "원 (₩)":
      "ウォン（₩）",
    "원두 20kg 다음 주에 가능할까요?":
      "豆20kgを来週お願いできますか？",
    "원두를 직접 볶는 작은 카페":
      "豆を自家焙煎する小さなカフェ",
    "원두를 직접 볶는 작은 카페입니다":
      "豆を自家焙煎する小さなカフェです",
    "원래대로":
      "元に戻す",
    "원본의 끝 4자리":
      "原本の末尾4文字",
    "월요일 시간을 나머지 요일에도":
      "月曜日の時間をほかの曜日にも",
    "월요일부터 채워 주세요":
      "まず月曜日を埋めてください",
    "위에 있는 곳부터 씁니다. 막히거나 실패하면 아래로 넘어갑니다.":
      "上にあるところから使います。詰まったり失敗したら下へ移ります。",
    "위에 적힌 이름을 직접 입력":
      "上に書かれた名前を入力",
    "위의":
      "上の",
    "으로 갑니다. 컴퓨터를 잃어버려도 거기 있는 돈은 무사합니다.":
      "へ行きます。パソコンを失っても、そこにあるお金は無事です。",
    "을 같이 남깁니다 — \"왜 안 열렸지\"가 카운터에서 제일 자주 나오는 질문입니다.":
      "を両方記録します —「なぜ開かなかったのか」はカウンターで最も多い質問です。",
    "을 해야 고쳐집니다 — 빠른 터널 주소는 켤 때마다 바뀌니 임시로만 쓰세요.":
      "が必要です — 簡易トンネルのアドレスは起動のたびに変わるので、一時的にだけ使ってください。",
    "이 가격에 내놓기":
      "この価格で出す",
    "이 금액(RVN)을 넘으면":
      "この金額（RVN）を超えたら",
    "이 기능만 이 컴퓨터 밖으로 나갑니다.":
      "この機能だけがこのパソコンの外に出ます。",
    "이 노드":
      "このノード",
    "이 단어를 아는 사람은 지갑 전부를 가져갈 수 있습니다.":
      "この単語を知っている人はウォレットのすべてを持ち去れます。",
    "이 목록은":
      "この一覧は",
    "이 암호를 잊으면 돈과 자산은 영원히 사라집니다.":
      "このパスフレーズを忘れると、お金とアセットは永久に失われます。",
    "이 앱과 레이븐 코어는 같은 지갑을 씁니다. 동시에 열 수 없습니다.":
      "このアプリとRavencoin Coreは同じウォレットを使います。同時には開けません。",
    "이 앱도, 레이븐코인도, 누구도 되돌릴 수 없습니다. 복구 방법이 없습니다.":
      "このアプリも、Ravencoinも、誰も元に戻せません。復旧方法はありません。",
    "이 이름으로 해 보기":
      "この名前で試す",
    "이 이름은 공개 장부에 영구히 남고 누구도 다시 쓸 수 없습니다. 그대로 다시 입력하세요.":
      "この名前は公開台帳に永久に残り、誰も再利用できません。そのまま再入力してください。",
    "이 이름을 아는 사람은 누구나 들을 수 있습니다. 비밀 대화가 아닙니다.":
      "この名前を知っている人は誰でも聞けます。秘密の会話ではありません。",
    "이 자물쇠의 열쇠":
      "この錠前の鍵",
    "이 주소는 내 지갑입니다.":
      "このアドレスは自分のウォレットです。",
    "내 지갑끼리 옮기기예요. 돈은 그대로이고 수수료만 나가요.":
      "自分のアドレス同士の移動です。お金はそのままで、手数料だけがかかります。",
    "이 주소는 공개 장부에 올라가므로, 바뀌면":
      "このアドレスは公開台帳に載るため、変わったら",
    "이 주소로 갑니다":
      "このアドレスへ行きます",
    "이 지갑의 주소만 씁니다. 직접 입력하지 않는 이유는, 잘못 붙여넣으면 매출이 남에게 갑니다.":
      "このウォレットのアドレスのみを使います。直接入力させないのは、貼り間違えると売上が他人に行くからです。",
    "이 컴퓨터":
      "このパソコン",
    "이 컴퓨터 → AI 열쇠":
      "このパソコン → AIキー",
    "이 컴퓨터 안의 사본은 잠그지 않습니다 — 여기 있는 사람은 이미 지갑을 가졌으므로 잠가도 얻는 것이 없습니다.":
      "このパソコン内の控えはロックしません — ここにいる人はすでにウォレットを持っているので、ロックしても得るものがありません。",
    "이 컴퓨터, 가게에만 쓰시나요?":
      "このパソコンはお店専用ですか？",
    "이 컴퓨터가 아닌 곳에 두세요.":
      "このパソコン以外の場所に置いてください。",
    "이 컴퓨터로 캐지 않습니다.":
      "このパソコンでは掘りません。",
    "이 컴퓨터로도 캐기":
      "このパソコンでも掘る",
    "이 컴퓨터를 보고 제가 정해 드릴게요.":
      "このパソコンを見て私が決めますね。",
    "이 컴퓨터를 쓸 수 있는 사람은 지갑도 쓸 수 있습니다":
      "このパソコンを使える人はウォレットも使えます",
    "이 컴퓨터에 맞게 살펴보는 중…":
      "このパソコンに合わせて確認中…",
    "이 컴퓨터에 보존":
      "このパソコンに保管",
    "이 컴퓨터에만":
      "このパソコンにだけ",
    "이 컴퓨터에서 사본이 사라집니다. 다른 곳에 사본이 없으면 되찾을 수 없습니다.":
      "このパソコンの控えが消えます。他に控えがなければ取り戻せません。",
    "이 컴퓨터에서 열지 못했습니다":
      "このパソコンで開けませんでした",
    "이 컴퓨터의 파일 창고에서만 찾습니다. 내가 가진 자산 목록을 바깥으로 보내지 않습니다.":
      "このパソコンのファイル倉庫だけを探します。所有アセットの一覧を外に送ることはありません。",
    "이것 없이는 클라우드 사본을 못 엽니다.":
      "これがないとクラウドの控えは開けません。",
    "이대로 시작하기":
      "このまま始める",
    "이대로 켜기":
      "この設定で始める",
    "이라 돈이 안 나가고, 마음에 안 들면 지우고 다시 하시면 됩니다.":
      "なのでお金は出ていかず、気に入らなければ消してやり直せます。",
    "이름":
      "名前",
    "이름 (지점명)":
      "名前（支店名）",
    "이름 · 사진 · 주소 · 영업시간 · 등록":
      "名前・写真・住所・営業時間・登録",
    "이름 하나면 시작됩니다. 나머지는 나중에 채우셔도 됩니다.":
      "名前が一つあれば始められます。残りは後で埋めても大丈夫です。",
    "이름·전화 뒷자리·회원번호 아무거나 치면 됩니다.":
      "名前・電話番号の下4桁・会員番号のどれでも入力できます。",
    "이름이 공개 장부에 영구히 남고 RVN이 소각됩니다. 이름을 그대로 입력하세요.":
      "名前が公開台帳に永久に残り、RVNが焼却されます。名前をそのまま入力してください。",
    "이미 들어 있는 것이 있습니다":
      "すでに入っているものがあります",
    "이미 만들어진 잠긴 백업은 그대로 남습니다.":
      "すでに作られたロック済みバックアップはそのまま残ります。",
    "이번 주 휴무 안내":
      "今週の休業のお知らせ",
    "읽기 전용":
      "読み取り専用",
    "읽는 중…":
      "読み込み中…",
    "입니다. 여기서 붙인 이름이 코어에도 보이고, 코어에서 붙인 이름이 여기 보입니다.":
      "です。ここで付けた名前はCoreにも表示され、Coreで付けた名前はここに表示されます。",
    "자격 배지":
      "資格バッジ",
    "자격 증명":
      "資格証明",
    "자동 발송 켜기":
      "自動発送をオンにする",
    "자동 확인 (30초)":
      "自動確認（30秒）",
    "자산":
      "アセット",
    "자산 만들기":
      "アセットを作る",
    "자산 보내기":
      "アセットを送る",
    "자산 이름":
      "アセット名",
    "자산에 붙은 그림·음악은 공개 장부가 아니라":
      "アセットに付いた画像・音楽は公開台帳ではなく",
    "자산을 가진 사람 전원에게 갑니다. 답장은 받을 수 없습니다.":
      "アセットを持つ全員に届きます。返信は受け取れません。",
    "자산을 가진 사람들에게 나눠 줍니다. 회원권·조합원 토큰에 씁니다.":
      "アセットを持つ全員に配ります。会員券・組合員トークンに使います。",
    "자산을 발행하려면 지갑을 열어야 합니다.":
      "アセットを発行するにはウォレットを開く必要があります。",
    "자산을 불러오는 중…":
      "アセットを読み込み中…",
    "자산을 하나 만들려고 합니다. 무엇을 물어봐야 하는지부터 알려 주세요.":
      "アセットを一つ作りたいです。まず何を聞かれるべきか教えてください。",
    "자정 넘겨 영업":
      "日をまたいで営業",
    "자정을 넘겨":
      "日付をまたいで",
    "잠겨 있을 때만":
      "ロックされている間だけ",
    "잠금":
      "ロック",
    "장비 이름":
      "機材の名前",
    "재발행 가능":
      "再発行可能",
    "재발행(RVN 소각)":
      "再発行（RVN焼却）",
    "재발행을 껐으므로 수량과 파일을 영원히 못 바꿉니다":
      "再発行をオフにしたので、数量とファイルは永久に変えられません",
    "저장":
      "保存",
    "저장 중…":
      "保存中…",
    "저장됩니다 — 공개 장부에 올리면 지울 수 없고, 누구나 회원 명단과 계약 종료일을 볼 수 있게 됩니다.":
      "— 公開台帳に載せると消せなくなり、誰でも会員名簿と契約終了日を見られるようになります。",
    "저장하고 다시 켜기 안내":
      "保存して再起動する案内",
    "저장했습니다":
      "保存しました",
    "저장했습니다.":
      "保存しました。",
    "전기값이 더 나갈 수 있습니다.":
      "電気代のほうが高くつくことがあります。",
    "전기요금 (원/kWh)":
      "電気料金（ウォン/kWh）",
    "전부 이 컴퓨터에 둡니다":
      "すべてこのパソコンに置きます",
    "전원이 돌아오면 노드가 저절로 켜집니다. 앱은 켜지지 않습니다.":
      "電源が戻るとノードは自動で起動します。アプリは起動しません。",
    "전체":
      "すべて",
    "전체 명단":
      "全員の名簿",
    "전체 얼마":
      "合計いくら",
    "전화":
      "電話",
    "정문":
      "正面ドア",
    "정전 뒤 자동으로 켜기":
      "停電後に自動で起動する",
    "제 일도 하는 컴퓨터입니다. 꼭 필요한 만큼만 쓰게 합니다.":
      "ご自身の仕事にも使うパソコンです。必要な分だけ使います。",
    "제가 정해 드려요":
      "私が決めます",
    "제목":
      "件名",
    "제한 자산":
      "制限付きアセット",
    "종류":
      "種類",
    "종이에 적어":
      "紙に書いて",
    "종이에 적어 12단어와 같이 보관하세요.":
      "紙に書いて12単語と一緒に保管してください。",
    "좌표 (선택)":
      "座標（任意）",
    "주문 버튼이 안 생깁니다.":
      "注文ボタンは表示されません。",
    "주문·계산이 안 돼요":
      "注文・会計ができません",
    "주문·회원확인만":
      "注文・会員確認のみ",
    "주문마다 자동으로 만들어지는 주소는 목록에 넣지 않습니다 — 하루 장사하면 수십 줄이 되어 직접 붙인 이름이 묻힙니다.":
      "注文ごとに自動生成されるアドレスはこの一覧に入れません — 一日商売すると数十行になり、自分で付けた名前が埋もれます。",
    "주문마다 주소가 따로 생깁니다. 그 주소로 들어온 돈만 그 주문의 결제입니다.":
      "注文ごとに別のアドレスが作られます。そのアドレスに届いたお金だけがその注文の支払いです。",
    "주소":
      "住所",
    "주소 만들고 폰 여는 중…":
      "アドレスを作って端末を開いています…",
    "주소 만들기":
      "アドレスを作る",
    "주소를 만들지 못했습니다":
      "アドレスを作れませんでした",
    "주소를 복사했습니다":
      "アドレスをコピーしました",
    "주소를 복사했습니다. 브라우저에 붙여넣어 확인하세요.":
      "アドレスをコピーしました。ブラウザに貼り付けて確認してください。",
    "주소를 읽지 못했습니다":
      "アドレスを読み取れませんでした",
    "준비됐습니다. 「이 이름으로 해 보기」를 눌러 보세요.":
      "準備できました。「この名前で試す」を押してみてください。",
    "지갑":
      "ウォレット",
    "지갑 12단어·열쇠·주소·잔액은 보내지 않습니다.":
      "ウォレットの12単語・鍵・アドレス・残高は送りません。",
    "지갑 암호":
      "ウォレットのパスフレーズ",
    "지갑 잠금":
      "ウォレットのロック",
    "지갑 파일도 같이 올라가지만, 잠겨 있어서 클라우드 계정이 털려도 열 수 없습니다.":
      "ウォレットファイルも一緒に上がりますが、ロックされているのでクラウドのアカウントが破られても開けません。",
    "지갑에 암호 걸기":
      "ウォレットにパスフレーズを設定",
    "지갑을 열지 못했습니다":
      "ウォレットを開けませんでした",
    "지갑이 안 열려요":
      "ウォレットが開きません",
    "지갑이 잠겨 있습니다. 이 한 번만 열고 곧바로 다시 잠급니다.":
      "ウォレットはロックされています。この一度だけ開き、すぐに再ロックします。",
    "지갑이 잠깐 열립니다.":
      "ウォレットが一時的に開きます。",
    "지금 결제를 바로 확인합니다":
      "支払いをすぐ確認できます",
    "지금 닫기":
      "今すぐ閉める",
    "지금 닫기 (시간표보다 우선)":
      "今すぐ閉める（営業時間より優先）",
    "지금 상태":
      "今の状態",
    "지금 설치할까요?":
      "今インストールしますか？",
    "지금 쓰는 암호":
      "現在のパスフレーズ",
    "지금 쓸 곳":
      "今使うところ",
    "지금 잠그기":
      "今すぐロック",
    "지금 켜기":
      "今すぐオンにする",
    "지금 터널 주소 넣기":
      "今のトンネルアドレスを入れる",
    "지금은 걷지 않습니다. 받으신 금액이 전부 사장님 것입니다.":
      "現在は徴収しません。受け取った金額はすべて店主のものです。",
    "지금은 닫혀 있습니다":
      "今は閉まっています",
    "지금은 암호 없이 보낼 수 있는 상태입니다. 자리를 비우기 전에 잠그세요.":
      "今はパスフレーズなしで送れる状態です。席を離れる前にロックしてください。",
    "지금이 최신입니다.":
      "これが最新です。",
    "이 설치 방식에서는 자동으로 바꿀 수 없습니다. 새 설치 파일을 내려받아 주세요.":
      "このインストール方法では自動で更新できません。新しいインストーラーをダウンロードしてください。",
    "지도 앱에서 복사해 붙여넣기":
      "地図アプリからコピーして貼り付け",
    "지도 주소를 복사했습니다. 브라우저에 붙여넣으세요.":
      "地図のリンクをコピーしました。ブラウザに貼り付けてください。",
    "지도에서 확인":
      "地図で確認",
    "지우고 처음부터":
      "消して最初から",
    "지우는 중…":
      "削除中…",
    "지울 수 없습니다.":
      "消せません。",
    "지웁니다":
      "削除します",
    "지웠습니다. 「연습 시작」부터 다시 하시면 됩니다.":
      "消しました。「練習を始める」からやり直せます。",
    "지점 이름 · 손님 폰 연결 · 백업 · 금고 — 매일 여실 필요 없어요":
      "支店名・お客様端末の接続・バックアップ・金庫 — 毎日開く必要はありません",
    "지킬 것이 없습니다":
      "保管するものがありません",
    "지킵니다. 자동 판매를 켜면 잠금이 풀리고, 그동안은 암호가 없는 것과 같습니다.":
      "守ります。自動販売をオンにするとロックが解除され、その間はパスフレーズがないのと同じです。",
    "직원":
      "スタッフ",
    "직원 폰도 같이 끊깁니다. 새 QR을 다시 찍어야 합니다.":
      "スタッフの端末も一緒に切れます。新しいQRを読み直す必要があります。",
    "직접 입력":
      "直接入力",
    "진짜 지갑은 건드리지 않습니다.":
      "本物のウォレットには触れません。",
    "진짜로 보내기":
      "本当に送る",
    "진짜와 똑같이 한 번 해 보실 수 있습니다.":
      "本番とまったく同じように一度試せます。",
    "찾는 중…":
      "探しています…",
    "채굴":
      "マイニング",
    "채굴 · 그냥 보내기 · 자산 발행":
      "マイニング・通常の送金・アセット発行",
    "채굴 켜기":
      "マイニングを開始",
    "채굴기 실행 파일 이름":
      "マイナーの実行ファイル名",
    "채널":
      "チャンネル",
    "채웠습니다. 고쳐서 쓰세요.":
      "埋めました。直してお使いください。",
    "처음 보내는 주소입니다.":
      "初めて送るアドレスです。",
    "처음 한 번 하는 것들":
      "最初の一度だけすること",
    "공개 장부에 가게를 등록하지 않았습니다":
      "お店を公開台帳に登録していません",
    "공개 장부에 남을 이름":
      "公開台帳に残る名前",
    "공개 장부에 영구히 남고 누구나 볼 수 있습니다.":
      "公開台帳に永久に残り、誰でも見られます。",
    "공개 장부에 저장되는 이름은 영문 대문자만 가능합니다. 손님이 보는 이름은 위에 적은 것입니다.":
      "公開台帳に保存される名前は英大文字のみです。お客様が見るのは上に入力した名前です。",
    "공개 장부에서 직접 확인하실 수 있습니다. 카드 수수료(2~3%)와 달리":
      "公開台帳で直接確認できます。カード手数料（2〜3%）と違って",
    "공개 장부는 지나간 순간의 명단을 되돌려주지 않습니다. 먼저 예약해야 그 블록이 지날 때 명단이 굳습니다.":
      "公開台帳は過ぎた時点の名簿を返してくれません。先に予約しておくと、そのブロックが過ぎた時に名簿が確定します。",
    "최근 거래":
      "最近の取引",
    "출입 · 회원":
      "入退室・会員",
    "취소":
      "キャンセル",
    "치즈케이크":
      "チーズケーキ",
    "카운터에 붙이는 것":
      "カウンターに貼るもの",
    "카운터에 붙이세요. 이 QR 에는 열쇠가 없어 누가 봐도 괜찮습니다.":
      "カウンターに貼ってください。このQRには鍵が入っていないので誰が見ても大丈夫です。",
    "카페라떼":
      "カフェラテ",
    "칸이 비어 있어요. 키를 붙여넣고 다시 눌러 주세요.":
      "欄が空です。キーを貼り付けてもう一度押してください。",
    "캘 기계의 그래픽카드":
      "掘るマシンのグラフィックカード",
    "커피값을 4500원으로 올릴까?":
      "コーヒーの値段を4500ウォンに上げますか？",
    "컴퓨터가 죽으면 이 열쇠도 같이 사라집니다.":
      "パソコンが壊れると、この鍵も一緒に消えます。",
    "컴퓨터를 살펴보는 중…":
      "パソコンを確認中…",
    "켜 두시길 권합니다.":
      "オンのままをおすすめします。",
    "켜기":
      "オンにする",
    "켜면 QR 네 개가 나옵니다 — 사장님·직원·검표·손님.":
      "オンにするとQRが4つ出ます — 店主・スタッフ・検札・お客様。",
    "쿠폰 · 회원권":
      "クーポン・会員券",
    "쿠폰 · 회원권 · 굿즈":
      "クーポン・会員券・グッズ",
    "클라우드":
      "クラウド",
    "클라우드로 나가는 파일은 저희가 한 번 더 잠급니다.":
      "クラウドへ出すファイルは私たちがもう一度ロックします。",
    "키 (없으면 비움)":
      "キー（なければ空欄）",
    "테이블마다 다른 QR 을 인쇄하려면":
      "テーブルごとに違うQRを印刷するには",
    "파일":
      "ファイル",
    "파일 고르기":
      "ファイルを選ぶ",
    "파일 지키기":
      "ファイルを守る",
    "IPFS":
      "IPFS",
    "파일을 고르면 여기 자동으로 채워집니다":
      "ファイルを選ぶとここが自動で埋まります",
    "파일을 안 붙이셨습니다 — 나중에 붙이려면 재발행이 켜져 있어야 합니다":
      "ファイルを添付していません — 後から添付するには再発行がオンである必要があります",
    "파일이 자산의 얼굴입니다. 없어도 발행은 됩니다.":
      "ファイルはアセットの顔です。なくても発行はできます。",
    "IPFS 꺼짐":
      "IPFSは停止中",
    "IPFS 켜짐":
      "IPFSは稼働中",
    "판":
      "版",
    "판매중":
      "販売中",
    "팔고 있는 것":
      "販売中のもの",
    "팔기":
      "販売する",
    "이 방식의 판매는 아직 열리지 않았어요 · 곡·파일 판매(이용료 1%)는 「팔기」에서 할 수 있어요.":
      "この方法での販売はまだ始まっていません · 曲・ファイルの販売（利用料1%）は「販売する」でできます。",
    "팔린 자산을 보내려면":
      "売れたアセットを送るには",
    "폰을 같은 와이파이에 붙이고 찍으세요":
      "端末を同じwifiにつないで読み取ってください",
    "폰을 잃어버렸어요":
      "端末をなくしました",
    "풀":
      "プール",
    "품목 추가":
      "品目を追加",
    "프로그램이 다시 시작합니다. 손님이 주문 중이면 그 화면이 끊깁니다.":
      "プログラムが再起動します。お客様が注文中ならその画面が切れます。",
    "프로그램이 안 켜져요":
      "プログラムが起動しません",
    "하고, 지나간 말은 남지 않습니다. 손님 폰에는 닿지 않습니다 — 그쪽은 위의 공지나 매장 wifi를 씁니다.":
      "、過ぎた発言は残りません。お客様の端末には届きません — そちらは上のお知らせか店内wifiを使います。",
    "하루 200번까지 옵니다. 싸고 빠른 곳이 위로 오는 게 유리합니다.":
      "1日200件まで来ます。安くて速いところを上にするのが有利です。",
    "하루 자동 발송 한도 (수량)":
      "1日の自動発送上限（数量）",
    "하위 자산":
      "サブアセット",
    "한 번 더":
      "もう一度",
    "한 번 켜면 되돌릴 수 없습니다.":
      "一度オンにすると元に戻せません。",
    "한 번 하는 일":
      "一度だけの作業",
    "한 사람에 하나 (유니크)":
      "一人に一つ（ユニーク）",
    "한국어 — 강남 카페":
      "韓国語 — 江南カフェ",
    "한도는 판매를 막는 것이 아니라, 뭔가 잘못됐을 때 손실이 멈추는 선입니다. 하루 100개 팔 생각이면 100으로 두세요.":
      "上限は販売を止めるためではなく、何かがおかしくなったときに損失が止まる線です。1日100個売るつもりなら100にしてください。",
    "한쪽만 적혀서 저장되지 않습니다":
      "片方だけなので保存されません",
    "할 말":
      "伝えたいこと",
    "해시레이트 (MH/s)":
      "ハッシュレート（MH/s）",
    "해제하지 못했습니다":
      "解除できませんでした",
    "해제합니다":
      "解除します",
    "홍길동 · 5678 · A7K2":
      "山田太郎・5678・A7K2",
    "화면":
      "画面",
    "화면 문제":
      "画面の問題",
    "화면 채우기":
      "画面を埋める",
    "확인":
      "OK",
    "확인 불가":
      "確認できません",
    "확인 수가 0이면 아직":
      "確認数が0ならまだ",
    "확인 중…":
      "確認中…",
    "확인하지 못했습니다. 인터넷을 확인해 주세요.":
      "確認できませんでした。インターネットを確認してください。",
    "회원 등록":
      "会員を登録",
    "회원권 번호":
      "会員券番号",
    "회원번호를 공개 장부에 하나 찍습니다 (":
      "会員番号を公開台帳に1つ刻みます（",
    "횟수":
      "回数",
    "횟수권 (10회 등)":
      "回数券（10回など）",

    /* ── 러스트에서 올라오는 오류 40개 (2026-08-29) ─────────────────
       사장이 겁먹는 그 순간에만 뜨는 말이다. 화면을 걸어서는 못 걷는다.
       노드·지갑·가게·주문·결제·저장에서 자주 나는 것만 골랐다.
       값이 섞인 것(`{}`)은 이 방식으로 못 옮겨서 뺐다. */
    "받는 주소가 올바르지 않습니다.":
      "受取アドレスが正しくありません。",
    "주소가 올바르지 않습니다.":
      "アドレスが正しくありません。",
    "올바른 레이븐 주소가 아닙니다.":
      "有効な Ravencoin アドレスではありません。",
    "주소가 비어 있습니다.":
      "アドレスが空です。",
    "금액은 0보다 커야 합니다.":
      "金額は 0 より大きくしてください。",
    "금액이 0보다 커야 합니다.":
      "金額は 0 より大きくしてください。",
    "수량은 0보다 커야 합니다.":
      "数量は 0 より大きくしてください。",
    "보낼 금액이 0보다 커야 합니다.":
      "送る金額は 0 より大きくしてください。",
    "주소 검사값이 맞지 않습니다. 잘못 옮겨 적으신 것 같습니다.":
      "アドレスのチェックサムが合いません。書き写し間違いのようです。",
    "이 지갑의 주소입니다. 다른 지갑(코어 지갑이나 개인 지갑)의 주소를 넣으세요.":
      "これはこのウォレットのアドレスです。別のウォレット（コアや個人用）のアドレスを入れてください。",
    "두 번 입력한 암호가 서로 다릅니다.":
      "2 回入力したパスワードが一致しません。",
    "암호는 10자 이상이어야 합니다.":
      "パスワードは 10 文字以上にしてください。",
    "암호는 10자 이상이어야 합니다. 잊지 않으면서 남이 못 맞출 것으로 정하세요.":
      "パスワードは 10 文字以上にしてください。忘れず、他人には当てられないものにしてください。",
    "새 암호를 두 번 다르게 입력하셨습니다.":
      "新しいパスワードの入力が 2 回で異なります。",
    "잠금 해제는 10초에서 1시간 사이만 됩니다.":
      "ロック解除は 10 秒から 1 時間の間だけです。",
    "지갑 암호가 필요합니다.":
      "ウォレットのパスワードが必要です。",
    "암호를 확인하지 못했습니다. 다시 해 주세요.":
      "パスワードを確認できませんでした。もう一度お試しください。",
    "자산을 조회할 수 있는 서버가 없습니다. ElectrumX를 켜거나 인터넷을 확인하세요.":
      "資産を照会できるサーバーがありません。ElectrumX を起動するか、インターネットをご確認ください。",
    "노드가 다시 뜨지 않았습니다. 「이 컴퓨터」에서 상태를 봐 주세요.":
      "ノードが再起動しませんでした。「このコンピューター」で状態をご確認ください。",
    "ravend 를 찾지 못했습니다.":
      "ravend が見つかりませんでした。",
    "이 폴더에 wallet.dat 이 없습니다. 레이븐 코어의 데이터 폴더를 골라 주세요.":
      "このフォルダーに wallet.dat がありません。Ravencoin Core のデータフォルダーを選んでください。",
    "그런 폴더가 없습니다.":
      "そのフォルダーはありません。",
    "주소를 받지 못했습니다. 인터넷 연결을 확인해 주세요.":
      "アドレスを取得できませんでした。インターネット接続をご確認ください。",
    "가게 이름이 없습니다.":
      "店名が入っていません。",
    "주문 주소는 https:// 여야 합니다.":
      "注文用アドレスは https:// で始めてください。",
    "결제 금액이 0보다 커야 합니다.":
      "決済金額は 0 より大きくしてください。",
    "이 가게에는 아직 정보가 붙어 있지 않습니다.":
      "この店にはまだ情報が付いていません。",
    "수량이 올바르지 않습니다.":
      "数量が正しくありません。",
    "등록되지 않은 회원입니다.":
      "登録されていない会員です。",
    "이름이 필요합니다.":
      "名前が必要です。",
    "그런 예약이 없습니다.":
      "その予約はありません。",
    "방금 다른 분이 그 시간을 잡았습니다. 다른 시간을 골라 주세요.":
      "たった今、他の方がその時間を取りました。別の時間をお選びください。",
    "지난 시각은 예약할 수 없습니다.":
      "過去の時間は予約できません。",
    "환불 금액이 0보다 커야 합니다.":
      "返金額は 0 より大きくしてください。",
    "환불받을 주소가 올바르지 않습니다.":
      "返金先アドレスが正しくありません。",
    "그런 표가 없습니다.":
      "そのチケットはありません。",
    "폴더가 아닙니다. 저장할 폴더를 고르세요.":
      "フォルダーではありません。保存先のフォルダーを選んでください。",
    "이 백업은 다른 컴퓨터에서 만든 것입니다. 그때 정하신 암호를 넣어 주세요.":
      "このバックアップは別のコンピューターで作られたものです。その時に決めたパスワードを入れてください。",
    "이 백업의 열쇠가 손상됐습니다.":
      "このバックアップの鍵が壊れています。",
    "열쇠가 짧습니다. 종이에 적힌 것을 다시 봐 주세요.":
      "鍵が短すぎます。紙に書いたものをもう一度ご確認ください。",
  },
  zh: {
    "레이븐볼트 백업":
      "RavenVault 备份",
    "백업 찾기":
      "查找备份",
    "확인되지 않아 목록에서 뺀 파일 {0}개 — 손상됐거나 끝까지 저장되지 않은 백업입니다.":
      "有 {0} 个文件无法验证，未列出 — 可能已损坏或未完整保存。",
    "찾은 백업이 없습니다. 「백업에서 되돌리기」로 직접 고르세요.":
      "没有找到备份。请用“从备份恢复”自行选择。",
    "옛 이름":
      "旧名称",
    "이전 판":
      "上一份",
    "완료 기록 없음":
      "无完成记录",
    "폴더":
      "文件夹",
    "이 백업 열기":
      "打开此备份",
    "찾은 레이븐볼트 백업 {0}개":
      "找到 {0} 个 RavenVault 备份",
    "최근 것이 위에 있습니다. 같은 백업이 여러 곳에 있으면 한 번만 보입니다.":
      "最新的在上面。同一备份存放在多处时只显示一次。",
    "내 서류함":
      "文稿",
    "바탕화면":
      "桌面",
    "이 파일은 레이븐볼트 백업이 아닙니다.":
      "此文件不是 RavenVault 备份。",
    "눌러서 깨우기": "点击唤醒",
    "저장하고 연결 확인": "保存并检查连接",
    "저장된 키로 연결 확인": "使用已保存的密钥检查连接",
    "연결을 확인하는 중…": "正在检查连接…",
    "{0} 연결을 확인했어요. 이제 무엇이든 물어보세요.": "已确认连接到 {0}。现在可以提问了。",
    "저장 또는 연결을 확인하지 못했어요. 키와 네트워크를 확인하고 다시 눌러 주세요.": "无法确认保存或连接。请检查密钥和网络，然后重试。",
    "AI 키가 OS 보안 저장소 대신 이 컴퓨터의 평문 파일에 남아 있습니다(파일 권한 0600).": "AI 密钥保留在本机的明文文件中，而不是操作系统安全存储中（文件权限 0600）。",
    "가게 색 미리보기 — 저장을 누르면 적용됩니다.": "店铺颜色预览 — 点击保存后生效。",
    "가게 색을 저장했습니다.": "已保存店铺颜色。",
    "만료된 연결을 갱신하지 못했습니다. 저장소 권한·남은 공간을 확인한 뒤 이 컴퓨터에서 폰 연결/손님 QR을 다시 열어 주세요. 새 QR은 아직 만들지 않았습니다.": "无法更新过期连接。请检查存储权限和剩余空间，然后在此电脑重新打开「手机连接／顾客二维码」。尚未生成新二维码。",
    "연결 열쇠가 만료되어 새로 만들었습니다. RavenVault 폰 앱에서 새 QR을 다시 찍어 주세요.": "过期的连接密钥已更新。请在 RavenVault 手机应用中重新扫描新的二维码。",
    "와이파이 숫자 이사는 백업 암호를 안전하게 전달할 수 없어 중단했습니다. 옛 컴퓨터에서 암호화 백업 파일(예: 이사.zip.pxlock)을 만들고 USB로 새 컴퓨터에 옮긴 뒤 복구하세요. 백업 암호는 파일과 따로 전달하세요. 자산을 새로 만들지 마세요.": "Wi-Fi 数字码迁移无法安全传递备份密码，因此已停用。请在旧电脑创建加密备份（如 이사.zip.pxlock），用 USB 移到新电脑后恢复。密码须与文件分开传递。请勿重新创建资产。",
    "RavenVault 폰 앱에서 연결 QR을 찍어 주세요.": "请在 RavenVault 手机应用中扫描连接二维码。",
    "사장": "店主",
    "문 앞": "门口",
    "지우기": "删除",
    "이 메모를 지울까요?": "删除这条备注吗？",
    "메모를 저장하지 못했습니다.": "无法保存备注。",
    "메모는 1~300자 한 줄로 적어 주세요.": "请用1至300个字符填写单行备注。",
    "메모는 한 회원에 50개까지 적을 수 있습니다.": "每位会员最多可添加50条备注。",
    "아직 메모가 없습니다": "暂无备注",
    "메모가 바뀌었습니다. 다시 열어 주세요.": "备注已更改，请重新打开会员。",
    "회원 정보 설정": "会员信息设置",
    "기간권은 종료 후, 횟수권과 종료일 없는 이용권은 마지막 이용 후 설정한 보관 기간이 지나면 이름·전화·메모·추가 정보를 자동 삭제합니다. 회원번호와 출입·동의 기록은 남습니다.": "期限卡到期后，次卡和无到期日的卡最后使用后，超过设定保留期限时自动删除姓名、电话、备注和额外信息。会员编号、出入和同意记录保留。",
    "동의 내용이 바뀌었어요. 다시 읽고 동의해 주세요.": "同意内容已更改。请重新阅读并同意。",
    "마지막 자동 정리: {0} · {1}명 정리": "上次自动清理：{0} · 已清理{1}位会员的信息",
    "아직 자동 정리를 하지 않았어요": "尚未执行自动清理",
    "마지막 자동 정리가 실패했어요: {0} 하루 뒤 다시 시도해요.": "上次自动清理失败：{0} 将在一天后重试。",
    "회원 정보 설정 파일이 손상되었어요. 설정을 다시 저장해 주세요.": "会员信息设置文件已损坏。请重新保存设置。",
    "회원 정보 설정 파일이 손상되었습니다.": "会员信息设置文件已损坏。",
    "회원 장부를 읽지 못했습니다.": "无法读取会员账簿。",
    "정리 중 오류가 났습니다.": "清理时发生错误。",
    "이 가게 컴퓨터와 그 백업에": "在本店电脑及其备份中",
    "명단은 이 가게 컴퓨터와 그 백업에 저장됩니다. 다른 기기에서는 다시 보입니다.": "名单保存在本店电脑及其备份中。在其他设备上仍会显示。",
    "문 앞에서 회원으로 등록할 때 받는 정보를 정합니다.": "设置在门口登记会员时收集的信息。",
    "회원 정보 받기": "收集会员信息",
    "회원 정보 보관": "会员信息保留期限",
    "이름만": "仅姓名",
    "이름+전화 뒷자리 4자리": "姓名＋电话号码后4位",
    "이름+전화 전체": "姓名＋完整电话号码",
    "12개월": "12个月",
    "회원 정보 설정 저장": "保存会员信息设置",
    "회원 정보 설정을 읽지 못했습니다.": "无法读取会员信息设置。",
    "회원 정보 설정을 저장했습니다.": "已保存会员信息设置。",
    "직원 폰 암호 열쇠를 읽지 못했어요. 새 폰 앱의 회원 기능이 멈춰 있어요.": "无法读取员工手机的加密密钥。新版手机应用的会员功能已停止。",
    "옛 폰이나 브라우저 화면이 손님 정보를 암호 없이 보내려 해서 막았어요: {0}번 · 마지막 {1}": "旧手机或浏览器页面试图未加密发送顾客信息，已拦截：{0}次 · 最近 {1}",
    "옛 폰이나 브라우저 화면이 손님 정보를 암호 없이 보냈어요: {0}번 · 마지막 {1}": "旧手机或浏览器页面未加密发送了顾客信息：{0}次 · 最近 {1}",
    "직원 폰 암호 설정을 읽지 못했습니다.": "无法读取员工手机的加密设置。",
    "직원 폰 암호 설정을 저장하지 못했습니다.": "无法保存员工手机的加密设置。",
    "옛 폰의 암호 없는 연결 막기": "阻止旧手机的未加密连接",
    "켜면 옛 폰 앱과, 폰 브라우저로 연 직원·검표 화면의 표 확인·회원 기능이 멈춥니다. 새 폰 앱은 그대로 됩니다.": "开启后，旧版手机应用以及用手机浏览器打开的员工·检票页面中的票券确认和会员功能将停止。新版手机应用不受影响。",
    "회원 정보 설정을 저장하지 못했습니다.": "无法保存会员信息设置。",
    "회원 한 명 지금 지우기": "立即删除此会员",
    "이 회원의 정보와 출입 기록을 모두 지울까요? 되돌릴 수 없습니다.": "删除此会员的全部信息和出入记录？此操作无法撤销。",
    "회원 정보를 지우지 못했습니다.": "无法删除会员信息。",
    "회원권과 출입 기록은 남습니다. 보관기간이 지난 개인정보는 자동 삭제됩니다.": "保留会员卡和出入记录。超过保留期限的个人信息会自动删除。",
    "손님이 동의했어요": "顾客已同意",
    "전화 전체": "完整电话号码",
    "전화 뒷자리 4자리": "电话号码后4位",
    "이름·전화 뒷자리": "姓名及电话号码后4位",
    "이름·전화": "姓名及电话",
    "이 가게는 회원 정보를 받지 않습니다.": "本店不收集会员信息。",
    "손님의 동의를 확인해 주세요.": "请确认顾客同意。",
    "이름에는 제어문자를 넣을 수 없습니다.": "姓名不能包含控制字符。",
    "전화번호의 숫자를 적어 주세요.": "请输入电话号码的数字。",
    "전화번호를 확인해 주세요.": "请检查电话号码。",
    "나눠주기":
      "分发给持有者",
    "가게 안 사진 (여러 장)":
      "店内照片",
    "사진 여러 장 고르기":
      "选择多张照片",
    "없어도 됩니다":
      "可以不填",
    "장 올렸습니다. 바꾸셔도 소각은 없습니다.":
      "张已上传。更换不收费。",
    "올려 두신 사진입니다. 다시 고르시면 통째로 바뀝니다.":
      "这些是已上传的照片。重新选择会全部替换。",
    "RavenVault Desktop을 무엇으로 쓰실 건가요?":
      "您打算用 RavenVault Desktop 做什么?",
    "한 번만 여쭙습니다. 나중에 「이 컴퓨터」에서 바꾸실 수 있고, 바꿔도 아무것도 지워지지 않습니다.":
      "只问一次。之后可在「这台电脑」中更改，更改不会删除任何内容。",
    "레이븐코인을 돕고 싶어요":
      "我想帮助 Ravencoin",
    "켜 두기만 하면 됩니다. 이 컴퓨터가 공개 장부를 지키고, 다른 가게의 공지를 나르고, 사진을 나눠 갖습니다. 그래픽카드가 있으면 캘 수도 있습니다.":
      "只要开着就行。这台电脑守护链、传递其他店铺的公告、共享照片。有显卡还可以挖矿。",
    "장사에 쓸 거예요":
      "我要用于做生意",
    "위의 것을 전부 하면서, 손님 QR·메뉴판·결제·기간권·회원까지 씁니다. 가게가 없어도 괜찮습니다 — 만드는 것부터 같이 합니다.":
      "以上全部，再加上顾客二维码、菜单、结账、期间券、会员。还没有店铺也没关系 — 我们从建店开始一起做。",
    "돕는 중":
      "协助中",
    "이 프로그램을 무엇으로 쓰시나요":
      "您用这个程序做什么",
    "레이븐코인 돕기":
      "帮助 Ravencoin",
    "장사에 쓰기":
      "用于做生意",
    "공개 장부 지키기":
      "守护链",
    "공지 나르기":
      "传递公告",
    "사진 나눠 갖기":
      "共享照片",
    "캐기":
      "挖矿",
    "하고 있습니다":
      "运行中",
    "켜 두는 것만으로 이 그물이 촘촘해집니다. 가게가 늘수록 남의 릴레이가 끊겨도 서로 붙습니다.":
      "仅仅开着就能织密这张网。店铺越多，别人的中继断了也能彼此连上。",
    "아직 못 하고 있는 것":
      "目前还做不到的",
    "이 노드는 아직 남의 지갑 잔액을 대신 답해 주지 못합니다. 주소 색인이 꺼져 있기 때문입니다. 켜면 이 컴퓨터가 실제로 남을 돕게 됩니다.":
      "此节点还不能替别人的钱包回答余额，因为地址索引是关的。打开后这台电脑才真正帮到别人。",
    "주소 색인 켜기":
      "打开地址索引",
    "바깥 연결":
      "外部连接",
    "바깥 연결 켜짐":
      "外部连接已开",
    "바깥 연결 꺼짐":
      "外部连接已关",
    "바깥에서 들어올 수 있습니다":
      "可从外部访问",
    "가게 안에서만 됩니다":
      "仅限店内",
    "준비물":
      "所需组件",
    "갖춰져 있습니다":
      "已具备",
    "아직 안 받았습니다":
      "尚未下载",
    "손님이 가게 밖에서도 QR 로 들어옵니다.":
      "顾客在店外也能扫码进入。",
    "지금은 같은 와이파이에 있는 손님만 들어옵니다. 밖에서도 받으려면 켜세요.":
      "目前只有同一Wi-Fi的顾客能进入。要在店外也接单请打开。",
    "컴퓨터를 켜면 저절로 시작":
      "开机自动启动",
    "정전이나 재시작 뒤에도 손님 QR 이 살아 있습니다.":
      "断电或重启后顾客二维码依然有效。",
    "바깥 연결 끄기":
      "关闭外部连接",
    "준비물 받고 켜기":
      "下载并打开",
    "주소 복사":
      "复制地址",
    "주소 색인 — 이 노드로 지갑도 열기":
      "地址索引 — 用此节点也服务钱包",
    "지금은 손님 지갑이 잔액을 우리 서버 한 곳에 묻습니다. 이걸 켜면 이 컴퓨터가 직접 답합니다. 대신 한 번 다시 훑어야 하고, 그동안 입금 확인이 멈춥니다.":
      "现在顾客钱包向我们的一台服务器询问余额。打开后由这台电脑直接回答。代价是需要重扫一次，期间无法确认收款。",
    "한가해지면 알아서 시작하기":
      "空闲时自动开始",
    "지금 시작":
      "立即开始",
    "주소 색인":
      "地址索引",
    "다시 훑는 중입니다":
      "正在重扫",
    "진행":
      "进度",
    "끝날 때까지 입금 확인이 멈춥니다. 중간에 꺼져도 괜찮습니다 — 다시 켜면 이어서 합니다.":
      "在完成之前无法确认收款。中途关机也没关系 — 再开机会接着做。",
    "이 노드가 손님 지갑의 잔액 질문에 직접 답합니다. 남의 서버에 안 묻습니다.":
      "此节点直接回答钱包余额问题，不再询问别人的服务器。",
    "뒤부터 한가합니다":
      "之后开始空闲",
    "동안":
      "持续",
    "넉넉하지는 않습니다":
      "不太宽裕",
    "지금이 한가한 때입니다. 시작하면 좋습니다.":
      "现在正空闲，适合开始。",
    "가게 영업시간을 아직 안 받았습니다. 「내 가게」에서 문 여는 시간과 닫는 시간을 적어 주시면, 한가한 때를 골라 알아서 하겠습니다.":
      "还没有您的营业时间。请在「我的店铺」填写开门和关门时间，我们会自己挑空闲时段。",
    "영업시간을 읽지 못했습니다. 「내 가게」에서 다시 봐 주세요. 아무 때나 시작하지 않겠습니다.":
      "无法读取营业时间。请在「我的店铺」中检查。我们不会随意开始。",
    "쉬는 시간이 없는 가게라 한가한 때가 없습니다. 정기 휴무일을 적어 주시거나, 장사에 지장이 없는 때를 골라 「지금 시작」을 눌러 주세요.":
      "这家店从不关门，所以没有空闲窗口。请填写固定休息日，或挑一个不影响生意的时间点按「立即开始」。",
    "(문자·영수증·카운터 화면)을 보시고, 그":
      "（短信、收据、柜台屏幕），然后输入其",
    "). 이름·기간·정지는":
      "）。姓名、期限、暂停",
    ", 받으신 금액에서 나뉩니다.":
      "，而是从您收到的金额中分出。",
    ", 키 없음.":
      "，无需密钥。",
    "1 (고유)":
      "1（唯一）",
    "1% · 만드는 곳으로":
      "1% · 归开发方",
    "1. 명단을 굳힐 때를 정합니다":
      "1. 决定何时锁定名单",
    "100% 사장님께":
      "100% 归您",
    "10분 뒤":
      "10分钟后",
    "127.0.0.1:8766 · 쿠키 인증":
      "127.0.0.1:8766 · Cookie 认证",
    "1개월":
      "1个月",
    "1년":
      "1年",
    "1세대":
      "第1代",
    "1시간 뒤":
      "1小时后",
    "2. 예약해 둔 것":
      "2. 已预约的",
    "20초 안에 열리지 않았습니다.":
      "20 秒内没有打开。",
    "2세대":
      "第2代",
    "3. 나눠 주기":
      "3. 分发",
    "30일":
      "30天",
    "3개월":
      "3个月",
    "5 RVN · 약 17원":
      "5 RVN · 约17韩元",
    "6개월":
      "6个月",
    "6시간 뒤":
      "6小时后",
    "7일":
      "7天",
    "9월 20일 하루 쉽니다":
      "9月20日休息一天",
    "AI 도우미":
      "AI 助手",
    "AI 열쇠":
      "AI 密钥",
    "AI로 채우기":
      "用 AI 填写",
    "GPU를 몇 %로 쓸까요":
      "使用显卡的百分之几",
    "IPFS 파일창고 게이트웨이":
      "IPFS 网关",
    "Ollama는":
      "Ollama",
    "RavenVault Desktop 백업":
      "RavenVault Desktop 备份",
    "PLAYX 수수료":
      "PLAYX 手续费",
    "RVN 또는 자산 이름":
      "RVN 或资产名称",
    "RVN 보내기":
      "转出 RVN",
    "라비에게 물어보기":
      "问问 Ravi",
    "USB 는 잃어버리고, 빌려주고, 꽂아 둔 채로 자리를 비웁니다 — 주운 사람이 가게 돈을 가져갑니다.":
      "U 盘会丢失、被借走、插着就离开座位 —— 捡到的人会拿走店里的钱。",
    "USB 백업도 잠그기":
      "U 盘备份也加锁",
    "playx-도매-2026":
      "playx-批发-2026",
    "— 돈이 들지 않습니다":
      "—— 不花钱",
    "— 이 프로그램이 꺼져 있어도 그렇습니다.":
      "—— 即使本程序已关闭也是如此。",
    "— 화면을 보고 적으시면 이 확인이 아무 소용이 없기 때문입니다.":
      "—— 如果照着屏幕抄，这道确认就毫无意义。",
    "← 가게":
      "← 店铺",
    "「먼저 계산해 보기」로 몇 명에게 얼마가 가는지 확인한 뒤에만 보내기가 열립니다.":
      "只有先用“先试算”确认有多少人、各得多少之后，发送才会解锁。",
    "中文 (선택)":
      "中文（可选）",
    "日本語 (선택)":
      "日语（可选）",
    "가 생깁니다. 안 넣어도 가게는 보입니다.":
      "。不填也能显示店铺。",
    "가 이 프로그램을 만드는 곳으로 갑니다. 나머지 99%는 사장님 지갑으로 바로 들어옵니다.":
      "归开发本程序的一方。其余 99% 直接进入您的钱包。",
    "가 캐고 수익만 이 지갑으로 옵니다.":
      "负责挖矿，只有收益进入这个钱包。",
    "가게":
      "店铺",
    "가게 결제 · 벤딩머신 · 중고 물건 사기":
      "店铺收款 · 自动售货机 · 购买二手物品",
    "가게 등록":
      "注册店铺",
    "가게 만들기":
      "创建店铺",
    "가게 소개":
      "店铺简介",
    "가게 이름 (손님이 읽는 이름)":
      "店名（顾客看到的名称）",
    "가게 이름이 비어 있습니다":
      "店名是空的",
    "가게 정보":
      "店铺信息",
    "가게 정보 · 처음 한 번":
      "店铺信息 · 只需设置一次",
    "가게·브랜드 (루트)":
      "店铺 / 品牌（根）",
    "가게가 받은 총액입니다. 부가세 구분과 과세 여부는 사업자 유형에 따라 달라서 여기서 계산하지 않습니다 — 세무 담당자에게 이 파일을 그대로 주시면 됩니다.":
      "这是店铺收到的总额。增值税处理因经营主体类型而异，我们不在此计算 —— 把这个文件原样交给会计即可。",
    "가게부터 만들까요?":
      "先来创建您的店铺吧？",
    "가게에만 씁니다":
      "只用于店里",
    "가격":
      "价格",
    "가격 단위":
      "价格单位",
    "가끔 씁니다. 잘하는 곳이 위로 오는 게 유리합니다.":
      "偶尔使用。把能力强的排在上面更划算。",
    "가는 자리":
      "去向",
    "가볍게 시작합니다":
      "轻量启动",
    "가짜 공개 장부":
      "模拟链",
    "간판 사진":
      "门头照片",
    "강남 로스터리":
      "江南烘焙坊",
    "강남지점 · 2층 계산대":
      "江南分店 · 二楼收银台",
    "같은 와이파이 주문은 됩니다. 다만 가게 목록에는 안 뜹니다.":
      "同一 wifi 下点单仍可用。只是不会出现在店铺列表中。",
    "같이 보내는 것":
      "一并发送的内容",
    "개를 지키는 중":
      "个文件正在保存",
    "개발비 1%":
      "开发费 1%",
    "개발비 내기":
      "支付开发费",
    "거리와 길찾기":
      "距离和导航",
    "거절된 것":
      "被拒绝的",
    "건의 오류":
      "个错误",
    "검토":
      "核对",
    "검표 태블릿":
      "验票平板",
    "결제가 아닙니다.":
      "还不算付款。",
    "계산대 컴퓨터로는":
      "用收银电脑挖矿，",
    "계산대·주문만 돌리는 컴퓨터입니다. 장부를 전부 갖고 있어 가장 빠릅니다.":
      "只运行收银和点单的电脑。保存完整账本，速度最快。",
    "계산대에 남길 돈(RVN)":
      "留在收银台的金额（RVN）",
    "계산대에 하루치가 쌓입니다. 정해 둔 금액을 넘으면 남는 돈이 자동으로":
      "收银台会积累一天的营业款。超过您设定的金额后，多余的钱会自动转到",
    "고급 — 채굴 · AI 키 · 세부 설정":
      "高级 —— 挖矿 · AI 密钥 · 详细设置",
    "고유 여러 개":
      "多个唯一资产",
    "고유 자산":
      "唯一资产",
    "고유 자산은 하나뿐입니다. 수량은":
      "唯一资产只有一个。数量固定为",
    "고치기":
      "修改",
    "고치러 가기":
      "去处理",
    "공지":
      "公告",
    "공지 보내기":
      "发送公告",
    "구글·애플 지도에서 가게를 길게 눌러 좌표를 복사한 뒤 여기 붙이세요. 넣으면 손님 화면에":
      "在谷歌或苹果地图上长按您的店铺，复制坐标粘贴到这里。填入后顾客界面会出现",
    "굳은 명단":
      "已锁定的名单",
    "그건 종이(복구 카드)나 비밀번호 금고에 두세요.":
      "请把它们放在纸上（恢复卡）或密码保险库中。",
    "그냥 묻기":
      "随便问",
    "그동안 이 컴퓨터의 다른 프로그램도 지갑을 쓸 수 있습니다. 가게용 지갑은":
      "在此期间，本机的其他程序也能使用钱包。请让店铺钱包只存放",
    "그래도 소량이나마 레이븐에 기여하고 싶을 때 켜세요. 채굴기는 우리가 넣어 두지 않았습니다 — 백신이 채굴기를 악성코드로 잡는 일이 흔해서, 넣으면 앱 전체가 격리됩니다. 아래에서 받아":
      "如果您仍想为 Ravencoin 出一份力，可以开启。我们没有内置挖矿程序 —— 杀毒软件常把挖矿程序判定为恶意软件，内置会导致整个应用被隔离。请从下方下载并放入",
    "그래도 전부 보관하기":
      "仍然全部保存",
    "그만두기":
      "取消",
    "금고 주소 (이 컴퓨터가 아닌 지갑)":
      "金库地址（本机以外的钱包）",
    "금고 주소는 켤 때 고정됩니다.":
      "金库地址在开启时即被固定。",
    "금액":
      "金额",
    "기간":
      "期限",
    "기간권 (한달·정기)":
      "期限卡（按月·定期）",
    "기본값으로":
      "恢复默认",
    "기본값으로 되돌렸습니다.":
      "已恢复默认值。",
    "기본으로":
      "恢复默认",
    "꺼 둡니다":
      "保持关闭",
    "꺼두면 수량과 설정을":
      "关闭后，数量和设置将",
    "꺼짐":
      "已关闭",
    "끄기":
      "关闭",
    "끄려면 공개 장부를 처음부터 다시 받아야 합니다(몇 시간).":
      "若要关闭，需要从头重新下载整条链（数小时）。",
    "끄면 바깥 주소로는 손님 화면만 열립니다. 켜면 사장·직원 화면도 열립니다.":
      "关闭时，外部地址只能打开顾客界面。开启后，店主和员工界面也能打开。",
    "끄시면 열쇠 없이 바로 쓸 수 있지만, 그 USB 하나가 곧 지갑입니다.":
      "关闭后无需密钥即可直接使用，但那一支 U 盘就等于钱包本身。",
    "끊습니다":
      "断开",
    "끝 네 글자":
      "最后四位",
    "끝 네 글자를 일부러 가려 두었습니다":
      "我们特意隐藏了最后四位",
    "끝나는 날":
      "结束日期",
    "나머지는 전부 127.0.0.1 안에서 돕니다. 입력한 문장만 가고, 지갑·개인키·자산 목록은 보내지 않습니다.":
      "其余全部在 127.0.0.1 内运行。只发送您输入的语句，不发送钱包、私钥和资产清单。",
    "나에게는 안 보내기":
      "不发给我自己",
    "나중에 더 발행할 수 있게 (재발행 가능)":
      "允许日后追加发行（可再发行）",
    "남은 블록":
      "剩余区块",
    "남이 이 컴퓨터를 만져도 목적지를 바꿀 수 없고, 사장님 지갑으로 보내는 것만 할 수 있습니다. 주소를 바꾸려면 지갑 암호가 필요합니다.":
      "即使他人接触这台电脑也无法更改目的地，只能转到您的钱包。更改地址需要钱包密码。",
    "내 가게":
      "我的店",
    "오늘 가게":
      "今日店铺",
    "오늘 받은 금액":
      "今日收款",
    "판매 {0}건":
      "销售 {0} 笔",
    "안 본 새 주문 {0}건":
      "未查看的新订单 {0} 笔",
    "입금 대기 {0}건":
      "待付款 {0} 笔",
    "내 가게 열기":
      "打开我的店",
    "AI 켜짐":
      "AI 已开启",
    "AI 꺼짐":
      "AI 未开启",
    "라비 열기":
      "打开拉比",
    "공동구매 현황을 읽지 못했어요. 앱을 다시 켜 보세요.":
      "无法读取团购状态。请重新启动应用。",
    "공동구매":
      "团购",
    "받는 날":
      "取货日",
    "마감일":
      "截止日",
    "최소":
      "最少",
    "최대":
      "最多",
    "메뉴판에 품목을 먼저 올려 주세요.":
      "请先在菜单中添加商品。",
    "{0}: 받는 날과 마감일을 골라 주세요.":
      "{0}：请选择取货日和截止日。",
    "{0}: 마감일이 받는 날보다 늦어요.":
      "{0}：截止日晚于取货日。",
    "{0}: 최대 수량을 적어 주세요.":
      "{0}：请填写最大数量。",
    "저장하는 중…":
      "正在保存…",
    "저장했어요.":
      "已保存。",
    "모집 중":
      "募集中",
    "다 찼어요 · 대기 신청만 받아요":
      "已满 · 仅接受候补",
    "마감 · 성사":
      "已截止 · 成团",
    "마감 · 최소 수량 미달":
      "已截止 · 未达最少数量",
    "결제 차례":
      "轮到付款",
    "까지":
      " 前",
    "연락해 주세요":
      "请联系对方",
    "기다림":
      "等待中",
    "환불 미리보기":
      "预览退款",
    "송장번호":
      "运单号",
    "송장 넣기":
      "填写运单",
    "확정 {0} / 최대 {1} · 최소 {2}":
      "已确认 {0} / 最多 {1} · 最少 {2}",
    "환불 대기 (가게 사정)":
      "待退款（店铺原因）",
    "대기 신청":
      "候补登记",
    "결제한 주문 · 송장":
      "已付款订单 · 运单",
    "아직 공동구매 품목이 없어요. 아래에서 정해 주세요.":
      "还没有团购商品。请在下方设置。",
    "이 대기 신청을 취소할까요?":
      "要取消这条候补吗？",
    "공동구매 최소 수량 미달 환불":
      "团购未达最少数量退款",
    "보내기 확인 화면을 열었습니다 — {0} {1}, 누르는 것은 사장님입니다":
      "已打开转账确认页 — {0} {1}。由店主自己确认。",
    "보내기 준비를 못 했습니다 — 주소나 금액을 다시 확인해 주세요":
      "无法准备转账 — 请检查地址和金额。",
    "환불 창을 열었습니다 — {0} RVN, 돌려주기는 사장님이 누릅니다":
      "已打开退款页 — {0} RVN。由店主自己点击退款。",
    "환불 준비를 못 했습니다 — 환불 대기 목록에 없는 주문입니다":
      "无法准备退款 — 该订单不在待退款列表中。",
    "환불 대기(가게 사정) {0}건":
      "待退款（店铺原因）{0} 笔",
    "결제 차례를 알릴 분 {0}명":
      "需通知付款的 {0} 人",
    "송장 넣을 주문 {0}건":
      "需填运单的订单 {0} 笔",
    "수령일을 2026-11-05 모양으로 적어 주세요.":
      "请按 2026-11-05 格式填写取货日。",
    "마감일을 2026-10-25 모양으로 적어 주세요.":
      "请按 2026-10-25 格式填写截止日。",
    "마감일이 수령일보다 늦어요.":
      "截止日晚于取货日。",
    "공동구매는 최대 수량(남은 수량)을 적어야 해요.":
      "团购需要填写最大数量（库存）。",
    "메뉴판 품목에 받는 날·마감일·최소 수량을 붙이면 공동구매가 돼요. 최대 수량은 「남은 수량」이에요. 결제한 분부터 확정되고, 다 차면 손님은 대기 신청만 할 수 있어요. 결제한 예약은 손님이 취소할 수 없어요. 마감까지 최소 수량이 안 모이면 「환불 대기」에 떠요.":
      "给菜单商品加上取货日、截止日和最少数量即成为团购。最多数量就是库存。先付款先确认；满额后顾客只能登记候补。已付款的预约顾客不能取消。截止时未达最少数量的订单会显示在“待退款”中。",
    "공동구매로 팔 품목 정하기":
      "设置团购商品",
    "결제 차례를 기다려 주는 시간":
      "轮到付款后的等待时间",
    "시간":
      "小时",
    "저장하고 올리기":
      "保存并发布",
    "가게 결제·물건 결제 QR·중고 물건은 1%가 개발비입니다. 자산 거래(판매·맞교환·경매)는 고유 한 점(#)만 1%이고 수량형 자산은 0%입니다. 사람 사이 송금에는 개발비가 없습니다.":
      "店铺付款、商品和服务付款码及二手商品收取1%开发费。资产交易（出售、交换、拍卖）仅对唯一单件（#）资产收取1%，数量型资产为0%。向他人转账不收开发费。",
    "라비에게 시키세요":
      "交给拉比",
    "예: 수료증 120장 만들어 줘":
      "例如:制作120份证书",
    "AI 꺼짐 · 정해진 안내만":
      "AI 未开启 · 仅固定指引",
    "AI 키를 넣으면 라비가 자유롭게 답해요. 지금은 정해진 안내만 보여줘요.":
      "填入 AI 密钥后拉比可以自由回答。现在只显示固定说明。",
    "AI가 켜져 있어요. 궁금한 것을 물어보세요.":
      "AI 已开启。有疑问尽管提问。",
    "매출 화면에서 확인":
      "请在销售页面确认",
    "어두운 화면으로":
      "切换到深色",
    "밝은 화면으로":
      "切换到浅色",
    "더 보기, 안 본 소식 있음":
      "更多，有未查看的更新",
    "더 보기":
      "更多",
    "내 소개":
      "我的介绍",
    "손님이 보는 얼굴입니다. 「이야기」의 내 이름과 다른 자리입니다 — 개인 대화와 섞이지 않습니다.":
      "这是客人看到的面孔。与「对话」里的名字不是同一处——私人聊天和艺人身份分开。",
    "PLAYX 주인이 올린 소개입니다":
      "由 PLAYX 主人发布的介绍",
    "이 소개 올리기":
      "发布这份介绍",
    "사진 고르기":
      "选择照片",
    "링크 (없어도 됩니다)":
      "链接（可不填）",
    "손님에게 보내기":
      "发给客人",
    "팔로우 토큰":
      "关注代币",
    "확인하는 중…":
      "正在确认…",
    "올리는 중…":
      "正在发布…",
    "손님에게 보일 얼굴을 아직 안 올렸습니다":
      "尚未发布给客人看的面孔",
    "사진을 올렸습니다. 아래 단추를 눌러야 소개가 바뀝니다.":
      "照片已上传。按下下方按钮后介绍才会更改。",
    "올렸습니다. 손님이 이 얼굴·이름으로 봅니다.":
      "已发布。客人将看到这张面孔和这个名字。",
    "이름을 비웠습니다. 손님은 자산 이름으로 봅니다.":
      "已清空名字。客人将看到资产名称。",
    "사진이 너무 큽니다. 8MB 아래로 골라 주세요.":
      "照片太大。请选择 8MB 以下的图片。",
    "손님 주소를 받아 붙여넣고 보냅니다. 가게에서 계산할 때 저절로 따라가지 않습니다 — 모르게 받으면 그게 뭔지 모릅니다.":
      "粘贴客人地址后发送。不会在店内结账时自动附上——不知情地收到，就不知道那是什么。",
    "내 주소 채우기":
      "填入我的地址",
    "내가 만든 것":
      "我创建的",
    "내가 만든 자산의 파일입니다":
      "这是您创建的资产的文件",
    "내놓은 자산":
      "已上架的资产",
    "내용":
      "内容",
    "내일 이맘때":
      "明天此时",
    "넘어가는 순서 바꾸기":
      "调整回退顺序",
    "노드":
      "节点",
    "노드 RPC":
      "节点 RPC",
    "노드 꺼짐":
      "节点已关闭",
    "노드 따라잡는 중":
      "节点正在同步",
    "노드 켜짐":
      "节点已开启",
    "노드·IPFS 파일창고·지갑·계산대를 한 프로그램에서 씁니다.":
      "节点、IPFS、钱包、收银台，一个程序全包。",
    "노드가 꺼져 있어요":
      "节点已关闭",
    "노드가 꺼져 있어요.":
      "节点已关闭。",
    "노드가 바로 꺼집니다.":
      "节点会立即关闭。",
    "노드가 켜져 있는지 보시고, 잠시 뒤에 다시 눌러 주세요.":
      "请确认节点已启动，稍后再点一次。",
    "서버끼리 대화":
      "服务器间对话",
    "노드만 켭니다. 앱까지 저절로 켜지면 아무도 없는 방에서 지갑이 열립니다.":
      "只启动节点。若连应用也自动启动，就会在无人的房间里打开钱包。",
    "누구에게":
      "转给谁",
    "눌러서 보기":
      "点击查看",
    "다 됐습니다":
      "已完成",
    "다른 일도 합니다":
      "还做别的事",
    "다른 주소로 보내기 (비우면 기본 주소)":
      "发送到其他地址（留空则用默认）",
    "다른 지갑":
      "另一个钱包",
    "다른 폴더 고르기…":
      "选择其他文件夹…",
    "다른 회사 · 내 컴퓨터의 AI":
      "其他厂商 · 本机 AI",
    "다시 감추기":
      "重新隐藏",
    "다시 열기":
      "重新营业",
    "다시 열었습니다.":
      "已重新营业。",
    "다시 엽니다":
      "重新开门",
    "다시 읽어오기":
      "重新读取",
    "다시 켤 때까지 가게가 멈춥니다. 영업 중에는 누르지 마세요.":
      "在重新启动之前店铺会停摆。营业期间请勿点击。",
    "다시 확인":
      "重新检查",
    "다운로드 폴더":
      "下载文件夹",
    "다음":
      "下一步",
    "단말기 임대료도 정산 대기도 없습니다.":
      "没有终端租金，也不必等待结算。",
    "단어를 꺼내는 동안 이 컴퓨터에 임시 파일이 잠깐 생겼다가 지워집니다. SSD에서는 지운 흔적이 완전히 사라지지 않을 수 있습니다.":
      "提取单词时，本机会短暂生成一个临时文件随后删除。在固态硬盘上，删除痕迹可能无法完全消失。",
    "단위":
      "单位",
    "단추가 여덟 개까지입니다. 하나 지우고 다시 말씀해 주세요.":
      "最多八个按钮。请先删掉一个再告诉我。",
    "닫기":
      "关闭",
    "닫기 (Esc)":
      "关闭（Esc）",
    "달러 ($)":
      "美元（$）",
    "담아 따로 두십시오.":
      "，并单独存放。",
    "답에 따라 이 프로그램이 컴퓨터를 얼마나 쓸지 정해집니다. 나머지는 알아서 맞춥니다.":
      "您的回答决定本程序占用多少资源。其余的我们会自动调整。",
    "대신":
      "但是",
    "대화방 이름 (상대와 미리 정한 것)":
      "房间名称（与对方事先约定）",
    "더 찍기":
      "再铸造",
    "덮어씁니다":
      "覆盖",
    "돈 받을 주소":
      "收款地址",
    "돈·발행·설정 전부":
      "资金、发行、全部设置",
    "돕니다.":
      "运行。",
    "되돌리는 중…":
      "正在还原…",
    "되돌릴 백업을 고르세요":
      "请选择要还原的备份",
    "되돌릴까요?":
      "要还原吗？",
    "되돌립니다":
      "还原",
    "되읽기":
      "重新读取",
    "두 곳에 묻기":
      "问两家",
    "두 노드가 같은 지갑을 쓰면 같은 주소를 두 번 나눠 주고 돈을 잃습니다. 원래 컴퓨터가":
      "两个节点使用同一个钱包会把同一地址派发两次，从而丢钱。只有当原电脑",
    "뒤로":
      "返回",
    "드나든 기록":
      "进出记录",
    "들어감":
      "已包含",
    "들어오고 나간 것":
      "进出明细",
    "들어온 수익":
      "已到账收益",
    "들어온 주문":
      "收到的订单",
    "등록하면":
      "注册后",
    "디스크 45 GB → 5 GB, 메모리와 연결도 줄입니다.":
      "磁盘 45 GB → 5 GB，内存和连接数也一并减少。",
    "따라잡음":
      "已同步",
    "따로 있는 GPU 기계":
      "另外一台 GPU 机器",
    "라비":
      "Ravi",
    "라비가 틀리게 답해요":
      "Ravi 回答有误",
    "라비를 깨웁니다":
      "唤醒 Ravi",
    "라비에게 묻기":
      "问 Ravi",
    "레이븐 코어와 같은 주소록":
      "与 Ravencoin Core 是同一个地址簿",
    "레이븐코인으로 받으면 뭐가 좋아?":
      "用 Ravencoin 收款有什么好处？",
    "로 고정됩니다.":
      "。",
    "루트 자산":
      "根资产",
    "를 적어 주세요. 앞부분이 화면과 같은지도 눈으로 맞춰 보세요.":
      "。也请用眼睛核对开头部分是否与屏幕一致。",
    "를 한 번만 넣어 주세요.":
      "填入一次即可。",
    "만드는 것":
      "将要创建的",
    "만드는 중…":
      "创建中…",
    "만들고 · 되돌리기":
      "创建 · 还原",
    "말로 불러 주세요":
      "口述给我即可",
    "말로 알려주면 화면을 채웁니다":
      "告诉我，我来填写界面",
    "맞추는 중…":
      "匹配中…",
    "매장 밖에서도 주문·판매 링크가 열립니다. Cloudflare를 지나갑니다.":
      "店外也能打开下单和售卖链接。流量经过 Cloudflare。",
    "매장·포장":
      "堂食 · 外带",
    "매출 · 장부":
      "营业额 · 账本",
    "먼저 계산해 보기":
      "先试算",
    "먼저 연습해 보기":
      "先练习一次",
    "먼저 예약합니다":
      "先做预约",
    "먼저 이름을 정해 주세요.":
      "请先确定名称。",
    "메뉴 넣기":
      "添加菜品",
    "메뉴 넣을게요. 제가 부르는 대로 메뉴판에 넣어 주세요:":
      "我来添加菜品。按我念的加到菜单里：",
    "메뉴 지우기를 그만두었습니다":
      "已取消清空菜单",
    "메뉴가 하나도 없습니다":
      "一个菜品都没有",
    "메뉴판":
      "菜单",
    "메뉴판 올리기":
      "发布菜单",
    "메모":
      "备注",
    "모델":
      "模型",
    "모든 폰을 끊을까요?":
      "要断开所有手机吗？",
    "무엇에 쓰실 것인지 한 줄만 더 적어 주세요.":
      "请再写一行说明用途。",
    "무엇으로 줄까요":
      "用什么发放",
    "무엇을":
      "转什么",
    "무엇을 만들고 싶으신지 말로 적어 보세요":
      "请用文字描述您想创建什么",
    "무엇을 만들고 싶으신지 한 줄만 적어 주세요.":
      "请用一行写下您想创建什么。",
    "무엇을 만들까요":
      "要创建什么",
    "무엇을 할까요? 아래를 누르거나, 그냥 말씀하세요.":
      "要做什么？点下面的按钮，或者直接说给我听。",
    "무엇이 달라지나요":
      "有什么区别",
    "무엇이 잘못됐나요?":
      "出了什么问题？",
    "무엇이든 물어봅니다. 화면은 안 건드립니다":
      "什么都可以问。不会改动界面",
    "문":
      "门",
    "문 설정":
      "门禁设置",
    "문 앞에 두는 화면":
      "放在门口的界面",
    "문 저장":
      "保存门禁",
    "문제 알리기":
      "报告问题",
    "문제 알리기 창을 열었습니다":
      "已打开报告问题的窗口",
    "물어보기":
      "问问看",
    "뭐든 물어보세요":
      "什么都可以问",
    "바깥에서 계산대까지 열기":
      "从外部也能打开收银台",
    "바깥에서도 열리게":
      "让外部也能访问",
    "바꾸기는 실패해도 지금 암호가 그대로 남고, 노드도 꺼지지 않습니다.":
      "即使更改失败，当前密码仍然有效，节点也不会关闭。",
    "바꿀 수 없습니다.":
      "无法更改。",
    "밖에서 주문하러 올 주소":
      "店外顾客下单的网址",
    "받기":
      "收款",
    "받는 분이 알려 준 원본":
      "收款方给您的原始信息",
    "받는 주소":
      "收款地址",
    "받는 중…":
      "接收中…",
    "받은 것":
      "收到的",
    "받은 공지":
      "收到的公告",
    "받은 금액":
      "收到的金额",
    "받을 주소 만들기":
      "创建收款地址",
    "받을 주소록":
      "收款地址簿",
    "발행 중…":
      "发行中…",
    "배달":
      "配送",
    "배당":
      "分红",
    "백업 둘 곳":
      "备份存放位置",
    "백업 만들기":
      "创建备份",
    "백업본을 다른 컴퓨터에서 동시에 켜지 마세요.":
      "请勿在另一台电脑上同时运行备份副本。",
    "백업에서 되돌리기":
      "从备份还原",
    "번 돈 금고로 옮기기":
      "把收入转入金库",
    "번호 · 시각":
      "编号 · 时间",
    "보내기":
      "转出",
    "보내기 전 확인":
      "转出前确认",
    "보내기가 안 돼요":
      "无法转出",
    "보내는 중…":
      "发送中…",
    "보내려면 그때 암호를 묻습니다":
      "转出时会询问密码",
    "보낸 것은 되돌릴 수 없습니다.":
      "已发送的无法收回。",
    "보낸 공지는":
      "已发送的公告",
    "보낸 사람이 같은 돈을 다시 쓸 수 있습니다. 커피 한 잔은 1확인, 값비싼 물건은 더 기다리십시오.":
      "付款方仍可能把同一笔钱再花一次。一杯咖啡等 1 个确认即可，贵重物品请多等。",
    "보낸 주소":
      "付款地址",
    "보낼 때마다 네트워크 수수료가 듭니다. 답장은 오지 않습니다 — 이건 방송입니다.":
      "每次发送都要付网络手续费。不会有回复 —— 这是广播。",
    "보낼 자산":
      "要转出的资产",
    "보냈습니다. 고맙습니다.":
      "已发送。谢谢您。",
    "보유자 전원에게":
      "发给所有持有者",
    "보존 중…":
      "保存中…",
    "보존을 해제할까요?":
      "要取消保存吗？",
    "보존하지 못했습니다":
      "保存失败",
    "보존할 항목 없음":
      "没有需要保存的项目",
    "보통 내가 가진 몫은 빼고 나눕니다.":
      "通常会扣除您自己持有的份额再分配。",
    "복구 단어":
      "恢复单词",
    "복구 단어 12개는 어느 경우에도 클라우드에 올라가지 않습니다.":
      "12 个恢复单词在任何情况下都不会上传到云端。",
    "복구 단어 보기":
      "查看恢复单词",
    "복구 카드 인쇄":
      "打印恢复卡",
    "복사":
      "复制",
    "복사가 안 됩니다":
      "无法复制",
    "복사해서 위 칸에 붙여넣으세요.":
      "请复制后粘贴到上面的框中。",
    "복사했습니다":
      "已复制",
    "불러오기":
      "加载",
    "불러오는 중…":
      "加载中…",
    "붙는 곳":
      "收取范围",
    "붙어 있는 클라우드나 외장 디스크가 없습니다.":
      "没有已连接的云盘或外置硬盘。",
    "브라우저를 열지 못했습니다":
      "无法打开浏览器",
    "브랜드 아래 상품 (하위)":
      "品牌下的商品（子资产）",
    "블록":
      "个区块",
    "공개 장부":
      "公开账本",
    "비우면 수량 × 10":
      "留空则为数量 × 10",
    "비워 두면 가게 목록에 이름만 보이고":
      "留空的话，店铺列表中只显示名称，",
    "비워 두면 그 요일은 쉬는 날입니다. 닫는 시각이 여는 시각보다 이르면":
      "留空表示当天休息。若关门时间早于开门时间，则视为",
    "비워 두면 나에게도 보냅니다":
      "留空则也发给自己",
    "사용 가능":
      "可用",
    "사장님만":
      "仅限店主",
    "사장님을 도울 때":
      "协助店主时",
    "사진 올리기":
      "上传照片",
    "사진 저장":
      "照片存储",
    "사진 찍지 마세요. 메모 앱에 적지 마세요. 남에게 보여주지 마세요.":
      "不要拍照。不要写进备忘录。不要给任何人看。",
    "상담 내용, 주의사항":
      "咨询内容、注意事项",
    "상대가 켜져 있어야":
      "对方必须开着机",
    "상태":
      "状态",
    "새 버전 확인":
      "检查新版本",
    "새 암호 (10자 이상)":
      "新密码（10个字符以上）",
    "새 암호를 잊으면 돈과 자산은 영원히 사라집니다.":
      "若忘记新密码，您的资金和资产将永久消失。",
    "새 이름을 공개 장부에 새깁니다. RVN이 소각됩니다.":
      "将新名称刻入公开账本上。会销毁 RVN。",
    "새 자산 만들기":
      "创建新资产",
    "새 주소에 붙일 이름":
      "为新地址取的名称",
    "새로고침":
      "刷新",
    "샘플 넣기":
      "填入示例",
    "샘플 사진 (IPFS 파일창고에 올라가 있습니다)":
      "示例照片（已在 IPFS 上）",
    "생각하는 중…":
      "思考中…",
    "서로 다른 AI 두 곳에 같은 것을 묻습니다":
      "向两个不同的 AI 问同一个问题",
    "서버 없이 두 컴퓨터가 직접 주고받습니다. 수수료도 없습니다.":
      "两台电脑不经服务器直接交换。也没有手续费。",
    "서울 강남구":
      "首尔江南区",
    "석 달":
      "3个月",
    "설정에서":
      "在设置中",
    "설정에서 AI 열쇠를 넣으시면 라비가 골라 드립니다.":
      "在设置中填入 AI 密钥，Ravi 就会替您挑选。",
    "설정에서 API 키를 넣으면 켜집니다":
      "在设置中填入 API 密钥后即可启用",
    "설치 중…":
      "安装中…",
    "세대":
      "代数",
    "세부 설정":
      "详细设置",
    "셸리 스위치를 같은 공유기에 붙이고 셸리 앱에서 IP를 확인해 여기 적으세요. 열림 시간이 지나면":
      "请将 Shelly 开关连接到同一路由器，在 Shelly 应用中查看 IP 并填在这里。开门时间结束后，",
    "셸리 아이디 · 비밀번호":
      "Shelly 账号 · 密码",
    "셸리 주소":
      "Shelly 地址",
    "셸리에 걸어 둔 비밀번호":
      "在 Shelly 上设置的密码",
    "소개":
      "简介",
    "소비전력 (W)":
      "功耗（W）",
    "소수점 자리":
      "小数位数",
    "손님":
      "顾客",
    "손님 QR":
      "顾客二维码",
    "손님 질문에 답할 때":
      "回答顾客提问时",
    "손님 폰 서버를 켜지 못했습니다.":
      "无法启动顾客手机服务。",
    "손님 폰으로 받기":
      "用顾客手机接单",
    "손님 화면 맨 위가 빈 채로 뜹니다.":
      "顾客界面顶部会是空白。",
    "손님 화면 보기":
      "查看顾客界面",
    "손님 화면에 보일 가게 소개를 써 주세요. 제 가게는":
      "请写一段顾客能看到的店铺简介。我的店是",
    "손님에게 보일 글":
      "给顾客看的文案",
    "손님에게 보일 한마디 — 예: 재료가 떨어졌습니다":
      "给顾客看的一句话 —— 例：原料用完了",
    "손님에게 안 보입니다":
      "顾客将看不到",
    "손님이 QR 을 찍어도 시킬 것이 없습니다.":
      "即使顾客扫码，也没有可点的东西。",
    "손님이 QR을 찍어 주문합니다. 같은 wifi 안에서 됩니다.":
      "顾客扫码下单。在同一 wifi 内即可使用。",
    "손님이 걸 수 있는 번호":
      "顾客可以拨打的号码",
    "손님이 낸 돈의":
      "顾客支付金额的",
    "손님이 더 내는 것이 아니라":
      "并不是让顾客多付",
    "손님이 시킨 것":
      "顾客点的东西",
    "손님이 주문할 수 있어요":
      "顾客可以下单",
    "손님이 찾아올 수 있게 쓰세요":
      "写清楚，方便顾客找到",
    "수량":
      "数量",
    "수익 계산 · 켜고 끄기":
      "收益测算 · 启停",
    "쉬는 날":
      "休息日",
    "쉬운 설정":
      "简易设置",
    "스위치가 스스로 닫습니다":
      "开关会自动关闭",
    "스위치가 이 값들을 대신 정합니다. 직접 만지실 때만 여세요.":
      "上面的开关会替您设定这些值。只有需要亲自调整时才展开。",
    "시세를 못 가져왔습니다":
      "无法获取汇率",
    "시작일":
      "开始日期",
    "시험용 가게 만들기":
      "创建测试店铺",
    "시험용 지우기":
      "删除测试数据",
    "쓰세요.":
      "才可使用。",
    "쓰시는 대로 저장합니다. 나라마다 주소 모양이 달라서 쪼개지 않습니다.":
      "按您书写的原样保存。各国地址格式不同，我们不做拆分。",
    "아래 문장을 그대로 입력하세요.":
      "请原样输入下面这句话。",
    "아래 버튼으로 만듭니다":
      "用下面的按钮创建",
    "아래 셋에는 열쇠가 들어 있습니다. 붙이지 말고, 찍을 때만 보여 주세요.":
      "下面三个含有密钥。请不要张贴，只在扫描时出示。",
    "아래 아이콘은 지금 바로 됩니다. 말로 시키시려면":
      "下面的图标现在就能用。若要用语言指挥我，请在",
    "아무것도 안 고르면 바탕화면에 만듭니다.":
      "如果什么都不选，就创建在桌面上。",
    "아이스 아메리카노":
      "冰美式",
    "내 잔액 얼마야? · 노래 팔고 싶어 · 게임 찾아줘":
      "余额多少？ · 我想卖歌 · 找个游戏",
    "아직 안 된 것":
      "尚未完成",
    "아직 안 된 것이 있습니다":
      "还有些事没准备好",
    "아직 없습니다":
      "还没有",
    "아직 정해지지 않았습니다":
      "尚未确定",
    "안 건드리면 지금 그대로":
      "不动它就保持现状",
    "안 걷습니다":
      "不收取",
    "안 내기":
      "不支付",
    "안 붙는 곳":
      "不收取的范围",
    "안 함":
      "不包含",
    "안녕하세요, 라비입니다.":
      "您好，我是 Ravi。",
    "알겠습니다":
      "知道了",
    "암호 걸기":
      "设置密码",
    "암호 바꾸기":
      "更改密码",
    "암호 없음":
      "无密码",
    "암호는":
      "密码",
    "암호를 걸면":
      "设置密码后，",
    "암호를 잊으면 되돌릴 수 없다":
      "忘记密码就无法还原",
    "약 47 GB":
      "约 47 GB",
    "약 6 GB":
      "约 6 GB",
    "어느 자산 보유자에게":
      "发给哪个资产的持有者",
    "어느 화면인지·무슨 오류가 났는지는 제가 알아서 같이 보냅니다. 겪으신 것만 적어 주세요.":
      "我会一并发送您所在的界面和发生的错误。您只需写下遇到的情况。",
    "어디":
      "位置",
    "어떤 자산의 보유자":
      "哪个资产的持有者",
    "언제 명단을 굳힐까요":
      "何时锁定名单",
    "얼마":
      "多少",
    "없어도 등록됩니다":
      "没有也可以注册",
    "에 두시면 찾아서 씁니다.":
      "，我们会找到并使用。",
    "에 있습니다. 아무도 갖고 있지 않으면 찾을 수 없게 됩니다 — 이 컴퓨터가 켜져 있으면 이 컴퓨터가 갖고 있습니다.":
      "中。如果没人保存，就再也找不到 —— 只要这台电脑开着，它就替您保存。",
    "엑셀 파일로 내보내기":
      "导出为表格文件",
    "여기서 시작합니다":
      "从这里开始",
    "여는 시각과 닫는 시각을 둘 다 넣으셔야 나머지 요일에 옮길 수 있습니다.":
      "需要同时填写开门和关门时间，才能复制到其他日子。",
    "여는 중…":
      "正在打开…",
    "연결과 뒷일을 줄입니다":
      "减少连接和后台工作",
    "연결만 확인":
      "仅测试连接",
    "연습 시작":
      "开始练习",
    "연습용 돈을 만드는 중…":
      "正在生成练习用资金…",
    "연습용 공개 장부를 켜는 중…":
      "正在启动练习链…",
    "열려 있음":
      "已开启",
    "열린 것과":
      "已开的和",
    "열림 시간(초)":
      "开门时长（秒）",
    "열쇠 보기":
      "查看密钥",
    "영업 중":
      "营业中",
    "영업시간":
      "营业时间",
    "영업하는 것으로 봅니다 — 밤 6시 열고 새벽 2시 닫기.":
      "继续营业 —— 晚上6点开门，凌晨2点关门。",
    "영원히":
      "永远",
    "예: 강남에서 원두 직접 볶는 작은 카페, 포장만":
      "例：江南一家自己烘豆的小咖啡馆，只做外带",
    "예: 보내기를 눌렀는데 아무 일도 없어요":
      "例：点了转出但没有任何反应",
    "예: 아메리카노 4500, 카페라떼 5000, 치즈케이크 6500":
      "例：美式4500，拿铁5000，芝士蛋糕6500",
    "예: 우리 헬스장 3개월 회원권을 30명한테 주고 싶어요":
      "例：我想给 30 个人发健身房三个月会员卡",
    "예약":
      "预约",
    "오늘":
      "今天",
    "오늘 얼마":
      "今天赚了多少",
    "오늘 팔 것만":
      "今天要卖的部分",
    "오래 걸립니다":
      "这需要一些时间",
    "오래된 컴퓨터":
      "旧电脑",
    "오래된 컴퓨터로 아끼기":
      "在旧电脑上节省资源",
    "오류 없음":
      "没有错误",
    "올린 파일은 이 컴퓨터가 보존합니다.":
      "上传的文件由这台电脑保存。",
    "완전히 죽었을 때만":
      "彻底报废时",
    "원 (₩)":
      "韩元（₩）",
    "원두 20kg 다음 주에 가능할까요?":
      "下周能供 20 公斤咖啡豆吗？",
    "원두를 직접 볶는 작은 카페":
      "一家自己烘豆的小咖啡馆",
    "원두를 직접 볶는 작은 카페입니다":
      "一家自己烘豆的小咖啡馆",
    "원래대로":
      "还原",
    "원본의 끝 4자리":
      "原始信息的最后4位",
    "월요일 시간을 나머지 요일에도":
      "把周一的时间套用到其他日子",
    "월요일부터 채워 주세요":
      "请先填好周一",
    "위에 있는 곳부터 씁니다. 막히거나 실패하면 아래로 넘어갑니다.":
      "从最上面的开始使用。若受阻或失败则往下切换。",
    "위에 적힌 이름을 직접 입력":
      "请输入上面写的名称",
    "위의":
      "上面的",
    "으로 갑니다. 컴퓨터를 잃어버려도 거기 있는 돈은 무사합니다.":
      "。即使电脑丢失，那里的钱也安然无恙。",
    "을 같이 남깁니다 — \"왜 안 열렸지\"가 카운터에서 제일 자주 나오는 질문입니다.":
      "都会记录 —— “为什么没开”是柜台最常被问到的问题。",
    "을 해야 고쳐집니다 — 빠른 터널 주소는 켤 때마다 바뀌니 임시로만 쓰세요.":
      "才能修改 —— 快速隧道地址每次启动都会变，请仅作临时使用。",
    "이 가격에 내놓기":
      "以此价格上架",
    "이 금액(RVN)을 넘으면":
      "超过此金额（RVN）时",
    "이 기능만 이 컴퓨터 밖으로 나갑니다.":
      "只有这项功能会离开这台电脑。",
    "이 노드":
      "本节点",
    "이 단어를 아는 사람은 지갑 전부를 가져갈 수 있습니다.":
      "知道这些单词的人可以拿走整个钱包。",
    "이 목록은":
      "这个列表",
    "이 암호를 잊으면 돈과 자산은 영원히 사라집니다.":
      "若忘记此密码，您的资金和资产将永久消失。",
    "이 앱과 레이븐 코어는 같은 지갑을 씁니다. 동시에 열 수 없습니다.":
      "本应用与 Ravencoin Core 使用同一个钱包，不能同时打开。",
    "이 앱도, 레이븐코인도, 누구도 되돌릴 수 없습니다. 복구 방법이 없습니다.":
      "本应用、Ravencoin、任何人都无法还原。没有恢复办法。",
    "이 이름으로 해 보기":
      "用这个名称试试",
    "이 이름은 공개 장부에 영구히 남고 누구도 다시 쓸 수 없습니다. 그대로 다시 입력하세요.":
      "这个名称将永久留在公开账本上，任何人都无法再用。请原样再输入一次。",
    "이 이름을 아는 사람은 누구나 들을 수 있습니다. 비밀 대화가 아닙니다.":
      "任何知道这个名称的人都能收听。这不是私密对话。",
    "이 자물쇠의 열쇠":
      "这把锁的钥匙",
    "이 주소는 내 지갑입니다.":
      "这个地址是您自己的钱包。",
    "내 지갑끼리 옮기기예요. 돈은 그대로이고 수수료만 나가요.":
      "这是在您自己的地址之间转移。资金不变,只扣手续费。",
    "이 주소는 공개 장부에 올라가므로, 바뀌면":
      "该地址会上链，因此一旦变更就需要",
    "이 주소로 갑니다":
      "转到此地址",
    "이 지갑의 주소만 씁니다. 직접 입력하지 않는 이유는, 잘못 붙여넣으면 매출이 남에게 갑니다.":
      "只使用本钱包的地址。不让手动输入，是因为粘贴错误会把营业款转给别人。",
    "이 컴퓨터":
      "这台电脑",
    "이 컴퓨터 → AI 열쇠":
      "这台电脑 → AI 密钥",
    "이 컴퓨터 안의 사본은 잠그지 않습니다 — 여기 있는 사람은 이미 지갑을 가졌으므로 잠가도 얻는 것이 없습니다.":
      "本机内的副本不加锁 —— 能接触到这里的人已经拥有钱包，加锁没有意义。",
    "이 컴퓨터, 가게에만 쓰시나요?":
      "这台电脑只用于店里吗？",
    "이 컴퓨터가 아닌 곳에 두세요.":
      "放在这台电脑之外的地方。",
    "이 컴퓨터로 캐지 않습니다.":
      "这台电脑不挖矿。",
    "이 컴퓨터로도 캐기":
      "也用这台电脑挖矿",
    "이 컴퓨터를 보고 제가 정해 드릴게요.":
      "我看看这台电脑，替您决定。",
    "이 컴퓨터를 쓸 수 있는 사람은 지갑도 쓸 수 있습니다":
      "能使用这台电脑的人也能使用钱包",
    "이 컴퓨터에 맞게 살펴보는 중…":
      "正在检查这台电脑的配置…",
    "이 컴퓨터에 보존":
      "保存在这台电脑上",
    "이 컴퓨터에만":
      "只保存在这台电脑上",
    "이 컴퓨터에서 사본이 사라집니다. 다른 곳에 사본이 없으면 되찾을 수 없습니다.":
      "本机上的副本将消失。若别处没有副本，就无法找回。",
    "이 컴퓨터에서 열지 못했습니다":
      "无法在这台电脑上打开",
    "이 컴퓨터의 파일 창고에서만 찾습니다. 내가 가진 자산 목록을 바깥으로 보내지 않습니다.":
      "只在这台电脑的文件仓库中查找。不会把您的资产清单发送到外部。",
    "이것 없이는 클라우드 사본을 못 엽니다.":
      "没有它就打不开云端副本。",
    "이대로 시작하기":
      "就这样开始",
    "이대로 켜기":
      "按此设置启动",
    "이라 돈이 안 나가고, 마음에 안 들면 지우고 다시 하시면 됩니다.":
      "，所以不会花钱，不满意就删掉重来。",
    "이름":
      "姓名",
    "이름 (지점명)":
      "名称（分店名）",
    "이름 · 사진 · 주소 · 영업시간 · 등록":
      "名称 · 照片 · 地址 · 营业时间 · 注册",
    "이름 하나면 시작됩니다. 나머지는 나중에 채우셔도 됩니다.":
      "有一个名字就能开始。其余的可以以后再填。",
    "이름·전화 뒷자리·회원번호 아무거나 치면 됩니다.":
      "输入姓名、手机尾号或会员编号，任意一种都可以。",
    "이름이 공개 장부에 영구히 남고 RVN이 소각됩니다. 이름을 그대로 입력하세요.":
      "名称会永久留在公开账本上，并销毁 RVN。请原样输入名称。",
    "이미 들어 있는 것이 있습니다":
      "里面已经有内容了",
    "이미 만들어진 잠긴 백업은 그대로 남습니다.":
      "已经生成的加锁备份会原样保留。",
    "이번 주 휴무 안내":
      "本周休息通知",
    "읽기 전용":
      "只读",
    "읽는 중…":
      "读取中…",
    "입니다. 여기서 붙인 이름이 코어에도 보이고, 코어에서 붙인 이름이 여기 보입니다.":
      "。您在这里取的名称会显示在 Core 中，在 Core 中取的名称也会显示在这里。",
    "자격 배지":
      "资格徽章",
    "자격 증명":
      "资格证明",
    "자동 발송 켜기":
      "开启自动发货",
    "자동 확인 (30초)":
      "自动检查（30秒）",
    "자산":
      "资产",
    "자산 만들기":
      "创建资产",
    "자산 보내기":
      "转出资产",
    "자산 이름":
      "资产名称",
    "자산에 붙은 그림·음악은 공개 장부가 아니라":
      "资产附带的图片和音乐不在公开账本上，而在",
    "자산을 가진 사람 전원에게 갑니다. 답장은 받을 수 없습니다.":
      "会发给所有持有该资产的人。无法收到回复。",
    "자산을 가진 사람들에게 나눠 줍니다. 회원권·조합원 토큰에 씁니다.":
      "分发给持有该资产的所有人。用于会员卡和合作社代币。",
    "자산을 발행하려면 지갑을 열어야 합니다.":
      "发行资产需要先解锁钱包。",
    "자산을 불러오는 중…":
      "正在加载资产…",
    "자산을 하나 만들려고 합니다. 무엇을 물어봐야 하는지부터 알려 주세요.":
      "我想创建一个资产。先告诉我应该问些什么。",
    "자정 넘겨 영업":
      "跨夜营业",
    "자정을 넘겨":
      "跨过午夜",
    "잠겨 있을 때만":
      "只在锁定时",
    "잠금":
      "锁定",
    "장비 이름":
      "设备名称",
    "재발행 가능":
      "可再发行",
    "재발행(RVN 소각)":
      "重新发行（销毁 RVN）",
    "재발행을 껐으므로 수량과 파일을 영원히 못 바꿉니다":
      "已关闭再发行，数量和文件将永远无法更改",
    "저장":
      "保存",
    "저장 중…":
      "保存中…",
    "저장됩니다 — 공개 장부에 올리면 지울 수 없고, 누구나 회원 명단과 계약 종료일을 볼 수 있게 됩니다.":
      "—— 一旦上链就无法删除，任何人都能看到您的会员名单和合约到期日。",
    "저장하고 다시 켜기 안내":
      "保存并重启说明",
    "저장했습니다":
      "已保存",
    "저장했습니다.":
      "已保存。",
    "전기값이 더 나갈 수 있습니다.":
      "电费可能高于收益。",
    "전기요금 (원/kWh)":
      "电价（韩元/kWh）",
    "전부 이 컴퓨터에 둡니다":
      "全部保存在这台电脑上",
    "전원이 돌아오면 노드가 저절로 켜집니다. 앱은 켜지지 않습니다.":
      "来电后节点会自动启动。应用不会启动。",
    "전체":
      "全部",
    "전체 명단":
      "全部名单",
    "전체 얼마":
      "总金额",
    "전화":
      "电话",
    "정문":
      "正门",
    "정전 뒤 자동으로 켜기":
      "断电后自动启动",
    "제 일도 하는 컴퓨터입니다. 꼭 필요한 만큼만 쓰게 합니다.":
      "您也用来办公的电脑。只占用必要的资源。",
    "제가 정해 드려요":
      "我来替您决定",
    "제목":
      "标题",
    "제한 자산":
      "受限资产",
    "종류":
      "类型",
    "종이에 적어":
      "写在纸上，",
    "종이에 적어 12단어와 같이 보관하세요.":
      "请写在纸上，与 12 个单词一起保管。",
    "좌표 (선택)":
      "坐标（可选）",
    "주문 버튼이 안 생깁니다.":
      "不会出现下单按钮。",
    "주문·계산이 안 돼요":
      "无法下单或结账",
    "주문·회원확인만":
      "仅点单和会员核验",
    "주문마다 자동으로 만들어지는 주소는 목록에 넣지 않습니다 — 하루 장사하면 수십 줄이 되어 직접 붙인 이름이 묻힙니다.":
      "每笔订单自动生成的地址不会进入此列表 —— 做一天生意就会有几十行，把您自己取的名称淹没。",
    "주문마다 주소가 따로 생깁니다. 그 주소로 들어온 돈만 그 주문의 결제입니다.":
      "每笔订单都有独立地址。只有到达该地址的款项才算这笔订单的付款。",
    "주소":
      "地址",
    "주소 만들고 폰 여는 중…":
      "正在创建地址并打开手机…",
    "주소 만들기":
      "创建地址",
    "주소를 만들지 못했습니다":
      "无法创建地址",
    "주소를 복사했습니다":
      "已复制地址",
    "주소를 복사했습니다. 브라우저에 붙여넣어 확인하세요.":
      "已复制地址。请粘贴到浏览器中查看。",
    "주소를 읽지 못했습니다":
      "无法读取地址",
    "준비됐습니다. 「이 이름으로 해 보기」를 눌러 보세요.":
      "准备好了。试试点击“用这个名称试试”。",
    "지갑":
      "钱包",
    "지갑 12단어·열쇠·주소·잔액은 보내지 않습니다.":
      "不会发送钱包的 12 个单词、密钥、地址和余额。",
    "지갑 암호":
      "钱包密码",
    "지갑 잠금":
      "钱包锁定",
    "지갑 파일도 같이 올라가지만, 잠겨 있어서 클라우드 계정이 털려도 열 수 없습니다.":
      "钱包文件也会一并上传，但已加锁，即使云账号被攻破也打不开。",
    "지갑에 암호 걸기":
      "为钱包设置密码",
    "지갑을 열지 못했습니다":
      "无法解锁钱包",
    "지갑이 안 열려요":
      "钱包打不开",
    "지갑이 잠겨 있습니다. 이 한 번만 열고 곧바로 다시 잠급니다.":
      "钱包处于锁定状态。仅本次解锁，随后立即重新锁定。",
    "지갑이 잠깐 열립니다.":
      "钱包会短暂解锁。",
    "지금 결제를 바로 확인합니다":
      "可以立即确认付款",
    "지금 닫기":
      "立即打烊",
    "지금 닫기 (시간표보다 우선)":
      "立即打烊（优先于营业时间）",
    "지금 상태":
      "当前状态",
    "지금 설치할까요?":
      "现在安装吗？",
    "지금 쓰는 암호":
      "当前密码",
    "지금 쓸 곳":
      "当前使用",
    "지금 잠그기":
      "立即锁定",
    "지금 켜기":
      "立即开启",
    "지금 터널 주소 넣기":
      "填入当前隧道地址",
    "지금은 걷지 않습니다. 받으신 금액이 전부 사장님 것입니다.":
      "当前不收取。您收到的全部归您。",
    "지금은 닫혀 있습니다":
      "目前打烊中",
    "지금은 암호 없이 보낼 수 있는 상태입니다. 자리를 비우기 전에 잠그세요.":
      "当前状态下无需密码即可转账。离开座位前请锁定。",
    "지금이 최신입니다.":
      "已是最新版本。",
    "이 설치 방식에서는 자동으로 바꿀 수 없습니다. 새 설치 파일을 내려받아 주세요.":
      "此安装方式无法自动更新。请下载新的安装程序。",
    "지도 앱에서 복사해 붙여넣기":
      "从地图应用复制后粘贴",
    "지도 주소를 복사했습니다. 브라우저에 붙여넣으세요.":
      "已复制地图链接。请粘贴到浏览器中。",
    "지도에서 확인":
      "在地图上查看",
    "지우고 처음부터":
      "清空重来",
    "지우는 중…":
      "删除中…",
    "지울 수 없습니다.":
      "无法删除。",
    "지웁니다":
      "删除",
    "지웠습니다. 「연습 시작」부터 다시 하시면 됩니다.":
      "已删除。可以从“开始练习”重新来过。",
    "지점 이름 · 손님 폰 연결 · 백업 · 금고 — 매일 여실 필요 없어요":
      "分店名称 · 顾客手机连接 · 备份 · 金库 —— 不必每天打开",
    "지킬 것이 없습니다":
      "没有需要保存的",
    "지킵니다. 자동 판매를 켜면 잠금이 풀리고, 그동안은 암호가 없는 것과 같습니다.":
      "才起作用。开启自动售卖会解锁，在此期间等同于没有密码。",
    "직원":
      "员工",
    "직원 폰도 같이 끊깁니다. 새 QR을 다시 찍어야 합니다.":
      "员工手机也会一并断开。需要重新扫描新的二维码。",
    "직접 입력":
      "手动输入",
    "진짜 지갑은 건드리지 않습니다.":
      "不会碰您真正的钱包。",
    "진짜로 보내기":
      "真正发送",
    "진짜와 똑같이 한 번 해 보실 수 있습니다.":
      "您可以像真的一样完整走一遍。",
    "찾는 중…":
      "查找中…",
    "채굴":
      "挖矿",
    "채굴 · 그냥 보내기 · 자산 발행":
      "挖矿 · 普通转账 · 发行资产",
    "채굴 켜기":
      "开始挖矿",
    "채굴기 실행 파일 이름":
      "挖矿程序文件名",
    "채널":
      "通道",
    "채웠습니다. 고쳐서 쓰세요.":
      "已填好。请自行修改后使用。",
    "처음 보내는 주소입니다.":
      "这是您第一次向该地址转账。",
    "처음 한 번 하는 것들":
      "只需做一次的事",
    "공개 장부에 가게를 등록하지 않았습니다":
      "尚未在公开账本上注册店铺",
    "공개 장부에 남을 이름":
      "留在公开账本上的名称",
    "공개 장부에 영구히 남고 누구나 볼 수 있습니다.":
      "会永久留在公开账本上，任何人都能看到。",
    "공개 장부에 저장되는 이름은 영문 대문자만 가능합니다. 손님이 보는 이름은 위에 적은 것입니다.":
      "存储在公开账本上的名称只能使用大写英文字母。顾客看到的是您上面填写的名称。",
    "공개 장부에서 직접 확인하실 수 있습니다. 카드 수수료(2~3%)와 달리":
      "您可以在公开账本上直接核对。与刷卡手续费（2~3%）不同，",
    "공개 장부는 지나간 순간의 명단을 되돌려주지 않습니다. 먼저 예약해야 그 블록이 지날 때 명단이 굳습니다.":
      "链不会回溯已经过去的名单。必须先预约，等那个区块经过时名单才会锁定。",
    "최근 거래":
      "最近交易",
    "출입 · 회원":
      "出入 · 会员",
    "취소":
      "取消",
    "치즈케이크":
      "芝士蛋糕",
    "카운터에 붙이는 것":
      "贴在柜台上的那个",
    "카운터에 붙이세요. 이 QR 에는 열쇠가 없어 누가 봐도 괜찮습니다.":
      "请贴在柜台上。这个二维码不含密钥，谁看到都没关系。",
    "카페라떼":
      "拿铁",
    "칸이 비어 있어요. 키를 붙여넣고 다시 눌러 주세요.":
      "框是空的。请粘贴密钥后再点一次。",
    "캘 기계의 그래픽카드":
      "挖矿机器的显卡",
    "커피값을 4500원으로 올릴까?":
      "要把咖啡价格提到 4500 韩元吗？",
    "컴퓨터가 죽으면 이 열쇠도 같이 사라집니다.":
      "电脑报废时，这把钥匙也会一起消失。",
    "컴퓨터를 살펴보는 중…":
      "正在查看电脑…",
    "켜 두시길 권합니다.":
      "建议保持开启。",
    "켜기":
      "开启",
    "켜면 QR 네 개가 나옵니다 — 사장님·직원·검표·손님.":
      "开启后会生成四个二维码 —— 店主、员工、验票、顾客。",
    "쿠폰 · 회원권":
      "优惠券 · 会员卡",
    "쿠폰 · 회원권 · 굿즈":
      "优惠券 · 会员卡 · 周边",
    "클라우드":
      "云端",
    "클라우드로 나가는 파일은 저희가 한 번 더 잠급니다.":
      "上传到云端的文件由我们再加一层锁。",
    "키 (없으면 비움)":
      "密钥（没有则留空）",
    "테이블마다 다른 QR 을 인쇄하려면":
      "要为每张桌子打印不同的二维码",
    "파일":
      "文件",
    "파일 고르기":
      "选择文件",
    "파일 지키기":
      "保存文件",
    "IPFS":
      "IPFS",
    "파일을 고르면 여기 자동으로 채워집니다":
      "选择文件后这里会自动填入",
    "파일을 안 붙이셨습니다 — 나중에 붙이려면 재발행이 켜져 있어야 합니다":
      "您没有附加文件 —— 若要以后添加，必须开启再发行",
    "파일이 자산의 얼굴입니다. 없어도 발행은 됩니다.":
      "文件是资产的门面。没有也能发行。",
    "IPFS 꺼짐":
      "IPFS已关闭",
    "IPFS 켜짐":
      "IPFS已开启",
    "판":
      "版本",
    "판매중":
      "在售",
    "팔고 있는 것":
      "正在售卖的",
    "팔기":
      "出售",
    "이 방식의 판매는 아직 열리지 않았어요 · 곡·파일 판매(이용료 1%)는 「팔기」에서 할 수 있어요.":
      "这种方式的销售尚未开放 · 歌曲和文件可在「出售」中销售（服务费 1%）。",
    "팔린 자산을 보내려면":
      "为了发送已售出的资产，",
    "폰을 같은 와이파이에 붙이고 찍으세요":
      "让手机连上同一 wifi 后扫描",
    "폰을 잃어버렸어요":
      "我把手机弄丢了",
    "풀":
      "矿池",
    "품목 추가":
      "添加品项",
    "프로그램이 다시 시작합니다. 손님이 주문 중이면 그 화면이 끊깁니다.":
      "程序将重启。如果有顾客正在下单，其界面会中断。",
    "프로그램이 안 켜져요":
      "程序无法启动",
    "하고, 지나간 말은 남지 않습니다. 손님 폰에는 닿지 않습니다 — 그쪽은 위의 공지나 매장 wifi를 씁니다.":
      "，并且历史消息不会保留。它到不了顾客手机 —— 那边请用上面的公告或店内 wifi。",
    "하루 200번까지 옵니다. 싸고 빠른 곳이 위로 오는 게 유리합니다.":
      "每天最多 200 次。把便宜又快的排在上面更划算。",
    "하루 자동 발송 한도 (수량)":
      "每日自动发货上限（数量）",
    "하위 자산":
      "子资产",
    "한 번 더":
      "再输一次",
    "한 번 켜면 되돌릴 수 없습니다.":
      "一旦开启就无法撤销。",
    "한 번 하는 일":
      "一次性操作",
    "한 사람에 하나 (유니크)":
      "每人一个（唯一）",
    "한국어 — 강남 카페":
      "韩语 —— 江南咖啡",
    "한도는 판매를 막는 것이 아니라, 뭔가 잘못됐을 때 손실이 멈추는 선입니다. 하루 100개 팔 생각이면 100으로 두세요.":
      "上限不是为了限制销售，而是出问题时止损的界线。打算一天卖 100 个就设成 100。",
    "한쪽만 적혀서 저장되지 않습니다":
      "只填了一边，不会保存",
    "할 말":
      "要说的话",
    "해시레이트 (MH/s)":
      "算力（MH/s）",
    "해제하지 못했습니다":
      "无法取消",
    "해제합니다":
      "取消",
    "홍길동 · 5678 · A7K2":
      "张三 · 5678 · A7K2",
    "화면":
      "界面",
    "화면 문제":
      "界面问题",
    "화면 채우기":
      "填写界面",
    "확인":
      "确定",
    "확인 불가":
      "无法确认",
    "확인 수가 0이면 아직":
      "确认数为 0 时，",
    "확인 중…":
      "检查中…",
    "확인하지 못했습니다. 인터넷을 확인해 주세요.":
      "无法检查。请检查网络连接。",
    "회원 등록":
      "登记会员",
    "회원권 번호":
      "会员卡号",
    "회원번호를 공개 장부에 하나 찍습니다 (":
      "将在公开账本上铸造一个会员编号（",
    "횟수":
      "次数",
    "횟수권 (10회 등)":
      "次卡（如10次）",

    /* ── 러스트에서 올라오는 오류 40개 (2026-08-29) ─────────────────
       사장이 겁먹는 그 순간에만 뜨는 말이다. 화면을 걸어서는 못 걷는다.
       노드·지갑·가게·주문·결제·저장에서 자주 나는 것만 골랐다.
       값이 섞인 것(`{}`)은 이 방식으로 못 옮겨서 뺐다. */
    "받는 주소가 올바르지 않습니다.":
      "收款地址不正确。",
    "주소가 올바르지 않습니다.":
      "地址不正确。",
    "올바른 레이븐 주소가 아닙니다.":
      "这不是有效的 Ravencoin 地址。",
    "주소가 비어 있습니다.":
      "地址是空的。",
    "금액은 0보다 커야 합니다.":
      "金额必须大于 0。",
    "금액이 0보다 커야 합니다.":
      "金额必须大于 0。",
    "수량은 0보다 커야 합니다.":
      "数量必须大于 0。",
    "보낼 금액이 0보다 커야 합니다.":
      "发送金额必须大于 0。",
    "주소 검사값이 맞지 않습니다. 잘못 옮겨 적으신 것 같습니다.":
      "地址校验值不匹配。看来是抄错了。",
    "이 지갑의 주소입니다. 다른 지갑(코어 지갑이나 개인 지갑)의 주소를 넣으세요.":
      "这是本钱包的地址。请填写其他钱包（Core 或个人钱包）的地址。",
    "두 번 입력한 암호가 서로 다릅니다.":
      "两次输入的密码不一致。",
    "암호는 10자 이상이어야 합니다.":
      "密码需要至少 10 个字符。",
    "암호는 10자 이상이어야 합니다. 잊지 않으면서 남이 못 맞출 것으로 정하세요.":
      "密码需要至少 10 个字符。请选一个自己不会忘、别人猜不到的。",
    "새 암호를 두 번 다르게 입력하셨습니다.":
      "两次输入的新密码不一样。",
    "잠금 해제는 10초에서 1시간 사이만 됩니다.":
      "解锁时长只能设在 10 秒到 1 小时之间。",
    "지갑 암호가 필요합니다.":
      "需要钱包密码。",
    "암호를 확인하지 못했습니다. 다시 해 주세요.":
      "无法验证密码。请重试。",
    "자산을 조회할 수 있는 서버가 없습니다. ElectrumX를 켜거나 인터넷을 확인하세요.":
      "没有可查询资产的服务器。请启动 ElectrumX 或检查网络。",
    "노드가 다시 뜨지 않았습니다. 「이 컴퓨터」에서 상태를 봐 주세요.":
      "节点没有重新启动。请在「这台电脑」查看状态。",
    "ravend 를 찾지 못했습니다.":
      "找不到 ravend。",
    "이 폴더에 wallet.dat 이 없습니다. 레이븐 코어의 데이터 폴더를 골라 주세요.":
      "此文件夹里没有 wallet.dat。请选择 Ravencoin Core 的数据文件夹。",
    "그런 폴더가 없습니다.":
      "没有这个文件夹。",
    "주소를 받지 못했습니다. 인터넷 연결을 확인해 주세요.":
      "没有取得地址。请检查网络连接。",
    "가게 이름이 없습니다.":
      "缺少店铺名称。",
    "주문 주소는 https:// 여야 합니다.":
      "订单地址必须以 https:// 开头。",
    "결제 금액이 0보다 커야 합니다.":
      "支付金额必须大于 0。",
    "이 가게에는 아직 정보가 붙어 있지 않습니다.":
      "这家店还没有附上信息。",
    "수량이 올바르지 않습니다.":
      "数量不正确。",
    "등록되지 않은 회원입니다.":
      "该会员没有登记。",
    "이름이 필요합니다.":
      "需要填写名称。",
    "그런 예약이 없습니다.":
      "没有这个预约。",
    "방금 다른 분이 그 시간을 잡았습니다. 다른 시간을 골라 주세요.":
      "刚才有人订走了那个时间。请另选一个。",
    "지난 시각은 예약할 수 없습니다.":
      "无法预约已过去的时间。",
    "환불 금액이 0보다 커야 합니다.":
      "退款金额必须大于 0。",
    "환불받을 주소가 올바르지 않습니다.":
      "退款地址不正确。",
    "그런 표가 없습니다.":
      "没有这张票。",
    "폴더가 아닙니다. 저장할 폴더를 고르세요.":
      "这不是文件夹。请选择用来保存的文件夹。",
    "이 백업은 다른 컴퓨터에서 만든 것입니다. 그때 정하신 암호를 넣어 주세요.":
      "这个备份是在另一台电脑上做的。请输入当时设定的密码。",
    "이 백업의 열쇠가 손상됐습니다.":
      "这个备份的密钥已损坏。",
    "열쇠가 짧습니다. 종이에 적힌 것을 다시 봐 주세요.":
      "密钥太短。请再看一下写在纸上的那串。",
  },
};

// RavenVault Desktop review: explicit AI disclosure and configuration status.
Object.assign(DICT.en, {
  "AI로 보낼 내용을 확인하세요.": "Review what will be sent to AI.",
  "화면 채우기는 질문·현재 가게와 메뉴·최근 대화를 함께 보냅니다. 그냥 묻기는 질문을 보내며, 두 곳에 묻기는 두 제공자에게 같은 질문을 보냅니다. 클라우드 제공자는 인터넷이 필요합니다. 이 컴퓨터의 AI는 미리 설치한 로컬 서버가 필요합니다.": "Fill a form sends your question, current shop and menu, and recent conversation. Ask a question sends your question; Ask two providers sends it to both. Cloud providers require internet. AI on this computer requires a local server installed beforehand.",
  "AI 설정이 있습니다. 연결은 아직 확인하지 않았습니다.": "AI is configured. The connection has not been checked yet."
});
Object.assign(DICT.ja, {
  "AI로 보낼 내용을 확인하세요.": "AIに送る内容を確認してください。",
  "화면 채우기는 질문·현재 가게와 메뉴·최근 대화를 함께 보냅니다. 그냥 묻기는 질문을 보내며, 두 곳에 묻기는 두 제공자에게 같은 질문을 보냅니다. 클라우드 제공자는 인터넷이 필요합니다. 이 컴퓨터의 AI는 미리 설치한 로컬 서버가 필요합니다.": "「画面に入力」は質問、現在の店舗とメニュー、最近の会話を送ります。「質問する」は質問を、「2社に質問」は同じ質問を両方に送ります。クラウドAIにはインターネットが必要です。このコンピュータのAIには、あらかじめインストールしたローカルサーバーが必要です。",
  "AI 설정이 있습니다. 연결은 아직 확인하지 않았습니다.": "AIの設定があります。接続はまだ確認していません。"
});
Object.assign(DICT.zh, {
  "AI로 보낼 내용을 확인하세요.": "请确认将发送给 AI 的内容。",
  "화면 채우기는 질문·현재 가게와 메뉴·최근 대화를 함께 보냅니다. 그냥 묻기는 질문을 보내며, 두 곳에 묻기는 두 제공자에게 같은 질문을 보냅니다. 클라우드 제공자는 인터넷이 필요합니다. 이 컴퓨터의 AI는 미리 설치한 로컬 서버가 필요합니다.": "“填写界面”会发送您的问题、当前店铺和菜单以及近期对话。“提问”会发送问题，“向两家提问”会将同一问题发送给两家服务商。云端 AI 需要互联网。本机 AI 需要预先安装的本地服务器。",
  "AI 설정이 있습니다. 연결은 아직 확인하지 않았습니다.": "已配置 AI，尚未检查连接。"
});

// RV6 「폰 연결」 문구는 이미 있는 번역을 덮지 않는다(같은 한국어가 다른 화면에서 먼저 쓰였으면 그것이 이긴다).
for (const [source, values] of Object.entries(PAIRING_COPY)) {
  (["en", "ja", "zh"] as const).forEach((language, index) => { DICT[language][source] ??= values[index]; });
}
// 「체인 정보」(chain-info-card.ts) — 같은 한국어가 이미 있으면 그 번역이 이긴다. 유럽어는 영어로 내려간다.
for (const [source, values] of Object.entries(CHAIN_INFO_COPY)) {
  (["en", "ja", "zh"] as const).forEach((language, index) => { DICT[language][source] ??= values[index]; });
}
// 「RVN 노드」 켜지는 중·장부 받는 중(node-start.ts) — 같은 한국어가 이미 있으면 그 번역이 이긴다. 유럽어는 영어로 내려간다.
for (const [source, values] of Object.entries(NODE_START_COPY)) {
  (["en", "ja", "zh"] as const).forEach((language, index) => { DICT[language][source] ??= values[index]; });
}
// 「지도에 올리기」(map-card.ts) — 같은 한국어가 이미 있으면 그 번역이 이긴다.
for (const [source, values] of Object.entries(MAP_COPY)) {
  (["en", "ja", "zh"] as const).forEach((language, index) => { DICT[language][source] ??= values[index]; });
}
for (const [source, values] of [...Object.entries(DESKTOP_COPY), ...Object.entries(PROMO_COPY), ...Object.entries(ARTIST_PHOTO_COPY), ...Object.entries(CREATE_COPY), ...Object.entries(CERT_COPY), ...Object.entries(RAVI_HOME_COPY), ...Object.entries(RAVI_LIFECYCLE_COPY)]) {
  (["en", "ja", "zh"] as const).forEach((language, index) => { DICT[language][source] = values[index]; });
}
// 라비 대화 흐름(2026-10-11) — 이미 있는 번역은 덮지 않는다.
for (const [source, values] of Object.entries(RAVI_CHAT_COPY)) {
  (["en", "ja", "zh"] as const).forEach((language, index) => { DICT[language][source] ??= values[index]; });
}
// 잠금·다크 돈 카드·복구 단어 민감 화면(2026-10-11, docs/design/lock-and-dark.md) — 이미 있는 번역은 덮지 않는다.
const LOCK_DARK_COPY: Record<string, [string, string, string]> = {
  "매출을 옮길 주소를 저장하려면 지갑 암호를 입력해 주세요.": ["Enter your wallet passphrase to save the address for sales transfers.", "売上の送金先を保存するにはウォレットのパスフレーズを入力してください。", "请输入钱包密码以保存销售款转入地址。"],
  "백업 내용을 보려면 지갑 암호를 입력해 주세요.": ["Enter your wallet passphrase to view the backup details.", "バックアップの内容を見るにはウォレットのパスフレーズを入力してください。", "请输入钱包密码以查看备份内容。"],
  "지갑 잠금 상태를 확인하지 못했습니다.": ["Could not check the wallet lock status.", "ウォレットのロック状態を確認できませんでした。", "无法确认钱包锁定状态。"],
  "주문 금액이 올바르지 않습니다": ["Invalid order amount", "注文金額が正しくありません", "订单金额无效"],
  "이용료 비율이 올바르지 않습니다.": ["Invalid fee rate.", "手数料率が正しくありません。", "费率无效。"],
  "민감한 화면 — 복구 단어": ["Sensitive screen — recovery words", "機密画面 — 復元ワード", "敏感画面 — 恢复词"],
  "화면 보호 켜짐 · {0}초 뒤에 단어를 저절로 가려요": ["Screen protection on · words hide automatically in {0}s", "画面保護オン · {0}秒後にワードを自動で隠します", "屏幕保护已开启 · {0} 秒后自动隐藏恢复词"],
  "시간이 지나 단어를 가렸어요. 다시 보려면 지갑 암호를 넣어 주세요.": ["Time is up, so the words were hidden. Enter the wallet password to see them again.", "時間が過ぎたためワードを隠しました。もう一度見るにはウォレットのパスワードを入力してください。", "时间已到，恢复词已隐藏。要再次查看，请输入钱包密码。"],
  "복사하지 마세요. 종이에 손으로 적어 주세요.": ["Don’t copy them. Write them on paper by hand.", "コピーしないでください。紙に手で書き写してください。", "请勿复制。请手写在纸上。"],
  "아직 보내지 않았어요 — 받는 사람·통화(RVN 또는 자산)·금액·수수료를 확인한 뒤 「보내기」를 누르세요.": ["Not sent yet — check the recipient, currency (RVN or asset), amount and fee, then press “Send”.", "まだ送っていません — 受取人・通貨(RVN または資産)・金額・手数料を確認してから「送る」を押してください。", "尚未发送 — 请确认收款人、币种(RVN 或资产)、金额和手续费后再按「发送」。"],
  "지갑이 잠겨 있어요. 잠금을 푼 뒤 다시 해 주세요.": ["The wallet is locked. Unlock it and try again.", "ウォレットはロックされています。ロックを解除してからもう一度お試しください。", "钱包已锁定。请解锁后重试。"],
  "지갑이 잠긴 동안에는 금액 가리기·캡처 보호를 끌 수 없어요.": ["While the wallet is locked, hiding amounts and capture protection can’t be turned off.", "ウォレットのロック中は、金額の非表示とキャプチャ保護をオフにできません。", "钱包锁定期间无法关闭金额隐藏和截屏保护。"],
};
for (const [source, values] of Object.entries(LOCK_DARK_COPY)) {
  (["en", "ja", "zh"] as const).forEach((language, index) => { DICT[language][source] ??= values[index]; });
}

// 0.8.7 유럽어 6개 추가 — 언어 선택 옆 「AI 번역」 안내(새 문구). 유럽어 번역은 public/i18n/<말>.json.
const AI_LANG_NOTE = "이탈리아어·스페인어·프랑스어·포르투갈어(브라질)·독일어·러시아어는 AI가 번역했어요. 틀린 곳이 있을 수 있어요. 송금·복구 단어·보안·수수료·법적 안내처럼 중요한 문구는 확인이 끝나기 전까지 영어로 나와요.";
Object.assign(DICT.en, {
  "AI 번역입니다": "AI translation",
  "오류 신고": "Report an error",
  [AI_LANG_NOTE]: "Italian, Spanish, French, Brazilian Portuguese, German and Russian are translated by AI and may contain mistakes. Important wording about sending money, recovery words, security, fees and legal notices appears in English until it has been double-checked.",
});
Object.assign(DICT.ja, {
  "AI 번역입니다": "AI翻訳です",
  "오류 신고": "誤りを報告",
  [AI_LANG_NOTE]: "イタリア語・スペイン語・フランス語・ブラジルのポルトガル語・ドイツ語・ロシア語はAIが翻訳しており、誤りが含まれることがあります。送金・復元ワード・セキュリティ・手数料・法的な案内のうち、確認が済んでいない重要な文言は英語で表示されます。",
});
Object.assign(DICT.zh, {
  "AI 번역입니다": "此为 AI 翻译",
  "오류 신고": "报告错误",
  [AI_LANG_NOTE]: "意大利语、西班牙语、法语、巴西葡萄牙语、德语和俄语由 AI 翻译，可能有错误。涉及汇款、恢复词、安全、手续费和法律的重要文字，在确认完成之前会以英文显示。",
});

// 0.8.7 홈 첫 화면의 문구 — 영어·일본어·중국어 번역이 빠져 있던 것(영어 화면에서도 한국어로 남았다). 이미 있는 번역은 덮지 않는다.
const HOME_GAP_COPY: Record<string, [string, string, string]> = {
  "알림 · 할 일": ["Alerts · To do", "お知らせ・やること", "通知 · 待办"],
  "모두 보기": ["View all", "すべて見る", "查看全部"],
  "가게 매출 · 오늘": ["Shop sales · today", "お店の売上・今日", "店铺销售 · 今天"],
  "입금 대기": ["Awaiting deposit", "入金待ち", "待到账"],
  "입금 대기 주문": ["Orders awaiting deposit", "入金待ちの注文", "待到账订单"],
  "입금 대기가 없습니다": ["No orders are awaiting deposit", "入金待ちはありません", "没有待到账的订单"],
  "매출 화면에서 자세히 보기": ["See details on the sales screen", "売上画面で詳しく見る", "在销售页面查看详情"],
  "손님이 보내기로 한 RVN 입금이 아직 확인되지 않았습니다": ["The RVN the customer was to send has not been confirmed yet", "お客様が送る予定のRVNの入金がまだ確認されていません", "尚未确认客户应支付的 RVN"],
  "주문": ["Order", "注文", "订单"],
  "테이블": ["Table", "テーブル", "桌号"],
  "오래 기다림": ["Waiting a long time", "長く待っています", "等待已久"],
  "가까운 가게 · 게임 · 이야기": ["Nearby shops · Games · Talk", "近くのお店・ゲーム・トーク", "附近店铺 · 游戏 · 聊天"],
  "가까운 가게": ["Nearby shops", "近くのお店", "附近店铺"],
  "게임": ["Games", "ゲーム", "游戏"],
  "판매자 기능": ["Seller features", "販売者向け機能", "卖家功能"],
  "내 게임을 팔 때만 켜세요": ["Turn on only when selling your game", "自分のゲームを売るときだけオンにしてください", "只有在出售自己的游戏时才开启"],
  "시작 인사 끄기": ["Turn off the startup greeting", "起動時のあいさつをオフにする", "关闭启动问候"],
  "라비 도구 사용 기록 보기": ["View Ravi’s tool-use log", "Raviのツール使用履歴を見る", "查看 Ravi 的工具使用记录"],
  // 돈 보내기 전 안내 — 유럽어 여섯은 검수 합의가 없어 영어로 내려간다.
  "보내기 전 받는 주소를 다시 확인하세요.": ["Check the recipient address again before sending.", "送金する前に、受取先アドレスをもう一度確認してください。", "发送前请再次确认收款地址。"],
};
for (const [source, values] of Object.entries(HOME_GAP_COPY)) {
  (["en", "ja", "zh"] as const).forEach((language, index) => { DICT[language][source] ??= values[index]; });
}
// 0.9.0 레인A — 설정 주제 목록·이야기 이름 카드(desktop-copy.ts SETTINGS_TALK_090_COPY). 이미 있는 번역은 덮지 않는다.
for (const [source, values] of Object.entries(SETTINGS_TALK_090_COPY)) {
  (["en", "ja", "zh"] as const).forEach((language, index) => { DICT[language][source] ??= values[index]; });
}
// 12-02 이야기 「라비와 답 정하기」. 이미 있는 번역은 덮지 않는다.
for (const [source, values] of Object.entries(TALK_RAVI_DISCUSS_COPY)) {
  (["en", "ja", "zh"] as const).forEach((language, index) => { DICT[language][source] ??= values[index]; });
}
// 폰과 지갑 연결(src/wallet-link-ui.ts). 이미 있는 번역은 덮지 않는다.
for (const [source, values] of Object.entries(WALLET_LINK_COPY)) {
  (["en", "ja", "zh"] as const).forEach((language, index) => { DICT[language][source] ??= values[index]; });
}
// 11-12 장터 「바로 해 보는 게임」(src/arcade-market.ts). 이미 있는 번역은 덮지 않는다.
// 12-17 게임 안에서 파는 것(src/arcade-items-copy.ts)
for (const [source, values] of Object.entries(ARCADE_ITEMS_COPY)) {
  (["en", "ja", "zh"] as const).forEach((language, index) => { DICT[language][source] ??= values[index]; });
}
for (const [source, values] of Object.entries(ARCADE_COPY)) {
  (["en", "ja", "zh"] as const).forEach((language, index) => { DICT[language][source] ??= values[index]; });
}
// 0.9.60 복구 단어 안전 — 유출 경고·받는 쪽 한 줄·「만든 곳」(src/seed-leak.ts · src/wallet-origin.ts). 이미 있는 번역은 덮지 않는다.
for (const [source, values] of Object.entries(SEED_SAFETY_COPY)) {
  (["en", "ja", "zh"] as const).forEach((language, index) => { DICT[language][source] ??= values[index]; });
}
// 11-16 장터 마주 공동구매(src/maju-market.ts) — 폰 번역 그대로. 이미 있는 번역은 덮지 않는다.
for (const [source, values] of Object.entries(MAJU_COPY)) {
  (["en", "ja", "zh"] as const).forEach((language, index) => { DICT[language][source] ??= values[index]; });
}
// 0.9.17 「피드」 메뉴·「내 글」·맞교환 장터(src/listing-market.ts). 이미 있는 번역은 덮지 않는다.
for (const [source, values] of Object.entries(LISTING_MARKET_COPY)) {
  (["en", "ja", "zh"] as const).forEach((language, index) => { DICT[language][source] ??= values[index]; });
}
// 11-09 이야기 SNS — 알림·찾기·글 속 링크·NIP-05·내 글 받기(src/talk-social.ts). 이미 있는 번역은 덮지 않는다.
for (const [source, values] of Object.entries(TALK_SOCIAL_COPY)) {
  (["en", "ja", "zh"] as const).forEach((language, index) => { DICT[language][source] ??= values[index]; });
}
// 11-12 이야기 카톡 PC 결 — 그림 줄·목록 찾기·말풍선 메뉴·쪽지(src/talk-desk.ts · src/talk-dm.ts). 이미 있는 번역은 덮지 않는다.
for (const [source, values] of Object.entries(TALK_DESK_COPY)) {
  (["en", "ja", "zh"] as const).forEach((language, index) => { DICT[language][source] ??= values[index]; });
}
// 01-01 대화 속 친구 맺기·약속·사진·공감(src/talk-friend.ts · talk-promise.ts · talk-chat-media.ts).
for (const [source, values] of Object.entries(TALK_CHAT_COPY)) {
  (["en", "ja", "zh"] as const).forEach((language, index) => { DICT[language][source] ??= values[index]; });
}
// 11-28 가게 대화방 — 가게 공지 방·가게 쪽지(src/shop-talk.ts). 이미 있는 번역은 덮지 않는다.
for (const [source, values] of Object.entries(SHOP_TALK_COPY)) {
  (["en", "ja", "zh"] as const).forEach((language, index) => { DICT[language][source] ??= values[index]; });
}
// 11-18 노드가 「장부(코인 상태) 여는 중」에서 30분 넘게 멈췄을 때 — 장부 다시 만들기(src/main.ts bootTroubleHtml). 이미 있는 번역은 덮지 않는다.
for (const [source, values] of Object.entries({
  "장부(코인 상태) 파일이 상해서 멈춘 것 같아요. 장부를 다시 만들면 고쳐져요. 블록은 다시 받지 않고 계산만 다시 해요. 몇 시간 걸리고, 지갑과 코인은 그대로예요.": [
    "The ledger (coin state) file looks damaged, so the node stopped. Rebuilding the ledger fixes it. Blocks are not downloaded again; only the calculation is redone. It takes a few hours, and your wallet and coins stay as they are.",
    "台帳（コインの状態）ファイルが傷んで止まったようです。台帳を作り直すと直ります。ブロックは再ダウンロードせず、計算だけをやり直します。数時間かかりますが、ウォレットとコインはそのままです。",
    "账本（币状态）文件似乎已损坏，因此节点停住了。重建账本即可修复。不会重新下载区块，只重新计算。需要几个小时，钱包和币保持不变。"],
  "장부 다시 만들기": ["Rebuild ledger", "台帳を作り直す", "重建账本"],
  "장부를 다시 만들까요?": ["Rebuild the ledger?", "台帳を作り直しますか？", "要重建账本吗？"],
  "몇 시간 걸릴 수 있습니다. 그동안 결제 확인이 안 됩니다. 블록 파일은 다시 받지 않고, 지갑과 코인은 그대로입니다.": [
    "This can take a few hours. Payments cannot be confirmed in the meantime. Block files are not downloaded again, and your wallet and coins stay as they are.",
    "数時間かかることがあります。その間は支払いの確認ができません。ブロックファイルは再ダウンロードせず、ウォレットとコインはそのままです。",
    "可能需要几个小时。在此期间无法确认付款。不会重新下载区块文件，钱包和币保持不变。"],
  "멈춘 노드를 끄고 다시 켜는 중…": ["Stopping the stuck node and starting it again…", "止まったノードを終了して起動し直しています…", "正在关闭卡住的节点并重新启动…"],
  "노드가 멈춘 상태가 아닙니다. 조금 더 기다려 주세요.": ["The node is not stuck. Please wait a little longer.", "ノードは止まっていません。もう少しお待ちください。", "节点没有卡住。请再等一会儿。"],
} as Record<string, [string, string, string]>)) {
  (["en", "ja", "zh"] as const).forEach((language, index) => { DICT[language][source] ??= values[index]; });
}

// 11-27 「업데이트」 줄·6초 알림·설치 확인 창(main.ts showUpdateRow). 이미 있는 번역은 덮지 않는다.
const UPDATE_ROW_COPY: Record<string, [string, string, string]> = {
  "업데이트": ["Update", "アップデート", "更新"],
  "{0} 업데이트": ["Update to {0}", "{0} にアップデート", "更新到 {0}"],
  "{0} 로 업데이트": ["Update to {0}", "{0} にアップデート", "更新到 {0}"],
  "지금 설치": ["Install now", "今すぐインストール", "立即安装"],
  "설치하는 동안 앱과 노드가 잠시 꺼졌다가 저절로 다시 켜져요. 그동안 손님 결제·게임도 잠깐 멈춰요. 손님이 없을 때 눌러 주세요.": ["While installing, the app and node briefly turn off and restart on their own. Customer payments and games pause for a moment, so press this when no customers are waiting.", "インストール中、アプリとノードが一時的に止まり、自動で再起動します。その間はお客様の決済・ゲームも少し止まるので、お客様がいないときに押してください。", "安装期间，应用和节点会短暂关闭并自动重启，期间顾客付款和游戏也会暂停。请在没有顾客时点击。"],
  "새 버전 {0}이 나왔어요. 「업데이트」를 누르면 설치해요.": ["Version {0} is out. Press “Update” to install it.", "新しいバージョン {0} が出ました。「アップデート」を押すとインストールします。", "新版本 {0} 已发布。点击“更新”即可安装。"],
  "확인 중…": ["Checking…", "確認中…", "正在检查…"],
};
for (const [source, values] of Object.entries(UPDATE_ROW_COPY)) {
  (["en", "ja", "zh"] as const).forEach((language, index) => { DICT[language][source] ??= values[index]; });
}

// 11-30 지갑 탭 「내 돈이 있는 곳」·「판매 대금 받을 곳」(src/money-places.ts · index.html #w-places · #w-payout · arcade-upload 기본값).
const MONEY_PLACES_COPY: Record<string, [string, string, string]> = {
  "내 돈이 있는 곳": ["Where my money is", "お金のある場所", "我的钱在哪里"],
  "이 컴퓨터 지갑": ["This computer's wallet", "このパソコンのウォレット", "这台电脑的钱包"],
  "위 금액": ["Amount above", "上の金額", "上面的金额"],
  "여기서 받고 보내는 돈이에요.": ["The money you receive and send here.", "ここで受け取り・送るお金です。", "在这里收发的钱。"],
  "판매 계정": ["Sales account", "販売アカウント", "销售账户"],
  "읽는 중…": ["Reading…", "読み込み中…", "读取中…"],
  "손님이 낸 돈(라비+·게임 판매)": ["Money customers paid (Ravi+ · game sales)", "お客様が支払ったお金（ラビ+・ゲーム販売）", "顾客付的钱（Ravi+・游戏销售）"],
  "평소 지갑으로 옮기려면 같은 12단어로 연 폰·웹 레이븐볼트의 지갑 화면에서 「판매 대금 … 내 지갑으로 옮기기」를 눌러요(설정 → 복구 단어 확인 · 주소 찾기 → 판매 대금 옮기기에도 있어요).": ["To move it to your everyday wallet, open RavenVault on the phone or web with the same 12 words and press “Sales money … move to my wallet” on the Wallet screen (also under Settings → Check recovery words · Find addresses → Move sales money).", "普段のウォレットへ移すには、同じ12単語で開いたスマホ・ウェブのRavenVaultのウォレット画面で「販売代金 … 自分のウォレットへ移す」を押します（設定 → 復元単語の確認・アドレス検索 → 販売代金を移す にもあります）。", "要转到日常钱包，请在用同一 12 个单词打开的手机或网页 RavenVault 钱包页点“销售款 … 转到我的钱包”（也在 设置 → 查看恢复词・查找地址 → 转移销售款）。"],
  "손님 돈과 내 생활비를 나눠 둬요 · 옮기기는 폰·웹 레이븐볼트 「판매 대금 옮기기」": ["Keeps customer money apart from your living money · move it with “Move sales money” in RavenVault on phone or web", "お客様のお金と生活費を分けておきます・移すのはスマホ・ウェブのRavenVault「販売代金を移す」", "把顾客的钱和生活费分开・转出请用手机或网页 RavenVault 的“转移销售款”"],
  "같은 12단어로 연 폰·웹 레이븐볼트의 지갑 화면에서 「판매 대금 … 내 지갑으로 옮기기」를 누르세요(설정 → 복구 단어 확인 · 주소 찾기 → 판매 대금 옮기기에도 있어요). 받는 주소 0~99번과 상품용 999번을 모두 읽고, 옮길 금액·네트워크 수수료·받는 곳(평소 지갑)을 확인한 뒤 직접 승인해요.": ["Open RavenVault on the phone or web with the same 12 words and press “Sales money … move to my wallet” on the Wallet screen (also under Settings → Check recovery words · Find addresses → Move sales money). It reads receiving addresses 0–99 and product address 999, then you check the amount, network fee and destination (your everyday wallet) and approve it yourself.", "同じ12単語で開いたスマホ・ウェブのRavenVaultのウォレット画面で「販売代金 … 自分のウォレットへ移す」を押してください（設定 → 復元単語の確認・アドレス検索 → 販売代金を移す にもあります）。受け取りアドレス0〜99番と商品用999番をすべて読み、移す金額・ネットワーク手数料・受け取り先（普段のウォレット）を確認してから自分で承認します。", "请在用同一 12 个单词打开的手机或网页 RavenVault 钱包页点“销售款 … 转到我的钱包”（也在 设置 → 查看恢复词・查找地址 → 转移销售款）。会读取收款地址 0~99 号和商品用 999 号，确认转出金额、网络手续费和收款处（日常钱包）后由你亲自批准。"],
  "게임의 마지막 발급 번호는 아직 자동으로 가져오지 못해요. 100번 이후 주소의 돈은 지금은 어느 화면에서도 확인할 수 없어요(상품용 고정 주소는 지갑 탭 「내 돈이 있는 곳」에 함께 보여요).": ["The game's last issued number cannot be read automatically yet. Money at address 100 or later cannot be checked on any screen for now (the fixed product address is shown under “Where my money is” in the Wallet tab).", "ゲームの最後の発行番号はまだ自動で取得できません。100番以降のアドレスのお金は今はどの画面でも確認できません（商品用の固定アドレスはウォレットタブ「お金のある場所」に一緒に表示されます）。", "暂时还无法自动读取游戏最后发出的编号。100 号以后地址里的钱目前在任何界面都无法查看（商品用固定地址会在钱包页“我的钱在哪里”中一起显示）。"],
  "연결된 폰": ["Linked phone", "連携したスマホ", "已连接的手机"],
  "이 컴퓨터 지갑을 함께 봐요. 따로 돈이 있는 곳은 아니에요.": ["It views this computer's wallet together with you. It is not a separate place holding money.", "このパソコンのウォレットを一緒に見ています。別にお金がある場所ではありません。", "它和你一起查看这台电脑的钱包，并不是另外存钱的地方。"],
  "판매 대금 받을 곳": ["Where sales payments go", "売上の受け取り先", "销售款收款处"],
  "바꾸기": ["Change", "変更", "更改"],
  "이 컴퓨터 지갑 · 상품마다 새 주소": ["This computer's wallet · new address per product", "このパソコンのウォレット・商品ごとに新しいアドレス", "这台电脑的钱包・每个商品用新地址"],
  "상품마다 새 주소 (기본)": ["New address per product (default)", "商品ごとに新しいアドレス（標準）", "每个商品用新地址（默认）"],
  "손님 돈과 내 생활비를 나눠 둬요": ["Keeps customer money apart from your living money", "お客様のお金と生活費を分けておきます", "把顾客的钱和生活费分开"],
  "다른 주소 직접 적기": ["Enter another address", "別のアドレスを直接入力", "直接填写其他地址"],
  "다른 지갑으로 받을 때": ["When receiving into another wallet", "別のウォレットで受け取るとき", "用其他钱包收款时"],
  "받을 주소": ["Receiving address", "受け取りアドレス", "收款地址"],
  "지갑 암호로 저장": ["Save with wallet password", "ウォレットのパスワードで保存", "用钱包密码保存"],
  "그만두기": ["Cancel", "やめる", "取消"],
  "새로 올리는 상품부터 이 주소가 기본으로 들어가요(상품마다 바꿀 수 있어요). 이미 올린 상품은 서명한 문서라 바뀌지 않아요.": ["New products get this address by default (you can change it per product). Products already listed are signed documents and do not change.", "これから出す商品にはこのアドレスが標準で入ります（商品ごとに変更できます）。出品済みの商品は署名済みの文書なので変わりません。", "之后上架的商品默认使用这个地址（每个商品都可更改）。已上架的商品是签名文件，不会改变。"],
  "판매 계정 · {0}": ["Sales account · {0}", "販売アカウント・{0}", "销售账户・{0}"],
  "직접 정한 주소 · {0}": ["Address you set · {0}", "自分で決めたアドレス・{0}", "自定地址・{0}"],
  "아직 안 봤어요": ["Not checked yet", "まだ見ていません", "还没查看"],
  "라비+·게임 판매로 손님이 낸 돈이 여기 들어와요. 지갑 암호로 한 번 보면 다음부터는 암호 없이 보여요.": ["Money customers pay for Ravi+ and game sales comes here. Check once with your wallet password and it shows without a password from then on.", "ラビ+・ゲーム販売でお客様が支払ったお金はここに入ります。ウォレットのパスワードで一度見れば、次からはパスワードなしで表示されます。", "顾客为 Ravi+ 和游戏销售付的钱会进到这里。用钱包密码查看一次后，以后无需密码即可显示。"],
  "판매 계정 보기 · 지갑 암호 한 번": ["View sales account · password once", "販売アカウントを見る・パスワード1回", "查看销售账户・输一次密码"],
  "손님이 낸 돈(라비+·게임 판매) · 확정된 돈만 · 받는 주소 {0}~{1}번과 상품용 주소까지 읽어요(그 뒤 번호는 여기 안 보여요)": ["Money customers paid (Ravi+ · game sales) · confirmed only · reads receiving addresses {0}–{1} and the product address (later numbers are not shown here)", "お客様が支払ったお金（ラビ+・ゲーム販売）・確定分のみ・受け取りアドレス {0}〜{1} 番と商品用アドレスまで読みます（それ以降の番号はここに出ません）", "顾客付的钱（Ravi+・游戏销售）・仅已确认・读取收款地址 {0}~{1} 号和商品用地址（之后的编号不在这里显示）"],
  "새로고침": ["Refresh", "更新", "刷新"],
  "이 컴퓨터에서 지우기": ["Remove from this computer", "このパソコンから消す", "从这台电脑删除"],
  "다시 봐야 해요": ["Needs checking again", "もう一度確認が必要です", "需要重新查看"],
  "저장해 둔 판매 계정 주소가 지금 지갑 것이 아니에요(다른 12단어로 바꾸셨나요?). 숫자는 보이지 않을게요.": ["The saved sales account addresses do not belong to the current wallet (did you switch to other 12 words?). The amount is not shown.", "保存した販売アカウントのアドレスは今のウォレットのものではありません（別の12単語に変えましたか？）。金額は表示しません。", "保存的销售账户地址不属于当前钱包（是否换成了其他 12 个单词？）。不会显示金额。"],
  "공개 조회처(blockbook.ravencoin.org)에서 읽었어요 — 이 컴퓨터 노드는 주소 색인이 꺼져 있어요": ["Read from the public explorer (blockbook.ravencoin.org) — this computer's node has the address index off", "公開エクスプローラー（blockbook.ravencoin.org）で読みました — このパソコンのノードはアドレス索引がオフです", "从公开浏览器（blockbook.ravencoin.org）读取 — 本机节点未开启地址索引"],
  "이 컴퓨터 노드도, 공개 조회처도 지금 답하지 않아요. 돈이 0이라는 뜻은 아니에요. 잠시 뒤 「다시 읽기」를 눌러 주세요.": ["Neither this computer's node nor the public explorer is answering right now. This does not mean the balance is 0. Tap “Read again” in a moment.", "このパソコンのノードも公開エクスプローラーも今は応答しません。残高が0という意味ではありません。少ししてから「もう一度読む」を押してください。", "本机节点和公开浏览器现在都没有响应。这不代表余额为 0。请稍后点「重新读取」。"],
  "지금은 못 읽었어요": ["Could not read it right now", "今は読み取れませんでした", "现在无法读取"],
  "다시 읽기": ["Read again", "もう一度読む", "重新读取"],
  "판매 대금 받을 곳이 바뀌었어요: {0} · {1}. 내가 바꾼 게 아니면 바로 다시 바꾸고 지갑 암호도 바꿔 주세요.": ["Where sales payments go was changed: {0} · {1}. If you did not change it, change it back now and also change your wallet password.", "売上の受け取り先が変わりました：{0}・{1}。自分で変えていなければ、すぐに戻してウォレットのパスワードも変えてください。", "销售款收款处已更改：{0}・{1}。如果不是你改的，请立即改回并更换钱包密码。"],
  "마지막으로 바꾼 때: {0} · {1}": ["Last changed: {0} · {1}", "最後に変更：{0}・{1}", "上次更改：{0}・{1}"],
  "지갑 비밀번호 재인증": ["Re-enter wallet password", "ウォレットのパスワードを再入力", "重新输入钱包密码"],
  "판매 계정의 공개 주소만 이 컴퓨터에 적어 두고 지갑을 바로 잠가요. 다음부터는 암호 없이 금액이 보여요.": ["Only the sales account's public addresses are saved on this computer, and the wallet is locked right away. From then on the amount shows without a password.", "販売アカウントの公開アドレスだけをこのパソコンに保存し、ウォレットはすぐにロックします。次からはパスワードなしで金額が表示されます。", "只把销售账户的公开地址保存在这台电脑上，并立即锁定钱包。以后无需密码即可显示金额。"],
  "판매 계정을 열지 못했어요. 암호가 맞는지, 노드가 켜졌는지 확인해 주세요.": ["Could not open the sales account. Check the password and that the node is running.", "販売アカウントを開けませんでした。パスワードとノードが起動しているか確認してください。", "无法打开销售账户。请检查密码以及节点是否已启动。"],
  "RVN 주소 모양이 아니에요. R 로 시작하는 주소를 그대로 붙여 넣어 주세요.": ["This does not look like an RVN address. Paste the address starting with R as is.", "RVNアドレスの形ではありません。Rで始まるアドレスをそのまま貼り付けてください。", "这不像 RVN 地址。请原样粘贴以 R 开头的地址。"],
  "앞 4글자 {0} · 뒤 4글자 {1} — 받는 분이 준 주소와 같은지 꼭 맞춰 보세요.": ["First 4: {0} · last 4: {1} — be sure they match the address you were given.", "先頭4文字 {0}・末尾4文字 {1} — 受け取る人からもらったアドレスと同じか必ず確かめてください。", "前 4 位 {0}・后 4 位 {1} — 请务必与对方给的地址核对一致。"],
  "지갑 비밀번호 재확인": ["Confirm wallet password", "ウォレットのパスワードを再確認", "再次确认钱包密码"],
  "판매 대금 받을 곳은 지갑 암호로만 바꿀 수 있어요. 확인한 뒤 지갑을 바로 잠가요.": ["Where sales payments go can only be changed with the wallet password. The wallet is locked right after checking.", "売上の受け取り先はウォレットのパスワードでのみ変更できます。確認後すぐにウォレットをロックします。", "销售款收款处只能用钱包密码更改。确认后会立即锁定钱包。"],
  "{0} 외 {1}대": ["{0} and {1} more", "{0} ほか {1} 台", "{0} 等 {1} 台"],
  "{0}대": ["{0} phones", "{0} 台", "{0} 台"],
  "판매 계정 주소": ["Sales account address", "販売アカウントのアドレス", "销售账户地址"],
  "내 판매 계정으로 옮김": ["Moved to my sales account", "自分の販売アカウントへ移動", "转入我的销售账户"],
  "판매 대금 받는 곳": ["Sales payments go to", "売上の受け取り先", "销售款收款处"],
  "이 지갑의 새 주소": ["A new address in this wallet", "このウォレットの新しいアドレス", "此钱包的新地址"],
  "기본 받을 곳: {0}": ["Default: {0}", "標準の受け取り先：{0}", "默认收款处：{0}"],
  "기본 받을 곳({0})과 다른 주소예요. 맞는지 꼭 확인해 주세요.": ["This differs from the default ({0}). Please make sure it is right.", "標準の受け取り先（{0}）と違うアドレスです。正しいか必ず確認してください。", "这与默认收款处（{0}）不同。请务必确认无误。"],
};
for (const [source, values] of Object.entries(MONEY_PLACES_COPY)) {
  (["en", "ja", "zh"] as const).forEach((language, index) => { DICT[language][source] ??= values[index]; });
}

// 12-01 판매 계정 → 내 지갑으로 옮기기(src/money-places.ts · src-tauri/src/sales_sweep.rs 의 고정 문장).
const SALES_SWEEP_COPY: Record<string, [string, string, string]> = {
  "내 지갑으로 옮기기": ["Move to my wallet", "自分のウォレットへ移す", "转到我的钱包"],
  "옮길 돈": ["Amount to move", "移す金額", "转出金额"],
  "수수료": ["Fee", "手数料", "手续费"],
  "받는 곳": ["Goes to", "受け取り先", "收款处"],
  "이 지갑 ({0}…{1})": ["This wallet ({0}…{1})", "このウォレット（{0}…{1}）", "此钱包（{0}…{1}）"],
  "판매 계정에 있는 RVN만 옮겨요. 자산(토큰)은 그대로 있어요.": ["Only the RVN in the sales account moves. Assets (tokens) stay where they are.", "販売アカウントにあるRVNだけを移します。アセット（トークン）はそのまま残ります。", "只转出销售账户里的 RVN。资产（代币）留在原处。"],
  "돈이 여러 번에 나눠 들어와서 한 번에 다 못 옮겨요. 옮긴 뒤 한 번 더 눌러 주세요.": ["The money came in many small payments, so it cannot all move at once. Press again after this move.", "お金が何回にも分かれて入っているため、一度に全部は移せません。移した後にもう一度押してください。", "钱是分很多次进来的，一次转不完。转完后请再按一次。"],
  "공개 조회처에서 찾은 돈을 이 컴퓨터 노드로 하나하나 다시 확인했어요.": ["Money found on the public explorer was checked again, one by one, with this computer's node.", "公開エクスプローラーで見つけたお金を、このパソコンのノードで一つずつ確認し直しました。", "在公开浏览器找到的钱，已用这台电脑的节点逐笔重新确认。"],
  "옮기기": ["Move", "移す", "转出"],
  "옮기는 중…": ["Moving…", "移しています…", "正在转出…"],
  "지갑 암호를 넣어 주세요.": ["Enter your wallet password.", "ウォレットのパスワードを入力してください。", "请输入钱包密码。"],
  "옮겼어요. 몇 분 뒤 최근 거래에 보여요.": ["Moved. It will show in Recent transactions in a few minutes.", "移しました。数分後に最近の取引に表示されます。", "已转出。几分钟后会出现在最近交易中。"],
  "거래 번호 {0}": ["Transaction {0}", "取引番号 {0}", "交易编号 {0}"],
  "판매 계정 금액은 확정되면 줄어요.": ["The sales account amount goes down once it is confirmed.", "販売アカウントの金額は確定すると減ります。", "确认后销售账户金额会减少。"],
  "판매 계정 돈을 확인하지 못했어요. 노드가 켜져 있고 끝까지 따라잡았는지 확인해 주세요.": ["Could not check the sales account money. Make sure the node is running and fully caught up.", "販売アカウントのお金を確認できませんでした。ノードが起動していて最後まで同期しているか確認してください。", "无法确认销售账户里的钱。请确认节点已开启并已完全同步。"],
  "판매 계정을 먼저 지갑 암호로 한 번 봐 주세요.": ["Please view the sales account once with your wallet password first.", "まずウォレットのパスワードで販売アカウントを一度見てください。", "请先用钱包密码查看一次销售账户。"],
  "옮길 RVN이 없어요. 확정된 돈만 옮길 수 있어요.": ["There is no RVN to move. Only confirmed money can be moved.", "移せるRVNがありません。確定したお金だけ移せます。", "没有可转出的 RVN。只能转出已确认的钱。"],
  "옮길 돈이 너무 적어요(수수료를 빼면 0.01 RVN보다 적어요).": ["The amount is too small (less than 0.01 RVN after the fee).", "移す金額が少なすぎます（手数料を引くと0.01 RVN未満です）。", "金额太少（扣除手续费后少于 0.01 RVN）。"],
  "수수료가 옮길 돈에 비해 너무 커서 멈췄어요. 돈이 조금 더 모이면 옮겨 주세요.": ["Stopped because the fee is too large compared to the amount. Move it once a bit more has come in.", "移す金額に比べて手数料が大きすぎるため止めました。もう少したまってから移してください。", "手续费相对金额太高，已停止。等钱再多一些再转出。"],
  "금액이 바뀌었어요. 다시 확인해 주세요.": ["The amount changed. Please check again.", "金額が変わりました。もう一度確認してください。", "金额已变化，请重新确认。"],
  "이미 옮기는 중이에요. 잠시만 기다려 주세요.": ["Already moving. Please wait a moment.", "すでに移しています。少しお待ちください。", "正在转出，请稍候。"],
  "옮기는 거래를 만들지 못했어요. 잠시 뒤 다시 해 주세요.": ["Could not build the transfer. Please try again in a moment.", "移す取引を作れませんでした。少ししてからもう一度お試しください。", "无法生成转出交易，请稍后再试。"],
  "판매 계정 열쇠가 저장된 주소와 맞지 않아서 멈췄어요. 아무것도 보내지 않았어요. 「이 컴퓨터에서 지우기」 뒤 「판매 계정 보기」로 다시 저장해 주세요.": ["Stopped because the sales account key does not match the saved addresses. Nothing was sent. Press “Remove from this computer”, then save again with “View sales account”.", "販売アカウントの鍵が保存したアドレスと合わないため止めました。何も送っていません。「このパソコンから消す」の後、「販売アカウントを見る」でもう一度保存してください。", "销售账户密钥与保存的地址不符，已停止。没有发送任何东西。请先“从这台电脑删除”，再用“查看销售账户”重新保存。"],
  "서명하지 못했어요. 아무것도 보내지 않았어요. 잠시 뒤 다시 해 주세요.": ["Could not sign. Nothing was sent. Please try again in a moment.", "署名できませんでした。何も送っていません。少ししてからもう一度お試しください。", "无法签名。没有发送任何东西。请稍后再试。"],
  "보냈는지 확인하지 못했어요. 다시 누르지 말고 몇 분 뒤 최근 거래를 확인해 주세요.": ["Could not confirm whether it was sent. Do not press again; check Recent transactions in a few minutes.", "送ったか確認できませんでした。もう一度押さずに、数分後に最近の取引を確認してください。", "无法确认是否已发送。请不要再按，几分钟后查看最近交易。"],
  "앱이 잠겨서 멈췄어요. 아무것도 보내지 않았어요.": ["Stopped because the app was locked. Nothing was sent.", "アプリがロックされたため止めました。何も送っていません。", "应用已锁定，已停止。没有发送任何东西。"],
  "판매 계정을 열지 못했어요. 암호가 설정된 12단어 지갑과 노드 상태를 확인해 주세요.": ["Could not open the sales account. Check that this is a password-protected 12-word wallet and that the node is running.", "販売アカウントを開けませんでした。パスワード設定済みの12単語ウォレットか、ノードの状態を確認してください。", "无法打开销售账户。请确认这是设置了密码的 12 词钱包，并检查节点状态。"],
  "저장해 둔 판매 계정 주소가 지금 지갑 것이 아니에요. 지갑 암호로 한 번 다시 보기를 눌러 주세요.": ["The saved sales account addresses do not belong to the current wallet. Press view again once with your wallet password.", "保存した販売アカウントのアドレスは今のウォレットのものではありません。ウォレットのパスワードでもう一度見るを押してください。", "保存的销售账户地址不属于当前钱包。请用钱包密码重新查看一次。"],
  "금액을 확인하지 못했어요. 메인넷 동기화와 주소 색인을 확인해 주세요. 확인 실패는 잔액 0이 아니에요.": ["Could not check the amount. Check mainnet sync and the address index. A failed check does not mean the balance is 0.", "金額を確認できませんでした。メインネットの同期とアドレスインデックスを確認してください。確認失敗は残高0ではありません。", "无法确认金额。请检查主网同步和地址索引。确认失败不代表余额为 0。"],
};
for (const [source, values] of Object.entries(SALES_SWEEP_COPY)) {
  (["en", "ja", "zh"] as const).forEach((language, index) => { DICT[language][source] ??= values[index]; });
}
// 12-03 지갑 이사 — 처음부터 보이는 글자만 여기(단추·시트 제목·단계·만든 곳 한 줄). 나머지는 화면을 열 때 src/wallet-move-copy.ts.
const WALLET_MOVE_STATIC_COPY: Record<string, [string, string, string]> = {
  "지갑 이사": ["Move wallet", "ウォレットの引っ越し", "钱包搬家"],
  "지갑 이사 단계": ["Wallet move steps", "ウォレット引っ越しの手順", "钱包搬家步骤"],
  "새 단어": ["New words", "新しい単語", "新助记词"],
  "옮기기": ["Move", "移す", "转移"],
  "비었는지 확인": ["Check it's empty", "空か確認", "确认已清空"],
  "바꾸기": ["Switch", "切り替え", "切换"],
};
for (const [source, values] of Object.entries(WALLET_MOVE_STATIC_COPY)) {
  (["en", "ja", "zh"] as const).forEach((language, index) => { DICT[language][source] ??= values[index]; });
}
// 12-03 결제 QR(src/pay-qr-copy.ts) — 이미 있는 낱말은 그대로.
for (const [source, values] of Object.entries(PAY_QR_COPY)) {
  (["en", "ja", "zh"] as const).forEach((language, index) => { DICT[language][source] ??= values[index]; });
}
// 12-01 경매(src/auction-copy.ts) — 이미 있는 낱말은 그대로 두고 빠진 것만 채운다.
for (const [source, values] of Object.entries(AUCTION_COPY)) {
  (["en", "ja", "zh"] as const).forEach((language, index) => { DICT[language][source] ??= values[index]; });
}
// 12-02 출시판 ① 거래 한 바퀴(src/bundle1-copy.ts) — 결제 확인 시트·서명 확인·되팔기·열린 장터 입구·손님 쪽지·레일. 이미 있는 낱말은 그대로.
for (const [source, values] of Object.entries(BUNDLE1_COPY)) {
  (["en", "ja", "zh"] as const).forEach((language, index) => { DICT[language][source] ??= values[index]; });
}
// 12-17 별빛 겉모습(src/starlight-copy.ts) — 날씨와 특별한 날. 이미 있는 낱말은 그대로.
for (const [source, values] of Object.entries(STARLIGHT_COPY)) {
  (["en", "ja", "zh"] as const).forEach((language, index) => { DICT[language][source] ??= values[index]; });
}
// 12-02 v3 열린 장터(src/open-market-copy.ts) — open-market.ts 의 모든 글 · #page-market 고정 글.
for (const [source, values] of Object.entries(OPEN_MARKET_COPY)) {
  (["en", "ja", "zh"] as const).forEach((language, index) => { DICT[language][source] ??= values[index]; });
}
// 12-06 자고 있어도 팔기 판매 창구 카드(src/auto-deliver-copy.ts) — 이미 있는 낱말은 그대로.
for (const [source, values] of Object.entries(AUTO_DELIVER_COPY)) {
  (["en", "ja", "zh"] as const).forEach((language, index) => { DICT[language][source] ??= values[index]; });
}
// 12-07 판매자 「오늘」 화면(src/seller-today-copy.ts) — 이미 있는 낱말은 그대로.
for (const [source, values] of Object.entries(SELLER_TODAY_COPY)) {
  (["en", "ja", "zh"] as const).forEach((language, index) => { DICT[language][source] ??= values[index]; });
}
// 12-07 장터 「중고」 칸(src/used-market-copy.ts) — 이미 있는 낱말은 그대로.
for (const [source, values] of Object.entries(USED_MARKET_COPY)) {
  (["en", "ja", "zh"] as const).forEach((language, index) => { DICT[language][source] ??= values[index]; });
}
// 12-07 곡 받는 주소 「자동」(src/song-payto-copy.ts) — 이미 있는 낱말은 그대로.
for (const [source, values] of Object.entries(SONG_PAYTO_COPY)) {
  (["en", "ja", "zh"] as const).forEach((language, index) => { DICT[language][source] ??= values[index]; });
}
// 12-14 데스크탑 곡 팔기(src/song-sell-copy.ts) — 이미 있는 낱말은 그대로.
for (const [source, values] of Object.entries(SONG_SELL_COPY)) {
  (["en", "ja", "zh"] as const).forEach((language, index) => { DICT[language][source] ??= values[index]; });
}
// 12-17 노래·책·파일 올려 팔기 · 장터 「노래」 장르·주간 순위(src/sell-all-copy.ts) — 이미 있는 낱말은 그대로.
for (const [source, values] of Object.entries(SELL_ALL_COPY)) {
  (["en", "ja", "zh"] as const).forEach((language, index) => { DICT[language][source] ??= values[index]; });
}
// 12-09 AI 연결(MCP) 설정 카드 · AI 초안 확인 칸(src/mcp-local-copy.ts) — 이미 있는 낱말은 그대로.
for (const [source, values] of Object.entries(MCP_LOCAL_COPY)) {
  (["en", "ja", "zh"] as const).forEach((language, index) => { DICT[language][source] ??= values[index]; });
}
// 12-16 「채굴」 카드(src/mining-copy.ts) — 이미 있는 낱말은 그대로.
for (const [source, values] of Object.entries(MINING_COPY)) {
  (["en", "ja", "zh"] as const).forEach((language, index) => { DICT[language][source] ??= values[index]; });
}
