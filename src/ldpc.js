import { kernels } from './simd.js';
// Error correction for a whole page: an irregular repeat-accumulate LDPC code, decoded from soft values.
// Every square adds evidence, however weak, instead of being judged right or wrong on its own.
export function rng(seed) { // mulberry32
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export function makeCode(n, k, seed = 7) {
  const m = n - k, r = rng(seed), heavy = Math.round(k * 0.36), rows = Array.from({ length: m }, () => []);
  const sockets = [];
  let edges = 0; for (let v = 0; v < k; v++) edges += v < heavy ? 8 : 3;
  for (let i = 0; i < edges; i++) sockets.push(i % m);
  for (let i = edges - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [sockets[i], sockets[j]] = [sockets[j], sockets[i]]; }
  for (let v = 0, at = 0; v < k; v++) for (let d = v < heavy ? 8 : 3, e = 0; e < d; e++, at++) {
    // swap away a repeated check for the same bit
    for (let tries = 0; rows[sockets[at]].includes(v) && tries < 50; tries++) { const j = at + Math.floor(r() * (edges - at)); [sockets[at], sockets[j]] = [sockets[j], sockets[at]]; }
    rows[sockets[at]].push(v);
  }
  const start = new Int32Array(m + 1), list = [];
  rows.forEach((row, c) => { row.push(k + c); if (c) row.push(k + c - 1); list.push(...row); start[c + 1] = list.length; });
  return { n, k, m, start, vars: Int32Array.from(list) };
}
export function encode({ n, k, m, start, vars }, info) {
  const out = new Uint8Array(n); out.set(info);
  for (let c = 0; c < m; c++) { let p = 0; for (let e = start[c]; e < start[c + 1]; e++) if (vars[e] !== k + c) p ^= out[vars[e]]; out[k + c] = p; }
  return out;
}
// Layered normalised min-sum, for several codewords, four at a time. llr > 0 means the bit is probably 0. Returns
// { bits, hint } for each: bits, or null if it does not settle; hint, if wanted, is what the checks say about every bit
// beyond what the bit said itself.
export function decodeAll(code, llrs, rounds = 60, wantHint = false) {
  const { n, m, start, vars } = code, k = (code.work ??= prepare(code)), { data, q, msg, bad } = k, out = [];
  for (let at = 0; at < llrs.length; at += 4) {
    const four = llrs.slice(at, at + 4), done = four.map(() => false); let best = Infinity, since = 0;
    for (let i = 0; i < n; i++) for (let b = 0; b < 4; b++) data[q + i * 4 + b] = b < four.length ? four[b][i] : 1;
    data.fill(0, msg, msg + vars.length * 4);
    for (let it = 0; it < rounds; it++) {
      k.checks(k.sizes * 4, k.list * 4, msg * 4, q * 4, m, bad * 4, 0.8);
      let left = 0; for (let b = 0; b < four.length; b++) { const c = k.ints[bad + b]; done[b] = !c; left += c; }
      if (!left) break; if (left < best * 0.995) { best = left; since = it; } else if (it - since > 12) break; // no longer getting anywhere
    }
    four.forEach((llr, b) => {
      const r = { bits: null, hint: null }; out.push(r);
      if (done[b]) { r.bits = new Uint8Array(n); for (let i = 0; i < n; i++) r.bits[i] = data[q + i * 4 + b] < 0 ? 1 : 0; }
      if (wantHint) { r.hint = new Float32Array(n); for (let i = 0; i < n; i++) r.hint[i] = data[q + i * 4 + b] - llr[i]; }
    });
  }
  return out;
}
function prepare({ n, m, start, vars }) {
  const q = 0, msg = n * 4, bad = msg + vars.length * 4, sizes = bad + 4, list = sizes + m, k = kernels(list + vars.length), ints = new Int32Array(k.data.buffer);
  for (let c = 0; c < m; c++) ints[sizes + c] = start[c + 1] - start[c];
  for (let e = 0; e < vars.length; e++) ints[list + e] = vars[e] * 16;
  return { ...k, q, msg, bad, sizes, list, ints };
}
