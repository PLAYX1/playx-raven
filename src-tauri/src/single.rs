//! 한 컴퓨터(한 자료 폴더)에 앱은 한 번만 켜진다(12-22).
//!
//! 두 번 켜지면 자동 발송·매출 옮기기·개발비 보내기가 두 벌로 돌아 **같은 물건을 두 번 보낼 수 있고**,
//! 두 앱이 우체국 설정을 번갈아 고쳐 우체국 알림이 10분마다 붙었다 빠졌다(실측 37% 의 시간은 목록에 없었다).
//!
//! - 자료 폴더의 `app.lock` 을 OS 파일 잠금으로 쥔다. 앱이 죽으면 OS 가 풀어 준다(번호를 적는 파일이 아니다).
//! - 이미 켜져 있으면 두 번째 앱은 「앞으로 나와」 쪽지(`app.show`)를 남긴다. 첫 앱이 1초 안에 집어 창을 앞으로 내고,
//!   집어 간 것을 본 두 번째 앱은 조용히 끝난다. 바깥에서 부를 수 있는 새 문은 없다.
//! - 첫 앱이 끝나는 중(업데이트·「다시 켜기」)이면 쪽지를 집지 않는다. 두 번째 앱은 잠금이 풀리기를 기다렸다가 이어 켜진다.
//! - 잠금 파일을 만들 수조차 없으면(읽기 전용 디스크 등) 앱은 켜지되 스스로 돈을 옮기는 일과 우체국 알림은 쉰다([`alone`]).

use std::fs::{File, OpenOptions, TryLockError};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

const LOCK: &str = "app.lock";
const SHOW: &str = "app.show";
/// 첫 앱이 노드를 끄고 나가는 데 걸리는 시간까지 기다린다.
const WAIT: Duration = Duration::from_secs(120);
const POLL: Duration = Duration::from_millis(250);

/// 앱이 끝날 때까지 쥐고 있는다. None = 잠금을 쓸 수 없는 자리.
static HELD: OnceLock<Option<File>> = OnceLock::new();
static LEAVING: AtomicBool = AtomicBool::new(false);
/// 주 스레드에 창 띄우기를 맡겨 두었나(멈춘 동안 쌓이지 않게).
static ASKED: AtomicBool = AtomicBool::new(false);

#[derive(Debug)]
pub(crate) enum Entry {
    /// 이 앱 하나뿐이다.
    Alone(File),
    /// 이미 켜진 앱이 창을 앞으로 냈다.
    Already,
    /// 켜져 있는데 대답도 없고 비켜 주지도 않는다.
    Stuck,
    /// 잠금 파일을 만들거나 잠글 수 없다.
    Unknown(String),
}

pub(crate) fn enter(dir: &Path, wait: Duration, poll: Duration) -> Entry {
    let _ = std::fs::create_dir_all(dir);
    let show = dir.join(SHOW);
    let file = match OpenOptions::new().create(true).truncate(false).read(true).write(true).open(dir.join(LOCK)) {
        Ok(f) => f,
        Err(e) => return Entry::Unknown(e.to_string()),
    };
    let until = Instant::now() + wait;
    let mut asked = false;
    loop {
        match file.try_lock() {
            Ok(()) => {
                // 내가 남겼거나 지난번에 남은 쪽지 — 켜자마자 스스로 집지 않게 치운다.
                let _ = std::fs::remove_file(&show);
                return Entry::Alone(file);
            }
            Err(TryLockError::Error(e)) => return Entry::Unknown(e.to_string()),
            Err(TryLockError::WouldBlock) => {}
        }
        if !asked {
            asked = std::fs::write(&show, b"").is_ok();
        } else if !show.exists() {
            return Entry::Already;
        }
        if Instant::now() >= until {
            let _ = std::fs::remove_file(&show);
            return Entry::Stuck;
        }
        std::thread::sleep(poll);
    }
}

/// 아직 창이 없을 때의 한마디. 글은 정해진 것만 쓴다.
fn tell(text: &str) {
    eprintln!("{text}");
    #[cfg(target_os = "windows")]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONWARNING, MB_OK, MB_SETFOREGROUND};
        let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<u16>>();
        let (body, title) = (wide(text), wide("RavenVault"));
        unsafe { MessageBoxW(std::ptr::null_mut(), body.as_ptr(), title.as_ptr(), MB_OK | MB_ICONWARNING | MB_SETFOREGROUND); }
    }
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("/usr/bin/osascript")
            .args(["-e", "on run argv", "-e", "display dialog (item 1 of argv) with title \"RavenVault\" buttons {\"OK\"} default button 1 with icon caution", "-e", "end run", text])
            .status();
    }
}

