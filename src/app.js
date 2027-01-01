import { zipSync } from 'fflate';
import * as C from './core.js';
import { DENSITIES, PAGES, photoDensity, sizeOf, shardMax, sheetOps, guidePages, drawPage, Pdf } from './sheets.js';
import { greys, stand, FINE } from './photo.js';
import { layout } from './page.js';
import { LOCK_OVERHEAD } from './lock.js';
import { createOverlay, FINISH } from './overlay.js';
import scanSource from 'worker:scan';
import pageSource from 'worker:pages';
import jobSource from 'worker:jobs';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const pause = () => new Promise((r) => setTimeout(r));
const fmt = (n) => (n < 1000 ? `${n} B` : n < 1e6 ? `${(n / 1e3).toFixed(1)} KB` : `${(n / 1e6).toFixed(1)} MB`);
const count = (n, w) => `${n.toLocaleString('en-US')} ${w}${n === 1 ? '' : 's'}`;

// Runs one job from jobs.js in its own worker; cancel() stops it at once
function runJob(message) {
  const url = URL.createObjectURL(new Blob([jobSource], { type: 'text/javascript' })), w = new Worker(url);
  const end = () => { w.terminate(); URL.revokeObjectURL(url); };
  const done = new Promise((ok, fail) => {
    w.onmessage = ({ data }) => { end(); data.error ? fail(new Error(data.error)) : ok(data.result); };
    w.onerror = (e) => { end(); fail(new Error(e.message || 'There was not enough memory for this.')); };
  });
  w.postMessage(message);
  return { done, cancel: end };
}

// ---------- tabs ----------
const tabs = ['make', 'scan'];
function show(name, focus) {
  for (const t of tabs) {
    const on = t === name;
    $(t).hidden = !on; $(`tab-${t}`).setAttribute('aria-selected', on); $(`tab-${t}`).tabIndex = on ? 0 : -1;
    if (on && focus) $(`tab-${t}`).focus();
  }
  if (name !== 'scan') stopCamera();
  history.replaceState(null, '', location.href.split('#')[0] + (name === 'scan' ? '#scan-sheets' : ''));
}
for (const t of tabs) {
  $(`tab-${t}`).onclick = () => show(t);
  $(`tab-${t}`).onkeydown = (e) => { if (/^Arrow(Left|Right)$/.test(e.key)) show(tabs.find((x) => x !== t), true); };
}

// ---------- make: inputs ----------
const MAX_TOTAL = 100e6, WARN_SHEETS = 50, MAX_SHEETS = 2000;
let files = []; // {path, data, mtime}
const isImage = (p) => /\.(jpe?g|png|webp|bmp|avif|heic|heif)$/i.test(p);

async function addFiles(list) { // [{file, path}]
  inputNote = '';
  const failed = []; let total = files.reduce((n, f) => n + f.data.length, 0);
  for (const { file, path } of list) {
    if (/(^|\/)(\.DS_Store|Thumbs\.db)$/.test(path)) continue;
    if (total + file.size > MAX_TOTAL) { failed.push(`${path} was left out: a backup can hold up to 100 MB before compression.`); continue; }
    total += file.size;
    try {
      const item = { path: C.safePath(path), data: new Uint8Array(await file.arrayBuffer()), mtime: file.lastModified };
      files = files.filter((f) => f.path !== item.path).concat(item);
    } catch { failed.push(`${path} could not be read.`); }
  }
  listFiles(); refresh();
  if (failed.length) inputNote = failed.slice(0, 3).join(' ') + (failed.length > 3 ? ` And ${failed.length - 3} more.` : '');
  $('make-err').textContent = inputNote;
}
function listFiles() {
  const shown = files.slice(0, 200);
  $('files').replaceChildren(...shown.map((f) => {
    const b = el('button', { type: 'button', textContent: 'Remove', onclick: () => { files = files.filter((x) => x !== f); inputNote = ''; listFiles(); refresh(); } });
    b.setAttribute('aria-label', `Remove ${f.path}`);
    return el('li', {}, el('span', { className: 'n', textContent: f.path }), el('span', { className: 'z', textContent: fmt(f.data.length) }), b);
  }), ...(files.length > 200 ? [el('li', { textContent: `and ${count(files.length - 200, 'more file')}` })] : []));
  $('clear').hidden = !files.length;
  $('shrink-field').hidden = !files.some((f) => isImage(f.path));
}
async function walk(entry, prefix = '') {
  if (entry.isFile) return [{ file: await new Promise((a, b) => entry.file(a, b)), path: prefix + entry.name }];
  const reader = entry.createReader(), out = [];
  for (;;) { // readEntries returns at most 100 at a time
    const batch = await new Promise((a, b) => reader.readEntries(a, b));
    if (!batch.length) return out;
    for (const e of batch) out.push(...await walk(e, `${prefix}${entry.name}/`));
  }
}
$('add-files').onclick = () => $('in-files').click();
$('add-folder').onclick = () => $('in-folder').click();
$('clear').onclick = () => { files = []; inputNote = ''; listFiles(); refresh(); };
for (const id of ['in-files', 'in-folder']) $(id).onchange = (e) => {
  addFiles([...e.target.files].map((file) => ({ file, path: file.webkitRelativePath || file.name }))); e.target.value = '';
};
document.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); $('drop').classList.add('over'); } });
document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) $('drop').classList.remove('over'); });
document.addEventListener('drop', async (e) => {
  $('drop').classList.remove('over');
  if (!e.dataTransfer.files.length) return;
  e.preventDefault();
  if (!$('scan').hidden) return readPhotos([...e.dataTransfer.files]);
  const plain = [...e.dataTransfer.files];
  const entries = [...e.dataTransfer.items].map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
  try { addFiles(entries.length ? (await Promise.all(entries.map((x) => walk(x)))).flat() : plain.map((file) => ({ file, path: file.name }))); }
  catch { $('make-err').textContent = 'That folder could not be read. Try the Add folder button.'; }
});

