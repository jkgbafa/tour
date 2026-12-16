"use strict";
const $ = (id) => document.getElementById(id),
  canvas = $("scene");
const clamp = (x, a, b) => Math.max(a, Math.min(b, x)),
  add = (a, b) => a.map((x, i) => x + b[i]),
  sub = (a, b) => a.map((x, i) => x - b[i]),
  mul = (a, t) => a.map((x) => x * t);
const mix = (a, b, t) => add(a, mul(sub(b, a), t)),
  dist = (a, b) => Math.hypot(...sub(a, b)),
  ease = (t) => t * t * (3 - 2 * t);
const angleDiff = (a, b) => Math.atan2(Math.sin(b - a), Math.cos(b - a));
let lens = 1,
  pullback = null;
const center = [24, 2, 3],
  halfFov = () => Math.max(0.46, (0.43 * innerHeight) / innerWidth);
function look(pos, target) {
  const [x, y, z] = sub(target, pos);
  return { pos, yaw: Math.atan2(x, y), pitch: Math.atan2(z, Math.hypot(x, y)) };
}
function basis({ pos, yaw, pitch }) {
  const sx = Math.sin(yaw),
    cx = Math.cos(yaw),
    sp = Math.sin(pitch),
    cp = Math.cos(pitch);
  return {
    pos,
    forward: [sx * cp, cx * cp, sp],
    right: [cx, -sx, 0],
    up: [-sx * sp, -cx * sp, cp],
    angle: halfFov() * lens,
  };
}
function home() {
  const d = clamp((1.56 * innerHeight) / innerWidth, 1, 1.25);
  return look(add(center, mul([63, -82, 72], d)), center);
}
// Centre each elevation on the whole wall. The stairs, opposite buildings
// and the terrace rail limit how far back a visitor can stand.
function frontage(id) {
  if (id === 15) {
    const view = look([45.5, -40.46, 4.52], [45.5, -33, 4.52]);
    view.lift = 2.82;
    view.fit = [9.75 / 7.18, 5.86 / 7.18];
    return view;
  }
  const existing = id >= 13,
    landing = id >= 6 && id <= 8;
  const [x0, y0, x1, y1] = existing
    ? world.old[id - 13]
    : landing
      ? [0, -3.25, 15, 0]
      : world.rooms[id][0];
  const face = existing ? "S" : world.doors[id - 1][3];
  const base = existing ? 0 : world.doors[id - 1][2];
  const height = existing
    ? [5.96, 6.01, 8.46][id - 13]
    : landing
      ? 4.2
      : id === 1
        ? 5.55
        : 4.55;
  const side = face === "W" || face === "E";
  const width = side ? y1 - y0 : x1 - x0;
  const x = side ? (face === "W" ? x0 : x1) : (x0 + x1) / 2;
  const y = side ? (y0 + y1) / 2 : face === "S" ? y0 : y1;
  const distance = existing
    ? 7.46
    : [7.35, 7.6, 6.65, 6.65, 5.5, 4.9, 4.9, 4.9, 4.52, 10.6, 7.65, 4.48][
        id - 1
      ];
  const eye = landing ? 1.88 : 1.7;
  const pos = [
    x + (side ? (face === "W" ? -distance : distance) : 0),
    y + (side ? 0 : face === "S" ? -distance : distance),
    base + eye,
  ];
  const top = Math.atan2(height + 0.23 - eye, distance - 0.15);
  const bottom = Math.atan2(-eye, distance - (existing ? 1.48 : 0.52));
  const pitch = (top + bottom) / 2;
  const view = look(pos, [x, y, base + eye + distance * Math.tan(pitch)]);
  // Keep the elevated architectural view until the visitor starts walking.

  const depth = (distance - 0.15) * Math.cos(pitch) - eye * Math.sin(pitch);
  view.fit = [
    (width / 2 + 0.15) / depth,
    Math.tan(Math.max(top - pitch, pitch - bottom)),
  ];
  return view;
}
// Fit both axes independently so rotating a phone still shows both ends.
function viewLens(view) {
  if (!view.fit) return 1;
  const [horizontal, vertical] = view.fit;
  return Math.max(
    1,
    (horizontal * innerHeight) / innerWidth / 0.84 / halfFov(),
    vertical / 0.78 / halfFov(),
  );
}
const stops = {};
const showScreen =
  !!world.screen && new URLSearchParams(location.search).get("wall") === "1";
function stop(id, name, view, group) {
  stops[id] = { id, name, view, group };
}
world.titles.forEach((name, i) => {
  stop(
    i + 1,
    name,
    frontage(i + 1),
    i >= 12
      ? "Existing buildings"
      : "Room " +
          String(i + 1).padStart(2, "0") +
          ([" · Top floor", " · Middle floor", " · Ground floor"][i - 5] || ""),
  );
});
for (let i = 16; i < 20; i++) {
  const x = world.towers[i - 16][0] + 2.2;
  const height = i === 16 || i === 19 ? 20.8 : 22.5;
  const view = look([x, 59.5, height / 2], [x, 46, height / 2]);
  view.fit = [0.22, height / (2 * (59.5 - world.towers[i - 16][3]))];
  stop(i, "Tower " + (i - 15), view, "Entrance");
}
stop(
  20,
  "Upper landing",
  look([18, -2.62, 10.28], [21, 26, 6.5]),
  "Stair hall",
);
stop(21, "Tower gate", look([26.9, 56, 2.3], [24, 32, 3.35]), "Entrance");
stop(
  22,
  "Open courtyard",
  look([19.4, 7.3, 1.72], [24, 35, 4.75]),
  "Steps to the Anointing",
);
stop(
  23,
  "Stair hall",
  { ...look([18, 16.9, 6.15], [18, 0, 6.35]), lift: 4.45, fit: [0.42, 0.43] },
  "Steps to the Anointing",
);
stop(
  24,
  "Steps to the Anointing",
  look([32.3, 7.55, 1.7], [20, 7.12, 1.88]),
  showScreen ? "Proposed entrance wall" : "Entrance",
);
stop(
  25,
  "Courtyard from above",
  look([52, 67, 47], [21, 21, 2]),
  "Aerial view",
);
stop(26, "Forecourt", look([14.5, -50, 5], [24, -29, 3]), "Existing buildings");
stop(
  27,
  "Gate approach",
  look([26.9, 35, 1.7], [19, 1, 3]),
  "Steps to the Anointing",
);
stop(28, "Campus overview", home(), "Aerial view");
let camera = home(),
  pivot = center.slice(),
  radius = dist(camera.pos, pivot),
  mode = "walk",
  gpu,
  dirty = true,
  flight = null,
  touring = false,
  paused = false,
  lastStop = 28;
