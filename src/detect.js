// How dark is each square, judged from several pictures of one page at once? Blur spreads every square over its
// neighbours. For each picture and each cell between markers this learns the blur (how much of each of the 25 squares
// around shows in one), then takes the neighbours back out, several times over as the guesses improve. Adding up what
// all pictures say before taking the blur out beats judging each picture alone: noise averages away, and pictures
// smeared in different directions fill in for each other.
import { T, SURE, layout, trust, told, agreed } from './page.js';
import { kernels } from './simd.js';
export const MOST = 6; // pictures used at once
const LAGS = []; for (let y = 0; y <= 4; y++) for (let x = -4; x <= 4; x++) if (y || x >= 0) LAGS.push([x, y]); // half of 9 x 9, the rest mirrors it
const lagAt = (x, y) => (y < 0 || (!y && x < 0) ? (x = -x, y = -y) : 0, y ? 5 + (y - 1) * 9 + x + 4 : x);
const PAIR = Uint8Array.from({ length: 625 }, (_, i) => { const j = (i / 25) | 0, k = i % 25; return lagAt((k % 5) - (j % 5), ((k / 5) | 0) - ((j / 5) | 0)); }); // between any two of the 25
const SELF = LAGS.map(([a, b]) => { const o = []; for (let y = -4; y + b <= 4; y++) for (let c = Math.max(-4, -4 - a); c <= 4 && c + a <= 4; c++) o.push(lagAt(c, y), lagAt(c + a, y + b)); return Uint8Array.from(o); });

