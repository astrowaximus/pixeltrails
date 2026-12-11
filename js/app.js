// Pixel Trails: the start screen, the run (controls, stats, Bluetooth, units, saved run, share)
// and the map view, shared by every map. Each map's data and renderer are in maps/<id>/,
// listed in js/maps.js; the renderer runs in a worker (js/worker.js).
import { routeLength } from './util.js';
import { MAPS } from './maps.js';
import { Pod, SimPod } from './pod.js';

// Multiplies the footpod's speed and distance (not the treadmill's). Raise it if the app counts
// less than the treadmill, lower it if it counts more (e.g. 1.03 = +3 %).
const CALIBRATION = 1.0;

// Ground across the screen (m). Near the big landmarks the view zooms out smoothly, up to the
// map's zoomMax, so they fit on screen. ?view=<m> fixes the zoom for testing.
const VIEW_FIXED = Number(new URLSearchParams(location.search).get('view')) || 0;
const VIEW_METRES = VIEW_FIXED || 400;
// Every map uses the same camera: 256 px chunks, 4.525 screen px per metre east-west.
const CHUNK = 256, PX = 16 / (5 / Math.SQRT2);
const MAP_KEY = 'pixel-trails-map';     // last map used
const UNIT_KEY = 'pixel-trails-units';
const runKey = () => map.id + '-run-v1'; // one saved run per map
const UNITS = { km: { len: 1000, label: 'km' }, mi: { len: 1609.344, label: 'mi' } };
const params = new URLSearchParams(location.search);
const SIM = params.has('sim') && params.get('sim') !== '0';
const SIM_FACTOR = Math.max(1, Number(params.get('sim')) || 1);
const PROMO = params.has('promo'); // promo video capture: an outside script drives the camera and stats

const $ = (id) => document.getElementById(id);
const el = {
  view: $('view'), loading: $('loading'), top: $('top'), distLabel: $('distLabel'),
  dist: $('dist'), total: $('total'), du: $('du'), pace: $('pace'), paceLabel: $('paceLabel'), pu: $('pu'), time: $('time'),
  connect: $('connect'), connLabel: $('connLabel'), play: $('play'), stop: $('stop'), stopHint: $('stopHint'),
  after: $('after'), restart: $('restart'), share: $('share'), unit: $('unit'),
  app: $('app'), home: $('home'), maps: $('maps'), back: $('back'),
};

let map = null, data = null, total = 0; // the open map (null on the start screen)
let unit = (localStorage.getItem(UNIT_KEY) || localStorage.getItem('sedona-units')) === 'mi' ? 'mi' : 'km';

// ---------- run state (persisted) ----------
// state: idle | running | paused | stopped | finished (stopped and finished are final until Restart). dist in metres, activeMs = running time.
let run = { state: 'idle', dist: 0, activeMs: 0 };
let segStart = null; // Date.now() when the current running segment began
function loadRun() {
  try {
    const r = JSON.parse(localStorage.getItem(runKey()));
    if (r && typeof r.dist === 'number') {
      if (r.state === 'running') r.state = 'paused'; // reload interrupts the pod connection
      return r;
    }
  } catch (e) { /* ignore */ }
  return { state: 'idle', dist: 0, activeMs: 0 };
}
function elapsed() { return run.activeMs + (run.state === 'running' && segStart ? Date.now() - segStart : 0); }
function saveRun() {
  if (!map) return;
  try { localStorage.setItem(runKey(), JSON.stringify({ ...run, activeMs: elapsed(), savedAt: Date.now() })); } catch (e) { /* ignore */ }
}

// ---------- pod ----------
let lastTotal = null, lastPktTime = 0, lastSpeedTime = 0, lastDistTime = 0, speed = 0, speedEma = 0;
let hasTotal = false, speedCount = 0; // once a footpod has sent total distance, only its changes count
// Treadmill: distance is instantaneous speed integrated over real time between speed packets.
// The treadmill's own total distance is ignored (on some models it only steps every 100 m).
let tmSpeed = null, runFrom = 0; // last treadmill speed (m/s); performance.now() of the last Start
let conn = 'idle'; // idle | connecting | connected | lost
const PodClass = SIM ? SimPod : Pod;
const pod = new PodClass(onPacket, onPodState, SIM_FACTOR);
window.__pod = pod;

function onPodState(s) {
  if (s === 'connected') conn = 'connected';
  if (s === 'disconnected') {
    conn = 'lost';
    // counted up to the last packet only: the gap while the link dropped is never counted
    lastTotal = null; lastPktTime = 0; lastSpeedTime = 0; speedEma = 0; hasTotal = false; speedCount = 0; tmSpeed = null;
    if (run.state === 'running') pause(); // keep the run; Connect, then Start resumes
  }
  updateButtons();
}

