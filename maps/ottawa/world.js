// Ottawa world: the same 2:1 isometric camera and pixel scale as the Sedona map, north up.
// Pure JS (no DOM): runs in a Web Worker and in Node.
//
// Global pixel space: X = e * PX, Y = -n * PX / 2 - z * K, e/n/z in metres.
// The scene is a ray-marched height field: smooth stylised terrain on a 2 m grid, plus 0.5 m
// "structure" columns (buildings, landmarks, bridge decks) kept in sparse 16 m blocks. For each
// pixel the view ray walks north through one column of cells until it hits a roof, a wall or the
// ground; a second ray towards the sun decides the shadow. Trees, cars, boats, the spider
// sculpture and the bridge truss are drawn on top with a depth test.

import { clamp, smooth, hash2, vnoise, fbm, mulberry, haversine, distanceField } from '../../js/util.js';

export const T = 5;
export const HALF = T / Math.SQRT2;
export const PX = 16 / HALF;              // screen px per metre east-west (4.525)
export const K = 2.7;                     // screen px per metre of height
export const CHUNK = 256;
const PY = PX / 2;                        // screen px per metre north-south
const DROP = PY / K;                      // metres the view ray drops per metre north
const CS = 0.5;                           // structure / class cell (m)
const EMPTY = -32768;

// ---------- palette ----------
const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const u32 = ([r, g, b]) => ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0;
const RAMP_HEX = {
  grass: ['#34461f', '#435a26', '#536e2e', '#658236', '#7b9844'],
  grass2: ['#304a1d', '#3e5f24', '#4e742b', '#608a33', '#76a13f'],
  wood: ['#1f3218', '#29411d', '#345123', '#41622a', '#507332'],
  water: ['#1d3a4c', '#25485c', '#2e576c', '#39677c', '#4a7b8e'],
  shore: ['#4f4b43', '#666158', '#7e786d', '#979084', '#aea79a'],
  asph: ['#2b2c30', '#36373c', '#424349', '#4f5056', '#5e5f65'],
  cyc: ['#35312f', '#423d3a', '#504a46', '#5f5853', '#6f6761'],
  side: ['#615f59', '#78766f', '#8f8d85', '#a5a39b', '#b9b7ae'],
  plaza: ['#6b655c', '#837c71', '#9a9386', '#b0a99b', '#c4bdae'],
  gravel: ['#665b49', '#7d705b', '#94866d', '#a99b80', '#bcae92'],
  // walls
  brick: ['#45201a', '#5a2b21', '#71382a', '#874734', '#9b583f'],
  brown: ['#3b2a21', '#4f382c', '#644838', '#795945', '#8d6b53'],
  buff: ['#59503f', '#706552', '#887c66', '#9f927b', '#b4a790'],
  concrete: ['#52524f', '#676764', '#7d7d79', '#93938e', '#a7a7a1'],
  white: ['#72716b', '#8a8982', '#a2a199', '#b9b8af', '#cccbc2'],
  beige: ['#675d4c', '#7f7460', '#978b75', '#ada18a', '#c1b59e'],
  glass: ['#1f2c37', '#283946', '#324857', '#3e5869', '#4c6a7d'],
  metal: ['#474a4d', '#585b5f', '#6b6e72', '#7e8185', '#919498'],
  stone: ['#4a4741', '#5d5953', '#716d66', '#86817a', '#9a958d'],
  // roofs
  tar: ['#29292b', '#343436', '#404042', '#4c4c4e', '#5a5a5c'],
  roofg: ['#4a4843', '#5a5852', '#6b6962', '#7c7a72', '#8d8b82'],
  shingle: ['#25211e', '#312c28', '#3e3732', '#4b433d', '#594f48'],
  shingleb: ['#3a2a21', '#4a372b', '#5b4536', '#6c5442', '#7e644f'],
  win: ['#121a20', '#18232b', '#212f39', '#2b3c48', '#374b59'],
  // landmarks
  sand: ['#5a5244', '#736a59', '#8d836f', '#a69c86', '#bcb29b'],
  sandd: ['#4c4539', '#625a4b', '#79705e', '#908672', '#a59b85'],
  copper: ['#264f43', '#326656', '#407d6a', '#51947e', '#67ab94'],
  copperd: ['#213f37', '#2b5147', '#376457', '#447768', '#548a7a'],
  copperb: ['#241a14', '#30231a', '#3d2d21', '#4b3829', '#5a4533'], // weathered dark brown copper (Chateau)
  copperm: ['#2a3632', '#36463f', '#43564d', '#51675c', '#5f776b'],
  chateau: ['#5b574e', '#736e63', '#8b8679', '#a39e8f', '#b9b4a4'],
  granite: ['#54474a', '#6b5c5e', '#837274', '#9a898a', '#b0a0a0'],
  gglass: ['#33434e', '#425663', '#536a78', '#66808e', '#7c97a5'],
  tyndall: ['#665a45', '#7f725a', '#988a70', '#b0a286', '#c4b89c'],
  steel: ['#1d2826', '#273532', '#32433f', '#3e524d', '#4c625c'],
  bridge: ['#55534c', '#6b6961', '#828077', '#99968c', '#adaa9f'],
};
const R = {};
for (const [k, v] of Object.entries(RAMP_HEX)) R[k] = v.map((h) => u32(hex(h)));
const C = (h) => u32(hex(h));
const WHITE = C('#e2e0d6'), YELLOW = C('#d8b23a'), CLOCK = C('#ece7d6'), CLOCKD = C('#2a2622'), GLINT = C('#9fc0d2');
export const BG = R.grass[2];
// building colours from OSM: CSS names (as mappers use them) and hex
const CSS = { white: '#f2f0ea', black: '#262626', grey: '#808080', gray: '#808080', lightgrey: '#cfcfcf', lightgray: '#cfcfcf', darkgrey: '#9a9a9a', darkgray: '#9a9a9a',
  dimgrey: '#696969', dimgray: '#696969', silver: '#c0c0c0', gainsboro: '#dcdcdc', whitesmoke: '#f0f0f0', beige: '#d6cdb2', brown: '#7a4a2e', red: '#a63c2c',
  darkred: '#7a2a22', maroon: '#6a2a22', tan: '#d2b48c', sienna: '#a0522d', saddlebrown: '#8b4513', rosybrown: '#bc8f8f', burlywood: '#deb887', wheat: '#e8d4ae',
  khaki: '#c8bc8a', darkkhaki: '#b0a868', ivory: '#eeece0', linen: '#eee6da', cream: '#ece2c8', antiquewhite: '#ece0ca', bisque: '#ecd2b2', orange: '#d4863a',
  yellow: '#d6c04a', lightyellow: '#f0ecc6', green: '#4f8a4a', darkgreen: '#2f5a2f', olive: '#7a7a3a', darkolivegreen: '#556b2f', teal: '#2a7a7a', blue: '#3a5aa8',
  navy: '#22305a', steelblue: '#4682b4', lightsteelblue: '#b0c4de', lightblue: '#a8c8dc', skyblue: '#87ceeb', slategray: '#708090', slategrey: '#708090',
  lightslategray: '#778899', darkslategray: '#2f4f4f', darkslategrey: '#2f4f4f', cadetblue: '#5f9ea0', sandybrown: '#e0a060', peru: '#cd853f', chocolate: '#a85a2a',
  firebrick: '#a83030', indianred: '#b85a50', salmon: '#d8806a', snow: '#f6f2f2', moccasin: '#ecd6a8', navajowhite: '#ecd0a0', darkslateblue: '#483d8b' };
function parseColour(v) {
  let s = String(v).trim().toLowerCase().replace(/[\s_-]/g, '');
  if (CSS[s]) s = CSS[s];
  if (/^#[0-9a-f]{3}$/.test(s)) s = '#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3];
  return /^#[0-9a-f]{6}$/.test(s) ? hex(s) : null;
}
const RAMP_PICK = ['brick', 'brown', 'buff', 'concrete', 'white', 'beige', 'glass', 'metal', 'stone', 'tar', 'roofg', 'shingle', 'shingleb', 'sand', 'copper', 'copperb', 'copperm', 'chateau', 'granite', 'gglass', 'tyndall'];

// ground classes in the 0.5 m class raster
const G_LAWN = 0, G_PARK = 1, G_WOOD = 2, G_PLAZA = 3, G_PARKING = 4, G_ROAD = 5, G_ROAD2 = 6, G_ROAD4 = 7,
  G_FOOT = 8, G_CYCLE = 9, G_STEPS = 10, G_PED = 11;

// light from the west-north-west and above (same as Sedona)
const LIGHT = (() => { const v = [-0.62, 0.22, 0.75], l = Math.hypot(...v); return v.map((x) => x / l); })();
const LH = Math.hypot(LIGHT[0], LIGHT[1]);
const SUN_E = LIGHT[0] / LH, SUN_N = LIGHT[1] / LH, SUN_RISE = LIGHT[2] / LH; // per metre towards the sun
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);