const shrunk = new WeakMap();
async function shrinkImage(f, max) {
  const cache = shrunk.get(f) ?? shrunk.set(f, {}).get(f);
  if (cache[max]) return cache[max];
  let out = f;
  try {
    const bmp = await createImageBitmap(new Blob([f.data])), k = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = el('canvas', { width: Math.max(1, Math.round(bmp.width * k)), height: Math.max(1, Math.round(bmp.height * k)) });
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const get = (type) => new Promise((r) => c.toBlob(r, type, 0.6));
    let blob = await get('image/webp');
    if (blob?.type !== 'image/webp') { // Safari cannot write WebP
      const g = c.getContext('2d'); g.globalCompositeOperation = 'destination-over'; g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
      blob = await get('image/jpeg');
    }
    if (blob.size < f.data.length) out = { path: `${f.path.replace(/\.[^.]+$/, '')}.${blob.type.split('/')[1].replace('jpeg', 'jpg')}`, data: new Uint8Array(await blob.arrayBuffer()), mtime: f.mtime };
  } catch { /* the browser cannot open this image: keep the original */ }
  return (cache[max] = out);
}

// ---------- make: estimate, preview, PDF ----------
let run = 0, timer, job = null, urls = [], packing = null, packed = null, inputNote = '', photo = null, photoReady = null;
function refresh(sameData) {
  clearTimeout(timer); run++; job = null;
  packing?.cancel(); packing = null;
  if (sameData !== true) packed = null;
  $('go').disabled = true; $('go').hidden = false; $('made').hidden = true; $('warn').hidden = true; $('bar').hidden = true;
  timer = setTimeout(estimate, 250);
}
async function estimate() {
  const me = run, text = $('text').value, max = +$('shrink').value;
  $('make-err').textContent = inputNote;
  if (!files.length && !text) {
    $('stack').className = 'stack'; $('est').textContent = $('est-more').textContent = ''; return;
  }
  $('est').textContent = 'Measuring...'; await pause();
  try {
    let list = files;
    if (max) { list = []; for (const f of files) list.push(isImage(f.path) ? await shrinkImage(f, max) : f); }
    if (me !== run) return;
    // Shrinking can make a.png and a.jpg collide
    const used = new Set();
    list = list.map((f) => {
      let path = f.path;
      for (let n = 2; used.has(path); n++) path = f.path.replace(/(\.[^./]+)?$/, `-${n}$1`);
      used.add(path); return { ...f, path };
    });
    const kind = files.length ? 'files' : 'text';
    if (text) {
      let path = 'note.txt';
      for (let n = 2; used.has(path); n++) path = `note-${n}.txt`;
      list = [...list, { path, data: new TextEncoder().encode(text) }];
    }
    if (!packed) {
      packing = runJob({ job: 'pack', files: list, kind });
      const result = await packing.done;
      if (me !== run) return;
      packed = result;
    }
    const locked = !!$('pass').value, container = packed, qr = $('qr').checked, size = $('density').value, paper = $('paper').value, length = container.length + (locked ? LOCK_OVERHEAD : 0);
    // A short note leaves room for bigger, more forgiving squares
    const density = photo ? photoDensity(size, photo.width, photo.height) : qr ? DENSITIES[size] : PAGES[size === 'balanced' && length <= shardMax(PAGES.easy) ? 'easy' : size];
    const p = C.plan(length, { shardMax: shardMax(density), spare: +$('spare').value, perSheet: density.cols * density.rows, whole: !qr });
    // File names would show on locked sheets, so don't use them as the title
    const auto = locked ? 'Locked backup' : kind === 'text' ? 'Text note' : files.length === 1 && !text ? files[0].path.split('/').pop() : new Set(files.map((f) => f.path.split('/')[0])).size === 1 ? files[0].path.split('/')[0] : `${list.length} files`;
    $('title').placeholder = photo ? '' : auto;
    const total = list.reduce((n, f) => n + f.data.length, 0);
    $('est').textContent = qr ? `${count(p.sheets, 'sheet')}, ${count(p.N, 'code')}` : count(p.sheets, 'sheet');
    $('shrink-hint').textContent = !max && p.sheets > 10 ? 'Photos take many sheets. Shrinking them loses detail but saves a lot of paper.' : '';
    if (p.N > C.MAX_CODES || p.sheets > MAX_SHEETS) throw new Error(`This would take ${count(p.sheets, 'sheet')}, more than one backup can hold. Remove some files or shrink the images.`);
    $('pic-hint').textContent = !photo ? PIC_HINT : 'Print at 100% on a black and white laser printer. To scan, get the whole photo and its four corner dots in view. Level 1 looks most like a photo; higher levels hold more but are grainier.';
    $('est-more').textContent = `${fmt(total)}, stored as ${fmt(container.length)}. ${qr ? !p.canLose ? 'Every code is needed: none can be lost.' : `Any ${p.canLose === 1 ? 'one code' : `${p.canLose} codes`}${p.canLoseSheets ? ` or ${count(p.canLoseSheets, 'whole sheet')}` : ''} can be lost.` : p.canLose ? `Any ${p.canLoseSheets === 1 ? 'one sheet' : p.canLoseSheets ? `${p.canLoseSheets} sheets` : `${p.canLose} of the ${p.N} parts`} can be lost, and up to a quarter of ${p.N - p.canLose === 1 ? 'the other' : `each of the other${p.perSheet > 1 ? ' parts' : 's'}`} damaged.` : p.N > 1 ? `Every ${p.perSheet > 1 ? 'part' : 'sheet'} is needed, and up to a quarter of each can be damaged.` : 'Up to a quarter of the sheet can be damaged. Print two if losing it would hurt.'} The PDF adds a ${qr ? 'one' : 'two'}-page recovery guide.`;
    if (p.sheets > WARN_SHEETS) {
      $('warn').textContent = `That is ${count(p.sheets, 'sheet')} to print, store and scan. Consider removing files${files.some((f) => isImage(f.path)) && !max ? ', shrinking the images' : ''}${$('density').value === (qr || photo ? 'dense' : 'four') ? '' : ' or choosing a higher compression level'}.`;
      $('warn').hidden = false;
    }
    $('go').textContent = p.sheets > WARN_SHEETS ? `Make ${count(p.sheets, 'sheet')} anyway` : 'Make PDF';
    // Locking is slow and happens when the PDF is made. Until then the preview shows stand-in codes.
    const stand = locked ? new Uint8Array(p.length) : container;
    if (locked) crypto.getRandomValues(stand.subarray(0, 60000));
    const set = C.makeSet(stand, p, density.cols, density.rows);
    const o = { paper, density, title: $('title').value.trim() || auto, date: new Date().toLocaleDateString('en-CA'), locked, caption: $('title').value.trim(), photo: photo && photoFor(density) };
    $('stack').style.aspectRatio = sizeOf(o).join('/');
    drawPage($('preview'), sheetOps(set, 0, o), sizeOf(o), photo ? ($('stack').clientWidth * (devicePixelRatio || 1)) / sizeOf(o)[0] : 2); // a halftone looks wrong unless drawn at the size it is shown
    $('stack').className = `stack on${p.sheets > 1 ? ' many' : ''}`;
    job = { set, o, p, container }; $('go').disabled = false;
  } catch (e) { if (me === run) { $('est').textContent = $('est-more').textContent = ''; $('stack').className = 'stack'; $('make-err').textContent = e.message; } }
}
$('text').oninput = $('shrink').onchange = () => refresh();
$('title').oninput = () => refresh(true);
for (const id of ['density', 'spare', 'paper', 'qr']) $(id).onchange = () => refresh(true);