const TM_MAX_GAP = 5; // s; a longer silence while connected is not counted

// Running time between the previous treadmill packet and t (never before Start, never paused).
function treadmillSpan(t) {
  if (!lastSpeedTime || run.state !== 'running') return 0;
  const dt = (t - Math.max(lastSpeedTime, runFrom)) / 1000;
  return dt > 0 && t - lastSpeedTime <= TM_MAX_GAP * 1000 ? dt : 0;
}
function onTreadmill(p, t) {
  lastPktTime = t;
  if (p.speed == null) return; // split packet without a speed field
  const dt = treadmillSpan(t);
  if (dt > 0) addDistance(((tmSpeed ?? p.speed) + p.speed) / 2 * dt); // trapezoid over the interval
  const dts = lastSpeedTime ? (t - lastSpeedTime) / 1000 : 0;
  speed = p.speed; tmSpeed = p.speed;
  speedEma = speedEma ? speedEma + (speed - speedEma) * (1 - Math.exp(-dts / 4)) : speed;
  lastSpeedTime = t;
}
// On pause, stop or disconnect: count the time since the last packet at the last known speed.
function flushTreadmill() {
  if (pod.kind !== 'treadmill' || tmSpeed == null) return;
  const t = performance.now(), dt = treadmillSpan(t);
  if (dt > 0) addDistance(tmSpeed * dt);
  lastSpeedTime = t;
}

function onPacket(p, t, kind) {
  if (kind === 'treadmill') return onTreadmill(p, t);
  const cal = CALIBRATION;
  if (p.speed != null) { // split treadmill packets may carry no speed
    const dts = lastSpeedTime ? (t - lastSpeedTime) / 1000 : 0;
    speed = p.speed * cal;
    speedEma = speedEma ? speedEma + (speed - speedEma) * (1 - Math.exp(-dts / 4)) : speed;
    // no total distance from this device (after a few packets to be sure): integrate speed
    if (p.total == null) speedCount++;
    if (run.state === 'running' && !hasTotal && speedCount > 2 && lastSpeedTime) addDistance(speed * Math.min(dts, 3));
    lastSpeedTime = t;
  }
  if (p.total != null) {
    hasTotal = true;
    if (run.state === 'running' && lastTotal != null) {
      let d = p.total - lastTotal;
      if (d < 0) d = lastTotal > p.wrap * 0.9 ? d + p.wrap : 0; // counter wrap, or the device reset it
      if (d < 200) addDistance(d * cal);
    }
    // while paused the baseline keeps moving, so movement while paused is ignored
    lastTotal = p.total;
  }
  lastPktTime = t;
}

function addDistance(d) {
  if (d <= 0 || !map) return;
  run.dist += d; lastDistTime = performance.now();
  if (run.dist >= total) finish();
}

// ---------- actions ----------
async function connect() {
  if (conn === 'connecting' || pod.connected) return;
  requestWakeLock();
  if (!PodClass.available()) return flash(el.connLabel, 'No Bluetooth');
  const before = conn;
  conn = 'connecting'; updateButtons();
  try { await pod.connect(); }
  catch (e) {
    conn = before; updateButtons();
    return flash(el.connLabel, e && e.name === 'NotFoundError' ? 'No pod' : 'Try again');
  }
}
const ended = () => run.state === 'stopped' || run.state === 'finished';
function playPause() { if (run.state === 'running') pause(); else start(); }
async function start() {
  if (run.state === 'running' || ended() || !data) return;
  if (!pod.connected) {
    if (!SIM) return;
    await connect();
    if (!pod.connected) return;
  }
  requestWakeLock();
  run.state = 'running';
  segStart = Date.now(); runFrom = performance.now();
  saveRun(); updateButtons(); updateStats();
}
function pause() {
  if (run.state !== 'running') return;
  flushTreadmill();
  if (run.state !== 'running') return; // the flush may have finished the loop
  run.activeMs = elapsed(); segStart = null; run.state = 'paused';
  saveRun(); updateButtons(); updateStats();
}
// Stop ends the run (it cannot be resumed), so it needs a second tap within 3 s.
let stopTimer = null;
function stopRun() {
  if (run.state !== 'running' && run.state !== 'paused') return;
  if (!stopTimer) {
    el.stop.classList.add('armed'); el.stopHint.hidden = false;
    stopTimer = setTimeout(disarmStop, 3000);
    return;
  }
  disarmStop();
  if (run.state === 'running') flushTreadmill();
  if (ended()) return;
  run.activeMs = elapsed(); segStart = null; run.state = 'stopped'; run.finishedAt = Date.now();
  saveRun(); updateButtons(); updateStats();
}
function disarmStop() { clearTimeout(stopTimer); stopTimer = null; el.stop.classList.remove('armed'); el.stopHint.hidden = true; }
function finish() {
  const over = run.dist - total, now = Date.now();
  const tEnd = now - (speed > 0.3 ? (over / speed) * 1000 : 0);
  run.activeMs += Math.max(0, tEnd - (segStart || now));
  segStart = null; run.dist = total; run.state = 'finished'; run.finishedAt = now;
  saveRun(); updateButtons(); updateStats();
}
let confirmTimer = null;
function restart() {
  if (!confirmTimer) {
    el.restart.textContent = 'Confirm?'; el.restart.classList.add('warn');
    confirmTimer = setTimeout(resetConfirm, 3000);
    return;
  }
  resetConfirm();
  run = { state: 'idle', dist: 0, activeMs: 0 }; segStart = null;
  saveRun(); updateButtons(); updateStats();
}
function resetConfirm() { clearTimeout(confirmTimer); confirmTimer = null; el.restart.textContent = 'Restart'; el.restart.classList.remove('warn'); }
function flash(node, text) {
  const old = node.dataset.label || node.textContent; node.dataset.label = old;
  node.textContent = text; setTimeout(() => { node.textContent = old; delete node.dataset.label; updateButtons(); }, 2000);
}
function toggleUnit() {
  unit = unit === 'km' ? 'mi' : 'km';
  localStorage.setItem(UNIT_KEY, unit);
  updateStats();
}

