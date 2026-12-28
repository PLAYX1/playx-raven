//! 개발비 1% — **쌓아 두고, 사장이 한 번 눌러 보낸다.**
//!
//! ## 여태 어떻게 되어 있었나
//!
//! `shop::split_payment` 은 총액을 「가게 몫 99% + 개발비 1%」로 나눈다. 그
//! 숫자는 주문 화면에도 나가고 시험도 잠가 뒀다. 그런데 **그 1%가 실제 거래
//! 출력으로 나가는 길이 손님 경로에 없었다.**
//!
//! 손님이 카운터에서 찍는 QR 은 `raven:주소?amount=총액` 이다. 이 형식에는
//! 출력을 둘 넣을 자리가 없다 — 주소 하나에 금액 하나다. 그래서 총액이 전부
//! 가게 지갑으로 들어오고, 계산된 1% 는 화면에 뜬 뒤 버려졌다.
//!
//! ## 왜 손님 쪽을 안 고치는가
//!
//! 손님을 우리 지갑으로 몰면 걷을 수 있다. 안 한다. 카운터에 줄이 서 있고,
//! 손님이 어떤 지갑을 쓰든 QR 하나로 끝나야 한다. 지갑을 고르라고 하는
//! 순간 그건 장사 도구가 아니다.
//!
//! ## 그래서 이렇게 한다
//!
//! 돈은 전액 가게로 들어온다. 들어온 것이 확인된 순간 **여기에 1% 를 적어
//! 둔다.** 쌓인 것은 두 길로 나간다 — 사장이 「보내기」를 누르거나,
//! `start_auto_pay` 가 3분마다 보다가 **지갑이 이미 풀려 있을 때** 정해진
//! 개발비 주소로 자동으로 보낸다(0.01 RVN 이상일 때만).
//!
//! 자동 송금을 위해 지갑을 일부러 열어 두지는 않는다. 암호를 파일에 적지도
//! 않는다. 가게 컴퓨터의 지갑 암호를 24시간 풀어 두는 것보다 1% 를 며칠
//! 늦게 받는 쪽이 낫다. 받는 주소는 소스에 박혀 있고, 이 장부 파일은
//! 금액만 적는다 — 파일을 고쳐 받는 곳을 바꿀 수는 없다.
//!
//! ## 🔴 적힌 것은 지워지지 않는다
//!
//! 보내기가 실패해도 장부는 안 줄어든다. 줄이는 것은 **거래가 나간 뒤**
//! 뿐이다. 반대로 하면 네트워크가 한 번 끊길 때마다 우리 몫이 사라진다.

use serde_json::{json, Value};

fn ledger_file() -> std::path::PathBuf {
    crate::paths::app_file("devfee.json")
}

fn read() -> Value {
    std::fs::read_to_string(ledger_file())
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .unwrap_or_else(|| json!({ "owed": 0.0, "sent_total": 0.0, "history": [] }))
}

fn write(v: &Value) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(v).map_err(|_| "개발비 장부 형식 오류")?;
    crate::payout_guard::atomic_write(&ledger_file(), &bytes)
}

/// 고쳐 쓰려고 읽는다(자물쇠를 쥔 채). 🔴 깨진 파일을 0 으로 읽고 그 위에 쓰면 쌓인 몫이 통째로 사라진다 — 옆에 옮겨 둔다.
/// 파일이 있는데 못 읽으면(권한·디스크) None — 그 위에 쓰지 않는다.
fn read_to_edit() -> Option<Value> {
    let f = ledger_file();
    match std::fs::read(&f) {
        Ok(b) => {
            if let Ok(v) = serde_json::from_slice::<Value>(&b) {
                return Some(v);
            }
            std::fs::rename(&f, f.with_extension(format!("json.corrupt-{}", now()))).ok()?;
            eprintln!("개발비 장부가 깨져 옆에 옮겨 두었습니다 — 확인 필요");
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => {
            eprintln!("개발비 장부를 읽지 못했습니다 — 확인 필요");
            return None;
        }
    }
    Some(json!({ "owed": 0.0, "sent_total": 0.0, "history": [] }))
}

fn has_order(v: &Value, order: &str) -> bool {
    v["history"].as_array().is_some_and(|h| h.iter().any(|e| e["order"].as_str() == Some(order)))
}

/// 결제가 확인된 주문의 몫을 **그 자리에서** 적어 둔다(체인을 보기 전).
/// 🔴 전에는 확인을 뒤에서 했다 — 그 몇 초 사이 앱이 꺼지면 주문은 「결제됨」인데 우리 몫만 영영 안 적혔다.
///    파일을 잠깐 못 읽거나 못 쓰면 쥐고 있다가 1분마다(`settle_deferred`) 다시 적는다.
pub(crate) fn defer(order: &str, txids: &[String], fee: f64, got: f64, want: f64) {
    if fee > 0.0 && !order.is_empty() && !defer_now(order, txids, fee, got, want) {
        eprintln!("개발비 적립 저장 실패 — 잠시 뒤 다시 적습니다");
        UNWRITTEN.lock().unwrap_or_else(|e| e.into_inner()).push((order.to_string(), txids.to_vec(), fee, got, want));
    }
}

/// 아직 파일에 못 적은 몫.
#[allow(clippy::type_complexity)]
static UNWRITTEN: std::sync::Mutex<Vec<(String, Vec<String>, f64, f64, f64)>> = std::sync::Mutex::new(Vec::new());

/// 적었으면(이미 적혀 있어도) true.
fn defer_now(order: &str, txids: &[String], fee: f64, got: f64, want: f64) -> bool {
    let _g = LEDGER_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let Some(mut v) = read_to_edit() else { return false };
    let waiting = v["pending"].as_array().is_some_and(|p| p.iter().any(|e| e["order"].as_str() == Some(order)));
    if waiting || has_order(&v, order) {
        return true;
    }
    if !v["pending"].is_array() {
        v["pending"] = json!([]);
    }
    if let Some(p) = v["pending"].as_array_mut() {
        p.push(json!({ "order": order, "txids": txids, "fee": round8(fee), "got": got, "want": want, "at": now() }));
    }
    write(&v).is_ok()
}

/// 미뤄 둔 몫을 체인과 맞춰 장부로 옮긴다. 이미 우리 주소로 간 것은 적지 않는다(두 번 떼지 않는다).
/// 노드가 답을 못 하면 하루까지 다시 묻는다. 두 번 돌아도 `accrue` 가 같은 주문을 한 번만 적는다.
pub(crate) async fn settle_deferred() {
    let again = std::mem::take(&mut *UNWRITTEN.lock().unwrap_or_else(|e| e.into_inner()));
    for (order, txids, fee, got, want) in again {
        defer(&order, &txids, fee, got, want);
    }
    for e in read()["pending"].as_array().cloned().unwrap_or_default() {
        let order = e["order"].as_str().unwrap_or("").to_string();
        let (fee, got, want) = (e["fee"].as_f64().unwrap_or(0.0), e["got"].as_f64().unwrap_or(0.0), e["want"].as_f64().unwrap_or(0.0));
        let mut txids: Vec<String> = e["txids"].as_array().map(|a| a.iter().filter_map(|t| t.as_str()).filter(|t| !t.is_empty()).map(str::to_string).collect()).unwrap_or_default();
        if txids.is_empty() {
            txids = crate::shop::incoming_payments(order.clone(), 1).await.ok()
                .and_then(|v| v["payments"].as_array().map(|l| l.iter().filter_map(|p| p["txid"].as_str().map(str::to_string)).collect())).unwrap_or_default();
        }
        if fee <= 0.0 {
            // 환불로 0 이 된 줄. 남겨 두면 1분마다 노드에 묻기만 한다.
            drop_pending(&order);
            continue;
        }
        let mut answer = if txids.is_empty() { None } else { Some(false) };
        for t in &txids {
            match fee_in_tx(t, fee).await {
                Some(true) => { answer = Some(true); break; }
                Some(false) => {}
                None => answer = None,
            }
        }
        let paid = match answer {
            Some(v) => v,
            None if now() - e["at"].as_i64().unwrap_or(0) < 86_400 => continue,
            None => got + 1e-8 >= want && already_on_chain(got, want, fee),
        };
        if !paid {
            accrue(&order, fee).await;
        }
        if !paid && !has_order(&read(), &order) {
            continue; // 못 적었다. 다음에 다시.
        }
        drop_pending(&order);
    }
}

fn drop_pending(order: &str) {
    let _g = LEDGER_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let Some(mut v) = read_to_edit() else { return };
    if let Some(p) = v["pending"].as_array_mut() {
        p.retain(|x| x["order"].as_str() != Some(order));
    }
    let _ = write(&v);
}

fn read_checked() -> Result<Value, String> {
    let bytes = std::fs::read(ledger_file()).map_err(|_| "개발비 장부를 확인할 수 없습니다.")?;
    serde_json::from_slice(&bytes).map_err(|_| "개발비 장부가 손상되었습니다. 정산을 보류합니다.".into())
}

/// 장부 읽기→쓰기를 한 번에 하나만 지나가게 한다(동기 자물쇠 — 안에서 기다리지 않는다).
static LEDGER_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
/// 송금은 한 번에 하나만. 자동 송금(3분마다)과 「개발비 보내기」 단추가 겹치면 같은 돈이 두 번 나간다.
/// (tokio 의 sync 기능에 기대지 않으려고 원자 깃발로 한다. 이미 보내는 중이면 기다리지 않고 돌려보낸다.)
static PAYING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub(crate) struct PayGuard;
impl PayGuard {
    pub(crate) fn take() -> Option<PayGuard> {
        use std::sync::atomic::Ordering;
        PAYING.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire).ok().map(|_| PayGuard)
    }
}
impl Drop for PayGuard {
    fn drop(&mut self) {
        PAYING.store(false, std::sync::atomic::Ordering::Release);
    }
}

