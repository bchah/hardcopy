// Finds a full-page sheet in a picture. Finds markers, works out which part of the page each belongs to from the
// pattern around it, then follows the page marker by marker, so curled or tilted paper is handled piece by piece.
import { T, TAGS, TAG_RING, PLACE_RING, PHOTOS, DOT, layout } from './page.js';
import { detector } from './detect.js';

function solve(A, b) {
  const n = b.length;
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    if (Math.abs(A[p][c]) < 1e-12) return null;
    [A[c], A[p]] = [A[p], A[c]]; [b[c], b[p]] = [b[p], b[c]];
    for (let r = c + 1; r < n; r++) { const f = A[r][c] / A[c][c]; if (!f) continue; for (let k = c; k < n; k++) A[r][k] -= f * A[c][k]; b[r] -= f * b[c]; }
  }
  for (let c = n - 1; c >= 0; c--) { for (let k = c + 1; k < n; k++) b[c] -= A[c][k] * b[k]; b[c] /= A[c][c]; }
  return b;
}
// Perspective map from page squares to picture: x = (h0 u + h1 v + h2) / w, y = (h3 u + h4 v + h5) / w, w = h6 u + h7 v + h8
function homography(from, to) {
  const m = from.length; let ux = 0, uy = 0, cx = 0, cy = 0;
  for (let i = 0; i < m; i++) { ux += from[i][0] / m; uy += from[i][1] / m; cx += to[i][0] / m; cy += to[i][1] / m; }
  let su = 0, s = 0; for (let i = 0; i < m; i++) { su += Math.hypot(from[i][0] - ux, from[i][1] - uy) / m; s += Math.hypot(to[i][0] - cx, to[i][1] - cy) / m; }
  if (!(s > 0) || !(su > 0)) return null;
  const A = Array.from({ length: 8 }, () => new Float64Array(8)), b = new Float64Array(8);
  const add = (r, v) => { for (let i = 0; i < 8; i++) { b[i] += r[i] * v; for (let j = 0; j < 8; j++) A[i][j] += r[i] * r[j]; } };
  for (let i = 0; i < m; i++) { const u = (from[i][0] - ux) / su, v = (from[i][1] - uy) / su, x = (to[i][0] - cx) / s, y = (to[i][1] - cy) / s; add([u, v, 1, 0, 0, 0, -u * x, -v * x], x); add([0, 0, 0, u, v, 1, -u * y, -v * y], y); }
  for (let i = 6; i < 8; i++) A[i][i] += 1e-6 * m; // stay flat unless the points say otherwise
  const h = solve(A, b); if (!h) return null;
  const g = h[6] / su, k = h[7] / su, w = 1 - g * ux - k * uy, row = (a, c, e, o) => [(a / su) * s + o * g, (c / su) * s + o * k, (e - (a * ux + c * uy) / su) * s + o * w];
  return [...row(h[0], h[1], h[2], cx), ...row(h[3], h[4], h[5], cy), g, k, w];
}
const spot = (h, u, v) => { const w = h[6] * u + h[7] * v + h[8]; return [(h[0] * u + h[1] * v + h[2]) / w, (h[3] * u + h[4] * v + h[5]) / w]; };
function at(im, x, y) {
  x -= 0.5; y -= 0.5; const w = im.width, i = x < 0 ? 0 : x > w - 2 ? w - 2 : x | 0, j = y < 0 ? 0 : y > im.height - 2 ? im.height - 2 : y | 0;
  const u = x < i ? 0 : x > i + 1 ? 1 : x - i, v = y < j ? 0 : y > j + 1 ? 1 : y - j, d = im.data, o = j * w + i;
  return (d[o] * (1 - u) + d[o + 1] * u) * (1 - v) + (d[o + w] * (1 - u) + d[o + w + 1] * u) * v;
}

