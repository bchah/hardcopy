// Full-page format. One grid of squares covers the page. A marker sits every 48 squares; around each
// marker is a pattern unique to that spot, so any part of a page in view says where it belongs. The data is spread
// over the whole page at random, so losing one area costs a little of everything instead of all of something.
import { crc32 } from './core.js';
export { rng } from './ldpc.js';
import { rng, makeCode, encode, decodeAll } from './ldpc.js';

export const T = 48, MARK = 13; // squares between markers, and the width of a marker with its patterns
// Everything here is printed on people's sheets: changing any number makes existing sheets unreadable
export const LAYOUTS = { easy: { cols: 5, rows: 7, mm: 0.7, blocks: 3, seed: 505 }, balanced: { cols: 7, rows: 9, mm: 0.54, blocks: 5, seed: 101 }, dense: { cols: 9, rows: 12, mm: 0.423, blocks: 9, seed: 404 },
  tiny: { cols: 11, rows: 15, mm: 0.34, blocks: 14, seed: 606 } };
// Data hidden in a printed photo. The squares come in pairs, one darker and one lighter than the photo is there, so that
// every pair keeps the photo's own tone. Which of the two is darker is the bit. px: width of a square at 600 dpi.
// The less a sheet holds, the more pairs say the same thing (copies), all over the photo, and the fainter each can be.
export const PHOTOS = Object.fromEntries([['easy', 3, 2], ['balanced', 2, 3], ['dense', 1, 6]]
  .flatMap(([level, copies, blocks], i) => [['tall', 9, 12], ['slim', 8, 12], ['square', 9, 9]].map(([shape, cols, rows], j) => [`photo-${level}-${shape}`, { photo: true, level, shape, px: 10, cols, rows, mm: 254 / 600, copies, blocks, seed: 707 + 10 * i + j }])));
export const DOT = 5; // a round dot, 5 squares wide, sits this far out from each corner of the photo, both ways
// The other square of a pair: blocks of 2 x 2 squares hold two pairs, side by side in one block, on top of each other in the next
const upright = (x, y) => ((x >> 1) + (y >> 1)) & 1;
const mateOf = (W, i) => (upright(i % W, (i / W) | 0) ? (((i / W) | 0) ^ 1) * W + (i % W) : i ^ 1); // W is even
const RATE = 0.533, PHOTO_RATE = 0.4; // share of the squares carrying data; the rest repairs damage
const ring = (d) => { const o = []; for (let y = -d; y <= d; y++) for (let x = -d; x <= d; x++) if (Math.max(Math.abs(x), Math.abs(y)) === d) o.push([x, y]); return o; };
export const TAG_RING = ring(6), PLACE_RING = ring(5);
export const TAGS = (() => { const r = rng(55); return Array.from({ length: 256 }, () => Int8Array.from({ length: 48 }, () => (r() < 0.5 ? 1 : -1))); })();
const ready = new Map();
export function layout(name) {
  if (ready.has(name)) return ready.get(name);
  if (PHOTOS[name]) { const l = photoLayout(name); ready.set(name, l); return l; }
  const { cols, rows, mm, blocks, seed } = LAYOUTS[name], W = T * cols + MARK, H = T * rows + MARK, nodes = (cols + 1) * (rows + 1), place = [], reserved = new Uint8Array(W * H), spots = [];
  let r = rng(seed);
  // marker: rings by distance from its centre. 0-2 dark, 3-4 light, 5 place pattern, 6 page tag. Out of focus, data
  // blurs to even grey while the solid middle and its light moat still stand out.
  for (let i = 0; i < nodes; i++) {
    const p = new Int8Array(121); for (let y = -5; y <= 5; y++) for (let x = -5; x <= 5; x++) { const d = Math.max(Math.abs(x), Math.abs(y)); p[(y + 5) * 11 + x + 5] = d === 5 ? (r() < 0.5 ? 1 : -1) : d > 2 ? -1 : 1; }
    place.push(p);
  }
  const nodeAt = (i) => [6 + T * (i % (cols + 1)), 6 + T * Math.floor(i / (cols + 1))];
  for (let i = 0; i < nodes; i++) { const [x, y] = nodeAt(i); for (let b = -6; b <= 6; b++) for (let a = -6; a <= 6; a++) reserved[(y + b) * W + x + a] = 1; }
  for (let i = 0; i < W * H; i++) if (!reserved[i]) spots.push(i);
  r = rng(202); for (let i = spots.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [spots[i], spots[j]] = [spots[j], spots[i]]; }
  const N = Math.floor(spots.length / blocks / 8) * 8, K = Math.round((N * RATE) / 8) * 8;
  r = rng(303); const flip = Uint8Array.from({ length: N * blocks }, () => (r() < 0.5 ? 1 : 0));
  let code; const l = { name, cols, rows, mm, blocks, W, H, nodes, place, reserved, spots, nodeAt, N, K, flip, copies: 1, bytes: blocks * (K / 8 - 4) - 2, code: () => (code ??= makeCode(N, K)) };
  ready.set(name, l); return l;
}

