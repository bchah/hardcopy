import qrWorker from 'worker:scan';
import pageWorker from 'worker:page';
import * as C from '../src/core.js';
import { TESTS, testPdf, qrSet } from './set.js';
const $ = (id) => document.getElementById(id), results = [];
let stream = null, session = 0, workers = [], finish = null; // finish: ends the current scan and keeps its result
const save = async (blob, name) => {
  const file = new File([blob], name, { type: blob.type });
  if (matchMedia('(pointer:coarse)').matches && navigator.canShare?.({ files: [file] })) { try { await navigator.share({ files: [file] }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 6e4);
};
$('print').onclick = () => save(testPdf($('paper').value), 'format-test-sheets.pdf');

function run(source) { // a worker as a function
  const w = new Worker(URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))); workers.push(w); let done = null, n = 0;
  w.onmessage = ({ data }) => done?.(data); w.onerror = (e) => done?.({ error: e.message });
  return { tell: (m) => w.postMessage(m), ask: (m, move) => new Promise((r) => { done = r; w.postMessage({ id: ++n, ...m }, move); }) };
}
function stop() { session++; finish = null; stream?.getTracks().forEach((t) => t.stop()); stream = null; workers.forEach((w) => w.terminate()); workers = []; $('cam').hidden = true; for (const b of document.querySelectorAll('[data-test]')) b.disabled = false; $('photos').disabled = false; $('photo-note').textContent = ''; }
$('stop').onclick = () => (finish ?? stop)();
const toGray = ({ data, width, height }) => { const g = new Uint8Array(width * height); for (let i = 0, o = 0; i < g.length; i++, o += 4) g[i] = (data[o] * 77 + data[o + 1] * 150 + data[o + 2] * 29) >> 8; return { data: g, width, height }; };

for (const b of document.querySelectorAll('[data-test]')) b.onclick = async () => {
  stop(); const me = session, test = b.dataset.test; $('err').textContent = '';
  if (!navigator.mediaDevices?.getUserMedia) { $('err').textContent = 'The camera only works on a secure (https) page, or a file opened on a computer.'; return; }
  try {
    const s = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 2560 }, height: { ideal: 1440 } } });
    if (me !== session) { s.getTracks().forEach((t) => t.stop()); return; } stream = s;
  } catch (e) { $('err').textContent = `The camera could not start: ${e.message}`; return; }
  const track = stream.getVideoTracks()[0], caps = track.getCapabilities?.() ?? {};
  if (caps.focusMode?.includes('continuous')) await track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
  for (const x of document.querySelectorAll('[data-test]')) x.disabled = true;
  $('cam').hidden = false; $('what').textContent = `Sheet ${test}: ${TESTS[test].name}`; $('state').textContent = 'Point the camera at the sheet'; $('bar').value = 0;
  const v = $('video'); v.srcObject = stream; await v.play().catch(() => {}); $('cam').scrollIntoView({ block: 'nearest' });
  const { deviceId, groupId, ...settings } = track.getSettings?.() ?? {};
  await measure(me, test, { settings, zoom: caps.zoom, focus: caps.focusMode, focusDistance: caps.focusDistance });
};

async function measure(me, test, camera) {
  const v = $('video'), over = $('over'), g = over.getContext('2d'), grab = document.createElement('canvas'), gg = grab.getContext('2d', { willReadFrequently: true });
  const qr = test === 'A', w = run(qr ? qrWorker : pageWorker), log = [], shots = []; const began = performance.now(); let first = 0, got = null, end = null, lastShot = -1e9, have = 0, size = '';
  finish = () => {
    const now = performance.now(), from = first || began;
    results.push({ test, name: TESTS[test].name, seconds: +((now - from) / 1000).toFixed(2), frames: log.filter((x) => x.t > 0 || x.seen).length, pictures: log.length, recognised: !!first, done: !!end, same: end?.same ?? false, percent: Math.round(have * 100), size, camera, log: log.slice(-400), shots });
    stop(); show();
  };
  if (!qr) w.tell({ start: test });
  while (me === session) {
    if (v.readyState < 2 || document.hidden) { await new Promise((r) => setTimeout(r, 60)); continue; }
    const W = v.videoWidth, H = v.videoHeight; size = `${W}x${H}`; if (grab.width !== W || grab.height !== H) { grab.width = over.width = W; grab.height = over.height = H; }
    const t0 = performance.now(); gg.drawImage(v, 0, 0); const im = gg.getImageData(0, 0, W, H); let seen, r;
    // Keep a few pictures: they show what this camera really sees
    if (t0 - lastShot > 1200 && shots.length < 6) { lastShot = t0; shots.push({ at: Math.round(t0), jpeg: grab.toDataURL('image/jpeg', 0.92) }); }
    if (qr) {
      r = await w.ask({ image: im, thorough: false, have: got && { key: got.key, list: [...got.shards.keys()] } }, [im.data.buffer]); if (me !== session) return;
      for (const { text } of r.found ?? []) { const h = C.parseCode(text); if (h) { got ??= new C.Collector(h); if (h.key === got.key) got.add(h); } }
      seen = (r.found?.length ?? 0) + (r.missed ?? 0); have = got ? got.have() / got.K : 0;
      if (got?.complete) { const c = got.join(), q = qrSet().container; end = { same: c.length >= q.length && q.every((x, i) => x === c[i]) }; }
    } else {
      const gray = toGray(im); r = await w.ask({ gray }, [gray.data.buffer]); if (me !== session) return;
      seen = r.seen; have = Math.max(log.at(-1)?.have ?? 0, Math.min(r.done ? 1 : 0.99, (r.have ?? 0) / 1.15)); if (r.done) end = { same: r.same };
    }
    const now = performance.now(); if (seen && !first) first = t0;
    g.clearRect(0, 0, W, H); g.strokeStyle = g.fillStyle = '#f2ea3a'; g.lineWidth = Math.max(3, W / 300);
    if (qr) for (const { p } of r.found ?? []) { g.beginPath(); p.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath(); g.stroke(); }
    else for (const [x, y] of r.marks ?? []) { g.beginPath(); g.arc(x, y, W / 120, 0, 7); g.fill(); }
    log.push({ t: Math.round(t0 - (first || t0)), ms: Math.round(now - t0), seen, read: qr ? r.found?.length ?? 0 : undefined, quality: r.frame && +r.frame.toFixed(2), have: +have.toFixed(3), error: r.error });
    $('bar').value = have; if (!first && now - began > 8000) $('state').textContent = 'Not recognised yet. Fit the whole sheet in view, or press Stop to keep a report';
    if (first) $('state').textContent = `${Math.round(have * 100)}% after ${((now - first) / 1000).toFixed(1)} s`;
    if (end || now - (first || began) > 60000) { finish(); return; }
    await new Promise((q) => requestAnimationFrame(q));
  }
}
const outcome = (r) => (r.done ? (r.same ? (r.photo ? 'Read' : `${r.seconds} s`) : 'Finished, but the data is wrong') : !r.recognised ? 'Not recognised' : r.photo ? `${r.percent}% read` : `Stopped at ${r.percent}% after ${Math.round(r.seconds)} s`);
function show() {
  $('results').hidden = false; const body = $('rows'); body.replaceChildren();
  for (const r of results) { const tr = document.createElement('tr'); for (const x of [r.test ? `${r.test}: ${r.name}${r.photo ? ' (photo)' : ''}` : 'Photo', outcome(r), String(r.frames)]) { const td = document.createElement('td'); td.textContent = x; tr.append(td); } body.append(tr); }
  $('results').scrollIntoView({ block: 'nearest' });
}

