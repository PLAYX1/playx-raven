//! Making this machine reachable from outside the shop.
//!
//! ## The problem this fixes
//!
//! The phone server binds to the local network, so a sale link looks like
//! `http://192.168.0.5:8790/buy?id=…`. That address exists only inside the
//! building. Posted on X it opens for nobody — which quietly turns "online
//! selling" into "selling to people standing in the shop".
//!
//! A home computer is behind a router that refuses unsolicited connections.
//! Getting past that means either opening a port on the router — which most
//! owners cannot do and should not be talked into — or letting something
//! outside hold the connection open on our behalf. That is a tunnel.
//!
//! ## What it costs, said plainly
//!
//! Everything else in this app talks to 127.0.0.1. A tunnel is the one piece
//! that puts a company between the shop and its customers: Cloudflare carries
//! the traffic, and while payments are still signed by wallets and settled on
//! the chain, the *page* is served through them. The app must say so rather
//! than presenting a public URL as if it appeared by magic.
//!
//! ## The trap with the free version
//!
//! `--url` mode issues a throwaway hostname and a new one on every restart.
//! A link posted to X on Monday is dead on Tuesday, and the customer sees an
//! error rather than a shop. So the UI has to warn before anyone publishes one,
//! and a shop that sells regularly needs a named tunnel on their own domain.

use serde_json::{json, Value};
use std::io::{BufRead, BufReader};
use std::process::{Child, Stdio};
use std::sync::Mutex;

/// The running tunnel, if any. Killed when the app exits or the owner stops it.
static CHILD: Mutex<Option<Child>> = Mutex::new(None);
static URL: Mutex<Option<String>> = Mutex::new(None);
/// 다시 알리는 심장이 이미 뛰고 있는가. 켰다 껐다를 반복하면 루프가 하나씩
/// 늘어나고, 그만큼 릴레이에 같은 글을 여러 번 보낸다 — 차단당하는 길이다.
static BEAT: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Percent-encoding for share URLs.
///
/// Written out rather than pulled from a crate: this needs the strict RFC 3986
/// unreserved set, and several encoding helpers leave `+`, `&` or `/` alone —
/// which silently truncates a shared message at the first ampersand.
pub fn urlencode(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}

/// cloudflared 가 어디 있나.
///
/// 🔴 **`which` 로 찾으면 안 된다.** Finder 에서 켠 앱의 `PATH` 는
/// `/usr/bin:/bin:/usr/sbin:/sbin` 뿐이다 — 터미널에서 보이는 `/opt/homebrew/bin`
/// 이 없다. 그래서 cloudflared 가 **멀쩡히 깔려 있는데도** 화면은
/// 「없습니다 — 터미널에서 brew install 하세요」라고 말했다.
///
/// 사장은 시키는 대로 터미널을 열어 다시 깔고, 그래도 안 되는 것을 본다.
/// 실제로 이 컴퓨터가 그 상태였다(`/opt/homebrew/bin/cloudflared` 있음).
///
/// 그래서 **아는 자리를 직접 본다.** PATH 는 마지막 수단이다.
pub fn find_cloudflared() -> Option<std::path::PathBuf> {
    // 11-11 우리가 받은 것은 **고정 판·지문이 맞을 때만** 쓴다(아래 `tunnel_install`).
    //   지문 표가 없거나 맞지 않는 옛 파일(해시 없이 받던 시절 것)은 실행하지 않는다.
    if let Some(p) = verified_ours() {
        return Some(p);
    }
    #[cfg(test)]
    if NO_SYSTEM_TOOL.load(std::sync::atomic::Ordering::SeqCst) {
        return None;
    }
    for p in [
        "/opt/homebrew/bin/cloudflared", // 애플 실리콘 brew
        "/usr/local/bin/cloudflared",    // 인텔 brew · 수동 설치
        "/usr/bin/cloudflared",
        "/snap/bin/cloudflared",
        "C:\\Program Files (x86)\\cloudflared\\cloudflared.exe",
    ] {
        let p = std::path::PathBuf::from(p);
        if p.is_file() {
            return Some(p);
        }
    }
    None

}

/// 시험 전용 — 이 컴퓨터에 따로 깔린 도구를 못 본 척한다(새 컴퓨터처럼 처음부터 받아 보게).
#[cfg(test)]
pub(crate) static NO_SYSTEM_TOOL: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// 바깥에 우체국 창구만 내주나(outside.rs). **처음 값도, 여는 중에도, 닫은 뒤에도 참이다** —
/// 가게까지 열기로 한 것을 확인한 [`widen`] 한 곳에서만 내린다. 그래서 앞서 죽은 앱이 남긴 터널로 온 요청도 창구 말고는 막힌다.
/// (시험은 터널 이름으로 손님 길을 두드리는 것이 많아 내린 채 시작한다.)
static POST_ONLY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(!cfg!(test));
/// 문을 넓히는 일과 좁히는 일은 겹치지 않는다 — 옛 판단으로 넓힌 것이 방금 좁힌 것을 덮지 못하게.
static WIDTH: Mutex<()> = Mutex::new(());
/// 사람이 「바깥 연결 끄기」를 눌렀다(또는 앱이 꺼지는 중). 앱을 다시 켤 때까지 스스로 열지 않는다.
static HELD: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
/// 여는 일은 한 번에 하나만 — 둘이 겹치면 뒤엣것이 앞엣것을 유령으로 보고 죽인다(`kill_orphans`).
static OPENING: Mutex<()> = Mutex::new(());

pub(crate) fn post_only() -> bool {
    POST_ONLY.load(std::sync::atomic::Ordering::SeqCst)
}
pub(crate) fn held() -> bool {
    HELD.load(std::sync::atomic::Ordering::SeqCst)
}
/// 그 가운데 가게 문만 잡아 두는 것 — 「끄기」 뒤에 「쪽지 전해 주기」만 다시 켠 때.
static SHOP_HELD: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
pub(crate) fn shop_held() -> bool {
    SHOP_HELD.load(std::sync::atomic::Ordering::SeqCst)
}
/// 사람이 「바깥 연결」을 다시 켰다 — 다 푼다.
fn release() {
    SHOP_HELD.store(false, std::sync::atomic::Ordering::SeqCst);
    HELD.store(false, std::sync::atomic::Ordering::SeqCst);
}
/// 「쪽지 전해 주기」만 다시 켰다 — 창구까지만 푼다.
pub(crate) fn release_post() {
    // 가게를 먼저 잡고 나서 푼다 — 그 사이에 가게까지 열리지 않게.
    if held() { SHOP_HELD.store(true, std::sync::atomic::Ordering::SeqCst); }
    HELD.store(false, std::sync::atomic::Ordering::SeqCst);
}