function ihash(a, b, c) {
  let h = Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1) ^ Math.imul(c | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

// ---------- materials ----------
// style: 0 plain, 1 punched windows, 2 ribbon windows, 3 glass curtain, 4 gothic, 5 strata,
// 6 mullion glass, 7 house, 8 bridge deck, 9 pier, 10 lock wall, 11 rooftop unit
const MATS = [null];
function mat(wall, top, style, extra = {}) { MATS.push({ wall: R[wall], top: R[top], roof: R[extra.roof || top], style, eave: Infinity, ...extra, roof: R[extra.roof || top] }); return MATS.length - 1; }
const GEN = {
  house: [mat('brick', 'shingle', 7), mat('white', 'shingle', 7), mat('beige', 'shingleb', 7), mat('brown', 'shingle', 7), mat('white', 'shingleb', 7), mat('buff', 'shingle', 7)],
  apt: [mat('brick', 'tar', 1), mat('buff', 'roofg', 1), mat('concrete', 'tar', 1), mat('beige', 'roofg', 1), mat('brown', 'tar', 1)],
  office: [mat('glass', 'roofg', 3), mat('concrete', 'tar', 2), mat('buff', 'roofg', 2), mat('glass', 'tar', 3), mat('beige', 'tar', 2)],
  shop: [mat('buff', 'tar', 2), mat('brick', 'roofg', 2), mat('concrete', 'tar', 2), mat('white', 'roofg', 2)],
  ind: [mat('metal', 'roofg', 0), mat('concrete', 'tar', 0), mat('beige', 'roofg', 0)],
  church: [mat('stone', 'shingle', 4)],
  civic: [mat('buff', 'roofg', 1), mat('brick', 'tar', 1), mat('stone', 'roofg', 1)],
};
const M_UNIT = mat('metal', 'metal', 11);
const M_LOCK = mat('stone', 'stone', 10);

// ---------- world ----------
export function buildWorld(data) {
  let t0 = Date.now(); const TT = (k) => { if (globalThis.OTT_DEBUG) { const t = Date.now(); console.error('  ' + k, t - t0); t0 = t; } };
  const [lat0, lon0] = data.origin;
  const KX = 111320 * Math.cos((lat0 * Math.PI) / 180), KY = 110950;
  const toL = (p) => [(p[1] - lon0) * KX, (p[0] - lat0) * KY];
  const route = data.route, rl = route.map(toL), along = [0];
  for (let i = 1; i < route.length; i++) along.push(along[i - 1] + haversine(route[i - 1], route[i]));
  const total = along[along.length - 1];

  TT('coarse');
  // ---- coarse 2 m grid: water, canal, ponds
  const g = data.grid, gw = g.w, gh = g.h, ge0 = g.e0, gn1 = g.n1, NG = gw * gh;
  const unrle = (rows) => { const m = new Uint8Array(NG); rows.forEach((r, y) => { for (let k = 0; k < r.length; k += 2) m.fill(1, y * gw + r[k], y * gw + r[k] + r[k + 1]); }); return m; };
  const river = unrle(data.water), canal = unrle(data.canal), ponds = unrle(data.ponds);
  const GG = { gw, gh, cs: 2 };
  const cE = (x) => ge0 + (x + 0.5) * 2, cN = (y) => gn1 - (y + 0.5) * 2;
  const gIdx = (e, n) => { const x = Math.floor((e - ge0) / 2), y = Math.floor((gn1 - n) / 2); return x < 0 || y < 0 || x >= gw || y >= gh ? -1 : y * gw + x; };

  // land masses: flood fill the land (river and ponds are water, the canal is not)
  const comp = new Int32Array(NG).fill(-1);
  {
    let id = 0; const st = [];
    for (let s = 0; s < NG; s++) {
      if (comp[s] >= 0 || river[s] || ponds[s]) continue;
      comp[s] = id; st.push(s);
      while (st.length) {
        const c = st.pop(), x = c % gw;
        const nb = [x > 0 ? c - 1 : -1, x < gw - 1 ? c + 1 : -1, c - gw, c + gw];
        for (const q of nb) if (q >= 0 && q < NG && comp[q] < 0 && !river[q] && !ponds[q]) { comp[q] = id; st.push(q); }
      }
      id++;
    }
  }
  const lmRing = (id) => { const b = data.buildings.find((q) => q.id === id); return b ? b.ring.map(toL) : null; };
  const centroid = (r) => { let e = 0, n = 0; for (const p of r) { e += p[0]; n += p[1]; } return [e / r.length, n / r.length]; };
  const compAt = (p) => comp[gIdx(p[0], p[1])];
  const OTT = compAt(centroid(lmRing(data.landmarks['Centre Block']))), GAT = compAt(centroid(lmRing(data.landmarks['Canadian Museum of History'])));

  const dRiver = distanceField(GG, river, 1);
  const water = new Uint8Array(NG);
  for (let c = 0; c < NG; c++) water[c] = river[c] || ponds[c] || canal[c] ? 1 : 0;
  const dIn = distanceField(GG, water, 0), dOut = distanceField(GG, water, 1);
  const WSD = new Float32Array(NG); // signed distance to the shore, > 0 in water
  for (let c = 0; c < NG; c++) WSD[c] = water[c] ? dIn[c] - 1 : -(dOut[c] - 1);

  // canal levels: locks step the water down towards the river
  const canalLv = new Float32Array(NG);
  {
    const dist = new Float32Array(NG).fill(1e9), q = [];
    for (let c = 0; c < NG; c++) if (canal[c]) {
      const x = c % gw;
      for (const o of [-1, 1, -gw, gw]) { const qq = c + o; if (qq >= 0 && qq < NG && Math.abs((qq % gw) - x) <= 1 && river[qq]) { dist[c] = 0; q.push(c); break; } }
    }
    for (let h = 0; h < q.length; h++) {
      const c = q[h], x = c % gw;
      for (const o of [-1, 1, -gw, gw]) { const qq = c + o; if (qq >= 0 && qq < NG && Math.abs((qq % gw) - x) <= 1 && canal[qq] && dist[qq] > dist[c] + 2) { dist[qq] = dist[c] + 2; q.push(qq); } }
    }
    for (let c = 0; c < NG; c++) if (canal[c]) canalLv[c] = dist[c] > 1e8 ? 13 : Math.min(8, Math.floor(dist[c] / 26)) * 1.65;
  }

  TT('ground');
  // ---- stylised ground heights
  const GND = new Float32Array(NG);
  const SH = 1.3;
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
    const c = y * gw + x, e = cE(x), n = cN(y);
    if (river[c]) { GND[c] = 0; continue; }
    const k = comp[c], d = dRiver[c];
    let h;
    if (k === OTT) h = SH + (16 - SH) * smooth(14, 46, d);
    else if (k === GAT) h = SH + (10 - SH) * smooth(2, 30, d);
    else h = SH + (5 - SH) * smooth(1, 12, d);
    h += 0.35 * fbm(e / 60, n / 60, 5, 2) * smooth(4, 20, d);
    if (ponds[c]) h -= 1.2;
    GND[c] = h;
  }
  for (let c = 0; c < NG; c++) if (canal[c]) GND[c] = Math.min(GND[c], canalLv[c]);

  const gAt0 = (G, e, n) => {
    let fx = (e - ge0) / 2 - 0.5, fy = (gn1 - n) / 2 - 0.5;
    fx = clamp(fx, 0, gw - 1.001); fy = clamp(fy, 0, gh - 1.001);
    const x0 = Math.floor(fx), y0 = Math.floor(fy), ax = fx - x0, ay = fy - y0, i = y0 * gw + x0;
    return (G[i] * (1 - ax) + G[i + 1] * ax) * (1 - ay) + (G[i + gw] * (1 - ax) + G[i + gw + 1] * ax) * ay;
  };

  TT('bridges/route');
  // ---- bridges (OSM outlines) and the route profile
  const pip = (r, e, n) => { let ins = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const [xi, yi] = r[i], [xj, yj] = r[j]; if ((yi > n) !== (yj > n) && e < xi + ((n - yi) * (xj - xi)) / (yj - yi)) ins = !ins; } return ins; };
  const bridges = data.bridges.map((b) => ({ name: b.name, ring: b.ring.map(toL) }));
  const onBridge = (e, n) => { for (let i = 0; i < bridges.length; i++) if (pip(bridges[i].ring, e, n)) return i; return -1; };
  // route samples every 0.5 m
  const S_E = [], S_N = [], S_A = [], S_B = [];
  for (let k = 1; k < rl.length; k++) {
    const [ea, na] = rl[k - 1], [eb, nb] = rl[k], seg = along[k] - along[k - 1];
    const m = Math.max(1, Math.ceil(seg / 0.5));
    for (let s = k === 1 ? 0 : 1; s <= m; s++) {
      const e = ea + ((eb - ea) * s) / m, n = na + ((nb - na) * s) / m;
      S_E.push(e); S_N.push(n); S_A.push(along[k - 1] + (seg * s) / m);
      let b = onBridge(e, n);
      if (b < 0) { const c = gIdx(e, n); if (c >= 0 && (river[c] || (comp[c] !== OTT && comp[c] !== GAT))) b = 99; } // islands under the Portage Bridge
      S_B.push(b);
    }
  }
  const NS = S_E.length, RZ = new Float32Array(NS);
  for (let i = 0; i < NS; i++) RZ[i] = S_B[i] < 0 ? gAt0(GND, S_E[i], S_N[i]) : NaN;
  // across a bridge: straight between the ends, with a slight arch and at least 7 m over the water
  for (let i = 0; i < NS;) {
    if (!Number.isNaN(RZ[i])) { i++; continue; }
    let j = i; while (j < NS && Number.isNaN(RZ[j])) j++;
    const za = i > 0 ? RZ[i - 1] : RZ[j % NS], zb = j < NS ? RZ[j] : za, L = S_A[Math.min(j, NS - 1)] - S_A[Math.max(0, i - 1)] || 1;
    for (let k = i; k < j; k++) {
      const t = (S_A[k] - S_A[Math.max(0, i - 1)]) / L;
      const lin = za + (zb - za) * t, lift = Math.max(0, 9 - lin) * smooth(0, 0.25, t) * smooth(1, 0.75, t);
      RZ[k] = lin + lift + 1.2 * Math.sin(Math.PI * t);
    }
    i = j;
  }
  { // smooth (gaussian, about 8 m)
    const sig = 16, tmp = new Float32Array(NS);
    for (let i = 0; i < NS; i++) {
      let s = 0, w = 0;
      for (let k = Math.max(0, i - 3 * sig); k <= Math.min(NS - 1, i + 3 * sig); k += 2) { const ww = Math.exp(-(((k - i) / sig) ** 2) / 2); s += RZ[k] * ww; w += ww; }
      tmp[i] = s / w;
    }
    RZ.set(tmp);
  }
  // flatten the ground under and beside the route (not on bridges, not in the water)
  {
    const best = new Float32Array(NG).fill(1e9), bz = new Float32Array(NG);
    for (let i = 0; i < NS; i += 2) {
      if (S_B[i] >= 0) continue;
      const x0 = Math.floor((S_E[i] - ge0) / 2), y0 = Math.floor((gn1 - S_N[i]) / 2);
      for (let y = y0 - 8; y <= y0 + 8; y++) for (let x = x0 - 8; x <= x0 + 8; x++) {
        if (x < 0 || y < 0 || x >= gw || y >= gh) continue;
        const c = y * gw + x, d = Math.hypot(cE(x) - S_E[i], cN(y) - S_N[i]);
        if (d < best[c]) { best[c] = d; bz[c] = RZ[i]; }
      }
    }
    for (let c = 0; c < NG; c++) {
      if (best[c] > 15 || river[c] || canal[c]) continue;
      const w = 1 - smooth(3.5, 15, best[c]);
      GND[c] += (bz[c] - GND[c]) * w;
    }
  }
  // per-corner lighting of the ground
  const GSH = new Float32Array(NG);
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
    const c = y * gw + x;
    const de = (GND[y * gw + Math.min(gw - 1, x + 1)] - GND[y * gw + Math.max(0, x - 1)]) / 4;
    const dn = (GND[Math.max(0, y - 1) * gw + x] - GND[Math.min(gh - 1, y + 1) * gw + x]) / 4;
    const l = Math.hypot(de, dn, 1), lam = (-de * LIGHT[0] - dn * LIGHT[1] + LIGHT[2]) / l;
    GSH[c] = lam;
  }
  const SLOPE = new Float32Array(NG);
  for (let y = 1; y < gh - 1; y++) for (let x = 1; x < gw - 1; x++) {
    const c = y * gw + x;
    SLOPE[c] = Math.hypot(GND[c + 1] - GND[c - 1], GND[c - gw] - GND[c + gw]) / 4;
  }

  TT('fine');
  // ---- fine 0.5 m grid over the route area
  let re0 = 1e9, re1 = -1e9, rn0 = 1e9, rn1 = -1e9;
  for (const [e, n] of rl) { re0 = Math.min(re0, e); re1 = Math.max(re1, e); rn0 = Math.min(rn0, n); rn1 = Math.max(rn1, n); }
  const FE0 = Math.max(ge0 + 4, Math.floor(re0 - 300)), FE1 = Math.min(ge0 + gw * 2 - 4, Math.ceil(re1 + 340));
  const FN0 = Math.max(gn1 - gh * 2 + 4, Math.floor(rn0 - 420)), FN1 = Math.min(gn1 - 4, Math.ceil(rn1 + 300));
  const BW = Math.ceil((FE1 - FE0) / CS / 32), BH = Math.ceil((FN1 - FN0) / CS / 32), FW = BW * 32, FH = BH * 32, NB = BW * BH;
  const CLS = new Uint8Array(FW * FH), RD = new Uint8Array(FW * FH).fill(255);
  const fx = (e) => Math.floor((e - FE0) / CS), fy = (n) => Math.floor((FN1 - n) / CS);
  const fcE = (x) => FE0 + (x + 0.5) * CS, fcN = (y) => FN1 - (y + 0.5) * CS;

  // scanline fill at cell centres; cb(x, y, idx)
  const fill = (ring, cb) => {
    let n0 = 1e9, n1 = -1e9;
    for (const p of ring) { n0 = Math.min(n0, p[1]); n1 = Math.max(n1, p[1]); }
    const y0 = Math.max(0, fy(n1)), y1 = Math.min(FH - 1, fy(n0)), xs = [];
    for (let y = y0; y <= y1; y++) {
      const n = fcN(y); xs.length = 0;
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [ei, ni] = ring[i], [ej, nj] = ring[j];
        if ((ni > n) !== (nj > n)) xs.push(ei + ((n - ni) * (ej - ei)) / (nj - ni));
      }
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const a = Math.max(0, Math.ceil((xs[k] - FE0) / CS - 0.5)), b = Math.min(FW - 1, Math.floor((xs[k + 1] - FE0) / CS - 0.5));
        for (let x = a; x <= b; x++) cb(x, y, y * FW + x);
      }
    }
  };
  const segD = (e, n, ax, ay, bx, by) => { const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy; let t = L ? ((e - ax) * dx + (n - ay) * dy) / L : 0; t = t < 0 ? 0 : t > 1 ? 1 : t; return Math.hypot(e - ax - dx * t, n - ay - dy * t); };
  const thick = (pts, half, cls, keepRoads) => {
    for (let k = 1; k < pts.length; k++) {
      const [ax, ay] = pts[k - 1], [bx, by] = pts[k], dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy) || 1e-6;
      const y0 = Math.max(0, fy(Math.max(ay, by) + half)), y1 = Math.min(FH - 1, fy(Math.min(ay, by) - half));
      for (let y = y0; y <= y1; y++) {
        // row of the capsule around the segment: end discs plus the band between them
        const n = fcN(y); let lo = 1e9, hi = -1e9;
        for (const [cx, cy] of [[ax, ay], [bx, by]]) { const q = half * half - (n - cy) ** 2; if (q >= 0) { const r = Math.sqrt(q); lo = Math.min(lo, cx - r); hi = Math.max(hi, cx + r); } }
        // |(e - ax) dy - (n - ay) dx| <= half len and 0 <= (e - ax) dx + (n - ay) dy <= len^2
        let a = -1e9, b = 1e9;
        const lim = (c0, c1, l0, l1) => { // l0 <= c1 * e + c0 <= l1
          if (Math.abs(c1) < 1e-9) { if (c0 < l0 || c0 > l1) { a = 1e9; b = -1e9; } return; }
          let u = (l0 - c0) / c1, v = (l1 - c0) / c1; if (u > v) [u, v] = [v, u]; a = Math.max(a, u); b = Math.min(b, v);
        };
        lim(-ax * dy - (n - ay) * dx, dy, -half * len, half * len);
        lim(-ax * dx + (n - ay) * dy, dx, 0, len * len);
        if (a <= b) { lo = Math.min(lo, a); hi = Math.max(hi, b); }
        if (lo > hi) continue;
        const xa = Math.max(0, Math.ceil((lo - FE0) / CS - 0.5)), xb = Math.min(FW - 1, Math.floor((hi - FE0) / CS - 0.5));
        for (let x = xa; x <= xb; x++) {
        const d = segD(fcE(x), n, ax, ay, bx, by);
        if (d > half) continue;
        const i = y * FW + x, old = CLS[i];
        if (keepRoads && old >= G_ROAD && old <= G_ROAD4) continue;
        const dq = Math.min(254, Math.round(d * 10));
        if (old === cls) { if (dq < RD[i]) RD[i] = dq; } else { CLS[i] = cls; RD[i] = dq; }
        }
      }
    }
  };
  const rings = (list) => list.map((r) => r.map(toL));
  for (const r of rings(data.parks)) fill(r, (x, y, i) => { CLS[i] = G_PARK; });
  for (const r of rings(data.woods)) fill(r, (x, y, i) => { CLS[i] = G_WOOD; });
  for (const r of rings(data.plazas)) fill(r, (x, y, i) => { CLS[i] = G_PLAZA; });
  for (const r of rings(data.parking)) fill(r, (x, y, i) => { CLS[i] = G_PARKING; });
  for (const r of data.roads) thick(r.pts.map(toL), r.w / 2, r.w >= 13 ? G_ROAD4 : r.w >= 9.5 ? G_ROAD2 : G_ROAD, false);
  const PK = { footway: G_FOOT, cycleway: G_CYCLE, path: G_CYCLE, steps: G_STEPS, pedestrian: G_PED };
  for (const p of data.paths) thick(p.pts.map(toL), Math.max(1, p.w / 2), PK[p.k] ?? G_FOOT, true);

  TT('structs');
  // ---- structures: sparse 16 m blocks of 0.5 m columns
  const STOP = new Array(NB).fill(null), SBOT = new Array(NB).fill(null), SMAT = new Array(NB).fill(null);
  const sSet = (x, y, top, m, bot) => {
    if (x < 0 || y < 0 || x >= FW || y >= FH) return;
    const b = (y >> 5) * BW + (x >> 5), li = ((y & 31) << 5) | (x & 31);
    if (!STOP[b]) { STOP[b] = new Int16Array(1024).fill(EMPTY); SMAT[b] = new Uint16Array(1024); }
    STOP[b][li] = Math.round(top * 10); SMAT[b][li] = m;
    if (bot !== undefined) { if (!SBOT[b]) SBOT[b] = new Int16Array(1024).fill(EMPTY); SBOT[b][li] = Math.round(bot * 10); }
    else if (SBOT[b]) SBOT[b][li] = EMPTY;
  };
  const sTop = (x, y) => {
    if (x < 0 || y < 0 || x >= FW || y >= FH) return -1e9;
    const b = (y >> 5) * BW + (x >> 5), a = STOP[b]; if (!a) return -1e9;
    const v = a[((y & 31) << 5) | (x & 31)]; return v === EMPTY ? -1e9 : v * 0.1;
  };
  const baseOf = (ring) => { let m = 1e9; for (const p of ring) m = Math.min(m, gAt0(GND, p[0], p[1])); fill(ring, (x, y) => { m = Math.min(m, gAt0(GND, fcE(x), fcN(y))); }); return m; };
  const area = (r) => { let s = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += r[j][0] * r[i][1] - r[i][0] * r[j][1]; return Math.abs(s) / 2; };
  // distance (m) from each cell inside a ring to its outline, by a chamfer transform over the ring's box
  const EDC = new Map();
  const ED = (ring) => {
    let f = EDC.get(ring); if (f) return f;
    let e0 = 1e9, e1 = -1e9, n0 = 1e9, n1 = -1e9;
    for (const [e, n] of ring) { e0 = Math.min(e0, e); e1 = Math.max(e1, e); n0 = Math.min(n0, n); n1 = Math.max(n1, n); }
    const x0 = fx(e0) - 2, y0 = fy(n1) - 2, w = fx(e1) - x0 + 3, h = fy(n0) - y0 + 3, m = new Uint8Array(w * h);
    fill(ring, (x, y) => { const xx = x - x0, yy = y - y0; if (xx >= 0 && yy >= 0 && xx < w && yy < h) m[yy * w + xx] = 1; });
    const d = distanceField({ gw: w, gh: h, cs: CS }, m, 0);
    f = (x, y) => { const xx = x - x0, yy = y - y0; return xx < 0 || yy < 0 || xx >= w || yy >= h ? 0 : Math.max(0, d[yy * w + xx] - CS / 2); };
    EDC.set(ring, f);
    return f;
  };
  const edgeDist = (ring, e, n) => { let d = 1e9; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) d = Math.min(d, segD(e, n, ring[j][0], ring[j][1], ring[i][0], ring[i][1])); return d; };

  const LMI = {}; // landmark info for shading (clock faces) and auto-zoom
  const lmMat = (wall, top, style, eave, extra = {}) => mat(wall, top, style, { eave, ...extra });
  // ---- buildings: OSM footprints with their Simple 3D Buildings tags (height, min_height, roof shape,
  // roof height and direction, building and roof colour and material). An outline that has parts is drawn
  // by its parts. Landmarks keep OSM's geometry and get their own wall styles and a few details OSM lacks.
  const fillP = (rs, cb) => { // scanline fill of a ring with holes (even-odd)
    let n0 = 1e9, n1 = -1e9;
    for (const p of rs[0]) { n0 = Math.min(n0, p[1]); n1 = Math.max(n1, p[1]); }
    const y0 = Math.max(0, fy(n1)), y1 = Math.min(FH - 1, fy(n0)), xs = [];
    for (let y = y0; y <= y1; y++) {
      const n = fcN(y); xs.length = 0;
      for (const ring of rs) for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [ei, ni] = ring[i], [ej, nj] = ring[j];
        if ((ni > n) !== (nj > n)) xs.push(ei + ((n - ni) * (ej - ei)) / (nj - ni));
      }
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const a = Math.max(0, Math.ceil((xs[k] - FE0) / CS - 0.5)), b = Math.min(FW - 1, Math.floor((xs[k + 1] - FE0) / CS - 0.5));
        for (let x = a; x <= b; x++) cb(x, y, y * FW + x);
      }
    }
  };
  const EDP = (rs) => { // inside distance for a ring with holes, cached on the outer ring
    let f = EDC.get(rs[0]); if (f) return f;
    let e0 = 1e9, e1 = -1e9, n0 = 1e9, n1 = -1e9;
    for (const [e, n] of rs[0]) { e0 = Math.min(e0, e); e1 = Math.max(e1, e); n0 = Math.min(n0, n); n1 = Math.max(n1, n); }
    const x0 = fx(e0) - 2, y0 = fy(n1) - 2, w = fx(e1) - x0 + 3, h = fy(n0) - y0 + 3, m = new Uint8Array(w * h);
    fillP(rs, (x, y) => { const xx = x - x0, yy = y - y0; if (xx >= 0 && yy >= 0 && xx < w && yy < h) m[yy * w + xx] = 1; });
    const d = distanceField({ gw: w, gh: h, cs: CS }, m, 0);
    f = (x, y) => { const xx = x - x0, yy = y - y0; return xx < 0 || yy < 0 || xx >= w || yy >= h ? 0 : Math.max(0, d[yy * w + xx] - CS / 2); };
    EDC.set(rs[0], f);
    return f;
  };
  // colours: OSM names or hex -> the nearest palette ramp, or a new ramp in the same tonal range
  const rampFor = (v) => {
    const rgb = parseColour(v); if (!rgb) return null;
    const t = rgb.map((c) => c * 0.86);
    let best = null, bd = 34;
    for (const k of RAMP_PICK) { const r = RAMP_HEX[k][4], c = hex(r), d = Math.hypot(c[0] - t[0], c[1] - t[1], c[2] - t[2]); if (d < bd) { bd = d; best = k; } }
    if (best) return best;
    const key = 'c' + t.map((c) => (Math.round(c / 12) * 12).toString(16).padStart(2, '0')).join('');
    if (!R[key]) R[key] = [0.48, 0.6, 0.73, 0.86, 1].map((f) => u32(t.map((c) => clamp(Math.round((Math.round(c / 12) * 12) * f), 0, 255))));
    return key;
  };
  const MAT_WALL = { brick: 'brick', stone: 'stone', limestone: 'sand', sandstone: 'sand', granite: 'granite', glass: 'glass', concrete: 'concrete', metal: 'metal', steel: 'metal', wood: 'brown', plaster: 'white', stucco: 'beige', marble: 'white', cement_block: 'concrete' };
  const MAT_ROOF = { copper: 'copper', metal: 'metal', tar_paper: 'tar', asphalt: 'tar', concrete: 'roofg', gravel: 'roofg', glass: 'gglass', slate: 'shingle', roof_tiles: 'brick', tile: 'brick', asphalt_shingle: 'shingle', wood: 'shingleb', grass: 'grass2', stone: 'stone' };
  const MC = new Map();
  const matK = (wall, top, roof, style, extra) => {
    const k = `${wall}|${top}|${roof}|${style}` + (extra ? '|' + MATS.length : '');
    let m = MC.get(k); if (m === undefined) { m = mat(wall, top, style, { roof, ...(extra || {}) }); if (!extra) MC.set(k, m); }
    return m;
  };
  const SLOPED = new Set(['gabled', 'hipped', 'pyramidal', 'skillion', 'dome', 'onion', 'round', 'gambrel', 'mansard', 'saltbox', 'quadruple_saltbox', 'half-hipped', 'side_hipped', 'cone', 'crosspitched', 'double_saltbox', 'side_half-hipped']);
  const DIRS = { N: 0, NNE: 22.5, NE: 45, ENE: 67.5, E: 90, ESE: 112.5, SE: 135, SSE: 157.5, S: 180, SSW: 202.5, SW: 225, WSW: 247.5, W: 270, WNW: 292.5, NW: 315, NNW: 337.5 };

  const objs = data.buildings.map((b) => ({ ...b, R: b.ring.map(toL), H: (b.holes || []).map((h) => h.map(toL)) }));
  const byId = new Map(objs.map((o) => [o.id, o]));
  const lmIdOf = {}; for (const [name, id] of Object.entries(data.landmarks)) lmIdOf[id] = name;
  // which landmark (if any) an object belongs to: itself, its parent, or the landmark outline holding it
  const lmRingsL = Object.entries(data.landmarks).map(([name, id]) => [name, byId.get(id)]).filter((q) => q[1]);
  const landmarkOf = (o) => {
    if (lmIdOf[o.id]) return lmIdOf[o.id];
    if (o.parent && lmIdOf[o.parent]) return lmIdOf[o.parent];
    const c = centroid(o.R);
    let best = null, ba = 1e18;
    for (const [name, L] of lmRingsL) if (pip(L.R, c[0], c[1])) { const a = area(L.R); if (a < ba) { ba = a; best = name; } }
    return best;
  };
  const museumGrounds = data.museumGrounds.map(toL);
  const LM = {}; // landmark name -> { ring, c, base }
  for (const [name, L] of lmRingsL) LM[name] = { ring: L.R, c: centroid(L.R) };
  const baseCache = new Map();
  const baseFor = (o) => {
    const top = o.parent && byId.get(o.parent) ? byId.get(o.parent) : o;
    let b = baseCache.get(top.id); if (b === undefined) { b = baseOf(top.R); baseCache.set(top.id, b); }
    return b;
  };
  const museumRings = [];
  const isMuseum = (o, c) => { const lm = landmarkOf(o); return lm === 'Canadian Museum of History'; };

  // the long axis of a footprint, from the edge whose direction gives the smallest bounding box
  const frameOf = (ring) => {
    let best = null;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const dx = ring[i][0] - ring[j][0], dy = ring[i][1] - ring[j][1], l = Math.hypot(dx, dy); if (l < 0.5) continue;
      const ux = dx / l, uy = dy / l; let a0 = 1e9, a1 = -1e9, b0 = 1e9, b1 = -1e9;
      for (const [e, n] of ring) { const a = e * ux + n * uy, b = -e * uy + n * ux; a0 = Math.min(a0, a); a1 = Math.max(a1, a); b0 = Math.min(b0, b); b1 = Math.max(b1, b); }
      const A = (a1 - a0) * (b1 - b0);
      if (!best || A < best.A) best = a1 - a0 >= b1 - b0 ? { A, ux, uy, a0, a1, b0, b1 } : { A, ux: -uy, uy: ux, a0: b0, a1: b1, b0: -a1, b1: -a0 };
    }
    return best;
  };

  // per landmark: wall ramp, roof ramp, wall style
  const LMSTYLE = {
    'Centre Block': ['sand', 'copper', 4], 'West Block': ['sand', 'copper', 4], 'East Block': ['sand', 'copper', 4],
    'Library of Parliament': ['sand', 'copperd', 4], 'Peace Tower': ['sand', 'copper', 12],
    'Chateau Laurier': ['chateau', 'copperb', 1], 'National Gallery of Canada': ['granite', 'roofg', 0],
    'Supreme Court of Canada': ['white', 'copper', 1], 'Canadian Museum of History': ['tyndall', 'copperm', 5], 'Justice Building': ['sand', 'copper', 4], 'Confederation Building': ['sand', 'copper', 4],
  };
  let clockMat = null;
  if (LM['Peace Tower']) {
    const L = LM['Peace Tower'], vs = L.ring, base = baseFor(byId.get(data.landmarks['Peace Tower']));
    let half = 0; fill(L.ring, (x, y) => { half = Math.max(half, ED(L.ring)(x, y)); });
    let ang = 0, best = 0;
    for (let i = 0, j = vs.length - 1; i < vs.length; j = i++) { const l = Math.hypot(vs[i][0] - vs[j][0], vs[i][1] - vs[j][1]); if (l > best) { best = l; ang = Math.atan2(vs[i][1] - vs[j][1], vs[i][0] - vs[j][0]); } }
    clockMat = matK('sand', 'copper', 'copper', 12, { clock: [L.c[0], L.c[1], base + 56.5, 2.4, Math.cos(ang), Math.sin(ang), half], base });
    LMI.peace = { e: L.c[0], n: L.c[1], top: base + 92.2, base };
  }
  const chateauGreen = []; // the hipped pavilion next to the south-west turret has a green (patinated) roof

  const SEAV = new Array(NB).fill(null);
  const sEave = (x, y, z) => {
    const b = (y >> 5) * BW + (x >> 5), li = ((y & 31) << 5) | (x & 31);
    if (z === Infinity) { if (SEAV[b]) SEAV[b][li] = EMPTY; return; }
    if (!SEAV[b]) SEAV[b] = new Int16Array(1024).fill(EMPTY);
    SEAV[b][li] = Math.round(z * 10);
  };
  const sBot = (x, y) => {
    const b = (y >> 5) * BW + (x >> 5), a = SBOT[b]; if (!a) return -1e9;
    const v = a[((y & 31) << 5) | (x & 31)]; return v === EMPTY ? -1e9 : v * 0.1;
  };
  // put one column: keep the highest top (and its material and eave); the bottom is the lowest of the parts
  const put = (x, y, top, m, bot, eave) => {
    if (x < 0 || y < 0 || x >= FW || y >= FH) return;
    const old = sTop(x, y), floating = bot !== undefined;
    if (old <= -1e8) { sSet(x, y, top, m, floating ? bot : undefined); sEave(x, y, eave); return; }
    const ob = sBot(x, y); // -1e9: on the ground
    const nb = !floating || ob <= -1e8 ? undefined : Math.min(ob, bot);
    if (top > old) { sSet(x, y, top, m, nb); sEave(x, y, eave); }
    else {
      const b = (y >> 5) * BW + (x >> 5), li = ((y & 31) << 5) | (x & 31);
      if (nb === undefined) { if (SBOT[b]) SBOT[b][li] = EMPTY; } else SBOT[b][li] = Math.round(nb * 10);
    }
  };

  const GENK = {
    house: [['brick', 'shingle', 7], ['white', 'shingle', 7], ['beige', 'shingleb', 7], ['brown', 'shingle', 7], ['white', 'shingleb', 7], ['buff', 'shingle', 7]],
    apt: [['brick', 'tar', 1], ['buff', 'roofg', 1], ['concrete', 'tar', 1], ['beige', 'roofg', 1], ['brown', 'tar', 1]],
    office: [['glass', 'roofg', 3], ['concrete', 'tar', 2], ['buff', 'roofg', 2], ['glass', 'tar', 3], ['beige', 'tar', 2]],
    shop: [['buff', 'tar', 2], ['brick', 'roofg', 2], ['concrete', 'tar', 2], ['white', 'roofg', 2]],
    ind: [['metal', 'roofg', 0], ['concrete', 'tar', 0], ['beige', 'roofg', 0]],
    church: [['stone', 'shingle', 4]],
    civic: [['buff', 'roofg', 1], ['brick', 'tar', 1], ['stone', 'roofg', 1]],
  };
  const genFor = (k, A, h) => {
    if (['house', 'detached', 'semidetached_house', 'terrace', 'garage', 'garages', 'shed', 'hut', 'cabin'].includes(k) || (k === 'residential' && A < 260)) return 'house';
    if (['apartments', 'residential', 'hotel', 'dormitory'].includes(k)) return 'apt';
    if (['office', 'commercial', 'bank', 'government'].includes(k) || ((k === 'yes' || k === 'part') && (A > 1500 || h > 20))) return 'office';
    if (['retail', 'supermarket', 'kiosk'].includes(k)) return 'shop';
    if (['industrial', 'warehouse', 'service', 'construction', 'parking', 'boathouse', 'transportation'].includes(k)) return 'ind';
    if (['church', 'cathedral', 'chapel'].includes(k)) return 'church';
    if (['school', 'public', 'civic', 'university', 'hospital', 'embassy', 'museum'].includes(k)) return 'civic';
    return A < 220 ? 'house' : 'shop';
  };

    // the main building uses OSM's copper vaults and dome; the curatorial wing keeps the stepped strata of the photos
  const museumIds = new Set();
  for (const o of objs) if (!o.part && o.id !== data.landmarks['Canadian Museum of History']) {
    const c = centroid(o.R); if (pip(museumGrounds, c[0], c[1]) && area(o.R) > 1500) { museumIds.add(o.id); museumRings.push(o.R); }
  }
  const draw = [];
  for (const o of objs) {
    if (o.kind === 'roof' || o.kind === 'bridge' || o.kind === 'ruins' || o.kind === 'carport' || o.hasParts) continue;
    // the Great Hall: OSM's facets stop at 21 m; the photos show a crown about twice that, drawn below
    if (o.parent === data.landmarks['National Gallery of Canada'] && o.rs === 'skillion' && (o.h || 0) <= 22 && Math.hypot(centroid(o.R)[0] - 635, centroid(o.R)[1] - 367) < 21) continue;
    if (museumIds.has(o.id) || (o.parent && museumIds.has(o.parent))) continue;
    const A = area(o.R); if (A < 6) continue;
    const c = centroid(o.R);
    if (onBridge(c[0], c[1]) >= 0) continue;
    draw.push(o);
  }
  // by height so taller parts win
  draw.sort((a, b) => (a.h || 0) - (b.h || 0));
  for (const o of draw) {
    const par = o.parent ? byId.get(o.parent) : null, lm = landmarkOf(o);
    const A = area(o.R), rs = [o.R, ...o.H];
    const base = baseFor(o);
    let h = o.h ?? (par && par.h) ?? 8;
    const mh = o.mh || 0;
    if (h <= mh + 0.3) continue;
    const rsh = (o.rs || (par && !o.part ? par.rs : null) || 'flat');
    const sloped = SLOPED.has(rsh);
    // colours and style
    const g = GENK[genFor(o.part ? (par ? par.kind : 'part') : o.kind, par ? area(par.R) : A, h)];
    const pick = g[Math.floor(ihash((par ? par.id : o.id) % 100003, 7, 1) * g.length)];
    const bc = o.bc || (par && par.bc), rc = o.rc || (par && par.rc), bm = o.bm || (par && par.bm), rm = o.rm || (par && par.rm);
    let wall = (bc && rampFor(bc)) || (bm && MAT_WALL[bm]) || pick[0];
    let roof = (rc && rampFor(rc)) || (rm && MAT_ROOF[rm]) || (sloped ? (pick[2] === 7 ? pick[1] : 'roofg') : pick[1]);
    let style = bm === 'glass' ? 3 : pick[2];
    if (style === 7 && h > 12) style = 1;
    if (lm && LMSTYLE[lm]) {
      const [lw, lr, ls] = LMSTYLE[lm];
      if (!(bm === 'glass' || o.bm === 'glass')) wall = lw;
      if (!rc || lm === 'Chateau Laurier' || lm.endsWith('Block') || lm === 'Library of Parliament' || lm === 'Peace Tower') roof = lr;
      style = ls;
    }
    if (lm === 'West Block' && o.rs === 'dome') { wall = 'gglass'; roof = 'gglass'; style = 6; } // the glass roof over the courtyard
    if (lm === 'Library of Parliament' && sloped) roof = 'copperb';
    if (lm === 'Canadian Museum of History') { if (o.bm === 'glass' || o.bc === '#4682b4') { wall = 'gglass'; roof = 'copperm'; style = 6; } else roof = (o.rs === 'round' || o.rs === 'dome') ? 'copper' : 'copperm'; }
    const nm = o.name || (par && par.name) || '';
    if (/^Place du Portage/.test(nm)) { wall = 'white'; roof = 'roofg'; style = 2; } // light concrete bands and ribbon windows
    if (lm === 'National Gallery of Canada') {
      if (o.bm === 'glass' || o.rc === '#4682b4') { wall = 'gglass'; roof = 'gglass'; style = 6; }
      else { wall = 'granite'; roof = 'roofg'; style = 0; }
    }
    // the square hipped pavilions are four 45 m skillions facing the building's axes (41, 131, 221, 311 degrees)
    if (lm === 'Chateau Laurier' && rsh === 'skillion' && o.h === 45 && o.rh === 14 && Math.abs(((parseFloat(o.rd) - 41) % 90 + 90 + 45) % 90 - 45) < 4) chateauGreen.push(o);
    let m = lm === 'Peace Tower' && clockMat && style === 12 ? clockMat : matK(wall, sloped ? roof : roof, roof, style);
    o._m = m; o._wall = wall; o._roof = roof; o._style = style;
    // roof geometry
    const ed = EDP(rs);
    let dmax = 0.5; fillP(rs, (x, y) => { dmax = Math.max(dmax, ed(x, y)); });
    const F = frameOf(o.R);
    const halfW = F ? (F.b1 - F.b0) / 2 : dmax, len = F ? F.a1 - F.a0 : 2 * dmax;
    let rh = o.rh;
    if (sloped && rh == null) {
      rh = rsh === 'pyramidal' || rsh === 'cone' ? Math.min(dmax * 1.2, 12) : rsh === 'dome' || rsh === 'onion' ? dmax
        : rsh === 'skillion' ? Math.min(halfW * 0.4, 4) : rsh === 'mansard' || rsh === 'gambrel' ? Math.min(3.2, h * 0.3)
        : Math.min(halfW * 0.75, 7);
      rh = Math.min(rh, (h - mh) * 0.6);
    }
    if (!sloped) rh = 0;
    rh = Math.min(rh, h - mh - 0.3);
    const wallTop = base + h - rh;
    let topFn;
    let gableEnds = false;
    if (!sloped) topFn = () => base + h;
    else if (rsh === 'skillion') {
      let ux, uy;
      const dv = o.rd != null ? (DIRS[String(o.rd).toUpperCase()] ?? parseFloat(o.rd)) : NaN;
      if (Number.isFinite(dv)) { ux = Math.sin((dv * Math.PI) / 180); uy = Math.cos((dv * Math.PI) / 180); }
      else if (F) { ux = -F.uy; uy = F.ux; } else { ux = 0; uy = 1; }
      let s0 = 1e9, s1 = -1e9; for (const [e, n] of o.R) { const s = e * ux + n * uy; s0 = Math.min(s0, s); s1 = Math.max(s1, s); }
      const span = Math.max(0.5, s1 - s0);
      topFn = (e, n) => base + h - rh * clamp(((e * ux + n * uy) - s0) / span, 0, 1);
    } else if (['gabled', 'round', 'gambrel', 'saltbox', 'double_saltbox', 'crosspitched'].includes(rsh) && F) {
      let ux = F.ux, uy = F.uy, b0 = F.b0, b1 = F.b1;
      if (o.ro === 'across') { ux = -F.uy; uy = F.ux; b0 = F.a0; b1 = F.a1; } // ridge across the long side
      const bc0 = (b0 + b1) / 2, hw = Math.max(0.5, (b1 - b0) / 2);
      gableEnds = true;
      topFn = (e, n) => {
        const f = clamp(Math.abs((-e * uy + n * ux) - bc0) / hw, 0, 1);
        if (rsh === 'round') return wallTop + rh * Math.sqrt(1 - f * f);
        if (rsh === 'gambrel') return wallTop + rh * (f < 0.5 ? 1 - f * 0.6 : 0.7 - (f - 0.5) * 1.4);
        return wallTop + rh * (1 - f);
      };
    } else if (rsh === 'dome' || rsh === 'onion') {
      topFn = (e, n, d) => { const f = 1 - clamp(d / dmax, 0, 1); return wallTop + rh * (rsh === 'onion' ? Math.min(1, Math.sqrt(1 - f * f) * 1.15) * (1 - 0.15 * f) : Math.sqrt(1 - f * f)); };
    } else if (rsh === 'mansard') {
      const run = Math.max(0.8, Math.min(dmax * 0.45, rh / 2.4));
      topFn = (e, n, d) => wallTop + rh * clamp(d / run, 0, 1);
    } else { // hipped, pyramidal, cone, quadruple_saltbox, half-hipped...: rise with the distance from the outline
      const run = rsh === 'pyramidal' || rsh === 'cone' ? dmax : Math.max(0.8, Math.min(dmax, halfW));
      topFn = (e, n, d) => wallTop + rh * clamp(d / run, 0, 1);
    }
    const bot = mh > 0.2 ? base + mh : undefined;
    fillP(rs, (x, y) => {
      const e = fcE(x), n = fcN(y), d = ed(x, y);
      const top = topFn(e, n, d);
      const eave = !sloped ? Infinity : gableEnds && d < 0.75 ? Infinity : wallTop;
      put(x, y, top, m, bot, eave);
    });
    o._base = base; o._wallTop = wallTop; o._top = base + h; o._rsh = rsh; o._lm = lm;
    // rooftop units on big flat roofs of plain buildings
    if (!sloped && !o.part && !o.hasParts && !lm && A > 500 && h > 6) {
      const rnd = mulberry(o.id % 1000003), top = base + h;
      const nU = Math.min(6, Math.floor(A / 500));
      let e0 = 1e9, e1 = -1e9, n0 = 1e9, n1 = -1e9;
      for (const [e, n] of o.R) { e0 = Math.min(e0, e); e1 = Math.max(e1, e); n0 = Math.min(n0, n); n1 = Math.max(n1, n); }
      for (let u = 0; u < nU * 3 && u < 30; u++) {
        const ue = e0 + rnd() * (e1 - e0), un = n0 + rnd() * (n1 - n0), sz = 1.5 + rnd() * 2.5;
        if (!pip(o.R, ue, un) || edgeDist(o.R, ue, un) < sz + 1.5) continue;
        const hU = top + 1.2 + rnd() * 1.4;
        for (let yy = fy(un + sz / 2); yy <= fy(un - sz / 2); yy++) for (let xx = fx(ue - sz / 2); xx <= fx(ue + sz / 2); xx++) put(xx, yy, hU, M_UNIT, undefined, Infinity);
      }
    }
  }

  TT('landmarks');
  const corners = (ring, minLen = 4) => { // convex corners with long enough edges
    const out = [], n = ring.length; let s = 0;
    for (let i = 0, j = n - 1; i < n; j = i++) s += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
    const ccw = s > 0;
    for (let i = 0; i < n; i++) {
      const a = ring[(i + n - 1) % n], b = ring[i], c = ring[(i + 1) % n];
      const cr = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
      if ((cr > 0) === ccw && Math.hypot(b[0] - a[0], b[1] - a[1]) > minLen && Math.hypot(c[0] - b[0], c[1] - b[1]) > minLen) out.push(b);
    }
    return out;
  };
  const LMI_BASE = (name) => { const o = byId.get(data.landmarks[name]); return o ? baseFor(o) : 0; };
  if (LM['Library of Parliament']) {
    const L = LM['Library of Parliament'], base = LMI_BASE('Library of Parliament');
    const drum = objs.filter((o) => o.parent === data.landmarks['Library of Parliament'] && o.rs === 'pyramidal').sort((a, b) => area(b.R) - area(a.R));
    const dR = drum[1] ? Math.sqrt(area(drum[1].R) / Math.PI) : 15, ce = drum[1] ? centroid(drum[1].R)[0] : L.c[0], cn = drum[1] ? centroid(drum[1].R)[1] : L.c[1];
    const mB = matK('sand', 'copperb', 'copperb', 4);
    for (let k = 0; k < 16; k++) { // flying buttresses: a pier with a pinnacle, leaning on the drum
      const a = ((k + 0.5) / 16) * Math.PI * 2, e = ce + Math.cos(a) * (dR + 1.2), n = cn + Math.sin(a) * (dR + 1.2);
      for (let y = fy(n + 1.4); y <= fy(n - 1.4); y++) for (let x = fx(e - 1.4); x <= fx(e + 1.4); x++) {
        const dd = Math.hypot(fcE(x) - e, fcN(y) - n); if (dd > 1.3) continue;
        put(x, y, base + 26 + 4 * (1 - dd / 1.3), mB, undefined, base + 25);
      }
    }
    const top = drum[0] ? base + drum[0].h : base + 58; // spire on the lantern
    for (let y = fy(cn + 1); y <= fy(cn - 1); y++) for (let x = fx(ce - 1); x <= fx(ce + 1); x++) {
      const dd = Math.hypot(fcE(x) - ce, fcN(y) - cn); if (dd < 0.9) put(x, y, top + 5 * (1 - dd / 0.9), mB, undefined, -Infinity);
    }
    LMI.library = { e: ce, n: cn, R: dR, base };
  }

  // Chateau Laurier: OSM gives the steep roofs (each slope a skillion part), pavilions and turrets.
  // Added here: the green roof of the south-west pavilion, chimneys on the ridges, gabled dormers.
  if (LM['Chateau Laurier']) {
    const L = LM['Chateau Laurier'];
    LMI.chateau = { e: L.c[0], n: L.c[1] };
    // the green pavilion: the 45 m hip next to the 58 m south-west turret
    const turret = objs.filter((o) => landmarkOf(o) === 'Chateau Laurier' && o.rs === 'pyramidal').sort((a, b) => (b.h || 0) - (a.h || 0))[0];
    if (turret) {
      const tc = centroid(turret.R);
      // group the 45 m hips into pavilions by proximity, take the one whose centre is nearest the turret but not around it
      const groups = [];
      for (const o of chateauGreen) {
        const c = centroid(o.R); let g = groups.find((q) => Math.hypot(q.e - c[0], q.n - c[1]) < 15);
        if (!g) { g = { e: c[0], n: c[1], k: 0, list: [] }; groups.push(g); }
        g.list.push(o); g.k++; g.e += (c[0] - g.e) / g.k; g.n += (c[1] - g.n) / g.k;
      }
      const cand = groups.filter((g) => g.list.length >= 3).map((g) => ({ g, d: Math.hypot(g.e - tc[0], g.n - tc[1]) })).sort((a, b) => a.d - b.d)[0];
      if (cand) {
        const mG = matK('chateau', 'copperd', 'copperd', 1);
        for (const o of cand.g.list) fillP([o.R, ...o.H], (x, y) => {
          const b = (y >> 5) * BW + (x >> 5), li = ((y & 31) << 5) | (x & 31);
          if (SMAT[b] && SMAT[b][li] === o._m) SMAT[b][li] = mG;
        });
        LMI.chateauGreen = { e: cand.g.e, n: cand.g.n };
      }
    }
    // chimneys on the flat ridge strips of the wings, dormers with steep gables on the lower roof slopes
    const mCh = matK('chateau', 'chateau', 'chateau', 0), mDorm = matK('chateau', 'copperb', 'copperb', 1);
    for (const o of objs) {
      if (landmarkOf(o) !== 'Chateau Laurier' || o._top == null) continue;
      if (o.part && !o.rs && o.h >= 38 && o.h <= 40) { // ridge strip: a chimney every ~14 m
        const F = frameOf(o.R); if (!F) continue;
        const bc0 = (F.b0 + F.b1) / 2;
        for (let a = F.a0 + 5; a < F.a1 - 4; a += 13.5) {
          const ce = a * F.ux - bc0 * F.uy, cn = a * F.uy + bc0 * F.ux;
          for (let y = fy(cn + 1.1); y <= fy(cn - 1.1); y++) for (let x = fx(ce - 1.1); x <= fx(ce + 1.1); x++) {
            const de = fcE(x) - ce, dn = fcN(y) - cn, u = de * F.ux + dn * F.uy, v = -de * F.uy + dn * F.ux;
            if (Math.abs(u) < 1.6 && Math.abs(v) < 0.9) put(x, y, o._top + 4.2, mCh, undefined, Infinity);
          }
        }
      }
      if (o.part && o.rs === 'skillion' && o.h === 39 && o.rh === 12) { // dormers along the eave side of the wing slopes
        const dv = parseFloat(o.rd); if (!Number.isFinite(dv)) continue;
        const ux = Math.sin((dv * Math.PI) / 180), uy = Math.cos((dv * Math.PI) / 180), px = -uy, py = ux; // ux,uy: downslope
        let s1 = -1e9, a0 = 1e9, a1 = -1e9;
        for (const [e, n] of o.R) { s1 = Math.max(s1, e * ux + n * uy); const a = e * px + n * py; a0 = Math.min(a0, a); a1 = Math.max(a1, a); }
        const sD = s1 - 2.4;
        for (let a = a0 + 3; a < a1 - 2; a += 5.2) {
          const ce = a * px + sD * ux, cn = a * py + sD * uy;
          for (let y = fy(cn + 2.2); y <= fy(cn - 2.2); y++) for (let x = fx(ce - 2.2); x <= fx(ce + 2.2); x++) {
            const de = fcE(x) - ce, dn = fcN(y) - cn, u = de * px + dn * py, v = de * ux + dn * uy;
            if (Math.abs(u) > 1.15 || Math.abs(v) > 1.7) continue;
            const ridge = o._wallTop + 4.6 - Math.abs(u) * 2.2; // steep little gable
            if (ridge > sTop(x, y)) put(x, y, ridge, mDorm, undefined, Math.abs(v) > 1.35 ? Infinity : o._wallTop + 2.2);
          }
        }
      }
    }
  }
  if (LM['National Gallery of Canada']) {
    const base = LMI_BASE('National Gallery of Canada'), mGlass = matK('gglass', 'gglass', 'gglass', 6);
    // Great Hall: a faceted glass crown in steps, with small pinnacles round each step
    const ce = 635, cn = 367, r = 18, wallH = 21, apex = 43; // centre and size of OSM's facet cluster
    const peaks = [[0, 0, apex + 2, 1.9]]; // [de, dn, height, slope]; diamond facets
    for (let k = 0; k < 4; k++) { const a = (k / 4) * Math.PI * 2 + Math.PI / 4; peaks.push([Math.cos(a) * 10.5, Math.sin(a) * 10.5, apex - 11, 2.3]); }
    for (let k = 0; k < 4; k++) { const a = (k / 4) * Math.PI * 2; peaks.push([Math.cos(a) * 12, Math.sin(a) * 12, apex - 16, 2.5]); }
    for (let y = fy(cn + r); y <= fy(cn - r); y++) for (let x = fx(ce - r); x <= fx(ce + r); x++) {
      const de = fcE(x) - ce, dn = fcN(y) - cn, a = Math.atan2(dn, de), rr = Math.hypot(de, dn) / (r * (0.93 + 0.07 * Math.cos(8 * a)));
      if (rr > 1) continue;
      let top = base + wallH;
      for (const [pe, pn, ph, sl] of peaks) { const u = de - pe, v = dn - pn; top = Math.max(top, base + ph - sl * (Math.abs(u + v) + Math.abs(u - v)) * 0.7); }
      put(x, y, top, mGlass, undefined, base + wallH + 0.5); // facets above the walls shade as roof

    }
    LMI.gallery = { e: ce, n: cn, base };
  }
  // Canadian Museum of History: curved Tyndall stone strata under copper caps
  function museumWing(ring) {
    const base = baseOf(ring), m = lmMat('tyndall', 'copperm', 5, Infinity, { base });
    let dmax = 0; fill(ring, (x, y) => { dmax = Math.max(dmax, ED(ring)(x, y)); });
    fill(ring, (x, y) => {
      const e = fcE(x), n = fcN(y), d = ED(ring)(x, y) + 1.6 * fbm(e / 40, n / 40, 3, 2);
      const steps = Math.floor(Math.max(0, d) / 2.7);
      let top = base + 4 + Math.min(steps, 9) * 2.5 + (steps >= 9 ? Math.min(2, (d - 24.3) * 0.12) : 0);
      sSet(x, y, top, m);
    });
  }
  for (const r of museumRings) museumWing(r);
  if (LM['Canadian Museum of History']) { LMI.museum = { e: LM['Canadian Museum of History'].c[0], n: LM['Canadian Museum of History'].c[1] }; }

  TT('bridges');
  // ---- bridges: decks, railings and piers
  const routeZAt = (e, n, bIdx) => { // deck height from the nearest route sample on that bridge
    let best = 1e18, z = 8;
    for (let i = 0; i < NS; i += 4) { if (S_B[i] !== bIdx) continue; const d = (S_E[i] - e) ** 2 + (S_N[i] - n) ** 2; if (d < best) { best = d; z = RZ[i]; } }
    return z;
  };
  const lines = []; // 3D segments: e1 n1 z1 e2 n2 z2 colour width
  const M_ALEX = mat('steel', 'asph', 8), M_PORT = mat('bridge', 'asph', 8), M_PIER = mat('shore', 'asph', 9);
  bridges.forEach((b, bi) => {
    const alex = /Alexandra/.test(b.name), ring = b.ring;
    // long axis from the farthest pair of points
    let A0 = ring[0], B0 = ring[1], dm = 0;
    for (const p of ring) for (const q of ring) { const d = (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2; if (d > dm) { dm = d; A0 = p; B0 = q; } }
    const end = (P, Q) => { // average of the outline points near one end
      const L0 = Math.sqrt(dm), vx = (Q[0] - P[0]) / L0, vy = (Q[1] - P[1]) / L0; let se = 0, sn = 0, k = 0;
      for (const p of ring) if ((p[0] - P[0]) * vx + (p[1] - P[1]) * vy < 0.08 * L0) { se += p[0]; sn += p[1]; k++; }
      return [se / k, sn / k];
    };
    const A = end(A0, B0), B = end(B0, A0);
    const L = Math.hypot(B[0] - A[0], B[1] - A[1]), ux = (B[0] - A[0]) / L, uy = (B[1] - A[1]) / L;
    let wmin = 1e9, wmax = -1e9; for (const p of ring) { const v = -(p[0] - A[0]) * uy + (p[1] - A[1]) * ux; wmin = Math.min(wmin, v); wmax = Math.max(wmax, v); }
    // deck z along the axis, sampled from the route
    const NZ = Math.ceil(L / 4) + 1, dz = new Float32Array(NZ);
    for (let k = 0; k < NZ; k++) { const t = (k * 4) / L, e = A[0] + (B[0] - A[0]) * t, n = A[1] + (B[1] - A[1]) * t, mid = (wmin + wmax) / 2; dz[k] = routeZAt(e - uy * mid, n + ux * mid, bi); }
    const deckAt = (s) => { const f = clamp(s / 4, 0, NZ - 1.001), k = Math.floor(f); return dz[k] + (dz[k + 1] - dz[k]) * (f - k); };
    const thickD = alex ? 1.6 : 2.0, M = alex ? M_ALEX : M_PORT;
    const piers = alex ? [0.06, 0.2, 0.34, 0.66, 0.8, 0.94] : [0.12, 0.31, 0.5, 0.69, 0.88];
    fill(ring, (x, y) => {
      const e = fcE(x), n = fcN(y), s = (e - A[0]) * ux + (n - A[1]) * uy, w = -(e - A[0]) * uy + (n - A[1]) * ux;
      const z = deckAt(s), t = s / L, edge = Math.min(w - wmin, wmax - w);
      const ground = gAt0(GND, e, n);
      if (z - ground < 1.5) return; // on land
      let pier = false;
      for (const p of piers) if (Math.abs(t - p) * L < (alex ? 3.5 : 2.5)) pier = true;
      if (pier) sSet(x, y, z, M_PIER);
      else if (edge < 0.55) sSet(x, y, z + 1.1, M, z - thickD);
      else sSet(x, y, z, M, z - thickD);
    });
    b.A = A; b.B = B; b.L = L; b.ux = ux; b.uy = uy; b.wmin = wmin; b.wmax = wmax; b.deckAt = deckAt;
    if (alex) {
      // steel cantilever truss on both sides: high over the two river piers, low at the ends
      const topAt = (t) => 6 + 13 * Math.max(0, 1 - Math.abs(t - 0.34) / 0.15) + 13 * Math.max(0, 1 - Math.abs(t - 0.66) / 0.15) + (t > 0.45 && t < 0.55 ? 1.5 : 0);
      const P = (t, w, dzz) => { const s = t * L; return [A[0] + ux * s - uy * w, A[1] + uy * s + ux * w, deckAt(s) + dzz]; };
      const t0 = 0.035, t1 = 0.965, NP = Math.round((t1 - t0) * L / 9);
      for (const side of [0, 1]) {
        const w = side ? wmax - 0.8 : wmin + 0.8, colA = side ? 1 : 0;
        for (let k = 0; k < NP; k++) {
          const ta = t0 + ((t1 - t0) * k) / NP, tb = t0 + ((t1 - t0) * (k + 1)) / NP;
          const ba = P(ta, w, -0.4), bb = P(tb, w, -0.4), ua = P(ta, w, topAt(ta)), ub = P(tb, w, topAt(tb));
          lines.push([...ba, ...bb, colA, 2], [...ua, ...ub, colA, 2], [...ba, ...ua, colA, 1]);
          lines.push(k % 2 ? [...ba, ...ub, colA, 1] : [...ua, ...bb, colA, 1]);
          if (side) { // top bracing between the two trusses
            const ua0 = P(ta, wmin + 0.8, topAt(ta));
            lines.push([...ua0, ...ua, 2, 1]);
          }
        }
        const ba = P(t1, w, -0.4), ua = P(t1, w, topAt(t1));
        lines.push([...ba, ...ua, colA, 1]);
      }
    } else {
      // railings and lamp posts are sprites; the Portage has a plain girder deck
    }
  });

  TT('locks');
  // canal lock walls: a stone kerb where the canal meets land
  {
    for (let y = 0; y < FH; y += 1) {
      const n = fcN(y);
      for (let x = 0; x < FW; x += 1) {
        const e = fcE(x), c = gIdx(e, n);
        if (c < 0 || !canal[c]) continue;
        const sd = gAt0(WSD, e, n);
        if (sd > 0.6 || sd < -0.4) continue;
        const gz = gAt0(GND, e, n);
        sSet(x, y, Math.max(gz, canalLv[c] + 1) + 0.6, M_LOCK);
      }
    }
  }

  TT('bmax');
  // ---- block maxima for the ray march
  const BMAX = new Float32Array(NB), BGMAX = new Float32Array(NB);
  for (let by = 0; by < BH; by++) for (let bx = 0; bx < BW; bx++) {
    const b = by * BW + bx;
    let m = -1e9;
    const e0 = FE0 + bx * 16 - 2, e1 = e0 + 20, n1 = FN1 - by * 16 + 2, n0 = n1 - 20;
    for (let n = n0; n <= n1; n += 2) for (let e = e0; e <= e1; e += 2) m = Math.max(m, gAt0(GND, e, n));
    BGMAX[b] = m + 0.3;
    const a = STOP[b];
    if (a) for (let i = 0; i < 1024; i++) if (a[i] !== EMPTY) m = Math.max(m, a[i] * 0.1);
    BMAX[b] = m + 0.3;
  }
  // 64 m super-blocks for the sun rays
  const QW = Math.ceil(BW / 4), QH = Math.ceil(BH / 4), QMAX = new Float32Array(QW * QH).fill(-1e9);
  for (let by = 0; by < BH; by++) for (let bx = 0; bx < BW; bx++) { const q = (by >> 2) * QW + (bx >> 2); QMAX[q] = Math.max(QMAX[q], BMAX[by * BW + bx]); }
  let ZTOP = 0; for (let b = 0; b < NB; b++) ZTOP = Math.max(ZTOP, BMAX[b]);

  const W = {
    FE0, FN1, FW, FH, BW, BH, CLS, RD, STOP, SBOT, SMAT, SEAV, BMAX, BGMAX, QW, QMAX, ZTOP: ZTOP + 1,
    GND, GSH, SLOPE, WSD, gw, gh, ge0, gn1, total, LMI, lines, toL,
  };
  W.gAt = (G, e, n) => gAt0(G, e, n);

  TT('samples');
  // ---- trail samples (global px), with a flag where buildings or the hill hide the trail
  const sx = new Float32Array(NS), sy = new Float32Array(NS), sa = Float32Array.from(S_A), so = new Uint8Array(NS);
  for (let i = 0; i < NS; i++) {
    sx[i] = S_E[i] * PX; sy[i] = -S_N[i] * PY - RZ[i] * K;
    so[i] = occluded(W, S_E[i], S_N[i], RZ[i] + 0.9) ? 1 : 0;
  }
  // ignore single short flickers
  for (let i = 0; i < NS; i++) if (so[i]) { let j = i; while (j < NS && so[j]) j++; if (j - i < 6) so.fill(0, i, j); i = j; }
  W.samples = { x: sx, y: sy, a: sa, o: so };
  W.route = { e: S_E, n: S_N, z: RZ };

  TT('sprites');
  // ---- sprites
  const SPR = []; // [X, Ybase, depth, kind, variant]
  const free = (e, n) => { // not on a structure, road, path or water
    const x = fx(e), y = fy(n); if (x < 0 || y < 0 || x >= FW || y >= FH) return false;
    if (sTop(x, y) > -1e8) return false;
    const c = CLS[y * FW + x]; if (c >= G_PLAZA) return false;
    return gAt0(WSD, e, n) < -1.2;
  };
  const addS = (e, n, z, kind, v) => SPR.push([e * PX, -n * PY - z * K, -n * K + z * PY, kind, v]);
  // route corridor mask (2 m) to keep trees off the trail
  const RM = new Uint8Array(NG);
  for (let i = 0; i < NS; i += 2) { const c = gIdx(S_E[i], S_N[i]); if (c >= 0) { RM[c] = 1; } }
  const RMd = distanceField(GG, RM, 1);
  const treeOK = (e, n) => free(e, n) && gAt0(RMd, e, n) > 3.2;
  const tv = (e, n, k) => Math.floor(ihash(Math.round(e * 10), Math.round(n * 10), k) * 1000);
  for (const t of data.trees) { const [e, n] = toL(t); if (treeOK(e, n)) addS(e, n, gAt0(GND, e, n), ihash(Math.round(e), Math.round(n), 3) < 0.18 ? 1 : 0, tv(e, n, 1)); }
  { // scatter: woods dense, parks and lawns sparse
    const rnd = mulberry(77);
    for (let y = 0; y < FH; y += 8) for (let x = 0; x < FW; x += 8) {
      const e = fcE(x) + (rnd() - 0.5) * 4, n = fcN(y) + (rnd() - 0.5) * 4, xx = fx(e), yy = fy(n);
      if (xx < 0 || yy < 0 || xx >= FW || yy >= FH) continue;
      const c = CLS[yy * FW + xx], r = rnd();
      const p = c === G_WOOD ? 0.75 : c === G_PARK ? 0.07 : c === G_LAWN ? 0.035 : 0;
      if (r < p && treeOK(e, n)) addS(e, n, gAt0(GND, e, n), c === G_WOOD && rnd() < 0.3 ? 1 : rnd() < 0.1 ? 2 : 0, tv(e, n, 2));
    }
  }
  { // cars: parked in lots, a few on the roads
    const rnd = mulberry(91);
    for (let y = 2; y < FH; y += 6) for (let x = 2; x < FW; x += 9) {
      const i = y * FW + x, c = CLS[i], e = fcE(x), n = fcN(y);
      if (sTop(x, y) > -1e8) continue;
      if (c === G_PARKING && rnd() < 0.3) addS(e, n, gAt0(GND, e, n), 3, tv(e, n, 4));
      else if ((c === G_ROAD2 || c === G_ROAD4) && RD[i] > 12 && RD[i] < 30 && rnd() < 0.05 && gAt0(RMd, e, n) > 3) addS(e, n, gAt0(GND, e, n), 3, tv(e, n, 5));
    }
  }
  { // boats on the river
    const spots = [[150, 180, 0], [-330, -60, 1], [820, 330, 0], [-70, 250, 2], [1000, 150, 1]];
    for (const [e, n, v] of spots) if (gAt0(WSD, e, n) > 8) addS(e, n, 0, 4, v);
  }
  // Maman, the bronze spider, on the gallery plaza
  { const [e, n] = toL(data.maman); addS(e, n, gAt0(GND, e, n), 5, 0); LMI.maman = { e, n }; }
  // Canadian flag on the Peace Tower, start flag
  if (LMI.peace) addS(LMI.peace.e, LMI.peace.n - 0.01, LMI.peace.top - 0.2, 6, 0);
  { const e = S_E[0] + 2.5, n = S_N[0] - 2.2; addS(e, n, gAt0(GND, e, n), 7, 0); }
  // lamp posts along the bridge decks
  for (const b of bridges) {
    for (let s = 8; s < b.L - 4; s += 24) for (const w of [b.wmin + 0.9, b.wmax - 0.9]) {
      const e = b.A[0] + b.ux * s - b.uy * w, n = b.A[1] + b.uy * s + b.ux * w, z = b.deckAt(s);
      if (z - gAt0(GND, e, n) > 2) addS(e, n, z, 8, 0);
    }
  }
  // spatial buckets (256 px)
  const SB = new Map();
  SPR.forEach((s, k) => { const key = Math.floor(s[0] / 256) + ',' + Math.floor(s[1] / 256); let a = SB.get(key); if (!a) SB.set(key, (a = [])); a.push(k); });
  W.SPR = SPR; W.SB = SB;
  // line buckets
  const LB = new Map();
  lines.forEach((l, k) => {
    const X1 = l[0] * PX, Y1 = -l[1] * PY - l[2] * K, X2 = l[3] * PX, Y2 = -l[4] * PY - l[5] * K;
    for (let bx = Math.floor(Math.min(X1, X2) / 256); bx <= Math.floor(Math.max(X1, X2) / 256); bx++) for (let by = Math.floor(Math.min(Y1, Y2) / 256); by <= Math.floor(Math.max(Y1, Y2) / 256); by++) {
      const key = bx + ',' + by; let a = LB.get(key); if (!a) LB.set(key, (a = [])); a.push(k);
    }
  });
  W.LB = LB;
  TT('end');
  return W;
}

