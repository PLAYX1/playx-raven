//! 결제 QR(물건·서비스 값) — RVN 쪽. BTC 쪽은 `btc.rs` `btc_pay_order`.
//!
//! 12-03 대표 결정: 손님은 RVN(기본)으로 낸다. 이용료는 **값 안에서**(중고 거래 used/deal.ts · 화면
//! core/market/btc-pay.ts `rvnPaySplit` 과 같은 규칙): 이용료 = floor(값 × 요율), 상한 500 RVN, 0.01 RVN 미만이면 면제(출력 없음).
//! 요율(12-03 대표 결정 · 법률 자문): 물건·서비스 = 1% · 자산을 건네는 주문이면 한 점(# · 1개)만 1%, 수량형 자산은 0(이용료 출력 없음).
//! 판매자 몫 = 값 − 이용료. 값이 0.0015 RVN 미만이면 판매자 출력이 쓸 수 없는 잔돈이라 거절.
//!
//! 🔴 화면이 준 판매자 몫·이용료를 믿지 않는다 — 값·받는 주소·자산 이름만 받아 여기서 다시 나눈다.
//! 🔴 같은 결제 번호(ref)는 한 번만 보낸다 — 결제마다 칸(`payqr-<ref>`)을 따로 둔 `payout_guard`:
//!    · 노드가 **오류 번호를 붙여 거절**했을 때만 기록을 지운다(노드 지갑은 거래를 만들기 전에만 번호 붙은 오류를 낸다).
//!    · 시간 초과·끊김(`SENT_UNKNOWN`)·거래 번호 없음은 「전달 확인 필요」 — 기록을 남기고 다시 보내지 않는다.
//!    · 남은 기록은 내 노드 거래 목록에서 그 결제를 찾아 닫는다(`pay_qr_rvn_check` · 다시 낼 때도 먼저).
//!      찾으면 그 거래로 끝 · 4분이 지나도 없으면 안 나간 것(노드 지갑은 보낸 거래를 바로 목록에 적는다).
//!
//! 판매자 받음 확인(`pay_qr_rvn_receipts`)은 내 노드의 거래 목록에서 그 주소로 들어온 출력만 읽는다(바깥 서버 없음).
//! 충돌·버려진 거래(확인 수 음수·abandoned)는 받은 것으로 치지 않는다.
//!
//! 화면이 알아보는 표지(번역 전 글 앞머리 — 화면은 이것만 보고 가른다):
//!   `PAYQR_UNSURE: ` 전달됐는지 모름(다시 내지 말 것) · `PAYQR_REJECTED: ` 안 나갔다 · `NEED_PASS: ` 지갑 비밀번호가 필요하다.

use serde_json::{json, Value};

use crate::auction_desk::PLATFORM_ADDRESS;
use crate::raven::{call_rpc, call_rpc_detailed};

pub const FEE_BPS: u64 = 100;
pub const FEE_CAP_SATS: u64 = 500 * 100_000_000;
pub const FEE_MIN_OUTPUT_SATS: u64 = 1_000_000;
pub const MIN_PRICE_SATS: u64 = 150_000;
const MAX_PRICE_SATS: u64 = 21_000_000_000 * 100_000_000;
/// 결과를 모르는 결제를 「안 나갔다」로 닫기까지 기다리는 시간 — 노드 보내기 시간 한도(180초) + 여유.
const UNSENT_AFTER_SECS: u64 = crate::raven::SEND_TIMEOUT_SECS + 60;
/// 「노드 기록에 없다」를 한 번 읽고 단정하지 않는다 — 처음 못 찾은 때부터 이만큼 지나 다시 읽어도 없어야 「안 나감」.
const RECHECK_GAP_SECS: u64 = 30;

/// 지금 이 프로세스에서 sendmany 가 진행 중인 결제(ref). 진행 중이면 「안 나감」으로 닫지 않는다.
static IN_FLIGHT: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());
struct Flight(String);
impl Flight {
    fn take(r: &str) -> Self { if let Ok(mut v) = IN_FLIGHT.lock() { v.push(r.to_string()); } Flight(r.to_string()) }
}
impl Drop for Flight {
    fn drop(&mut self) { if let Ok(mut v) = IN_FLIGHT.lock() { if let Some(i) = v.iter().position(|x| x == &self.0) { v.remove(i); } } }
}
fn in_flight(r: &str) -> bool { IN_FLIGHT.lock().map(|v| v.iter().any(|x| x == r)).unwrap_or(true) }

/// 노드가 번호를 붙여 거절한 것 중 **거래를 만들기 전**이 확실한 것만(이때만 지급 기록을 지운다).
/// 근거: Ravencoin 은 Bitcoin Core 0.15 지갑을 이어받았다 — `sendmany` 는 CreateTransaction 실패를 RPC_WALLET_INSUFFICIENT_FUNDS(-6)로,
/// 인자·주소 오류를 -3·-5·-8 로, 잠김·암호를 -13·-14 로 **거래를 만들기 전에** 던진다. 반면 CommitTransaction 은 지갑에 먼저
/// 적은 뒤(AddToWallet) 장부 대기열에 넣으므로, 그 단계의 오류(-4 RPC_WALLET_ERROR 「Transaction commit failed」·-25·-26·-27 장부 거절)는
/// 이미 지갑에 거래가 생겼을 수 있다 → 「모름」으로 둔다(확인으로만 닫는다). JSON-RPC 자체 오류 중 부름을 읽지도 않은 것(-32700 파싱·-32600 요청·-32601 없는 명령·-32602 인자)만. -32603(내부 오류)은 모름.
pub fn definitely_unsent(code: i64) -> bool {
    matches!(code, -3 | -5 | -6 | -8 | -13 | -14 | -32700 | -32600 | -32601 | -32602)
}

