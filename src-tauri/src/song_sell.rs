//! 데스크탑 노래·책·파일 팔기(2026-12-14 곡 · 12-17 책·디지털 파일 — 같은 명령·같은 순서, 종류는 서명된 문서의 kind 칸에만 있다) — 판매자가 곡 파일을 데스크탑에 놓고, 권리 확인 한 번 · 「잠금 풀고 도장 찍기」 한 번으로
//! 이 컴퓨터가 곡을 잠그고(화면 TS = 지갑 core lock.ts 그대로) · 잠근 곡을 내 곡 보관 자리(song_store.rs, 폰이 맡기는 자리와 같은 곳)에 두고 ·
//! 상품 문서를 가게 열쇠로 서명(storesign.rs store_sign_doc)하고 · 공개 문서 창구(POST /api/publish)에 올린 뒤 · /r/<판 해시> 로 다시 읽어 확인한다.
//! 폰 `musicSession.postSong` 과 같은 순서·같은 core 함수다. 새 암호 없음.
//!
//! ## 🔴 규칙
//! * 스위치 [`SONG_SELL_ENABLED`] 가 false 면 이 파일의 명령은 **모두 거절**한다(2026-12-17 대표 결정으로 켬 — 화면 src/song-sell-flag.ts 와 같은 값, 시험이 맞춰 본다).
//!   옛 발행 잠금(src/creator-pause.ts CREATOR_PUBLISH_PAUSED)과는 별개다 — 그 잠금은 풀지 않는다.
//! * 앱 잠금 중에는 lib.rs 문지기가 이 명령들을 거절한다(`app_lock` MUST_DENY 시험에 넣었다).
//! * 열쇠(상품 열쇠 K)는 이 파일로 오지 않는다 — K 는 기존 `lock_secret_put/get`(`p.<상품 ID>`, 덮어쓰지 않음)으로만 간다.
//!   여기로 오는 것은 잠근 곡(암호문 조각)과 **이미 서명된 공개 상품 문서**뿐이다.
//! * 바깥으로 나가는 주소는 [`SHARE_ORIGIN`] 하나(올리기 `/api/publish` · 확인 `/r/<해시>`). 화면 CSP 는 넓히지 않았다(요청은 Rust 가 한다).
use serde_json::{json, Value};

/// 2026-12-17 대표 결정 「다 넣어」로 켬. 다시 끄려면 이 줄과 src/song-sell-flag.ts 를 함께 바꾼다(scripts/song-sell.test.mjs 가 둘이 같은지 본다).
pub const SONG_SELL_ENABLED: bool = true;
pub const SHARE_ORIGIN: &str = "https://ravenvault.ex.erci.se";
/// 상품 문서 창구 주소. 시험 빌드(regtest-harness)에서만 이 컴퓨터 안의 가짜 창구로 바꾼다 — 비어 있으면 닿지 않는 주소(운영 창구로 새지 않게).
pub(crate) fn share_origin() -> String {
    #[cfg(feature = "regtest-harness")]
    if std::env::var("RV_HARNESS_NET").ok().as_deref() == Some("regtest") {
        return std::env::var("RV_HARNESS_SHARE_ORIGIN").ok().filter(|o| o.starts_with("http://127.0.0.1:")).unwrap_or_else(|| "http://127.0.0.1:9".into());
    }
    SHARE_ORIGIN.to_string()
}
pub const ERR_CLOSED: &str = "올려 팔기는 아직 열리지 않았어요.";
const DOC_MAX: usize = 16_384;

fn hex64(s: &str) -> bool { s.len() == 64 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) }
fn open(enabled: bool) -> Result<(), String> { if enabled { Ok(()) } else { Err(ERR_CLOSED.into()) } }

/* ── 곡 보관 자리(song_store.rs 와 같은 길 · 같은 폴더) ───────────────────── */

/// 받는 action 만 — info·start·chunk·finish·status·cancel 은 폰 봉함 길과 같은 함수로, drop 은 「올리지 않기로 한 곡 빼기」.
pub fn store_actions_ok(action: &str) -> bool { matches!(action, "info" | "start" | "chunk" | "finish" | "status" | "cancel" | "drop") }

/// status 가 done 이면 목록의 크기·sha256 을 덧붙인다(화면이 자기 암호문과 다시 맞춰 본다).
pub fn with_index_facts(base: &std::path::Path, mut out: Value) -> Value {
    if out["status"] == "done" {
        if let Some((size, sha)) = out["cid"].as_str().and_then(|c| crate::song_store::indexed_in(base, c)) {
            out["size"] = json!(size);
            out["sha256"] = json!(sha);
        }
    }
    out
}

