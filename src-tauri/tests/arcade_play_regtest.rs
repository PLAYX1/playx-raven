//! 12-17 한 판 결제 · 결제 QR 「안 나감」 판단 — **regtest(가짜 사슬)** 끝까지. 메인넷·실제 지갑·공개 릴레이 없음.
//!
//! cargo test --features regtest-harness --test arcade_play_regtest -- --ignored --nocapture
//!
//! 지키는 것: ① 어떤 경우에도 한 번 누름에 거래는 하나 ② 모르면 「안 나갔다」고 하지 않는다 ③ 낸 판은 게임이 받을 때까지 남는다
//! ④ 확인 창에 보인 수수료 = 실제로 나간 수수료 ⑤ 준비 번호 없이는(또는 잠금·지갑 바뀜 뒤에는) 나가지 않는다 ⑥ 밀려나거나 버려진 거래가 영영 막지 않는다
use playx_raven_lib::regtest_harness as h;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::process::Command;
use std::time::{Duration, Instant, SystemTime};

const PASS: &str = "synthetic-regtest-only-pass";
fn bin() -> PathBuf { std::env::var("RV_REGTEST_BIN").map(PathBuf::from).unwrap_or_else(|_| PathBuf::from("/Applications/Raven-Qt.app/Contents/MacOS")) }
struct Node { root: PathBuf, rpc: u16 }
impl Node {
    fn args(&self) -> Vec<String> { vec!["-regtest".into(), format!("-datadir={}", self.root.join("node").display()), format!("-rpcport={}", self.rpc)] }
    fn start(extra: &[&str]) -> Self {
        let root = std::env::temp_dir().join(format!("rv-play-regtest-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let n = Node { rpc: 22000 + (std::process::id() % 15000) as u16, root };
        std::fs::create_dir_all(n.root.join("node")).unwrap();
        n.up(extra);
        let (net, home) = (n.root.join("node/regtest"), n.root.join("home"));
        std::fs::write(net.join("raven.conf"), format!("rpcport={}\n", n.rpc)).unwrap();
        std::fs::create_dir_all(&home).unwrap();
        std::fs::write(home.join("raven-datadir.txt"), net.display().to_string()).unwrap();
        std::env::set_var("PLAYX_RAVEN_HOME", &home);
        n
    }
    fn up(&self, extra: &[&str]) {
        let mut a = self.args();
        a.extend(["-server", "-listen=0", "-connect=0", "-dnsseed=0", "-discover=0", "-upnp=0", "-fallbackfee=0.01", "-printtoconsole=0", "-daemon"].iter().chain(extra).map(|s| s.to_string()));
        let t = Instant::now();
        // 앞 노드가 자료 폴더 잠금을 놓을 때까지 몇 번 다시 켠다.
        while self.try_cli(&["getblockcount"]).is_err() {
            assert!(t.elapsed() < Duration::from_secs(90), "RPC 가 안 열림");
            let _ = Command::new(bin().join("ravend")).args(&a).output().expect("ravend 실행");
            std::thread::sleep(Duration::from_millis(1500));
        }
    }
    fn down(&self) {
        let _ = self.try_cli(&["stop"]);
        let t = Instant::now();
        while self.try_cli(&["getblockcount"]).is_ok() { assert!(t.elapsed() < Duration::from_secs(60)); std::thread::sleep(Duration::from_millis(300)); }
        std::thread::sleep(Duration::from_secs(2));
    }
    /// 다시 켜면서 대기 거래를 비운다(지갑은 그 거래를 알지만 장부 대기열에는 없다).
    fn forget_mempool(&self) { self.down(); let _ = std::fs::remove_file(self.root.join("node/regtest/mempool.dat")); self.up(&["-walletbroadcast=0"]); }
    fn try_cli(&self, args: &[&str]) -> Result<Value, String> {
        let out = Command::new(bin().join("raven-cli")).args(self.args()).args(args).output().map_err(|e| e.to_string())?;
        if !out.status.success() { return Err(String::from_utf8_lossy(&out.stderr).trim().into()); }
        let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
        Ok(serde_json::from_str(&s).unwrap_or(Value::String(s)))
    }
    fn cli(&self, args: &[&str]) -> Value { self.try_cli(args).unwrap_or_else(|e| panic!("raven-cli {args:?}: {e}")) }
    fn new_addr(&self) -> String { self.cli(&["getnewaddress"]).as_str().unwrap().into() }
    fn mine(&self, blocks: u32, to: &str) { self.cli(&["generatetoaddress", &blocks.to_string(), to]); }
    fn mempool(&self) -> usize { self.cli(&["getrawmempool"]).as_array().unwrap().len() }
    fn paid(&self, txid: &str, addr: &str) -> i64 {
        let raw = self.cli(&["getrawtransaction", txid, "1"]);
        raw["vout"].as_array().unwrap().iter().filter(|o| o["scriptPubKey"]["addresses"][0] == addr).map(|o| (o["value"].as_f64().unwrap() * 1e8).round() as i64).sum()
    }
    /// 그 거래가 쓰던 동전을 다른 곳(`to`)으로 쓴 거래를 장부에 올린다.
    fn double_spend(&self, hex: &str, to: &str) {
        let d = self.cli(&["decoderawtransaction", hex]);
        let mut sum = 0.0;
        let vin: Vec<Value> = d["vin"].as_array().unwrap().iter().map(|i| {
            let o = self.cli(&["gettxout", i["txid"].as_str().unwrap(), &i["vout"].to_string()]);
            sum += o["value"].as_f64().unwrap();
            json!({ "txid": i["txid"], "vout": i["vout"] })
        }).collect();
        let raw = self.cli(&["createrawtransaction", &json!(vin).to_string(), &json!({ to: format!("{:.8}", sum - 0.05) }).to_string()]);
        let s = self.cli(&["signrawtransaction", raw.as_str().unwrap()]);
        self.cli(&["sendrawtransaction", s["hex"].as_str().unwrap()]);
    }
    fn hex(&self, txid: &str) -> String { self.cli(&["gettransaction", txid])["hex"].as_str().unwrap().into() }
    fn file(&self, name: &str) -> PathBuf { self.root.join("home/payouts").join(name) }
    fn age(&self, name: &str, secs: u64) { std::fs::File::options().write(true).open(self.file(name)).unwrap().set_modified(SystemTime::now() - Duration::from_secs(secs)).unwrap(); }
    fn done_of(&self, lane: &str, txid: &str) -> Option<String> { std::fs::read_dir(self.file("")).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).find(|n| n.starts_with(lane) && n.ends_with(".done") && std::fs::read(self.file(n)).unwrap().starts_with(txid.as_bytes())) }
    /// 「보냈는데 답을 못 받고 꺼졌다」: 영수증·이용권을 지우고 기록만 남긴 상태로 되돌린다(앱이 쓰던 글 그대로). 기록에 적힌 내용을 돌려준다.
    fn lose_answer(&self, lane: &str, txid: &str) -> (String, Value) {
        let done = self.done_of(lane, txid).expect("영수증");
        let bytes = std::fs::read(self.file(&done)).unwrap();
        let id = done.trim_end_matches(".done")[lane.len() + 1..].to_string();
        std::fs::remove_file(self.file(&done)).unwrap();
        let mut p = id.clone().into_bytes(); p.push(b'\n'); p.extend(&bytes[65..]);
        std::fs::write(self.file(&format!("{lane}.pending")), p).unwrap();
        for e in std::fs::read_dir(self.file("")).unwrap().flatten() { if e.path().extension().is_some_and(|x| x == "ticket") { std::fs::remove_file(e.path()).unwrap(); } }
        (id, serde_json::from_slice(&bytes[65..]).unwrap())
    }
    /// 서명까지 마치고 기록한 뒤, 보내기 직전에 앱이 꺼진 상태.
    fn die_before_send(&self, lane: &str, from: &Value) -> String {
        let outs = json!({ from["bill"]["pay_to"].as_str().unwrap(): format!("{:.8}", from["seller"].as_f64().unwrap() / 1e8), from["fee_to"].as_str().unwrap(): format!("{:.8}", from["fee"].as_f64().unwrap() / 1e8) });
        let raw = self.cli(&["createrawtransaction", "[]", &outs.to_string()]);
        let f = self.cli(&["fundrawtransaction", raw.as_str().unwrap()]);
        let s = self.cli(&["signrawtransaction", f["hex"].as_str().unwrap()]);
        let txid = self.cli(&["decoderawtransaction", s["hex"].as_str().unwrap()])["txid"].as_str().unwrap().to_string();
        let mut k = from.clone();
        k["hex"] = s["hex"].clone(); k["txid"] = json!(txid);
        std::fs::write(self.file(&format!("{lane}.pending")), format!("{}\n{k}", &txid[..32])).unwrap();
        txid
    }
}
impl Drop for Node {
    fn drop(&mut self) {
        let _ = self.try_cli(&["stop"]);
        std::thread::sleep(Duration::from_secs(3));
        let _ = std::fs::remove_dir_all(&self.root);
    }
}
fn s<'a>(v: &'a Value, k: &str) -> &'a str { v[k].as_str().unwrap_or_else(|| panic!("{k}: {v}")) }
async fn ready(b: &h::ArcadeBill) -> Value { let q = h::arcade_quote(b).await.expect("준비"); assert_eq!(q["state"], "ready", "{q}"); q }
/// 사람이 확인 창에서 누른 것까지.
async fn buy(b: &h::ArcadeBill) -> Value { let q = ready(b).await; h::arcade_pay(s(&q, "token"), None).await.expect("보내기") }
async fn state(b: &h::ArcadeBill) -> (String, Value) { let q = h::arcade_quote(b).await.expect("준비"); (s(&q, "state").into(), q) }

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "ravend regtest 를 띄운다 — --features regtest-harness --ignored 로만"]
async fn play_payment_end_to_end_on_regtest() {
    // 남의 주소(결제 QR 은 내 주소로 내지 않는다) — 다른 지갑 파일에서 만든다.
    let n = Node::start(&["-wallet=other.dat"]);
    let foreign = n.new_addr();
    n.down(); n.up(&[]);
    let (seller, seller2, fee, miner) = (n.new_addr(), n.new_addr(), n.new_addr(), n.new_addr());
    std::env::set_var("RV_HARNESS_FEE_ADDRESS", &fee);
    let game = |id: &str, to: &str| h::ArcadeBill { kind: "play".into(), key: format!("{to}/{id}"), item: String::new(), title: id.into(), doc: format!("Qm{id}"), pay_to: to.into(), price: 100_000_000 };
    let (a, b, c) = (game("aa", &seller), game("bb", &seller), game("cc", &seller2));

    println!("[1] 잔액 부족 → 안 나갔다고 말하고 막히지 않는다");
    let e = h::arcade_quote(&a).await.unwrap_err();
    assert!(e.contains("나가지 않았어요"), "{e}");
    n.mine(110, &miner);

    println!("[2] 수수료는 어림이 아니라 그 거래의 값 · 한 거래에 99% + 1%");
    let q = ready(&a).await;
    assert_eq!(n.mempool(), 0, "준비는 보내지 않는다");
    let r = h::arcade_pay(s(&q, "token"), None).await.unwrap();
    let t1 = s(&r, "txid").to_string();
    let net = (-n.cli(&["gettransaction", &t1])["fee"].as_f64().unwrap() * 1e8).round() as u64;
    assert_eq!((s(&q, "net"), s(&q, "total")), (net.to_string().as_str(), (100_000_000 + net).to_string().as_str()));
    assert_eq!((n.paid(&t1, &seller), n.paid(&t1, &fee)), (99_000_000, 1_000_000));
    assert!(!n.cli(&["gettransaction", &t1]).to_string().contains("rv-arcade"), "메모도 남기지 않는다");

    println!("[3] 게임이 받았다고 하기 전에는 몇 번을 물어도 그 판을 돌려준다 · 다른 게임과 섞이지 않는다");
    for _ in 0..3 { let (st, q) = state(&a).await; assert_eq!((st.as_str(), s(&q, "txid")), ("ticket", t1.as_str())); }
    assert_eq!(state(&b).await.0, "ready");
    h::arcade_ack(&b, &t1).unwrap(); h::arcade_ack(&a, &"ab".repeat(32)).unwrap();
    assert_eq!(state(&a).await.0, "ticket", "다른 게임·다른 거래의 수신 확인으로 지워지지 않는다");
    h::arcade_ack(&a, &t1).unwrap();
    assert_eq!(n.mempool(), 1);

    println!("[4] 준비 번호는 한 번만 · 새로 준비하면 앞 번호는 무효 · 지어낸 번호도");
    let (q1, q2) = (ready(&a).await, ready(&a).await);
    assert!(h::arcade_pay(s(&q1, "token"), None).await.is_err());
    let (x, y) = tokio::join!(h::arcade_pay(s(&q2, "token"), None), h::arcade_pay(s(&q2, "token"), None));
    assert!(x.is_ok() != y.is_ok(), "{x:?} {y:?}");
    assert!(h::arcade_pay(s(&q2, "token"), None).await.is_err() && h::arcade_pay(&"0".repeat(32), None).await.is_err());
    assert_eq!(n.mempool(), 2);
    let t2 = s(x.as_ref().or(y.as_ref()).unwrap(), "txid").to_string();

    println!("[5] 확인 창이 열린 사이 한 번이라도 잠겼으면 보내지 않는다");
    h::arcade_ack(&a, &t2).unwrap();
    let q = ready(&a).await;
    h::app_lock_cycle();
    let e = h::arcade_pay(s(&q, "token"), None).await.unwrap_err();
    assert!(e.contains("잠겨"), "{e}");
    assert_eq!(n.mempool(), 2);

    println!("[6] 보냈는데 답을 못 받고 꺼졌다 → 그 판을 돌려준다(다시 내지 않는다)");
    let t3 = s(&buy(&a).await, "txid").to_string();
    let (_, kept) = n.lose_answer(&h::arcade_lane(&a), &t3);
    let (st, q) = state(&a).await;
    assert_eq!((st.as_str(), s(&q, "txid"), n.mempool()), ("ticket", t3.as_str(), 3));
    h::arcade_ack(&a, &t3).unwrap();

    println!("[7] 서명까지 하고 보내기 직전에 꺼졌다 → 같은 거래를 다시 전한다");
    let t4 = n.die_before_send(&h::arcade_lane(&a), &kept);
    let q = ready(&a).await;
    assert_eq!(q["again"], true);
    let r = h::arcade_pay(s(&q, "token"), None).await.unwrap();
    assert_eq!((s(&r, "txid"), r["again"].as_bool(), n.mempool()), (t4.as_str(), Some(true), 4));
    h::arcade_ack(&a, &t4).unwrap();

    println!("[8] 그 거래가 쓰려던 동전을 다른 거래가 먼저 썼다 → 모른다(거래 번호와 함께) → 60번 확인되면 닫고 다시 낼 수 있다");
    n.mine(1, &miner);
    let t5 = n.die_before_send(&h::arcade_lane(&a), &kept);
    let k: Value = serde_json::from_str(std::fs::read_to_string(n.file(&format!("{}.pending", h::arcade_lane(&a)))).unwrap().split_once('\n').unwrap().1).unwrap();
    n.double_spend(s(&k, "hex"), &miner);
    let e = h::arcade_pay(s(&ready(&a).await, "token"), None).await.unwrap_err();
    assert!(e.starts_with("SENT_UNKNOWN") && e.ends_with(&t5), "{e}");
    n.mine(30, &miner);
    assert!(ready(&a).await["again"] == true);
    n.mine(31, &miner);
    assert_eq!(ready(&a).await["again"], false, "새로 낼 수 있다");

    println!("[9] 노드가 꺼졌을 때 → 안 나갔고 막히지 않는다");
    let q = ready(&a).await;
    n.down();
    assert!(h::arcade_quote(&a).await.is_err());
    let e = h::arcade_pay(s(&q, "token"), None).await.unwrap_err();
    assert!(!e.starts_with("SENT_UNKNOWN"), "{e}");
    assert!(!n.file(&format!("{}.pending", h::arcade_lane(&a))).exists());
    n.up(&[]);

    println!("[10] 버려진 거래 → 모른다(번호와 함께) → 14일 뒤에는 닫는다");
    let t6 = s(&buy(&a).await, "txid").to_string();
    n.lose_answer(&h::arcade_lane(&a), &t6);
    n.forget_mempool();
    n.cli(&["abandontransaction", &t6]);
    let (st, q) = state(&a).await;
    assert_eq!((st.as_str(), s(&q, "txid")), ("unsure", t6.as_str()));
    n.age(&format!("{}.pending", h::arcade_lane(&a)), 13 * 86400);
    assert_eq!(state(&a).await.0, "unsure");
    n.age(&format!("{}.pending", h::arcade_lane(&a)), 15 * 86400);
    assert_eq!(state(&a).await.0, "ready");
    n.down(); n.up(&[]);

    println!("[11] 예전 판이 남긴 기록(거래 번호·지갑 없음) → 거래 600줄 뒤에 묻혀 있어도 찾는다 · 못 찾으면 그 판매자 것만 막는다");
    let old = |cid: &str| json!(["arcade", cid, seller, 99_000_000u64, fee, 1_000_000u64]);
    std::fs::write(n.file("arcade.pending"), format!("old-1\n{}", old(&a.doc))).unwrap();
    n.age("arcade.pending", 600);
    assert_eq!(state(&a).await.0, "unsure");
    assert_eq!(state(&b).await.0, "unsure", "같은 판매자의 다른 게임(고쳐 올린 것일 수 있다)");
    assert_eq!(state(&c).await.0, "ready", "다른 판매자의 게임은 막지 않는다");
    let outs = json!({ &seller: "0.99000000", &fee: "0.01000000" });
    let lost = h::rpc("sendmany", json!(["", outs])).await.unwrap();
    // 결제 QR 도 같은 600줄 앞에 하나
    let (qr, qr_gone, price) = ("0123456789abcdef", "fedcba9876543210", 200_000_000u64);
    let wid = { let w = n.cli(&["getwalletinfo"]); format!("{} {}", w["hdseedid"].as_str().or(w["hdmasterkeyid"].as_str()).unwrap(), w["txcount"]) };
    let leave = |r: &str, mark: Option<&str>| {
        std::fs::write(n.file(&format!("payqr-{r}.pending")), format!("{r}\n{}", json!(["payqr", foreign, price, "TESTCOIN"]))).unwrap();
        n.age(&format!("payqr-{r}.pending"), 1200);
        let long_ago = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap().as_secs() - 600;
        std::fs::write(n.file(&format!("payqr-{r}.notfound")), long_ago.to_string()).unwrap();
        let w = n.file(&format!("payqr-{r}.wallet"));
        match mark { Some(m) => std::fs::write(w, m).unwrap(), None => { let _ = std::fs::remove_file(w); } }
    };
    let qr_tx = n.cli(&["sendtoaddress", &foreign, "2"]);
    for _ in 0..6 { n.mine(100, &miner); }
    let (st, q) = state(&a).await;
    assert_eq!((st.as_str(), &q["txid"]), ("ticket", &lost));
    h::arcade_ack(&a, s(&q, "txid")).unwrap();
    assert!(!n.file("arcade.pending").exists());
    assert_eq!((state(&a).await.0.as_str(), state(&b).await.0.as_str()), ("ready", "ready"));

    println!("[12] 결제 QR: 600줄 앞의 결제를 찾는다 · 다른 지갑·모르는 지갑이면 「안 나갔다」고 하지 않는다");
    leave(qr, Some(&wid));
    let r = h::pay_qr_check(&foreign, price, qr, "TESTCOIN").await.unwrap();
    assert_eq!((r["state"].as_str(), &r["txid"]), (Some("sent"), &qr_tx));
    let other = format!("{} 1", "ab".repeat(20));
    for m in [None, Some(other.as_str())] {
        leave(qr_gone, m);
        assert_eq!(h::pay_qr_check(&foreign, price, qr_gone, "TESTCOIN").await.unwrap()["state"], "unknown", "{m:?}");
        assert!(h::pay_qr(&foreign, price, qr_gone, "TESTCOIN").await.unwrap_err().starts_with("PAYQR_UNSURE"));
    }
    leave(qr_gone, Some(&wid));
    assert_eq!(h::pay_qr_check(&foreign, price, qr_gone, "TESTCOIN").await.unwrap()["state"], "unsent", "같은 지갑 · 끝까지 봤는데 없다");
    h::pay_qr(&foreign, price, qr_gone, "TESTCOIN").await.expect("다시 낼 수 있다");
    assert!(n.file(&format!("payqr-{qr_gone}.wallet")).exists(), "보내기 전에 지갑을 적는다");

    println!("[13] 지갑이 바뀌면 준비한 것을 보내지 않는다");
    n.mine(1, &miner);
    let q = ready(&a).await;
    n.down(); n.up(&["-wallet=other.dat"]);
    let e = h::arcade_pay(s(&q, "token"), None).await.unwrap_err();
    assert!(e.contains("지갑이 바뀌어"), "{e}");
    n.down(); n.up(&[]);
    assert_eq!(n.mempool(), 0);

    println!("[14] 암호 걸린 지갑 — 같은 확인으로 암호만 다시 넣을 수 있다");
    let _ = n.try_cli(&["encryptwallet", PASS]);
    std::thread::sleep(Duration::from_secs(4));
    n.up(&[]);
    let q = ready(&a).await;
    for pass in [None, Some("wrong".to_string())] {
        let e = h::arcade_pay(s(&q, "token"), pass).await.unwrap_err();
        assert!(e.contains("암호") && !e.starts_with("SENT_UNKNOWN"), "{e}");
    }
    h::arcade_pay(s(&q, "token"), Some(PASS.into())).await.expect("암호로 한 판");
    assert_eq!((n.mempool(), n.cli(&["getwalletinfo"])["unlocked_until"].as_i64()), (1, Some(0)), "끝나면 다시 잠근다");
    println!("모두 통과");
}
