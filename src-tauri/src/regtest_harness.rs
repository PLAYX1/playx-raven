//! regtest(가짜 사슬) 통합 시험 전용 입구 — `--features regtest-harness` 일 때만 들어간다.
//!
//! 출시 빌드에는 이 파일이 없다. 하는 일은 crate 안 함수를 **그대로** 부르는 얇은 껍데기뿐이고,
//! 동작을 바꾸는 것은 없다. 시험은 `tests/market_regtest.rs` 를 본다.
//!
//! 누구로 부르나(파는 쪽/사는 쪽)는 부르기 전에 `PLAYX_RAVEN_HOME` 을 바꿔 정한다 —
//! 그 폴더의 `raven-datadir.txt` 가 노드 폴더(쿠키·rpcport), `talkkey.json` 이 글 열쇠다.

use serde_json::Value;

pub async fn rpc(method: &str, params: Value) -> Result<Value, String> {
    crate::raven::call_rpc(method, params).await
}

pub async fn swap_make_lot(asset: String, amount: f64, passphrase: Option<String>) -> Result<Value, String> {
    crate::swap::swap_make_lot(asset, amount, passphrase).await
}
pub async fn swap_offer(asset: String, amount: f64, price: f64, passphrase: Option<String>) -> Result<Value, String> {
    crate::swap::swap_offer(asset, amount, price, passphrase).await
}
pub async fn swap_take(hex: String, broadcast: bool, passphrase: Option<String>) -> Result<Value, String> {
    crate::swap::swap_take(hex, broadcast, passphrase, None).await
}
pub async fn market_publish_listing(offer_hex: String, title: String, summary: String, category: String) -> Result<Value, String> {
    crate::market_listing::market_publish_listing(offer_hex, title, summary, category, None, None).await
}
pub async fn market_browse(category: Option<String>) -> Result<Value, String> {
    crate::market_listing::market_browse(category, None).await
}
pub async fn market_my_listings() -> Result<Value, String> {
    crate::market_listing::market_my_listings().await
}
pub async fn market_cancel_listing(d: String, passphrase: Option<String>) -> Result<Value, String> {
    crate::market_listing::market_cancel_listing(d, passphrase).await
}
pub async fn swap_take_listing(listing: Value, broadcast: bool, passphrase: Option<String>) -> Result<Value, String> {
    // 앱과 같은 길: 보내기 전에 미리 보고, 그 값(check)을 넘긴다.
    let expect = if broadcast {
        Some(crate::market_listing::swap_take_listing(listing.clone(), false, passphrase.clone(), None).await?["check"].clone())
    } else {
        None
    };
    crate::market_listing::swap_take_listing(listing, broadcast, passphrase, expect).await
}

/// 사는 쪽이 하는 확인 그대로(서명 → 모양 → 체인). 통과하면 Ok, 아니면 한국어 이유.
pub async fn check_event(ev: &Value) -> Result<(), String> {
    if !crate::relay::verify(ev) {
        return Err("글의 서명이 맞지 않습니다.".into());
    }
    let l = crate::market_listing::parse_listing(ev)?;
    crate::market_listing::chain_check_for_harness(&l).await.map(|_| ())
}

/// 릴레이에서 그 글쓴이의 장터 글(서명 확인된 것)을 읽는다.
pub async fn listing_events(pubkey: &str) -> Result<Vec<Value>, String> {
    let r = crate::nostrpub::nostr_query(vec![30402], vec![pubkey.to_string()], vec![]).await?;
    Ok(r["events"].as_array().cloned().unwrap_or_default().into_iter().filter(crate::relay::verify).collect())
}

/// 글 하나를 그 열쇠로 **다시 서명**한다(태그를 고친 위조 글 만들기 — 서명은 맞고 내용은 거짓).
pub fn resign(sk_hex: &str, ev: &Value) -> Result<Value, String> {
    let b = hex::decode(sk_hex).map_err(|e| e.to_string())?;
    let mut sk = [0u8; 32];
    sk.copy_from_slice(&b);
    crate::shopkey::sign_with(
        &sk,
        ev["kind"].as_i64().unwrap_or(0),
        ev["tags"].clone(),
        ev["content"].as_str().unwrap_or(""),
        ev["created_at"].as_i64().unwrap_or(0),
    )
}