/* ── 이번에 둔 곡 목록(빼기를 좁힌다 · 12-14 2차 페이블 P2) ─────────────────── */
//
// `drop` 은 이 화면이 song_sell_store 로 **직접 둔** 곡 CID(목록 `song-sell-drafts.json`)이면서
// 판매 목록의 **어느 상품 문서에도 적혀 있지 않은** 것만 뺀다. 폰이 맡긴 곡·올라간 곡·남이 맡긴 곡은 못 뺀다.
const DRAFTS: &str = "song-sell-drafts.json";
const DRAFTS_MAX: usize = 200;
fn drafts_path() -> std::path::PathBuf { crate::paths::app_file(DRAFTS) }
fn read_drafts() -> Vec<String> {
    std::fs::read(drafts_path()).ok().and_then(|b| serde_json::from_slice::<Vec<String>>(&b).ok()).unwrap_or_default()
}
fn write_drafts(list: &[String]) {
    let tmp = drafts_path().with_extension("json.tmp");
    if std::fs::write(&tmp, serde_json::to_vec(list).unwrap_or_default()).is_ok() { let _ = std::fs::rename(&tmp, drafts_path()); }
}
fn note_draft(cid: &str) {
    let mut list = read_drafts();
    if list.iter().any(|c| c == cid) { return; }
    list.push(cid.to_string());
    if list.len() > DRAFTS_MAX { let cut = list.len() - DRAFTS_MAX; list.drain(..cut); }
    write_drafts(&list);
}
/// 뺄 수 있나: 이번에 둔 곡이고, 판매 목록 문서 어디에도 안 적혔다.
pub fn drop_allowed(drafts: &[String], mentioned: impl Fn(&str) -> bool, cid: &str) -> bool {
    drafts.iter().any(|c| c == cid) && !mentioned(cid)
}

/* ── 장터가 받은 상품(12-14 3차 · 페이블 P1) ──────────────────────────────── */
//
// /api/publish 가 200 ok 로 이 상품 ID 를 받았다고 답하면 여기 적는다. 적힌 상품은 다시 읽기가 늦어도
// **절대** 판매 목록에서 빼지 않는다(song_sell_unregister 가 "published" 로 답한다) — 산 사람이 있을 수 있다.
const ACCEPTED: &str = "song-sell-accepted.json";
const ACCEPTED_MAX: usize = 20_000;
fn accepted_path() -> std::path::PathBuf { crate::paths::app_file(ACCEPTED) }
pub(crate) fn read_accepted() -> Vec<String> {
    std::fs::read(accepted_path()).ok().and_then(|b| serde_json::from_slice::<Vec<String>>(&b).ok()).unwrap_or_default()
}
fn note_accepted(id: &str) {
    let mut list = read_accepted();
    if list.iter().any(|c| c == id) { return; }
    list.push(id.to_string());
    if list.len() > ACCEPTED_MAX { let cut = list.len() - ACCEPTED_MAX; list.drain(..cut); }
    let tmp = accepted_path().with_extension("json.tmp");
    if std::fs::write(&tmp, serde_json::to_vec(&list).unwrap_or_default()).is_ok() { let _ = std::fs::rename(&tmp, accepted_path()); }
}
/// 올리기 답에서 「장터가 받았다」고 볼 상품 ID(200 · ok:true · id 64hex). 아니면 None.
pub fn accepted_id(status: u16, body: &Value) -> Option<String> {
    let id = body["id"].as_str()?;
    (status == 200 && body["ok"] == true && hex64(id)).then(|| id.to_string())
}

async fn pin_rm(cid: String) {
    let _ = reqwest::Client::new().post(format!("{}/pin/rm?arg={cid}", crate::ports::IPFS_API)).timeout(std::time::Duration::from_secs(30)).send().await;
}

