// Reads full-page sheets in a worker. Evidence from every picture is kept per page until that page can be rebuilt.
import { LAYOUTS, layout, evidence, readPage, makePage } from './page.js';
import { reader, candidates } from './read.js';
import { toGray } from './rescue.js';
const NAMES = Object.keys(LAYOUTS), FIT = 0.38; // in simulated shots the right size scores above 0.5, wrong ones below 0.27
let last = null; // { name, pos }: where the page was in the previous picture
const open = new Map(), done = new Map(); // by layout and page tag

function find(im) {
  if (last) { const pos = reader(last.name).track(im, last.pos); if (pos && reader(last.name).fit(im, pos) > FIT) return { name: last.name, pos }; }
  const cand = candidates(im); if (!cand.length) return null;
  let best = null;
  for (const name of NAMES) { const pos = reader(name).follow(im, null, cand), fit = pos ? reader(name).fit(im, pos) : 0; if (fit > (best?.fit ?? FIT)) best = { name, pos, fit }; }
  return best;
}
// Two pages can share a tag, so check that new evidence agrees with what is already known. value(i): > 0 dark
function agrees(l, one, value) {
  let same = 0, n = 0;
  for (const i of l.spots) { const a = one[i], b = value(i); if (Math.abs(a) < 0.7 || Math.abs(b) < 0.7) continue; n++; if (a > 0 === b > 0) same++; }
  return n < 300 || same > n * 0.62;
}
function read(im, retry) {
  const hit = find(im); last = hit; if (!hit) return null;
  const l = layout(hit.name), one = new Float32Array(l.W * l.H), { tag, margin } = reader(hit.name).addEvidence(im, hit.pos, one);
  const marks = [...hit.pos.values()].map((p) => p.map(Math.round)), quality = evidence(l, one), key = `${hit.name}-${tag}`, info = { marks, quality, have: 0 };
  if (margin < 1.15) return info;
  for (const d of done.get(key) ?? []) if (agrees(l, one, (i) => ((d.bits[i >> 3] >> (i & 7)) & 1 ? 1 : -1))) return { ...info, have: 1, bytes: d.bytes };
  let p = open.get(key);
  if (p && !agrees(l, one, (i) => p.dark[i])) p = null;
  if (!p) { p = { dark: new Float32Array(l.W * l.H), one: null }; }
  open.delete(key); open.set(key, p); if (open.size > 6) open.delete(open.keys().next().value);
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
self.onmessage = ({ data: { id, image, fresh, retry } }) => {
  if (fresh) last = null;
  try { self.postMessage({ id, page: read(toGray(image), retry) }); } catch (e) { last = null; self.postMessage({ id, page: null, error: String(e) }); }
};