// ---------- step 1: dark blobs, five squares wide, with a light moat two squares wide ----------
// In a sharp picture, specks within the data look like tiny markers and would crowd out the real ones if all sizes
// competed. So blobs are grouped by size, four neighbouring sizes each, enough for a steeply tilted page. Groups are
// worked out as they are asked for: usually the first one tried has the page.
const SIZES = []; for (let m = 1.3; m < 12; m *= 1.25) SIZES.push(m); // pixels per square
let sums = [new Int32Array(0), new Int32Array(0)]; // kept between pictures: these are big
export function candidates(im, near = 0) { // near: pixels per square where the page last was, to try first
  const { width: w, height: h, data } = im, w1 = w + 1; if (sums[0].length < w1 * (h + 1)) sums = sums.map(() => new Int32Array(w1 * (h + 1)));
  const [I, J] = sums; I.fill(0, 0, w1); J.fill(0, 0, w1); // sums of brightness, and of its square, above and left of each pixel. They wrap round, but differences come out right
  for (let y = 0, p = 0, o = w1; y < h; y++) { I[o] = J[o] = 0; o++; for (let x = 0, r = 0, q = 0; x < w; x++, p++, o++) { const v = data[p]; r += v; q += v * v; I[o] = I[o - w1] + r; J[o] = J[o - w1] + q; } }
  const found = [], groups = new Map(), from = (m) => Math.max(0, Math.min(6, Math.round(Math.log(m / 1.3) / Math.log(1.25)) - 1)); // 6: the last group
  const first = [2, 4, 0, 6]; if (near) first.splice(0, 4, from(near), ...first.filter((k) => k !== from(near))); // first size of each group
  const make = (skip, only) => ({ without: make, // skip: leave out markers of parts already read. only: look for this size alone
    group(n) { // the n-th group, or null after the last. Strongest first
      const k = only ? (n ? undefined : from(only)) : first[n]; if (k === undefined || k >= SIZES.length) return null; if (!skip && groups.has(k)) return groups.get(k);
      const all = [], out = []; for (let s = k; s < Math.min(SIZES.length, k + (k === 6 ? 5 : 4)); s++) for (const p of (found[s] ??= blobs(im, I, J, SIZES[s]))) if (!skip?.(p)) all.push(p);
      all.sort((p, q) => q.s - p.s);
      for (const p of all) { if (out.every((o) => Math.hypot(o.x - p.x, o.y - p.y) > 5 * Math.max(o.m, p.m))) out.push(p); if (out.length >= 160) break; }
      const g = { all: out, grids: [] }; if (!skip) groups.set(k, g); return g;
    },
    dots(n) { // the same for the dots around a photo: nothing else is as black on as white
      const k = first[n]; if (k === undefined || k >= SIZES.length) return null;
      const all = [], out = []; for (let s = k; s < Math.min(SIZES.length, k + (k === 6 ? 5 : 4)); s++) all.push(...(found[s] ??= blobs(im, I, J, SIZES[s])));
      all.sort((p, q) => q.d - p.d); for (const p of all) { if (out.every((o) => Math.hypot(o.x - p.x, o.y - p.y) > 5 * Math.max(o.m, p.m))) out.push(p); if (out.length >= 24) break; }
      return out;
    } });
  return make();
}
function blobs({ width: w, height: h }, I, J, m) {
  const w1 = w + 1, a = Math.max(2, Math.round(2.4 * m)), b = Math.round(4.6 * m), c = Math.round(9 * m), st = Math.max(2, Math.round(m * 0.7)), na = 1 / (4 * a * a), nb = 1 / (4 * b * b - 4 * a * a), nc = 1 / (4 * c * c), all = [];
  if (2 * c >= Math.min(w, h)) return all;
  const a1 = a * w1 + a, a2 = a * w1 - a, b1 = b * w1 + b, b2 = b * w1 - b, c1 = c * w1 + c, c2 = c * w1 - c; // from the middle of a box to its corners
  const contrast = (o) => { const A = (I[o + a1] - I[o + a2] - I[o - a2] + I[o - a1]) | 0; return (((I[o + b1] - I[o + b2] - I[o - b2] + I[o - b1]) | 0) - A) * nb - A * na; };
  const val = (o) => {
    const A = (I[o + a1] - I[o + a2] - I[o - a2] + I[o - a1]) | 0, diff = (((I[o + b1] - I[o + b2] - I[o - b2] + I[o - b1]) | 0) - A) * nb - A * na; if (diff < 12) return 0;
    const M = ((I[o + c1] - I[o + c2] - I[o - c2] + I[o - c1]) | 0) * nc; return diff / Math.sqrt(Math.max(30, ((J[o + c1] - J[o + c2] - J[o - c2] + J[o - c1]) >>> 0) * nc - M * M));
  };
  const cols = Math.floor((w - 2 * c) / st), rows = Math.floor((h - 2 * c) / st), f = new Float32Array(cols * rows);
  for (let j = 0, i0 = 0; j < rows; j++, i0 += cols) for (let i = 0, o = (c + j * st) * w1 + c; i < cols; i++, o += st) f[i0 + i] = val(o);
  for (let j = 1; j < rows - 1; j++) for (let i = 1; i < cols - 1; i++) {
    const o = j * cols + i, v = f[o]; if (v < 0.8 || v < f[o - 1] || v <= f[o + 1] || v < f[o - cols] || v <= f[o + cols] || v < f[o - cols - 1] || v <= f[o + cols + 1] || v < f[o - cols + 1] || v <= f[o + cols - 1]) continue;
    let p = (c + j * st) * w1 + c + i * st, top = v; // then to the pixel
    for (let e = st >> 1; e; e >>= 1) { const p0 = p; for (let y = -e; y <= e; y += e) for (let x = -e; x <= e; x += e) { const s = val(p0 + y * w1 + x); if (s > top) { top = s; p = p0 + y * w1 + x; } } }
    if (top < 0.9) continue; const sub = (l, r) => { const d = l + r - 2 * top; return d < 0 ? Math.max(-0.5, Math.min(0.5, (l - r) / (2 * d))) : 0; };
    all.push({ x: (p % w1) + sub(val(p - 1), val(p + 1)), y: Math.floor(p / w1) + sub(val(p - w1), val(p + w1)), s: top, d: contrast(p), m });
  }
  return all;
}

