// 시험 장면: 파는 쪽(서명 문서·잠긴 파일·창구)과 이 컴퓨터(Rust 명령 흉내). 진짜 열쇠·돈·네트워크 없음.
import { createHash } from 'node:crypto';
export const key = l => new Uint8Array(createHash('sha256').update(`ravenvault-test-only-fake-seed:${l}`).digest());
export const hex = b => Buffer.from(b).toString('hex');
const sha = b => createHash('sha256').update(b).digest('hex');
const CID = 'QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG';
export const DOOR_KEY = key('door'), SHOP = key('buy-shop'), BUYER = key('buyer');
/** 진짜로 재생되는 소리(8kHz · 8비트 · 1초 = 220Hz). */
export const wav = (seconds = 1, rate = 8000) => { const n = Math.round(seconds * rate), h = Buffer.alloc(44); h.write('RIFF', 0); h.writeUInt32LE(36 + n, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate, 28); h.writeUInt16LE(1, 32); h.writeUInt16LE(8, 34); h.write('data', 36); h.writeUInt32LE(n, 40); return Buffer.concat([h, Buffer.from(Array.from({ length: n }, (_, i) => 128 + Math.round(60 * Math.sin(i / rate * 2 * Math.PI * 220))))]); };
export const PLAIN = { music: wav(3), book: Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(70000, 65), Buffer.from('\n%%EOF')]), digital: Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(900, 3)]) };
export const KEEP_SAY = '파일을 먼저 받아 두지 못해서 결제하지 않았어요. 판매자 컴퓨터가 꺼져 있을 수 있어요. 돈은 나가지 않았어요.';
const PATH = { music: 'song.wav', book: 'book.pdf', digital: 'file.zip' };

/** 서명된 상품 + 잠긴 파일 + 상품 열쇠. */
export function sell(B, { kind = 'book', title = '동네 산책 안내서', price = '300000000', door = true, rev = null, media = [], preview = null, x = {} } = {}, shop = SHOP) {
  const draft = { v: 1, kind, seller: B.pubOf(shop), payTo: B.sellerAddressOf(B.pubOf(shop)), title, price, media, ...(preview ? { preview } : {}), feeBps: 300, feeSchedule: B.feeTrackV2Hash(B.EMBEDDED_FEE_TRACK), rev: rev ? 1 : 0, id: rev?.productId ?? null, prev: rev?.docHash ?? null,
    x: { ...x, ...(door ? { deliverDoor: B.pubOf(DOOR_KEY).slice(2) } : {}) } };
  const asset = B.productLockAsset(rev?.productId ?? B.productIdOf(draft)), K = B.newProductKey(), path = PATH[kind], s = B.sealLockedFile({ key: K, asset, path, bytes: new Uint8Array(PLAIN[kind]) });
  let lock = B.buildLockSection({ asset, key: K, files: [{ path, plainSize: s.plainSize, plainSha256: s.plainSha256, cid: CID }] });
  lock = B.withCipherLocation(B.withDownloadTerms(lock, { downloadDays: 90, ...(kind === 'music' ? { formats: { [path]: 'wav' } } : {}) }), path, s.cipher, [`https://seller-desk.example.org/ipfs/${CID}`]);
  const v = B.verifyProductLock(B.signProductDocForTest(B.attachProductLock(draft, lock), shop));
  return { v, K, cipher: s.cipher };
}

