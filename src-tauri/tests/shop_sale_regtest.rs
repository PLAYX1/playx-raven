//! 12-28 가게 판매 모의 시험 — regtest(가짜 사슬)에서 **진짜 거래로** 주문부터 받음까지. 메인넷·실제 지갑 없음.
//!
//! ```text
//! cd src-tauri
//! RV_REGTEST_BIN=~/RavencoinBuilds-4.8.0/macos-arm64 cargo test --features regtest-harness --test shop_sale_regtest -- --ignored --nocapture
//! ```
//!
//! 노드 두 대(파는 쪽 A · 사는 쪽 B)와 손님 화면 서버를 임의 포트에 띄운다. 개발비 1% 주소는 B 지갑의 시험 주소 —
//! 끝에 **그 주소로 실제 들어온 돈**이 주문마다 센 1% 의 합과 같은지 본다.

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

struct Sim { http: reqwest::Client, url: String, fee: f64 }
struct Order { a: String, k: String, raw: Value }
impl Sim {
    async fn post(&self, path: &str, body: Value) -> (u16, Value) {
        let r = self.http.post(format!("{}{path}", self.url)).json(&body).send().await.unwrap();
        (r.status().as_u16(), r.json().await.unwrap_or(Value::Null))
    }
    async fn get(&self, path: &str) -> (u16, Value) {
        let r = self.http.get(format!("{}{path}", self.url)).send().await.unwrap();
        (r.status().as_u16(), r.json().await.unwrap_or(Value::Null))
    }
    async fn try_order(&self, item: &str, qty: i64, ship: bool) -> (u16, Value) {
        let mut b = json!({ "items": [{ "name": item, "qty": qty, "price": 1 }], "total": 1.0, "currency": "RVN" });
        if ship { b["ship_to"] = json!({ "name": "시험 손님", "phone": "010-0000-0000", "address": "시험시 시험로 1, 101호", "memo": "문 앞", "agree": true }); }
        self.post("/api/order", b).await
    }
    async fn order(&self, item: &str, qty: i64, ship: bool) -> Order {
        let (c, v) = self.try_order(item, qty, ship).await;
        assert_eq!(c, 200, "주문 실패: {v}");
        Order { a: v["address"].as_str().unwrap().into(), k: v["key"].as_str().unwrap_or("").into(), raw: v }
    }
    async fn state(&self, o: &Order) -> Value { self.get(&format!("/api/order-state?a={}&k={}", o.a, o.k)).await.1 }
}

