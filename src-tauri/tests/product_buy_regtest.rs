//! 2026-12-17 장터 상품(책·노래) 팔고 사기 — **regtest(가짜 사슬) 끝까지 시험.** 메인넷·실제 지갑·공개 릴레이·진짜 IPFS 없음.
//!
//! ```text
//! cargo test --features regtest-harness --test product_buy_regtest -- --ignored --nocapture
//! ```
//! 파는 쪽·사는 쪽 노드 두 개 + 공개 릴레이 흉내 + 가짜 공유 창구·파일 주소(node 자식). 화면 코드는 실제 TS 를 node 로 돌리고(scripts/regtest/product-buy.mjs),
//! 명령은 이 crate 함수 그대로(regtest_harness::start_bridge).
//!
//! 확인하는 것: 올리기 → 목록 → 결제 → 열람 요청 → 열쇠 → 파일 바이트 같음(책·노래) ·
//! 서명만 하고 강제 종료 = 돈 안 나감 · 전송 직후 강제 종료(원장은 아직 「보내는 중」) → 다시 켜면 이어 받고 **결제는 한 번** ·
//! 판매자·이용료·메모 출력이 문서와 같음 · 여러 주소의 동전이 섞인 결제 · 내 상품은 못 삼 ·
//! 게임 결제와 상품 구매가 같은 동전을 고르면 한쪽만 나가고 다른 쪽은 「안 나감」.

use playx_raven_lib::regtest_harness as h;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::time::{Duration, Instant};

const SELLER_SK: &str = "1111111111111111111111111111111111111111111111111111111111111111";
const BUYER_SK: &str = "2222222222222222222222222222222222222222222222222222222222222222";

fn bin() -> PathBuf {
    std::env::var("RV_REGTEST_BIN").map(PathBuf::from).unwrap_or_else(|_| PathBuf::from("/Applications/Raven-Qt.app/Contents/MacOS"))
}

struct Node {
    dir: PathBuf,
    home: PathBuf,
    rpc: u16,
    p2p: u16,
    connect: Option<u16>,
}

impl Node {
    fn args(&self) -> Vec<String> {
        vec!["-regtest".into(), format!("-datadir={}", self.dir.display()), format!("-rpcport={}", self.rpc)]
    }
    fn start(&self) { self.start_wallet(None) }
    /// wallet = 다른 지갑 파일로 켠다(없으면 원래 지갑).
    fn start_wallet(&self, wallet: Option<&str>) {
        let mut a = self.args();
        a.extend(
            [
                "-server", "-listen=1", "-bind=127.0.0.1", "-dnsseed=0", "-discover=0", "-upnp=0",
                "-fallbackfee=0.01", "-printtoconsole=0", "-daemon",
            ]
            .iter()
            .map(|s| s.to_string()),
        );
        a.push(format!("-port={}", self.p2p));
        if let Some(w) = wallet { a.push(format!("-wallet={w}")); }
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
        // 앱이 이 노드를 보게: 폴더(쿠키) + rpcport.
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
            return Ok(Value::Null); // gettxout 이 「쓰인 동전」에 답하는 모양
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
        // 잠금 파일이 풀릴 때까지 조금 더.
        std::thread::sleep(Duration::from_millis(1500));
    }
}

struct Net {
    a: Node,
    b: Node,
    root: PathBuf,
    miner: String,
}
impl Drop for Net {
    fn drop(&mut self) {
        self.b.stop();
        self.a.stop();
        if std::env::var("RV_REGTEST_KEEP").is_err() {
            let _ = std::fs::remove_dir_all(&self.root);
        } else {
            eprintln!("자료 남김: {}", self.root.display());
        }
    }
}
impl Net {
    fn height(n: &Node) -> u64 {
        n.cli(&["getblockcount"]).as_u64().unwrap()
    }
    fn sync(&self) {
        let t = Instant::now();
        loop {
            let (ha, hb) = (Self::height(&self.a), Self::height(&self.b));
            if ha == hb && self.a.cli(&["getbestblockhash"]) == self.b.cli(&["getbestblockhash"]) {
                return;
            }
            assert!(t.elapsed() < Duration::from_secs(90), "두 노드가 안 맞춰짐 A={ha} B={hb}");
            std::thread::sleep(Duration::from_millis(200));
        }
    }
    /// A 의 mempool 에 그 거래가 들어올 때까지 기다린다(B 에서 보낸 것).
    fn wait_mempool(&self, txid: &str) {
        let t = Instant::now();
        loop {
            let m = self.a.cli(&["getrawmempool"]);
            if m.as_array().unwrap().iter().any(|x| x.as_str() == Some(txid)) {
                return;
            }
            assert!(t.elapsed() < Duration::from_secs(60), "거래 {txid} 가 A mempool 에 안 옴");
            std::thread::sleep(Duration::from_millis(200));
        }
    }
    fn mine(&self, n: u32) {
        self.a.cli(&["generatetoaddress", &n.to_string(), &self.miner]);
        self.sync();
    }
}

