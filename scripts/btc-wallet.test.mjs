// 12-03 비트코인 지갑(BIP84) — 규칙·주소·계획·두 장부 합치기·서명 거래 검증.
//   node --test scripts/btc-wallet.test.mjs
// 🔴 실제 열쇠·지갑·네트워크 없음. BIP39 공개 시험 단어(abandon…about)·가짜 txid 만 쓴다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { secp256k1 } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { ripemd160 } from '@noble/hashes/ripemd160';

const root = resolve(import.meta.dirname, '..');
const read = (p) => readFileSync(resolve(root, p), 'utf8');
async function moduleAt(code) {
  const built = await build({ stdin: { contents: code, resolveDir: root, loader: 'ts' }, bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const mod = { exports: {} };
  new Function('require', 'exports', 'module', built.outputFiles[0].text)(createRequire(import.meta.url), mod.exports, mod);
  return mod.exports;
}
const B = await moduleAt(`export * from './core/btc/rules.ts'; export * from './core/btc/esplora.ts'; export * from './core/btc/derive.ts';`);
const hex = (b) => Buffer.from(b).toString('hex');
const unhex = (s) => Uint8Array.from(Buffer.from(s, 'hex'));

// ── base58 (시험 안에서만) ────────────────────────────────────────────
const A58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58dec(s) { let n = 0n; for (const c of s) n = n * 58n + BigInt(A58.indexOf(c)); let h = n.toString(16); if (h.length % 2) h = '0' + h; const z = s.match(/^1*/)[0].length; return Uint8Array.from([...new Array(z).fill(0), ...unhex(h)]); }
function b58enc(b) { let n = BigInt('0x' + (hex(b) || '0')); let s = ''; while (n > 0n) { s = A58[Number(n % 58n)] + s; n /= 58n; } for (const x of b) { if (x) break; s = '1' + s; } return s; }
function zpubToXpub(z) { const raw = b58dec(z); const body = Uint8Array.from([0x04, 0x88, 0xb2, 0x1e, ...raw.slice(4, 78)]); const sum = sha256(sha256(body)).slice(0, 4); return b58enc(Uint8Array.from([...body, ...sum])); }

test('BIP84 공식 시험 벡터 — xpub 에서 같은 주소', () => {
  const xpub = zpubToXpub('zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs');
  const acct = B.accountFromXpub(xpub);
  assert.equal(acct.address(0, 0), 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu');
  assert.equal(acct.address(0, 1), 'bc1qnjg0jd8228aq7egyzacy8cys3knf9xvrerkf9g');
  assert.equal(acct.address(1, 0), 'bc1q8c6fshw2dlwun7ekn9qwf37cu2rn755upcp6el');
  assert.equal(B.BTC_PATHS.main.receive, "m/84'/0'/0'/0/i");
  assert.equal(B.BTC_PATHS.main.change, "m/84'/0'/0'/1/i");
  // 개인 확장키는 받지 않는다.
  assert.throws(() => B.accountFromXpub('xprv9s21ZrQH143K3GJpoapnV8SFfukcVBSfeCficPSGfubmSFDxo1kuHnLisriDvSnRRuL2Qrg5ggqHKNVpxR86QEC8w35uxmGoggxtQTPvfUu'));
});

test('받는 주소 검사 — 메인넷 bc1/1/3 · 체크섬 · 망 · RVN', () => {
  const ok = (a, kind) => { const r = B.checkBtcAddress(a); assert.ok(r.ok, a); assert.equal(r.kind, kind, a); return r; };
  assert.equal(hex(ok('bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', 'p2wpkh').script), '0014751e76e8199196d454941c45d1b3a323f1433bd6');
  ok('BC1QW508D6QEJXTDG4Y5R3ZARVARY0C5XW7KV8F3T4', 'p2wpkh');
  ok('bc1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3qccfmv3', 'p2wsh');
  assert.equal(hex(ok('bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0', 'p2tr').script), '512079be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798');
  assert.equal(hex(ok('1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2', 'p2pkh').script), '76a91477bff20c60e522dfaa3350c39b030a5d004e839a88ac');
  assert.equal(hex(ok('3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy', 'p2sh').script), 'a914b472a266d0bd89c13706a4132ccfb16f7c3b9fcb87');
  ok('bitcoin:bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4?amount=0.0001', 'p2wpkh');
  ok('  bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4\n', 'p2wpkh');
  const bad = (a, reason) => assert.deepEqual(B.checkBtcAddress(a), { ok: false, reason }, a);
  bad('', 'empty');
  bad('bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t5', 'checksum');
  bad('bc1qw508d6qejxtdg4y5r3zArvary0c5xw7kv8f3t4', 'checksum');
  bad('bc1pw508d6qejxtdg4y5r3zarvary0c5xw7kw508d6qejxtdg4y5r3zarvary0c5xw7k7grplx', 'checksum'); // 판 1 + 옛 체크섬(BIP350)
  bad('tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx', 'network');
  bad('mipcBbFg9gMiCh81Kj8tqqdgoZub1ZJRfn', 'network');
  bad('1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN3', 'checksum');
  bad('RXissueAssetXXXXXXXXXXXXXXXXXhhZGt', 'rvn');
  bad('lnbc1500n1pslw', 'format');
  assert.ok(B.checkBtcAddress('tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx', 'test').ok, '시험넷 표시일 때만');
});

const coin = (v, i = 0, chain = 0) => ({ txid: String(i + 1).padStart(2, '0').repeat(32), vout: i, value: BigInt(v), chain, index: i, address: 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu' });
const plan = (utxos, amount, feeRate = 2) => B.planSend({ utxos, toScriptLen: 22, to: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', amount, feeRate, changeIndex: 3 });

test('계획 — 한도 0.001 BTC · 먼지 · 거스름 · 모두 보내기 · 수수료 상한', () => {
  assert.equal(B.BTC_LIMIT_SATS, 100000n);
  assert.equal(B.satsToBtcText(B.BTC_LIMIT_SATS), '0.001');
  assert.deepEqual(plan([coin(500000)], 100001n), { ok: false, problem: 'limit' });
  assert.deepEqual(plan([coin(500000)], 545n), { ok: false, problem: 'dust' });
  assert.deepEqual(plan([coin(1000)], 900n), { ok: false, problem: 'balance' });
  assert.deepEqual(plan([], 900n), { ok: false, problem: 'no_coins' });
  const p = plan([coin(30000, 0), coin(80000, 1)], 50000n).plan;
  assert.equal(p.inputs.length, 1, '큰 동전부터');
  assert.equal(p.vbytes, B.estimateVbytes(1, [22, 22]));
  assert.equal(p.fee, BigInt(p.vbytes * 2));
  assert.equal(p.amount + p.change.value + p.fee, 80000n, '합계가 딱 맞다');
  assert.equal(p.change.index, 3);
  // 거스름이 먼지면 수수료로
  const d = plan([coin(50500)], 50000n, 1).plan;
  assert.equal(d.change, null); assert.equal(d.fee, 500n);
  // 모두 보내기 — 거스름 없음
  const all = plan([coin(30000, 0), coin(20000, 1)], 'all').plan;
  assert.equal(all.change, null); assert.equal(all.amount + all.fee, 50000n); assert.equal(all.inputs.length, 2); assert.equal(all.capped, false);
  // 모두가 한도보다 많으면 한도만큼 채운다
  const cap = plan([coin(400000)], 'all').plan;
  assert.equal(cap.amount, 100000n); assert.equal(cap.capped, true); assert.ok(cap.change.value > 0n);
  // 수수료 상한(러스트도 막는다)
  assert.deepEqual(plan(Array.from({ length: 60 }, (_, i) => coin(1000, i)), 'all', 500), { ok: false, problem: 'dust' });
  assert.deepEqual(plan([coin(200000)], 50000n, 9999), { ok: false, problem: 'fee_cap' }, '수수료 상한 위로는 계획하지 않는다');
  assert.equal(plan([coin(90000)], 50000n, 0.2).plan.feeRate, 1, '1 sat/vB 아래로 내려가지 않는다');
  const signer = B.planForSigner(p);
  assert.deepEqual(Object.keys(signer).sort(), ['amountSats', 'change', 'feeSats', 'inputs', 'to']);
  assert.equal(typeof signer.inputs[0].valueSats, 'string');
});

test('러스트와 같은 숫자 — 한도·먼지·수수료 상한·크기 식', () => {
  const rs = read('src-tauri/src/btc.rs');
  const num = (name) => BigInt(rs.match(new RegExp(`pub const ${name}: u64 = ([\\d_]+);`))[1].replace(/_/g, ''));
  assert.equal(num('LIMIT_SATS'), B.BTC_LIMIT_SATS);
  assert.equal(num('DUST_SATS'), B.BTC_DUST_SATS);
  assert.equal(num('MAX_FEE_SATS'), B.BTC_MAX_FEE_SATS);
  assert.equal(Number(num('MAX_FEE_RATE')), B.BTC_MAX_FEE_RATE);
  assert.match(rs, /11 \+ 68 \* inputs as u64 \+ outs/);
  assert.match(rs, /const MAX_INPUTS: usize = 60;/);
});

// ── 두 장부 ──────────────────────────────────────────────────────────
const stats = (cf, cs, mf = 0, ms = 0, n = 1) => JSON.stringify({ chain_stats: { tx_count: n, funded_txo_sum: cf, spent_txo_sum: cs }, mempool_stats: { tx_count: 0, funded_txo_sum: mf, spent_txo_sum: ms } });
test('두 곳 — 한 곳이 죽어도 · 다르면 보수적으로 · 둘 다 죽으면 확인 못 함', async () => {
  const s = (a, b) => B.mergeStats({ a: a && B.parseStats(a), b: b && B.parseStats(b) });
  assert.deepEqual(s(stats(5000, 0), stats(4000, 0)), { used: true, confirmed: 4000n, pending: 0n }, '잔액은 작은 쪽');
  assert.deepEqual(s(stats(5000, 0), null), { used: true, confirmed: 5000n, pending: 0n }, '한 곳만');
  assert.equal(s(stats(0, 0, 0, 0, 0), stats(0, 0, 0, 0, 1)).used, true, '한 곳이라도 썼으면 쓴 주소');
  const get = (fail) => async (h, path) => { if (fail.includes(h)) throw Error('down'); return path === '/fee-estimates' ? JSON.stringify(h ? { 2: 12, 6: 5, 144: 1 } : { 2: 20.4, 6: 4, 144: 2 }) : '[]'; };
  assert.deepEqual(await B.fees(get([])), { slow: 2, normal: 5, fast: 21 }, '수수료는 높은 쪽 · 올림');
  assert.deepEqual(await B.fees(get([0])), { slow: 1, normal: 5, fast: 12 });
  await assert.rejects(B.fees(get([0, 1])), B.BtcReadError);
  const u = (list) => JSON.stringify(list.map(([t, v, c]) => ({ txid: t.repeat(64), vout: 0, value: v, status: { confirmed: c } })));
  const m = B.mergeUtxos({ a: B.parseUtxos(u([['a', 1000, true], ['b', 2000, true], ['c', 3000, false]])), b: B.parseUtxos(u([['a', 1000, true], ['b', 2001, true]])) });
  assert.deepEqual(m.map(x => x.txid[0]), ['a'], '둘 다 같은 값으로 본 확정 동전만');
  assert.throws(() => B.parseStats('{"chain_stats":{}}'));
  assert.throws(() => B.parseUtxos('[{"txid":"zz","vout":0,"value":1}]'));
});

test('주소 훑기 — gap limit 20 · 쓴 주소 뒤로 20개 더', async () => {
  const used = new Set(['0/0', '0/5', '0/24', '1/2']);
  const asked = [];
  const get = async (h, path) => {
    const a = path.split('/')[2].replace('x', '/'); asked.push(a);
    return stats(used.has(a) ? 1000 : 0, 0, 0, 0, used.has(a) ? 1 : 0);
  };
  const scan = await B.scanWallet(get, (c, i) => `${c}x${i}`);
  assert.equal(scan.nextReceive, 25); assert.equal(scan.nextChange, 3);
  assert.equal(scan.addrs.filter(a => a.chain === 0).length, 45, '24 다음 20개까지');
  assert.equal(scan.addrs.filter(a => a.chain === 1).length, 23);
  assert.equal(scan.confirmed, 4000n);
  // 한 주소라도 두 곳 다 못 읽으면 전체가 「확인 못 함」(0 이라고 하지 않는다).
  await assert.rejects(B.scanWallet(async (h, p) => { if (p.includes('0x7')) throw Error(); return stats(0, 0, 0, 0, 0); }, (c, i) => `${c}x${i}`), B.BtcReadError);
});

// ── 러스트가 서명한 거래를 따로(@noble) 검증 ───────────────────────────
test('서명 거래 검증 — BIP143 서명 해시·ECDSA·출력·RBF·txid (러스트 서명 ↔ 독립 구현)', () => {
  const fx = JSON.parse(read('scripts/fixtures/btc-signed-vector.json'));
  const raw = unhex(fx.hex);
  let p = 0;
  const take = (n) => { const s = raw.slice(p, p + n); p += n; return s; };
  const le = (b) => b.reduce((v, x, i) => v + BigInt(x) * 256n ** BigInt(i), 0n);
  const varint = () => { const f = take(1)[0]; return f < 0xfd ? f : Number(le(take(f === 0xfd ? 2 : 4))); };
  const version = take(4); assert.equal(Number(le(version)), 2);
  assert.deepEqual([...take(2)], [0, 1], '세그윗');
  const nin = varint(); const ins = [];
  for (let i = 0; i < nin; i++) { const txid = take(32), vout = take(4); assert.equal(varint(), 0, 'scriptSig 비어 있음'); ins.push({ txid, vout, seq: take(4) }); }
  const nout = varint(); const outs = [];
  for (let i = 0; i < nout; i++) { const value = take(8); const script = take(varint()); outs.push({ value, script }); }
  const wits = [];
  for (let i = 0; i < nin; i++) { const n = varint(); const items = []; for (let k = 0; k < n; k++) items.push(take(varint())); wits.push(items); }
  const lock = take(4); assert.equal(p, raw.length);
  // 출력 = 받는 곳 그대로 + 거스름(1/0) · 금액
  assert.equal(nout, 2);
  assert.equal(hex(outs[0].script), hex(B.checkBtcAddress(fx.plan.to).script));
  assert.equal(le(outs[0].value), BigInt(fx.plan.amountSats));
  assert.equal(B.segwitEncode('bc', 0, outs[1].script.slice(2)), 'bc1q8c6fshw2dlwun7ekn9qwf37cu2rn755upcp6el', '거스름은 내 1/0 주소');
  assert.equal(le(outs[1].value), BigInt(fx.plan.change.valueSats));
  const sumIn = fx.plan.inputs.reduce((s, i) => s + BigInt(i.valueSats), 0n);
  assert.equal(sumIn - le(outs[0].value) - le(outs[1].value), BigInt(fx.plan.feeSats));
  for (const i of ins) assert.equal(hex(i.seq), 'fdffffff', 'RBF');
  // BIP143 서명 해시를 여기서 따로 계산해 서명을 확인한다.
  const d = (b) => sha256(sha256(b));
  const cat = (...a) => Uint8Array.from(a.flatMap(x => [...x]));
  const hashPrevouts = d(cat(...ins.flatMap(i => [i.txid, i.vout])));
  const hashSequence = d(cat(...ins.map(i => i.seq)));
  const outBytes = cat(...outs.flatMap(o => [o.value, [o.script.length], o.script]));
  const hashOutputs = d(outBytes);
  const xpubAddr = B.accountFromXpub(zpubToXpub('zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs'));
  ins.forEach((inp, i) => {
    const [sig, pk] = wits[i];
    assert.equal(sig[sig.length - 1], 1, 'SIGHASH_ALL');
    const pkh = ripemd160(sha256(pk));
    const src = fx.plan.inputs[i];
    assert.equal(B.p2wpkhAddress(pkh), xpubAddr.address(src.chain, src.index), '입력 열쇠 = 그 경로의 내 주소');
    const amount = new Uint8Array(8); new DataView(amount.buffer).setBigUint64(0, BigInt(src.valueSats), true);
    const pre = cat(version, hashPrevouts, hashSequence, inp.txid, inp.vout, [0x19, 0x76, 0xa9, 0x14], pkh, [0x88, 0xac], amount, inp.seq, hashOutputs, lock, [1, 0, 0, 0]);
    const s = secp256k1.Signature.fromDER(sig.slice(0, -1));
    assert.ok(!s.hasHighS(), 'low-S');
    assert.ok(secp256k1.verify(s, d(pre), pk, { prehash: false }), `입력 ${i} 서명`);
  });
  // txid = 증인 뺀 직렬화의 해시(뒤집음)
  const noWit = cat(version, [nin], ...ins.flatMap(i => [i.txid, i.vout, [0], i.seq]), [nout], outBytes, lock);
  assert.equal(hex(d(noWit).reverse()), fx.txid);
});

test('화면 — 결제 확인 시트를 지나야 서명 · 복구 단어 가드 · 원화 없음', () => {
  const ui = read('src/btc-wallet.ts');
  const confirmAt = ui.indexOf('confirmPayment(');
  const sendAt = ui.search(/["']btc_send["']/);
  assert.ok(confirmAt > 0 && sendAt > confirmAt, '확인 시트 → btc_send 순서');
  assert.match(ui, /looksLikeSeedWords/);
  assert.doesNotMatch(ui, /원화|KRW|krw/);
  assert.doesNotMatch(ui, /fetch\(/, '화면에서 바로 바깥으로 나가지 않는다(러스트 btc_http)');
});