let keys = new Set(),
  hold = 0,
  wheel = 0,
  mouse = null,
  dragged = false,
  hover = null,
  lastPick = 0,
  points = new Map(),
  pinch = 0;
const boxes = [];
function obstacle(rect, z0, z1) {
  boxes.push([
    rect[0] - 0.26,
    rect[1] - 0.26,
    z0,
    rect[2] + 0.26,
    rect[3] + 0.26,
    z1,
  ]);
}
for (const [id, [r]] of Object.entries(world.rooms))
  obstacle(r, -5, id == 1 ? 8.1 : 7.12);
for (const r of world.old) obstacle(r, -5, 11);
// Keep the camera clear of the projecting reliefs, including the ark poles.
obstacle([36, -33.44, 55, -33], 0.5, 8.18);
for (const r of world.towers) obstacle(r, -5, 22.65);
if (showScreen) obstacle([26.38, 4.96, 26.73, 7.82], 0, 3.65);
obstacle([-1, -10, 15, 0], -5, 15.2);
obstacle([15, -10, 21, 0], 11.9, 15.2);
obstacle([15, -10, 21, -9.85], -5, 12);
obstacle([20.78, -10, 21, 0], -5, 12);
for (const x of [20.15, 25, 29.85])
  obstacle([x - 0.16, 39.85, x + 0.16, 40.23], -3, 3.72);
obstacle([20, 39.85, 30, 45], 3.21, 6.62);
obstacle([20.3, 39.99, 24.85, 40.11], 0, 3.5);
const landingGlass = [15, -0.41, 3.4, 21, 0.1, 12.35];
for (const z of [4.2, 8.4]) obstacle([15, -3.25, 21, 0], z - 0.6, z + 0.66);
const inside = (p, r) => p.every((v, i) => v > r[i] && v < r[i + 3]);
function clear(a, b, obstacles = boxes) {
  // Segment vs expanded building footprints, with vertical clearance under the gate.
  for (const r of obstacles) {
    let lo = 0,
      hi = 1;
    for (let i = 0; i < 3; i++) {
      const delta = b[i] - a[i];
      if (Math.abs(delta) < 1e-7) {
        if (a[i] < r[i] || a[i] > r[i + 3]) {
          hi = -1;
          break;
        }
      } else {
        const u = (r[i] - a[i]) / delta,
          v = (r[i + 3] - a[i]) / delta;
        lo = Math.max(lo, Math.min(u, v));
        hi = Math.min(hi, Math.max(u, v));
      }
      if (lo > hi) break;
    }
    if (lo <= hi) return false;
  }
  return true;
}
const eyeHeight = 1.7;
const levelForward = () => [Math.sin(camera.yaw), Math.cos(camera.yaw), 0];
function terrainAt(x, y) {
  const [xs, ys, heights] = world.ground;
  const index = (a, v) => {
    let lo = 0,
      hi = a.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (a[mid] <= v) lo = mid;
      else hi = mid;
    }
    return lo;
  };
  const i = index(xs, x),
    j = index(ys, y),
    row = ys.length,
    k = i * row + j;
  const u = (x - xs[i]) / (xs[i + 1] - xs[i]),
    v = (y - ys[j]) / (ys[j + 1] - ys[j]);
  return (
    heights[k] * (1 - Math.max(u, v)) +
    heights[k + row + 1] * Math.min(u, v) +
    heights[u > v ? k + row : k + 1] * Math.abs(u - v)
  );
}
function floorAt([x, y, z]) {
  if (x > 15 && x < 21 && y < 0 && y > -10) {
    // Choose the nearest copy of this ramp, including on the way down.
    let rise = 0;
    if (y <= -7.15) rise = 2.1;
    else if (y < -3.25) {
      const t = (-y - 3.25) / 3.9;
      rise = (x > 18 ? t : 2 - t) * 2.1;
    }
    const bottom = 0.18 + rise;
    return (
      bottom +
      4.2 *
        clamp(Math.round((z - eyeHeight - bottom) / 4.2), 0, y >= -3.25 ? 2 : 1)
    );
  }
  if (y < -41 && x >= 10 && x <= 19) return clamp((y + 41) * 0.291, -3.2, 0);
  if (x > 42 && y > -10 && (y < 5 || (x <= 60 && y < 10)))
    return clamp((42 - x) * 0.4, -0.46, 0) + clamp((60 - x) * 0.435, -2.74, 0);
  for (const rect of world.old) {
    const [left, front, right, back] = rect;
    if (
      rect === world.old[2] &&
      $("versions").dataset.photo?.startsWith("P") &&
      x >= left - 1.55 &&
      x <= right + 1.55 &&
      y >= front - 1.55 &&
      y <= back
    )
      return 0.8 * (1 - Math.max(left - x, x - right, front - y, 0) / 1.55);
    if (x >= left && x <= right && y >= front - 1.48 && y < front)
      return 0.64 * (1 - (front - y) / 1.48);
    if (
      rect === world.old[2] &&
      x > right &&
      x < right + 1.48 &&
      y >= front - 1.48 &&
      y <= back
    )
      return 0.64 * (1 - Math.max(x - right, front - y) / 1.48);
  }
  if (x >= -5 && x <= 60 && y >= -41 && y <= 66) return 0;
  return terrainAt(x, y);
}
function flightFloor(p) {
  const [x, y] = p;
  // Leave clearance outside the retaining wall, including its vertical faces.
  if (
    x >= -5.6 &&
    x <= 60.6 &&
    y >= -41.6 &&
    y <= 66.6 &&
    (x < 9.7 || x > 19.3) &&
    y < -40
  )
    return 1.5;
  return Math.max(terrainAt(x, y), floorAt(p)) + 0.8;
}
function guard([x, y, z]) {
  // Match the terrace rail and the two open approaches in build.py.
  if (
    x >= -5.3 &&
    x <= 60.3 &&
    Math.abs(y + 40.95) < 0.38 &&
    (x < 10.32 || x > 18.68)
  )
    return true;
  if (
    y < -40.65 &&
    y > -52.3 &&
    Math.min(Math.abs(x - 10), Math.abs(x - 19)) < 0.32
  )
    return true;
  if (
    x > 59.7 &&
    x < 66.59 &&
    Math.min(Math.abs(y + 10), Math.abs(y - 5)) < 0.32
  )
    return true;
  if (x > 15 && x < 21 && y < 0 && y > -10) {
    if (z > 4 && y > -0.47) return true;
    if (y < -3.02 && y > -7.38 && Math.abs(x - 18) < 0.4) return true;
  }
  return false;
}
function blocked(p) {
  return (
    Math.abs(p[0] - center[0]) > 230 ||
    Math.abs(p[1] - center[1]) > 230 ||
    p[2] > 175 ||
    boxes.some((r) => inside(p, r))
  );
}
function moveBy(v) {
  // Resolve one axis at a time so a diagonal move slides along the wall.
  const count = Math.ceil(Math.hypot(...v) / 0.16);
  for (let k = 0; k < count; k++)
    for (const axis of [2, 0, 1]) {
      if (!v[axis] || (axis === 2 && mode === "walk")) continue;
      const p = camera.pos.slice();
      p[axis] += v[axis] / count;
      const floor = floorAt(p);
      if (mode === "walk") {
        if (guard(p) || Math.abs(floor - floorAt(camera.pos)) > 0.3) continue;
        p[2] = floor + eyeHeight + (camera.lift || 0);
      } else if (axis === 2) p[2] = clamp(p[2], flightFloor(p), 175);
      else if (p[2] < flightFloor(p)) continue;
      if (blocked(p) || nearTree(p) || inside(p, landingGlass)) continue;
      if (camera.lift) camera.lowering = true;
      camera.pos = p;
      dirty = true;
    }
}
function resetMotion() {
  keys.clear();
  turnRate = 0;
  hold = wheel = 0;
  velocity = [0, 0, 0];
}
let velocity = [0, 0, 0],
  turnRate = 0,
  showReticle = true;
