// Builds the Ottawa world once, then renders 256x256 px chunks on request.
// lod 0: one ray per world px. lod L: a (256 << L) world-px square, one ray per output px.
// 'render': any view at any step (the share image).
import { buildWorld, makeSprites, renderChunk, renderRegion, zoomProfile, CHUNK } from './world.js';

let W = null, SP = null;
onmessage = (ev) => {
  const m = ev.data;
  if (m.type === 'init') {
    W = buildWorld(m.data);
    SP = makeSprites();
    const s = W.samples, z = zoomProfile(W);
    postMessage({ type: 'ready', samples: { x: s.x, y: s.y, a: s.a, o: s.o }, zoom: z, total: W.total });
  } else if (m.type === 'chunk') {
    const out = new Uint32Array(CHUNK * CHUNK);
    renderChunk(W, SP, m.cx, m.cy, CHUNK, CHUNK, out, m.lod);
    postMessage({ type: 'chunk', key: m.key, buf: out.buffer }, [out.buffer]);
  } else if (m.type === 'render') {
    const out = new Uint32Array(m.w * m.h), dep = new Float32Array(m.w * m.h);
    renderRegion(W, SP, m.X0, m.Y0, m.sp, m.w, m.h, out, dep);
    postMessage({ type: 'render', id: m.id, w: m.w, h: m.h, buf: out.buffer }, [out.buffer]);
  }
};
