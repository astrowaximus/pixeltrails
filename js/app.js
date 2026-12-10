import { buildScene, drawOverlay, routeLength } from './map.js';
import { Pod, SimPod } from './pod.js';

// Multiplies the pod's speed and distance. Raise it if the app counts less than the
// treadmill, lower it if it counts more (e.g. 1.03 = +3 %).
const CALIBRATION = 1.0;

const RUN_KEY = 'sedona-run-v1';
const UNIT_KEY = 'sedona-units';
const UNITS = { km: { len: 1000, label: 'km' }, mi: { len: 1609.344, label: 'mi' } };
const params = new URLSearchParams(location.search);
const SIM = params.has('sim') && params.get('sim') !== '0';

const $ = (id) => document.getElementById(id);
const el = {
  map: $('map'), scenery: $('scenery'), overlay: $('overlay'), loading: $('loading'),
  dist: $('dist'), total: $('total'), du: $('du'), pace: $('pace'), paceLabel: $('paceLabel'), pu: $('pu'), time: $('time'),
  start: $('start'), stop: $('stop'), restart: $('restart'), share: $('share'), unit: $('unit'),
};

let data = null, total = 0, scene = null, overlayBuf = null, overlayImg = null;
let unit = localStorage.getItem(UNIT_KEY) === 'mi' ? 'mi' : 'km';

// ---------- run state (persisted) ----------
// state: idle | running | paused | finished. dist in metres, activeMs = running time.
let run = loadRun();
let segStart = null; // Date.now() when the current running segment began
function loadRun() {
  try {
    const r = JSON.parse(localStorage.getItem(RUN_KEY));
    if (r && typeof r.dist === 'number') {
      if (r.state === 'running') r.state = 'paused'; // reload interrupts the pod connection
      return r;
    }
  } catch (e) { /* ignore */ }
  return { state: 'idle', dist: 0, activeMs: 0 };
}
function elapsed() { return run.activeMs + (run.state === 'running' && segStart ? Date.now() - segStart : 0); }
function saveRun() {
  try { localStorage.setItem(RUN_KEY, JSON.stringify({ ...run, activeMs: elapsed(), savedAt: Date.now() })); } catch (e) { /* ignore */ }
}

// ---------- pod ----------
let lastTotal = null, lastPktTime = 0, speed = 0, speedEma = 0;
const PodClass = SIM ? SimPod : Pod;
const pod = new PodClass(onPacket, onPodState, Number(params.get('x')) || 1);
window.__pod = pod;

function onPodState(s) {
  el.start.classList.toggle('connected', s === 'connected');
  if (s === 'disconnected') {
    lastTotal = null; lastPktTime = 0; speedEma = 0;
    if (run.state === 'running') pause(); // keep the run, Start reconnects and resumes
  }
  updateButtons();
}

function onPacket(p, t) {
  speed = p.speed * CALIBRATION;
  const dtp = lastPktTime ? (t - lastPktTime) / 1000 : 0;
  speedEma = speedEma ? speedEma + (speed - speedEma) * (1 - Math.exp(-dtp / 4)) : speed;
  if (run.state === 'running') {
    if (p.total != null) {
      if (lastTotal != null) {
        let d = p.total - lastTotal;
        if (d < 0) d += 429496729.6; // uint32 wrap
        if (d >= 0 && d < 200) addDistance(d * CALIBRATION);
      }
    } else if (lastPktTime) {
      addDistance(speed * Math.min(dtp, 3));
    }
  }
  // while paused the baseline keeps moving, so movement while paused is ignored
  lastTotal = p.total;
  lastPktTime = t;
}

function addDistance(d) {
  run.dist += d;
  if (run.dist >= total) finish();
}

