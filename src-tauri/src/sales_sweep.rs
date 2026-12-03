//! 판매 계정 → 내 지갑으로 옮기기(12-01).
//!
//! 판매 계정(같은 12단어의 m/44'/175'/100') 받는 주소 0~99번 + 상품용 999번에 들어온 **RVN만** 모아
//! 이 지갑의 첫 받는 주소(`sales.owner` = m/44'/175'/0'/0/0)로 한 번에 옮긴다.
//!
//! ## 🔴 지키는 것
//! - **받는 곳은 고정**: 늘 저장해 둔 `sales.owner`. 화면은 주소를 넘기지 못한다(명령에 그런 칸이 없다).
//!   그 주소가 지금 지갑 것인지 노드(`validateaddress` → mine)가 먼저 판정한다(`owner_check`).
//! - **노드가 기준**: 동전 후보는 노드 주소 색인(`getaddressutxos`) 또는 공개 Blockbook 에서 오지만, 하나하나
//!   이 컴퓨터 노드의 `gettxout` 으로 다시 본다 — 아직 안 쓰였고(메모리풀 포함), 1회 이상 확정됐고, 금액이 같고,
//!   스크립트가 **그 판매 주소로 가는 평범한 P2PKH 정확히 그대로**여야 한다. 자산(토큰) 출력·P2SH·모르는 모양은 뺀다.
//! - **화면 숫자를 믿지 않는다**: 보내기 때 미리보기를 다시 계산하고, 화면이 본 「옮길 돈」과 다르면 멈춘다.
//! - **열쇠**: 지갑 암호로 다시 인증(`with_seed`)한 그 자리에서 **쓰는 주소의 개인키만** 만들고, 만든 열쇠의 주소가
//!   그 동전의 주소와 같은지 확인한 뒤(다르면 서명 전에 멈춤) 노드 `signrawtransaction` 의 privkeys 칸으로만 건넨다.
//!   그 부름은 비밀 전용 통로(`raven::sales_secret_rpc` — 기록·관찰자·노드 오류 글 없음, 버퍼 지움)로 간다.
//!   열쇠는 IPC 로 건너가지 않고, 기록·파일에 남지 않으며, 쓰고 나면 지운다(`Text`).
//! - **두 번 누르기**: 한 번에 하나만(`SEND`). 같은 동전을 두 번 써도 받는 곳이 같아 하나만 확정되지만, 애초에 막는다.
//! - 지갑 전체 잠금 풀기로 보내는 `sendtoaddress`·`importprivkey`·`dumpprivkey` 는 이 파일에 없다(아래 시험이 못 박는다).
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};

use crate::money_places::{Sales, PRODUCT_INDEX, SALES_COUNT};
use crate::sales_account::{owner_check, with_seed, SalesRpc, Text, OTHER_WALLET};
use crate::words::{wipe_bytes, MAINNET};

/// 이 파일이 노드에 부르는 명령 전부. `signrawtransaction` 은 비밀 통로(아래 `SweepRpc`)로만 간다.
#[cfg_attr(not(test), allow(dead_code))]
pub(crate) const CALLS: &[&str] = &[
    "validateaddress", "getblockchaininfo", "getaddressutxos", "gettxout", "estimatesmartfee", "getnetworkinfo",
    "createrawtransaction", "decoderawtransaction", "signrawtransaction", "sendrawtransaction",
    // with_seed(지갑 암호 재인증 → 씨앗 → 바로 잠금)
    "getwalletinfo", "walletlock", "walletpassphrase", "getmywords",
];

/// 한 번에 옮기는 동전 수 상한. 더 있으면 큰 것부터 이만큼 옮기고 「더 남았어요」.
const MAX_INPUTS: usize = 200;
/// 노드에 하나하나 확인하는 후보 수 상한(돈이 아주 잘게 많이 들어와도 화면이 멈추지 않게).
const MAX_CHECKS: usize = 2_000;
/// 옮긴 뒤 이보다 적으면 옮기지 않는다(0.01 RVN).
const DUST_SATS: u64 = 1_000_000;
/// 수수료율 바닥 = 레이븐 기본 최소 전달 수수료(0.01 RVN/kB)와 같게. 천장 = 그 10배.
const FEE_FLOOR_PER_KB: u64 = 1_000_000;
const FEE_RATE_CAP_PER_KB: u64 = 10_000_000;
/// 수수료 절대 상한(5 RVN). 200개 × 148바이트 × 천장 요율도 3 RVN 남짓이라 정상이면 닿지 않는다.
const FEE_CAP_SATS: u64 = 5 * 100_000_000;
/// P2PKH(압축 공개키) 크기 위쪽 어림: 입력 148 · 출력 34 · 틀 10 바이트.
const IN_BYTES: u64 = 148;
const OUT_BYTES: u64 = 34;
const BASE_BYTES: u64 = 10;
const COINBASE_MATURITY: u64 = 100;

const READ_ERROR: &str = "판매 계정 돈을 확인하지 못했어요. 노드가 켜져 있고 끝까지 따라잡았는지 확인해 주세요.";
pub(crate) const NOT_SAVED: &str = "판매 계정을 먼저 지갑 암호로 한 번 봐 주세요.";
pub(crate) const NOTHING: &str = "옮길 RVN이 없어요. 확정된 돈만 옮길 수 있어요.";
pub(crate) const TOO_SMALL: &str = "옮길 돈이 너무 적어요(수수료를 빼면 0.01 RVN보다 적어요).";
const FEE_HIGH: &str = "수수료가 옮길 돈에 비해 너무 커서 멈췄어요. 돈이 조금 더 모이면 옮겨 주세요.";
const CHANGED: &str = "금액이 바뀌었어요. 다시 확인해 주세요.";
const BUSY: &str = "이미 옮기는 중이에요. 잠시만 기다려 주세요.";
const BUILD_ERROR: &str = "옮기는 거래를 만들지 못했어요. 잠시 뒤 다시 해 주세요.";
const KEY_MISMATCH: &str = "판매 계정 열쇠가 저장된 주소와 맞지 않아서 멈췄어요. 아무것도 보내지 않았어요. 「이 컴퓨터에서 지우기」 뒤 「판매 계정 보기」로 다시 저장해 주세요.";
const SIGN_ERROR: &str = "서명하지 못했어요. 아무것도 보내지 않았어요. 잠시 뒤 다시 해 주세요.";
const SEND_UNKNOWN: &str = "보냈는지 확인하지 못했어요. 다시 누르지 말고 몇 분 뒤 최근 거래를 확인해 주세요.";
const APP_LOCKED: &str = "앱이 잠겨서 멈췄어요. 아무것도 보내지 않았어요.";

static SEND: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

// ── 작은 도구 ─────────────────────────────────────────────────────

