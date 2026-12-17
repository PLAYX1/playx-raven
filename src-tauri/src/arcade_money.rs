//! 오락실 돈 — 한 판 넣기와 게임 안 물건 사기가 함께 쓰는 하나뿐인 보내는 길. (2026-12-17 검토 반영)
//!
//! 장터 구매(`market.rs` 준비 → 보내기)와 같은 방식이다. 새 암호·새 이용료 산식 없음.
//!
//! ① **준비**(`quote`): 서명된 게임 문서에서만 값·받는 곳을 꺼내 만든 계산서(`Bill`)로 노드가 거래를 채운다(서명·보내기 없음).
//!    그래서 네트워크 수수료가 어림이 아니라 **그 거래의 정확한 값**이다. 화면은 이 계산서를 사람에게 보여 준다.
//! ② **승인**(`pay`): 사람이 누르면 준비 번호(token) 하나로만 보낸다 — 값·주소를 화면에서 다시 받지 않는다.
//!    번호는 한 번 쓰면 사라지고, 같은 물건을 다시 준비하면 앞 번호는 무효, 10분이 지나거나 앱이 한 번이라도 잠기거나 지갑이 바뀌어도 무효.
//! ③ 서명한 거래를 **보내기 전에** 거래 번호와 함께 기록(`.pending`)한다. 앱 잠금은 기록 직전·보내기 직전에 다시 본다.
//!
//! 🔴 두 번 나가지 않는 까닭: 결과를 모르면 「안 나갔다」고 추측하지 않는다. 다시 낼 때는 **기록해 둔 바로 그 거래**를 다시 전한다.
//!    같은 거래는 몇 번을 전해도 장부에 한 번만 적힌다(노드: 대기 중이면 같은 번호, 적혔으면 -27).
//!    기록을 「안 나감」으로 닫는 것은 노드가 첫 전달을 또렷이 거절했을 때, 그 거래가 쓰려던 동전을 **다른 거래가 60번 확인되도록 써 버렸을 때**뿐이다.
//!    날짜가 지났다는 이유로는 닫지 않는다(버려진 거래도 서명이 살아 있으면 되살아날 수 있다).
//! 🔴 다시 전하기 전에 서명본을 풀어 거래 번호·받는 곳·이용료·거스름·네트워크 수수료·지갑이 기록한 계산서와 같은지 본다(`verify`).
//!    다른 지갑에서 낸 것이면 전하지 않는다 — 그 지갑을 열라고 말한다.
//! 🔴 낸 한 판은 거래마다 기록 하나(`Play` — 판 번호 고정 · 몇 번 건넸나 · 게임이 받았나)로 남는다. 받은 기록은 지우지 않으므로 같은 거래로 판이 다시 생기지 않는다.
//! 앞으로의 기록은 거래 번호로 찾는다. 거래 목록을 훑는 것은 예전 판이 남긴, 번호 없는 기록뿐이다(끝까지 넘겨 본다).
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime};

use crate::arcade::{atoms_json, split_price};
use crate::payout_guard as guard;
use crate::raven::{call_rpc, call_rpc_detailed, call_rpc_quick, QUICK_MS, SENT_UNKNOWN};

const UNSURE_SAY: &str = "전달됐는지 확인하지 못했어요. 다시 내지 말고 지갑의 거래 내역을 먼저 확인해 주세요.";
const NO_FUNDS: &str = "RVN 잔액이 모자라요. 네트워크 수수료까지 함께 있어야 해요. RVN은 나가지 않았어요.";
const NOT_SENT: &str = "노드가 이 결제를 받지 않았어요. RVN은 나가지 않았어요.";
const EXPIRED: &str = "확인한 지 오래됐거나 이미 쓴 결제예요. 다시 눌러 주세요. RVN은 나가지 않았어요.";
const WALLET_CHANGED: &str = "지갑이 바뀌어 보내지 않았어요. 다시 눌러 주세요.";
const NOT_BUILT: &str = "거래를 만들지 못했어요. RVN은 나가지 않았어요.";
pub(crate) const LOCKED: &str = "앱이 잠겨 있습니다.";

const TOKEN_TTL: Duration = Duration::from_secs(600);
/// 장터 구매(market.rs)와 같은 상한 — 이보다 크면 만들지 않는다.
const MAX_NETWORK_FEE: u64 = 100_000_000;
/// 다른 거래가 이만큼 확인됐으면 밀려난 거래는 살아나지 못한다.
const DEAD_DEPTH: i64 = 60;
/// 거래 번호도 없는 예전 기록을 사람에게 물어보기까지(저절로 닫지 않는다).
const ASK_AFTER: Duration = Duration::from_secs(14 * 86_400);

fn now_secs() -> u64 { SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0) }
pub(crate) fn sha_hex(b: &[u8]) -> String { hex::encode(Sha256::digest(b)) }
fn hash32(s: &str) -> String { sha_hex(s.as_bytes())[..32].to_string() }
fn txid_ok(t: &str) -> bool { t.len() == 64 && t.bytes().all(|c| c.is_ascii_hexdigit()) }
pub(crate) fn dir() -> PathBuf { crate::paths::app_file("payouts") }

/// 우리 몫 주소 — 코드 고정. (regtest 시험 빌드만 가짜 사슬 주소로 바꾼다 — 기본 빌드에는 그 길이 없다.)
pub(crate) fn fee_address() -> String {
    #[cfg(feature = "regtest-harness")]
    { return crate::shop::fee_config().1; }
    #[cfg(not(feature = "regtest-harness"))]
    crate::arcade::ARCADE_FEE_ADDRESS.to_string()
}

// ── 노드에게 묻는 사실 ───────────────────────────────────────────────────

/// 이 주소가 지금 열린 지갑 것인가.
/// 🔴 「그때 그 지갑인가」는 이것으로만 본다: 서명할 때 그 거래에 쓴 **내 주소**(거스름, 없으면 들어간 동전의 주소)를 함께 적어 두고, 지금 지갑이 그 주소의 주인인지 묻는다.
///    `getwalletinfo` 의 hdseedid 는 쓰지 않는다 — 이 노드의 12단어 지갑은 모두 같은 값(빈 열쇠의 해시)을 준다(12-17 regtest 실측).
/// 🔴 게임 결제 · 결제 QR · 장터 상품 구매(product_buy)가 함께 쓴다. 보기만 하는 주소는 내 것이 아니다.
pub(crate) async fn mine(a: &str) -> Result<bool, String> { let v = call_rpc("validateaddress", json!([a])).await?; Ok(v["ismine"] == true && v["iswatchonly"] != true) }
/// 노드가 장부 끝까지 따라왔고 지갑을 다시 훑는 중이 아니다. (이 노드 판에는 initialblockdownload 칸이 없을 수 있다 — 있을 때만 본다.)
pub(crate) async fn synced() -> bool {
    if crate::words_restore::rescanning() { return false; }
    let Ok(c) = call_rpc("getblockchaininfo", json!([])).await else { return false };
    c["initialblockdownload"] != true && c["blocks"].as_u64().zip(c["headers"].as_u64()).is_some_and(|(b, h)| b > 0 && h <= b + 2)
}
const PAGE: usize = 500;
const PAGES_MAX: usize = 200;
/// 지갑의 모든 거래 줄. 끝(꽉 차지 않은 쪽)까지 넘겨 본다. 한 쪽이라도 못 읽거나 너무 많으면 None(빠짐없다고 말하지 않는다).
pub(crate) async fn all_rows() -> Option<Vec<Value>> {
    let mut out = Vec::new();
    for page in 0..PAGES_MAX {
        let v = call_rpc("listtransactions", json!(["*", PAGE, page * PAGE, true])).await.ok()?;
        let l = v.as_array()?;
        out.extend(l.iter().cloned());
        if l.len() < PAGE { return Some(out); }
    }
    None
}

#[derive(Debug, PartialEq, Clone, Copy)]
pub(crate) enum Tx {
    Alive,
    /// 다른 거래에 밀려 다시 살아날 수 없다.
    Dead,
    /// 밀려나는 중(아직 확정 아님).
    Shaky,
    Abandoned,
    /// 이 지갑에 없다(-5) — 안 나갔다는 뜻이 아니다.
    NotHere,
    Unknown,
}
pub(crate) fn tx_state(r: Result<&Value, Option<i64>>) -> Tx {
    match r {
        Ok(v) => match v["confirmations"].as_i64() {
            Some(c) if c <= -DEAD_DEPTH => Tx::Dead,
            Some(c) if c < 0 => Tx::Shaky,
            Some(c) if c > 0 => Tx::Alive,
            Some(_) if v["details"].as_array().is_some_and(|d| d.iter().any(|x| x["abandoned"] == true)) => Tx::Abandoned,
            Some(_) => Tx::Alive,
            None => Tx::Unknown,
        },
        Err(Some(-5)) => Tx::NotHere,
        Err(_) => Tx::Unknown,
    }
}
async fn look(txid: &str) -> Tx {
    let r = call_rpc_quick("gettransaction", json!([txid]), QUICK_MS).await;
    tx_state(r.as_ref().map_err(|e| e.code))
}

