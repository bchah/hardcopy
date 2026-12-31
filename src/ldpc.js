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
// llr > 0 means the bit is probably 0. Layered normalised min-sum. Returns bits, or null if it does not settle.
// hint, if given, receives what the checks say about each bit beyond what the bit said itself.
export function decode({ n, m, start, vars }, llr, rounds = 60, hint) {
  const q = Float32Array.from(llr), msg = new Float32Array(vars.length), tmp = new Float32Array(64);
  for (let it = 0; it < rounds; it++) {
    let bad = 0;
    for (let c = 0; c < m; c++) {
      const a = start[c], b = start[c + 1]; let m1 = 1e9, m2 = 1e9, at = -1, neg = 0, par = 0;
      for (let e = a; e < b; e++) {
        if (q[vars[e]] < 0) par ^= 1;
        const x = q[vars[e]] - msg[e], y = x < 0 ? -x : x; tmp[e - a] = x;
        if (x < 0) neg ^= 1;
        if (y < m1) { m2 = m1; m1 = y; at = e; } else if (y < m2) m2 = y;
      }
      bad += par; m1 *= 0.8; m2 *= 0.8;
      for (let e = a; e < b; e++) { const x = tmp[e - a], y = e === at ? m2 : m1, s = (x < 0) !== (neg === 1) ? -y : y; msg[e] = s; q[vars[e]] = x + s; }
    }
    if (!bad || it === rounds - 1) {
      if (hint) for (let i = 0; i < n; i++) hint[i] = q[i] - llr[i];
      if (bad) break;
      const out = new Uint8Array(n); for (let i = 0; i < n; i++) out[i] = q[i] < 0 ? 1 : 0; return out;
    }
  }
  return null;
}
