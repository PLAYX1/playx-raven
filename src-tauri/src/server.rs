//! The phone server.
//!
//! One HTTP server on the local network serving two completely different
//! audiences from two completely different permission sets:
//!
//! - **`/` — the customer.** No login. Sees the shop, the menu, and can ask a
//!   question. Can obtain an address to pay to. Cannot see the wallet, cannot
//!   spend, cannot learn what else this node holds.
//! - **`/admin` — the owner.** Requires a token. Can do the things the desktop
//!   app can do, from a phone, anywhere on the same network.
//!
//! ## Why the split is enforced here and not in the UI
//!
//! This binds to 0.0.0.0, because a server on 127.0.0.1 cannot be reached by a
//! phone. That means everyone on the café's wifi can reach it — the staff, the
//! customers, and whoever is sitting outside with a laptop. So "the customer
//! page has no wallet buttons" is not a security property; only "the customer
//! routes cannot call wallet code" is. They are separate routers, and the
//! customer router has no access to a spend path at all.
//!
//! ## The token
//!
//! Generated fresh on every start from the OS random source, never written to
//! disk, and shown as a QR code in the desktop app. Restarting the app
//! invalidates every phone that was logged in, which is the correct behaviour
//! for a device that lives on a counter.

use axum::{
    extract::{Query, State},
    http::{header, HeaderMap, StatusCode},
    response::{Html, IntoResponse},
    routing::{get, post},
    Json, Router,
};
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};

pub const PORT: u16 = 8790;

use std::sync::atomic::{AtomicBool, Ordering};

/// 이 컴퓨터의 릴레이가 정말 듣고 있는가.
///
/// 🔴 화면의 [릴레이 켜짐] 은 여기서만 나온다. 예전에는 `true` 를 박아 놨는데,
/// 옛 앱이 8790 을 쥐고 있던 밤에 그 표시가 계속 「켜짐」이라 멀쩡한 코드를
/// 세 번이나 고장 났다고 판단했다. **표시는 상태를 읽어야지 주장하면 안 된다.**
static RELAY_LIVE: AtomicBool = AtomicBool::new(false);
/// 이 **프로세스가** 8790 을 직접 열어 쥐고 있는가. 서버가 끝나면 내려간다.
///
/// 12-23 대표 맥: 켜기가 두 번 불리면(자동 시작 + 화면) 두 번째가 RELAY_LIVE 를 먼저
/// 내리고 자기 `/api/shop` 에 2초 안에 답하라고 물었다. 그 길은 장부를 기다리므로 켠 직후
/// 바쁘면 늦고, 멀쩡한 우체국이 「unhealthy」 로 굳었다. 직접 쥐고 있으면 물을 일이 없다.
static LISTENING_HERE: AtomicBool = AtomicBool::new(false);

/// 켜기를 시작할 때. 이 프로세스가 이미 쥐고 있으면 「켜짐」을 내리지 않는다.
fn relay_before_bind(here: &AtomicBool, live: &AtomicBool) {
    if !here.load(Ordering::SeqCst) {
        live.store(false, Ordering::Relaxed);
    }
}
/// 포트를 직접 열었을 때(true)와 그 서버가 끝났을 때(false).
fn relay_listening(here: &AtomicBool, live: &AtomicBool, on: bool) {
    here.store(on, Ordering::SeqCst);
    live.store(on, Ordering::Relaxed);
}

pub fn relay_live() -> bool {
    RELAY_LIVE.load(Ordering::Relaxed)
}

/// 이 프로세스가 8790 을 직접 쥐고 있나. 아니면 바깥 문을 열지 않는다(남의 프로그램을 내놓게 된다).
pub(crate) fn listening_here() -> bool {
    LISTENING_HERE.load(Ordering::SeqCst)
}

// ── 우체국만 있는 작은 서버(「지갑」을 고른 컴퓨터) ──────────────────────────
//
// 가게 서버를 통째로 켜지 않는다. 길은 릴레이와 건강 상태 셋뿐이고 **이 컴퓨터 안(127.0.0.1)에서만** 듣는다 —
// 같은 와이파이에도 아무것도 안 열린다. 바깥에서는 터널이 이 셋에만 닿는다.

static POST_SERVER: Mutex<Option<tokio::task::JoinHandle<()>>> = Mutex::new(None);
/// 가게 서버. 「지갑」으로 바꾸면 내린다(같은 와이파이에도 열려 있기 때문).
static SHOP_SERVER: Mutex<Option<tokio::task::JoinHandle<()>>> = Mutex::new(None);
/// 8790 을 열고 닫는 일은 한 번에 하나만 — 겹치면 새로 연 서버를 두고 「안 듣는다」고 적는다.
static SERVER_TURN: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

pub(crate) fn build_post_router() -> Router {
    Router::new()
        .route("/api/relay", get(relay_upgrade))
        .route(RELAY_HEALTH_PATHS[0], get(relay_health))
        .route(RELAY_HEALTH_PATHS[1], get(relay_health))
}

pub(crate) fn post_server_running() -> bool {
    POST_SERVER.lock().unwrap_or_else(|e| e.into_inner()).is_some()
}

pub(crate) async fn start_post_server() -> Result<(), String> {
    let _turn = SERVER_TURN.lock().await;
    if listening_here() { return Ok(()); }
    let l = tokio::net::TcpListener::bind(("127.0.0.1", PORT)).await.map_err(|e| format!("{PORT} 포트를 열지 못했습니다: {e}"))?;
    relay_listening(&LISTENING_HERE, &RELAY_LIVE, true);
    let h = tokio::spawn(async move {
        let _ = axum::serve(l, build_post_router().into_make_service_with_connect_info::<std::net::SocketAddr>()).await;
    });
    *POST_SERVER.lock().unwrap_or_else(|e| e.into_inner()) = Some(h);
    crate::relay::start_saver();
    crate::post_core::on_server_start();
    Ok(())
}

/// 작은 서버를 내린다 — 우체국을 껐거나, 가게 서버가 같은 자리를 써야 할 때.
pub(crate) async fn stop_post_server() {
    let _turn = SERVER_TURN.lock().await;
    take_down(&POST_SERVER).await;
}

/// 가게 서버를 내린다 — 「지갑」을 골랐을 때.
pub(crate) async fn stop_shop_server() {
    let _turn = SERVER_TURN.lock().await;
    take_down(&SHOP_SERVER).await;
}

/// `SERVER_TURN` 을 쥔 채 부른다.
async fn take_down(which: &Mutex<Option<tokio::task::JoinHandle<()>>>) {
    let h = which.lock().unwrap_or_else(|e| e.into_inner()).take();
    let Some(h) = h else { return };
    h.abort();
    let _ = h.await;
    relay_listening(&LISTENING_HERE, &RELAY_LIVE, false);
}

#[derive(Clone)]
pub struct ServerState {
    /// Owner token. Compared in constant time; see `token_ok`.
    /// The owner's own token.
    ///
    /// Mutable on purpose. It used to be an immutable `Arc<String>`, which meant
    /// a lost owner phone could only be cut off by restarting the whole app —
    /// and nobody standing in a shop with a missing phone knows that. Losing a
    /// phone is the ordinary emergency here; it must have a button.
    token: Arc<Mutex<String>>,
    /// One token per role. A staff phone that leaves with an employee is
    /// revoked by rotating that one entry, without stopping the counter.
    role_tokens: Arc<Mutex<std::collections::HashMap<String, String>>>,
    token_expires_at: Arc<Mutex<i64>>,
    /// What the customer page shows. Published by the desktop app rather than
    /// read from the chain per request — a phone refresh must not be able to
    /// make this node do RPC work on demand.
    shop: Arc<Mutex<Value>>,
    /// Which provider answers customer questions, empty for none.
    ai: Arc<Mutex<String>>,
    /// (fetched_at, shop list). Keeps a phone refresh from re-walking the
    /// chain on a machine that is also running a shop.
    shops_cache: Arc<Mutex<Option<(i64, Value)>>>,
    /// Durable daily attempt counts and independent customer/owner execution gates.
    ask_budget: Arc<crate::ai_budget::Budget>,
    /// Public listings by id, as the sale page shows them.
    offers: Arc<Mutex<std::collections::HashMap<String, Value>>>,
    /// pay address → (listing id, where the buyer wants it delivered)
    claims: Arc<Mutex<std::collections::HashMap<String, (String, String)>>>,
    /// Pay addresses whose asset has already gone out.
    ///
    /// **Never pruned by size.** It is tempting — the set only grows — but this
    /// is an idempotency guard, and forgetting an entry means sending an asset
    /// twice for one payment. A few hundred kilobytes of addresses is a much
    /// cheaper problem than that. The durable copy lives in `fills.json`.
    sent: Arc<Mutex<std::collections::HashSet<String>>>,
    /// Order state by pay address: (state, changed_at, ticket number).
    ///
    /// A shop needs more than "paid". A customer standing there needs to know
    /// whether their coffee is being made or waiting on the counter, and the
    /// only way they find out today is by asking.
    order_state: Arc<Mutex<std::collections::HashMap<String, (String, i64, u32)>>>,
    /// 복원했지만 장부로 확인이 안 된 paid 이상 상태의 주소. 직원 화면에는
    /// 남기되 손님 폰에는 "unknown" 으로 답해 파일만으로 결제를 만들지 않는다.
    unverified_paid: Arc<Mutex<std::collections::HashSet<String>>>,
    /// 번호표가 나온 결제 확인 시각. 이후 상태 변경으로 갱신되는 at 대신
    /// 이 시각 근처의 장부를 대조해 며칠 걸린 주문도 확인한다.
    order_paid_at: Arc<Mutex<std::collections::HashMap<String, i64>>>,
    /// 주문을 만든 시각들. 스팸을 막는 유일한 근거다.
    ///
    /// 🔴 이 자물쇠가 없으면 낯선 사람이 와이파이만 잡고 `/api/order` 를
    /// 두드려 **지갑 주소를 무한히 만들 수 있다.** 실측: 0.16초에 한 개,
    /// 시간당 2만 개. 주소는 wallet.dat 에 영원히 남아 파일이 붓고 복구
    /// 스캔이 느려진다. 터널을 켜면 인터넷 어디서나 할 수 있다.
    ///
    /// 손님 경로라 열쇠를 요구할 수 없다 — 카운터에서 QR 찍은 사람에게
    /// 로그인을 시킬 수는 없다. 그래서 **속도**로 막는다.
    order_times: Arc<Mutex<Vec<i64>>>,
    /// 주문 주소 → 테이블 번호.
    ///
    /// `order_state` 튜플에 끼워 넣지 않는다. 그 튜플은 여섯 군데에서 풀어
    /// 쓰이는데, 자리를 하나 늘리면 여섯 군데를 다 고쳐야 하고 그중 하나를
    /// 빠뜨리면 컴파일은 되면서 값만 어긋난다.
    order_table: Arc<Mutex<std::collections::HashMap<String, String>>>,
    /// 이 주소로 **얼마가 들어와야** 이 주문이 결제된 것인가.
    ///
    /// 🔴 여태 이 값이 없었다. `sweep_payments` 는 "그 주소로 돈이 왔는가" 만
    /// 보고 금액을 대조하지 않아서, 1,183 RVN 짜리 커피에 1 RVN 을 보내도
    /// 「결제 확인됨」이 떴다. 체인은 보낸 만큼만 보내 준다 — 모자란 것을
    /// 알아채는 것은 우리 몫이다.
    ///
    /// 수수료를 떼는 가게에서는 이 값이 총액이 아니라 **가게 몫**이다.
    order_expect: Arc<Mutex<std::collections::HashMap<String, f64>>>,
    /// 이 주문의 견적이 언제까지인가.
    ///
    /// 🔴 화면은 "5분 안에 보내세요, 지나면 다시 주문해 주세요" 라고 적어
    /// 두는데 `sweep_payments` 는 그걸 보지 않았다. 만료된 QR 로 **옛 금액**을
    /// 보내도 결제가 됐다 — 시세가 오르면 가게가 그만큼 덜 받는다.
    order_until: Arc<Mutex<std::collections::HashMap<String, i64>>>,
    /// Next ticket number. Customers cannot read an address; they can read 14.
    next_ticket: Arc<Mutex<u32>>,
    /// 번호가 어느 날짜의 것인가. 날이 바뀌면 1번부터 다시 센다.
    ticket_day: Arc<Mutex<i64>>,
    /// Has the owner opened the till and staff screens to the internet?
    ///
    /// False by default. A tunnel forwards the whole port, and three of the
    /// four screens behind it are not for strangers. See `outside_blocked`.
    remote_admin: Arc<Mutex<bool>>,
    /// 같은 와이파이 기기 복사(`/lan/push`·`/lan/pull`). 기본 비어 있음 = 경로 없음. `lan_mount` 참고.
    lan: Arc<crate::lan_mount::LanSlot>,
    /// 이 주문이 확인되면 개발비로 적어야 할 RVN.
    ///
    /// 🔴 `order_expect`(가게 몫) 튜플에 끼워 넣지 않는다. 그 값은 여러 곳에서
    /// 「얼마가 들어와야 결제인가」로 읽히고, 거기에 수수료를 섞으면 그 판단이
    /// 바뀐다. 수수료는 **결제 판단과 아무 상관이 없다** — 손님이 낼 돈은
    /// 그대로고, 그중 얼마가 우리 몫인지만 여기 적어 둔다.
    order_fee: Arc<Mutex<std::collections::HashMap<String, f64>>>,
    /// 서버를 켤 때 이 컴퓨터의 주소. 손님 QR 에 박힌 값이다.
    ///
    /// 이 값을 안 들고 있으면 「주소가 바뀌었다」를 알 방법이 없다 —
    /// 지금 주소만 봐서는 그게 처음부터 그랬는지 방금 바뀐 건지 모른다.
    started_ip: Arc<Mutex<String>>,
    /// When the chain was last swept for arriving payments.
    ///
    /// Every waiting phone asks this node "has my money landed yet" every few
    /// seconds. Asking the chain once per phone means ten customers make ten
    /// times the RPC load, and the node answers on four HTTP threads. One sweep
    /// answers all of them, because the sweep is not per-address — it reads the
    /// wallet's recent receives once and updates every order at the same time.
    last_sweep: Arc<Mutex<i64>>,
    /// 봉함 요청의 nonce → 본 시각. 재전송을 막는다(`shopseal::admit`). 복호화에 성공한
    /// 요청만 들어가므로 토큰 없는 사람은 채울 수 없다.
    seal_seen: Arc<Mutex<std::collections::HashMap<String, i64>>>,
    /// (횟수, 마지막 시각) — 옛 폰·브라우저가 손님 정보를 **평문으로** 보낸 것. 설정 화면의 경고 한 줄.
    plain_seen: Arc<Mutex<(u64, i64)>>,
}

/// The states an order actually passes through in a shop.
///
/// Deliberately short. Every extra state is one more thing a busy person has to
/// press, and an order flow nobody updates is worse than none — the customer
/// learns the screen lies.
const STATES: [&str; 4] = ["paid", "making", "ready", "done"];

/// Before any of them: the order exists, the money does not.
///
/// Not in `STATES` on purpose. A shop can move an order forward, but nobody
/// gets to *declare* that money arrived — only the chain does that, in
/// `sweep_payments`. Leaving this out of the settable set is what keeps a
/// mis-tap on the counter screen from confirming a payment nobody made.
const WAITING: &str = "waiting";
/// 돈은 왔는데 모자란다. 조용히 기다리게 두면 손님은 낸 줄 알고 서 있고,
/// 가게는 안 온 줄 알고 안 만든다 — 둘 다 상대가 잘못했다고 생각한다.
const SHORT: &str = "short";
/// 견적이 지난 뒤에 온 돈. 시세가 움직였을 수 있어 사장이 보고 정한다.
const EXPIRED: &str = "expired";

/// 1분에 이만큼까지만 새 주문을 만든다.
///
/// 바쁜 카운터도 분당 20건을 넘지 않는다 — 3초에 한 명씩 결제하는 속도다.
/// 넘으면 사람이 아니라 기계다.
const ORDERS_PER_MIN: usize = 20;
/// 하루 상한. 분당 제한만 두면 하루 종일 천천히 두드려 2만 개를 만든다.
const ORDERS_PER_DAY: usize = 2_000;

pub(crate) fn now_unix() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn ai_error_status(error: &str) -> StatusCode {
    if error.starts_with("[AI_LIMIT]") { StatusCode::TOO_MANY_REQUESTS }
    else if error.starts_with("[AI_STORAGE]") { StatusCode::SERVICE_UNAVAILABLE }
    else { StatusCode::BAD_GATEWAY }
}

/// 32 bytes from the OS. Not a timestamp, not a counter: this is the only thing
/// standing between a stranger on the same wifi and the owner's controls.
/// Where the phone tokens live between runs.
///
/// ## Why they must survive a restart
///
/// This program is meant for a Mac mini on a shelf with no monitor. Generating
/// fresh tokens at every start means a power cut invalidates every phone in the
/// shop — and there is no screen on which to show the new QR codes. The shop
/// locks itself and the only way back in is to plug in a monitor.
///
/// So the tokens are written once and reused. Rotating them stays deliberate:
/// `logout_all_phones` is the button, and it is the only thing that changes
/// them.
fn tokens_path() -> std::path::PathBuf {
    crate::paths::app_file("tokens.json")
}

/// 임시 파일을 생성할 때부터 0600 으로 열고, 내용을 sync_all 한 뒤 rename 한다.
/// 가능하면 디렉터리도 fsync 해 정전 뒤에도 새 파일 이름이 남게 한다.
pub(crate) fn atomic_write_0600(path: &std::path::Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    if let Some(d) = path.parent() {
        std::fs::create_dir_all(d)?;
    }
    let tmp = path.with_extension(format!(
        "{}.tmp",
        path.extension().and_then(|e| e.to_str()).unwrap_or("tmp")
    ));
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&tmp)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        // 이전 실행이 남긴 임시 파일도 내용을 쓰기 전에 권한을 조인다.
        file.set_permissions(std::fs::Permissions::from_mode(0o600))?;
    }
    file.write_all(bytes)?;
    file.sync_all()?;
    drop(file);
    std::fs::rename(&tmp, path)?;
    #[cfg(unix)]
    if let Some(d) = path.parent() {
        std::fs::File::open(d)?.sync_all()?;
    }
    Ok(())
}

fn replay_path() -> std::path::PathBuf { crate::paths::app_file("shop-seal-replay.json") }
fn load_seal_seen() -> std::collections::HashMap<String,i64> {
    let broken = || std::collections::HashMap::from([("storage-error".into(), i64::MAX)]);
    let bytes = match std::fs::read(replay_path()) { Ok(b) => b, Err(e) if e.kind()==std::io::ErrorKind::NotFound => return Default::default(), Err(_) => return broken() };
    if bytes.len()>300_000 { return broken(); }
    let Some(mut seen) = serde_json::from_slice::<std::collections::HashMap<String,i64>>(&bytes).ok() else { return broken() };
    if seen.len()>4096 || seen.keys().any(|s|s.len()!=32 || !s.bytes().all(|b|b.is_ascii_digit()||(b'a'..=b'f').contains(&b))) { return broken(); }
    seen.retain(|_,at| crate::shopseal::now().saturating_sub(*at)<=crate::shopseal::REPLAY_TTL);
    seen
}
const ROLE_TOKEN_TTL: i64 = 30 * 86_400;
fn stored_token_expiry() -> Option<i64> {
    serde_json::from_slice::<Value>(&std::fs::read(tokens_path()).ok()?).ok()?["expires_at"].as_i64()
}
fn tokens_live(state: &ServerState) -> bool {
    state.token_expires_at.lock().map(|e| *e > now_unix()).unwrap_or(false)
}
fn load_tokens() -> Option<(String, std::collections::HashMap<String, String>)> {
    let v: Value = serde_json::from_str(&std::fs::read_to_string(tokens_path()).ok()?).ok()?;
    if v["expires_at"].as_i64()? <= now_unix() { return None; }
    let owner = v.get("owner")?.as_str()?.to_string();
    if owner.len() < 32 {
        return None;
    }
    let mut roles = std::collections::HashMap::new();
    for r in ["staff", "scanner"] {
        roles.insert(
            r.to_string(),
            v.get(r).and_then(Value::as_str).unwrap_or("").to_string(),
        );
    }
    if roles.values().any(|t| t.len() < 32) {
        return None;
    }
    Some((owner, roles))
}

fn save_tokens(owner: &str, roles: &std::collections::HashMap<String, String>) -> std::io::Result<()> {
    save_tokens_until(owner,roles,now_unix().saturating_add(ROLE_TOKEN_TTL))
}
fn save_tokens_until(owner: &str, roles: &std::collections::HashMap<String,String>, expires_at:i64) -> std::io::Result<()> {
    let doc = json!({ "owner": owner, "expires_at": expires_at,
        "staff": roles.get("staff").cloned().unwrap_or_default(),
        "scanner": roles.get("scanner").cloned().unwrap_or_default() });
    atomic_write_0600(&tokens_path(), &serde_json::to_vec_pretty(&doc)?)
}

/// Trusted native QR/start action renews expired sessions, never an HTTP request.
/// Install no unpersisted credential if durability fails.
fn renew_expired_role_tokens(state: &ServerState) -> Result<bool,String> {
    let mut owner=state.token.lock().map_err(|_|"연결 열쇠 잠금을 확인하지 못했습니다.")?;
    let mut roles=state.role_tokens.lock().map_err(|_|"연결 열쇠 잠금을 확인하지 못했습니다.")?;
    let mut expiry=state.token_expires_at.lock().map_err(|_|"연결 만료 잠금을 확인하지 못했습니다.")?;
    if *expiry>now_unix() { return Ok(false); }
    let fresh=random_token();
    let next: std::collections::HashMap<String,String>=["staff","scanner"].into_iter().map(|r|(r.to_string(),random_token())).collect();
    if fresh.len()!=64 || next.values().any(|v|v.len()!=64) { return Err("안전한 새 연결 열쇠를 만들지 못했습니다. 앱을 다시 열어 주세요.".into()); }
    let until=now_unix().saturating_add(ROLE_TOKEN_TTL);
    save_tokens_until(&fresh,&next,until).map_err(|_|"만료된 연결을 갱신하지 못했습니다. 저장소 권한·남은 공간을 확인한 뒤 이 컴퓨터에서 폰 연결/손님 QR을 다시 열어 주세요. 새 QR은 아직 만들지 않았습니다.")?;
    *owner=fresh; *roles=next; *expiry=until;
    Ok(true)
}

/// 손님·직원 화면을 여는 열쇠 글자.
///
/// ## 🔴 윈도우에서 **가게가 한 번도 안 열렸다**
///
/// 예전에는 `/dev/urandom` 을 파일로 열어 읽었다. 그 파일은 **윈도우에
/// 없다.** 그래서 윈도우에서는 언제나 빈 글자가 나왔고,
/// `start_phone_server` 는 「안전한 임의 값을 만들지 못해」라며 거절했다.
///
/// 거절한 것 자체는 옳다 — 약한 열쇠는 없는 것보다 나쁘다. 문제는 **윈도우에
/// 안전한 길이 멀쩡히 있는데 안 쓴 것**이다. 그 결과:
///
/// - 릴레이가 안 켜졌다(사장이 「지금 켜기」를 눌러도)
/// - **손님 QR 서버가 아예 안 떴다.** 계산대가 계산대가 아니었다
/// - 바깥 연결을 켜도 열 것이 없었다
///
/// 이 저장소의 다른 곳은 이미 `rand::thread_rng()` 를 쓴다(`lockbox.rs`).
/// 그건 운영체제의 난수로 씨를 뿌린 암호용 발생기라, 여기서 쓰기에 부족함이
/// 없고 세 운영체제에서 똑같이 돈다. 「약한 것으로 물러선 것」이 아니다.
fn random_token() -> String {
    use rand::RngCore;
    let mut buf = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut buf);
    // 그래도 만에 하나 전부 0 이면 안 쓴다. 그건 열쇠가 아니다.
    if buf.iter().all(|b| *b == 0) {
        return String::new();
    }
    buf.iter().map(|b| format!("{b:02x}")).collect()
}

/// Constant-time comparison.
///
/// A short-circuiting `==` leaks how many leading characters were right, and
/// over a local network that is enough to recover a token byte by byte.
fn token_ok(expected: &str, given: &str) -> bool {
    if expected.is_empty() || expected.len() != given.len() {
        return false;
    }
    expected
        .bytes()
        .zip(given.bytes())
        .fold(0u8, |acc, (a, b)| acc | (a ^ b))
        == 0
}

/// Which role this request is carrying, if any.
///
/// Returns the role rather than a boolean so the caller can apply the right
/// rule — "authenticated" is not a permission, and treating it as one is how a
/// staff token ends up spending money.
fn role_of(state: &ServerState, headers: &HeaderMap, _q: &Value) -> Option<String> {
    if !tokens_live(state) { return None; }
    let given = headers
        .get("x-playx-token")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string)

        .unwrap_or_default();
    if given.is_empty() {
        return None;
    }
    let owner = state.token.lock().map(|t| t.clone()).unwrap_or_default();
    if token_ok(&owner, &given) {
        return Some("owner".to_string());
    }
    state.role_tokens.lock().ok().and_then(|m| {
        m.iter()
            .find(|(_, t)| token_ok(t, &given))
            .map(|(r, _)| r.clone())
    })
}

fn from_outside(headers: &HeaderMap) -> bool {
    outside_host(headers, true)
}

/// Paths a stranger on the internet may reach when the shop has not opened up.
///
/// The customer side only. Everything else — the till, the staff screen, the
/// door scanner — stays on the shop's own network unless the owner deliberately
/// says otherwise.
fn customer_path(path: &str) -> bool {
    matches!(
        path,
        "/" | "/wallet"
            | "/legacy-wallet"
            | "/wallet.bundle.js"
            | "/wallet-integrity.js"
            | "/wallet-integrity.json"
            | "/shop-seal.bundle.js"
            | "/buy"
            | "/shops"
            | "/api/shop"
            | "/api/shops"
            | "/api/chain/shops"
            | "/api/shop-profile"
            | "/api/ipfs-kind"
            | "/api/chain/asset"
            | "/api/notices"
            | "/i18n.js"
            | "/ravi.js"
            | "/help.js"
            | "/report.js"
            | "/tabs.js"
            | "/wallet-boot.js"
            | "/icon.svg"
            | "/favicon-32.png"
            | "/rvn-icon-192.png"
            | "/manifest.json"
            | "/shops.bundle.js"
            | "/api/pins"
            | "/api/ai-status"
            | "/api/shop-history"
            | "/api/nostr/publish"
            | "/api/nostr/query"
            | "/api/directions"
            | "/api/ask"
            | "/api/order"
            | "/api/order-state"
            | "/api/slots"
            // 공동구매 대기 신청·내 순번·취소, 택배 송장. 카톡 링크로 밖에서 여는 손님이 쓴다.
            | "/api/wait"
            | "/api/wait/cancel"
            | "/api/ship"
            // 택배 받는 곳을 적은 주문의 「받았어요」, 판매자에게 묻기(order_desk.rs).
            | "/api/order/got"
            | "/api/question"
            // 릴레이는 열려 있어야 한다. 닫으면 이 컴퓨터가 릴레이가 아니다.
            | "/api/relay"
            // 11-28 우체국 건강 상태(개수뿐 · 사람 정보 없음).
            | "/relay/health"
            | "/api/relay/health"
            | "/api/qr"
            | "/api/offer"
            | "/api/check-address"
            | "/api/claim"
            | "/api/paid"
            | "/api/chain/address"
            | "/api/chain/send"
            // RavenVault 웹 지갑이 이 노드에 붙을 때 읽는 공개 체인 길(companion).
            // 문 앞 검문(outside_gate)이 생기기 전에도 바깥에 열려 있었다.
            | "/api/network"
            | "/api/capabilities"
            | "/api/chain/history"
            | "/api/chain/coins"
            | "/api/chain/coin"
            | "/api/chain/transaction"
            // 손님 화면의 오류 신고. 손님이 밖에서 써도 된다(크기는 처리기가 자른다).
            // `/api/keepphoto` 는 넣지 않는다 — 이 컴퓨터가 아무 주소나 받아 오게
            // 되는 길이라 가게 안에서만 연다. 손님 지갑은 403 이면 조용히 넘어간다.
            | "/api/bug-reports"
    ) || path.starts_with("/ipfs/")
        // 캐릭터 그림. 이걸 막으면 밖에서 연 손님 화면만 그림이 빠진다.
        || (path.starts_with("/raven-") && (path.ends_with(".webp") || path.ends_with(".png")))
}

fn lan_from_outside(headers: &HeaderMap) -> bool {
    // 🔴 기기 복사는 폰에서만 쓰므로 터널이 넘기는 localhost 도 받지 않는다.
    outside_host(headers, false)
}

fn outside_host(headers: &HeaderMap, allow_self: bool) -> bool {
    const PROXY_HEADERS: [&str; 11] = [
        "cf-connecting-ip",
        "cf-ray",
        "cf-ipcountry",
        "cf-visitor",
        "cdn-loop",
        "x-forwarded-for",
        "x-forwarded-host",
        "x-forwarded-proto",
        "x-forwarded-port",
        "forwarded",
        "x-real-ip",
    ];
    if PROXY_HEADERS.iter().any(|h| headers.contains_key(*h)) {
        return true;
    }
    let mut hosts = headers.get_all("host").iter();
    let (Some(host), None) = (hosts.next(), hosts.next()) else { return true };
    let Ok(host) = host.to_str() else { return true };
    let host = host.to_ascii_lowercase();
    let name = match host.rsplit_once(':') {
        Some((n, port)) => {
            if port.parse::<u16>().is_err() || port.len() > 5 || !port.bytes().all(|b| b.is_ascii_digit()) {
                return true;
            }
            n.to_string()
        }
        None => host,
    };
    if allow_self && matches!(name.as_str(), "localhost" | "127.0.0.1") {
        return false;
    }
    if let Ok(ip) = name.parse::<std::net::Ipv4Addr>() {
        // 숫자 네 칸 그대로여야 한다(parse 는 "010.1.1.1" 같은 모양을 거절한다).
        return !(ip.is_private() || ip.is_link_local());
    }
    if let Some(label) = name.strip_suffix(".local") {
        let ok = !label.is_empty()
            && label.len() <= 63
            && label.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
            && !label.starts_with('-')
            && !label.ends_with('-');
        return !ok;
    }
    true
}

/// 가게로 쓰는 컴퓨터인가 — 가게 정보(이름·자산·메뉴)를 저장해 둔 적이 있다.
/// 바깥(터널)에서 온 요청일 때만 읽는다(가게 안 요청마다 파일을 읽지 않게).
pub(crate) fn shop_mode() -> bool {
    // 기존 시험은 가게 컴퓨터를 전제로 쓰였다 — 시험 안에서는 실 단위로 가게 아님을 고른다(TEST_NOT_SHOP).
    #[cfg(test)]
    if !TEST_NOT_SHOP.with(|c| c.get()) { return true; }
    let Some(v) = std::fs::read_to_string(crate::paths::app_file("shop.json")).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()) else { return false };
    let s = |k: &str| v.get(k).and_then(Value::as_str).is_some_and(|x| !x.trim().is_empty());
    s("name") || s("asset") || s("chain_asset") || v.get("menu").and_then(Value::as_array).is_some_and(|m| !m.is_empty())
}

#[cfg(test)]
thread_local! { pub(crate) static TEST_NOT_SHOP: std::cell::Cell<bool> = const { std::cell::Cell::new(false) }; }

/// 11-23 우체국(제미나이 E1): 터널은 8790 **전체**를 내준다. 가게가 아닌 컴퓨터에서 우체국을 기본으로 켜면
/// 손님 길(/api/nostr/publish·order·ask·chain/*·/ipfs/* …)까지 바깥에 열린다 — 손님이 없는 컴퓨터에 그럴 까닭이 없다.
/// 그래서 가게가 아니고 원격 관리도 끈 컴퓨터는 **인증 없는 공개 손님 길(customer_path)** 을 바깥에 404 로 닫고 릴레이(우체국)만 연다.
/// 짝 맺기·토큰 인증이 있는 길(가게 연결 봉함 /api/scan/sealed · /admin · /staff · /scan · /api/admin/* …)은 예전 그대로 —
/// 원격 관리를 끄면 401 REMOTE_OFF(폰이 「원격 관리 꺼짐」을 안내), 켜면 토큰으로 들어온다. 가게 컴퓨터는 전부 예전 그대로.
pub(crate) fn relay_only_blocks(outside: bool, shop: bool, remote_admin: bool, path: &str) -> bool {
    outside && !shop && !remote_admin && path != "/api/relay" && !RELAY_HEALTH_PATHS.contains(&path) && customer_path(path)
}

/// 11-26 오락실 판매자 게이트웨이: 바깥 `/ipfs/<root>[/…]` 중 root 가 **이 컴퓨터가 붙잡은 내 게임**(arcade_keep::serves)이면
/// 가게가 아닌 컴퓨터(키오스크 등)에서도 연다 — 그 답은 `ipfs_relay` 가 파일창고 API `cat --offline`(남의 CID 받아 오기 없음)으로만 낸다.
pub(crate) fn arcade_gateway_path(path: &str) -> Option<&str> {
    let rest = path.strip_prefix("/ipfs/")?;
    let root = rest.split('/').next()?;
    crate::arcade_gw::serves(root).then_some(rest)
}

/// 11-28 「아무 RVN 지갑으로 한 판」 청구서 길(arcade_invoice) — 게이트웨이와 같이 가게가 아닌 컴퓨터에서도 바깥에 연다.
/// 무엇을 받을지는 처리기가 정한다(내가 지금 내주는 내 게임 문서만 · 값은 내 서명 문서에서만 · 한도).
pub(crate) fn arcade_invoice_path(path: &str) -> bool {
    path == "/arcade/invoice" || path.strip_prefix("/arcade/invoice/").is_some_and(|a| !a.is_empty() && a.len() <= 40 && a.bytes().all(|b| b.is_ascii_alphanumeric()))
}

/// 12-05 「자고 있어도 팔기」 판매 창구 문(auto_deliver) — 청구서 길과 같이 가게가 아닌 컴퓨터에서도 바깥에 연다.
/// `POST /lock/request` · `GET /lock/grant/<txid>/<열람 공개키>`. 받을지(켜짐·모양·한도)는 처리기가 정한다.
pub(crate) fn lock_door_path(path: &str) -> bool {
    let hex64 = |s: &str| s.len() == 64 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
    path == "/lock/request" || path.strip_prefix("/lock/grant/").is_some_and(|r| r.split_once('/').is_some_and(|(t, l)| hex64(t) && hex64(l)))
}

/// 「우체국 창구만」(outside.rs Door::Post): 터널로 온 것은 릴레이·건강 상태 말고 **전부** 막는다 — 손님 길도, 토큰이 있는 길도.
/// 사람이 따로 둔 고정 주소(테일스케일 등)로 온 것은 여기서 안 본다 — 그 문은 예전 규칙(`outside_blocked`) 그대로다.
pub(crate) fn post_gate_blocks(post_only: bool, headers: &HeaderMap, path: &str) -> bool {
    if !post_only || path == "/api/relay" || RELAY_HEALTH_PATHS.contains(&path) { return false; }
    let mut hosts = headers.get_all("host").iter();
    // 이름이 없거나 둘이면 어디로 왔는지 모른다 — 막는 쪽으로.
    let (Some(h), None) = (hosts.next(), hosts.next()) else { return true };
    let Ok(h) = h.to_str() else { return true };
    let h = h.to_ascii_lowercase();
    h.split(':').next().unwrap_or("").trim_end_matches('.').ends_with(".trycloudflare.com")
}

fn relay_only_blocked(state: &ServerState, headers: &HeaderMap, path: &str) -> bool {
    if path == crate::chain_sales::SALES_PATH || !from_outside(headers) {
        return false;
    }
    if arcade_gateway_path(path).is_some() || arcade_invoice_path(path) || lock_door_path(path) {
        return false;
    }
    let remote = state.remote_admin.lock().map(|v| *v).unwrap_or(false);
    relay_only_blocks(true, shop_mode(), remote, path)
}

fn outside_blocked(state: &ServerState, headers: &HeaderMap, path: &str) -> bool {
    if relay_only_blocked(state, headers, path) {
        return true;
    }
    // 체인 POS ③ 매장 → 본점 매출 받기. 터널로도 받는다 — 처리기가 **본점 자신의 끊기 목록으로** 매장 증서를 판정하고
    // (끊김·만료·모양·서명이면 거절·기록), 봉함은 그 매장 데이터 열쇠로만 열린다. 본점 PC 가 아니면 처리기가 404.
    if path == crate::chain_sales::SALES_PATH {
        return false;
    }
    // 기기 복사는 같은 와이파이 전용이다. 원격 관리를 켜도 터널로는 열지 않는다.
    if path.starts_with("/lan/") || path == "/lan" {
        return lan_from_outside(headers);
    }
    if !from_outside(headers) || customer_path(path) || arcade_invoice_path(path) || lock_door_path(path) || crate::ship_box::door_path(path) {
        return false;
    }
    !state.remote_admin.lock().map(|v| *v).unwrap_or(false)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum AuthFail {
    RemoteOff,
    BadToken,
    ForbiddenRole,
}

impl AuthFail {
    fn code(self) -> &'static str {
        match self {
            Self::RemoteOff => "REMOTE_OFF",
            Self::BadToken => "BAD_TOKEN",
            Self::ForbiddenRole => "FORBIDDEN_ROLE",
        }
    }
}

fn auth_fail_json(f: AuthFail) -> Value {
    json!({ "error": "권한 없음", "code": f.code() })
}

fn authed_for_reason(
    state: &ServerState,
    headers: &HeaderMap,
    q: &Value,
    path: &str,
) -> Result<String, AuthFail> {
    if outside_blocked(state, headers, path) {
        return Err(AuthFail::RemoteOff);
    }
    match role_of(state, headers, q) {
        Some(r) if crate::roles::allowed(&r, path) => Ok(r),
        Some(_) => Err(AuthFail::ForbiddenRole),
        None => Err(AuthFail::BadToken),
    }
}

fn authed_for(state: &ServerState, headers: &HeaderMap, q: &Value, path: &str) -> bool {
    authed_for_reason(state, headers, q, path).is_ok()
}

fn admin_authed_reason(
    state: &ServerState,
    headers: &HeaderMap,
    q: &Value,
) -> Result<(), AuthFail> {
    if !tokens_live(state) { return Err(AuthFail::BadToken); }
    if outside_blocked(state, headers, "/admin") {
        return Err(AuthFail::RemoteOff);
    }
    let given = headers
        .get("x-playx-token")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string)
        // The first load comes from a scanned QR, which can only carry the
        // token in the URL. Everything after that uses the header.

        .unwrap_or_default();
    let owner = state.token.lock().map(|t| t.clone()).unwrap_or_default();
    if token_ok(&owner, &given) {
        Ok(())
    } else if role_of(state, headers, q).is_some() {
        Err(AuthFail::ForbiddenRole)
    } else {
        Err(AuthFail::BadToken)
    }
}

fn admin_authed(state: &ServerState, headers: &HeaderMap, q: &Value) -> bool {
    admin_authed_reason(state, headers, q).is_ok()
}

// ── 손님 ──────────────────────────────────────────────────────────────────

// 공유 링크 미리보기(카톡·텔레그램 카드). 미리보기 로봇은 스크립트를 안 돌리므로
// 가게 이름·사진을 HTML 에 처음부터 넣어 내준다. 자세한 이유는 og.rs 머리말.
#[path = "og.rs"]
mod og;

fn og_base(headers: &HeaderMap) -> Option<String> {
    let tunnel = crate::tunnel::public_base(String::new(), 0);
    let tunnel = if tunnel["public"] == json!(true) { tunnel["base"].as_str().map(str::to_string) } else { None };
    let h = |k: &str| headers.get(k).and_then(|v| v.to_str().ok()).map(str::to_string);
    og::base_from(tunnel.as_deref(), h("host").as_deref(), h("x-forwarded-proto").as_deref())
}

async fn customer_page(State(st): State<ServerState>, headers: HeaderMap, uri: axum::http::Uri) -> Html<String> {
    let shop = st.shop.lock().map(|s| s.clone()).unwrap_or(json!({}));
    let pq = uri.path_and_query().map(|p| p.as_str()).unwrap_or("/");
    Html(og::customer(include_str!("../../web/customer.html"), &shop, og_base(&headers).as_deref(), pq))
}

/// 12-02 미리보기 전용(`/preview/`) — 손님 화면과 같은 글자. 이 컴퓨터(127.0.0.1)에서만 내준다(손님·터널 길에 열지 않는다).
async fn preview_page(State(st): State<ServerState>, req: axum::extract::Request) -> axum::response::Response {
    if !trusted_loopback_request(&req, false) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let shop = st.shop.lock().map(|s| s.clone()).unwrap_or(json!({}));
    Html(og::customer(include_str!("../../web/customer.html"), &shop, None, "/")).into_response()
}

async fn buy_page(
    State(st): State<ServerState>,
    headers: HeaderMap,
    uri: axum::http::Uri,
    Query(q): Query<std::collections::HashMap<String, String>>,
) -> Html<String> {
    let id = q.get("id").cloned().unwrap_or_default();
    let offer = st.offers.lock().ok().and_then(|m| m.get(&id).cloned());
    let pq = uri.path_and_query().map(|p| p.as_str()).unwrap_or("/buy");
    Html(og::buy(include_str!("../../web/buy.html"), offer.as_ref(), og_base(&headers).as_deref(), pq))
}

/// One listing, for the public sale page.
async fn api_offer(
    State(state): State<ServerState>,
    Query(q): Query<std::collections::HashMap<String, String>>,
) -> impl IntoResponse {
    let id = q.get("id").cloned().unwrap_or_default();
    let found = state
        .offers
        .lock()
        .ok()
        .and_then(|m| m.get(&id).cloned());
    match found {
        Some(v) => (StatusCode::OK, Json(v)),
        None => (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "지금은 팔지 않는 물건입니다." })),
        ),
    }
}

/// Is this an address that can hold assets?
///
/// The buyer types it and cannot check it themselves — an address that looks
/// right and is not is how an asset disappears with nobody at fault.
async fn api_check_address(
    Query(q): Query<std::collections::HashMap<String, String>>,
) -> impl IntoResponse {
    let a = q.get("a").cloned().unwrap_or_default();
    if a.len() < 20 || a.len() > 80 {
        return (StatusCode::OK, Json(json!({ "valid": false })));
    }
    match crate::send::check_address(a).await {
        Ok(v) => (StatusCode::OK, Json(v)),
        Err(_) => (StatusCode::OK, Json(json!({ "valid": false }))),
    }
}

#[derive(serde::Deserialize)]
struct ClaimBody {
    id: String,
    deliver_to: String,
}

/// The buyer says where the asset should go, and gets an address to pay.
///
/// A fresh address per buyer, not per listing: two people buying the same item
/// send the same amount, and the address is the only thing that tells them
/// apart. Without this the second buyer's payment looks like a duplicate of the
/// first and one of them gets nothing.
async fn api_claim(
    State(state): State<ServerState>,
    Json(body): Json<ClaimBody>,
) -> impl IntoResponse {
    let ok = crate::send::check_address(body.deliver_to.clone())
        .await
        .map(|v| v["valid"].as_bool().unwrap_or(false))
        .unwrap_or(false);
    if !ok {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "받을 주소가 올바르지 않습니다." })),
        );
    }

    // 이 물건이 얼마인지. 손님이 보낸 값이 아니라 **가게가 정한 값**이다 —
    // 커피 주문에서 배운 것이 여기도 그대로 적용된다.
    let offer_rvn = state
        .offers
        .lock()
        .ok()
        .and_then(|m| m.get(&body.id).and_then(|o| o.get("rvn")).and_then(Value::as_f64))
        .unwrap_or(0.0);
    // 11-07 감사: 없는 상품 번호로도 새 주소를 만들고 주문 장부를 다시 썼다(인증 없는 자리라 끝없이 늘릴 수 있었다).
    //   → 가게가 올린 상품일 때만, 가게 전체로 1분에 30건까지(미결제 신청은 지우지 않으므로 총량 제한은 두지 않는다).
    let listed = body.id.len() <= 128 && state.offers.lock().map(|m| m.contains_key(&body.id)).unwrap_or(false);
    if !listed {
        return (StatusCode::NOT_FOUND, Json(json!({ "error": "지금 파는 상품이 아닙니다." })));
    }
    {
        static CLAIM_TIMES: std::sync::Mutex<std::collections::VecDeque<std::time::Instant>> = std::sync::Mutex::new(std::collections::VecDeque::new());
        let mut q = CLAIM_TIMES.lock().unwrap_or_else(|e| e.into_inner());
        let now = std::time::Instant::now();
        while q.front().is_some_and(|t| now.duration_since(*t).as_secs() >= 60) { q.pop_front(); }
        if q.len() >= 30 {
            return (StatusCode::TOO_MANY_REQUESTS, Json(json!({ "error": "주문이 몰리고 있습니다. 1분 뒤에 다시 해 주세요." })));
        }
        q.push_back(now);
    }

    let address = match crate::raven::new_address(format!("sell:{}", body.id)).await {
        Ok(a) => a,
        Err(e) => return (StatusCode::BAD_GATEWAY, Json(json!({ "error": e }))),
    };

    if let Ok(mut m) = state.claims.lock() {
        m.insert(address.clone(), (body.id.clone(), body.deliver_to.clone()));
    }
    // 즉시 디스크에. 손님이 주소를 적은 직후 앱이 죽으면, 그 손님은 돈을 내고도
    // "모르는 주문"이 된다.
    persist_orders(&state);
    crate::ravi_companion::notify("order");
    // 🔴 벤딩머신에는 수수료 배선이 없었다. 커피 주문에는 넣었는데 여기는
    // 다른 길이라 빠졌다 — 온라인으로 자산을 파는 것도 똑같이 우리 프로그램이
    // 하는 일이다.
    //
    // 손님이 내는 값은 그대로다. 가게가 조금 덜 받는다.
    // 12-03 대표 결정: 이 판매는 자산(토큰)이다 — 수량형이면 이용료 0, 한 점(#, 1개)만 1%.
    let (offer_asset, offer_qty) = state.offers.lock().ok()
        .and_then(|m| m.get(&body.id).map(|o| (o.get("asset").and_then(Value::as_str).unwrap_or("").to_string(), o.get("qty").and_then(Value::as_f64).unwrap_or(0.0))))
        .unwrap_or_default();
    let fee_cfg = crate::shop::fee_config();
    let rate = crate::auction_desk::asset_trade_fee_rate(&offer_asset, offer_qty, fee_cfg.0);
    let split = crate::shop::split_payment(offer_rvn, rate, fee_cfg.1);
    // 🔴 **화면에 적는 것과 받는 것은 다른 일이다.** 여기는 `split` 을 만들어
    //    손님 화면에 보여 주기만 하고, 장부에 넣는 줄이 없었다. 그래서
    //    자판기·온라인 판매는 **1% 가 한 푼도 안 들어왔다** — 화면에는
    //    「개발비 1%」라고 떠 있는 채로. 커피 주문(`api_order`)에는 이 줄이
    //    있는데 이쪽만 빠졌다. 적혀는 있는데 안 도는 코드의 전형이다.
    // 🔴 기다리는 가게 주문의 몫까지 지우지 않게 살아 있는 주소를 먼저 뽑는다(다른 표를 쥔 채 잠그지 않는다).
    let alive = live_orders(&state);
    let claims: std::collections::HashSet<String> = state.claims.lock().map(|c| c.keys().cloned().collect()).unwrap_or_default();
    if let Ok(mut f) = state.order_fee.lock() {
        f.insert(address.clone(), split["fee"].as_f64().unwrap_or(0.0));
        if f.len() > 500 {
            f.retain(|a, _| alive.contains(a) || claims.contains(a));
        }
    }
    (
        StatusCode::OK,
        Json(json!({ "address": address, "fee": split })),
    )
}

/// The shop moves an order along. Called from the desktop and the owner's phone.
#[derive(serde::Deserialize)]
struct StateBody {
    address: String,
    state: String,
    #[serde(default)]
    from: Option<String>,
}

async fn admin_set_state(
    State(st): State<ServerState>,
    headers: HeaderMap,
    Json(body): Json<StateBody>,
) -> impl IntoResponse {
    // 주문 상태를 넘기는 것은 직원의 본업이다. 여기서 사장 토큰만 받으면 직원
    // 화면은 로그인에 성공한 뒤 아무것도 못 하는 화면이 된다 — 실제로 그랬다.
    if let Err(reason) = authed_for_reason(&st, &headers, &json!({}), "/api/admin/state") {
        return (StatusCode::UNAUTHORIZED, Json(auth_fail_json(reason)));
    }
    if !STATES.contains(&body.state.as_str()) {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "알 수 없는 상태" })));
    }

    let mut m = match st.order_state.lock() {
        Ok(m) => m,
        Err(_) => return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "잠금 실패" }))),
    };
    let Some((current, _, ticket)) = m.get(&body.address) else {
        return (StatusCode::NOT_FOUND, Json(json!({ "error": "그런 주문이 없습니다." })));
    };
    let Some(ci) = STATES.iter().position(|s| *s == current) else {
        return (StatusCode::CONFLICT, Json(json!({
            "error": "결제가 확인된 주문만 처리할 수 있습니다.", "code": "NOT_PAID", "state": current,
        })));
    };
    if body.from.as_ref().is_some_and(|from| from != current) {
        return (StatusCode::CONFLICT, Json(json!({ "code": "STALE", "state": current })));
    }
    let ni = STATES.iter().position(|s| *s == body.state).unwrap();
    if !(ni == ci || ni == ci + 1 || ni + 1 == ci) {
        return (StatusCode::BAD_REQUEST, Json(json!({
            "error": "한 단계씩만 옮길 수 있습니다.", "code": "SKIPPED_STATE",
        })));
    }
    let ticket = *ticket;
    m.insert(body.address.clone(), (body.state.clone(), now_unix(), ticket));

    // 하루 200건짜리 가게면 이 표는 1년에 7만 줄이 된다. 아무도 지우지 않아서
    // 그랬다. 어제 끝난 주문을 계산대가 들고 있을 이유가 없다.
    prune_old(&mut m, 500);
    drop(m);
    persist_order_state(&st);
    if body.state == "done" {
        crate::order_desk::close(&body.address);
    }

    (StatusCode::OK, Json(json!({ "ok": true, "ticket": ticket })))
}

/// Drops the oldest entries once the table grows past `keep`.
///
/// Time-ordered rather than insertion-ordered: a HashMap has no order of its
/// own, and the useful thing to keep is *recent*, not *whatever hashed last*.
/// 아직 결제를 기다리는(모자람·늦음 포함) 주문 주소.
fn live_orders(state: &ServerState) -> std::collections::HashSet<String> {
    state.order_state.lock().map(|m| m.iter().filter(|(_, (st, _, _))| st == WAITING || st == SHORT || st == EXPIRED).map(|(k, _)| k.clone()).collect()).unwrap_or_default()
}

fn prune_old(m: &mut std::collections::HashMap<String, (String, i64, u32)>, keep: usize) {
    let extra = m.len().saturating_sub(keep);
    if extra == 0 {
        return;
    }
    // 🔴 끝난 주문·하루 지난 안 낸 주문부터, 그다음 30일(돈 낸 주문은 90일 — 공동구매는 한 달 넘게 걸린다) 지난 것. 가짜 주문을 잔뜩 넣으면 돈 낸 주문이 밀려나던 길이었다.
    // 하루가 안 된 주문은 넘쳐도 안 버린다 — 지금 결제하려는 손님의 주문이 만들자마자 사라진다.
    let now = now_unix();
    let mut old: Vec<(bool, i64, String)> = m.iter().filter_map(|(a, (s, t, _))| {
        let first = s == "done" || (s == WAITING && now - t > 86_400);
        (first || (s != WAITING && now - t > (if STATES.contains(&s.as_str()) { 90 } else { 30 }) * 86_400)).then(|| (!first, *t, a.clone()))
    }).collect();
    old.sort();
    for (_, _, a) in old.into_iter().take(extra) {
        m.remove(&a);
    }
}

/// Every order with a state, for the shop screen.
async fn admin_states(State(st): State<ServerState>, headers: HeaderMap) -> impl IntoResponse {
    if let Err(reason) = authed_for_reason(&st, &headers, &json!({}), "/api/admin/states") {
        return (StatusCode::UNAUTHORIZED, Json(auth_fail_json(reason)));
    }
    let m = st.order_state.lock().map(|m| m.clone()).unwrap_or_default();
    let tables = st.order_table.lock().map(|t| t.clone()).unwrap_or_default();
    let unverified = st.unverified_paid.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let sold = crate::ledger::recent_sold_index(now_unix());
    let pending = crate::ledger::pending_index();
    let rows: Vec<Value> = m
        .iter()
        .map(|(addr, (s, at, t))| {
            let paid = STATES.contains(&s.as_str());
            let order = if paid {
                sold.get(addr)
            } else {
                pending.get(addr)
            }.unwrap_or(&Value::Null);
            json!({
                "address": addr, "state": s, "at": at, "ticket": t,
                "unverified": unverified.contains(addr),
                // 자리로 가져다주는 가게는 번호를 부르지 않는다.
                "table": tables.get(addr),
                "items": order.get("items").cloned().unwrap_or(json!([])),
                "amount": order[if paid { "amount" } else { "krw" }],
                "currency": order["currency"],
                "ordered_at": order["quoted_at"],
            })
        })
        .collect();
    (StatusCode::OK, Json(json!({ "orders": rows })))
}

/// Not more than one chain read every this many seconds, however many phones ask.
const SWEEP_GAP_SECS: i64 = 4;

/// Moves every waiting order whose money has landed to `paid`, in one read.
///
/// ## Why the chain decides and not the counter
///
/// The shop screen can mark an order 만드는 중, but it must never be the thing
/// that says 결제됨 — that sentence is a claim about money, and the only honest
/// source for it is the wallet. Keeping the transition here means a busy shop
/// pressing buttons cannot accidentally confirm a payment that never arrived.
///
/// ## Why a sweep rather than a per-address check
///
/// `incoming_payments("")` already returns every order payment the wallet has
/// seen. Asking it once per polling phone would multiply RPC load by the number
/// of customers, against a node with four HTTP threads. One read updates every
/// waiting order at once, so ten customers cost exactly what one costs.

/// 다음 주문번호.
///
/// 🔴 여태 999 를 넘으면 1 로 돌아갔고, **날짜가 바뀌어도 안 돌아갔다.**
/// 둘 다 카운터에서 사고가 난다:
///  · 하루에 999 를 넘기는 가게(마트·구내식당)는 같은 날 1번이 두 명이 된다
///  · 어제 500번까지 갔으면 오늘 첫 손님이 "501번" 을 듣는다
///
/// 그래서 **날이 바뀌면 1번부터**, 그리고 넘어가도 1 로 안 돌아간다.
/// 999번을 넘긴 가게는 네 자리를 부르면 된다 — 부르기 불편한 것이
/// 같은 번호 두 명보다 낫다.
fn next_ticket(st: &ServerState) -> u32 {
    let now = now_unix();
    let day = (now + local_tz_offset_min() * 60) / 86_400;
    let mut g = st.ticket_day.lock().unwrap_or_else(|e| e.into_inner());
    let mut n = st.next_ticket.lock().unwrap_or_else(|e| e.into_inner());
    if *g != day {
        *g = day;
        *n = 1;
    }
    let t = *n;
    // 상한은 사장이 정한다. 자릿수가 늘수록 **불러도 안 들린다** — 실제 가게가
    // 세 자리를 쓰는 이유다. 그래도 하루에 그만큼 파는 곳이 있으니 막지 않는다.
    let cap = crate::shop::ticket_cap();
    *n = if t >= cap { 1 } else { t + 1 };
    t
}

/// 한 주문 주소에 들어온 돈의 판정.
#[derive(Debug, PartialEq, Clone, Copy)]
enum Money { None, Short, Late, Paid }

/// 🔴 결제인가 아닌가를 정하는 **유일한 자리**. 화면마다 따로 정하면 1,183 RVN 짜리에 1 RVN 을 보내도
/// 「결제됨」이 되는 길이 다시 생긴다(12-28 검토: 주문 화면 쪽 길이 금액을 안 봤다).
/// - 나눠 보낸 돈은 시간 순으로 더해, 받을 금액이 찬 순간의 시각으로 만료를 본다(사장이 늦게 봐도 제때 낸 돈은 제때 낸 돈이다).
/// - 받을 금액이나 정한 시각을 모르면(기록이 없으면) 자동으로 확인하지 않는다.
fn judge_payment(receipts: &[(i64, f64)], want: f64, until: i64, now: i64) -> Money {
    let mut list: Vec<(i64, f64)> = receipts.iter().copied().filter(|r| r.1 > 0.0).collect();
    if list.is_empty() {
        return Money::None;
    }
    if want <= 0.0 {
        return Money::Late;
    }
    list.sort_by_key(|r| r.0);
    let mut sum = 0.0;
    for (at, amount) in list {
        sum += amount;
        // 1사토시 오차는 봐준다. 8자리 반올림이 양쪽에서 일어난다.
        if sum + 1e-8 >= want {
            let at = if at > 0 { at } else { now };
            // 블록이 늦게 잡히는 것까지 만료로 치면 정상 결제가 막힌다. 2분 봐준다.
            return if at > until + 120 { Money::Late } else { Money::Paid };
        }
    }
    Money::Short
}

/// 공동구매 장부에 적을 금액 — 모자란 돈을 사장이 받아 준 주문은 **실제로 받은 만큼만**(환불 미리보기가 이 값을 쓴다).
fn paid_row(row: &Value, got: f64, want: f64) -> Value {
    let mut row = row.clone();
    if got + 1e-8 < want {
        row["rvn"] = json!(got);
    }
    row
}

/// 🔴 확인 0회로 받아 주는 소액 기준은 거래 한 건마다 본다. 합쳐서 판정하므로 **0회인 것들의 합**이 기준을 넘으면
/// 확인된 것만 센다 — 큰 금액을 잘게 나눠 확인 없이 물건을 받아 가지 못하게.
fn settled_rows(rows: &[Value], small: f64) -> Vec<Value> {
    let fresh = |p: &&Value| p["confirmations"].as_i64().unwrap_or(0) <= 0;
    let sum: f64 = rows.iter().filter(fresh).map(|p| p["amount"].as_f64().unwrap_or(0.0).abs()).sum();
    rows.iter().filter(|p| sum <= small || !fresh(p)).cloned().collect()
}

/// (주문, 거래들, 우리 몫, 받은 돈, 받을 돈)
type FeeLater = Vec<(String, Vec<String>, f64, f64, f64)>;

/// 결제가 확인된 주문에 해야 할 일 전부(번호·매출·예약·이용권·재고·공동구매·보낼 곳). 두 번 불러도 한 번만 적힌다.
#[allow(clippy::too_many_arguments)]
fn confirm_paid(st: &ServerState, m: &mut std::collections::HashMap<String, (String, i64, u32)>, addr: &str, txids: &[String], confirmations: i64, got: f64, want: f64, fee_later: &mut FeeLater) {
    let txid = txids.last().map(String::as_str).unwrap_or("");
    // 번호는 돈이 들어온 순간에 준다. 주문할 때 주면 결제하지 않고 떠난
    // 사람들이 번호를 가져가서, 카운터에서 부르는 번호가 띄엄띄엄해진다.
    let ticket = next_ticket(st);
    m.insert(addr.to_string(), ("paid".into(), now_unix(), ticket));
    if let Ok(mut p) = st.order_paid_at.lock() {
        p.insert(addr.to_string(), now_unix());
    }

    // 여기가 매출이 생기는 순간이고, 장부에 적히는 유일한 순간이다.
    // 주문했을 때가 아니라 돈이 들어왔을 때 — 결제하지 않고 떠난 주문까지
    // 매출로 적으면 그건 장부가 아니라 희망사항이다.
    // 🔴 반환값을 받는다. 여기에 **손님이 실제로 주문한 품목**이 들어 있고,
    // 이용권을 발급하려면 그게 필요하다. 버리면 다시 찾을 곳이 없다 —
    // `settle` 은 pending 에서 지우면서 옮기기 때문에 두 번 못 읽는다.
    let written = crate::ledger::settle(
        addr,
        txid,
        now_unix(),
        confirmations,
    );
    // 받은 순간의 원화·달러 값. 새로 적힌 매출에만 붙인다.
    if let Some(at) = written.as_ref().and_then(|r| r["at"].as_i64()) {
        crate::ledger::note_value("sale", addr, txid, at, got);
    }
    let settled = written
    // 🔴 사장이 주문 화면을 열어 두면 `ledger_sweep` 이 먼저 장부에 적는다. 그때 여기는 `None` 이라
    //    공동구매 확정 수·이용권 발급이 통째로 빠졌다(정한 수량보다 더 팔린다). 이미 적힌 줄을 다시 읽는다.
    .or_else(|| crate::ledger::settled_order(addr, now_unix()));

    // 🔴 우리 몫도 여기서 적는다 — **돈이 들어온 것이 확인된 이 순간에만.**
    // 주문이 들어왔을 때 적으면 결제하지 않고 떠난 손님의 1% 를 가게에
    // 물리는 셈이고, 그건 우리가 훔치는 것이다.
    //
    // 적기만 하고 보내지는 않는다. 보내려면 지갑이 열려 있어야 하고,
    // 가게 컴퓨터의 지갑을 24시간 풀어 두는 것보다 며칠 늦게 받는 편이
    // 낫다. 사장이 편할 때 「개발비 보내기」를 한 번 누른다.
    // 예약이 걸린 주문이면 그 자리를 확정한다. 없으면 아무 일도 안 한다.
    crate::booking::confirm(addr);

    // 🔴 적어 둔 몫이 없으면(500건이 넘어 정리됨·옛 파일) 0 으로 보지 않고 주문 금액으로 다시 센다. 0 으로 보면 조용히 0% 가 된다.
    let total = settled.as_ref().and_then(|r| r["rvn"].as_f64()).filter(|n| *n > 0.0).unwrap_or(got);
    let fee = st.order_fee.lock().ok().and_then(|f| f.get(addr).copied()).unwrap_or_else(|| {
        let (rate, to) = crate::shop::fee_config();
        crate::shop::split_payment(total, rate, to)["fee"].as_f64().unwrap_or(0.0)
    });
    let want = if want > 0.0 { want } else { total - fee };
    // 🔴 **두 번 떼면 안 된다.** 손님이 내는 길이 둘인데 1% 가 나가는
    //    방식이 서로 다르다.
    //
    //    ① 다른 지갑(`raven:주소?amount=총액`) — 출력이 하나뿐이라
    //       **총액이 전부 가게로** 들어온다. 우리 몫은 여기 장부에만 남고,
    //       사장이 나중에 「개발비 보내기」로 한 번에 보낸다.
    //    ② 우리 지갑(`#pay`) — 같은 거래에 출력을 하나 더 달아
    //       **1% 를 체인에서 곧바로** 우리 주소로 보낸다. 그래서 가게
    //       주소에는 99% 만 들어온다.
    //
    //    ②인데도 장부에 또 적으면 가게가 **2% 를 낸다.** 우리 지갑을 쓴
    //    손님일수록 가게가 손해를 보는, 거꾸로 된 일이 벌어진다.
    //
    //    들어온 금액으로 갈린다: 총액이 다 왔으면 아직 안 받은 것이고,
    //    가게 몫(99%)만 왔으면 이미 체인에서 받은 것이다.
    // 🔴 여기서 체인에 물어볼 수는 없다. 이 루프는 주문 상태 자물쇠를
    //    쥐고 돌기 때문에, 그 안에서 `.await` 를 하면 이 함수가 서버
    //    핸들러로 쓸 수 없는 물건이 된다(실제로 컴파일이 막았다).
    //    모아 뒀다가 자물쇠를 놓은 뒤에 확인한다.
    // 모자란 돈을 사장이 받아 준 주문은 받은 만큼만 1% 다.
    let fee = if want > 0.0 && got + 1e-8 < want { fee * got / want } else { fee };
    if fee > 0.0 {
        fee_later.push((addr.to_string(), txids.to_vec(), fee, got, want));
    }

    // 기간 이용권을 샀으면 표가 여기서 나온다. 결제 확인과 같은 순간이라
    // 손님은 카운터에서 기다리지 않는다 — 화면이 바로 표로 바뀐다.
    //
    // 🔴 며칠짜리인지는 **메뉴에 적힌 값**을 쓴다. 손님이 보낸 주문에도
    // 항목 이름이 들어 있지만, 거기 적힌 숫자를 믿으면 폰에서 값을 고쳐
    // 한 달권을 하루권 값에 살 수 있다. 가격에서 이미 배운 것이다.
    {
        let items = settled
            .as_ref()
            .map(|r| r["items"].clone())
            .unwrap_or(Value::Null);
        let menu = st
            .shop
            .lock()
            .ok()
            .and_then(|s| s.get("menu").cloned())
            .unwrap_or(Value::Null);
        let made = crate::ticket::issue_for_order(addr, &items, &menu, now_unix());
        // 🔴 표가 나왔다고 무조건 「받아 가세요」로 넘기지 않는다.
        //    커피와 이용권을 같이 산 손님이 있다 — 그때 주문을 바로
        //    `ready` 로 만들면 **커피가 카운터 흐름에서 통째로 빠진다.**
        //    직원 화면에서 사라지고, 아무도 안 만든다.
        //
        //    표만 샀을 때만 넘긴다. 그때는 만들 것이 정말 없다.
        let only_passes = items
            .as_array()
            .map(|a| {
                !a.is_empty()
                    && a.iter().all(|it| {
                        let n = it.get("name").and_then(Value::as_str).unwrap_or("");
                        made.iter()
                            .any(|t| t.get("item").and_then(Value::as_str) == Some(n))
                    })
            })
            .unwrap_or(false);
        if !made.is_empty() && only_passes {
            m.insert(addr.to_string(), ("ready".into(), now_unix(), ticket));
        }
    }

    if let Some(row) = settled.as_ref() {
        crate::stock::hold_again(addr, &row["items"], now_unix());
    }
    // 공동구매 확정자 명단에 적는다(같은 주문은 두 번 안 적힌다). 잡은 자리를 풀기 **전에** —
    // 뒤집으면 그 틈에 들어온 손님에게 이미 팔린 자리가 빈 것으로 보인다.
    if let Some(row) = settled.as_ref() {
        let menu = st.shop.lock().ok().and_then(|s| s.get("menu").cloned()).unwrap_or(Value::Null);
        crate::groupbuy::record_paid(&menu, &paid_row(row, got, want));
    }
    // 잡아 둔 것을 진짜로 뺀다. 여기서 빼야 손님 화면의 "남은 수량" 이
    // 실제와 맞는다. 주문할 때 빼면 결제 안 한 사람 때문에 품절이 된다.
    let committed = if let Ok(mut sh) = st.shop.lock() {
        if let Some(menu) = sh.get_mut("menu") {
            crate::stock::commit(addr, menu);
        }
        sh.get("menu").cloned()
    } else {
        None
    };
    // 앱을 다시 켜도 줄어든 수량이 남게 디스크에도 적는다.
    if let Some(menu) = committed.as_ref() {
        crate::stock::persist_counts(menu);
    }
    crate::order_desk::mark_paid(addr, got);
}

/// 우리 몫을 먼저 파일에 적고, 체인 확인은 뒤에서 한다(여기서 `.await` 를 하면 서버 손잡이로 못 쓴다).
/// 그 사이 앱이 꺼져도 `order_clock` 이 이어서 한다.
fn settle_fees(fee_later: FeeLater) {
    if fee_later.is_empty() {
        return;
    }
    for (addr, txids, fee, got, want) in &fee_later {
        crate::devfee::defer(addr, txids, *fee, *got, *want);
    }
    tokio::spawn(crate::devfee::settle_deferred());
}

pub(crate) async fn sweep_payments(st: &ServerState) {
    sweep_payments_deep(st, 100).await;
}

/// `count` = 지갑 기록을 몇 줄까지 거슬러 보나. 보통은 100줄, 켰을 때와 1시간마다는 길게 —
/// 앱이 꺼져 있던 사이나 한꺼번에 몰린 결제가 100줄 밖으로 밀리면 그 손님은 영영 「기다리는 중」이었다.
async fn sweep_payments_deep(st: &ServerState, count: u32) {
    {
        // 창구를 먼저 닫고 조회한다. 열어 둔 채 기다리면 그 사이 도착한 요청이
        // 전부 같은 조회를 또 시작한다 — 아끼려던 부하가 그대로 돌아온다.
        let mut last = match st.last_sweep.lock() {
            Ok(l) => l,
            Err(_) => return,
        };
        let now = now_unix();
        // 길게 보는 확인은 1시간에 한 번뿐이라 건너뛰지 않는다.
        if count <= 100 && now - *last < SWEEP_GAP_SECS {
            return;
        }
        *last = now;
    }

    let has_waiting = st
        .order_state
        .lock()
        .map(|m| m.values().any(|(s, _, _)| s == WAITING || s == SHORT || s == EXPIRED))
        .unwrap_or(false);
    if !has_waiting {
        return;
    }

    let Ok(v) = crate::shop::incoming_payments_deep(String::new(), 1, count).await else {
        return;
    };
    let payments = v["payments"].as_array().cloned().unwrap_or_default();
    let small = v["small_rvn"].as_f64().unwrap_or(0.0);

    let mut m = match st.order_state.lock() {
        Ok(m) => m,
        Err(_) => return,
    };
    // 자물쇠를 놓은 뒤에 체인에 물어볼 것들.
    let mut fee_later: FeeLater = Vec::new();
    // 🔴 한 주소에 나눠 보낸 돈은 합쳐서 본다. 판정은 `judge_payment` 한 곳뿐이다.
    let mut by_addr: std::collections::HashMap<String, Vec<Value>> = std::collections::HashMap::new();
    for p in payments {
        // 지금 내줘도 되는 돈만 확인으로 친다. 충돌이 있거나 노드가 끊겨 있으면
        // accept_now 가 false 고, 그때는 손님 화면도 기다린다고 말해야 한다.
        // 자산(토큰)은 RVN 이 아니다 — 수량이 금액으로 읽히면 안 된다.
        if !p["accept_now"].as_bool().unwrap_or(false) || p["asset_name"].as_str().is_some_and(|a| a != "RVN") {
            continue;
        }
        if let Some(addr) = p["address"].as_str() {
            by_addr.entry(addr.to_string()).or_default().push(p);
        }
    }
    // 먼저 낸 손님부터. 마지막 하나를 둘이 냈으면 늦게 낸 쪽이 사장 확인으로 간다.
    let mut by_addr: Vec<(String, Vec<Value>)> = by_addr.into_iter().collect();
    by_addr.sort_by_key(|(_, rows)| rows.iter().filter_map(|p| p["time"].as_i64()).max().unwrap_or(0));
    for (addr, rows) in &by_addr {
        let addr = addr.as_str();
        let Some(slot) = m.get(addr) else { continue };
        if slot.0 != WAITING && slot.0 != SHORT && slot.0 != EXPIRED {
            continue;
        }
        // 기대값은 총액이 아니라 **가게 몫**이다(수수료를 뗀 뒤). 다른 지갑으로
        // 전액이 오면 그건 기대값보다 많으니 당연히 통과한다.
        let until = st.order_until.lock().ok().and_then(|u| u.get(addr).copied()).unwrap_or(0);
        let want = st.order_expect.lock().ok().and_then(|e| e.get(addr).copied()).unwrap_or(0.0);
        let rows = settled_rows(rows, small);
        if rows.is_empty() {
            continue;
        }
        let receipts: Vec<(i64, f64)> = rows.iter()
            .map(|p| (p["time"].as_i64().unwrap_or(0), p["amount"].as_f64().unwrap_or(0.0).abs())).collect();
        // 이미 매출로 적힌 주문이면(옛 버전·저장 직전에 꺼짐) 늦었다고 되돌리지 않는다.
        let mut verdict = judge_payment(&receipts, want, until, now_unix());
        let got: f64 = receipts.iter().map(|r| r.1).sum();
        // 이미 일부를 돌려준 주문은 저절로 결제됨이 되지 않는다. 사장이 정한다.
        if verdict == Money::Paid && (crate::order_desk::refunded(addr) > 0.0 || crate::order_desk::left_to_owner(addr)) {
            verdict = Money::Late;
        }
        // 블록이 늦어 잡아 둔 시간이 지난 사이 자리나 마지막 물건이 다른 손님에게 갔으면 둘 다 팔지 않는다.
        if verdict == Money::Paid && room_left(st, addr).is_err() {
            crate::order_desk::leave_to_owner(addr);
            verdict = Money::Late;
        }
        match verdict {
            Money::None => continue,
            Money::Paid => {}
            // 만료된 견적으로 온 돈은 자동으로 확인하지 않는다. 시세가 움직인
            // 뒤라 그 금액이 지금 얼마인지 모른다 — 사장이 보고 정할 일이다.
            // 돈을 돌려보내지도 않는다. 지갑에 들어와 있고, 화면이 말해 준다.
            Money::Late | Money::Short => {
                let state = if verdict == Money::Late { EXPIRED } else { SHORT };
                if slot.0 != state {
                    m.insert(addr.to_string(), (state.into(), now_unix(), 0));
                }
                crate::order_desk::note_money(addr, got, want);
                continue;
            }
        }
        let mut order: Vec<(i64, String)> = rows.iter().filter_map(|p| Some((p["time"].as_i64().unwrap_or(0), p["txid"].as_str()?.to_string()))).collect();
        order.sort();
        let txids: Vec<String> = order.into_iter().map(|x| x.1).collect();
        let confirmations = rows.iter().filter_map(|p| p["confirmations"].as_i64()).min().unwrap_or(0);
        confirm_paid(st, &mut m, addr, &txids, confirmations, got, want, &mut fee_later);
    }
    // 자물쇠를 놓았다. 이제 체인에 물어본다.
    //
    // 🔴 **금액만 보고 가르면 뚫린다.** 외부 지갑으로 정확히 99% 를 보내면
    //    우리 지갑으로 낸 것처럼 위장돼 1% 가 사라진다(페이블 지적). 금액은
    //    흉내 낼 수 있지만 **우리 주소로 간 출력은 흉내 낼 수 없다.**
    //    노드가 못 답할 때만 금액으로 어림잡는다.
    drop(m);
    settle_fees(fee_later); // 「결제됨」을 저장하기 전에 우리 몫부터 적는다.
    persist_order_state(st);
}

#[derive(serde::Deserialize)]
struct WaitAdd {
    item: String,
    #[serde(default = "one")]
    qty: i64,
    #[serde(default)]
    name: String,
    contact: String,
}
fn one() -> i64 { 1 }

/// 공동구매 대기 신청. 결제가 없어 자리를 잡지 않는다 — 결제 차례가 오면 가게가 알린다.
async fn api_wait_add(State(st): State<ServerState>, Json(b): Json<WaitAdd>) -> impl IntoResponse {
    let now = now_unix();
    // 🔴 속도 제한이 먼저다. 가짜 신청으로 대기열을 채워 진짜 손님을 밀어내고(결제 차례도 가짜에게 간다),
    //    장부 파일을 끝없이 키우는 길이었다. 주문과 같은 기준(분당·하루당)을 쓴다.
    {
        let mut t = match st.order_times.lock() {
            Ok(t) => t,
            Err(_) => return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "잠금 실패" }))),
        };
        t.retain(|x| now - x < 86_400);
        let last_min = t.iter().filter(|x| now - **x < 60).count();
        if last_min >= ORDERS_PER_MIN || t.len() >= ORDERS_PER_DAY {
            return (StatusCode::TOO_MANY_REQUESTS, Json(json!({ "error": "신청이 너무 몰렸습니다. 잠시 뒤에 다시 눌러 주세요.", "busy": true })));
        }
        t.push(now);
    }
    let menu = st.shop.lock().ok().and_then(|s| s.get("menu").cloned()).unwrap_or(json!([]));
    let today = crate::ledger::local_ymd(now, local_tz_offset_min());
    match crate::groupbuy::public_wait_add(&menu, b.item.trim(), b.qty, &b.name, &b.contact, today, now) {
        Ok(v) => (StatusCode::OK, Json(v)),
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "free": e == crate::groupbuy::SEAT_FREE, "error": e }))),
    }
}

/// 내 대기 순번·상태. 번호와 열쇠가 둘 다 맞아야 답한다. 연락처는 돌려주지 않는다.
async fn api_wait_state(Query(q): Query<std::collections::HashMap<String, String>>) -> impl IntoResponse {
    let id = q.get("id").and_then(|v| v.parse::<i64>().ok()).unwrap_or(0);
    let key = q.get("k").cloned().unwrap_or_default();
    match crate::groupbuy::public_wait_state(id, &key) {
        Some(v) => (StatusCode::OK, Json(v)),
        None => (StatusCode::NOT_FOUND, Json(json!({ "error": "그런 대기 신청이 없어요." }))),
    }
}

#[derive(serde::Deserialize)]
struct WaitCancel { id: i64, k: String }

/// 대기 신청 취소(돈이 없으니 마감 전 언제든). 결제한 예약은 이 길로 못 없앤다.
async fn api_wait_cancel(Json(b): Json<WaitCancel>) -> impl IntoResponse {
    match crate::groupbuy::public_wait_cancel(b.id, &b.k) {
        Ok(()) => (StatusCode::OK, Json(json!({ "ok": true }))),
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))),
    }
}

/// 택배 송장. 주문 주소가 곧 열쇠다(`api_order_state` 와 같은 규칙).
async fn api_ship(Query(q): Query<std::collections::HashMap<String, String>>) -> impl IntoResponse {
    let a = q.get("a").cloned().unwrap_or_default();
    let seen = crate::order_desk::may_see(a.trim(), q.get("k").map(String::as_str).unwrap_or(""));
    match crate::groupbuy::public_ship(a.trim()).filter(|_| seen) {
        Some(v) => (StatusCode::OK, Json(v)),
        None => (StatusCode::NOT_FOUND, Json(json!({ "error": "아직 발송 전이에요." }))),
    }
}

/// 모자라거나 늦게 온 돈을 사장이 보고 받아 준다. 노드에서 실제로 들어온 돈을 다시 읽는다.
#[tauri::command]
pub async fn order_accept(state: tauri::State<'_, ServerState>, address: String) -> Result<(), String> {
    accept_money(&state, address).await
}

/// 이 주문을 지금 받아도 되나 — 예약한 자리와 물건이 아직 남아 있나. 남아 있으면 물건을 다시 잡는다.
/// 이미 매출로 적힌 주문(적은 직후 꺼짐)은 수량도 이미 뺐으니 다시 보지 않는다.
fn room_left(st: &ServerState, address: &str) -> Result<(), String> {
    let now = now_unix();
    if crate::ledger::settled_order(address, now).is_some() {
        return Ok(());
    }
    if crate::booking::taken_by_other(address, now) {
        return Err("그 시각은 다른 손님이 잡았어요. 이 돈은 환불해 주세요.".into());
    }
    // 그사이 다 팔렸으면 받지 않는다 — 받으면 정한 수량보다 더 판다.
    if !crate::stock::holding(address, now) {
        let items = crate::ledger::pending_order(address).map(|o| o["items"].clone()).unwrap_or(json!([]));
        let menu = st.shop.lock().ok().and_then(|s| s.get("menu").cloned()).unwrap_or(json!([]));
        crate::stock::hold(address, &crate::groupbuy::adjusted_menu(&menu), &items, now)
            .map_err(|_| "그사이 다 팔려서 받을 수 없어요. 이 돈은 환불해 주세요.".to_string())?;
    }
    Ok(())
}

pub(crate) async fn accept_money(st: &ServerState, address: String) -> Result<(), String> {
    let current = st.order_state.lock().map_err(|_| "잠금 실패")?.get(&address).map(|x| x.0.clone());
    if current.as_deref().is_some_and(|s| STATES.contains(&s)) {
        return Err("이미 결제로 받은 주문이에요.".into());
    }
    let got = crate::raven::call_rpc("getreceivedbyaddress", json!([address, 1])).await?.as_f64().unwrap_or(0.0);
    let got = got - crate::order_desk::refunded(&address);
    // 서랍이 생기기 전의 모자란·늦은 주문은 상태로만 안다.
    let waiting_for_me = crate::order_desk::has_money(&address) || current.as_deref().is_some_and(|s| s == SHORT || s == EXPIRED);
    if got <= 0.0 || !waiting_for_me {
        return Err("아직 확인된 돈이 없어요. 잠시 뒤에 다시 눌러 주세요.".into());
    }
    let txids: Vec<String> = crate::shop::incoming_payments(address.clone(), 1).await.ok()
        .and_then(|v| v["payments"].as_array().map(|l| l.iter().filter(|p| p["settled"] == true).filter_map(|p| p["txid"].as_str().map(str::to_string)).collect()))
        .unwrap_or_default();
    room_left(st, &address)?;
    let want = st.order_expect.lock().ok().and_then(|e| e.get(&address).copied()).unwrap_or(0.0);
    let mut fee_later: FeeLater = Vec::new();
    {
        let mut m = st.order_state.lock().map_err(|_| "잠금 실패")?;
        // 기다리는 사이 다른 길로 확인됐으면 두 번 하지 않는다.
        if m.get(&address).is_some_and(|x| STATES.contains(&x.0.as_str())) {
            return Ok(());
        }
        confirm_paid(st, &mut m, &address, &txids, 1, got, want, &mut fee_later);
    }
    settle_fees(fee_later);
    persist_order_state(st);
    Ok(())
}

/// 앱이 켜져 있는 동안 1분마다 결제를 확인하고, 1시간마다 보관 기간이 지난 받는 곳을 지운다.
/// 🔴 손님이 창을 닫아도, 사장이 주문 화면을 안 열어도 돌아야 한다.
pub(crate) async fn order_clock(st: &ServerState) {
    let mut n: u32 = 0;
    loop {
        tokio::time::sleep(std::time::Duration::from_secs(60)).await;
        sweep_payments_deep(st, if n % 60 == 0 { 3_000 } else { 100 }).await;
        crate::devfee::settle_deferred().await;
        if n % 60 == 0 {
            crate::order_desk::housekeep(now_unix()).await;
        }
        n = n.wrapping_add(1);
    }
}

/// 결제가 확인된(장부와 맞는) 주문 주소들.
pub(crate) fn paid_orders(st: &ServerState) -> std::collections::HashSet<String> {
    let unverified = st.unverified_paid.lock().unwrap_or_else(|e| e.into_inner()).clone();
    st.order_state.lock().map(|m| m.iter().filter(|(a, (s, _, _))| STATES.contains(&s.as_str()) && !unverified.contains(*a)).map(|(a, _)| a.clone()).collect()).unwrap_or_default()
}

#[derive(serde::Deserialize)]
struct GotBody {
    a: String,
    k: String,
}

/// 손님이 「받았어요」를 눌렀다. 판매자가 송장을 넣었거나 「나옴」으로 둔 결제 주문만 끝낸다.
async fn api_order_got(State(st): State<ServerState>, Json(b): Json<GotBody>) -> impl IntoResponse {
    match take_got(&st, &b.a, &b.k) {
        Ok(()) => (StatusCode::OK, Json(json!({ "ok": true }))),
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))),
    }
}

/// 「받았어요」 한 번(웹 주문 화면 · 가게 대화 공통). `key` = 그 주문의 비밀 번호.
pub(crate) fn take_got(st: &ServerState, address: &str, key: &str) -> Result<(), String> {
    let state_now = order_step(st, address);
    let handed = state_now == "ready" || state_now == "done" || crate::groupbuy::public_ship(address).is_some();
    crate::order_desk::public_got(address, key, handed, now_unix())?;
    if let Ok(mut m) = st.order_state.lock() {
        if let Some(row) = m.get_mut(address) {
            row.0 = "done".into();
            row.1 = now_unix();
        }
    }
    persist_order_state(st);
    Ok(())
}

/// 이 주문의 지금 상태 글자(모르면 빈 글).
pub(crate) fn order_step(st: &ServerState, address: &str) -> String {
    st.order_state.lock().ok().and_then(|m| m.get(address).map(|x| x.0.clone())).unwrap_or_default()
}

#[derive(serde::Deserialize)]
struct QuestionBody {
    text: String,
    #[serde(default)]
    item: String,
    #[serde(default)]
    id: Option<i64>,
    #[serde(default)]
    k: String,
}

/// 판매자에게 묻기. AI 가 아니라 사람이 이 컴퓨터에서 답한다.
async fn api_question_add(axum::extract::ConnectInfo(peer): axum::extract::ConnectInfo<std::net::SocketAddr>, headers: HeaderMap, Json(b): Json<QuestionBody>) -> impl IntoResponse {
    match crate::order_desk::public_ask(&crate::arcade_invoice::net_key(&headers, peer), &b.item, &b.text, b.id.map(|id| (id, b.k.as_str())), now_unix()) {
        Ok(v) => (StatusCode::OK, Json(v)),
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))),
    }
}

async fn api_question_view(Query(q): Query<std::collections::HashMap<String, String>>) -> impl IntoResponse {
    let id = q.get("id").and_then(|v| v.parse::<i64>().ok()).unwrap_or(0);
    match crate::order_desk::public_ask_view(id, q.get("k").map(String::as_str).unwrap_or("")) {
        Some(v) => (StatusCode::OK, Json(v)),
        None => (StatusCode::NOT_FOUND, Json(json!({ "error": "그런 질문이 없어요." }))),
    }
}

/// What the customer's phone polls. No login — the pay address is the secret.
async fn api_order_state(
    State(st): State<ServerState>,
    Query(q): Query<std::collections::HashMap<String, String>>,
) -> impl IntoResponse {
    let addr = q.get("a").cloned().unwrap_or_default();
    let peek = |s: &ServerState| {
        s.order_state
            .lock()
            .ok()
            .and_then(|m| m.get(&addr).cloned())
    };

    let mut found = peek(&st);
    // 아직 입금을 기다리는 주문이면, 답하기 전에 체인을 한 번 본다. 그래야
    // 손님이 결제한 뒤 몇 초 안에 화면이 저절로 바뀐다.
    // 모자라서 나머지를 보낸 손님도 같다 — 늦게 알려 주면 한 번 더 보낸다.
    if matches!(&found, Some((s, _, _)) if s == WAITING || s == SHORT) {
        sweep_payments(&st).await;
        found = peek(&st);
    }

    if st.unverified_paid.lock().unwrap_or_else(|e| e.into_inner()).contains(&addr) {
        found = None;
    }
    // 🔴 주문 주소는 체인에 공개된다. 송장·이용권·예약 시각은 주문할 때 받은 비밀 번호가 맞아야 준다.
    let mine = crate::order_desk::may_see(&addr, q.get("k").map(String::as_str).unwrap_or(""));
    match found {
        Some((s, at, t)) => (
            StatusCode::OK,
            Json(json!({
                "state": s,
                "at": at,
                "ticket": t,
                // 기간 이용권을 샀으면 여기에 표가 실려 나간다. 손님 화면은
                // 이 값이 있으면 주문 상태 대신 **표**를 그린다 — 커피처럼
                // 「만드는 중」을 볼 이유가 없다. 산 순간 이미 다 된 것이다.
                //
                // 주소로만 찾는다. 이 주소는 이 손님의 폰에만 있고, 남이
                // 알아낼 방법이 없다 — 주문마다 새로 만들기 때문이다.
                "passes": if mine { crate::ticket::for_order(&addr, now_unix())["tickets"].clone() } else { Value::Null },
                // 예약한 시각. 손님이 「몇 시였더라」를 다시 볼 곳은 여기뿐이다.
                "booking": if mine { json!(crate::booking::for_order(&addr)) } else { Value::Null },
                "ship": if mine { crate::groupbuy::public_ship(&addr) } else { None },
            })),
        ),
        // 모르는 주소다. 예전에는 여기서 "paid" 라고 답했고, 그건 한 푼도 내지
        // 않은 화면에 「결제 확인됨」을 띄웠다 — 이 프로그램이 낼 수 있었던
        // 가장 비싼 거짓말이다.
        None => (
            StatusCode::OK,
            Json(json!({ "state": "unknown", "ticket": 0 })),
        ),
    }
}

/// Has this buyer's payment arrived, and has the asset gone out?
async fn api_paid(
    State(state): State<ServerState>,
    Query(q): Query<std::collections::HashMap<String, String>>,
) -> impl IntoResponse {
    let addr = q.get("a").cloned().unwrap_or_default();
    if addr.is_empty() {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "주소 없음" })));
    }
    let known = state.claims.lock().map(|m| m.contains_key(&addr)).unwrap_or(false);
    if !known {
        return (StatusCode::NOT_FOUND, Json(json!({ "error": "모르는 주문" })));
    }

    match crate::shop::incoming_payments(addr.clone(), 1).await {
        Ok(v) => {
            let p = v["payments"].as_array().and_then(|a| a.first()).cloned();
            let sent = state
                .sent
                .lock()
                .map(|s| s.contains(&addr))
                .unwrap_or(false);
            (
                StatusCode::OK,
                Json(json!({
                    "paid": p.is_some(),
                    "confirmations": p.as_ref().and_then(|x| x["confirmations"].as_i64()).unwrap_or(0),
                    "sent": sent,
                })),
            )
        }
        Err(e) => (StatusCode::BAD_GATEWAY, Json(json!({ "error": e }))),
    }
}

/// Everything the owner needs to judge the machine, without a monitor.
///
/// Deliberately one call. A phone on shop wifi checking six endpoints to answer
/// "is my shop alive" is six chances to look broken.
async fn admin_machine(State(st): State<ServerState>, headers: HeaderMap) -> impl IntoResponse {
    if let Err(reason) = admin_authed_reason(&st, &headers, &json!({})) {
        return (StatusCode::UNAUTHORIZED, Json(auth_fail_json(reason)));
    }
    let services = crate::services::services_status().await;
    let net = crate::raven::network_state().await;
    let disk = crate::setup::disk_now();
    let node = crate::recover::node_identity();
    let backup = crate::backup::backup_survey();

    (
        StatusCode::OK,
        Json(json!({
            "node_name": node.get("name").cloned().unwrap_or(json!("")),
            "services": services,
            "network": net,
            "disk": disk,
            "backup": backup,
        })),
    )
}

/// Starts whatever is down, from the owner's phone.
///
/// Never stops anything. A phone in a pocket must not be able to close the shop
/// by accident, and `services.rs` already refuses to touch processes it did not
/// start.
async fn admin_machine_start(State(st): State<ServerState>, headers: HeaderMap) -> impl IntoResponse {
    if let Err(reason) = admin_authed_reason(&st, &headers, &json!({})) {
        return (StatusCode::UNAUTHORIZED, Json(auth_fail_json(reason)));
    }
    match crate::services::open_shop().await {
        Ok(v) => (StatusCode::OK, Json(v)),
        Err(e) => (StatusCode::BAD_GATEWAY, Json(json!({ "error": e }))),
    }
}

/// Makes a backup from the phone.
///
/// The owner of a headless machine has no other way to do this, and a backup
/// nobody can trigger is a backup that does not happen.
async fn admin_backup(State(st): State<ServerState>, headers: HeaderMap) -> impl IntoResponse {
    if let Err(reason) = admin_authed_reason(&st, &headers, &json!({})) {
        return (StatusCode::UNAUTHORIZED, Json(auth_fail_json(reason)));
    }
    // 🔴 PC 지갑이 잠겨 있으면(대기화면·매장용 읽기 전용) 폰에서도 돈·열쇠·백업 일을 하지 않는다(app_lock).
    if crate::app_lock::is_locked() {
        return (StatusCode::LOCKED, Json(json!({ "error": crate::app_lock::REMOTE_LOCKED })));
    }
    match crate::backup::backup_zip(String::new(), String::new(), true).await {
        Ok(v) => (StatusCode::OK, Json(v)),
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))),
    }
}

async fn staff_refund_limits_route(
    State(st): State<ServerState>,
    headers: HeaderMap,
) -> impl IntoResponse {
    if let Err(reason) = authed_for_reason(&st, &headers, &json!({}), "/api/staff/refund/limits") {
        return (StatusCode::UNAUTHORIZED, Json(auth_fail_json(reason)));
    }
    (StatusCode::OK, Json(crate::refund::staff_refund_limits(now_unix()).await))
}

#[derive(serde::Deserialize)]
struct StaffRefundBody {
    order_address: String,
    request_id: String,
    to: String,
    krw: f64,
    reason: String,
    passphrase: Option<String>,
}

/// A refund initiated from the staff screen.
///
/// The passphrase travels only if the wallet is locked and the staff member was
/// given it — which is a shop decision, not ours. Either way the amount limit
/// applies first, so the worst case is bounded before any key is touched.
async fn staff_refund_route(
    State(st): State<ServerState>,
    headers: HeaderMap,
    Json(b): Json<StaffRefundBody>,
) -> impl IntoResponse {
    if let Err(reason) = authed_for_reason(&st, &headers, &json!({}), "/api/staff/refund") {
        return (StatusCode::UNAUTHORIZED, Json(auth_fail_json(reason)));
    }
    // 🔴 PC 지갑이 잠겨 있으면(대기화면·매장용 읽기 전용) 폰에서도 돈·열쇠·백업 일을 하지 않는다(app_lock).
    if crate::app_lock::is_locked() {
        return (StatusCode::LOCKED, Json(json!({ "error": crate::app_lock::REMOTE_LOCKED })));
    }
    match crate::refund::staff_refund_response(b.to, b.krw, b.reason, now_unix(), b.passphrase, b.order_address, b.request_id).await {
        Ok(v) => (StatusCode::OK, Json(v)),
        Err(e) => (StatusCode::BAD_REQUEST, Json(e.body())),
    }
}

/// Public signed-event relay is confined to the real loopback listener peer.
fn trusted_loopback_request(req: &axum::extract::Request, require_origin: bool) -> bool {
    let headers=req.headers();
    if req.uri().scheme().is_some() || req.uri().authority().is_some()
        || !req.extensions().get::<axum::extract::ConnectInfo<std::net::SocketAddr>>().is_some_and(|p|p.0.ip().is_loopback())
        || headers.keys().any(|h|h.as_str().starts_with("x-forwarded-") || matches!(h.as_str(),"forwarded"|"x-real-ip"|"via")) { return false; }
    let Some(host)=headers.get("host").and_then(|h|h.to_str().ok()) else { return false; };
    if headers.get_all("host").iter().count()!=1 || ![format!("localhost:{PORT}"),format!("127.0.0.1:{PORT}"),format!("[::1]:{PORT}")].contains(&host.to_string()) { return false; }
    if require_origin {
        let expected=format!("http://{host}");
        if headers.get_all("origin").iter().count()!=1 || headers.get("origin").and_then(|v|v.to_str().ok())!=Some(expected.as_str())
            || headers.get("sec-fetch-site").is_some_and(|v|v!="same-origin") { return false; }
    }
    true
}
#[derive(Clone)]
struct LocalWalletPublish;

async fn wallet_page(req: axum::extract::Request) -> axum::response::Response {
    if !trusted_loopback_request(&req, false) {
        return (StatusCode::FORBIDDEN, Html("<h1>안전한 지갑 연결이 필요합니다</h1><p>가게 와이파이의 HTTP 주소에는 복구 단어를 넣지 마세요. 폰의 RavenVault 앱이나 <a href=\"https://ravenvault.ex.erci.se/wallet/\" rel=\"noreferrer\">HTTPS RavenVault 지갑</a>을 열고 이 컴퓨터를 연결하세요. 이 컴퓨터에서는 http://127.0.0.1:8790/wallet 을 사용할 수 있습니다.</p>" )).into_response();
    }
    // 12-02 복구 단어를 넣는 화면은 어떤 창 안에도 들어가지 않는다(앱 창의 iframe 포함) — 늘 맨 위 창으로만.
    if req.headers().get("sec-fetch-dest").and_then(|v| v.to_str().ok()).is_some_and(|d| d.eq_ignore_ascii_case("iframe") || d.eq_ignore_ascii_case("frame")) {
        return (StatusCode::FORBIDDEN, Html("<h1>지갑은 창 안에서 열 수 없어요</h1>")).into_response();
    }
    (
        [(header::X_FRAME_OPTIONS, "DENY"), (header::CONTENT_SECURITY_POLICY, "frame-ancestors 'none'")],
        Html(include_str!("../../web/wallet.html")),
    )
        .into_response()
}

/// The wallet's code, served as JavaScript.
///
/// The content type matters: a browser handed `text/plain` refuses to run it,
/// and the page then shows a wallet that renders nothing with no error anyone
/// can see.
async fn wallet_bundle() -> impl IntoResponse {
    (
        StatusCode::OK,
        [(header::CONTENT_TYPE, "application/javascript; charset=utf-8")],
        include_str!("../../web/wallet.bundle.js"),
    )
}

#[derive(serde::Deserialize)]
struct AddrQuery {
    address: String,
}

/// What one address owns. Read-only, and it is somebody else's address.
async fn chain_address_route(
    axum::extract::Query(q): axum::extract::Query<AddrQuery>,
) -> impl IntoResponse {
    if q.address.len() > 35 || q.address.len() < 26 {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "Check the Ravencoin address and retry." })));
    }
    match crate::electrum::chain_address(q.address).await {
        Ok(v) => (StatusCode::OK, Json(v)),
        Err(_) => (StatusCode::BAD_GATEWAY, Json(json!({ "error": "Check the local node or configured public address index, then retry." }))),
    }
}

#[derive(serde::Deserialize)]
struct SendBody {
    hex: String,
}

/// Relays a transaction the customer's browser already signed.
///
/// The node validates before relaying, so a malformed or unfunded transaction
/// is rejected here rather than becoming this shop's problem. Nothing about
/// this endpoint can move the shop's own money — it only forwards bytes that
/// were signed by keys we do not have.
async fn chain_send_route(Json(b): Json<SendBody>) -> impl IntoResponse {
    crate::companion::broadcast_hex(b.hex).await
}

/// Fetches one file from the local IPFS gateway and hands it on.
/// 🔴 `/ipfs/…` 는 **아무 CID 나** 가게 주소(출처)로 내준다. 남이 만든 HTML 이 여기서
///    스크립트를 돌리면 같은 출처의 직원 열쇠(`localStorage` 의 `rv-staff-t`)를 읽을 수
///    있다 — 직원이 그런 링크 하나만 열어도. 그래서 모든 답에 `sandbox`(스크립트·같은
///    출처 없음)와 `nosniff` 를 붙인다. 가게가 만드는 메뉴판·자산 한 장 페이지는 원래
///    스크립트가 없다(upload.rs). 그림·소리·JSON 을 불러 쓰는 손님 화면은 영향이 없다 —
///    CSP 는 문서로 열 때만 걸린다.
fn relay_headers(kind: String) -> [(header::HeaderName, String); 3] {
    [
        (header::CONTENT_TYPE, kind),
        (header::CONTENT_SECURITY_POLICY, "sandbox".to_string()),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff".to_string()),
    ]
}

/// 판매자 게이트웨이 경로 글자: CID 뿌리 + 문서 경로(사이트 SAFE_PATH 와 같은 글자) — `..`·빈 칸·`%`·`?` 없음.
pub(crate) fn arcade_rel_ok(rest: &str) -> bool {
    !rest.is_empty() && rest.len() <= 512 && !rest.contains("..") && !rest.starts_with('/') && !rest.ends_with('/') && !rest.contains("//")
        && rest.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-' | b'/'))
}

/// 바깥에서 온 내 게임·잠긴 파일 요청: 파일창고 API `cat` 을 **offline** 으로(이 컴퓨터에 없는 블록은 받으러 가지 않는다 = Gateway.NoFetch 와 같은 효과).
/// 🔴 5001(API)은 바깥에 열지 않는다 — 여기서 고정 명령(files/stat · cat) 둘만, 고정 모양 경로로 부른다. 쿼리는 버린다.
/// 12-07: 잠긴 곡(무손실 80MB 원본 → 암호문 ~84MB)이 지갑 확인(registerSellerLocations: Range 206 · Content-Range 전체 크기)을 지나도록
///   · `Range: bytes=a-b | a- | -n`(한 구간)이면 206 + Content-Range, 범위 밖이면 416 `bytes */<크기>`.
///   · 답은 **흘려보낸다**(메모리에 모으지 않는다) — 한 번에 들고 있는 것은 조각 하나. 그래서 한 파일 상한을 32MiB → 128MiB 로(동시 4개는 그대로).
///   · 브라우저 지갑(웹)이 읽을 수 있게 `Access-Control-Allow-Origin: *` + `Expose-Headers: Content-Range`(쿠키 없음 · 내용은 공개 게임·암호문).
pub(crate) const ARCADE_GW_MAX: u64 = 128 * 1024 * 1024;

/// Range 머리 → (시작, 끝) 양 끝 포함. None = 머리 없음·모양이 다름(여러 구간 포함) → 통째로. Err = 범위 밖(416).
pub(crate) fn parse_range(h: Option<&str>, size: u64) -> Option<Result<(u64, u64), ()>> {
    let spec = h?.trim().strip_prefix("bytes=")?;
    if spec.contains(',') { return None; }
    let (a, b) = spec.split_once('-')?;
    let num = |x: &str| if x.is_empty() || x.len() > 15 || !x.bytes().all(|c| c.is_ascii_digit()) { None } else { x.parse::<u64>().ok() };
    let r = match (a.trim(), b.trim()) {
        ("", n) => { let n = num(n)?; if n == 0 || size == 0 { Err(()) } else { Ok((size.saturating_sub(n), size - 1)) } }
        (s, "") => { let s = num(s)?; if s >= size { Err(()) } else { Ok((s, size - 1)) } }
        (s, e) => { let (s, e) = (num(s)?, num(e)?); if e < s { return None; } if s >= size { Err(()) } else { Ok((s, e.min(size - 1))) } }
    };
    Some(r)
}

fn gw_headers(status: StatusCode, extra: &[(header::HeaderName, String)]) -> axum::http::response::Builder {
    let mut b = axum::http::Response::builder().status(status);
    for (k, v) in relay_headers("application/octet-stream".to_string()) { b = b.header(k, v); }
    b = b.header(header::ACCEPT_RANGES, "bytes").header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::ACCESS_CONTROL_EXPOSE_HEADERS, "Content-Range, Content-Length, Accept-Ranges");
    for (k, v) in extra { b = b.header(k.clone(), v.clone()); }
    b
}
fn gw_empty(status: StatusCode, extra: &[(header::HeaderName, String)]) -> axum::response::Response {
    gw_headers(status, extra).body(axum::body::Body::empty()).unwrap_or_else(|_| status.into_response())
}

/// 파일 크기(offline). 폴더·없는 것·꺼짐은 None.
async fn arcade_stat_offline(api: &str, rest: &str) -> Option<u64> {
    let client = reqwest::Client::builder().timeout(std::time::Duration::from_secs(10)).redirect(reqwest::redirect::Policy::none()).build().ok()?;
    let v: Value = client.post(format!("{api}/files/stat?arg=/ipfs/{rest}&offline=true")).send().await.ok()?.json().await.ok()?;
    (v["Type"].as_str() == Some("file")).then(|| v["Size"].as_u64()).flatten()
}

async fn arcade_cat_offline(rest: &str, range: Option<&str>) -> axum::response::Response {
    arcade_cat_offline_at(&crate::ports::IPFS_API.get(), rest, range).await
}

pub(crate) async fn arcade_cat_offline_at(api: &str, rest: &str, range: Option<&str>) -> axum::response::Response {
    static SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);
    if !arcade_rel_ok(rest) {
        return gw_empty(StatusCode::BAD_REQUEST, &[]);
    }
    let Ok(permit) = SLOTS.try_acquire() else {
        return gw_empty(StatusCode::SERVICE_UNAVAILABLE, &[]);
    };
    let size = arcade_stat_offline(api, rest).await;
    if size.is_some_and(|n| n > ARCADE_GW_MAX) {
        return gw_empty(StatusCode::PAYLOAD_TOO_LARGE, &[]);
    }
    // 구간: 크기를 알 때만(폴더 안 파일도 files/stat 이 크기를 준다). 모르면 통째로(예전처럼).
    let plan = size.and_then(|n| parse_range(range, n).map(|r| (r, n)));
    let (status, query, extra) = match plan {
        Some((Err(()), n)) => return gw_empty(StatusCode::RANGE_NOT_SATISFIABLE, &[(header::CONTENT_RANGE, format!("bytes */{n}"))]),
        Some((Ok((a, b)), n)) => (StatusCode::PARTIAL_CONTENT, format!("&offset={a}&length={}", b - a + 1),
            vec![(header::CONTENT_RANGE, format!("bytes {a}-{b}/{n}")), (header::CONTENT_LENGTH, (b - a + 1).to_string())]),
        None => (StatusCode::OK, String::new(), size.map(|n| vec![(header::CONTENT_LENGTH, n.to_string())]).unwrap_or_default()),
    };
    let want = extra.iter().find(|(k, _)| k == header::CONTENT_LENGTH).and_then(|(_, v)| v.parse::<u64>().ok());
    let url = format!("{api}/cat?arg=/ipfs/{rest}&offline=true{query}");
    // 큰 파일을 흘려보내니 전체 시간 제한 대신 「연결 5초 · 조각 사이 30초」.
    let client = reqwest::Client::builder().connect_timeout(std::time::Duration::from_secs(5)).read_timeout(std::time::Duration::from_secs(30))
        .redirect(reqwest::redirect::Policy::none()).build().unwrap_or_default();
    let mut r = match client.post(&url).send().await {
        Ok(r) if r.status().is_success() => r,
        // 파일창고가 꺼져 있으면 503(사이트가 「판매자 꺼짐」), 이 컴퓨터에 없으면 404(「이 게임을 내주지 않았어요」).
        Err(_) => return gw_empty(StatusCode::SERVICE_UNAVAILABLE, &[]),
        _ => return gw_empty(StatusCode::NOT_FOUND, &[]),
    };
    // 첫 조각을 먼저 받아 본다 — 바로 깨지면 머리(200/206)를 보내기 전에 502 로 답할 수 있다.
    let first = match r.chunk().await {
        Ok(c) => c,
        Err(_) => return gw_empty(StatusCode::BAD_GATEWAY, &[]),
    };
    let cap = want.unwrap_or(ARCADE_GW_MAX);
    let sent = first.as_ref().map(|c| c.len() as u64).unwrap_or(0);
    if sent > cap {
        return gw_empty(StatusCode::PAYLOAD_TOO_LARGE, &[]);
    }
    // 흘려보내기: (응답, 자리표, 보낸 양). 상한을 넘거나 깨지면 연결을 끊는다(받는 쪽은 짧은 답 → sha256 으로 거른다).
    let head = futures_util::stream::iter(first.map(Ok::<_, std::io::Error>));
    let tail = futures_util::stream::unfold((r, permit, sent), move |(mut r, permit, sent)| async move {
        match r.chunk().await {
            Ok(Some(c)) if sent + c.len() as u64 <= cap => { let n = sent + c.len() as u64; Some((Ok(c), (r, permit, n))) }
            Ok(Some(_)) => Some((Err(std::io::Error::other("too large")), (r, permit, u64::MAX))),
            Ok(None) => None,
            Err(e) => Some((Err(std::io::Error::other(e.to_string())), (r, permit, u64::MAX))),
        }
    });
    use futures_util::StreamExt as _;
    let mut errored = false;
    let body = head.chain(tail).take_while(move |x| { let go = !errored; errored = errored || x.is_err(); futures_util::future::ready(go) });
    gw_headers(status, &extra).body(axum::body::Body::from_stream(body)).unwrap_or_else(|_| StatusCode::BAD_GATEWAY.into_response())
}

/// 바깥에서 온 `/ipfs` 요청이면 파일창고에 「가진 것만」을 건다(남의 CID 대신 받기 = 열린 중계 막기).
pub(crate) fn ipfs_relay_cache_rule(outside: bool) -> Option<&'static str> {
    outside.then_some("only-if-cached")
}

async fn ipfs_relay(
    headers: HeaderMap,
    axum::extract::Path(path): axum::extract::Path<String>,
    axum::extract::RawQuery(q): axum::extract::RawQuery,
) -> axum::response::Response {
    ipfs_relay_inner(headers, path, q).await
}

async fn ipfs_relay_inner(headers: HeaderMap, path: String, q: Option<String>) -> axum::response::Response {
    // 경로에 .. 이 들어오면 게이트웨이 밖을 가리킬 수 있다. CID 는 그런 글자를
    // 쓰지 않으므로 그냥 거절한다.
    if path.contains("..") {
        return (StatusCode::BAD_REQUEST, relay_headers("text/plain".to_string()), Vec::new()).into_response();
    }
    // 11-26 바깥에서 온 내 게임(오락실 판매자 게이트웨이)은 offline 으로만 — 남의 CID 를 대신 받아 주지 않는다.
    if from_outside(&headers) {
        let full = format!("/ipfs/{path}");
        if let Some(rest) = arcade_gateway_path(&full) {
            let range = headers.get(header::RANGE).and_then(|v| v.to_str().ok());
            return arcade_cat_offline(rest, range).await;
        }
    }

    // 🔴 **물음표 뒤를 버리고 있었다.** 그래서 `?format=raw`(블록 그대로
    //    달라는 요청)가 게이트웨이에 안 갔고, 서버가 **받은 바이트가 진짜인지
    //    확인할 방법**이 없었다. 확인을 못 하면 아무 데서나 받아 오는 설계가
    //    통째로 못 쓰게 된다 — 가짜를 걸러낼 수가 없으므로.
    //
    //    거를 것은 거른다: `..` 은 위에서 막고, 물음표 뒤는 게이트웨이가
    //    아는 것만 통과시킨다.
    let allowed = q
        .as_deref()
        .filter(|v| {
            v.split('&').all(|kv| {
                matches!(
                    kv.split('=').next().unwrap_or(""),
                    "format" | "filename" | "download" | "dag-scope" | "car-scope"
                )
            })
        })
        .map(|v| format!("?{v}"))
        .unwrap_or_default();
    let url = format!("{}/ipfs/{path}{allowed}", crate::ports::IPFS_GW);
    let client = reqwest::Client::builder()
        // 사진 한 장에 손님을 오래 세워 두지 않는다.
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .unwrap_or_default();

    // 11-07 감사: 인증 없는 자리라 큰 CID 를 동시에 여럿 부르면 메모리가 바닥난다 → 동시 4개·한 번 32MiB 까지만.
    const IPFS_RELAY_MAX: usize = 32 * 1024 * 1024;
    static IPFS_RELAY_SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);
    let Ok(_permit) = IPFS_RELAY_SLOTS.try_acquire() else {
        return (StatusCode::SERVICE_UNAVAILABLE, relay_headers("text/plain".to_string()), Vec::new()).into_response();
    };
    // 11-26 바깥 손님은 **이 컴퓨터에 이미 있는 것만** — 파일창고가 남의 CID 를 대신 받아 오지 않게(Kubo: only-if-cached → 없으면 412 → 404).
    //   가게 안(같은 와이파이)·이 컴퓨터 화면은 예전처럼 받아 온다. 내 가게 사진·내 게임은 이 컴퓨터에 있으니 바깥 손님도 그대로 본다.
    let mut req = client.get(&url);
    if let Some(cc) = ipfs_relay_cache_rule(from_outside(&headers)) {
        req = req.header(reqwest::header::CACHE_CONTROL, cc);
    }
    match req.send().await {
        Ok(mut r) if r.status().is_success() => {
            let kind = r
                .headers()
                .get(reqwest::header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok())
                .unwrap_or("application/octet-stream")
                .to_string();
            if r.content_length().is_some_and(|n| n as usize > IPFS_RELAY_MAX) {
                return (StatusCode::PAYLOAD_TOO_LARGE, relay_headers("text/plain".to_string()), Vec::new()).into_response();
            }
            let mut body: Vec<u8> = Vec::new();
            loop {
                match r.chunk().await {
                    Ok(Some(c)) => {
                        if body.len() + c.len() > IPFS_RELAY_MAX {
                            return (StatusCode::PAYLOAD_TOO_LARGE, relay_headers("text/plain".to_string()), Vec::new()).into_response();
                        }
                        body.extend_from_slice(&c);
                    }
                    Ok(None) => break,
                    Err(_) => return (StatusCode::BAD_GATEWAY, relay_headers("text/plain".to_string()), Vec::new()).into_response(),
                }
            }
            (StatusCode::OK, relay_headers(kind), body).into_response()
        }
        _ => (
            StatusCode::NOT_FOUND,
            relay_headers("text/plain".to_string()),
            Vec::new(),
        )
            .into_response(),
    }
}

async fn shops_page() -> Html<&'static str> {
    Html(include_str!("../../web/shops.html"))
}

/// Every shop on the chain, for a phone that has no node of its own.
///
/// This is the part that makes the whole thing a platform rather than a set of
/// isolated shops: a customer who scanned one shop's QR can see every other
/// shop, because this node already holds the entire chain and is willing to
/// answer.
///
/// Cached for a minute. Without it, one customer pulling to refresh makes the
/// node walk its asset database on every gesture — and on the low-spec PC this
/// app is meant to run on, that is the whole machine.
async fn api_shops(State(state): State<ServerState>) -> impl IntoResponse {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);

    if let Ok(cache) = state.shops_cache.lock() {
        if let Some((at, ref value)) = *cache {
            if now - at < 60 {
                return (StatusCode::OK, Json(value.clone()));
            }
        }
    }

    // 🔴 `list_shops` 가 아니라 `shop_profiles` 다. 앞의 것은 자산 이름과 CID
    // 만 준다 — 장터는 그것으로 아무것도 못 그린다. 가게 이름·돈 받을 주소·
    // 지금 주문받는 곳은 전부 IPFS 프로필 안에 있다.
    match crate::shop::shop_profiles(200, 0).await {
        Ok(v) => {
            if let Ok(mut cache) = state.shops_cache.lock() {
                *cache = Some((now, v.clone()));
            }
            (StatusCode::OK, Json(v))
        }
        Err(e) => (StatusCode::BAD_GATEWAY, Json(json!({ "error": e }))),
    }
}

/// Map-app links for one destination.
///
/// Built here rather than in the page so the URL formats live in one place —
/// TMAP takes x as longitude and y as latitude, and that kind of detail should
/// not be duplicated into JavaScript where it will be got wrong once.
async fn api_directions(
    Query(q): Query<std::collections::HashMap<String, String>>,
) -> impl IntoResponse {
    let lat = q.get("lat").and_then(|v| v.parse::<f64>().ok()).unwrap_or(0.0);
    let lon = q.get("lon").and_then(|v| v.parse::<f64>().ok()).unwrap_or(0.0);
    let label = q.get("label").cloned().unwrap_or_default();
    if lat == 0.0 && lon == 0.0 {
        return (StatusCode::BAD_REQUEST, Json(json!([])));
    }
    (StatusCode::OK, Json(crate::place::directions_links(lat, lon, label)))
}

/// 이 가게가 붙인 공지. 손님 폰이 주문 화면에서 부른다.
///
/// 🔴 공지는 온체인으로 잘 만들어져 있었는데 **손님이 볼 길이 없었다.**
/// 사장은 보냈다고 여기고 손님은 온 적이 없다 — 그런 기능은 없는 것보다
/// 나쁘다. "오늘 재료 떨어졌습니다" 를 못 보면 손님은 헛걸음한다.
async fn api_notices(State(state): State<ServerState>) -> impl IntoResponse {
    let asset = state
        .shop
        .lock()
        .ok()
        .and_then(|s| s.get("asset").and_then(Value::as_str).map(str::to_string))
        .unwrap_or_default();
    match crate::msg::shop_notices(asset).await {
        Ok(v) => (StatusCode::OK, Json(v)),
        // 공지를 못 읽는 것이 주문을 막을 이유는 없다. 빈 목록으로 답한다.
        Err(_) => (StatusCode::OK, Json(json!({ "notices": [] }))),
    }
}

/// 자산 하나에 딸린 것. 지갑이 "내 회원권" 을 열어 볼 때 부른다.
///
/// 🔴 손님 폰도 부르는 경로다. `getassetdata` 는 체인에 이미 공개된 값만
/// 주므로 숨길 것이 없지만, **이름을 그대로 넘기지 않는다** — 레이븐 자산
/// 이름은 대문자·숫자·`._/` 뿐이고, 그 밖의 글자가 RPC 로 들어가면 안 된다.


/// 손님 폰이 "이게 그림이냐 음악이냐" 를 묻는 자리.
///
/// 🔴 파일 이름으로 짐작하지 않는다 — **CID 에는 이름이 없다.** 게이트웨이에
/// HEAD 한 번 보내 실제 Content-Type 을 보는 것이 유일하게 맞는 방법이다.
///
/// 여태 판매 페이지는 무엇이든 `<img>` 로 그렸다. 그림은 보였지만 음악은
/// **깨진 그림 아이콘 하나**였고, 사는 사람은 들어보지도 못하고 사야 했다.
///
/// 답은 `image | audio | video | other` 한 낱말뿐이다. 손님 폰도 부르는
/// 경로라 안쪽 사정을 더 얹지 않는다.
/// 지갑이 「내가 올린 것」을 채우려고 부르는 자리.
///
/// 개인키는 오지 않는다 — 공개키만 온다. 누가 썼는지는 원래 릴레이에 공개된 값이다.
#[derive(serde::Deserialize)]
struct QueryBody {
    filter: QueryFilter,
}

#[derive(serde::Deserialize)]
struct QueryFilter {
    #[serde(default)]
    kinds: Vec<i64>,
    #[serde(default)]
    authors: Vec<String>,
    /// 받는 이 태그. 1:1 문의는 이것으로만 찾을 수 있다.
    #[serde(default, rename = "#p")]
    to_me: Vec<String>,
}

async fn api_nostr_query(Json(body): Json<QueryBody>) -> impl IntoResponse {
    match crate::nostrpub::nostr_query(body.filter.kinds, body.filter.authors, body.filter.to_me).await {
        Ok(v) => (StatusCode::OK, Json(v)),
        Err(e) => (StatusCode::BAD_GATEWAY, Json(json!({ "error": e }))),
    }
}

async fn api_ipfs_kind(
    Query(q): Query<std::collections::HashMap<String, String>>,
) -> impl IntoResponse {
    let cid = q.get("cid").cloned().unwrap_or_default();
    // CID 는 영숫자다. 딴 글자가 섞이면 우리 게이트웨이 주소를 벗어나는
    // 요청이 될 수 있다.
    if cid.is_empty() || cid.len() > 80 || !cid.chars().all(|c| c.is_ascii_alphanumeric()) {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "cid 없음" })));
    }
    let kind = match crate::ipfs::content_kind(cid).await {
        Ok(v) => {
            if v["is_audio"].as_bool() == Some(true) {
                "audio"
            } else if v["is_video"].as_bool() == Some(true) {
                "video"
            } else if v["is_image"].as_bool() == Some(true) {
                "image"
            } else if v["is_pdf"].as_bool() == Some(true) {
                // 책. 새 창에서 연다 — 이 페이지 안에 띄우면 12단어와 같은
                // 창을 쓰게 되고, PDF 뷰어는 남의 파일을 실행하는 자리다.
                "book"
            } else if v["mime"].as_str() == Some("text/html")
                && v["is_dir"].as_bool() != Some(true)
            {
                // 게임·읽을거리. 🔴 이건 **남이 만든 스크립트**다.
                // 화면 쪽에서 반드시 `sandbox` 안에 가둬야 한다.
                "web"
            } else {
                "other"
            }
        }
        // IPFS 가 안 돌아도 판매는 계속돼야 한다. 미리보기는 덤이다.
        Err(_) => "image",
    };
    (StatusCode::OK, Json(json!({ "kind": kind })))
}

/// One shop's published profile, read from IPFS by this node.
async fn api_shop_profile(
    Query(q): Query<std::collections::HashMap<String, String>>,
) -> impl IntoResponse {
    let cid = q.get("cid").cloned().unwrap_or_default();
    if cid.is_empty() || cid.len() > 80 {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "cid 없음" })));
    }
    match crate::ipfs::content_kind(cid).await {
        Ok(v) => (StatusCode::OK, Json(v)),
        Err(e) => (StatusCode::BAD_GATEWAY, Json(json!({ "error": e }))),
    }
}

async fn api_shop(State(state): State<ServerState>) -> impl IntoResponse {
    let shop = state.shop.lock().map(|s| s.clone()).unwrap_or(json!({}));
    let ai_on = state.ai.lock().map(|a| !a.is_empty()).unwrap_or(false);
    // 영업시간 **그리고** 노드가 받을 수 있는 상태. 둘 중 하나라도 아니면
    // 닫힌 것이다 — 받아 놓고 확인 못 하는 것이 제일 나쁘다.
    let open_state = {
        let mut o = crate::shop::open_at(&shop, now_unix(), local_tz_offset_min());
        let (ready, why) = node_can_take_orders().await;
        if !ready {
            o["open"] = json!(false);
            o["say"] = json!(why);
        }
        o
    };

    // 🔴 **값 없는 품목은 손님에게 안 보낸다.** 값이 없으면 `price_of` 가 0 으로
    // 세고, 다른 것과 같이 담으면 그것만 공짜로 나간다. 1사토시보다 작은
    // 값도 체인에서 0 이 되어 마찬가지다.
    let mut shown = shop.clone();
    if let Some(m) = shop.get("menu") {
        shown["menu"] = crate::shop::sellable(m);
    }

    Json(json!({
        "shop": shown,
        "ai": ai_on,
        // 「이야기로 묻기」 — 가게 간판 열쇠와의 1:1 쪽지(데스크탑 「손님 쪽지」로 온다). 조각(#)이라 어느 가게에 묻는지 서버 기록에 안 남는다.
        // 바뀌지 않는 가게 링크. 임시 주소가 바뀌면 손님 브라우저의 「내 주문」이 안 보이므로 주문 링크를 이것으로 만든다.
        "home": crate::map::public_home(),
        "talk": crate::shopkey::key_on_disk().and_then(|mut sk| {
            let pk = crate::shopkey::pubkey_of(&sk).ok();
            crate::words::wipe_bytes(&mut sk);
            pk
        }).map(|pk| format!("https://ravenvault.ex.erci.se/wallet/#ask={pk}")),
        // 지금 몇 개 남았나. 수량을 안 적은 품목은 null(무제한)로 온다 —
        // 0 으로 보내면 화면이 전부 품절로 그린다.
        // 사장이 고른 색. 손님 화면이 :root 에 얹는다 — CSS 파일을 바꾸지
        // 않으므로 다음 판올림에도 살아남는다.
        "theme": crate::shop::theme_read(),
        "left": crate::stock::stock_left(
            crate::groupbuy::customer_menu(&shop.get("menu").cloned().unwrap_or(json!([])), None, today_local(), now_unix()),
            now_unix(),
        ),
        // 공동구매마다 **결제한 수량**만(누가 샀는지는 없다). 손님 화면의 「몇 개 더 모이면」이 이것을 쓴다.
        "joined": crate::groupbuy::joined(&shop.get("menu").cloned().unwrap_or(json!([]))),
        // 영업 여부는 **가게 시계**로 판정한다. 손님 폰의 시간대를 쓰면,
        // 여행 온 손님 폰에만 이 가게가 닫혀 보인다.
        "open": open_state,
    }))
}

/// This machine's offset from UTC, in minutes.
///
/// Read from the OS every time rather than stored, because a shop that moves —
/// or a laptop that travels — should not have to remember to change a setting
/// for its opening hours to keep meaning what they say.
pub(crate) fn local_tz_offset_min() -> i64 {
    // 🔴 윈도우에는 `date +%z` 가 없다(`date` 는 cmd 내장 명령이고 형식도 다르다).
    //    예전엔 실패해서 늘 UTC(0) 로 떨어졌다 — 한국 가게면 영업시간이 9시간
    //    어긋난다. 윈도우는 OS 에 직접 묻는다(창 없음·프로세스 없음).
    #[cfg(target_os = "windows")]
    {
        windows_tz_offset_min().unwrap_or(0)
    }
    #[cfg(not(target_os = "windows"))]
    {
        // 표준 라이브러리에는 시간대가 없다. `date` 는 어느 유닉스에나 있고,
        // 실패하면 UTC 로 떨어진다 — 그때는 시간표가 어긋날 뿐 화면은 산다.
        std::process::Command::new("date")
            .arg("+%z")
            .output()
            .ok()
            .and_then(|o| String::from_utf8(o.stdout).ok())
            .and_then(|s| {
                let s = s.trim();
                let sign = if s.starts_with('-') { -1 } else { 1 };
                let d = s.trim_start_matches(['+', '-']);
                if d.len() < 4 {
                    return None;
                }
                let h: i64 = d[..2].parse().ok()?;
                let m: i64 = d[2..4].parse().ok()?;
                Some(sign * (h * 60 + m))
            })
            .unwrap_or(0)
    }
}

/// 윈도우: 지금 이 컴퓨터의 UTC 와의 차이(분). `date +%z` 와 같은 부호(동쪽 +).
///
/// `GetTimeZoneInformation` 의 Bias 는 「UTC = 현지 + Bias」라 부호가 반대다.
/// 서머타임 중이면 DaylightBias, 아니면 StandardBias 를 더한다.
#[cfg(target_os = "windows")]
fn windows_tz_offset_min() -> Option<i64> {
    use windows_sys::Win32::System::Time::{GetTimeZoneInformation, TIME_ZONE_INFORMATION};
    const TIME_ZONE_ID_INVALID: u32 = 0xFFFF_FFFF;
    const TIME_ZONE_ID_STANDARD: u32 = 1;
    const TIME_ZONE_ID_DAYLIGHT: u32 = 2;
    let mut tz = TIME_ZONE_INFORMATION::default();
    let id = unsafe { GetTimeZoneInformation(&mut tz) };
    let extra = match id {
        TIME_ZONE_ID_INVALID => return None,
        TIME_ZONE_ID_DAYLIGHT => tz.DaylightBias,
        TIME_ZONE_ID_STANDARD => tz.StandardBias,
        _ => 0,
    };
    Some(-(i64::from(tz.Bias) + i64::from(extra)))
}

#[derive(serde::Deserialize)]
struct AskBody {
    question: String,
}

/// Customer asks a question; the shop's own AI key answers from the shop's own
/// published information.
///
/// Rate-limited by nothing yet, which is a real gap: the shop pays per call.
/// Left visible rather than hidden behind a silent cap so it is fixed rather
/// than forgotten.
/// 라비가 깨어 있는지. **폰이 누르기 전에** 알 수 있어야 한다.
///
/// 이게 없으면 폰은 눌러 봐야 안다. 손님이 눌러서 "이 가게는 자동 응대를 켜지
/// 않았습니다" 를 받는 것은 안내가 아니라 실패다 — 손님이 할 수 있는 게 없다.
///
/// 🔴 **어느 회사 키인지, 키 자체는 절대 내보내지 않는다.** 여기 답은 예/아니오
/// 하나뿐이다. 손님 폰도 부를 수 있는 경로라, 무엇이든 더 얹으면 그게 새는 것이다.
/// 사장·직원이 자기 폰에서 라비에게 묻는 자리.
///
/// 🔴 `/api/ask` 와 무엇이 다른가 — **답하는 자세가 다르다.**
/// 손님용은 가게를 대신해 응대하고, 우리 이야기를 하지 않는다. 사장용은 사장
/// 편에 서서 이 프로그램의 기능까지 같이 본다(`knowledge::owner_brief`).
/// 두 자세가 섞이면 손님 화면에 우리 광고가 새거나, 사장이 물었는데 "저는 이
/// 가게 직원입니다" 라고 답한다.
///
/// 🔴 이 경로는 `customer_path` 에 **넣지 않았다.** 바깥에서 들어온 요청은
/// 관리자 잠금에 걸린다 — 남의 가게 노드에 대고 사장 자세로 물을 수 없다.
///
/// 열쇠는 **노드에만** 있다. 폰은 묻기만 하고, 답은 가게 컴퓨터가 만든다.
/// 폰에 키를 넣지 않는 이유는 `web/ravi.js` 첫 주석에 적어 뒀다.
async fn api_owner_ask(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Json(body): Json<AskBody>,
) -> impl IntoResponse {
    // 사장 열쇠와 하루 예산을 쓰는 질문이다. 사장·직원 폰(토큰)만 묻는다.
    if !authed_for(&state, &headers, &json!({}), "/api/owner-ask") {
        return (StatusCode::UNAUTHORIZED, Json(json!({ "error": "사장이나 직원 화면에서만 물을 수 있어요." })));
    }
    let provider = state.ai.lock().map(|a| a.clone()).unwrap_or_default();
    if provider.is_empty() {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({
                "error": "라비가 아직 자고 있어요. 가게 컴퓨터의 RavenVault Desktop → 설정 → AI 에서 한 번만 넣어 주세요."
            })),
        );
    }
    if body.question.chars().count() > 500 {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "질문이 너무 깁니다." })));
    }
    let permit = match state.ask_budget.begin(crate::ai_budget::Lane::Owner) {
        Ok(p) => p,
        Err(e) => return (ai_error_status(&e), Json(json!({ "error": e }))),
    };

    let shop = state.shop.lock().map(|s| s.clone()).unwrap_or(json!({}));
    match crate::ai::ai_ask_owner_limited(provider, body.question, Some(json!({ "shop": shop })), || permit.charge()).await {
        Ok(v) => (
            StatusCode::OK,
            Json(json!({
                "answer": v.get("text").and_then(Value::as_str).unwrap_or_default(),
                "left": permit.left(),
            })),
        ),
        Err(e) => (ai_error_status(&e), Json(json!({ "error": e }))),
    }
}

async fn api_ai_status(State(state): State<ServerState>) -> impl IntoResponse {
    let awake = state.ai.lock().map(|a| !a.is_empty()).unwrap_or(false);
    Json(json!({ "awake": awake }))
}

/// 폰에 그리는 라비. 사장 폰·직원 폰·손님 폰이 같은 파일을 쓴다.
async fn api_ravi_js() -> impl IntoResponse {
    (
        [(axum::http::header::CONTENT_TYPE, "application/javascript; charset=utf-8")],
        include_str!("../../web/ravi.js"),
    )
}

/// 「?」를 눌러 보는 설명. 손님 폰·사장 폰이 같은 파일을 쓴다.
///
/// 🔴 파일을 `web/` 에 두는 것과 **길을 내는 것은 다른 일이다.** 이 저장소는
///    「만들어 놓고 안 부른다」로 오늘만 여러 번 걸렸다. 길·목록·손잡이
///    세 군데를 같이 고쳐야 실제로 내려간다.
/// 이 컴퓨터가 들고 있는 자산 파일 목록. **다른 노드가 도우려고 물어본다.**
///
/// 🔴 숨길 것이 없다 — 자산 이름도 IPFS 주소도 이미 체인에 공개돼 있다.
///    없던 것은 「한 번에 받는 길」뿐이었고, 그게 없어서 서로 못 도왔다.
async fn api_pins() -> impl IntoResponse {
    Json(crate::peers::my_cids().await)
}

async fn api_help_js() -> impl IntoResponse {
    (
        [(axum::http::header::CONTENT_TYPE, "application/javascript; charset=utf-8")],
        include_str!("../../web/help.js"),
    )
}

/// 🔴 **손님 화면 둘이 `/report.js` 를 부르는데 노드엔 그 길이 없었다.**
///    파일도 없고 길도 없어 `<script>` 가 404 였다 — 가게 와이파이로 연
///    손님에게는 「문제 알리기」가 **통째로 없었다.** 우리 서버로 열면
///    나오니 우리 눈에는 멀쩡했다. 늘 같은 병이다.
/// 🔴 **가게 목록 화면이 노드에서 통째로 안 돌았다.**
///    `shops.html` 이 이 셋을 부르는데 길이 하나도 없었다 — 알맹이가 든
///    `shops.bundle.js` 까지. 우리 서버로 열면 되니 안 보였다.
async fn api_shops_bundle() -> impl IntoResponse {
    (
        StatusCode::OK,
        [("content-type", "application/javascript; charset=utf-8")],
        include_str!("../../web/shops.bundle.js"),
    )
}

/// 아래 탭. 손이 떨리는 손님을 위해 **밀어서도** 옮기게 하는 자리다.
async fn api_tabs_js() -> impl IntoResponse {
    (
        StatusCode::OK,
        [("content-type", "application/javascript; charset=utf-8")],
        include_str!("../../web/tabs.js"),
    )
}

/// 지갑 화면이 켜질 때 하는 세 가지 — 도움말 표·번역·앱 설치 등록.
///
/// 🔴 원래는 `wallet.html` 안의 인라인 스크립트였다. 그 화면의 CSP 는
///    `script-src 'self'` 라서(12단어가 든 화면이니 맞다) **셋 다 안 돌고 있었다.**
///    오류는 콘솔에만 남아 화면은 멀쩡해 보였다 — 「?」 설명이 안 뜨고,
///    안드로이드에서 「앱으로 설치」가 안 떴다. 번역은 `i18n.js` 가 스스로
///    부르고 있어서 살아 있었다(실측 2026-09-06).
async fn api_wallet_boot_js() -> impl IntoResponse {
    (
        StatusCode::OK,
        [("content-type", "application/javascript; charset=utf-8")],
        include_str!("../../web/wallet-boot.js"),
    )
}

/// 탭·홈 화면에 뜨는 아이콘 한 벌.
///
/// 🔴 사람은 **탭의 그림으로** 우리 화면을 찾는다. 여태 화면마다 다른 것을
///    부르고 있었고(마스코트 그림 / png / 없음), 노드에는 길이 아예 없어서
///    계산대에서는 기본 지구본이 떴다. 화면과 같이 바이너리에 굽는다.
async fn api_icon_svg() -> impl IntoResponse {
    (
        StatusCode::OK,
        [("content-type", "image/svg+xml; charset=utf-8")],
        include_str!("../../web/icon.svg"),
    )
}

async fn api_icon_32() -> impl IntoResponse {
    (
        StatusCode::OK,
        [("content-type", "image/png")],
        include_bytes!("../../web/favicon-32.png").as_slice(),
    )
}

async fn api_icon_192() -> impl IntoResponse {
    (
        StatusCode::OK,
        [("content-type", "image/png")],
        include_bytes!("../../web/icon-192.png").as_slice(),
    )
}

/// 손님이 폰 홈에 얹을 때 쓰는 표.
async fn api_manifest() -> impl IntoResponse {
    (
        StatusCode::OK,
        [("content-type", "application/manifest+json; charset=utf-8")],
        include_str!("../../web/manifest.json"),
    )
}

async fn api_report_js() -> impl IntoResponse {
    (
        StatusCode::OK,
        [("content-type", "application/javascript; charset=utf-8")],
        include_str!("../../web/report.js"),
    )
}

/// 손님 폰이 보낸 신고를 받아 **노드가 대신** 바깥으로 보낸다.
/// 손님 화면의 `connect-src 'self'` 를 안 열고도 신고가 나가는 길이다.
async fn api_bug_reports(axum::Json(body): axum::Json<serde_json::Value>) -> impl IntoResponse {
    // 적은 글이 없으면 받지 않는다 — 빈 신고는 상자만 채운다.
    let desc = body
        .get("description")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    if desc.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            [("content-type", "application/json")],
            r#"{"ok":false,"why":"무엇이 잘못됐는지 한 줄만 적어 주세요."}"#.to_string(),
        );
    }
    // 바깥에서도 열린 길이다. 못 보낸 신고는 파일에 쌓이므로 크기를 자른다.
    if desc.chars().count() > 2000 || body.to_string().len() > 64_000 {
        return (
            StatusCode::PAYLOAD_TOO_LARGE,
            [("content-type", "application/json")],
            r#"{"ok":false,"why":"신고가 너무 깁니다. 짧게 줄여 주세요."}"#.to_string(),
        );
    }
    // 못 보내도 손님에게는 성공이라 말한다 — 노드가 쌓아 뒀다가 다시 보낸다.
    // 손님이 다시 적게 만드는 것은 신고를 잃는 것보다 나쁘다.
    let sent = crate::report::relay_from_customer(body).await;
    (
        StatusCode::OK,
        [("content-type", "application/json")],
        format!(r#"{{"ok":true,"sent":{sent}}}"#),
    )
}

async fn api_ask(State(state): State<ServerState>, Json(body): Json<AskBody>) -> impl IntoResponse {
    let provider = state.ai.lock().map(|a| a.clone()).unwrap_or_default();
    if provider.is_empty() {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({ "error": "이 가게는 자동 응대를 켜지 않았습니다." })),
        );
    }
    if body.question.chars().count() > 500 {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "질문이 너무 깁니다." })),
        );
    }

    // 예산을 먼저 깎는다. 호출 뒤에 깎으면 실패한 호출이 공짜가 되어
    // 재시도만으로 한도를 넘길 수 있다.
    let permit = match state.ask_budget.begin(crate::ai_budget::Lane::Customer) {
        Ok(p) => p,
        Err(e) => return (ai_error_status(&e), Json(json!({ "error": e }))),
    };
    let shop = state.shop.lock().map(|s| s.clone()).unwrap_or(json!({}));
    // 한 곳이 할당량을 넘겼다고 손님이 가게 안에서 오류 화면을 볼 이유는
    // 없다. 키가 있는 다른 곳으로 넘어간다 — 싸고 빠른 것부터.
    match crate::ai::ai_answer_any_limited(provider, body.question, shop, || permit.charge()).await {
        Ok(v) => (
            StatusCode::OK,
            Json(json!({
                "answer": v.get("text").and_then(Value::as_str).unwrap_or_default(),
                "left": permit.left(),
            })),
        ),
        Err(e) => (ai_error_status(&e), Json(json!({ "error": e }))),
    }
}

#[derive(serde::Deserialize)]
struct OrderBody {
    items: Value,
    total: f64,
    /// 손님이 고른 시각(유닉스 초). 예약을 받는 가게에서만 온다.
    ///
    /// 없으면 예약이 아니다 — 커피는 자리를 안 잡는다.
    #[serde(default)]
    at: Option<i64>,
    currency: String,
    note: Option<String>,
    /// 몇 번 테이블에서 온 주문인가. 손님 QR 이 `?table=3` 을 달고 있으면
    /// 화면이 그대로 실어 보낸다.
    ///
    /// 이게 없으면 직원은 "아메리카노 나왔습니다" 를 외치고 손님이 일어나
    /// 받으러 와야 한다. 자리로 가져다주는 가게에서는 그게 안 된다.
    table: Option<String>,
    /// 공동구매 대기 신청으로 결제 차례를 받아 온 손님이면 그 번호와 열쇠(`groupbuy.rs`).
    #[serde(default)]
    wait: Option<WaitRef>,
    /// 택배 받는 곳(`order_desk.rs`). 가게에서 받으면 없다. 이 컴퓨터 밖으로 안 나간다.
    #[serde(default)]
    ship_to: Option<Value>,
}

#[derive(serde::Deserialize, Clone)]
struct WaitRef {
    id: i64,
    key: String,
}

/// Creates an order: its own address, and a price frozen at this moment.
///
/// A fresh address per order is what makes payments identifiable. Two customers
/// ordering the same coffee produce identical amounts, so amount cannot be the
/// key — a shop matching on price hands one of them the wrong bag.
///
/// This is the one customer route that touches the wallet, and it touches only
/// `getnewaddress`. Deriving a receiving address cannot spend anything.
async fn api_order(State(state): State<ServerState>, Json(body): Json<OrderBody>) -> impl IntoResponse {
    make_order(state, body).await
}

/// 가게 대화로 온 참여(`shop_chat.rs`)도 **같은 함수**로 주문을 만든다 — 값·남은 수·마감·영업 시간 판단이 한 곳이다.
pub(crate) async fn chat_order(state: &ServerState, item: &str, qty: i64, total: f64, ship_to: Option<Value>) -> (u16, Value) {
    let body = OrderBody { items: json!([{ "name": item, "qty": qty }]), total, at: None, currency: crate::shop::currency(), note: None, table: None, wait: None, ship_to };
    let (code, Json(v)) = make_order(state.clone(), body).await;
    (code.as_u16(), v)
}

async fn make_order(state: ServerState, mut body: OrderBody) -> (StatusCode, Json<Value>) {
    // 🔴 **개수를 먼저 바로잡는다.** 안 그러면 값을 세는 쪽과 물건을 내주는
    // 쪽이 같은 숫자를 다르게 읽는다 — 실제로 그랬다:
    //
    //   가격(`price_of`)   : `as_f64`, 0 이하면 그 줄을 건너뛴다 → 0원
    //   이용권(`ticket.rs`): `as_i64`, 실패하면 1, `max(1)` → 항상 한 장
    //
    // 그래서 `{"name":"하루권","qty":0}` 은 **0원에 표 한 장**이었고,
    // `{"name":"1년권","qty":0.0125}` 는 80만원짜리를 1만원에 사는 길이었다.
    // 소수는 `as_i64` 가 실패해서 그대로 한 장이 나온다.
    //
    // 각자 조심하게 두면 새 소비처가 생길 때마다 같은 구멍이 다시 난다.
    // **들어오는 문 하나에서** 양의 정수로 만든다. 커피 2.5잔도 뜻이 없다.
    if let Some(list) = body.items.as_array_mut() {
        for it in list.iter_mut() {
            let q = it.get("qty").and_then(Value::as_f64).unwrap_or(0.0);
            let whole = if q.is_finite() && q >= 1.0 {
                // 100개 넘게 담는 카운터는 없다. 넘치는 값은 실수거나 장난이다.
                (q.floor() as i64).min(999)
            } else {
                0
            };
            it["qty"] = json!(whole);
        }
        // 0개짜리 줄은 아예 없앤다. 남겨 두면 장부·영수증에 「0개」가 찍힌다.
        list.retain(|it| it.get("qty").and_then(Value::as_i64).unwrap_or(0) > 0);
    }
    // 🔴 메뉴에 없는 품목은 여기서 버린다. 손님이 보낸 임의의 글이 장부·화면·AI 도우미로 들어가는 문이었다.
    {
        let menu = state
            .shop
            .lock()
            .map(|sh| sh.get("menu").cloned().unwrap_or(json!([])))
            .unwrap_or(json!([]));
        body.items = crate::shop::only_menu_items(&menu, &body.items);
    }
    if body.items.as_array().map(|a| a.is_empty()).unwrap_or(true) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "주문할 것을 골라 주세요." })),
        );
    }

    // 🔴 손님이 보낸 `total` 을 그대로 믿고 있었다. 메뉴에 10잔을 담고
    // `total: 1` 을 보내면 1원짜리 주소가 나오고, 1원만 넣어도 결제로 올라갔다.
    // **값은 손님이 정하는 것이 아니라 가게 메뉴가 정한다.**
    //
    // 메뉴에 없는 품목은 값이 0 이라 합계에 안 들어간다 — 지어낸 품목으로
    // 총액을 부풀릴 수 없고, 실제로 못 주는 것을 팔 수도 없다.
    {
        let menu = state
            .shop
            .lock()
            .map(|sh| sh.get("menu").cloned().unwrap_or(json!([])))
            .unwrap_or(json!([]));
        let real = crate::shop::price_of(&menu, &body.items);
        // 1원 오차는 반올림이다. 그 이상 어긋나면 우리가 아는 값으로 간다.
        if (real - body.total).abs() > 1.0 {
            body.total = real;
        }
    }

    if body.total <= 0.0 {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "금액이 올바르지 않습니다." })),
        );
    }

    // 🔴 속도 제한이 먼저다. 주소를 만든 다음에 세면 이미 만들어진 뒤다.
    {
        let mut t = match state.order_times.lock() {
            Ok(t) => t,
            Err(_) => return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "잠금 실패" }))),
        };
        let now = now_unix();
        t.retain(|x| now - x < 86_400);
        let last_min = t.iter().filter(|x| now - **x < 60).count();
        if last_min >= ORDERS_PER_MIN || t.len() >= ORDERS_PER_DAY {
            return (
                StatusCode::TOO_MANY_REQUESTS,
                Json(json!({
                    "error": "주문이 너무 몰렸습니다. 잠시 뒤에 다시 눌러 주세요.",
                    "busy": true,
                })),
            );
        }
        t.push(now);
    }

    // 닫힌 가게는 주문을 받지 않는다. 화면에서 버튼만 감추면, 먼저 열어 둔
    // 탭이나 새로고침하지 않은 폰에서 그대로 주문이 들어온다 — 아무도 만들지
    // 않을 커피값이 결제되고, 그건 환불로만 끝나고 환불은 되돌릴 수 없다.
    {
        let shop = state.shop.lock().map(|s| s.clone()).unwrap_or(json!({}));
        let st = crate::shop::open_at(&shop, now_unix(), local_tz_offset_min());
        if !st["open"].as_bool().unwrap_or(true) {
            let say = st["say"].as_str().unwrap_or("");
            return (
                StatusCode::CONFLICT,
                Json(json!({
                    "error": if say.is_empty() {
                        "지금은 주문을 받지 않습니다.".to_string()
                    } else {
                        format!("지금은 주문을 받지 않습니다. {say}")
                    },
                    "closed": true,
                })),
            );
        }
    }

    // 택배로 받을 주문이면 받는 곳부터 본다 — 돈을 낸 뒤에 부칠 곳이 없으면 안 된다.
    let ship_to = {
        let shop = state.shop.lock().map(|s| s.clone()).unwrap_or(json!({}));
        match crate::order_desk::ship_for_order(&shop, &body.items, body.ship_to.as_ref()) {
            Ok(v) => v,
            Err(e) => return (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))),
        }
    };

    let address = match crate::raven::new_address("order".into()).await {
        Ok(a) => a,
        Err(e) => return (StatusCode::BAD_GATEWAY, Json(json!({ "error": e }))),
    };

    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);

    // 🔴 **통화는 가게가 정한다.** 손님이 보낸 값을 쓰고 있었다.
    //
    // 메뉴에 4,500(원)이라 적힌 커피에 `currency: "VND"` 를 실어 보내면
    // 4,500동(≈240원)으로 견적이 났다. 값(`total`)과 개수(`qty`)는 이미
    // 가게 값으로 다시 세는데, **단위만 손님이 정하고 있었다** — 숫자를
    // 지키면서 자를 바꿔 준 셈이다.
    //
    // 가게 통화는 `shop.json` 에 있다(`shop::currency()`). 손님이 다른 것을
    // 보내면 조용히 무시한다 — 거절하면 옛 화면을 쓰는 손님이 못 산다.
    let want_rvn = body.currency.eq_ignore_ascii_case("RVN");
    let shop_cur = crate::shop::currency();
    body.currency = if want_rvn && shop_cur.eq_ignore_ascii_case("RVN") {
        "RVN".to_string()
    } else {
        shop_cur
    };

    // 🔴 **품목마다 통화가 다를 수 있다.** 한 가게가 커피(원)와 음반(RVN)과
    // 해외 굿즈(달러)를 같이 판다. 그럴 때는 각각 RVN 으로 바꿔 더한다.
    //
    // 통화는 **메뉴에 적힌 것**만 쓴다 — 손님이 보낸 값은 안 본다. 그 구멍은
    // 이미 한 번 막았다(4,500원짜리를 4,500동으로 사 가던 것).
    let mixed = {
        let menu = state
            .shop
            .lock()
            .map(|sh| sh.get("menu").cloned().unwrap_or(json!([])))
            .unwrap_or(json!([]));
        let many = menu
            .as_array()
            .map(|m| {
                let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
                for it in m {
                    if let Some(c) = it.get("currency").and_then(Value::as_str) {
                        seen.insert(c.to_uppercase());
                    }
                }
                seen.len() > 1 || (seen.len() == 1 && !seen.contains(&crate::shop::currency()))
            })
            .unwrap_or(false);
        if many {
            // 🔴 시세를 못 읽었으면 주문을 받지 않는다. 그냥 넘어가면 10(달러)을 10(가게 통화)으로 세어 아주 싸게 판다.
            match crate::shop::price_rvn(&menu, &body.items, now).await {
                Ok(v) => Some(v),
                Err(e) => return (StatusCode::BAD_GATEWAY, Json(json!({ "error": e }))),
            }
        } else {
            None
        }
    };

    if let Some(m) = mixed.as_ref() {
        // 품목마다 통화가 섞인 가게. 합계는 이미 RVN 이다.
        body.total = m["rvn"].as_f64().unwrap_or(0.0);
        body.currency = "RVN".into();
    }

    let quote = if body.currency.eq_ignore_ascii_case("RVN") {
        json!({ "rvn": body.total, "currency": "RVN", "expires_at": now + 300 })
    } else {
        match crate::price::quote_price(body.total, body.currency.clone(), now).await {
            Ok(q) => q,
            Err(e) => return (StatusCode::BAD_GATEWAY, Json(json!({ "error": e }))),
        }
    };

    let shop_name = state
        .shop
        .lock()
        .ok()
        .and_then(|s| s.get("name").and_then(Value::as_str).map(str::to_string))
        .unwrap_or_default();

    // 🔴 받는 곳을 못 적었으면 결제 화면을 주지 않는다. 돈만 받고 부칠 곳을 모르게 된다.
    //    재고·예약을 잡기 **전에** 적는다(실패해도 잡아 둔 것이 안 남게). 가게에서 받는 주문은 못 적어도 판다.
    let has_ship = ship_to.is_some();
    let desk_key = match crate::order_desk::public_order_add(&address, &body.items, ship_to, now) {
        Ok(k) => k,
        Err(e) if has_ship => return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))),
        Err(e) => {
            eprintln!("[order_desk] {e}");
            String::new()
        }
    };

    // 주문을 기록한다. 이 한 줄이 없어서 주문은 만들어지되 어디에도 남지 않았고,
    // 손님 폰이 상태를 물으면 서버가 모르는 주소라며 「결제 확인됨」을 답했다.
    // 기다리는 상태로 넣어 두면 `sweep_payments` 가 돈이 들어온 순간 올려 준다.
    // 테이블 번호는 사람이 적은 글자다. 길거나 이상한 것이 들어와도 화면이
    // 깨지지 않게 여기서 자른다.
    let table = body
        .table
        .as_deref()
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .map(|t| t.chars().take(12).collect::<String>());

    if let Some(t) = table.as_deref() {
        if let Ok(mut m) = state.order_table.lock() {
            m.insert(address.clone(), t.to_string());
            // 🔴 여기서 표를 **통째로 비우고** 있었다. 501번째 주문이 들어오면
            // 지금 자리에 앉아 기다리는 손님들의 테이블 번호가 **전부** 사라지고,
            // 직원 화면이 그때부터 「번호 부름」으로 바뀐다. 커피를 어느
            // 자리에 갖다 놓아야 하는지 아무도 모르게 된다.
            //
            // 같은 실수를 기대 금액 표에서 한 번 고쳤는데 이 표는 남아 있었다.
            // 살아 있는 주문은 안 지운다. 끝난 것부터 지운다.
            if m.len() > 500 {
                let alive: std::collections::HashSet<String> = state
                    .order_state
                    .lock()
                    .map(|s| {
                        s.iter()
                            .filter(|(_, (st, _, _))| st != "done")
                            .map(|(k, _)| k.clone())
                            .collect()
                    })
                    .unwrap_or_default();
                m.retain(|k, _| alive.contains(k));
            }
        }
    }

    if let Ok(mut m) = state.order_state.lock() {
        m.insert(address.clone(), (WAITING.into(), now, 0));
        // 결제하지 않고 떠난 주문이 계속 쌓인다. 오래된 것부터 버린다.
        prune_old(&mut m, 500);
    }

    // 시세와 그 출처를 여기서 붙잡아 둔다. 이 견적은 손님에게 보여 준 뒤
    // 버려지고 있었는데, 나중에 "그때 레이븐이 얼마였느냐" 에 답할 수 있는
    // 유일한 기록이다. 재구성할 방법이 없다 — 지나간 분 단위 시세는 아무도
    // 되돌려주지 않는다.
    // 🔴 서버에서도 막는다. 화면만 막으면 이미 열어 둔 탭에서 그대로 주문이
    // 들어오고, 그 돈은 확인되지 않는다.
    {
        let (ready, why) = node_can_take_orders().await;
        if !ready {
            return (StatusCode::SERVICE_UNAVAILABLE, Json(json!({ "error": why })));
        }
    }

    // 재고를 잡는다. 🔴 결제할 때 빼면 마지막 하나를 두 손님이 **둘 다**
    // 결제하고, 하나는 못 받는다 — 그 돈은 체인에 들어가 있어 못 되돌린다.
    {
        let menu = state
            .shop
            .lock()
            .map(|s| s.get("menu").cloned().unwrap_or(json!([])))
            .unwrap_or(json!([]));
        // 공동구매: 마감이 지났으면 받지 않고, 남은 수는 결제 장부로 센다(`groupbuy.rs`).
        let today = crate::ledger::local_ymd(now, local_tz_offset_min());
        if let Err(e) = crate::groupbuy::can_order(&menu, &body.items, today) {
            return (StatusCode::CONFLICT, Json(json!({ "error": e })));
        }
        if crate::groupbuy::just_changed(&menu, &body.items) {
            return (StatusCode::CONFLICT, Json(json!({ "error": "가게가 이 상품을 방금 고쳤어요. 화면을 새로 열어 주세요." })));
        }
        body.wait = body.wait.take().filter(|w| crate::groupbuy::wait_is_for(w.id, &body.items));
        let menu = crate::groupbuy::customer_menu(&menu, body.wait.as_ref().map(|w| (w.id, w.key.as_str())), today, now);
        if let Some(w) = body.wait.clone() {
            crate::groupbuy::link_order(&address, w.id, &w.key);
        }
        if let Err(e) = crate::stock::hold(&address, &menu, &body.items, now) {
            return (StatusCode::CONFLICT, Json(json!({ "error": e })));
        }
    }

    // 🔴 **장부에는 가게가 정한 단가를 적는다.** 손님이 보낸 `price` 를 그대로
    // 적고 있었다. 총액은 메뉴로 다시 세니 돈은 안 틀리는데, **장부의 품목별
    // 단가만 손님이 적은 값**이 된다 — 나중에 세무·정산에서 합계와 낱개가
    // 안 맞고, 그때는 어느 쪽이 맞는지 아무도 모른다.
    let mut booked = body.items.clone();
    if let (Some(list), Ok(sh)) = (booked.as_array_mut(), state.shop.lock()) {
        let menu = sh.get("menu").cloned().unwrap_or(json!([]));
        for it in list.iter_mut() {
            let name = it.get("name").and_then(Value::as_str).unwrap_or("").to_string();
            let real = menu.as_array().and_then(|m| {
                m.iter()
                    .find(|x| x.get("name").and_then(Value::as_str) == Some(name.as_str()))
                    .and_then(|x| x.get("price").cloned())
            });
            // 메뉴에 없는 품목은 값이 0 이다(`price_of` 와 같은 규칙).
            it["price"] = real.unwrap_or(json!(0));
        }
    }
    let _ = crate::ledger::open_order(&address, &booked, &quote, now, table.as_deref());

    // 얼마가 들어와야 결제인가. 손님은 메뉴 가격을 그대로 내고, 가게가 조금
    // 덜 받는다 — 카드가 이미 그렇게 돈다. 그래서 **기대값은 총액이 아니라
    // 가게 몫**이다. 이걸 총액으로 두면 수수료를 뗀 결제가 전부 미달로 보인다.
    let total_rvn = quote.get("rvn").and_then(Value::as_f64).unwrap_or(0.0);
    let fee_cfg = crate::shop::fee_config();
    let split = crate::shop::split_payment(
        total_rvn,
        fee_cfg.0,
        fee_cfg.1.clone(),
    );
    let expect = split["shop_gets"].as_f64().unwrap_or(total_rvn);
    // 🔴 표를 쥔 채 `order_state` 를 잠그면 결제 확인(반대 순서)과 서로 기다린다. 살아 있는 주소를 먼저 뽑는다.
    let mut alive = live_orders(&state);
    alive.insert(address.clone());
    if let Ok(mut u) = state.order_until.lock() {
        let until = quote
            .get("expires_at")
            .and_then(Value::as_i64)
            .unwrap_or(now + 300);
        u.insert(address.clone(), until);
        if u.len() > 500 {
            u.retain(|a, t| *t > now || alive.contains(a));
        }
    }
    // 🔴 이 줄이 없으면 1% 는 화면에만 뜨고 아무 데도 안 간다. 손님 QR 은
    // `raven:주소?amount=` 라 출력이 하나뿐이고, 총액이 전부 가게로 들어온다.
    // 그중 우리 몫을 여기 적어 뒀다가, 돈이 들어온 것이 확인되면 장부에 옮긴다.
    if let Ok(mut f) = state.order_fee.lock() {
        f.insert(
            address.clone(),
            split["fee"].as_f64().unwrap_or(0.0),
        );
        // 살아 있는 주문의 수수료는 안 지운다. 지우면 그 주문의 1% 가 사라진다.
        if f.len() > 500 {
            f.retain(|k, _| alive.contains(k));
        }
    }
    // 🔴 **보낼 수 있는 금액인지 여기서 본다.**
    //
    // 레이븐 네트워크는 `relayfee`(기본 0.01 RVN)보다 작은 거래를 안 날라
    // 준다. 그런데 주문은 멀쩡히 만들어져서, 손님은 QR 을 찍고 지갑에서
    // **거부당한 뒤에야** 안다. 화면에는 아무 설명도 없다.
    //
    // 견적을 낸 **뒤에** 본다 — 원으로 값을 매긴 가게는 여기서야 RVN 금액이
    // 정해지기 때문이다.
    {
        let rvn = quote.get("rvn").and_then(Value::as_f64).unwrap_or(0.0);
        if rvn < crate::shop::MIN_SENDABLE_RVN {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({
                    "error": format!(
                        "이 금액({rvn} RVN)은 너무 작아 보낼 수 없습니다. \
                         레이븐이 나를 수 있는 제일 작은 값은 {} RVN 입니다. \
                         가게에 말씀해 주세요 — 값이 잘못 적혀 있습니다.",
                        crate::shop::MIN_SENDABLE_RVN
                    )
                })),
            );
        }
    }

    // 🔴 **자리를 여기서 잡는다.** 결제할 때 잡으면 늦다 — 마지막 3시 자리를
    // 두 손님이 동시에 고를 수 있고, 그때는 둘 다 결제에 성공한다. 그 돈은
    // 체인에 들어와 있어서 되돌릴 수 없고, 한 사람은 헛걸음한다.
    //
    // 화면이 「비어 있다」고 보여 준 것은 아무 보장이 아니다. 고르고 넘어오는
    // 사이에 남이 가져갈 수 있으므로, **잡는 이 순간에 다시 본다.**
    if let Some(at) = body.at {
        let menu = state
            .shop
            .lock()
            .map(|sh| sh.get("menu").cloned().unwrap_or(json!([])))
            .unwrap_or(json!([]));
        let minutes = crate::booking::minutes_for(&menu, &body.items);
        if minutes > 0 {
            let until = quote
                .get("expires_at")
                .and_then(Value::as_i64)
                .unwrap_or(now + 300);
            if let Err(e) = crate::booking::hold(&address, at, minutes, now, until) {
                return (StatusCode::CONFLICT, Json(json!({ "error": e })));
            }
        }
    }

    if let Ok(mut e) = state.order_expect.lock() {
        e.insert(address.clone(), expect);
        // 🔴 여기서 표를 **통째로 비우고** 있었다. 501번째 주문이 들어오면 **지금
        // 입금을 기다리는 주문의 기대 금액까지 전부** 사라지고, 그 뒤로는
        // `want = 0` 이라 **얼마가 들어와도 결제 확인**이 된다.
        // 하루 500건을 넘기는 가게에서 그날 오후가 전부 그 상태가 된다.
        //
        // 살아 있는 주문은 절대 안 지운다. 넘치면 **끝난 주문부터** 지운다.
        if e.len() > 500 {
            e.retain(|k, _| alive.contains(k));
        }
    }

    persist_order_state(&state);
    crate::ravi_companion::notify("order");
    (
        StatusCode::OK,
        Json(json!({
            "address": address,
            // 「받았어요」를 누를 때 쓰는 비밀 번호. 주문 주소는 체인에 공개되므로 열쇠가 못 된다.
            "key": desk_key,
            "quote": quote,
            // 손님 지갑이 한 거래로 둘에게 나눠 보낼 수 있게 알려 준다.
            // 다른 지갑은 모르는 값이라 무시하고 전액을 가게로 보낸다 —
            // 그때는 수수료가 안 걷히지만 **주문은 정상 처리된다**(아래 대조가
            // 가게 몫 이상이면 통과시키므로).
            "fee": split,
            "items": body.items,
            "note": body.note,
            "shop": shop_name,
            "table": table,
            "created": now,
        })),
    )
}

/// 같은 와이파이의 기기(내 폰)가 이 컴퓨터의 **숫자 주소**로 곧바로 붙었나. 터널로 온 것, 다른 웹사이트가 연 연결은 아니다.
/// 폰 앱은 Origin 에 붙은 주소를 그대로 적는다 — 그래서 「Origin 이 없거나 Host 와 같을 때」로 본다.
fn same_wifi(peer: Option<std::net::IpAddr>, h: &HeaderMap) -> bool {
    let text = |k: &str| h.get(k).and_then(|v| v.to_str().ok()).unwrap_or("").trim().to_ascii_lowercase();
    let host = text("host");
    let numeric = host.parse::<std::net::SocketAddr>().is_ok() || host.trim_matches(['[', ']']).parse::<std::net::IpAddr>().is_ok();
    peer.is_some_and(|ip| !ip.is_loopback() && !crate::relay_share::ip_is_public(ip))
        && !from_outside(h) && !h.contains_key("cf-connecting-ip") && !h.contains_key("x-forwarded-for")
        && numeric
        && (!h.contains_key("origin") || text("origin").split_once("://").is_some_and(|(_, o)| o == host))
}

/// 릴레이로 붙는 자리. 웹소켓으로 올라탄다.
async fn relay_upgrade(req: axum::extract::Request) -> axum::response::Response {
    use axum::extract::FromRequestParts;
    let (mut parts, _) = req.into_parts();
    // 11-28 NIP-11: 웹소켓이 아니고 `Accept: application/nostr+json` 이면 릴레이 소개(+ rv_post_office)를 준다.
    if wants_nip11(&parts.headers) {
        return nip11_response();
    }
    // 11-12 IP 당 상한(relay.rs client_ip) — 붙은 곳을 연결 정보와 (터널이면) 전달 머리말로 가린다.
    let peer = parts.extensions.get::<axum::extract::ConnectInfo<std::net::SocketAddr>>().map(|c| c.0);
    let ip = crate::relay::client_ip(peer, &parts.headers);
    match axum::extract::ws::WebSocketUpgrade::from_request_parts(&mut parts, &()).await {
        Ok(ws) => {
            // 11-23 비공개 글(4470·열쇠 꾸러미)은 이 컴퓨터 안에서 붙은 연결에만 — 터널·같은 와이파이에는 안 내준다.
            let private_ok = peer.is_some_and(|p| p.ip().is_loopback()) && !from_outside(&parts.headers)
                && !parts.headers.contains_key("cf-connecting-ip") && !parts.headers.contains_key("x-forwarded-for")
                // 01-02: 브라우저는 웹페이지가 연 연결에 늘 Origin 을 붙인다. 아무 웹사이트나 이 컴퓨터의 릴레이에 「안쪽 사람」으로 붙던 길이다.
                //   우리 앱은 러스트에서 붙어 Origin 이 없다 — 있으면 바깥 사람으로 본다.
                && !parts.headers.contains_key("origin");
            let near = same_wifi(peer.map(|p| p.ip()), &parts.headers);
            // 11-28 부하 시험: 연결마다 읽기·쓰기 버퍼가 기본 128KB 씩이라 연결 1만 개에 2GB 를 잡았다 → 16KB · 밀린 쓰기 4MB 상한(느린 폰 하나가 메모리를 못 채우게).
            ws.max_message_size(512 * 1024).max_frame_size(512 * 1024)
                .read_buffer_size(crate::relay::WS_BUFFER).write_buffer_size(crate::relay::WS_BUFFER).max_write_buffer_size(crate::relay::WS_MAX_BACKLOG)
                .on_upgrade(move |s| crate::relay::serve_near(s, ip, private_ok, near)).into_response()
        }
        Err(e) => e.into_response(),
    }
}

/// NIP-11 물음인가(웹소켓 올라타기가 아닌 GET + Accept: application/nostr+json).
pub(crate) fn wants_nip11(h: &HeaderMap) -> bool {
    let upgrade = h.get(header::UPGRADE).and_then(|v| v.to_str().ok()).is_some_and(|v| v.eq_ignore_ascii_case("websocket"));
    !upgrade && h.get(header::ACCEPT).and_then(|v| v.to_str().ok()).is_some_and(|v| v.to_ascii_lowercase().contains("application/nostr+json"))
}

fn nip11_response() -> axum::response::Response {
    (
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, "application/nostr+json"),
            (header::ACCESS_CONTROL_ALLOW_ORIGIN, "*"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        crate::post_core::nip11_json().to_string(),
    )
        .into_response()
}

/// 11-28 `/relay/health` · `/api/relay/health` — 앱·운영자 목록(C1)이 이 우체국이 살아 있나 본다. 사람 정보 없음(개수·바이트·판뿐).
async fn relay_health() -> axum::response::Response {
    (
        StatusCode::OK,
        [(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*"), (header::CACHE_CONTROL, "no-store")],
        Json(crate::post_core::health_json()),
    )
        .into_response()
}

/// 바깥에도 여는 우체국 건강 상태 길.
pub(crate) const RELAY_HEALTH_PATHS: [&str; 2] = ["/relay/health", "/api/relay/health"];

#[derive(serde::Deserialize)]
struct SlotsBody {
    items: Value,
    /// 손님 폰의 시간대. 가게 시계로 계산하되, 하루의 경계는 이 값으로 나눈다.
    #[serde(default)]
    tz_offset_min: i64,
}

/// 고를 수 있는 시각들.
///
/// 🔴 **여기가 없어서 예약이 여태 안 돌았다.** `booking_slots` 는 규칙이
/// 다 짜여 있고 시험도 있는데, 손님 화면에서 그 규칙에 닿을 길이 없었다.
/// 부르는 곳이 한 곳도 없는 함수였다.
///
/// 필요한 시간은 **메뉴가 정한다.** 손님이 보낸 숫자를 쓰면 두 시간짜리
/// 펌을 15분으로 예약해 놓고 나머지 시간을 남이 못 쓰게 만들 수 있다.
async fn api_slots(
    State(state): State<ServerState>,
    Json(body): Json<SlotsBody>,
) -> impl IntoResponse {
    let (shop, menu) = {
        let g = state.shop.lock();
        match g {
            Ok(sh) => (sh.clone(), sh.get("menu").cloned().unwrap_or(json!([]))),
            Err(_) => (json!({}), json!([])),
        }
    };
    let minutes = crate::booking::minutes_for(&menu, &body.items);
    if minutes <= 0 {
        // 예약이 필요 없는 주문이다. 빈 목록이 아니라 **필요 없다**고 말한다 —
        // 빈 목록은 「자리가 다 찼다」로 읽힌다.
        return (StatusCode::OK, Json(json!({ "needed": false })));
    }
    let now = now_unix();
    let v = crate::booking::booking_slots(
        shop,
        crate::booking::taken(now),
        minutes,
        now,
        body.tz_offset_min,
    );
    (
        StatusCode::OK,
        Json(json!({ "needed": true, "minutes": minutes, "days": v["days"] })),
    )
}

/// Renders a QR on this machine rather than making the customer's phone fetch
/// a script from a CDN — which would also tell that CDN which shop they are
/// standing in.
async fn api_qr(Query(q): Query<std::collections::HashMap<String, String>>) -> impl IntoResponse {
    let text = q.get("text").cloned().unwrap_or_default();
    // Anything longer is not a payment URI, and rendering arbitrary length here
    // is free work for whoever asks.
    if text.is_empty() || text.len() > 512 {
        return (StatusCode::BAD_REQUEST, [("content-type", "text/plain")], String::new());
    }
    match qr_svg(text) {
        Ok(svg) => (
            StatusCode::OK,
            [("content-type", "image/svg+xml")],
            svg,
        ),
        Err(_) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            [("content-type", "text/plain")],
            String::new(),
        ),
    }
}



/// 가게가 언제부터 있는지. 손님 폰이 직접 확인할 수 있어야 우리를 믿을 필요가 없다.
async fn api_shop_history(
    Query(q): Query<std::collections::HashMap<String, String>>,
) -> impl IntoResponse {
    let asset = q.get("a").cloned().unwrap_or_default();
    if asset.is_empty() || asset.len() > 40 {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "가게 이름이 없습니다." })));
    }
    match crate::shop::shop_history(asset).await {
        Ok(v) => (StatusCode::OK, Json(v)),
        Err(e) => (StatusCode::BAD_GATEWAY, Json(json!({ "error": e }))),
    }
}


/// 지갑이 서명한 글을 릴레이로 넘긴다.
///
/// 🔴 지갑 화면은 `connect-src 'self'` 라 릴레이로 직접 못 나간다 — 12단어가
/// 그 페이지에 있어서 일부러 막아 둔 것이다. 서명은 브라우저가 끝내고,
/// **바깥으로 나가는 일만** 여기서 한다. 개인키는 여기까지 오지 않는다.
#[cfg(test)]
#[derive(Clone, Default)]
struct SyntheticPublisher {
    events: Arc<Mutex<Vec<Value>>>,
    budget: Arc<Mutex<crate::nostrpub::PublishBudget>>,
}
async fn api_nostr_publish(
    State(st): State<ServerState>, headers: HeaderMap,
    local: Option<axum::Extension<LocalWalletPublish>>,
    #[cfg(test)] fixture: Option<axum::Extension<SyntheticPublisher>>,
    body: axum::body::Bytes,
) -> impl IntoResponse {
    if local.is_none() {
        if let Err(e) = authed_for_reason(&st, &headers, &json!({}), "/api/nostr/publish") { return (StatusCode::UNAUTHORIZED, Json(auth_fail_json(e))); }
    }
    if body.len() > crate::nostrpub::MAX_PUBLISH_BYTES {
        return (StatusCode::PAYLOAD_TOO_LARGE, Json(json!({"error":"이벤트는 32 KB까지 올릴 수 있습니다."})));
    }
    let event: Value = match serde_json::from_slice(&body) {
        Ok(v) => v, Err(_) => return (StatusCode::BAD_REQUEST, Json(json!({"error":"이벤트 JSON을 확인해 주세요."}))),
    };
    if let Err(e) = crate::nostrpub::validate_publish_event(&event) { return (StatusCode::BAD_REQUEST, Json(json!({"error":e}))); }
    static BUDGET: std::sync::OnceLock<Mutex<crate::nostrpub::PublishBudget>> = std::sync::OnceLock::new();
    let now = now_unix().max(0) as u64;
    let budget = BUDGET.get_or_init(|| Mutex::new(Default::default()));
    #[cfg(test)]
    let budget = fixture.as_ref().map(|f| &*f.0.budget).unwrap_or(budget);
    let admission = budget.lock()
        .map_err(|_| "릴레이 중계를 잠시 멈췄습니다.").and_then(|mut b| b.take(now,event["pubkey"].as_str().unwrap_or("")));
    if let Err(e) = admission { return (StatusCode::TOO_MANY_REQUESTS, Json(json!({"error":e}))); }
    #[cfg(test)]
    let result = if let Some(f) = fixture {
        f.0.events.lock().unwrap().push(event);
        Ok(json!({"ok":["synthetic publisher"],"failed":[]}))
    } else { Err("lib tests require a private synthetic publisher extension".to_string()) };
    #[cfg(not(test))]
    let result = crate::nostrpub::nostr_publish(event).await;
    match result {
        Ok(v) => (StatusCode::OK, Json(v)),
        Err(e) => (StatusCode::BAD_GATEWAY, Json(json!({ "error": e }))),
    }
}


/// 지금 주문을 받아도 되는가.
///
/// 🔴 여태 **영업시간만** 봤다. 재색인 중이거나 노드가 뒤처져 있으면 손님이
/// 낸 돈을 **볼 수가 없다** — 돈은 체인에 들어가고, 손님 화면은 "입금을
/// 기다립니다" 에서 멈추고, 가게는 주문이 온 줄도 모른다. 둘 다 상대를 탓한다.
///
/// 자산 색인을 켜면 34GB 를 몇 시간 다시 훑는다. 그동안 이 문이 열려 있으면
/// 안 된다.
async fn node_can_take_orders() -> (bool, String) {
    match crate::raven::node_status().await {
        Err(_) => (
            false,
            "가게 컴퓨터가 준비 중입니다. 잠시 뒤에 다시 열어 주세요.".into(),
        ),
        Ok(v) => {
            let p = v.get("progress").and_then(Value::as_f64).unwrap_or(0.0);
            // 0.9999 미만이면 아직 따라잡는 중이다. 그 상태로 받은 결제는
            // 확인이 늦거나 아예 안 보인다.
            if p < 0.9999 {
                (
                    false,
                    format!(
                        "가게 컴퓨터가 정리 중입니다({}%). 조금 뒤에 다시 열어 주세요.",
                        (p * 100.0).floor() as i64
                    ),
                )
            } else {
                (true, String::new())
            }
        }
    }
}

// ── 캐릭터 ────────────────────────────────────────────────────────────────
//
// 손님 화면은 `/raven-head.png` 을 부르고 있었는데 이 서버엔 그 경로가 없었다.
// 가게에서 QR 로 연 손님은 **깨진 그림**을 봤다. rvn.ex.erci.se 로 열면
// 나왔기 때문에 우리 눈에는 멀쩡해 보였다.
//
// 화면과 같이 바이너리에 굽는다(`include_bytes!`). 가게 노드는 폴더를 들고
// 다니지 않는다 — 파일로 두면 옮길 때 그림만 빠진다.
//
// webp 다. 같은 그림이 png 로 263KB, webp 로 16KB — 가게 와이파이에서 이건
// 취향이 아니라 조건이다. webp 는 2020년 이후 모든 폰에서 열린다.
const FACES: [(&str, &[u8]); 7] = [
    // 🔴 `face` 가 빠져 있었다. `wallet.html` 이 파비콘과 180px 마스코트로
    //    이걸 부르는데, **가게 노드에는 안 구워져 있어 둘 다 404** 였다.
    //    rvn.ex.erci.se 로 열면 나오니 우리 눈에는 멀쩡했고, 가게에서 QR 로
    //    연 손님만 깨진 그림을 봤다 — 이 시험이 잡으려던 바로 그 사고다.
    ("face", include_bytes!("../../web/raven-face.webp")),
    ("head", include_bytes!("../../web/raven-head.webp")),
    ("hello", include_bytes!("../../web/raven-hello.webp")),
    ("wait", include_bytes!("../../web/raven-wait.webp")),
    ("happy", include_bytes!("../../web/raven-happy.webp")),
    ("worry", include_bytes!("../../web/raven-worry.webp")),
    ("sleep", include_bytes!("../../web/raven-sleep.webp")),
];

/// 손님 화면의 4개 국어 사전. 화면과 같이 바이너리에 굽는다 —
/// 가게 노드는 폴더를 들고 다니지 않는다.
async fn api_i18n() -> impl IntoResponse {
    (
        StatusCode::OK,
        [
            ("content-type", "application/javascript; charset=utf-8"),
            ("cache-control", "public, max-age=3600"),
        ],
        include_str!("../../web/i18n.js"),
    )
}

async fn raven_face(axum::extract::Path(name): axum::extract::Path<String>) -> impl IntoResponse {
    // `raven-happy.webp` 도 `happy` 도 받는다. 예전 화면이 부르던 `.png` 이름도
    // 같은 그림으로 답한다 — 옛 화면이 캐시에 남아 있어도 깨지지 않게.
    let key = name
        .trim_start_matches("raven-")
        .trim_end_matches(".webp")
        .trim_end_matches(".png")
        .to_string();
    match FACES.iter().find(|(k, _)| *k == key) {
        Some((_, bytes)) => (
            StatusCode::OK,
            [
                ("content-type", "image/webp"),
                // 그림은 바뀌지 않는다. 손님이 두 번째 화면을 열 때 다시 받게
                // 하면 느린 와이파이에서 그 값을 그대로 치른다.
                ("cache-control", "public, max-age=604800, immutable"),
            ],
            bytes.to_vec(),
        ),
        None => (
            StatusCode::NOT_FOUND,
            [("content-type", "text/plain"), ("cache-control", "no-store")],
            Vec::new(),
        ),
    }
}

// ── 사장 ──────────────────────────────────────────────────────────────────

async fn admin_page() -> impl IntoResponse {
    (StatusCode::OK, Html(include_str!("../../web/admin.html")))
}

async fn admin_status(State(state): State<ServerState>, headers: HeaderMap) -> impl IntoResponse {
    if let Err(reason) = admin_authed_reason(&state, &headers, &json!({})) {
        return (StatusCode::UNAUTHORIZED, Json(auth_fail_json(reason)));
    }

    let (asked, owner_asked) = state.ask_budget.counts();
    let node = crate::raven::node_status().await.unwrap_or(json!({}));
    let balance = crate::raven::wallet_balance().await.unwrap_or(json!({}));
    let lock = crate::raven::wallet_lock_state().await.unwrap_or(json!({}));

    (
        StatusCode::OK,
        Json(json!({
            "node": node, "balance": balance, "lock": lock,
            "ai": { "asked_today": asked, "limit": crate::ai_budget::CUSTOMER_LIMIT, "owner_attempts_today": owner_asked, "owner_limit": crate::ai_budget::OWNER_LIMIT },
        })),
    )
}

async fn admin_orders(State(state): State<ServerState>, headers: HeaderMap) -> impl IntoResponse {
    if let Err(reason) = authed_for_reason(&state, &headers, &json!({}), "/api/admin/orders") {
        return (StatusCode::UNAUTHORIZED, Json(auth_fail_json(reason)));
    }
    // 주문마다 주소가 다르므로 가게 주소 하나로는 못 찾는다. 빈 문자열을
    // 넘기면 주문 라벨이 붙은 입금 전부를 가져온다.
    match crate::shop::incoming_payments(String::new(), 1).await {
        Ok(v) => (StatusCode::OK, Json(v)),
        Err(e) => (StatusCode::BAD_GATEWAY, Json(json!({ "error": e }))),
    }
}

#[derive(serde::Deserialize)]
struct PublishBody {
    shop: Value,
    ai_provider: Option<String>,
}

/// The owner edits the shop from their phone.
///
/// This only changes what the customer page serves — it does not touch the
/// chain. Editing a menu should never cost RVN, and it does not.
async fn admin_publish(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Json(body): Json<PublishBody>,
) -> impl IntoResponse {
    if let Err(reason) = admin_authed_reason(&state, &headers, &json!({})) {
        return (StatusCode::UNAUTHORIZED, Json(auth_fail_json(reason)));
    }
    // 결제한 분이 있는 공동구매를 폰에서 지우거나 이름을 바꾸면 손님 화면에도 안 올린다.
    let disk = crate::shop::shop_load().get("menu").cloned().unwrap_or(Value::Null);
    if let Err(e) = crate::groupbuy::guard_save(&disk, body.shop.get("menu").unwrap_or(&Value::Null)) {
        return (StatusCode::CONFLICT, Json(json!({ "error": e })));
    }
    if let Ok(mut s) = state.shop.lock() {
        *s = body.shop.clone();
    }
    // 폰에서 고친 것도 디스크에 남긴다. 사장이 카운터 PC 앞에 없을 때 고친
    // 메뉴가 다음 날 사라지면, 그건 앱이 고장난 것과 구별되지 않는다.
    let _ = crate::shop::shop_save(body.shop);
    if let Some(p) = body.ai_provider {
        if let Ok(mut a) = state.ai.lock() {
            *a = p;
        }
    }
    (StatusCode::OK, Json(json!({ "ok": true })))
}

/// 폰에서 게임 올리기(arcade_phone.rs). 🔴 사장 토큰 **그리고** 봉함 안쪽(SealedInner)일 때만 — 평문으로 온 것은 토큰이 맞아도 거절.
async fn admin_arcade_upload(
    State(state): State<ServerState>,
    sealed: Option<axum::Extension<crate::shopseal::SealedInner>>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> impl IntoResponse {
    if let Err(reason) = admin_authed_reason(&state, &headers, &json!({})) {
        return (StatusCode::UNAUTHORIZED, Json(auth_fail_json(reason)));
    }
    if sealed.is_none() {
        return (StatusCode::FORBIDDEN, Json(json!({ "code": "SEALED_ONLY", "error": "연결된 폰의 암호 길로만 받아요." })));
    }
    let Ok(v) = serde_json::from_slice::<Value>(&body) else { return (StatusCode::BAD_REQUEST, Json(json!({ "code": "bad-json" }))) };
    let (status, out) = tokio::task::spawn_blocking(move || crate::arcade_phone::handle(&v)).await.unwrap_or((500, json!({ "code": "state" })));
    (StatusCode::from_u16(status).unwrap_or(StatusCode::BAD_REQUEST), Json(out))
}

/// 12-07 폰에서 잠근 곡·곁들이를 내 데스크탑에 두기(song_store.rs). 🔴 게임 올리기와 같은 문 — 사장 토큰 **그리고** 봉함 안쪽(SealedInner)일 때만.
/// finish 는 확인까지 하고 바로 답한다(`working`) — 파일창고 올리기·바깥 주소 확인은 뒤에서 하고 폰은 status 로 묻는다.
async fn admin_song_store(
    State(state): State<ServerState>,
    sealed: Option<axum::Extension<crate::shopseal::SealedInner>>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> impl IntoResponse {
    if let Err(reason) = admin_authed_reason(&state, &headers, &json!({})) {
        return (StatusCode::UNAUTHORIZED, Json(auth_fail_json(reason)));
    }
    if sealed.is_none() {
        return (StatusCode::FORBIDDEN, Json(json!({ "code": "SEALED_ONLY", "error": "연결된 폰의 암호 길로만 받아요." })));
    }
    let Ok(v) = serde_json::from_slice::<Value>(&body) else { return (StatusCode::BAD_REQUEST, Json(json!({ "code": "bad-json" }))) };
    let ((status, out), ready) = tokio::task::spawn_blocking(move || crate::song_store::handle(&v)).await.unwrap_or(((500, json!({ "code": "state" })), None));
    if let Some(r) = ready {
        tokio::spawn(crate::song_store::run(r));
    }
    (StatusCode::from_u16(status).unwrap_or(StatusCode::BAD_REQUEST), Json(out))
}

/// What the owner currently has published, so the phone can edit it rather than
/// starting from an empty form and wiping what the desktop set.
async fn admin_shop(State(state): State<ServerState>, headers: HeaderMap) -> impl IntoResponse {
    if let Err(reason) = admin_authed_reason(&state, &headers, &json!({})) {
        return (StatusCode::UNAUTHORIZED, Json(auth_fail_json(reason)));
    }
    let shop = state.shop.lock().map(|s| s.clone()).unwrap_or(json!({}));
    let ai = state.ai.lock().map(|a| a.clone()).unwrap_or_default();
    (StatusCode::OK, Json(json!({ "shop": shop, "ai": ai })))
}

async fn admin_assets(State(state): State<ServerState>, headers: HeaderMap) -> impl IntoResponse {
    if let Err(reason) = admin_authed_reason(&state, &headers, &json!({})) {
        return (StatusCode::UNAUTHORIZED, Json(auth_fail_json(reason)));
    }
    match crate::raven::list_assets().await {
        Ok(v) => (StatusCode::OK, Json(json!({ "assets": v }))),
        Err(e) => (StatusCode::BAD_GATEWAY, Json(json!({ "error": e }))),
    }
}

#[derive(serde::Deserialize)]
struct AdminAiBody {
    provider: String,
    message: String,
    state: Value,
    history: Value,
}

async fn admin_ai(
    State(st): State<ServerState>,
    headers: HeaderMap,
    Json(body): Json<AdminAiBody>,
) -> impl IntoResponse {
    if let Err(reason) = admin_authed_reason(&st, &headers, &json!({})) {
        return (StatusCode::UNAUTHORIZED, Json(auth_fail_json(reason)));
    }
    let permit = match st.ask_budget.begin(crate::ai_budget::Lane::Owner) {
        Ok(p) => p,
        Err(e) => return (ai_error_status(&e), Json(json!({ "error": e }))),
    };
    if let Err(e) = permit.charge() {
        return (ai_error_status(&e), Json(json!({ "error": e })));
    }
    match crate::ai::ai_chat(body.provider, body.message, body.state, body.history).await {
        Ok(v) => (StatusCode::OK, Json(v)),
        Err(e) => (ai_error_status(&e), Json(json!({ "error": e }))),
    }
}

#[derive(serde::Deserialize)]
struct IssueBody {
    name: String,
    qty: f64,
    units: u8,
    reissuable: bool,
    ipfs_hash: Option<String>,
    /// The owner types the asset name again. Same gate as the desktop.
    confirm: String,
    passphrase: Option<String>,
}

/// Issues an asset from the phone. Burns RVN. Cannot be undone.
///
/// The confirmation is checked *here*, on the server, not only in the phone's
/// JavaScript. A gate that lives only in the page is not a gate — anyone with
/// the token can skip it by calling this endpoint directly.
async fn admin_issue(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Json(body): Json<IssueBody>,
) -> impl IntoResponse {
    if let Err(reason) = admin_authed_reason(&state, &headers, &json!({})) {
        return (StatusCode::UNAUTHORIZED, Json(auth_fail_json(reason)));
    }
    // 🔴 PC 지갑이 잠겨 있으면(대기화면·매장용 읽기 전용) 폰에서도 돈·열쇠·백업 일을 하지 않는다(app_lock).
    if crate::app_lock::is_locked() {
        return (StatusCode::LOCKED, Json(json!({ "error": crate::app_lock::REMOTE_LOCKED })));
    }
    if body.confirm.trim() != body.name.trim() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "확인용 이름이 일치하지 않습니다." })),
        );
    }

    // An encrypted wallet needs opening for exactly this one call.
    let locked = matches!(
        crate::raven::call_rpc("getwalletinfo", json!([]))
            .await
            .ok()
            .and_then(|i| i.get("unlocked_until").and_then(Value::as_i64)),
        Some(0)
    );
    if locked {
        let Some(pass) = body.passphrase.clone() else {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({ "error": "지갑이 잠겨 있습니다. 암호가 필요합니다." })),
            );
        };
        if let Err(e) = crate::raven::call_rpc("walletpassphrase", json!([pass, 30])).await {
            return (StatusCode::BAD_REQUEST, Json(json!({ "error": e })));
        }
    }

    let result = crate::issue::issue_asset(
        body.name,
        body.qty,
        body.units,
        body.reissuable,
        body.ipfs_hash,
        None,
    )
    .await;

    if locked {
        let _ = crate::raven::call_rpc("walletlock", json!([])).await;
    }

    match result {
        Ok(txid) => (StatusCode::OK, Json(json!({ "txid": txid }))),
        Err(e) => (StatusCode::BAD_GATEWAY, Json(json!({ "error": e }))),
    }
}

async fn ship_page() -> impl IntoResponse {
    ([
        ("content-security-policy", "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' blob: data:; media-src blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"),
        ("referrer-policy", "no-referrer"), ("cache-control", "no-store"), ("x-content-type-options", "nosniff"),
        ("permissions-policy", "camera=(self), microphone=(), geolocation=()"),
    ], Html(include_str!("../../web/ship.html")))
}

async fn ship_box_route(State(state): State<ServerState>, body: axum::body::Bytes) -> impl IntoResponse {
    let (code, v) = tokio::task::spawn_blocking(move || crate::ship_box::answer(&state, &body, now_unix())).await
        .unwrap_or((500, json!({ "code": "internal" })));
    (StatusCode::from_u16(code).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR), [("cache-control", "no-store")], Json(v))
}

async fn staff_page() -> impl IntoResponse {
    (StatusCode::OK, Html(include_str!("../../web/staff.html")))
}

async fn scan_page() -> impl IntoResponse {
    (StatusCode::OK, Html(include_str!("../../web/scan.html")))
}

#[derive(serde::Deserialize)]
struct ScanBody {
    query: String,
}

/// The door tablet: one question, one answer.
///
/// Deliberately returns only what the door needs — name, in or out, why not.
/// A scanner token must not be able to enumerate the member list, because that
/// tablet sits unattended all day where anyone can pick it up.
async fn api_scan(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Json(body): Json<ScanBody>,
) -> impl IntoResponse {
    if let Err(reason) = authed_for_reason(&state, &headers, &json!({}), "/api/scan/check") {
        return (StatusCode::UNAUTHORIZED, Json(auth_fail_json(reason)));
    }
    let now = now_unix();

    // 🔴 **표를 먼저 본다.** 직원이 「회원인가 표인가」를 골라 찾을 이유가
    // 없다 — 문 앞에 선 사람은 둘 중 하나고, 직원은 그냥 찍기만 해야 한다.
    //
    // 표가 먼저인 이유: 표 번호는 8글자 무작위라 회원 이름·전화번호와 절대
    // 안 겹친다. 반대로 두면 회원 검색이 부분 일치라서 표를 가릴 수 있다.
    if let Ok(tk) = crate::ticket::ticket_find(body.query.clone(), now) {
        return (
            StatusCode::OK,
            Json(json!({
                "found": true,
                "kind": "pass",
                // 이름 자리에 품목을 넣는다. 이 표를 산 사람이 누구인지는
                // 우리가 모른다 — 카운터에서 이름을 안 물었기 때문이다.
                "name": tk.get("item"),
                "valid": tk.get("valid"),
                "why": tk.get("why"),
                "left": tk.get("left_days"),
                "asset": tk.get("code"),
                "used_today": tk.get("used_today"),
                "until": tk.get("until"),
            })),
        );
    }

    match crate::pass::check_in_lookup(body.query, now) {
        Ok(v) => {
            let first = v["matches"].as_array().and_then(|a| a.first()).cloned();
            match first {
                Some(m) => (
                    StatusCode::OK,
                    Json(json!({
                        "found": true,
                        "name": m.get("name"),
                        "valid": m.get("valid"),
                        "why": m.get("why"),
                        "left": m.get("left"),
                        "asset": m.get("asset"),
                        "kind": m.get("kind"),
                    })),
                ),
                None => (StatusCode::OK, Json(json!({ "found": false }))),
            }
        }
        Err(e) => (StatusCode::BAD_GATEWAY, Json(json!({ "error": e }))),
    }
}

#[derive(serde::Deserialize)]
struct ScanInBody {
    asset: String,
}

async fn api_scan_in(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Json(body): Json<ScanInBody>,
) -> impl IntoResponse {
    if let Err(reason) = authed_for_reason(&state, &headers, &json!({}), "/api/scan/in") {
        return (StatusCode::UNAUTHORIZED, Json(auth_fail_json(reason)));
    }
    let now = now_unix();
    // 표 번호면 표를 쓴다. 못 쓰는 표는 `ticket_use` 가 거절한다 —
    // 경고만 띄우고 세어 두면 나중에 그 숫자를 아무도 못 맞춘다.
    if crate::ticket::ticket_find(body.asset.clone(), now).is_ok() {
        return match crate::ticket::ticket_use(body.asset, now) {
            Ok(v) => (StatusCode::OK, Json(v)),
            Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))),
        };
    }
    match crate::pass::check_in(body.asset, now) {
        Ok(v) => (StatusCode::OK, Json(v)),
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))),
    }
}

/// 표를 회원으로 올린다(이름·전화 기록).
///
/// `/api/scan/member` 자체 권한으로 검사하여 owner·staff·scanner를 허용한다.
/// 수집 범위와 동의는 HTTP와 IPC 모두 ticket_to_member에서 강제한다.
async fn api_scan_member(
    State(state): State<ServerState>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> impl IntoResponse {
    let role = match authed_for_reason(&state, &headers, &json!({}), "/api/scan/member") {
        Ok(role) => role,
        Err(reason) => return (StatusCode::UNAUTHORIZED, Json(auth_fail_json(reason))),
    };
    // 인증 → 본문 형식 → 동의 → 버전 → 정책과 나머지 검증 순서다.
    // Bytes로 받아 깨진 JSON과 불리언이 아닌 동의도 JSON 오류로 돌려준다.
    let invalid = || (StatusCode::BAD_REQUEST, Json(json!({
        "error": "회원 등록 정보를 확인해 주세요.", "code": "MEMBER_REGISTRATION_FAILED"
    })));
    let body: Value = match serde_json::from_slice(&body) {
        Ok(body) => body,
        Err(_) => return invalid(),
    };
    let (Some(code), Some(name)) = (body["code"].as_str(), body["name"].as_str()) else {
        return invalid();
    };
    let phone = match body.get("phone") {
        None => "",
        Some(value) => match value.as_str() { Some(phone) => phone, None => return invalid() },
    };
    let memo = match body.get("memo") {
        None => "",
        Some(value) => match value.as_str() { Some(memo) => memo, None => return invalid() },
    };
    let consent = body["consent"].as_bool().unwrap_or(false);
    let version = body["consent_version"].as_str().unwrap_or_default();
    match crate::ticket::ticket_to_member(code.into(), name.into(), phone.into(), consent, version.into(), memo.into(), role, now_unix(), body.get("groups").cloned()) {
        Ok(v) => (StatusCode::OK, Json(v)),
        Err(e) => {
            let (status, code, message) = if let Some(message) = e.strip_prefix("MEMBER_INFO_OFF: ") {
                (StatusCode::FORBIDDEN, "MEMBER_INFO_OFF", message)
            } else if let Some(message) = e.strip_prefix("CONSENT_REQUIRED: ") {
                (StatusCode::BAD_REQUEST, "CONSENT_REQUIRED", message)
            } else if let Some(message) = e.strip_prefix("CONSENT_VERSION_STALE: ") {
                (StatusCode::BAD_REQUEST, "CONSENT_VERSION_STALE", message)
            } else if let Some(message) = e.strip_prefix("GROUP_INVALID: ") {
                (StatusCode::BAD_REQUEST, "GROUP_INVALID", message)
            } else if let Some(message) = e.strip_prefix("MEMO_INVALID: ") {
                (StatusCode::BAD_REQUEST, "MEMO_INVALID", message)
            } else {
                (StatusCode::BAD_REQUEST, "MEMBER_REGISTRATION_FAILED", e.as_str())
            };
            (status, Json(json!({ "error": message, "code": code })))
        }
    }
}

// 표 번호와 ROOT/M#ABCD 형식의 회원 번호를 함께 받는다.
fn member_code(code: &str) -> Option<String> {
    let code = code.trim().to_uppercase();
    if (1..=64).contains(&code.len()) && code.bytes().all(|c|
        c.is_ascii_uppercase() || c.is_ascii_digit() || b"#/._-".contains(&c)) {
        Some(code)
    } else { None }
}

fn member_api_error(status: StatusCode, code: &str, message: &str) -> (StatusCode, Json<Value>) {
    (status, Json(json!({ "error": message, "code": code })))
}

fn member_info_policy() -> Result<(), (StatusCode, Json<Value>)> {
    match crate::member_privacy::member_privacy_get() {
        Ok(policy) if policy.level == "none" => Err(member_api_error(
            StatusCode::FORBIDDEN, "MEMBER_INFO_OFF", "이 가게는 회원 정보를 받지 않습니다.")),
        Ok(_) => Ok(()),
        Err(_) => Err(member_api_error(StatusCode::INTERNAL_SERVER_ERROR,
            "MEMBER_POLICY_UNAVAILABLE", "회원 정보 설정을 읽지 못했습니다.")),
    }
}

async fn api_scan_member_info(
    State(state): State<ServerState>, headers: HeaderMap, Query(query): Query<std::collections::HashMap<String, String>>,
) -> impl IntoResponse {
    if let Err(reason) = authed_for_reason(&state, &headers, &json!({}), "/api/scan/member-info") {
        return (StatusCode::UNAUTHORIZED, Json(auth_fail_json(reason)));
    }
    if let Err(error) = member_info_policy() { return error; }
    let Some(code) = query.get("code").and_then(|code| member_code(code)) else {
        return member_api_error(StatusCode::BAD_REQUEST, "CODE_INVALID", "회원 번호를 확인해 주세요.");
    };
    match crate::pass::member_info(&code, now_unix()) {
        Ok(info) => (StatusCode::OK, Json(info)),
        Err(error) => member_api_error(StatusCode::NOT_FOUND, "NOT_MEMBER",
            error.strip_prefix("NOT_MEMBER: ").unwrap_or(&error)),
    }
}

async fn api_scan_member_memo(
    State(state): State<ServerState>, headers: HeaderMap, body: axum::body::Bytes,
) -> impl IntoResponse {
    let role = match authed_for_reason(&state, &headers, &json!({}), "/api/scan/member-memo") {
        Ok(role) => role,
        Err(reason) => return (StatusCode::UNAUTHORIZED, Json(auth_fail_json(reason))),
    };
    let invalid = || member_api_error(StatusCode::BAD_REQUEST, "MEMO_INVALID",
        "메모는 1~300자 한 줄로 적어 주세요.");
    let body: Value = match serde_json::from_slice(&body) {
        Ok(body) => body,
        Err(_) => return invalid(),
    };
    if let Err(error) = member_info_policy() { return error; }
    let (Some(code), Some(text)) = (body["code"].as_str().and_then(member_code), body["text"].as_str()) else {
        return invalid();
    };
    match crate::pass::append_memo(&code, &role, text, now_unix()) {
        Ok(memos) => (StatusCode::OK, Json(json!({ "code": code, "memos": memos }))),
        Err(error) => {
            let (code, message) = error.split_once(": ").unwrap_or(("MEMO_SAVE_FAILED", &error));
            let status = match code {
                "NOT_MEMBER" => StatusCode::NOT_FOUND,
                "MEMBER_REDACTED" => StatusCode::CONFLICT,
                "MEMO_INVALID" | "MEMO_LIMIT" => StatusCode::BAD_REQUEST,
                _ => StatusCode::INTERNAL_SERVER_ERROR,
            };
            member_api_error(status, code, message)
        }
    }
}

async fn api_scan_member_groups(
    State(state): State<ServerState>, headers: HeaderMap, body: axum::body::Bytes,
) -> impl IntoResponse {
    if let Err(reason) = authed_for_reason(&state, &headers, &json!({}), "/api/scan/member-groups") {
        return (StatusCode::UNAUTHORIZED, Json(auth_fail_json(reason)));
    }
    if let Err(error) = member_info_policy() { return error; }
    let invalid = || member_api_error(StatusCode::BAD_REQUEST, "GROUP_INVALID", "분류 입력을 확인해 주세요.");
    let body: Value = match serde_json::from_slice(&body) {
        Ok(body) => body,
        Err(_) => return invalid(),
    };
    let (Some(code), Some(groups)) = (body["code"].as_str(), body.get("groups")) else { return invalid(); };
    let groups = match crate::member_privacy::parse_member_groups(groups) {
        Ok(groups) => groups,
        Err(_) => return invalid(),
    };
    let Some(code) = member_code(code) else {
        return member_api_error(StatusCode::BAD_REQUEST, "CODE_INVALID", "회원 번호를 확인해 주세요.");
    };
    match crate::pass::assign_groups(&code, groups, now_unix()) {
        Ok(value) => (StatusCode::OK, Json(value)),
        Err(error) => {
            let (code, message) = error.split_once(": ").unwrap_or(("GROUP_SAVE_FAILED", &error));
            let status = match code {
                "NOT_MEMBER" => StatusCode::NOT_FOUND,
                "MEMBER_REDACTED" => StatusCode::CONFLICT,
                "GROUP_INVALID" => StatusCode::BAD_REQUEST,
                _ => StatusCode::INTERNAL_SERVER_ERROR,
            };
            member_api_error(status, code, message)
        }
    }
}

async fn api_scan_member_search(
    State(state): State<ServerState>, headers: HeaderMap,
    query: Result<Query<std::collections::HashMap<String, String>>, axum::extract::rejection::QueryRejection>,
) -> impl IntoResponse {
    if let Err(reason) = authed_for_reason(&state, &headers, &json!({}), "/api/scan/member-search") {
        return (StatusCode::UNAUTHORIZED, Json(auth_fail_json(reason)));
    }
    if let Err(error) = member_info_policy() { return error; }
    let Query(query) = match query {
        Ok(query) => query,
        Err(_) => return member_api_error(StatusCode::BAD_REQUEST, "QUERY_INVALID", "검색 조건을 확인해 주세요."),
    };
    match crate::pass::search_members(query.get("q").map(String::as_str).unwrap_or_default(),
        query.get("group").map(String::as_str), query.get("status").map(String::as_str), now_unix()) {
        Ok(value) => (StatusCode::OK, Json(value)),
        Err(error) => {
            if let Some(message) = error.strip_prefix("QUERY_INVALID: ") {
                member_api_error(StatusCode::BAD_REQUEST, "QUERY_INVALID", message)
            } else {
                member_api_error(StatusCode::INTERNAL_SERVER_ERROR, "MEMBER_POLICY_UNAVAILABLE", "회원 분류 설정을 읽지 못했습니다.")
            }
        }
    }
}

async fn api_scan_member_policy(
    State(state): State<ServerState>,
    headers: HeaderMap,
) -> impl IntoResponse {
    if let Err(reason) = authed_for_reason(&state, &headers, &json!({}), "/api/scan/member-policy") {
        return (StatusCode::UNAUTHORIZED, Json(auth_fail_json(reason)));
    }
    match crate::member_privacy::member_privacy_get().and_then(|policy|
        crate::member_privacy::member_groups_get().map(|groups| (policy, groups))) {
        Ok((policy, groups)) => (StatusCode::OK, Json(json!({
            "groups": groups, "level": policy.level, "retention_months": policy.retention_months,
            "consent_version": crate::member_privacy::CONSENT_VERSION,
            "consent_text": crate::member_privacy::consent_text(&policy),
        }))),
        Err(_) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({
            "error": "회원 정보 설정을 읽지 못했습니다.", "code": "MEMBER_POLICY_UNAVAILABLE"
        }))),
    }
}

// ── 봉함(직원·검표 폰) ─────────────────────────────────────────────────────
//
// RavenVault `docs/RV-shop-lan-seal-v1.md`. 폰은 토큰을 보내지 않는다 — 봉투만 보낸다.
// 여기서 열어 **기존 처리기에 그대로** 넣고, 그 답을 다시 봉해 돌려준다.

fn seal_plain_error(status: StatusCode, code: &str) -> axum::response::Response {
    (status, Json(json!({ "code": code }))).into_response()
}

async fn api_scan_sealed(
    State(state): State<ServerState>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> axum::response::Response {
    use tower::ServiceExt;
    if body.len() > crate::shopseal::MAX_ENVELOPE {
        return seal_plain_error(StatusCode::BAD_REQUEST, "SEAL_BAD");
    }
    let Ok(env) = serde_json::from_slice::<Value>(&body) else {
        return seal_plain_error(StatusCode::BAD_REQUEST, "SEAL_BAD");
    };
    let desk = match crate::shopseal::desk_key() {
        Ok(k) => k,
        Err(e) => {
            eprintln!("[shopseal] {e}");
            return seal_plain_error(StatusCode::INTERNAL_SERVER_ERROR, "SEAL_UNAVAILABLE");
        }
    };
    if !tokens_live(&state) { return seal_plain_error(StatusCode::UNAUTHORIZED, "SESSION_EXPIRED"); }
    let mut tokens = vec![("owner".to_string(), state.token.lock().map(|t| t.clone()).unwrap_or_default())];
    if let Ok(m) = state.role_tokens.lock() {
        for r in ["staff", "scanner"] {
            tokens.push((r.to_string(), m.get(r).cloned().unwrap_or_default()));
        }
    }
    let opened = match crate::shopseal::open_request(desk.secret(), &tokens, &env) {
        Ok(o) => o,
        Err(crate::shopseal::OpenFail::Malformed) => return seal_plain_error(StatusCode::BAD_REQUEST, "SEAL_BAD"),
        // 옛 401 과 같은 코드 — 폰은 「연결 QR 다시 찍기」를 안내한다.
        Err(crate::shopseal::OpenFail::NoToken) => {
            return (StatusCode::UNAUTHORIZED, Json(auth_fail_json(AuthFail::BadToken))).into_response()
        }
        Err(crate::shopseal::OpenFail::BadPlain(ctx)) => {
            return Json(crate::shopseal::seal_response(&ctx, 400, Some(&json!({ "code": "SEAL_BAD" })), None)).into_response()
        }
    };
    drop(tokens);
    let gate = {
        let mut seen = state.seal_seen.lock().unwrap_or_else(|e| e.into_inner());
        if seen.contains_key("storage-error") { Err((503,"SEAL_STORAGE")) }
        else {
            crate::shopseal::admit(&opened, crate::shopseal::now(), &mut seen).and_then(|()| {
                let bytes = serde_json::to_vec(&*seen).map_err(|_| (503,"SEAL_STORAGE"))?;
                atomic_write_0600(&replay_path(), &bytes).map_err(|_| (503,"SEAL_STORAGE"))
            })
        }
    };
    if let Err((status, code)) = gate {
        return Json(crate::shopseal::seal_response(&opened.ctx, status, Some(&json!({ "code": code })), None)).into_response();
    }
    // 안쪽 요청: 원래 Host(바깥 검문이 다시 보도록) + 맞은 토큰(이 컴퓨터 안에서만) + 봉함 표시.
    let inner_body = if opened.method == "POST" { serde_json::to_vec(&opened.body).unwrap_or_default() } else { Vec::new() };
    let mut builder = axum::http::Request::builder()
        .method(opened.method.as_str())
        .uri(opened.path.as_str())
        .header("x-playx-token", opened.token.as_str())
        .header("content-type", "application/json");
    if let Some(host) = headers.get("host") {
        builder = builder.header("host", host.clone());
    }
    let Ok(mut req) = builder.body(axum::body::Body::from(inner_body)) else {
        return Json(crate::shopseal::seal_response(&opened.ctx, 400, Some(&json!({ "code": "SEAL_BAD" })), None)).into_response();
    };
    req.extensions_mut().insert(crate::shopseal::SealedInner);
    let resp = match build_phone_router(state.clone()).oneshot(req).await {
        Ok(r) => r,
        Err(never) => match never {},
    };
    let status = resp.status().as_u16();
    let bytes = axum::body::to_bytes(resp.into_body(), 1_000_000).await.unwrap_or_default();
    let inner: Option<Value> = serde_json::from_slice(&bytes).ok();
    Json(crate::shopseal::seal_response(&opened.ctx, status, inner.as_ref(), None)).into_response()
}

/// 옛 폰(vc4)·브라우저 화면이 **평문으로** 손님 정보 길을 부르면 센다. 사장이 막기를 켰으면 막는다.
///
/// 유효한 토큰을 든 요청만 센다 — 아무나 두드린 것까지 세면 경고가 부풀어 믿을 수 없게 된다.
/// 봉함에서 풀려 들어온 안쪽 요청은 `SealedInner` 확장값이 있어 여기를 그냥 지나간다.
async fn plain_member_gate(
    State(state): State<ServerState>,
    mut req: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    let path = req.uri().path();
    let inner = req.extensions().get::<crate::shopseal::SealedInner>().is_some();
    let secret_query = req.uri().query().is_some_and(|q| q.split('&').any(|p| p.split('=').next() == Some("t")));
    let private_api = path.starts_with("/api/admin/") || path.starts_with("/api/staff/")
        || (path.starts_with("/api/scan/") && path != crate::shopseal::SEAL_PATH)
        || matches!(path, "/api/owner-ask" | "/api/keepphoto" | "/api/nostr/publish");
    if !inner && path=="/api/nostr/publish" && req.method()==axum::http::Method::POST
        && !secret_query && !req.headers().contains_key("x-playx-token") && trusted_loopback_request(&req,true) {
        req.extensions_mut().insert(LocalWalletPublish);
        return next.run(req).await;
    }
    if !inner && (private_api || req.headers().contains_key("x-playx-token") || secret_query) {
        let authenticated = role_of(&state, req.headers(), &json!({})).is_some();
        if authenticated { if let Ok(mut g) = state.plain_seen.lock() { g.0 += 1; g.1 = now_unix(); } }
        let status = if authenticated || secret_query { StatusCode::FORBIDDEN } else { StatusCode::UNAUTHORIZED };
        return (status, Json(json!({
            "error": "암호화된 연결이 필요합니다. RavenVault 폰 앱에서 이 컴퓨터의 새 연결 QR을 찍어 주세요. 브라우저에서는 HTTPS 또는 이 컴퓨터의 127.0.0.1 주소를 사용하세요.",
            "code": if authenticated || secret_query { "SEAL_REQUIRED" } else { "BAD_TOKEN" },
        }))).into_response();
    }
    next.run(req).await
}

/// 직원·검표 QR 주소. `k` 는 이 컴퓨터의 봉함 공개키 — 없으면(키를 못 읽으면) 옛 모양 그대로.
fn role_urls(ip: &str, staff_t: &str, scan_t: &str, desk_pub: Option<&str>) -> (String, String) {
    let k = desk_pub.map(|k| format!("&k={k}")).unwrap_or_default();
    (
        format!("ravenvault-shop://{ip}:{PORT}/staff#t={staff_t}{k}"),
        format!("ravenvault-shop://{ip}:{PORT}/scan#t={scan_t}{k}"),
    )
}

/// 「폰 연결」 한 QR(11-28)의 가게 칸 = 직원 연결 주소. 순수 판정:
/// 가게 서버를 켠 적이 있고(started) · 역할 열쇠가 살아 있고 · 봉함 공개키가 있고 · 폰이 닿는 주소(127.0.0.1 아님)일 때만.
/// 🔴 봉함 키(k) 없는 평문 직원 주소는 한 QR 에 섞지 않는다. 사장(admin) 주소는 어떤 경우에도 내지 않는다.
fn one_link_staff_url(started: bool, ip: &str, staff_t: &str, live: bool, desk_pub: Option<&str>) -> Option<String> {
    if !started || !live || staff_t.is_empty() || ip.is_empty() || ip == "127.0.0.1" { return None; }
    let k = desk_pub.filter(|k| k.len() == 64 && k.bytes().all(|b| b.is_ascii_hexdigit()))?;
    Some(role_urls(ip, staff_t, "", Some(k)).0)
}

/// 「폰 연결」 한 QR 이 묻는 것: 지금 쓸 수 있는 직원 연결 주소(없으면 null).
/// 🔴 읽기만 한다 — 가게 서버를 켜지 않고, 역할 열쇠를 새로 만들지 않는다(그건 「가게」 화면의 일).
#[tauri::command]
pub fn phone_staff_link(state: tauri::State<'_, ServerState>) -> Value {
    let started = state.started_ip.lock().map(|g| !g.is_empty()).unwrap_or(false);
    let staff = state.role_tokens.lock().ok().and_then(|m| m.get("staff").cloned()).unwrap_or_default();
    // 서버는 0.0.0.0 에 붙어 있으니 지금 주소로 닿는다(공유기가 주소를 바꿨어도).
    let ip = local_ip().unwrap_or_default();
    let desk_pub = crate::shopseal::desk_key().ok().map(|k| k.public_hex());
    json!({ "staff_url": one_link_staff_url(started, &ip, &staff, tokens_live(&state), desk_pub.as_deref()) })
}

/// 설정 화면: 봉함 준비 여부, 옛 평문 횟수, 막기 설정.
#[tauri::command]
pub fn shop_seal_state(state: tauri::State<'_, ServerState>) -> Value {
    let (count, last) = state.plain_seen.lock().map(|g| *g).unwrap_or((0, 0));
    json!({
        "ready": crate::shopseal::desk_key().is_ok(),
        "plain_count": count,
        "plain_last_at": last,
        "block_plain": crate::shopseal::block_plain(),
    })
}

#[tauri::command(async)]
pub fn shop_seal_block_set(on: bool) -> Result<Value, String> {
    crate::shopseal::set_block_plain(on)?;
    Ok(json!({ "block_plain": crate::shopseal::block_plain() }))
}

/// 손님·사장 화면의 길을 전부 엮는다.
///
/// 🔴 **떼어낸 이유가 있다.** axum 은 잘못된 경로를 컴파일 때가 아니라
/// 여기서, 실행 중에 거부한다(패닉). 예전에 `/{name}.webp` 한 줄 때문에
/// 손님 폰 서버가 통째로 안 켜졌고, 화면에는 시간초과만 떴다.
///
/// 함수로 두면 시험이 이걸 한 번 만들어 볼 수 있다 — 그러면 다음 사람은
/// 배포가 아니라 시험에서 걸린다.
/// regtest 판매 모의 시험 전용 — 손님 화면과 같은 라우터를 임의 포트에 띄운다.
#[cfg(feature = "regtest-harness")]
pub(crate) async fn harness_shop(shop: Value) -> (ServerState, String) {
    let st = ServerState::default();
    if let Ok(mut s) = st.shop.lock() { *s = shop; }
    restore_order_state(&st);
    let app = build_phone_router(st.clone());
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("포트");
    let url = format!("http://{}", l.local_addr().unwrap());
    tokio::spawn(async move { let _ = axum::serve(l, app.into_make_service_with_connect_info::<std::net::SocketAddr>()).await; });
    (st, url)
}
#[cfg(feature = "regtest-harness")]
pub(crate) async fn harness_sweep(st: &ServerState, deep: bool) {
    if let Ok(mut l) = st.last_sweep.lock() { *l = 0; }
    if let Ok(mut t) = st.order_times.lock() { t.clear(); }
    sweep_payments_deep(st, if deep { 3_000 } else { 100 }).await;
    crate::devfee::settle_deferred().await;
}
#[cfg(feature = "regtest-harness")]
pub(crate) fn harness_expire(st: &ServerState, address: &str) {
    if let Ok(mut u) = st.order_until.lock() { u.insert(address.into(), now_unix() - 3_600); }
}

fn build_phone_router(st: ServerState) -> axum::Router {
    let chain = crate::companion::router()
        .route("/api/chain/address", get(chain_address_route))
        .route("/api/chain/send", post(chain_send_route))
        .layer(axum::extract::DefaultBodyLimit::max(210_000))
        .layer(axum::middleware::from_fn(crate::companion::browser_boundary));
    let customer = Router::new()
        .merge(chain)
        .route("/", get(customer_page))
        // 12-02 사장 앱 안 「손님이 보는 화면」 미리보기 전용 길. 앱 창(CSP frame-src)은 이 길만 품는다 —
        // 「/」를 품으면 같은 출처의 /wallet(복구 단어를 넣는 웹 지갑)까지 앱 창 안으로 끌려올 수 있었다.
        .route("/preview/", get(preview_page))
        // 12-29 폰으로 송장 찍기(ship_box.rs). 화면은 빈 껍데기, 자료는 /ship/box 봉함 안에서만.
        .route("/ship", get(ship_page))
        .route("/ship.bundle.js", get(|| async { ([("content-type", "application/javascript; charset=utf-8")], include_str!("../../web/ship.bundle.js")) }))
        .route("/ship-sheet.bundle.js", get(|| async { ([("content-type", "application/javascript; charset=utf-8")], include_str!("../../web/ship-sheet.bundle.js")) }))
        .route("/ship/box", post(ship_box_route).layer(axum::extract::DefaultBodyLimit::max(crate::shopseal::MAX_ENVELOPE)))
        // 사진을 우리가 대신 내준다.
        //
        // IPFS 게이트웨이는 기본이 127.0.0.1 에만 묶여 있어서, 손님 폰이
        // 192.168.x.x:8080 으로 가면 연결 자체가 안 된다 — 메뉴는 뜨는데
        // 사진만 깨진 화면이 그래서 나왔다.
        //
        // 손님 컴퓨터의 IPFS 설정을 바꾸게 하는 대신 우리가 중계한다. 포트가
        // 하나로 줄고, 방화벽 구멍도 하나면 되고, 무엇보다 Cloudflare 터널로
        // 밖에서 접속한 손님에게도 사진이 간다 — 터널은 이 포트만 통과한다.
        .route("/ipfs/{*path}", get(ipfs_relay))
        // 11-28 오락실 「아무 RVN 지갑으로 한 판」 — 한 판마다 새 받는 주소(arcade_invoice). 몸은 작게.
        .route("/arcade/invoice", post(arcade_invoice_create).layer(axum::extract::DefaultBodyLimit::max(1024)))
        .route("/arcade/invoice/{addr}", get(arcade_invoice_status))
        // 12-05 「자고 있어도 팔기」 — 구매자 열람 요청 받기 · 열쇠 글 찾아가기(auto_deliver). 몸은 작게.
        .route("/lock/request", post(lock_request_route).layer(axum::extract::DefaultBodyLimit::max(crate::auto_deliver::MAX_REQUEST_BYTES)))
        .route("/lock/grant/{txid}/{lockpub}", get(lock_grant_route))
        // 손님 지갑이 쓰는 세 가지. 노드 RPC 는 여기 없다 — RPC 는 방이 없는
        // 문 하나라, 손님 폰의 URL 뒤에 가게 지갑을 두는 셈이 된다.
        // 손님 지갑. 인증 없이 — 손님에게 토큰을 요구하면 그건 주문이 아니라
        // 로그인이다. 열쇠는 브라우저 안에만 있고 서버로 오지 않는다.
        .route("/wallet", get(wallet_page))
        .route("/legacy-wallet", get(wallet_page))
        .route("/wallet-integrity.js", get(|| async { ([("content-type", "application/javascript; charset=utf-8"), ("cache-control", "no-store")], include_str!("../../web/wallet-integrity.js")) }))
        .route("/wallet-integrity.json", get(|| async { ([("content-type", "application/json"), ("cache-control", "no-store")], include_str!("../../web/wallet-integrity.json")) }))
        .route("/wallet.bundle.js", get(wallet_bundle))
        .route("/shop-seal.bundle.js", get(|| async { ([("content-type", "application/javascript; charset=utf-8")], include_str!("../../web/shop-seal.bundle.js")) }))
        .route("/api/shop", get(api_shop))
        .route("/api/ask", post(api_ask))
        .route("/api/owner-ask", post(api_owner_ask))
        .route("/api/order", post(api_order).layer(axum::extract::DefaultBodyLimit::max(32 * 1024)))
        .route("/api/qr", get(api_qr))
        .route("/i18n.js", get(api_i18n))
        .route("/ravi.js", get(api_ravi_js))
        .route("/help.js", get(api_help_js))
        .route("/report.js", get(api_report_js))
        .route("/shops.bundle.js", get(api_shops_bundle))
        .route("/tabs.js", get(api_tabs_js))
        .route("/wallet-boot.js", get(api_wallet_boot_js))
        .route("/icon.svg", get(api_icon_svg))
        .route("/favicon-32.png", get(api_icon_32))
        .route("/rvn-icon-192.png", get(api_icon_192))
        .route("/manifest.json", get(api_manifest))
        .route("/api/bug-reports", post(api_bug_reports))
        .route("/api/pins", get(api_pins))
        // 🔴 장터 사진 사본. 지갑 화면은 브라우저라 Tauri 명령을 못 쓴다 —
        //    같은 와이파이 안에서 이 길로 부른다.
        .route("/api/keepphoto", post(api_keep_photo))
        .route("/api/ai-status", get(api_ai_status))
        .route("/api/shop-history", get(api_shop_history))
        .route("/api/nostr/publish", post(api_nostr_publish))
        .route("/api/nostr/query", post(api_nostr_query))
        // 🔴 여기가 **서버 전체를 죽이고 있었다.**
        //
        //     panicked: Invalid route "/{name}.webp"
        //               Only one parameter is allowed per path segment
        //
        // axum 은 한 칸(`/` 사이)에 변수와 글자를 섞는 것을 허용하지 않는다.
        // 라우터를 만드는 도중에 패닉이 나므로 **손님 폰 서버가 아예 안 켜졌고**,
        // 그래서 손님 QR·테이블 QR·장터·메뉴판 미리보기가 전부 죽어 있었다.
        //
        // 화면에는 「20초 안에 열리지 않았습니다」만 떴다 — 패닉은 다른
        // 실타래에서 나서 그 오류가 화면까지 오지 못했다. 터미널에서 띄워
        // 보고서야 찾았다.
        //
        // 핸들러가 이미 `raven-` 접두사와 `.webp`/`.png` 를 떼어내므로,
        // 칸 하나로 받아 그 안에서 가른다.
        .route("/{name}", get(raven_face))
        .route("/shops", get(shops_page))
        .route("/api/shops", get(api_shops))
        // 🔴 장터 화면(`web/shops.html`)이 부르는 이름이 이쪽이다. 이 줄이
        // 없어서 가게 탭이 여태 「가게가 없습니다」만 그렸다 — 404 는
        // 화면에 아무 표시도 안 남기고 조용히 빈 목록이 됐다.
        .route("/api/chain/shops", get(api_shops))
        .route("/api/ipfs-kind", get(api_ipfs_kind))
        .route("/api/notices", get(api_notices))
        .route("/api/shop-profile", get(api_shop_profile))
        .route("/api/directions", get(api_directions))
        .route("/buy", get(buy_page))
        .route("/api/offer", get(api_offer))
        .route("/api/check-address", get(api_check_address))
        .route("/api/claim", post(api_claim))
        .route("/api/paid", get(api_paid))
        .route("/api/order-state", get(api_order_state))
        .route("/api/wait", get(api_wait_state).post(api_wait_add))
        .route("/api/wait/cancel", post(api_wait_cancel))
        .route("/api/ship", get(api_ship))
        .route("/api/order/got", post(api_order_got).layer(axum::extract::DefaultBodyLimit::max(1024)))
        .route("/api/question", get(api_question_view).post(api_question_add).layer(axum::extract::DefaultBodyLimit::max(8 * 1024)))
        // 손님이 고를 수 있는 시각. 담은 것에 따라 필요한 시간이 달라지므로
        // 장바구니를 통째로 받는다.
        .route("/api/slots", post(api_slots))
        // 🔴 **이 컴퓨터가 릴레이다.** 여태 남의 릴레이 세 곳에 올리기만 했다.
        // 터널을 켜면 `wss://…/relay` 로 바깥에서도 붙을 수 있고, 안 켜도
        // 가게 안에서는 돈다 — 인터넷이 끊겨도 공지가 오간다.
        // 🔴 `/relay` 로 두면 `/{name}`(라비 그림)이 먼저 삼킨다 — 실측으로
        // 404 였다. **두 칸짜리 경로**면 그 규칙에 안 걸린다.
        .route("/api/relay", get(relay_upgrade))
        .route(RELAY_HEALTH_PATHS[0], get(relay_health))
        .route(RELAY_HEALTH_PATHS[1], get(relay_health))
        // 체인 POS ③ — 매장이 보내는 봉한 매출 묶음(본점 PC 에서만 받는다. 증서 판정은 처리기 안에서).
        .route(crate::chain_sales::SALES_PATH, post(chain_sales_route)
            .layer(axum::extract::DefaultBodyLimit::max(crate::chain_sales::MAX_REQUEST_BYTES)));

    // A separate router, not a separate handler: there is no path from these
    // routes into wallet code, by construction rather than by discipline.
    let admin = Router::new()
        .route("/admin", get(admin_page))
        .route("/api/admin/status", get(admin_status))
        .route("/api/admin/orders", get(admin_orders))
        .route("/api/admin/shop", get(admin_shop))
        .route("/api/admin/publish", post(admin_publish))
        .route("/api/admin/assets", get(admin_assets))
        .route("/api/admin/ai", post(admin_ai))
        .route("/api/admin/issue", post(admin_issue))
        .route("/api/admin/state", post(admin_set_state))
        .route("/api/admin/states", get(admin_states))
        // 이 컴퓨터 탭 — 노드 상태·재시작·백업.
        .route("/api/admin/machine", get(admin_machine))
        .route("/api/admin/machine/start", post(admin_machine_start))
        .route("/api/admin/backup", post(admin_backup))
        // 폰에서 게임 올리기 — 사장 토큰 + 봉함으로 온 것만(arcade_phone.rs).
        .route("/api/admin/arcade-upload", post(admin_arcade_upload))
        // 폰에서 잠근 곡을 내 데스크탑에 두기 — 사장 토큰 + 봉함으로 온 것만(song_store.rs).
        .route("/api/admin/song-store", post(admin_song_store))
        // 직원 환불. 한도는 refund.rs 가 건다.
        .route("/api/staff/refund/limits", get(staff_refund_limits_route))
        .route("/api/staff/refund", post(staff_refund_route))
        .route("/staff", get(staff_page))
        .route("/scan", get(scan_page))
        .route("/api/scan/check", post(api_scan))
        .route("/api/scan/in", post(api_scan_in))
        // 표를 산 손님을 회원으로 올린다. 문 앞 직원이 이름을 받는 자리다.
        .route("/api/scan/member", post(api_scan_member))
        .route("/api/scan/member-info", get(api_scan_member_info))
        .route("/api/scan/member-memo", post(api_scan_member_memo))
        .route("/api/scan/member-policy", get(api_scan_member_policy))
        .route("/api/scan/member-groups", post(api_scan_member_groups))
        .route("/api/scan/member-search", get(api_scan_member_search))
        // 🔴 직원·검표 폰의 봉함 길. 토큰이 선에 안 실린다(docs/RV-shop-lan-seal-v1.md).
        .route(crate::shopseal::SEAL_PATH, post(api_scan_sealed))
        // 🔴 가게를 다른 컴퓨터로 옮기는 길. 같은 와이파이의 새 컴퓨터가
        //    여섯 자리 숫자를 들고 여기로 온다.
        //    ⚠️ 숫자가 틀리면 옛 컴퓨터가 횟수를 세고, 세 번이면 짐을 버린다.
        .route("/move/{code}", get(api_move));

    // 🔴 바깥(터널)에서 온 요청은 손님 경로만 받는다. 이 규칙을 핸들러마다 기억하게
    //    두었더니 `/api/owner-ask`·`/api/keepphoto`·`/api/bug-reports`·`/move/{code}` 가
    //    검사 없이 인터넷에 열려 있었다. 이제 라우터 한 곳에서 모든 경로에 건다.
    // 🔴 같은 와이파이 기기 복사. 켜져 있을 때만 경로가 생긴다(기본 없음). 새 포트가 아니라 이 라우터에 붙는다 —
    //    아래 두 문지기가 그대로 덮고, 바깥(터널)에서 온 `/lan/*` 은 `outside_blocked` 가 늘 막는다.
    let admin = match st.lan.router() {
        Some(lan) => admin.merge(lan.with_state::<ServerState>(())),
        None => admin,
    };
    let app = customer
        .merge(admin)
        // 안쪽(먼저 붙인 것이 안쪽): 평문 손님 정보 세기·막기 → 바깥: 문 앞 검문.
        .layer(axum::middleware::from_fn_with_state(st.clone(), plain_member_gate))
        .layer(axum::middleware::from_fn_with_state(st.clone(), outside_gate))
        .with_state(st.clone());
    app
}

fn arcade_invoice_answer(r: Result<Value, (u16, &'static str)>) -> axum::response::Response {
    let headers = [("cache-control", "no-store"), ("x-content-type-options", "nosniff")];
    match r {
        Ok(v) => (StatusCode::OK, headers, Json(v)).into_response(),
        Err((code, why)) => (StatusCode::from_u16(code).unwrap_or(StatusCode::BAD_REQUEST), headers, Json(json!({ "error": why }))).into_response(),
    }
}

/// `POST /arcade/invoice {cid}` — 한 판 청구서(arcade_invoice::create). 몸은 `{"cid": "<문서 CID>"}` 하나만.
async fn arcade_invoice_create(axum::extract::ConnectInfo(peer): axum::extract::ConnectInfo<std::net::SocketAddr>, headers: HeaderMap, body: axum::body::Bytes) -> axum::response::Response {
    let cid = serde_json::from_slice::<Value>(&body).ok()
        .filter(|v| v.as_object().is_some_and(|o| o.len() == 1))
        .and_then(|v| v.get("cid").and_then(Value::as_str).map(str::to_string));
    let Some(cid) = cid else { return arcade_invoice_answer(Err((400, "bad-body"))) };
    let key = crate::arcade_invoice::client_key(&headers, peer);
    arcade_invoice_answer(crate::arcade_invoice::create(&cid, &key).await)
}

fn lock_door_answer(r: Result<Value, (u16, &'static str)>) -> axum::response::Response {
    let headers = [("cache-control", "no-store"), ("access-control-allow-origin", "*")];
    match r {
        Ok(v) => (StatusCode::OK, headers, Json(v)).into_response(),
        Err((code, why)) => (StatusCode::from_u16(code).unwrap_or(StatusCode::BAD_REQUEST), headers, Json(json!({ "error": why }))).into_response(),
    }
}
/// `POST /lock/request` — 몸 = 열람 요청 글(RVLQ1.…) 그대로. 한도는 접속 IP 별로 센다.
async fn lock_request_route(axum::extract::ConnectInfo(peer): axum::extract::ConnectInfo<std::net::SocketAddr>, headers: HeaderMap, body: axum::body::Bytes) -> axum::response::Response {
    let Ok(text) = std::str::from_utf8(&body) else { return lock_door_answer(Err((400, "bad-request"))) };
    let client = crate::arcade_invoice::ip_key(&headers, peer);
    let text = text.to_string();
    let r = tokio::task::spawn_blocking(move || crate::auto_deliver::inbox_add(&text, &client)).await.unwrap_or(Err((500, "internal")));
    lock_door_answer(r.map(|id| json!({ "ok": true, "id": id })))
}
/// `GET /lock/grant/<txid>/<열람 공개키>` — queued · waiting · delivered(+열쇠 글) · refused(+이유).
async fn lock_grant_route(axum::extract::Path((txid, lockpub)): axum::extract::Path<(String, String)>) -> axum::response::Response {
    let r = tokio::task::spawn_blocking(move || crate::auto_deliver::grant_status(&txid, &lockpub)).await.unwrap_or(Err((500, "internal")));
    lock_door_answer(r)
}

/// `GET /arcade/invoice/<주소>` — pending · paid · short · expired.
async fn arcade_invoice_status(axum::extract::Path(addr): axum::extract::Path<String>) -> axum::response::Response {
    arcade_invoice_answer(crate::arcade_invoice::status(&addr).await)
}

/// 체인 POS ③ 매출 받기. 본문 처리는 `chain_sales::receive`(디스크·서명 확인이라 따로 떼어 돌린다).
/// 인증 전 거절 버킷 열쇠 = 터널이면 cf-connecting-ip(IP 모양일 때만), 아니면 "lan".
async fn chain_sales_route(headers: HeaderMap, body: axum::body::Bytes) -> impl IntoResponse {
    let client = headers.get("cf-connecting-ip").and_then(|v| v.to_str().ok())
        .map(|s| match s.trim().parse::<std::net::IpAddr>() { Ok(ip) => format!("cf:{ip}"), Err(_) => "cf:bad".into() })
        .unwrap_or_else(|| "lan".into());
    match tokio::task::spawn_blocking(move || crate::chain_sales::receive(&body, &client)).await {
        Ok((code, v)) => (StatusCode::from_u16(code).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR), Json(v)),
        Err(_) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "reason": "internal" }))),
    }
}

/// 문 앞 검문. 바깥(터널)에서 온 요청은 손님 길만 들어온다.
///
/// 🔴 여태 이 검사는 **각 처리기가 스스로** 불렀다. 새 길을 만들면서 한 줄을
/// 빠뜨리면 그 길은 조용히 인터넷에 열렸다(`/api/owner-ask` 가 그랬다).
/// 이제 라우터 전체에 한 번 건다. 처리기 안의 검사는 그대로 둔다 — 두 겹이다.
async fn outside_gate(
    State(state): State<ServerState>,
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    if post_gate_blocks(crate::tunnel::post_only(), req.headers(), req.uri().path()) {
        return (StatusCode::NOT_FOUND, "").into_response();
    }
    if relay_only_blocked(&state, req.headers(), req.uri().path()) {
        return (StatusCode::NOT_FOUND, "").into_response();
    }
    if outside_blocked(&state, req.headers(), req.uri().path()) {
        // 폰 앱·직원 웹은 `/api/*` 의 401 REMOTE_OFF JSON 으로 「원격 관리 꺼짐」을 안내한다.
        // 화면 길(HTML)은 사람이 읽는 글로 막는다.
        if req.uri().path().starts_with("/api/") {
            return (StatusCode::UNAUTHORIZED, Json(auth_fail_json(AuthFail::RemoteOff))).into_response();
        }
        return (StatusCode::FORBIDDEN, "이 주소는 가게 안에서만 열립니다.").into_response();
    }
    next.run(req).await
}

/// 12-06 시험 전용 실행: 같은 가게 서버(게이트웨이 포함)를 시험 포트·127.0.0.1 에만. 다른 바퀴(릴레이 저장·자동 결제·이웃 붙잡기)는 켜지 않는다.
#[cfg(feature = "test-profile")]
pub(crate) async fn serve_test(st: ServerState, port: u16) -> Result<(), String> {
    let app = build_phone_router(st);
    let l = tokio::net::TcpListener::bind(("127.0.0.1", port)).await.map_err(|e| e.to_string())?;
    axum::serve(l, app.into_make_service_with_connect_info::<std::net::SocketAddr>()).await.map_err(|e| e.to_string())
}


/// Starts the server. Returns the token and the URLs to put on screen.
///
/// Sending from the phone is deliberately absent for now. Remote spend needs a
/// second confirmation path that does not exist yet, and shipping "approve a
/// payment from your phone" without it would put the wallet one stolen token
/// away from being emptied.
#[tauri::command]
pub async fn start_phone_server(
    state: tauri::State<'_, ServerState>,
) -> Result<Value, String> {
    let credentials_renewed=renew_expired_role_tokens(&state)?;
    crate::outside::keep_server();
    let st = ServerState {
        token: state.token.clone(),
        role_tokens: state.role_tokens.clone(),
        token_expires_at: state.token_expires_at.clone(),
        shop: state.shop.clone(),
        ai: state.ai.clone(),
        order_fee: state.order_fee.clone(),
        started_ip: state.started_ip.clone(),
        shops_cache: state.shops_cache.clone(),
        ask_budget: state.ask_budget.clone(),
        offers: state.offers.clone(),
        claims: state.claims.clone(),
        sent: state.sent.clone(),
        order_state: state.order_state.clone(),
        unverified_paid: state.unverified_paid.clone(),
        order_paid_at: state.order_paid_at.clone(),
        next_ticket: state.next_ticket.clone(),
        ticket_day: state.ticket_day.clone(),
        last_sweep: state.last_sweep.clone(),
        remote_admin: state.remote_admin.clone(),
        lan: state.lan.clone(),
        order_table: state.order_table.clone(),
        order_expect: state.order_expect.clone(),
        order_until: state.order_until.clone(),
        order_times: state.order_times.clone(),
        seal_seen: state.seal_seen.clone(),
        plain_seen: state.plain_seen.clone(),
    };
    let owner_token = st.token.lock().map(|t| t.clone()).unwrap_or_default();
    if owner_token.is_empty() {
        return Err("이 컴퓨터에서 안전한 임의 값을 만들지 못해 원격 접속을 켜지 않았습니다.".into());
    }

    // 같은 와이파이 기기 복사: 스위치(lan/settings.json 의 lanSync 불리언 true)가 켜져 있을 때만 붙는다. 기본 꺼짐.
    // 꺼져 있으면 열쇠 파일을 읽지 않는다. 결과는 `lan_sync_status` 로 화면에 정직하게 보인다.
    let _ = crate::lan_mount::arm_from_disk(&st.lan);
    let app = build_phone_router(st.clone());

    // 이 컴퓨터의 릴레이가 **정말로** 듣고 있는가. 아래 세 갈래 중 하나로만 켜진다.
    // 이 프로세스가 이미 쥐고 있으면 내리지 않는다(LISTENING_HERE 설명).
    // 우체국만 있는 작은 서버가 같은 포트를 쥐고 있으면 먼저 내린다 — 안 그러면 가게 화면이 404 로 뜬다.
    let turn = SERVER_TURN.lock().await;
    take_down(&POST_SERVER).await;
    relay_before_bind(&LISTENING_HERE, &RELAY_LIVE);

    // 이미 우리가 듣고 있으면 그건 실패가 아니라 "이미 켜져 있음"이다.
    //
    // 두 번 누르거나 앱이 다시 그릴 때마다 여기로 오는데, 그때 "Address already
    // in use" 를 그대로 보여 주면 화면에는 [켜짐] 옆에 빨간 오류가 같이 뜬다.
    // 사장은 켜진 것을 고장으로 읽는다.
    // 🔴 어디서 멈추는지 몰라 20초 시간제한에만 걸리고 있었다. 단계마다
    // 남긴다 — 사장 화면에는 안 보이지만, 「문제 알리기」에 붙어 나온다.
    eprintln!("[phone] bind 시작 {PORT}");
    match tokio::net::TcpListener::bind(("0.0.0.0", PORT)).await {
        Ok(listener) => {
            relay_listening(&LISTENING_HERE, &RELAY_LIVE, true);
            let h = tokio::spawn(async move {
                let _ = axum::serve(listener, app.into_make_service_with_connect_info::<std::net::SocketAddr>()).await;
                relay_listening(&LISTENING_HERE, &RELAY_LIVE, false);
            });
            *SHOP_SERVER.lock().unwrap_or_else(|e| e.into_inner()) = Some(h);
        }
        // 우리 프로세스가 이미 듣고 있다 — 자기 자신에게 물을 것 없이 켜져 있음이다.
        Err(e) if e.kind() == std::io::ErrorKind::AddrInUse && LISTENING_HERE.load(Ordering::SeqCst) => {
            RELAY_LIVE.store(true, Ordering::Relaxed);
        }
        Err(e) if e.kind() == std::io::ErrorKind::AddrInUse => {
            // 우리가 아니라 남이 쓰고 있을 수도 있다. 우리 화면이 응답하는지
            // 물어보고, 응답하면 그대로 쓴다.
            let ours = reqwest::Client::new()
                .get(format!("http://127.0.0.1:{PORT}/api/shop"))
                .timeout(std::time::Duration::from_secs(2))
                .send()
                .await
                .map(|r| r.status().is_success())
                .unwrap_or(false);
            if !ours {
                return Err(format!(
                    "{PORT} 포트를 다른 프로그램이 쓰고 있습니다. 그 프로그램을 끄고 다시 켜세요."
                ));
            }
            // 🔴 손님 화면이 답한다고 **릴레이까지** 우리 것은 아니다. 포트를
            // 쥔 것이 옛 버전이면 `/api/relay` 는 404 다. 물어보고 적는다.
            let relay_ok = reqwest::Client::new()
                .get(format!("http://127.0.0.1:{PORT}/api/relay"))
                .timeout(std::time::Duration::from_secs(2))
                .send()
                .await
                .map(|r| r.status().as_u16() != 404)
                .unwrap_or(false);
            RELAY_LIVE.store(relay_ok, Ordering::Relaxed);
        }
        Err(e) => return Err(format!("{PORT} 포트를 열지 못했습니다: {e}")),
    }
    drop(turn);

    eprintln!("[phone] bind 끝, 주소 읽는 중");
    // 릴레이가 받은 것을 5초에 한 번 디스크에 내린다.
    crate::relay::start_saver();
    crate::relay::start_own_backup();
    crate::post_core::on_server_start();
    // 🔴 밀린 개발비를 **사장이 안 눌러도** 스스로 보낸다. 지갑이 풀려 있는
    //    순간에만 나가고, 암호는 어디에도 안 적는다.
    crate::devfee::start_auto_pay();
    // 🔴 파일 지키기도 같이 켠다. 이건 **지갑을 안 여는** 일이라 자동이
    //    안전하다 — 오늘 가게 사진이 사라진 것의 처방이다.
    crate::peers::start_auto_pin();
    // 🔴 **켤 때 한 번 쓴다.** 되돌리기가 풀어 놓은 것을 안 치우던 시절에
    //    남은 것들이 있다 — 실측으로 일주일 넘게 **잠금 풀린 지갑과 간판
    //    열쇠**가 놓여 있었다. 이미 판올림한 사람의 컴퓨터에서도 지워야
    //    한다. 고친 뒤부터만 안 쌓이게 하는 것으로는 모자란다.
    crate::recover::청소();
    // 🔴 **재시작 전에 결제한 손님을 잃지 않는다.** 어느 주소가 어느
    //    주문인지는 체인에 안 적혀 있다 — 우리 파일에만 있다. 안 되읽으면
    //    그 손님의 물건이 자동으로 안 나간다.
    match restore_orders(&st) {
        Ok(v) => {
            let n = v.get("orders").and_then(Value::as_array).map(|a| a.len()).unwrap_or(0);
            if n > 0 {
                eprintln!("[phone] 지난 주문 {n}건을 되읽었습니다");
            }
        }
        // 못 읽어도 서버는 켠다. 장사를 멈추는 것이 더 나쁘다.
        Err(e) => eprintln!("[phone] 지난 주문을 못 읽었습니다: {e}"),
    }
    // 재시작 전 주문 상태도 되읽는다.
    restore_order_state(&st);
    // RV6 폰 연결(연결한 적이 있을 때만 장부를 연다).
    crate::pairing::net::start();
    // 11-28 오락실 한 판 청구서: 남은 일(늦게 온 돈·수수료·매출장부)이 있으면 15초마다 본다.
    crate::arcade_invoice::start();

    let ip = local_ip().unwrap_or_else(|| "127.0.0.1".into());
    // QR 에 박히는 값을 기억해 둔다. 나중에 「바뀌었다」를 말하려면 필요하다.
    if let Ok(mut g) = st.started_ip.lock() {
        *g = ip.clone();
    }
    // 역할 토큰을 먼저 꺼낸다 — json! 매크로 안에서는 블록을 쓸 수 없다.
    eprintln!("[phone] 주소 {ip}, 토큰 읽는 중");
    let (staff_t, scan_t) = st
        .role_tokens
        .lock()
        .map(|m| {
            (
                m.get("staff").cloned().unwrap_or_default(),
                m.get("scanner").cloned().unwrap_or_default(),
            )
        })
        .unwrap_or_default();

    // 봉함 공개키. 못 읽으면 QR 은 옛 모양이고, 새 폰은 회원 기능을 거절한다(평문으로 안 보낸다).
    let desk_pub = match crate::shopseal::desk_key() {
        Ok(k) => Some(k.public_hex()),
        Err(e) => {
            eprintln!("[phone] 봉함 키 없음: {e}");
            None
        }
    };
    let (staff_url, scan_url) = role_urls(&ip, &staff_t, &scan_t, desk_pub.as_deref());
    Ok(json!({
        "running": true,
        "port": PORT,
        "customer_url": format!("http://{ip}:{PORT}/"),
        "platform_url": format!("http://{ip}:{PORT}/shops"),
        "staff_url": staff_url,
        "credentials_renewed": credentials_renewed,
        "connection_note": if credentials_renewed { "연결 열쇠가 만료되어 새로 만들었습니다. RavenVault 폰 앱에서 새 QR을 다시 찍어 주세요." } else { "" },
        "scan_url": scan_url,
        "admin_url": format!("ravenvault-shop://{ip}:{PORT}/admin#t={owner_token}{}", desk_pub.as_deref().map(|k| format!("&k={k}")).unwrap_or_default()),
        "ip": ip,
    }))
}

/// This machine's address on the local network.
///
/// Found by asking the OS which interface it would use to reach the outside
/// world, without sending anything: a connected UDP socket only records a
/// destination, it does not transmit.
/// 손님 QR 이 가리키는 주소가 아직 맞나.
///
/// 🔴 **이 컴퓨터의 주소는 조용히 바뀐다.** 공유기를 재부팅하거나, 인터넷이
/// 죽어 폰 핫스팟으로 넘기거나, 그냥 임대 기간이 끝나도 바뀐다.
///
/// 그런데 서버는 `0.0.0.0` 에 붙어 있어서 **계속 살아 있다.** 사장 화면에는
/// 아무 오류도 안 뜬다. 테이블에 붙여 둔 QR 만 죽는다 — 그리고 그건 손님이
/// 폰을 들이대 봐야 안다. 사장은 「오늘 왜 주문이 없지」로 겪는다.
///
/// 그래서 지금 주소를 다시 읽어, 서버를 켤 때의 주소와 다르면 말해 준다.
/// 고치는 것은 QR 을 다시 뽑는 것뿐이라, 알기만 하면 5분이면 끝난다.
/// 지금 이 컴퓨터의 주소. QR 을 그릴 때마다 다시 읽는다.
///
/// 🔴 서버를 켤 때 잡은 값을 계속 쓰면, 공유기가 새 주소를 준 뒤에 그린 QR 이
/// **죽은 주소를 가리킨다.** 실제로 그랬다 — QR 은 .58, 컴퓨터는 .57.
#[tauri::command(async)]
pub fn now_ip() -> String {
    // 폰은 전부 와이파이다. QR 에는 그 주소가 들어가야 한다.
    all_local_ips()
        .into_iter()
        .next()
        .unwrap_or_else(|| "127.0.0.1".into())
}

#[tauri::command]
pub fn address_check(state: tauri::State<'_, ServerState>) -> Value {
    let now = local_ip().unwrap_or_else(|| "127.0.0.1".into());
    let started = state
        .started_ip
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();
    json!({
        "now": now,
        "printed": started,
        // 서버를 아직 안 켰으면 비교할 것이 없다. 「바뀌었다」고 말하면 안 된다.
        "changed": !started.is_empty() && started != "127.0.0.1" && started != now,
    })
}

/// 이 컴퓨터가 **집 안 망에서 가진 주소 전부.**
///
/// 🔴 `local_ip()` 는 「8.8.8.8 로 나가는 길」 하나만 고른다. 그런데 계산대
/// 컴퓨터에는 랜선과 와이파이가 **둘 다** 꽂혀 있는 일이 흔하고, 그때 고른
/// 하나가 손님 폰과 다른 망일 수 있다.
///
/// 실제로 그랬다 — 이 컴퓨터는 en0 에 192.168.1.57(와이파이), en6 에
/// 192.168.1.58(랜선)을 가지고 있었고, 기본 경로가 랜선이라 QR 에는 .58 이
/// 박혔다. 폰은 와이파이에 있어서 그 주소에 닿지 못했고, 화면에는 아무
/// 설명도 없었다.
///
/// 그래서 **하나를 고르지 않고 전부 보여 준다.** 어느 것이 맞는지는 이
/// 컴퓨터가 알 수 없고, 폰을 들고 있는 사람은 한 번 눌러 보면 안다.
#[tauri::command(async)]
pub fn all_local_ips() -> Vec<String> {
    // 🔴 윈도우에는 ifconfig·ip 가 없어 늘 `local_ip()` 하나로 떨어졌다.
    //    `ipconfig` 를 창 없이 읽어, 아래 해석기가 아는 `inet <주소>` 줄로 바꾼다.
    //    「IPv4」 글자는 한국어·영어 윈도우 모두 그대로 나온다.
    #[cfg(target_os = "windows")]
    let out = crate::quiet::cmd("ipconfig").output().map(|o| {
        let raw = String::from_utf8_lossy(&o.stdout).to_string();
        let mut lines = String::new();
        for l in raw.lines().filter(|l| l.contains("IPv4")) {
            if let Some(v) = l.rsplit(':').next() {
                let ip = v.trim().trim_end_matches("(Preferred)").trim_end_matches("(기본 설정)").trim();
                lines.push_str("inet ");
                lines.push_str(ip);
                lines.push('\n');
            }
        }
        std::process::Output { status: o.status, stdout: lines.into_bytes(), stderr: Vec::new() }
    });
    #[cfg(not(target_os = "windows"))]
    let out = std::process::Command::new("/sbin/ifconfig")
        .output()
        .or_else(|_| std::process::Command::new("ip").arg("addr").output());
    let text = match out {
        Ok(o) => String::from_utf8_lossy(&o.stdout).to_string(),
        Err(_) => return local_ip().into_iter().collect(),
    };

    let mut ips: Vec<String> = Vec::new();
    for line in text.lines() {
        let line = line.trim();
        let rest = line
            .strip_prefix("inet ")
            .or_else(|| line.strip_prefix("inet addr:"));
        let Some(rest) = rest else { continue };
        let ip = rest
            .split_whitespace()
            .next()
            .unwrap_or("")
            .split('/')
            .next()
            .unwrap_or("");
        // 집 안 망만. 공인 주소나 127.0.0.1 은 손님 폰이 쓸 수 없다.
        let priv_net = ip.starts_with("192.168.")
            || ip.starts_with("10.")
            || (ip.starts_with("172.")
                && ip
                    .split('.')
                    .nth(1)
                    .and_then(|s| s.parse::<u8>().ok())
                    .map(|n| (16..=31).contains(&n))
                    .unwrap_or(false));
        if priv_net && !ips.contains(&ip.to_string()) {
            ips.push(ip.to_string());
        }
    }
    // 🔴 **와이파이 주소를 맨 앞에 둔다.**
    //
    // 「기본 경로로 나가는 주소」를 고르면 안 된다. 가게 계산대에는 랜선과
    // 와이파이가 **둘 다** 꽂혀 있는 것이 보통이고, 인터넷은 대개 랜선으로
    // 나간다. 그런데 **사장·직원·손님 폰은 전부 와이파이**다.
    //
    // 실제로 그래서 QR 이 죽어 있었다 — 랜선 주소(.58)가 박혔고 폰은
    // 와이파이(.57 망)에 있었다. 아무 설명 없이 안 열렸다.
    //
    // 어느 것이 와이파이인지는 장치 이름으로 안다. 맥은 `en0`, 리눅스는
    // `wl…`(wlan0·wlp3s0). 못 가리면 기본 경로 것을 쓴다.
    if let Some(w) = wifi_ip(&text) {
        if let Some(i) = ips.iter().position(|x| *x == w) {
            ips.swap(0, i);
        }
    } else if let Some(first) = local_ip() {
        if let Some(i) = ips.iter().position(|x| *x == first) {
            ips.swap(0, i);
        }
    }
    if ips.is_empty() {
        ips.extend(local_ip());
    }
    ips
}

/// 와이파이 장치에 붙은 주소.
///
/// 🔴 폰은 전부 와이파이로 붙는다 — 사장도, 직원도, 손님도. 랜선 주소를
/// QR 에 박으면 그 QR 은 아무 폰에서도 안 열린다.
///
/// 맥은 내장 와이파이가 `en0` 이다. 리눅스는 `wlan0`·`wlp3s0` 처럼 `wl` 로
/// 시작한다. 이름으로 못 가리면 `None` 을 돌려주고, 부르는 쪽이 기본 경로
/// 것을 쓴다 — 틀린 것을 우기는 것보다 낫다.
fn wifi_ip(ifconfig: &str) -> Option<String> {
    let mut cur = String::new();
    let mut wifi = false;
    for line in ifconfig.lines() {
        if !line.starts_with(char::is_whitespace) && line.contains(':') {
            cur = line.split(':').next().unwrap_or("").trim().to_string();
            // 맥의 내장 와이파이는 en0. 리눅스는 wl 로 시작한다.
            wifi = cur == "en0" || cur.starts_with("wl");
            continue;
        }
        if !wifi {
            continue;
        }
        let line = line.trim();
        if let Some(rest) = line.strip_prefix("inet ") {
            let ip = rest.split_whitespace().next().unwrap_or("");
            if ip.starts_with("192.168.") || ip.starts_with("10.") || ip.starts_with("172.") {
                return Some(ip.to_string());
            }
        }
    }
    None
}

/// RV6 폰 연결 QR 의 `l`(같은 Wi-Fi 직통) 주소에 쓴다.
pub(crate) fn lan_ip() -> Option<String> {
    local_ip()
}

fn local_ip() -> Option<String> {
    let sock = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    sock.connect("8.8.8.8:80").ok()?;
    Some(sock.local_addr().ok()?.ip().to_string())
}

/// Publishes a listing so the sale page can serve it.
#[tauri::command]
pub fn publish_offer(
    state: tauri::State<'_, ServerState>,
    id: String,
    offer: Value,
) -> Result<(), String> {
    state
        .offers
        .lock()
        .map_err(|_| "잠금 실패")?
        .insert(id, offer);
    Ok(())
}

/// Takes a listing down. The link stops working; nothing already paid is lost.
#[tauri::command]
pub fn withdraw_offer(state: tauri::State<'_, ServerState>, id: String) -> Result<(), String> {
    state.offers.lock().map_err(|_| "잠금 실패")?.remove(&id);
    Ok(())
}

/// Buyers who paid and are waiting, in the shape `auto_fulfil` expects.
#[tauri::command]
pub fn pending_claims(state: tauri::State<'_, ServerState>) -> Result<Value, String> {
    Ok(json!({ "claims": pending_orders(&state)? }))
}

pub(crate) fn pending_orders(state: &ServerState) -> Result<Vec<crate::auto::AutoOffer>, String> {
    let claims = state.claims.lock().map_err(|_| "잠금 실패")?;
    let offers = state.offers.lock().map_err(|_| "잠금 실패")?;
    let sent = state.sent.lock().map_err(|_| "잠금 실패")?;

    Ok(claims.iter()
        .filter(|(addr, _)| !sent.contains(*addr))
        .filter_map(|(addr, (id, to))| {
            let o = offers.get(id)?;
            Some(crate::auto::AutoOffer {
                asset: o.get("asset")?.as_str()?.to_owned(),
                qty: o.get("qty")?.as_f64()?,
                address: addr.clone(),
                deliver_to: to.clone(),
                daily_cap: o.get("daily_cap").and_then(Value::as_f64).unwrap_or(0.0),
                rvn: o.get("rvn").and_then(Value::as_f64).unwrap_or(0.0),
            })
        })
        .collect())
}

/// 카운터 주문 상태와 번호표를 재시작 뒤에도 기억한다.
fn order_state_path() -> std::path::PathBuf {
    crate::paths::app_file("order-state.json")
}

#[derive(serde::Serialize, serde::Deserialize)]
struct SavedOrderState {
    version: u32,
    saved_at: i64,
    next_ticket: u32,
    ticket_day: i64,
    orders: Vec<SavedOrder>,
}

#[derive(serde::Serialize, serde::Deserialize)]
struct SavedOrder {
    address: String,
    state: String,
    at: i64,
    ticket: u32,
    table: Option<String>,
    expect: Option<f64>,
    until: Option<i64>,
    fee: Option<f64>,
    paid_at: Option<i64>,
}

// 같은 임시 파일을 동시에 덮어쓰거나 옛 스냅샷이 나중에 저장되는 것을 막는다.
static ORDER_STATE_SAVE: Mutex<()> = Mutex::new(());

fn persist_order_state(state: &ServerState) {
    let _save = ORDER_STATE_SAVE.lock().unwrap_or_else(|e| e.into_inner());
    let now = now_unix();
    // 주문 생성 쪽은 부가 정보 → 상태 순서로 잠그기도 하므로,
    // 각 표를 복사하고 잠금을 놓은 뒤 다음 표를 읽는다.
    let orders = state
        .order_state
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    let tables = state
        .order_table
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    let expects = state
        .order_expect
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    let untils = state
        .order_until
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    let fees = state
        .order_fee
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    let paid_ats = state
        .order_paid_at
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    // next_ticket() 과 같은 순서로 읽어 날짜와 다음 번호를 한 쌍으로 보존한다.
    let day = state.ticket_day.lock().unwrap_or_else(|e| e.into_inner());
    let next = state.next_ticket.lock().unwrap_or_else(|e| e.into_inner());
    let doc = SavedOrderState {
        version: 1,
        saved_at: now,
        next_ticket: *next,
        ticket_day: *day,
        orders: orders
            .into_iter()
            .filter(|(_, (s, at, _))| s != "done" || now.saturating_sub(*at) <= 7 * 86_400)
            .map(|(address, (state, at, ticket))| SavedOrder {
                table: tables.get(&address).cloned(),
                expect: expects.get(&address).copied(),
                until: untils.get(&address).copied(),
                fee: fees.get(&address).copied(),
                paid_at: paid_ats.get(&address).copied(),
                address,
                state,
                at,
                ticket,
            })
            .collect(),
    };
    drop(next);
    drop(day);
    let path = order_state_path();
    if let Ok(bytes) = serde_json::to_vec_pretty(&doc) {
        let _ = atomic_write_0600(&path, &bytes);
    }
}

fn restore_order_state(state: &ServerState) {
    let path = order_state_path();
    let Ok(bytes) = std::fs::read(&path) else {
        return;
    };
    let doc: SavedOrderState = match serde_json::from_slice(&bytes) {
        Ok(doc) => doc,
        Err(_) => {
            let corrupt = path.with_extension(format!("json.corrupt-{}", now_unix()));
            let _ = std::fs::rename(&path, corrupt);
            eprintln!("[phone] 주문 상태 파일이 손상되어 별도 보존하고 빈 상태로 시작합니다");
            return;
        }
    };
    *state.next_ticket.lock().unwrap_or_else(|e| e.into_inner()) = doc.next_ticket;
    *state.ticket_day.lock().unwrap_or_else(|e| e.into_inner()) = doc.ticket_day;
    for row in doc.orders {
        let mut unverified = false;
        if STATES.contains(&row.state.as_str()) {
            let near = row.paid_at.unwrap_or(row.at);
            if !crate::ledger::was_sold_near(&row.address, near) {
                unverified = true;
                let prefix: String = row.address.chars().take(8).collect();
                eprintln!("[phone] 주문 {prefix}… 를 {} 로 복원했지만 장부에서 못 찾아 unverified 로 남깁니다", row.state);
            }
        } else if ![WAITING, SHORT, EXPIRED].contains(&row.state.as_str()) {
            continue;
        }
        state
            .order_state
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(row.address.clone(), (row.state, row.at, row.ticket));
        if let Some(v) = row.table {
            state
                .order_table
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .insert(row.address.clone(), v);
        }
        if let Some(v) = row.expect {
            state
                .order_expect
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .insert(row.address.clone(), v);
        }
        if let Some(v) = row.until {
            state
                .order_until
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .insert(row.address.clone(), v);
        }
        if let Some(v) = row.fee {
            state
                .order_fee
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .insert(row.address.clone(), v);
        }
        if unverified {
            state.unverified_paid.lock().unwrap_or_else(|e| e.into_inner())
                .insert(row.address.clone());
        }
        if let Some(v) = row.paid_at {
            state.order_paid_at.lock().unwrap_or_else(|e| e.into_inner())
                .insert(row.address, v);
        }
    }
}

/// Where the buyer's orders live between restarts.
fn orders_path() -> std::path::PathBuf {
    crate::paths::app_file("orders.json")
}

/// Saves the one thing the chain cannot tell us: where each buyer wants their
/// asset delivered.
///
/// Deliberately does NOT record "already sent". That is a claim the chain can
/// answer for itself, and a file that says it when the chain disagrees is how
/// a paying customer gets nothing — or gets served twice.
fn persist_orders(state: &ServerState) {
    let claims = match state.claims.lock() {
        Ok(c) => c,
        Err(_) => return,
    };
    let offers = state.offers.lock().ok();
    let rows: Vec<Value> = claims
        .iter()
        .map(|(addr, (id, to))| {
            let asset = offers
                .as_ref()
                .and_then(|o| o.get(id))
                .and_then(|o| o.get("asset"))
                .cloned()
                .unwrap_or(Value::Null);
            json!({ "address": addr, "id": id, "deliver_to": to, "asset": asset })
        })
        .collect();

    if let Some(dir) = orders_path().parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    if let Ok(bytes) = serde_json::to_vec_pretty(&json!({ "orders": rows })) {
        let _ = std::fs::write(orders_path(), bytes);
    }
}

/// Reads them back on startup so a buyer who paid before a restart is not lost.
///
/// 🔴 **여태 아무도 안 불렀다.** 함수도 시험도 있는데 부르는 곳이 한 곳도
///    없어서, 노드를 껐다 켜면 **어느 주소가 어느 주문인지 잊었다.** 그
///    직전에 결제한 손님은 돈은 체인에 남는데 물건이 자동으로 안 나간다 —
///    이 함수가 막으려던 바로 그 일이 계속 일어나고 있었다.
///    이제 손님 폰 서버를 켤 때 스스로 부른다(`start_phone_server`).
#[tauri::command]
pub fn load_orders(state: tauri::State<'_, ServerState>) -> Result<Value, String> {
    restore_orders(&state)
}

/// 위와 같은 일. 화면이 아니라 **우리 코드가** 부를 수 있게 나눠 둔다 —
/// `tauri::State` 는 명령 밖에서 못 만든다.
fn restore_orders(state: &ServerState) -> Result<Value, String> {
    let raw = match std::fs::read_to_string(orders_path()) {
        Ok(r) => r,
        Err(_) => return Ok(json!({ "orders": [] })),
    };
    let doc: Value = serde_json::from_str(&raw).unwrap_or(json!({}));
    let rows = doc.get("orders").cloned().unwrap_or(json!([]));

    if let Ok(mut claims) = state.claims.lock() {
        for r in rows.as_array().cloned().unwrap_or_default() {
            let (Some(a), Some(id), Some(to)) = (
                r.get("address").and_then(Value::as_str),
                r.get("id").and_then(Value::as_str),
                r.get("deliver_to").and_then(Value::as_str),
            ) else {
                continue;
            };
            claims.insert(a.to_string(), (id.to_string(), to.to_string()));
        }
    }
    Ok(json!({ "orders": rows }))
}

/// Records that a buyer's asset has gone out, so the page can say so and the
/// same payment is never filled twice.
#[tauri::command]
pub fn mark_sent(state: tauri::State<'_, ServerState>, addresses: Vec<String>) -> Result<(), String> {
    let mut s = state.sent.lock().map_err(|_| "잠금 실패")?;
    for a in addresses {
        // 디스크에도 남긴다. 이 집합만 있으면 앱을 다시 켤 때 기억이 사라지고,
        // 지갑에는 그 결제가 아직 최근 200건 안에 남아 있어서 같은 주문에
        // 자산이 한 번 더 나간다. 자동 발송(auto.rs)과 같은 파일을 쓴다 —
        // 중복 방지 기록이 두 벌이면 두 벌 다 맞아야 하고, 그건 한 벌만
        // 맞으면 되는 것보다 반드시 나쁘다.
        crate::auto::mark_filled(&a);
        s.insert(a);
    }
    Ok(())
}

/// 이 컴퓨터의 오늘(YYYYMMDD).
pub fn today_local() -> i64 {
    crate::ledger::local_ymd(now_unix(), local_tz_offset_min())
}

/// Publishes what the customer page shows, and which provider answers.
#[tauri::command]
pub fn publish_shop(
    state: tauri::State<'_, ServerState>,
    shop: Value,
    ai_provider: String,
) -> Result<(), String> {
    let mut shop = shop;
    {
        let live = state.shop.lock().ok().and_then(|s| s.get("menu").cloned()).unwrap_or(Value::Null);
        if let Some(menu) = shop.get_mut("menu") {
            crate::stock::merge_seen(menu, &live);
        }
        // 저장이 막힌 메뉴를 손님 화면에만 올려 두면 옛 이름의 명단과 따로 팔린다.
        crate::groupbuy::guard_save(&live, shop.get("menu").unwrap_or(&Value::Null))?;
    }
    *state.shop.lock().map_err(|_| "잠금 실패")? = shop;
    *state.ai.lock().map_err(|_| "잠금 실패")? = ai_provider;
    Ok(())
}

/// Order states, for the desktop screen.
#[tauri::command]
pub fn order_states(state: tauri::State<'_, ServerState>) -> Result<Value, String> {
    let m = state.order_state.lock().map_err(|_| "잠금 실패")?;
    let rows: Vec<Value> = m
        .iter()
        .map(|(addr, (s, at, t))| json!({ "address": addr, "state": s, "at": at, "ticket": t }))
        .collect();
    Ok(json!({ "orders": rows }))
}

/// Moves an order along from the desktop.
#[tauri::command]
pub fn set_order_state(
    state: tauri::State<'_, ServerState>,
    address: String,
    new_state: String,
) -> Result<u32, String> {
    if !STATES.contains(&new_state.as_str()) {
        return Err("알 수 없는 상태입니다.".into());
    }
    let mut m = state.order_state.lock().map_err(|_| "잠금 실패")?;
    // 🔴 결제가 확인된 주문만 옮긴다. 확인 없이 상태만 넣으면 매출·재고·이용권·1% 가 통째로 빠진다.
    let ticket = match m.get(&address) {
        Some((s, _, t)) if STATES.contains(&s.as_str()) => *t,
        _ => return Err("결제가 확인된 주문만 옮길 수 있어요. 「확인이 필요한 돈」을 먼저 봐 주세요.".into()),
    };
    let done = (new_state == "done").then(|| address.clone());
    m.insert(address, (new_state, now_unix(), ticket));
    drop(m);
    if let Some(a) = done {
        crate::order_desk::close(&a);
    }
    persist_order_state(&state);
    Ok(ticket)
}

/// Issues a fresh token for one role, invalidating the old one.
///
/// This is how a staff phone that walked out of the building is dealt with:
/// rotate that role, hand the new QR to whoever is still here, and the counter
/// never stops.
#[tauri::command]
pub fn rotate_role_token(state: tauri::State<'_, ServerState>, role: String) -> Result<(), String> {
    if !["staff", "scanner"].contains(&role.as_str()) {
        return Err("이 역할은 새로 만들 수 없습니다.".into());
    }
    let owner = state.token.lock().map_err(|_| "잠금 실패")?;
    let mut roles = state.role_tokens.lock().map_err(|_| "잠금 실패")?;
    let mut next = roles.clone(); next.insert(role, random_token());
    save_tokens(&owner, &next).map_err(|_| "새 연결 열쇠를 저장하지 못해 기존 연결을 바꾸지 않았습니다. 저장소를 확인한 뒤 다시 끊어 주세요.")?;
    *roles = next;
    *state.token_expires_at.lock().map_err(|_| "잠금 실패")? = stored_token_expiry().unwrap_or(0);
    Ok(())
}

/// Whether the till and staff screens answer requests from the internet.
///
/// Split from the tunnel switch on purpose. Opening a public address and handing
/// the shop's own tools to the public are two different decisions, and merging
/// them means the second one gets made by accident while making the first.
/// Off by default; the customer side is unaffected either way.
#[tauri::command]
pub fn remote_admin_get(state: tauri::State<'_, ServerState>) -> bool {
    state.remote_admin.lock().map(|v| *v).unwrap_or(false)
}

#[tauri::command]
pub fn remote_admin_set(state: tauri::State<'_, ServerState>, on: bool) -> Result<Value, String> {
    *state.remote_admin.lock().map_err(|_| "잠금 실패")? = on;
    Ok(json!({
        "on": on,
        "note": if on {
            "이제 바깥 주소로도 계산대·직원 화면이 열립니다. 폰을 잃어버리면 「모든 폰 로그아웃」을 누르세요."
        } else {
            "바깥 주소로는 손님 화면만 열립니다. 계산대와 직원 화면은 가게 안에서만 열립니다."
        },
    }))
}

/// Cuts off every phone at once — the lost-phone button.
///
/// Rotates the owner token as well as the staff ones. A phone in a taxi carries
/// a URL that opens the shop screen: orders, states, doors. Changing the tokens
/// makes that URL dead in the time it takes to press this, and no chain
/// transaction is involved because none of it ever touched the chain.
///
/// It logs out the shop's own phones too, which is why it says so and why the
/// fresh QR codes come back in the same result.
#[tauri::command]
pub fn logout_all_phones(state: tauri::State<'_, ServerState>) -> Result<Value, String> {
    let mut owner = state.token.lock().map_err(|_| "잠금 실패")?;
    let mut roles = state.role_tokens.lock().map_err(|_| "잠금 실패")?;
    let fresh = random_token();
    let next = ["staff", "scanner"].into_iter().map(|r| (r.to_string(), random_token())).collect();
    save_tokens(&fresh, &next).map_err(|_| "새 연결 열쇠를 저장하지 못해 로그아웃을 완료하지 않았습니다. 저장소를 확인한 뒤 다시 끊어 주세요.")?;
    *owner = fresh; *roles = next;
    *state.token_expires_at.lock().map_err(|_| "잠금 실패")? = stored_token_expiry().unwrap_or(0);
    Ok(json!({
        "done": true,
        "message": "모든 폰이 끊겼습니다. 잃어버린 폰의 주소는 이제 열리지 않습니다.",
        "next": "직원 폰과 사장 폰에 새 QR을 다시 찍어 주세요.",
    }))
}

/// An SVG QR code for a URL, so the owner points a phone instead of typing an
/// IP address and a 64-character token.
#[tauri::command(async)]
pub fn qr_svg(text: String) -> Result<String, String> {
    use qrcode::{render::svg, QrCode};
    let code = QrCode::new(text.as_bytes()).map_err(|e| format!("QR을 만들지 못했습니다: {e}"))?;
    Ok(code
        .render::<svg::Color>()
        .min_dimensions(220, 220)
        .dark_color(svg::Color("#111111"))
        .light_color(svg::Color("#ffffff"))
        .build())
}

impl ServerState {
    /// 같은 와이파이 기기 복사 칸(`lan_mount` 명령이 읽는다).
    pub fn lan_slot(&self) -> Arc<crate::lan_mount::LanSlot> {
        self.lan.clone()
    }
}

impl Default for ServerState {
    fn default() -> Self {
        Self {
            // 저장된 것이 있으면 그대로 쓴다. 없을 때만 새로 만들고 남긴다.
            token: Arc::new(Mutex::new(
                load_tokens().map(|(o, _)| o).unwrap_or_else(|| {
                    let o = random_token();
                    let roles: std::collections::HashMap<String, String> = ["staff", "scanner"]
                        .iter()
                        .map(|r| (r.to_string(), random_token()))
                        .collect();
                    let _ = save_tokens(&o, &roles);
                    o
                }),
            )),
            role_tokens: Arc::new(Mutex::new(
                load_tokens().map(|(_, r)| r).unwrap_or_default(),
            )),
            token_expires_at: Arc::new(Mutex::new(stored_token_expiry().unwrap_or(0))),
            // 저장된 가게로 시작한다. 빈 값으로 시작하면 손님 폰에 빈 메뉴가
            // 뜨고, 사장은 그걸 보고 서버가 죽었다고 생각한다.
            shop: Arc::new(Mutex::new(crate::shop::shop_load())),
            ai: Arc::new(Mutex::new(String::new())),
            order_fee: Arc::new(Mutex::new(std::collections::HashMap::new())),
            started_ip: Arc::new(Mutex::new(String::new())),
            shops_cache: Arc::new(Mutex::new(None)),
            ask_budget: crate::ai_budget::shared(),
            offers: Arc::new(Mutex::new(std::collections::HashMap::new())),
            claims: Arc::new(Mutex::new(std::collections::HashMap::new())),
            sent: Arc::new(Mutex::new(std::collections::HashSet::new())),
            order_state: Arc::new(Mutex::new(std::collections::HashMap::new())),
            unverified_paid: Arc::new(Mutex::new(std::collections::HashSet::new())),
            order_paid_at: Arc::new(Mutex::new(std::collections::HashMap::new())),
            next_ticket: Arc::new(Mutex::new(1)),
            ticket_day: Arc::new(Mutex::new(0)),
            last_sweep: Arc::new(Mutex::new(0)),
            remote_admin: Arc::new(Mutex::new(false)),
            lan: Arc::new(crate::lan_mount::LanSlot::default()),
            order_table: Arc::new(Mutex::new(std::collections::HashMap::new())),
            order_expect: Arc::new(Mutex::new(std::collections::HashMap::new())),
            order_until: Arc::new(Mutex::new(std::collections::HashMap::new())),
            order_times: Arc::new(Mutex::new(Vec::new())),
            seal_seen: Arc::new(Mutex::new(load_seal_seen())),
            plain_seen: Arc::new(Mutex::new((0, 0))),
        }
    }
}

#[cfg(test)]
mod outside {
    use super::{customer_path, from_outside};
    use axum::http::HeaderMap;

    fn h(host: &str) -> HeaderMap {
        let mut m = HeaderMap::new();
        if !host.is_empty() {
            m.insert("host", host.parse().unwrap());
        }
        m
    }

    /// 터널은 127.0.0.1:8790 으로 넘겨주므로 출발지 주소로는 구별이 안 된다.
    /// 터널 머리가 있으면 Host 가 안쪽이어도 바깥이다.
    #[test]
    fn the_shop_wifi_and_the_internet_are_told_apart_by_host() {
        for inside in [
            "192.168.0.42:8790",
            "10.0.1.7:8790",
            "172.16.5.1:8790",
            "172.31.255.254:8790",
            "localhost:8790",
            "127.0.0.1:8790",
            "mac-mini.local:8790",
            "169.254.1.2",
        ] {
            assert!(!from_outside(&h(inside)), "{inside} 를 바깥으로 봤습니다");
        }
        for outside in [
            "10.evil.com", "192.168.x.attacker.com", "-bad.local", "a@b.local", "10.0.0.1:99999",
            "abc-def-ghi.trycloudflare.com",
            "shop.example.com:8790",
            "203.0.113.9:8790",
            // 172.32 는 사설 대역이 아니다. 앞 세 글자만 보고 통과시키면
            // 남의 공인 IP 를 우리 집처럼 취급하게 된다.
            "172.32.0.1:8790",
            "172.15.0.1:8790",
        ] {
            assert!(from_outside(&h(outside)), "{outside} 를 안쪽으로 봤습니다");
        }
        // Host 없는 요청은 브라우저가 아니다. 안전한 쪽으로 센다.
        assert!(from_outside(&h("")));
        for name in ["cf-ray", "forwarded", "x-forwarded-for", "host"] {
            let mut headers = h("localhost");
            headers.append(name, "127.0.0.1".parse().unwrap());
            assert!(from_outside(&headers));
        }
    }

    /// 🔴 관리 화면 핸들러가 **진짜 헤더**를 넘기는지.
    ///
    /// 이 셋은 토큰을 QR 이 실어 준 URL 에서 받으므로, 예전에는 헤더가 필요
    /// 없다고 보고 `HeaderMap::new()` 를 넘겼다. 그런데 `from_outside` 가
    /// 들어오면서 Host 를 읽게 됐고, 빈 헤더는 안전한 쪽으로 "바깥" 이 된다 —
    /// 사장이 자기 가게 wifi 에서 자기 QR 을 찍어도 401 이 났다. 손님 화면만
    /// 멀쩡해서 "QR 이 잘못 나왔나" 로 보였다.
    ///
    /// 소스를 읽어 확인한다. 타입 검사도 시험도 이걸 못 잡았기 때문이다.
    #[test]
    fn role_pages_are_inert_shells_and_private_data_uses_the_outer_gate() {
        let source=include_str!("server.rs");
        for name in ["admin_page","staff_page","scan_page"] {
            let start=source.find(&format!("async fn {name}(")).unwrap();
            let body=&source[start..start+source[start..].find("\n}").unwrap()];
            assert!(body.contains("Html(include_str!"));
            assert!(!body.contains("Query(") && !body.contains("token"));
        }
        assert!(source.contains("from_fn_with_state(st.clone(), outside_gate)"));
        assert!(source.contains("from_fn_with_state(st.clone(), plain_member_gate)"));
    }

    /// 검수 — `/ipfs/…` 로 내주는 남의 HTML 이 가게 출처에서 스크립트를 못 돌리게.
    #[test]
    fn 바깥_ipfs_는_이_컴퓨터에_있는_것만_낸다() {
        assert_eq!(super::ipfs_relay_cache_rule(true), Some("only-if-cached"), "바깥 손님이 남의 CID 를 대신 받아 오게 하지 않는다");
        assert_eq!(super::ipfs_relay_cache_rule(false), None, "가게 안·이 컴퓨터 화면은 예전처럼");
    }

    #[test]
    fn 파일창고_중계는_스크립트를_가둔다() {
        use axum::{http::header, response::IntoResponse};
        use super::{ipfs_relay, relay_headers};
        // 로컬 게이트웨이가 없는 시험에서는 「못 찾음」 길로 간다 — 그 길도 같은 머리말이어야 한다.
        let r = tauri::async_runtime::block_on(async {
            ipfs_relay(HeaderMap::new(), axum::extract::Path("QmNotHereForTests0000000000000000000000000000/index.html".into()), axum::extract::RawQuery(None)).await.into_response()
        });
        assert_eq!(r.headers().get(header::CONTENT_SECURITY_POLICY).unwrap(), "sandbox");
        assert_eq!(r.headers().get(header::X_CONTENT_TYPE_OPTIONS).unwrap(), "nosniff");
        let h = relay_headers("text/html".into());
        assert!(h.iter().any(|(k, v)| *k == header::CONTENT_SECURITY_POLICY && v == "sandbox"));
    }

    /// 바깥에 열리는 것은 손님 쪽뿐이다. 여기 실수로 관리 경로가 끼면
    /// 터널을 켠 모든 가게의 계산대가 그날로 인터넷에 열린다.
    #[test]
    fn nothing_that_runs_the_shop_is_a_customer_path() {
        for open in ["/", "/buy", "/api/order", "/api/order-state", "/api/paid", "/ipfs/QmX", "/api/wait", "/api/wait/cancel", "/api/ship"] {
            assert!(customer_path(open), "{open} 이 손님 경로에서 빠졌습니다");
        }
        for shut in [
            "/admin",
            "/staff",
            "/scan",
            "/api/admin/status",
            "/api/admin/orders",
            "/api/admin/issue",
            "/api/admin/backup",
            "/api/admin/machine",
            "/api/staff/refund",
            "/api/scan/check",
            "/api/scan/in",
        ] {
            assert!(!customer_path(shut), "{shut} 가 인터넷에 열려 있습니다");
        }
    }
}

/// 테이블마다 QR 한 장씩, 인쇄해서 자를 수 있는 한 장으로.
///
/// ## 왜 앱 안에서 인쇄하지 않는가
///
/// WKWebView 에는 `print()` 가 없다. 눌러도 아무 일이 안 나고 오류도 안 난다 —
/// 복구 카드에서 이미 그렇게 죽어 있었다. 그래서 진짜 파일을 만들어 기본
/// 브라우저로 연다. 거기 ⌘P 는 동작하고, 파일이 바탕화면에 남아 다음에 또
/// 뽑을 수 있다.
///
/// ## 손님 QR 에만 테이블을 붙인다
///
/// 사장·직원·검표 QR 에는 **열쇠가 들어 있다.** 그걸 인쇄해 벽에 붙이는 것은
/// 열쇠를 벽에 붙이는 것이다. 손님 주소(`http://ip:8790/`)에는 열쇠가 없어서
/// 붙여도 되고, 그래서 이 기능은 손님 것만 만든다.
#[tauri::command]
pub fn table_qr_sheet(
    state: tauri::State<'_, ServerState>,
    ip: String,
    tables: Vec<String>,
) -> Result<Value, String> {
    if tables.is_empty() {
        return Err("테이블을 하나 이상 적어 주세요.".into());
    }
    let shop = state
        .shop
        .lock()
        .ok()
        .and_then(|s| s.get("name").and_then(Value::as_str).map(str::to_string))
        .unwrap_or_default();

    // 🔴 **주소를 지금 다시 읽는다.** 인자로 받은 `ip` 는 서버를 켤 때 잡힌
    // 값이라, 그 사이에 공유기가 새 주소를 주면 **인쇄한 QR 이 죽는다.**
    // 실제로 그랬다 — QR 은 192.168.1.58, 컴퓨터는 192.168.1.57.
    let ip = local_ip().unwrap_or(ip);

    // 체인에 등록한 가게 이름. 있으면 평생 안 바뀌는 주소를 쓸 수 있다.
    let stable: Option<String> = std::fs::read_to_string(crate::paths::app_file("shop.json"))
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .and_then(|v| {
            v.get("chain_asset")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        });

    let esc = |s: &str| s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");

    let mut cards = String::new();
    for t in tables.iter().take(60) {
        let t = t.trim();
        if t.is_empty() {
            continue;
        }
        // 🔴 **집 안 주소를 박으면 안 된다.** 두 가지가 동시에 깨진다:
        //
        //   1. 손님은 대개 **자기 데이터**를 쓴다. 가게 와이파이에 접속한
        //      손님만 `http://192.168.x.x` 가 열린다. 나머지는 아무것도 안 뜬다.
        //   2. 그 주소는 조용히 바뀐다 — 공유기 재부팅, 임대 만료, 인터넷이
        //      죽어 폰 핫스팟으로 넘길 때. 서버는 `0.0.0.0` 에 붙어 있어
        //      **살아 있고**, 사장 화면에는 오류가 없다. 붙여 둔 QR 만 죽는다.
        //
        // 그래서 체인에 등록한 가게는 **평생 안 바뀌는 주소**를 박는다.
        // 그 페이지가 릴레이에서 지금 주소를 읽어 넘겨준다.
        // 한 번 인쇄하면 끝이고, 네트워크가 몇 번 바뀌어도 따라간다.
        let url = match &stable {
            // 🔴 가게 이름을 **경로가 아니라 물음표 뒤**에 둔다. 웹의
            // 미들웨어가 경로에 점이 있으면 정적 파일로 보고 건너뛰어서,
            // `/s/SHOP.PLAYX` 는 404 였다 — 라우트는 멀쩡히 도는데
            // 진짜 가게 이름만 안 열렸다.
            Some(asset) => format!(
                "https://rvn.ex.erci.se/s?a={}&table={}",
                crate::tunnel::urlencode(asset),
                crate::tunnel::urlencode(t)
            ),
            // 아직 등록 전이면 집 안 주소밖에 없다. 그건 가게 와이파이에
            // 접속한 손님만 열리고, 아래 안내문이 그렇게 말한다.
            None => format!("http://{ip}:{PORT}/?table={}", crate::tunnel::urlencode(t)),
        };
        let svg = qr_svg(url.clone())?;
        cards.push_str(&format!(
            r#"<div class="c"><div class="t">{}</div>{svg}<div class="n">{}</div></div>"#,
            esc(t),
            esc(&shop),
        ));
    }

    let html = format!(
        r#"<!doctype html><html lang="ko"><head><meta charset="utf-8">
<title>테이블 QR — {shop_t}</title>
<style>
  @page {{ size: A4; margin: 12mm; }}
  body {{ font: 12pt -apple-system,"Apple SD Gothic Neo",sans-serif; margin:0; }}
  .g {{ display: grid; grid-template-columns: repeat(3, 1fr); gap: 8mm; }}
  .c {{ border: 1px dashed #999; border-radius: 4mm; padding: 6mm 4mm; text-align: center;
        break-inside: avoid; }}
  .c svg {{ width: 100%; height: auto; max-width: 46mm; }}
  .t {{ font-size: 20pt; font-weight: 700; margin-bottom: 3mm; }}
  .n {{ font-size: 9pt; color: #555; margin-top: 3mm; }}
  .tip {{ margin-bottom: 6mm; font-size: 10pt; color: #555; }}
  @media print {{ .tip {{ display: none; }} }}
</style></head><body>
<div class="tip">인쇄하려면 ⌘P 를 누르세요. 점선을 따라 잘라 테이블에 두시면 됩니다.</div>
<div class="g">{cards}</div>
</body></html>"#,
        shop_t = esc(&shop),
    );

    let home = crate::paths::home().to_string_lossy().to_string();
    let desktop = std::path::PathBuf::from(&home).join("Desktop");
    let dir = if desktop.is_dir() {
        desktop
    } else {
        std::path::PathBuf::from(&home)
    };
    let path = dir.join("테이블QR.html");
    std::fs::write(&path, html.as_bytes()).map_err(|e| format!("파일을 쓰지 못했습니다: {e}"))?;
    open::that(&path).map_err(|e| format!("브라우저를 열지 못했습니다: {e}"))?;

    Ok(json!({
        "path": path.to_string_lossy(),
        "count": tables.len(),
        "say": "브라우저에서 열었습니다. ⌘P 를 누르면 인쇄됩니다.",
    }))
}

#[cfg(test)]
mod spam {
    use super::{ORDERS_PER_DAY, ORDERS_PER_MIN};

    /// 🔴 이 한도가 사라지면 지갑이 무한히 붓는다.
    ///
    /// 실측(2026-08-20): 열쇠 없이 `/api/order` 를 0.16초에 한 번씩 부를 수
    /// 있었고, 만들어진 주소는 `ismine=true` 로 진짜 wallet.dat 에 들어갔다.
    /// 시간당 2만 개. 터널을 켜면 인터넷 어디서나 가능했다.
    #[test]
    fn the_limits_are_tight_enough_to_matter_and_loose_enough_to_sell() {
        // 바쁜 카운터도 3초에 한 명이다. 분당 20을 넘으면 사람이 아니다.
        assert!(ORDERS_PER_MIN <= 30, "분당 한도가 너무 헐겁습니다");
        assert!(ORDERS_PER_MIN >= 10, "분당 한도가 장사를 막습니다");
        // 분당만 두면 하루 종일 천천히 두드려 2만 개를 만든다.
        assert!(ORDERS_PER_DAY <= 5_000, "하루 한도가 너무 헐겁습니다");
        // 하루 종일 분당 한도로 두드리면 28,800 이다. 하루 한도가 그보다
        // 작아야 실제로 걸린다 — 크면 있으나 마나다.
        assert!(ORDERS_PER_DAY < ORDERS_PER_MIN * 60 * 24);
        // 하루 2,000건이면 12시간 영업에 분당 2.8건. 어떤 카페도 안 넘는다.
        assert!(ORDERS_PER_DAY >= 1_000, "하루 한도가 장사를 막습니다");
    }
}

#[cfg(test)]
mod token_tests {
    /// 🔴 **윈도우에 `/dev/urandom` 은 없다.** 그 파일을 열어 읽던 한 줄
    ///    때문에 윈도우에서는 열쇠가 늘 비었고, 손님 QR 서버가 아예 안 떴다.
    ///    계산대가 계산대가 아니었다. 누가 다시 파일로 되돌리면 그날 또
    ///    윈도우 가게가 전부 닫힌다.
    #[test]
    fn 열쇠를_파일에서_읽지_않는다() {
        let src = include_str!("server.rs");
        let i = src.find("fn random_token").expect("만드는 함수가 있어야 한다");
        let end = src[i..].find("\n}").unwrap_or(400);
        let body = &src[i..i + end];
        assert!(
            !body.contains("urandom"),
            "열쇠를 /dev/urandom 에서 읽고 있다 — 윈도우에는 그 파일이 없다"
        );
        assert!(body.contains("fill_bytes"), "운영체제 난수를 안 쓰고 있다");
    }

    /// 빈 열쇠는 자물쇠 없는 문이다.
    #[test]
    fn 열쇠가_비지_않는다() {
        let t = super::random_token();
        assert_eq!(t.len(), 64, "32바이트를 16진수로 적으면 64자다");
        assert!(t.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(t, super::random_token(), "두 번 불러 같으면 난수가 아니다");
    }
}

#[cfg(test)]
mod face_tests {
    use super::FACES;

    /// 화면이 부르는 그림 이름이 실제로 없으면 **404 가 나고 자리만 빈다.**
    /// 실제로 그렇게 나 있었다 — customer/wallet 이 `/raven-head.png` 을 불렀는데
    /// 이 서버엔 그 경로가 없었다. rvn.ex.erci.se 로 열면 나왔기 때문에
    /// 우리 눈에는 멀쩡했고, 가게에서 QR 로 연 손님만 깨진 그림을 봤다.
    #[test]
    fn every_face_the_screens_ask_for_exists() {
        let sources: [(&str, &str); 4] = [
            ("customer.html", include_str!("../../web/customer.html")),
            ("wallet.html", include_str!("../../web/wallet.html")),
            ("shops.html", include_str!("../../web/shops.html")),
            ("admin.html", include_str!("../../web/admin.html")),
        ];
        let mut checked = 0;
        for (who, src) in sources {
            for (i, _) in src.match_indices("raven-") {
                let rest = &src[i + "raven-".len()..];
                let name: String = rest
                    .chars()
                    .take_while(|c| c.is_ascii_alphanumeric())
                    .collect();
                // `raven-${face}` 처럼 값이 실행 중에 정해지는 자리는 여기서
                // 못 본다. 그 목록은 아래 시험이 따로 대조한다.
                if name.is_empty() {
                    continue;
                }
                checked += 1;
                assert!(
                    FACES.iter().any(|(k, _)| *k == name),
                    "{who} 가 raven-{name} 을 부르는데 그런 그림이 없다"
                );
            }
        }
        assert!(checked > 0, "화면에서 캐릭터를 하나도 못 찾았다 — 시험이 헛돈다");
    }

    /// 손님 화면은 상태에 따라 이름을 조립한다(`/raven-${face}.webp`). 상태
    /// 표에 적힌 표정이 없으면 **그 상태에 도달한 손님만** 빈 자리를 본다.
    #[test]
    fn every_face_in_the_state_table_exists() {
        let src = include_str!("../../web/customer.html");
        let table = &src[src.find("const STATE_FACE").expect("상태 표가 없다")..];
        let table = &table[..table.find("};").expect("상태 표가 안 닫혔다")];
        // `상태: "표정"` 들. 줄 끝 설명(//)은 뺀다.
        let pairs: Vec<(String, String)> = table.lines().skip(1).filter_map(|l| l.split("//").next()).flat_map(|l| l.split(','))
            .filter_map(|p| p.split_once(':')).map(|(k, v)| (k.trim().to_string(), v.trim().trim_matches('"').to_string())).collect();
        assert_eq!(pairs.len(), 7, "상태 표를 다 못 읽었다: {pairs:?}");
        for (state, face) in pairs {
            assert!(FACES.iter().any(|(k, _)| *k == face), "상태 표가 raven-{face} 를 쓰는데 그런 그림이 없다");
            for key in [format!(" st_{state}: ["), format!(" sts_{state}: [")] {
                assert!(src.contains(&key), "상태 {state} 의 말{key} 이 없다");
            }
        }
    }

    /// 그림이 실제로 들어 있는지. include_bytes! 는 빈 파일도 조용히 굽는다.
    #[test]
    fn the_pictures_are_real_webp_and_small_enough() {
        for (name, bytes) in FACES {
            assert!(
                bytes.starts_with(b"RIFF") && bytes[8..12] == *b"WEBP",
                "raven-{name} 이 webp 가 아니다"
            );
            // 가게 와이파이. png 로 263KB 짜리를 다시 넣는 사고를 막는다.
            assert!(
                bytes.len() < 60_000,
                "raven-{name} 이 {}KB 다 — 손님 폰에 너무 무겁다",
                bytes.len() / 1024
            );
        }
    }
}

#[cfg(test)]
mod ticket_tests {
    /// 🔴 번호가 999 에서 1 로 돌아가면 **같은 날 1번이 두 명**이 된다.
    /// 하루 999잔을 넘기는 가게는 실제로 있다(마트·구내식당·축제).
    /// 부르기 불편한 네 자리가 같은 번호 두 명보다 낫다.
    ///
    /// ⚠️ 시험 코드 자체에 찾는 문자열이 들어 있으면 **언제나 실패한다.**
    /// 그래서 시험 모듈 앞부분만 본다 — 처음에 이걸 안 해서 두 개가 빨갛게 났다.
    fn code_only() -> &'static str {
        let src = include_str!("server.rs");
        &src[..src.find("mod ticket_tests").unwrap_or(src.len())]
    }

    #[test]
    fn the_number_does_not_wrap_at_999() {
        let src = code_only();
        assert!(
            !src.contains("t >= 999"),
            "999 에서 1 로 돌아간다 — 같은 날 같은 번호가 두 명 생긴다",
        );
        // 상한은 이제 사장이 정한다(shop::ticket_cap, 기본 9,999).
        // 코드에 박힌 숫자가 아니라 설정을 쓰는지 본다.
        assert!(
            src.contains("ticket_cap()"),
            "상한이 코드에 박혀 있다 — 하루 만 잔을 파는 가게가 못 쓴다",
        );
    }

    /// 🔴 날이 바뀌어도 안 돌아가면, 오늘 첫 손님이 "501번" 을 듣는다.
    /// 가게에서 부르는 번호는 그날 몇 번째인지를 뜻한다.
    #[test]
    fn the_number_starts_at_one_each_day() {
        let src = code_only();
        let f = &src[src.find("fn next_ticket").expect("next_ticket 이 없다")..];
        let body: String = f.chars().take(700).collect();
        assert!(body.contains("ticket_day"), "날짜를 안 본다");
        assert!(body.contains("*n = 1"), "날이 바뀌어도 1 로 안 돌아간다");
        // 가게 시계를 쓴다. UTC 로 자르면 한국은 아침 9시에 번호가 리셋된다.
        assert!(
            body.contains("local_tz_offset_min"),
            "UTC 로 날을 자르면 한국은 아침 9시에 번호가 바뀐다",
        );
    }

    /// 같은 코드가 세 곳에 복사돼 있었다. 한 곳만 고치면 나머지가 남는다.
    #[test]
    fn there_is_only_one_place_that_hands_out_numbers() {
        let src = code_only();
        // 저장·복원은 카운터를 읽거나 되놓을 뿐 번호를 발급하지 않는다.
        // 새 영속화 함수를 빼고, 실행 중 번호를 배분하는 자리는 계속 하나인지 본다.
        let start = src.find("fn order_state_path()").unwrap();
        let end = src.find("fn orders_path()").unwrap();
        let src = format!("{}{}", &src[..start], &src[end..]);
        assert_eq!(
            src.matches("next_ticket.lock()").count(),
            1,
            "번호를 나눠 주는 자리가 둘 이상이다",
        );
    }
}

#[cfg(test)]
mod grok_findings {
    /// 시험 코드 자체에 찾는 문자열이 있으면 언제나 실패한다.
    fn code_only() -> &'static str {
        let src = include_str!("server.rs");
        &src[..src.find("mod grok_findings").unwrap_or(src.len())]
    }

    /// 🔴 손님 폰이 보낸 금액을 그대로 믿으면, 커피 열 잔을 1원에 판다.
    /// 손님 폰의 자바스크립트는 손님이 고칠 수 있다 — 화면에서 막는 것은
    /// 막는 것이 아니다.
    #[test]
    fn the_order_total_is_recomputed_from_the_menu() {
        let src = code_only();
        let f = &src[src.find("\nasync fn api_order(").expect("api_order 가 없다")..];
        let head: String = f.chars().take(2200).collect();
        assert!(
            head.contains("price_of"),
            "손님이 보낸 total 을 그대로 쓴다 — 열 잔을 1원에 살 수 있다",
        );
    }

    /// 🔴 살아 있는 주문의 기대 금액을 지우면, 그 뒤로 **얼마가 들어와도**
    /// 결제 확인이 된다(`want = 0`). 하루 500건 넘는 가게가 오후 내내 그렇다.
    #[test]
    fn the_expected_amounts_of_live_orders_are_never_wiped() {
        let src = code_only();
        assert!(
            !src.contains("e.clear()"),
            "기대 금액 표를 통째로 지운다 — 살아 있는 주문까지 사라진다",
        );
    }

    /// 🔴 직원 폰을 끊었는데 앱을 다시 켜면 되살아나면, 끊은 것이 아니다.
    #[test]
    fn rotating_a_role_token_is_written_to_disk() {
        let src = code_only();
        let f = &src[src.find("pub fn rotate_role_token").expect("없다")..];
        let body: String = f.chars().take(700).collect();
        assert!(body.contains("save_tokens"), "회전이 저장되지 않는다 — 재시작하면 옛 토큰이 산다");
    }

    /// 🔴 화면은 "5분 안에 보내세요" 라고 하는데 확인 쪽이 그걸 안 보면,
    /// 만료된 QR 로 옛 금액을 보내도 결제가 된다.
    #[test]
    fn an_expired_quote_is_not_auto_confirmed() {
        let src = code_only();
        let f = &src[src.find("async fn sweep_payments").expect("없다")..];
        let body: String = f.chars().take(3000).collect();
        assert!(body.contains("order_until"), "만료를 보지 않는다");
        assert!(body.contains("EXPIRED"), "만료 상태가 없다");
    }
}

#[cfg(test)]
mod theme_tests {
    /// 🔴 어두운 테마 블록의 `}` **뒤에** 변수를 넣으면, 그 변수는 미디어
    /// 쿼리 밖으로 새어 나가 어두운 모드에서도 밝은 값으로 남는다.
    /// 실제로 일곱 화면이 전부 그랬다 — 어두운 배경에 밝은 주황이 얹혔다.
    ///
    /// CSS 는 문법이 틀려도 조용히 무시하고 넘어간다. 컴파일러가 없으므로
    /// 이런 것은 시험이 지킬 수밖에 없다.
    #[test]
    fn dark_theme_variables_stay_inside_the_media_query() {
        for (name, src) in [
            ("customer.html", include_str!("../../web/customer.html")),
            ("admin.html", include_str!("../../web/admin.html")),
            ("staff.html", include_str!("../../web/staff.html")),
            ("wallet.html", include_str!("../../web/wallet.html")),
            ("shops.html", include_str!("../../web/shops.html")),
            ("buy.html", include_str!("../../web/buy.html")),
            ("scan.html", include_str!("../../web/scan.html")),
            ("index.html", include_str!("../../index.html")),
        ] {
            assert!(
                !src.contains("} --ravi"),
                "{name}: 어두운 테마 블록을 닫은 뒤에 변수를 넣었다 — 밖으로 샌다",
            );
            // 어두운 모드에도 Ravi 색이 있어야 한다. 없으면 밝은 값이 그대로
            // 쓰여 같은 사고가 난다.
            if src.contains("prefers-color-scheme: dark") && src.contains("--ravi:") {
                let dark = &src[src.find("prefers-color-scheme: dark").unwrap()..];
                let block: String = dark.chars().take(400).collect();
                assert!(
                    block.contains("--ravi:"),
                    "{name}: 어두운 모드에 Ravi 색이 없다",
                );
            }
        }
    }
}

/// 장터 사진을 **이 컴퓨터에도 한 부** 둔다.
///
/// 남의 미디어 서버가 닫히면 사진이 사라진다. 서버가 켜져 있는 동안은
/// 이 컴퓨터가 한 부를 갖고 있다.
///
/// ⚠️ 실패해도 오류가 아니다. 사본은 덤이라, 이것 때문에 물건 올리기가
///    막히면 안 된다. 그래서 늘 200 으로 답하고 결과만 알려 준다.
/// 🔴 이 길은 **사진을 받아 두기만** 한다. 남에게 내주지 않는다 —
///    그건 사진 서버가 되는 일이고, 부하도 책임도 다른 이야기다.
async fn api_keep_photo(State(st): State<ServerState>, headers: HeaderMap, Json(body): Json<Value>) -> impl IntoResponse {
    if let Err(reason) = authed_for_reason(&st, &headers, &json!({}), "/api/keepphoto") {
        return (StatusCode::UNAUTHORIZED, Json(auth_fail_json(reason)));
    }
    static GATE: std::sync::OnceLock<tokio::sync::Semaphore> = std::sync::OnceLock::new();
    let Ok(_permit) = GATE.get_or_init(|| tokio::sync::Semaphore::new(2)).try_acquire() else {
        return (StatusCode::TOO_MANY_REQUESTS, Json(json!({"kept":false,"why":"다른 사진 보관이 끝난 뒤 다시 시도해 주세요."})));
    };
    let url = body.get("url").and_then(Value::as_str).unwrap_or("").to_string();
    (StatusCode::OK, Json(crate::upload::ipfs_keep_url(url).await))
}

#[cfg(test)]
mod router_builds {
    /// 🔴 **라우터를 실제로 만들어 본다.**
    ///
    /// axum 은 잘못된 경로를 컴파일 때가 아니라 **실행할 때** 거부한다.
    /// `/{name}.webp` 처럼 한 칸에 변수와 글자를 섞으면 라우터를 만드는
    /// 도중에 패닉이 나고, 손님 폰 서버가 **아예 안 켜진다.**
    ///
    /// 실제로 그랬다. 화면에는 「20초 안에 열리지 않았습니다」만 떴다 —
    /// 패닉이 다른 실타래에서 나서 그 오류가 화면까지 오지 못했고,
    /// 손님 QR·테이블 QR·장터·메뉴판 미리보기가 전부 죽어 있었다.
    /// 터미널에서 앱을 띄워 보고서야 찾았다.
    ///
    /// 이 시험은 라우터를 한 번 만들어 본다. 누가 또 이상한 경로를 넣으면
    /// 배포가 아니라 **여기서** 빨갛게 뜬다.
    #[tokio::test]
    async fn the_phone_router_can_actually_be_built() {
        let _home = super::order_persistence_tests::TestHome::new();
        let st = super::ServerState::default();
        // 서버를 켜지는 않는다 — 라우터를 만드는 것까지가 패닉이 나는 자리다.
        let _ = super::build_phone_router(st);
    }

    /// 12-23 대표 맥: 켜기가 두 번 불리자 멀쩡한 우체국이 「unhealthy」 로 굳었다.
    #[test]
    fn a_second_start_does_not_turn_our_own_relay_off() {
        use super::{relay_before_bind, relay_listening};
        use std::sync::atomic::{AtomicBool, Ordering};
        let (here, live) = (AtomicBool::new(false), AtomicBool::new(true));
        relay_before_bind(&here, &live);
        assert!(!live.load(Ordering::Relaxed), "남이 쥔 포트일 수 있으면 확인 전에는 꺼짐이다");
        relay_listening(&here, &live, true);
        relay_before_bind(&here, &live);
        assert!(live.load(Ordering::Relaxed), "직접 듣고 있는데 다시 켜기가 상태를 내렸다");
        relay_listening(&here, &live, false);
        assert!(!live.load(Ordering::Relaxed), "서버가 끝났는데 켜짐이라고 한다");
    }

    /// 🔴 **서버를 켤 때 지난 주문을 되읽는지.**
    ///
    /// 어느 주소가 어느 주문인지는 **공개 장부에 안 적혀 있다** — 우리 파일에만
    /// 있다. 그래서 서버를 껐다 켜면 그 직전에 결제한 손님의 물건이
    /// 자동으로 안 나갔다. 되읽는 함수는 있었는데 **부르는 곳이 없었다.**
    ///
    /// 이 시험은 「켤 때 부른다」를 글자로 확인한다. 서버를 진짜 켜면 포트를
    /// 잡아야 하고, 그건 다른 세션이 쓰는 포트와 부딪힌다.
    #[test]
    fn the_server_restores_past_orders_on_start() {
        let src = include_str!("server.rs");
        let start = src
            .find("pub async fn start_phone_server")
            .expect("서버 켜는 함수를 못 찾았다 — 이 시험이 헛돈다");
        // 글자 경계에서 자른다 — 고정 바이트로 자르면 한글 한가운데서 패닉한다.
        let end = src[start..].find("\n}\n").map(|i| start + i).expect("함수의 끝");
        let body = &src[start..end];
        assert!(
            body.contains("restore_orders(&st)"),
            "서버를 켤 때 지난 주문을 안 되읽는다 — 재시작 직전에 결제한 손님의 물건이 안 나간다"
        );
    }

    /// 🔴 **손님 화면이 부르는 파일이 진짜로 나오는지** 요청을 보내 본다.
    ///
    /// 2026-08-31: `wallet.html`·`shops.html` 이 `/report.js` 를 부르는데
    /// 서버에는 그 길이 없었다. `/shops.bundle.js`(가게 목록의 알맹이 전부)·
    /// `/tabs.js`·`/manifest.json` 도 마찬가지였다. **404 는 화면에 아무
    /// 자국을 안 남긴다** — 우리 서버(rvn.ex.erci.se)로 열면 나오니 우리
    /// 눈에는 멀쩡했고, 가게 와이파이로 QR 을 찍은 손님만 겪었다.
    ///
    /// `preflight.mjs` ⑫ 가 글자로도 보지만, **진짜 응답이 오는지**는
    /// 여기서만 안다. 길을 딴 라우터(admin)에 잘못 붙이면 글자 검사는
    /// 통과하고 이 시험만 빨개진다.
    /// 바깥에서 온 요청은 사장·직원·이사 길에 닿지 못하고, 손님 길과
    /// 웹 지갑 연결 길은 그대로 열린다. 가게 안(사설 주소)은 막지 않는다.
    #[tokio::test]
    async fn the_outside_only_reaches_customer_paths() {
        use tower::ServiceExt;
        let app = super::build_phone_router(super::ServerState::default());
        let status = |host: &'static str, path: &'static str| {
            let app = app.clone();
            async move {
                app.oneshot(
                    axum::http::Request::builder()
                        .uri(path)
                        .header("host", host)
                        .body(axum::body::Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap()
                .status()
            }
        };
        for path in ["/admin", "/staff", "/scan", "/api/admin/status", "/api/scan/check", "/move/123456", "/api/owner-ask", "/api/keepphoto"] {
            let expected = if path.starts_with("/api/") { axum::http::StatusCode::UNAUTHORIZED } else { axum::http::StatusCode::FORBIDDEN };
            assert_eq!(status("shop.example.com", path).await, expected, "{path} 가 바깥에 열려 있다");
        }
        for path in ["/", "/api/capabilities", "/report.js"] {
            assert_ne!(status("shop.example.com", path).await, axum::http::StatusCode::FORBIDDEN, "{path} 가 바깥에서 막혔다");
        }
        assert_eq!(status("shop.example.com", "/wallet").await, axum::http::StatusCode::FORBIDDEN, "mnemonic wallet must never be served over remote HTTP");
        assert_ne!(status("192.168.0.10:8790", "/admin").await, axum::http::StatusCode::FORBIDDEN, "가게 안에서 사장 화면이 막혔다");
    }

    #[tokio::test]
    async fn the_screens_get_what_they_ask_for() {
        let _home = super::order_persistence_tests::TestHome::new();
        use tower::ServiceExt;
        let app = super::build_phone_router(super::ServerState::default());
        for path in [
            "/report.js",
            "/help.js",
            "/i18n.js",
            "/tabs.js",
            "/wallet-boot.js",
            "/icon.svg",
            "/favicon-32.png",
            "/rvn-icon-192.png",
            "/manifest.json",
            "/shops.bundle.js",
            "/wallet.bundle.js",
        ] {
            let res = app
                .clone()
                .oneshot(
                    axum::http::Request::builder()
                        .uri(path)
                        .body(axum::body::Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                res.status(),
                200,
                "{path} 가 안 나온다 — 손님 화면이 조용히 빈 채로 남는다"
            );
        }
    }
}

#[cfg(test)]
mod bind_probe {
    /// 🔴 「손님 폰 서버가 20초 안에 안 열린다」를 재현한다.
    ///
    /// 화면에서는 20초 시간제한에만 걸려서 **어디서 멈추는지** 알 수가 없었다.
    /// 앱을 띄우지 않고 같은 일을 여기서 해 본다 — 포트를 잡고, 주소를 읽고,
    /// 라우터를 만드는 세 가지다.
    #[tokio::test]
    async fn binding_the_phone_port_is_fast() {
        let t = std::time::Instant::now();
        let l = tokio::net::TcpListener::bind(("0.0.0.0", 0)).await;
        assert!(l.is_ok(), "포트를 못 잡는다: {:?}", l.err());
        println!("[probe] bind {:?}", t.elapsed());
        assert!(t.elapsed().as_secs() < 3, "포트 잡는 데 오래 걸린다");
    }

    /// 주소 읽기가 느리면 서버 시작이 통째로 늦는다.
    #[test]
    fn reading_our_own_address_is_fast() {
        let t = std::time::Instant::now();
        let _ = super::local_ip();
        println!("[probe] local_ip {:?}", t.elapsed());
        assert!(t.elapsed().as_secs() < 3, "주소 읽기가 느리다");
    }
}

/// Legacy unauthenticated HTTP transfer must never expose a backup passphrase.
async fn api_move(axum::extract::Path(_code): axum::extract::Path<String>) -> impl IntoResponse {
    (StatusCode::FORBIDDEN, crate::moving::HTTP_MOVE_GUIDANCE)
}

#[cfg(test)]
mod order_persistence_tests {
    use super::*;
    use tower::ServiceExt;

    pub(super) struct TestHome {
        dir: std::path::PathBuf,
        _lock: std::sync::MutexGuard<'static, ()>,
    }

    impl TestHome {
        pub(super) fn new() -> Self {
            let lock = crate::paths::TEST_ENV
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let dir = crate::paths::test_fixture_root()
                .join(format!("test-order-state-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            std::env::set_var("PLAYX_RAVEN_HOME", &dir);
            Self { dir, _lock: lock }
        }
    }

    impl Drop for TestHome {
        fn drop(&mut self) {
            std::env::remove_var("PLAYX_RAVEN_HOME");
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    fn open(address: &str, at: i64) {
        crate::ledger::open_order(
            address,
            &json!([{ "name": "커피", "options": ["아이스"], "qty": 2 }]),
            &json!({ "amount": 9000.0, "currency": "KRW", "rvn": 3000.0 }),
            at,
            Some("12"),
        )
        .unwrap();
    }

    /// 12-28 검토: 결제 판정은 한 곳 — 모자란 돈·늦은 돈·기록 없는 주문은 자동으로 결제가 되지 않는다.
    #[test]
    fn 결제_판정은_금액과_시각을_본다() {
        let j = |r: &[(i64, f64)], want| judge_payment(r, want, 1000, 9_999);
        assert_eq!(j(&[], 100.0), Money::None);
        assert_eq!(j(&[(900, 0.01)], 100.0), Money::Short);
        assert_eq!(j(&[(900, 100.0)], 100.0), Money::Paid, "사장이 나중에 봐도 제때 낸 돈이다");
        assert_eq!(j(&[(900, 60.0), (950, 40.0)], 100.0), Money::Paid, "나눠 보낸 돈은 합친다");
        assert_eq!(j(&[(900, 60.0), (5000, 40.0)], 100.0), Money::Late, "나머지가 늦었다");
        assert_eq!(j(&[(1121, 100.0)], 100.0), Money::Late);
        assert_eq!(judge_payment(&[(900, 100.0)], 100.0, 0, 9_999), Money::Late, "정한 시각을 모르면 사장이 정한다");
        let row = |amount: f64, c: i64| json!({ "amount": amount, "confirmations": c });
        let many: Vec<Value> = (0..35).map(|_| row(29.0, 0)).chain([row(5.0, 1)]).collect();
        assert_eq!(settled_rows(&many, 30.0).len(), 1, "잘게 나눠 0회 확인으로 넘지 못한다");
        assert_eq!(settled_rows(&many[..1], 30.0).len(), 1);
        assert_eq!(j(&[(900, 100.0)], 0.0), Money::Late, "받을 금액을 모르면 사장이 정한다");
    }

    #[test]
    fn 결제_확인은_장부와_보낼_곳에_한_번만_적는다() {
        let _home = TestHome::new();
        let st = ServerState::default();
        let at = now_unix();
        open("Rpay", at);
        insert(&st, "Rpay", WAITING, at);
        crate::order_desk::public_order_add("Rpay", &json!([]), Some(json!({ "name": "가" })), at).unwrap();
        crate::order_desk::note_money("Rpay", 1.0, 3000.0);
        assert!(crate::order_desk::has_money("Rpay"));
        let mut fees: FeeLater = Vec::new();
        for _ in 0..2 {
            let mut m = st.order_state.lock().unwrap();
            confirm_paid(&st, &mut m, "Rpay", &["tx".to_string()], 1, 3000.0, 3000.0, &mut fees);
        }
        assert_eq!(st.order_state.lock().unwrap()["Rpay"].0, "paid");
        assert_eq!(fees[0].2, 30.0, "우리 몫이 빠졌다");
        let mut short: FeeLater = Vec::new();
        open("Rshort", at);
        insert(&st, "Rshort", SHORT, at);
        confirm_paid(&st, &mut st.order_state.lock().unwrap(), "Rshort", &[], 1, 1500.0, 3000.0, &mut short);
        assert_eq!(short[0].2, 15.0, "모자라게 받아 준 주문은 받은 만큼만 1%");
        assert!(!crate::order_desk::has_money("Rpay"), "결제된 주문은 확인할 곳에서 빠진다");
        assert!(crate::ledger::was_sold_near("Rpay", at));
        assert!(crate::ledger::pending_order("Rpay").is_none());
        assert_eq!(paid_row(&json!({ "rvn": 100.0 }), 1.0, 99.0)["rvn"], 1.0, "모자란 돈을 받아 준 주문의 환불은 받은 만큼");
        assert_eq!(paid_row(&json!({ "rvn": 100.0 }), 99.0, 99.0)["rvn"], 100.0);
    }

    #[test]
    fn 안_낸_주문이_많아도_돈_낸_주문은_안_밀려난다() {
        let mut m = std::collections::HashMap::new();
        m.insert("old-paid".to_string(), ("paid".to_string(), 1, 1u32));
        for i in 0..50 {
            m.insert(format!("w{i}"), (WAITING.to_string(), 100 + i, 0));
        }
        prune_old(&mut m, 10);
        assert!(m.contains_key("old-paid") && m.contains_key("w49") && !m.contains_key("w0"));
        assert!(m.len() <= 11);
        // 끝내지 않은 결제 주문이 가득해도 방금 만든 주문은 남는다.
        let now = now_unix();
        let mut m: std::collections::HashMap<_, _> = (0..500).map(|i| (format!("p{i}"), ("paid".to_string(), now - 100, 1u32))).collect();
        m.insert("new".into(), (WAITING.into(), now, 0));
        prune_old(&mut m, 500);
        assert!(m.contains_key("new"));
    }

    fn sale(address: &str, at: i64) {
        open(address, at - 30);
        assert!(crate::ledger::settle(address, "test-sale", at, 1).is_some());
    }

    fn insert(st: &ServerState, address: &str, status: &str, at: i64) {
        st.order_state
            .lock()
            .unwrap()
            .insert(address.into(), (status.into(), at, 7));
        st.order_table
            .lock()
            .unwrap()
            .insert(address.into(), "12".into());
        st.order_expect
            .lock()
            .unwrap()
            .insert(address.into(), 3000.0);
        st.order_until
            .lock()
            .unwrap()
            .insert(address.into(), at + 300);
        st.order_fee.lock().unwrap().insert(address.into(), 30.0);
    }

    #[test]
    fn waiting_and_real_paid_orders_roundtrip_with_all_metadata() {
        let _home = TestHome::new();
        let st = ServerState::default();
        let at = now_unix();
        sale("real-sale", at);
        st.order_paid_at.lock().unwrap().insert("real-sale".into(), at);
        for (address, status) in [
            ("waiting-order", WAITING),
            ("real-sale", "paid"),
            ("short-order", SHORT),
            ("expired-order", EXPIRED),
        ] {
            insert(&st, address, status, at);
        }
        persist_order_state(&st);
        let restored = ServerState::default();
        restore_order_state(&restored);
        assert_eq!(
            *st.order_state.lock().unwrap(),
            *restored.order_state.lock().unwrap()
        );
        assert_eq!(
            *st.order_table.lock().unwrap(),
            *restored.order_table.lock().unwrap()
        );
        assert_eq!(
            *st.order_expect.lock().unwrap(),
            *restored.order_expect.lock().unwrap()
        );
        assert_eq!(
            *st.order_until.lock().unwrap(),
            *restored.order_until.lock().unwrap()
        );
        assert_eq!(
            *st.order_fee.lock().unwrap(),
            *restored.order_fee.lock().unwrap()
        );
        assert_eq!(
            *st.order_paid_at.lock().unwrap(),
            *restored.order_paid_at.lock().unwrap()
        );
        assert!(restored.unverified_paid.lock().unwrap().is_empty());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                std::fs::metadata(order_state_path())
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                0o600
            );
        }
        assert!(!order_state_path().with_extension("json.tmp").exists());
    }

    #[test]
    fn corrupt_file_is_preserved_and_missing_file_is_harmless() {
        let home = TestHome::new();
        let st = ServerState::default();
        restore_order_state(&st);
        let broken = "{ broken order state";
        std::fs::write(order_state_path(), broken).unwrap();
        restore_order_state(&st);
        assert!(st.order_state.lock().unwrap().is_empty());
        assert!(!order_state_path().exists());
        let file = std::fs::read_dir(&home.dir)
            .unwrap()
            .flatten()
            .find(|e| {
                e.file_name()
                    .to_string_lossy()
                    .starts_with("order-state.json.corrupt-")
            })
            .expect("손상 파일을 보존해야 한다");
        assert_eq!(std::fs::read_to_string(file.path()).unwrap(), broken);
    }

    #[test]
    fn ticket_counter_survives_restart_and_resets_on_new_day() {
        let _home = TestHome::new();
        let st = ServerState::default();
        let previous = next_ticket(&st);
        persist_order_state(&st);
        let restored = ServerState::default();
        restore_order_state(&restored);
        assert_eq!(next_ticket(&restored), previous + 1);
        *restored.ticket_day.lock().unwrap() -= 1;
        persist_order_state(&restored);
        let tomorrow = ServerState::default();
        restore_order_state(&tomorrow);
        assert_eq!(next_ticket(&tomorrow), 1);
    }

    #[tokio::test]
    async fn forged_paid_states_are_kept_but_marked_unverified() {
        let _home = TestHome::new();
        let at = now_unix();
        sale("real-sale", at);
        let mut orders = vec![];
        for status in STATES {
            for address in [format!("forged-{status}"), "real-sale".into()] {
                orders.push(json!({ "address": address, "state": status, "at": at,
                    "ticket": 9, "table": "12", "expect": 1.0, "until": at + 300, "fee": 0.01 }));
            }
        }
        orders.push(json!({ "address": "invalid-state", "state": "invalid", "at": at,
            "ticket": 9, "table": "12", "expect": 1.0, "until": at + 300, "fee": 0.01 }));
        std::fs::write(
            order_state_path(),
            json!({ "version": 1, "saved_at": at,
            "next_ticket": 10, "ticket_day": 123, "orders": orders })
            .to_string(),
        )
        .unwrap();
        let st = ServerState::default();
        restore_order_state(&st);
        assert_eq!(st.order_state.lock().unwrap().len(), STATES.len() + 1);
        assert_eq!(st.order_state.lock().unwrap()["real-sale"].0, "done");
        assert_eq!(st.order_table.lock().unwrap().len(), STATES.len() + 1);
        assert_eq!(st.order_expect.lock().unwrap().len(), STATES.len() + 1);
        assert_eq!(st.order_until.lock().unwrap().len(), STATES.len() + 1);
        assert_eq!(st.order_fee.lock().unwrap().len(), STATES.len() + 1);
        assert_eq!(st.unverified_paid.lock().unwrap().len(), STATES.len());
        assert!(!st.unverified_paid.lock().unwrap().contains("real-sale"));
        assert!(st.order_paid_at.lock().unwrap().is_empty()); // 구형 파일은 at 으로 대조한다.
        assert_eq!(*st.next_ticket.lock().unwrap(), 10);
        assert_eq!(*st.ticket_day.lock().unwrap(), 123);

        let (status, value) = request(
            &st, "/api/admin/states", "GET", Some("staff"), "localhost", json!({}),
        ).await;
        assert_eq!(status, StatusCode::OK);
        let rows = value["orders"].as_array().unwrap();
        assert_eq!(rows.len(), STATES.len() + 1);
        for row in rows {
            assert_eq!(row["unverified"], row["address"] != "real-sale");
        }
        for state in STATES {
            let address = format!("forged-{state}");
            assert_eq!(st.order_state.lock().unwrap()[&address], (state.into(), at, 9));
            assert!(st.unverified_paid.lock().unwrap().contains(&address));
            assert_eq!(st.order_table.lock().unwrap()[&address], "12");
            assert_eq!(st.order_expect.lock().unwrap()[&address], 1.0);
            assert_eq!(st.order_until.lock().unwrap()[&address], at + 300);
            assert_eq!(st.order_fee.lock().unwrap()[&address], 0.01);
            let (status, value) = request(
                &st, &format!("/api/order-state?a={address}"), "GET", None, "localhost", json!({}),
            ).await;
            assert_eq!(status, StatusCode::OK);
            assert_eq!(value, json!({"state": "unknown", "ticket": 0}));
        }
        let (status, value) = request(
            &st, "/api/order-state?a=real-sale", "GET", None, "localhost", json!({}),
        ).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(value["state"], "done");
        assert_eq!(value["ticket"], 9);
    }

    #[tokio::test]
    async fn paid_at_verifies_orders_completed_days_after_payment() {
        let _home = TestHome::new();
        let st = ServerState::default();
        let at = now_unix();
        let paid_at = at - 3 * 86_400;
        sale("slow-order", paid_at);
        insert(&st, "slow-order", "done", at);
        st.order_paid_at.lock().unwrap().insert("slow-order".into(), paid_at);
        assert!(!crate::ledger::was_sold_near("slow-order", at));
        assert!(crate::ledger::was_sold_near("slow-order", paid_at));
        persist_order_state(&st);
        let restored = ServerState::default();
        restore_order_state(&restored);
        assert_eq!(restored.order_state.lock().unwrap()["slow-order"], ("done".into(), at, 7));
        assert_eq!(restored.order_paid_at.lock().unwrap()["slow-order"], paid_at);
        assert!(restored.unverified_paid.lock().unwrap().is_empty());
        let (status, value) = request(
            &restored, "/api/admin/states", "GET", Some("staff"), "localhost", json!({}),
        ).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(value["orders"][0]["unverified"], false);
        assert_eq!(value["orders"][0]["amount"], 9000.0);
    }

    #[test]
    fn saved_tokens_are_private_and_leave_no_temporary_file() {
        let _home = TestHome::new();
        let st = ServerState::default();
        save_tokens(&st.token.lock().unwrap(), &st.role_tokens.lock().unwrap()).unwrap();
        assert!(load_tokens().is_some());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(tokens_path()).unwrap().permissions().mode() & 0o777, 0o600);
        }
        assert!(!tokens_path().with_extension("json.tmp").exists());
    }

    #[test]
    fn only_done_older_than_seven_days_is_omitted_from_disk() {
        let _home = TestHome::new();
        let st = ServerState::default();
        insert(&st, "old-done", "done", now_unix() - 8 * 86_400);
        insert(&st, "recent-done", "done", now_unix() - 6 * 86_400);
        insert(&st, "old-waiting", WAITING, now_unix() - 8 * 86_400);
        persist_order_state(&st);
        let saved: SavedOrderState =
            serde_json::from_slice(&std::fs::read(order_state_path()).unwrap()).unwrap();
        assert_eq!(saved.orders.len(), 2);
        assert!(saved.orders.iter().all(|r| r.address != "old-done"));
    }

    async fn request(
        st: &ServerState,
        path: &str,
        method: &str,
        role: Option<&str>,
        host: &str,
        body: Value,
    ) -> (StatusCode, Value) {
        request_raw(st, path, method, role, host, body.to_string()).await
    }

    async fn request_raw(
        st: &ServerState, path: &str, method: &str, role: Option<&str>, host: &str, body: String,
    ) -> (StatusCode, Value) {
        let mut req = axum::http::Request::builder()
            .uri(path)
            .method(method)
            .header("host", host)
            .header("content-type", "application/json");
        if let Some(role) = role {
            let token = if role == "owner" {
                st.token.lock().unwrap().clone()
            } else {
                st.role_tokens.lock().unwrap()[role].clone()
            };
            req = req.header("x-playx-token", token);
        }
        let mut request = req.body(axum::body::Body::from(body)).unwrap();
        if role.is_some() { request.extensions_mut().insert(crate::shopseal::SealedInner); }
        let response = build_phone_router(st.clone())
            .oneshot(request)
            .await
            .unwrap();
        let status = response.status();
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .unwrap();
        (status, serde_json::from_slice(&bytes).unwrap())
    }

    #[tokio::test]
    async fn member_groups_roles_validation_policy_and_remote_gate() {
        let _home = TestHome::new();
        let st = ServerState::default();
        st.role_tokens.lock().unwrap().insert("customer".into(), "synthetic-customer-token".into());
        crate::member_privacy::member_groups_set(vec!["Alpha".into()], None).unwrap();
        crate::pass::save_member("ROOT/M#ABCD".into(), "Synthetic A".into(), "000-0000-7391".into(),
            "period".into(), 20990101, 0, "".into(), now_unix(), None).unwrap();
        let path = "/api/scan/member-groups";
        // 문 앞 태블릿(scanner)은 분류를 못 바꾼다 — 아무나 만지는 자리다.
        let (status, body) = request(&st, path, "POST", Some("scanner"), "localhost",
            json!({"code":"ROOT/M#ABCD","groups":["Alpha"]})).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(body["code"], "FORBIDDEN_ROLE");
        for role in ["owner", "staff"] {
            let (status, body) = request(&st, path, "POST", Some(role), "localhost",
                json!({"code":" root/m#abcd ","groups":[" Alpha ","Alpha"]})).await;
            assert_eq!(status, StatusCode::OK, "{body}");
            assert_eq!(body, json!({"code":"ROOT/M#ABCD","groups":["Alpha"]}));
        }
        for (role, code) in [(None, "BAD_TOKEN"), (Some("customer"), "FORBIDDEN_ROLE")] {
            let (status, body) = request_raw(&st, path, "POST", role, "localhost", "{broken".into()).await;
            assert_eq!(status, StatusCode::UNAUTHORIZED);
            assert_eq!(body["code"], code);
            assert!(body["error"].is_string());
        }
        for raw in ["{broken".to_string(), "[]".into(), "null".into(),
            json!({"code":"ROOT/M#ABCD"}).to_string(),
            json!({"code":"ROOT/M#ABCD","groups":null}).to_string(),
            json!({"code":"ROOT/M#ABCD","groups":"Alpha"}).to_string(),
            json!({"code":"ROOT/M#ABCD","groups":[1]}).to_string(),
            json!({"code":"ROOT/M#ABCD","groups":["Unknown"]}).to_string(),
            json!({"code":"ROOT/M#ABCD","groups":vec!["Alpha";6]}).to_string(),
            json!({"code":7,"groups":[]}).to_string(),
        ] {
            let (status, body) = request_raw(&st, path, "POST", Some("staff"), "localhost", raw).await;
            assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
            assert_eq!(body["code"], "GROUP_INVALID");
            assert!(body["error"].is_string());
        }
        for (code, expected_status, expected_code) in [
            ("bad code", StatusCode::BAD_REQUEST, "CODE_INVALID"),
            ("", StatusCode::BAD_REQUEST, "CODE_INVALID"),
            ("MISSING", StatusCode::NOT_FOUND, "NOT_MEMBER"),
        ] {
            let (status, body) = request(&st, path, "POST", Some("staff"), "localhost", json!({"code":code,"groups":[]})).await;
            assert_eq!(status, expected_status);
            assert_eq!(body["code"], expected_code);
            assert!(body["error"].is_string());
        }
        let (status, info) = request(&st, "/api/scan/member-info?code=ROOT/M%23ABCD", "GET", Some("staff"), "localhost", json!({})).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(info["groups"], json!(["Alpha"]));
        crate::pass::save_member("ROOT/M#ABCD".into(), "Synthetic A".into(), "000-0000-7391".into(),
            "period".into(), 20200101, 0, "".into(), now_unix(), None).unwrap();
        crate::pass::redact_expired_members(now_unix(), 6).unwrap();
        let (status, body) = request(&st, path, "POST", Some("staff"), "localhost", json!({"code":"ROOT/M#ABCD","groups":[]})).await;
        assert_eq!(status, StatusCode::CONFLICT);
        assert_eq!(body["code"], "MEMBER_REDACTED");
        let (status, info) = request(&st, "/api/scan/member-info?code=ROOT/M%23ABCD", "GET", Some("staff"), "localhost", json!({})).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(info["redacted"], true);
        assert_eq!(info["groups"], json!([]));
        let (status, body) = request(&st, path, "POST", Some("owner"), "shop.example", json!({"code":"MISSING","groups":[]})).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(body["code"], "REMOTE_OFF");
        crate::member_privacy::member_privacy_set("none".into(), 6).unwrap();
        let (status, body) = request_raw(&st, path, "POST", Some("staff"), "localhost", "{broken".into()).await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_eq!(body["code"], "MEMBER_INFO_OFF");
    }

    #[tokio::test]
    async fn member_search_roles_validation_policy_and_remote_gate() {
        let _home = TestHome::new();
        let st = ServerState::default();
        st.role_tokens.lock().unwrap().insert("customer".into(), "synthetic-customer-token".into());
        crate::member_privacy::member_groups_set(vec!["Alpha".into()], None).unwrap();
        // 문 앞 태블릿(scanner)은 명단을 훑지 못한다.
        let (status, body) = request(&st, "/api/scan/member-search?status=active", "GET", Some("scanner"), "localhost", json!({})).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(body["code"], "FORBIDDEN_ROLE");
        for role in ["owner", "staff"] {
            let (status, body) = request(&st, "/api/scan/member-search?q=Synthetic", "GET", Some(role), "localhost", json!({})).await;
            assert_eq!(status, StatusCode::OK);
            assert_eq!(body, json!({"results":[],"more":false}));
        }
        for (role, code) in [(None, "BAD_TOKEN"), (Some("customer"), "FORBIDDEN_ROLE")] {
            let (status, body) = request(&st, "/api/scan/member-search", "GET", role, "localhost", json!({})).await;
            assert_eq!(status, StatusCode::UNAUTHORIZED);
            assert_eq!(body["code"], code);
        }
        for query in ["", "?q=", "?q=%20%20", "?q=A", "?q=ABCDEFGHIJKLMNOPQRSTU", "?q=ab%09",
            "?q=%00ab", "?q=A&group=Alpha", "?status=unknown", "?group=Unknown", "?status=", "?group="] {
            let (status, body) = request(&st, &format!("/api/scan/member-search{query}"), "GET", Some("staff"), "localhost", json!({})).await;
            assert_eq!(status, StatusCode::BAD_REQUEST, "{query}: {body}");
            assert_eq!(body["code"], "QUERY_INVALID");
            assert!(body["error"].is_string());
        }
        for query in ["?q=AB", "?q=ABCDEFGHIJKLMNOPQRST", "?q=%EA%B0%80%EB%82%98", "?q=%20%20&group=Alpha"] {
            let (status, _) = request(&st, &format!("/api/scan/member-search{query}"), "GET", Some("staff"), "localhost", json!({})).await;
            assert_eq!(status, StatusCode::OK, "{query}");
        }
        // Twenty Unicode characters are valid even though they occupy sixty bytes.
        for (count, expected) in [(20, StatusCode::OK), (21, StatusCode::BAD_REQUEST)] {
            let path = format!("/api/scan/member-search?q={}", "%EA%B0%80".repeat(count));
            let (status, body) = request(&st, &path, "GET", Some("staff"), "localhost", json!({})).await;
            assert_eq!(status, expected);
            if count == 21 { assert_eq!(body["code"], "QUERY_INVALID"); }
        }
        let (status, body) = request(&st, "/api/scan/member-search?q=Synthetic", "GET", Some("owner"), "shop.example", json!({})).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(body["code"], "REMOTE_OFF");
        crate::member_privacy::member_privacy_set("none".into(), 6).unwrap();
        let (status, body) = request(&st, "/api/scan/member-search", "GET", Some("staff"), "localhost", json!({})).await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_eq!(body["code"], "MEMBER_INFO_OFF");
    }

    // Check the entire serialized response, not merely an absent phone field.
    fn assert_search_has_no_private_data(body: &Value) {
        let raw = body.to_string();
        for forbidden in ["000-0000-7391", "00000007391", "7391", "phone", "memo", "note", "extra", "synthetic private"] {
            assert!(!raw.contains(forbidden), "search leaked {forbidden}: {raw}");
        }
    }

    #[tokio::test]
    async fn member_search_matches_filters_redaction_limit_and_never_exposes_phone() {
        let _home = TestHome::new();
        let st = ServerState::default();
        let now = now_unix();
        crate::member_privacy::member_groups_set(vec!["Alpha".into(), "Beta".into()], None).unwrap();
        for (index, code, name, kind, expiry, visits, group) in [
            (0, "ROOT/M#ABCD", "Synthetic A", "period", 20990101, 0, "Alpha"),
            (1, "ROOT/M#EFGH", "Synthetic B", "period", crate::pass::today_ymd(now + 86400), 0, "Beta"),
            (2, "ROOT/M#JKLM", "Synthetic C", "punch", 0, 0, "Beta"),
            (3, "ROOT/M#NPQR", "Synthetic D", "punch", 0, 8, "Alpha"),
            (4, "ROOT/M#STUV", "Synthetic Redacted", "period", 20200101, 0, "Alpha"),
        ] {
            crate::pass::save_member(code.into(), name.into(), "000-0000-7391".into(), kind.into(), expiry, visits,
                "synthetic private note".into(), now + index, Some(json!({"private":"synthetic private extra"}))).unwrap();
            crate::pass::append_memo(code, "staff", "synthetic private memo", now).unwrap();
            crate::pass::assign_groups(code, vec![group.into()], now).unwrap();
        }
        assert_eq!(crate::pass::redact_expired_members(now, 6).unwrap(), 1);
        for (query, expected) in [
            ("?q=sYnThEtIc%20a", vec!["ROOT/M#ABCD"]),
            ("?q=m%23abcd", vec!["ROOT/M#ABCD"]),
            ("?q=7391", vec!["ROOT/M#NPQR", "ROOT/M#JKLM", "ROOT/M#EFGH", "ROOT/M#ABCD"]),
            ("?q=391", vec![]), ("?q=0000", vec![]), ("?q=00000007391", vec![]),
            ("?group=Alpha", vec!["ROOT/M#NPQR", "ROOT/M#ABCD"]),
            ("?status=active", vec!["ROOT/M#NPQR", "ROOT/M#ABCD"]),
            ("?status=ending", vec!["ROOT/M#EFGH"]), ("?status=over", vec!["ROOT/M#JKLM"]),
            ("?q=Synthetic&group=Beta&status=ending", vec!["ROOT/M#EFGH"]),
            ("?q=STUV", vec![]), ("?q=Redacted", vec![]),
        ] {
            let (status, body) = request(&st, &format!("/api/scan/member-search{query}"), "GET", Some("staff"), "localhost", json!({})).await;
            assert_eq!(status, StatusCode::OK, "{query}: {body}");
            assert_eq!(body["more"], false);
            assert_search_has_no_private_data(&body);
            let rows = body["results"].as_array().unwrap();
            let codes: Vec<_> = rows.iter().map(|r| r["code"].as_str().unwrap()).collect();
            assert_eq!(codes, expected, "{query}");
            let roster = crate::pass::list_members(now).unwrap();
            for row in rows {
                assert_eq!(row.as_object().unwrap().len(), 7);
                let original = roster["members"].as_array().unwrap().iter().find(|r| r["asset"] == row["code"]).unwrap();
                assert_eq!(row["status"], original["status"]);
                assert_eq!(row["until"], original["expires"]);
                assert_eq!(row["groups"], original["groups"]);
                if row["kind"] == "punch" { assert_eq!(row["visits_left"], original["left"]); }
                else { assert!(row["visits_left"].is_null()); }
            }
        }
        for i in 0..31 {
            crate::pass::save_member(format!("BATCH-{i:02}"), format!("Synthetic Batch {i:02}"), "000-0000-7391".into(),
                "period".into(), 20990101, 0, "synthetic private note".into(), now + i, None).unwrap();
        }
        let (status, body) = request(&st, "/api/scan/member-search?q=Batch", "GET", Some("staff"), "localhost", json!({})).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["results"].as_array().unwrap().len(), 30);
        assert_eq!(body["more"], true);
        assert_eq!(body["results"][0]["code"], "BATCH-30");
        assert_eq!(body["results"][29]["code"], "BATCH-01");
        assert_search_has_no_private_data(&body);
        crate::pass::remove_member("BATCH-30".into()).unwrap();
        let (status, body) = request(&st, "/api/scan/member-search?q=Batch", "GET", Some("staff"), "localhost", json!({})).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["results"].as_array().unwrap().len(), 30);
        assert_eq!(body["more"], false);
        assert_search_has_no_private_data(&body);
    }

    #[tokio::test]
    async fn member_registration_and_policy_groups_validate_and_persist() {
        let _home = TestHome::new();
        let st = ServerState::default();
        crate::member_privacy::member_groups_set(vec!["Alpha".into()], None).unwrap();
        let (status, policy) = request(&st, "/api/scan/member-policy", "GET", Some("scanner"), "localhost", json!({})).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(policy["groups"], json!(["Alpha"]));
        let tickets = crate::ticket::issue_for_order("synthetic-groups", &json!([{"name":"Pass","qty":1}]),
            &json!([{"name":"Pass","pass_months":1}]), now_unix());
        let registration = json!({"code":tickets[0]["code"], "name":"Synthetic A", "phone":"0000", "consent":true,
            "consent_version":crate::member_privacy::CONSENT_VERSION, "groups":[" Alpha ","Alpha"]});
        for invalid in [json!(["Unknown"]), json!(null), json!("Alpha"), json!([1]), json!(vec!["Alpha";6])] {
            let mut input = registration.clone();
            input["groups"] = invalid;
            let (status, body) = request(&st, "/api/scan/member", "POST", Some("staff"), "localhost", input).await;
            assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
            assert_eq!(body["code"], "GROUP_INVALID");
            assert!(body["error"].is_string());
        }
        // Invalid groups cannot preempt consent, version or the disabled policy.
        for (consent, version, level, expected_status, expected_code) in [
            (false, "stale", "none", StatusCode::BAD_REQUEST, "CONSENT_REQUIRED"),
            (true, "stale", "none", StatusCode::BAD_REQUEST, "CONSENT_VERSION_STALE"),
            (true, crate::member_privacy::CONSENT_VERSION, "none", StatusCode::FORBIDDEN, "MEMBER_INFO_OFF"),
        ] {
            crate::member_privacy::member_privacy_set(level.into(), 6).unwrap();
            let mut input = registration.clone();
            input["consent"] = json!(consent);
            input["consent_version"] = json!(version);
            input["groups"] = json!(7);
            let (status, body) = request(&st, "/api/scan/member", "POST", Some("staff"), "localhost", input).await;
            assert_eq!(status, expected_status);
            assert_eq!(body["code"], expected_code);
        }
        crate::member_privacy::member_privacy_set("name_last4".into(), 6).unwrap();
        let (status, body) = request(&st, "/api/scan/member", "POST", Some("staff"), "localhost", registration).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        assert_eq!(crate::pass::member_info(body["code"].as_str().unwrap(), now_unix()).unwrap()["groups"], json!(["Alpha"]));
        std::fs::write(crate::paths::app_file("member_groups.json"), b"synthetic corrupt groups").unwrap();
        for path in ["/api/scan/member-policy", "/api/scan/member-search?q=Synthetic"] {
            let (status, body) = request(&st, path, "GET", Some("staff"), "localhost", json!({})).await;
            assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
            assert_eq!(body["code"], "MEMBER_POLICY_UNAVAILABLE");
            assert!(body["error"].is_string());
        }
    }

    #[tokio::test]
    async fn member_memos_use_real_roles_and_http_codes() {
        let _home = TestHome::new();
        let st = ServerState::default();
        st.role_tokens.lock().unwrap().insert("customer".into(), "synthetic-customer-token".into());
        let asset = "ROOT/M#ABCD";
        crate::pass::save_member(asset.into(), "Synthetic Member".into(), "0000".into(),
            "punch".into(), 20260101, 10, "".into(), now_unix(), None).unwrap();
        for (path, expected) in [
            ("/api/scan/member-info", "CODE_INVALID"),
            ("/api/scan/member-info?code=", "CODE_INVALID"),
            ("/api/scan/member-info?code=bad%20code", "CODE_INVALID"),
            ("/api/scan/member-info?code=%EA%B0%80", "CODE_INVALID"),
            ("/api/scan/member-info?code=missing", "NOT_MEMBER"),
        ] {
            let (status, body) = request(&st, path, "GET", Some("staff"), "localhost", json!({})).await;
            assert_eq!(status, if expected == "NOT_MEMBER" { StatusCode::NOT_FOUND } else { StatusCode::BAD_REQUEST });
            assert_eq!(body["code"], expected);
            assert!(body["error"].is_string());
        }
        let long_path = format!("/api/scan/member-info?code={}", "A".repeat(65));
        let (status, body) = request(&st, &long_path, "GET", Some("staff"), "localhost", json!({})).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(body["code"], "CODE_INVALID");
        for role in [None, Some("customer")] {
            for (path, method) in [("/api/scan/member-info?code=ROOT/M%23ABCD", "GET"), ("/api/scan/member-memo", "POST")] {
                let (status, body) = request(&st, path, method, role, "localhost", json!({"code":asset,"text":"synthetic denied memo"})).await;
                assert_eq!(status, StatusCode::UNAUTHORIZED);
                assert_eq!(body["code"], if role.is_some() { "FORBIDDEN_ROLE" } else { "BAD_TOKEN" });
            }
        }
        // 문 앞 태블릿(scanner)은 메모를 읽지도 쓰지도 못한다.
        for (path, method) in [("/api/scan/member-memo", "POST"), ("/api/scan/member-info?code=ROOT/M%23ABCD", "GET")] {
            let (status, body) = request(&st, path, method, Some("scanner"), "localhost", json!({"code":asset,"text":"synthetic"})).await;
            assert_eq!(status, StatusCode::UNAUTHORIZED, "{path}");
            assert_eq!(body["code"], "FORBIDDEN_ROLE");
        }
        for (index, role) in ["staff", "owner"].iter().enumerate() {
            let (status, body) = request(&st, "/api/scan/member-memo", "POST", Some(role), "localhost",
                json!({"code":" root/m#abcd ","text":format!("synthetic memo {role}")})).await;
            assert_eq!(status, StatusCode::OK, "{body}");
            assert_eq!(body["code"], asset);
            assert_eq!(body["memos"].as_array().unwrap().len(), index + 1);
            assert_eq!(body["memos"][index]["by"], *role);
            assert!(body["memos"][index]["at"].is_i64());
            let (status, info) = request(&st, "/api/scan/member-info?code=%20root/m%23abcd%20", "GET", Some(role), "localhost", json!({})).await;
            assert_eq!(status, StatusCode::OK, "{info}");
            assert_eq!(info, json!({"code":asset,"name":"Synthetic Member","until":20260101,
                "kind":"punch","visits_left":10,"memos":body["memos"],"groups":[],"redacted":false}));
            assert!(info.get("phone").is_none());
        }
        for raw in ["{invalid synthetic JSON".to_string(), json!({"code":asset,"text":""}).to_string(),
            json!({"code":asset,"text":"가".repeat(301)}).to_string(),
            json!({"code":asset,"text":"synthetic\tbad"}).to_string(),
            json!({"code":123,"text":"synthetic"}).to_string(),
            json!({"code":asset,"text":123}).to_string(),
            json!({"code":"bad code","text":"synthetic"}).to_string()] {
            let (status, body) = request_raw(&st, "/api/scan/member-memo", "POST", Some("staff"), "localhost", raw).await;
            assert_eq!(status, StatusCode::BAD_REQUEST);
            assert_eq!(body["code"], "MEMO_INVALID");
        }
        let (status, body) = request(&st, "/api/scan/member-memo", "POST", Some("staff"), "localhost",
            json!({"code":"MISSING","text":"synthetic"})).await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        assert_eq!(body["code"], "NOT_MEMBER");
        for i in 2..50 { crate::pass::append_memo(asset, "staff", &format!("synthetic limit {i}"), now_unix()).unwrap(); }
        let (status, body) = request(&st, "/api/scan/member-memo", "POST", Some("staff"), "localhost",
            json!({"code":asset,"text":"synthetic overflow"})).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(body["code"], "MEMO_LIMIT");
        crate::pass::save_member("REDACTED".into(), "Synthetic Member".into(), "0000".into(),
            "period".into(), 20200101, 0, "".into(), 1, None).unwrap();
        crate::pass::redact_expired_members(now_unix(), 6).unwrap();
        let (status, body) = request(&st, "/api/scan/member-memo", "POST", Some("staff"), "localhost",
            json!({"code":"REDACTED","text":"synthetic blocked"})).await;
        assert_eq!(status, StatusCode::CONFLICT);
        assert_eq!(body["code"], "MEMBER_REDACTED");
        for role in ["staff", "scanner", "owner"] {
            let tickets = crate::ticket::issue_for_order(&format!("synthetic-memo-{role}"),
                &json!([{"name":"Synthetic Pass","qty":1}]), &json!([{"name":"Synthetic Pass","pass_months":1}]), now_unix());
            let code = tickets[0]["code"].as_str().unwrap();
            for (memo, expected) in [(json!(123), "MEMBER_REGISTRATION_FAILED"), (json!("synthetic\tbad"), "MEMO_INVALID")] {
                let (status, body) = request(&st, "/api/scan/member", "POST", Some(role), "localhost",
                    json!({"code":code,"name":"Synthetic Member","phone":"0000","consent":true,
                        "consent_version":crate::member_privacy::CONSENT_VERSION,"memo":memo})).await;
                assert_eq!(status, StatusCode::BAD_REQUEST);
                assert_eq!(body["code"], expected);
                assert!(crate::pass::member_info(code, now_unix()).is_err());
            }
            let (status, body) = request(&st, "/api/scan/member", "POST", Some(role), "localhost",
                json!({"code":code,"name":"Synthetic Member","phone":"0000","consent":true,
                    "consent_version":crate::member_privacy::CONSENT_VERSION,"memo":"synthetic first memo"})).await;
            assert_eq!(status, StatusCode::OK, "{body}");
            let info = crate::pass::member_info(code, now_unix()).unwrap();
            assert_eq!(info["memos"][0]["by"], role);
            assert_eq!(info["memos"][0]["text"], "synthetic first memo");
            assert!(info["visits_left"].is_null());
        }
        crate::member_privacy::member_privacy_set("none".into(), 6).unwrap();
        for (path, method) in [("/api/scan/member-info?code=ROOT/M%23ABCD", "GET"), ("/api/scan/member-memo", "POST")] {
            let (status, body) = request(&st, path, method, Some("staff"), "localhost", json!({})).await;
            assert_eq!(status, StatusCode::FORBIDDEN);
            assert_eq!(body["code"], "MEMBER_INFO_OFF");
        }
    }

    #[tokio::test]
    async fn member_policy_and_registration_return_real_http_codes() {
        let _home = TestHome::new();
        let st = ServerState::default();
        for role in ["staff", "scanner", "owner"] {
            let (status, policy) = request(&st, "/api/scan/member-policy", "GET", Some(role), "localhost", json!({})).await;
            assert_eq!(status, StatusCode::OK);
            assert_eq!(policy, json!({"groups":[], "level":"name_last4", "retention_months":6,
                "consent_version": crate::member_privacy::CONSENT_VERSION,
                "consent_text": crate::member_privacy::consent_text(&crate::member_privacy::Policy::default())}));
        }
        let (status, body) = request(&st, "/api/scan/member-policy", "GET", None, "localhost", json!({})).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(body["code"], "BAD_TOKEN");
        for (role, expected_status, expected_code) in [
            (None, StatusCode::UNAUTHORIZED, "BAD_TOKEN"),
            (Some("staff"), StatusCode::BAD_REQUEST, "MEMBER_REGISTRATION_FAILED"),
        ] {
            let mut req = axum::http::Request::builder().uri("/api/scan/member")
                .method("POST").header("host", "localhost").header("content-type", "application/json");
            if let Some(role) = role {
                req = req.header("x-playx-token", st.role_tokens.lock().unwrap()[role].clone());
            }
            let mut inner = req.body(axum::body::Body::from("{invalid synthetic JSON")).unwrap();
            if role.is_some() { inner.extensions_mut().insert(crate::shopseal::SealedInner); }
            let response = build_phone_router(st.clone()).oneshot(inner).await.unwrap();
            assert_eq!(response.status(), expected_status);
            let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
            let body: Value = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(body["code"], expected_code);
        }
        for consent in [None, Some(json!(false)), Some(json!("true")), Some(json!(1))] {
            let mut body = json!({"code":"test", "name":"Synthetic Member", "phone":"1234"});
            if let Some(consent) = consent { body["consent"] = json!(consent); }
            let (status, body) = request(&st, "/api/scan/member", "POST", Some("staff"), "localhost", body).await;
            assert_eq!(status, StatusCode::BAD_REQUEST);
            assert_eq!(body["code"], "CONSENT_REQUIRED");
        }
        for version in [None, Some(json!("member-privacy-v1")), Some(json!(1))] {
            let mut body = json!({"code":"test", "name":"Synthetic Member", "consent":true});
            if let Some(version) = version { body["consent_version"] = version; }
            let (status, body) = request(&st, "/api/scan/member", "POST", Some("staff"), "localhost", body).await;
            assert_eq!(status, StatusCode::BAD_REQUEST);
            assert_eq!(body["code"], "CONSENT_VERSION_STALE");
        }
        for field in ["code", "name", "phone"] {
            let mut body = json!({"code":"test", "name":"Synthetic Member", "phone":"1234", "consent":false});
            body[field] = json!(123);
            let (status, body) = request(&st, "/api/scan/member", "POST", Some("staff"), "localhost", body).await;
            assert_eq!(status, StatusCode::BAD_REQUEST);
            assert_eq!(body["code"], "MEMBER_REGISTRATION_FAILED");
        }
        crate::member_privacy::member_privacy_set("none".into(), 6).unwrap();
        let (status, body) = request(&st, "/api/scan/member", "POST", Some("staff"), "localhost",
            json!({"code":"test", "name":"Synthetic Member", "consent":true, "consent_version":crate::member_privacy::CONSENT_VERSION})).await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_eq!(body["code"], "MEMBER_INFO_OFF");
        crate::member_privacy::member_privacy_set("name".into(), 3).unwrap();
        let issued = crate::ticket::issue_for_order("policy-test", &json!([{"name":"Pass", "qty":1}]),
            &json!([{"name":"Pass", "pass_months":1}]), now_unix());
        let (status, body) = request(&st, "/api/scan/member", "POST", Some("staff"), "localhost",
            json!({"code":issued[0]["code"], "name":"Synthetic Member", "phone":"12345678", "consent":true, "consent_version":crate::member_privacy::CONSENT_VERSION})).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        let (status, body) = request(&st, "/api/scan/in", "POST", Some("staff"), "localhost", json!({"asset":"test"})).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(body["code"], "FORBIDDEN_ROLE");
        std::fs::write(crate::paths::app_file("member_privacy.json"), b"invalid").unwrap();
        let (status, body) = request(&st, "/api/scan/member-policy", "GET", Some("staff"), "localhost", json!({})).await;
        assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(body["code"], "MEMBER_POLICY_UNAVAILABLE");
    }

    #[tokio::test]
    async fn auth_failures_have_distinct_json_codes() {
        let _home = TestHome::new();
        let st = ServerState::default();
        for (path, role, host, body, code) in [
            (
                "/api/admin/state",
                None,
                "localhost",
                json!({"address":"a", "state":"paid"}),
                "BAD_TOKEN",
            ),
            (
                "/api/admin/publish",
                Some("staff"),
                "localhost",
                json!({"shop":{}, "ai":""}),
                "FORBIDDEN_ROLE",
            ),
            (
                "/api/admin/state",
                Some("owner"),
                "shop.example",
                json!({"address":"a", "state":"paid"}),
                "REMOTE_OFF",
            ),
        ] {
            let (status, value) = request(&st, path, "POST", role, host, body).await;
            assert_eq!(status, StatusCode::UNAUTHORIZED);
            assert_eq!(value["code"], code);
        }
    }

    #[tokio::test]
    async fn admin_state_checks_existence_payment_staleness_and_every_transition() {
        let _home = TestHome::new();
        let st = ServerState::default();
        let at = now_unix();
        for (current, target, from, expected, code) in [
            (None, "invalid", None, 400, None),
            (None, "paid", None, 404, None),
            (Some(WAITING), "paid", None, 409, Some("NOT_PAID")),
            (Some(SHORT), "making", None, 409, Some("NOT_PAID")),
            (Some(EXPIRED), "done", None, 409, Some("NOT_PAID")),
            (Some("making"), "ready", Some("paid"), 409, Some("STALE")),
        ] {
            st.order_state.lock().unwrap().clear();
            if let Some(current) = current {
                insert(&st, "order", current, at);
            }
            let before = st.order_state.lock().unwrap().clone();
            let (status, value) = request(
                &st,
                "/api/admin/state",
                "POST",
                Some("owner"),
                "localhost",
                json!({"address":"order", "state":target, "from":from}),
            )
            .await;
            assert_eq!(status.as_u16(), expected);
            if let Some(code) = code {
                assert_eq!(value["code"], code);
            }
            assert_eq!(*st.order_state.lock().unwrap(), before);
        }
        sale("order", at);
        st.order_paid_at.lock().unwrap().insert("order".into(), at - 30);
        for (ci, current) in STATES.iter().enumerate() {
            for (ni, target) in STATES.iter().enumerate() {
                for from in [None, Some(*current)] {
                    insert(&st, "order", current, at);
                    let (status, value) = request(
                        &st,
                        "/api/admin/state",
                        "POST",
                        Some("staff"),
                        "localhost",
                        json!({"address":"order", "state":target, "from":from}),
                    )
                    .await;
                    if ci.abs_diff(ni) > 1 {
                        assert_eq!(status, StatusCode::BAD_REQUEST);
                        assert_eq!(value["code"], "SKIPPED_STATE");
                    } else {
                        assert_eq!(status, StatusCode::OK);
                        assert_eq!(value["ticket"], 7);
                        let restored = ServerState::default();
                        restore_order_state(&restored);
                        assert_eq!(restored.order_state.lock().unwrap()["order"].0, *target);
                        assert_eq!(restored.order_paid_at.lock().unwrap()["order"], at - 30);
                    }
                }
            }
        }
    }

    #[tokio::test]
    async fn admin_states_uses_sale_or_pending_details_and_empty_defaults() {
        let _home = TestHome::new();
        let st = ServerState::default();
        let at = now_unix();
        sale("sold", at);
        open("pending", at - 30);
        insert(&st, "sold", "ready", at);
        insert(&st, "pending", WAITING, at);
        insert(&st, "missing", "done", at);
        let (status, value) = request(
            &st,
            "/api/admin/states",
            "GET",
            Some("staff"),
            "localhost",
            json!({}),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        for row in value["orders"].as_array().unwrap() {
            assert_eq!(row["table"], "12");
            if row["address"] == "missing" {
                assert_eq!(row["items"], json!([]));
                for key in ["amount", "currency", "ordered_at"] {
                    assert!(row[key].is_null());
                }
            } else {
                assert_eq!(
                    row["items"],
                    json!([{ "name":"커피", "options":["아이스"], "qty":2 }])
                );
                assert_eq!(row["amount"], 9000.0);
                assert_eq!(row["currency"], "KRW");
                assert_eq!(row["ordered_at"], at - 30);
            }
        }
    }
}

/// 폰(TS)이 봉한 요청을 **진짜 라우터**에 넣는다 — RavenVault `docs/RV-shop-lan-seal-v1.md`.
/// 벡터는 `testdata/rv-shop-seal-vectors.json`(폰 `core/shop-remote/seal-vectors.json` 복사본, 합성 값만).
#[cfg(test)]
mod shop_seal_interop {
    use super::order_persistence_tests::TestHome;
    use super::*;
    use crate::shopseal::{install_key_for_test, open_response, set_test_now, Ctx};
    use tower::ServiceExt;

    fn vectors() -> Value {
        serde_json::from_str(include_str!("../testdata/rv-shop-seal-vectors.json")).unwrap()
    }
    fn h<const N: usize>(v: &Value) -> [u8; N] {
        crate::pairing::proto::unhex(v.as_str().unwrap(), "t").unwrap()
    }
    fn ctx(c: &Value) -> Ctx {
        Ctx::from_parts(h(&c["key"]), h(&c["eph_pub"]), h(&c["n"]))
    }
    /// 벡터의 토큰·키를 심은 가게. 회원 한 명(합성)을 만들어 둔다.
    fn shop(v: &Value) -> ServerState {
        let st = ServerState::default();
        *st.token.lock().unwrap() = v["tokens"]["owner"].as_str().unwrap().into();
        for r in ["staff", "scanner"] {
            st.role_tokens.lock().unwrap().insert(r.into(), v["tokens"][r].as_str().unwrap().into());
        }
        install_key_for_test(h(&v["desk_sk"]));
        crate::pass::save_member("ROOT/M#ABCD".into(), "Synthetic A".into(), "000-0000-7391".into(),
            "period".into(), 20990101, 0, "".into(), now_unix(), None).unwrap();
        st
    }
    async fn raw(st: &ServerState, method: &str, path: &str, host: &str, token: Option<&str>, body: String) -> (StatusCode, Value) {
        let mut req = axum::http::Request::builder().uri(path).method(method).header("host", host).header("content-type", "application/json");
        if let Some(t) = token {
            req = req.header("x-playx-token", t);
        }
        let resp = build_phone_router(st.clone()).oneshot(req.body(axum::body::Body::from(body)).unwrap()).await.unwrap();
        let status = resp.status();
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }
    async fn sealed(st: &ServerState, env: &Value) -> (StatusCode, Value) {
        raw(st, "POST", "/api/scan/sealed", "192.168.0.10:8790", None, env.to_string()).await
    }
    fn case<'a>(v: &'a Value, set: &str, label: &str) -> &'a Value {
        v[set].as_array().unwrap().iter().find(|c| c["label"] == label).unwrap()
    }

    #[tokio::test]
    async fn ts_sealed_requests_reach_the_real_member_handlers() {
        let _home = TestHome::new();
        let v = vectors();
        let st = shop(&v);

        // 회원 보기(직원) — 진짜 `api_scan_member_info` 가 답하고, 답은 봉해져 온다.
        let c = case(&v, "interop", "interop-info");
        set_test_now(Some(c["now_ms"].as_i64().unwrap() / 1000));
        let (status, env) = sealed(&st, &c["envelope"]).await;
        assert_eq!(status, StatusCode::OK);
        assert!(!env.to_string().contains("Synthetic"), "the answer is not readable on the wire");
        let ans = open_response(&ctx(c), &env).unwrap();
        assert_eq!(ans["status"], 200, "{ans}");
        assert_eq!(ans["body"]["name"], "Synthetic A");
        assert_eq!(ans["body"]["code"], "ROOT/M#ABCD");

        // 같은 봉투를 다시 → 재전송. 이유도 봉해서 온다.
        let (status, env) = sealed(&st, &c["envelope"]).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(open_response(&ctx(c), &env).unwrap()["body"]["code"], "SEAL_REPLAY");

        // 메모 적기(직원) — 쓰는 길도 진짜 처리기가 받는다.
        let c = case(&v, "interop", "interop-memo");
        set_test_now(Some(c["now_ms"].as_i64().unwrap() / 1000));
        let ans = open_response(&ctx(c), &sealed(&st, &c["envelope"]).await.1).unwrap();
        assert_eq!(ans["status"], 200, "{ans}");
        let memos = ans["body"]["memos"].as_array().unwrap();
        assert!(memos.iter().any(|m| m["text"] == "합성 메모 synthetic" && m["by"] == "staff"), "{ans}");

        // 검표 태블릿은 회원 보기를 못 한다 — 역할 검사는 원래 자리(roles::allowed)에서 돈다.
        let c = case(&v, "interop", "interop-scanner-info");
        set_test_now(Some(c["now_ms"].as_i64().unwrap() / 1000));
        let ans = open_response(&ctx(c), &sealed(&st, &c["envelope"]).await.1).unwrap();
        assert_eq!(ans["status"], 401);
        assert_eq!(ans["body"]["code"], "FORBIDDEN_ROLE");

        // 검표의 회원 등록(없는 표) — 진짜 등록 처리기의 거절이 그대로 봉해져 온다.
        let c = case(&v, "interop", "interop-register");
        set_test_now(Some(c["now_ms"].as_i64().unwrap() / 1000));
        let ans = open_response(&ctx(c), &sealed(&st, &c["envelope"]).await.1).unwrap();
        assert_eq!(ans["status"], 400, "{ans}");
        assert!(ans["body"]["code"].is_string());
        set_test_now(None);
    }

    #[tokio::test]
    async fn clock_wrong_token_tamper_and_outside_are_refused() {
        let _home = TestHome::new();
        let v = vectors();
        let st = shop(&v);
        let c = case(&v, "cases", "policy");
        let ts = c["now_ms"].as_i64().unwrap() / 1000;

        // 시계가 5분 넘게 다르면 봉해진 SEAL_CLOCK. 기억하지도 않는다(아래에서 다시 통과).
        set_test_now(Some(ts + 301));
        let ans = open_response(&ctx(c), &sealed(&st, &c["envelope"]).await.1).unwrap();
        assert_eq!((ans["status"].as_u64(), ans["body"]["code"].as_str()), (Some(401), Some("SEAL_CLOCK")));
        set_test_now(Some(ts - 301));
        let ans = open_response(&ctx(c), &sealed(&st, &c["envelope"]).await.1).unwrap();
        assert_eq!(ans["body"]["code"], "SEAL_CLOCK");
        set_test_now(Some(ts));
        let ans = open_response(&ctx(c), &sealed(&st, &c["envelope"]).await.1).unwrap();
        assert_eq!(ans["status"], 200);
        assert_eq!(ans["body"]["consent_version"], crate::member_privacy::CONSENT_VERSION);

        // 변조: 어느 토큰으로도 안 열린다 → 평문 401 BAD_TOKEN(옛 코드 그대로).
        let reg = case(&v, "cases", "register");
        set_test_now(Some(reg["now_ms"].as_i64().unwrap() / 1000));
        let mut bad = reg["envelope"].clone();
        let ct = bad["ct"].as_str().unwrap().to_string();
        bad["ct"] = json!(format!("{}{}", if &ct[..1] == "0" { "1" } else { "0" }, &ct[1..]));
        let (status, body) = sealed(&st, &bad).await;
        assert_eq!((status, body["code"].as_str()), (StatusCode::UNAUTHORIZED, Some("BAD_TOKEN")));
        // 봉투 모양이 틀리면 평문 400.
        let (status, body) = raw(&st, "POST", "/api/scan/sealed", "192.168.0.10:8790", None, "{nope".into()).await;
        assert_eq!((status, body["code"].as_str()), (StatusCode::BAD_REQUEST, Some("SEAL_BAD")));
        // 직원 토큰을 바꾸면(잃어버린 폰 끊기) 그 폰의 봉투는 더는 안 열린다.
        st.role_tokens.lock().unwrap().insert("staff".into(), "rotated-synthetic-token".into());
        let (status, body) = sealed(&st, &reg["envelope"]).await;
        assert_eq!((status, body["code"].as_str()), (StatusCode::UNAUTHORIZED, Some("BAD_TOKEN")));
        // 바깥(터널)에서는 봉함 길도 원격 관리가 꺼져 있으면 닫혀 있다.
        let (status, body) = raw(&st, "POST", "/api/scan/sealed", "quiet-owl.trycloudflare.com", None, reg["envelope"].to_string()).await;
        assert_eq!((status, body["code"].as_str()), (StatusCode::UNAUTHORIZED, Some("REMOTE_OFF")));
        set_test_now(None);
    }

    #[tokio::test]
    async fn old_plaintext_is_counted_and_blocked_only_when_the_owner_says_so() {
        let _home = TestHome::new();
        let v = vectors();
        let st = shop(&v);
        let staff = v["tokens"]["staff"].as_str().unwrap().to_string();
        let host = "192.168.0.10:8790";
        // Plaintext is always refused even when the legacy setting is false.
        for (method,path,body) in [
            ("GET","/api/scan/member-info?code=ROOT%2FM%23ABCD",String::new()),
            ("POST","/api/scan/check",json!({"query":"ROOT/M#ABCD"}).to_string()),
            ("GET","/api/admin/states",String::new()),
        ] {
            let (status,body)=raw(&st,method,path,host,Some(&staff),body).await;
            assert_eq!(status,StatusCode::FORBIDDEN);assert_eq!(body["code"],"SEAL_REQUIRED");
        }
        let _ = raw(&st,"GET","/api/scan/member-info?code=X",host,None,String::new()).await;
        assert_eq!(st.plain_seen.lock().unwrap().0,3);
        crate::shopseal::set_block_plain(true).unwrap();
        let (status,body)=raw(&st,"POST","/api/scan/member",host,Some(&staff),json!({"code":"x","name":"n"}).to_string()).await;
        assert_eq!((status,body["code"].as_str()),(StatusCode::FORBIDDEN,Some("SEAL_REQUIRED")));
        assert_eq!(st.plain_seen.lock().unwrap().0,4);
        // 봉함은 막기와 상관없이 지나간다 — 안쪽 요청은 확장값 표시가 있어 평문으로 안 센다.
        let c = case(&v, "interop", "interop-info");
        set_test_now(Some(c["now_ms"].as_i64().unwrap() / 1000));
        let ans = open_response(&ctx(c), &sealed(&st, &c["envelope"]).await.1).unwrap();
        assert_eq!(ans["status"], 200, "{ans}");
        assert_eq!(st.plain_seen.lock().unwrap().0, 4);
        // 네트워크에서 온 머리글로는 봉함 표시를 흉내 낼 수 없다(표시는 요청 확장값이다).
        let mut req = axum::http::Request::builder().uri("/api/scan/member-info?code=ROOT%2FM%23ABCD").method("GET")
            .header("host", host).header("x-playx-token", staff.as_str()).header("sealedinner", "1");
        req = req.header("x-rv-sealed", "1");
        let resp = build_phone_router(st.clone()).oneshot(req.body(axum::body::Body::empty()).unwrap()).await.unwrap();
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);
        crate::shopseal::set_block_plain(false).unwrap();
        set_test_now(None);
    }

    #[test]
    fn one_link_staff_url_only_when_sealed_started_and_reachable() {
        let k = "cd".repeat(32);
        assert_eq!(one_link_staff_url(true, "192.168.0.10", "aa", true, Some(&k)), Some(format!("ravenvault-shop://192.168.0.10:{PORT}/staff#t=aa&k={k}")));
        // 켜지 않았음 · 열쇠 만료 · 직원 열쇠 없음 · 봉함 키 없음/틀림 · 폰이 못 닿는 주소 → 없음(한 QR 에 가게 칸을 넣지 않는다).
        assert_eq!(one_link_staff_url(false, "192.168.0.10", "aa", true, Some(&k)), None);
        assert_eq!(one_link_staff_url(true, "192.168.0.10", "aa", false, Some(&k)), None);
        assert_eq!(one_link_staff_url(true, "192.168.0.10", "", true, Some(&k)), None);
        assert_eq!(one_link_staff_url(true, "192.168.0.10", "aa", true, None), None);
        assert_eq!(one_link_staff_url(true, "192.168.0.10", "aa", true, Some("zz")), None);
        assert_eq!(one_link_staff_url(true, "127.0.0.1", "aa", true, Some(&k)), None);
        assert_eq!(one_link_staff_url(true, "", "aa", true, Some(&k)), None);
        // 사장 주소는 절대 아니다.
        assert!(!one_link_staff_url(true, "192.168.0.10", "aa", true, Some(&k)).unwrap().contains("/admin"));
        // 읽기 명령은 서버를 켜거나 열쇠를 새로 만들지 않는다.
        let src = include_str!("server.rs");
        let body = &src[src.find("pub fn phone_staff_link(").unwrap()..];
        let body = &body[..body.find("\n}\n").unwrap()];
        assert!(!body.contains("renew_expired_role_tokens") && !body.contains("build_phone_router") && !body.contains("admin"));
    }

    #[test]
    fn staff_and_scanner_qr_are_app_only_and_carry_the_seal_key() {
        let (staff, scan) = role_urls("192.168.0.10", "aa", "bb", Some(&"cd".repeat(32)));
        assert_eq!(staff, format!("ravenvault-shop://192.168.0.10:{PORT}/staff#t=aa&k={}", "cd".repeat(32)));
        assert_eq!(scan, format!("ravenvault-shop://192.168.0.10:{PORT}/scan#t=bb&k={}", "cd".repeat(32)));
        let (staff, scan) = role_urls("192.168.0.10", "aa", "bb", None);
        assert_eq!((staff.as_str(), scan.as_str()), (format!("ravenvault-shop://192.168.0.10:{PORT}/staff#t=aa").as_str(), format!("ravenvault-shop://192.168.0.10:{PORT}/scan#t=bb").as_str()));
        // 봉함 길은 같은 가게 망에서만(손님 길 아님).
        assert!(!customer_path("/api/scan/sealed"));
    }
}

#[cfg(test)]
mod desktop_security_tests {
    use super::*;
    use tower::ServiceExt;
    pub(super) async fn request(st: &ServerState, path: &str, token: Option<&str>, body: &str) -> (StatusCode, Value) {
        let mut req = axum::http::Request::builder().uri(path)
            .method(if path.starts_with("/api/keepphoto") || path == crate::shopseal::SEAL_PATH { "POST" } else { "GET" })
            .header("host", "192.168.1.20:8790").header("content-type", "application/json");
        if let Some(t) = token { req = req.header("x-playx-token", t); }
        let r = build_phone_router(st.clone()).oneshot(req.body(axum::body::Body::from(body.to_string())).unwrap()).await.unwrap();
        let status = r.status();
        let bytes = axum::body::to_bytes(r.into_body(), 1_000_000).await.unwrap();
        (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }
    pub(super) fn envelope(token:&str,path:&str,method:&str,body:Value)->(Value,crate::shopseal::Ctx) {
        use chacha20poly1305::{XChaCha20Poly1305,XNonce};
        use chacha20poly1305::aead::{Aead,KeyInit,Payload};
        let desk=crate::shopseal::desk_key().unwrap();
        let secret=x25519_dalek::StaticSecret::from([9u8;32]);
        let eph=x25519_dalek::PublicKey::from(&secret).to_bytes();
        let shared=secret.diffie_hellman(&x25519_dalek::PublicKey::from(desk.public)).to_bytes();
        let key=crate::shopseal::derive_key(&shared,token);let n=rand::random::<[u8;24]>();
        let plain=serde_json::to_vec(&json!({"v":1,"m":method,"path":path,"ts":crate::shopseal::now(),"nonce":hex::encode(rand::random::<[u8;16]>()),"body":body})).unwrap();
        let aad=[b"rv-shop-seal-v1/req".as_slice(),&eph,&desk.public].concat();
        let ct=XChaCha20Poly1305::new((&key).into()).encrypt(XNonce::from_slice(&n),Payload{msg:&plain,aad:&aad}).unwrap();
        (json!({"v":1,"eph":hex::encode(eph),"n":hex::encode(n),"ct":hex::encode(ct)}),crate::shopseal::Ctx::from_parts(key,eph,n))
    }
    #[tokio::test]
    async fn legacy_move_never_returns_archive_or_passphrase() {
        let _home = super::order_persistence_tests::TestHome::new();
        let st = ServerState::default();
        let res = build_phone_router(st).oneshot(axum::http::Request::builder().uri("/move/123456").header("host","localhost").body(axum::body::Body::empty()).unwrap()).await.unwrap();
        assert_eq!(res.status(), StatusCode::FORBIDDEN);
        assert!(!res.headers().contains_key("x-move-pass"));
        assert!(crate::moving::move_offer("shop".into()).await.unwrap_err().contains("USB"));
        assert!(crate::moving::move_fetch("127.0.0.1".into(), "123456".into()).await.unwrap_err().contains("USB"));
    }
    #[tokio::test]
    async fn photo_copy_requires_authentication_before_fetch() {
        let _home = super::order_persistence_tests::TestHome::new();
        let st = ServerState::default();
        let (status, _) = request(&st, "/api/keepphoto", None, "{}").await;
        assert_eq!(status, StatusCode::UNAUTHORIZED, "anonymous LAN photo copy must be refused before any outbound request");
    }
    #[tokio::test]
    async fn plain_role_token_cannot_read_sensitive_response() {
        let _home = super::order_persistence_tests::TestHome::new();
        let st = ServerState::default();
        let token = st.role_tokens.lock().unwrap()["staff"].clone();
        let (status, body) = request(&st, "/api/admin/states", Some(&token), "").await;
        assert_eq!(status, StatusCode::FORBIDDEN, "token and customer orders must require authenticated encryption");
        assert_eq!(body["code"], "SEAL_REQUIRED");
        crate::shopseal::set_test_now(None);
        let (env,ctx)=envelope(&token,"/api/admin/states","GET",Value::Null);
        let (status,body)=request(&st,crate::shopseal::SEAL_PATH,None,&env.to_string()).await;
        assert_eq!(status,StatusCode::OK);assert_eq!(crate::shopseal::open_response(&ctx,&body).unwrap()["status"],200);
        let restarted=ServerState::default();
        let (_,body)=request(&restarted,crate::shopseal::SEAL_PATH,None,&env.to_string()).await;
        assert_eq!(crate::shopseal::open_response(&ctx,&body).unwrap()["body"]["code"],"SEAL_REPLAY");
        let scanner=st.role_tokens.lock().unwrap()["scanner"].clone();
        for path in ["/api/keepphoto","/api/nostr/publish"] {
            let (env,ctx)=envelope(&scanner,path,"POST",json!({}));
            let (_,body)=request(&st,crate::shopseal::SEAL_PATH,None,&env.to_string()).await;
            let answer=crate::shopseal::open_response(&ctx,&body).unwrap();
            assert_eq!(answer["status"],401);assert_eq!(answer["body"]["code"],"FORBIDDEN_ROLE");
        }
        *st.token_expires_at.lock().unwrap()=now_unix()-1;
        let (env,_)=envelope(&token,"/api/admin/states","GET",Value::Null);
        let (status,body)=request(&st,crate::shopseal::SEAL_PATH,None,&env.to_string()).await;
        assert_eq!(status,StatusCode::UNAUTHORIZED);assert_eq!(body["code"],"SESSION_EXPIRED");
        *st.token_expires_at.lock().unwrap()=now_unix()+60;
        st.role_tokens.lock().unwrap().insert("staff".into(), "a".repeat(64));
        let (env,_)=envelope(&token,"/api/admin/states","GET",Value::Null);
        let (status,body)=request(&st,crate::shopseal::SEAL_PATH,None,&env.to_string()).await;
        assert_eq!(status,StatusCode::UNAUTHORIZED);assert_eq!(body["code"],"BAD_TOKEN");
    }
    #[tokio::test]
    async fn lan_http_never_serves_mnemonic_wallet() {
        let _home = super::order_persistence_tests::TestHome::new();
        let st = ServerState::default();
        let (status, _) = request(&st, "/wallet", None, "").await;
        assert_eq!(status, StatusCode::FORBIDDEN, "LAN HTTP must not supply mnemonic-capable wallet code");
    }
    /// 12-02 앱 창 미리보기는 `/preview/` 만 품는다(CSP frame-src). 지갑은 어떤 창 안에도 안 들어간다.
    #[tokio::test]
    async fn preview_path_is_loopback_only_and_wallet_refuses_frames() {
        let _home = super::order_persistence_tests::TestHome::new();
        let st = ServerState::default();
        async fn get(st: &ServerState, path: &str, peer: &str, dest: Option<&str>) -> (StatusCode, axum::http::HeaderMap, String) {
            let mut b = axum::http::Request::builder().uri(path).header("host", format!("127.0.0.1:{PORT}"));
            if let Some(d) = dest { b = b.header("sec-fetch-dest", d); }
            let mut req = b.body(axum::body::Body::empty()).unwrap();
            req.extensions_mut().insert(axum::extract::ConnectInfo(peer.parse::<std::net::SocketAddr>().unwrap()));
            let r = build_phone_router(st.clone()).oneshot(req).await.unwrap();
            let (status, headers) = (r.status(), r.headers().clone());
            let bytes = axum::body::to_bytes(r.into_body(), 4_000_000).await.unwrap();
            (status, headers, String::from_utf8_lossy(&bytes).into_owned())
        }
        let (status, _, body) = get(&st, "/preview/", "127.0.0.1:50000", Some("iframe")).await;
        assert_eq!(status, StatusCode::OK, "사장 앱 미리보기는 열린다");
        assert!(body.contains("<html") || body.contains("<!doctype") || body.contains("<!DOCTYPE"));
        let (status, _, _) = get(&st, "/preview/", "192.168.1.30:50000", None).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "가게 와이파이·터널에는 미리보기 길이 없다");
        let (status, _, _) = get(&st, "/wallet", "127.0.0.1:50000", Some("iframe")).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "지갑은 iframe 으로 내주지 않는다");
        let (status, headers, _) = get(&st, "/wallet", "127.0.0.1:50000", Some("document")).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(headers.get("x-frame-options").unwrap(), "DENY");
        assert_eq!(headers.get("content-security-policy").unwrap(), "frame-ancestors 'none'");
    }
}

#[cfg(test)]
mod wallet_usability_tests {
    use super::*;
    use tower::ServiceExt;
    async fn publish(st: &ServerState, fixture: &SyntheticPublisher, event: Value, peer: Option<&str>, host: &str, origin: Option<&str>, extra: Option<(&str,&str)>) -> (StatusCode,Value) {
        let mut builder = axum::http::Request::builder().uri("/api/nostr/publish").method("POST").header("host",host).header("content-type","application/json");
        if let Some(v)=origin { builder=builder.header("origin",v); }
        if let Some((k,v))=extra { builder=builder.header(k,v); }
        let mut request=builder.body(axum::body::Body::from(event.to_string())).unwrap();
        if let Some(v)=peer { request.extensions_mut().insert(axum::extract::ConnectInfo(v.parse::<std::net::SocketAddr>().unwrap())); }
        request.extensions_mut().insert(fixture.clone());
        let response=build_phone_router(st.clone()).oneshot(request).await.unwrap();
        let status=response.status();let bytes=axum::body::to_bytes(response.into_body(),100_000).await.unwrap();
        (status,serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }
    #[tokio::test]
    async fn local_wallet_boundary_rejects_lan_spoofing_cross_origin_and_forwarding() {
        let _home=super::order_persistence_tests::TestHome::new();let st=ServerState::default();let fixture=SyntheticPublisher::default();
        let event=crate::nostrpub::synthetic_product("Public listing only",43);
        let cases=[
            (None,"localhost:8790",Some("http://localhost:8790"),None),
            (Some("192.168.1.7:54000"),"localhost:8790",Some("http://localhost:8790"),None),
            (Some("127.0.0.1:54000"),"localhost.evil:8790",Some("http://localhost.evil:8790"),None),
            (Some("127.0.0.1:54000"),"localhost:8790.evil",Some("http://localhost:8790.evil"),None),
            (Some("127.0.0.1:54000"),"localhost:80",Some("http://localhost:80"),None),
            (Some("127.0.0.1:54000"),"localhost:8790",None,None),
            (Some("127.0.0.1:54000"),"localhost:8790",Some("null"),None),
            (Some("127.0.0.1:54000"),"localhost:8790",Some("http://attacker.example"),None),
            (Some("127.0.0.1:54000"),"localhost:8790",Some("http://127.0.0.1:8790"),None),
            (Some("127.0.0.1:54000"),"localhost:8790",Some("https://localhost:8790"),None),
        ];
        for (peer,host,origin,extra) in cases { let(status,_)=publish(&st,&fixture,event.clone(),peer,host,origin,extra).await;assert_eq!(matches!(status,StatusCode::UNAUTHORIZED|StatusCode::FORBIDDEN),true,"{peer:?} {host} {origin:?}: {status}"); }
        for header in ["forwarded","x-forwarded-for","x-forwarded-proto","x-forwarded-host","x-forwarded-port","x-forwarded-anything","x-real-ip","via","host","origin","sec-fetch-site","x-rv-local-wallet","localwalletpublish"] {
            let (status,_)=publish(&st,&fixture,event.clone(),Some("127.0.0.1:54000"),"localhost:8790",Some("http://localhost:8790"),Some((header,"cross-site"))).await;
            if matches!(header,"x-rv-local-wallet"|"localwalletpublish") {
                let (status,_)=publish(&st,&fixture,event.clone(),Some("192.168.1.7:54000"),"localhost:8790",Some("http://localhost:8790"),Some((header,"1"))).await;
                assert_eq!(status,StatusCode::UNAUTHORIZED,"HTTP headers cannot create the private extension");
            } else { assert_eq!(matches!(status,StatusCode::UNAUTHORIZED|StatusCode::FORBIDDEN),true,"{header}: {status}"); }
        }
        // Two legitimate spoof-like custom headers above are irrelevant locally;
        // they do not manufacture authority on the LAN.
        assert_eq!(fixture.events.lock().unwrap().len(),2);
    }
    #[tokio::test]
    async fn local_wallet_validates_signature_size_and_quota_before_publishing() {
        let _home=super::order_persistence_tests::TestHome::new();let st=ServerState::default();let fixture=SyntheticPublisher::default();
        let event=crate::nostrpub::synthetic_product("Description",44);
        let mut bad=event.clone();bad["sig"]=json!("0".repeat(128));
        assert_eq!(publish(&st,&fixture,bad,Some("127.0.0.1:54000"),"localhost:8790",Some("http://localhost:8790"),None).await.0,StatusCode::BAD_REQUEST);
        let large=crate::nostrpub::synthetic_product(&"x".repeat(crate::nostrpub::MAX_PUBLISH_BYTES),44);
        assert_eq!(publish(&st,&fixture,large,Some("127.0.0.1:54000"),"localhost:8790",Some("http://localhost:8790"),None).await.0,StatusCode::PAYLOAD_TOO_LARGE);
        assert_eq!(fixture.events.lock().unwrap().len(),0);
        for _ in 0..4 {assert_eq!(publish(&st,&fixture,event.clone(),Some("127.0.0.1:54000"),"localhost:8790",Some("http://localhost:8790"),None).await.0,StatusCode::OK);}
        assert_eq!(publish(&st,&fixture,event,Some("127.0.0.1:54000"),"localhost:8790",Some("http://localhost:8790"),None).await.0,StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(fixture.events.lock().unwrap().len(),4);
    }
    #[tokio::test]
    async fn supported_wallet_event_scopes_reach_only_the_fake_publisher() {
        let _home=super::order_persistence_tests::TestHome::new();let st=ServerState::default();let fixture=SyntheticPublisher::default();
        let forms=[(0,json!([]),"{\"name\":\"Synthetic profile\"}"),(1,json!([]),"Public chat text"),(5,json!([["e","a".repeat(64)]]),""),(40,json!([]),"{\"name\":\"Synthetic room\"}"),(42,json!([["e","a".repeat(64)]]),"Room message"),(1059,json!([["p","b".repeat(64)]]),"synthetic-encrypted-envelope"),(30078,json!([["d","shop"]]),"{\"name\":\"Synthetic shop\"}"),(30402,json!([["d","product"]]),"Plain product text")];
        for (i,(kind,tags,content)) in forms.into_iter().enumerate() {
            let event=crate::nostrpub::synthetic_signed_event(kind,tags,content,50+i as u8);
            assert_eq!(publish(&st,&fixture,event,Some("127.0.0.1:54000"),"localhost:8790",Some("http://localhost:8790"),None).await.0,StatusCode::OK,"kind {kind}");
        }
        assert_eq!(fixture.events.lock().unwrap().len(),8);
    }
    #[tokio::test]
    async fn expired_native_renewal_persists_then_updates_running_router_and_rejects_old_tokens() {
        let _home=super::order_persistence_tests::TestHome::new();let st=ServerState::default();
        let old=st.role_tokens.lock().unwrap()["staff"].clone();
        *st.token_expires_at.lock().unwrap()=now_unix()-1;
        save_tokens_until(&st.token.lock().unwrap(),&st.role_tokens.lock().unwrap(),now_unix()-1).unwrap();
        let(env,_)=super::desktop_security_tests::envelope(&old,"/api/admin/states","GET",Value::Null);
        let(status,body)=super::desktop_security_tests::request(&st,crate::shopseal::SEAL_PATH,None,&env.to_string()).await;
        assert_eq!(status,StatusCode::UNAUTHORIZED);assert_eq!(body,json!({"code":"SESSION_EXPIRED"}));
        let already_running=build_phone_router(st.clone());
        assert_eq!(renew_expired_role_tokens(&st),Ok(true));
        let fresh=st.role_tokens.lock().unwrap()["staff"].clone();assert_ne!(fresh,old);
        let reloaded=ServerState::default();assert_eq!(reloaded.role_tokens.lock().unwrap()["staff"],fresh);assert!(tokens_live(&reloaded));
        let pub_key=hex::encode(crate::shopseal::desk_key().unwrap().public);
        let qr=role_urls("192.168.1.10",&fresh,&reloaded.role_tokens.lock().unwrap()["scanner"],Some(&pub_key)).0;
        assert!(qr.contains(&format!("#t={fresh}&k={pub_key}")));
        let(env,ctx)=super::desktop_security_tests::envelope(&fresh,"/api/admin/states","GET",Value::Null);
        let request=axum::http::Request::builder().uri(crate::shopseal::SEAL_PATH).method("POST").header("host","192.168.1.20:8790").header("content-type","application/json").body(axum::body::Body::from(env.to_string())).unwrap();
        let response=already_running.oneshot(request).await.unwrap();let bytes=axum::body::to_bytes(response.into_body(),100_000).await.unwrap();
        assert_eq!(crate::shopseal::open_response(&ctx,&serde_json::from_slice(&bytes).unwrap()).unwrap()["status"],200);
        for state in [&st,&reloaded] {let(env,_)=super::desktop_security_tests::envelope(&old,"/api/admin/states","GET",Value::Null);let(status,body)=super::desktop_security_tests::request(state,crate::shopseal::SEAL_PATH,None,&env.to_string()).await;assert_eq!(status,StatusCode::UNAUTHORIZED);assert_eq!(body,json!({"error":"권한 없음","code":"BAD_TOKEN"}));}
        assert_eq!(renew_expired_role_tokens(&st),Ok(false));
    }
    #[tokio::test]
    async fn failed_native_renewal_keeps_expired_credentials_and_persisted_file() {
        let _home=super::order_persistence_tests::TestHome::new();let st=ServerState::default();
        let old=st.role_tokens.lock().unwrap().clone();let owner=st.token.lock().unwrap().clone();
        *st.token_expires_at.lock().unwrap()=now_unix()-1;save_tokens_until(&owner,&old,now_unix()-1).unwrap();
        let bytes=std::fs::read(tokens_path()).unwrap();std::fs::create_dir(tokens_path().with_extension("json.tmp")).unwrap();
        let renewal=renew_expired_role_tokens(&st);assert_eq!(renewal.is_err(),true,"storage failure must not create unpersisted QR credentials");assert!(renewal.unwrap_err().contains("새 QR은 아직"));
        assert_eq!(*st.role_tokens.lock().unwrap(),old);assert_eq!(*st.token.lock().unwrap(),owner);assert!(!tokens_live(&st));assert_eq!(std::fs::read(tokens_path()).unwrap(),bytes);
        let(env,_)=super::desktop_security_tests::envelope(&old["staff"],"/api/admin/states","GET",Value::Null);
        let(status,body)=super::desktop_security_tests::request(&st,crate::shopseal::SEAL_PATH,None,&env.to_string()).await;assert_eq!(status,StatusCode::UNAUTHORIZED);assert_eq!(body,json!({"code":"SESSION_EXPIRED"}));
        let src=include_str!("server.rs");let start=&src[src.find("pub async fn start_phone_server(").unwrap()..];assert!(start.find("renew_expired_role_tokens(&state)?").unwrap()<start.find("let app = build_phone_router").unwrap());
    }

    #[tokio::test]
    async fn actual_loopback_listener_supplies_peer_and_never_trusts_forwarding_headers() {
        let _home=super::order_persistence_tests::TestHome::new();let st=ServerState::default();let fixture=SyntheticPublisher::default();
        let listener=tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();let addr=listener.local_addr().unwrap();
        let app=build_phone_router(st).layer(axum::Extension(fixture.clone()));
        let(stop,done)=tokio::sync::oneshot::channel::<()>();
        let server=tokio::spawn(async move {axum::serve(listener,app.into_make_service_with_connect_info::<std::net::SocketAddr>()).with_graceful_shutdown(async {let _=done.await;}).await.unwrap();});
        let client=reqwest::Client::builder().no_proxy().redirect(reqwest::redirect::Policy::none()).timeout(std::time::Duration::from_secs(5)).build().unwrap();
        let event=crate::nostrpub::synthetic_product("TCP synthetic product",60);
        // The ephemeral fixture supplies the production fixed-port authority;
        // PORT remains the actual native server's fixed 8790 bind contract.
        let url=format!("http://{addr}/api/nostr/publish");
        let response=client.post(&url).header("host","127.0.0.1:8790").header("origin","http://127.0.0.1:8790").json(&event).send().await.unwrap();
        assert_eq!(response.status(),StatusCode::OK);assert_eq!(fixture.events.lock().unwrap().len(),1);
        for (header,value) in [("origin","http://attacker.example"),("x-forwarded-host","127.0.0.1:8790"),("x-forwarded-custom","synthetic")] {
            let mut req=client.post(&url).header("host","127.0.0.1:8790").header("origin","http://127.0.0.1:8790");
            if header=="origin" {req=client.post(&url).header("host","127.0.0.1:8790");}
            let status=req.header(header,value).json(&event).send().await.unwrap().status();assert_eq!(matches!(status,StatusCode::UNAUTHORIZED|StatusCode::FORBIDDEN),true,"{header}");
        }
        let status=client.post(format!("http://{addr}/api/keepphoto")).header("host","127.0.0.1:8790").header("origin","http://127.0.0.1:8790").json(&json!({})).send().await.unwrap().status();assert_eq!(status,StatusCode::UNAUTHORIZED);
        assert_eq!(fixture.events.lock().unwrap().len(),1);
        stop.send(()).unwrap();server.await.unwrap();
    }
    #[tokio::test]
    async fn same_origin_loopback_wallet_publishes_signed_product_without_owner_token() {
        let _home=super::order_persistence_tests::TestHome::new();let st=ServerState::default();let fixture=SyntheticPublisher::default();
        let event=crate::nostrpub::synthetic_product("Plain-text product description",42);
        let (status,body)=publish(&st,&fixture,event.clone(),Some("127.0.0.1:54000"),"localhost:8790",Some("http://localhost:8790"),None).await;
        assert_eq!(status,StatusCode::OK,"same-origin localhost wallet needs no owner role token: {body}");
        assert_eq!(fixture.events.lock().unwrap().len(),1);assert_eq!(fixture.events.lock().unwrap()[0],event);
    }
}

#[cfg(test)]
mod refund_outcome_tests {
    use super::*;
    #[tokio::test]
    async fn sealed_refund_outcome_is_bound_to_the_durable_original_intent() {
        let _home=super::order_persistence_tests::TestHome::new();
        let st=ServerState::default();let token=st.role_tokens.lock().unwrap()["staff"].clone();
        let id="1".repeat(32);let order="synthetic-order";let to="synthetic-payer";
        let file=crate::paths::app_file("staff-refund-reservations.json");
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        for state in ["cancelled","reserved","dispatching","complete"] {
            std::fs::write(&file,json!({"reservations":[{"request_id":id,"payment_txid":"a".repeat(64),"order_address":order,"to":to,"day":0,"usd":20.0,"amount":20.0,"currency":"USD","sats":500000000u64,"state":state,"txid":null,"rate":4.0,"reason":"synthetic reason"}]}).to_string()).unwrap();
            for edited in [false,true] {
                let payload=json!({"order_address":if edited{"edited-order"}else{order},"request_id":id,"to":if edited{"bad"}else{to},"krw":if edited{-1.0}else{20.0},"reason":"synthetic reason","passphrase":null});
                let (env,ctx)=super::desktop_security_tests::envelope(&token,"/api/staff/refund","POST",payload);
                let (status,wire)=super::desktop_security_tests::request(&st,crate::shopseal::SEAL_PATH,None,&env.to_string()).await;
                assert_eq!(status,StatusCode::OK);assert!(wire.get("refund_outcome").is_none(),"outcome must stay inside authenticated response");
                let opened=crate::shopseal::open_response(&ctx,&wire).unwrap();assert_eq!(opened["status"],400);
                let answer=&opened["body"];
                if state=="cancelled" && !edited {
                    assert_eq!(answer["refund_outcome"],"not_sent");assert_eq!(answer["request_id"],id);
                    assert_eq!(answer["request"]["order_address"],order);assert_eq!(answer["request"]["to"],to);assert_eq!(answer["request"]["amount"],20.0);
                } else {assert_eq!(answer["refund_outcome"],"unresolved");assert!(answer.get("request_id").is_none());}
            }
        }
        // An unreadable history can never authorize replacing an unknown ID.
        std::fs::write(&file,b"synthetic corrupt journal").unwrap();
        let (env,ctx)=super::desktop_security_tests::envelope(&token,"/api/staff/refund","POST",json!({"order_address":order,"request_id":id,"to":"bad","krw":-1.0,"reason":"synthetic reason","passphrase":null}));
        let (_,wire)=super::desktop_security_tests::request(&st,crate::shopseal::SEAL_PATH,None,&env.to_string()).await;
        assert_eq!(crate::shopseal::open_response(&ctx,&wire).unwrap()["body"]["refund_outcome"],"unresolved");
    }
}

/// 같은 와이파이 기기 복사(`/lan/*`)를 **진짜 폰 서버 라우터**에 붙였을 때의 문 — 합성 값만.
#[cfg(test)]
mod lan_mount_in_phone_router {
    use axum::http::StatusCode;
    use serde_json::Value;
    use tower::ServiceExt;

    async fn post(app: &axum::Router, host: &str, path: &str, body: &Value) -> (StatusCode, Value) {
        let req = axum::http::Request::post(path).header("host", host).header("content-type", "application/json")
            .body(axum::body::Body::from(serde_json::to_vec(body).unwrap())).unwrap();
        let res = app.clone().oneshot(req).await.unwrap();
        let status = res.status();
        let bytes = axum::body::to_bytes(res.into_body(), 1 << 20).await.unwrap();
        (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }
    fn pull_body() -> Value {
        pull_with("ab".repeat(16))
    }
    /// 합성 replica 기기 키로 서명한 v2 pull(nonce 마다 새 서명).
    fn pull_with(nonce: String) -> Value {
        crate::lan_testkit::pull_req(&crate::lan_testkit::replica(), 0, &nonce)
    }

    #[tokio::test]
    async fn off_by_default_there_is_no_lan_path() {
        let _home = super::order_persistence_tests::TestHome::new();
        let app = super::build_phone_router(super::ServerState::default());
        let (s, _) = post(&app, "192.168.0.10:8790", "/lan/pull", &pull_body()).await;
        assert_eq!(s, StatusCode::NOT_FOUND, "기본 꺼짐 = 경로 자체가 없다");
    }

    /// 11-26 오락실 판매자 게이트웨이: 가게가 아닌 컴퓨터도 바깥에 **내 게임 CID** 의 /ipfs/ 만 연다(나머지 /ipfs/ 는 여전히 404).
    /// 내 게임 요청은 파일창고 API cat offline 으로만 간다 — 파일창고가 없는 시험 환경에서는 503(꺼짐)으로 답한다(404 가 아니다).
    #[tokio::test]
    async fn a_non_shop_computer_opens_only_its_own_games_ipfs_to_the_tunnel() {
        let _home = super::order_persistence_tests::TestHome::new();
        let mine = format!("Qm{}", "A".repeat(44));
        let folder = format!("b{}", "a".repeat(58));
        let _g = crate::arcade_gw::SERVING_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        crate::arcade_gw::set_serving_for_test(&[&mine, &folder]);
        assert_eq!(super::arcade_gateway_path(&format!("/ipfs/{folder}/js/game.js")), Some(format!("{folder}/js/game.js").as_str()));
        assert_eq!(super::arcade_gateway_path(&format!("/ipfs/Qm{}", "B".repeat(44))), None, "남의 CID");
        assert_eq!(super::arcade_gateway_path("/api/relay"), None);
        for bad in [format!("{folder}/../x"), format!("{folder}/a%2e%2e"), format!("{folder}/a?b"), format!("{folder}//a"), format!("{folder}/"), format!("{folder}/a b")] {
            assert!(!super::arcade_rel_ok(&bad), "{bad}");
        }
        assert!(super::arcade_rel_ok(&format!("{folder}/art/cover.png")));
        super::TEST_NOT_SHOP.with(|c| c.set(true));
        let app = super::build_phone_router(super::ServerState::default());
        let get = |path: String| {
            let app = app.clone();
            async move {
                let r = axum::http::Request::get(path).header("host", "kiosk.tail1234.ts.net").header("x-forwarded-for", "198.51.100.7");
                app.oneshot(r.body(axum::body::Body::empty()).unwrap()).await.unwrap().status()
            }
        };
        assert_eq!(get(format!("/ipfs/Qm{}", "B".repeat(44))).await, StatusCode::NOT_FOUND, "남의 CID 는 바깥에 안 연다");
        // 문 앞(relay_only)은 내 게임 길만 지나보낸다. (실제 cat 은 파일창고를 부르므로 시험은 네트워크 없이 끝나는 길만 본다.)
        assert!(super::arcade_gateway_path(&format!("/ipfs/{mine}")).is_some());
        // 400 = 문 앞을 지나 처리기까지 갔다(문 앞에서 막히면 404) — 이상한 글자는 파일창고를 부르기 전에 처리기가 거절한다.
        assert_eq!(get(format!("/ipfs/{folder}/a-b%20c")).await, StatusCode::BAD_REQUEST);
        crate::arcade_gw::set_serving_for_test(&[]);
        assert_eq!(get(format!("/ipfs/{folder}/a-b%20c")).await, StatusCode::NOT_FOUND, "목록에서 빠지면 다시 닫힌다");
        super::TEST_NOT_SHOP.with(|c| c.set(false));
    }

    /// 11-28 「아무 RVN 지갑으로 한 판」 청구서 길: 가게가 아닌 컴퓨터도 바깥에 연다(문 앞을 지나 처리기가 판단한다).
    #[tokio::test]
    async fn a_non_shop_computer_opens_the_arcade_invoice_paths_to_the_tunnel() {
        let _home = super::order_persistence_tests::TestHome::new();
        let _g = crate::arcade_gw::SERVING_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        crate::arcade_gw::set_serving_for_test(&[]);
        assert!(super::arcade_invoice_path("/arcade/invoice"));
        assert!(super::arcade_invoice_path("/arcade/invoice/RLFnbkjmf1VCVq7D9TZvRp7fv6W97rm2cB"));
        for bad in ["/arcade/invoice/", "/arcade/invoice/a/b", "/arcade/invoice/..", "/arcade/other", "/arcade"] {
            assert!(!super::arcade_invoice_path(bad), "{bad}");
        }
        super::TEST_NOT_SHOP.with(|c| c.set(true));
        let app = super::build_phone_router(super::ServerState::default());
        let send = |method: &'static str, path: String, body: &'static str| {
            let app = app.clone();
            async move {
                let r = axum::http::Request::builder().method(method).uri(path)
                    .extension(axum::extract::ConnectInfo(std::net::SocketAddr::from(([127,0,0,1], 1234))))
                    .header("host", "kiosk.tail1234.ts.net").header("x-forwarded-for", "198.51.100.7").header("content-type", "application/json");
                app.oneshot(r.body(axum::body::Body::from(body)).unwrap()).await.unwrap().status()
            }
        };
        // 몸이 틀리면 400 · 내주지 않는 게임이면 404(처리기의 답) · 모르는 주소면 404.
        assert_eq!(send("POST", "/arcade/invoice".into(), "{}").await, StatusCode::BAD_REQUEST);
        assert_eq!(send("POST", "/arcade/invoice".into(), r#"{"cid":"x","more":1}"#).await, StatusCode::BAD_REQUEST);
        assert_eq!(send("POST", "/arcade/invoice".into(), r#"{"cid":"../../etc"}"#).await, StatusCode::BAD_REQUEST);
        let cid = format!("Qm{}", "E".repeat(44));
        assert_eq!(send("POST", "/arcade/invoice".into(), Box::leak(format!(r#"{{"cid":"{cid}"}}"#).into_boxed_str())).await, StatusCode::NOT_FOUND);
        assert_eq!(send("GET", "/arcade/invoice/notanaddress".into(), "").await, StatusCode::BAD_REQUEST);
        super::TEST_NOT_SHOP.with(|c| c.set(false));
    }

    /// 12-05 「자고 있어도 팔기」 문: 가게가 아닌 컴퓨터도 바깥(터널)에 연다 — 꺼져 있으면 503 off, 모르는 주문 404, 모양 틀림 400.
    #[tokio::test]
    async fn a_non_shop_computer_opens_the_lock_doors_to_the_tunnel() {
        let _home = super::order_persistence_tests::TestHome::new();
        let (t, l) = ("a".repeat(64), "b".repeat(64));
        assert!(super::lock_door_path("/lock/request"));
        assert!(super::lock_door_path(&format!("/lock/grant/{t}/{l}")));
        for bad in ["/lock".to_string(), "/lock/grant/".into(), "/lock/grant/x/y".into(), format!("/lock/grant/{t}"), format!("/lock/grant/{t}/{l}/z"), format!("/lock/grant/{}/{l}", "A".repeat(64))] {
            assert!(!super::lock_door_path(&bad), "{bad}");
        }
        super::TEST_NOT_SHOP.with(|c| c.set(true));
        let app = super::build_phone_router(super::ServerState::default());
        let send = |method: &'static str, path: String, body: String| {
            let app = app.clone();
            async move {
                let r = axum::http::Request::builder().method(method).uri(path)
                    .extension(axum::extract::ConnectInfo(std::net::SocketAddr::from(([127,0,0,1], 1234))))
                    .header("host", "kiosk.tail1234.ts.net").header("x-forwarded-for", "198.51.100.7").header("content-type", "text/plain");
                app.oneshot(r.body(axum::body::Body::from(body)).unwrap()).await.unwrap().status()
            }
        };
        assert_eq!(send("POST", "/lock/request".into(), "RVLQ1.abcdefghijklmnopqrstuvwxyz".into()).await, StatusCode::SERVICE_UNAVAILABLE, "꺼져 있으면 받지 않는다");
        assert_eq!(send("GET", format!("/lock/grant/{t}/{l}"), String::new()).await, StatusCode::NOT_FOUND);
        std::fs::write(crate::paths::app_file("auto-deliver.json"), r#"{"on":true}"#).unwrap();
        assert_eq!(send("POST", "/lock/request".into(), "not a request".into()).await, StatusCode::BAD_REQUEST);
        assert_eq!(send("POST", "/lock/request".into(), format!("RVLQ1.{}", "a".repeat(crate::auto_deliver::MAX_REQUEST_BYTES + 10))).await, StatusCode::PAYLOAD_TOO_LARGE);
        assert_eq!(send("POST", "/lock/request".into(), "RVLQ1.abcdefghijklmnopqrstuvwxyz".into()).await, StatusCode::OK);
        super::TEST_NOT_SHOP.with(|c| c.set(false));
    }

    /// 01-02 우체국 창구만 연 터널: 릴레이·건강 상태 말고는 손님 길도 토큰 길도 모두 막는다.
    #[tokio::test]
    async fn the_post_only_door_answers_nothing_but_the_relay() {
        let h = |host: &str| { let mut m = super::HeaderMap::new(); m.insert("host", host.parse().unwrap()); m };
        let t = h("abc.trycloudflare.com");
        for path in ["/", "/admin", "/staff", "/scan", "/api/admin/states", "/api/scan/sealed", "/api/order", "/api/nostr/publish", "/ipfs/abc",
            "/arcade/invoice", "/lock/request", "/ship", "/lan/push", "/move/123456", crate::chain_sales::SALES_PATH, "/api/relay/", "/api/relay/x", "//api/relay", "/API/relay"] {
            assert!(super::post_gate_blocks(true, &t, path), "{path} 가 창구 문으로 열렸다");
            assert!(!super::post_gate_blocks(false, &t, path), "가게 문은 예전 그대로");
        }
        for path in ["/api/relay", "/relay/health", "/api/relay/health"] { assert!(!super::post_gate_blocks(true, &t, path)); }
        for host in ["ABC.TryCloudflare.com", "abc.trycloudflare.com:443", "abc.trycloudflare.com."] { assert!(super::post_gate_blocks(true, &h(host), "/admin"), "{host}"); }
        assert!(super::post_gate_blocks(true, &super::HeaderMap::new(), "/admin"), "이름 없는 요청은 막는다");
        let mut two = h("127.0.0.1:8790"); two.append("host", "abc.trycloudflare.com".parse().unwrap());
        assert!(super::post_gate_blocks(true, &two, "/admin"));
        // 이 컴퓨터·같은 와이파이·사람이 둔 고정 주소는 여기서 막지 않는다.
        for host in ["127.0.0.1:8790", "192.168.0.10:8790", "my.tail.ts.net"] { assert!(!super::post_gate_blocks(true, &h(host), "/api/shop"), "{host}"); }
    }

    /// 진짜 cloudflared 로 창구를 열고 **바깥 주소로** 들어와 본다. 인터넷이 있어야 해서 손으로만 돌린다(빈 시험 폴더 · 시험 포트).
    ///   cargo test --lib live_post_door -- --ignored --nocapture
    #[tokio::test(flavor = "multi_thread")]
    #[ignore]
    async fn live_post_door_opens_only_the_relay() {
        use futures_util::{SinkExt, StreamExt};
        use serde_json::{json, Value};
        let _home = super::order_persistence_tests::TestHome::new();
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = l.local_addr().unwrap().port();
        // 가게 서버 전체를 세운다 — 길이 다 있는데도 바깥에서는 릴레이만 답해야 한다.
        let app = super::build_phone_router(super::ServerState::default());
        tokio::spawn(async move { axum::serve(l, app.into_make_service_with_connect_info::<std::net::SocketAddr>()).await.unwrap() });
        let url = tokio::task::spawn_blocking(move || crate::tunnel::open(port, crate::outside::Door::Post)).await.unwrap().unwrap()["url"].as_str().unwrap().to_string();
        assert_eq!(crate::tunnel::door(), crate::outside::Door::Post);
        assert!(crate::tunnel::shop_url().is_none() && crate::tunnel::alive_url().is_some());
        let http = reqwest::Client::builder().timeout(std::time::Duration::from_secs(10)).build().unwrap();
        let mut up = false;
        for _ in 0..30 {
            // 새 이름이 퍼지기 전에 물으면 「없는 이름」이 한동안 기억된다 — 먼저 기다린다.
            tokio::time::sleep(std::time::Duration::from_secs(if up { 0 } else { 5 })).await;
            match http.get(format!("{url}/relay/health")).send().await {
                Ok(r) if r.status().is_success() => { up = true; break; }
                r => println!("아직: {r:?}"),
            }
        }
        assert!(up, "바깥 주소가 안 열린다");
        for path in ["/", "/admin", "/staff", "/api/shop", "/api/admin/status", "/api/order", "/ipfs/abc", "/ship", "/api/relay/../shop", "/api%2Fshop", "//api/shop"] {
            let s = http.get(format!("{url}{path}")).send().await.unwrap().status();
            println!("{path} {s}");
            assert!(s == StatusCode::NOT_FOUND || s == StatusCode::BAD_REQUEST, "{path}: {s}");
        }
        assert!(http.get(format!("http://127.0.0.1:{port}/api/shop")).send().await.unwrap().status().is_success(), "이 컴퓨터 안은 그대로");
        let (mut ws, _) = tokio_tungstenite::connect_async(format!("{}/api/relay", url.replacen("https://", "wss://", 1))).await.unwrap();
        // 이 컴퓨터가 맡은 겉봉 하나 — 받는 사람을 적지 않은 바깥 물음에는 안 나와야 한다.
        let to = "c".repeat(64);
        let wrap = crate::shopkey::sign_with(&[9u8; 32], 1059, json!([["p", to]]), "봉함", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64).unwrap();
        crate::post_office::set_on(true);
        assert!(crate::relay::take_from_peer(wrap), "겉봉을 못 맡았다");
        let mut seen = vec![];
        for f in [json!({ "kinds": [1059] }), json!({ "limit": 500 }), json!({ "kinds": [1059], "#p": [to] })] {
            ws.send(tokio_tungstenite::tungstenite::Message::text(json!(["REQ", "w", f]).to_string())).await.unwrap();
            let mut n = 0;
            while let Ok(Some(Ok(m))) = tokio::time::timeout(std::time::Duration::from_secs(10), ws.next()).await {
                let v: Value = serde_json::from_str(&m.to_string()).unwrap_or(Value::Null);
                if v[0] == "EVENT" && v[2]["kind"] == 1059 { n += 1; }
                if v[0] == "EOSE" { break; }
            }
            seen.push(n);
        }
        println!("겉봉: 넓게 {} · 아무거나 {} · 받는 사람을 적어 {}", seen[0], seen[1], seen[2]);
        ws.send(tokio_tungstenite::tungstenite::Message::text(r#"["REQ","t",{"kinds":[10002],"limit":1}]"#)).await.unwrap();
        let got = tokio::time::timeout(std::time::Duration::from_secs(10), async { while let Some(Ok(m)) = ws.next().await { if m.to_string().contains("EOSE") { return true; } } false }).await;
        crate::tunnel::close();
        assert_eq!(got, Ok(true), "바깥에서 릴레이가 답하지 않는다");
        assert_eq!(seen, vec![0, 0, 1]);
        assert_eq!(crate::tunnel::door(), crate::outside::Door::Closed);
    }

    /// 도구가 없는 새 컴퓨터처럼: 공식 배포에서 받기 → 지문 확인 → 그 도구로 창구 열기. 인터넷을 쓰므로 손으로만 돌린다(약 20MB).
    ///   cargo test --lib live_tool_download -- --ignored --nocapture
    #[tokio::test(flavor = "multi_thread")]
    #[ignore]
    async fn live_tool_download_then_post_door() {
        let _home = super::order_persistence_tests::TestHome::new();
        crate::tunnel::NO_SYSTEM_TOOL.store(true, std::sync::atomic::Ordering::SeqCst);
        assert!(crate::tunnel::find_cloudflared().is_none(), "빈 컴퓨터에서 시작해야 한다");
        let t = std::time::Instant::now();
        crate::outside::fetch_tool().await.unwrap();
        let tool = crate::tunnel::find_cloudflared().expect("받은 도구가 지문 확인을 지나야 한다");
        assert!(tool.starts_with(crate::paths::app_dir()), "시험 폴더 안이어야 한다: {tool:?}");
        println!("받기 {:.1}초 · {} 바이트 · {}", t.elapsed().as_secs_f32(), std::fs::metadata(&tool).unwrap().len(), tool.display());
        for f in ["outside.json", "outside-tool.json", "cloudflared.verified.json"] {
            println!("{f}: {}", std::fs::read_to_string(crate::paths::app_file(f)).unwrap());
        }
        println!("{}", String::from_utf8_lossy(&crate::quiet::cmd(&tool).arg("--version").output().unwrap().stdout));
        // 두 번째는 다시 받지 않는다.
        assert_eq!(crate::tunnel::install().await.map_err(|e| e.0).unwrap()["already"], true);

        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = l.local_addr().unwrap().port();
        let app = super::build_phone_router(super::ServerState::default());
        tokio::spawn(async move { axum::serve(l, app.into_make_service_with_connect_info::<std::net::SocketAddr>()).await.unwrap() });
        let url = tokio::task::spawn_blocking(move || crate::tunnel::open(port, crate::outside::Door::Post)).await.unwrap().unwrap()["url"].as_str().unwrap().to_string();
        let ps = crate::quiet::cmd("ps").args(["-axo", "command"]).output().unwrap();
        let ran = String::from_utf8_lossy(&ps.stdout).lines().any(|l| l.starts_with(&*tool.to_string_lossy()) && l.contains(&port.to_string()));
        let http = reqwest::Client::builder().timeout(std::time::Duration::from_secs(10)).build().unwrap();
        let t = std::time::Instant::now();
        let mut up = false;
        for _ in 0..30 {
            tokio::time::sleep(std::time::Duration::from_secs(5)).await;
            if http.get(format!("{url}/relay/health")).send().await.is_ok_and(|r| r.status().is_success()) { up = true; break; }
        }
        println!("바깥에서 답하기까지 {:.0}초", t.elapsed().as_secs_f32());
        let shop = http.get(format!("{url}/api/shop")).send().await.map(|r| r.status());
        crate::tunnel::close();
        assert!(ran, "방금 받은 도구로 열려야 한다");
        assert!(up, "바깥 주소가 안 열린다");
        assert_eq!(shop.unwrap(), StatusCode::NOT_FOUND, "가게 길은 막혀 있어야 한다");

        // 누가 파일을 바꾸면 쓰지 않는다.
        let mut b = std::fs::read(&tool).unwrap();
        b.push(0);
        std::fs::write(&tool, b).unwrap();
        assert!(crate::tunnel::find_cloudflared().is_none(), "바뀐 파일은 실행하지 않는다");
    }

    #[test]
    fn only_my_phone_on_the_same_wifi_counts_as_near() {
        let near = |ip: &str, hs: &[(&'static str, &str)]| {
            let mut h = axum::http::HeaderMap::new();
            for (k, v) in hs { h.insert(*k, v.parse().unwrap()); }
            super::same_wifi(Some(ip.parse().unwrap()), &h)
        };
        let host = ("host", "192.168.0.5:8790");
        assert!(near("192.168.0.9", &[host]) && near("192.168.0.9", &[host, ("origin", "http://192.168.0.5:8790")]));
        assert!(!near("192.168.0.9", &[host, ("origin", "https://evil.example")]), "다른 웹사이트가 연 연결");
        assert!(!near("192.168.0.9", &[("host", "evil.example:8790"), ("origin", "http://evil.example:8790")]), "이름을 이 컴퓨터로 돌린 웹사이트");
        assert!(!near("127.0.0.1", &[host]) && !near("8.8.8.8", &[host]));
        assert!(!near("192.168.0.9", &[host, ("cf-connecting-ip", "8.8.8.8")]) && !near("192.168.0.9", &[host, ("x-forwarded-for", "8.8.8.8")]));
    }

    /// 아무 웹사이트가 이 컴퓨터의 릴레이에 붙어도 「안쪽 사람」이 아니다 — 비공개 글을 넓게 물으면 안 나온다.
    #[test]
    fn a_web_page_is_not_someone_inside() {
        let src = include_str!("server.rs");
        let i = src.find("async fn relay_upgrade").unwrap();
        let f = &src[i..i + src[i..].find("\n}").unwrap()];
        let p = &f[f.find("let private_ok =").unwrap()..];
        assert!(p[..p.find(";\n").unwrap()].contains("!parts.headers.contains_key(\"origin\")"));
    }

    /// 8790 을 열고 닫는 자리는 모두 한 차례를 지킨다. 「지갑」으로 바꾸면 가게 서버가 내려간다.
    #[tokio::test]
    async fn servers_open_and_close_one_at_a_time() {
        let src = include_str!("server.rs");
        for name in ["pub(crate) async fn start_post_server()", "pub(crate) async fn stop_post_server()", "pub(crate) async fn stop_shop_server()", "pub async fn start_phone_server("] {
            let i = src.find(name).unwrap();
            assert!(src[i..i + src[i..].find("\n}").unwrap()].contains("SERVER_TURN.lock().await"), "{name}");
        }
        // 손잡이로 정말 내려가는지 — 시험 포트로.
        static H: std::sync::Mutex<Option<tokio::task::JoinHandle<()>>> = std::sync::Mutex::new(None);
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let at = l.local_addr().unwrap();
        *H.lock().unwrap() = Some(tokio::spawn(async move { axum::serve(l, super::build_post_router().into_make_service_with_connect_info::<std::net::SocketAddr>()).await.unwrap() }));
        assert!(tokio::net::TcpStream::connect(at).await.is_ok());
        super::take_down(&H).await;
        assert!(tokio::net::TcpStream::connect(at).await.is_err(), "내렸는데 아직 듣는다");
        assert!(tokio::net::TcpListener::bind(at).await.is_ok(), "같은 자리를 곧바로 다시 못 쓴다");
    }

    /// 「지갑」 컴퓨터의 작은 서버에는 길이 셋뿐이다.
    #[tokio::test]
    async fn the_wallet_post_server_has_only_three_paths() {
        let app = super::build_post_router();
        let get = |path: &'static str| { let app = app.clone(); async move {
            app.oneshot(axum::http::Request::get(path).header("host", "127.0.0.1:8790").body(axum::body::Body::empty()).unwrap()).await.unwrap().status()
        }};
        for path in ["/", "/admin", "/api/shop", "/api/admin/status", "/staff", "/ipfs/abc", "/api/order", "/ship"] { assert_eq!(get(path).await, StatusCode::NOT_FOUND, "{path}"); }
        for path in ["/api/relay", "/relay/health", "/api/relay/health"] { assert_ne!(get(path).await, StatusCode::NOT_FOUND, "{path}"); }
        let src = include_str!("server.rs");
        let i = src.find("async fn start_post_server").unwrap();
        assert!(src[i..i + src[i..].find("\n}").unwrap()].contains("bind((\"127.0.0.1\", PORT))"), "같은 와이파이에도 열렸다");
    }

    /// 11-23 우체국(제미나이 E1): 가게가 아닌 컴퓨터는 바깥(터널)에서 릴레이 한 길만 연다 — 나머지는 404.
    /// 가게 안(같은 와이파이·이 컴퓨터)·가게 컴퓨터·원격 관리를 켠 컴퓨터는 예전 그대로.
    #[tokio::test]
    async fn a_non_shop_computer_opens_only_the_relay_to_the_tunnel() {
        let _home = super::order_persistence_tests::TestHome::new();
        assert!(super::relay_only_blocks(true, false, false, "/api/nostr/publish"));
        assert!(!super::relay_only_blocks(true, false, false, "/api/relay"));
        assert!(!super::relay_only_blocks(true, true, false, "/api/order"), "가게 컴퓨터는 그대로");
        assert!(!super::relay_only_blocks(true, false, true, "/api/order"), "원격 관리를 켰으면 그대로");
        assert!(!super::relay_only_blocks(false, false, false, "/api/order"), "가게 안은 그대로");
        super::TEST_NOT_SHOP.with(|c| c.set(true));
        let st = super::ServerState::default();
        let app = super::build_phone_router(st.clone());
        let get = |host: &'static str, path: &'static str, cf: bool| {
            let app = app.clone();
            async move {
                let mut r = axum::http::Request::get(path).header("host", host);
                if cf { r = r.header("cf-connecting-ip", "198.51.100.7"); }
                app.oneshot(r.body(axum::body::Body::empty()).unwrap()).await.unwrap().status()
            }
        };
        for path in ["/api/nostr/query", "/api/shop", "/api/chain/history", "/ipfs/abc", "/api/network", "/"] {
            assert_eq!(get("abc.trycloudflare.com", path, true).await, StatusCode::NOT_FOUND, "{path} 가 바깥에 열렸다");
        }
        // 릴레이는 문 앞을 지난다(웹소켓이 아닌 GET 이라 처리기가 거절할 뿐, 404 가 아니다).
        assert_ne!(get("abc.trycloudflare.com", "/api/relay", true).await, StatusCode::NOT_FOUND);
        // 가게 안에서는 그대로 열린다.
        assert_ne!(get("192.168.0.10:8790", "/api/shop", false).await, StatusCode::NOT_FOUND);
        // 인증이 있는 길(가게 연결 봉함·사장·직원 화면)은 404 가 아니라 예전처럼 401 REMOTE_OFF — 폰이 「원격 관리 꺼짐」을 안내한다.
        for path in ["/api/admin/states", "/staff", "/admin"] {
            let s = get("abc.trycloudflare.com", path, true).await;
            assert_ne!(s, StatusCode::NOT_FOUND, "{path} 를 404 로 닫았다");
            assert!(s == StatusCode::UNAUTHORIZED || s == StatusCode::FORBIDDEN, "{path}: {s}");
        }
        let post_sealed = |remote: bool| { let app = app.clone(); let st = st.clone(); async move {
            *st.remote_admin.lock().unwrap() = remote;
            let r = axum::http::Request::post("/api/scan/sealed").header("host", "abc.trycloudflare.com").header("cf-connecting-ip", "198.51.100.7")
                .header("content-type", "application/json").body(axum::body::Body::from("{}")).unwrap();
            let res = app.oneshot(r).await.unwrap();
            let status = res.status();
            let b: Value = serde_json::from_slice(&axum::body::to_bytes(res.into_body(), 4096).await.unwrap()).unwrap_or(serde_json::json!({}));
            (status, b)
        }};
        let (s, b) = post_sealed(false).await;
        assert_eq!((s, b["code"].as_str()), (StatusCode::UNAUTHORIZED, Some("REMOTE_OFF")), "짝 맺은 폰의 봉함 길이 바뀌었다");
        // 원격 관리를 켜면 예전 규칙: 공개 손님 길도 열리고, 봉함 길은 처리기까지 간다(빈 봉투라 거절 — 문 앞 REMOTE_OFF·404 가 아니다).
        let (s, b) = post_sealed(true).await;
        assert_ne!(s, StatusCode::NOT_FOUND);
        assert_ne!(b["code"].as_str(), Some("REMOTE_OFF"));
        assert_ne!(get("abc.trycloudflare.com", "/api/shop", true).await, StatusCode::NOT_FOUND);
        super::TEST_NOT_SHOP.with(|c| c.set(false));
    }

    #[tokio::test]
    async fn chain_sales_path_reaches_its_handler_through_the_tunnel_but_lan_push_does_not() {
        let _home = super::order_persistence_tests::TestHome::new();
        let app = super::build_phone_router(super::ServerState::default());
        // 터널(cf 머리)로 와도 문 앞에서 막지 않는다 — 처리기가 판정한다(본점이 아니면 404 not-head).
        let req = axum::http::Request::post(crate::chain_sales::SALES_PATH).header("host", "abc.trycloudflare.com").header("cf-connecting-ip", "198.51.100.7")
            .header("content-type", "application/json").body(axum::body::Body::from("{}")).unwrap();
        let res = app.clone().oneshot(req).await.unwrap();
        assert_eq!(res.status(), StatusCode::NOT_FOUND);
        let b: Value = serde_json::from_slice(&axum::body::to_bytes(res.into_body(), 4096).await.unwrap()).unwrap();
        assert_eq!(b["reason"], "not-head");
        // 같은 판정은 /lan/push 를 열지 않는다
        let st = super::ServerState::default();
        assert!(super::outside_blocked(&st, &{
            let mut h = axum::http::HeaderMap::new();
            h.insert("host", "abc.trycloudflare.com".parse().unwrap());
            h.insert("cf-connecting-ip", "198.51.100.7".parse().unwrap());
            h
        }, "/lan/push"));
    }

    #[tokio::test]
    async fn on_it_answers_inside_the_shop_and_never_through_the_tunnel() {
        let _home = super::order_persistence_tests::TestHome::new();
        let st = super::ServerState::default();
        let d = crate::lan_mount::tests::fixture("srv");
        let on = crate::lan_handler::LanConfig { enabled: true };
        assert_eq!(st.lan.arm(&on, || Ok(crate::lan_mount::tests::synthetic_material(&d, "empty"))), crate::lan_mount::MountState::On);
        let app = super::build_phone_router(st.clone());
        let (s, body) = post(&app, "192.168.0.10:8790", "/lan/pull", &pull_body()).await;
        assert_eq!(s, StatusCode::OK, "{body}");
        assert!(body["proof"].is_string(), "응답에 확인값이 붙는다");
        // 원격 관리를 켜도 바깥(터널)에서 온 /lan/* 은 막는다.
        *st.remote_admin.lock().unwrap() = true;
        for host in ["shop.example.com", "abc.trycloudflare.com", ""] {
            let (s, _) = post(&app, host, "/lan/pull", &pull_body()).await;
            assert_eq!(s, StatusCode::FORBIDDEN, "바깥 {host:?} 에서 /lan 이 열렸다");
        }
        // Host 접두사만 사설 대역처럼 꾸민 공개 이름·프록시 머리가 붙은 요청·루프백도 /lan 에서는 바깥이다(L3).
        for host in ["10.example.com", "192.168.attacker.example", "10.0.0.1.nip.io", "localhost:8790", "127.0.0.1:8790", "203.0.113.9:8790", "mac..local", "-x.local"] {
            let (s, _) = post(&app, host, "/lan/pull", &pull_body()).await;
            assert_eq!(s, StatusCode::FORBIDDEN, "{host:?} 에서 /lan 이 열렸다");
        }
        for (h, v) in [("cf-connecting-ip", "198.51.100.7"), ("cf-ray", "8a1b2c3d4e5f-ICN"), ("x-forwarded-for", "198.51.100.7"), ("x-forwarded-host", "shop.example.com"), ("forwarded", "for=198.51.100.7")] {
            let req = axum::http::Request::post("/lan/pull").header("host", "192.168.0.10:8790").header(h, v).header("content-type", "application/json")
                .body(axum::body::Body::from(serde_json::to_vec(&pull_body()).unwrap())).unwrap();
            assert_eq!(app.clone().oneshot(req).await.unwrap().status(), StatusCode::FORBIDDEN, "{h} 가 붙은 요청이 /lan 을 열었다");
        }
        // 같은 와이파이의 숫자 주소·.local 이름은 그대로 들어온다(nonce 는 매번 새로).
        for (i, host) in ["10.0.1.7:8790", "172.16.5.1:8790", "mac-mini.local:8790", "169.254.3.4:8790"].iter().enumerate() {
            let body = pull_with(format!("{:032x}", 0x100 + i));
            let (s, b) = post(&app, host, "/lan/pull", &body).await;
            assert_eq!(s, StatusCode::OK, "{host} 가 막혔다: {b}");
        }
        // 그 사이에도 원격 관리 길은 원래대로(이 바꿈이 다른 길을 막지 않는다).
        let req = axum::http::Request::get("/admin").header("host", "shop.example.com").body(axum::body::Body::empty()).unwrap();
        assert_ne!(app.clone().oneshot(req).await.unwrap().status(), StatusCode::FORBIDDEN);
        // 스위치를 내리면 이미 붙은 길도 곧바로 멈춘다.
        st.lan.disarm();
        let (s, _) = post(&app, "192.168.0.10:8790", "/lan/pull", &pull_with("cd".repeat(16))).await;
        assert_eq!(s, StatusCode::NOT_FOUND);
    }
}

/// 11-13 폰에서 게임 올리기 — 진짜 라우터로: 봉함 + 사장 토큰만 통과, 평문·직원·검표·위조는 거절.
#[cfg(test)]
mod arcade_phone_route_tests {
    use super::order_persistence_tests::TestHome;
    use super::*;
    use crate::shopseal::{install_key_for_test, open_response, seal_request_for_test, set_test_now};
    use tower::ServiceExt;

    const DESK: [u8; 32] = [9u8; 32];
    fn shop() -> ServerState {
        let st = ServerState::default();
        *st.token.lock().unwrap() = "owner-token-synthetic".into();
        st.role_tokens.lock().unwrap().insert("staff".into(), "staff-token-synthetic".into());
        st.role_tokens.lock().unwrap().insert("scanner".into(), "scanner-token-synthetic".into());
        install_key_for_test(DESK);
        st
    }
    async fn post(st: &ServerState, path: &str, token: Option<&str>, body: String) -> (StatusCode, Value) {
        let mut req = axum::http::Request::builder().uri(path).method("POST").header("host", "192.168.0.10:8790").header("content-type", "application/json");
        if let Some(t) = token { req = req.header("x-playx-token", t); }
        let resp = build_phone_router(st.clone()).oneshot(req.body(axum::body::Body::from(body)).unwrap()).await.unwrap();
        let status = resp.status();
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }

    #[tokio::test]
    async fn 봉함_사장만_통과_나머지는_거절() {
        let _home = TestHome::new();
        let st = shop();
        set_test_now(Some(1_790_000_000));
        let info = json!({ "action": "info" });
        // ① 사장 토큰 + 봉함 → 200
        let (env, ctx) = seal_request_for_test(&DESK, "owner-token-synthetic", "POST", "/api/admin/arcade-upload", info.clone(), 1_790_000_000, 1);
        let (status, out) = post(&st, "/api/scan/sealed", None, env.to_string()).await;
        assert_eq!(status, StatusCode::OK);
        let ans = open_response(&ctx, &out).unwrap();
        assert_eq!(ans["status"], 200, "{ans}"); assert_eq!(ans["body"]["maxFiles"], 500);
        // ② 같은 사장 토큰이라도 평문으로 바로 부르면 403 SEALED_ONLY(토큰을 주운 사람이 봉함 열쇠 없이 못 쓴다)
        let (status, out) = post(&st, "/api/admin/arcade-upload", Some("owner-token-synthetic"), info.to_string()).await;
        // (같은 와이파이의 평문 사장 길은 바깥 문지기가 먼저 SEAL_REQUIRED 로 막는다 — 막히지 않아도 처리기가 SEALED_ONLY 로 한 번 더)
        assert!(status.is_client_error(), "{status}"); assert!(out["code"] == "SEAL_REQUIRED" || out["code"] == "SEALED_ONLY", "{out}");
        // ③ 직원·검표 토큰으로 봉한 것 → 안쪽에서 거절(사장 길)
        for (tok, seed) in [("staff-token-synthetic", 2u8), ("scanner-token-synthetic", 3u8)] {
            let (env, ctx) = seal_request_for_test(&DESK, tok, "POST", "/api/admin/arcade-upload", info.clone(), 1_790_000_000, seed);
            let (status, out) = post(&st, "/api/scan/sealed", None, env.to_string()).await;
            let ans = open_response(&ctx, &out).unwrap_or_else(|| panic!("{tok}: {status} {out}"));
            assert!(ans["status"] == 401 || ans["status"] == 403, "{tok}: {ans}");
        }
        // ④ 연결 안 된(모르는 토큰) 폰·다른 컴퓨터 열쇠로 봉한 것 → 평문 401
        let (env, _) = seal_request_for_test(&DESK, "forged-token", "POST", "/api/admin/arcade-upload", info.clone(), 1_790_000_000, 4);
        assert_eq!(post(&st, "/api/scan/sealed", None, env.to_string()).await.0, StatusCode::UNAUTHORIZED);
        let (env, _) = seal_request_for_test(&[7u8; 32], "owner-token-synthetic", "POST", "/api/admin/arcade-upload", info.clone(), 1_790_000_000, 5);
        assert_eq!(post(&st, "/api/scan/sealed", None, env.to_string()).await.0, StatusCode::UNAUTHORIZED);
        // ⑤ 변조한 봉투 → 401
        let (mut env, _) = seal_request_for_test(&DESK, "owner-token-synthetic", "POST", "/api/admin/arcade-upload", info.clone(), 1_790_000_000, 6);
        let ct = env["ct"].as_str().unwrap().to_string();
        env["ct"] = json!(format!("{}{}", if ct.starts_with('0') { "1" } else { "0" }, &ct[1..]));
        assert_eq!(post(&st, "/api/scan/sealed", None, env.to_string()).await.0, StatusCode::UNAUTHORIZED);
        // ⑥ 같은 봉투 다시 → 재전송 거절
        let (env, ctx) = seal_request_for_test(&DESK, "owner-token-synthetic", "POST", "/api/admin/arcade-upload", info.clone(), 1_790_000_000, 8);
        let _ = post(&st, "/api/scan/sealed", None, env.to_string()).await;
        let (_, out) = post(&st, "/api/scan/sealed", None, env.to_string()).await;
        assert_eq!(open_response(&ctx, &out).unwrap()["body"]["code"], "SEAL_REPLAY");
        set_test_now(None);
    }

    /// 끝까지: 봉함으로 start → 꽉 찬 조각(32KiB)들 → finish → 일감 줄에 「queued」. 조각 크기가 봉함 평문 한도 안에 드는지도 같이 본다.
    #[tokio::test]
    async fn 봉함으로_끝까지_보내면_일감이_생긴다() {
        use base64::Engine as _;
        use sha2::{Digest, Sha256};
        let _serial = crate::arcade_phone::tests::SERIAL.lock().unwrap_or_else(|e| e.into_inner()); // 받는 중 일감은 하나(전역) — 다른 시험과 겹치지 않게
        let _home = TestHome::new();
        let st = shop();
        set_test_now(Some(1_790_000_100));
        let mut seed = 40u8;
        let mut call = |body: Value| { seed = seed.wrapping_add(1); let st = st.clone(); let s = seed; async move {
            let (env, ctx) = seal_request_for_test(&DESK, "owner-token-synthetic", "POST", "/api/admin/arcade-upload", body, 1_790_000_100, s);
            let (status, out) = post(&st, "/api/scan/sealed", None, env.to_string()).await;
            assert_eq!(status, StatusCode::OK, "{out}");
            open_response(&ctx, &out).unwrap()
        } };
        let mut html = b"<!doctype html><html><head><script src=\"game.js\"></script></head><body></body></html>".to_vec();
        html.resize(40 * 1024, b' ');
        let js = vec![b';'; 70 * 1024];
        let sha = |b: &[u8]| Sha256::digest(b).iter().map(|x| format!("{x:02x}")).collect::<String>();
        let files = json!([{ "path": "index.html", "size": html.len(), "sha256": sha(&html) }, { "path": "game.js", "size": js.len(), "sha256": sha(&js) }]);
        let a = call(json!({ "action": "start", "files": files })).await;
        assert_eq!(a["status"], 200, "{a}");
        let id = a["body"]["id"].as_str().unwrap().to_string();
        let n = a["body"]["chunkBytes"].as_u64().unwrap() as usize;
        assert_eq!(n, crate::arcade_phone::CHUNK_BYTES);
        for (path, bytes) in [("index.html", &html), ("game.js", &js)] {
            for (i, c) in bytes.chunks(n).enumerate() {
                let r = call(json!({ "action": "chunk", "id": id, "path": path, "offset": i * n, "data": base64::engine::general_purpose::STANDARD.encode(c) })).await;
                assert_eq!(r["status"], 200, "{path} #{i}: {r}");
            }
        }
        let meta = json!({ "title": "Star Run", "description": "", "genre": "arcade", "priceSats": "0", "minutes": 3, "tag": "STAR_RUN", "mode": "open" });
        let f = call(json!({ "action": "finish", "id": id, "meta": meta })).await;
        assert_eq!(f["status"], 200, "{f}");
        let jobs = crate::arcade_phone::arcade_phone_jobs();
        let j = jobs.as_array().unwrap().iter().find(|j| j["id"] == id.as_str()).expect("일감");
        assert_eq!(j["status"], "queued");
        assert_eq!(j["scan"]["files"].as_array().unwrap().len(), 2);
        let s = call(json!({ "action": "status", "id": id })).await;
        assert_eq!(s["body"]["status"], "queued", "{s}");
        set_test_now(None);
    }
}

/// 12-07 폰 「잠근 곡을 내 데스크탑에 두기」 — 진짜 라우터로: 봉함 + 사장 토큰만 통과, 평문·직원·검표는 거절.
#[cfg(test)]
mod song_store_route_tests {
    use super::order_persistence_tests::TestHome;
    use super::*;
    use crate::shopseal::{install_key_for_test, open_response, seal_request_for_test, set_test_now};
    use tower::ServiceExt;

    const DESK: [u8; 32] = [9u8; 32];
    async fn post(st: &ServerState, path: &str, token: Option<&str>, body: String) -> (StatusCode, Value) {
        let mut req = axum::http::Request::builder().uri(path).method("POST").header("host", "192.168.0.10:8790").header("content-type", "application/json");
        if let Some(t) = token { req = req.header("x-playx-token", t); }
        let resp = build_phone_router(st.clone()).oneshot(req.body(axum::body::Body::from(body)).unwrap()).await.unwrap();
        let status = resp.status();
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }

    #[tokio::test]
    async fn 봉함_사장만_곡_보관_길을_연다() {
        let _home = TestHome::new();
        let st = ServerState::default();
        *st.token.lock().unwrap() = "owner-token-synthetic".into();
        st.role_tokens.lock().unwrap().insert("staff".into(), "staff-token-synthetic".into());
        st.role_tokens.lock().unwrap().insert("scanner".into(), "scanner-token-synthetic".into());
        install_key_for_test(DESK);
        set_test_now(Some(1_790_000_000));
        let info = json!({ "action": "info" });
        let (env, ctx) = seal_request_for_test(&DESK, "owner-token-synthetic", "POST", "/api/admin/song-store", info.clone(), 1_790_000_000, 21);
        let (status, out) = post(&st, "/api/scan/sealed", None, env.to_string()).await;
        assert_eq!(status, StatusCode::OK);
        let ans = open_response(&ctx, &out).unwrap();
        assert_eq!(ans["status"], 200, "{ans}");
        assert_eq!(ans["body"]["chunkBytes"], crate::song_store::CHUNK_BYTES);
        assert_eq!(ans["body"]["maxBytes"], crate::song_store::MAX_SONG_CIPHER);
        // 평문으로 바로 부르면 사장 토큰이 맞아도 막힌다
        let (status, out) = post(&st, "/api/admin/song-store", Some("owner-token-synthetic"), info.to_string()).await;
        assert!(status.is_client_error(), "{status}");
        assert!(out["code"] == "SEAL_REQUIRED" || out["code"] == "SEALED_ONLY", "{out}");
        // 직원·검표 토큰으로 봉한 것 → 안쪽에서 거절
        for (tok, seed) in [("staff-token-synthetic", 22u8), ("scanner-token-synthetic", 23u8)] {
            let (env, ctx) = seal_request_for_test(&DESK, tok, "POST", "/api/admin/song-store", info.clone(), 1_790_000_000, seed);
            let (status, out) = post(&st, "/api/scan/sealed", None, env.to_string()).await;
            let ans = open_response(&ctx, &out).unwrap_or_else(|| panic!("{tok}: {status} {out}"));
            assert!(ans["status"] == 401 || ans["status"] == 403, "{tok}: {ans}");
        }
        // 짝 안 맺은 토큰 → 평문 401
        let (env, _) = seal_request_for_test(&DESK, "forged-token", "POST", "/api/admin/song-store", info.clone(), 1_790_000_000, 24);
        assert_eq!(post(&st, "/api/scan/sealed", None, env.to_string()).await.0, StatusCode::UNAUTHORIZED);
        // 꽉 찬 조각(32KiB)이 봉함 평문 한도(64KiB) 안에 든다
        use base64::Engine as _;
        let c = vec![0x5au8; crate::song_store::lock_cipher_size(40_000) as usize];
        let (env, ctx) = seal_request_for_test(&DESK, "owner-token-synthetic", "POST", "/api/admin/song-store",
            json!({ "action": "start", "kind": "song-cipher", "size": c.len(), "sha256": "a".repeat(64) }), 1_790_000_000, 25);
        let ans = open_response(&ctx, &post(&st, "/api/scan/sealed", None, env.to_string()).await.1).unwrap();
        // (이 시험 기계의 남은 자리에 따라 507 일 수 있다 — 그때는 조각 시험을 건너뛴다)
        if ans["status"] == 200 {
            let id = ans["body"]["id"].as_str().unwrap().to_string();
            let data = base64::engine::general_purpose::STANDARD.encode(&c[..crate::song_store::CHUNK_BYTES]);
            let (env, ctx) = seal_request_for_test(&DESK, "owner-token-synthetic", "POST", "/api/admin/song-store",
                json!({ "action": "chunk", "id": id, "offset": 0, "data": data }), 1_790_000_000, 26);
            let ans = open_response(&ctx, &post(&st, "/api/scan/sealed", None, env.to_string()).await.1).unwrap();
            assert_eq!(ans["status"], 200, "{ans}");
            assert_eq!(ans["body"]["got"], crate::song_store::CHUNK_BYTES);
            let (env, _) = seal_request_for_test(&DESK, "owner-token-synthetic", "POST", "/api/admin/song-store", json!({ "action": "cancel" }), 1_790_000_000, 27);
            post(&st, "/api/scan/sealed", None, env.to_string()).await;
        } else {
            assert_eq!(ans["status"], 507, "{ans}");
        }
        set_test_now(None);
    }
}

/// 12-07 판매자 게이트웨이 Range·흘려보내기 — 가짜 파일창고(files/stat · cat offset/length)로 끝까지.
#[cfg(test)]
mod arcade_gw_range_tests {
    use super::*;

    #[test]
    fn range_머리_읽기() {
        let n = 300_000u64;
        assert_eq!(parse_range(None, n), None);
        assert_eq!(parse_range(Some("bytes=0-0"), n), Some(Ok((0, 0))));
        assert_eq!(parse_range(Some("bytes=10-"), n), Some(Ok((10, n - 1))));
        assert_eq!(parse_range(Some("bytes=-65536"), n), Some(Ok((n - 65_536, n - 1))));
        assert_eq!(parse_range(Some("bytes=-999999"), n), Some(Ok((0, n - 1))));
        assert_eq!(parse_range(Some("bytes=0-999999"), n), Some(Ok((0, n - 1))), "끝이 넘치면 마지막 바이트까지");
        assert_eq!(parse_range(Some("bytes=300000-"), n), Some(Err(())));
        assert_eq!(parse_range(Some("bytes=-0"), n), Some(Err(())));
        for bad in ["bytes=0-1,5-6", "items=0-1", "bytes=a-b", "bytes=5-1", "bytes=", "bytes=-"] {
            assert_eq!(parse_range(Some(bad), n), None, "{bad}");
        }
    }

    async fn fake_kubo(data: Vec<u8>) -> String {
        use axum::extract::Query;
        use std::collections::HashMap;
        let size = data.len();
        let d = std::sync::Arc::new(data);
        let app = Router::new()
            .route("/api/v0/files/stat", post(move |Query(q): Query<HashMap<String, String>>| async move {
                assert_eq!(q.get("offline").map(String::as_str), Some("true"));
                Json(json!({ "Type": "file", "Size": size }))
            }))
            .route("/api/v0/cat", post(move |Query(q): Query<HashMap<String, String>>| { let d = d.clone(); async move {
                assert_eq!(q.get("offline").map(String::as_str), Some("true"));
                let off: usize = q.get("offset").and_then(|v| v.parse().ok()).unwrap_or(0);
                let len: usize = q.get("length").and_then(|v| v.parse().ok()).unwrap_or(d.len() - off);
                d[off..(off + len).min(d.len())].to_vec()
            }}));
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = l.local_addr().unwrap();
        tokio::spawn(async move { let _ = axum::serve(l, app).await; });
        format!("http://{addr}/api/v0")
    }

    async fn get(api: &str, range: Option<&str>) -> (StatusCode, HeaderMap, Vec<u8>) {
        let cid = format!("b{}", "a".repeat(58));
        let r = arcade_cat_offline_at(api, &cid, range).await;
        let (s, h) = (r.status(), r.headers().clone());
        (s, h, axum::body::to_bytes(r.into_body(), usize::MAX).await.unwrap().to_vec())
    }

    #[tokio::test]
    async fn 구간은_206_전체는_흘려보내고_범위밖은_416() {
        let data: Vec<u8> = (0..300_000u32).map(|i| (i * 31 % 251) as u8).collect();
        let api = fake_kubo(data.clone()).await;
        let (s, h, b) = get(&api, Some("bytes=0-0")).await;
        assert_eq!(s, StatusCode::PARTIAL_CONTENT);
        assert_eq!(h[header::CONTENT_RANGE], "bytes 0-0/300000");
        assert_eq!(b, vec![data[0]]);
        let (s, h, b) = get(&api, Some("bytes=-65536")).await;
        assert_eq!(s, StatusCode::PARTIAL_CONTENT);
        assert_eq!(h[header::CONTENT_RANGE], "bytes 234464-299999/300000");
        assert_eq!(h[header::CONTENT_LENGTH], "65536");
        assert_eq!(b, data[234_464..].to_vec());
        let (s, h, b) = get(&api, None).await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(h[header::CONTENT_LENGTH], "300000");
        assert_eq!(h[header::ACCEPT_RANGES], "bytes");
        assert_eq!(h[header::ACCESS_CONTROL_ALLOW_ORIGIN], "*");
        assert!(h[header::ACCESS_CONTROL_EXPOSE_HEADERS].to_str().unwrap().contains("Content-Range"));
        assert_eq!(h[header::CONTENT_SECURITY_POLICY], "sandbox", "예전 보안 머리는 그대로");
        assert_eq!(b, data);
        let (s, h, _) = get(&api, Some("bytes=300000-")).await;
        assert_eq!(s, StatusCode::RANGE_NOT_SATISFIABLE);
        assert_eq!(h[header::CONTENT_RANGE], "bytes */300000");
        // 파일창고가 꺼져 있으면 503
        let (s, _, _) = get("http://127.0.0.1:9/api/v0", None).await;
        assert_eq!(s, StatusCode::SERVICE_UNAVAILABLE);
    }

    /// 진짜 kubo 로 한 번(따로 띄운 시험용 파일창고만 · 대표 5001 은 쓰지 않는다): `RV_KUBO_TEST_API=http://127.0.0.1:<port>/api/v0 RV_KUBO_TEST_CID=<cid> RV_KUBO_TEST_SIZE=<n> cargo test --lib -- --ignored real_kubo`.
    #[tokio::test]
    #[ignore]
    async fn real_kubo_range_and_stream() {
        let (Ok(api), Ok(cid), Ok(n)) = (std::env::var("RV_KUBO_TEST_API"), std::env::var("RV_KUBO_TEST_CID"), std::env::var("RV_KUBO_TEST_SIZE")) else { return };
        assert!(!api.contains(":5001"), "대표 파일창고는 쓰지 않는다");
        let n: u64 = n.parse().unwrap();
        let r = arcade_cat_offline_at(&api, &cid, Some("bytes=-10")).await;
        assert_eq!(r.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(r.headers()[header::CONTENT_RANGE], format!("bytes {}-{}/{n}", n - 10, n - 1));
        assert_eq!(axum::body::to_bytes(r.into_body(), usize::MAX).await.unwrap().len(), 10);
        let r = arcade_cat_offline_at(&api, &cid, None).await;
        assert_eq!(r.status(), StatusCode::OK);
        assert_eq!(axum::body::to_bytes(r.into_body(), usize::MAX).await.unwrap().len() as u64, n);
        let missing = format!("bafkrei{}", "a".repeat(52));
        assert_eq!(arcade_cat_offline_at(&api, &missing, None).await.status(), StatusCode::NOT_FOUND, "없는 CID 는 받으러 가지 않는다");
    }

    /// 무손실 곡 암호문(~84MB)도 지난다 — 32MiB 상한에 걸리지 않고, 통째로 메모리에 모으지 않는다.
    #[tokio::test]
    async fn 큰_잠긴_곡도_흘려보낸다() {
        let n = crate::song_store::MAX_SONG_CIPHER as usize;
        assert!(n as u64 <= ARCADE_GW_MAX);
        let data: Vec<u8> = (0..n).map(|i| (i % 253) as u8).collect();
        let api = fake_kubo(data.clone()).await;
        let (s, h, b) = get(&api, Some(&format!("bytes={}-{}", n - 1_048_576, n - 1))).await;
        assert_eq!(s, StatusCode::PARTIAL_CONTENT);
        assert_eq!(h[header::CONTENT_RANGE], format!("bytes {}-{}/{n}", n - 1_048_576, n - 1));
        assert_eq!(b.as_slice(), &data[n - 1_048_576..]);
        let (s, h, b) = get(&api, None).await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(h[header::CONTENT_LENGTH], n.to_string());
        assert_eq!(b.len(), n);
    }
}

/// 12-29 폰으로 송장 찍기 — 진짜 라우터로, 터널에서 온 것처럼. 이 문의 열쇠로는 송장 말고 아무것도 못 한다.
#[cfg(test)]
mod ship_box_route_tests {
    use super::order_persistence_tests::TestHome;
    use super::*;
    use crate::shopseal::{install_key_for_test, open_response, seal_request_for_test};
    use tower::ServiceExt;

    const DESK: [u8; 32] = [9u8; 32];
    async fn call(st: &ServerState, method: &str, path: &str, token: Option<&str>, body: String) -> (u16, String) {
        let mut req = axum::http::Request::builder().uri(path).method(method).header("host", "shop.example.com").header("cf-ray", "x").header("content-type", "application/json");
        if let Some(t) = token { req = req.header("x-playx-token", t); }
        let r = build_phone_router(st.clone()).oneshot(req.body(axum::body::Body::from(body)).unwrap()).await.unwrap();
        let status = r.status().as_u16();
        (status, String::from_utf8_lossy(&axum::body::to_bytes(r.into_body(), usize::MAX).await.unwrap()).into_owned())
    }
    async fn sealed(st: &ServerState, door: &str, key: &str, method: &str, path: &str, body: Value, seed: u8) -> (u16, Value) {
        let (env, ctx) = seal_request_for_test(&DESK, key, method, path, body, now_unix(), seed);
        let (code, text) = call(st, "POST", door, None, env.to_string()).await;
        let v: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
        (code, open_response(&ctx, &v).unwrap_or(v))
    }

    #[tokio::test]
    async fn 송장_열쇠는_송장만_넣고_닫으면_끝난다() {
        let _home = TestHome::new();
        let st = ServerState::default();
        install_key_for_test(DESK);
        crate::ship_box::ship_box_close();
        assert_eq!(call(&st, "GET", "/ship", None, String::new()).await.0, 200, "빈 껍데기 화면은 밖에서 열린다");
        assert_eq!(sealed(&st, "/ship/box", &"ab".repeat(32), "GET", "/api/ship-box/list", Value::Null, 1).await.0, 404, "QR 을 띄우기 전에는 닫혀 있다");

        std::fs::write(crate::paths::app_file("order-desk.json"), json!({ "orders": {
            "Ra": { "paid": true, "at": 1, "ship": { "name": "홍길동", "phone": "010-1234-5678", "address": "비밀 주소", "memo": "비밀 메모" }, "items": [{ "name": "귤", "qty": 1 }] },
            "Rb": { "paid": false, "at": 2, "ship": { "name": "안낸사람", "phone": "01000000000", "address": "x" }, "items": [] } }, "asks": [] }).to_string()).unwrap();
        let key = crate::ship_box::open_for_test(now_unix());
        let (code, v) = sealed(&st, "/ship/box", &key, "GET", "/api/ship-box/list", Value::Null, 2).await;
        assert_eq!((code, &v["status"]), (200, &json!(200)), "{v}");
        assert_eq!(v["body"]["orders"], json!([{ "order": "Ra", "name": "홍길동", "phone": "5678", "items": [{ "name": "귤", "qty": 1 }] }]), "주소·메모·전체 전화·돈 안 낸 주문은 안 나간다");

        // 같은 봉투를 다시 보내면 거절, 다른 길·다른 문은 전부 닫혀 있다.
        assert_eq!(sealed(&st, "/ship/box", &key, "GET", "/api/ship-box/list", Value::Null, 2).await.1["status"], 409);
        for (i, path) in ["/api/admin/orders", "/api/admin/status", "/api/staff/refund", "/api/scan/member-search", "/api/ship-box/list?x=1"].iter().enumerate() {
            assert_eq!(sealed(&st, "/ship/box", &key, "GET", path, Value::Null, 10 + i as u8).await.1["status"], 404, "{path}");
            let (code, _) = call(&st, "GET", path, Some(&key), String::new()).await;
            assert!([401, 403, 404].contains(&code), "{path} {code}");
        }
        assert_eq!(sealed(&st, crate::shopseal::SEAL_PATH, &key, "GET", "/api/admin/orders", Value::Null, 20).await.0, 401, "직원용 봉함 문은 이 열쇠로 안 열린다");
        *st.remote_admin.lock().unwrap() = true;
        assert_eq!(sealed(&st, crate::shopseal::SEAL_PATH, &key, "GET", "/api/admin/orders", Value::Null, 21).await.0, 401, "원격 관리를 켜도 마찬가지");
        let owner = st.token.lock().unwrap().clone();
        assert_eq!(sealed(&st, "/ship/box", &owner, "GET", "/api/ship-box/list", Value::Null, 22).await.0, 404, "사장 열쇠도 이 문에서는 모르는 열쇠다");

        let rows = json!({ "rows": [{ "order": "Ra", "carrier": "우체국", "number": "6012345678901" }, { "order": "Rb", "carrier": "우체국", "number": "6012345678902" }] });
        let v = sealed(&st, "/ship/box", &key, "POST", "/api/ship-box/set", rows.clone(), 30).await.1;
        assert_eq!((&v["body"]["done"], v["body"]["failed"].as_array().map(Vec::len)), (&json!(["Ra"]), Some(1)), "{v}");
        assert_eq!(crate::groupbuy::public_ship("Ra").unwrap()["number"], "6012345678901");
        assert_eq!(sealed(&st, "/ship/box", &key, "POST", "/api/ship-box/set", json!({ "rows": "x" }), 31).await.1["status"], 400);

        crate::ship_box::ship_box_close();
        assert_eq!(sealed(&st, "/ship/box", &key, "POST", "/api/ship-box/set", rows, 32).await.0, 404, "QR 을 닫으면 끝");
    }
}
