// Hardcopy format v1: pack files -> container -> shards (with spares), and back. A shard is the content of one QR
// code, or of one whole full-page sheet.
import { deflateSync, inflateSync, strToU8, strFromU8 } from 'fflate';

export const PREFIX = 'HCP1:';
const OLD_PREFIX = 'HC1:'; // first prototype sheets; dropped because EU COVID certificates use it too
export const OVERHEAD = 21; // 17 byte header + 4 byte CRC
export const MAX_CODES = 20000;

// ---------- hashes ----------
const CRC = new Uint32Array(256).map((_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
export function crc32(b) {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// Own SHA-256 because crypto.subtle is missing on plain-http pages.
const K256 = [], H256 = [];
for (let n = 2; K256.length < 64; n++) {
  let prime = true;
  for (let d = 2; d * d <= n; d++) if (n % d === 0) { prime = false; break; }
  if (!prime) continue;
  const frac = (x) => ((x - Math.floor(x)) * 2 ** 32) | 0;
  if (H256.length < 8) H256.push(frac(Math.sqrt(n)));
  K256.push(frac(Math.cbrt(n)));
}
export function sha256(msg) {
  const len = msg.length, total = ((len + 8) >> 6 << 6) + 64;
  const buf = new Uint8Array(total);
  buf.set(msg); buf[len] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setUint32(total - 8, Math.floor(len / 0x20000000)); dv.setUint32(total - 4, (len << 3) >>> 0);
  const h = Int32Array.from(H256), w = new Int32Array(64);
  const rr = (x, n) => (x >>> n) | (x << (32 - n));
  for (let o = 0; o < total; o += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getInt32(o + i * 4);
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15], b = w[i - 2];
      w[i] = (w[i - 16] + (rr(a, 7) ^ rr(a, 18) ^ (a >>> 3)) + w[i - 7] + (rr(b, 17) ^ rr(b, 19) ^ (b >>> 10))) | 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const t1 = (hh + (rr(e, 6) ^ rr(e, 11) ^ rr(e, 25)) + ((e & f) ^ (~e & g)) + K256[i] + w[i]) | 0;
      const t2 = ((rr(a, 2) ^ rr(a, 13) ^ rr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      hh = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    [a, b, c, d, e, f, g, hh].forEach((v, i) => { h[i] = (h[i] + v) | 0; });
  }
  const out = new Uint8Array(32), od = new DataView(out.buffer);
  h.forEach((v, i) => od.setInt32(i * 4, v));
  return out;
}
export const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('').toUpperCase();

// ---------- base45 (RFC 9285): bytes as QR "alphanumeric" text ----------
const B45 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';
export function b45encode(b) {
  let s = '';
  for (let i = 0; i < b.length; i += 2) {
    if (i + 1 < b.length) {
      const n = b[i] * 256 + b[i + 1];
      s += B45[n % 45] + B45[Math.floor(n / 45) % 45] + B45[Math.floor(n / 2025)];
    } else s += B45[b[i] % 45] + B45[Math.floor(b[i] / 45)];
  }
  return s;
}
export function b45decode(s) {
  if (s.length % 3 === 1) return null;
  const out = new Uint8Array(Math.floor(s.length / 3) * 2 + (s.length % 3 ? 1 : 0));
  let o = 0;
  for (let i = 0; i < s.length; i += 3) {
    const c = B45.indexOf(s[i]), d = B45.indexOf(s[i + 1]);
    if (c < 0 || d < 0) return null;
    if (i + 2 < s.length) {
      const e = B45.indexOf(s[i + 2]), n = c + d * 45 + e * 2025;
      if (e < 0 || n > 65535) return null;
      out[o++] = n >> 8; out[o++] = n & 255;
    } else {
      const n = c + d * 45;
      if (n > 255) return null;
      out[o++] = n;
    }
  }
  return out;
}
export const bytesForChars = (chars) => Math.floor(chars / 3) * 2 + (chars % 3 === 2 ? 1 : 0);

// ---------- GF(256), polynomial 0x11D ----------
const EXP = new Uint8Array(512), LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = EXP[i + 255] = x; LOG[x] = i;
  x <<= 1; if (x & 256) x ^= 0x11d;
}
const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);
const inv = (a) => EXP[255 - LOG[a]];
const coef = (p, d) => inv(p ^ d); // Cauchy matrix: any square part is invertible
function mulAdd(dst, src, c) {
  if (!c) return;
  const lc = LOG[c];
  for (let i = 0; i < src.length; i++) if (src[i]) dst[i] ^= EXP[LOG[src[i]] + lc];
}

// ---------- container ----------
export function pack(files, kind) {
  const manifest = strToU8(JSON.stringify({
    kind, files: files.map((f) => ({ path: f.path, size: f.data.length, ...(f.mtime ? { mtime: f.mtime } : {}) })),
  }));
  const body = new Uint8Array(4 + manifest.length + files.reduce((n, f) => n + f.data.length, 0));
  new DataView(body.buffer).setUint32(0, manifest.length);
  body.set(manifest, 4);
  let o = 4 + manifest.length;
  for (const f of files) { body.set(f.data, o); o += f.data.length; }
  const z = deflateSync(body, { level: body.length > 8e6 ? 6 : 9 });
  const useZ = z.length < body.length, payload = useZ ? z : body;
  const out = new Uint8Array(17 + payload.length);
  out[0] = useZ ? 1 : 0;
  out.set(sha256(body).subarray(0, 16), 1);
  out.set(payload, 17);
  return out;
}
export function unpack(c) {
  if (c[0] > 1) throw new Error('This backup was made by a newer version of Hardcopy.');
  const body = c[0] ? inflateSync(c.subarray(17)) : c.slice(17);
  if (hex(sha256(body).subarray(0, 16)) !== hex(c.subarray(1, 17))) throw new Error('The rebuilt data does not match its checksum.');
  const n = new DataView(body.buffer, body.byteOffset).getUint32(0);
  const m = JSON.parse(strFromU8(body.subarray(4, 4 + n)));
  let o = 4 + n;
  return { kind: m.kind, files: m.files.map((f) => ({ path: safePath(f.path), mtime: f.mtime, data: body.slice(o, (o += f.size)) })) };
}
export const safePath = (p) => String(p).split(/[\\/]+/).filter((s) => s && s !== '.' && s !== '..').join('/') || 'file';

// ---------- shards ----------
// Code i belongs to group i % G at position floor(i / G). Codes below K carry data, the rest are spares.
const groupData = (K, G, g) => Math.ceil((K - g) / G);

// How a sheet is divided is printed in its header. QR sheets have 12 or more codes; full pages are one grid, or 2 or 4 parts.
export const isPages = (s) => s.cols * s.rows < 12;

export function plan(length, { shardMax, spare, perSheet, whole }) { // whole: full pages, with spares counted in sheets
  const K = Math.max(1, Math.ceil(length / shardMax));
  let N = spare ? K + Math.max(K === 1 ? 1 : 2, Math.ceil(K * spare)) : K;
  // Spares are free until the sheet is full, but don't bury a tiny note in copies.
  // A full-page sheet repairs its own damage, so a single one only gets a spare at 1:2 or more.
  const full = Math.ceil(K / perSheet); // sheets of data
  if (whole) N = spare ? perSheet * (full + (full === 1 && spare < 0.5 ? 0 : Math.ceil(full * spare))) : K; else if (spare) N = Math.min(Math.ceil(N / perSheet) * perSheet, Math.max(N, K + Math.max(2, K)));
  const G = Math.ceil(N / 255);
  let minSpare = Infinity;
  for (let g = 0; g < G; g++) minSpare = Math.min(minSpare, Math.ceil((N - g) / G) - groupData(K, G, g));
  return {
    K, N, G, size: Math.ceil(length / K), length, perSheet, sheets: Math.ceil(N / perSheet),
    canLose: minSpare, canLoseSheets: Math.floor(minSpare / Math.ceil(perSheet / G)),
  };
}

export function makeSet(container, p, cols, rows) {
  const id = sha256(container).subarray(0, 4), { K, N, G, size, length } = p;
  const data = (i) => {
    const s = new Uint8Array(size);
    s.set(container.subarray(i * size, (i + 1) * size));
    return s;
  };
  const set = {
    ...p, id: hex(id),
    text: (i) => PREFIX + b45encode(set.bytes(i)),
    bytes(i) {
      let s;
      if (i < K) s = data(i);
      else {
        s = new Uint8Array(size);
        const g = i % G, pos = Math.floor(i / G);
        for (let d = 0; d < groupData(K, G, g); d++) mulAdd(s, data(d * G + g), coef(pos, d));
      }
      const b = new Uint8Array(OVERHEAD + size), dv = new DataView(b.buffer);
      b[0] = 1; b.set(id, 1);
      dv.setUint16(5, i); dv.setUint16(7, K); dv.setUint16(9, N);
      b[11] = G; b[12] = (cols << 4) | rows;
      dv.setUint32(13, length);
      b.set(s, 17);
      dv.setUint32(17 + size, crc32(b.subarray(0, 17 + size)));
      return b;
    },
  };
  return set;
}

export function parseCode(text) {
  const prefix = [PREFIX, OLD_PREFIX].find((p) => text.startsWith(p));
  if (!prefix) return null;
  return parseBytes(b45decode(text.slice(prefix.length)));
}
export function parseBytes(b) {
  if (!b || b.length <= OVERHEAD || b[0] !== 1) return null;
  const dv = new DataView(b.buffer, b.byteOffset, b.length), end = b.length - 4;
  if (crc32(b.subarray(0, end)) !== dv.getUint32(end)) return null;
  const h = {
    id: hex(b.subarray(1, 5)), index: dv.getUint16(5), K: dv.getUint16(7), N: dv.getUint16(9),
    G: b[11], cols: b[12] >> 4, rows: b[12] & 15, length: dv.getUint32(13), data: b.slice(17, end),
  };
  if (!h.K || !h.G || !h.cols || !h.rows || h.index >= h.N || h.K > h.N || h.N > h.G * 256
    || h.data.length !== Math.ceil(h.length / h.K)) return null;
  h.key = [h.id, h.K, h.N, h.G, h.length].join('-');
  return h;
}

export class Collector {
  constructor(h) { Object.assign(this, h); delete this.data; delete this.index; this.shards = new Map(); }
  add(h) {
    if (this.shards.has(h.index)) return false;
    this.shards.set(h.index, h.data);
    return true;
  }
  have() { // useful codes: spares past what a group needs don't count
    const n = new Array(this.G).fill(0);
    for (const i of this.shards.keys()) n[i % this.G]++;
    return n.reduce((s, v, g) => s + Math.min(v, groupData(this.K, this.G, g)), 0);
  }
  get complete() { return this.have() === this.K; }
  // The joined container, with lost codes worked out from the spares
  join() {
    const { K, G, shards } = this, size = Math.ceil(this.length / K), out = new Uint8Array(size * K);
    for (let g = 0; g < G; g++) {
      const k = groupData(K, G, g), lost = [];
      for (let d = 0; d < k; d++) {
        const s = shards.get(d * G + g);
        if (s) out.set(s, (d * G + g) * size); else lost.push(d);
      }
      if (!lost.length) continue;
      const spares = [...shards.keys()].filter((i) => i >= K && i % G === g).slice(0, lost.length);
      const rows = spares.map((i) => {
        const pos = Math.floor(i / G), rhs = shards.get(i).slice();
        for (let d = 0; d < k; d++) { const s = shards.get(d * G + g); if (s) mulAdd(rhs, s, coef(pos, d)); }
        return { m: Uint8Array.from(lost, (d) => coef(pos, d)), rhs };
      });
      for (let c = 0; c < lost.length; c++) { // Gauss-Jordan
        const p = rows.findIndex((r, i) => i >= c && r.m[c]);
        if (p < 0) throw new Error('Not enough codes to rebuild.');
        [rows[c], rows[p]] = [rows[p], rows[c]];
        const f = inv(rows[c].m[c]);
        rows[c].m = rows[c].m.map((v) => mul(v, f)); rows[c].rhs = rows[c].rhs.map((v) => mul(v, f));
        rows.forEach((r, i) => {
          if (i === c || !r.m[c]) return;
          const q = r.m[c]; mulAdd(r.m, rows[c].m, q); mulAdd(r.rhs, rows[c].rhs, q);
        });
      }
      lost.forEach((d, i) => out.set(rows[i].rhs, (d * G + g) * size));
    }
    return out.slice(0, this.length);
  }
}