/// 지금 살아 있는 터널 주소 — 우체국 창구든 가게든. **릴레이 쪽만** 쓴다.
/// 가게·지도·게임·배송지 화면은 [`shop_url`](= `tunnel_status` 의 `url`)을 본다.
pub(crate) fn alive_url() -> Option<String> {
    // 🔴 **「시작했다」를 기억하는 것과 「살아 있다」는 다른 일이다.**
    //
    //    여태 `CHILD` 가 `Some` 이기만 하면 「켜짐」이라고 답했다. cloudflared 가
    //    죽어도 그 기억은 남는다. 그래서 화면은 초록인데 주소는 530 을 내고,
    //    **앱은 그 죽은 주소를 릴레이에 계속 공지했다** — QR 을 찍은 손님이
    //    죽은 주소로 간다. 사진이 안 보이는 것보다 나쁘다.
    //
    //    `try_wait()` 로 실제로 끝났는지 본다. 끝났으면 기억을 지운다 —
    //    그래야 다음 공지에 죽은 주소가 안 실린다.
    let running = {
        let mut g = match CHILD.lock() {
            Ok(g) => g,
            Err(e) => e.into_inner(),
        };
        match g.as_mut() {
            None => false,
            Some(c) => match c.try_wait() {
                Ok(None) => true,          // 아직 돌고 있다
                _ => {
                    *g = None;             // 죽었다. 기억을 지운다
                    if let Ok(mut u) = URL.lock() {
                        *u = None;
                    }
                    false
                }
            },
        }
    };
    if !running { return None; }
    URL.lock().ok().and_then(|g| g.clone())
}

/// 손님에게 줄 수 있는 바깥 주소. 우체국 창구만 열린 동안은 **없다** — 그 주소로 가면 404 다.
pub(crate) fn shop_url() -> Option<String> {
    if post_only() { return None; }
    alive_url()
}

/// 지금 열린 문.
pub(crate) fn door() -> crate::outside::Door {
    use crate::outside::Door;
    match (alive_url().is_some(), post_only()) {
        (false, _) => Door::Closed,
        (true, true) => Door::Post,
        (true, false) => Door::Full,
    }
}

/// Is cloudflared installed, and is a tunnel up?
///
/// `running`·`url` 은 **가게가** 바깥에 열렸나이다. 우체국 창구만 열린 것은 `post` 로 따로 말한다.
#[tauri::command(async)]
pub fn tunnel_status() -> Value {
    let found = find_cloudflared();
    let installed = found.is_some();
    let url = shop_url();
    let running = url.is_some();
    let post = post_only() && alive_url().is_some();

    json!({
        "installed": installed,
        "running": running,
        "post": post,
        "url": url,
        // 🔴 「터미널에서 brew install 하세요」라고 적어 두면 안 된다. 이
        // 프로그램의 사장은 70대이고, 터미널을 열어 본 적이 없다. 우리가 받는다.
        "how": if installed { "" } else { "받기" },
        "path": found.as_ref().map(|p| p.to_string_lossy().to_string()),
    })
}

/// 앞서 남은 cloudflared 중 **우리 포트를 물고 있는 것**만 정리한다.
///
/// 고르는 조건이 두 겹이다. 이름이 `cloudflared` 이고, **명령줄에 우리 주소가
/// 그대로 들어 있어야** 한다. 둘 다 맞아야 죽인다 — 이 컴퓨터에서 남이
/// 자기 일로 켜 둔 터널을 죽이면 그건 우리가 낸 사고다.
/// 이 `ps` 한 줄이 **우리가 남긴 터널**인가.
///
/// 죽이는 일이라 판단을 떼어 둔다. 여기가 무르면 남의 프로그램을 죽인다.
fn is_our_orphan(line: &str, want: &str) -> bool {
    let line = line.trim();
    line.contains("cloudflared") && line.contains(want) && !line.contains("ps -axo")
}

fn kill_orphans(port: u16) -> usize {
    let want = format!("http://127.0.0.1:{port}");
    // 🔴 윈도우에는 `ps` 도 `kill` 도 없다. 여기가 유닉스 명령뿐이라
    //    **윈도우에서는 유령이 하나도 안 치워졌다** — 맥에서 고친 그 병이
    //    윈도우에는 그대로 남아 있었던 것이다.
    #[cfg(target_os = "windows")]
    {
        // 명령줄까지 보고 **우리 포트를 물고 있는 것만** 고른다.
        let script = format!(
            "Get-CimInstance Win32_Process -Filter \"Name='cloudflared.exe'\" |              Where-Object {{ $_.CommandLine -like '*{}*' }} |              ForEach-Object {{ Stop-Process -Id $_.ProcessId -Force; 'killed' }}",
            want
        );
        let out = crate::quiet::cmd("powershell")
            .args(["-NoProfile", "-Command", &script])
            .output();
        return out
            .map(|o| String::from_utf8_lossy(&o.stdout).matches("killed").count())
            .unwrap_or(0);
    }
    #[cfg(not(target_os = "windows"))]
    {
    let out = match crate::quiet::cmd("ps").args(["-axo", "pid=,command="]).output() {
        Ok(o) => o,
        Err(_) => return 0,
    };
    let mut n = 0;
    for line in String::from_utf8_lossy(&out.stdout).lines() {
        if !is_our_orphan(line, &want) {
            continue;
        }
        let pid = match line.split_whitespace().next().and_then(|p| p.parse::<i32>().ok()) {
            Some(p) if p > 1 => p,
            _ => continue,
        };
        if std::process::id() as i32 == pid {
            continue;
        }
        let _ = crate::quiet::cmd("kill").arg(pid.to_string()).output();
        n += 1;
    }
    n
    }
}

/// Opens a public address that forwards to the phone server.
///
/// Reads cloudflared's own output for the hostname rather than guessing it.
/// The process stays alive for as long as the app does; stopping it closes the
/// address immediately, which is the only "take it down" that actually works.
#[tauri::command]
pub async fn tunnel_start() -> Result<Value, String> {
    // 사람이 직접 켰다 — 다음에 앱을 켤 때도 가게까지 연다.
    // 못 적었으면 열지 않는다(끈 상태도 그대로 둔다).
    crate::outside::set_by_hand(true)?;
    release();
    crate::outside::open_by_hand().await
}

fn opened_json(url: &str) -> Value {
    json!({
        "url": url,
        // Said every time, not once in a help page: this is the fact
        // that breaks a link somebody already posted.
        "warning": "이 주소는 임시입니다. 앱이나 터널을 다시 켜면 주소가 바뀌고, \
                    이미 올린 링크는 열리지 않습니다.",
    })
}

/// 가게 문이 바깥에 열렸다고 알린다. 우체국 창구만 열 때는 부르지 않는다.
fn shop_opened(url: &str) {
    // 문이 열렸다고 손님에게 알린다. 이게 없으면 장터에서 이 가게의
    // 주문 버튼이 안 생긴다 — 체인에는 안 바뀌는 것만 적혀 있어서,
    // **지금 어디서 받는지**는 여기서만 나간다.
    announce_now(Some(url.to_string()));
    // 무료 고정 링크(/s/)를 새 주소로 바로 옮긴다(map.rs) — 5분 박동을 기다리지 않는다.
    crate::map::tunnel_changed();
    // 오락실 게임 알림의 판매자 게이트웨이(gw)도 새 주소로 다시 싼다(지갑 서명 없이 — arcade_keep.rs).
    crate::arcade_keep::address_changed();
}

