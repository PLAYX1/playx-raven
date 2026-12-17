//! 지갑 이사 — 12-03 대표 「보안때문에 바꿔야 할때도 있잖아」 → 「지갑 이사 기능도 만들어야 해」.
//!
//! ## 한 줄로
//!
//! 새 12단어를 만들고(적었는지 확인) → 옛 지갑의 **자산 → RVN → BTC** 를 전부 새 단어의 주소로 옮기고 →
//! 옛 지갑이 0 인 것을 **체인에서** 확인하고(BTC 는 공개 장부 두 곳이 같아야) → 새 단어를 한 번 더 확인한 뒤에만
//! 새 지갑을 노드 지갑으로 바꾼다. 옛 `wallet.dat` 은 지우지 않고 **옆에 둔다**(되살리기와 같은 `move_no_clobber`).
//! 영구 삭제는 따로 누르는 단추 + 확인 문장으로만.
//!
//! ## 🔴 지키는 것
//!
//! * **비수탁 · 이용료 0.** 받는 곳은 이 파일이 새 단어에서 뽑은 **내 주소 두 개뿐**(RVN 첫 받기 주소 ·
//!   BTC BIP84 첫 받기 주소). 화면은 주소를 넘기지 못한다 — 명령에 그런 칸이 없다. 운영자 주소는 이 파일에 없다.
//! * **두 번 보내지 않는다.** 보내는 것마다 칸(`wmove-<이사번호>-<열쇠>`)을 두고 `payout_guard` 기록을
//!   **노드에 보내기 전에** 남긴다. 결과를 모르면(시간 초과·끊김·번호 없는 오류) 기록을 남기고 「확인 중」으로 멈춘다.
//!   다음에 누르면 먼저 노드 기록으로 닫는다 — 보냈으면 영수증, 안 보냈음이 **두 번 읽어** 확실할 때만 지운다
//!   (`pay_qr::missing_decision`). BTC 는 서명본을 칸 옆에 보존하고, 다시 누르면 **같은 서명본**만 다시 올린다.
//!   두 장부가 모두 분명히 거절했을 때만 서명본을 버린다(`btc::classify`).
//! * **단어는 화면에 한 번, 러스트 메모리에만.** 상태 파일에는 이사 번호·공개 주소·진행만 적는다. 단어를 쥔 것은
//!   이 프로세스의 `HELD` 하나이고 `Phrase` 는 떨어질 때 0 으로 덮인다. 앱을 다시 켜면 단어는 없다 —
//!   그때는 바꾸기 단계에서 12단어를 직접 넣어야 한다(그게 백업 확인이기도 하다). 오류 문장에 단어는 없다.
//! * **암호는 한 번.** 지갑 암호로 한 번 열고(`walletpassphrase`), 그 사이 단어를 두 번(BTC 주소 뽑기·서명) 읽고,
//!   끝나면 무조건 잠근다. 암호를 걸지 않은 지갑은 이사를 시작하지 않는다(아무나 옮길 수 있으면 안 된다).
//! * **옛 지갑 정리는 체인이 0 이라 할 때만.** 남은 것이 있으면 막는다. 먼지(수수료보다 작은 잔액)는 금액을 보이고
//!   사람이 「못 옮김」을 확인해야 넘어간다.

use crate::btc::{self, Cast, Net};
use crate::payout_guard as guard;
use crate::raven::RpcFailure;
use crate::words::{self, wipe_bytes, Phrase};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

/// 영구 삭제 때 사람이 그대로 치는 문장.
pub const PHRASE_PURGE: &str = "옛 지갑을 영원히 지웁니다";
const STATE_FILE: &str = "wallet-move.json";
/// 단어를 적었는지 묻는 자리 — **12개 전부**(사람이 세는 번호). 보내기 전에 종이 12단어가 맞는지 다 본다
/// (앱이 꺼지면 그 종이가 새 주소의 유일한 열쇠다 — 페이블 검토 12-03).
pub const ASK_WRITE: [usize; 12] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
/// 바꾸기 직전 한 번 더 묻는 자리 — 앞에서 물은 칸과 겹치지 않게.
pub const ASK_SWITCH: [usize; 3] = [3, 7, 11];
/// 이보다 적게 남은 RVN 은 수수료보다 작아 옮기지 못한다(노드 최소 수수료 0.01 RVN/kB).
pub const RVN_DUST_SATS: u64 = 1_000_000;
/// BTC 주소를 훑는 빈칸 한도(BIP44 기본 · core/btc/rules.ts `BTC_GAP_LIMIT` 와 같다).
const GAP: usize = 20;
/// 씨앗에서 미리 뽑아 두는 BTC 주소 수(받기·거스름 각각). 빈칸 20 을 못 채우면 멈춘다.
const BTC_DERIVE: u32 = 120;
const MAX_BTC_INPUTS: usize = 200;
/// 노드 지갑을 여는 시간 — 자산이 많아도 한 번에 끝나게.
const UNLOCK_SECS: u64 = 900;

const NODE_SAY: &str = "노드에 닿지 못했어요. 노드가 켜진 뒤 다시 눌러 주세요.";
const NEED_LOCK: &str = "WMOVE_NEED_LOCK: 지갑 암호를 먼저 걸어야 이사할 수 있어요. 암호 없는 지갑은 누구나 옮길 수 있어요.";
const PASS_SAY: &str = "지갑 암호가 맞지 않거나 지갑을 열지 못했어요. 아무것도 보내지 않았어요.";
const WORDS_GONE: &str = "새 단어가 이 컴퓨터 메모리에 없어요(앱을 다시 켰어요). 적어 둔 새 12단어를 넣어 주세요.";
const UNSURE_SAY: &str = "보냈는지 아직 확인하지 못한 것이 있어요. 새로 보내지 않고 기다려요. 잠시 뒤 「이어 하기」를 눌러 주세요.";
const BTC_READ: &str = "비트코인 장부를 읽지 못했어요. 아무것도 보내지 않았어요. 인터넷을 확인하고 다시 눌러 주세요.";
const BTC_DIFFER: &str = "비트코인 장부 두 곳의 답이 달라요. 아무것도 보내지 않았어요. 잠시 뒤 다시 눌러 주세요.";
/// 0 확인 중 장부 문제(이미 보낸 뒤일 수 있다 — 「아무것도 안 보냄」이라 하지 않는다).
const BTC_LEDGER_RETRY: &str = "비트코인 장부를 잠깐 읽지 못했어요. 1분 뒤 다시 봐요.";
const BTC_LEDGER_LAG: &str = "비트코인 장부 두 곳이 아직 같은 답을 내지 않아요. 1분 뒤 다시 봐요.";
const OLD_WORDS_SAY: &str = "옛 12단어가 옛 지갑과 맞지 않아요. 옛 단어 종이를 보고 다시 넣어 주세요. 옛 지갑에 추가 암호를 걸었었다면 지울 수 없어요(보관만).";
const BTC_TOO_MANY_STOP: &str = "옛 지갑이 비트코인 주소를 너무 많이 써서 이 앱으로는 비트코인을 다 찾을 수 없어요. 아무것도 보내지 않았어요. 이사를 그만두고, 비트코인은 옛 12단어로 다른 비트코인 지갑에서 옮겨 주세요.";
const BTC_TOO_MANY: &str = "비트코인 주소를 너무 많이 써서 끝까지 찾지 못했어요. 아무것도 보내지 않았어요.";
const BTC_FEE_CAP: &str = "비트코인 수수료가 안전 한도를 넘어요. 수수료가 내려가면 다시 눌러 주세요.";
const BUSY_SAY: &str = "이사가 이미 진행 중이에요. 잠시만 기다려 주세요.";

/// 이 프로세스가 쥔 새 단어(이사 번호와 함께). 화면에 한 번 보인 뒤 바꾸기까지만.
static HELD: std::sync::Mutex<Option<(String, Phrase)>> = std::sync::Mutex::new(None);
/// 한 번에 하나(보내기·확인·바꾸기·지우기).
static RUN: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

// ── 상태 (단어 없음) ─────────────────────────────────────────────────

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub(crate) struct Item {
    /// asset · rvn · btc
    pub kind: String,
    /// 자산 이름 · "RVN" · "BTC"
    pub name: String,
    /// 칸 열쇠(이 이사 안에서 고정). 칸 = `wmove-<id>-<key>`.
    pub key: String,
    /// RVN·BTC 는 sat · 자산은 1e-8 단위 수량.
    pub sats: u64,
    /// todo · sending · sent · unsure · failed · manual · dust
    pub state: String,
    #[serde(default)]
    pub txid: Option<String>,
    /// 고정 문장만.
    #[serde(default)]
    pub why: Option<String>,
    /// BTC 네트워크 수수료(sat). 서명본을 만든 때 정해진다.
    #[serde(default)]
    pub fee: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub(crate) struct MoveState {
    pub v: u32,
    /// 16자리 소문자 16진. 칸 이름에 들어간다.
    pub id: String,
    /// words · ready · moving · moved · verified · switching · switched · purged · closed
    pub stage: String,
    /// 노드 사슬(main · test · regtest).
    pub chain: String,
    /// 새 지갑 RVN 첫 받기 주소(m/44'/175'/0'/0/0) — 공개값. 받는 곳은 이것뿐.
    pub new_rvn: String,
    /// 새 지갑 BTC 첫 받기 주소(m/84'/0'/0'/0/0) — 공개값.
    pub new_btc: String,
    /// BTC 망(main · test).
    #[serde(default)]
    pub btc_net: String,
    #[serde(default)]
    pub items: Vec<Item>,
    /// 첫 보내기 직전 블록 높이 — 바꾼 뒤 이 높이부터 거래를 찾는다.
    #[serde(default)]
    pub start_height: Option<u64>,
    /// 옛 지갑의 BTC 주소 중 훑은 것(공개값). 확인·지우기 때 다시 본다.
    #[serde(default)]
    pub btc_addrs: Vec<String>,
    /// 옛 지갑의 RVN 주소(공개값). 지우기 직전 노드 주소 색인이 있으면 다시 본다.
    #[serde(default)]
    pub rvn_addrs: Vec<String>,
    /// 옛 지갑이 12단어 지갑이 아니라 BTC 가 없다(확인함).
    #[serde(default)]
    pub no_btc: bool,
    /// 먼지·자동으로 못 옮기는 자산을 「두고 간다」고 사람이 확인했다 — 지금 남은 것이 확인한 목록 안일 때만 참.
    #[serde(default)]
    pub dust_ok: bool,
    /// 마지막 0 확인이 보인 「두고 갈 것」(종류:이름:금액). 사람이 확인하면 `dust_acked` 로 옮긴다.
    #[serde(default)]
    pub dust_seen: Vec<String>,
    #[serde(default)]
    pub dust_acked: Vec<String>,
    /// 옛 지갑 RVN 첫 받기 주소(공개값, 옛 씨앗에서). 영구 삭제 때 사람이 친 옛 12단어로 다시 만들어 대조한다
    /// — 「옛 단어 종이가 있다」를 확인하는 유일한 길(단어도 그 조각도 저장하지 않는다).
    #[serde(default)]
    pub old_rvn0: Option<String>,
    /// 옛 지갑이 12단어 지갑이었다(BTC·판매 계정이 그 단어에서 나온다). false 면 영구 삭제를 막는다.
    #[serde(default)]
    pub old_hd: bool,
    /// 옛 BTC 주소를 두 장부로 끝까지 훑었다. 못 훑었으면 0 확인을 통과시키지 않는다.
    #[serde(default)]
    pub btc_scanned: bool,
    /// BTC 준비가 막힌 이유(고정 문장). RVN·자산은 그대로 옮긴다.
    #[serde(default)]
    pub btc_why: Option<String>,
    /// 자동으로 못 옮기는 자산을 옛 지갑에 두고 왔다 — 영구 삭제를 막는다.
    #[serde(default)]
    pub left_assets: bool,
    /// 옆에 둔 옛 지갑 파일 이름(노드 폴더 안).
    #[serde(default)]
    pub aside: Option<String>,
    #[serde(default)]
    pub why: Option<String>,
    pub started: u64,
    pub updated: u64,
}

fn now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}
fn state_path(app_dir: &Path) -> PathBuf {
    app_dir.join(STATE_FILE)
}
fn id_ok(id: &str) -> bool {
    id.len() == 16 && id.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}
pub(crate) fn read_state(app_dir: &Path) -> Option<MoveState> {
    let st: MoveState = serde_json::from_slice(&std::fs::read(state_path(app_dir)).ok()?).ok()?;
    // 칸 이름에 들어가는 값은 우리가 만든 모양일 때만 믿는다.
    if !id_ok(&st.id) || st.items.iter().any(|i| !key_ok(&i.key)) {
        return None;
    }
    if st.aside.as_deref().is_some_and(|a| !aside_ok(a)) {
        return None;
    }
    Some(st)
}
fn write_state(app_dir: &Path, st: &mut MoveState) -> Result<(), String> {
    st.v = 1;
    st.updated = now();
    let body = serde_json::to_vec_pretty(st).map_err(|_| "이사 기록을 적지 못했어요.".to_string())?;
    guard::atomic_write(&state_path(app_dir), &body).map_err(|_| "이사 기록을 적지 못했어요. 저장 공간을 확인해 주세요.".to_string())
}
fn key_ok(k: &str) -> bool {
    !k.is_empty() && k.len() <= 40 && k.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}
