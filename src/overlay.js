// Draws reading progress on the paper in the camera picture: each cell between four markers is a tile that grows as it
// is read. The readers answer only now and then, so this runs on its own clock and eases towards their latest answer.
const YELLOW = '242,234,58', RED = '163,33,15', INK = '#131c2b';
const POP = 420, WAVE = 380, STALE = 3000; // ms: one tile's pop, the ripple across a page, and how long an unconfirmed page stays
export const FINISH = POP + WAVE + 150;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v)), still = matchMedia('(prefers-reduced-motion: reduce)');

// Least-squares perspective map from marker grid to picture, or null. pts: [[column, row, x, y]]
function perspective(pts) {
  let mx = 0, my = 0, s = 0; for (const p of pts) { mx += p[2] / pts.length; my += p[3] / pts.length; }
  for (const p of pts) s += Math.hypot(p[2] - mx, p[3] - my) / pts.length;
  if (pts.length < 4 || !s) return null;
  const A = Array.from({ length: 8 }, () => new Float64Array(9)), add = (row) => { for (let i = 0; i < 8; i++) for (let j = 0; j < 9; j++) A[i][j] += row[i] * row[j]; };
  for (const [u, v, X, Y] of pts) { const x = (X - mx) / s, y = (Y - my) / s; add([u, v, 1, 0, 0, 0, -u * x, -v * x, x]); add([0, 0, 0, u, v, 1, -u * y, -v * y, y]); }
  for (let c = 0; c < 8; c++) {
    let p = c; for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    if (Math.abs(A[p][c]) < 1e-7) return null; // markers all in a line
    [A[c], A[p]] = [A[p], A[c]];
    for (let r = 0; r < 8; r++) if (r !== c) { const f = A[r][c] / A[c][c]; if (f) for (let j = c; j < 9; j++) A[r][j] -= f * A[c][j]; }
  }
  const h = A.map((row, i) => row[8] / row[i]);
  return (u, v) => { const w = h[6] * u + h[7] * v + 1; return w > 0.05 ? [mx + (s * (h[0] * u + h[1] * v + h[2])) / w, my + (s * (h[3] * u + h[4] * v + h[5])) / w] : null; };
}
// Where every marker is, as [x, y, 1], working out those out of view or covered; far from any marker seen: weight 0
function place({ cols, nodes, marks, beside }, n) {
  const nx = cols + 1, to = new Float32Array(n * 3), known = nodes.map((i, k) => [i % nx, Math.floor(i / nx), ...marks[k]]);
  if (beside) { // another part of the sheet these markers are on: it lies flat with this one, so many cells right and down
    const map = perspective(known); if (map) for (let i = 0; i < n; i++) { const p = map((i % nx) + beside[0], Math.floor(i / nx) + beside[1]); if (p) to.set([...p, 1], i * 3); }
    return map && to;
  }
  const map = nodes.length < n && perspective(known); if (nodes.length < n && !map) return null;
  const off = map && known.map(([u, v, x, y]) => { const p = map(u, v); return p ? [x - p[0], y - p[1]] : [0, 0]; });
  nodes.forEach((i, k) => to.set([...marks[k], 1], i * 3));
  if (map) for (let i = 0; i < n; i++) {
    if (to[i * 3 + 2]) continue;
    const u = i % nx, v = Math.floor(i / nx), p = map(u, v); let sum = 0, dx = 0, dy = 0, near = 9;
    if (!p) continue;
    known.forEach(([a, b], k) => { const d = Math.max(Math.abs(a - u), Math.abs(b - v)); near = Math.min(near, d); if (d < 3) { const w = 1 / (d * d * d + 0.01); sum += w; dx += w * off[k][0]; dy += w * off[k][1]; } }); // curled paper: bend like the nearest markers do
    if (near < 3) to.set([p[0] + dx / sum, p[1] + dy / sum, 1], i * 3);
  }
  return to;
}

