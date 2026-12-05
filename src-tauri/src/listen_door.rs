//! 라비+ 「전곡 듣기」 판매자 쪽 문 — 하루짜리 **듣기 사본**의 열쇠를 Nostr 로 내준다. (12-06 music2 · 데스크탑)
//!
//! 형식 정본 = 지갑 저장소 `core/media/listen-grant.ts`(이 저장소 core/media/ 에 바이트 그대로 복사). 시험이 그쪽 벡터로 대조한다.
//!  ① 손님 → 나: NIP-17 겉봉(kind 1059, `p` = 내 창구 열쇠). 안 글 = `{"rvad1":"listen","p":상품 ID,"pass":라비+ 이용권 글,"lp":듣기 공개키}`.
//!     보낸 열쇠 = 손님의 이야기 신원 키(이용권의 p 와 같아야 한다 — 판정은 화면 엔진 decideListen).
//!     → 듣기 받은 칸(listen-inbox.json, 200개 상한, 오래된 것부터 밀림)에 넣는다. **「라비+ 듣기 사본 내주기」를 켰을 때만.**
//!  ② 나 → 손님: 상태 글 kind 31411(덮어쓰기), tags `[["d",D],["expiration",끝]]`,
//!     D = sha256("rv-listen-grant:1\n" + 상품 ID + "\n" + 듣기 공개키), 내용 = NIP-44(내 창구 열쇠 ↔ 손님 신원 키) 화면 엔진이 만든 JSON 그대로.
//!
//!  ③ 실시간(12-06 이어서): 켜져 있으면 바깥 기본 릴레이마다 구독 하나(kind 1059 #p=내 창구, limit 0 = 지금 이후만)를 열어 두고,
//!     듣기 요청 겉봉이 오면 곧바로 받은 칸에 넣고 화면에 `listen-tick` 을 보낸다 — 폰은 8초만 기다리므로 60초 바퀴로는 늦다.
//!     60초 문 바퀴(auto_deliver_door)는 끊겼을 때 대비로 그대로 둔다. 같은 겉봉은 한 번만(받은 칸 · 답한 목록 done).
//!
//! 🔴 구매 열쇠(K)는 여기로 오지 않는다. 상태 글에는 그날 듣기 사본 열쇠(Ks_day)를 손님 듣기 공개키로 싼 봉투만 있다.
//! 🔴 돈은 보내지 않는다. 지갑 열쇠를 쓰지 않는다(창구 열쇠 = arcade_listing::nostr_key).
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::sync::Mutex;

pub const LISTEN_STATUS_KIND: i64 = 31411;
const MARK: &str = "rvad1";
const SETTINGS: &str = "listen.json";
const INBOX: &str = "listen-inbox.json";
pub const INBOX_MAX: usize = 200;
/// 이미 답한 겉봉 번호(실시간·60초 바퀴가 같은 겉봉을 두 번 넣지 않게).
pub const DONE_MAX: usize = 1000;
/// 화면 엔진을 깨우는 사건(듣기 단계만 돈다).
pub const LISTEN_EVENT: &str = "listen-tick";
/// NIP-17 겉봉 시각은 이틀까지 앞당겨진다 — 구독 since 도 그만큼(limit 0 이라 지난 글은 안 온다).
const WRAP_SKEW_SEC: i64 = 2 * 86_400;
/// core LISTEN_GRANT_MAX_SEC(6시간) · 거절 글은 1시간.
const GRANT_MAX_SEC: i64 = 6 * 3600;
const REFUSED_SEC: i64 = 3600;
const PASS_MAX_BYTES: usize = 4096;
const STATUS_MAX_BYTES: usize = 8192;

static GATE: Mutex<()> = Mutex::new(());