/// 가게까지 넓힌다. 넓히기 직전에 **지금도** 가게를 열 컴퓨터인지 다시 본다(그새 「지갑」으로 바꿨을 수 있다).
fn widen() -> bool {
    let _w = WIDTH.lock().unwrap_or_else(|e| e.into_inner());
    if !crate::outside::shop_wanted() { return false; }
    POST_ONLY.store(false, std::sync::atomic::Ordering::SeqCst);
    true
}

/// 창구만 남긴다. 가게가 열려 있었으면 「닫았다」고 알린다. 여는 중이어도 먹는다 — 다 연 뒤에 [`widen`] 이 다시 묻는다.
pub(crate) fn narrow() {
    let was_shop = {
        let _w = WIDTH.lock().unwrap_or_else(|e| e.into_inner());
        !POST_ONLY.swap(true, std::sync::atomic::Ordering::SeqCst)
    };
    // 좁힌 뒤에 알린다 — 순서가 바뀌면 그 사이 온 손님이 반쯤 열린 가게를 본다.
    if was_shop { announce_now(None); }
}

/// 앞서 죽은 앱이 남긴 터널을 치운다. 이번에 우리가 띄운 것이 있으면 아무것도 안 한다.
pub(crate) fn sweep_left_over(port: u16) {
    if cfg!(test) || !crate::single::alone() { return; }
    let _one = OPENING.lock().unwrap_or_else(|e| e.into_inner());
    if CHILD.lock().unwrap_or_else(|e| e.into_inner()).is_some() { return; }
    let n = kill_orphans(port);
    if n > 0 { eprintln!("[tunnel] 지난번에 남은 바깥 연결 {n}개를 닫았습니다"); }
}

