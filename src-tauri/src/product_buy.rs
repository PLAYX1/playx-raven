//! 데스크탑에서 장터 상품(노래·책·파일, rv-product v1) 사고 받기 — 돈 길의 Rust 쪽(2026-12-17).
//!
//! 화면(`src/product-buy.ts`)은 지갑 core(`product-buy`·`door-buyer`·`product-receive`)로 주문을 만들고 순서를 지킨다.
//! 이 파일은 **화면을 믿지 않고** 같은 값을 서명된 상품 문서에서 다시 계산한다.
//!
//! ## 순서
//! 1. `product_buy_prepare` 지금 판 문서를 고정 출처에서 직접 받아 서명·상품 번호를 확인 → 받는 곳·금액·이용료·메모를 **문서에서 다시 계산** →
//!    노드로 거래를 만들기만 하고(서명 없음) 다시 읽어 검사 → 장부 수수료·총액을 돌려준다. 거래 글(hex)은 화면에 주지 않는다.
//! 2. `product_file_keep` 잠긴 파일 **전체를 먼저** 이 컴퓨터에 받아 서명된 sha256 과 맞춘다 — 결제 뒤 판매자가 상품을 내려도 받은 것이 남는다.
//!    이 파일이 디스크에 없으면 ③·⑤ 가 거절한다(송금 0).
//! 3. `product_buy_sign` 사람이 「N RVN 보내고 구매」를 누른 뒤: 화면에 보인 총액·지금 판 문서를 다시 맞춰 보고, 그 거래만 서명하고(전송 없음)
//!    결제 주소 하나로 **열람 요청 문구만**(여기서 만든 글) 서명한다. 서명한 거래는 보내기 **전에** 원장(`product-buys.json`)에 적고 다시 읽는다.
//! 4. 화면이 열람 개인키(`b.<거래 번호>`)를 보관하고, 서명 기록(`product_order_sign` — 원장의 그 거래·그 동전일 때만)과 요청 글을 주문에 적는다(주문 자리는 서명 전에 잡아 둔다).
//! 5. `product_buy_send` 디스크의 원장·열람 개인키·주문 기록(요청 글·주문 원문)을 **다시 읽어** 모두 맞고, 받아 둔 파일이 그대로이고, 거래 글이 서명 문서의 값·주소와 다시 맞고, 앱이 그사이 잠기지 않았을 때만 `sending` 을 먼저 적고 방송한다.
//!
//! ## 🔴 규칙
//! - 화면이 준 출력 목록·주소·금액·거래 글을 그대로 보내는 명령은 없다. 아무 글이나 서명하는 명령도 없다.
//! - 한 상품에 살아 있는 결제는 하나. 결과를 모르면(`unsure`) **거래를 먼저 찾고**, 사람이 다시 누르면 **같은 서명 거래**만 다시 보낸다(새 거래 금지).
//! - 사람이 누른 승인은 **준비한 거래 하나에 한 번만** 쓴다: 준비(`PENDING`)는 서명할 때 꺼내지고, 서명한 거래는 같은 실행·같은 잠금 차례에서 한 번만 보낸다(`APPROVED`).
//! - 원장·주문 기록은 프로세스 안 잠금(`GATE`)과 프로세스 사이 잠금(`ProcessLock`)을 함께 쥐고 고친다. 줄마다 체인과 지갑을 적고, 다르면 보내지 않는다.
//! - 원장을 읽지 못하면 결제하지 않는다(닫힌 쪽). 앱 잠금 중에는 모든 명령이 거절된다(`app_lock` MUST_DENY). 라비·MCP 도구가 아니다.
//! - 파일은 서명된 문서에 적힌 위치에서만 받는다: https 443 · 리다이렉트 없음 · 공개 주소로 풀린 IP 에 고정 · 크기 상한 · 다 받은 뒤 sha256.

use crate::market::{build_unsigned, ensure_sales_allowed, inspect_on_node, is_before_signing, Expected};
use crate::raven::call_rpc;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};

const COIN: u64 = 100_000_000;
/// core `OWNER_FEE_BPS` · `PRODUCT_FEE_CAP_ATOMS` · `MIN_FEE_OUTPUT_ATOMS` · `PRODUCT_DUST_ATOMS` · `MAX_PRICE_ATOMS` 과 같은 값(scripts/product-buy.test.mjs 가 맞춰 본다).
pub const FEE_BPS: u64 = 100;
pub const FEE_CAP_ATOMS: u64 = 500 * COIN;
pub const FEE_MIN_ATOMS: u64 = 1_000_000;
pub const DUST_ATOMS: u64 = 150_000;
pub const ORDER_DOMAIN: &str = "RAVENVAULT-ORDER-V2";
pub const MEMO_HEAD: &str = "6a2552564c5402";
pub const REQUEST_DOMAIN: &str = "RAVENVAULT-LOCK-REQ-V1";
const PENDING_TTL: Duration = Duration::from_secs(300);
/// 서명만 하고 이만큼 지나면 보내지 않는다(다시 준비한다).
const SIGNED_TTL_MS: i64 = 10 * 60_000;
const LEDGER: &str = "product-buys.json";
const ORDERS: &str = "product-orders.json";
/// 주문 기록 파일이 이만큼 차면(한 건 ≈ 8KB → 수천 건) **새 주문만** 막는다. 이미 낸 주문의 뒤 기록(거래 번호·열람 허가·완료)은
/// 파일 크기와 상관없이 적는다 — 돈을 낸 뒤에 「자리가 없다」고 하면 산 것을 못 받는다. 옛 주문은 지우지 않는다.
const ORDERS_NEW_MAX: usize = 48 * 1024 * 1024;
/// 새 주문 한 건 · 뒤 기록까지 더한 한 건. 차이가 열람 허가·영수증이 들어갈 자리다.
const ORDER_NEW_MAX: usize = 64 * 1024;
const ORDER_MAX: usize = 128 * 1024;
const FILE_MAX: u64 = 201 * 1024 * 1024;
const PROBE_MAX: u64 = 8 * 1024 * 1024;
/// core `PREVIEW_RELAY_MAX_BYTES` · `PRODUCT_IMAGE_MAX_BYTES` 과 같은 값.
const PREVIEW_MAX: u64 = 4_000_000;
const IMAGE_MAX: u64 = 1024 * 1024;
/// 받아 둔 공개 그림·미리듣기를 이만큼까지만 둔다(넘으면 오래된 것부터 지운다).
const PUBLIC_KEEP: u64 = 96 * 1024 * 1024;

pub const ERR_LEDGER: &str = "이 컴퓨터의 구매 기록을 읽지 못해서 결제하지 않았어요. 돈은 나가지 않았어요.";
pub const ERR_DOC: &str = "지금 파는 상품인지 확인하지 못했어요. 돈은 나가지 않았어요. 조금 뒤 다시 해 주세요.";
pub const ERR_GONE: &str = "판매가 끝난 상품이에요. 돈은 나가지 않았어요.";
pub const ERR_CHANGED: &str = "판매자가 방금 상품 정보를 바꿨어요. 돈은 나가지 않았어요. 상품을 다시 열어 확인해 주세요.";
pub const ERR_ORDER: &str = "주문 내용이 상품 정보와 맞지 않아서 결제하지 않았어요. 돈은 나가지 않았어요.";
pub const ERR_OWN: &str = "내 상품이에요. 돈은 나가지 않았어요.";
pub const ERR_SYNC: &str = "노드가 아직 공개 장부를 따라잡는 중이에요. 다 받은 뒤에 살 수 있어요. 돈은 나가지 않았어요.";
pub const ERR_PENDING: &str = "확인 시간이 지났어요. 다시 확인해 주세요. 돈은 나가지 않았어요.";
pub const ERR_LIVE: &str = "이미 이 상품 값을 보냈어요. 다시 결제하지 않았어요.";
pub const ERR_SAVE: &str = "주문 기록이 이 컴퓨터에 남지 않아서 보내지 않았어요. 돈은 나가지 않았어요.";
pub const ERR_KEEP: &str = "파일을 먼저 받아 두지 못해서 결제하지 않았어요. 판매자 컴퓨터가 꺼져 있을 수 있어요. 돈은 나가지 않았어요.";
pub const ERR_SPACE: &str = "이 컴퓨터에 파일을 둘 자리가 모자라서 결제하지 않았어요. 자리를 비운 뒤 다시 해 주세요. 돈은 나가지 않았어요.";
pub const ERR_UNSURE: &str = "이 상품을 산 기록이 있는데 거래를 아직 확인하지 못했어요. 다시 결제하지 않았어요.";
pub const ERR_LOCKED: &str = "앱이 잠겨서 결제하지 않았어요. 잠금을 풀고 다시 해 주세요. 돈은 나가지 않았어요.";
pub const ERR_PLACE: &str = "이 결제를 한 지갑이 아니에요. 그때 쓴 지갑을 연 뒤 다시 확인해 주세요. 새로 결제하지 않았어요.";
pub const ERR_BUSY: &str = "다른 창에서 구매를 처리하고 있어요. 잠시 뒤 다시 해 주세요. 돈은 나가지 않았어요.";
pub const ERR_REV: &str = "판매자가 나중에 고친 상품이에요. 처음 올린 글과 이어지는지 확인하지 못해서 살 수 없어요. 돈은 나가지 않았어요.";
pub const ERR_FULL: &str = "이 컴퓨터의 구매 기록 자리가 다 찼어요. 새로 결제하지 않았어요. 돈은 나가지 않았어요.";
pub const ERR_KEPT: &str = "결제한 주문 기록은 지우지 않아요.";
const ERR_FILE: &str = "지금은 파일을 받을 수 없어요. 판매자의 컴퓨터가 꺼져 있을 수 있어요. 나중에 다시 해 보세요.";

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}
fn hex_len(s: &str, n: usize) -> bool { s.len() == n && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) }
fn hex64(s: &str) -> bool { hex_len(s, 64) }
fn sha_hex(b: &[u8]) -> String { hex::encode(Sha256::digest(b)) }

/// 시험 빌드에서만: 서명 문서의 메인넷 주소를 같은 hash160 의 regtest 글자로(노드에 묻는 자리). 출시 빌드는 그대로 돌려준다.
pub(crate) fn node_addr(a: &str) -> String {
    #[cfg(feature = "regtest-harness")]
    if std::env::var("RV_HARNESS_NET").ok().as_deref() == Some("regtest") {
        if let Ok(raw) = crate::electrum::base58check(a) {
            if raw.first() == Some(&0x3c) { return crate::words::base58check(111, &raw[1..]); }
        }
    }
    a.to_string()
}

/* ── 서명된 상품 문서 ─────────────────────────────────────────────────── */

#[derive(Clone, Debug, PartialEq)]
pub struct Facts {
    pub product_id: String,
    pub doc_hash: String,
    pub pay_to: String,
    pub price: u64,
    pub seller: String,
    pub door: String,
    pub sha256: String,
    pub size: u64,
    /// 서명된 https 위치(판매자 주소 → 문서가 적은 게이트웨이).
    pub urls: Vec<String>,
    pub cid: Option<String>,
    /// 잠그지 않은 공개 그림(표지·맛보기)의 sha256. 순서 = 문서 media 칸.
    pub images: Vec<String>,
    /// 공개 미리듣기(sha256, 크기, 서명된 주소).
    pub preview: Option<(String, u64, Vec<String>)>,
}

fn cid_shape(c: &str) -> bool {
    (c.len() == 46 && c.starts_with("Qm") && c.bytes().all(|b| b.is_ascii_alphanumeric()))
        || ((59..=101).contains(&c.len()) && c.starts_with('b') && c[1..].bytes().all(|b| b.is_ascii_lowercase() || (b'2'..=b'7').contains(&b)))
}
/// `https://…/ipfs/<cid>` 의 cid — 같은 파일을 내 IPFS 에서 먼저 찾을 때만 쓴다(바이트는 어차피 서명된 sha256 으로 본다).
fn cid_in_url(u: &str) -> Option<String> {
    let c = u.split_once("/ipfs/")?.1;
    cid_shape(c).then(|| c.to_string())
}