const corners = (c, cols) => { const a = (c + Math.floor(c / cols)) * 3, b = a + (cols + 1) * 3; return [a, a + 3, b + 3, b]; }; // where a cell's four markers are in such a list
// Mean distance between two sightings of a page, in cells: near 0 for the same piece of paper
function gap(a, b, size) { let sum = 0, n = 0; for (let i = 0; i < a.length; i += 3) if (a[i + 2] && b[i + 2]) { sum += Math.hypot(a[i] - b[i], a[i + 1] - b[i + 1]); n++; } return n ? sum / n / size : 9; }

export function createOverlay(canvas, video) {
  const g = canvas.getContext('2d'), pages = new Map(), kept = new Map(); // key -> what is drawn for one page, part or QR code; and half-read pages that left the view
  let raf = 0, last = 0, awake = 0, vw = 0, vh = 0;

  // list: everything seen in one picture. { key, layout, cols, rows, nodes, marks, cells, have }, plus sure: false if it could not
  // tell which page this is, and state: '' still reading | 'new' just finished | 'seen' finished before | 'bad' not ours.
  // With beside: [columns, rows], the markers belong to the part that far to the left and up.
  function reply(list) {
    const now = performance.now(), here = new Set(); let popped = 0;
    awake = now + 1800;
    for (const p of list) {
      const to = place(p, (p.cols + 1) * (p.rows + 1)); if (!to) continue;
      const count = p.cols * p.rows, sure = p.sure !== false; let size = 0, whole = 0, x = 0, y = 0, inside = 0; const mids = [];
      for (let c = 0; c < count; c++) {
        const k = corners(c, p.cols); if (!k.every((i) => to[i + 2])) continue;
        const mx = k.reduce((s, i) => s + to[i], 0) / 4, my = k.reduce((s, i) => s + to[i + 1], 0) / 4, [a, b, d, f] = k;
        size += Math.sqrt(Math.abs((to[d] - to[a]) * (to[f + 1] - to[b + 1]) - (to[d + 1] - to[a + 1]) * (to[f] - to[b])) / 2); whole++;
        if (mx > 0 && my > 0 && mx < vw && my < vh) { x += mx; y += my; inside++; mids.push([c, mx, my]); }
      }
      if (!inside) continue;
      size /= whole; x /= inside; y /= inside;
      const twin = () => [...pages.values()].filter((e) => e.layout === p.layout && !here.has(e)).map((e) => [gap(e.to, to, size), e]).sort((a, b) => a[0] - b[0]).find(([d]) => d < 2.5)?.[1];
      let e = sure ? pages.get(p.key) : twin();
      if (!e && sure && (e = twin())) { if (e.sure) e = null; else { pages.delete(e.key); e.key = p.key; e.sure = true; pages.set(e.key, e); } }
      if (!sure && e?.state === 'done' && now - e.known > 1500) e = null; // most likely the next sheet, not that one any more
      if (e && here.has(e)) continue;
      if (!e) { e = { key: sure ? p.key : `${p.layout}?`, sure, layout: p.layout, cols: p.cols, rows: p.rows, cell: new Float32Array(count), goal: new Float32Array(count), wait: new Float32Array(count), have: 0, state: '', pop: 0, tick: 0, ...(sure && kept.get(p.key)), alpha: 0 }; pages.set(e.key, e); kept.delete(e.key); }
      here.add(e); Object.assign(e, { to, size, inside, seen: now, miss: 0, mid: [x, y] });
      if (e.alpha < 0.02) { e.at = to.slice(); e.spot = [x, y]; }
      if (!sure) continue; // keep what is known about it
      e.known = now;
      // The reader keeps its evidence, so a tile shrinks only when it has really had to start over
      const lost = p.have < e.have - 0.05; e.have = lost ? p.have : Math.max(e.have, p.have);
      for (let c = 0; c < count; c++) e.goal[c] = lost ? p.cells[c] : Math.max(p.cells[c], e.goal[c]);
      const state = p.state === 'new' || p.state === 'seen' ? 'done' : p.state ?? '';
      if (p.state === 'new' && e.state !== 'done') { // ripple out from the middle of what is in view
        let far = 1; for (const [, mx, my] of mids) far = Math.max(far, Math.hypot(mx - x, my - y));
        e.wait.fill(WAVE); for (const [c, mx, my] of mids) e.wait[c] = count > 1 ? (Math.hypot(mx - x, my - y) / far) * WAVE : 0;
        e.pop = now + 70 * popped++;
      } else if (state !== e.state) { e.pop = 0; e.tick = state === 'done' ? 1 : 0; }
      e.state = state;
    }
    for (const e of pages.values()) if (!here.has(e)) { e.miss++; for (const o of here) if (o.layout === e.layout && gap(e.to, o.to, o.size) < 1.5) e.miss = 9; } // another page has taken its place
  }

  function draw(now) {
    raf = requestAnimationFrame(draw);
    if (video.videoWidth !== vw || video.videoHeight !== vh) { vw = video.videoWidth; vh = video.videoHeight; pages.clear(); awake = now + 100; } // the phone was turned
    const dt = clamp(now - last, 0, 100); last = now;
    if (!vw || (now > awake && ![...pages.values()].some((e) => now - e.seen > STALE))) return; // nothing is moving
    const W = canvas.width, H = canvas.height, k = Math.min(W / vw, H / vh), px = W / (canvas.clientWidth || W);
    const part = (ms) => 1 - Math.exp(-dt / ms), move = part(130), grow = part(300), burst = part(90), fade = part(140), calm = still.matches;
    g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, W, H);
    g.setTransform(1, 0, 0, 1, (W - vw * k) / 2, (H - vh * k) / 2); g.lineJoin = g.lineCap = 'round';
    for (const e of pages.values()) {
      const gone = now - e.seen, want = gone > STALE || e.miss > 8 || (e.miss > 1 && gone > 500) ? 0 : e.miss ? 0.6 : 1;
      e.alpha += (want - e.alpha) * fade; if (!want && e.alpha < 0.02) { pages.delete(e.key); if (e.sure && !e.state) { kept.set(e.key, e); if (kept.size > 16) kept.delete(kept.keys().next().value); } continue; }
      const { at, to, cell, goal, cols, rows, spot } = e, colour = e.state === 'bad' ? RED : YELLOW, done = e.state === 'done';
      for (let i = 0; i < at.length; i += 3) {
        if (to[i + 2]) { const f = at[i + 2] < 0.02 ? 1 : move; at[i] += (to[i] - at[i]) * f; at[i + 1] += (to[i + 1] - at[i + 1]) * f; }
        at[i + 2] += (to[i + 2] - at[i + 2]) * fade;
      }
      for (const j of [0, 1]) spot[j] += (e.mid[j] - spot[j]) * move;
      const since = done && e.pop ? now - e.pop : Infinity; // time since the ripple began
      const rest = done ? (calm ? 1 : clamp((since - WAVE) / POP, 0, 1)) : 0, tiles = [];
      for (let c = 0; c < cell.length; c++) {
        const t = calm ? Infinity : since - e.wait[c], pop = t > 0 && t < POP ? Math.sin((Math.PI * t) / POP) : 0;
        if (t > 0) cell[c] += (goal[c] - cell[c]) * (done && !calm ? burst : grow);
        const [a, b, d, f] = corners(c, cols), w = Math.min(at[a + 2], at[b + 2], at[d + 2], at[f + 2]) * e.alpha; if (w < 0.03) continue;
        const ax = at[a], ay = at[a + 1], bx = at[b], by = at[b + 1], dx = at[d], dy = at[d + 1], fx = at[f], fy = at[f + 1], mx = (ax + bx + dx + fx) / 4, my = (ay + by + dy + fy) / 4;
        if (mx < -e.size || my < -e.size || mx > vw + e.size || my > vh + e.size) continue; // out of the picture
        const v = cell[c], size = (calm ? 0.94 : 0.14 + 0.8 * v + 0.14 * pop) * k, ox = mx * (k - size), oy = my * (k - size);
        const level = Math.round(w * (calm ? 0.08 + 0.4 * v - 0.14 * rest : 0.42 + 0.12 * v - 0.2 * rest + 0.25 * pop) * 25), path = (tiles[level] ??= new Path2D()); // tiles of one strength are filled together
        path.moveTo(ox + ax * size, oy + ay * size); path.lineTo(ox + bx * size, oy + by * size); path.lineTo(ox + dx * size, oy + dy * size); path.lineTo(ox + fx * size, oy + fy * size); path.closePath();
      }
      tiles.forEach((path, level) => { g.fillStyle = `rgba(${colour},${level / 25})`; g.fill(path); });
      // The edge of the page, through its outer markers
      let pen = false; g.beginPath();
      const edge = (u, v) => { const i = (v * (cols + 1) + u) * 3; if (at[i + 2] > 0.5) g[pen ? 'lineTo' : 'moveTo'](at[i] * k, at[i + 1] * k); pen = at[i + 2] > 0.5; };
      for (let u = 0; u < cols; u++) edge(u, 0); for (let v = 0; v < rows; v++) edge(cols, v); for (let u = cols; u > 0; u--) edge(u, rows); for (let v = rows; v >= 0; v--) edge(0, v);
      g.strokeStyle = `rgba(${colour},${0.9 * e.alpha})`; g.lineWidth = 2 * px; g.stroke();
      if (!done || (!calm && since < WAVE * 0.6)) continue;
      e.tick = Math.min(1, e.tick + dt / 280); badge(spot[0] * k, spot[1] * k, clamp(e.size * k * Math.sqrt(e.inside) * 0.13, 8 * px, 22 * px), e.tick, e.alpha, calm);
    }
    g.globalAlpha = 1;
  }
  function badge(x, y, r, t, alpha, calm) {
    const grown = calm || !t ? 1 : 1 + 2.2 * (t - 1) ** 3 + 1.2 * (t - 1) ** 2; // a slight overshoot
    g.globalAlpha = alpha * Math.min(1, t * 2); g.fillStyle = `rgb(${YELLOW})`; g.strokeStyle = INK; g.lineWidth = r * 0.2;
    g.beginPath(); g.arc(x, y, r * grown, 0, 7); g.fill();
    const s = calm ? 1 : clamp(t * 1.6 - 0.6, 0, 1), a = [-0.4, 0.04], b = [-0.1, 0.34], c = [0.44, -0.3], one = Math.min(1, s * 3), two = clamp((s * 3 - 1) / 2, 0, 1); // the check is drawn stroke by stroke
    if (s) { g.beginPath(); g.moveTo(x + a[0] * r, y + a[1] * r); g.lineTo(x + (a[0] + (b[0] - a[0]) * one) * r, y + (a[1] + (b[1] - a[1]) * one) * r); if (two) g.lineTo(x + (b[0] + (c[0] - b[0]) * two) * r, y + (b[1] + (c[1] - b[1]) * two) * r); g.stroke(); }
    g.globalAlpha = 1;
  }

  // Drawn at the size it is shown, not at the size of the camera picture
  const fit = () => { const d = Math.min(2, devicePixelRatio || 1), w = Math.round(canvas.clientWidth * d), h = Math.round(canvas.clientHeight * d); if (w && h && (canvas.width !== w || canvas.height !== h)) { canvas.width = w; canvas.height = h; awake = performance.now() + 100; } };
  new ResizeObserver(fit).observe(canvas);
  return {
    reply,
    start() { cancelAnimationFrame(raf); pages.clear(); fit(); vw = video.videoWidth; vh = video.videoHeight; last = performance.now(); raf = requestAnimationFrame(draw); },
    stop() { cancelAnimationFrame(raf); raf = 0; pages.clear(); g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, canvas.width, canvas.height); },
  };
}
