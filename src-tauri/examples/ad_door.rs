//! regtest 전용: 「자고 있어도 팔기」 Nostr 문 한 바퀴(앱 함수 그대로). `scripts/regtest-auto-deliver.mjs` 가 부른다.
//!   PLAYX_RAVEN_HOME=<임시 앱 폴더> RV_HARNESS_RELAY=ws://127.0.0.1:<포트> cargo run --features regtest-harness --example ad_door -- tick|pub|link <desk> <phone>|gift <desk> <file>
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
            // 폰 연결(시험 열쇠) 만들기 / 폰 TS 가 만든 겉봉(파일) 하나 받기 — 12-06 상품 맡기기('pkey') 상호 운용
            "link" => {
                let a: Vec<String> = std::env::args().skip(2).collect();
                h::wl_link_phone(&a[0], &a[1], 3).map(|(id, desk)| serde_json::json!({ "linkId": id, "desk": desk }))
            }
            "gift" => {
                let a: Vec<String> = std::env::args().skip(2).collect();
                let gift: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&a[1]).unwrap_or_default()).unwrap_or_default();
                h::wl_process_gift(&a[0], &gift).map(|_| serde_json::json!({ "ok": true }))
            }
            // 12-06 보관 컴퓨터: 지정 글·꾸러미 올리기(판매 창구) / 보관 컴퓨터 한 바퀴(시험 보관 번호)
            "designate" => {
                let a: Vec<String> = std::env::args().skip(2).collect();
                let f: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&a[0]).unwrap_or_default()).unwrap_or_default();
                h::keeper_designate(f["files"].clone(), f["mine"].clone()).await
            }
            "keeper-tick" => {
                let a: Vec<String> = std::env::args().skip(2).collect();
                h::keeper_tick(&a[0]).await.map(|mut v| { v["served"] = serde_json::json!(h::keeper_served()); v })
            }
            _ => Err("tick|pub".into()),
        }
    });
    match out {
        Ok(v) => println!("{v}"),
        Err(e) => { println!("{}", serde_json::json!({ "error": e })); std::process::exit(1); }
    }
}
