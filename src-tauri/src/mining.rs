//! Mining — the app starts and stops the owner's own miner, and receives the rewards.
//!
//! 🔴 이 앱은 채굴을 한다. 「채굴 안 함」이 아니다 (2026-11-17 대표 확인).
//!    채굴기 실행 파일만 앱에 같이 넣지 않고(백신 오탐·라이선스), 사장이 설치한
//!    kawpowminer·t-rex·nbminer·gminer 를 찾아 **앱 안에서 켜고 끈다**
//!    (`miner_start`·`miner_stop`, 아래 「채굴기 켜고 끄기」). 자동으로 켜지 않는다.
//!
//! What lives here:
//! - `miner_plan` — 이 컴퓨터에 맞는 카드·채굴기를 찾아 무엇이 남았는지 말한다(켜지 않는다).
//! - `miner_start` / `miner_stop` / `miner_running` — run the installed miner as a
//!   child process; quitting the app stops it. 명령·풀·주소는 앱이 맞춘다(`miner_kit.rs`).
//! - `detect_gpu`, `gpu_presets`, `power_curve` — pick settings for this machine.
//! - `known_pools`, `miner_command`, `mac_miners` — pool presets and where to get a miner.
//! - `mining_address`, `mining_income`, `mining_status` — where rewards land, what came in.
//! - `mining_reality` — what one machine would actually earn, computed, not asserted.
//!
//! ## Honest numbers, shown before the button
//!
//! Ravencoin uses KAWPOW, a GPU algorithm. Against a live network of roughly
//! 694 TH/s, a single card is a small share and a laptop is less than that.
//!
//! Apple Silicon *can* mine it — Thinminerpro and MacMiner implement KAWPOW in
//! Metal — but at 0.5–2 MH/s against 45 MH/s for a mid-range NVIDIA card. That
//! gap is not the hardware; KAWPOW has years of CUDA and OpenCL tuning behind
//! it and the Metal ports have not had the same attention. Worth stating
//! precisely, because "Macs cannot mine" is wrong and "Macs can mine" without
//! the number is misleading in the other direction.
//!
//! A counter PC that is mining has a saturated GPU, a loud fan, and an order
//! screen that may stutter, so mining is never switched on automatically and the
//! screen shows the expected income (`mining_reality`) next to the switch.
//! An owner with a separate rig can also just point it at `mining_address`.
//!
//! Solo mining against this node is possible in principle — `getblocktemplate`
//! and `submitblock` exist — but it needs a stratum proxy between the miner and
//! the node, and at this difficulty a single rig would expect to find a block
//! roughly never. The screen says so rather than offering a button that quietly
//! wastes someone's month.

use crate::miner_kit as kit;
use crate::raven::call_rpc;
use serde_json::{json, Value};

/// What mining at this difficulty would actually be worth on one machine.
///
/// Computed rather than asserted, because the honest answer changes with the
/// network and the price, and a hard-coded "it is not worth it" stops being
/// true if either moves far enough.
#[tauri::command]
pub async fn mining_reality(hashrate_mh: f64, watts: f64, krw_per_kwh: f64) -> Result<Value, String> {
    let info = call_rpc("getmininginfo", json!([])).await?;
    let network_hps = info
        .get("networkhashps")
        .and_then(Value::as_f64)
        .unwrap_or(0.0);
    if network_hps <= 0.0 {
        return Err("네트워크 해시레이트를 읽지 못했습니다.".into());
    }

    let mine_hps = hashrate_mh * 1_000_000.0;
    let share = mine_hps / network_hps;

    // 보상은 상수가 아니다. 2,100,000 블록마다 반으로 준다(validation.cpp).
    // 여기 2500 이 박혀 있어서, 반감기를 두 번 지난 지금 이 앱은 채굴 수입을
    // 두 배로 말하고 있었다. 높이를 보고 계산한다.
    let height = call_rpc("getblockchaininfo", json!([]))
        .await
        .ok()
        .and_then(|v| v.get("blocks").and_then(Value::as_i64))
        .unwrap_or(0);
    let halvings = (height / 2_100_000).clamp(0, 63) as u32;
    let reward = 5000.0_f64 / 2f64.powi(halvings as i32);

    const BLOCKS_PER_DAY: f64 = 1440.0;
    let rvn_day = BLOCKS_PER_DAY * reward * share;

    let krw_per_rvn = crate::price::rvn_rate(crate::shop::currency())
        .await
        .ok()
        .and_then(|r| r["rate"].as_f64())
        .unwrap_or(0.0);

    let income = rvn_day * krw_per_rvn;
    let power_cost = watts / 1000.0 * 24.0 * krw_per_kwh;

    Ok(json!({
        "height": height,
        "halvings": halvings,
        "block_reward": reward,
        "network_hps": network_hps,
        "share": share,
        // 기여도는 백분율로는 0.00에 붙어 버린다. 백만분율이 읽히는 단위다.
        "share_ppm": share * 1_000_000.0,
        "rvn_per_day": rvn_day,
        "income_krw": income,
        "power_krw": power_cost,
        "net_krw": income - power_cost,
        "profitable": income > power_cost,

        // ── 돈이 목적이 아닌 사람에게 필요한 것들 ──────────────────────
        //
        // 레이븐은 프리마인 없이 보통 사람이 캘 수 있게 만든 체인이고, 소량이라도
        // 보태려는 사람이 실제로 많다. 그 사람에게 "적자입니다"만 보여 주고 끝내면
        // 그건 답이 아니라 거절이다. 비용은 정직하게 적되, 무엇에 기여하는지도
        // 같은 크기로 적는다.
        "contribution": {
            // 이미 하고 있는 것. 이 문장이 먼저 와야 한다 — 노드는 이미 켜져
            // 있고, 검증하고 전파하는 것 자체가 채굴과 별개인 기여다.
            "already": "노드를 켜 두신 것만으로 이미 기여하고 계십니다. 거래를 스스로 검증하고 이웃에게 전파합니다.",
            "hash_note": format!(
                "채굴을 켜면 네트워크 해시의 약 {:.1} 백만분율을 보탭니다.",
                share * 1_000_000.0
            ),
            // 여기가 진짜 갈림길이다.
            "solo_vs_pool": "풀에 붙으면 해시는 보태지만 블록에 어떤 거래를 담을지는 풀이 정합니다. 탈중앙에 온전히 보태려면 자기 노드에 대고 캐는 솔로여야 합니다.",
            "solo_days_per_block": if share > 0.0 { 1.0 / (BLOCKS_PER_DAY * share) } else { f64::INFINITY },
            "solo_block_krw": reward * krw_per_rvn,
        },
    }))
}