function photoLayout(name) {
  const { cols, rows, blocks, copies, seed } = PHOTOS[name], W = T * cols + 14, H = T * rows + 14, C1 = cols + 1, nodes = C1 * (rows + 1), place = [], reserved = new Uint8Array(W * H).fill(1), spots = [], tags = [];
  const mate = new Int32Array(W * H); for (let i = 0; i < W * H; i++) mate[i] = mateOf(W, i);
  // Every 48 squares is a marker of 14 x 14 squares, which looks like the rest: the middle 10 x 10 are a pattern unique
  // to that spot, the edge is the page tag. place: 11 x 11 as on other pages, the first row and column are 0, unknown.
  let r = rng(seed); const nodeAt = (i) => [6 + T * (i % C1), 6 + T * Math.floor(i / C1)];
  for (let n = 0; n < nodes; n++) { const p = new Int8Array(121); for (let y = 2; y < 12; y++) for (let x = 2; x < 12; x++) { const m = mateOf(W, y * W + x), a = m % W, b = (m / W) | 0; if (m > y * W + x) { const v = r() < 0.5 ? 1 : -1; p[(y - 1) * 11 + x - 1] = v; p[(b - 1) * 11 + a - 1] = -v; } } place.push(p); }
  for (let y = 0; y < 14; y++) for (let x = 0; x < 14; x++) if ((x < 2 || y < 2 || x > 11 || y > 11) && mateOf(W, y * W + x) > y * W + x) tags.push([x - 6, y - 6]);
  for (let y = 0, i = 0; y < H; y++) for (let x = 0; x < W; x++, i++) if (mate[i] > i && (x % T > 13 || y % T > 13)) { spots.push(i); reserved[i] = 0; }
  r = rng(202); for (let i = spots.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [spots[i], spots[j]] = [spots[j], spots[i]]; }
  const N = Math.floor(spots.length / blocks / copies / 8) * 8, K = Math.round((N * PHOTO_RATE) / 8) * 8;
  r = rng(303); const flip = Uint8Array.from({ length: N * blocks * copies }, () => (r() < 0.5 ? 1 : 0));
  let code; return { name, ...PHOTOS[name], W, H, nodes, place, reserved, spots, mate, tags, nodeAt, N, K, flip, bytes: blocks * (K / 8 - 4) - 2, code: () => (code ??= makeCode(N, K)) };
}

