//! 켜면 **알아서 돌아가게** 한다.
//!
//! ## 왜 이 파일이 생겼나
//!
//! 여태 앱이 뜰 때 자동으로 켜지는 것은 가게 서버(릴레이가 그 안에 있다)
//! 하나뿐이었다. 노드와 파일창고는 사람이 「지금 켜기」를 눌러야만 켜졌고,
//! 그 단추는 **「이 컴퓨터 → RVN 노드」 안쪽**에 있었다. 거기까지 찾아
//! 들어가는 사장은 없다. 그래서 프로그램을 깔고 열면 표시등 다섯 개 중
//! 넷이 회색인 화면을 보게 됐다 — 고장으로 읽힌다.
//!
//! 여기서 하는 일은 셋이다.
//!
//! ① **첫 설치면 설정을 대신 갖춘다.** 특히 색인 — 나중에 켜면 장부를
//!    처음부터 다시 훑느라 몇 시간이 들지만, **아직 장부가 없을 때는 공짜다.**
//!    이 차이가 크다. 대표님 윈도우 컴퓨터가 지금 몇 시간짜리 재색인을
//!    앞두고 있는 이유가 바로 「처음에 안 켜서」다.
//!
//! ② **켤 수 있는 것은 묻지 않고 켠다.**
//!
//! ③ **못 켜는 것은 못 켠다고 적는다.** 채굴이 그렇다 — 캐는 프로그램과
//!    받을 주소가 있어야 하고, 전기를 쓰는 일이라 말없이 시작하면 안 된다.
//!
//! ## 🔴 파일창고가 첫 설치에서 **한 번도 켜진 적이 없다**
//!
//! `ipfs daemon` 은 저장소가 없으면 이렇게 답하고 죽는다:
//!
//! ```text
//! Error: no IPFS repo found in ~/.ipfs.
//! please run: 'ipfs init'
//! ```
//!
//! 그런데 `ipfs init` 을 부르는 코드가 **저장소 어디에도 없었다.** 그리고
//! 띄우는 쪽은 `spawn()` 이 `Ok` 면 「켰습니다」라고 답한다 — 노드에서
//! 똑같이 당했던 병이다(`services::spawn_node` 주석 ②). 그래서 새 컴퓨터에
//! 깐 사람은 파일창고가 영영 회색인 채로, 사진과 메뉴판이 손님에게 안 갔다.

use serde_json::{json, Value};

/// IPFS 저장소가 있나. 없으면 `ipfs daemon` 은 뜨자마자 죽는다.
fn ipfs_repo_ready() -> bool {
    // kubo 는 `IPFS_PATH` 가 있으면 그쪽을, 없으면 `~/.ipfs` 를 쓴다.
    // 우리는 `IPFS_PATH` 를 안 건드리므로 기본 자리를 본다.
    let dir = std::env::var("IPFS_PATH")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|_| crate::paths::home().join(".ipfs"));
    dir.join("config").exists()
}

/// 저장소가 없으면 만든다. 한 번이면 되고, 몇 초 걸린다.
///
/// `--profile=lowpower` 는 가게 컴퓨터를 위한 것이다. 계산대는 남는 힘으로
/// 파일을 나르는 자리지, 파일을 나르려고 있는 자리가 아니다.
fn ipfs_init() -> Result<(), String> {
    let Some(path) = crate::services::which("ipfs") else {
        return Err("IPFS 파일창고 프로그램이 없습니다".into());
    };
    let out = crate::quiet::cmd(&path)
        .args(["init", "--profile=lowpower"])
        .output()
        .map_err(|e| e.to_string())?;
    if out.status.success() || ipfs_repo_ready() {
        return Ok(());
    }
    let why = String::from_utf8_lossy(&out.stderr).trim().to_string();
    Err(if why.is_empty() { "만들지 못했습니다".into() } else { why })
}