// ---------- wake lock ----------
let wakeLock = null;
async function requestWakeLock() {
  try {
    if ('wakeLock' in navigator && !wakeLock && document.visibilityState === 'visible') {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    }
  } catch (e) { wakeLock = null; }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') { if (run.state !== 'idle' || pod.connected) requestWakeLock(); }
  else saveRun();
});
addEventListener('pagehide', saveRun);

// ---------- stats and buttons ----------
const fmtDist = (d) => (d / UNITS[unit].len).toFixed(2);
function fmtClock(sec) {
  sec = Math.max(0, Math.floor(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}
function fmtPace(secPerUnit) {
  if (!isFinite(secPerUnit) || secPerUnit <= 0 || secPerUnit >= 3600) return '--:--';
  const r = Math.round(secPerUnit);
  return `${Math.floor(r / 60)}:${String(r % 60).padStart(2, '0')}`;
}
function avgPace() { return run.dist > 1 ? elapsed() / 1000 / (run.dist / UNITS[unit].len) : NaN; }

function updateStats() {
  const u = UNITS[unit];
  el.dist.textContent = fmtDist(run.dist);
  el.total.textContent = fmtDist(total);
  el.du.textContent = u.label;
  el.pu.textContent = '/' + u.label;
  el.unit.textContent = u.label;
  el.time.textContent = fmtClock(elapsed() / 1000);
  const done = ended();
  el.top.classList.toggle('done', run.state === 'finished');
  el.distLabel.textContent = run.state === 'finished' ? 'Finished' : run.state === 'stopped' ? 'Stopped' : 'Distance';
  if (done) { el.paceLabel.textContent = 'Avg pace'; el.pace.textContent = fmtPace(avgPace()); }
  else {
    el.paceLabel.textContent = 'Pace';
    const fresh = performance.now() - lastPktTime < 5000;
    el.pace.textContent = run.state === 'running' && fresh && speedEma > 0.5 ? fmtPace(u.len / speedEma) : '--:--';
  }
}
function updateButtons() {
  el.connect.className = 'chip ' + conn;
  if (!el.connLabel.dataset.label) {
    el.connLabel.textContent = { idle: 'Connect', connecting: 'Pairing…', connected: pod.kind === 'treadmill' ? 'Treadmill' : 'Pod', lost: 'Reconnect' }[conn];
  }
  const running = run.state === 'running';
  el.play.classList.toggle('running', running);
  el.play.setAttribute('aria-label', running ? 'Pause' : run.state === 'paused' ? 'Resume' : 'Start');
  el.play.disabled = ended() || (!running && !pod.connected && !SIM);
  el.stop.disabled = run.state !== 'running' && run.state !== 'paused';
  if (el.stop.disabled) disarmStop();
  el.after.hidden = !ended();
  if (!ended()) resetConfirm();
  el.back.hidden = inProgress();
}
const inProgress = () => run.state === 'running' || run.state === 'paused';

let lastSave = 0;
setInterval(() => {
  if (!map) return;
  updateStats();
  if (run.state === 'running' && Date.now() - lastSave > 2000) { lastSave = Date.now(); saveRun(); }
}, 200);

// ---------- map view ----------
// The world is drawn in a worker as 256x256 chunks of "world pixels" (1 m = 4.5 px east-west);
// for far zoom it also makes half-resolution chunks (lod 1) covering 512x512 world px.
// The zoom P (device px per world px) is fractional, so the view uses "sharp bilinear" scaling:
// chunks are drawn nearest-neighbour at the integer scale N = ceil(P) into an intermediate canvas,
// aligned to whole pixels (no seams), which is then scaled to P with smoothing and placed with
// sub-pixel precision. Pixels stay crisp, scrolling is smooth and nothing shimmers.
const ctx = el.view.getContext('2d', { alpha: false });
let worker = null;
const chunks = new Map(); // 'lod:cx,cy' -> ImageBitmap
const pending = new Set();
let samples = null, zoomRaw = null, zoomW = null;
const LOD_MAX = 3;
let viewM = VIEW_METRES, P = 1, lod = 0, devW = 0, devH = 0, AS = 3, dirty = true, firstFill = true;
let mid = null, mctx = null, midN = 0, midLod = -1, midKey = '';
const shares = new Map(); let shareId = 0;

function onWorker(w, ev) {
  if (w !== worker) return; // a map that has been closed
  const m = ev.data;
  if (m.type === 'ready') {
    samples = m.samples; zoomRaw = m.zoom;
    buildZoom();
    dirty = true;
  } else if (m.type === 'chunk') {
    const img = new ImageData(new Uint8ClampedArray(m.buf), CHUNK, CHUNK);
    createImageBitmap(img).then((bmp) => {
      if (w !== worker) return bmp.close();
      pending.delete(m.key);
      chunks.set(m.key, bmp);
      pruneChunks();
      dirty = true;
    });
  } else if (m.type === 'share') {
    const cb = shares.get(m.id); shares.delete(m.id);
    if (cb) cb(new ImageData(new Uint8ClampedArray(m.buf), m.w, m.h));
  }
}

// View width wanted at each trail sample, for this screen's shape: enough to show the nearby
// rock face, 400 m elsewhere; widened ahead of the rocks and smoothed so the zoom eases in and out.
function buildZoom() {
  if (!zoomRaw || !devW || !map) return;
  const { hy } = zoomRaw, n = hy.length, asp = devW / devH;
  const want = new Float32Array(n);
  for (let k = 0; k < n; k++) want[k] = hy[k] ? Math.min(map.zoomMax, Math.max(VIEW_METRES, (2 * hy[k] * asp * 1.06) / PX)) : VIEW_METRES;
  const R1 = 120, R2 = 160; // samples are 0.5 m apart: max over +-60 m, then average over +-80 m
  const mx = new Float32Array(n);
  for (let k = 0; k < n; k++) { let v = 0; for (let q = Math.max(0, k - R1); q <= Math.min(n - 1, k + R1); q += 4) v = Math.max(v, want[q]); mx[k] = v; }
  const pre = new Float64Array(n + 1);
  for (let k = 0; k < n; k++) pre[k + 1] = pre[k] + mx[k];
  zoomW = new Float32Array(n);
  for (let k = 0; k < n; k++) { const lo = Math.max(0, k - R2), hi = Math.min(n, k + R2 + 1); zoomW[k] = (pre[hi] - pre[lo]) / (hi - lo); }
}
function zoomAt(d) {
  if (VIEW_FIXED || !zoomW) return VIEW_METRES;
  const a = samples.a; let lo = 0, hi = a.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (a[m] <= d) lo = m; else hi = m; }
  return zoomW[lo];
}

function setZoom(m) {
  viewM = m;
  P = devW / (viewM * PX);
  while (lod < LOD_MAX && P * (1 << lod) < 0.67) lod++; // with hysteresis
  while (lod > 0 && P * (1 << lod) > 1.46) lod--;
}
function resize() {
  const dpr = window.devicePixelRatio || 1;
  devW = Math.round(innerWidth * dpr); devH = Math.round(innerHeight * dpr);
  if (el.view.width !== devW || el.view.height !== devH) { el.view.width = devW; el.view.height = devH; }
  AS = Math.max(2, Math.round(dpr * 1.15)); // arrow scale, independent of the zoom
  setZoom(viewM);
  buildZoom();
  midKey = ''; dirty = true;
}
addEventListener('resize', resize);
document.addEventListener('fullscreenchange', () => { resize(); requestAnimationFrame(resize); });
if (window.visualViewport) visualViewport.addEventListener('resize', resize);
resize();

// position on the trail at distance d (global world px), binary search on the 0.5 m samples
function posAt(d) {
  const { x, y, a } = samples, n = a.length;
  if (d <= a[0]) return [x[0], y[0]];
  if (d >= a[n - 1]) return [x[n - 1], y[n - 1]];
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (a[mid] <= d) lo = mid; else hi = mid; }
  const t = (d - a[lo]) / (a[hi] - a[lo] || 1);
  return [x[lo] + (x[hi] - x[lo]) * t, y[lo] + (y[hi] - y[lo]) * t];
}

