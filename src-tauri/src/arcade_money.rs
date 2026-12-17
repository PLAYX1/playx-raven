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
//!    기록을 「안 나감」으로 닫는 것은 노드가 첫 전달을 또렷이 거절했을 때, 다른 거래에 밀려 60번 확인됐을 때, 버려진 지 14일이 지났을 때뿐이다.
//! 🔴 낸 한 판은 「이용권」(`arcade-play-….ticket`)으로 남는다. 게임이 받았다고 할 때(`ack`)까지 지우지 않는다.
//! 기록에 지갑 식별값을 함께 적는다. 앞으로의 기록은 거래 번호로 찾으므로 거래 목록을 훑지 않는다(훑는 것은 예전 판이 남긴 기록뿐 — 끝까지 넘겨 본다).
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
/// 버려진 거래를 닫기까지.
const GONE_AFTER: Duration = Duration::from_secs(14 * 86_400);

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

/// 지금 지갑의 식별값(씨앗 지문 — 열쇠가 아니다). 옛 모양 지갑은 없을 수 있다(빈 글).
pub(crate) async fn wallet_id() -> Result<String, String> {
    let i = call_rpc("getwalletinfo", json!([])).await?;
    Ok(["hdseedid", "hdmasterkeyid"].iter().find_map(|k| i[*k].as_str()).unwrap_or("").to_string())
}
/// 노드가 장부 끝까지 따라왔고 지갑을 다시 훑는 중이 아니다.
pub(crate) async fn synced() -> bool {
    if crate::words_restore::rescanning() { return false; }
    let Ok(c) = call_rpc("getblockchaininfo", json!([])).await else { return false };
    c["initialblockdownload"] == false && c["blocks"].as_u64().zip(c["headers"].as_u64()).is_some_and(|(b, h)| b > 0 && h <= b + 2)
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

/// 채운 거래의 받는 곳이 계산서와 정확히 같은가: 판매자 한 줄 · 이용료 한 줄 · 거스름은 있으면 한 줄이고 내 지갑.
fn check_outputs(decoded: &Value, pay_to: &str, seller: u64, fee_to: &str, fee: u64) -> Result<Option<String>, String> {
    let bad = || NOT_BUILT.to_string();
    let (mut s, mut f, mut change) = (0, 0, None);
    for o in decoded["vout"].as_array().ok_or_else(bad)? {
        let k = &o["scriptPubKey"];
        let atoms = o["value"].as_f64().filter(|v| v.is_finite() && *v >= 0.0).map(|v| (v * 1e8).round() as u64).ok_or_else(bad)?;
        let a = k["addresses"].as_array().filter(|l| l.len() == 1).and_then(|l| l[0].as_str()).ok_or_else(bad)?;
        if !k["asset"].is_null() || !matches!(k["type"].as_str(), Some("pubkeyhash") | Some("scripthash")) { return Err(bad()); }
        if a == pay_to && atoms == seller && s == 0 { s += 1; } else if a == fee_to && atoms == fee && f == 0 { f += 1; } else if change.is_none() { change = Some(a.to_string()); } else { return Err(bad()); }
    }
    if s == 1 && f == 1 { Ok(change) } else { Err(bad()) }
}

// ── 이용권(낸 한 판) ─────────────────────────────────────────────────────

/// 게임 하나에 이용권 하나. `who` = 게임 열쇠, 예전 판의 기록에서 찾은 것은 "cid:<문서>".
fn ticket_path(d: &Path, who: &str) -> PathBuf { d.join(format!("arcade-play-{}.ticket", hash32(who))) }
fn write_ticket(d: &Path, who: &str, txid: &str) -> bool { guard::atomic_write(&ticket_path(d, who), txid.as_bytes()).is_ok() }
/// Ok(None) = 없음. 있는데 읽지 못하면 Err(없다고 하지 않는다).
fn read_ticket(d: &Path, who: &str) -> Result<Option<String>, ()> {
    match std::fs::read_to_string(ticket_path(d, who)) {
        Ok(t) if txid_ok(&t) => Ok(Some(t)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        _ => Err(()),
    }
}
fn ticket_of(d: &Path, b: &Bill) -> Result<Option<String>, ()> {
    if let Some(t) = read_ticket(d, &b.key)? { return Ok(Some(t)); }
    read_ticket(d, &format!("cid:{}", b.doc))
}
/// 게임이 그 판을 받았다 — 이용권을 지운다. 거래 번호가 같은 것만.
pub(crate) fn ack(d: &Path, key: &str, doc: &str, txid: &str) -> Result<(), String> {
    for who in [key.to_string(), format!("cid:{doc}")] {
        if read_ticket(d, &who) == Ok(Some(txid.to_string())) { std::fs::remove_file(ticket_path(d, &who)).map_err(|_| "이용권을 정리하지 못했어요.")?; }
    }
    Ok(())
}

// ── 가졌나(물건) ─────────────────────────────────────────────────────────

#[derive(Debug, PartialEq, Clone)]
pub(crate) enum Held {
    Yes(String),
    No,
    /// 영수증은 있는데 확인하지 못했다 — 열어 주지도, 다시 팔지도 않는다.
    Unsure(Option<String>),
}
/// 이 칸의 영수증들. 하나라도 읽지 못하면 Err.
fn receipts(d: &Path, lane: &str) -> Result<Vec<(String, Duration)>, ()> {
    let rd = match std::fs::read_dir(d) { Ok(r) => r, Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]), Err(_) => return Err(()) };
    let mut out = vec![];
    for e in rd {
        let e = e.map_err(|_| ())?;
        let name = e.file_name().to_string_lossy().into_owned();
        let Some(id) = name.strip_prefix(&format!("{lane}-")).and_then(|n| n.strip_suffix(".done")) else { continue };
        let txid = guard::receipt_any(d, lane, id).map_err(|_| ())?.ok_or(())?;
        let age = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).unwrap_or_default();
        out.push((txid, age));
    }
    Ok(out)
}
pub(crate) async fn held(d: &Path, lane: &str) -> Held {
    let Ok(list) = receipts(d, lane) else { return Held::Unsure(None) };
    let mut unsure = None;
    for (txid, age) in list {
        match look(&txid).await {
            // 노드가 답을 못 하면 영수증을 믿는다(이미 낸 것을 다시 내게 하지 않는다).
            Tx::Alive | Tx::Unknown => return Held::Yes(txid),
            Tx::Dead => {}
            Tx::Abandoned if age >= GONE_AFTER => {}
            Tx::Abandoned | Tx::Shaky | Tx::NotHere => unsure = Some(txid),
        }
    }
    unsure.map_or(Held::No, |t| Held::Unsure(Some(t)))
}

