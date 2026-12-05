//! 12-06 시험 전용 실행 — 같은 맥에서 앱 두 개를 띄워 「내 컴퓨터끼리」 일을 진짜 앱으로 재현할 때만.
//!
//! 🔴 켜지는 조건은 둘 다: ① `--features test-profile` 로 빌드(출시 빌드는 이 기능을 켜지 않고, 켜면 컴파일이 멈춘다 — 아래 compile_error)
//!    ② `RV_TEST_PROFILE=<설정 JSON 경로>` 를 줘서 실행. 둘 중 하나라도 없으면 `get()` 은 None 이고 앱은 예전과 한 글자도 다르지 않다.
//! 🔴 설정이 조금이라도 이상하면(대표 앱 포트 8790·5001·8080 · 기본 자료 폴더 · regtest 아닌 노드 · 공개 릴레이) **바로 끝낸다** — 진짜 쪽으로 넘어가지 않는다.
//!
//! 시험 실행이 하는 일은 좁다: 자기 포트에서 가게 서버(게이트웨이) · 자고 있어도 팔기 바퀴(보관·서로 보관 포함) · 127.0.0.1 조종 문 하나.
//! 노드·파일창고 켜기·지도 신호·이야기·업데이트·터널·잠 막기·보안 저장소(Keychain)는 건드리지 않는다. 화면 명령은 허용 목록만.
#[cfg(all(feature = "test-profile", not(debug_assertions)))]
compile_error!("test-profile 은 시험(디버그) 빌드에서만 켤 수 있다 — 출시 빌드에 넣지 말 것");

#[derive(Clone, Debug)]
#[cfg_attr(not(feature = "test-profile"), allow(dead_code))]
pub struct Profile { pub label: String, pub port: u16, pub ipfs_api: String, pub ipfs_gw: String, pub control: u16, pub relay: String }

#[cfg(not(feature = "test-profile"))]
pub fn get() -> Option<&'static Profile> { None }

#[cfg(feature = "test-profile")]
pub fn get() -> Option<&'static Profile> {
    static P: std::sync::OnceLock<Option<Profile>> = std::sync::OnceLock::new();
    P.get_or_init(|| {
        let path = std::env::var("RV_TEST_PROFILE").ok().filter(|p| !p.trim().is_empty())?;
        match load(&path) { Ok(p) => { eprintln!("[test-profile] {} · 서버 {} · 파일창고 {} · 조종 {}", p.label, p.port, p.ipfs_api, p.control); Some(p) }
            Err(e) => { eprintln!("[test-profile] 시험 설정이 안전하지 않아 끝냅니다: {e}"); std::process::exit(78) } }
    }).as_ref()
}

pub fn on() -> bool { get().is_some() }

/// 웹소켓으로 붙어도 되는가 — 시험 실행이면 시험 릴레이 한 곳만.
pub fn ws_ok(url: &str) -> bool { get().map(|p| url == p.relay).unwrap_or(true) }

#[cfg(feature = "test-profile")]
fn local_port(url: &str) -> Option<u16> { url.strip_prefix("http://127.0.0.1:")?.parse().ok() }

