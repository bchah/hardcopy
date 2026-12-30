import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import * as C from '../src/core.js';
import { lock, unlock, isLocked, LOCK_OVERHEAD } from '../src/lock.js';
const opt = { shardMax: 623, spare: 0.2, perSheet: 12 };
const shuffle = (a) => { for (let i = a.length; i--;) { const j = Math.random() * (i + 1) | 0; [a[i], a[j]] = [a[j], a[i]]; } return a; };
const build = (n, o = opt) => {
  const files = [{ path: 'a/b.bin', data: new Uint8Array(randomBytes(n)) }, { path: 'é.txt', data: new TextEncoder().encode('héllo') }];
  const c = C.pack(files, 'files'), p = C.plan(c.length, o);
  return { files, set: C.makeSet(c, p, 3, 4) };
};
const restore = (texts) => { let c; for (const t of texts) { const h = C.parseCode(t); assert.ok(h); c ??= new C.Collector(h); c.add(h); } return c; };

test('sha256, crc32 and base45 match references', () => {
  for (const n of [0, 1, 55, 56, 63, 64, 65, 1000]) { const b = randomBytes(n); assert.equal(C.hex(C.sha256(b)).toLowerCase(), createHash('sha256').update(b).digest('hex')); }
  assert.equal(C.crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  assert.equal(C.b45encode(new TextEncoder().encode('Hello!!')), '%69 VD92EX0');
  for (let n = 0; n < 50; n++) { const b = new Uint8Array(randomBytes(n)); assert.deepEqual(C.b45decode(C.b45encode(b)), b); }
});
test('round trips with the promised number of codes missing, in any order', () => {
  for (const n of [0, 10, 3000, 50000, 400000]) {
    const { files, set } = build(n);
    // Worst case: every loss lands in one group
    const lost = new Set(Array.from({ length: set.canLose }, (_, i) => i * set.G));
    const idx = shuffle(Array.from({ length: set.N }, (_, i) => i).filter((i) => !lost.has(i)));
    const c = restore(idx.map((i) => set.text(i)));
    assert.ok(c.complete, `n=${n}`);
    assert.deepEqual(C.unpack(c.join()).files.map((f) => [f.path, Buffer.from(f.data).toString('hex')]), files.map((f) => [f.path, Buffer.from(f.data).toString('hex')]));
  }
});
test('whole-sheet promise holds for every run of sheets', () => {
  for (const spare of [0.1, 0.2, 0.5]) for (const n of [5000, 60000, 200000]) {
    const { set } = build(n, { ...opt, spare });
    for (let s = 0; s + set.canLoseSheets <= set.sheets; s++) {
      const per = new Array(set.G).fill(0);
      for (let i = 0; i < set.N; i++) if (i < s * 12 || i >= (s + set.canLoseSheets) * 12) per[i % set.G]++;
      per.forEach((v, g) => assert.ok(v >= Math.ceil((set.K - g) / set.G)));
    }
  }
});
test('not complete one short; damaged and foreign codes rejected', () => {
  const { set } = build(5000);
  const c = restore(Array.from({ length: set.K - 1 }, (_, i) => set.text(i)));
  assert.equal(c.complete, false);
  const t = set.text(0);
  assert.equal(C.parseCode(t.slice(0, 40) + (t[40] === 'A' ? 'B' : 'A') + t.slice(41)), null);
  assert.equal(C.parseCode('https://example.com'), null);
});
test('sheets from the first prototype still read', () => {
  const { set } = build(100);
  assert.equal(C.parseCode(set.text(0).replace('HCP1:', 'HC1:')).id, set.id);
});
test('locked backups need the right password and hide everything', () => {
  const c = C.pack([{ path: 'secret-name.txt', data: new TextEncoder().encode('secret words '.repeat(9)) }], 'files');
  const a = lock(c, 'pässword'), b = lock(c, 'pässword');
  assert.ok(isLocked(a) && !isLocked(c));
  assert.equal(a.length, c.length + LOCK_OVERHEAD);
  assert.notDeepEqual(a, b); // fresh salt and nonce every time
  assert.deepEqual(unlock(a, 'pa\u0308ssword'), c); // same password typed on another keyboard
  assert.throws(() => unlock(a, 'password'), /did not work/);
  for (const i of [5, 25, 40, a.length - 1]) { const x = a.slice(); x[i] ^= 1; assert.throws(() => unlock(x, 'pässword'), /did not work/); }
  const greedy = a.slice(); greedy[1] = 30; assert.throws(() => unlock(greedy, 'pässword'), /settings/);
  assert.throws(() => C.unpack(a), /newer version/);
});
test('paths cannot escape', () => assert.equal(C.safePath('../../etc/./x'), 'etc/x'));
