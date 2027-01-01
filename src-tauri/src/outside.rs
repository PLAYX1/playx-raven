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
//! - **가게까지**([`Door::Full`]) — 예전 「바깥 연결」 그대로. 사람이 「바깥 연결」을 직접 켰거나, 도구를 직접 받아 둔 가게 컴퓨터.
//!   **우리가 스스로 받은 도구는 그 근거가 아니다** — 가게 이름만 적었다고 묻지 않고 손님 화면을 열지 않는다.
//!
//! ## 🔴 지키는 것
//!
//! - **말없이 내려받지 않는다.** 처음 한 번 안내(post-office-ui.ts)를 보고 닫은 뒤에만 도구를 받고 창구를 연다.
//!   받는 것은 공식 배포의 정해진 판 하나이고, 지문이 다르면 쓰지 않는다(tunnel.rs `tunnel_install`).
//! - 사람이 「바깥 연결 끄기」를 누르면 앱을 다시 켤 때까지 스스로 열지 않는다.
//! - 데이터 요금이 드는 네트워크에서는 창구를 열지도, 도구를 받지도 않는다. 맥은 그것을 묻는 길이 없어 아이폰 핫스팟만 가린다.
//! - 스스로 받는 것은 하루 세 번까지. 지문이 다르거나 이 컴퓨터에서 안 도는 판은 다시 받지 않는다.
//! - 여는 일은 여기서만 한다([`STEP`] 하나로 · 지금 사실을 다시 보고). 심장(tunnel.rs)은 죽은 주소를 알려 주기만 한다.
//! - 8790 을 **이 앱이** 쥐고 있을 때만 연다 — 남의 프로그램을 인터넷에 내놓지 않는다.

use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Mutex, OnceLock};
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
    /// 사람이 직접 받거나 깔아 둔 연결 도구가 있나(우리가 스스로 받은 것은 아니다).
    pub own_tool: bool,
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
    /// 그 뒤 「쪽지 전해 주기」만 다시 켰나 — 창구는 열어도 가게는 아니다.
    pub held_shop: bool,
}

/// 어떤 문이어야 하나(순수 판단).
pub fn plan(f: &Facts) -> Door {
    if f.held {
        return Door::Closed;
    }
    // 「지갑」으로 바꾼 사람의 가게 정보는 지우지 않고 남겨 둔다 — 남아 있다고 가게를 열지는 않는다.
    if !f.held_shop && (f.by_hand || (f.shop && f.own_tool && !f.wallet)) {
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

/// 이번에 켠 동안의 답 — 파일을 못 쓰는 컴퓨터에서도 방금 누른 것은 지킨다.
static SAID: Mutex<Option<bool>> = Mutex::new(None);

/// 적어 둔 것.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Saved {
    /// 「바깥 연결」을 직접 켰나(안 적혔으면 이 판 이전 설치).
    hand: Option<bool>,
    /// 연결 도구를 사람이 직접 받거나 깔았나. 한 번 그랬으면 도구가 잠깐 없어도(판 바꾸기·백신) 그대로다.
    own: bool,
    /// 도구를 우리가 스스로 받았나.
    auto_tool: bool,
}
const NOTHING: Saved = Saved { hand: None, own: false, auto_tool: false };
/// 파일이 있는데 못 읽으면 **열지 않는 쪽**으로 읽는다.
const UNREADABLE: Saved = Saved { hand: Some(false), own: false, auto_tool: true };

fn read_saved(p: &std::path::Path) -> Saved {
    match std::fs::read_to_string(p) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => NOTHING,
        Err(_) => UNREADABLE,
        Ok(t) => match serde_json::from_str::<Value>(&t).ok().filter(Value::is_object) {
            Some(v) => Saved { hand: v["by_hand"].as_bool(), own: v["own_tool"].as_bool().unwrap_or(false), auto_tool: v["auto_tool"].as_bool().unwrap_or(false) },
            None => UNREADABLE,
        },
    }
}
fn write_saved(p: &std::path::Path, s: &Saved) -> Result<(), String> {
    save(p, &json!({ "by_hand": s.hand, "own_tool": s.own, "auto_tool": s.auto_tool }))
}

