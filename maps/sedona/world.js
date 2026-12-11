// Close-up isometric world: 5 m tiles in 2:1 projection (32x16 px), terraced red rock,
// procedural pixel-art sprites. Pure JS (no DOM): runs in a Web Worker and in Node.
//
// Global pixel space: X = (gx - gy) * 16, Y = (gx + gy) * 8 - h * K, with north up.
// gx = (e - n) / (2 * HALF), gy = (-e - n) / (2 * HALF), e/n in metres from the loop centre.

import {
  clamp, smooth, hash2, vnoise, fbm, terrace, mulberry, haversine,
  rasterPolygon, rasterLine, distanceField,
} from '../../js/util.js';
import { buildScene, drawOverlay } from './overview.js';

export const T = 5;                       // metres per tile side
export const HALF = T / Math.SQRT2;       // 3.5355
export const PX = 16 / HALF;              // screen px per metre east-west (4.525)
export const K = 2.7;                     // screen px per metre of height
export const CHUNK = 256;                 // chunk size in px

// ---------- palette ----------
const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const u32 = ([r, g, b]) => ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0;
const RAMP_HEX = {
  dirt: ['#6e2c18', '#8e3b21', '#aa4b2a', '#c25f36', '#d77a4a'],
  dirt2: ['#7a3a22', '#9c4c2c', '#b9613a', '#cf7a4c', '#e09564'],
  wash: ['#86563a', '#a56e4c', '#c28962', '#d7a37a', '#e8bf96'],
  scrub: ['#682e1b', '#873d24', '#a14c2d', '#b75f39', '#cb754a'],
  wood: ['#5c2c1b', '#783923', '#91482c', '#a85936', '#bb6b45'],
  talus: ['#55301f', '#6e3f27', '#87502f', '#9d623a', '#b07448'],
  talusred: ['#6a2616', '#88331d', '#a54325', '#bd5530', '#d16c3f'],
  buff: ['#6e4a36', '#8e6248', '#ad7d5c', '#c69672', '#dbb08b'],
  rock: ['#7a2e1a', '#9a3d22', '#b8502c', '#cf6638', '#e07f4c'],
  cap: ['#7a5e4a', '#9c7a60', '#bc9878', '#d4b392', '#e6cbab'],
  asph: ['#2e2e34', '#3b3b43', '#494952', '#585862', '#686872'],
  gravel: ['#6e5a4a', '#8a7360', '#a48c76', '#bba38b', '#cfb9a0'],
  path: ['#8f6a4c', '#b08560', '#cba078', '#dfb98f', '#ecd0a8'],
  wred: ['#5a1f12', '#7a2b18', '#9a3920', '#b84a2a', '#cf5f36'],
  worange: ['#682b14', '#8c3c1a', '#ae5022', '#ca682e', '#e0833e'],
  wpale: ['#7d5a46', '#a07760', '#c2977c', '#dbb498', '#ecceb4'],
  wdirt: ['#4e1f12', '#642818', '#7b331e', '#923f25', '#a84c2d'],
};
const R = {};
for (const [k, v] of Object.entries(RAMP_HEX)) R[k] = v.map((h) => u32(hex(h)));
const WHITE = u32(hex('#e8e4dc')), YELLOW = u32(hex('#e0b83c'));
export const BG = R.dirt[3];

// materials
const M_DIRT = 0, M_WASH = 2, M_SCRUB = 3, M_WOOD = 4, M_TALUS = 5, M_ROCK = 6, M_CAP = 7, M_ASPH = 8, M_GRAVEL = 9, M_PARK = 10, M_TALUSRED = 11;
const MAT_RAMP = { 0: 'dirt', 1: 'dirt2', 2: 'wash', 3: 'scrub', 4: 'wood', 5: 'talus', 6: 'rock', 7: 'buff', 8: 'asph', 9: 'gravel', 10: 'asph', 11: 'talusred' };
// features
const F_NONE = 0, F_BELL = 1, F_BUTTE = 2, F_SMALL = 4;

// light from the upper left of the screen (north-west and above)
const LIGHT = (() => { const v = [-0.62, 0.22, 0.75], l = Math.hypot(...v); return v.map((x) => x / l); })();

