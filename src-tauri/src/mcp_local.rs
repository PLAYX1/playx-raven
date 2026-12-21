//! 12-09 이 컴퓨터 「AI 연결(MCP)」 창구 첫 판 — AI(Claude Code 등)가 게임·곡 **초안**을 확인 대기 줄에 넣는다. (대표 확인 12-09 「좋다」 · 페이블 판정)
//!
//! 길: AI → `POST http://127.0.0.1:8792/mcp`(MCP Streamable HTTP · JSON-RPC 2.0: initialize · tools/list · tools/call)
//!   → 새 길이 아니라 arcade_phone.rs 의 같은 일감 줄에 `source = "mcp"`, 상태 `needs-confirm` 으로 넣는다.
//!   → 이 컴퓨터 「게임 올리기」 확인 화면에서 **사람이** 미리보기를 열고 · 「내가 만들었거나 팔 권리가 있어요」를 체크하고 · 누를 때만 IPFS 붙잡기·서명·릴레이.
//!   → 곡은 기존 곡 판매 확인 카드에서 권리를 체크하고 눌러야 올린다. 그 직전에 파일을 모두 다시 잰다.
//! 도구는 딱 다섯: get_rules · check_game(folder) · prepare_game_draft(folder,title,description,genre,price) · prepare_song_draft(folder) · draft_status(id).
//! 🔴 만들지 않는 것: 서명·보내기·발행·재발행·IPFS 붙잡기·릴레이 게시 · 키·복구 단어·잔액·주소·쪽지·주소록 읽기 · 자동 승인 · 「항상 허용」.
//! 🔴 파일은 선으로 받지 않는다(base64 없음). AI 는 앱이 정한 「받는 폴더」(앱 자료 폴더/ai-inbox) 안 하위 폴더에 파일을 두고 그 **이름만** 보낸다.
//!    이름은 safe_path 한 칸(/ 없음 · .. 없음 · 숨김 없음) · 받는 폴더와 그 하위 폴더가 링크면 거절 · 안쪽 링크는 scan_dir 이 그대로 거절.
//!    넣을 때 앱 자리로 **옮겨 담고 다시 잰다** — 사람이 본 파일과 올라가는 파일이 같게(arcade_pin_folder 가 한 번 더 잰다).
//! 🔴 문지기(순서대로): Host 정확히 `127.0.0.1:8792` 하나 · 프록시 머리 거절 · Origin 머리가 있으면 거절(브라우저 페이지는 못 부른다)
//!    · 꺼져 있으면 거절 · Bearer 토큰(켤 때마다 새 192비트 · 끄면 버림 · 파일에 안 남김) · Content-Type application/json 만 · 앱이 잠겨 있으면 거절.
//!    CORS 머리는 내지 않는다. 127.0.0.1 에만 묶는다(8790 라우터·0.0.0.0·터널에 얹지 않는다). 기본 꺼짐 — 앱을 다시 켜면 꺼진 채로 시작한다.
//! 🔴 한도는 폰 올리기 그대로(arcade_phone.rs): 게임 모두 30MB · 파일 500개 · 기다리는 초안 3건 · 30분.
mod song;
use axum::{body::Bytes, extract::DefaultBodyLimit, http::{HeaderMap, StatusCode}, response::{IntoResponse, Response}, routing::post, Router};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use crate::arcade_phone::{MAX_FILES, MAX_TOTAL, SESSION_TTL_SECS};

pub const PORT: u16 = crate::ports::MCP_LOCAL_PORT;
/// 요청 한 통 상한 — 파일이 선으로 오지 않으니 글만 담긴다.
const BODY_MAX: usize = 64 * 1024;
/// 대기 초안 상한 = 폰 올리기와 같은 3건(arcade_phone MAX_JOBS).
pub const MAX_WAITING: usize = 3;
/// 공유 사이트가 여는 파일 하나 상한(core ARCADE_FILE_MAX 4MB) — 넘으면 확인 화면 검사도 막는다.
const SITE_FILE_MAX: u64 = 4 * 1024 * 1024;
const GENRES: [&str; 12] = ["action", "puzzle", "arcade", "racing", "sports", "rhythm", "board", "adventure", "shooting", "casual", "kids", "other"];
const PROTOCOLS: [&str; 3] = ["2025-06-18", "2025-03-26", "2024-11-05"];
/// 열린 도구 이름 — 이 다섯 말고는 없다(시험이 지킨다).
pub const TOOL_NAMES: [&str; 5] = ["get_rules", "check_game", "prepare_game_draft", "prepare_song_draft", "draft_status"];

struct Running { token: String, stop: tokio::sync::oneshot::Sender<()> }
static RUNNING: Mutex<Option<Running>> = Mutex::new(None);
static START_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
/// 초안 넣기는 한 번에 하나(대기 수 세기·옮겨 담기·청소가 겹치지 않게).
static PREPARE: Mutex<()> = Mutex::new(());

/// AI 가 게임·곡 폴더를 두는 「받는 폴더」 — 앱 자료 폴더 아래 새 폴더.
pub fn inbox_dir() -> PathBuf { crate::paths::app_file("ai-inbox") }
/// 넣은 초안을 옮겨 담는 자리(AI 가 받는 폴더를 바꿔도 사람이 본 것과 같게).
fn drafts_dir() -> PathBuf { crate::paths::app_file("ai-drafts") }
pub fn endpoint() -> String { format!("http://127.0.0.1:{PORT}/mcp") }

fn hex(b: &[u8]) -> String { b.iter().map(|x| format!("{x:02x}")).collect() }
/// 192비트 토큰(48 hex).
fn new_token() -> String { use rand::RngCore; let mut b = [0u8; 24]; rand::rngs::OsRng.fill_bytes(&mut b); hex(&b) }
fn new_id() -> String { use rand::RngCore; let mut b = [0u8; 16]; rand::rngs::OsRng.fill_bytes(&mut b); hex(&b) }
fn same(a: &str, b: &str) -> bool { a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |d, (x, y)| d | (x ^ y)) == 0 }

/// 한 요청을 볼 때의 바깥 사정(시험에서 직접 만든다).
pub struct Ctx { pub token: Option<String>, pub locked: bool, pub inbox: PathBuf, pub drafts: PathBuf }

fn current_ctx() -> Ctx {
    Ctx { token: RUNNING.lock().ok().and_then(|r| r.as_ref().map(|x| x.token.clone())), locked: crate::app_lock::is_locked(), inbox: inbox_dir(), drafts: drafts_dir() }
}

// ── 문지기 ─────────────────────────────────────────────────────────────

fn bearer_ok(headers: &HeaderMap, token: &str) -> bool {
    let mut all = headers.get_all("authorization").iter();
    let (Some(v), None) = (all.next(), all.next()) else { return false };
    let Ok(v) = v.to_str() else { return false };
    v.strip_prefix("Bearer ").is_some_and(|t| token.len() == 48 && same(t, token))
}

