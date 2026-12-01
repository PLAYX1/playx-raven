//! 「내 돈이 있는 곳」 + 「판매 대금 받을 곳」(11-30).
//!
//! - 판매 계정(같은 12단어의 손님 돈 칸) **공개 주소만** 이 컴퓨터 파일에 적어 둔다 → 다음부터 암호 없이 금액을 읽는다.
//!   씨앗·암호·받기 전용 번호(xpub)는 저장하지 않는다. 씨앗은 `with_seed` 안에서만 잠깐 쓰고 지운다.
//! - 저장 묶음에는 **이 지갑의 첫 받는 주소(m/44'/175'/0'/0/0)** 를 함께 적는다. 읽을 때 노드가 그 주소를 「내 것」이라고
//!   해야만 숫자를 보인다(다른 12단어로 바꾼 뒤 남의 금액을 「내 돈」으로 보이지 않게).
//! - 판매 대금 받을 곳은 **이 파일에서만** 바뀐다(화면 JS 는 읽기만). 바꾸려면 늘 지갑 암호를 다시 확인한다.
//!   바뀐 기록은 최근 5개를 남긴다 — 화면이 「바뀌었어요」 한 줄을 띄운다.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use crate::sales_account::{balance_with, owner_check, with_seed, NativeRpc, SalesRpc, Text};

const FILE: &str = "money-places.json";
/// 판매 계정에서 읽는 받는 주소 0~99번(라비+ 50~99 · 게임 판매 0번부터 — 판매 화면 「들어온 돈 보기」와 같은 범위).
pub(crate) const SALES_COUNT: u32 = 100;
/// 「판매 대금 받을 곳 = 판매 계정」일 때 상품 문서에 적는 고정 주소 번호. 게임 주문(0번부터)·라비+(50~99)와 겹치지 않게 멀리.
pub(crate) const PRODUCT_INDEX: u32 = 999;
const SAVE_ERROR: &str = "이 컴퓨터에 저장하지 못했어요. 잠시 뒤 다시 해 주세요.";
const ADDRESS_ERROR: &str = "RVN 주소가 아니에요. 받는 분이 준 주소를 그대로 붙여 넣어 주세요.";
const FEE_ERROR: &str = "이 주소는 장터 수수료 주소라 받을 곳으로 쓸 수 없어요.";
const MODE_ERROR: &str = "받을 곳을 다시 골라 주세요.";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub(crate) struct Sales { pub owner: String, pub addresses: Vec<String>, pub product: String, pub at: u64 }
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub(crate) struct Payout { pub mode: String, pub address: Option<String>, pub at: u64 }
impl Default for Payout { fn default() -> Self { Payout { mode: "wallet".into(), address: None, at: 0 } } }
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub(crate) struct Store {
    #[serde(default)] pub sales: Option<Sales>,
    #[serde(default)] pub payout: Payout,
    #[serde(default)] pub changes: Vec<Payout>,
}

fn now() -> u64 { std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0) }
fn path() -> std::path::PathBuf { crate::paths::app_file(FILE) }
fn load() -> Store {
    std::fs::read(path()).ok().and_then(|b| serde_json::from_slice::<Store>(&b).ok()).filter(valid).unwrap_or_default()
}
fn persist(s: &Store) -> Result<(), String> {
    crate::server::atomic_write_0600(&path(), &serde_json::to_vec(s).map_err(|_| SAVE_ERROR)?).map_err(|_| SAVE_ERROR.into())
}
pub(crate) fn shape_ok(a: &str) -> bool {
    (26..=35).contains(&a.len()) && a.starts_with('R') && a.bytes().all(|b| b.is_ascii_alphanumeric())
}
/// 손으로 고친 파일·깨진 파일은 통째로 버린다(반쯤 맞는 값을 「내 돈」으로 보이지 않게).
fn valid(s: &Store) -> bool {
    let sales_ok = s.sales.as_ref().map_or(true, |x| shape_ok(&x.owner) && shape_ok(&x.product)
        && x.addresses.len() == SALES_COUNT as usize && x.addresses.iter().all(|a| shape_ok(a)));
    sales_ok && payout_ok(&s.payout) && s.changes.len() <= 5 && s.changes.iter().all(payout_ok)
}
fn payout_ok(p: &Payout) -> bool {
    match p.mode.as_str() {
        "wallet" => p.address.is_none(),
        "sales" | "custom" => p.address.as_deref().is_some_and(shape_ok),
        _ => false,
    }
}