/// 「안 나감」 판단(같은 지갑 · 동기화 · 빠짐없는 목록을 확인한 **뒤에** · 한 번 읽고 단정하지 않는다). first_missing = 처음 못 찾은 때(유닉스 초).
#[derive(Debug, PartialEq, Eq)]
pub enum Missing { Unsent, MarkNow, Wait }
pub fn missing_decision(age_secs: u64, first_missing: Option<u64>, now: u64, flying: bool) -> Missing {
    if flying || age_secs <= UNSENT_AFTER_SECS { return Missing::Wait; }
    match first_missing {
        Some(t) if now >= t + RECHECK_GAP_SECS => Missing::Unsent,
        Some(_) => Missing::Wait,
        None => Missing::MarkNow,
    }
}
fn now_secs() -> u64 { std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0) }
/// 이 결제가 다른 수단(BTC)으로 이미 냈거나 확인 중이면 RVN 으로 내지 않는다(교차 이중 결제 막기).
const OTHER_RAIL_SAY: &str = "이 결제는 이미 BTC로 냈거나 확인하는 중이에요. RVN으로 다시 내지 않아요.";

pub const UNSURE: &str = "PAYQR_UNSURE: ";
pub const REJECTED: &str = "PAYQR_REJECTED: ";
pub const NEED_PASS: &str = "NEED_PASS: ";
const UNSURE_SAY: &str = "전달됐는지 확인하지 못했어요. 새로 내지 말고 내 지갑 기록을 확인해 주세요.";
const NOT_SENT_SAY: &str = "노드가 이 결제를 받지 않았어요. RVN은 나가지 않았어요.";
const NO_FUNDS_SAY: &str = "RVN 잔액이 모자라요. 네트워크 수수료까지 함께 있어야 해요. RVN은 나가지 않았어요.";
const PASS_SAY: &str = "RVN을 보내려면 지갑 비밀번호가 필요해요.";

/// 이 주문의 이용료 요율(bps). 자산을 건네면 한 점(# · 1개)만 1%, 수량형은 0. 물건·서비스는 1%.
/// 한 점 판단은 경매·맞교환과 같은 한 정의(`auction::is_unique_asset` — `#` 앞뒤가 있고 맨 앞이 아니다).
pub fn fee_bps_for(asset: Option<&str>) -> u64 {
    match asset {
        Some(a) if !crate::auction::is_unique_asset(a) => 0,
        _ => FEE_BPS,
    }
}

/// (판매자 몫, 이용료). 이용료 0 = 면제(또는 수량형 자산).
pub fn split(price: u64, bps: u64) -> Result<(u64, u64), &'static str> {
    if !(MIN_PRICE_SATS..=MAX_PRICE_SATS).contains(&price) { return Err("가격이 너무 작아요. 최소 0.0015 RVN 이상이어야 보낼 수 있어요."); }
    let raw = ((price as u128 * bps as u128) / 10_000) as u64;
    let fee = raw.min(FEE_CAP_SATS);
    let fee = if fee < FEE_MIN_OUTPUT_SATS { 0 } else { fee };
    Ok((price - fee, fee))
}

/// 노드 sendmany 에 넣을 출력({주소: "x.xxxxxxxx"}). 판매자 주소가 운영자 주소면 하나로.
pub fn outputs(pay_to: &str, price: u64, bps: u64) -> Result<serde_json::Map<String, Value>, &'static str> {
    let (seller, fee) = split(price, bps)?;
    let mut m = serde_json::Map::new();
    if pay_to == PLATFORM_ADDRESS { m.insert(pay_to.into(), json!(amount_text(price))); return Ok(m); }
    m.insert(pay_to.into(), json!(amount_text(seller)));
    if fee > 0 { m.insert(PLATFORM_ADDRESS.into(), json!(amount_text(fee))); }
    Ok(m)
}
/// 사토시 → 「12.34500000」(노드는 글자 금액을 정확히 읽는다 — 소수 반올림 없음).
pub fn amount_text(sats: u64) -> String { format!("{}.{:08}", sats / 100_000_000, sats % 100_000_000) }

fn ref_ok(r: &str) -> bool { r.len() == 16 && r.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase()) }
fn sats_of(s: &str) -> Option<u64> { (!s.is_empty() && s.len() <= 20 && s.bytes().all(|b| b.is_ascii_digit())).then(|| s.parse().ok()).flatten() }
fn txid_ok(t: &str) -> bool { t.len() == 64 && t.bytes().all(|b| b.is_ascii_hexdigit()) }
fn asset_ok(a: &Option<String>) -> bool { a.as_ref().is_none_or(|a| !a.is_empty() && a.chars().count() <= 64 && !a.chars().any(char::is_control)) }
fn sats_from(amount: f64) -> Option<u64> { (amount.is_finite() && amount > 0.0).then(|| (amount * 1e8).round() as u64) }