function ihash(a, b, c) {
  let h = Math.imul(a, 0x27d4eb2d) ^ Math.imul(b, 0x165667b1) ^ Math.imul(c, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

// ---------- world ----------
export function buildWorld(data) {
  const route = data.route;
  let lat0 = 0, lon0 = 0;
  for (const p of route) { lat0 += p[0]; lon0 += p[1]; }
  lat0 /= route.length; lon0 /= route.length;
  const KX = 111320 * Math.cos((lat0 * Math.PI) / 180), KY = 110950;
  const toL = (p) => [(p[1] - lon0) * KX, (p[0] - lat0) * KY];
  const gxOf = (e, n) => (e - n) / (2 * HALF), gyOf = (e, n) => (-e - n) / (2 * HALF);

  const rl = route.map(toL), along = [0];
  for (let i = 1; i < route.length; i++) along.push(along[i - 1] + haversine(route[i - 1], route[i]));
  const total = along[along.length - 1];

  let e0 = 1e9, e1 = -1e9, n0 = 1e9, n1 = -1e9;
  for (const [e, n] of rl) { e0 = Math.min(e0, e); e1 = Math.max(e1, e); n0 = Math.min(n0, n); n1 = Math.max(n1, n); }
  e0 -= 320; e1 += 320; n0 -= 480; n1 += 320;
  const cs = [[e0, n0], [e0, n1], [e1, n0], [e1, n1]];
  const i0 = Math.floor(Math.min(...cs.map(([e, n]) => gxOf(e, n)))) - 1;
  const j0 = Math.floor(Math.min(...cs.map(([e, n]) => gyOf(e, n)))) - 1;
  const NI = Math.ceil(Math.max(...cs.map(([e, n]) => gxOf(e, n)))) - i0 + 2;
  const NJ = Math.ceil(Math.max(...cs.map(([e, n]) => gyOf(e, n)))) - j0 + 2;
  const NC = NI * NJ;
  const G = { e0: -0.5, n0: -0.5, cs: 1, gw: NI, gh: NJ };
  const lat = ([e, n]) => [gxOf(e, n) - i0, gyOf(e, n) - j0];
  const dist = (f, want) => { const d = distanceField(G, f, want); for (let k = 0; k < d.length; k++) d[k] *= T; return d; };
  const signed = (rings) => {
    const m = new Uint8Array(NC);
    for (const r of rings) rasterPolygon(G, r.map(lat), m, 1);
    const din = dist(m, 0), dout = dist(m, 1), sd = new Float32Array(NC);
    for (let k = 0; k < NC; k++) sd[k] = m[k] ? din[k] - T / 2 : -(dout[k] - T / 2);
    return sd;
  };
  const rocks = data.rocks || [];
  const ringsOf = (kind) => rocks.filter((r) => r.kind === kind).map((r) => r.ring.map(toL));
  const sdBell = signed(ringsOf('bell'));
  const sdCliff = signed((data.cliffs || []).map((c) => c.ring.map(toL)));
  const sdButte = signed(ringsOf('butte'));
  const sdSmall = signed(ringsOf('small'));
  const tmp = new Uint8Array(NC);
  rasterLine(G, rl.map(lat), tmp, 1);
  const dTrail = dist(tmp, 1);
  tmp.fill(0);
  for (const w of data.washes || []) rasterLine(G, w.map(toL).map(lat), tmp, 1);
  const dWash = dist(tmp, 1);
  tmp.fill(0);
  const roads = (data.roads || []).map((r) => r.map(toL));
  for (const r of roads) rasterLine(G, r.map(lat), tmp, 1);
  const dRoad = dist(tmp, 1);
  const park = new Uint8Array(NC);
  for (const p of data.parking || []) rasterPolygon(G, p.ring.map(toL).map(lat), park, 1);
  const dPark = dist(park, 1);
  const sdPark = signed((data.parking || []).map((p) => p.ring.map(toL)));
  const veg = new Uint8Array(NC);
  for (const v of data.veg || []) rasterPolygon(G, v.ring.map(toL).map(lat), veg, v.kind === 'wood' ? 2 : 1);

  const peak = (name) => { const p = (data.peaks || []).find((q) => q.name === name); return p ? toL([p.lat, p.lon]) : [1e9, 1e9]; };
  const bellTop = peak('Bell Rock'), butteTop = peak('Courthouse Butte'), butteEast = peak('Courthouse Butte east summit'), babyBell = peak('Baby Bell Rock');

  // Bell Rock profile (fraction of its height) against normalised radius rho (0 summit, 1 edge),
  // shaped after photos: broad rounded shelves, a steeper bell, a fluted top block, knobby crown.
  const bellProfile = (rho, nz) => {
    if (rho >= 1) return 0;
    if (rho > 0.66) return 0.3 * ((1 - rho) / 0.34) ** 0.9;
    if (rho > 0.4) return 0.3 + 0.32 * ((0.66 - rho) / 0.26);
    if (rho > 0.3) return 0.62 + 0.3 * smooth(0.4, 0.31, rho);
    return 0.93 + 0.05 * (0.5 + 0.5 * nz);
  };

  // per corner: base ground, continuous mountain part (talus) and full mountain height
  const BASE = new Float32Array(NC), MG = new Float32Array(NC), MF = new Float32Array(NC), MRK = new Float32Array(NC), FEAT = new Uint8Array(NC);
  for (let j = 0; j < NJ; j++) for (let i = 0; i < NI; i++) {
    const c = j * NI + i, gx = i + i0, gy = j + j0;
    const e = (gx - gy) * HALF, n = -(gx + gy) * HALF;
    const nA = fbm(e / 700, n / 700, 1, 3), nB = fbm(e / 170, n / 170, 2, 3), nC = fbm(e / 40, n / 40, 3, 2);
    const flat = smooth(0, 25, Math.min(dRoad[c] - 9, dPark[c]));
    BASE[c] = (6 * nA + 2 * nB + 0.6 * nC - 1.6 * (1 - smooth(0, 9, dWash[c]))) * flat;
    let mg = 0, mf = 0, mrk = 0, feat = F_NONE;
    if (sdBell[c] > -60) {
      const dx = e - bellTop[0], dy = n - bellTop[1], r = Math.hypot(dx, dy), ang = Math.atan2(dy, dx);
      const sd = sdBell[c] + 2.5 * nC;
      const rho = sd > 0 ? r / (r + sd) : 1 + -sd / 40;
      const rr = rho * (1 + 0.06 * Math.sin(3 * ang + 0.7) + 0.04 * Math.sin(7 * ang));
      const crown = vnoise(e / 16, n / 16, 9) * 2 - 1;
      const h = 172 * bellProfile(rr, crown);
      const cont = terrace(Math.min(h, 106), 9); // rounded shelves (continuous)
      mrk = Math.max(mrk, cont);
      if (h > mf) { mf = h > 106 ? 106 + terrace(h - 106, 5) : cont; feat = F_BELL; }
    }
    if (sdCliff[c] > -300 || sdButte[c] > -200) {
      const sdc = sdCliff[c] + 5 * nC;
      const talus = 128 * clamp(1 + sdc / 250) ** 1.6 * (0.9 + 0.1 * nB);
      let h = talus;
      if (sdc > 0) {
        const r1 = Math.hypot(e - butteTop[0], n - butteTop[1]), r2 = Math.hypot(e - butteEast[0], n - butteEast[1]);
        h = talus + 182 * smooth(0, 10, sdc) + 10 * nB + 22 * Math.exp(-((r1 / 90) ** 2)) + 14 * Math.exp(-((r2 / 70) ** 2));
      }
      if (h > mf) { mf = h; feat = F_BUTTE; }
      mg = Math.max(mg, talus);
    }
    if (sdSmall[c] > -40) {
      const rb = Math.hypot(e - babyBell[0], n - babyBell[1]);
      const h = terrace(26 * smooth(-12, 30, sdSmall[c] + 8 * nC) + 22 * Math.exp(-((rb / 45) ** 2)), 6);
      mrk = Math.max(mrk, h);
      if (h > mf) { mf = h; feat = F_SMALL; }
    }
    const corr = smooth(4, 30, dTrail[c]) * flat;
    MRK[c] = mrk * corr; MG[c] = Math.max(mg, mrk) * corr; MF[c] = Math.max(mf, mg, mrk) * corr; FEAT[c] = MF[c] > 0.5 ? feat : F_NONE;
  }
  const PATCH = new Float32Array(NC), WOODV = new Float32Array(NC);
  for (let j = 0; j < NJ; j++) for (let i = 0; i < NI; i++) {
    const c = j * NI + i;
    PATCH[c] = fbm((i + i0) / 9, (j + j0) / 9, 11, 2);
    WOODV[c] = veg[c] === 2 ? 1 : veg[c] === 1 ? 0.45 : 0;
  }
  const HG = new Float32Array(NC);
  for (let c = 0; c < NC; c++) HG[c] = BASE[c] + MG[c];

  // per tile
  const TI = NI - 1, TJ = NJ - 1, NT = TI * TJ;
  const tFlat = new Float32Array(NT).fill(NaN), tMat = new Uint8Array(NT), tFeat = new Uint8Array(NT), tBase = new Float32Array(NT);
  const tPark = new Uint8Array(NT);
  for (let j = 0; j < TJ; j++) for (let i = 0; i < TI; i++) {
    const t = j * TI + i, c = j * NI + i, cs4 = [c, c + 1, c + NI + 1, c + NI];
    let mf = 0, mg = 0, mr = 0, b = 0, fe = 0;
    for (const q of cs4) { mf += MF[q] / 4; mg += MG[q] / 4; mr += MRK[q] / 4; b += BASE[q] / 4; if (FEAT[q] > fe) fe = FEAT[q]; }
    tBase[t] = b; tFeat[t] = fe;
    const cc = c + NI + 1 < NC ? c : c;
    const r = ihash(i + i0, j + j0, 77);
    let mat;
    if (mf - mg > 1.2) {
      tFlat[t] = fe === F_BELL ? b + Math.max(...cs4.map((q) => MF[q])) : b + mg + terrace(mf - mg, 4);
      mat = fe === F_BUTTE && mf > 292 ? M_CAP : M_ROCK;
    } else if (mr > 1) mat = M_ROCK; else if (park[cc]) { mat = M_PARK; tPark[t] = 1; }
    else if (dRoad[cc] < 6) { mat = M_ASPH; tPark[t] = 2; }
    else if (dRoad[cc] < 11) { mat = M_GRAVEL; tPark[t] = 2; } // road edge drawn per pixel
    else if (dPark[cc] < 9) { mat = M_GRAVEL; tPark[t] = 1; } // drawn per pixel from sdPark
    else if (mg > 3) mat = sdButte[cc] > -40 && fbm((i + i0) / 5, (j + j0) / 5, 31, 2) > 0.05 ? M_TALUSRED : M_TALUS;
    else if (veg[cc] === 2) mat = M_WOOD;
    else if (veg[cc] === 1) mat = M_SCRUB;
    else mat = M_DIRT;
    tMat[t] = mat;
  }

  // tile -> nearby trail / road segments (for per-pixel path and road markings)
  const segIndex = (lines, reach) => {
    const map = new Map();
    lines.forEach((pts, li) => {
      for (let k = 1; k < pts.length; k++) {
        const [ea, na] = pts[k - 1], [eb, nb] = pts[k];
        const steps = Math.max(1, Math.ceil(Math.hypot(eb - ea, nb - na) / 1.5));
        for (let s = 0; s <= steps; s++) {
          const e = ea + ((eb - ea) * s) / steps, n = na + ((nb - na) * s) / steps;
          const gx = gxOf(e, n) - i0, gy = gyOf(e, n) - j0, rr = reach / T + 0.75;
          for (let y = Math.floor(gy - rr); y <= Math.floor(gy + rr); y++) for (let x = Math.floor(gx - rr); x <= Math.floor(gx + rr); x++) {
            if (x < 0 || y < 0 || x >= TI || y >= TJ) continue;
            const t = y * TI + x;
            let set = map.get(t); if (!set) map.set(t, (set = new Set()));
            set.add(li * 65536 + k);
          }
        }
      }
    });
    const out = new Map();
    for (const [t, set] of map) {
      const arr = new Float32Array(set.size * 4); let o = 0;
      for (const id of set) { const li = Math.floor(id / 65536), k = id % 65536, a = lines[li][k - 1], b = lines[li][k]; arr[o++] = a[0]; arr[o++] = a[1]; arr[o++] = b[0]; arr[o++] = b[1]; }
      out.set(t, arr);
    }
    return out;
  };
  const trailSegs = segIndex([rl], 2);
  const roadSegs = segIndex(roads, 16);
  const washSegs = segIndex((data.washes || []).map((w) => w.map(toL)), 3);

  const W = { i0, j0, NI, NJ, TI, TJ, HG, PATCH, WOODV, SDPARK: sdPark, tPark, tFlat, tMat, tFeat, tBase, trailSegs, roadSegs, washSegs, total };
  W.HGpx = Int16Array.from(HG, (h) => Math.round(h * K));
  // smooth per-corner shade (0..4, fractional) for per-pixel dithered lighting on slopes
  const SHADE = new Float32Array(NC);
  for (let j = 0; j < NJ; j++) for (let i = 0; i < NI; i++) {
    const c = j * NI + i, l = i > 0 ? c - 1 : c, r = i < NI - 1 ? c + 1 : c, u = j > 0 ? c - NI : c, d = j < NJ - 1 ? c + NI : c;
    SHADE[c] = shadeFloat((HG[r] - HG[l]) / ((r - l) || 1), (HG[d] - HG[u]) / (((d - u) / NI) || 1));
  }
  W.SHADE = SHADE;
  W.flatPx = Int16Array.from(tFlat, (h) => (Number.isNaN(h) ? -32768 : Math.round(h * K)));
  let maxH = 0; for (let c = 0; c < NC; c++) maxH = Math.max(maxH, BASE[c] + MF[c]);
  W.maxPx = Math.ceil(maxH * K) + 10;

  // surface height (m) at absolute tile coords, consistent with how tiles are drawn
  const surf = (gx, gy) => {
    const fi = gx - i0, fj = gy - j0, i = clamp(Math.floor(fi), 0, TI - 1), j = clamp(Math.floor(fj), 0, TJ - 1);
    const t = j * TI + i, a = fi - i, b = fj - j;
    if (!Number.isNaN(tFlat[t])) return tFlat[t];
    const c = j * NI + i, hN = HG[c], hE = HG[c + 1], hS = HG[c + NI + 1], hW = HG[c + NI];
    return a + b <= 1 ? hN + (hE - hN) * a + (hW - hN) * b : hE - hS + hW + (hS - hW) * a + (hS - hE) * b;
  };
  W.surf = surf;

  // trail samples every 0.5 m in global px
  const sx = [], sy = [], sa = [];
  for (let k = 1; k < rl.length; k++) {
    const [ea, na] = rl[k - 1], [eb, nb] = rl[k], seg = along[k] - along[k - 1];
    const m = Math.max(1, Math.ceil(seg / 0.5));
    for (let s = k === 1 ? 0 : 1; s <= m; s++) {
      const e = ea + ((eb - ea) * s) / m, n = na + ((nb - na) * s) / m, gx = gxOf(e, n), gy = gyOf(e, n);
      sx.push((gx - gy) * 16); sy.push((gx + gy) * 8 - surf(gx, gy) * K); sa.push(along[k - 1] + (seg * s) / m);
    }
  }
  W.samples = { x: Float32Array.from(sx), y: Float32Array.from(sy), a: Float32Array.from(sa) };

  // sprites: up to two per tile, placed deterministically
  const SPR_KIND = new Int8Array(NT * 2).fill(-1), SPR_VAR = new Uint8Array(NT * 2), SPR_X = new Float32Array(NT * 2), SPR_Y = new Float32Array(NT * 2);
  const place = (t, slot, kind, variants, gx, gy) => {
    SPR_KIND[t * 2 + slot] = kind; SPR_VAR[t * 2 + slot] = Math.floor(ihash(gx * 7, gy * 13, kind) * variants);
    SPR_X[t * 2 + slot] = (gx - gy) * 16; SPR_Y[t * 2 + slot] = (gx + gy) * 8 - surf(gx, gy) * K;
  };
  for (let j = 0; j < TJ; j++) for (let i = 0; i < TI; i++) {
    const t = j * TI + i, gi = i + i0, gj = j + j0, mat = tMat[t];
    if (trailSegs.has(t) && nearTrail(trailSegs.get(t), gi + 0.5, gj + 0.5, 3.2)) continue;
    if (mat === M_ASPH || mat === M_GRAVEL || mat === M_PARK) continue;
    const r1 = ihash(gi, gj, 1), r2 = ihash(gi, gj, 2);
    const ax = 0.2 + 0.6 * ihash(gi, gj, 3), ay = 0.2 + 0.6 * ihash(gi, gj, 4);
    const bx = 0.15 + 0.7 * ihash(gi, gj, 5), by = 0.15 + 0.7 * ihash(gi, gj, 6);
    // main plant
    let kind = -1;
    const pick = (table) => { let acc = 0; for (const [k, p] of table) { acc += p; if (r1 < acc) return k; } return -1; };
    if (mat === M_ROCK) kind = (tFlat[t] - tBase[t] > 4 && sloped(W, i, j) < 1) ? pick([[0, 0.06], [2, 0.05]]) : -1;
    else if (mat === M_CAP) kind = pick([[0, 0.3], [1, 0.05], [2, 0.22]]);
    else if (mat === M_TALUS) kind = pick([[0, 0.42], [1, 0.1], [2, 0.22]]);
    else if (mat === M_TALUSRED) kind = pick([[0, 0.14], [2, 0.12], [6, 0.04]]);
    else if (mat === M_WOOD) kind = pick([[0, 0.2], [1, 0.07], [2, 0.12], [7, 0.002]]);
    else if (mat === M_SCRUB) kind = pick([[0, 0.08], [2, 0.2], [4, 0.03], [5, 0.03]]);
    else if (dWash[j * NI + i] < 3) kind = pick([[2, 0.1], [3, 0.12], [0, 0.03]]);
    else kind = pick([[0, 0.06], [1, 0.012], [2, 0.09], [4, 0.025], [5, 0.025], [6, 0.02], [7, 0.0007]]);
    if (kind >= 0) place(t, 0, kind, SPRITE_VARIANTS[kind], gi + ax, gj + ay);
    // ground cover
    if (mat !== M_ROCK && mat !== M_CAP) {
      const g = dWash[j * NI + i] < 3 ? 0.3 : mat === M_WOOD ? 0.12 : mat === M_TALUS ? 0.1 : 0.3;
      if (r2 < g) place(t, 1, 3, SPRITE_VARIANTS[3], gi + bx, gj + by);
    }
  }
  // cars in the trailhead lot, kiosk and start flag
  {
    let ncar = 0;
    for (let t = 0; t < NT && ncar < 9; t++) {
      if (tMat[t] !== M_PARK) continue;
      const i = t % TI, j = (t - i) / TI, c = j * NI + i;
      const sd = (sdPark[c] + sdPark[c + 1] + sdPark[c + NI] + sdPark[c + NI + 1]) / 4;
      if (sd < 3 || ihash(i, j, 91) > 0.22) continue;
      place(t, 0, 8, SPRITE_VARIANTS[8], i0 + i + 0.5, j0 + j + 0.5);
      ncar++;
    }
  }
  {
    const [e, n] = rl[0];
    const put = (de, dn, kind, slot) => {
      const gx = gxOf(e + de, n + dn), gy = gyOf(e + de, n + dn), t = (Math.floor(gy) - j0) * TI + (Math.floor(gx) - i0);
      place(t, slot, kind, 1, gx, gy);
    };
    put(-4, 3.5, 9, 0);
    put(2.5, -2.2, 10, 1);
  }
  Object.assign(W, { SPR_KIND, SPR_VAR, SPR_X, SPR_Y });
  return W;
}

function nearTrail(segs, gx, gy, r) {
  const e = (gx - gy) * HALF, n = -(gx + gy) * HALF;
  return segDist2(segs, e, n) < r * r;
}
function segDist2(segs, e, n) {
  let best = 1e18;
  for (let o = 0; o < segs.length; o += 4) {
    const ax = segs[o], ay = segs[o + 1], bx = segs[o + 2] - ax, by = segs[o + 3] - ay;
    const L = bx * bx + by * by;
    let t = L > 0 ? ((e - ax) * bx + (n - ay) * by) / L : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
    const dx = e - ax - bx * t, dy = n - ay - by * t, d = dx * dx + dy * dy;
    if (d < best) best = d;
  }
  return best;
}
function sloped(W, i, j) {
  const c = j * W.NI + i, H = W.HG;
  return Math.max(H[c], H[c + 1], H[c + W.NI], H[c + W.NI + 1]) - Math.min(H[c], H[c + 1], H[c + W.NI], H[c + W.NI + 1]);
}

// ---------- sprites ----------
// kinds: 0 juniper, 1 pinyon, 2 shrub, 3 grass, 4 prickly pear, 5 yucca, 6 boulder, 7 snag, 8 car, 9 kiosk, 10 flag
export const SPRITE_VARIANTS = [10, 6, 10, 8, 5, 5, 6, 3, 6, 1, 1];
const PAL = {
  juniper: ['#1f2a18', '#2f3f22', '#43582e', '#5c723b', '#7a8f4f'],
  juniperB: ['#1c2a22', '#2a3d30', '#3d5641', '#557055', '#738b6a'],
  pinyon: ['#16220e', '#223418', '#314822', '#45602d', '#5d7a3c'],
  shrub: ['#2e3320', '#434a2c', '#5b633b', '#767f4c', '#939a62'],
  manz: ['#26361c', '#3a4f26', '#516a32', '#6a8540', '#87a152'],
  grass: ['#6f5730', '#9a7c3c', '#c09f58', '#ddc479', '#efdf9f'],
  pear: ['#2c4420', '#3f5f2c', '#567d3a', '#6f9a4a', '#8db35c'],
  yucca: ['#3a4a2c', '#54683c', '#71874e', '#90a463', '#b2c181'],
  stone: ['#4e2216', '#6e3220', '#8e452c', '#b05e3e', '#ca7b56'],
  trunk: ['#2b1f18', '#3f2d22', '#5a4232', '#776051', '#94806f'],
};
const PALU = {}; for (const [k, v] of Object.entries(PAL)) PALU[k] = v.map((h) => u32(hex(h)));

function canvas(w, h) { return { w, h, ax: w >> 1, ay: h - 1, d: new Uint32Array(w * h) }; }
function blobTree(rnd, w, hc, trunk, pal, shape) {
  const S = canvas(w, hc + trunk), cl = [];
  const cx0 = w / 2, cy0 = hc * 0.55;
  cl.push([cx0, cy0, w * 0.34]);
  const n = 5 + Math.floor(rnd() * 4);
  for (let k = 0; k < n; k++) {
    const t = shape === 'cone' ? rnd() : 0.5;
    const cy = shape === 'cone' ? hc * (0.2 + 0.7 * t) : cy0 + (rnd() - 0.5) * hc * 0.45;
    const spread = shape === 'cone' ? w * 0.2 * (0.4 + t) : w * 0.24;
    const r = shape === 'cone' ? w * (0.12 + 0.16 * t) : w * (0.17 + rnd() * 0.14);
    cl.push([cx0 + (rnd() - 0.5) * 2 * spread, cy, r]);
  }
  if (shape === 'cone') cl[0] = [cx0, hc * 0.62, w * 0.3];
  const mask = new Int8Array(w * hc).fill(-1);
  for (let y = 0; y < hc; y++) for (let x = 0; x < w; x++) {
    let best = 9, bi = -1;
    for (let k = 0; k < cl.length; k++) {
      const [cx, cy, r] = cl[k], d = Math.hypot(x + 0.5 - cx, (y + 0.5 - cy) * 1.05) / r;
      if (d < best) { best = d; bi = k; }
    }
    if (best >= 1) continue;
    if (best > 0.8 && rnd() < 0.35) continue; // ragged leafy edge
    const [cx, cy, r] = cl[bi], nx = (x + 0.5 - cx) / r, ny = (y + 0.5 - cy) / r, nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny));
    const gl = (-0.55 * nx - 0.65 * ny + 0.55 * nz) - (y / hc) * 0.35; // lower part darker overall
    let lv = Math.round(gl * 3 + 1.6);
    const q = rnd();
    if (q < 0.16) lv -= 1; else if (q < 0.26) lv += 1;
    mask[y * w + x] = clamp(lv, 1, 4);
  }
  for (let y = 0; y < hc; y++) for (let x = 0; x < w; x++) {
    const v = mask[y * w + x]; if (v < 0) continue;
    const out = (xx, yy) => xx < 0 || yy < 0 || xx >= w || yy >= hc || mask[yy * w + xx] < 0;
    const lv = out(x + 1, y) || out(x, y + 1) ? 0 : v;
    S.d[y * w + x] = pal[lv];
  }
  const tx = Math.floor(cx0 - 0.5);
  for (let y = Math.floor(hc * 0.7); y < hc + trunk; y++) {
    if (S.d[y * w + tx] && y < hc - 1) continue;
    S.d[y * w + tx] = PALU.trunk[y >= hc ? 2 : 1];
    if (w > 18 && y >= hc - 1) S.d[y * w + tx + 1] = PALU.trunk[1];
  }
  if (trunk > 1 && w > 14) { // a visible fork branch, like the photos' junipers
    S.d[(hc) * w + tx - 1] = PALU.trunk[2];
  }
  return S;
}
function grassTuft(rnd, w, h) {
  const S = canvas(w, h), n = 6 + Math.floor(rnd() * 6), pal = PALU.grass;
  for (let k = 0; k < n; k++) {
    const bx = w / 2 + (rnd() - 0.5) * w * 0.4, tx = bx + (rnd() - 0.5) * w * 0.9, th = h * (0.55 + rnd() * 0.45);
    const lv = 1 + Math.floor(rnd() * 4);
    const steps = Math.ceil(th);
    for (let s = 0; s <= steps; s++) {
      const t = s / steps, x = Math.round(bx + (tx - bx) * t * t), y = Math.round(h - 1 - th * t);
      if (x >= 0 && x < w && y >= 0 && y < h) S.d[y * w + x] = pal[t > 0.75 ? Math.min(4, lv + 1) : lv];
    }
  }
  return S;
}
function pear(rnd) {
  const w = 9 + Math.floor(rnd() * 4), h = 8 + Math.floor(rnd() * 3), S = canvas(w, h), pal = PALU.pear;
  const pads = [[w / 2, h - 3.2]];
  for (let k = 0; k < 3 + Math.floor(rnd() * 3); k++) { const p = pads[Math.floor(rnd() * pads.length)]; pads.push([p[0] + (rnd() - 0.5) * 5, p[1] - 2 - rnd() * 1.5]); }
  for (const [cx, cy] of pads) for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const d = ((x + 0.5 - cx) / 1.9) ** 2 + ((y + 0.5 - cy) / 2.4) ** 2;
    if (d < 1) S.d[y * w + x] = pal[d > 0.62 ? 1 : x + 0.5 < cx ? 4 : 3];
  }
  if (rnd() < 0.6) { const [cx, cy] = pads[pads.length - 1]; const x = Math.round(cx), y = Math.round(cy - 2.4); if (y >= 0 && x >= 0 && x < w) S.d[y * w + x] = u32(hex('#c8506a')); }
  return S;
}
function yucca(rnd) {
  const w = 13, h = 10 + Math.floor(rnd() * 3), S = canvas(w, h), pal = PALU.yucca, n = 11 + Math.floor(rnd() * 5);
  for (let k = 0; k < n; k++) {
    const a = Math.PI * (0.08 + 0.84 * rnd()), len = 4 + rnd() * (h - 4);
    for (let s = 0; s <= len; s++) {
      const x = Math.round(w / 2 - 0.5 + Math.cos(a) * s * 1.1), y = Math.round(h - 1 - Math.sin(a) * s);
      if (x >= 0 && x < w && y >= 0 && y < h) S.d[y * w + x] = pal[s > len - 1.5 ? 4 : Math.cos(a) > 0.2 ? 2 : 3];
    }
  }
  return S;
}
function boulder(rnd) {
  const w = 7 + Math.floor(rnd() * 7), hTop = Math.max(2, Math.round(w / 3)), hSide = 2 + Math.floor(rnd() * 4), h = hTop * 2 + hSide;
  const S = canvas(w, h), pal = PALU.stone, cx = w / 2;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const dx = Math.abs(x + 0.5 - cx) / cx;
    const topY = hTop * dx, botY = h - 1 - hTop * dx;
    if (y < topY || y > botY) continue;
    let lv = y < hTop * 2 - topY ? 4 : x + 0.5 < cx ? 3 : 1;
    if (rnd() < 0.12) lv = Math.max(0, lv - 1);
    if (y >= botY - 0.5) lv = 0;
    S.d[y * w + x] = pal[lv];
  }
  return S;
}
function snag(rnd) {
  const w = 13, h = 18, S = canvas(w, h), c1 = u32(hex('#9a9186')), c2 = u32(hex('#5e584f'));
  const line = (x0, y0, x1, y1, c) => { const n = Math.ceil(Math.hypot(x1 - x0, y1 - y0)); for (let s = 0; s <= n; s++) { const x = Math.round(x0 + ((x1 - x0) * s) / n), y = Math.round(y0 + ((y1 - y0) * s) / n); if (x >= 0 && y >= 0 && x < w && y < h) S.d[y * w + x] = c; } };
  line(6, 17, 6, 4, c1); line(7, 17, 7, 9, c2);
  for (let k = 0; k < 5; k++) { const y = 5 + Math.floor(rnd() * 9), dir = rnd() < 0.5 ? -1 : 1; line(6, y, 6 + dir * (2 + rnd() * 4), y - 2 - rnd() * 4, k % 2 ? c1 : c2); }
  return S;
}
function car(rnd, k) {
  const cols = ['#c0392b', '#e8e8e8', '#2e6fd0', '#e0c040', '#3a3a3a', '#7a8a96'];
  const body = u32(hex(cols[k % cols.length])), dark = u32(hex('#1a1a1e')), glass = u32(hex('#3b5566')), shade = u32(hex(cols[k % cols.length]).map((v) => v * 0.7));
  const rows = ['....GGGG......', '..GGGGGGGG....', 'BBBBBBBBBBBB..', 'BBBBBBBBBBBBSS', 'SSSSSSSSSSSSSS', '.KK......KK...'];
  const S = canvas(14, rows.length);
  rows.forEach((r, y) => [...r].forEach((ch, x) => { if (ch !== '.') S.d[y * 14 + x] = ch === 'G' ? glass : ch === 'B' ? body : ch === 'S' ? shade : dark; }));
  S.ax = 7; S.ay = rows.length - 1;
  return S;
}
function kiosk() {
  const rows = ['RRRRRRRRRR', 'RrrrrrrrrR', '.P.WWWW.P.', '.P.WWWW.P.', '.P.WWWW.P.', '.P......P.', '.P......P.', '.P......P.'];
  const C = { R: '#5a2e1c', r: '#7a4028', P: '#4a3426', W: '#d8c8a8' };
  const S = canvas(10, rows.length);
  rows.forEach((r, y) => [...r].forEach((ch, x) => { if (ch !== '.') S.d[y * 10 + x] = u32(hex(C[ch])); }));
  return S;
}
function flag() {
  const rows = ['PKWKWKW', 'PWKWKWK', 'PKWKWKW', 'P......', 'P......', 'P......', 'P......', 'P......', 'P......'];
  const C = { P: '#5a4a3e', K: '#202020', W: '#f4f4f4' };
  const S = canvas(7, rows.length);
  rows.forEach((r, y) => [...r].forEach((ch, x) => { if (ch !== '.') S.d[y * 7 + x] = u32(hex(C[ch])); }));
  S.ax = 0;
  return S;
}
export function makeSprites(seed = 4242) {
  const rnd = mulberry(seed);
  const K0 = [];
  for (let v = 0; v < SPRITE_VARIANTS[0]; v++) { const w = 13 + Math.floor(rnd() * 13); K0.push(blobTree(rnd, w, Math.round(w * (0.85 + rnd() * 0.3)), 2 + Math.floor(rnd() * 2), v % 3 === 2 ? PALU.juniperB : PALU.juniper, 'round')); }
  const K1 = [];
  for (let v = 0; v < SPRITE_VARIANTS[1]; v++) { const w = 13 + Math.floor(rnd() * 9); K1.push(blobTree(rnd, w, Math.round(w * (1.25 + rnd() * 0.35)), 3, PALU.pinyon, 'cone')); }
  const K2 = [];
  for (let v = 0; v < SPRITE_VARIANTS[2]; v++) { const w = 7 + Math.floor(rnd() * 8); K2.push(blobTree(rnd, w, Math.round(w * (0.55 + rnd() * 0.2)), 0, v % 2 ? PALU.manz : PALU.shrub, 'round')); }
  const K3 = [];
  for (let v = 0; v < SPRITE_VARIANTS[3]; v++) K3.push(grassTuft(rnd, 7 + Math.floor(rnd() * 5), 5 + Math.floor(rnd() * 4)));
  const K4 = [], K5 = [], K6 = [], K7 = [], K8 = [];
  for (let v = 0; v < SPRITE_VARIANTS[4]; v++) K4.push(pear(rnd));
  for (let v = 0; v < SPRITE_VARIANTS[5]; v++) K5.push(yucca(rnd));
  for (let v = 0; v < SPRITE_VARIANTS[6]; v++) K6.push(boulder(rnd));
  for (let v = 0; v < SPRITE_VARIANTS[7]; v++) K7.push(snag(rnd));
  for (let v = 0; v < SPRITE_VARIANTS[8]; v++) K8.push(car(rnd, v));
  return [K0, K1, K2, K3, K4, K5, K6, K7, K8, [kiosk()], [flag()]];
}

