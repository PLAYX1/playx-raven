//! 결제 QR(물건·서비스 값) — RVN 쪽. BTC 쪽은 `btc.rs` `btc_pay_order`.
//!
//! 12-03 대표 결정: 손님은 RVN(기본)으로 낸다. 판매자 이용료 1% 는 **값 안에서**(중고 거래 used/deal.ts · 화면
//! core/market/btc-pay.ts `rvnPaySplit` 과 같은 규칙): 이용료 = floor(값 × 1%), 상한 500 RVN, 0.01 RVN 미만이면 면제(출력 없음).
//! 판매자 몫 = 값 − 이용료. 값이 0.0015 RVN 미만이면 판매자 출력이 쓸 수 없는 잔돈이라 거절.
//!
//! 🔴 화면이 준 판매자 몫·이용료를 믿지 않는다 — 값과 받는 주소만 받아 여기서 다시 나눈다.
//! 같은 결제 번호(ref)는 한 번만 보낸다(`payout_guard` — 같은 내용이면 앞 거래 번호를 돌려준다).
//!
//! 판매자 받음 확인(`pay_qr_rvn_receipts`)은 내 노드의 거래 목록에서 그 주소로 들어온 출력만 읽는다(바깥 서버 없음).

use serde_json::{json, Value};

use crate::auction_desk::PLATFORM_ADDRESS;
use crate::raven::call_rpc;

pub const FEE_BPS: u64 = 100;
pub const FEE_CAP_SATS: u64 = 500 * 100_000_000;
pub const FEE_MIN_OUTPUT_SATS: u64 = 1_000_000;
pub const MIN_PRICE_SATS: u64 = 150_000;
const MAX_PRICE_SATS: u64 = 21_000_000_000 * 100_000_000;

/// (판매자 몫, 이용료). 이용료 0 = 면제.
pub fn split(price: u64) -> Result<(u64, u64), &'static str> {
    if !(MIN_PRICE_SATS..=MAX_PRICE_SATS).contains(&price) { return Err("가격이 너무 작아요. 최소 0.0015 RVN 이상이어야 보낼 수 있어요."); }
    let raw = ((price as u128 * FEE_BPS as u128) / 10_000) as u64;
    let fee = raw.min(FEE_CAP_SATS);
    let fee = if fee < FEE_MIN_OUTPUT_SATS { 0 } else { fee };
    Ok((price - fee, fee))
}

/// 노드 sendmany 에 넣을 출력({주소: "x.xxxxxxxx"}). 판매자 주소가 운영자 주소면 하나로.
pub fn outputs(pay_to: &str, price: u64) -> Result<serde_json::Map<String, Value>, &'static str> {
    let (seller, fee) = split(price)?;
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

/// 손님: 결제 QR 값을 RVN 으로 낸다. 화면은 먼저 결제 확인 시트를 지난다.
#[tauri::command]
pub async fn pay_qr_rvn(pay_to: String, price_sats: String, pay_ref: String, passphrase: Option<String>) -> Result<Value, String> {
    if !ref_ok(&pay_ref) { return Err("결제 QR 을 읽지 못했어요. 판매자에게 다시 보여 달라고 해 주세요.".into()); }
    if !pay_to.starts_with('R') { return Err("판매자 받을 주소(R로 시작)를 확인해 주세요.".into()); }
    let price = sats_of(&price_sats).ok_or("결제 금액을 다시 확인해 주세요.")?;
    let outs = outputs(&pay_to, price)?;
    let addr = crate::send::check_address(pay_to.clone()).await?;
    if !addr["valid"].as_bool().unwrap_or(false) { return Err("판매자 받을 주소(R로 시작)를 확인해 주세요.".into()); }
    // 내 지갑 주소로 된 QR(판매자 화면이 아니라 내 QR 을 읽었다)은 내지 않는다 — 이용료만 나가고 돈이 돌아온다.
    if addr["is_mine"].as_bool().unwrap_or(false) { return Err("내 지갑 주소로 된 결제 QR이에요. 판매자 화면의 QR을 읽어 주세요.".into()); }
    let (seller, fee) = split(price)?;
    let intent = serde_json::to_vec(&json!(["payqr", pay_to, price])).map_err(|_| "지급 내용 오류")?;
    let txid = crate::send::with_unlocked(passphrase, || async {
        let dir = crate::paths::app_file("payouts");
        let guard = match crate::payout_guard::begin(&dir, "payqr", &pay_ref, &intent)? {
            crate::payout_guard::Begin::Done(txid) => return Ok(txid),
            crate::payout_guard::Begin::New(g) => g,
        };
        let r = call_rpc("sendmany", json!(["", Value::Object(outs)])).await;
        let txid = match r {
            Ok(v) => v.as_str().map(str::to_string).ok_or_else(|| "sendmany did not return a txid".to_string())?,
            Err(e) => { let _ = guard.abandon_unsent(); return Err(e); }
        };
        guard.complete(&txid)?;
        crate::refund::remember_ours(&txid);
        Ok(txid)
    }).await?;
    Ok(json!({ "txid": txid, "sellerSats": seller.to_string(), "feeSats": fee.to_string() }))
}