// is anything solid between the point and the camera?
function occluded(W, e, n, z) {
  for (let s = 0.5; ; s += 0.5) {
    const zz = z + s * DROP, nn = n - s;
    if (zz > W.ZTOP) return false;
    if (solidAt(W, e, nn, zz)) return true;
  }
}
function solidAt(W, e, n, z) {
  const x = Math.floor((e - W.FE0) / CS), y = Math.floor((W.FN1 - n) / CS);
  if (x >= 0 && y >= 0 && x < W.FW && y < W.FH) {
    const b = (y >> 5) * W.BW + (x >> 5), a = W.STOP[b];
    if (a) {
      const li = ((y & 31) << 5) | (x & 31), v = a[li];
      if (v !== EMPTY && z <= v * 0.1) { const bb = W.SBOT[b]; if (!bb || bb[li] === EMPTY || z >= bb[li] * 0.1) return true; }
    }
  }
  return z < W.gAt(W.GND, e, n);
}

// ---------- sprites ----------
// kinds: 0 deciduous tree, 1 conifer, 2 small tree, 3 car, 4 boat, 5 Maman, 6 Canadian flag, 7 start flag, 8 lamp post
const PAL = {
  leaf: ['#16290f', '#213a15', '#2d4d1b', '#3c6322', '#4f7a2c'],
  leafB: ['#1a2f12', '#27431a', '#345822', '#46702b', '#5c8836'],
  leafC: ['#1d2c10', '#2b3f16', '#3a531d', '#4c6a25', '#62822f'],
  pine: ['#0f2018', '#172e21', '#213d2b', '#2c4e36', '#3a6044'],
  trunk: ['#241a14', '#33261d', '#4a382b', '#5f4a3b', '#77604f'],
  bronze: ['#1b1513', '#2a211d', '#3b2f29', '#4e3f37', '#655247'],
};
const PALU = {}; for (const [k, v] of Object.entries(PAL)) PALU[k] = v.map((h) => u32(hex(h)));
function canvas(w, h) { return { w, h, ax: w >> 1, ay: h - 1, d: new Uint32Array(w * h) }; }
function blobTree(rnd, w, hc, trunk, pal, shape) {
  const S = canvas(w, hc + trunk), cl = [];
  const cx0 = w / 2, cy0 = hc * 0.52;
  cl.push([cx0, cy0, w * 0.36]);
  const n = 6 + Math.floor(rnd() * 5);
  for (let k = 0; k < n; k++) {
    const t = shape === 'cone' ? rnd() : 0.5;
    const cy = shape === 'cone' ? hc * (0.12 + 0.8 * t) : cy0 + (rnd() - 0.5) * hc * 0.5;
    const spread = shape === 'cone' ? w * 0.18 * (0.3 + t) : w * 0.26;
    const r = shape === 'cone' ? w * (0.1 + 0.2 * t) : w * (0.16 + rnd() * 0.13);
    cl.push([cx0 + (rnd() - 0.5) * 2 * spread, cy, r]);
  }
  if (shape === 'cone') cl[0] = [cx0, hc * 0.66, w * 0.3];
  const mask = new Int8Array(w * hc).fill(-1);
  for (let y = 0; y < hc; y++) for (let x = 0; x < w; x++) {
    let best = 9, bi = -1;
    for (let k = 0; k < cl.length; k++) { const [cx, cy, r] = cl[k], d = Math.hypot(x + 0.5 - cx, (y + 0.5 - cy) * 1.05) / r; if (d < best) { best = d; bi = k; } }
    if (best >= 1 || (best > 0.82 && rnd() < 0.35)) continue;
    const [cx, cy, r] = cl[bi], nx = (x + 0.5 - cx) / r, ny = (y + 0.5 - cy) / r, nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny));
    const gl = (-0.55 * nx - 0.6 * ny + 0.55 * nz) - (y / hc) * 0.35;
    let lv = Math.round(gl * 3 + 1.7); const q = rnd();
    if (q < 0.16) lv -= 1; else if (q < 0.26) lv += 1;
    mask[y * w + x] = clamp(lv, 1, 4);
  }
  for (let y = 0; y < hc; y++) for (let x = 0; x < w; x++) {
    const v = mask[y * w + x]; if (v < 0) continue;
    const out = (xx, yy) => xx < 0 || yy < 0 || xx >= w || yy >= hc || mask[yy * w + xx] < 0;
    S.d[y * w + x] = pal[out(x + 1, y) || out(x, y + 1) ? 0 : v];
  }
  const tx = Math.floor(cx0 - 0.5);
  for (let y = Math.floor(hc * 0.75); y < hc + trunk; y++) {
    if (S.d[y * w + tx] && y < hc - 1) continue;
    S.d[y * w + tx] = PALU.trunk[y >= hc ? 2 : 1];
    if (w > 20) S.d[y * w + tx + 1] = PALU.trunk[1];
  }
  return S;
}
function fromRows(rows, colors, ax, ay) {
  const w = Math.max(...rows.map((r) => r.length)), S = canvas(w, rows.length);
  rows.forEach((r, y) => [...r].forEach((ch, x) => { if (ch !== '.' && colors[ch]) S.d[y * w + x] = colors[ch]; }));
  if (ax !== undefined) S.ax = ax; if (ay !== undefined) S.ay = ay;
  return S;
}
function car(k, ns) {
  const cols = ['#b8352b', '#e4e4e0', '#2d63b8', '#d8b83c', '#2e2e30', '#7a8692', '#4c7a3a', '#9a9a98'];
  const body = C(cols[k % cols.length]), shade = u32(hex(cols[k % cols.length]).map((v) => Math.round(v * 0.68)));
  const cc = { G: C('#33505f'), B: body, S: shade, K: C('#16161a'), L: C('#e8e2c8') };
  if (ns) return fromRows(['.GGGG.', 'BGGGGB', 'BBBBBB', 'BBBBBB', 'BGGGGB', 'SSSSSS', 'KS..SK'], cc);
  return fromRows(['....GGGGGG......', '..GGGGGGGGGG....', 'BBBBBBBBBBBBBBB.', 'LBBBBBBBBBBBBBBS', 'SSSSSSSSSSSSSSSS', '.KKK.......KKK..'], cc);
}
function boat(v) {
  const cc = { W: C('#eeeeea'), w: C('#b9bab6'), B: C('#2a4f7a'), G: C('#2c3d48'), R: C('#a83228'), s: C('#d6d2c4'), K: C('#1c1c1c') };
  if (v === 2) return fromRows(['.......RRRRRRRRR........', '......WGGWGGWGGWW.......', '..WWWWWWWWWWWWWWWWWWWW..', 'WWWWWWWWWWWWWWWWWWWWWWWW', '.BBBBBBBBBBBBBBBBBBBBBB.', '..wwwwwwwwwwwwwwwwwwww..'], cc);
  if (v === 1) return fromRows(['......s.....', '.....ss.....', '....sss.....', '...ssss.....', '..sssss.....', '......K.....', 'WWWWWWWWWWWW', '.wwwwwwwww..'], cc);
  return fromRows(['....GGG.....', '...WWWWW....', 'WWWWWWWWWWW.', '.wwwwwwwwww.', '..ww....ww..'], cc);
}
function maman() {
  // about 10 m wide and 9 m tall: the body hangs high on eight long legs that arch up and out
  const w = 53, h = 30, S = canvas(w, h), P = PALU.bronze;
  const curve = (x0, y0, x1, y1, x2, y2, c, th) => {
    for (let s = 0; s <= 60; s++) {
      const t = s / 60, a = (1 - t) * (1 - t), b = 2 * t * (1 - t), d = t * t;
      const x = Math.round(a * x0 + b * x1 + d * x2), y = Math.round(a * y0 + b * y1 + d * y2);
      for (let o = 0; o < th; o++) { const xx = x + o; if (xx >= 0 && y >= 0 && xx < w && y < h) S.d[y * w + xx] = c; }
    }
  };
  const bx = 26.5, by = 9;
  const legs = [[5, 3, 12], [9, 0, 17], [12, 1, 22], [14, 5, 25]];
  for (const sd of [-1, 1]) legs.forEach(([kx, ky, fx], i) => {
    const c = i % 2 ? P[1] : P[3], c2 = i % 2 ? P[0] : P[2];
    const kX = bx + sd * kx, kY = ky, fX = bx + sd * fx;
    curve(bx + sd * 2, by, bx + sd * (kx * 0.5), ky - 1, kX, kY, c, 2);
    curve(kX, kY, kX + sd * (fx - kx) * 0.9, kY + 4, fX, h - 1, c2, 1);
  });
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const ab = ((x + 0.5 - bx) / 5.2) ** 2 + ((y + 0.5 - (by - 0.5)) / 3.4) ** 2;
    const th = ((x + 0.5 - bx) / 2.8) ** 2 + ((y + 0.5 - (by + 2.6)) / 1.7) ** 2;
    if (ab < 1) S.d[y * w + x] = P[ab > 0.72 ? 1 : x < bx && y < by ? 4 : 3];
    else if (th < 1) S.d[y * w + x] = P[2];
    const sac = ((x + 0.5 - bx) / 2.1) ** 2 + ((y + 0.5 - (by + 5.4)) / 1.7) ** 2;
    if (sac < 1) S.d[y * w + x] = (x + y) % 2 ? C('#d8d0bc') : C('#a39a88');
  }
  S.ax = 26; S.ay = h - 1;
  return S;
}
function canFlag() {
  const cc = { P: C('#5a5650'), R: C('#d42b2b'), W: C('#f2f0ea') };
  return fromRows(['PRRWWWWRR', 'PRRWRWWRR', 'PRRRRRWRR', 'PRRWRWWRR', 'PRRWWWWRR', 'P........', 'P........', 'P........', 'P........', 'P........', 'P........', 'P........', 'P........', 'P........'], cc, 0);
}
function startFlag() {
  const cc = { P: C('#5a4a3e'), K: C('#202020'), W: C('#f4f4f4') };
  return fromRows(['PKWKWKW', 'PWKWKWK', 'PKWKWKW', 'P......', 'P......', 'P......', 'P......', 'P......', 'P......'], cc, 0);
}
function lamp() { const cc = { L: C('#f0ead0'), P: C('#3a3c3e') }; return fromRows(['PL', 'P.', 'P.', 'P.', 'P.', 'P.', 'P.', 'P.'], cc, 0); }
export const SPRITE_VARIANTS = [12, 6, 6, 16, 3, 1, 1, 1, 1];
export function makeSprites(seed = 4242) {
  const rnd = mulberry(seed);
  const K0 = [], K1 = [], K2 = [], K3 = [], K4 = [];
  for (let v = 0; v < 12; v++) { const w = 20 + Math.floor(rnd() * 16); K0.push(blobTree(rnd, w, Math.round(w * (0.92 + rnd() * 0.22)), 5 + Math.floor(rnd() * 3), [PALU.leaf, PALU.leafB, PALU.leafC][v % 3], 'round')); }
  for (let v = 0; v < 6; v++) { const w = 13 + Math.floor(rnd() * 8); K1.push(blobTree(rnd, w, Math.round(w * (1.7 + rnd() * 0.4)), 3, PALU.pine, 'cone')); }
  for (let v = 0; v < 6; v++) { const w = 11 + Math.floor(rnd() * 6); K2.push(blobTree(rnd, w, Math.round(w * 0.95), 4, [PALU.leafB, PALU.leafC][v % 2], 'round')); }
  for (let v = 0; v < 16; v++) K3.push(car(v >> 1, v & 1));
  for (let v = 0; v < 3; v++) K4.push(boat(v));
  return [K0, K1, K2, K3, K4, [maman()], [canFlag()], [startFlag()], [lamp()]];
}

