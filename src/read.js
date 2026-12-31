// Reads a full-page sheet from a picture. Finds markers, works out which part of the page each belongs to from
// the pattern around it, then follows the page marker by marker, so curled or tilted paper is handled piece by piece.
import { T, TAGS, TAG_RING, PLACE_RING, layout } from './page.js';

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
// Perspective map from page squares to picture, as 9 numbers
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
  return (a, c) => { const u = (a - ux) / su, v = (c - uy) / su, w = h[6] * u + h[7] * v + 1; return [((h[0] * u + h[1] * v + h[2]) / w) * s + cx, ((h[3] * u + h[4] * v + h[5]) / w) * s + cy]; };
}
function at(im, x, y) {
  x -= 0.5; y -= 0.5; const w = im.width, i = x < 0 ? 0 : x > w - 2 ? w - 2 : x | 0, j = y < 0 ? 0 : y > im.height - 2 ? im.height - 2 : y | 0;
  const u = Math.min(1, Math.max(0, x - i)), v = Math.min(1, Math.max(0, y - j)), d = im.data, o = j * w + i;
  return (d[o] * (1 - u) + d[o + 1] * u) * (1 - v) + (d[o + w] * (1 - u) + d[o + w + 1] * u) * v;
}

// ---------- step 1: dark blobs, five squares wide, with a light moat two squares wide ----------
// Returns groups by size: in a sharp picture, specks within the data look like tiny markers and would crowd out the
// real ones if all sizes competed.
export function candidates(im) {
  const { width: w, height: h, data } = im, w1 = w + 1, I = new Float64Array(w1 * (h + 1)), J = new Float64Array(w1 * (h + 1));
  for (let y = 0; y < h; y++) for (let x = 0, r = 0, q = 0; x < w; x++) { const v = data[y * w + x]; r += v; q += v * v; I[(y + 1) * w1 + x + 1] = I[y * w1 + x + 1] + r; J[(y + 1) * w1 + x + 1] = J[y * w1 + x + 1] + q; }
  const box = (M, x, y, k) => { const a = x - k, b = (y - k) * w1, c = x + k, d = (y + k) * w1; return M[d + c] - M[b + c] - M[d + a] + M[b + a]; };
  const sizes = [];
  for (let m = 1.3; m < 12; m *= 1.25) { // m: pixels per square
    const a = Math.max(2, Math.round(2.4 * m)), b = Math.round(4.6 * m), c = Math.round(9 * m), st = Math.max(1, Math.round(m * 0.7)), na = 4 * a * a, nb = 4 * b * b - na, nc = 4 * c * c;
    if (2 * c >= Math.min(w, h)) break;
    const all = []; sizes.push(all);
    const cols = Math.floor((w - 2 * c) / st), rows = Math.floor((h - 2 * c) / st), f = new Float32Array(cols * rows);
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const x = c + i * st, y = c + j * st, A = box(I, x, y, a), diff = (box(I, x, y, b) - A) / nb - A / na; if (diff < 12) continue;
      const M = box(I, x, y, c) / nc; f[j * cols + i] = diff / Math.sqrt(Math.max(30, box(J, x, y, c) / nc - M * M));
    }
    for (let j = 1; j < rows - 1; j++) for (let i = 1; i < cols - 1; i++) {
      const o = j * cols + i, v = f[o]; if (v < 0.9) continue;
      if (v < f[o - 1] || v <= f[o + 1] || v < f[o - cols] || v <= f[o + cols] || v < f[o - cols - 1] || v <= f[o + cols + 1] || v < f[o - cols + 1] || v <= f[o + cols - 1]) continue;
      const sub = (l, r) => { const d = l + r - 2 * v; return d < 0 ? Math.max(-0.5, Math.min(0.5, (l - r) / (2 * d))) : 0; };
      all.push({ x: c + (i + sub(f[o - 1], f[o + 1])) * st, y: c + (j + sub(f[o - cols], f[o + cols])) * st, s: v, m });
    }
  }
  const group = (skip) => { // skip: leave out markers of parts already read
  const groups = []; // four neighbouring sizes each, enough for a steeply tilted page
  for (let k = 0; k === 0 || k + 2 < sizes.length; k += 2) {
    const all = sizes.slice(k, k + 4).flat().filter((p) => !skip?.(p)).sort((p, q) => q.s - p.s), out = [];
    for (const p of all) { if (out.every((o) => Math.hypot(o.x - p.x, o.y - p.y) > 5 * Math.max(o.m, p.m))) out.push(p); if (out.length >= 160) break; }
    if (out.length >= 5) groups.push(out);
  }
  return Object.assign(groups, { without: group });
  };
  return group();
}

