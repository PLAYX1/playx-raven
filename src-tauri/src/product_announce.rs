//! 올려 판 상품(rv-product)을 장터 목록에 알리는 글(kind 30402) — 올리기 · 내리기 · 읽기. (2026-12-17 페이블 설계)
//!
//! 규칙 정본 = 지갑 `core/market/product-announce.ts`(화면이 그 함수로 태그를 만들고, 읽을 때도 그 함수로 고른다). 여기는 열쇠와 네트워크만 맡는다.
//!
//! ## 🔴 규칙
//! * 글은 **이야기 열쇠**로 서명한다. 열쇠가 없으면 새로 만들지 않고 그만둔다(묻는 것만으로 사람이 생기면 안 된다).
//! * 화면이 준 태그를 믿지 않는다 — 이름·개수·모양을 전부 다시 보고, 가게 서명이 「이 상품 + 이 이야기 열쇠」에 대한 것인지 여기서 푼다([`tags_ok`]).
//!   다른 글(맞교환 글 등)은 이 문으로 나갈 수 없다.
//! * 「올렸다」 = **바깥 릴레이 한 곳 이상**이 받았을 때만. 이 컴퓨터 안 릴레이만 받은 것은 남이 볼 수 없으므로 실패다.
//! * 상품 문서는 고정 출처 [`crate::song_sell::SHARE_ORIGIN`] 에서 상품 ID 로만 받는다. 글에 적힌 주소(r)는 절대 부르지 않는다.
//! * 돈·지갑 열쇠·체인 거래는 없다.
use serde_json::{json, Value};
use std::time::Duration;

const KIND_LISTING: i64 = 30402;
const PRODUCT_TAG: &str = "rv-product";
const D_PREFIX: &str = "rvproduct:";
/// core PRODUCT_LOCK_KINDS.
const KINDS: [&str; 3] = ["music", "book", "digital"];
/// 상품 문서 한 장의 상한(core DOC_MAX · /api/publish 와 같은 16KB) + 여유.
const DOC_MAX: usize = 16 * 1024 + 64;
pub const ERR_TAGS: &str = "장터 알림 글의 모양이 맞지 않아요.";
pub const ERR_NO_KEY: &str = "NO_TALK_KEY";
pub const ERR_RELAY: &str = "RELAY_NONE";

fn now() -> i64 { std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0) }
fn hex64(s: &str) -> bool { s.len() == 64 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) }

/// 이 컴퓨터의 이야기 공개키. 없으면 None(만들지 않는다).
pub fn my_author() -> Option<String> { crate::talk::key_on_disk().and_then(|(sk, _, _)| crate::shopkey::pubkey_of(&sk).ok()) }

/// 태그가 정확히 core announceTags 의 모양이고, 가게 서명이 이 상품·이 이야기 열쇠에 대한 것인가. 맞으면 상품 ID.
pub fn tags_ok(tags: &Value, author: &str) -> Option<String> {
    let rows: Vec<Vec<&str>> = tags.as_array()?.iter().map(|t| t.as_array()?.iter().map(Value::as_str).collect::<Option<Vec<_>>>()).collect::<Option<Vec<_>>>()?;
    if rows.len() > 16 || rows.iter().any(|r| r.len() < 2 || r.iter().any(|v| v.len() > 400)) { return None; }
    let all = |n: &str| rows.iter().filter(|r| r[0] == n).collect::<Vec<_>>();
    let one = |n: &str, len: usize| { let r = all(n); (r.len() == 1 && r[0].len() == len).then(|| r[0].clone()) };
    if rows.iter().any(|r| !matches!(r[0], "d" | "title" | "published_at" | "price" | "t" | "status" | "doc" | "seller" | "r" | "genre")) { return None; }
    let d = one("d", 2)?; let id = d[1].strip_prefix(D_PREFIX).filter(|s| hex64(s))?.to_string();
    let ts: Vec<&str> = all("t").iter().map(|r| r[1]).collect();
    if ts.len() != 4 || ts[..3] != ["playx", "ravencoin", PRODUCT_TAG] || !KINDS.contains(&ts[3]) { return None; }
    if !matches!(one("status", 2)?[1], "active" | "cancelled") { return None; }
    let doc = one("doc", 2)?; if !hex64(doc[1]) { return None; }
    if one("r", 2)?[1] != format!("{}/r/{}", crate::song_sell::SHARE_ORIGIN, doc[1]) { return None; }
    let price = one("price", 3)?; let (i, f) = price[1].split_once('.')?;
    if price[2] != "RVN" || i.is_empty() || i.len() > 11 || f.len() != 8 || !i.bytes().chain(f.bytes()).all(|b| b.is_ascii_digit()) { return None; }
    if one("title", 2)?[1].is_empty() || one("published_at", 2)?[1].parse::<i64>().ok()? <= 0 { return None; }
    if let Some(g) = all("genre").first() { if all("genre").len() != 1 || g.len() != 2 || ts[3] != "music" || !crate::market_listing::MUSIC_GENRES.contains(&g[1]) { return None; } }
    let seller = one("seller", 3)?;
    let mut bound = serde_json::Map::new();
    bound.insert("author".into(), json!(author)); bound.insert("productId".into(), json!(id)); bound.insert("sig".into(), json!(seller[2]));
    crate::lan_cert::signed_by(crate::storesign::ANNOUNCE_DOMAIN, &bound, seller[1]).then_some(id)
}