/// 첫 설치면 `raven.conf` 를 대신 갖춘다.
///
/// 🔴 **이미 적혀 있는 줄은 절대 안 건드린다.** 대표님 컴퓨터의
/// `rpcuser`·`rpcpassword` 는 play.ex.erci.se 가 쓰고 있어서, 그걸 지우면
/// 그쪽이 죽는다. `conf_write` 가 모르는 줄을 순서까지 그대로 남긴다.
fn prep_conf() -> Vec<String> {
    let mut did = Vec::new();
    let dir = crate::paths::raven_dir();
    if std::fs::create_dir_all(&dir).is_err() {
        return did;
    }

    let cur = crate::conf::conf_read();
    let vals = cur["values"].as_object().cloned().unwrap_or_default();
    let is = |k: &str| vals.get(k).and_then(Value::as_i64).unwrap_or(0) == 1;

    let mut want = serde_json::Map::new();
    for (k, v) in &vals {
        want.insert(k.clone(), v.clone());
    }

    // ① 우리가 노드에 말을 걸려면 이게 있어야 한다. 없으면 아무것도 못 읽는다.
    if !is("server") {
        want.insert("server".into(), json!(1));
        did.push("노드에 말을 걸 수 있게 열었습니다".to_string());
    }

    // ② 색인. **장부가 아직 없을 때만** 켠다.
    //
    //    장부가 있는 컴퓨터에서 이걸 켜면 우리 코드가 `-reindex` 를 붙여
    //    34GB 를 처음부터 다시 훑는다 — 몇 시간, 그동안 주문 확인이 멈춘다.
    //    말없이 그런 일을 벌이면 안 된다. 그때는 사람이 「한가한 시간」을
    //    골라서 하는 것이 맞고, 그 화면은 이미 있다.
    let st = crate::paths::datadir_status();
    let has_chain = st["has_chain"].as_bool().unwrap_or(false);
    if !has_chain {
        let mut turned = Vec::new();
        if !is("assetindex") {
            want.insert("assetindex".into(), json!(1));
            turned.push("자산");
        }
        if !is("addressindex") {
            want.insert("addressindex".into(), json!(1));
            turned.push("주소");
        }
        if !turned.is_empty() {
            // 처음부터 훑을 것이라 **다시 훑을 것이 없다.** 표시를 남겨
            // `-reindex` 가 안 붙게 한다 — 안 그러면 첫 화면부터
            // 「몇 시간 걸립니다」라는 겁주는 안내가 뜬다.
            let _ = std::fs::write(crate::paths::app_file("reindexed-assetindex"), "1");
            let _ = std::fs::write(crate::paths::app_file("reindexed-addressindex"), "1");
            did.push(format!(
                "{} 색인을 처음부터 켰습니다 — 지금은 공짜입니다. 나중에 켜면 몇 시간 걸립니다.",
                turned.join("·")
            ));
        }
    }

    // ③ 바깥 접속(UPnP). **줄이 아예 없고, 한 번도 안 물었을 때만** 켠다.
    //
    //    코어지갑은 설치하면 8767 이 열려 노드 현황 사이트에 바로 잡히는데
    //    우리 서버는 안 열려서 「반영이 안 된다」는 말이 나왔다. 사장이 직접 정한
    //    값(upnp=0 이든 1 이든 줄이 있으면)은 절대 안 바꾸고, 표시 파일을 남겨
    //    한 번만 한다 — 설정에서 껐다가 「기본값으로」 눌러도 다시 켜지 않는다.
    //    열리는 것은 TCP 8767(노드끼리 말하는 길) 하나뿐이고 지갑 열쇠·송금
    //    권한은 그 길로 나가지 않는다.
    let upnp_stamp = crate::paths::app_file("upnp-default-asked");
    if !upnp_stamp.exists() {
        let _ = std::fs::write(&upnp_stamp, "1");
        if !vals.contains_key("upnp") {
            want.insert("upnp".into(), json!(1));
            did.push(
                "바깥 접속 자동 열기(UPnP)를 켰습니다 — 노드 현황 사이트에 이 노드가 잡히게 합니다. 설정에서 끄실 수 있습니다"
                    .to_string(),
            );
        }
    }

    if did.is_empty() {
        return did;
    }
    if let Err(e) = crate::conf::conf_write(Value::Object(want)) {
        return vec![format!("설정을 갖추지 못했습니다: {e}")];
    }
    did
}

