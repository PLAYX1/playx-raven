// 윈도우 창(방화벽·작업 관리자)에 보이는 이름표를 레이븐볼트 이름으로 바꾼다 — 실행 내용은 안 건드린다.
//
// 12-17 대표 「ipfs 알람 뜰 때도 레이븐볼트라고 나와야 사람들이 이게 뭐지 하지 않을까?」
// 윈도우는 실행 파일의 「파일 설명」(FileDescription)을 보여 준다. ipfs.exe 는 설명이 비어 「ipfs」로,
// ravend.exe 는 「ravend (Raven node with a JSON-RPC server)」로 떴다.
//
// 🔴 받은 파일의 체크섬을 **대조한 뒤에만** 부른다(두 워크플로 모두 그 순서). 만든 곳(CompanyName)·
//    저작권·판 번호는 그대로 둔다 — 남이 만든 프로그램을 우리가 만든 것처럼 적지 않는다.
//    서명된 파일이면 멈춘다(서명을 깨지 않는다). 바깥 꾸러미를 쓰지 않는다 — 지갑 앱에 남의 코드를 늘리지 않으려고.
//
// 쓰는 법: node scripts/name-win-binaries.mjs src-tauri/vendor
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// 화면 안내(src/main.ts WIN_ASK · index.html #v2-first-win)와 같은 이름이어야 한다.
export const NAMES = {
  'ravend.exe': 'RavenVault Node · 레이븐볼트 노드',
  'ipfs.exe': 'RavenVault Files (IPFS Kubo) · 레이븐볼트 파일 보관',
};

const sha = b => createHash('sha256').update(Buffer.from(b)).digest('hex');

/** 윈도우 64비트 실행 파일의 머리에서 필요한 자리만 읽는다. */
function pe(b) {
  if (b.toString('latin1', 0, 2) !== 'MZ') throw new Error('윈도우 실행 파일이 아닙니다');
  const nt = b.readUInt32LE(0x3c);
  if (b.readUInt32LE(nt) !== 0x4550) throw new Error('윈도우 실행 파일이 아닙니다');
  const opt = nt + 24;
  if (b.readUInt16LE(opt) !== 0x20b) throw new Error('64비트 실행 파일이 아닙니다');
  const dir = n => opt + 112 + n * 8;
  if (b.readUInt32LE(dir(4)) || b.readUInt32LE(dir(4) + 4)) throw new Error('서명된 파일입니다 — 바꾸면 서명이 깨집니다');
  return { nt, opt, dir, sections: b.readUInt16LE(nt + 6), table: opt + b.readUInt16LE(nt + 20) };
}

const u16 = s => Buffer.from(s, 'utf16le');
const KEY = u16('FileDescription\0');

/** 버전 정보 안의 「파일 설명」 자리(정확히 한 곳일 때만). 없으면 null. */
function slot(b) {
  const at = b.indexOf(KEY);
  if (at < 0) return null;
  if (b.indexOf(KEY, at + 2) >= 0) throw new Error('파일 설명이 두 곳 이상입니다');
  const head = at - 6; // 블록 길이 · 값 길이(글자 수) · 종류(1=글자)
  const len = b.readUInt16LE(head), chars = b.readUInt16LE(head + 2);
  if (b.readUInt16LE(head + 4) !== 1) throw new Error('파일 설명 형식이 다릅니다');
  const value = head + ((6 + KEY.length + 3) & ~3);
  if (value + chars * 2 > head + len + 3) throw new Error('파일 설명 길이가 맞지 않습니다');
  return { head, value, chars };
}

/** 이미 설명이 있는 파일(ravend): 그 글자 자리만 덮어쓴다. 파일 크기도, 다른 바이트도 그대로다. */
function inPlace(b, s, description) {
  const next = u16(description + '\0');
  if (next.length > s.chars * 2) throw new Error('새 이름이 원래 자리보다 깁니다');
  const out = Buffer.from(b);
  out.fill(0, s.value, s.value + s.chars * 2);
  next.copy(out, s.value);
  out.writeUInt16LE(next.length / 2, s.head + 2);
  return out;
}