/// 씨앗 → 공개 값만: 판매 계정 받는 주소 0~99, 상품용 999번, 이 지갑 첫 받는 주소.
pub(crate) fn sales_from_seed(seed: &[u8; 64]) -> Option<Sales> {
    let at = |path: String| -> Option<String> {
        let mut key = crate::identity::derive(seed, &path)?;
        let sk = secp256k1::SecretKey::from_byte_array(&key).ok();
        crate::words::wipe_bytes(&mut key);
        let mut sk = sk?;
        let pk = secp256k1::PublicKey::from_secret_key(&secp256k1::Secp256k1::new(), &sk).serialize();
        sk.non_secure_erase();
        Some(crate::words::base58check(crate::words::MAINNET, &crate::words::ripemd160(&Sha256::digest(pk))))
    };
    let addresses = (0..SALES_COUNT).map(|i| at(format!("m/44'/175'/100'/0/{i}"))).collect::<Option<Vec<_>>>()?;
    Some(Sales { owner: at("m/44'/175'/0'/0/0".into())?, addresses, product: at(format!("m/44'/175'/100'/0/{PRODUCT_INDEX}"))?, at: now() })
}

fn view(s: &Store) -> Value {
    json!({
        "saved": s.sales.is_some(),
        "savedAt": s.sales.as_ref().map(|x| x.at),
        "addresses": s.sales.as_ref().map(|x| x.addresses.clone()).unwrap_or_default(),
        "product": s.sales.as_ref().map(|x| x.product.clone()),
        "first": 0, "last": SALES_COUNT - 1, "productIndex": PRODUCT_INDEX,
        "payout": s.payout,
        "changes": s.changes,
    })
}

/// 받을 곳 바꾸기(순수 함수 — 시험용). 같은 값이면 기록을 늘리지 않는다.
pub(crate) fn apply_payout(mut s: Store, mode: &str, address: Option<String>, at: u64) -> Result<Store, String> {
    let next = Payout { mode: mode.into(), address, at };
    if !payout_ok(&next) { return Err(MODE_ERROR.into()); }
    if next.address.as_deref() == Some(crate::arcade::ARCADE_FEE_ADDRESS) { return Err(FEE_ERROR.into()); }
    if s.payout.mode == next.mode && s.payout.address == next.address { return Ok(s); }
    s.changes.insert(0, next.clone());
    s.changes.truncate(5);
    s.payout = next;
    Ok(s)
}

/// 저장해 둔 판매 계정 공개 주소 묶음(없으면 None). 판매 계정 → 내 지갑 옮기기(sales_sweep.rs)가 쓴다.
pub(crate) fn saved_sales() -> Option<Sales> { load().sales }

#[tauri::command]
pub async fn money_places_read() -> Value { view(&load()) }

/// 지갑 암호 한 번 → 판매 계정 공개 주소를 이 컴퓨터에 적는다.
#[tauri::command]
pub async fn money_places_save(passphrase: String) -> Result<Value, String> {
    let passphrase = Text(passphrase);
    let sales = with_seed(&NativeRpc, passphrase, sales_from_seed).await?;
    let mut s = load();
    s.sales = Some(sales);
    persist(&s)?;
    Ok(view(&s))
}

/// 저장한 판매 계정 주소를 지운다(돈은 그대로 — 보는 길만 지운다). 받을 곳 설정은 건드리지 않는다.
#[tauri::command]
pub async fn money_places_clear() -> Result<Value, String> {
    let mut s = load();
    s.sales = None;
    persist(&s)?;
    Ok(view(&s))
}