#[cfg(feature = "test-profile")]
pub fn validate(v: &serde_json::Value, home: Option<&std::path::Path>, default_home: &std::path::Path, relay: Option<&str>) -> Result<Profile, String> {
    let s = |k: &str| v[k].as_str().map(str::to_string).ok_or(format!("{k} 없음"));
    let port = v["port"].as_u64().filter(|p| (1024..=65535).contains(p)).ok_or("port")? as u16;
    let control = v["control"].as_u64().filter(|p| (1024..=65535).contains(p)).ok_or("control")? as u16;
    let (ipfs_api, ipfs_gw) = (s("ipfsApi")?, s("ipfsGw")?);
    let (ap, gp) = (local_port(&ipfs_api).ok_or("ipfsApi 는 http://127.0.0.1:<포트>")?, local_port(&ipfs_gw).ok_or("ipfsGw 는 http://127.0.0.1:<포트>")?);
    let all = [port, control, ap, gp];
    if all.iter().any(|p| [8790, 5001, 8080, 8766, 4001].contains(p)) { return Err("대표 앱·노드·파일창고 포트는 못 씀".into()); }
    if all.iter().enumerate().any(|(i, p)| all[i + 1..].contains(p)) { return Err("포트가 겹침".into()); }
    let home = home.ok_or("PLAYX_RAVEN_HOME 없음")?;
    if !home.is_absolute() || home == default_home || default_home.starts_with(home) || home.starts_with(default_home) { return Err("자료 폴더가 기본 폴더와 겹침".into()); }
    let relay = relay.filter(|r| r.starts_with("ws://127.0.0.1:")).ok_or("RV_HARNESS_RELAY(ws://127.0.0.1:…) 없음")?.to_string();
    let node = std::fs::read_to_string(home.join("raven-datadir.txt")).map_err(|_| "raven-datadir.txt 없음")?;
    let node = std::path::PathBuf::from(node.trim());
    let conf = std::fs::read_to_string(node.join("raven.conf")).map_err(|_| "노드 raven.conf 없음")?;
    if !conf.lines().any(|l| l.trim() == "regtest=1") { return Err("노드가 regtest 가 아님".into()); }
    if node == crate::paths::default_raven_dir() || !node.starts_with(home.parent().unwrap_or(home)) { return Err("노드 폴더가 시험 폴더 밖".into()); }
    Ok(Profile { label: v["label"].as_str().unwrap_or("시험").chars().take(20).collect(), port, ipfs_api, ipfs_gw, control, relay })
}

#[cfg(feature = "test-profile")]
fn load(path: &str) -> Result<Profile, String> {
    let v: serde_json::Value = serde_json::from_slice(&std::fs::read(path).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    let home = std::env::var("PLAYX_RAVEN_HOME").ok().filter(|h| !h.trim().is_empty()).map(std::path::PathBuf::from);
    validate(&v, home.as_deref(), &crate::paths::default_app_dir_peek(), std::env::var("RV_HARNESS_RELAY").ok().as_deref())
}

/// 시험 실행에서 화면이 부를 수 있는 명령(나머지는 거절).
pub const ALLOWED: &[&str] = &["own_mirror_state", "own_mirror_settings_set", "own_mirror_tick", "own_mirror_restore", "own_mirror_setup", "keeper_state", "keeper_settings_set", "auto_deliver_state"];
pub fn allowed(cmd: &str) -> bool { ALLOWED.contains(&cmd) || cmd.starts_with("plugin:event|") || cmd.starts_with("plugin:window|") || cmd.starts_with("plugin:app|") }

/// 연결 열쇠(보관 번호) — 시험 실행이면 보안 저장소 대신 시험 자료 폴더의 파일.
pub fn link_key_file() -> Option<std::path::PathBuf> { get().map(|_| crate::paths::app_file("tp-link.key")) }

#[cfg(feature = "test-profile")]
pub fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    use tauri::Manager;
    let p = get().expect("test profile").clone();
    // 큰 창은 원래 라비 동반자(ravi_companion::open_main)가 만든다 — 시험 실행은 그 길을 안 타므로 설정 그대로 한 장만 만든다.
    if app.get_webview_window("main").is_none() {
        if let Some(cfg) = app.config().app.windows.first().cloned() { let _ = tauri::WebviewWindowBuilder::from_config(app.handle(), &cfg).and_then(|b| b.build()); }
    }
    if let Some(w) = app.get_webview_window("main") { let _ = w.set_title(&format!("RavenVault 시험 {} · {}", p.label, p.port)); }
    let st = app.state::<crate::server::ServerState>().inner().clone();
    tauri::async_runtime::spawn(async move { if let Err(e) = crate::server::serve_test(st, p.port).await { eprintln!("[test-profile] 서버: {e}"); } });
    crate::auto_deliver::start(app.handle().clone());
    let h = app.handle().clone();
    tauri::async_runtime::spawn(async move { if let Err(e) = control(h, p.control).await { eprintln!("[test-profile] 조종 문: {e}"); } });
    Ok(())
}

