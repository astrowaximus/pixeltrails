// Whole-loop overview (used for the Share image) plus shared terrain helpers.
// Isometric pixel-art scenery for the loop. Pure JS, no DOM, so it also runs in Node.
// Terrain is generated from the OSM rock/cliff/wash polygons in data/trail.json and
// rendered once with a column ("voxel space") renderer into a low-resolution buffer.

const RAD = Math.PI / 180;
export const clamp = (x, a = 0, b = 1) => (x < a ? a : x > b ? b : x);
export const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };

export function hash2(x, y, seed) {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 982451653)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
export function vnoise(x, y, seed) {
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = hash2(xi, yi, seed), b = hash2(xi + 1, yi, seed), c = hash2(xi, yi + 1, seed), d = hash2(xi + 1, yi + 1, seed);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
export function fbm(x, y, seed, oct = 4) {
  let s = 0, amp = 0.5, f = 1, norm = 0;
  for (let i = 0; i < oct; i++) { s += amp * vnoise(x * f, y * f, seed + i * 17); norm += amp; amp *= 0.5; f *= 2.03; }
  return (s / norm) * 2 - 1;
}
export function terrace(h, step) {
  if (h <= 0) return h;
  const q = h / step, fl = Math.floor(q);
  return (fl + smooth(0.62, 1, q - fl)) * step;
}
export function mulberry(seed) {
  return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// ---------- palette ----------
const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const RAMPS = [
  ['#7a321c', '#9a4224', '#b4552d', '#c96a3b', '#da8752'], // 0 dirt
  ['#86391f', '#a64b2a', '#c06135', '#d27a48', '#e29a66'], // 1 light dirt
  ['#80402a', '#a05235', '#bb6a43', '#cd8254', '#dc9a68'], // 2 wash sand
  ['#3d4528', '#4f5a31', '#66733d', '#7f8c4c', '#9aa560'], // 3 sage scrub
  ['#22301c', '#2d4024', '#3c532d', '#4e6a38', '#648444'], // 4 juniper ground
  ['#5a1d10', '#7a2915', '#9a361b', '#b84724', '#cf5d31'], // 5 red rock
  ['#6e2d12', '#934018', '#b5561f', '#d0702b', '#e48d40'], // 6 orange rock
  ['#7d4430', '#a05a3e', '#c0744f', '#d88f66', '#e8ab82'], // 7 salmon rock
  ['#4a170d', '#641f11', '#7f2a17', '#99371e', '#b04626'], // 8 deep red rock
  ['#7c6450', '#9e8268', '#bea183', '#d6bc9b', '#e9d5b6'], // 9 cream cap rock
  ['#7f5034', '#a36a45', '#c48558', '#dba06c', '#ebbb87'], // 10 buff rock
  ['#2f2f35', '#3d3d45', '#4b4b55', '#5a5a66', '#6a6a76'], // 11 asphalt
  ['#6e5a4a', '#8a7360', '#a48c76', '#bba38b', '#cfb9a0'], // 12 gravel
].map((r) => r.map(hex));
const STRATA = [5, 6, 5, 8, 7, 5, 6, 5, 10, 8];
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);

export const COLORS = {
  trail: hex('#f2d9b0'), trailEdge: hex('#c99e72'),
  run: hex('#5fa8ff'), runEdge: hex('#1f5fd6'),
  arrow: hex('#ffffff'), arrowEdge: hex('#1b1020'),
};

// ---------- sprites (hand-made pixel art) ----------
const SPR_COL = {
  G: '#6f9048', g: '#4d6b34', d: '#2f4624', k: '#1f2f19', t: '#4a2e1c',
  S: '#a3ad66', s: '#7c8a49', z: '#56623a',
  Y: '#efd98a', y: '#d2b25a', w: '#a8873e',
  P: '#8db35c', p: '#5d8a3e', q: '#3f6a2c', f: '#e0607a',
  A: '#b7c48a', a: '#7f9460', b: '#5b6e45',
  R: '#b06a4a', r: '#8a4a32', x: '#5e2e1e',
  W: '#ffffff', K: '#202020', L: '#6a5a50', C: '#d64040', B: '#3a6fd0', V: '#e8d060', E: '#e8e8e8', N: '#50505a',
};
const SPRITES = {
  juniper: ['.GGg.', 'GGggd', 'Gggdd', '.gddk', '..t..'],
  juniperS: ['.Gg.', 'Gggd', '.gdk', '..t.'],
  juniperT: ['..G..', '.GGg.', '.Ggd.', 'GGggd', '.ggdk', '.gdd.', '..t..'],
  bush: ['.Ss.', 'Sssz'],
  bushS: ['Ss', 'sz'],
  grass: ['Y.y', 'yYw'],
  grassS: ['y.Y', '.w.'],
  pear: ['.Pf', 'Ppq', 'pq.'],
  agave: ['A.a.A', '.AaA.', 'b.a.b'],
  boulder: ['.Rr', 'Rrx'],
  carR: ['CCC', 'NKN'], carB: ['BBB', 'NKN'], carW: ['EEE', 'NKN'], carY: ['VVV', 'NKN'],
  flag: ['KWKW', 'WKWK', 'KWKW', 'L...', 'L...', 'L...'],
};
const SPR = {};
for (const [k, rows] of Object.entries(SPRITES)) {
  const px = [];
  rows.forEach((row, y) => [...row].forEach((c, x) => { if (c !== '.') px.push([x, y, hex(SPR_COL[c])]); }));
  SPR[k] = { w: rows[0].length, h: rows.length, px };
}

// ---------- geometry ----------
export function haversine(a, b) {
  const la1 = a[0] * RAD, la2 = b[0] * RAD, dla = la2 - la1, dlo = (b[1] - a[1]) * RAD;
  const h = Math.sin(dla / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dlo / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.sqrt(h));
}
export function routeLength(route) {
  let L = 0;
  for (let i = 1; i < route.length; i++) L += haversine(route[i - 1], route[i]);
  return L;
}

export function rasterPolygon(G, ring, out, val) {
  const xs = ring.map((p) => (p[0] - G.e0) / G.cs - 0.5), ys = ring.map((p) => (p[1] - G.n0) / G.cs - 0.5);
  const y0 = Math.max(0, Math.floor(Math.min(...ys))), y1 = Math.min(G.gh - 1, Math.ceil(Math.max(...ys)));
  const hits = [];
  for (let gy = y0; gy <= y1; gy++) {
    hits.length = 0;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      if ((ys[i] > gy) !== (ys[j] > gy)) hits.push(xs[i] + ((gy - ys[i]) / (ys[j] - ys[i])) * (xs[j] - xs[i]));
    }
    hits.sort((a, b) => a - b);
    for (let k = 0; k + 1 < hits.length; k += 2) {
      const a = Math.max(0, Math.ceil(hits[k])), b = Math.min(G.gw - 1, Math.floor(hits[k + 1]));
      for (let gx = a; gx <= b; gx++) out[gy * G.gw + gx] = val;
    }
  }
}
export function rasterLine(G, pts, out, val) {
  for (let i = 1; i < pts.length; i++) {
    const [e1, n1] = pts[i - 1], [e2, n2] = pts[i];
    const steps = Math.max(1, Math.ceil(Math.hypot(e2 - e1, n2 - n1) / (G.cs * 0.5)));
    for (let k = 0; k <= steps; k++) {
      const t = k / steps;
      const gx = Math.floor((e1 + (e2 - e1) * t - G.e0) / G.cs), gy = Math.floor((n1 + (n2 - n1) * t - G.n0) / G.cs);
      if (gx >= 0 && gy >= 0 && gx < G.gw && gy < G.gh) out[gy * G.gw + gx] = val;
    }
  }
}
// Two-pass chamfer distance (metres) to the nearest cell where feature[i] === want.
export function distanceField(G, feature, want = 1) {
  const { gw, gh } = G, N = gw * gh, d = new Float32Array(N), R2 = Math.SQRT2;
  for (let i = 0; i < N; i++) d[i] = feature[i] === want ? 0 : 1e7;
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
    const i = y * gw + x; let v = d[i]; if (v === 0) continue;
    if (x > 0 && d[i - 1] + 1 < v) v = d[i - 1] + 1;
    if (y > 0) {
      if (d[i - gw] + 1 < v) v = d[i - gw] + 1;
      if (x > 0 && d[i - gw - 1] + R2 < v) v = d[i - gw - 1] + R2;
      if (x < gw - 1 && d[i - gw + 1] + R2 < v) v = d[i - gw + 1] + R2;
    }
    d[i] = v;
  }
  for (let y = gh - 1; y >= 0; y--) for (let x = gw - 1; x >= 0; x--) {
    const i = y * gw + x; let v = d[i]; if (v === 0) continue;
    if (x < gw - 1 && d[i + 1] + 1 < v) v = d[i + 1] + 1;
    if (y < gh - 1) {
      if (d[i + gw] + 1 < v) v = d[i + gw] + 1;
      if (x < gw - 1 && d[i + gw + 1] + R2 < v) v = d[i + gw + 1] + R2;
      if (x > 0 && d[i + gw - 1] + R2 < v) v = d[i + gw - 1] + R2;
    }
    d[i] = v;
  }
  for (let i = 0; i < N; i++) d[i] *= G.cs;
  return d;
}
export function signedField(G, rings) {
  const m = new Uint8Array(G.gw * G.gh);
  for (const r of rings) rasterPolygon(G, r, m, 1);
  const din = distanceField(G, m, 0), dout = distanceField(G, m, 1), sd = new Float32Array(m.length);
  for (let i = 0; i < m.length; i++) sd[i] = m[i] ? din[i] - G.cs / 2 : -(dout[i] - G.cs / 2);
  return sd;
}

