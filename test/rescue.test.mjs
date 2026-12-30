import test from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../src/core.js';
import { codeSize, DENSITIES, shardMax, qrModules } from '../src/sheets.js';
import { rescue } from '../src/rescue.js';

test('finds and reads the neighbours of one readable code on a tilted, blurred page', async () => {
  const d = DENSITIES.balanced, data = Uint8Array.from({ length: 9000 }, (_, i) => (i * 7919 + (i >> 3) * 31) & 255);
  const c = C.pack([{ path: 'x', data: data.map((v, i) => v ^ C.crc32(new Uint8Array([i & 255, i >> 8]))) }], 'files');
  const set = C.makeSet(c, C.plan(c.length, { shardMax: shardMax(d), spare: 0.2, perSheet: 12 }), d.cols, d.rows);
  const codes = [0, 1, 3, 4].map((i) => ({ i, q: qrModules(set.text(i), 'L') })), n = codes[0].q.n;
  const { cw, ch, size } = codeSize('letter', d, n), px = cw / size, py = ch / size;
  // Picture point -> page point in code widths: tilted in both directions, about 3 pixels a square and shrinking
  const W = 800, H = 760, toPage = (x, y) => { const X = x - 40, Y = y - 40, w = 1 - 0.00035 * X - 0.0001 * Y; return [X / 330 / w, Y / 330 / w]; };
  const dark = (u, v) => { for (const { i, q } of codes) { const a = u - (i % 3) * px, b = v - Math.floor(i / 3) * py; if (a >= 0 && b >= 0 && a < 1 && b < 1) return q.dark(Math.floor(b * n), Math.floor(a * n)); } return false; };
  const im = { width: W, height: H, data: new Uint8Array(W * H) };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { // average over a wide spot: blur
    let s = 0; for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) s += dark(...toPage(x + 0.5 + i * 0.5, y + 0.5 + j * 0.5)) ? 40 : 200;
    im.data[y * W + x] = s / 25;
  }
  const toPicture = (u, v) => { let x = 40 + u * 330, y = 40 + v * 330; for (let k = 0; k < 60; k++) { const [a, b] = toPage(x, y); x += (u - a) * 200; y += (v - b) * 200; } return [x, y]; };
  const first = { index: 0, cols: 3, rows: 4, n, corners: [[0, 0], [1, 0], [1, 1], [0, 1]].map((p) => toPicture(...p)) };
  const read = async (r) => { // stands in for the QR library: accept a code if at most 1% of its squares are wrong
    for (const { i, q } of codes) {
      let bad = 0; for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) bad += (r.data[(((y + 4) * 3 + 1) * r.width + (x + 4) * 3 + 1) * 4] < 128) !== q.dark(y, x);
      if (bad / (n * n) < 0.01) return { text: set.text(i), index: i, cols: 3, rows: 4 };
    }
    return null;
  };
  const got = await rescue(im, { found: [first] }, () => false, read, 20000);
  assert.deepEqual(got.map((g) => g.index).sort(), [1, 3, 4]);
  assert.deepEqual(await rescue(im, { found: [first] }, () => true, read, 20000), []); // nothing needed, nothing done
});