/// 상품 문서 → 이 파일이 쓰는 사실. 판매자 서명·상품 번호·종류·창구·파일 하나를 모두 확인한다. 하나라도 어긋나면 None.
pub fn facts_of(doc: &Value, product_id: &str) -> Option<Facts> {
    let o = doc.as_object()?;
    let s = |k: &str| o.get(k).and_then(Value::as_str);
    if o.get("v").and_then(Value::as_i64) != Some(1) || !matches!(s("kind")?, "music" | "book" | "digital") { return None; }
    let seller = s("seller")?;
    if !crate::lan_cert::is_public_key(seller) || !crate::lan_cert::signed_by("RAVENVAULT-PRODUCT-V1", o, seller) { return None; }
    let mut body = o.clone();
    body.shift_remove("sig");
    let text = crate::lan_proof::canonical_string(&Value::Object(body.clone())).ok()?;
    if text.len() > 16_384 { return None; }
    let rev = o.get("rev")?.as_i64()?;
    // 고친 판(rev 1 이상)은 문서가 **스스로 적은** 상품 번호뿐이라 첫 판의 판매자와 이어지는지 알 수 없다(장터는 지금 판 하나만 준다).
    // 확인하지 못하면 사지 않는다 — 첫 판은 내용이 곧 번호라 속일 수 없다.
    if rev != 0 { return None; }
    let id = crate::storesign::product_id_of(&Value::Object(body))?;
    if id != product_id || !hex64(product_id) { return None; }
    let atoms = s("price")?;
    if atoms.is_empty() || atoms.len() > 18 || atoms.starts_with('0') || !atoms.bytes().all(|b| b.is_ascii_digit()) { return None; }
    let door = o.get("x")?.get("deliverDoor")?.as_str()?;
    if !hex64(door) { return None; }
    // 공유 몫·공동구매가 있는 문서는 이 길로 사지 않는다(분할이 달라진다). 공유자 없이 사면 공유 몫은 0 이라 비율 칸만 있는 것은 괜찮다.
    if o["x"].get("groupbuy").is_some() { return None; }
    let files = o.get("lock")?.get("files")?.as_array()?;
    if files.len() != 1 { return None; }
    let c = files[0].get("cipher")?;
    let (sha256, size) = (c.get("sha256")?.as_str()?, c.get("size")?.as_u64()?);
    if !hex64(sha256) || size == 0 || size > FILE_MAX { return None; }
    let mut urls: Vec<String> = c.get("urls").and_then(Value::as_array).map(|a| a.iter().filter_map(|u| u.as_str().map(str::to_string)).take(3).collect()).unwrap_or_default();
    let cid = c.get("ipfs").and_then(|i| i.get("cid")).and_then(Value::as_str).filter(|c| cid_shape(c)).map(str::to_string).or_else(|| urls.iter().find_map(|u| cid_in_url(u)));
    if let (Some(cid), Some(g)) = (&cid, c.get("ipfs").and_then(|i| i.get("gateways")).and_then(Value::as_array)) {
        urls.extend(g.iter().filter_map(Value::as_str).take(3).map(|g| format!("{g}/ipfs/{cid}")));
    }
    let images = o.get("media").and_then(Value::as_array).map(|a| a.iter().take(4).map(|m| m.get("sha256").and_then(Value::as_str).filter(|h| hex64(h)).unwrap_or("").to_string()).collect()).unwrap_or_default();
    let preview = o.get("preview").and_then(|p| p.get("cipher")).and_then(|c| {
        let (h, n) = (c.get("sha256")?.as_str().filter(|h| hex64(h))?, c.get("size")?.as_u64().filter(|n| (1..=PREVIEW_MAX).contains(n))?);
        Some((h.to_string(), n, c.get("urls")?.as_array()?.iter().filter_map(|u| u.as_str().map(str::to_string)).take(3).collect()))
    });
    Some(Facts { images, preview, product_id: id, doc_hash: sha_hex(text.as_bytes()), pay_to: s("payTo")?.to_string(), price: atoms.parse().ok()?, seller: seller.into(), door: door.into(), sha256: sha256.into(), size, urls, cid })
}

/// 이용료 = 값의 1%(내림) → 상한 500 RVN → 0.01 RVN 미만이면 0. core `feeAmount` 와 같은 계산(공유 시험 값).
pub fn fee_of(price: u64) -> u64 {
    let f = ((price as u128 * FEE_BPS as u128 / 10_000) as u64).min(FEE_CAP_ATOMS);
    if f < FEE_MIN_ATOMS { 0 } else { f }
}

/// 화면이 만든 주문 원문이 **문서에서 다시 계산한 것과 글자까지 같은지** 보고 주문 해시를 낸다. 수량 1 · 배송 0 · 공유자 없음만.
pub fn order_hash(f: &Facts, order: &Value, fee_address: &str) -> Option<String> {
    let o = order.as_object()?;
    let nonce = o.get("nonce")?.as_str()?;
    let buyer = o.get("buyerKeyHash")?.as_str()?;
    if !hex_len(nonce, 32) || !hex64(buyer) || f.pay_to == fee_address { return None; }
    let fee = fee_of(f.price);
    let seller = f.price.checked_sub(fee).filter(|s| *s >= DUST_ATOMS)?;
    let mut split = vec![json!({ "address": f.pay_to, "atoms": seller.to_string(), "role": "seller" })];
    if fee > 0 { split.push(json!({ "address": fee_address, "atoms": fee.to_string(), "role": "fee" })); }
    let p = f.price.to_string();
    let want = json!({ "buyerKeyHash": buyer, "docHash": f.doc_hash, "nonce": nonce, "payTo": f.pay_to, "priceAtoms": p, "productId": f.product_id,
        "qty": 1, "shippingAtoms": "0", "split": split, "unitPriceAtoms": p });
    let text = crate::lan_proof::canonical_string(&want).ok()?;
    if crate::lan_proof::canonical_string(order).ok()? != text { return None; }
    Some(sha_hex(format!("{ORDER_DOMAIN}\n{text}").as_bytes()))
}
fn expected(f: &Facts, hash: &str) -> Expected {
    let fee = fee_of(f.price);
    Expected { seller: node_addr(&f.pay_to), seller_atoms: f.price - fee, fee_address: (fee > 0).then(|| node_addr(crate::arcade::ARCADE_FEE_ADDRESS)), fee_atoms: fee, memo_script: format!("{MEMO_HEAD}{hash}") }
}

/// 지금 판 문서를 고정 출처에서 받아 확인한다. 서명이 맞지 않는 답은 「모름」(팔고 있다고 여기지 않는다).
async fn live_facts(product_id: &str) -> Result<(Facts, Value), String> {
    let r = crate::product_announce::product_announce_doc(product_id.to_string()).await?;
    match r["status"].as_i64() {
        Some(200) => {
            if r["doc"]["rev"].as_i64().is_some_and(|n| n > 0) { return Err(ERR_REV.into()); }
            let f = facts_of(&r["doc"], product_id).ok_or(ERR_DOC)?;
            Ok((f, r["doc"].clone()))
        }
        Some(404) => Err(ERR_GONE.into()),
        _ => Err(ERR_DOC.into()),
    }
}
/// 이번 실행에서 서명까지 확인한 상품(결제 전 파일 점검이 이 주소만 부른다).
static SEEN: std::sync::LazyLock<Mutex<HashMap<String, Facts>>> = std::sync::LazyLock::new(Default::default);
/// 문서를 받을 때마다 부른다(product_announce_doc). 서명이 맞는 것만 기억한다.
pub(crate) fn remember(product_id: &str, doc: &Value) {
    let Some(f) = facts_of(doc, product_id) else { return };
    if let Ok(mut m) = SEEN.lock() { if m.len() >= 500 && !m.contains_key(product_id) { m.clear(); } m.insert(product_id.to_string(), f); }
}

/* ── 원장 ─────────────────────────────────────────────────────────────── */

/// signed = 서명만 함(보낸 적 없음) · sending = 보내기 직전에 적음(결과 모를 수 있음) · sent = 노드가 아는 거래 · dead = 확실히 안 나감.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Entry {
    pub id: String,
    pub product_id: String,
    pub doc_hash: String,
    pub txid: String,
    hex: String,
    pub state: String,
    pub at: i64,
    pub door: String,
    pub lock_pub: String,
    pub lock_at: i64,
    pub payer: String,
    pub inputs: Vec<(String, u32)>,
    pub total: String,
    /// 서명된 상품 문서(공개 글). 판매가 끝나도 이 컴퓨터가 파일 위치와 열쇠를 확인할 수 있게 같이 둔다.
    pub doc: Value,
    #[serde(default)]
    pub done: bool,
    /// 결제한 체인과 지갑(씨앗 번호의 지문). 비어 있거나 다르면 보내지 않는다.
    #[serde(default)]
    pub chain: String,
    #[serde(default)]
    pub wallet: String,
    /// 보낸 적 있는데 지금 노드가 모르는 거래(디스크에 적지 않는다 — 물을 때마다 다시 본다).
    #[serde(skip)]
    pub gone: bool,
}
impl Entry {
    fn live(&self) -> bool { matches!(self.state.as_str(), "sending" | "sent") }
}

