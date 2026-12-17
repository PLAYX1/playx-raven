//! 게임 안 「한 번 사면 계속 열리는 것」(rv-app-item v1) — 값표 읽기 · 사기 · 가졌나. (2026-12-17)
//!
//! 웹 지갑과 같은 규격이다(지갑 `core/creator/arcade-items.ts` · `phone/ui/arcade/item-host.ts`). 게임은 **id 만** 보낸다.
//!
//! 🔴 화면이 준 값을 믿지 않는다: 서명된 게임 문서를 여기서 다시 받아 ① 정본 JSON·해시 ② 판매자 서명을 보고,
//!    값표 파일(`rv-items.json`)의 크기·sha256 이 **서명이 덮는 files[]** 와 같은지 본 뒤, 값·이름·받는 곳을 거기서만 꺼낸다.
//!    화면이 사람에게 보여 준 값·이름과 한 글자라도 다르면 보내지 않는다.
//! 🔴 나누기·수수료 주소는 한 판 결제와 같은 것(`arcade::split_price` · `ARCADE_FEE_ADDRESS`). 한 거래(`sendmany`)에 99% + 1%.
//! 🔴 두 번 보내지 않는다: 아이템마다 칸(lane) 하나 + `payout_guard`. 가진 것이면 보내지 않고 그 영수증을 돌려준다.
//!    결과를 모르는 결제(시간 초과·꺼짐)는 거래에 붙인 이 지갑만의 메모(`comment`, 공개 장부에는 안 나간다)로 노드에 물어 사실로만 닫는다.
//! 🔴 「가졌나」는 **실제로 보낸 결제의 영수증**(payouts/arcitem-….done)으로만. 게임·화면이 말한 것은 쓰지 않는다.
//!    공개 장부에는 판매자 주소와 금액뿐이라 어느 아이템인지 적혀 있지 않다 — 컴퓨터를 바꾸면 장부만으로는 되찾지 못한다(사기 전에 화면이 말한다).
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use crate::arcade::{atoms_json, cid_ok, split_price, ARCADE_FEE_ADDRESS, ARCADE_FEE_BPS, LOCAL_GATEWAY, SITE};
use crate::raven::{call_rpc, call_rpc_detailed, call_rpc_quick, QUICK_MS, SENT_UNKNOWN};

/// core/creator/arcade-items.ts 와 같은 값(시험이 맞춘다).
pub const ITEMS_FILE: &str = "rv-items.json";
pub const ITEMS_FORMAT: &str = "rv-arcade-items";
pub const ITEMS_FILE_MAX: usize = 16 * 1024;
pub const ITEMS_MAX: usize = 50;
const TITLE_MAX: usize = 60;
/// trade-primitives.ts MAX_PRICE_ATOMS(10만 RVN).
const PRICE_MAX: u64 = 100_000 * 100_000_000;
const SIGN_DOMAIN: &str = "RAVENVAULT-ARCADE-PRODUCT-V1";

const BAD_TABLE: &str = "게임의 값표가 서명과 맞지 않아 보내지 않았어요.";
const CHANGED: &str = "값이나 이름이 바뀌어 보내지 않았어요. 게임을 다시 열어 주세요.";
pub(crate) const UNSURE_SAY: &str = "전달됐는지 확인하지 못했어요. 다시 내지 말고 지갑의 거래 내역을 먼저 확인해 주세요.";
const NO_FUNDS: &str = "RVN 잔액이 모자라요. 공개 장부 수수료까지 함께 있어야 해요. RVN은 나가지 않았어요.";
const NOT_SENT: &str = "노드가 이 결제를 받지 않았어요. RVN은 나가지 않았어요.";
const LOCKED: &str = "앱이 잠겨 있습니다.";

#[derive(Clone, Debug, PartialEq)]
pub struct Item { pub id: String, pub price: u64, pub title: String }

/// 서명을 확인한 게임 문서에서 쓰는 것만.
#[derive(Clone, Debug, PartialEq)]
pub struct Doc { pub key: String, pub pay_to: String, cid: Option<String>, table_size: usize, table_sha: String }