// ── 계산서 ───────────────────────────────────────────────────────────────

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Bill {
    /// "play"(한 판) · "item"(한 번 사면 계속).
    pub kind: String,
    /// 판매자 주소/게임 id — 게임을 고쳐 올려도 같다.
    pub key: String,
    pub item: String,
    pub title: String,
    pub doc: String,
    pub pay_to: String,
    pub price: u64,
}
impl Bill {
    fn is_play(&self) -> bool { self.kind == "play" }
    pub(crate) fn lane(&self) -> String { if self.is_play() { play_lane(&self.key) } else { item_lane(&self.key, &self.item) } }
}
/// 게임마다 칸 하나 — 한 게임의 모르는 결제가 다른 게임을 막지 않는다.
pub(crate) fn play_lane(key: &str) -> String { format!("arcplay-{}", hash32(key)) }
pub(crate) fn item_lane(key: &str, item: &str) -> String { format!("arcitem-{}", hash32(&format!("{key}\n{item}"))) }

/// 보내기 전에 남기는 기록(`.pending` 과 영수증의 내용). 서명한 거래가 통째로 들어 있다.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Kept { v: u8, bill: Bill, seller: u64, fee: u64, fee_to: String, net: u64, wallet: String, txid: String, hex: String }
impl Kept {
    /// 나눈 값이 지금 규칙과 같을 때만(기록이 망가졌거나 바뀌었으면 None).
    fn cut(&self) -> Option<Signed> {
        if split_price(self.bill.price).ok()? != (self.seller, self.fee) || self.fee_to != fee_address() { return None; }
        Some(Signed { outs: vec![(self.bill.pay_to.clone(), self.seller), (self.fee_to.clone(), self.fee)], net: self.net, wallet: self.wallet.clone(), txid: self.txid.clone(), hex: self.hex.clone() })
    }
}

/// 서명까지 끝난 거래 하나와 그 계산(오락실 · 결제 QR 이 함께 쓴다).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
/// `wallet` = 그 거래에 쓴 내 주소 하나(어느 지갑에서 냈나).
pub(crate) struct Signed { pub outs: Vec<(String, u64)>, pub net: u64, pub wallet: String, pub txid: String, pub hex: String }

fn sats(v: &Value) -> Option<u64> { v.as_f64().filter(|v| v.is_finite() && *v >= 0.0).map(|v| (v * 1e8).round() as u64) }
/// 거래의 받는 곳이 계산서와 정확히 같은가: 적힌 곳마다 한 줄씩 · 거스름은 있으면 한 줄(그 주소를 돌려준다 — 내 것인지는 부르는 쪽이 본다).
fn check_outputs(decoded: &Value, outs: &[(String, u64)]) -> Result<Option<String>, String> {
    let bad = || NOT_BUILT.to_string();
    let (mut left, mut change) = (outs.to_vec(), None);
    for o in decoded["vout"].as_array().ok_or_else(bad)? {
        let k = &o["scriptPubKey"];
        let atoms = sats(&o["value"]).ok_or_else(bad)?;
        let a = k["addresses"].as_array().filter(|l| l.len() == 1).and_then(|l| l[0].as_str()).ok_or_else(bad)?;
        if !k["asset"].is_null() || !matches!(k["type"].as_str(), Some("pubkeyhash") | Some("scripthash")) { return Err(bad()); }
        if let Some(i) = left.iter().position(|(x, n)| x == a && *n == atoms) { left.remove(i); } else if change.is_none() { change = Some(a.to_string()); } else { return Err(bad()); }
    }
    if left.is_empty() { Ok(change) } else { Err(bad()) }
}

/// 노드가 동전을 골라 거래를 채운다(서명·보내기 없음) → (거래, 정확한 네트워크 수수료, 그 거래에 쓴 내 주소 하나).
pub(crate) async fn fund(outs: &[(String, u64)]) -> Result<(String, u64, String), String> {
    let map: serde_json::Map<String, Value> = outs.iter().map(|(a, n)| (a.clone(), atoms_json(*n))).collect();
    if map.len() != outs.len() { return Err(NOT_BUILT.into()); }
    let raw = call_rpc("createrawtransaction", json!([[], Value::Object(map)])).await?;
    let funded = call_rpc_detailed("fundrawtransaction", json!([raw, { "lockUnspents": false }])).await
        .map_err(|f| if no_funds(f.code, &f.message) { NO_FUNDS.to_string() } else { NOT_BUILT.to_string() })?;
    let hex = funded["hex"].as_str().ok_or(NOT_BUILT)?.to_string();
    let net = sats(&funded["fee"]).ok_or(NOT_BUILT)?;
    if net > MAX_NETWORK_FEE { return Err("네트워크 수수료가 이상하게 커서 만들지 않았어요.".into()); }
    let d = call_rpc("decoderawtransaction", json!([hex])).await?;
    let own = match check_outputs(&d, outs)? { Some(a) => a, None => coin_of(&d["vin"][0]).await.map(|c| c.0).ok_or(NOT_BUILT)? };
    if !mine(&own).await? { return Err(NOT_BUILT.into()); }
    Ok((hex, net, own))
}
/// 들어간 동전 하나의 (주소, 값) — 내 지갑이 아는 거래에서만.
async fn coin_of(vin: &Value) -> Option<(String, u64)> {
    let prev = call_rpc("gettransaction", json!([vin["txid"].as_str()?])).await.ok()?;
    let p = call_rpc("decoderawtransaction", json!([prev["hex"].as_str()?])).await.ok()?;
    let n = vin["vout"].as_u64()?;
    let o = p["vout"].as_array()?.iter().find(|o| o["n"].as_u64() == Some(n))?.clone();
    Some((o["scriptPubKey"]["addresses"][0].as_str()?.to_string(), sats(&o["value"])?))
}
/// 채운 거래에 서명한다(보내지 않는다). 지갑이 열려 있을 때만.
pub(crate) async fn sign(unsigned: &str, outs: &[(String, u64)], net: u64, wallet: String) -> Result<Signed, String> {
    let s = call_rpc("signrawtransaction", json!([unsigned])).await.map_err(|_| NOT_BUILT.to_string())?;
    let hex = s["hex"].as_str().filter(|_| s["complete"] == true).ok_or(NOT_BUILT)?.to_string();
    let d = call_rpc("decoderawtransaction", json!([hex])).await.map_err(|_| NOT_BUILT)?;
    check_outputs(&d, outs)?;
    let txid = d["txid"].as_str().filter(|t| txid_ok(t)).ok_or(NOT_BUILT)?.to_string();
    Ok(Signed { outs: outs.to_vec(), net, wallet, txid, hex })
}
/// 🔴 다시 전하기 바로 앞의 대조 — 기록한 서명본을 지금 다시 풀어 본다: 거래 번호 · 받는 곳과 값 · 거스름은 내 지갑 · 네트워크 수수료 = 들어간 동전 − 나간 것.
/// 하나라도 읽지 못하거나 다르면 거짓(전하지 않는다).
pub(crate) async fn verify(c: &Signed) -> bool {
    async fn inner(c: &Signed) -> Option<bool> {
        let d = call_rpc("decoderawtransaction", json!([c.hex])).await.ok()?;
        if d["txid"].as_str()? != c.txid || c.net > MAX_NETWORK_FEE { return Some(false); }
        if let Some(a) = check_outputs(&d, &c.outs).ok()? { if !mine(&a).await.ok()? { return Some(false); } }
        let (mut all_in, mut out) = (0u64, 0u64);
        for o in d["vout"].as_array()? { out = out.checked_add(sats(&o["value"])?)?; }
        for i in d["vin"].as_array()? { all_in = all_in.checked_add(coin_of(i).await?.1)?; }
        Some(all_in.checked_sub(out)? == c.net)
    }
    inner(c).await.unwrap_or(false)
}

/// 기록해 둔 서명본이 지금 어떻게 됐나(사실로만).
#[derive(Debug, PartialEq)]
pub(crate) enum Fate {
    Alive,
    /// 다른 거래가 그 동전을 써서 60번 넘게 확인됐다 — 영영 나갈 수 없다.
    Dead,
    /// 아직 장부에 없고, 같은 지갑이고, 내용도 맞다 — 같은 거래를 다시 전하면 된다.
    Resend,
    /// 다른 지갑에서 낸 것.
    OtherWallet,
    Unsure,
}
pub(crate) async fn fate(c: &Signed, age: Duration) -> Fate {
    match look(&c.txid).await {
        Tx::Alive => return Fate::Alive,
        Tx::Dead => return Fate::Dead,
        Tx::Shaky | Tx::Unknown => return Fate::Unsure,
        Tx::NotHere | Tx::Abandoned => {}
    }
    if displaced(&c.txid, &c.hex, now_secs().saturating_sub(age.as_secs())).await { return Fate::Dead; }
    // 어느 지갑에서 냈는지 적혀 있지 않거나 노드가 답을 못 하면 다시 전하지 않는다.
    if c.wallet.is_empty() { return Fate::Unsure; }
    match mine(&c.wallet).await { Ok(false) => Fate::OtherWallet, Ok(true) if verify(c).await => Fate::Resend, _ => Fate::Unsure }
}

