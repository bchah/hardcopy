// Page layout, and a small PDF writer. Pages are lists of drawing ops shared by the PDF and the preview.
import qrcode from 'qrcode-generator';
import { zlibSync } from 'fflate';
import { bytesForChars, OVERHEAD, PREFIX } from './core.js';
import { layout, makePage, DOT } from './page.js';
import { hide, halftone, lay, shapeFor, FINE } from './photo.js';
import { REFERENCE, photoReference } from './reference.js';

const MM = 72 / 25.4;
export const PAPERS = { letter: [612, 792], a4: [595.28, 841.89] };
// chars = alphanumeric capacity of that QR version at error correction level L. Spare codes do the heavy
// lifting, so the lightest level inside each code leaves the most room for data.
export const DENSITIES = {
  easy: { cols: 3, rows: 4, version: 14, chars: 667 },
  balanced: { cols: 3, rows: 4, version: 22, chars: 1460 },
  dense: { cols: 4, rows: 5, version: 21, chars: 1352 },
};
// Full-page sheets, compression levels 1 to 6. One shard fills the page up to level 4. The last two print the level 4
// grid smaller, two (sideways) or four to a sheet: a phone cannot make out squares that small across a whole page, but
// can one part at a time.
export const PAGES = {
  ...Object.fromEntries(['easy', 'balanced', 'dense', 'tiny'].map((name) => [name, { cols: 1, rows: 1, page: name, mm: layout(name).mm }])),
  two: { cols: 1, rows: 2, page: 'tiny', mm: 0.23, turned: true },
  four: { cols: 2, rows: 2, page: 'tiny', mm: 0.17 },
};
// One page hidden in a photo of this size. Small squares make the better picture, big ones are easier to scan
export function photoDensity(level, width, height) { const { name, turned } = shapeFor(level, width, height); return { cols: 1, rows: 1, page: name, mm: layout(name).mm, photo: true, turned }; }
// Paper size, [width, height]. Wide photos go on paper turned sideways
export const sizeOf = (o) => (o.density.photo && o.density.turned ? [...PAPERS[o.paper]].reverse() : PAPERS[o.paper]);
const GAP = 11; // squares between parts: puts the next part's markers half a step out, so two parts never look like one
export const shardMax = (d) => (d.page ? layout(d.page).bytes : bytesForChars(d.chars - PREFIX.length)) - OVERHEAD;

// When codes are not full, use the space for stronger error correction
export function levelFor(text, version) {
  return ['H', 'Q', 'M'].find((l) => { try { return qrModules(text, l).n <= 17 + 4 * version; } catch { return false; } }) ?? 'L';
}
export function qrModules(text, level) {
  const q = qrcode(0, level);
  q.addData(text, 'Alphanumeric');
  q.make();
  return { n: q.getModuleCount(), dark: (r, c) => q.isDark(r, c) };
}

const LEFT = 11 * MM, TOP = 11 * MM, HEAD = 13 * MM, FOOT = 9 * MM, LABEL = 4.2 * MM;
export function codeSize(paper, d, modules) {
  const [W, H] = PAPERS[paper];
  const cw = (W - 2 * LEFT) / d.cols, ch = (H - 2 * TOP - HEAD - FOOT) / d.rows;
  // Labels run up the gap beside each code. Keep 4.5 clear modules between neighbours, and modules at most 1 mm.
  const clear = 1 + 4.5 / modules;
  return { cw, ch, size: Math.min(cw - LABEL, cw / clear, ch / clear, modules * MM) };
}

// How sheets printed before labels moved to the side were laid out; needed to find codes on them
export function oldCodeSize(paper, d, modules) {
  const [W, H] = PAPERS[paper], cw = (W - 2 * LEFT) / d.cols, ch = (H - 2 * TOP - HEAD - FOOT) / d.rows;
  return { cw, ch, size: Math.min(Math.min(cw, ch - LABEL) / (1 + 4.5 / modules), modules * MM) };
}

