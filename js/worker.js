// Draws one map. 'init' loads the map's renderer (maps/<id>/world.js) and builds its world once;
// then 'chunk' renders 256x256 px chunks (lod L: a (256 << L) world-px square) and 'share' the
// whole-loop picture for the Share image.
let M = null, W = null, SP = null, data = null, ready = null;

async function init(m) {
  M = await import(m.world);
  data = m.data;
  W = M.buildWorld(data);
  SP = M.makeSprites();
  const s = W.samples, z = M.zoomProfile(W);
  postMessage({ type: 'ready', samples: { x: s.x, y: s.y, a: s.a, o: s.o }, zoom: z, total: W.total });
}

onmessage = async (ev) => {
  const m = ev.data;
  if (m.type === 'init') { ready = init(m); return; }
  await ready;
  if (m.type === 'chunk') {
    const out = new Uint32Array(M.CHUNK * M.CHUNK);
    M.renderChunk(W, SP, m.cx, m.cy, M.CHUNK, M.CHUNK, out, m.lod);
    postMessage({ type: 'chunk', key: m.key, buf: out.buffer }, [out.buffer]);
  } else if (m.type === 'share') {
    const { w, h, pixels } = M.shareMap(W, SP, data, m);
    postMessage({ type: 'share', id: m.id, w, h, buf: pixels.buffer }, [pixels.buffer]);
  }
};
