"use strict";
// Reads the mesh files written by tiles_export.py. Used by the page and by worker.js, which does this
// off the main thread so a tile arriving never costs the picture a frame.
//
// A file is gzip around: "CTL2", header length, a JSON header, then the vertices field by field (16-bit
// fields as folded steps from the vertex before, low bytes then high bytes), the indices as "how far back
// from the newest vertex" (0 = the next new one), and the instance matrices as plain floats.
function decodeMesh(bytes) {
  const view = new DataView(bytes);
  if (view.getUint32(0, true) !== 0x324c5443) throw Error("Unreadable campus file");
  const length = view.getUint32(4, true);
  const h = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 8, length)));
  const src = new Uint8Array(bytes, 8 + length),
    nv = h.nv,
    ni = h.ni,
    v = new Uint8Array(nv * 16),
    i = new Uint32Array(ni);
  let at = 0;
  const steps = (offset) => {
    for (let k = 0, value = 0, hi = at + nv, out = offset; k < nv; k++, out += 16) {
      const z = src[at + k] | (src[hi + k] << 8);
      value = (value + ((z >> 1) ^ -(z & 1))) & 0xffff;
      v[out] = value;
      v[out + 1] = value >> 8;
    }
    at += 2 * nv;
  };
  const plain = (offset) => {
    for (let k = 0, out = offset; k < nv; k++, out += 16) v[out] = src[at + k];
    at += nv;
  };
  for (const offset of [0, 2, 4, 6]) steps(offset); // position x y z, material
  for (const offset of [8, 9, 10, 11]) plain(offset); // normal, thin-part width
  for (const offset of [12, 14]) steps(offset); // uv
  for (let k = 0, newest = -1, b = at + ni, c = b + ni, d = c + ni; k < ni; k++) {
    const back = (src[at + k] | (src[b + k] << 8) | (src[c + k] << 16) | (src[d + k] << 24)) >>> 0;
    i[k] = back ? newest + 1 - back : ++newest;
  }
  at += 4 * ni;
  const x = new Float32Array(bytes.slice(8 + length + at, 8 + length + at + (h.nx || 0) * 48));
  return { h, v, i, x };
}
// The walk mesh is stored the same way, in blocks with their own lattice. -> nine floats per triangle, plus
// a grid over the ground (8 m cells) listing the triangles that touch each cell, so "what is under this
// point" looks at a handful of them. Triangles too big for that go in a short list checked every time.
function decodeGround(bytes) {
  const { h, v, i } = decodeMesh(bytes),
    words = new Uint16Array(v.buffer),
    pos = new Float32Array(h.nv * 3),
    soup = new Float32Array(i.length * 3),
    n = i.length / 3,
    CELL = 8;
  for (const { q, v: [first, count] } of h.b)
    for (let k = first; k < first + count; k++) for (let c = 0; c < 3; c++) pos[k * 3 + c] = words[k * 8 + c] * q[3 + c] + q[c];
  for (let k = 0; k < i.length; k++) soup.set(pos.subarray(i[k] * 3, i[k] * 3 + 3), k * 3);
  const span = new Int32Array(n * 4),
    big = [];
  let i0 = Infinity,
    j0 = Infinity,
    i1 = -Infinity,
    j1 = -Infinity;
  for (let k = 0, o = 0; k < n; k++, o += 9) {
    const x0 = Math.min(soup[o], soup[o + 3], soup[o + 6]),
      x1 = Math.max(soup[o], soup[o + 3], soup[o + 6]),
      y0 = Math.min(soup[o + 1], soup[o + 4], soup[o + 7]),
      y1 = Math.max(soup[o + 1], soup[o + 4], soup[o + 7]);
    if (x1 - x0 > 96 || y1 - y0 > 96) {
      big.push(k);
      span[k * 4] = 1; // an empty span: first cell beyond the last
      continue;
    }
    span.set([Math.floor(x0 / CELL), Math.floor(y0 / CELL), Math.floor(x1 / CELL), Math.floor(y1 / CELL)], k * 4);
    (i0 = Math.min(i0, span[k * 4])), (j0 = Math.min(j0, span[k * 4 + 1])), (i1 = Math.max(i1, span[k * 4 + 2])), (j1 = Math.max(j1, span[k * 4 + 3]));
  }
  if (i0 > i1) i0 = j0 = i1 = j1 = 0;
  const nx = i1 - i0 + 1,
    ny = j1 - j0 + 1,
    start = new Uint32Array(nx * ny + 1);
  const each = (visit) => {
    for (let k = 0; k < n; k++) for (let a = span[k * 4]; a <= span[k * 4 + 2]; a++) for (let b = span[k * 4 + 1]; b <= span[k * 4 + 3]; b++) visit(k, a - i0 + (b - j0) * nx);
  };
  each((k, cell) => start[cell + 1]++);
  for (let c = 0; c < nx * ny; c++) start[c + 1] += start[c];
  const items = new Uint32Array(start[nx * ny]),
    fill = start.slice(0, nx * ny);
  each((k, cell) => (items[fill[cell]++] = k));
  return { soup, start, items, big: new Uint32Array(big), grid: new Int32Array([i0, j0, nx, ny, CELL]) };
}
// Hosts drop the odd request (a 503, a blip on mobile data). Try a file a few times before giving up on it.
async function fetchMesh(url, signal, ground) {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(url, { signal });
      if (!response.ok) throw Error("Could not load " + response.url);
      const bytes = await new Response(response.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
      return ground ? decodeGround(bytes) : decodeMesh(bytes);
    } catch (e) {
      if (e.name === "AbortError" || attempt === 2) throw e;
      await new Promise((done) => setTimeout(done, 400 * (attempt + 1)));
    }
  }
}