pub fn pubkey_of(sk_hex: &str) -> Result<String, String> {
    let b = hex::decode(sk_hex).map_err(|e| e.to_string())?;
    let mut sk = [0u8; 32];
    sk.copy_from_slice(&b);
    crate::shopkey::pubkey_of(&sk)
}

/// 앱 안 릴레이(`relay::serve`)를 임의 포트에 띄운다. 돌려주는 값은 `ws://…/api/relay`.
pub async fn start_relay() -> String {
    let app = axum::Router::new().route(
        "/api/relay",
        axum::routing::get(|ws: axum::extract::ws::WebSocketUpgrade| async {
            ws.max_message_size(512 * 1024).max_frame_size(512 * 1024).on_upgrade(crate::relay::serve)
        }),
    );
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("relay bind");
    let addr = l.local_addr().expect("relay addr");
    tokio::spawn(async move {
        let _ = axum::serve(l, app).await;
    });
    format!("ws://{addr}/api/relay")
}

// ── 0.9.18 폰에서 판매: 폰은 시험 열쇠로 흉내(서명만), 데스크탑 쪽은 앱 함수 그대로 ──────────────
pub fn wl_link_phone(desk_sk: &str, phone_sk: &str, daily: u32) -> Result<(String, String), String> {
    crate::wallet_link::harness::link_phone(desk_sk, phone_sk, daily)
}
pub fn wl_phone_sign(phone_sk: &str, tag: &str, body: Value) -> Result<Value, String> {
    crate::wallet_link::harness::phone_sign(phone_sk, tag, body)
}
pub fn wl_deliver(desk_sk: &str, phone_sk: &str, t: &str, s: &Value) -> Result<(), String> {
    crate::wallet_link::harness::deliver_from_phone(desk_sk, phone_sk, t, s)
}
pub async fn wl_tick(desk_sk: &str) -> Result<Value, String> {
    crate::wallet_link::harness::tick(desk_sk).await
}
pub async fn wl_continue(desk_sk: &str, id: &str, pass: &str) -> Result<(), String> {
    crate::wallet_link::harness::continue_sell(desk_sk, id, pass).await
}
pub fn wl_job(id: &str) -> Result<Value, String> {
    crate::wallet_link::harness::job(id)
}
pub fn wl_verify(tag: &str, s: &Value, key: &str) -> bool {
    crate::wallet_link::harness::verify(tag, s, key)
}
pub fn wl_recheck_now(id: &str) -> Result<(), String> {
    crate::wallet_link::harness::recheck_now(id)
}

// ── 12-02 경매·열린 장터 regtest: 앱 명령 그대로(화면이 core 로 만드는 몸통은 시험이 대신 만든다) ──────────────
pub async fn auction_open(pass: &str) -> Result<Value, String> {
    crate::auction_desk::auction_open(pass.to_string()).await
}
pub async fn auction_list() -> Result<String, String> {
    crate::auction_desk::auction_list().await
}
pub async fn auction_publish(event: String) -> Result<String, String> {
    crate::auction_desk::auction_publish(event).await
}
pub async fn auction_sign(pass: &str, body: Value, created_at: u64) -> Result<String, String> {
    crate::auction_desk::auction_sign(pass.to_string(), body, created_at).await
}
pub async fn auction_offer(pass: &str, terms: Value) -> Result<String, String> {
    crate::auction_desk::auction_offer(pass.to_string(), terms).await
}
pub async fn auction_pay(pass: &str, offer: String, terms: Value) -> Result<Value, String> {
    crate::auction_desk::auction_pay(pass.to_string(), offer, terms).await
}
pub async fn auction_lot(pass: &str, asset: &str, amount_units: u64, from: Option<Value>, keep: Value) -> Result<Value, String> {
    crate::auction_desk::auction_lot(pass.to_string(), asset.to_string(), amount_units, from, keep).await
}
pub async fn auction_fund(pass: &str, sats: u64, keep: Value) -> Result<Value, String> {
    crate::auction_desk::auction_fund(pass.to_string(), sats, keep).await
}
pub async fn auction_hold(now: Value) -> Result<Value, String> {
    crate::auction_desk::auction_hold(now).await
}
/// 경매 수수료가 가는 잠금 글자(메인넷 PLATFORM_ADDRESS 의 hash160 — regtest 에서도 같은 글자).
pub fn auction_fee_script() -> Vec<u8> {
    crate::auction_desk::p2pkh(crate::auction_desk::PLATFORM_ADDRESS).expect("platform script")
}
pub async fn market_purchase_prepare(asset: &str, seller: &str, seller_atoms: u64, fee_address: Option<&str>, fee_atoms: u64, memo_script: &str) -> Result<Value, String> {
    crate::market::market_purchase_prepare(asset.into(), seller.into(), seller_atoms.to_string(), fee_address.map(str::to_string), fee_atoms.to_string(), memo_script.into()).await
}
pub async fn market_purchase_send(id: &str, pass: Option<&str>) -> Result<Value, String> {
    crate::market::market_purchase_send(id.into(), pass.map(str::to_string)).await
}
/// 같은 hash160 의 다른 사슬 글자(메인넷 R… ↔ regtest). 시험이 노드에 물을 때만 쓴다.
pub fn readdress(a: &str, version: u8) -> String {
    let raw = crate::electrum::base58check(a).expect("주소 글자");
    crate::words::base58check(version, &raw[1..])
}

