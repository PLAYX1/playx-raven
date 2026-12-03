//! 12-02 경매·되팔기·열린 장터 결제 — **regtest(가짜 사슬) 실거래 시험.** 메인넷·실제 RVN·운영 경매 서버 없음.
//!
//! ## 돌리는 법
//!
//! ```text
//! cd src-tauri
//! cargo test --features regtest-harness --test auction_regtest -- --ignored --nocapture
//! # 경매 서버 폴더(rv-auction handler.ts·memory-store.ts)와 regtest 서버 파일:
//! #   RV_AUCTION_FN=~/wt-rv-rel-1201/release-site/supabase/rv-auction
//! #   (deno 서버는 scripts/regtest/rv-auction-server.ts — RV_AUCTION_REGTEST_SERVER 로 바꿀 수 있다)
//! ```
//!
//! ## 무엇을 띄우나
//!
//! - ravend 세 대(판매자 A·입찰자 B·입찰자 C) — 12단어(BIP44) 암호화 지갑 — A 는 공개 시험 벡터, B·C 는 노드가 새로 만든 단어. 127.0.0.1 끼리만.
//! - 경매 창구: 운영 rv-auction 과 **같은 handler.ts + memory-store.ts** 를 deno 로 로컬에 띄우고,
//!   공개 장부(Lookup)만 A 노드 RPC(gettxout·getaddressutxos)로 바꾼다. 시계는 `/__advance` 로만 민다.
//! - 앱은 `RV_HARNESS_NET=regtest` 일 때만 regtest 주소 글자·m/44'/1' 길·로컬 창구를 쓴다(기능 꺼진 출시 빌드엔 길 없음).
//!
//! ## 확인하는 것
//!
//! 1. 묶음 담기(3개) → 등록 → B·C 가 RVN 담기 → 입찰 → 마감 → C 에게 낙찰 제안
//! 2. C 가 기한 안에 안 냄 → 24시간 뒤 새 묶음으로 B 에게 넘김(차점자) → C 의 옛 제안은 결제 불가(회수)
//! 3. 창 닫기 뒤 재개: 서버 목록만 다시 읽어 B 의 결제 조건을 되살려 결제 → 자산 3개·판매 대금·이용료 1% 출력 확인 → 정산 글
//! 4. 받은 자산 되팔기: B 가 받은 3개 중 2개로 새 경매 등록 → 입찰 없이 내리기
//! 5. 제안 회수: 등록 → C 입찰 → 낙찰 제안 → 취소 글만으로는 거절 → 묶음 회수(새 자리) → 거래 번호 붙인 취소 접수 → C 결제 불가
//! 6. 열린 장터 사기: 결제 준비(안 보냄) → 보내기 → 판매자·수수료·메모 출력 확인

use playx_raven_lib::regtest_harness as h;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

const ASSET: &str = "RVAUCTIONTEST";
const PASS: &str = "synthetic-regtest-only-pass";
/// BIP39 공개 시험 벡터(돈 없음 · 시험 전용). 입찰자 둘은 노드가 새 12단어를 만든다.
const WORDS_A: &str = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const COIN: u64 = 100_000_000;
const NET_FEE: u64 = 2_000_000;

fn bin() -> PathBuf {
    std::env::var("RV_REGTEST_BIN").map(PathBuf::from).unwrap_or_else(|_| PathBuf::from("/Applications/Raven-Qt.app/Contents/MacOS"))
}