// ---------- make: QR codes, for the nostalgic ----------
function kindChanged() {
  const few = $('qr').checked || !!photo; for (const o of $('density').options) o.hidden = o.disabled = few && !DENSITIES[o.value]; // QR codes and photos stop at level 3
  if (few && !DENSITIES[$('density').value]) $('density').value = 'dense';
  $('spare-label').textContent = $('qr').checked ? 'Spare codes' : 'Spare sheets';
}
$('qr').addEventListener('change', () => { if ($('qr').checked) setPhoto(null); kindChanged(); });
const legacy = document.querySelector('.legacy');
function tip(open) { legacy.classList.toggle('open', open); legacy.classList.toggle('shut', !open); $('qr-why').setAttribute('aria-expanded', open); }
$('qr-why').onclick = () => tip(!legacy.classList.contains('open'));
legacy.onpointerleave = (e) => { if (e.pointerType === 'mouse') { tip(false); legacy.classList.remove('shut'); } };
document.addEventListener('pointerdown', (e) => { if (!legacy.contains(e.target)) { tip(false); legacy.classList.remove('shut'); } });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') tip(false); });

// ---------- make: hidden in a photo ----------
const PIC_HINT = $('pic-hint').textContent;
function setPhoto(p) {
  photo?.close(); photo = p; photoReady = null; $('pic-clear').hidden = $('pic-thumb').hidden = !p; $('pic-add').textContent = p ? 'Change photo' : 'Choose photo'; if (!p) { $('pic-hint').textContent = PIC_HINT; return; }
  const c = $('pic-thumb'); c.height = 88; c.width = Math.round(Math.min(2.5, p.width / p.height) * 88); const k = Math.max(c.width / p.width, 88 / p.height); c.getContext('2d').drawImage(p, (c.width - p.width * k) / 2, 0, p.width * k, p.height * k);
}
// The photo in greys, cut to the shape of the page and standing up
function photoFor({ page, turned }) {
  if (photoReady?.page === page) return photoReady.data;
  const l = layout(page), w = (turned ? l.H : l.W) * FINE, h = (turned ? l.W : l.H) * FINE, k = Math.max(w / photo.width, h / photo.height), c = el('canvas', { width: w, height: h }), g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, w, h); g.imageSmoothingQuality = 'high'; g.drawImage(photo, (w - photo.width * k) / 2, (h - photo.height * k) / 2, photo.width * k, photo.height * k);
  const grey = greys(g.getImageData(0, 0, w, h)); photoReady = { page, data: turned ? stand(grey, w) : grey }; return photoReady.data;
}
$('pic-add').onclick = () => $('in-pic').click();
$('pic-clear').onclick = () => { setPhoto(null); kindChanged(); refresh(true); $('pic-add').focus(); };
$('in-pic').onchange = async (e) => {
  const [f] = e.target.files; e.target.value = ''; if (!f) return;
  try { const p = await createImageBitmap(f); inputNote = ''; $('qr').checked = false; setPhoto(p); kindChanged(); refresh(true); } catch { inputNote = `${f.name} could not be opened as a picture. Try a JPEG or PNG.`; $('make-err').textContent = inputNote; }
};

