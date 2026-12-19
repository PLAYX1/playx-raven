//! 결제 QR(물건·서비스 값) — RVN 쪽. BTC 쪽은 `btc.rs` `btc_pay_order`.
//!
//! 12-03 대표 결정: 손님은 RVN(기본)으로 낸다. 이용료는 **값 안에서**(중고 거래 used/deal.ts · 화면
//! core/market/btc-pay.ts `rvnPaySplit` 과 같은 규칙): 이용료 = floor(값 × 요율), 상한 500 RVN, 0.01 RVN 미만이면 면제(출력 없음).
//! 요율(12-03 대표 결정 · 법률 자문): 물건·서비스 = 1% · 자산을 건네는 주문이면 한 점(# · 1개)만 1%, 수량형 자산은 0(이용료 출력 없음).
//! 판매자 몫 = 값 − 이용료. 값이 0.0015 RVN 미만이면 판매자 출력이 쓸 수 없는 잔돈이라 거절.
//!
//! 🔴 화면이 준 판매자 몫·이용료를 믿지 않는다 — 값·받는 주소·자산 이름만 받아 여기서 다시 나눈다.
//! 🔴 같은 결제 번호(ref)는 한 번만 보낸다 — 결제마다 칸(`payqr-<ref>`)을 따로 둔 `payout_guard` + 오락실 결제(arcade_money.rs)와 같은 방식:
//!    · 거래를 채우고 서명한 뒤, **보내기 전에** 서명본·거래 번호·그 거래에 쓴 내 주소를 `payqr-<ref>.tx` 에 남긴다. 못 남기면 보내지 않는다.
//!    · 노드가 또렷이 거절했을 때만 기록을 지운다. 그 밖은 「전달 확인 필요」 — 다시 낼 때는 **그 서명본 그대로만** 다시 전한다(두 번 나갈 수 없다).
//!    · 남은 기록은 거래 번호로 닫는다: 있으면 보냄 · 그 동전을 다른 거래가 60번 확인되도록 써 버렸으면 안 나감 · 다른 지갑이거나 모르면 모름.
//!    · 서명본이 없는 예전 기록(0.9.85 앞의 `sendmany`)은 거래 목록에서 찾으면 보냄, **못 찾아도 안 나갔다고 풀지 않는다**(사람이 내 지갑 기록으로 확인한다).
//!
//! 판매자 받음 확인(`pay_qr_rvn_receipts`)은 내 노드의 거래 목록에서 그 주소로 들어온 출력만 읽는다(바깥 서버 없음).
//! 충돌·버려진 거래(확인 수 음수·abandoned)는 받은 것으로 치지 않는다.
//!
//! 화면이 알아보는 표지(번역 전 글 앞머리 — 화면은 이것만 보고 가른다):
//!   `PAYQR_UNSURE: ` 전달됐는지 모름(다시 내지 말 것) · `PAYQR_REJECTED: ` 안 나갔다 · `NEED_PASS: ` 지갑 비밀번호가 필요하다.

use serde_json::{json, Value};

use crate::auction_desk::PLATFORM_ADDRESS;
use crate::arcade_money::{broadcast, fate, fund, sign, Fate, Flight, Sent, Signed};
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

/// 받는 주소의 겉모양(R로 시작). regtest 시험 빌드만 가짜 사슬 주소(m·n)도 받는다 — 기본 빌드에는 그 길이 없다.
fn r_shape(a: &str) -> bool { a.len() <= 40 && (a.starts_with('R') || cfg!(feature = "regtest-harness")) }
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
    if !r_shape(pay_to) { return Err(format!("{REJECTED}판매자 받을 주소(R로 시작)를 확인해 주세요.")); }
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