/// 한 결제의 모든 것(값을 다시 나눈 결과까지) — 보낼 때와 확인할 때가 같은 것을 본다.
#[derive(Debug)]
struct Pay { pay_to: String, price: u64, seller: u64, fee: u64, bps: u64, pay_ref: String, lane: String, intent: Vec<u8> }
fn pay_of(pay_to: &str, price_sats: &str, pay_ref: &str, asset: &Option<String>) -> Result<Pay, String> {
    if !ref_ok(pay_ref) { return Err(format!("{REJECTED}결제 QR을 읽지 못했어요. 판매자에게 다시 보여 달라고 해 주세요.")); }
    if !pay_to.starts_with('R') || pay_to.len() > 40 { return Err(format!("{REJECTED}판매자 받을 주소(R로 시작)를 확인해 주세요.")); }
    if !asset_ok(asset) { return Err(format!("{REJECTED}결제 QR을 읽지 못했어요. 판매자에게 다시 보여 달라고 해 주세요.")); }
    let price = sats_of(price_sats).ok_or_else(|| format!("{REJECTED}결제 금액을 다시 확인해 주세요."))?;
    let bps = fee_bps_for(asset.as_deref());
    let (seller, fee) = split(price, bps).map_err(|e| format!("{REJECTED}{e}"))?;
    let intent = serde_json::to_vec(&json!(["payqr", pay_to, price, asset])).map_err(|_| format!("{REJECTED}지급 내용 오류"))?;
    Ok(Pay { pay_to: pay_to.into(), price, seller, fee, bps, pay_ref: pay_ref.into(), lane: format!("payqr-{pay_ref}"), intent })
}

/// 내 노드 거래 목록에서 이 결제로 나간 거래를 찾는다 — 판매자 줄(값−이용료)과, 이용료가 있으면 같은 거래의 운영자 줄까지.
/// `used` = 이미 다른 결제의 영수증이 된 거래(증거로 다시 쓰지 않는다) · `since` = 이 결제 기록을 남긴 때(유닉스 초, 앞뒤 1분 여유).
/// 돌려줌: (거래 번호, 확인 수, 버려짐).
pub fn find_sent(list: &Value, p_to: &str, seller: u64, fee: u64, price: u64, since: i64, used: &[String]) -> Option<(String, i64, bool)> {
    let rows: Vec<&Value> = list.as_array().into_iter().flatten().filter(|r| r["category"].as_str() == Some("send") && r.get("asset_name").is_none()).collect();
    let out = |r: &Value| sats_from(-r["amount"].as_f64().unwrap_or(0.0));
    let mut hits: Vec<(String, i64, bool)> = Vec::new();
    for r in &rows {
        let Some(txid) = r["txid"].as_str().filter(|t| txid_ok(t)) else { continue };
        if used.iter().any(|u| u == txid) || hits.iter().any(|h| h.0 == txid) { continue; }
        if r["time"].as_i64().unwrap_or(0) < since - 60 { continue; }
        if r["address"].as_str() != Some(p_to) { continue; }
        let whole = p_to == PLATFORM_ADDRESS;
        if out(r) != Some(if whole { price } else { seller }) { continue; }
        if !whole && fee > 0 && !rows.iter().any(|x| x["txid"].as_str() == Some(txid) && x["address"].as_str() == Some(PLATFORM_ADDRESS) && out(x) == Some(fee)) { continue; }
        hits.push((txid.to_string(), r["confirmations"].as_i64().unwrap_or(0), r["abandoned"].as_bool().unwrap_or(false)));
    }
    // 살아 있는 것(확인 수 0 이상 · 버려지지 않음)을 먼저.
    hits.sort_by_key(|h| (h.1 < 0 || h.2, -h.1));
    hits.into_iter().next()
}

/// 낼 때의 지갑 표시: 「식별값(씨앗 지문 — 열쇠 아님) 거래수」.
async fn wallet_mark() -> Option<String> {
    let id = crate::arcade_money::wallet_id().await.ok().filter(|i| !i.is_empty())?;
    let n = call_rpc("getwalletinfo", json!([])).await.ok()?["txcount"].as_u64()?;
    Some(format!("{id} {n}"))
}
/// 낼 때와 같은 지갑이고 그 뒤로 거래 기록이 줄지 않았나. 하나라도 모르면 아니다.
fn same_wallet(then: Option<&str>, now: Option<&str>) -> bool {
    let cut = |s: Option<&str>| s.and_then(|s| s.trim().split_once(' ').and_then(|(i, n)| Some((i.to_string(), n.parse::<u64>().ok()?)))).filter(|x| !x.0.is_empty());
    matches!((cut(then), cut(now)), (Some(a), Some(b)) if a.0 == b.0 && b.1 >= a.1)
}