function modeTo(m) {
  mode = m;
  dirty = true;
  for (const id of ["walk", "fly", "orbit"]) {
    $(id).classList.toggle("on", id === m);
    $(id).setAttribute("aria-pressed", String(id === m));
  }
  $("hint").textContent =
    m === "orbit"
      ? "Drag to orbit · Scroll to zoom · Click a building to visit"
      : m === "fly"
        ? "Drag up to advance · Right-drag to look · E / Q for height"
        : "Drag to look around · Use arrow keys to walk and turn";
  if (matchMedia("(pointer:coarse)").matches)
    $("hint").textContent =
      m === "orbit"
        ? "Drag to orbit · Pinch to zoom · Tap a building"
        : m === "fly"
          ? "Drag up to advance · Drag sideways to turn · Pinch to move"
          : "Drag to look · Hold + or − to move";
}
function orbit(yaw, pitch, distance, target = pivot) {
  // Test the swept path as well as the endpoint, even for a large trackpad gesture.
  const pos = sub(target, mul(basis({ yaw, pitch }).forward, distance));
  if (
    blocked(pos) ||
    nearTree(pos) ||
    !clear(camera.pos, pos) ||
    !clear(camera.pos, pos, [landingGlass])
  )
    return;
  const n = Math.ceil(dist(camera.pos, pos) / 0.2);
  for (let i = 1; i <= n; i++) {
    const point = mix(camera.pos, pos, i / n);
    if (point[2] < flightFloor(point)) return;
  }
  camera = { pos, yaw, pitch };
  pivot = target;
  radius = distance;
  dirty = true;
}
function switchMode(next) {
  endPullback();
  resetMotion();
  panel();
  hideTip();
  cancel();
  if (mode === next) return;
  if (next === "orbit") {
    const view = basis(camera);
    radius = clamp(gpu.focusDistance(view) || 12, 0.45, 215);
    pivot = add(camera.pos, mul(view.forward, radius));
  }
  if (next === "walk") {
    const [x, y, z] = camera.pos;
    const feet = [x, y, floorAt(camera.pos) + eyeHeight];
    // Aerial views above roofs or outside the site need a safe landing.
    if (
      blocked(feet) ||
      guard(feet) ||
      !clear(camera.pos, feet) ||
      (z > 15 && (x < -5 || x > 60 || y < -41 || y > 66))
    ) {
      visit(22);
      return;
    }
    flight = leg({
      pos: feet,
      yaw: camera.yaw,
      pitch: clamp(camera.pitch, -0.25, 0.5),
    });
    if (flight) {
      flight.landing = true;
      flight.duration = clamp(Math.abs(feet[2] - z) * 0.06, 0.24, 1.4);
      return;
    }
  }
  modeTo(next);
}
function label(s) {
  $("name").textContent = s.name;
  $("eyebrow").textContent = s.group;
  if (lastStop === 15 && s.id !== 15 && location.protocol.startsWith("http")) {
    const url = new URL(location.href);
    url.searchParams.delete("angle");
    url.searchParams.delete("design");
    url.searchParams.delete("visit");
    history.replaceState(null, "", url);
  }
  lastStop = s.id;
  const code =
    s.id <= 12
      ? "R" + String(s.id).padStart(2, "0") + "-A"
      : s.id <= 15
        ? ["E01-A", "E02-A", "E03-A"][s.id - 13]
        : s.id <= 19
          ? "T0" + (s.id - 15) + "-A"
          : [
              "S03-A",
              "T05-A",
              "S04-B",
              "S00-A",
              "S05-A",
              "S06-B",
              "S07-A",
              "S04-A",
              "S06-A",
            ][s.id - 20];
  $("photos").onclick = () =>
    (location.href =
      "photos.html?v=gallery3#" +
      (s.id === 15
        ? $("versions").hidden
          ? "all"
          : $("versions").dataset.photo
        : code
      ).replace(
        /^P(\d+)-A$/,
        $("lighting").getAttribute("aria-pressed") === "true"
          ? "P$1-B"
          : "P$1-A",
      ));
  for (const b of $("places").querySelectorAll("button"))
    b.toggleAttribute("data-current", Number(b.dataset.id) === s.id);
  $("versions").hidden = true;
  $("name").hidden = $("eyebrow").hidden = false;
  expandFacadeOptions(false);
}
function playLabel() {
  $("play").querySelector("span").textContent =
    touring && !paused
      ? "Pause tour"
      : checkpoint || paused
        ? "Resume tour"
        : "Start tour";
  $("restartTour").hidden = !(checkpoint || touring);
  $("play")
    .querySelector("path")
    .setAttribute(
      "d",
      touring && !paused ? "M5 4h5v16H5zM14 4h5v16h-5z" : "M6 4v16l14-8z",
    );
}
function cancel() {
  if (flight || touring) {
    // A detour during the return glide must not replace the original bookmark.
    if (touring && !flight?.rejoin)
      saveTour(structuredClone({ tourIndex, delay, camera, lens, flight }));
    flight = null;
    touring = false;
    paused = false;
    playLabel();
    modeTo("fly");
    $("name").textContent = "Free flight";
    $("eyebrow").textContent = "Explore";
  }
}
function panel(open = false, help = false) {
  $("panel").hidden = !open;
  $("menu").setAttribute("aria-expanded", String(open && !help));
  $("heading").textContent = help ? "How to explore" : "Destinations";
  $("places").hidden = help;
  $("resources").hidden = help;
  $("instructions").hidden = !help;
  $("panel").scrollTop = 0;
}
// Keep approaches to the forecourt over the central steps, clear of the large trees.
// Only guided transfers need this broad detour. Zoom uses the individual crowns.
const transferArea = [18.54, -54.26, -5, 54.26, -41.74, 10];
// Route around the low branch which overhangs the terrace rail.
obstacle([30.85, -41, 31.85, -40.1], 0, 3.6);
const transferBoxes = [...boxes, transferArea, landingGlass];
const via = [
  [31.35, -39.45, 1.7],
  [26.9, 52, 2],
  [26.9, 38, 1.8],
  [24, 32, 1.8],
  [21, 22, 1.8],
  [18, 12, 1.8],
  [18, 3, 1.8],
  [18, 0.95, 1.8],
  [18, showScreen ? 8.65 : 7.45, 1.75],
  [38, showScreen ? 8.65 : 7.45, 1.8],
  ...(showScreen
    ? [
        [28, 8.65, 1.8],
        [25, 8.65, 1.8],
      ]
    : []),
  [38, -7.8, 1.8],
  [34, -8.7, 1.8],
  [34, -37, 1.8],
  [58, -37, 2.4],
  [58, -7.8, 2.5],
  [18, -37, 1.8],
  [14, -39, 2],
  [26.9, 47, 10],
  [26.9, 37, 11],
  [20, 17, 12],
  [18, 2, 11],
  [18, 1, 6],
  [18, 1, 10.18],
  [18, 1, 1.83],
  [27, 56, 26],
  [20, 10, 28],
  [22, -38, 25],
];
// Route shorter hops through open passages. A vertical hop outside the stair portal
// is available for direct jumps. The guided route below follows each flight.
// Travel between landings by the two stair flights rather than the glazed openings.
function landingLevel([x, y, z]) {
  return x > 15 && x < 21 && y < 0 && y >= -3.25 && z < 11.9
    ? Math.round((z - 1.88) / 4.2)
    : 0;
}
function route(a, b) {
  const onFlight = ([x, y, z]) =>
    x > 15 && x < 21 && y < -3.25 && y > -10 && z < 12;
  if (onFlight(a) || onFlight(b)) return freeRoute(a, b);
  const i = landingLevel(a),
    j = landingLevel(b);
  if (i === j) return freeRoute(a, b);
  if (i > j) return route(b, a)?.reverse() || null;
  const steps = i ? [a] : freeRoute(a, [18, -1.6, 1.88]);
  if (!steps) return null;
  for (let k = i; k < j; k++) {
    const z = 1.88 + k * 4.2;
    steps.push(
      [19.45, -2.9, z],
      [19.45, -8.25, z + 2.1],
      [16.55, -8.25, z + 2.1],
      [16.55, -2.9, z + 4.2],
    );
  }
  return [...steps, b];
}
function freeRoute(a, b) {
  if (clear(a, b, transferBoxes)) return [a, b];
  const nodes = [a, b, ...via],
    cost = nodes.map(() => Infinity),
    prev = [],
    done = new Set();
  cost[0] = 0;
  while (true) {
    let i = -1;
    for (let j = 0; j < nodes.length; j++)
      if (!done.has(j) && (i < 0 || cost[j] < cost[i])) i = j;
    if (i < 0 || !isFinite(cost[i])) return null;
    if (i === 1) break;
    done.add(i);
    for (let j = 1; j < nodes.length; j++)
      if (!done.has(j)) {
        const w = cost[i] + dist(nodes[i], nodes[j]);
        if (w < cost[j] && clear(nodes[i], nodes[j], transferBoxes)) {
          prev[j] = i;
          cost[j] = w;
        }
      }
  }
  const path = [b];
  for (let i = 1; i; i = prev[i]) path.unshift(nodes[prev[i]]);
  return path;
}
function leg(view, slow = false, path = null) {
  const start = camera,
    end = view;
  path = path || route(start.pos, end.pos);
  if (!path) {
    lens = viewLens(end);
    camera = { ...end, pos: end.pos.slice() };
    dirty = true;
    return null;
  }
  const lengths = [0];
  for (let i = 1; i < path.length; i++)
    lengths.push(lengths[i - 1] + dist(path[i - 1], path[i]));
  const length = lengths.at(-1);
  return {
    start,
    startLens: lens,
    end,
    path,
    lengths,
    length,
    time: 0,
    duration: slow
      ? clamp(1.15 + length * 0.19, 2.2, 7.8)
      : clamp(0.74 + length * 0.021, 0.9, 3.25),
  };
}
function moveLeg(f, dt) {
  f.time += dt;
  const t = clamp(f.time / f.duration, 0, 1),
    u = ease(t),
    d = u * f.length;
  let j = 1;
  while (j < f.path.length - 1 && f.lengths[j] < d) j++;
  const pos = mix(
    f.path[j - 1],
    f.path[j],
    (d - f.lengths[j - 1]) / Math.max(1e-6, f.lengths[j] - f.lengths[j - 1]),
  );
  const a = f.start,
    b = f.end;
  lens = f.startLens + ((f.endLens ?? viewLens(b)) - f.startLens) * u;
  camera = {
    pos,
    yaw: a.yaw + angleDiff(a.yaw, b.yaw) * u,
    pitch: a.pitch + (b.pitch - a.pitch) * u,
  };
  if (touring && f.sweep) {
    // Keep the court framed while the camera circles over the existing wing.
    const base = look(pos, mix(center, [23, 26, 6], u));
    camera.yaw = base.yaw;
    camera.pitch = base.pitch;
  }
  dirty = true;
  if (t >= 1) {
    camera = { ...b, pos: b.pos.slice() };
    return true;
  }
  return false;
}
function visit(i) {
  cancel();
  endPullback();
  panel();
  hideTip();
  resetMotion();
  modeTo("fly");
  const s = stops[i];
  if (!s) return;
  if (i === 28) s.view = home();
  label(s);
  flight = leg(s.view);
  if (flight) flight.dest = i;
  else arrive(i);
}
function arrive(i) {
  if (i === 28) {
    pivot = center.slice();
    radius = dist(camera.pos, pivot);
    modeTo("orbit");
  } else if (i < 16 || [20, 21, 22, 23, 24, 27].includes(i)) modeTo("walk");
  else modeTo("fly");
}
function spot(name, pos, target) {
  return { id: 0, name, group: "Guided tour", view: look(pos, target) };
}
const tour = [
  28,
  spot("Above the towers", [49, 75, 36], [23, 26, 6]),
  21,
  27,
  12,
  1,
  11,
  2,
  3,
  4,
  10,
  5,
  9,
  23,
  8,
];
for (let k = 0; k < 2; k++) {
  const z = 1.86 + k * 4.2;
  tour.push(
    spot("Stair hall", [19.45, -2.9, z], [19.45, -7.6, z + 1.45]),
    spot("Half landing", [19.45, -8.25, z + 2.1], [16.5, -8.3, z + 2.2]),
    spot("Return flight", [16.55, -8.25, z + 2.1], [16.55, -2.9, z + 3.6]),
    spot("Landing", [16.55, -2.7, z + 4.2], [16, -1.5, z + 4]),
    7 - k,
  );
}
tour.push(
  20,
  spot("Above the courtyard", [18, 13, 12], [21, 38, 5]),
  25,
  15,
  14,
  13,
  26,
  28,
);
let tourIndex = 0,
  delay = 0;
