// Full-page format. One grid of squares covers the page. A marker sits every 48 squares; around each
// marker is a pattern unique to that spot, so any part of a page in view says where it belongs. The data is spread
// over the whole page at random, so losing one area costs a little of everything instead of all of something.
import { crc32 } from './core.js';
export { rng } from './ldpc.js';
import { rng, makeCode, encode, decode } from './ldpc.js';

export const T = 48, MARK = 13; // squares between markers, and the width of a marker with its patterns
// Everything here is printed on people's sheets: changing any number makes existing sheets unreadable
export const LAYOUTS = { easy: { cols: 5, rows: 7, mm: 0.7, blocks: 3, seed: 505 }, balanced: { cols: 7, rows: 9, mm: 0.54, blocks: 5, seed: 101 }, dense: { cols: 9, rows: 12, mm: 0.423, blocks: 9, seed: 404 },
  tiny: { cols: 11, rows: 15, mm: 0.34, blocks: 14, seed: 606 } };
const RATE = 0.533; // share of the squares carrying data; the rest repairs damage
const ring = (d) => { const o = []; for (let y = -d; y <= d; y++) for (let x = -d; x <= d; x++) if (Math.max(Math.abs(x), Math.abs(y)) === d) o.push([x, y]); return o; };
export const TAG_RING = ring(6), PLACE_RING = ring(5);
export const TAGS = (() => { const r = rng(55); return Array.from({ length: 256 }, () => Int8Array.from({ length: 48 }, () => (r() < 0.5 ? 1 : -1))); })();
const ready = new Map();
export function layout(name) {
  if (ready.has(name)) return ready.get(name);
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
  let code; const l = { name, cols, rows, mm, blocks, W, H, nodes, place, reserved, spots, nodeAt, N, K, flip, bytes: blocks * (K / 8 - 4) - 2, code: () => (code ??= makeCode(N, K)) };
  ready.set(name, l); return l;
}