/// 저장한 판매 계정 주소(0~99 + 상품용)의 확정 금액. 지금 지갑 것이 아니면 숫자 없이 오류.
#[tauri::command]
pub async fn money_places_balance() -> Result<Value, String> {
    let Some(sales) = load().sales else { return Ok(json!({ "saved": false })) };
    match balance_of(&NativeRpc, &sales).await {
        Ok(v) => Ok(v),
        Err(e) if e == crate::sales_account::OTHER_WALLET => Err(e),
        // 12-01 실측: 대표 맥 노드는 주소 색인(addressindex)이 꺼져 있다(장부가 먼저 있어 자동으로 못 켠다 —
        // 켜면 몇 시간 다시 훑는다). 그때 「못 읽었어요」로 끝내지 않고 공개 Blockbook 으로 읽는다.
        // 🔴 「내 지갑 것인지」는 여전히 이 컴퓨터 노드가 판정한다(그 확인 없이는 바깥에도 묻지 않는다).
        Err(e) => {
            owner_check(&NativeRpc, &sales.owner).await.map_err(|_| e.clone())?;
            let mut all = sales.addresses.clone();
            all.push(sales.product.clone());
            public_total(&all).await.map_err(|_| e)
        }
    }
}

/// 공개 Blockbook 에서 주소마다 **확정** 잔액(balance)을 읽어 더한다. 하나라도 못 읽으면 숫자 없이 실패
/// (일부만 더한 값은 「돈이 줄었다」로 읽힌다). 공개 조회처가 이 주소들을 본다 — 화면이 출처를 적는다.
async fn public_total(addresses: &[String]) -> Result<Value, String> {
    use futures_util::stream::{self, StreamExt, TryStreamExt};
    if addresses.is_empty() || addresses.len() > 101 || !addresses.iter().all(|a| shape_ok(a)) {
        return Err("주소 묶음이 올바르지 않아요.".into());
    }
    let c = reqwest::Client::builder().timeout(std::time::Duration::from_secs(12)).build().map_err(|e| e.to_string())?;
    let sums: Vec<u64> = stream::iter(addresses.iter().cloned().map(|a| {
        let c = c.clone();
        async move {
            let v: Value = c.get(format!("https://blockbook.ravencoin.org/api/v2/address/{a}?details=basic"))
                .send().await.map_err(|e| e.to_string())?
                .error_for_status().map_err(|e| e.to_string())?
                .json().await.map_err(|e| e.to_string())?;
            book_sats(&v, &a).ok_or_else(|| "답을 읽지 못했어요.".to_string())
        }
    })).buffer_unordered(6).try_collect().await?;
    let total = sums.iter().try_fold(0u64, |t, s| t.checked_add(*s)).ok_or("금액을 확인하지 못했어요.")?;
    Ok(json!({ "saved": true, "confirmedSats": total.to_string(), "checked": addresses.len(), "source": "public" }))
}

/// Blockbook 답 하나 → 확정 사토시. 물은 주소의 답이 아니거나 숫자 글자가 아니면 None(0 으로 치지 않는다).
fn book_sats(v: &Value, addr: &str) -> Option<u64> {
    if v["address"].as_str() != Some(addr) { return None; }
    let s = v["balance"].as_str()?;
    if s.is_empty() || !s.bytes().all(|b| b.is_ascii_digit()) { return None; }
    s.parse().ok()
}
pub(crate) async fn balance_of(rpc: &impl SalesRpc, sales: &Sales) -> Result<Value, String> {
    owner_check(rpc, &sales.owner).await?;
    let main = balance_with(rpc, sales.addresses.clone()).await?;
    let product = balance_with(rpc, vec![sales.product.clone()]).await?;
    let sats = |v: &Value| v["confirmedSats"].as_str().and_then(|s| s.parse::<u64>().ok());
    let total = sats(&main).zip(sats(&product)).and_then(|(a, b)| a.checked_add(b)).ok_or("금액을 확인하지 못했어요.")?;
    Ok(json!({ "saved": true, "confirmedSats": total.to_string(), "checked": sales.addresses.len() + 1 }))
}

