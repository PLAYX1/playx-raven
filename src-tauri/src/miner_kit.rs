//! 채굴 **자동 설정** — 그래픽카드·채굴기·풀·명령을 사람 대신 맞춘다. 켜는 것만 사람이 누른다.
//!
//! ## 왜 생겼나 (12-16 대표: 「레이븐코인은 채굴 코인이야」 · 「자동 설정도 중요하고」)
//!
//! 그전에는 이랬다.
//! - 모든 채굴기에 T-Rex 명령을 줬다. 기본값인 kawpowminer 는 그 말을 몰라 바로 죽었다.
//! - 전력 「70」을 NBMiner·리눅스 T-Rex 에 그대로 줬다 — 거기서는 70% 가 아니라 **70와트**다.
//! - 윈도우에서는 그래픽카드를 안 보고 「캘 수 있다」고 했다.
//! - 풀 넷 중 하나는 없는 주소, 하나는 암호화 전용 포트였다.
//!
//! 여기는 판단(순수 함수)과 읽기만 한다. 프로그램을 내려받지 않고, 채굴을 켜지 않는다.
//! 명령 근거: 각 채굴기 공식 README(2026-12-16 확인).

use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

// ── 채굴기 ────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind { TRex, GMiner, NBMiner, Kawpow }

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Os { Windows, Linux, Mac }

pub const fn this_os() -> Os {
    if cfg!(windows) { Os::Windows } else if cfg!(target_os = "macos") { Os::Mac } else { Os::Linux }
}

impl Kind {
    pub const ALL: [Kind; 4] = [Kind::TRex, Kind::GMiner, Kind::NBMiner, Kind::Kawpow];
    pub fn name(self) -> &'static str {
        match self { Kind::TRex => "T-Rex", Kind::GMiner => "GMiner", Kind::NBMiner => "NBMiner", Kind::Kawpow => "kawpowminer" }
    }
    /// 실행 파일 이름(확장자 없이).
    pub fn stem(self) -> &'static str {
        match self { Kind::TRex => "t-rex", Kind::GMiner => "miner", Kind::NBMiner => "nbminer", Kind::Kawpow => "kawpowminer" }
    }
    /// 공식 배포 자리.
    pub fn url(self) -> &'static str {
        match self {
            Kind::TRex => "https://github.com/trexminer/T-Rex/releases/latest",
            Kind::GMiner => "https://github.com/develsoftware/GMinerRelease/releases/latest",
            Kind::NBMiner => "https://github.com/NebuTech/NBMiner/releases/latest",
            Kind::Kawpow => "https://github.com/RavenCommunity/kawpowminer/releases/latest",
        }
    }
    /// 채굴기 만든 이가 떼는 몫(%) — 공식 문서 값. 우리 몫이 아니다.
    pub fn maker_fee(self) -> u32 {
        match self { Kind::TRex => 1, Kind::GMiner | Kind::NBMiner => 2, Kind::Kawpow => 0 }
    }
    fn fits(self, v: Vendor) -> bool {
        match v { Vendor::Nvidia => true, Vendor::Amd => self != Kind::TRex, Vendor::Other => false }
    }
    /// 파일 이름으로 무엇인지 안다. 모르는 프로그램에는 명령을 만들어 주지 않는다.
    pub fn of(path: &Path) -> Option<Kind> {
        let file = path.file_name()?.to_str()?.to_ascii_lowercase();
        let stem = file.strip_suffix(".exe").unwrap_or(&file);
        Kind::ALL.into_iter().find(|k| k.stem() == stem)
    }
}

/// 카드에 맞는 순서. 앞엣것이 있으면 그것을 쓴다.
pub fn order(v: Vendor) -> Vec<Kind> {
    match v {
        Vendor::Nvidia => vec![Kind::TRex, Kind::GMiner, Kind::NBMiner, Kind::Kawpow],
        Vendor::Amd => vec![Kind::Kawpow, Kind::GMiner, Kind::NBMiner],
        Vendor::Other => vec![],
    }
}

