//! 비트코인 지갑 — **같은 12단어에서 나오는 BTC**(12-03 대표 「Btc 있는게 좋은듯해」).
//!
//! 레이븐볼트 = RVN + BTC. 다른 코인은 없다. 이번 범위는 **지갑만**(담기·받기·보내기) —
//! 장터 BTC 결제·맞바꾸기는 여기 없다.
//!
//! ## 열쇠 — 레이븐코어 노드 지갑의 12단어 그대로
//!
//! 데스크탑 돈 열쇠는 노드 지갑(wallet.dat)에 있지만, 그 지갑은 **BIP39 12단어로 만든 HD 지갑**이다
//! (`getmywords`). 판매 계정(`sales_account.rs`)과 같은 길로 지갑 암호 재인증 → 12단어 → 씨앗 →
//! BIP84 경로에서 열쇠를 뽑고, 바로 잠근다. 새 복구 단어는 만들지 않는다.
//!
//! | 경로 | 무엇 |
//! |---|---|
//! | `m/84'/0'/0'/0/i` | BTC 받는 주소(bc1q…, BIP84 표준) |
//! | `m/84'/0'/0'/1/i` | BTC 거스름 주소 |
//!
//! 폰·웹이 같은 표를 쓴다. 어느 BIP84 지갑(일렉트럼·스패로우 등)에 같은 12단어를 넣어도 같은 주소가 나온다.
//! 시험넷(`m/84'/1'/0'`, tb1q…)은 **디버그 빌드 + `RAVENVAULT_BTC_TESTNET=1`** 일 때만 — 출시판은 메인넷뿐.
//!
//! ## 🔴 무엇이 밖으로 나가나
//!
//! * 화면으로: 계정 확장공개키(xpub) 하나 — 주소를 만들고 잔액을 보는 데만 쓴다. 돈을 꺼낼 수 없다.
//! * 개인키·12단어·체인코드(xpub 밖)는 이 파일 밖으로 안 나간다. 서명은 여기서 하고 서명된 거래만 내보낸다.
//! * 바깥 HTTP 는 공개 Esplora 두 곳(mempool.space · blockstream.info)뿐 — 우리 서버를 거치지 않는다.
//!   화면(connect-src 'self')은 바깥에 못 나가서 이 파일이 대신 나간다(허용 경로만).
//!
//! ## 🔴 화면 숫자를 믿지 않는다
//!
//! 화면이 짠 계획(입력·받는 곳·금액·거스름·수수료)을 서명 전에 여기서 다시 본다:
//! 1회 한도(0.001 BTC) · 먼지 · 수수료 상한 · 합계가 딱 맞는지 · 입력 주소가 정말 내 열쇠인지 ·
//! 거스름은 **여기서 뽑은 내 주소**로만. 하나라도 어긋나면 서명하지 않는다.

use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::sales_account::{with_seed, NativeRpc, Text};
use crate::words::wipe_bytes;

// ── 규칙(폰·웹과 같은 값) ────────────────────────────────────────────

/// 🔴 한 번에 보낼 수 있는 BTC 상한 — 0.001 BTC. 화면(core/btc/rules.ts `BTC_LIMIT_SATS`)과 같은 값.
pub const LIMIT_SATS: u64 = 100_000;
/// 이보다 작은 출력은 만들지 않는다(먼지). 어떤 주소 종류에도 안전한 546 sat.
pub const DUST_SATS: u64 = 546;
/// 수수료 안전 상한 — 화면이 아무리 높게 짜도 이 위로는 서명하지 않는다.
pub const MAX_FEE_SATS: u64 = 50_000;
/// 수수료율 상한(sat/vB).
pub const MAX_FEE_RATE: u64 = 500;
const MAX_INPUTS: usize = 60;
const MAX_INDEX: u32 = 100_000;
/// 교체 가능(RBF, BIP125). 막히면 나중에 수수료를 올려 다시 보낼 수 있다.
pub(crate) const SEQ_RBF: u32 = 0xffff_fffd;

const AUTH_ERROR: &str = "비트코인 지갑을 열지 못했어요. 암호가 설정된 12단어 지갑인지, 지갑 비밀번호가 맞는지 확인해 주세요.";
const PLAN_ERROR: &str = "보낼 내용이 바뀌었어요. 다시 확인해 주세요.";
const KEY_MISMATCH: &str = "이 지갑의 비트코인 주소가 아니에요. 비트코인 지갑을 다시 열어 주세요.";
const APP_LOCKED: &str = "앱이 잠겨 있어요. 잠금을 풀고 다시 해 주세요.";
const BUSY: &str = "보내는 중이에요. 잠시만 기다려 주세요.";
const SEND_FAIL: &str = "비트코인 장부에 올리지 못했어요. 돈은 나가지 않았어요. 잠시 뒤 다시 해 주세요.";
/// 🔴 화면(src/pay-qr.ts · src/btc-wallet.ts)이 이 글로 「모름」을 알아본다 — 바꾸면 같이 바꾼다.
pub const SEND_UNSURE: &str = "전달됐는지 확인하지 못했어요. 새로 보내지 말고 잠시 뒤 비트코인 내역을 확인해 주세요.";
const NET_ERROR: &str = "비트코인 장부를 읽지 못했어요.";

static SEND: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

// ── 망(메인넷 · 시험넷) ────────────────────────────────────────────

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Net { Main, Test }
impl Net {
    pub fn hrp(self) -> &'static str { match self { Net::Main => "bc", Net::Test => "tb" } }
    fn coin(self) -> u32 { match self { Net::Main => 0, Net::Test => 1 } }
    fn p2pkh(self) -> u8 { match self { Net::Main => 0x00, Net::Test => 0x6f } }
    fn p2sh(self) -> u8 { match self { Net::Main => 0x05, Net::Test => 0xc4 } }
    fn xpub_version(self) -> [u8; 4] { match self { Net::Main => [0x04, 0x88, 0xb2, 0x1e], Net::Test => [0x04, 0x35, 0x87, 0xcf] } }
    pub(crate) fn hosts(self) -> [&'static str; 2] {
        match self {
            Net::Main => ["https://mempool.space/api", "https://blockstream.info/api"],
            Net::Test => ["https://mempool.space/testnet/api", "https://blockstream.info/testnet/api"],
        }
    }
    fn name(self) -> &'static str { match self { Net::Main => "main", Net::Test => "test" } }
}
/// 🔴 출시판은 늘 메인넷. 시험넷은 디버그 빌드에서 시험 전용 표시가 있을 때만.
pub fn net() -> Net {
    if cfg!(debug_assertions) && std::env::var("RAVENVAULT_BTC_TESTNET").as_deref() == Ok("1") { Net::Test } else { Net::Main }
}

// ── bech32 / bech32m (BIP173 · BIP350) ───────────────────────────────

const CHARSET: &[u8; 32] = b"qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const BECH32M: u32 = 0x2bc8_30a3;

fn polymod(values: &[u8]) -> u32 {
    const G: [u32; 5] = [0x3b6a_57b2, 0x2650_8e6d, 0x1ea1_19fa, 0x3d42_33dd, 0x2a14_62b3];
    let mut chk: u32 = 1;
    for &v in values {
        let b = chk >> 25;
        chk = ((chk & 0x01ff_ffff) << 5) ^ v as u32;
        for (i, g) in G.iter().enumerate() { if (b >> i) & 1 == 1 { chk ^= g; } }
    }
    chk
}
fn hrp_expand(hrp: &str) -> Vec<u8> {
    let mut v: Vec<u8> = hrp.bytes().map(|b| b >> 5).collect();
    v.push(0);
    v.extend(hrp.bytes().map(|b| b & 31));
    v
}
fn convert_bits(data: &[u8], from: u32, to: u32, pad: bool) -> Option<Vec<u8>> {
    let (mut acc, mut bits, maxv) = (0u32, 0u32, (1u32 << to) - 1);
    let mut out = Vec::new();
    for &d in data {
        if (d as u32) >> from != 0 { return None; }
        acc = (acc << from) | d as u32;
        bits += from;
        while bits >= to { bits -= to; out.push(((acc >> bits) & maxv) as u8); }
    }
    if pad { if bits > 0 { out.push(((acc << (to - bits)) & maxv) as u8); } }
    else if bits >= from || ((acc << (to - bits)) & maxv) != 0 { return None; }
    Some(out)
}
/// 세그윗 주소 만들기(판 0 = bech32, 판 1~16 = bech32m).
pub fn segwit_encode(hrp: &str, version: u8, program: &[u8]) -> Option<String> {
    if version > 16 { return None; }
    let mut data = vec![version];
    data.extend(convert_bits(program, 8, 5, true)?);
    let mut values = hrp_expand(hrp);
    values.extend(&data);
    values.extend([0u8; 6]);
    let constant = if version == 0 { 1 } else { BECH32M };
    let pm = polymod(&values) ^ constant;
    let mut s = String::from(hrp);
    s.push('1');
    for d in &data { s.push(CHARSET[*d as usize] as char); }
    for i in 0..6 { s.push(CHARSET[((pm >> (5 * (5 - i))) & 31) as usize] as char); }
    Some(s)
}
/// 세그윗 주소 읽기 → (판, 프로그램). 대소문자 섞임·체크섬·길이·판별 규칙(BIP173/350)을 다 본다.
pub fn segwit_decode(hrp: &str, addr: &str) -> Option<(u8, Vec<u8>)> {
    if addr.len() > 90 || addr.len() < 8 { return None; }
    let lower = addr.to_ascii_lowercase();
    if addr != lower && addr != addr.to_ascii_uppercase() { return None; }
    if !lower.bytes().all(|b| (33..=126).contains(&b)) { return None; }
    let pos = lower.rfind('1')?;
    if &lower[..pos] != hrp || pos + 7 > lower.len() { return None; }
    let data: Vec<u8> = lower[pos + 1..].bytes()
        .map(|c| CHARSET.iter().position(|&x| x == c).map(|p| p as u8)).collect::<Option<_>>()?;
    let mut values = hrp_expand(hrp);
    values.extend(&data);
    let check = polymod(&values);
    let (ver, body) = (*data.first()?, &data[1..data.len() - 6]);
    if ver > 16 { return None; }
    let want = if ver == 0 { 1 } else { BECH32M };
    if check != want { return None; }
    let prog = convert_bits(body, 5, 8, false)?;
    if prog.len() < 2 || prog.len() > 40 || (ver == 0 && prog.len() != 20 && prog.len() != 32) { return None; }
    Some((ver, prog))
}

// ── base58check(옛 주소 1…·3… 읽기) ─────────────────────────────────

fn base58_decode(s: &str) -> Option<Vec<u8>> {
    const A: &[u8] = b"123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    let mut out: Vec<u8> = Vec::new();
    for c in s.bytes() {
        let mut carry = A.iter().position(|&x| x == c)? as u32;
        for b in out.iter_mut().rev() { carry += (*b as u32) * 58; *b = carry as u8; carry >>= 8; }
        while carry > 0 { out.insert(0, carry as u8); carry >>= 8; }
    }
    let zeros = s.bytes().take_while(|&b| b == b'1').count();
    let mut full = vec![0u8; zeros];
    full.extend(out);
    Some(full)
}
fn base58check_decode(s: &str) -> Option<(u8, Vec<u8>)> {
    if s.len() < 26 || s.len() > 35 { return None; }
    let raw = base58_decode(s)?;
    if raw.len() != 25 { return None; }
    let (body, sum) = raw.split_at(21);
    if Sha256::digest(Sha256::digest(body))[..4] != *sum { return None; }
    Some((body[0], body[1..].to_vec()))
}