function shownDistance() {
  let d = run.dist;
  if (run.state === 'running' && lastDistTime) d += speedEma * Math.min((performance.now() - lastDistTime) / 1000, 1.5);
  return Math.min(d, total);
}

let camD = null, heading = null, lastFrame = 0, camX = 0, camY = 0;
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.1, (now - (lastFrame || now)) / 1000); lastFrame = now;
  if (!samples || PROMO) return;
  const target = shownDistance();
  let snap = false;
  if (camD == null || Math.abs(target - camD) > 60) { camD = target; snap = true; }
  else if (target > camD) camD += (target - camD) * (1 - Math.exp(-dt / 0.3)); // never slide backwards
  const [x, y] = posAt(camD);
  const zt = zoomAt(camD);
  if (snap) setZoom(zt);
  else if (Math.abs(zt - viewM) > 0.5) setZoom(viewM + (zt - viewM) * (1 - Math.exp(-dt / 1.5)));
  // heading on the ground plane (screen y is half the ground scale), smoothed
  const [ax, ay] = posAt(camD - 3), [bx, by] = posAt(Math.min(camD + 5, total));
  if (Math.hypot(bx - ax, by - ay) > 2) {
    const h = Math.atan2(2 * (by - ay), bx - ax);
    if (heading == null) heading = h;
    else {
      let dh = h - heading; dh -= Math.round(dh / (2 * Math.PI)) * 2 * Math.PI;
      heading += dh * (1 - Math.exp(-dt / 0.35));
    }
  }
  if (dirty || firstFill || Math.abs(x - camX) > 0.005 || Math.abs(y - camY) > 0.005 || drawnD !== camD || drawnM !== viewM) {
    camX = x; camY = y;
    draw();
  }
}
requestAnimationFrame(frame);