/// listtransactions 한 줄 → (txid, 확인 수, 사토시). 그 주소로 받은 줄만.
pub fn receipts_from(list: &Value, address: &str) -> Vec<Value> {
    let mut by: Vec<(String, i64, Vec<u64>)> = Vec::new();
    for row in list.as_array().into_iter().flatten() {
        if row["category"].as_str() != Some("receive") || row["address"].as_str() != Some(address) { continue; }
        if row.get("asset_name").is_some() { continue; }
        let (Some(txid), Some(amount)) = (row["txid"].as_str(), row["amount"].as_f64()) else { continue };
        if txid.len() != 64 || !(amount > 0.0) { continue; }
        let sats = (amount * 1e8).round() as u64;
        let conf = row["confirmations"].as_i64().unwrap_or(0);
        match by.iter_mut().find(|(t, _, _)| t == txid) {
            Some(e) => e.2.push(sats),
            None => by.push((txid.to_string(), conf, vec![sats])),
        }
    }
    by.into_iter().map(|(txid, c, s)| json!({ "txid": txid, "confirmations": c.max(0), "sats": s })).collect()
}

/// 판매자: 내 RVN 받는 주소로 들어온 거래(최근 500줄). 노드를 못 읽으면 실패 — 화면은 「지갑 내역에서 확인」으로 둔다.
#[tauri::command]
pub async fn pay_qr_rvn_receipts(address: String) -> Result<Value, String> {
    if !address.starts_with('R') || address.len() > 40 { return Err("주소를 확인해 주세요.".into()); }
    let list = call_rpc("listtransactions", json!(["*", 500, 0, true])).await?;
    Ok(Value::Array(receipts_from(&list, &address)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn split_matches_used_goods_rule() {
        // 1 RVN → 0.01 RVN 이용료(면제선 딱), 0.99 RVN → 면제.
        assert_eq!(split(100_000_000).unwrap(), (99_000_000, 1_000_000));
        assert_eq!(split(99_000_000).unwrap(), (99_000_000, 0));
        assert_eq!(split(MIN_PRICE_SATS).unwrap(), (MIN_PRICE_SATS, 0));
        assert!(split(MIN_PRICE_SATS - 1).is_err());
        // 내림
        assert_eq!(split(123_456_789).unwrap(), (123_456_789 - 1_234_567, 1_234_567));
        // 상한 500 RVN
        assert_eq!(split(100_000 * 100_000_000).unwrap().1, FEE_CAP_SATS);
    }

    #[test]
    fn outputs_are_exact_text() {
        let m = outputs("RXissueAssetXXXXXXXXXXXXXXXXXhhZGt", 1_000_000_000).unwrap();
        assert_eq!(m["RXissueAssetXXXXXXXXXXXXXXXXXhhZGt"], json!("9.90000000"));
        assert_eq!(m[PLATFORM_ADDRESS], json!("0.10000000"));
        let m = outputs("RXissueAssetXXXXXXXXXXXXXXXXXhhZGt", 50_000_000).unwrap();
        assert_eq!(m.len(), 1, "면제면 판매자 출력 하나");
        let m = outputs(PLATFORM_ADDRESS, 1_000_000_000).unwrap();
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
        ]);
        let r = receipts_from(&list, a);
        assert_eq!(r.len(), 1);
        assert_eq!(r[0]["sats"], json!([990_000_000u64, 100_000_000u64]));
        assert_eq!(r[0]["confirmations"], json!(0));
    }

    #[test]
    fn refs_are_strict() {
        assert!(ref_ok("0123456789abcdef"));
        assert!(!ref_ok("0123456789ABCDEF"));
        assert!(!ref_ok("0123456789abcde"));
        assert!(!ref_ok("../../etc/passwd0"));
    }
}