/// 판매 대금 받을 곳 바꾸기. **늘 지갑 암호를 다시 확인**하고(맞으면 바로 잠금), 이 파일에만 쓴다.
/// - wallet: 상품마다 이 지갑의 새 주소(기본, 예전 그대로)
/// - sales: 판매 계정 상품용 고정 주소(씨앗에서 이 자리에서 만든다 — 화면이 주소를 넘기지 않는다)
/// - custom: 직접 적은 주소(노드가 올바른 RVN 주소라고 해야 함 · 수수료 주소 금지)
#[tauri::command]
pub async fn payout_set(mode: String, address: Option<String>, passphrase: String) -> Result<Value, String> {
    let passphrase = Text(passphrase);
    let address = address.map(|a| a.trim().to_string()).filter(|a| !a.is_empty());
    let mut s = load();
    let chosen = match mode.as_str() {
        "wallet" => { with_seed(&NativeRpc, passphrase, |_| Some(())).await?; None }
        "sales" => {
            let sales = with_seed(&NativeRpc, passphrase, sales_from_seed).await?;
            let product = sales.product.clone();
            s.sales = Some(sales);
            Some(product)
        }
        "custom" => {
            let a = address.ok_or(ADDRESS_ERROR)?;
            if !shape_ok(&a) { return Err(ADDRESS_ERROR.into()); }
            if a == crate::arcade::ARCADE_FEE_ADDRESS { return Err(FEE_ERROR.into()); }
            let v = NativeRpc.call("validateaddress", json!([a])).await.map_err(|_| "노드가 주소를 확인하지 못했어요. 노드가 켜진 뒤 다시 해 주세요.")?;
            if v["isvalid"] != true { return Err(ADDRESS_ERROR.into()); }
            with_seed(&NativeRpc, passphrase, |_| Some(())).await?;
            Some(a)
        }
        _ => return Err(MODE_ERROR.into()),
    };
    s = apply_payout(s, &mode, chosen, now())?;
    persist(&s)?;
    Ok(view(&s))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn seed_addresses_match_phone_vectors() {
        let vectors: Value = serde_json::from_str(include_str!("../../scripts/fixtures/sales-public-vectors.json")).unwrap();
        let restore: Value = serde_json::from_str(include_str!("../../scripts/fixtures/restore-vectors.json")).unwrap();
        for row in vectors.as_array().unwrap() {
            let src = &restore["vectors"][row["fixtureIndex"].as_u64().unwrap() as usize];
            let mut seed = crate::identity::seed_from_words(src["mnemonic"].as_str().unwrap(), src["passphrase"].as_str().unwrap()).unwrap();
            let s = sales_from_seed(&seed).unwrap();
            crate::words::wipe_bytes(&mut seed);
            for v in row["addresses"].as_array().unwrap() {
                let i = v["index"].as_u64().unwrap() as usize;
                if i < SALES_COUNT as usize { assert_eq!(s.addresses[i], v["address"].as_str().unwrap()); }
            }
            assert_eq!(s.addresses.len(), 100);
            // 999번(상품용) = 데스크탑 xpub 공개 파생(core/official-sales/xpub.ts) = 폰 sales-move 벡터(scripts/fixtures/sales-move-vectors.json).
            if row["fixtureIndex"] == vectors[0]["fixtureIndex"] { assert_eq!(s.product, "RGUXWhvPSsLJWDTxEbpM6trSSQ5Jqe3Siv"); }
            assert!(shape_ok(&s.product) && !s.addresses.contains(&s.product) && !s.addresses.contains(&s.owner));
            assert!(valid(&Store { sales: Some(s), ..Default::default() }));
        }
    }
    #[test]
    fn payout_changes_are_recorded_and_checked() {
        let a = "RH8VAJT6r1g9vzt82KpU2y3jNiAp74Q12m".to_string();
        let s = apply_payout(Store::default(), "custom", Some(a.clone()), 10).unwrap();
        assert_eq!(s.payout.address.as_deref(), Some(a.as_str()));
        assert_eq!(s.changes.len(), 1);
        let same = apply_payout(s.clone(), "custom", Some(a.clone()), 11).unwrap();
        assert_eq!(same.changes.len(), 1, "같은 값은 기록을 늘리지 않는다");
        let mut t = same;
        for i in 0..7 { t = apply_payout(t, if i % 2 == 0 { "wallet" } else { "custom" }, if i % 2 == 0 { None } else { Some(a.clone()) }, 20 + i).unwrap(); }
        assert_eq!(t.changes.len(), 5);
        assert!(apply_payout(Store::default(), "custom", Some(crate::arcade::ARCADE_FEE_ADDRESS.into()), 1).is_err());
        assert!(apply_payout(Store::default(), "custom", Some("nope".into()), 1).is_err());
        assert!(apply_payout(Store::default(), "wallet", Some(a.clone()), 1).is_err());
        assert!(apply_payout(Store::default(), "other", None, 1).is_err());
    }
    #[test]
    fn public_book_answer_is_strict() {
        let a = "RH8VAJT6r1g9vzt82KpU2y3jNiAp74Q12m";
        assert_eq!(book_sats(&json!({"address":a,"balance":"436364000000"}), a), Some(436364000000));
        assert_eq!(book_sats(&json!({"address":a,"balance":"0"}), a), Some(0));
        assert_eq!(book_sats(&json!({"address":"RGUXWhvPSsLJWDTxEbpM6trSSQ5Jqe3Siv","balance":"5"}), a), None, "다른 주소의 답");
        assert_eq!(book_sats(&json!({"address":a,"balance":5}), a), None, "숫자형은 받지 않는다");
        assert_eq!(book_sats(&json!({"address":a,"balance":"-5"}), a), None);
        assert_eq!(book_sats(&json!({"address":a}), a), None);
    }
    #[test]
    fn tampered_file_is_ignored() {
        let mut s = Store::default();
        s.sales = Some(Sales { owner: "R".repeat(34), addresses: vec!["R".repeat(34); 3], product: "R".repeat(34), at: 1 });
        assert!(!valid(&s), "주소 수가 모자라면 버린다");
        let p = Store { payout: Payout { mode: "custom".into(), address: None, at: 1 }, ..Default::default() };
        assert!(!valid(&p));
        assert!(valid(&Store::default()));
    }
    struct Mock(std::cell::RefCell<std::collections::VecDeque<Result<Value, String>>>);
    impl SalesRpc for Mock {
        async fn call(&self, _m: &str, _p: Value) -> Result<Value, String> { self.0.borrow_mut().pop_front().expect("unexpected RPC") }
    }
    #[tokio::test]
    async fn balance_adds_product_address_and_needs_owner() {
        let vectors: Value = serde_json::from_str(include_str!("../../scripts/fixtures/sales-public-vectors.json")).unwrap();
        let a = |i: usize| vectors[0]["addresses"][i % vectors[0]["addresses"].as_array().unwrap().len()]["address"].as_str().unwrap().to_string();
        // 100개 서로 다른 모양의 주소(시험용) — 형식만 맞으면 된다.
        let addresses: Vec<String> = (0..100).map(|i| format!("R{:0>33}", i)).collect();
        let sales = Sales { owner: a(0), addresses, product: a(1), at: 1 };
        let tip = "a".repeat(64);
        let info = json!({"chain":"main","initialblockdownload":false,"blocks":1,"headers":1,"bestblockhash":tip});
        let mine = json!({"isvalid":true,"ismine":true,"hdkeypath":"m/44'/175'/0'/0/0"});
        let rpc = Mock(std::cell::RefCell::new(vec![Ok(mine), Ok(info.clone()), Ok(json!({"balance":5})), Ok(json!(tip)),
            Ok(info), Ok(json!({"balance":7})), Ok(json!(tip))].into()));
        let v = balance_of(&rpc, &sales).await.unwrap();
        assert_eq!(v["confirmedSats"], "12");
        assert_eq!(v["checked"], 101);
        let rpc = Mock(std::cell::RefCell::new(vec![Ok(json!({"isvalid":true,"ismine":false}))].into()));
        assert!(balance_of(&rpc, &sales).await.is_err());
    }
}
