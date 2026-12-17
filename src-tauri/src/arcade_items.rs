//! 게임 안 「한 번 사면 계속 열리는 것」(rv-app-item v1) — 값표 읽기 · 사기 · 가졌나. (2026-12-17)
//!
//! 웹 지갑과 같은 규격이다(지갑 `core/creator/arcade-items.ts` · `phone/ui/arcade/item-host.ts`). 게임은 **id 만** 보낸다.
//!
//! 🔴 화면이 준 값을 믿지 않는다: 서명된 게임 문서를 여기서 다시 받아 ① 정본 JSON·해시 ② 판매자 서명을 보고,
//!    값표 파일(`rv-items.json`)의 크기·sha256 이 **서명이 덮는 files[]** 와 같은지 본 뒤, 값·이름·받는 곳을 거기서만 꺼낸다.
//!    화면은 값·이름·주소를 보내지 않는다 — 준비(`arcade_quote`)가 돌려준 것을 사람에게 보이고, 보내기는 그 준비 번호로만.
//! 🔴 보내기·영수증·「결과 모름」은 모두 `arcade_money.rs` 한 곳에 있다(한 판 결제도 같은 길). 나누기·수수료 주소는 한 판 결제와 같은 것(`arcade::split_price` · `ARCADE_FEE_ADDRESS`). 한 거래에 99% + 1%.
//! 🔴 「가졌나」는 **실제로 보낸 결제의 영수증**으로만. 공개 장부에는 판매자 주소와 금액뿐이라 어느 물건인지 적혀 있지 않다 —
//!    컴퓨터를 바꾸면 장부만으로는 되찾지 못한다(사기 전에 화면이 말한다).
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::Mutex;

use crate::arcade::{cid_ok, split_price, ARCADE_FEE_ADDRESS, ARCADE_FEE_BPS, LOCAL_GATEWAY, SITE};
use crate::arcade_money::{sha_hex, Bill, LOCKED};

/// core/creator/arcade-items.ts 와 같은 값(시험이 맞춘다).
pub const ITEMS_FILE: &str = "rv-items.json";
pub const ITEMS_FORMAT: &str = "rv-arcade-items";
pub const ITEMS_FILE_MAX: usize = 16 * 1024;
pub const ITEMS_MAX: usize = 50;
const TITLE_MAX: usize = 60;
/// trade-primitives.ts MAX_PRICE_ATOMS(10만 RVN).
const PRICE_MAX: u64 = 100_000 * 100_000_000;
const SIGN_DOMAIN: &str = "RAVENVAULT-ARCADE-PRODUCT-V1";

const NO_TABLE: &str = "이 게임에는 값표가 없어요.";
const BAD_TABLE: &str = "게임의 값표가 서명과 맞지 않아 보내지 않았어요.";

#[derive(Clone, Debug, PartialEq)]
pub struct Item { pub id: String, pub price: u64, pub title: String }

/// 서명을 확인한 게임 문서에서 쓰는 것만.
#[derive(Clone, Debug, PartialEq)]
pub struct Doc { pub key: String, pub pay_to: String, pub title: String, pub price: u64, cid: Option<String>, table: Option<(usize, String)> }


/// 아이템 id: 소문자·숫자·하이픈 1~32자, 양 끝은 글자·숫자(ARCADE_ITEM_ID).
pub fn id_ok(s: &str) -> bool {
    let b = s.as_bytes();
    let an = |c: &u8| c.is_ascii_lowercase() || c.is_ascii_digit();
    !b.is_empty() && b.len() <= 32 && b.iter().all(|c| an(c) || *c == b'-') && an(&b[0]) && an(&b[b.len() - 1])
}
fn title_ok(s: &str) -> bool {
    let n = s.encode_utf16().count();
    (1..=TITLE_MAX).contains(&n) && s.trim() == s
        && !s.chars().any(|c| matches!(c, '\u{0}'..='\u{1f}' | '\u{7f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'))
}
fn price_of(s: &str) -> Option<u64> {
    if s.is_empty() || s.len() > 18 || s.starts_with('0') || !s.bytes().all(|b| b.is_ascii_digit()) { return None; }
    s.parse::<u64>().ok().filter(|p| *p <= PRICE_MAX && split_price(*p).is_ok())
}
fn keys_are(v: &Value, keys: &[&str]) -> bool {
    v.as_object().is_some_and(|o| o.len() == keys.len() && keys.iter().all(|k| o.contains_key(*k)))
}

