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
// How much of what is needed has been seen, 1 = in theory just enough
export function evidence({ spots, K, N }, dark) {
  let s = 0; for (const i of spots) { const a = Math.abs(dark[i]); s += a > 12 ? 1 : 1 - binary(1 / (1 + Math.exp(a))); }
  return s / spots.length / (K / N);
}
const binary = (p) => (p <= 0 ? 0 : -(p * Math.log2(p) + (1 - p) * Math.log2(1 - p)));