// ── 결과를 모르던 결제 ───────────────────────────────────────────────────

enum Left {
    Clear,
    Paid(String),
    /// 서명까지 했는데 이 지갑에 없는 거래 — 같은 거래를 다시 전하면 된다.
    Resume(Box<(String, Vec<u8>, Kept)>),
    Unsure(Option<String>),
}
static FLYING: Mutex<Option<HashSet<String>>> = Mutex::new(None);
struct Flight(String);
impl Flight { fn take(lane: &str) -> Option<Self> { let mut g = FLYING.lock().ok()?; g.get_or_insert_with(HashSet::new).insert(lane.into()).then(|| Flight(lane.into())) } }
impl Drop for Flight { fn drop(&mut self) { if let Ok(mut g) = FLYING.lock() { if let Some(s) = g.as_mut() { s.remove(&self.0); } } } }
fn flying(lane: &str) -> bool { FLYING.lock().map(|g| g.as_ref().is_some_and(|s| s.contains(lane))).unwrap_or(true) }

/// 나갔다고 적는다: 한 판이면 이용권 먼저, 그다음 영수증(중간에 꺼져도 다시 하면 된다).
fn close_paid(d: &Path, lane: &str, id: &str, intent: &[u8], k: &Kept) -> bool {
    (!k.bill.is_play() || write_ticket(d, &k.bill.key, &k.txid)) && guard::settle_pending(d, lane, id, intent, Some(&k.txid)).is_ok()
}
async fn settle(d: &Path, lane: &str) -> Left {
    if !d.join(format!("{lane}.pending")).exists() { return Left::Clear; }
    if flying(lane) { return Left::Unsure(None); }
    let Some((bytes, age)) = guard::pending(d, lane) else { return Left::Unsure(None) };
    let Some((id, intent)) = bytes.iter().position(|b| *b == b'\n').and_then(|c| Some((std::str::from_utf8(&bytes[..c]).ok()?.to_string(), bytes[c + 1..].to_vec()))) else { return Left::Unsure(None) };
    let Ok(k) = serde_json::from_slice::<Kept>(&intent) else { return Left::Unsure(None) };
    if matches!(guard::receipt_any(d, lane, &id), Ok(Some(t)) if t == k.txid) { return if close_paid(d, lane, &id, &intent, &k) { Left::Paid(k.txid) } else { Left::Unsure(Some(k.txid)) }; }
    let dead = |t: String| if guard::settle_pending(d, lane, &id, &intent, None).is_ok() { Left::Clear } else { Left::Unsure(Some(t)) };
    match look(&k.txid).await {
        Tx::Alive => if close_paid(d, lane, &id, &intent, &k) { Left::Paid(k.txid) } else { Left::Unsure(Some(k.txid)) },
        Tx::Dead => dead(k.txid.clone()),
        Tx::Abandoned if age >= GONE_AFTER => dead(k.txid.clone()),
        // 이 지갑에 없다: 같은 거래를 다시 전하면 된다. 그 거래가 쓰려던 동전을 다른 거래가 이미 확정해 썼다면 영영 나갈 수 없다 → 닫는다.
        Tx::NotHere => if displaced(&k, now_secs().saturating_sub(age.as_secs())).await { dead(k.txid.clone()) } else { Left::Resume(Box::new((id, intent, k))) },
        Tx::Abandoned | Tx::Shaky | Tx::Unknown => Left::Unsure(Some(k.txid)),
    }
}

