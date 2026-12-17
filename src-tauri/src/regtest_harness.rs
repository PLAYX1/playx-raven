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
    crate::market_listing::market_publish_listing(offer_hex, title, summary, category, None).await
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