/// 터널을 연다. 부르는 곳은 outside.rs 뿐이다(한 번에 하나 · 지금 사실을 보고 나서).
/// 다 열릴 때까지는 창구만 내준다. 우체국이면 가게 쪽에는 아무것도 알리지 않는다.
pub(crate) fn open(port: u16, door: crate::outside::Door) -> Result<Value, String> {
    use crate::outside::Door;
    let _one = OPENING.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(url) = alive_url() {
        if self::door() == door { return Ok(opened_json(&url)); }
        // 문의 종류가 바뀌면 주소도 새로 받는다 — 우체국 주소와 가게 주소가 이어지지 않게.
        close();
    }
    narrow();

    // 전체 경로로 부른다. 이름만 주면 PATH 를 타고, Finder 에서 켠 앱의
    // PATH 에는 brew 자리가 없다.
    let exe = find_cloudflared()
        .ok_or_else(|| "바깥 연결 준비물이 아직 없습니다. 「준비물 받고 켜기」를 눌러 주세요.".to_string())?;

    // 🔴 **앞서 남은 유령을 먼저 치운다.**
    //
    //    `CHILD` 는 **이번에 켠 앱이 띄운 자식**만 기억한다. 앱을 껐다 켜면
    //    그 기억은 사라지는데 cloudflared 는 그대로 남는다. 실측(2026-08-25):
    //    5시간 10분째 살아 있으면서 **바깥 연결이 0개**인 프로세스가 있었다.
    //    떠 있기만 하고 주소를 못 받은 채 멈춘 것이다. 같은 자리에서 새로
    //    띄우면 붙는 것도 확인했다 — 망 문제가 아니라 그 프로세스 문제다.
    //
    //    그동안 사장은 「켰는데 왜 가게가 안 보이지」를 몇 시간씩 겪는다.
    //
    //    🔴 이름으로 싹 죽이지 않는다. **우리 포트를 물고 있는 것만** 고른다 —
    //    남이 자기 일로 켜 둔 cloudflared 를 죽이면 그건 우리가 낸 사고다.
    kill_orphans(port);
    // 윈도우에서 cloudflared 콘솔 창이 뜨지 않게 한다(맥·리눅스는 Command::new 와 같다).
    //
    // 🔴 띄우자마자 `CHILD` 에 넣는다. 주소를 받은 뒤에야 넣으면, 그 몇 초 사이에 끈 앱이 무엇을 죽일지 몰라 터널이 남는다.
    //    자물쇠를 쥔 채 「껐나」를 보고 띄운다 — 끄는 쪽(`HELD` → `close`)은 안 띄웠거나 이미 들어 있는 것을 본다.
    let mut slot = CHILD.lock().unwrap_or_else(|e| e.into_inner());
    if held() { return Err("바깥 연결을 껐습니다.".into()); }
    let mut child = crate::quiet::cmd(exe)
        .args([
            "tunnel",
            "--url",
            &format!("http://127.0.0.1:{port}"),
            // Without this the banner and update checks bury the hostname.
            "--no-autoupdate",
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("cloudflared를 실행하지 못했습니다: {e}"))?;

    // The hostname is announced on stderr, usually within a few seconds.
    let stderr = child.stderr.take();
    let stdout = child.stdout.take();
    *slot = Some(child);
    drop(slot);
    let Some(stderr) = stderr else {
        close();
        return Err("cloudflared 출력을 읽지 못했습니다".into());
    };

    // 아무 말 없이 멈춘 도구를 영영 기다리지 않는다 — 1분이 지나도 주소가 없으면 닫는다(그러면 아래 읽기가 끝난다).
    let got = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    {
        let got = got.clone();
        std::thread::spawn(move || {
            for _ in 0..120 {
                std::thread::sleep(std::time::Duration::from_millis(500));
                if got.load(std::sync::atomic::Ordering::SeqCst) { return; }
            }
            close();
        });
    }
    let mut found: Option<String> = None;
    let mut reader = BufReader::new(stderr);
    // 🔴 `reader.lines()` 는 reader 를 통째로 가져간다. 그러면 주소를 찾은 뒤
    //    남은 출력을 비울 방법이 없어진다. 한 줄씩 손으로 읽는다.
    let mut line = String::new();
    for _ in 0..80 {
        line.clear();
        match std::io::BufRead::read_line(&mut reader, &mut line) {
            Ok(0) | Err(_) => break,
            Ok(_) => {}
        }
        let line = line.trim_end().to_string();
        if let Some(pos) = line.find("https://") {
            let rest = &line[pos..];
            let url: String = rest
                .chars()
                .take_while(|c| !c.is_whitespace() && *c != '|')
                .collect();
            if url.contains("trycloudflare.com") {
                found = Some(url);
                break;
            }
        }
    }

    got.store(true, std::sync::atomic::Ordering::SeqCst);

    // 🔴 **파이프를 계속 비워 줘야 한다.**
    //
    //    주소를 찾고 나면 여기서 읽기를 멈췄다. 그런데 cloudflared 는 그 뒤로도
    //    계속 기록을 뱉는다. 아무도 안 읽으면 파이프(64KB)가 차고, 그 순간
    //    cloudflared 가 **멈추거나 죽는다.** 그러면 화면은 「켜짐」인데 주소는
    //    530 이 되고, 앱은 그 죽은 주소를 손님에게 계속 공지한다.
    //
    //    실측으로 갈렸다 — 같은 명령을 터미널에서 돌리면 출력이 파일로 가서
    //    안 막히고 몇 시간이고 산다. 앱이 띄운 것만 죽었다.
    //
    //    버리는 스레드를 하나 둔다. 읽어서 그냥 버린다.
    {
        use std::io::Read;
        if let Some(mut out) = stdout {
            std::thread::spawn(move || {
                let mut buf = [0u8; 4096];
                while matches!(out.read(&mut buf), Ok(n) if n > 0) {}
            });
        }
        // stderr 는 위에서 주소를 찾느라 이미 가져갔다. 그 나머지도 계속 비운다.
        let mut rest = reader;
        std::thread::spawn(move || {
            let mut buf = [0u8; 4096];
            while matches!(rest.read(&mut buf), Ok(n) if n > 0) {}
        });
    }

    let Some(url) = found else {
        close();
        return Err(if held() { "바깥 연결을 껐습니다." } else { "주소를 받지 못했습니다. 인터넷 연결을 확인해 주세요." }.into());
    };
    *URL.lock().unwrap_or_else(|e| e.into_inner()) = Some(url.clone());
    // 여는 몇 초 사이에 끄거나 바꿨으면 연 것을 도로 닫는다.
    if held() || alive_url().is_none() || !crate::outside::still_open() {
        close();
        return Err("바깥 연결을 껐습니다.".into());
    }
    if door == Door::Full && widen() { shop_opened(&url); }
    start_heartbeat();
    Ok(opened_json(&url))
}

/// 사람이 누른 「바깥 연결 끄기」. 우체국 창구까지 함께 닫고, 앱을 다시 켤 때까지 스스로 열지 않는다.
#[tauri::command(async)]
pub fn tunnel_stop() -> Result<(), String> {
    HELD.store(true, std::sync::atomic::Ordering::SeqCst);
    close();
    // 닫는 것이 먼저다. 못 적었으면 다음에 켤 때 다시 열릴 수 있다고 알려야 한다.
    crate::outside::set_by_hand(false)
}

/// Closes the public address.
pub(crate) fn close() {
    if let Ok(mut g) = CHILD.lock() {
        if let Some(mut c) = g.take() {
            let _ = c.kill();
            let _ = c.wait();
        }
    }
    if let Ok(mut g) = URL.lock() {
        *g = None;
    }
    // 🔴 닫았다고도 반드시 알린다. 안 하면 손님이 죽은 주소로 가서 아무것도
    // 안 뜨는 화면을 보고, 「가게가 닫혔다」와 「내 폰이 고장났다」를 구별할
    // 수 없다. 버튼이 없는 편이 정직하다.
    // 우체국 창구만 열려 있었으면 가게는 이미 닫힌 것이라 알릴 것이 없다.
    narrow();
}

/// 이 주소가 아직 지금 주소면 닫는다(심장이 두드리는 몇 초 사이에 바뀌었으면 그대로 둔다).
pub(crate) fn close_if(url: &str) {
    if alive_url().as_deref() == Some(url) { close(); }
}

/// 지금 가게 주소를 릴레이에 올린다 — **부르는 쪽을 안 세우고.**
///
/// 릴레이 세 곳에 붙는 데 몇 초가 걸린다. 그동안 「바깥에서 열기」 스위치가
/// 멈춰 있으면 사장은 껐다 켰다를 반복하고, 그때마다 터널 주소가 또 바뀐다.
///
/// 가게 이름은 `shop.json` 에서 읽는다. 아직 체인에 등록을 안 했으면 이름이
/// 없고, 그러면 **아무것도 안 한다** — 알릴 간판이 없는 것이지 오류가 아니다.
/// 이 주소가 **지금 진짜로 답하는가.**
///
/// 임시 터널은 프로세스가 살아 있어도 주소가 먼저 죽는다. 그때 그 주소를
/// 공지하면 손님만 헛걸음한다. 짧게 두드려 보고, 안 열리면 안 알린다.
///
/// ⚠️ 느린 것과 죽은 것은 다르다 — 8초는 기다린다. 가게 와이파이가 느릴 수 있다.
async fn url_answers(url: &str) -> bool {
    match reqwest::Client::new()
        .get(url)
        .timeout(std::time::Duration::from_secs(8))
        .send()
        .await
    {
        // 404 라도 서버가 답한 것이다. 우리가 보는 것은 **닿는가**뿐이다.
        Ok(_) => true,
        Err(_) => false,
    }
}

fn announce_now(url: Option<String>) {
    let asset = std::fs::read_to_string(crate::paths::app_file("shop.json"))
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .and_then(|v| {
            // 🔴 `asset` 이 아니라 `chain_asset` 이다. 앞의 것은 사장이
                // 치는 중인 글자(`GANGNAM_CAFE`)라, 그걸로 공지하면 손님이
                // 찾는 이름(`SHOP.GANGNAM_CAFE`)과 안 맞아 아무도 못 찾는다.
                // 이 칸은 발행 거래가 성공한 뒤에만 채워진다.
                v.get("chain_asset")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        });
    let Some(asset) = asset else { return };

    tauri::async_runtime::spawn(async move {
        let _ = crate::shopkey::announce(&asset, url.as_deref().unwrap_or("")).await;
    });
}

/// 몇 시간마다 같은 공지를 다시 올린다.
///
/// 🔴 공개 릴레이는 **보관을 약속하지 않는다.** 며칠 지나면 지우는 곳도 있고,
/// 그냥 재시작하면서 잃는 곳도 있다. 한 번만 올리고 마는 가게는 어느 날
/// 조용히 장터에서 사라진다 — 사장은 아무 알림도 못 받는다.
///
/// 🔴 45분이다. 손님 화면은 **두 시간 넘은 공지를 죽은 것으로 본다** — 노드가
/// 닫는다는 인사도 못 하고 그냥 꺼지는 경우(정전·강제종료)를 그렇게 걸러낸다.
/// 이 주기를 늘리면 멀쩡히 장사 중인 가게의 주문 버튼이 손님 화면에서
/// 사라진다. 두 시간의 절반 아래로 유지할 것.
fn start_heartbeat() {
    use std::sync::atomic::Ordering;
    if BEAT.swap(true, Ordering::SeqCst) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        // 몇 분이 지났나. 두드리기는 자주, 공지는 드물게 하려고 센다.
        let mut 돈시간: u32 = 0;
        loop {
            // 🔴 **45분마다 한 번은 너무 드물다.** 주소가 죽으면 그동안
            //    손님이 QR 을 찍어도 아무 데도 못 간다. 그래서 **5분마다**
            //    두드려 보고, 공지는 45분에 한 번만 올린다(릴레이가 두 시간에
            //    지우므로 그 절반 아래면 충분하고, 더 자주 올리면 소음이다).
            tokio::time::sleep(std::time::Duration::from_secs(5 * 60)).await;
            돈시간 += 5;
            let 공지할차례 = 돈시간 >= 45;
            if 공지할차례 {
                돈시간 = 0;
            }
            // 그새 문을 닫았으면 아무것도 안 한다. 닫았다는 공지는 `tunnel_stop`
            // 이 이미 올렸고, 여기서 또 올리면 만료 시각만 뒤로 밀린다.
            // 🔴 **죽은 주소를 다시 알리면 안 된다.** 45분마다 도는 이 심장이
            //    터널이 죽은 뒤에도 옛 주소를 계속 공지했다. 살아 있는지 먼저 본다.
            let Some(url) = alive_url() else {
                continue;
            };
            // 🔴 **프로세스가 도는 것과 그 주소가 답하는 것은 다른 일이다.**
            //
            //    2026-08-31 실측: cloudflared 는 13시간째 살아 있는데
            //    `elimination-either-…trycloudflare.com` 이 **DNS 에서 사라졌다.**
            //    Cloudflare 가 임시 주소를 거둬 간 것이다. 프로세스만 보는
            //    위 검사는 통과하고, 앱은 **죽은 주소를 45분마다 계속 공지했다.**
            //    QR 을 찍은 손님은 아무 데도 못 간다 — 사진이 안 보이는 것보다 나쁘다.
            //
            //    그래서 **실제로 두드려 본다.** 안 열리면 알리지 않는다.
            //    옛 주소를 안 뿌리는 것만으로도 손님이 죽은 링크를 안 본다.
            if !url_answers(&url).await {
                // 🔴 **안 알리는 것만으로는 가게가 계속 닫혀 있다.**
                //    새 주소를 받아 와야 손님이 다시 들어온다. 임시 터널은
                //    주소가 바뀌므로, 받아 온 뒤 그것을 공지한다.
                eprintln!("[tunnel] 알린 주소가 죽었습니다. 새로 잡습니다: {url}");
                //    🔴 심장이 직접 열지 않는다. 두드리는 몇 초 사이에 사람이 끄거나 「지갑」으로 바꿨을 수 있다 —
                //    무엇을 열지는 늘 outside.rs 가 **지금** 사실로 정한다(01-02 보안 검토).
                crate::outside::address_died(url).await;
                continue;
            }
            // 살아 있다. 공지는 차례가 됐을 때만 — 매번 올리면 소음이다.
            if 공지할차례 && !post_only() {
                announce_now(Some(url));
            }
        }
    });
}

