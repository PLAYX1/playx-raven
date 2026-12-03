// 12-02 regtest 경매 서버(시험 전용 · 로컬 127.0.0.1 만). 운영 rv-auction 과 같은 createHandler + memoryStore 를 쓰고,
// 공개 장부(Lookup)만 로컬 regtest 노드 RPC 로 바꾼다. 경매 이름은 메인넷 글자(R…)라 같은 hash160 의 regtest 글자로 바꿔 묻는다.
//   deno run --no-config -A server.ts <handlerDir> <port> <rpcport> <cookieFile>
// 시계: GET /__advance?ms=N 로 서버 시각만 앞으로 민다(결제 기한 24시간 시험).
const [handlerDir, port, rpcPort, cookieFile] = Deno.args;
const { createHandler } = await import(`${handlerDir}/handler.ts`);
const { memoryStore } = await import(`${handlerDir}/memory-store.ts`);

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
async function sha256(b: Uint8Array) { return new Uint8Array(await crypto.subtle.digest('SHA-256', b)); }
function b58decode(s: string): Uint8Array {
  let n = 0n; for (const c of s) { const i = B58.indexOf(c); if (i < 0) throw new Error('b58'); n = n * 58n + BigInt(i); }
  const out: number[] = []; while (n > 0n) { out.unshift(Number(n % 256n)); n /= 256n; }
  for (const c of s) { if (c === '1') out.unshift(0); else break; }
  return Uint8Array.from(out);
}
async function b58check(version: number, payload: Uint8Array) {
  const d = Uint8Array.from([version, ...payload]); const h = await sha256(await sha256(d));
  const all = Uint8Array.from([...d, ...h.slice(0, 4)]);
  let n = 0n; for (const b of all) n = n * 256n + BigInt(b);
  let s = ''; while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const b of all) { if (b === 0) s = '1' + s; else break; }
  return s;
}
const reencode = async (a: string, v: number) => { const raw = b58decode(a); return b58check(v, raw.slice(1, 21)); };
const toMain = (a: string) => reencode(a, 60), toReg = (a: string) => reencode(a, 111);

async function rpc(method: string, params: unknown[]) {
  const cookie = Deno.readTextFileSync(cookieFile).trim();
  const r = await fetch(`http://127.0.0.1:${rpcPort}/`, { method: 'POST', headers: { authorization: 'Basic ' + btoa(cookie), 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '1.0', id: 1, method, params }) });
  const j = await r.json(); if (j.error) throw new Error(JSON.stringify(j.error)); return j.result;
}
const look = {
  async coin(txid: string, vout: number) {
    const o = await rpc('gettxout', [txid, vout, true]);
    if (!o) return null;
    const spk = o.scriptPubKey, addr = spk.addresses?.[0];
    if (!addr) return null;
    const c: Record<string, unknown> = { txid, vout, address: await toMain(addr), satoshis: Math.round(o.value * 1e8) };
    if (spk.asset) { c.assetName = spk.asset.name; c.assetAmount = spk.asset.amount; }
    return c;
  },
  async coins(address: string) {
    const reg = await toReg(address);
    const list = await rpc('getaddressutxos', [{ addresses: [reg] }]);
    const out = [];
    for (const u of list) if (!u.assetName || u.assetName === 'RVN') out.push({ txid: u.txid, vout: u.outputIndex, address, satoshis: u.satoshis });
    return out;
  },
};
let offset = 0;
const clock = () => Date.now() + offset;
const handle = createHandler({ store: memoryStore(), look, clock, log: (...a: unknown[]) => console.error('[rv-auction]', ...a) });
Deno.serve({ port: Number(port), hostname: '127.0.0.1', onListen: () => console.log('ready') }, async (req) => {
  const u = new URL(req.url);
  if (u.pathname === '/__advance') { offset += Number(u.searchParams.get('ms') || 0); return new Response(JSON.stringify({ offset, now: clock() })); }
  // 데스크탑이 부르는 공개 창구 모양(/api/auctions?v=3 · /api/auctions/event) → 함수 모양(/functions/v1/rv-auction[/event]).
  if (u.pathname === '/api/auctions' || u.pathname === '/api/auctions/event') {
    const tail = u.pathname.endsWith('/event') ? '/event' : '';
    const nu = new URL(`http://127.0.0.1:${port}/functions/v1/rv-auction${tail}${u.search}`);
    const r = new Request(nu, { method: req.method, headers: req.headers, body: req.method === 'POST' ? await req.text() : undefined });
    return handle(r);
  }
  return new Response('not-found', { status: 404 });
});
