// Second chance for codes the normal reader misses, mostly on tilted, curled or slightly blurred pages.
// One readable code shows how the page lies in the picture, which tells us where its neighbours must be. Each
// neighbour is then lined up using the fixed patterns every QR code has, flattened, sharpened, and redrawn cleanly.
import { codeSize, oldCodeSize, PAPERS } from './sheets.js';

const PAD = 4; // extra modules sampled around a code

// ---------- geometry ----------
function solve(A, b) { // Gaussian elimination, in place
  const n = b.length;
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    if (Math.abs(A[p][c]) < 1e-12) return null;
    [A[c], A[p]] = [A[p], A[c]]; [b[c], b[p]] = [b[p], b[c]];
    for (let r = c + 1; r < n; r++) {
      const f = A[r][c] / A[c][c];
      if (!f) continue;
      for (let k = c; k < n; k++) A[r][k] -= f * A[c][k];
      b[r] -= f * b[c];
    }
  }
  for (let c = n - 1; c >= 0; c--) {
    for (let k = c + 1; k < n; k++) b[c] -= A[c][k] * b[k];
    b[c] /= A[c][c];
  }
  return b;
}
// Perspective map from plane points to picture points (least squares when there are more than four)
function homography(from, to) {
  const A = Array.from({ length: 8 }, () => new Float64Array(8)), b = new Float64Array(8);
  const add = (row, v) => { for (let i = 0; i < 8; i++) { b[i] += row[i] * v; for (let j = 0; j < 8; j++) A[i][j] += row[i] * row[j]; } };
  // Centre and scale the picture side to keep the sums well behaved
  let cx = 0, cy = 0; for (const [x, y] of to) { cx += x / to.length; cy += y / to.length; }
  let s = 0; for (const [x, y] of to) s += Math.hypot(x - cx, y - cy) / to.length;
  if (!(s > 0)) return null;
  from.forEach(([u, v], i) => {
    const x = (to[i][0] - cx) / s, y = (to[i][1] - cy) / s;
    add([u, v, 1, 0, 0, 0, -u * x, -v * x], x); add([0, 0, 0, u, v, 1, -u * y, -v * y], y);
  });
  const h = solve(A, b);
  return h && ((u, v) => { const w = h[6] * u + h[7] * v + 1; return [((h[0] * u + h[1] * v + h[2]) / w) * s + cx, ((h[3] * u + h[4] * v + h[5]) / w) * s + cy]; });
}
const SQUARE = [[0, 0], [1, 0], [1, 1], [0, 1]];

// ---------- fixed patterns of a QR code: 1 dark, -1 light, 0 unknown ----------
const cache = new Map();
function patterns(n) {
  if (cache.has(n)) return cache.get(n);
  const v = (n - 17) / 4, t = new Int8Array(n * n), marks = [];
  const put = (x, y, d) => { if (x >= 0 && y >= 0 && x < n && y < n) t[y * n + x] = d ? 1 : -1; };
  for (let i = 8; i < n - 8; i++) { put(i, 6, i % 2 === 0); put(6, i, i % 2 === 0); }
  if (v > 1) {
    const num = Math.floor(v / 7) + 2, step = v === 32 ? 26 : Math.ceil((v * 4 + 4) / (num * 2 - 2)) * 2, at = [6];
    for (let p = n - 7; at.length < num; p -= step) at.splice(1, 0, p);
    for (const y of at) for (const x of at) {
      if ((x === 6 && y === 6) || (x === 6 && y === n - 7) || (x === n - 7 && y === 6)) continue;
      for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) put(x + i, y + j, Math.max(Math.abs(i), Math.abs(j)) !== 1);
      marks.push([x, y, 2]);
    }
  }
  for (const [x, y] of [[3, 3], [n - 4, 3], [3, n - 4]]) {
    for (let j = -4; j <= 4; j++) for (let i = -4; i <= 4; i++) { const d = Math.max(Math.abs(i), Math.abs(j)); put(x + i, y + j, d !== 2 && d !== 4); }
    marks.push([x, y, 3]);
  }
  const known = []; t.forEach((d, i) => { if (d) known.push(i); });
  const out = { t, marks, known };
  cache.set(n, out);
  return out;
}