fn aside_ok(a: &str) -> bool {
    a.starts_with("wallet.dat.before-move-") && a.len() < 80 && a.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
}
fn lane(st: &MoveState, it: &Item) -> String {
    format!("wmove-{}-{}", st.id, it.key)
}
fn intent(st: &MoveState, it: &Item) -> Vec<u8> {
    let to = if it.kind == "btc" { &st.new_btc } else { &st.new_rvn };
    serde_json::to_vec(&json!(["wmove", it.kind, it.name, it.sats.to_string(), to])).unwrap_or_default()
}

// ── 새 12단어 ────────────────────────────────────────────────────────

/// BIP39: 128비트 + SHA-256 첫 4비트 → 11비트 × 12. 마지막에 `words::check`(코어와 같은 규칙)로 다시 본다.
pub(crate) fn phrase_from_entropy(entropy: &[u8; 16]) -> Option<Phrase> {
    let list: Vec<&str> = words::WORDLIST_TXT.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    if list.len() != 2048 {
        return None;
    }
    let h = Sha256::digest(entropy);
    let mut bits: Vec<u8> = Vec::with_capacity(136);
    for b in entropy.iter().chain(std::iter::once(&h[0])) {
        for i in (0..8).rev() {
            bits.push((b >> i) & 1);
        }
    }
    bits.truncate(132);
    let mut s = String::with_capacity(120);
    for c in bits.chunks(11) {
        let idx = c.iter().fold(0usize, |a, b| a * 2 + *b as usize);
        if !s.is_empty() {
            s.push(' ');
        }
        s.push_str(list[idx]);
    }
    wipe_bytes(&mut bits);
    let p = words::check(&s).ok();
    words::wipe(&mut s);
    p
}
fn fresh_phrase() -> Option<Phrase> {
    use rand::RngCore;
    let mut e = [0u8; 16];
    rand::rngs::OsRng.fill_bytes(&mut e);
    let p = phrase_from_entropy(&e);
    wipe_bytes(&mut e);
    p
}

struct Seed([u8; 64]);
impl Drop for Seed {
    fn drop(&mut self) {
        wipe_bytes(&mut self.0);
    }
}
struct Key([u8; 32]);
impl Drop for Key {
    fn drop(&mut self) {
        wipe_bytes(&mut self.0);
    }
}

fn rvn_version(chain: &str) -> u8 {
    if chain == "main" { words::MAINNET } else { words::TESTNET }
}
fn btc_addr(seed: &[u8; 64], net: Net, chain: u32, index: u32) -> Option<String> {
    let k = Key(crate::identity::derive(seed, &btc::key_path(net, chain, index))?);
    Some(btc::p2wpkh_address(&btc::pubkey_of(&k.0)?, net))
}
/// 새 단어 → (RVN 첫 받기 주소, BTC 첫 받기 주소). 공개값만 돌려준다.
pub(crate) fn new_addresses(p: &Phrase, chain: &str, net: Net) -> Option<(String, String)> {
    let seed = Seed(crate::identity::seed_from_words(p.expose(), "")?);
    let rvn = words::address_at(&seed.0, 0, 0, rvn_version(chain))?;
    let b = btc_addr(&seed.0, net, 0, 0)?;
    Some((rvn, b))
}
/// 사람이 친 단어가 쥔 단어의 그 자리와 같은가. 틀린 자리 번호만 돌려준다(단어는 안 돌려준다).
fn wrong_positions(p: &Phrase, ask: &[usize], answers: &[String]) -> Vec<usize> {
    let words: Vec<&str> = p.expose().split(' ').collect();
    ask.iter()
        .enumerate()
        .filter(|(i, pos)| {
            let want = words.get(**pos - 1).copied().unwrap_or("");
            let got = answers.get(*i).map(|a| a.trim().to_ascii_lowercase()).unwrap_or_default();
            got != want
        })
        .map(|(_, pos)| *pos)
        .collect()
}

// ── 노드 · 공개 장부 (앱과 시험이 갈아 끼운다) ─────────────────────────

pub(crate) trait Node {
    async fn call(&self, method: &str, params: Value) -> Result<Value, RpcFailure>;
    /// 비밀 통로(`walletpassphrase` · `getmywords`) — 기록·관찰자 없음. 오류는 한 문장.
    async fn secret(&self, method: &str, params: Value) -> Result<Value, String>;
}
pub(crate) struct AppNode;
impl Node for AppNode {
    async fn call(&self, method: &str, params: Value) -> Result<Value, RpcFailure> {
        if method == "getblockchaininfo" { return crate::raven::chain_info_real().await; }
        crate::raven::call_rpc_detailed(method, params).await
    }
    async fn secret(&self, method: &str, params: Value) -> Result<Value, String> {
        crate::raven::sales_secret_rpc(method, params).await
    }
}

pub(crate) trait Ledger {
    /// GET. 2xx 면 본문, 아니면 상태 번호(닿지 못함 = 0).
    async fn get(&self, host: usize, path: &str) -> Result<String, u16>;
    async fn broadcast(&self, hex: &str, txid: &str) -> Cast;
}
pub(crate) struct AppLedger(pub Net);
impl Ledger for AppLedger {
    async fn get(&self, host: usize, path: &str) -> Result<String, u16> {
        let base = *self.0.hosts().get(host).ok_or(0u16)?;
        let c = btc::client().map_err(|_| 0u16)?;
        let r = c.get(format!("{base}{path}")).send().await.map_err(|_| 0u16)?;
        if !r.status().is_success() {
            return Err(r.status().as_u16());
        }
        btc::read_capped(r).await.map_err(|_| 0u16)
    }
    async fn broadcast(&self, hex: &str, txid: &str) -> Cast {
        btc::broadcast(hex, txid, self.0).await
    }
}

/// 코어의 금액(숫자 또는 글자) → sat. 곱셈 대신 십진 글자를 자리대로 읽는다(f64 × 1e8 반올림 오차를 피한다 — 네온 2차 검토).
fn sats_of(v: &Value) -> u64 {
    let text = match v {
        Value::String(t) => t.trim().to_string(),
        Value::Number(n) => n.to_string(),
        _ => return 0,
    };
    let (whole, frac) = text.split_once('.').unwrap_or((text.as_str(), ""));
    if (whole.is_empty() && frac.is_empty()) || !whole.bytes().all(|b| b.is_ascii_digit()) || !frac.bytes().all(|b| b.is_ascii_digit()) {
        // 지수 표기(1e-8 같은)·음수는 드물다 — 그때만 f64 로.
        return v.as_f64().or_else(|| text.parse().ok()).filter(|f: &f64| f.is_finite() && *f > 0.0).map(|f| (f * 1e8).round() as u64).unwrap_or(0);
    }
    let mut f = frac.to_string();
    f.truncate(8);
    while f.len() < 8 {
        f.push('0');
    }
    let w: u64 = if whole.is_empty() { 0 } else { whole.parse().unwrap_or(0) };
    w.saturating_mul(100_000_000).saturating_add(f.parse().unwrap_or(0))
}
#[allow(dead_code)]
fn coins(sats: u64) -> f64 {
    sats as f64 / 1e8
}
pub(crate) fn amount_text(sats: u64) -> String {
    format!("{}.{:08}", sats / 100_000_000, sats % 100_000_000)
}
/// `transfer` 은 txid 목록, `sendtoaddress` 는 txid 하나.
fn txid_from(v: &Value) -> Option<String> {
    let t = v.as_str().or_else(|| v.as_array().and_then(|a| a.first()).and_then(Value::as_str))?;
    btc::hex64(t).then(|| t.to_ascii_lowercase())
}
/// 받는 주소 조건이 붙은 자산(`$제한` · `#자격`)은 일반 보내기로 못 옮긴다 — 사람이 따로.
fn manual_asset(name: &str) -> bool {
    name.starts_with('$') || name.starts_with('#')
}

async fn chain_of(node: &impl Node) -> Result<String, String> {
    let c = node.call("getblockchaininfo", json!([])).await.map_err(|_| NODE_SAY.to_string())?;
    Ok(c["chain"].as_str().unwrap_or("main").to_string())
}
/// 노드 지갑: (보낼 수 있는 RVN, 들어오는 중 RVN, 암호 걸렸나).
async fn wallet_money(node: &impl Node) -> Result<(u64, u64, bool), String> {
    let w = node.call("getwalletinfo", json!([])).await.map_err(|_| NODE_SAY.to_string())?;
    Ok((sats_of(&w["balance"]), sats_of(&w["unconfirmed_balance"]) + sats_of(&w["immature_balance"]), w.get("unlocked_until").is_some()))
}
async fn my_assets(node: &impl Node) -> Result<Vec<(String, u64)>, String> {
    let a = node.call("listmyassets", json!([])).await.map_err(|_| NODE_SAY.to_string())?;
    let mut v: Vec<(String, u64)> = a
        .as_object()
        .map(|o| o.iter().map(|(k, q)| (k.clone(), sats_of(q))).filter(|(_, q)| *q > 0).collect())
        .unwrap_or_default();
    v.sort();
    Ok(v)
}
/// 노드의 수수료율(sat/kB). 못 구하면 최소 0.01 RVN/kB.
async fn rvn_fee_per_kb(node: &impl Node) -> u64 {
    let r = node.call("estimatesmartfee", json!([6])).await.ok();
    r.and_then(|v| v["feerate"].as_f64()).filter(|f| f.is_finite() && *f > 0.0).map(|f| (f * 1e8).round() as u64).unwrap_or(1_000_000).max(1_000_000)
}

// ── 1. 새 단어 만들기 · 적었는지 확인 ──────────────────────────────────

pub(crate) async fn begin_with(app_dir: &Path, node: &impl Node) -> Result<Value, String> {
    if crate::words_restore::read_state(app_dir).is_some_and(|s| matches!(s.stage.as_str(), "stopping" | "set_aside" | "creating" | "restarting" | "rescanning" | "reindexing" | "undoing")) {
        return Err("복구 단어 되살리기가 진행 중이에요. 그것을 먼저 끝내 주세요.".into());
    }
    if let Some(st) = read_state(app_dir) {
        let finished = matches!(st.stage.as_str(), "switched" | "purged" | "closed");
        if !finished && (!matches!(st.stage.as_str(), "words" | "ready") || went_out(&app_dir.join("payouts"), &st)) {
            return Err("이사가 이미 진행 중이에요. 「이어 하기」로 끝까지 가 주세요.".into());
        }
        // 같은 실행 안에서 다시 열었다 — 같은 단어를 다시 보인다(새로 만들지 않는다).
        if st.stage == "ready" && held_for(&st.id).is_some() {
            // 받아쓰기를 이미 마쳤다 — 단어를 다시 내보내지 않는다.
            return Ok(json!({ "id": st.id, "words": [], "ask": ASK_WRITE, "newRvn": st.new_rvn, "newBtc": st.new_btc, "stage": st.stage }));
        }
        if st.stage == "words" {
            if let Some(p) = held_for(&st.id) {
                let list: Vec<String> = p.expose().split(' ').map(str::to_string).collect();
                return Ok(json!({ "id": st.id, "words": list, "ask": ASK_WRITE, "newRvn": st.new_rvn, "newBtc": st.new_btc, "stage": st.stage }));
            }
        }
        // 옛 기록을 새 이사로 덮는다 — 버리는 새 주소로 가는 서명본을 남기지 않는다(cancel_in 과 같게).
        if !finished {
            let dir = app_dir.join("payouts");
            for it in &st.items {
                let _ = std::fs::remove_file(signed_path(&dir, &st, it));
            }
        }
    }
    let chain = chain_of(node).await?;
    let (_, _, encrypted) = wallet_money(node).await?;
    if !encrypted {
        return Err(NEED_LOCK.into());
    }
    let net = btc::net();
    let phrase = fresh_phrase().ok_or("새 단어를 만들지 못했어요.")?;
    let (new_rvn, new_btc) = new_addresses(&phrase, &chain, net).ok_or("새 주소를 만들지 못했어요.")?;
    // 이 주소가 벌써 이 노드 지갑 것이면(있을 수 없는 일) 멈춘다.
    let va = node.call("validateaddress", json!([new_rvn])).await.map_err(|_| NODE_SAY.to_string())?;
    if va["ismine"].as_bool() == Some(true) {
        return Err("새 주소가 이미 이 지갑 것이에요. 다시 눌러 주세요.".into());
    }
    let mut idb = [0u8; 8];
    {
        use rand::RngCore;
        rand::rngs::OsRng.fill_bytes(&mut idb);
    }
    let mut st = MoveState {
        id: hex::encode(idb),
        stage: "words".into(),
        chain,
        new_rvn: new_rvn.clone(),
        new_btc: new_btc.clone(),
        btc_net: net_name(net),
        started: now(),
        ..Default::default()
    };
    write_state(app_dir, &mut st)?;
    let list: Vec<String> = phrase.expose().split(' ').map(str::to_string).collect();
    if let Ok(mut g) = HELD.lock() {
        *g = Some((st.id.clone(), phrase));
    }
    Ok(json!({ "id": st.id, "words": list, "ask": ASK_WRITE, "newRvn": new_rvn, "newBtc": new_btc, "stage": "words" }))
}
fn net_name(n: Net) -> String {
    match n {
        Net::Main => "main".into(),
        Net::Test => "test".into(),
    }
}
fn held_for(id: &str) -> Option<Phrase> {
    let g = HELD.lock().ok()?;
    let (hid, p) = g.as_ref()?;
    (hid == id).then(|| words::check(p.expose()).ok()).flatten()
}
fn forget_words() {
    if let Ok(mut g) = HELD.lock() {
        *g = None;
    }
}

