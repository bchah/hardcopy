import { readBarcodes, prepareZXingModule } from 'zxing-wasm/reader';
import wasm from 'zxing-wasm/reader/zxing_reader.wasm';
prepareZXingModule({ overrides: { wasmBinary: wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) }, fireImmediately: true });
self.onmessage = async ({ data: { id, image, thorough } }) => {
  try {
    const found = await readBarcodes(image, {
      formats: ['QRCode'], maxNumberOfSymbols: 255, tryHarder: true,
      tryRotate: thorough, tryInvert: false, tryDownscale: thorough,
    });
    self.postMessage({ id, found: found.filter((r) => r.isValid).map((r) => ({ text: r.text, p: r.position })) });
  } catch (e) { self.postMessage({ id, found: [], error: String(e) }); }
};