// ---------- picture ----------
function at(im, x, y) { // bilinear, with pixel centres at .5
  x -= 0.5; y -= 0.5;
  const w = im.width, i = x < 0 ? 0 : x > w - 2 ? w - 2 : x | 0, j = y < 0 ? 0 : y > im.height - 2 ? im.height - 2 : y | 0;
  const u = Math.min(1, Math.max(0, x - i)), v = Math.min(1, Math.max(0, y - j)), d = im.data, o = j * w + i;
  return (d[o] * (1 - u) + d[o + 1] * u) * (1 - v) + (d[o + w] * (1 - u) + d[o + w + 1] * u) * v;
}
export function toGray({ data, width, height }) {
  const g = new Uint8Array(width * height);
  for (let i = 0, o = 0; i < g.length; i++, o += 4) g[i] = (data[o] * 77 + data[o + 1] * 150 + data[o + 2] * 29) >> 8;
  return { data: g, width, height };
}
// Finds the best offset, in squares, for one mark near where it is expected
function hunt(im, map, n, [mx, my, rad], reach, step) {
  const { t } = patterns(n), r = rad === 3 ? 4 : rad, list = [];
  for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++) if (mx + i >= 0 && my + j >= 0 && mx + i < n && my + j < n) list.push((my + j) * n + mx + i);
  let top = -1, off = [0, 0];
  for (let dy = -reach; dy <= reach; dy += step) for (let dx = -reach; dx <= reach; dx += step) {
    const s = match(im, (u, v) => map(u + dx / n, v + dy / n), n, list, t) - (0.02 / reach) * (dx * dx + dy * dy) / reach;
    if (s > top) { top = s; off = [dx, dy]; }
  }
  return { top, off };
}
// How well the picture matches the fixed patterns, from -1 to 1
function match(im, map, n, list, t) {
  let s = 0, ss = 0, st = 0, m = 0, tt = 0;
  for (const i of list) {
    const [x, y] = map(((i % n) + 0.5) / n, (Math.floor(i / n) + 0.5) / n), a = at(im, x, y);
    s += a; ss += a * a; st += a * t[i]; tt += t[i]; m++;
  }
  const va = ss - (s * s) / m, vt = m - (tt * tt) / m;
  return va > 0 && vt > 0 ? -(st - (s * tt) / m) / Math.sqrt(va * vt) : 0; // dark is low
}

// ---------- one code ----------
function lineUp(im, corners, n) {
  const { t, known, marks } = patterns(n);
  let q = corners.map((c) => [...c]);
  const side = (a, b) => Math.hypot(q[a][0] - q[b][0], q[a][1] - q[b][1]) / n;
  const px = (side(0, 1) + side(1, 2) + side(2, 3) + side(3, 0)) / 4;
  if (px < 1.2) return null;
  const score = (c) => { const h = homography(SQUARE, c); return h ? match(im, h, n, known, t) : -1; };
  // Get close first, then adjust each corner in ever smaller steps
  let best = score(q);
  if (best < 0.6) { // off target: look for the three big corner marks one by one
    const h = homography(SQUARE, q);
    if (!h) return null;
    const [tl, tr, bl] = marks.slice(-3).map((m) => hunt(im, h, n, m, 12, 0.75));
    const move = (u, v, [dx, dy]) => h(u + dx / n, v + dy / n), ok = [tl, tr, bl].filter((f) => f.top > 0.6);
    if (ok.length === 3) {
      const c = [move(0, 0, tl.off), move(1, 0, tr.off), move(1, 1, [tr.off[0] + bl.off[0] - tl.off[0], tr.off[1] + bl.off[1] - tl.off[1]]), move(0, 1, bl.off)], s = score(c);
      if (s > best) { best = s; q = c; }
    } else if (ok.length) for (const { off } of ok) { const c = SQUARE.map(([u, v]) => move(u, v, off)), s = score(c); if (s > best) { best = s; q = c; } }
  }
  if (best < 0.15) return null;
  for (const step of [1, 0.5, 0.25, 0.12]) for (let turn = 0; turn < 3; turn++) {
    let moved = false;
    for (let k = 0; k < 8; k++) for (const d of [step * px, -step * px]) {
      q[k >> 1][k & 1] += d;
      const s = score(q);
      if (s > best) { best = s; moved = true; } else q[k >> 1][k & 1] -= d;
    }
    if (!moved) break;
  }
  if (best < 0.3) return null;
  // Curled paper: measure how far each fixed mark is off and bend the grid smoothly to suit
  const h = homography(SQUARE, q), A = [0, 1].map(() => Array.from({ length: 6 }, () => new Float64Array(6))), b = [0, 1].map(() => new Float64Array(6));
  const basis = (u, v) => [1, u, v, u * u, u * v, v * v];
  for (const [mx, my, rad] of marks) {
    const { top, off } = hunt(im, h, n, [mx, my, rad], 1.5, 0.25);
    if (top < 0.5) continue;
    const f = basis((mx + 0.5) / n, (my + 0.5) / n);
    for (const k of [0, 1]) for (let i = 0; i < 6; i++) { b[k][i] += top * f[i] * off[k]; for (let j = 0; j < 6; j++) A[k][i][j] += top * f[i] * f[j]; }
  }
  const bend = [0, 1].map((k) => { for (let i = 0; i < 6; i++) A[k][i][i] += 0.05; return solve(A[k], b[k]); });
  const bent = (u, v) => { const f = basis(u, v); let x = 0, y = 0; for (let i = 0; i < 6; i++) { x += f[i] * bend[0][i]; y += f[i] * bend[1][i]; } return h(u + x / n, v + y / n); };
  return { map: match(im, bent, n, known, t) > best ? bent : h, corners: q };
}

