// 12-02 IPFS 게이트웨이 한 곳: 남에게 보이는 주소는 표준(ipfs.io), 우리 화면은 실패하면 다음 게이트웨이로.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';

const out = await build({ entryPoints: ['src/ipfs-gateway.ts'], bundle: true, platform: 'node', format: 'esm', write: false });
const g = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
const CID = 'QmcBEcFJ2YsS13vbBWg8ZMjPEmqegGeYDxb88JeTx6gcYT';

test('남에게 보이는 주소는 표준 ipfs.io, 이상한 CID 는 빈 값', () => {
  assert.equal(g.ipfsPublicUrl(CID), `https://ipfs.io/ipfs/${CID}`);
  assert.equal(g.ipfsPublicUrl('nope"><script>'), '');
  assert.equal(g.ipfsUrls(CID)[0], `http://127.0.0.1:8080/ipfs/${CID}`);
  assert.equal(g.ipfsUrls(CID).at(-1), `https://ipfs.io/ipfs/${CID}`);
  assert.ok(!g.IPFS_GATEWAYS.some(x => x.includes('cloudflare')), '문 닫은 게이트웨이는 넣지 않는다');
});

test('실패하면 다음 게이트웨이로, 경로 꼬리는 그대로, 다 해 보면 멈춘다', () => {
  const first = `https://ipfs.io/ipfs/${CID}/a.png`;
  const tried = ['https://ipfs.io'];
  let next = g.ipfsNext(first, tried);
  assert.equal(next, `http://127.0.0.1:8080/ipfs/${CID}/a.png`);
  const seen = [next];
  while (next) { tried.push(g.IPFS_GATEWAYS[g.ipfsParse(next).at]); next = g.ipfsNext(next, tried); if (next) seen.push(next); }
  assert.equal(seen.length, g.IPFS_GATEWAYS.length - 1, '각 게이트웨이를 한 번씩만');
  assert.equal(g.ipfsNext('https://example.com/ipfs/' + CID, []), null, '모르는 곳은 건드리지 않는다');
});

test('문서 전체 img 실패를 잡아 다음 주소로 바꾼다(한 번만 건다)', () => {
  let handler = null, calls = 0;
  const doc = { addEventListener(type, fn, capture) { calls++; assert.equal(type, 'error'); assert.equal(capture, true); handler = fn; } };
  g.installIpfsFallback(doc); g.installIpfsFallback(doc);
  assert.equal(calls, 1);
  const img = { tagName: 'IMG', src: `https://ipfs.io/ipfs/${CID}`, dataset: {} };
  handler({ target: img });
  assert.equal(img.src, `http://127.0.0.1:8080/ipfs/${CID}`);
  handler({ target: img });
  assert.equal(img.src, `https://rvn.ex.erci.se/ipfs/${CID}`);
  handler({ target: img }); handler({ target: img });
  const last = img.src; handler({ target: img });
  assert.equal(img.src, last, '다 실패하면 그대로');
  const other = { tagName: 'IMG', src: 'https://nostr.build/x.png', dataset: {} };
  handler({ target: other }); assert.equal(other.src, 'https://nostr.build/x.png');
});

test('main.ts 는 ipfs.io 주소를 직접 적지 않는다(주석 제외)', () => {
  const code = readFileSync('src/main.ts', 'utf8').split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l) && !/^\s+본문|게이트웨이\(ipfs\.io\)/.test(l)).join('\n');
  assert.ok(!/https:\/\/ipfs\.io\/ipfs\//.test(code));
  assert.match(code, /installIpfsFallback\(\)/);
});
