/* 비트코인 지갑 규칙 — 폰·웹·데스크탑이 같은 값을 쓴다(12-03 대표 「Btc 있는게 좋은듯해」 → 「오케이」).
 *
 * - 열쇠: 같은 12단어 · BIP84(bc1q…) · m/84'/0'/0'/0/i(받기) · /1/i(거스름). 시험넷은 시험 전용 표시로만(tb1q…, m/84'/1'/0').
 * - 1회 한도 0.001 BTC(= 100,000 sat) — 상수 하나(BTC_LIMIT_SATS). 데스크탑 러스트(src-tauri/src/btc.rs LIMIT_SATS)도 같은 값으로 다시 막는다.
 * - 먼지 546 sat 아래 출력은 만들지 않는다. 거스름이 먼지면 수수료로 넘긴다.
 * - 수수료 세 단계: 느림(약 하루) · 보통(약 1시간) · 빠름(약 20분). 공개 Esplora 두 곳의 값 중 높은 쪽(보수적).
 * - 모든 입력에 RBF(0xfffffffd) — 러스트가 넣는다.
 * 🔴 이 파일은 열쇠를 모른다. 주소 글자·금액·스크립트만 다룬다.
 */
import { decodeBase58Check, isValidRvnAddressStrict } from '../wallet-offline/base58check';

export type BtcNet = 'main' | 'test';
/** 🔴 1회 한도 — 0.001 BTC. */
export const BTC_LIMIT_SATS = 100_000n;
/** 먼지 — 이보다 작은 출력은 만들지 않는다. */
export const BTC_DUST_SATS = 546n;
/** 수수료 안전 상한(이 위로는 러스트가 서명하지 않는다). */
export const BTC_MAX_FEE_SATS = 50_000n;
export const BTC_MAX_FEE_RATE = 500;
export const BTC_MIN_FEE_RATE = 1;
/** 한 번에 쓰는 동전 수 상한(러스트 MAX_INPUTS 와 같다). */
export const BTC_MAX_INPUTS = 60;
/** 주소 훑기: 쓰지 않은 주소가 연달아 이만큼 나오면 멈춘다(BIP44 gap limit). */
export const BTC_GAP_LIMIT = 20;
export const SATS_PER_BTC = 100_000_000n;

/** 수수료 세 단계 — Esplora `/fee-estimates` 의 목표 블록 수와 예상 시간(분). */
export const FEE_TIERS = [
  { key: 'slow', target: '144', minutes: 24 * 60, label: '느림', eta: '약 하루' },
  { key: 'normal', target: '6', minutes: 60, label: '보통', eta: '약 1시간' },
  { key: 'fast', target: '2', minutes: 20, label: '빠름', eta: '약 20분' },
] as const;
export type FeeTier = (typeof FEE_TIERS)[number]['key'];

export const BTC_PATHS = {
  main: { account: "m/84'/0'/0'", receive: "m/84'/0'/0'/0/i", change: "m/84'/0'/0'/1/i" },
  test: { account: "m/84'/1'/0'", receive: "m/84'/1'/0'/0/i", change: "m/84'/1'/0'/1/i" },
} as const;

// ── bech32 / bech32m (BIP173 · BIP350) ───────────────────────────────
const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const BECH32M = 0x2bc830a3;
function polymod(values: number[]): number {
  const G = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const b = chk >>> 25;
    chk = (((chk & 0x1ffffff) << 5) ^ v) >>> 0;
    for (let i = 0; i < 5; i++) if ((b >>> i) & 1) chk = (chk ^ G[i]) >>> 0;
  }
  return chk >>> 0;
}
const hrpExpand = (hrp: string) => [...[...hrp].map(c => c.charCodeAt(0) >> 5), 0, ...[...hrp].map(c => c.charCodeAt(0) & 31)];
function convertBits(data: ArrayLike<number>, from: number, to: number, pad: boolean): number[] | null {
  let acc = 0, bits = 0; const out: number[] = []; const maxv = (1 << to) - 1;
  for (let i = 0; i < data.length; i++) {
    const d = data[i];
    if (d < 0 || d >> from) return null;
    acc = (acc << from) | d; bits += from;
    while (bits >= to) { bits -= to; out.push((acc >> bits) & maxv); }
    acc &= (1 << bits) - 1;
  }
  if (pad) { if (bits) out.push((acc << (to - bits)) & maxv); }
  else if (bits >= from || ((acc << (to - bits)) & maxv)) return null;
  return out;
}
export function segwitEncode(hrp: string, version: number, program: Uint8Array): string {
  const data = [version, ...convertBits(program, 8, 5, true)!];
  const pm = polymod([...hrpExpand(hrp), ...data, 0, 0, 0, 0, 0, 0]) ^ (version === 0 ? 1 : BECH32M);
  let s = hrp + '1' + data.map(d => CHARSET[d]).join('');
  for (let i = 0; i < 6; i++) s += CHARSET[(pm >>> (5 * (5 - i))) & 31];
  return s;
}
export function segwitDecode(hrp: string, addr: string): { version: number; program: Uint8Array } | null {
  if (addr.length < 8 || addr.length > 90) return null;
  const lower = addr.toLowerCase();
  if (addr !== lower && addr !== addr.toUpperCase()) return null;
  const pos = lower.lastIndexOf('1');
  if (lower.slice(0, pos) !== hrp || pos + 7 > lower.length) return null;
  const data: number[] = [];
  for (const c of lower.slice(pos + 1)) { const i = CHARSET.indexOf(c); if (i < 0) return null; data.push(i); }
  const version = data[0];
  if (version > 16) return null;
  if (polymod([...hrpExpand(hrp), ...data]) !== (version === 0 ? 1 : BECH32M)) return null;
  const prog = convertBits(data.slice(1, -6), 5, 8, false);
  if (!prog || prog.length < 2 || prog.length > 40 || (version === 0 && prog.length !== 20 && prog.length !== 32)) return null;
  return { version, program: Uint8Array.from(prog) };
}

