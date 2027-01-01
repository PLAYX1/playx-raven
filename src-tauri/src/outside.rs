//! **바깥 문을 어떻게 열어 둘까** — 이 판단은 여기 한 곳에만 있다.
//!
//! 대표(2027-01-02): 「데스크탑을 설치해서 운영하는 모든 사람들은 이 프로그램을 같이 뒷받침해야 해」
//! → 「당연히 우체국 되게 해야지」.
//!
//! ## 무엇이 막고 있었나
//!
//! 우체국은 처음부터 켜진 채였지만 **바깥 주소가 없어** 아무도 못 찾았다. 바깥 연결 도구(cloudflared)는
//! 사람이 「받기」를 눌러야 왔고, 「지갑」을 고른 컴퓨터는 릴레이 자체를 안 열었다.
//!
//! ## 문은 세 가지
//!
//! - **닫힘**
//! - **우체국 창구만**([`Door::Post`]) — 바깥에서는 `/api/relay` 와 건강 상태만 답한다. 나머지는 모두 404.
//!   가게를 안 하는 컴퓨터는 이것이다. 가게 화면·사장 화면·파일은 하나도 안 열린다(server.rs `post_gate_blocks`).
//! - **가게까지**([`Door::Full`]) — 예전 「바깥 연결」 그대로. 가게가 있거나, 사람이 「바깥 연결」을 직접 켠 컴퓨터.
//!
//! ## 🔴 지키는 것
//!
//! - **말없이 내려받지 않는다.** 처음 한 번 안내(post-office-ui.ts)를 보고 닫은 뒤에만 도구를 받고 창구를 연다.
//!   받는 것은 공식 배포의 정해진 판 하나이고, 지문이 다르면 쓰지 않는다(tunnel.rs `tunnel_install`).
//! - 사람이 「바깥 연결 끄기」를 누르면 앱을 다시 켤 때까지 스스로 열지 않는다.
//! - 데이터 요금이 드는 네트워크에서는 창구를 열지도, 도구를 받지도 않는다.
//! - 8790 을 **이 앱이** 쥐고 있을 때만 연다 — 남의 프로그램을 인터넷에 내놓지 않는다.

use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::OnceLock;
use tauri::Manager;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Door {
    Closed,
    /// 우체국 창구(릴레이)만.
    Post,
    /// 가게 화면까지.
    Full,
}

/// 판단에 쓰는 사실들.
#[derive(Clone, Copy, Debug, Default)]
pub struct Facts {
    /// 「지갑」을 골랐나.
    pub wallet: bool,
    /// 가게가 있나(가게 정보를 적어 두었거나 「장사」를 골랐나).
    pub shop: bool,
    /// 「바깥 연결」을 사람이 직접 켰나.
    pub by_hand: bool,
    /// 우체국이 켜져 있나.
    pub office: bool,
    /// 처음 안내를 보고 닫았나.
    pub told: bool,
    /// 바뀌지 않는 바깥 주소(테일스케일 등)가 이미 있나 — 있으면 임시 주소를 또 만들지 않는다.
    pub fixed: bool,
    /// 데이터 요금이 드는 네트워크인가.
    pub metered: bool,
    /// 이번에 켠 동안 사람이 「바깥 연결 끄기」를 눌렀나.
    pub held: bool,
}

/// 어떤 문이어야 하나(순수 판단).
pub fn plan(f: &Facts) -> Door {
    if f.held {
        return Door::Closed;
    }
    // 「지갑」으로 바꾼 사람의 가게 정보는 지우지 않고 남겨 둔다 — 남아 있다고 가게를 열지는 않는다.
    if f.by_hand || (f.shop && !f.wallet) {
        return Door::Full;
    }
    if f.office && f.told && !f.fixed && !f.metered {
        return Door::Post;
    }
    Door::Closed
}

/// 처음 안내를 띄워야 하는 컴퓨터인가 — 안내만 닫으면 창구가 열릴 컴퓨터.
pub fn should_tell(f: &Facts) -> bool {
    f.office && !f.told && plan(&Facts { told: true, ..*f }) == Door::Post
}

// ── 사람이 직접 켰나(다시 켜도 기억한다) ────────────────────────────────────

fn file() -> std::path::PathBuf {
    crate::paths::app_file("outside.json")
}

fn read_by_hand() -> Option<bool> {
    let t = std::fs::read_to_string(file()).ok()?;
    serde_json::from_str::<Value>(&t).ok()?["by_hand"].as_bool()
}

pub(crate) fn set_by_hand(on: bool) {
    let p = file();
    if let Some(d) = p.parent() {
        let _ = std::fs::create_dir_all(d);
    }
    let _ = std::fs::write(p, json!({ "by_hand": on }).to_string());
}

/// 적어 둔 것이 없으면(이 판 이전 설치) 도구를 직접 깔아 둔 컴퓨터를 「직접 켠 것」으로 본다 — 여태 켤 때마다 열렸다.
/// 「지갑」은 여태 스스로 열지 않았으므로 아니다.
pub fn by_hand_from(saved: Option<bool>, wallet: bool, has_tool: bool) -> bool {
    saved.unwrap_or(has_tool && !wallet)
}