pub const ERR_NOT_SEALED: &str = "파일이 제대로 잠기지 않아서 올리지 않았어요. 다시 해 주세요.";
/// 화면이 말한 상품 번호의 열쇠(이 컴퓨터 열쇠 폴더 `p.<상품 번호>` — 화면이 열쇠를 넘기지 않는다)로 정말 잠긴 파일인가.
fn sealed_for_product(r: &crate::song_store::Ready, lock: &Value) -> bool {
    let (Some(pid), Some(path), Some(size), Some(sha)) = (lock["productId"].as_str(), lock["path"].as_str(), lock["plainSize"].as_u64(), lock["plainSha256"].as_str()) else { return false };
    if !hex64(pid) || path.len() > 64 { return false; }
    let Some(key) = crate::lockkey::get_named_key(&format!("p.{pid}")).ok().flatten().and_then(|h| hex::decode(h).ok()).and_then(|b| <[u8; 32]>::try_from(b).ok()) else { return false };
    crate::song_store::sealed_with(&r.file, &key, &format!("RVP1:{pid}"), path, size, sha)
}

/// 데스크탑에서 잠근 곡을 내 곡 보관 자리에 둔다(폰 `desk-song-store.ts` 와 같은 start→chunk→finish→status). 열쇠 칸은 없다.
#[tauri::command(async)]
pub async fn song_sell_store(body: Value) -> Result<Value, String> {
    open(SONG_SELL_ENABLED)?;
    let action = body.get("action").and_then(Value::as_str).unwrap_or("").to_string();
    if !store_actions_ok(&action) { return Err("알 수 없는 요청이에요.".into()); }
    let base = crate::song_store::base_dir();
    if action == "drop" {
        let cid = body["cid"].as_str().unwrap_or("").to_string();
        if !crate::arcade::cid_ok(&cid) { return Err("파일 주소가 올바르지 않아요.".into()); }
        let drafts = read_drafts();
        if !drop_allowed(&drafts, crate::auto_deliver::any_doc_mentions, &cid) { return Ok(json!({ "ok": false, "dropped": false })); }
        let gone = crate::song_store::forget_in(&base, &cid);
        write_drafts(&drafts.into_iter().filter(|c| c != &cid).collect::<Vec<_>>());
        if gone { tauri::async_runtime::spawn(pin_rm(cid)); }
        return Ok(json!({ "ok": true, "dropped": gone }));
    }
    let lock = body["lock"].clone();
    let ((status, out), ready) = tokio::task::spawn_blocking(move || {
        let (a, ready) = crate::song_store::handle(&body);
        // 파는 파일은 **이 상품 열쇠로 잠갔는지 확인한 뒤에만** 파일창고에 올린다(원본이 공개되는 길을 여기서 막는다).
        match ready {
            Some(r) if r.kind == crate::song_store::Kind::SongCipher && !sealed_for_product(&r, &lock) => {
                crate::song_store::refuse(&r, ERR_NOT_SEALED);
                ((400, json!({ "code": "not-locked", "error": ERR_NOT_SEALED })), None)
            }
            ready => (a, ready),
        }
    }).await.map_err(|_| "파일 보관 자리를 읽지 못했어요.".to_string())?;
    if let Some(r) = ready { tauri::async_runtime::spawn(crate::song_store::run(r)); }
    if out["status"] == "done" { if let Some(c) = out["cid"].as_str() { note_draft(c); } }
    Ok(json!({ "status": status, "body": with_index_facts(&base, out) }))
}

/// 판매 창구 공개키(상품 문서 x.deliverDoor 에 서명해 싣는 값). 가게 열쇠에서 나오는 고정 값이라 창구가 켜졌는지와 상관없다. 화면에는 공개키만 나간다.
#[tauri::command(async)]
pub fn song_sell_door() -> Result<String, String> {
    open(SONG_SELL_ENABLED)?;
    crate::arcade_listing::nostr_key().and_then(|sk| crate::shopkey::pubkey_of(&sk)).map_err(|_| "판매 창구를 준비하지 못했어요.".to_string())
}

/* ── 상품 문서 등록(판매 창구 목록 — 폰이 맡긴 상품과 같은 자리) ─────────────── */

#[tauri::command(async)]
pub fn song_sell_register(product_id: String, doc: String) -> Result<Value, String> {
    open(SONG_SELL_ENABLED)?;
    let fresh = crate::auto_deliver::register_desk_product(&product_id, &doc)?;
    Ok(json!({ "ok": true, "fresh": fresh }))
}

/* ── 올리기 · 다시 읽어 확인 ─────────────────────────────────────────────── */