/// 받는 주소 → 잠금 스크립트. 이 망의 주소가 아니면 None.
pub fn script_for(addr: &str, net: Net) -> Option<Vec<u8>> {
    let a = addr.trim();
    if a.len() > 3 && a[..3].eq_ignore_ascii_case(&format!("{}1", net.hrp())) {
        let (ver, prog) = segwit_decode(net.hrp(), a)?;
        let mut s = vec![if ver == 0 { 0 } else { 0x50 + ver }, prog.len() as u8];
        s.extend(prog);
        return Some(s);
    }
    let (ver, h) = base58check_decode(a)?;
    if ver == net.p2pkh() {
        let mut s = vec![0x76, 0xa9, 0x14]; s.extend(&h); s.extend([0x88, 0xac]); Some(s)
    } else if ver == net.p2sh() {
        let mut s = vec![0xa9, 0x14]; s.extend(&h); s.push(0x87); Some(s)
    } else { None }
}

pub(crate) fn hash160(b: &[u8]) -> [u8; 20] { crate::words::ripemd160(&Sha256::digest(b)) }
fn dsha(b: &[u8]) -> [u8; 32] { Sha256::digest(Sha256::digest(b)).into() }

/// 압축 공개키 → bc1q… (P2WPKH).
pub fn p2wpkh_address(pubkey: &[u8; 33], net: Net) -> String {
    segwit_encode(net.hrp(), 0, &hash160(pubkey)).unwrap_or_default()
}

// ── BIP32: 계정 확장공개키(xpub) ───────────────────────────────────

struct Secret<const N: usize>([u8; N]);
impl<const N: usize> Drop for Secret<N> { fn drop(&mut self) { wipe_bytes(&mut self.0); } }

/// `m/84'/coin'/0'` 의 xpub. 개인 쪽(체인코드+개인키)은 여기서 지운다 — 공개 직렬화만 돌려준다.
pub fn account_xpub(seed: &[u8; 64], net: Net) -> Option<String> {
    use secp256k1::{PublicKey, Scalar, Secp256k1, SecretKey};
    let secp = Secp256k1::new();
    let mut node = Secret(crate::identity::hmac_sha512(b"Bitcoin seed", &[seed]));
    let mut fingerprint = [0u8; 4];
    let steps = [84u32, net.coin(), 0];
    for index in steps {
        let key = Secret::<32>(node.0[..32].try_into().ok()?);
        let mut sk = SecretKey::from_byte_array(&key.0).ok()?;
        fingerprint.copy_from_slice(&hash160(&PublicKey::from_secret_key(&secp, &sk).serialize())[..4]);
        let mut data = Secret([0u8; 37]);
        data.0[1..33].copy_from_slice(&key.0);
        data.0[33..].copy_from_slice(&(index | 0x8000_0000).to_be_bytes());
        let child = Secret(crate::identity::hmac_sha512(&node.0[32..], &[&data.0]));
        let scalar = Scalar::from_be_bytes(child.0[..32].try_into().ok()?).ok()?;
        let next = sk.add_tweak(&scalar);
        sk.non_secure_erase();
        let mut next = next.ok()?;
        node.0[..32].copy_from_slice(&next.secret_bytes());
        next.non_secure_erase();
        node.0[32..].copy_from_slice(&child.0[32..]);
    }
    let mut sk = SecretKey::from_byte_array(&node.0[..32].try_into().ok()?).ok()?;
    let public = PublicKey::from_secret_key(&secp, &sk).serialize();
    sk.non_secure_erase();
    let mut raw = Vec::with_capacity(82);
    raw.extend(net.xpub_version());
    raw.push(3);
    raw.extend(fingerprint);
    raw.extend(0x8000_0000u32.to_be_bytes());
    raw.extend(&node.0[32..]);
    raw.extend(public);
    // base58check(version, payload) 는 한 바이트 판 + 나머지 — 첫 바이트를 판으로 넘긴다.
    Some(crate::words::base58check(raw[0], &raw[1..]))
}

pub(crate) fn key_path(net: Net, chain: u32, index: u32) -> String { format!("m/84'/{}'/0'/{chain}/{index}", net.coin()) }

// ── 거래(BIP143 서명 · 세그윗 직렬화) ───────────────────────────────

#[derive(Clone, Debug)]
pub struct TxIn { pub txid: [u8; 32], pub vout: u32, pub sequence: u32 }
#[derive(Clone, Debug)]
pub struct TxOut { pub value: u64, pub script: Vec<u8> }
#[derive(Clone, Debug)]
pub struct Tx { pub version: u32, pub inputs: Vec<TxIn>, pub outputs: Vec<TxOut>, pub locktime: u32 }

fn varint(out: &mut Vec<u8>, n: usize) {
    match n {
        0..=0xfc => out.push(n as u8),
        0xfd..=0xffff => { out.push(0xfd); out.extend((n as u16).to_le_bytes()); }
        _ => { out.push(0xfe); out.extend((n as u32).to_le_bytes()); }
    }
}
/// 화면 표기 txid(뒤집힌 16진) → 거래 안 바이트 순서.
pub fn txid_bytes(hex_txid: &str) -> Option<[u8; 32]> {
    if hex_txid.len() != 64 { return None; }
    let mut b: [u8; 32] = hex::decode(hex_txid).ok()?.try_into().ok()?;
    b.reverse();
    Some(b)
}
fn outputs_bytes(tx: &Tx) -> Vec<u8> {
    let mut o = Vec::new();
    for out in &tx.outputs { o.extend(out.value.to_le_bytes()); varint(&mut o, out.script.len()); o.extend(&out.script); }
    o
}
/// BIP143 서명 해시(P2WPKH, SIGHASH_ALL).
pub fn sighash_p2wpkh(tx: &Tx, i: usize, pkh: &[u8; 20], amount: u64) -> [u8; 32] {
    let mut prev = Vec::new();
    let mut seq = Vec::new();
    for input in &tx.inputs { prev.extend(input.txid); prev.extend(input.vout.to_le_bytes()); seq.extend(input.sequence.to_le_bytes()); }
    let mut p = Vec::with_capacity(200);
    p.extend(tx.version.to_le_bytes());
    p.extend(dsha(&prev));
    p.extend(dsha(&seq));
    p.extend(tx.inputs[i].txid);
    p.extend(tx.inputs[i].vout.to_le_bytes());
    p.extend([0x19, 0x76, 0xa9, 0x14]); p.extend(pkh); p.extend([0x88, 0xac]);
    p.extend(amount.to_le_bytes());
    p.extend(tx.inputs[i].sequence.to_le_bytes());
    p.extend(dsha(&outputs_bytes(tx)));
    p.extend(tx.locktime.to_le_bytes());
    p.extend(1u32.to_le_bytes());
    dsha(&p)
}
fn serialize(tx: &Tx, witness: Option<&[Vec<Vec<u8>>]>) -> Vec<u8> {
    let mut o = Vec::new();
    o.extend(tx.version.to_le_bytes());
    if witness.is_some() { o.extend([0x00, 0x01]); }
    varint(&mut o, tx.inputs.len());
    for input in &tx.inputs { o.extend(input.txid); o.extend(input.vout.to_le_bytes()); o.push(0); o.extend(input.sequence.to_le_bytes()); }
    varint(&mut o, tx.outputs.len());
    o.extend(outputs_bytes(tx));
    if let Some(w) = witness {
        for items in w { varint(&mut o, items.len()); for it in items { varint(&mut o, it.len()); o.extend(it); } }
    }
    o.extend(tx.locktime.to_le_bytes());
    o
}
/// 서명이 끝난 거래 → (16진, txid). 입력마다 (개인키, 금액). 모든 입력은 P2WPKH.
pub fn sign_all(tx: &Tx, keys: &[([u8; 32], u64)]) -> Option<(String, String)> {
    use secp256k1::{Message, PublicKey, Secp256k1, SecretKey};
    if keys.len() != tx.inputs.len() { return None; }
    let secp = Secp256k1::new();
    let mut wit = Vec::with_capacity(keys.len());
    for (i, (k, amount)) in keys.iter().enumerate() {
        let mut sk = SecretKey::from_byte_array(k).ok()?;
        let pk = PublicKey::from_secret_key(&secp, &sk).serialize();
        let h = sighash_p2wpkh(tx, i, &hash160(&pk), *amount);
        let sig = secp.sign_ecdsa(&Message::from_digest(h), &sk);
        sk.non_secure_erase();
        let mut der = sig.serialize_der().to_vec();
        der.push(0x01);
        wit.push(vec![der, pk.to_vec()]);
    }
    let raw = serialize(tx, Some(&wit));
    let mut id = dsha(&serialize(tx, None));
    id.reverse();
    Some((hex::encode(raw), hex::encode(id)))
}

/// P2WPKH 거래 크기 어림(vbyte, 위쪽으로). 화면(core/btc/rules.ts `estimateVbytes`)과 같은 식.
pub fn estimate_vbytes(inputs: usize, out_scripts: &[usize]) -> u64 {
    // 머리 10.5 + 입력 68 + 출력(8 + 1 + 스크립트). 반 바이트는 올린다.
    let outs: u64 = out_scripts.iter().map(|l| 9 + *l as u64).sum();
    11 + 68 * inputs as u64 + outs
}

// ── 화면이 짠 계획 → 다시 확인 → 서명 ───────────────────────────────

#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct PlanInput { pub txid: String, pub vout: u32, pub value_sats: String, pub chain: u32, pub index: u32, pub address: String }
#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct PlanChange { pub index: u32, pub value_sats: String }
#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Plan { pub inputs: Vec<PlanInput>, pub to: String, pub amount_sats: String, pub change: Option<PlanChange>, pub fee_sats: String }

fn sats(s: &str) -> Option<u64> {
    (!s.is_empty() && s.len() <= 16 && s.bytes().all(|b| b.is_ascii_digit())).then(|| s.parse().ok()).flatten()
}

/// 서명 전 검사를 통과한 계획.
#[derive(Debug)]
pub struct Checked { pub tx: Tx, pub amounts: Vec<u64>, pub fee: u64, pub amount: u64 }