pub fn facts() -> Facts {
    let mode = crate::mode::mode_get();
    let mode = mode["mode"].as_str().unwrap_or("");
    let s = crate::post_office::setting();
    let wallet = mode == "wallet";
    Facts {
        wallet,
        shop: mode == "shop" || crate::server::shop_mode(),
        by_hand: by_hand_from(read_by_hand(), wallet, crate::tunnel::find_cloudflared().is_some()),
        office: s.on,
        told: !s.notice,
        fixed: crate::relay_share::has_own_fixed_url(),
        metered: crate::post_core::metered(),
        held: crate::tunnel::held(),
    }
}

// ── 맞추기 ──────────────────────────────────────────────────────────────────

static APP: OnceLock<tauri::AppHandle> = OnceLock::new();
static LOOPING: AtomicBool = AtomicBool::new(false);
/// 한 번에 하나만 맞춘다.
static STEP: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
/// 이어서 몇 번 실패했나 · 몇 분 더 쉬나.
static FAILS: AtomicU32 = AtomicU32::new(0);
static REST: AtomicU32 = AtomicU32::new(0);

/// 실패가 이어지면 1 · 2 · 4 · 8 · 16 · 30분 쉰다 — 안 되는 망에서 주소를 계속 달라고 조르지 않는다.
pub fn rest_minutes(fails: u32) -> u32 {
    if fails == 0 { 0 } else { (1u32 << (fails - 1).min(5)).min(30) }
}

pub fn setup(app: tauri::AppHandle) {
    let _ = APP.set(app);
}

/// 릴레이가 이 컴퓨터에서 듣게 한다. 「지갑」은 릴레이만 있는 작은 서버(이 컴퓨터 안에서만 듣는다), 나머지는 가게 서버.
async fn ensure_server(wallet: bool) {
    if wallet {
        if !crate::server::listening_here() {
            if let Err(e) = crate::server::start_post_server().await {
                eprintln!("[outside] 우체국 서버를 켜지 못했습니다: {e}");
            }
        }
        return;
    }
    if crate::server::post_server_running() || !crate::server::listening_here() {
        let Some(app) = APP.get() else { return };
        let state = app.state::<crate::server::ServerState>();
        if let Err(e) = crate::server::start_phone_server(state).await {
            eprintln!("[outside] 가게 서버를 켜지 못했습니다: {e}");
        }
    }
}

/// 지금 열린 문을 [`plan`] 에 맞춘다. 돌려주는 값 = 맞춘 뒤의 문.
async fn step() -> Result<Door, String> {
    let _one = STEP.lock().await;
    if !crate::single::alone() {
        return Ok(Door::Closed);
    }
    let blocking = |f: fn() -> Facts| tokio::task::spawn_blocking(f);
    let f = blocking(facts).await.map_err(|e| e.to_string())?;
    let want = plan(&f);
    let now = crate::tunnel::door();
    if want == Door::Closed {
        if now != Door::Closed {
            tokio::task::spawn_blocking(crate::tunnel::close).await.map_err(|e| e.to_string())?;
        }
        if f.wallet && !f.office {
            crate::server::stop_post_server().await;
        }
        return Ok(Door::Closed);
    }
    ensure_server(f.wallet).await;
    if now != Door::Closed {
        if now != want {
            crate::tunnel::change_door(want);
            crate::relay_share::kick_now();
        }
        return Ok(want);
    }
    if !crate::server::listening_here() {
        return Err("릴레이가 아직 안 떠 있습니다".into());
    }
    if crate::tunnel::find_cloudflared().is_none() {
        // 가게 쪽은 예전 그대로 사람이 「받기」를 누른다. 스스로 받는 것은 안내를 본 우체국뿐.
        if want != Door::Post {
            return Ok(Door::Closed);
        }
        // 우리가 받은 도구를 나중에 「사람이 직접 깐 것」으로 읽지 않게 먼저 적는다.
        if read_by_hand().is_none() {
            set_by_hand(false);
        }
        crate::tunnel::tunnel_install().await?;
        // 받는 몇 분 사이에 끄거나 가게를 열었을 수 있다 — 지금 사실로 다시 본다.
        let f = blocking(facts).await.map_err(|e| e.to_string())?;
        if plan(&f) != want {
            return Ok(Door::Closed);
        }
    }
    tokio::task::spawn_blocking(move || crate::tunnel::open(crate::server::PORT, want))
        .await
        .map_err(|e| e.to_string())??;
    crate::relay_share::kick_new_address();
    Ok(want)
}

async fn step_counted() -> Door {
    match step().await {
        Ok(d) => {
            FAILS.store(0, Ordering::SeqCst);
            REST.store(0, Ordering::SeqCst);
            d
        }
        Err(e) => {
            let n = FAILS.fetch_add(1, Ordering::SeqCst) + 1;
            REST.store(rest_minutes(n), Ordering::SeqCst);
            eprintln!("[outside] 바깥 문을 열지 못했습니다({n}번째): {e}");
            Door::Closed
        }
    }
}

