#!/usr/bin/env node
// 라비+ 듣기 허가 벡터(core/media/listen-grant-vectors.json) — 지갑 core 함수(바이트 그대로 복사본)로 만든다. Rust listen_door 시험이 읽는다.
// 시험 키만(고정 라벨에서 만든 값). 다시 만들 때: node scripts/listen-grant-vectors.mjs
import { writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

const built = await build({ entryPoints: ['scripts/fixtures/listen-grant-entry.ts'], bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'silent' });
const mod = { exports: {} };
new Function('require', 'exports', 'module', built.outputFiles[0].text)(createRequire(import.meta.url), mod.exports, mod);
const c = mod.exports;
const key = label => Uint8Array.from(createHash('sha256').update(`ravenvault-test-only-fake-seed:${label}`).digest());
const hex = b => Buffer.from(b).toString('hex');
const counter = seed => { let n = seed; return len => Uint8Array.from({ length: len }, () => (n = (n * 1103515245 + 12345) & 0x7fffffff) & 255); };

const door = key('listen-door'), listener = key('listen-listener'), issuer = key('listen-issuer'), lockPriv = key('listen-lock');
const NOW = 1_800_000_000, productId = 'ab'.repeat(32);
const lockPub = c.newLockKeypair(() => lockPriv.slice()).pub;
const listenerPub = c.publicKeyOf(listener), issuerPub = c.publicKeyOf(issuer);
const pass = c.makeRaviPlusPass(issuer, listenerPub, NOW + 30 * 86_400, NOW - 60);
const made = c.sealListenCopy({ productId, nowSec: NOW, plain: counter(3)(5000), rng: counter(9) });
const copy = { ...made.copy, file: { ...made.copy.file, cid: 'QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG' } };
const wrap = c.packListenRequest(listener, c.publicKeyOf(door), { productId, pass, lockPub }, NOW);
const req = c.openListenRequest(door, wrap);
const ok = c.decideListen({ req, issuers: [issuerPub], copies: new Map([[productId, { copy, key: made.key }]]), nowSec: NOW, rng: counter(11) });
const no = c.decideListen({ req, issuers: [], copies: new Map(), nowSec: NOW });
const nonce = key('listen-nonce');
const statuses = [ok.status, no.status].map(s => {
  const exp = s.s === 'listen' ? s.exp : s.at + 3600;
  return { json: c.canonicalJson(s), at: s.at, exp, event: c.sealListenStatus(door, listenerPub, s, nonce) };
});
const out = { note: '시험 키만 — core/media/listen-grant.ts 로 만든 벡터(scripts/listen-grant-vectors.mjs)', doorSecret: hex(door), doorPub: c.publicKeyOf(door), listenerPub, issuerPub,
  productId, lockPub, d: c.listenD(productId, lockPub), nonce: hex(nonce), pass, requestWrap: wrap, statuses };
writeFileSync('core/media/listen-grant-vectors.json', JSON.stringify(out, null, 1) + '\n');
console.log('ok', statuses.map(s => JSON.parse(s.json).s).join(','));