pub(crate) fn sha_hex(b: &[u8]) -> String { hex::encode(Sha256::digest(b)) }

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
    let no_table = || "이 게임에는 값표가 없어요.".to_string();
    if doc["lock"]["paths"].as_array().is_some_and(|l| l.iter().any(|p| p == ITEMS_FILE)) { return Err(no_table()); }
    let f = doc["files"].as_array().and_then(|l| l.iter().find(|f| f["path"] == ITEMS_FILE)).ok_or_else(no_table)?;
    let (size, sha) = (f["size"].as_u64().ok_or_else(bad)? as usize, f["sha256"].as_str().ok_or_else(bad)?.to_string());
    Ok(Doc { key: format!("{seller}/{id}"), pay_to, cid: doc["cid"].as_str().map(str::to_string), table_size: size, table_sha: sha })
}

/// 값표 바이트가 서명이 덮는 files[] 줄과 정확히 같을 때만 줄들을 돌려준다.
pub fn verify_table(doc: &Doc, bytes: &[u8]) -> Result<Vec<Item>, String> {
    if bytes.len() != doc.table_size || sha_hex(bytes) != doc.table_sha { return Err(BAD_TABLE.into()); }
    parse_items(bytes)
}

type Checked = (Doc, Vec<Item>, Vec<u8>);
/// 확인을 지난 것만 담는다(열쇠 = 문서 CID + 본문 해시 — 바이트가 바뀌면 다른 열쇠). 게임 도중 판매자 컴퓨터가 꺼져도 다시 받지 않는다.
static CHECKED: Mutex<Option<HashMap<String, Checked>>> = Mutex::new(None);
const CHECKED_MAX: usize = 120;

async fn load(doc_cid: &str, doc_hash: &str) -> Result<Checked, String> {
    if !cid_ok(doc_cid) || doc_hash.len() != 64 { return Err("게임 문서 주소가 맞지 않습니다.".into()); }
    let key = format!("{doc_cid}:{doc_hash}");
    if let Some(c) = CHECKED.lock().ok().and_then(|g| g.as_ref().and_then(|m| m.get(&key).cloned())) { return Ok(c); }
    let away = || "게임의 값표를 지금 받을 수 없어요. 판매자 컴퓨터가 꺼져 있을 수 있어요.".to_string();
    let raw = crate::arcade::fetch_doc(doc_cid).await.ok_or_else(away)?;
    let doc = verify_doc(&raw, doc_hash)?;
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

// ── 영수증 · 가졌나 ─────────────────────────────────────────────────────

fn dir() -> PathBuf { crate::paths::app_file("payouts") }
/// 아이템 하나의 칸. 판매자 주소 + 게임 id + 아이템 id — 게임을 고쳐 올려도(판이 올라가도) 같다.
pub fn lane_of(key: &str, item: &str) -> String { format!("arcitem-{}", &sha_hex(format!("{key}\n{item}").as_bytes())[..32]) }
/// 이 지갑 안에만 남는 메모(지갑 파일의 `comment` — 거래 바이트에는 들어가지 않는다).
fn note_of(request_id: &str) -> String { format!("rv-app-item:{request_id}") }
fn key_ok(k: &str) -> bool { k.len() <= 90 && k.split_once('/').is_some_and(|(a, i)| a.starts_with('R') && a.bytes().chain(i.bytes()).all(|b| b.is_ascii_alphanumeric() || b == b'-')) }

#[derive(Debug, PartialEq)]
enum Tx { Alive, Dead, NotMine, Unknown }
/// 노드 gettransaction 답 → 살아 있나. 다른 지갑으로 바꿨으면(-5) 이 지갑의 것이 아니다.
fn tx_state(r: Result<&Value, Option<i64>>) -> Tx {
    match r {
        Ok(v) => {
            let gone = v["confirmations"].as_i64().unwrap_or(0) < 0 || v["details"].as_array().is_some_and(|d| d.iter().any(|x| x["abandoned"] == true));
            if gone { Tx::Dead } else { Tx::Alive }
        }
        Err(Some(-5)) => Tx::NotMine,
        Err(_) => Tx::Unknown,
    }
}
/// 이 칸의 영수증 중 이 지갑에서 아직 살아 있는 거래. 노드가 답을 못 하면 영수증을 믿는다(이미 낸 것을 다시 내게 하지 않는다).
async fn held(d: &Path, lane: &str) -> Option<String> {
    for txid in crate::payout_guard::receipt_txids(d, &format!("{lane}-")) {
        let r = call_rpc_quick("gettransaction", json!([txid]), QUICK_MS).await;
        if matches!(tx_state(r.as_ref().map_err(|e| e.code)), Tx::Alive | Tx::Unknown) { return Some(txid); }
    }
    None
}

static FLYING: Mutex<Option<HashSet<String>>> = Mutex::new(None);
pub(crate) struct Flight(String);
impl Flight { pub(crate) fn take(lane: &str) -> Self { if let Ok(mut g) = FLYING.lock() { g.get_or_insert_with(HashSet::new).insert(lane.into()); } Flight(lane.into()) } }
impl Drop for Flight { fn drop(&mut self) { if let Ok(mut g) = FLYING.lock() { if let Some(s) = g.as_mut() { s.remove(&self.0); } } } }
fn flying(lane: &str) -> bool { FLYING.lock().ok().is_some_and(|g| g.as_ref().is_some_and(|s| s.contains(lane))) }

/// 노드 거래 목록에서 이 메모가 붙은 보내기를 찾는다. Some((txid, 살아 있나)).
pub(crate) fn find_note(list: &Value, note: &str) -> Option<(String, bool)> {
    list.as_array()?.iter().find(|r| r["category"] == "send" && r["comment"] == note).and_then(|r| {
        let txid = r["txid"].as_str().filter(|t| t.len() == 64)?.to_string();
        Some((txid, r["confirmations"].as_i64().unwrap_or(0) >= 0 && r["abandoned"] != true))
    })
}
const LIST_MAX: usize = 500;
fn now_secs() -> u64 { std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0) }

