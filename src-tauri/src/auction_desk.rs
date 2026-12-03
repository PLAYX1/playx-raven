//! 경매 — 데스크탑 배선(12-01, 대표 「데스크탑은 모든 기능이 다 되어야지」).
//!
//! 규칙(시작가·다음 최소·수량 판정)은 `auction.rs`, 약속의 정본은 폰·웹 `core/market/auction.ts` 다.
//! 이 파일은 그 약속대로 **서명하고, 체인에 묻고, 창구(ravenvault.ex.erci.se/api/auctions)에 전한다.**
//! 화면(src/auction-ui.ts)은 같은 core 파일을 바이트 그대로 가져와(core/market/auction.ts) 서버 목록을
//! 다시 계산·검증하고, 여기서 만든 서명·제안을 **보내기 전에 한 번 더** 같은 규칙으로 확인한다.
//!
//! ## 🔴 우리는 낙찰금을 안 만진다
//! 입찰은 서명된 말이다. 돈은 마감 뒤 낙찰자 지갑에서 판매자·수수료 주소로 **한 거래 안에서** 바로 간다
//! (판매자 선서명 ALL|ANYONECANPAY + 낙찰자 완성). 서버는 순서만 적고 돈에 서명하지 않는다.
//! `noncustody.rs` 가 이 파일도 지킨다.
//!
//! ## 열쇠
//! - 경매 이름(서명 주소) = 이 지갑 12단어의 첫 받기 주소 `m/44'/175'/0'/0/0` — 폰·웹이 같은 단어로 여는 주소와 같다.
//! - 경매 글 서명: 지갑 암호로 다시 인증(`sales_account::with_seed`)한 자리에서 **그 한 주소의 개인키만** 만들어
//!   러스트 안에서 서명하고 지운다. 열쇠·단어는 IPC 로 건너가지 않는다.
//! - 돈 거래 서명: 기존 맞교환(`swap.rs`)과 같은 길 — 노드 지갑을 잠깐 열고(`swap::unlock_for`) `signrawtransaction`,
//!   끝나면 다시 잠근다. 서명 전에 거래 모양을 여기서 다시 만들어 **글자 하나까지** 맞춰 본다.
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::sales_account::{with_seed, NativeRpc, Text};

/// 공개 연결(폰·웹이 쓰는 같은 창구).
pub const ORIGIN: &str = "https://ravenvault.ex.erci.se";
/// 수수료 받는 곳 — core/market/auction.ts `PLATFORM_ADDRESS` · arcade.rs 와 같은 주소.
pub const PLATFORM_ADDRESS: &str = "RLFnbkjmf1VCVq7D9TZvRp7fv6W97rm2cB";
/// 이용료 1% (core `AUCTION_FEE_BPS`). `auction::SETTLE_FEE_RATE` 와 같아야 한다(시험이 묶는다).
/// 🔴 12-03 대표 결정(법률 자문 두 곳): **한 점(#, 1개)에만** 붙는다. 수량형(대체 가능) 자산 거래는 0 — 이용료 출력 자체가 없다.
pub const FEE_BPS: u64 = 100;

/// 한 점 — **한 정의**(`auction::is_unique_asset`: `#` 이 맨 앞이 아니고 앞뒤가 있으며 `!` 주인 자격이 아니다) + 수량이 정확히 1.
/// core `isUniqueLot` 과 정상 자산 이름에서 같은 답이다. 결제 QR(`pay_qr::fee_bps_for`)도 같은 `is_unique_asset` 을 본다.
/// `units` = 자산 수량 × 10^8(1개 = 100,000,000).
pub fn is_unique_lot(asset: &str, units: u64) -> bool {
    crate::auction::is_unique_asset(asset) && units == COIN
}
/// 자산(토큰) 거래 한 건의 이용료 요율(bps): 한 점 = 100, 수량형 = 0. 경매·맞교환·장터 글·자판기 판매가 모두 이것을 본다.
/// 물건·서비스 결제(가게 메뉴·오락실·마주)는 이 규칙과 무관하다.
pub fn asset_trade_fee_bps(asset: &str, units: u64) -> u64 {
    if is_unique_lot(asset, units) { FEE_BPS } else { 0 }
}
/// 노드가 돌려주는 소수 수량(f64) → 정수 단위(10^8). 이상한 값이면 None(→ 부르는 쪽은 한 점이 아닌 것으로 본다 = 요율 0).
pub fn asset_units_of(amount: f64) -> Option<u64> {
    (amount.is_finite() && amount > 0.0 && amount <= 21e9).then(|| (amount * 1e8).round() as u64)
}
/// f64 수량을 받는 길(맞교환·장터 글·자판기)에서 쓰는 요율: 한 점이면 `unique_rate`, 아니면 0.
/// 수량을 못 읽으면 한 점으로 보지 않는다(→ 0) — 한 점은 늘 정확히 1개라 읽지 못할 일이 없다.
pub fn asset_trade_fee_rate(asset: &str, amount: f64, unique_rate: f64) -> f64 {
    let units = asset_units_of(amount).unwrap_or(0);
    if asset_trade_fee_bps(asset, units) > 0 { unique_rate } else { 0.0 }
}
/// 경매 이름이 되는 주소의 길(폰 `session.path` 기본값과 같다).
const PATH0: &str = "m/44'/175'/0'/0/0";
const ME_FILE: &str = "auction-me.json";
const HOLD_FILE: &str = "auction-hold.json";
const MAX_SAFE: u64 = 9_007_199_254_740_991;
const MAX_EVENT: usize = 30_000;
const MAX_LIST: usize = 4_100_000;
const COIN: u64 = 100_000_000;

static GATE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

// ── regtest(가짜 사슬) 시험 전용 길 — `--features regtest-harness` + `RV_HARNESS_NET=regtest` 일 때만 ─────────────
// 출시 빌드(기능 꺼짐)에서는 아래 함수가 모두 원래 값(메인넷 경로·주소·창구)을 그대로 돌려준다.
// 경매 글의 이름(주소)은 서버·core 가 메인넷 글자(R…)로만 받으므로 그대로 두고, **노드에 묻는 자리에서만**
// 같은 hash160 의 regtest 글자로 바꿔 묻는다. 거래 출력은 hash160 잠금 글자라 두 사슬에서 같다.
const REGTEST: u8 = 111;
#[cfg(feature = "regtest-harness")]
fn harness_regtest() -> bool {
    std::env::var("RV_HARNESS_NET").ok().as_deref() == Some("regtest")
}
#[cfg(not(feature = "regtest-harness"))]
fn harness_regtest() -> bool {
    false
}
/// 경매 창구 주소. 시험에서는 `RV_HARNESS_AUCTION_ORIGIN`(로컬 메모리 서버)만 — 운영 창구로 새지 않게 비어 있으면 닿지 않는 주소.
fn origin() -> String {
    #[cfg(feature = "regtest-harness")]
    if harness_regtest() {
        return std::env::var("RV_HARNESS_AUCTION_ORIGIN").ok().filter(|o| o.starts_with("http://127.0.0.1:")).unwrap_or_else(|| "http://127.0.0.1:9".into());
    }
    ORIGIN.into()
}
/// 경매 이름 열쇠의 길 — regtest 노드 지갑은 coin 1 길(m/44'/1'/…)을 쓴다.
fn path0() -> &'static str {
    if harness_regtest() { "m/44'/1'/0'/0/0" } else { PATH0 }
}
/// 노드에 묻는 주소 글자(메인넷 R… → 같은 hash160 의 regtest 글자). 시험 밖에서는 그대로.
fn node_addr(a: &str) -> String {
    if !harness_regtest() {
        return a.to_string();
    }
    match crate::electrum::base58check(a) {
        Ok(raw) if raw.len() == 21 => crate::words::base58check(REGTEST, &raw[1..]),
        _ => a.to_string(),
    }
}

const AUTH: &str = "지갑을 열지 못했어요. 지갑 암호를 확인해 주세요.";
const NODE: &str = "이 컴퓨터 노드에서 확인하지 못했어요. 노드가 켜져 있고 끝까지 따라잡았는지 확인해 주세요.";
const OTHER: &str = "경매에 쓰던 지갑이 지금 지갑과 달라요. 「경매 지갑 열기」를 다시 눌러 주세요.";

// ── JSON.stringify 와 같은 글자 ────────────────────────────────────────────