pub(crate) fn words_check_with(app_dir: &Path, answers: Vec<String>) -> Result<Value, String> {
    let mut answers = answers;
    let mut st = read_state(app_dir).ok_or("이사 기록이 없어요. 처음부터 해 주세요.")?;
    if st.stage != "words" && st.stage != "ready" {
        return Err("지금은 단어 확인 단계가 아니에요.".into());
    }
    let p = held_for(&st.id).ok_or("새 단어가 메모리에 없어요(앱을 다시 켰어요). 아직 보낸 것이 없으니 「새로 시작」을 눌러 주세요.")?;
    let wrong = wrong_positions(&p, &ASK_WRITE, &answers);
    answers.iter_mut().for_each(words::wipe);
    if !wrong.is_empty() {
        return Ok(json!({ "ok": false, "wrong": wrong }));
    }
    st.stage = "ready".into();
    write_state(app_dir, &mut st)?;
    Ok(json!({ "ok": true }))
}

// ── 2. 한 화면 요약 (읽기만) ─────────────────────────────────────────

/// 판매 계정(같은 옛 12단어의 m/44'/175'/100') 에 남은 RVN — 앱은 `sales_sweep` 미리보기로 읽는다.
/// None = 판매 계정을 연 적이 없거나 읽지 못함.
pub(crate) async fn sales_left_app() -> Sales {
    match crate::sales_sweep::sales_sweep_preview().await {
        Ok(v) => v["totalSats"].as_str().and_then(|t| t.parse().ok()).map_or(Sales::Unread, Sales::Left),
        Err(e) if e == crate::sales_sweep::NOT_SAVED => Sales::NotOpened,
        Err(e) if e == crate::sales_sweep::NOTHING || e == crate::sales_sweep::TOO_SMALL => Sales::Left(0),
        // 읽기 실패를 「없음」으로 삼키지 않는다(페이블 2차 검토 12-03).
        Err(_) => Sales::Unread,
    }
}
/// 판매 계정(m/44'/175'/100')에 남은 RVN.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Sales {
    /// 이 컴퓨터에서 판매 계정을 연 적이 없다 — 확인할 길이 없다(안내 한 줄).
    NotOpened,
    Left(u64),
    /// 읽지 못했다 — 0 이라고 하지 않는다.
    Unread,
}
impl From<Option<u64>> for Sales {
    fn from(v: Option<u64>) -> Self {
        v.map_or(Sales::NotOpened, Sales::Left)
    }
}
const SALES_UNREAD: &str = "판매 계정 잔액을 읽지 못했어요. 노드가 끝까지 따라잡은 뒤 다시 해 주세요.";
const SALES_NOT_OPENED: &str = "이 컴퓨터에서 판매 계정을 연 적이 없어 그 잔액은 확인하지 못했어요. 판매 계정을 쓴 적이 있으면 지갑 화면에서 먼저 열어 확인해 주세요.";
/// 동전(받은 돈 조각)이 이보다 많으면 RVN 을 한 거래로 못 보낸다(148 바이트 × 600 ≈ 89 kB, 코어 표준 한도 100 kB).
const MAX_RVN_COINS: usize = 600;
const LOCKED_SAY: &str = "경매·맞바꾸기에 잠가 둔 RVN이 있어요. 그 거래를 끝내거나 취소한 뒤 이사해 주세요.";
async fn locked_coins(node: &impl Node) -> bool {
    node.call("listlockunspent", json!([])).await.ok().and_then(|v| v.as_array().map(|a| !a.is_empty())).unwrap_or(false)
}
const TOO_MANY_COINS: &str = "받은 돈 조각(동전)이 너무 많아 한 번에 옮길 수 없어요. 지갑 화면에서 RVN을 내 주소로 한 번 보내 조각을 합친 뒤 이사해 주세요.";
const SALES_SAY: &str = "판매 계정에 손님이 낸 RVN이 남아 있어요. 지갑 화면 「내 돈이 있는 곳 › 판매 계정」에서 먼저 내 지갑으로 옮긴 뒤 이사해 주세요.";

/// RVN 모두 보내기 수수료 어림(머리 10 + 입력 148 × n + 출력 34 바이트). 먼지 선은 이것과 0.01 RVN 중 큰 쪽 —
/// 미리보기·계획·보내기·0 확인이 같은 선을 쓴다(네온 검토 12-03).
async fn rvn_sweep_fee(node: &impl Node) -> u64 {
    let per_kb = rvn_fee_per_kb(node).await;
    let utxos = node.call("listunspent", json!([0])).await.ok().and_then(|v| v.as_array().map(Vec::len)).unwrap_or(1).max(1) as u64;
    (10 + 148 * utxos + 34) * per_kb / 1000
}
async fn rvn_dust_line(node: &impl Node) -> u64 {
    RVN_DUST_SATS.max(rvn_sweep_fee(node).await)
}
const SYNC_SAY: &str = "노드가 아직 블록을 따라잡는 중이에요. 다 따라잡은 뒤 다시 해 주세요(옛 지갑 잔액이 틀리게 보일 수 있어요).";
/// 노드가 체인 끝까지 따라왔나. 덜 따라왔으면 옛 지갑이 0 으로 잘못 보일 수 있다.
async fn node_synced(node: &impl Node) -> Result<bool, String> {
    let c = node.call("getblockchaininfo", json!([])).await.map_err(|_| NODE_SAY.to_string())?;
    let ibd = c["initialblockdownload"].as_bool().unwrap_or(false);
    let blocks = c["blocks"].as_u64().unwrap_or(0);
    let headers = c["headers"].as_u64().unwrap_or(blocks);
    Ok(!ibd && headers <= blocks + 2)
}

pub(crate) async fn preview_with(app_dir: &Path, node: &impl Node, sales_left: impl Into<Sales>) -> Result<Value, String> {
    let sales_left: Sales = sales_left.into();
    let st = read_state(app_dir).ok_or("이사 기록이 없어요.")?;
    let (bal, incoming, encrypted) = wallet_money(node).await?;
    let assets = my_assets(node).await?;
    let per_kb = rvn_fee_per_kb(node).await;
    let movable = assets.iter().filter(|(n, _)| !manual_asset(n)).count() as u64;
    // 자산 보내기 한 번 ≈ 0.5 kB.
    let asset_fee = movable * per_kb / 2;
    let rvn_fee = if bal == 0 { 0 } else { rvn_sweep_fee(node).await };
    let after = bal.saturating_sub(asset_fee);
    let rvn_dust = after > 0 && after <= RVN_DUST_SATS.max(rvn_fee);
    let mut blockers: Vec<&str> = Vec::new();
    if !node_synced(node).await? {
        blockers.push(SYNC_SAY);
    }
    if !encrypted {
        blockers.push(NEED_LOCK);
    }
    if movable > 0 && bal < asset_fee {
        blockers.push("자산을 옮길 수수료 RVN이 모자라요. RVN을 조금 받은 뒤 이사해 주세요.");
    }
    let mut notes: Vec<&str> = Vec::new();
    match sales_left {
        Sales::Left(s) if s > 0 => blockers.push(SALES_SAY),
        Sales::Unread => blockers.push(SALES_UNREAD),
        Sales::NotOpened if st.chain == "main" => notes.push(SALES_NOT_OPENED),
        _ => {}
    }
    // 동전이 너무 많으면 RVN 을 한 번에 못 보낸다 — 자산만 건너가고 갇히지 않게 시작 전에 막는다.
    let coins_n = node.call("listunspent", json!([0])).await.ok().and_then(|v| v.as_array().map(Vec::len)).unwrap_or(0);
    let too_many = (coins_n > MAX_RVN_COINS).then(|| TOO_MANY_COINS.to_string());
    // 바깥 노드와 이어져 있지 않으면 보낸 거래가 퍼지지 않는다(실제 망에서만 본다).
    if st.chain == "main" && node.call("getnetworkinfo", json!([])).await.ok().and_then(|v| v["connections"].as_u64()) == Some(0) {
        blockers.push("노드가 바깥과 이어져 있지 않아요. 왼쪽 아래 연결 점이 초록이 된 뒤 이사해 주세요.");
    }
    // 잠가 둔 동전(경매·맞바꾸기 대기)은 노드가 쓰지 않는다 — 옮겨도 옛 지갑에 남는다.
    if locked_coins(node).await {
        blockers.push(LOCKED_SAY);
    }
    Ok(json!({
        "stage": st.stage,
        "newRvn": st.new_rvn,
        "newBtc": st.new_btc,
        "rvn": { "sats": bal.to_string(), "incoming": incoming.to_string(), "feeSats": rvn_fee.to_string(), "dust": rvn_dust },
        "assets": assets.iter().map(|(n, q)| json!({ "name": n, "qty": amount_text(*q), "manual": manual_asset(n) })).collect::<Vec<_>>(),
        "assetFeeSats": asset_fee.to_string(),
        "salesSats": match sales_left { Sales::Left(s) => Some(s.to_string()), _ => None },
        "blockers": blockers.iter().map(|b| b.to_string()).chain(too_many).collect::<Vec<_>>(),
        "notes": notes,
        "items": st.items,
    }))
}

// ── 3. 옮기기 ────────────────────────────────────────────────────────

/// 노드 거래 목록에서 이 칸의 RVN 보내기를 찾는다: 받는 곳 = 새 주소 · 기록보다 뒤.
/// 🔴 코어(4.x)의 `listtransactions` 에는 **자산 보내기가 안 나온다**(regtest 실측 — `gettransaction` 의
/// `asset_details` 에만 있다). 자산 칸은 `find_asset_send` 로 찾는다.
fn find_send(list: &Value, to: &str, it: &Item, since: u64, used: &[String]) -> Option<String> {
    list.as_array()?.iter().rev().filter(|e| !e["txid"].as_str().is_some_and(|t| used.iter().any(|u| u.eq_ignore_ascii_case(t)))).find_map(|e| {
        let asset = e["asset_name"].as_str().filter(|a| !a.is_empty() && *a != "RVN");
        let same_asset = if it.kind == "asset" { asset == Some(it.name.as_str()) } else { asset.is_none() };
        let t = e["time"].as_u64().unwrap_or(0);
        (e["category"] == "send" && e["address"] == to && same_asset && t + 120 >= since)
            .then(|| e["txid"].as_str().filter(|t| btc::hex64(t)).map(str::to_ascii_lowercase))
            .flatten()
    })
}

/// 거래 목록을 끝까지 넘겨 읽는다 → (줄들, 빠짐없이 읽었나). 첫 쪽도 못 읽으면 오류.
async fn all_sends(node: &impl Node) -> Result<(Value, bool), String> {
    let mut out: Vec<Value> = Vec::new();
    for page in 0..200u64 {
        match node.call("listtransactions", json!(["*", 500, page * 500, true])).await {
            Ok(Value::Array(l)) => { let last = l.len() < 500; out.extend(l); if last { return Ok((Value::Array(out), true)); } }
            _ if page == 0 => return Err(NODE_SAY.into()),
            _ => break,
        }
    }
    Ok((Value::Array(out), false))
}
/// 지금 열린 지갑이 이사를 시작한 그 옛 지갑인가 — 첫 보내기 전에 적어 둔 옛 주소(`rvn_addrs`)의 주인인지로 본다.
/// (`getwalletinfo` 의 hdseedid 는 12단어 지갑이면 모두 같은 값이라 쓰지 않는다.) 하나라도 모르면 아니다.
async fn same_wallet(st: &MoveState, node: &impl Node) -> bool {
    let Some(a) = st.rvn_addrs.first() else { return false };
    node.call("validateaddress", json!([a])).await.is_ok_and(|v| v["ismine"] == true)
}

/// 자산 보내기 찾기: 자산 보내기는 수수료 RVN 의 거스름을 지갑에 남긴다. 아직 안 쓴 동전(대기열 포함)의 거래마다
/// `gettransaction.asset_details` 에 「이 자산 → 새 주소 · 보냄」이 있는지 본다. 못 찾으면 None.
/// 둘째 값 = 빠짐없이 봤나(동전이 400개를 넘거나 하나라도 못 읽으면 거짓).
async fn find_asset_send(node: &impl Node, to: &str, name: &str, used: &[String]) -> (Option<String>, bool) {
    let Some(u) = node.call("listunspent", json!([0])).await.ok().and_then(|v| v.as_array().cloned()) else { return (None, false) };
    let mut whole = u.len() <= 400;
    let mut seen: Vec<String> = Vec::new();
    for e in u.iter().take(400) {
        let Some(t) = e["txid"].as_str().filter(|t| btc::hex64(t)) else { continue };
        if seen.iter().any(|s| s == t) || used.iter().any(|u| u.eq_ignore_ascii_case(t)) {
            continue;
        }
        seen.push(t.to_string());
        let Ok(g) = node.call("gettransaction", json!([t])).await else { whole = false; continue };
        let hit = g["asset_details"].as_array().is_some_and(|a| {
            a.iter().any(|d| d["asset_name"] == name && d["destination"] == to && d["category"] == "send")
        });
        if hit {
            return (Some(t.to_ascii_lowercase()), whole);
        }
    }
    (None, whole)
}