/// 아직 없을 때 **받으라고 권할** 것. 이미 받아 둔 것이 있으면 `order` 가 먼저다.
///
/// 12-17 체육관 컴퓨터 실측: T-Rex 는 크롬이 「위험한 파일」로 막고 받을 길을 주지 않는다. 막힌 것을 뚫으라고
/// 하지 않는다 — 소스가 공개돼 있고 떼는 몫이 없는 kawpowminer 를 권한다(엔비디아·AMD 둘 다 된다).
pub fn suggest(v: Vendor) -> Option<Kind> { (v != Vendor::Other).then_some(Kind::Kawpow) }

/// 풀·주소·이름에 허용하는 글자. 나머지는 명령에 싣지 않는다.
pub fn pool_ok(p: &str) -> bool {
    let Some((host, port)) = p.rsplit_once(':') else { return false };
    !host.is_empty() && !host.starts_with('-') && host.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
        && port.parse::<u16>().is_ok_and(|n| n > 0)
}
/// 레이븐코인 주소 모양(영문·숫자). 지갑이 준 값이어도 명령에 싣기 전에 한 번 더 본다.
pub fn address_ok(a: &str) -> bool { (26..=64).contains(&a.len()) && a.chars().all(|c| c.is_ascii_alphanumeric()) }
pub fn worker_name(w: &str) -> String {
    let w: String = w.trim().chars().map(|c| if c == ' ' { '_' } else { c })
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-').take(24).collect();
    if w.is_empty() { "shop".into() } else { w }
}

pub struct Order<'a> { pub pool: &'a str, pub address: &'a str, pub worker: &'a str, pub power: u32, pub vendor: Vendor, pub default_watts: Option<f64>, pub os: Os }

/// 전력 제한 인자. 걸 수 없으면 `None` — 화면이 「걸었다」고 말하지 않게 한다.
fn power_args(kind: Kind, o: &Order) -> Option<Vec<String>> {
    let p = o.power.clamp(40, 100);
    if p >= 100 || o.vendor != Vendor::Nvidia { return None; }
    match (kind, o.os) {
        // 윈도우는 %, 리눅스는 와트(공식 도움말). 기본 와트를 모르면 리눅스에서는 걸지 않는다.
        (Kind::TRex, Os::Windows) => Some(vec!["--pl".into(), p.to_string()]),
        (Kind::TRex, Os::Linux) => o.default_watts.filter(|w| *w > 0.0).map(|w| vec!["--pl".into(), ((w * p as f64 / 100.0).round() as u32).to_string()]),
        (Kind::GMiner, Os::Windows) => Some(vec!["--pl".into(), p.to_string()]),
        // % 를 빼면 와트로 읽는다.
        (Kind::NBMiner, _) => Some(vec!["--power-limit".into(), format!("{p}%")]),
        _ => None,
    }
}

/// 채굴기마다 맞는 인자. 둘째 값 = 전력 제한이 실제로 걸렸나.
pub fn args(kind: Kind, o: &Order) -> (Vec<String>, bool) {
    let who = format!("{}.{}", o.address.trim(), worker_name(o.worker));
    let pool = o.pool.trim();
    let s = |v: &[&str]| v.iter().map(|x| x.to_string()).collect::<Vec<_>>();
    let mut a = match kind {
        Kind::TRex => s(&["-a", "kawpow", "-o", &format!("stratum+tcp://{pool}"), "-u", &who, "-p", "x", "--api-bind-http", "0"]), // 로컬 조회 창구(4067)를 열지 않는다
        Kind::NBMiner => s(&["-a", "kawpow", "-o", &format!("stratum+tcp://{pool}"), "-u", &who]),
        Kind::GMiner => s(&["--algo", "kawpow", "--server", pool, "--user", &who, "--pass", "x"]),
        Kind::Kawpow => s(&["-P", &format!("stratum+tcp://{who}@{pool}")]),
    };
    match power_args(kind, o) {
        Some(p) => { a.extend(p); (a, true) }
        None => (a, o.power >= 100),
    }
}