// ── 12-06 자고 있어도 팔기 Nostr 문: 앱 함수 그대로(RV_HARNESS_RELAY 한 곳에만 읽고 올린다) ──────────────
pub async fn ad_door_tick() -> Result<Value, String> {
    crate::auto_deliver_door::tick().await
}
pub fn ad_door_pub() -> Result<String, String> {
    let sk = crate::arcade_listing::nostr_key()?;
    crate::wallet_link::pubkey_of(&sk)
}
pub fn wl_process_gift(desk_sk: &str, gift: &Value) -> Result<(), String> {
    crate::wallet_link::harness::process_gift(desk_sk, gift)
}

/// 12-06 보관 컴퓨터 한 바퀴(시험 보관 번호 · IPFS 붙잡기 없음 · 공개 릴레이 대신 RV_HARNESS_RELAY).
pub async fn keeper_tick(keeper_sk_hex: &str) -> Result<serde_json::Value, String> {
    let b = hex::decode(keeper_sk_hex).map_err(|_| "sk")?;
    let mut sk = [0u8; 32]; sk.copy_from_slice(&b);
    crate::keepers::tick_with(&sk, false).await
}
/// 12-06 판매 창구: 폰이 보낸 지정으로 지정 글·꾸러미 올리기.
pub async fn keeper_designate(files: serde_json::Value, mine: serde_json::Value) -> Result<serde_json::Value, String> {
    crate::keepers::keeper_designation_publish(files.as_array().cloned().unwrap_or_default(), mine.as_array().cloned().unwrap_or_default()).await
}
pub fn keeper_served() -> Vec<String> { crate::arcade_gw::served_files() }