/// 돈 길 전체를 한 번에 하나만. 원장 읽기→바꾸기→쓰기가 겹치지 않는다.
static GATE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
struct Hold { _disk: crate::payout_guard::ProcessLock, _mem: tokio::sync::MutexGuard<'static, ()> }
/// 두 잠금을 함께 쥔다. 같은 자료 폴더를 쓰는 앱이 둘이어도(remote_sales 와 같은 방식) 한쪽만 돈 길을 걷는다. 5초 안에 못 쥐면 그만둔다.
async fn hold() -> Result<Hold, String> {
    let mem = GATE.lock().await;
    let dir = ledger_path().parent().map(std::path::Path::to_path_buf).ok_or(ERR_LEDGER)?;
    for _ in 0..50 {
        if let Ok(d) = crate::payout_guard::ProcessLock::take(&dir, "product-buys") { return Ok(Hold { _disk: d, _mem: mem }); }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    Err(ERR_BUSY.into())
}
/// 지금 연 지갑의 지문 — **참고용이다.** 🔴 12단어로 만든 지갑은 이 노드에서 씨앗 번호(hdseedid)가 모두 같다(실제 노드에서 확인 12-17) —
/// 지문이 같다고 같은 지갑이 아니다. 어느 지갑인지는 늘 `mine`(낸 주소가 지금 지갑 것인가)과 함께 본다.
fn wallet_mark(info: &Value) -> Option<String> {
    let id = info["hdseedid"].as_str().or_else(|| info["hdmasterkeyid"].as_str()).filter(|s| !s.is_empty())?;
    Some(sha_hex(format!("rv-buy-wallet:1\n{id}").as_bytes()))
}
async fn wallet_now() -> Result<String, String> {
    Ok(wallet_mark(&call_rpc("getwalletinfo", json!([])).await?).unwrap_or_else(|| "no-seed".into()))
}
/// 이 주소로 지금 지갑이 서명할 수 있나. 게임 결제와 같은 함수(`arcade_money::mine`)로 본다. 못 물었으면 아니다.
async fn mine(address: &str) -> bool { crate::arcade_money::mine(address).await.unwrap_or(false) }
/// 이 줄의 결제를 한 체인·지갑인가. 지문만으로는 지갑을 가릴 수 없어 낸 주소도 지금 지갑의 것이어야 한다.
async fn same_place(e: &Entry, chain: &str) -> bool {
    !e.chain.is_empty() && !e.wallet.is_empty() && e.chain == chain && wallet_now().await.ok().as_deref() == Some(e.wallet.as_str()) && mine(&e.payer).await
}

fn ledger_path() -> PathBuf { crate::paths::app_file(LEDGER) }
fn read_ledger() -> Result<Vec<Entry>, String> {
    match std::fs::read(ledger_path()) {
        Ok(b) => serde_json::from_slice(&b).map_err(|_| ERR_LEDGER.into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(vec![]),
        Err(_) => Err(ERR_LEDGER.into()),
    }
}
/// 쓰고 **다시 읽어** 같은 글인지 본다.
fn write_ledger(list: &[Entry]) -> Result<(), String> {
    let b = serde_json::to_vec(list).map_err(|_| ERR_SAVE)?;
    crate::payout_guard::atomic_write(&ledger_path(), &b).map_err(|_| ERR_SAVE.to_string())?;
    if std::fs::read(ledger_path()).ok().as_deref() != Some(&b[..]) { return Err(ERR_SAVE.into()); }
    Ok(())
}
/// 주문 기록은 있는데 원장에 없는 구매(원장 파일을 잃었다) — 「안 샀음」이 아니라 「확인 못 함」이다. 순수(시험).
/// 서명까지 간 주문(서명 기록이나 요청 글이 있는 것)만 본다: 그 앞에서 멈춘 주문은 거래가 없다.
pub fn lost_orders(orders: &str, ledger: &[Entry]) -> Result<Vec<(String, String, String)>, String> {
    let Ok(Value::Array(list)) = serde_json::from_str::<Value>(orders) else { return Err(ERR_LEDGER.into()) };
    Ok(list.iter().filter_map(|o| {
        let (id, pid) = (o["id"].as_str()?, o["productId"].as_str()?);
        let txid = o["txid"].as_str().or(o["signed"]["txid"].as_str()).map(str::to_string).or_else(|| o["requestText"].as_str().map(|t| crate::auto_deliver::request_inner(t).and_then(|i| i["txid"].as_str().map(str::to_string)).unwrap_or_default()))?;
        (!ledger.iter().any(|e| e.id == id)).then(|| (id.to_string(), pid.to_string(), txid))
    }).collect())
}
fn lost() -> Result<Vec<(String, String, String)>, String> {
    product_orders_read()?.map_or(Ok(vec![]), |t| lost_orders(&t, &read_ledger()?))
}
/// 이 상품 값을 이미 냈거나, 냈는지 모르면 거절한다.
fn never_paid(product_id: &str) -> Result<(), String> {
    if read_ledger()?.iter().any(|e| e.product_id == product_id && e.live()) { return Err(ERR_LIVE.into()); }
    if lost()?.iter().any(|(_, p, _)| p == product_id) { return Err(ERR_UNSURE.into()); }
    Ok(())
}
fn change(id: &str, f: impl FnOnce(&mut Entry)) -> Result<Entry, String> {
    let mut list = read_ledger()?;
    let e = list.iter_mut().find(|e| e.id == id).ok_or(ERR_LEDGER)?;
    f(e);
    let out = e.clone();
    write_ledger(&list)?;
    Ok(out)
}

/* ── ① 준비 ───────────────────────────────────────────────────────────── */

struct Pending {
    id: String,
    hash: String,
    hex: String,
    facts: Facts,
    total: u64,
    payer: String,
    inputs: Vec<(String, u32)>,
    chain: String,
    wallet: String,
    epoch: u64,
    made: Instant,
}
/// 준비한 거래 하나(새로 준비하면 앞의 것은 무효). 서명할 때 꺼내 쓰고 사라진다 = 일회용 승인.
static PENDING: Mutex<Option<Pending>> = Mutex::new(None);
/// 방금 서명한 주문 하나와 그때의 잠금 차례. 첫 전송이 꺼내 쓰고 사라진다 — 앱을 다시 켜면 없다.
static APPROVED: Mutex<Option<(String, u64)>> = Mutex::new(None);

/// 입력 동전을 노드에 물어 (번호, 금액 합, 요청에 서명할 주소). 서명할 주소 = 내 보통 주소(P2PKH) 입력 가운데 첫 번째 —
/// 여러 주소가 섞여 들어가도 판매자는 「서명한 주소가 입력 중 하나인가」만 본다(core processLockRequest).
async fn inputs_of(decoded: &Value) -> Result<(Vec<(String, u32)>, u64, String), String> {
    let bad = || "거래를 읽지 못했어요. 돈은 나가지 않았어요.".to_string();
    let vins = decoded["vin"].as_array().filter(|v| !v.is_empty() && v.len() <= 50).ok_or("동전이 너무 잘게 나뉘어 있어요. 내 주소로 한 번 모은 뒤 다시 해 주세요. 돈은 나가지 않았어요.")?;
    let (mut list, mut sum, mut payer) = (vec![], 0u64, None);
    for v in vins {
        let (t, n) = (v["txid"].as_str().ok_or_else(bad)?.to_string(), v["vout"].as_u64().ok_or_else(bad)? as u32);
        let out = call_rpc("gettxout", json!([t, n, true])).await?;
        sum = sum.checked_add((out["value"].as_f64().ok_or_else(bad)? * 1e8).round() as u64).ok_or_else(bad)?;
        if payer.is_none() && out["scriptPubKey"]["type"] == "pubkeyhash" {
            if let Some(a) = out["scriptPubKey"]["addresses"][0].as_str() {
                if crate::arcade_money::mine(a).await? { payer = Some(a.to_string()); }
            }
        }
        list.push((t, n));
    }
    Ok((list, sum, payer.ok_or("결제할 동전의 주소로 확인 서명을 할 수 없어서 만들지 않았어요. 돈은 나가지 않았어요.")?))
}

pub(crate) async fn synced() -> bool {
    call_rpc("getblockchaininfo", json!([])).await.is_ok_and(|i| crate::market::tip_from(&i)["synced"] == true || regtest_ready(&i))
}
/// 시험 빌드에서만: 가짜 사슬은 새 블록이 없어 「다 따라잡음」이 되지 않는다.
#[cfg(feature = "regtest-harness")]
fn regtest_ready(i: &Value) -> bool { i["chain"] == "regtest" && i["blocks"] == i["headers"] }
#[cfg(not(feature = "regtest-harness"))]
fn regtest_ready(_: &Value) -> bool { false }

#[tauri::command(async)]
pub async fn product_buy_prepare(product_id: String, order: Value) -> Result<Value, String> {
    let _g = hold().await?;
    let epoch = crate::app_lock::unlocked_epoch().ok_or(ERR_LOCKED)?;
    let chain = ensure_sales_allowed().await?;
    let wallet = wallet_now().await?;
    if !synced().await { return Err(ERR_SYNC.into()); }
    never_paid(&product_id)?;
    let (facts, _) = live_facts(&product_id).await?;
    let hash = order_hash(&facts, &order, crate::arcade::ARCADE_FEE_ADDRESS).ok_or(ERR_ORDER)?;
    let e = expected(&facts, &hash);
    crate::market::validate_plan_inputs(&e.seller, e.fee_address.as_deref(), &e.memo_script)?;
    for a in std::iter::once(&e.seller).chain(e.fee_address.iter()) {
        let v = call_rpc("validateaddress", json!([a])).await?;
        if v["isvalid"] != true { return Err(ERR_ORDER.into()); }
        if a == &e.seller && v["ismine"] == true { return Err(ERR_OWN.into()); }
    }
    if crate::arcade_listing::my_pubkey().as_deref() == Some(facts.door.as_str()) { return Err(ERR_OWN.into()); }
    let b = build_unsigned(&e).await?;
    let (inputs, sum, payer) = inputs_of(&b.decoded).await?;
    let out: u64 = b.rows.iter().filter_map(|r| r["atoms"].as_str()?.parse::<u64>().ok()).sum();
    if sum.checked_sub(out) != Some(b.net_fee) { return Err("네트워크 수수료가 맞지 않아서 만들지 않았어요. 돈은 나가지 않았어요.".into()); }
    let total = facts.price + b.net_fee;
    let id = hex::encode(rand::random::<[u8; 12]>());
    let balance = call_rpc("getbalance", json!([])).await.ok().and_then(|b| b.as_f64()).map(|b| ((b * 1e8).round() as u64).to_string());
    let reply = json!({ "id": id, "balanceAtoms": balance, "orderHash": hash, "priceAtoms": facts.price.to_string(), "feeAtoms": e.fee_atoms.to_string(), "networkFeeAtoms": b.net_fee.to_string(),
        "totalAtoms": total.to_string(), "chain": chain, "expiresSecs": PENDING_TTL.as_secs() });
    *PENDING.lock().map_err(|_| ERR_PENDING)? = Some(Pending { id, hash, hex: b.hex, facts, total, payer, inputs, chain, wallet, epoch, made: Instant::now() });
    Ok(reply)
}

/// 시험 빌드에서만: 앱이 꺼졌다 켜진 것처럼 메모리를 비운다(디스크는 그대로).
#[cfg(feature = "regtest-harness")]
pub fn forget_memory() { if let Ok(mut g) = PENDING.lock() { *g = None; } if let Ok(mut g) = APPROVED.lock() { *g = None; } if let Ok(mut g) = SEEN.lock() { g.clear(); } }

#[tauri::command(async)]
pub fn product_buy_cancel() { if let Ok(mut g) = PENDING.lock() { *g = None; } }

/* ── ② 서명(보내지 않음) ──────────────────────────────────────────────── */

/// 열람 요청 문구 — core `lockRequestMessage` 와 같은 글. 화면은 공개키와 시각만 준다(글을 주지 못한다).
pub fn request_message(product_id: &str, txid: &str, lock_pub: &str, at: i64) -> String {
    format!("{REQUEST_DOMAIN}\nRVP1:{product_id}\n{txid}\n{lock_pub}\n{at}")
}

#[tauri::command(async)]
pub async fn product_buy_sign(id: String, total_atoms: String, lock_pub: String, at: i64, passphrase: Option<String>) -> Result<Value, String> {
    let _g = hold().await?;
    if !hex64(&lock_pub) || (at - now_ms() / 1000).abs() > 600 { return Err(ERR_ORDER.into()); }
    let epoch = crate::app_lock::unlocked_epoch().ok_or(ERR_LOCKED)?;
    let p = match PENDING.lock().map_err(|_| ERR_PENDING)?.take() {
        Some(p) if p.id == id && p.made.elapsed() <= PENDING_TTL => p,
        _ => return Err(ERR_PENDING.into()),
    };
    if p.epoch != epoch { return Err(ERR_LOCKED.into()); }   // 준비한 뒤 잠갔다 풀었다 → 다시 확인
    if total_atoms != p.total.to_string() { return Err("화면에 보인 총액과 달라서 결제하지 않았어요. 돈은 나가지 않았어요.".into()); }
    if ensure_sales_allowed().await? != p.chain || wallet_now().await? != p.wallet || !mine(&p.payer).await { return Err("네트워크나 지갑이 바뀌어서 결제하지 않았어요. 돈은 나가지 않았어요.".into()); }
    if !synced().await { return Err(ERR_SYNC.into()); }
    // 결제 직전에 지금 판을 한 번 더 — 확인하지 못하면 결제하지 않는다.
    let (now, doc) = live_facts(&p.facts.product_id).await?;
    if now != p.facts { return Err(ERR_CHANGED.into()); }
    never_paid(&now.product_id)?;
    if !kept_now(&now).await { return Err(ERR_KEEP.into()); }   // 파일이 이 컴퓨터에 온전히 있을 때만
    let e = expected(&now, &p.hash);
    let (hex, payer, pid) = (p.hex.clone(), p.payer.clone(), now.product_id.clone());
    let lp = lock_pub.clone();
    let signed = crate::send::with_unlocked(passphrase, || async move {
        if !crate::app_lock::still_unlocked(epoch) { return Err(ERR_LOCKED.to_string()); }
        let s = call_rpc("signrawtransaction", json!([hex])).await?;
        if s["complete"] != true { return Err("서명을 마치지 못했어요. 돈은 나가지 않았어요.".to_string()); }
        let hex = s["hex"].as_str().ok_or(ERR_ORDER)?.to_string();
        let d = call_rpc("decoderawtransaction", json!([hex])).await?;
        let txid = d["txid"].as_str().filter(|t| hex64(t)).ok_or(ERR_ORDER)?.to_string();
        let sig = call_rpc("signmessage", json!([payer, request_message(&pid, &txid, &lp, at)])).await?;
        Ok((hex, d, txid, sig.as_str().ok_or(ERR_ORDER)?.to_string()))
    })
    .await;
    let (hex, decoded, txid, sig) = match signed {
        Ok(v) => v,
        Err(err) => {
            if is_before_signing(&err) { if let Ok(mut g) = PENDING.lock() { *g = Some(p); } }
            return Err(err);
        }
    };
    // 서명한 거래를 다시 읽어 약속과 맞는지(입력도 그대로인지) 본다.
    inspect_on_node(&decoded, &e).await?;
    let ins: Vec<(String, u32)> = decoded["vin"].as_array().into_iter().flatten().filter_map(|v| Some((v["txid"].as_str()?.to_string(), v["vout"].as_u64()? as u32))).collect();
    if ins != p.inputs { return Err(ERR_ORDER.into()); }
    let inputs = refs(&p.inputs);
    let mut list = read_ledger()?;
    // 보낸 적 없는 옛 서명은 거래 글을 지우고 「안 나감」으로 남긴다(줄을 지우면 「기록을 잃은 주문」과 구별되지 않는다).
    for x in list.iter_mut().filter(|x| x.product_id == now.product_id && x.state == "signed") { x.state = "dead".into(); x.hex.clear(); }
    list.push(Entry { id: p.hash.clone(), product_id: now.product_id, doc_hash: now.doc_hash, txid: txid.clone(), hex, state: "signed".into(), at: now_ms(), door: now.door, lock_pub, lock_at: at,
        payer: p.payer, inputs: p.inputs, total: p.total.to_string(), doc, done: false, chain: p.chain, wallet: p.wallet, gone: false });
    write_ledger(&list)?;
    *APPROVED.lock().map_err(|_| ERR_PENDING)? = Some((p.hash.clone(), epoch));
    Ok(json!({ "orderHash": p.hash, "txid": txid, "sig": sig, "inputs": inputs }))
}

/* ── ③ 주문 기록 글(화면 core door-orders) ────────────────────────────── */

#[tauri::command(async)]
pub fn product_orders_read() -> Result<Option<String>, String> {
    match std::fs::read_to_string(crate::paths::app_file(ORDERS)) {
        Ok(s) => Ok(Some(s)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err(ERR_LEDGER.into()),
    }
}
/// 화면이 준 주문 한 건을 있던 줄에 **더한다**. 이미 적힌 거래 번호·열람 요청 글·상품·창구는 바꾸지 못하고, 빠진 칸은 있던 값을 지킨다
/// (옛 목록을 들고 있던 창이 새 값을 지우지 못하게). 다른 줄은 건드리지 않는다. 순수(시험).
pub fn order_merged(old: Option<&Value>, new: &Value) -> Option<Value> {
    let n = new.as_object()?;
    let s = |k: &str| n.get(k).and_then(Value::as_str);
    let txid_ok = match n.get("txid") { Some(Value::Null) => true, Some(Value::String(t)) => hex64(t), _ => false };
    if n.get("v").and_then(Value::as_i64) != Some(1) || !hex64(s("id")?) || !hex64(s("productId")?) || !hex64(s("door")?) || s("title")?.len() > 4096
        || n.get("at")?.as_i64().is_none() || !n.get("receipt")?.is_object() || !txid_ok || new.to_string().len() > if old.is_some() { ORDER_MAX } else { ORDER_NEW_MAX } { return None; }
    let Some(old) = old.and_then(Value::as_object) else { return Some(new.clone()) };
    let set = |k: &str| old.get(k).filter(|v| !v.is_null());
    for k in ["id", "productId", "door"] { if old.get(k) != n.get(k) { return None; } }
    for k in ["txid", "requestText", "lockPub", "by", "signed"] { if let (Some(a), Some(b)) = (set(k), n.get(k).filter(|v| !v.is_null())) { if a != b { return None; } } }
    let mut out = old.clone();
    for (k, v) in n { if !v.is_null() || set(k).is_none() { out.insert(k.clone(), v.clone()); } }
    // 파일 열쇠를 받았으면 지난 거절은 지운다(core 가 refused 칸을 비워 보낸다 — 빈 칸은 글에 실리지 않는다).
    if out.get("grant").is_some_and(|g| !g.is_null()) { out.remove("refused"); }
    if old.get("done") == Some(&Value::Bool(true)) { out.insert("done".into(), true.into()); }
    Some(Value::Object(out))
}
fn read_orders() -> Result<Vec<Value>, String> {
    let Some(t) = product_orders_read()? else { return Ok(vec![]) };
    serde_json::from_str::<Vec<Value>>(&t).map_err(|_| ERR_LEDGER.into())
}
/// fresh = 새 주문이 하나 늘어나는 쓰기인가(그때만 자리를 따진다).
fn write_orders(list: &[Value], fresh: bool) -> Result<(), String> {
    let b = serde_json::to_vec(list).map_err(|_| ERR_SAVE)?;
    if fresh && b.len() > ORDERS_NEW_MAX { return Err(ERR_FULL.into()); }
    let p = crate::paths::app_file(ORDERS);
    crate::payout_guard::atomic_write(&p, &b).map_err(|_| ERR_SAVE.to_string())?;
    if std::fs::read(&p).ok().as_deref() != Some(&b[..]) { return Err(ERR_SAVE.into()); }
    Ok(())
}
/// core door-orders 의 같은 말 — 고치려던 주문이 없다(다른 창이 지웠거나 바꿨다). 부르는 쪽은 보내지 않는다.
const ORDER_GONE: &str = "door-order-gone";
/// 주문 한 건 더하기·고치기. create = 없던 주문도 적나(고치는 쓰기는 그 줄이 있을 때만). 원장과 같은 잠금 안에서 디스크를 다시 읽고 그 줄만 바꾼다(목록 통째 쓰기 명령은 없다).
#[tauri::command(async)]
pub async fn product_order_put(order: Value, create: bool) -> Result<(), String> {
    let _g = hold().await?;
    let mut list = read_orders()?;
    let at = list.iter().position(|o| o["id"] == order["id"]);
    if at.is_none() && !create { return Err(ORDER_GONE.into()); }
    let next = order_merged(at.map(|i| &list[i]), &order).ok_or(ERR_SAVE)?;
    match at { Some(i) if list[i] == next => return Ok(()), Some(i) => list[i] = next, None => list.push(next) }
    write_orders(&list, at.is_none())
}
/// 결제 직전의 새 주문 자리 잡기(core `claim`): 같은 상품에 돈이 나갔을 수 있는 주문이 있으면 적지 않고 false. 확실히 안 나간 옛 줄은 새 줄로 바꾼다.
#[tauri::command(async)]
pub async fn product_order_claim(order: Value) -> Result<bool, String> {
    let _g = hold().await?;
    let (mut list, ledger) = (read_orders()?, read_ledger()?);
    let next = order_merged(None, &order).ok_or(ERR_SAVE)?;
    let same = |o: &Value| o["productId"] == next["productId"];
    if list.iter().any(|o| same(o) && !order_drop_ok(o, &ledger)) || ledger.iter().any(|e| e.live() && next["productId"] == e.product_id.as_str()) { return Ok(false); }
    list.retain(|o| !same(o));
    list.push(next);
    write_orders(&list, true)?;
    Ok(true)
}
/// 서명한 거래를 주문에 적는다(core `sign` — **보내기 전에**). 그 주문이 아직 있고 · 이 실행(by)이 적었고 · 처음이고 · 원장에 적힌 그 거래·그 동전일 때만.
#[tauri::command(async)]
pub async fn product_order_sign(id: String, by: String, signed: Value) -> Result<(), String> {
    let _g = hold().await?;
    let mut list = read_orders()?;
    let o = list.iter_mut().find(|o| o["id"] == id.as_str()).ok_or(ORDER_GONE)?;
    if by.is_empty() || o["by"] != by.as_str() || !o["signed"].is_null() || !o["txid"].is_null() { return Err(ORDER_GONE.into()); }
    let ledger = read_ledger()?;
    let e = ledger.iter().find(|e| e.id == id && e.state == "signed").ok_or(ORDER_GONE)?;
    if signed != json!({ "txid": e.txid, "inputs": refs(&e.inputs) }) { return Err(ERR_SAVE.into()); }
    o["signed"] = signed;
    write_orders(&list, false)
}
/// 이 주문 줄을 지워도 되나 = 돈이 나갔을 수 없나. 서명까지 갔으면 원장이 「안 나감」이라고 할 때만. 순수(시험).
pub fn order_drop_ok(order: &Value, ledger: &[Entry]) -> bool {
    match ledger.iter().find(|e| order["id"] == e.id.as_str()) {
        Some(e) => !e.live(),
        None => order["txid"].is_null() && order["requestText"].is_null() && order["signed"].is_null(),
    }
}
#[tauri::command(async)]
pub async fn product_order_drop(id: String, txid: Option<String>, signed: Option<String>) -> Result<(), String> {
    let _g = hold().await?;
    let mut list = read_orders()?;
    let Some(i) = list.iter().position(|o| o["id"] == id.as_str()) else { return Ok(()) };
    // 읽고 나서 그사이 다른 창이 서명했거나 보냈으면 지우지 않는다.
    if list[i]["txid"].as_str() != txid.as_deref() || list[i]["signed"]["txid"].as_str() != signed.as_deref() { return Err(ORDER_GONE.into()); }
    if !order_drop_ok(&list[i], &read_ledger()?) { return Err(ERR_KEPT.into()); }
    list.remove(i);
    write_orders(&list, false)
}

/// 열쇠 자리가 지금 정말 쓰고 읽히나(결제 **전에** 묻는다). 시험 파일은 바로 지운다.
#[tauri::command(async)]
pub fn product_key_probe() -> bool {
    use std::io::Write;
    let dir = crate::paths::app_file("lock-keys");
    if std::fs::create_dir_all(&dir).is_err() { return false; }
    let p = dir.join(format!(".probe-{}", hex::encode(rand::random::<[u8; 8]>())));
    let want = hex::encode(rand::random::<[u8; 32]>());
    let ok = std::fs::OpenOptions::new().write(true).create_new(true).open(&p).and_then(|mut f| { f.write_all(want.as_bytes())?; f.sync_all() }).is_ok()
        && std::fs::read_to_string(&p).ok().as_deref() == Some(want.as_str());
    let _ = std::fs::remove_file(&p);
    ok
}

/* ── ④ 보내기 ─────────────────────────────────────────────────────────── */

/// 이어 받는 데 필요한 것이 **모두 디스크에 있나**: 주문 기록(요청 글 = 이 거래·이 열람 공개키·이 주문 원문) + 열람 개인키. 순수(시험).
pub fn records_ok(e: &Entry, orders: &str, lock_priv: Option<&str>) -> bool {
    let Some(priv_bytes) = lock_priv.and_then(|h| hex::decode(h).ok()).and_then(|b| <[u8; 32]>::try_from(b).ok()) else { return false };
    if hex::encode(x25519_dalek::PublicKey::from(&x25519_dalek::StaticSecret::from(priv_bytes)).to_bytes()) != e.lock_pub { return false; }
    let Ok(Value::Array(list)) = serde_json::from_str::<Value>(orders) else { return false };
    let Some(o) = list.iter().find(|o| o["id"] == e.id.as_str()) else { return false };
    if o["productId"] != e.product_id.as_str() || o["door"] != e.door.as_str() || o["lockPub"] != e.lock_pub.as_str() { return false; }
    // 서명한 거래 번호와 동전이 주문에 적혀 있어야 보낸다 — 원장을 잃어도 주문 기록이 「서명까지 갔다」를 안다.
    if o["signed"] != json!({ "txid": e.txid, "inputs": refs(&e.inputs) }) { return false; }
    let Some(text) = o["requestText"].as_str().filter(|t| crate::auto_deliver::request_shape_ok(t)) else { return false };
    let Some(inner) = crate::auto_deliver::request_inner(text) else { return false };
    // 요청 글의 시각이 서명할 때 원장에 적은 것과 같아야 한다(서명 자체는 request_signed 가 노드로 본다).
    if inner["v"] != 1 || inner["at"].as_i64() != Some(e.lock_at) || !inner["sig"].as_str().is_some_and(|s| (80..=100).contains(&s.len())) { return false; }
    if inner["txid"] != e.txid.as_str() || inner["lockPub"] != e.lock_pub.as_str() || inner["asset"] != format!("RVP1:{}", e.product_id).as_str() { return false; }
    let Some(order) = order_of_request(text) else { return false };
    facts_of(&e.doc, &e.product_id).and_then(|f| order_hash(&f, &order, crate::arcade::ARCADE_FEE_ADDRESS)).as_deref() == Some(e.id.as_str())
}
/// 주문 기록 속 요청 글의 서명이 **낸 주소가 이 거래·이 열람 공개키·이 시각에** 한 것인가. 글은 원장 값으로 여기서 다시 만든다.
/// 틀린 요청 글을 들고 돈을 보내면 판매자가 거절해 파일을 못 받는다 — 보내기 전에 막는다.
async fn request_signed(e: &Entry, orders: &str) -> bool {
    let Ok(list) = serde_json::from_str::<Vec<Value>>(orders) else { return false };
    let Some(sig) = list.iter().find(|o| o["id"] == e.id.as_str()).and_then(|o| o["requestText"].as_str()).and_then(crate::auto_deliver::request_inner).and_then(|i| i["sig"].as_str().map(str::to_string)) else { return false };
    call_rpc("verifymessage", json!([e.payer, sig, request_message(&e.product_id, &e.txid, &e.lock_pub, e.lock_at)])).await.is_ok_and(|v| v == true)
}
fn order_of_request(text: &str) -> Option<Value> {
    use base64::Engine;
    let b = text.trim().strip_prefix("RVPQ1.")?;
    let v: Value = serde_json::from_slice(&base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(b.trim_end_matches('=')).ok()?).ok()?;
    v.get("order").cloned()
}

#[tauri::command(async)]
pub async fn product_buy_send(order_hash: String) -> Result<Value, String> {
    let _g = hold().await?;
    // 사람이 누른 승인은 방금 서명한 이 주문에 한 번만.
    let epoch = match APPROVED.lock().map_err(|_| ERR_PENDING)?.take() { Some((id, n)) if id == order_hash => n, _ => return Err(ERR_PENDING.into()) };
    if !crate::app_lock::still_unlocked(epoch) { return Err(ERR_LOCKED.into()); }
    let chain = ensure_sales_allowed().await?;
    let list = read_ledger()?;
    let e = list.iter().find(|e| e.id == order_hash).ok_or(ERR_PENDING)?;
    if e.state != "signed" || now_ms() - e.at > SIGNED_TTL_MS { return Err(ERR_PENDING.into()); }
    if list.iter().any(|x| x.product_id == e.product_id && x.live()) { return Err(ERR_LIVE.into()); }
    let orders = product_orders_read()?.ok_or(ERR_SAVE)?;
    let key = crate::lockkey::get_named_key(&format!("b.{}", e.txid))?;
    if !same_place(e, &chain).await { return Err(ERR_PLACE.into()); }
    if !records_ok(e, &orders, key.as_deref()) || !request_signed(e, &orders).await { return Err(ERR_SAVE.into()); }
    // 받아 둔 파일과 거래 글을 보내기 직전에 다시 본다: 서명 문서에서 다시 계산한 주소·금액·이용료·메모 그대로인가.
    let f = facts_of(&e.doc, &e.product_id).ok_or(ERR_ORDER)?;
    if !kept_now(&f).await { return Err(ERR_KEEP.into()); }
    let d = call_rpc("decoderawtransaction", json!([e.hex])).await?;
    if d["txid"] != e.txid.as_str() { return Err(ERR_ORDER.into()); }
    inspect_on_node(&d, &expected(&f, &e.id)).await?;
    if !crate::app_lock::still_unlocked(epoch) { return Err(ERR_LOCKED.into()); }
    // 여기서부터는 「나갔을 수 있다」. 먼저 적고, 다시 읽히는 것을 본 뒤에만 방송한다.
    let e = change(&order_hash, |e| e.state = "sending".into())?;
    match broadcast(e, epoch, true).await {
        Ok(e) => Ok(outcome(&e)),
        // 적는 사이에 잠겼다 → 방송하지 않았으니 「안 나감」으로 되돌린다.
        Err(m) if m == ERR_LOCKED => { change(&order_hash, |e| e.state = "signed".into())?; Err(m) }
        Err(m) => Err(m),
    }
}

/// 서명한 그 거래만 방송한다. 잠금 차례는 방송 **바로 앞**에서 다시 본다. 전하는 함수와 답 풀이는 게임 결제와 같은 것(`arcade_money::broadcast`).
/// first = 이 서명본을 **처음** 전한다. 이때 노드가 또렷이 거절했으면(동전을 이미 다른 결제가 썼음 등) 어디에도 전해지지 않았다 → 「안 나감」.
/// 다시 전할 때의 거절은 앞선 전달이 살아 있을 수 있으므로 증거가 아니다 → `look` 이 사실로만 판단한다.
async fn broadcast(e: Entry, epoch: u64, first: bool) -> Result<Entry, String> {
    use crate::arcade_money::Sent;
    if !crate::app_lock::still_unlocked(epoch) { return Err(ERR_LOCKED.into()); }
    match crate::arcade_money::broadcast(&e.hex, &e.txid).await {
        Sent::Yes => change(&e.id, |x| { x.state = "sent".into(); }),
        Sent::Refused if first => change(&e.id, |x| { x.state = "dead".into(); x.hex.clear(); }),
        _ => look(e).await,
    }
}

/// 거래가 쓰는 동전 = core `SignedRef.inputs` 모양(`거래:번호`).
fn refs(l: &[(String, u32)]) -> Vec<String> { l.iter().map(|(t, n)| format!("{t}:{n}")).collect() }
fn outcome(e: &Entry) -> Value {
    // 서명만 하고 보낸 적 없는 것은 「확실히 안 나감」이다(보내기 전에는 반드시 sending 을 먼저 적는다).
    // 보냈는데 노드가 잊은 거래도 「모름」이다 — 다시 결제하지 않고, 사람이 누르면 같은 거래를 다시 보낸다.
    let s = match e.state.as_str() { "sent" if e.gone => "unsure", "sent" => "sent", "sending" => "unsure", _ => "dead" };
    json!({ "id": e.id, "productId": e.product_id, "txid": e.txid, "state": s, "at": e.at, "done": e.done, "totalAtoms": e.total, "title": e.doc["title"], "inputs": refs(&e.inputs) })
}

/// 거래를 **찾기만** 한다(새로 보내지 않는다). 못 찾으면 그대로 「모름」.
async fn look(mut e: Entry) -> Result<Entry, String> {
    if !e.live() { return Ok(e); }
    let found = |e: Entry| if e.state == "sent" { Ok(e) } else { change(&e.id, |x| { x.state = "sent".into(); }) };
    if call_rpc("getmempoolentry", json!([e.txid])).await.is_ok() { return found(e); }
    if let Ok(t) = call_rpc("gettransaction", json!([e.txid])).await {
        let n = t["confirmations"].as_i64().unwrap_or(0);
        if n >= 1 { return found(e); }
        // 다른 거래가 같은 동전을 써서 6번 넘게 확정됐다 = 이 거래는 이제 들어갈 수 없다.
        if n <= -6 { return change(&e.id, |x| x.state = "dead".into()); }
    }
    // 여기까지 = 대기 목록에도 사슬에도 없다. 노드가 꺼졌거나 덜 따라잡았거나 다른 지갑이면 아무 말도 하지 않는다.
    if !synced().await { return Ok(e); }
    let Ok(chain) = ensure_sales_allowed().await else { return Ok(e) };
    if !same_place(&e, &chain).await { return Ok(e); }
    // 「없다」는 안 나갔다는 증거가 아니다. **같은 동전을 쓴 다른 거래가 6번 넘게 확정된 것을 직접 찾았을 때만** 안 나간 것으로 본다.
    if spent_elsewhere(&e).await { return change(&e.id, |x| x.state = "dead".into()); }
    e.gone = true;
    Ok(e)
}
/// 내 지갑이 보낸 거래 가운데 이 거래의 동전을 쓴 **다른** 거래가 6번 넘게 확정됐나(서명한 때까지 거슬러 본다). 못 읽으면 false(모름).
async fn spent_elsewhere(e: &Entry) -> bool {
    for page in 0..10 {
        let Ok(Value::Array(l)) = call_rpc("listtransactions", json!(["*", 1000, page * 1000])).await else { return false };
        let since = |t: &Value| t["time"].as_i64().unwrap_or(0) * 1000 >= e.at - 3_600_000;
        let ids: std::collections::BTreeSet<&str> = l.iter().filter(|t| t["category"] == "send" && t["confirmations"].as_i64() >= Some(6) && since(t)).filter_map(|t| t["txid"].as_str()).collect();
        for id in ids.into_iter().filter(|id| *id != e.txid) {
            let Ok(t) = call_rpc("gettransaction", json!([id])).await else { continue };
            let Ok(d) = call_rpc("decoderawtransaction", json!([t["hex"]])).await else { continue };
            if t["confirmations"].as_i64() >= Some(6) && uses_any(&d, &e.inputs) { return true; }
        }
        if l.len() < 1000 || !l.iter().any(since) { return false; }
    }
    false
}
/// 풀어 본 거래가 이 동전들 가운데 하나라도 쓰나. 순수(시험).
pub fn uses_any(decoded: &Value, inputs: &[(String, u32)]) -> bool {
    decoded["vin"].as_array().into_iter().flatten().any(|v| inputs.iter().any(|(t, n)| v["txid"] == t.as_str() && v["vout"].as_u64() == Some(*n as u64)))
}

/// 이 컴퓨터의 구매 원장(거래 글은 빼고). 결과를 모르는 것은 노드에서 먼저 찾아본다.
#[tauri::command(async)]
pub async fn product_buy_ledger() -> Result<Value, String> {
    let _g = hold().await?;
    let mut out = vec![];
    for e in read_ledger()? { out.push(outcome(&if e.live() && !e.done { look(e.clone()).await.unwrap_or(e) } else { e })); }
    out.extend(lost()?.into_iter().map(|(id, p, txid)| json!({ "id": id, "productId": p, "txid": txid, "state": "unsure", "at": 0, "done": false, "lost": true })));
    Ok(Value::Array(out))
}
/// 사람이 다시 눌렀을 때만: 먼저 찾고, 그래도 모르거나 노드가 잊었으면 **같은 서명 거래**를 한 번 더 보낸다(결제한 그 체인·그 지갑에서만).
#[tauri::command(async)]
pub async fn product_buy_resend(order_hash: String) -> Result<Value, String> {
    let _g = hold().await?;
    let epoch = crate::app_lock::unlocked_epoch().ok_or(ERR_LOCKED)?;
    let chain = ensure_sales_allowed().await?;
    let e = read_ledger()?.into_iter().find(|e| e.id == order_hash).ok_or(ERR_UNSURE)?;
    let e = look(e).await?;
    if !(e.state == "sending" || e.gone) { return Ok(outcome(&e)); }
    if !same_place(&e, &chain).await { return Err(ERR_PLACE.into()); }
    Ok(outcome(&broadcast(e, epoch, false).await?))
}
#[tauri::command(async)]
pub async fn product_buy_confirmations(txid: String) -> Result<i64, String> {
    if !read_ledger()?.iter().any(|e| e.txid == txid) { return Ok(0); }
    Ok(call_rpc("gettransaction", json!([txid])).await.ok().and_then(|t| t["confirmations"].as_i64()).unwrap_or(0).max(0))
}
/// 산 상품의 서명 문서(결제할 때 확인해 둔 것). 없으면 null.
#[tauri::command(async)]
pub fn product_buy_kept_doc(product_id: String) -> Result<Value, String> {
    Ok(read_ledger()?.into_iter().rev().find(|e| e.product_id == product_id && e.live()).map(|e| e.doc).unwrap_or(Value::Null))
}
#[tauri::command(async)]
pub async fn product_buy_done(order_hash: String) -> Result<(), String> {
    let _g = hold().await?;
    change(&order_hash, |e| e.done = true).map(|_| ())
}

/* ── 판매자 창구와 주고받기(릴레이) ───────────────────────────────────── */

/// 물을 수 있는 것은 둘뿐: 창구 하나의 켜짐 신호(31407) · 내 주문의 상태 글(31408, d = 주문 해시). 순수(시험).
pub fn door_filter_ok(f: &Value) -> bool {
    let Some(o) = f.as_object() else { return false };
    let one = |k: &str| o.get(k).and_then(Value::as_array).filter(|a| a.len() == 1).map(|a| a[0].clone());
    let Some(kind) = one("kinds").and_then(|k| k.as_i64()) else { return false };
    let d = one("#d").and_then(|d| d.as_str().map(str::to_string)).unwrap_or_default();
    o.len() == 4 && o.get("limit").and_then(Value::as_i64).is_some_and(|n| (1..=5).contains(&n))
        && one("authors").and_then(|a| a.as_str().map(hex64)) == Some(true)
        && match kind { 31407 => d == "rv.seller-status", 31408 => hex64(&d), _ => false }
}
#[tauri::command(async)]
pub async fn product_door_query(filter: Value) -> Result<Value, String> {
    if !door_filter_ok(&filter) { return Err("물을 수 없는 내용이에요.".into()); }
    let (l, _) = crate::nostrpub::query_filters(vec![filter]).await?;
    Ok(Value::Array(l.into_iter().filter(crate::relay::verify).collect()))
}
/// 열람 요청 겉봉(kind 1059)을 **내가 산 상품의 창구**에게만 보낸다.
#[tauri::command(async)]
pub async fn product_door_publish(event: Value) -> Result<usize, String> {
    let to: Vec<&str> = event["tags"].as_array().into_iter().flatten().filter(|t| t[0] == "p").filter_map(|t| t[1].as_str()).collect();
    if event["kind"] != 1059 || to.len() != 1 || !read_ledger()?.iter().any(|e| e.live() && e.door == to[0]) { return Err("보낼 수 없는 내용이에요.".into()); }
    let r = crate::nostrpub::nostr_publish(event).await?;
    Ok(r["ok"].as_array().map_or(0, Vec::len))
}

/* ── 파일(잠긴 채로) 받기 ─────────────────────────────────────────────── */

/// 주소 규칙(core `isSellerFileUrl` 과 같은 뜻): https · 계정/조각 없음 · 443 · 이름이 IP 나 내부 이름이 아님.
pub fn file_url(text: &str) -> Option<reqwest::Url> {
    let u = reqwest::Url::parse(text).ok()?;
    let host = u.domain()?.to_ascii_lowercase();
    let inner = ["localhost", "local", "internal", "lan", "home.arpa", "localdomain"].iter().any(|p| host == *p || host.ends_with(&format!(".{p}")));
    (text.len() <= 300 && u.as_str() == text && u.scheme() == "https" && u.username().is_empty() && u.password().is_none() && u.fragment().is_none() && u.port().is_none() && host.contains('.') && !inner).then_some(u)
}
/// 이름을 풀어 **전부 공개 주소일 때만** 그 주소에 고정해 부른다. 리다이렉트·프록시 없음.
async fn pinned_get(url: &str, range: Option<(u64, u64)>, total: Duration) -> Option<reqwest::Response> {
    #[cfg(feature = "regtest-harness")]
    if std::env::var("RV_HARNESS_NET").ok().as_deref() == Some("regtest") {
        let local = std::env::var("RV_HARNESS_FILE_ORIGIN").ok().filter(|o| o.starts_with("http://127.0.0.1:"))?;
        let path = file_url(url)?.path().to_string();
        let mut q = reqwest::Client::new().get(format!("{local}{path}"));
        if let Some((a, b)) = range { q = q.header("Range", format!("bytes={a}-{b}")); }
        return q.send().await.ok();
    }
    let u = file_url(url)?;
    let host = u.domain()?.to_string();
    let addrs: Vec<std::net::SocketAddr> = tokio::net::lookup_host((host.as_str(), 443)).await.ok()?.collect();
    if addrs.is_empty() || addrs.len() > 32 || !addrs.iter().all(|a| crate::relay_share::ip_is_public(a.ip())) { return None; }
    let c = reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).no_proxy().resolve_to_addrs(&host, &addrs)
        .connect_timeout(Duration::from_secs(10)).read_timeout(Duration::from_secs(30)).timeout(total).build().ok()?;
    let mut q = c.get(u).header("Accept-Encoding", "identity");
    if let Some((a, b)) = range { q = q.header("Range", format!("bytes={a}-{b}")); }
    q.send().await.ok()
}
async fn capped(mut r: reqwest::Response, max: u64) -> Option<Vec<u8>> {
    let mut b = Vec::new();
    while let Some(c) = r.chunk().await.ok()? {
        if b.len() as u64 + c.len() as u64 > max { return None; }
        b.extend_from_slice(&c);
    }
    Some(b)
}

/// 결제 전 파일 점검용 한 조각(core checkLockFiles 의 fetchRange). 방금 서명까지 확인한 상품에 **적힌 주소만** 부른다. 8MB 까지.
#[tauri::command(async)]
pub async fn product_file_probe(product_id: String, url: String, start: Option<u64>, end: Option<u64>) -> Result<Value, String> {
    let f = SEEN.lock().map_err(|_| ERR_FILE)?.get(&product_id).cloned().ok_or(ERR_FILE)?;
    if !f.urls.contains(&url) { return Err(ERR_FILE.into()); }
    let range = match (start, end) { (Some(a), Some(b)) if b >= a && b < f.size && b - a < PROBE_MAX => Some((a, b)), (None, None) if f.size <= PROBE_MAX => None, _ => return Err(ERR_FILE.into()) };
    let r = pinned_get(&url, range, Duration::from_secs(40)).await.ok_or(ERR_FILE)?;
    let status = r.status().as_u16();
    let total = if status == 206 { r.headers().get("content-range").and_then(|h| h.to_str().ok()).and_then(|h| h.rsplit_once('/')).and_then(|(_, n)| n.parse::<u64>().ok()) } else { r.content_length() };
    // 조각을 달랬는데 통째로 주면 몸통은 받지 않는다.
    let want = range.map_or(f.size, |(a, b)| b - a + 1);
    let body = if status == 206 || (status == 200 && range.is_none()) { capped(r, want).await.ok_or(ERR_FILE)? } else { vec![] };
    Ok(json!({ "status": status, "total": total, "data": crate::cert_assets::b64_encode(&body) }))
}

fn file_path(sha: &str) -> PathBuf { crate::paths::app_file("product-files").join(format!("{sha}.locked")) }
fn kept(f: &Facts) -> bool {
    use std::io::Read;
    let p = file_path(&f.sha256);
    if std::fs::metadata(&p).map(|m| m.len()).ok() != Some(f.size) { return false; }
    let Ok(mut r) = std::fs::File::open(&p) else { return false };
    let (mut h, mut b) = (Sha256::new(), vec![0u8; 1 << 20]);
    loop { match r.read(&mut b) { Ok(0) => break, Ok(n) => h.update(&b[..n]), Err(_) => return false } }
    hex::encode(h.finalize()) == f.sha256
}
async fn save_stream(mut r: reqwest::Response, f: &Facts) -> Option<()> {
    use tokio::io::AsyncWriteExt;
    let p = file_path(&f.sha256);
    tokio::fs::create_dir_all(p.parent()?).await.ok()?;
    let tmp = p.with_extension(format!("part-{}", hex::encode(rand::random::<[u8; 6]>())));
    let done = async {
        let mut out = tokio::fs::File::create(&tmp).await.ok()?;
        let (mut h, mut n) = (Sha256::new(), 0u64);
        while let Some(c) = r.chunk().await.ok()? {
            n += c.len() as u64;
            if n > f.size { return None; }
            h.update(&c);
            out.write_all(&c).await.ok()?;
        }
        out.sync_all().await.ok()?;
        drop(out);
        if n != f.size || hex::encode(h.finalize()) != f.sha256 { return None; }
        tokio::fs::rename(&tmp, &p).await.ok()
    }.await;
    if done.is_none() { let _ = tokio::fs::remove_file(&tmp).await; }
    done
}
fn facts_for(order_hash: &str) -> Result<Facts, String> {
    let e = read_ledger()?.into_iter().find(|e| e.id == order_hash && e.live()).ok_or(ERR_FILE)?;
    facts_of(&e.doc, &e.product_id).ok_or_else(|| ERR_FILE.into())
}
async fn kept_now(f: &Facts) -> bool {
    let f = f.clone();
    tokio::task::spawn_blocking(move || kept(&f)).await.unwrap_or(false)
}
/// 잠긴 파일 전체를 이 컴퓨터에 둔다: 이미 있으면 그대로 · 내 IPFS → 서명된 주소 순서. 크기와 sha256 이 서명과 같은 것만 남는다.
async fn fetch_locked(f: &Facts) -> bool {
    if kept_now(f).await { return true; }
    if let Some(c) = &f.cid {
        let r = reqwest::Client::new().post(format!("{}/cat?arg={c}&length={}", crate::ports::IPFS_API, f.size + 1)).timeout(Duration::from_secs(25)).send().await;
        if let Ok(r) = r { if r.status().is_success() && save_stream(r, f).await.is_some() { return true; } }
    }
    for u in &f.urls {
        if let Some(r) = pinned_get(u, None, Duration::from_secs(1800)).await {
            if r.status().as_u16() == 200 && save_stream(r, f).await.is_some() { return true; }
        }
    }
    false
}
/// 사지 않은 채 하루 넘게 남은 잠긴 파일과 받다 만 조각을 지운다. 원장을 못 읽으면 아무것도 지우지 않는다.
fn prune_files() {
    let Ok(ledger) = read_ledger() else { return };
    let mine: std::collections::HashSet<String> = ledger.iter().filter(|e| e.state != "dead").filter_map(|e| facts_of(&e.doc, &e.product_id)).map(|f| format!("{}.locked", f.sha256)).collect();
    if ledger.iter().any(|e| e.state != "dead" && facts_of(&e.doc, &e.product_id).is_none()) { return; }
    for x in std::fs::read_dir(crate::paths::app_file("product-files")).into_iter().flatten().flatten() {
        let old = x.metadata().ok().and_then(|m| m.modified().ok()).and_then(|t| t.elapsed().ok()).is_some_and(|d| d > Duration::from_secs(86_400));
        if old && !mine.contains(x.file_name().to_string_lossy().as_ref()) { let _ = std::fs::remove_file(x.path()); }
    }
}
/// 결제 **전에**: 방금 서명까지 확인한 상품의 잠긴 파일 전체를 받아 둔다. 실패하면 결제 단계로 가지 못한다(sign·send 가 다시 본다).
#[tauri::command(async)]
pub async fn product_file_keep(product_id: String) -> Result<(), String> {
    let f = SEEN.lock().map_err(|_| ERR_KEEP)?.get(&product_id).cloned().ok_or(ERR_KEEP)?;
    { let _g = hold().await?; prune_files(); }
    let dir = crate::paths::app_file("product-files");
    let _ = std::fs::create_dir_all(&dir);
    if crate::resources::free_gb_at(&dir) == Some(0) { return Err(ERR_SPACE.into()); }
    if fetch_locked(&f).await { Ok(()) } else { Err(ERR_KEEP.into()) }
}
/// 내가 산 파일(잠긴 채)이 이 컴퓨터에 있게 한다(보통은 결제 전에 받아 둔 것 그대로).
#[tauri::command(async)]
pub async fn product_file_get(order_hash: String) -> Result<Value, String> {
    let f = facts_for(&order_hash)?;
    if !fetch_locked(&f).await { return Err(ERR_FILE.into()); }
    Ok(json!({ "size": f.size, "sha256": f.sha256 }))
}
/// 받아 둔 잠긴 파일의 한 구간(조각 인증·열기는 화면 core 가 한다).
#[tauri::command(async)]
pub fn product_file_read(order_hash: String, offset: u64, length: u64) -> Result<String, String> { read_part(&facts_for(&order_hash)?, offset, length) }
/// 결제 전에 받아 둔 같은 파일의 한 구간 — 화면 core 도 전체를 스스로 맞춰 본다(held-file). 방금 서명까지 확인한 상품만.
#[tauri::command(async)]
pub fn product_file_held(product_id: String, offset: u64, length: u64) -> Result<String, String> {
    let f = SEEN.lock().map_err(|_| ERR_KEEP)?.get(&product_id).cloned().ok_or(ERR_KEEP)?;
    read_part(&f, offset, length)
}
fn read_part(f: &Facts, offset: u64, length: u64) -> Result<String, String> {
    use std::io::{Read, Seek};
    if length == 0 || length > crate::lockkey::RANGE_MAX || offset.checked_add(length).is_none_or(|e| e > f.size) { return Err(ERR_FILE.into()); }
    let mut r = std::fs::File::open(file_path(&f.sha256)).map_err(|_| ERR_FILE)?;
    r.seek(std::io::SeekFrom::Start(offset)).map_err(|_| ERR_FILE)?;
    let mut b = vec![0u8; length as usize];
    r.read_exact(&mut b).map_err(|_| ERR_FILE)?;
    Ok(crate::cert_assets::b64_encode(&b))
}

/* ── 사기 전에 보는 공개 파일(표지·맛보기 그림·미리듣기) ───────────────── */

/// 바이트가 정말 그 종류인가 — webp·jpeg·png / wav·mp3 만(SVG·HTML 은 어떤 이름이어도 거절). core `imageMimeOf`·`audioMimeOf` 와 같은 뜻.
pub fn public_mime(image: bool, b: &[u8]) -> Option<&'static str> {
    if b.len() <= 44 { return None; }
    if image {
        if b.starts_with(b"RIFF") && &b[8..12] == b"WEBP" && &b[12..15] == b"VP8" { return Some("image/webp"); }
        if b.starts_with(&[0xff, 0xd8, 0xff]) { return Some("image/jpeg"); }
        return (b.starts_with(b"\x89PNG\r\n\x1a\n") && &b[12..16] == b"IHDR").then_some("image/png");
    }
    if b.starts_with(b"RIFF") && &b[8..12] == b"WAVE" { return Some("audio/wav"); }
    let o = if b.starts_with(b"ID3") {
        if b[6..10].iter().any(|x| *x > 127) { return None; }
        10 + ((b[6] as usize) << 21 | (b[7] as usize) << 14 | (b[8] as usize) << 7 | b[9] as usize) + if b[5] & 0x10 != 0 { 10 } else { 0 }
    } else { 0 };
    let h = b.get(o..o + 3)?;
    (h[0] == 0xff && h[1] & 0xe0 == 0xe0 && h[1] & 0x18 != 0x08 && h[1] & 0x06 == 0x02 && !matches!(h[2] >> 4, 0 | 15) && h[2] & 0x0c != 0x0c).then_some("audio/mpeg")
}
/// sha256 → CIDv1-raw 글자(core `cidV1RawOf` 와 같다).
pub fn cid_v1_raw(sha: &str) -> Option<String> {
    let mut b = vec![0x01, 0x55, 0x12, 0x20];
    b.extend(hex::decode(sha).ok().filter(|h| h.len() == 32)?);
    let (mut out, mut acc, mut bits) = (String::from("b"), 0u32, 0);
    for x in b { acc = acc << 8 | x as u32; bits += 8; while bits >= 5 { out.push(b"abcdefghijklmnopqrstuvwxyz234567"[(acc >> (bits - 5) & 31) as usize] as char); bits -= 5; } acc &= (1 << bits) - 1; }
    if bits > 0 { out.push(b"abcdefghijklmnopqrstuvwxyz234567"[(acc << (5 - bits) & 31) as usize] as char); }
    Some(out)
}
/// 그림에는 주소 칸이 없다 — 잠긴 파일을 내주는 서명된 판매자 주소에서 지문 번호로 찾는다.
fn image_urls(f: &Facts, i: usize) -> Vec<String> {
    let Some(cid) = f.images.get(i).and_then(|h| cid_v1_raw(h)) else { return vec![] };
    f.urls.iter().filter_map(|u| u.split_once("/ipfs/")).map(|(host, _)| format!("{host}/ipfs/{cid}")).collect()
}
fn prune_public(dir: &std::path::Path) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    let mut l: Vec<_> = rd.flatten().filter_map(|e| { let m = e.metadata().ok()?; Some((m.modified().ok()?, m.len(), e.path())) }).collect();
    let mut sum: u64 = l.iter().map(|x| x.1).sum();
    l.sort();
    for (_, n, p) in l { if sum <= PUBLIC_KEEP { break; } if std::fs::remove_file(p).is_ok() { sum -= n; } }
}
/// 서명 문서에 지문이 적힌 공개 파일 하나. sha256·크기·실제 형식이 맞는 것만 화면에 준다.
/// 받는 곳 = 이 컴퓨터가 둔 것 → 고정 창구(`/r/<상품>/image/<n>` · `/preview`) → 문서에 서명된 판매자 주소(그림은 같은 주소의 지문 번호).
#[tauri::command(async)]
pub async fn product_public_file(product_id: String, what: String, index: Option<usize>) -> Result<Value, String> {
    if !SEEN.lock().map_err(|_| ERR_FILE)?.contains_key(&product_id) { live_facts(&product_id).await?; }
    let f = SEEN.lock().map_err(|_| ERR_FILE)?.get(&product_id).cloned().ok_or(ERR_FILE)?;
    let image = what == "image";
    let (sha, size, urls, path) = match what.as_str() {
        "image" => { let i = index.unwrap_or(0); (f.images.get(i).filter(|h| hex64(h)).cloned().ok_or(ERR_FILE)?, None, image_urls(&f, i), format!("image/{i}")) }
        "preview" => { let (h, n, u) = f.preview.clone().ok_or(ERR_FILE)?; (h, Some(n), u, "preview".to_string()) }
        _ => return Err(ERR_FILE.into()),
    };
    let good = |b: &[u8]| size.is_none_or(|n| n == b.len() as u64) && sha_hex(b) == sha && public_mime(image, b).is_some();
    let dir = crate::paths::app_file("product-public");
    let keep = dir.join(&sha);
    let max = size.unwrap_or(IMAGE_MAX);
    let mut got = std::fs::read(&keep).ok().filter(|b| good(b));
    if got.is_none() {
        if let Ok(c) = reqwest::Client::builder().timeout(Duration::from_secs(25)).redirect(reqwest::redirect::Policy::none()).build() {
            if let Ok(r) = c.get(format!("{}/r/{product_id}/{path}", crate::song_sell::share_origin())).send().await { if r.status().as_u16() == 200 { got = capped(r, max).await.filter(|b| good(b)); } }
        }
        for u in &urls {
            if got.is_some() { break; }
            if let Some(r) = pinned_get(u, None, Duration::from_secs(40)).await { if r.status().as_u16() == 200 { got = capped(r, max).await.filter(|b| good(b)); } }
        }
        if let Some(b) = &got { if std::fs::create_dir_all(&dir).is_ok() { let _ = crate::payout_guard::atomic_write(&keep, b); prune_public(&dir); } }
    }
    let b = got.ok_or(ERR_FILE)?;
    Ok(json!({ "mime": public_mime(image, &b), "data": crate::cert_assets::b64_encode(&b) }))
}

#[cfg(test)]
mod tests {
    use super::*;
    const FEE: &str = crate::arcade::ARCADE_FEE_ADDRESS;
    /// scripts/product-buy.test.mjs 가 core 로 다시 만들어 맞춰 보는 공유 자료(가짜 열쇠).
    fn fx() -> Value { serde_json::from_str(include_str!("../../scripts/fixtures/product-buy.json")).unwrap() }
    fn s(v: &Value, k: &str) -> String { v[k].as_str().unwrap().to_string() }
    fn facts() -> Facts { let f = fx(); facts_of(&f["doc"], f["productId"].as_str().unwrap()).unwrap() }
    /// 이 시험만의 앱 자료 폴더(환경 변수라 다른 파일 시험과 겹치지 않게 자물쇠를 쥔다).
    struct Home { _g: std::sync::MutexGuard<'static, ()>, old: Option<std::ffi::OsString> }
    impl Home {
        fn new() -> Self {
            let g = crate::paths::TEST_ENV.lock().unwrap_or_else(|e| e.into_inner());
            let old = std::env::var_os("PLAYX_RAVEN_HOME");
            let d = crate::paths::test_fixture_root().join(format!("buy-{:x}", rand::random::<u64>()));
            std::fs::create_dir_all(&d).unwrap();
            std::env::set_var("PLAYX_RAVEN_HOME", d);
            Home { _g: g, old }
        }
    }
    impl Drop for Home { fn drop(&mut self) { match self.old.take() { Some(v) => std::env::set_var("PLAYX_RAVEN_HOME", v), None => std::env::remove_var("PLAYX_RAVEN_HOME") } } }
    fn entry() -> Entry {
        let f = fx();
        Entry { id: s(&f, "orderHash"), product_id: s(&f, "productId"), doc_hash: s(&f, "docHash"), txid: s(&f, "txid"), hex: "00".into(), state: "signed".into(), at: 1, door: facts().door, lock_pub: s(&f, "lockPub"),
            lock_at: f["at"].as_i64().unwrap(), payer: "R".into(), inputs: vec![("ab".repeat(32), 0)], total: "1".into(), doc: f["doc"].clone(), done: false, chain: "main".into(), wallet: "w".into(), gone: false }
    }

