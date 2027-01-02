//! 01-02 대화 속 주문 종단 시험 — **폰 코드**(ravenvault core)와 **데스크탑 코드**를 로컬 우체국과 regtest 노드로 잇는다.
//! 묻기 → 상품 카드 → 참여 → 낼 돈 → (가게 99% + 내 1%) 한 거래 → 참여했어요 → 송장 → 잘 받았어요. 메인넷·바깥 릴레이 없음.
//!
//! ```text
//! cd src-tauri
//! RV_PHONE_REPO=~/wt-rv-friend RV_REGTEST_BIN=~/RavencoinBuilds-4.8.0/macos-arm64 cargo test --features regtest-harness --test shop_chat_regtest -- --ignored --nocapture
//! ```

use playx_raven_lib::regtest_harness as h;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::process::Command;
use std::time::{Duration, Instant};

const PASS: &str = "synthetic-regtest-only-pass";

fn bin() -> PathBuf {
    std::env::var("RV_REGTEST_BIN")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("/Applications/Raven-Qt.app/Contents/MacOS"))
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
    fn start(&self) {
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



fn now() -> i64 { std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64 }
/// 오늘(이 컴퓨터 시계)의 YYYY-MM-DD 와 YYYYMMDD.
fn day(offset: i64) -> (String, i64) {
    let out = Command::new("date").args(["-r", &(now() + offset * 86_400).to_string(), "+%Y-%m-%d"]).output().unwrap();
    let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let n = s.replace('-', "").parse().unwrap();
    (s, n)
}

struct Phone { repo: String, relay: String, shop: String, sk: String }
impl Phone {
    fn run(&self, mut q: Value) -> Value {
        q["relay"] = json!(self.relay); q["shop"] = json!(self.shop); q["sk"] = json!(self.sk);
        let o = Command::new("node").args(["--experimental-websocket", "--no-warnings", "--import", "tsx", "scripts/shop-chat-buyer.mjs", &q.to_string()]).current_dir(&self.repo).output().expect("node");
        assert!(o.status.success(), "폰 쪽 실패 {}: {}", q["cmd"], String::from_utf8_lossy(&o.stderr));
        serde_json::from_slice(&o.stdout).unwrap_or_else(|e| panic!("{e}: {}", String::from_utf8_lossy(&o.stdout)))
    }
    fn order(&self, id: &str) -> Value { self.run(json!({ "cmd": "read" }))["orders"][id].clone() }
}
fn near(a: f64, b: f64) -> bool { (a - b).abs() < 1e-7 }

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
#[ignore = "ravend regtest 두 대를 띄운다 — --features regtest-harness --ignored 로만"]
async fn phone_and_desktop_order_in_chat() {
    let root = std::env::temp_dir().join(format!("rv-chat-regtest-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let base = 20000 + (std::process::id() % 15000) as u16;
    let mk = |name: &str, rpc: u16, p2p: u16, connect: Option<u16>| Node { dir: root.join(format!("node-{name}")), home: root.join(format!("home-{name}")), rpc, p2p, connect };
    let (a, b) = (mk("seller", base, base + 1, None), mk("buyer", base + 2, base + 3, Some(base + 1)));
    std::fs::create_dir_all(&a.dir).unwrap();
    std::fs::create_dir_all(&b.dir).unwrap();
    a.start();
    b.start();
    let miner = a.cli(&["getnewaddress"]).as_str().unwrap().to_string();
    let net = Net { a, b, root: root.clone(), miner };
    net.mine(120);
    let buyer = net.b.cli(&["getnewaddress"]).as_str().unwrap().to_string();
    for _ in 0..6 { net.a.cli(&["sendtoaddress", &buyer, "3000"]); }
    net.mine(2);
    let fee_addr = net.b.cli(&["getnewaddress", "dev-fee"]).as_str().unwrap().to_string();
    std::env::set_var("RV_HARNESS_FEE_ADDRESS", &fee_addr);
    std::env::set_var("PLAYX_RAVEN_HOME", &net.a.home);
    let relay = h::start_relay().await;
    std::env::set_var("RV_HARNESS_RELAY", &relay);

    let ((later, _), (tomorrow, _)) = (day(7), day(1));
    let item = "아카시아꿀 1kg";
    let shop = json!({ "name": "모의 가게", "currency": "RVN", "pickup": true, "delivery": true, "menu": [
        { "name": item, "price": 200, "currency": "RVN", "stock": 3, "group": { "pickup": later, "deadline": tomorrow, "min": 2 } } ] });
    std::fs::write(net.a.home.join("shop.json"), shop.to_string()).unwrap();
    let (shop_pub, shop_id) = h::chat_shop("honey").unwrap();
    let s = h::Shop::open(shop.clone()).await;
    let me = |n: u8| Phone { repo: std::env::var("RV_PHONE_REPO").unwrap_or_else(|_| format!("{}/wt-rv-friend", std::env::var("HOME").unwrap())), relay: relay.clone(), shop: shop_pub.clone(), sk: hex::encode([n; 32]) };
    let (p, p2) = (me(21), me(22));
    let iid = h::chat_item_id(item);
    let card = json!({ "t": "item", "shop": shop_id, "item": iid, "name": item, "price": "200", "cur": "RVN" });
    let ask = |id: &str, n: i64, price: &str, ship: bool| json!({ "cmd": "ask", "note": { "t": "ask", "id": id, "shop": shop_id, "item": iid, "name": item, "price": price, "cur": "RVN", "n": n,
        "to": if ship { json!({ "name": "김하늘", "phone": "010-0000-0000", "address": "시험시 시험로 1, 101호", "memo": "문 앞", "refund": "", "agree": true }) } else { Value::Null } } });
    let (o1, o2, o3, o4) = ("1".repeat(32), "2".repeat(32), "3".repeat(32), "4".repeat(32));

    println!("\n[1] 먼저 말 걸기 전에는 가게가 못 보낸다 · 묻고 답하고 상품 카드");
    let who = p.run(json!({ "cmd": "read" }))["me"].as_str().unwrap().to_string();
    assert!(h::chat_send_item(&who, &iid).await.is_err(), "먼저 말 걸지 않은 손님에게 보냈다");
    p.run(json!({ "cmd": "ask", "note": card }));
    p.run(json!({ "cmd": "say", "text": "토요일까지 받을 수 있나요?" }));
    s.chat_round().await;
    h::chat_say(&who, "네, 금요일에 보내요.").await.unwrap();
    h::chat_send_item(&who, &iid).await.unwrap();
    let r = p.run(json!({ "cmd": "read" }));
    assert!(r["texts"].as_array().unwrap().iter().any(|t| t == "네, 금요일에 보내요."), "{r}");
    assert!(r["items"].as_array().unwrap().iter().any(|i| i["item"] == iid.as_str() && i["price"] == "200"), "{r}");
    println!("  ✔ 손님 폰에 답과 상품 카드가 보인다");

    println!("\n[2] 참여 → 낼 돈 → 가게 99% + 내 1% 를 한 거래로");
    p.run(ask(&o1, 2, "200", true));
    s.chat_round().await;
    let o = p.order(&o1);
    assert_eq!(o["step"], "pay", "{o}");
    let (addr, shop_sats, fee_sats) = (o["plan"]["address"].as_str().expect("낼 돈 검사 통과").to_string(), o["plan"]["shopSats"].as_f64().unwrap(), o["plan"]["feeSats"].as_f64().unwrap());
    assert!(near(shop_sats / 1e8, 396.0) && near(fee_sats / 1e8, 4.0), "{o}");
    s.chat_round().await; s.chat_round().await;
    assert_eq!(p.run(json!({ "cmd": "read" }))["texts"].as_array().unwrap().iter().filter(|t| t.as_str().unwrap().contains("보내면 참여가")).count(), 1, "같은 참여에 두 번 답했다");
    let view = h::chat_read(&who).await.unwrap();
    assert!(!view.to_string().contains("시험로") && !view.to_string().contains("010-0000"), "가게 대화 화면에 받는 곳이 나갔다");
    assert_eq!((view["orders"][&o1]["s"].clone(), view["orders"][&o1]["rvn"].clone()), (json!("pay"), json!("39600000000")), "가게 카드의 받을 돈은 1% 를 뺀 것: {}", view["orders"]);
    let mut outs = serde_json::Map::new();
    outs.insert(addr.clone(), json!(shop_sats / 1e8)); outs.insert(fee_addr.clone(), json!(fee_sats / 1e8));
    let t = net.b.cli(&["sendmany", "", &Value::Object(outs).to_string()]).as_str().unwrap().to_string();
    net.wait_mempool(&t); net.mine(1);
    s.sweep(false).await; s.chat_round().await;
    let o = p.order(&o1);
    println!("  폰: {} · {}", o["step"], o["state"]);
    assert_eq!(o["step"], "paid", "99%+1% 로 낸 참여가 결제로 안 잡혔다: {o} · 책상 {}", s.desk().unwrap());
    assert!(near(h::fee_owed()["owed"].as_f64().unwrap(), 0.0), "손님이 이미 낸 1% 를 가게에 또 매겼다: {}", h::fee_owed());
    let row = s.desk().unwrap()["orders"].as_array().unwrap().iter().find(|x| x["order"] == addr.as_str()).cloned().expect("보낼 곳에 없다");
    assert_eq!(row["ship"]["address"], "시험시 시험로 1, 101호");
    println!("  ✔ 참여 확인 · 내 몫 1% 도착 · 받는 곳은 주문 목록에만");

    println!("\n[3] 값이 바뀐 상품 · 남은 수보다 많이 · 남의 주문 「잘 받았어요」");
    p2.run(ask(&o2, 1, "150", false));
    p2.run(ask(&o3, 2, "200", false));
    p2.run(json!({ "cmd": "got", "note": { "t": "got", "id": o1 } }));
    s.chat_round().await;
    let r = p2.run(json!({ "cmd": "read" }));
    println!("  {} · {}", r["orders"][&o2]["no"], r["orders"][&o3]["no"]);
    assert_eq!(r["orders"][&o2]["no"]["why"], "changed"); assert_eq!(r["orders"][&o3]["no"]["why"], "gone");
    assert_eq!(s.desk().unwrap()["orders"][0]["got_at"], 0, "남이 받았다고 했다");
    println!("  ✔ 주소를 만들지 않고 까닭을 알린다");

    println!("\n[4] 가게에서 받는 손님이 마지막 1개 → 다 모임 · 모자란 돈");
    p2.run(ask(&o4, 1, "200", false));
    s.chat_round().await;
    let o = p2.order(&o4);
    let a4 = o["plan"]["address"].as_str().unwrap_or_else(|| panic!("{o}")).to_string();
    let t = net.b.cli(&["sendtoaddress", &a4, "100"]).as_str().unwrap().to_string();
    net.wait_mempool(&t); net.mine(1); s.sweep(false).await; s.chat_round().await;
    assert_eq!(p2.order(&o4)["step"], "short", "{}", p2.order(&o4));
    let t = net.b.cli(&["sendtoaddress", &a4, "100"]).as_str().unwrap().to_string();
    net.wait_mempool(&t); net.mine(1); s.sweep(false).await; s.chat_round().await;
    assert_eq!(p2.order(&o4)["step"], "paid", "{}", p2.order(&o4));
    println!("  ✔ 모자라면 알리고, 채우면 참여된다");

    println!("\n[5] 송장 → 보냈어요 → 잘 받았어요");
    h::desk_ship(&addr, "CJ대한통운", "123456789012", now()).unwrap();
    s.chat_round().await;
    let o = p.order(&o1);
    assert_eq!((o["step"].clone(), o["state"]["ship"]["no"].clone()), (json!("sent"), json!("123456789012")), "{o}");
    assert!(!p2.run(json!({ "cmd": "read" })).to_string().contains("123456789012"), "남에게 송장이 갔다");
    p.run(json!({ "cmd": "got", "note": { "t": "got", "id": o1 } }));
    s.chat_round().await; s.chat_round().await;
    assert!(s.desk().unwrap()["orders"].as_array().unwrap().iter().find(|x| x["order"] == addr.as_str()).unwrap()["got_at"].as_i64().unwrap() > 0, "받았어요가 안 적혔다");
    assert_eq!(p.order(&o1)["step"], "got");
    assert_eq!(p.run(json!({ "cmd": "read" }))["bad"], 0, "폰이 못 읽는 쪽지가 있다");
    let n = p.run(json!({ "cmd": "read" }))["texts"].as_array().unwrap().len();
    let s2 = h::Shop::open(shop.clone()).await;
    s2.chat_round().await; s2.chat_round().await;
    assert_eq!(p.run(json!({ "cmd": "read" }))["texts"].as_array().unwrap().len(), n, "껐다 켜자 같은 소식을 또 보냈다");
    assert!(near(net.b.cli(&["getreceivedbyaddress", &fee_addr]).as_f64().unwrap(), 4.0) || h::fee_owed()["owed"].as_f64().unwrap() > 0.0);
    println!("  ✔ 끝까지 감 · 다시 켜도 조용함");
}