// ── 그래픽카드 ─────────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Vendor { Nvidia, Amd, Other }

#[derive(Debug, Clone, PartialEq)]
pub struct Card { pub name: String, pub vendor: Vendor, pub vram_mb: Option<u64>, pub watts: Option<f64> }

/// 이름만 보고 캘 수 있는 **따로 꽂힌** 카드인지 가른다. CPU 안의 그래픽은 아니다.
pub fn vendor_of(name: &str) -> Vendor {
    let n = format!(" {} ", name.to_lowercase().replace("(tm)", " ").replace("(r)", " "));
    if ["nvidia", "geforce", "quadro", " rtx ", " gtx ", "tesla"].iter().any(|k| n.contains(k)) { return Vendor::Nvidia; }
    let amd = n.contains("radeon") || n.contains(" amd") || n.contains("advanced micro devices");
    if amd && ([" rx ", "radeon vii", "radeon pro", " r9 ", "instinct"].iter().any(|k| n.contains(k)) || n.contains("navi")) { return Vendor::Amd; }
    Vendor::Other
}

/// `nvidia-smi --query-gpu=name,memory.total,power.default_limit --format=csv,noheader,nounits`
pub fn parse_nvidia(out: &str) -> Vec<Card> {
    out.lines().filter_map(|l| {
        let c: Vec<&str> = l.split(',').map(str::trim).collect();
        let name = c.first().filter(|n| !n.is_empty())?.to_string();
        if c.len() < 2 { return None; } // 오류 문장은 카드가 아니다
        Some(Card { vendor: Vendor::Nvidia, name, vram_mb: c[1].parse().ok(), watts: c.get(2).and_then(|w| w.parse().ok()) })
    }).collect()
}

/// 지금 KAWPOW 가 그래픽카드 메모리에 올리는 표(DAG)의 크기(MB). 7,500 블록마다 8MB 씩 자란다.
pub fn dag_mb(height: u64) -> u64 { 1024 + height / 7500 * 8 }

/// 노드가 아직 따라잡는 중이어도 쓰게, 시각으로 어림한 높이(1분에 한 블록 · 시작 2018-01-03).
pub fn height_by_clock(now: i64) -> u64 { ((now - 1_514_999_494).max(0) / 60) as u64 }

/// 표를 올리고도 남아야 돈다.
pub fn need_mb(height: u64) -> u64 { dag_mb(height) + 300 }

pub fn best(cards: &[Card], need: u64) -> Option<&Card> {
    let fits = |c: &&Card| c.vendor != Vendor::Other && c.vram_mb.is_none_or(|m| m >= need);
    cards.iter().filter(fits).max_by_key(|c| c.vram_mb.unwrap_or(0))
}

/// 와트로 거는 채굴기는 값 하나를 **모든 카드**에 건다. 카드마다 기본 와트가 다르면 걸지 않는다(걸었다고도 안 한다).
pub fn shared_watts(cards: &[Card]) -> Option<f64> {
    let mut w = cards.iter().filter(|c| c.vendor == Vendor::Nvidia).map(|c| c.watts);
    let first = w.next()??;
    w.all(|x| x == Some(first)).then_some(first)
}

/// 🔴 드라이버가 깨진 컴퓨터에서 nvidia-smi 는 **영영 답하지 않는다.** 그때 앱까지 멈추지 않게 시간을 정한다.
pub fn run_for(program: &str, a: &[&str], limit: Duration) -> Option<String> {
    use std::io::Read;
    let mut child = crate::quiet::cmd(program).args(a)
        .stdin(std::process::Stdio::null()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::null()).spawn().ok()?;
    let mut out = child.stdout.take()?;
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || { let mut b = Vec::new(); let _ = out.read_to_end(&mut b); let _ = tx.send(b); });
    let got = rx.recv_timeout(limit).ok();
    if got.is_none() { let _ = child.kill(); }
    // 출력이 끝났어도 안 죽는 프로그램이 있다. 거두는 일로 기다리지 않는다.
    let until = Instant::now() + Duration::from_millis(if got.is_some() { 1000 } else { 300 });
    let ok = loop {
        match child.try_wait() {
            Ok(Some(s)) => break s.success(),
            Ok(None) if Instant::now() < until => std::thread::sleep(Duration::from_millis(20)),
            _ => { let _ = child.kill(); std::thread::spawn(move || { let _ = child.wait(); }); break false; }
        }
    };
    got.filter(|_| ok).map(|b| String::from_utf8_lossy(&b).to_string())
}
fn run(program: &str, a: &[&str]) -> Option<String> { run_for(program, a, Duration::from_secs(7)) }