/// 결과를 모르는 노드 보내기를 사실로만 닫는다. 돌려주는 상태: sent · todo · unsure.
async fn resolve_node_item(dir: &Path, st: &MoveState, it: &mut Item, node: &impl Node) -> Result<(), String> {
    let lane = lane(st, it);
    let intent = intent(st, it);
    match guard::receipt(dir, &lane, &st.id, &intent) {
        Ok(Some(t)) => {
            it.state = "sent".into();
            it.txid = Some(t);
            return Ok(());
        }
        Ok(None) => {}
        Err(_) => {
            it.state = "unsure".into();
            return Ok(());
        }
    }
    let Some((_, age)) = guard::pending(dir, &lane) else {
        // 기록이 없다 = 이 칸으로 노드에 보낸 적이 없다(기록은 보내기 전에 남는다). 표지 파일만 남았으면 모름.
        it.state = if dir.join(format!("{lane}.pending")).exists() { "unsure".into() } else { "todo".into() };
        return Ok(());
    };
    let born = now().saturating_sub(age.as_secs());
    let (list, listed) = all_sends(node).await?;
    // 다른 칸이 이미 영수증으로 가진 거래는 이 칸의 것이 아니다(두 번째 RVN 칸이 첫 번째 거래를 집지 않게).
    let used: Vec<String> = st.items.iter().filter(|o| o.key != it.key).filter_map(|o| o.txid.clone()).collect();
    let (found, whole) = if it.kind == "asset" { find_asset_send(node, &st.new_rvn, &it.name, &used).await } else { (find_send(&list, &st.new_rvn, it, born, &used), listed) };
    if let Some(txid) = found {
        guard::settle_pending(dir, &lane, &st.id, &intent, Some(&txid)).map_err(|_| UNSURE_SAY.to_string())?;
        it.state = "sent".into();
        it.txid = Some(txid);
        return Ok(());
    }
    // 안 나감은 가진 것이 그대로일 때만 — 그리고 시간·두 번 읽기 조건(pay_qr 와 같다).
    let still = if it.kind == "asset" {
        let have = my_assets(node).await?.iter().find(|(n, _)| *n == it.name).map(|(_, q)| *q).unwrap_or(0);
        if have < it.sats {
            // 거래 번호는 못 찾았지만 자산이 지갑을 떠났다 — 보낸 것이다(다시 보낼 것도 없다).
            guard::settle_pending(dir, &lane, &st.id, &intent, None).map_err(|_| UNSURE_SAY.to_string())?;
            it.state = "sent".into();
            it.txid = None;
            return Ok(());
        }
        true
    } else {
        // 들어오는 중인 돈을 더하지 않는다 — 보낸 뒤 들어온 돈이 「안 보냄」으로 보이게 하지 않는다.
        let (b, _, _) = wallet_money(node).await?;
        b >= it.sats
    };
    let mark = dir.join(format!("{lane}.notfound"));
    // 🔴 「목록에 없다」는 보낸 그 지갑을, 장부 끝까지 따라온 노드에서, 빠짐없이 봤을 때만 뜻이 있다. 아니면 모름을 지킨다.
    if !whole || !same_wallet(st, node).await || !node_synced(node).await? {
        let _ = std::fs::remove_file(&mark);
        it.state = "unsure".into();
        return Ok(());
    }
    let first = std::fs::read_to_string(&mark).ok().and_then(|t| t.trim().parse::<u64>().ok()).filter(|t| *t >= born);
    match crate::pay_qr::missing_decision(age.as_secs(), first, now(), false) {
        crate::pay_qr::Missing::Unsent if still => {
            guard::settle_pending(dir, &lane, &st.id, &intent, None).map_err(|_| UNSURE_SAY.to_string())?;
            let _ = std::fs::remove_file(&mark);
            it.state = "todo".into();
        }
        crate::pay_qr::Missing::MarkNow if still => {
            let _ = guard::atomic_write(&mark, now().to_string().as_bytes());
            it.state = "unsure".into();
        }
        _ => it.state = "unsure".into(),
    }
    Ok(())
}

/// 노드 보내기 하나(자산 `transfer` · RVN `sendtoaddress`). 기록을 남기고 보낸다.
async fn send_node_item(dir: &Path, st: &MoveState, it: &mut Item, node: &impl Node) -> Result<(), String> {
    let lane = lane(st, it);
    let intent = intent(st, it);
    let g = match guard::begin(dir, &lane, &st.id, &intent) {
        Ok(guard::Begin::Done(t)) => {
            it.state = "sent".into();
            it.txid = Some(t);
            return Ok(());
        }
        Ok(guard::Begin::New(g)) => g,
        Err(_) => {
            it.state = "unsure".into();
            return Ok(());
        }
    };
    let _ = std::fs::remove_file(dir.join(format!("{lane}.notfound")));
    let r = if it.kind == "asset" {
        // 금액은 글자로 — 큰 수량도 소수점 아래가 깨지지 않게(코어는 숫자 글자를 받는다).
        node.call("transfer", json!([it.name, amount_text(it.sats), st.new_rvn])).await
    } else {
        // 받는 곳에서 수수료를 뺀다(subtractfeefromamount) — 가진 RVN 이 전부 나가고 남지 않는다.
        node.call("sendtoaddress", json!([st.new_rvn, amount_text(it.sats), "", "", true])).await
    };
    match r {
        Ok(v) => match txid_from(&v) {
            Some(txid) => {
                // 영수증을 못 남겨도 돈은 나갔다 — 기록(모름)이 남아 다시 보내지 않는다.
                let _ = g.complete(&txid);
                it.state = "sent".into();
                it.txid = Some(txid);
            }
            None => it.state = "unsure".into(),
        },
        // 거래를 만들기 전의 번호 붙은 거절만 기록을 지운다(pay_qr 와 같은 근거).
        Err(f) if f.code.is_some_and(crate::pay_qr::definitely_unsent) => {
            let _ = g.abandon_unsent();
            it.state = "failed".into();
            it.why = Some(
                match f.code {
                    Some(-6) => "수수료 RVN이 모자라 보내지 못했어요.",
                    Some(-13) => "지갑이 잠겨 보내지 못했어요.",
                    _ => "노드가 이 보내기를 받지 않았어요. 보내지 않았어요.",
                }
                .into(),
            );
        }
        // 동전이 너무 많아 거래가 커졌다 — 코어는 거래를 만들기 전에 이 말로 거절한다(-4 이지만 만들지 않았다).
        Err(f) if f.message.to_ascii_lowercase().contains("transaction too large") => {
            let _ = g.abandon_unsent();
            it.state = "failed".into();
            it.why = Some("동전이 너무 많아 한 번에 보내지 못했어요. 보내지 않았어요.".into());
        }
        Err(_) => it.state = "unsure".into(),
    }
    Ok(())
}

/// 이번에 옮길 것을 노드에서 다시 읽어 칸을 맞춘다(화면 숫자를 믿지 않는다). 이미 보낸 칸은 그대로 둔다.
async fn plan_node_items(st: &mut MoveState, node: &impl Node) -> Result<(), String> {
    for (name, q) in my_assets(node).await? {
        let open = st.items.iter().any(|i| i.kind == "asset" && i.name == name && matches!(i.state.as_str(), "todo" | "unsure" | "sending" | "manual"));
        if open {
            if let Some(i) = st.items.iter_mut().find(|i| i.kind == "asset" && i.name == name && i.state == "todo") {
                i.sats = q;
            }
            continue;
        }
        let n = st.items.iter().filter(|i| i.kind == "asset" && i.name == name).count();
        let h = hex::encode(&Sha256::digest(name.as_bytes())[..6]);
        let key = if n == 0 { format!("a{h}") } else { format!("a{h}-{}", n + 1) };
        st.items.push(Item {
            kind: "asset".into(),
            name: name.clone(),
            key,
            sats: q,
            state: if manual_asset(&name) { "manual".into() } else { "todo".into() },
            why: manual_asset(&name).then(|| "받는 주소 조건이 붙은 자산이라 자동으로 옮길 수 없어요.".to_string()),
            ..Default::default()
        });
    }
    // 실패했다가 다시 하려는 자산이 지갑에 더는 없으면(다른 곳에서 옮김) 그 칸을 접는다 — 없는 자산을 계속 보내려다
    // RVN 까지 막히지 않게(네온 2차 검토 12-03).
    let held: Vec<String> = my_assets(node).await?.into_iter().map(|(n, _)| n).collect();
    for i in st.items.iter_mut().filter(|i| i.kind == "asset" && i.state == "todo") {
        if !held.contains(&i.name) {
            i.state = "void".into();
        }
    }
    Ok(())
}
async fn plan_rvn_item(st: &mut MoveState, node: &impl Node) -> Result<(), String> {
    if st.items.iter().any(|i| i.kind == "rvn" && matches!(i.state.as_str(), "todo" | "unsure" | "sending")) {
        return Ok(());
    }
    let (bal, _, _) = wallet_money(node).await?;
    if bal == 0 {
        return Ok(());
    }
    st.items.retain(|i| !(i.kind == "rvn" && i.state == "dust"));
    let n = st.items.iter().filter(|i| i.kind == "rvn").count();
    st.items.push(Item {
        kind: "rvn".into(),
        name: "RVN".into(),
        key: if n == 0 { "rvn".into() } else { format!("rvn-{}", n + 1) },
        sats: bal,
        state: if bal <= rvn_dust_line(node).await { "dust".into() } else { "todo".into() },
        ..Default::default()
    });
    Ok(())
}