// ---------- renderer ----------
// Renders NX x NY samples spaced sp world px apart from (X0, Y0); colour and depth per sample.
function shade01(lam, sh) { return clamp((0.38 + 0.72 * Math.max(0, lam) * (sh ? 0.32 : 1)) * 4 - 0.55, 0, 4); }
function wallLevel(lam, sh) { return clamp(1.55 + 1.55 * lam - (sh && lam > 0 ? 1.1 * lam : 0), 0, 4); }

function sunBlocked(W, e, n, z) {
  const { FE0, FN1, FW, FH, BW, STOP, SBOT, BMAX, BGMAX, QW, QMAX, ZTOP } = W;
  for (let s = 0.45; s < 140; s += 0.5) {
    const ee = e + SUN_E * s, nn = n + SUN_N * s, zz = z + SUN_RISE * s;
    if (zz > ZTOP) return false;
    const x = Math.floor((ee - FE0) / CS), y = Math.floor((FN1 - nn) / CS);
    if (x < 0 || y < 0 || x >= FW || y >= FH) return false;
    if (zz > QMAX[(y >> 7) * QW + (x >> 7)]) { s += 7; continue; }
    const b = (y >> 5) * BW + (x >> 5);
    if (zz > BMAX[b]) { s += 1.5; continue; }
    const a = STOP[b];
    if (a) {
      const li = ((y & 31) << 5) | (x & 31), v = a[li];
      if (v !== EMPTY && zz <= v * 0.1) { const bb = SBOT[b]; if (!bb || bb[li] === EMPTY || zz >= bb[li] * 0.1) return true; }
    }
    if (zz < BGMAX[b] && zz < W.gAt(W.GND, ee, nn)) return true;
  }
  return false;
}