/// 이 컴퓨터의 카드들(윈도우·리눅스). 맥은 `mining::detect_gpu` 가 본다.
pub fn cards() -> Vec<Card> {
    let mut found = run("nvidia-smi", &["--query-gpu=name,memory.total,power.default_limit", "--format=csv,noheader,nounits"])
        .map(|o| parse_nvidia(&o)).unwrap_or_default();
    let names: Vec<String> = match this_os() {
        Os::Windows => run("powershell", &["-NoProfile", "-NonInteractive", "-Command", "Get-CimInstance Win32_VideoController | ForEach-Object { $_.Name }"])
            .map(|o| o.lines().map(|l| l.trim().to_string()).filter(|l| !l.is_empty()).collect()).unwrap_or_default(),
        Os::Linux => run("lspci", &[]).map(|o| o.lines().filter(|l| l.contains("VGA compatible") || l.contains("3D controller") || l.contains("Display controller"))
            .filter_map(|l| l.split_once(": ").map(|x| x.1.trim().to_string())).collect()).unwrap_or_default(),
        Os::Mac => vec![],
    };
    let has_nv = found.iter().any(|c| c.vendor == Vendor::Nvidia);
    for name in names {
        let vendor = vendor_of(&name);
        // nvidia-smi 가 이미 메모리까지 말한 카드를 두 번 세지 않는다.
        if vendor == Vendor::Nvidia && has_nv { continue; }
        found.push(Card { name, vendor, vram_mb: None, watts: None });
    }
    found
}

/// 화면이 쓰는 판정 한 벌.
pub fn verdict(cards: &[Card], height: u64) -> Value {
    let need = need_mb(height);
    let gb = |m: u64| format!("{:.1}", m as f64 / 1024.0);
    if let Some(c) = best(cards, need) {
        return json!({
            "chipset": c.name, "can_mine": true, "apple_silicon": false, "need_gb": gb(need),
            // 화면은 code 로 번역된 말을 고른다. why 는 글로만 보여 주는 자리(켤 때 확인 결과)용.
            "code": if c.vram_mb.is_some() { "ok" } else { "memory_unknown" },
            "why": match c.vram_mb {
                Some(_) => "이 카드로 캘 수 있어요.".to_string(),
                None => format!("캘 수 있는 카드예요. 다만 그래픽 메모리가 {}GB 보다 커야 해요.", gb(need)),
            },
        });
    }
    let small = cards.iter().find(|c| c.vendor != Vendor::Other);
    let (name, code, why) = match (small, cards.first()) {
        (Some(c), _) => (c.name.clone(), "memory_small", format!("그래픽 메모리가 모자라요. 지금 레이븐 채굴에는 {}GB 가 넘게 필요한데 이 카드는 {}GB 예요.", gb(need), gb(c.vram_mb.unwrap_or(0)))),
        (None, Some(c)) => (c.name.clone(), "built_in", "레이븐 채굴에는 따로 꽂힌 NVIDIA 나 AMD 그래픽카드가 필요해요.".to_string()),
        _ => ("알 수 없음".into(), "not_found", "그래픽카드를 찾지 못했어요. 레이븐 채굴에는 NVIDIA 나 AMD 그래픽카드가 필요해요.".to_string()),
    };
    json!({ "chipset": name, "can_mine": false, "code": code, "why": why, "apple_silicon": false, "need_gb": gb(need), "have_gb": small.and_then(|c| c.vram_mb).map(gb) })
}