/// macOS KAWPOW miners, for someone who wants to try it anyway.
#[tauri::command(async)]
pub fn mac_miners() -> Value {
    json!([
        { "name": "Thinminerpro", "what": "Swift + Metal. 애플 실리콘 전용으로 새로 썼습니다.",
          "url": "https://github.com/rezahussain/thinminerpro" },
        { "name": "MacMiner", "what": "v0.4.0부터 KAWPOW. M1 Max에서 25W 정도 씁니다.",
          "url": "https://xcreate.com/macminer/" }
    ])
}

/// Rough hash rates so someone can pick their card instead of looking it up.
///
/// Approximate on purpose — real numbers move with drivers, power limits and
/// memory timings. Close enough to answer "is this worth it", which is the only
/// question this screen exists for.
#[tauri::command(async)]
pub fn gpu_presets() -> Value {
    json!([
        { "name": "RTX 3060",     "mh": 22.0, "watts": 115.0 },
        { "name": "RTX 3060 Ti",  "mh": 27.0, "watts": 130.0 },
        { "name": "RTX 3070",     "mh": 30.0, "watts": 135.0 },
        { "name": "RTX 3080",     "mh": 45.0, "watts": 230.0 },
        { "name": "RTX 3090",     "mh": 55.0, "watts": 280.0 },
        { "name": "RTX 4070",     "mh": 38.0, "watts": 145.0 },
        { "name": "RTX 4080",     "mh": 58.0, "watts": 230.0 },
        { "name": "RTX 4090",     "mh": 68.0, "watts": 300.0 },
        { "name": "RX 6700 XT",   "mh": 25.0, "watts": 145.0 },
        { "name": "RX 6800 XT",   "mh": 35.0, "watts": 200.0 },
        { "name": "맥 M1 Max (Metal)", "mh": 1.5,  "watts": 25.0 },
        { "name": "직접 입력",         "mh": 0.0,  "watts": 0.0 }
    ])
}

/// What graphics hardware this machine has, and whether it can mine Ravencoin.
///
/// The two questions are not the same, and conflating them is how somebody with
/// a fast Mac spends an evening looking for a miner that does not exist.
///
/// KAWPOW miners — T-Rex, NBMiner, GMiner — are built on CUDA and OpenCL for
/// NVIDIA and AMD cards. Apple Silicon has a capable GPU and no maintained
/// KAWPOW implementation for it: the hardware is fine, the software was never
/// written. So an M-series Mac is reported as "cannot mine" with that reason
/// attached, rather than being left to look like a configuration problem.
/// Graphics hardware does not change while the app is running, and asking macOS
/// about it costs **0.84 seconds** — `system_profiler` walks the whole display
/// subsystem every time. The setup screen, the mining screen and the machine
/// report all ask, so the counter froze for most of a second on each visit.
///
/// Measured once, then remembered.
/// (맥만. 다른 컴퓨터는 카드 목록을 `kit_cards` 가 기억한다 — 못 읽은 결과까지 굳히지 않게.)
#[cfg(target_os = "macos")]
static GPU: std::sync::OnceLock<Value> = std::sync::OnceLock::new();

#[tauri::command(async)]
pub fn detect_gpu() -> Value {
    #[cfg(target_os = "macos")]
    return GPU.get_or_init(detect_gpu_uncached).clone();
    #[cfg(not(target_os = "macos"))]
    detect_gpu_uncached()
}