// ---------- chunk renderer ----------
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);
function shadeFloat(dha, dhb) {
  const ax = HALF, ay = -HALF, bx = -HALF, by = -HALF;
  let nx = ay * dhb - dha * by, ny = dha * bx - ax * dhb, nz = ax * by - ay * bx;
  if (nz < 0) { nx = -nx; ny = -ny; nz = -nz; }
  const lam = (nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2]) / Math.hypot(nx, ny, nz);
  return clamp((0.38 + 0.72 * Math.max(0, lam)) * 4 - 0.55, 0, 4);
}
function shadeLevel(dha, dhb) {
  // tile axes in metres: +gx = (HALF, -HALF, dha), +gy = (-HALF, -HALF, dhb)
  const ax = HALF, ay = -HALF, bx = -HALF, by = -HALF;
  let nx = ay * dhb - dha * by, ny = dha * bx - ax * dhb, nz = ax * by - ay * bx;
  if (nz < 0) { nx = -nx; ny = -ny; nz = -nz; }
  const lam = (nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2]) / Math.hypot(nx, ny, nz);
  return clamp(Math.round((0.38 + 0.72 * Math.max(0, lam)) * 4 - 0.55), 0, 4);
}

function renderTile(W, SP, cx, cy, CW, CH, out) {
  const X0 = cx * CW, Y0 = cy * CH, { i0, j0, NI, TI, TJ, HGpx, flatPx, tPark, tMat, tFeat, tBase, trailSegs, roadSegs, washSegs } = W;
  out.fill(BG);
  const put = (x, y, c) => { const xx = x - X0, yy = y - Y0; if (xx >= 0 && yy >= 0 && xx < CW && yy < CH) out[yy * CW + xx] = c; };
  const cornerPx = (t, i, j, k) => { // k: 0 N, 1 E, 2 S, 3 W
    const f = flatPx[t]; if (f !== -32768) return f;
    const c = j * NI + i;
    return HGpx[k === 0 ? c : k === 1 ? c + 1 : k === 2 ? c + NI + 1 : c + NI];
  };
  const sMin = Math.floor((Y0 - 16 - 80) / 8), sMax = Math.ceil((Y0 + CH + W.maxPx + 60) / 8);
  const dMin = Math.floor((X0 - 48) / 16), dMax = Math.ceil((X0 + CW + 48) / 16);
  const sprites = [];

  for (let s = sMin; s <= sMax; s++) {
    sprites.length = 0;
    for (let d = dMin; d <= dMax; d++) {
      if ((s + d) & 1) continue;
      const gi = (s + d) >> 1, gj = (s - d) >> 1, i = gi - i0, j = gj - j0;
      if (i < 0 || j < 0 || i >= TI - 1 || j >= TJ - 1) continue;
      const t = j * TI + i;
      const hN = cornerPx(t, i, j, 0), hE = cornerPx(t, i, j, 1), hS = cornerPx(t, i, j, 2), hW = cornerPx(t, i, j, 3);
      const Xn = d * 16, Yn = s * 8;
      const tSE = t + 1, tSW = t + TI;
      const nSE_N = cornerPx(tSE, i + 1, j, 0), nSE_W = cornerPx(tSE, i + 1, j, 3);
      const nSW_N = cornerPx(tSW, i, j + 1, 0), nSW_E = cornerPx(tSW, i, j + 1, 1);
      const top = Yn - Math.max(hN, hE, hS, hW);
      const bottom = Yn + 16 - Math.min(hS, hE, hW, nSE_W, nSW_E, nSE_N, nSW_N);
      if (top - 64 >= Y0 + CH || bottom < Y0) continue;
      if (W.SPR_KIND[t * 2] >= 0) sprites.push(t * 2);
      if (W.SPR_KIND[t * 2 + 1] >= 0) sprites.push(t * 2 + 1);
      if (top >= Y0 + CH) continue;

      const mat = tMat[t], feat = tFeat[t], ramp = R[MAT_RAMP[mat] || 'dirt'];
      const segs = trailSegs.get(t), rsegs = roadSegs.get(t), wsegs = washSegs.get(t);
      const wallSE = hE > nSE_N || hS > nSE_W, wallSW = hS > nSW_E || hW > nSW_N;
      const lvBack = shadeLevel((hE - hN + hS - hW) / (2 * K), (hW - hN + hS - hE) / (2 * K)); // one shade per tile
      const lvFront = lvBack;
      const isRock = mat === M_ROCK || mat === M_CAP;
      const smoothShade = flatPx[t] === -32768 && Math.max(hN, hE, hS, hW) - Math.min(hN, hE, hS, hW) > 2;

      // ---- top surface: back triangle (N,E,W) and front triangle (E,S,W)
      for (let tri = 0; tri < 2; tri++) {
        let H0, Ha, Hb, lv;
        if (tri === 0) { H0 = hN; Ha = hE - hN; Hb = hW - hN; lv = lvBack; }
        else { Ha = hS - hW; Hb = hS - hE; H0 = hE - Ha; lv = lvFront; }
        const den = 16 - Ha - Hb;
        if (den <= 0.5) continue; // faces away from the camera
        const ys = tri === 0 ? [Yn - hN, Yn + 8 - hE, Yn + 8 - hW] : [Yn + 8 - hE, Yn + 16 - hS, Yn + 8 - hW];
        const yA = Math.max(Y0, Math.floor(Math.min(...ys))), yB = Math.min(Y0 + CH - 1, Math.ceil(Math.max(...ys)));
        const xA = Math.max(X0, Xn - 16), xB = Math.min(X0 + CW - 1, Xn + 15);
        for (let y = yA; y <= yB; y++) for (let x = xA; x <= xB; x++) {
          const p = (x + 0.5 - Xn) / 16, yy = y + 0.5 - Yn;
          const a = (yy + H0 + (8 - Hb) * p) / den, b = a - p;
          if (tri === 0) { if (a < -0.001 || b < -0.001 || a + b > 1.001) continue; }
          else if (a > 1.001 || b > 1.001 || a + b < 0.999) continue;
          const tx = Math.floor((a - b) * 16 + 16), ty = Math.floor((a + b) * 8);
          const hs = ihash(gi, gj, tx * 31 + ty);
          let l = lv, col;
          if (smoothShade) { // bilinear corner shade, ordered dither between levels
            const c0 = j * NI + i, S = W.SHADE;
            const f = S[c0] * (1 - a) * (1 - b) + S[c0 + 1] * a * (1 - b) + S[c0 + NI + 1] * a * b + S[c0 + NI] * (1 - a) * b;
            l = Math.floor(f + BAYER[(y & 3) * 4 + (x & 3)]);
          }
          // path on the tile
          if (segs) {
            const gx = gi + a, gy = gj + b, d2 = segDist2(segs, (gx - gy) * HALF, -(gx + gy) * HALF);
            if (d2 < 1.15 * 1.15) {
              col = R.path[clamp(l + (d2 > 0.75 ? -1 : 0) + (hs < 0.08 ? 1 : hs > 0.94 ? -1 : 0), 0, 4)];
              put(x, y, col); continue;
            } else if (d2 < 1.45 * 1.45) { put(x, y, ramp[clamp(l - 1, 0, 4)]); continue; }
          }
          let pm = mat;
          if (tPark[t] === 2 && rsegs) { // road: asphalt, gravel shoulder, then ground
            const gx = gi + a, gy = gj + b, dd = Math.sqrt(segDist2(rsegs, (gx - gy) * HALF, -(gx + gy) * HALF));
            pm = dd < 4.5 ? M_ASPH : dd < 6.3 + 0.6 * ihash(x, y, 4) ? M_GRAVEL : M_DIRT;
          } else if (tPark[t] === 1) { // smooth lot edge: bilinear signed distance to the parking polygon
            const c0 = j * NI + i, SDP = W.SDPARK;
            const sd = SDP[c0] * (1 - a) * (1 - b) + SDP[c0 + 1] * a * (1 - b) + SDP[c0 + NI + 1] * a * b + SDP[c0 + NI] * (1 - a) * b;
            pm = sd > 0 ? M_PARK : sd > -2.5 ? M_GRAVEL : M_DIRT;
          }
          if (wsegs && !isRock && pm !== M_PARK && pm !== M_ASPH) { // dry wash: pale sandy bed with soft edges
            const gx = gi + a, gy = gj + b, dw = Math.sqrt(segDist2(wsegs, (gx - gy) * HALF, -(gx + gy) * HALF));
            if (dw < 2.6 && ihash(x, y, 9) > (dw - 1.4) / 1.2) {
              put(x, y, (hs < 0.12 ? R.dirt2 : R.wash)[clamp(l - 1 + (hs > 0.9 ? 1 : 0), 0, 4)]); continue;
            }
          }
          if (pm === M_ASPH || pm === M_PARK || pm === M_GRAVEL) {
            let c = (pm === M_GRAVEL ? R.gravel : R.asph)[clamp(l + (hs < 0.1 ? 1 : 0), 0, 4)];
            const gx = gi + a, gy = gj + b, e = (gx - gy) * HALF, n = -(gx + gy) * HALF;
            if (rsegs && pm === M_ASPH) {
              const dd = Math.sqrt(segDist2(rsegs, e, n));
              if (dd > 4.5 && dd < 6) c = R.gravel[clamp(l, 0, 4)];
              else if (dd > 3.6 && dd < 3.95) c = WHITE;
              else if (dd < 0.18) c = YELLOW;
            }
            if (pm === M_PARK && ((e % 3.2) + 3.2) % 3.2 < 0.28 && ((n % 12) + 12) % 12 > 1.5 && ((n % 12) + 12) % 12 < 6) c = WHITE;
            put(x, y, c); continue;
          }
          if (isRock) {
            const hm = (H0 + Ha * a + Hb * b) / K, rel = hm - tBase[t];
            if (mat === M_ROCK) {
              const band = Math.floor(rel / 9);
              const rp = feat === F_BUTTE ? R.rock : band % 3 === 1 ? R.worange : band % 5 === 3 ? R.wred : R.rock;
              if ((wallSE && a > 0.86) || (wallSW && b > 0.86)) l += 1;
              // thin bedding lines with a lit lip above them, wobbling a little
              const wob = rel + 0.6 * vnoise((gi + a) * 0.9, (gj + b) * 0.9, 21), fr = ((wob % 3) + 3) % 3;
              if (fr < 0.22) l -= 1; else if (fr < 0.45) l += 1;
              if (vnoise((gi + a) * 0.35, (gj + b) * 0.35, 41) > 0.72 && hs < 0.5) l -= 1; // varnish patches
              if (hs < 0.05) l -= 1; else if (hs > 0.97) l += 1;
              put(x, y, rp[clamp(l, 0, 4)]); continue;
            }
            if ((wallSE && a > 0.86) || (wallSW && b > 0.86)) l += 1; // rounded ledge lip
            if (hs < 0.05) l -= 1; else if (hs > 0.97) l += 1;
          } else {
            if (pm === M_DIRT || mat === M_SCRUB || mat === M_WOOD) {
              const c0 = j * NI + i, w00 = (1 - a) * (1 - b), w10 = a * (1 - b), w11 = a * b, w01 = (1 - a) * b;
              const pv = W.PATCH[c0] * w00 + W.PATCH[c0 + 1] * w10 + W.PATCH[c0 + NI + 1] * w11 + W.PATCH[c0 + NI] * w01;
              const wv = W.WOODV[c0] * w00 + W.WOODV[c0 + 1] * w10 + W.WOODV[c0 + NI + 1] * w11 + W.WOODV[c0 + NI] * w01;
              const dith = ihash(x, y, 3);
              const rp = wv > 0.55 + 0.4 * (dith - 0.5) ? R.wood : wv > 0.2 + 0.3 * (dith - 0.5) ? R.scrub : pv > 0.22 + 0.25 * (dith - 0.5) ? R.dirt2 : R.dirt;
              if (hs < 0.07) l += 1; else if (hs > 0.92) l -= 1;
              put(x, y, rp[clamp(l, 0, 4)]); continue;
            }
            if (hs < 0.07) l += 1; else if (hs > 0.92) l -= 1;
            if (mat === M_WOOD && hs > 0.8) l -= 1;
            if (mat === M_WASH && (ty + (tx >> 2)) % 5 === 0) l += 1;
          }
          put(x, y, ramp[clamp(l, 0, 4)]);
        }
      }

      // ---- walls on the two front edges
      const wall = (xFrom, xTo, gyA, gyB, hA, hB, nA, nB, sw) => {
        for (let x = Math.max(xFrom, X0); x < Math.min(xTo, X0 + CW); x++) {
          const tt = (x + 0.5 - xFrom) / (xTo - xFrom);
          const g = gyA + (gyB - gyA) * tt;
          const yTop = Math.round(g - (hA + (hB - hA) * tt)), yBot = Math.round(g - (nA + (nB - nA) * tt));
          if (yBot <= yTop) continue;
          const colN = vnoise(x * 0.23, feat * 7, 13), streak = ihash(x, feat, 5);
          for (let y = Math.max(yTop, Y0); y < Math.min(yBot, Y0 + CH); y++) {
            const hm = (g - y - 0.5) / K, rel = hm - tBase[t];
            let lv = sw ? 3 : 1, rr;
            const fromTop = (y - yTop) / K; // metres below the top of this wall
            if (feat === F_BUTTE && isRock) {
              rr = fromTop < 14 && mat === M_CAP ? R.cap : rel > 228 && rel < 231 ? R.wpale : R.worange;
              if (rr === R.worange && (rel % 23 + 23) % 23 < 1.6) lv -= 1; // thin bedding lines
              if (rr === R.worange && rel < 150) rr = R.wred;
              if (colN < 0.3) lv -= 1; else if (colN > 0.8) lv += 1;
              if (streak < 0.1) lv -= 1;
            } else if (isRock && feat === F_BELL && rel > 104) {
              rr = Math.floor(rel / 11) % 2 ? R.worange : R.wred;
              if (colN < 0.32) lv -= 1;
              if (streak < 0.12) lv -= 1;
            } else if (isRock) {
              const band = rel / 6, f = band - Math.floor(band);
              rr = Math.floor(band) % 3 === 2 ? R.worange : R.wred;
              if (feat === F_BELL && rel > 150) rr = R.worange;
              if (f < 0.16) lv -= 1; else if (f > 0.84) lv += 1;
              if (streak < 0.05) lv -= 1;
            } else rr = R.wdirt;
            if (y === yBot - 1) lv -= 1;
            put(x, y, rr[clamp(lv, 0, 4)]);
          }
        }
      };
      if (wallSW) wall(Xn - 16, Xn, Yn + 8, Yn + 16, hW, hS, nSW_N, nSW_E, true);
      if (wallSE) wall(Xn, Xn + 16, Yn + 16, Yn + 8, hS, hE, nSE_W, nSE_N, false);
    }
    // sprites on this diagonal, left to right
    for (const k of sprites) {
      const spr = SP[W.SPR_KIND[k]][W.SPR_VAR[k]];
      const ox = Math.round(W.SPR_X[k]) - spr.ax, oy = Math.round(W.SPR_Y[k]) - spr.ay;
      if (ox > X0 + CW || oy > Y0 + CH || ox + spr.w < X0 || oy + spr.h < Y0) continue;
      // soft shadow to the lower right
      const sw = spr.w * 0.5, sh = Math.max(1.5, spr.w * 0.16), scx = W.SPR_X[k] + spr.w * 0.18, scy = W.SPR_Y[k] + 0.5;
      if (W.SPR_KIND[k] !== 3) for (let y = Math.floor(scy - sh); y <= Math.ceil(scy + sh); y++) for (let x = Math.floor(scx - sw); x <= Math.ceil(scx + sw); x++) {
        if (((x + 0.5 - scx) / sw) ** 2 + ((y + 0.5 - scy) / sh) ** 2 > 1) continue;
        const xx = x - X0, yy = y - Y0; if (xx < 0 || yy < 0 || xx >= CW || yy >= CH) continue;
        const v = out[yy * CW + xx];
        out[yy * CW + xx] = (0xff000000 | ((((v >>> 16) & 255) * 0.72) << 16) | ((((v >>> 8) & 255) * 0.72) << 8) | ((v & 255) * 0.72)) >>> 0;
      }
      for (let y = 0; y < spr.h; y++) for (let x = 0; x < spr.w; x++) {
        const c = spr.d[y * spr.w + x]; if (c) put(ox + x, oy + y, c);
      }
    }
  }
  return out;
}