    #[test]
    fn 원장에_없는_주문_기록은_안_샀음이_아니다() {
        let e = entry();
        let order = |id: &str, extra: Value| { let mut o = json!({ "id": id, "productId": e.product_id }); for (k, v) in extra.as_object().unwrap() { o[k] = v.clone(); } o };
        let f = fx();
        let with = |v: Vec<Value>| serde_json::to_string(&v).unwrap();
        // 요청 글까지 적힌 주문(서명됨)이 원장에 없다 → 모름(거래 번호도 요청 글에서 읽는다).
        let got = lost_orders(&with(vec![order("aa", json!({ "requestText": s(&f, "request") }))]), &[e.clone()]).unwrap();
        assert_eq!(got, vec![("aa".into(), e.product_id.clone(), s(&f, "txid"))]);
        assert_eq!(lost_orders(&with(vec![order("bb", json!({ "txid": "cc" }))]), &[]).unwrap().len(), 1);
        // 원장에 있거나, 서명 전에 멈춘 주문은 아니다. 깨진 기록은 닫힌 쪽(오류).
        assert!(lost_orders(&with(vec![order(&e.id, json!({ "requestText": "x" })), order("dd", json!({}))]), &[e.clone()]).unwrap().is_empty());
        assert!(lost_orders("{", &[]).is_err());
    }
    #[test]
    fn 같은_동전을_쓴_다른_거래만_증거가_된다() {
        let ins = vec![("ab".repeat(32), 1u32)];
        let d = |t: &str, n: u64| json!({ "vin": [{ "txid": "cd".repeat(32), "vout": 1 }, { "txid": t, "vout": n }] });
        assert!(uses_any(&d(&"ab".repeat(32), 1), &ins));
        assert!(!uses_any(&d(&"ab".repeat(32), 2), &ins) && !uses_any(&json!({}), &ins));
    }
    #[test]
    fn 서명된_문서만_사실이_된다() {
        let f = fx();
        let x = facts();
        assert_eq!(x.doc_hash, s(&f, "docHash"));
        assert_eq!((x.price, x.urls.len(), x.cid.is_some()), (300_000_000, 1, true));
        let id = s(&f, "productId");
        let edit = |g: &dyn Fn(&mut Value)| { let mut d = f["doc"].clone(); g(&mut d); facts_of(&d, &id) };
        assert!(edit(&|d| d["price"] = json!("1")).is_none(), "값을 고친 문서");
        assert!(edit(&|d| d["payTo"] = json!(FEE)).is_none(), "받는 주소를 고친 문서");
        assert!(edit(&|d| d["x"]["deliverDoor"] = json!("ab".repeat(32))).is_none(), "창구를 고친 문서");
        assert!(edit(&|d| d["lock"]["files"][0]["cipher"]["urls"] = json!(["https://evil.example/x"])).is_none(), "파일 주소를 고친 문서");
        assert!(edit(&|d| { d.as_object_mut().unwrap().remove("sig"); }).is_none());
        assert!(facts_of(&f["doc"], &"0".repeat(64)).is_none(), "다른 상품 번호");
    }