// ---------- step 2: join markers into a lattice, then ask all of them together where on which page they are ----------
const FIT = 0.38; // how well the right page must match: in simulated shots the right size scores above 0.5, wrong ones below 0.27
export function find(im, cand, names, least = FIT) { // returns { name, pos, fit } or null. pos: marker number -> place in the picture
  const weak = [], tried = [], accept = ({ name, r, grid }) => { const rd = reader(name), pos = rd.grow(im, rd.place(grid, r)); const fit = pos ? rd.fit(im, pos) : -1; return fit > least ? { name, pos, fit } : null; };
  for (let n = 0, g; (g = cand.group(n)); n++) for (let k = 0; k < Math.min(16, g.all.length); k++) {
    const grid = (g.grids[k] ??= lattice(g.all, g.all[k])); if (grid.at.size < 5) continue;
    // The same lattice again? Only if it has the same markers at the same pitch: a wrong one can run through many right markers
    const { u, v } = grid.at.get(key(0, 0)), pitch = Math.hypot(...u) + Math.hypot(...v), marks = new Set([...grid.at.values()].map((p) => p.blob));
    if (tried.some((t) => t.marks.size === marks.size && Math.abs(t.pitch / pitch - 1) < 0.15 && [...marks].every((b) => t.marks.has(b)))) continue; tried.push({ marks, pitch });
    for (const most of [12, 48]) { // a dozen markers mostly settle it
      let best = { r: { s: 0 } }, next = 0; for (const name of names) { const r = reader(name).locate(im, grid, most); next = Math.max(next, r.next, Math.min(r.s, best.r.s)); if (r.s > best.r.s) best = { name, r, grid }; }
      if (best.r.s > 1.5 * next && best.r.s > 0.4 * best.r.n) { const hit = accept(best); if (hit) return hit; break; }
      if (most < grid.at.size && most < 48) continue; if (best.r.s > 2.2 && best.r.s > 1.35 * best.r.next) weak.push(best); break;
    }
  }
  for (const w of weak.sort((a, b) => b.r.s - a.r.s).slice(0, 3)) { const hit = accept(w); if (hit) return hit; }
  return null;
}
// A photo has nothing to see but a dot near each corner. Try sets of four that could be them, for every shape, size and
// quarter turn that fits, and see if the patterns hidden under the corners of the photo are there.
export function findPhoto(im, cand, names = Object.keys(PHOTOS), least = 0.15) {
  const shapes = names.map((name) => { const { W, H } = layout(name); return { name, w: W + 2 * DOT, h: H + 2 * DOT, from: [[-DOT, -DOT], [W + DOT, -DOT], [W + DOT, H + DOT], [-DOT, H + DOT]] }; });
  const tried = [];
  for (let n = 0, all; (all = cand.dots(n)); n++) {
    const close = (a, b) => a.m < 2 * b.m && b.m < 2 * a.m, sets = [];
    for (let a = 0; a < all.length; a++) for (let c = a + 1; c < all.length; c++) { // a and c: opposite corners
      const A = all[a], C = all[c], dx = C.x - A.x, dy = C.y - A.y, d = Math.hypot(dx, dy); if (!close(A, C) || d < 200 * A.m) continue;
      const left = [], right = []; for (let b = a + 1; b < all.length; b++) { const B = all[b]; if (b === c || !close(A, B) || !close(C, B)) continue; const off = (dx * (B.y - A.y) - dy * (B.x - A.x)) / d / d, along = (dx * (B.x - A.x) + dy * (B.y - A.y)) / d / d; if (along > -0.1 && along < 1.1 && Math.abs(off) > 0.25 && Math.abs(off) < 0.75) (off > 0 ? left : right).push(B); }
      for (const B of right) for (const D of left) {
        const q = [A, B, C, D], side = q.map((p, i) => Math.hypot(p.x - q[(i + 1) & 3].x, p.y - q[(i + 1) & 3].y)), m = (A.m + B.m + C.m + D.m) / 4, one = (side[0] + side[2]) / 2, two = (side[1] + side[3]) / 2;
        if (q.some((p, i) => { const r = q[(i + 1) & 3], t = q[(i + 2) & 3]; return (r.x - p.x) * (t.y - r.y) - (r.y - p.y) * (t.x - r.x) < 0.25 * side[i] * side[(i + 1) & 3]; })) continue;
        sets.push({ q, one, two, m, s: (A.d + B.d + C.d + D.d) / 60 - 2 * Math.abs(Math.log(side[0] / side[2])) - 2 * Math.abs(Math.log(side[1] / side[3])) });
      }
    }
    const fresh = sets.sort((a, b) => b.s - a.s).slice(0, 12).filter(({ q, m }) => !tried.some((o) => q.every((p) => o.some((v) => Math.hypot(p.x - v.x, p.y - v.y) < m)))); tried.push(...fresh.map((s) => s.q)); // other sizes of dots often give the same four
    const leads = []; for (const { q, one, two, m } of fresh) for (const { name, w, h, from } of shapes) for (let t = 0; t < 4; t++) {
      const x = (t & 1 ? two : one) / w, y = (t & 1 ? one : two) / h; if (x / y > 1.7 || y / x > 1.7 || Math.sqrt(x * y) > 1.5 * m || Math.sqrt(x * y) < 0.6 * m) continue;
      const map = homography(from, [0, 1, 2, 3].map((i) => [q[(i + t) & 3].x, q[(i + t) & 3].y])), s = reader(name).likely(im, map); if (s > 0.17) leads.push({ name, map, s });
    }
    leads.sort((a, b) => b.s - a.s); for (const bends of [false, true]) for (const { name, map } of leads.slice(0, bends ? 2 : 5)) {
      const pos = reader(name).corners(im, map, bends), fit = pos ? reader(name).fit(im, pos) : 0; if (fit > least) return { name, pos, fit };
    }
  }
  return null;
}
const key = (i, j) => (i + 50) * 100 + j + 50, turn = (k, r) => { let i = Math.floor(k / 100) - 50, j = (k % 100) - 50; for (; r; r--) [i, j] = [-j, i]; return [i, j]; };
// The best lattice that starts at blob a. at: from key(column, row) to { x, y, u, v }, u and v being the steps to the next
function lattice(cand, a) {
  const near = []; for (const b of cand) { const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy); if (d > 22 * a.m && d < 85 * a.m) near.push({ dx, dy, d }); }
  near.sort((p, q) => p.d - q.d).length = Math.min(6, near.length); let grid = { at: new Map(), cost: 0 };
  for (const u of near) for (const v of near) {
    const turned = (u.dx * v.dy - u.dy * v.dx) / (u.d * v.d); if (turned < 0.5 || u.d > 2.2 * v.d || v.d > 2.2 * u.d) continue;
    const g = spread(cand, a, u, v); g.cost *= 0.6 + 0.4 * turned; // a diagonal reading fits the same markers, so prefer square-on
    if (g.cost > grid.cost) grid = g;
  }
  return grid;
}
function spread(cand, a, u, v) {
  const at = new Map([[key(0, 0), { blob: a, x: a.x, y: a.y, u: [u.dx, u.dy], v: [v.dx, v.dy] }]]), queue = [[0, 0]], used = new Set([a]); let cost = 0;
  while (queue.length) {
    const [i, j] = queue.shift(), p = at.get(key(i, j));
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const k = key(i + di, j + dj); if (at.has(k) || Math.abs(i + di) > 16 || Math.abs(j + dj) > 16) continue;
      const step = di ? p.u : p.v, g = di || dj, x = p.x + g * step[0], y = p.y + g * step[1], len = Math.hypot(...step); let hit = null, d0 = len * 0.16;
      for (const c of cand) { const dx = c.x - x, dy = c.y - y; if (dx > d0 || dx < -d0 || dy > d0 || dy < -d0 || used.has(c)) continue; const d = Math.hypot(dx, dy); if (d < d0) { d0 = d; hit = c; } }
      if (!hit) continue; used.add(hit); cost += 1 - d0 / len / 0.16;
      const now = [(hit.x - p.x) * g, (hit.y - p.y) * g]; at.set(k, { blob: hit, x: hit.x, y: hit.y, u: di ? now : p.u, v: di ? p.v : now }); queue.push([i + di, j + dj]);
    }
  }
  return { at, cost };
}
const cache = new Map();
export function reader(name) {
  if (!cache.has(name)) cache.set(name, build(layout(name)));
  return cache.get(name);
}
function build(l) {
const { cols: COLS, rows: ROWS, W, H, nodes: NODES, place: PLACE, nodeAt } = l, C1 = COLS + 1, CENTRE = Array.from({ length: NODES }, (_, n) => nodeAt(n).map((v) => v + 0.5));
const level = (z) => { let m = 0, d = 0; for (const v of z) m += v / 40; for (let i = 0; i < 40; i++) { z[i] -= m; d += z[i] * z[i]; } return Math.sqrt(d); };
const RINGS = PLACE.map((p) => { const z = Float32Array.from(PLACE_RING, ([x, y]) => p[(y + 5) * 11 + x + 5]), d = level(z); return z.map((v) => v / d); });

// Where on the page is this lattice? s: how well the best place matches, up to n; next: the runner-up
const HITS = new Float32Array(4 * 80 * 80); // by quarter turn, then column and row of the lattice's start, from -40
function locate(im, grid, most) {
  const some = ((grid.some ??= {})[most] ??= [...grid.at].filter((_, i, a) => (i * most) % a.length < most).map(([k, p]) => ({ k, turns: [0, 1, 2, 3].map((r) => {
    let { u, v } = p; for (let q = 0; q < r; q++) [u, v] = [[-v[0], -v[1]], u]; // page axes after r quarter turns
    const z = Float32Array.from(PLACE_RING, ([x, y]) => -at(im, p.x + (x * u[0] + y * v[0]) / T, p.y + (x * u[1] + y * v[1]) / T)), d = level(z) + 20; return z.map((e) => e / d);
  }) })));
  HITS.fill(0);
  for (const { k, turns } of some) turns.forEach((z, r) => {
    const [i, j] = turn(k, r); for (let n = 0; n < NODES; n++) { const c = (n % C1) - i + 40, e = Math.floor(n / C1) - j + 40, R = RINGS[n]; let s = 0; for (let q = 0; q < 40; q++) s += z[q] * R[q]; if (c >= 0 && e >= 0 && c < 80 && e < 80) HITS[(r * 80 + c) * 80 + e] += s; }
  });
  let s = 0, next = 0, id = 0; for (let i = 0; i < HITS.length; i++) { const v = HITS[i]; if (v > s) { next = s; s = v; id = i; } else if (v > next) next = v; }
  return { s, next, n: some.length, r: Math.floor(id / 6400), dc: (Math.floor(id / 80) % 80) - 40, dr: (id % 80) - 40 };
}
function place(grid, { r, dc, dr }) {
  const pos = new Map(); for (const [k, p] of grid.at) { const [i, j] = turn(k, r), c = i + dc, e = j + dr; if (c >= 0 && e >= 0 && c <= COLS && e <= ROWS) pos.set(e * C1 + c, [p.x, p.y]); }
  return pos;
}

// ---------- step 3: every marker's exact place ----------
// The picture is sampled every half square around where the marker should be, so trying a shift is only a matter of
// comparing other samples. Then once more, finer. A parabola through the best and its neighbours gives the exact place.
const stats = PLACE.map((p) => { let s = 0; for (const v of p) s += v; return { s, v: 121 - (s * s) / 121 }; }), PAIRS = l.photo && PLACE.map((p) => { const o = []; for (let y = 1; y < 11; y++) for (let x = 1; x < 11; x++) { const m = l.mate[(y + 1) * W + x + 1], i = (y + 1) * W + x + 1; if (m > i) o.push(x, y, (m % W) - 1, ((m / W) | 0) - 1, -p[y * 11 + x]); } return Int8Array.from(o); }), PATCH = new Float32Array(75 * 75), TRY = new Float32Array(625);
function refine(im, h, node, reach) { // reach: in squares
  const [cx, cy] = CENTRE[node], w = h[6] * cx + h[7] * cy + h[8], X = (h[0] * cx + h[1] * cy + h[2]) / w, Y = (h[3] * cx + h[4] * cy + h[5]) / w, p = PLACE[node], { s: ps, v: pv } = stats[node];
  const ax = (h[0] - X * h[6]) / w, ay = (h[3] - Y * h[6]) / w, bx = (h[1] - X * h[7]) / w, by = (h[4] - Y * h[7]) / w; let x = 0, y = 0, best = -1; // a marker is small enough to ignore perspective
  for (const [k, R] of [[2, Math.round(reach * 2)], [5, 1]]) { // k: samples per square, R: how many of them to try each way
    const n = 10 * k + 2 * R + 1, half = (n - 1) / 2, span = 2 * R + 1, x0 = x, y0 = y; let bi = 0, bj = 0; best = -1;
    for (let j = 0; j < n; j++) { if (j % k > 2 * R) continue; for (let i = 0; i < n; i++) { if (i % k > 2 * R) continue; const u = x0 + (i - half) / k, v = y0 + (j - half) / k; PATCH[j * n + i] = at(im, X + u * ax + v * bx, Y + u * ay + v * by); } }
    for (let sj = 0; sj < span; sj++) for (let si = 0; si < span; si++) {
      let a = 0, aa = 0, ap = 0; for (let j = 0, q = 0; j < 11; j++) for (let i = 0, o = (j * k + sj) * n + si; i < 11; i++, q++, o += k) { const g = PATCH[o]; a += g; aa += g * g; ap += g * p[q]; }
      const va = aa - (a * a) / 121, s = va > 200 ? -(ap - (a * ps) / 121) / Math.sqrt(va * pv) : 0; TRY[sj * span + si] = s; if (s > best) { best = s; bi = si; bj = sj; }
    }
    if (best < 0.25) return null;
    const sub = (d, i) => { if (i < 1 || i >= span - 1) return 0; const o = bj * span + bi, l = TRY[o - d], r = TRY[o + d], c = l + r - 2 * best; return c < 0 ? Math.max(-0.5, Math.min(0.5, (l - r) / (2 * c))) : 0; };
    x = x0 + (bi + sub(1, bi) - R) / k; y = y0 + (bj + sub(span, bj) - R) / k;
  }
  return { s: best, p: [X + x * ax + y * bx, Y + x * ay + y * by] };
}
// Photo: a marker by itself may be too faint to be sure of, but its neighbours are off by nearly the same, so they look
// for the right shift together. guess: marker -> map from page to picture near it. Returns { pos, fit }: where the markers
// are, and how well they match there on average, about 0 if this is not the page
const NEAR = Array.from({ length: NODES }, (_, n) => { const o = []; for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) { const c = (n % C1) + x, r = Math.floor(n / C1) + y; if (c >= 0 && r >= 0 && c <= COLS && r <= ROWS) o.push([r * C1 + c, x * x + y * y]); } return o; });
// What bends a sheet bends all of it smoothly: the polynomial of this degree through the shifts, going by the clearest
function smooth(off, weight, degree) {
  const terms = ([u, v]) => { const x = (2 * u) / W - 1, y = (2 * v) / H - 1, o = []; for (let i = 0; i <= degree; i++) for (let j = 0; i + j <= degree; j++) o.push(x ** i * y ** j); return o; };
  const list = [...off].map(([n, d]) => ({ n, d, t: terms(CENTRE[n]), w: weight.get(n), g: 1 })), size = list[0]?.t.length; if (list.length < 2 * size) return off; let out = off;
  for (let round = 0; round < 4; round++) {
    const fit = [0, 1].map((c) => { const A = Array.from({ length: size }, (_, i) => { const a = new Float64Array(size); a[i] = 1e-4; return a; }), b = new Float64Array(size); for (const { d, t, w, g } of list) for (let i = 0; i < size; i++) { b[i] += w * g * t[i] * d[c]; for (let j = 0; j < size; j++) A[i][j] += w * g * t[i] * t[j]; } return solve(A, b); });
    if (!fit[0] || !fit[1]) return out; out = new Map(list.map((p) => { const v = fit.map((f) => p.t.reduce((s, x, i) => s + x * f[i], 0)); p.g = 1 / (1 + (p.d[0] - v[0]) ** 2 + (p.d[1] - v[1]) ** 2) ** 2; return [p.n, v]; }));
  }
  return out;
}
function settle(im, guess, nodes, steps, start) { // steps: [samples per square, how many of them to try each way, weight of neighbours, degree of smoothing]
  const off = new Map(), maps = new Map(); for (const n of nodes) { const h = guess(n); if (!h) continue; const [x, y] = spot(h, ...CENTRE[n]); if (x > 6 && y > 6 && x < im.width - 6 && y < im.height - 6) { maps.set(n, h); off.set(n, start?.(n) ?? [0, 0]); } }
  let fit = 0, match = new Map();
  for (const [k, R, share, degree] of steps) {
    const span = 2 * R + 1, N = 10 * k + span, half = (N - 1) / 2, tries = new Map(), moved = new Map(), clear = new Map(); let sum = 0;
    for (const [n, h] of maps) {
      const [x0, y0] = off.get(n), [cx, cy] = CENTRE[n], u0 = cx + x0, v0 = cy + y0, w = h[6] * u0 + h[7] * v0 + h[8], X = (h[0] * u0 + h[1] * v0 + h[2]) / w, Y = (h[3] * u0 + h[4] * v0 + h[5]) / w, ax = (h[0] - X * h[6]) / w / k, ay = (h[3] - Y * h[6]) / w / k, bx = (h[1] - X * h[7]) / w / k, by = (h[4] - Y * h[7]) / w / k, e = PAIRS[n], t = new Float32Array(span * span);
      for (let j = 0; j < N; j++) { if (j % k > 2 * R) continue; for (let i = 0; i < N; i++) { if (i % k > 2 * R) continue; PATCH[j * N + i] = at(im, X + (i - half) * ax + (j - half) * bx, Y + (i - half) * ay + (j - half) * by); } }
      for (let sj = 0; sj < span; sj++) for (let si = 0; si < span; si++) { let dd = 50, dp = 0; const o = sj * N + si; for (let q = 0; q < e.length; q += 5) { const d = PATCH[o + (e[q + 1] * N + e[q]) * k] - PATCH[o + (e[q + 3] * N + e[q + 2]) * k]; dd += d * d; dp += d * e[q + 4]; } t[sj * span + si] = dp / Math.sqrt(dd * 50); }
      tries.set(n, t);
    }
    for (const n of maps.keys()) {
      TRY.fill(0, 0, span * span); let all = 0; for (const [m, d] of NEAR[n]) { const t = tries.get(m), g = d ? share ** d : 1; if (!t || !g) continue; all += g; for (let i = 0; i < t.length; i++) TRY[i] += g * t[i]; }
      let b = 0; for (let i = 1; i < span * span; i++) if (TRY[i] > TRY[b]) b = i; const bi = b % span, bj = (b / span) | 0, top = TRY[b];
      const sub = (d, i) => { if (i < 1 || i >= span - 1) return 0; const l = TRY[b - d], r = TRY[b + d], c = l + r - 2 * top; return c < 0 ? Math.max(-0.5, Math.min(0.5, (l - r) / (2 * c))) : 0; };
      const [x0, y0] = off.get(n); moved.set(n, [x0 + (bi + sub(1, bi) - R) / k, y0 + (bj + sub(span, bj) - R) / k]); sum += top / all; match.set(n, top / all); clear.set(n, Math.max(0.02, top / all - 0.1) ** 2);
    }
    for (const [n, v] of degree ? smooth(moved, clear, degree) : moved) off.set(n, v); fit = maps.size ? sum / maps.size : 0; if (fit < (k * R > 10 ? 0.14 : 0.155)) return { fit: 0, pos: null, off };
  }
  return { fit, off, match, pos: new Map([...maps].map(([n, h]) => [n, spot(h, CENTRE[n][0] + off.get(n)[0], CENTRE[n][1] + off.get(n)[1])])) };
}
const ALL = Array.from({ length: NODES }, (_, n) => n), CORNERS = ALL.filter((n) => { const c = n % C1, r = Math.floor(n / C1); return (c < 2 || c > COLS - 2) && (r < 2 || r > ROWS - 2); });
// h: from the page to the picture, as the dots have it. Returns null unless the photo is there. In simulated shots the
// first step over all markers gives at most 0.13 when it is not, and 0.18 or more when it is. A few of them tell less, but fast
const likely = (im, h) => (h ? settle(im, () => h, CORNERS, [[2, 3, 1]]).fit : 0);
function corners(im, h, bends) { // bends: try curled paper even if flat paper does not fit at all, which takes longer
  const first = (reach, bend) => settle(im, () => h, ALL, [[2, reach, 1, 2]], bend); let r = first(9);
  if ((bends || r.pos) && r.fit < 0.33) for (const b of BENDS) { const t = first(6, b); if (t.fit > r.fit + 0.01) r = t; }
  if (!r.pos) return null; const { off } = r; r = settle(im, () => h, ALL, [[2, 5, 1, 3], [2, 3, 0.7, 3], [5, 3, 0.5]], (n) => off.get(n)); r = regrow(im, r); return r.fit > 0.22 ? r.pos : null;
}
// Where paper bends more than that, part of the page matches and the rest is lost. Start again from the part that does,
// and go on outwards for as long as that helps
function regrow(im, r) {
  for (let k = 0; k < 6 && r.pos; k++) {
    const good = new Map([...r.pos].filter(([n]) => r.match.get(n) > 0.27)); if (good.size < 8 || good.size > 0.97 * NODES) break;
    const t = settle(im, (n) => localMap(good, n), ALL, [[2, 6, 1], [2, 3, 0.7], [5, 3, 0.5]]); if (t.fit < r.fit + 0.005) break; r = t;
  }
  return r;
}
// With its corners in place, the middle of a sheet rolled one way or the other comes closer or goes further away, which
// shifts what is near its edges by several squares
const BENDS = [7, -7, 14, -14, 21, -21].flatMap((k) => [0, 1].map((way) => (n) => { const x = (2 * CENTRE[n][0]) / W - 1, y = (2 * CENTRE[n][1]) / H - 1, z = k * (1 - (way ? y : x) ** 2); return [z * x * (W / H), z * y]; }));
// Follow the page outwards from the markers known roughly. Returns picture positions of all markers found.
function grow(im, from, sure = 0.45) {
  const pos = new Map(), tried = new Map(); for (const n of from.keys()) { const h = localMap(from, n), r = h && refine(im, h, n, 1.5); if (r && r.s > sure) pos.set(n, r.p); }
  if (pos.size < 4) return null;
  for (let grew = true; grew;) {
    grew = false;
    for (const n of [...pos.keys()]) {
      const c = n % C1, r = Math.floor(n / C1);
      for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const cc = c + dc, rr = r + dr, i = rr * C1 + cc;
        if (cc < 0 || rr < 0 || cc > COLS || rr > ROWS || pos.has(i) || (tried.get(i) ?? 0) >= pos.size) continue;
        const h = localMap(pos, i); if (!h) continue;
        tried.set(i, pos.size + 3); const [x, y] = spot(h, ...CENTRE[i]);
        if (!(x > 4 && y > 4 && x < im.width - 4 && y < im.height - 4)) continue;
        const f = refine(im, h, i, pos.size < 6 ? 4 : 2.5); if (f && f.s > 0.45) { pos.set(i, f.p); grew = true; }
      }
    }
  }
  return pos;
}
// Look for the page where it was in the last picture. As the camera moves in or turns, only the middle ones of its
// markers are still near their places, so a few that match will do, and the rest follow from them
const track = (im, last) => {
  if (!l.photo) return grow(im, last, 0.6); if (last.size < 8) return null;
  const r = settle(im, (n) => localMap(last, n), ALL, [[2, 6, 1, 2], [2, 3, 1, 3], [5, 3, 0.5]]), g = r.fit > 0.15 && r.pos.size > 7 ? regrow(im, r) : r; return g.fit > 0.22 && g.pos.size > 7 ? g.pos : null;
};
const follow = (im, last, cand) => (last && track(im, last)) ?? find(im, cand ?? candidates(im), [l.name], -1)?.pos ?? null;
// How well the place patterns alone match, about 0 for the wrong page size and up to 1. The solid marker centres look
// the same on every size, so they are left out.
function fit(im, pos) {
  let sum = 0, n = 0; const z = new Float32Array(40);
  for (const i of pos.keys()) {
    const h = localMap(pos, i); if (!h) continue; const [cx, cy] = CENTRE[i];
    if (PAIRS) { const e = PAIRS[i]; let dd = 50, dp = 0; for (let q = 0; q < e.length; q += 5) { const d = at(im, ...spot(h, cx + e[q] - 5, cy + e[q + 1] - 5)) - at(im, ...spot(h, cx + e[q + 2] - 5, cy + e[q + 3] - 5)); dd += d * d; dp += d * e[q + 4]; } sum += dp / Math.sqrt(dd * 50); n++; continue; }
    PLACE_RING.forEach(([x, y], q) => { z[q] = -at(im, ...spot(h, cx + x, cy + y)); });
    const d = level(z); let s = 0; for (let q = 0; q < 40; q++) s += z[q] * RINGS[i][q]; sum += s / (d + 5); n++;
  }
  return n ? sum / n : 0;
}
function localMap(pos, n, count = 8) { // from the nearest known markers
  const c = n % C1, r = Math.floor(n / C1), l = [];
  for (let d = 0, more = 1; d <= ROWS && more >= 0; d++) { // square rings, one more than needed as their corners are further than the next one's sides
    for (let y = Math.max(0, r - d); y <= Math.min(ROWS, r + d); y++) for (let x = c - d, by = y === r - d || y === r + d || !d ? 1 : 2 * d; x <= c + d; x += by) if (x >= 0 && x <= COLS && pos.has(y * C1 + x)) l.push([(x - c) ** 2 + (y - r) ** 2, y * C1 + x, x, y]);
    if (l.length >= count) more--;
  }
  l.sort((a, b) => a[0] - b[0]).length = Math.min(count, l.length);
  if (l.length < 4 || l.every((v) => v[2] === l[0][2]) || l.every((v) => v[3] === l[0][3])) return null;
  return homography(l.map((v) => CENTRE[v[1]]), l.map((v) => pos.get(v[1])));
}