export function renderRegion(W, SP, X0, Y0, sp, NX, NY, col, dep) {
  const { FE0, FN1, FW, FH, BW, STOP, SBOT, SMAT, BMAX, BGMAX, ZTOP, GND } = W;
  const gAt = W.gAt;
  const kind = new Uint8Array(NX * NY);
  for (let sy = 0; sy < NY; sy++) {
    const Y = Y0 + (sy + 0.5) * sp;
    for (let sx = 0; sx < NX; sx++) {
      const X = X0 + (sx + 0.5) * sp, e = X / PX, idx = sy * NX + sx;
      const x = Math.floor((e - FE0) / CS);
      const bay = BAYER[(sy & 3) * 4 + (sx & 3)];
      if (x < 0 || x >= FW) { col[idx] = BG; dep[idx] = -1e9; continue; }
      const nStart = (-Y - ZTOP * K) / PY;
      let y = Math.floor((FN1 - nStart) / CS);
      if (y >= FH) y = FH - 1;
      const bx = x >> 5, xl = x & 31;
      let hit = 0, hn = 0, hz = 0, hm = 0, gS = NaN, edge = y === FH - 1;
      while (y >= 0) {
        const by = y >> 5, b = by * BW + bx;
        const nBlk = FN1 - by * 32 * CS;
        if (-(Y + nBlk * PY) / K > BMAX[b]) { y = by * 32 - 1; gS = NaN; edge = false; continue; }
        const nS = FN1 - (y + 1) * CS, nN = nS + CS;
        const n0 = nS > nStart ? nS : nStart;
        const zi = -(Y + n0 * PY) / K, zo = -(Y + nN * PY) / K;
        if (edge) { // the ray enters the mapped area through its south edge: below the surface there, nothing to show
          edge = false;
          if (n0 === nS && (zi < gAt(GND, e, nS) || zi <= topAt(W, x, y))) break;
        }
        let sn = 1e9, sz = 0, skind = 0;
        const a = STOP[b];
        if (a) {
          const li = ((y & 31) << 5) | xl, v = a[li];
          if (v !== EMPTY) {
            const top = v * 0.1, bb = SBOT[b], bot = bb && bb[li] !== EMPTY ? bb[li] * 0.1 : -1e9;
            if (zi <= top && zi >= bot) { sn = n0; sz = zi; skind = 2; }
            else if (zi > top && zo <= top) { sn = (-Y - top * K) / PY; sz = top; skind = 1; }
            if (skind) hm = SMAT[b][li];
          }
        }
        if (zo <= BGMAX[b]) {
          if (gS !== gS) gS = gAt(GND, e, n0);
          const gN = gAt(GND, e, nN);
          if (zo <= gN) {
            let t = (zi - gS) / ((zi - gS) - (zo - gN)); t = t < 0 ? 0 : t > 1 ? 1 : t;
            const gn = n0 + (nN - n0) * t;
            if (gn < sn) { hit = 3; hn = gn; hz = zi + (zo - zi) * t; break; }
          }
          gS = gN;
        } else gS = NaN;
        if (skind) { hit = skind; hn = sn; hz = sz; break; }
        y--;
      }
      if (!hit) { col[idx] = BG; dep[idx] = -1e9; continue; }
      dep[idx] = -hn * K + hz * PY;
      kind[idx] = hit;
      col[idx] = hit === 3 ? groundColor(W, e, hn, hz, bay, sx, sy) : structColor(W, e, hn, hz, hit, hm, x, y, bay);
    }
  }
  drawLines(W, X0, Y0, sp, NX, NY, col, dep);
  drawSprites(W, SP, X0, Y0, sp, NX, NY, col, dep, kind);
}

