//! 가게 컴퓨터가 잠들지 않게 붙잡는다.
//!
//! ## 왜 이게 필요한가
//!
//! 노드를 앱에서 떼어 놓는 일은 끝냈다(`services.rs`). 그런데 **프로세스를
//! 아무리 잘 떼어 놔도 컴퓨터가 잠들면 노드가 멈춘다.** 맥은 기본이 몇 분 뒤
//! 잠자기고, 윈도우 노트북은 뚜껑을 덮으면 잔다.
//!
//! 사장님이 밤에 문 닫고 가면, 아침까지 들어온 입금이 확인되지 않는다.
//! 손님은 보냈는데 가게는 못 받은 것으로 안다. 그게 이 파일이 있는 이유다.
//!
//! ## 🔴 늘 막지는 않는다
//!
//! 이 프로그램은 장사를 안 하는 사람도 돌린다 — 그냥 노드를 하나 더 세워
//! 주는 사람이다. 그 사람의 노트북까지 못 자게 만들면 **밤새 배터리가 닳는다.**
//! 넘치는 참견이고, 그런 프로그램은 지워진다.
//!
//! 그래서 **「장사」 모드일 때만** 붙잡는다(`mode.rs`). 그리고 붙잡고 있으면
//! 화면에 그렇게 적는다 — 전기를 쓰는 일을 몰래 하지 않는다.
//! 「지갑」(0.4.8)도 「돕기」와 같다 — 쓸 때 열고 닫는 사람의 노트북이다.
//!
//! ## 🔴 예외 하나 — 다시 훑는 동안
//!
//! 색인을 만들려고 세워 둔 컴퓨터는 대개 「돕기」다. 그런데 재색인은 몇
//! 시간짜리라, 위 규칙만 있으면 그 사이에 잠들어 **처음부터 다시 훑는다.**
//! 34GB 를 두 번 훑는 셈이다.
//!
//! 그래서 **다시 훑는 동안은 모드와 상관없이** 붙잡고, 끝나면 놓는다.
//!
//! ## 세 시스템이 다 다르다
//!
//! | | 방법 | 화면은 |
//! |---|---|---|
//! | 맥 | `caffeinate -s` 를 자식으로 띄워 둔다 | 꺼져도 된다 |
//! | 윈도우 | `SetThreadExecutionState` | 꺼져도 된다 |
//! | 리눅스 | `systemd-inhibit` | 꺼져도 된다 |
//!
//! 셋 다 **화면은 꺼지되 시스템은 안 자게** 한다. 화면까지 켜 두면 가게가
//! 밤새 밝고, 그건 아무도 원하지 않는다.
//!
//! 윈도우는 크레이트를 안 들인다. 필요한 것은 `kernel32` 함수 하나뿐이고,
//! 12단어가 있는 프로그램에 공급망을 하나 더 들일 이유가 없다.

use serde_json::{json, Value};
use std::sync::Mutex;

/// 지금 붙잡고 있는 것. 맥·리눅스는 자식 프로세스, 윈도우는 표시만.
static HOLD: Mutex<Option<std::process::Child>> = Mutex::new(None);
/// 윈도우는 프로세스가 아니라 상태라, 따로 기억해야 화면에 말할 수 있다.
static ON: Mutex<bool> = Mutex::new(false);
/// 처음 블록을 받는 중인가(노드의 `initialblockdownload`). `start_first_sync_watch` 가 1분마다 고친다.
///
/// 🔴 0.9.37 — 「돕기」·「지갑」으로 처음 깐 사람의 컴퓨터가 첫 받기(몇 시간) 도중에
///    잠들어 받기가 멈췄다. 사람들이 「윈도우 절전을 끄라」는 안내를 서로 돌렸다.
///    설정을 바꾸라고 하지 않는다 — 다시 훑기처럼 **긴 일 하는 동안만** 붙잡고, 끝나면 놓는다.
static FIRST_SYNC: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
/// 윈도우에서 붙잡는 스레드에게 「계속할까」를 알린다.
#[cfg(target_os = "windows")]
static WANT: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// 이 모드에서 컴퓨터를 붙잡아야 하나.
///
/// 갈림은 하나뿐이라 함수로 뺄 것도 없어 보이지만, **이 판단이 틀리면
/// 남의 노트북 배터리를 밤새 태운다.** 시험할 수 있게 떼어 둔다.
pub fn should_hold(mode: &str, reindexing: bool) -> bool {
    // 🔴 재색인 중이면 **모드와 상관없이** 붙잡는다.
    //
    //    이게 없으면 이런 일이 난다: 색인 전용으로 세워 둔 컴퓨터는 대개
    //    「돕기」다. 그런데 재색인은 몇 시간짜리라 그 사이에 컴퓨터가 잠들고,
    //    아침에 와 보면 **처음부터 다시 훑고 있다.** 34GB 를 두 번 훑는다.
    //
    //    「돕기니까 배터리를 아낀다」는 규칙이 여기서는 정반대로 작동한다.
    //    끝나면 다시 놓으므로 계속 켜 두는 것도 아니다.
    if reindexing {
        return true;
    }
    mode == "shop"
}

