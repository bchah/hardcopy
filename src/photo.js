// Hides a page in a photo, for black and white laser printers. The photo is printed as a halftone of its own making: pure
// black dots at 600 dpi, lined up with the squares of the page, so the printer has no greys left to turn into dots itself.
import { layout, PHOTOS } from './page.js';
export const FINE = 4; // photo pixels per square
// How much darker and lighter than the photo the two squares of a pair are at least, out of 255. Small squares need more
export const STRENGTH = { easy: 16, balanced: 22, dense: 28 };
const LIFT = 50; // the darkest grey used: toner spreads, and closes the gaps in anything darker

// grey: the photo, l.W * FINE by l.H * FINE, one byte per pixel. grid: from makePage(). Returns greys likewise
export function hide(l, grid, grey, strength = STRENGTH[l.level]) {
  const { W, H, mate } = l, w = W * FINE, mean = new Float32Array(W * H), shift = new Float32Array(W * H), out = new Uint8Array(grey.length), lo = strength + LIFT, k = (252 - strength - lo) / 255;
  for (let y = 0, i = 0; y < H * FINE; y++) for (let x = 0; x < w; x++, i++) mean[((y / FINE) | 0) * W + ((x / FINE) | 0)] += (lo + grey[i] * k) / FINE / FINE;
  for (let i = 0; i < W * H; i++) { const j = mate[i], m = grid[i] ? -1 : 1, need = strength - (m * (mean[i] - mean[j])) / 2; if (need > 0) shift[i] = m * need; } // where the photo itself already says it, leave it alone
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
const SCREENS = { 16: [4, 4], 12: [6, 0], 10: [4, 2] };
function screen(px) { // for every printer dot in a square, the grey (0-255) below which it is black
  const [u, v] = SCREENS[px], n = u * u + v * v, rank = []; 
  for (let y = 0; y < px; y++) for (let x = 0; x < px; x++) { const X = x + 0.5, Y = y + 0.5, a = (X * u + Y * v) / n, b = (Y * u - X * v) / n; rank.push([-Math.cos(2 * Math.PI * a) - Math.cos(2 * Math.PI * b) + 1e-4 * ((x * 7 + y * 13) % 11), y * px + x]); } // dots grow from their middle
  rank.sort((p, q) => q[0] - p[0]); const t = new Float32Array(px * px); rank.forEach(([, i], k) => { t[i] = 255 * (1 - (k + 0.5) / rank.length); }); return t;
}
// greys from hide() -> { w, h, data }: one bit per printer dot, rows padded to bytes, 1 = black.
// turned: lay the page on its left side, for wide photos
export function halftone(l, grey, turned) {
  const { W, H, px } = l, w = W * px, h = H * px, [ow, oh] = turned ? [h, w] : [w, h], stride = (ow + 7) >> 3, data = new Uint8Array(stride * oh), t = screen(px), f = FINE / px;
  for (let y = 0; y < h; y++) { const r = ((y * f) | 0) * W * FINE, s = (y % px) * px; for (let x = 0; x < w; x++) if (grey[r + ((x * f) | 0)] < t[s + (x % px)]) { const a = turned ? y : x, b = turned ? w - 1 - x : y; data[b * stride + (a >> 3)] |= 128 >> (a & 7); } }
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
