// Reads full-page sheets in a worker. Evidence from every picture is kept per page until that page can be rebuilt.
import { LAYOUTS, layout, evidence, cellProgress, trust, hints, readPage, makePage } from './page.js';
import { reader, candidates } from './read.js';
import { toGray } from './rescue.js';
const NAMES = Object.keys(LAYOUTS), FIT = 0.38; // in simulated shots the right size scores above 0.5, wrong ones below 0.27
let last = null; // { name, pos }: where the page was in the previous picture
const open = new Map(), done = new Map(); // by layout and page tag

function follow(im) {
  const pos = last && reader(last.name).track(im, last.pos); return pos && reader(last.name).fit(im, pos) > FIT ? { name: last.name, pos } : null;
}
function find(im, cand, names) {
  let best = null; if (cand.length) for (const name of names) { const pos = reader(name).follow(im, null, cand), fit = pos ? reader(name).fit(im, pos) : 0; if (fit > (best?.fit ?? FIT)) best = { name, pos, fit }; }
  return best;
}
// Two pages can share a tag, so check that new evidence agrees with what is already known. one(i), value(i): > 0 dark
function agrees(l, one, value) {
  let same = 0, n = 0;
  for (const i of l.spots) { const a = one(i), b = value(i); if (Math.abs(a) < 0.7 || Math.abs(b) < 0.7) continue; n++; if (a > 0 === b > 0) same++; }
  return n < 300 || same > n * 0.62;
}
// Is a point within, or just outside, the area these markers span?
function around(pos) {
  const pts = [...pos.values()].sort((a, b) => a[0] - b[0] || a[1] - b[1]), side = (l) => { const o = []; for (const p of l) { while (o.length > 1 && cross(o.at(-2), o.at(-1), p) <= 0) o.pop(); o.push(p); } return o.slice(0, -1); };
  const hull = [...side(pts), ...side([...pts].reverse())];
  return ({ x, y, m }) => hull.every((a, i) => { const b = hull[(i + 1) % hull.length]; return cross(a, b, [x, y]) > -8 * m * Math.hypot(b[0] - a[0], b[1] - a[1]); });
}
const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
// A sheet can hold up to four parts. Photos: read every part in view. Camera: move on only from parts already done.
function read(im, photo) {
  const pages = [], areas = [], keys = new Set(); let cand = null, hit = follow(im), next = null;
  for (let k = 0; k < 6 && pages.length < 4; k++) {
    if (!hit) { cand ??= candidates(im); hit = find(im, areas.length ? cand.without((p) => areas.some((a) => a(p))) : cand, areas.length ? ['tiny'] : NAMES); }
    if (!hit) break;
    const page = use(im, hit, keys); if (page) pages.push(page);
    if (!next || (page && !page.bytes)) next = hit;
    if (hit.name !== 'tiny' || (page && !page.bytes && !photo)) break;
    areas.push(around(hit.pos)); hit = null;
  }
  last = next; return pages;
}
function use(im, hit, keys) {
  const l = layout(hit.name), rd = reader(hit.name), s = rd.measure(im, hit.pos), key = `${hit.name}-${s.tag}`, rough = (i) => -2 * s.z[i];
  // For the app to draw with. nodes: which marker each of marks is, counted row by row with cols + 1 to a row.
  // key: the same for every picture of one page. cells: how far each cell between markers has been read, 0 to 1.
  const info = { key, layout: hit.name, tag: s.tag, cols: l.cols, rows: l.rows, nodes: [...hit.pos.keys()], marks: [...hit.pos.values()].map((p) => p.map(Math.round)), cells: Array(l.cols * l.rows).fill(0), quality: 0, have: 0 };
  if (s.margin < 1.15) return info;
  if (keys.has(key)) return null; // another piece of a part already read from this picture
  keys.add(key);
  for (const d of done.get(key) ?? []) if (agrees(l, rough, (i) => ((d.bits[i >> 3] >> (i & 7)) & 1 ? 1 : -1))) return { ...info, cells: info.cells.fill(1), quality: 1, have: 1, bytes: d.bytes };
  let p = open.get(key);
  if (p && !agrees(l, rough, (i) => p.dark[i])) p = null;
  const one = rd.detect(s, p?.dark), old = p; info.quality = evidence(l, one);
  // Pictures of one page share most of their mistakes, so adding them up can claim more than it knows. The code's
  // checks say what each mix is really worth: keep the best of the old evidence, the new picture, and both together.
  if (p) { const both = Float32Array.from(one, (v, i) => v + p.dark[i]), a = trust(l, both) || 1; for (let i = 0; i < both.length; i++) both[i] *= a; const have = evidence(l, both); if (have > p.have) p = { dark: both, have }; }
  if (!p || info.quality > p.have) p = { dark: one, have: info.quality };
  open.delete(key); open.set(key, p); if (open.size > 16) open.delete(open.keys().next().value);
  let bytes = p !== old && p.have > 0.9 ? readPage(l, p.dark) : null;
  // Nearly there: read this picture again, up to three times, with the code's own view of every square standing in for its neighbours
  for (let k = 0, now = p.dark, was = 0; !bytes && p.have > 0.93 && k < 3; k++) {
    const hint = hints(l, now); for (let i = 0; i < hint.length; i++) hint[i] += p.dark[i];
    now = rd.detect(s, hint, 2); const e = evidence(l, now); if (e < was + 0.02) break; // no longer getting anywhere
    was = e; bytes = readPage(l, now);
  }
  if (!bytes) return { ...info, cells: cellProgress(l, p.dark), have: Math.min(0.99, p.have) };
  const grid = makePage(l, bytes, s.tag), bits = new Uint8Array((grid.length >> 3) + 1); grid.forEach((v, i) => { bits[i >> 3] |= v << (i & 7); });
  open.delete(key); done.set(key, [...(done.get(key) ?? []), { bits, bytes }]);
  return { ...info, cells: info.cells.fill(1), have: 1, bytes };
}
self.onmessage = ({ data: { id, image, fresh, photo } }) => {
  if (fresh) last = null;
  try { self.postMessage({ id, pages: read(toGray(image), photo) }); } catch (e) { last = null; self.postMessage({ id, pages: [], error: String(e) }); }
};