struct Node {
    dir: PathBuf,
    home: PathBuf,
    rpc: u16,
    p2p: u16,
    connect: Option<u16>,
    /// None = 노드가 새 12단어를 만든다(-bip44=1).
    words: Option<&'static str>,
    index: bool,
}
impl Node {
    fn args(&self) -> Vec<String> {
        vec!["-regtest".into(), format!("-datadir={}", self.dir.display()), format!("-rpcport={}", self.rpc)]
    }
    fn start(&self) {
        let mut a = self.args();
        a.extend(["-server", "-listen=1", "-bind=127.0.0.1", "-dnsseed=0", "-discover=0", "-upnp=0", "-fallbackfee=0.01", "-printtoconsole=0", "-daemon", "-bip44=1"].iter().map(|s| s.to_string()));
        if let Some(w) = self.words {
            a.push(format!("-mnemonic={w}"));
        }
        if self.index {
            a.extend(["-addressindex=1", "-assetindex=1", "-txindex=1"].iter().map(|s| s.to_string()));
        }
        a.push(format!("-port={}", self.p2p));
        a.push(match self.connect {
            Some(p) => format!("-connect=127.0.0.1:{p}"),
            None => "-connect=0".into(),
        });
        let st = Command::new(bin().join("ravend")).args(&a).status().expect("ravend 실행");
        assert!(st.success(), "ravend 가 뜨지 않음");
        let t = Instant::now();
        while self.try_cli(&["getblockcount"]).is_err() {
            assert!(t.elapsed() < Duration::from_secs(90), "ravend RPC 가 90초 안에 안 열림");
            std::thread::sleep(Duration::from_millis(300));
        }
        let net = self.dir.join("regtest");
        std::fs::write(net.join("raven.conf"), format!("rpcport={}\n", self.rpc)).unwrap();
        std::fs::create_dir_all(&self.home).unwrap();
        std::fs::write(self.home.join("raven-datadir.txt"), net.display().to_string()).unwrap();
    }
    fn try_cli(&self, args: &[&str]) -> Result<Value, String> {
        let mut a = self.args();
        a.extend(args.iter().map(|s| s.to_string()));
        let out = Command::new(bin().join("raven-cli")).args(&a).output().map_err(|e| e.to_string())?;
        if !out.status.success() {
            return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
        }
        let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if s.is_empty() {
            return Ok(Value::Null);
        }
        Ok(serde_json::from_str(&s).unwrap_or(Value::String(s)))
    }
    fn cli(&self, args: &[&str]) -> Value {
        self.try_cli(args).unwrap_or_else(|e| panic!("raven-cli {args:?} 실패: {e}"))
    }
    fn stop(&self) {
        let _ = self.try_cli(&["stop"]);
        let t = Instant::now();
        while self.try_cli(&["getblockcount"]).is_ok() && t.elapsed() < Duration::from_secs(60) {
            std::thread::sleep(Duration::from_millis(300));
        }
        std::thread::sleep(Duration::from_millis(1500));
    }
    /// 고정 12단어 지갑을 암호화하고 다시 켠다(앱의 「지갑 암호로 다시 인증」 길이 그대로 돌게).
    fn encrypt(&self) {
        let _ = self.try_cli(&["encryptwallet", PASS]);
        self.stop();
        self.start();
        assert_eq!(self.cli(&["getwalletinfo"])["unlocked_until"], 0, "잠겨 있어야 한다");
    }
}

struct Net {
    nodes: Vec<Node>,
    root: PathBuf,
    miner: String,
    server: Option<Child>,
}
impl Drop for Net {
    fn drop(&mut self) {
        if let Some(mut s) = self.server.take() {
            let _ = s.kill();
        }
        for n in self.nodes.iter().rev() {
            n.stop();
        }
        if std::env::var("RV_REGTEST_KEEP").is_err() {
            let _ = std::fs::remove_dir_all(&self.root);
        } else {
            eprintln!("자료 남김: {}", self.root.display());
        }
    }
}
impl Net {
    fn a(&self) -> &Node { &self.nodes[0] }
    fn b(&self) -> &Node { &self.nodes[1] }
    fn c(&self) -> &Node { &self.nodes[2] }
    fn sync(&self) {
        let t = Instant::now();
        loop {
            let best: Vec<Value> = self.nodes.iter().map(|n| n.cli(&["getbestblockhash"])).collect();
            if best.iter().all(|b| *b == best[0]) {
                return;
            }
            assert!(t.elapsed() < Duration::from_secs(90), "노드가 안 맞춰짐");
            std::thread::sleep(Duration::from_millis(200));
        }
    }
    fn wait_mempool(&self, txid: &str) {
        let t = Instant::now();
        loop {
            let m = self.a().cli(&["getrawmempool"]);
            if m.as_array().unwrap().iter().any(|x| x.as_str() == Some(txid)) {
                return;
            }
            assert!(t.elapsed() < Duration::from_secs(60), "거래 {txid} 가 A mempool 에 안 옴");
            std::thread::sleep(Duration::from_millis(200));
        }
    }
    fn mine(&self, n: u32) {
        self.a().cli(&["generatetoaddress", &n.to_string(), &self.miner]);
        self.sync();
    }
    fn mine_after(&self, txid: &str) {
        self.wait_mempool(txid);
        self.mine(1);
    }
}