fn hex64(s: &str) -> bool { s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()) }
fn rvn_text(sats: u64) -> String { format!("{}.{:08}", sats / 100_000_000, sats % 100_000_000) }
/// 노드가 숫자로 주는 RVN 금액 → 사토시. 2^53 아래(9천만 RVN)에서만 받는다 — 그 위는 부동소수 오차가 생긴다.
fn rvn_sats(v: &Value) -> Option<u64> {
    let f = v.as_f64()?;
    (f.is_finite() && f >= 0.0 && f < 9.0e7).then(|| (f * 1e8).round() as u64)
}
/// 스크립트가 정확히 `address` 로 가는 평범한 P2PKH(OP_DUP OP_HASH160 <20> OP_EQUALVERIFY OP_CHECKSIG)인가.
/// 자산 출력(…88ac c0 …)·P2SH·그 밖의 모양은 모두 아니다.
fn p2pkh_to(script_hex: &str, address: &str) -> bool {
    if script_hex.len() != 50 || !script_hex.starts_with("76a914") || !script_hex.ends_with("88ac") { return false; }
    match hex::decode(&script_hex[6..46]) {
        Ok(h) if h.len() == 20 => crate::words::base58check(MAINNET, &h) == address,
        _ => false,
    }
}
fn size_of(inputs: usize) -> u64 { BASE_BYTES + IN_BYTES * inputs as u64 + OUT_BYTES }

/// 비밀 값 base58check(WIF 용) — 지나간 버퍼를 모두 지운다. 공개 값은 `words::base58check`.
fn secret_base58check(version: u8, payload: &[u8]) -> Text {
    let mut data = Vec::with_capacity(1 + payload.len() + 4);
    data.push(version);
    data.extend_from_slice(payload);
    let mut sum: [u8; 32] = Sha256::digest(Sha256::digest(&data)).into();
    data.extend_from_slice(&sum[..4]);
    wipe_bytes(&mut sum);
    let zeros = data.iter().take_while(|b| **b == 0).count();
    let mut digits: Vec<u8> = Vec::with_capacity(data.len() * 2);
    for &byte in &data[zeros..] {
        let mut carry = byte as u32;
        for d in digits.iter_mut() {
            carry += (*d as u32) << 8;
            *d = (carry % 58) as u8;
            carry /= 58;
        }
        while carry > 0 { digits.push((carry % 58) as u8); carry /= 58; }
    }
    const B58: &[u8; 58] = b"123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    let mut s = String::with_capacity(zeros + digits.len());
    for _ in 0..zeros { s.push('1'); }
    for d in digits.iter().rev() { s.push(B58[*d as usize] as char); }
    wipe_bytes(&mut data);
    wipe_bytes(&mut digits);
    Text(s)
}
/// 개인키 → 레이븐 메인넷 WIF(접두 0x80 · 압축 공개키 표시 0x01). 비트코인과 같은 접두라 같은 글자가 나온다.
fn wif(key: &[u8; 32]) -> Text {
    let mut payload = [0u8; 33];
    payload[..32].copy_from_slice(key);
    payload[32] = 1;
    let out = secret_base58check(0x80, &payload);
    wipe_bytes(&mut payload);
    out
}
/// 씨앗 → (판매 계정 `index` 번 주소, 그 WIF). 개인키 바이트는 여기서 지운다.
fn key_at(seed: &[u8; 64], index: u32) -> Option<(String, Text)> {
    let mut key = crate::identity::derive(seed, &format!("m/44'/175'/100'/0/{index}"))?;
    let sk = secp256k1::SecretKey::from_byte_array(&key).ok();
    let Some(mut sk) = sk else { wipe_bytes(&mut key); return None };
    let pk = secp256k1::PublicKey::from_secret_key(&secp256k1::Secp256k1::new(), &sk).serialize();
    sk.non_secure_erase();
    let address = crate::words::base58check(MAINNET, &crate::words::ripemd160(&Sha256::digest(pk)));
    let w = wif(&key);
    wipe_bytes(&mut key);
    Some((address, w))
}

// ── 동전 후보 ─────────────────────────────────────────────────────

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Coin { pub address: String, pub index: u32, pub txid: String, pub vout: u32, pub sats: u64, pub script: String }

/// 판매 주소 → 판매 계정 번호(0~99 · 999).
fn index_map(sales: &Sales) -> HashMap<String, u32> {
    let mut m: HashMap<String, u32> = sales.addresses.iter().take(SALES_COUNT as usize).enumerate().map(|(i, a)| (a.clone(), i as u32)).collect();
    m.insert(sales.product.clone(), PRODUCT_INDEX);
    m
}

/// 공개 조회처(Blockbook) — 후보만 준다. 판정은 노드 `gettxout`.
pub(crate) trait Book {
    async fn utxos(&self, addresses: &[String]) -> Result<Vec<(String, String, u32, u64)>, String>;
}
pub(crate) struct PublicBook;
impl Book for PublicBook {
    async fn utxos(&self, addresses: &[String]) -> Result<Vec<(String, String, u32, u64)>, String> {
        use futures_util::stream::{self, StreamExt, TryStreamExt};
        if addresses.is_empty() || addresses.len() > 101 || !addresses.iter().all(|a| crate::money_places::shape_ok(a)) {
            return Err(READ_ERROR.into());
        }
        let c = reqwest::Client::builder().timeout(std::time::Duration::from_secs(12)).build().map_err(|_| READ_ERROR)?;
        let lists: Vec<Vec<(String, String, u32, u64)>> = stream::iter(addresses.iter().cloned().map(|a| {
            let c = c.clone();
            async move {
                let v: Value = c.get(format!("https://blockbook.ravencoin.org/api/v2/utxo/{a}?confirmed=true"))
                    .send().await.map_err(|_| READ_ERROR)?
                    .error_for_status().map_err(|_| READ_ERROR)?
                    .json().await.map_err(|_| READ_ERROR)?;
                book_utxos(&v, &a).ok_or_else(|| READ_ERROR.to_string())
            }
        })).buffer_unordered(6).try_collect().await?;
        Ok(lists.concat())
    }
}
/// Blockbook `/api/v2/utxo/{주소}` 답 → (주소, txid, vout, 사토시). 모양이 하나라도 이상하면 통째로 None.
/// 확정 0회(메모리풀)는 뺀다 — 어차피 노드 확인에서도 빠진다.
fn book_utxos(v: &Value, address: &str) -> Option<Vec<(String, String, u32, u64)>> {
    let rows = v.as_array()?;
    if rows.len() > 10_000 { return None; }
    let mut out = Vec::new();
    for r in rows {
        let txid = r["txid"].as_str().filter(|t| hex64(t))?.to_ascii_lowercase();
        let vout = u32::try_from(r["vout"].as_u64()?).ok()?;
        let s = r["value"].as_str()?;
        if s.is_empty() || s.len() > 19 || !s.bytes().all(|b| b.is_ascii_digit()) { return None; }
        let sats: u64 = s.parse().ok()?;
        let confirmations = r["confirmations"].as_u64().unwrap_or(0);
        if confirmations >= 1 { out.push((address.to_string(), txid, vout, sats)); }
    }
    Some(out)
}
/// 노드 주소 색인 `getaddressutxos` 답 → 후보. RVN 줄만(자산 줄은 뺀다).
fn node_utxos(v: &Value) -> Option<Vec<(String, String, u32, u64)>> {
    let mut out = Vec::new();
    for r in v.as_array()? {
        if let Some(asset) = r.get("assetName").and_then(Value::as_str) { if asset != "RVN" { continue; } }
        let address = r["address"].as_str()?.to_string();
        let txid = r["txid"].as_str().filter(|t| hex64(t))?.to_ascii_lowercase();
        let vout = u32::try_from(r["outputIndex"].as_u64()?).ok()?;
        let sats = r["satoshis"].as_u64()?;
        out.push((address, txid, vout, sats));
    }
    Some(out)
}