const cut = (s, n) => (s.length > n ? s.slice(0, n - 3) + '...' : s);
function pageOps(set, i, o) {
  const [W, H] = PAPERS[o.paper], { cols, rows, page, mm, turned } = o.density, per = cols * rows, l = layout(page), n = Math.max(l.W, l.H), s = mm * MM;
  const w = turned ? l.H : l.W, h = turned ? l.W : l.H, wide = (cols * (w + GAP) - GAP) * s, high = (rows * (h + GAP) - GAP) * s, x = (W - wide) / 2, y = (H - high) / 2 + 9, right = W - x;
  const parts = Array.from({ length: Math.min(per, set.N - i * per) }, (_, k) => {
    const j = i * per + k, grid = makePage(l, set.bytes(j), (j + parseInt(set.id.slice(0, 2), 16)) & 255); // neighbours get different tags
    const dark = turned ? (r, c) => r < h && c < w && grid[(l.H - 1 - c) * l.W + r] === 1 : (r, c) => r < h && c < w && grid[r * l.W + c] === 1;
    return { q: { n, dark }, x: x + (k % cols) * (w + GAP) * s, y: y + Math.floor(k / cols) * (h + GAP) * s, s: n * s };
  });
  const lose = set.canLoseSheets ? `Any ${set.canLoseSheets === 1 ? 'one sheet' : `${set.canLoseSheets} sheets`} can be missing` : set.canLose ? `Any ${set.canLose} of the ${set.N} parts can be missing` : set.N > 1 ? `Every ${per > 1 ? 'part' : 'sheet'} is needed` : 'Up to a quarter of the sheet can be damaged';
  return [
    { t: cut(o.title, 56), x, y: y - 20, s: 12, b: 1 },
    { t: `Sheet ${i + 1} of ${set.sheets}${i * per >= set.K ? ' (spare)' : ''}`, x: right, y: y - 20, s: 12, b: 1, right: 1 },
    { t: `Backup ${set.id}   Printed ${o.date}   ${lose}${o.locked ? '   Password needed' : ''}`, x, y: y - 9, s: 8 },
    { t: `${per > 1 ? `${per} parts of ` : ''}${l.W} x ${l.H}, ${l.blocks} blocks`, x: right, y: y - 9, s: 8, right: 1 },
    ...parts,
    { t: 'Hardcopy sheet. Open the Hardcopy app or hardcopy.html, choose Scan, and ' + (per > 1 ? `scan one ${per === 2 ? 'half' : 'quarter'} at a time${per === 2 ? ', phone sideways' : ', close up'}.` : 'point a camera at the page.') + ' No app? See the recovery guide.', x, y: y + high + 11, s: 7 },
  ];
}
function photoOps(set, i, o) {
  const [W, H] = sizeOf(o), { page, turned } = o.density, l = layout(page), dot = 72 / 600, px = l.px * dot, w = (turned ? l.H : l.W) * px, h = (turned ? l.W : l.H) * px, x = Math.round((W - w) / 4 / dot) * 2 * dot, y = Math.round((H - h) / 4 / dot) * 2 * dot - 60 * dot, d = DOT * px;
  const grid = makePage(l, set.bytes(i), (i + parseInt(set.id.slice(0, 2), 16)) & 255), grey = hide(l, grid, o.photo);
  return [
    { photo: { bits: () => halftone(l, grey, turned), w: turned ? l.H * FINE : l.W * FINE, grey: turned ? lay(grey, l.W * FINE) : grey }, x, y, w, h },
    ...[[x - d, y - d], [x + w + d, y - d], [x + w + d, y + h + d], [x - d, y + h + d]].map(([cx, cy]) => ({ dot: (DOT / 2) * px, x: cx, y: cy })),
    { t: cut(o.caption, 60), x, y: y + h + 20, s: 8 },
    { t: `Hardcopy ${set.id}, sheet ${i + 1} of ${set.sheets}, ${o.date}${o.locked ? ', password needed' : ''}`, x: x + w, y: y + h + 20, s: 7, right: 1 },
  ];
}
export function sheetOps(set, sheet, o) {
  if (o.density.photo) return photoOps(set, sheet, o);
  if (o.density.page) return pageOps(set, sheet, o);
  const [W, H] = PAPERS[o.paper], { cols, rows } = o.density, per = cols * rows;
  const level = (set.level ??= levelFor(set.text(0), o.density.version));
  const first = sheet * per, last = Math.min(set.N, first + per);
  const ops = [
    { t: cut(o.title, 58), x: LEFT, y: TOP + 11, s: 13, b: 1 },
    { t: `Sheet ${sheet + 1} of ${set.sheets}`, x: W - LEFT, y: TOP + 11, s: 13, b: 1, right: 1 },
    { t: `Backup ${set.id}   Printed ${o.date}   Codes ${first + 1}-${last} of ${set.N}   ${set.canLose ? `Any ${set.canLose} can be missing` : 'Every code is needed'}${o.locked ? '   Password needed' : ''}`, x: LEFT, y: TOP + 23, s: 8 },
    { line: [LEFT, TOP + 29, W - LEFT, TOP + 29] },
    { t: 'Hardcopy sheet. Open the Hardcopy app or hardcopy.html, choose Scan, and point a camera at the codes in any order. No app? See the recovery guide.', x: LEFT, y: H - TOP - 1, s: 7 },
  ];
  for (let i = first; i < last; i++) {
    const c = (i - first) % cols, r = Math.floor((i - first) / cols), q = qrModules(set.text(i), level);
    const { cw, ch, size } = codeSize(o.paper, o.density, q.n);
    const x = LEFT + cw * c + (cw - LABEL - size) / 2, y = TOP + HEAD + ch * r + (ch - size) / 2;
    ops.push({ q, x, y, s: size });
    ops.push({ t: `${i + 1}${i >= set.K ? ' spare' : ''}`, x: x + size + 2.8 * MM, y: y + size / 2, s: 7, up: 1 });
  }
  return ops;
}