/// 🔴 서명 전 검사 — 씨앗 없이 할 수 있는 것 전부. 거스름 스크립트는 부르는 쪽이 씨앗에서 뽑아 넣는다.
pub fn check_plan(p: &Plan, net: Net, change_script: Option<Vec<u8>>) -> Result<Checked, &'static str> {
    if p.inputs.is_empty() || p.inputs.len() > MAX_INPUTS { return Err(PLAN_ERROR); }
    let amount = sats(&p.amount_sats).ok_or(PLAN_ERROR)?;
    let fee = sats(&p.fee_sats).ok_or(PLAN_ERROR)?;
    if amount < DUST_SATS || amount > LIMIT_SATS { return Err(PLAN_ERROR); }
    let to_script = script_for(&p.to, net).ok_or(PLAN_ERROR)?;
    let mut seen = std::collections::HashSet::new();
    let mut inputs = Vec::new();
    let mut amounts = Vec::new();
    let mut total: u64 = 0;
    for i in &p.inputs {
        let v = sats(&i.value_sats).ok_or(PLAN_ERROR)?;
        if i.chain > 1 || i.index >= MAX_INDEX || v == 0 { return Err(PLAN_ERROR); }
        if !seen.insert((i.txid.to_ascii_lowercase(), i.vout)) { return Err(PLAN_ERROR); }
        inputs.push(TxIn { txid: txid_bytes(&i.txid).ok_or(PLAN_ERROR)?, vout: i.vout, sequence: SEQ_RBF });
        amounts.push(v);
        total = total.checked_add(v).ok_or(PLAN_ERROR)?;
    }
    let mut outputs = vec![TxOut { value: amount, script: to_script }];
    let mut change_value = 0;
    match (&p.change, change_script) {
        (Some(c), Some(script)) => {
            change_value = sats(&c.value_sats).ok_or(PLAN_ERROR)?;
            if c.index >= MAX_INDEX || change_value < DUST_SATS { return Err(PLAN_ERROR); }
            outputs.push(TxOut { value: change_value, script });
        }
        (None, None) => {}
        _ => return Err(PLAN_ERROR),
    }
    // 들어온 돈 = 보낼 돈 + 거스름 + 수수료. 한 사토시라도 다르면 멈춘다.
    if amount.checked_add(change_value).and_then(|x| x.checked_add(fee)) != Some(total) { return Err(PLAN_ERROR); }
    let vb = estimate_vbytes(inputs.len(), &outputs.iter().map(|o| o.script.len()).collect::<Vec<_>>());
    if fee > MAX_FEE_SATS || fee < vb || fee > vb * MAX_FEE_RATE { return Err(PLAN_ERROR); }
    Ok(Checked { tx: Tx { version: 2, inputs, outputs, locktime: 0 }, amounts, fee, amount })
}

/// 씨앗으로 열쇠를 뽑아 서명. 입력 주소가 내 열쇠의 주소가 아니면 서명하지 않는다.
pub fn sign_with_seed(seed: &[u8; 64], plan: &Plan, net: Net) -> Result<(String, String, u64, u64), &'static str> {
    let change_script = match &plan.change {
        Some(c) => {
            let mut k = Secret(crate::identity::derive(seed, &key_path(net, 1, c.index)).ok_or(AUTH_ERROR)?);
            let pk = pubkey_of(&k.0).ok_or(AUTH_ERROR)?;
            wipe_bytes(&mut k.0);
            let mut s = vec![0x00, 0x14]; s.extend(hash160(&pk)); Some(s)
        }
        None => None,
    };
    let checked = check_plan(plan, net, change_script)?;
    let mut keys: Vec<([u8; 32], u64)> = Vec::with_capacity(plan.inputs.len());
    let result = (|| {
        for (i, amount) in plan.inputs.iter().zip(&checked.amounts) {
            let k = crate::identity::derive(seed, &key_path(net, i.chain, i.index)).ok_or(AUTH_ERROR)?;
            keys.push((k, *amount));
            let pk = pubkey_of(&k).ok_or(AUTH_ERROR)?;
            if p2wpkh_address(&pk, net) != i.address.trim().to_ascii_lowercase() { return Err(KEY_MISMATCH); }
        }
        sign_all(&checked.tx, &keys).ok_or(AUTH_ERROR)
    })();
    for (k, _) in keys.iter_mut() { wipe_bytes(k); }
    let (hex, txid) = result?;
    Ok((hex, txid, checked.amount, checked.fee))
}
pub(crate) fn pubkey_of(k: &[u8; 32]) -> Option<[u8; 33]> {
    let secp = secp256k1::Secp256k1::new();
    let mut sk = secp256k1::SecretKey::from_byte_array(k).ok()?;
    let pk = secp256k1::PublicKey::from_secret_key(&secp, &sk).serialize();
    sk.non_secure_erase();
    Some(pk)
}

// ── 물건·서비스 결제(결제 QR) — [판매자, 운영자 이용료(546 sat 이상일 때), 거스름] ─────────────
//
// 12-03 대표 결정: 물건·서비스 값만 BTC 로 받는다(판매자 이용료 1% · 값 안에서). 레이븐코인 자산(토큰)을 BTC 로 파는 것은 금지.
// 화면(core/market/btc-pay.ts)은 입력·거스름·수수료만 넘기고, **출력은 여기서 주문으로부터 다시 만든다** —
// 판매자 몫·이용료를 화면 숫자로 받지 않는다.

/// 🔴 운영자 BTC 이용료 주소 — 12-03 대표가 정한 메인넷 P2WPKH. 맞는 주소가 아니면 BTC 결제는 서명하지 않는다.
/// 화면(core/market/btc-pay.ts `PLATFORM_BTC_ADDRESS`)과 같아야 한다. 주소를 지어내거나 씨앗에서 끌어내지 않는다.
pub const PLATFORM_BTC_ADDRESS: &str = "bc1qqsc58exv8mghyytn74y06393ycvhgnr6x9q27h";
/// 값 안에서 1%.
pub const PAY_FEE_BPS: u64 = 100;
const NO_OPERATOR: &str = "비트코인 결제는 아직 준비 중이에요. 운영자 비트코인 주소가 정해지면 열려요. 지금은 RVN으로 내 주세요.";
const TOKEN_ORDER: &str = "비트코인으로는 레이븐코인 자산(토큰)을 살 수 없어요. RVN으로 내 주세요.";
const OVER_LIMIT: &str = "BTC 는 한 번에 0.001 BTC 까지예요.";
const SELLER_BAD: &str = "판매자 비트코인 주소가 맞지 않아요. 판매자에게 결제 QR 을 다시 받아 주세요.";
const SELLER_DUST: &str = "너무 작은 금액이에요. 비트코인은 이보다 작으면 보낼 수 없어요.";

/// 운영자 주소(P2WPKH 만). 출시판은 늘 상수. 시험넷 디버그 빌드에서만 `RAVENVAULT_BTC_OPERATOR_TEST` 로 시험 주소를 넣을 수 있다.
pub fn operator_address(n: Net) -> Option<String> {
    let test = (cfg!(debug_assertions) && n == Net::Test).then(|| std::env::var("RAVENVAULT_BTC_OPERATOR_TEST").ok()).flatten();
    let a = test.unwrap_or_else(|| PLATFORM_BTC_ADDRESS.to_string());
    let s = script_for(&a, n)?;
    (s.len() == 22 && s[0] == 0 && a == a.to_ascii_lowercase() && a.starts_with(&format!("{}1", n.hrp()))).then_some(a)
}

/// 값 안에서 1%(내림). 546 sat 미만이면 면제(0) — 올려 받지 않는다. → (판매자 몫, 이용료)
pub fn fee_split(price: u64) -> (u64, u64) {
    let raw = (price as u128 * PAY_FEE_BPS as u128 / 10_000) as u64;
    let fee = if raw >= DUST_SATS { raw } else { 0 };
    (price - fee, fee)
}
/// 받는 스크립트 종류별 먼지 한도(core/market/btc-pay.ts `btcDustLimit` 과 같다).
pub fn dust_for(script: &[u8]) -> u64 {
    match (script.len(), script.first()) {
        (22, Some(0)) => 294,
        (34, _) => 330,
        (23, _) => 540,
        _ => 546,
    }
}

#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct PayOrder { pub pay_to: String, pub price_sats: String, #[serde(default)] pub asset: Option<String> }
#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct PayPlan { pub inputs: Vec<PlanInput>, pub change: Option<PlanChange>, pub fee_sats: String, pub fee_rate: u64 }

/// 서명 전 검사 — 주문에서 출력을 다시 만들고, 수수료 허용 범위는 실제로 흡수한 잔돈에서 나온다:
/// 거스름이 있으면 정확히 크기×율, 없으면 크기×율 ~ (거스름까지 넣은 크기×율 + 545).
pub fn check_order(o: &PayOrder, p: &PayPlan, net: Net, operator: Option<&str>, change_script: Option<Vec<u8>>) -> Result<Checked, &'static str> {
    if o.asset.as_deref().is_some_and(|a| !a.is_empty()) { return Err(TOKEN_ORDER); }
    let op = operator.ok_or(NO_OPERATOR)?;
    let op_script = script_for(op, net).filter(|s| s.len() == 22 && s[0] == 0).ok_or(NO_OPERATOR)?;
    let price = sats(&o.price_sats).ok_or(PLAN_ERROR)?;
    if price == 0 { return Err(PLAN_ERROR); }
    if price > LIMIT_SATS { return Err(OVER_LIMIT); }
    let seller_script = script_for(&o.pay_to, net).ok_or(SELLER_BAD)?;
    if seller_script == op_script { return Err(SELLER_BAD); }
    let (seller_gets, fee_out) = fee_split(price);
    if seller_gets < dust_for(&seller_script) { return Err(SELLER_DUST); }
    if p.inputs.is_empty() || p.inputs.len() > MAX_INPUTS { return Err(PLAN_ERROR); }
    if p.fee_rate < 1 || p.fee_rate > MAX_FEE_RATE { return Err(PLAN_ERROR); }
    let fee = sats(&p.fee_sats).ok_or(PLAN_ERROR)?;
    let mut seen = std::collections::HashSet::new();
    let (mut inputs, mut amounts, mut total) = (Vec::new(), Vec::new(), 0u64);
    for i in &p.inputs {
        let v = sats(&i.value_sats).ok_or(PLAN_ERROR)?;
        if i.chain > 1 || i.index >= MAX_INDEX || v == 0 { return Err(PLAN_ERROR); }
        if !seen.insert((i.txid.to_ascii_lowercase(), i.vout)) { return Err(PLAN_ERROR); }
        inputs.push(TxIn { txid: txid_bytes(&i.txid).ok_or(PLAN_ERROR)?, vout: i.vout, sequence: SEQ_RBF });
        amounts.push(v);
        total = total.checked_add(v).ok_or(PLAN_ERROR)?;
    }
    let mut outputs = vec![TxOut { value: seller_gets, script: seller_script }];
    if fee_out > 0 { outputs.push(TxOut { value: fee_out, script: op_script }); }
    let mut change_value = 0;
    match (&p.change, change_script) {
        (Some(c), Some(script)) => {
            change_value = sats(&c.value_sats).ok_or(PLAN_ERROR)?;
            if c.index >= MAX_INDEX || change_value < DUST_SATS { return Err(PLAN_ERROR); }
            outputs.push(TxOut { value: change_value, script });
        }
        (None, None) => {}
        _ => return Err(PLAN_ERROR),
    }
    if price.checked_add(change_value).and_then(|x| x.checked_add(fee)) != Some(total) { return Err(PLAN_ERROR); }
    let lens: Vec<usize> = outputs.iter().map(|o| o.script.len()).collect();
    let base = estimate_vbytes(inputs.len(), &lens) * p.fee_rate;
    let ceiling = if p.change.is_some() { base } else {
        let mut with = lens.clone(); with.push(22);
        estimate_vbytes(inputs.len(), &with) * p.fee_rate + DUST_SATS - 1
    };
    if fee < base || fee > ceiling || fee > MAX_FEE_SATS || fee >= price { return Err(PLAN_ERROR); }
    Ok(Checked { tx: Tx { version: 2, inputs, outputs, locktime: 0 }, amounts, fee, amount: price })
}

fn change_script_of(seed: &[u8; 64], net: Net, index: u32) -> Result<Vec<u8>, &'static str> {
    let mut k = Secret(crate::identity::derive(seed, &key_path(net, 1, index)).ok_or(AUTH_ERROR)?);
    let pk = pubkey_of(&k.0).ok_or(AUTH_ERROR)?;
    wipe_bytes(&mut k.0);
    let mut s = vec![0x00, 0x14]; s.extend(hash160(&pk)); Ok(s)
}