// ---------- step 4: how bright is each square? ----------
// Brightness of each square against its surroundings (z, < 0 dark), which squares were in view, and the page tag.
// The surroundings are wide, as the mean over a few squares holds much of the pattern itself once it is blurred: taking
// that away would be a mistake that is the same in every picture, so that no number of them could make up for it.
const G = new Float32Array(W * H), W1 = W + 1, [SUM, SQ] = [0, 1].map(() => new Float64Array(W1 * (H + 1))), CNT = new Int32Array(W1 * (H + 1));
function mean(M, x, y, R) { // over the squares in view up to R away
  const l = x > R ? x - R : 0, r = x + R < W ? x + R + 1 : W, t = (y > R ? y - R : 0) * W1, b = (y + R < H ? y + R + 1 : H) * W1; return (M[b + r] - M[t + r] - M[b + l] + M[t + l]) / (CNT[b + r] - CNT[t + r] - CNT[b + l] + CNT[t + l]);
}
function measure(im, pos) {
  const z = new Float32Array(W * H), seen = new Uint8Array(W * H), tagSum = new Float32Array(48); let cells = 0;
  for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
    const n0 = r * C1 + c, ids = [n0, n0 + 1, n0 + C1, n0 + C1 + 1], have = ids.filter((i) => pos.has(i)).length; if (have < 2) continue;
    const x0 = c * T, y0 = r * T, h = have === 4 ? homography(ids.map((i) => CENTRE[i]), ids.map((i) => pos.get(i))) : localMap(pos, ids.find((i) => !pos.has(i)), 6); if (!h) continue;
    const w = c < COLS - 1 ? T : W - x0, e = r < ROWS - 1 ? T : H - y0; let any = 0; // cells overlap along markers' edges: the first cell on each square answers for it
    for (let y = 0; y < e; y++) for (let x = 0, v = y0 + y + 0.5, u = x0 + 0.5, p = (y0 + y) * W + x0; x < w; x++, u++, p++) { const q = h[6] * u + h[7] * v + h[8], a = (h[0] * u + h[1] * v + h[2]) / q, b = (h[3] * u + h[4] * v + h[5]) / q; if (a > 2 && b > 2 && a < im.width - 2 && b < im.height - 2) { G[p] = at(im, a, b); seen[p] = 1; any++; } }
    if (any < w * e * 0.15) { for (let y = 0; y < e; y++) seen.fill(0, (y0 + y) * W + x0, (y0 + y) * W + x0 + w); } else cells++;
  }
  for (let y = 0, p = 0; y < H; y++) for (let x = 0, s = 0, t = 0, n = 0, i = (y + 1) * W1 + 1; x < W; x++, p++, i++) { if (seen[p]) { const v = G[p]; s += v; t += v * v; n++; } SUM[i] = SUM[i - W1] + s; SQ[i] = SQ[i - W1] + t; CNT[i] = CNT[i - W1] + n; }
  for (let y = 0, p = 0; y < H; y++) for (let x = 0; x < W; x++, p++) if (seen[p]) { const m = mean(SUM, x, y, 16); z[p] = (G[p] - m) / (Math.sqrt(Math.max(0, mean(SQ, x, y, 16) - m * m)) + 3); }
  if (l.photo) { // take the photo itself away: what changes slowly. Then weigh by how busy it is around here
    const D = new Float32Array(W * H); for (let y = 0, p = 0; y < H; y++) for (let x = 0; x < W; x++, p++) if (seen[p]) D[p] = G[p] - mean(SUM, x, y, 2);
    for (let y = 0, p = 0; y < H; y++) for (let x = 0, t = 0, i = (y + 1) * W1 + 1; x < W; x++, p++, i++) { if (seen[p]) t += D[p] * D[p]; SQ[i] = SQ[i - W1] + t; }
    for (let y = 0, p = 0; y < H; y++) for (let x = 0; x < W; x++, p++) if (seen[p]) z[p] = Math.max(-3, Math.min(3, D[p] / (Math.sqrt(Math.max(0, mean(SQ, x, y, 6))) + 4))); // + 4: what printed solid or blank has only noise to show
    for (const n of pos.keys()) { const [nx, ny] = nodeAt(n); l.tags.forEach(([x, y], j) => { const i = (ny + y) * W + nx + x, m = l.mate[i]; if (seen[i] && seen[m]) tagSum[j] -= z[i] - z[m]; }); }
  } else
  // the tag against its near surroundings, as the marker inside throws its light and shade on it
  for (const n of pos.keys()) { const [nx, ny] = nodeAt(n); TAG_RING.forEach(([x, y], j) => { const u = nx + x, v = ny + y; if (seen[v * W + u]) tagSum[j] -= G[v * W + u] - mean(SUM, u, v, 3); }); }
  const tags = TAGS.map((t) => { let s = 0; for (let i = 0; i < 48; i++) s += tagSum[i] * t[i]; return s; }), top = Math.max(...tags), tag = tags.indexOf(top); tags[tag] = -Infinity;
  return { z, seen, cells, tag, margin: top / Math.max(1e-6, Math.max(...tags)) };
}
// Adds this picture's evidence to `dark` (one number per square; > 0 dark). Returns { cells, tag, margin }
function addEvidence(im, pos, dark) { const s = measure(im, pos), D = detector(l.name), one = D.detect([D.picture(s)]).dark; for (let i = 0; i < one.length; i++) dark[i] += one[i]; return s; }

return { locate, place, grow, follow, track, fit, measure, addEvidence, likely, corners };
}