/// JS `Number.prototype.toString()` 과 같은 숫자 글자. 서명은 이 글자 위에 걸리므로 한 자라도 다르면 안 된다.
pub(crate) fn js_f64(f: f64) -> Option<String> {
    if !f.is_finite() {
        return None;
    }
    if f == 0.0 {
        return Some("0".into());
    }
    let neg = f < 0.0;
    // 러스트 `{:e}` = 되돌아오는 가장 짧은 숫자열(JS 와 같은 숫자열) + 지수.
    let e = format!("{:e}", f.abs());
    let (mant, exp) = e.split_once('e')?;
    let exp: i32 = exp.parse().ok()?;
    let digits: String = mant.chars().filter(|c| *c != '.').collect();
    let k = digits.len() as i32;
    let n = exp + 1;
    let body = if k <= n && n <= 21 {
        format!("{digits}{}", "0".repeat((n - k) as usize))
    } else if 0 < n && n <= 21 {
        format!("{}.{}", &digits[..n as usize], &digits[n as usize..])
    } else if -6 < n && n <= 0 {
        format!("0.{}{digits}", "0".repeat((-n) as usize))
    } else {
        let sign = if n - 1 >= 0 { "+" } else { "-" };
        if k == 1 {
            format!("{digits}e{sign}{}", (n - 1).abs())
        } else {
            format!("{}.{}e{sign}{}", &digits[..1], &digits[1..], (n - 1).abs())
        }
    };
    Some(if neg { format!("-{body}") } else { body })
}

fn js_string(s: &str, out: &mut String) {
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{08}' => out.push_str("\\b"),
            '\u{0c}' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
}

/// `JSON.stringify(value)` 와 같은 글자(칸 순서는 받은 순서 그대로 — Cargo `preserve_order`).
pub(crate) fn js_stringify(v: &Value) -> Result<String, String> {
    fn go(v: &Value, out: &mut String) -> Result<(), String> {
        match v {
            Value::Null => out.push_str("null"),
            Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
            Value::Number(n) => {
                if let Some(u) = n.as_u64() {
                    if u > MAX_SAFE {
                        return Err("숫자가 너무 커요.".into());
                    }
                    out.push_str(&u.to_string());
                } else if let Some(i) = n.as_i64() {
                    if i.unsigned_abs() > MAX_SAFE {
                        return Err("숫자가 너무 커요.".into());
                    }
                    out.push_str(&i.to_string());
                } else {
                    out.push_str(&js_f64(n.as_f64().ok_or("숫자를 읽지 못했어요.")?).ok_or("숫자를 읽지 못했어요.")?);
                }
            }
            Value::String(s) => js_string(s, out),
            Value::Array(a) => {
                out.push('[');
                for (i, x) in a.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    go(x, out)?;
                }
                out.push(']');
            }
            Value::Object(o) => {
                out.push('{');
                for (i, (k, x)) in o.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    js_string(k, out);
                    out.push(':');
                    go(x, out)?;
                }
                out.push('}');
            }
        }
        Ok(())
    }
    let mut out = String::new();
    go(v, &mut out)?;
    Ok(out)
}

/// core `canonical()` — 서명이 걸리는 글자.
pub(crate) fn canonical(address: &str, public_key: &str, created_at: u64, nonce: &str, body: &Value) -> Result<String, String> {
    js_stringify(&json!(["RavenVault auction v1", 1, address, public_key, created_at, nonce, body]))
}

fn hash160_address(pubkey: &[u8]) -> String {
    crate::words::base58check(crate::words::MAINNET, &crate::words::ripemd160(&Sha256::digest(pubkey)))
}

/// 서명 전에 몸통 모양만 가볍게 본다(최종 판정은 화면의 core `verifyAuction` 과 서버가 다시 한다).
fn body_ok(body: &Value) -> Result<(), String> {
    let o = body.as_object().ok_or("경매 내용을 확인해 주세요.")?;
    let kind = o.get("type").and_then(Value::as_str).unwrap_or_default();
    if !matches!(kind, "listing" | "bid" | "close" | "cancel" | "settlement") {
        return Err("경매 내용을 확인해 주세요.".into());
    }
    if kind == "listing" {
        let asset = o.get("asset").and_then(Value::as_str).unwrap_or_default();
        if !crate::auction::is_auctionable_asset(asset)
            // 한 점(#)은 100 만. 수량형은 새 등록이 0 을 적는다(옛 등록의 100 도 받지만 정산은 늘 0).
            || !matches!(o.get("feeBps").and_then(Value::as_u64), Some(FEE_BPS) | Some(0))
            || (o.get("feeBps").and_then(Value::as_u64) == Some(0) && asset.contains('#'))
            || o.get("feeAddress").and_then(Value::as_str) != Some(PLATFORM_ADDRESS)
            || o.get("startSats").and_then(Value::as_u64).is_none_or(|s| s < COIN)
        {
            return Err("자산·시작가·수수료를 확인해 주세요.".into());
        }
    }
    if js_stringify(body)?.len() > MAX_EVENT - 1_000 {
        return Err("경매 내용이 너무 길어요.".into());
    }
    Ok(())
}

/// 경매 글 하나에 서명한다(core `signAuction` 과 같은 결과 — 같은 열쇠·시각·nonce 면 같은 id·서명).
pub(crate) fn sign_event(key: &[u8; 32], body: &Value, created_at: u64, nonce: &[u8; 16]) -> Result<Value, String> {
    body_ok(body)?;
    let secp = secp256k1::Secp256k1::new();
    let mut sk = secp256k1::SecretKey::from_byte_array(key).map_err(|_| AUTH.to_string())?;
    let pk = secp256k1::PublicKey::from_secret_key(&secp, &sk).serialize();
    let address = hash160_address(&pk);
    let public_key = hex::encode(pk);
    let nonce = hex::encode(nonce);
    let text = canonical(&address, &public_key, created_at, &nonce, body)?;
    let digest: [u8; 32] = Sha256::digest(text.as_bytes()).into();
    let sig = secp.sign_ecdsa(&secp256k1::Message::from_digest(digest), &sk).serialize_compact();
    sk.non_secure_erase();
    Ok(json!({
        "version": 1, "address": address, "publicKey": public_key, "createdAt": created_at, "nonce": nonce,
        "body": body, "id": hex::encode(digest), "signature": hex::encode(sig),
    }))
}

/// 받은 글이 제 서명·제 번호인지(시험·안전 확인용). 화면은 core `verifyAuction` 으로 같은 일을 한다.
pub(crate) fn event_ok(e: &Value) -> bool {
    let (Some(address), Some(pk), Some(at), Some(nonce), Some(id), Some(sig)) = (
        e["address"].as_str(), e["publicKey"].as_str(), e["createdAt"].as_u64(), e["nonce"].as_str(), e["id"].as_str(), e["signature"].as_str(),
    ) else { return false };
    let Ok(text) = canonical(address, pk, at, nonce, &e["body"]) else { return false };
    let digest: [u8; 32] = Sha256::digest(text.as_bytes()).into();
    let (Ok(pkb), Ok(sigb)) = (hex::decode(pk), hex::decode(sig)) else { return false };
    let (Ok(pubkey), Ok(signature)) = (secp256k1::PublicKey::from_slice(&pkb), secp256k1::ecdsa::Signature::from_compact(&sigb)) else { return false };
    hex::encode(digest) == id
        && hash160_address(&pkb) == address
        && secp256k1::Secp256k1::verification_only().verify_ecdsa(&secp256k1::Message::from_digest(digest), &signature, &pubkey).is_ok()
}

// ── 거래 글자 ──────────────────────────────────────────────────────────────

fn varint(n: usize, out: &mut Vec<u8>) {
    if n < 0xfd {
        out.push(n as u8);
    } else {
        out.push(0xfd);
        out.extend_from_slice(&(n as u16).to_le_bytes());
    }
}

/// P2PKH 주소 → 잠금 글자(25바이트). 레이븐 메인넷 `R` 주소만.
pub(crate) fn p2pkh(address: &str) -> Result<Vec<u8>, String> {
    let raw = crate::electrum::base58check(address).map_err(|_| "주소를 확인해 주세요.".to_string())?;
    if raw.len() != 21 || !(raw[0] == crate::words::MAINNET || (harness_regtest() && raw[0] == REGTEST)) {
        return Err("주소를 확인해 주세요.".into());
    }
    let mut s = vec![0x76, 0xa9, 0x14];
    s.extend_from_slice(&raw[1..]);
    s.extend_from_slice(&[0x88, 0xac]);
    Ok(s)
}