// ── 받는 주소 검사 ───────────────────────────────────────────────────
export type BtcAddressKind = 'p2wpkh' | 'p2wsh' | 'p2tr' | 'segwit' | 'p2pkh' | 'p2sh';
export type BtcAddressCheck =
  | { ok: true; address: string; kind: BtcAddressKind; script: Uint8Array }
  | { ok: false; reason: 'empty' | 'rvn' | 'network' | 'checksum' | 'format' };

const HRP = { main: 'bc', test: 'tb' } as const;
const B58 = { main: { p2pkh: 0x00, p2sh: 0x05 }, test: { p2pkh: 0x6f, p2sh: 0xc4 } } as const;

/** 「bitcoin:주소?amount=…」 를 붙여 넣어도 주소만 꺼낸다. 앞뒤 빈칸·줄바꿈은 지운다. */
export function cleanAddressInput(raw: string): string {
  let s = String(raw ?? '').replace(/[\s​-‍﻿]+/g, '');
  if (/^bitcoin:/i.test(s)) s = s.slice(8);
  return s.split('?')[0];
}

/** 메인넷 bc1·1·3(시험넷은 tb1·m·n·2), 체크섬까지. RVN 주소·다른 망 주소는 이유를 따로 알려 준다. */
export function checkBtcAddress(raw: string, net: BtcNet = 'main'): BtcAddressCheck {
  const a = cleanAddressInput(raw);
  if (!a) return { ok: false, reason: 'empty' };
  const other: BtcNet = net === 'main' ? 'test' : 'main';
  const low = a.toLowerCase();
  if (low.startsWith(HRP[net] + '1')) {
    const d = segwitDecode(HRP[net], a);
    if (!d) return { ok: false, reason: 'checksum' };
    const script = Uint8Array.from([d.version === 0 ? 0 : 0x50 + d.version, d.program.length, ...d.program]);
    const kind: BtcAddressKind = d.version === 0 ? (d.program.length === 20 ? 'p2wpkh' : 'p2wsh') : d.version === 1 && d.program.length === 32 ? 'p2tr' : 'segwit';
    return { ok: true, address: low, kind, script };
  }
  if (low.startsWith(HRP[other] + '1') || low.startsWith('bcrt1')) return { ok: false, reason: 'network' };
  if (/^[1-9A-HJ-NP-Za-km-z]{25,35}$/.test(a)) {
    if (isValidRvnAddressStrict(a)) return { ok: false, reason: 'rvn' };
    let dec: { version: number; hash160: Uint8Array };
    try { dec = decodeBase58Check(a); } catch { return { ok: false, reason: /^[13mn2]/.test(a) ? 'checksum' : 'format' }; }
    if (dec.version === B58[net].p2pkh) return { ok: true, address: a, kind: 'p2pkh', script: Uint8Array.from([0x76, 0xa9, 0x14, ...dec.hash160, 0x88, 0xac]) };
    if (dec.version === B58[net].p2sh) return { ok: true, address: a, kind: 'p2sh', script: Uint8Array.from([0xa9, 0x14, ...dec.hash160, 0x87]) };
    if (dec.version === B58[other].p2pkh || dec.version === B58[other].p2sh) return { ok: false, reason: 'network' };
    return { ok: false, reason: 'format' };
  }
  return { ok: false, reason: 'format' };
}

/** 압축 공개키 → bc1q… */
export function p2wpkhAddress(hash160: Uint8Array, net: BtcNet = 'main'): string { return segwitEncode(HRP[net], 0, hash160); }