/// 8자리에서 자른다. 체인이 그 아래를 모른다.
fn round8(v: f64) -> f64 {
    (v * 1e8).round() / 1e8
}

/// 레이븐코인 주소처럼 생겼나.
///
/// 🔴 이 검사가 없어서 `fee.json` 에 `RSomewhere` 라는 **자리 표시 글자**가
/// 들어가 있었다. 그대로 `sendtoaddress` 를 부르면 노드가 거절하고, 화면에는
/// 영문 오류가 그대로 뜬다 — 사장은 자기 컴퓨터가 고장난 줄 안다.
///
/// 체인이 아는 검사(`validateaddress`)를 부르는 편이 정확하지만, 그건 노드가
/// 켜져 있어야 한다. 화면에 「보낼 수 있음/없음」을 그리는 데 노드를 깨울
/// 이유는 없다. 모양만 본다 — 진짜 검사는 보낼 때 노드가 한다.
pub fn looks_like_address(a: &str) -> bool {
    let a = a.trim();
    a.len() >= 26
        && a.len() <= 42
        && a.starts_with('R')
        && a.chars().all(|c| c.is_ascii_alphanumeric())
        // Base58 은 헷갈리는 네 글자를 뺀다. 여기 걸리면 사람이 손으로 적다
        // 틀린 것이다.
        && !a.contains(['0', 'O', 'I', 'l'])
}

/// 결제가 확인된 순간 1% 를 적는다.
///
/// 🔴 「주문이 들어왔을 때」가 아니라 **「돈이 들어온 것이 확인됐을 때」**다.
/// 주문만 하고 안 낸 손님의 1% 를 사장에게 물리면 그건 우리가 훔치는 것이다.
///
/// 사장이 수수료를 꺼 뒀으면 아무것도 안 적는다 — 껐는데 조용히 쌓아 두고
/// 나중에 청구하면 그건 끈 것이 아니다.
/// 이 거래에 **우리 주소로 나간 출력이 정말 있는가.**
///
/// 🔴 페이블 지적으로 만들었다. 앞서는 들어온 금액만 보고 갈랐는데,
/// 그러면 **외부 지갑으로 99% 만 보내면** 결제는 통과하고 장부에는 안 적힌다 —
/// 우리 지갑으로 낸 것처럼 위장해 1% 를 건너뛰는 정확한 우회였다.
/// 금액은 흉내 낼 수 있지만 **우리 주소로 간 출력은 흉내 낼 수 없다.**
///
/// `addressindex` 없이도 된다 — 거래 하나를 지목해서 묻는 것이라.
/// 못 읽으면 `None` 을 돌려준다. 그때는 부르는 쪽이 금액으로 어림잡는다.
pub fn tx_pays_us(vouts: &[Value], fee_rvn: f64, addr: &str) -> bool {
    vouts.iter().any(|o| {
        let paid = o.get("value").and_then(Value::as_f64).unwrap_or(0.0);
        if paid + 1e-8 < fee_rvn {
            return false;
        }
        o.get("scriptPubKey")
            .and_then(|s| s.get("addresses"))
            .and_then(Value::as_array)
            .map(|a| a.iter().any(|x| x.as_str() == Some(addr)))
            .unwrap_or(false)
    })
}

pub async fn fee_in_tx(txid: &str, fee_rvn: f64) -> Option<bool> {
    if txid.trim().is_empty() {
        return None;
    }
    let (_rate, addr) = crate::shop::fee_config();
    // 거래 색인(txindex)이 없는 노드도 우리 지갑에 들어온 거래는 안다.
    let tx = match crate::raven::call_rpc("getrawtransaction", json!([txid, 1])).await {
        Ok(tx) => tx,
        Err(_) => {
            let w = crate::raven::call_rpc("gettransaction", json!([txid, true])).await.ok()?;
            crate::raven::call_rpc("decoderawtransaction", json!([w["hex"].as_str()?])).await.ok()?
        }
    };
    Some(tx_pays_us(tx.get("vout")?.as_array()?, fee_rvn, &addr))
}

/// 이 결제에서 1% 가 **이미 체인으로** 나갔는가.
///
/// 🔴 손님이 내는 길이 둘인데 1% 가 나가는 방식이 다르다. 이걸 안 가르면
/// 우리 지갑을 쓴 손님의 결제에서 가게가 **2%** 를 낸다 — 실제로 그랬다.
///
/// | 낸 길 | 가게 주소에 들어온 것 | 1% 는 |
/// |---|---|---|
/// | 다른 지갑 (`raven:` 출력 하나) | 총액 100% | 아직 안 나감 → 장부에 적는다 |
/// | 우리 지갑 (`#pay`, 출력 둘) | 가게 몫 99% | 이미 나갔다 → 적지 않는다 |
///
/// `want` 는 가게 몫, `fee` 는 우리 몫이다.
pub fn already_on_chain(got: f64, want: f64, fee: f64) -> bool {
    // 1사토시 오차는 봐준다 — 8자리 반올림이 양쪽에서 일어난다.
    fee > 0.0 && got + 1e-8 < want + fee
}