/// 컴퓨터를 켜면 이 프로그램도 같이 켜지게 한다. **처음 한 번만.**
///
/// ## 왜 기본으로 켜나
///
/// 대표님 말: "카카오톡도 텔레그램도 그냥 컴퓨터에 켜 놓고 쉽게 쓰잖아."
/// 그 프로그램들의 공통점은 **재부팅해도 돌아온다**는 것이다. 우리는 안
/// 돌아왔다. 계산대 컴퓨터는 정전 한 번이면 끝이고, 그날 밤 입금은
/// 아무도 확인하지 않는다. 켜 두라고 만든 프로그램이 켜져 있질 못했다.
///
/// ## 한 번만 하는 이유
///
/// 사장이 껐으면 그건 결정이다. 켤 때마다 다시 켜면 그건 우리가 사장을
/// 이기려 드는 것이고, 그런 프로그램은 지워진다. 표시를 남겨 한 번만 한다.
fn prep_autostart() -> Option<String> {
    // 켜져 있는데 적힌 앱이 사라졌으면(이름이 바뀐 옛 판) 지금 자리로 고친다. 끈 것은 되살리지 않는다.
    if crate::autostart::autostart_heal() {
        return Some("컴퓨터를 켤 때 같이 켜지는 설정이 옛 프로그램 이름을 가리키고 있어 바로잡았습니다".into());
    }
    let stamp = crate::paths::app_file("autostart-asked");
    if stamp.exists() || crate::autostart::autostart_get() {
        return None;
    }
    let _ = std::fs::write(&stamp, "1");
    match crate::autostart::autostart_set(true) {
        Ok(true) => Some(
            "컴퓨터를 켜면 이 프로그램도 같이 켜지게 했습니다 — 설정에서 끄실 수 있습니다"
                .into(),
        ),
        // 못 켰다고 시끄럽게 굴 일이 아니다. 조용히 넘어간다.
        _ => None,
    }
}

/// 바깥 연결도 켠다.
///
/// ## 🔴 왜 자동으로 켜나 — 안 켜면 가게가 **안에서만** 열린다
///
/// 대표님: "릴레이 바깥 연결이 자동으로 작동해야 하는 거 아닌가?"
///
/// 맞다. 표시등 넷이 다 초록이어도 이게 꺼져 있으면 **가게 밖에서는
/// 아무도 못 들어온다.** 손님이 QR 을 찍어도 안 열린다. 그런데 그 사실이
/// 화면 안쪽에만 적혀 있어서, 사장은 다 켜진 줄 알고 장사를 시작한다.
///
/// 켜는 데 드는 값이 없다 — 무료 터널이고, 여는 것은 **우리 손님 화면
/// 하나**뿐이다. 지갑도 노드 RPC 도 그 길로 안 나간다.
///
/// ⚠️ 준비물이 없으면 조용히 넘어간다. 받아 오는 것은 사람이 정한다 —
///    말없이 인터넷에서 프로그램을 내려받는 계산대는 만들지 않는다.
fn prep_tunnel() -> Option<String> {
    let st = crate::tunnel::tunnel_status();
    if st["running"].as_bool().unwrap_or(false) {
        return None;
    }
    if !st["installed"].as_bool().unwrap_or(false) {
        return Some("바깥 연결은 준비물이 아직 없습니다 — 「이 컴퓨터 → 바깥 연결」에서 받으실 수 있습니다".into());
    }
    match crate::tunnel::tunnel_start(crate::server::PORT) {
        Ok(v) => v["url"]
            .as_str()
            .map(|u| format!("바깥 연결을 켰습니다 — 손님이 가게 밖에서도 들어옵니다 ({u})")),
        Err(e) => Some(format!("바깥 연결을 켜지 못했습니다: {e}")),
    }
}