/// 올릴 본문 `{kind:'product', chain:[doc]}` — 서명된 공개 문서 하나(rev 0)만. 모양이 아니면 거절(서버가 서명을 다시 본다).
pub fn publish_body(doc: &Value) -> Result<String, String> {
    let o = doc.as_object().ok_or("상품 문서 모양이 맞지 않아요.")?;
    if o.get("sig").and_then(Value::as_str).is_none() || o.get("rev").and_then(Value::as_i64) != Some(0) || o.get("v").and_then(Value::as_i64) != Some(1) {
        return Err("상품 문서 모양이 맞지 않아요.".into());
    }
    let text = serde_json::to_string(&json!({ "kind": "product", "chain": [doc] })).map_err(|_| "상품 문서 모양이 맞지 않아요.")?;
    if text.len() > DOC_MAX + 64 { return Err("상품 문서가 너무 커요.".into()); }
    Ok(text)
}

#[tauri::command(async)]
pub async fn song_sell_publish(doc: Value) -> Result<Value, String> {
    open(SONG_SELL_ENABLED)?;
    let body = publish_body(&doc)?;
    let r = reqwest::Client::builder().timeout(std::time::Duration::from_secs(15)).redirect(reqwest::redirect::Policy::none()).build()
        .map_err(|_| "unavailable".to_string())?
        .post(format!("{}/api/publish", share_origin())).header("Content-Type", "application/json").body(body).send().await;
    let Ok(r) = r else { return Ok(json!({ "status": 0, "body": Value::Null })) };
    let status = r.status().as_u16();
    let text = r.text().await.unwrap_or_default();
    let body = if text.len() <= 4096 { serde_json::from_str::<Value>(&text).unwrap_or(Value::Null) } else { Value::Null };
    if let Some(id) = accepted_id(status, &body) { note_accepted(&id); }
    Ok(json!({ "status": status, "body": body }))
}

/// /r/<해시> 페이지에서 「RavenVault에서 열기」 주소(`ravenvault://product/<상품 ID>?hash=<판 해시>`)를 꺼낸다. 없으면 None.
pub fn deep_link_of(html: &str) -> Option<(String, String)> {
    let at = html.find("ravenvault://product/")?;
    let rest = &html[at + "ravenvault://product/".len()..];
    let id = rest.get(..64)?;
    let tail = rest.get(64..)?;
    let tail = tail.strip_prefix("?hash=")?;
    let tip = tail.get(..64)?;
    (hex64(id) && hex64(tip)).then(|| (id.to_string(), tip.to_string()))
}

#[tauri::command(async)]
pub async fn song_sell_readback(hash: String) -> Result<Value, String> {
    open(SONG_SELL_ENABLED)?;
    if !hex64(&hash) { return Err("해시 모양이 맞지 않아요.".into()); }
    let r = reqwest::Client::builder().timeout(std::time::Duration::from_secs(15)).redirect(reqwest::redirect::Policy::none()).build()
        .map_err(|_| "unavailable".to_string())?
        .get(format!("{}/r/{hash}", share_origin())).header("Cache-Control", "no-cache").send().await;
    let Ok(r) = r else { return Ok(json!({ "status": 0 })) };
    let status = r.status().as_u16();
    let html = r.text().await.unwrap_or_default();
    Ok(match deep_link_of(&html) {
        Some((id, tip)) if status == 200 => json!({ "status": status, "productId": id, "tipHash": tip }),
        _ => json!({ "status": status }),
    })
}

/// /r/<상품 ID> 답으로 빼도 되는지: 404 = 장터에 없음(removed 후보) · 200 + 같은 상품 = 올라가 있음 · 그 밖 = 모름(아무것도 안 바꾼다).
pub fn unregister_verdict(status: u16, html: &str, product_id: &str) -> &'static str {
    match status {
        404 => "absent",
        200 if deep_link_of(html).is_some_and(|(id, _)| id == product_id) => "published",
        _ => "unknown",
    }
}

/// 두 번 물은 답을 합친다: 장터가 받은 적 있으면 늘 "published" · 두 번 다 404 일 때만 "absent" · 한 번이라도 올라가 있으면 "published" · 나머지 "unknown".
pub fn unregister_decision(accepted: bool, first: &str, second: Option<&str>) -> &'static str {
    if accepted { return "published"; }
    match (first, second) {
        ("published", _) | (_, Some("published")) => "published",
        ("absent", Some("absent")) => "absent",
        _ => "unknown",
    }
}
async fn ask_r(product_id: &str) -> &'static str {
    let Ok(c) = reqwest::Client::builder().timeout(std::time::Duration::from_secs(15)).redirect(reqwest::redirect::Policy::none()).build() else { return "unknown" };
    let Ok(r) = c.get(format!("{}/r/{product_id}", share_origin())).header("Cache-Control", "no-cache").send().await else { return "unknown" };
    let status = r.status().as_u16();
    let html = r.text().await.unwrap_or_default();
    unregister_verdict(status, &html, product_id)
}