fn now() -> i64 { std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0) }
fn path(name: &str) -> std::path::PathBuf { crate::paths::app_file(name) }
fn read_json(name: &str) -> Option<Value> { std::fs::read(path(name)).ok().and_then(|b| serde_json::from_slice(&b).ok()) }
fn write_json(name: &str, v: &Value) -> Result<(), String> {
    crate::payout_guard::atomic_write(&path(name), &serde_json::to_vec(v).map_err(|_| "저장 오류")?)
}
fn hex64(s: &str) -> bool { s.len() == 64 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) }

/// 켜져 있나(기본 꺼짐 — 사람이 켠다). 판매 창구(auto_deliver)도 켜져 있어야 문이 돈다.
pub fn is_on() -> bool { read_json(SETTINGS).and_then(|v| v["on"].as_bool()).unwrap_or(false) }

pub fn listen_d(product_id: &str, lock_pub: &str) -> String {
    hex::encode(Sha256::digest(format!("rv-listen-grant:1\n{product_id}\n{lock_pub}").as_bytes()))
}

/// 겉봉 → 듣기 요청 한 줄 {id, from, p, pass, lp}. 듣기 요청이 아니거나 모양이 틀리면 None.
pub fn open_listen(sk: &[u8; 32], gift: &Value) -> Option<Value> {
    let id = gift.get("id")?.as_str()?.to_string();
    let (from, text) = crate::wallet_link::unwrap(sk, gift)?;
    let v: Value = serde_json::from_str(&text).ok()?;
    if v.get(MARK)?.as_str()? != "listen" { return None; }
    let (p, lp) = (v.get("p")?.as_str()?, v.get("lp")?.as_str()?);
    let pass = v.get("pass")?;
    if !hex64(p) || !hex64(lp) || !pass.is_object() || serde_json::to_string(pass).ok()?.len() > PASS_MAX_BYTES { return None; }
    Some(json!({ "id": id, "from": from, "p": p, "pass": pass, "lp": lp }))
}

/// 받은 칸 모양(순수): 같은 id 는 한 번 · 상한 넘으면 오래된 것부터 밀림.
pub fn inbox_push(items: &mut Vec<Value>, item: Value, at: i64) {
    if items.iter().any(|x| x["id"] == item["id"]) { return; }
    let mut it = item;
    it["at"] = json!(at);
    items.push(it);
    if items.len() > INBOX_MAX { let cut = items.len() - INBOX_MAX; items.drain(..cut); }
}
fn inbox_items() -> Vec<Value> { read_json(INBOX).and_then(|v| v["items"].as_array().cloned()).unwrap_or_default() }
fn done_ids() -> Vec<String> { read_json(INBOX).and_then(|v| v["done"].as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect())).unwrap_or_default() }
fn write_inbox(items: &[Value], done: &[String]) -> Result<(), String> { write_json(INBOX, &json!({ "items": items, "done": done })) }
/// 답한 목록에 더하기(순수) — 상한 넘으면 오래된 것부터.
pub fn done_push(done: &mut Vec<String>, ids: &[String]) {
    for id in ids { if !done.iter().any(|d| d == id) { done.push(id.clone()); } }
    if done.len() > DONE_MAX { let cut = done.len() - DONE_MAX; done.drain(..cut); }
}

/// 받은 칸에 넣기(순수 판단 + 파일). 이미 답한 겉봉은 넣지 않는다. 돌려주는 값 = 새로 넣었나.
pub fn take_item(items: &mut Vec<Value>, done: &[String], item: Value, at: i64) -> bool {
    let id = item["id"].as_str().unwrap_or("");
    if id.is_empty() || done.iter().any(|d| d == id) || items.iter().any(|x| x["id"] == item["id"]) { return false; }
    inbox_push(items, item, at);
    true
}

