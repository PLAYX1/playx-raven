//! 「자고 있어도 팔기」 — 판매 창구(12-05 페이블 판정 3번). 이 파일은 **저장·문·알림 다리**만 한다.
//!
//! 판정과 열쇠 글은 화면 쪽 TS(`src/auto-deliver.ts` → 지갑 core `core/creator/auto-deliver.ts` · `lock.ts`)가 만든다.
//! 새 암호를 Rust 에 다시 쓰지 않으려는 것이다(🔴 RV-LOCK 암호 조합은 아직 독립 검수 전 — lock.ts 머리 주석).
//!
//! ## 무엇을 하나
//!
//! - **문 두 개**(판매자 게이트웨이 — 오락실 청구서와 같은 바깥 길, server.rs):
//!   - `POST /lock/request` 몸 = 구매자의 열람 요청 글(`RVLQ1.…`, 결제한 주소의 서명). 켜져 있을 때만 받는다.
//!     받은 글은 `auto-deliver-inbox.json` 에 쌓는다(화면이 잠겼거나 꺼져 있어도 잃지 않게). 모양만 본다 — 판정은 TS 가 한다.
//!   - `GET /lock/grant/<txid>/<열람 공개키>` — 그 주문이 어디까지 왔나(waiting · delivered · refused). delivered 면 열쇠 글을 준다.
//!     열쇠 글은 구매자 열람 공개키로 싸여 있어 주소를 아는 남이 받아도 못 쓴다. 대기열 파일에서 읽기만 한다.
//! - **저장**: 대기열(`auto-deliver-queue.json`, TS 가 통째로 쓴다 · 원자적 쓰기) · 받은 요청 · 켜기/끄기 · 기록(`auto-deliver.log`, 줄마다 JSON, 512KB 넘으면 한 번 돌림).
//! - **깨우기**: 켜져 있으면 60초마다 화면에 `auto-deliver-tick` 를 보낸다(창이 숨어 있어도). 요청이 들어오면 바로 한 번.
//!   켜져 있는 동안은 컴퓨터가 잠들지 않게 붙잡는다(awake.rs — 화면은 꺼져도 된다).
//! - **폰 알림**: 「팔렸어요」 요약(숫자만)을 연결한 폰마다 서명해 연결 쪽지 보낼 곳에 둔다(wallet_link::queue_sold). 보내기는 연결 바퀴가 하고,
//!   못 보내면 다음 바퀴에 다시 보낸다.
//!
//! ## 🔴 하지 않는 것
//!
//! - 돈을 보내지 않는다(이 파일에 노드 송금 호출이 없다 — 시험이 본다). 열쇠 글만 내준다.
//! - 잠금(대기화면·매장용)을 우회하지 않는다: 이 파일의 명령은 `LOCKED_ALLOWED` 에 넣지 않는다. 잠겨 있으면 화면 쪽 처리가 멈추고
//!   (상품 열쇠 읽기 명령이 거부된다) 받은 요청은 쌓아 둔다 — 잠금을 풀면 이어서 전달한다. 화면에 그렇게 적는다.
//! - 회사 서버가 열쇠를 들지 않는다. 문은 판매자 자기 컴퓨터다.

use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::Write;
use std::sync::{Mutex, OnceLock};

const SETTINGS: &str = "auto-deliver.json";
const QUEUE: &str = "auto-deliver-queue.json";
const INBOX: &str = "auto-deliver-inbox.json";
const LOG: &str = "auto-deliver.log";
/// 열람 요청 글 한 장의 상한(core lock.ts 요청 글은 1KB 남짓).
/// 요청 글 최대 길이 — 상품 문서 곡(RVPQ1 = 요청 + 주문 원문)까지. core auto-deliver-nostr DELIVER_REQUEST_MAX 와 같다.
pub(crate) const MAX_REQUEST_BYTES: usize = 6000;
/// 아직 처리 안 한 받은 요청의 상한(넘치면 503 — 판매자 화면이 처리하면 다시 받는다).
pub(crate) const INBOX_MAX: usize = 500;
/// 한 손님(IP)이 한 시간에 보낼 수 있는 요청 수.
pub(crate) const PER_CLIENT_PER_HOUR: usize = 30;
const QUEUE_MAX_BYTES: usize = 16 * 1024 * 1024;
const LOG_MAX_BYTES: u64 = 512 * 1024;
pub const TICK_EVENT: &str = "auto-deliver-tick";
const TICK_SECS: u64 = 60;

static GATE: Mutex<()> = Mutex::new(());
static RATE: Mutex<Option<HashMap<String, Vec<i64>>>> = Mutex::new(None);
static APP: OnceLock<tauri::AppHandle> = OnceLock::new();

fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}
fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}
fn path(name: &str) -> std::path::PathBuf { crate::paths::app_file(name) }
fn read_json(name: &str) -> Option<Value> { std::fs::read(path(name)).ok().and_then(|b| serde_json::from_slice(&b).ok()) }
fn write_json(name: &str, v: &Value) -> Result<(), String> {
    crate::payout_guard::atomic_write(&path(name), &serde_json::to_vec(v).map_err(|_| "저장 오류")?)
}
fn hex64(s: &str) -> bool { s.len() == 64 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) }

/* ── 켜기·끄기 ────────────────────────────────────────────────────────── */