/// 임시 파일에 쓰고 이름을 바꾼다 — 쓰다 꺼져도 반쪽이 안 남는다.
fn save(p: &std::path::Path, v: &Value) -> Result<(), String> {
    if let Some(d) = p.parent() {
        let _ = std::fs::create_dir_all(d);
    }
    crate::ai::write_private(p, v.to_string().as_bytes()).map_err(|e| format!("바깥 연결 설정을 저장하지 못했습니다: {e}"))
}

fn saved() -> Saved {
    let s = read_saved(&file());
    Saved { hand: SAID.lock().unwrap_or_else(|e| e.into_inner()).or(s.hand), ..s }
}

/// 켜기는 적힌 뒤에만 기억한다(못 적었는데 1분 뒤 저절로 열리지 않게). 끄기는 못 적어도 이번에는 지킨다.
pub(crate) fn set_by_hand(on: bool) -> Result<(), String> {
    let r = write_saved(&file(), &Saved { hand: Some(on), ..read_saved(&file()) });
    if !cfg!(test) && (!on || r.is_ok()) { *SAID.lock().unwrap_or_else(|e| e.into_inner()) = Some(on); }
    r
}

/// 사람이 「받기」를 눌러 도구를 받았다.
pub(crate) fn note_own_tool() {
    let s = read_saved(&file());
    if s != UNREADABLE { let _ = write_saved(&file(), &Saved { own: true, auto_tool: false, ..s }); }
}

/// 이 판으로 처음 켰다 — 도구를 깔아 쓰던 사람이면 그 사실을 **한 번** 적어 둔다.
/// 안 적으면 도구 판을 올리는 날 옛 도구가 「없는 것」이 되어, 쓰던 가게가 조용히 창구만으로 좁아진다.
fn first_record(s: Saved, has_tool: bool, wallet: bool) -> Option<Saved> {
    (s == NOTHING && has_tool).then_some(Saved { hand: Some(!wallet), own: true, auto_tool: false })
}
fn remember_first() {
    if !crate::single::alone() { return; }
    let wallet = crate::mode::mode_get()["mode"].as_str() == Some("wallet");
    if let Some(s) = first_record(read_saved(&file()), crate::tunnel::find_cloudflared().is_some(), wallet) {
        let _ = write_saved(&file(), &s);
    }
}

// ── 스스로 받기(되풀이하지 않는다) ──────────────────────────────────────────

/// 하루에 스스로 받아 보는 횟수. 끝까지 받고 실패하는 경우에도 하루 120MB 남짓에서 멈춘다.
const TRIES_A_DAY: u64 = 3;

fn tries_file() -> std::path::PathBuf {
    crate::paths::app_file("outside-tool.json")
}

/// 지금 스스로 받아 봐도 되나 — `v` 는 적어 둔 것, `day` 는 오늘(날 번호), `version` 은 지금 정해 둔 판.
fn may_fetch(v: &Value, day: i64, version: &str) -> bool {
    v["bad"].as_str() != Some(version) && !(v["day"].as_i64() == Some(day) && v["tries"].as_u64().unwrap_or(0) >= TRIES_A_DAY)
}

/// 오늘은(또는 이 판은) 더 받아 보지 않나 — 화면이 「여는 중」이라고 계속 말하지 않게.
pub(crate) fn gave_up() -> bool {
    let v = std::fs::read_to_string(tries_file()).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).unwrap_or(Value::Null);
    crate::tunnel::find_cloudflared().is_none() && !may_fetch(&v, today(), crate::tunnel::CF_VERSION)
}

fn today() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64 / 86_400).unwrap_or(0)
}