/// 이 거래가 쓰려던 동전을 **내 지갑의 다른 거래**가 먼저 썼고 그것이 60번 넘게 확인됐다(사실로 확인한 것만 참 · 못 읽으면 거짓).
async fn displaced(txid: &str, hex: &str, born: u64) -> bool {
    async fn inputs(hex: &str) -> Option<Vec<(String, u64)>> {
        let d = call_rpc("decoderawtransaction", json!([hex])).await.ok()?;
        d["vin"].as_array()?.iter().map(|i| Some((i["txid"].as_str()?.to_string(), i["vout"].as_u64()?))).collect()
    }
    let Some(mine) = inputs(hex).await else { return false };
    let Some(rows) = all_rows().await else { return false };
    let mut seen = HashSet::new();
    for r in rows.iter().filter(|r| r["category"] == "send" && r["confirmations"].as_i64().unwrap_or(0) >= DEAD_DEPTH && r["time"].as_u64().unwrap_or(0) + 7200 >= born) {
        let Some(t) = r["txid"].as_str().filter(|t| *t != txid && seen.insert(t.to_string())) else { continue };
        let Ok(v) = call_rpc("gettransaction", json!([t])).await else { return false };
        let Some(hex) = v["hex"].as_str() else { return false };
        if inputs(hex).await.is_some_and(|l| l.iter().any(|i| mine.contains(i))) { return true; }
    }
    false
}

// ── 낸 한 판 ─────────────────────────────────────────────────────────────
//
// 규칙(2026-12-17 검토 확정):
//  · 거래 하나 = 판 번호(playId) 하나. 처음 적을 때 정해지고, 몇 번을 다시 건네도 같은 번호다.
//  · 게임이 받았다는 증거는 셋뿐: 게임의 'got' · 그 판의 끝('over') · 같은 게임 창이 다음 판을 물음('next' — 'got' 을 모르는 예전 게임). 시간은 증거가 아니다.
//  · 증거 없이 닫혔으면 다음에 같은 번호로 다시 건넨다. 횟수는 화면이 게임에 **실제로 보낸 뒤에만** 센다(`sent`) — 창이 닫혀 보내지 못한 것은 세지 않는다.
//  · 'got' 을 보낸 적이 없는 게임에 두 번 건네고도 증거가 없으면 저절로 쓴 것으로 치지 않고 **사람에게 묻는다**(`Ticket::Ask`):
//    「받았어요」면 받은 것으로 적고('said'), 「이 판 다시 열기」면 같은 번호로 또 준다(그다음에도 다시 묻는다).
//  · 받은 기록(got)은 지우지 않는다 — 그래서 남은 `.pending` 을 나중에 닫아도 이미 한 판이 되살아나지 않는다.

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Play { v: u8, key: String, txid: String, play_id: String, gives: u32, got: bool }
const OLD_GAME_GIVES: u32 = 2;
fn play_path(d: &Path, key: &str, txid: &str) -> PathBuf { d.join(format!("arcade-play-{}-{txid}.json", hash32(key))) }
/// 이 게임이 'got' 을 보낸 적이 있다(받았다고 말할 줄 안다).
fn speaks_path(d: &Path, key: &str) -> PathBuf { d.join(format!("arcade-got-{}", hash32(key))) }
/// 받았다는 것을 파일에 적지 못했어도 이번에 켜 둔 동안은 다시 주지 않는다.
static USED: Mutex<Option<HashSet<String>>> = Mutex::new(None);
fn used(txid: &str) -> bool { USED.lock().map(|g| g.as_ref().is_some_and(|s| s.contains(txid))).unwrap_or(true) }

/// Ok(None) = 없음. 있는데 읽지 못하면 Err(없다고 하지 않는다).
fn read_play(p: &Path) -> Result<Option<Play>, ()> {
    match std::fs::read(p) {
        Ok(b) => serde_json::from_slice::<Play>(&b).ok().filter(|x| txid_ok(&x.txid) && x.play_id.len() == 32).map(Some).ok_or(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err(()),
    }
}
fn write_play(d: &Path, p: &Play) -> bool { serde_json::to_vec(p).is_ok_and(|b| guard::atomic_write(&play_path(d, &p.key, &p.txid), &b).is_ok()) }
/// 낸 한 판을 적는다. 이미 적혀 있으면(받은 것 포함) 그대로 둔다 — 같은 거래로 판이 둘 생기지 않는다.
fn open_play(d: &Path, key: &str, txid: &str) -> bool {
    use rand::RngCore;
    match read_play(&play_path(d, key, txid)) {
        Ok(Some(_)) => return true,
        Err(()) => return false,
        Ok(None) => {}
    }
    let mut b = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut b);
    write_play(d, &Play { v: 1, key: key.into(), txid: txid.into(), play_id: hex::encode(b), gives: 0, got: false })
}
fn plays(d: &Path, key: &str) -> Result<Vec<Play>, ()> {
    let rd = match std::fs::read_dir(d) { Ok(r) => r, Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]), Err(_) => return Err(()) };
    let head = format!("arcade-play-{}-", hash32(key));
    let mut out = vec![];
    for e in rd {
        let e = e.map_err(|_| ())?;
        let n = e.file_name().to_string_lossy().into_owned();
        if n.starts_with(&head) && n.ends_with(".json") { out.push(read_play(&e.path())?.ok_or(())?); }
    }
    out.sort_by(|a, b| a.txid.cmp(&b.txid));
    Ok(out)
}
fn spent_up(d: &Path, p: &Play) -> bool { p.gives >= OLD_GAME_GIVES && !speaks_path(d, &p.key).exists() }
/// 판 기록을 읽고 고쳐 쓰는 동안 하나씩만 — 「보냈다」와 「받았다」가 겹쳐 서로를 지우지 않게.
static PLAY_EDIT: Mutex<()> = Mutex::new(());
#[derive(Debug, PartialEq)]
enum Ticket {
    /// 묻지 않고 건넬 판.
    Give(String),
    /// 두 번 건넸는데 받았다는 말이 없다 — 사람에게 묻는다.
    Ask(String),
    None,
}
/// 아직 게임이 받지 않은 낸 한 판. 읽기만 한다 — 증거 없이 쓴 것으로 바꾸지 않는다.
fn ticket_of(d: &Path, key: &str) -> Result<Ticket, ()> {
    let mut ask = Ticket::None;
    for p in plays(d, key)? {
        if p.got || used(&p.txid) { continue; }
        if !spent_up(d, &p) { return Ok(Ticket::Give(p.txid)); }
        if ask == Ticket::None { ask = Ticket::Ask(p.txid); }
    }
    Ok(ask)
}
/// 이 거래의 판 번호(늘 같은 번호). 읽기만 한다 — 건넨 횟수는 실제로 보낸 뒤 `sent` 가 센다.
pub(crate) fn give(d: &Path, key: &str, txid: &str) -> Result<String, String> {
    const NO: &str = "낸 한 판을 확인하지 못했어요. 낸 기록은 남아 있어요. 잠시 뒤 다시 눌러 주세요.";
    if !txid_ok(txid) { return Err(NO.into()); }
    read_play(&play_path(d, key, txid)).ok().flatten().filter(|p| !p.got && !used(txid)).map(|p| p.play_id).ok_or_else(|| NO.into())
}
/// 화면이 그 판을 게임 창에 실제로 보냈다 — 이때만 한 번으로 센다. 적지 못하면 오류(부르는 쪽이 다시 한다).
pub(crate) fn sent(d: &Path, key: &str, txid: &str) -> Result<(), String> {
    const NO: &str = "게임에 보낸 한 판을 적지 못했어요.";
    if !txid_ok(txid) { return Err(NO.into()); }
    let _one = PLAY_EDIT.lock().map_err(|_| NO)?;
    let mut p = read_play(&play_path(d, key, txid)).ok().flatten().ok_or(NO)?;
    p.gives = p.gives.saturating_add(1);
    if write_play(d, &p) { Ok(()) } else { Err(NO.into()) }
}
/// 게임이 그 판을 받았다(`how` = got · over · next · said = 사람이 「받았어요」를 눌렀다). 적지 못하면 오류 — 부르는 쪽이 다시 한다.
pub(crate) fn ack(d: &Path, key: &str, txid: &str, how: &str) -> Result<(), String> {
    const NO: &str = "게임이 받은 한 판을 적지 못했어요.";
    if !txid_ok(txid) || !matches!(how, "got" | "over" | "next" | "said") { return Err(NO.into()); }
    let _one = PLAY_EDIT.lock().map_err(|_| NO)?;
    let Some(mut p) = read_play(&play_path(d, key, txid)).map_err(|_| NO)? else { return Ok(()) };
    if let Ok(mut g) = USED.lock() { g.get_or_insert_with(HashSet::new).insert(txid.into()); }
    if !p.got { p.got = true; if !write_play(d, &p) { return Err(NO.into()); } }
    if how == "got" && !speaks_path(d, key).exists() { guard::atomic_write(&speaks_path(d, key), b"1").map_err(|_| NO)?; }
    Ok(())
}