/** 이 컴퓨터 + 공개 장부 + 창구. disk = 꺼졌다 켜져도 남는 것. */
export function world(B, items, { disk = { ledger: [], orders: null, keys: {} }, height = B.EMBEDDED_FEE_TRACK_LAUNCH_HEIGHT + 100_000, sellerOn = true } = {}) {
  const w = { calls: [], disk, chain: disk.chain ??= [], items, height, fail: {}, sellerOn, notes: [], pend: null, n: 0 };
  const by = id => w.items.find(x => x.v.productId === id);
  const door = B.pubOf(DOOR_KEY).slice(2), coins = txid => [`${sha(Buffer.from(txid))}:1`], gone = () => new Error('door-order-gone');
  w.invoke = async (cmd, a = {}) => {
    w.calls.push({ cmd, a });
    const bad = w.fail[cmd]; if (bad) { const r = typeof bad === 'function' ? bad(a) : bad; if (r) throw typeof r === 'string' ? new Error(r) : r; }
    const L = w.disk.ledger, row = e => ({ id: e.id, productId: e.productId, txid: e.txid, title: e.doc.title, totalAtoms: e.total, state: e.state === 'sent' ? (e.gone ? 'unsure' : 'sent') : e.state === 'sending' ? (w.chain.some(t => t.txid === e.txid) ? (e.state = 'sent') : 'unsure') : 'dead', at: e.at, done: !!e.done, inputs: coins(e.txid) });
    switch (cmd) {
      case 'product_announce_doc': { const x = by(a.productId); return !x ? { status: 404 } : x.down ? { status: 503 } : { status: 200, doc: structuredClone(x.live ?? x.v.doc) }; }
      case 'market_chain_tip': return { height: w.height };
      case 'product_buy_ledger': return [...L.map(row), ...JSON.parse(w.disk.orders ?? '[]').filter(o => (o.signed || o.requestText || o.txid) && !L.some(e => e.id === o.id)).map(o => ({ id: o.id, productId: o.productId, txid: o.txid ?? o.signed?.txid ?? '', lost: true, state: 'unsure', at: 0, done: false, title: '', totalAtoms: '0' }))];
      case 'product_orders_read': return w.disk.orders;
      // Rust 와 같이 한 건씩: 다른 줄은 건드리지 않고, 있던 칸은 지우지 못한다.
      case 'product_order_put': { const l = JSON.parse(w.disk.orders ?? '[]'), i = l.findIndex(o => o.id === a.order.id); if (i < 0 && !a.create) throw gone(); if (i < 0) l.push(a.order); else l[i] = { ...l[i], ...Object.fromEntries(Object.entries(a.order).filter(([, v]) => v !== null)) }; if (i >= 0 && l[i].grant) delete l[i].refused; w.disk.orders = JSON.stringify(l); return null; }
      case 'product_order_claim': { const l = JSON.parse(w.disk.orders ?? '[]'); if (l.some(o => o.productId === a.order.productId && (L.some(e => e.id === o.id) || o.signed || o.requestText || o.txid)) || L.some(e => e.productId === a.order.productId && ['sending', 'sent'].includes(e.state))) return false; w.disk.orders = JSON.stringify([...l.filter(o => o.productId !== a.order.productId), a.order]); return true; }
      case 'product_order_sign': { const l = JSON.parse(w.disk.orders ?? '[]'), o = l.find(x => x.id === a.id), e = L.find(x => x.id === a.id && x.state === 'signed'); if (!o || o.by !== a.by || o.signed || o.txid || !e) throw gone(); if (JSON.stringify(a.signed) !== JSON.stringify({ txid: e.txid, inputs: coins(e.txid) })) throw new Error('다른 거래'); o.signed = a.signed; w.disk.orders = JSON.stringify(l); return null; }
      case 'product_order_drop': { const l = JSON.parse(w.disk.orders ?? '[]'), o = l.find(x => x.id === a.id), e = L.find(x => x.id === a.id); if (o && (o.txid !== a.txid || (o.signed?.txid ?? null) !== a.signed)) throw gone(); if (o && (e ? ['sending', 'sent'].includes(e.state) : o.signed || o.requestText || o.txid)) throw new Error('지우지 않음'); w.disk.orders = JSON.stringify(l.filter(x => x !== o)); return null; }
      case 'product_key_probe': return true;
      case 'lock_secret_put': if (w.disk.keys[a.name] && w.disk.keys[a.name] !== a.hex) throw new Error('EXISTS'); w.disk.keys[a.name] = a.hex; return { ok: true };
      case 'lock_secret_get': return { hex: w.disk.keys[a.name] ?? null };
      case 'product_buy_prepare': { const fee = a.order.split.find(r => r.role === 'fee')?.atoms ?? '0'; w.pend = { id: `p${++w.n}`, order: a.order, productId: a.productId, total: String(BigInt(a.order.priceAtoms) + 226000n) }; return { id: w.pend.id, orderHash: B.orderHash(a.order), priceAtoms: a.order.priceAtoms, feeAtoms: fee, networkFeeAtoms: '226000', totalAtoms: w.pend.total, balanceAtoms: '2500000000' }; }
      case 'product_buy_cancel': w.pend = null; return null;
      case 'product_buy_sign': {
        if (!w.pend || w.pend.id !== a.id || a.totalAtoms !== w.pend.total) throw new Error('준비');
        if (!w.disk.files?.[w.pend.productId]) throw new Error('파일을 먼저 받아 두지 못함');
        const txid = sha(Buffer.from(w.pend.id + JSON.stringify(w.pend.order))), sig = B.signMessageWithKeyForTest(B.lockRequestMessage({ asset: B.productLockAsset(w.pend.productId), txid, lockPub: a.lockPub, at: a.at }), BUYER);
        L.forEach(e => { if (e.productId === w.pend.productId && e.state === 'signed') e.state = 'dead'; });
        w.disk.ledger = [...L, { id: B.orderHash(w.pend.order), productId: w.pend.productId, txid, state: 'signed', at: Date.now(), order: w.pend.order, doc: by(w.pend.productId).v.doc, lockPub: a.lockPub, total: w.pend.total }];
        return { orderHash: B.orderHash(w.pend.order), txid, sig, inputs: coins(txid) };
      }
      case 'product_buy_send': case 'product_buy_resend': {
        const e = L.find(x => x.id === a.orderHash), o = JSON.parse(w.disk.orders ?? '[]').find(x => x.id === a.orderHash);
        if (cmd === 'product_buy_send') { if (e.state !== 'signed' || !o?.requestText || o.signed?.txid !== e.txid || o.lockPub !== e.lockPub || !w.disk.keys[`b.${e.txid}`]) throw new Error('기록 없음'); e.state = 'sending'; }
        if (w.net !== 'lost') { if (!w.chain.some(t => t.txid === e.txid)) w.chain.push({ txid: e.txid, order: e.order, doc: e.doc }); e.gone = false; e.state = 'sent'; }
        if (w.net === 'reply-lost') throw new Error('SENT_UNKNOWN');
        return row(e);
      }
      case 'product_buy_confirmations': return L.some(e => e.txid === a.txid) && w.chain.some(t => t.txid === a.txid) ? 2 : 0;
      case 'product_buy_kept_doc': return L.findLast(e => e.productId === a.productId && ['sending', 'sent'].includes(e.state))?.doc ?? null;
      case 'product_buy_done': L.find(e => e.id === a.orderHash).done = true; return null;
      case 'product_door_query': return a.filter.kinds[0] === 31407 ? (w.signal === undefined ? [] : [status(w.signal)]) : a.filter.kinds[0] === 31408 ? w.notes.filter(n => n.tags.some(t => t[0] === 'd' && t[1] === a.filter['#d'][0])) : [];
      case 'product_door_publish': w.asked = a.event; if (w.sellerOn) serve(a.event); return 2;
      case 'product_file_probe': { const x = by(a.productId); if (x.fileDown) throw new Error('끊김'); return { status: 200, total: x.cipher.length, data: Buffer.from(x.cipher).toString('base64') }; }
      case 'product_file_keep': { const x = by(a.productId); if (!(w.disk.files ??= {})[a.productId]) { if (!x || x.fileDown || x.wholeDown) throw new Error(KEEP_SAY); w.disk.files[a.productId] = Buffer.from(x.cipher).toString('base64'); } return null; }
      case 'product_file_held': return Buffer.from(w.disk.files[a.productId], 'base64').subarray(a.offset, a.offset + a.length).toString('base64');
      case 'product_file_get': return { size: 1 };
      case 'product_file_read': { const e = L.find(x => x.id === a.orderHash); return Buffer.from(w.disk.files[e.productId], 'base64').subarray(a.offset, a.offset + a.length).toString('base64'); }
    }
    throw new Error(`모르는 명령 ${cmd}`);
  };
  /** 판매자 신호(31407): signal = { state, auto } — Rust seller_status.rs 와 같은 칸. */
  const status = x => { const at = Math.floor(Date.now() / 1000) - (x.age ?? 30); return B.signEvent(DOOR_KEY, { created_at: at, kind: 31407, tags: [['d', 'rv.seller-status'], ['t', 'ravenvault-seller-status'], ['expiration', String(at + 1800)]], content: JSON.stringify({ kind: 'rv.seller-status/1', state: x.state ?? 'open', at, app: '0.9.86', shopOpen: true, ...(x.auto === undefined ? {} : { auto: x.auto }), games: [], gameCount: 0 }) }); };
  /** 판매자 컴퓨터: 겉봉을 열고 core 판정(서명·체인 출력·메모·이용료 1%)을 통과할 때만 열쇠 글을 올린다. */
  function serve(event) {
    const r = B.openDeliverRequest(DOOR_KEY, event); if (!r) return;
    const d = B.decodeProductLockRequest(r.text), x = by(d.productId) ?? w.desk?.find(y => y.v.productId === d.productId), t = w.chain.find(c => c.txid === d.request.txid);
    const tx = t ? { txid: t.txid, confirmations: 2, inputAddresses: [B.sellerAddressOf(B.pubOf(BUYER))], outputs: outputsOf(B, t.order) } : null;
    const y = B.checkProductLockRequest({ requestText: r.text, product: B.verifyProductLock(x.v.doc), key: x.K, tx, feeBps: 100, minFeeBps: 100, ledger: { list: () => [], add() {} }, refunded: new Set(), now: Date.now(), minConfirmations: 1 });
    const at = Math.floor(Date.now() / 1000) + (w.later ?? 0), base = { v: 1, txid: d.request.txid, lockPub: d.request.lockPub, at };
    w.verdict = y;
    w.notes.push(B.sealDeliverStatus(DOOR_KEY, r.from, !w.refuse && y.state === 'ready' ? { ...base, s: 'delivered', grant: y.grant } : { ...base, s: 'refused', code: w.refuse ?? y.code }));
  }
  w.serve = serve; w.door = door;
  w.buyer = (o = {}) => B.productBuyer(w.invoke, { timing: { timeoutMs: 2000, pollMs: 5, offlineAfterMs: 200 }, ...o });
  w.count = c => w.calls.filter(x => x.cmd === c).length;
  return w;
}
export const p2pkh = (B, address) => `76a914${hex(b58(address).slice(1, 21))}88ac`;
export const outputsOf = (B, order) => [...order.split.map(r => ({ atoms: r.atoms, scriptHex: p2pkh(B, r.address) })), { atoms: '0', scriptHex: B.encodeOrderMemo(B.orderHash(order)) }];
function b58(s) { const A = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'; let n = 0n; for (const c of s) n = n * 58n + BigInt(A.indexOf(c)); return Buffer.from(n.toString(16).padStart(50, '0'), 'hex'); }
