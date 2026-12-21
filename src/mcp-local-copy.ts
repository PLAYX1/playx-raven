/* 12-09 「AI 연결(MCP)」 설정 카드 · AI 초안 확인 칸(src/mcp-local.ts · src/arcade-upload.ts) — 영·일·중.
 * 유럽어 여섯은 사전에 없으면 영어로 나온다. */
export const MCP_LOCAL_COPY: Record<string, [string, string, string]> = {
  "AI 연결(MCP)": ["AI connection (MCP)", "AI接続(MCP)", "AI 连接(MCP)"],
  "켜면 이 컴퓨터의 AI 도구(Claude Code 등)가 게임이나 곡 초안을 확인 대기 줄에 넣을 수 있어요. 올리기는 언제나 여기서 내가 미리보기를 보고 눌러야 해요. 서명·보내기·열쇠·잔액·쪽지는 AI에게 열지 않아요.": [
    "When on, AI tools on this computer (Claude Code and others) can put game or song drafts in the confirmation queue. Uploading always needs you to watch the preview and press the button here. Signing, sending, keys, balances and messages are never opened to the AI.",
    "オンにすると、このコンピューターのAIツール(Claude Codeなど)がゲームや曲の下書きを確認待ちの列に入れられます。アップロードはいつもここで自分がプレビューを見て押す必要があります。署名・送金・鍵・残高・メッセージはAIに開きません。",
    "打开后，这台电脑上的 AI 工具(Claude Code 等)可以把游戏或歌曲草稿放进待确认队列。上传始终需要你在这里看过预览后亲自按下。签名、发送、密钥、余额和消息都不对 AI 开放。",
  ],
  "연결 주소": ["Address", "接続アドレス", "连接地址"],
  "토큰": ["Token", "トークン", "令牌"],
  "끌 때 버리고, 켤 때마다 새로 만들어요. 다른 사람에게 보여 주지 마세요.": [
    "Thrown away when you turn it off, and made new each time you turn it on. Do not show it to anyone.",
    "オフにすると捨て、オンにするたびに新しく作ります。他の人に見せないでください。",
    "关闭时丢弃，每次打开都会重新生成。请不要给别人看。",
  ],
  "Claude Code 등록 명령": ["Claude Code setup command", "Claude Code 登録コマンド", "Claude Code 注册命令"],
  "받는 폴더": ["Inbox folder", "受け取りフォルダー", "接收文件夹"],
  "AI가 게임이나 곡 폴더를 이 안에 만들어요.": ["The AI makes game or song folders inside this one.", "AIはこの中にゲームや曲のフォルダーを作ります。", "AI 会在这里面创建游戏或歌曲文件夹。"],
  "폴더 열기": ["Open folder", "フォルダーを開く", "打开文件夹"],
  "AI 연결을 껐어요. 토큰은 버렸어요.": ["AI connection is off. The token was thrown away.", "AI接続をオフにしました。トークンは捨てました。", "已关闭 AI 连接，令牌已丢弃。"],
  "등록 명령을 복사했어요.": ["Setup command copied.", "登録コマンドをコピーしました。", "已复制注册命令。"],
  "복사하지 못했어요.": ["Could not copy.", "コピーできませんでした。", "无法复制。"],
  "AI가 넣은 게임 초안이 확인을 기다려요.": ["A game draft from the AI is waiting for your check.", "AIが入れたゲームの下書きが確認を待っています。", "AI 放入的游戏草稿正在等待你确认。"],
  "AI가 넣은 초안 {0}개가 확인을 기다려요.": ["{0} AI drafts are waiting for review.", "AIの下書き{0}件が確認を待っています。", "有 {0} 份 AI 草稿等待确认。"],
  "AI가 넣은 곡 초안이 확인을 기다려요.": ["An AI song draft is waiting for review.", "AIの曲の下書きが確認を待っています。", "有一份 AI 歌曲草稿等待确认。"],
  "AI로 만든 곡 초안": ["AI-made song draft", "AIで作った曲の下書き", "AI 制作的歌曲草稿"],
  "함께 공개할 가사 보기": ["Review lyrics that will be public", "一緒に公開する歌詞を見る", "查看将一同公开的歌词"],
  "곡 초안 버리기": ["Discard song draft", "曲の下書きを破棄", "丢弃歌曲草稿"],
  "곡 초안을 열지 못했어요. 판매자 모드와 파일을 확인해 주세요.": ["Could not open the song draft. Check seller mode and the files.", "曲の下書きを開けません。販売者モードとファイルを確認してください。", "无法打开歌曲草稿。请检查卖家模式和文件。"],
  "곡 초안을 확인할 수 없어요. 다시 열어 주세요.": ["Could not verify the song draft. Open it again.", "曲の下書きを確認できません。もう一度開いてください。", "无法验证歌曲草稿。请重新打开。"],
};