const TAPS = 26;
function readSquares(im, map, n) {
  const { t, known } = patterns(n), w = n + 2 * PAD, g = new Float32Array(w * w);
  for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) { const [a, b] = map((x - PAD + 0.5) / n, (y - PAD + 0.5) / n); g[y * w + x] = at(im, a, b); }
  // Even out light and contrast with a 9x9 average
  const sum = (f) => {
    const I = new Float64Array((w + 1) * (w + 1));
    for (let y = 0; y < w; y++) for (let x = 0, r = 0; x < w; x++) { r += f(g[y * w + x]); I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + r; }
    return (x, y) => { const a = Math.max(0, x - 4), b = Math.max(0, y - 4), c = Math.min(w, x + 5), d = Math.min(w, y + 5); return (I[d * (w + 1) + c] - I[b * (w + 1) + c] - I[d * (w + 1) + a] + I[b * (w + 1) + a]) / ((c - a) * (d - b)); };
  };
  const mean = sum((v) => v), sq = sum((v) => v * v), z = new Float32Array(w * w);
  for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) { const m = mean(x, y); z[y * w + x] = (g[y * w + x] - m) / (Math.sqrt(Math.max(0, sq(x, y) - m * m)) + 4); }
  // Undo blur: learn how each square leaks into its neighbours, first from the fixed patterns, then from the
  // whole code using the first answers, separately for each quarter since blur varies across a tilted page
  const row = new Float64Array(TAPS), val = new Float32Array(n * n);
  const fill = (i) => { const o = (Math.floor(i / n) + PAD) * w + (i % n) + PAD; let k = 0; for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) row[k++] = z[o + y * w + x]; row[k] = 1; };
  const learn = (list, want, ridge) => {
    const A = Array.from({ length: TAPS }, () => new Float64Array(TAPS)), b = new Float64Array(TAPS);
    for (const i of list) { fill(i); const d = want[i]; for (let r = 0; r < TAPS; r++) { const f = row[r], q = A[r]; b[r] += f * d; for (let c = r; c < TAPS; c++) q[c] += f * row[c]; } }
    for (let r = 0; r < TAPS; r++) { A[r][r] += ridge; for (let c = 0; c < r; c++) A[r][c] = A[c][r]; }
    return solve(A, b);
  };
  const apply = (list, k) => { for (const i of list) { fill(i); let s = 0; for (let r = 0; r < TAPS; r++) s += row[r] * k[r]; val[i] = s; } };
  const all = Array.from({ length: n * n }, (_, i) => i), bits = new Int8Array(n * n);
  const settle = () => { for (let i = 0; i < bits.length; i++) bits[i] = t[i] || (val[i] > 0 ? 1 : -1); };
  const first = learn(known, t, 20);
  if (!first) return null;
  apply(all, first); settle();
  const tries = [bits.slice()], half = n >> 1, quarter = [[], [], [], []];
  for (const i of all) quarter[(i % n < half ? 0 : 1) + (i < half * n ? 0 : 2)].push(i);
  for (let k = 0; k < 2; k++) { for (const l of quarter) { const c = learn(l, bits, 20); if (c) apply(l, c); } settle(); }
  tries.push(bits.slice());
  return tries.reverse();
}
// Draws the squares as a perfect QR code for the normal reader to check and correct
function redraw(bits, n) {
  const s = 3, w = (n + 8) * s, data = new Uint8ClampedArray(w * w * 4).fill(255);
  for (let y = 0; y < n * s; y++) for (let x = 0; x < n * s; x++) if (bits[Math.floor(y / s) * n + Math.floor(x / s)] > 0) { const o = ((y + 4 * s) * w + x + 4 * s) * 4; data[o] = data[o + 1] = data[o + 2] = 0; }
  return { data, width: w, height: w };
}