    #[test]
    fn 그림은_서명된_판매자_주소에서_지문_번호로_찾는다() {
        // scripts/product-buy.test.mjs 가 같은 값을 core cidV1RawOf 로 맞춰 본다.
        assert_eq!(cid_v1_raw(&"ab".repeat(32)).unwrap(), "bafkreiflvov2xk5lvov2xk5lvov2xk5lvov2xk5lvov2xk5lvov2xk5lvm");
        assert!(cid_v1_raw("ab").is_none());
        let mut f = facts();
        f.images = vec!["ab".repeat(32)];
        assert_eq!(image_urls(&f, 0), vec![f.urls[0].split("/ipfs/").next().unwrap().to_string() + "/ipfs/bafkreiflvov2xk5lvov2xk5lvov2xk5lvov2xk5lvov2xk5lvov2xk5lvm"]);
        assert!(image_urls(&f, 1).is_empty());
    }

    #[test]
    fn 고친_판은_첫_판과_이어지는지_모르면_사지_않는다() {
        // 다른 사람이 자기 열쇠로 「이 상품의 2판」을 서명해도 서명은 맞는다 — 번호는 문서가 스스로 적은 것뿐이다.
        let (f, sk) = (fx(), [7u8; 32]);
        let me = crate::storesign::pubkey_hex(&sk).unwrap();
        let mut d = f["doc"].clone();
        for (k, v) in [("rev", json!(1)), ("id", f["productId"].clone()), ("prev", f["docHash"].clone()), ("seller", json!(me))] { d[k] = v; }
        let d = crate::lan_cert::sign_doc("RAVENVAULT-PRODUCT-V1", &d, &me, |h| hex::decode(crate::storesign::sign_compact_hex(&sk, h).unwrap()).unwrap().try_into().map_err(|_| ())).map_err(|_| "서명").unwrap();
        assert!(crate::lan_cert::signed_by("RAVENVAULT-PRODUCT-V1", d.as_object().unwrap(), d["seller"].as_str().unwrap()), "서명은 맞다");
        assert!(facts_of(&d, &s(&f, "productId")).is_none());
    }
    #[test]
    fn 주문은_한_건씩_더하고_이미_적힌_것은_지우지_못한다() {
        let o = fx()["orders"][0].clone();
        let mut fresh = o.clone(); fresh["txid"] = Value::Null; fresh.as_object_mut().unwrap().remove("requestText");
        assert_eq!(order_merged(None, &fresh).unwrap(), fresh);
        // 옛 목록을 든 창이 거래 번호·요청 글 없는 줄을 다시 써도 있던 값이 남는다.
        let back = order_merged(Some(&o), &fresh).unwrap();
        assert_eq!((&back["txid"], &back["requestText"]), (&o["txid"], &o["requestText"]));
        let edit = |k: &str, v: Value| { let mut n = o.clone(); n[k] = v; order_merged(Some(&o), &n) };
        assert!(edit("txid", json!("ab".repeat(32))).is_none() && edit("requestText", json!("RVPQ1.x")).is_none() && edit("door", json!("ab".repeat(32))).is_none() && edit("productId", json!("ab".repeat(32))).is_none());
        assert_eq!(edit("grant", json!("RVLG1.x")).unwrap()["grant"], "RVLG1.x");
        let mut done = o.clone(); done["done"] = json!(true);
        assert_eq!(order_merged(Some(&done), &{ let mut n = o.clone(); n["done"] = json!(false); n }).unwrap()["done"], true);
        for bad in [json!({}), json!([]), { let mut n = o.clone(); n["txid"] = json!("x"); n }, { let mut n = o.clone(); n["receipt"] = json!({ "x": "a".repeat(ORDER_MAX) }); n }] { assert!(order_merged(None, &bad).is_none()); }
    }
    #[test]
    fn 돈이_나갔을_수_있는_주문은_지우지_않는다() {
        let (o, mut e) = (fx()["orders"][0].clone(), entry());
        for (st, ok) in [("signed", true), ("dead", true), ("sending", false), ("sent", false)] { e.state = st.into(); assert_eq!(order_drop_ok(&o, &[e.clone()]), ok, "{st}"); }
        assert!(!order_drop_ok(&o, &[]), "요청 글까지 있는데 원장에 없다 = 모름");
        let mut early = o.clone(); early["txid"] = Value::Null; early.as_object_mut().unwrap().remove("requestText");
        assert!(order_drop_ok(&early, &[]));
    }
    #[tokio::test]
    async fn 결제한_주문은_이백_건을_넘어도_모두_남는다() {
        let _home = Home::new();
        let base = fx()["orders"][0].clone();
        let nth = |i: usize| { let mut o = base.clone(); o["id"] = json!(format!("{i:064x}")); o };
        for i in 0..230 { product_order_put(nth(i), true).await.unwrap(); }
        let l = read_orders().unwrap();
        assert_eq!(l.len(), 230); assert_eq!(l[0], nth(0));
        // 가장 오래된 주문도 나중에 고칠 수 있다.
        let mut first = nth(0); first["grant"] = json!("RVLG1.x"); product_order_put(first, false).await.unwrap();
        assert_eq!(read_orders().unwrap()[0]["grant"], "RVLG1.x");
        assert_eq!(product_order_drop(format!("{:064x}", 3), base["txid"].as_str().map(str::to_string), None).await.unwrap_err(), ERR_KEPT);
        assert_eq!(read_orders().unwrap().len(), 230);
    }
    #[tokio::test]
    async fn 기록이_가득_차도_이미_낸_주문의_뒤_기록은_남고_새_결제만_막는다() {
        let _home = Home::new();
        let base = fx()["orders"][0].clone();
        let nth = |i: usize| { let mut o = base.clone(); o["id"] = json!(format!("{i:064x}")); o["productId"] = json!(format!("{i:064x}")); o["receipt"] = json!({ "x": "a".repeat(60_000) }); o };
        // 64MiB 바로 아래까지 채운다(한 건이 들어갈 자리가 없을 때까지).
        let one = nth(0).to_string().len() + 1;
        let list: Vec<Value> = (0..(64 * 1024 * 1024 - 2) / one).map(nth).collect();
        let paid = nth(3);
        std::fs::write(crate::paths::app_file(ORDERS), serde_json::to_vec(&list).unwrap()).unwrap();
        let mut early = base.clone(); early["id"] = json!("ef".repeat(32)); early["productId"] = json!("ef".repeat(32)); early["txid"] = Value::Null; early.as_object_mut().unwrap().remove("requestText");
        assert_eq!(product_order_claim(early.clone()).await.unwrap_err(), ERR_FULL, "새 결제는 막는다");
        assert_eq!(product_order_put(early, true).await.unwrap_err(), ERR_FULL);
        // 이미 있는 주문 여러 건에 열람 허가·완료를 더한다(상한을 넘는다).
        for i in 0..12 { let mut o = nth(i); o["grant"] = json!(format!("RVLG1.{}", "g".repeat(8000))); o["done"] = json!(true); product_order_put(o, false).await.unwrap(); }
        let l = read_orders().unwrap();
        assert!(std::fs::metadata(crate::paths::app_file(ORDERS)).unwrap().len() > 64 * 1024 * 1024);
        assert_eq!((l.len(), &l[3]["done"], &l[3]["txid"]), (list.len(), &json!(true), &paid["txid"]));
        assert!(product_order_put({ let mut o = nth(4); o["grant"] = json!("x".repeat(200_000)); o }, false).await.is_err(), "한 건이 너무 커지는 것은 막는다");
    }
    #[tokio::test]
    async fn 같은_상품에_돈이_나갔을_수_있는_주문이_있으면_새_주문을_적지_않는다() {
        let _home = Home::new();
        let (o, mut e) = (fx()["orders"][0].clone(), entry());
        let mut fresh = o.clone(); fresh["id"] = json!("ab".repeat(32)); fresh["txid"] = Value::Null; fresh.as_object_mut().unwrap().remove("requestText");
        product_order_put(o.clone(), true).await.unwrap();
        assert!(!product_order_claim(fresh.clone()).await.unwrap(), "요청 글이 있는데 원장에 없음 = 모름");
        for (st, free) in [("sent", false), ("sending", false), ("dead", true)] {
            e.state = st.into(); write_ledger(&[e.clone()]).unwrap();
            assert_eq!(product_order_claim(fresh.clone()).await.unwrap(), free, "{st}");
        }
        assert_eq!(read_orders().unwrap(), vec![fresh.clone()], "안 나간 옛 줄은 새 줄로 바뀐다");
        let mut two = fresh.clone(); two["id"] = json!("cd".repeat(32));
        assert!(product_order_claim(two).await.unwrap(), "서명 전에 멈춘 주문은 자리를 막지 않는다");
    }
    #[tokio::test]
    async fn 서명_기록은_그_주문을_적은_창만_한_번_원장의_그_거래로만_적는다() {
        let _home = Home::new();
        let e = entry();
        let mut o = fx()["orders"][0].clone(); o["txid"] = Value::Null; o["by"] = json!("me"); o.as_object_mut().unwrap().remove("requestText");
        let right = json!({ "txid": e.txid, "inputs": [format!("{}:0", "ab".repeat(32))] });
        let sign = |by: &str, v: &Value| product_order_sign(e.id.clone(), by.into(), v.clone());
        assert_eq!(product_order_put(o.clone(), false).await.unwrap_err(), ORDER_GONE, "없는 주문은 고치지 않는다");
        assert_eq!(sign("me", &right).await.unwrap_err(), ORDER_GONE, "없는 주문");
        product_order_put(o.clone(), true).await.unwrap();
        assert_eq!(sign("me", &right).await.unwrap_err(), ORDER_GONE, "원장에 서명이 없다");
        write_ledger(&[e.clone()]).unwrap();
        assert_eq!(sign("other", &right).await.unwrap_err(), ORDER_GONE, "다른 창이 적은 주문");
        assert!(sign("me", &json!({ "txid": "cd".repeat(32), "inputs": right["inputs"] })).await.is_err() && sign("me", &json!({ "txid": e.txid, "inputs": [] })).await.is_err(), "다른 거래 · 다른 동전");
        sign("me", &right).await.unwrap();
        assert_eq!(sign("me", &right).await.unwrap_err(), ORDER_GONE, "두 번은 안 된다");
        let now = read_orders().unwrap().remove(0);
        assert_eq!(now["signed"], right);
        // 서명 기록 · 적은 창은 나중 쓰기로 바꾸거나 지울 수 없다.
        assert!(order_merged(Some(&now), &{ let mut n = now.clone(); n["signed"]["txid"] = json!("cd".repeat(32)); n }).is_none() && order_merged(Some(&now), &{ let mut n = now.clone(); n["by"] = json!("x"); n }).is_none());
        assert_eq!(order_merged(Some(&now), &o).unwrap()["signed"], right);
        // 낡은 모습을 본 창은 지우지 못한다 · 원장을 잃으면 「안 샀음」이 아니라 「모름」(거래 번호는 주문이 안다).
        assert_eq!(product_order_drop(e.id.clone(), None, None).await.unwrap_err(), ORDER_GONE);
        std::fs::remove_file(ledger_path()).unwrap();
        assert_eq!(lost().unwrap(), vec![(e.id.clone(), e.product_id.clone(), e.txid.clone())]);
        assert_eq!(never_paid(&e.product_id).unwrap_err(), ERR_UNSURE);
        assert_eq!(product_order_drop(e.id.clone(), None, Some(e.txid.clone())).await.unwrap_err(), ERR_KEPT);
        // 파일 열쇠를 받으면 지난 거절은 지워진다.
        let mut r = now.clone(); r["refused"] = json!({ "code": "tx-missing", "at": 1 }); let r = order_merged(Some(&now), &r).unwrap();
        assert_eq!(order_merged(Some(&r), &now).unwrap()["refused"]["code"], "tx-missing");
        assert!(order_merged(Some(&r), &{ let mut n = now.clone(); n["grant"] = json!("RVLG1.x"); n }).unwrap().get("refused").is_none());
    }
    #[tokio::test]
    async fn 다른_앱이_같은_자료_폴더에서_처리_중이면_기다렸다가_그만둔다() {
        let _home = Home::new();
        let dir = ledger_path().parent().unwrap().to_path_buf();
        let other = crate::payout_guard::ProcessLock::take(&dir, "product-buys").unwrap();
        assert_eq!(product_order_drop("x".into(), None, None).await.unwrap_err(), ERR_BUSY);
        drop(other);
        assert!(hold().await.is_ok());
    }
    #[test]
    fn 지갑_지문은_씨앗_번호에서_나오지만_그것만으로_지갑을_가리지_않는다() {
        // 12단어 지갑은 씨앗 번호가 모두 같다 — 서명·다시 보내기는 낸 주소가 지금 지갑 것인지를 함께 본다(가짜 코인 시험이 지갑을 바꿔 확인한다).
        let me = include_str!("product_buy.rs");
        let body = |f: &str| { let a = &me[me.find(f).unwrap()..]; &a[..a.find("\n}").unwrap()] };
        assert!(body("pub async fn product_buy_sign(").contains("!mine(&p.payer).await"));
        assert!(body("async fn same_place(").contains("mine(&e.payer).await"));
        let m = |v: Value| wallet_mark(&v);
        assert_eq!(m(json!({ "hdseedid": "aa" })), m(json!({ "hdmasterkeyid": "aa" })));
        assert_ne!(m(json!({ "hdseedid": "aa" })), m(json!({ "hdseedid": "bb" })));
        assert!(m(json!({})).is_none() && !m(json!({ "hdseedid": "aa" })).unwrap().contains("aaaa"));
    }