let drawnD = -1, drawnM = -1, drawMissing = 0;
function draw() {
  drawnD = camD; drawnM = viewM;
  const L = lod, S = 1 << L, PL = P * S, N = Math.max(1, Math.ceil(PL - 0.05));
  const leftL = (camX - devW / (2 * P)) / S, topL = (camY - devH / (2 * P)) / S;
  const bx = Math.floor(leftL), by = Math.floor(topL);
  const vw = Math.ceil(devW / PL) + 3, vh = Math.ceil(devH / PL) + 3;
  // intermediate canvas, with slack so a zoom in progress does not reallocate every frame
  if (!mid || midN !== N || midLod !== L || mid.width < vw * N || mid.height < vh * N || mid.width > vw * N * 1.6) {
    if (!mid) mid = document.createElement('canvas');
    mid.width = Math.ceil(vw * 1.2) * N; mid.height = Math.ceil(vh * 1.2) * N;
    mctx = mid.getContext('2d', { alpha: false });
    midN = N; midLod = L; midKey = '';
  }
  const mw = mid.width / N, mh = mid.height / N;
  const { x, y, a } = samples;
  let kRun = 0; // samples already run
  { let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] <= camD) lo = m + 1; else hi = m; } kRun = lo; }

  // chunks in view, plus a ring around them to prefetch
  const cx0 = Math.floor(bx / CHUNK), cx1 = Math.floor((bx + vw) / CHUNK);
  const cy0 = Math.floor(by / CHUNK), cy1 = Math.floor((by + vh) / CHUNK);
  const need = [];
  let missing = 0;
  for (let cy = cy0 - 1; cy <= cy1 + 1; cy++) for (let cx = cx0 - 1; cx <= cx1 + 1; cx++) {
    const key = L + ':' + cx + ',' + cy, vis = cx >= cx0 && cx <= cx1 && cy >= cy0 && cy <= cy1;
    if (chunks.has(key)) continue;
    if (vis) missing++;
    if (!pending.has(key)) {
      const dx = ((cx + 0.5) * CHUNK - bx - vw / 2), dy = ((cy + 0.5) * CHUNK - by - vh / 2);
      need.push([dx * dx + dy * dy + (vis ? 0 : 1e9), cx, cy, key]);
    }
  }
  need.sort((p, q) => p[0] - q[0]);
  for (const [, cx, cy, key] of need) {
    if (pending.size >= 4) break;
    pending.add(key);
    worker.postMessage({ type: 'chunk', cx, cy, lod: L, key });
  }
  drawMissing = missing;
  if (firstFill) { // keep "Drawing map" up until the first screen is complete
    if (missing) return;
    firstFill = false; el.loading.hidden = true;
  }

  // blue trail size in this level's pixels, about the same on screen at any zoom
  const tw = (dev) => Math.max(1, Math.round(dev / PL));
  const T1 = [tw(Math.max(8, 9 * P)), tw(Math.max(5, 5 * P))], T2 = [tw(Math.max(6, 7 * P)), tw(Math.max(3, 3 * P))], T3 = [tw(Math.max(2.5, 3 * P)), tw(Math.max(1.2, 1.2 * P))];

  // redraw the intermediate only when the whole-pixel origin, the run, the zoom level or the chunks change
  const key = [L, N, bx, by, kRun, mw, mh, T1, T2, T3].join();
  if (dirty || key !== midKey) {
    dirty = false; midKey = key;
    mctx.imageSmoothingEnabled = false;
    mctx.fillStyle = map.ground;
    mctx.fillRect(0, 0, mid.width, mid.height);
    const ex1 = Math.floor((bx + mw) / CHUNK), ey1 = Math.floor((by + mh) / CHUNK);
    for (let cy = cy0; cy <= ey1; cy++) for (let cx = cx0; cx <= ex1; cx++) {
      const X = (cx * CHUNK - bx) * N, Y = (cy * CHUNK - by) * N, Z = CHUNK * N;
      const bmp = chunks.get(L + ':' + cx + ',' + cy);
      if (bmp) { mctx.drawImage(bmp, X, Y, Z, Z); continue; }
      // not rendered yet: borrow the other level so there is no hole
      const up = chunks.get((L + 1) + ':' + (cx >> 1) + ',' + (cy >> 1));
      if (up) mctx.drawImage(up, (cx & 1) * CHUNK / 2, (cy & 1) * CHUNK / 2, CHUNK / 2, CHUNK / 2, X, Y, Z, Z);
      if (L > 0) for (let q = 0; q < 4; q++) {
        const dn = chunks.get((L - 1) + ':' + (cx * 2 + (q & 1)) + ',' + (cy * 2 + (q >> 1)));
        if (dn) mctx.drawImage(dn, X + (q & 1) * Z / 2, Y + (q >> 1) * Z / 2, Z / 2, Z / 2);
      }
    }
    // blue trail: the part already run, as blocks of pixels; dashed where the map says it is hidden
    const o = samples.o;
    const pass = (col, [w, h]) => {
      mctx.fillStyle = col;
      for (let k = 0; k < kRun; k++) {
        if (o && o[k] && (k & 12)) continue;
        const px = Math.round(x[k] / S - bx), py = Math.round(y[k] / S - by);
        if (px < -8 || py < -8 || px > mw + 8 || py > mh + 8) continue;
        mctx.fillRect((px - (w >> 1)) * N, (py - (h >> 1)) * N, w * N, h * N);
      }
    };
    pass('#123a78', T1);
    pass('#2f86e8', T2);
    pass('#8cc8ff', T3);
  }

  // place the intermediate with sub-pixel precision
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'medium';
  const k = PL / N;
  ctx.drawImage(mid, -(leftL - bx) * PL, -(topL - by) * PL, mid.width * k, mid.height * k);

  // arrow on the runner (the middle of the screen while running), at its own integer scale
  const A = arrowSprite(heading || 0), [rx, ry] = posAt(camD);
  const ax = devW / 2 + (rx - camX) * P, ay = devH / 2 + (ry - camY) * P;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(A, Math.round(ax - (A.width / 2) * AS), Math.round(ay - (A.height / 2) * AS), A.width * AS, A.height * AS);
}

