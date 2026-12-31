// The three test sheets. A and B hold exactly the same 9,400 bytes, which is what fits on the QR sheet.
import * as C from '../src/core.js';
import { DENSITIES, shardMax, sheetOps, PAPERS, Pdf } from '../src/sheets.js';
import { layout, makePage, rng } from '../src/page.js';
export const TESTS = { A: { name: 'QR codes' }, B: { name: 'Full page, same data', layout: 'balanced', tag: 11 }, C: { name: 'Full page, 70% more data', layout: 'dense', tag: 22 } };
const bytes = (n) => { const r = rng(2026); return Uint8Array.from({ length: n }, () => r() * 256); };
const SAME = 9400;
export const pageData = (t) => bytes(t === 'B' ? SAME : layout(TESTS[t].layout).bytes);
export function qrSet() {
  const d = DENSITIES.balanced, c = C.pack([{ path: 'test.bin', data: bytes(SAME) }], 'files');
  return { container: c, set: C.makeSet(c, C.plan(c.length, { shardMax: shardMax(d), spare: 0.2, perSheet: 12 }), d.cols, d.rows) };
}
const MM = 72 / 25.4;
export function pageOps(t, paper) {
  const l = layout(TESTS[t].layout), grid = makePage(l, pageData(t), TESTS[t].tag), n = Math.max(l.W, l.H), [W, H] = PAPERS[paper], s = l.mm * MM;
  const x = (W - l.W * s) / 2, y = (H - l.H * s) / 2 + 9;
  return [{ q: { n, dark: (r, c) => r < l.H && c < l.W && grid[r * l.W + c] === 1 }, x, y, s: n * s }, { t: `Test sheet ${t}: ${TESTS[t].name}`, x, y: y - 8, s: 12, b: 1 }];
}
export function testPdf(paper) {
  const pdf = new Pdf(paper, 'Hardcopy format test'), { set } = qrSet();
  if (set.N !== 12) throw new Error('Test A should be 12 codes');
  pdf.page(sheetOps(set, 0, { paper, density: DENSITIES.balanced, title: 'Test sheet A: QR codes', date: '' }));
  pdf.page(pageOps('B', paper)); pdf.page(pageOps('C', paper));
  return pdf.blob();
}