/// 지금 상태에 맞춰 붙잡거나 놓는다. 몇 번을 불러도 결과가 같다.
pub fn sync_with_mode() {
    let m = crate::mode::mode_get();
    let mode = m["mode"].as_str().unwrap_or("");
    let busy = crate::reindex_run::reindex_state()["running"]
        .as_bool()
        .unwrap_or(false);
    // 처음 받기도 다시 훑기와 같은 「긴 일」이다 — 모드와 상관없이 붙잡고, 끝나면 놓는다.
    // 12-05 「자고 있어도 팔기」를 사람이 켠 동안도 붙잡는다 — 잠들면 밤새 온 결제에 열쇠를 못 내준다(끄면 놓는다).
    if should_hold(mode, busy || first_sync() || crate::auto_deliver::is_on()) {
        hold();
    } else {
        release();
    }
}

fn first_sync() -> bool {
    FIRST_SYNC.load(std::sync::atomic::Ordering::SeqCst)
}

/// 노드 답(`getblockchaininfo`)에서 「처음 받는 중」을 읽는다. 모르면 `None` — 그때는 전에 알던 값을 둔다.
pub(crate) fn first_sync_from(info: &Value) -> Option<bool> {
    info.get("initialblockdownload").and_then(|v| v.as_bool())
}

/// 1분마다 노드에게 「처음 받는 중이냐」를 묻고, 바뀌면 붙잡거나 놓는다.
///
/// 노드가 꺼져 있거나 바빠서 답이 없으면 **전에 알던 값을 그대로 둔다** — 켜지는 중에
/// 놓았다 붙잡았다 하지 않게. 답을 못 받는 동안 새로 붙잡지도 않는다(배터리는 그 사람 것).
pub fn start_first_sync_watch() {
    tauri::async_runtime::spawn(async {
        loop {
            if let Ok(info) =
                crate::raven::call_rpc_quick("getblockchaininfo", serde_json::json!([]), crate::raven::QUICK_MS).await
            {
                if let Some(now) = first_sync_from(&info) {
                    let before = FIRST_SYNC.swap(now, std::sync::atomic::Ordering::SeqCst);
                    if before != now {
                        sync_with_mode();
                    }
                }
            }
            tokio::time::sleep(std::time::Duration::from_secs(60)).await;
        }
    });
}