/// 겉봉 하나 → 듣기 요청이면 (켜져 있을 때) 받은 칸에. 돌려주는 값 = (듣기 요청이었나, 새로 넣었나).
fn take_new(sk: &[u8; 32], gift: &Value) -> (bool, bool) {
    let Some(item) = open_listen(sk, gift) else { return (false, false) };
    if !is_on() { return (true, false); }
    let mut added = false;
    if let Ok(_g) = GATE.lock() {
        let (mut items, done) = (inbox_items(), done_ids());
        if take_item(&mut items, &done, item, now()) { added = write_inbox(&items, &done).is_ok(); }
    }
    (true, added)
}

/// 문 바퀴(auto_deliver_door)가 판매 요청이 아닌 겉봉을 넘긴다. true = 듣기 요청이었다(켜져 있으면 받은 칸에 넣음).
pub fn take(sk: &[u8; 32], gift: &Value) -> bool {
    let (listen, added) = take_new(sk, gift);
    if added { wake(); }
    listen
}

/* ── 실시간 받기 ─────────────────────────────────────────────────────── */

static APP: std::sync::OnceLock<tauri::AppHandle> = std::sync::OnceLock::new();
fn wake() {
    if let Some(app) = APP.get() {
        use tauri::Emitter;
        let _ = app.emit(LISTEN_EVENT, json!({ "at": now() }));
    }
}
/// 지켜볼 물음(순수): 내 창구로 온 겉봉. 처음 붙을 때는 지금 이후만(limit 0 — 꺼져 있던 동안 쌓인 옛 요청은 60초 바퀴가 본다).
/// 끊겼다 **다시** 붙을 때는 최근 겉봉 RECONNECT_BACKLOG 개도 받는다 — 끊긴 몇 초 사이에 온 요청을 놓치지 않게
/// (겉봉 시각은 이틀까지 앞당겨져 시각으로 거를 수 없다 · 이미 본 것·답한 것은 seen·done 이 거른다). 12-06 실제 릴레이 시험에서 찾음.
pub const RECONNECT_BACKLOG: u32 = 50;
pub fn live_req(door_pub: &str, since: i64) -> String { live_req_with(door_pub, since, 0) }
pub fn live_req_with(door_pub: &str, since: i64, limit: u32) -> String {
    json!(["REQ", "ls", { "kinds": [1059], "#p": [door_pub], "since": since - WRAP_SKEW_SEC, "limit": limit }]).to_string()
}
/// 바깥 릴레이 — regtest 시험 묶음에서는 시험 릴레이 한 곳만(공개 릴레이에 붙지 않는다).
fn live_relays() -> Vec<String> {
    #[cfg(feature = "regtest-harness")]
    if let Some(u) = std::env::var("RV_HARNESS_RELAY").ok().filter(|u| !u.is_empty()) { return vec![u]; }
    crate::nostrpub::outside_relays()
}
/// 앱을 켤 때 한 번. 꺼져 있는 동안은 붙지 않고 10초마다 스위치만 본다.
pub fn start(app: tauri::AppHandle) {
    let _ = APP.set(app);
    static STARTED: std::sync::Once = std::sync::Once::new();
    STARTED.call_once(|| {
        let seen = std::sync::Arc::new(Mutex::new(std::collections::VecDeque::<String>::new()));
        for url in live_relays() { tauri::async_runtime::spawn(watch(url, seen.clone())); }
    });
}
async fn watch(url: String, seen: std::sync::Arc<Mutex<std::collections::VecDeque<String>>>) {
    let key = || { let sk = crate::arcade_listing::nostr_key().ok()?; let me = crate::wallet_link::pubkey_of(&sk).ok()?; Some((sk, me)) };
    watch_with(url, seen, is_on, key, |sk, e| { let _ = take(sk, e); }, |_| {}).await
}
/// 구독 한 곳(시험이 같은 길을 쓴다): 켜져 있으면 붙고, 끊기면 3초 → 2배씩 → 최대 120초 뒤 다시. 꺼지면 10초 안에 그만.
/// note = 시험 기록(붙음·끊김). 앱에서는 아무것도 안 한다.
pub(crate) async fn watch_with(
    url: String,
    seen: std::sync::Arc<Mutex<std::collections::VecDeque<String>>>,
    on: impl Fn() -> bool,
    key: impl Fn() -> Option<([u8; 32], String)>,
    deliver: impl Fn(&[u8; 32], &Value),
    note: impl Fn(&str),
) {
    use crate::relay_pool::Incoming;
    use std::time::Duration;
    let mut wait = Duration::from_secs(3);
    let mut was_up = false;
    loop {
        if !on() { was_up = false; tokio::time::sleep(Duration::from_secs(10)).await; continue; }
        let Some((sk, me)) = key() else { tokio::time::sleep(Duration::from_secs(30)).await; continue };
        let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
        let req = live_req_with(&me, now(), if was_up { RECONNECT_BACKLOG } else { 0 });
        if let Ok(mut sub) = crate::relay_pool::subscribe(&url, &req, deadline).await {
            was_up = true;
            // 기다림(3초→2배→120초)은 릴레이가 실제로 답(EOSE·글)을 줘야 처음으로 돌린다 — 구독은 붙는 중에도 Ok 라,
            // 503 처럼 붙자마자 끊기는 릴레이를 10초마다 두드리던 것(12-06 실제 릴레이 시험에서 찾음).
            let mut why_down = String::new();
            note("up");
            loop {
                tokio::select! {
                    m = sub.rx.recv() => match m {
                        Some(Incoming::Event(e)) => {
                            let Some(id) = e.get("id").and_then(Value::as_str).map(String::from) else { continue };
                            {
                                let mut s = seen.lock().unwrap_or_else(|x| x.into_inner());
                                if s.contains(&id) { continue; } // 여러 릴레이가 같은 겉봉을 준다
                                s.push_back(id);
                                while s.len() > 2048 { s.pop_front(); }
                            }
                            wait = Duration::from_secs(3);
                            if !crate::relay::verify(&e) { continue; }
                            deliver(&sk, &e);
                        }
                        Some(Incoming::Eose) => { wait = Duration::from_secs(3); }
                        Some(Incoming::Closed(why)) | Some(Incoming::Gone(why)) => { why_down = why; break; }
                        None => break,
                    },
                    _ = tokio::time::sleep(Duration::from_secs(10)) => { if !on() { break; } }
                }
            }
            note(&format!("down {}", why_down.replace(' ', "_")));
        } else {
            note("fail");
        }
        tokio::time::sleep(wait).await;
        wait = (wait * 2).min(Duration::from_secs(120));
    }
}