// ---------- photos: work out which sheet each one shows, and read it ----------
$('photos').onclick = () => $('in-photos').click();
$('in-photos').onchange = async (e) => {
  const list = [...e.target.files]; e.target.value = ''; stop(); const me = session; $('err').textContent = ''; $('photos').disabled = true;
  const bad = [];
  for (const [n, f] of list.entries()) {
    $('photo-note').textContent = `Reading photo ${n + 1} of ${list.length}...`;
    try { const r = await readPhoto(f); if (me !== session) break; results.push(r); show(); } catch { bad.push(f.name); }
  }
  $('photo-note').textContent = ''; $('photos').disabled = false; if (me === session) stop();
  if (bad.length) $('err').textContent = `Could not open ${bad.join(', ')}.`;
};
async function readPhoto(file) {
  const bmp = await createImageBitmap(file), long = Math.max(bmp.width, bmp.height), t0 = performance.now(), log = [];
  const draw = (max) => { const k = Math.min(1, max / long), c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k); const g = c.getContext('2d', { willReadFrequently: true }); g.imageSmoothingQuality = 'high'; g.drawImage(bmp, 0, 0, c.width, c.height); return { c, im: () => g.getImageData(0, 0, c.width, c.height) }; };
  const sizes = [2400, 3400, 1700].filter((m, i) => !i || m < long), best = { test: null, percent: 0, done: false, same: false };
  const pages = run(pageWorker), qr = run(qrWorker);
  for (const max of sizes) {
    const pic = draw(max);
    for (const test of ['B', 'C']) {
      pages.tell({ start: test }); const gray = toGray(pic.im()), r = await pages.ask({ gray }, [gray.data.buffer]); log.push({ max, test, seen: r.seen, have: r.have, error: r.error });
      const percent = Math.round(Math.min(r.done ? 1 : 0.99, (r.have ?? 0) / 1.15) * 100); if (r.seen && (r.done || !best.test || percent > best.percent)) Object.assign(best, { test, percent, done: !!r.done, same: !!r.same });
      if (r.done) break;
    }
    if (best.done) break;
    const im = pic.im(), r = await qr.ask({ image: im, thorough: true }, [im.data.buffer]); let got = null;
    for (const { text } of r.found ?? []) { const h = C.parseCode(text); if (h) { got ??= new C.Collector(h); if (h.key === got.key) got.add(h); } }
    log.push({ max, test: 'A', seen: r.found?.length ?? 0, missed: r.missed, error: r.error });
    if (got) { const q = qrSet().container, c = got.complete ? got.join() : null, percent = Math.round((got.have() / got.K) * 100); if (best.test !== 'A' || percent > best.percent) Object.assign(best, { test: 'A', percent, done: !!c, same: !!c && c.length >= q.length && q.every((x, i) => x === c[i]) }); if (c) break; }
  }
  return { ...best, name: TESTS[best.test]?.name, photo: true, recognised: !!best.test, seconds: +((performance.now() - t0) / 1000).toFixed(2), frames: 1, size: `${bmp.width}x${bmp.height}`, log, shots: [{ at: 0, jpeg: draw(3000).c.toDataURL('image/jpeg', 0.9) }] };
}
$('report').onclick = () => save(new Blob([JSON.stringify({ made: new Date().toISOString(), browser: navigator.userAgent, results })], { type: 'application/json' }), 'format-test-report.json');