/// 검사를 통과한 거래에 서명(입력 주소가 내 열쇠의 주소인지 하나씩 본다).
fn sign_checked(seed: &[u8; 64], inputs: &[PlanInput], checked: &Checked, net: Net) -> Result<(String, String), &'static str> {
    let mut keys: Vec<([u8; 32], u64)> = Vec::with_capacity(inputs.len());
    let result = (|| {
        for (i, amount) in inputs.iter().zip(&checked.amounts) {
            let k = crate::identity::derive(seed, &key_path(net, i.chain, i.index)).ok_or(AUTH_ERROR)?;
            keys.push((k, *amount));
            let pk = pubkey_of(&k).ok_or(AUTH_ERROR)?;
            if p2wpkh_address(&pk, net) != i.address.trim().to_ascii_lowercase() { return Err(KEY_MISMATCH); }
        }
        sign_all(&checked.tx, &keys).ok_or(AUTH_ERROR)
    })();
    for (k, _) in keys.iter_mut() { wipe_bytes(k); }
    result
}

/// 결제 거래 서명 → (16진, txid, 판매자 몫, 이용료, 네트워크 수수료).
pub fn sign_order_with_seed(seed: &[u8; 64], o: &PayOrder, p: &PayPlan, net: Net, operator: Option<&str>) -> Result<(String, String, u64, u64, u64), &'static str> {
    let change = match &p.change { Some(c) => Some(change_script_of(seed, net, c.index)?), None => None };
    let checked = check_order(o, p, net, operator, change)?;
    let (hex, txid) = sign_checked(seed, &p.inputs, &checked, net)?;
    let (seller, fee_out) = fee_split(checked.amount);
    Ok((hex, txid, seller, fee_out, checked.fee))
}

/// 결제 QR 로 물건·서비스 값을 BTC 로 낸다. 화면은 이 부름 전에 결제 확인 시트를 지나야 한다(src/pay-qr.ts).
///
/// 🔴 같은 결제 번호(ref)는 한 번만 — 결제마다 칸(`btcpay-<ref>`)을 둔 `payout_guard` 기록을 **장부에 올리기 전에** 남긴다.
///    두 곳 모두 분명히 거절했을 때만 기록을 지운다. 그 밖(5xx·429·닿지 못함·충돌)은 기록을 남기고
///    {state:"unsure", txid} 로 돌려준다(오류가 아니다 — 화면은 「전달 확인 필요」를 띄우고 `btc_pay_resolve` 로 확인한다).
#[tauri::command]
pub async fn btc_pay_order(passphrase: String, order: PayOrder, plan: PayPlan, pay_ref: String) -> Result<Value, String> {
    let passphrase = Text(passphrase);
    if !pay_ref_ok(&pay_ref) { return Err(format!("{BTC_REJECTED}{PLAN_ERROR}")); }
    let Ok(_one) = SEND.try_lock() else { return Err(BUSY.into()) };
    let epoch = crate::app_lock::unlocked_epoch().ok_or(APP_LOCKED)?;
    let n = net();
    let op = operator_address(n);
    let dir = crate::paths::app_file("payouts");
    let lane = format!("btcpay-{pay_ref}");
    // 같은 결제를 지금 RVN 으로 내는 중이면 BTC 로 시작하지 않는다(기록을 보고 남기는 사이에 끼어들지 못하게).
    let Some(_turn) = crate::payout_guard::PayTurn::take(&dir, &pay_ref) else { return Err(format!("{BTC_REJECTED}{OTHER_RAIL_SAY}")) };
    // 이미 끝난 같은 결제(영수증)면 그 거래를 돌려준다 · 영수증이 망가졌으면 모름.
    match crate::payout_guard::receipt_any(&dir, &lane, &pay_ref) {
        Ok(Some(t)) => return Ok(json!({ "state": "sent", "txid": t, "replayed": true })),
        Ok(None) => {}
        Err(_) => return Err(format!("{BTC_UNSURE}{SEND_UNSURE}")),
    }
    // 앞서 결과를 모른 채 남은 같은 결제가 있으면 새로 서명하지 않는다.
    if crate::payout_guard::pending(&dir, &lane).is_some() || dir.join(format!("{lane}.pending")).exists() { return Err(format!("{BTC_UNSURE}{SEND_UNSURE}")); }
    // 같은 결제를 RVN 으로 냈거나 확인 중이면 BTC 로 내지 않는다(교차 이중 결제 막기).
    if crate::payout_guard::touched(&dir, &[format!("payqr-{pay_ref}")], &pay_ref) { return Err(format!("{BTC_REJECTED}{OTHER_RAIL_SAY}")); }
    // 씨앗 없이 볼 수 있는 것(토큰·운영자 주소·한도·합계·수수료 범위)은 암호를 묻기 전에 본다.
    let shape = plan.change.as_ref().map(|_| { let mut s = vec![0x00, 0x14]; s.extend([0u8; 20]); s });
    check_order(&order, &plan, n, op.as_deref(), shape)?;
    // 「안 나감」으로 확인된 앞 서명이 있으면, 새 거래는 그 거래와 조각 하나 이상을 같이 써야 한다(둘 다 살아남지 못하게).
    // 앞 조각이 이미 다른 거래로 쓰였으면(앞 서명은 죽었다) 상관없다.
    let inputs_file = dir.join(format!("{lane}.inputs"));
    // 🔴 앞 서명이 여럿일 수 있다(tx1{A} 안 나감 → tx2{A,B} 안 나감 → …). **모든** 앞 서명마다 조각을 같이 쓰거나,
    //    그 앞 서명이 죽었음(그 조각을 다른 거래가 블록에서 씀)을 장부로 보여야 한다.
    let mut olds: Vec<OldSign> = match std::fs::read(&inputs_file) {
        Ok(bytes) => parse_old_signs(&bytes).ok_or_else(|| format!("{BTC_UNSURE}{SEND_UNSURE}"))?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Vec::new(),
        Err(_) => return Err(format!("{BTC_UNSURE}{SEND_UNSURE}")),
    };
    let mine: Vec<String> = plan.inputs.iter().map(|i| format!("{}:{}", i.txid.to_ascii_lowercase(), i.vout)).collect();
    for old in signs_needing_check(&olds, &mine) {
        if !old_sign_dead(&old.txid, &old.inputs, n).await { return Err(format!("{BTC_REJECTED}{REPAY_SAY}")); }
    }
    let signed = with_seed(&NativeRpc, passphrase, |seed| Some(sign_order_with_seed(seed, &order, &plan, n, op.as_deref()))).await.map_err(|_| AUTH_ERROR.to_string())?;
    let (hex, txid, seller, fee_out, fee) = signed.map_err(|e| e.to_string())?;
    if !crate::app_lock::still_unlocked(epoch) { return Err(APP_LOCKED.into()); }
    let intent = pay_intent(&order, &txid);
    let guard = match crate::payout_guard::begin(&dir, &lane, &pay_ref, &intent) {
        Ok(crate::payout_guard::Begin::Done(t)) => return Ok(json!({ "state": "sent", "txid": t, "replayed": true })),
        Ok(crate::payout_guard::Begin::New(g)) => g,
        // 다른 거래로 이미 시작한 같은 결제 — 결과를 모른다.
        Err(_) => return Err(format!("{BTC_UNSURE}{SEND_UNSURE}")),
    };
    // 이 서명의 조각을 기록 옆에 적는다(나중에 「안 나감」이 되면 다시 낼 때 같은 조각을 쓰게). 못 적으면 올리지 않는다.
    // 앞 서명들 뒤에 이 서명을 덧붙인다(덮어쓰지 않는다).
    olds.retain(|o| o.txid != txid);
    olds.push(OldSign { txid: txid.clone(), inputs: mine.clone() });
    if crate::payout_guard::atomic_write(&inputs_file, &serde_json::to_vec(&olds).unwrap_or_default()).is_err() {
        let _ = guard.abandon_unsent();
        return Err(format!("{BTC_REJECTED}{SEND_FAIL}"));
    }
    let base = json!({ "txid": txid, "sellerSats": seller.to_string(), "operatorFeeSats": fee_out.to_string(), "feeSats": fee.to_string() });
    match broadcast(&hex, &txid, n).await {
        Cast::Sent(k) => {
            let _ = guard.complete(&txid);
            let _ = std::fs::remove_file(&inputs_file);
            let mut v = base; v["state"] = json!("sent"); v["accepted"] = json!(k);
            Ok(v)
        }
        // 두 곳 모두 분명히 거절 — 이 서명은 어디에도 없다(조각 기록도 지운다).
        // 두 곳 모두 분명히 거절 — 방금 덧붙인 이 서명만 뺀다(앞 서명들은 그대로 지켜본다).
        Cast::Rejected => {
            let _ = guard.abandon_unsent();
            let rest = without_sign(olds, &txid);
            let _ = if rest.is_empty() { std::fs::remove_file(&inputs_file) } else { crate::payout_guard::atomic_write(&inputs_file, &serde_json::to_vec(&rest).unwrap_or_default()).map_err(|_| std::io::Error::other("w")) };
            Err(format!("{BTC_REJECTED}{SEND_FAIL}"))
        }
        _ => { let mut v = base; v["state"] = json!("unsure"); Ok(v) }
    }
}
const OTHER_RAIL_SAY: &str = "이 결제는 이미 RVN으로 냈거나 확인하는 중이에요. BTC로 다시 내지 않아요.";
const REPAY_SAY: &str = "앞서 서명한 결제와 같은 비트코인 조각으로 내야 두 번 나가지 않아요. 잔액을 다시 확인한 뒤 내 주세요.";
/// 앞 서명(결과 모름 → 「안 나감」 확인)의 거래 번호와 조각(txid:vout).
#[derive(serde::Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct OldSign { pub txid: String, pub inputs: Vec<String> }
/// `.inputs` 읽기 — 지금 모양(목록)과 예전 모양(하나) 둘 다. 망가졌으면 None(부르는 쪽은 막는다).
pub fn parse_old_signs(bytes: &[u8]) -> Option<Vec<OldSign>> {
    serde_json::from_slice::<Vec<OldSign>>(bytes).ok().or_else(|| serde_json::from_slice::<OldSign>(bytes).ok().map(|o| vec![o]))
}
/// 새 계획과 조각을 하나도 같이 쓰지 않는 앞 서명들 — 이것들은 장부에서 죽었음을 보여야 한다.
pub fn signs_needing_check<'a>(olds: &'a [OldSign], plan: &[String]) -> Vec<&'a OldSign> {
    olds.iter().filter(|o| repay_needs_chain_check(&o.inputs, plan).is_some()).collect()
}
/// 거절된 이 서명만 뺀 목록.
pub fn without_sign(olds: Vec<OldSign>, txid: &str) -> Vec<OldSign> { olds.into_iter().filter(|o| o.txid != txid).collect() }
/// 새 계획이 앞 서명과 조각을 하나라도 같이 쓰면 None(충돌 — 둘 중 하나만 산다).
/// 아니면 장부에서 「앞 조각이 이미 다른 거래로 쓰였나」를 볼 조각 목록.
pub fn repay_needs_chain_check(old: &[String], plan: &[String]) -> Option<Vec<String>> {
    if old.is_empty() || old.iter().any(|o| plan.iter().any(|p| p.eq_ignore_ascii_case(o))) { None } else { Some(old.to_vec()) }
}
/// 한 조각의 장부 답(GET /tx/{txid}/outspend/{vout}) → 앞 서명이 죽었나: 다른 거래가 그 조각을 썼으면 true.
/// 블록에 들어간(status.confirmed) 다른 거래가 썼을 때만 — 대기열(mempool)에서 쓰인 것은 아직 바뀔 수 있어 막는다.
pub fn outspend_kills(answer: &Value, old_txid: &str) -> bool {
    answer["spent"].as_bool() == Some(true)
        && answer["status"]["confirmed"].as_bool() == Some(true)
        && answer["txid"].as_str().is_some_and(|t| hex64(t) && !t.eq_ignore_ascii_case(old_txid))
}
/// 앞 조각 중 하나라도 다른 거래로 쓰였다고 장부가 답하면 앞 서명은 죽었다. 못 읽으면 살아 있다고 본다(막는다).
async fn old_sign_dead(old_txid: &str, outpoints: &[String], n: Net) -> bool {
    let Ok(c) = client() else { return false };
    for o in outpoints {
        let Some((t, v)) = o.split_once(':') else { continue };
        if !hex64(t) || v.parse::<u32>().is_err() { continue; }
        for base in n.hosts() {
            let Ok(r) = c.get(format!("{base}/tx/{t}/outspend/{v}")).send().await else { continue };
            if !r.status().is_success() { continue; }
            let Ok(text) = read_capped(r).await else { continue };
            if serde_json::from_str::<Value>(&text).is_ok_and(|a| outspend_kills(&a, old_txid)) { return true; }
        }
    }
    false
}
fn pay_ref_ok(r: &str) -> bool { r.len() == 16 && r.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase()) }
fn pay_intent(order: &PayOrder, txid: &str) -> Vec<u8> {
    serde_json::to_vec(&json!(["btcpay", order.pay_to, order.price_sats, txid])).unwrap_or_default()
}
/// 「전달 확인 필요」였던 BTC 결제가 어떻게 됐나 — 사실로만 닫는다.
/// · 영수증(.done)을 먼저: 있으면 보냄(replayed) · 망가졌으면 모름.
/// · 기록도 영수증도 없으면 러스트가 장부에 올린 적 없음(기록은 올리기 전에 남는다) = 안 나감.
/// · 남은 기록: 한 곳이라도 거래를 알면 보냄 · 두 곳 모두 1시간 넘게 「없다」(404)면 안 나감 · 그 밖은 모름.
#[tauri::command]
pub async fn btc_pay_resolve(pay_ref: String) -> Result<Value, String> {
    if !pay_ref_ok(&pay_ref) { return Err(PLAN_ERROR.into()); }
    let dir = crate::paths::app_file("payouts");
    let lane = format!("btcpay-{pay_ref}");
    match crate::payout_guard::receipt_any(&dir, &lane, &pay_ref) {
        Ok(Some(t)) => return Ok(json!({ "state": "sent", "txid": t, "replayed": true })),
        Ok(None) => {}
        Err(_) => return Ok(json!({ "state": "unknown" })),
    }
    let Some((bytes, age)) = crate::payout_guard::pending(&dir, &lane) else {
        if dir.join(format!("{lane}.pending")).exists() { return Ok(json!({ "state": "unknown" })); }
        return Ok(json!({ "state": "unsent" }));
    };
    // 기록 = ref\n["btcpay", 주소, 값, txid]
    let intent = bytes.splitn(2, |b| *b == b'\n').nth(1).unwrap_or_default().to_vec();
    let Some(txid) = serde_json::from_slice::<Value>(&intent).ok().and_then(|v| v[3].as_str().map(str::to_string)).filter(|t| hex64(t)) else { return Ok(json!({ "state": "unknown" })) };
    let n = net();
    let settle = |t: Option<&str>| crate::payout_guard::settle_pending(&dir, &lane, &pay_ref, &intent, t);
    Ok(match seen_by(&txid, n).await {
        Some(k) if k > 0 => { settle(Some(&txid)).map_err(|_| SEND_UNSURE.to_string())?; let _ = std::fs::remove_file(dir.join(format!("{lane}.inputs"))); json!({ "state": "sent", "txid": txid }) }
        Some(_) if age.as_secs() > UNSENT_AFTER_SECS => { settle(None).map_err(|_| SEND_UNSURE.to_string())?; json!({ "state": "unsent" }) }
        _ => json!({ "state": "unknown", "txid": txid }),
    })
}
/// 두 조회 서버가 모두 이만큼 넘게 「없다」고 하면 안 나간 것으로 본다.
const UNSENT_AFTER_SECS: u64 = 3600;

