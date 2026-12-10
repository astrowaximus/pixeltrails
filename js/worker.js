// Builds the tile world once, then renders 256x256 px chunks on request.
import { buildWorld, makeSprites, renderChunk, CHUNK } from './world.js';

let W = null, SP = null;
onmessage = (ev) => {
  const m = ev.data;
  if (m.type === 'init') {
    W = buildWorld(m.data);
    SP = makeSprites();
    const s = W.samples;
    postMessage({ type: 'ready', samples: { x: s.x, y: s.y, a: s.a }, total: W.total });
  } else if (m.type === 'chunk') {
    const out = new Uint32Array(CHUNK * CHUNK);
    renderChunk(W, SP, m.cx, m.cy, CHUNK, CHUNK, out);
    postMessage({ type: 'chunk', key: m.key, buf: out.buffer }, [out.buffer]);
  }
};