/// 지갑이 열린 동안 노드에서 단어 → 씨앗. Ok(None) = 12단어 지갑이 아니다(BTC 없음).
/// 옛 씨앗 + 추가 암호(bip39 passphrase)를 걸었었나.
async fn node_seed(node: &impl Node) -> Result<Option<(Seed, bool)>, String> {
    match node.secret("getmywords", json!([])).await {
        Ok(v) => {
            struct Clear(Value);
            impl Drop for Clear {
                fn drop(&mut self) {
                    fn c(v: &mut Value) {
                        match v {
                            Value::String(s) => words::wipe(s),
                            Value::Array(a) => a.iter_mut().for_each(c),
                            Value::Object(o) => o.values_mut().for_each(c),
                            _ => {}
                        }
                    }
                    c(&mut self.0);
                }
            }
            let v = Clear(v);
            let phrase = v.0["word_list"].as_str().ok_or(PASS_SAY)?;
            let extra = v.0["passphrase"].as_str().unwrap_or("");
            if !extra.is_ascii() {
                return Err(PASS_SAY.into());
            }
            let checked = words::check(phrase).map_err(|_| PASS_SAY.to_string())?;
            Ok(Some((Seed(crate::identity::seed_from_words(checked.expose(), extra).ok_or(PASS_SAY)?), !extra.is_empty())))
        }
        // 「12단어 지갑이 아님」은 비밀 통로가 그 이유만 알려 준다 — 보통 통로로 단어를 다시 묻지 않는다(네온 검토 12-03).
        Err(e) if e == crate::raven::SECRET_NOT_MNEMONIC => Ok(None),
        Err(_) => Err(PASS_SAY.into()),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
#[allow(dead_code)]
pub(crate) struct Stats {
    funded: u64,
    spent: u64,
    txs: u64,
    m_funded: u64,
    m_spent: u64,
    m_txs: u64,
}
pub(crate) fn parse_stats(t: &str) -> Option<Stats> {
    let v: Value = serde_json::from_str(t).ok()?;
    let n = |a: &str, b: &str| v[a][b].as_u64();
    Some(Stats {
        funded: n("chain_stats", "funded_txo_sum")?,
        spent: n("chain_stats", "spent_txo_sum")?,
        txs: n("chain_stats", "tx_count")?,
        m_funded: n("mempool_stats", "funded_txo_sum")?,
        m_spent: n("mempool_stats", "spent_txo_sum")?,
        m_txs: n("mempool_stats", "tx_count")?,
    })
}
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) struct Coin {
    pub txid: String,
    pub vout: u32,
    pub value: u64,
    pub chain: u32,
    pub index: u32,
    pub address: String,
}
#[derive(Debug, Default)]
pub(crate) struct BtcScan {
    /// 훑은 주소 전부(받기·거스름).
    pub scanned: Vec<String>,
    /// 두 장부가 같다고 한 확정 동전.
    pub coins: Vec<Coin>,
    /// 대기열(mempool)에 움직임이 있다 — 확정될 때까지 보내지 않는다.
    pub pending: bool,
    /// 확정 잔액(두 장부 일치).
    pub balance: u64,
}
async fn stats_both(l: &impl Ledger, a: &str) -> Result<(Stats, Stats), &'static str> {
    let p = format!("/address/{a}");
    let (x, y) = (l.get(0, &p).await, l.get(1, &p).await);
    match (x.ok().as_deref().and_then(parse_stats), y.ok().as_deref().and_then(parse_stats)) {
        (Some(x), Some(y)) => Ok((x, y)),
        _ => Err(BTC_READ),
    }
}
fn parse_utxos(t: &str) -> Option<Vec<(String, u32, u64, bool)>> {
    let v: Value = serde_json::from_str(t).ok()?;
    let mut out = Vec::new();
    for u in v.as_array()? {
        let txid = u["txid"].as_str().filter(|t| btc::hex64(t))?.to_ascii_lowercase();
        out.push((txid, u["vout"].as_u64()? as u32, u["value"].as_u64()?, u["status"]["confirmed"].as_bool().unwrap_or(false)));
    }
    out.sort();
    Some(out)
}
/// 옛 지갑의 BTC 를 두 장부로 훑는다. 두 곳의 확정 숫자·동전이 하나라도 다르면 멈춘다.
pub(crate) async fn scan_btc(l: &impl Ledger, addrs: &[Vec<String>; 2]) -> Result<BtcScan, &'static str> {
    let mut out = BtcScan::default();
    let mut with_money: Vec<(u32, u32, String)> = Vec::new();
    for (chain, list) in addrs.iter().enumerate() {
        let mut gap = 0;
        let mut done = false;
        for (i, a) in list.iter().enumerate() {
            let (x, y) = stats_both(l, a).await?;
            if (x.funded, x.spent, x.txs) != (y.funded, y.spent, y.txs) {
                return Err(BTC_DIFFER);
            }
            out.scanned.push(a.clone());
            if x.m_txs > 0 || y.m_txs > 0 {
                out.pending = true;
            }
            if x.txs > 0 || x.m_txs > 0 || y.m_txs > 0 {
                gap = 0;
                if x.funded > x.spent {
                    out.balance += x.funded - x.spent;
                    with_money.push((chain as u32, i as u32, a.clone()));
                }
            } else {
                gap += 1;
                if gap >= GAP {
                    done = true;
                    break;
                }
            }
        }
        if !done {
            return Err(BTC_TOO_MANY);
        }
    }
    for (chain, index, a) in with_money {
        let p = format!("/address/{a}/utxo");
        let (x, y) = (l.get(0, &p).await, l.get(1, &p).await);
        let (Some(x), Some(y)) = (x.ok().as_deref().and_then(parse_utxos), y.ok().as_deref().and_then(parse_utxos)) else {
            return Err(BTC_READ);
        };
        if x != y {
            return Err(BTC_DIFFER);
        }
        for (txid, vout, value, confirmed) in x {
            if confirmed {
                out.coins.push(Coin { txid, vout, value, chain, index, address: a.clone() });
            } else {
                out.pending = true;
            }
        }
    }
    let total: u64 = out.coins.iter().map(|c| c.value).sum();
    if total != out.balance {
        // 확정 잔액과 확정 동전 합이 다르면 대기열에서 쓰이는 중이다.
        out.pending = true;
    }
    Ok(out)
}
/// 두 장부의 수수료율(6블록 목표, sat/vB) 중 큰 쪽. 1 ~ 상한.
async fn btc_fee_rate(l: &impl Ledger) -> Result<u64, &'static str> {
    let mut best: Option<f64> = None;
    for h in 0..2 {
        if let Ok(t) = l.get(h, "/fee-estimates").await {
            if let Some(r) = serde_json::from_str::<Value>(&t).ok().and_then(|v| v["6"].as_f64().or_else(|| v["3"].as_f64())) {
                if r.is_finite() && r > 0.0 {
                    best = Some(best.map_or(r, |b: f64| b.max(r)));
                }
            }
        }
    }
    let r = best.ok_or(BTC_READ)?.ceil() as u64;
    Ok(r.clamp(1, btc::MAX_FEE_RATE))
}
pub(crate) enum Sweep {
    /// (거래, 입력 금액들, 수수료, 받는 금액)
    Tx(btc::Tx, Vec<u64>, u64, u64),
    /// 수수료를 빼면 먼지 — 옮기지 못한다.
    Dust,
}
/// 동전 전부 → 받는 곳 하나(거스름 없음). 수수료 = 크기 × 율.
pub(crate) fn sweep_tx(coins: &[Coin], to: &str, net: Net, rate: u64) -> Result<Sweep, &'static str> {
    if coins.is_empty() || coins.len() > MAX_BTC_INPUTS {
        return Err(BTC_TOO_MANY);
    }
    let script = btc::script_for(to, net).ok_or(BTC_READ)?;
    let fee = btc::estimate_vbytes(coins.len(), &[script.len()]) * rate;
    if fee > btc::MAX_FEE_SATS {
        return Err(BTC_FEE_CAP);
    }
    let total: u64 = coins.iter().map(|c| c.value).sum();
    let Some(amount) = total.checked_sub(fee).filter(|a| *a >= btc::DUST_SATS) else {
        return Ok(Sweep::Dust);
    };
    let mut inputs = Vec::with_capacity(coins.len());
    for c in coins {
        inputs.push(btc::TxIn { txid: btc::txid_bytes(&c.txid).ok_or(BTC_READ)?, vout: c.vout, sequence: btc::SEQ_RBF });
    }
    let tx = btc::Tx { version: 2, inputs, outputs: vec![btc::TxOut { value: amount, script }], locktime: 0 };
    Ok(Sweep::Tx(tx, coins.iter().map(|c| c.value).collect(), fee, amount))
}
/// 동전마다 씨앗에서 열쇠를 뽑아 주소가 같은지 보고 서명. 다르면 서명하지 않는다.
fn sign_sweep(seed: &[u8; 64], coins: &[Coin], tx: &btc::Tx, net: Net) -> Option<(String, String)> {
    let mut keys: Vec<([u8; 32], u64)> = Vec::with_capacity(coins.len());
    let r = (|| {
        for c in coins {
            let k = crate::identity::derive(seed, &btc::key_path(net, c.chain, c.index))?;
            keys.push((k, c.value));
            if btc::p2wpkh_address(&btc::pubkey_of(&k)?, net) != c.address {
                return None;
            }
        }
        btc::sign_all(tx, &keys)
    })();
    for (k, _) in keys.iter_mut() {
        wipe_bytes(k);
    }
    r
}
fn btc_net_of(st: &MoveState) -> Net {
    if st.btc_net == "test" { Net::Test } else { Net::Main }
}
fn signed_path(dir: &Path, st: &MoveState, it: &Item) -> PathBuf {
    dir.join(format!("{}.signed", lane(st, it)))
}

/// BTC 준비: 옛 단어의 주소를 훑고, 옮길 것이 있으면 서명본을 칸 옆에 보존한다(아직 올리지 않는다).
async fn prepare_btc(dir: &Path, st: &mut MoveState, node: &impl Node, l: &impl Ledger, btc_ok: bool) -> Result<(), String> {
    // 이미 서명본이 있거나 결과 모름이면 새로 서명하지 않는다.
    if st.items.iter().any(|i| i.kind == "btc" && matches!(i.state.as_str(), "todo" | "unsure" | "sending" | "ready")) {
        return Ok(());
    }
    // 앞서 올린 BTC 가 아직 두 장부 모두에서 블록에 들지 않았으면 새로 훑지 않는다 — 그 동전이 아직 「안 쓰임」으로
    // 보일 수 있어서다(한 장부만 받은 때). 확정된 뒤에 남은 것만 다시 옮긴다.
    for it in st.items.iter().filter(|i| i.kind == "btc" && i.state == "sent") {
        if !btc_confirmed(l, it.txid.as_deref().unwrap_or("")).await {
            return Ok(());
        }
    }
    let net = btc_net_of(st);
    let Some((seed, has_extra)) = node_seed(node).await? else {
        st.no_btc = true;
        st.old_hd = false;
        return Ok(());
    };
    st.old_hd = true;
    // 추가 암호를 걸었던 지갑은 12단어만으로 옛 주소를 다시 못 만든다 — 영구 삭제 확인을 할 수 없으니 보관만(네온 3차 검토).
    st.old_rvn0 = if has_extra { None } else { words::address_at(&seed.0, 0, 0, rvn_version(&st.chain)) };
    let mut addrs: [Vec<String>; 2] = [Vec::new(), Vec::new()];
    for (c, list) in addrs.iter_mut().enumerate() {
        for i in 0..BTC_DERIVE {
            list.push(btc_addr(&seed.0, net, c as u32, i).ok_or(PASS_SAY)?);
        }
    }
    drop(seed);
    let scan = scan_btc(l, &addrs).await?;
    for a in &scan.scanned {
        if !st.btc_addrs.contains(a) {
            st.btc_addrs.push(a.clone());
        }
    }
    st.btc_scanned = true;
    if scan.coins.is_empty() {
        if scan.pending {
            return Err("들어오거나 나가는 중인 비트코인이 있어요. 확정된 뒤(보통 10~60분) 다시 눌러 주세요. 아직 아무것도 보내지 않았어요.".into());
        }
        return Ok(());
    }
    if scan.pending {
        return Err("들어오거나 나가는 중인 비트코인이 있어요. 확정된 뒤(보통 10~60분) 다시 눌러 주세요. 아직 아무것도 보내지 않았어요.".into());
    }
    let rate = btc_fee_rate(l).await?;
    let n = st.items.iter().filter(|i| i.kind == "btc").count();
    let key = if n == 0 { "btc".to_string() } else { format!("btc-{}", n + 1) };
    match sweep_tx(&scan.coins, &st.new_btc, net, rate)? {
        Sweep::Dust => {
            st.items.retain(|i| !(i.kind == "btc" && i.state == "dust"));
            st.items.push(Item { kind: "btc".into(), name: "BTC".into(), key, sats: scan.balance, state: "dust".into(), ..Default::default() });
        }
        Sweep::Tx(tx, _, fee, amount) => {
            let (seed, _) = node_seed(node).await?.ok_or(PASS_SAY)?;
            let (hex_tx, txid) = sign_sweep(&seed.0, &scan.coins, &tx, net).ok_or(PASS_SAY)?;
            drop(seed);
            // 화면이 미리 금액·수수료를 보이지 못했으면(비트코인 지갑을 연 적 없음) 「준비됨」으로 두고 사람이 한 번 더 누른다.
            let state = if btc_ok { "todo" } else { "ready" };
            let it = Item { kind: "btc".into(), name: "BTC".into(), key, sats: amount, state: state.into(), txid: Some(txid.clone()), fee, ..Default::default() };
            let body = serde_json::to_vec(&json!({ "hex": hex_tx, "txid": txid })).unwrap_or_default();
            guard::atomic_write(&signed_path(dir, st, &it), &body).map_err(|_| "서명본을 적지 못했어요. 아무것도 보내지 않았어요.".to_string())?;
            st.items.push(it);
        }
    }
    Ok(())
}

/// 보존한 서명본을 올린다(같은 서명본만 — 새로 서명하지 않는다).
async fn send_btc_item(dir: &Path, st: &MoveState, it: &mut Item, l: &impl Ledger) -> Result<(), String> {
    let lane = lane(st, it);
    let intent = intent(st, it);
    if let Ok(Some(t)) = guard::receipt(dir, &lane, &st.id, &intent) {
        it.state = "sent".into();
        it.txid = Some(t);
        return Ok(());
    }
    let signed: Value = std::fs::read(signed_path(dir, st, it)).ok().and_then(|b| serde_json::from_slice(&b).ok()).ok_or(UNSURE_SAY)?;
    let (Some(hex_tx), Some(txid)) = (signed["hex"].as_str(), signed["txid"].as_str().filter(|t| btc::hex64(t))) else {
        it.state = "unsure".into();
        return Ok(());
    };
    // 기록 — 처음이면 새로, 앞서 결과를 모른 채 남았으면 그 기록 그대로(같은 서명본이라 두 번 나갈 수 없다).
    let g = if guard::pending(dir, &lane).is_some() {
        None
    } else {
        match guard::begin(dir, &lane, &st.id, &intent) {
            Ok(guard::Begin::Done(t)) => {
                it.state = "sent".into();
                it.txid = Some(t);
                return Ok(());
            }
            Ok(guard::Begin::New(g)) => Some(g),
            Err(_) => {
                it.state = "unsure".into();
                return Ok(());
            }
        }
    };
    match l.broadcast(hex_tx, txid).await {
        Cast::Sent(_) | Cast::Known => {
            match g {
                Some(g) => {
                    let _ = g.complete(txid);
                }
                None => {
                    let _ = guard::settle_pending(dir, &lane, &st.id, &intent, Some(txid));
                }
            }
            it.state = "sent".into();
            it.txid = Some(txid.to_string());
        }
        // 두 장부 모두 분명히 거절 — 이 서명본은 어디에도 없다. 버리고 다음에 새로 훑는다.
        Cast::Rejected => {
            match g {
                Some(g) => {
                    let _ = g.abandon_unsent();
                }
                None => {
                    let _ = guard::settle_pending(dir, &lane, &st.id, &intent, None);
                }
            }
            let _ = std::fs::remove_file(signed_path(dir, st, it));
            it.state = "failed".into();
            it.why = Some("비트코인 장부가 이 거래를 받지 않았어요. 돈은 나가지 않았어요. 「이어 하기」로 다시 해 주세요.".into());
        }
        Cast::Unsure => it.state = "unsure".into(),
    }
    Ok(())
}

/// 앞서 올렸는데 아직 블록에 안 든 BTC — 보존한 **같은 서명본**을 다시 올린다(대기열에서 빠졌을 때). 결과는 보지 않는다.
async fn rebroadcast_sent_btc(dir: &Path, st: &MoveState, l: &impl Ledger) {
    for it in st.items.iter().filter(|i| i.kind == "btc" && i.state == "sent") {
        let Some(t) = it.txid.as_deref() else { continue };
        if btc_confirmed(l, t).await {
            continue;
        }
        let signed: Option<Value> = std::fs::read(signed_path(dir, st, it)).ok().and_then(|b| serde_json::from_slice(&b).ok());
        if let Some(v) = signed {
            if let (Some(h), Some(x)) = (v["hex"].as_str(), v["txid"].as_str()) {
                if x == t {
                    let _ = l.broadcast(h, x).await;
                }
            }
        }
    }
}