// ── 12-17 장터 상품 팔고 사기: 화면 코드(실제 TS)를 node 로 돌리고, 그 invoke 를 앱 명령 그대로에 잇는 다리 ──────────────
// 부르는 쪽(파는 사람/사는 사람)마다 앱 자료 폴더가 다르다. 한 번에 하나씩만 돈다(PLAYX_RAVEN_HOME 을 바꾸므로).
// 여기서 앱과 다른 것 셋: ① 가게 서명 확인 창은 늘 「확인」 ② 높이는 이용료 일정이 시작된 뒤로 옮김 ③ regtest 주소 글자 ↔ 문서의 메인넷 글자(같은 hash160).
async fn product_cmd(cmd: &str, a: &Value) -> Result<Value, String> {
    let s = |k: &str| a[k].as_str().unwrap_or("").to_string();
    let main = |x: &str| crate::electrum::base58check(x).map(|raw| crate::words::base58check(0x3c, &raw[1..])).unwrap_or_else(|_| x.to_string());
    match cmd {
        "store_key_info" => crate::storesign::store_key_info().await,
        "store_sign_doc" => {
            let (mut w, mut p) = crate::identity::words_async().await.map_err(crate::identity::SeedFailure::public_error)?;
            let me = crate::product_announce::my_author();
            let r = crate::storesign::sign_doc_flow_as(false, &s("kind"), &a["body"], a["announce"].as_str(), me.as_deref(), |_| true, || Ok((w.clone(), p.clone())));
            crate::words::wipe(&mut w); crate::words::wipe(&mut p);
            r
        }
        "work_pay_address" => { let mut r = crate::song_payto::work_pay_address(s("kind"), s("key")).await?; r["address"] = main(r["address"].as_str().unwrap_or("")).into(); Ok(r) }
        "market_chain_tip" => { let h = call_height().await?; Ok(serde_json::json!({ "height": h + 10_000_000, "synced": true })) }
        "song_sell_door" => crate::song_sell::song_sell_door().map(Value::from),
        "song_sell_register" => crate::song_sell::song_sell_register(s("productId"), s("doc")),
        "song_sell_publish" => crate::song_sell::song_sell_publish(a["doc"].clone()).await,
        "song_sell_readback" => crate::song_sell::song_sell_readback(s("hash")).await,
        "product_announce_me" => Ok(crate::product_announce::product_announce_me()),
        "product_announce_products" => Ok(crate::product_announce::product_announce_products()),
        "product_announce_publish" => crate::product_announce::product_announce_publish(a["tags"].clone(), a["after"].as_i64()).await,
        "product_announce_list" => crate::product_announce::product_announce_list().await,
        "product_announce_doc" => crate::product_announce::product_announce_doc(s("productId")).await,
        "product_public_file" => crate::product_buy::product_public_file(s("productId"), s("what"), a["index"].as_u64().map(|n| n as usize)).await,
        "auto_deliver_state" => crate::auto_deliver::auto_deliver_state(),
        "auto_deliver_set" => crate::auto_deliver::auto_deliver_set(a["on"] == true).map(Value::from),
        "auto_deliver_store" => crate::auto_deliver::auto_deliver_store(s("queue")).map(|_| Value::Null),
        "auto_deliver_inbox_drop" => crate::auto_deliver::auto_deliver_inbox_drop(serde_json::from_value(a["ids"].clone()).unwrap_or_default()).map(Value::from),
        "auto_deliver_note" => crate::auto_deliver::auto_deliver_note(a["line"].clone()).map(|_| Value::Null),
        "lock_tx_info" => { let mut t = crate::lockkey::lock_tx_info(s("txid")).await?; if t.is_null() { return Ok(t); } let l: Vec<Value> = t["inputAddresses"].as_array().into_iter().flatten().filter_map(|x| x.as_str()).map(|x| main(x).into()).collect(); t["inputAddresses"] = l.into(); Ok(t) }
        "lock_secret_get" => crate::lockkey::lock_secret_get(s("name")),
        "lock_secret_put" => crate::lockkey::lock_secret_put(s("name"), s("hex")),
        "product_buy_prepare" => crate::product_buy::product_buy_prepare(s("productId"), a["order"].clone()).await,
        "product_buy_cancel" => { crate::product_buy::product_buy_cancel(); Ok(Value::Null) }
        "product_buy_sign" => crate::product_buy::product_buy_sign(s("id"), s("totalAtoms"), s("lockPub"), a["at"].as_i64().unwrap_or(0), a["passphrase"].as_str().map(str::to_string)).await,
        "product_buy_send" => crate::product_buy::product_buy_send(s("orderHash")).await,
        "product_buy_resend" => crate::product_buy::product_buy_resend(s("orderHash")).await,
        "product_buy_ledger" => crate::product_buy::product_buy_ledger().await,
        "product_buy_confirmations" => crate::product_buy::product_buy_confirmations(s("txid")).await.map(Value::from),
        "product_buy_kept_doc" => crate::product_buy::product_buy_kept_doc(s("productId")),
        "product_buy_done" => crate::product_buy::product_buy_done(s("orderHash")).await.map(|_| Value::Null),
        "product_orders_read" => crate::product_buy::product_orders_read().map(|t| t.map_or(Value::Null, Value::from)),
        "product_order_put" => crate::product_buy::product_order_put(a["order"].clone(), a["create"] == true).await.map(|_| Value::Null),
        "product_order_drop" => crate::product_buy::product_order_drop(s("id"), a["txid"].as_str().map(str::to_string), a["signed"].as_str().map(str::to_string)).await.map(|_| Value::Null),
        "product_order_sign" => crate::product_buy::product_order_sign(s("id"), s("by"), a["signed"].clone()).await.map(|_| Value::Null),
        "product_order_claim" => crate::product_buy::product_order_claim(a["order"].clone()).await.map(Value::from),
        "product_file_held" => crate::product_buy::product_file_held(s("productId"), a["offset"].as_u64().unwrap_or(0), a["length"].as_u64().unwrap_or(0)).map(Value::from),
        "product_key_probe" => Ok(crate::product_buy::product_key_probe().into()),
        "product_door_query" => crate::product_buy::product_door_query(a["filter"].clone()).await,
        "product_door_publish" => crate::product_buy::product_door_publish(a["event"].clone()).await.map(Value::from),
        "product_file_keep" => crate::product_buy::product_file_keep(s("productId")).await.map(|_| Value::Null),
        "product_file_probe" => crate::product_buy::product_file_probe(s("productId"), s("url"), a["start"].as_u64(), a["end"].as_u64()).await,
        "product_file_get" => crate::product_buy::product_file_get(s("orderHash")).await,
        "product_file_read" => crate::product_buy::product_file_read(s("orderHash"), a["offset"].as_u64().unwrap_or(0), a["length"].as_u64().unwrap_or(0)).map(Value::from),
        "harness_door_tick" => crate::auto_deliver_door::tick().await,
        "harness_rpc" => crate::raven::call_rpc(a["method"].as_str().unwrap_or(""), a["params"].clone()).await,
        // 게임 결제와 상품 구매가 같은 동전을 두고 겨룰 때(시험): 앱이 쓰는 준비·보내기 함수 그대로.
        "harness_arcade_quote" => crate::arcade_money::quote(&serde_json::from_value(a["bill"].clone()).map_err(|e| e.to_string())?).await,
        "harness_arcade_pay" => crate::arcade_money::pay(&s("token"), None).await,
        "harness_restart" => { crate::product_buy::forget_memory(); Ok(Value::Null) }
        _ => Err(format!("다리에 없는 명령 {cmd}")),
    }
}
async fn call_height() -> Result<i64, String> { crate::raven::call_rpc("getblockcount", serde_json::json!([])).await?.as_i64().ok_or_else(|| "height".into()) }