/// 상태 글 검사(순수): 화면 엔진이 만든 JSON 이 이 요청의 것인가 · 끝 시각이 한도 안인가.
pub fn status_ok(product_id: &str, lock_pub: &str, text: &str, at: i64, exp: i64) -> bool {
    if !hex64(product_id) || !hex64(lock_pub) || text.len() > STATUS_MAX_BYTES || at <= 0 || exp <= at { return false; }
    let Ok(v) = serde_json::from_str::<Value>(text) else { return false };
    if v["v"] != 1 || v["p"].as_str() != Some(product_id) || v["lp"].as_str() != Some(lock_pub) || v["at"].as_i64() != Some(at) { return false; }
    match v["s"].as_str() {
        Some("listen") => v["exp"].as_i64() == Some(exp) && exp - at <= GRANT_MAX_SEC && v["grant"].as_str().is_some_and(|g| g.starts_with("RVLG1.")),
        Some("refused") => exp == at + REFUSED_SEC && v["code"].as_str().is_some_and(|c| ["not-plus", "not-listenable", "no-copy", "busy"].contains(&c)),
        _ => false,
    }
}

/// 상태 글 하나(서명까지). nonce 는 시험만 고정한다.
pub fn seal_status(sk: &[u8; 32], buyer: &str, product_id: &str, lock_pub: &str, text: &str, at: i64, exp: i64, nonce: [u8; 32]) -> Result<Value, String> {
    if !hex64(buyer) || !status_ok(product_id, lock_pub, text, at, exp) { return Err("듣기 상태 글 모양이 아니에요.".into()); }
    let ck = crate::wallet_link::conv_key(sk, buyer).ok_or("손님 열쇠가 올바르지 않습니다.")?;
    let content = crate::wallet_link::nip44_encrypt(text, &ck, nonce).ok_or("봉인하지 못했습니다.")?;
    crate::shopkey::sign_with(sk, LISTEN_STATUS_KIND, json!([["d", listen_d(product_id, lock_pub)], ["expiration", exp.to_string()]]), &content, at)
}