// The exact camera path (including the opening sweep), elapsed time and
// remaining dwell are saved independently of free navigation in this tab.
const progressKey = "eye.tour.v1." + Number(showScreen);
let checkpoint = null;
try {
  const saved = JSON.parse(sessionStorage.getItem(progressKey));
  if (
    saved?.tourIndex >= 1 &&
    saved.tourIndex <= tour.length &&
    saved.camera?.pos?.length === 3 &&
    Number.isFinite(saved.lens)
  )
    checkpoint = saved;
} catch {}
function saveTour(value) {
  checkpoint = value;
  try {
    if (value) sessionStorage.setItem(progressKey, JSON.stringify(value));
    else sessionStorage.removeItem(progressKey);
  } catch {}
}
window.addEventListener("pagehide", () => {
  if (touring) cancel();
});
function tourCaption() {
  const item = tour[tourIndex - 1];
  const s = typeof item === "number" ? stops[item] : item;
  label(s);
  $("eyebrow").textContent =
    "Tour  /  " + String(tourIndex).padStart(2, "0") + " of " + tour.length;
  return s;
}
function continueTour() {
  ({ tourIndex, delay, camera, lens, flight } = checkpoint);
  saveTour(null);
  dirty = true;
}
function rejoinTour() {
  const saved = checkpoint;
  tourIndex = saved.tourIndex;
  tourCaption();
  modeTo("fly");
  touring = true;
  paused = false;
  flight = leg(saved.camera);
  if (
    !flight ||
    (flight.length < 0.005 &&
      Math.abs(angleDiff(camera.yaw, saved.camera.yaw)) < 0.005 &&
      Math.abs(camera.pitch - saved.camera.pitch) < 0.005)
  ) {
    continueTour();
    return;
  }
  flight.endLens = saved.lens;
  flight.rejoin = true;
}
function nextLeg() {
  if (tourIndex >= tour.length) {
    saveTour(null);
    touring = false;
    playLabel();
    arrive(28);
    return;
  }
  tourIndex++;
  const s = tourCaption();
  if (s.id === 28) s.view = home();
  flight = leg(s.view, true);
  if (flight && s.name === "Above the towers") {
    const a = flight.start.pos,
      b = s.view.pos;
    const curve = Array.from({ length: 41 }, (_, i) => {
      let t = i / 40;
      return mix(mix(a, [133, 14, 57], t), mix([133, 14, 57], b, t), t);
    });
    flight = leg(s.view, true, curve);
    flight.sweep = true;
  }
}
function play() {
  endPullback();
  panel();
  hideTip();
  resetMotion();
  if (touring) paused = !paused;
  else if (checkpoint) rejoinTour();
  else {
    tourIndex = dist(camera.pos, home().pos) < 1 ? 1 : 0;
    touring = true;
    paused = false;
    modeTo("fly");
    delay = 0;
    nextLeg();
  }
  playLabel();
}
for (const [name, list] of [
  ["Steps to the Anointing", Array.from({ length: 12 }, (_, i) => i + 1)],
  ["Stair hall", [23, 20]],
  ["Existing buildings", [13, 14, 15]],
  ["Towers", [16, 17, 18, 19, 21]],
]) {
  const title = document.createElement("small");
  title.textContent = name;
  $("places").append(title);
  for (const id of list) {
    const b = document.createElement("button"),
      span = document.createElement("span");
    b.dataset.id = id;
    if (id <= 12) {
      span.className = "room-no";
      span.textContent = String(id).padStart(2, "0");
      b.append(span);
    }
    const text = document.createElement("span");
    text.className = "place-name";
    text.textContent = stops[id].name;
    if ([6, 7, 8].includes(id)) {
      const level = document.createElement("em");
      level.textContent = ["Top floor", "Middle floor", "Ground floor"][id - 6];
      text.append(level);
    }
    b.append(text);
    b.onclick = () => visit(id);
    $("places").append(b);
  }
}
$("home").onclick = () => visit(28);
$("compareWall").hidden =
  !showScreen && new URLSearchParams(location.search).get("visit") !== "24";