// ── 가졌나(물건) ─────────────────────────────────────────────────────────

pub(crate) enum Held {
    Yes(String),
    No,
    /// 영수증은 있는데 거래가 장부에 없다 — 같은 거래를 다시 전할 수 있다(새로 팔지 않는다).
    Again(Box<(String, Vec<u8>, Kept)>),
    /// 영수증은 있는데 확인하지 못했다 — 열어 주지도, 다시 팔지도 않는다.
    Unsure(Option<String>),
}
struct Receipt { id: String, txid: String, age: Duration, intent: Vec<u8> }
/// 이 칸의 영수증들. 하나라도 읽지 못하면 Err.
fn receipts(d: &Path, lane: &str) -> Result<Vec<Receipt>, ()> {
    let rd = match std::fs::read_dir(d) { Ok(r) => r, Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]), Err(_) => return Err(()) };
    let mut out = vec![];
    for e in rd {
        let e = e.map_err(|_| ())?;
        let name = e.file_name().to_string_lossy().into_owned();
        let Some(id) = name.strip_prefix(&format!("{lane}-")).and_then(|n| n.strip_suffix(".done")) else { continue };
        let txid = guard::receipt_any(d, lane, id).map_err(|_| ())?.ok_or(())?;
        let intent = std::fs::read(e.path()).map_err(|_| ())?.split_off(65);
        let age = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).unwrap_or_default();
        out.push(Receipt { id: id.into(), txid, age, intent });
    }
    Ok(out)
}
/// 🔴 전제: 영수증(`.done`)은 노드가 「받았다」고 답했거나 지갑에서 그 거래를 본 **뒤에만** 쓴다(`close_paid` 하나 — 시험으로 고정).
/// 그래서 ① 노드가 답을 못 하거나 ② 다른 지갑을 열어 두어 찾을 수 없을 때는 영수증을 믿고 연다.
pub(crate) async fn held(d: &Path, lane: &str) -> Held {
    let Ok(list) = receipts(d, lane) else { return Held::Unsure(None) };
    let mut unsure = None;
    for r in list {
        match look(&r.txid).await {
            Tx::Alive | Tx::Unknown => return Held::Yes(r.txid),
            Tx::Dead => continue,
            Tx::Abandoned | Tx::Shaky | Tx::NotHere => {}
        }
        // 예전 판의 영수증(서명본·지갑이 없다)은 확인할 길이 없다.
        if let Some((k, c)) = serde_json::from_slice::<Kept>(&r.intent).ok().filter(|k| k.txid == r.txid).and_then(|k| k.cut().map(|c| (k, c))) {
            match fate(&c, r.age).await {
                Fate::Alive | Fate::OtherWallet => return Held::Yes(r.txid),
                Fate::Dead => continue,
                Fate::Resend => { if !matches!(unsure, Some(Held::Again(_))) { unsure = Some(Held::Again(Box::new((r.id, r.intent, k)))); } continue; }
                Fate::Unsure => {}
            }
        }
        if unsure.is_none() { unsure = Some(Held::Unsure(Some(r.txid))); }
    }
    unsure.unwrap_or(Held::No)
}

// ── 결과를 모르던 결제 ───────────────────────────────────────────────────

enum Left {
    Clear,
    Paid,
    /// 서명까지 했는데 장부에 없는 거래 — 같은 거래를 다시 전하면 된다.
    Resume(Box<(String, Vec<u8>, Kept)>),
    Other(String),
    Unsure(Option<String>),
    /// 예전 기록이 있는데 어느 게임의 것인지 모른다 — 막지 않고 확인 창에서 말한다.
    Maybe,
    /// 거래 번호 없는 예전 기록을 빠짐없이 찾아도 없고 14일이 지났다 — 닫을지는 사람이 정한다.
    Lost,
}
static FLYING: Mutex<Option<HashSet<String>>> = Mutex::new(None);
pub(crate) struct Flight(String);
impl Flight { pub(crate) fn take(lane: &str) -> Option<Self> { let mut g = FLYING.lock().ok()?; g.get_or_insert_with(HashSet::new).insert(lane.into()).then(|| Flight(lane.into())) } }
impl Drop for Flight { fn drop(&mut self) { if let Ok(mut g) = FLYING.lock() { if let Some(s) = g.as_mut() { s.remove(&self.0); } } } }
pub(crate) fn flying(lane: &str) -> bool { FLYING.lock().map(|g| g.as_ref().is_some_and(|s| s.contains(lane))).unwrap_or(true) }

/// 나갔다고 적는다: 한 판이면 판 기록 먼저, 그다음 영수증(중간에 꺼져도 다시 하면 된다). 거짓 = 다 적지 못했다(기록이 남는다).
fn close_paid(d: &Path, lane: &str, id: &str, intent: &[u8], k: &Kept) -> bool {
    if k.bill.is_play() && !open_play(d, &k.bill.key, &k.txid) { return false; }
    // 영수증이 이미 있고 남은 기록이 없으면 더 적을 것이 없다.
    if !d.join(format!("{lane}.pending")).exists() { return matches!(guard::receipt_any(d, lane, id), Ok(Some(t)) if t == k.txid); }
    guard::settle_pending(d, lane, id, intent, Some(&k.txid)).is_ok()
}
async fn settle(d: &Path, lane: &str) -> Left {
    if !d.join(format!("{lane}.pending")).exists() { return Left::Clear; }
    if flying(lane) { return Left::Unsure(None); }
    let Some((id, intent, age)) = pending_of(d, lane) else { return Left::Unsure(None) };
    let Ok(k) = serde_json::from_slice::<Kept>(&intent) else { return old_record(d, lane, &id, &intent, age, None).await };
    let paid = || if close_paid(d, lane, &id, &intent, &k) { Left::Paid } else { Left::Unsure(Some(k.txid.clone())) };
    if matches!(guard::receipt_any(d, lane, &id), Ok(Some(t)) if t == k.txid) { return paid(); }
    let Some(c) = k.cut() else { return Left::Unsure(Some(k.txid)) };
    match fate(&c, age).await {
        Fate::Alive => paid(),
        Fate::Dead => if guard::settle_pending(d, lane, &id, &intent, None).is_ok() { Left::Clear } else { Left::Unsure(Some(k.txid)) },
        Fate::Resend => Left::Resume(Box::new((id, intent, k))),
        Fate::OtherWallet => Left::Other(k.txid),
        Fate::Unsure => Left::Unsure(Some(k.txid)),
    }
}
fn pending_of(d: &Path, lane: &str) -> Option<(String, Vec<u8>, Duration)> {
    let (bytes, age) = guard::pending(d, lane)?;
    let c = bytes.iter().position(|b| *b == b'\n')?;
    Some((std::str::from_utf8(&bytes[..c]).ok()?.to_string(), bytes[c + 1..].to_vec(), age))
}