// Keep up to 200 chunks of the level in use and 30 of the other, dropping those farthest away.
function pruneChunks() {
  for (let L = 0; L <= LOD_MAX; L++) {
    const keys = [...chunks.keys()].filter((k) => k[0] === String(L));
    const max = L === lod ? 200 : 30, keep = L === lod ? 170 : 30;
    if (keys.length <= max) continue;
    const size = CHUNK << L;
    const list = keys.map((k) => {
      const [cx, cy] = k.slice(2).split(',').map(Number);
      return [Math.hypot((cx + 0.5) * size - camX, (cy + 0.5) * size - camY), k];
    }).sort((p, q) => q[0] - p[0]);
    for (let i = 0; i < keys.length - keep; i++) { chunks.get(list[i][1]).close(); chunks.delete(list[i][1]); }
  }
}

// pixel-art arrow lying on the ground, rotated in 64 steps
const arrowCache = new Map();
function arrowSprite(theta) {
  const step = Math.round((theta / (2 * Math.PI)) * 64) & 63;
  if (arrowCache.has(step)) return arrowCache.get(step);
  const th = (step / 64) * 2 * Math.PI, S = 56, c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d'), img = g.createImageData(S, S), d = img.data;
  const poly = [[19, 0], [-13, -15], [-6, 0], [-13, 15]];
  const inside = (u, v) => {
    let ins = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i], [xj, yj] = poly[j];
      if ((yi > v) !== (yj > v) && u < ((xj - xi) * (v - yi)) / (yj - yi) + xi) ins = !ins;
    }
    return ins;
  };
  const cs = Math.cos(th), sn = Math.sin(th), mask = new Int8Array(S * S);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const gu = x + 0.5 - S / 2, gv = (y + 0.5 - S / 2) * 2;
    const lu = gu * cs + gv * sn, lv = -gu * sn + gv * cs;
    if (inside(lu, lv)) mask[y * S + x] = lv < 0 ? 1 : 2;
  }
  const set = (i, r, gg, b) => { d[i * 4] = r; d[i * 4 + 1] = gg; d[i * 4 + 2] = b; d[i * 4 + 3] = 255; };
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const i = y * S + x;
    if (mask[i] === 1) set(i, 255, 236, 120);
    else if (mask[i] === 2) set(i, 240, 182, 40);
    else {
      let edge = false, below = false;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const xx = x + dx, yy = y + dy;
        if (xx >= 0 && yy >= 0 && xx < S && yy < S && mask[yy * S + xx]) edge = true;
      }
      if (y >= 2 && mask[(y - 2) * S + x]) below = true;
      if (edge) set(i, 36, 18, 8);
      else if (below) { d[i * 4 + 3] = 90; } // soft drop shadow
    }
  }
  g.putImageData(img, 0, 0);
  arrowCache.set(step, c);
  return c;
}