// ---------- make: password ----------
function passwordChanged() {
  const n = $('pass').value.length;
  $('pass-more').hidden = !n;
  if (!n) $('pass2').value = '';
  $('pass-hint').textContent = `${n < 16 ? 'Longer is safer: use five or more random words, or Suggest one. ' : ''}Keep it apart from the sheets. There is no reset: without it, the data is gone. The title above is printed unencrypted.`;
  refresh(true);
}
$('pass').oninput = passwordChanged;
$('pass2').oninput = () => { $('make-err').textContent = inputNote; };
function showPassword(on) { $('pass').type = $('pass2').type = on ? 'text' : 'password'; $('pass-show').setAttribute('aria-pressed', on); $('pass-show').textContent = on ? 'Hide' : 'Show'; }
$('pass-show').onclick = () => showPassword($('pass').type === 'password');
$('pass-new').onclick = () => { // 24 characters from 32 = 120 random bits, with no look-alikes
  const abc = 'abcdefghijkmnpqrstuvwxyz23456789', pick = crypto.getRandomValues(new Uint8Array(24));
  $('pass').value = $('pass2').value = Array.from(pick, (b) => abc[b & 31]).join('').replace(/.{4}(?=.)/g, '$&-');
  showPassword(true); passwordChanged();
};
$('paper').value = /-(US|CA|MX|PH)$/.test(navigator.language) ? 'letter' : 'a4';

$('go').onclick = async () => {
  if (!job) return;
  const password = $('pass').value;
  if (job.o.locked) {
    const wrong = password.length < 8 ? 'Use a password of at least 8 characters.' : password !== $('pass2').value ? 'The two passwords do not match.' : '';
    $('make-err').textContent = wrong;
    if (wrong) { $(password.length < 8 ? 'pass' : 'pass2').focus(); return; }
  }
  const me = run, { o, p, container } = job, pdf = new Pdf(o.paper, o.title);
  let { set } = job;
  $('go').disabled = true; $('bar').hidden = false; $('bar').removeAttribute('value');
  try {
    if (o.locked) {
      packing = runJob({ job: 'lock', container, password });
      const sealed = await packing.done;
      if (me !== run) return;
      set = C.makeSet(sealed, p, o.density.cols, o.density.rows);
    }
    for (const g of guidePages(set, o)) pdf.page(g);
    for (let s = 0; s < set.sheets; s++) {
      $('bar').value = s / set.sheets; await pause();
      if (me !== run) return;
      pdf.page(sheetOps(set, s, o), sizeOf(o));
    }
    urls.forEach(URL.revokeObjectURL);
    const url = URL.createObjectURL(pdf.blob()); urls = [url];
    Object.assign($('save'), { href: url, download: `${o.title.replace(/[^\p{L}\p{N}._ -]+/gu, '-')} hardcopy ${set.id}.pdf` });
    $('view').href = url;
    $('go').hidden = true; $('made').hidden = false; $('save').focus();
  } catch (e) { if (me !== run) return; $('make-err').textContent = `The PDF could not be made: ${e.message}`; $('go').disabled = false; }
  finally { if (me === run) $('bar').hidden = true; }
};

// ---------- scan: decoders, one for QR codes and one for full pages ----------
function decoder(source) {
  let worker, seq = 0; const waiting = new Map();
  return (message, image) => {
    if (!worker) {
      worker = new Worker(URL.createObjectURL(new Blob([source], { type: 'text/javascript' })));
      worker.onmessage = ({ data }) => { waiting.get(data.id)?.(data); waiting.delete(data.id); };
      worker.onerror = () => { $('scan-err').textContent = 'The sheet reader could not start in this browser.'; };
    }
    return new Promise((r) => { waiting.set(++seq, r); worker.postMessage({ id: seq, image, ...message }, [image.data.buffer]); });
  };
}
const askQr = decoder(scanSource), readPage = decoder(pageSource);
const readQr = (image, thorough) => askQr({ thorough, have: current && { key: current.key, list: [...current.shards.keys()] } }, image);

