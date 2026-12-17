// 시험 장면: 장터에 알린 상품(노래·책·파일) · 게임 · 중고 — 전부 그 자리에서 만든 시험 열쇠로 서명한 가짜. 네트워크·체인 없음.
// A = product-announce-entry 번들 · G = arcade-entry 번들.
import { createHash } from 'node:crypto';
const unhex = h => Uint8Array.from(Buffer.from(h, 'hex')), CID = 'QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG';
const testKey = l => new Uint8Array(createHash('sha256').update(`ravenvault-test-only-fake-seed:${l}`).digest());
const rng = seed => { let n = seed; return len => Uint8Array.from({ length: len }, () => (n = (n * 1103515245 + 12345) & 0x7fffffff) & 255); };
export const TALK = unhex('00'.repeat(31) + '01');

/** 서명된 상품 문서 하나. door = null 이면 창구 칸 없는 옛 문서. */
export function makeProduct(A, shop, { kind, title, price, genre, door, intro = '' }) {
  const draft = { v: 1, kind, seller: A.pubOf(shop), payTo: A.sellerAddressOf(A.pubOf(shop)), title, price, media: [], feeBps: 100, feeSchedule: A.feeTrackHash(A.zeroFeeTrack(4_000_000)), rev: 0, id: null, prev: null,
    x: { ...(door === null ? {} : { deliverDoor: A.pubOf(TALK).slice(2) }), ...(genre ? { genre } : {}), ...(intro ? { translations: { ko: { title, description: intro } } } : {}) } };
  const asset = A.productLockAsset(A.productIdOf(draft)), K = A.newProductKey(rng(7)), path = 'file.bin';
  const s = A.sealLockedFile({ key: K, asset, path, bytes: rng(3)(500), rng: rng(8) });
  return A.verifyProductLock(A.signProductDocForTest(A.attachProductLock(draft, A.buildLockSection({ asset, key: K, files: [{ path, plainSize: s.plainSize, plainSha256: s.plainSha256, cid: CID }] })), shop));
}
export function makeNote(A, shop, v, { status = 'active', at = Math.floor(Date.now() / 1000) - 600 } = {}) {
  const author = A.pubOf(TALK).slice(2);
  return A.signEvent(TALK, { kind: 30402, created_at: at, content: '', tags: A.announceTags({ product: v, author, sig: A.signMessageWithKeyForTest(A.announceMessage(v.productId, author), shop), status, nowSec: at }) });
}
/** 다른 가게가 알린 상품 넷(노래 둘 · 책 · 파일) + 내린 글 하나 + 문서를 못 읽는 글(unread). */
export function shelfScene(A, { unread = false } = {}) {
  const shop = testKey('other-shop'), now = Math.floor(Date.now() / 1000);
  const items = [
    { kind: 'music', title: '늦은 버스', price: '450000000', genre: 'ballad', intro: '막차를 기다리며 쓴 노래' }, { kind: 'music', title: '파도 소리', price: '200000000', intro: '바닷가에서 녹음한 소리 위에 기타를 얹었어요' },
    { kind: 'book', title: '동네 산책 안내서', price: '700000000', intro: '걸어서 한 시간, 골목 열두 곳' }, { kind: 'digital', title: '손글씨 글꼴 묶음', price: '1200000000', intro: '바로 쓰는 손글씨 글꼴 열두 벌이에요' }, { kind: 'music', title: '내린 노래', price: '100000000' },
  ].map(p => makeProduct(A, shop, p));
  const docs = Object.fromEntries(items.map(v => [v.productId, v.doc]));
  if (unread) docs[items[2].productId] = 503;
  return { items, docs, notes: items.map((v, i) => makeNote(A, shop, v, { at: now - 600 * (i + 1), ...(i === 4 ? { status: 'cancelled' } : {}) })) };
}
export function gamesScene(G) {
  const key = testKey('arcade-maker'), seller = G.addressOfPublicKey(G.secp256k1.getPublicKey(key, true)), cid = n => 'Qm' + String(n).padStart(44, '1').replace(/0/g, 'A');
  const list = [['star-run', '별 달리기', '100000000', 'action'], ['block-drop', '블록 내리기', '25000000', 'puzzle'], ['tap-tap', '톡톡', '0', 'casual']];
  const name = id => `RVLT/TESTARCADE#${id.toUpperCase().replace('-', '_')}`;
  return { assets: [{ name: 'RVLT/TESTARCADE', ipfsHash: null }, ...list.map(([id], i) => ({ name: name(id), ipfsHash: cid(i + 1) }))],
    docs: Object.fromEntries(list.map(([id, title, priceSats, genre], i) => [cid(i + 1), Buffer.from(G.encodeArcadeProduct(G.signArcadeProductForTest({ format: 'rv-arcade-product', v: 1, kind: 'arcade-game', id, version: 1, title, description: '시험용 게임',
      priceSats, seller, payTo: seller, feeBps: G.ARCADE_FEE_BPS, entry: 'index.html', cid: cid(9), files: [{ path: 'index.html', sha256: G.sha256Hex(G.utf8('h')), size: 1 }], x: { arcade: { mode: 'solo', network: 'none', minutes: 3, genre } }, assetName: name(id) }, key))).toString('base64')])) };
}
export const USED = [
  { id: 'c2637e897844aee4189be86aa2280209', seller: 'f0'.repeat(32), title: '접이식 자전거', priceRvn: '120', giveaway: false, status: 'open', delivery: true, category: 'sports', photos: 0, listedAt: 1796579621 },
  { id: '9e6430b357cf21a896d62b51b22db4c2', seller: 'd1'.repeat(32), title: '어린이 책 열 권', priceRvn: '0', giveaway: true, status: 'open', delivery: false, category: 'etc', photos: 0, listedAt: 1795852374 },
];