// The recovery guide: a list of pages
export function guidePages(set, o) {
  const [W] = PAPERS[o.paper], page = o.density.page && layout(o.density.page), per = o.density.cols * o.density.rows, parts = page && per > 1, pages = [[]], unit = parts ? 'part' : page ? 'sheet' : 'code', Unit = unit[0].toUpperCase() + unit.slice(1);
  let ops = pages[0], y = TOP + 16;
  const say = (t, s = 9.5, b = 0, gap = 4) => {
    const max = Math.floor((W - 2 * LEFT) / (s * (b ? 0.56 : 0.5)));
    let line = '';
    const flush = () => { ops.push({ t: line, x: LEFT, y, s, b }); y += s * 1.35; line = ''; };
    for (const w of t.split(' ')) { if (line && (line + ' ' + w).length > max) flush(); line += (line ? ' ' : '') + w; }
    flush(); y += gap;
  };
  say('Recovery guide', 20, 1, 6);
  say(`${cut(o.title, 70)}   |   Backup ${set.id}   |   ${set.sheets} sheet${set.sheets > 1 ? 's' : ''}${page && !parts ? '' : `, ${set.N} ${unit}s`}   |   ${o.date}`, 9, 0, 12);
  say('The easy way', 13, 1);
  say('1. Open the installed Hardcopy app on a phone, or hardcopy.html in a computer browser. Both work without the internet. Keep a copy on a USB stick stored with these sheets.');
  say(`2. Choose Scan. Use the camera, or add photos of the sheets. Any order works${page?.photo ? '. Each sheet looks like a photo with a dot near each corner: get the whole photo and all four dots in view' : parts ? `. Fill the view with one ${per === 2 ? 'half' : 'quarter'} of a sheet at a time${per === 2 ? ', holding the phone sideways' : ''}` : page ? '' : ', and several codes can be in view at once'}.`);
  say(`3. The files appear as soon as enough ${unit}s are read${o.locked ? ' and you enter the password' : ''}. ${page ? `Up to a quarter of each ${unit} can be damaged${set.canLose ? `, and any ${set.canLose} of the ${set.N} ${unit}s can be missing` : ''}` : set.canLose ? `Any ${set.canLose} of the ${set.N} codes can be missing or damaged` : 'Every code is needed'}.`, 9.5, 0, 12);
  say('Without hardcopy.html', 13, 1);
  say(page ? 'Everything needed to write a new decoder is here and on the next page. All integers are big-endian.' : 'Everything needed to write a new decoder is below. Every code is ordinary QR text that any QR reader can read. All integers are big-endian.', 9.5, 0, 8);
  for (const t of [
    ...(page?.photo ? [`SQUARES. Each sheet is a black and white photo with a grid of ${page.W} x ${page.H} squares of ${o.density.mm.toFixed(3)} mm hidden in it, in ${page.blocks} blocks.${o.density.turned ? ' It is printed sideways: turn it a quarter turn clockwise first.' : ''} The grid fills the photo exactly; the centres of the four dots lie 5 squares out from its corners, both ways. Scan it, straighten it, and note how dark each square is on average. Squares come in pairs, one darker than the other, and which of the two it is holds the data.${page.copies > 1 ? ` Every bit is printed in ${page.copies} places.` : ''} The photo itself and its light and shade cancel out. The program on the next page turns the squares into the bytes of the sheet.`] : page ? [`SQUARES. ${parts ? `Each sheet has up to ${per} separate grids, called parts, numbered ${per === 2 ? 'from the top. They are printed sideways: turn them a quarter turn anticlockwise first' : 'from the top left, row by row'}. Each part` : 'Each sheet'} is a grid of ${page.W} x ${page.H} black and white squares of ${o.density.mm} mm, in ${page.blocks} blocks. Scan it, straighten it, and note how dark each square is. Markers sit every 48 squares, the first centred on square (6, 6) from the top left: a solid 5 x 5 middle inside a white band 2 wide, then two rings of pattern that only help an app find its way. The program on the next page turns the squares into the bytes of the ${unit}.`] : []),
    `${page ? `${unit.toUpperCase()} BYTES.` : `CODE TEXT. "${PREFIX}" followed by base45 (RFC 9285). Decoded bytes:`} [0] version = 1. [1-4] backup id. [5-6] ${unit} index i, from 0 (${parts ? `sheet 1 has parts 0 to ${per - 1}` : `printed ${page ? 'sheet numbers' : 'labels'} count from 1`}). [7-8] K, number of data ${unit}s. [9-10] N, number of ${unit}s in total. [11] G, number of groups. [12] ${page && !parts ? 'always 17' : 'sheet columns x 16 + rows'}. [13-16] L, container length. [17...] payload. Last 4 bytes: CRC-32 (as in zip) of all bytes before them.`,
    `JOINING. ${Unit}s with i < K hold data. Put their payloads in order of i, join them, and keep the first L bytes. That is the container. If no data ${unit} is missing, skip the next step.`,
    `SPARES. ${Unit}s with i >= K are spares. ${Unit} i is in group i mod G, at position p = floor(i / G). Its payload is the sum, over every data ${unit} in the same group (position d), of payload(d) x 1/(p XOR d). Arithmetic is byte by byte in GF(256) with polynomial 0x11D, where addition is XOR. The last data payload is padded with zeros. Solve these linear equations for the missing data payloads.`,
    'CONTAINER. [0] 1 = compressed with raw DEFLATE (RFC 1951), 0 = stored. [1-16] first 16 bytes of the SHA-256 of the uncompressed body. [17...] body.',
    'BODY. [0-3] length M of the manifest. Then M bytes of UTF-8 JSON: {"kind", "files": [{"path", "size", "mtime"}]}. Then the contents of each file, one after another, in that order.',
    ...(o.locked ? ['LOCKED. This backup has a password, so the joined container starts with 2 and wraps the one described above: [1] m, [2] t, [3] p, [4-19] salt, [20-31] nonce, [32...] AES-256-GCM ciphertext ending in its 16-byte tag. Bytes 0-31 are the additional data. The 32-byte key is Argon2id (version 0x13) of the password (UTF-8, NFKC form) and salt, with 2^m KiB of memory, t passes and p lanes. Decrypting gives the container.'] : []),
  ]) say(t, 9.5, 0, 7);
  y += 8;
  say('Printing and storage', 13, 1);
  say(`Print at 100%${page?.photo ? ' (actual size) on a black and white laser printer, with any toner saving mode off, on plain white paper.' : ' or "fit to page" in black on plain white paper; laser lasts longest.'}` + ' Keep sheets flat, dry and out of sunlight. After printing, scan them once to check. ' + (o.locked ? 'The contents are encrypted. Keep the password somewhere safe, apart from these sheets: without it nobody can recover them.' : 'The contents are not encrypted: anyone holding these sheets can read them.'));
  if (page) {
    ops = []; pages.push(ops); y = TOP + 16;
    say('Recovery guide: reading the squares', 16, 1, 6);
    say(`This JavaScript is a complete decoder for one ${unit}, and runs in any web browser. Call readSheet(g, ${page.W}, ${page.H}, ${page.blocks}) with the darkness of every square. Use 0 for squares that are missing or unclear${page.photo ? ', in both squares of the pair' : ''}: it repairs them.${page.photo ? '' : ' The clean white margin around the grid is not part of it.'}`, 9.5, 0, 6);
    for (const t of (page.photo ? photoReference(page.copies) : REFERENCE).split('\n')) { ops.push({ t, x: LEFT, y, s: 7.4, mono: 1 }); y += 10; }
  }
  return pages;
}