/// 「자고 있어도 팔기」가 켜져 있나. 파일이 없거나 깨졌으면 꺼짐(기본 꺼짐 — 사람이 켠다).
pub fn is_on() -> bool { read_json(SETTINGS).and_then(|v| v["on"].as_bool()).unwrap_or(false) }
/// 12-14 3차(아스트라 P1-4): **받기**(구매 요청 받는 문 · Nostr 받기)는 자동 보내기와 따로 —
/// 자동 보내기가 켜져 있거나, 이 컴퓨터에서 올린 곡(song_sell · linkId "desk")이 하나라도 있으면 받는다.
/// 「내가 보고 보내기」(기본)여도 산 사람 요청이 쌓여 화면 목록에 보인다. **보내기**(엔진 판정·열쇠 글 만들기)는 여전히 켜졌을 때만.
pub(crate) fn receiving(on: bool, desk_products: bool) -> bool { on || desk_products }
pub fn receiving_on() -> bool { receiving(is_on(), !desk_ids().is_empty()) }
/// 사는 사람에게 알리는 값: 파는 상품이 있으면 지금 저절로 보내는지, 없으면 None.
pub(crate) fn auto_signal() -> Option<bool> { (!products().is_empty()).then(|| is_on() && !crate::app_lock::is_locked()) }
/// 이 컴퓨터에서 올린 곡(linkId "desk")의 상품 ID.
fn desk_ids() -> Vec<String> { products().iter().filter(|p| p["linkId"] == "desk").filter_map(|p| p["productId"].as_str().map(str::to_string)).collect() }
/// 12-14 7차(페이블 P1): 자동 보내기가 꺼져 있을 때 받는 요청 = 이 컴퓨터에서 올린 곡(desk)의 상품 요청(RVPQ1 · 자산 RVP1:<상품 ID>)만.
/// 그 밖(폰이 맡긴 상품 · 매니페스트 곡 RVLQ1)은 3차 이전처럼 503 off — 꺼져 있는 동안 받은 함을 채워 진짜 요청을 막지 못한다.
pub(crate) fn admit(on: bool, desk: &[String], text: &str) -> bool {
    on || request_inner(text).and_then(|v| v["asset"].as_str().map(str::to_string))
        .and_then(|a| a.strip_prefix("RVP1:").map(str::to_string))
        .is_some_and(|id| desk.iter().any(|d| d == &id))
}

fn set_on(on: bool) -> Result<bool, String> {
    let _g = GATE.lock().map_err(|_| "x")?;
    write_json(SETTINGS, &json!({ "on": on, "changed": now() }))?;
    append_log(&json!({ "at": now_ms(), "kind": if on { "on" } else { "off" } }));
    crate::seller_status::kick(); // 사는 사람이 보는 「바로 보내요 / 직접 보내요」를 바로 바꾼다
    Ok(on)
}

/* ── 받은 요청(문 → 화면) ─────────────────────────────────────────────── */

/// 열람 요청 글 모양(RVLQ1. 매니페스트 곡 · RVPQ1. 폰에서 올린 상품 문서 곡(12-06) + base64url). 판정(서명·결제)은 화면 쪽 TS 가 한다.
pub(crate) fn request_shape_ok(text: &str) -> bool {
    let t = text.trim();
    t.len() <= MAX_REQUEST_BYTES && t.len() > 20 && (t.starts_with("RVLQ1.") || t.starts_with("RVPQ1."))
        && t[6..].bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}
/// 요청 글 → 안쪽 RVLQ1 JSON(RVPQ1 이면 감싼 글의 request 칸을 한 번 더 푼다). 서명은 보지 않는다.
pub(crate) fn request_inner(text: &str) -> Option<Value> {
    use base64::Engine;
    let dec = |b: &str| base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(b.trim_end_matches('=')).ok().and_then(|raw| serde_json::from_slice::<Value>(&raw).ok());
    let t = text.trim();
    if let Some(b) = t.strip_prefix("RVPQ1.") {
        let outer = dec(b)?;
        return dec(outer["request"].as_str()?.trim().strip_prefix("RVLQ1.")?);
    }
    dec(t.strip_prefix("RVLQ1.")?)
}
fn request_id(text: &str) -> String { hex::encode(Sha256::digest(text.trim().as_bytes())) }

fn inbox_items() -> Vec<Value> {
    read_json(INBOX).and_then(|v| v["items"].as_array().cloned()).unwrap_or_default()
}

/// 한 시간 창의 요청 수 한도(메모리 — 앱을 다시 켜면 비워진다).
pub(crate) fn rate_ok(map: &mut HashMap<String, Vec<i64>>, client: &str, at: i64) -> bool {
    map.retain(|_, v| { v.retain(|t| *t > at - 3600); !v.is_empty() });
    let v = map.entry(client.to_string()).or_default();
    if v.len() >= PER_CLIENT_PER_HOUR { return false; }
    v.push(at);
    true
}

/// 요청 한 장을 받는다. 돌려주는 값 = 요청 id(같은 글이면 같은 id — 두 번 쌓지 않는다).
/// 오류 = (HTTP 상태, 짧은 이유): 꺼짐 503 off · 모양 400 bad-request · 한도 429 rate · 가득 503 busy.
pub(crate) fn inbox_add(text: &str, client: &str) -> Result<String, (u16, &'static str)> {
    if !receiving_on() { return Err((503, "off")); }
    if !request_shape_ok(text) { return Err((400, "bad-request")); }
    if !admit(is_on(), &desk_ids(), text) { return Err((503, "off")); }
    let id = request_id(text);
    let _g = GATE.lock().map_err(|_| (500, "internal"))?;
    let mut items = inbox_items();
    if items.iter().any(|x| x["id"] == id.as_str()) { return Ok(id); }
    {
        let mut r = RATE.lock().map_err(|_| (500, "internal"))?;
        if !rate_ok(r.get_or_insert_with(HashMap::new), client, now()) { return Err((429, "rate")); }
    }
    if items.len() >= INBOX_MAX { return Err((503, "busy")); }
    items.push(json!({ "id": id, "text": text.trim(), "at": now_ms() }));
    write_json(INBOX, &json!({ "items": items })).map_err(|_| (500, "store"))?;
    drop(_g);
    append_log(&json!({ "at": now_ms(), "kind": "request", "id": &id[..16] }));
    wake();
    Ok(id)
}