// ── 저장(공개 값만) ─────────────────────────────────────────────────

fn account_file() -> std::path::PathBuf { crate::paths::app_dir().join("btc-account.json") }
fn saved() -> Option<Value> {
    let v: Value = serde_json::from_str(&std::fs::read_to_string(account_file()).ok()?).ok()?;
    (v["net"] == net().name() && v["xpub"].as_str().is_some()).then_some(v)
}

/// 화면이 처음 부른다: 망 · 규칙 · 저장해 둔 xpub(이 지갑 것인지 확인된 경우만).
#[tauri::command]
pub async fn btc_status() -> Result<Value, String> {
    let n = net();
    let base = json!({ "net": n.name(), "hrp": n.hrp(), "limitSats": LIMIT_SATS.to_string(), "dustSats": DUST_SATS.to_string(),
        "maxFeeSats": MAX_FEE_SATS.to_string(), "maxFeeRate": MAX_FEE_RATE, "payOperator": operator_address(n) });
    let Some(v) = saved() else { return Ok(json!({ "account": null, "rules": base })) };
    // 저장할 때 적은 「이 지갑의 RVN 첫 주소」를 노드가 지금도 내 것이라 하는가(다른 12단어로 바꿨으면 숨긴다).
    let owner = v["owner"].as_str().unwrap_or("");
    let mine = match crate::sales_account::owner_check(&NativeRpc, owner).await {
        Ok(()) => Value::Bool(true),
        Err(e) if e == crate::sales_account::OTHER_WALLET => Value::Bool(false),
        Err(_) => Value::Null,
    };
    if mine == Value::Bool(false) { return Ok(json!({ "account": null, "other": true, "rules": base })); }
    Ok(json!({ "account": { "xpub": v["xpub"], "checked": mine }, "rules": base }))
}

/// 지갑 비밀번호 재인증 → BTC 계정 xpub(공개) → 저장 → 바로 잠금.
#[tauri::command]
pub async fn btc_account_reveal(passphrase: String) -> Result<Value, String> {
    let passphrase = Text(passphrase);
    let n = net();
    let got = with_seed(&NativeRpc, passphrase, |seed| {
        let owner = crate::words::address_at(seed, 0, 0, 0x3c)?;
        Some((account_xpub(seed, n)?, owner))
    }).await.map_err(|_| AUTH_ERROR.to_string())?;
    let file = json!({ "net": n.name(), "xpub": got.0, "owner": got.1, "path": format!("m/84'/{}'/0'", n.coin()) });
    let path = account_file();
    if let Some(dir) = path.parent() { let _ = std::fs::create_dir_all(dir); }
    std::fs::write(&path, serde_json::to_vec_pretty(&file).unwrap_or_default()).map_err(|_| "비트코인 지갑 정보를 저장하지 못했어요.".to_string())?;
    Ok(json!({ "xpub": got.0 }))
}

// ── 공개 Esplora 두 곳 ──────────────────────────────────────────────

pub(crate) fn hex64(s: &str) -> bool { s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()) }
/// 허용 경로만. 주소는 이 망의 주소여야 한다.
pub fn path_ok(path: &str, net: Net) -> bool {
    let parts: Vec<&str> = path.split('/').collect();
    match parts.as_slice() {
        ["", "fee-estimates"] | ["", "blocks", "tip", "height"] => true,
        ["", "address", a] | ["", "address", a, "utxo"] | ["", "address", a, "txs"] => script_for(a, net).is_some(),
        ["", "tx", t, "status"] => hex64(t),
        _ => false,
    }
}

/// 공개 장부 읽기(GET). host 0 = mempool.space, 1 = blockstream.info.
#[tauri::command]
pub async fn btc_http(host: u8, path: String) -> Result<String, String> {
    let n = net();
    let base = *n.hosts().get(host as usize).ok_or(NET_ERROR)?;
    if !path_ok(&path, n) { return Err(NET_ERROR.into()); }
    let c = client()?;
    let r = c.get(format!("{base}{path}")).send().await.map_err(|_| NET_ERROR)?;
    if !r.status().is_success() { return Err(NET_ERROR.into()); }
    read_capped(r).await
}
pub(crate) fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder().timeout(std::time::Duration::from_secs(15)).user_agent("RavenVault").build().map_err(|_| NET_ERROR.to_string())
}
pub(crate) async fn read_capped(r: reqwest::Response) -> Result<String, String> {
    let b = r.bytes().await.map_err(|_| NET_ERROR)?;
    if b.len() > 4_000_000 { return Err(NET_ERROR.into()); }
    String::from_utf8(b.to_vec()).map_err(|_| NET_ERROR.into())
}
/// 한 곳의 답(장부에 올리기 POST /tx).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HostAnswer {
    /// 2xx — 돌려준 거래 번호.
    Took(String),
    /// 400 「이미 안다·이미 블록에 있다」 — 올라간 것이다(그래도 GET /tx 로 한 번 더 본다).
    Known,
    /// 400 — 노드가 이 거래를 받지 않는다고 분명히 답했다(수수료 모자람·규칙 위반 등).
    Refused,
    /// 그 밖 전부: 닿지 못함 · 5xx · 429 · 다른 상태 · 「입력이 이미 쓰였다·충돌」(앞서 보낸 내 거래일 수 있다).
    Unsure,
}
/// HTTP 상태 + 본문 → 한 곳의 답.
pub fn host_answer(status: u16, body: &str) -> HostAnswer {
    if (200..300).contains(&status) { return HostAnswer::Took(body.trim().to_string()); }
    if status != 400 { return HostAnswer::Unsure; }
    let b = body.to_ascii_lowercase();
    if ["already in block chain", "already known", "txn-already-in-mempool", "txn-already-known", "\"code\":-27"].iter().any(|k| b.contains(k)) { return HostAnswer::Known; }
    if ["missingorspent", "missing inputs", "conflict", "\"code\":-25"].iter().any(|k| b.contains(k)) { return HostAnswer::Unsure; }
    HostAnswer::Refused
}
/// 두 곳의 답을 합친 것.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Cast { Sent(usize), Known, Rejected, Unsure }
/// 받았다(한 곳이라도 같은 번호) · 이미 안다 · **두 곳 모두 분명한 거절**일 때만 거절 · 나머지는 모름(다시 보내지 않는다).
pub fn classify(results: &[HostAnswer], txid: &str) -> Cast {
    let took = results.iter().filter(|r| matches!(r, HostAnswer::Took(t) if t == txid)).count();
    if took > 0 { return Cast::Sent(took); }
    if results.iter().any(|r| matches!(r, HostAnswer::Known)) { return Cast::Known; }
    if !results.is_empty() && results.iter().all(|r| matches!(r, HostAnswer::Refused)) { return Cast::Rejected; }
    Cast::Unsure
}
/// 두 곳에 올린다. 「이미 안다」면 GET /tx/{txid}/status 로 한 곳이라도 보는지 확인한다.
pub(crate) async fn broadcast(hex: &str, txid: &str, n: Net) -> Cast {
    let Ok(c) = client() else { return Cast::Rejected };
    let sends = n.hosts().map(|base| {
        let c = c.clone(); let body = hex.to_string();
        async move {
            let Ok(r) = c.post(format!("{base}/tx")).header("content-type", "text/plain").body(body).send().await else { return HostAnswer::Unsure };
            let status = r.status().as_u16();
            let text = read_capped(r).await.unwrap_or_default();
            host_answer(status, &text)
        }
    });
    let results: Vec<HostAnswer> = futures_util::future::join_all(sends).await;
    match classify(&results, txid) {
        Cast::Known => match seen_by(txid, n).await { Some(k) if k > 0 => Cast::Sent(k), _ => Cast::Unsure },
        other => other,
    }
}
/// 몇 곳이 이 거래를 아나(GET /tx/{txid}/status 200). 둘 다 「없다」(404)면 Some(0) · 하나라도 못 읽으면 None.
async fn seen_by(txid: &str, n: Net) -> Option<usize> {
    let c = client().ok()?;
    let looks = n.hosts().map(|base| {
        let c = c.clone(); let url = format!("{base}/tx/{txid}/status");
        async move {
            match c.get(url).send().await {
                Ok(r) if r.status().is_success() => Some(true),
                Ok(r) if r.status().as_u16() == 404 => Some(false),
                _ => None,
            }
        }
    });
    let got: Vec<Option<bool>> = futures_util::future::join_all(looks).await;
    let seen = got.iter().filter(|g| **g == Some(true)).count();
    if seen > 0 { return Some(seen); }
    got.iter().all(|g| g.is_some()).then_some(0)
}
/// 화면이 알아보는 표지(번역 전 앞머리). 지갑 보내기(btc_send)와 결제 QR(btc_pay_order) 둘 다.
pub const BTC_UNSURE: &str = "BTC_UNSURE: ";
pub const BTC_REJECTED: &str = "BTC_REJECTED: ";
fn cast_error(c: &Cast) -> String {
    match c { Cast::Rejected => format!("{BTC_REJECTED}{SEND_FAIL}"), _ => format!("{BTC_UNSURE}{SEND_UNSURE}") }
}