// data -> squares, 1 = dark
export function makePage(l, data, tag) {
  const { W, H, N, K, blocks: BLOCKS, spots, flip, nodes: NODES, nodeAt, place: PLACE, bytes: PAGE_BYTES } = l;
  if (data.length > PAGE_BYTES) throw new Error('Too much for one page');
  const all = new Uint8Array(PAGE_BYTES + 2); all[0] = data.length >> 8; all[1] = data.length & 255; all.set(data, 2);
  const grid = new Uint8Array(W * H), per = K / 8 - 4;
  for (let b = 0; b < BLOCKS; b++) {
    const bytes = new Uint8Array(K / 8); bytes.set(all.subarray(b * per, (b + 1) * per)); new DataView(bytes.buffer).setUint32(per, crc32(bytes.subarray(0, per)));
    const w = encode(l.code(), Uint8Array.from({ length: K }, (_, i) => (bytes[i >> 3] >> (7 - (i & 7))) & 1));
    for (let i = 0; i < N; i++) { const j = i * BLOCKS + b; grid[spots[j]] = w[i] ^ flip[j]; }
  }
  for (let i = 0; i < NODES; i++) {
    const [x, y] = nodeAt(i);
    for (let b = -5; b <= 5; b++) for (let a = -5; a <= 5; a++) grid[(y + b) * W + x + a] = PLACE[i][(b + 5) * 11 + a + 5] > 0 ? 1 : 0;
    TAG_RING.forEach(([a, b], k) => { grid[(y + b) * W + x + a] = TAGS[tag & 255][k] > 0 ? 1 : 0; });
  }
  return grid;
}
// evidence per square (> 0 means dark) -> data, or null
export function readPage(l, dark) {
  const { N, K, blocks: BLOCKS, spots, flip, bytes: PAGE_BYTES } = l;
  const per = K / 8 - 4, all = new Uint8Array(PAGE_BYTES + 2), llr = new Float32Array(N);
  for (let b = 0; b < BLOCKS; b++) {
    for (let i = 0; i < N; i++) { const j = i * BLOCKS + b, v = dark[spots[j]]; llr[i] = flip[j] ? v : -v; }
    const w = decode(l.code(), llr); if (!w) return null;
    const bytes = new Uint8Array(K / 8); for (let i = 0; i < K; i++) bytes[i >> 3] |= w[i] << (7 - (i & 7));
    if (crc32(bytes.subarray(0, per)) !== new DataView(bytes.buffer).getUint32(per)) return null;
    all.set(bytes.subarray(0, per), b * per);
  }
  return all.slice(2, 2 + all[0] * 256 + all[1]);
}
// What a few rounds of the code's checks say about each square, beyond what the square said itself (> 0 dark)
export function hints(l, dark) {
  const { N, blocks: BLOCKS, spots, flip } = l, out = new Float32Array(dark.length), llr = new Float32Array(N), hint = new Float32Array(N);
  for (let b = 0; b < BLOCKS; b++) {
    for (let i = 0; i < N; i++) { const j = i * BLOCKS + b, v = dark[spots[j]]; llr[i] = flip[j] ? v : -v; }
    decode(l.code(), llr, 10, hint);
    for (let i = 0; i < N; i++) { const j = i * BLOCKS + b, v = Math.max(-20, Math.min(20, hint[i])); out[spots[j]] = flip[j] ? v : -v; }
  }
  return out;
}
// How much of what is needed has been seen, 1 = in theory just enough
export function evidence({ spots, K, N }, dark) {
  let s = 0; for (const i of spots) { const a = Math.abs(dark[i]); s += a > 12 ? 1 : 1 - binary(1 / (1 + Math.exp(a))); }
  return s / spots.length / (K / N);
}
// The same, for each cell between four markers: 0 = nothing seen, 1 = enough. Row by row, cols x rows numbers.
export function cellProgress({ W, cols, rows, reserved, K, N }, dark) {
  const sum = new Float32Array(cols * rows), n = new Float32Array(cols * rows);
  for (let i = 0; i < dark.length; i++) {
    if (reserved[i]) continue; const x = i % W, c = Math.min(rows - 1, (((i - x) / W) / T) | 0) * cols + Math.min(cols - 1, (x / T) | 0), a = Math.abs(dark[i]);
    n[c]++; sum[c] += a > 12 ? 1 : 1 - binary(1 / (1 + Math.exp(a)));
  }
  return Array.from(sum, (s, c) => Math.min(1, s / n[c] / (K / N)));
}
// How far to believe evidence: the factor that makes its certainty match how often the code's own checks hold.
// A check fails only when an odd number of its squares are wrong, so the failures show how good the squares really are.
export function trust(l, dark, most = 3000) {
  const { blocks: B, spots, flip } = l, { m, start, vars } = l.code(), doubt = [], odd = [], size = [];
  for (let c = 0; c < m * B && odd.length < most; c++) { // checks with every square seen
    const b = c % B, r = (c / B) | 0, at = doubt.length; let s = 0;
    for (let e = start[r]; e < start[r + 1]; e++) { const j = vars[e] * B + b, v = dark[spots[j]]; if (!v) { s = -1; break; } if (v > 0 === !flip[j]) s ^= 1; doubt.push(Math.abs(v) / 2); }
    if (s < 0) doubt.length = at; else { odd.push(s); size.push(doubt.length - at); }
  }
  if (odd.length < 300) return 0; // too little of the page in view to tell
  const like = (a) => { let sum = 0, o = 0; for (let c = 0; c < odd.length; c++) { let p = 1; for (let e = size[c]; e; e--) p *= Math.tanh(a * doubt[o++]); sum += Math.log(odd[c] ? 1 - p : 1 + p); } return sum; };
  let best = -Infinity, a = 0;
  for (let t = 0.03; t < 5; t *= 1.5) { const s = like(t); if (s > best) { best = s; a = t; } }
  for (const f of [0.85, 1.18, 0.92, 1.08]) { const s = like(a * f); if (s > best) { best = s; a *= f; } }
  return a;
}
const binary = (p) => (p <= 0 ? 0 : -(p * Math.log2(p) + (1 - p) * Math.log2(1 - p)));