/// 서명했지만 장터에 못 올린 데스크탑 곡을 판매 목록에서 뺀다 — 장터가 받은 적이 **없고**(accepted 목록),
/// /r/<상품 ID> 가 몇 초 간격으로 **두 번 다** 404 일 때만. 답: "removed" · "published"(그대로 둠) · "unknown"(그대로 둠).
#[tauri::command(async)]
pub async fn song_sell_unregister(product_id: String) -> Result<Value, String> {
    open(SONG_SELL_ENABLED)?;
    if !hex64(&product_id) { return Err("상품 모양이 올바르지 않아요.".into()); }
    let accepted = read_accepted().iter().any(|c| c == &product_id);
    if accepted { return Ok(json!({ "result": "published" })); }
    let first = ask_r(&product_id).await;
    let second = if first == "absent" { tokio::time::sleep(std::time::Duration::from_secs(4)).await; Some(ask_r(&product_id).await) } else { None };
    let result = match unregister_decision(read_accepted().iter().any(|c| c == &product_id), first, second) {
        "absent" => if crate::auto_deliver::unregister_desk_product(&product_id)? { "removed" } else { "unknown" },
        v => v,
    };
    Ok(json!({ "result": result }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shipped_open_and_every_command_still_checks_the_switch() {
        assert!(SONG_SELL_ENABLED, "2026-12-17 대표 결정으로 켬");
        assert_eq!(open(false).unwrap_err(), ERR_CLOSED);
        assert!(open(true).is_ok());
        let me = include_str!("song_sell.rs");
        let body = &me[..me.find("#[cfg(test)]").unwrap()];
        // 명령마다 첫 줄이 스위치 확인이다.
        for cmd in ["song_sell_door", "song_sell_store", "song_sell_register", "song_sell_publish", "song_sell_readback", "song_sell_unregister"] {
            let f = &body[body.find(&format!("fn {cmd}(")).unwrap()..];
            let first = f.lines().nth(1).unwrap().trim();
            assert_eq!(first, "open(SONG_SELL_ENABLED)?;", "{cmd}");
        }
        // 바깥 주소는 공유 창구 하나뿐.
        for line in body.lines().filter(|l| l.contains("https://")) { assert!(line.contains(SHARE_ORIGIN) || line.contains("//!"), "{line}"); }
    }

    #[test]
    fn same_ts_flag_value() {
        let ts = include_str!("../../src/song-sell-flag.ts");
        assert!(ts.contains(&format!("export const SONG_SELL_ENABLED: boolean = {SONG_SELL_ENABLED};")), "TS·Rust 스위치가 다르다");
    }

    #[test]
    fn store_actions_are_the_phone_ones_plus_drop() {
        for a in ["info", "start", "chunk", "finish", "status", "cancel", "drop"] { assert!(store_actions_ok(a)); }
        for a in ["", "put-key", "key", "sign", "publish"] { assert!(!store_actions_ok(a)); }
    }

    #[test]
    fn publish_body_only_takes_a_signed_rev0_doc() {
        let ok = json!({ "v": 1, "kind": "music", "rev": 0, "sig": "abc" });
        let t = publish_body(&ok).unwrap();
        let v: Value = serde_json::from_str(&t).unwrap();
        assert_eq!(v["kind"], "product");
        assert_eq!(v["chain"][0], ok);
        // 책·디지털도 같은 문(종류를 여기서 가리지 않는다 — 서버가 문서를 다시 확인한다)
        for k in ["book", "digital"] { assert!(publish_body(&json!({ "v": 1, "kind": k, "rev": 0, "sig": "abc" })).is_ok(), "{k}"); }
        assert!(publish_body(&json!({ "v": 1, "rev": 0 })).is_err(), "서명 없음");
        assert!(publish_body(&json!({ "v": 1, "rev": 1, "sig": "x" })).is_err(), "rev 0 만");
        assert!(publish_body(&json!([1])).is_err());
        let big = json!({ "v": 1, "rev": 0, "sig": "x", "title": "a".repeat(DOC_MAX) });
        assert!(publish_body(&big).is_err());
    }

    #[test]
    fn deep_link_is_read_from_the_r_page() {
        let id = "a".repeat(64); let tip = "b".repeat(64);
        let html = format!("<a class=\"open\" href=\"ravenvault://product/{id}?hash={tip}\">");
        assert_eq!(deep_link_of(&html), Some((id.clone(), tip.clone())));
        assert_eq!(deep_link_of(&format!("ravenvault://product/{id}?hash=zz")), None);
        assert_eq!(deep_link_of("<p>없음</p>"), None);
        assert_eq!(deep_link_of(&format!("ravenvault://product/{}?hash={tip}", "A".repeat(64))), None);
    }

    #[test]
    fn drop_only_takes_this_screens_unmentioned_cipher() {
        let drafts = vec!["bafkreia".to_string(), "bafkreib".to_string()];
        let mentioned = |c: &str| c == "bafkreib";
        assert!(drop_allowed(&drafts, mentioned, "bafkreia"));
        assert!(!drop_allowed(&drafts, mentioned, "bafkreib"), "상품 문서에 적힌 곡은 못 뺀다");
        assert!(!drop_allowed(&drafts, mentioned, "bafkreic"), "이 화면이 둔 곡이 아니면 못 뺀다");
    }

    #[test]
    fn unregister_only_when_the_market_says_absent() {
        let id = "a".repeat(64); let tip = "b".repeat(64);
        assert_eq!(unregister_verdict(404, "", &id), "absent");
        assert_eq!(unregister_verdict(200, &format!("ravenvault://product/{id}?hash={tip}"), &id), "published");
        assert_eq!(unregister_verdict(200, "<p>?</p>", &id), "unknown");
        assert_eq!(unregister_verdict(0, "", &id), "unknown");
        assert_eq!(unregister_verdict(503, "", &id), "unknown");
        assert_eq!(unregister_verdict(200, &format!("ravenvault://product/{}?hash={tip}", "c".repeat(64)), &id), "unknown");
    }

    #[test]
    fn accepted_products_are_never_unregistered_and_absent_needs_two_404s() {
        assert_eq!(accepted_id(200, &json!({ "ok": true, "id": "a".repeat(64) })), Some("a".repeat(64)));
        assert_eq!(accepted_id(200, &json!({ "ok": false, "id": "a".repeat(64) })), None);
        assert_eq!(accepted_id(503, &json!({ "ok": true, "id": "a".repeat(64) })), None);
        assert_eq!(accepted_id(200, &json!({ "ok": true, "id": "zz" })), None);
        assert_eq!(unregister_decision(true, "absent", Some("absent")), "published", "장터가 받은 상품은 빼지 않는다");
        assert_eq!(unregister_decision(false, "absent", Some("absent")), "absent");
        assert_eq!(unregister_decision(false, "absent", None), "unknown", "한 번 404 로는 빼지 않는다");
        assert_eq!(unregister_decision(false, "absent", Some("unknown")), "unknown");
        assert_eq!(unregister_decision(false, "absent", Some("published")), "published");
        assert_eq!(unregister_decision(false, "unknown", None), "unknown");
        // 올리기 명령이 받은 답을 적는다(첫 줄 스위치 다음).
        let me = include_str!("song_sell.rs");
        let body = &me[..me.find("#[cfg(test)]").unwrap()];
        assert!(body.contains("if let Some(id) = accepted_id(status, &body) { note_accepted(&id); }"));
    }

    #[test]
    fn forget_only_removes_a_song_cipher_and_index_facts_follow_the_list() {
        let dir = std::env::temp_dir().join(format!("rv-song-sell-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let cid = "bafkreiaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        let list = json!([{ "cid": cid, "kind": "song-cipher", "size": 10, "sha256": "c".repeat(64) }, { "cid": "Qm1", "kind": "cover", "size": 1, "sha256": "d".repeat(64) }]);
        std::fs::write(dir.join("index.json"), serde_json::to_vec(&list).unwrap()).unwrap();
        let done = with_index_facts(&dir, json!({ "status": "done", "cid": cid }));
        assert_eq!(done["size"], 10);
        assert_eq!(done["sha256"], "c".repeat(64));
        assert!(!crate::song_store::forget_in(&dir, "Qm1"), "곡이 아닌 것은 빼지 않는다");
        assert!(crate::song_store::forget_in(&dir, cid));
        assert!(!crate::song_store::forget_in(&dir, cid));
        assert_eq!(crate::song_store::read_index(&dir).len(), 1);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