// ── 크기·수수료 ──────────────────────────────────────────────────────
/** P2WPKH 입력만 쓰는 거래의 크기 어림(vbyte, 위쪽). 러스트 `estimate_vbytes` 와 같은 식. */
export function estimateVbytes(inputs: number, outScriptLens: number[]): number {
  return 11 + 68 * inputs + outScriptLens.reduce((s, l) => s + 9 + l, 0);
}
const CHANGE_SCRIPT_LEN = 22;

export type Utxo = { txid: string; vout: number; value: bigint; chain: 0 | 1; index: number; address: string };
export type SendPlan = {
  inputs: Utxo[]; to: string; amount: bigint; fee: bigint; feeRate: number; vbytes: number;
  change: { index: number; value: bigint } | null; capped: boolean;
};
export type PlanProblem = 'dust' | 'limit' | 'balance' | 'fee_cap' | 'no_coins';

/**
 * 보낼 계획. `amount` 가 'all' 이면 모두 보내기(거스름 없음) — 한도를 넘으면 한도만큼 채우고 `capped`.
 * 동전은 큰 것부터. 거스름이 먼지면 수수료로 넘긴다.
 */
export function planSend(o: { utxos: Utxo[]; toScriptLen: number; to: string; amount: bigint | 'all'; feeRate: number; changeIndex: number }):
  { ok: true; plan: SendPlan } | { ok: false; problem: PlanProblem } {
  const rate = Math.min(BTC_MAX_FEE_RATE, Math.max(BTC_MIN_FEE_RATE, Math.ceil(o.feeRate)));
  const coins = [...o.utxos].sort((a, b) => (b.value > a.value ? 1 : b.value < a.value ? -1 : 0)).slice(0, BTC_MAX_INPUTS);
  if (!coins.length) return { ok: false, problem: 'no_coins' };
  const feeFor = (n: number, withChange: boolean) => {
    const vb = estimateVbytes(n, withChange ? [o.toScriptLen, CHANGE_SCRIPT_LEN] : [o.toScriptLen]);
    return { vb, fee: BigInt(vb * rate) };
  };
  let amount = o.amount, capped = false;
  if (amount === 'all') {
    const total = coins.reduce((s, c) => s + c.value, 0n);
    const { fee } = feeFor(coins.length, false);
    const all = total - fee;
    if (all <= BTC_LIMIT_SATS) {
      if (all < BTC_DUST_SATS) return { ok: false, problem: total < BTC_DUST_SATS ? 'balance' : 'dust' };
      return done(coins, all, null, feeFor(coins.length, false).vb, total - all, false);
    }
    amount = BTC_LIMIT_SATS; capped = true;
  }
  if (amount < BTC_DUST_SATS) return { ok: false, problem: 'dust' };
  if (amount > BTC_LIMIT_SATS) return { ok: false, problem: 'limit' };
  let total = 0n;
  for (let n = 1; n <= coins.length; n++) {
    total += coins[n - 1].value;
    const withChange = feeFor(n, true);
    const change = total - amount - withChange.fee;
    if (change >= BTC_DUST_SATS) return done(coins.slice(0, n), amount, { index: o.changeIndex, value: change }, withChange.vb, withChange.fee, capped);
    const noChange = feeFor(n, false);
    if (total - amount >= noChange.fee) return done(coins.slice(0, n), amount, null, noChange.vb, total - amount, capped);
  }
  return { ok: false, problem: 'balance' };

  function done(inputs: Utxo[], amt: bigint, change: SendPlan['change'], vb: number, fee: bigint, cap: boolean) {
    if (fee > BTC_MAX_FEE_SATS) return { ok: false as const, problem: 'fee_cap' as const };
    return { ok: true as const, plan: { inputs, to: o.to, amount: amt, fee, feeRate: rate, vbytes: vb, change, capped: cap } };
  }
}

/** 러스트 `btc_send` 의 `plan` 모양(숫자는 글자). */
export function planForSigner(p: SendPlan) {
  return {
    inputs: p.inputs.map(u => ({ txid: u.txid, vout: u.vout, valueSats: u.value.toString(), chain: u.chain, index: u.index, address: u.address })),
    to: p.to, amountSats: p.amount.toString(), feeSats: p.fee.toString(),
    change: p.change ? { index: p.change.index, valueSats: p.change.value.toString() } : null,
  };
}

/** sat ↔ BTC 글자(소수 8자리, 끝 0 지움). 화면 언어 숫자 형식은 amount-ui 가 맡는다 — 이것은 시험·로그용. */
export function satsToBtcText(s: bigint): string {
  const neg = s < 0n; const a = neg ? -s : s;
  const frac = (a % SATS_PER_BTC).toString().padStart(8, '0').replace(/0+$/, '');
  return (neg ? '-' : '') + (a / SATS_PER_BTC).toString() + (frac ? '.' + frac : '');
}
