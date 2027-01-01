// Reads full-page sheets in a worker. Evidence from every picture is kept per page until that page can be rebuilt.
import { T, LAYOUTS, layout, evidence, cellProgress, readBlocks, joined, makePage } from './page.js';
import { reader, candidates, find, findPhoto } from './read.js';
import { detector, MOST } from './detect.js';
import { toGray } from './rescue.js';
const NAMES = Object.keys(LAYOUTS);
const NEED = 1.07; // decoding takes a little more than what is enough in theory
let last = null, blind = 0; // { name, pos }: where the page was last seen, and for how many pictures it has not been
const open = new Map(), done = new Map(); // by layout and page tag

// Two pages can share a tag, so check that new evidence agrees with what is already known. one(i), value(i): > 0 dark
function agrees(l, one, value) {
  let same = 0, n = 0;
  for (const i of l.spots) { const a = one(i), b = value(i); if (Math.abs(a) < 0.7 || Math.abs(b) < 0.7) continue; n++; if (a > 0 === b > 0) same++; }
  return n < 300 || same > n * 0.56;
}
// Is a point within, or just outside, the area these markers span?
function around(pos) {
  const pts = [...pos.values()].sort((a, b) => a[0] - b[0] || a[1] - b[1]), side = (l) => { const o = []; for (const p of l) { while (o.length > 1 && cross(o.at(-2), o.at(-1), p) <= 0) o.pop(); o.push(p); } return o.slice(0, -1); };
  const hull = [...side(pts), ...side([...pts].reverse())];
  return ({ x, y, m }) => hull.every((a, i) => { const b = hull[(i + 1) % hull.length]; return cross(a, b, [x, y]) > -8 * m * Math.hypot(b[0] - a[0], b[1] - a[1]); });
}
const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
// Pixels per square, about
function scale(pos) { const p = [...pos.values()], xs = p.map((v) => v[0]), ys = p.map((v) => v[1]), n = Math.sqrt(p.length) - 1; return Math.sqrt((Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys))) / n / T; }
// A sheet can hold up to four parts, and while one fills the view, slivers of the others show around it. Photos: read
// every part. Camera: read the part that shows most, and move on only from parts already done.
function read(im, photo) {
  const pages = [], areas = [], keys = new Set(), most = (h) => h.name !== 'tiny' || h.pos.size > 0.6 * layout('tiny').nodes; let cand = null, next = null, hits = [];
  const look = () => {
    cand ??= candidates(im, last ? scale(last.pos) : 0);
    const hit = areas.length ? find(im, cand.without((p) => areas.some((a) => a(p)), photo ? 0 : scale(areas.pos)), ['tiny']) : (last && (layout(last.name).photo ? findPhoto : find)(im, cand, [last.name])) ?? find(im, cand, NAMES) ?? findPhoto(im, cand);
    if (hit) { areas.push(around(hit.pos)); areas.pos = hit.pos; } return hit;
  };
  // Followed by its markers alone, a page that has moved by one marker looks the same: see that the patterns around them fit
  const pos = last && reader(last.name).track(im, last.pos), was = pos && { name: last.name, pos, fit: reader(last.name).fit(im, pos) };
  if (was?.fit > 0.2 && most(was)) { hits = [was]; areas.push(around(pos)); areas.pos = pos; }
  for (let k = 0, more = true; k < 6 && pages.length < 4; k++) {
    if (!hits.length && more) { let hit; do { hit = look(); if (hit) hits.push(hit); } while (hit && hits.length < 4 && (photo ? hit.name === 'tiny' : !most(hit))); more = !!hit; hits.sort((a, b) => b.pos.size - a.pos.size); }
    const hit = hits.shift(); if (!hit) break;
    const page = use(im, hit, keys); if (page) pages.push(page);
    if (!next || (page && !page.bytes)) next = hit;
    if (hit.name !== 'tiny' || (page && !page.bytes && !photo)) break;
  }
  blind = next ? 0 : blind + 1; last = next ?? (blind > 5 ? null : last); return pages;
}
function use(im, hit, keys) {
  const l = layout(hit.name), rd = reader(hit.name), s = rd.measure(im, hit.pos), key = `${hit.name}-${s.tag}`, rough = l.photo ? (i) => s.z[l.mate[i]] - s.z[i] : (i) => -2 * s.z[i];
  // For the app to draw with. nodes: which marker each of marks is, counted row by row with cols + 1 to a row.
  // key: the same for every picture of one page. cells: how far each cell between markers has been read, 0 to 1.
  const info = { key, layout: hit.name, tag: s.tag, cols: l.cols, rows: l.rows, nodes: [...hit.pos.keys()], marks: [...hit.pos.values()].map((p) => p.map(Math.round)), cells: Array(l.cols * l.rows).fill(0), quality: 0, have: 0 };
  if (s.margin < 1.15) return info;
  if (keys.has(key)) return null; // another piece of a part already read from this picture
  keys.add(key);
  for (const d of done.get(key) ?? []) if (agrees(l, rough, (i) => ((d.bits[i >> 3] >> (i & 7)) & 1 ? 1 : -1))) return { ...info, cells: info.cells.fill(1), quality: 1, have: 1, bytes: d.bytes };
  let p = open.get(key); if (p && !agrees(l, rough, (i) => p.dark[i])) { if (!p.odd) { p.odd = true; return info; } p = null; } // twice running: this is another page
  p ??= { name: hit.name, pics: [], use: [], blur: [], dark: new Float32Array(l.W * l.H), have: 0, best: 0, got: [], sure: null, passed: 0, tried: 0, waits: 0 }; p.odd = false;
  open.delete(key); open.set(key, p); if (open.size > 16) open.delete(open.keys().next().value);
  for (const o of [...open.values()].slice(0, -4)) if (o.pics.length > 2) Object.assign(o, detector(o.name).merge(o, 2)); // to save memory
  const D = detector(hit.name), pic = { ...D.picture(s), fit: hit.fit }, state = () => ({ ...info, cells: p.cells ?? info.cells, have: Math.min(0.99, p.best / NEED) });
  // Much more blurred than the pictures at hand: not worth the time, unless that is all there is or it shows something new
  if (p.pics.length > 2 && pic.fit < 0.8 * Math.max(...p.pics.map((v) => v.fit)) && p.passed < 4) { let news = 0; for (const i of l.spots) if (s.seen[i] && !p.dark[i]) news++; if (news < 0.02 * l.spots.length) { p.passed++; return { ...state(), quality: 0.1 }; } }
  p.passed = 0; info.quality = add(l, D, p, pic);
  let bytes = null, dark = p.dark, e = p.have, n = 0; const show = () => { if (e > p.best) { p.best = e; p.cells = cellProgress(l, dark); } }; show();
  // Nearly there: decode what can be, then look at the pictures again with the code's view of every square standing in
  // for its neighbours, for as long as that gets somewhere
  if (p.have > p.tried || p.waits++ % 3 === 2) for (let k = 0, was = 0; k < 10 && e > 0.85 && e > was + 0.012; k++) {
    const hint = readBlocks(l, dark, p); if ((bytes = joined(l, p.got))) break; was = e;
    dark = D.detect(p.pics, { start: dark, hint: hint.map((v) => 0.7 * v), sure: p.sure }, 2).dark; e = evidence(l, dark);
    const blocks = p.got.filter(Boolean).length; if (blocks > n) { n = blocks; show(); } // otherwise the gain is partly the code agreeing with itself
  }
  p.tried = Math.max(p.tried, p.have); if (!bytes) return state();
  const grid = makePage(l, bytes, s.tag), bits = new Uint8Array((grid.length >> 3) + 1); grid.forEach((v, i) => { bits[i >> 3] |= v << (i & 7); });
  open.delete(key); done.set(key, [...(done.get(key) ?? []), { bits, bytes }]);
  return { ...info, cells: info.cells.fill(1), have: 1, bytes };
}
// Judge a page's pictures together with a new one, and keep it unless that made things worse. Much weaker pictures help
// against noise but hurt against blur, so when a good one arrives see if it does better without them. That is also the
// way out if they were wrong. Returns how much is owed to the new one.
function add(l, D, p, pic) {
  const judge = (pics) => { const r = D.detect(pics, { sure: p.sure }); return { ...r, pics, have: evidence(l, r.dark) }; };
  let r = judge([...(p.pics.length < MOST ? p.pics : D.merge(p, MOST - 1).pics), pic]);
  const each = r.use.map((u, i) => u / r.pics[i].n), top = Math.max(...each), part = each.at(-1) / top, strong = r.pics.filter((_, i) => each[i] > 0.66 * top);
  if (part > 0.9 && strong.length < r.pics.length) { const s = judge(strong); if (s.have > r.have) r = s; }
  if (r.have > p.have - 0.01) { p.pics = r.pics; p.use = r.use; p.blur = r.blur; if (r.have > p.have) { p.dark = r.dark; p.have = r.have; } }
  else p.have -= 0.02; // claims that every new picture speaks against do not stand for ever
  return r.have * part;
}
self.onmessage = ({ data: { id, image, fresh, photo } }) => {
  if (fresh) last = null;
  try { self.postMessage({ id, pages: read(toGray(image), photo) }); } catch (e) { last = null; self.postMessage({ id, pages: [], error: String(e) }); }
};