/// 후보 하나를 노드로 확인. 맞으면 동전, 아니면 None(빼고 넘어간다).
async fn confirm(rpc: &impl SalesRpc, map: &HashMap<String, u32>, cand: &(String, String, u32, u64)) -> Result<Option<Coin>, String> {
    let (address, txid, vout, sats) = cand;
    let Some(&index) = map.get(address) else { return Ok(None) };
    let out = rpc.call("gettxout", json!([txid, vout, true])).await.map_err(|_| READ_ERROR)?;
    if out.is_null() { return Ok(None); } // 이미 쓰였거나(메모리풀 포함) 없는 출력
    let confirmations = out["confirmations"].as_u64().unwrap_or(0);
    let need = if out["coinbase"] == true { COINBASE_MATURITY } else { 1 };
    if confirmations < need { return Ok(None); }
    if rvn_sats(&out["value"]) != Some(*sats) || *sats == 0 { return Ok(None); }
    let script = out.pointer("/scriptPubKey/hex").and_then(Value::as_str).unwrap_or("");
    if out.pointer("/scriptPubKey/type").and_then(Value::as_str) != Some("pubkeyhash") || !p2pkh_to(script, address) { return Ok(None); }
    Ok(Some(Coin { address: address.clone(), index, txid: txid.clone(), vout: *vout, sats: *sats, script: script.to_ascii_lowercase() }))
}

// ── 미리보기 ─────────────────────────────────────────────────────

