import { readBarcodes, prepareZXingModule } from 'zxing-wasm/reader';
import wasm from 'zxing-wasm/reader/zxing_reader.wasm';
import { parseCode } from './core.js';
import { rescue, toGray } from './rescue.js';
prepareZXingModule({ overrides: { wasmBinary: wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) }, fireImmediately: true });

const CORNERS = ['topLeft', 'topRight', 'bottomRight', 'bottomLeft'];
const corners = (r) => CORNERS.map((k) => [r.position[k].x, r.position[k].y]);
async function tryRead(image) {
  const [r] = await readBarcodes(image, { formats: ['QRCode'], isPure: true, tryHarder: false, tryRotate: false, tryInvert: false, tryDownscale: false });
  const h = r?.isValid && parseCode(r.text);
  return h ? { text: r.text, index: h.index, cols: h.cols, rows: h.rows, key: h.key } : null;
}
let size = 0; // squares per side of the codes being scanned

// have: codes already scanned, as { key: backup, list: indexes }
self.onmessage = async ({ data: { id, image, thorough, have } }) => {
  const found = []; let missed = 0;
  try {
    const results = await readBarcodes(image, {
      formats: ['QRCode'], maxNumberOfSymbols: 255, tryHarder: true, returnErrors: true,
      tryRotate: thorough, tryInvert: false, tryDownscale: thorough,
    });
    const good = [], failed = [];
    for (const r of results) {
      if (!r.isValid) { failed.push(corners(r)); continue; }
      found.push({ text: r.text, p: corners(r) });
      const h = parseCode(r.text);
      if (h) good.push({ corners: corners(r), index: h.index, cols: h.cols, rows: h.rows, n: r.symbol.width, key: h.key });
    }
    missed = failed.length;
    const page = good.filter((g) => g.key === good[0].key);
    if (page.length) size = page[0].n;
    const known = new Set(have?.list);
    if (page.length || (failed.length && size)) {
      const key = page[0]?.key ?? have?.key;
      const more = await rescue(toGray(image), { found: page, failed, n: size }, (i) => key === have?.key && known.has(i), tryRead, thorough ? 6000 : 120);
      for (const m of more) found.push({ text: m.text, p: m.corners });
    }
  } catch (e) { self.postMessage({ id, found, error: String(e) }); return; }
  self.postMessage({ id, found, missed });
};
