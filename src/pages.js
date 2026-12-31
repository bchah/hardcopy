// Reads full-page sheets in a worker. Evidence from every picture is kept per page until that page can be rebuilt.
import { LAYOUTS, layout, evidence, readPage, makePage } from './page.js';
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
// Two pages can share a tag, so check that new evidence agrees with what is already known. value(i): > 0 dark
function agrees(l, one, value) {
  let same = 0, n = 0;
  for (const i of l.spots) { const a = one[i], b = value(i); if (Math.abs(a) < 0.7 || Math.abs(b) < 0.7) continue; n++; if (a > 0 === b > 0) same++; }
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
function read(im, retry, photo) {
  const pages = [], areas = [], keys = new Set(); let cand = null, hit = follow(im), next = null;
  for (let k = 0; k < 6 && pages.length < 4; k++) {
    if (!hit) { cand ??= candidates(im); hit = find(im, areas.length ? cand.without((p) => areas.some((a) => a(p))) : cand, areas.length ? ['tiny'] : NAMES); }
    if (!hit) break;
    const page = use(im, hit, retry, keys); if (page) pages.push(page);
    if (!next || (page && !page.bytes)) next = hit;
    if (hit.name !== 'tiny' || (page && !page.bytes && !photo)) break;
    areas.push(around(hit.pos)); hit = null;
  }
  last = next; return pages;
}
function use(im, hit, retry, keys) {
  const l = layout(hit.name), one = new Float32Array(l.W * l.H), { tag, margin } = reader(hit.name).addEvidence(im, hit.pos, one);
  const marks = [...hit.pos.values()].map((p) => p.map(Math.round)), quality = evidence(l, one), key = `${hit.name}-${tag}`, info = { marks, quality, have: 0 };
  if (margin < 1.15) return info;
  if (keys.has(key)) return null; // another piece of a part already read from this picture
  keys.add(key);
  for (const d of done.get(key) ?? []) if (agrees(l, one, (i) => ((d.bits[i >> 3] >> (i & 7)) & 1 ? 1 : -1))) return { ...info, have: 1, bytes: d.bytes };
  let p = open.get(key);
  if (p && !agrees(l, one, (i) => p.dark[i])) p = null;
  if (!p) { p = { dark: new Float32Array(l.W * l.H), one: null }; }
  open.delete(key); open.set(key, p); if (open.size > 16) open.delete(open.keys().next().value);
  // The same photo at another size is not new evidence, but it is a second opinion: use the average of the two
  const prior = retry && p.one; if (prior) for (let i = 0; i < one.length; i++) { p.dark[i] -= prior[i]; one[i] = (one[i] + prior[i]) / 2; }
  for (let i = 0; i < one.length; i++) p.dark[i] += one[i];
  p.one = one;
  const have = evidence(l, p.dark), bytes = have > 0.5 ? readPage(l, p.dark) : null; // the estimate is cautious: clean pictures can be rebuilt from 0.55 up
  if (!bytes) return { ...info, have: Math.min(0.99, have) };
  const grid = makePage(l, bytes, tag), bits = new Uint8Array((grid.length >> 3) + 1); grid.forEach((v, i) => { bits[i >> 3] |= v << (i & 7); });
  open.delete(key); done.set(key, [...(done.get(key) ?? []), { bits, bytes }]);
  return { ...info, have: 1, bytes };
}
self.onmessage = ({ data: { id, image, fresh, retry, photo } }) => {
  if (fresh) last = null;
  if (fresh && !retry) for (const p of open.values()) p.one = null; // a new photo is new evidence
  try { self.postMessage({ id, pages: read(toGray(image), retry, photo) }); } catch (e) { last = null; self.postMessage({ id, pages: [], error: String(e) }); }
};