fn json_type_ok(headers: &HeaderMap) -> bool {
    let mut all = headers.get_all("content-type").iter();
    let (Some(v), None) = (all.next(), all.next()) else { return false };
    let Ok(v) = v.to_str() else { return false };
    let mut parts = v.split(';');
    let main_ok = parts.next().is_some_and(|m| m.trim().eq_ignore_ascii_case("application/json"));
    // 붙은 값은 charset=utf-8 만 봐준다.
    main_ok && parts.all(|p| p.trim().eq_ignore_ascii_case("charset=utf-8"))
}

fn http_err(code: StatusCode, say: &str) -> (StatusCode, Option<Value>) {
    (code, Some(json!({ "jsonrpc": "2.0", "id": Value::Null, "error": { "code": -32000, "message": say } })))
}

/// 한 요청의 답 — (HTTP 상태, JSON 본문 · None 이면 빈 본문). 시험 가능하게 바깥 사정을 받는다.
pub fn respond(headers: &HeaderMap, body: &[u8], ctx: &Ctx) -> (StatusCode, Option<Value>) {
    if !crate::arcade_preview::host_ok_for(headers, PORT) { return http_err(StatusCode::FORBIDDEN, "host"); }
    if headers.contains_key("origin") { return http_err(StatusCode::FORBIDDEN, "origin"); }
    let Some(token) = ctx.token.as_deref() else { return http_err(StatusCode::SERVICE_UNAVAILABLE, "AI 연결이 꺼져 있어요."); };
    if !bearer_ok(headers, token) { return http_err(StatusCode::UNAUTHORIZED, "토큰이 맞지 않아요."); }
    if !json_type_ok(headers) { return http_err(StatusCode::UNSUPPORTED_MEDIA_TYPE, "Content-Type 은 application/json 만 받아요."); }
    if ctx.locked { return http_err(StatusCode::LOCKED, "레이븐볼트가 잠겨 있어요. 사람이 잠금을 푼 뒤 다시 해 주세요."); }
    let Ok(msg) = serde_json::from_slice::<Value>(body) else {
        return (StatusCode::BAD_REQUEST, Some(json!({ "jsonrpc": "2.0", "id": Value::Null, "error": { "code": -32700, "message": "JSON 을 읽지 못했어요." } })));
    };
    if !msg.is_object() || msg["jsonrpc"] != "2.0" || !msg["method"].is_string() {
        // 묶음(배열)은 받지 않는다(MCP 2025-06-18 에서 빠졌다).
        return (StatusCode::BAD_REQUEST, Some(json!({ "jsonrpc": "2.0", "id": Value::Null, "error": { "code": -32600, "message": "JSON-RPC 요청 하나만 받아요." } })));
    }
    let method = msg["method"].as_str().unwrap_or("");
    let Some(id) = msg.get("id").cloned() else { return (StatusCode::ACCEPTED, None) }; // 알림(initialized 등) — 답 없음
    let ok = |result: Value| (StatusCode::OK, Some(json!({ "jsonrpc": "2.0", "id": id.clone(), "result": result })));
    let fail = |code: i64, say: &str| (StatusCode::OK, Some(json!({ "jsonrpc": "2.0", "id": id.clone(), "error": { "code": code, "message": say } })));
    match method {
        "initialize" => {
            let want = msg["params"]["protocolVersion"].as_str().unwrap_or("");
            let version = if PROTOCOLS.contains(&want) { want } else { PROTOCOLS[0] };
            ok(json!({
                "protocolVersion": version,
                "capabilities": { "tools": { "listChanged": false } },
                "serverInfo": { "name": "ravenvault-local", "version": env!("CARGO_PKG_VERSION") },
                "instructions": "RavenVault desktop, this computer only. You can put a game or song DRAFT into the confirmation queue. Nothing is published until a person opens the preview and presses the button in the RavenVault window. Call get_rules first.",
            }))
        }
        "ping" => ok(json!({})),
        "tools/list" => ok(json!({ "tools": tools() })),
        "tools/call" => {
            let name = msg["params"]["name"].as_str().unwrap_or("");
            let args = msg["params"].get("arguments").cloned().unwrap_or(json!({}));
            if !TOOL_NAMES.contains(&name) { return fail(-32602, "그런 도구는 없어요."); }
            if !args.is_object() { return fail(-32602, "arguments 는 객체여야 해요."); }
            ok(tool_result(call_tool(name, &args, ctx)))
        }
        _ => fail(-32601, "지원하지 않는 요청이에요."),
    }
}

fn tool_result(r: Result<Value, String>) -> Value {
    match r {
        Ok(v) => json!({ "content": [{ "type": "text", "text": v.to_string() }], "structuredContent": v, "isError": false }),
        Err(say) => json!({ "content": [{ "type": "text", "text": say }], "isError": true }),
    }
}