/// 이 거래가 쓰려던 동전을 **내 지갑의 다른 거래**가 먼저 썼고 그것이 60번 넘게 확인됐다(사실로 확인한 것만 참 · 못 읽으면 거짓).
async fn displaced(k: &Kept, born: u64) -> bool {
    async fn inputs(hex: &str) -> Option<Vec<(String, u64)>> {
        let d = call_rpc("decoderawtransaction", json!([hex])).await.ok()?;
        d["vin"].as_array()?.iter().map(|i| Some((i["txid"].as_str()?.to_string(), i["vout"].as_u64()?))).collect()
    }
    let Some(mine) = inputs(&k.hex).await else { return false };
    let Some(rows) = all_rows().await else { return false };
    let mut seen = HashSet::new();
    for r in rows.iter().filter(|r| r["category"] == "send" && r["confirmations"].as_i64().unwrap_or(0) >= DEAD_DEPTH && r["time"].as_u64().unwrap_or(0) + 7200 >= born) {
        let Some(t) = r["txid"].as_str().filter(|t| *t != k.txid && seen.insert(t.to_string())) else { continue };
        let Ok(v) = call_rpc("gettransaction", json!([t])).await else { return false };
        let Some(hex) = v["hex"].as_str() else { return false };
        if inputs(hex).await.is_some_and(|l| l.iter().any(|i| mine.contains(i))) { return true; }
    }
    false
}