/// core `assetTransferScriptPubKey`: `<P2PKH> c0 <push> "rvnt" <len> <이름> <수량 LE8> 75`.
pub(crate) fn transfer_script(address: &str, name: &str, units: u64) -> Result<Vec<u8>, String> {
    let mut data = b"rvnt".to_vec();
    if name.is_empty() || name.len() > 31 {
        return Err("자산 이름을 확인해 주세요.".into());
    }
    data.push(name.len() as u8);
    data.extend_from_slice(name.as_bytes());
    data.extend_from_slice(&units.to_le_bytes());
    let mut s = p2pkh(address)?;
    s.push(0xc0);
    if data.len() < 0x4c {
        s.push(data.len() as u8);
    } else {
        s.extend_from_slice(&[0x4c, data.len() as u8]);
    }
    s.extend_from_slice(&data);
    s.push(0x75);
    Ok(s)
}

/// 잠금 글자에서 자산(이름, 1e8 단위 수량)을 읽는다. RVN 만 든 P2PKH 면 None. 모르는 모양은 오류.
pub(crate) fn script_asset(script: &[u8]) -> Result<Option<(String, u64)>, String> {
    let bad = || "자산 모양을 읽지 못했어요.".to_string();
    if script.len() == 25 && script[..3] == [0x76, 0xa9, 0x14] && script[23..] == [0x88, 0xac] {
        return Ok(None);
    }
    if script.len() < 32 || script[..3] != [0x76, 0xa9, 0x14] || script[23..26] != [0x88, 0xac, 0xc0] || script[script.len() - 1] != 0x75 {
        return Err(bad());
    }
    let (mut at, mut len) = (27usize, script[26] as usize);
    if len == 0x4c {
        len = script[27] as usize;
        at = 28;
    }
    if at + len != script.len() - 1 || len < 6 {
        return Err(bad());
    }
    let body = &script[at..at + len];
    let count = body[4] as usize;
    if &body[..4] != b"rvnt" || count == 0 || 5 + count + 8 > body.len() {
        return Err(bad());
    }
    let name = std::str::from_utf8(&body[5..5 + count]).map_err(|_| bad())?.to_string();
    let units = u64::from_le_bytes(body[5 + count..13 + count].try_into().map_err(|_| bad())?);
    Ok(Some((name, units)))
}