/// 켤 때 할 일(boot.rs)이 노드·파일창고를 켠 뒤 한 번 부른다. 그 뒤로는 1분마다 맞춘다.
/// 완전히 새 컴퓨터는 첫 지갑 결정 뒤에야 boot 가 돌므로, 그 전에는 아무것도 안 연다.
pub async fn first() -> Option<String> {
    // 가게 서버가 뜰 시간을 조금 준다(같이 켜진다). 「지갑」은 여기서 직접 켜므로 기다리지 않는다.
    for _ in 0..20 {
        if crate::server::relay_live() || !crate::mode::autostart_now().phone {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
    }
    let d = step_counted().await;
    if !LOOPING.swap(true, Ordering::SeqCst) {
        tauri::async_runtime::spawn(async {
            loop {
                tokio::time::sleep(std::time::Duration::from_secs(60)).await;
                if REST.fetch_update(Ordering::SeqCst, Ordering::SeqCst, |n| n.checked_sub(1)).is_ok_and(|n| n > 1) {
                    continue;
                }
                step_counted().await;
            }
        });
    }
    match d {
        Door::Full => crate::tunnel::shop_url().map(|u| format!("바깥 연결을 켰습니다 — 손님이 가게 밖에서도 들어옵니다 ({u})")),
        Door::Post => Some("쪽지 전해 주기를 켰습니다 — 바깥에는 쪽지 창구만 열었습니다".into()),
        Door::Closed => None,
    }
}

/// 설정이 바뀌었다(우체국 켜기·끄기, 모드 바꾸기). 곧바로 맞춘다.
pub(crate) fn kick() {
    if cfg!(test) || !LOOPING.load(Ordering::SeqCst) {
        return;
    }
    FAILS.store(0, Ordering::SeqCst);
    REST.store(0, Ordering::SeqCst);
    tauri::async_runtime::spawn(async {
        step_counted().await;
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn helper() -> Facts {
        Facts { office: true, told: true, ..Default::default() }
    }

    #[test]
    fn 가게가_없는_컴퓨터는_우체국_창구만_연다() {
        assert_eq!(plan(&helper()), Door::Post);
        assert_eq!(plan(&Facts { wallet: true, ..helper() }), Door::Post, "「지갑」을 고른 사람도 우체국은 된다");
    }

    #[test]
    fn 안내를_보기_전에는_열지도_받지도_않는다() {
        let f = Facts { told: false, ..helper() };
        assert_eq!(plan(&f), Door::Closed);
        assert!(should_tell(&f));
        assert!(!should_tell(&helper()), "한 번 본 사람에게 다시 띄우지 않는다");
        // 창구를 열 일이 없는 컴퓨터에는 안내도 없다.
        for g in [Facts { shop: true, ..f }, Facts { by_hand: true, ..f }, Facts { fixed: true, ..f }, Facts { office: false, ..f }, Facts { metered: true, ..f }] {
            assert!(!should_tell(&g), "{g:?}");
        }
    }

    #[test]
    fn 가게와_직접_켠_컴퓨터는_예전_그대로() {
        assert_eq!(plan(&Facts { shop: true, ..Default::default() }), Door::Full);
        assert_eq!(plan(&Facts { by_hand: true, ..Default::default() }), Door::Full);
        // 지갑으로 바꾼 사람의 남은 가게 정보로 가게를 열지 않는다.
        assert_eq!(plan(&Facts { wallet: true, shop: true, ..helper() }), Door::Post);
        assert_eq!(plan(&Facts { wallet: true, shop: true, ..Default::default() }), Door::Closed);
    }

    #[test]
    fn 끄면_닫히고_요금이_드는_망과_고정_주소에서는_안_연다() {
        assert_eq!(plan(&Facts { office: false, ..helper() }), Door::Closed);
        assert_eq!(plan(&Facts { metered: true, ..helper() }), Door::Closed);
        assert_eq!(plan(&Facts { fixed: true, ..helper() }), Door::Closed, "고정 주소가 있으면 임시 주소를 또 만들지 않는다");
        for f in [helper(), Facts { shop: true, ..helper() }, Facts { by_hand: true, ..helper() }] {
            assert_eq!(plan(&Facts { held: true, ..f }), Door::Closed, "「바깥 연결 끄기」를 누른 뒤 스스로 다시 열었다");
        }
    }

    #[test]
    fn 전에_도구를_깔아_둔_컴퓨터만_직접_켠_것으로_본다() {
        assert!(by_hand_from(None, false, true));
        assert!(!by_hand_from(None, true, true), "지갑은 여태 스스로 열지 않았다");
        assert!(!by_hand_from(None, false, false));
        assert!(!by_hand_from(Some(false), false, true), "우리가 받은 도구를 사람이 깐 것으로 읽었다");
        assert!(by_hand_from(Some(true), true, true));
    }

    #[test]
    fn 안_되면_점점_드물게_다시_해_본다() {
        assert_eq!([0, 1, 2, 3, 4, 5, 6, 40].map(rest_minutes), [0, 1, 2, 4, 8, 16, 30, 30]);
    }
}