// ---------- the page ----------
// found: [{ corners: 4 points, index, cols, rows, n }] read normally. failed: corners of codes seen but not read, for
// when nothing was, with n the size to expect. skip(index) is true for codes not needed. tryRead(image) resolves to
// { text, index, cols, rows } or null. Returns the same with corners added.
export async function rescue(im, { found, failed = [], n: size }, skip, tryRead, budget = 150) {
  const start = Date.now(), out = [];
  const attempt = async (guess, n) => {
    if (guess.some(([x, y]) => !(x > 2 && y > 2 && x < im.width - 2 && y < im.height - 2))) return null;
    const lined = lineUp(im, guess, n);
    if (!lined) return null;
    for (const bits of readSquares(im, lined.map, n) ?? []) { const r = await tryRead(redraw(bits, n)); if (r) return { ...r, corners: lined.corners, n }; }
    return null;
  };
  found = [...found];
  if (!found.length && size) for (const corners of failed.slice(0, 4)) {
    const hit = await attempt(corners, size);
    if (hit) { out.push(hit); found.push(hit); break; }
    if (Date.now() - start > budget) break;
  }
  if (!found.length) return out;
  const done = new Set(found.map((f) => f.index));
  const { cols, rows, n } = found[0], per = cols * rows, sheets = new Map();
  for (const f of found) { const s = Math.floor(f.index / per); sheets.set(s, [...(sheets.get(s) ?? []), f]); }
  const layouts = Object.keys(PAPERS).flatMap((p) => [codeSize, oldCodeSize].map((fn) => { const { cw, ch, size } = fn(p, { cols, rows }, n); return [cw / size, ch / size]; }));
  for (const [sheet, good] of sheets) {
    const place = ([px, py], i, [u, v]) => [((i % per) % cols) * px + u, Math.floor((i % per) / cols) * py + v];
    const fit = (l, i) => {
      const from = [], to = [], use = [...good].sort((a, b) => gap(a, i) - gap(b, i)).slice(0, 2);
      for (const f of use) SQUARE.forEach((c, k) => { from.push(place(l, f.index, c)); to.push(f.corners[k]); });
      const h = homography(from, to);
      let e = 0; if (h) from.forEach(([u, v], i) => { const [x, y] = h(u, v); e += Math.hypot(x - to[i][0], y - to[i][1]); });
      return h && { h, l, e };
    };
    const gap = (f, i) => Math.hypot((f.index % per) % cols - (i % per) % cols, Math.floor((f.index % per) / cols) - Math.floor((i % per) / cols));
    const near = (i) => Math.min(...good.map((f) => gap(f, i)));
    for (;;) { // nearest first; every code recovered sharpens the picture of the page
      const todo = Array.from({ length: per }, (_, k) => sheet * per + k).filter((i) => !done.has(i) && !skip(i)).sort((a, b) => near(a) - near(b));
      if (!todo.length || Date.now() - start > budget) break;
      const i = todo[0]; done.add(i);
      const fits = layouts.map((l) => fit(l, i)).filter(Boolean).sort((a, b) => a.e - b.e);
      let hit = null;
      if (fits.length) { // the normal reader may have seen this one without managing to read it
        const [x, y] = fits[0].h(...place(fits[0].l, i, [0.5, 0.5])), [x2, y2] = fits[0].h(...place(fits[0].l, i, [0, 0])), far = Math.hypot(x - x2, y - y2) / 2;
        const seen = failed.find((c) => Math.hypot((c[0][0] + c[1][0] + c[2][0] + c[3][0]) / 4 - x, (c[0][1] + c[1][1] + c[2][1] + c[3][1]) / 4 - y) < far);
        if (seen) hit = await attempt(seen, n);
        if (hit && hit.index !== i) hit = null;
      }
      if (!hit) for (const { h, l } of good.length > 1 ? fits.slice(0, 1) : fits) {
        hit = await attempt(SQUARE.map((c) => h(...place(l, i, c))), n);
        if (hit && hit.index !== i) hit = null;
        if (hit) break;
      }
      if (hit) { out.push(hit); good.push(hit); }
    }
  }
  return out;
}