fn detect_gpu_uncached() -> Value {
    #[cfg(target_os = "macos")]
    {
        let out = std::process::Command::new("system_profiler")
            .arg("SPDisplaysDataType")
            .output()
            .ok()
            .map(|o| String::from_utf8_lossy(&o.stdout).to_string())
            .unwrap_or_default();

        let chipset = out
            .lines()
            .find(|l| l.trim().starts_with("Chipset Model:"))
            .map(|l| l.split(':').nth(1).unwrap_or("").trim().to_string())
            .unwrap_or_else(|| "알 수 없음".into());

        let apple_silicon = chipset.starts_with("Apple M");
        let nvidia = chipset.to_lowercase().contains("nvidia")
            || chipset.to_lowercase().contains("geforce");
        let amd = chipset.to_lowercase().contains("radeon") || chipset.to_lowercase().contains("amd");

        let (can, why) = if apple_silicon {
            (
                false,
"맥에서는 이 앱이 채굴기를 켤 수 없어요. 맥용 채굴 앱에 이 지갑의 받을 주소를 넣으면 캔 RVN 이 이리로 들어와요.",
            )
        } else if nvidia || amd {
            (
                false,
                "맥에서는 이 앱이 채굴기를 켤 수 없어요. 맥용 채굴 앱에 이 지갑의 받을 주소를 넣으면 캔 RVN 이 이리로 들어와요.",
            )
        } else {
            (
                false,
                "레이븐 채굴에는 NVIDIA나 AMD 그래픽카드가 필요합니다.                  소형 PC·노트북 내장 그래픽으로는 안 됩니다.",
            )
        };

        return json!({
            "chipset": chipset,
            "can_mine": can,
            "why": why,
            "code": "mac",
            "apple_silicon": apple_silicon,
        });
    }

    #[cfg(not(target_os = "macos"))]
    {
        kit::verdict(kit_cards(), height_now())
    }
}

/// 카드 목록은 한 번만 읽는다(윈도우 PowerShell 이 1초쯤 걸린다).
/// 🔴 **빈 결과는 굳히지 않는다.** 시간을 넘겨 못 읽은 것일 수 있다 — 「다시 찾기」가 정말 다시 재야 한다.
fn kit_cards() -> &'static [kit::Card] {
    static CARDS: Mutex<Option<(std::time::Instant, &'static [kit::Card])>> = Mutex::new(None);
    let mut g = CARDS.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((at, c)) = *g { if !c.is_empty() || at.elapsed().as_secs() < 5 { return c; } }
    let c: &'static [kit::Card] = Box::leak(kit::cards().into_boxed_slice());
    *g = Some((std::time::Instant::now(), c));
    c
}
fn height_now() -> u64 { kit::height_by_clock(now()) }
/// 캘 카드. 없으면 `None`.
fn my_card() -> Option<&'static kit::Card> { kit::best(kit_cards(), kit::need_mb(height_now())) }

/// Pools that list Ravencoin. Not an endorsement — a starting point.
#[tauri::command(async)]
pub fn known_pools() -> Value {
    Value::Array(kit::POOLS.iter().map(|(name, url)| json!({ "name": name, "url": url })).collect())
}

/// An address dedicated to mining payouts, so rewards are distinguishable.
///
/// The label is what separates "this came from the rig" from shop takings later
/// — the chain does not record who sent anything, so without a separate address
/// mining income and customer payments are the same undifferentiated deposits.
#[tauri::command]
pub async fn mining_address() -> Result<String, String> {
    // 🔴 누를 때마다 새 주소를 만들면 풀에 쌓인 몫(최소 지급액 아래)이 옛 주소에 흩어진다. 하나만 쓴다.
    let rpc = |m: &'static str, p: Value| async move { call_rpc(m, p).await };
    Ok(crate::song_payto::address_for(&rpc, "mining", None).await.map_err(|e| no_address(&e))?.address)
}

/// 🔴 12-17 실측: 지갑이 없거나 노드가 꺼져 있으면 「Could not read …\\.cookie」가 그대로 떴다.
/// 노드에 말을 못 건 경우는 할 일을 말하고, 그 밖의 까닭은 그대로 전한다. 두 번 감싸지 않는다.
fn no_address(e: &str) -> String {
    const SAY: &str = "캔 RVN을 받을 지갑이 아직 준비되지 않았어요. 첫 화면에서 지갑을 만들고 RVN 노드가 켜진 뒤 다시 눌러 주세요.";
    if e == SAY || e.contains(".cookie") || e.contains("rpcuser") || e.contains("not running") || e.contains("onnection refused") || e.contains("error sending request") {
        return SAY.into();
    }
    if e.starts_with("받을 주소를") { e.into() } else { format!("받을 주소를 준비하지 못했어요: {e}") }
}