// ── 받아 둔 채굴기 찾기 ─────────────────────────────────────────────────

pub fn folders(home: &Path) -> Vec<PathBuf> {
    let mut v = vec![home.join("Downloads"), home.join("Desktop"), home.join("Applications"), home.join("bin")];
    if cfg!(not(windows)) { v.push("/opt/homebrew/bin".into()); v.push("/usr/local/bin".into()); }
    v
}

fn in_gminer_folder(path: &Path) -> bool { path.parent().is_some_and(|p| p.to_string_lossy().to_lowercase().contains("gminer")) }
/// 실행 권한이 없으면 「찾았어요」라고 하지 않는다.
#[cfg(unix)]
fn runnable(e: &std::fs::DirEntry) -> bool { use std::os::unix::fs::PermissionsExt; std::fs::metadata(e.path()).is_ok_and(|m| m.permissions().mode() & 0o111 != 0) }
#[cfg(not(unix))]
fn runnable(_: &std::fs::DirEntry) -> bool { true }

/// 압축을 풀면 폴더 안에 들어가므로 세 겹까지 본다. 바로가기(링크) 폴더는 안 따라간다.
pub fn find_in(dirs: &[PathBuf], os: Os) -> Vec<(Kind, PathBuf)> {
    let mut out: Vec<(Kind, PathBuf, std::time::SystemTime)> = vec![];
    let mut left = 6000usize; // 다운로드 폴더가 거대해도 화면이 멈추지 않게
    let mut todo: Vec<(PathBuf, u8)> = dirs.iter().rev().map(|d| (d.clone(), 0)).collect();
    while let Some((dir, depth)) = todo.pop() {
        let Ok(list) = std::fs::read_dir(&dir) else { continue };
        for e in list.flatten() {
            if left == 0 { break; }
            left -= 1;
            let (path, Ok(t)) = (e.path(), e.file_type()) else { continue };
            if t.is_dir() {
                if depth < 2 && !e.file_name().to_string_lossy().starts_with('.') { todo.push((path, depth + 1)); }
                continue;
            }
            let Some(kind) = Kind::of(&path) else { continue };
            let exe = path.extension().is_some_and(|x| x.eq_ignore_ascii_case("exe"));
            if exe != (os == Os::Windows) || !path.is_file() { continue; }
            // GMiner 의 파일 이름은 그냥 「miner」다. 폴더 이름까지 맞아야 GMiner 로 본다.
            if kind == Kind::GMiner && !in_gminer_folder(&path) { continue; }
            if !runnable(&e) { continue; }
            let at = e.metadata().and_then(|m| m.modified()).unwrap_or(std::time::UNIX_EPOCH);
            out.push((kind, path, at));
        }
    }
    out.sort_by(|a, b| b.2.cmp(&a.2)); // 같은 채굴기가 여럿이면 새것
    out.into_iter().map(|(k, p, _)| (k, p)).collect()
}

pub fn pick(found: &[(Kind, PathBuf)], v: Vendor) -> Option<(Kind, PathBuf)> {
    order(v).into_iter().find_map(|k| found.iter().find(|f| f.0 == k).cloned())
}

/// 사장이 적은 이름·경로. 비었으면 카드에 맞는 것을 고른다.
pub fn resolve(typed: &str, v: Vendor) -> Result<(Kind, PathBuf), String> {
    let typed = typed.trim().trim_matches('"');
    let full = Path::new(typed);
    if full.is_absolute() {
        if !full.is_file() { return Err("그 자리에 파일이 없어요.".into()); }
        let kind = Kind::of(full).filter(|k| *k != Kind::GMiner || in_gminer_folder(full)).ok_or("T-Rex · GMiner · NBMiner · kawpowminer 만 켤 수 있어요.")?;
        return Ok((kind, full.to_path_buf()));
    }
    let found = find_in(&folders(&crate::paths::home()), this_os());
    if !typed.is_empty() {
        let kind = Kind::of(full).ok_or("T-Rex · GMiner · NBMiner · kawpowminer 만 켤 수 있어요.")?;
        return found.into_iter().find(|f| f.0 == kind).ok_or_else(|| missing(kind));
    }
    pick(&found, v).ok_or_else(|| order(v).first().map(|k| missing(*k)).unwrap_or_else(|| "이 컴퓨터의 그래픽카드로는 캘 수 없어요.".into()))
}

