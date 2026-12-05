//! 라비+ 「전곡 듣기」 판매자 쪽 문 — 하루짜리 **듣기 사본**의 열쇠를 Nostr 로 내준다. (12-06 music2 · 데스크탑)
//!
//! 형식 정본 = 지갑 저장소 `core/media/listen-grant.ts`(이 저장소 core/media/ 에 바이트 그대로 복사). 시험이 그쪽 벡터로 대조한다.
//!  ① 손님 → 나: NIP-17 겉봉(kind 1059, `p` = 내 창구 열쇠). 안 글 = `{"rvad1":"listen","p":상품 ID,"pass":라비+ 이용권 글,"lp":듣기 공개키}`.
//!     보낸 열쇠 = 손님의 이야기 신원 키(이용권의 p 와 같아야 한다 — 판정은 화면 엔진 decideListen).
//!     → 듣기 받은 칸(listen-inbox.json, 200개 상한, 오래된 것부터 밀림)에 넣는다. **「라비+ 듣기 사본 내주기」를 켰을 때만.**
//!  ② 나 → 손님: 상태 글 kind 31411(덮어쓰기), tags `[["d",D],["expiration",끝]]`,
//!     D = sha256("rv-listen-grant:1\n" + 상품 ID + "\n" + 듣기 공개키), 내용 = NIP-44(내 창구 열쇠 ↔ 손님 신원 키) 화면 엔진이 만든 JSON 그대로.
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

/// 문 바퀴(auto_deliver_door)가 판매 요청이 아닌 겉봉을 넘긴다. true = 듣기 요청이었다(켜져 있으면 받은 칸에 넣음).
pub fn take(sk: &[u8; 32], gift: &Value) -> bool {
    let Some(item) = open_listen(sk, gift) else { return false };
    if !is_on() { return true; }
    if let Ok(_g) = GATE.lock() {
        let mut items = inbox_items();
        inbox_push(&mut items, item, now());
        let _ = write_json(INBOX, &json!({ "items": items }));
    }
    true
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
    if !on { let _ = write_json(INBOX, &json!({ "items": [] })); }
    Ok(on)
}

#[tauri::command(async)]
pub fn listen_inbox_drop(ids: Vec<String>) -> Result<usize, String> {
    let _g = GATE.lock().map_err(|_| "x")?;
    let before = inbox_items();
    let left: Vec<Value> = before.iter().filter(|x| !ids.iter().any(|id| x["id"] == id.as_str())).cloned().collect();
    let n = before.len() - left.len();
    if n > 0 { write_json(INBOX, &json!({ "items": left }))?; }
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
    fn 돈과_지갑_열쇠를_쓰지_않는다() {
        let src = include_str!("listen_door.rs");
        let body = &src[..src.find("#[cfg(test)]").unwrap()];
        for bad in ["sendtoaddress", "sendrawtransaction", "sendmany", "signrawtransaction", "call_rpc", "walletpassphrase", "lock_secret", "signmessage"] {
            assert!(!body.contains(bad), "{bad}");
        }
    }
}