/// Everything that has arrived at mining-labelled addresses.
#[tauri::command]
pub async fn mining_income(days: i64) -> Result<Value, String> {
    let txs = call_rpc("listtransactions", json!(["*", 500, 0, true])).await?;
    let list = txs.as_array().cloned().unwrap_or_default();

    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let cutoff = now - days * 86_400;

    let mut total = 0.0;
    let mut count = 0u32;
    let mut last: Option<i64> = None;
    let mut rows = Vec::new();

    for tx in &list {
        if !matches!(tx.get("category").and_then(Value::as_str), Some("receive" | "generate" | "immature")) {
            continue;
        }
        let label = tx.get("label").and_then(Value::as_str).unwrap_or("");
        // 풀이 보내주는 것과, 솔로로 직접 찾은 블록(generate/immature) 둘 다.
        let is_mining = label == "mining"
            || matches!(
                tx.get("category").and_then(Value::as_str),
                Some("generate") | Some("immature")
            );
        if !is_mining {
            continue;
        }
        let time = tx.get("time").and_then(Value::as_i64).unwrap_or(0);
        if time < cutoff {
            continue;
        }

        let amt = tx.get("amount").and_then(Value::as_f64).unwrap_or(0.0);
        total += amt;
        count += 1;
        if time > last.unwrap_or(0) {
            last = Some(time);
        }
        if rows.len() < 20 {
            rows.push(json!({
                "time": time,
                "amount": amt,
                "confirmations": tx.get("confirmations"),
                "address": tx.get("address"),
            }));
        }
    }

    let krw = crate::price::rvn_rate(crate::shop::currency())
        .await
        .ok()
        .and_then(|r| r["rate"].as_f64())
        .map(|r| total * r);

    Ok(json!({
        "days": days,
        "total_rvn": total,
        "total_krw": krw,
        "count": count,
        "last": last,
        "recent": rows,
    }))
}

/// A line the owner can paste into their miner.
///
/// Generated rather than written in a guide, because the address is the one
/// part that must not be typed by hand — a mistyped payout address sends a
/// month of mining to nobody, and it is not recoverable.
#[tauri::command(async)]
pub fn miner_command(pool: String, address: String, worker: String, power: u32) -> Value {
    let pool = if kit::pool_ok(pool.trim()) { pool } else { kit::POOLS[0].1.to_string() };
    let address = if kit::address_ok(address.trim()) { address } else { String::new() };
    // 다른 기계에 붙여넣는 줄이라 윈도우(채굴 기계 대부분) 기준. AMD 는 전력 값을 달리 읽으니 카드 쪽 프로그램에서 맞춘다.
    let order = kit::Order { pool: &pool, address: &address, worker: &worker, power, vendor: kit::Vendor::Nvidia, default_watts: None, os: kit::Os::Windows };
    let line = |k: kit::Kind| format!("{} {}", k.stem(), kit::args(k, &order).0.join(" "));
    json!({
        "trex": line(kit::Kind::TRex),
        "nbminer": line(kit::Kind::NBMiner),
        "gminer": line(kit::Kind::GMiner),
        "kawpow": line(kit::Kind::Kawpow),
        "note": "풀 주소와 포트는 쓰시는 풀의 안내를 따르세요. 주소 부분만 여기서 가져가시면 됩니다.",
        "power": power.clamp(40, 100),
    })
}

/// What limiting the card actually costs and saves.
///
/// The curve is not linear: the last slice of clock speed costs far more power
/// than it returns in hash rate. Around 70% most cards keep roughly 90% of
/// their output, which is why a shop should never run at 100% — the noise and
/// heat are bought at the worst possible exchange rate.
#[tauri::command(async)]
pub fn power_curve(power: u32) -> Value {
    let p = power.clamp(40, 100) as f64;
    // 대략적인 실측 곡선. 카드마다 다르지만 방향은 같다.
    let hash_ratio = match p as u32 {
        100 => 1.00,
        90..=99 => 0.98,
        80..=89 => 0.95,
        70..=79 => 0.90,
        60..=69 => 0.82,
        50..=59 => 0.70,
        _ => 0.55,
    };
    let noise = match p as u32 {
        90..=100 => "시끄럽습니다 — 카운터 옆에 두면 손님이 압니다",
        75..=89 => "들립니다",
        60..=74 => "조용한 편입니다",
        _ => "거의 안 들립니다",
    };

    json!({
        "power": p,
        "hash_ratio": hash_ratio,
        // 와트당 수익. 전력을 줄이면 이 값이 올라간다 — 그래서 제한이 손해가 아니다.
        "efficiency": hash_ratio / (p / 100.0),
        "noise": noise,
    })
}

/// Is anything mining into this node right now?
///
/// Solo mining needs a stratum proxy in front of the node; this reports what the
/// node itself sees so the screen can say "아무것도 연결돼 있지 않습니다"
/// instead of leaving someone waiting for a reward that was never coming.
#[tauri::command]
pub async fn mining_status() -> Result<Value, String> {
    let info = call_rpc("getmininginfo", json!([])).await?;
    Ok(json!({
        "blocks": info.get("blocks"),
        "difficulty": info.get("difficulty"),
        "network_hps": info.get("networkhashps"),
        "errors": info.get("errors"),
    }))
}

