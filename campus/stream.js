"use strict";
// Distance streaming. The coarse shell (LOD2) is always there; each ground tile swaps in its LOD1
// file when the camera comes within one radius and its LOD0 file within a smaller one, and gives the
// memory back beyond a larger radius (hysteresis, so a camera hovering on a boundary does not thrash).
async function inflate(response) {
  if (!response.ok) throw Error("Could not load " + response.url);
  return new Response(response.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}
// Hosts drop the odd request (a 503, a blip on mobile data). Try a file a few times before giving up on it.
async function get(url, signal) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await inflate(await fetch(url, { signal }));
    } catch (e) {
      if (e.name === "AbortError" || attempt === 2) throw e;
      await new Promise((done) => setTimeout(done, 400 * (attempt + 1)));
    }
  }
}

// The handful of files the page cannot start without keep trying, with a growing pause, until they arrive.
async function must(load) {
  for (let wait = 500; ; wait = Math.min(8000, wait * 2)) {
    try {
      return await load();
    } catch (e) {
      await new Promise((done) => setTimeout(done, wait));
    }
  }
}

function createStream(manifest, gpu, base, tune) {
  const tiles = manifest.tiles.map((t, order) => ({
    ...t,
    order,
    key: t.i + "_" + t.j,
    want: 2, // level asked for
    shown: 2, // level on screen
    mesh: [null, null],
    loading: [null, null],
    fails: [0, 0],
    retryAt: [0, 0], // a tile that failed waits before it is asked for again, longer each time
    distance: Infinity,
  }));
  const streamed = tiles.filter((t) => t.b[0]);
  const library = [null, null];
  let shell = null,
    active = 0,
    dirty = true,
    shapesAt = null; // where the camera was when the far tree shapes were last chosen
  // Trees dissolve into their far shapes over the last stretch before LOD1 ends, and the shapes dissolve
  // into the haze far out: [stand-ins start to go, gone, shapes start to go, gone] in metres.
  const fade = () => [tune.lod1[0] * 0.72, tune.lod1[0] * 0.92, tune.farTrees * 0.75, tune.farTrees];
  const counters = { fetched: 0, bytes: 0, freed: 0, peak0: 0 };

  const ready = must(() => get(base + manifest.lod2.f)).then((bytes) => {
      shell = gpu.uploadShell(bytes);
      dirty = true;
    });
  // A failed download must not be remembered, or every tile at that level would fail for good.
  const lib = (lod) =>
    (library[lod] ??= get(base + manifest.lib[lod].f)
      .then((bytes) => gpu.upload(bytes, null))
      .catch((e) => {
        library[lod] = null;
        throw e;
      }));

  function distance(box, p) {
    const d = [0, 1, 2].map((k) => Math.max(box[k] - p[k], 0, p[k] - box[k + 3]));
    return Math.hypot(d[0], d[1], d[2]);
  }
  function release(t, lod) {
    if (t.loading[lod]) {
      t.loading[lod].abort();
      t.loading[lod] = null;
    }
    if (t.mesh[lod]) {
      t.mesh[lod].free();
      t.mesh[lod] = null;
      counters.freed++;
      dirty = true;
    }
  }
  async function load(t, lod) {
    const control = (t.loading[lod] = new AbortController());
    active++;
    try {
      const [bytes, shared] = await Promise.all([
        get(base + "t/" + t.key + "." + lod + ".bin", control.signal),
        lib(lod),
      ]);
      if (t.loading[lod] !== control) return; // no longer wanted
      t.mesh[lod] = gpu.upload(bytes, shared);
      counters.fetched++;
      counters.bytes += t.b[lod];
      t.fails[lod] = 0;
      dirty = true;
    } catch (e) {
      if (e.name !== "AbortError") {
        counters.failed = (counters.failed || 0) + 1;
        t.retryAt[lod] = performance.now() + Math.min(30000, 1000 * 2 ** t.fails[lod]++);
        if (t.fails[lod] === 1) console.warn(e.message);
      }
    } finally {
      if (t.loading[lod] === control) t.loading[lod] = null;
      active--;
    }
  }
  function update(eye) {
    const [load0, drop0] = tune.lod0,
      [load1, drop1] = tune.lod1;
    for (const t of streamed) {
      const d = (t.distance = distance(t.box, eye));
      t.want = d < (t.want === 0 ? drop0 : load0) ? 0 : d < (t.want <= 1 ? drop1 : load1) ? 1 : 2;
      // Keep what is on screen until its replacement has arrived; drop everything else.
      for (const lod of [0, 1]) {
        const fallback = t.want < 2 && !t.mesh[t.want] && (lod === 1 || !t.mesh[1]);
        if (lod !== t.want && !fallback) release(t, lod);
        else if (lod !== t.want && t.loading[lod]) release(t, lod), (t.loading[lod] = null);
      }
      const shown = t.mesh[t.want] ? t.want : t.mesh[1] ? 1 : t.mesh[0] ? 0 : 2;
      if (shown !== t.shown) {
        t.shown = shown;
        dirty = true;
      }
    }
    // Nearest first, a few at a time.
    if (active < tune.fetches) {
      const now = performance.now();
      const queue = streamed
        .filter((t) => t.want < 2 && !t.mesh[t.want] && !t.loading[t.want] && now >= t.retryAt[t.want])
        .sort((a, b) => a.distance - b.distance);
      for (const t of queue) {
        if (active >= tune.fetches) break;
        load(t, t.want);
      }
    }
    const merge = (runs, first, n, block) => {
      const last = runs[runs.length - 1];
      if (last && last[0] + last[1] === first && last[2] === block) last[1] += n;
      else if (n) runs.push([first, n, block]);
    };
    if (dirty && shell) {
      // Merge the shell ranges of every tile still shown coarse into as few draws as possible.
      shell.runs = [];
      for (const t of tiles) if (t.shown === 2) merge(shell.runs, ...t.l2);
      dirty = false;
      gpu.changed();
    }
    if (shell && (!shapesAt || Math.hypot(eye[0] - shapesAt[0], eye[1] - shapesAt[1], eye[2] - shapesAt[2]) > 24)) {
      // Far tree shapes are drawn whatever level their tile is at (the shader hides the near ones);
      // only tiles wholly inside the near limit or beyond the haze limit are left out.
      const [near, , , far] = fade();
      shapesAt = eye.slice();
      const before = shell.shapeRuns.map((runs) => runs.join());
      shell.shapeRuns = shell.protos.map(() => []);
      for (const t of tiles) {
        if (!t.l2x.length) continue;
        const d = distance(t.box, eye),
          reach = d + Math.hypot(t.box[3] - t.box[0], t.box[4] - t.box[1], t.box[5] - t.box[2]);
        if (d > far + 24 || reach < near - 24) continue;
        for (const [p, first, n] of t.l2x) merge(shell.shapeRuns[p], first, n);
      }
      if (shell.shapeRuns.some((runs, k) => runs.join() !== before[k])) gpu.changed();
    }
    counters.peak0 = Math.max(counters.peak0, loaded(0).length);
  }
  const loaded = (lod) => streamed.filter((t) => t.mesh[lod]).map((t) => t.key);
  return {
    ready,
    update,
    loaded,
    counters,
    tiles,
    tune,
    scene: () => ({ shell, fade: fade(), tiles: streamed.filter((t) => t.shown < 2).map((t) => ({ mesh: t.mesh[t.shown], box: t.box })) }),
    get busy() {
      return active > 0 || streamed.some((t) => t.want < 2 && !t.mesh[t.want]);
    },
    memory: () => streamed.reduce((sum, t) => sum + (t.mesh[0]?.memory || 0) + (t.mesh[1]?.memory || 0), 0),
  };
}