fn missing(k: Kind) -> String { format!("{} 파일이 없어요. 받아서 압축을 풀어 다운로드 폴더에 두면 저절로 찾아요.", k.name()) }

// ── 풀 ────────────────────────────────────────────────────────────────

/// 12-17 Ravenminer 를 뺐다 — 지급이 기본으로 꺼져 있어, 저절로 골라 주면 캔 몫이 지갑에 안 온다.
/// 2026-12-16 에 채굴 인사(mining.subscribe)로 답을 받은 자리만. 추천이 아니라 출발점이다.
pub const POOLS: &[(&str, &str)] = &[
    ("2Miners", "asia-rvn.2miners.com:6060"),
    ("HeroMiners", "kr.ravencoin.herominers.com:1140"),
    ("WoolyPooly", "pool.woolypooly.com:55555"),
    ("Nanopool", "rvn-asia1.nanopool.org:10400"),
];

/// 채굴기처럼 인사해 보고 걸린 시간. 주소·이름은 보내지 않는다.
pub async fn hello(pool: &str) -> Option<u64> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let t = Instant::now();
    tokio::time::timeout(Duration::from_secs(5), async {
        let mut s = tokio::net::TcpStream::connect(pool).await.ok()?;
        s.write_all(b"{\"id\":1,\"method\":\"mining.subscribe\",\"params\":[\"kawpowminer/1.2.4\"]}\n").await.ok()?;
        let mut b = [0u8; 512];
        let n = s.read(&mut b).await.ok()?;
        hello_ok(&b[..n]).then(|| t.elapsed().as_millis() as u64)
    }).await.ok().flatten()
}
pub fn hello_ok(b: &[u8]) -> bool {
    let text = String::from_utf8_lossy(b);
    text.lines().next().and_then(|l| serde_json::from_str::<Value>(l).ok()).is_some_and(|v| v["id"] == 1 && v["error"].is_null() && v["result"].is_array())
}