/* ── 화면 명령 ───────────────────────────────────────────────────────── */

#[tauri::command(async)]
pub fn listen_state() -> Result<Value, String> {
    Ok(json!({ "on": is_on(), "inbox": inbox_items() }))
}

#[tauri::command(async)]
pub fn listen_set(on: bool) -> Result<bool, String> {
    let _g = GATE.lock().map_err(|_| "x")?;
    write_json(SETTINGS, &json!({ "on": on, "changed": now() }))?;
    if !on { let _ = write_inbox(&[], &done_ids()); }
    Ok(on)
}

#[tauri::command(async)]
pub fn listen_inbox_drop(ids: Vec<String>) -> Result<usize, String> {
    let _g = GATE.lock().map_err(|_| "x")?;
    let before = inbox_items();
    let left: Vec<Value> = before.iter().filter(|x| !ids.iter().any(|id| x["id"] == id.as_str())).cloned().collect();
    let n = before.len() - left.len();
    let mut done = done_ids();
    done_push(&mut done, &ids);
    write_inbox(&left, &done)?;
    Ok(n)
}

/// 화면 엔진(decideListen)이 만든 상태를 봉인·서명해 릴레이에 올린다. 켜져 있을 때만.
#[tauri::command]
pub async fn listen_status_publish(buyer: String, product_id: String, lock_pub: String, json: String, at: i64, exp: i64) -> Result<bool, String> {
    if !is_on() { return Err("라비+ 듣기 사본 내주기가 꺼져 있어요.".into()); }
    let sk = crate::arcade_listing::nostr_key()?;
    let ev = seal_status(&sk, &buyer, &product_id, &lock_pub, &json, at, exp, crate::wallet_link::random32())?;
    crate::nostrpub::nostr_publish(ev).await.map(|_| true)
}

#[cfg(test)]
mod tests {
    use super::*;
    const V: &str = include_str!("../../core/media/listen-grant-vectors.json");
    fn key(h: &str) -> [u8; 32] { hex::decode(h).unwrap().try_into().unwrap() }

    #[test]
    fn 지갑_저장소_벡터와_같은_바이트() {
        let v: Value = serde_json::from_str(V).unwrap();
        let seller = key(v["doorSecret"].as_str().unwrap());
        let (listener, pid, lp) = (v["listenerPub"].as_str().unwrap(), v["productId"].as_str().unwrap(), v["lockPub"].as_str().unwrap());
        assert_eq!(listen_d(pid, lp), v["d"].as_str().unwrap());
        let nonce = key(v["nonce"].as_str().unwrap());
        for s in v["statuses"].as_array().unwrap() {
            let (j, at, exp) = (s["json"].as_str().unwrap(), s["at"].as_i64().unwrap(), s["exp"].as_i64().unwrap());
            let ev = seal_status(&seller, listener, pid, lp, j, at, exp, nonce).unwrap();
            assert_eq!(ev["content"], s["event"]["content"], "암호문");
            assert_eq!(ev["tags"], s["event"]["tags"], "표");
            assert_eq!(ev["kind"], LISTEN_STATUS_KIND);
            assert_eq!(ev["id"], s["event"]["id"], "글 번호(같은 내용·시각·열쇠)");
            assert!(crate::relay::verify(&ev));
        }
        // 지갑이 만든 듣기 요청 겉봉을 연다
        let r = open_listen(&seller, &v["requestWrap"]).expect("듣기 요청 겉봉");
        assert_eq!(r["from"].as_str().unwrap(), listener);
        assert_eq!((r["p"].as_str().unwrap(), r["lp"].as_str().unwrap()), (pid, lp));
        assert_eq!(r["pass"], v["pass"]);
        assert_eq!(r["id"], v["requestWrap"]["id"]);
        assert!(open_listen(&[0x77; 32], &v["requestWrap"]).is_none(), "남은 못 연다");
    }

