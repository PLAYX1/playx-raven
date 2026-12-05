//! regtest 전용: 「자고 있어도 팔기」 Nostr 문 한 바퀴(앱 함수 그대로). `scripts/regtest-auto-deliver.mjs` 가 부른다.
//!   PLAYX_RAVEN_HOME=<임시 앱 폴더> RV_HARNESS_RELAY=ws://127.0.0.1:<포트> cargo run --features regtest-harness --example ad_door -- tick|pub
//! 🔴 regtest-harness 기능이 켜진 빌드에만 있다(출시 빌드에는 없다). 공개 릴레이에 닿지 않는다(RV_HARNESS_RELAY 한 곳만).
use playx_raven_lib::regtest_harness as h;

fn main() {
    let cmd = std::env::args().nth(1).unwrap_or_default();
    if std::env::var("RV_HARNESS_RELAY").map(|v| v.is_empty()).unwrap_or(true) || std::env::var("PLAYX_RAVEN_HOME").map(|v| v.is_empty()).unwrap_or(true) {
        eprintln!("RV_HARNESS_RELAY 와 PLAYX_RAVEN_HOME 이 필요하다.");
        std::process::exit(2);
    }
    let rt = tokio::runtime::Builder::new_multi_thread().enable_all().build().expect("rt");
    let out = rt.block_on(async {
        match cmd.as_str() {
            "pub" => h::ad_door_pub().map(|p| serde_json::json!({ "pub": p })),
            "tick" => h::ad_door_tick().await,
            _ => Err("tick|pub".into()),
        }
    });
    match out {
        Ok(v) => println!("{v}"),
        Err(e) => { println!("{}", serde_json::json!({ "error": e })); std::process::exit(1); }
    }
}