/// POST /<actor> {cmd, args} → {ok} | {err}. homes[actor] = 그 사람의 앱 자료 폴더. 돌려주는 값은 `http://127.0.0.1:…`.
pub async fn start_bridge(homes: Vec<(String, std::path::PathBuf)>) -> String {
    static ONE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let homes = std::sync::Arc::new(homes);
    let app = axum::Router::new().route("/{actor}", axum::routing::post(move |axum::extract::Path(actor): axum::extract::Path<String>, axum::Json(b): axum::Json<Value>| {
        let homes = homes.clone();
        async move {
            let _g = ONE.lock().await;
            let Some((_, home)) = homes.iter().find(|(n, _)| *n == actor) else { return axum::Json(serde_json::json!({ "err": "누구" })) };
            std::env::set_var("PLAYX_RAVEN_HOME", home);
            axum::Json(match product_cmd(b["cmd"].as_str().unwrap_or(""), &b["args"]).await { Ok(v) => serde_json::json!({ "ok": v }), Err(e) => serde_json::json!({ "err": e }) })
        }
    })).layer(axum::extract::DefaultBodyLimit::max(64 * 1024 * 1024));
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("bridge bind");
    let addr = l.local_addr().expect("bridge addr");
    tokio::spawn(async move { let _ = axum::serve(l, app).await; });
    format!("http://{addr}")
}