/// 노드가 준 목록이 그때(born) 뒤의 거래를 모두 담고 있나. 목록이 꽉 찼으면 가장 오래된 줄이 그때보다 10분 넘게 앞서야 한다.
fn covers(list: &Value, born: u64) -> bool {
    list.as_array().is_some_and(|l| l.len() < LIST_MAX || l.first().and_then(|r| r["timereceived"].as_u64()).is_some_and(|t| t + 600 < born))
}

/// 결과를 모르는 채 남은 결제를 사실로만 닫는다(pay_qr.rs 와 같은 원칙). 참 = 이 칸이 비었다(나갔다고 적었거나 안 나간 것이 확실하다).
/// · 영수증이 이미 있으면 나간 것 · 노드 기록에서 `find(목록, id, 내용, 남긴 때)` 가 찾으면 나간 것 → `sent` 가 참일 때만 영수증으로 닫는다
/// · 4분이 지났고 30초 넘게 띄워 두 번 읽어도 없고 지금 보내는 중이 아니면 안 나간 것 · 그 밖은 모두 「모름」(거짓)
pub(crate) async fn settle_with(d: &Path, lane: &str, find: impl Fn(&Value, &str, &[u8], u64) -> Option<(String, bool)>, sent: impl Fn(&[u8], &str) -> bool) -> bool {
    use crate::pay_qr::{missing_decision, Missing};
    let marker = d.join(format!("{lane}.pending"));
    if !marker.exists() { return true; }
    let Some((bytes, age)) = crate::payout_guard::pending(d, lane) else { return false };
    let Some(cut) = bytes.iter().position(|b| *b == b'\n') else { return false };
    let Ok(id) = std::str::from_utf8(&bytes[..cut]) else { return false };
    let intent = &bytes[cut + 1..];
    if flying(lane) { return false; }
    let mark = d.join(format!("{lane}.notfound"));
    let close = |tx: Option<&str>| {
        if tx.is_some_and(|t| !sent(intent, t)) { return false; }
        let ok = crate::payout_guard::settle_pending(d, lane, id, intent, tx).is_ok();
        if ok { let _ = std::fs::remove_file(&mark); }
        ok
    };
    match crate::payout_guard::receipt_any(d, lane, id) {
        Ok(Some(txid)) => return close(Some(&txid)),
        Ok(None) => {}
        Err(_) => return false,
    }
    let Ok(list) = call_rpc("listtransactions", json!(["*", LIST_MAX, 0, true])).await else { return false };
    let born = now_secs().saturating_sub(age.as_secs());
    match find(&list, id, intent, born) {
        Some((txid, true)) => close(Some(&txid)),
        // 버려졌거나 충돌한 거래 — 단정하지 않는다.
        Some((_, false)) => false,
        // 목록이 꽉 차 그때 거래가 밀려났을 수 있다 — 단정하지 않는다.
        None if !covers(&list, born) => false,
        None => {
            let first = std::fs::read_to_string(&mark).ok().and_then(|t| t.trim().parse::<u64>().ok()).filter(|t| *t >= born);
            match missing_decision(age.as_secs(), first, now_secs(), flying(lane)) {
                Missing::Unsent => close(None),
                Missing::MarkNow => { let _ = crate::payout_guard::atomic_write(&mark, now_secs().to_string().as_bytes()); false }
                Missing::Wait => false,
            }
        }
    }
}
async fn settle(d: &Path, lane: &str) -> bool { settle_with(d, lane, |l, id, _, _| find_note(l, &note_of(id)), |_, _| true).await }