/// 값표 파일 → 줄들. 모르는 칸·빠진 칸·겹친 id·0 값은 파일 전체를 거절한다(core arcadeItemsFromFile 과 같은 규칙).
pub fn parse_items(bytes: &[u8]) -> Result<Vec<Item>, String> {
    let bad = || BAD_TABLE.to_string();
    if bytes.len() > ITEMS_FILE_MAX { return Err(bad()); }
    let v: Value = serde_json::from_slice(bytes).map_err(|_| bad())?;
    if !keys_are(&v, &["format", "v", "items"]) || v["format"] != ITEMS_FORMAT || v["v"].as_u64() != Some(1) { return Err(bad()); }
    let list = v["items"].as_array().filter(|l| (1..=ITEMS_MAX).contains(&l.len())).ok_or_else(bad)?;
    let mut out: Vec<Item> = Vec::with_capacity(list.len());
    for it in list {
        if !keys_are(it, &["id", "priceSats", "title"]) { return Err(bad()); }
        let id = it["id"].as_str().filter(|s| id_ok(s)).ok_or_else(bad)?;
        if out.iter().any(|x| x.id == id) { return Err(bad()); }
        let price = it["priceSats"].as_str().and_then(price_of).ok_or_else(bad)?;
        let title = it["title"].as_str().filter(|s| title_ok(s)).ok_or_else(bad)?;
        out.push(Item { id: id.into(), price, title: title.into() });
    }
    Ok(out)
}

/// 레이븐 signmessage 서명(65바이트 복구형 base64) → 서명한 주소.
fn signer_of(message: &str, sig: &str) -> Option<String> {
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    use secp256k1::{ecdsa::{RecoverableSignature, RecoveryId}, Message, Secp256k1};
    let b = STANDARD.decode(sig).ok().filter(|b| b.len() == 65 && (27..=34).contains(&b[0]))?;
    let rid = RecoveryId::try_from(((b[0] - 27) & 3) as i32).ok()?;
    let rs = RecoverableSignature::from_compact(&b[1..], rid).ok()?;
    let key = Secp256k1::verification_only().recover_ecdsa(&Message::from_digest(crate::lan_cert::message_hash(message)), &rs).ok()?;
    let pk = if b[0] >= 31 { key.serialize().to_vec() } else { key.serialize_uncompressed().to_vec() };
    Some(crate::words::base58check(crate::words::MAINNET, &crate::words::ripemd160(&Sha256::digest(&pk))))
}