/// 환불한 만큼 우리 몫을 **되돌린다.**
///
/// 🔴 환불이 개발비 장부를 전혀 안 건드리고 있었다. 손님에게 돈을 돌려준
/// 뒤에도 그 매출의 1% 는 가게가 우리에게 빚진 채로 남았다 —
/// **취소된 장사에서 우리가 돈을 받는 것**이고, 그건 받으면 안 되는 돈이다.
///
/// 🔴 **그 주문에 적힌 몫 안에서만** 되돌린다. 전에는 환불 금액만 보고 남은 빚에서 깎아서,
/// 받아 준 적 없는 늦은 돈을 돌려줘도 다른 손님 판매에서 쌓인 우리 몫이 줄었다.
/// - 장부에 있는 주문: 그 주문의 몫 − 이미 되돌린 것 까지.
/// - 체인을 확인하는 중(pending)인 주문: 거기서 줄인다.
/// - 그 밖(1% 가 체인으로 이미 나갔거나, 받아 준 적이 없는 돈): 0.
pub fn refund_credit(order: &str, refunded_rvn: f64) -> f64 {
    let (rate, _addr) = crate::shop::fee_config();
    if refunded_rvn <= 0.0 || rate <= 0.0 || order.is_empty() {
        return 0.0;
    }
    let _g = LEDGER_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let Some(mut v) = read_to_edit() else { return 0.0 };
    let back = round8(refunded_rvn * rate);
    if let Some(e) = v["pending"].as_array_mut().and_then(|p| p.iter_mut().find(|e| e["order"].as_str() == Some(order))) {
        let fee = e["fee"].as_f64().unwrap_or(0.0);
        let back = back.min(fee);
        e["fee"] = json!(round8(fee - back));
        return if write(&v).is_ok() { back } else { 0.0 };
    }
    let (mut fee, mut done) = (0.0, 0.0);
    for e in v["history"].as_array().into_iter().flatten() {
        if e["order"].as_str() == Some(order) && e.get("direct").is_none() { fee += e["rvn"].as_f64().unwrap_or(0.0); }
        if e["for"].as_str() == Some(order) { done -= e["rvn"].as_f64().unwrap_or(0.0); }
    }
    let owed = v["owed"].as_f64().unwrap_or(0.0);
    // 빚보다 많이 깎지 않는다. 마이너스 장부는 다음 매출을 공짜로 만든다.
    let back = round8(back.min(fee - done).min(owed));
    if back <= 0.0 {
        return 0.0;
    }
    v["owed"] = json!(round8(owed - back));
    if let Some(h) = v["history"].as_array_mut() {
        h.push(json!({ "order": "refund", "for": order, "rvn": -back, "at": now() }));
    }
    if write(&v).is_err() { return 0.0; }
    back
}

/// 받은 1% 를 장부에 적는다.
///
/// ## 🔴 **받은 그 순간의 시세를 같이 적는다**
///
/// 대표님: "만에 하나 돈을 받을 때 시점의 rvn 가격을 기록해 두는 게
///          좋을라나? 혹시 모르니 말야."
///
/// 「혹시」가 아니라 **필수**다. 나중에 이 RVN 을 팔 때 내는 세금이
/// `(판 금액 − 받았을 때 가액)` 으로 계산되는데, **받았을 때 가액을
/// 증명 못 하면 판 금액 전부가 차익으로 보일 여지가 있다.**
///
/// 그리고 **나중에 만들 수 없다.** 지난 시세를 짜맞춘 것은 증빙으로
/// 안 봐 줄 수 있다. 적는 시점은 지금뿐이다.
///
/// ⚠️ 매출장부(`ledger.rs`)는 이미 `1RVN당가격` 을 적고 있었다. 그런데
///    **우리 몫 장부만 안 적고 있었다** — `{order, rvn, at}` 이 전부였다.
///
/// ⚠️ 시세를 못 얻어도 **적는 것은 멈추지 않는다.** 1% 기록을 통째로
///    빠뜨리는 것이 시세 한 칸 비는 것보다 훨씬 나쁘다. 대신 **0 을 적지
///    않는다** — 0 을 적으면 나중에 「그때 0원이었다」로 읽힌다.
/// 장부를 그대로 보여 준다 — 화면이 「돈이 도는가」를 판단할 수 있게.
///
/// 🔴 숫자만 주지 않고 **마지막으로 적힌 때**를 같이 준다. 「쌓인 것 0」은
///    「아직 안 팔렸다」일 수도, **「걷는 길이 끊어졌다」**일 수도 있다.
///    그 둘은 완전히 다른 문제이고, 마지막 시각이 그것을 가른다.
pub fn snapshot() -> Value {
    let v = read();
    let hist = v["history"].as_array().cloned().unwrap_or_default();
    let last = hist.last().and_then(|e| e.get("at").cloned());
    json!({
        "owed": v["owed"].as_f64().unwrap_or(0.0),
        "sent_total": v["sent_total"].as_f64().unwrap_or(0.0),
        "count": hist.len(),
        "last_at": last,
        "why": if hist.is_empty() {
            "아직 한 번도 안 걷혔습니다. 판 것이 없으면 정상이고, 팔았는데도 0 이면 걷는 길이 끊어진 것입니다."
        } else {
            "걷히고 있습니다."
        },
    })
}

pub async fn accrue(order_addr: &str, fee_rvn: f64) {
    if fee_rvn <= 0.0 {
        return;
    }
    let (rate, _addr) = crate::shop::fee_config();
    if rate <= 0.0 {
        return;
    }

    // 🔴 시세는 **장부를 읽기 전에** 얻는다. 읽은 채 네트워크를 기다리면 그동안 송금이 장부를 줄였을 때
    //    옛 값 위에 덮어써서 이미 낸 금액이 되살아난다(이중 송금).

    // 🔴 **받은 그 순간의 시세를 같이 적는다. 나중에 못 만든다.**
    //
    // ⚠️ **달러를 기준으로 적는다.** 이 프로그램은 한국에서만 쓰는 것이
    //    아니다. 원화로만 적으면 브라질·독일 상인은 자기 세무에 못 쓴다.
    //    RVN/USD 가 세계 공통 기준이고, 각 나라 통화는 거기서 환산한다.
    //
    // ⚠️ 장부를 빌리기 **전에** 얻는다. 빌린 채로 기다리면 그동안 이 파일을
    //    아무도 못 만진다.
    //
    // ⚠️ 시세를 못 얻어도 **적는 것은 멈추지 않는다.** 1% 기록을 통째로
    //    빠뜨리는 것이 시세 한 칸 비는 것보다 훨씬 나쁘다. 그리고 **0 을
    //    적지 않는다** — 0 은 「그때 0원이었다」로 읽힌다.
    let (usd, src) = match crate::price::rvn_rate("USD".into()).await {
        Ok(r) => (
            r.get("rate").and_then(Value::as_f64),
            r.get("sources")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(Value::as_str).collect::<Vec<_>>().join("·"))
                .unwrap_or_default(),
        ),
        Err(e) => (None, format!("못 얻음: {e}")),
    };


    let _g = LEDGER_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let Some(mut v) = read_to_edit() else { return };
    // 기다리는 사이 환불로 줄었으면 줄어든 만큼만.
    let fee_rvn = v["pending"].as_array().and_then(|p| p.iter().find(|e| e["order"].as_str() == Some(order_addr))).and_then(|e| e["fee"].as_f64()).unwrap_or(fee_rvn);
    // 같은 주문을 두 번 적지 않는다. sweep 은 주기적으로 도는 함수라
    // 같은 주소를 다시 볼 수 있고, 그때마다 더하면 장부가 부풀어 오른다.
    let already = v["history"]
        .as_array()
        .map(|h| {
            h.iter()
                .any(|e| e.get("order").and_then(Value::as_str) == Some(order_addr))
        })
        .unwrap_or(false);
    if already {
        return;
    }

    let owed = round8(v["owed"].as_f64().unwrap_or(0.0) + fee_rvn);
    v["owed"] = json!(owed);
    if let Some(h) = v["history"].as_array_mut() {
        h.push(json!({
            "order": order_addr,
            "rvn": round8(fee_rvn),
            "at": now(),
            // 1 RVN 이 그때 몇 달러였나. 못 얻었으면 null 이고 까닭은 아래.
            "usd_per_rvn": usd,
            "price_src": src,
        }));
        // 장부가 무한히 자라면 가게 컴퓨터에서 이 파일을 읽는 데만 시간이
        // 걸린다. 합계(`owed`·`sent_total`)는 남고 낱개만 줄인다.
        let n = h.len();
        if n > 5_000 {
            h.drain(0..n - 5_000);
        }
    }
    if write(&v).is_err() {
        // No error contents: account data must never reach logs.
        eprintln!("개발비 적립 저장 실패 — 장부 확인 필요");
    }
}