/// 예전 판이 남긴, 거래 번호 없는 기록을 사실로만 닫는다:
///   ["arcade", 문서, 판매자, 몫, 이용료 주소, 이용료] — 0.9.84 까지의 한 판(두 출력과 때로 찾는다)
///   ["arcade-play", …같은 칸] — 메모 `rv-arcade-play:<id>` · ["arcade-item", 게임, 물건, 이름, 문서, 판매자, 몫, 이용료 주소, 이용료] — 메모 `rv-app-item:<id>`
/// `play` = 한 판이면 그 게임 열쇠(나간 것을 그 게임의 낸 한 판으로 옮긴다). 옮기기가 끝나기 전에는 원본을 지우지 않는다.
async fn old_record(d: &Path, lane: &str, id: &str, intent: &[u8], age: Duration, play: Option<&str>) -> Left {
    let Ok(v) = serde_json::from_slice::<Value>(intent) else { return Left::Unsure(None) };
    let note = match v[0].as_str() { Some("arcade") => None, Some("arcade-play") => Some(format!("rv-arcade-play:{id}")), Some("arcade-item") => Some(format!("rv-app-item:{id}")), _ => return Left::Unsure(None) };
    let close = |t: Option<&str>| guard::settle_pending(d, lane, id, intent, t).is_ok();
    let paid = |t: &str| if play.is_none_or(|k| open_play(d, k, t)) && close(Some(t)) { Left::Paid } else { Left::Unsure(Some(t.into())) };
    match guard::receipt_any(d, lane, id) {
        Ok(Some(t)) => return paid(&t),
        Ok(None) => {}
        Err(_) => return Left::Unsure(None),
    }
    let born = now_secs().saturating_sub(age.as_secs());
    let Some(rows) = all_rows().await else { return Left::Unsure(None) };
    let hit = match &note {
        Some(n) => rows.iter().find(|r| r["category"] == "send" && r["comment"] == n.as_str()).and_then(|r| r["txid"].as_str()).filter(|t| txid_ok(t)).map(str::to_string),
        None => find_old(&rows, &v, born, &["arcade-", "arcplay-", "arcitem-"].iter().flat_map(|p| guard::receipt_txids(d, p)).collect::<Vec<_>>()),
    };
    let Some(t) = hit else {
        // 빠짐없이 읽은 목록 · 따라잡은 노드 · 그 결제보다 먼저부터 쓰던 지갑 · 14일 — 모두 맞을 때만 사람에게 묻는다(저절로 닫지 않는다).
        let same = rows.iter().any(|r| r["time"].as_u64().is_some_and(|x| x > 0 && x < born));
        return if same && age >= ASK_AFTER && synced().await { Left::Lost } else { Left::Unsure(None) };
    };
    match look(&t).await {
        Tx::Alive => paid(&t),
        Tx::Dead if close(None) => Left::Clear,
        Tx::Abandoned => {
            let hex = call_rpc("gettransaction", json!([t])).await.ok().and_then(|v| v["hex"].as_str().map(str::to_string)).unwrap_or_default();
            if displaced(&t, &hex, born).await && close(None) { Left::Clear } else { Left::Unsure(Some(t)) }
        }
        _ => Left::Unsure(Some(t)),
    }
}

/// 예전 판이 모든 게임에 함께 쓰던 칸. **그 게임의 것일 때만** 막는다 — 문서가 같거나, 고쳐 올린 같은 게임(문서를 받아 게임 열쇠를 확인한 것).
/// 어느 게임의 것인지 알 수 없으면(기록이 깨졌거나 옛 문서를 못 받음) 막지 않되 `Left::Maybe` — 확인 창에서 「앞서 낸 한 판이 있을 수 있어요」라고 말하고 사람이 정한다. 기록은 그대로 남는다.
const OLD_LANE: &str = "arcade";
async fn old_lane(d: &Path, b: &Bill) -> Left {
    if !d.join(format!("{OLD_LANE}.pending")).exists() { return Left::Clear; }
    let Some((id, intent, age)) = pending_of(d, OLD_LANE) else { return Left::Maybe };
    let v: Value = serde_json::from_slice(&intent).unwrap_or(Value::Null);
    let Some(cid) = v[1].as_str() else { return Left::Maybe };
    if cid != b.doc {
        match crate::arcade_items::key_of_doc(cid).await { Some(k) if k == b.key => {} Some(_) => return Left::Clear, None => return Left::Maybe }
    }
    old_record(d, OLD_LANE, &id, &intent, age, Some(&b.key)).await
}
/// 예전 이용권 파일(`arcade-owed-….txt` — 거래 번호만 든 글)을 새 기록으로 옮긴다. 옮긴 뒤에만 원본을 지운다.
fn old_owed(d: &Path, b: &Bill) -> Result<(), ()> {
    let Ok((seller, fee)) = split_price(b.price) else { return Ok(()) };
    let key = serde_json::to_vec(&json!([b.doc, b.pay_to, seller, fee_address(), fee])).map_err(|_| ())?;
    let p = d.join(format!("arcade-owed-{}.txt", &sha_hex(&key)[..32]));
    let t = match std::fs::read_to_string(&p) { Ok(t) => t, Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()), Err(_) => return Err(()) };
    if !txid_ok(&t) || !open_play(d, &b.key, &t) { return Err(()); }
    std::fs::remove_file(&p).map_err(|_| ())
}
/// 「앞선 결제를 못 찾았어요 — 새로 내기」를 사람이 눌렀다. 조건을 다시 확인하고 기록을 옆으로 치운다(지우지 않는다). 보내지 않는다.
pub(crate) async fn set_aside(b: &Bill) -> Result<(), String> {
    let (d, lane) = (dir(), if b.is_play() { OLD_LANE.to_string() } else { b.lane() });
    let left = if b.is_play() { old_lane(&d, b).await } else { settle(&d, &lane).await };
    if !matches!(left, Left::Lost) { return Err(UNSURE_SAY.into()); }
    guard::set_aside(&d, &lane)
}
/// 예전 기록과 두 출력이 모두 같고, 그때 뒤에 보냈고, 아직 다른 결제의 영수증이 아닌 거래.
fn find_old(rows: &[Value], v: &Value, born: u64, used: &[String]) -> Option<String> {
    let (to, seller, fee_to, fee) = (v[2].as_str()?, v[3].as_i64()?, v[4].as_str()?, v[5].as_i64()?);
    let is = |r: &Value, a: &str, atoms: i64| r["category"] == "send" && r.get("asset_name").is_none() && r["address"] == a && r["amount"].as_f64().is_some_and(|x| (-x * 1e8).round() as i64 == atoms);
    let mut hits: Vec<(&str, bool)> = rows.iter().filter(|r| is(r, to, seller) && r["time"].as_u64().unwrap_or(0) + 60 >= born)
        .filter_map(|r| Some((r["txid"].as_str().filter(|t| txid_ok(t))?, r["confirmations"].as_i64().unwrap_or(0) >= 0 && r["abandoned"] != true)))
        .filter(|(t, _)| !used.iter().any(|u| u == t) && rows.iter().any(|x| x["txid"] == *t && is(x, fee_to, fee))).collect();
    hits.sort_by_key(|h| !h.1);
    hits.first().map(|h| h.0.to_string())
}

// ── 준비 ─────────────────────────────────────────────────────────────────

struct Ready { bill: Bill, seller: u64, fee: u64, fee_to: String, net: u64, wallet: String, epoch: u64, made: Instant, body: Body }
enum Body { New(String), Again(Box<(String, Vec<u8>, Kept)>) }
static TOKENS: Mutex<Option<HashMap<String, Ready>>> = Mutex::new(None);
fn store(r: Ready) -> Result<String, String> {
    use rand::RngCore;
    let mut b = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut b);
    let token = hex::encode(b);
    let mut g = TOKENS.lock().map_err(|_| NOT_BUILT)?;
    let m = g.get_or_insert_with(HashMap::new);
    let lane = r.bill.lane();
    m.retain(|_, x| x.made.elapsed() < TOKEN_TTL && x.bill.lane() != lane);
    if m.len() >= 8 { m.clear(); }
    m.insert(token.clone(), r);
    Ok(token)
}

fn no_funds(code: Option<i64>, message: &str) -> bool { code == Some(-6) || (code == Some(-4) && message.to_ascii_lowercase().contains("insufficient")) }

/// 준비: 이미 산 것 · 아직 못 한 한 판 · 모르는 결제를 먼저 보고, 없으면 거래를 채워 정확한 수수료와 준비 번호를 돌려준다.
/// state = owned · ticket · ask(두 번 건넸는데 받았다는 말이 없다 — 사람에게 묻는다) · unsure · other(다른 지갑에서 낸 결제) · lost(예전 기록을 못 찾음 — 사람이 정한다) · ready. 🔴 여기서는 서명도 보내기도 하지 않는다.
pub(crate) async fn quote(b: &Bill) -> Result<Value, String> {
    let epoch = crate::app_lock::unlocked_epoch().ok_or(LOCKED)?;
    let (d, lane) = (dir(), b.lane());
    let unsure = |t: Option<String>| Ok(json!({ "state": "unsure", "txid": t }));
    let mut maybe = false;
    if b.is_play() {
        if old_owed(&d, b).is_err() { return unsure(None); }
        match old_lane(&d, b).await { Left::Unsure(t) => return unsure(t), Left::Lost => return Ok(json!({ "state": "lost" })), Left::Maybe => maybe = true, _ => {} }
    }
    let mut again = match settle(&d, &lane).await {
        Left::Unsure(t) => return unsure(t),
        Left::Other(t) => return Ok(json!({ "state": "other", "txid": t })),
        Left::Lost => return Ok(json!({ "state": "lost" })),
        Left::Resume(k) => Some(k),
        Left::Clear | Left::Paid | Left::Maybe => None,
    };
    if b.is_play() {
        match ticket_of(&d, &b.key) { Ok(Ticket::Give(t)) => return Ok(json!({ "state": "ticket", "txid": t })), Ok(Ticket::Ask(t)) => return Ok(json!({ "state": "ask", "txid": t })), Ok(Ticket::None) => {} Err(()) => return unsure(None) }
    } else {
        match held(&d, &lane).await { Held::Yes(t) => return Ok(json!({ "state": "owned", "txid": t })), Held::Unsure(t) => return unsure(t), Held::Again(k) => again = again.or(Some(k)), Held::No => {} }
    }
    let r = match again {
        // 앞서 승인하고 서명까지 한 그 거래 그대로(그때 값으로).
        Some(k) => Ready { bill: k.2.bill.clone(), seller: k.2.seller, fee: k.2.fee, fee_to: k.2.fee_to.clone(), net: k.2.net, wallet: k.2.wallet.clone(), epoch, made: Instant::now(), body: Body::Again(k) },
        None => build(b, epoch).await?,
    };
    let mut out = json!({
        "state": "ready", "again": matches!(r.body, Body::Again(_)), "maybe": maybe && matches!(r.body, Body::New(_)), "title": r.bill.title, "payTo": r.bill.pay_to,
        // 그사이 게임의 이름·값·받는 곳이 바뀌었나 — 화면이 「전에 확인한 결제」로 따로 말한다.
        "changed": (&r.bill.title, &r.bill.pay_to, r.bill.price) != (&b.title, &b.pay_to, b.price),
        "price": r.bill.price.to_string(), "seller": r.seller.to_string(), "fee": r.fee.to_string(), "net": r.net.to_string(), "total": (r.bill.price + r.net).to_string(),
    });
    out["token"] = json!(store(r)?);
    Ok(out)
}
async fn build(b: &Bill, epoch: u64) -> Result<Ready, String> {
    let (seller, fee) = split_price(b.price)?;
    let fee_to = fee_address();
    if b.pay_to == fee_to { return Err("판매자 주소와 수수료 주소가 같습니다.".into()); }
    if !crate::send::check_address(b.pay_to.clone()).await?["valid"].as_bool().unwrap_or(false) { return Err("판매자 받는 주소가 올바르지 않습니다.".into()); }
    let (hex, net, wallet) = fund(&[(b.pay_to.clone(), seller), (fee_to.clone(), fee)]).await?;
    Ok(Ready { bill: b.clone(), seller, fee, fee_to, net, wallet, epoch, made: Instant::now(), body: Body::New(hex) })
}