/// 보내기. 화면은 이 부름 전에 결제 확인 시트를 지나야 한다(src/btc-wallet.ts).
#[tauri::command]
pub async fn btc_send(passphrase: String, plan: Plan) -> Result<Value, String> {
    let passphrase = Text(passphrase);
    let Ok(_one) = SEND.try_lock() else { return Err(BUSY.into()) };
    let epoch = crate::app_lock::unlocked_epoch().ok_or(APP_LOCKED)?;
    let n = net();
    // 씨앗 없이 먼저 볼 수 있는 것은 암호를 묻기 전에 본다(거스름 스크립트 자리는 가짜로 채워 모양만).
    let shape = plan.change.as_ref().map(|_| { let mut s = vec![0x00, 0x14]; s.extend([0u8; 20]); s });
    check_plan(&plan, n, shape)?;
    let signed = with_seed(&NativeRpc, passphrase, |seed| Some(sign_with_seed(seed, &plan, n))).await.map_err(|_| AUTH_ERROR.to_string())?;
    let (hex, txid, amount, fee) = signed.map_err(|e| e.to_string())?;
    // 서명한 거래는 아직 이 컴퓨터 안에만 있다. 그사이 앱이 잠겼으면 버린다.
    if !crate::app_lock::still_unlocked(epoch) { return Err(APP_LOCKED.into()); }
    let accepted = match broadcast(&hex, &txid, n).await { Cast::Sent(k) => k, other => return Err(cast_error(&other)) };
    Ok(json!({ "txid": txid, "amountSats": amount.to_string(), "feeSats": fee.to_string(), "accepted": accepted }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seed_of(words: &str) -> [u8; 64] { crate::identity::seed_from_words(words, "").unwrap() }
    const ABANDON: &str = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

    /// BIP84 공식 시험값(github.com/bitcoin/bips bip-0084).
    #[test]
    fn bip84_official_vectors() {
        let seed = seed_of(ABANDON);
        // zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs
        // 를 xpub 판(0488b21e)으로 바꾼 것과 같아야 한다(판 4바이트만 다르다).
        let zpub = base58_decode("zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs").unwrap();
        let ours = base58_decode(&account_xpub(&seed, Net::Main).unwrap()).unwrap();
        assert_eq!(ours[..4], [0x04, 0x88, 0xb2, 0x1e]);
        assert_eq!(ours[4..78], zpub[4..78], "깊이·지문·자리·체인코드·공개키");
        let addr = |c, i| p2wpkh_address(&pubkey_of(&crate::identity::derive(&seed, &key_path(Net::Main, c, i)).unwrap()).unwrap(), Net::Main);
        assert_eq!(addr(0, 0), "bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu");
        assert_eq!(addr(0, 1), "bc1qnjg0jd8228aq7egyzacy8cys3knf9xvrerkf9g");
        assert_eq!(addr(1, 0), "bc1q8c6fshw2dlwun7ekn9qwf37cu2rn755upcp6el");
        assert_eq!(hex::encode(pubkey_of(&crate::identity::derive(&seed, "m/84'/0'/0'/0/0").unwrap()).unwrap()),
            "0330d54fd0dd420a6e5f8d3624f5f3482cae350f79d5f0753bf5beef9c2d91af3c");
    }

    /// BIP173 · BIP350 시험값 + 망·체크섬·대소문자.
    #[test]
    fn address_rules() {
        let m = Net::Main;
        assert!(script_for("BC1QW508D6QEJXTDG4Y5R3ZARVARY0C5XW7KV8F3T4", m).is_some());
        assert_eq!(hex::encode(script_for("bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4", m).unwrap()), "0014751e76e8199196d454941c45d1b3a323f1433bd6");
        assert_eq!(hex::encode(script_for("bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0", m).unwrap()),
            "512079be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798");
        assert!(script_for("bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t5", m).is_none(), "체크섬");
        assert!(script_for("bc1qw508d6qejxtdg4y5r3zArvary0c5xw7kv8f3t4", m).is_none(), "대소문자 섞임");
        assert!(script_for("tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx", m).is_none(), "시험넷 주소");
        assert!(script_for("tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx", Net::Test).is_some());
        // 판 1 을 bech32(옛 체크섬)로 쓴 것은 거절(BIP350).
        assert!(script_for("bc1pw508d6qejxtdg4y5r3zarvary0c5xw7kw508d6qejxtdg4y5r3zarvary0c5xw7k7grplx", m).is_none());
        assert_eq!(hex::encode(script_for("1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2", m).unwrap()), "76a91477bff20c60e522dfaa3350c39b030a5d004e839a88ac");
        assert_eq!(hex::encode(script_for("3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy", m).unwrap()), "a914b472a266d0bd89c13706a4132ccfb16f7c3b9fcb87");
        assert!(script_for("1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN3", m).is_none());
        assert!(script_for("RXissueAssetXXXXXXXXXXXXXXXXXhhZGt", m).is_none(), "RVN 주소");
        assert!(script_for("", m).is_none());
    }

    /// BIP143 공식 예(Native P2WPKH): 서명 해시가 한 바이트까지 같고, 서명이 그 해시에 대해 맞다.
    #[test]
    fn bip143_native_p2wpkh_vector() {
        let t = |s: &str| { let mut b: [u8; 32] = hex::decode(s).unwrap().try_into().unwrap(); b.reverse(); b };
        let tx = Tx {
            version: 1,
            inputs: vec![
                TxIn { txid: t("9f96ade4b41d5433f4eda31e1738ec2b36f6e7d1420d94a6af99801a88f7f7ff"), vout: 0, sequence: 0xffffffee },
                TxIn { txid: t("8ac60eb9575db5b2d987e29f301b5b819ea83a5c6579d282d189cc04b8e151ef"), vout: 1, sequence: 0xffffffff },
            ],
            outputs: vec![
                TxOut { value: 112340000, script: hex::decode("76a9148280b37df378db99f66f85c95a783a76ac7a6d5988ac").unwrap() },
                TxOut { value: 223450000, script: hex::decode("76a9143bde42dbee7e4dbe6a21b2d50ce2f0167faa815988ac").unwrap() },
            ],
            locktime: 0x11,
        };
        assert_eq!(hex::encode(serialize(&tx, None)), "0100000002fff7f7881a8099afa6940d42d1e7f6362bec38171ea3edf433541db4e4ad969f0000000000eeffffffef51e1b804cc89d182d279655c3aa89e815b1b309fe287d9b2b55d57b90ec68a0100000000ffffffff02202cb206000000001976a9148280b37df378db99f66f85c95a783a76ac7a6d5988ac9093510d000000001976a9143bde42dbee7e4dbe6a21b2d50ce2f0167faa815988ac11000000");
        let key: [u8; 32] = hex::decode("619c335025c7f4012e556c2a58b2506e30b8511b53ade95ea316fd8c3286feb9").unwrap().try_into().unwrap();
        let pk = pubkey_of(&key).unwrap();
        assert_eq!(hex::encode(pk), "025476c2e83188368da1ff3e292e7acafcdb3566bb0ad253f62fc70f07aeee6357");
        let h = sighash_p2wpkh(&tx, 1, &hash160(&pk), 600_000_000);
        assert_eq!(hex::encode(h), "c37af31116d1b27caf68aae9e3ac82f1477929014d5b917657d0eb49478cb670");
        let secp = secp256k1::Secp256k1::new();
        let sig = secp.sign_ecdsa(&secp256k1::Message::from_digest(h), &secp256k1::SecretKey::from_byte_array(&key).unwrap());
        // RFC6979 결정적 서명 — BIP143 문서의 서명과 같다.
        assert_eq!(hex::encode(sig.serialize_der()), "304402203609e17b84f6a7d30c80bfa610b5b4542f32a8a0d5447a12fb1366d7f01cc44a0220573a954c4518331561406f90300e8f3358f51928d43c212a8caed02de67eebee");
    }

    fn plan_for(seed: &[u8; 64], amount: u64, change: Option<(u32, u64)>, fee: u64, inputs: &[(u32, u32, u64)]) -> Plan {
        Plan {
            inputs: inputs.iter().enumerate().map(|(n, (c, i, v))| PlanInput {
                txid: format!("{:02x}", n + 1).repeat(32), vout: n as u32, value_sats: v.to_string(), chain: *c, index: *i,
                address: p2wpkh_address(&pubkey_of(&crate::identity::derive(seed, &key_path(Net::Main, *c, *i)).unwrap()).unwrap(), Net::Main),
            }).collect(),
            to: "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4".into(),
            amount_sats: amount.to_string(),
            change: change.map(|(index, v)| PlanChange { index, value_sats: v.to_string() }),
            fee_sats: fee.to_string(),
        }
    }

    /// 서명한 거래를 다시 풀어 서명이 각 입력의 BIP143 해시에 맞는지, 출력이 계획 그대로인지 본다.
    /// 그리고 같은 거래를 `scripts/fixtures/btc-signed-vector.json` 과 대조한다 — 그 파일은
    /// 화면 쪽 독립 구현(@noble/curves, scripts/btc-wallet.test.mjs)이 따로 검증한다.
    #[test]
    fn signs_valid_segwit_tx_and_matches_cross_fixture() {
        let seed = seed_of(ABANDON);
        let plan = plan_for(&seed, 50_000, Some((0, 59_000)), 1_000, &[(0, 0, 60_000), (1, 0, 50_000)]);
        let (hex_tx, txid, amount, fee) = sign_with_seed(&seed, &plan, Net::Main).unwrap();
        assert_eq!((amount, fee), (50_000, 1_000));
        let raw = hex::decode(&hex_tx).unwrap();
        assert_eq!(&raw[4..6], &[0x00, 0x01], "세그윗 표시");
        // 출력: 받는 곳 → 거스름(내 1/0 주소)
        let checked = check_plan(&plan, Net::Main, Some({ let mut s = vec![0, 0x14]; s.extend(hash160(&pubkey_of(&crate::identity::derive(&seed, "m/84'/0'/0'/1/0").unwrap()).unwrap())); s })).unwrap();
        assert_eq!(checked.tx.outputs[1].value, 59_000);
        assert!(checked.tx.inputs.iter().all(|i| i.sequence == SEQ_RBF), "RBF");
        // 서명 검증
        let secp = secp256k1::Secp256k1::verification_only();
        let mut pos = 4 + 2;
        // 증인 묶음은 마지막 locktime 앞에 있다 — 거래를 다시 만들어 증인을 꺼낸다.
        let no_wit = serialize(&checked.tx, None);
        pos += no_wit.len() - 8; // 판(4)·locktime(4) 뺀 몸통 길이만큼
        for i in 0..2 {
            assert_eq!(raw[pos], 2); pos += 1;
            let sl = raw[pos] as usize; pos += 1;
            let sig = &raw[pos..pos + sl]; pos += sl;
            assert_eq!(raw[pos], 33); pos += 1;
            let pk = &raw[pos..pos + 33]; pos += 33;
            assert_eq!(*sig.last().unwrap(), 1, "SIGHASH_ALL");
            let pk_arr: [u8; 33] = pk.try_into().unwrap();
            let h = sighash_p2wpkh(&checked.tx, i, &hash160(&pk_arr), checked.amounts[i]);
            let s = secp256k1::ecdsa::Signature::from_der(&sig[..sig.len() - 1]).unwrap();
            assert!(secp.verify_ecdsa(&secp256k1::Message::from_digest(h), &s, &secp256k1::PublicKey::from_slice(pk).unwrap()).is_ok());
        }
        assert_eq!(pos, raw.len() - 4);
        let fixture: Value = serde_json::from_str(include_str!("../../scripts/fixtures/btc-signed-vector.json")).unwrap();
        if std::env::var("BTC_WRITE_FIXTURE").as_deref() == Ok("1") {
            println!("{}", json!({ "hex": hex_tx, "txid": txid }));
        }
        assert_eq!(fixture["hex"].as_str(), Some(hex_tx.as_str()), "화면 쪽 검증 파일과 같아야 한다(BTC_WRITE_FIXTURE=1 로 출력)");
        assert_eq!(fixture["txid"].as_str(), Some(txid.as_str()));
    }

    #[test]
    fn plan_guards() {
        let seed = seed_of(ABANDON);
        let ok = |p: &Plan| sign_with_seed(&seed, p, Net::Main);
        // 한도 바로 위 · 먼지 · 합계 어긋남 · 수수료 상한 · 너무 낮은 수수료
        assert!(ok(&plan_for(&seed, LIMIT_SATS, None, 1_000, &[(0, 0, LIMIT_SATS + 1_000)])).is_ok(), "한도 딱 맞음");
        assert_eq!(ok(&plan_for(&seed, LIMIT_SATS + 1, None, 1_000, &[(0, 0, LIMIT_SATS + 1_001)])).unwrap_err(), PLAN_ERROR, "한도 초과");
        assert_eq!(ok(&plan_for(&seed, 545, None, 1_000, &[(0, 0, 1_545)])).unwrap_err(), PLAN_ERROR, "먼지");
        assert_eq!(ok(&plan_for(&seed, 50_000, Some((0, 100)), 1_000, &[(0, 0, 51_100)])).unwrap_err(), PLAN_ERROR, "먼지 거스름");
        assert_eq!(ok(&plan_for(&seed, 50_000, None, 1_000, &[(0, 0, 51_001)])).unwrap_err(), PLAN_ERROR, "합계");
        assert_eq!(ok(&plan_for(&seed, 50_000, None, MAX_FEE_SATS + 1, &[(0, 0, 50_000 + MAX_FEE_SATS + 1)])).unwrap_err(), PLAN_ERROR, "수수료 상한");
        assert_eq!(ok(&plan_for(&seed, 50_000, None, 50, &[(0, 0, 50_050)])).unwrap_err(), PLAN_ERROR, "1 sat/vB 아래");
        // 남의 주소를 내 입력이라고 넣으면 서명하지 않는다.
        let mut p = plan_for(&seed, 50_000, None, 1_000, &[(0, 0, 51_000)]);
        p.inputs[0].address = "bc1qnjg0jd8228aq7egyzacy8cys3knf9xvrerkf9g".into();
        assert_eq!(ok(&p).unwrap_err(), KEY_MISMATCH);
        // 같은 동전 두 번 · 시험넷 받는 곳
        let mut p = plan_for(&seed, 50_000, None, 1_000, &[(0, 0, 30_000), (0, 0, 21_000)]);
        p.inputs[1].txid = p.inputs[0].txid.clone(); p.inputs[1].vout = p.inputs[0].vout;
        assert_eq!(ok(&p).unwrap_err(), PLAN_ERROR);
        let mut p = plan_for(&seed, 50_000, None, 1_000, &[(0, 0, 51_000)]);
        p.to = "tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx".into();
        assert_eq!(ok(&p).unwrap_err(), PLAN_ERROR);
        // 모르는 칸은 받지 않는다.
        assert!(serde_json::from_value::<Plan>(json!({"inputs":[],"to":"x","amountSats":"1","change":null,"feeSats":"1","extra":1})).is_err());
    }

    // ── 결제 QR(물건·서비스) ──
    const OP: &str = "bc1qnjg0jd8228aq7egyzacy8cys3knf9xvrerkf9g"; // 시험용 운영자 주소(abandon 0/1 — 공개 벡터, 실제 돈 아님)
    const SELLER: &str = "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4";
    fn order(price: u64) -> PayOrder { PayOrder { pay_to: SELLER.into(), price_sats: price.to_string(), asset: None } }
    fn pay_plan(seed: &[u8; 64], inputs: &[(u32, u32, u64)], change: Option<(u32, u64)>, fee: u64, rate: u64) -> PayPlan {
        let p = plan_for(seed, 1_000, None, 0, inputs);
        PayPlan { inputs: p.inputs, change: change.map(|(index, v)| PlanChange { index, value_sats: v.to_string() }), fee_sats: fee.to_string(), fee_rate: rate }
    }
    /// 계획 짜기(화면 core/market/btc-pay.ts planBtcOrderPayment 와 같은 식) — 시험 안에서만.
    fn plan_like_ui(seed: &[u8; 64], price: u64, coin: u64, rate: u64) -> PayPlan {
        let (_, fee_out) = fee_split(price);
        let mut lens = vec![22usize]; if fee_out > 0 { lens.push(22); }
        let mut with = lens.clone(); with.push(22);
        let fee_c = estimate_vbytes(1, &with) * rate;
        if coin >= price + fee_c + DUST_SATS { return pay_plan(seed, &[(0, 0, coin)], Some((0, coin - price - fee_c)), fee_c, rate); }
        pay_plan(seed, &[(0, 0, coin)], None, coin - price, rate)
    }

    #[test]
    fn fee_split_and_dust() {
        assert_eq!(fee_split(100_000), (99_000, 1_000), "1% = 1,000 sat");
        assert_eq!(fee_split(54_600), (54_054, 546), "546 딱 — 받는다");
        assert_eq!(fee_split(54_599), (54_599, 0), "545 → 면제(출력 없음 · 판매자가 다 받는다)");
        assert_eq!(fee_split(1_000), (1_000, 0));
        assert_eq!(dust_for(&script_for(SELLER, Net::Main).unwrap()), 294);
        assert_eq!(dust_for(&script_for("1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2", Net::Main).unwrap()), 546);
    }

    #[test]
    fn order_refuses_without_operator_token_and_over_limit() {
        let seed = seed_of(ABANDON);
        let p = plan_like_ui(&seed, 50_000, 80_000, 2);
        // 출시판 상수 = 대표가 정한 메인넷 P2WPKH. 시험넷에서는 주소가 아니다.
        assert_eq!(operator_address(Net::Main).as_deref(), Some("bc1qqsc58exv8mghyytn74y06393ycvhgnr6x9q27h"));
        assert_eq!(operator_address(Net::Test), None, "메인넷 주소는 시험넷 운영자 주소가 아니다");
        // 운영자 주소 없음·틀림(주입) → 서명하지 않는다.
        assert_eq!(sign_order_with_seed(&seed, &order(50_000), &p, Net::Main, None).unwrap_err(), NO_OPERATOR);
        assert_eq!(sign_order_with_seed(&seed, &order(50_000), &p, Net::Main, Some("TODO-OWNER-SETS-BC1Q-FEE-ADDRESS")).unwrap_err(), NO_OPERATOR);
        assert_eq!(sign_order_with_seed(&seed, &order(50_000), &p, Net::Test, Some(PLATFORM_BTC_ADDRESS)).unwrap_err(), NO_OPERATOR, "넷이 다르면 없음");
        assert_eq!(sign_order_with_seed(&seed, &order(50_000), &p, Net::Main, Some("bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0")).unwrap_err(), NO_OPERATOR, "P2WPKH 만");
        let mut tok = order(50_000); tok.asset = Some("PLAYX#A1".into());
        assert_eq!(check_order(&tok, &p, Net::Main, Some(OP), None).unwrap_err(), TOKEN_ORDER, "토큰 주문은 BTC 로 받지 않는다");
        let big = plan_like_ui(&seed, LIMIT_SATS + 1, 200_000, 2);
        assert_eq!(check_order(&order(LIMIT_SATS + 1), &big, Net::Main, Some(OP), None).unwrap_err(), OVER_LIMIT);
        let mut same = order(50_000); same.pay_to = OP.into();
        assert_eq!(check_order(&same, &p, Net::Main, Some(OP), None).unwrap_err(), SELLER_BAD);
        let tiny = plan_like_ui(&seed, 293, 10_000, 2);
        assert_eq!(check_order(&order(293), &tiny, Net::Main, Some(OP), None).unwrap_err(), SELLER_DUST);
    }

    #[test]
    fn order_outputs_seller_operator_change_and_waived() {
        let seed = seed_of(ABANDON);
        let chg = { let mut s = vec![0, 0x14]; s.extend(hash160(&pubkey_of(&crate::identity::derive(&seed, "m/84'/0'/0'/1/0").unwrap()).unwrap())); s };
        // 1% ≥ 546 → [판매자 99,000 · 운영자 1,000 · 거스름]
        let p = plan_like_ui(&seed, 100_000, 150_000, 3);
        let c = check_order(&order(100_000), &p, Net::Main, Some(OP), Some(chg.clone())).unwrap();
        assert_eq!(c.tx.outputs.iter().map(|o| o.value).collect::<Vec<_>>()[..2], [99_000, 1_000]);
        assert_eq!(c.tx.outputs[1].script, script_for(OP, Net::Main).unwrap());
        assert_eq!(c.tx.outputs[2].script, chg, "거스름은 내 1/0");
        assert!(c.tx.inputs.iter().all(|i| i.sequence == SEQ_RBF));
        let (_hex, _txid, seller, fee_out, _) = sign_order_with_seed(&seed, &order(100_000), &p, Net::Main, Some(OP)).unwrap();
        assert_eq!((seller, fee_out), (99_000, 1_000));
        // 1% < 546 → 운영자 출력 없음(면제)
        let p = plan_like_ui(&seed, 40_000, 80_000, 3);
        let c = check_order(&order(40_000), &p, Net::Main, Some(OP), Some(chg.clone())).unwrap();
        assert_eq!(c.tx.outputs.len(), 2);
        assert_eq!(c.tx.outputs[0].value, 40_000);
        assert!(c.tx.outputs.iter().all(|o| o.script != script_for(OP, Net::Main).unwrap()), "면제면 운영자 출력이 없다");
    }

    #[test]
    fn order_fee_tolerance_comes_from_absorbed_dust_1_to_100_sat_vb() {
        let seed = seed_of(ABANDON);
        let price = 60_000u64;
        for rate in 1..=100u64 {
            // 거스름 있음: 정확히 크기×율. 한 사토시라도 많거나 적으면 거절.
            let p = plan_like_ui(&seed, price, 2_000_000, rate);
            assert!(p.change.is_some());
            assert!(check_order(&order(price), &p, Net::Main, Some(OP), Some(vec![0; 22]).map(|mut s| { s[1] = 0x14; s })).is_ok(), "rate {rate}");
            let fee = sats(&p.fee_sats).unwrap();
            let c = sats(&p.change.as_ref().unwrap().value_sats).unwrap();
            let mut more = p.clone(); more.fee_sats = (fee + 1).to_string(); more.change = Some(PlanChange { index: 0, value_sats: (c - 1).to_string() });
            assert!(check_order(&order(price), &more, Net::Main, Some(OP), Some({ let mut s = vec![0; 22]; s[1] = 0x14; s })).is_err(), "rate {rate} +1");
            // 거스름 없음: 흡수한 잔돈이 (거스름 출력 몫 + 545) 까지만.
            let (_, fee_out) = fee_split(price);
            let mut lens = vec![22usize]; if fee_out > 0 { lens.push(22); }
            let base = estimate_vbytes(1, &lens) * rate;
            let mut with = lens.clone(); with.push(22);
            let ceiling = estimate_vbytes(1, &with) * rate + DUST_SATS - 1;
            for (coin, ok) in [(price + base, true), (price + ceiling, true), (price + ceiling + 1, false), (price + base - 1, false)] {
                let p = pay_plan(&seed, &[(0, 0, coin)], None, coin - price, rate);
                assert_eq!(check_order(&order(price), &p, Net::Main, Some(OP), None).is_ok(), ok, "rate {rate} coin {coin}");
            }
        }
    }

    #[test]
    fn order_plan_shape_is_strict() {
        let seed = seed_of(ABANDON);
        let p = plan_like_ui(&seed, 50_000, 80_000, 2);
        assert!(serde_json::from_value::<PayPlan>(json!({"inputs":[],"change":null,"feeSats":"1","feeRate":1,"outputs":[]})).is_err(), "화면이 출력을 넘길 수 없다");
        assert!(serde_json::from_value::<PayOrder>(json!({"payTo":SELLER,"priceSats":"1","sellerSats":"1"})).is_err());
        // 남의 주소를 내 입력이라고 넣으면 서명하지 않는다.
        let mut bad = p.clone(); bad.inputs[0].address = SELLER.into();
        assert_eq!(sign_order_with_seed(&seed, &order(50_000), &bad, Net::Main, Some(OP)).unwrap_err(), KEY_MISMATCH);
        // 수수료율 0·상한 초과
        let mut r0 = p.clone(); r0.fee_rate = 0;
        assert!(check_order(&order(50_000), &r0, Net::Main, Some(OP), p.change.as_ref().map(|_| vec![0, 0x14, 0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0])).is_err());
    }

    #[test]
    fn only_listed_paths_leave() {
        let m = Net::Main;
        for p in ["/fee-estimates", "/blocks/tip/height", "/address/bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu", "/address/bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu/utxo",
            "/address/bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu/txs", &format!("/tx/{}/status", "a".repeat(64))] {
            assert!(path_ok(p, m), "{p}");
        }
        for p in ["/tx", "/address/RXissueAssetXXXXXXXXXXXXXXXXXhhZGt", "/address/bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu/../../x", "fee-estimates",
            "/address/bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu/txs/chain", "//evil.example/x", "/v1/fees/recommended"] {
            assert!(!path_ok(p, m), "{p}");
        }
        assert_eq!(net(), Net::Main, "시험 환경 기본은 메인넷");
    }

    #[test]
    fn broadcast_rejection_vs_unsure() {
        use HostAnswer::*;
        let t = "ab".repeat(32);
        assert_eq!(classify(&[Took(t.clone()), Unsure], &t), Cast::Sent(1));
        assert_eq!(classify(&[Took(t.clone()), Took(t.clone())], &t), Cast::Sent(2));
        // 두 곳 모두 분명한 400 거절일 때만 「돈이 나가지 않았다」(잠금을 푼다).
        assert_eq!(classify(&[Refused, Refused], &t), Cast::Rejected);
        // 서버 일시 장애(5xx·429)·닿지 못함·다른 번호·충돌은 모름(다시 보내지 않는다).
        for pair in [[Refused, Unsure], [Unsure, Unsure], [Took("cd".repeat(32)), Refused]] {
            assert_eq!(classify(&pair, &t), Cast::Unsure, "{pair:?}");
        }
        // 이미 안다 → 올라간 것(GET /tx 로 다시 본다).
        assert_eq!(classify(&[Known, Refused], &t), Cast::Known);
        // 상태 · 본문 → 한 곳의 답.
        assert_eq!(host_answer(200, &format!("{t}\n")), Took(t.clone()));
        for s in [500, 502, 503, 504, 429, 403, 404] { assert_eq!(host_answer(s, "sendrawtransaction RPC error"), Unsure, "{s}"); }
        assert_eq!(host_answer(400, r#"sendrawtransaction RPC error: {"code":-26,"message":"min relay fee not met"}"#), Refused);
        assert_eq!(host_answer(400, r#"sendrawtransaction RPC error: {"code":-27,"message":"Transaction already in block chain"}"#), Known);
        assert_eq!(host_answer(400, r#"sendrawtransaction RPC error: {"code":-26,"message":"txn-already-known"}"#), Known);
        assert_eq!(host_answer(400, r#"sendrawtransaction RPC error: {"code":-25,"message":"bad-txns-inputs-missingorspent"}"#), Unsure);
        assert_eq!(host_answer(400, r#"sendrawtransaction RPC error: {"code":-26,"message":"txn-mempool-conflict"}"#), Unsure);
        // 화면에 영어 원문을 올리지 않는다 · 표지가 붙는다.
        assert_eq!(cast_error(&Cast::Rejected), format!("{BTC_REJECTED}{SEND_FAIL}"));
        assert_eq!(cast_error(&Cast::Unsure), format!("{BTC_UNSURE}{SEND_UNSURE}"));
        assert!(pay_ref_ok("0123456789abcdef") && !pay_ref_ok("0123456789ABCDEF") && !pay_ref_ok("../x"));
        // 「안 나감」 뒤 다시 내기: 앞 서명과 조각을 같이 쓰면 그대로(충돌), 아니면 장부에서 앞 조각이 다른 거래로 쓰였는지 본다.
        let a = format!("{}:0", "aa".repeat(32)); let b = format!("{}:1", "bb".repeat(32)); let c = format!("{}:2", "cc".repeat(32));
        assert_eq!(repay_needs_chain_check(&[a.clone(), b.clone()], &[b.to_uppercase().replace(":1", ":1"), c.clone()]), None, "같은 조각 하나 → 허용");
        assert_eq!(repay_needs_chain_check(&[a.clone()], std::slice::from_ref(&c)), Some(vec![a.clone()]), "겹치지 않음 → 장부 확인");
        assert_eq!(repay_needs_chain_check(&[], std::slice::from_ref(&c)), None);
        let old = "dd".repeat(32);
        assert!(outspend_kills(&json!({"spent": true, "txid": "ee".repeat(32), "vin": 0, "status": {"confirmed": true}}), &old), "다른 거래가 블록에서 썼다 → 앞 서명은 죽었다 → 허용");
        assert!(!outspend_kills(&json!({"spent": true, "txid": "ee".repeat(32), "vin": 0, "status": {"confirmed": false}}), &old), "대기열에서 쓰인 것은 아직 바뀔 수 있다 → 막는다");
        assert!(!outspend_kills(&json!({"spent": true, "txid": old.clone()}), &old), "앞 서명 자신이 썼다 → 살아 있다 → 막는다");
        assert!(!outspend_kills(&json!({"spent": false}), &old), "아직 안 쓰였다 → 막는다");
        assert!(!outspend_kills(&json!({}), &old));
        let rec = OldSign { txid: old.clone(), inputs: vec![a.clone()] };
        // 예전 모양(하나) · 지금 모양(목록) 둘 다 읽는다 · 망가지면 None.
        assert_eq!(parse_old_signs(&serde_json::to_vec(&rec).unwrap()), Some(vec![rec.clone()]));
        assert_eq!(parse_old_signs(&serde_json::to_vec(&vec![rec.clone()]).unwrap()), Some(vec![rec.clone()]));
        assert_eq!(parse_old_signs(b"{x"), None);
        // 사슬: tx1{A} 안 나감 → tx2{A,B} 안 나감 → tx3{B} 는 tx2 와는 겹치지만 tx1 과는 겹치지 않는다 → tx1 을 장부로 봐야 한다.
        let (t1, t2) = ("11".repeat(32), "22".repeat(32));
        let chain = vec![OldSign { txid: t1.clone(), inputs: vec![a.clone()] }, OldSign { txid: t2.clone(), inputs: vec![a.clone(), b.clone()] }];
        let need: Vec<&str> = signs_needing_check(&chain, std::slice::from_ref(&b)).iter().map(|o| o.txid.as_str()).collect();
        assert_eq!(need, vec![t1.as_str()], "tx3{{B}} 는 tx1 이 죽었음을 보여야 한다");
        assert!(signs_needing_check(&chain, std::slice::from_ref(&a)).is_empty(), "A 를 쓰면 둘 다와 충돌");
        assert_eq!(signs_needing_check(&chain, std::slice::from_ref(&c)).len(), 2);
        // 거절: 방금 덧붙인 서명만 빠지고 앞 서명은 남는다.
        let t3 = "33".repeat(32);
        let mut added = chain.clone(); added.push(OldSign { txid: t3.clone(), inputs: vec![a.clone()] });
        assert_eq!(without_sign(added, &t3), chain);
        let o = PayOrder { pay_to: "bc1qx".into(), price_sats: "60000".into(), asset: None };
        assert_ne!(pay_intent(&o, &t), pay_intent(&o, &"cd".repeat(32)));
    }

    #[test]
    fn errors_never_carry_secrets() {
        for e in [AUTH_ERROR, PLAN_ERROR, KEY_MISMATCH, APP_LOCKED, BUSY, SEND_FAIL, SEND_UNSURE, NET_ERROR, NO_OPERATOR, TOKEN_ORDER, OVER_LIMIT, SELLER_BAD, SELLER_DUST] {
            for bad in ["mnemonic", "seed", "xprv", "private", "abandon"] { assert!(!e.contains(bad)); }
        }
    }
}