    #[test]
    fn 이용료는_core_와_같다() {
        for row in fx()["fees"].as_array().unwrap() {
            assert_eq!(fee_of(row[0].as_str().unwrap().parse().unwrap()).to_string(), row[1].as_str().unwrap(), "{row}");
        }
    }

    #[test]
    fn 주문은_문서에서_다시_계산한_것과_글자까지_같아야_한다() {
        let (f, x) = (fx(), facts());
        let h = order_hash(&x, &f["order"], FEE).unwrap();
        assert_eq!(h, s(&f, "orderHash"));
        let e = expected(&x, &h);
        assert_eq!(e.memo_script, s(&f, "memo"));
        assert_eq!((e.seller_atoms, e.fee_atoms, e.fee_address.as_deref()), (297_000_000, 3_000_000, Some(FEE)));
        let edit = |g: &dyn Fn(&mut Value)| { let mut o = f["order"].clone(); g(&mut o); order_hash(&x, &o, FEE) };
        for (why, r) in [
            ("판매자 주소", edit(&|o| o["split"][0]["address"] = json!("RNGDRFWckcucuJ3Yurrq34MazDzMX3QjHB"))),
            ("판매자 금액", edit(&|o| o["split"][0]["atoms"] = json!("296999999"))),
            ("이용료 주소", edit(&|o| o["split"][1]["address"] = json!("RNGDRFWckcucuJ3Yurrq34MazDzMX3QjHB"))),
            ("이용료 빠짐", edit(&|o| { o["split"].as_array_mut().unwrap().pop(); })),
            ("값", edit(&|o| o["priceAtoms"] = json!("1"))),
            ("수량", edit(&|o| o["qty"] = json!(2))),
            ("다른 판", edit(&|o| o["docHash"] = json!("1".repeat(64)))),
            ("다른 상품", edit(&|o| o["productId"] = json!("1".repeat(64)))),
            ("공유 줄 끼우기", edit(&|o| o["split"].as_array_mut().unwrap().insert(1, json!({ "role": "share", "address": "RNGDRFWckcucuJ3Yurrq34MazDzMX3QjHB", "atoms": "1" })))),
            ("모르는 칸", edit(&|o| o["extra"] = json!(1))),
            ("난수 모양", edit(&|o| o["nonce"] = json!("zz"))),
        ] { assert!(r.is_none(), "{why}"); }
    }