#[derive(Clone, Debug)]
pub(crate) struct Plan { pub coins: Vec<Coin>, pub total: u64, pub fee: u64, pub send: u64, pub destination: String, pub more: bool, pub source: &'static str }
impl Plan {
    fn view(&self) -> Value {
        json!({ "totalSats": self.total.to_string(), "feeSats": self.fee.to_string(), "sendSats": self.send.to_string(),
                "inputs": self.coins.len(), "destination": self.destination, "more": self.more, "source": self.source })
    }
}

/// 노드에게 수수료율(사토시/kB)을 묻는다. 못 들으면 바닥값. 늘 바닥~천장 사이.
async fn fee_rate(rpc: &impl SalesRpc) -> u64 {
    let est = rpc.call("estimatesmartfee", json!([6])).await.ok().and_then(|v| rvn_sats(&v["feerate"])).unwrap_or(0);
    let relay = rpc.call("getnetworkinfo", json!([])).await.ok().and_then(|v| rvn_sats(&v["relayfee"])).unwrap_or(0);
    est.max(relay).max(FEE_FLOOR_PER_KB).min(FEE_RATE_CAP_PER_KB)
}

/// (수수료, 옮길 돈). 수수료가 상한을 넘거나 합계의 10% 이상이면, 또는 남는 돈이 0.01 RVN 아래면 거절.
fn price(total: u64, inputs: usize, rate_per_kb: u64) -> Result<(u64, u64), String> {
    let fee = (size_of(inputs) * rate_per_kb).div_ceil(1000);
    if fee > FEE_CAP_SATS || fee.saturating_mul(10) >= total { return Err(FEE_HIGH.into()); }
    let send = total - fee;
    if send < DUST_SATS { return Err(TOO_SMALL.into()); }
    Ok((fee, send))
}

pub(crate) async fn plan_with(rpc: &impl SalesRpc, book: &impl Book, sales: &Sales) -> Result<Plan, String> {
    // 1) 저장된 판매 계정이 지금 지갑 것인가 — 아니면 어디에도 묻지 않는다.
    owner_check(rpc, &sales.owner).await?;
    let map = index_map(sales);
    if map.contains_key(&sales.owner) { return Err(OTHER_WALLET.into()); }
    // 2) 노드가 메인넷 끝까지 따라잡았나(아니면 gettxout 「없음」이 「쓰임」인지 「아직 모름」인지 모른다).
    let info = rpc.call("getblockchaininfo", json!([])).await.map_err(|_| READ_ERROR)?;
    if info["chain"] != "main" || info["initialblockdownload"] != false || info["blocks"].as_u64().is_none() || info["blocks"] != info["headers"] {
        return Err(READ_ERROR.into());
    }
    // 3) 후보: 노드 주소 색인 → 안 되면 공개 Blockbook.
    let mut all: Vec<String> = sales.addresses.clone();
    all.push(sales.product.clone());
    let (mut cands, source) = match rpc.call("getaddressutxos", json!([{ "addresses": all }])).await.ok().as_ref().and_then(node_utxos) {
        Some(c) => (c, "node"),
        None => (book.utxos(&all).await.map_err(|_| READ_ERROR)?, "public"),
    };
    let mut seen = HashSet::new();
    cands.retain(|c| map.contains_key(&c.0) && seen.insert((c.1.clone(), c.2)));
    // 큰 것부터(같으면 txid·vout 순) — 미리보기와 보내기가 같은 순서로 같은 동전을 고른다.
    cands.sort_by(|a, b| b.3.cmp(&a.3).then_with(|| a.1.cmp(&b.1)).then_with(|| a.2.cmp(&b.2)));
    // 4) 하나하나 노드로 확인.
    let mut coins = Vec::new();
    let mut more = false;
    for (n, c) in cands.iter().enumerate() {
        if n >= MAX_CHECKS { more = true; break; }
        if let Some(coin) = confirm(rpc, &map, c).await? {
            if coins.len() == MAX_INPUTS { more = true; break; }
            coins.push(coin);
        }
    }
    if coins.is_empty() { return Err(NOTHING.into()); }
    let total = coins.iter().try_fold(0u64, |t, c| t.checked_add(c.sats)).ok_or(READ_ERROR)?;
    // 5) 수수료: 크기 위쪽 어림 × 노드 요율(바닥·천장).
    let (fee, send) = price(total, coins.len(), fee_rate(rpc).await)?;
    Ok(Plan { coins, total, fee, send, destination: sales.owner.clone(), more, source })
}

fn saved() -> Result<Sales, String> {
    crate::money_places::saved_sales().ok_or_else(|| NOT_SAVED.to_string())
}

/// 미리보기(암호 없음): 옮길 돈 · 수수료 · 받는 곳(이 지갑) · 더 남았나.
#[tauri::command]
pub async fn sales_sweep_preview() -> Result<Value, String> {
    let sales = saved()?;
    Ok(plan_with(&SweepRpc, &PublicBook, &sales).await?.view())
}

// ── 보내기 ─────────────────────────────────────────────────────

/// 노드 부름. 열쇠가 실리는 `signrawtransaction`(+ 재인증 두 부름)은 비밀 통로로만.
pub(crate) struct SweepRpc;
impl SalesRpc for SweepRpc {
    async fn call(&self, method: &str, params: Value) -> Result<Value, String> {
        if matches!(method, "walletpassphrase" | "getmywords" | "signrawtransaction") {
            crate::raven::sales_secret_rpc(method, params).await
        } else {
            crate::raven::call_rpc(method, params).await
        }
    }
}

/// 노드가 만든(또는 서명한) 거래가 계획과 정확히 같은가: 입력 = 고른 동전 그대로(순서까지) · 출력 하나 = 받는 곳·금액.
fn same_as_plan(tx: &Value, plan: &Plan) -> bool {
    let (Some(vin), Some(vout)) = (tx["vin"].as_array(), tx["vout"].as_array()) else { return false };
    if vin.len() != plan.coins.len() || vout.len() != 1 { return false; }
    let ins_ok = vin.iter().zip(&plan.coins).all(|(i, c)| i["txid"].as_str() == Some(c.txid.as_str()) && i["vout"].as_u64() == Some(c.vout as u64));
    let o = &vout[0];
    ins_ok && rvn_sats(&o["value"]) == Some(plan.send)
        && o.pointer("/scriptPubKey/hex").and_then(Value::as_str).is_some_and(|h| p2pkh_to(h, &plan.destination))
}

pub(crate) async fn send_with(rpc: &impl SalesRpc, book: &impl Book, sales: &Sales, passphrase: Text, expect_send: &str) -> Result<Value, String> {
    let epoch = crate::app_lock::unlocked_epoch().ok_or(APP_LOCKED)?;
    let expect: u64 = expect_send.parse().map_err(|_| CHANGED)?;
    // 화면 숫자를 믿지 않는다 — 여기서 다시 계산한다.
    let plan = plan_with(rpc, book, sales).await?;
    if plan.send != expect { return Err(CHANGED.into()); }
    // 받는 곳은 늘 저장된 이 지갑 주소(plan.destination = sales.owner).
    let inputs: Vec<Value> = plan.coins.iter().map(|c| json!({ "txid": c.txid, "vout": c.vout })).collect();
    let mut outs = serde_json::Map::new();
    outs.insert(plan.destination.clone(), json!(rvn_text(plan.send)));
    let raw = rpc.call("createrawtransaction", json!([inputs, Value::Object(outs)])).await.map_err(|_| BUILD_ERROR)?;
    let raw = raw.as_str().filter(|h| !h.is_empty() && h.bytes().all(|b| b.is_ascii_hexdigit())).ok_or(BUILD_ERROR)?.to_string();
    let decoded = rpc.call("decoderawtransaction", json!([raw])).await.map_err(|_| BUILD_ERROR)?;
    if !same_as_plan(&decoded, &plan) { return Err(BUILD_ERROR.into()); }

    // 쓰는 주소의 열쇠만, 그 자리에서. 만든 열쇠의 주소 ≠ 동전 주소면 서명 전에 멈춘다.
    let need: Vec<(u32, String)> = {
        let mut seen = HashSet::new();
        plan.coins.iter().filter(|c| seen.insert(c.index)).map(|c| (c.index, c.address.clone())).collect()
    };
    let keys: Result<Vec<Text>, ()> = with_seed(rpc, passphrase, |seed| {
        let mut out = Vec::with_capacity(need.len());
        for (index, address) in &need {
            let (derived, w) = key_at(seed, *index)?;
            if &derived != address { return Some(Err(())); }
            out.push(w);
        }
        Some(Ok(out))
    }).await?;
    let keys = keys.map_err(|_| KEY_MISMATCH)?;
    if !crate::app_lock::still_unlocked(epoch) { return Err(APP_LOCKED.into()); }
    let prevtxs: Vec<Value> = plan.coins.iter()
        .map(|c| json!({ "txid": c.txid, "vout": c.vout, "scriptPubKey": c.script, "amount": rvn_text(c.sats) })).collect();
    let privkeys: Vec<Value> = keys.iter().map(|k| Value::String(k.0.clone())).collect();
    // `json!` 은 값을 참조로 복사한다 — 열쇠 사본이 남지 않게 배열을 **옮겨** 담는다(비밀 통로가 다 쓰고 지운다).
    let params = Value::Array(vec![Value::String(raw.clone()), Value::Array(prevtxs), Value::Array(privkeys)]);
    let signed = rpc.call("signrawtransaction", params).await;
    drop(keys);
    let signed = signed.map_err(|_| SIGN_ERROR)?;
    if signed["complete"] != true { return Err(SIGN_ERROR.into()); }
    let signed = signed["hex"].as_str().filter(|h| !h.is_empty() && h.bytes().all(|b| b.is_ascii_hexdigit())).ok_or(SIGN_ERROR)?.to_string();
    let check = rpc.call("decoderawtransaction", json!([signed])).await.map_err(|_| SIGN_ERROR)?;
    if !same_as_plan(&check, &plan) { return Err(SIGN_ERROR.into()); }
    let txid = check["txid"].as_str().filter(|t| hex64(t)).ok_or(SIGN_ERROR)?.to_string();
    // 서명한 거래는 아직 이 컴퓨터 안에만 있다. 그사이 앱이 잠겼으면 버린다.
    if !crate::app_lock::still_unlocked(epoch) { return Err(APP_LOCKED.into()); }
    match rpc.call("sendrawtransaction", json!([signed])).await {
        Ok(v) if v.as_str() == Some(txid.as_str()) => {}
        _ => {
            // 나갔는지 모르면 노드(메모리풀 포함)에 그 거래의 출력이 있는지 본다.
            let there = rpc.call("gettxout", json!([txid, 0, true])).await.ok().is_some_and(|v| !v.is_null());
            if !there { return Err(SEND_UNKNOWN.into()); }
        }
    }
    crate::refund::remember_ours(&txid);
    Ok(json!({ "txid": txid, "sendSats": plan.send.to_string(), "feeSats": plan.fee.to_string(), "inputs": plan.coins.len(), "more": plan.more }))
}

/// 옮기기(지갑 암호). `expect_send_sats` = 화면이 보여 준 「옮길 돈」(사토시 글자). 다르면 멈춘다.
#[tauri::command]
pub async fn sales_sweep_send(passphrase: String, expect_send_sats: String) -> Result<Value, String> {
    let passphrase = Text(passphrase);
    let Ok(_one) = SEND.try_lock() else { return Err(BUSY.into()) };
    let sales = saved()?;
    send_with(&SweepRpc, &PublicBook, &sales, passphrase, &expect_send_sats).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    fn fixture_seed(i: usize) -> [u8; 64] {
        let restore: Value = serde_json::from_str(include_str!("../../scripts/fixtures/restore-vectors.json")).unwrap();
        let v = &restore["vectors"][i];
        crate::identity::seed_from_words(v["mnemonic"].as_str().unwrap(), v["passphrase"].as_str().unwrap()).unwrap()
    }
    fn fixture_words(i: usize) -> Value {
        let restore: Value = serde_json::from_str(include_str!("../../scripts/fixtures/restore-vectors.json")).unwrap();
        json!({"word_list": restore["vectors"][i]["mnemonic"], "passphrase": restore["vectors"][i]["passphrase"]})
    }
    fn sales_of(i: usize) -> Sales {
        let mut seed = fixture_seed(i);
        let s = crate::money_places::sales_from_seed(&seed).unwrap();
        wipe_bytes(&mut seed);
        s
    }
    /// 주소 → P2PKH 스크립트(공개 값만).
    fn script_of(address: &str) -> String {
        let raw = bs58_decode(address);
        format!("76a914{}88ac", hex::encode(&raw[1..21]))
    }
    fn bs58_decode(s: &str) -> Vec<u8> {
        const B58: &[u8] = b"123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
        let mut n: Vec<u8> = vec![];
        for ch in s.bytes() {
            let mut carry = B58.iter().position(|b| *b == ch).unwrap() as u32;
            for d in n.iter_mut().rev() { carry += (*d as u32) * 58; *d = (carry & 0xff) as u8; carry >>= 8; }
            while carry > 0 { n.insert(0, (carry & 0xff) as u8); carry >>= 8; }
        }
        let zeros = s.bytes().take_while(|b| *b == b'1').count();
        let mut out = vec![0u8; zeros];
        out.extend(n);
        out
    }

    /// 가짜 노드 — 부른 명령과 인자(글자)를 적는다. 보내는·열쇠 꺼내는 전체 지갑 명령이 오면 그 자리에서 실패.
    struct Node {
        calls: RefCell<Vec<(String, String)>>,
        handle: Box<dyn Fn(&str, &Value) -> Result<Value, String>>,
    }
    impl SalesRpc for Node {
        async fn call(&self, method: &str, params: Value) -> Result<Value, String> {
            assert!(CALLS.contains(&method), "허락하지 않은 부름: {method}");
            for bad in ["sendtoaddress", "sendmany", "importprivkey", "dumpprivkey", "dumpwallet", "sendfrom", "signrawtransactionwithwallet"] {
                assert_ne!(method, bad);
            }
            self.calls.borrow_mut().push((method.to_string(), params.to_string()));
            (self.handle)(method, &params)
        }
    }
    impl Node {
        fn names(&self) -> Vec<String> { self.calls.borrow().iter().map(|c| c.0.clone()).collect() }
        fn count(&self, m: &str) -> usize { self.calls.borrow().iter().filter(|c| c.0 == m).count() }
    }
    struct NoBook;
    impl Book for NoBook {
        async fn utxos(&self, _a: &[String]) -> Result<Vec<(String, String, u32, u64)>, String> { panic!("공개 조회처를 부르면 안 된다") }
    }
    struct FixedBook(Vec<(String, String, u32, u64)>);
    impl Book for FixedBook {
        async fn utxos(&self, _a: &[String]) -> Result<Vec<(String, String, u32, u64)>, String> { Ok(self.0.clone()) }
    }

    fn txid(n: u8) -> String { format!("{:02x}", n).repeat(32) }
    fn tip_ok() -> Value { json!({"chain":"main","initialblockdownload":false,"blocks":10,"headers":10,"bestblockhash":"a".repeat(64)}) }

    /// 판매 계정 0번에 5 RVN, 999번에 3 RVN 이 있는 노드. `utxos` 대신 `extra` 로 바꿔 끼울 수 있다.
    fn node_for(sales: &Sales, words: Value, mutate: impl Fn(&str, &Value) -> Option<Result<Value, String>> + 'static) -> Node {
        let s = sales.clone();
        Node { calls: RefCell::new(vec![]), handle: Box::new(move |m, p| {
            if let Some(r) = mutate(m, p) { return r; }
            match m {
                "validateaddress" => Ok(json!({"isvalid":true,"ismine": p[0] == s.owner.as_str()})),
                "getblockchaininfo" => Ok(tip_ok()),
                "getaddressutxos" => Ok(json!([
                    {"address": s.addresses[0], "assetName":"RVN", "txid": txid(1), "outputIndex": 0, "satoshis": 500_000_000u64, "script": "", "height": 5},
                    {"address": s.product, "assetName":"RVN", "txid": txid(2), "outputIndex": 1, "satoshis": 300_000_000u64, "script": "", "height": 5},
                ])),
                "gettxout" => {
                    let (t, v) = (p[0].as_str().unwrap().to_string(), p[1].as_u64().unwrap());
                    if t == txid(1) && v == 0 { Ok(json!({"confirmations":3,"value":5.0,"scriptPubKey":{"type":"pubkeyhash","hex":script_of(&s.addresses[0])},"coinbase":false})) }
                    else if t == txid(2) && v == 1 { Ok(json!({"confirmations":3,"value":3.0,"scriptPubKey":{"type":"pubkeyhash","hex":script_of(&s.product)},"coinbase":false})) }
                    else { Ok(Value::Null) }
                }
                "estimatesmartfee" => Ok(json!({"feerate":0.0101,"blocks":6})),
                "getnetworkinfo" => Ok(json!({"relayfee":0.01})),
                "createrawtransaction" => Ok(json!("0200aa")),
                "decoderawtransaction" => {
                    let ins = vec![json!({"txid":txid(1),"vout":0}), json!({"txid":txid(2),"vout":1})];
                    // 미리보기와 같은 금액(8 RVN − 수수료)이어야 같은 거래로 본다.
                    let fee = (size_of(2) * 1_010_000).div_ceil(1000);
                    Ok(json!({"txid": txid(9), "vin": ins, "vout":[{"value": (800_000_000 - fee) as f64 / 1e8, "scriptPubKey":{"hex": script_of(&s.owner)}}]}))
                }
                "getwalletinfo" => Ok(json!({"unlocked_until":0})),
                "walletlock" | "walletpassphrase" => Ok(Value::Null),
                "getmywords" => Ok(words.clone()),
                "signrawtransaction" => Ok(json!({"hex":"0200bb","complete":true})),
                "sendrawtransaction" => Ok(json!(txid(9))),
                other => panic!("모르는 부름 {other}"),
            }
        }) }
    }
    fn pass() -> Text { Text(char::from(120).to_string()) }
    fn expected_send() -> u64 { 800_000_000 - (size_of(2) * 1_010_000).div_ceil(1000) }

    #[test]
    fn wif_matches_known_vector_and_round_trips_to_the_sales_address() {
        // 비트코인 위키 공개 시험 열쇠(레이븐 메인넷 WIF 접두도 0x80 = 128, chainparams SECRET_KEY).
        let key: [u8; 32] = hex::decode("0C28FCA386C7A227600B2FE50B7CAE11EC86D3BF1FBE471BE89827E19D72AA1D").unwrap().try_into().unwrap();
        assert_eq!(wif(&key).0, "KwdMAjGmerYanjeui5SHS7JkmpZvVipYvB2LJGU1ZxJwYvP98617");
        // 공용 판매 계정 벡터(폰 core 와 같은 값)의 주소와, 그 자리에서 만든 열쇠의 주소가 같다.
        let vectors: Value = serde_json::from_str(include_str!("../../scripts/fixtures/sales-public-vectors.json")).unwrap();
        for row in vectors.as_array().unwrap() {
            let mut seed = fixture_seed(row["fixtureIndex"].as_u64().unwrap() as usize);
            for a in row["addresses"].as_array().unwrap() {
                let (addr, w) = key_at(&seed, a["index"].as_u64().unwrap() as u32).unwrap();
                assert_eq!(addr, a["address"].as_str().unwrap());
                // WIF 를 풀면 33바이트(열쇠+압축표시) — 다시 공개키로 만들면 같은 주소.
                let raw = bs58_decode(&w.0);
                assert_eq!((raw.len(), raw[0], raw[33]), (38, 0x80, 1));
                let sk = secp256k1::SecretKey::from_byte_array(&raw[1..33].try_into().unwrap()).unwrap();
                let pk = secp256k1::PublicKey::from_secret_key(&secp256k1::Secp256k1::new(), &sk).serialize();
                assert_eq!(crate::words::base58check(MAINNET, &crate::words::ripemd160(&Sha256::digest(pk))), addr);
            }
            wipe_bytes(&mut seed);
        }
    }

    #[test]
    fn only_exact_plain_p2pkh_to_that_address() {
        let s = sales_of(0);
        let good = script_of(&s.addresses[0]);
        assert!(p2pkh_to(&good, &s.addresses[0]));
        assert!(!p2pkh_to(&good, &s.addresses[1]), "다른 주소");
        assert!(!p2pkh_to(&format!("{good}c01572766e74"), &s.addresses[0]), "자산(OP_RVN_ASSET) 꼬리");
        assert!(!p2pkh_to(&format!("a914{}87", &good[6..46]), &s.addresses[0]), "P2SH");
    }

    #[tokio::test]
    async fn preview_reads_node_coins_and_fixes_the_destination() {
        let s = sales_of(0);
        let rpc = node_for(&s, fixture_words(0), |_, _| None);
        let p = plan_with(&rpc, &NoBook, &s).await.unwrap();
        assert_eq!((p.total, p.coins.len(), p.source, p.more), (800_000_000, 2, "node", false));
        assert_eq!(p.destination, s.owner);
        assert_eq!(p.send, expected_send());
        assert_eq!(p.coins[1].index, PRODUCT_INDEX);
        assert_eq!(rpc.count("gettxout"), 2);
        assert!(!rpc.names().iter().any(|m| ["walletpassphrase", "getmywords", "signrawtransaction", "sendrawtransaction", "createrawtransaction"].contains(&m.as_str())), "미리보기는 암호·서명·보내기 없음");
    }

    #[tokio::test]
    async fn other_wallet_refuses_before_reading_coins() {
        let s = sales_of(0);
        let rpc = node_for(&s, fixture_words(0), |m, _| (m == "validateaddress").then(|| Ok(json!({"isvalid":true,"ismine":false}))));
        assert_eq!(plan_with(&rpc, &NoBook, &s).await.err().as_deref(), Some(OTHER_WALLET));
        assert_eq!(rpc.names(), ["validateaddress"]);
        let rpc = node_for(&s, fixture_words(0), |m, _| (m == "validateaddress").then(|| Ok(json!({"isvalid":true,"ismine":false}))));
        assert_eq!(send_with(&rpc, &NoBook, &s, pass(), &expected_send().to_string()).await.err().as_deref(), Some(OTHER_WALLET));
        assert_eq!(rpc.count("getmywords"), 0);
    }

    #[tokio::test]
    async fn asset_and_odd_scripts_are_left_out() {
        let s = sales_of(0);
        let a0 = s.addresses[0].clone();
        let rpc = node_for(&s, fixture_words(0), move |m, p| {
            if m != "gettxout" { return None; }
            if p[0] == txid(1).as_str() {
                // 같은 주소지만 자산 출력 — 빼야 한다.
                return Some(Ok(json!({"confirmations":3,"value":5.0,"scriptPubKey":{"type":"transfer_asset","hex":format!("{}c01572766e74", script_of(&a0))}})));
            }
            None
        });
        let p = plan_with(&rpc, &NoBook, &s).await.unwrap();
        assert_eq!((p.coins.len(), p.total), (1, 300_000_000));
        // 금액이 다르거나 아직 확정 0회면 뺀다.
        for bad in [json!({"confirmations":0,"value":3.0,"scriptPubKey":{"type":"pubkeyhash","hex":script_of(&s.product)}}),
                    json!({"confirmations":3,"value":3.5,"scriptPubKey":{"type":"pubkeyhash","hex":script_of(&s.product)}}),
                    json!({"confirmations":3,"value":3.0,"scriptPubKey":{"type":"pubkeyhash","hex":script_of(&s.addresses[0])}})] {
            let a0 = s.addresses[0].clone();
            let rpc = node_for(&s, fixture_words(0), move |m, p| {
                if m != "gettxout" { return None; }
                if p[0] == txid(1).as_str() { return Some(Ok(json!({"confirmations":3,"value":5.0,"scriptPubKey":{"type":"scripthash","hex":script_of(&a0)}}))); }
                Some(Ok(bad.clone()))
            });
            assert_eq!(plan_with(&rpc, &NoBook, &s).await.err().as_deref(), Some(NOTHING));
        }
    }

    #[tokio::test]
    async fn public_candidates_must_be_confirmed_by_the_node() {
        let s = sales_of(0);
        let book = FixedBook(vec![
            (s.addresses[0].clone(), txid(1), 0, 500_000_000),
            (s.addresses[3].clone(), txid(7), 0, 900_000_000), // 노드가 모른다(gettxout null)
            ("RH8VAJT6r1g9vzt82KpU2y3jNiAp74Q12m".into(), txid(8), 0, 900_000_000), // 판매 주소가 아님
        ]);
        let rpc = node_for(&s, fixture_words(0), |m, _| (m == "getaddressutxos").then(|| Err("addressindex off".into())));
        let p = plan_with(&rpc, &book, &s).await.unwrap();
        assert_eq!((p.coins.len(), p.total, p.source), (1, 500_000_000, "public"));
        assert_eq!(rpc.count("gettxout"), 2, "판매 주소가 아닌 후보는 노드에 묻지도 않는다");
    }

    #[test]
    fn public_answer_is_strict() {
        let a = "RH8VAJT6r1g9vzt82KpU2y3jNiAp74Q12m";
        let ok = json!([{"txid": txid(1), "vout": 2, "value": "500", "confirmations": 3}, {"txid": txid(2), "vout": 0, "value": "7", "confirmations": 0}]);
        assert_eq!(book_utxos(&ok, a).unwrap(), vec![(a.to_string(), txid(1), 2, 500)]);
        for bad in [json!({}), json!([{"txid":"zz","vout":0,"value":"1","confirmations":1}]), json!([{"txid":txid(1),"vout":0,"value":1,"confirmations":1}]),
                    json!([{"txid":txid(1),"vout":0,"value":"-1","confirmations":1}]), json!([{"txid":txid(1),"value":"1","confirmations":1}])] {
            assert!(book_utxos(&bad, a).is_none(), "{bad}");
        }
    }

    #[tokio::test]
    async fn fee_cap_and_dust_refuse() {
        let s = sales_of(0);
        // 아주 작은 돈: 수수료가 10% 이상.
        let small = |sats: u64, value: f64| {
            let a0 = s.addresses[0].clone();
            node_for(&s, fixture_words(0), move |m, p| match m {
                "getaddressutxos" => Some(Ok(json!([{"address": a0, "txid": txid(1), "outputIndex": 0, "satoshis": sats}]))),
                "gettxout" if p[0] == txid(1).as_str() => Some(Ok(json!({"confirmations":3,"value":value,"scriptPubKey":{"type":"pubkeyhash","hex":script_of(&a0)}}))),
                _ => None,
            })
        };
        assert_eq!(plan_with(&small(1_500_000, 0.015), &NoBook, &s).await.err().as_deref(), Some(FEE_HIGH));
        assert_eq!(plan_with(&small(900_000, 0.009), &NoBook, &s).await.err().as_deref(), Some(FEE_HIGH));
        let rpc = small(10_000_000, 0.1);
        assert!(plan_with(&rpc, &NoBook, &s).await.is_ok());
        // 노드가 엉뚱하게 큰 요율을 말해도 천장에서 자른다.
        let rpc = node_for(&s, fixture_words(0), |m, _| (m == "estimatesmartfee").then(|| Ok(json!({"feerate": 50.0}))));
        let p = plan_with(&rpc, &NoBook, &s).await.unwrap();
        assert_eq!(p.fee, (size_of(2) * FEE_RATE_CAP_PER_KB).div_ceil(1000));
        // 노드가 요율을 못 줘도 바닥값.
        let rpc = node_for(&s, fixture_words(0), |m, _| matches!(m, "estimatesmartfee" | "getnetworkinfo").then(|| Err("x".into())));
        assert_eq!(plan_with(&rpc, &NoBook, &s).await.unwrap().fee, (size_of(2) * FEE_FLOOR_PER_KB).div_ceil(1000));
    }

    #[test]
    fn price_rules() {
        // 바닥 요율에서는 10% 규칙이 먼저 걸린다. 0.01 RVN 규칙은 요율이 아주 낮을 때의 마지막 문.
        assert_eq!(price(999_999, 1, 0).err().as_deref(), Some(TOO_SMALL));
        assert_eq!(price(1_000_000, 1, 0), Ok((0, 1_000_000)));
        assert_eq!(price(100_000_000, 1, FEE_FLOOR_PER_KB), Ok((192_000, 99_808_000)));
        assert_eq!(price(1_920_000, 1, FEE_FLOOR_PER_KB).err().as_deref(), Some(FEE_HIGH), "정확히 10%도 거절");
        assert_eq!(price(u64::MAX / 2, 10_000, FEE_RATE_CAP_PER_KB).err().as_deref(), Some(FEE_HIGH), "절대 상한");
        assert_eq!(rvn_text(DUST_SATS), "0.01000000");
    }

    #[tokio::test]
    async fn changed_amount_refuses_before_building() {
        let s = sales_of(0);
        let rpc = node_for(&s, fixture_words(0), |_, _| None);
        assert_eq!(send_with(&rpc, &NoBook, &s, pass(), &(expected_send() + 1).to_string()).await.err().as_deref(), Some(CHANGED));
        assert_eq!(send_with(&rpc, &NoBook, &s, pass(), "abc").await.err().as_deref(), Some(CHANGED));
        for m in ["createrawtransaction", "getmywords", "signrawtransaction", "sendrawtransaction"] { assert_eq!(rpc.count(m), 0, "{m}"); }
    }

    #[tokio::test]
    async fn sends_to_owner_and_keys_only_go_to_signrawtransaction() {
        let s = sales_of(0);
        let rpc = node_for(&s, fixture_words(0), |_, _| None);
        let v = send_with(&rpc, &NoBook, &s, pass(), &expected_send().to_string()).await.unwrap();
        assert_eq!(v["txid"], txid(9));
        let calls = rpc.calls.borrow().clone();
        // 받는 곳 = sales.owner 하나, 금액 = 계산한 옮길 돈.
        let create = calls.iter().find(|c| c.0 == "createrawtransaction").unwrap();
        let p: Value = serde_json::from_str(&create.1).unwrap();
        assert_eq!(p[1].as_object().unwrap().len(), 1);
        assert_eq!(p[1][s.owner.as_str()], rvn_text(expected_send()));
        // 열쇠(WIF)는 signrawtransaction 의 셋째 칸에만.
        let mut seed = fixture_seed(0);
        let wifs: Vec<String> = [0u32, PRODUCT_INDEX].iter().map(|i| key_at(&seed, *i).unwrap().1 .0.clone()).collect();
        wipe_bytes(&mut seed);
        for (m, params) in &calls {
            for w in &wifs {
                assert_eq!(params.contains(w.as_str()), m == "signrawtransaction", "{m} 에 열쇠가 실렸나");
            }
        }
        let sign: Value = serde_json::from_str(&calls.iter().find(|c| c.0 == "signrawtransaction").unwrap().1).unwrap();
        assert_eq!(sign[2], json!(wifs));
        assert_eq!(sign[1][0]["scriptPubKey"], script_of(&s.addresses[0]));
        assert_eq!(sign[1][1]["amount"], "3.00000000");
        // 순서: 재인증 → 잠금 → 서명 → 확인 → 전파. 서명 전에 지갑을 다시 잠갔다.
        let names = rpc.names();
        let at = |m: &str| names.iter().position(|n| n == m).unwrap();
        assert!(at("getmywords") < at("signrawtransaction") && at("signrawtransaction") < at("sendrawtransaction"));
        assert_eq!(names[at("getmywords") + 1], "walletlock");
        assert!(!v.to_string().contains(&wifs[0]));
    }

    #[tokio::test]
    async fn key_for_another_wallet_stops_before_signing() {
        // 저장된 주소는 0번 지갑 것인데 노드 지갑의 12단어는 1번 — 만든 열쇠의 주소가 다르다.
        let s = sales_of(0);
        let rpc = node_for(&s, fixture_words(1), |_, _| None);
        assert_eq!(send_with(&rpc, &NoBook, &s, pass(), &expected_send().to_string()).await.err().as_deref(), Some(KEY_MISMATCH));
        assert_eq!(rpc.count("signrawtransaction"), 0);
        assert_eq!(rpc.count("sendrawtransaction"), 0);
        assert_eq!(rpc.names().last().map(String::as_str), Some("walletlock"));
    }

    #[tokio::test]
    async fn incomplete_or_different_signature_is_not_sent() {
        let s = sales_of(0);
        let rpc = node_for(&s, fixture_words(0), |m, _| (m == "signrawtransaction").then(|| Ok(json!({"hex":"0200bb","complete":false}))));
        assert_eq!(send_with(&rpc, &NoBook, &s, pass(), &expected_send().to_string()).await.err().as_deref(), Some(SIGN_ERROR));
        assert_eq!(rpc.count("sendrawtransaction"), 0);
        let rpc = node_for(&s, fixture_words(0), |m, _| (m == "signrawtransaction").then(|| Err("Invalid private key synthetic".into())));
        let e = send_with(&rpc, &NoBook, &s, pass(), &expected_send().to_string()).await.err().unwrap();
        assert_eq!(e, SIGN_ERROR, "노드 오류 글을 그대로 내보내지 않는다");
        // 노드가 만든 거래의 받는 곳이 다르면 서명도 하지 않는다.
        let other = s.addresses[5].clone();
        let rpc = node_for(&s, fixture_words(0), move |m, _| (m == "decoderawtransaction").then(|| Ok(json!({"txid":txid(9),
            "vin":[{"txid":txid(1),"vout":0},{"txid":txid(2),"vout":1}],"vout":[{"value": expected_send() as f64 / 1e8,"scriptPubKey":{"hex":script_of(&other)}}]}))));
        assert_eq!(send_with(&rpc, &NoBook, &s, pass(), &expected_send().to_string()).await.err().as_deref(), Some(BUILD_ERROR));
        assert_eq!(rpc.count("getmywords"), 0);
    }

    #[tokio::test]
    async fn unknown_broadcast_says_do_not_retry() {
        let s = sales_of(0);
        let rpc = node_for(&s, fixture_words(0), |m, p| match m {
            "sendrawtransaction" => Some(Err("SENT_UNKNOWN: timeout".into())),
            "gettxout" if p[0] == txid(9).as_str() => Some(Ok(Value::Null)),
            _ => None,
        });
        assert_eq!(send_with(&rpc, &NoBook, &s, pass(), &expected_send().to_string()).await.err().as_deref(), Some(SEND_UNKNOWN));
        let rpc = node_for(&s, fixture_words(0), |m, p| match m {
            "sendrawtransaction" => Some(Err("SENT_UNKNOWN: timeout".into())),
            "gettxout" if p[0] == txid(9).as_str() => Some(Ok(json!({"confirmations":0,"value":1.0}))),
            _ => None,
        });
        assert_eq!(send_with(&rpc, &NoBook, &s, pass(), &expected_send().to_string()).await.unwrap()["txid"], txid(9));
    }

    #[tokio::test]
    async fn locked_app_sends_nothing() {
        crate::app_lock::lock_in_memory_for_test();
        let s = sales_of(0);
        let rpc = node_for(&s, fixture_words(0), |_, _| None);
        assert_eq!(send_with(&rpc, &NoBook, &s, pass(), &expected_send().to_string()).await.err().as_deref(), Some(APP_LOCKED));
        assert!(rpc.names().is_empty());
    }

    /// 🔴 이 파일은 지갑 전체로 보내거나 열쇠를 꺼내거나 들이는 명령을 부르지 않는다.
    #[test]
    fn no_wallet_wide_send_or_key_export_calls() {
        let src = include_str!("sales_sweep.rs");
        let body = &src[..src.find("#[cfg(test)]").unwrap()];
        let code: String = body.lines().filter(|l| !l.trim_start().starts_with("//")).collect::<Vec<_>>().join("\n");
        for bad in ["sendtoaddress", "sendmany", "importprivkey", "dumpprivkey", "dumpwallet", "\"transfer\"", "signrawtransactionwithwallet", "lockunspent"] {
            assert!(!code.contains(bad), "{bad} 가 코드에 있다");
        }
        for (i, _) in code.match_indices(".call(\"") {
            let m = &code[i + 7..];
            let m = &m[..m.find('"').unwrap()];
            assert!(CALLS.contains(&m), "허락하지 않은 부름: {m}");
        }
        // 열쇠가 실리는 부름은 비밀 통로로만.
        let route = &code[code.find("impl SalesRpc for SweepRpc").unwrap()..];
        assert!(route[..route.find("\n}").unwrap()].contains("\"signrawtransaction\") {\n            crate::raven::sales_secret_rpc"));
        // 받는 곳은 명령 인자가 아니다.
        let cmd = &code[code.find("pub async fn sales_sweep_send").unwrap()..];
        assert!(cmd[..cmd.find(')').unwrap()].matches(':').count() == 2, "passphrase·expect_send_sats 외 인자가 없다");
    }
}
