//! 12-17 게임 안 아이템 결제 — **regtest(가짜 사슬)** 끝까지. 메인넷·실제 지갑·공개 릴레이 없음.
//!
//! cargo test --features regtest-harness --test game_items_regtest -- --ignored --nocapture
//!
//! ① 한 거래에 판매자 99% + 이용료 1% ② 이미 산 것·동시에 두 번 → 거래는 하나 ③ 앱을 다시 켠 것처럼 파일에서만 되살리기
//! ④ 영수증은 있는데 확인이 안 되면 「미보유」가 아니라 「확인 못 함」 — 다시 팔지 않는다 ⑤ 밀려난 거래는 60번 확인되면 닫고, 버려진 거래는 날짜로 닫지 않는다 ⑥ 다른 지갑을 열어도 산 것은 쓴다
use playx_raven_lib::regtest_harness as h;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::process::Command;
use std::time::{Duration, Instant, SystemTime};

const KEY: &str = "RTestSe11erAddressForKeyOn1yxxxxx/star-run";
const PASS: &str = "synthetic-regtest-only-pass";
fn bin() -> PathBuf { std::env::var("RV_REGTEST_BIN").map(PathBuf::from).unwrap_or_else(|_| PathBuf::from("/Applications/Raven-Qt.app/Contents/MacOS")) }
struct Node { root: PathBuf, rpc: u16 }
impl Node {
    fn args(&self) -> Vec<String> { vec!["-regtest".into(), format!("-datadir={}", self.root.join("node").display()), format!("-rpcport={}", self.rpc)] }
    fn start(extra: &[&str]) -> Self {
        let root = std::env::temp_dir().join(format!("rv-items-regtest-{}", std::process::id()));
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
        self.forget_play(txid);
        (id, serde_json::from_slice(&bytes[65..]).unwrap())
    }
    /// 「낸 한 판」 기록을 지운다(적기 전에 꺼진 상태).
    fn forget_play(&self, txid: &str) { for e in std::fs::read_dir(self.file("")).unwrap().flatten() { if e.file_name().to_string_lossy().ends_with(&format!("{txid}.json")) { std::fs::remove_file(e.path()).unwrap(); } } }
    /// 서명까지 마치고 기록한 뒤, 보내기 직전에 앱이 꺼진 상태.
    fn die_before_send(&self, lane: &str, from: &Value) -> String {
        let outs = json!({ from["bill"]["pay_to"].as_str().unwrap(): format!("{:.8}", from["seller"].as_f64().unwrap() / 1e8), from["fee_to"].as_str().unwrap(): format!("{:.8}", from["fee"].as_f64().unwrap() / 1e8) });
        let raw = self.cli(&["createrawtransaction", "[]", &outs.to_string()]);
        let f = self.cli(&["fundrawtransaction", raw.as_str().unwrap()]);
        let s = self.cli(&["signrawtransaction", f["hex"].as_str().unwrap()]);
        let txid = self.cli(&["decoderawtransaction", s["hex"].as_str().unwrap()])["txid"].as_str().unwrap().to_string();
        let mut k = from.clone();
        k["hex"] = s["hex"].clone(); k["txid"] = json!(txid); k["net"] = json!((f["fee"].as_f64().unwrap() * 1e8).round() as u64);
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
async fn game_item_payment_end_to_end_on_regtest() {
    let n = Node::start(&[]);
    let (seller, fee, miner) = (n.new_addr(), n.new_addr(), n.new_addr());
    std::env::set_var("RV_HARNESS_FEE_ADDRESS", &fee);
    let item = |id: &str, price: u64| h::ArcadeBill { kind: "item".into(), key: KEY.into(), item: id.into(), title: id.into(), doc: "QmDoc".into(), pay_to: seller.clone(), price };
    let sword = item("gold-sword", 150_000_000);
    let ids = |v: &Value| v["unsure"].as_array().unwrap().iter().map(|x| x["id"].as_str().unwrap().to_string()).collect::<Vec<_>>();

    println!("[1] 잔액이 없을 때");
    let e = h::arcade_quote(&sword).await.unwrap_err();
    assert!(e.contains("나가지 않았어요"), "{e}");
    assert_eq!(h::arcade_owned(KEY, &["gold-sword"]).await, json!({ "owned": [], "unsure": [] }));
    n.mine(110, &miner);

    println!("[2] 사기 — 한 거래에 99% + 1%");
    let r = buy(&sword).await;
    let txid = s(&r, "txid").to_string();
    assert_eq!((n.paid(&txid, &seller), n.paid(&txid, &fee)), (148_500_000, 1_500_000));
    let raw = n.cli(&["getrawtransaction", &txid, "1"]);
    assert_eq!(raw["vout"].as_array().unwrap().len(), 3, "판매자 · 이용료 · 잔돈뿐");
    assert!(!raw["vout"].as_array().unwrap().iter().any(|o| o["scriptPubKey"]["type"] == "nulldata"), "공개 장부에는 무엇을 샀는지 없다");

    println!("[3] 이미 산 것 · 동시에 두 번");
    let (st, q) = state(&sword).await;
    assert_eq!((st.as_str(), s(&q, "txid")), ("owned", txid.as_str()));
    let lv = item("level-2", 50_000_000);
    let (q1, q2) = tokio::join!(h::arcade_quote(&lv), h::arcade_quote(&lv));
    let (t1, t2) = (q1.unwrap()["token"].as_str().unwrap().to_string(), q2.unwrap()["token"].as_str().unwrap().to_string());
    let (x, y) = tokio::join!(h::arcade_pay(&t1, None), h::arcade_pay(&t2, None));
    assert!(x.is_ok() != y.is_ok(), "{x:?} {y:?}");
    assert_eq!(n.mempool(), 2, "동시에 눌러도 거래는 하나");

    println!("[4] 되살리기 — 파일과 노드에서만 · 한 번에 묶어 · 다른 판매자의 같은 이름과 섞이지 않는다");
    assert_eq!(h::arcade_owned(KEY, &["gold-sword", "level-2", "shield"]).await["owned"], json!(["gold-sword", "level-2"]));
    assert_eq!(h::arcade_owned("ROther/star-run", &["gold-sword"]).await["owned"], json!([]));

    println!("[5] 보냈는데 답을 못 받고 꺼졌다 → 가진 것으로 되살린다");
    let shield = item("shield", 50_000_000);
    let t = s(&buy(&shield).await, "txid").to_string();
    n.lose_answer(&h::arcade_lane(&shield), &t);
    assert_eq!(h::arcade_owned(KEY, &["shield"]).await["owned"], json!(["shield"]));
    assert_eq!((state(&shield).await.1["txid"].as_str(), n.mempool()), (Some(t.as_str()), 3));

    println!("[6] 영수증의 거래가 이 지갑에 없다 · 영수증을 읽지 못한다 → 「확인 못 함」 · 다시 팔지 않는다");
    let (fake, torn) = (item("fake", 50_000_000), item("torn", 50_000_000));
    std::fs::write(n.file(&format!("{}-x.done", h::arcade_lane(&fake))), format!("{}\n[]", "ab".repeat(32))).unwrap();
    std::fs::write(n.file(&format!("{}-x.done", h::arcade_lane(&torn))), "??").unwrap();
    let o = h::arcade_owned(KEY, &["fake", "torn", "gold-sword"]).await;
    assert_eq!((ids(&o), &o["owned"], &o["unsure"][0]["txid"]), (vec!["fake".into(), "torn".into()], &json!(["gold-sword"]), &json!("ab".repeat(32))));
    for b in [&fake, &torn] { assert_eq!(state(b).await.0, "unsure"); }
    assert_eq!(n.mempool(), 3);

    println!("[7] 다른 지갑으로 바꿔도 산 물건은 그대로 쓴다(영수증은 나간 것이 확인된 뒤에만 생긴다) · 서명만 한 것은 산 것이 아니다");
    n.mine(1, &miner);
    let half = item("half", 50_000_000);
    let kept: Value = { let f = n.done_of(&h::arcade_lane(&sword), &txid).unwrap(); serde_json::from_slice(&std::fs::read(n.file(&f)).unwrap()[65..]).unwrap() };
    let t = n.die_before_send(&h::arcade_lane(&half), &{ let mut k = kept.clone(); k["bill"]["item"] = json!("half"); k["bill"]["title"] = json!("half"); k["bill"]["price"] = json!(150_000_000u64); k });
    assert_eq!(ids(&h::arcade_owned(KEY, &["half"]).await), vec!["half".to_string()], "미보유가 아니라 확인 못 함");
    n.down(); n.up(&["-wallet=other.dat"]);
    let o = h::arcade_owned(KEY, &["gold-sword", "level-2", "half"]).await;
    assert_eq!((&o["owned"], ids(&o)), (&json!(["gold-sword", "level-2"]), vec!["half".to_string()]));
    assert_eq!((state(&sword).await.0.as_str(), state(&half).await.0.as_str()), ("owned", "other"));
    n.down(); n.up(&[]);
    assert_eq!(state(&sword).await.0, "owned");
    assert_eq!(s(&buy(&half).await, "txid"), t);
    // 예전 판의 배열 기록 — 메모로 찾아 영수증으로 옮긴다
    let cap = item("cap", 50_000_000);
    h::rpc("sendmany", json!(["", json!({ &seller: "0.49500000", &fee: "0.00500000" }), 1, "rv-app-item:old-7"])).await.unwrap();
    std::fs::write(n.file(&format!("{}.pending", h::arcade_lane(&cap))), format!("old-7\n{}", json!(["arcade-item", KEY, "cap", "cap", "QmDoc", seller, 49_500_000u64, fee, 500_000u64]))).unwrap();
    assert_eq!(h::arcade_owned(KEY, &["cap"]).await["owned"], json!(["cap"]));
    n.mine(1, &miner);

    println!("[8] 다른 거래에 밀려났다 → 확인 못 함(번호와 함께) → 60번 확인되면 닫고 다시 살 수 있다");
    let cape = item("cape", 50_000_000);
    let t = s(&buy(&cape).await, "txid").to_string();
    let hex = n.hex(&t);
    n.forget_mempool();
    n.double_spend(&hex, &miner);
    n.mine(1, &miner);
    let o = h::arcade_owned(KEY, &["cape"]).await;
    assert_eq!((&o["owned"], &o["unsure"][0]["txid"]), (&json!([]), &json!(t)));
    assert_eq!(state(&cape).await.0, "unsure");
    n.mine(59, &miner);
    assert_eq!(state(&cape).await.0, "ready");

    println!("[9] 버려진 거래 → 날짜로 닫지 않는다 · 같은 거래를 다시 전할 수 있다");
    let hat = item("hat", 50_000_000);
    n.down(); n.up(&[]);
    let t = s(&buy(&hat).await, "txid").to_string();
    n.forget_mempool();
    n.cli(&["abandontransaction", &t]);
    let done = n.done_of(&h::arcade_lane(&hat), &t).unwrap();
    n.age(&done, 400 * 86400);
    assert_eq!(ids(&h::arcade_owned(KEY, &["hat"]).await), vec!["hat".to_string()]);
    let q = ready(&hat).await;
    assert_eq!(q["again"], true);
    assert_eq!(s(&h::arcade_pay(s(&q, "token"), None).await.unwrap(), "txid"), t);
    assert_eq!(state(&hat).await.0, "owned");
    n.down(); n.up(&[]);

    println!("[10] 노드가 꺼져 있으면 영수증을 믿는다(산 것을 못 쓰게 하지 않는다)");
    n.down();
    assert_eq!(h::arcade_owned(KEY, &["gold-sword"]).await["owned"], json!(["gold-sword"]));
    n.up(&[]);

    println!("[11] 암호 걸린 지갑");
    let _ = n.try_cli(&["encryptwallet", PASS]);
    std::thread::sleep(Duration::from_secs(4));
    n.up(&[]);
    assert_eq!(state(&sword).await.0, "owned", "암호를 걸어도 산 것은 그대로");
    let boots = item("boots", 50_000_000);
    let q = ready(&boots).await;
    for pass in [None, Some("wrong".to_string())] { assert!(h::arcade_pay(s(&q, "token"), pass).await.unwrap_err().contains("암호")); }
    h::arcade_pay(s(&q, "token"), Some(PASS.into())).await.expect("암호로 사기");
    assert_eq!(n.cli(&["getwalletinfo"])["unlocked_until"], 0, "끝나면 다시 잠근다");
    println!("모두 통과");
}