// ---------- auto-zoom profile ----------
// For every trail sample: how far (in world px, from the arrow) the nearby landmark reaches,
// horizontally (hx) and vertically (hy), counting rock tiles within reach metres of the trail
// point, from cliff top down to cliff base. 0 where no landmark is near. The app turns this into
// a view width for its screen shape.
export function zoomProfile(W, reach = 420) {
  const pts = [];
  for (let j = 0; j < W.TJ; j++) for (let i = 0; i < W.TI; i++) {
    const t = j * W.TI + i, f = W.tFeat[t], m = W.tMat[t];
    if (!(f === 1 || f === 2) || !(m === 6 || m === 7)) continue;
    const gx = i + W.i0 + 0.5, gy = j + W.j0 + 0.5, c = j * W.NI + i;
    const h = Number.isNaN(W.tFlat[t]) ? W.HG[c] : W.tFlat[t];
    if (h - W.tBase[t] < 4) continue; // low slickrock edges are not what we want to show
    const yBase = (gx + gy) * 8 - W.tBase[t] * K;
    // the base and the lower 120 m of a face are enough to recognise it
    pts.push((gx - gy) * HALF, -(gx + gy) * HALF, (gx - gy) * 16, Math.max((gx + gy) * 8 - h * K, yBase - 120 * K), yBase);
  }
  const s = W.samples, n = s.a.length, STEP = 10;
  const hx = new Float32Array(n), hy = new Float32Array(n);
  const r2 = reach * reach;
  for (let k = 0; k < n; k += STEP) {
    const sx = s.x[k], sy = s.y[k];
    // ground position of the sample from its screen x and the flat part of y is not stored,
    // so measure reach on screen: east-west px / PX, north-south px / (PX / 2)
    let ax = 0, ay = 0, cnt = 0;
    for (let p = 0; p < pts.length; p += 5) {
      const dxm = (pts[p + 2] - sx) / PX, dym = (pts[p + 4] - sy) / (PX / 2);
      if (dxm * dxm + dym * dym > r2) continue;
      cnt++;
      ax = Math.max(ax, Math.abs(pts[p + 2] - sx));
      if (Math.abs(dxm) < 220) ay = Math.max(ay, Math.abs(pts[p + 3] - sy), Math.abs(pts[p + 4] - sy));
    }
    if (cnt < 40) ax = ay = 0;
    for (let q = k; q < Math.min(n, k + STEP); q++) { hx[q] = ax; hy[q] = ay; }
  }
  return { hx, hy };
}