fn write_key(home: &Path, sk: &str) {
    std::fs::create_dir_all(home).unwrap();
    std::fs::write(home.join("talkkey.json"), json!({ "sk": sk, "from": "random", "path": "" }).to_string()).unwrap();
}
fn free_port() -> u16 { std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port() }

struct Kid(Child);
impl Drop for Kid { fn drop(&mut self) { let _ = self.0.kill(); let _ = self.0.wait(); } }

struct Stage { root: PathBuf, bridge: String, site: u16, file: u16 }
impl Stage {
    fn node(&self, role: &str, kill: &str) -> Child {
        let repo = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
        Command::new("node").arg("scripts/regtest/product-buy.mjs").arg(role).current_dir(repo)
            .env("RV_T_DIR", &self.root).env("RV_T_BRIDGE", &self.bridge).env("RV_T_SITE_PORT", self.site.to_string()).env("RV_T_FILE_PORT", self.file.to_string()).env("RV_T_KILL", kill)
            .spawn().expect("node 실행")
    }
    /// 한 번 켠 앱. 기다리는 동안 2초마다 한 블록 캔다(결제 확인).
    fn run(&self, net: &Net, role: &str, kill: &str, mining: bool) -> bool {
        println!("\n[{role}] {kill}");
        let mut k = self.node(role, kill);
        let t = Instant::now();
        loop {
            if let Some(s) = k.try_wait().unwrap() { return s.success(); }
            if t.elapsed() > Duration::from_secs(200) { let _ = k.kill(); panic!("{role} 가 200초 안에 안 끝남"); }
            std::thread::sleep(Duration::from_secs(2));
            if mining { net.mine(1); }
        }
    }
}
/// 사는 지갑이 **보낸** 거래들(중복 없이).
fn sent(n: &Node) -> Vec<String> {
    let mut v: Vec<String> = n.cli(&["listtransactions", "*", "200"]).as_array().unwrap().iter().filter(|t| t["category"] == "send").map(|t| t["txid"].as_str().unwrap().to_string()).collect();
    v.sort(); v.dedup(); v
}
fn ledger(b: &Node) -> Value { serde_json::from_slice(&std::fs::read(b.home.join("product-buys.json")).unwrap()).unwrap() }

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "ravend regtest 두 대를 띄운다 — --features regtest-harness --ignored 로만"]
async fn buy_a_book_and_a_song_end_to_end_on_regtest() {
    let root = std::env::temp_dir().join(format!("rv-product-regtest-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    let base = 20000 + (std::process::id() % 15000) as u16;
    let mk = |name: &str, rpc: u16, p2p: u16, connect: Option<u16>| Node { dir: root.join(format!("node-{name}")), home: root.join(format!("home-{name}")), rpc, p2p, connect };
    let (a, b) = (mk("seller", base, base + 1, None), mk("buyer", base + 2, base + 3, Some(base + 1)));
    std::fs::create_dir_all(&a.dir).unwrap();
    std::fs::create_dir_all(&b.dir).unwrap();
    a.start();
    b.start();
    write_key(&a.home, SELLER_SK);
    write_key(&b.home, BUYER_SK);
    let miner = a.cli(&["getnewaddress"]).as_str().unwrap().to_string();
    let net = Net { a, b, root: root.clone(), miner };
    net.mine(110);
    // 사는 사람 동전 = 주소 열두 개에 1.2 RVN 씩 → 7 RVN·4.5 RVN 결제마다 여러 주소의 동전이 섞인다.
    for _ in 0..12 { let to = net.b.cli(&["getnewaddress"]).as_str().unwrap().to_string(); net.a.cli(&["sendtoaddress", &to, "1.2"]); }
    net.mine(2);

    let stage = Stage { bridge: h::start_bridge(vec![("seller".into(), net.a.home.clone()), ("buyer".into(), net.b.home.clone())]).await, site: free_port(), file: free_port(), root: root.clone() };
    std::env::set_var("RV_HARNESS_RELAY", h::start_public_relay().await);
    std::env::set_var("RV_HARNESS_NET", "regtest");
    std::env::set_var("RV_HARNESS_SHARE_ORIGIN", format!("http://127.0.0.1:{}", stage.site));
    std::env::set_var("RV_HARNESS_FILE_ORIGIN", format!("http://127.0.0.1:{}", stage.file));

    let mut seller = Kid(stage.node("seller", ""));
    let t = Instant::now();
    while !root.join("shop.json").exists() {
        assert!(seller.0.try_wait().unwrap().is_none(), "파는 쪽이 멈췄다");
        assert!(t.elapsed() < Duration::from_secs(60), "60초 안에 못 올림");
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
    let shop: Value = serde_json::from_slice(&std::fs::read(root.join("shop.json")).unwrap()).unwrap();

    let run = |role: &'static str, kill: &'static str, mining: bool| tokio::task::block_in_place(|| stage.run(&net, role, kill, mining));
    // ⓪ 사기 확인 창을 띄운 사이 **다른 지갑으로** 바꿔 켰다 → 서명하지 않는다(12단어 지갑은 씨앗 번호가 같아 지문으로는 모른다).
    let mark = || { let w = net.b.cli(&["getwalletinfo"]); w["hdseedid"].as_str().or(w["hdmasterkeyid"].as_str()).unwrap_or("").to_string() };
    let before = mark();
    let mut swap = stage.node("swap", "");
    let t = Instant::now();
    while !root.join("swap-ready").exists() {
        assert!(swap.try_wait().unwrap().is_none() && t.elapsed() < Duration::from_secs(60), "사기 확인을 못 열었다");
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    tokio::task::block_in_place(|| { net.b.stop(); net.b.start_wallet(Some("other.dat")); net.sync(); });
    println!("  지갑 씨앗 번호: 바꾸기 전 {before} / 뒤 {} (같음 = {})", mark(), before == mark());
    std::fs::write(root.join("swap-done"), "1").unwrap();
    assert!(tokio::task::block_in_place(|| swap.wait().unwrap()).success(), "지갑이 바뀌면 서명하지 않는다");
    tokio::task::block_in_place(|| { net.b.stop(); net.b.start(); net.sync(); });
    assert_eq!(sent(&net.b).len(), 0);
    assert!(!net.b.home.join("product-buys.json").exists(), "서명한 적이 없다");
    // ① 책: 목록 → 결제 → 열쇠 → 파일.
    assert!(run("book", "", true), "책 사고 받기");
    assert_eq!(sent(&net.b).len(), 1);
    // ② 노래: 서명만 하고 보내기 직전에 강제 종료 → 거래 없음.
    assert!(!run("song", "before-send", false), "강제 종료");
    assert_eq!(sent(&net.b).len(), 1, "보내기 전에 꺼졌으면 돈은 안 나갔다");
    // ③ 다시 켜서 사고, 보낸 직후 답을 적기 전에 강제 종료. 판매자 컴퓨터도 꺼져 있다.
    std::fs::write(root.join("seller-off"), "1").unwrap();
    assert!(!run("song-not-paid", "after-send", false), "강제 종료");
    let two = sent(&net.b);
    assert_eq!(two.len(), 2, "노래 결제 한 번");
    // Rust 도 답을 적기 전에 꺼진 것처럼: 원장을 「보내는 중」으로 되돌린다(디스크에는 그 상태까지만 남는다).
    let mut l = ledger(&net.b);
    let e = l.as_array_mut().unwrap().iter_mut().find(|e| e["product_id"] == shop["music"]["id"] && e["state"] != "dead").unwrap();
    assert_eq!(e["state"], "sent");
    e["state"] = json!("sending");
    std::fs::write(net.b.home.join("product-buys.json"), serde_json::to_vec(&l).unwrap()).unwrap();
    net.wait_mempool(two.iter().find(|t| ledger(&net.b).as_array().unwrap().iter().any(|e| e["txid"] == t.as_str() && e["product_id"] == shop["music"]["id"])).unwrap());
    std::fs::remove_file(root.join("seller-off")).unwrap();
    // ④ 다시 켜면 같은 거래로 이어 받는다.
    assert!(run("song-resume", "", true), "이어 받기");
    assert_eq!(sent(&net.b), two, "다시 켜고 다시 눌러도 결제는 그대로 두 번(책 1 · 노래 1)");
    // ⑤ 내 상품은 못 산다.
    assert!(run("own", "", false), "내 상품");

    // ⑥ 체인의 출력 = 서명된 문서: 판매자 99% · 이용료 1%(서명된 이용료 주소) · 메모, 그 밖은 내 거스름뿐.
    let fee_script = hex::encode(h::auction_fee_script());
    for e in ledger(&net.b).as_array().unwrap().iter().filter(|e| e["state"] == "sent") {
        let kind = if e["product_id"] == shop["book"]["id"] { "book" } else { "music" };
        let price: i64 = shop[kind]["price"].as_str().unwrap().parse().unwrap();
        let tx = net.a.cli(&["getrawtransaction", e["txid"].as_str().unwrap(), "1"]);
        let outs = tx["vout"].as_array().unwrap();
        let atoms = |o: &Value| (o["value"].as_f64().unwrap() * 1e8).round() as i64;
        let pay = h::readdress(shop[kind]["payTo"].as_str().unwrap(), 111);
        assert_eq!(outs.iter().filter(|o| o["scriptPubKey"]["addresses"][0] == pay.as_str()).map(atoms).collect::<Vec<_>>(), vec![price - price / 100], "{kind} 판매자");
        assert_eq!(outs.iter().filter(|o| o["scriptPubKey"]["hex"] == fee_script.as_str()).map(atoms).collect::<Vec<_>>(), vec![price / 100], "{kind} 이용료");
        assert_eq!(outs.iter().filter(|o| o["scriptPubKey"]["type"] == "nulldata").count(), 1, "{kind} 메모 하나");
        assert!(outs.len() <= 4, "{kind} 다른 출력 없음");
        let froms: std::collections::HashSet<&str> = e["inputs"].as_array().unwrap().iter().filter_map(|i| i[0].as_str()).collect();
        assert!(froms.len() > 1, "{kind} 여러 동전이 섞인 결제");
        println!("  ✔ {kind} {} 출력 {}개 · 동전 {}개", e["txid"], outs.len(), e["inputs"].as_array().unwrap().len());
    }
    // ⑦ 게임 결제와 상품 구매가 **같은 동전**을 두고 겨룬다 → 한쪽만 나가고, 진 쪽은 「안 나감」으로 바로 끝난다(「모름」으로 묶이지 않는다).
    std::fs::write(root.join("game-pay-to"), net.a.cli(&["getnewaddress"]).as_str().unwrap()).unwrap();
    std::env::set_var("RV_HARNESS_FEE_ADDRESS", net.a.cli(&["getnewaddress"]).as_str().unwrap());
    net.a.cli(&["sendtoaddress", net.b.cli(&["getnewaddress"]).as_str().unwrap(), "20"]);   // 이긴 쪽이 낸 뒤에도 진 쪽이 다시 살 잔액
    let one_coin = || {
        net.mine(1);
        let (to, all) = (net.b.cli(&["getnewaddress"]), net.b.cli(&["getbalance"]));
        net.b.cli(&["sendtoaddress", to.as_str().unwrap(), &all.to_string(), "", "", "true"]);
        let t = net.b.cli(&["getrawmempool"]); net.wait_mempool(t[0].as_str().unwrap());
        net.mine(1);
    };
    for role in ["race-game-first", "race-product-first"] {
        tokio::task::block_in_place(one_coin);
        let was = sent(&net.b);
        assert!(run(role, "", false), "{role}");
        assert_eq!(sent(&net.b).len(), was.len() + 1, "{role}: 나간 거래는 하나뿐");
    }
    println!("\n모두 통과");
}