/// The address a sale link should use: the tunnel if there is one, else the
/// local one.
#[tauri::command(async)]
pub fn public_base(local_ip: String, port: u16) -> Value {
    match shop_url() {
        Some(u) => json!({ "base": u, "public": true }),
        None => json!({
            "base": format!("http://{local_ip}:{port}"),
            "public": false,
            // 링크를 올리기 전에 알아야 하는 사실이다. 올린 뒤에 알면
            // 손님은 깨진 링크를 본 것이고 그 손님은 다시 안 온다.
            "note": "이 주소는 같은 wifi 안에서만 열립니다. X에 올려도 밖에서는 안 보입니다.",
        }),
    }
}

/// Opens a share page for a link the owner is publishing.
///
/// Separate from `open_external`, which only ever opens `127.0.0.1` — that
/// restriction exists so a URL sitting in someone else's asset metadata cannot
/// make this app launch a browser at an arbitrary address, and it should stay.
///
/// This path is different: the owner pressed a button about their own listing.
/// Still whitelisted by host, because "the user meant it" stops being true the
/// moment a bug puts a different string in that variable.
#[tauri::command(async)]
pub fn open_share(url: String) -> Result<(), String> {
    // Only the share endpoints, and only by exact prefix. A whitelist by host
    // alone would let a crafted path through, and this is the one command that
    // opens the outside world from inside a wallet.
    const ALLOWED: &[&str] = &[
        "https://twitter.com/intent/",
        "https://x.com/intent/",
        "https://www.threads.net/intent/",
        "https://threads.net/intent/",
        "https://www.facebook.com/sharer/",
        "https://t.me/share/",
        "https://telegram.me/share/",
        "https://line.me/R/msg/",
        "https://social-plugins.line.me/lineit/",
        "https://wa.me/",
        "https://sharer.kakao.com/",
        // 좌표가 맞는지 눈으로 확인하는 링크. 계정도 키도 필요 없다.
        "https://www.openstreetmap.org/?mlat=",
    ];

    // 🔴 **이 컴퓨터 자신은 바깥이 아니다.** 메뉴판·손님 화면을 브라우저로
    // 열어 보는 것은 사장이 「손님이 뭘 보나」를 확인하는 일이고, 그 주소는
    // 전부 127.0.0.1 이다. 그런데 화이트리스트에 없어서 「이 주소는 열 수
    // 없습니다」로 막혔다 — 자기 컴퓨터를 자기가 못 여는 셈이었다.
    //
    // 127.0.0.1 만 허용한다. 호스트 이름이 아니라 **숫자 주소로만** 본다:
    // `localhost` 를 허용하면 hosts 파일을 고쳐 다른 곳을 가리킬 수 있다.
    let ours = url.starts_with("http://127.0.0.1:8080/ipfs/")
        || url.starts_with("http://127.0.0.1:8790/");
    if !ours && !ALLOWED.iter().any(|p| url.starts_with(p)) {
        return Err("이 주소는 열 수 없습니다.".into());
    }

    #[cfg(target_os = "macos")]
    {
        let status = std::process::Command::new("/usr/bin/open")
            .arg(&url)
            .status()
            .map_err(|e| format!("브라우저를 열지 못했습니다: {e}"))?;
        if !status.success() {
            return Err(format!("브라우저가 {status} 로 끝났습니다"));
        }
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        open::that(&url).map_err(|e| format!("브라우저를 열지 못했습니다: {e}"))
    }
}


/// Where a listing can be shared, and how.
///
/// Instagram and TikTok are absent on purpose, not by oversight: neither has a
/// web share endpoint and neither lets a post carry a link. The honest answer
/// there is the saved QR image, uploaded by hand — so the UI says that instead
/// of showing a button that cannot work.
///
/// KakaoTalk needs their JavaScript SDK and an app key registered to a domain,
/// which is a real setup step rather than a URL. Listed as "not yet" rather
/// than pretending it is impossible.
#[tauri::command(async)]
pub fn share_targets(text: String, url: String) -> Value {
    let t = urlencode(&text);
    let u = urlencode(&url);
    let both = urlencode(&format!("{text}\n{url}"));

    json!({
        "links": [
            { "id": "x",        "name": "X",        "url": format!("https://twitter.com/intent/tweet?text={t}&url={u}") },
            { "id": "threads",  "name": "스레드",    "url": format!("https://www.threads.net/intent/post?text={both}") },
            { "id": "facebook", "name": "페이스북",  "url": format!("https://www.facebook.com/sharer/sharer.php?u={u}") },
            { "id": "telegram", "name": "텔레그램",  "url": format!("https://t.me/share/url?url={u}&text={t}") },
            { "id": "line",     "name": "라인",      "url": format!("https://line.me/R/msg/text/?{both}") },
            { "id": "whatsapp", "name": "왓츠앱",    "url": format!("https://wa.me/?text={both}") }
        ],
        // 버튼을 만들 수 없는 곳들. 왜 없는지 화면에 적어야, 사용자가 우리가
        // 빠뜨린 것으로 오해하지 않는다.
        "manual": [
            { "name": "인스타그램", "why": "게시물에 링크를 넣을 수 없습니다. 저장한 QR 사진을 올리세요." },
            { "name": "틱톡",       "why": "게시물에 링크를 넣을 수 없습니다. 저장한 QR 사진을 올리세요." },
            { "name": "카카오톡",   "why": "카카오 개발자 앱키가 있어야 붙일 수 있습니다. 지금은 링크를 복사해 붙여넣으세요." }
        ]
    })
}