// ---------- actions ----------
let busy = false;
async function start() {
  if (busy || run.state === 'running' || run.state === 'finished') return;
  requestWakeLock();
  if (!pod.connected) {
    if (!PodClass.available()) return flash(el.start, 'No Bluetooth');
    busy = true; el.start.textContent = 'Connecting…';
    try { await pod.connect(); }
    catch (e) { busy = false; el.start.textContent = 'Start'; return flash(el.start, e && e.name === 'NotFoundError' ? 'No pod' : 'Try again'); }
    busy = false; el.start.textContent = 'Start';
  }
  run.state = 'running';
  segStart = Date.now();
  saveRun(); updateButtons(); updateStats();
}
function pause() {
  if (run.state !== 'running') return;
  run.activeMs = elapsed(); segStart = null; run.state = 'paused';
  saveRun(); updateButtons(); updateStats();
}
function finish() {
  const over = run.dist - total, now = Date.now();
  const tEnd = now - (speed > 0.3 ? (over / speed) * 1000 : 0);
  run.activeMs += Math.max(0, tEnd - (segStart || now));
  segStart = null; run.dist = total; run.state = 'finished'; run.finishedAt = now;
  saveRun(); updateButtons(); updateStats(); redrawOverlay(true);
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
  saveRun(); updateButtons(); updateStats(); redrawOverlay(true);
}
function resetConfirm() { clearTimeout(confirmTimer); confirmTimer = null; el.restart.textContent = 'Restart'; el.restart.classList.remove('warn'); }
function flash(btn, text) {
  const old = btn.dataset.label || btn.textContent; btn.dataset.label = old;
  btn.textContent = text; setTimeout(() => { btn.textContent = old; }, 2000);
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
  if (document.visibilityState === 'visible') { if (run.state !== 'idle') requestWakeLock(); }
  else saveRun();
});
addEventListener('pagehide', saveRun);

// ---------- display ----------
const fmtDist = (m) => (m / UNITS[unit].len).toFixed(2);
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
  if (run.state === 'finished') { el.paceLabel.textContent = 'Avg pace'; el.pace.textContent = fmtPace(avgPace()); }
  else {
    el.paceLabel.textContent = 'Pace';
    const fresh = performance.now() - lastPktTime < 5000;
    el.pace.textContent = run.state === 'running' && fresh && speedEma > 0.5 ? fmtPace(u.len / speedEma) : '--:--';
  }
}
function updateButtons() {
  el.start.classList.toggle('active', run.state === 'running');
  el.stop.classList.toggle('active', run.state === 'paused');
  el.start.disabled = run.state === 'finished';
  el.stop.disabled = run.state !== 'running';
}

let drawnAt = -1;
function shownDistance() {
  let d = run.dist;
  if (run.state === 'running' && lastPktTime) d += speedEma * Math.min((performance.now() - lastPktTime) / 1000, 1.5);
  return Math.min(d, total);
}
function redrawOverlay(force) {
  if (!scene) return;
  const d = shownDistance();
  if (!force && Math.abs(d - drawnAt) < 1) return;
  drawnAt = d;
  drawOverlay(scene, overlayBuf, d, true);
  el.overlay.getContext('2d').putImageData(overlayImg, 0, 0);
}

let lastSave = 0;
setInterval(() => {
  updateStats();
  redrawOverlay(false);
  if (run.state === 'running' && Date.now() - lastSave > 2000) { lastSave = Date.now(); saveRun(); }
}, 200);

// ---------- map ----------
const BUFFER_WIDTH = 360;
let builtFor = null;
function buildMap() {
  const r = el.map.getBoundingClientRect();
  if (r.width < 10 || r.height < 10) return;
  const W = BUFFER_WIDTH, H = Math.round((W * r.height) / r.width);
  if (builtFor && builtFor[0] === W && Math.abs(builtFor[1] - H) < 3) return;
  builtFor = [W, H];
  el.loading.hidden = false;
  setTimeout(() => {
    scene = buildScene(data, W, H, { heightFactor: 1.1 });
    for (const c of [el.scenery, el.overlay]) { c.width = W; c.height = H; }
    el.scenery.getContext('2d').putImageData(new ImageData(scene.pixels, W, H), 0, 0);
    overlayBuf = new Uint8ClampedArray(W * H * 4);
    overlayImg = new ImageData(overlayBuf, W, H);
    el.loading.hidden = true;
    redrawOverlay(true);
  }, 20);
}
let resizeTimer = null;
addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(buildMap, 300); });