/// 공개 릴레이 흉내(서명이 맞는 글은 종류를 안 가리고 받는다 — 앱 안 릴레이는 남의 겉봉 1059 를 받지 않아 창구 요청을 못 나른다). 메모리만.
pub async fn start_public_relay() -> String {
    use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
    static ALL: std::sync::Mutex<Vec<Value>> = std::sync::Mutex::new(vec![]);
    fn hit(f: &Value, e: &Value) -> bool {
        let has = |l: &Value, v: &Value| l.as_array().is_some_and(|l| l.contains(v));
        f.as_object().is_some_and(|f| f.iter().all(|(k, v)| match k.as_str() {
            "kinds" => has(v, &e["kind"]), "authors" => has(v, &e["pubkey"]), "ids" => has(v, &e["id"]),
            "since" => e["created_at"].as_i64() >= v.as_i64(), "until" => e["created_at"].as_i64() <= v.as_i64(), "limit" => true,
            t if t.starts_with('#') => e["tags"].as_array().is_some_and(|l| l.iter().any(|x| x[0] == t[1..] && has(v, &x[1]))),
            _ => false,
        }))
    }
    async fn serve(mut ws: WebSocket) {
        while let Some(Ok(m)) = ws.recv().await {
            let Message::Text(t) = m else { continue };
            let Ok(v) = serde_json::from_str::<Value>(&t) else { continue };
            let mut out = vec![];
            match v[0].as_str() {
                Some("EVENT") => {
                    let ok = crate::relay::verify(&v[1]);
                    if ok { let mut l = ALL.lock().unwrap(); if !l.iter().any(|e| e["id"] == v[1]["id"]) { l.push(v[1].clone()); } }
                    out.push(serde_json::json!(["OK", v[1]["id"], ok, ""]));
                }
                Some("REQ") => {
                    let mut l: Vec<Value> = { let l = ALL.lock().unwrap(); l.iter().filter(|e| v.as_array().is_some_and(|a| a[2..].iter().any(|f| hit(f, e)))).cloned().collect() };
                    l.sort_by_key(|e| -e["created_at"].as_i64().unwrap_or(0));
                    out.extend(l.into_iter().map(|e| serde_json::json!(["EVENT", v[1], e])));
                    out.push(serde_json::json!(["EOSE", v[1]]));
                }
                _ => {}
            }
            for o in out { if ws.send(Message::Text(o.to_string().into())).await.is_err() { return; } }
        }
    }
    let app = axum::Router::new().route("/", axum::routing::get(|ws: WebSocketUpgrade| async { ws.on_upgrade(serve) }));
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("relay bind");
    let addr = l.local_addr().expect("relay addr");
    tokio::spawn(async move { let _ = axum::serve(l, app).await; });
    format!("ws://{addr}/")
}

// ── 12-17 오락실 돈: 문서 서명 확인은 단위 시험이 하고, 여기서는 앱이 쓰는 준비·보내기 함수를 그대로 부른다 ──
pub use crate::arcade_money::Bill as ArcadeBill;
pub async fn arcade_quote(b: &ArcadeBill) -> Result<Value, String> { crate::arcade_money::quote(b).await }
pub async fn arcade_pay(token: &str, passphrase: Option<String>) -> Result<Value, String> { crate::arcade_money::pay(token, passphrase).await }
pub fn arcade_give(b: &ArcadeBill, txid: &str) -> Result<String, String> { crate::arcade_money::give(&crate::arcade_money::dir(), &b.key, txid) }
pub fn arcade_sent(b: &ArcadeBill, txid: &str) -> Result<(), String> { crate::arcade_money::sent(&crate::arcade_money::dir(), &b.key, txid) }
pub fn arcade_ack(b: &ArcadeBill, txid: &str) -> Result<(), String> { crate::arcade_money::ack(&crate::arcade_money::dir(), &b.key, txid, "got") }
pub async fn arcade_set_aside(b: &ArcadeBill) -> Result<(), String> { crate::arcade_money::set_aside(b).await }
pub async fn arcade_owned(key: &str, items: &[&str]) -> Value { crate::arcade_money::owned(key, &items.iter().map(|s| s.to_string()).collect::<Vec<_>>()).await }
pub fn arcade_lane(b: &ArcadeBill) -> String { b.lane() }
pub fn app_lock_cycle() { crate::app_lock::lock_cycle_for_harness() }
pub async fn pay_qr_check(pay_to: &str, price: u64, pay_ref: &str, asset: &str) -> Result<Value, String> { crate::pay_qr::pay_qr_rvn_check(pay_to.into(), price.to_string(), pay_ref.into(), Some(asset.into())).await }
pub async fn pay_qr(pay_to: &str, price: u64, pay_ref: &str, asset: &str) -> Result<Value, String> { crate::pay_qr::pay_qr_rvn(pay_to.into(), price.to_string(), pay_ref.into(), Some(asset.into()), None).await }