// One 256x256 chunk. lod 0: full resolution. lod L: a (256 << L) world-px square averaged
// down to 256x256, for far zoom.
const lodTmp = new Uint32Array(CHUNK * CHUNK);
export function renderChunk(W, SP, cx, cy, CW, CH, out, lod = 0) {
  if (!lod) return renderTile(W, SP, cx, cy, CW, CH, out);
  const n = 1 << lod, H = CHUNK / n, A = n * n, tmp = lodTmp;
  for (let qy = 0; qy < n; qy++) for (let qx = 0; qx < n; qx++) {
    renderTile(W, SP, cx * n + qx, cy * n + qy, CHUNK, CHUNK, tmp);
    for (let y = 0; y < H; y++) for (let x = 0; x < H; x++) {
      let r = 0, g = 0, b = 0;
      for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
        const v = tmp[(n * y + j) * CHUNK + n * x + i];
        r += v & 255; g += (v >> 8) & 255; b += (v >> 16) & 255;
      }
      out[(qy * H + y) * CHUNK + qx * H + x] = (255 << 24 | Math.round(b / A) << 16 | Math.round(g / A) << 8 | Math.round(r / A)) >>> 0;
    }
  }
}

// Share image: the whole-loop overview, cropped to the loop and scaled up by a whole number,
// with the part run in blue and (unless the run has ended) the arrow.
let shareScene = null;
export function shareMap(W, SP, data, { dist, showArrow }) {
  if (!shareScene) shareScene = buildScene(data, 360, 360, { heightFactor: 1.1 });
  const scene = shareScene, SW = scene.width, SH = scene.height;
  let [x0, y0, x1, y1] = scene.loopBox;
  x0 = Math.max(0, x0 - 14); x1 = Math.min(SW, x1 + 15); y0 = Math.max(0, y0 - 14); y1 = Math.min(SH, y1 + 14);
  const cw = x1 - x0, ch = y1 - y0, k = Math.max(1, Math.floor(1080 / cw)), w = cw * k, h = ch * k;
  const over = new Uint8ClampedArray(SW * SH * 4);
  drawOverlay(scene, over, dist, showArrow);
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const s = ((y0 + Math.floor(y / k)) * SW + x0 + Math.floor(x / k)) * 4, src = over[s + 3] ? over : scene.pixels, o = (y * w + x) * 4;
    px[o] = src[s]; px[o + 1] = src[s + 1]; px[o + 2] = src[s + 2]; px[o + 3] = 255;
  }
  return { w, h, pixels: px };
}