$("compareWall").href = showScreen ? "?visit=24" : "?visit=24&wall=1";
$("compareWall").textContent = showScreen
  ? "View the open entrance"
  : "Preview the entrance wall";
for (const id of ["walk", "fly", "orbit"]) $(id).onclick = () => switchMode(id);
$("play").onclick = play;
$("restartTour").onclick = () => {
  cancel();
  saveTour(null);
  play();
};
playLabel();
$("menu").onclick = () => panel(true);
$("help").onclick = () => panel(true, true);
$("close").onclick = () => panel();
function hideTip() {
  $("tip").hidden = true;
  hover = null;
}
function selectPoint(x, y) {
  if (!gpu) return;
  const id = gpu.pick(x, y);
  if (stops[id]) visit(id);
}
// Use the same tree centres and scales as the instanced Blender meshes. Bound
// the entire crown including the alpha-mapped sprays above the solid leaves.
const crowns = world.batches
  .slice(2, world.firstLeaves)
  .flatMap(([, , instances]) =>
    instances.map(([x, y, z, h]) => [
      x,
      y,
      h * 0.64 + 0.6,
      z + h * 1.21 + 0.75,
    ]),
  );
function nearTree([x, y, z]) {
  if (z > 25 || (x > 0 && x < 53 && y > -37 && y < 53)) return false;
  // Allow walking within the outer 25 cm of the zoom safety margin,
  // notably along the terrace at the Flow chapel.
  return crowns.some(
    ([tx, ty, r, top]) =>
      z < top - 0.15 && (x - tx) ** 2 + (y - ty) ** 2 < (r - 0.25) ** 2,
  );
}
function endPullback() {
  pullback = null;
  dirty = true;
}
function retreatPath(start) {
  // Under a canopy or on a landing, leave through the open span first.
  const [sx, sy, sz] = start.pos;
  let points = [start.pos];
  if (sx > 15 && sx < 21 && sy < 0 && sy > -10 && sz < 11.9) {
    // An inspection zoom may pass through clear glass. Foot travel and
    // destination transfers use the stairs. Keep clear of the vertical frames.
    const bay = clamp(Math.floor((sx - 15.29) / 1.807), 0, 2);
    const opening = [16.19 + bay * 1.807, 1, sz];
    if (clear(start.pos, opening)) points.push(opening);
  } else if (sx > 19.7 && sx < 30.3 && sy > 39.55 && sy < 45.3 && sz < 3.21) {
    points = route(start.pos, [26.9, 38, 1.8]) || points;
  }
  const origin = points.at(-1);
  const [x, y, z] = origin;
  const dx = -Math.sin(start.yaw),
    dy = -Math.cos(start.yaw);
  // Build a height profile along the reverse bearing. Look ahead before
  // reaching a roof, terrace, or crown so even a large pinch clears it.
  const step = 0.4,
    heights = [];
  const trees = crowns.filter(
    ([tx, ty, r, top]) =>
      top > z && Math.abs((tx - x) * dy - (ty - y) * dx) < r + step,
  );
  const slope = Math.max(0.43, Math.tan(clamp(-start.pitch, 0, 1.45)));
  for (let i = 0; i < 535; i++) {
    const d = i * step,
      u = x + dx * d,
      v = y + dy * d;
    let h = z + slope * d;
    if (
      h > 173 ||
      Math.abs(u - center[0]) > 226 ||
      Math.abs(v - center[1]) > 226
    )
      break;
    if (h < 25) {
      h = Math.max(h, flightFloor([u, v, h]));
      for (const [x0, y0, , x1, y1, top] of boxes)
        if (
          u >= x0 - step &&
          u <= x1 + step &&
          v >= y0 - step &&
          v <= y1 + step
        )
          h = Math.max(h, top + 0.9);
      for (const [tx, ty, r, top] of trees)
        if ((u - tx) ** 2 + (v - ty) ** 2 < (r + step) ** 2)
          h = Math.max(h, top);
    }
    heights.push(h);
  }
  // Round the approach to the highest obstacle, never descending behind it.
  for (let i = heights.length - 2; i >= 0; --i)
    heights[i] = Math.max(heights[i], heights[i + 1] - step * 1.65);
  let high = z;
  for (let i = 0; i < heights.length; i++) {
    high = Math.max(high, heights[i]);
    const p = [x + i * step * dx, y + i * step * dy, high];
    if (!clear(points.at(-1), p)) break;
    if (dist(points.at(-1), p) > 0.0001) points.push(p);
  }
  const lengths = [0];
  for (let i = 1; i < points.length; i++)
    lengths.push(lengths[i - 1] + dist(points[i - 1], points[i]));
  return { points, lengths };
}
function pullAway(amount) {
  if (!pullback) {
    const view = basis(camera);
    const depth =
      mode === "orbit" ? radius : clamp(gpu.focusDistance(view) || 15, 1, 110);
    const target =
      mode === "orbit" ? pivot : add(camera.pos, mul(view.forward, depth));
    const path = retreatPath(camera);
    pullback = {
      start: camera,
      mode,
      startLens: lens,
      t: 0,
      target,
      depth,
      ...path,
    };
    velocity = [0, 0, 0];
    if (mode !== "orbit") keys.clear();
    turnRate = 0;
    if (mode !== "orbit") modeTo("fly");
    $("hint").textContent = "Zoom out for a wider view · Zoom in to return";
  }
  const f = pullback;
  const speed = clamp(f.depth, 6, 75);
  const length = f.lengths.at(-1);
  const maxT = Math.log1p(length / speed) + 0.6;
  f.t = clamp(f.t + amount, 0, maxT);
  if (f.t < 0.0001) {
    camera = f.start;
    lens = f.startLens;
    modeTo(f.mode);
    if (mode === "orbit") radius = f.depth;
    endPullback();
    return;
  }
  const d = Math.min(length, speed * Math.expm1(f.t));
  let i = 1;
  while (i < f.lengths.length - 1 && f.lengths[i] < d) i++;
  const pos = length
    ? mix(
        f.points[i - 1],
        f.points[i],
        (d - f.lengths[i - 1]) / (f.lengths[i] - f.lengths[i - 1]),
      )
    : f.start.pos.slice();
  camera = look(pos, f.target);
  if (mode === "orbit") radius = dist(pos, pivot);
  // Gradually leave the wide architectural lens as more space opens up.
  // At the site boundary, continue optically rather than crossing the terrain.
  const ratio = Math.max(1, dist(pos, f.target) / f.depth);
  // Give a little optical room when a close obstacle requires lifting first.
  const rising = clamp((pos[2] - f.start.pos[2]) / Math.max(1, d), 0, 1);
  const margin =
    1 +
    0.31 *
      rising *
      ease(Math.min(1, f.t / 0.48)) *
      (1 - ease(clamp((f.t - 0.55) / 1.5, 0, 1)));
  lens =
    margin *
    Math.max(1, f.startLens / Math.pow(ratio, 0.52)) *
    Math.exp(Math.max(0, f.t - (maxT - 0.6)));
  dirty = true;
}
function zoom(amount) {
  if (flight?.dest) {
    wheel = clamp(wheel + amount, -0.65, 0.65);
    return;
  }
  if (pullback || amount > 0) return pullAway(amount);
  if (lens > 1 && amount < 0) {
    const change = Math.max(amount, -Math.log(lens));
    delete camera.fit;
    lens = Math.max(1, lens * Math.exp(change));
    amount -= change;
    dirty = true;
    if (Math.abs(amount) < 1e-6) return;
  }
  if (mode === "orbit") {
    orbit(
      camera.yaw,
      camera.pitch,
      clamp(radius * Math.exp(amount), 0.45, 215),
    );
  } else {
    const start = camera.pos;
    const speed = mode === "walk" ? 5 : clamp(start[2] * 0.55, 8, 36);
    const delta = mul(levelForward(), -amount * speed);
    moveBy(delta);
  }
}
function prepareZoom() {
  // Preserve a selected destination through trackpad momentum and pinch events.
  if (!flight?.dest) cancel();
  hideTip();
}
canvas.oncontextmenu = (e) => e.preventDefault();
canvas.onpointerdown = (e) => {
  if (!$("panel").hidden) {
    panel();
    return;
  }
  hideTip();
  wheel = 0;
  canvas.setPointerCapture(e.pointerId);
  points.set(e.pointerId, [e.clientX, e.clientY]);
  if (points.size > 1) {
    pinch = dist(...points.values());
    dragged = true;
    return;
  }
  mouse = { x: e.clientX, y: e.clientY, pan: e.button !== 0 || e.shiftKey };
  dragged = false;
};
canvas.onpointermove = (e) => {
  if (!points.has(e.pointerId)) {
    if (e.pointerType === "mouse" && !flight && !touring)
      hover = [e.clientX, e.clientY];
    return;
  }
  points.set(e.pointerId, [e.clientX, e.clientY]);
  if (points.size > 1) {
    const d = dist(...points.values());
    prepareZoom();
    zoom(Math.log(Math.max(1, pinch) / Math.max(1, d)));
    pinch = d;
    return;
  }
  if (!mouse) return;
  const x = e.clientX - mouse.x,
    y = e.clientY - mouse.y;
  if (!dragged && Math.hypot(x, y) < 3) return;
  cancel();
  if (pullback) {
    endPullback();
    wheel = 0;
    modeTo(mode);
  }
  dragged = true;
  mouse.x = e.clientX;
  mouse.y = e.clientY;
  if (mode === "orbit") {
    if (mouse.pan) {
      const { right, up } = basis(camera);
      const offset = mul(
        add(mul(right, -x), mul(up, y)),
        (radius * 2 * halfFov()) / innerHeight,
      );
      orbit(camera.yaw, camera.pitch, radius, add(pivot, offset));
    } else {
      orbit(
        camera.yaw - x * 0.005,
        clamp(camera.pitch - y * 0.0045, -1.52, 1.35),
        radius,
      );
    }
  } else if (mode === "fly" && !mouse.pan) {
    // Suppress a little cross-axis noise from a mostly straight trackpad drag.
    if (Math.abs(x) > Math.abs(y) * 0.14) camera.yaw += x * 0.004;
    if (Math.abs(y) > Math.abs(x) * 0.14)
      moveBy(
        mul(
          levelForward(),
          (-y * clamp(camera.pos[2] * 0.65, 12, 70)) / innerHeight,
        ),
      );
    dirty = true;
  } else {
    camera.yaw += x * 0.004;
    camera.pitch = clamp(camera.pitch - y * 0.0036, -1.31, 1.31);
    dirty = true;
  }
};
canvas.onpointerup = (e) => {
  points.delete(e.pointerId);
  if (mouse && !mouse.pan && !dragged && e.button === 0)
    selectPoint(e.clientX, e.clientY);
  mouse = null;
};
canvas.onpointercancel = (e) => {
  points.delete(e.pointerId);
  mouse = null;
};
canvas.onpointerleave = hideTip;
canvas.onwheel = (e) => {
  e.preventDefault();
  prepareZoom();
  const delta =
    e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? innerHeight : 1);
  if (delta * wheel < 0) wheel = 0;
  wheel = clamp(wheel + delta * 0.0015, -0.42, 0.42);
};
for (const [n, a] of [
  ["plus", -1],
  ["minus", 1],
]) {
  const b = $(n);
  b.onpointerdown = (e) => {
    prepareZoom();
    b.setPointerCapture(e.pointerId);
    hold = a;
    wheel = 0;
    zoom(a * 0.16);
  };
  b.onlostpointercapture = b.onpointerup = b.onpointercancel = () => (hold = 0);
  b.onclick = (e) => {
    if (!e.detail) {
      prepareZoom();
      zoom(a * 0.19);
    }
  };
}
window.onkeydown = (e) => {
  if (e.metaKey || e.altKey || e.ctrlKey) return;
  if (e.code === "Escape") {
    if (!$("choices").hidden) expandFacadeOptions(false);
    if (document.body.classList.contains("presenting")) {
      document.body.classList.remove("presenting");
      return;
    }
    panel();
    cancel();
    return;
  }
  if (e.code === "KeyV" && !e.repeat) {
    showReticle = !showReticle;
    dirty = true;
    return;
  }
  if (
    e.code === "KeyF" &&
    !e.repeat &&
    !flight &&
    !touring &&
    $("panel").hidden
  ) {
    selectPoint(innerWidth / 2, innerHeight / 2);
    return;
  }
  if (e.code === "KeyP" && !e.repeat) {
    panel();
    hideTip();
    document.body.classList.toggle("presenting");
    return;
  }
  if (e.code === "KeyH") {
    visit(28);
    return;
  }
  if (
    e.code === "Space" &&
    (touring ||
      (checkpoint && $("panel").hidden && $("choices").hidden) ||
      document.activeElement.tagName !== "BUTTON")
  ) {
    e.preventDefault();
    if (!e.repeat) play();
    return;
  }
  if (
    !/^(Arrow(Up|Down|Right|Left)|Key[WASDEQ]|Shift(Left|Right))$/.test(e.code)
  )
    return;
  e.preventDefault();
  cancel();
  hideTip();
  if (
    mode === "orbit" &&
    !e.code.startsWith("Shift") &&
    !/^Arrow(Up|Down)$/.test(e.code)
  )
    modeTo("fly");
  if (
    pullback &&
    !e.code.startsWith("Shift") &&
    !(mode === "orbit" && /^Arrow(Up|Down)$/.test(e.code))
  ) {
    endPullback();
    wheel = 0;
    modeTo(mode);
  }
  keys.add(e.code);
};
window.onkeyup = (e) => keys.delete(e.code);
window.onblur = () => {
  resetMotion();
  mouse = null;
  points.clear();
};
window.onresize = () => {
  if (camera.fit) lens = viewLens(camera);
  if (pullback?.start.fit) {
    pullback.startLens = viewLens(pullback.start);
    pullAway(0);
  }
  dirty = true;
};
const museum=museumVisit();
let before = 0;
function frame(time) {
  const dt = Math.min((time - before) / 1000, 0.095);
  before = time;
  if(museum.inside){museum.tick(dt);requestAnimationFrame(frame);return}
  const down = (a, b) => Number(keys.has(a) || keys.has(b));
  if (flight && !paused && moveLeg(flight, dt)) {
    const { dest, landing, rejoin } = flight;
    flight = null;
    if (rejoin) continueTour();
    else if (landing) modeTo("walk");
    else if (!touring) arrive(dest);
    else delay = tour[tourIndex - 1]?.id === 0 ? 0.12 : museumRooms[lastStop] ? 3.6 : 1.02;
  }
  if (touring && !paused && !flight && (delay -= dt) <= 0) nextLeg();
  if (hold) zoom(hold * dt * 1.08);
  if (!flight && Math.abs(wheel) > 0.0005) {
    const d = wheel * (1 - Math.exp(-dt * 16));
    wheel -= d;
    zoom(d);
  }
  if (!flight && !touring && mode === "walk") {
    // A frontage can start above head height. Ease down only when walking.
    if (camera.lowering) {
      camera.lift *= Math.exp(-dt * 5);
      if (camera.lift < 0.002) {
        delete camera.lift;
        delete camera.lowering;
      }
    }
    const z = floorAt(camera.pos) + eyeHeight + (camera.lift || 0),
      dz = z - camera.pos[2];
    if (Math.abs(dz) > 0.001) {
      camera.pos[2] += dz * (1 - Math.exp(-dt * 10));
      dirty = true;
    }
  }
  if (!flight && !touring && !pullback) {
    const steer = down("ArrowRight") - down("ArrowLeft");
    turnRate +=
      (steer * 1.42 - turnRate) * (1 - Math.exp(-dt * (steer ? 15 : 28)));
    if (Math.abs(turnRate) > 0.001) {
      camera.yaw += turnRate * dt;
      dirty = true;
    }
  }
  if (mode === "orbit" && !flight) {
    const direction = down("ArrowDown") - down("ArrowUp");
    if (direction) zoom(direction * dt * 0.88);
  } else if (
    !flight &&
    !touring &&
    (keys.size || Math.hypot(...velocity) > 0.01)
  ) {
    const motion = add(
      add(
        mul(
          levelForward(),
          down("KeyW", "ArrowUp") - down("KeyS", "ArrowDown"),
        ),
        mul(basis(camera).right, down("KeyD") - down("KeyA")),
      ),
      [0, 0, mode === "fly" ? down("KeyE") - down("KeyQ") : 0],
    );
    const speed =
      (mode === "walk" ? 2.75 : clamp(camera.pos[2] * 0.52, 4.3, 32)) *
      (down("ShiftLeft", "ShiftRight") ? 2.1 : 1);
    const length = Math.hypot(...motion);
    const target = mul(motion, speed / Math.max(1, length));
    velocity = mix(velocity, target, 1 - Math.exp(-dt * (length ? 14 : 28)));
    moveBy(mul(velocity, dt));
  }
  if (dirty) {
    // Also protect transitions from manually chosen positions outside the campus.
    const minimum =
      mode === "walk" ? floorAt(camera.pos) + 0.8 : flightFloor(camera.pos);
    if (camera.pos[2] < minimum) camera.pos[2] = minimum;
    $("reticle").toggleAttribute(
      "hidden",
      !showReticle || mode === "orbit" || !!flight || touring,
    );
    const view = basis(camera);
    positionFacadeOptions(view);
    gpu.draw(view);
    dirty = false;
  }
  museum.prompt();
  if (hover && time - lastPick > 95 && !mouse) {
    const [x, y] = hover,
      id = gpu.pick(x, y);
    lastPick = time;
    hover = null;
    const t = $("tip");
    t.hidden = !stops[id];
    canvas.style.cursor = stops[id] ? "pointer" : "grab";
    if (stops[id]) {
      t.textContent = (id <= 12 ? "Room " + id + " · " : "") + stops[id].name;
      t.style.left = clamp(x + 15, 6, innerWidth - t.offsetWidth - 10) + "px";
      t.style.top = Math.min(y + 17, innerHeight - t.offsetHeight - 10) + "px";
    }
  }
  requestAnimationFrame(frame);
}
renderer(canvas)
  .then(async (r) => {
    await facadeDesigns(r);
    gpu = r;
    const start = Number(new URLSearchParams(location.search).get("visit"));
    const s = stops[start] || stops[22];
    camera = { ...s.view, pos: s.view.pos.slice() };
    lens = viewLens(s.view);
    label(s);
    arrive(s.id);
    if (start === 15 && new URLSearchParams(location.search).get("angle") === "corner") {
      modeTo("fly");
      camera=look([31.67,-41.8,4.45],[41.5,-28.8,4.55]);
      lens=Math.max(1.16,1.72*innerHeight/innerWidth);
    }
    frame(performance.now());
    $("loading").hidden = true;
    if(new URLSearchParams(location.search).get('inside')==='1')museum.enter(start);
  })
  .catch((e) => {
    console.error(e);
    $("message").textContent = e.message;
    $("loading").querySelector("a").hidden = false;
  });