/// 이번 보내기가 멈춘 까닭: 못 보낸 칸의 이유, 아니면 BTC 를 못 옮긴 이유.
fn stop_reason(st: &MoveState) -> Option<String> {
    st.items
        .iter()
        .find(|i| i.state == "failed")
        .map(|i| i.why.clone().unwrap_or_else(|| "보내지 못한 것이 있어요. 보내지 않았어요.".into()))
        .or_else(|| st.btc_why.clone())
}
/// 노드·장부로 나간(또는 나갔을 수 있는) 칸이 있나.
/// 🔴 칸 상태 글자만 보지 않는다 — 보내기 기록(대기 기록·영수증)이 사실이다. 올리는 순간 앱이 죽어 칸이 todo 로
/// 남았어도 기록이 있으면 「나갔을 수 있음」이다(페이블 5차 검토 12-03).
fn went_out(dir: &Path, st: &MoveState) -> bool {
    st.items.iter().any(|i| {
        let lane = lane(st, i);
        matches!(i.state.as_str(), "sent" | "unsure" | "sending")
            || guard::pending(dir, &lane).is_some()
            || dir.join(format!("{lane}.pending")).exists()
            || dir.join(format!("{lane}-{}.done", st.id)).exists()
    })
}
/// 다 끝났나: 모든 칸이 끝 상태이고, BTC 를 못 옮긴 이유가 남아 있지 않다.
fn settled(st: &MoveState) -> bool {
    st.btc_why.is_none() && st.items.iter().all(|i| matches!(i.state.as_str(), "sent" | "dust" | "manual" | "void"))
}

/// 옮기기 전부: 남은 것 닫기 → 지갑 한 번 열기 → BTC 서명 준비 → 자산 → RVN → BTC 올리기 → 잠그기.
/// 🔴 받는 곳을 상태 파일에서 그대로 믿지 않는다 — 보내기 직전 **새 단어에서 주소를 다시 뽑아** 같은지 본다
/// (파일만 바꿀 수 있는 프로그램이 주소를 바꿔 두면 암호를 넣는 순간 그쪽으로 간다 — 페이블 검토 12-03).
/// 단어가 메모리에 없으면(앱을 다시 켬) 사람이 넣은 12단어로 같은 확인을 하고, 맞으면 다시 쥔다.
fn check_destination(st: &MoveState, typed: Option<String>) -> Result<(), String> {
    let phrase = match held_for(&st.id) {
        Some(p) => p,
        None => {
            let mut t = typed.ok_or(WORDS_GONE)?;
            let c = words::check(&t);
            words::wipe(&mut t);
            c.map_err(|p| p.message())?
        }
    };
    let (rvn, b) = new_addresses(&phrase, &st.chain, btc_net_of(st)).ok_or("주소를 만들지 못했어요.")?;
    if rvn != st.new_rvn || b != st.new_btc {
        return Err(OTHER_WORDS.into());
    }
    if held_for(&st.id).is_none() {
        if let Ok(mut g) = HELD.lock() {
            *g = Some((st.id.clone(), phrase));
        }
    }
    Ok(())
}
const OTHER_WORDS: &str = "넣은 단어가 이번에 만든 새 지갑의 단어와 맞지 않아요. 아무것도 보내지 않았어요.";

pub(crate) async fn run_with(app_dir: &Path, node: &impl Node, l: &impl Ledger, pass: crate::sales_account::Text, typed: Option<String>, btc_ok: bool) -> Result<Value, String> {
    let mut st = read_state(app_dir).ok_or("이사 기록이 없어요.")?;
    if !matches!(st.stage.as_str(), "ready" | "moving" | "moved") {
        return Err("지금은 옮길 수 없는 단계예요.".into());
    }
    check_destination(&st, typed)?;
    let dir = app_dir.join("payouts");
    // 0. 결과를 모르는 노드 보내기를 먼저 사실로 닫는다(읽기만 — 암호를 열기 전에).
    // 칸 목록을 비우지 않고 하나씩 — 다른 칸이 가진 거래 번호(used)를 보고 가린다(네온 5차 검토 12-03).
    for k in 0..st.items.len() {
        if st.items[k].kind == "btc" || !matches!(st.items[k].state.as_str(), "unsure" | "sending") {
            continue;
        }
        let mut it = st.items[k].clone();
        resolve_node_item(&dir, &st, &mut it, node).await?;
        st.items[k] = it;
    }
    // 앞서 「안 보냄」이 확실한 칸은 다시 한다. BTC 는 서명본을 버렸으니 그 칸은 접고(void) 새로 훑는다.
    for it in st.items.iter_mut().filter(|i| i.state == "failed") {
        it.state = if it.kind == "btc" { "void".into() } else { "todo".into() };
        it.why = None;
    }
    write_state(app_dir, &mut st)?;
    if st.items.iter().any(|i| i.kind != "btc" && i.state == "unsure") {
        return Err(UNSURE_SAY.into());
    }
    // 노드가 덜 따라왔거나 잠근 동전이 있으면 보내지 않는다(미리보기 뒤에 바뀌었을 수 있다).
    if !node_synced(node).await? {
        return Err(SYNC_SAY.into());
    }
    if locked_coins(node).await {
        return Err(LOCKED_SAY.into());
    }
    // 1. 지갑을 한 번 연다 — 늘 다시 잠근다.
    let _ = node.call("walletlock", json!([])).await;
    let opened = node.secret("walletpassphrase", json!([pass.0, UNLOCK_SECS])).await;
    drop(pass);
    if opened.is_err() {
        let _ = node.call("walletlock", json!([])).await;
        return Err(PASS_SAY.into());
    }
    let mut result = run_unlocked(app_dir, &dir, &mut st, node, l, btc_ok).await;
    let _ = node.call("walletlock", json!([])).await;
    // 못 보낸 칸(RVN 동전 과다·BTC 거절 등)이나 BTC 를 못 옮긴 이유가 있으면 「멈춤」이다 — 그 이유를 그대로 돌려준다.
    if result.is_ok() {
        if let Some(why) = stop_reason(&st) {
            result = Err(why);
        }
    }
    st.why = result.as_ref().err().cloned();
    // 🔴 도중에 멈췄으면(아직 계획도 못 한 칸이 있을 수 있다) 「옮김」으로 넘기지 않는다(네온 검토 12-03).
    // 아무것도 안 나간 채 멈췄으면 요약(ready)으로 되돌린다 — 그만두기·다시 하기가 열려 있게(페이블 4차 검토 12-03).
    st.stage = if result.is_ok() && settled(&st) {
        "moved".into()
    } else if result.is_err() && !went_out(&dir, &st) {
        "ready".into()
    } else {
        "moving".into()
    };
    write_state(app_dir, &mut st)?;
    result?;
    if st.items.iter().any(|i| i.state == "unsure") {
        return Err(UNSURE_SAY.into());
    }
    Ok(status_value(&st))
}

async fn run_unlocked(app_dir: &Path, dir: &Path, st: &mut MoveState, node: &impl Node, l: &impl Ledger, btc_ok: bool) -> Result<(), String> {
    if st.start_height.is_none() {
        let h = node.call("getblockcount", json!([])).await.map_err(|_| NODE_SAY.to_string())?.as_u64().ok_or(NODE_SAY)?;
        st.start_height = Some(h);
    }
    if st.rvn_addrs.is_empty() {
        // 받은 주소 + 거스름 주소(묶음) — 지우기 직전 노드 주소 색인으로 다시 본다.
        let mut all: Vec<String> = Vec::new();
        if let Ok(v) = node.call("listreceivedbyaddress", json!([0, true])).await {
            all.extend(v.as_array().map(|a| a.iter().filter_map(|e| e["address"].as_str().map(str::to_string)).collect::<Vec<_>>()).unwrap_or_default());
        }
        if let Ok(v) = node.call("listaddressgroupings", json!([])).await {
            for g in v.as_array().into_iter().flatten() {
                for e in g.as_array().into_iter().flatten() {
                    if let Some(a) = e.get(0).and_then(Value::as_str) {
                        all.push(a.to_string());
                    }
                }
            }
        }
        all.sort();
        all.dedup();
        all.truncate(4000);
        st.rvn_addrs = all;
    }
    st.stage = "moving".into();
    write_state(app_dir, st)?;
    // 2. BTC 서명본 준비(보내기 전에). 🔴 BTC 장부 문제는 RVN·자산 이사를 막지 않는다 — BTC 만 「아직」으로 두고
    //    이유를 적는다(급한 보안 이사에서 바깥 장부 하나에 묶이지 않게). 0 확인은 BTC 를 훑기 전에는 통과하지 않는다.
    st.btc_why = prepare_btc(dir, st, node, l, btc_ok).await.err();
    // 다시 해도 풀리지 않는 BTC 문제(주소를 너무 많이 씀 · 옛 씨앗을 못 읽음)면 아무것도 보내기 전에 멈춘다 —
    // RVN·자산만 건너가고 0 확인에서 영영 막히지 않게(네온 3차 검토 12-03).
    if st.btc_why.as_deref().is_some_and(|w| w == BTC_TOO_MANY || w == PASS_SAY) && !st.items.iter().any(|i| i.state == "sent") {
        let why = st.btc_why.clone().unwrap_or_default();
        return Err(if why == BTC_TOO_MANY { BTC_TOO_MANY_STOP.to_string() } else { why });
    }
    write_state(app_dir, st)?;
    // 3. 자산 먼저(수수료가 RVN 에서 나간다).
    plan_node_items(st, node).await?;
    write_state(app_dir, st)?;
    for k in 0..st.items.len() {
        if st.items[k].kind != "asset" || st.items[k].state != "todo" {
            continue;
        }
        let mut it = st.items[k].clone();
        it.state = "sending".into();
        st.items[k] = it.clone();
        write_state(app_dir, st)?;
        send_node_item(dir, st, &mut it, node).await?;
        st.items[k] = it;
        write_state(app_dir, st)?;
        if st.items[k].state == "unsure" {
            return Err(UNSURE_SAY.into());
        }
    }
    // 자산 하나라도 못 보냈으면 RVN 을 쓸어 보내지 않는다 — 그 자산을 다시 보낼 수수료가 옛 지갑에 남아야 한다(네온 검토 12-03).
    if st.items.iter().any(|i| i.kind == "asset" && matches!(i.state.as_str(), "todo" | "failed" | "unsure" | "sending")) {
        return Err("자산 하나를 못 보냈어요. 그 자산을 옮길 수수료 때문에 RVN은 아직 옛 지갑에 두었어요. 「남은 것만 이어 하기」로 다시 해 주세요.".into());
    }
    // 4. RVN 전부(자산 수수료를 뺀 뒤의 잔액).
    plan_rvn_item(st, node).await?;
    write_state(app_dir, st)?;
    for k in 0..st.items.len() {
        if st.items[k].kind != "rvn" || st.items[k].state != "todo" {
            continue;
        }
        let mut it = st.items[k].clone();
        // 보낼 때의 잔액으로 다시 맞춘다(화면 숫자·앞 계획을 믿지 않는다).
        let (bal, _, _) = wallet_money(node).await?;
        if bal <= rvn_dust_line(node).await {
            it.sats = bal;
            it.state = "dust".into();
            st.items[k] = it;
            continue;
        }
        it.sats = bal;
        it.state = "sending".into();
        st.items[k] = it.clone();
        write_state(app_dir, st)?;
        send_node_item(dir, st, &mut it, node).await?;
        st.items[k] = it;
        write_state(app_dir, st)?;
        if st.items[k].state == "unsure" {
            return Err(UNSURE_SAY.into());
        }
    }
    // 5. BTC 올리기(앞서 올렸는데 아직 블록에 안 든 것은 같은 서명본을 다시 올린다).
    rebroadcast_sent_btc(dir, st, l).await;
    for k in 0..st.items.len() {
        if st.items[k].kind != "btc" || !matches!(st.items[k].state.as_str(), "todo" | "unsure" | "sending") {
            continue;
        }
        // 올리기 전에 「보내는 중」을 적는다 — 올리는 순간 앱이 죽어도 「안 나감」으로 읽히지 않게.
        let mut it = st.items[k].clone();
        st.items[k].state = "sending".into();
        write_state(app_dir, st)?;
        send_btc_item(dir, st, &mut it, l).await?;
        st.items[k] = it;
        write_state(app_dir, st)?;
    }
    Ok(())
}

/// 「준비됨」 BTC(금액·수수료를 사람이 본 뒤) — 보존한 서명본을 올린다. 암호가 필요 없다(이미 서명했다).
pub(crate) async fn btc_go_with(app_dir: &Path, l: &impl Ledger) -> Result<Value, String> {
    let mut st = read_state(app_dir).ok_or("이사 기록이 없어요.")?;
    if !matches!(st.stage.as_str(), "moving" | "moved") {
        return Err("지금은 비트코인을 옮길 단계가 아니에요.".into());
    }
    let dir = app_dir.join("payouts");
    for k in 0..st.items.len() {
        if st.items[k].kind != "btc" || st.items[k].state != "ready" {
            continue;
        }
        let mut it = st.items[k].clone();
        it.state = "sending".into();
        st.items[k] = it.clone();
        write_state(app_dir, &mut st)?;
        it.state = "todo".into();
        send_btc_item(&dir, &st, &mut it, l).await?;
        st.items[k] = it;
        write_state(app_dir, &mut st)?;
    }
    st.stage = if settled(&st) { "moved".into() } else { "moving".into() };
    write_state(app_dir, &mut st)?;
    if st.items.iter().any(|i| i.state == "unsure") {
        return Err(UNSURE_SAY.into());
    }
    // 두 장부가 거절했으면 그 이유를 보인다(확인 단계로 넘기지 않는다).
    if let Some(why) = st.items.iter().find(|i| i.kind == "btc" && i.state == "failed").map(|i| i.why.clone().unwrap_or_default()) {
        return Err(why);
    }
    Ok(status_value(&st))
}

// ── 4. 체인에서 0 확인 ────────────────────────────────────────────────