// ── 채굴기 켜고 끄기 ───────────────────────────────────────────────────────
//
// 지금까지 이 파일은 **명령어 문자열만 만들어 줬다.** 사장은 그걸 복사해
// 터미널을 열고 붙여넣어야 했고, 끄려면 그 창을 찾아 Ctrl-C 를 눌러야 했다.
// 터미널을 여는 순간 이건 더 이상 "노인도 쉬운" 프로그램이 아니다.
//
// ## 채굴기를 같이 넣지 않는 이유
//
// 채굴기 실행 파일은 각자 라이선스가 있고, 백신이 채굴기를 악성코드로 잡는
// 일이 흔하다. 우리 앱 안에 넣으면 앱 전체가 격리된다. 그래서 사장이 설치한
// 것을 **찾아서 돌린다** — 없으면 어디서 받는지 말해 준다(`mac_miners`).
//
// ## 앱을 끄면 채굴도 멈춘다
//
// 자식 프로세스로 띄우고 앱이 끝날 때 죽인다. 앱을 껐는데 전기만 계속 먹는
// 프로그램이 남아 있으면, 그건 사장이 모르는 사이 나가는 돈이다.

use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Read};
use std::process::{Child, Stdio};
use std::sync::Mutex;

struct Run { child: Child, at: i64, kind: kit::Kind, path: String, pool: String, power_set: bool }

static MINER: Mutex<Option<Run>> = Mutex::new(None);
/// 채굴기가 마지막에 한 말 몇 줄. 전부 모으면 하루에 수십 MB 가 된다.
static SAID: Mutex<VecDeque<String>> = Mutex::new(VecDeque::new());
/// 사람이 끈 것이 아니라 **스스로 꺼졌을 때** 왜인지.
static FELL: Mutex<Option<Value>> = Mutex::new(None);
const KEEP_LINES: usize = 8;

fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// 터미널 색 글자를 뺀다.
fn plain(line: &str) -> String {
    let mut out = String::new();
    let mut it = line.chars().peekable();
    while let Some(c) = it.next() {
        if c == '\u{1b}' {
            if it.peek() == Some(&'[') { it.next(); while let Some(x) = it.next() { if x.is_ascii_alphabetic() { break; } } }
            continue;
        }
        if !c.is_control() { out.push(c); }
    }
    out.trim().chars().take(240).collect()
}

/// 🔴 출력과 오류를 **둘 다** 계속 읽는다. 한쪽을 안 읽으면 관이 차서 채굴기가 조용히 멈춘다(kawpowminer 는 오류 쪽에 쓴다).
fn listen(from: impl Read + Send + 'static) {
    std::thread::spawn(move || {
        let mut r = BufReader::new(from);
        let mut raw = Vec::new();
        // 글자가 깨진 줄에서 멈추지 않게 바이트로 읽는다.
        while matches!(r.read_until(b'\n', &mut raw), Ok(n) if n > 0) {
            let line = plain(&String::from_utf8_lossy(&raw));
            raw.clear();
            if line.is_empty() { continue; }
            if let Ok(mut g) = SAID.lock() {
                if g.len() >= KEEP_LINES { g.pop_front(); }
                g.push_back(line);
            }
        }
    });
}

fn said() -> Vec<String> { SAID.lock().map(|g| g.iter().cloned().collect()).unwrap_or_default() }