// ── 12-28 가게 판매 모의 시험(tests/shop_sale_regtest.rs) ──
pub struct Shop { st: crate::server::ServerState, pub url: String }
impl Shop {
    pub async fn open(shop: Value) -> Self { let (st, url) = crate::server::harness_shop(shop).await; Self { st, url } }
    /// 1분마다 도는 결제 확인 한 번.
    pub async fn sweep(&self, deep: bool) { crate::server::harness_sweep(&self.st, deep).await }
    pub async fn accept(&self, order: &str) -> Result<(), String> { crate::server::accept_money(&self.st, order.into()).await }
    pub fn expire(&self, order: &str) { crate::server::harness_expire(&self.st, order) }
    /// 8분이 지나 잡아 둔 수량이 풀린 것처럼.
    pub fn drop_hold(&self, order: &str) { crate::stock::release(order) }
    pub fn desk(&self) -> Result<Value, String> { crate::order_desk::desk_for(&self.st) }
    /// 01-02 가게 대화 한 바퀴(`shop_chat.rs`).
    pub async fn chat_round(&self) { crate::shop_chat::round(&self.st, true).await }
}
/// 시험 가게를 지도에 올린 것처럼 — (가게 대화 공개키, 가게 번호 `주소/이름`). 열쇠는 이 시험 폴더에서 새로 만든다.
pub fn chat_shop(slug: &str) -> Result<(String, String), String> {
    crate::shopkey::secret_for_derivation()?;
    std::fs::write(crate::paths::app_file("map.json"), serde_json::json!({ "registered": true, "slug": slug, "name": "모의 가게", "area": "우리 동네", "category": "food" }).to_string()).map_err(|e| e.to_string())?;
    Ok((crate::shopkey::pubkey_on_disk().ok_or("열쇠 없음")?, crate::map::own_shop_id().ok_or("가게 번호 없음")?))
}
pub fn chat_item_id(name: &str) -> String { crate::groupbuy_pub::item_id(name) }
pub async fn chat_read(who: &str) -> Result<Value, String> { crate::talk_dm::shop_dm_read(who.into(), Some(true)).await }
pub async fn chat_send_item(who: &str, item: &str) -> Result<Value, String> { crate::shop_chat::shop_chat_send_item(who.into(), item.into()).await }
pub async fn chat_say(who: &str, text: &str) -> Result<Value, String> { crate::talk_dm::shop_dm_send(who.into(), text.into()).await }
pub fn desk_ship(order: &str, carrier: &str, number: &str, now: i64) -> Result<Value, String> { crate::order_desk::od_ship(order.into(), carrier.into(), number.into(), now) }
pub fn desk_answer(id: i64, text: &str, now: i64) -> Result<(), String> { crate::order_desk::od_answer(id, text.into(), now) }
pub fn group_view(today: i64, now: i64) -> Result<Value, String> { crate::groupbuy::gb_overview(today, now) }
pub fn group_refunded(order: &str, item: &str) -> Result<bool, String> { crate::groupbuy::gb_refund_mark(order.into(), item.into()) }
pub async fn refund(order: &str, to: &str, amount: f64, pass: Option<&str>) -> Result<Value, String> { crate::refund::refund(to.into(), amount, "모의 환불".into(), pass.map(str::to_string), Some(order.into())).await }
pub async fn staff_pay(order: &str, to: &str, amount: f64) -> Result<Value, String> { crate::refund::staff_pay(order, to, amount).await }
pub async fn look_at_stuck() { crate::devfee::look_at_stuck().await }
pub fn save_shop(shop: Value) -> Result<(), String> { crate::shop::shop_save(shop) }
pub fn ledger_all(from: i64, to: i64) -> Value { crate::ledger::ledger_range(from, to, 0, None) }
pub fn ledger_sheet(from: i64, to: i64) -> String { crate::ledger::ledger_csv(from, to, 540) }
pub async fn refund_payer(order: &str) -> Result<Value, String> { crate::refund::refund_payer(order.into()).await }
pub fn fee_owed() -> Value { crate::devfee::fee_owed() }
pub async fn fee_pay(pass: Option<&str>) -> Result<Value, String> { crate::devfee::fee_pay(pass.map(str::to_string)).await }