/// 두 장부가 모두 이 거래를 블록에서 봤나.
async fn btc_confirmed(l: &impl Ledger, txid: &str) -> bool {
    let p = format!("/tx/{txid}/status");
    let mut n = 0;
    for h in 0..2 {
        if let Ok(t) = l.get(h, &p).await {
            if serde_json::from_str::<Value>(&t).ok().and_then(|v| v["confirmed"].as_bool()) == Some(true) {
                n += 1;
            }
        }
    }
    n == 2
}
/// 저장한 옛 BTC 주소에 남은 확정 잔액(두 장부 일치) · 대기열 움직임.
/// 옛 BTC 주소들: (확정 잔액, 대기열에 움직임이 있나). 두 장부가 같아야.
async fn btc_left(l: &impl Ledger, addrs: &[String]) -> Result<(u64, bool), &'static str> {
    btc_left_full(l, addrs).await.map(|(a, b, _)| (a, b))
}
/// 위 + 대기열에서 나가는 중인 금액(두 장부 중 작은 쪽).
async fn btc_left_full(l: &impl Ledger, addrs: &[String]) -> Result<(u64, bool, u64), &'static str> {
    let mut left = 0;
    let mut moving = false;
    let mut leaving = 0u64;
    for a in addrs {
        let (x, y) = stats_both(l, a).await?;
        if (x.funded, x.spent) != (y.funded, y.spent) {
            return Err(BTC_DIFFER);
        }
        left += x.funded.saturating_sub(x.spent);
        moving |= x.m_txs > 0 || y.m_txs > 0;
        leaving += x.m_spent.min(y.m_spent);
    }
    Ok((left, moving, leaving))
}

pub(crate) async fn verify_with(app_dir: &Path, node: &impl Node, l: &impl Ledger, sales_left: impl Into<Sales>) -> Result<Value, String> {
    let sales_left: Sales = sales_left.into();
    let mut st = read_state(app_dir).ok_or("이사 기록이 없어요.")?;
    if !matches!(st.stage.as_str(), "moved" | "verified" | "moving") {
        return Err("지금은 확인할 단계가 아니에요.".into());
    }
    let mut remaining: Vec<Value> = Vec::new();
    let mut dust: Vec<Value> = Vec::new();
    let mut waiting = 0u32;
    // 기록(블록)을 기다리는 칸 — 화면이 줄마다 「기록 기다림 / 기록됨」을 가른다.
    let mut pending: Vec<String> = Vec::new();
    match sales_left {
        Sales::Left(s) if s > 0 => remaining.push(json!({ "kind": "sales", "name": "판매 계정", "amount": amount_text(s) })),
        Sales::Unread => remaining.push(json!({ "kind": "check", "name": "판매 계정", "amount": "", "why": SALES_UNREAD })),
        _ => {}
    }
    // 노드가 덜 따라왔으면 옛 지갑이 0 으로 잘못 보일 수 있다 — 0 이라고 말하지 않는다.
    if !node_synced(node).await? {
        remaining.push(json!({ "kind": "check", "name": "RVN", "amount": "", "why": SYNC_SAY }));
    }
    // 잠가 둔 동전은 잔액에 안 잡힌다 — 0 이라 하지 않는다.
    if locked_coins(node).await {
        remaining.push(json!({ "kind": "check", "name": "RVN", "amount": "", "why": LOCKED_SAY }));
    }
    // RVN · 자산 — 이 노드 지갑(옛 지갑)이 체인에서 본 것.
    let (bal, incoming, _) = wallet_money(node).await?;
    let line = rvn_dust_line(node).await;
    if bal > line {
        remaining.push(json!({ "kind": "rvn", "name": "RVN", "amount": amount_text(bal) }));
    } else if bal > 0 && incoming == 0 {
        dust.push(json!({ "kind": "rvn", "name": "RVN", "amount": amount_text(bal) }));
    }
    // 들어오는 중인 RVN — 확정되면 그때 옮긴다. 지금 암호를 넣어도 할 일이 없으니 기다림으로 센다.
    if incoming > 0 {
        waiting += 1;
        remaining.push(json!({ "kind": "incoming", "name": "RVN", "amount": amount_text(incoming), "why": "들어오는 중이에요. 확정되면 「남은 것만 이어 하기」로 옮겨요." }));
    }
    let mut manual_left = false;
    for (n, q) in my_assets(node).await? {
        if manual_asset(&n) {
            // 받는 주소 조건이 붙은 자산 — 자동으로 못 옮긴다. 먼지처럼 사람이 「두고 간다」를 확인해야 넘어간다.
            manual_left = true;
            dust.push(json!({ "kind": "asset", "name": n, "amount": amount_text(q), "manual": true }));
        } else {
            remaining.push(json!({ "kind": "asset", "name": n, "amount": amount_text(q) }));
        }
    }
    // 보낸 거래가 블록에 들었나. 거래 번호를 모르는 자산 칸(자산이 지갑을 떠난 것으로 닫음)은 자산 0 이 증거다.
    for it in st.items.iter().filter(|i| i.state == "sent" && i.kind != "btc") {
        let Some(t) = &it.txid else { continue };
        let conf = node.call("gettransaction", json!([t])).await.ok().and_then(|v| v["confirmations"].as_i64()).unwrap_or(0);
        if conf < 1 {
            waiting += 1;
            pending.push(it.key.clone());
        }
    }
    // BTC — 두 장부가 같은 답이어야. 옛 BTC 를 끝까지 훑지 못했으면(장부 문제) 0 이라고 말하지 않는다.
    if !st.no_btc && !st.btc_scanned {
        remaining.push(json!({ "kind": "btc", "name": "BTC", "amount": "", "why": st.btc_why.clone().unwrap_or_else(|| BTC_READ.to_string()) }));
    }
    let btc_read = if st.btc_addrs.is_empty() { None } else { Some(btc_left_full(l, &st.btc_addrs).await) };
    if let Some(Err(e)) = &btc_read {
        // 장부를 잠깐 못 읽었다 — 보낸 것은 그대로다. 「0」이라 하지 않고 1분 뒤 다시 본다.
        waiting += 1;
        remaining.push(json!({ "kind": "check", "name": "BTC", "amount": "", "why": if *e == BTC_DIFFER { BTC_LEDGER_LAG } else { BTC_LEDGER_RETRY } }));
    }
    if let Some(Ok((left, moving, leaving))) = btc_read {
        // 보낸 BTC 가 아직 블록에 안 들었다 — 확정 잔액은 그대로 보이지만 전부 대기열에서 나가는 중이면 「남은 것」이 아니라 기다림이다.
        let sent_pending = st.items.iter().any(|i| i.kind == "btc" && i.state == "sent");
        let left = if sent_pending && left > 0 && left <= leaving { 0 } else { left };
        let dust_btc = st.items.iter().filter(|i| i.kind == "btc" && i.state == "dust").map(|i| i.sats).max().unwrap_or(0);
        if moving {
            waiting += 1;
        }
        if left > 0 && left <= dust_btc {
            dust.push(json!({ "kind": "btc", "name": "BTC", "amount": amount_text(left) }));
        } else if left > 0 {
            remaining.push(json!({ "kind": "btc", "name": "BTC", "amount": amount_text(left) }));
        }
        for it in st.items.iter().filter(|i| i.kind == "btc" && i.state == "sent") {
            if !it.txid.as_deref().is_some_and(|t| btc::hex64(t)) || !btc_confirmed(l, it.txid.as_deref().unwrap_or("")).await {
                waiting += 1;
                pending.push(it.key.clone());
            }
        }
    }
    let open = st.items.iter().any(|i| matches!(i.state.as_str(), "todo" | "unsure" | "sending" | "failed" | "ready"));
    // 「두고 간다」 확인은 그때 본 목록에만 묶인다 — 새로 생긴 먼지·자산은 다시 묻는다.
    st.dust_seen = dust.iter().map(|d| format!("{}:{}:{}", d["kind"].as_str().unwrap_or(""), d["name"].as_str().unwrap_or(""), d["amount"].as_str().unwrap_or(""))).collect();
    st.dust_ok = !st.dust_seen.is_empty() && st.dust_seen.iter().all(|k| st.dust_acked.contains(k));
    let ok = remaining.is_empty() && waiting == 0 && !open && (dust.is_empty() || st.dust_ok);
    if ok {
        st.left_assets = manual_left;
        st.stage = "verified".into();
    } else if st.stage == "verified" {
        st.stage = "moved".into();
    }
    write_state(app_dir, &mut st)?;
    let keys: Vec<&str> = pending.iter().map(String::as_str).collect();
    let pending_names: Vec<&str> = st.items.iter().filter(|i| keys.contains(&i.key.as_str())).map(|i| i.name.as_str()).collect();
    Ok(json!({ "ok": ok, "remaining": remaining, "dust": dust, "dustOk": st.dust_ok, "waiting": waiting, "pending": pending_names, "pendingKeys": keys, "open": open, "btcWhy": st.btc_why, "state": status_value(&st) }))
}

pub(crate) fn dust_ok_with(app_dir: &Path) -> Result<Value, String> {
    let mut st = read_state(app_dir).ok_or("이사 기록이 없어요.")?;
    if !matches!(st.stage.as_str(), "moving" | "moved" | "verified") {
        return Err("지금은 확인할 단계가 아니에요.".into());
    }
    st.dust_acked = st.dust_seen.clone();
    st.dust_ok = !st.dust_acked.is_empty();
    write_state(app_dir, &mut st)?;
    Ok(json!({ "dustOk": true }))
}

// ── 5. 새 단어 한 번 더 확인 → 새 지갑으로 바꾸기 ──────────────────────

pub(crate) async fn switch_with(
    ctx: &crate::words_restore::Ctx,
    node: &impl Node,
    l: &impl Ledger,
    answers: Option<Vec<String>>,
    typed: Option<String>,
    sales_left: impl Into<Sales>,
) -> Result<Value, String> {
    let app_dir = ctx.app_dir.clone();
    let st = read_state(&app_dir).ok_or("이사 기록이 없어요.")?;
    let phrase = match (held_for(&st.id), typed) {
        (Some(p), _) => {
            let mut a = answers.unwrap_or_default();
            let wrong = wrong_positions(&p, &ASK_SWITCH, &a);
            a.iter_mut().for_each(words::wipe);
            if !wrong.is_empty() {
                return Ok(json!({ "ok": false, "wrong": wrong }));
            }
            p
        }
        (None, Some(mut t)) => {
            let c = words::check(&t);
            words::wipe(&mut t);
            let p = c.map_err(|p| p.message())?;
            let (rvn, _) = new_addresses(&p, &st.chain, btc_net_of(&st)).ok_or("주소를 만들지 못했어요.")?;
            if rvn != st.new_rvn {
                return Ok(json!({ "ok": false, "other": true }));
            }
            p
        }
        (None, None) => return Err(WORDS_GONE.into()),
    };
    // 단어가 맞은 뒤에 바로 앞에서 다시 본다 — 화면이 본 「0」을 믿지 않는다.
    let v = verify_with(&app_dir, node, l, sales_left).await?;
    if v["ok"].as_bool() != Some(true) {
        return Err("옛 지갑에 아직 남은 것이 있거나 확정을 기다리는 중이에요. 확인이 끝난 뒤에 바꿀 수 있어요.".into());
    }
    let mut st = read_state(&app_dir).ok_or("이사 기록이 없어요.")?;
    if !crate::words_restore::try_busy() {
        return Err("복구 단어 되살리기가 진행 중이에요.".into());
    }
    st.stage = "switching".into();
    st.why = None;
    write_state(&app_dir, &mut st)?;
    let opts = crate::words_restore::Opts {
        confirm: crate::words_restore::PHRASE_ASIDE.into(),
        rescan: "now".into(),
        prune_reindex: false,
        file: false,
        // 이사 거래가 든 블록부터 — 조금 앞에서 시작한다.
        rescan_from: Some(st.start_height.unwrap_or(0).saturating_sub(6)),
        tail: "before-move",
        moved: true,
    };
    let r = crate::words_restore::run_flow(ctx, phrase, crate::words_restore::Secret::new(String::new()), opts).await;
    crate::words_restore::release_busy();
    let mut st = read_state(&app_dir).ok_or("이사 기록이 없어요.")?;
    // 이번 이사의 되살리기 기록만 믿는다 — 지난 이사 기록이 남아 있을 수 있다(되살리기 기록의 첫 주소 = 새 지갑 첫 주소).
    let rs = crate::words_restore::read_state(&app_dir).filter(|s| s.first.as_deref() == Some(st.new_rvn.as_str()));
    match r {
        Ok(_) => {
            forget_words();
            st.aside = rs.as_ref().and_then(|s| s.aside.clone()).filter(|a| aside_ok(a));
            // 옮긴 돈 찾기(rescan)까지 끝나야 「바꿈」이다. 멈췄으면 되살리기 화면에서 이어 찾는다(페이블 2차 검토 12-03).
            if rs.as_ref().is_some_and(|s| s.stage == "done") {
                st.stage = "switched".into();
                st.why = None;
                write_state(&app_dir, &mut st)?;
                return Ok(json!({ "ok": true, "state": status_value(&st) }));
            }
            st.stage = "switching".into();
            st.why = Some(RESCAN_LEFT.into());
            write_state(&app_dir, &mut st)?;
            Err(RESCAN_LEFT.into())
        }
        Err(e) => {
            // 옆에 두기 전 실패면 아무것도 안 바뀌었다 — 확인 단계로 돌아간다. 뒤면 되살리기 화면에서 이어 한다.
            let aside_done = rs.as_ref().is_some_and(|s| s.aside.as_deref().is_some_and(aside_ok));
            st.stage = if aside_done { "switching".into() } else { "verified".into() };
            st.why = Some(e.clone());
            write_state(&app_dir, &mut st)?;
            Err(e)
        }
    }
}

// ── 6. 옛 지갑 영구 삭제 (따로 · 경고 · 남은 돈 있으면 막음) ──────────────