fn hold() {
    if let Ok(g) = ON.lock() {
        // 이미 붙잡고 있으면 또 붙잡지 않는다. `caffeinate` 가 겹쳐 쌓이면
        // 놓을 때 하나만 죽어서 컴퓨터가 영영 안 잔다.
        if *g {
            return;
        }
    }
    #[cfg(target_os = "macos")]
    {
        // -s: 시스템이 자는 것만 막는다. -d(화면)는 안 쓴다 — 가게가 밤새
        //     밝으면 그건 고장으로 보인다.
        if let Ok(c) = std::process::Command::new("caffeinate")
            .arg("-s")
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
        {
            if let Ok(mut g) = HOLD.lock() {
                *g = Some(c);
            }
            mark(true);
        }
    }
    #[cfg(target_os = "windows")]
    {
        // 🔴 이 상태는 **부른 스레드에 붙는다.** 그 스레드가 끝나면 윈도우가
        //    바로 풀어 버린다. Tauri 명령은 스레드 풀에서 도니까, 거기서
        //    한 번 부르고 마는 코드는 **불렀지만 안 걸린다** — 화면에는
        //    「깨워 두는 중」이 뜨고 컴퓨터는 그냥 잔다.
        //
        //    그래서 붙잡는 동안 **살아 있는 스레드**를 하나 세운다. 그 스레드가
        //    상태를 걸고, 놓으라고 할 때까지 자다 깨다 하며 버틴다.
        WANT.store(true, std::sync::atomic::Ordering::SeqCst);
        std::thread::spawn(|| {
            // ES_CONTINUOUS(0x8000_0000) | ES_SYSTEM_REQUIRED(0x0000_0001)
            if !win_set(0x8000_0000 | 0x0000_0001) {
                mark(false);
                return;
            }
            mark(true);
            while WANT.load(std::sync::atomic::Ordering::SeqCst) {
                std::thread::sleep(std::time::Duration::from_secs(20));
            }
            // 이 스레드가 끝나면 어차피 풀리지만, 명시해 둔다.
            win_set(0x8000_0000);
            mark(false);
        });
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        // `sleep infinity` 를 붙잡고 있는 동안만 억제된다. 그 자식을 죽이면 풀린다.
        if let Ok(c) = std::process::Command::new("systemd-inhibit")
            .args([
                "--what=idle:sleep",
                "--who=RavenVault Desktop",
                "--why=가게가 입금을 기다립니다",
                "sleep",
                "infinity",
            ])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
        {
            if let Ok(mut g) = HOLD.lock() {
                *g = Some(c);
            }
            mark(true);
        }
    }
}

fn release() {
    if let Ok(mut g) = HOLD.lock() {
        if let Some(c) = g.as_mut() {
            let _ = c.kill();
            let _ = c.wait();
        }
        *g = None;
    }
    #[cfg(target_os = "windows")]
    {
        // 붙잡고 있는 스레드에게 그만하라고 말한다. 그 스레드가 상태를 푼다 —
        // 다른 스레드에서 풀어 봤자 **그 스레드 것만** 풀린다.
        WANT.store(false, std::sync::atomic::Ordering::SeqCst);
    }
    mark(false);
}

fn mark(v: bool) {
    if let Ok(mut g) = ON.lock() {
        *g = v;
    }
}

#[cfg(target_os = "windows")]
fn win_set(flags: u32) -> bool {
    // 크레이트를 들이지 않는다. 필요한 것은 이 함수 하나다.
    #[link(name = "kernel32")]
    extern "system" {
        fn SetThreadExecutionState(es_flags: u32) -> u32;
    }
    // 0 이면 실패다. 실패를 성공이라 적지 않는다 — 그 거짓말이 이 저장소에서
    // 가장 자주 나온 병이다.
    unsafe { SetThreadExecutionState(flags) != 0 }
}

/// 화면에 뭐라고 적을지. 전기를 쓰는 일을 몰래 하지 않는다.
#[tauri::command(async)]
pub fn awake_status() -> Value {
    let on = ON.lock().map(|g| *g).unwrap_or(false);
    let mode = crate::mode::mode_get()["mode"].as_str().unwrap_or("").to_string();
    let reindexing = crate::reindex_run::reindex_state()["running"]
        .as_bool()
        .unwrap_or(false);
    let first = first_sync();
    let busy = reindexing || first;
    json!({
        "holding": on,
        "mode": mode,
        "why": if reindexing { "reindex" } else if first { "first_sync" } else if mode == "shop" { "shop" } else { "" },
        "note": if on && first && !reindexing {
            "처음 블록을 받는 동안 이 컴퓨터가 잠들지 않게 하고 있습니다. 다 받으면 저절로 놓습니다. 화면은 꺼져도 됩니다."
        } else if on && busy {
            // 왜 붙잡는지 다르면 문장도 달라야 한다. 색인 중인 사람에게
            // 「입금」 이야기를 하면 무슨 말인지 모른다.
            "다시 훑는 동안 이 컴퓨터가 잠들지 않게 하고 있습니다. 잠들면 처음부터 다시 훑습니다."
        } else if on {
            "이 컴퓨터가 잠들지 않게 하고 있습니다 — 밤새 들어온 입금을 받으려면 필요합니다."
        } else if should_hold(&mode, busy) {
            "이 컴퓨터를 깨워 둘 수 없습니다. 잠들면 하던 일이 멈춥니다."
        } else {
            // 「돕기」인 사람에게 굳이 할 말이 아니다. 배터리는 그 사람 것이다.
            ""
        },
    })
}