    #[test]
    fn 열람_요청_문구는_core_와_같다() {
        let f = fx();
        assert_eq!(request_message(&s(&f, "productId"), &s(&f, "txid"), &s(&f, "lockPub"), f["at"].as_i64().unwrap()), s(&f, "message"));
    }

    #[test]
    fn 기록이_모두_있고_서로_맞을_때만_보낼_수_있다() {
        let (f, e) = (fx(), entry());
        let mut f = f;
        assert!(!records_ok(&e, &f["orders"].to_string(), Some(&s(&f, "lockPriv"))), "서명 기록이 주문에 없으면 보내지 않는다");
        f["orders"][0]["signed"] = json!({ "txid": e.txid, "inputs": refs(&e.inputs) });
        let (orders, key) = (f["orders"].to_string(), s(&f, "lockPriv"));
        assert!(records_ok(&e, &orders, Some(&key)));
        assert!(!records_ok(&e, &orders, None), "열람 개인키 없음");
        assert!(!records_ok(&e, &orders, Some(&"11".repeat(32))), "다른 열람 개인키");
        assert!(!records_ok(&e, "[]", Some(&key)) && !records_ok(&e, "x", Some(&key)), "주문 기록 없음·깨짐");
        let edit = |k: &str, v: Value| { let mut o = f["orders"].clone(); o[0][k] = v; records_ok(&e, &o.to_string(), Some(&key)) };
        assert!(!edit("requestText", Value::Null) && !edit("requestText", json!("RVPQ1.aaaaaaaaaaaaaaaaaaaaaaaa")) && !edit("lockPub", json!("ab".repeat(32))) && !edit("door", json!("ab".repeat(32))));
        let mut late = e.clone(); late.lock_at += 1; assert!(!records_ok(&late, &orders, Some(&key)), "요청 글의 시각이 원장과 다름");
        let mut other = e.clone(); other.txid = "cd".repeat(32);
        assert!(!records_ok(&other, &orders, Some(&key)), "다른 거래의 요청 글");
    }