/// 보내기 오류 가운데 **돈이 안 나간 것이 확실한** 것만: 거래를 만들기 전의 거절(pay_qr.rs) · 노드에 닿지도 못함(연결 거부).
pub(crate) fn surely_unsent(code: Option<i64>) -> bool {
    code.is_some_and(|c| c == crate::raven::CODE_DOWN || crate::pay_qr::definitely_unsent(c))
}
pub(crate) fn unsent_say(code: Option<i64>) -> String {
    match code { Some(-6) => NO_FUNDS, Some(-13) => "지갑이 잠겨 있습니다. 암호가 필요합니다.", _ => NOT_SENT }.into()
}

/// 이 게임의 아이템 중 이 컴퓨터·이 지갑이 실제로 산 것의 id. 읽기만(결과 모름이던 결제는 노드 기록으로 닫아 본다).
#[tauri::command]
pub async fn arcade_item_owned(product_key: String, item_ids: Vec<String>) -> Result<Vec<String>, String> {
    if !key_ok(&product_key) || item_ids.len() > ITEMS_MAX { return Err("게임 이름이 맞지 않습니다.".into()); }
    let d = dir();
    let mut out = Vec::new();
    for id in item_ids.iter().filter(|i| id_ok(i)) {
        let lane = lane_of(&product_key, id);
        settle(&d, &lane).await;
        if held(&d, &lane).await.is_some() { out.push(id.clone()); }
    }
    Ok(out)
}

// ── 사기 ────────────────────────────────────────────────────────────────

/// 보낼 것 하나(값·이름·받는 곳은 서명이 덮는 것에서만 만든다 — `bill_of`).
#[derive(Clone, Debug, PartialEq)]
pub struct Bill { pub key: String, pub item: String, pub title: String, pub doc_cid: String, pub pay_to: String, pub price: u64 }

/// 확인된 문서·값표에서 계산서를 만든다. 화면이 사람에게 보여 준 값·이름·받는 곳과 다르면 거절.
pub fn bill_of(doc: &Doc, items: &[Item], doc_cid: &str, item_id: &str, seen: (&str, &str, &str)) -> Result<Bill, String> {
    let it = items.iter().find(|i| i.id == item_id).ok_or("이 게임이 팔지 않는 물건이에요.")?;
    if seen != (it.price.to_string().as_str(), it.title.as_str(), doc.pay_to.as_str()) { return Err(CHANGED.into()); }
    Ok(Bill { key: doc.key.clone(), item: it.id.clone(), title: it.title.clone(), doc_cid: doc_cid.into(), pay_to: doc.pay_to.clone(), price: it.price })
}