/// 게임 문서 바이트 → 확인된 문서. 정본 JSON 그대로 · 본문 해시 = 화면이 본 문서(`doc_hash`) · 판매자 서명 · 값표 줄이 있고 잠기지 않았다.
pub fn verify_doc(bytes: &[u8], doc_hash: &str) -> Result<Doc, String> {
    let bad = || "게임 문서의 서명을 확인하지 못해 보내지 않았어요.".to_string();
    let doc: Value = serde_json::from_slice(bytes).map_err(|_| bad())?;
    if crate::lan_proof::canonical_string(&doc).map_err(|_| bad())?.as_bytes() != bytes { return Err(bad()); }
    if doc["format"] != "rv-arcade-product" || doc["v"].as_u64() != Some(1) || doc["kind"] != "arcade-game" || doc["feeBps"].as_u64() != Some(ARCADE_FEE_BPS) { return Err(bad()); }
    let s = |k: &str| doc[k].as_str().map(str::to_string).filter(|x| !x.is_empty()).ok_or_else(bad);
    let (seller, id, pay_to, sig) = (s("seller")?, s("id")?, s("payTo")?, s("sig")?);
    let mut body = doc.clone();
    body.as_object_mut().ok_or_else(bad)?.shift_remove("sig");
    let hash = sha_hex(crate::lan_proof::canonical_string(&body).map_err(|_| bad())?.as_bytes());
    if hash != doc_hash || signer_of(&format!("{SIGN_DOMAIN}\nsha256:{hash}"), &sig).as_deref() != Some(seller.as_str()) { return Err(bad()); }
    if pay_to == ARCADE_FEE_ADDRESS { return Err("판매자 주소와 수수료 주소가 같습니다.".into()); }
    let price = match s("priceSats")?.as_str() { "0" => 0, p => p.parse::<u64>().ok().filter(|n| n.to_string() == p && *n <= PRICE_MAX && split_price(*n).is_ok()).ok_or_else(bad)? };
    // 값표(있고 잠기지 않았을 때만).
    let locked = doc["lock"]["paths"].as_array().is_some_and(|l| l.iter().any(|p| p == ITEMS_FILE));
    let table = match doc["files"].as_array().and_then(|l| l.iter().find(|f| f["path"] == ITEMS_FILE)).filter(|_| !locked) {
        Some(f) => Some((f["size"].as_u64().ok_or_else(bad)? as usize, f["sha256"].as_str().ok_or_else(bad)?.to_string())),
        None => None,
    };
    Ok(Doc { key: format!("{seller}/{id}"), pay_to, title: s("title")?, price, cid: doc["cid"].as_str().map(str::to_string), table })
}

/// 값표 바이트가 서명이 덮는 files[] 줄과 정확히 같을 때만 줄들을 돌려준다.
pub fn verify_table(doc: &Doc, bytes: &[u8]) -> Result<Vec<Item>, String> {
    let Some((size, sha)) = &doc.table else { return Err(NO_TABLE.into()) };
    if bytes.len() != *size || sha_hex(bytes) != *sha { return Err(BAD_TABLE.into()); }
    parse_items(bytes)
}

type Checked = (Doc, Vec<Item>, Vec<u8>);
/// 확인을 지난 것만 담는다(열쇠 = 문서 CID + 본문 해시 — 바이트가 바뀌면 다른 열쇠). 게임 도중 판매자 컴퓨터가 꺼져도 다시 받지 않는다.
static CHECKED: Mutex<Option<HashMap<String, Checked>>> = Mutex::new(None);
const CHECKED_MAX: usize = 120;

