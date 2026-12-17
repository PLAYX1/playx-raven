//! 12-17 게임 안 아이템 결제 — **regtest(가짜 사슬)** 끝까지. 메인넷·실제 지갑·공개 릴레이 없음.
//!
//! cargo test --features regtest-harness --test game_items_regtest -- --ignored --nocapture
//!
//! ravend 한 대를 임시 폴더·임의 포트(127.0.0.1)에 띄우고, 앱이 쓰는 보내기·영수증 함수를 그대로 부른다.
//! ① 한 거래에 판매자 99% + 이용료 1% ② 같은 것 다시 사기·동시에 두 번 → 거래는 하나 ③ 앱을 다시 켠 것처럼 파일에서만 되살리기
//! ④ 결과를 모르던 결제는 노드 기록(메모)으로만 닫힌다 ⑤ 잔액 부족은 안 나갔다고 말하고 다시 살 수 있다 ⑥ 버려진 거래는 가진 것이 아니다
use playx_raven_lib::regtest_harness as h;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::process::Command;
use std::time::{Duration, Instant};

const KEY: &str = "RTestSe11erAddressForKeyOn1yxxxxx/star-run";

fn bin() -> PathBuf { std::env::var("RV_REGTEST_BIN").map(PathBuf::from).unwrap_or_else(|_| PathBuf::from("/Applications/Raven-Qt.app/Contents/MacOS")) }
struct Node { root: PathBuf, rpc: u16 }
impl Node {
    fn args(&self) -> Vec<String> { vec!["-regtest".into(), format!("-datadir={}", self.root.join("node").display()), format!("-rpcport={}", self.rpc)] }
    fn start() -> Self {
        let root = std::env::temp_dir().join(format!("rv-items-regtest-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let n = Node { rpc: 22000 + (std::process::id() % 15000) as u16, root };
        std::fs::create_dir_all(n.root.join("node")).unwrap();
        let mut a = n.args();
        a.extend(["-server", "-listen=0", "-connect=0", "-dnsseed=0", "-discover=0", "-upnp=0", "-fallbackfee=0.01", "-printtoconsole=0", "-daemon"].map(String::from));
        assert!(Command::new(bin().join("ravend")).args(&a).status().expect("ravend 실행").success());
        let t = Instant::now();
        while n.try_cli(&["getblockcount"]).is_err() { assert!(t.elapsed() < Duration::from_secs(90), "RPC 가 안 열림"); std::thread::sleep(Duration::from_millis(300)); }
        let (net, home) = (n.root.join("node/regtest"), n.root.join("home"));
        std::fs::write(net.join("raven.conf"), format!("rpcport={}\n", n.rpc)).unwrap();
        std::fs::create_dir_all(&home).unwrap();
        std::fs::write(home.join("raven-datadir.txt"), net.display().to_string()).unwrap();
        std::env::set_var("PLAYX_RAVEN_HOME", &home);
        n
    }
    fn try_cli(&self, args: &[&str]) -> Result<Value, String> {
        let out = Command::new(bin().join("raven-cli")).args(self.args()).args(args).output().map_err(|e| e.to_string())?;
        if !out.status.success() { return Err(String::from_utf8_lossy(&out.stderr).trim().into()); }
        let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
        Ok(serde_json::from_str(&s).unwrap_or(Value::String(s)))
    }
    fn cli(&self, args: &[&str]) -> Value { self.try_cli(args).unwrap_or_else(|e| panic!("raven-cli {args:?}: {e}")) }
    fn new_addr(&self) -> String { self.cli(&["getnewaddress"]).as_str().unwrap().into() }
    fn mempool(&self) -> usize { self.cli(&["getrawmempool"]).as_array().unwrap().len() }
    /// 그 거래에서 이 주소로 나간 atoms 합.
    fn paid(&self, txid: &str, addr: &str) -> i64 {
        let raw = self.cli(&["getrawtransaction", txid, "1"]);
        raw["vout"].as_array().unwrap().iter().filter(|o| o["scriptPubKey"]["addresses"][0] == addr).map(|o| (o["value"].as_f64().unwrap() * 1e8).round() as i64).sum()
    }
    fn file(&self, name: &str) -> PathBuf { self.root.join("home/payouts").join(name) }
}
impl Drop for Node {
    fn drop(&mut self) {
        let _ = self.try_cli(&["stop"]);
        std::thread::sleep(Duration::from_secs(3));
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "ravend regtest 를 띄운다 — --features regtest-harness --ignored 로만"]
async fn game_item_payment_end_to_end_on_regtest() {
    let n = Node::start();
    let (seller, fee, miner) = (n.new_addr(), n.new_addr(), n.new_addr());
    std::env::set_var("RV_HARNESS_FEE_ADDRESS", &fee);

    println!("[5] 잔액이 없을 때");
    let e = h::arcade_item_buy(KEY, "gold-sword", &seller, 150_000_000, "req-poor", None).await.unwrap_err();
    println!("  거절: {e}");
    assert!(e.contains("나가지 않았어요") && !e.starts_with("SENT_UNKNOWN"), "{e}");
    assert!(h::arcade_item_owned(KEY, &["gold-sword"]).await.unwrap().is_empty());

    n.cli(&["generatetoaddress", "110", &miner]);

    println!("[1] 사기 — 한 거래에 99% + 1%");
    let r = h::arcade_item_buy(KEY, "gold-sword", &seller, 150_000_000, "req-1", None).await.expect("사기");
    let txid = r["txid"].as_str().unwrap().to_string();
    println!("  {r}");
    assert_eq!((n.paid(&txid, &seller), n.paid(&txid, &fee)), (148_500_000, 1_500_000));
    assert_eq!(n.mempool(), 1);
    let raw = n.cli(&["getrawtransaction", &txid, "1"]);
    assert_eq!(raw["vout"].as_array().unwrap().len(), 3, "판매자 · 이용료 · 잔돈뿐");
    assert!(!raw.to_string().contains("rv-app-item") && !raw["vout"].as_array().unwrap().iter().any(|o| o["scriptPubKey"]["type"] == "nulldata"), "공개 장부에는 무엇을 샀는지 없다");

    println!("[2] 다시 사기 · 같은 요청 · 동시에 두 번");
    for id in ["req-1", "req-2"] {
        let again = h::arcade_item_buy(KEY, "gold-sword", &seller, 150_000_000, id, None).await.unwrap();
        assert_eq!((again["txid"].as_str(), again["replayed"].as_bool()), (Some(txid.as_str()), Some(true)));
    }
    assert_eq!(n.mempool(), 1, "두 번 보내지지 않았다");
    let (a, b) = tokio::join!(h::arcade_item_buy(KEY, "level-2", &seller, 50_000_000, "c-1", None), h::arcade_item_buy(KEY, "level-2", &seller, 50_000_000, "c-2", None));
    println!("  동시: {a:?} / {b:?}");
    assert!(a.is_ok() || b.is_ok());
    assert_eq!(n.mempool(), 2, "동시에 눌러도 거래는 하나");

    println!("[3] 되살리기 — 파일과 노드에서만");
    assert_eq!(h::arcade_item_owned(KEY, &["gold-sword", "level-2", "shield"]).await.unwrap(), ["gold-sword", "level-2"]);
    assert!(h::arcade_item_owned("ROther/star-run", &["gold-sword"]).await.unwrap().is_empty());

    println!("[4] 결과를 모르던 결제");
    let lane = h::arcade_item_lane(KEY, "shield");
    std::fs::write(n.file(&format!("{lane}.pending")), b"lost-1\n[\"x\"]").unwrap();
    assert!(h::arcade_item_owned(KEY, &["shield"]).await.unwrap().is_empty());
    let e = h::arcade_item_buy(KEY, "shield", &seller, 50_000_000, "s-2", None).await.unwrap_err();
    assert!(e.starts_with("SENT_UNKNOWN"), "모르는 동안은 다시 보내지 않는다: {e}");
    assert_eq!(n.mempool(), 2);
    // 사실은 나갔다(답만 못 받았다) → 메모로 찾아 영수증으로 닫는다
    let mut outs = serde_json::Map::new();
    outs.insert(seller.clone(), json!("0.49500000"));
    outs.insert(fee.clone(), json!("0.00500000"));
    let lost = h::rpc("sendmany", json!(["", outs, 1, "rv-app-item:lost-1"])).await.unwrap();
    assert_eq!(h::arcade_item_owned(KEY, &["shield"]).await.unwrap(), ["shield"]);
    let again = h::arcade_item_buy(KEY, "shield", &seller, 50_000_000, "s-3", None).await.unwrap();
    assert_eq!(again["txid"], lost);
    assert_eq!(n.mempool(), 3);

    println!("[6] 노드에 없는 거래 번호의 영수증은 이 지갑의 것이 아니다");
    let fake = h::arcade_item_lane(KEY, "fake");
    std::fs::write(n.file(&format!("{fake}-x.done")), format!("{}\n[]", "ab".repeat(32))).unwrap();
    assert!(h::arcade_item_owned(KEY, &["fake"]).await.unwrap().is_empty());

    n.cli(&["generatetoaddress", "1", &miner]);
    assert_eq!(h::arcade_item_owned(KEY, &["gold-sword", "level-2", "shield"]).await.unwrap().len(), 3);

    println!("[7] 암호 걸린 지갑");
    let _ = n.try_cli(&["encryptwallet", "synthetic-regtest-only-pass"]);
    std::thread::sleep(Duration::from_secs(4));
    let mut a = n.args();
    a.extend(["-server", "-listen=0", "-connect=0", "-dnsseed=0", "-discover=0", "-upnp=0", "-fallbackfee=0.01", "-printtoconsole=0", "-daemon"].map(String::from));
    if n.try_cli(&["getblockcount"]).is_err() { assert!(Command::new(bin().join("ravend")).args(&a).status().unwrap().success()); }
    let t = Instant::now();
    while n.try_cli(&["getblockcount"]).is_err() { assert!(t.elapsed() < Duration::from_secs(90)); std::thread::sleep(Duration::from_millis(300)); }
    let e = h::arcade_item_buy(KEY, "cape", &seller, 50_000_000, "l-1", None).await.unwrap_err();
    assert!(e.contains("암호"), "{e}");
    assert!(h::arcade_item_buy(KEY, "cape", &seller, 50_000_000, "l-2", Some("wrong".into())).await.is_err());
    assert_eq!(n.mempool(), 0);
    h::arcade_item_buy(KEY, "cape", &seller, 50_000_000, "l-3", Some("synthetic-regtest-only-pass".into())).await.expect("암호로 사기");
    assert_eq!(n.cli(&["getwalletinfo"])["unlocked_until"], 0, "끝나면 다시 잠근다");
    println!("모두 통과");
}