/// 채굴기는 일꾼을 따로 띄운다(T-Rex·NBMiner 의 watchdog). 겉만 죽이면 전기는 계속 나간다 — 무리째 끈다.
fn kill_tree(child: &mut Child) {
    let pid = child.id().to_string();
    if cfg!(windows) {
        let _ = crate::quiet::cmd("taskkill").args(["/T", "/F", "/PID", &pid]).output();
    } else {
        let group = format!("-{pid}");
        let _ = crate::quiet::cmd("kill").args(["-TERM", "--", &group]).output();
        for _ in 0..15 {
            if matches!(child.try_wait(), Ok(Some(_))) { break; }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        let _ = crate::quiet::cmd("kill").args(["-KILL", "--", &group]).output();
    }
    let _ = child.kill();
    let _ = child.wait();
}

fn left_file() -> std::path::PathBuf { crate::paths::app_file("miner-left.json") }
fn remember(pid: u32, path: &std::path::Path) { let _ = std::fs::write(left_file(), json!({ "pid": pid, "path": path }).to_string()); }
fn forget() { let _ = std::fs::remove_file(left_file()); }

/// 앱이 갑자기 죽으면 우리가 켠 채굴기가 남아 전기를 먹는다. 다음에 켤 때(그리고 겉만 죽었을 때) 거둔다.
/// 🔴 **우리가 켰다고 적어 둔 그 파일**만 끈다. 사장이 따로 켠 채굴기는 건드리지 않는다.
pub fn sweep_left() {
    let Some(v) = std::fs::read_to_string(left_file()).ok().and_then(|s| serde_json::from_str::<Value>(&s).ok()) else { return };
    let (Some(pid), Some(path)) = (v["pid"].as_u64(), v["path"].as_str()) else { forget(); return };
    if std::path::Path::new(path).file_name().is_none() || pid < 2 { forget(); return; }
    let limit = std::time::Duration::from_secs(8);
    if cfg!(windows) {
        // 경로는 글자로 넘긴다(작은따옴표는 두 번). 우리가 켠 번호와 그것이 낳은 일꾼 가운데 같은 파일만.
        // 켠 것부터 끈다 — 일꾼이 먼저 꺼지면 지킴이가 새 일꾼을 띄운다.
        let line = format!("Get-CimInstance Win32_Process | Where-Object {{ ($_.ProcessId -eq {pid} -or $_.ParentProcessId -eq {pid}) -and $_.ExecutablePath -eq '{}' }} | Sort-Object {{ $_.ProcessId -ne {pid} }} | ForEach-Object {{ Stop-Process -Id $_.ProcessId -Force }}", path.replace('\'', "''"));
        let _ = kit::run_for("powershell", &["-NoProfile", "-NonInteractive", "-Command", &line], limit);
    } else if let Some(list) = kit::run_for("ps", &["-axo", "pgid=,command="], limit) {
        // 번호가 다른 프로그램에 다시 쓰였을 수 있으니 이름까지 맞을 때만.
        if list.lines().any(|l| l.trim().split_once(' ').is_some_and(|(g, c)| g == pid.to_string() && c.contains(path))) {
            let _ = kit::run_for("kill", &["-KILL", "--", &format!("-{pid}")], limit);
        }
    }
    forget();
}

/// 앱이 뜰 때의 정리. 🔴 이 일은 부팅 끝자락(몇 초~몇 분 뒤)에 온다 — 그사이 사람이 켠 것을 끄면 안 된다.
pub fn sweep_at_boot() {
    let Ok(g) = MINER.lock() else { return };
    if g.is_none() { sweep_left(); }
}

/// 이 컴퓨터로 캐려면 무엇이 되어 있고 무엇이 남았나. **아무것도 켜거나 만들지 않는다.**
#[tauri::command(async)]
pub fn miner_plan() -> Value {
    let gpu = detect_gpu();
    let Some(card) = my_card() else {
        return json!({ "gpu": gpu, "can_mine": false, "ready": false });
    };
    let want = kit::suggest(card.vendor).unwrap_or(kit::Kind::Kawpow);
    let found = kit::resolve("", card.vendor).ok();
    let kind = found.as_ref().map(|f| f.0).unwrap_or(want);
    // 이 프로그램·카드로 전력을 줄일 수 있나. 못 줄이면 화면도 100% 로 셈해야 한다 — 전기료를 적게 말하면 거짓이다.
    let can_limit = kit::args(kind, &kit::Order {
        pool: "p:1", address: "", worker: "", power: 70, vendor: card.vendor, default_watts: kit::shared_watts(kit_cards()), os: kit::this_os(),
    }).1;
    json!({
        "gpu": gpu,
        "can_mine": true,
        "can_limit": can_limit,
        "amd": card.vendor == kit::Vendor::Amd,
        "ready": found.is_some(),
        "miner": kind.name(),
        "maker_fee": kind.maker_fee(),
        "path": found.map(|f| f.1.to_string_lossy().to_string()),
        "url": want.url(),
    })
}

/// 사장이 「채굴 켜기」를 눌렀다. 빈 칸은 앱이 채운다: 채굴기 = 카드에 맞는 것, 풀 = 답이 가장 빠른 곳.
/// 받을 주소는 늘 **이 지갑의 채굴 주소**다 — 화면이 넘기는 값을 믿지 않는다.
#[tauri::command]
pub async fn miner_start(binary: String, pool: String, worker: String, power: u32) -> Result<Value, String> {
    if miner_running()["running"] == true { return Err("이미 채굴 중입니다.".into()); }
    let vendor = my_card().map(|c| c.vendor).unwrap_or(kit::Vendor::Other);
    let watts = kit::shared_watts(kit_cards());
    if vendor == kit::Vendor::Other && binary.trim().is_empty() {
        return Err(detect_gpu()["why"].as_str().unwrap_or("이 컴퓨터의 그래픽카드로는 캘 수 없어요.").to_string());
    }
    // 화면이 보여 준 바로 그 파일만 켠다. 비어 있으면 받지 않는다 — 그사이 새로 생긴 같은 이름의 파일이 대신 켜지면 안 된다.
    if binary.trim().is_empty() { return Err("켤 채굴기를 먼저 확인해 주세요. 「다시 찾기」를 눌러 주세요.".into()); }
    if !std::path::Path::new(binary.trim().trim_matches('"')).is_absolute() { return Err("채굴기 파일 자리를 처음부터 끝까지 적어 주세요.".into()); }
    let (kind, path) = kit::resolve(&binary, vendor)?;
    let pool = match pool.trim() {
        "" => kit::nearest().await.ok_or("채굴 풀에 연결하지 못했어요. 인터넷을 확인해 주세요.")?.to_string(),
        p if kit::pool_ok(p) => p.to_string(),
        _ => return Err("풀 주소는 「이름:포트」 모양이어야 해요.".into()),
    };
    let address = mining_address().await.map_err(|e| no_address(&e))?;
    if !kit::address_ok(address.trim()) {
        return Err("받을 주소가 없습니다. 주소 없이 캐면 그 몫은 아무에게도 가지 않습니다.".into());
    }
    let (args, power_set) = kit::args(kind, &kit::Order {
        pool: &pool, address: &address, worker: &worker, power, vendor, default_watts: watts, os: kit::this_os(),
    });
    launch(kind, &path, &args, &pool, power_set)?;
    Ok(json!({
        "running": true,
        "miner": kind.name(),
        "pool": pool,
        "address": address,
        "power_set": power_set,
        "note": "앱을 끄면 채굴도 함께 멈춥니다.",
    }))
}

/// 윈도우: 앱이 **어떻게 죽든** 채굴기도 같이 꺼지게 묶는다. 윈도우가 앱의 손잡이를 닫는 순간 묶음이 통째로 끝난다.
/// 12-17 실측: 앱만 강제로 끄면 채굴기가 257W 로 계속 돌았다(다시 켜야 멈췄다). 못 묶어도 채굴은 한다 — `sweep_left` 가 남아 있다.
#[cfg(windows)]
fn tie_to_app(child: &Child) {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    // 묶음 하나를 앱이 사는 동안 쥔다(일부러 닫지 않는다). 채굴기만 들어간다.
    static JOB: std::sync::OnceLock<usize> = std::sync::OnceLock::new();
    let job = *JOB.get_or_init(|| unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if job.is_null() { return 0; }
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let size = std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32;
        if SetInformationJobObject(job, JobObjectExtendedLimitInformation, (&raw const info).cast(), size) == 0 {
            CloseHandle(job);
            return 0;
        }
        job as usize
    });
    if job != 0 { unsafe { AssignProcessToJobObject(job as _, child.as_raw_handle() as _); } }
}
#[cfg(not(windows))]
fn tie_to_app(_child: &Child) {}

