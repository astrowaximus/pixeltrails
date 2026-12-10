// Builds the tile world once, then renders 256x256 px chunks on request.
// lod 0: full resolution. lod L: a (256 << L) world-px square averaged down to 256x256, for far zoom.
import { buildWorld, makeSprites, renderChunk, zoomProfile, CHUNK } from './world.js';

let W = null, SP = null;
const tmp = new Uint32Array(CHUNK * CHUNK);
onmessage = (ev) => {
  const m = ev.data;
  if (m.type === 'init') {
    W = buildWorld(m.data);
    SP = makeSprites();
    const s = W.samples, z = zoomProfile(W);
    postMessage({ type: 'ready', samples: { x: s.x, y: s.y, a: s.a }, zoom: z, total: W.total });
  } else if (m.type === 'chunk') {
    const out = new Uint32Array(CHUNK * CHUNK);
    if (!m.lod) renderChunk(W, SP, m.cx, m.cy, CHUNK, CHUNK, out);
    else {
      const n = 1 << m.lod, H = CHUNK / n, A = n * n;
      for (let qy = 0; qy < n; qy++) for (let qx = 0; qx < n; qx++) {
        renderChunk(W, SP, m.cx * n + qx, m.cy * n + qy, CHUNK, CHUNK, tmp);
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
    postMessage({ type: 'chunk', key: m.key, buf: out.buffer }, [out.buffer]);
  }
};