// ---------- scene ----------
// Builds the static scenery for a BW x BH pixel buffer. Returns the RGBA pixels plus the
// trail rasterisation used to draw progress on top.
export function buildScene(data, BW, BH, opts = {}) {
  const HF = opts.heightFactor ?? 1.0; // vertical scale of the 2:1 dimetric view
  const phi = (opts.azimuth ?? 0) * RAD; // camera looks towards this bearing (0 = north)
  const route = data.route;
  let lat0 = 0, lon0 = 0;
  for (const p of route) { lat0 += p[0]; lon0 += p[1]; }
  lat0 /= route.length; lon0 /= route.length;
  const KX = 111320 * Math.cos(lat0 * RAD), KY = 110950;
  const L = (p) => [(p[1] - lon0) * KX, (p[0] - lat0) * KY];
  const fe = Math.sin(phi), fn = Math.cos(phi), re = Math.cos(phi), rn = -Math.sin(phi);
  const toU = (e, n) => e * re + n * rn, toV = (e, n) => e * fe + n * fn;

  // route in local metres, with along-track distance from haversine
  const rl = route.map(L), along = [0];
  for (let i = 1; i < route.length; i++) along.push(along[i - 1] + haversine(route[i - 1], route[i]));
  const total = along[along.length - 1];

  // fit the loop to the buffer width (and height if needed)
  let u0 = 1e9, u1 = -1e9, v0 = 1e9, v1 = -1e9;
  for (const [e, n] of rl) { const u = toU(e, n), v = toV(e, n); u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
  const MAXH = 360;
  const margin = opts.margin ?? 16;
  const s = Math.min((BW - 2 * margin) / (u1 - u0), (BH - 2 * margin) / ((v1 - v0) / 2 + 220 * HF));
  const uc = (u0 + u1) / 2, vc = (v0 + v1) / 2;
  // centre vertically between the lowest point of the loop and the top of the butte
  const topV = Math.max(v1, vc), topH = 330;
  const yLow = -s * ((v0 - vc) / 2), yHigh = -s * ((Math.min(v1, topV) - vc) / 2 + topH * HF * 0.5);
  const cx = BW / 2, cy = BH / 2 - (yLow + Math.min(yHigh, -s * ((v1 - vc) / 2))) / 2;
  const sx = (u) => cx + s * (u - uc);
  const sy = (v, h) => cy - s * ((v - vc) / 2 + h * HF);

  // visible world rectangle in (u,v), then grid in (e,n)
  const uA = uc + (0 - cx) / s - 40, uB = uc + (BW - cx) / s + 40;
  const vNear = vc + (2 * (cy - BH)) / s - 60, vFar = vc + (2 * cy) / s + 60;
  const corners = [[uA, vNear], [uB, vNear], [uA, vFar], [uB, vFar]].map(([u, v]) => [u * re + v * fe, u * rn + v * fn]);
  const eMin = Math.min(...corners.map((c) => c[0])), eMax = Math.max(...corners.map((c) => c[0]));
  const nMin = Math.min(...corners.map((c) => c[1])), nMax = Math.max(...corners.map((c) => c[1]));
  const cs = Math.max(4, Math.sqrt(((eMax - eMin) * (nMax - nMin)) / 6e5));
  const G = { e0: eMin, n0: nMin, cs, gw: Math.ceil((eMax - eMin) / cs) + 1, gh: Math.ceil((nMax - nMin) / cs) + 1 };
  const N = G.gw * G.gh;

  const rocks = data.rocks || [];
  const ringsOf = (kind) => rocks.filter((r) => r.kind === kind).map((r) => r.ring.map(L));
  const sdBell = signedField(G, ringsOf('bell'));
  const sdButte = signedField(G, ringsOf('butte'));
  const sdCliff = signedField(G, (data.cliffs || []).map((c) => c.ring.map(L)));
  const sdSmall = signedField(G, ringsOf('small'));
  const tmp = new Uint8Array(N);
  rasterLine(G, rl, tmp, 1);
  const dTrail = distanceField(G, tmp, 1);
  tmp.fill(0);
  for (const w of data.washes || []) rasterLine(G, w.map(L), tmp, 1);
  const dWash = distanceField(G, tmp, 1);
  tmp.fill(0);
  for (const r of data.roads || []) rasterLine(G, r.map(L), tmp, 1);
  const dRoad = distanceField(G, tmp, 1);
  const park = new Uint8Array(N);
  for (const p of data.parking || []) rasterPolygon(G, p.ring.map(L), park, 1);
  const dPark = distanceField(G, park, 1);
  const veg = new Uint8Array(N);
  for (const v of data.veg || []) rasterPolygon(G, v.ring.map(L), veg, v.kind === 'wood' ? 2 : 1);

  const peak = (name) => (data.peaks || []).find((p) => p.name === name);
  const pk = (p) => (p ? L([p.lat, p.lon]) : [1e9, 1e9]);
  const bellTop = pk(peak('Bell Rock')), butteTop = pk(peak('Courthouse Butte'));
  const butteEast = pk(peak('Courthouse Butte east summit')), babyBell = pk(peak('Baby Bell Rock'));

  // heights + per-cell material
  const H = new Float32Array(N), M = new Float32Array(N), FEAT = new Uint8Array(N), BASE = new Float32Array(N);
  for (let gy = 0; gy < G.gh; gy++) {
    const n = G.n0 + (gy + 0.5) * cs;
    for (let gx = 0; gx < G.gw; gx++) {
      const i = gy * G.gw + gx, e = G.e0 + (gx + 0.5) * cs;
      const nA = fbm(e / 700, n / 700, 1, 3), nB = fbm(e / 170, n / 170, 2, 3), nC = fbm(e / 45, n / 45, 3, 3);
      const flat = smooth(0, 30, Math.min(dRoad[i] - 8, dPark[i]));
      let base = (7 * nA + 2.5 * nB - 2.4 * (1 - smooth(0, 14, dWash[i]))) * flat;
      let mb = 0, mc = 0, ms = 0;
      if (sdBell[i] > -160) {
        const r = Math.hypot(e - bellTop[0], n - bellTop[1]);
        const skirt = 36 * smooth(-80, 70, sdBell[i] + 14 * nC);
        const ang = Math.atan2(n - bellTop[1], e - bellTop[0]);
        const rr = r * (1 + 0.12 * Math.sin(3 * ang + 1) + 0.06 * Math.sin(5 * ang));
        const cone = (150 * Math.exp(-((rr / 135) ** 2)) + 22 * Math.exp(-((r / 30) ** 2))) * smooth(-35, 45, sdBell[i] + 10 * nC);
        mb = terrace(Math.max(skirt, cone) + 2 * nC, 9);
      }
      if (sdButte[i] > -200) {
        const r1 = Math.hypot(e - butteTop[0], n - butteTop[1]), r2 = Math.hypot(e - butteEast[0], n - butteEast[1]);
        const apron = 50 * smooth(-140, 50, sdButte[i] + 25 * nB);
        const slope = 45 * smooth(0, 100, sdButte[i] + 15 * nC);
        const cliff = 135 * smooth(-6, 14, sdCliff[i] + 8 * nC);
        const top = 45 * smooth(14, 170, sdCliff[i]) * (0.7 + 0.3 * nB);
        const peaks = (40 * Math.exp(-((r1 / 85) ** 2)) + 26 * Math.exp(-((r2 / 70) ** 2))) * smooth(-40, 40, sdButte[i]);
        mc = terrace(apron + slope + cliff + top + peaks + 2 * nC, 11);
      }
      if (sdSmall[i] > -70) {
        const rb = Math.hypot(e - babyBell[0], n - babyBell[1]);
        ms = terrace(30 * smooth(-30, 40, sdSmall[i] + 10 * nC) + 24 * Math.exp(-((rb / 55) ** 2)), 8);
      }
      const corridor = smooth(9, 55, dTrail[i]) * flat;
      const m = (mb + mc + ms) * corridor;
      H[i] = base + m; M[i] = m; BASE[i] = base;
      FEAT[i] = mc > mb && mc > ms ? 2 : mb > ms ? 1 : ms > 0 ? 3 : 0;
    }
  }
  const cell = (e, n) => {
    const gx = clamp(Math.floor((e - G.e0) / cs), 0, G.gw - 1), gy = clamp(Math.floor((n - G.n0) / cs), 0, G.gh - 1);
    return gy * G.gw + gx;
  };
  const height = (e, n) => {
    let fx = (e - G.e0) / cs - 0.5, fy = (n - G.n0) / cs - 0.5;
    fx = clamp(fx, 0, G.gw - 1.001); fy = clamp(fy, 0, G.gh - 1.001);
    const x = Math.floor(fx), y = Math.floor(fy), tx = fx - x, ty = fy - y, i = y * G.gw + x;
    return (H[i] * (1 - tx) + H[i + 1] * tx) * (1 - ty) + (H[i + G.gw] * (1 - tx) + H[i + G.gw + 1] * tx) * ty;
  };

  // material per cell (before lighting); rock layers are chosen per pixel from height
  const MAT = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    const gx = i % G.gw, gy = (i / G.gw) | 0;
    let mat = 0;
    const r = hash2(gx, gy, 7);
    if (park[i]) mat = 11;
    else if (dRoad[i] < 7) mat = 11;
    else if (dRoad[i] < 10 || dPark[i] < 6) mat = 12;
    else if (M[i] > 5 && (sdBell[i] > -30 || sdButte[i] > -30 || sdSmall[i] > -20)) mat = 255; // rock
    else if (dWash[i] < 3.5) mat = 2;
    else if (veg[i] === 2) mat = r < 0.45 ? 4 : r < 0.65 ? 3 : 0;
    else if (veg[i] === 1) mat = r < 0.35 ? 3 : 0;
    else {
      const p = fbm((G.e0 + gx * cs) / 90, (G.n0 + gy * cs) / 90, 11, 2);
      mat = p > 0.25 ? 1 : r < 0.06 ? 3 : 0;
    }
    MAT[i] = mat;
  }

  // light: from screen-left, a bit towards the viewer, and above
  let Lu = -0.55, Lv = -0.45, Lz = 0.7;
  const ln = Math.hypot(Lu, Lv, Lz); Lu /= ln; Lv /= ln; Lz /= ln;
  const grad = (e, n) => {
    const d = cs;
    const he = (height(e + d, n) - height(e - d, n)) / (2 * d), hn = (height(e, n + d) - height(e, n - d)) / (2 * d);
    return [he * re + hn * rn, he * fe + hn * fn]; // dh/du, dh/dv
  };

  // ---- column renderer ----
  const P = BW * BH;
  const depth = new Float32Array(P).fill(1e9);
  const ramp = new Uint8Array(P), level = new Uint8Array(P), isRock = new Uint8Array(P);
  const dv = Math.min(3, 0.4 / s);
  for (let X = 0; X < BW; X++) {
    const u = uc + (X + 0.5 - cx) / s;
    let ymin = BH;
    for (let v = vNear; v < vFar; v += dv) {
      const e = u * re + v * fe, n = u * rn + v * fn;
      const h = height(e, n);
      const Y = Math.ceil(sy(v, h) - 0.5);
      if (Y < ymin) {
        const ci = cell(e, n);
        const [gu, gv] = grad(e, n);
        const mat = MAT[ci];
        const base = BASE[ci];
        for (let y = Math.max(Y, 0); y < ymin; y++) {
          const p = y * BW + X;
          depth[p] = v;
          const wall = y > Y;
          const hy = wall ? ((cy - y) / s - (v - vc) / 2) / HF : h;
          let lam;
          if (wall) { const wu = -0.35 * gu, nl = Math.hypot(wu, 1, 0.25); lam = (wu * Lu - Lv + 0.25 * Lz) / nl; } // riser facing the viewer
          else lam = (-gu * Lu - gv * Lv + Lz) / Math.hypot(gu, gv, 1);
          let r = mat, rock = 0;
          const steep = !wall && Math.hypot(gu, gv) > 1.1 && M[ci] > 3;
          if (mat === 255 || ((wall || steep) && M[ci] > 3)) {
            rock = 1;
            const rel = hy - base;
            const feat = FEAT[ci];
            const band = Math.floor((hy + 3 * vnoise(e / 40, n / 40, 5)) / 9);
            r = STRATA[((band % STRATA.length) + STRATA.length) % STRATA.length];
            if (feat === 2 && rel > 262) r = 9;
            else if (feat === 2 && rel > 238) r = 10;
            else if (feat === 1 && rel > 150) r = 10;
          }
          const I = 0.3 + 0.8 * Math.max(0, lam);
          let lv = Math.floor(I * 4 - 0.35 + BAYER[(y & 3) * 4 + (X & 3)]);
          if (!rock && (mat === 0 || mat === 1)) { // sparse pebbles / darker specks in the dirt
            const hsh = hash2(Math.floor(e / 4), Math.floor(n / 4), 21);
            if (hsh < 0.05) lv += 1; else if (hsh > 0.96) lv -= 1;
          }
          ramp[p] = r; level[p] = clamp(lv, 0, 4); isRock[p] = rock;
        }
        ymin = Math.max(Y, 0);
        if (ymin <= 0) break;
      }
    }
  }
  // silhouette outlines where nearer terrain stands in front of farther terrain
  for (let y = 1; y < BH; y++) for (let x = 0; x < BW; x++) {
    const p = y * BW + x;
    if (!isRock[p]) continue;
    if (depth[p - BW] - depth[p] > 45) level[p] = Math.max(0, level[p] - 2);
    else if ((x > 0 && depth[p - 1] - depth[p] > 70) || (x < BW - 1 && depth[p + 1] - depth[p] > 70)) level[p] = Math.max(0, level[p] - 1);
  }

  // ---- colorise ----
  const img = new Uint8ClampedArray(P * 4);
  const put = (p, c, a = 255) => { img[p * 4] = c[0]; img[p * 4 + 1] = c[1]; img[p * 4 + 2] = c[2]; img[p * 4 + 3] = a; };
  for (let p = 0; p < P; p++) put(p, RAMPS[ramp[p]][level[p]]);

  const project = (e, n, h) => [sx(toU(e, n)), sy(toV(e, n), h), toV(e, n)];

  // ---- trail samples (every 2 m) ----
  const samples = []; // [x, y, along, v, e, n]
  for (let i = 1; i < rl.length; i++) {
    const [e1, n1] = rl[i - 1], [e2, n2] = rl[i];
    const seg = along[i] - along[i - 1];
    const k = Math.max(1, Math.ceil(seg / 2));
    for (let j = i === 1 ? 0 : 1; j <= k; j++) {
      const t = j / k, e = e1 + (e2 - e1) * t, n = n1 + (n2 - n1) * t;
      const [x, y, v] = project(e, n, height(e, n));
      samples.push([x, y, along[i - 1] + seg * t, v, e, n]);
    }
  }
  const trailPix = [], trailAlong = [], trailHidden = [], trailRow = [];
  let last = -1;
  for (const [x, y, a, v] of samples) {
    const X = Math.floor(x), Y = Math.floor(y);
    if (X < 0 || Y < 0 || X >= BW || Y >= BH - 1) continue;
    const p = Y * BW + X;
    if (p === last) continue;
    last = p;
    const hidden = depth[p] < v - 30 ? 1 : 0;
    trailPix.push(p); trailAlong.push(a); trailHidden.push(hidden); trailRow.push(0);
    trailPix.push(p + BW); trailAlong.push(a); trailHidden.push(hidden); trailRow.push(1);
  }

  // ---- sprites ----
  const rnd = mulberry(1234);
  const sprites = []; // [x, y, v, sprite]
  const spacing = 9;
  const uS = uA, uE = uB;
  for (let v = vNear; v < vFar; v += spacing) {
    for (let u = uS; u < uE; u += spacing) {
      const uu = u + (rnd() - 0.5) * spacing, vv = v + (rnd() - 0.5) * spacing;
      const e = uu * re + vv * fe, n = uu * rn + vv * fn;
      const ci = cell(e, n);
      if (dTrail[ci] < 10 || dRoad[ci] < 12 || dPark[ci] < 8) continue;
      const mat = MAT[ci];
      const [gu, gv] = grad(e, n);
      const slope = Math.hypot(gu, gv);
      const r = rnd();
      let kind = null;
      if (mat === 255) {
        if (slope < 0.35) kind = r < 0.006 ? 'juniperS' : r < 0.012 ? 'bushS' : null;
      } else if (mat === 2) kind = r < 0.03 ? 'grass' : r < 0.05 ? 'bush' : r < 0.056 ? 'juniper' : null;
      else if (veg[ci] === 2) kind = r < 0.035 ? 'juniper' : r < 0.05 ? 'juniperT' : r < 0.07 ? 'bush' : r < 0.075 ? 'pear' : null;
      else if (veg[ci] === 1) kind = r < 0.012 ? 'juniper' : r < 0.045 ? 'bush' : r < 0.055 ? 'grass' : r < 0.06 ? 'pear' : r < 0.063 ? 'agave' : null;
      else if (mat !== 11 && mat !== 12) kind = r < 0.004 ? 'juniper' : r < 0.006 ? 'juniperS' : r < 0.014 ? 'bushS' : r < 0.025 ? 'grassS' : r < 0.029 ? 'grass' : r < 0.032 ? 'pear' : r < 0.034 ? 'agave' : r < 0.036 ? 'boulder' : null;
      if (!kind || slope > 0.9) continue;
      const [x, y, vs] = project(e, n, height(e, n));
      if (x < -6 || x > BW + 6 || y < -2 || y > BH + 8) continue;
      sprites.push([x, y, vs, kind]);
    }
  }
  // cars in the trailhead parking lot
  for (const p of data.parking || []) {
    const ring = p.ring.map(L);
    let ce = 0, cn = 0; for (const [e, n] of ring) { ce += e; cn += n; } ce /= ring.length; cn /= ring.length;
    const cars = ['carR', 'carW', 'carB', 'carY', 'carW'];
    cars.forEach((c, k) => {
      const e = ce + (k - 2) * 14, n = cn + ((k % 2) * 2 - 1) * 8;
      const [x, y, vs] = project(e, n, height(e, n));
      sprites.push([x, y, vs - 5, c]);
    });
  }
  sprites.sort((a, b) => b[2] - a[2]);
  const drawSprite = (spr, x, y, v, shadow) => {
    const ox = Math.round(x - spr.w / 2), oy = Math.round(y - spr.h + 1);
    if (shadow) {
      for (const [px, py] of spr.px) {
        const X = ox + px + 1, Y = oy + py + 1;
        if (py < spr.h - 2 || X < 0 || Y < 0 || X >= BW || Y >= BH) continue;
        const p = Y * BW + X;
        if (Math.abs(depth[p] - v) < 40) put(p, RAMPS[ramp[p]][Math.max(0, level[p] - 2)]);
      }
      return;
    }
    for (const [px, py, c] of spr.px) {
      const X = ox + px, Y = oy + py;
      if (X < 0 || Y < 0 || X >= BW || Y >= BH) continue;
      const p = Y * BW + X;
      if (depth[p] < v - 14) continue; // terrain in front
      put(p, c);
    }
  };
  for (const [x, y, v, k] of sprites) drawSprite(SPR[k], x, y, v, true);
  for (const [x, y, v, k] of sprites) drawSprite(SPR[k], x, y, v, false);

  // ---- trail on the scenery ----
  for (let k = 0; k < trailPix.length; k++) {
    const p = trailPix[k];
    if (trailHidden[k]) {
      if (Math.floor(trailAlong[k] / 14) % 2 === 0 && trailRow[k] === 0) {
        img[p * 4] = (img[p * 4] + COLORS.trail[0]) >> 1; img[p * 4 + 1] = (img[p * 4 + 1] + COLORS.trail[1]) >> 1; img[p * 4 + 2] = (img[p * 4 + 2] + COLORS.trail[2]) >> 1;
      }
    } else put(p, trailRow[k] ? COLORS.trailEdge : COLORS.trail);
  }
  // start / finish flag
  {
    const [x, y] = project(rl[0][0], rl[0][1], height(rl[0][0], rl[0][1]));
    const spr = SPR.flag, ox = Math.round(x) - 5, oy = Math.round(y) - spr.h;
    for (const [px, py, c] of spr.px) { const X = ox + px, Y = oy + py; if (X >= 0 && Y >= 0 && X < BW && Y < BH) put(Y * BW + X, c); }
  }

  const sAlong = Float64Array.from(samples, (q) => q[2]);
  const sX = Float32Array.from(samples, (q) => q[0]), sY = Float32Array.from(samples, (q) => q[1]);
  function pointAt(d) {
    d = clamp(d, 0, total);
    let lo = 0, hi = sAlong.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (sAlong[m] <= d) lo = m; else hi = m; }
    const t = sAlong[hi] > sAlong[lo] ? (d - sAlong[lo]) / (sAlong[hi] - sAlong[lo]) : 0;
    return [sX[lo] + (sX[hi] - sX[lo]) * t, sY[lo] + (sY[hi] - sY[lo]) * t];
  }

  // bounding box of the loop on screen (used to crop the share image)
  let bx0 = BW, by0 = BH, bx1 = 0, by1 = 0;
  for (const p of trailPix) { const x = p % BW, y = (p / BW) | 0; bx0 = Math.min(bx0, x); bx1 = Math.max(bx1, x); by0 = Math.min(by0, y); by1 = Math.max(by1, y); }
  for (const t of [bellTop, butteTop]) { const [, y] = project(t[0], t[1], height(t[0], t[1])); by0 = Math.min(by0, Math.floor(y)); }

  return {
    width: BW, height: BH, pixels: img, total, pointAt,
    trailPix: Int32Array.from(trailPix), trailAlong: Float32Array.from(trailAlong),
    trailHidden: Uint8Array.from(trailHidden), trailRow: Uint8Array.from(trailRow),
    loopBox: [bx0, by0, bx1, by1],
    stats: { scale: s, cell: cs, grid: [G.gw, G.gh], sprites: sprites.length, hiddenFrac: trailHidden.reduce((a, b) => a + b, 0) / trailHidden.length },
  };
}

