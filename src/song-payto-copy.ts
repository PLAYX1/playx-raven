/* 12-07 곡 받는 주소 「자동」(src/song-payto.ts · index.html #sp-card) — 영·일·중.
 * 유럽어 여섯은 사전에 없으면 영어로 나온다. */
export const SONG_PAYTO_COPY: Record<string, [string, string, string]> = {
  "집 곡 받는 주소": ["Receiving addresses for house songs", "ハウス曲の受け取りアドレス", "自家歌曲的收款地址"],
  "곡마다 받는 주소를 따로 둬요. 주소는 이 컴퓨터 지갑이 만들고, 공개 주소만 내 이야기 열쇠로 서명해 올려요.": [
    "Each song gets its own receiving address. This computer's wallet makes the addresses, and only the public addresses are posted, signed with your talk key.",
    "曲ごとに受け取りアドレスを分けます。アドレスはこのコンピューターのウォレットが作り、公開アドレスだけを自分のトーク鍵で署名して載せます。",
    "每首歌用各自的收款地址。地址由这台电脑的钱包生成，只把公开地址用你的聊天密钥签名后发布。",
  ],
  "돈은 구매자 → 내 지갑으로 곧장 와요. 주소가 바뀌어도 옛 주소로 온 돈은 이 지갑에 그대로 있어요.": [
    "Money goes straight from the buyer to your wallet. Even if an address changes, money sent to the old one stays in this wallet.",
    "お金は購入者から自分のウォレットへ直接届きます。アドレスが変わっても、前のアドレスに届いたお金はこのウォレットにそのまま残ります。",
    "钱从买家直接到你的钱包。即使地址换了，打到旧地址的钱也仍在这个钱包里。",
  ],
  "이 주소들은 12단어에서 나와요. 12단어로 되살리면 받은 돈도 다시 보여요.": [
    "These addresses come from your 12 words. Restore with the 12 words and the money received shows up again.",
    "これらのアドレスは12単語から作られます。12単語で復元すれば、受け取ったお金もまた表示されます。",
    "这些地址由 12 个助记词派生。用 12 个词恢复后，收到的钱也会重新显示。",
  ],
  "12단어에서 나오지 않은 주소가 있어요 → 지갑 파일 백업을 꼭 같이 두세요.": [
    "Some addresses do not come from your 12 words → keep a wallet file backup as well.",
    "12単語から作られていないアドレスがあります → ウォレットファイルのバックアップも必ず残してください。",
    "有些地址不是由 12 个词派生的 → 请务必同时保留钱包文件备份。",
  ],
  "주소 만들기": ["Make addresses", "アドレスを作る", "生成地址"],
  "만드는 중…": ["Making…", "作成中…", "生成中…"],
  "사이트에 연결됨": ["Linked on the site", "サイトに接続済み", "已连接到网站"],
  "올림 · 사이트 반영 전": ["Posted · not on the site yet", "掲載済み · サイト反映前", "已发布 · 网站尚未更新"],
  "주소 있음 · 올리기 전": ["Address ready · not posted", "アドレスあり · 掲載前", "已有地址 · 尚未发布"],
  "주소 만들기 전": ["No address yet", "アドレス作成前", "尚未生成地址"],
  "{0}곡의 받는 주소가 아직 없어요. 한 번 누르면 곡마다 만들어 올려요.": [
    "{0} songs have no receiving address yet. One press makes and posts one for each.",
    "{0}曲の受け取りアドレスがまだありません。一度押すと曲ごとに作って載せます。",
    "还有 {0} 首歌没有收款地址。按一次就会为每首歌生成并发布。",
  ],
  "{0}곡 주소를 올렸어요. 사이트에는 다음 반영 때 들어가요.": [
    "Posted addresses for {0} songs. The site picks them up at its next update.",
    "{0}曲のアドレスを載せました。サイトには次の反映で入ります。",
    "已发布 {0} 首歌的地址。网站会在下次更新时采用。",
  ],
  "모든 곡에 받는 주소가 있어요.": ["Every song has a receiving address.", "すべての曲に受け取りアドレスがあります。", "每首歌都有收款地址了。"],
  "지금은 하지 못했어요 → {0}": ["Could not do that right now → {0}", "今はできませんでした → {0}", "现在没能完成 → {0}"],
};