/// cloudflared 를 **우리가 받는다.**
///
/// 🔴 화면에 「터미널에서 `brew install cloudflared`」라고 적어 두는 것은
/// 안내가 아니라 **거절**이다. 이 프로그램의 사장은 70대이고, 터미널을 열어
/// 본 적이 없다. 대표님 지적 그대로다 — "나야 터미널 할 수 있는데 노인들은
/// 모르잖아."
///
/// Cloudflare 가 공식으로 낱개 실행파일을 내놓는다. 받아서 앱 폴더에 두고
/// 실행 권한만 주면 끝이다. brew 도, 관리자 암호도, 터미널도 필요 없다.
///
/// ⚠️ 받는 곳은 GitHub 의 공식 배포다. 다른 곳에서 받으면 그건 우리가
/// 남의 컴퓨터에 낯선 실행파일을 심는 일이 된다.
///
/// 11-11 다시 켬(대표 「해」): **판 하나·지문 하나로 고정**한다. GitHub 공식 배포의
/// `cloudflare/cloudflared` 2026.10.7, 지문은 GitHub 가 낸 sha256 과 우리가 직접 받아
/// 잰 값이 같은 것만 적었다. 받은 바이트의 지문이 다르면 디스크에 쓰지도 않는다.
/// 판을 올릴 때는 아래 표(판·파일·지문)만 바꾼다 — 「latest」 주소는 쓰지 않는다.
pub(crate) const CF_VERSION: &str = "2026.10.7";
fn cf_asset() -> Option<(&'static str, &'static str)> {
    Some(match (std::env::consts::OS, std::env::consts::ARCH) {
        ("windows", "x86_64") => ("cloudflared-windows-amd64.exe", "2493dbc168923bb3e59e5e7716f71deced92992eea9acd6e9d74f84ac7751343"),
        ("macos", "aarch64") => ("cloudflared-darwin-arm64.tgz", "3586ccf397e98e5f437e60e7c307ca6ac463e110580503af8bb8e6f9ebf831bd"),
        ("macos", "x86_64") => ("cloudflared-darwin-amd64.tgz", "02f3edfd87684dd5b705607688e4eb4b323f6e777b81e7b3a85af556aa356848"),
        ("linux", "x86_64") => ("cloudflared-linux-amd64", "1f99fb518b83dec2ba8d870a7cc991d82a77e6196295a3d2754ba17ab9f91872"),
        ("linux", "aarch64") => ("cloudflared-linux-arm64", "3df43aedc9ff291d1735b5cb576cb97e0b157488796db2e32b28aecabb445775"),
        _ => return None,
    })
}
fn sha256_hex(b: &[u8]) -> String {
    use sha2::Digest;
    hex::encode(sha2::Sha256::digest(b))
}
fn ours_path() -> std::path::PathBuf {
    crate::paths::app_file(if cfg!(windows) { "cloudflared.exe" } else { "cloudflared" })
}
fn ours_mark() -> std::path::PathBuf { crate::paths::app_file("cloudflared.verified.json") }

/// 우리가 받은 실행 파일 — 표(판·실행 파일 지문)가 있고 **지금 파일의 지문이 표와 같을 때만.**
/// 40MB 를 매번 재지 않게 (크기·고친 때)가 같으면 지난 판정을 쓴다.
fn verified_ours() -> Option<std::path::PathBuf> {
    static SEEN: std::sync::Mutex<Option<(u64, std::time::SystemTime, bool)>> = std::sync::Mutex::new(None);
    let p = ours_path();
    let meta = std::fs::metadata(&p).ok().filter(|m| m.is_file())?;
    let (len, at) = (meta.len(), meta.modified().ok()?);
    let mut g = SEEN.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((l, t, ok)) = *g {
        if l == len && t == at { return ok.then_some(p); }
    }
    let mark: Value = std::fs::read_to_string(ours_mark()).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(Value::Null);
    let want = mark.get("sha256").and_then(Value::as_str).unwrap_or("");
    let ok = mark.get("version").and_then(Value::as_str) == Some(CF_VERSION)
        && !want.is_empty()
        && std::fs::read(&p).map(|b| sha256_hex(&b) == want).unwrap_or(false);
    *g = Some((len, at, ok));
    ok.then_some(p)
}

/// 받은 묶음(tgz)에서 `cloudflared` 실행 파일 하나만 꺼낸다. 다른 이름·경로는 무시한다.
fn exe_from_tgz(bytes: &[u8]) -> Result<Vec<u8>, String> {
    use std::io::Read;
    let mut ar = tar::Archive::new(flate2::read::GzDecoder::new(bytes));
    for e in ar.entries().map_err(|e| format!("압축을 풀지 못했습니다: {e}"))? {
        let mut e = e.map_err(|e| format!("압축을 풀지 못했습니다: {e}"))?;
        let name = e.path().ok().and_then(|p| p.file_name().map(|n| n.to_string_lossy().to_string())).unwrap_or_default();
        if name == "cloudflared" && e.header().entry_type().is_file() {
            let mut out = Vec::new();
            e.read_to_end(&mut out).map_err(|e| format!("압축을 풀지 못했습니다: {e}"))?;
            return Ok(out);
        }
    }
    Err("받은 묶음 안에 cloudflared 가 없습니다.".into())
}

#[tauri::command]
pub async fn tunnel_install() -> Result<Value, String> {
    let v = install().await.map_err(|e| e.0)?;
    crate::outside::note_own_tool();
    Ok(v)
}

/// 받기 실패: (사람에게 할 말, 이 판은 다시 받아도 소용없나 = 지문이 다르거나 이 컴퓨터에서 안 돈다).
pub(crate) struct InstallFail(pub String, pub bool);
impl From<String> for InstallFail { fn from(s: String) -> Self { InstallFail(s, false) } }
impl From<&str> for InstallFail { fn from(s: &str) -> Self { InstallFail(s.into(), false) } }