    #[test]
    fn 원장의_상태는_보낸_적_없음과_모름을_가른다() {
        let mut e = entry();
        for (st, want, live) in [("signed", "dead", false), ("sending", "unsure", true), ("sent", "sent", true), ("dead", "dead", false)] {
            e.state = st.into();
            assert_eq!(outcome(&e)["state"], want); assert_eq!(e.live(), live);
        }
        e.state = "sent".into(); e.gone = true;
        assert_eq!(outcome(&e)["state"], "unsure", "보냈는데 노드가 잊은 거래는 다시 확인할 것으로 보인다");
        assert_eq!((outcome(&e)["totalAtoms"].as_str(), outcome(&e)["title"].is_string()), (Some("1"), true));
        assert!(serde_json::to_string(&e).unwrap().find("gone").is_none(), "디스크에는 적지 않는다");
        assert!(outcome(&e).get("hex").is_none() && !outcome(&e).to_string().contains("doc"), "거래 글은 화면에 주지 않는다");
    }

    #[test]
    fn 릴레이에는_정해진_두_가지만_묻는다() {
        let ok = |k: i64, d: &str| json!({ "kinds": [k], "authors": ["ab".repeat(32)], "#d": [d], "limit": 5 });
        assert!(door_filter_ok(&ok(31407, "rv.seller-status")) && door_filter_ok(&ok(31408, &"cd".repeat(32))));
        assert!(!door_filter_ok(&ok(31408, "x")) && !door_filter_ok(&ok(1, "rv.seller-status")) && !door_filter_ok(&json!({ "kinds": [31408] })) && !door_filter_ok(&json!([])));
        let mut f = ok(31408, &"cd".repeat(32)); f["authors"] = json!(["ab".repeat(32), "cd".repeat(32)]); assert!(!door_filter_ok(&f));
        let mut f = ok(31408, &"cd".repeat(32)); f["limit"] = json!(500); assert!(!door_filter_ok(&f));
        let mut f = ok(31408, &"cd".repeat(32)); f["since"] = json!(1); assert!(!door_filter_ok(&f));
    }

    #[test]
    fn 파일은_바깥_https_이름으로만_받는다() {
        assert!(file_url("https://seller-desk.example.org/ipfs/QmX").is_some());
        for bad in ["http://a.example.org/x", "https://127.0.0.1/x", "https://[::1]/x", "https://10.0.0.4/x", "https://localhost/x", "https://nas.local/x", "https://a.internal/x", "https://u:p@a.example.org/x", "https://a.example.org:8443/x", "https://a.example.org/x#f", "https://router/x", "file:///etc/passwd", "ftp://a.example.org/x"] {
            assert!(file_url(bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn 공개_파일은_그림과_소리만() {
        let pad = |h: &[u8]| { let mut v = h.to_vec(); v.resize(80, 0); v };
        assert_eq!(public_mime(true, &pad(b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR")), Some("image/png"));
        assert_eq!(public_mime(true, &pad(b"RIFF\0\0\0\0WEBPVP8 ")), Some("image/webp"));
        assert_eq!(public_mime(false, &pad(b"RIFF\0\0\0\0WAVE")), Some("audio/wav"));
        assert_eq!(public_mime(false, &pad(&[0xff, 0xfb, 0x90, 0])), Some("audio/mpeg"));
        for bad in [&b"<svg xmlns=\"http://www.w3.org/2000/svg\"><script>"[..], b"<!doctype html><html>", b"GIF89a", b"%PDF-1.4"] { assert!(public_mime(true, &pad(bad)).is_none() && public_mime(false, &pad(bad)).is_none()); }
        assert!(public_mime(true, &pad(b"RIFF\0\0\0\0WAVE")).is_none() && public_mime(false, &pad(b"RIFF\0\0\0\0WEBPVP8 ")).is_none());
    }

    #[tokio::test]
    async fn 준비_없이는_서명도_전송도_없다() {
        product_buy_cancel();
        assert_eq!(product_buy_sign("x".into(), "1".into(), "ab".repeat(32), now_ms() / 1000, None).await.unwrap_err(), ERR_PENDING);
        assert!(product_buy_sign("x".into(), "1".into(), "zz".into(), 0, None).await.is_err());
        assert!(product_buy_send("ab".repeat(32)).await.is_err());
        assert!(product_buy_prepare("ab".repeat(32), json!({})).await.is_err(), "체인을 모르면 만들지 않는다");
    }

    #[test]
    fn 화면은_주소나_금액_목록이나_거래_글이나_서명할_글을_넘길_수_없다() {
        let me = include_str!("product_buy.rs");
        let body = &me[..me.find("#[cfg(test)]\nmod tests").unwrap()];
        for line in body.lines().filter(|l| l.contains("pub async fn product_") || l.contains("pub fn product_")) {
            for bad in ["address", "outputs", "hex:", "message", "fee", "split"] { assert!(!line.contains(bad), "{line}"); }
        }
        assert_eq!(body.matches("arcade_money::broadcast(").count(), 1, "보내는 곳은 한 곳(게임 결제와 같은 함수)");
        assert!(!body.contains("\"sendrawtransaction\"") && !body.contains("[\"ismine\"] == true &&"), "전하기와 주소 주인 확인은 따로 만들지 않는다");
        assert_eq!(body.matches("\"signrawtransaction\"").count(), 1);
        assert_eq!(body.matches("\"signmessage\"").count(), 1);
        // 전송 전에 sending 을 먼저 적는다.
        let send = &body[body.find("pub async fn product_buy_send").unwrap()..];
        let send = &send[..send.find("\n}\n").unwrap()];
        for must in ["APPROVED", "same_place", "request_signed", "still_unlocked"] { assert!(send.find(must).unwrap() < send.find("\"sending\"").unwrap(), "{must}"); }
        let cast = &body[body.find("async fn broadcast").unwrap()..];
        assert!(cast.find("still_unlocked").unwrap() < cast.find("arcade_money::broadcast(").unwrap(), "잠금 차례는 방송 바로 앞에서");
        // 노드의 거절을 「안 나감」으로 읽는 것은 처음 전할 때뿐 — 다시 전할 때의 거절은 증거가 아니다.
        assert!(cast.contains("Sent::Refused if first =>") && send.contains("broadcast(e, epoch, true)"));
        let again = &body[body.find("pub async fn product_buy_resend").unwrap()..];
        assert!(again.contains("broadcast(e, epoch, false)"));
        assert!(again.find("same_place").unwrap() < again.find("broadcast(").unwrap());
        assert!(!body.contains("fn product_orders_write"), "목록을 통째로 덮어쓰는 명령은 없다");
        assert!(send.find("records_ok").unwrap() < send.find("\"sending\"").unwrap() && send.find("\"sending\"").unwrap() < send.find("broadcast(").unwrap());
        // 준비 단계에는 서명·전송·잠금 풀기가 없다.
        let prep = &body[body.find("pub async fn product_buy_prepare").unwrap()..body.find("pub fn product_buy_cancel").unwrap()];
        for bad in ["signraw", "sendraw", "with_unlocked", "walletpassphrase"] { assert!(!prep.contains(bad), "{bad}"); }
        // 라비·MCP 도구가 아니다.
        for src in [include_str!("ravi_agent.rs"), include_str!("mcp_local.rs"), include_str!("server.rs"), include_str!("wallet_link.rs")] { assert!(!src.contains("product_buy"), "다른 문에서 부르지 않는다"); }
    }
}