const cache = new Map();
export function reader(name) {
  if (!cache.has(name)) cache.set(name, build(layout(name)));
  return cache.get(name);
}
function build({ cols: COLS, rows: ROWS, W, nodes: NODES, place: PLACE, nodeAt, reserved }) {

// ---------- step 2: which marker is it? ----------
const OFF = []; for (let y = -5; y <= 5; y++) for (let x = -5; x <= 5; x++) OFF.push([x, y]);
const stats = PLACE.map((p) => { let s = 0; for (const v of p) s += v; return { s, v: 121 - (s * s) / 121 }; });
const patch = new Float32Array(121);
function sample(im, map, x, y) { for (let i = 0; i < 121; i++) { const [a, b] = map(x + OFF[i][0] + 0.5, y + OFF[i][1] + 0.5); patch[i] = at(im, a, b); } }
function score(node) { // -1 to 1
  const p = PLACE[node], { s, v } = stats[node]; let a = 0, aa = 0, ap = 0;
  for (let i = 0; i < 121; i++) { const g = patch[i]; a += g; aa += g * g; ap += g * p[i]; }
  const va = aa - (a * a) / 121; return va > 200 ? -(ap - (a * s) / 121) / Math.sqrt(va * v) : 0;
}
function refine(im, map, node, reach) { // best small shift, in squares
  const [nx, ny] = nodeAt(node); let best = -1, bx = 0, by = 0;
  const tryAt = (dx, dy) => { sample(im, map, nx + dx, ny + dy); const s = score(node); if (s > best) { best = s; bx = dx; by = dy; return true; } return false; };
  const st = reach > 1 ? 0.8 : 0.5; for (let dy = -reach; dy <= reach + 1e-6; dy += st) for (let dx = -reach; dx <= reach + 1e-6; dx += st) tryAt(dx, dy);
  if (best < 0.25) return null;
  for (let d = st / 2; d > 0.04; d /= 2) { const x = bx, y = by; for (const [i, j] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) tryAt(x + i * d, y + j * d); }
  return { s: best, p: map(nx + bx + 0.5, ny + by + 0.5) };
}
// Join markers into a lattice first, then ask all of them together where on the page they are
function firstFix(im, groups) {
  let best = { s: 0, next: 0 };
  for (const grid of groups.grids ??= groups.flatMap((g) => lattices(g).sort((a, b) => b.cost - a.cost).slice(0, 7))) { // same for every page size
    const r = locate(im, grid); if (r.s > best.s) best = { ...r, grid };
    if (best.s > 6 && best.s > 0.5 * best.grid.at.size && best.s > 1.5 * best.next) break;
  }
  if (best.s < 2.2 || best.s < 1.35 * best.next) return null;
  const pos = new Map(); for (const [k, p] of best.grid.at) { const [i, j] = turn(k, best.r), c = i + best.dc, r = j + best.dr; if (c >= 0 && r >= 0 && c <= COLS && r <= ROWS) pos.set(r * (COLS + 1) + c, [p.x, p.y]); }
  return pos;
}
function lattices(cand) {
  const out = [];
  for (const a of cand.slice(0, 16)) {
    const near = cand.filter((b) => b !== a).map((b) => ({ dx: b.x - a.x, dy: b.y - a.y, d: Math.hypot(b.x - a.x, b.y - a.y) })).filter((v) => v.d > 22 * a.m && v.d < 85 * a.m).sort((p, q) => p.d - q.d).slice(0, 6);
    let grid = null;
    for (const u of near) for (const v of near) {
      if (u.dx * v.dy - u.dy * v.dx < 0.5 * u.d * v.d || u.d > 2.2 * v.d || v.d > 2.2 * u.d) continue;
      const g = lattice(cand, a, u, v); g.cost *= 0.6 + 0.4 * (u.dx * v.dy - u.dy * v.dx) / (u.d * v.d); // a diagonal reading fits the same markers, so prefer square-on
      if (!grid || g.cost > grid.cost) grid = g;
    }
    if (grid?.at.size >= 5) out.push(grid);
  }
  return out;
}
const key = (i, j) => (i + 50) * 100 + j + 50, turn = (k, r) => { let i = Math.floor(k / 100) - 50, j = (k % 100) - 50; for (; r; r--) [i, j] = [-j, i]; return [i, j]; };
function lattice(cand, a, u, v) {
  const at = new Map([[key(0, 0), { x: a.x, y: a.y, u: [u.dx, u.dy], v: [v.dx, v.dy] }]]), queue = [[0, 0]], used = new Set([a]); let cost = 0;
  while (queue.length) {
    const [i, j] = queue.shift(), p = at.get(key(i, j));
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const k = key(i + di, j + dj); if (at.has(k) || Math.abs(i + di) > 12 || Math.abs(j + dj) > 12) continue;
      const step = di ? p.u : p.v, g = di || dj, x = p.x + g * step[0], y = p.y + g * step[1], len = Math.hypot(...step); let hit = null, d0 = len * 0.16;
      for (const c of cand) { if (used.has(c)) continue; const d = Math.hypot(c.x - x, c.y - y); if (d < d0) { d0 = d; hit = c; } }
      if (!hit) continue; used.add(hit); cost += 1 - d0 / len / 0.16;
      const now = [(hit.x - p.x) * g, (hit.y - p.y) * g]; at.set(k, { x: hit.x, y: hit.y, u: di ? now : p.u, v: di ? p.v : now }); queue.push([i + di, j + dj]);
    }
  }
  return { at, cost };
}
const RING = PLACE_RING.map(([x, y]) => (y + 5) * 11 + x + 5), RINGS = PLACE.map((p) => { const r = RING.map((i) => p[i]), m = r.reduce((a, b) => a + b) / 40; const sd = Math.sqrt(r.reduce((a, b) => a + (b - m) ** 2, 0)); return r.map((v) => (v - m) / sd); });
function locate(im, { at: grid }) {
  const sums = new Map();
  for (const [k, p] of grid) for (let r = 0; r < 4; r++) {
    let u = p.u, v = p.v; for (let q = 0; q < r; q++) [u, v] = [[-v[0], -v[1]], u]; // page axes after r quarter turns
    const z = PLACE_RING.map(([x, y]) => -at(im, p.x + (x * u[0] + y * v[0]) / T, p.y + (x * u[1] + y * v[1]) / T)), m = z.reduce((a, b) => a + b) / 40, sd = Math.sqrt(z.reduce((a, b) => a + (b - m) ** 2, 0)) + 20;
    const [i, j] = turn(k, r);
    for (let n = 0; n < NODES; n++) { let s = 0; const R = RINGS[n]; for (let q = 0; q < 40; q++) s += (z[q] - m) * R[q]; const id = r + 4 * key((n % (COLS + 1)) - i, Math.floor(n / (COLS + 1)) - j); sums.set(id, (sums.get(id) ?? 0) + s / sd); }
  }
  let s = 0, next = 0, id = 0; for (const [i, v] of sums) if (v > s) { next = s; s = v; id = i; } else if (v > next) next = v;
  const k = Math.floor(id / 4); return { s, next, r: id % 4, dc: Math.floor(k / 100) - 50, dr: (k % 100) - 50 };
}
// Follow the page outwards from one known marker. Returns picture positions of all markers found.
const track = (im, hint) => follow(im, hint, []);
function follow(im, hint, cand) {
  let pos = new Map(); const tried = new Map();
  if (hint) { let ok = 0; for (const n of hint.keys()) { const h = localMap(hint, n), r = h && refine(im, h, n, 1.6); if (r && r.s > 0.6) { pos.set(n, r.p); ok++; } } if (ok < 4) pos.clear(); }
  if (!pos.size) {
    const fix = firstFix(im, cand ?? candidates(im)); if (!fix) return null;
    for (const n of fix.keys()) { const h = localMap(fix, n), r = h && refine(im, h, n, 1.6); if (r && r.s > 0.45) pos.set(n, r.p); }
    if (pos.size < 4) return null;
  }
  for (let grew = true; grew;) {
    grew = false;
    for (const n of [...pos.keys()]) {
      const c = n % (COLS + 1), r = Math.floor(n / (COLS + 1));
      for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const cc = c + dc, rr = r + dr, i = rr * (COLS + 1) + cc;
        if (cc < 0 || rr < 0 || cc > COLS || rr > ROWS || pos.has(i) || (tried.get(i) ?? 0) >= pos.size) continue;
        const map = localMap(pos, i); if (!map) continue;
        tried.set(i, pos.size + 3); const [nx, ny] = nodeAt(i), [x, y] = map(nx + 0.5, ny + 0.5);
        if (!(x > 4 && y > 4 && x < im.width - 4 && y < im.height - 4)) continue;
        const f = refine(im, map, i, pos.size < 6 ? 4 : 2.4); if (f && f.s > 0.45) { pos.set(i, f.p); grew = true; }
      }
    }
  }
  return pos.size >= 4 ? pos : null;
}
// How well the place patterns alone match, about 0 for the wrong page size and up to 1. The solid marker centres look
// the same on every size, so they are left out.
function fit(im, pos) {
  let sum = 0, n = 0;
  for (const i of pos.keys()) {
    const map = localMap(pos, i); if (!map) continue; const [nx, ny] = nodeAt(i), z = PLACE_RING.map(([x, y]) => -at(im, ...map(nx + x + 0.5, ny + y + 0.5)));
    const m = z.reduce((a, b) => a + b) / 40, sd = Math.sqrt(z.reduce((a, b) => a + (b - m) ** 2, 0)); let s = 0; for (let q = 0; q < 40; q++) s += (z[q] - m) * RINGS[i][q]; sum += s / (sd + 5); n++;
  }
  return n ? sum / n : 0;
}
function localMap(pos, n, count = 8) { // from the nearest known markers
  const c = n % (COLS + 1), r = Math.floor(n / (COLS + 1));
  const l = [...pos.keys()].map((i) => [Math.hypot((i % (COLS + 1)) - c, Math.floor(i / (COLS + 1)) - r), i]).sort((a, b) => a[0] - b[0]).slice(0, count).map((v) => v[1]);
  const cs = new Set(l.map((i) => i % (COLS + 1))), rs = new Set(l.map((i) => Math.floor(i / (COLS + 1)))); if (l.length < 4 || cs.size < 2 || rs.size < 2) return null;
  return homography(l.map((i) => { const [x, y] = nodeAt(i); return [x + 0.5, y + 0.5]; }), l.map((i) => pos.get(i)));
}

