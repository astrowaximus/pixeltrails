// Shared helpers: noise, hashing, polygon and line rasterising, distance fields. Pure JS, no DOM.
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