/// 도구를 스스로 받는다. 받기 **전에** 센다 — 못 적으면 받지 않는다(세지 못하는 일을 되풀이하지 않는다).
pub(crate) async fn fetch_tool() -> Result<(), String> {
    use crate::tunnel::CF_VERSION;
    let p = tries_file();
    let v = std::fs::read_to_string(&p).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).unwrap_or(Value::Null);
    let day = today();
    if !may_fetch(&v, day, CF_VERSION) {
        return Err("연결 도구를 오늘은 더 받아 보지 않습니다".into());
    }
    let n = if v["day"].as_i64() == Some(day) { v["tries"].as_u64().unwrap_or(0) } else { 0 } + 1;
    save(&p, &json!({ "day": day, "tries": n }))?;
    // 우리가 받은 도구를 나중에 「사람이 직접 깐 것」으로 읽지 않게 먼저 적는다. 전에 직접 받았던 사람의 것은 그대로 둔다.
    let s = read_saved(&file());
    write_saved(&file(), &Saved { hand: Some(s.hand.unwrap_or(false)), own: s.own, auto_tool: true })?;
    match crate::tunnel::install().await {
        Ok(_) => Ok(()),
        Err(e) => {
            if e.1 {
                let _ = save(&p, &json!({ "day": day, "tries": n, "bad": CF_VERSION }));
            }
            Err(e.0)
        }
    }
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
    let s2 = saved();
    let own_tool = s2.own || (!s2.auto_tool && crate::tunnel::find_cloudflared().is_some());
    Facts {
        wallet,
        shop: mode == "shop" || crate::server::shop_mode(),
        own_tool,
        by_hand: by_hand_from(s2.hand, wallet, own_tool),
        office: s.on,
        told: !s.notice,
        fixed: crate::relay_share::has_own_fixed_url(),
        metered: crate::post_core::metered(),
        held: crate::tunnel::held(),
        held_shop: crate::tunnel::shop_held(),
    }
}

/// 지금 손님 화면까지 열 컴퓨터인가 — 창구 제한을 풀기 직전에 다시 묻는다(tunnel.rs `widen`).
pub(crate) fn shop_wanted() -> bool {
    plan(&facts()) == Door::Full
}

/// 지금도 문을 열 컴퓨터인가 — 여는 몇 초 사이에 끈 것을 본다.
pub(crate) fn still_open() -> bool {
    cfg!(test) || plan(&facts()) != Door::Closed
}

// ── 맞추기 ──────────────────────────────────────────────────────────────────

static APP: OnceLock<tauri::AppHandle> = OnceLock::new();
static LOOPING: AtomicBool = AtomicBool::new(false);
/// 모드를 막 바꿨다 — 다음 맞춤에서 서버도 맞춘다(「지갑」이면 가게 서버를 내리고, 돌아왔으면 다시 켠다).
static REFIT: AtomicBool = AtomicBool::new(false);
pub(crate) fn refit_server() {
    REFIT.store(true, Ordering::SeqCst);
}
/// 그 사이 사람이 손님 화면·폰 연결을 직접 열었다 — 늦은 맞춤이 방금 연 것을 내리지 않게.
pub(crate) fn keep_server() {
    REFIT.store(false, Ordering::SeqCst);
}
/// 한 번에 하나만 맞춘다. 사람이 누른 켜기([`open_by_hand`])와 죽은 주소 치우기도 이 차례를 지킨다.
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