/// 창을 띄우기 전에 한 번. 이미 켜져 있으면 여기서 이 프로세스를 끝낸다.
pub fn enter_or_exit() {
    match enter(&crate::paths::app_dir(), WAIT, POLL) {
        Entry::Alone(f) => { let _ = HELD.set(Some(f)); }
        Entry::Already => {
            eprintln!("레이븐볼트가 이미 켜져 있습니다.");
            std::process::exit(0);
        }
        Entry::Stuck => {
            tell("레이븐볼트가 켜져 있는데 대답하지 않아요.\n컴퓨터를 다시 켠 뒤 열어 주세요.\n\nRavenVault is running but not responding.\nRestart this computer and open it again.");
            std::process::exit(1);
        }
        Entry::Unknown(why) => {
            eprintln!("한 번만 켜기 잠금을 쓸 수 없습니다: {why}");
            let _ = HELD.set(None);
        }
    }
}

/// 이 컴퓨터에서 이 앱 하나만 돈다고 확인했나. 스스로 돈을 옮기는 일과 우체국 알림은 이때만 한다.
/// `run()` 을 거치지 않는 시험에서는 참이다.
pub fn alone() -> bool {
    HELD.get().is_none_or(|h| h.is_some())
}

/// 두 번째 앱이 남긴 「앞으로 나와」 쪽지를 본다.
pub fn watch(app: tauri::AppHandle) {
    if !HELD.get().is_some_and(|h| h.is_some()) { return; }
    let show = crate::paths::app_dir().join(SHOW);
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(1));
        if LEAVING.load(Ordering::SeqCst) { return; }
        // 🔴 쪽지는 창을 띄우는 그 자리(주 스레드)에서 치운다 — 앱이 멈춰 창이 못 뜨면 쪽지가 남아, 두 번째 앱이 「멈춘 것 같다」고 알린다.
        if show.exists() && !ASKED.swap(true, Ordering::SeqCst) {
            let (handle, note) = (app.clone(), show.clone());
            let sent = app.run_on_main_thread(move || {
                if !LEAVING.load(Ordering::SeqCst) && crate::ravi_companion::open_main(&handle).is_ok() { let _ = std::fs::remove_file(&note); }
                ASKED.store(false, Ordering::SeqCst);
            });
            if sent.is_err() { ASKED.store(false, Ordering::SeqCst); }
        }
    });
}

/// 끝나는 중에는 쪽지를 집지 않는다 — 집으면 이어 켜질 앱이 「이미 켜져 있다」고 알고 물러난다.
pub fn leaving() { LEAVING.store(true, Ordering::SeqCst); }

#[cfg(test)]
mod tests {
    use super::*;
    const FAST: Duration = Duration::from_millis(10);

    fn dir(name: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("rv-single-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        d
    }

    #[test]
    fn a_second_app_leaves_once_the_first_picks_up_the_note() {
        let d = dir("second");
        let Entry::Alone(first) = enter(&d, FAST, FAST) else { panic!("첫 앱이 못 켜졌다") };
        let (show, d2) = (d.join(SHOW), d.clone());
        let second = std::thread::spawn(move || enter(&d2, Duration::from_secs(10), FAST));
        let t = Instant::now();
        while !show.exists() { assert!(t.elapsed() < Duration::from_secs(5), "쪽지를 안 남겼다"); std::thread::sleep(FAST); }
        std::fs::remove_file(&show).unwrap();
        assert!(matches!(second.join().unwrap(), Entry::Already));
        drop(first);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_restart_waits_for_the_old_app_and_then_opens() {
        let d = dir("restart");
        let Entry::Alone(first) = enter(&d, FAST, FAST) else { panic!() };
        let d2 = d.clone();
        let next = std::thread::spawn(move || enter(&d2, Duration::from_secs(10), FAST));
        std::thread::sleep(Duration::from_millis(80));
        drop(first);
        assert!(matches!(next.join().unwrap(), Entry::Alone(_)));
        assert!(!d.join(SHOW).exists(), "남은 쪽지로 스스로 창을 부르지 않는다");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn it_never_runs_beside_an_app_that_does_not_answer() {
        let d = dir("silent");
        let Entry::Alone(_first) = enter(&d, FAST, FAST) else { panic!() };
        assert!(matches!(enter(&d, Duration::from_millis(60), FAST), Entry::Stuck));
        assert!(!d.join(SHOW).exists());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn separate_folders_do_not_block_each_other_and_an_unusable_folder_is_said() {
        let (a, b) = (dir("a"), dir("b"));
        let Entry::Alone(_x) = enter(&a, FAST, FAST) else { panic!() };
        assert!(matches!(enter(&b, FAST, FAST), Entry::Alone(_)));
        let blocked = a.join("file");
        std::fs::write(&blocked, b"x").unwrap();
        assert!(matches!(enter(&blocked, FAST, FAST), Entry::Unknown(_)));
        for d in [a, b] { let _ = std::fs::remove_dir_all(&d); }
    }

    #[test]
    fn money_loops_and_the_office_notice_ask_first() {
        assert!(include_str!("auto.rs").contains("crate::single::alone()"));
        assert!(include_str!("sweep.rs").contains("crate::single::alone()"));
        assert!(include_str!("devfee.rs").contains("crate::single::alone()"));
        assert!(include_str!("relay_share.rs").contains("crate::single::alone()"));
        let lib = include_str!("lib.rs");
        assert!(lib.find("single::enter_or_exit()").unwrap() < lib.find("tauri::Builder::default()").unwrap(), "창보다 먼저");
    }
}