/// 11-28 오락실 한 판 수수료를 **그 자리에서** 보냈다(arcade_invoice) — 쌓인 빚(`owed`)은 건드리지 않고 기록·보낸 합계만 남긴다.
/// 같은 판(`arcade:<청구서 주소>`)을 `accrue` 가 다시 적지 않게 history 의 order 칸을 같은 이름으로 쓴다.
pub(crate) fn record_direct(order: &str, rvn: f64, txid: &str) {
    if rvn <= 0.0 || order.is_empty() {
        return;
    }
    let _g = LEDGER_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let Some(mut v) = read_to_edit() else { return };
    let already = has_order(&v, order);
    if already {
        return;
    }
    v["sent_total"] = json!(round8(v["sent_total"].as_f64().unwrap_or(0.0) + rvn));
    if let Some(h) = v["history"].as_array_mut() {
        h.push(json!({ "order": order, "rvn": round8(rvn), "direct": true, "txid": txid, "at": now() }));
    }
    if write(&v).is_err() {
        eprintln!("개발비 기록 저장 실패 — 장부 확인 필요");
    }
}

/// 장부에 **아직 안 보낸 오락실 수수료**가 있나 — 마지막 「보냄」 뒤에 `arcade:` 판이 적혔나.
/// 있으면 자동 송금이 3분 대신 15초마다 보고, 지갑이 쓸 수 있게 되는 그 순간 보낸다(대표 11-28 「그때그때 보내야 보람이 있지」).
pub(crate) fn arcade_owed() -> bool {
    arcade_owed_in(&read())
}
pub(crate) fn arcade_owed_in(v: &Value) -> bool {
    if v["owed"].as_f64().unwrap_or(0.0) <= 0.0 {
        return false;
    }
    let Some(h) = v["history"].as_array() else { return false };
    for e in h.iter().rev() {
        if e.get("sent").is_some() {
            return false;
        }
        if e.get("direct").is_none() && e.get("order").and_then(Value::as_str).is_some_and(|o| o.starts_with("arcade:")) {
            return true;
        }
    }
    false
}
/// 오락실 수수료가 밀렸을 때 한 번에 보낼 수 있는 가장 작은 값 — 한 판 수수료의 바닥(arcade::split_price 의 먼지 한계 1000 atoms).
pub(crate) const ARCADE_MIN_RVN: f64 = 0.000_01;

fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// 지금 얼마가 쌓여 있나. 화면에 그대로 보여 준다.
#[tauri::command(async)]
pub fn fee_owed() -> Value {
    let v = read();
    let (rate, addr) = crate::shop::fee_config();
    json!({
        "owed": round8(v["owed"].as_f64().unwrap_or(0.0)),
        "sent_total": round8(v["sent_total"].as_f64().unwrap_or(0.0)),
        "count": v["history"].as_array().map(|h| h.len()).unwrap_or(0),
        "rate": rate,
        "address": addr,
        // 🔴 주소가 안 정해졌으면 「보낼 수 있다」고 말하면 안 된다. 눌렀다가
        // 실패하는 것보다 왜 못 누르는지 먼저 보이는 편이 낫다.
        "ready": looks_like_address(&addr),
        // 보내다 멈춘 기록이 다른 지갑 것이라 이어서 못 보낸다.
        "other_wallet": OTHER_WALLET.load(std::sync::atomic::Ordering::Relaxed),
    })
}

/// 쌓인 만큼 한 거래로 보낸다.
///
/// 🔴 순서가 중요하다. **거래가 나간 것을 확인한 뒤에** 장부를 줄인다.
/// 먼저 줄이면 인터넷이 한 번 끊길 때마다 그만큼이 사라진다.
/// 밀린 개발비를 **사장이 안 눌러도** 스스로 보낸다.
///
/// 🔴 다른 지갑으로 낸 결제는 총액이 가게 주소로 통째로 들어온다. 그 돈을
/// 움직일 수 있는 것은 가게 지갑뿐이라, 우리 몫은 **사장이 「개발비 보내기」를
/// 누를 때만** 나갔다. 안 누르면 영영 안 온다. 그건 받는 방식이 아니라
/// 기다리는 방식이다.
///
/// ## 암호를 저장하지 않는다
///
/// 가게 지갑은 암호로 잠겨 있다(실측). 자동으로 보내려면 암호가 필요한데,
/// **암호를 파일에 적어 두는 순간 그 컴퓨터를 가져간 사람이 가게 돈을 다
/// 가져간다.** 그래서 적지 않는다.
///
/// 대신 **이미 풀려 있는 순간**에 보낸다. 사장이 환불·발행·백업 때문에
/// 지갑을 풀면 그때 조용히 나간다. 잠겨 있으면 아무 일도 안 하고 다음을
/// 기다린다 — 잠금을 풀라고 조르지 않는다.
///
/// 암호가 아예 없는 지갑(개인이 돕는 노드 등)이면 언제나 바로 나간다.
pub fn start_auto_pay() {
    if !crate::single::alone() { return; }
    tauri::async_runtime::spawn(async {
        loop {
            // 3분마다 본다. 결제 하나에 곧바로 반응할 필요는 없다 —
            // 몇 분 늦게 가는 것이 지갑을 열어 두는 것보다 낫다.
            // 11-28 단, 오락실 한 판 수수료가 밀려 있으면 15초마다 — 지갑이 쓸 수 있게 되는 그 순간 보낸다(대표 「그때그때」).
            let arcade = arcade_owed();
            tokio::time::sleep(std::time::Duration::from_secs(if arcade { 15 } else { 180 })).await;
            let arcade = arcade_owed();
            // 🔴 막힌 표지는 지갑이 잠겨 있어도 읽기만으로 풀 수 있다. 보낼 때만 보면, 켤 때마다 한 번만 보내는 가게는
            //    「두 번 봐야 푼다」의 첫 번째에서 늘 끝나 우리 몫이 영영 막혔다.
            if let Some(_pay) = PayGuard::take() {
                clear_stuck(&crate::paths::app_file("payouts")).await;
            }
            // 쌓인 것이 보낼 값어치가 되나. 0.01 RVN 미만이면 보내는 데
            // 드는 값이 더 크다. (오락실 수수료는 대표 결정으로 예외 — 판마다 보낸다.)
            if read()["owed"].as_f64().unwrap_or(0.0) < 0.01 && !arcade {
                continue;
            }
            // 지금 풀려 있나. 잠겨 있으면 **아무 말 없이** 넘어간다.
            let spendable = crate::raven::wallet_lock_state()
                .await
                .ok()
                .and_then(|v| v["unlocked"].as_bool())
                .unwrap_or(false);
            if arcade {
                // 풀려 있거나 · 자동 판매가 이번 실행 동안 암호를 들고 있으면(auto.rs) 오락실 쪽이 잠깐 열어 보낸다.
                // 둘 다 아니면 조르지 않고 다음 바퀴를 기다린다.
                if spendable || crate::auto::armed_pass().is_some() {
                    let _ = crate::arcade_invoice::pay_owed_now().await;
                }
                continue;
            }
            if !spendable {
                continue;
            }
            let _ = fee_pay(None).await;
        }
    });
}