/// 문서만(한 판 결제). 판매자 컴퓨터가 그사이 꺼져도 되게 확인한 문서는 기억한다.
static DOCS: Mutex<Option<HashMap<String, Doc>>> = Mutex::new(None);
async fn load_doc(doc_cid: &str, doc_hash: &str) -> Result<Doc, String> {
    if !cid_ok(doc_cid) || doc_hash.len() != 64 { return Err("게임 문서 주소가 맞지 않습니다.".into()); }
    let key = format!("{doc_cid}:{doc_hash}");
    if let Some(c) = DOCS.lock().ok().and_then(|g| g.as_ref().and_then(|m| m.get(&key).cloned())) { return Ok(c); }
    let raw = crate::arcade::fetch_doc(doc_cid).await.ok_or("게임 문서를 지금 받을 수 없어요. 판매자 컴퓨터가 꺼져 있을 수 있어요.")?;
    let doc = verify_doc(&raw, doc_hash)?;
    if let Ok(mut g) = DOCS.lock() {
        let m = g.get_or_insert_with(HashMap::new);
        if m.len() >= CHECKED_MAX { m.clear(); }
        m.insert(key, doc.clone());
    }
    Ok(doc)
}
/// 문서 CID → 게임 열쇠(판매자 주소/게임 id). 서명까지 확인한 문서에서만. 5초 안에 못 받으면 None(모름).
pub(crate) async fn key_of_doc(doc_cid: &str) -> Option<String> {
    if !cid_ok(doc_cid) { return None; }
    let raw = tokio::time::timeout(std::time::Duration::from_secs(5), crate::arcade::fetch_doc(doc_cid)).await.ok()??;
    let mut body: Value = serde_json::from_slice(&raw).ok()?;
    body.as_object_mut()?.shift_remove("sig");
    let hash = sha_hex(crate::lan_proof::canonical_string(&body).ok()?.as_bytes());
    verify_doc(&raw, &hash).ok().map(|d| d.key)
}
async fn load(doc_cid: &str, doc_hash: &str) -> Result<Checked, String> {
    let key = format!("{doc_cid}:{doc_hash}");
    if let Some(c) = CHECKED.lock().ok().and_then(|g| g.as_ref().and_then(|m| m.get(&key).cloned())) { return Ok(c); }
    let away = || "게임의 값표를 지금 받을 수 없어요. 판매자 컴퓨터가 꺼져 있을 수 있어요.".to_string();
    let doc = load_doc(doc_cid, doc_hash).await?;
    if doc.table.is_none() { return Err(NO_TABLE.into()); }
    let mut urls = vec![format!("{SITE}/arcade/ipfs/{doc_cid}/{ITEMS_FILE}")];
    if let Some(c) = doc.cid.as_deref().filter(|c| cid_ok(c)) { urls.push(format!("{LOCAL_GATEWAY}/ipfs/{c}/{ITEMS_FILE}")); }
    let mut last = away();
    for u in urls {
        let Some(bytes) = crate::arcade::get_capped(&u).await else { continue };
        match verify_table(&doc, &bytes) {
            Ok(items) => {
                let got = (doc, items, bytes);
                if let Ok(mut g) = CHECKED.lock() {
                    let m = g.get_or_insert_with(HashMap::new);
                    if m.len() >= CHECKED_MAX { m.clear(); }
                    m.insert(key, got.clone());
                }
                return Ok(got);
            }
            Err(e) => last = e,
        }
    }
    Err(last)
}

/// 화면이 값표를 읽는다 — 서명된 해시와 맞은 바이트 그대로(base64). 화면(TS)도 같은 확인을 다시 한다.
#[tauri::command]
pub async fn arcade_items_table(doc_cid: String, doc_hash: String) -> Result<String, String> {
    use base64::Engine as _;
    let (_, _, bytes) = load(&doc_cid, &doc_hash).await?;
    Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
}

fn key_ok(k: &str) -> bool { k.len() <= 90 && k.split_once('/').is_some_and(|(a, i)| a.starts_with('R') && a.bytes().chain(i.bytes()).all(|b| b.is_ascii_alphanumeric() || b == b'-')) }

/// 이 게임의 물건 중 산 것(`owned`)과, 영수증은 있는데 확인하지 못한 것(`unsure` — 열지도 다시 팔지도 않는다). 한 번에 묶어 묻는다.
#[tauri::command]
pub async fn arcade_item_owned(product_key: String, item_ids: Vec<String>) -> Result<Value, String> {
    if !key_ok(&product_key) || item_ids.len() > ITEMS_MAX || !item_ids.iter().all(|i| id_ok(i)) { return Err("게임 이름이 맞지 않습니다.".into()); }
    Ok(crate::arcade_money::owned(&product_key, &item_ids).await)
}

// ── 계산서 ────────────────────────────────────────────────────────────────

/// 서명이 덮는 것에서만 계산서를 만든다. `item` 이 없으면 한 판, 있으면 그 물건. 화면이 보낸 값·이름·주소는 받지도 않는다.
pub fn bill_of(doc: &Doc, items: &[Item], doc_cid: &str, item: Option<&str>) -> Result<Bill, String> {
    let (kind, id, title, price) = match item {
        None => ("play", "", doc.title.as_str(), doc.price),
        Some(id) => { let it = items.iter().find(|i| i.id == id).ok_or("이 게임이 팔지 않는 물건이에요.")?; ("item", it.id.as_str(), it.title.as_str(), it.price) }
    };
    if price == 0 { return Err("무료 게임이라 낼 것이 없어요.".into()); }
    Ok(Bill { kind: kind.into(), key: doc.key.clone(), item: id.into(), title: title.into(), doc: doc_cid.into(), pay_to: doc.pay_to.clone(), price })
}
async fn bill(doc_cid: &str, doc_hash: &str, item: Option<&str>) -> Result<Bill, String> {
    match item {
        None => bill_of(&load_doc(doc_cid, doc_hash).await?, &[], doc_cid, None),
        Some(_) => { let (doc, items, _) = load(doc_cid, doc_hash).await?; bill_of(&doc, &items, doc_cid, item) }
    }
}