// ── 보내기(사람이 확인 창에서 누른 뒤에만) ───────────────────────────────

#[derive(Debug, PartialEq)]
pub(crate) enum Sent { Yes, Refused, Unknown }
/// 완성된 거래 하나를 전한 답. 같은 거래를 다시 전한 것도 「나갔다」(-27 = 이미 장부에 있다).
/// 또렷한 거절(-22 모양 · -25 쓸 동전 없음 · -26 규칙)과 연결 거부만 「안 나갔다」. 그 밖은 모두 모름.
fn sent_of(r: &Result<Value, (Option<i64>, String)>, txid: &str) -> Sent {
    match r {
        Ok(v) if v.as_str() == Some(txid) => Sent::Yes,
        Ok(_) => Sent::Unknown,
        Err((Some(-27), _)) => Sent::Yes,
        Err((Some(-22 | -25 | -26 | crate::raven::CODE_DOWN), _)) => Sent::Refused,
        Err(_) => Sent::Unknown,
    }
}
pub(crate) async fn broadcast(hex: &str, txid: &str) -> Sent {
    sent_of(&call_rpc_detailed("sendrawtransaction", json!([hex])).await.map_err(|f| (f.code, f.message)), txid)
}

pub(crate) async fn pay(token: &str, passphrase: Option<String>) -> Result<Value, String> {
    let r = TOKENS.lock().ok().and_then(|mut g| g.as_mut().and_then(|m| m.remove(token))).filter(|r| r.made.elapsed() < TOKEN_TTL).ok_or(EXPIRED)?;
    let unsure = || format!("{SENT_UNKNOWN}{UNSURE_SAY}");
    // 거래 번호를 아는 「모름」은 둘째 줄에 번호를 붙인다(화면이 그대로 보여 준다).
    let unsure_tx = |t: &str| format!("{SENT_UNKNOWN}{UNSURE_SAY}\n{t}");
    if !crate::app_lock::still_unlocked(r.epoch) { return Err(LOCKED.into()); }
    if !mine(&r.wallet).await? { return Err(WALLET_CHANGED.into()); }
    let (d, lane) = (dir(), r.bill.lane());
    let _flying = Flight::take(&lane).ok_or_else(unsure)?;
    let answer = |txid: &str, again: bool| json!({ "txid": txid, "price": r.bill.price.to_string(), "seller": r.seller.to_string(), "fee": r.fee.to_string(), "net": r.net.to_string(), "total": (r.bill.price + r.net).to_string(), "again": again });

    let unsigned = match &r.body {
        Body::Again(k) => {
            let (id, intent, kept) = k.as_ref();
            // 🔴 보내기 바로 앞에 서명본을 다시 풀어 사람이 본 값과 같은지, 낸 그 지갑인지 본다. 다르면 보내지 않는다.
            let same = kept.bill == r.bill && (kept.seller, kept.fee, kept.net, &kept.fee_to) == (r.seller, r.fee, r.net, &r.fee_to);
            let ok = match kept.cut() { Some(c) if same && c.wallet == r.wallet => verify(&c).await, _ => false };
            if !ok { return Err(unsure_tx(&kept.txid)); }
            if !crate::app_lock::still_unlocked(r.epoch) { return Err(LOCKED.into()); }
            // 같은 거래를 다시 전할 뿐이다. 거절돼도 「안 나갔다」고 하지 않는다(예전 전달이 살아 있을 수 있다).
            if broadcast(&kept.hex, &kept.txid).await != Sent::Yes { return Err(unsure_tx(&kept.txid)); }
            crate::refund::remember_ours(&kept.txid);
            if !close_paid(&d, &lane, id, intent, kept) && kept.bill.is_play() && !plays(&d, &kept.bill.key).is_ok_and(|l| l.iter().any(|p| p.txid == kept.txid)) { return Err(unsure_tx(&kept.txid)); }
            return Ok(answer(&kept.txid, true));
        }
        Body::New(h) => h.clone(),
    };
    // 준비와 승인 사이에 다른 준비가 먼저 끝났으면 보내지 않는다.
    if r.bill.is_play() { match ticket_of(&d, &r.bill.key) { Ok(Ticket::Give(t)) => return Ok(answer(&t, true)), Ok(Ticket::Ask(t)) => return Err(unsure_tx(&t)), Ok(Ticket::None) => {} Err(()) => return Err(unsure()) } }
    else { match held(&d, &lane).await { Held::Yes(t) => return Ok(answer(&t, true)), Held::Unsure(_) | Held::Again(_) => return Err(unsure()), Held::No => {} } }

    let outs = [(r.bill.pay_to.clone(), r.seller), (r.fee_to.clone(), r.fee)];
    let (net, wallet) = (r.net, r.wallet.clone());
    let signed = match crate::send::with_unlocked(passphrase, || async move { sign(&unsigned, &outs, net, wallet).await }).await {
        Ok(s) => s,
        Err(e) => {
            // 잠김·암호 틀림은 서명 전이다 — 같은 확인으로 암호만 다시 넣을 수 있게 돌려 둔다(market.rs 와 같다).
            if crate::market::is_before_signing(&e) { if let Ok(mut g) = TOKENS.lock() { g.get_or_insert_with(HashMap::new).insert(token.into(), r); } }
            return Err(e);
        }
    };
    let txid = signed.txid;
    let kept = Kept { v: 2, bill: r.bill.clone(), seller: r.seller, fee: r.fee, fee_to: r.fee_to.clone(), net: r.net, wallet: r.wallet.clone(), txid: txid.clone(), hex: signed.hex };
    let intent = serde_json::to_vec(&kept).map_err(|_| NOT_BUILT)?;
    if !crate::app_lock::still_unlocked(r.epoch) { return Err(LOCKED.into()); }
    let g = match guard::begin(&d, &lane, token, &intent) { Ok(guard::Begin::New(g)) => g, Ok(guard::Begin::Done(t)) => return Ok(answer(&t, true)), Err(_) => return Err(unsure()) };
    // 🔴 보내기 바로 앞 — 그사이 한 번이라도 잠겼으면 보내지 않는다.
    if !crate::app_lock::still_unlocked(r.epoch) { g.abandon_unsent()?; return Err(LOCKED.into()); }
    match broadcast(&kept.hex, &txid).await {
        Sent::Yes => {
            crate::refund::remember_ours(&txid);
            drop(g);
            // 한 판은 「낸 한 판」을 적은 뒤에만 건넨다. 적지 못했으면 거래 번호와 함께 「확인 못 함」 — 남은 기록이 다음에 그 판을 만든다(다시 내지 않는다).
            // 물건은 남은 기록에 거래 번호가 있어 다음 확인 때 영수증이 된다 — 이미 낸 물건을 지금 못 쓰게 하지 않는다.
            if !close_paid(&d, &lane, token, &intent, &kept) && r.bill.is_play() && !plays(&d, &r.bill.key).is_ok_and(|l| l.iter().any(|p| p.txid == txid)) { return Err(unsure_tx(&txid)); }
            Ok(answer(&txid, false))
        }
        Sent::Refused => { let _ = g.abandon_unsent(); Err(NOT_SENT.into()) }
        Sent::Unknown => Err(unsure_tx(&txid)),
    }
}

