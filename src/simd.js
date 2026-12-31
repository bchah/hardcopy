// The inner loops that reading a sheet spends its time in, as a small WebAssembly SIMD module written out by hand,
// with the same thing in plain JavaScript for browsers without SIMD (Safari before 16.4).
// All arrays are Float32 views of one memory. Positions count floats. w must be a multiple of 16.
//   conv(dst, src, h, w, rows, stride, keep): dst = keep * dst + the 5 x 5 filter h (25 floats at h) over src, centred
//   dot(a, b, w, rows, stride): sum of a * b over a rectangle
//   checks(sizes, vars, msg, q, count, bad, share): one round of error correction on four codewords side by side, see
//     ldpc.js. Here positions count bytes. bad receives how many checks failed in each
const leb = (n) => { const o = []; do { o.push((n & 127) | (n > 127 ? 128 : 0)); n >>>= 7; } while (n); return o; };
const vec = (items) => [...leb(items.length), ...items.flat()], sec = (id, body) => [id, ...leb(body.length), ...body];
const get = (i) => [0x20, i], set = (i) => [0x21, i], tee = (i) => [0x22, i], int = (n) => [0x41, ...(n < 64 ? [n] : [n | 128, 0])], ADD = 0x6a, SUB = 0x6b, SHL = 0x74, END = 0x0b;
const simd = (op, ...rest) => [0xfd, ...leb(op), ...rest], load = (off) => simd(0, 2, ...leb(off)), store = simd(11, 2, 0), splat = simd(19), plus = simd(228), times = simd(230), lane = (i) => simd(31, i);
const bump = (i, by) => [get(i), by, ADD, set(i)].flat(), I32 = 0x7f, F32 = 0x7d, V128 = 0x7b;
// repeat the body while local i, counted down by `by`, is above zero
const loop = (i, by, body) => [0x03, 0x40, body, get(i), int(by), SUB, tee(i), int(0), 0x4a, 0x0d, 0, END].flat(3);
function bytes() {
  // conv: 0 dst, 1 src, 2 h, 3 w, 4 rows, 5 stride, 6 keep; 7 x left, 8-12 the five rows of src, 13 dst now, 14 sum, 15-39 h, 40 keep
  const K = Array.from({ length: 25 }, (_, k) => k), conv = [
    get(0), int(2), SHL, set(0), get(1), int(2), SHL, set(1), get(2), int(2), SHL, set(2), get(5), int(2), SHL, set(5),
    K.map((k) => [get(2), simd(9, 2, ...leb(k * 4)), set(15 + k)]), get(6), splat, set(40),
    get(1), get(5), int(1), SHL, SUB, int(8), SUB, set(1), // up and left two
    loop(4, 1, [
      get(1), set(8), [9, 10, 11, 12].map((i) => [get(i - 1), get(5), ADD, set(i)]), get(0), set(13), get(3), set(7),
      loop(7, 4, [
        get(13), get(13), load(0), get(40), times, K.map((k) => [get(8 + ((k / 5) | 0)), load((k % 5) * 4), get(15 + k), times, plus]), store,
        [8, 9, 10, 11, 12, 13].map((i) => bump(i, int(16))),
      ].flat(3)), bump(0, get(5)), bump(1, get(5)),
    ].flat(3)), END].flat(4);
  // dot: 0 a, 1 b, 2 w, 3 rows, 4 stride; 5 x left, 6 a now, 7 b now, 8-11 sums, four at a time so none waits for the last
  const FOUR = [0, 1, 2, 3], dot = [
    get(0), int(2), SHL, set(0), get(1), int(2), SHL, set(1), get(4), int(2), SHL, set(4),
    loop(3, 1, [get(0), set(6), get(1), set(7), get(2), set(5), loop(5, 16, [FOUR.map((k) => [get(8 + k), get(6), load(k * 16), get(7), load(k * 16), times, plus, set(8 + k)]), bump(6, int(64)), bump(7, int(64))].flat(3)), bump(0, get(4)), bump(1, get(4))].flat(2)),
    get(8), get(9), plus, get(10), plus, get(11), plus, set(8), FOUR.map((i) => [get(8), lane(i)]), 0x92, 0x92, 0x92, END].flat(4);
  // checks: 0 sizes, 1 vars, 2 msg, 3 q, 4 count, 5 bad, 6 share; 7 edge, 8 msg now, 9 vars now, 10 q now, 11 x, 12 lowest, 13 second, 14 signs, 15 parity, 16 its size, 17 share x 4, 18 sign bit, 19 sum of bad, 20-21 scaled
  const v128 = (op) => simd(op), ABS = v128(224), MINUS = v128(229), MIN = v128(232), MAX = v128(233), SAME = v128(65), AND = v128(78), OR = v128(80), XOR = v128(81), PICK = v128(82), i32 = (o) => [0x28, 2, o], big = [0x43, 0, 0, 0x80, 0x7f, splat].flat();
  const checks = [
    get(6), splat, set(17), 0x41, 0x80, 0x80, 0x80, 0x80, 0x78, simd(17), set(18),
    loop(4, 1, [
      big, tee(12), set(13), get(18), get(18), XOR, tee(14), set(15), get(2), set(8), get(1), set(9), get(0), i32(0), set(7),
      loop(7, 1, [
        get(3), get(9), i32(0), ADD, load(0), tee(11), get(15), XOR, set(15), get(8), get(11), get(8), load(0), MINUS, tee(11), store,
        get(14), get(11), XOR, set(14), get(11), ABS, set(16), get(13), get(12), get(16), MAX, MIN, set(13), get(12), get(16), MIN, set(12), bump(8, int(16)), bump(9, int(4)),
      ].flat(3)),
      get(19), get(15), int(31), simd(173), simd(174), set(19), get(12), get(17), times, set(20), get(13), get(17), times, set(21), get(0), i32(0), set(7),
      loop(7, 1, [
        get(2), get(2), load(0), set(11), get(21), get(20), get(11), ABS, get(12), SAME, PICK, get(14), get(11), XOR, get(18), AND, OR, tee(16), store,
        get(3), get(1), i32(0), ADD, get(11), get(16), plus, store, bump(2, int(16)), bump(1, int(4)),
      ].flat(3)), bump(0, int(4)),
    ].flat(3)), get(5), get(19), store, END].flat(4);
  const text = (s) => vec([...s].map((c) => [c.charCodeAt(0)])), fn = (locals, code) => { const b = [...vec(locals), ...code]; return [...leb(b.length), ...b]; };
  return Uint8Array.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
    ...sec(1, vec([[0x60, ...vec([I32, I32, I32, I32, I32, I32, F32].map((t) => [t])), 0], [0x60, ...vec([I32, I32, I32, I32, I32].map((t) => [t])), 1, F32], [0x60, ...vec([I32, I32, I32, I32, I32, I32, F32].map((t) => [t])), 0]])),
    ...sec(2, vec([[...text('m'), ...text('m'), 2, 0, 1]])), ...sec(3, vec([[0], [1], [2]])),
    ...sec(7, vec([[...text('conv'), 0, 0], [...text('dot'), 0, 1], [...text('checks'), 0, 2]])),
    ...sec(10, vec([fn([[7, I32], [27, V128]], conv), fn([[3, I32], [4, V128]], dot), fn([[4, I32], [11, V128]], checks)]))]);
}
let module; // compiled once
export function kernels(floats, plain = false) { // memory for this many floats, and the loops over it
  if (!plain) try {
    module ??= new WebAssembly.Module(bytes());
    const memory = new WebAssembly.Memory({ initial: Math.ceil((floats * 4) / 65536) + 1 });
    return { data: new Float32Array(memory.buffer), ...new WebAssembly.Instance(module, { m: { m: memory } }).exports };
  } catch { /* no SIMD */ }
  const d = new Float32Array(floats + 16), ints = new Int32Array(d.buffer);
  return { data: d,
    conv(dst, src, h, w, rows, stride, keep) {
      for (let j = 0; j < rows; j++, dst += stride, src += stride) {
        for (let i = 0; i < w; i++) d[dst + i] = keep ? d[dst + i] * keep : 0;
        for (let r = 0; r < 5; r++) { const p = h + r * 5, k0 = d[p], k1 = d[p + 1], k2 = d[p + 2], k3 = d[p + 3], k4 = d[p + 4], s = src + (r - 2) * stride - 2; for (let i = 0; i < w; i++) d[dst + i] += k0 * d[s + i] + k1 * d[s + i + 1] + k2 * d[s + i + 2] + k3 * d[s + i + 3] + k4 * d[s + i + 4]; }
      }
    },
    checks(sizes, vars, msg, q, count, bad, share) {
      sizes >>= 2; vars >>= 2; msg >>= 2; q >>= 2; const x = new Float32Array(256);
      for (let b = 0; b < 4; b++) {
        let odd = 0; for (let c = 0, e = 0; c < count; c++) {
          const n = ints[sizes + c]; let m1 = Infinity, m2 = Infinity, neg = 0, par = 0;
          for (let i = 0; i < n; i++) { const v = d[q + (ints[vars + e + i] >> 2) + b], y = v - d[msg + (e + i) * 4 + b], z = y < 0 ? -y : y; x[i] = y; if (v < 0) par ^= 1; if (y < 0) neg ^= 1; if (z < m1) { m2 = m1; m1 = z; } else if (z < m2) m2 = z; }
          for (let i = 0; i < n; i++) { const y = x[i], z = (y < 0 ? -y : y) === m1 ? m2 * share : m1 * share, s = y < 0 !== (neg === 1) ? -z : z; d[msg + (e + i) * 4 + b] = s; d[q + (ints[vars + e + i] >> 2) + b] = y + s; }
          odd += par; e += n;
        }
        ints[(bad >> 2) + b] = odd;
      }
    },
    dot(a, b, w, rows, stride) { let s = 0; for (let j = 0; j < rows; j++, a += stride, b += stride) for (let i = 0; i < w; i++) s += d[a + i] * d[b + i]; return s; },
  };
}