/* ── 주문 상태(문 ← 대기열) ───────────────────────────────────────────── */

/// 대기열(TS 가 쓴 글)에서 (txid, 열람 공개키) 주문을 찾는다. 공개해도 되는 칸만 돌려준다.
pub(crate) fn status_from_queue(queue: &Value, txid: &str, lock_pub: &str) -> Option<Value> {
    let o = queue["orders"].as_array()?.iter().find(|o| o["txid"] == txid && o["lockPub"] == lock_pub)?;
    let state = o["state"].as_str().unwrap_or("waiting");
    let mut out = json!({ "state": state, "conf": o["conf"].as_i64().unwrap_or(0), "need": o["need"].as_i64().unwrap_or(0) });
    if let Some(c) = o["code"].as_str() { out["code"] = json!(c); }
    if state == "delivered" {
        let g = o["grant"].as_str()?;
        if !g.starts_with("RVLG1.") { return None; }
        out["grant"] = json!(g);
    }
    Some(out)
}

pub(crate) fn grant_status(txid: &str, lock_pub: &str) -> Result<Value, (u16, &'static str)> {
    if !hex64(txid) || !hex64(lock_pub) { return Err((400, "bad-request")); }
    if let Some(v) = read_json(QUEUE).as_ref().and_then(|q| status_from_queue(q, txid, lock_pub)) { return Ok(v); }
    // 아직 화면이 대기열에 옮기지 않은 받은 요청.
    let queued = inbox_items().iter().any(|x| x["text"].as_str().is_some_and(|t| request_mentions(t, txid, lock_pub)));
    if queued { return Ok(json!({ "state": "queued", "on": is_on() })); }
    Err((404, "unknown"))
}

/// 요청 글 안의 txid·lockPub 를 본다(서명은 보지 않는다 — 상태 표시용).
pub(crate) fn request_mentions(text: &str, txid: &str, lock_pub: &str) -> bool {
    request_inner(text).is_some_and(|v| v["txid"] == txid && v["lockPub"] == lock_pub)
}

/* ── 폰이 맡긴 상품(12-06 · wallet-link 'pkey') ────────────────────────── */