/// 릴레이가 이 컴퓨터에서 듣게 한다. 「지갑」의 우체국 창구는 릴레이만 있는 작은 서버(이 컴퓨터 안에서만 듣는다), 나머지는 가게 서버.
async fn ensure_server(small: bool) {
    if small {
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
    if REFIT.swap(false, Ordering::SeqCst) {
        if !f.wallet {
            // 바깥 문을 안 여는 컴퓨터여도 같은 와이파이 손님 화면은 돌아와야 한다.
            ensure_server(false).await;
        } else if want != Door::Full {
            crate::server::stop_shop_server().await;
        }
    }
    let now = crate::tunnel::door();
    if want == Door::Closed {
        if now != Door::Closed {
            blocking_close().await?;
        }
        if f.wallet && !f.office {
            crate::server::stop_post_server().await;
        }
        return Ok(Door::Closed);
    }
    ensure_server(f.wallet && want == Door::Post).await;
    if now == want {
        return Ok(want);
    }
    // 문의 종류가 바뀐다 — 먼저 좁히고, 주소도 새로 받게 닫는다(우체국 주소와 가게 주소가 이어지지 않게).
    if now != Door::Closed {
        crate::tunnel::narrow();
        blocking_close().await?;
    }
    if !crate::server::listening_here() {
        return Err("릴레이가 아직 안 떠 있습니다".into());
    }
    if crate::tunnel::find_cloudflared().is_none() {
        // 스스로 받는 것은 안내를 본 우체국과, 전에 직접 받아 쓰던 사람(도구 판이 바뀌었거나 지워졌다)뿐이다. 둘 다 하루 세 번까지.
        if f.metered {
            return Ok(Door::Closed);
        }
        fetch_tool().await?;
        // 받는 몇 분 사이에 끄거나 가게를 열었을 수 있다 — 지금 사실로 다시 본다.
        let f = blocking(facts).await.map_err(|e| e.to_string())?;
        if plan(&f) != want {
            return Ok(Door::Closed);
        }
    }
    open_now(want).await?;
    Ok(want)
}

async fn blocking_close() -> Result<(), String> {
    tokio::task::spawn_blocking(crate::tunnel::close).await.map_err(|e| e.to_string())
}

/// `STEP` 을 쥔 채 부른다.
async fn open_now(door: Door) -> Result<Value, String> {
    let v = tokio::task::spawn_blocking(move || crate::tunnel::open(crate::server::PORT, door))
        .await
        .map_err(|e| e.to_string())??;
    crate::relay_share::kick_new_address();
    Ok(v)
}

/// 사람이 「바깥 연결」을 켰다(tunnel_start). 창구만 열려 있었으면 가게까지 새로 연다.
pub(crate) async fn open_by_hand() -> Result<Value, String> {
    let _one = STEP.lock().await;
    keep_server();
    // 「지갑」의 작은 서버에는 손님 화면이 없다 — 가게 서버로 바꾼 뒤에 연다.
    ensure_server(false).await;
    if !crate::server::listening_here() {
        return Err("이 컴퓨터의 손님 화면이 아직 안 떠 있습니다. 잠시 뒤 다시 눌러 주세요.".into());
    }
    open_now(Door::Full).await
}

/// 심장(tunnel.rs)이 두드려 보니 이 주소가 죽었다. 닫고, 무엇을 열지는 지금 사실로 다시 정한다.
pub(crate) async fn address_died(url: String) {
    {
        let _one = STEP.lock().await;
        let _ = tokio::task::spawn_blocking(move || crate::tunnel::close_if(&url)).await;
    }
    step_counted().await;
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
    let _ = tokio::task::spawn_blocking(remember_first).await;
    // 지난번에 갑자기 꺼졌으면 그때 띄운 터널이 남아 있을 수 있다. 오늘 문을 열지 않을 컴퓨터에서도 치운다.
    let _ = tokio::task::spawn_blocking(|| crate::tunnel::sweep_left_over(crate::server::PORT)).await;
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

/// 임시 주소를 버리고 새로 받는다 — 알리는 이름이 바뀔 때(relay_share.rs). 창구일 때만 부른다.
pub(crate) fn fresh_address() {
    if cfg!(test) { return; }
    let Some(url) = crate::tunnel::alive_url() else { return };
    tauri::async_runtime::spawn(address_died(url));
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
        for g in [Facts { shop: true, own_tool: true, ..f }, Facts { by_hand: true, ..f }, Facts { fixed: true, ..f }, Facts { office: false, ..f }, Facts { metered: true, ..f }] {
            assert!(!should_tell(&g), "{g:?}");
        }
    }

    #[test]
    fn 가게와_직접_켠_컴퓨터는_예전_그대로() {
        assert_eq!(plan(&Facts { shop: true, own_tool: true, ..Default::default() }), Door::Full);
        assert_eq!(plan(&Facts { by_hand: true, ..Default::default() }), Door::Full);
        // 지갑으로 바꾼 사람의 남은 가게 정보로 가게를 열지 않는다.
        assert_eq!(plan(&Facts { wallet: true, shop: true, own_tool: true, ..helper() }), Door::Post);
        assert_eq!(plan(&Facts { wallet: true, shop: true, own_tool: true, ..Default::default() }), Door::Closed);
    }

    /// 도구를 우리가 받아 둔 컴퓨터에서 가게 이름만 적었다고 손님 화면이 묻지 않고 열리면 안 된다.
    #[test]
    fn 스스로_받은_도구로는_가게를_열지_않는다() {
        assert_eq!(plan(&Facts { shop: true, ..helper() }), Door::Post);
        assert!(should_tell(&Facts { shop: true, told: false, ..helper() }), "도구가 없는 가게 컴퓨터도 우체국은 된다");
        assert_eq!(plan(&Facts { shop: true, by_hand: true, ..helper() }), Door::Full, "직접 켜면 열린다");
    }

    #[test]
    fn 적어_둔_것을_못_읽으면_열지_않는_쪽이다() {
        let p = crate::paths::test_fixture_root().join("outside-saved").join("outside.json");
        let _ = std::fs::remove_file(&p);
        assert_eq!(read_saved(&p), NOTHING, "이 판 이전 설치");
        let s = Saved { hand: Some(true), own: true, auto_tool: true };
        write_saved(&p, &s).unwrap();
        assert_eq!(read_saved(&p), s);
        for bad in ["", "{\"by_ha", "[]"] {
            std::fs::write(&p, bad).unwrap();
            assert_eq!(read_saved(&p), UNREADABLE, "{bad:?}");
        }
        let _ = std::fs::remove_file(&p);
    }

    #[test]
    fn 스스로_받기는_하루_세_번까지_안_도는_판은_다시_안_받는다() {
        assert!(may_fetch(&Value::Null, 10, "v1"));
        assert!(may_fetch(&json!({ "day": 10, "tries": 2 }), 10, "v1"));
        assert!(!may_fetch(&json!({ "day": 10, "tries": 3 }), 10, "v1"));
        assert!(may_fetch(&json!({ "day": 10, "tries": 3 }), 11, "v1"));
        assert!(!may_fetch(&json!({ "day": 10, "tries": 1, "bad": "v1" }), 11, "v1"));
        assert!(may_fetch(&json!({ "day": 10, "tries": 1, "bad": "v1" }), 11, "v2"), "판이 바뀌면 다시 받아 본다");
        // 받기 전에 세고, 「우리가 받은 것」이라고 먼저 적는다.
        let src = include_str!("outside.rs");
        let f = &src[src.find("pub(crate) async fn fetch_tool").unwrap()..];
        assert!(f.find("\"tries\": n").unwrap() < f.find("auto_tool: true").unwrap() && f.find("auto_tool: true").unwrap() < f.find("tunnel::install()").unwrap());
    }

    /// 0.9.88 에서 온 가게: 처음 켤 때 한 번 적어 두어, 도구 판이 바뀌어도(옛 도구가 「없는 것」이 되어도) 창구로 좁아지지 않는다.
    #[test]
    fn 쓰던_가게는_도구_판이_바뀌어도_그대로_열린다() {
        let s = first_record(NOTHING, true, false).unwrap();
        assert_eq!(s, Saved { hand: Some(true), own: true, auto_tool: false });
        assert_eq!(first_record(NOTHING, true, true).unwrap().hand, Some(false), "「지갑」은 여태 스스로 열지 않았다");
        assert_eq!(first_record(NOTHING, false, false), None, "도구가 없으면 적을 것이 없다");
        assert_eq!(first_record(s, true, false), None, "한 번만");
        assert_eq!(plan(&Facts { shop: true, own_tool: s.own, by_hand: false, ..helper() }), Door::Full);
    }

    #[test]
    fn 쪽지_스위치로_끈_가게가_다시_열리지_않는다() {
        let shop = Facts { shop: true, own_tool: true, by_hand: true, ..helper() };
        assert_eq!(plan(&shop), Door::Full);
        assert_eq!(plan(&Facts { held: true, ..shop }), Door::Closed);
        assert_eq!(plan(&Facts { held_shop: true, ..shop }), Door::Post, "쪽지만 다시 켰으면 창구까지만");
    }

    /// 문을 여는 자리는 모두 한 차례(STEP)를 지킨다.
    #[test]
    fn 여는_자리는_한_차례를_지킨다() {
        let src = include_str!("outside.rs");
        let code = &src[..src.find("mod tests").unwrap()];
        for name in ["async fn step()", "pub(crate) async fn open_by_hand(", "pub(crate) async fn address_died("] {
            let i = code.find(name).unwrap();
            assert!(code[i..i + code[i..].find("\n}").unwrap()].contains("STEP.lock().await"), "{name}");
        }
        assert_eq!(code.matches("crate::tunnel::open(").count(), 1);
    }

    #[test]
    fn 끄면_닫히고_요금이_드는_망과_고정_주소에서는_안_연다() {
        assert_eq!(plan(&Facts { office: false, ..helper() }), Door::Closed);
        assert_eq!(plan(&Facts { metered: true, ..helper() }), Door::Closed);
        assert_eq!(plan(&Facts { fixed: true, ..helper() }), Door::Closed, "고정 주소가 있으면 임시 주소를 또 만들지 않는다");
        for f in [helper(), Facts { shop: true, own_tool: true, ..helper() }, Facts { by_hand: true, ..helper() }] {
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