/// 우리 몫 주소 — 한 판 결제와 같은 코드 고정 주소. (regtest 시험 빌드만 가짜 사슬 주소로 바꾼다 — 기본 빌드에는 그 길이 없다.)
pub(crate) fn fee_address() -> String {
    #[cfg(feature = "regtest-harness")]
    { return crate::shop::fee_config().1; }
    #[cfg(not(feature = "regtest-harness"))]
    ARCADE_FEE_ADDRESS.to_string()
}

pub(crate) async fn pay_bill(b: &Bill, request_id: &str, passphrase: Option<String>) -> Result<Value, String> {
    let epoch = crate::app_lock::unlocked_epoch().ok_or(LOCKED)?;
    let (seller, fee) = split_price(b.price)?;
    let fee_to = fee_address();
    if b.pay_to == fee_to { return Err("판매자 주소와 수수료 주소가 같습니다.".into()); }
    let (d, lane) = (dir(), lane_of(&b.key, &b.item));
    let done = |txid: String, replayed: bool| json!({ "txid": txid, "sellerAtoms": seller, "feeAtoms": fee, "replayed": replayed });
    if !settle(&d, &lane).await { return Err(format!("{SENT_UNKNOWN}{UNSURE_SAY}")); }
    if let Some(txid) = held(&d, &lane).await { return Ok(done(txid, true)); }
    let addr = crate::send::check_address(b.pay_to.clone()).await?;
    if !addr["valid"].as_bool().unwrap_or(false) { return Err("판매자 받는 주소가 올바르지 않습니다.".into()); }
    let intent = serde_json::to_vec(&json!(["arcade-item", b.key, b.item, b.title, b.doc_cid, b.pay_to, seller, fee_to, fee])).map_err(|_| "지급 내용 오류")?;
    crate::send::with_unlocked(passphrase, || async {
        let guard = match crate::payout_guard::begin(&d, &lane, request_id, &intent) {
            Ok(crate::payout_guard::Begin::Done(txid)) => return Ok(done(txid, true)),
            Ok(crate::payout_guard::Begin::New(g)) => g,
            Err(_) => return Err(format!("{SENT_UNKNOWN}{UNSURE_SAY}")),
        };
        let _flying = Flight::take(&lane);
        let _ = std::fs::remove_file(d.join(format!("{lane}.notfound")));
        // 칸을 쥔 뒤 한 번 더 — 바로 앞 요청이 그 사이 끝났으면 두 번 보내지 않는다.
        if let Some(txid) = held(&d, &lane).await { guard.abandon_unsent()?; return Ok(done(txid, true)); }
        if !crate::app_lock::still_unlocked(epoch) { guard.abandon_unsent()?; return Err(LOCKED.into()); }
        let mut outs = serde_json::Map::new();
        outs.insert(b.pay_to.clone(), atoms_json(seller));
        outs.insert(fee_to.clone(), atoms_json(fee));
        match call_rpc_detailed("sendmany", json!(["", Value::Object(outs), 1, note_of(request_id)])).await {
            Ok(v) => match v.as_str().filter(|t| t.len() == 64 && t.bytes().all(|c| c.is_ascii_hexdigit())) {
                Some(txid) => {
                    crate::refund::remember_ours(txid);
                    // 영수증을 못 남겨도 돈은 나갔다 — 기록이 남아 다시 보내지 않고, 다음 확인이 메모로 찾아 닫는다.
                    let _ = guard.complete(txid);
                    Ok(done(txid.to_string(), false))
                }
                None => Err(format!("{SENT_UNKNOWN}{UNSURE_SAY}")),
            },
            // 돈이 안 나간 것이 확실할 때만 「안 나갔다」고 말한다.
            Err(f) if surely_unsent(f.code) => { let _ = guard.abandon_unsent(); Err(unsent_say(f.code)) }
            Err(_) => Err(format!("{SENT_UNKNOWN}{UNSURE_SAY}")),
        }
    })
    .await
}