    #[test]
    fn 상태_모양_검사() {
        let (p, l) = ("ab".repeat(32), "cd".repeat(32));
        let ok = format!("{{\"v\":1,\"s\":\"listen\",\"p\":\"{p}\",\"lp\":\"{l}\",\"at\":100,\"exp\":200,\"copy\":{{}},\"grant\":\"RVLG1.x\"}}");
        assert!(status_ok(&p, &l, &ok, 100, 200));
        assert!(!status_ok(&p, &l, &ok, 100, 300), "exp 다름");
        assert!(!status_ok(&"ef".repeat(32), &l, &ok, 100, 200), "다른 상품");
        let long = ok.replace("\"exp\":200", &format!("\"exp\":{}", 100 + GRANT_MAX_SEC + 1));
        assert!(!status_ok(&p, &l, &long, 100, 100 + GRANT_MAX_SEC + 1), "6시간 넘음");
        let r = format!("{{\"v\":1,\"s\":\"refused\",\"p\":\"{p}\",\"lp\":\"{l}\",\"at\":100,\"code\":\"not-plus\"}}");
        assert!(status_ok(&p, &l, &r, 100, 3700));
        assert!(!status_ok(&p, &l, &r.replace("not-plus", "whatever"), 100, 3700));
    }

    #[test]
    fn 받은_칸_상한과_중복() {
        let mut items = Vec::new();
        for i in 0..(INBOX_MAX + 5) { inbox_push(&mut items, json!({ "id": format!("{i:064x}") }), i as i64); }
        assert_eq!(items.len(), INBOX_MAX);
        assert_eq!(items[0]["id"], format!("{:064x}", 5));
        inbox_push(&mut items, json!({ "id": format!("{:064x}", 10) }), 999);
        assert_eq!(items.len(), INBOX_MAX, "같은 id 두 번 안 넣음");
    }

    #[test]
    fn 실시간_물음과_한_번만_받기() {
        let me = "ab".repeat(32);
        let req: Value = serde_json::from_str(&live_req(&me, 1_800_000_000)).unwrap();
        assert_eq!(req[0], "REQ");
        assert_eq!(req[2], json!({ "kinds": [1059], "#p": [me], "since": 1_800_000_000 - WRAP_SKEW_SEC, "limit": 0 }), "지금 이후 · 겉봉 시각 이틀 앞당김");
        let again: Value = serde_json::from_str(&live_req_with(&me, 1_800_000_000, RECONNECT_BACKLOG)).unwrap();
        assert_eq!(again[2]["limit"], 50, "다시 붙을 때는 끊긴 사이 겉봉까지");
        let (mut items, mut done) = (Vec::new(), Vec::new());
        let it = |n: u8| json!({ "id": format!("{n:064x}"), "from": "cd".repeat(32) });
        assert!(take_item(&mut items, &done, it(1), 10));
        assert!(!take_item(&mut items, &done, it(1), 11), "같은 겉봉(다른 릴레이) 두 번 안 넣음");
        done_push(&mut done, &[format!("{:064x}", 1)]);
        items.clear();
        assert!(!take_item(&mut items, &done, it(1), 12), "답한 겉봉은 60초 바퀴가 다시 줘도 안 넣음");
        assert!(take_item(&mut items, &done, it(2), 12));
        assert!(!take_item(&mut items, &done, json!({ "from": "x" }), 12), "번호 없는 것");
        for i in 0..(DONE_MAX as u32 + 3) { done_push(&mut done, &[format!("{i:064x}")]); }
        assert_eq!(done.len(), DONE_MAX);
    }