/// 도구 목록 — 다섯뿐.
pub fn tools() -> Value {
    let folder = json!({ "type": "string", "description": "Name of ONE sub-folder directly inside the inbox folder (from get_rules). Letters, digits, dot, underscore, dash only. No paths." });
    json!([
        { "name": "get_rules", "title": "Rules", "description": "Size and file rules, genre list, and the inbox folder where you put a game or song folder.",
          "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false }, "annotations": { "readOnlyHint": true } },
        { "name": "check_game", "title": "Check a game folder", "description": "Checks one game folder in the inbox and returns only the result (file count, size, problems). Publishes nothing.",
          "inputSchema": { "type": "object", "properties": { "folder": folder }, "required": ["folder"], "additionalProperties": false }, "annotations": { "readOnlyHint": true } },
        { "name": "prepare_game_draft", "title": "Put a game draft in the queue",
          "description": "Copies the checked folder into RavenVault and puts it in the confirmation queue as an AI draft. A person must open the preview, tick the rights box and press the button in the RavenVault window; until then nothing is public. Returns the draft id.",
          "inputSchema": { "type": "object", "properties": {
              "folder": folder,
              "title": { "type": "string", "minLength": 1, "maxLength": 80 },
              "description": { "type": "string", "maxLength": 2000 },
              "genre": { "type": "string", "enum": GENRES },
              "price": { "type": "string", "description": "Price per play in RVN as a decimal text, up to 8 decimals. \"0\" = free." } },
            "required": ["folder", "title", "genre", "price"], "additionalProperties": false } },
        { "name": "prepare_song_draft", "title": "Queue one song draft",
          "description": "Stage a finished song folder for human review in RavenVault. See get_rules for the files and metadata.",
          "inputSchema": { "type": "object", "properties": { "folder": folder }, "required": ["folder"], "additionalProperties": false } },
        { "name": "draft_status", "title": "Draft status", "description": "Status of a draft: waiting (for the person), uploaded, or rejected.",
          "inputSchema": { "type": "object", "properties": { "id": { "type": "string" } }, "required": ["id"], "additionalProperties": false }, "annotations": { "readOnlyHint": true } },
    ])
}

fn call_tool(name: &str, a: &Value, ctx: &Ctx) -> Result<Value, String> {
    match name {
        "get_rules" => Ok(rules(ctx)),
        "check_game" => check_game(&ctx.inbox, a["folder"].as_str().unwrap_or("")).map(|c| c.answer()),
        "prepare_game_draft" => prepare(ctx, a),
        "prepare_song_draft" => song::prepare(ctx, a),
        "draft_status" => crate::arcade_phone::mcp_status(a["id"].as_str().unwrap_or("")).ok_or_else(|| "그런 초안이 없어요.".to_string()),
        _ => Err("그런 도구는 없어요.".into()),
    }
}

fn rules(ctx: &Ctx) -> Value {
    json!({
        "song": song::rules(),
        "inbox": ctx.inbox.to_string_lossy(),
        "how": "Make a sub-folder inside the inbox (e.g. star-run), put the game files in it with index.html at the top, then call check_game and prepare_game_draft with that sub-folder name. A person confirms in the RavenVault window.",
        "maxBytes": MAX_TOTAL, "maxFiles": MAX_FILES, "maxFileBytes": SITE_FILE_MAX, "maxWaitingDrafts": MAX_WAITING, "draftMinutes": SESSION_TTL_SECS / 60,
        "fileNames": "Letters, digits, dot, underscore, dash and / between folders. No hidden files (they are skipped), no links, no spaces, no non-ASCII names.",
        "entry": "index.html (or another .html file at the top)",
        "title": "1-80 characters", "description": "0-2000 characters",
        "genres": GENRES,
        "price": "RVN per play as decimal text, up to 8 decimals. \"0\" = free.",
        "fullCheck": "The RavenVault window runs the full shop check (file types, HTML security policy) again before the person can press the button.",
    })
}

// ── 폴더 ───────────────────────────────────────────────────────────────

/// 받는 폴더 안 하위 폴더 하나. 이름은 safe_path 한 칸만 · 받는 폴더와 그 하위 폴더는 링크가 아닌 진짜 폴더.
pub fn inbox_game(inbox: &Path, folder: &str) -> Result<PathBuf, String> {
    if folder.contains('/') || folder.contains('\\') || !crate::arcade_upload::safe_path(folder) {
        return Err("folder 는 받는 폴더 안 하위 폴더 이름 하나만 적어 주세요(영문·숫자·점·밑줄·빼기).".into());
    }
    let im = std::fs::symlink_metadata(inbox).map_err(|_| "받는 폴더가 아직 없어요. 레이븐볼트 설정에서 「폴더 열기」를 눌러 주세요.".to_string())?;
    if im.file_type().is_symlink() || !im.is_dir() { return Err("받는 폴더가 링크라 읽지 않아요.".into()); }
    let p = inbox.join(folder);
    let m = std::fs::symlink_metadata(&p).map_err(|_| format!("받는 폴더 안에 {folder} 폴더가 없어요."))?;
    if m.file_type().is_symlink() { return Err("링크 폴더는 읽지 않아요.".into()); }
    if !m.is_dir() { return Err(format!("{folder} 는 폴더가 아니에요.")); }
    Ok(p)
}

/// 읽기 전에 크기·개수만 센다(링크는 따라가지 않는다) — 30MB·500개를 넘는 폴더는 열어 보지 않는다.
fn precount(root: &Path) -> Result<(), String> {
    let (mut n, mut total) = (0usize, 0u64);
    let mut stack = vec![root.to_path_buf()];
    while let Some(d) = stack.pop() {
        for e in std::fs::read_dir(&d).map_err(|_| "폴더를 읽지 못했어요.".to_string())?.flatten() {
            let Ok(m) = std::fs::symlink_metadata(e.path()) else { continue };
            if m.file_type().is_symlink() { continue; }
            if m.is_dir() { stack.push(e.path()); continue; }
            n += 1; total = total.saturating_add(m.len());
            if n > MAX_FILES { return Err(format!("파일이 너무 많아요({MAX_FILES}개까지).")); }
            if total > MAX_TOTAL { return Err("폴더가 너무 커요(게임 모두 30MB까지).".into()); }
        }
    }
    Ok(())
}

#[derive(Debug)]
pub struct Checked { pub dir: PathBuf, pub scan: Value, pub files: usize, pub bytes: u64, pub problems: Vec<String>, pub warnings: Vec<String>, pub entry: Option<String> }
impl Checked {
    fn answer(&self) -> Value {
        json!({ "ok": self.problems.is_empty(), "files": self.files, "bytes": self.bytes, "entry": self.entry, "problems": self.problems, "warnings": self.warnings })
    }
}

fn is_html(p: &str) -> bool { let l = p.to_ascii_lowercase(); l.ends_with(".html") || l.ends_with(".htm") }

/// 검사 — 앱이 파일에서 직접 잰 값(scan_dir 그대로: 숨김 건너뜀 · 링크·나쁜 이름 거절).
pub fn check_dir(dir: &Path) -> Result<Checked, String> {
    precount(dir)?;
    let scan = crate::arcade_upload::scan_answer(dir)?;
    let files = scan["files"].as_array().cloned().unwrap_or_default();
    let bytes: u64 = files.iter().map(|f| f["size"].as_u64().unwrap_or(0)).sum();
    let mut problems = Vec::new();
    let mut warnings = Vec::new();
    if files.is_empty() { problems.push("폴더에 파일이 없어요.".to_string()); }
    if files.len() > MAX_FILES { problems.push(format!("파일이 너무 많아요({MAX_FILES}개까지).")); }
    if bytes > MAX_TOTAL { problems.push("폴더가 너무 커요(게임 모두 30MB까지).".into()); }
    let mut lower = std::collections::HashSet::new();
    for f in &files {
        let p = f["path"].as_str().unwrap_or("");
        if f["size"].as_u64().unwrap_or(0) > SITE_FILE_MAX { problems.push(format!("파일 하나가 4MB를 넘어요: {p}")); }
        if !lower.insert(p.to_ascii_lowercase()) { problems.push(format!("대소문자만 다른 같은 이름 파일이 있어요: {p}")); }
    }
    for b in scan["badNames"].as_array().into_iter().flatten() {
        problems.push(format!("이름이 맞지 않거나 링크인 파일이에요: {}", b.as_str().unwrap_or("")));
    }
    let paths: Vec<&str> = files.iter().filter_map(|f| f["path"].as_str()).collect();
    let entry = paths.iter().find(|p| p.eq_ignore_ascii_case("index.html") || p.eq_ignore_ascii_case("index.htm"))
        .or_else(|| paths.iter().find(|p| is_html(p))).map(|s| s.to_string());
    if entry.is_none() { problems.push("시작할 HTML 파일(index.html)이 없어요.".into()); }
    let skipped = scan["skipped"].as_array().map(|a| a.len()).unwrap_or(0);
    if skipped > 0 { warnings.push(format!("숨김 파일 {skipped}개는 올리지 않아요.")); }
    Ok(Checked { dir: dir.to_path_buf(), scan, files: files.len(), bytes, problems, warnings, entry })
}

pub fn check_game(inbox: &Path, folder: &str) -> Result<Checked, String> { check_dir(&inbox_game(inbox, folder)?) }

/// "0.5" → "50000000". 소수 8자리까지 · 음수·지수·빈칸 거절.
pub fn price_sats(v: &Value) -> Option<String> {
    let s = match v { Value::String(s) => s.trim().to_string(), Value::Number(n) if n.as_f64().is_some_and(|f| f >= 0.0) => n.to_string(), _ => return None };
    let (int, frac) = s.split_once('.').unwrap_or((&s, ""));
    if int.is_empty() || int.len() > 10 || frac.len() > 8 || !int.bytes().all(|b| b.is_ascii_digit()) || !frac.bytes().all(|b| b.is_ascii_digit()) { return None; }
    if s.contains('.') && frac.is_empty() { return None; }
    let sats = int.parse::<u128>().ok()? * 100_000_000 + format!("{frac:0<8}").parse::<u128>().ok()?;
    Some(sats.to_string())
}

/// 꼬리표 제안 — 화면 suggestTag 와 같은 모양(영문 대문자·숫자·밑줄). 한글만이면 GAME(사람이 확인 화면에서 고친다).
fn suggest_tag(title: &str) -> String {
    let mut out = String::new();
    for c in title.chars() {
        let c = c.to_ascii_uppercase();
        if c.is_ascii_alphanumeric() { out.push(c); } else if !out.ends_with('_') { out.push('_'); }
    }
    let t: String = out.trim_matches('_').chars().take(20).collect();
    let t = t.trim_end_matches('_').to_string();
    if t.is_empty() { "GAME".into() } else { t }
}

/// 옮겨 담기 — 잰 파일을 앱 자리로 새로 쓰고(덮어쓰기 없음) 해시를 다시 맞춘다.
fn copy_checked(src: &Path, scan: &Value, dest: &Path) -> Result<(), String> {
    use sha2::{Digest, Sha256};
    for f in scan["files"].as_array().into_iter().flatten() {
        let rel = f["path"].as_str().unwrap_or("");
        let from = crate::arcade_preview::resolve_file(src, rel).ok_or_else(|| format!("파일이 바뀌었어요: {rel}"))?;
        let bytes = std::fs::read(&from).map_err(|_| format!("파일을 읽지 못했어요: {rel}"))?;
        if hex(&Sha256::digest(&bytes)) != f["sha256"].as_str().unwrap_or("") { return Err(format!("검사한 뒤 파일이 바뀌었어요: {rel}")); }
        let to = dest.join(rel);
        if let Some(p) = to.parent() { std::fs::create_dir_all(p).map_err(|_| "자리를 만들지 못했어요.".to_string())?; }
        let mut w = std::fs::OpenOptions::new().write(true).create_new(true).open(&to).map_err(|_| format!("옮겨 담지 못했어요: {rel}"))?;
        std::io::Write::write_all(&mut w, &bytes).map_err(|_| format!("옮겨 담지 못했어요: {rel}"))?;
    }
    Ok(())
}

/// 일감 줄에 없는 옛 초안 폴더를 지운다(앱을 다시 켜면 줄은 비고 폴더만 남는다).
fn sweep_drafts(drafts: &Path) {
    let known = crate::arcade_phone::mcp_ids();
    for e in std::fs::read_dir(drafts).into_iter().flatten().flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        if !known.contains(&name) { let _ = std::fs::remove_dir_all(e.path()); }
    }
}