// Ground following. The exporter keeps every near-horizontal triangle of anything big enough to stand
// on or bump into; this answers "what is under / over this point" from a coarse grid of them.
// ponytail: one file for the whole world (about 0.15 MB for the museum). Split it per tile if the
// campus build pushes it past a few MB.
function createGround(bytes) {
  const view = new DataView(bytes);
  const length = view.getUint32(4, true);
  const n = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 8, length))).n;
  const T = new Float32Array(bytes, 8 + length, n * 9);
  const CELL = 8,
    cells = new Map(),
    big = [];
  for (let k = 0; k < n; k++) {
    const o = k * 9;
    const x0 = Math.min(T[o], T[o + 3], T[o + 6]),
      x1 = Math.max(T[o], T[o + 3], T[o + 6]),
      y0 = Math.min(T[o + 1], T[o + 4], T[o + 7]),
      y1 = Math.max(T[o + 1], T[o + 4], T[o + 7]);
    if (x1 - x0 > 96 || y1 - y0 > 96) {
      big.push(k);
      continue;
    }
    for (let i = Math.floor(x0 / CELL); i <= Math.floor(x1 / CELL); i++)
      for (let j = Math.floor(y0 / CELL); j <= Math.floor(y1 / CELL); j++) {
        const key = i * 65536 + j;
        if (!cells.has(key)) cells.set(key, []);
        cells.get(key).push(k);
      }
  }
  // Every surface over (x, y): [height, +1 facing up | -1 facing down].
  function column(x, y) {
    const hits = [];
    const test = (k) => {
      const o = k * 9;
      const ax = T[o], ay = T[o + 1], bx = T[o + 3], by = T[o + 4], cx = T[o + 6], cy = T[o + 7];
      const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
      if (Math.abs(area) < 1e-9) return;
      const u = ((bx - x) * (cy - y) - (cx - x) * (by - y)) / area,
        v = ((cx - x) * (ay - y) - (ax - x) * (cy - y)) / area;
      if (u < -1e-6 || v < -1e-6 || u + v > 1 + 1e-6) return;
      hits.push([u * T[o + 2] + v * T[o + 5] + (1 - u - v) * T[o + 8], Math.sign(area)]);
    };
    (cells.get(Math.floor(x / CELL) * 65536 + Math.floor(y / CELL)) || []).forEach(test);
    big.forEach(test);
    return hits;
  }
  // Highest surface to stand on that is no higher than `reach`.
  function floor(x, y, reach) {
    let best = -Infinity;
    for (const [z, up] of column(x, y)) if (up > 0 && z <= reach && z > best) best = z;
    return best;
  }
  // Inside a wall, terrace or plinth? Count the surfaces overhead: every solid around the point adds
  // one that faces up (its top) with no matching underside. Returns where the point would come out
  // on top, or null in the open. Overlapping solids (a beam set into a wall) are handled by the count.
  function solid(x, y, z) {
    const above = column(x, y).filter(([h]) => h > z).sort((a, b) => a[0] - b[0]);
    let inside = above.reduce((sum, [, up]) => sum + up, 0);
    if (inside <= 0) return null;
    for (const [h, up] of above) if ((inside -= up) <= 0) return h;
    return null;
  }
  return { floor, solid, count: n };
}
