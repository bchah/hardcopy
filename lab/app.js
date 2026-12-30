import qrWorker from 'worker:scan';
import pageWorker from 'worker:page';
import * as C from '../src/core.js';
import { TESTS, testPdf, qrSet } from './set.js';
const $ = (id) => document.getElementById(id), results = [];
let stream = null, session = 0, workers = [];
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
function stop() { session++; stream?.getTracks().forEach((t) => t.stop()); stream = null; workers.forEach((w) => w.terminate()); workers = []; $('cam').hidden = true; for (const b of document.querySelectorAll('[data-test]')) b.disabled = false; }
$('stop').onclick = stop;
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
  const qr = test === 'A', w = run(qr ? qrWorker : pageWorker), log = [], shots = []; let first = 0, got = null, end = null, lastShot = -1e9;
  if (!qr) w.tell({ start: test });
  while (me === session) {
    if (v.readyState < 2 || document.hidden) { await new Promise((r) => setTimeout(r, 60)); continue; }
    const W = v.videoWidth, H = v.videoHeight; if (grab.width !== W || grab.height !== H) { grab.width = over.width = W; grab.height = over.height = H; }
    const t0 = performance.now(); gg.drawImage(v, 0, 0); const im = gg.getImageData(0, 0, W, H); let seen, have, r;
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
    $('bar').value = have; if (first) $('state').textContent = `${Math.round(have * 100)}% after ${((now - first) / 1000).toFixed(1)} s`;
    if (end || (first && now - first > 60000)) {
      const res = { test, name: TESTS[test].name, seconds: end ? +((now - first) / 1000).toFixed(2) : null, frames: log.filter((x) => x.t > 0 || x.seen).length, done: !!end, same: end?.same ?? false, percent: Math.round(have * 100), size: `${W}x${H}`, camera, log: log.slice(-400), shots };
      results.push(res); show(); stop(); return;
    }
    await new Promise((q) => requestAnimationFrame(q));
  }
}
function show() {
  $('results').hidden = false; const body = $('rows'); body.replaceChildren();
  for (const r of results) { const tr = document.createElement('tr'); for (const x of [`${r.test}: ${r.name}`, r.done ? (r.same ? `${r.seconds} s` : 'Finished, but the data is wrong') : `Stopped at ${r.percent}% after 60 s`, String(r.frames)]) { const td = document.createElement('td'); td.textContent = x; tr.append(td); } body.append(tr); }
}
$('report').onclick = () => save(new Blob([JSON.stringify({ made: new Date().toISOString(), browser: navigator.userAgent, results })], { type: 'application/json' }), 'format-test-report.json');