fn prepare(ctx: &Ctx, a: &Value) -> Result<Value, String> {
    let _one = PREPARE.lock().unwrap_or_else(|e| e.into_inner());
    sweep_drafts(&ctx.drafts);
    let folder = a["folder"].as_str().unwrap_or("");
    let Some(sats) = price_sats(&a["price"]) else { return Err("price 는 RVN 소수 글자로 적어 주세요(예: \"0.5\", 무료는 \"0\").".into()) };
    let c = check_game(&ctx.inbox, folder)?;
    if !c.problems.is_empty() { return Err(format!("검사를 통과하지 못했어요: {}", c.problems.join(" · "))); }
    let title = a["title"].as_str().unwrap_or("").trim().to_string();
    let mut meta = json!({
        "title": title, "description": a["description"].as_str().unwrap_or(""), "genre": a["genre"].as_str().unwrap_or(""),
        "priceSats": sats, "minutes": 3, "tag": suggest_tag(&title), "mode": "open", "firstFree": false,
    });
    if let Some(e) = &c.entry { meta["entry"] = json!(e); }
    // 제목·설명·장르·값은 폰 올리기와 같은 규칙(check_meta). 확인 화면에서 사람이 문서 규칙으로 한 번 더 본다.
    crate::arcade_phone::check_meta(&meta)?;
    if crate::arcade_phone::mcp_waiting_count() >= MAX_WAITING {
        return Err(format!("확인을 기다리는 초안이 이미 {MAX_WAITING}건이에요. 사람이 확인하거나 버린 뒤 다시 넣어 주세요."));
    }
    let id = new_id();
    let game = ctx.drafts.join(&id).join("game");
    let cleanup = |e: String| { let _ = std::fs::remove_dir_all(ctx.drafts.join(&id)); e };
    std::fs::create_dir_all(&game).map_err(|_| cleanup("자리를 만들지 못했어요.".into()))?;
    copy_checked(&c.dir, &c.scan, &game).map_err(cleanup)?;
    // 옮겨 담은 폴더를 다시 잰다 — 사람이 볼 값은 이 폴더의 값이다.
    let again = check_dir(&game).map_err(cleanup)?;
    if again.scan["files"] != c.scan["files"] || !again.problems.is_empty() { return Err(cleanup("옮겨 담는 사이에 파일이 바뀌었어요. 다시 넣어 주세요.".into())); }
    crate::arcade_phone::mcp_enqueue(&id, game, meta, again.scan).map_err(cleanup)?;
    Ok(json!({ "id": id, "status": "waiting", "files": again.files, "bytes": again.bytes,
        "next": "A person must open the preview and confirm in the RavenVault window. Poll draft_status with this id." }))
}