// ---------- step 3: how dark is each square, and how sure are we? ----------
const S = T + 13, P = 2, Q = S + 2 * P, TAPS = 26;
const known = (() => { // fixed squares within a cell, by offset from its top left marker's corner
  const l = []; for (const [k, ox, oy] of [[0, 0, 0], [1, T, 0], [2, 0, T], [3, T, T]]) OFF.forEach(([x, y], i) => l.push([(oy + 6 + y) * S + ox + 6 + x, k, i])); return l;
})();
// Adds this picture's evidence to `dark` (one number per square; > 0 dark). Returns { cells, tag scores }
function addEvidence(im, pos, dark, { cap = 7, trust = 0.7 } = {}) {
  const g = new Float32Array(Q * Q), z = new Float32Array(Q * Q), I = new Float64Array((Q + 1) * (Q + 1)), J = new Float64Array((Q + 1) * (Q + 1)), row = new Float64Array(TAPS), val = new Float32Array(S * S), tagSum = new Float32Array(NODES * 48), tagN = new Uint8Array(NODES); let cells = 0, sure = 0;
  const seen = new Map();
  for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
    const n0 = r * (COLS + 1) + c, ids = [n0, n0 + 1, n0 + COLS + 1, n0 + COLS + 2], have = ids.filter((i) => pos.has(i)); if (have.length < 2) continue;
    let map; const x0 = c * T, y0 = r * T;
    if (have.length === 4) { const f = ids.map((i) => { const [x, y] = nodeAt(i); return [x + 0.5, y + 0.5]; }); map = homography(f, ids.map((i) => pos.get(i))); } else map = localMap(pos, ids.find((i) => !pos.has(i)), 6);
    if (!map) continue;
    const inside = new Uint8Array(Q * Q); let any = 0;
    for (let y = 0; y < Q; y++) for (let x = 0; x < Q; x++) { const [a, b] = map(x0 + x - P + 0.5, y0 + y - P + 0.5), o = y * Q + x; g[o] = at(im, a, b); if (a > 2 && b > 2 && a < im.width - 2 && b < im.height - 2) { inside[o] = 1; any++; } }
    if (any < Q * Q * 0.15) continue;
    for (let y = 0; y < Q; y++) for (let x = 0, s = 0, t = 0; x < Q; x++) { const v = g[y * Q + x]; s += v; t += v * v; I[(y + 1) * (Q + 1) + x + 1] = I[y * (Q + 1) + x + 1] + s; J[(y + 1) * (Q + 1) + x + 1] = J[y * (Q + 1) + x + 1] + t; }
    const box = (M, a, b, e, f) => M[f * (Q + 1) + e] - M[b * (Q + 1) + e] - M[f * (Q + 1) + a] + M[b * (Q + 1) + a];
    for (let y = 0; y < Q; y++) for (let x = 0; x < Q; x++) { const a = Math.max(0, x - 5), b = Math.max(0, y - 5), e = Math.min(Q, x + 6), f = Math.min(Q, y + 6), k = (e - a) * (f - b), m = box(I, a, b, e, f) / k, sd = Math.sqrt(Math.max(0, box(J, a, b, e, f) / k - m * m)); z[y * Q + x] = (g[y * Q + x] - m) / (sd + 3); }
    const fill = (i) => { const o = (((i / S) | 0) + P) * Q + (i % S) + P; let k = 0; for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) row[k++] = z[o + y * Q + x]; row[25] = 1; };
    const ok = (i) => inside[(((i / S) | 0) + P) * Q + (i % S) + P];
    const learn = (list, want, ridge) => { const A = Array.from({ length: TAPS }, () => new Float64Array(TAPS)), b = new Float64Array(TAPS); for (const i of list) { fill(i); const d = want(i); for (let p = 0; p < TAPS; p++) { const f = row[p], q = A[p]; b[p] += f * d; for (let k = p; k < TAPS; k++) q[k] += f * row[k]; } } for (let p = 0; p < TAPS; p++) { A[p][p] += ridge; for (let k = 0; k < p; k++) A[p][k] = A[k][p]; } return solve(A, b); };
    const apply = (list, w) => { for (const i of list) { fill(i); let s = 0; for (let p = 0; p < TAPS; p++) s += row[p] * w[p]; val[i] = s; } };
    const fixed = new Map(); for (const [i, k, j] of known) if (ok(i) && pos.has(ids[k])) fixed.set(i, PLACE[ids[k]][j]); if (fixed.size < 60) continue;
    const quarters = [[], [], [], []]; for (let i = 0; i < S * S; i++) if (ok(i)) quarters[(i % S < S / 2 ? 0 : 1) + (i < (S >> 1) * S ? 0 : 2)].push(i);
    let w = learn([...fixed.keys()], (i) => fixed.get(i), 12); if (!w) continue;
    for (const l of quarters) apply(l, w);
    for (let k = 0; k < 2; k++) for (const l of quarters) { if (l.length < 200) continue; const some = l.filter((i) => i % 3 === k || fixed.has(i)); w = learn(some, (i) => fixed.get(i) ?? Math.max(-1, Math.min(1, val[i] * 1.6)), 6); if (w) apply(l, w); }
    cells++;
    for (const l of quarters) { // turn values into odds. Two humps at +-m with spread s; the fixed squares keep it honest
      if (l.length < 60) continue; let a = 0, b = 0, e = 0, n = 0; for (const i of l) { const v = Math.abs(val[i]); a += v; b += v * v; if (fixed.has(i)) { n++; if (val[i] * fixed.get(i) < 0) e++; } }
      a /= l.length; b /= l.length; let m2 = Math.max(0.02, 2 * a * a - b * 0.999); // rough split of centre and spread
      m2 = Math.min(m2, a * a); const s2 = Math.max(0.01, b - m2), wrong = (e + 0.5) / (n + 1), odds = Math.log((1 - wrong) / wrong) + 2.2; // no more certain than the fixed squares allow
      const gain = (2 * Math.sqrt(m2)) / s2; sure += l.length * Math.min(1, gain * a / 6);
      for (const i of l) {
        const x = i % S, y = (i / S) | 0, o = (y0 + y) * W + x0 + x, v = Math.max(-Math.min(cap, odds), Math.min(Math.min(cap, odds), gain * val[i])) * trust;
        // cells overlap along markers' edges: keep the first answer only
        if (!reserved[o]) { if (!((x >= T && c < COLS - 1) || (y >= T && r < ROWS - 1)) ) dark[o] += v; }
      }
    }
    ids.forEach((n, k) => { if (!pos.has(n)) return; const ox = (k & 1) * T + 6, oy = (k >> 1) * T + 6; TAG_RING.forEach(([x, y], j) => { const i = (oy + y) * S + ox + x; if (ok(i)) tagSum[n * 48 + j] = val[i]; }); });
  }
  const tags = TAGS.map((t) => { let s = 0; for (let i = 0; i < tagSum.length; i++) s += tagSum[i] * t[i % 48]; return s; }); let tag = 0, second = 1; for (let i = 0; i < 256; i++) if (tags[i] > tags[tag]) tag = i; second = tag === 0 ? 1 : 0; for (let i = 0; i < 256; i++) if (i !== tag && tags[i] > tags[second]) second = i;
  return { cells, tag, margin: tags[tag] / Math.max(1e-6, tags[second]) };
}

return { follow, track, fit, addEvidence };
}