fn address_of(script: &[u8]) -> Option<String> {
    (script.len() >= 25 && script[..3] == [0x76, 0xa9, 0x14]).then(|| {
        let mut payload = vec![crate::words::MAINNET];
        payload.extend_from_slice(&script[3..23]);
        crate::words::base58check(payload[0], &payload[1..])
    })
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct TxIn { pub txid: String, pub vout: u32, pub script: Vec<u8> }
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct TxOut { pub sats: u64, pub script: Vec<u8> }
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Tx { pub version: u32, pub inputs: Vec<TxIn>, pub outputs: Vec<TxOut>, pub locktime: u32 }

pub(crate) fn serialize(tx: &Tx) -> Result<String, String> {
    let mut b = tx.version.to_le_bytes().to_vec();
    varint(tx.inputs.len(), &mut b);
    for i in &tx.inputs {
        let mut id = hex::decode(&i.txid).map_err(|_| "거래 번호를 확인해 주세요.".to_string())?;
        if id.len() != 32 {
            return Err("거래 번호를 확인해 주세요.".into());
        }
        id.reverse();
        b.extend_from_slice(&id);
        b.extend_from_slice(&i.vout.to_le_bytes());
        varint(i.script.len(), &mut b);
        b.extend_from_slice(&i.script);
        b.extend_from_slice(&0xffff_ffffu32.to_le_bytes());
    }
    varint(tx.outputs.len(), &mut b);
    for o in &tx.outputs {
        b.extend_from_slice(&o.sats.to_le_bytes());
        varint(o.script.len(), &mut b);
        b.extend_from_slice(&o.script);
    }
    b.extend_from_slice(&tx.locktime.to_le_bytes());
    Ok(hex::encode(b))
}

pub(crate) fn parse(raw: &str) -> Result<Tx, String> {
    let bad = || "거래 글자를 읽지 못했어요.".to_string();
    if raw.len() > 400_000 {
        return Err(bad());
    }
    let bytes = hex::decode(raw).map_err(|_| bad())?;
    let mut at = 0usize;
    let mut take = |n: usize| -> Result<Vec<u8>, String> {
        let end = at.checked_add(n).filter(|e| *e <= bytes.len()).ok_or_else(bad)?;
        let out = bytes[at..end].to_vec();
        at = end;
        Ok(out)
    };
    fn u32le(b: Vec<u8>) -> u32 { u32::from_le_bytes(b.try_into().unwrap_or([0; 4])) }
    let version = u32le(take(4)?);
    let compact = |take: &mut dyn FnMut(usize) -> Result<Vec<u8>, String>| -> Result<usize, String> {
        let v = take(1)?[0];
        Ok(match v {
            0..=252 => v as usize,
            253 => { let b = take(2)?; let n = u16::from_le_bytes([b[0], b[1]]) as usize; if n < 253 { return Err(bad()) } n }
            _ => return Err(bad()),
        })
    };
    let n_in = compact(&mut take)?;
    if n_in == 0 || n_in > 1000 {
        return Err(bad());
    }
    let mut inputs = Vec::new();
    for _ in 0..n_in {
        let mut id = take(32)?;
        id.reverse();
        let vout = u32le(take(4)?);
        let len = compact(&mut take)?;
        let script = take(len)?;
        if u32le(take(4)?) != 0xffff_ffff {
            return Err(bad());
        }
        inputs.push(TxIn { txid: hex::encode(id), vout, script });
    }
    let n_out = compact(&mut take)?;
    if n_out == 0 || n_out > 1000 {
        return Err(bad());
    }
    let mut outputs = Vec::new();
    for _ in 0..n_out {
        let sats = u64::from_le_bytes(take(8)?.try_into().map_err(|_| bad())?);
        let len = compact(&mut take)?;
        outputs.push(TxOut { sats, script: take(len)? });
    }
    let locktime = u32le(take(4)?);
    if at != bytes.len() {
        return Err(bad());
    }
    Ok(Tx { version, inputs, outputs, locktime })
}

fn stripped(tx: &Tx) -> Tx {
    Tx { inputs: tx.inputs.iter().map(|i| TxIn { script: vec![], ..i.clone() }).collect(), ..tx.clone() }
}

/// 서명이 그 입력에 남은 sighash 종류(마지막 바이트). 서명이 없으면 None.
fn sighash_of(script: &[u8]) -> Option<u8> {
    let len = *script.first()? as usize;
    (len >= 9 && script.len() > len).then(|| script[len])
}

/// 공개 장부의 동전 하나(노드 `gettxout` 으로 읽은 것).
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Coin { pub txid: String, pub vout: u32, pub address: String, pub sats: u64, pub asset: Option<(String, u64)>, pub confirmations: u64 }

/// core `serviceFee(price, bps)` — 사토시 반올림. bps 0 이면 0(출력 없음).
pub(crate) fn service_fee(price: u64, bps: u64) -> u64 {
    if bps == 0 { return 0; }
    (price * bps + 5_000) / 10_000
}

/// 경매 정산 거래의 모양(core `auctionTemplate` 그대로). 판매자가 0번 입력에 ALL|ANYONECANPAY 로 서명하면
/// 낙찰자·대금·이용료·거스름돈이 전부 묶인다 — 낙찰자는 자기 RVN 입력만 붙일 수 있다.
pub(crate) struct Terms { pub asset: Coin, pub seller: String, pub price: u64, pub buyer: String, pub funding: Vec<Coin>, pub network_fee: u64, pub amount_units: u64 }

pub(crate) fn template(t: &Terms) -> Result<(Tx, u64, u64), String> {
    let wrong = || "낙찰자·판매자·구매 자금을 다시 확인해 주세요.".to_string();
    let (name, units) = t.asset.asset.clone().ok_or_else(wrong)?;
    if !crate::auction::is_auctionable_asset(&name)
        || units != t.amount_units
        || !crate::auction::lot_amount_ok(&name, units, 8)
        || t.asset.address != t.seller
        || t.buyer == t.seller
        || p2pkh(&t.buyer).is_err()
        || t.funding.is_empty()
        || t.funding.len() > 50
        || t.funding.iter().any(|c| c.asset.is_some() || c.address != t.buyer)
        || !(1_000..=COIN).contains(&t.network_fee)
        || t.price < COIN
        || t.price > MAX_SAFE
    {
        return Err(wrong());
    }
    let mut seen = std::collections::HashSet::new();
    for c in std::iter::once(&t.asset).chain(&t.funding) {
        if !seen.insert((c.txid.clone(), c.vout)) {
            return Err(wrong());
        }
    }
    // 등록에 적힌 feeBps 가 아니라 자산 종류로 정한다(core `assetTradeFeeBps`) — 옛 수량형 등록(feeBps 100)도 0.
    let fee = service_fee(t.price, asset_trade_fee_bps(&name, units));
    let total = t.funding.iter().try_fold(t.asset.sats, |n, c| n.checked_add(c.sats)).ok_or_else(wrong)?;
    let remainder = total
        .checked_sub(t.price)
        .and_then(|n| n.checked_sub(fee))
        .and_then(|n| n.checked_sub(t.network_fee))
        .ok_or("낙찰가와 수수료를 낼 RVN이 부족해요.")?;
    let change = if remainder >= 1_000 { remainder } else { 0 };
    let mut outputs = vec![
        TxOut { sats: t.price, script: p2pkh(&t.seller)? },
        TxOut { sats: 0, script: transfer_script(&t.buyer, &name, units)? },
    ];
    // 수량형 묶음은 이용료 출력을 만들지 않는다. 한 점(#)만 1%.
    if fee > 0 {
        outputs.push(TxOut { sats: fee, script: p2pkh(PLATFORM_ADDRESS)? });
    }
    if change > 0 {
        outputs.push(TxOut { sats: change, script: p2pkh(&t.buyer)? });
    }
    let tx = Tx { version: 2, locktime: 0, inputs: vec![TxIn { txid: t.asset.txid.clone(), vout: t.asset.vout, script: vec![] }], outputs };
    Ok((tx, fee, change))
}

/// 판매자 제안이 이 조건과 **글자 하나까지** 같은지(서명 글자는 빼고). 낙찰자 쪽이 붙이기 전에 본다.
pub(crate) fn offer_matches(offer: &Tx, t: &Terms) -> Result<(), String> {
    let (expected, fee, _) = template(t)?;
    let bare = stripped(offer);
    if offer.inputs.len() == 1 && sighash_of(&offer.inputs[0].script) == Some(0x81) && bare != expected && fee == 0 && bare == legacy_fungible_template(t, &expected)? {
        return Err(LEGACY_OFFER.into());
    }
    if offer.inputs.len() != 1 || bare != expected || sighash_of(&offer.inputs[0].script) != Some(0x81) {
        return Err("낙찰자·대금·이용료·거스름돈이 서명된 경매 조건과 달라요.".into());
    }
    Ok(())
}

/// core `LegacyOfferError` 문구 — 옛 앱(12-03 전)이 수량형에도 1% 를 넣어 서명한 낙찰 제안. 알아보기만 하고 받지 않는다.
pub(crate) const LEGACY_OFFER: &str = "판매자 앱이 옛 버전이라 수량형 자산에도 이용료 1%를 넣어 서명했어요. 판매자에게 앱 업데이트 후 낙찰 제안을 다시 보내 달라고 해 주세요.";

/// core `legacyFungibleTemplate` — 옛 규칙의 모양 [판매자, 자산, 이용료 1%, 거스름(옛 계산)].
fn legacy_fungible_template(t: &Terms, now: &Tx) -> Result<Tx, String> {
    let fee = service_fee(t.price, FEE_BPS);
    let total = t.funding.iter().try_fold(t.asset.sats, |n, c| n.checked_add(c.sats)).unwrap_or(0);
    let mut outputs = vec![now.outputs[0].clone(), now.outputs[1].clone(), TxOut { sats: fee, script: p2pkh(PLATFORM_ADDRESS)? }];
    if let Some(rem) = total.checked_sub(t.price).and_then(|n| n.checked_sub(fee)).and_then(|n| n.checked_sub(t.network_fee)) {
        if rem >= 1_000 { outputs.push(TxOut { sats: rem, script: p2pkh(&t.buyer)? }); }
    }
    Ok(Tx { outputs, ..now.clone() })
}

// ── 노드·파일 ──────────────────────────────────────────────────────────────

fn hex64(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

async fn node_coin(txid: &str, vout: u32) -> Result<Option<Coin>, String> {
    if !hex64(txid) {
        return Err("거래 위치를 확인해 주세요.".into());
    }
    let v = crate::raven::call_rpc("gettxout", json!([txid, vout, true])).await.map_err(|_| NODE.to_string())?;
    if v.is_null() {
        return Ok(None);
    }
    let script = hex::decode(v["scriptPubKey"]["hex"].as_str().unwrap_or_default()).map_err(|_| NODE.to_string())?;
    let sats = v["value"].as_f64().filter(|x| x.is_finite() && *x >= 0.0).map(|x| (x * 1e8).round() as u64).ok_or(NODE)?;
    let address = address_of(&script).ok_or("이 모양의 자리는 경매에 쓸 수 없어요.")?;
    Ok(Some(Coin { txid: txid.into(), vout, address, sats, asset: script_asset(&script)?, confirmations: v["confirmations"].as_u64().unwrap_or(0) }))
}

fn me_saved() -> Option<String> {
    let v: Value = serde_json::from_str(&std::fs::read_to_string(crate::paths::app_file(ME_FILE)).ok()?).ok()?;
    v["address"].as_str().filter(|a| p2pkh(a).is_ok()).map(str::to_string)
}

async fn me_checked() -> Result<String, String> {
    let me = me_saved().ok_or("먼저 「경매 지갑 열기」를 눌러 주세요.")?;
    let v = crate::raven::call_rpc("validateaddress", json!([node_addr(&me)])).await.map_err(|_| NODE.to_string())?;
    if crate::whose::judge(&v).state != "mine" {
        return Err(OTHER.into());
    }
    Ok(me)
}

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn outpoints(v: &Value) -> Result<Vec<(String, u32)>, String> {
    let a = v.as_array().ok_or("자리 목록을 확인해 주세요.")?;
    if a.len() > 500 {
        return Err("자리 목록이 너무 길어요.".into());
    }
    a.iter()
        .map(|o| {
            let t = o["txid"].as_str().filter(|t| hex64(t)).ok_or("자리 목록을 확인해 주세요.")?;
            let n = o["vout"].as_u64().filter(|n| *n <= u32::MAX as u64).ok_or("자리 목록을 확인해 주세요.")?;
            Ok((t.to_string(), n as u32))
        })
        .collect()
}

fn op_json(list: &[(String, u32)]) -> Value {
    Value::Array(list.iter().map(|(t, v)| json!({ "txid": t, "vout": v })).collect())
}

/// 노드 지갑을 잠깐 열고 서명 → 다시 잠금(맞교환과 같은 길).
async fn node_sign(hex: &str, sighash: &str, passphrase: &str) -> Result<String, String> {
    let was = crate::swap::unlock_for(Some(passphrase.to_string())).await.map_err(|_| AUTH.to_string())?;
    let r = crate::raven::call_rpc("signrawtransaction", json!([hex, Value::Null, Value::Null, sighash])).await;
    crate::swap::relock_for(was).await;
    let r = r.map_err(|_| "서명하지 못했어요. 아무것도 보내지 않았어요.".to_string())?;
    r["hex"].as_str().filter(|h| !h.is_empty()).map(str::to_string).ok_or_else(|| "서명하지 못했어요. 아무것도 보내지 않았어요.".into())
}

async fn send_raw(hex: &str) -> Result<String, String> {
    let tx = parse(hex)?;
    let expected = {
        let mut d: [u8; 32] = Sha256::digest(Sha256::digest(hex::decode(hex).map_err(|e| e.to_string())?)).into();
        d.reverse();
        hex::encode(d)
    };
    let _ = tx;
    let r = crate::raven::call_rpc("sendrawtransaction", json!([hex])).await.map_err(|e| format!("보내지 못했어요: {e}"))?;
    if r.as_str() != Some(expected.as_str()) {
        return Err("보냈는지 확인하지 못했어요. 다시 누르지 말고 몇 분 뒤 확인해 주세요.".into());
    }
    crate::refund::remember_ours(&expected);
    Ok(expected)
}

/// 자리 잠그기(노드가 다른 송금에 쓰지 않게). 지갑 것이 아니거나 이미 쓴 자리는 조용히 건너뛴다.
async fn lock_each(lock: bool, list: &[(String, u32)]) {
    for (t, v) in list {
        let _ = crate::raven::call_rpc("lockunspent", json!([!lock, [{ "txid": t, "vout": v }]])).await;
    }
}

fn hold_saved() -> Vec<(String, u32)> {
    std::fs::read_to_string(crate::paths::app_file(HOLD_FILE)).ok().and_then(|s| serde_json::from_str::<Value>(&s).ok()).and_then(|v| outpoints(&v).ok()).unwrap_or_default()
}

// ── 명령 ───────────────────────────────────────────────────────────────────

fn http() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(25))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| e.to_string())
}