fn as_actor(n: &Node) {
    std::env::set_var("PLAYX_RAVEN_HOME", &n.home);
}
fn korean(s: &str) -> bool {
    s.chars().any(|c| ('\u{AC00}'..='\u{D7A3}').contains(&c))
}
fn expect_err<T: std::fmt::Debug>(what: &str, r: Result<T, String>, needle: &str) {
    match r {
        Ok(v) => panic!("{what}: 실패해야 하는데 통과했다: {v:?}"),
        Err(e) => {
            println!("  ✔ {what} → 거절: {e}");
            assert!(korean(&e), "{what}: 이유가 한국어가 아니다: {e}");
            assert!(e.contains(needle), "{what}: 이유에 「{needle}」 가 없다: {e}");
        }
    }
}
fn asset_balance(n: &Node, asset: &str) -> f64 {
    n.cli(&["listmyassets", asset]).get(asset).and_then(Value::as_f64).unwrap_or(0.0)
}
fn reg(r: &str) -> String {
    h::readdress(r, 111)
}
fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as u64
}

/// 로컬 경매 창구.
struct Server {
    origin: String,
}
impl Server {
    async fn get(&self, path: &str) -> Value {
        reqwest::get(format!("{}{path}", self.origin)).await.unwrap().json().await.unwrap()
    }
    async fn now(&self) -> u64 {
        self.get("/api/auctions?v=2").await["serverTime"].as_u64().unwrap()
    }
    async fn advance(&self, ms: u64) {
        self.get(&format!("/__advance?ms={ms}")).await;
    }
    async fn rows(&self) -> Vec<Value> {
        let text = h::auction_list().await.expect("auction_list");
        let v: Value = serde_json::from_str(&text).unwrap();
        v["rows"].as_array().unwrap().clone()
    }
}

/// 앱 길 그대로: 서명(auction_sign) → 전하기(auction_publish). 접수된 글(id 포함)을 돌려준다.
async fn post(body: Value) -> Result<Value, String> {
    let ev = h::auction_sign(PASS, body, now_ms()).await?;
    let back = h::auction_publish(ev.clone()).await?;
    let got: Value = serde_json::from_str(&back).map_err(|e| e.to_string())?;
    let ev: Value = serde_json::from_str(&ev).unwrap();
    assert_eq!(got["received"]["event"]["id"], ev["id"], "접수된 글이 보낸 글과 같아야 한다");
    Ok(ev)
}

/// 노드 지갑 거래에서 그 주소로 가는 출력 번호.
fn vout_to(n: &Node, txid: &str, address: &str) -> u32 {
    let hex = n.cli(&["gettransaction", txid])["hex"].as_str().unwrap().to_string();
    let d = n.cli(&["decoderawtransaction", &hex]);
    d["vout"].as_array().unwrap().iter().find(|o| o["scriptPubKey"]["addresses"][0] == address && o["scriptPubKey"].get("asset").is_none()).expect("출력")["n"].as_u64().unwrap() as u32
}

/// 입찰자: RVN 담기(앱 auction_fund) → 채굴 → 자리 번호.
async fn fund(net: &Net, n: &Node, me: &str, rvn: u64) -> Value {
    as_actor(n);
    let f = h::auction_fund(PASS, rvn * COIN, json!([])).await.expect("auction_fund");
    let txid = f["txid"].as_str().unwrap().to_string();
    net.mine_after(&txid);
    json!({ "txid": txid, "vout": vout_to(n, &txid, &reg(me)) })
}