    #[test]
    fn 실시간_겉봉_분류_지갑_벡터() {
        // 지갑이 만든 듣기 요청 겉봉 = 듣기 요청 · 판매 요청 겉봉(auto-deliver 벡터) = 듣기 요청 아님
        let v: Value = serde_json::from_str(V).unwrap();
        let seller = key(v["doorSecret"].as_str().unwrap());
        assert!(open_listen(&seller, &v["requestWrap"]).is_some());
        let ad: Value = serde_json::from_str(include_str!("../../core/creator/auto-deliver-nostr-vectors.json")).unwrap();
        let ad_seller = key(ad["sellerSecret"].as_str().unwrap());
        assert!(open_listen(&ad_seller, &ad["requestWrap"]).is_none(), "판매 요청은 듣기 칸에 안 감");
        assert!(crate::relay::verify(&v["requestWrap"]), "실시간 길도 서명 확인 후");
    }

    #[test]
    fn 돈과_지갑_열쇠를_쓰지_않는다() {
        let src = include_str!("listen_door.rs");
        let body = &src[..src.find("#[cfg(test)]").unwrap()];
        for bad in ["sendtoaddress", "sendrawtransaction", "sendmany", "signrawtransaction", "call_rpc", "walletpassphrase", "lock_secret", "signmessage"] {
            assert!(!body.contains(bad), "{bad}");
        }
    }

    /// 실제 공개 릴레이 오래 붙여 두기(손으로만: scripts/listen-soak.mjs 가 부른다 — 시험 열쇠는 그 스크립트가 만들어 환경 변수로만 준다).
    /// 앱과 같은 watch_with · relay_pool 길로 구독하고, 받은 듣기 요청과 붙음·끊김을 한 줄씩 찍는다. 중간에 한 번 일부러 끊는다.
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    #[ignore]
    async fn 실제_릴레이_오래_붙여_두기() {
        let Ok(hexsk) = std::env::var("RV_SOAK_DOOR_SK") else { return };
        let sk: [u8; 32] = hex::decode(hexsk.trim()).unwrap().try_into().unwrap();
        let me = crate::wallet_link::pubkey_of(&sk).unwrap();
        let minutes: u64 = std::env::var("RV_SOAK_MIN").ok().and_then(|m| m.parse().ok()).unwrap_or(30);
        let kill_at: u64 = std::env::var("RV_SOAK_KILL_MIN").ok().and_then(|m| m.parse().ok()).unwrap_or(minutes / 2);
        let ms = || std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis();
        let seen = std::sync::Arc::new(Mutex::new(std::collections::VecDeque::<String>::new()));
        let relays: Vec<String> = crate::nostrpub::outside_relays();
        println!("SOAK start {} door={me} relays={}", ms(), relays.join(","));
        for url in relays.clone() {
            let (u1, u2) = (url.clone(), url.clone());
            let me2 = me.clone();
            tokio::spawn(watch_with(url, seen.clone(), || true, move || Some((sk, me2.clone())),
                move |k, e| { if let Some(v) = open_listen(k, e) { println!("SOAK recv {} {} {}", ms(), v["lp"].as_str().unwrap_or(""), u1); } },
                move |what| { let (w, why) = what.split_once(' ').unwrap_or((what, "")); println!("SOAK {w} {} {u2} {why}", ms()) }));
        }
        tokio::time::sleep(std::time::Duration::from_secs(kill_at * 60)).await;
        for url in &relays { println!("SOAK kill {} {url} {}", ms(), crate::relay_pool::kill_for_test(url)); }
        tokio::time::sleep(std::time::Duration::from_secs((minutes - kill_at) * 60)).await;
        println!("SOAK end {}", ms());
    }
}