/// 예전 판(0.9.85 앞)이 모든 게임에 함께 쓰던 칸 `arcade`. 거래 번호도 지갑도 적혀 있지 않다.
/// 나간 것이 확인되면 이용권으로 바꾸고, 확인되지 않으면 「모름」을 지킨다 — 다만 **그 게임·그 판매자**만 막는다.
const OLD_LANE: &str = "arcade";
async fn old_lane(d: &Path, b: &Bill) -> Left {
    if !d.join(format!("{OLD_LANE}.pending")).exists() { return Left::Clear; }
    let Some((bytes, age)) = guard::pending(d, OLD_LANE) else { return Left::Unsure(None) };
    let Some((id, intent)) = bytes.iter().position(|x| *x == b'\n').and_then(|c| Some((std::str::from_utf8(&bytes[..c]).ok()?, &bytes[c + 1..]))) else { return Left::Unsure(None) };
    let Ok(v) = serde_json::from_slice::<Value>(intent) else { return Left::Unsure(None) };
    let Some(cid) = v[1].as_str() else { return Left::Unsure(None) };
    if cid != b.doc && v[2] != b.pay_to.as_str() { return Left::Clear; }
    let paid = |t: &str| if write_ticket(d, &format!("cid:{cid}"), t) && guard::settle_pending(d, OLD_LANE, id, intent, Some(t)).is_ok() { Left::Clear } else { Left::Unsure(Some(t.into())) };
    match guard::receipt_any(d, OLD_LANE, id) {
        Ok(Some(t)) => return paid(&t),
        Ok(None) => {}
        Err(_) => return Left::Unsure(None),
    }
    let Some(rows) = all_rows().await else { return Left::Unsure(None) };
    let used = guard::receipt_txids(d, "arcade-");
    let Some(t) = find_old(&rows, &v, now_secs().saturating_sub(age.as_secs()), &used) else { return Left::Unsure(None) };
    match look(&t).await {
        Tx::Alive => paid(&t),
        Tx::Dead => if guard::settle_pending(d, OLD_LANE, id, intent, None).is_ok() { Left::Clear } else { Left::Unsure(Some(t)) },
        Tx::Abandoned if age >= GONE_AFTER => if guard::settle_pending(d, OLD_LANE, id, intent, None).is_ok() { Left::Clear } else { Left::Unsure(Some(t)) },
        _ => Left::Unsure(Some(t)),
    }
}
/// 예전 기록 [_, 문서, 판매자, 몫, 이용료 주소, 이용료] 과 두 출력이 모두 같고, 그때 뒤에 보냈고, 아직 다른 결제의 영수증이 아닌 거래.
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
/// state = owned · ticket · unsure · ready. 🔴 여기서는 서명도 보내기도 하지 않는다.
pub(crate) async fn quote(b: &Bill) -> Result<Value, String> {
    let epoch = crate::app_lock::unlocked_epoch().ok_or(LOCKED)?;
    let (d, lane) = (dir(), b.lane());
    let unsure = |t: Option<String>| Ok(json!({ "state": "unsure", "txid": t }));
    if b.is_play() { if let Left::Unsure(t) = old_lane(&d, b).await { return unsure(t); } }
    let body = match settle(&d, &lane).await {
        Left::Unsure(t) => return unsure(t),
        Left::Resume(k) => Some(Body::Again(k)),
        Left::Clear | Left::Paid(_) => None,
    };
    if b.is_play() {
        match ticket_of(&d, b) { Ok(Some(t)) => return Ok(json!({ "state": "ticket", "txid": t })), Ok(None) => {} Err(()) => return unsure(None) }
    } else {
        match held(&d, &lane).await { Held::Yes(t) => return Ok(json!({ "state": "owned", "txid": t })), Held::Unsure(t) => return unsure(t), Held::No => {} }
    }
    let wallet = wallet_id().await?;
    let r = match body {
        // 앞서 승인하고 서명까지 한 그 거래 그대로(그때 값으로).
        Some(Body::Again(k)) => Ready { bill: k.2.bill.clone(), seller: k.2.seller, fee: k.2.fee, fee_to: k.2.fee_to.clone(), net: k.2.net, wallet, epoch, made: Instant::now(), body: Body::Again(k) },
        _ => build(b, wallet, epoch).await?,
    };
    let out = json!({
        "state": "ready", "again": matches!(r.body, Body::Again(_)), "title": r.bill.title, "payTo": r.bill.pay_to,
        "price": r.bill.price.to_string(), "seller": r.seller.to_string(), "fee": r.fee.to_string(), "net": r.net.to_string(), "total": (r.bill.price + r.net).to_string(),
    });
    let mut out = out;
    out["token"] = json!(store(r)?);
    Ok(out)
}
async fn build(b: &Bill, wallet: String, epoch: u64) -> Result<Ready, String> {
    let (seller, fee) = split_price(b.price)?;
    let fee_to = fee_address();
    if b.pay_to == fee_to { return Err("판매자 주소와 수수료 주소가 같습니다.".into()); }
    if !crate::send::check_address(b.pay_to.clone()).await?["valid"].as_bool().unwrap_or(false) { return Err("판매자 받는 주소가 올바르지 않습니다.".into()); }
    let mut outs = serde_json::Map::new();
    outs.insert(b.pay_to.clone(), atoms_json(seller));
    outs.insert(fee_to.clone(), atoms_json(fee));
    let raw = call_rpc("createrawtransaction", json!([[], Value::Object(outs)])).await?;
    let funded = call_rpc_detailed("fundrawtransaction", json!([raw, { "lockUnspents": false }])).await
        .map_err(|f| if no_funds(f.code, &f.message) { NO_FUNDS.to_string() } else { NOT_BUILT.to_string() })?;
    let hex = funded["hex"].as_str().ok_or(NOT_BUILT)?.to_string();
    let net = funded["fee"].as_f64().filter(|f| f.is_finite() && *f >= 0.0).map(|f| (f * 1e8).round() as u64).ok_or(NOT_BUILT)?;
    if net > MAX_NETWORK_FEE { return Err("네트워크 수수료가 이상하게 커서 만들지 않았어요.".into()); }
    let decoded = call_rpc("decoderawtransaction", json!([hex])).await?;
    if let Some(a) = check_outputs(&decoded, &b.pay_to, seller, &fee_to, fee)? {
        if call_rpc("validateaddress", json!([a])).await?["ismine"] != true { return Err(NOT_BUILT.into()); }
    }
    Ok(Ready { bill: b.clone(), seller, fee, fee_to, net, wallet, epoch, made: Instant::now(), body: Body::New(hex) })
}

