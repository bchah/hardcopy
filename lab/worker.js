// Reads test sheets B and C. Keeps adding evidence from every picture until the page can be rebuilt.
import { layout, evidence, readPage } from '../src/page.js';
import { reader } from '../src/read.js';
import { TESTS, pageData } from './set.js';
let test, l, r, dark, last, want;
self.onmessage = ({ data: { start, id, gray } }) => {
  if (start) { test = start; l = layout(TESTS[test].layout); r = reader(l.name); dark = new Float32Array(l.W * l.H); last = null; want = pageData(test); l.code(); return; }
  try {
    const t = performance.now(), pos = r.follow(gray, last); last = null;
    if (!pos) { self.postMessage({ id, seen: 0, ms: performance.now() - t }); return; }
    const one = new Float32Array(dark.length), { tag } = r.addEvidence(gray, pos, one);
    if (tag !== TESTS[test].tag) { self.postMessage({ id, seen: 0, wrong: tag, ms: performance.now() - t }); return; }
    last = pos; for (let i = 0; i < one.length; i++) dark[i] += one[i];
    const have = evidence(l, dark), out = have > 1.02 ? readPage(l, dark) : null;
    const xs = [...pos.values()], frame = evidence(l, one);
    self.postMessage({ id, seen: pos.size, of: l.nodes, frame, have, done: !!out, same: !!out && out.length === want.length && out.every((v, i) => v === want[i]), ms: performance.now() - t, marks: xs.map((p) => p.map(Math.round)) });
  } catch (e) { last = null; self.postMessage({ id, seen: 0, error: String(e) }); }
};