/** 함께 넣는 Kubo 의 판. 워크플로가 실제 파일에 물어 같은지 본다. */
const KUBO = '0.43.0';
const pad = (b, n) => Buffer.concat([b, Buffer.alloc((n - (b.length % n)) % n)]);
const up = (v, n) => Math.ceil(v / n) * n;
/** VS_VERSIONINFO 한 블록: 길이 · 값 길이 · 종류 · 열쇠 · (4바이트 맞춤) 값 · 아이들. */
function block(key, type, value, count, kids = []) {
  let b = pad(Buffer.concat([Buffer.alloc(6), u16(key + '\0')]), 4);
  b = Buffer.concat([b, value]);
  for (const k of kids) b = Buffer.concat([pad(b, 4), k]);
  b.writeUInt16LE(b.length, 0); b.writeUInt16LE(count, 2); b.writeUInt16LE(type, 4);
  return b;
}
function versionInfo(description) {
  const none = Buffer.alloc(0);
  // 🔴 판 번호 칸이 비면 윈도우 도구(.NET)가 설명까지 빈칸으로 읽는다(12-17 빌드 실측). 출처도 함께 적는다.
  const strings = Object.entries({ FileDescription: description, FileVersion: KUBO, ProductName: 'Kubo (IPFS)', ProductVersion: KUBO })
    .map(([k, v]) => { const t = u16(v + '\0'); return block(k, 1, t, t.length / 2); });
  const fixed = Buffer.alloc(52);
  fixed.writeUInt32LE(0xfeef04bd, 0); fixed.writeUInt32LE(0x10000, 4);
  fixed.writeUInt32LE(0x40004, 32); fixed.writeUInt32LE(1, 36); // 윈도우 NT · 실행 파일
  return block('VS_VERSION_INFO', 0, fixed, 52, [
    block('StringFileInfo', 1, none, 0, [block('040904b0', 1, none, 0, strings)]),
    block('VarFileInfo', 1, none, 0, [block('Translation', 0, Buffer.from([0x09, 0x04, 0xb0, 0x04]), 4)]),
  ]);
}

/** 이름표가 아예 없는 파일(ipfs): 맨 뒤에 `.rsrc` 구역 하나를 붙인다. 있던 구역은 한 바이트도 안 건드린다. */
function attach(b, description) {
  const { nt, opt, dir, sections, table } = pe(b);
  if (b.readUInt32LE(dir(2)) || b.readUInt32LE(dir(2) + 4)) throw new Error('이미 자원 구역이 있는데 설명이 없습니다');
  const va = b.readUInt32LE(opt + 56), fileAlign = b.readUInt32LE(opt + 36), secAlign = b.readUInt32LE(opt + 32);
  const entry = table + sections * 40;
  if (entry + 40 > b.readUInt32LE(opt + 60) || b.subarray(entry, entry + 40).some(x => x)) throw new Error('구역 표에 빈자리가 없습니다');
  if (va % secAlign) throw new Error('구역 맞춤이 다릅니다');
  // 종류(16=버전) → 이름(1) → 언어(1033) → 자료
  const info = versionInfo(description), tree = Buffer.alloc(88);
  for (const [at, id, to] of [[0, 16, 0x80000018], [24, 1, 0x80000030], [48, 1033, 72]]) {
    tree.writeUInt16LE(1, at + 14); tree.writeUInt32LE(id, at + 16); tree.writeUInt32LE(to, at + 20);
  }
  tree.writeUInt32LE(va + 88, 72); tree.writeUInt32LE(info.length, 76);
  const body = Buffer.concat([tree, info]), raw = up(b.length, fileAlign);
  const out = Buffer.concat([pad(b, fileAlign), pad(body, fileAlign)]);
  out.write('.rsrc', entry, 'latin1');
  out.writeUInt32LE(body.length, entry + 8); out.writeUInt32LE(va, entry + 12);
  out.writeUInt32LE(out.length - raw, entry + 16); out.writeUInt32LE(raw, entry + 20);
  out.writeUInt32LE(0x40000040, entry + 36); // 읽기 전용 자료
  out.writeUInt16LE(sections + 1, nt + 6);
  out.writeUInt32LE(b.readUInt32LE(opt + 8) + out.length - raw, opt + 8);
  out.writeUInt32LE(up(va + body.length, secAlign), opt + 56);
  out.writeUInt32LE(0, opt + 64); // 체크섬 없음(원래도 0)
  out.writeUInt32LE(va, dir(2)); out.writeUInt32LE(body.length, dir(2) + 4);
  return out;
}

export function rename(bytes, description) {
  const b = Buffer.from(bytes);
  pe(b);
  const s = slot(b);
  return s ? inPlace(b, s, description) : attach(b, description);
}

export function describe(bytes) {
  const b = Buffer.from(bytes), s = slot(b);
  return s ? b.toString('utf16le', s.value, s.value + s.chars * 2).replace(/\0+$/, '') : null;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = process.argv[2];
  if (!dir) throw new Error('폴더를 적어 주세요');
  for (const [file, name] of Object.entries(NAMES)) {
    const p = join(dir, file);
    if (!existsSync(p)) throw new Error(`없습니다: ${p}`);
    const raw = readFileSync(p);
    const out = rename(raw, name);
    if (describe(out) !== name) throw new Error(`이름이 안 들어갔습니다: ${file}`);
    writeFileSync(p, out);
    console.log(`${file}: ${sha(raw)} → ${sha(out)} 「${name}」`);
  }
}