/// 게임 하나에서 산 물건들: 가진 것 · 확인하지 못한 것(거래 번호와 함께). 한 번에 묶어 답한다.
pub(crate) async fn owned(key: &str, items: &[String]) -> Value {
    let d = dir();
    let (mut own, mut unsure) = (vec![], vec![]);
    for i in items {
        let lane = item_lane(key, i);
        // 결과를 모르는 결제가 남아 있으면(다시 전할 수 있는 것도) 「미보유」가 아니라 「확인 못 함」이다.
        let t = match settle(&d, &lane).await {
            Left::Unsure(t) => Some(t), Left::Other(t) => Some(Some(t)), Left::Resume(k) => Some(Some(k.2.txid)), Left::Lost => Some(None),
            Left::Clear | Left::Paid | Left::Maybe => match held(&d, &lane).await { Held::Yes(_) => { own.push(i.clone()); None } Held::No => None, Held::Unsure(t) => Some(t), Held::Again(k) => Some(Some(k.2.txid)) },
        };
        if let Some(t) = t { unsure.push(json!({ "id": i, "txid": t })); }
    }
    json!({ "owned": own, "unsure": unsure })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("rv-arcmoney-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }
    fn bill(kind: &str) -> Bill { Bill { kind: kind.into(), key: "RSeller/star-run".into(), item: "sword".into(), title: "황금 칼".into(), doc: "Qm1".into(), pay_to: "RSeller".into(), price: 150_000_000 } }

    #[test]
    fn 거래_상태는_모르는_것을_안_나갔다고_하지_않는다() {
        let c = |n: i64| json!({ "confirmations": n, "details": [] });
        assert_eq!(tx_state(Ok(&c(0))), Tx::Alive);
        assert_eq!(tx_state(Ok(&c(3))), Tx::Alive);
        assert_eq!(tx_state(Ok(&c(-1))), Tx::Shaky);
        assert_eq!(tx_state(Ok(&c(-59))), Tx::Shaky);
        assert_eq!(tx_state(Ok(&c(-60))), Tx::Dead);
        assert_eq!(tx_state(Ok(&json!({ "confirmations": 0, "details": [{ "abandoned": true }] }))), Tx::Abandoned);
        assert_eq!(tx_state(Ok(&json!({}))), Tx::Unknown);
        assert_eq!(tx_state(Err(Some(-5))), Tx::NotHere);
        assert_eq!(tx_state(Err(None)), Tx::Unknown);
    }

    #[test]
    fn 전한_답은_또렷한_거절만_안_나감이다() {
        let t = "ab".repeat(32);
        let e = |c: Option<i64>| Err((c, String::new()));
        assert_eq!(sent_of(&Ok(json!(t)), &t), Sent::Yes);
        assert_eq!(sent_of(&e(Some(-27)), &t), Sent::Yes);
        for c in [-22, -25, -26, crate::raven::CODE_DOWN] { assert_eq!(sent_of(&e(Some(c)), &t), Sent::Refused, "{c}"); }
        // 장부 대기열에 들어간 뒤의 오류(-31 이웃 없음) · 내부 오류 · 바쁨 · 시간 초과
        for c in [Some(-31), Some(-1), Some(-32603), Some(crate::raven::CODE_BUSY), None] { assert_eq!(sent_of(&e(c), &t), Sent::Unknown, "{c:?}"); }
        assert_eq!(sent_of(&Ok(json!("cd".repeat(32))), &t), Sent::Unknown);
    }

    #[test]
    fn 거래_하나에_판_번호_하나_받은_뒤에는_되살아나지_않는다() {
        let d = tmp("play");
        let (k, t) = ("RSeller/one", "c1".repeat(32));
        assert_eq!(ticket_of(&d, k), Ok(Ticket::None));
        assert!(give(&d, k, &t).is_err(), "내지 않은 판은 주지 않는다");
        assert!(open_play(&d, k, &t) && open_play(&d, k, &t));
        for _ in 0..3 { assert_eq!(ticket_of(&d, k), Ok(Ticket::Give(t.clone())), "묻는다고 사라지지 않는다"); }
        let id = give(&d, k, &t).unwrap();
        assert_eq!(give(&d, k, &t).unwrap(), id, "다시 건네도 같은 번호");
        assert_eq!(ticket_of(&d, "RSeller/two"), Ok(Ticket::None), "다른 게임과 섞이지 않는다");
        ack(&d, k, &"c2".repeat(32), "got").unwrap();
        assert!(ack(&d, k, &t, "time").is_err(), "시간은 증거가 아니다");
        ack(&d, k, &t, "got").unwrap();
        assert!(ticket_of(&d, k) == Ok(Ticket::None) && give(&d, k, &t).is_err());
        // 남은 기록을 나중에 다시 닫아도(close_paid → open_play) 받은 판은 그대로 받은 것.
        assert!(open_play(&d, k, &t));
        assert_eq!(ticket_of(&d, k), Ok(Ticket::None));
        std::fs::write(play_path(&d, k, &"c3".repeat(32)), "깨짐").unwrap();
        assert_eq!(ticket_of(&d, k), Err(()), "읽지 못하면 없다고 하지 않는다");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn 실제로_보낸_것만_센다_두_번_보내고도_증거가_없으면_사람에게_묻는다() {
        let d = tmp("give");
        let (old, new) = ("RSeller/old", "RSeller/new");
        let (t1, t2, t3) = ("d1".repeat(32), "d2".repeat(32), "d3".repeat(32));
        let give_me = |t: &String| Ok(Ticket::Give(t.clone()));
        assert!(open_play(&d, old, &t1));
        // 번호만 받고 창이 닫혔다(게임에 보내지 못했다) — 몇 번이든 세지 않는다.
        let id = give(&d, old, &t1).unwrap();
        for _ in 0..5 { assert_eq!(give(&d, old, &t1).unwrap(), id); assert_eq!(ticket_of(&d, old), give_me(&t1)); }
        assert_eq!(read_play(&play_path(&d, old, &t1)).unwrap().unwrap().gives, 0);
        sent(&d, old, &t1).unwrap();
        assert_eq!(ticket_of(&d, old), give_me(&t1), "한 번은 묻지 않고 더 준다");
        sent(&d, old, &t1).unwrap();
        // 두 번 보냈는데 증거가 없다 → 묻는다. 몇 번을 물어도 저절로 쓴 것이 되지 않는다.
        for _ in 0..3 { assert_eq!(ticket_of(&d, old), Ok(Ticket::Ask(t1.clone()))); }
        assert!(!read_play(&play_path(&d, old, &t1)).unwrap().unwrap().got);
        // 「이 판 다시 열기」 → 같은 번호 · 그다음에도 다시 묻는다.
        assert_eq!(give(&d, old, &t1).unwrap(), id);
        sent(&d, old, &t1).unwrap();
        assert_eq!(ticket_of(&d, old), Ok(Ticket::Ask(t1.clone())));
        // 묻지 않아도 되는 판이 있으면 그것부터.
        assert!(open_play(&d, old, &t2));
        assert_eq!(ticket_of(&d, old), give_me(&t2));
        ack(&d, old, &t2, "over").unwrap();
        // 「받았어요」 → 끝. 'got' 을 말할 줄 아는 게임으로 치지는 않는다.
        ack(&d, old, &t1, "said").unwrap();
        assert!(ticket_of(&d, old) == Ok(Ticket::None) && !speaks_path(&d, old).exists());
        assert!(give(&d, old, &t1).is_err());
        // 늦게 온 「보냈다」가 받은 기록을 되돌리지 않는다.
        sent(&d, old, &t1).unwrap();
        assert!(read_play(&play_path(&d, old, &t1)).unwrap().unwrap().got);
        // 'got' 을 보낸 적이 있는 게임에는 묻지 않고 계속 돌려준다.
        assert!(open_play(&d, new, &t2));
        ack(&d, new, &"d9".repeat(32), "got").unwrap();
        assert!(!speaks_path(&d, new).exists(), "없는 판의 got 은 세지 않는다");
        let t4 = "d4".repeat(32);
        assert!(open_play(&d, new, &t4));
        ack(&d, new, &t4, "got").unwrap();
        assert!(open_play(&d, new, &t3));
        for _ in 0..5 { sent(&d, new, &t3).unwrap(); assert_eq!(ticket_of(&d, new), give_me(&t3)); }
        let _ = std::fs::remove_dir_all(&d);
    }

    #[cfg(unix)] // 폴더 쓰기 막기는 유닉스 권한으로만 흉내 낸다
    #[test]
    fn 적지_못하면_건네지도_받았다고도_하지_않는다() {
        use std::os::unix::fs::PermissionsExt;
        let d = tmp("full");
        let (k, t) = ("RSeller/full", "e1".repeat(32));
        assert!(open_play(&d, k, &t));
        let set = |m: u32| std::fs::set_permissions(&d, std::fs::Permissions::from_mode(m)).unwrap();
        set(0o500);
        assert!(sent(&d, k, &t).is_err(), "보냈다고 적지 못한 것을 삼키지 않는다");
        assert!(!open_play(&d, k, &"e2".repeat(32)));
        assert!(ack(&d, k, &t, "got").is_err(), "ack 실패를 삼키지 않는다");
        assert_eq!(ticket_of(&d, k), Ok(Ticket::None), "적지 못했어도 켜 둔 동안 다시 주지 않는다");
        set(0o700);
        ack(&d, k, &t, "got").unwrap();
        assert!(read_play(&play_path(&d, k, &t)).unwrap().unwrap().got);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn 예전_이용권은_옮긴_뒤에만_지운다() {
        let d = tmp("owed");
        let b = bill("play");
        let (seller, fee) = split_price(b.price).unwrap();
        let t = "f1".repeat(32);
        let f = d.join(format!("arcade-owed-{}.txt", &sha_hex(&serde_json::to_vec(&json!([b.doc, b.pay_to, seller, fee_address(), fee])).unwrap())[..32]));
        assert_eq!(old_owed(&d, &b), Ok(()));
        std::fs::write(&f, "깨짐").unwrap();
        assert_eq!(old_owed(&d, &b), Err(()));
        assert!(f.exists());
        std::fs::write(&f, &t).unwrap();
        assert_eq!(old_owed(&d, &b), Ok(()));
        assert!(!f.exists() && ticket_of(&d, &b.key) == Ok(Ticket::Give(t)));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn 읽지_못하는_영수증은_미보유가_아니다() {
        let d = tmp("receipt");
        let lane = item_lane("RSeller/star-run", "sword");
        assert_eq!(receipts(&d, &lane).map(|l| l.len()), Ok(0));
        std::fs::write(d.join(format!("{lane}-a.done")), format!("{}\n{{}}", "ab".repeat(32))).unwrap();
        let l = receipts(&d, &lane).unwrap();
        assert_eq!((l.len(), l[0].id.as_str(), l[0].intent.as_slice()), (1, "a", b"{}".as_slice()));
        std::fs::write(d.join(format!("{lane}-b.done")), "깨짐").unwrap();
        assert!(receipts(&d, &lane).is_err());
        let _ = std::fs::remove_dir_all(&d);
    }

    /// 다른 지갑을 열었을 때 영수증을 믿어도 되는 까닭 — 영수증을 쓰는 곳은 셋뿐이고, 모두 나간 것을 확인한 뒤다.
    #[test]
    fn 영수증은_나간_것이_확인된_뒤에만_쓴다() {
        let src = include_str!("arcade_money.rs");
        let body = &src[..src.find("#[cfg(test)]\nmod tests").unwrap()];
        assert!(!body.contains(".complete(") && !body.contains("complete_waiting_ack"));
        assert_eq!(body.matches("settle_pending(").count(), 3, "close_paid(나감) · settle(None) · old_record");
        assert_eq!(body.matches("close_paid(").count(), 4, "정의 1 + settle 1 + pay 2");
        let pay = &body[body.find("pub(crate) async fn pay(").unwrap()..body.find("/// 게임 하나에서 산 물건들").unwrap()];
        assert!(pay.find("!= Sent::Yes { return Err").unwrap() < pay.find("close_paid(").unwrap());
        assert!(pay.find("Sent::Yes => {").unwrap() < pay.rfind("close_paid(").unwrap() && pay.rfind("close_paid(").unwrap() < pay.find("Sent::Refused =>").unwrap());
        let settle = &body[body.find("async fn settle(").unwrap()..body.find("fn pending_of(").unwrap()];
        assert!(settle.contains("Fate::Alive => paid()"));
        let old = &body[body.find("async fn old_record(").unwrap()..body.find("const OLD_LANE").unwrap()];
        assert!(old.contains("Tx::Alive => paid(&t)") && old.matches("paid(&t)").count() == 2);
    }

    #[test]
    fn 거래의_받는_곳은_계산서와_정확히_같아야_한다() {
        let o = |a: &str, v: f64| json!({ "value": v, "scriptPubKey": { "type": "pubkeyhash", "addresses": [a] } });
        let ck = |l: Vec<Value>| check_outputs(&json!({ "vout": l }), &[("RS".into(), 99), ("RF".into(), 1)]);
        assert_eq!(ck(vec![o("RS", 0.00000099), o("RF", 0.00000001)]), Ok(None));
        assert_eq!(ck(vec![o("RC", 5.0), o("RS", 0.00000099), o("RF", 0.00000001)]), Ok(Some("RC".into())));
        assert!(ck(vec![o("RS", 0.00000098), o("RF", 0.00000001)]).is_err());
        assert!(ck(vec![o("RS", 0.00000099)]).is_err());
        assert!(ck(vec![o("RC", 5.0), o("RX", 1.0), o("RS", 0.00000099), o("RF", 0.00000001)]).is_err());
        let mut asset = o("RC", 0.0); asset["scriptPubKey"]["asset"] = json!({ "name": "X" });
        assert!(ck(vec![asset, o("RS", 0.00000099), o("RF", 0.00000001)]).is_err());
    }

    #[test]
    fn 준비_번호는_같은_물건에_하나만_산다() {
        let mk = |item: &str| { let mut b = bill("item"); b.item = item.into(); Ready { bill: b, seller: 1, fee: 1, fee_to: String::new(), net: 1, wallet: String::new(), epoch: 0, made: Instant::now(), body: Body::New(String::new()) } };
        let (a, b, c) = (store(mk("one-1")).unwrap(), store(mk("one-2")).unwrap(), store(mk("one-1")).unwrap());
        let g = TOKENS.lock().unwrap();
        let m = g.as_ref().unwrap();
        assert!(!m.contains_key(&a) && m.contains_key(&b) && m.contains_key(&c));
    }

    #[test]
    fn 예전_기록은_두_출력과_때로만_찾는다() {
        let (t1, t2) = ("a1".repeat(32), "b2".repeat(32));
        let row = |t: &str, to: &str, rvn: f64, time: u64| json!({ "category": "send", "txid": t, "address": to, "amount": -rvn, "time": time, "confirmations": 0 });
        let v = json!(["arcade", "Qm1", "RSeller", 99_000_000u64, "RFee", 1_000_000u64]);
        let list = [row(&t1, "RSeller", 0.99, 1000), row(&t1, "RFee", 0.01, 1000), row(&t2, "RSeller", 0.99, 2000), row(&t2, "RFee", 0.01, 2000)];
        assert_eq!(find_old(&list, &v, 2000, &[]), Some(t2.clone()));
        assert_eq!(find_old(&list, &v, 2000, &[t2]), None);
        assert_eq!(find_old(&list, &v, 5000, &[]), None);
        assert_eq!(find_old(&[row(&t1, "RSeller", 0.99, 2000)], &v, 2000, &[]), None, "이용료 출력이 없으면 우리 결제가 아니다");
    }

    #[test]
    fn 돈은_한_곳에서만_기록과_잠금을_지난_뒤에_나간다() {
        let src = include_str!("arcade_money.rs");
        let body = &src[..src.find("#[cfg(test)]\nmod tests").unwrap()];
        assert_eq!(body.matches("(\"sendrawtransaction\"").count(), 1);
        assert!(!body.contains("GONE_AFTER"), "날짜만으로 닫지 않는다");
        for bad in ["\"sendmany\"", "\"sendtoaddress\"", "missing_decision"] { assert!(!body.contains(bad), "{bad}"); }
        let pay = &body[body.find("pub(crate) async fn pay(").unwrap()..body.find("/// 게임 하나에서 산 물건들").unwrap()];
        let at = |x: &str| pay.rfind(x).unwrap_or_else(|| panic!("{x}"));
        assert!(at("sign(&unsigned") < at("guard::begin") && at("guard::begin") < at("still_unlocked") && at("still_unlocked") < at("broadcast("));
        assert_eq!(pay.matches("still_unlocked").count(), 4);
        // 다시 전하기: 서명본 대조 → 잠금 → 보내기
        let again = &pay[pay.find("Body::Again(k) =>").unwrap()..pay.find("Body::New(h) =>").unwrap()];
        assert!(again.find("verify(").unwrap() < again.find("still_unlocked").unwrap() && again.find("still_unlocked").unwrap() < again.find("broadcast(").unwrap());
        let quote = &body[body.find("pub(crate) async fn quote(").unwrap()..body.find("// ── 보내기(").unwrap()];
        for bad in ["sign(", "broadcast(", "with_unlocked"] { assert!(!quote.contains(bad), "{bad}"); }
    }
}