function groundColor(W, e, n, z, bay, sx, sy) {
  const { WSD, GSH, CLS, RD, FE0, FN1, FW, FH } = W;
  const sd = W.gAt(WSD, e, n);
  const lam = W.gAt(GSH, e, n);
  const sh = sunBlocked(W, e, n, z + 0.25);
  if (sd > 0) { // water
    let lv = 2.1 - Math.min(1.1, sd / 25) + (sh ? -0.8 : 0.25);
    const rip = vnoise(e * 0.09, n * 0.45, 3) + 0.5 * vnoise(e * 0.3, n * 1.3, 4);
    if (rip > 1.12) lv += 1; else if (rip < 0.42) lv -= 0.7;
    if (sd < 0.9) lv += 1.2;
    if (!sh && sd > 3 && hash2(Math.floor(e * 0.9), Math.floor(n * 4.4), 5) > 0.998 && vnoise(e * 0.05, n * 0.05, 6) > 0.5) return GLINT;
    return R.water[clamp(Math.floor(lv + bay), 0, 4)];
  }
  const x = Math.floor((e - FE0) / CS), y = Math.floor((FN1 - n) / CS);
  const i = y * FW + x;
  const c = x >= 0 && y >= 0 && x < FW && y < FH ? CLS[i] : G_LAWN;
  let lv = shade01(lam, sh);
  const hs = hash2(Math.floor(e * 4.4), Math.floor(n * 8.8), 11);
  let ramp;
  if (c >= G_ROAD) {
    const d = RD[i] * 0.1;
    if (c <= G_ROAD4) {
      ramp = R.asph;
      if (c >= G_ROAD2 && d < 0.13 && ((n + e) * 0.4 % 1 + 1) % 1 < (c === G_ROAD4 ? 1 : 0.55)) return YELLOW;
      if (c === G_ROAD4 && Math.abs(d - 3.3) < 0.1 && ((n + e) * 0.33 % 1 + 1) % 1 < 0.45) return WHITE;
      if (hs < 0.06) lv += 0.6;
    } else if (c === G_CYCLE) {
      ramp = R.cyc;
      if (d < 0.1 && ((n - e) * 0.5 % 1 + 1) % 1 < 0.5) return YELLOW;
    } else if (c === G_STEPS) {
      ramp = R.side; if (((n * 2.6 + e * 0.4) % 1 + 1) % 1 < 0.35) lv -= 1;
    } else if (c === G_PED) ramp = R.plaza;
    else { ramp = R.side; if (((e * 0.67) % 1 + 1) % 1 < 0.1 || ((n * 0.67) % 1 + 1) % 1 < 0.08) lv -= 0.7; }
    if (hs > 0.96) lv -= 0.5;
    return ramp[clamp(Math.floor(lv + bay), 0, 4)];
  }
  if (c === G_PLAZA) {
    ramp = R.plaza; if (((e * 0.5) % 1 + 1) % 1 < 0.07 || ((n * 0.5) % 1 + 1) % 1 < 0.06) lv -= 0.8;
    return ramp[clamp(Math.floor(lv + bay), 0, 4)];
  }
  if (c === G_PARKING) {
    if (((e / 2.7) % 1 + 1) % 1 < 0.06 && ((n / 11) % 1 + 1) % 1 < 0.42) return WHITE;
    return R.asph[clamp(Math.floor(lv + bay + (hs < 0.08 ? 0.6 : 0)), 0, 4)];
  }
  // shore: limestone rocks at the water's edge, rock on steep slopes
  const slope = W.gAt(W.SLOPE, e, n);
  if (sd > -2.6 + 1.4 * vnoise(e * 0.4, n * 0.4, 8) || slope > 0.85 + 0.3 * vnoise(e * 0.3, n * 0.3, 9)) {
    const r = vnoise(e * 1.1, n * 2.2, 12);
    return R.shore[clamp(Math.floor(lv + bay + (r > 0.7 ? 0.7 : r < 0.25 ? -0.7 : 0)), 0, 4)];
  }
  const p = fbm(e / 14, n / 14, 21, 3), q = vnoise(e * 0.7, n * 1.4, 23);
  if (c === G_WOOD) { ramp = R.wood; lv += p * 0.8 + (q > 0.7 ? 0.5 : 0) - 0.3; }
  else if (c === G_PARK) { ramp = R.grass2; lv += p * 0.5 + ((((e + n) / 6) % 1 + 1) % 1 < 0.5 ? 0.25 : -0.1); }
  else { ramp = R.grass; lv += p * 0.7 + (q > 0.78 ? 0.5 : q < 0.15 ? -0.5 : 0); }
  if (hs < 0.05) lv += 0.8; else if (hs > 0.95) lv -= 0.8;
  return ramp[clamp(Math.floor(lv + bay), 0, 4)];
}