/// 127.0.0.1 조종 문: POST /call {"cmd": …, "args": {…}} → 앱 함수 그대로. 시험 스크립트가 진짜 앱을 움직인다.
#[cfg(feature = "test-profile")]
async fn control(h: tauri::AppHandle, port: u16) -> Result<(), String> {
    use axum::{routing::post, Json};
    use serde_json::{json, Value};
    let app = axum::Router::new().route("/call", post(move |Json(b): Json<Value>| { let h = h.clone(); async move {
        let a = &b["args"];
        let st = |k: &str| a[k].as_str().unwrap_or("").to_string();
        let r: Result<Value, String> = match b["cmd"].as_str().unwrap_or("") {
            "whoami" => crate::wallet_link::keeper_secret().and_then(|sk| crate::wallet_link::pubkey_of(&sk)).map(|m| json!({ "machine": m, "label": get().map(|p| p.label.clone()), "door": crate::paths::app_file("shopkey.json").is_file().then(|| crate::regtest_harness::ad_door_pub().ok()).flatten() })),
            "own_mirror_setup" => crate::own_mirror::own_mirror_setup(st("passphrase")).await,
            "own_mirror_settings_set" => crate::own_mirror::own_mirror_settings_set(a["v"].clone()),
            "own_mirror_state" => crate::own_mirror::own_mirror_state(),
            "own_mirror_tick" => crate::own_mirror::own_mirror_tick().await,
            "own_mirror_restore" => crate::own_mirror::own_mirror_restore(st("from"), st("to")).await,
            "keeper_state" => crate::keepers::keeper_state(),
            "keeper_tick" => crate::keepers::tick().await,
            "link_phone" => crate::regtest_harness::wl_link_phone(&st("desk"), &st("phone"), 0).map(|(a, b)| json!([a, b])),
            "gift" => crate::regtest_harness::wl_process_gift(&st("desk"), &a["gift"]).map(|_| json!(true)),
            "designate" => crate::regtest_harness::keeper_designate(a["files"].clone(), a["mine"].clone()).await,
            "served" => Ok(json!(crate::regtest_harness::keeper_served())),
            "door_tick" => crate::regtest_harness::ad_door_tick().await,
            "eval" => { use tauri::Manager; h.get_webview_window("main").ok_or("창 없음".to_string()).and_then(|w| w.eval(&st("js")).map_err(|e| e.to_string())).map(|_| json!(true)) }
            other => Err(format!("모르는 명령 {other}")),
        };
        Json(match r { Ok(v) => json!({ "ok": true, "v": v }), Err(e) => json!({ "ok": false, "error": e }) })
    } }));
    let l = tokio::net::TcpListener::bind(("127.0.0.1", port)).await.map_err(|e| e.to_string())?;
    axum::serve(l, app).await.map_err(|e| e.to_string())
}

#[cfg(all(test, feature = "test-profile"))]
mod tests {
    use serde_json::json;
    #[test]
    fn 대표_포트_기본_폴더_공개_릴레이는_거절() {
        let base = std::env::temp_dir().join(format!("rv-tp-{}", std::process::id()));
        let (home, node) = (base.join("a"), base.join("node"));
        std::fs::create_dir_all(&home).unwrap(); std::fs::create_dir_all(&node).unwrap();
        std::fs::write(home.join("raven-datadir.txt"), node.to_string_lossy().as_bytes()).unwrap();
        std::fs::write(node.join("raven.conf"), "regtest=1\n").unwrap();
        let ok = json!({ "port": 18790, "control": 18791, "ipfsApi": "http://127.0.0.1:15001", "ipfsGw": "http://127.0.0.1:18080" });
        let def = std::path::PathBuf::from("/Users/x/Library/Application Support/RavenVault");
        assert!(super::validate(&ok, Some(&home), &def, Some("ws://127.0.0.1:9999")).is_ok());
        let mut bad = ok.clone(); bad["port"] = json!(8790);
        assert!(super::validate(&bad, Some(&home), &def, Some("ws://127.0.0.1:9999")).is_err());
        let mut bad = ok.clone(); bad["ipfsApi"] = json!("http://127.0.0.1:5001");
        assert!(super::validate(&bad, Some(&home), &def, Some("ws://127.0.0.1:9999")).is_err());
        assert!(super::validate(&ok, Some(&home), &def, Some("wss://relay.damus.io")).is_err());
        assert!(super::validate(&ok, None, &def, Some("ws://127.0.0.1:9999")).is_err());
        assert!(super::validate(&ok, Some(&def), &def, Some("ws://127.0.0.1:9999")).is_err());
        std::fs::write(node.join("raven.conf"), "server=1\n").unwrap();
        assert!(super::validate(&ok, Some(&home), &def, Some("ws://127.0.0.1:9999")).is_err(), "regtest 아닌 노드");
        let _ = std::fs::remove_dir_all(&base);
    }
}