/// 답한 풀 중 가장 빠른 곳.
pub async fn nearest() -> Option<&'static str> {
    let mut set = tokio::task::JoinSet::new();
    for (_, url) in POOLS.iter().copied() { set.spawn(async move { (hello(url).await, url) }); }
    let mut top: Option<(u64, &'static str)> = None;
    while let Some(r) = set.join_next().await {
        if let Ok((Some(ms), url)) = r { if top.is_none_or(|t| ms < t.0) { top = Some((ms, url)); } }
    }
    top.map(|t| t.1)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn o(os: Os, vendor: Vendor, power: u32) -> Order<'static> {
        Order { pool: "p.example:1", address: "RADDR", worker: "rig 1", power, vendor, default_watts: Some(200.0), os }
    }
    fn line(k: Kind, x: &Order) -> String { args(k, x).0.join(" ") }

    #[test]
    fn 채굴기마다_공식_문서의_명령을_준다() {
        let w = o(Os::Windows, Vendor::Nvidia, 70);
        assert_eq!(line(Kind::Kawpow, &w), "-P stratum+tcp://RADDR.rig_1@p.example:1");
        assert_eq!(line(Kind::TRex, &w), "-a kawpow -o stratum+tcp://p.example:1 -u RADDR.rig_1 -p x --api-bind-http 0 --pl 70");
        assert_eq!(line(Kind::GMiner, &w), "--algo kawpow --server p.example:1 --user RADDR.rig_1 --pass x --pl 70");
        assert_eq!(line(Kind::NBMiner, &w), "-a kawpow -o stratum+tcp://p.example:1 -u RADDR.rig_1 --power-limit 70%");
    }

    /// 🔴 「70」이 70와트가 되면 카드가 기어간다.
    #[test]
    fn 리눅스_티렉스의_전력은_와트다() {
        let l = o(Os::Linux, Vendor::Nvidia, 70);
        assert!(line(Kind::TRex, &l).ends_with("--pl 140"));
        let (a, on) = args(Kind::TRex, &Order { default_watts: None, ..l });
        assert!(!a.contains(&"--pl".to_string()) && !on, "기본 와트를 모르면 걸지 않고, 걸었다고도 안 한다");
    }

    #[test]
    fn 못_거는_전력은_걸었다고_하지_않는다() {
        assert!(!args(Kind::Kawpow, &o(Os::Windows, Vendor::Nvidia, 70)).1);
        assert!(!args(Kind::GMiner, &o(Os::Windows, Vendor::Amd, 70)).1);
        assert!(!args(Kind::GMiner, &o(Os::Linux, Vendor::Nvidia, 70)).1);
        assert!(args(Kind::Kawpow, &o(Os::Windows, Vendor::Nvidia, 100)).1);
    }

    #[test]
    fn 카드를_가른다() {
        for n in ["NVIDIA GeForce RTX 3060", "NVIDIA Corporation GA106 [GeForce RTX 3060]"] { assert_eq!(vendor_of(n), Vendor::Nvidia, "{n}"); }
        for n in ["AMD Radeon RX 6700 XT", "Radeon (TM) RX 580", "Advanced Micro Devices, Inc. [AMD/ATI] Navi 22"] { assert_eq!(vendor_of(n), Vendor::Amd, "{n}"); }
        for n in ["AMD Radeon(TM) Graphics", "Intel(R) UHD Graphics 630", "Microsoft Basic Display Adapter", "Apple M1 Max"] { assert_eq!(vendor_of(n), Vendor::Other, "{n}"); }
    }

    #[test]
    fn 엔비디아_답을_읽고_오류_문장은_버린다() {
        let c = parse_nvidia("NVIDIA GeForce RTX 3060, 12288, 170.00\nNVIDIA GeForce GTX 1050, 2048, [N/A]\n");
        assert_eq!((c[0].vram_mb, c[0].watts), (Some(12288), Some(170.0)));
        assert_eq!((c[1].vram_mb, c[1].watts), (Some(2048), None));
        assert!(parse_nvidia("NVIDIA-SMI has failed because it couldn't communicate\n").is_empty());
    }

    #[test]
    fn 메모리가_모자라면_못_캔다고_숫자로_말한다() {
        let h = 4_600_000;
        assert_eq!(dag_mb(h), 1024 + 613 * 8);
        let card = |m| Card { name: "카드".into(), vendor: Vendor::Nvidia, vram_mb: m, watts: None };
        assert_eq!(verdict(&[card(Some(12288))], h)["can_mine"], true);
        let no = verdict(&[card(Some(4096))], h);
        assert_eq!(no["can_mine"], false);
        assert!(no["why"].as_str().unwrap().contains("4.0GB"), "{no}");
        assert_eq!((&no["code"], &no["have_gb"]), (&json!("memory_small"), &json!("4.0")));
        assert_eq!(verdict(&[card(None)], h)["can_mine"], true);
        assert_eq!(verdict(&[], h)["can_mine"], false);
        // 작은 카드와 큰 카드가 같이 있으면 큰 것으로.
        assert_eq!(best(&[card(Some(2048)), card(Some(8192))], need_mb(h)).unwrap().vram_mb, Some(8192));
    }

    #[test]
    fn 압축을_푼_폴더_안의_채굴기를_찾는다() {
        let d = std::env::temp_dir().join(format!("rv-miner-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let put = |p: &str| { let f = d.join(p); std::fs::create_dir_all(f.parent().unwrap()).unwrap(); std::fs::write(&f, "").unwrap();
            #[cfg(unix)] { use std::os::unix::fs::PermissionsExt; if p != "kawpowminer" { std::fs::set_permissions(&f, std::fs::Permissions::from_mode(0o755)).unwrap(); } } };
        for p in ["t-rex-0.26.8-win/t-rex.exe", "gminer_3_44/miner.exe", "other/miner.exe", "a/b/c/d/nbminer.exe", "t-rex", "kawpowminer", "kawpowminer.exe.txt"] { put(p); }
        let f = find_in(&[d.clone()], Os::Windows);
        let mut kinds: Vec<_> = f.iter().map(|x| x.0.name()).collect(); kinds.sort();
        assert_eq!(kinds, ["GMiner", "T-Rex"], "남의 miner.exe·너무 깊은 것·다른 확장자는 아니다");
        assert_eq!(pick(&f, Vendor::Nvidia).unwrap().0, Kind::TRex);
        assert_eq!(pick(&f, Vendor::Amd).unwrap().0, Kind::GMiner, "T-Rex 는 AMD 를 못 쓴다");
        assert_eq!(find_in(&[d.clone()], Os::Linux), vec![(Kind::TRex, d.join("t-rex"))], "실행 권한이 없는 kawpowminer 는 찾은 것이 아니다");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn 모르는_프로그램과_이상한_글자는_안_받는다() {
        assert!(Kind::of(Path::new("/tmp/evil")).is_none());
        assert!(resolve("sh", Vendor::Nvidia).is_err());
        assert_eq!(worker_name("가게 1; rm"), "_1_rm");
        assert_eq!(worker_name(" "), "shop");
        for p in ["-x:1", "a b:1", "host", "host:0", "host:99999", "a@b:1"] { assert!(!pool_ok(p), "{p}"); }
        for (_, u) in POOLS { assert!(pool_ok(u), "{u}"); }
    }

    #[test]
    fn 막히지_않고_받을_수_있는_것을_권한다() {
        for v in [Vendor::Nvidia, Vendor::Amd] { assert!(suggest(v).is_some_and(|k| k == Kind::Kawpow && k.fits(v))); }
        assert_eq!(suggest(Vendor::Other), None);
        assert!(POOLS.iter().all(|(n, _)| *n != "Ravenminer"), "지급이 꺼진 풀을 저절로 고른다");
    }

    #[cfg(unix)]
    #[test]
    fn 답하지_않는_프로그램에_붙잡히지_않는다() {
        let t = Instant::now();
        assert_eq!(run_for("sleep", &["30"], Duration::from_millis(200)), None);
        assert!(t.elapsed() < Duration::from_secs(3));
        assert_eq!(run_for("echo", &["카드"], Duration::from_secs(5)).unwrap().trim(), "카드");
        assert_eq!(run_for("false", &[], Duration::from_secs(5)), None);
    }

    #[test]
    fn 카드마다_와트가_다르면_걸지_않는다() {
        let two = |b: &str| shared_watts(&parse_nvidia(&format!("RTX 3080, 10240, 320.00\nRTX 3060, 12288, {b}")));
        assert_eq!(two("320.00"), Some(320.0));
        assert_eq!(two("170.00"), None);
        assert_eq!(two("[N/A]"), None);
        assert_eq!(shared_watts(&[]), None);
    }

    #[test]
    fn 주소_모양을_본다() {
        assert!(address_ok("RNm4LMBGyfH8ddCGvncQKrMtxEydxwhUJL"));
        for a in ["", "R", "R -o evil", "RNm4LMBGyfH8ddCGvncQKrMtxEydxwhUJL@x"] { assert!(!address_ok(a), "{a}"); }
    }

    #[test]
    fn 풀의_인사를_알아듣는다() {
        assert!(hello_ok(b"{\"id\":1,\"result\":[null,\"08aa51\"],\"error\":null}\n"));
        assert!(!hello_ok(b"") && !hello_ok(b"HTTP/1.1 400") && !hello_ok(b"{\"id\":1,\"result\":null,\"error\":[1]}\n"));
    }

    #[test]
    fn 순서에_든_채굴기는_그_카드를_쓸_수_있다() {
        for v in [Vendor::Nvidia, Vendor::Amd] { assert!(order(v).iter().all(|k| k.fits(v))); }
    }
}