enum Resolved { Sent(String), Unsent, Unknown }
/// 결과를 모르는 이 결제를 사실로만 닫아 본다.
/// · 영수증이 있으면 보냄(망가졌으면 모름) · 기록도 영수증도 없으면 러스트가 보낸 적 없음(기록은 sendmany 전에 남는다) = 안 나감.
/// · 남은 기록: 내 노드 거래 목록에서 찾으면 보냄 · 4분이 지났고 처음 못 찾은 뒤 30초 넘게 지나 다시 읽어도 없고 지금 보내는 중이 아니면 안 나감.
async fn resolve(p: &Pay) -> Result<Resolved, String> {
    let dir = crate::paths::app_file("payouts");
    let Some((_, age)) = crate::payout_guard::pending(&dir, &p.lane) else {
        if dir.join(format!("{}.pending", p.lane)).exists() { return Ok(Resolved::Unknown); }
        return Ok(match crate::payout_guard::receipt_any(&dir, &p.lane, &p.pay_ref) {
            Ok(Some(t)) => Resolved::Sent(t),
            Ok(None) => Resolved::Unsent,
            Err(_) => Resolved::Unknown,
        });
    };
    // 500줄에서 끊지 않고 끝까지 넘겨 읽는다(못 읽으면 모름).
    let Some(list) = crate::arcade_money::all_rows().await.map(Value::Array) else { return Ok(Resolved::Unknown) };
    let since = now_secs().saturating_sub(age.as_secs()) as i64;
    let used = crate::payout_guard::receipt_txids(&dir, "payqr-");
    let settle = |tx: Option<&str>| crate::payout_guard::settle_pending(&dir, &p.lane, &p.pay_ref, &p.intent, tx);
    let mark = dir.join(format!("{}.notfound", p.lane));
    match find_sent(&list, &p.pay_to, p.seller, p.fee, p.price, since, &used) {
        Some((txid, conf, abandoned)) if conf >= 0 && !abandoned => {
            settle(Some(&txid)).map_err(|_| format!("{UNSURE}{UNSURE_SAY}"))?;
            let _ = std::fs::remove_file(&mark);
            Ok(Resolved::Sent(txid))
        }
        // 충돌·버려진 거래 — 나갔다고도, 안 나갔다고도 단정하지 않는다.
        Some(_) => { let _ = std::fs::remove_file(&mark); Ok(Resolved::Unknown) }
        None => {
            // 「기록에 없다」는 낸 바로 그 지갑을, 장부 끝까지 따라온 노드에서, 빠짐없이 봤을 때만 뜻이 있다. 아니면 모름(안 나갔다고 풀지 않는다).
            let kept = std::fs::read_to_string(dir.join(format!("{}.wallet", p.lane))).ok();
            if !same_wallet(kept.as_deref(), wallet_mark().await.as_deref()) || !crate::arcade_money::synced().await { let _ = std::fs::remove_file(&mark); return Ok(Resolved::Unknown); }
            // 이 기록보다 먼저 적힌 「못 찾음」(지우지 못하고 남은 옛 것)은 쓰지 않는다.
            let born = now_secs().saturating_sub(age.as_secs());
            let first = std::fs::read_to_string(&mark).ok().and_then(|t| t.trim().parse::<u64>().ok()).filter(|t| *t >= born);
            match missing_decision(age.as_secs(), first, now_secs(), in_flight(&p.pay_ref)) {
                Missing::Unsent => {
                    settle(None).map_err(|_| format!("{UNSURE}{UNSURE_SAY}"))?;
                    let _ = std::fs::remove_file(&mark);
                    Ok(Resolved::Unsent)
                }
                Missing::MarkNow => { let _ = crate::payout_guard::atomic_write(&mark, now_secs().to_string().as_bytes()); Ok(Resolved::Unknown) }
                Missing::Wait => Ok(Resolved::Unknown),
            }
        }
    }
}

/// 노드의 번호 붙은 거절 → 사람 말(영어 원문을 화면에 올리지 않는다). -13 = 지갑이 잠겨 있다.
fn rejected_say(code: i64, had_pass: bool) -> String {
    match code {
        -13 if !had_pass => format!("{NEED_PASS}{PASS_SAY}"),
        -14 => format!("{REJECTED}암호가 맞지 않습니다."),
        -6 => format!("{REJECTED}{NO_FUNDS_SAY}"),
        c if definitely_unsent(c) => format!("{REJECTED}{NOT_SENT_SAY}"),
        _ => format!("{UNSURE}{UNSURE_SAY}"),
    }
}