// ---------- PDF ----------
const latin = (s) => Uint8Array.from(s, (c) => (c.charCodeAt(0) < 256 ? c.charCodeAt(0) : 63));
let ruler;
const width = (t, s, b) => {
  ruler ??= document.createElement('canvas').getContext('2d');
  ruler.font = `${b ? 'bold ' : ''}100px Helvetica, Arial, sans-serif`;
  return (ruler.measureText(t).width * s) / 100;
};
function qrImage(q) {
  const SCALE = 4; // extra pixels per module, so viewers that smooth images keep crisp edges
  const w = q.n * SCALE, stride = Math.ceil(w / 8), out = new Uint8Array(stride * w);
  for (let r = 0; r < q.n; r++) {
    const row = out.subarray(r * SCALE * stride, r * SCALE * stride + stride);
    for (let x = 0; x < w; x++) if (q.dark(r, Math.floor(x / SCALE))) row[x >> 3] |= 0x80 >> (x & 7);
    for (let k = 1; k < SCALE; k++) out.set(row, (r * SCALE + k) * stride);
  }
  return { w, data: zlibSync(out, { level: 6 }) };
}

export class Pdf {
  constructor(paper, title) {
    [this.W, this.H] = PAPERS[paper];
    this.parts = []; this.pos = 0; this.offsets = []; this.pages = [];
    this.raw('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
    this.next = 7; // 1 catalog, 2 page tree, 3-4 and 6 fonts, 5 info
    this.obj(3, '<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>');
    this.obj(4, '<</Type/Font/Subtype/Type1/BaseFont/Helvetica-Bold/Encoding/WinAnsiEncoding>>');
    this.obj(6, '<</Type/Font/Subtype/Type1/BaseFont/Courier/Encoding/WinAnsiEncoding>>');
    this.obj(5, `<</Title(${this.esc(title)})/Producer(Hardcopy)>>`);
  }
  esc(s) { return s.replace(/[\\()]/g, '\\$&').replace(/[\r\n]/g, ' '); }
  raw(x) { const b = typeof x === 'string' ? latin(x) : x; this.parts.push(b); this.pos += b.length; }
  obj(n, dict, stream) {
    this.offsets[n] = this.pos;
    this.raw(`${n} 0 obj\n${dict}\n`);
    if (stream) { this.raw('stream\n'); this.raw(stream); this.raw('\nendstream\n'); }
    this.raw('endobj\n');
  }
  page(ops, [W, H] = [this.W, this.H]) {
    let c = '', images = '';
    const f = (n) => n.toFixed(3);
    for (const o of ops) {
      if (o.q) {
        const im = qrImage(o.q), id = this.next++;
        this.obj(id, `<</Type/XObject/Subtype/Image/Width ${im.w}/Height ${im.w}/ImageMask true/Decode[1 0]/BitsPerComponent 1/Filter/FlateDecode/Length ${im.data.length}>>`, im.data);
        images += `/I${id} ${id} 0 R`;
        c += `q ${f(o.s)} 0 0 ${f(o.s)} ${f(o.x)} ${f(H - o.y - o.s)} cm /I${id} Do Q\n`;
      } else if (o.photo) { // one image dot for each printer dot, so the printer has nothing to smooth or to screen
        const im = o.photo.bits(), id = this.next++, data = zlibSync(im.data, { level: 6 });
        this.obj(id, `<</Type/XObject/Subtype/Image/Width ${im.w}/Height ${im.h}/ImageMask true/Decode[1 0]/BitsPerComponent 1/Filter/FlateDecode/Length ${data.length}>>`, data);
        images += `/I${id} ${id} 0 R`;
        c += `q ${f(o.w)} 0 0 ${f(o.h)} ${f(o.x)} ${f(H - o.y - o.h)} cm /I${id} Do Q\n`;
      } else if (o.dot) {
        c += `q 1 J ${f(2 * o.dot)} w ${f(o.x)} ${f(H - o.y)} m ${f(o.x)} ${f(H - o.y)} l S Q\n`;
      } else if (o.line) {
        const [a, b, d, e] = o.line;
        c += `0.6 w ${f(a)} ${f(H - b)} m ${f(d)} ${f(H - e)} l S\n`;
      } else {
        const flip = o.up ? width(o.t, o.s, o.b) / 2 : 0;
        const shift = o.right ? width(o.t, o.s, o.b) : 0;
        c += `BT /F${o.mono ? 3 : o.b ? 2 : 1} ${o.s} Tf ${o.up ? `0 1 -1 0 ${f(o.x)} ${f(H - o.y - flip)} Tm` : `${f(o.x - shift)} ${f(H - o.y)} Td`} (${this.esc(o.t)}) Tj ET\n`;
      }
    }
    const body = latin(c), cid = this.next++, pid = this.next++;
    this.obj(cid, `<</Length ${body.length}>>`, body);
    this.obj(pid, `<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${W} ${H}]/Contents ${cid} 0 R/Resources<</Font<</F1 3 0 R/F2 4 0 R/F3 6 0 R>>/XObject<<${images}>>>>>>`);
    this.pages.push(pid);
  }
  blob() {
    this.obj(2, `<</Type/Pages/Count ${this.pages.length}/Kids[${this.pages.map((p) => `${p} 0 R`).join(' ')}]>>`);
    this.obj(1, '<</Type/Catalog/Pages 2 0 R>>');
    const at = this.pos;
    let x = `xref\n0 ${this.next}\n0000000000 65535 f \n`;
    for (let i = 1; i < this.next; i++) x += `${String(this.offsets[i]).padStart(10, '0')} 00000 n \n`;
    this.raw(`${x}trailer\n<</Size ${this.next}/Root 1 0 R/Info 5 0 R>>\nstartxref\n${at}\n%%EOF\n`);
    return new Blob(this.parts, { type: 'application/pdf' });
  }
}

export function drawPage(canvas, ops, [W, H], scale) {
  const g = canvas.getContext('2d');
  canvas.width = Math.round(W * scale); canvas.height = Math.round(H * scale);
  g.fillStyle = '#fff'; g.fillRect(0, 0, canvas.width, canvas.height);
  g.scale(scale, scale); g.fillStyle = '#000';
  for (const o of ops) {
    if (o.q && o.q.n > 200) { // full page: too many squares to draw one by one
      const { n, dark } = o.q, c = document.createElement('canvas'); c.width = c.height = n;
      const cg = c.getContext('2d'), im = cg.createImageData(n, n); for (let i = 0; i < n * n; i++) if (dark(Math.floor(i / n), i % n)) im.data[i * 4 + 3] = 255;
      cg.putImageData(im, 0, 0); g.imageSmoothingQuality = 'high'; g.drawImage(c, o.x, o.y, o.s, o.s);
    } else if (o.q) {
      const m = o.s / o.q.n;
      g.beginPath();
      for (let r = 0; r < o.q.n; r++) for (let c = 0; c < o.q.n; c++) if (o.q.dark(r, c)) g.rect(o.x + c * m, o.y + r * m, m, m);
      g.fill();
    } else if (o.photo) {
      const { w, grey } = o.photo, c = document.createElement('canvas'), W = (c.width = w / FINE), H = (c.height = grey.length / w / FINE), sum = new Float32Array(W * H); // one pixel per square: shrinking more than that at once skips pixels, and looks grainier than the print
      grey.forEach((v, i) => { sum[((i / w / FINE) | 0) * W + (((i % w) / FINE) | 0)] += v / FINE / FINE; });
      const cg = c.getContext('2d'), im = cg.createImageData(W, H); new Uint32Array(im.data.buffer).set(Uint32Array.from(sum, (v) => 0xff000000 | (Math.round(v) * 0x10101)));
      cg.putImageData(im, 0, 0); g.imageSmoothingQuality = 'high'; g.drawImage(c, o.x, o.y, o.w, o.h);
    } else if (o.dot) {
      g.beginPath(); g.arc(o.x, o.y, o.dot, 0, 7); g.fill();
    } else if (o.line) {
      g.lineWidth = 0.6; g.beginPath(); g.moveTo(o.line[0], o.line[1]); g.lineTo(o.line[2], o.line[3]); g.stroke();
    } else {
      g.font = `${o.b ? 'bold ' : ''}${o.s}px Helvetica, Arial, sans-serif`;
      g.textAlign = o.right ? 'right' : o.up ? 'center' : 'left';
      g.save(); g.translate(o.x, o.y); if (o.up) g.rotate(-Math.PI / 2);
      g.fillText(o.t, 0, 0); g.restore();
    }
  }
}