/// 채굴을 왜 지금 못 켜는가. **켤 수 있으면 그것도 적는다.**
///
/// 🔴 자동으로 켜지 않는다. 전기를 쓰는 일이고, 남의 컴퓨터에서 말없이
///    전기를 쓰기 시작하는 프로그램은 그 자체로 나쁜 프로그램이다.
///    할 수 있는 것은 **준비가 됐는지 대신 확인해 주는 것**까지다.
fn mining_why() -> Value {
    let p = crate::mining::miner_plan();
    let miner = p["miner"].as_str().unwrap_or("");
    if p["ready"] == true {
        return json!({ "ready": true, "why": "준비가 끝났어요. 「채굴 켜기」만 누르면 돼요.", "path": p["path"] });
    }
    if p["can_mine"] == true {
        return json!({ "ready": false, "why": format!("{miner} 을(를) 받아 다운로드 폴더에 두면 저절로 찾아요.") });
    }
    json!({ "ready": false, "why": p["gpu"]["why"] })
}

// ── 완전히 새 컴퓨터의 첫 노드 시작 ─────────────────────────────────────
//
// 🔴 12-11 — **새 컴퓨터에서 노드가 영영 안 켜졌다.**
//
//    0.4.9 는 완전히 새 컴퓨터(모드 안 고름·지갑 파일 없음·장부 없음)에서 노드 첫 시작을
//    「첫 질문(#hello)에 답할 때까지」 미뤘다(설계서 10절 ④ — 켜자마자 켜면 무작위 지갑이
//    먼저 생겨, 옛 지갑을 되살릴 사람이 그것을 옆에 둬야 한다). 그런데 10-06(04b79ab)에
//    첫 질문 팝업이 없어졌고, 기다림은 **모드만** 보고 있었다. 모드는 설정 깊은 곳에서만
//    고른다 — 처음 깐 사람은 노드도 지갑도 없는 화면에 머문다.
//
//    이제 기다림은 셋 중 하나로 끝난다(뜻은 그대로 — 버릴 지갑을 먼저 만들지 않는다):
//    ① 첫 화면의 「새 지갑 만들기」(사람이 정함 → `boot_first_go`)
//    ② 지갑 파일이 생김(복구 단어·백업 파일 되살리기, 또는 사람이 노드를 직접 켬)
//    ③ 모드를 고름(설정)

use std::sync::atomic::{AtomicBool, Ordering};

/// 첫 화면에서 「새 지갑 만들기」를 눌렀다(이번 실행 동안만 — 누르면 곧 지갑 파일이 생긴다).
static FIRST_GO: AtomicBool = AtomicBool::new(false);
/// `run` 이 시작됐다. 그 뒤로는 기다리는 것이 없다.
static RAN: AtomicBool = AtomicBool::new(false);

/// 노드 첫 시작을 아직 미뤄야 하나 — **이 판단은 여기 한 곳에만 있다**(순수 함수, 시험이 본다).
pub fn first_wait(chosen: bool, has_wallet: bool, has_chain: bool, go: bool) -> bool {
    !chosen && !has_wallet && !has_chain && !go
}

/// 지금 이 컴퓨터 값으로 [`first_wait`]. 켤 때 기다리는 줄(lib.rs)과 화면(`boot_first_state`)이 같이 쓴다.
pub fn first_wait_now() -> bool {
    first_wait(
        crate::mode::mode_get()["chosen"].as_bool().unwrap_or(false),
        crate::paths::has_wallet(&crate::paths::raven_dir()),
        crate::paths::datadir_status()["has_chain"].as_bool().unwrap_or(false),
        FIRST_GO.load(Ordering::Acquire),
    )
}

/// 화면이 묻는다: 첫 지갑 결정을 기다리는 중인가. 그때만 첫 화면에 「새 지갑 만들기」를 보인다.
#[tauri::command(async)]
pub fn boot_first_state() -> Value {
    json!({ "waiting": !RAN.load(Ordering::Acquire) && first_wait_now() })
}

/// 첫 화면 「새 지갑 만들기」. 기다림을 풀면 켤 때 할 일(`run`)이 노드를 켜고, 노드가 새 지갑을 만든다.
/// 되살리는 중이면 노드는 여전히 안 켜진다(`words_restore::node_start_hold`).
#[tauri::command(async)]
pub fn boot_first_go() -> Value {
    FIRST_GO.store(true, Ordering::Release);
    json!({ "ok": true })
}