fn pay(net: &Net, to: &str, rvn: f64) -> String { let t = net.b.cli(&["sendtoaddress", to, &rvn.to_string()]).as_str().unwrap().to_string(); net.wait_mempool(&t); t }
fn near(a: f64, b: f64) -> bool { (a - b).abs() < 1e-7 }

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "ravend regtest 두 대를 띄운다 — --features regtest-harness --ignored 로만"]
async fn shop_sale_end_to_end_on_regtest() {
    let root = std::env::temp_dir().join(format!("rv-shop-regtest-{}", std::process::id()));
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
    for _ in 0..10 { net.a.cli(&["sendtoaddress", &buyer, "3000"]); }
    net.mine(2);
    let fee_addr = net.b.cli(&["getnewaddress", "dev-fee"]).as_str().unwrap().to_string();
    std::env::set_var("RV_HARNESS_FEE_ADDRESS", &fee_addr);
    std::env::set_var("PLAYX_RAVEN_HOME", &net.a.home);

    let ((today, ymd), (later, _), (tomorrow_s, tomorrow)) = (day(0), day(7), day(1));
    let shop = json!({ "name": "모의 가게", "currency": "RVN", "pickup": true, "delivery": true, "menu": [
        { "name": "귤 5kg", "price": 100, "currency": "RVN" },
        { "name": "한정 1개", "price": 50, "currency": "RVN", "stock": 1 },
        { "name": "마지막 1개", "price": 50, "currency": "RVN", "stock": 1 },
        { "name": "사과 공동구매", "price": 200, "currency": "RVN", "stock": 3, "group": { "pickup": later, "deadline": today, "min": 2 } },
        { "name": "배 공동구매", "price": 300, "currency": "RVN", "stock": 50, "group": { "pickup": later, "deadline": today, "min": 5 } },
    ] });
    std::fs::write(net.a.home.join("shop.json"), shop.to_string()).unwrap();
    let s = h::Shop::open(shop.clone()).await;
    let mut sim = Sim { http: reqwest::Client::new(), url: s.url.clone(), fee: 0.0 };
    let desk = |s: &h::Shop| s.desk().unwrap();
    let find = |v: &Value, list: &str, a: &str| v[list].as_array().unwrap().iter().find(|o| o["order"] == a).cloned();

    println!("\n[1] 택배 주문: 주소 → 결제 → 송장 → 받았어요");
    let (c, v) = sim.post("/api/order", json!({ "items": [{ "name": "귤 5kg", "qty": 1 }], "total": 1.0, "currency": "RVN", "ship_to": { "name": "가", "phone": "1", "address": "", "agree": false } })).await;
    assert_eq!(c, 400, "빈 주소를 받았다: {v}");
    let o = sim.order("귤 5kg", 2, true).await;
    println!("  견적 {}", o.raw["quote"]);
    assert!(near(o.raw["quote"]["rvn"].as_f64().unwrap(), 200.0), "손님이 적은 값(1)이 아니라 가게 값이어야 한다: {}", o.raw);
    assert_eq!(sim.state(&o).await["state"], "waiting");
    assert!(find(&desk(&s), "orders", &o.a).is_none(), "안 낸 주문이 보낼 곳에 떴다");
    pay(&net, &o.a, 200.0);
    s.sweep(false).await;
    println!("  결제 뒤 {}", sim.state(&o).await["state"]);
    if sim.state(&o).await["state"] != "paid" { net.mine(1); s.sweep(false).await; }
    assert_eq!(sim.state(&o).await["state"], "paid");
    sim.fee += 2.0;
    assert_eq!(find(&desk(&s), "orders", &o.a).expect("보낼 곳에 없다")["ship"]["address"], "시험시 시험로 1, 101호");
    assert_ne!(sim.post("/api/order/got", json!({ "a": o.a, "k": o.k })).await.0, 200, "보내기 전에 받았어요가 됐다");
    h::desk_ship(&o.a, "우체국", "1234567890123", now()).unwrap();
    let st = sim.state(&o).await;
    assert!(st.to_string().contains("1234567890123"), "손님에게 송장이 안 보인다: {st}");
    let stranger = sim.get(&format!("/api/order-state?a={}", o.a)).await.1;
    assert!(!stranger.to_string().contains("1234567890123"), "남에게 송장이 보인다");
    assert_eq!(sim.post("/api/order/got", json!({ "a": o.a, "k": o.k })).await.0, 200);
    assert_eq!(sim.state(&o).await["state"], "done");
    println!("  ✔ 끝까지 감");

    println!("\n[2] 나눠 보냄 60+40");
    let o = sim.order("귤 5kg", 1, true).await;
    pay(&net, &o.a, 60.0); net.mine(1); s.sweep(false).await;
    println!("  60 만 왔을 때 {}", sim.state(&o).await["state"]);
    assert!(find(&desk(&s), "check", &o.a).is_some(), "모자란 돈이 확인할 곳에 없다");
    pay(&net, &o.a, 40.0); net.mine(1); s.sweep(false).await;
    assert_eq!(sim.state(&o).await["state"], "paid");
    assert!(find(&desk(&s), "check", &o.a).is_none());
    sim.fee += 1.0;
    println!("  ✔ 합쳐서 결제됨");

    println!("\n[3] 모자란 돈 40 → 판매자가 이대로 받기");
    let o = sim.order("귤 5kg", 1, true).await;
    pay(&net, &o.a, 40.0); net.mine(1); s.sweep(false).await;
    assert_ne!(sim.state(&o).await["state"], "paid", "모자란 돈이 결제됨이 됐다");
    s.accept(&o.a).await.unwrap();
    assert_eq!(sim.state(&o).await["state"], "paid");
    assert!(s.accept(&o.a).await.is_err(), "두 번 받아졌다");
    sim.fee += 40.0 * 1.0 / 99.0;
    println!("  ✔ 받은 만큼만 1%");

    let sent0 = h::fee_owed()["sent_total"].as_f64().unwrap();
    println!("\n[4] 늦게 온 돈 → 전액 환불");
    let late = sim.order("귤 5kg", 1, true).await;
    s.expire(&late.a);
    pay(&net, &late.a, 100.0); net.mine(1); s.sweep(false).await;
    println!("  상태 {}", sim.state(&late).await["state"]);
    assert_eq!(find(&desk(&s), "check", &late.a).expect("늦은 돈이 확인할 곳에 없다")["short"], false);
    let owed = h::fee_owed()["owed"].as_f64().unwrap();
    let back = net.b.cli(&["getnewaddress"]).as_str().unwrap().to_string();
    h::refund(&late.a, &back, 100.0, None).await.unwrap();
    assert!(near(h::fee_owed()["owed"].as_f64().unwrap() + h::fee_owed()["sent_total"].as_f64().unwrap(), owed + sent0), "받아 준 적 없는 돈을 환불했는데 다른 주문의 1% 가 깎였다");
    net.mine(1); s.sweep(false).await;
    assert!(find(&desk(&s), "check", &late.a).is_none(), "다 돌려준 돈이 목록에 남았다");
    assert!(s.accept(&late.a).await.is_err(), "돌려준 돈을 받아 줬다");
    println!("  ✔ 100 RVN 돌려줌 · 다른 주문의 1% 는 그대로");

    println!("\n[5] 공동구매 3개 한정: 네 번째는 거절, 대기 신청");
    let mut g = Vec::new();
    let slow = sim.order("한정 1개", 1, true).await;
    s.expire(&slow.a);
    s.drop_hold(&slow.a);
    let fast = sim.order("한정 1개", 1, true).await;
    pay(&net, &fast.a, 50.0); net.mine(1); s.sweep(false).await;
    assert_eq!(sim.state(&fast).await["state"], "paid");
    sim.fee += 0.5;
    pay(&net, &slow.a, 50.0); net.mine(1); s.sweep(false).await;
    println!("  다 팔린 뒤 늦게 온 돈: {:?}", s.accept(&slow.a).await);
    assert!(s.accept(&slow.a).await.is_err(), "하나뿐인 것을 두 번 팔았다");
    // 둘 다 제때 냈지만 먼저 주문한 쪽의 확인이 늦어 잡아 둔 것이 풀렸다 → 저절로 둘 다 팔리지 않는다.
    let (x, y) = { let x = sim.order("마지막 1개", 1, true).await; s.drop_hold(&x.a); (x, sim.order("마지막 1개", 1, true).await) };
    pay(&net, &x.a, 50.0); pay(&net, &y.a, 50.0); net.mine(1); s.sweep(false).await;
    println!("  마지막 하나를 둘이 냄: {} · {}", sim.state(&x).await["state"], sim.state(&y).await["state"]);
    assert_eq!(sim.state(&y).await["state"], "paid");
    assert_ne!(sim.state(&x).await["state"], "paid", "하나뿐인 것을 저절로 두 번 팔았다");
    assert_eq!(find(&desk(&s), "check", &x.a).expect("사장이 정할 곳에 없다")["gone"], true);
    sim.fee += 0.5;
    for _ in 0..3 { g.push(sim.order("사과 공동구매", 1, true).await); }
    let (c, v) = sim.try_order("사과 공동구매", 1, true).await;
    assert_eq!(c, 409, "넷째가 받아졌다: {v}");
    println!("  넷째: {}", v["error"]);
    for o in &g { pay(&net, &o.a, 200.0); }
    net.mine(1); s.sweep(false).await;
    for o in &g { assert_eq!(sim.state(o).await["state"], "paid"); sim.fee += 2.0; }
    let view = h::group_view(ymd, now()).unwrap();
    let it = view["items"].as_array().unwrap().iter().find(|i| i["item"] == "사과 공동구매").unwrap().clone();
    assert_eq!((it["paid_qty"].as_i64(), it["left"].as_i64()), (Some(3), Some(0)), "{it}");
    let (c, w) = sim.post("/api/wait", json!({ "item": "사과 공동구매", "qty": 1, "name": "대기", "contact": "010-1" })).await;
    assert_eq!(c, 200, "{w}");
    println!("  ✔ 3/3 확정 · 대기 {w}");

    println!("\n[6] 최소 수량 미달 → 환불 대기 → 환불");
    let o6 = sim.order("배 공동구매", 1, true).await;
    pay(&net, &o6.a, 300.0); net.mine(1); s.sweep(false).await;
    assert_eq!(sim.state(&o6).await["state"], "paid");
    sim.fee += 3.0;
    let view = h::group_view(tomorrow, now()).unwrap();
    let it = view["items"].as_array().unwrap().iter().find(|i| i["item"] == "배 공동구매").unwrap().clone();
    assert_eq!(it["refund_due"].as_array().unwrap().len(), 1, "{it}");
    let back = net.b.cli(&["getnewaddress"]).as_str().unwrap().to_string();
    let r = h::refund(&o6.a, &back, 300.0, None).await.unwrap();
    assert!(h::group_refunded(&o6.a, "배 공동구매").unwrap());
    net.wait_mempool(r["txid"].as_str().unwrap()); net.mine(1);
    assert!(near(net.b.cli(&["getreceivedbyaddress", &back]).as_f64().unwrap(), 300.0));
    assert!(near(r["dev_fee_back"].as_f64().unwrap(), 3.0), "환불한 매출의 1% 를 되돌린다: {r}");
    sim.fee -= 3.0;
    println!("  ✔ 손님이 300 RVN 돌려받음");

    println!("\n[6-2] 직원 환불도 그 판매의 1% 를 되돌린다");
    let os = sim.order("귤 5kg", 1, true).await;
    pay(&net, &os.a, 100.0); net.mine(1); s.sweep(false).await;
    assert_eq!(sim.state(&os).await["state"], "paid");
    let back = net.b.cli(&["getnewaddress"]).as_str().unwrap().to_string();
    let r = h::staff_pay(&os.a, &back, 100.0).await.unwrap();
    assert!(near(r["dev_fee_back"].as_f64().unwrap(), 1.0), "직원 환불에서 판매자가 취소된 판매의 1% 를 냈다: {r}");
    net.mine(1);
    println!("  ✔ 되돌림");

    println!("\n[7] 앱을 껐다 켠 사이 결제 + 다른 입금 120건");
    let o7 = sim.order("귤 5kg", 1, true).await;
    pay(&net, &o7.a, 100.0);
    let many: serde_json::Map<String, Value> = (0..120).map(|_| (net.a.cli(&["getnewaddress"]).as_str().unwrap().to_string(), json!(0.5))).collect();
    let t = net.b.cli(&["sendmany", "", &Value::Object(many).to_string()]).as_str().unwrap().to_string();
    net.wait_mempool(&t);
    net.mine(1);
    let s2 = h::Shop::open(shop.clone()).await;
    sim.url = s2.url.clone();
    s2.sweep(true).await;
    assert_eq!(sim.state(&o7).await["state"], "paid", "꺼져 있던 사이 낸 손님을 잃었다");
    sim.fee += 1.0;
    assert_ne!(sim.state(&x).await["state"], "paid", "사장이 정할 주문이 물건을 채우자 저절로 팔렸다");
    println!("  ✔ 찾아냄 · 물건을 채워도 사장이 정할 주문은 그대로");

    println!("\n[7-2] 결제한 뒤 이름 바꾸기·지우기·수량 줄이기 · 환불한 자리 → 기다리던 손님 · 같은 이름으로 다시 올리기");
    let mut shop3 = shop.clone();
    let persimmon = |stock: i64, price: i64| json!({ "name": "감 공동구매", "price": price, "currency": "RVN", "stock": stock, "info": { "origin": "상주" }, "group": { "pickup": later, "deadline": tomorrow_s, "min": 1 } });
    shop3["menu"].as_array_mut().unwrap().push(persimmon(2, 80));
    h::save_shop(shop3.clone()).unwrap();
    let s3 = h::Shop::open(shop3.clone()).await;
    sim.url = s3.url.clone();
    let (p1, p2) = (sim.order("감 공동구매", 1, true).await, sim.order("감 공동구매", 1, true).await);
    pay(&net, &p1.a, 80.0); pay(&net, &p2.a, 80.0); net.mine(1); s3.sweep(false).await;
    for o in [&p1, &p2] { assert_eq!(sim.state(o).await["state"], "paid"); sim.fee += 0.8; }
    let last = shop3["menu"].as_array().unwrap().len() - 1;
    let edit = |f: &dyn Fn(&mut Value)| { let mut n = shop3.clone(); f(&mut n); h::save_shop(n) };
    for (what, r) in [
        ("이름 바꾸기", edit(&|n| n["menu"][last]["name"] = json!("단감"))),
        ("지우기", edit(&|n| { n["menu"].as_array_mut().unwrap().pop(); })),
        ("1개로 줄이기", edit(&|n| n["menu"][last]["stock"] = json!(1))),
    ] { println!("  {what}: {r:?}"); assert!(r.is_err(), "결제한 분이 있는데 {what} 가 됐다"); }
    edit(&|n| n["menu"][last]["price"] = json!(90)).expect("값은 바꿀 수 있어야 한다");
    h::save_shop(shop3.clone()).unwrap();
    let (c, w) = sim.post("/api/wait", json!({ "item": "감 공동구매", "qty": 1, "name": "기다린 손님", "contact": "010-2" })).await;
    assert_eq!(c, 200, "{w}");
    let back = net.b.cli(&["getnewaddress"]).as_str().unwrap().to_string();
    h::refund(&p1.a, &back, 80.0, None).await.unwrap();
    // 표시를 따로 누르지 않아도 돌려준 자리가 난다(「들어온 주문」에서 환불하는 길).
    net.mine(1); sim.fee -= 0.8;
    let view = h::group_view(ymd, now()).unwrap();
    let it = view["items"].as_array().unwrap().iter().find(|i| i["item"] == "감 공동구매").unwrap().clone();
    assert_eq!(it["paid_qty"], 1, "돌려준 수량을 모인 수로 셌다: {it}");
    let (_, turn) = sim.get(&format!("/api/wait?id={}&k={}", w["id"], w["key"].as_str().unwrap())).await;
    println!("  기다리던 손님: {turn}");
    let (c, v) = sim.try_order("감 공동구매", 1, true).await;
    println!("  차례가 아닌 손님: {c} {}", v["error"]);
    assert_ne!(c, 200, "기다리던 손님 자리를 새 손님이 가져갔다");
    let (c, v) = sim.post("/api/order", json!({ "items": [{ "name": "감 공동구매", "qty": 1, "price": 1 }], "total": 1.0, "currency": "RVN", "wait": { "id": w["id"], "key": w["key"] },
        "ship_to": { "name": "기다린 손님", "phone": "010-0000-0000", "address": "시험시 시험로 1", "memo": "", "agree": true } })).await;
    assert_eq!(c, 200, "차례가 된 손님이 못 샀다: {v}");
    let p3 = Order { a: v["address"].as_str().unwrap().into(), k: v["key"].as_str().unwrap().into(), raw: v };
    pay(&net, &p3.a, 80.0); net.mine(1); s3.sweep(false).await;
    assert_eq!(sim.state(&p3).await["state"], "paid"); sim.fee += 0.8;
    println!("  ✔ 막을 것은 막고, 돌려준 자리는 기다리던 손님에게 갔다");

    pay(&net, &p2.a, 80.0); net.mine(1); s3.sweep(false).await;
    h::refund(&p2.a, &back, 80.0, None).await.unwrap(); net.mine(1);
    let view = h::group_view(ymd, now()).unwrap();
    let it = view["items"].as_array().unwrap().iter().find(|i| i["item"] == "감 공동구매").unwrap().clone();
    assert_eq!(it["paid_qty"], 2, "한 번 더 온 돈을 돌려줬는데 산 자리가 사라졌다: {it}");
    println!("  ✔ 두 번 낸 손님의 한 건을 돌려줘도 산 자리는 그대로");

    println!("\n[7-3] 매출장부: 판매·사장 환불·직원 환불 · 받은 때의 원화");
    let mut led = Value::Null;
    for _ in 0..20 {
        led = h::ledger_all(ymd - 1, tomorrow);
        if led["no_krw"] == 0 { break; }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    let rows = led["rows"].as_array().unwrap();
    let refunds: Vec<f64> = rows.iter().filter(|r| r["kind"] == "refund").map(|r| r["amount"].as_f64().unwrap()).collect();
    println!("  판매 {} · 환불 {refunds:?} · 원화 없는 줄 {} · 원화 합 {}", led["sales"], led["no_krw"], led["krw_then"]);
    assert_eq!(refunds.iter().filter(|a| near(**a, -300.0)).count(), 1, "사장 환불이 한 번 적혀야 한다");
    assert_eq!(refunds.iter().filter(|a| near(**a, -80.0)).count(), 1);
    assert!(!refunds.iter().any(|a| near(*a, -100.0)), "매출이 아니던 늦은 돈의 환불을 매출에서 뺐다");
    assert!(rows.iter().all(|r| r["kind"] != "value"), "가격 줄이 매출 줄로 보인다");
    let sheet = h::ledger_sheet(ymd - 1, tomorrow);
    println!("  엑셀 첫 판매 줄: {}", sheet.lines().nth(1).unwrap_or(""));
    let cols = sheet.lines().next().unwrap().split(',').count();
    assert!(sheet.lines().skip(1).filter(|l| !l.contains('/')).all(|l| l.split(',').count() == cols), "칸 수가 다르다");

    println!("\n[8] 1% 가 이미 같은 거래로 간 결제 · 99% 만 보내 건너뛰려는 결제");
    let o8 = sim.order("귤 5kg", 1, true).await;
    net.b.cli(&["sendmany", "", &json!({ o8.a.clone(): 99.0, fee_addr.clone(): 1.0 }).to_string()]);
    let o9 = sim.order("귤 5kg", 1, true).await;
    pay(&net, &o9.a, 99.0);
    net.mine(1); s2.sweep(false).await;
    assert_eq!((sim.state(&o8).await["state"].clone(), sim.state(&o9).await["state"].clone()), (json!("paid"), json!("paid")));
    sim.fee += 1.0; // o9 만
    println!("  ✔ 두 번 떼지 않고, 건너뛰지도 못함");

    println!("\n[9] 손님 질문 → 답");
    let (c, q) = sim.post("/api/question", json!({ "text": "언제 보내 주세요?", "item": "귤 5kg" })).await;
    assert_eq!(c, 200, "{q}");
    let id = desk(&s2)["asks"][0]["id"].as_i64().unwrap();
    h::desk_answer(id, "내일 보내요", now()).unwrap();
    let v = sim.get(&format!("/api/question?id={}&k={}", q["id"], q["key"].as_str().unwrap())).await.1;
    assert!(v.to_string().contains("내일 보내요"), "{v}");
    println!("  ✔ 답이 보임");

    println!("\n[10] 대표 몫 1%");
    let sent = h::fee_owed()["sent_total"].as_f64().unwrap();
    let mut owed = h::fee_owed()["owed"].as_f64().unwrap();
    // 1% 는 그때 가격을 물어본 뒤에 적힌다(뒤에서 돈다). 마지막 결제 몫이 적힐 때까지 기다린다.
    for _ in 0..60 {
        if (owed + sent - sim.fee).abs() < 1e-6 { break; }
        tokio::time::sleep(Duration::from_millis(500)).await;
        owed = h::fee_owed()["owed"].as_f64().unwrap();
    }
    println!("  환불할 때 같이 나간 몫 {sent}");
    println!("  장부 {owed} · 주문마다 센 합 {:.8}", sim.fee);
    assert!((owed + sent - sim.fee).abs() < 1e-6, "1% 합이 안 맞는다");
    // 앞선 보내기가 「나갔는지 모름」으로 남았는데 실제로는 나갔다 → 지갑 기록에서 찾아 그만큼 빼고 나머지만.
    net.a.cli(&["sendtoaddress", &fee_addr, "0.5", "RavenVault Desktop 개발비"]);
    let marker = net.a.home.join("payouts/devfee.pending");
    std::fs::create_dir_all(marker.parent().unwrap()).unwrap();
    std::fs::write(&marker, format!("old\n{}", json!({ "owed": 0.5, "address": fee_addr }))).unwrap();
    assert!(Command::new("touch").args(["-A", "-002000", marker.to_str().unwrap()]).status().unwrap().success());
    net.mine(1);
    owed -= 0.5;
    // 지갑을 잠근다 → 암호 없이 누르면 실패 → 그래도 다음에 암호를 넣으면 나간다.
    net.a.cli(&["encryptwallet", PASS]);
    std::thread::sleep(Duration::from_secs(4));
    net.a.start();
    println!("  잠긴 채(암호 없이): {:?}", h::fee_pay(None).await.err());
    assert!(near(h::fee_owed()["owed"].as_f64().unwrap(), owed + 0.5), "안 나갔는데 장부가 줄었다");
    let before = net.b.cli(&["getreceivedbyaddress", &fee_addr]).as_f64().unwrap();
    let r = h::fee_pay(Some(PASS)).await.expect("암호를 넣었는데 안 나갔다");
    let t = Instant::now();
    while net.a.cli(&["getconnectioncount"]).as_i64() == Some(0) && t.elapsed() < Duration::from_secs(60) { std::thread::sleep(Duration::from_millis(500)); }
    net.mine(1);
    let got = net.b.cli(&["getreceivedbyaddress", &fee_addr]).as_f64().unwrap();
    println!("  보냄 {r} · 대표 주소에 들어온 돈 {got} (그 자리에서 간 1 · 앞서 간 것 포함)");
    assert!(near(got - before, owed) && near(before, 1.5 + sent));
    assert!(near(h::fee_owed()["owed"].as_f64().unwrap(), 0.0));

    println!("\n[11] 안 나간 보내기 표지: 지갑이 잠겨 있어도 풀린다 · 다른 지갑 것은 두고 알린다");
    assert_eq!(net.a.cli(&["getwalletinfo"])["unlocked_until"].as_i64(), Some(0), "잠긴 지갑이어야 한다");
    let old = |v: Value| {
        std::fs::write(&marker, format!("old\n{v}")).unwrap();
        assert!(Command::new("touch").args(["-A", "-002000", marker.to_str().unwrap()]).status().unwrap().success());
    };
    old(json!({ "owed": 0.777, "address": fee_addr, "wallet": "other" }));
    h::look_at_stuck().await;
    assert!(marker.exists() && h::fee_owed()["other_wallet"] == true);
    old(json!({ "owed": 0.777, "address": fee_addr }));
    h::look_at_stuck().await;
    assert!(marker.exists(), "한 번 보고 풀었다");
    tokio::time::sleep(Duration::from_secs(31)).await;
    h::look_at_stuck().await;
    assert!(!marker.exists() && h::fee_owed()["other_wallet"] == false);
    println!("  ✔ 풀림");
    println!("\n모두 통과");
}