/// 손님: 결제 QR 값을 RVN 으로 낸다(한 거래 — 판매자 몫 + 이용료). 화면은 먼저 결제 확인 시트를 지난다.
#[tauri::command]
pub async fn pay_qr_rvn(pay_to: String, price_sats: String, pay_ref: String, asset: Option<String>, passphrase: Option<String>) -> Result<Value, String> {
    let p = pay_of(&pay_to, &price_sats, &pay_ref, &asset)?;
    let outs = outputs(&p.pay_to, p.price, p.bps).map_err(|e| format!("{REJECTED}{e}"))?;
    let addr = crate::send::check_address(p.pay_to.clone()).await.map_err(|_| format!("{REJECTED}{NOT_SENT_SAY}"))?;
    if !addr["valid"].as_bool().unwrap_or(false) { return Err(format!("{REJECTED}판매자 받을 주소(R로 시작)를 확인해 주세요.")); }
    // 내 지갑 주소로 된 QR(판매자 화면이 아니라 내 QR 을 읽었다)은 내지 않는다 — 이용료만 나가고 돈이 돌아온다.
    if addr["is_mine"].as_bool().unwrap_or(false) { return Err(format!("{REJECTED}내 지갑 주소로 된 결제 QR이에요. 판매자 화면의 QR을 읽어 주세요.")); }
    let had_pass = passphrase.is_some();
    let dir = crate::paths::app_file("payouts");
    if crate::payout_guard::touched(&dir, &[format!("btcpay-{}", p.pay_ref)], &p.pay_ref) { return Err(format!("{REJECTED}{OTHER_RAIL_SAY}")); }
    // 같은 결제가 결과를 모르는 채 남아 있으면 먼저 노드 기록으로 닫는다(비밀번호를 열기 전에 — 읽기만).
    if crate::payout_guard::pending(&dir, &p.lane).is_some() {
        match resolve(&p).await? {
            Resolved::Sent(txid) => return Ok(json!({ "txid": txid, "sellerSats": p.seller.to_string(), "feeSats": p.fee.to_string(), "replayed": true })),
            Resolved::Unsent => {}
            Resolved::Unknown => return Err(format!("{UNSURE}{UNSURE_SAY}")),
        }
    }
    let sent = crate::send::with_unlocked(passphrase, || async {
        // 어느 지갑으로 냈는지 먼저 적는다(없으면 나중에 「안 나감」으로 닫지 않는다).
        if crate::payout_guard::pending(&dir, &p.lane).is_none() {
            if let Some(m) = wallet_mark().await { let _ = crate::payout_guard::atomic_write(&dir.join(format!("{}.wallet", p.lane)), m.as_bytes()); }
        }
        let guard = match crate::payout_guard::begin(&dir, &p.lane, &p.pay_ref, &p.intent) {
            Ok(crate::payout_guard::Begin::Done(txid)) => return Ok(txid),
            Ok(crate::payout_guard::Begin::New(g)) => g,
            Err(_) => return Err(format!("{UNSURE}{UNSURE_SAY}")),
        };
        // 앞 결제의 「못 찾음」 표시는 새 기록과 상관없다 — 지운다(못 지워도 resolve 가 기록보다 오래된 것은 버린다).
        let _ = std::fs::remove_file(dir.join(format!("{}.notfound", p.lane)));
        let _flying = Flight::take(&p.pay_ref);
        match call_rpc_detailed("sendmany", json!(["", Value::Object(outs)])).await {
            Ok(v) => match v.as_str().filter(|t| txid_ok(t)) {
                Some(txid) => {
                    // 영수증을 못 남겨도 돈은 나갔다 — 기록(결과 모름)은 남아 다시 보내지 않는다.
                    if guard.complete(txid).is_err() { return Ok(txid.to_string()); }
                    crate::refund::remember_ours(txid);
                    Ok(txid.to_string())
                }
                None => Err(format!("{UNSURE}{UNSURE_SAY}")),
            },
            // 거래를 만들기 전의 번호 붙은 거절만(definitely_unsent) 기록을 지운다. 나머지 번호는 「모름」 — 기록을 남긴다.
            Err(f) if f.code.is_some_and(definitely_unsent) => {
                let _ = guard.abandon_unsent();
                Err(rejected_say(f.code.unwrap_or(0), had_pass))
            }
            // 시간 초과·끊김·닿지 못함 — 단정하지 않는다. 기록을 남긴다(다시 보내지 않는다).
            Err(_) => Err(format!("{UNSURE}{UNSURE_SAY}")),
        }
    }).await;
    match sent {
        Ok(txid) => Ok(json!({ "txid": txid, "sellerSats": p.seller.to_string(), "feeSats": p.fee.to_string() })),
        Err(e) if e.starts_with(UNSURE) || e.starts_with(REJECTED) || e.starts_with(NEED_PASS) => Err(e),
        // 여기 오는 것은 잠금 풀기 단계(보내기 전)의 오류뿐이다.
        Err(e) if !had_pass && e.contains("암호가 필요") => Err(format!("{NEED_PASS}{PASS_SAY}")),
        Err(e) if e.contains("암호가 맞지") => Err(format!("{REJECTED}암호가 맞지 않습니다.")),
        Err(_) => Err(format!("{REJECTED}{NOT_SENT_SAY}")),
    }
}

/// 손님: 결제 확인 창에 보일 네트워크 수수료 어림(사토시 글자). 노드가 같은 출력으로 거래를 채워 보기만 한다(서명·보내기 없음).
/// 잔액이 모자라면 `PAYQR_REJECTED: ` 로 미리 알린다. 그 밖에 못 구하면 오류(화면은 「노드가 정해요」로 둔다).
#[tauri::command]
pub async fn pay_qr_rvn_fee_estimate(pay_to: String, price_sats: String, pay_ref: String, asset: Option<String>) -> Result<String, String> {
    let p = pay_of(&pay_to, &price_sats, &pay_ref, &asset)?;
    let outs = outputs(&p.pay_to, p.price, p.bps).map_err(|e| format!("{REJECTED}{e}"))?;
    let raw = call_rpc("createrawtransaction", json!([[], Value::Object(outs)])).await.map_err(|_| "수수료를 어림하지 못했어요.".to_string())?;
    match call_rpc_detailed("fundrawtransaction", json!([raw])).await {
        Ok(v) => v["fee"].as_f64().and_then(|f| (f.is_finite() && f >= 0.0).then(|| ((f * 1e8).round() as u64).to_string())).ok_or_else(|| "수수료를 어림하지 못했어요.".to_string()),
        Err(f) if matches!(f.code, Some(-4) | Some(-6)) => Err(format!("{REJECTED}{NO_FUNDS_SAY}")),
        Err(_) => Err("수수료를 어림하지 못했어요.".into()),
    }
}