async fn get_text(path: &str, max: usize) -> Result<String, String> {
    let r = http()?.get(format!("{}{path}", origin())).header("accept", "application/json").send().await.map_err(|_| "지금은 경매 서버에 닿지 않아요. 잠시 뒤 다시 시도해 주세요.".to_string())?;
    if !r.status().is_success() {
        return Err("지금은 경매 서버에 닿지 않아요. 잠시 뒤 다시 시도해 주세요.".into());
    }
    let body = r.text().await.map_err(|e| e.to_string())?;
    if body.len() > max {
        return Err("경매 목록이 너무 커요.".into());
    }
    Ok(body)
}

/// 이 컴퓨터가 쓰는 경매 이름(주소). 아직 안 열었으면 null.
#[tauri::command]
pub async fn auction_me() -> Value {
    json!({ "address": me_saved() })
}

/// 「경매 지갑 열기」 — 지갑 암호로 다시 인증해 첫 받기 주소(공개 값)만 적어 둔다.
#[tauri::command]
pub async fn auction_open(passphrase: String) -> Result<Value, String> {
    let _g = GATE.lock().await;
    let version = if harness_regtest() { REGTEST } else { crate::words::MAINNET };
    let address = with_seed(&NativeRpc, Text(passphrase), |seed| crate::words::address_at(seed, 0, 0, version)).await.map_err(|_| AUTH.to_string())?;
    // 경매 이름은 늘 메인넷 글자(R…) — regtest 시험에서도 같은 hash160 을 R 글자로 적는다.
    let address = if harness_regtest() { address_of(&p2pkh(&address)?).ok_or(NODE)? } else { address };
    let v = crate::raven::call_rpc("validateaddress", json!([node_addr(&address)])).await.map_err(|_| NODE.to_string())?;
    if crate::whose::judge(&v).state != "mine" {
        return Err("이 지갑의 첫 주소를 노드에서 찾지 못했어요. 12단어 지갑인지 확인해 주세요.".into());
    }
    std::fs::write(crate::paths::app_file(ME_FILE), json!({ "address": address }).to_string()).map_err(|e| e.to_string())?;
    Ok(json!({ "address": address }))
}

/// 경매 목록(서버 글자 그대로 — 화면이 core 로 다시 계산·검증한다). ?v=2 = 수량 경매를 아는 판.
#[tauri::command]
pub async fn auction_list() -> Result<String, String> {
    // ?v=3 = 수량형 이용료 0 을 아는 앱(12-03). v=2 로 부르면 서버가 feeBps 0 수량형 경매를 빼고 준다.
    get_text("/api/auctions?v=3", MAX_LIST).await
}

/// 서명한 경매 글을 창구에 전한다. 화면이 core `verifyAuction` 으로 확인한 그 글자 그대로.
#[tauri::command]
pub async fn auction_publish(event: String) -> Result<String, String> {
    if event.len() > MAX_EVENT || !event_ok(&serde_json::from_str::<Value>(&event).map_err(|_| "경매 글을 확인해 주세요.".to_string())?) {
        return Err("경매 글을 확인해 주세요.".into());
    }
    let r = http()?
        .post(format!("{}/api/auctions/event", origin()))
        .header("content-type", "application/json")
        .body(event)
        .send()
        .await
        .map_err(|_| "지금은 경매 서버에 닿지 않아요. 잠시 뒤 다시 시도해 주세요.".to_string())?;
    let status = r.status();
    let body = r.text().await.unwrap_or_default();
    if !status.is_success() {
        let why = serde_json::from_str::<Value>(&body).ok().and_then(|v| v["error"].as_str().map(str::to_string)).filter(|s| s.chars().any(|c| ('가'..='힣').contains(&c)));
        return Err(why.unwrap_or_else(|| "서버가 접수하지 않았어요. 마감 시각·다음 입찰가·서버 연결을 확인해 주세요.".into()));
    }
    Ok(body)
}

/// 공개 장부 조회 — 이 컴퓨터 노드 먼저, 안 되면 폰·웹과 같은 공개 연결. kind = coins | coin | asset.
#[tauri::command]
pub async fn auction_chain(kind: String, address: Option<String>, txid: Option<String>, vout: Option<u32>, name: Option<String>) -> Result<Value, String> {
    let (local, path) = match kind.as_str() {
        "coins" => {
            let a = address.filter(|a| p2pkh(a).is_ok()).ok_or("주소를 확인해 주세요.")?;
            (crate::companion::local_coins(&a).await, format!("/api/chain/coins?address={a}"))
        }
        "coin" => {
            let t = txid.filter(|t| hex64(t)).ok_or("거래 위치를 확인해 주세요.")?;
            let n = vout.ok_or("거래 위치를 확인해 주세요.")?;
            (crate::companion::local_coin(&t, n).await, format!("/api/chain/coin?txid={t}&vout={n}"))
        }
        "asset" => {
            let n = name.filter(|n| crate::auction::is_auctionable_asset(n)).ok_or("자산 이름을 확인해 주세요.")?;
            let q: String = n.bytes().map(|b| if b.is_ascii_alphanumeric() || b == b'_' || b == b'.' { (b as char).to_string() } else { format!("%{b:02X}") }).collect();
            (crate::companion::local_asset(&n).await, format!("/api/chain/asset?name={q}"))
        }
        _ => return Err("조회 종류를 확인해 주세요.".into()),
    };
    if let Ok(v) = local {
        return Ok(v);
    }
    let text = get_text(&path, 8_000_000).await.map_err(|_| "공개 장부를 읽지 못했어요. 노드와 인터넷 연결을 확인해 주세요.".to_string())?;
    serde_json::from_str(&text).map_err(|_| "공개 장부 답을 읽지 못했어요.".into())
}

/// 경매 글 하나에 서명(입찰·등록·낙찰 확정·내리기·정산 확인). 열쇠는 이 함수 안에서 만들고 지운다.
/// `created_at` = 화면이 계산한 서버 시각(ms). 이 컴퓨터 시계와 하루 넘게 차이 나면 거절.
#[tauri::command]
pub async fn auction_sign(passphrase: String, body: Value, created_at: u64) -> Result<String, String> {
    let _g = GATE.lock().await;
    body_ok(&body)?;
    if created_at.abs_diff(now_ms()) > 86_400_000 {
        return Err("이 컴퓨터 시계를 확인해 주세요.".into());
    }
    let me = me_checked().await?;
    let mut nonce = [0u8; 16];
    rand::RngCore::fill_bytes(&mut rand::rngs::OsRng, &mut nonce);
    let event = with_seed(&NativeRpc, Text(passphrase), |seed| {
        let mut key = crate::identity::derive(seed, path0())?;
        let out = sign_event(&key, &body, created_at, &nonce).ok();
        crate::words::wipe_bytes(&mut key);
        out
    })
    .await
    .map_err(|_| AUTH.to_string())?;
    if event["address"].as_str() != Some(me.as_str()) {
        return Err(OTHER.into());
    }
    js_stringify(&event)
}

async fn terms_of(v: &Value) -> Result<Terms, String> {
    let at = |o: &Value| -> Result<(String, u32), String> { outpoints(&json!([o])).map(|mut x| x.remove(0)) };
    let (t, n) = at(&v["asset"])?;
    let asset = node_coin(&t, n).await?.ok_or("경매 자산이 이미 옮겨졌어요. 경매 기록을 새로 읽어 주세요.")?;
    let mut funding = Vec::new();
    for (t, n) in outpoints(&v["funding"])? {
        funding.push(node_coin(&t, n).await?.ok_or("입찰에 잡아 둔 RVN이 이미 쓰였어요. 경매 기록을 새로 읽어 주세요.")?);
    }
    let num = |k: &str| v[k].as_u64().ok_or_else(|| "경매 조건을 확인해 주세요.".to_string());
    Ok(Terms {
        asset,
        seller: v["seller"].as_str().unwrap_or_default().into(),
        price: num("price")?,
        buyer: v["buyer"].as_str().unwrap_or_default().into(),
        funding,
        network_fee: num("networkFee")?,
        amount_units: num("amountUnits")?,
    })
}

/// 판매자: 낙찰 제안(0번 입력만 ALL|ANYONECANPAY 서명). 이 글자만으로는 아무 일도 안 일어난다 —
/// 낙찰자가 자기 RVN 을 붙여 완성해야 거래가 된다. 돌려준 글자는 화면이 core `checkAuctionOffer` 로 다시 본다.
#[tauri::command]
pub async fn auction_offer(passphrase: String, terms: Value) -> Result<String, String> {
    let _g = GATE.lock().await;
    let me = me_checked().await?;
    let t = terms_of(&terms).await?;
    if t.seller != me {
        return Err(OTHER.into());
    }
    let (tx, _, _) = template(&t)?;
    let signed = node_sign(&serialize(&tx)?, "ALL|ANYONECANPAY", &passphrase).await?;
    let back = parse(&signed)?;
    offer_matches(&back, &t)?;
    Ok(signed)
}