/// 서명본을 새로 만든다(덮어쓰지 않는다). 남은 기록(.pending)이 없을 때만 부른다 — 그때 남아 있는 서명본은 보내지 않았거나(기록이 보내기보다 먼저다)
/// 노드가 거절했거나 다른 거래에 밀린 것이다. 그래도 지우지 않고 내용 이름으로 옆에 둔다.
fn keep_signed(dir: &std::path::Path, lane: &str, bytes: &[u8]) -> Result<(), String> {
    let path = tx_path(dir, lane);
    if std::fs::symlink_metadata(&path).is_ok_and(|m| m.is_file()) {
        let old = std::fs::read(&path).map_err(|_| "기록 읽기 실패")?;
        std::fs::rename(&path, dir.join(format!("{lane}.tx-{}", &crate::arcade_money::sha_hex(&old)[..16]))).map_err(|_| "기록 옮기기 실패")?;
    }
    crate::payout_guard::create_new(&path, bytes)
}
fn tx_path(dir: &std::path::Path, lane: &str) -> std::path::PathBuf { dir.join(format!("{lane}.tx")) }
/// 이 결제의 출력(판매자 몫 · 이용료). 판매자 주소가 운영자 주소면 하나로.
fn outs_of(p: &Pay) -> Vec<(String, u64)> {
    if p.pay_to == PLATFORM_ADDRESS { return vec![(p.pay_to.clone(), p.price)]; }
    let mut o = vec![(p.pay_to.clone(), p.seller)];
    if p.fee > 0 { o.push((PLATFORM_ADDRESS.into(), p.fee)); }
    o
}
enum Resolved { Sent(String), Unsent, Resend(Box<Signed>), Unknown }
/// 결과를 모르는 이 결제를 사실로만 닫아 본다(읽기만 — 보내지 않는다).
/// 영수증이 있으면 보냄(망가졌으면 모름) · 기록도 영수증도 없으면 보낸 적 없음(기록은 보내기 전에 남는다).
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
    if crate::arcade_money::flying(&p.lane) { return Ok(Resolved::Unknown); }
    let settle = |tx: Option<&str>| crate::payout_guard::settle_pending(&dir, &p.lane, &p.pay_ref, &p.intent, tx).map_err(|_| format!("{UNSURE}{UNSURE_SAY}"));
    match std::fs::read(tx_path(&dir, &p.lane)) {
        Ok(b) => {
            let Some(c) = serde_json::from_slice::<Signed>(&b).ok().filter(|c| c.outs == outs_of(p)) else { return Ok(Resolved::Unknown) };
            Ok(match fate(&c, age).await {
                Fate::Alive => { settle(Some(&c.txid))?; Resolved::Sent(c.txid) }
                Fate::Dead => { settle(None)?; Resolved::Unsent }
                Fate::Resend => Resolved::Resend(Box::new(c)),
                Fate::OtherWallet | Fate::Unsure => Resolved::Unknown,
            })
        }
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Ok(Resolved::Unknown),
        // 예전 기록: 거래 번호도 서명본도 없다. 끝까지 넘겨 읽어 찾은 것만 믿는다.
        Err(_) => {
            let Some(list) = crate::arcade_money::all_rows().await.map(Value::Array) else { return Ok(Resolved::Unknown) };
            let used = crate::payout_guard::receipt_txids(&dir, "payqr-");
            match find_sent(&list, &p.pay_to, p.seller, p.fee, p.price, now_secs().saturating_sub(age.as_secs()) as i64, &used) {
                Some((txid, conf, abandoned)) if conf >= 0 && !abandoned => { settle(Some(&txid))?; Ok(Resolved::Sent(txid)) }
                _ => Ok(Resolved::Unknown),
            }
        }
    }
}

/// 준비·서명 단계(보내기 전)의 오류 → 사람 말. 영어 원문을 화면에 올리지 않는다.
fn unsent_say(e: &str, had_pass: bool) -> String {
    if e.contains("암호가 필요") && !had_pass { return format!("{NEED_PASS}{PASS_SAY}"); }
    if e.contains("암호가 맞지") { return format!("{REJECTED}암호가 맞지 않습니다."); }
    format!("{REJECTED}{}", if e.contains("잔액이 모자라") { NO_FUNDS_SAY } else { NOT_SENT_SAY })
}