const PRODUCTS: &str = "auto-deliver-products.json";
/// 판매 목록 상한. 🔴 다 차면 **새 등록을 막는다** — 오래된 문서를 지우면 그 상품을 산 사람이 파일을 못 받는다(12-17 고침).
const PRODUCTS_MAX: usize = 2000;
const OLDER_MAX: usize = 20;
pub(crate) const ERR_PRODUCTS_FULL: &str = "FULL:이 컴퓨터가 맡을 수 있는 상품 자리(2000개)가 다 찼어요. 새 상품은 올리지 않았어요.";
/// 폰이 맡긴 상품 하나를 받는다: 상품 문서 글(공개)은 목록 파일에, 상품 열쇠 K 는 열쇠 폴더(`p.<상품 ID>`, 덮어쓰지 않음)에.
/// 서명·상품 ID 확인은 화면 엔진(core readDeskProducts)이 쓸 때마다 다시 한다. 같은 상품에 다른 열쇠가 오면 거절(EXISTS).
pub(crate) fn accept_product(product_id: &str, doc: &str, key_hex: &str, link_id: &str) -> Result<bool, String> {
    if !hex64(product_id) || !hex64(key_hex) || doc.is_empty() || doc.len() > 16_384 || serde_json::from_str::<Value>(doc).map(|v| !v.is_object()).unwrap_or(true) {
        return Err("상품 모양이 올바르지 않아요.".into());
    }
    crate::lockkey::put_product_key(product_id, key_hex)?;
    register_product(product_id, doc, link_id, true)
}
/// 12-14 데스크탑에서 만든 곡(song_sell.rs): 상품 열쇠는 이미 `p.<상품 ID>` 에 있다 — 문서 글만 폰이 맡긴 상품과 **같은 목록**에 둔다.
/// 그래서 판매 창구 엔진(src/auto-deliver.ts readDeskProducts)이 폰 곡과 똑같이 판정한다. 열쇠가 없으면 거절.
pub(crate) fn register_desk_product(product_id: &str, doc: &str) -> Result<bool, String> {
    if !hex64(product_id) || doc.is_empty() || doc.len() > 16_384 || serde_json::from_str::<Value>(doc).map(|v| !v.is_object()).unwrap_or(true) {
        return Err("상품 모양이 올바르지 않아요.".into());
    }
    if !matches!(crate::lockkey::get_named_key(&format!("p.{product_id}")), Ok(Some(_))) {
        return Err("이 상품의 잠금 정보가 이 컴퓨터에 없어요. 올리지 않았어요.".into());
    }
    register_product(product_id, doc, "desk", false)
}
/// 문서 글의 판 번호(rev). 읽지 못하면 None.
fn rev_of(doc: &str) -> Option<i64> { serde_json::from_str::<Value>(doc).ok().and_then(|v| v["rev"].as_i64()) }
/// 12-14 2차(페이블 F1): 같은 상품 ID 에 이미 글이 있으면 — 같은 글이면 손대지 않고(Ok(false)), 판 번호가 더 크지 않은 다른 글은 거절한다.
/// 다시 켠 뒤 같은 곡을 다시 올려도 옛 주문이 판정받는 문서가 바뀌지 않게. (폰이 맡긴 상품 길 accept_product 는 예전처럼 바꿔 넣는다.)
pub(crate) fn desk_replace_ok(old_doc: &str, new_doc: &str) -> Result<bool, String> {
    if old_doc == new_doc { return Ok(false); }
    match (rev_of(old_doc), rev_of(new_doc)) {
        (Some(o), Some(n)) if n > o => Ok(true),
        _ => Err("이 상품에는 이미 다른 문서가 있어요. 바꾸지 않았어요.".into()),
    }
}
/// 데스크탑에서 만든 곡을 판매 목록에서 뺀다(song_sell.rs 가 장터에 그 상품이 **없다고** 확인한 뒤에만 부른다). linkId "desk" 만.
pub(crate) fn unregister_desk_product(product_id: &str) -> Result<bool, String> {
    if !hex64(product_id) { return Err("상품 모양이 올바르지 않아요.".into()); }
    let _g = GATE.lock().map_err(|_| "x")?;
    let mut list = products();
    let before = list.len();
    list.retain(|p| !(p["productId"] == product_id && p["linkId"] == "desk"));
    if list.len() == before { return Ok(false); }
    write_json(PRODUCTS, &json!({ "products": list }))?;
    Ok(true)
}
/// 판매 목록의 어느 문서 글에든 이 글자(곡 CID)가 적혀 있나 — 적혀 있으면 그 곡은 빼지 않는다.
pub(crate) fn any_doc_mentions(needle: &str) -> bool {
    !needle.is_empty() && products().iter().any(|p| p["doc"].as_str().is_some_and(|d| d.contains(needle)))
}
fn register_product(product_id: &str, doc: &str, link_id: &str, replace_any: bool) -> Result<bool, String> {
    let _g = GATE.lock().map_err(|_| "x")?;
    let mut list = read_json(PRODUCTS).and_then(|v| v["products"].as_array().cloned()).unwrap_or_default();
    if !replace_any {
        if let Some(old) = list.iter().find(|p| p["productId"] == product_id).and_then(|p| p["doc"].as_str()) {
            if !desk_replace_ok(old, doc)? { return Ok(false); }
        }
    }
    if list.len() >= PRODUCTS_MAX && !list.iter().any(|p| p["productId"] == product_id) {
        append_log(&json!({ "at": now_ms(), "kind": "products-full", "id": &product_id[..16] }));
        return Err(ERR_PRODUCTS_FULL.into());
    }
    let fresh = !list.iter().any(|p| p["productId"] == product_id && p["doc"] == doc);
    // 문서가 바뀌어도 옛 판은 같이 둔다: 이미 산 사람의 주문은 **그 주문이 가리키는 판**으로 판정해 내준다(src/auto-deliver.ts).
    let mut older: Vec<Value> = vec![];
    for p in list.iter().filter(|p| p["productId"] == product_id) {
        older.extend(p["older"].as_array().cloned().unwrap_or_default());
        older.push(p["doc"].clone());
    }
    older.retain(|d| d.as_str().is_some_and(|d| d != doc));
    if older.len() > OLDER_MAX { return Err("이 상품은 너무 여러 번 바뀌어서 더 바꿀 수 없어요. 바꾸지 않았어요.".into()); }
    list.retain(|p| p["productId"] != product_id);
    let mut row = json!({ "productId": product_id, "doc": doc, "at": now_ms(), "linkId": link_id });
    if !older.is_empty() { row["older"] = json!(older); }
    list.push(row);
    write_json(PRODUCTS, &json!({ "products": list }))?;
    drop(_g);
    append_log(&json!({ "at": now_ms(), "kind": "product", "id": &product_id[..16] }));
    Ok(fresh)
}
fn products() -> Vec<Value> { read_json(PRODUCTS).and_then(|v| v["products"].as_array().cloned()).unwrap_or_default() }

/* ── 기록 ────────────────────────────────────────────────────────────── */

fn append_log(line: &Value) {
    let p = path(LOG);
    if std::fs::metadata(&p).map(|m| m.len() > LOG_MAX_BYTES).unwrap_or(false) {
        let _ = std::fs::rename(&p, p.with_extension("log.1"));
    }
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&p) {
        let _ = writeln!(f, "{}", serde_json::to_string(line).unwrap_or_default());
    }
}
fn log_tail(n: usize) -> Vec<Value> {
    let text = std::fs::read_to_string(path(LOG)).unwrap_or_default();
    let lines: Vec<&str> = text.lines().collect();
    lines[lines.len().saturating_sub(n)..].iter().filter_map(|l| serde_json::from_str(l).ok()).collect()
}

/* ── 깨우기 ──────────────────────────────────────────────────────────── */

fn wake() {
    if let Some(app) = APP.get() {
        use tauri::Emitter;
        let _ = app.emit(TICK_EVENT, json!({ "at": now_ms() }));
    }
}
/// 켤 때 한 번 부른다: 켜져 있는 동안 60초마다 화면을 깨운다.
pub fn start(app: tauri::AppHandle) {
    let _ = APP.set(app);
    tauri::async_runtime::spawn(async {
        loop {
            // 12-06 Nostr 문: 릴레이에서 요청을 받아 오고(받은 칸) 상태·열쇠 글을 올린다 — 나가기만 한다(들어오는 포트 없음).
            if receiving_on() { let _ = crate::auto_deliver_door::tick().await; if is_on() { wake(); } }
            tokio::time::sleep(std::time::Duration::from_secs(TICK_SECS)).await;
        }
    });
    // 12-06 보관 컴퓨터 바퀴(지정·돕기 · 30분마다 · 판매 창구 켜짐과 따로): 나를 지정한 판매자 목록이 없고 돕기가 꺼져 있으면 붙잡는 것 없이 끝난다.
    tauri::async_runtime::spawn(async {
        tokio::time::sleep(std::time::Duration::from_secs(120)).await;
        loop {
            let _ = crate::keepers::tick().await;
            // 12-06 내 컴퓨터끼리 서로 보관(켜 두었을 때만 · 열쇠 없으면 그냥 넘어감)
            let _ = crate::own_mirror::own_mirror_tick().await;
            // 12-07 내가 산 파일 나눠 주기 — 하루 미터만 맞춘다(seed.rs)
            crate::seed::tick().await;
            tokio::time::sleep(std::time::Duration::from_secs(30 * 60)).await;
        }
    });
}