#[cfg(test)]
mod tests {
    use super::should_hold;

    /// 🔴 0.9.37 — 처음 받기는 sync_with_mode 가 `busy` 로 넘긴다. 돕기·지갑이어도 붙잡는다.
    #[test]
    fn 처음_받는_동안은_돕기도_지갑도_붙잡는다() {
        assert!(should_hold("help", true));
        assert!(should_hold("wallet", true));
    }

    #[test]
    fn 처음_받는_중은_노드_답에서만_읽는다() {
        use super::first_sync_from;
        use serde_json::json;
        assert_eq!(first_sync_from(&json!({"initialblockdownload": true})), Some(true));
        assert_eq!(first_sync_from(&json!({"initialblockdownload": false})), Some(false));
        assert_eq!(first_sync_from(&json!({"blocks": 10})), None, "모르면 전에 알던 값을 둔다");
        assert_eq!(first_sync_from(&json!({"initialblockdownload": "yes"})), None);
    }

    #[test]
    fn 장사만_붙잡는다() {
        assert!(should_hold("shop", false));
    }

    /// 🔴 이게 이 파일에서 제일 중요한 시험이다. 여기가 틀리면 장사를 안
    ///    하는 사람의 노트북 배터리가 밤새 탄다.
    #[test]
    fn 돕기와_안_고른_사람은_안_건드린다() {
        assert!(!should_hold("help", false), "돕는 사람의 배터리는 그 사람 것이다");
        assert!(!should_hold("", false), "아직 안 고른 사람도 건드리지 않는다");
        assert!(!should_hold("SHOP", false), "모르는 값에 기대서 켜지 않는다");
        assert!(!should_hold("shop ", false), "공백이 붙은 값도 아니다");
    }

    /// 🔴 색인 전용 컴퓨터는 대개 「돕기」다. 여기가 틀리면 몇 시간짜리
    ///    재색인 도중에 잠들어 **34GB 를 두 번 훑는다.**
    #[test]
    fn 다시_훑는_동안은_모드와_상관없이_붙잡는다() {
        assert!(should_hold("help", true), "돕기여도 색인 중엔 붙잡아야 한다");
        assert!(should_hold("", true), "아직 안 고른 컴퓨터여도 마찬가지");
        assert!(should_hold("shop", true));
    }

    /// 그리고 끝나면 원래 규칙으로 돌아가야 한다 — 계속 붙잡고 있으면
    /// 그건 그냥 배터리를 태우는 프로그램이다.
    #[test]
    fn 다_훑고_나면_돕기는_다시_놓는다() {
        assert!(!should_hold("help", false));
    }

    /// 🔴 지갑만 쓰는 사람(0.4.8)은 쓸 때 열고 닫는다. 그 노트북을 밤새 깨워
    ///    두면 받고 보내려고 깐 프로그램이 배터리를 태우는 프로그램이 된다.
    ///    다시 훑는 동안만은 다른 모드와 같이 붙잡는다 — 잠들면 처음부터다.
    #[test]
    fn 지갑도_안_건드린다() {
        assert!(!should_hold("wallet", false), "지갑만 쓰는 사람의 배터리도 그 사람 것이다");
        assert!(should_hold("wallet", true), "다시 훑는 동안은 지갑이어도 붙잡는다");
    }
}