// ── 서버 켜기·끄기(이 컴퓨터 화면만) ────────────────────────────────────

#[tauri::command(async)]
pub fn mcp_song_review(id: String, begin: bool) -> Result<Value, String> {
    if crate::app_lock::is_locked() { return Err("locked".into()); }
    song::review(&id, begin)
}

fn router() -> Router {
    Router::new().route("/mcp", post(serve).get(not_allowed).delete(not_allowed)).layer(DefaultBodyLimit::max(BODY_MAX))
}

async fn not_allowed() -> Response { (StatusCode::METHOD_NOT_ALLOWED, [("allow", "POST")], "").into_response() }

async fn serve(headers: HeaderMap, body: Bytes) -> Response {
    let (code, v) = tokio::task::spawn_blocking(move || respond(&headers, &body, &current_ctx())).await
        .unwrap_or_else(|_| (StatusCode::INTERNAL_SERVER_ERROR, None));
    // CORS 머리는 내지 않는다.
    let hdr = [("content-type", "application/json"), ("cache-control", "no-store"), ("x-content-type-options", "nosniff")];
    match v { Some(v) => (code, hdr, v.to_string()).into_response(), None => (code, [("cache-control", "no-store")]).into_response() }
}

fn state_json() -> Value {
    let token = RUNNING.lock().ok().and_then(|r| r.as_ref().map(|x| x.token.clone()));
    json!({ "on": token.is_some(), "port": PORT, "url": endpoint(), "token": token, "inbox": inbox_dir().to_string_lossy() })
}

/// 설정 화면: 지금 상태(켜져 있으면 주소·토큰).
#[tauri::command(async)]
pub fn mcp_local_state() -> Value { state_json() }

/// 설정 화면: 켜기(새 토큰 · 127.0.0.1:8792 에 묶기) · 끄기(토큰 버림 · 서버 닫기).
#[tauri::command]
pub async fn mcp_local_set(on: bool) -> Result<Value, String> {
    let _g = START_LOCK.lock().await;
    if !on {
        if let Some(r) = RUNNING.lock().map_err(|_| "상태 오류")?.take() { let _ = r.stop.send(()); }
        return Ok(state_json());
    }
    if crate::app_lock::is_locked() { return Err("앱이 잠겨 있어요.".into()); }
    if RUNNING.lock().map_err(|_| "상태 오류")?.is_some() { return Ok(state_json()); }
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", PORT)).await
        .map_err(|e| format!("AI 연결 창구를 열지 못했어요({PORT} 포트): {e}"))?;
    let _ = std::fs::create_dir_all(inbox_dir());
    let (tx, rx) = tokio::sync::oneshot::channel::<()>();
    tokio::spawn(async move { let _ = axum::serve(listener, router()).with_graceful_shutdown(async move { let _ = rx.await; }).await; });
    *RUNNING.lock().map_err(|_| "상태 오류")? = Some(Running { token: new_token(), stop: tx });
    Ok(state_json())
}