function topAt(W, x, y) {
  if (x < 0 || y < 0 || x >= W.FW || y >= W.FH) return -1e9;
  const b = (y >> 5) * W.BW + (x >> 5), a = W.STOP[b]; if (!a) return -1e9;
  const v = a[((y & 31) << 5) | (x & 31)]; return v === EMPTY ? -1e9 : v * 0.1;
}
function botAt(W, x, y) {
  const b = (y >> 5) * W.BW + (x >> 5), a = W.SBOT[b]; if (!a) return -1e9;
  const v = a[((y & 31) << 5) | (x & 31)]; return v === EMPTY ? -1e9 : v * 0.1;
}

function eaveAt(W, x, y, M) {
  const a = W.SEAV[(y >> 5) * W.BW + (x >> 5)]; if (!a) return M.eave;
  const v = a[((y & 31) << 5) | (x & 31)]; return v === EMPTY ? M.eave : v * 0.1;
}
function structColor(W, e, n, z, hit, m, x, y, bay) {
  const M = MATS[m] || MATS[1];
  const h0 = topAt(W, x, y), EAVE = eaveAt(W, x, y, M);
  // roof normal from neighbouring tops (one-sided at edges)
  const roofN = () => {
    const l = topAt(W, x - 1, y), r = topAt(W, x + 1, y), u = topAt(W, x, y - 1), d = topAt(W, x, y + 1);
    const L = Math.abs(l - h0) < 2.5 ? l : h0, Rr = Math.abs(r - h0) < 2.5 ? r : h0, U = Math.abs(u - h0) < 2.5 ? u : h0, D = Math.abs(d - h0) < 2.5 ? d : h0;
    const de = (Rr - L) / (2 * CS), dn = (U - D) / (2 * CS), l2 = Math.hypot(de, dn, 1);
    return (-de * LIGHT[0] - dn * LIGHT[1] + LIGHT[2]) / l2;
  };
  if (hit === 1 || z > EAVE) {
    // roof or top surface
    const lam = roofN();
    const sh = sunBlocked(W, e, n, z + 0.08);
    let lv = shade01(lam, sh);
    if (M.style === 8 || M.style === 9) return deckColor(W, e, n, x, y, lv, bay, M);
    let ramp = z > EAVE ? M.roof : M.top;
    if (hit === 1 && M.style !== 5 && EAVE === Infinity) {
      // parapet: lighter rim where the roof drops away
      const rim = topAt(W, x - 1, y) < h0 - 1 || topAt(W, x + 1, y) < h0 - 1 || topAt(W, x, y - 1) < h0 - 1 || topAt(W, x, y + 1) < h0 - 1;
      if (rim) lv += 0.9;
    }
    if (M.style === 6) { // glass roof: mullion grid and sky reflection
      if (((e * 0.8) % 1 + 1) % 1 < 0.14 || ((n * 0.8 + z * 0.3) % 1 + 1) % 1 < 0.12) return R.white[clamp(Math.floor(lv + bay), 0, 4)];
      lv += 0.4;
    }
    if (M.style === 7 && ((z * 3.3) % 1 + 1) % 1 < 0.25) lv -= 0.6; // shingle courses
    if (z > EAVE && (M.style === 4 || M.style === 1) && ((z * 1.4) % 1 + 1) % 1 < 0.2) lv -= 0.5; // copper seams
    const hs = hash2(Math.floor(e * 4.4), Math.floor(n * 8.8 + z), 13);
    if (hs < 0.05) lv -= 0.7; else if (hs > 0.96) lv += 0.6;
    return ramp[clamp(Math.floor(lv + bay), 0, 4)];
  }
  // wall: outward normal from occupancy around the cell at this height
  let ox = 0, oy = 0;
  for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
    if (!dx && !dy) continue;
    const t = topAt(W, x + dx, y + dy);
    let solid = t >= z - 0.05;
    if (solid) { const bt = botAt(W, x + dx, y + dy); if (bt > -1e8 && z < bt) solid = false; }
    if (!solid) { ox += dx; oy -= dy; } // empty side: outward (e right, n up)
  }
  let nl = Math.hypot(ox, oy);
  if (nl < 0.01) { ox = 0; oy = -1; nl = 1; }
  if (oy > 0 && Math.abs(ox) < oy * 0.3) { oy = -oy; } // a back wall seen through a gap
  const nx = ox / nl, ny = oy / nl;
  const lam = nx * LIGHT[0] + ny * LIGHT[1];
  const sh = lam > 0 && sunBlocked(W, e + nx * 0.4, n + ny * 0.4, z);
  let lv = wallLevel(lam / 0.66, sh);
  const g = W.gAt(W.GND, e, n), rel = z - g;
  const st = M.style;
  let ramp = M.wall;
  const fr = (v) => ((v % 1) + 1) % 1;
  const u = e * Math.abs(ny) + n * Math.abs(nx) * Math.sign(nx || 1); // along the wall
  if (st === 8 || st === 9) {
    const top = h0;
    if (st === 9 && z < top - 1.6) { ramp = R.shore; if (fr(z * 1.1) < 0.12 || fr(u * 0.5 + Math.floor(z * 1.1) * 0.5) < 0.08) lv -= 0.8; }
    else if (st === 8 && M.wall === R.steel) lv -= 0.3;
    return ramp[clamp(Math.floor(lv + bay), 0, 4)];
  }
  if (M.clock) { // Peace Tower: clock faces, tall windows, belfry openings, corner buttresses
    const [ce, cn, cz, r, ca, sa, hw] = M.clock;
    const a = (e - ce) * ca + (n - cn) * sa, b = -(e - ce) * sa + (n - cn) * ca;
    const uu = Math.abs(a) > Math.abs(b) ? b : a, dz = z - cz, dd = Math.hypot(uu, dz);
    if (dd < r) {
      const an = Math.atan2(dz, uu);
      if (dd < 0.3 || dd > r - 0.32 || (dd < r * 0.78 && Math.abs(an - 1.35) < 0.14) || (dd < r * 0.55 && Math.abs(an + 0.45) < 0.2)) return CLOCKD;
      return CLOCK;
    }
    const tr = z - M.base;
    if (Math.abs(uu) > hw - 1.4) lv += 0.5;
    else if (tr > 63 && tr < 68.5 && Math.abs(uu) < hw - 2.2) { ramp = R.win; lv = 0.6 + (tr > 67.5 ? 0.6 : 0); }
    else if (((tr > 24 && tr < 33) || (tr > 37 && tr < 49)) && Math.abs(uu) < 0.75 + Math.max(0, 0.6 - Math.abs(tr - 44)) * 0) { ramp = R.win; lv += 0.8; }
    else if (fr(tr / 4.5) < 0.05) lv -= 0.6;
    if (tr > 53 && tr < 60.5 && Math.abs(uu) < 3.1) lv += 0.4; // clock surround
    return ramp[clamp(Math.floor(lv + bay), 0, 4)];
  }
  if (st === 1 || st === 7) { // punched windows
    const fh = st === 7 ? 2.9 : 3.1, fv = fr(rel / fh), fu = fr(u / (st === 7 ? 3.6 : 2.4));
    if (rel > 0.6 && fv > 0.32 && fv < 0.78 && fu > 0.28 && fu < 0.72 && z < h0 - 0.8) { ramp = R.win; lv += 0.3 + (fu < 0.4 ? 0.5 : 0); }
  } else if (st === 2) { // ribbon windows, shop fronts
    const fv = fr(rel / 3.6);
    if (rel < 3.2 && rel > 0.3) { ramp = R.win; lv += 0.6; if (fr(u / 2.2) < 0.1) { ramp = M.wall; } }
    else if (fv > 0.3 && fv < 0.75 && z < h0 - 0.8) { ramp = R.win; lv += 0.4; if (fr(u / 1.6) < 0.12) ramp = M.wall; }
  } else if (st === 3) { // glass curtain wall
    ramp = R.glass; lv += 0.4;
    if (fr(u / 1.5) < 0.1 || fr(rel / 3.6) < 0.08) { ramp = R.metal; }
    else if (vnoise(u * 0.2, z * 0.15, 31) > 0.68) lv += 0.8;
  } else if (st === 4) { // gothic: tall pointed windows, string courses
    const fv = fr(rel / 5.2), fu = fr(u / 3.2), w = 0.17 - Math.max(0, fv - 0.62) * 0.55;
    if (fv > 0.2 && fv < 0.84 && Math.abs(fu - 0.5) < w * 0.8 && z < h0 - 1.2 && rel > 1) { ramp = R.win; lv += 0.9; }
    else if (fr(rel / 5.2) < 0.06) lv += 0.6;
    if (hash2(Math.floor(u * 2.2), Math.floor(z * 3), 17) < 0.12) ramp = ramp === M.wall ? R.sandd : ramp;
  } else if (st === 5) { // museum strata: horizontal Tyndall bands, dark slit windows in some
    const fv = fr(z / 0.9);
    if (fv < 0.12) lv -= 0.7;
    if (fr(z / 3.6) > 0.55 && fr(z / 3.6) < 0.8 && Math.floor(z / 3.6) % 2 === 0 && fr(u / 2.6) > 0.15) { ramp = R.win; lv += 0.5; }
  } else if (st === 6) { // glass with light mullions
    ramp = R.gglass; lv += 0.5;
    if (fr(u / 1.4) < 0.13 || fr(z / 1.8) < 0.1) ramp = R.white;
  } else if (st === 10) { if (fr(z * 1.2) < 0.15) lv -= 0.7; }
  else if (st === 11) lv += 0.3;
  if (rel < 0.35 && st !== 6) lv -= 0.6;
  return ramp[clamp(Math.floor(lv + bay), 0, 4)];
}