fn terms(lot: &Value, funding: &Value, seller: &str, price: u64, buyer: &str, units: u64) -> Value {
    json!({ "asset": lot, "funding": [funding], "seller": seller, "price": price, "buyer": buyer, "networkFee": NET_FEE, "amountUnits": units })
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "ravend regtest 세 대와 로컬 경매 창구를 띄운다 — --features regtest-harness --ignored 로만"]
async fn auction_and_resell_end_to_end_on_regtest() {
    let root = std::env::temp_dir().join(format!("rv-auction-regtest-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    let base = 36000 + (std::process::id() % 9000) as u16;
    let mk = |name: &str, i: u16, connect: Option<u16>, words: Option<&'static str>, index: bool| Node {
        dir: root.join(format!("node-{name}")),
        home: root.join(format!("home-{name}")),
        rpc: base + i * 2,
        p2p: base + i * 2 + 1,
        connect,
        words,
        index,
    };
    let nodes = vec![mk("seller", 0, None, Some(WORDS_A), true), mk("bidder-b", 1, Some(base + 1), None, false), mk("bidder-c", 2, Some(base + 1), None, false)];
    // 먼저 Net 에 담아 두면 어디서 멈춰도 Drop 이 띄운 노드를 끈다.
    let mut net = Net { nodes, root: root.clone(), miner: String::new(), server: None };
    for n in &net.nodes {
        std::fs::create_dir_all(&n.dir).unwrap();
        n.start();
    }
    net.miner = net.a().cli(&["getnewaddress"]).as_str().unwrap().to_string();
    println!("노드: {}", net.a().cli(&["getnetworkinfo"])["subversion"]);
    for _ in 0..12 {
        net.a().cli(&["generatetoaddress", "100", &net.miner]);
        if net.a().cli(&["getblockchaininfo"])["bip9_softforks"]["assets"]["status"] == "active" {
            break;
        }
    }
    net.mine(5);
    for n in [net.b(), net.c()] {
        let to = n.cli(&["getnewaddress"]).as_str().unwrap().to_string();
        net.a().cli(&["sendtoaddress", &to, "1000"]);
    }
    net.a().cli(&["issue", ASSET, "10"]);
    net.mine(2);
    assert_eq!(asset_balance(net.a(), ASSET), 10.0);

    // 지갑 암호화(앱은 암호로 다시 인증해야 12단어에서 경매 이름을 만든다).
    for n in &net.nodes {
        n.encrypt();
    }
    for n in &net.nodes[1..] {
        let _ = n.try_cli(&["addnode", &format!("127.0.0.1:{}", base + 1), "onetry"]);
    }
    net.sync();

    // ── 로컬 경매 창구(운영 handler + memory store, 장부 = A 노드) ──
    let fn_dir = std::env::var("RV_AUCTION_FN").expect("RV_AUCTION_FN(rv-auction 폴더)");
    let server_ts = std::env::var("RV_AUCTION_REGTEST_SERVER").unwrap_or_else(|_| format!("{}/../scripts/regtest/rv-auction-server.ts", env!("CARGO_MANIFEST_DIR")));
    let port = base + 50;
    let cookie = net.a().dir.join("regtest/.cookie");
    let child = Command::new("deno")
        .args(["run", "--no-config", "-A", &server_ts, &fn_dir, &port.to_string(), &net.a().rpc.to_string(), &cookie.display().to_string()])
        .stdout(Stdio::null())
        .spawn()
        .expect("deno 경매 창구");
    net.server = Some(child);
    let srv = Server { origin: format!("http://127.0.0.1:{port}") };
    let t = Instant::now();
    while reqwest::get(format!("{}/api/auctions?v=2", srv.origin)).await.is_err() {
        assert!(t.elapsed() < Duration::from_secs(60), "경매 창구가 안 뜸");
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
    std::env::set_var("RV_HARNESS_NET", "regtest");
    std::env::set_var("RV_HARNESS_AUCTION_ORIGIN", &srv.origin);
    let fee_script = hex::encode(h::auction_fee_script());

    // ── 경매 지갑 열기(12단어 → 경매 이름 R…) ──
    let mut me = Vec::new();
    for n in &net.nodes {
        as_actor(n);
        expect_err("틀린 암호로 경매 지갑 열기", h::auction_open("wrong-pass").await, "암호");
        let v = h::auction_open(PASS).await.expect("auction_open");
        let a = v["address"].as_str().unwrap().to_string();
        assert!(a.starts_with('R'), "경매 이름은 메인넷 글자: {a}");
        assert_eq!(n.cli(&["validateaddress", &reg(&a)])["ismine"], true);
        assert_eq!(n.cli(&["getwalletinfo"])["unlocked_until"], 0, "열기 뒤 다시 잠김");
        println!("  경매 이름 {a} (노드 {})", reg(&a));
        me.push(a);
    }
    let (ma, mb, mc) = (me[0].clone(), me[1].clone(), me[2].clone());

    // ═══ 1. 묶음 담기 → 등록 → 입찰 ═══════════════════════════════════
    println!("\n[1] 묶음 3개 담기 → 등록 → B·C 입찰");
    as_actor(net.a());
    let units = 3 * COIN;
    let lot = h::auction_lot(PASS, ASSET, units, None, json!([])).await.expect("auction_lot");
    net.mine_after(lot["txid"].as_str().unwrap());
    let lot = json!({ "txid": lot["txid"], "vout": lot["vout"] });
    let o = net.a().cli(&["gettxout", lot["txid"].as_str().unwrap(), &lot["vout"].to_string()]);
    assert_eq!(o["scriptPubKey"]["asset"]["name"], ASSET);
    assert_eq!(o["scriptPubKey"]["asset"]["amount"].as_f64(), Some(3.0));
    assert_eq!(o["scriptPubKey"]["addresses"][0], reg(&ma).as_str());
    println!("  ✔ 묶음 자리 {lot} 에 정확히 3개");
    let listing_body = |lot: &Value, closes: u64, amount: u64| {
        json!({ "type": "listing", "asset": ASSET, "description": "regtest 경매 시험", "startSats": 100 * COIN, "closesAt": closes,
                "txid": lot["txid"], "vout": lot["vout"], "feeBps": 0, "feeAddress": "RLFnbkjmf1VCVq7D9TZvRp7fv6W97rm2cB", "assetAmount": amount })
    };
    let closes = srv.now().await + 60_000;
    let mut wrong = listing_body(&lot, closes, 3);
    wrong["assetAmount"] = json!(4);
    expect_err("수량이 묶음과 다른 등록", post(wrong).await, "공개 장부");
    let listing = post(listing_body(&lot, closes, 3)).await.expect("등록");
    let auction = listing["id"].as_str().unwrap().to_string();
    println!("  ✔ 등록 접수 {auction}");

    let fb = fund(&net, net.b(), &mb, 110).await;
    let fc = fund(&net, net.c(), &mc, 120).await;
    as_actor(net.b());
    let bid_b = post(json!({ "type": "bid", "auction": auction, "amountSats": 100 * COIN, "funding": [fb], "networkFeeSats": NET_FEE })).await.expect("B 입찰");
    as_actor(net.c());
    expect_err("최소 입찰가 미만", post(json!({ "type": "bid", "auction": auction, "amountSats": 104 * COIN, "funding": [fc], "networkFeeSats": NET_FEE })).await, "최소 입찰");
    // 12-03: 수량형 경매는 이용료 0 — 담은 120 RVN 으로 120 RVN + 네트워크 수수료는 모자란다.
    expect_err("RVN 이 모자란 입찰", post(json!({ "type": "bid", "auction": auction, "amountSats": 120 * COIN, "funding": [fc], "networkFeeSats": NET_FEE })).await, "부족");
    let bid_c = post(json!({ "type": "bid", "auction": auction, "amountSats": 110 * COIN, "funding": [fc], "networkFeeSats": NET_FEE })).await.expect("C 입찰");
    println!("  ✔ 입찰 B 100 · C 110 RVN 접수");

    // ═══ 2. 마감 → C 에게 제안 → 기한 지나 B 에게(새 묶음) ═══════════════
    println!("\n[2] 마감 → C 제안 → 24시간 뒤 B 에게 넘기기");
    as_actor(net.a());
    let tc = terms(&lot, &fc, &ma, 110 * COIN, &mc, units);
    expect_err("마감 전 낙찰 제안", post(json!({ "type": "close", "auction": auction, "winningBid": bid_c["id"], "offer": h::auction_offer(PASS, tc.clone()).await.expect("offer") })).await, "마감 후");
    srv.advance(61_000).await;
    as_actor(net.b());
    expect_err("마감 뒤 입찰", post(json!({ "type": "bid", "auction": auction, "amountSats": 105 * COIN, "funding": [fb], "networkFeeSats": NET_FEE })).await, "마감");
    as_actor(net.a());
    let offer_c = h::auction_offer(PASS, tc.clone()).await.expect("C 에게 낙찰 제안");
    expect_err("2등에게 먼저 제안", post(json!({ "type": "close", "auction": auction, "winningBid": bid_b["id"], "offer": offer_c })).await, "최고 입찰");
    post(json!({ "type": "close", "auction": auction, "winningBid": bid_c["id"], "offer": offer_c })).await.expect("C 낙찰 확정");
    println!("  ✔ C 낙찰 확정 접수");
    as_actor(net.b());
    expect_err("낙찰자 아닌 사람이 결제", h::auction_pay(PASS, offer_c.clone(), tc.clone()).await, "지갑");
    // C 가 안 냄 → 판매자가 넘기기. 기한 전에는 거절.
    as_actor(net.a());
    let lot2 = h::auction_lot(PASS, ASSET, units, Some(lot.clone()), json!([])).await.expect("새 묶음(회수)");
    net.mine_after(lot2["txid"].as_str().unwrap());
    let lot2 = json!({ "txid": lot2["txid"], "vout": lot2["vout"] });
    assert!(net.a().cli(&["gettxout", lot["txid"].as_str().unwrap(), &lot["vout"].to_string()]).is_null(), "옛 묶음 자리는 쓰였다");
    let tb = terms(&lot2, &fb, &ma, 100 * COIN, &mb, units);
    let offer_b = h::auction_offer(PASS, tb.clone()).await.expect("B 에게 제안");
    expect_err("기한 전 넘기기", post(json!({ "type": "close", "auction": auction, "winningBid": bid_b["id"], "offer": offer_b, "lot": lot2 })).await, "결제 기한");
    srv.advance(24 * 3_600_000 + 1_000).await;
    post(json!({ "type": "close", "auction": auction, "winningBid": bid_b["id"], "offer": offer_b, "lot": lot2 })).await.expect("B 에게 넘기기");
    println!("  ✔ 24시간 뒤 새 묶음 {lot2} 로 B 에게 넘김 접수");
    as_actor(net.c());
    expect_err("C 의 옛 제안 결제(회수됨)", h::auction_pay(PASS, offer_c.clone(), tc.clone()).await, "옮겨졌어요");
    assert_eq!(asset_balance(net.c(), ASSET), 0.0);

    // ═══ 3. 창 닫기 뒤 재개 → B 결제 → 출력 확인 → 정산 글 ══════════════
    println!("\n[3] 목록만 다시 읽어 재개 → B 결제");
    as_actor(net.b());
    let rows = srv.rows().await;
    let close = rows.iter().rev().find(|r| r["event"]["body"]["type"] == "close" && r["event"]["body"]["auction"] == auction.as_str()).unwrap_or_else(|| panic!("마지막 낙찰 확정 없음: {}", serde_json::to_string(&rows.iter().map(|r| (r["event"]["body"]["type"].clone(), r["event"]["body"]["auction"].clone())).collect::<Vec<_>>()).unwrap()));
    let body = &close["event"]["body"];
    assert_eq!(body["winningBid"], bid_b["id"]);
    let bid_row = rows.iter().find(|r| r["event"]["id"] == body["winningBid"]).unwrap();
    let resumed = terms(&body["lot"], &bid_row["event"]["body"]["funding"][0], close["event"]["address"].as_str().unwrap(), bid_row["event"]["body"]["amountSats"].as_u64().unwrap(), &mb, units);
    assert_eq!(resumed, tb, "목록에서 되살린 조건이 같아야 한다");
    let seller_before = net.a().cli(&["getreceivedbyaddress", &reg(&ma), "0"]).as_f64().unwrap();
    let mut bad = resumed.clone();
    bad["price"] = json!(90 * COIN);
    expect_err("조건 한 글자 바꾼 결제", h::auction_pay(PASS, body["offer"].as_str().unwrap().into(), bad).await, "조건과 달라요");
    let paid = h::auction_pay(PASS, body["offer"].as_str().unwrap().into(), resumed).await.expect("B 결제");
    let txid = paid["txid"].as_str().unwrap().to_string();
    net.mine_after(&txid);
    assert_eq!(asset_balance(net.b(), ASSET), 3.0, "B 가 3개를 받았다");
    let d = net.a().cli(&["getrawtransaction", &txid, "1"]);
    let outs = d["vout"].as_array().unwrap();
    let sats = |o: &Value| (o["value"].as_f64().unwrap() * 1e8).round() as u64;
    assert_eq!(outs[0]["scriptPubKey"]["addresses"][0], reg(&ma).as_str());
    assert_eq!(sats(&outs[0]), 100 * COIN, "판매 대금 100 RVN");
    assert_eq!(outs[1]["scriptPubKey"]["asset"]["name"], ASSET);
    assert_eq!(outs[1]["scriptPubKey"]["addresses"][0], reg(&mb).as_str());
    // 12-03: 수량형 묶음은 이용료 0 — PLATFORM_ADDRESS 잠금 글자 출력이 아예 없다(한 점 # 만 1%).
    assert!(outs.iter().all(|o| o["scriptPubKey"]["hex"] != fee_script.as_str()), "수량형 경매에 이용료 출력이 있으면 안 된다");
    let seller_after = net.a().cli(&["getreceivedbyaddress", &reg(&ma), "0"]).as_f64().unwrap();
    assert!((seller_after - seller_before - 100.0).abs() < 1e-8);
    println!("  ✔ 결제 {txid}: 자산 3 → B · 100 RVN → 판매자 · 이용료 출력 없음(수량형)");
    as_actor(net.c());
    expect_err("낙찰자 아닌 C 의 정산 글", post(json!({ "type": "settlement", "auction": auction, "txid": txid })).await, "낙찰자");
    as_actor(net.b());
    post(json!({ "type": "settlement", "auction": auction, "txid": txid })).await.expect("정산 글");
    println!("  ✔ 정산 글 접수");

    // ═══ 4. 받은 자산 되팔기(경매 재등록) ═══════════════════════════════
    println!("\n[4] 받은 자산 2개 되팔기 등록 → 내리기");
    as_actor(net.b());
    let rl = h::auction_lot(PASS, ASSET, 2 * COIN, None, json!([])).await.expect("되팔기 묶음");
    net.mine_after(rl["txid"].as_str().unwrap());
    let rl = json!({ "txid": rl["txid"], "vout": rl["vout"] });
    let re = post(listing_body(&rl, srv.now().await + 3_600_000, 2)).await.expect("되팔기 등록");
    expect_err("같은 묶음으로 두 번 등록", post(listing_body(&rl, srv.now().await + 3_600_000, 2)).await, "이미");
    post(json!({ "type": "cancel", "auction": re["id"] })).await.expect("입찰 없는 경매 내리기");
    println!("  ✔ 되팔기 등록·내리기 접수");

    // ═══ 5. 제안 회수(취소 글은 거래 번호가 있어야) ══════════════════════
    println!("\n[5] 제안 회수");
    as_actor(net.a());
    let l5 = h::auction_lot(PASS, ASSET, COIN, None, json!([lot2])).await.expect("묶음 1개");
    net.mine_after(l5["txid"].as_str().unwrap());
    let l5 = json!({ "txid": l5["txid"], "vout": l5["vout"] });
    let a5 = post(listing_body(&l5, srv.now().await + 60_000, 1)).await.expect("등록 5")["id"].as_str().unwrap().to_string();
    let fc5 = fund(&net, net.c(), &mc, 110).await;
    as_actor(net.c());
    let bid5 = post(json!({ "type": "bid", "auction": a5, "amountSats": 100 * COIN, "funding": [fc5], "networkFeeSats": NET_FEE })).await.expect("입찰 5");
    srv.advance(61_000).await;
    as_actor(net.a());
    let t5 = terms(&l5, &fc5, &ma, 100 * COIN, &mc, COIN);
    let offer5 = h::auction_offer(PASS, t5.clone()).await.expect("제안 5");
    post(json!({ "type": "close", "auction": a5, "winningBid": bid5["id"], "offer": offer5 })).await.expect("확정 5");
    expect_err("거래 번호 없는 취소", post(json!({ "type": "cancel", "auction": a5 })).await, "무효화");
    let back = h::auction_lot(PASS, ASSET, COIN, Some(l5.clone()), json!([])).await.expect("회수");
    net.mine_after(back["txid"].as_str().unwrap());
    post(json!({ "type": "cancel", "auction": a5, "txid": back["txid"] })).await.expect("회수 거래 번호 붙인 취소");
    as_actor(net.c());
    expect_err("회수된 제안 결제", h::auction_pay(PASS, offer5, t5).await, "옮겨졌어요");
    println!("  ✔ 회수 뒤 옛 제안 결제 불가 · 취소 접수");

    // 자리 잠금: 경매가 쓰는 자리만 잠그고 나머지는 푼다.
    as_actor(net.a());
    let held = h::auction_hold(json!([{ "txid": back["txid"], "vout": back["vout"] }])).await.expect("auction_hold");
    assert_eq!(held["held"], 1);

    // ═══ 6. 열린 장터 사기 ═════════════════════════════════════════════
    println!("\n[6] 열린 장터: 결제 준비 → 보내기");
    as_actor(net.b());
    let seller_addr = net.a().cli(&["getnewaddress"]).as_str().unwrap().to_string();
    let fee_addr = net.a().cli(&["getnewaddress"]).as_str().unwrap().to_string();
    let memo = format!("6a08{}", hex::encode(b"rvtest01"));
    expect_err("판매자=수수료 주소", h::market_purchase_prepare("RV.TEST", &seller_addr, 5 * COIN, Some(&seller_addr), 5_000_000, &memo).await, "같아서");
    let prep = h::market_purchase_prepare("RV.TEST", &seller_addr, 5 * COIN, Some(&fee_addr), 5_000_000, &memo).await.expect("결제 준비");
    println!("  준비 {prep}");
    assert_eq!(net.b().cli(&["getwalletinfo"])["unlocked_until"], 0, "준비는 잠금을 풀지 않는다");
    let id = prep["id"].as_str().unwrap().to_string();
    expect_err("틀린 암호로 보내기", h::market_purchase_send(&id, Some("wrong-pass")).await, "암호");
    let sent = h::market_purchase_send(&id, Some(PASS)).await.expect("보내기");
    let txid = sent["txid"].as_str().unwrap().to_string();
    net.mine_after(&txid);
    let d = net.a().cli(&["getrawtransaction", &txid, "1"]);
    let outs = d["vout"].as_array().unwrap();
    assert!(outs.iter().any(|o| o["scriptPubKey"]["addresses"][0] == seller_addr.as_str() && sats(o) == 5 * COIN), "판매자 5 RVN");
    assert!(outs.iter().any(|o| o["scriptPubKey"]["addresses"][0] == fee_addr.as_str() && sats(o) == 5_000_000), "수수료 1% = 0.05 RVN");
    assert!(outs.iter().any(|o| o["scriptPubKey"]["hex"] == memo.as_str()), "메모 출력");
    assert_eq!(net.b().cli(&["getwalletinfo"])["unlocked_until"], 0, "보낸 뒤 다시 잠김");
    println!("  ✔ 열린 장터 결제 {txid}: 판매자 5 · 수수료 0.05 · 메모");
    println!("\n모두 통과");
}