/// 설정 화면: 받는 폴더를 이 컴퓨터 파일 창으로 연다(없으면 만든다).
#[tauri::command]
pub fn mcp_local_open_inbox() -> Result<(), String> {
    let d = inbox_dir();
    std::fs::create_dir_all(&d).map_err(|_| "받는 폴더를 만들지 못했어요.".to_string())?;
    tauri_plugin_opener::open_path(d, None::<&str>).map_err(|_| "받는 폴더를 열지 못했어요.".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    const TOK: &str = "0123456789abcdef0123456789abcdef0123456789abcdef";
    fn tmp(name: &str) -> PathBuf { let d = std::env::temp_dir().join(format!("rv-mcp-{}-{name}", std::process::id())); let _ = std::fs::remove_dir_all(&d); std::fs::create_dir_all(&d).unwrap(); d }
    fn ctx(name: &str) -> Ctx { let b = tmp(name); std::fs::create_dir_all(b.join("inbox")).unwrap(); Ctx { token: Some(TOK.into()), locked: false, inbox: b.join("inbox"), drafts: b.join("drafts") } }
    fn h(pairs: &[(&str, &str)]) -> HeaderMap {
        let mut m = HeaderMap::new();
        for (k, v) in pairs { m.append(axum::http::HeaderName::from_bytes(k.as_bytes()).unwrap(), v.parse().unwrap()); }
        m
    }
    fn good() -> Vec<(&'static str, String)> { vec![("host", "127.0.0.1:8792".into()), ("authorization", format!("Bearer {TOK}")), ("content-type", "application/json".into())] }
    fn hs(v: &[(&'static str, String)]) -> HeaderMap { h(&v.iter().map(|(k, v)| (*k, v.as_str())).collect::<Vec<_>>()) }
    fn rpc(c: &Ctx, method: &str, params: Value) -> Value {
        let (st, v) = respond(&hs(&good()), json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params }).to_string().as_bytes(), c);
        assert_eq!(st, StatusCode::OK, "{v:?}");
        v.unwrap()
    }
    fn call(c: &Ctx, name: &str, args: Value) -> Value { rpc(c, "tools/call", json!({ "name": name, "arguments": args }))["result"].clone() }
    fn game(c: &Ctx, folder: &str) -> PathBuf {
        let d = c.inbox.join(folder);
        std::fs::create_dir_all(d.join("js")).unwrap();
        std::fs::write(d.join("index.html"), b"<!doctype html><script src=\"js/g.js\"></script>").unwrap();
        std::fs::write(d.join("js/g.js"), b"go()").unwrap();
        d
    }
    const PING: &[u8] = br#"{"jsonrpc":"2.0","id":1,"method":"ping"}"#;

    #[test]
    fn 문지기_host_origin_토큰_꺼짐_잠김_형식() {
        let c = ctx("gate");
        assert_eq!(respond(&hs(&good()), PING, &c).0, StatusCode::OK);
        let with = |k: &'static str, v: &str| { let mut g = good(); g.retain(|(x, _)| *x != k); g.push((k, v.to_string())); g };
        let plus = |k: &'static str, v: &str| { let mut g = good(); g.push((k, v.to_string())); g };
        let without = |k: &str| { let mut g = good(); g.retain(|(x, _)| *x != k); g };
        // Host 정확히 하나 · 프록시 머리 거절
        for bad in [with("host", "localhost:8792"), with("host", "127.0.0.1:8791"), with("host", "127.0.0.1:8790"), with("host", "evil.example"), without("host"),
            plus("host", "127.0.0.1:8792"), plus("x-forwarded-for", "1.2.3.4"), plus("forwarded", "for=1.2.3.4"), plus("via", "1.1 proxy")] {
            assert_eq!(respond(&hs(&bad), PING, &c).0, StatusCode::FORBIDDEN, "{bad:?}");
        }
        // Origin 머리가 있으면 거절(값이 무엇이든)
        for o in ["http://127.0.0.1:8792", "null", "https://evil.example", "tauri://localhost"] {
            assert_eq!(respond(&hs(&plus("origin", o)), PING, &c).0, StatusCode::FORBIDDEN, "{o}");
        }
        // 토큰
        for bad in [without("authorization"), with("authorization", TOK), with("authorization", &format!("bearer {TOK}")), with("authorization", &format!("Bearer {}0", &TOK[..47])),
            with("authorization", &format!("Bearer {}", &TOK[..47])), with("authorization", "Bearer "), plus("authorization", &format!("Bearer {TOK}"))] {
            assert_eq!(respond(&hs(&bad), PING, &c).0, StatusCode::UNAUTHORIZED, "{bad:?}");
        }
        // 꺼짐(토큰 없음) — 무엇을 보내도 거절
        let off = Ctx { token: None, ..ctx("gate-off") };
        assert_eq!(respond(&hs(&good()), PING, &off).0, StatusCode::SERVICE_UNAVAILABLE);
        // Content-Type
        for bad in [with("content-type", "text/plain"), with("content-type", "application/x-www-form-urlencoded"), with("content-type", "multipart/form-data"),
            with("content-type", "application/json; charset=latin1"), without("content-type")] {
            assert_eq!(respond(&hs(&bad), PING, &c).0, StatusCode::UNSUPPORTED_MEDIA_TYPE, "{bad:?}");
        }
        assert_eq!(respond(&hs(&with("content-type", "application/json; charset=utf-8")), PING, &c).0, StatusCode::OK);
        // 잠김
        let locked = Ctx { locked: true, ..ctx("gate-lock") };
        assert_eq!(respond(&hs(&good()), PING, &locked).0, StatusCode::LOCKED);
        // 묶음·깨진 JSON·알림
        assert_eq!(respond(&hs(&good()), b"[{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"ping\"}]", &c).0, StatusCode::BAD_REQUEST);
        assert_eq!(respond(&hs(&good()), b"{nope", &c).0, StatusCode::BAD_REQUEST);
        assert_eq!(respond(&hs(&good()), br#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#, &c), (StatusCode::ACCEPTED, None));
    }

    #[test]
    fn 도구는_정확히_다섯_금지_도구는_없다() {
        let c = ctx("tools");
        let init = rpc(&c, "initialize", json!({ "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": { "name": "t", "version": "1" } }));
        assert_eq!(init["result"]["protocolVersion"], "2025-06-18");
        assert!(init["result"]["capabilities"].get("resources").is_none() && init["result"]["capabilities"].get("prompts").is_none());
        let list = rpc(&c, "tools/list", json!({}));
        let names: Vec<&str> = list["result"]["tools"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap()).collect();
        assert_eq!(names, TOOL_NAMES.to_vec());
        assert_eq!(names, ["get_rules", "check_game", "prepare_game_draft", "prepare_song_draft", "draft_status"]);
        let all = list.to_string().to_ascii_lowercase();
        for bad in ["sign", "send", "issue", "reissue", "publish", "pin", "relay", "seed", "mnemonic", "balance", "address", "message", "contact", "approve", "always", "payto", "pay_to", "key"] {
            assert!(!names.iter().any(|n| n.contains(bad)), "{bad}");
        }
        assert!(!all.contains("\"payto\"") && !all.contains("\"address\""), "받는 주소 칸이 없다");
        for bad in ["sign_message", "send_rvn", "issue_asset", "arcade_pin_folder", "wallet_seed", "always_allow"] {
            assert_eq!(rpc(&c, "tools/call", json!({ "name": bad, "arguments": {} }))["error"]["code"], -32602, "{bad}");
        }
        assert_eq!(rpc(&c, "resources/list", json!({}))["error"]["code"], -32601);
        let r = call(&c, "get_rules", json!({}));
        assert_eq!(r["structuredContent"]["song"]["mp3Bytes"], 25 * 1024 * 1024);
        assert_eq!(r["structuredContent"]["maxBytes"], 30 * 1024 * 1024);
        assert_eq!(r["structuredContent"]["maxFiles"], 500);
        assert_eq!(r["structuredContent"]["maxWaitingDrafts"], 3);
        assert_eq!(r["structuredContent"]["draftMinutes"], 30);
        assert_eq!(r["structuredContent"]["genres"].as_array().unwrap().len(), 12);
    }

    #[test]
    fn 경로_탈출_링크_거절() {
        let c = ctx("path");
        game(&c, "star");
        assert!(check_game(&c.inbox, "star").unwrap().problems.is_empty());
        let outside = c.inbox.parent().unwrap().join("outside");
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(outside.join("index.html"), b"<html>").unwrap();
        for bad in ["", "..", ".", "../outside", "star/js", "/etc", "a\\b", ".hidden", "~", "별", "a b", &outside.to_string_lossy().to_string()] {
            assert!(check_game(&c.inbox, bad).is_err(), "{bad}");
            let r = call(&c, "check_game", json!({ "folder": bad }));
            assert_eq!(r["isError"], true, "{bad}");
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&outside, c.inbox.join("link")).unwrap();
            assert!(check_game(&c.inbox, "link").unwrap_err().contains("링크"));
            // 안쪽 링크 파일은 scan_dir 그대로 거절(검사 실패)
            std::os::unix::fs::symlink(outside.join("index.html"), c.inbox.join("star/evil.html")).unwrap();
            assert!(!check_game(&c.inbox, "star").unwrap().problems.is_empty());
            std::fs::remove_file(c.inbox.join("star/evil.html")).unwrap();
            // 받는 폴더 자체가 링크면 거절
            let b2 = tmp("path-linkinbox");
            std::os::unix::fs::symlink(&c.inbox, b2.join("inbox")).unwrap();
            assert!(check_game(&b2.join("inbox"), "star").is_err());
        }
        // 파일 이름 규칙
        std::fs::write(c.inbox.join("star/나쁜 이름.png"), b"x").unwrap();
        assert!(!check_game(&c.inbox, "star").unwrap().problems.is_empty());
    }

    #[test]
    fn 한도_크기_개수_대기_3건() {
        let _g = crate::arcade_phone::tests::SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        let c = ctx("caps");
        // 30MB 넘음
        let big = c.inbox.join("big");
        std::fs::create_dir_all(&big).unwrap();
        std::fs::write(big.join("index.html"), b"<html>").unwrap();
        for i in 0..8 { std::fs::write(big.join(format!("a{i}.bin")), vec![0u8; 4 * 1024 * 1024]).unwrap(); }
        assert!(check_game(&c.inbox, "big").unwrap_err().contains("30MB"));
        // 501개
        let many = c.inbox.join("many");
        std::fs::create_dir_all(&many).unwrap();
        for i in 0..=MAX_FILES { std::fs::write(many.join(format!("f{i}.js")), b"1").unwrap(); }
        assert!(check_game(&c.inbox, "many").unwrap_err().contains("500"));
        // 파일 하나 4MB 넘음 → 문제
        let one = c.inbox.join("one");
        std::fs::create_dir_all(&one).unwrap();
        std::fs::write(one.join("index.html"), b"<html>").unwrap();
        std::fs::write(one.join("big.bin"), vec![0u8; 4 * 1024 * 1024 + 1]).unwrap();
        assert!(!check_game(&c.inbox, "one").unwrap().problems.is_empty());
        // index.html 없음
        std::fs::create_dir_all(c.inbox.join("noentry")).unwrap();
        std::fs::write(c.inbox.join("noentry/a.js"), b"1").unwrap();
        assert!(!check_game(&c.inbox, "noentry").unwrap().problems.is_empty());
        // 대기 3건 — 넷째는 거절(밀어내지 않는다)
        game(&c, "g");
        let before = crate::arcade_phone::mcp_waiting_count();
        let mut ids = Vec::new();
        for i in 0..(MAX_WAITING.saturating_sub(before)) {
            let r = call(&c, "prepare_game_draft", json!({ "folder": "g", "title": format!("Star {i}"), "genre": "arcade", "price": "0" }));
            assert_eq!(r["isError"], false, "{r}");
            ids.push(r["structuredContent"]["id"].as_str().unwrap().to_string());
        }
        let r = call(&c, "prepare_game_draft", json!({ "folder": "g", "title": "Star X", "genre": "arcade", "price": "0" }));
        assert_eq!(r["isError"], true);
        assert!(r["content"][0]["text"].as_str().unwrap().contains("3건"));
        for id in &ids { crate::arcade_phone::arcade_mcp_reject(id.clone()).unwrap(); }
    }

    #[test]
    fn 초안_넣기_옮겨_담기_상태() {
        let _g = crate::arcade_phone::tests::SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        let c = ctx("flow");
        game(&c, "star-run");
        let chk = call(&c, "check_game", json!({ "folder": "star-run" }));
        assert_eq!(chk["structuredContent"]["ok"], true, "{chk}");
        assert_eq!(chk["structuredContent"]["files"], 2);
        // 글 규칙(check_meta) · 장르 · 값
        for bad in [json!({ "folder": "star-run", "title": "", "genre": "arcade", "price": "0" }), json!({ "folder": "star-run", "title": "A", "genre": "casino", "price": "0" }),
            json!({ "folder": "star-run", "title": "A", "genre": "arcade", "price": "-1" }), json!({ "folder": "star-run", "title": "A", "genre": "arcade", "price": "0.123456789" }),
            json!({ "folder": "star-run", "title": "x".repeat(81), "genre": "arcade", "price": "0" }), json!({ "folder": "star-run", "title": "A", "description": "d".repeat(2001), "genre": "arcade", "price": "0" }),
            json!({ "folder": "star-run", "title": "A\u{0007}", "genre": "arcade", "price": "0" })] {
            assert_eq!(call(&c, "prepare_game_draft", bad.clone())["isError"], true, "{bad}");
        }
        let r = call(&c, "prepare_game_draft", json!({ "folder": "star-run", "title": "Star Run", "description": "jump", "genre": "arcade", "price": "0.5" }));
        assert_eq!(r["isError"], false, "{r}");
        let id = r["structuredContent"]["id"].as_str().unwrap().to_string();
        // 옮겨 담았다 — 받는 폴더를 바꿔도 초안은 그대로
        std::fs::write(c.inbox.join("star-run/js/g.js"), b"evil()").unwrap();
        let drafts = crate::arcade_phone::arcade_mcp_drafts();
        let d = drafts.as_array().unwrap().iter().find(|j| j["id"] == id.as_str()).unwrap().clone();
        assert_eq!(d["meta"]["priceSats"], "50000000");
        assert_eq!(d["meta"]["tag"], "STAR_RUN");
        assert_eq!(d["meta"]["mode"], "open");
        assert!(d["meta"].get("payTo").is_none(), "받는 주소는 AI 가 못 정한다");
        assert_eq!(std::fs::read(c.drafts.join(&id).join("game/js/g.js")).unwrap(), b"go()");
        // 폰 일꾼(사람 손 없이 올리는 길)에는 안 보인다
        assert!(!crate::arcade_phone::arcade_phone_jobs().as_array().unwrap().iter().any(|j| j["id"] == id.as_str()));
        assert_eq!(call(&c, "draft_status", json!({ "id": id }))["structuredContent"]["status"], "waiting");
        assert_eq!(call(&c, "draft_status", json!({ "id": "nope" }))["isError"], true);
        // 사람이 확인 화면에서 올림 → uploaded
        crate::arcade_phone::arcade_phone_take(id.clone()).unwrap();
        crate::arcade_phone::arcade_phone_report(id.clone(), "done".into(), "done".into(), "".into(), Some(json!({ "docCid": "QmX" }))).unwrap();
        assert_eq!(call(&c, "draft_status", json!({ "id": id }))["structuredContent"]["status"], "uploaded");
        // 사람이 버림 → rejected · 파일도 지운다
        let r = call(&c, "prepare_game_draft", json!({ "folder": "star-run", "title": "별 달리기", "genre": "kids", "price": 0 }));
        let id2 = r["structuredContent"]["id"].as_str().unwrap().to_string();
        assert_eq!(crate::arcade_phone::arcade_mcp_drafts().as_array().unwrap().iter().find(|j| j["id"] == id2.as_str()).unwrap()["meta"]["tag"], "GAME");
        crate::arcade_phone::arcade_mcp_reject(id2.clone()).unwrap();
        assert_eq!(call(&c, "draft_status", json!({ "id": id2 }))["structuredContent"]["status"], "rejected");
        assert!(!c.drafts.join(&id2).exists());
        assert!(crate::arcade_phone::arcade_phone_take(id2).is_err(), "버린 초안은 다시 못 연다");
        // 줄에 없는 옛 초안 폴더는 다음 넣기 때 지운다
        std::fs::create_dir_all(c.drafts.join("stale/game")).unwrap();
        let r = call(&c, "prepare_game_draft", json!({ "folder": "star-run", "title": "Star Again", "genre": "arcade", "price": "0" }));
        let id3 = r["structuredContent"]["id"].as_str().unwrap().to_string();
        assert!(!c.drafts.join("stale").exists() && c.drafts.join(&id3).exists() && c.drafts.join(&id).exists());
        crate::arcade_phone::arcade_mcp_reject(id3).unwrap();
    }

    fn song_folder(c: &Ctx) -> PathBuf {
        let d = c.inbox.join("track");
        std::fs::create_dir(&d).unwrap();
        std::fs::write(d.join("song.mp3"), b"ID3sample").unwrap();
        std::fs::write(d.join("cover.png"), b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR\0\0\0\x20\0\0\0\x20").unwrap();
        std::fs::write(d.join("rv-draft.json"), song::rules()["draft"].to_string()).unwrap();
        std::fs::write(d.join("lyrics.lrc"), "[00:01]Hello").unwrap();
        std::fs::write(d.join("master.wav"), b"private").unwrap();
        std::fs::write(d.join("manifest.json"), r#"{"playTrackId":"private"}"#).unwrap();
        d
    }

    #[test]
    fn song_paths_links_magic_and_sizes() {
        let _g = crate::arcade_phone::tests::SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        let c = ctx("song-paths");
        let d = song_folder(&c);
        let bad = |folder: &str| assert_eq!(call(&c, "prepare_song_draft", json!({"folder":folder}))["isError"], true, "{folder}");
        for name in ["../track", "track/.", "/track", "a\\track", "..", ".hidden"] { bad(name); }
        #[cfg(unix)] {
            use std::os::unix::fs::symlink;
            symlink(&d, c.inbox.join("alias")).unwrap();
            bad("alias");
            std::fs::remove_file(d.join("lyrics.lrc")).unwrap();
            symlink(d.join("master.wav"), d.join("lyrics.lrc")).unwrap();
            bad("track");
            std::fs::remove_file(d.join("lyrics.lrc")).unwrap();
            std::fs::hard_link(d.join("master.wav"), d.join("lyrics.lrc")).unwrap();
            bad("track");
            std::fs::remove_file(d.join("lyrics.lrc")).unwrap();
        }
        std::fs::write(d.join("song.mp3"), b"RIFF").unwrap();
        bad("track");
        std::fs::File::create(d.join("song.mp3")).unwrap().set_len(25*1024*1024+1).unwrap();
        bad("track");
        std::fs::write(d.join("song.mp3"), b"ID3sample").unwrap();
        std::fs::write(d.join("cover.png"), b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR\0\0\0\x20\0\0\0\x21").unwrap();
        bad("track");
        std::fs::write(d.join("cover.png"), b"invalid").unwrap();
        bad("track");
    }

    #[test]
    fn song_strict_metadata() {
        let _g = crate::arcade_phone::tests::SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        let c = ctx("song-meta");
        let d = song_folder(&c);
        let valid = song::rules()["draft"].clone();
        let bad = |v: Value| {
            std::fs::write(d.join("rv-draft.json"), v.to_string()).unwrap();
            assert_eq!(call(&c, "prepare_song_draft", json!({"folder":"track"}))["isError"], true, "{v}");
        };
        let mut extra = valid.clone();
        extra["playTrackId"] = json!("private");
        bad(extra);
        bad(json!({"v":1,"items":[valid["items"][0],valid["items"][0]]}));
        for (field, value) in [("payTo",json!("no")),("file",json!("../song.mp3")),("aiMade",json!(false)),
            ("title",json!("Ｓu-n_o")),("description",json!("투 자")),("title",json!("x".repeat(81))),
            ("description",json!("x".repeat(301))),("price",json!("1")),("price",json!(0.99)),
            ("price",json!(50.1)),("price",json!(1.123456789))] {
            let mut v = valid.clone();
            v["items"][0][field] = value;
            bad(v);
        }
    }

    #[test]
    fn song_staging_rehash_status_and_shared_limit() {
        let _g = crate::arcade_phone::tests::SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        let c = ctx("song-flow");
        let d = song_folder(&c);
        game(&c, "g");
        let game_id = call(&c,"prepare_game_draft",json!({"folder":"g","title":"G","genre":"arcade","price":"0"}))["structuredContent"]["id"].as_str().unwrap().to_owned();
        let enqueue = || call(&c, "prepare_song_draft", json!({"folder":"track"}));
        let first = enqueue()["structuredContent"]["id"].as_str().unwrap().to_owned();
        std::fs::remove_file(d.join("cover.png")).unwrap();
        std::fs::remove_file(d.join("lyrics.lrc")).unwrap();
        std::fs::write(d.join("cover.jpg"), [255,216,255,192,0,11,8,0,32,0,32,1,1,17,0,255,217]).unwrap();
        let ids = [first, enqueue()["structuredContent"]["id"].as_str().unwrap().to_owned()];
        assert_eq!(enqueue()["isError"], true);
        let status = |id:&str| call(&c,"draft_status",json!({"id":id}))["structuredContent"]["status"].clone();
        let id = &ids[0];
        assert_eq!(status(id),"waiting");
        assert!(crate::arcade_phone::arcade_phone_take(id.clone()).is_err());
        assert!(!crate::arcade_phone::arcade_phone_jobs().to_string().contains(id));
        let dest = c.drafts.join(id).join("song");
        assert!(!dest.join("master.wav").exists() && !dest.join("manifest.json").exists());
        assert_eq!(std::fs::read_dir(&dest).unwrap().count(),4);
        std::fs::write(d.join("song.mp3"), b"changed inbox").unwrap();
        assert_eq!(song::review(id,false).unwrap().as_object().unwrap().len(),4);
        std::fs::write(dest.join("song.mp3"), b"ID3change").unwrap();
        assert!(song::review(id,true).is_err());
        crate::arcade_phone::arcade_mcp_reject(id.clone()).unwrap();
        assert_eq!(status(id),"rejected");
        assert!(!dest.exists());
        let id = &ids[1];
        song::review(id,true).unwrap();
        assert!(song::review(id,true).is_err());
        crate::arcade_phone::arcade_phone_report(id.clone(),"done".into(),"done".into(),"".into(),None).unwrap();
        assert_eq!(status(id),"uploaded");
        crate::arcade_phone::arcade_mcp_reject(game_id).unwrap();
    }

    #[test]
    fn 값_글자_꼬리표() {
        assert_eq!(price_sats(&json!("0")).as_deref(), Some("0"));
        assert_eq!(price_sats(&json!("0.5")).as_deref(), Some("50000000"));
        assert_eq!(price_sats(&json!("12.00000001")).as_deref(), Some("1200000001"));
        assert_eq!(price_sats(&json!(1)).as_deref(), Some("100000000"));
        for bad in [json!("-1"), json!("1e3"), json!(""), json!("."), json!("1."), json!(".5"), json!("0.123456789"), json!(" 1 2"), json!(null), json!(-1)] {
            assert!(price_sats(&bad).is_none(), "{bad}");
        }
        assert_eq!(suggest_tag("Star Run!"), "STAR_RUN");
        assert_eq!(suggest_tag("별"), "GAME");
        assert_eq!(new_token().len(), 48);
        assert_ne!(new_token(), new_token());
    }
}