// ---------- share ----------
async function share() {
  if (!data) return;
  const blob = await shareImage();
  const file = new File([blob], map.id + '-loop.png', { type: 'image/png' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: data.name }); return; }
    catch (e) { if (e && e.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = file.name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
// The map's worker draws the whole loop with the part run (see shareMap in maps/<id>/world.js);
// the stats panel below it is the same for every map, in the map's colours.
async function shareImage() {
  const img = await new Promise((res) => {
    const id = ++shareId; shares.set(id, res);
    worker.postMessage({ type: 'share', id, dist: run.dist, total, showArrow: !ended() });
  });
  const OUT = 1080, panel = 420, mapH = img.height, C = map.share;
  const c = document.createElement('canvas'); c.width = OUT; c.height = mapH + panel;
  const g = c.getContext('2d');
  g.fillStyle = C.bg; g.fillRect(0, 0, c.width, c.height);
  const pic = document.createElement('canvas'); pic.width = img.width; pic.height = mapH;
  pic.getContext('2d').putImageData(img, 0, 0);
  g.drawImage(pic, Math.floor((OUT - img.width) / 2), 0);
  g.fillStyle = C.bar; g.fillRect(0, mapH, OUT, 8);

  const u = UNITS[unit];
  const font = (w, px) => `${w} ${px}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
  const shadowText = (t, x, y, col) => { g.fillStyle = '#000'; g.fillText(t, x + 4, y + 4); g.fillStyle = col; g.fillText(t, x, y); };
  g.textBaseline = 'alphabetic'; g.textAlign = 'left';
  g.font = font(800, 44); shadowText(data.name, 48, mapH + 80, C.text);
  const date = new Date(run.finishedAt || Date.now()).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  const ran = run.state === 'finished' ? `${fmtDist(total)} ${u.label}` : `${fmtDist(run.dist)} of ${fmtDist(total)} ${u.label}`;
  g.font = font(600, 30); g.fillStyle = C.label; g.fillText([map.place, date, ran].filter(Boolean).join(' · '), 48, mapH + 124);
  const cols = [
    ['Time', fmtClock(elapsed() / 1000)],
    ['Avg pace', `${fmtPace(avgPace())} /${u.label}`],
  ];
  cols.forEach(([label, value], i) => {
    const x = 48 + i * 480;
    g.font = font(700, 28); g.fillStyle = C.label; g.fillText(label.toUpperCase(), x, mapH + 220);
    g.font = font(800, 62); shadowText(value, x, mapH + 292, C.text);
  });
  g.font = font(500, 24); g.fillStyle = C.note; g.fillText(data.attribution || '© OpenStreetMap contributors', 48, mapH + panel - 36);
  return new Promise((res) => c.toBlob(res, 'image/png'));
}

// ---------- full screen ----------
// Installed from the home screen the manifest already gives full screen. In a normal Chrome tab,
// ask for it on a tap (it needs a user gesture) whenever the page is not full screen.
const standalone = () => matchMedia('(display-mode: fullscreen), (display-mode: standalone)').matches;
function goFullscreen() {
  if (standalone() || document.fullscreenElement || !document.documentElement.requestFullscreen) return;
  document.documentElement.requestFullscreen({ navigationUI: 'hide' })
    .then(() => screen.orientation && screen.orientation.lock && screen.orientation.lock('landscape').catch(() => {}))
    .catch(() => {});
}
// any tap except Share (which opens the share sheet)
document.addEventListener('click', (ev) => { if (!ev.target.closest('#share')) goFullscreen(); }, true);

// service worker: no caching, only there so the app installs (see sw.js)
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(() => {});

// ---------- boot ----------
el.connect.addEventListener('click', connect);
el.play.addEventListener('click', playPause);
el.stop.addEventListener('click', stopRun);
el.restart.addEventListener('click', restart);
el.share.addEventListener('click', share);
el.unit.addEventListener('click', toggleUnit);
window.__app = { get run() { return run; }, get P() { return P; }, get chunks() { return chunks.size; }, get viewM() { return viewM; }, get lod() { return lod; } };

// ?promo: an outside capture script places the camera and sets the run, one frame at a time.
// show({ d, x, y, m, heading, dist, ms, pace, state }) draws and returns how many visible chunks are still missing.
if (PROMO) window.__promo = {
  get ready() { return !!samples && !!zoomW; },
  get total() { return total; },
  posAt: (d) => posAt(d), zoomAt: (d) => zoomAt(d),
  show(f) {
    camD = f.d; camX = f.x; camY = f.y; heading = f.heading; setZoom(f.m);
    run.state = f.state; run.dist = f.dist; run.activeMs = f.ms; segStart = null;
    speedEma = f.pace ? UNITS[unit].len / f.pace : 0; lastPktTime = Infinity;
    updateStats(); updateButtons();
    draw();
    return drawMissing + (firstFill ? 1 : 0);
  },
};

// ---------- maps ----------
// Opening a map loads its saved run, starts its worker and fetches its data. The pod stays
// connected across maps. Back (top left) returns to the start screen, only when no run is in
// progress (running or paused). The last map opened is highlighted there.
function openMap(id) {
  const m = MAPS.find((q) => q.id === id) || MAPS[0];
  map = m; data = null; total = m.length;
  try { localStorage.setItem(MAP_KEY, m.id); } catch (e) { /* ignore */ }
  run = loadRun(); segStart = null;
  samples = null; zoomRaw = null; zoomW = null; camD = null; heading = null;
  firstFill = true; dirty = true; midKey = ''; lod = 0; setZoom(VIEW_METRES);
  el.loading.textContent = 'Drawing map…'; el.loading.hidden = false;
  el.view.style.background = m.ground;
  el.home.hidden = true; el.app.hidden = false;
  resize();
  const w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  worker = w;
  w.onmessage = (ev) => onWorker(w, ev);
  w.onerror = () => { if (w === worker) el.loading.textContent = 'Could not draw the map'; };
  fetch(`maps/${m.id}/route.json`).then((r) => r.json()).then((d) => {
    if (w !== worker) return;
    data = d;
    total = routeLength(d.route);
    if (run.dist > total) run.dist = total;
    updateStats(); updateButtons();
    w.postMessage({ type: 'init', world: new URL(`../maps/${m.id}/world.js`, import.meta.url).href, data: d });
  });
  updateStats(); updateButtons();
}
function closeMap() {
  if (!map || inProgress()) return;
  saveRun();
  worker.terminate(); worker = null;
  for (const b of chunks.values()) b.close();
  chunks.clear(); pending.clear(); shares.clear();
  map = null; data = null; samples = null;
  showHome();
}
function showHome() {
  el.app.hidden = true; el.home.hidden = false;
  el.maps.replaceChildren(...MAPS.map((m) => {
    const b = document.createElement('button');
    b.className = m.id === localStorage.getItem(MAP_KEY) ? 'map last' : 'map';
    b.innerHTML = `<img src="maps/${m.id}/thumb.png" alt=""><span class="name"></span><span class="len"></span>`;
    b.querySelector('.name').textContent = m.name;
    b.querySelector('.len').textContent = `${fmtDist(m.length)} ${UNITS[unit].label}`;
    b.addEventListener('click', () => openMap(m.id));
    return b;
  }));
}
el.back.addEventListener('click', closeMap);

// The app opens on the start screen, with the last map used highlighted. ?map=<id> (for
// testing) opens that map directly.
if (MAPS.some((m) => m.id === params.get('map'))) openMap(params.get('map')); else showHome();