/// 최근 전달 수(보관 신호의 「오늘 전달」) — 대기열의 deliveredAt(ms) 기준.
pub(crate) fn delivered_since(sec: i64) -> u64 {
    std::fs::read(path(QUEUE)).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        .and_then(|q| q["orders"].as_array().map(|a| a.iter().filter(|o| o["state"].as_str() == Some("delivered") && o["deliveredAt"].as_i64().unwrap_or(0) / 1000 >= sec).count() as u64))
        .unwrap_or(0)
}

/* ── 화면 명령 ───────────────────────────────────────────────────────── */

/// 켜기·대기열·받은 요청·최근 기록을 한 번에.
#[tauri::command(async)]
pub fn auto_deliver_state() -> Result<Value, String> {
    let queue = std::fs::read_to_string(path(QUEUE)).ok();
    // doorPub = 손님이 Nostr 로 요청을 보낼 내 창구 공개키(곡 링크·판매자 상태판에 싣는 그것). 가게 열쇠가 없으면 null(만들지 않는다).
    // products = 폰이 맡긴 상품 문서 글(공개 정보 · 열쇠는 없다).
    Ok(json!({ "on": is_on(), "queue": queue, "inbox": inbox_items(), "log": log_tail(40), "doorPub": crate::auto_deliver_door::door_pub(), "products": products(),
        // 12-06 「보관 + 자동 전달」로 건네받은 다른 내 컴퓨터의 매니페스트 곡(엔진 mine 에 더함)
        "handedMine": crate::keepers::handed_mine() }))
}

/// 켜기·끄기. 켜면 컴퓨터를 깨워 두고(awake), 끄면 놓는다.
#[tauri::command(async)]
pub fn auto_deliver_set(on: bool) -> Result<bool, String> {
    let r = set_on(on)?;
    crate::awake::sync_with_mode();
    if r { wake(); }
    Ok(r)
}

/// 대기열 통째 저장(TS 만 쓴다). JSON 이 아니거나 너무 크면 거절 — 옛 파일을 그대로 둔다.
#[tauri::command(async)]
pub fn auto_deliver_store(queue: String) -> Result<(), String> {
    if queue.len() > QUEUE_MAX_BYTES { return Err("대기열이 너무 커요.".into()); }
    let v: Value = serde_json::from_str(&queue).map_err(|_| "대기열 모양이 아니에요.")?;
    if v["v"] != 1 || !v["orders"].is_array() { return Err("대기열 모양이 아니에요.".into()); }
    let _g = GATE.lock().map_err(|_| "x")?;
    crate::payout_guard::atomic_write(&path(QUEUE), queue.as_bytes())?;
    drop(_g);
    crate::auto_deliver_door::kick();
    Ok(())
}

/// 화면에서 손으로 붙여 넣은 요청(켜져 있을 때만). 문과 같은 검사.
#[tauri::command(async)]
pub fn auto_deliver_inbox_add(text: String) -> Result<String, String> {
    inbox_add(&text, "local").map_err(|(_, why)| match why {
        "off" => "「자고 있어도 팔기」가 꺼져 있어요.".to_string(),
        "bad-request" => "열람 요청 글이 아니에요.".to_string(),
        _ => format!("받지 못했어요({why})"),
    })
}

/// 대기열로 옮긴 받은 요청을 지운다(옮긴 뒤에만 — 순서가 바뀌어 꺼져도 다시 옮기면 같은 주문이라 두 번 생기지 않는다).
#[tauri::command(async)]
pub fn auto_deliver_inbox_drop(ids: Vec<String>) -> Result<usize, String> {
    let _g = GATE.lock().map_err(|_| "x")?;
    let before = inbox_items();
    let left: Vec<Value> = before.iter().filter(|x| !ids.iter().any(|id| x["id"] == id.as_str())).cloned().collect();
    let n = before.len() - left.len();
    if n > 0 { write_json(INBOX, &json!({ "items": left }))?; }
    Ok(n)
}

/// 기록 한 줄(화면이 정한 짧은 사실만 — 열쇠 글·요청 글 전체는 적지 않는다).
#[tauri::command(async)]
pub fn auto_deliver_note(line: Value) -> Result<(), String> {
    let s = serde_json::to_string(&line).map_err(|_| "x")?;
    if s.len() > 2000 || ["grant", "request", "key"].iter().any(|k| !line[*k].is_null()) { return Err("기록에 넣지 않는 칸이에요.".into()); }
    let mut l = line;
    l["at"] = json!(now_ms());
    append_log(&l);
    Ok(())
}

/// 12-06 잠긴 파일 보관·내주기: 판매 창구가 바퀴마다 「지금 붙잡아 내줄 암호문 CID」 전체를 넘긴다
/// (내 곡·내 상품 암호문 + 켰을 때만 함께 보관하는 것). 이 컴퓨터 IPFS 에 붙잡고(pin, 이미 있으면 그대로),
/// 판매자 게이트웨이(/ipfs/<cid>)가 그 CID 만 내준다. 목록에서 빠진 것은 내주기만 멈춘다(지우기는 사람이 고른다).
/// 돌려주는 값 = { serving, pinned, failed }.
#[tauri::command]
pub async fn auto_deliver_serve(cids: Vec<String>) -> Result<Value, String> {
    if cids.len() > FILES_MAX { return Err("너무 많아요.".into()); }
    let set: std::collections::HashSet<String> = cids.into_iter().filter(|c| crate::arcade::cid_ok(c)).collect();
    let (mut pinned, mut failed) = (0usize, 0usize);
    for c in &set {
        match crate::ipfs::pin_add(c.clone()).await { Ok(_) => pinned += 1, Err(_) => failed += 1 }
    }
    crate::arcade_gw::set_files(&set);
    Ok(serde_json::json!({ "serving": set.len(), "pinned": pinned, "failed": failed }))
}
pub(crate) const FILES_MAX: usize = 2000;