// ── 보내기(사람이 확인 창에서 누른 뒤에만) ───────────────────────────────

#[derive(Debug, PartialEq)]
enum Sent { Yes, Refused, Unknown }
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
async fn broadcast(hex: &str, txid: &str) -> Sent {
    sent_of(&call_rpc_detailed("sendrawtransaction", json!([hex])).await.map_err(|f| (f.code, f.message)), txid)
}

pub(crate) async fn pay(token: &str, passphrase: Option<String>) -> Result<Value, String> {
    let r = TOKENS.lock().ok().and_then(|mut g| g.as_mut().and_then(|m| m.remove(token))).filter(|r| r.made.elapsed() < TOKEN_TTL).ok_or(EXPIRED)?;
    let unsure = || format!("{SENT_UNKNOWN}{UNSURE_SAY}");
    // 거래 번호를 아는 「모름」은 둘째 줄에 번호를 붙인다(화면이 그대로 보여 준다).
    let unsure_tx = |t: &str| format!("{SENT_UNKNOWN}{UNSURE_SAY}\n{t}");
    if !crate::app_lock::still_unlocked(r.epoch) { return Err(LOCKED.into()); }
    if wallet_id().await? != r.wallet { return Err(WALLET_CHANGED.into()); }
    let (d, lane) = (dir(), r.bill.lane());
    let _flying = Flight::take(&lane).ok_or_else(unsure)?;
    let answer = |txid: &str, again: bool| json!({ "txid": txid, "price": r.bill.price.to_string(), "seller": r.seller.to_string(), "fee": r.fee.to_string(), "net": r.net.to_string(), "total": (r.bill.price + r.net).to_string(), "again": again });

    let unsigned = match &r.body {
        Body::Again(k) => {
            let (id, intent, kept) = k.as_ref();
            if !crate::app_lock::still_unlocked(r.epoch) { return Err(LOCKED.into()); }
            // 같은 거래를 다시 전할 뿐이다. 거절돼도 「안 나갔다」고 하지 않는다(예전 전달이 살아 있을 수 있다).
            if broadcast(&kept.hex, &kept.txid).await != Sent::Yes { return Err(unsure_tx(&kept.txid)); }
            crate::refund::remember_ours(&kept.txid);
            let _ = close_paid(&d, &lane, id, intent, kept);
            return Ok(answer(&kept.txid, true));
        }
        Body::New(h) => h.clone(),
    };
    // 준비와 승인 사이에 다른 준비가 먼저 끝났으면 보내지 않는다.
    if r.bill.is_play() { if let Ok(Some(t)) = ticket_of(&d, &r.bill) { return Ok(answer(&t, true)); } }
    else { match held(&d, &lane).await { Held::Yes(t) => return Ok(answer(&t, true)), Held::Unsure(_) => return Err(unsure()), Held::No => {} } }

    let signed = crate::send::with_unlocked(passphrase, || async move {
        let s = call_rpc("signrawtransaction", json!([unsigned])).await.map_err(|_| NOT_BUILT.to_string())?;
        s["hex"].as_str().filter(|_| s["complete"] == true).map(str::to_string).ok_or_else(|| NOT_BUILT.to_string())
    }).await;
    let hex = match signed {
        Ok(h) => h,
        Err(e) => {
            // 잠김·암호 틀림은 서명 전이다 — 같은 확인으로 암호만 다시 넣을 수 있게 돌려 둔다(market.rs 와 같다).
            if crate::market::is_before_signing(&e) { if let Ok(mut g) = TOKENS.lock() { g.get_or_insert_with(HashMap::new).insert(token.into(), r); } }
            return Err(e);
        }
    };
    let decoded = call_rpc("decoderawtransaction", json!([hex])).await.map_err(|_| NOT_BUILT)?;
    check_outputs(&decoded, &r.bill.pay_to, r.seller, &r.fee_to, r.fee)?;
    let txid = decoded["txid"].as_str().filter(|t| txid_ok(t)).ok_or(NOT_BUILT)?.to_string();
    let kept = Kept { v: 2, bill: r.bill.clone(), seller: r.seller, fee: r.fee, fee_to: r.fee_to.clone(), net: r.net, wallet: r.wallet.clone(), txid: txid.clone(), hex };
    let intent = serde_json::to_vec(&kept).map_err(|_| NOT_BUILT)?;
    if !crate::app_lock::still_unlocked(r.epoch) { return Err(LOCKED.into()); }
    let g = match guard::begin(&d, &lane, token, &intent) { Ok(guard::Begin::New(g)) => g, Ok(guard::Begin::Done(t)) => return Ok(answer(&t, true)), Err(_) => return Err(unsure()) };
    // 🔴 보내기 바로 앞 — 그사이 한 번이라도 잠겼으면 보내지 않는다.
    if !crate::app_lock::still_unlocked(r.epoch) { g.abandon_unsent()?; return Err(LOCKED.into()); }
    match broadcast(&kept.hex, &txid).await {
        Sent::Yes => {
            crate::refund::remember_ours(&txid);
            // 기록을 못 닫아도 돈은 나갔다 — 남은 기록에 거래 번호가 있어 다음에 사실대로 닫힌다.
            drop(g);
            let _ = close_paid(&d, &lane, token, &intent, &kept);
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
        if let Left::Unsure(t) = settle(&d, &lane).await { unsure.push(json!({ "id": i, "txid": t })); continue; }
        match held(&d, &lane).await { Held::Yes(_) => own.push(i.clone()), Held::Unsure(t) => unsure.push(json!({ "id": i, "txid": t })), Held::No => {} }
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
    fn 이용권은_게임이_받을_때까지_남는다() {
        let d = tmp("ticket");
        let (b, t) = (bill("play"), "cd".repeat(32));
        assert_eq!(ticket_of(&d, &b), Ok(None));
        assert!(write_ticket(&d, &b.key, &t));
        for _ in 0..3 { assert_eq!(ticket_of(&d, &b), Ok(Some(t.clone())), "읽는다고 사라지지 않는다"); }
        ack(&d, &b.key, &b.doc, &"ef".repeat(32)).unwrap();
        assert_eq!(ticket_of(&d, &b), Ok(Some(t.clone())), "다른 거래 번호로는 지우지 못한다");
        ack(&d, &b.key, &b.doc, &t).unwrap();
        assert_eq!(ticket_of(&d, &b), Ok(None));
        std::fs::write(ticket_path(&d, &b.key), "깨짐").unwrap();
        assert_eq!(ticket_of(&d, &b), Err(()), "읽지 못하면 없다고 하지 않는다");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn 읽지_못하는_영수증은_미보유가_아니다() {
        let d = tmp("receipt");
        let lane = item_lane("RSeller/star-run", "sword");
        assert_eq!(receipts(&d, &lane), Ok(vec![]));
        std::fs::write(d.join(format!("{lane}-a.done")), format!("{}\n{{}}", "ab".repeat(32))).unwrap();
        assert_eq!(receipts(&d, &lane).unwrap().len(), 1);
        std::fs::write(d.join(format!("{lane}-b.done")), "깨짐").unwrap();
        assert_eq!(receipts(&d, &lane), Err(()));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn 거래의_받는_곳은_계산서와_정확히_같아야_한다() {
        let o = |a: &str, v: f64| json!({ "value": v, "scriptPubKey": { "type": "pubkeyhash", "addresses": [a] } });
        let ck = |l: Vec<Value>| check_outputs(&json!({ "vout": l }), "RS", 99, "RF", 1);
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
        for bad in ["\"sendmany\"", "\"sendtoaddress\"", "missing_decision"] { assert!(!body.contains(bad), "{bad}"); }
        let pay = &body[body.find("pub(crate) async fn pay(").unwrap()..body.find("/// 게임 하나에서 산 물건들").unwrap()];
        let at = |x: &str| pay.rfind(x).unwrap_or_else(|| panic!("{x}"));
        assert!(at("signrawtransaction") < at("guard::begin") && at("guard::begin") < at("still_unlocked") && at("still_unlocked") < at("broadcast("));
        assert_eq!(pay.matches("still_unlocked").count(), 4);
        let quote = &body[body.find("pub(crate) async fn quote(").unwrap()..body.find("// ── 보내기(").unwrap()];
        for bad in ["signrawtransaction", "broadcast(", "with_unlocked"] { assert!(!quote.contains(bad), "{bad}"); }
    }
}