/// 손님: 결제 QR 값을 RVN 으로 낸다(한 거래 — 판매자 몫 + 이용료). 화면은 먼저 결제 확인 시트를 지난다.
#[tauri::command]
pub async fn pay_qr_rvn(pay_to: String, price_sats: String, pay_ref: String, asset: Option<String>, passphrase: Option<String>) -> Result<Value, String> {
    let p = pay_of(&pay_to, &price_sats, &pay_ref, &asset)?;
    let addr = crate::send::check_address(p.pay_to.clone()).await.map_err(|_| format!("{REJECTED}{NOT_SENT_SAY}"))?;
    if !addr["valid"].as_bool().unwrap_or(false) { return Err(format!("{REJECTED}판매자 받을 주소(R로 시작)를 확인해 주세요.")); }
    // 내 지갑 주소로 된 QR(판매자 화면이 아니라 내 QR 을 읽었다)은 내지 않는다 — 이용료만 나가고 돈이 돌아온다.
    if addr["is_mine"].as_bool().unwrap_or(false) { return Err(format!("{REJECTED}내 지갑 주소로 된 결제 QR이에요. 판매자 화면의 QR을 읽어 주세요.")); }
    let had_pass = passphrase.is_some();
    let dir = crate::paths::app_file("payouts");
    // 같은 결제를 지금 내는 중이면(BTC 쪽이든 또 누른 것이든) 「모름」 — 다시 보내지 않는다.
    let _turn = crate::payout_guard::PayTurn::take(&dir, &p.pay_ref).ok_or_else(|| format!("{UNSURE}{UNSURE_SAY}"))?;
    if crate::payout_guard::touched(&dir, &[format!("btcpay-{}", p.pay_ref)], &p.pay_ref) { return Err(format!("{REJECTED}{OTHER_RAIL_SAY}")); }
    let done = |txid: &str, replayed: bool| Ok(json!({ "txid": txid, "sellerSats": p.seller.to_string(), "feeSats": p.fee.to_string(), "replayed": replayed }));
    let unsure = || format!("{UNSURE}{UNSURE_SAY}");
    // 같은 결제가 결과를 모르는 채 남아 있으면 먼저 사실로 닫는다(비밀번호를 열기 전에).
    if crate::payout_guard::pending(&dir, &p.lane).is_some() {
        match resolve(&p).await? {
            Resolved::Sent(txid) => return done(&txid, true),
            Resolved::Unsent => {}
            // 사람이 확인 창에서 다시 눌렀다 — 앞서 서명한 바로 그 거래를 다시 전한다(방금 내용·지갑을 다시 대조했다).
            Resolved::Resend(c) => {
                let _flying = Flight::take(&p.lane).ok_or_else(unsure)?;
                // 그사이 다른 누름이 먼저 끝냈으면 그 영수증으로 답한다.
                if let Ok(Some(t)) = crate::payout_guard::receipt_any(&dir, &p.lane, &p.pay_ref) { return done(&t, true); }
                if !crate::payout_guard::pending_left(&dir, &p.lane) { return Err(unsure()); }
                if broadcast(&c.hex, &c.txid).await != Sent::Yes { return Err(unsure()); }
                crate::refund::remember_ours(&c.txid);
                crate::payout_guard::settle_pending(&dir, &p.lane, &p.pay_ref, &p.intent, Some(&c.txid)).map_err(|_| unsure())?;
                return done(&c.txid, true);
            }
            Resolved::Unknown => return Err(unsure()),
        }
    }
    let _flying = Flight::take(&p.lane).ok_or_else(unsure)?;
    // 🔴 이 칸을 쥔 뒤 다시 본다: 이미 낸 결제면 여기서 끝 · 남은 기록이 있거나 읽지 못하면 서명도 파일 쓰기도 없이 「모름」.
    match crate::payout_guard::receipt_any(&dir, &p.lane, &p.pay_ref) { Ok(None) => {} Ok(Some(t)) => return done(&t, true), Err(_) => return Err(unsure()) }
    if crate::payout_guard::pending_left(&dir, &p.lane) { return Err(unsure()); }
    let outs = outs_of(&p);
    let signed = crate::send::with_unlocked(passphrase, || async {
        let (hex, net, wallet) = fund(&outs).await?;
        sign(&hex, &outs, net, wallet).await
    }).await.map_err(|e| unsent_say(&e, had_pass))?;
    // 🔴 서명본을 남기지 못하면 보내지 않는다 — 남은 기록 없이 나간 돈이 생기지 않게.
    let kept = serde_json::to_vec(&signed).map_err(|_| format!("{REJECTED}{NOT_SENT_SAY}"))?;
    keep_signed(&dir, &p.lane, &kept).map_err(|_| format!("{REJECTED}{NOT_SENT_SAY}"))?;
    let guard = match crate::payout_guard::begin(&dir, &p.lane, &p.pay_ref, &p.intent) {
        Ok(crate::payout_guard::Begin::Done(txid)) => return done(&txid, true),
        Ok(crate::payout_guard::Begin::New(g)) => g,
        Err(_) => return Err(unsure()),
    };
    match broadcast(&signed.hex, &signed.txid).await {
        Sent::Yes => {
            crate::refund::remember_ours(&signed.txid);
            // 영수증을 못 남겨도 돈은 나갔다 — 남은 기록에 거래 번호가 있어 다음 확인이 사실대로 닫는다(다시 보내지 않는다).
            let _ = guard.complete(&signed.txid);
            done(&signed.txid, false)
        }
        Sent::Refused => { let _ = guard.abandon_unsent(); Err(format!("{REJECTED}{NOT_SENT_SAY}")) }
        Sent::Unknown => Err(unsure()),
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

/// 손님: 「전달 확인 필요」였던 결제가 어떻게 됐나(읽기만). sent(거래 번호) · unsent(다시 내도 된다)
/// · resend(전해졌는지 모른다 — 다시 내면 앞서 서명한 그 거래만 다시 보낸다. `net` = 그 거래의 실제 네트워크 수수료) · unknown(아직 모름).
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
        Resolved::Resend(c) => json!({ "state": "resend", "net": c.net.to_string() }),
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
    fn 서명본을_남긴_뒤에만_보내고_못_찾았다고_풀지_않는다() {
        let src = include_str!("pay_qr.rs");
        let src = &src[..src.find("#[cfg(test)]").unwrap()];
        for bad in ["\"sendmany\"", "\"sendtoaddress\"", "\"sendrawtransaction\"", "missing_decision(age."] { assert!(!src.contains(bad), "{bad}"); }
        let pay = &src[src.find("pub async fn pay_qr_rvn(").unwrap()..src.find("pub async fn pay_qr_rvn_fee_estimate").unwrap()];
        let at = |x: &str| pay.rfind(x).unwrap_or_else(|| panic!("{x}"));
        assert!(at("sign(") < at("keep_signed(") && at("keep_signed(") < at("payout_guard::begin") && at("payout_guard::begin") < at("broadcast("));
        // 칸을 쥔 뒤 남은 기록을 다시 본 다음에만 서명한다.
        assert!(at("Flight::take(") < at("pending_left(") && at("pending_left(") < at("sign("));
        // 예전 기록(서명본 없음)은 「안 나감」으로 가는 길이 없다.
        let r = &src[src.find("async fn resolve(").unwrap()..src.find("fn unsent_say").unwrap()];
        assert!(!r[r.find("예전 기록").unwrap()..].contains("Unsent"));
        // 판매자 주소 = 운영자 주소면 한 줄, 이용료 0 이면 한 줄.
        let p = |to: &str, price: &str, asset: Option<&str>| outs_of(&pay_of(to, price, "0123456789abcdef", &asset.map(str::to_string)).unwrap());
        let seller = "RXissueAssetXXXXXXXXXXXXXXXXXhhZGt";
        assert_eq!(p(seller, "1000000000", None), vec![(seller.into(), 990_000_000), (PLATFORM_ADDRESS.into(), 10_000_000)]);
        assert_eq!(p(seller, "1000000000", Some("PLAYX")), vec![(seller.into(), 1_000_000_000)]);
        assert_eq!(p(PLATFORM_ADDRESS, "1000000000", None), vec![(PLATFORM_ADDRESS.into(), 1_000_000_000)]);
    }

    #[test]
    fn 서명본은_덮어쓰지_않는다() {
        let d = std::env::temp_dir().join(format!("rv-payqr-tx-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        keep_signed(&d, "payqr-a", b"one").unwrap();
        keep_signed(&d, "payqr-a", b"two").unwrap();
        assert_eq!(std::fs::read(tx_path(&d, "payqr-a")).unwrap(), b"two");
        assert_eq!(std::fs::read(d.join(format!("payqr-a.tx-{}", &crate::arcade_money::sha_hex(b"one")[..16]))).unwrap(), b"one", "앞 서명본은 옆에 남는다");
        assert!(crate::payout_guard::create_new(&tx_path(&d, "payqr-a"), b"three").is_err());
        assert!(!crate::payout_guard::pending_left(&d, "payqr-a"));
        std::fs::create_dir_all(d.join("payqr-a.pending")).unwrap();
        assert!(crate::payout_guard::pending_left(&d, "payqr-a"), "읽지 못해도 있는 것이다");
        let _ = std::fs::remove_dir_all(&d);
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
        let f = Flight::take("payqr-test");
        assert!(f.is_some() && crate::arcade_money::flying("payqr-test") && Flight::take("payqr-test").is_none());
        drop(f);
        assert!(!crate::arcade_money::flying("payqr-test"));
    }

    #[test]
    fn only_pre_creation_rpc_errors_release() {
        for c in [-3, -5, -6, -8, -13, -14, -32600, -32601, -32602, -32700] { assert!(definitely_unsent(c), "{c}"); }
        // 지갑에 먼저 적은 뒤의 실패(커밋·장부 거절)·내부 오류는 모름.
        for c in [-1, -4, -25, -26, -27, -28, -32603, -32650, -90_001] {
            assert!(!definitely_unsent(c), "{c}");
        }
    }

    #[test]
    fn rejections_never_show_raw_english_and_carry_markers() {
        assert!(unsent_say("지갑이 잠겨 있습니다. 암호가 필요합니다.", false).starts_with(NEED_PASS));
        assert!(unsent_say("암호가 맞지 않습니다.", true).starts_with(REJECTED));
        for e in ["RVN 잔액이 모자라요.", "error: raw english text", "암호가 맞지 않습니다."] {
            let s = unsent_say(e, true);
            assert!(s.starts_with(REJECTED) && !s.chars().any(|c| c.is_ascii_lowercase()), "{s}");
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