/// 낙찰자: 판매자 제안에 내 RVN 을 붙여 서명하고 보낸다. 조건이 한 글자라도 다르면 서명 전에 멈춘다.
#[tauri::command]
pub async fn auction_pay(passphrase: String, offer: String, terms: Value) -> Result<Value, String> {
    let _g = GATE.lock().await;
    let me = me_checked().await?;
    let t = terms_of(&terms).await?;
    if t.buyer != me {
        return Err(OTHER.into());
    }
    let mut tx = parse(&offer)?;
    offer_matches(&tx, &t)?;
    tx.inputs.extend(t.funding.iter().map(|c| TxIn { txid: c.txid.clone(), vout: c.vout, script: vec![] }));
    let unsigned = serialize(&tx)?;
    let signed = parse(&node_sign(&unsigned, "ALL", &passphrase).await?)?;
    // 노드가 서명만 붙였는지: 입력·출력 그대로, 판매자 서명 그대로, 내 입력은 모두 서명됨.
    if stripped(&signed) != stripped(&tx)
        || signed.inputs[0].script != tx.inputs[0].script
        || signed.inputs[1..].iter().any(|i| sighash_of(&i.script) != Some(0x01))
    {
        return Err("서명하지 못했어요. 아무것도 보내지 않았어요.".into());
    }
    let txid = send_raw(&serialize(&signed)?).await?;
    Ok(json!({ "txid": txid }))
}

/// 판매자: 경매에 올릴 수량만 내 경매 주소로 따로 담는다(정확히 Q개만 든 새 자리).
/// `from` 이 있으면 그 자리(지난 경매 자리)의 Q개를 새 자리로 옮긴다 — 지난 낙찰 제안이 이 거래 뒤로는 못 쓰인다(회수·다음 분에게 넘기기).
/// `keep` = 다른 경매가 쓰는 자리(노드가 골라 옮기지 않게 잠깐 잠근다).
#[tauri::command]
pub async fn auction_lot(passphrase: String, asset: String, amount_units: u64, from: Option<Value>, keep: Value) -> Result<Value, String> {
    let _g = GATE.lock().await;
    let me = me_checked().await?;
    if !crate::auction::is_auctionable_asset(&asset) || !crate::auction::lot_amount_ok(&asset, amount_units, 8) {
        return Err("자산과 수량을 확인해 주세요.".into());
    }
    let keep = outpoints(&keep)?;
    let want = transfer_script(&me, &asset, amount_units)?;
    let txid = match from {
        None => {
            lock_each(true, &keep).await;
            let was = crate::swap::unlock_for(Some(passphrase)).await;
            let r = match was {
                Ok(was) => {
                    let qty = amount_units as f64 / 1e8;
                    let me = node_addr(&me);
                    let r = crate::raven::call_rpc("transfer", json!([asset, qty, me])).await;
                    crate::swap::relock_for(was).await;
                    r.map_err(|e| format!("묶음을 담지 못했어요: {e}"))
                }
                Err(_) => Err(AUTH.to_string()),
            };
            lock_each(false, &keep).await;
            let held = hold_saved();
            lock_each(true, &held).await;
            let id = r?.as_array().and_then(|a| a.first()).and_then(Value::as_str).filter(|t| hex64(t)).map(str::to_string).ok_or("묶음을 담지 못했어요.")?;
            crate::refund::remember_ours(&id);
            id
        }
        Some(from) => {
            let (t, n) = outpoints(&json!([from]))?.remove(0);
            let lot = node_coin(&t, n).await?.ok_or("경매 자산이 이미 옮겨졌어요. 결제가 끝났는지 경매 기록을 새로 확인해 주세요.")?;
            if lot.address != me || lot.asset.as_ref() != Some(&(asset.clone(), amount_units)) {
                return Err("경매 자산이 이미 옮겨졌어요. 결제가 끝났는지 경매 기록을 새로 확인해 주세요.".into());
            }
            // 수수료 낼 RVN: 노드 지갑의 확정된 RVN(잠긴 자리·경매 자리는 노드가 빼고 준다).
            let fee = (crate::swap::FEE * 1e8) as u64;
            let list = crate::raven::call_rpc("listunspent", json!([1])).await.map_err(|_| NODE.to_string())?;
            let mut rvn: Vec<(String, u32, u64)> = list
                .as_array()
                .cloned()
                .unwrap_or_default()
                .iter()
                .filter(|u| u["spendable"] != false && u.get("assetName").is_none())
                .filter_map(|u| {
                    let script = hex::decode(u["scriptPubKey"].as_str()?).ok()?;
                    (script.len() == 25 && script[..3] == [0x76, 0xa9, 0x14]).then_some(())?;
                    Some((u["txid"].as_str()?.to_string(), u["vout"].as_u64()? as u32, (u["amount"].as_f64()? * 1e8).round() as u64))
                })
                .filter(|(t, v, _)| !keep.contains(&(t.clone(), *v)) && !(t == &lot.txid && *v == lot.vout))
                .collect();
            rvn.sort_by(|a, b| b.2.cmp(&a.2));
            let mut picked = Vec::new();
            let mut have = 0u64;
            for c in rvn {
                if have >= fee + 1_000_000 {
                    break;
                }
                have += c.2;
                picked.push(c);
            }
            if have < fee + 1_000_000 {
                return Err("수수료로 낼 RVN이 모자라요(0.11 RVN 이상 필요해요).".into());
            }
            let change_to = crate::raven::call_rpc("getrawchangeaddress", json!([])).await.map_err(|_| NODE.to_string())?;
            let change_to = change_to.as_str().filter(|a| p2pkh(a).is_ok()).ok_or(NODE)?.to_string();
            let mut inputs = vec![TxIn { txid: lot.txid.clone(), vout: lot.vout, script: vec![] }];
            inputs.extend(picked.iter().map(|(t, v, _)| TxIn { txid: t.clone(), vout: *v, script: vec![] }));
            let tx = Tx { version: 2, locktime: 0, inputs, outputs: vec![TxOut { sats: 0, script: want.clone() }, TxOut { sats: have - fee, script: p2pkh(&change_to)? }] };
            let signed = parse(&node_sign(&serialize(&tx)?, "ALL", &passphrase).await?)?;
            if stripped(&signed) != stripped(&tx) || signed.inputs.iter().any(|i| sighash_of(&i.script) != Some(0x01)) {
                return Err("서명하지 못했어요. 아무것도 보내지 않았어요.".into());
            }
            send_raw(&serialize(&signed)?).await?
        }
    };
    // 새 자리 번호: 그 거래에서 정확히 Q개가 내 경매 주소로 가는 출력.
    // 노드 지갑이 만든 거래(`transfer`)는 입력 순번이 0xfffffffe(locktime = 높이)라 경매 정산용 엄격한 `parse` 로는 못 읽는다 —
    // 노드가 풀어 준 출력 잠금 글자로 찾는다(12-02 regtest 실거래 시험에서 발견: 묶음 담기가 늘 「자리를 찾지 못했어요」).
    let raw = crate::raven::call_rpc("gettransaction", json!([txid])).await.ok().and_then(|v| v["hex"].as_str().map(str::to_string));
    let decoded = match raw {
        Some(h) => crate::raven::call_rpc("decoderawtransaction", json!([h])).await.ok(),
        None => None,
    };
    let want_hex = hex::encode(&want);
    let vout = decoded
        .and_then(|d| d["vout"].as_array().and_then(|outs| outs.iter().find(|o| o["scriptPubKey"]["hex"].as_str() == Some(want_hex.as_str())).and_then(|o| o["n"].as_u64())))
        .ok_or("묶음을 담았지만 자리를 찾지 못했어요. 잠시 뒤 다시 확인해 주세요.")?;
    lock_each(true, &[(txid.clone(), vout as u32)]).await;
    Ok(json!({ "txid": txid, "vout": vout }))
}

/// 입찰에 쓸 RVN 을 내 경매 주소로 모은다(지갑 안에서 도는 일 — 받는 곳은 내 주소뿐).
#[tauri::command]
pub async fn auction_fund(passphrase: String, sats: u64, keep: Value) -> Result<Value, String> {
    let _g = GATE.lock().await;
    let me = me_checked().await?;
    if !(COIN..=MAX_SAFE).contains(&sats) {
        return Err("금액을 확인해 주세요.".into());
    }
    let keep = outpoints(&keep)?;
    lock_each(true, &keep).await;
    let r = match crate::swap::unlock_for(Some(passphrase)).await {
        Ok(was) => {
            let me = node_addr(&me);
            let r = crate::raven::call_rpc("sendtoaddress", json!([me, sats as f64 / 1e8, "RavenVault 경매 입찰 준비", "", false])).await;
            crate::swap::relock_for(was).await;
            r.map_err(|e| format!("모으지 못했어요: {e}"))
        }
        Err(_) => Err(AUTH.to_string()),
    };
    lock_each(false, &keep).await;
    let held = hold_saved();
    lock_each(true, &held).await;
    let txid = r?.as_str().filter(|t| hex64(t)).map(str::to_string).ok_or("모으지 못했어요.")?;
    crate::refund::remember_ours(&txid);
    Ok(json!({ "txid": txid }))
}

