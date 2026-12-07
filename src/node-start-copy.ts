/* 「RVN 노드」 켜지는 중·장부 받는 중·바빠서 늦음(node-start.ts · node_boot.rs) 문구 — [영어, 일본어, 중국어].
 * 열쇠는 한국어 원문 그대로. 이미 사전에 있는 같은 한국어는 덮지 않는다(dict.ts 에서 ??= 로 넣는다).
 * 유럽어 여섯은 이 파일에 없다 → 영어로 내려간다. */
export const NODE_START_COPY: Record<string, [string, string, string]> = {
  "켜기 시작": ["starting up", "起動開始", "开始启动"],
  "블록 목록 읽는 중": ["reading the block list", "ブロック一覧を読み込み中", "正在读取区块列表"],
  "장부(코인 상태) 여는 중": ["opening the ledger (coin state)", "台帳（コインの状態）を開いています", "正在打开账本（币状态）"],
  "자산 장부 여는 중": ["opening the asset ledger", "アセット台帳を開いています", "正在打开资产账本"],
  "장부를 처음부터 다시 훑는 중": ["re-reading the ledger from the beginning", "台帳を最初から読み直しています", "正在从头重新读取账本"],
  "장부를 정리하는 중": ["tidying the ledger", "台帳を整理しています", "正在整理账本"],
  "최근 블록 확인하는 중": ["checking recent blocks", "最近のブロックを確認中", "正在检查最近的区块"],
  "블록을 확인하는 중": ["checking blocks", "ブロックを確認中", "正在检查区块"],
  "지갑 파일 확인하는 중": ["checking the wallet file", "ウォレットファイルを確認中", "正在检查钱包文件"],
  "지갑 기록 다시 훑는 중": ["re-scanning wallet history", "ウォレットの履歴を読み直しています", "正在重新扫描钱包记录"],
  "지갑 여는 중": ["opening the wallet", "ウォレットを開いています", "正在打开钱包"],
  "지갑을 여는 중": ["opening the wallet", "ウォレットを開いています", "正在打开钱包"],
  "오래된 블록 정리하는 중": ["clearing out old blocks", "古いブロックを整理中", "正在清理旧区块"],
  "네트워크 연결 준비하는 중": ["getting the network connection ready", "ネットワーク接続を準備中", "正在准备网络连接"],
  "메시지 채널 훑는 중": ["scanning message channels", "メッセージチャンネルを読み込み中", "正在扫描消息频道"],
  "따라잡는 중": ["catching up", "同期中", "正在同步"],
  "꺼지는 중": ["shutting down", "終了中", "正在关闭"],
  "{0}초": ["{0}s", "{0}秒", "{0}秒"],
  "{0}째": ["for {0}", "{0}経過", "已 {0}"],
  "{0}시간 {1}분": ["{0}h {1}m", "{0}時間{1}分", "{0}小时{1}分钟"],
  "약 {0}분": ["about {0} min", "約{0}分", "约 {0} 分钟"],
  "약 {0}시간": ["about {0} hours", "約{0}時間", "约 {0} 小时"],
  "약 {0}일": ["about {0} days", "約{0}日", "约 {0} 天"],
  "노드가 켜지는 중 · {0} (디스크가 느리면 몇 분 걸려요)": [
    "The node is starting · {0} (a slow disk can take a few minutes)",
    "ノードを起動中 · {0}（ディスクが遅いと数分かかります）",
    "节点正在启动 · {0}（磁盘较慢时需要几分钟）"],
  "켜진 지 {0}째": ["Running for {0}", "起動して{0}", "已运行 {0}"],
  "마지막 기록 {0} 전": ["last log line {0} ago", "最後の記録は{0}前", "最后一条记录在 {0} 前"],
  "이미 받아 둔 장부를 여는 데는 보통 몇 분이고, 느린 디스크는 더 걸려요. 처음 켠 컴퓨터는 그다음에 장부 전체(40GB 넘음)를 내려받는데, 컴퓨터와 인터넷에 따라 몇 시간에서 하루 넘게 걸려요. 컴퓨터를 끄지 말고 이 앱을 켜 두세요.": [
    "Opening a ledger you already have usually takes a few minutes, longer on a slow disk. A computer starting for the first time then downloads the whole ledger (over 40GB), which takes from a few hours to more than a day depending on the computer and the connection. Keep the computer on and this app open.",
    "すでに受け取った台帳を開くのは通常数分で、遅いディスクではもっとかかります。初めて起動したパソコンは、そのあと台帳全体（40GB以上）をダウンロードします。パソコンと回線によって数時間から1日以上かかります。パソコンの電源を切らず、このアプリを開いたままにしてください。",
    "打开已下载的账本通常需要几分钟，磁盘较慢时更久。首次启动的电脑随后会下载整个账本（超过 40GB），视电脑和网络情况需要几小时到一天以上。请不要关闭电脑，并保持此应用打开。"],
  "노드 기록이 {0}째 그대로예요 · 마지막 단계: {1}": [
    "The node log has not moved for {0} · last step: {1}",
    "ノードの記録が{0}のあいだ変わっていません · 最後の段階: {1}",
    "节点记录已 {0} 没有变化 · 最后阶段：{1}"],
  "장부를 받는 중입니다": ["Downloading the ledger", "台帳を受け取っています", "正在下载账本"],
  "장부 받는 중 {0}%": ["Downloading the ledger {0}%", "台帳を受信中 {0}%", "正在下载账本 {0}%"],
  "장부 받는 중 {0}% · 블록 {1} / {2}": ["Downloading the ledger {0}% · block {1} / {2}", "台帳を受信中 {0}% · ブロック {1} / {2}", "正在下载账本 {0}% · 区块 {1} / {2}"],
  "장부 받는 중 {0}% · 블록 {1}": ["Downloading the ledger {0}% · block {1}", "台帳を受信中 {0}% · ブロック {1}", "正在下载账本 {0}% · 区块 {1}"],
  "아직 다른 노드와 연결 중이에요": ["Still connecting to other nodes", "まだ他のノードに接続しています", "仍在连接其他节点"],
  "아직 다른 노드와 연결 중이에요 (연결 {0}곳)": ["Still connecting to other nodes ({0} connected)", "まだ他のノードに接続しています（接続 {0}件）", "仍在连接其他节点（已连接 {0} 个）"],
  "{0} 까지의 장부를 받았어요": ["Ledger received up to {0}", "{0} までの台帳を受け取りました", "已下载到 {0} 的账本"],
  "남은 시간 {0} (컴퓨터·인터넷에 따라 달라져요)": [
    "{0} left (depends on the computer and the connection)",
    "残り{0}（パソコンと回線によって変わります）",
    "还需{0}（视电脑和网络而定）"],
  "남은 시간은 재는 중이에요": ["Still measuring the time left", "残り時間を計測中です", "正在估算剩余时间"],
  "노드는 켜져 있어요. 장부를 받느라 바빠서 화면 물음에 답이 늦을 뿐이에요.": [
    "The node is on. It is busy downloading the ledger, so it answers this screen slowly.",
    "ノードは起動しています。台帳の受信で忙しく、画面への応答が遅れているだけです。",
    "节点已启动。它正忙于下载账本，所以回应此画面较慢。"],
  "처음에는 레이븐코인 장부 전체(40GB 넘음)를 내려받아 하나씩 확인해요. 컴퓨터와 인터넷에 따라 몇 시간에서 하루 넘게 걸려요. 컴퓨터를 끄지 말고 이 앱을 켜 두세요. 다 받으면 잔액이 나옵니다. 껐다 켜도 받은 데서 이어서 받아요.": [
    "The first time, the node downloads the whole Ravencoin ledger (over 40GB) and checks it block by block. This takes from a few hours to more than a day depending on the computer and the connection. Keep the computer on and this app open. Your balance appears when it finishes. If you turn it off, it continues from where it stopped.",
    "初回はレイブンコインの台帳全体（40GB以上）をダウンロードして一つずつ確認します。パソコンと回線によって数時間から1日以上かかります。パソコンの電源を切らず、このアプリを開いたままにしてください。終わると残高が表示されます。電源を切っても、受け取ったところから続きます。",
    "首次使用时会下载整个 Ravencoin 账本（超过 40GB）并逐个核对。视电脑和网络情况需要几小时到一天以上。请不要关闭电脑，并保持此应用打开。完成后会显示余额。关闭后再打开，会从已下载的位置继续。"],
  "노드 기록이 {0}째 그대로예요 · 블록 {1} 에서 멈춘 것 같아요": [
    "The node log has not moved for {0} · it seems stopped at block {1}",
    "ノードの記録が{0}のあいだ変わっていません · ブロック {1} で止まっているようです",
    "节点记录已 {0} 没有变化 · 似乎停在区块 {1}"],
  "노드 기록이 {0}째 그대로예요": ["The node log has not moved for {0}", "ノードの記録が{0}のあいだ変わっていません", "节点记录已 {0} 没有变化"],
  "다른 노드와 연결이 0곳이에요. 인터넷 연결을 확인해 주세요.": [
    "Connected to 0 other nodes. Please check the internet connection.",
    "他のノードとの接続が0件です。インターネット接続を確認してください。",
    "与其他节点的连接为 0 个。请检查网络连接。"],
  "노드가 바빠서 답이 늦어요": ["The node is busy and slow to answer", "ノードが忙しく、応答が遅れています", "节点繁忙，回应较慢"],
  "노드는 켜져 있어요. 하던 일을 마치면 잔액과 상태가 다시 나와요.": [
    "The node is on. Your balance and status come back when it finishes what it is doing.",
    "ノードは起動しています。作業が終わると残高と状態がまた表示されます。",
    "节点已启动。它完成手头的工作后，余额和状态会重新显示。"],
  "컴퓨터를 끄지 말고 이 앱을 켜 두세요.": ["Keep the computer on and this app open.", "パソコンの電源を切らず、このアプリを開いたままにしてください。", "请不要关闭电脑，并保持此应用打开。"],
  "디스크 남은 공간이 {0}GB예요. 장부를 받다가 모자라면 노드가 멈춰요. 공간을 비워 주세요.": [
    "Only {0}GB of disk space is left. If it runs out while downloading the ledger, the node stops. Please free some space.",
    "ディスクの空きが{0}GBです。台帳の受信中に足りなくなるとノードが止まります。空きを増やしてください。",
    "磁盘剩余空间为 {0}GB。下载账本时如果空间不足，节点会停止。请腾出空间。"],
  "잔액은 장부를 다 받으면 나와요 · 지금: {0}": [
    "Your balance appears once the ledger is fully downloaded · now: {0}",
    "残高は台帳をすべて受け取ると表示されます · いま: {0}",
    "账本全部下载完成后会显示余额 · 当前：{0}"],
  "노드가 바빠서 답이 늦어요. 잠시 뒤 다시 읽어요.": [
    "The node is busy and slow to answer. Reading again shortly.",
    "ノードが忙しく、応答が遅れています。少ししてからもう一度読み込みます。",
    "节点繁忙，回应较慢。稍后会再次读取。"],
  "지갑은 노드가 켜지면 열려요 · 지금: {0}": [
    "The wallet opens once the node has started · now: {0}",
    "ウォレットはノードが起動すると開きます · いま: {0}",
    "节点启动后钱包才能打开 · 当前：{0}"],
  "기록이 5분 넘게 멈춰 있어요 — 「이 컴퓨터 → RVN 노드」에서 알려 주세요": [
    "The log has not moved for over 5 minutes — please report it from This computer → RVN node",
    "記録が5分以上止まっています —「このパソコン → RVNノード」から知らせてください",
    "记录已超过 5 分钟没有变化 — 请在「这台电脑 → RVN 节点」中告知"],
  "노드가 켜져 있는데 기록이 {0}째 그대로예요.": [
    "The node is on, but its log has not moved for {0}.",
    "ノードは起動していますが、記録が{0}のあいだ変わっていません。",
    "节点已启动，但记录已 {0} 没有变化。"],
  "확인하실 것 — ① 인터넷 연결 ② 이 컴퓨터의 남은 디스크 공간 ③ 노드 껐다 켜기. 껐다 켜도 받은 데서 이어서 받아요.": [
    "Things to check — ① the internet connection ② free disk space on this computer ③ turning the node off and on. It continues from where it stopped.",
    "確認すること — ① インターネット接続 ② このパソコンのディスクの空き ③ ノードの再起動。再起動しても、受け取ったところから続きます。",
    "请检查 — ① 网络连接 ② 这台电脑的剩余磁盘空间 ③ 重启节点。重启后会从已下载的位置继续。"],
  "장부 끝이 어디인지 아직 몰라요. 다른 노드와 연결되면 받을 양이 나와요. 처음 받는 데는 컴퓨터와 인터넷에 따라 몇 시간에서 하루 넘게 걸려요.": [
    "The node does not know yet where the ledger ends. Once it connects to other nodes, the amount to download appears. The first download takes from a few hours to more than a day depending on the computer and the connection.",
    "台帳の終わりがまだ分かりません。他のノードに接続すると、受け取る量が表示されます。初回の受信はパソコンと回線によって数時間から1日以上かかります。",
    "还不知道账本的末端在哪里。连接到其他节点后会显示需要下载的量。首次下载视电脑和网络情况需要几小时到一天以上。"],
  "장부를 다 받으면 나와요": ["Appears once the ledger is downloaded", "台帳をすべて受け取ると表示されます", "账本下载完成后显示"],
  "기록과 함께 알리기": ["Report with logs", "記録と一緒に知らせる", "附带记录上报"],
};
