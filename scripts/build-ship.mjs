// 폰으로 송장 찍기 화면의 묶음 둘을 만든다: 화면(카메라·바코드)과 엑셀 읽기(고를 때만 받음).   node scripts/build-ship.mjs
import { build } from 'esbuild';
import { statSync } from 'node:fs';
const o = { bundle: true, format: 'iife', target: 'es2020', minify: true, legalComments: 'none', banner: { js: '/* Includes @zxing/library (Apache-2.0, https://github.com/zxing-js/library) and SheetJS xlsx (Apache-2.0, https://sheetjs.com). License: https://www.apache.org/licenses/LICENSE-2.0 */' } };
await build({ ...o, entryPoints: ['web/ship.src.ts'], outfile: 'web/ship.bundle.js' });
await build({ ...o, entryPoints: ['web/ship-sheet.src.ts'], outfile: 'web/ship-sheet.bundle.js' });
for (const f of ['web/ship.bundle.js', 'web/ship-sheet.bundle.js']) console.log(f, statSync(f).size);
