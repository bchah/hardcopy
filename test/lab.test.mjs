import test from 'node:test';
import assert from 'node:assert/strict';
import { layout, makePage, readPage, evidence, rng } from '../lab/page.js';
import { reader } from '../lab/read.js';

for (const name of ['even', 'dense']) test(`full-page format (${name}) survives a missing third, and says when it cannot be read`, () => {
  const l = layout(name), r = rng(1), data = Uint8Array.from({ length: l.bytes - 5 }, () => r() * 256), grid = makePage(l, data, 9);
  const see = (missing) => Float32Array.from(grid, (v, i) => (Math.floor(i / l.W) < l.H * missing ? 0 : v ? 6 : -6)); // top part torn off
  assert.deepEqual(readPage(l, see(0.33)), data);
  assert.ok(evidence(l, see(0.6)) < 1); assert.equal(readPage(l, see(0.6)), null);
});
test('full-page format reads a tilted, blurred picture at any quarter turn', () => {
  const l = layout('even'), data = Uint8Array.from({ length: l.bytes }, (_, i) => (i * 31) & 255), grid = makePage(l, data, 42);
  const W = 1000, H = 1240, im = { width: W, height: H, data: new Uint8Array(W * H) };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let s = 0; for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const X = x - 30 + i * 0.8, Y = y - 30 + j * 0.8, w = 1 - 0.0002 * X - 0.0001 * Y, u = Math.floor(X / 2.9 / w * 0.9), v = Math.floor(Y / 2.9 / w * 0.9);
      s += u >= 0 && v >= 0 && u < l.W && v < l.H && grid[v * l.W + u] ? 50 : 205;
    }
    im.data[y * W + x] = s / 9;
  }
  const turned = (p) => { const o = { width: p.height, height: p.width, data: new Uint8Array(p.data.length) }; for (let y = 0; y < p.height; y++) for (let x = 0; x < p.width; x++) o.data[x * o.width + (p.height - 1 - y)] = p.data[y * p.width + x]; return o; };
  let p = im; const read = reader('even');
  for (let k = 0; k < 4; k++, p = turned(p)) {
    const pos = read.follow(p); assert.ok(pos, `turn ${k}`);
    const dark = new Float32Array(l.W * l.H), { tag } = read.addEvidence(p, pos, dark);
    assert.equal(tag, 42); assert.deepEqual(readPage(l, dark), data);
  }
  assert.equal(read.follow({ width: 600, height: 600, data: Uint8Array.from({ length: 360000 }, (_, i) => (i * 7919) >> 5) }), null);
});