/// 손님: 「전달 확인 필요」였던 결제가 어떻게 됐나. sent(거래 번호) · unsent(다시 내도 된다) · unknown(아직 모름).
#[tauri::command]
pub async fn pay_qr_rvn_check(pay_to: String, price_sats: String, pay_ref: String, asset: Option<String>) -> Result<Value, String> {
    let p = pay_of(&pay_to, &price_sats, &pay_ref, &asset)?;
    let dir = crate::paths::app_file("payouts");
    // 영수증을 먼저 — 읽지 못하거나 내용이 다르면 「모름」(안 나감으로 떨어지지 않는다).
    match crate::payout_guard::receipt(&dir, &p.lane, &p.pay_ref, &p.intent) {
        Ok(Some(txid)) => return Ok(json!({ "state": "sent", "txid": txid })),
        Ok(None) => {}
        Err(_) => return Ok(json!({ "state": "unknown" })),
    }
    Ok(match resolve(&p).await? {
        Resolved::Sent(txid) => json!({ "state": "sent", "txid": txid }),
        Resolved::Unsent => json!({ "state": "unsent" }),
        Resolved::Unknown => json!({ "state": "unknown" }),
    })
}

/// listtransactions 한 줄 → (txid, 확인 수, 사토시). 그 주소로 받은 RVN 줄만 · 충돌(음수)·버려진 거래는 뺀다.
pub fn receipts_from(list: &Value, address: &str) -> Vec<Value> {
    let mut by: Vec<(String, i64, Vec<u64>)> = Vec::new();
    for row in list.as_array().into_iter().flatten() {
        if row["category"].as_str() != Some("receive") || row["address"].as_str() != Some(address) { continue; }
        if row.get("asset_name").is_some() { continue; }
        let conf = row["confirmations"].as_i64().unwrap_or(-1);
        if conf < 0 || row["abandoned"].as_bool().unwrap_or(false) { continue; }
        let (Some(txid), Some(sats)) = (row["txid"].as_str(), row["amount"].as_f64().and_then(sats_from)) else { continue };
        if !txid_ok(txid) { continue; }
        match by.iter_mut().find(|(t, _, _)| t == txid) {
            Some(e) => e.2.push(sats),
            None => by.push((txid.to_string(), conf, vec![sats])),
        }
    }
    by.into_iter().map(|(txid, c, s)| json!({ "txid": txid, "confirmations": c, "sats": s })).collect()
}

/// 판매자: 내 RVN 받는 주소로 들어온 거래(최근 500줄). 노드를 못 읽으면 실패 — 화면은 「지갑 내역에서 확인」으로 둔다.
#[tauri::command]
pub async fn pay_qr_rvn_receipts(address: String) -> Result<Value, String> {
    if !address.starts_with('R') || address.len() > 40 { return Err("주소를 확인해 주세요.".into()); }
    let list = call_rpc("listtransactions", json!(["*", 500, 0, true])).await?;
    Ok(Value::Array(receipts_from(&list, &address)))
}

/// 거래 출력 중 운영자 주소로 간 RVN 합(사토시). 「이용료 빠짐」 알림에만 쓴다 — 받음 판정과는 무관하다.
pub fn fee_paid_in(decoded: &Value) -> u64 {
    decoded["vout"].as_array().into_iter().flatten()
        .filter(|o| o["scriptPubKey"]["addresses"].as_array().is_some_and(|a| a.len() == 1 && a[0].as_str() == Some(PLATFORM_ADDRESS)))
        .filter(|o| o["scriptPubKey"]["asset"].is_null())
        .filter_map(|o| o["value"].as_f64().and_then(sats_from))
        .sum()
}

/// 판매자: 받은 거래에 레이븐볼트 이용료 출력이 얼마 있었나(내 노드가 아는 거래만).
#[tauri::command]
pub async fn pay_qr_rvn_tx_fee(txid: String) -> Result<String, String> {
    if !txid_ok(&txid) { return Err("거래 번호를 확인해 주세요.".into()); }
    let tx = call_rpc("gettransaction", json!([txid, true])).await?;
    let hex = tx["hex"].as_str().ok_or("거래를 읽지 못했어요.")?;
    let decoded = call_rpc("decoderawtransaction", json!([hex])).await?;
    Ok(fee_paid_in(&decoded).to_string())
}