// ---------- share ----------
async function share() {
  if (!scene) return;
  const blob = await shareImage();
  const file = new File([blob], 'sedona-loop.png', { type: 'image/png' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: data.name }); return; }
    catch (e) { if (e && e.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = file.name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
function shareImage() {
  const { width: W, height: H } = scene;
  let [x0, y0, x1, y1] = scene.loopBox;
  x0 = Math.max(0, x0 - 14); x1 = Math.min(W, x1 + 15); y0 = Math.max(0, y0 - 14); y1 = Math.min(H, y1 + 14);
  const cw = x1 - x0, ch = y1 - y0, OUT = 1080, k = Math.max(1, Math.floor(OUT / cw));
  const mapW = cw * k, mapH = ch * k, pad = Math.floor((OUT - mapW) / 2), panel = 420;
  // compose scenery + progress at buffer resolution, then scale up without smoothing
  const src = document.createElement('canvas'); src.width = W; src.height = H;
  const sctx = src.getContext('2d');
  sctx.drawImage(el.scenery, 0, 0);
  const buf = new Uint8ClampedArray(W * H * 4);
  drawOverlay(scene, buf, run.dist, run.state !== 'finished');
  const tmp = document.createElement('canvas'); tmp.width = W; tmp.height = H;
  tmp.getContext('2d').putImageData(new ImageData(buf, W, H), 0, 0);
  sctx.drawImage(tmp, 0, 0);

  const c = document.createElement('canvas'); c.width = OUT; c.height = mapH + panel;
  const g = c.getContext('2d');
  g.fillStyle = '#2b1b14'; g.fillRect(0, 0, c.width, c.height);
  g.imageSmoothingEnabled = false;
  g.drawImage(src, x0, y0, cw, ch, pad, 0, mapW, mapH);
  g.fillStyle = '#b9673a'; g.fillRect(0, mapH, OUT, 8);

  const u = UNITS[unit];
  const font = (w, px) => `${w} ${px}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
  const shadowText = (t, x, y, col) => { g.fillStyle = '#000'; g.fillText(t, x + 4, y + 4); g.fillStyle = col; g.fillText(t, x, y); };
  g.textBaseline = 'alphabetic'; g.textAlign = 'left';
  g.font = font(800, 44); shadowText(data.name, 48, mapH + 80, '#fff4e0');
  const date = new Date(run.finishedAt || Date.now()).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  g.font = font(600, 30); g.fillStyle = '#d9a77a'; g.fillText(`Sedona, Arizona · ${date}${run.state === 'finished' ? '' : ' · in progress'}`, 48, mapH + 124);
  const cols = [
    ['Distance', `${fmtDist(run.dist)} ${u.label}`],
    ['Time', fmtClock(elapsed() / 1000)],
    ['Avg pace', `${fmtPace(avgPace())} /${u.label}`],
  ];
  cols.forEach(([label, value], i) => {
    const x = 48 + i * 336;
    g.font = font(700, 28); g.fillStyle = '#d9a77a'; g.fillText(label.toUpperCase(), x, mapH + 220);
    g.font = font(800, 62); shadowText(value, x, mapH + 292, '#fff4e0');
  });
  g.font = font(500, 24); g.fillStyle = '#a07a5c'; g.fillText(data.attribution || '© OpenStreetMap contributors', 48, mapH + panel - 36);
  return new Promise((res) => c.toBlob(res, 'image/png'));
}

// ---------- boot ----------
el.start.addEventListener('click', start);
el.stop.addEventListener('click', pause);
el.restart.addEventListener('click', restart);
el.share.addEventListener('click', share);
el.unit.addEventListener('click', toggleUnit);
window.__app = { get run() { return run; }, get scene() { return scene; } };

fetch('data/trail.json').then((r) => r.json()).then((d) => {
  data = d;
  total = routeLength(d.route);
  if (run.dist > total) run.dist = total;
  updateStats(); updateButtons();
  buildMap();
});
updateButtons();