/// 켤 때 할 일이 시작됐다고 적는다(lib.rs 가 `run` 바로 앞에서 부른다).
pub fn mark_ran() {
    RAN.store(true, Ordering::Release);
}

/// 앱이 뜨면 **한 번** 부른다.
///
/// 오래 걸릴 수 있으므로 창을 띄우는 길과 떨어뜨려 돌린다. 여기서 막히면
/// 첫 화면이 「응답하지 않습니다」가 된다.
pub async fn run() -> Value {
    let mut notes = prep_conf();
    if let Some(n) = prep_autostart() {
        notes.push(n);
    }

    // 파일창고 저장소부터. 이게 없으면 아래 `services_start` 가 띄워도
    // 곧바로 죽는다 — 그리고 죽은 줄 모르고 「켰습니다」라고 답한다.
    let mut ipfs_note: Option<String> = None;
    let parts = crate::mode::autostart_now(); // 0.4.8 — 「지갑」은 노드만 알아서 켠다(mode.rs)
    if parts.files && !ipfs_repo_ready() && crate::services::which("ipfs").is_some() {
        match ipfs_init() {
            Ok(()) => notes.push("IPFS 파일창고를 처음 준비했습니다".into()),
            Err(e) => ipfs_note = Some(format!("IPFS 파일창고를 준비하지 못했습니다: {e}")),
        }
    }

    let r = crate::services::start_parts(parts.files).await;

    // 손님 화면이 뜬 뒤에 바깥 길을 연다. 순서가 바뀌면 터널이 죽은
    // 포트를 가리킨다.
    if let Some(n) = parts.outside.then(prep_tunnel).flatten() {
        notes.push(n);
    }

    let (started, mut skipped) = match r {
        Ok(v) => (
            v["started"].as_array().cloned().unwrap_or_default(),
            v["skipped"].as_array().cloned().unwrap_or_default(),
        ),
        Err(e) => (vec![], vec![json!({ "what": "켜기", "why": e })]),
    };
    if let Some(n) = ipfs_note {
        skipped.push(json!({ "what": "IPFS", "why": n }));
    }

    json!({
        "notes": notes,
        "started": started,
        "skipped": skipped,
        "mining": tauri::async_runtime::spawn_blocking(|| { crate::mining::sweep_at_boot(); mining_why() }).await.unwrap_or(Value::Null),
    })
}

/// 화면이 「처음 준비에서 무슨 일이 있었나」를 물어볼 때 쓴다.
#[tauri::command]
pub async fn boot_report() -> Value {
    LAST.lock()
        .ok()
        .and_then(|g| g.clone())
        .unwrap_or_else(|| json!({ "pending": true }))
}

use std::sync::Mutex;
static LAST: Mutex<Option<Value>> = Mutex::new(None);

pub fn remember(v: Value) {
    if let Ok(mut g) = LAST.lock() {
        *g = Some(v);
    }
}

#[cfg(test)]
mod tests {
    /// 🔴 **채굴은 자동으로 켜지면 안 된다.** 남의 컴퓨터에서 말없이 전기를
    ///    쓰기 시작하는 것이라, 이건 취향이 아니라 선이다. 언젠가 「다
    ///    자동으로」를 밀어붙이다 여기까지 넘어갈 수 있어서 시험으로 박아 둔다.
    #[test]
    fn 채굴은_자동으로_켜지지_않는다() {
        let src = include_str!("boot.rs");
        let i = src.find("pub async fn run").expect("시작 함수가 있어야 한다");
        // 🔴 **시험 칸은 빼고 본다.** 안 그러면 이 시험이 자기가 찾는 글자를
        //    자기 안에 들고 있어서 늘 걸린다. 이 저장소에서 네 번째다.
        let end = src[i..].find("#[cfg(test)]").unwrap_or(src.len() - i);
        let body = &src[i..i + end];
        // 금지어도 조립해서 쓴다 — 위와 같은 이유다.
        let banned = format!("miner{}start", "_");
        assert!(
            !body.contains(&banned),
            "처음 켤 때 채굴을 시작하고 있다 — 전기는 사람이 정한다"
        );
    }