// 🔴 **끄는 길을 두지 않는다.** 처음엔 스위치를 만들었다가 지웠다.
//    개발비는 끌 수 있는 것이 아니고(랜딩에도 그렇게 적혀 있다),
//    「누르는 것을 잊어서 안 가는 것」은 끄는 것과 결과가 같다.
//    끄고 싶은 사람은 소스가 열려 있으니 포크하면 된다 — 그게 우리 주장이다.

#[tauri::command]
pub async fn fee_pay(passphrase: Option<String>) -> Result<Value, String> {
    crate::send::with_unlocked(passphrase.filter(|p| !p.is_empty()).or_else(crate::auto::armed_pass), || fee_pay_min(0.01)).await
}

/// 지갑이 방금 열렸을 때 밀린 몫이 있으면 한 번 보낸다. 적거나 이미 보내는 중이면 아무것도 안 한다.
/// (3분마다 보는 자동 송금은 30초만 열리는 지갑을 거의 못 만났다.)
pub(crate) fn pay_while_open() -> std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send>> {
    Box::pin(async {
        if read()["owed"].as_f64().unwrap_or(0.0) >= 0.01 {
            let _ = fee_pay_min(0.01).await;
        }
    })
}

/// 한 거래로 보내는 가장 큰 금액. 넘는 몫은 다음 바퀴에 이어 보낸다.
/// 🔴 전에는 이 금액을 **넘으면 아예 안 보냈다** — 많이 판 가게일수록 우리 몫이 영영 안 왔다.
const ONE_PAY_MAX: f64 = 1_000.0;
fn pay_amount(owed: f64, min_rvn: f64) -> Option<f64> {
    (owed.is_finite() && owed >= min_rvn.max(ARCADE_MIN_RVN)).then(|| round8(owed.min(ONE_PAY_MAX)))
}

/// 장부에서 보낸 만큼 뺀다(같은 거래는 한 번만).
fn mark_sent(sent: f64, txid: &str) -> Result<f64, String> {
    let _g = LEDGER_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut fresh = read_checked()?;
    let owed = fresh["owed"].as_f64().unwrap_or(0.0);
    if fresh["history"].as_array().is_some_and(|h| h.iter().any(|e| e.get("sent").is_some() && e["txid"].as_str() == Some(txid))) {
        return Ok(owed);
    }
    let left = round8((owed - sent).max(0.0));
    fresh["owed"] = json!(left);
    fresh["sent_total"] = json!(round8(fresh["sent_total"].as_f64().unwrap_or(0.0) + sent));
    if let Some(h) = fresh["history"].as_array_mut() {
        h.push(json!({ "sent": sent, "txid": txid, "at": now() }));
    }
    write(&fresh)?;
    Ok(left)
}

const FEE_COMMENT: &str = "RavenVault Desktop 개발비";

/// 남은 「보냈는지 모름」 표지를 지갑 기록으로 판정한다. Some(Some(txid)) = 나갔다 · Some(None) = 안 나갔다 · None = 모른다.
/// - 같은 주소로 가는 다른 송금(오락실·마주)과 섞이지 않게 **우리가 적은 메모**가 있는 줄만 본다.
/// - 이미 장부에 뺀 거래(`known`)는 그 송금이 아니다. 버려지거나 충돌한 거래도 아니다.
/// - `whole` = 표지 시각보다 앞까지 다 읽었다. 아니면 「안 나갔다」고 말하지 않는다.
fn stuck_verdict(rows: &[Value], sent: f64, addr: &str, since: i64, known: &[String], whole: bool) -> Option<Option<String>> {
    let hit = rows.iter().find(|r| r["category"] == "send" && r["address"].as_str() == Some(addr)
        && r["comment"].as_str() == Some(FEE_COMMENT)
        && (r["amount"].as_f64().unwrap_or(0.0) + sent).abs() < 5e-9 && r["time"].as_i64().unwrap_or(0) >= since - 600
        && r["abandoned"] != true && r["confirmations"].as_i64().unwrap_or(0) >= 0
        && r["txid"].as_str().is_some_and(|t| !known.iter().any(|k| k == t)));
    if let Some(r) = hit {
        return r["txid"].as_str().map(|t| Some(t.to_string()));
    }
    whole.then_some(None)
}

/// 이 지갑의 표시 — 표지를 남긴 지갑과 지금 지갑이 다르면 판정하지 않는다.
async fn wallet_mark() -> String {
    crate::raven::call_rpc("getwalletinfo", json!([])).await.ok()
        .and_then(|v| ["hdseedid", "hdmasterkeyid"].iter().find_map(|k| v[*k].as_str().map(str::to_string))).unwrap_or_default()
}

/// 「안 나갔다」를 처음 본 때(표지 시각, 본 시각). 30초 넘게 띄워 두 번 봐야 표지를 내린다.
static NOT_SEEN: std::sync::Mutex<(i64, i64)> = std::sync::Mutex::new((0, 0));

/// 멈춘 표지를 남긴 지갑이 지금 지갑과 다르다(개발비 칸에 한 줄로 알린다).
static OTHER_WALLET: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// 🔴 예전 판은 지갑이 잠겨서 거절된 것까지 「모름」으로 남겨 그 뒤 모든 보내기를 막았다. 지갑 기록을 보고 푼다.
async fn clear_stuck(dir: &std::path::Path) {
    let marker = dir.join("devfee.pending");
    let Ok(bytes) = std::fs::read(&marker) else {
        OTHER_WALLET.store(false, std::sync::atomic::Ordering::Relaxed);
        return;
    };
    let since = std::fs::metadata(&marker).and_then(|m| m.modified()).ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_secs() as i64).unwrap_or_else(now);
    if now() - since < 600 {
        return;
    }
    let intent: Value = bytes.iter().position(|b| *b == b'\n').and_then(|i| serde_json::from_slice(&bytes[i + 1..]).ok()).unwrap_or(Value::Null);
    let (Some(sent), Some(addr)) = (intent["owed"].as_f64(), intent["address"].as_str()) else { return };
    // 다른 지갑이면 「나갔다」는 믿어도 「안 나갔다」는 말하지 않는다. 노드가 답을 못 했으면(빈 값) 다음에 다시 본다.
    let mark = wallet_mark().await;
    let was = intent["wallet"].as_str().unwrap_or("");
    if !was.is_empty() && mark.is_empty() {
        return;
    }
    let same = was.is_empty() || was == mark;
    OTHER_WALLET.store(!same, std::sync::atomic::Ordering::Relaxed);
    let known: Vec<String> = read()["history"].as_array().map(|h| h.iter().filter_map(|e| e["txid"].as_str().map(str::to_string)).collect()).unwrap_or_default();
    // 많이 파는 가게는 표지 뒤로 줄이 수천 개 쌓인다 — 표지 시각보다 앞이 나올 때까지 넘겨 본다.
    let mut verdict = None;
    for page in 0..200 {
        let Ok(rows) = crate::raven::call_rpc("listtransactions", json!(["*", 1_000, page * 1_000, true])).await else { return };
        let rows = rows.as_array().cloned().unwrap_or_default();
        let oldest = rows.iter().filter_map(|r| r["time"].as_i64()).min().unwrap_or(0);
        let whole = !(page == 0 && rows.is_empty()) && (rows.len() < 1_000 || oldest < since - 600);
        verdict = stuck_verdict(&rows, sent, addr, since, &known, whole && same);
        if verdict.is_some() || whole || rows.is_empty() {
            break;
        }
    }
    match verdict {
        None => {}
        Some(Some(txid)) => {
            if mark_sent(sent, &txid).is_ok() {
                let _ = std::fs::remove_file(&marker);
                OTHER_WALLET.store(false, std::sync::atomic::Ordering::Relaxed);
            }
        }
        Some(None) => {
            let mut seen = NOT_SEEN.lock().unwrap_or_else(|e| e.into_inner());
            if seen.0 != since {
                *seen = (since, now());
            } else if now() - seen.1 >= 30 {
                let _ = std::fs::remove_file(&marker);
            }
        }
    }
}