// ---------- scan: progress ----------
const sets = new Map(); let current = null;
const isPages = C.isPages, unitOf = (s) => (!isPages(s) ? 'code' : s.cols * s.rows > 1 ? 'part' : 'sheet');
function accept(h) { // a parsed code or page -> 'new' | 'seen' | null
  if (!h) return null;
  if (!sets.has(h.key)) sets.set(h.key, Object.assign(new C.Collector(h), { key: h.key }));
  const s = sets.get(h.key), fresh = !s.output && s.add(h);
  if (current !== s && (fresh || !current)) { current = s; drawSlices(); }
  if (!fresh) return 'seen';
  const tile = tileOf(h.index); tile?.style.removeProperty('--f'); tile?.classList.add('got', 'pop');
  updateProgress();
  if (s.complete) finish(s);
  return 'new';
}
const tileOf = (i) => $('slices').querySelector(`[data-i="${i}"]`);
// Every page carries a small tag, which places it on its sheet before it has been read, once the backup is known
function indexOf(page) {
  const s = current; if (!s || s.output || !isPages(s) || s.N > 256 || !(page.quality > 0) || (s.layout && s.layout !== page.layout)) return -1;
  const i = (page.tag - parseInt(s.id.slice(0, 2), 16)) & 255; return i < s.N ? i : -1;
}
function progressOf(page) {
  const s = current, i = indexOf(page); if (i < 0 || s.shards.has(i)) return;
  (s.partly ??= new Map()).set(i, page.have); tileOf(i)?.style.setProperty('--f', page.have);
  const sheet = Math.floor(i / (s.cols * s.rows)); if (page.have > 0.1 && sheet !== lastSheet) reveal(sheet);
}
// The reader looks at one unread part at a time. This adds the parts of the same sheet that are done, placed by where they are printed.
function partsAround(page) {
  const s = current, i = indexOf(page), per = s ? s.cols * s.rows : 1, out = [], first = i - (i % per); if (i < 0 || per < 2) return out;
  const w = page.cols + 0.5, h = page.rows + 0.5; // from one part to the next, in cells
  for (let j = first; j < Math.min(s.N, first + per); j++) if (j !== i && s.shards.has(j)) {
    const right = (j % s.cols) - (i % s.cols), down = Math.floor((j - first) / s.cols) - Math.floor((i - first) / s.cols);
    out.push({ ...page, key: `${page.layout}-${(page.tag + j - i) & 255}`, cells: page.cells.map(() => 1), have: 1, state: 'seen', beside: per === 2 ? [down * w, 0] : [right * w, down * h] }); // two to a sheet are printed sideways
  }
  return out;
}
function drawSlices() {
  const s = current, per = s.cols * s.rows;
  $('slices').replaceChildren(...Array.from({ length: Math.ceil(s.N / per) }, (_, p) => {
    const grid = el('i');
    grid.style.gridTemplateColumns = `repeat(${s.cols},1fr)`;
    for (let i = p * per; i < (p + 1) * per; i++) {
      const b = el('b', { className: i >= s.N ? 'none' : s.shards.has(i) ? 'got' : s.output ? 'made' : '', title: unitOf(s) === 'sheet' ? '' : `${unitOf(s) === 'part' ? 'Part' : 'Code'} ${unitOf(s) === 'part' ? i - p * per + 1 : i + 1}` });
      if (!s.output && !s.shards.has(i) && s.partly?.has(i)) b.style.setProperty('--f', s.partly.get(i));
      b.dataset.i = i; grid.append(b);
    }
    return el('div', { className: `mini${isPages(s) ? ' whole' : ''}${per === 2 ? ' sideways' : ''}` }, grid, el('span', { textContent: `Sheet ${p + 1}` }));
  }));
  lastSheet = -1; updateProgress(); drawResult(); fitCamera();
}
function updateProgress() {
  const s = current; $('progress').hidden = !s;
  $('sets').hidden = sets.size < 2;
  $('sets').replaceChildren(...[...sets.values()].map((x) => {
    const b = el('button', { type: 'button', textContent: `${x.id}: ${x.output ? 'done' : `${x.have()} of ${x.K}`}`, onclick: () => { current = x; drawSlices(); } });
    b.setAttribute('aria-pressed', x === s); return b;
  }));
  if (!s) return;
  const have = s.have(), per = s.cols * s.rows, left = [], unit = unitOf(s);
  $('count').textContent = s.output ? `Rebuilt from ${count(s.shards.size, unit)}` : `${have} of ${count(s.K, unit)}`;
  [...$('slices').children].forEach((m, p) => {
    const n = Math.min(per, s.N - p * per); let got = 0;
    for (let i = p * per; i < p * per + n; i++) got += s.shards.has(i);
    m.classList.toggle('full', got === n);
    if (got < n) left.push(p + 1);
  });
  $('need').textContent = s.output || s.complete ? '' : unit === 'sheet' ? `Backup ${s.id}. Any ${s.K - have === 1 ? 'one' : s.K - have} of these will finish it: ${left.length === 1 ? 'sheet' : 'sheets'} ${left.slice(0, 8).join(', ')}${left.length > 8 ? '...' : ''}.` : `Backup ${s.id}. ${s.K - have} more to go; any unscanned ${unit} on ${left.length === 1 ? 'sheet' : 'sheets'} ${left.slice(0, 8).join(', ')}${left.length > 8 ? '...' : ''} can help.`;
}
// The camera's box takes the shape of its picture, so nothing is cut off. On short screens, scroll it to the top so the progress fits below.
function fitCamera() {
  const { videoWidth: w, videoHeight: h } = $('video'), scan = $('scan');
  if (!scan.classList.contains('live') || !w) return;
  scan.style.setProperty('--r', w / h); scan.classList.toggle('tall', w / h < 0.7);
  if (Math.max($('cam').getBoundingClientRect().bottom, $('tools').getBoundingClientRect().bottom) + 200 > innerHeight) $('cam').scrollIntoView({ block: 'start' });
}
$('video').onresize = fitCamera; addEventListener('orientationchange', () => setTimeout(fitCamera, 300)); // the phone was turned
// Keep the sheet being scanned in view, moving only the row of sheets and never the page
let lastSheet = -1;
function reveal(sheet) {
  const box = $('slices'), m = box.children[sheet];
  if (!m) return;
  lastSheet = sheet;
  box.querySelector('.now')?.classList.remove('now'); m.classList.add('now');
  const a = box.getBoundingClientRect(), b = m.getBoundingClientRect();
  const move = (lo, hi, min, max) => (lo < min || hi > max ? (lo + hi - min - max) / 2 : 0);
  const left = move(b.left, b.right, a.left, a.right), top = move(b.top, b.bottom, a.top, a.bottom);
  if (left || top) box.scrollBy({ left, top, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}
// hits: Hardcopy codes in this frame. New codes win; otherwise follow the sheet most of them are on.
let seenTimer;
function follow(hits, reading) {
  const fresh = hits.filter((h) => h.fresh), use = (fresh.length ? fresh : hits).filter((h) => h.key === current?.key);
  if (!use.length) return;
  const per = current.cols * current.rows, tally = new Map();
  for (const h of use) { const p = Math.floor(h.index / per); tally.set(p, (tally.get(p) ?? 0) + 1); }
  const sheet = [...tally].sort((a, b) => b[1] - a[1])[0][0];
  if (fresh.length || sheet !== lastSheet) reveal(sheet);
  if (!fresh.length && (reading || ($('seen').classList.contains('new') && !$('seen').hidden))) return; // let the good news stay a moment
  say(fresh.length ? `Sheet ${sheet + 1}: ${unitOf(current) === 'sheet' ? 'read' : unitOf(current) === 'part' ? `part ${use.map((h) => (h.index % per) + 1).join(' and ')} read` : `${tally.get(sheet)} new`}` : `Sheet ${sheet + 1}: already scanned`, fresh.length > 0);
}
function say(text, good) {
  $('seen').textContent = text;
  $('seen').classList.toggle('new', good); $('seen').hidden = false;
  clearTimeout(seenTimer); seenTimer = setTimeout(() => { $('seen').hidden = true; }, 1200);
}
function finish(s) {
  s.output = { busy: true };
  const live = closing = !!stream, me = ++session; // stops reading, but lets the last page finish its ripple before the camera closes
  const shown = live ? new Promise((r) => setTimeout(r, FINISH)).then(() => { if (me === session) stopCamera(); }) : null;
  if (!live) stopCamera();
  if (shown) shown.then(() => { if (current === s) drawSlices(); }); else drawSlices();
  open(s, undefined, shown);
}
async function open(s, password, shown) {
  try {
    s.container ??= s.join();
    s.output = await runJob({ job: 'open', container: s.container, password }).done;
    if (!s.output.locked) s.container = null;
  } catch (e) {
    s.output = password === undefined ? { error: `${e.message} Clear the scanned sheets and scan the sheets again.` } : { locked: true, problem: e.message };
  }
  await shown;
  if (current !== s) { if (current) updateProgress(); return; }
  updateProgress(); drawResult();
  if (s.output.locked) $('unlock').querySelector('input').focus({ preventScroll: true }); else $('result').focus({ preventScroll: true });
  $('result').scrollIntoView({ block: 'start' });
}
function unlockForm(s) {
  const input = el('input', { type: 'password', id: 'unlock-pass', autocomplete: 'off', spellcheck: false }), go = el('button', { type: 'submit', className: 'primary', textContent: 'Unlock' });
  input.setAttribute('autocapitalize', 'off');
  const see = el('button', { type: 'button', textContent: 'Show', onclick: () => { const on = input.type === 'password'; input.type = on ? 'text' : 'password'; see.textContent = on ? 'Hide' : 'Show'; } });
  const form = el('form', { id: 'unlock' }, el('label', { htmlFor: 'unlock-pass', textContent: 'Password' }), el('div', { className: 'row' }, input, see, go), el('p', { className: 'err', role: 'alert', textContent: s.output.problem ?? '' }));
  form.onsubmit = (e) => {
    e.preventDefault();
    if (!input.value || go.disabled) return;
    go.disabled = true; go.textContent = 'Unlocking...'; form.querySelector('.err').textContent = '';
    open(s, input.value);
  };
  return form;
}
const TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', avif: 'image/avif', bmp: 'image/bmp', pdf: 'application/pdf', zip: 'application/zip' };
const ext = (p) => p.split('.').pop().toLowerCase();
function asText(f) {
  if (f.data.length > 2e6) return null;
  try { const t = new TextDecoder('utf-8', { fatal: true }).decode(f.data); return /[\x00-\x08\x0e-\x1f]/.test(t) ? null : t; } catch { return null; }
}
let outUrls = [];
function drawResult() {
  const box = $('result'), o = current?.output;
  outUrls.forEach(URL.revokeObjectURL); outUrls = [];
  box.hidden = !o || !!o.busy; box.replaceChildren();
  if (box.hidden) return;
  if (o.locked) { box.append(el('h2', { textContent: 'This backup is locked' }), unlockForm(current)); return; }
  if (o.error) { box.append(el('p', { className: 'err', textContent: o.error })); return; }
  const link = (data, path, label, primary) => {
    const url = URL.createObjectURL(new Blob([data], { type: TYPES[ext(path)] || 'application/octet-stream' })); outUrls.push(url);
    return el('a', { href: url, download: path.split('/').pop(), textContent: label, className: primary ? 'primary' : '' });
  };
  // Phones: the share sheet is the dependable way to save a file from an installed app
  const share = (data, path) => {
    const file = new File([data], path.split('/').pop(), { type: TYPES[ext(path)] || (asText({ data }) !== null ? 'text/plain' : 'application/octet-stream') });
    if (!matchMedia('(pointer: coarse)').matches || !navigator.canShare?.({ files: [file] })) return '';
    return el('button', { type: 'button', textContent: 'Share or save to phone', onclick: () => navigator.share({ files: [file] }).catch(() => {}) });
  };
  const [f] = o.files, one = o.files.length === 1, text = one ? asText(f) : null;
  box.append(el('h2', { textContent: o.kind === 'text' ? 'Your text' : one ? f.path.split('/').pop() : count(o.files.length, 'file') }));
  if (text !== null) {
    const copy = el('button', { type: 'button', textContent: 'Copy text' });
    copy.onclick = async () => {
      try { await navigator.clipboard.writeText(text); copy.textContent = 'Copied'; }
      catch { getSelection().selectAllChildren(box.querySelector('pre')); copy.textContent = 'Selected. Copy it now'; }
    };
    box.append(el('pre', { textContent: text }), el('div', { className: 'row' }, copy, link(f.data, f.path, 'Save as file', true), share(f.data, f.path)));
  } else if (one) {
    const a = link(f.data, f.path, `Save file (${fmt(f.data.length)})`, true);
    if (TYPES[ext(f.path)]?.startsWith('image/')) box.append(el('img', { src: a.href, alt: f.path }));
    box.append(el('div', { className: 'row' }, a, share(f.data, f.path)));
  } else {
    const tree = Object.create(null);
    for (const x of o.files) tree[x.path] = x.data;
    const zip = zipSync(tree), name = `hardcopy-${current.id}.zip`;
    box.append(el('div', { className: 'row' }, link(zip, name, 'Save all as zip', true), share(zip, name)),
      el('ul', { className: 'files' }, ...o.files.slice(0, 500).map((x) => el('li', {}, el('span', { className: 'n', textContent: x.path }), el('span', { className: 'z', textContent: fmt(x.data.length) }), link(x.data, x.path, 'Save')))));
  }
}
$('reset').onclick = () => { if (closing) stopCamera(); sets.clear(); current = null; $('progress').hidden = $('sets').hidden = $('result').hidden = true; $('scan-note').textContent = $('scan-err').textContent = ''; };

// ---------- scan: camera ----------
const overlay = createOverlay($('overlay'), $('video'));
let stream = null, closing = false, session = 0, audio = null, soundOn = true, lock = null;
function tick() {
  navigator.vibrate?.(25);
  if (!soundOn || !audio) return;
  const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime;
  o.frequency.value = 880; g.gain.setValueAtTime(0.12, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
  o.connect(g).connect(audio.destination); o.start(t); o.stop(t + 0.1);
}
function stopCamera() {
  session++; stream?.getTracks().forEach((t) => t.stop()); stream = null; closing = false;
  $('video').srcObject = null; $('seen').hidden = true; $('scan').classList.remove('live'); $('idle').hidden = false; $('tools').hidden = true;
  overlay.stop();
  lock?.release().catch(() => {}); lock = null;
}
async function startCamera(deviceId) {
  stopCamera(); const me = session;
  $('scan-err').textContent = '';
  if (!navigator.mediaDevices?.getUserMedia) {
    $('scan-err').textContent = 'This browser only allows the camera on a secure (https) page or a file opened on a computer. Add photos of the sheets instead.'; return;
  }
  try { audio ??= new AudioContext(); audio.resume(); } catch { /* no sound */ }
  try {
    const s = await navigator.mediaDevices.getUserMedia({ audio: false, video: {
      ...(deviceId ? { deviceId: { exact: deviceId } } : { facingMode: { ideal: 'environment' } }),
      width: { ideal: 2560 }, height: { ideal: 1440 },
    } });
    if (me !== session) { s.getTracks().forEach((t) => t.stop()); return; }
    stream = s;
  } catch (e) {
    $('scan-err').textContent = e.name === 'NotAllowedError' ? 'Camera access is blocked. Allow it in the browser settings, or add photos of the sheets.'
      : e.name === 'NotFoundError' ? 'No camera found. Connect one, or add photos of the sheets.' : `The camera could not start (${e.message}). Close other apps using it, or add photos of the sheets.`;
    return;
  }
  const track = stream.getVideoTracks()[0], video = $('video');
  track.onended = () => { if (me === session) { stopCamera(); $('scan-err').textContent = 'The camera was disconnected. Your progress is kept; start it again to carry on.'; } };
  track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
  video.srcObject = stream; await video.play().catch(() => {});
  if (me !== session) return;
  $('idle').hidden = true; $('tools').hidden = false; $('scan').classList.add('live');
  fitCamera(); overlay.start();
  const cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
  $('device').replaceChildren(...cams.map((d, i) => el('option', { value: d.deviceId, textContent: d.label || `Camera ${i + 1}` })));
  $('device').value = track.getSettings().deviceId; $('device').hidden = cams.length < 2;
  $('torch').hidden = !track.getCapabilities?.().torch; $('torch').setAttribute('aria-pressed', false);
  navigator.wakeLock?.request('screen').then((l) => { if (me === session) lock = l; else l.release(); }).catch(() => {});
  loop(me);
}
// One look through the camera: takes a picture and asks the readers what is in it. kind: 'page' or 'qr' to ask only one
const grab = el('canvas'), pen = grab.getContext('2d', { willReadFrequently: true });
async function look(kind) {
  const video = $('video'), w = video.videoWidth, h = video.videoHeight;
  if (grab.width !== w || grab.height !== h) { grab.width = w; grab.height = h; }
  pen.drawImage(video, 0, 0);
  const image = () => pen.getImageData(0, 0, w, h);
  const [{ found, missed }, { pages = [] }] = await Promise.all([kind === 'page' ? { found: [], missed: 0 } : readQr(image(), false), kind === 'qr' ? {} : readPage({}, image())]);
  return { w, h, found, missed, pages };
}
async function loop(me) {
  const video = $('video');
  let stuck = 0; // since when codes have been in view without any being readable
  let kind = '', kindAt = 0, faint = 0; // look for both formats until one turns up, then stay with it for a few seconds
  let was = -1, stall = 0; // how far the sheet in view has been read, and since when that has not moved
  while (me === session) {
    if (video.readyState < 2 || document.hidden) { await new Promise((r) => setTimeout(r, 100)); continue; }
    if (performance.now() - kindAt > 4000) kind = '';
    const { w, h: high, found, missed, pages } = await look(kind);
    if (me !== session) return;
    const now = performance.now(), hits = [], draw = [], codes = found.map((f) => ({ ...f, h: C.parseCode(f.text) }));
    if (pages.length) { kind = 'page'; kindAt = now; } else if (codes.some((c) => c.h)) { kind = 'qr'; kindAt = now; }
    const take = (h) => { const r = accept(h); if (r) hits.push({ key: h.key, index: h.index, fresh: r === 'new' }); return r ?? 'bad'; };
    let reading = false;
    for (const page of pages) {
      const h = page.bytes && C.parseBytes(page.bytes);
      draw.push({ ...page, sure: !!page.bytes || page.quality > 0, state: page.bytes ? take(h) : '' });
      if (h) sets.get(h.key).layout = page.layout;
      $('scan-note').textContent = page.bytes && !h ? 'That sheet is not from a Hardcopy backup.' : '';
      if (page.quality > 0.15) faint = 0; else faint ||= now;
      if (page.bytes) continue;
      reading = true; progressOf(page);
      if (!page.have && was > 0 && now - faint < 1500) continue; // one unclear picture says nothing about progress
      if (page.have !== was) { was = page.have; stall = now; }
      say((faint && now - faint > 1500) || now - stall > 6000 ? 'Hold still, or move closer' : `Reading: ${Math.round(page.have * 100)}%`, false);
    }
    for (const page of draw.filter((p) => p.sure && p.state !== 'bad')) for (const p of partsAround(page)) if (!draw.some((o) => o.key === p.key)) draw.push(p);
    for (const { text, p, h } of codes) draw.push({ key: text, layout: 'qr', cols: 1, rows: 1, nodes: [0, 1, 2, 3], marks: [p[0], p[1], p[3], p[2]], cells: [1], have: 1, state: take(h) });
    if (w === video.videoWidth && high === video.videoHeight) overlay.reply(draw); // else the phone was turned since that picture
    if (codes.length && codes.every((c) => !c.h)) $('scan-note').textContent = 'That QR code is not from a Hardcopy sheet.';
    else if (found.length) $('scan-note').textContent = '';
    follow(hits, reading);
    if (found.length || !missed) stuck = 0; else stuck ||= now;
    if (stuck && now - stuck > 1200) say('Hold the phone flatter, or move back a little', false);
    if (hits.some((h) => h.fresh)) tick();
    await new Promise((r) => requestAnimationFrame(r)); // the loop ends here if that finished the backup
  }
}
$('start').onclick = () => startCamera();
$('stop').onclick = stopCamera;
$('device').onchange = (e) => startCamera(e.target.value);
$('sound').onclick = () => { soundOn = !soundOn; $('sound').setAttribute('aria-pressed', soundOn); };
$('torch').onclick = async () => {
  const on = $('torch').getAttribute('aria-pressed') !== 'true';
  try { await stream.getVideoTracks()[0].applyConstraints({ advanced: [{ torch: on }] }); $('torch').setAttribute('aria-pressed', on); } catch { $('torch').hidden = true; }
};

// ---------- scan: photos ----------
$('photos').onclick = () => $('in-photos').click();
$('in-photos').onchange = (e) => { readPhotos([...e.target.files]); e.target.value = ''; };
async function readPhotos(list) {
  $('scan-err').textContent = ''; let fresh = 0, seen = 0; const empty = [], partly = [];
  for (const [n, f] of list.entries()) {
    $('scan-note').textContent = `Reading photo ${n + 1} of ${list.length}...`;
    try {
      const bmp = await createImageBitmap(f), long = Math.max(bmp.width, bmp.height), hits = new Map(); let part = 0, sheet = false, close = false;
      const at = (max) => { const k = Math.min(1, max / long), c = el('canvas', { width: Math.round(bmp.width * k), height: Math.round(bmp.height * k) }), g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(bmp, 0, 0, c.width, c.height); return g.getImageData(0, 0, c.width, c.height); };
      // Returns true once everything the photo is likely to show has been read
      const pagesIn = async (image) => {
        const { width, height } = image, { pages = [] } = await readPage({ fresh: true, photo: true }, image); let undone = false;
        for (const page of pages) {
          sheet = true; const h = page.bytes && C.parseBytes(page.bytes); if (h) hits.set(`${h.key}/${h.index}`, h); else if (!page.bytes) { undone = true; part = Math.max(part, page.have); }
          const xs = page.marks.map((m) => m[0]), ys = page.marks.map((m) => m[1]); if ((Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys)) > 0.35 * width * height) close ||= !!h; // a close-up of this one, so ignore slivers of its neighbours
        }
        const [h] = hits.values(); return close || (!undone && !!h && hits.size >= Math.min(h.cols * h.rows, h.N));
      };
      let all = false;
      for (const max of [2400, 3400, 1700]) { // full page: other sizes help when the first is not enough
        if (max !== 2400 && max >= long) continue;
        if ((all = await pagesIn(at(max)))) break;
      }
      if (!sheet) for (const max of [4200, 2400]) { // QR: a second size catches codes the first pass misses
        if (max < 4200 && max >= long) break;
        for (const r of (await readQr(at(max), true)).found) { const h = C.parseCode(r.text); if (h) hits.set(`${h.key}/${h.index}`, h); }
      }
      if (all) part = 0;
      if (part) partly.push(`${f.name} (${Math.round(part * 100)}%)`);
      if (part && !hits.size) continue;
      let any = false;
      let last;
      for (const h of hits.values()) { any = true; if (accept(h) === 'new') { fresh++; last = h; } else seen++; }
      if (last && !current.output) reveal(Math.floor(last.index / (last.cols * last.rows)));
      if (!any) empty.push(f.name);
    } catch { empty.push(f.name); }
  }
  $('scan-note').textContent = !fresh && !seen ? '' : `${count(fresh, `new ${current ? unitOf(current) : 'code'}`)} found${seen ? `, ${seen} already scanned` : ''}.`;
  $('scan-err').textContent = [partly.length ? `Only partly read: ${partly.join(', ')}. Add another photo of the same sheet, closer if you can, to fill in the rest.` : '', empty.length ? `No Hardcopy sheet found in ${empty.join(', ')}. Try a closer, sharper photo.` : ''].filter(Boolean).join(' ');
}

// ---------- install (hosted version only) ----------
if (document.querySelector('link[rel=manifest]') && 'serviceWorker' in navigator) {
  let ask;
  addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); ask = e; $('install-go').hidden = false; });
  addEventListener('appinstalled', () => { $('install-go').hidden = true; });
  $('install-go').onclick = async () => { $('install-go').hidden = true; await ask?.prompt(); };
    navigator.serviceWorker.register('sw.js').then(() => navigator.serviceWorker.ready)
    .then(() => navigator.storage?.persist?.())
    .catch(() => { $('note').textContent += ' This browser could not keep a copy for offline use.'; });
}

show(location.hash.startsWith('#scan') ? 'scan' : 'make');
estimate();