/// 받은 릴레이 가운데 바깥 것이 있나.
pub fn outside(ok: &Value) -> bool {
    // 시험 빌드에서만: 이 컴퓨터 안의 시험 릴레이를 「바깥」으로 친다.
    #[cfg(feature = "regtest-harness")]
    if let Ok(u) = std::env::var("RV_HARNESS_RELAY") { return ok.as_array().is_some_and(|l| l.iter().any(|x| x == u.as_str())); }
    ok.as_array().is_some_and(|l| l.iter().filter_map(Value::as_str).any(|u| u.starts_with("wss://")))
}

#[tauri::command]
pub fn product_announce_me() -> Value { json!({ "author": my_author() }) }

/// 알림 글 하나를 올린다(올리기·다시 알리기·내리기 = status 만 다르다). `after` = 앞 글의 시각 — 새 글이 늘 더 새 글이 되게 한다.
/// 답: { at, eventId }. 실패: NO_TALK_KEY(이야기 열쇠 없음) · RELAY_NONE(바깥 릴레이가 하나도 받지 않음).
#[tauri::command(async)]
pub async fn product_announce_publish(tags: Value, after: Option<i64>) -> Result<Value, String> {
    let (sk, _, _) = crate::talk::key_on_disk().ok_or(ERR_NO_KEY)?;
    let me = crate::shopkey::pubkey_of(&sk)?;
    tags_ok(&tags, &me).ok_or(ERR_TAGS)?;
    let t = now();
    let at = t.max(after.unwrap_or(0).saturating_add(1)).min(t + 120);
    let ev = crate::shopkey::sign_with(&sk, KIND_LISTING, tags, "", at)?;
    crate::nostrpub::validate_publish_event(&ev)?;
    let r = crate::nostrpub::nostr_publish(ev.clone()).await.map_err(|_| ERR_RELAY.to_string())?;
    if !outside(&r["ok"]) { return Err(ERR_RELAY.into()); }
    Ok(json!({ "at": at, "eventId": ev["id"] }))
}

/// 장터 목록에 쓸 알림 글 200개(서명이 맞는 것만 · 원본 그대로 — 고르기는 core selectAnnounces).
#[tauri::command(async)]
pub async fn product_announce_list() -> Result<Value, String> {
    let l = crate::nostrpub::nostr_query_tag(vec![KIND_LISTING], "t".into(), vec![PRODUCT_TAG.into()], 200).await?;
    let l: Vec<Value> = l.into_iter().filter(crate::relay::verify).collect();
    // 맞교환 장터와 같은 거르기: 글쓴이 자신이 지워 달라고 한 글은 뺀다(NIP-09).
    let gone = crate::market_listing::deletions_of(&l).await;
    Ok(Value::Array(l.into_iter().filter(|e| !crate::market_listing::is_deleted(e, &gone)).collect()))
}

/// 내가 올린 알림 글(어떤 상태든). 이야기 열쇠가 없으면 빈 목록.
#[tauri::command(async)]
pub async fn product_announce_mine() -> Result<Value, String> {
    let Some(me) = my_author() else { return Ok(json!([])) };
    let r = crate::nostrpub::nostr_query(vec![KIND_LISTING], vec![me.clone()], vec![]).await?;
    let mine = |e: &Value| e["pubkey"].as_str() == Some(me.as_str())
        && e["tags"].as_array().is_some_and(|t| t.iter().any(|x| x[0] == "d" && x[1].as_str().is_some_and(|d| d.starts_with(D_PREFIX)))) && crate::relay::verify(e);
    Ok(Value::Array(r["events"].as_array().cloned().unwrap_or_default().into_iter().filter(mine).collect()))
}

/// 이 컴퓨터에서 올려 상품 창구가 받은 상품 ID 들(폰이 맡긴 상품은 가게 열쇠가 달라 여기서 알리지 않는다).
#[tauri::command]
pub fn product_announce_products() -> Value { json!(crate::song_sell::read_accepted()) }