/// 결제 준비(한 판 · 물건). 서명 문서를 여기서 다시 확인해 값·받는 곳을 정하고, 정확한 수수료와 한 번 쓰는 준비 번호를 돌려준다. 보내지 않는다.
#[tauri::command]
pub async fn arcade_quote(doc_cid: String, doc_hash: String, item_id: Option<String>) -> Result<Value, String> {
    if crate::app_lock::is_locked() { return Err(LOCKED.into()); }
    crate::arcade_money::quote(&bill(&doc_cid, &doc_hash, item_id.as_deref()).await?).await
}
/// 사람이 확인 창에서 누른 뒤에만. 받는 것은 준비 번호뿐 — 다른 값·다른 주소를 실을 자리가 없다. 주 창에서만.
#[tauri::command]
pub async fn arcade_pay(window: tauri::WebviewWindow, token: String, passphrase: Option<String>) -> Result<Value, String> {
    if window.label() != "main" || crate::app_lock::is_locked() { return Err(LOCKED.into()); }
    crate::arcade_money::pay(&token, passphrase).await
}
/// 낸 한 판의 판 번호(거래마다 늘 같은 번호)를 준다. 세지 않는다(실제로 보낸 뒤 arcade_sent). 돈을 움직이지 않는다.
#[tauri::command(async)]
pub fn arcade_give(product_key: String, txid: String) -> Result<String, String> {
    if !key_ok(&product_key) { return Err("게임 이름이 맞지 않습니다.".into()); }
    crate::arcade_money::give(&crate::arcade_money::dir(), &product_key, &txid)
}
/// 화면이 그 한 판을 게임 창에 실제로 보냈다 — 이때만 한 번으로 센다. 돈을 움직이지 않는다.
#[tauri::command(async)]
pub fn arcade_sent(product_key: String, txid: String) -> Result<(), String> {
    if !key_ok(&product_key) { return Err("게임 이름이 맞지 않습니다.".into()); }
    crate::arcade_money::sent(&crate::arcade_money::dir(), &product_key, &txid)
}
/// 게임이 그 한 판을 받았다(`how` = got · over · next · said = 사람이 「받았어요」). 적지 못하면 오류다. 돈을 움직이지 않는다.
#[tauri::command(async)]
pub fn arcade_ack(product_key: String, txid: String, how: String) -> Result<(), String> {
    if !key_ok(&product_key) { return Err("게임 이름이 맞지 않습니다.".into()); }
    crate::arcade_money::ack(&crate::arcade_money::dir(), &product_key, &txid, &how)
}
/// 「앞선 결제를 못 찾았어요」에서 사람이 「새로 내기」를 눌렀다 — 거래 번호도 없는 예전 기록을 옆으로 치운다. 보내지 않는다(다음 결제도 확인 창을 지난다).
#[tauri::command]
pub async fn arcade_set_aside(window: tauri::WebviewWindow, doc_cid: String, doc_hash: String, item_id: Option<String>) -> Result<(), String> {
    if window.label() != "main" || crate::app_lock::is_locked() { return Err(LOCKED.into()); }
    crate::arcade_money::set_aside(&bill(&doc_cid, &doc_hash, item_id.as_deref()).await?).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// 지갑 core(TS)가 일회용 키로 서명해 만든 문서·값표(scripts/arcade-items.test.mjs 가 같은 파일을 확인한다).
    fn vector() -> (Vec<u8>, Vec<u8>, String, Value) {
        let v: Value = serde_json::from_str(include_str!("../tests/fixtures/arcade-items-vector.json")).unwrap();
        (v["doc"].as_str().unwrap().into(), v["table"].as_str().unwrap().into(), v["docHash"].as_str().unwrap().into(), v)
    }

    #[test]
    fn 지갑이_서명한_문서와_값표를_러스트가_다시_확인한다() {
        let (doc, table, hash, v) = vector();
        let d = verify_doc(&doc, &hash).unwrap();
        assert_eq!(d.key, v["key"]);
        assert_eq!(d.pay_to, v["payTo"]);
        let items = verify_table(&d, &table).unwrap();
        assert_eq!(items, vec![
            Item { id: "gold-sword".into(), price: 150_000_000, title: "황금 칼 \"A\"".into() },
            Item { id: "level-2".into(), price: 50_000, title: "Level 2".into() },
        ]);
        let b = bill_of(&d, &items, "Qm", Some("gold-sword")).unwrap();
        assert_eq!((b.kind.as_str(), b.item.as_str(), b.title.as_str(), &b.pay_to), ("item", "gold-sword", "황금 칼 \"A\"", &d.pay_to));
        assert_eq!((b.price, split_price(b.price).unwrap()), (150_000_000, (148_500_000, 1_500_000)));
    }

    #[test]
    fn 위조는_전부_거절한다() {
        let (doc, table, hash, _) = vector();
        let text = String::from_utf8(doc.clone()).unwrap();
        let d = verify_doc(&doc, &hash).unwrap();
        let items = verify_table(&d, &table).unwrap();
        // 화면(또는 게임)은 값·이름·받는 곳을 실어 보낼 자리가 없다 — 문서에 없는 id 는 거절
        assert!(bill_of(&d, &items, "Qm", Some("diamond")).is_err());
        // 바뀐 값표(한 글자) → 서명이 덮는 해시와 다르다
        let cheap = String::from_utf8(table.clone()).unwrap().replace("150000000", "150000001");
        assert!(verify_table(&d, cheap.as_bytes()).is_err());
        assert!(verify_table(&d, &table[..table.len() - 1]).is_err());
        // 문서의 받는 곳·값표 해시를 바꾸면 해시도 서명도 안 맞는다 — 해시를 새로 계산해 줘도 서명에서 걸린다
        let forged = text.replacen(&d.table.clone().unwrap().1, &"0".repeat(64), 1);
        assert_ne!(forged, text);
        assert!(verify_doc(forged.as_bytes(), &hash).is_err());
        let mut body: Value = serde_json::from_str(&forged).unwrap();
        body.as_object_mut().unwrap().shift_remove("sig");
        let new_hash = sha_hex(crate::lan_proof::canonical_string(&body).unwrap().as_bytes());
        assert!(verify_doc(forged.as_bytes(), &new_hash).is_err(), "서명");
        // 정본이 아닌 바이트 · 다른 문서 해시
        assert!(verify_doc(format!("{text} ").as_bytes(), &hash).is_err());
        assert!(verify_doc(&doc, &"1".repeat(64)).is_err());
    }

    #[test]
    fn 값표_모양은_지갑과_같은_규칙() {
        let t = |items: &str| format!("{{\"format\":\"rv-arcade-items\",\"items\":{items},\"v\":1}}");
        let one = |id: &str, p: &str, title: &str| t(&json!([{ "id": id, "priceSats": p, "title": title }]).to_string());
        assert!(parse_items(one("a", "100000", "A").as_bytes()).is_ok());
        for bad in [one("A", "100000", "A"), one("-a", "100000", "A"), one("a", "0", "A"), one("a", "01", "A"), one("a", "1500", "A"), one("a", "10000000000001", "A"),
            one("a", "1.5", "A"), one("a", "100000", ""), one("a", "100000", " A"), one("a", "100000", "a\u{202e}b"), one("a", "100000", &"가".repeat(61)), t("[]"),
            t("[{\"id\":\"a\",\"priceSats\":\"100000\",\"title\":\"A\",\"payTo\":\"R\"}]"), t("[{\"id\":\"a\",\"priceSats\":100000,\"title\":\"A\"}]"),
            t("[{\"id\":\"a\",\"priceSats\":\"100000\",\"title\":\"A\"},{\"id\":\"a\",\"priceSats\":\"100000\",\"title\":\"B\"}]"), "{}".into(), "no".into()] {
            assert!(parse_items(bad.as_bytes()).is_err(), "{bad}");
        }
        let many: Vec<Value> = (0..51).map(|i| json!({ "id": format!("i{i}"), "priceSats": "100000", "title": "A" })).collect();
        assert!(parse_items(t(&json!(many).to_string()).as_bytes()).is_err());
        assert!(parse_items(t(&json!(many[..50]).to_string()).as_bytes()).is_ok());
        // core 파일과 같은 숫자
        let core = include_str!("../../core/creator/arcade-items.ts");
        assert!(core.contains("'rv-items.json'") && core.contains("fileBytes: 16 * 1024, items: 50, title: 60") && core.contains("'rv-arcade-items'"));
    }

    #[test]
    fn 한_판_값과_받는_곳도_서명_문서에서만() {
        let (doc, _, hash, v) = vector();
        let d = verify_doc(&doc, &hash).unwrap();
        let signed: Value = serde_json::from_slice(&doc).unwrap();
        assert_eq!(d.price.to_string(), signed["priceSats"].as_str().unwrap());
        let mut paid = d.clone(); paid.price = 100_000_000;
        let b = bill_of(&paid, &[], "Qm", None).unwrap();
        assert_eq!((b.kind.as_str(), b.item.as_str(), b.price, &b.pay_to, &json!(b.key)), ("play", "", 100_000_000, &d.pay_to, &v["key"]));
        paid.price = 0;
        assert!(bill_of(&paid, &[], "Qm", None).is_err(), "무료 게임은 결제가 없다");
        // 값·받는 곳을 한 글자라도 바꾸면 서명에서 걸린다(문서 해시를 새로 계산해 줘도)
        for (f, to) in [("priceSats", json!("100000")), ("payTo", json!(ARCADE_FEE_ADDRESS))] {
            let mut x = signed.clone(); x[f] = to;
            let forged = crate::lan_proof::canonical_string(&x).unwrap();
            let mut body = x.clone(); body.as_object_mut().unwrap().shift_remove("sig");
            let h = sha_hex(crate::lan_proof::canonical_string(&body).unwrap().as_bytes());
            assert!(verify_doc(forged.as_bytes(), &h).is_err(), "{f}");
        }
    }

    #[test]
    fn 돈은_준비_번호로만_사람_창에서만() {
        let src = include_str!("arcade_items.rs");
        let body = &src[..src.find("#[cfg(test)]").unwrap()];
        for w in ["sendmany", "sendtoaddress", "sendrawtransaction", "signrawtransaction"] { assert!(!body.contains(w), "{w} 는 arcade_money.rs 에만"); }
        let pay = &body[body.find("pub async fn arcade_pay(").unwrap()..];
        let sig = &pay[..pay.find('{').unwrap()];
        for w in ["price", "pay_to", "seller", "fee", "cid"] { assert!(!sig.contains(w), "보내기 명령은 {w} 를 받지 않는다"); }
        assert!(pay[..pay.find("arcade_money::pay").unwrap()].contains("window.label() != \"main\" || crate::app_lock::is_locked()"));
        // 라비 도구 · 로컬 MCP · 폰·손님 HTTP · 폰 지갑 연결은 이 결제를 부르지 못한다
        for (name, s) in [("ravi_agent.rs", include_str!("ravi_agent.rs")), ("mcp_local.rs", include_str!("mcp_local.rs")), ("server.rs", include_str!("server.rs")), ("wallet_link.rs", include_str!("wallet_link.rs")), ("ai.rs", include_str!("ai.rs"))] {
            assert!(!s.contains("arcade_item") && !s.contains("arcade_pay") && !s.contains("arcade_quote") && !s.contains("arcade_money"), "{name}");
        }
    }
}