fn launch(kind: kit::Kind, path: &std::path::Path, args: &[String], pool: &str, power_set: bool) -> Result<(), String> {
    let mut g = MINER.lock().map_err(|_| "잠시 뒤 다시 눌러 주세요.")?;
    if g.is_some() { return Err("이미 채굴 중입니다.".into()); }
    sweep_left(); // 지난번에 남은 것이 있으면 새 기록이 덮기 전에 거둔다
    if let Ok(mut s) = SAID.lock() { s.clear(); }
    if let Ok(mut f) = FELL.lock() { *f = None; }
    let mut c = crate::quiet::cmd(path);
    c.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    // 채굴기는 자기 폴더에서 커널 파일을 읽고 기록을 남긴다.
    if let Some(dir) = path.parent() { c.current_dir(dir); }
    #[cfg(unix)]
    { use std::os::unix::process::CommandExt; c.process_group(0); }
    let mut child = c.spawn().map_err(|e| format!("채굴기를 켜지 못했습니다: {e}"))?;
    tie_to_app(&child);
    if let Some(out) = child.stdout.take() { listen(out); }
    if let Some(err) = child.stderr.take() { listen(err); }
    remember(child.id(), path);
    *g = Some(Run { child, at: now(), kind, path: path.to_string_lossy().into(), pool: pool.into(), power_set });
    Ok(())
}

/// Is a miner running, and what has it said lately?
///
/// 🔴 「켠 적 있다」가 아니라 **지금 살아 있나**를 본다. 스스로 꺼졌으면 마지막 말을 들려준다.
#[tauri::command(async)]
pub fn miner_running() -> Value {
    let Ok(mut g) = MINER.lock() else { return json!({ "running": false }) };
    let ended = g.as_mut().and_then(|r| r.child.try_wait().ok().flatten());
    if let Some(code) = ended {
        if let Some(mut r) = g.take() {
            kill_tree(&mut r.child);
            sweep_left(); // 겉이 죽고 일꾼이 남는 일이 있다
            std::thread::sleep(std::time::Duration::from_millis(50)); // 마지막 줄이 도착할 틈
            if let Ok(mut f) = FELL.lock() {
                *f = Some(json!({ "miner": r.kind.name(), "minutes": (now() - r.at) / 60, "code": code.code(), "said": said() }));
            }
        }
    }
    match g.as_ref() {
        Some(r) => json!({
            "running": true,
            "since": r.at,
            "minutes": (now() - r.at) / 60,
            "binary": r.path,
            "miner": r.kind.name(),
            "pool": r.pool,
            "power_set": r.power_set,
            "last": said().last(),
        }),
        None => json!({ "running": false, "fell": FELL.lock().ok().and_then(|f| f.clone()) }),
    }
}

