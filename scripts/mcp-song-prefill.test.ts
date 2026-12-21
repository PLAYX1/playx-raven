// Loaded by scripts/mcp-local.test.mjs with the same TypeScript bundler as the UI tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as R from '../src/mcp-local-rules';

const ID = 'b2'.repeat(16);
test('PLAY song prefill starts with rights unchecked and never imports extra fields', () => {
  const item = { file: 'song.mp3', title: ' Meadow ', description: 'Wind', price: 1.00000001, aiMade: true };
  const bundle = (row: unknown) => new TextEncoder().encode(JSON.stringify({ v: 1, items: [row] }));
  const first = R.songPrefill(bundle(item));
  assert.deepEqual(first, { title: 'Meadow', intro: 'Wind', priceText: '1.00000001', aiMade: true, rights: false });
  first.rights = true;
  assert.equal(R.songPrefill(bundle(item)).rights, false);
  for (const patch of [{ rights: true }, { playTrackId: 'x' }, { price: 51 }, { file: 'master.wav' }, { aiMade: false }])
    assert.throws(() => R.songPrefill(bundle({ ...item, ...patch })));
  const song = { id: ID, status: 'needs-confirm', meta: { ...item, kind: 'song' }, scan: {}, source: 'mcp' };
  assert.deepEqual(R.draftsOf([song]), [song]);
});