function deckColor(W, e, n, x, y, lv, bay, M) {
  const i = y * W.FW + x, c = W.CLS[i], d = W.RD[i] * 0.1;
  const top = topAt(W, x, y);
  if (topAt(W, x - 1, y) < top - 0.6 || topAt(W, x + 1, y) < top - 0.6 || topAt(W, x, y - 1) < top - 0.6 || topAt(W, x, y + 1) < top - 0.6) return R.bridge[clamp(Math.floor(lv + 0.8 + bay), 0, 4)];
  if (c === G_CYCLE) { if (d < 0.1 && ((n - e) * 0.5 % 1 + 1) % 1 < 0.5) return YELLOW; return R.cyc[clamp(Math.floor(lv + bay), 0, 4)]; }
  if (c === G_FOOT || c === G_PED) return R.side[clamp(Math.floor(lv + bay), 0, 4)];
  if (c >= G_ROAD && c <= G_ROAD4) { if (c >= G_ROAD2 && d < 0.13 && ((n + e) * 0.4 % 1 + 1) % 1 < 0.55) return YELLOW; return R.asph[clamp(Math.floor(lv + bay), 0, 4)]; }
  return (M.wall === R.steel ? R.asph : R.bridge)[clamp(Math.floor(lv + bay), 0, 4)];
}

const LINE_COL = [C('#9aa39f'), C('#5d6662'), C('#7c8581')];
function drawLines(W, X0, Y0, sp, NX, NY, col, dep) {
  const seen = new Set();
  const bx0 = Math.floor(X0 / 256), bx1 = Math.floor((X0 + NX * sp) / 256), by0 = Math.floor(Y0 / 256), by1 = Math.floor((Y0 + NY * sp) / 256);
  for (let bx = bx0; bx <= bx1; bx++) for (let by = by0; by <= by1; by++) {
    const a = W.LB.get(bx + ',' + by); if (!a) continue;
    for (const k of a) {
      if (seen.has(k)) continue; seen.add(k);
      const l = W.lines[k];
      const X1 = l[0] * PX, Y1 = -l[1] * PY - l[2] * K, D1 = -l[1] * K + l[2] * PY;
      const X2 = l[3] * PX, Y2 = -l[4] * PY - l[5] * K, D2 = -l[4] * K + l[5] * PY;
      const x1 = (X1 - X0) / sp, y1 = (Y1 - Y0) / sp, x2 = (X2 - X0) / sp, y2 = (Y2 - Y0) / sp;
      const steps = Math.ceil(Math.max(Math.abs(x2 - x1), Math.abs(y2 - y1)) * 1.5) + 1;
      const th = Math.max(1, Math.round(l[7] / sp)), c = LINE_COL[l[6]];
      for (let s = 0; s <= steps; s++) {
        const t = s / steps, px = Math.floor(x1 + (x2 - x1) * t), py = Math.floor(y1 + (y2 - y1) * t), D = D1 + (D2 - D1) * t + 0.3;
        for (let o = 0; o < th; o++) {
          const yy = py + o; if (px < 0 || yy < 0 || px >= NX || yy >= NY) continue;
          const i = yy * NX + px; if (D >= dep[i]) { col[i] = o ? R.steel[1] : c; dep[i] = D; }
        }
      }
    }
  }
}

function drawSprites(W, SP, X0, Y0, sp, NX, NY, col, dep, kind) {
  const list = [];
  const bx0 = Math.floor((X0 - 64) / 256), bx1 = Math.floor((X0 + NX * sp + 64) / 256), by0 = Math.floor((Y0 - 16) / 256), by1 = Math.floor((Y0 + NY * sp + 120) / 256);
  for (let bx = bx0; bx <= bx1; bx++) for (let by = by0; by <= by1; by++) { const a = W.SB.get(bx + ',' + by); if (a) for (const k of a) list.push(k); }
  list.sort((a, b) => W.SPR[a][2] - W.SPR[b][2]);
  for (const k of list) {
    const [X, Yb, D, kd, v] = W.SPR[k];
    const arr = SP[kd], spr = arr[v % arr.length];
    const ox = Math.round(X) - spr.ax, oy = Math.round(Yb) - spr.ay;
    if (ox > X0 + NX * sp || oy > Y0 + NY * sp || ox + spr.w < X0 || oy + spr.h < Y0) continue;
    // soft shadow towards the east-south-east on the ground
    if (kd <= 2 || kd === 5) {
      const sw = spr.w * 0.55, sh = Math.max(1.5, spr.w * 0.17), scx = X + spr.w * 0.45, scy = Yb + 0.5;
      const sxa = Math.max(0, Math.floor((scx - sw - X0) / sp)), sxb = Math.min(NX - 1, Math.ceil((scx + sw - X0) / sp));
      const sya = Math.max(0, Math.floor((scy - sh - Y0) / sp)), syb = Math.min(NY - 1, Math.ceil((scy + sh - Y0) / sp));
      for (let yy = sya; yy <= syb; yy++) for (let xx = sxa; xx <= sxb; xx++) {
        const gx = X0 + (xx + 0.5) * sp, gy = Y0 + (yy + 0.5) * sp;
        if (((gx - scx) / sw) ** 2 + ((gy - scy) / sh) ** 2 > 1) continue;
        const i = yy * NX + xx; if (kind[i] !== 3 || dep[i] > D + 1.5) continue;
        const c = col[i];
        col[i] = (0xff000000 | ((((c >>> 16) & 255) * 0.66) << 16) | ((((c >>> 8) & 255) * 0.66) << 8) | ((c & 255) * 0.66)) >>> 0;
      }
    }
    const xa = Math.max(0, Math.floor((ox - X0) / sp)), xb = Math.min(NX - 1, Math.ceil((ox + spr.w - X0) / sp));
    const ya = Math.max(0, Math.floor((oy - Y0) / sp)), yb = Math.min(NY - 1, Math.ceil((oy + spr.h - Y0) / sp));
    for (let yy = ya; yy <= yb; yy++) {
      const py = Math.floor(Y0 + (yy + 0.5) * sp) - oy; if (py < 0 || py >= spr.h) continue;
      const Dp = D + ((spr.h - 1 - py) / K) * PY;
      for (let xx = xa; xx <= xb; xx++) {
        const px = Math.floor(X0 + (xx + 0.5) * sp) - ox; if (px < 0 || px >= spr.w) continue;
        const c = spr.d[py * spr.w + px]; if (!c) continue;
        const i = yy * NX + xx;
        if (Dp + 0.8 >= dep[i]) { col[i] = c; dep[i] = Dp; }
      }
    }
  }
}

// chunk (cx, cy) of level lod: one ray per output pixel, lod L covers (256 << L) world px
export function renderChunk(W, SP, cx, cy, CW, CH, out, lod = 0) {
  const step = 1 << lod, ss = 1, sp = step / ss, NX = CW * ss, NY = CH * ss;
  const col = ss === 1 ? out : new Uint32Array(NX * NY), dep = new Float32Array(NX * NY);
  renderRegion(W, SP, cx * CW * step, cy * CH * step, sp, NX, NY, col, dep);
  if (ss > 1) downsample(col, NX, NY, ss, out);
  return out;
}
export function downsample(col, NX, NY, ss, out) {
  const OW = NX / ss, OH = NY / ss, A = ss * ss;
  for (let y = 0; y < OH; y++) for (let x = 0; x < OW; x++) {
    let r = 0, g = 0, b = 0;
    for (let j = 0; j < ss; j++) for (let i = 0; i < ss; i++) { const v = col[(y * ss + j) * NX + x * ss + i]; r += v & 255; g += (v >> 8) & 255; b += (v >> 16) & 255; }
    out[y * OW + x] = (255 << 24 | Math.round(b / A) << 16 | Math.round(g / A) << 8 | Math.round(r / A)) >>> 0;
  }
}

// ---------- auto-zoom profile ----------
// Like Sedona: for each trail sample, how far (world px) the nearby landmarks reach vertically on
// screen, so the app can zoom out enough to show them whole. 0 where none is near.
export function zoomProfile(W, reach = 340) {
  const pts = [];
  const add = (e, n, zTop, zBase) => pts.push(e, n, e * PX, -n * PY - zTop * K, -n * PY - zBase * K);
  const L = W.LMI;
  if (L.peace) add(L.peace.e, L.peace.n, L.peace.top + 6, L.peace.base);
  if (L.library) add(L.library.e, L.library.n, L.library.base + 56, L.library.base);
  if (L.chateau) { const g = W.gAt(W.GND, L.chateau.e, L.chateau.n); add(L.chateau.e, L.chateau.n, g + 42, g); }
  if (L.gallery) add(L.gallery.e, L.gallery.n, L.gallery.base + 43, L.gallery.base);
  if (L.museum) { const g = W.gAt(W.GND, L.museum.e, L.museum.n); add(L.museum.e, L.museum.n, g + 28, g); }
  const s = W.samples, n = s.a.length, hx = new Float32Array(n), hy = new Float32Array(n), r2 = reach * reach;
  const { e: RE, n: RN } = W.route;
  for (let k = 0; k < n; k += 10) {
    let ax = 0, ay = 0;
    for (let p = 0; p < pts.length; p += 5) {
      const d2 = (pts[p] - RE[k]) ** 2 + (pts[p + 1] - RN[k]) ** 2;
      if (d2 > r2) continue;
      ax = Math.max(ax, Math.abs(pts[p + 2] - s.x[k]));
      ay = Math.max(ay, Math.abs(pts[p + 3] - s.y[k]), Math.abs(pts[p + 4] - s.y[k]));
    }
    for (let q = k; q < Math.min(n, k + 10); q++) { hx[q] = ax; hy[q] = ay; }
  }
  return { hx, hy };
}

// Share image: the whole loop rendered at a coarse step (world px per image px), 1080 px wide,
// with the rest of the loop light and the part run blue. Needs OffscreenCanvas (the worker).
export function shareMap(W, SP, data, { dist, total }) {
  const { x, y } = W.samples, OUT = 1080;
  if (!W.share) {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let k = 0; k < x.length; k += 4) { x0 = Math.min(x0, x[k]); x1 = Math.max(x1, x[k]); y0 = Math.min(y0, y[k]); y1 = Math.max(y1, y[k]); }
    const padX = (x1 - x0) * 0.06, padY = (y1 - y0) * 0.06 + 120;
    x0 -= padX; x1 += padX; y0 -= padY; y1 += padY * 0.6;
    const sp = (x1 - x0) / OUT, h = Math.round((y1 - y0) / sp);
    const out = new Uint32Array(OUT * h), dep = new Float32Array(OUT * h);
    renderRegion(W, SP, x0, y0, sp, OUT, h, out, dep);
    W.share = { X0: x0, Y0: y0, sp, h, out };
  }
  const { X0, Y0, sp, h, out } = W.share;
  const c = new OffscreenCanvas(OUT, h), g = c.getContext('2d');
  g.putImageData(new ImageData(new Uint8ClampedArray(out.buffer.slice(0)), OUT, h), 0, 0);
  const line = (a, b, col, wd) => {
    g.strokeStyle = col; g.lineWidth = wd; g.lineJoin = g.lineCap = 'round'; g.beginPath();
    for (let k = a; k < b; k += 4) { const px = (x[k] - X0) / sp, py = (y[k] - Y0) / sp; if (k === a) g.moveTo(px, py); else g.lineTo(px, py); }
    g.stroke();
  };
  const n = x.length, kRun = Math.min(n, Math.round((dist / total) * n));
  line(0, n, 'rgba(20,20,20,0.55)', 7); line(0, n, '#f2efe6', 3.5);
  if (kRun > 1) { line(0, kRun, '#123a78', 10); line(0, kRun, '#2f86e8', 6); line(0, kRun, '#8cc8ff', 2); }
  return { w: OUT, h, pixels: g.getImageData(0, 0, OUT, h).data };
}
