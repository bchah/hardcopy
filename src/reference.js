// A complete decoder for one full-page sheet, printed in the recovery guide. test/pages.test.mjs runs this exact text.
export const REFERENCE = `// g[y * W + x] says how dark square (x, y) looks: above 0 dark, below 0 light, 0 unknown.
// Returns the bytes on the sheet, or null if too little of it could be read.
function readSheet(g, W, H, blocks) {
  function random(a) { return function () {
    a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  function swap(a, i, j) { const t = a[i]; a[i] = a[j]; a[j] = t; }
  // 1. Which square holds which bit: all squares outside the markers, shuffled
  const spots = []; let r = random(202);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++)
    if (x % 48 > 12 || y % 48 > 12) spots.push(y * W + x);
  for (let i = spots.length - 1; i > 0; i--) swap(spots, i, Math.floor(r() * (i + 1)));
  // 2. The error correction: each of m checks lists bits that must add up to an even number
  const n = Math.floor(spots.length / blocks / 8) * 8, k = Math.round(n * 0.533 / 8) * 8, m = n - k;
  const heavy = Math.round(k * 0.36), checks = [], ends = []; let edges = 0, at = 0; r = random(7);
  for (let c = 0; c < m; c++) checks.push([]);
  for (let v = 0; v < k; v++) edges += v < heavy ? 8 : 3;
  for (let i = 0; i < edges; i++) ends.push(i % m);
  for (let i = edges - 1; i > 0; i--) swap(ends, i, Math.floor(r() * (i + 1)));
  for (let v = 0; v < k; v++) for (let e = v < heavy ? 8 : 3; e > 0; e--, at++) {
    for (let t = 0; checks[ends[at]].includes(v) && t < 50; t++)
      swap(ends, at, at + Math.floor(r() * (edges - at)));
    checks[ends[at]].push(v); }
  for (let c = 0; c < m; c++) { checks[c].push(k + c); if (c) checks[c].push(k + c - 1); }
  // 3. Undo the mask, repair each block, and collect its bytes (the last 4 of each block are a CRC-32)
  const flip = [], out = []; r = random(303);
  for (let i = 0; i < n * blocks; i++) flip.push(r() < 0.5);
  for (let b = 0; b < blocks; b++) {
    const q = []; let bad = 1;                                  // q above 0: the bit is probably 0
    for (let i = 0, j = b; i < n; i++, j += blocks) q.push(flip[j] ? g[spots[j]] : -g[spots[j]]);
    const notes = checks.map(function (c) { return c.map(function () { return 0; }); });
    for (let round = 0; bad && round < 200; round++) { bad = 0;
      for (let c = 0; c < m; c++) { const x = checks[c].map(function (v, i) { return q[v] - notes[c][i]; });
        let odd = 0, sign = 1, low = 1e9, next = 1e9, who = -1;
        for (let i = 0; i < x.length; i++) { const s = Math.abs(x[i]); if (q[checks[c][i]] < 0) odd ^= 1;
          if (x[i] < 0) sign = -sign;
          if (s < low) { next = low; low = s; who = i; } else if (s < next) next = s; }
        bad += odd;
        for (let i = 0; i < x.length; i++) { const own = x[i] < 0 ? -1 : 1;
          notes[c][i] = 0.8 * sign * own * (i === who ? next : low);
          q[checks[c][i]] = x[i] + notes[c][i]; } } }
    if (bad) return null;
    for (let i = 0; i < k - 32; i += 8) { let byte = 0;
      for (let j = 0; j < 8; j++) byte = byte * 2 + (q[i + j] < 0 ? 1 : 0);
      out.push(byte); } }
  return out.slice(2, 2 + out[0] * 256 + out[1]);
}`;
// The same for a page hidden in a photo: squares come in pairs, markers are one square wider, there is more repair data,
// and every bit may be there several times
export const photoReference = (copies) => [
  ['  // 1. Which', `  const second = (x, y) => (x >> 1) + (y >> 1) & 1 ? y & 1 : x & 1;      // squares come in pairs: 2nd of its pair?
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (!second(x, y))
    g[y * W + x] -= g[(x >> 1) + (y >> 1) & 1 ? (y + 1) * W + x : y * W + x + 1];
  // 1. Which`],
  ['if (x % 48 > 12 || y % 48 > 12)', 'if ((x % 48 > 13 || y % 48 > 13) && !second(x, y))'],
  ['0.533', '0.4'],
  ...(copies > 1 ? [
    ['spots.length / blocks / 8', `spots.length / blocks / ${copies} / 8`],
    ['i < n * blocks; i++', `i < n * blocks * ${copies}; i++`],
    ['const q = []; let bad = 1;                                  // q', `const q = Array(n).fill(0); let bad = 1;   // every bit is there ${copies} times. q`],
    ['i < n; i++, j += blocks) q.push(flip[j] ? g[spots[j]] : -g[spots[j]]);', `i < n * ${copies}; i++, j += blocks) q[i % n] += flip[j] ? g[spots[j]] : -g[spots[j]];`],
  ] : []),
].reduce((s, [a, b]) => { if (!s.includes(a)) throw new Error(a); return s.replace(a, () => b); }, REFERENCE);