// Solves A x = b for a symmetric positive A (n x n, row by row), in place
function solve(A, b, n) {
  for (let i = 0; i < n; i++) for (let j = 0; j <= i; j++) {
    let s = A[i * n + j]; for (let k = 0; k < j; k++) s -= A[i * n + k] * A[j * n + k];
    if (i === j) { if (!(s > 1e-9)) return false; A[i * n + i] = 1 / Math.sqrt(s); } else A[i * n + j] = s * A[j * n + j];
  }
  for (let i = 0; i < n; i++) { let s = b[i]; for (let k = 0; k < i; k++) s -= A[i * n + k] * b[k]; b[i] = s * A[i * n + i]; }
  for (let i = n - 1; i >= 0; i--) { let s = b[i]; for (let k = i + 1; k < n; k++) s -= A[k * n + i] * b[k]; b[i] = s * A[i * n + i]; }
  return true;
}
const TANH = Float32Array.from({ length: 4096 }, (_, i) => Math.tanh(i / 128)), tanh = (v) => (v < 0 ? -TANH[Math.min(4095, (v * -128 + 0.5) | 0)] : TANH[Math.min(4095, (v * 128 + 0.5) | 0)]);
const RIDGE = 1000, UNSURE = 0.6; // how strongly a cell's blur leans towards the whole picture's, and how much of the doubt about the squares counts when learning it
const cache = new Map();
export const detector = (name) => cache.get(name) ?? cache.set(name, build(layout(name))).get(name);
export function build(l, plain) {
  const { W, H, cols, rows, nodes, place, nodeAt } = l, P = 2, S = (W + 8) & ~3, NP = S * (H + 4), tiles = cols * rows; // two squares of white paper all round, a few more on the right
  const { data, conv, dot } = kernels(NP * (4 + MOST) + 32, plain), arr = (k) => data.subarray(k * NP, (k + 1) * NP), REST = NP, SUM = 2 * NP, TMP = 3 * NP, TAPS = (4 + MOST) * NP;
  const x = arr(0), rest = arr(1), sum = arr(2), tmp = arr(3), taps = data.subarray(TAPS, TAPS + 25); // x: best guess of every square, 1 dark to -1 light
  const FIXED = new Float32Array(NP).fill(l.photo ? 0 : -1); // squares known beforehand, 0 = data
  for (let y = 0; y < H; y++) FIXED.fill(0, (y + P) * S + P, (y + P) * S + P + W);
  for (let n = 0; n < nodes; n++) { const [nx, ny] = nodeAt(n); for (let y = -5; y <= 5; y++) for (let a = -5; a <= 5; a++) FIXED[(ny + y + P) * S + nx + a + P] = place[n][(y + 5) * 11 + a + 5]; }
  const area = Array.from({ length: tiles }, (_, t) => { const c = t % cols, r = (t / cols) | 0, w = c < cols - 1 ? T : W - c * T, h = r < rows - 1 ? T : H - r * T; return { o: (r * T + P) * S + c * T + P, i: r * T * W + c * T, w, h, w4: (w + 15) & ~15 }; }); // o: with the white edge, i: without
  const A = new Float64Array(625), lags = new Float64Array(41), m = new Float64Array(25), known = new Float32Array(NP), RUN = new Float64Array((S + 1) * (H + 5)), CNT = new Int32Array((S + 1) * (H + 5));
  // One picture, as kept for later: brightness of each square against its surroundings, -128 = not in view
  const picture = ({ z, seen }) => { const q = new Int8Array(W * H); for (let i = 0; i < q.length; i++) q[i] = seen[i] ? Math.max(-120, Math.min(120, Math.round(z[i] * 40))) : -128; return { q, n: 1 }; }; // n: how many pictures are in it

  // Several pictures as at most `most`: the two blurred most alike become one, their mean, and each still answers for
  // squares that the other does not show. use, blur: from detect()
  function merge({ pics, use, blur }, most) {
    pics = [...pics]; use = [...use]; blur = blur.map((b) => { const s = Math.hypot(...b) || 1; return b.map((v) => v / s); });
    while (pics.length > most) {
      let near = Infinity, i = 0, j = 1; for (let a = 0; a < pics.length; a++) for (let b = a + 1; b < pics.length; b++) { let d = 0; for (let k = 0; k < 25; k++) d += (blur[a][k] - blur[b][k]) ** 2; if (d < near) { near = d; i = a; j = b; } }
      const u = use[i] / (use[i] + use[j]) || 0.5, A = pics[i], B = pics[j], q = A.q.map((v, k) => (v === -128 ? B.q[k] : B.q[k] === -128 ? v : Math.round(v * u + B.q[k] * (1 - u))));
      pics[i] = { q, n: A.n + B.n, fit: Math.max(A.fit, B.fit) }; blur[i] = blur[i].map((v, k) => v * u + blur[j][k] * (1 - u)); use[i] += use[j]; for (const l of [pics, use, blur]) l.splice(j, 1);
    }
    return { pics, use, blur };
  }

  // pics: from picture(). hint, sure: from readBlocks(). Returns { dark: evidence for every square, > 0 dark, as honest
  // odds, use: how much each picture adds, blur: of each picture, from the round that told most }
  function detect(pics, { start, hint, sure } = {}, rounds = 10) {
    pics = pics.slice(0, MOST); const n = pics.length, dark = new Float32Array(W * H), any = new Uint8Array(W * H), seen = pics.map(() => new Float32Array(tiles)); let best = { have: -1 }, was = 0;
    for (let f = 0; f < n; f++) for (let t = 0, z = arr(4 + f).fill(0); t < tiles; t++) { const { w, h, o, i } = area[t]; let c = 0; for (let y = 0; y < h; y++) for (let a = 0, p = o + y * S, q = i + y * W; a < w; a++, p++, q++) if (pics[f].q[q] !== -128) { z[p] = pics[f].q[q] / 40 || 1e-9; c++; } seen[f][t] = c / (w * h); }
    for (let t = 0; t < tiles; t++) { let top = 0; for (const s of seen) top = Math.max(top, s[t]); for (const s of seen) if (s[t] < 0.9 * top || s[t] < 0.05) s[t] = 0; } // where the edge of a picture cuts through a cell, others may show all of it
    x.set(FIXED); known.set(FIXED);
    for (let t = 0; t < tiles; t++) { const { w, h, o, i } = area[t]; for (let y = 0; y < h; y++) for (let a = 0, p = o + y * S, q = i + y * W; a < w; a++, p++, q++) { let s = 0, c = 0; for (let f = 0; f < n; f++) { const z = seen[f][t] && data[(4 + f) * NP + p]; if (z) { s -= z; c++; } } if (c) any[q] = 1; known[p] = FIXED[p] || (sure ? sure[q] : 0); x[p] = known[p] || tanh((start ? start[q] / 2 : c ? s / c : 0) + (hint ? hint[q] / 2 : 0)); } }
    for (let round = 0; round < rounds; round++) {
      const auto = new Float64Array(tiles * 41), doubt = new Float64Array(tiles), power = new Float64Array(tiles * 41);
      for (let t = 0; t < tiles; t++) { const { o, w, h, w4 } = area[t]; for (let k = 0; k < 41; k++) auto[t * 41 + k] = dot(o, o + LAGS[k][1] * S + LAGS[k][0], w4, h, S); doubt[t] = 1 - dot(o, o, w4, h, S) / (w4 * h); }
      sum.fill(0); const use = pics.map(() => 0), blur = [];
      for (let f = 0; f < n; f++) blur[f] = look(f, seen[f], auto, doubt, power, use, round);
      // best weights for reading one square from the 25 around it, given how unsure its neighbours still are
      for (let t = 0; t < tiles; t++) {
        const p = power.subarray(t * 41, t * 41 + 41), D = doubt[t]; if (!p[0]) continue;
        for (let k = 0; k < 41; k++) { const s = SELF[k]; let v = 0; for (let j = 0; j < s.length; j += 2) v += p[s[j]] * p[s[j + 1]]; lags[k] = D * v + p[k]; }
        const weigh = (ease) => { for (let j = 0; j < 25; j++) { m[j] = p[PAIR[300 + j]]; for (let k = 0; k <= j; k++) A[j * 25 + k] = lags[PAIR[j * 25 + k]] - D * p[PAIR[300 + j]] * p[PAIR[300 + k]]; A[j * 26] += ease * p[0]; } return solve(A, m, 25); };
        if (!(weigh(0.003) || weigh(0.1) || weigh(1))) continue; let gain = 0; for (let j = 0; j < 25; j++) gain += m[j] * p[PAIR[300 + j]];
        const { o, i, w, h, w4 } = area[t]; taps.set(m); conv(TMP + o, SUM + o, TAPS, w4, h, S, 0);
        for (let y = 0; y < h; y++) for (let a = 0, p = o + y * S, q = i + y * W; a < w; a++, p++, q++) if (any[q] && !known[p]) { const v = 2 * (tmp[p] + gain * x[p]); dark[q] = v > 12 ? 12 : v < -12 ? -12 : v || 1e-6; }
      }
      if (l.mate) for (let i = 0; i < dark.length; i++) { const m = l.mate[i]; if (m > i) { const v = Math.max(-12, Math.min(12, dark[i] - dark[m])); dark[i] = v; dark[m] = -v; } }
      const scale = trust(l, dark) || 0.7, a = Math.max(0.1, scale) / 2, both = agreed(l, dark); let open = 0, cnt = 0, have = 0;
      for (let y = 0, q = 0; y < H; y++) for (let c = 0, p = (y + P) * S + P; c < W; c++, p++, q++) if (any[q] && !known[p]) { const v = tanh(a * both[q] + (hint ? hint[q] / 2 : 0)); x[p] = v; open += 1 - v * v; have += told(scale * dark[q]); cnt++; }
      if (have > best.have) best = { have, scale, use, blur, dark: dark.slice() };
      if (round && have < was + 0.003 * cnt) break; was = have; // going on for too long, it starts to believe its own mistakes
      if (open < (round > 1 ? 0.2 : 0.03) * cnt) break; // clear enough
    }
    for (let i = 0, d = best.dark; i < d.length; i++) d[i] = sure?.[i] ? sure[i] * (SURE + 1) : d[i] * best.scale;
    return best;
  }
  // Learn one picture's blur, then add up in `sum` what it says about each square beyond the present guess, and in
  // `power` how strongly every pair of squares shows in that
  function look(f, seen, auto, doubt, power, use, round) {
    const Z = (4 + f) * NP, z = arr(4 + f), cross = new Float64Array(tiles * 25), page = new Float64Array(25), whole = new Float64Array(41), e = new Float64Array(tiles); let D = 0, E = 0;
    const fit = (b, base, lean, D) => { for (let j = 0; j < 25; j++) { for (let k = 0; k <= j; k++) A[j * 25 + k] = lags[PAIR[j * 25 + k]]; A[j * 26] += D + lean; if (base) b[j] += lean * base[j]; } return solve(A, b, 25); };
    for (let t = 0; t < tiles; t++) {
      if (!seen[t]) continue; const { o, w, h, w4 } = area[t]; for (let k = 0; k < 25; k++) page[k] += cross[t * 25 + k] = dot(Z + o, o + (((k / 5) | 0) - 2) * S + (k % 5) - 2, w4, h, S);
      for (let k = 0; k < 41; k++) whole[k] += seen[t] * auto[t * 41 + k]; D += UNSURE * doubt[t] * seen[t] * w * h;
    }
    lags.set(whole); if (!fit(page, null, 1e-3, D)) return page.fill(0);
    for (let t = 0; t < tiles; t++) { // the blur of each cell, leaning towards that of the whole picture
      if (!seen[t]) continue; const { o, w, h, w4 } = area[t], b = cross.subarray(t * 25, t * 25 + 25); for (let k = 0; k < 41; k++) lags[k] = seen[t] * auto[t * 41 + k];
      if (!fit(b, page, RIDGE, UNSURE * doubt[t] * seen[t] * w * h)) b.set(page); taps.set(b); conv(REST + o, o, TAPS, w4, h, S, 0);
    }
    for (let p = 0; p < NP; p++) rest[p] = z[p] ? z[p] - rest[p] : 0;
    if (!round) level(z);
    // What is left over is not plain noise, as neighbouring squares share it. rho: how alike they are, by distance
    const rho = new Float64Array(41);
    for (let t = 0; t < tiles; t++) { if (!seen[t]) continue; const { o, w4, h } = area[t]; E += e[t] = dot(REST + o, REST + o, w4, h, S); for (let k = 1; k < 41; k++) rho[k] += dot(REST + o, REST + o + LAGS[k][1] * S + LAGS[k][0], w4, h, S); }
    for (let k = 1; k < 41; k++) rho[k] *= (1 - Math.abs(LAGS[k][0]) / 8) * (1 - LAGS[k][1] / 8); // so that it can always be solved for
    for (let t = 0; t < tiles; t++) {
      if (!seen[t]) continue; const { o, w, h, w4 } = area[t], b = cross.subarray(t * 25, t * 25 + 25), i = 1 / Math.max(0.004, e[t] / (seen[t] * w * h)), c = 1.1 * (1 - 0.5 * doubt[t]) / E; // until the squares are known, part of it is the squares themselves
      for (let j = 0; j < 25; j++) { m[j] = b[j] * i; for (let k = 0; k < j; k++) A[j * 25 + k] = c * rho[PAIR[j * 25 + k]]; A[j * 26] = 1.02; } if (!solve(A, m, 25)) for (let j = 0; j < 25; j++) m[j] = b[j] * i;
      const p = t * 41; let u = 0; for (let j = 0; j < 25; j++) { u += m[j] * b[j]; for (let k = 0; k < 25; k++) power[p + PAIR[j * 25 + k]] += (j === k ? 1 : 0.5) * m[j] * b[k]; }
      use[f] += u * seen[t]; for (let k = 0; k < 25; k++) taps[k] = m[24 - k]; conv(SUM + o, REST + o, TAPS, w4, h, S, 1);
    }
    return page;
  }
  // Light and shade the picture was not levelled for: what is left over should average nothing over any few squares
  function level(z, R = 8) {
    const w = S + 1; for (let y = 0, p = 0; y < H + 4; y++) for (let a = 0, s = 0, c = 0, i = (y + 1) * w + 1; a < S; a++, p++, i++) { if (z[p]) { s += rest[p]; c++; } RUN[i] = RUN[i - w] + s; CNT[i] = CNT[i - w] + c; }
    for (let y = P; y < H + P; y++) for (let a = P, p = y * S + P, i = Math.max(0, y - R) * w, j = Math.min(H + 4, y + R + 1) * w; a < W + P; a++, p++) if (z[p]) { const c = a > R ? a - R : 0, d = a + R < S ? a + R + 1 : S, v = (RUN[j + d] - RUN[i + d] - RUN[j + c] + RUN[i + c]) / (CNT[j + d] - CNT[i + d] - CNT[j + c] + CNT[i + c]); rest[p] -= v; z[p] -= v; }
  }
  return { picture, detect, merge };
}
