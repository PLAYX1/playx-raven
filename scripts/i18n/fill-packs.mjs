#!/usr/bin/env node
// pack-extras.json 에 있는데 public/i18n/<말>.json 에 없는 문구만 채운다(있는 번역은 덮지 않는다). 갈래를 합친 뒤 다시 돌리면 빠진 것이 채워진다.
//   node scripts/i18n/fill-packs.mjs
import fs from 'node:fs';
import path from 'node:path';
import { root } from './runtime-keys.mjs';
const extras = JSON.parse(fs.readFileSync(path.join(root, 'scripts/i18n/pack-extras.json'), 'utf8'));
for (const lang of ['it', 'es', 'fr', 'pt-BR', 'de', 'ru']) {
  const f = path.join(root, 'public/i18n', lang + '.json'), raw = fs.readFileSync(f, 'utf8'), doc = JSON.parse(raw);
  let n = 0;
  for (const [k, v] of Object.entries(extras[lang] || {})) if (!(k in doc.dict)) { doc.dict[k] = v; n++; }
  if (n) fs.writeFileSync(f, JSON.stringify(doc) + (raw.endsWith('\n') ? '\n' : ''));
  console.log(lang, '+' + n);
}