pub(crate) async fn install() -> Result<Value, InstallFail> {
    // 사람이 누른 받기와 스스로 받는 것이 겹치면 뒤엣것은 기다렸다가 받아 둔 것을 쓴다.
    static ONE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _one = ONE.lock().await;
    if let Some(p) = find_cloudflared() {
        return Ok(json!({ "ok": true, "already": true, "path": p.to_string_lossy() }));
    }
    let (name, want) = cf_asset().ok_or("이 컴퓨터에 맞는 준비물이 없습니다.")?;
    let url = format!("https://github.com/cloudflare/cloudflared/releases/download/{CF_VERSION}/{name}");
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(300)) // 40~55MB. 가게 인터넷이 느릴 수 있다.
        .build()
        .map_err(|e| e.to_string())?;
    let body = client.get(&url).send().await.map_err(|e| format!("받지 못했습니다: {e}"))?
        .error_for_status().map_err(|e| format!("받지 못했습니다: {e}"))?
        .bytes().await.map_err(|e| format!("받는 중 끊겼습니다: {e}"))?;
    // 🔴 지문이 다르면 **쓰지도 실행하지도 않는다.**
    if sha256_hex(&body) != want {
        return Err(InstallFail("받은 파일의 지문이 공식 값과 다릅니다. 설치하지 않았습니다. 잠시 뒤 다시 해 주세요.".into(), true));
    }
    let exe = if name.ends_with(".tgz") { exe_from_tgz(&body)? } else { body.to_vec() };
    let dest = ours_path();
    if let Some(d) = dest.parent() { let _ = std::fs::create_dir_all(d); }
    let tmp = dest.with_extension("download");
    std::fs::write(&tmp, &exe).map_err(|e| format!("저장하지 못했습니다: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o755));
    }
    std::fs::rename(&tmp, &dest).map_err(|e| format!("저장하지 못했습니다: {e}"))?;
    let mark = json!({ "version": CF_VERSION, "asset": name, "asset_sha256": want, "sha256": sha256_hex(&exe) });
    std::fs::write(ours_mark(), mark.to_string()).map_err(|e| format!("저장하지 못했습니다: {e}"))?;
    // 받았다고 말하기 전에 정말 도는지 본다.
    let ok = crate::quiet::cmd(&dest).arg("--version").output().map(|o| o.status.success()).unwrap_or(false);
    if !ok || verified_ours().is_none() {
        let _ = std::fs::remove_file(&dest);
        let _ = std::fs::remove_file(ours_mark());
        return Err(InstallFail("받은 준비물이 이 컴퓨터에서 돌지 않습니다. 설치하지 않았습니다.".into(), true));
    }
    Ok(json!({ "ok": true, "version": CF_VERSION, "path": dest.to_string_lossy() }))
}

#[cfg(test)]
mod install_tests {
    #[test]
    fn 준비물은_고정_판과_지문만() {
        let src = include_str!("tunnel.rs");
        let body = &src[src.find("pub(crate) async fn install").unwrap()..];
        let body = &body[..body.find("\n}").unwrap()];
        assert!(!body.contains("latest"), "latest 주소를 쓰면 안 된다");
        assert!(body.contains("sha256_hex(&body) != want"), "지문을 먼저 본다");
        let w = body.find("sha256_hex(&body) != want").unwrap();
        assert!(w < body.find("std::fs::write").unwrap(), "쓰기 전에 지문을 본다");
        if let Some((_, h)) = super::cf_asset() { assert_eq!(h.len(), 64); }
    }
    #[test]
    fn 묶음에서_cloudflared_만_꺼낸다() {
        let mut tar_bytes = Vec::new();
        {
            let mut b = tar::Builder::new(&mut tar_bytes);
            for (n, d) in [("README", &b"x"[..]), ("cloudflared", &b"EXE"[..])] {
                let mut h = tar::Header::new_gnu(); h.set_size(d.len() as u64); h.set_mode(0o755); h.set_cksum();
                b.append_data(&mut h, n, d).unwrap();
            }
            b.finish().unwrap();
        }
        let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        std::io::Write::write_all(&mut gz, &tar_bytes).unwrap();
        assert_eq!(super::exe_from_tgz(&gz.finish().unwrap()).unwrap(), b"EXE");
    }
}

#[cfg(test)]
mod alive_tests {
    /// 🔴 **「시작했다」와 「살아 있다」는 다른 일이다.**
    ///
    /// 여태 우리가 띄웠다는 기억만으로 「켜짐」이라 답했다. cloudflared 가
    /// 죽어도 그 기억이 남아, 화면은 초록인데 주소는 530 을 냈고 **앱은 그
    /// 죽은 주소를 릴레이에 계속 공지했다.** QR 을 찍은 손님이 죽은 주소로
    /// 간다 — 실측으로 확인한 사고다.
    #[test]
    fn 살아_있는지_실제로_확인한다() {
        let src = include_str!("tunnel.rs");
        assert!(src.contains("try_wait()"), "프로세스가 살아 있는지 안 본다");
        // 죽었으면 주소도 지워야 한다. 안 지우면 다음 공지에 다시 실린다.
        // 🔴 주석에도 그 낱말이 있어서 첫 번째를 잡으면 엉뚱한 데를 본다.
        //    실제 호출부(`c.try_wait()`)를 찾는다.
        let i = src.find("c.try_wait()").expect("실제로 부르는 자리가 없다");
        let after: String = src[i..].chars().take(400).collect();
        assert!(after.contains("URL.lock()"), "죽은 뒤 주소를 안 지운다");
    }

    /// 🔴 **프로세스가 도는 것과 주소가 답하는 것은 다른 일이다.**
    ///
    /// 2026-08-31 실측: cloudflared 는 13시간째 살아 있는데
    /// `elimination-either-…trycloudflare.com` 이 **DNS 에서 사라졌다.**
    /// Cloudflare 가 임시 주소를 거둬 간 것이다. 프로세스만 보는 검사는
    /// 통과하고, 앱은 죽은 주소를 45분마다 계속 공지했다 — QR 을 찍은
    /// 손님은 아무 데도 못 간다.
    ///
    /// 심장이 **두드려 보고**, 죽었으면 **새로 잡는** 것을 글자로 지킨다.
    #[test]
    fn the_heartbeat_knocks_before_it_announces() {
        let src = include_str!("tunnel.rs");
        let i = src.find("fn start_heartbeat").expect("심장이 있어야 한다");
        // 글자 수로 자르면 주석만 늘어도 멀쩡한 코드를 없다고 말한다 — 함수 전체를 본다.
        let body = &src[i..i + src[i..].find("\n}").expect("함수 끝")];
        assert!(
            body.contains("url_answers(&url).await"),
            "두드려 보지 않고 공지한다 — 죽은 주소가 계속 나간다"
        );
        assert!(
            body.contains("outside::address_died(url)"),
            "죽었을 때 새 주소를 안 잡는다 — 가게가 계속 닫혀 있다"
        );
        assert!(!body.contains(" open("), "심장이 옛 판단으로 문을 직접 연다 — 끈 문이 다시 열린다");
    }

