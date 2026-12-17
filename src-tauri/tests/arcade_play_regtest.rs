//! 12-17 한 판 결제(arcade_pay) — **regtest(가짜 사슬)** 끝까지. 메인넷·실제 지갑·공개 릴레이 없음.
//!
//! cargo test --features regtest-harness --test arcade_play_regtest -- --ignored --nocapture
//!
//! 재현하던 결함: 보내기가 한 번 실패하면(잔액 부족이어도) `arcade.pending` 이 남아 모든 게임의 한 판 넣기가 영영 막혔다.
//! ① 돈이 안 나간 것이 확실하면(잔액 부족 · 노드 꺼짐 · 암호 틀림) 곧바로 다시 낼 수 있다
//! ② 결과를 모르면 다시 보내지 않는다 — 노드 기록에서 찾아, 나갔으면 그 돈으로 한 판, 두 번 읽어 없을 때만 다시
//! ③ 예전 판이 남긴 메모 없는 기록도 받는 곳·금액으로 찾는다 ④ 어떤 경우에도 같은 한 판에 거래는 하나
use playx_raven_lib::regtest_harness as h;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::process::Command;
use std::time::{Duration, Instant, SystemTime};

const PASS: &str = "synthetic-regtest-only-pass";
fn bin() -> PathBuf { std::env::var("RV_REGTEST_BIN").map(PathBuf::from).unwrap_or_else(|_| PathBuf::from("/Applications/Raven-Qt.app/Contents/MacOS")) }
fn cid(c: char) -> String { format!("Qm{}", c.to_string().repeat(44)) }
struct Node { root: PathBuf, rpc: u16 }
impl Node {
    fn args(&self) -> Vec<String> { vec!["-regtest".into(), format!("-datadir={}", self.root.join("node").display()), format!("-rpcport={}", self.rpc)] }
    fn start() -> Self {
        let root = std::env::temp_dir().join(format!("rv-play-regtest-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let n = Node { rpc: 22000 + (std::process::id() % 15000) as u16, root };
        std::fs::create_dir_all(n.root.join("node")).unwrap();
        n.up();
        let (net, home) = (n.root.join("node/regtest"), n.root.join("home"));
        std::fs::write(net.join("raven.conf"), format!("rpcport={}\n", n.rpc)).unwrap();
        std::fs::create_dir_all(&home).unwrap();
        std::fs::write(home.join("raven-datadir.txt"), net.display().to_string()).unwrap();
        std::env::set_var("PLAYX_RAVEN_HOME", &home);
        n
    }
    fn up(&self) {
        let mut a = self.args();
        a.extend(["-server", "-listen=0", "-connect=0", "-dnsseed=0", "-discover=0", "-upnp=0", "-fallbackfee=0.01", "-printtoconsole=0", "-daemon"].map(String::from));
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
    fn try_cli(&self, args: &[&str]) -> Result<Value, String> {
        let out = Command::new(bin().join("raven-cli")).args(self.args()).args(args).output().map_err(|e| e.to_string())?;
        if !out.status.success() { return Err(String::from_utf8_lossy(&out.stderr).trim().into()); }
        let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
        Ok(serde_json::from_str(&s).unwrap_or(Value::String(s)))
    }
    fn cli(&self, args: &[&str]) -> Value { self.try_cli(args).unwrap_or_else(|e| panic!("raven-cli {args:?}: {e}")) }
    fn new_addr(&self) -> String { self.cli(&["getnewaddress"]).as_str().unwrap().into() }
    fn mempool(&self) -> usize { self.cli(&["getrawmempool"]).as_array().unwrap().len() }
    fn paid(&self, txid: &str, addr: &str) -> i64 {
        let raw = self.cli(&["getrawtransaction", txid, "1"]);
        raw["vout"].as_array().unwrap().iter().filter(|o| o["scriptPubKey"]["addresses"][0] == addr).map(|o| (o["value"].as_f64().unwrap() * 1e8).round() as i64).sum()
    }
    fn file(&self, name: &str) -> PathBuf { self.root.join("home/payouts").join(name) }
    fn blocked(&self) -> bool { self.file("arcade.pending").exists() }
    /// 결과를 모르는 채 남은 기록을 흉내 낸다(그때 앱이 쓰던 모양 그대로) · age 초 전에 쓴 것처럼.
    fn leave(&self, id: &str, intent: &Value, age: u64) {
        let p = self.file("arcade.pending");
        std::fs::write(&p, format!("{id}\n{intent}")).unwrap();
        let at = SystemTime::now() - Duration::from_secs(age);
        std::fs::File::options().write(true).open(&p).unwrap().set_modified(at).unwrap();
    }
}
impl Drop for Node {
    fn drop(&mut self) {
        let _ = self.try_cli(&["stop"]);
        std::thread::sleep(Duration::from_secs(3));
        let _ = std::fs::remove_dir_all(&self.root);
    }
}
fn sent_unknown(r: &Result<Value, String>) -> bool { r.as_ref().err().is_some_and(|e| e.starts_with("SENT_UNKNOWN")) }

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "ravend regtest 를 띄운다 — --features regtest-harness --ignored 로만"]
async fn a_failed_play_payment_never_blocks_and_never_pays_twice() {
    let n = Node::start();
    let (seller, fee, miner) = (n.new_addr(), n.new_addr(), n.new_addr());
    std::env::set_var("RV_HARNESS_FEE_ADDRESS", &fee);
    let (a, b) = (cid('a'), cid('b'));
    const P: u64 = 100_000_000;

    println!("[1] 잔액 부족 → 막히지 않는다");
    let e = h::arcade_play("poor", &a, &seller, P, None).await.unwrap_err();
    println!("  {e}");
    assert!(!e.starts_with("SENT_UNKNOWN"), "{e}");
    n.cli(&["generatetoaddress", "110", &miner]);
    let r = h::arcade_play("p-1", &a, &seller, P, None).await;
    assert!(r.is_ok(), "재현: 잔액을 채운 뒤에도 막혀 있다 — {r:?}");
    let t1 = r.unwrap()["txid"].as_str().unwrap().to_string();
    assert_eq!((n.paid(&t1, &seller), n.paid(&t1, &fee)), (99_000_000, 1_000_000));
    h::arcade_play_ack("p-1").unwrap();
    assert!(!n.blocked());

    println!("[2] 다음 판은 새로 낸다(자동으로 이어지지 않는다)");
    let t2 = h::arcade_play("p-2", &a, &seller, P, None).await.unwrap()["txid"].as_str().unwrap().to_string();
    assert_ne!(t1, t2);
    h::arcade_play_ack("p-2").unwrap();
    assert_eq!(n.mempool(), 2);

    println!("[3] 노드가 꺼져 있을 때 → 막히지 않는다");
    n.cli(&["generatetoaddress", "1", &miner]);
    n.down();
    let e = h::arcade_play("off", &a, &seller, P, None).await.unwrap_err();
    println!("  {e}");
    assert!(!e.starts_with("SENT_UNKNOWN") && !n.blocked(), "{e}");
    n.up();

    println!("[4] 화면이 답을 받기 전에 앱이 꺼졌다(영수증은 있고 ack 없음) → 다시 내지 않고 그 돈으로");
    let t3 = h::arcade_play("p-3", &a, &seller, P, None).await.unwrap()["txid"].clone();
    assert!(n.blocked());
    let again = h::arcade_play("p-4", &a, &seller, P, None).await.unwrap();
    assert_eq!((&again["txid"], again["replayed"].as_bool()), (&t3, Some(true)));
    assert_eq!(n.mempool(), 1);

    println!("[5] 답을 못 받았지만 나갔다 → 메모로 찾는다 · 다른 게임을 먼저 해도 그 한 판은 남는다");
    let want = |tag: &str, c: &str| json!([tag, c, seller, 99_000_000u64, fee, 1_000_000u64]);
    let outs = || { let mut m = serde_json::Map::new(); m.insert(seller.clone(), json!("0.99000000")); m.insert(fee.clone(), json!("0.01000000")); m };
    n.leave("lost-1", &want("arcade-play", &a), 5);
    let r = h::arcade_play("p-5", &a, &seller, P, None).await;
    assert!(sent_unknown(&r), "모르는 동안은 다시 보내지 않는다: {r:?}");
    assert_eq!(n.mempool(), 1);
    let lost = h::rpc("sendmany", json!(["", outs(), 1, "rv-arcade-play:lost-1"])).await.unwrap();
    let other = h::arcade_play("p-6", &b, &seller, P, None).await.unwrap();
    assert!(other["txid"] != lost && other["replayed"] != true, "다른 게임은 새로 낸다");
    h::arcade_play_ack("p-6").unwrap();
    assert_eq!(n.mempool(), 3);
    let back = h::arcade_play("p-7", &a, &seller, P, None).await.unwrap();
    assert_eq!((&back["txid"], back["replayed"].as_bool()), (&lost, Some(true)), "앞서 낸 한 판을 돌려준다");
    assert_eq!(n.mempool(), 3);
    let fresh = h::arcade_play("p-8", &a, &seller, P, None).await.unwrap();
    assert!(fresh["txid"] != lost, "그 돈은 한 번만 쓴다");
    h::arcade_play_ack("p-8").unwrap();
    assert_eq!(n.mempool(), 4);

    println!("[6] 예전 판이 남긴 메모 없는 기록 — 받는 곳·금액으로 찾는다(앞서 끝난 같은 값의 결제와 헷갈리지 않는다)");
    n.leave("old-1", &want("arcade", &b), 5);
    assert!(sent_unknown(&h::arcade_play("p-9", &b, &seller, P, None).await), "영수증 있는 다른 결제를 이 결제로 치지 않는다");
    let old = h::rpc("sendmany", json!(["", outs()])).await.unwrap();
    let r = h::arcade_play("p-10", &b, &seller, P, None).await.unwrap();
    assert_eq!((&r["txid"], r["replayed"].as_bool()), (&old, Some(true)));
    assert_eq!(n.mempool(), 5);

    println!("[7] 정말 안 나갔다 → 4분 지나 두 번 읽어 없을 때만 푼다");
    n.leave("never", &want("arcade-play", &a), 600);
    assert!(sent_unknown(&h::arcade_play("p-11", &a, &seller, P, None).await), "한 번 읽고 단정하지 않는다");
    assert!(sent_unknown(&h::arcade_play("p-12", &a, &seller, P, None).await), "30초 안의 두 번째도");
    std::thread::sleep(Duration::from_secs(32));
    let r = h::arcade_play("p-13", &a, &seller, P, None).await.unwrap();
    assert!(r["replayed"] != true);
    h::arcade_play_ack("p-13").unwrap();
    assert_eq!(n.mempool(), 6);

    println!("[8] 동시에 두 번 · 같은 요청 되풀이");
    let (x, y) = tokio::join!(h::arcade_play("c-1", &a, &seller, P, None), h::arcade_play("c-2", &a, &seller, P, None));
    println!("  {x:?} / {y:?}");
    assert!(x.is_ok() || y.is_ok());
    assert_eq!(n.mempool(), 7, "동시에 눌러도 거래는 하나");
    let id = if x.is_ok() { "c-1" } else { "c-2" };
    let _ = h::arcade_play_ack(id);
    assert_eq!(h::arcade_play(id, &a, &seller, P, None).await.unwrap()["replayed"], true);
    assert_eq!(n.mempool(), 7);

    println!("[9] 암호 걸린 지갑 — 암호가 없거나 틀려도 막히지 않는다");
    n.cli(&["generatetoaddress", "1", &miner]);
    let _ = n.try_cli(&["encryptwallet", PASS]);
    std::thread::sleep(Duration::from_secs(4));
    n.up();
    for (id, pass) in [("l-1", None), ("l-2", Some("wrong".to_string()))] {
        let e = h::arcade_play(id, &a, &seller, P, pass).await.unwrap_err();
        assert!(e.contains("암호") && !n.blocked(), "{e}");
    }
    h::arcade_play("l-3", &a, &seller, P, Some(PASS.into())).await.expect("암호로 한 판");
    h::arcade_play_ack("l-3").unwrap();
    assert_eq!(n.mempool(), 1);
    assert_eq!(n.cli(&["getwalletinfo"])["unlocked_until"], 0, "끝나면 다시 잠근다");
    println!("모두 통과");
}