/// 경매가 잡아 둔 자리(내 등록 묶음·내 입찰 RVN)를 노드가 다른 송금에 쓰지 않게 잠근다.
/// 지난번에 잠갔는데 이제 필요 없는 자리는 푼다. 노드를 다시 켜면 잠금이 풀리므로 경매 목록을 읽을 때마다 다시 건다.
#[tauri::command]
pub async fn auction_hold(outpoints_now: Value) -> Result<Value, String> {
    let _g = GATE.lock().await;
    let now = outpoints(&outpoints_now)?;
    let before = hold_saved();
    let free: Vec<_> = before.iter().filter(|o| !now.contains(o)).cloned().collect();
    lock_each(false, &free).await;
    lock_each(true, &now).await;
    std::fs::write(crate::paths::app_file(HOLD_FILE), op_json(&now).to_string()).map_err(|e| e.to_string())?;
    Ok(json!({ "held": now.len(), "freed": free.len() }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(n: u8) -> [u8; 32] {
        let mut k = [7u8; 32];
        k[31] = n;
        k
    }
    fn addr(n: u8) -> String {
        let pk = secp256k1::PublicKey::from_secret_key(&secp256k1::Secp256k1::new(), &secp256k1::SecretKey::from_byte_array(&key(n)).unwrap()).serialize();
        hash160_address(&pk)
    }

    #[test]
    fn numbers_are_written_like_javascript() {
        for (f, s) in [
            (0.5, "0.5"), (1.0, "1"), (1000.0, "1000"), (0.1 + 0.2, "0.30000000000000004"), (1e-6, "0.000001"), (1.5e-7, "1.5e-7"),
            (1e-8, "1e-8"), (123.456, "123.456"), (21e9, "21000000000"), (1e21, "1e+21"), (1.25e22, "1.25e+22"), (-2.5, "-2.5"), (0.00001234, "0.00001234"),
        ] {
            assert_eq!(js_f64(f).unwrap(), s, "{f}");
        }
        assert!(js_f64(f64::NAN).is_none());
    }

    #[test]
    fn strings_are_escaped_like_javascript() {
        let v = json!({"b": "줄\n바꿈 \"따옴표\" \\ \u{1}", "a": [1, 0.5, null, true]});
        assert_eq!(js_stringify(&v).unwrap(), "{\"b\":\"줄\\n바꿈 \\\"따옴표\\\" \\\\ \\u0001\",\"a\":[1,0.5,null,true]}");
    }

    #[test]
    fn a_signed_event_verifies_and_one_changed_letter_breaks_it() {
        let body = json!({"type": "bid", "auction": "a".repeat(64), "amountSats": 500_000_000u64, "funding": [{"txid": "b".repeat(64), "vout": 1}], "networkFeeSats": 400_000});
        let e = sign_event(&key(1), &body, 1_796_083_200_000, &[3u8; 16]).unwrap();
        assert!(event_ok(&e));
        assert_eq!(e["address"], addr(1));
        // 같은 열쇠·시각·nonce 면 같은 글(RFC6979) — 폰 core 와 맞춰 보는 시험(scripts/auction.test.mjs)의 바탕.
        assert_eq!(e, sign_event(&key(1), &body, 1_796_083_200_000, &[3u8; 16]).unwrap());
        let mut bad = e.clone();
        bad["body"]["amountSats"] = json!(500_000_001u64);
        assert!(!event_ok(&bad));
    }

    #[test]
    fn listing_must_carry_the_one_percent_and_our_fee_address() {
        let ok = json!({"type":"listing","asset":"PLAYX","description":"","startSats":100_000_000u64,"closesAt":1u64,"txid":"a".repeat(64),"vout":0,"feeBps":100,"feeAddress":PLATFORM_ADDRESS,"assetAmount":10});
        assert!(body_ok(&ok).is_ok(), "옛 수량형 등록(feeBps 100)도 읽는다");
        let mut zero = ok.clone();
        zero["feeBps"] = json!(0);
        assert!(body_ok(&zero).is_ok(), "새 수량형 등록은 feeBps 0");
        let unique = json!({"type":"listing","asset":"PLAYX#A1","description":"","startSats":100_000_000u64,"closesAt":1u64,"txid":"a".repeat(64),"vout":0,"feeBps":100,"feeAddress":PLATFORM_ADDRESS});
        assert!(body_ok(&unique).is_ok());
        let mut unique0 = unique.clone();
        unique0["feeBps"] = json!(0);
        assert!(body_ok(&unique0).is_err(), "한 점(#)에 0 은 거절");
        for (k, v) in [("feeBps", json!(50)), ("feeAddress", json!(addr(9))), ("asset", json!("PLAYX!")), ("startSats", json!(99_999_999u64))] {
            let mut b = ok.clone();
            b[k] = v;
            assert!(body_ok(&b).is_err(), "{k}");
        }
        assert!(body_ok(&json!({"type":"refund"})).is_err());
    }

    /// 폰·웹 core 가 이 데스크탑에서 만든 글을 받아들이는지 — 같은 시험 열쇠로 만든 core 글과 바이트가 같아야 한다.
    /// 벡터는 scripts/auction.test.mjs 가 core/market/auction.ts(바이트 그대로 복사본)로 만든다.
    #[test]
    fn desktop_signatures_match_the_phone_core_vectors() {
        let v: Value = serde_json::from_str(include_str!("../../scripts/auction-vectors.json")).unwrap();
        for e in v["events"].as_array().unwrap() {
            assert!(event_ok(e), "core 글을 못 읽는다: {e}");
            let k = key(e["_key"].as_u64().unwrap() as u8);
            let nonce: [u8; 16] = hex::decode(e["nonce"].as_str().unwrap()).unwrap().try_into().unwrap();
            let mine = sign_event(&k, &e["body"], e["createdAt"].as_u64().unwrap(), &nonce).unwrap();
            assert_eq!(mine["id"], e["id"]);
            assert_eq!(mine["signature"], e["signature"], "같은 열쇠·글이면 같은 서명이어야 한다");
        }
        for case in v["templates"].as_array().unwrap() {
            let coin = |c: &Value| Coin {
                txid: c["txid"].as_str().unwrap().into(), vout: c["vout"].as_u64().unwrap() as u32, address: c["address"].as_str().unwrap().into(),
                sats: c["satoshis"].as_u64().unwrap(), confirmations: 1,
                asset: c["assetName"].as_str().map(|n| (n.to_string(), (c["assetAmount"].as_f64().unwrap() * 1e8).round() as u64)),
            };
            let t = Terms {
                asset: coin(&case["asset"]), seller: case["seller"].as_str().unwrap().into(), price: case["price"].as_u64().unwrap(),
                buyer: case["buyer"].as_str().unwrap().into(), funding: case["funding"].as_array().unwrap().iter().map(coin).collect(),
                network_fee: case["networkFee"].as_u64().unwrap(), amount_units: case["amountUnits"].as_u64().unwrap(),
            };
            let (tx, fee, change) = template(&t).unwrap();
            assert_eq!(serialize(&tx).unwrap(), case["unsigned"].as_str().unwrap(), "정산 거래 모양이 core 와 다르다");
            assert_eq!(fee, case["feeSats"].as_u64().unwrap());
            assert_eq!(change, case["changeSats"].as_u64().unwrap());
            // core 가 판매자 열쇠로 서명한 제안을 데스크탑 낙찰자 쪽이 그대로 받아들인다.
            offer_matches(&parse(case["offer"].as_str().unwrap()).unwrap(), &t).unwrap();
        }
    }

    fn coin(n: u8, address: &str, sats: u64, asset: Option<(&str, u64)>) -> Coin {
        Coin { txid: format!("{n:02x}").repeat(32), vout: 0, address: address.into(), sats, asset: asset.map(|(a, u)| (a.into(), u)), confirmations: 1 }
    }
    fn terms() -> Terms {
        Terms { asset: coin(1, &addr(1), 0, Some(("PLAYX", 1000 * COIN))), seller: addr(1), price: 50 * COIN, buyer: addr(2),
                funding: vec![coin(2, &addr(2), 60 * COIN, None)], network_fee: 400_000, amount_units: 1000 * COIN }
    }

    fn unique_terms() -> Terms {
        Terms { asset: coin(1, &addr(1), 0, Some(("PLAYX#A1", COIN))), amount_units: COIN, ..terms() }
    }

    /// 12-03: 수량형 묶음 = 이용료 0 · 이용료 출력 없음. 판매자 직접 · Q개 전량 낙찰자 · 나머지는 거스름.
    #[test]
    fn a_fungible_lot_has_no_fee_output() {
        let (tx, fee, change) = template(&terms()).unwrap();
        assert_eq!(fee, 0);
        assert_eq!(tx.outputs.len(), 3, "[판매자, 자산, 거스름] — 이용료 출력 없음");
        assert_eq!(tx.outputs[0], TxOut { sats: 50 * COIN, script: p2pkh(&addr(1)).unwrap() }, "0번 출력 = 판매자 직접");
        assert_eq!(tx.outputs[1].script, transfer_script(&addr(2), "PLAYX", 1000 * COIN).unwrap(), "Q개 전량이 낙찰자에게");
        assert_eq!(tx.outputs[2], TxOut { sats: change, script: p2pkh(&addr(2)).unwrap() });
        assert_eq!(change, 60 * COIN - 50 * COIN - 400_000);
        assert!(!tx.outputs.iter().any(|o| o.script == p2pkh(PLATFORM_ADDRESS).unwrap()));
    }

    /// 한 점(#, 1개)은 그대로 1%.
    #[test]
    fn the_seller_is_paid_directly_and_a_unique_lot_pays_one_percent() {
        let (tx, fee, change) = template(&unique_terms()).unwrap();
        assert_eq!(tx.outputs[0], TxOut { sats: 50 * COIN, script: p2pkh(&addr(1)).unwrap() }, "0번 출력 = 판매자 직접");
        assert_eq!(tx.outputs[1].script, transfer_script(&addr(2), "PLAYX#A1", COIN).unwrap());
        assert_eq!(tx.outputs[2], TxOut { sats: fee, script: p2pkh(PLATFORM_ADDRESS).unwrap() });
        assert_eq!(fee, 50_000_000, "50 RVN 의 1% = 0.5 RVN");
        assert_eq!(change, 60 * COIN - 50 * COIN - fee - 400_000);
        assert!((FEE_BPS as f64 / 10_000.0 - crate::auction::SETTLE_FEE_RATE).abs() < 1e-12, "화면 요율과 체인 요율이 다르다");
    }

    #[test]
    fn unique_lot_rule_matches_core() {
        assert!(is_unique_lot("PLAYX#A1", COIN));
        assert!(!is_unique_lot("PLAYX#A1", 2 * COIN), "수량 1 이 아니면 한 점이 아니다");
        assert!(!is_unique_lot("#KYC", COIN), "맨 앞 # = 자격 자산");
        assert!(!is_unique_lot("PLAYX", COIN), "# 없는 1개도 수량형");
        assert!(!is_unique_lot("PLAYX/GOLD", 150));
        // 한 정의: 경매의 한 점 판정과 같은 답(깨진 이름·주인 자격은 한 점이 아니다).
        for (name, want) in [("PLAYX#A1", true), ("PLAYX/MUSIC#B", true), ("PLAYX#", false), ("PLAYX#a#b", false), ("PLAYX#A1!", false), ("#KYC", false)] {
            assert_eq!(is_unique_lot(name, COIN), want, "{name}");
            assert_eq!(crate::auction::is_unique_asset(name), want, "{name}");
        }
        // 수량을 못 읽으면 한 점이 아니다 → 요율 0(주석과 코드가 같은 말).
        assert_eq!(asset_trade_fee_rate("PLAYX#A1", f64::NAN, 0.01), 0.0);
        assert_eq!(asset_trade_fee_bps("PLAYX", 10 * COIN), 0);
        assert_eq!(asset_trade_fee_bps("PLAYX#A1", COIN), 100);
        assert_eq!(service_fee(50 * COIN, 0), 0);
        assert_eq!(asset_trade_fee_rate("PLAYX", 3.0, 0.01), 0.0);
        assert_eq!(asset_trade_fee_rate("PLAYX#A1", 1.0, 0.01), 0.01);
        assert_eq!(asset_trade_fee_rate("PLAYX#A1", f64::NAN, 0.01), 0.0);
    }

    /// 옛 앱(12-03 전)이 수량형에도 1% 를 넣어 서명한 제안 — 알아보고 「판매자 앱 업데이트」를 알린다. 돈은 안 나간다.
    #[test]
    fn a_legacy_fungible_offer_is_recognised_and_refused() {
        let t = terms();
        let (now, _, _) = template(&t).unwrap();
        let mut old = legacy_fungible_template(&t, &now).unwrap();
        assert_eq!(old.outputs.len(), 4);
        old.inputs[0].script = { let mut s = vec![71u8]; s.extend(std::iter::repeat_n(1u8, 70)); s.push(0x81); s.push(33); s.extend([2u8; 33]); s };
        assert_eq!(offer_matches(&old, &t).unwrap_err(), LEGACY_OFFER);
        // 한 점은 옛 모양 = 지금 모양(1%) — 그대로 받는다.
        let u = unique_terms();
        let (mut tx, _, _) = template(&u).unwrap();
        tx.inputs[0].script = old.inputs[0].script.clone();
        offer_matches(&tx, &u).unwrap();
    }

    #[test]
    fn templates_refuse_what_core_refuses() {
        let mut t = terms();
        t.amount_units = 999 * COIN;
        assert!(template(&t).is_err(), "자리 수량 ≠ 묶음 수량(거스름 자산이 낙찰자에게 새는 길)");
        let mut t = terms();
        t.asset.asset = Some(("PLAYX!".into(), COIN));
        t.amount_units = COIN;
        assert!(template(&t).is_err(), "발행 권한");
        let mut t = terms();
        t.funding[0].address = addr(3);
        assert!(template(&t).is_err(), "남의 RVN");
        let mut t = terms();
        t.funding[0].sats = 50 * COIN;
        assert!(template(&t).is_err(), "모자란 돈");
        let mut t = terms();
        t.buyer = addr(1);
        assert!(template(&t).is_err(), "자기 경매 낙찰");
    }

    #[test]
    fn a_changed_offer_is_refused_before_paying() {
        let t = terms();
        let (mut tx, _, _) = template(&t).unwrap();
        tx.inputs[0].script = {
            let mut s = vec![71u8];
            s.extend(std::iter::repeat_n(1u8, 70));
            s.push(0x81);
            s.push(33);
            s.extend([2u8; 33]);
            s
        };
        offer_matches(&tx, &t).unwrap();
        let mut worse = tx.clone();
        worse.outputs[0].sats -= 1;
        assert!(offer_matches(&worse, &t).is_err(), "판매 대금이 바뀐 제안");
        let mut single = tx.clone();
        single.inputs[0].script[71] = 0x83;
        assert!(offer_matches(&single, &t).is_err(), "SINGLE 제안은 경매 조건을 못 묶는다");
        let mut more = tx.clone();
        more.outputs.push(TxOut { sats: 1, script: p2pkh(&addr(5)).unwrap() });
        assert!(offer_matches(&more, &t).is_err());
        assert_eq!(parse(&serialize(&tx).unwrap()).unwrap(), tx);
    }

    #[test]
    fn asset_scripts_round_trip() {
        let s = transfer_script(&addr(2), "PLAYX/GOLD", 12_345).unwrap();
        assert_eq!(script_asset(&s).unwrap(), Some(("PLAYX/GOLD".into(), 12_345)));
        assert_eq!(script_asset(&p2pkh(&addr(2)).unwrap()).unwrap(), None);
        assert_eq!(address_of(&s).unwrap(), addr(2));
    }

    /// 열쇠·단어가 IPC 로 나가지 않는다: 명령이 돌려주는 것은 주소·서명된 글·거래 번호뿐.
    #[test]
    fn no_key_export_or_wallet_wide_dump() {
        let src = include_str!("auction_desk.rs");
        let body = &src[..src.find("#[cfg(test)]").unwrap()];
        for bad in ["dumpprivkey", "dumpwallet", "importprivkey", "getmywords\"", "\"word_list\"", "secret_bytes()"] {
            assert!(!body.contains(bad), "{bad}");
        }
        // 노드에 보내는 곳: sendtoaddress 는 내 경매 주소(me)로만, transfer 도 me 로만.
        assert!(body.contains("json!([me, sats as f64 / 1e8"));
        assert!(body.contains("json!([asset, qty, me])"));
    }
}