/// 상품의 **지금 판** 서명 문서. 답: { status, doc? } — 200 이 아니면 doc 없음(404 = 없음·숨김·내림, 그 밖 = 지금은 모름). 서명 확인은 화면 core matchAnnounce.
#[tauri::command(async)]
pub async fn product_announce_doc(product_id: String) -> Result<Value, String> {
    if !hex64(&product_id) { return Err("상품 번호가 올바르지 않아요.".into()); }
    let lost = || Ok(json!({ "status": 0 }));
    let Ok(c) = reqwest::Client::builder().timeout(Duration::from_secs(8)).redirect(reqwest::redirect::Policy::none()).build() else { return lost() };
    let Ok(mut r) = c.get(format!("{}/r/{product_id}/doc.json", crate::song_sell::share_origin())).header("Accept", "application/json").header("Cache-Control", "no-cache").send().await else { return lost() };
    let status = r.status().as_u16();
    if status != 200 { return Ok(json!({ "status": status })); }
    let mut body: Vec<u8> = Vec::new();
    loop {
        match r.chunk().await {
            Ok(Some(c)) => { if body.len() + c.len() > DOC_MAX { return lost(); } body.extend_from_slice(&c); }
            Ok(None) => break,
            Err(_) => return lost(),
        }
    }
    match serde_json::from_slice::<Value>(&body) { Ok(doc) if doc.is_object() => { crate::product_buy::remember(&product_id, &doc); Ok(json!({ "status": 200, "doc": doc })) }, _ => lost() }
}

#[cfg(test)]
mod tests {
    use super::*;
    const AUTHOR: &str = "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798";
    // scripts/product-announce.test.mjs 가 core announceTags 로 만든 글(가짜 열쇠) — 그 시험이 같은 값을 다시 만들어 맞춰 본다.
    const TAGS: &str = include_str!("../../scripts/fixtures/product-announce-tags.json");
    fn tags() -> Value { serde_json::from_str(TAGS).unwrap() }
    fn edit(f: impl Fn(&mut Vec<Value>)) -> Value { let mut t = tags(); f(t.as_array_mut().unwrap()); t }
    fn set(name: &'static str, at: usize, v: &str) -> Value { edit(|t| for r in t.iter_mut() { if r[0] == name { r[at] = json!(v); } }) }

    #[test]
    fn only_the_exact_core_shape_with_my_binding_passes() {
        assert!(tags_ok(&tags(), AUTHOR).is_some());
        assert!(tags_ok(&set("status", 1, "cancelled"), AUTHOR).is_some(), "내리기는 상태만 다르다");
        assert!(tags_ok(&tags(), &"cd".repeat(32)).is_none(), "다른 이야기 열쇠로는 못 올린다");
        let other = "ef".repeat(32);
        for (why, t) in [
            ("남의 상품", set("d", 1, &format!("rvproduct:{other}"))), ("맞교환 글", set("d", 1, "rvswap:x:0")), ("상태", set("status", 1, "sold")),
            ("가게", set("seller", 1, &format!("02{AUTHOR}"))), ("서명", set("seller", 2, "AAAA")), ("주소", set("r", 1, "https://evil.example/r/x")), ("값", set("price", 1, "1e9")),
            ("모르는 칸", edit(|t| t.push(json!(["swap", "v1", "00"])))), ("상태 두 개", edit(|t| t.push(json!(["status", "active"])))), ("표 하나 더", edit(|t| t.push(json!(["t", "rv-swap"])))),
            ("묶음 없음", edit(|t| t.retain(|r| r[0] != "seller"))), ("글자 아님", edit(|t| t.push(json!(["genre", 1])))), ("배열 아님", json!({})),
        ] { assert!(tags_ok(&t, AUTHOR).is_none(), "{why}"); }
    }
    #[test]
    fn only_an_outside_relay_counts() {
        assert!(!outside(&json!(["ws://127.0.0.1:8790/api/relay"]))); assert!(!outside(&json!([]))); assert!(!outside(&Value::Null));
        assert!(outside(&json!(["ws://127.0.0.1:8790/api/relay", "wss://relay.example"])));
    }
    #[test]
    fn commands_are_denied_while_locked_and_touch_no_money() {
        for c in ["product_announce_publish", "product_announce_list", "product_announce_mine", "product_announce_doc", "product_announce_me", "product_announce_products"] { assert!(!crate::app_lock::allowed_while_locked(c), "{c}"); }
        let me = include_str!("product_announce.rs"); let body = &me[..me.find("#[cfg(test)]").unwrap()];
        for bad in ["call_rpc", "sendrawtransaction", "walletpassphrase", "signing_key(", "http://", "println!"] { assert!(!body.contains(bad), "{bad}"); }
        assert_eq!(body.matches("share_origin())").count(), 1, "바깥 주소는 고정 출처의 상품 ID 하나");
    }
}