#[tauri::command(async)]
pub fn miner_stop() -> Result<Value, String> {
    let was = MINER.lock().ok().and_then(|mut g| g.take());
    if let Ok(mut f) = FELL.lock() { *f = None; }
    let was_running = was.is_some();
    if let Some(mut r) = was { kill_tree(&mut r.child); forget(); }
    Ok(json!({ "running": false, "was_running": was_running }))
}

/// Kills the miner on the way out. Called from the app's exit handler.
///
/// Without this the miner survives the window closing and keeps drawing power
/// with nothing on screen to show for it — money leaving a shop that nobody
/// can see.
pub fn stop_on_exit() {
    let _ = miner_stop();
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn 지갑이_없으면_할_일을_말한다() {
        let a = no_address("Could not read C:\\x\\.cookie, and raven.conf has no rpcuser/rpcpassword.");
        assert!(a.contains("지갑을 만들고") && !a.contains("cookie"));
        assert_eq!(no_address(&a), a);
        let b = no_address("디스크가 가득 찼어요");
        assert_eq!((b.as_str(), no_address(&b)), ("받을 주소를 준비하지 못했어요: 디스크가 가득 찼어요", b.clone()));
    }

    /// 가짜 채굴기로 켜기 → 살아 있음 → 무리째 끄기, 그리고 스스로 꺼진 이유까지.
    #[test]
    fn 켜고_끄고_꺼진_이유를_말한다() {
        let _g = crate::paths::TEST_ENV.lock().unwrap_or_else(|e| e.into_inner());
        let home = crate::paths::test_fixture_root().join("miner-run");
        std::fs::create_dir_all(&home).unwrap();
        std::env::set_var("PLAYX_RAVEN_HOME", &home);
        let d = std::env::temp_dir().join(format!("rv-run-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let f = d.join("kawpowminer");
        let write = |s: &str| { std::fs::write(&f, s).unwrap(); std::fs::set_permissions(&f, std::fs::Permissions::from_mode(0o755)).unwrap(); };
        let alive = |p: &str| std::process::Command::new("kill").args(["-0", p]).output().unwrap().status.success();

        // 일꾼을 따로 띄우고, 오류 쪽에 관이 찰 만큼 쓴다.
        write("#!/bin/sh\nsleep 60 &\necho $! > worker\ni=0\nwhile [ $i -lt 4000 ]; do echo 'm 12:00 kawpowminer 22.10 Mh' >&2; i=$((i+1)); done\necho done > drained\nwait\n");
        launch(kit::Kind::Kawpow, &f, &[], "p:1", false).unwrap();
        assert!(launch(kit::Kind::Kawpow, &f, &[], "p:1", false).is_err(), "두 번 켜지지 않는다");
        for _ in 0..100 { if d.join("drained").exists() { break; } std::thread::sleep(std::time::Duration::from_millis(50)); }
        assert!(d.join("drained").exists(), "오류 쪽 관이 차서 멈췄다");
        sweep_at_boot(); // 늦게 온 부팅 정리가 방금 켠 것을 끄면 안 된다
        let r = miner_running();
        assert_eq!((&r["running"], &r["power_set"]), (&json!(true), &json!(false)));
        let worker = std::fs::read_to_string(d.join("worker")).unwrap().trim().to_string();
        assert!(alive(&worker));
        assert_eq!(miner_stop().unwrap()["was_running"], true);
        std::thread::sleep(std::time::Duration::from_millis(200));
        assert!(!alive(&worker), "일꾼이 남아 전기를 먹는다");
        assert!(miner_running()["fell"].is_null(), "사람이 끈 것은 고장이 아니다");

        // 앱이 갑자기 죽은 흉내: 적어 둔 것만 남고 손에 쥔 것은 없다.
        write("#!/bin/sh\nsleep 60 &\necho $! > worker2\nwait\n");
        launch(kit::Kind::Kawpow, &f, &[], "p:1", false).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(400));
        let worker = std::fs::read_to_string(d.join("worker2")).unwrap().trim().to_string();
        let mut lost = MINER.lock().unwrap().take().unwrap();
        assert!(alive(&worker) && left_file().exists());
        sweep_at_boot();
        let _ = lost.child.wait();
        std::thread::sleep(std::time::Duration::from_millis(100));
        assert!(!alive(&worker) && !left_file().exists(), "앱이 죽은 뒤 채굴기가 남는다");
        remember(std::process::id(), std::path::Path::new("/no/such/kawpowminer"));
        sweep_left(); // 번호만 같고 이름이 다르면 안 끈다 — 이 시험이 살아 있는 것이 증거다

        write("#!/bin/sh\nprintf '\\033[31mNo usable devices\\033[0m\\n' >&2\nexit 3\n");
        launch(kit::Kind::Kawpow, &f, &[], "p:1", false).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(400));
        let r = miner_running();
        assert_eq!(r["running"], false, "죽었는데 캐는 중이라고 하면 안 된다");
        assert_eq!((&r["fell"]["code"], &r["fell"]["said"][0]), (&json!(3), &json!("No usable devices")));
        std::env::remove_var("PLAYX_RAVEN_HOME");
        let _ = std::fs::remove_dir_all(&d);
    }
}
