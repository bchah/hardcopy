// Hides a page in a photo, for black and white laser printers. The photo is printed as a halftone of its own making: pure
// black dots at 600 dpi, lined up with the squares of the page, so the printer has no greys left to turn into dots itself.
import { layout, PHOTOS } from './page.js';
export const FINE = 4; // photo pixels per square
// How much darker and lighter than the photo the two squares of a pair are, out of 255, where the photo is fairly busy.
// Where it is calm the eye sees every speck, so there it is down to half of that, and where it is busiest up to double.
// Fewer copies of every bit need more.
export const STRENGTH = { easy: 14, balanced: 19, dense: 25 };
const BUSY = 12, MARKER = 1.4, BRIGHT = 0.7; // how uneven "fairly busy" is; how much stronger markers are, as everything hangs on finding them; and how much is added in the lightest parts, where toner goes missing first and the eye minds least
// The darkest and lightest grey used. Many printers lay down too much toner, which closes the gaps in anything darker, or
// too little, and then the small dots of anything lighter do not show at all.
const DARKEST = 90, LIGHTEST = 200;

// How uneven the photo is around every square: of the four patches of 5 x 5 squares that have it in a corner, the
// calmest. So a clean sky stays clean right up to the roofs.
function unevenness(W, H, v) {
  const w = W + 1, S = new Float64Array(w * (H + 1)), Q = new Float64Array(w * (H + 1)), dev = new Float32Array(W * H), out = new Float32Array(W * H);
  for (let y = 0, i = 0, o = w + 1; y < H; y++, o++) for (let x = 0, s = 0, q = 0; x < W; x++, i++, o++) { s += v[i]; q += v[i] * v[i]; S[o] = S[o - w] + s; Q[o] = Q[o - w] + q; }
  const at = (M, x, y) => M[(y + 5) * w + x + 5] - M[y * w + x + 5] - M[(y + 5) * w + x] + M[y * w + x];
  for (let y = 0; y <= H - 5; y++) for (let x = 0; x <= W - 5; x++) dev[y * W + x] = Math.sqrt(Math.max(0, at(Q, x, y) / 25 - (at(S, x, y) / 25) ** 2));
  for (let y = 0, i = 0; y < H; y++) for (let x = 0; x < W; x++, i++) { const l = Math.max(0, x - 4), r = Math.min(W - 5, x), t = Math.max(0, y - 4) * W, b = Math.min(H - 5, y) * W; out[i] = Math.min(dev[t + l], dev[t + r], dev[b + l], dev[b + r]); }
  return out;
}
// grey: the photo, l.W * FINE by l.H * FINE, one byte per pixel. grid: from makePage(). Returns greys likewise
export function hide(l, grid, grey, strength = STRENGTH[l.level]) {
  const { W, H, mate, reserved } = l, w = W * FINE, mean = new Float32Array(W * H), shift = new Float32Array(W * H), out = new Uint8Array(grey.length), lo = DARKEST, k = (LIGHTEST - lo) / 255;
  for (let y = 0, i = 0; y < H * FINE; y++) for (let x = 0; x < w; x++, i++) mean[((y / FINE) | 0) * W + ((x / FINE) | 0)] += (lo + grey[i] * k) / FINE / FINE;
  const uneven = unevenness(W, H, mean);
  for (let i = 0; i < W * H; i++) { // where the photo itself already says it, leave it alone
    const j = mate[i], m = grid[i] ? -1 : 1, need = strength * Math.min(2, 0.5 + (uneven[i] + uneven[j]) / 4 / BUSY) * (reserved[i] ? MARKER : 1) * (1 + BRIGHT * Math.max(0, (mean[i] + mean[j]) / 2 - 140) / 60) - (m * (mean[i] - mean[j])) / 2; if (need > 0) shift[i] = m * need;
  }
  for (let y = 0, i = 0; y < H * FINE; y++) for (let x = 0; x < w; x++, i++) out[i] = Math.max(0, Math.min(255, lo + grey[i] * k + shift[((y / FINE) | 0) * W + ((x / FINE) | 0)]));
  return out;
}
// RGBA -> greys that use the whole range: a laser printer has little of it to spare
export function greys({ data }) {
  const g = new Uint8Array(data.length / 4), n = new Uint32Array(256); for (let i = 0, o = 0; i < g.length; i++, o += 4) n[(g[i] = (data[o] * 77 + data[o + 1] * 150 + data[o + 2] * 29) >> 8)]++;
  const at = (share) => { let s = 0, v = 0; for (; v < 255 && (s += n[v]) < share * g.length; v++); return v; }, a = Math.min(60, at(0.005)), b = Math.max(195, at(0.995));
  return g.map((v) => Math.max(0, Math.min(255, ((v - a) * 255) / (b - a))));
}
// The halftone. One dot pattern repeats within every square. px: its width in printer dots; u, v: from one dot to the next
const SCREENS = { 10: [4, 2] };
const CELL = 2; // dots are made of blocks this wide, so that a printer set to 300 dpi prints the very same ones
function screen(px) { // for every printer dot in a square, the grey (0-255) below which it is black
  const [u, v] = SCREENS[px], n = u * u + v * v, rank = [], t = new Float32Array(px * px);
  for (let y = 0; y < px; y += CELL) for (let x = 0; x < px; x += CELL) { const X = x + CELL / 2, Y = y + CELL / 2, a = (X * u + Y * v) / n, b = (Y * u - X * v) / n; rank.push([-Math.cos(2 * Math.PI * (a + 0.13)) - Math.cos(2 * Math.PI * (b + 0.07)) + 1e-4 * ((x * 7 + y * 13) % 11), x, y]); } // dots grow from their middle
  rank.sort((p, q) => q[0] - p[0]); rank.forEach(([, x, y], k) => { for (let j = 0; j < CELL; j++) for (let i = 0; i < CELL; i++) t[(y + j) * px + x + i] = 255 * (1 - (k + 0.5) / rank.length); }); return t;
}
// greys from hide() -> { w, h, data }: one bit per printer dot, rows padded to bytes, 1 = black.
// turned: lay the page on its left side, for wide photos
export function halftone(l, grey, turned) {
  const { W, H, px } = l, w = W * px, h = H * px, [ow, oh] = turned ? [h, w] : [w, h], stride = (ow + 7) >> 3, data = new Uint8Array(stride * oh), t = screen(px), f = FINE / px;
  for (let y = 0; y < h; y++) { const r = (((y - (y % CELL) + CELL / 2) * f) | 0) * W * FINE, s = (y % px) * px; for (let x = 0; x < w; x++) if (grey[r + (((x - (x % CELL) + CELL / 2) * f) | 0)] < t[s + (x % px)]) { const a = turned ? y : x, b = turned ? w - 1 - x : y; data[b * stride + (a >> 3)] |= 128 >> (a & 7); } }
  return { w: ow, h: oh, data };
}
// The same quarter turns for greys, w wide: from a wide photo to the page, and back
export function stand(g, w) { const h = g.length / w, o = new Uint8Array(g.length); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) o[x * h + h - 1 - y] = g[y * w + x]; return o; }
export function lay(g, w) { const h = g.length / w, o = new Uint8Array(g.length); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) o[(w - 1 - x) * h + y] = g[y * w + x]; return o; }
// The layout of a level whose shape loses least of the photo, and whether it is printed sideways
export function shapeFor(level, width, height) {
  let best = null; for (const [name, p] of Object.entries(PHOTOS)) if (p.level === level) { const l = layout(name), r = Math.max(width, height) / Math.min(width, height) / (l.H / l.W), kept = Math.min(r, 1 / r); if (!best || kept > best.kept) best = { name, kept, turned: width > height }; }
  return best;
}