/// 판매자: 저장된 결제 QR 의 RVN 주소가 **지금 지갑** 것인가(지갑을 바꾼 뒤 옛 지갑 QR 을 띄우지 않는다). 주소마다 true/false/null(모름).
#[tauri::command]
pub async fn pay_qr_mine(addresses: Vec<String>) -> Result<Value, String> {
    if addresses.len() > 12 { return Err("주소가 너무 많아요.".into()); }
    let mut out = Vec::new();
    for a in addresses {
        if !a.starts_with('R') || a.len() > 40 { out.push(Value::Bool(false)); continue; }
        out.push(match crate::send::check_address(a).await {
            Ok(v) if v["valid"].as_bool() == Some(true) => Value::Bool(v["is_mine"].as_bool().unwrap_or(false)),
            Ok(_) => Value::Bool(false),
            Err(_) => Value::Null,
        });
    }
    Ok(Value::Array(out))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 다른_지갑이거나_모르면_안_나갔다고_하지_않는다() {
        assert!(same_wallet(Some("ab 10"), Some("ab 10")) && same_wallet(Some("ab 10"), Some("ab 12")));
        for (a, b) in [(None, Some("ab 10")), (Some("ab 10"), None), (Some("ab 10"), Some("cd 10")), (Some("ab 10"), Some("ab 9")), (Some(" 10"), Some(" 10")), (Some("ab"), Some("ab 10"))] { assert!(!same_wallet(a, b), "{a:?} {b:?}"); }
        // 닫기 판단보다 지갑·동기화 확인이 먼저
        let src = include_str!("pay_qr.rs");
        let f = &src[src.find("async fn resolve(").unwrap()..];
        assert!(f.find("all_rows()").unwrap() < f.find("same_wallet(").unwrap() && f.find("synced()").unwrap() < f.find("match missing_decision(").unwrap());
        assert!(!f[..f.find("fn rejected_say").unwrap()].contains("\"listtransactions\""));
    }

    #[test]
    fn split_matches_used_goods_rule() {
        // 1 RVN → 0.01 RVN 이용료(면제선 딱), 0.99 RVN → 면제.
        assert_eq!(split(100_000_000, FEE_BPS).unwrap(), (99_000_000, 1_000_000));
        assert_eq!(split(99_000_000, FEE_BPS).unwrap(), (99_000_000, 0));
        assert_eq!(split(MIN_PRICE_SATS, FEE_BPS).unwrap(), (MIN_PRICE_SATS, 0));
        assert!(split(MIN_PRICE_SATS - 1, FEE_BPS).is_err());
        // 내림
        assert_eq!(split(123_456_789, FEE_BPS).unwrap(), (123_456_789 - 1_234_567, 1_234_567));
        // 상한 500 RVN
        assert_eq!(split(100_000 * 100_000_000, FEE_BPS).unwrap().1, FEE_CAP_SATS);
    }

    #[test]
    fn outputs_are_exact_text() {
        let m = outputs("RXissueAssetXXXXXXXXXXXXXXXXXhhZGt", 1_000_000_000, FEE_BPS).unwrap();
        assert_eq!(m["RXissueAssetXXXXXXXXXXXXXXXXXhhZGt"], json!("9.90000000"));
        assert_eq!(m[PLATFORM_ADDRESS], json!("0.10000000"));
        let m = outputs("RXissueAssetXXXXXXXXXXXXXXXXXhhZGt", 50_000_000, FEE_BPS).unwrap();
        assert_eq!(m.len(), 1, "면제면 판매자 출력 하나");
        let m = outputs(PLATFORM_ADDRESS, 1_000_000_000, FEE_BPS).unwrap();
        assert_eq!(m[PLATFORM_ADDRESS], json!("10.00000000"));
        assert_eq!(amount_text(1), "0.00000001");
    }

    #[test]
    fn receipts_only_this_address_and_rvn() {
        let a = "RXissueAssetXXXXXXXXXXXXXXXXXhhZGt";
        let list = json!([
            {"category":"receive","address":a,"amount":9.9,"txid":"a".repeat(64),"confirmations":0},
            {"category":"receive","address":a,"amount":1.0,"txid":"a".repeat(64),"confirmations":0},
            {"category":"receive","address":"Rother","amount":9.9,"txid":"b".repeat(64),"confirmations":3},
            {"category":"send","address":a,"amount":-1.0,"txid":"c".repeat(64),"confirmations":3},
            {"category":"receive","address":a,"amount":5.0,"txid":"d".repeat(64),"confirmations":2,"asset_name":"X"},
            // 충돌(이중 지불로 밀려남) · 버려진 거래는 받은 것이 아니다.
            {"category":"receive","address":a,"amount":9.9,"txid":"e".repeat(64),"confirmations":-3},
            {"category":"receive","address":a,"amount":9.9,"txid":"f".repeat(64),"confirmations":0,"abandoned":true},
        ]);
        let r = receipts_from(&list, a);
        assert_eq!(r.len(), 1);
        assert_eq!(r[0]["sats"], json!([990_000_000u64, 100_000_000u64]));
        assert_eq!(r[0]["confirmations"], json!(0));
    }

    #[test]
    fn asset_orders_follow_the_asset_rule() {
        // 물건·서비스 = 1% · 한 점(#) 자산 = 1% · 수량형 자산 = 0(운영자 출력 없음).
        assert_eq!(fee_bps_for(None), FEE_BPS);
        assert_eq!(fee_bps_for(Some("PLAYX#001")), FEE_BPS);
        assert_eq!(fee_bps_for(Some("PLAYX")), 0);
        assert_eq!(fee_bps_for(Some("PLAYX/GOLD")), 0);
        assert_eq!(fee_bps_for(Some("#KYC")), 0, "맨 앞 # 는 자격 자산 — 한 점 아님");
        let seller = "RXissueAssetXXXXXXXXXXXXXXXXXhhZGt";
        let m = outputs(seller, 1_000_000_000, fee_bps_for(Some("PLAYX"))).unwrap();
        assert_eq!(m.len(), 1);
        assert_eq!(m[seller], json!("10.00000000"));
        let m = outputs(seller, 1_000_000_000, fee_bps_for(Some("PLAYX#001"))).unwrap();
        assert_eq!(m[PLATFORM_ADDRESS], json!("0.10000000"));
        // 내용(intent)에 자산이 들어간다 — 같은 ref 에 다른 자산으로 다시 보내지 못한다.
        let a = pay_of(seller, "1000000000", "0123456789abcdef", &None).unwrap();
        let b = pay_of(seller, "1000000000", "0123456789abcdef", &Some("PLAYX".into())).unwrap();
        assert_ne!(a.intent, b.intent);
        assert_eq!(a.lane, "payqr-0123456789abcdef");
        assert_eq!((b.seller, b.fee), (1_000_000_000, 0));
        assert!(pay_of(seller, "1000000000", "0123456789abcdef", &Some("".into())).unwrap_err().starts_with(REJECTED));
    }

    #[test]
    fn finds_the_sent_payment_in_my_node_history() {
        let seller = "RXissueAssetXXXXXXXXXXXXXXXXXhhZGt";
        let t1 = "1".repeat(64); let t2 = "2".repeat(64); let t3 = "3".repeat(64);
        let list = json!([
            // 옛 거래(기록 전) — 치지 않는다.
            {"category":"send","address":seller,"amount":-9.9,"txid":t3,"confirmations":5,"time":1000},
            {"category":"send","address":PLATFORM_ADDRESS,"amount":-0.1,"txid":t3,"confirmations":5,"time":1000},
            // 이용료 줄이 없는 같은 값 — 이 결제가 아니다.
            {"category":"send","address":seller,"amount":-9.9,"txid":t2,"confirmations":0,"time":5000},
            // 이 결제.
            {"category":"send","address":seller,"amount":-9.9,"txid":t1,"confirmations":0,"time":5000},
            {"category":"send","address":PLATFORM_ADDRESS,"amount":-0.1,"txid":t1,"confirmations":0,"time":5000},
        ]);
        assert_eq!(find_sent(&list, seller, 990_000_000, 10_000_000, 1_000_000_000, 4000, &[]).map(|h| h.0), Some(t1.clone()));
        // 이미 다른 결제의 영수증이면 증거로 다시 쓰지 않는다.
        assert_eq!(find_sent(&list, seller, 990_000_000, 10_000_000, 1_000_000_000, 4000, std::slice::from_ref(&t1)), None);
        // 이용료 0(수량형 자산)이면 판매자 줄만 본다.
        assert!(find_sent(&list, seller, 990_000_000, 0, 990_000_000, 4000, &[]).is_some());
        // 충돌한 거래는 (번호, 음수, _) 로 돌려준다 — 부르는 쪽이 「모름」으로 둔다.
        let conflicted = json!([
            {"category":"send","address":seller,"amount":-9.9,"txid":t1,"confirmations":-2,"time":5000},
            {"category":"send","address":PLATFORM_ADDRESS,"amount":-0.1,"txid":t1,"confirmations":-2,"time":5000},
        ]);
        assert_eq!(find_sent(&conflicted, seller, 990_000_000, 10_000_000, 1_000_000_000, 4000, &[]).map(|h| h.1), Some(-2));
    }

    #[test]
    fn unsent_needs_two_reads_and_no_send_in_flight() {
        let old = UNSENT_AFTER_SECS + 1;
        assert_eq!(missing_decision(UNSENT_AFTER_SECS, None, 1000, false), Missing::Wait, "4분 전에는 기다린다");
        assert_eq!(missing_decision(old, None, 1000, false), Missing::MarkNow, "처음 못 찾음 — 적어만 둔다");
        assert_eq!(missing_decision(old, Some(1000), 1029, false), Missing::Wait, "30초 전 다시 읽기는 단정하지 않는다");
        assert_eq!(missing_decision(old, Some(1000), 1030, false), Missing::Unsent);
        assert_eq!(missing_decision(old, Some(1000), 5000, true), Missing::Wait, "보내는 중이면 닫지 않는다");
        let _f = Flight::take("0123456789abcdef");
        assert!(in_flight("0123456789abcdef"));
        drop(_f);
        assert!(!in_flight("0123456789abcdef"));
    }

    #[test]
    fn only_pre_creation_rpc_errors_release() {
        for c in [-3, -5, -6, -8, -13, -14, -32600, -32601, -32602, -32700] { assert!(definitely_unsent(c), "{c}"); }
        // 지갑에 먼저 적은 뒤의 실패(커밋·장부 거절)·내부 오류는 모름.
        for c in [-1, -4, -25, -26, -27, -28, -32603, -32650, -90_001] {
            assert!(!definitely_unsent(c), "{c}");
            assert!(rejected_say(c, true).starts_with(UNSURE), "{c}");
        }
    }

    #[test]
    fn rejections_never_show_raw_english_and_carry_markers() {
        assert!(rejected_say(-13, false).starts_with(NEED_PASS));
        assert!(rejected_say(-13, true).starts_with(REJECTED));
        assert!(rejected_say(-6, true).starts_with(REJECTED));
        for code in [-3, -5, -6, -8, -13, -14] {
            let s = rejected_say(code, true);
            assert!(!s.chars().any(|c| c.is_ascii_lowercase()), "{s}");
        }
        assert!(!UNSURE_SAY.chars().any(|c| c.is_ascii_lowercase()));
    }

    #[test]
    fn fee_output_is_read_from_the_decoded_tx() {
        let d = json!({"vout":[
            {"value":9.9,"scriptPubKey":{"addresses":["RXissueAssetXXXXXXXXXXXXXXXXXhhZGt"]}},
            {"value":0.1,"scriptPubKey":{"addresses":[PLATFORM_ADDRESS]}},
            {"value":0.0,"scriptPubKey":{"addresses":[PLATFORM_ADDRESS],"asset":{"name":"X","amount":1}}},
        ]});
        assert_eq!(fee_paid_in(&d), 10_000_000);
        assert_eq!(fee_paid_in(&json!({"vout":[]})), 0);
    }

    #[test]
    fn refs_are_strict() {
        assert!(ref_ok("0123456789abcdef"));
        assert!(!ref_ok("0123456789ABCDEF"));
        assert!(!ref_ok("0123456789abcde"));
        assert!(!ref_ok("../../etc/passwd0"));
    }
}