// data -> squares, 1 = dark
export function makePage(l, data, tag) {
  const { W, H, N, K, blocks: BLOCKS, copies, spots, flip, nodes: NODES, nodeAt, place: PLACE, bytes: PAGE_BYTES } = l;
  if (data.length > PAGE_BYTES) throw new Error('Too much for one page');
  const all = new Uint8Array(PAGE_BYTES + 2); all[0] = data.length >> 8; all[1] = data.length & 255; all.set(data, 2);
  const grid = new Uint8Array(W * H), per = K / 8 - 4;
  for (let b = 0; b < BLOCKS; b++) {
    const bytes = new Uint8Array(K / 8); bytes.set(all.subarray(b * per, (b + 1) * per)); new DataView(bytes.buffer).setUint32(per, crc32(bytes.subarray(0, per)));
    const w = encode(l.code(), Uint8Array.from({ length: K }, (_, i) => (bytes[i >> 3] >> (7 - (i & 7))) & 1));
    for (let i = 0; i < N * copies; i++) { const j = i * BLOCKS + b; grid[spots[j]] = w[i % N] ^ flip[j]; }
  }
  for (let i = 0; i < NODES; i++) {
    const [x, y] = nodeAt(i);
    for (let b = -5; b <= 5; b++) for (let a = -5; a <= 5; a++) grid[(y + b) * W + x + a] = PLACE[i][(b + 5) * 11 + a + 5] > 0 ? 1 : 0;
    (l.tags ?? TAG_RING).forEach(([a, b], k) => { grid[(y + b) * W + x + a] = TAGS[tag & 255][k] > 0 ? 1 : 0; });
  }
  if (l.mate) for (let i = 0; i < W * H; i++) if (l.mate[i] > i) grid[l.mate[i]] = 1 - grid[i];
  return grid;
}
// Photos: what both squares of a pair say, put together
export function pairUp(l, v) { const o = new Float32Array(v.length); for (let i = 0; i < v.length; i++) { const m = l.mate[i]; if (m > i) o[m] = -(o[i] = v[i] - v[m]); } return o; }
// Evidence per square -> for every bit of every block (bit i of block b at i * blocks + b), all its squares together; > 0: 0
export function gather({ N, blocks, copies, spots, flip }, dark) { const n = N * blocks, o = new Float32Array(n); for (let c = 0, j = 0; c < copies; c++) for (let i = 0; i < n; i++, j++) { const v = dark[spots[j]]; o[i] += flip[j] ? v : -v; } return o; }
// Back again: to both squares of every pair that holds the bit
function scatter({ N, blocks, copies, spots, flip, mate }, bits, o) { const n = N * blocks; for (let c = 0, j = 0; c < copies; c++) for (let i = 0; i < n; i++, j++) { const v = flip[j] ? bits[i] : -bits[i]; o[spots[j]] = v; if (mate) o[mate[spots[j]]] = -v; } return o; }
// What the copies of a bit say together, for each of their squares
export const agreed = (l, dark) => (l.copies > 1 ? scatter(l, gather(l, dark), new Float32Array(dark.length)) : dark);
// evidence per square (> 0 means dark) -> data, or null
export const readPage = (l, dark) => { const p = { got: [] }; readBlocks(l, dark, p); return joined(l, p.got); };
// The blocks a page is made of are decoded one by one, and those that work out are kept: got[b] = data of block b, and
// sure = 1 dark, -1 light for each of its squares. Returns what the code's checks say about the squares of the other
// blocks, beyond what each square said itself (> 0 dark).
export function readBlocks(l, dark, page, rounds = 100) {
  const { N, K, blocks: B } = l, per = K / 8 - 4, todo = []; for (let b = 0; b < B; b++) if (!page.got[b]) todo.push(b);
  const all = gather(l, dark), hints = new Float32Array(N * B); let sure = null;
  decodeAll(l.code(), todo.map((b) => Float32Array.from({ length: N }, (_, i) => all[i * B + b])), rounds, true).forEach(({ bits, hint }, k) => {
    const b = todo[k]; for (let i = 0; i < N; i++) hints[i * B + b] = Math.max(-20, Math.min(20, hint[i]));
    if (!bits) return; const bytes = new Uint8Array(K / 8); for (let i = 0; i < K; i++) bytes[i >> 3] |= bits[i] << (7 - (i & 7));
    if (crc32(bytes.subarray(0, per)) !== new DataView(bytes.buffer).getUint32(per)) return;
    page.got[b] = bytes.subarray(0, per); sure ??= new Int8Array(N * B); for (let i = 0; i < N; i++) sure[i * B + b] = bits[i] ? -1 : 1;
  });
  if (sure) { const o = scatter(l, sure, new Int8Array(dark.length)); page.sure ??= new Int8Array(dark.length); for (let i = 0; i < o.length; i++) if (o[i]) page.sure[i] = o[i]; }
  return scatter(l, hints, new Float32Array(dark.length));
}
export function joined({ blocks, bytes }, got) { // all blocks -> data, or null
  const all = new Uint8Array(bytes + 2); for (let b = 0; b < blocks; b++) { if (!got[b]) return null; all.set(got[b], b * got[b].length); }
  return all.slice(2, 2 + all[0] * 256 + all[1]);
}
// How much of what is needed has been seen, 1 = in theory just enough
export function evidence(l, dark) {
  let s = 0; const all = gather(l, dark); for (const v of all) s += told(v);
  return s / all.length / (l.K / l.N);
}
// The same, for each cell between four markers: 0 = nothing seen, 1 = enough. Row by row, cols x rows numbers.
export function cellProgress({ W, H, cols, rows, reserved, K, N, copies }, dark) {
  const sum = new Float32Array(cols * rows), n = new Float32Array(cols * rows);
  for (let y = 0, i = 0; y < H; y++) for (let x = 0, r = Math.min(rows - 1, (y / T) | 0) * cols; x < W; x++, i++) if (!reserved[i]) { const c = r + Math.min(cols - 1, (x / T) | 0); n[c]++; sum[c] += told(dark[i]); }
  return Array.from(sum, (s, c) => Math.min(1, s / n[c] / (K / N / copies)));
}
// How far to believe evidence: the factor that makes its certainty match how often the code's own checks hold.
// A check fails only when an odd number of its squares are wrong, so the failures show how good the squares really are.
// Uses the checks whose squares are clearest, as the others say little. Faint evidence tells nothing either way, and
// then the factor stays near 1. Returns 0 when too little of the page is in view.
const LEAN = 0.3; // how strongly to lean towards 1
export const SURE = 12.5; // evidence above this comes from blocks already decoded, whose checks hold anyway
export function trust(l, dark, most = 2000) {
  const B = l.blocks, all = gather(l, dark), { m, start, vars } = l.code(), clear = [], which = [], odd = [];
  for (let c = 0; c < m * B && which.length < 6 * most; c++) { // checks with every square seen
    const b = c % B, r = (c / B) | 0; let p = 1, s = 0;
    for (let e = start[r]; e < start[r + 1]; e++) { const v = all[vars[e] * B + b]; if (!v) { p = -1; break; } if (v < 0) s ^= 1; const a = v < 0 ? -v : v; if (a > SURE) { p = -1; break; } if (a < 12) p *= HALVES[(a * 64) | 0]; }
    if (p >= 0) { clear.push(p); which.push(c); odd.push(s); }
  }
  if (which.length < 300) return 0;
  const least = which.length > most ? Float64Array.from(clear).sort()[which.length - most] : 0, doubt = [], use = [], size = [];
  which.forEach((c, i) => { if (clear[i] < least) return; const b = c % B, r = (c / B) | 0; use.push(odd[i]); size.push(start[r + 1] - start[r]); for (let e = start[r]; e < start[r + 1]; e++) doubt.push(Math.abs(all[vars[e] * B + b]) / 2); });
  const like = (a) => { let sum = -LEAN * Math.log(a) ** 2, o = 0; for (let c = 0; c < use.length; c++) { let p = 1; for (let e = size[c]; e; e--) p *= Math.tanh(a * doubt[o++]); sum += Math.log(use[c] ? 1 - p : 1 + p); } return sum; };
  let best = -Infinity, a = 0;
  for (let t = 0.04; t < 5; t *= 1.8) { const s = like(t); if (s > best) { best = s; a = t; } else if (best > -Infinity && t > 1) break; }
  for (const f of [0.76, 1.32, 0.87, 1.15, 0.94, 1.07]) { const s = like(a * f); if (s > best) { best = s; a *= f; } }
  return a;
}
const HALVES = Float32Array.from({ length: 768 }, (_, i) => Math.tanh((i + 0.5) / 128)); // tanh(x / 2), 64 steps to 1
// How much evidence a tells about its square, 0 to 1
const TOLD = Float32Array.from({ length: 769 }, (_, i) => { const p = 1 / (1 + Math.exp(i / 64)); return 1 + p * Math.log2(p) + (1 - p) * Math.log2(1 - p); });
export const told = (a) => TOLD[Math.min(768, ((a < 0 ? -a : a) * 64 + 0.5) | 0)];