    /// 다시 알리는 심장이 죽은 주소를 뿌리면 안 된다.
    /// 🔴 **파이프를 안 비우면 cloudflared 가 죽는다.**
    ///
    /// 주소를 찾은 뒤 읽기를 멈추면 파이프(64KB)가 차고, 그 순간 cloudflared
    /// 가 멈추거나 죽는다. 실측으로 갈렸다 — 같은 명령을 터미널에서 돌리면
    /// 출력이 파일로 가서 안 막히고 몇 시간이고 살았다. 앱이 띄운 것만 죽었다.
    #[test]
    fn 출력_파이프를_계속_비운다() {
        // 🔴 예전엔 함수 시작 뒤 **3,000자만** 봤다. 그 앞에 코드나 주석이
        //    조금만 늘어도(실제로 유령 정리를 넣자 그랬다) 뒷부분이 창 밖으로
        //    밀려나 **멀쩡한 코드를 없다고 말한다.** 시험이 무르면 고칠 것도
        //    없는데 사람을 붙잡는다. 함수 **전체**를 본다.
        let src = include_str!("tunnel.rs");
        let i = src.find("pub(crate) fn open(").expect("시작 함수가 있어야 한다");
        let end = src[i..].find("\n}").map(|k| i + k + 2).unwrap_or(src.len());
        let body: String = src[i..end].to_string();
        assert!(body.contains("child.stdout.take()") && body.contains("out.read("), "stdout 을 안 비운다");
        assert!(
            body.matches("thread::spawn").count() >= 2,
            "stdout·stderr 둘 다 비워야 한다"
        );
    }

    #[test]
    fn 심장은_살아_있을_때만_알린다() {
        let src = include_str!("tunnel.rs");
        let i = src.find("fn start_heartbeat").expect("심장이 있어야 한다");
        let body: String = src[i..].chars().take(1200).collect();
        assert!(body.contains("alive_url()"), "심장이 살아 있는지 안 보고 알린다");
    }
}

#[cfg(test)]
mod orphan_tests {
    use super::is_our_orphan;

    /// 🔴 죽이는 판단이다. 여기가 무르면 **남이 자기 일로 켜 둔 터널**을
    ///    우리가 죽인다. 그건 우리가 낸 사고다.
    #[test]
    fn 남의_터널은_안_죽인다() {
        let want = "http://127.0.0.1:8790";
        // 다른 포트 — 남의 일이다
        assert!(!is_our_orphan("101 cloudflared tunnel --url http://127.0.0.1:3000", want));
        // 이름 있는 터널 — 남의 도메인이다
        assert!(!is_our_orphan("102 cloudflared tunnel run mysite", want));
        // 아예 다른 프로그램
        assert!(!is_our_orphan("103 node server.js", want));
        assert!(!is_our_orphan("", want));
    }

    #[test]
    fn 우리_것은_잡는다() {
        let want = "http://127.0.0.1:8790";
        assert!(is_our_orphan(
            " 36756 /opt/homebrew/bin/cloudflared tunnel --url http://127.0.0.1:8790 --no-autoupdate",
            want
        ));
    }

    /// 우리가 방금 돌린 `ps` 자신을 잡으면 우스운 일이 된다.
    #[test]
    fn ps_자기자신은_거른다() {
        assert!(!is_our_orphan(
            "999 ps -axo pid=,command= cloudflared http://127.0.0.1:8790",
            "http://127.0.0.1:8790"
        ));
    }
}

/// 앱을 끌 때 바깥 연결을 끊는다.
///
/// 🔴 여태 `tunnel_stop()` 은 **종료 경로 어디에서도 안 불렸다.** 사장이 앱을
///    껐는데 cloudflared 가 남아 **가게 화면이 인터넷에 계속 열려** 있었다.
///    다음에 앱을 켤 때에야 같은 포트를 문 것을 골라 죽였다 — 그때까지는
///    문이 열린 채다. 껐다고 믿는 사람에게 열린 문은 가장 나쁜 구멍이다.
///
/// ⚠️ 실패해도 앱은 계속 꺼진다. 종료를 막으면 사장이 강제로 끄게 되고,
///    그러면 장부가 상한다.
pub fn stop_on_exit() {
    // 지킴이(outside.rs)가 꺼지는 앱에서 다시 열지 못하게 먼저 막는다. 「직접 켰나」 기억은 건드리지 않는다.
    HELD.store(true, std::sync::atomic::Ordering::SeqCst);
    close();
}

#[cfg(test)]
mod door_tests {
    /// 우체국 창구만 열린 동안 가게 주소를 읽는 자리(지도·게임·배송지·미리보기)는 모두 「없음」을 받아야 한다.
    #[test]
    fn 창구만_열린_동안_가게_주소는_없다() {
        let src = include_str!("tunnel.rs");
        let f = |name: &str| { let i = src.find(name).unwrap(); &src[i..i + src[i..].find("\n}").unwrap()] };
        assert!(f("pub(crate) fn shop_url()").contains("if post_only() { return None; }"));
        assert!(f("pub fn tunnel_status()").contains("let url = shop_url();"));
        assert!(f("pub fn public_base(").contains("match shop_url()"));
        // 켜기 전에 좁혀 둔다 — 띄운 뒤에 좁히면 그 사이가 열린다.
        let o = f("pub(crate) fn open(");
        let at = |x: &str| o.find(x).unwrap_or_else(|| panic!("{x}"));
        assert!(at("narrow();") < at(".spawn()"));
        // 넓히는 것은 다 연 뒤 · 지금 사실을 다시 본 뒤 · 가게 문일 때만. 가게 알림도 그때만.
        assert!(at("still_open()") < at("if door == Door::Full && widen() { shop_opened(&url); }"));
        // 띄우자마자 기억한다 — 주소를 기다리는 사이에 꺼도 죽일 수 있게.
        assert!(at("if held()") < at(".spawn()") && at("*slot = Some(child);") < at("read_line"));
    }

    /// 창구 제한을 푸는 줄은 [`super::widen`] 하나뿐이고, 처음 값은 막는 쪽이다.
    #[test]
    fn 창구_제한을_푸는_곳은_하나뿐() {
        let src = include_str!("tunnel.rs");
        let code = &src[..src.find("mod install_tests").unwrap()];
        assert_eq!(code.matches("POST_ONLY.store(").count(), 1);
        assert_eq!(code.matches("POST_ONLY.swap(true").count(), 1);
        assert!(code.contains("static POST_ONLY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(!cfg!(test));"));
        let w = &code[code.find("fn widen()").unwrap()..];
        assert!(w.find("shop_wanted()").unwrap() < w.find("POST_ONLY.store(false").unwrap());
        // 문을 여는 것은 outside.rs 뿐이다.
        for (name, s) in [("mode.rs", include_str!("mode.rs")), ("post_office.rs", include_str!("post_office.rs")), ("relay_share.rs", include_str!("relay_share.rs")), ("boot.rs", include_str!("boot.rs"))] {
            assert!(!s.contains("tunnel::open("), "{name}");
        }
    }
}