/// 게임 안 아이템 하나 사기. 사람이 확인 창에서 누른 뒤에만 불린다.
/// `price_atoms`·`title`·`pay_to` = 확인 창이 사람에게 보여 준 것(여기서 다시 만든 것과 같아야 보낸다).
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn arcade_item_pay(request_id: String, doc_cid: String, doc_hash: String, item_id: String, price_atoms: String, title: String, pay_to: String, passphrase: Option<String>) -> Result<Value, String> {
    if crate::app_lock::is_locked() { return Err(LOCKED.into()); }
    let (doc, items, _) = load(&doc_cid, &doc_hash).await?;
    let bill = bill_of(&doc, &items, &doc_cid, &item_id, (&price_atoms, &title, &pay_to))?;
    pay_bill(&bill, &request_id, passphrase).await
}

#[cfg(test)]
mod tests {
    use super::*;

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
        let b = bill_of(&d, &items, "Qm", "gold-sword", ("150000000", "황금 칼 \"A\"", &d.pay_to)).unwrap();
        assert_eq!((b.price, split_price(b.price).unwrap()), (150_000_000, (148_500_000, 1_500_000)));
    }

    #[test]
    fn 위조는_전부_거절한다() {
        let (doc, table, hash, _) = vector();
        let text = String::from_utf8(doc.clone()).unwrap();
        let d = verify_doc(&doc, &hash).unwrap();
        let items = verify_table(&d, &table).unwrap();
        // 화면(또는 게임)이 값·이름·받는 곳을 바꿔 보냄 · 모르는 id
        for seen in [("1000", "황금 칼 \"A\"", d.pay_to.as_str()), ("150000000", "공짜", &d.pay_to), ("150000000", "황금 칼 \"A\"", ARCADE_FEE_ADDRESS)] {
            assert_eq!(bill_of(&d, &items, "Qm", "gold-sword", seen).unwrap_err(), CHANGED);
        }
        assert!(bill_of(&d, &items, "Qm", "diamond", ("150000000", "x", &d.pay_to)).is_err());
        // 바뀐 값표(한 글자) → 서명이 덮는 해시와 다르다
        let cheap = String::from_utf8(table.clone()).unwrap().replace("150000000", "150000001");
        assert!(verify_table(&d, cheap.as_bytes()).is_err());
        assert!(verify_table(&d, &table[..table.len() - 1]).is_err());
        // 문서의 받는 곳·값표 해시를 바꾸면 해시도 서명도 안 맞는다 — 해시를 새로 계산해 줘도 서명에서 걸린다
        let forged = text.replacen(&d.table_sha, &"0".repeat(64), 1);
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

    fn tmp(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("rv-items-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn 가진_것은_영수증으로만_다시_켜도_그대로_아이템마다_따로() {
        let d = tmp("held");
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let (a, b) = (lane_of("Rseller/star-run", "gold-sword"), lane_of("Rseller/star-run", "level-2"));
        assert_ne!(a, b);
        assert_ne!(a, lane_of("Rother/star-run", "gold-sword"));
        assert_eq!(rt.block_on(held(&d, &a)), None);
        let crate::payout_guard::Begin::New(g) = crate::payout_guard::begin(&d, &a, "req-1", b"x").unwrap() else { panic!() };
        // 보내는 중(결과 모름)은 가진 것이 아니다 · 다른 요청 번호로도 시작되지 않는다
        assert_eq!(rt.block_on(held(&d, &a)), None);
        assert!(crate::payout_guard::begin(&d, &a, "req-2", b"x").is_err());
        assert!(!rt.block_on(settle(&d, &a)), "노드가 답을 못 하면 닫지 않는다");
        g.complete(&"ab".repeat(32)).unwrap();
        // 파일에서 읽는다 = 앱을 다시 켜도 그대로
        assert_eq!(rt.block_on(held(&d, &a)), Some("ab".repeat(32)));
        assert_eq!(rt.block_on(held(&d, &b)), None);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn 거래_상태와_메모_찾기() {
        assert_eq!(tx_state(Ok(&json!({ "confirmations": 0, "details": [{ "abandoned": false }] }))), Tx::Alive);
        assert_eq!(tx_state(Ok(&json!({ "confirmations": -1 }))), Tx::Dead);
        assert_eq!(tx_state(Ok(&json!({ "confirmations": 0, "details": [{ "abandoned": true }] }))), Tx::Dead);
        assert_eq!(tx_state(Err(Some(-5))), Tx::NotMine, "다른 지갑으로 바꾸면 그 지갑의 것이 아니다");
        assert_eq!(tx_state(Err(None)), Tx::Unknown);
        let list = json!([{ "category": "receive", "comment": "rv-app-item:r1", "txid": "a".repeat(64) }, { "category": "send", "comment": "rv-app-item:r1", "txid": "b".repeat(64), "confirmations": 0, "abandoned": false }]);
        assert_eq!(find_note(&list, "rv-app-item:r1"), Some(("b".repeat(64), true)));
        assert_eq!(find_note(&list, "rv-app-item:r2"), None);
    }

    #[test]
    fn 돈은_한_곳에서만_앱_잠금과_두_번_막기를_지난다() {
        let src = include_str!("arcade_items.rs");
        let body = &src[..src.find("#[cfg(test)]").unwrap()];
        assert_eq!(body.matches("(\"sendmany\"").count(), 1);
        assert!(!body.contains("sendtoaddress") && !body.contains("sendrawtransaction"));
        let pay = &body[body.find("async fn pay_bill").unwrap()..];
        let at = |s: &str| pay.find(s).unwrap_or_else(|| panic!("{s}"));
        assert!(at("unlocked_epoch") < at("settle(") && at("settle(") < at("held(") && at("held(") < at("with_unlocked") && at("with_unlocked") < at("payout_guard::begin") && at("payout_guard::begin") < at("still_unlocked") && at("still_unlocked") < at("\"sendmany\""));
        // 라비 도구 · 로컬 MCP · 폰·손님 HTTP · 폰 지갑 연결은 이 결제를 부르지 못한다
        for (name, s) in [("ravi_agent.rs", include_str!("ravi_agent.rs")), ("mcp_local.rs", include_str!("mcp_local.rs")), ("server.rs", include_str!("server.rs")), ("wallet_link.rs", include_str!("wallet_link.rs")), ("ai.rs", include_str!("ai.rs"))] {
            assert!(!s.contains("arcade_item") && !s.contains("arcade_pay"), "{name}");
        }
    }

    #[test]
    fn 꽉_찬_목록은_그때를_덮을_때만_믿는다() {
        let rows = |n: usize, t: u64| Value::Array((0..n).map(|i| json!({ "timereceived": t + i as u64 })).collect());
        assert!(covers(&rows(3, 9_000), 5_000), "꽉 차지 않았으면 전부다");
        assert!(covers(&rows(LIST_MAX, 4_000), 5_000));
        assert!(!covers(&rows(LIST_MAX, 4_500), 5_000), "10분 여유가 없으면 믿지 않는다");
        assert!(!covers(&json!({}), 5_000));
    }

    #[test]
    fn 안_나간_것이_확실한_오류만() {
        for c in [-6, -5, -8, -13, -14, crate::raven::CODE_DOWN] { assert!(surely_unsent(Some(c)), "{c}"); }
        // 지갑에 이미 적혔을 수 있는 것 · 장부 거절 · 내부 오류 · 시간 초과(번호 없음) · 바쁨
        for c in [-4, -25, -26, -27, -32603, crate::raven::CODE_BUSY] { assert!(!surely_unsent(Some(c)), "{c}"); }
        assert!(!surely_unsent(None));
    }
}