#[cfg(feature = "regtest-harness")]
pub(crate) async fn look_at_stuck() { let _pay = PayGuard::take().expect("보내는 중"); clear_stuck(&crate::paths::app_file("payouts")).await }

/// `fee_pay` 와 같다 — 보낼 바닥만 다르다(오락실 수수료가 밀렸을 때 `ARCADE_MIN_RVN`).
pub(crate) async fn fee_pay_min(min_rvn: f64) -> Result<Value, String> {
    // 🔴 한 번에 하나만. 자동 송금과 단추가 겹치면 같은 `owed` 를 두 번 보낸다.
    let Some(_pay) = PayGuard::take() else {
        return Err("이미 개발비를 보내는 중입니다. 잠시 뒤에 다시 확인해 주세요.".into());
    };
    // 🔴 막힌 표지를 **먼저** 푼다. 금액을 읽은 뒤에 풀면 이미 나간 만큼을 또 보낸다.
    let dir = crate::paths::app_file("payouts");
    clear_stuck(&dir).await;
    let owed = round8(read_checked()?["owed"].as_f64().unwrap_or(0.0));
    let (_rate, addr) = crate::shop::fee_config();

    // regtest 시험(기본 빌드에는 없다)의 주소는 R 로 시작하지 않는다.
    if !cfg!(feature = "regtest-harness") && !looks_like_address(&addr) {
        return Err("보낼 주소가 아직 정해지지 않았습니다.".into());
    }
    // 수수료보다 적은 돈을 보내면 보내는 값보다 드는 값이 크다.
    let Some(amount) = pay_amount(owed, min_rvn) else {
        return Err("아직 보낼 만큼 쌓이지 않았습니다.".into());
    };

    let intent = serde_json::to_vec(&json!({"owed": amount, "address": addr, "wallet": wallet_mark().await})).map_err(|_| "정산 기록 오류")?;
    let id = format!("{:032x}", rand::random::<u128>());
    let guard = match crate::payout_guard::begin(&dir, "devfee", &id, &intent)? {
        crate::payout_guard::Begin::New(g) => g,
        crate::payout_guard::Begin::Done(_) => return Err("이미 처리한 정산입니다.".into()),
    };
    let sent = crate::raven::call_rpc_detailed("sendtoaddress", json!([addr, amount, FEE_COMMENT, "", false])).await;
    let txid = match sent {
        Ok(v) => v.as_str().unwrap_or_default().to_string(),
        // 노드가 거절했다(잠김·잔액 부족) · 닿지도 못했다 — 안 나간 것이 확실하니 표지를 거둔다. 남기면 다음부터 영영 못 보낸다.
        Err(f) if f.code.is_some() || !f.message.starts_with(crate::raven::SENT_UNKNOWN) => {
            let _ = guard.abandon_unsent();
            return Err(f.message);
        }
        Err(f) => return Err(f.message),
    };
    if txid.is_empty() {
        // 노드가 거래 번호를 안 줬으면 나갔는지 알 수 없다. 장부를 안 줄인다.
        return Err("보내지 못했습니다. 지갑이 잠겨 있는지 확인해 주세요.".into());
    }
    crate::refund::remember_ours(&txid);

    // 나간 것을 확인했다. 이제 **보낸 만큼만** 뺀다 — 그 사이 새로 쌓인 것은 남는다.
    let left = mark_sent(amount, &txid)?;
    guard.complete(&txid)?;

    Ok(json!({ "txid": txid, "sent": amount, "left": left }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 많이_쌓여도_나눠서_보낸다() {
        assert_eq!(pay_amount(0.005, 0.01), None);
        assert_eq!(pay_amount(12.5, 0.01), Some(12.5));
        assert_eq!(pay_amount(25_000.0, 0.01), Some(1_000.0), "1,000 을 넘는다고 안 보내면 우리 몫이 영영 안 온다");
        assert_eq!(pay_amount(f64::NAN, 0.01), None);
    }

    #[test]
    fn 막힌_표지는_지갑_기록으로만_푼다() {
        let row = |amount: f64, time: i64| json!({ "category": "send", "address": "Rus", "comment": FEE_COMMENT, "amount": amount, "time": time, "txid": "t1", "confirmations": 3 });
        let v = |r: Value, known: &[String], whole| stuck_verdict(&[r], 5.0, "Rus", 1_000, known, whole);
        assert_eq!(v(row(-5.0, 1_000), &[], false), Some(Some("t1".into())), "나갔다");
        assert_eq!(v(row(-4.0, 1_000), &[], true), Some(None), "안 나갔다");
        assert_eq!(v(row(-4.0, 1_000), &[], false), None, "그때까지 다 못 봤으면 모른다");
        assert_eq!(v(row(-5.0, 1_000), &["t1".into()], true), Some(None), "앞서 뺀 송금을 이번 것으로 보지 않는다");
        let mut other = row(-5.0, 1_000);
        other["comment"] = json!("RavenVault 오락실 수수료");
        assert_eq!(v(other, &[], true), Some(None), "다른 몫과 섞지 않는다");
        let mut dead = row(-5.0, 1_000);
        dead["abandoned"] = json!(true);
        assert_eq!(v(dead, &[], true), Some(None));
    }

    /// 🔴 `fee.json` 에 실제로 들어 있던 자리 표시 글자다. 이게 통과하면
    /// 우리 수수료가 존재하지 않는 주소로 나간다 — 체인은 되돌리지 않는다.
    #[test]
    fn the_placeholder_that_was_really_in_the_config_is_refused() {
        assert!(!looks_like_address("RSomewhere"));
        assert!(!looks_like_address(""));
        assert!(!looks_like_address("  "));
    }

    /// 노드가 검사해 준 진짜 주소는 통과해야 한다. 안 그러면 켜도 못 보낸다.
    #[test]
    fn the_validated_address_passes() {
        assert!(looks_like_address("RLFnbkjmf1VCVq7D9TZvRp7fv6W97rm2cB"));
    }

    #[test]
    fn round8_keeps_what_the_chain_can_hold() {
        assert_eq!(round8(0.123_456_789), 0.123_456_79);
        assert_eq!(round8(1.0), 1.0);
    }

    /// 🔴 0 이하를 적으면 장부가 이상해진다. 음수 수수료는 우리가 가게에
    /// 돈을 주는 것이고, 그런 길은 있어서는 안 된다.
    #[test]
    fn nothing_is_written_for_a_zero_or_negative_fee() {
        // 🔴 대표님의 **진짜 장부**를 건드리면 안 된다. 여태 이 시험이
        //    실제 devfee.json 을 읽고 있었고, 앱이 돌면서 거기 기록이
        //    쌓이자 시험이 깨졌다 — 시험이 남의 돈 장부를 보고 있었다.
        //    옆의 환불 시험처럼 공용 자물쇠를 잡고 임시 폴더로 보낸다.
        let _g = crate::paths::TEST_ENV.lock().unwrap_or_else(|e| e.into_inner());
        let d = crate::paths::test_fixture_root().join("playx-devfee-zero-test");
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        std::env::set_var("PLAYX_RAVEN_HOME", &d);
        // 파일을 안 건드리는 것으로 확인한다 — accrue 는 0 이하에서 즉시 나간다.
        let before = std::fs::read(ledger_file()).ok();
        tauri::async_runtime::block_on(accrue("RtestZero", 0.0));
        tauri::async_runtime::block_on(accrue("RtestNeg", -5.0));
        assert_eq!(std::fs::read(ledger_file()).ok(), before);
        let _ = std::fs::remove_dir_all(&d);
    }

    /// 11-28 오락실 수수료: 마지막 「보냄」 뒤에 적힌 `arcade:` 판이 있을 때만 「밀림」 — 그 자리에서 보낸 판(direct)은 빚이 아니다.
    #[test]
    fn 오락실_수수료_밀림은_보낸_뒤에_적힌_판만() {
        let v = |owed: f64, h: Value| json!({ "owed": owed, "sent_total": 0.0, "history": h });
        assert!(!arcade_owed_in(&v(0.0, json!([]))));
        assert!(arcade_owed_in(&v(0.01, json!([{ "order": "arcade:Rabc", "rvn": 0.01 }]))));
        assert!(!arcade_owed_in(&v(0.01, json!([{ "order": "Rshop", "rvn": 0.01 }]))), "가게 주문은 예전처럼 3분 바퀴");
        assert!(!arcade_owed_in(&v(0.01, json!([{ "order": "arcade:Rabc", "rvn": 0.01 }, { "sent": 0.01, "txid": "t" }]))), "보낸 뒤에는 없다");
        assert!(!arcade_owed_in(&v(0.5, json!([{ "order": "arcade:Rabc", "rvn": 0.01, "direct": true, "txid": "t" }]))), "그 자리에서 보낸 판");
    }

    /// 그 자리에서 보낸 판은 빚을 늘리지 않고, 같은 판을 나중에 `accrue` 가 다시 적지 않는다.
    #[test]
    fn 그_자리에서_보낸_판은_다시_적지_않는다() {
        let _g = crate::paths::TEST_ENV.lock().unwrap_or_else(|e| e.into_inner());
        let d = crate::paths::test_fixture_root().join("playx-devfee-arcade-direct-test");
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        std::env::set_var("PLAYX_RAVEN_HOME", &d);
        record_direct("arcade:Rinv1", 0.01, &"a".repeat(64));
        record_direct("arcade:Rinv1", 0.01, &"a".repeat(64));
        tauri::async_runtime::block_on(accrue("arcade:Rinv1", 0.01));
        let v = read();
        assert_eq!(v["owed"].as_f64().unwrap(), 0.0);
        assert_eq!(v["sent_total"].as_f64().unwrap(), 0.01);
        assert_eq!(v["history"].as_array().unwrap().len(), 1);
        let _ = std::fs::remove_dir_all(&d);
        std::env::remove_var("PLAYX_RAVEN_HOME");
    }

    /// 🔴 송금은 한 번에 하나만 — 두 번째는 기다리지 않고 돌려보내고, 첫째가 끝나면 다시 잡을 수 있다.
    #[test]
    fn only_one_payment_at_a_time() {
        let a = PayGuard::take().expect("처음엔 잡힌다");
        assert!(PayGuard::take().is_none(), "보내는 중에는 못 잡는다");
        drop(a);
        assert!(PayGuard::take().is_some(), "끝나면 다시 잡힌다");
    }

    /// 🔴 자동 송금에 **끄는 길이 있으면 안 된다.** 한 번 만들었다가 지웠고,
    /// 다시 들어오지 못하게 여기서 막는다. 「누르는 것을 잊어서 안 가는 것」은
    /// 끄는 것과 결과가 같다.
    #[test]
    fn 자동_송금을_끌_수_있는_길이_없다() {
        // 🔴 이 시험은 **자기 소스를 읽는다.** 금지어를 그대로 적으면 자기
        //    자신에 걸려 늘 실패한다. 조립해서 쓴다 — 이 저장소에서 같은
        //    함정을 네 번째로 본다.
        //
        //    그리고 이 시험은 여태 **한 번도 안 돌았다.** 위 시험의 본문이
        //    깨져 있어서 이게 안쪽 함수가 됐고, 안쪽 함수의 `#[test]` 는
        //    무시된다. 「있는데 안 도는 코드」가 시험에도 있었다.
        let src = include_str!("devfee.rs");
        for banned in [
            format!("fee{}auto{}set", "_", "_"),
            format!("auto{}off", "_"),
            format!("devfee{}auto", "-"),
        ] {
            let banned = banned.as_str();
            assert!(!src.contains(banned), "개발비를 끄는 길이 생겼다: {banned}");
        }
        assert!(src.contains("start_auto_pay"), "자동 송금이 있어야 한다");
        // 🔴 암호를 파일에 적으면 그 컴퓨터를 가져간 사람이 가게 돈을 다 가져간다.
        for banned in [
            format!("pass{}\"", "phrase"),
            format!("wallet{}{}", "pass", "phrase"),
        ] {
            let banned = banned.as_str();
            assert!(!src.contains(banned), "개발비 코드가 지갑 암호를 만지고 있다: {banned}");
        }
    }

    /// 🔴 환불했는데 그 매출의 1% 를 계속 받고 있던 것.
    #[test]
    fn 환불하면_우리_몫도_되돌린다() {
        // 🔴 대표님의 진짜 장부를 건드리면 안 된다. `paths.rs` 의 공용
        //    자물쇠를 잡고 임시 폴더로 보낸다.
        let _g = crate::paths::TEST_ENV.lock().unwrap_or_else(|e| e.into_inner());
        let d = crate::paths::test_fixture_root().join("playx-devfee-refund-test");
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        std::env::set_var("PLAYX_RAVEN_HOME", &d);
        {
            tauri::async_runtime::block_on(accrue("Rorder1", 1.0)); // 100 RVN 매출의 1%
            assert_eq!(fee_owed()["owed"].as_f64().unwrap(), 1.0);
            // 50 RVN 을 환불하면 0.5 를 깎는다.
            assert_eq!(refund_credit("Rorder1", 50.0), 0.5);
            assert_eq!(fee_owed()["owed"].as_f64().unwrap(), 0.5);
            // 빚보다 많이 환불해도 마이너스로 안 간다.
            assert_eq!(refund_credit("Rorder1", 10_000.0), 0.5);
            assert_eq!(fee_owed()["owed"].as_f64().unwrap(), 0.0);
            // 빚이 0 이면 깎았다고 거짓말하지 않는다.
            assert_eq!(refund_credit("Rorder1", 50.0), 0.0);
            // 받아 준 적 없는 돈을 돌려줘도 다른 주문의 몫은 그대로다.
            tauri::async_runtime::block_on(accrue("Rorder2", 3.0));
            assert_eq!(refund_credit("Rlate", 10_000.0), 0.0);
            assert_eq!(fee_owed()["owed"].as_f64().unwrap(), 3.0);
            // 체인을 확인하는 중인 주문은 기다리는 몫에서 줄고, 줄어든 만큼만 적힌다.
            defer("Rorder3", &["t".into()], 2.0, 200.0, 198.0);
            assert_eq!(refund_credit("Rorder3", 100.0), 1.0);
            tauri::async_runtime::block_on(accrue("Rorder3", 2.0));
            assert_eq!(fee_owed()["owed"].as_f64().unwrap(), 4.0);
            // 다 돌려줘서 0 이 된 줄은 지운다(1분마다 묻기만 하는 줄이 쌓이지 않게).
            defer("Rorder4", &["t".into()], 2.0, 200.0, 198.0);
            assert_eq!(refund_credit("Rorder4", 200.0), 2.0);
            tauri::async_runtime::block_on(settle_deferred());
            assert!(!read()["pending"].as_array().unwrap().iter().any(|e| e["order"] == "Rorder4"));
            // 장부를 잠깐 못 읽어도 몫을 잃지 않는다.
            let kept = std::fs::read(ledger_file()).unwrap();
            std::fs::remove_file(ledger_file()).unwrap();
            std::fs::create_dir(ledger_file()).unwrap();
            defer("Rorder5", &["t".into()], 5.0, 500.0, 495.0);
            std::fs::remove_dir(ledger_file()).unwrap();
            std::fs::write(ledger_file(), kept).unwrap();
            tauri::async_runtime::block_on(settle_deferred());
            let v = read();
            assert!(has_order(&v, "Rorder5") || v["pending"].as_array().unwrap().iter().any(|e| e["order"] == "Rorder5" && e["fee"] == 5.0));
        }
        let _ = std::fs::remove_dir_all(&d);
        std::env::remove_var("PLAYX_RAVEN_HOME");
    }

    /// 🔴 우리 지갑으로 낸 손님의 결제에서 가게가 2% 를 내던 것.
    #[test]
    fn 우리_지갑으로_내면_장부에_또_적지_않는다() {
        // 총액 100, 가게 몫 99, 우리 몫 1.
        // 다른 지갑: 가게 주소에 100 이 들어온다 → 아직 안 냈다.
        assert!(!already_on_chain(100.0, 99.0, 1.0), "총액이 다 왔으면 장부에 적어야 한다");
        // 우리 지갑: 가게 주소에 99 만 들어온다 → 체인에서 이미 냈다.
        assert!(already_on_chain(99.0, 99.0, 1.0), "99%만 왔으면 이미 나간 것이다");
        // 1사토시 더 들어온 경우도 「이미 나갔다」로 본다.
        assert!(already_on_chain(99.000000005, 99.0, 1.0));
        // 조금 더 낸 손님(총액보다 많이) — 아직 안 낸 것이다.
        assert!(!already_on_chain(100.5, 99.0, 1.0));
        // 우리 몫이 0 이면 가를 것이 없다.
        assert!(!already_on_chain(50.0, 50.0, 0.0));
    }



    /// 🔴 페이블 지적. 금액만 보면 99% 송금으로 1% 를 건너뛸 수 있다.
    /// 체인에서 **우리 주소로 나간 출력**을 보면 흉내 낼 수 없다.
    #[test]
    fn 우리_주소로_간_출력이_있어야_이미_낸_것이다() {
        let us = "RLFnbkjmf1VCVq7D9TZvRp7fv6W97rm2cB";
        let vout = |v: f64, a: &str| {
            json!({ "value": v, "scriptPubKey": { "addresses": [a] } })
        };
        // 우리 지갑 결제: 가게 99 + 우리 1
        let ours = vec![vout(99.0, "Rshop"), vout(1.0, us)];
        assert!(tx_pays_us(&ours, 1.0, us));
        // 🔴 우회 시도: 외부 지갑으로 99 만 보냄. 우리 출력이 없다.
        let dodge = vec![vout(99.0, "Rshop")];
        assert!(!tx_pays_us(&dodge, 1.0, us), "99%만 보내는 우회를 잡아야 한다");
        // 우리 주소로 가긴 했는데 액수가 모자란 경우도 아니다.
        let short = vec![vout(99.0, "Rshop"), vout(0.1, us)];
        assert!(!tx_pays_us(&short, 1.0, us), "모자란 액수를 낸 것으로 치면 안 된다");
    }

    /// 🔴 **우리 몫을 적는 자리가 몇 군데인지 세어 둔다.**
    ///
    /// 2026-09-06 실측: 개발비 주소 수령 **0건**. 원인은 `accrue` 를 부르는 곳이
    /// 온 코드에 `sweep_payments` **하나뿐**이었고, 그 루프가 `order_state` 에
    /// 있는 주문만 봤다는 것이다. 자판기 주문은 거기 안 들어간다 —
    /// 그래서 자판기·온라인 판매는 1% 가 한 푼도 안 걷혔다.
    ///
    /// 화면에는 「1%」라고 적혀 있었고 코드에도 계산이 있었다. 다만 **부르는 줄이
    /// 없었다.** 이 시험은 그 줄이 사라지면 빨개진다.
    #[test]
    fn every_way_money_comes_in_writes_our_share() {
        let auto = include_str!("auto.rs");
        let server = include_str!("server.rs");

        assert!(
            auto.contains("devfee::accrue"),
            "자판기 판매가 우리 몫을 안 적는다 — auto.rs 에 accrue 호출이 없다.\n             화면에는 1% 라고 적히는데 장부에는 한 줄도 안 남는다."
        );
        assert!(
            server.contains("devfee::defer(") && server.contains("devfee::settle_deferred()"),
            "가게 주문이 우리 몫을 안 적는다 — server.rs 에 defer 호출이 없다."
        );

        // 물건이 나가기 **전에** 적으면, 전송이 실패한 주문의 1% 를 가게에 물린다.
        let 보낸뒤 = auto.find("remember_ours");
        let 적는곳 = auto.find("devfee::accrue");
        assert!(
            matches!((보낸뒤, 적는곳), (Some(a), Some(b)) if b > a),
            "자판기가 물건을 보내기 **전에** 우리 몫을 적는다 — 실패한 주문까지 물린다."
        );

        // 두 번 떼지 않는지: 체인에 이미 있는지 보고 적어야 한다.
        assert!(
            auto.contains("fee_in_tx"),
            "자판기가 공개 장부를 안 보고 적는다 — 우리 지갑으로 낸 손님에게서 1% 를 두 번 뗀다."
        );
    }

    /// 🔴 「쌓인 것 0」이 두 가지 뜻이라는 것을 화면이 가릴 수 있어야 한다.
    ///    ① 아직 안 팔렸다 → 정상
    ///    ② 팔았는데도 0 → **걷는 길이 끊어졌다**
    ///    마지막으로 적힌 때가 그 둘을 가른다. 그래서 snapshot 이 그걸 준다.
    #[test]
    fn the_ledger_says_whether_money_is_flowing() {
        let s = snapshot();
        for k in ["owed", "sent_total", "count", "last_at", "why"] {
            assert!(s.get(k).is_some(), "장부 요약에 `{k}` 가 없다 — 화면이 판단을 못 한다");
        }
        let why = s["why"].as_str().unwrap_or("");
        assert!(!why.is_empty(), "숫자만 주면 사장은 판단을 못 한다. 뜻을 같이 적어야 한다");
        // 한 번도 안 걷혔으면 그 사실을 **그 문장 안에서** 말해야 한다
        if s["count"].as_u64() == Some(0) {
            assert!(
                why.contains("끊어진") || why.contains("한 번도"),
                "0 인데 그 뜻을 안 알려 준다: {why}"
            );
        }
    }
}
