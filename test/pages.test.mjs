import test from 'node:test';
import assert from 'node:assert/strict';
import { PHOTOS, layout, makePage, readPage, evidence, trust, rng } from '../src/page.js';
import { reader, candidates, find, findPhoto } from '../src/read.js';
import { detector, build } from '../src/detect.js';
import { readBlocks, joined } from '../src/page.js';
import { hide, halftone, FINE } from '../src/photo.js';
import { REFERENCE, photoReference } from '../src/reference.js';
import * as C from '../src/core.js';

for (const name of ['easy', 'balanced', 'dense', 'tiny']) test(`full-page format (${name}) survives a missing third, and says when it cannot be read`, () => {
  const l = layout(name), r = rng(1), data = Uint8Array.from({ length: l.bytes - 5 }, () => r() * 256), grid = makePage(l, data, 9);
  const see = (missing) => Float32Array.from(grid, (v, i) => (Math.floor(i / l.W) < l.H * missing ? 0 : v ? 6 : -6)); // top part torn off
  assert.deepEqual(readPage(l, see(0.33)), data);
  assert.ok(evidence(l, see(0.6)) < 1); assert.equal(readPage(l, see(0.6)), null);
});
test('full-page format reads a tilted, blurred picture at any quarter turn', () => {
  const l = layout('balanced'), data = Uint8Array.from({ length: l.bytes }, (_, i) => (i * 31) & 255), grid = makePage(l, data, 42);
  const W = 1000, H = 1240, im = { width: W, height: H, data: new Uint8Array(W * H) };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let s = 0; for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const X = x - 30 + i * 0.8, Y = y - 30 + j * 0.8, w = 1 - 0.0002 * X - 0.0001 * Y, u = Math.floor(X / 2.9 / w * 0.9), v = Math.floor(Y / 2.9 / w * 0.9);
      s += u >= 0 && v >= 0 && u < l.W && v < l.H && grid[v * l.W + u] ? 50 : 205;
    }
    im.data[y * W + x] = s / 9;
  }
  const turned = (p) => { const o = { width: p.height, height: p.width, data: new Uint8Array(p.data.length) }; for (let y = 0; y < p.height; y++) for (let x = 0; x < p.width; x++) o.data[x * o.width + (p.height - 1 - y)] = p.data[y * p.width + x]; return o; };
  let p = im; const read = reader('balanced');
  for (let k = 0; k < 4; k++, p = turned(p)) {
    const pos = read.follow(p); assert.ok(pos, `turn ${k}`);
    const dark = new Float32Array(l.W * l.H), { tag } = read.addEvidence(p, pos, dark);
    assert.equal(tag, 42); assert.deepEqual(readPage(l, dark), data);
  }
  assert.equal(read.follow({ width: 600, height: 600, data: Uint8Array.from({ length: 360000 }, (_, i) => (i * 7919) >> 5) }), null);
});
test('the decoder printed in the recovery guide reads damaged sheets', () => {
  const readSheet = new Function(`${REFERENCE}; return readSheet;`)(), l = layout('easy'), data = Uint8Array.from({ length: l.bytes - 9 }, (_, i) => (i * 77 + (i >> 6)) & 255), grid = makePage(l, data, 3), r = rng(5);
  const g = Array.from(grid, (v, i) => (Math.floor(i / l.W) < l.H * 0.2 ? 0 : (v ? 1 : -1) * (r() < 0.02 ? -1 : 1) * 3)); // a fifth missing, 2% wrong
  assert.deepEqual(Uint8Array.from(readSheet(g, l.W, l.H, l.blocks)), data);
});
test('a backup on full pages comes back with a sheet missing', () => {
  const l = layout('balanced'), files = [{ path: 'x.bin', data: Uint8Array.from({ length: 30000 }, rngByte(8)) }], c = C.pack(files, 'files');
  const p = C.plan(c.length, { shardMax: l.bytes - C.OVERHEAD, spare: 0.2, perSheet: 1, whole: true }), set = C.makeSet(c, p, 1, 1); assert.deepEqual([p.K, p.N, p.canLoseSheets], [4, 5, 1]);
  let got; for (const i of [4, 0, 3, 1]) { const h = C.parseBytes(readPage(l, Float32Array.from(makePage(l, set.bytes(i), i), (v) => (v ? 5 : -5)))); assert.equal(h.index, i); got ??= new C.Collector(h); got.add(h); }
  assert.ok(got.complete); assert.deepEqual(C.unpack(got.join()).files[0].data, files[0].data);
  const sheets = (n, spare) => C.plan(n * 5000, { shardMax: 5000, spare, perSheet: 1, whole: true }).N;
  assert.deepEqual([1, 2, 5, 6, 10].map((n) => [sheets(n, 0), sheets(n, 0.2), sheets(n, 0.5)]), [[1, 1, 2], [2, 3, 3], [5, 6, 8], [6, 8, 9], [10, 12, 15]]);
  const parts = (n, spare) => { const q = C.plan(n * 5000, { shardMax: 5000, spare, perSheet: 4, whole: true }); return [q.N, q.sheets, q.canLoseSheets]; };
  assert.deepEqual([1, 4, 5, 20].map((n) => [0, 0.2, 0.5].map((s) => parts(n, s))), [[[1, 1, 0], [4, 1, 0], [8, 2, 1]], [[4, 1, 0], [4, 1, 0], [8, 2, 1]], [[5, 2, 0], [12, 3, 1], [12, 3, 1]], [[20, 5, 0], [24, 6, 1], [32, 8, 3]]]);
  const bare = C.plan(5000, { shardMax: 900, spare: 0, perSheet: 12 }); assert.deepEqual([bare.K, bare.N, bare.canLose, bare.canLoseSheets], [6, 6, 0, 0]); // QR
});
test('a sheet is recognised as its own size and no other', () => {
  for (const name of ['easy', 'balanced', 'dense', 'tiny']) {
    const l = layout(name), grid = makePage(l, Uint8Array.from({ length: 900 }, rngByte(4)), 77), m = 3, W = l.W * m + 60, H = l.H * m + 60, data = new Uint8Array(W * H).fill(210);
    for (let y = 0; y < l.H * m; y++) for (let x = 0; x < l.W * m; x++) if (grid[Math.floor(y / m) * l.W + Math.floor(x / m)]) data[(y + 30) * W + x + 30] = 40;
    const im = { width: W, height: H, data }, cand = candidates(im);
    for (const other of ['easy', 'balanced', 'dense', 'tiny']) { const pos = reader(other).follow(im, null, cand), fit = pos ? reader(other).fit(im, pos) : 0; assert.ok(other === name ? fit > 0.5 : fit < 0.3, `${name} as ${other}: ${fit}`); }
  }
});
test('the checks say how far evidence can be believed', () => {
  const l = layout('easy'), r = rng(6), grid = makePage(l, Uint8Array.from({ length: 900 }, rngByte(2)), 1);
  const claim = (wrong) => Float32Array.from(grid, (v) => (v ? 4 : -4) * (r() < wrong ? -1 : 1)); // odds of e^4 claim 1.8% wrong
  assert.ok(Math.abs(trust(l, claim(0.018)) - 1) < 0.15); assert.ok(Math.abs(trust(l, claim(0.1)) - Math.log(9) / 4) < 0.08);
  for (let k = 0; k < 6; k++) { const a = trust(l, claim(0.4)); assert.ok(a > 0.05 && a < 0.35, `${a}`); } // right is 0.1, but so few checks hold more than half the time that it cannot be told closely
  assert.equal(trust(l, claim(0.1).fill(0, 0, l.W * l.H * 0.6)), 0); // too little in view to tell
});
// A camera picture: a little tilted, out of focus by `blur` pixels, with noise. m: pixels per square, else all is in view
function picture(l, grid, { w, h, blur, shift, drop = 0, seed, m = Math.min(w / l.W, h / l.H) * 0.9 }) {
  const r = rng(seed), sharp = new Float32Array(w * h), mid = new Float32Array(w * h), data = new Uint8Array(w * h), k = [];
  for (let i = -4; i <= 4; i++) k.push(Math.exp((-i * i) / (2 * blur * blur))); const ks = k.reduce((a, b) => a + b);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) {
    const X = (x + i / 2 + 0.25 - w / 2 - shift) / m, Y = (y + j / 2 + 0.25 - h / 2 - drop) / m, q = 1 + 0.06 * Y / l.H, u = Math.floor(X / q + l.W / 2), v = Math.floor(Y / q + l.H / 2);
    sharp[y * w + x] += (u >= 0 && v >= 0 && u < l.W && v < l.H && grid[v * l.W + u] ? 45 : 215) / 4;
  }
  const at = (a, x, y) => a[Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let s = 0; for (let i = -4; i <= 4; i++) s += at(sharp, x + i, y) * k[i + 4]; mid[y * w + x] = s / ks; }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let s = 0; for (let i = -4; i <= 4; i++) s += at(mid, x, y + i) * k[i + 4]; data[y * w + x] = s / ks + (r() + r() + r() - 1.5) * 8; }
  return { width: w, height: h, data };
}
test('a blurred sheet is read from a few pictures, and progress is honest until then', async () => {
  const l = layout('easy'), data = Uint8Array.from({ length: l.bytes }, rngByte(12)), grid = makePage(l, data, 5); let reply;
  globalThis.self = { postMessage: (m) => { reply = m; } }; await import('../src/pages.js');
  const show = (k, blur) => { const g = picture(l, grid, { w: 480, h: 640, blur, shift: k * 3, seed: k + 1 }), rgba = new Uint8ClampedArray(g.data.length * 4); g.data.forEach((v, i) => rgba.fill(v, i * 4, i * 4 + 4)); self.onmessage({ data: { id: k, image: { ...g, data: rgba }, fresh: !k } }); return reply.pages[0]; };
  for (let k = 0; k < 3; k++) { const { have, cells, nodes, marks } = show(k, 2.2); assert.equal(cells.length, l.cols * l.rows); assert.equal(nodes.length, marks.length); assert.ok(cells.every((c) => c > 0 && c < 1)); assert.ok(have < 0.9, `claims ${have} from pictures too blurred to read`); }
  let page; for (let k = 3; k < 6 && !page?.bytes; k++) page = show(k, 1.3);
  assert.deepEqual(page.bytes, data); assert.ok(page.cells.every((c) => c === 1));
});
const camera = async () => { let reply; const post = { postMessage: (m) => { reply = m; } }; globalThis.self = post; await import(`../src/pages.js?${Math.random()}`); return (g, fresh) => { globalThis.self = post; const data = new Uint8ClampedArray(g.data.length * 4); g.data.forEach((v, i) => data.fill(v, i * 4, i * 4 + 4)); post.onmessage({ data: { id: 1, image: { ...g, data }, fresh } }); assert.ok(!reply.error, reply.error); return reply.pages; }; };
test('another page with the same tag is told apart, and a finished one is known again', async () => {
  const l = layout('easy'), look = await camera(), [a, b] = [21, 22].map((s) => Uint8Array.from({ length: l.bytes }, rngByte(s))), [ga, gb] = [a, b].map((d) => makePage(l, d, 5));
  const shot = (g, blur, seed) => picture(l, g, { w: 480, h: 640, blur, shift: 0, seed }); let page;
  [page] = look(shot(ga, 1.7, 1), true); assert.ok(!page.bytes && page.have > 0.1); // not enough of the first page, then the second is put down
  for (let k = 0; k < 4 && !page.bytes; k++) [page] = look(shot(gb, 1, 2 + k)); assert.deepEqual(page.bytes, b);
  for (let k = 0; k < 4; k++) { [page] = look(shot(ga, 1, 9 + k)); if (page.bytes) break; } assert.deepEqual(page.bytes, a);
  assert.deepEqual(look(shot(gb, 1.4, 20))[0].bytes, b); // even from a picture too blurred to read by itself
});
test('a page read in halves, the second half softer', async () => {
  const l = layout('easy'), look = await camera(), data = Uint8Array.from({ length: l.bytes }, rngByte(41)), grid = makePage(l, data, 7), half = (top, blur, k) => picture(l, grid, { w: 640, h: 400, m: 2.3, blur, shift: 3 * Math.sin(k), drop: (top ? 0.25 : -0.25) * 2.3 * l.H, seed: k }); let page;
  for (let k = 0; k < 9; k++) assert.ok(!look(half(true, 0.8, k), !k)[0]?.bytes);
  for (let k = 9; k < 13 && !page?.bytes; k++) [page] = look(half(false, 1.2, k)); assert.deepEqual(page?.bytes, data);
});
test('a sheet is followed while the camera moves in, and after that the next one is found', async () => {
  const l = layout('easy'), look = await camera(), [a, b] = [9, 10].map((tag) => makePage(l, Uint8Array.from({ length: l.bytes }, rngByte(tag)), tag));
  for (let m = 5.6, k = 0; m < 8.2; m *= 1.04, k++) assert.equal(look(picture(l, a, { w: 1000, h: 1000, m, blur: 1, shift: 0, seed: k }), !k)[0]?.tag, 9, `${m} pixels per square`);
  assert.equal(look(picture(l, b, { w: 480, h: 640, blur: 0.8, shift: 0, seed: 2 }))[0]?.tag, 10);
});
test('part of a page is found among blobs that also join up wrongly', async () => {
  const l = layout('easy'), look = await camera(), grid = makePage(l, Uint8Array.from({ length: l.bytes }, rngByte(41)), 7); let found = 0;
  for (let k = 0; k < 16; k++) if (look(picture(l, grid, { w: 640, h: 640, m: 2.3, blur: 1.2, shift: 12 * Math.sin(k), drop: -0.25 * 2.3 * l.H, seed: k }), true)[0]?.tag === 7) found++;
  assert.ok(found >= 14, `${found} of 16`);
});
test('merging pictures loses little of what they told', () => {
  const l = layout('easy'), grid = makePage(l, Uint8Array.from({ length: l.bytes }, rngByte(12)), 5), rd = reader('easy'), D = detector('easy'); let pos;
  const pics = [0, 1, 2, 3].map((k) => { const im = picture(l, grid, { w: 480, h: 640, blur: 1.5, shift: k, seed: k + 40 }); pos = rd.follow(im, pos); return D.picture(rd.measure(im, pos)); });
  const tells = (pics) => evidence(l, D.detect(pics).dark), all = D.detect(pics), two = D.merge({ pics, use: all.use, blur: all.blur }, 2).pics; assert.equal(two.length, 2); assert.equal(two[0].n + two[1].n, 4);
  assert.ok(tells(two) > 0.95 * tells(pics) && tells(two) > 1.05 * tells(pics.slice(0, 1)), `${tells(two)} ${tells(pics)}`);
});
test('a page that moves by exactly one marker is not taken for one that has stayed', async () => {
  const l = layout('easy'), look = await camera(), data = Uint8Array.from({ length: l.bytes }, rngByte(43)), grid = makePage(l, data, 3), at = (shift, blur, seed) => picture(l, grid, { w: 640, h: 760, m: 2.3, blur, shift, seed });
  assert.ok(!look(at(0, 2.2, 1), true)[0].bytes); assert.deepEqual(look(at(48.2 * 2.3, 0.9, 2))[0].bytes, data);
});
test('of several parts on a sheet, the one that shows most is read first', async () => {
  const l = layout('tiny'), look = await camera(), m = 2.6, gap = 11, w = 1440, h = 2060, data = new Uint8Array(w * h).fill(210), want = [31, 32].map((s) => Uint8Array.from({ length: l.bytes }, rngByte(s))), grids = want.map((d, i) => makePage(l, d, 60 + i));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = Math.floor((y - 60) / m), u = Math.floor(x / m), k = u < 100 ? 0 : 1, c = k ? u - 100 - gap : u + l.W - 100; if (v >= 0 && v < l.H && c >= 0 && c < l.W && grids[k][v * l.W + c]) data[y * w + x] = 45; }
  const [first, next] = look({ width: w, height: h, data }, true); assert.equal(first.tag, 61); assert.deepEqual(first.bytes, want[1]); assert.ok(next.tag === 60 && !next.bytes && next.have < 0.6); // then the sliver, as far as it goes
});
test('pictures too poor by themselves are read together, the same with and without WebAssembly', () => {
  const l = layout('easy'), data = Uint8Array.from({ length: l.bytes }, rngByte(12)), grid = makePage(l, data, 5), rd = reader('easy'), D = detector('easy'), P = build(l, true); let pos;
  const pics = [0, 1, 2, 3].map((k) => { const im = picture(l, grid, { w: 480, h: 640, blur: 1.5, shift: k, seed: k + 40 }); pos = rd.follow(im, pos); return D.picture(rd.measure(im, pos)); });
  const read = (pics) => { const page = { got: [] }; readBlocks(l, D.detect(pics).dark, page); return joined(l, page.got); };
  const alone = evidence(l, D.detect(pics.slice(0, 1)).dark), all = evidence(l, D.detect(pics).dark); assert.ok(alone < 1 && all > alone * 1.08, `${alone} ${all}`); assert.deepEqual(read(pics), data);
  const a = D.detect(pics.slice(0, 2), {}, 3).dark, b = P.detect(pics.slice(0, 2), {}, 3).dark; assert.ok(a.every((v, i) => Math.abs(v - b[i]) < 0.05));
});
test('a block that has been read is kept', () => {
  const l = layout('dense'), data = Uint8Array.from({ length: l.bytes }, rngByte(3)), grid = makePage(l, data, 1), page = { got: [] };
  const only = (f) => { const d = new Float32Array(grid.length); l.spots.forEach((s, j) => { if (f(j % l.blocks)) d[s] = grid[s] ? 4 : -4; }); return d; };
  readBlocks(l, only((b) => b < 2), page); assert.equal(page.got.filter(Boolean).length, 2); assert.equal(joined(l, page.got), null);
  readBlocks(l, only((b) => b >= 2), page); assert.deepEqual(joined(l, page.got), data);
});
const rngByte = (s) => { const r = rng(s); return () => r() * 256; };
// ---------- hidden in a photo ----------
const scene = (l) => Uint8Array.from({ length: l.W * l.H * FINE * FINE }, (_, i) => { const x = (i % (l.W * FINE)) / l.W / FINE, y = Math.floor(i / l.W / FINE) / l.H / FINE; return y < 0.4 ? 190 + 40 * x : Math.hypot(x - 0.6, y - 0.7) < 0.15 ? 20 : 110 + 60 * Math.sin(40 * x + 90 * y * y); }); // sky, a dark rock, waves
function photograph(l, bits, dots, { m = 3, wide } = {}) { // the printed photo seen by a camera, slightly in perspective; m: pixels per square
  const W = Math.ceil(((wide ? l.H : l.W) + 60) * m), H = Math.ceil(((wide ? l.W : l.H) + 60) * m), data = new Uint8Array(W * H), st = (bits.w + 7) >> 3;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { let s = 0; for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) {
    const X = x + i / 4, Y = y + j / 4, w = 1 - 0.00012 * X, u = ((X / m / w) * 0.98 - 18) * l.px, v = ((Y / m / w) * 0.98 - 18) * l.px;
    const on = u >= 0 && v >= 0 && u < bits.w && v < bits.h ? bits.data[(v | 0) * st + ((u | 0) >> 3)] & (128 >> (u & 7)) : dots && [[-5, -5], [-5, bits.h / l.px + 5], [bits.w / l.px + 5, -5], [bits.w / l.px + 5, bits.h / l.px + 5]].some(([a, b]) => Math.hypot(a * l.px - u, b * l.px - v) < 2.5 * l.px); s += on ? 40 : 215; } data[y * W + x] = s / 16; }
  return { width: W, height: H, data };
}
test('a page hidden in a photo is found and read, upright and sideways, and keeps the photo’s tone', () => {
  for (const [name, wide] of [['photo-easy-tall', false], ['photo-balanced-slim', true], ['photo-dense-square', false]]) {
    const l = layout(name), data = Uint8Array.from({ length: l.bytes }, rngByte(l.seed)), grid = makePage(l, data, 200), pic = scene(l), grey = hide(l, grid, pic), bits = halftone(l, grey, wide);
    const tone = (g) => { let s = 0; for (const v of g) s += v; return s / g.length; }, plain = hide(l, grid, pic, 0); assert.ok(Math.abs(tone(grey) - 128) < 40 && Math.abs(tone(plain) - tone(grey)) < 8);
    const im = photograph(l, bits, true, { wide, m: 3.4 }), hit = findPhoto(im, candidates(im)); assert.equal(hit?.name, name); assert.ok(hit.fit > 0.5);
    const dark = new Float32Array(l.W * l.H), { tag } = reader(name).addEvidence(im, hit.pos, dark); assert.equal(tag, 200); assert.deepEqual(readPage(l, dark), data);
    assert.equal(find(im, candidates(im), ['easy', 'balanced', 'dense', 'tiny']), null);
  }
});
test('a picture without a hidden page is not mistaken for one', () => {
  const l = layout('photo-easy-tall'), bits = halftone(l, hide(l, new Uint8Array(l.W * l.H), scene(l), 0)), im = photograph(l, bits, true); assert.equal(findPhoto(im, candidates(im)), null);
});
test('a photo is read from printers that lay down too much toner or too little, and is the same at 300 dpi', () => {
  const l = layout('photo-balanced-square'), data = Uint8Array.from({ length: l.bytes }, rngByte(8)), bits = halftone(l, hide(l, makePage(l, data, 77), scene(l))), st = (bits.w + 7) >> 3, on = (x, y) => (x >= 0 && y >= 0 && x < bits.w && y < bits.h && bits.data[y * st + (x >> 3)] & (128 >> (x & 7)) ? 1 : 0);
  for (let i = 0; i < 20000; i++) { const x = (i * 7919) % bits.w, y = (i * 104729) % bits.h; assert.equal(on(x, y), on(x & ~1, y & ~1)); }
  for (const least of [1, 4]) { // black when any, or only when all, of a dot and its neighbours to the right, below and across are
    const d = new Uint8Array(bits.data.length); for (let y = 0; y < bits.h; y++) for (let x = 0; x < bits.w; x++) if (on(x, y) + on(x + 1, y) + on(x, y + 1) + on(x + 1, y + 1) >= least) d[y * st + (x >> 3)] |= 128 >> (x & 7);
    const im = photograph(l, { ...bits, data: d }, true, { m: 3.4 }), hit = findPhoto(im, candidates(im)); assert.equal(hit?.name, l.name); const dark = new Float32Array(l.W * l.H); reader(l.name).addEvidence(im, hit.pos, dark); assert.deepEqual(readPage(l, dark), data);
  }
});
test('the decoder printed for photos reads damaged ones', () => {
  for (const name of ['photo-easy-slim', 'photo-balanced-square', 'photo-dense-square']) {
  const l = layout(name), text = photoReference(l.copies), readSheet = new Function(`${text}; return readSheet;`)(), data = Uint8Array.from({ length: l.bytes - 9 }, rngByte(12)), grid = makePage(l, data, 3), r = rng(5);
  const g = Array.from(grid, (v, i) => (Math.floor(i / l.W) < l.H * 0.2 ? 0 : (v ? 1 : -1) * (r() < 0.02 ? -1 : 1) * 3 + 2)); assert.deepEqual(Uint8Array.from(readSheet(g, l.W, l.H, l.blocks)), data);
  assert.equal(text.match(/0\.4\b/g).length, 1); assert.ok(text.includes('% 48 > 13')); assert.ok(text.split('\n').length * 10 < 620); // fits under the heading of its page
  }
});
const PRINTED = ['photo-easy-tall 1970 1813383534', 'photo-easy-slim 1756 1686485404', 'photo-easy-square 1484 2113183348', 'photo-balanced-tall 2956 3485253714', 'photo-balanced-slim 2635 3341741244', 'photo-balanced-square 2227 1476458736', 'photo-dense-tall 5914 2924972728', 'photo-dense-slim 5272 2495989788', 'photo-dense-square 4456 3949412718'];
test('the photo layouts stay as printed', () => { // changing any of these makes existing sheets unreadable
  assert.deepEqual(Object.keys(PHOTOS).map((n) => { const l = layout(n); let h = 0; for (const v of makePage(l, Uint8Array.from({ length: l.bytes }, rngByte(1)), 5)) h = (Math.imul(h, 31) + v) >>> 0; return `${n} ${l.bytes} ${h}`; }), PRINTED);
});
