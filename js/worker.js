// Builds the tile world once, then renders 256x256 px chunks on request.
// lod 0: full resolution. lod 1: a 512x512 world-px area averaged down to 256x256, for far zoom.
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
      const H = CHUNK >> 1;
      for (let q = 0; q < 4; q++) {
        const qx = q & 1, qy = q >> 1;
        renderChunk(W, SP, m.cx * 2 + qx, m.cy * 2 + qy, CHUNK, CHUNK, tmp);
        for (let y = 0; y < H; y++) for (let x = 0; x < H; x++) {
          const o = 2 * y * CHUNK + 2 * x, p = [tmp[o], tmp[o + 1], tmp[o + CHUNK], tmp[o + CHUNK + 1]];
          let r = 0, g = 0, b = 0;
          for (const v of p) { r += v & 255; g += (v >> 8) & 255; b += (v >> 16) & 255; }
          out[(qy * H + y) * CHUNK + qx * H + x] = (255 << 24 | ((b + 2) >> 2) << 16 | ((g + 2) >> 2) << 8 | ((r + 2) >> 2)) >>> 0;
        }
      }
    }
    postMessage({ type: 'chunk', key: m.key, buf: out.buffer }, [out.buffer]);
  }
};
