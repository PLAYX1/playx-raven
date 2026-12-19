// 시험 장면(단위·브라우저 공용): 파는 곡 6개 + 지난주에 산 사람들 — Rust 가 돌려주는 모양 그대로(가짜 값 · 시험 키).
export const GENRES = ['ballad', 'ballad', 'rock', 'ballad', 'trot', null];
/** M = market-music-entry 번들. buyers = 서로 다른 산 사람 수(앞 사람들이 여러 곡을 산다). */
export function musicScene(M, { buyers = 12, now = Date.now(), genres = GENRES } = {}) {
  const addr = i => M.addressAt(i, M.addressOfPublicKey), hex = b => Buffer.from(b).toString('hex');
  const week = M.weekOf(now), names = ['첫눈', '밤바다', '새벽길', '봄 편지', '골목 노래', '이름 없는 곡'];
  const songs = genres.map((genre, s) => ({ root: `RV.M.SONG${s}`, pay: addr(100 + s), seller: addr(200 + s), pubkey: String(s + 1).repeat(64).slice(0, 64), title: names[s], genre }));
  const rows = songs.map((s, i) => ({ pubkey: s.pubkey, asset: `${s.root}#1`, category: 'music', title: s.title, pay: s.pay, publishedAt: week.start / 1000 - 86400 * (i + 1), createdAt: week.start / 1000 - 86400 * (i + 1), status: 'active', ...(s.genre ? { genre: s.genre } : {}) }));
  const byAddress = new Map(); let n = 0;
  const buy = (s, b) => {
    const buyer = addr(1000 + b), id = (++n).toString(16).padStart(64, '0');
    const tx = { txid: id, confirmations: 9, blockHash: 'b'.repeat(64), blockHeight: 900_000 + n, blockTime: Math.floor(week.start / 1000) + 3600 * n,
      vout: [{ n: 0, value: '300000000', hex: M.p2pkhScriptHex(songs[s].pay) }, { n: 1, value: '0', hex: hex(M.transferScript(buyer, `${songs[s].root}#${n}`, 1)) }],
      vin: [{ n: 0, addresses: [songs[s].seller], isAddress: true }, { n: 1, addresses: [buyer], isAddress: true }] };
    for (const a of [songs[s].pay, buyer]) byAddress.set(a, [...(byAddress.get(a) ?? []), tx]);
  };
  for (let b = 0; b < buyers; b++) { buy(0, b); if (b < 8) buy(1, b); if (b < 5) buy(2, b); if (b < 3) buy(3, b); if (b < 2) buy(4, b); }
  const book = address => { const txs = byAddress.get(address) ?? []; return { address, totalPages: 1, txs: txs.length, unconfirmedTxs: 0, transactions: txs }; };
  /** market_browse 가 돌려주는 판매 중 글. */
  const listings = songs.map((s, i) => ({ d: `d${i}`, pubkey: s.pubkey, eventId: `e${i}`, title: s.title, summary: '', category: 'music', asset: `${s.root}#9`, amount: 1, priceRvn: 3, pay: s.pay, outpoint: { txid: 'a'.repeat(64), vout: 0 }, swap: {}, image: '', publishedAt: rows[i].publishedAt, status: 'active', mine: false, check: { ok: true, reason: '' }, ...(s.genre ? { genre: s.genre } : {}) }));
  return { week, songs, rows, listings, book };
}