    /// 장부가 있는 컴퓨터에서 색인을 말없이 켜면 몇 시간짜리 재색인이 돈다.
    /// `has_chain` 을 보는 줄이 사라지면 그 사고가 난다.
    #[test]
    fn 장부가_있으면_색인을_건드리지_않는다() {
        let src = include_str!("boot.rs");
        let i = src.find("fn prep_conf").expect("설정 함수가 있어야 한다");
        let end = src[i..].find("\nfn mining_why").unwrap_or(src.len() - i);
        let body = &src[i..i + end];
        assert!(
            body.contains("has_chain") && body.contains("if !has_chain"),
            "장부가 있는지 안 보고 색인을 켜고 있다"
        );
    }

    /// 🔴 12-11 — 새 컴퓨터 첫 시작. 모드만 보던 기다림은 첫 질문 팝업이 사라진 뒤 영영 안 끝났다.
    #[test]
    fn 새_컴퓨터_기다림은_새_지갑_결정이나_지갑_파일로도_끝난다() {
        use super::first_wait;
        // 아무것도 없으면 기다린다 — 버릴 무작위 지갑을 먼저 만들지 않는다(설계서 10절 ④).
        assert!(first_wait(false, false, false, false));
        // 「새 지갑 만들기」를 누르면 끝난다(모드는 안 골라도).
        assert!(!first_wait(false, false, false, true));
        // 되살리기로 지갑 파일이 생기면 끝난다.
        assert!(!first_wait(false, true, false, false));
        // 장부가 있거나 모드를 골랐으면 처음부터 안 기다린다.
        assert!(!first_wait(false, false, true, false));
        assert!(!first_wait(true, false, false, false));
    }

    /// 켤 때 기다리는 줄이 다시 「모드만」 보게 되면 같은 사고가 난다.
    #[test]
    fn 켤_때_기다림은_한_판단만_본다() {
        let lib = include_str!("lib.rs");
        let i = lib.find("노드 첫 시작을 첫 질문 뒤로 미룬다").expect("기다리는 줄의 설명이 있어야 한다");
        let end = lib[i..].find("boot::run().await").expect("기다린 뒤 run 을 불러야 한다");
        let body = &lib[i..i + end];
        assert!(body.contains("boot::first_wait_now()"), "기다림이 첫 지갑 결정을 안 본다");
        let banned = format!("while !crate::mode::mode_get(){}", "[");
        assert!(!body.contains(&banned), "모드만 보고 기다리면 새 컴퓨터에서 노드가 영영 안 켜진다");
        assert!(lib.contains("boot::boot_first_state") && lib.contains("boot::boot_first_go"), "화면이 부를 명령이 등록돼 있지 않다");
    }

    /// 첫 화면에 결정 단추가 실제로 있고, 그 단추가 기다림을 푼다. 팝업(#hello)은 되살리지 않는다.
    #[test]
    fn 첫_화면에_새_지갑_만들기가_있다() {
        let html = include_str!("../../index.html");
        assert!(html.contains("id=\"v2-first-new\""), "첫 화면에 「새 지갑 만들기」가 없다");
        let ts = include_str!("../../src/first-wallet.ts");
        assert!(ts.contains("\"boot_first_go\"") && ts.contains("\"boot_first_state\""));
        assert!(!ts.contains("hello"), "첫 질문 팝업을 다시 열면 안 된다");
    }

    /// 바깥 접속(UPnP)은 처음 한 번만, 줄이 없을 때만 켠다. 사장이 정한 값을
    /// 이기려 들면 안 된다 — 표시 파일과 `contains_key` 둘 다 있어야 한다.
    #[test]
    fn 바깥_접속은_한_번만_그리고_사장이_정한_값은_지킨다() {
        let src = include_str!("boot.rs");
        let i = src.find("fn prep_conf").expect("설정 함수가 있어야 한다");
        let end = src[i..].find("\nfn mining_why").unwrap_or(src.len() - i);
        let body = &src[i..i + end];
        assert!(body.contains("upnp-default-asked"), "한 번만 한다는 표시 파일이 없다");
        assert!(body.contains(r#"!vals.contains_key("upnp")"#), "사장이 정한 upnp 값을 덮어쓴다");
    }
}