/// 「팔렸어요」 요약을 연결한 폰마다 서명해 보낼 곳에 둔다. 돌려주는 값 = 보낼 폰 수.
#[tauri::command]
pub async fn auto_deliver_notify(summary: Value) -> Result<usize, String> {
    crate::wallet_link::queue_sold(&summary).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn req(txid: &str, lock_pub: &str) -> String {
        use base64::Engine;
        let body = json!({ "v": 1, "asset": "RV.M.T", "txid": txid, "lockPub": lock_pub, "at": 1, "sig": "x" });
        format!("RVLQ1.{}", base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(serde_json::to_vec(&body).unwrap()))
    }

    #[test]
    fn 요청_모양만_받는다() {
        assert!(request_shape_ok(&req(&"a".repeat(64), &"b".repeat(64))));
        for bad in ["", "RVLQ1.", "RVLG1.abcabcabcabcabcabcabc", "RVLQ1.abc def ghi jkl mno pqr", "<script>RVLQ1.aaaaaaaaaaaaaaaaaaaaaa"] {
            assert!(!request_shape_ok(bad), "{bad}");
        }
        assert!(!request_shape_ok(&format!("RVLQ1.{}", "a".repeat(MAX_REQUEST_BYTES))));
    }

    #[test]
    fn 한_시간_한도() {
        let mut m = HashMap::new();
        for i in 0..PER_CLIENT_PER_HOUR { assert!(rate_ok(&mut m, "ip:1", 1000 + i as i64)); }
        assert!(!rate_ok(&mut m, "ip:1", 2000));
        assert!(rate_ok(&mut m, "ip:2", 2000), "다른 손님은 따로");
        assert!(rate_ok(&mut m, "ip:1", 1000 + 3601 + PER_CLIENT_PER_HOUR as i64), "한 시간 지나면 다시");
    }

    #[test]
    fn 상태는_대기열에서_공개_칸만() {
        let (t, l) = ("c".repeat(64), "d".repeat(64));
        let q = json!({ "v": 1, "orders": [
            { "txid": t, "lockPub": l, "state": "delivered", "grant": "RVLG1.xyz", "conf": 1, "need": 1, "request": "RVLQ1.secret-ish", "sellerAtoms": "1" },
        ]});
        let s = status_from_queue(&q, &t, &l).unwrap();
        assert_eq!(s["state"], "delivered");
        assert_eq!(s["grant"], "RVLG1.xyz");
        assert!(s.get("request").is_none() && s.get("sellerAtoms").is_none(), "요청 글·판매자 몫은 문으로 안 나간다");
        let w = json!({ "v": 1, "orders": [{ "txid": t, "lockPub": l, "state": "refused", "code": "fee-missing", "conf": 3, "need": 1 }] });
        let s = status_from_queue(&w, &t, &l).unwrap();
        assert_eq!(s["state"], "refused");
        assert_eq!(s["code"], "fee-missing");
        assert!(s.get("grant").is_none());
        // 전달됨인데 열쇠 글 모양이 아니면 아무것도 주지 않는다.
        let bad = json!({ "v": 1, "orders": [{ "txid": t, "lockPub": l, "state": "delivered", "grant": "zzz" }] });
        assert!(status_from_queue(&bad, &t, &l).is_none());
        assert!(status_from_queue(&q, &t, &"e".repeat(64)).is_none(), "다른 열람 공개키");
    }

    #[test]
    fn 받은_요청은_txid_와_공개키로_찾는다() {
        let (t, l) = ("c".repeat(64), "d".repeat(64));
        assert!(request_mentions(&req(&t, &l), &t, &l));
        assert!(!request_mentions(&req(&t, &l), &t, &"e".repeat(64)));
        assert!(!request_mentions("RVLQ1.@@@", &t, &l));
    }

    struct Home { dir: std::path::PathBuf, _lock: std::sync::MutexGuard<'static, ()> }
    impl Home {
        fn new() -> Self {
            let lock = crate::paths::TEST_ENV.lock().unwrap_or_else(|e| e.into_inner());
            let dir = crate::paths::test_fixture_root().join(format!("test-auto-deliver-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            std::env::set_var("PLAYX_RAVEN_HOME", &dir);
            Self { dir, _lock: lock }
        }
    }
    impl Drop for Home {
        fn drop(&mut self) { std::env::remove_var("PLAYX_RAVEN_HOME"); let _ = std::fs::remove_dir_all(&self.dir); }
    }

    #[test]
    fn 목록이_가득_차도_팔던_상품의_문서는_지우지_않고_새_등록을_막는다() {
        let _home = Home::new();
        let id = |i: usize| format!("{i:064x}");
        let doc = r#"{"v":1,"rev":0}"#;
        write_json(PRODUCTS, &json!({ "products": (0..PRODUCTS_MAX).map(|i| json!({ "productId": id(i), "doc": doc, "at": 1, "linkId": "desk" })).collect::<Vec<_>>() })).unwrap();
        let new = id(999_999);
        crate::lockkey::put_product_key(&new, &"cd".repeat(32)).unwrap();
        assert_eq!(register_desk_product(&new, doc).unwrap_err(), ERR_PRODUCTS_FULL);
        assert_eq!(accept_product(&id(999_998), doc, &"cd".repeat(32), "link").unwrap_err(), ERR_PRODUCTS_FULL, "폰이 맡긴 상품도 같다");
        assert_eq!((products().len(), products()[0]["productId"].clone()), (PRODUCTS_MAX, json!(id(0))), "첫 상품이 그대로 있다");
        // 이미 있는 상품의 새 판은 받는다.
        crate::lockkey::put_product_key(&id(5), &"cd".repeat(32)).unwrap();
        assert!(register_desk_product(&id(5), r#"{"v":1,"rev":1}"#).unwrap());
        assert_eq!(products().len(), PRODUCTS_MAX);
    }

    #[test]
    fn 데스크탑에서_만든_곡은_열쇠가_있을_때만_같은_목록에_든다() {
        let _home = Home::new();
        let pid = "ab".repeat(32);
        let doc = r#"{"v":1,"kind":"music"}"#;
        assert!(register_desk_product(&pid, doc).is_err(), "p.<상품 ID> 열쇠가 없으면 거절");
        crate::lockkey::put_product_key(&pid, &"cd".repeat(32)).unwrap();
        assert!(register_desk_product("zz", doc).is_err());
        assert!(register_desk_product(&pid, "[1]").is_err());
        assert!(register_desk_product(&pid, doc).unwrap(), "처음");
        assert!(!register_desk_product(&pid, doc).unwrap(), "같은 글은 그대로");
        let at = products()[0]["at"].clone();
        // 12-14 2차 F1: 같은 상품 ID·같은 판에 다른 글은 거절 · 옛 글 그대로(시각도 그대로).
        let other = r#"{"v":1,"kind":"music","rev":0,"sig":"x"}"#;
        let first = r#"{"v":1,"kind":"music","rev":0,"sig":"a"}"#;
        let pid2 = "ef".repeat(32);
        crate::lockkey::put_product_key(&pid2, &"cd".repeat(32)).unwrap();
        assert!(register_desk_product(&pid2, first).unwrap());
        assert!(register_desk_product(&pid2, other).is_err(), "같은 판 다른 글 거절");
        assert_eq!(products().iter().find(|p| p["productId"] == pid2.as_str()).unwrap()["doc"], first);
        assert!(register_desk_product(&pid2, r#"{"v":1,"rev":1,"sig":"b"}"#).unwrap(), "더 큰 판은 받는다");
        assert_eq!(products().iter().find(|p| p["productId"] == pid2.as_str()).unwrap()["older"], json!([first]), "옛 판으로 산 사람이 남아 있다");
        assert!(any_doc_mentions("\"sig\":\"b\""));
        assert!(!any_doc_mentions(""));
        assert!(unregister_desk_product(&pid2).unwrap());
        assert!(!unregister_desk_product(&pid2).unwrap());
        assert_eq!(products()[0]["at"], at);
        let list = products();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0]["productId"], pid.as_str());
        assert_eq!(list[0]["linkId"], "desk");
        // 열쇠는 덮어쓰지 않는다(폰 길과 같은 규칙).
        assert!(accept_product(&pid, doc, &"ef".repeat(32), "link").unwrap_err().starts_with("EXISTS"));
    }
    #[test]
    fn 꺼져_있으면_받지_않고_켜면_한_번만_쌓는다() {
        let _home = Home::new();
        let text = req(&"1".repeat(64), &"2".repeat(64));
        assert_eq!(inbox_add(&text, "ip:9"), Err((503, "off")));
        set_on(true).unwrap();
        let id = inbox_add(&text, "ip:9").unwrap();
        assert_eq!(inbox_add(&format!("  {text}\n"), "ip:9").unwrap(), id, "같은 글은 같은 id");
        assert_eq!(inbox_items().len(), 1);
        assert_eq!(inbox_add("RVLQ1.%%%", "ip:9"), Err((400, "bad-request")));
        assert_eq!(grant_status(&"1".repeat(64), &"2".repeat(64)).unwrap()["state"], "queued");
        assert_eq!(grant_status(&"1".repeat(64), &"3".repeat(64)), Err((404, "unknown")));
        assert_eq!(grant_status("zz", &"3".repeat(64)), Err((400, "bad-request")));
        assert_eq!(auto_deliver_inbox_drop(vec![id.clone()]).unwrap(), 1);
        assert!(inbox_items().is_empty());
        // 12-14 3차: 꺼져 있어도 이 컴퓨터에서 올린 곡이 있으면 받는다(내가 보고 보내기) — 보내기 판정은 여전히 켜졌을 때만(엔진).
        set_on(false).unwrap();
        assert_eq!(inbox_add(&text, "ip:8"), Err((503, "off")), "올린 곡이 없으면 받지 않는다");
        let pid = "ab".repeat(32);
        crate::lockkey::put_product_key(&pid, &"cd".repeat(32)).unwrap();
        register_desk_product(&pid, r#"{"v":1,"rev":0}"#).unwrap();
        assert!(receiving_on() && !is_on());
        // 12-14 7차: 꺼져 있을 때는 이 컴퓨터에서 올린 곡(desk)의 상품 요청만 받는다 — 매니페스트 곡(RVLQ1)은 예전처럼 503 off.
        assert_eq!(inbox_add(&text, "ip:8"), Err((503, "off")), "내 곡이 아닌 요청은 꺼짐 그대로");
        let mine = prod_req(&pid, &"1".repeat(64), &"2".repeat(64));
        let mid = inbox_add(&mine, "ip:8").unwrap();
        assert_eq!(inbox_items().len(), 1, "꺼져 있어도 내 곡 요청은 받는다");
        assert!(receiving(true, false) && receiving(false, true) && !receiving(false, false));
        auto_deliver_inbox_drop(vec![mid]).unwrap();
        unregister_desk_product(&pid).unwrap();
        set_on(true).unwrap();
        // 대기열 저장: 모양이 틀리면 옛 파일을 그대로 둔다.
        assert!(auto_deliver_store("{bad".into()).is_err());
        assert!(auto_deliver_store(json!({ "v": 2, "orders": [] }).to_string()).is_err());
        let q = json!({ "v": 1, "orders": [{ "txid": "1".repeat(64), "lockPub": "2".repeat(64), "state": "delivered", "grant": "RVLG1.g", "conf": 1, "need": 1 }], "ledger": [], "lastCheck": 1 });
        auto_deliver_store(q.to_string()).unwrap();
        assert_eq!(grant_status(&"1".repeat(64), &"2".repeat(64)).unwrap()["grant"], "RVLG1.g");
        // 기록에는 열쇠 글·요청 글을 넣지 않는다.
        assert!(auto_deliver_note(json!({ "kind": "delivered", "grant": "RVLG1.g" })).is_err());
        auto_deliver_note(json!({ "kind": "delivered", "order": "abcd" })).unwrap();
        assert!(log_tail(10).iter().any(|l| l["kind"] == "delivered"));
        set_on(false).unwrap();
        assert!(!is_on());
    }

    /// RVPQ1(상품 요청): 안쪽 RVLQ1 자산 = RVP1:<상품 ID>.
    fn prod_req(pid: &str, txid: &str, lock_pub: &str) -> String {
        use base64::Engine;
        let body = json!({ "v": 1, "asset": format!("RVP1:{pid}"), "txid": txid, "lockPub": lock_pub, "at": 1, "sig": "x" });
        let inner = format!("RVLQ1.{}", base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(serde_json::to_vec(&body).unwrap()));
        format!("RVPQ1.{}", base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(serde_json::to_vec(&json!({ "v": 1, "request": inner, "order": { "productId": pid } })).unwrap()))
    }

    /// 12-14 7차(페이블 P1): 자동 꺼짐 + 내 곡 — 남의 몫 요청 500건(폰 상품·매니페스트·모르는 상품)은 모두 503 off 라
    /// 받은 함(500칸)을 채우지 못한다 → 진짜 내 곡 요청은 받힌다. 켜면 예전처럼 다 받는다. 올린 곡이 없으면 3차 이전과 같다(전부 off).
    #[test]
    fn 꺼짐에는_내_곡_요청만_받아_남의_요청_500건이_진짜_요청을_막지_못한다() {
        let _home = Home::new();
        let desk = "ab".repeat(32);
        assert!(admit(true, &[], &req(&"1".repeat(64), &"2".repeat(64))), "켜져 있으면 모두");
        assert!(!admit(false, &[desk.clone()], &req(&"1".repeat(64), &"2".repeat(64))), "매니페스트 RVLQ1");
        assert!(!admit(false, &[desk.clone()], &prod_req(&"ee".repeat(32), &"1".repeat(64), &"2".repeat(64))), "다른 상품");
        assert!(admit(false, &[desk.clone()], &prod_req(&desk, &"1".repeat(64), &"2".repeat(64))));
        assert!(!admit(false, &[desk.clone()], "RVPQ1.garbage"));
        // 올린 곡이 없으면(데스크 없음) 꺼짐 = 전부 off(3차 이전과 같다).
        assert_eq!(inbox_add(&prod_req(&desk, &"1".repeat(64), &"2".repeat(64)), "ip:1"), Err((503, "off")));
        crate::lockkey::put_product_key(&desk, &"cd".repeat(32)).unwrap();
        register_desk_product(&desk, r#"{"v":1,"rev":0}"#).unwrap();
        register_product(&"ee".repeat(32), r#"{"v":1,"rev":0}"#, "phone-1", false).ok();
        for i in 0..500u32 {
            let tx = format!("{:064x}", i + 1);
            let junk = if i % 2 == 0 { req(&tx, &"2".repeat(64)) } else { prod_req(&"ee".repeat(32), &tx, &"2".repeat(64)) };
            assert_eq!(inbox_add(&junk, &format!("ip:{i}")), Err((503, "off")), "{i}");
        }
        assert!(inbox_items().is_empty(), "남의 요청은 한 건도 쌓이지 않는다");
        let real = prod_req(&desk, &"f".repeat(64), &"3".repeat(64));
        assert!(inbox_add(&real, "ip:real").is_ok(), "진짜 내 곡 요청은 받힌다");
        assert_eq!(inbox_items().len(), 1);
    }

    #[test]
    fn 상품_문서_곡_요청도_모양과_txid_공개키를_읽는다() {
        use base64::Engine;
        let inner = req(&"ab".repeat(32), &"cd".repeat(32));
        let outer = format!("RVPQ1.{}", base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(serde_json::to_vec(&json!({ "v": 1, "request": inner, "order": {} })).unwrap()));
        assert!(request_shape_ok(&outer));
        assert!(request_mentions(&outer, &"ab".repeat(32), &"cd".repeat(32)));
        assert!(!request_mentions(&outer, &"ab".repeat(32), &"ef".repeat(32)));
        assert!(!request_shape_ok("RVXQ1.abcdefghijklmnopqrstuvwxyz"));
        assert!(!request_shape_ok(&format!("RVPQ1.{}", "a".repeat(MAX_REQUEST_BYTES))));
    }

    #[test]
    fn 돈을_보내는_호출이_없다() {
        let src = include_str!("auto_deliver.rs");
        let body = &src[..src.find("#[cfg(test)]").unwrap()];
        for bad in ["sendtoaddress", "sendrawtransaction", "sendmany", "signrawtransaction", "call_rpc", "walletpassphrase", "lock_secret"] {
            assert!(!body.contains(bad), "{bad}");
        }
    }
}