const PURGE_NOT_HD: &str = "옛 지갑은 12단어 지갑이 아니라서, 지우면 옛 주소로 들어오는 돈을 영영 찾을 수 없어요. 보관만 해요.";

pub(crate) async fn purge_with(ctx: &crate::words_restore::Ctx, node: &impl Node, l: &impl Ledger, confirm: String, old_words: Option<String>) -> Result<Value, String> {
    let mut st = read_state(&ctx.app_dir).ok_or("이사 기록이 없어요.")?;
    if st.stage != "switched" {
        return Err("새 지갑으로 바꾼 뒤에만 옛 지갑을 지울 수 있어요.".into());
    }
    if confirm.trim() != PHRASE_PURGE {
        return Err("확인 문장을 그대로 입력해야 지워요.".into());
    }
    // 12단어 지갑이 아니었으면 옛 파일이 그 돈의 유일한 열쇠다 — 지우게 두지 않는다(보관만).
    if !st.old_hd {
        return Err(PURGE_NOT_HD.into());
    }
    if st.left_assets {
        return Err("옛 지갑에 두고 온 자산이 있어 지울 수 없어요. 보관만 해요.".into());
    }
    // 옛 12단어 종이가 정말 있나 — 사람이 친 단어로 옛 첫 주소를 다시 만들어 본다. 없으면 지우지 않는다
    // (옛 주소로 나중에 들어오는 돈을 찾을 길이 그 종이뿐이다 — 페이블 2차 검토 12-03).
    let want = st.old_rvn0.clone().ok_or(PURGE_NOT_HD)?;
    let mut typed = old_words.ok_or(OLD_WORDS_SAY)?;
    let checked = words::check(&typed);
    words::wipe(&mut typed);
    let p = checked.map_err(|_| OLD_WORDS_SAY.to_string())?;
    let seed = Seed(crate::identity::seed_from_words(p.expose(), "").ok_or(OLD_WORDS_SAY)?);
    if words::address_at(&seed.0, 0, 0, rvn_version(&st.chain)).as_deref() != Some(want.as_str()) {
        return Err(OLD_WORDS_SAY.into());
    }
    drop(seed);
    let aside = st.aside.clone().filter(|a| aside_ok(a)).ok_or("보관한 옛 지갑 파일을 찾지 못했어요.")?;
    let path = ctx.datadir.join(&aside);
    if std::fs::symlink_metadata(&path).is_err() {
        return Err("보관한 옛 지갑 파일을 찾지 못했어요.".into());
    }
    // 지금 노드 지갑이 정말 새 지갑인가.
    let mine = node.call("validateaddress", json!([st.new_rvn])).await.map_err(|_| NODE_SAY.to_string())?;
    if mine["ismine"].as_bool() != Some(true) {
        return Err("지금 노드 지갑이 새 지갑이 아니에요. 지우지 않았어요.".into());
    }
    // 옛 BTC 를 끝까지 훑은 적이 없으면 0 이라고 말할 수 없다.
    if !st.no_btc && !st.btc_scanned {
        return Err("옛 지갑의 비트코인을 아직 확인하지 못했어요. 지우지 않았어요.".into());
    }
    // 옛 BTC 주소 — 두 장부가 모두 0 이어야.
    if !st.btc_addrs.is_empty() {
        let (left, moving) = btc_left(l, &st.btc_addrs).await.map_err(str::to_string)?;
        let dust_btc = st.items.iter().filter(|i| i.kind == "btc" && i.state == "dust").map(|i| i.sats).max().unwrap_or(0);
        if moving || (left > 0 && !(st.dust_ok && left <= dust_btc)) {
            return Err("옛 지갑의 비트코인 주소에 돈이 들어와 있어요. 지우지 않았어요. 옛 12단어 종이로 비트코인 지갑을 열면 그 돈을 옮길 수 있어요.".into());
        }
    }
    // 옛 RVN 주소 — 노드에 주소 색인이 있으면 다시 본다(없으면 경고 문장이 대신한다).
    if !st.rvn_addrs.is_empty() {
        if let Ok(v) = node.call("getaddressbalance", json!([{ "addresses": st.rvn_addrs }])).await {
            // getaddressbalance 의 balance 는 sat 정수다.
            if v["balance"].as_u64().unwrap_or(0) > RVN_DUST_SATS {
                return Err("옛 지갑의 RVN 주소에 돈이 들어와 있어요. 지우지 않았어요.".into());
            }
        }
    }
    std::fs::remove_file(&path).map_err(|_| "옛 지갑 파일을 지우지 못했어요.".to_string())?;
    st.stage = "purged".into();
    st.aside = None;
    write_state(&ctx.app_dir, &mut st)?;
    Ok(json!({ "purged": true, "state": status_value(&st) }))
}

// ── 상태 · 그만두기 ──────────────────────────────────────────────────

fn status_value(st: &MoveState) -> Value {
    json!({
        "id": st.id,
        "stage": st.stage,
        "newRvn": st.new_rvn,
        "newBtc": st.new_btc,
        "items": st.items.iter().map(|i| json!({
            "kind": i.kind, "key": i.key, "name": i.name, "amount": amount_text(i.sats), "state": i.state, "txid": i.txid, "why": i.why,
        })).collect::<Vec<_>>(),
        "noBtc": st.no_btc,
        "dustOk": st.dust_ok,
        "btcWhy": st.btc_why,
        "canPurge": st.old_hd && !st.left_assets && st.old_rvn0.is_some(),
        // 지울 수 없는 까닭: notHd(12단어 지갑 아님) · left(두고 온 자산) · extra(추가 암호 지갑).
        "purgeWhy": if !st.old_hd { Some("notHd") } else if st.left_assets { Some("left") } else if st.old_rvn0.is_none() { Some("extra") } else { None },
        // 「두고 간다」고 확인한 것(0 확인에서 본 먼지·조건 자산) — 끝 화면에 한 줄씩.
        "left": st.dust_acked.iter().filter_map(|k| { let mut p = k.splitn(3, ':'); Some(json!({ "kind": p.next()?, "name": p.next()?, "amount": p.next()? })) }).collect::<Vec<_>>(),
        "fees": st.items.iter().filter(|i| i.kind == "btc" && i.state == "ready").map(|i| amount_text(i.fee)).collect::<Vec<_>>(),
        "aside": st.aside,
        "why": st.why,
        "askSwitch": ASK_SWITCH,
    })
}

const RESCAN_LEFT: &str = "새 지갑으로 바꿨지만 옮긴 돈 찾기가 덜 끝났어요. 「복구 단어로 되살리기」 화면에서 「옛 거래 찾기」로 이어 찾아 주세요. 끝나야 이사가 끝나요.";

pub(crate) fn status_in(app_dir: &Path) -> Value {
    let Some(mut st) = read_state(app_dir) else { return json!({ "state": null }) };
    // 바꾸기가 중간에 멈춰 「복구 단어로 되살리기」 화면에서 끝냈거나 되돌렸으면 이사 기록도 맞춘다
    // (안 그러면 switching 에 영원히 남아 지우기·새 이사·그만두기가 전부 막힌다 — 페이블 검토 12-03).
    // 바꾸기가 도는 동안에는 고쳐 쓰지 않는다. 옮긴 돈 찾기가 끝난 것(done · 결과가 있는 closed)만 「바꿈」이다.
    if st.stage == "switching" && !crate::words_restore::rescanning() && !crate::words_restore::busy() {
        if let Some(rs) = crate::words_restore::read_state(app_dir).filter(|s| s.first.as_deref() == Some(st.new_rvn.as_str())) {
            let ours = rs.aside.as_deref().is_some_and(aside_ok);
            let found = rs.stage == "done" || (rs.stage == "closed" && rs.result.is_some());
            let next = match rs.stage.as_str() {
                _ if found && ours => Some("switched"),
                "undone" => Some("verified"),
                _ => None,
            };
            if let Some(n) = next {
                if n == "switched" {
                    forget_words();
                }
                st.stage = n.into();
                st.aside = if n == "switched" { rs.aside.clone() } else { None };
                st.why = None;
                let _ = write_state(app_dir, &mut st);
            }
        }
    }
    let held = held_for(&st.id).is_some();
    // 이번 이사의 되살리기 기록만(지난 기록의 단계가 바꾸는 화면에 비치지 않게).
    let restore = crate::words_restore::read_state(app_dir).filter(|s| s.first.as_deref() == Some(st.new_rvn.as_str())).map(|s| s.stage);
    json!({ "state": status_value(&st), "held": held, "restore": restore })
}

pub(crate) fn cancel_in(app_dir: &Path) -> Result<Value, String> {
    let Some(mut st) = read_state(app_dir) else { return Ok(json!({ "cancelled": true })) };
    if matches!(st.stage.as_str(), "switched" | "purged") {
        st.stage = "closed".into();
        write_state(app_dir, &mut st)?;
        forget_words();
        return Ok(json!({ "closed": true }));
    }
    // 나간(또는 나갔을 수 있는) 칸이 하나도 없으면 그만둘 수 있다(멈춘 moving 포함).
    let dir = app_dir.join("payouts");
    if went_out(&dir, &st) || !matches!(st.stage.as_str(), "words" | "ready" | "moving" | "closed") {
        return Err("이미 새 지갑 주소로 옮긴 것이 있어 그만둘 수 없어요. 「이어 하기」로 끝까지 가 주세요. 옮긴 돈은 새 12단어로 찾을 수 있어요.".into());
    }
    // 버리는 새 주소로 가는 서명본을 남기지 않는다.
    for it in &st.items {
        let _ = std::fs::remove_file(signed_path(&dir, &st, it));
    }
    let _ = std::fs::remove_file(state_path(app_dir));
    forget_words();
    Ok(json!({ "cancelled": true }))
}

// ── 화면이 부르는 것 ─────────────────────────────────────────────────

const APP_LOCKED: &str = "앱이 잠겨 있어요. 잠금을 풀고 다시 해 주세요.";

#[tauri::command]
pub async fn wallet_move_status() -> Value {
    status_in(&crate::paths::app_dir())
}

#[tauri::command]
pub async fn wallet_move_begin() -> Result<Value, String> {
    let Ok(_one) = RUN.try_lock() else { return Err(BUSY_SAY.into()) };
    crate::app_lock::unlocked_epoch().ok_or(APP_LOCKED)?;
    begin_with(&crate::paths::app_dir(), &AppNode).await
}

#[tauri::command]
pub async fn wallet_move_words(answers: Vec<String>) -> Result<Value, String> {
    words_check_with(&crate::paths::app_dir(), answers)
}

#[tauri::command]
pub async fn wallet_move_preview() -> Result<Value, String> {
    preview_with(&crate::paths::app_dir(), &AppNode, sales_left_app().await).await
}

/// `words` = 앱을 다시 켜서 단어가 메모리에 없을 때 사람이 넣은 새 12단어. `btc_ok` = 화면이 BTC 금액·수수료를 미리 보였다.
#[tauri::command]
pub async fn wallet_move_run(passphrase: String, words: Option<String>, btc_ok: Option<bool>) -> Result<Value, String> {
    let pass = crate::sales_account::Text(passphrase);
    let Ok(_one) = RUN.try_lock() else { return Err(BUSY_SAY.into()) };
    crate::app_lock::unlocked_epoch().ok_or(APP_LOCKED)?;
    run_with(&crate::paths::app_dir(), &AppNode, &AppLedger(btc::net()), pass, words, btc_ok.unwrap_or(false)).await
}

#[tauri::command]
pub async fn wallet_move_btc_go() -> Result<Value, String> {
    let Ok(_one) = RUN.try_lock() else { return Err(BUSY_SAY.into()) };
    crate::app_lock::unlocked_epoch().ok_or(APP_LOCKED)?;
    btc_go_with(&crate::paths::app_dir(), &AppLedger(btc::net())).await
}

#[tauri::command]
pub async fn wallet_move_verify() -> Result<Value, String> {
    let Ok(_one) = RUN.try_lock() else { return Err(BUSY_SAY.into()) };
    verify_with(&crate::paths::app_dir(), &AppNode, &AppLedger(btc::net()), sales_left_app().await).await
}

#[tauri::command]
pub async fn wallet_move_dust_ok() -> Result<Value, String> {
    dust_ok_with(&crate::paths::app_dir())
}

#[tauri::command]
pub async fn wallet_move_switch(answers: Option<Vec<String>>, words: Option<String>) -> Result<Value, String> {
    let Ok(_one) = RUN.try_lock() else { return Err(BUSY_SAY.into()) };
    crate::app_lock::unlocked_epoch().ok_or(APP_LOCKED)?;
    switch_with(&crate::words_restore::Ctx::app_ctx(), &AppNode, &AppLedger(btc::net()), answers, words, sales_left_app().await).await
}

#[tauri::command]
pub async fn wallet_move_purge(confirm: String, old_words: Option<String>) -> Result<Value, String> {
    let Ok(_one) = RUN.try_lock() else { return Err(BUSY_SAY.into()) };
    crate::app_lock::unlocked_epoch().ok_or(APP_LOCKED)?;
    purge_with(&crate::words_restore::Ctx::app_ctx(), &AppNode, &AppLedger(btc::net()), confirm, old_words).await
}

#[tauri::command]
pub async fn wallet_move_cancel() -> Result<Value, String> {
    let Ok(_one) = RUN.try_lock() else { return Err(BUSY_SAY.into()) };
    cancel_in(&crate::paths::app_dir())
}

#[cfg(test)]
#[path = "wallet_move_tests.rs"]
mod tests;