// Draws the run progress (blue) and the position arrow into an RGBA buffer (cleared first).
export function drawOverlay(scene, buf, d, showArrow = true) {
  const { width: W, height: Hh, trailPix, trailAlong, trailHidden, trailRow } = scene;
  buf.fill(0);
  const put = (p, c) => { buf[p * 4] = c[0]; buf[p * 4 + 1] = c[1]; buf[p * 4 + 2] = c[2]; buf[p * 4 + 3] = 255; };
  for (let k = 0; k < trailPix.length; k++) {
    if (trailAlong[k] > d) break;
    if (trailHidden[k]) { if (trailRow[k] === 0 && Math.floor(trailAlong[k] / 14) % 2 === 0) put(trailPix[k], COLORS.run); }
    else put(trailPix[k], trailRow[k] ? COLORS.runEdge : COLORS.run);
  }
  if (!showArrow) return;
  const [x, y] = scene.pointAt(d);
  const [xa, ya] = scene.pointAt(Math.max(0, d - 10)), [xb, yb] = scene.pointAt(Math.min(scene.total, d + 10));
  let dx = xb - xa, dy = yb - ya;
  const len = Math.hypot(dx, dy) || 1; dx /= len; dy /= len;
  const px = -dy, py = dx, cxp = x, cyp = y + 0.5;
  const tri = [[cxp + dx * 6, cyp + dy * 6], [cxp - dx * 4 + px * 4.5, cyp - dy * 4 + py * 4.5], [cxp - dx * 4 - px * 4.5, cyp - dy * 4 - py * 4.5]];
  const notch = [cxp - dx * 1.5, cyp - dy * 1.5];
  const inside = (X, Y) => {
    const q = [X + 0.5, Y + 0.5];
    const sgn = (a, b, c) => (a[0] - c[0]) * (b[1] - c[1]) - (b[0] - c[0]) * (a[1] - c[1]);
    const inT = (a, b, c) => { const d1 = sgn(q, a, b), d2 = sgn(q, b, c), d3 = sgn(q, c, a); return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0)); };
    return inT(tri[0], tri[1], notch) || inT(tri[0], notch, tri[2]);
  };
  const x0 = Math.floor(cxp - 8), y0 = Math.floor(cyp - 8);
  const mask = new Uint8Array(19 * 19);
  for (let j = 0; j < 19; j++) for (let i = 0; i < 19; i++) mask[j * 19 + i] = inside(x0 + i, y0 + j) ? 1 : 0;
  for (let j = 0; j < 19; j++) for (let i = 0; i < 19; i++) {
    const X = x0 + i, Y = y0 + j;
    if (X < 0 || Y < 0 || X >= W || Y >= Hh) continue;
    const p = Y * W + X;
    if (mask[j * 19 + i]) { put(p, COLORS.arrow); continue; }
    let edge = false;
    for (let b = -1; b <= 1 && !edge; b++) for (let a = -1; a <= 1; a++) {
      const ii = i + a, jj = j + b;
      if (ii >= 0 && jj >= 0 && ii < 19 && jj < 19 && mask[jj * 19 + ii]) { edge = true; break; }
    }
    if (edge) put(p, COLORS.arrowEdge);
  }
}
