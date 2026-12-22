"use strict";
// Camera, input, places and the readout. Conventions follow the published tour (tour.js): yaw 0 looks
// along +Y, positions are Blender metres, and the three modes are Walk, Fly and Orbit.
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
const NAV = CAMPUS.nav,
  halfFov = () => Math.max(0.46, (0.43 * canvas.clientHeight) / canvas.clientWidth);
function look(pos, target) {
  const [x, y, z] = sub(target, pos);
  return { pos, yaw: Math.atan2(x, y), pitch: Math.atan2(z, Math.hypot(x, y)) };
}
function basis({ pos, yaw, pitch }) {
  const sx = Math.sin(yaw),
    cx = Math.cos(yaw),
    sp = Math.sin(pitch),
    cp = Math.cos(pitch);
  return { pos, forward: [sx * cp, cx * cp, sp], right: [cx, -sx, 0], up: [-sx * sp, -cx * sp, cp], angle: halfFov() };
}
let manifest,
  gpu,
  stream,
  ground = null,
  places = [],
  camera = look([120, -160, 120], [40, -5, 0]),
  pivot = [40, -5, 0],
  radius = 200,
  mode = "orbit",
  feet = 0,
  flight = null,
  dirty = true,
  seen = -1;
let keys = new Set(),
  hold = 0,
  wheel = 0,
  mouse = null,
  dragged = false,
  points = new Map(),
  pinch = 0,
  velocity = [0, 0, 0],
  turnRate = 0;
const frames = [];
let frameMs = 16.7,
  drawMs = 0;

// ---------- ground ----------
const topAt = (x, y) => (ground ? ground.floor(x, y, Infinity) : -Infinity);
function heightAbove(p) {
  const f = ground ? ground.floor(p[0], p[1], p[2] + 0.5) : -Infinity;
  return Math.max(0.2, p[2] - (isFinite(f) ? f : manifest.bounds[2]));
}
// Where the centre of the view meets the model, for orbiting and for aiming the shadow cascades.
function focusDistance(view) {
  if (!ground) return view.forward[2] < -0.05 ? clamp((view.pos[2] - 0) / -view.forward[2], 2, 1500) : 400;
  for (let t = 1.5; t < 1500; t += Math.max(0.75, t * 0.04)) {
    const p = add(view.pos, mul(view.forward, t));
    if (p[2] <= topAt(p[0], p[1]) && (ground.solid(...p) !== null ||
        ground.floor(p[0], p[1], p[2] + 0.05) >= p[2])) return t;
  }
  return 1500;
}
const inWorld = (p) =>
  p[0] > manifest.bounds[0] - 200 && p[0] < manifest.bounds[3] + 200 && p[1] > manifest.bounds[1] - 200 && p[1] < manifest.bounds[4] + 200 && p[2] < NAV.top;
// Travel speed, set by the owner with the - / + pill or [ and ] (asked for 20 Dec: "faster or slower when I press forward").
const PACES = [0.25, 0.5, 1, 2, 4, 8];
let travel = PACES.includes(+preferences.get("campus-pace")) ? +preferences.get("campus-pace") : 1;
function setPace(step) {
  travel = PACES[clamp(PACES.indexOf(travel) + step, 0, PACES.length - 1)];
  preferences.set("campus-pace", travel);
  $("pace-value").textContent = (travel < 1 ? (travel === 0.25 ? "¼" : "½") : travel) + "×";
  $("pace-slower").disabled = travel === PACES[0];
  $("pace-faster").disabled = travel === PACES[PACES.length - 1];
}
function moveBy(v) {
  // One axis at a time so a diagonal move slides along a wall instead of stopping.
  const count = Math.max(1, Math.ceil(Math.hypot(...v) / 0.25));
  for (let k = 0; k < count; k++)
    for (const axis of [2, 0, 1]) {
      const d = v[axis] / count;
      if (!d || (axis === 2 && mode === "walk")) continue;
      const p = camera.pos.slice();
      p[axis] += d;
      if (!inWorld(p)) continue;
      if (mode === "walk") {
        if (!ground) continue;
        const g = ground.floor(p[0], p[1], feet + NAV.step);
        if (!isFinite(g)) continue;
        // Feel ahead a body's width, in steps short enough that a closed door leaf (85 mm) cannot slip between two of them.
        let blocked = false;
        for (let reach = 0; reach <= 0.3 && !blocked; reach += 0.075) {
          const ahead = p.slice();
          ahead[axis] += Math.sign(d) * reach;
          blocked = ground.solid(ahead[0], ahead[1], g + 0.5) !== null;
        }
        if (blocked) continue;
        feet = g;
      } else if (ground) {
        if (ground.solid(p[0], p[1], p[2]) !== null) continue;
        const f = ground.floor(p[0], p[1], p[2] + 0.4);
        if (isFinite(f) && p[2] < f + 0.6) {
          if (axis === 2) continue;
          p[2] = f + 0.6;
        }
      }
      camera.pos = p;
      dirty = true;
    }
}
function orbit(yaw, pitch, distance, target = pivot) {
  const pos = sub(target, mul(basis({ yaw, pitch }).forward, distance));
  if (!inWorld(pos)) return;
  // In the stair tower there can be three floors and a roof above the visitor.
  // Check the camera's own floor and solid volume, not the top of the building.
  if (ground && pos[2] < topAt(pos[0], pos[1]) + 0.5) {
    const floor = ground.floor(pos[0], pos[1], pos[2] + 0.1);
    if (pos[2] < floor + 0.5 || ground.solid(...pos) !== null) {
      if (pitch !== camera.pitch && yaw !== camera.yaw) orbit(yaw, camera.pitch, distance, target);
      return;
    }
  }
  camera = { pos, yaw, pitch };
  pivot = target;
  radius = distance;
  dirty = true;
}

// ---------- modes ----------
const levelForward = () => [Math.sin(camera.yaw), Math.cos(camera.yaw), 0];
function resetMotion() {
  keys.clear();
  turnRate = hold = wheel = 0;
  velocity = [0, 0, 0];
}
function modeTo(m) {
  mode = m;
  dirty = true;
  for (const id of ["walk", "fly", "orbit"]) {
    $(id).classList.toggle("on", id === m);
    $(id).setAttribute("aria-pressed", String(id === m));
  }
  const touch = matchMedia("(pointer:coarse)").matches;
  $("hint").textContent = touch
    ? { orbit: "Drag to orbit · Pinch to zoom", fly: "Drag up to advance · Drag sideways to turn · Pinch to move", walk: "Drag to look · Hold + or − to move" }[m]
    : { orbit: "Drag to orbit · Scroll to zoom · Right-drag to pan", fly: "Drag up to advance · Right-drag to look · E / Q for height · [ ] speed", walk: "Drag to look around · Arrow keys to walk and turn · [ ] speed" }[m];
}
function switchMode(next) {
  resetMotion();
  panel();
  flight = null;
  if (mode === next) return;
  if (next === "orbit") {
    const view = basis(camera);
    radius = clamp(focusDistance(view), 2, 1200);
    pivot = add(camera.pos, mul(view.forward, radius));
  }
  if (next === "walk") {
    // Land on whatever is under the camera, then follow the ground from there.
    const g = ground ? ground.floor(camera.pos[0], camera.pos[1], camera.pos[2] + 0.2) : -Infinity;
    if (!isFinite(g)) return;
    feet = g;
    const view = { pos: [camera.pos[0], camera.pos[1], g + NAV.eye], yaw: camera.yaw, pitch: clamp(camera.pitch, -0.1, 0.3) };
    flyTo(view, () => modeTo("walk"), clamp(Math.abs(camera.pos[2] - view.pos[2]) * 0.03, 0.3, 1.6));
    return;
  }
  modeTo(next);
}

// ---------- flights and places ----------
function flyTo(view, after, seconds) {
  const length = dist(camera.pos, view.pos);
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) seconds = 0.001;
  flight = {
    a: { ...camera, pos: camera.pos.slice() },
    b: view,
    time: 0,
    duration: seconds ?? clamp(0.9 + length * 0.0042, 1, 4.6),
    lift: length > 90 ? clamp(length * 0.14, 0, 130) : 0, // long hops arc over the roofs
    after,
  };
}
function stepFlight(dt) {
  const f = flight;
  f.time += dt;
  const t = clamp(f.time / f.duration, 0, 1),
    u = ease(t);
  const pos = mix(f.a.pos, f.b.pos, u);
  pos[2] += f.lift * Math.sin(Math.PI * u);
  camera = { pos, yaw: f.a.yaw + angleDiff(f.a.yaw, f.b.yaw) * u, pitch: f.a.pitch + (f.b.pitch - f.a.pitch) * u };
  dirty = true;
  if (t >= 1) {
    camera = { ...f.b, pos: f.b.pos.slice() };
    flight = null;
    f.after?.();
  }
}
// Stand back far enough to fit the place, on the sunlit side unless the place says otherwise.
function frame(place) {
  const at = place.at.slice();
  if (at[2] == null) at[2] = isFinite(topAt(at[0], at[1])) ? Math.min(topAt(at[0], at[1]), 40) : 0;
  if (place.eye) return { view: look(place.eye.slice(), at), at, distance: dist(place.eye, at) };
  const from = place.from || [0.72, -0.69],
    pitch = place.pitch ?? 0.5;
  const distance = (place.r * 1.2) / Math.min(halfFov(), (halfFov() * canvas.clientWidth) / canvas.clientHeight);
  const pos = add(at, [from[0] * distance * Math.cos(pitch), from[1] * distance * Math.cos(pitch), distance * Math.sin(pitch)]);
  return { view: look(pos, at), at, distance };
}
let current = null; // the place in the title, until the visitor wanders off
function label(name, group, id) {
  current = places.find((p) => p.id === id) || null;
  $("name").textContent = name;
  $("eyebrow").textContent = group;
  for (const b of $("places").querySelectorAll("button")) b.toggleAttribute("data-current", b.dataset.id === id);
}
function updateAddress(url) {
  if (url.href === location.href) return;
  // Safari rate-limits rapid history changes. A rejected update must not cancel travel.
  try { history.replaceState(null, "", url); } catch {}
}
function visit(id, instant) {
  const place = places.find((p) => p.id === id);
  if (!place) return;
  // A link copied after changing rooms should never return to the previous wall.
  const url = new URL(location.href);
  if (place.home) url.searchParams.delete("visit");
  else url.searchParams.set("visit", id);
  updateAddress(url);
  compare(false);
  pendingPhotos = place.design;
  panel();
  resetMotion();
  label(place.name, place.group, place.id);
  const { view, at, distance } = frame(place);
  modeTo("fly");
  flyTo(
    view,
    () => {
      pivot = at;
      radius = distance;
      modeTo("orbit");
    },
    instant ? 0.001 : undefined,
  );
}
function cancel() {
  if (!flight) return;
  pendingPhotos = null;
  flight = null;
  modeTo("fly");
  label("Free flight", "Explore");
}
function panel(open = false, help = false) {
  if (open) { pendingPhotos = null; compare(false); }
  $("panel").hidden = !open;
  $("menu").setAttribute("aria-expanded", String(open && !help));
  $("heading").textContent = help ? "How to explore" : "Places";
  $("directory").hidden = help;
  if (open) {
    resetMotion();
    if (!help) {
      $("search").value = "";
      selectGroup(false);
      if (matchMedia("(pointer:fine)").matches) $("search").focus({ preventScroll: true });
    }
  }
  $("instructions").hidden = !help;
  $("panel").scrollTop = 0;
}
let otherPlaces = false;
function selectGroup(other) {
  otherPlaces = other;
  $("museums").setAttribute("aria-pressed", String(!other));
  $("unlabeled").setAttribute("aria-pressed", String(other));
  listPlaces();
}
const searchable = (s) => s.toLowerCase().normalize("NFD").replace(/['’]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
function listPlaces() {
  const query = searchable($("search").value);
  const list = $("places");
  list.replaceChildren();
  $("groups").hidden = !!query;
  let group;
  for (const place of places) {
    if (place.alias) continue;
    const terms = searchable([place.name, place.group, place.keywords].join(" "));
    if (query ? !query.split(" ").every((word) => terms.includes(word)) : Boolean(place.unlabeled) !== otherPlaces) continue;
    if (group !== place.group) {
      const title = document.createElement("small");
      title.textContent = group = place.group;
      list.append(title);
    }
    const b = document.createElement("button");
    b.dataset.id = place.id;
    b.textContent = place.name;
    b.toggleAttribute("data-current", current?.id === place.id);
    b.onclick = () => visit(place.id);
    list.append(b);
  }
  if (!list.childElementCount) {
    const empty = document.createElement("p");
    empty.textContent = "No matching places";
    list.append(empty);
  }
  list.scrollTop = 0;
}
$("museums").onclick = () => selectGroup(false);
$("unlabeled").onclick = () => selectGroup(true);
$("search").oninput = listPlaces;
$("search").onkeydown = (e) => {
  if (e.key === "Enter") $("places").querySelector("button")?.click();
  if (e.key === "ArrowDown") {
    e.preventDefault();
    $("places").querySelector("button")?.focus();
  }
};

// ---------- input ----------
function zoom(amount) {
  if (flight) return;
  if (mode === "orbit") return orbit(camera.yaw, camera.pitch, clamp(radius * Math.exp(amount), 2, 2500));
  const speed = (mode === "walk" ? 5 : clamp(heightAbove(camera.pos) * 0.9, 8, 140)) * travel;
  moveBy(mul(mode === "walk" ? levelForward() : basis(camera).forward, -amount * speed));
}
canvas.oncontextmenu = (e) => e.preventDefault();
canvas.onpointerdown = (e) => {
  if (!$("panel").hidden) return panel();
  wheel = 0;
  if (points.size >= 2) return;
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
  if (!points.has(e.pointerId)) return;
  points.set(e.pointerId, [e.clientX, e.clientY]);
  if (points.size > 1) {
    const d = dist(...points.values());
    cancel();
    zoom(clamp(Math.log(Math.max(1, pinch) / Math.max(1, d)), -0.18, 0.18));
    pinch = d;
    return;
  }
  if (!mouse) return;
  const x = e.clientX - mouse.x,
    y = e.clientY - mouse.y;
  if (!dragged && Math.hypot(x, y) < 3) return;
  cancel();
  dragged = true;
  mouse.x = e.clientX;
  mouse.y = e.clientY;
  if (mode === "orbit") {
    if (mouse.pan) {
      const { right, up } = basis(camera);
      orbit(camera.yaw, camera.pitch, radius, add(pivot, mul(add(mul(right, -x), mul(up, y)), (radius * 2 * halfFov()) / canvas.clientHeight)));
    } else orbit(camera.yaw - x * 0.005, clamp(camera.pitch - y * 0.0045, -1.52, 1.35), radius);
  } else if (mode === "fly" && !mouse.pan) {
    // Ignore a little cross-axis noise from a mostly straight trackpad drag.
    if (Math.abs(x) > Math.abs(y) * 0.14) camera.yaw += x * 0.004;
    if (Math.abs(y) > Math.abs(x) * 0.14) moveBy(mul(levelForward(), (-y * clamp(heightAbove(camera.pos) * 0.9, 14, 260) * travel) / canvas.clientHeight));
    dirty = true;
  } else {
    camera.yaw += x * 0.004;
    camera.pitch = clamp(camera.pitch - y * 0.0036, -1.31, 1.31);
    dirty = true;
  }
};
canvas.onlostpointercapture = canvas.onpointerup = canvas.onpointercancel = (e) => {
  if (!points.delete(e.pointerId)) return;
  const remaining = points.values().next().value;
  mouse = remaining ? { x: remaining[0], y: remaining[1], pan: false } : null;
};
canvas.onwheel = (e) => {
  e.preventDefault();
  cancel();
  const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? canvas.clientHeight : 1);
  if (delta * wheel < 0) wheel = 0;
  wheel = clamp(wheel + delta * 0.0015, -0.42, 0.42);
};
for (const [id, direction] of [
  ["plus", -1],
  ["minus", 1],
]) {
  const b = $(id);
  b.onpointerdown = (e) => {
    cancel();
    b.setPointerCapture(e.pointerId);
    hold = direction;
    wheel = 0;
  };
  b.onlostpointercapture = b.onpointerup = b.onpointercancel = () => (hold = 0);
  b.onclick = (e) => {
    if (!e.detail) (cancel(), zoom(direction * 0.19)); // keyboard activation
  };
}
window.onkeydown = (e) => {
  if ($("zoomed").open || e.metaKey || e.altKey || e.ctrlKey) return;
  if (e.code === "Escape" && e.target === $("search") && e.target.value) { e.preventDefault(); e.target.value = ""; listPlaces(); return; }
  if (e.code === "Escape" && !$("reference").hidden) return compare(false);
  if (e.code === "KeyP") compare(false);
  if (e.code === "Escape") {
    if (!$("choices").hidden) expandDesigns(false);
    document.body.classList.remove("presenting");
    panel();
    cancel();
    return;
  }
  if (!$("panel").hidden || e.target === $("search")) return;
  if (e.repeat && /^Key[IPH]$/.test(e.code)) return;
  if (e.code === "KeyI") return void ($("stats").hidden = !$("stats").hidden);
  if (e.code === "KeyP") return void (panel(), document.body.classList.toggle("presenting"));
  if (e.code === "KeyH") return visit(places.find((p) => p.home)?.id);
  if (e.code === "BracketLeft" || e.code === "Minus" || e.code === "NumpadSubtract") return void (e.preventDefault(), setPace(-1));
  if (e.code === "BracketRight" || e.code === "Equal" || e.code === "NumpadAdd") return void (e.preventDefault(), setPace(1));
  if (!/^(Arrow(Up|Down|Right|Left)|Key[WASDEQ]|Shift(Left|Right))$/.test(e.code)) return;
  e.preventDefault();
  cancel();
  if (mode === "orbit" && !e.code.startsWith("Shift") && !/^Arrow(Up|Down)$/.test(e.code)) modeTo("fly");
  keys.add(e.code);
};
window.onkeyup = (e) => keys.delete(e.code);
window.onblur = () => {
  resetMotion();
  mouse = null;
  points.clear();
};
let resizing = 0;
window.onresize = () => {
  dirty = true;
  if (!CAMPUS.lite) return;
  // Keep the existing frame during address-bar animations and orientation changes.
  clearTimeout(resizing);
  resizing = setTimeout(() => { resizing = 0; dirty = true; }, 120);
};
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    window.onblur();
    checkpoint();
  } else dirty = true;
});
$("home").onclick = () => visit(places.find((p) => p.home)?.id);
$("menu").onclick = () => panel(true);
$("help").onclick = () => panel(true, true);
$("close").onclick = () => panel();
for (const id of ["walk", "fly", "orbit"]) $(id).onclick = () => switchMode(id);
$("pace-slower").onclick = () => setPace(-1);
$("pace-faster").onclick = () => setPace(1);
setPace(0);

// ---------- wall designs ----------
// A visit opens the photo tray once. Looking around on foot never resizes the view
// automatically. Only explicit 3D choices travel in a shared URL.
let pendingPhotos, photo;
const parseChoices = (text) => Object.fromEntries((text || "").split(",").map((s) => s.split(":")).filter(([room, n]) => room && /^\d+$/.test(n)).map(([room, n]) => [room, +n]));
let rooms = [],
  picked = null, // the room the picker is showing
  lastView = null;
function choose(room, n, save) {
  const r = rooms.find((x) => x.room === room);
  if (!r || (n !== 0 && !r.options.some((o) => o.n === n))) return false;
  gpu.choose(room, n);
  if (save) {
    // The address bar says what is on show, so the link can be shared.
    const url = new URL(location.href),
      changed = rooms.filter((x) => gpu.chosen[x.room] !== 0);
    if (changed.length) url.searchParams.set("design", changed.map((x) => x.room + ":" + gpu.chosen[x.room]).join(","));
    else url.searchParams.delete("design");
    const place = places.find((p) => p.design === room);
    if (place) url.searchParams.set("visit", place.id); // and opens at this wall
    updateAddress(url);
  }
  if (picked === r) showChoice();
  return true;
}
function showChoice() {
  const n = gpu.chosen[picked.room];
  for (const b of $("choices").children) b.setAttribute("aria-pressed", String(+b.dataset.n === n));
  $("selectedDesign").textContent = n ? String(n) : "Bare";
  if (picked.mockups?.[n]) photo = n;
  if (!$("reference").hidden) preview(photo);
  dirty = true;
}
function preview(n) {
  photo = n;
  const option = picked.options.find((o) => o.n === n);
  $("referenceName").textContent = option.title;
  $("referenceImage").alt = picked.name + " — " + option.title;
  if ($("referenceImage").getAttribute("src") !== picked.mockups[n]) $("referenceImage").src = picked.mockups[n];
  for (const b of $("photos").children) b.setAttribute("aria-pressed", String(+b.dataset.n === n));
  $("applyPhoto").textContent = gpu.chosen[picked.room] === n ? "Remove from wall" : "Show on wall";
}
function compare(open) {
  if (open === !$("reference").hidden) return;
  if (open) {
    const options = picked.options.filter((o) => picked.mockups?.[o.n]);
    if (!options.length) return;
    $("referenceRoom").textContent = picked.name || picked.room;
    $("photos").hidden = options.length < 2;
    $("photos").replaceChildren();
    if (options.length > 1) for (const o of options) {
      const b = document.createElement("button"), img = new Image();
      b.dataset.n = o.n;
      img.alt = b.title = o.title;
      img.src = picked.mockups[o.n];
      b.append(img);
      b.onclick = () => preview(o.n);
      $("photos").append(b);
    }
    preview(photo);
  }
  if ($("zoomed").open) $("zoomed").close();
  $("reference").hidden = !open;
  $("compare").setAttribute("aria-expanded", String(open));
  document.body.classList.toggle("comparing", open);
  dirty = true;
}
$("applyPhoto").onclick = () => choose(picked.room, gpu.chosen[picked.room] === photo ? 0 : photo, true);
$("compare").onclick = () => { compare(true); $("dismiss").focus(); };
$("dismiss").onclick = () => { compare(false); $("compare").focus(); };
$("enlarge").onclick = () => {
  resetMotion();
  $("largeImage").src = $("referenceImage").src;
  $("largeImage").alt = $("referenceImage").alt;
  $("zoomed").showModal();
};
$("minimize").onclick = $("largeImage").onclick = () => $("zoomed").close();

function expandDesigns(open) {
  $("choices").hidden = !open;
  $("showDesigns").setAttribute("aria-expanded", String(open));
  if (lastView) placePicker(lastView);
}
function buildPicker(r) {
  picked = r;
  photo = r.options.find((o) => r.mockups?.[o.n])?.n;
  $("compare").hidden = !photo;
  $("versions").setAttribute("aria-label", "Wall designs · " + (r.name || r.room));
  $("choices").replaceChildren(
    ...[{ n: 0, title: "Bare wall" }, ...r.options].map((o) => {
      const b = document.createElement("button");
      b.dataset.n = o.n;
      b.textContent = o.n ? String(o.n) : "Bare";
      b.title = o.title;
      b.setAttribute("aria-label", o.n ? "Design " + o.n + " · " + o.title : o.title);
      b.onclick = () => choose(r.room, o.n, true);
      return b;
    }),
  );
  showChoice();
}
// Is the straight line from the eye to just in front of the wall free of anything solid?
function inSight(eye, r) {
  if (!ground) return true;
  const b = r.box,
    to = [(b[0] + b[3]) / 2 + r.facing[0] * 0.4, (b[1] + b[4]) / 2 + r.facing[1] * 0.4, (b[2] + b[5]) / 2 + r.facing[2] * 0.4];
  const length = dist(eye, to);
  for (let t = 0.5; t < length; t += 0.5) {
    const p = mix(eye, to, t / length);
    if (ground.solid(p[0], p[1], p[2]) !== null) return false;
  }
  return true;
}
function placePicker(v) {
  lastView = v;
  const control = $("versions"),
    dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  let best = null,
    nearest = Infinity;
  if (!flight)
    for (const r of rooms) {
      // Adjacent doors share a wall. A named stop should never offer its neighbour's designs.
      if (current?.eye && mode === "orbit" && r.room !== current.design) continue;
      const centre = r.box.slice(0, 3).map((n, i) => (n + r.box[i + 3]) / 2);
      const to = sub(centre, v.pos), d = Math.hypot(...to), depth = dot(v.forward, to);
      if (depth <= 0 || d > CAMPUS.designs.near || dot(to, r.facing) >= 0 || -dot(v.forward, r.facing) <= CAMPUS.designs.facing) continue;
      const x = dot(v.right, to) * canvas.clientHeight / (depth * v.angle * canvas.clientWidth);
      const y = dot(v.up, to) / (depth * v.angle);
      if (Math.abs(x) > 1 || Math.abs(y) > 1) continue;
      const score = Math.hypot(x, y) + d / 60 - (r.room === current?.design ? 0.15 : 0);
      if (score < nearest && inSight(v.pos, r)) (best = r), (nearest = score);
    }
  if (!best) {
    compare(false);
    if (!control.hidden) (control.hidden = true), expandDesigns(false);
    return;
  }
  if (best !== picked) {
    compare(false);
    $("choices").hidden = true;
    $("showDesigns").setAttribute("aria-expanded", "false");
    buildPicker(best);
  }
  control.hidden = false;
  if (pendingPhotos === best.room && current?.design === best.room && mode === "orbit") {
    pendingPhotos = null;
    if (!document.body.classList.contains("presenting")) compare(true);
  }
  if (!$("reference").hidden) return;
  // Over the anchor, kept clear of the bars at the top and bottom and of the tools on the right.
  const a = sub(best.anchor, v.pos),
    depth = dot(a, v.forward),
    scale = canvas.clientHeight / (2 * v.angle * Math.max(depth, 0.01));
  const w = control.offsetWidth / 2,
    h = control.offsetHeight / 2,
    edge = 10;
  const top = $("home").getBoundingClientRect().bottom + edge + h,
    bottom = Math.max(top, (document.querySelector("footer").getBoundingClientRect().top || canvas.clientHeight) - edge - h),
    tools = document.querySelector(".tools").getBoundingClientRect();
  let x = clamp(canvas.clientWidth / 2 + scale * dot(a, v.right), edge + w, canvas.clientWidth - edge - w),
    y = clamp(canvas.clientHeight / 2 - scale * dot(a, v.up), top, bottom);
  if (x + w > tools.left - edge && x - w < tools.right + edge && y + h > tools.top - edge && y - h < tools.bottom + edge) {
    if (tools.left - 2 * edge - 2 * w >= edge) x = tools.left - edge - w;
    else y = Math.max(y, tools.bottom + edge + h);
  }
  control.style.left = x + "px";
  control.style.top = y + "px";
}
$("showDesigns").onclick = () => expandDesigns($("choices").hidden);

// ---------- frame ----------
function view() {
  const v = basis(camera);
  // Fit a whole display on narrow screens without moving through the wall opposite.
  if (current?.eye && mode === "orbit") {
    v.angle = Math.max(v.angle, current.halfWidth * canvas.clientHeight / (dist(current.eye, current.at) * canvas.clientWidth));
  }
  v.height = heightAbove(camera.pos);
  v.focus = focusDistance(v);
  v.near = clamp(v.height * 0.06, 0.2, 6);
  v.far = 7000;
  return v;
}
function readout() {
  const coarse = stream.tiles.filter((t) => t.shown === 2).length;
  const s = gpu.stats;
  $("stats").textContent =
    `Tiles      LOD0 ${stream.loaded(0).length}   LOD1 ${stream.loaded(1).length}   LOD2 shell (${coarse} of ${stream.tiles.length} tiles coarse)\n` +
    `Drawing    ${s.draws} calls   ${(s.tris / 1e6).toFixed(2)} M triangles   ${s.seen} tiles in view\n` +
    `Frame      ${frameMs.toFixed(1)} ms   draw ${drawMs.toFixed(1)} ms   detail in memory ${(stream.memory() / 1048576).toFixed(1)} MB\n` +
    `Picture    ${canvas.width} x ${canvas.height}   ${gpu.samples} samples   ${gpu.reversed ? "float" : "24-bit"} depth   lighter mode ${CAMPUS.lite}\n` +
    `Streaming  ${stream.counters.fetched} loaded   ${stream.counters.freed} released` +
    (stream.busy ? "   loading…" : "");
}
let before = 0,
  lastRead = 0,
  rendered = false;
// Picture size. When frames run long because of the GPU, render fewer pixels within a third of a second
// (and, at the bottom of the ladder, leave the ambient pass out); when there has been room for a while, try
// the next step up again. A failed try (slow again straight away) doubles the wait before the next one,
// so the picture does not pump between sizes.
const LADDER = [[1, true], [0.8, true], [0.64, true], [0.5, true], [0.5, false]]; // share of full size, ambient pass
const pace = { step: 0, ema: 16.7, slow: 0, calm: 0, wait: 4000, changed: 0, raised: false, uploading: false };
function govern(interval, now) {
  if (pace.uploading || interval > 250) return; // a tile going to the GPU, or the tab coming back, says nothing about the picture's cost
  pace.ema += (interval - pace.ema) * 0.25;
  const gpuMs = gpu.stats.gpuMs; // 0 where the browser has no GPU clock: then assume the GPU is what is slow
  pace.slow = pace.ema > 24 && (!gpuMs || gpuMs > 0.5 * pace.ema) ? pace.slow + 1 : 0;
  pace.calm = pace.ema < 18 ? pace.calm + interval : 0;
  const to = (step, raised) => {
    gpu.quality(...LADDER[(pace.step = step)]);
    Object.assign(pace, { slow: 0, calm: 0, changed: now, raised });
    dirty = true;
  };
  if (pace.slow >= 12 && pace.step < LADDER.length - 1 && now - pace.changed > 500) {
    if (pace.raised && now - pace.changed < 3000) pace.wait = Math.min(60000, pace.wait * 2);
    to(pace.step + 1, false);
  } else if (pace.step > 0 && pace.calm > pace.wait && now - pace.changed > pace.wait) {
    const more = (LADDER[pace.step - 1][0] / LADDER[pace.step][0]) ** 2; // how many times the pixels
    if (!gpuMs || gpuMs * more < 11) to(pace.step - 1, true);
    else pace.calm = 0; // the GPU clock says the bigger picture would not fit: do not even try
  }
}
// A phone may discard the tab without delivering a WebGL event. Keep a small local checkpoint
// for that case. Normal loads and shared links still use their requested destination.
let stopped = false, savedAt = -Infinity;
function checkpoint() {
  if (!manifest || !stream || stopped) return;
  session.set(RESUME, JSON.stringify({
    href: location.href, build: manifest.build, camera, pivot, radius, mode, feet,
    place: current?.id, flying: !!flight,
  }));
}
function restoreView() {
  const recovering = interrupted || session.get("campus-recover") === location.href;
  session.set("campus-recover", null);
  if (!recovering) return;
  let saved;
  try { saved = JSON.parse(session.get(RESUME)); } catch { return; }
  if (!saved || saved.href !== location.href || saved.build !== manifest.build || saved.flying) return;
  const vector = (v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
  if (!vector(saved.camera?.pos) || !vector(saved.pivot) || !["orbit", "walk", "fly"].includes(saved.mode) ||
      ![saved.camera.yaw, saved.camera.pitch, saved.radius, saved.feet].every(Number.isFinite)) return;
  ({ camera, pivot, radius, feet } = saved);
  const place = places.find(p => p.id === saved.place);
  if (place) label(place.name, place.group, place.id);
  else label("Free flight", "Explore");
  modeTo(saved.mode);
}
function recover(error) {
  if (stopped) return;
  checkpoint();
  stopped = true;
  window.onblur();
  if ($("zoomed").open) $("zoomed").close();
  $("loading").hidden = false;
  const retry = $("retry"), now = Date.now();
  const recent = now - Number(session.get("campus-lost")) < 60000;
  const stored = session.set("campus-recover", location.href) && session.set(LITE, 2) && session.set("campus-lost", now);
  retry.onclick = () => {
    const url = new URL(location.href);
    if (!stored) url.searchParams.set("lite", "2");
    location.replace(url.href);
  };
  const auto = stored && !recent && !interrupted && !!gpu;
  $("message").textContent = auto ? "Restoring the tour with lighter graphics…" :
    !gpu && error ? error.message : "The 3D view paused. Resume with lighter graphics.";
  retry.hidden = auto;
  if (auto) setTimeout(() => location.reload(), 350);
}
canvas.addEventListener("webglcontextlost", (event) => {
  event.preventDefault();
  recover();
});
function tick(time) {
  if (stopped) return;
  if (document.hidden || resizing || !canvas.clientWidth || !canvas.clientHeight) {
    before = time;
    rendered = false;
    requestAnimationFrame(tick);
    return;
  }
  try {
    animate(time);
  } catch (error) {
    console.error(error);
    recover(error);
  }
}
function animate(time) {
  const dt = Math.min((time - before) / 1000, 0.1);
  if (rendered) {
    frameMs += (time - before - frameMs) * 0.1;
    govern(time - before, time);
    frames.push(time - before);
    if (frames.length > 4000) frames.shift();
  }
  before = time;
  const down = (a, b) => Number(keys.has(a) || keys.has(b));
  if (flight) stepFlight(dt);
  if (hold) zoom(hold * dt * 1.08);
  if (!flight && Math.abs(wheel) > 0.0005) {
    const d = wheel * (1 - Math.exp(-dt * 16));
    wheel -= d;
    zoom(d);
  }
  if (!flight && mode === "walk") {
    const dz = feet + NAV.eye - camera.pos[2];
    if (Math.abs(dz) > 0.001) {
      camera.pos[2] += dz * (1 - Math.exp(-dt * 10));
      dirty = true;
    }
  }
  if (!flight) {
    const steer = down("ArrowRight") - down("ArrowLeft");
    turnRate += (steer * 1.42 - turnRate) * (1 - Math.exp(-dt * (steer ? 15 : 28)));
    if (Math.abs(turnRate) > 0.001) {
      camera.yaw += turnRate * dt;
      dirty = true;
    }
  }
  if (mode === "orbit" && !flight) {
    const direction = down("ArrowDown") - down("ArrowUp");
    if (direction) zoom(direction * dt * 0.88);
  } else if (!flight && (keys.size || Math.hypot(...velocity) > 0.01)) {
    const motion = add(
      add(mul(levelForward(), down("KeyW", "ArrowUp") - down("KeyS", "ArrowDown")), mul(basis(camera).right, down("KeyD") - down("KeyA"))),
      [0, 0, mode === "fly" ? down("KeyE") - down("KeyQ") : 0],
    );
    const speed = (mode === "walk" ? NAV.walk : clamp(heightAbove(camera.pos) * 0.6, 5, 90)) * (down("ShiftLeft", "ShiftRight") ? 2.5 : 1) * travel;
    const length = Math.hypot(...motion);
    velocity = mix(velocity, mul(motion, speed / Math.max(1, length)), 1 - Math.exp(-dt * (length ? 14 : 28)));
    moveBy(mul(velocity, dt));
  }
  // Never leave the camera inside a terrace or a wall, however it got there.
  const roof = !flight && ground ? ground.solid(camera.pos[0], camera.pos[1], camera.pos[2]) : null;
  if (roof !== null && mode !== "walk") {
    camera.pos[2] = roof + 0.6;
    dirty = true;
  }
  if (current && !flight && Math.hypot(camera.pos[0] - current.at[0], camera.pos[1] - current.at[1]) > current.r * 5 + 60) label("Free flight", "Explore");
  const work = stream.counters.workMs;
  stream.update(camera.pos);
  pace.uploading = stream.counters.workMs !== work;
  // Nothing moved, nothing arrived: no picture is drawn, and a still page costs next to nothing.
  rendered = dirty || seen !== gpu.version();
  if (rendered) {
    const start = performance.now();
    const v = view();
    gpu.draw(v, stream.scene());
    drawMs += (performance.now() - start - drawMs) * 0.1;
    seen = gpu.version();
    dirty = gpu.stats.stale > 0;
    if (rooms.length) placePicker(v);
    if (time - savedAt > 1000) {
      checkpoint();
      savedAt = time;
    }
  }
  if (!$("stats").hidden && time - lastRead > 250) {
    lastRead = time;
    readout();
  }
  requestAnimationFrame(tick);
}

(async () => {
  const query = new URLSearchParams(location.search);
  const base = (/^[\w-]+$/.test(query.get("data") || "") ? query.get("data") : "data") + "/";
  [manifest, places] = await Promise.all(
    [base + "manifest.json", "places.json"].map((url) =>
      must(() =>
        // Always checked with the server (a 304 when unchanged): the manifest names the build every other file belongs to.
        fetch(url, { cache: "no-cache" }).then((r) => {
          if (!r.ok) throw Error("Could not load " + url);
          return r.json();
        }),
      ),
    ),
  );
  gpu = createRenderer(canvas, manifest, CAMPUS.look);
  stream = createStream(manifest, gpu, base, CAMPUS.stream);
  // Places that belong to one data set (the designed walls) are listed only with it.
  places = places.filter((p) => !p.data || p.data + "/" === base);
  rooms = (manifest.designs || []).filter((r) => r.anchor && r.facing && Math.hypot(...r.facing) > 0.5);
  for (const r of rooms) {
    const place = places.find((p) => p.design === r.room);
    r.name = place?.name;
    r.mockups = place?.mockups;
  }
  const asked = parseChoices(query.get("design"));
  for (const r of rooms) if (r.room in asked) choose(r.room, asked[r.room], false);
  listPlaces();
  const start = places.find((p) => p.id === query.get("visit")) || places.find((p) => p.home) || places[0];
  const { view: first, at, distance } = frame(start);
  camera = first;
  pivot = at;
  radius = distance;
  label(start.name, start.group, start.id);
  modeTo("orbit");
  restoreView();
  pendingPhotos = current?.design;
  await stream.ready; // the coarse shell is enough for a first picture
  requestAnimationFrame((time) => {
    before = time;
    performance.mark("first-picture"); // everything it needs is here: campus_perf.py and test_campus.py count the bytes up to this point
    tick(time);
    if (stopped) return;
    $("loading").hidden = true;
    // Only now the images, so they never hold the first picture back; and the walk mesh once the start
    // view's tiles are in (or after four seconds), since nothing needs it before the visitor moves.
    const shown = performance.now();
    const whenTilesAreIn = (then) => (stream.busy && performance.now() - shown < 4000 ? setTimeout(whenTilesAreIn, 150, then) : then());
    gpu.loadTextures().then(() => whenTilesAreIn(() => (window.campus.sharp = gpu.sharpenTextures())));
    whenTilesAreIn(() =>
      must(() => get(stream.file(manifest.ground.f), null, true)).then((parts) => {
        ground = createGround(parts);
        dirty = true;
      }),
    );
  });
  // Hooks for reconstruction/test_campus.py and for scripted screenshots.
  window.campus = {
    manifest,
    places,
    stream,
    gpu,
    frames,
    visit,
    loaded: stream.loaded,
    get camera() {
      return camera;
    },
    get mode() {
      return mode;
    },
    get flying() {
      return !!flight;
    },
    get groundReady() {
      return !!ground;
    },
    goto: (pos, target, seconds) => (modeTo("fly"), flyTo(look(pos, target), null, seconds)),
    // Stand at eye height on whatever is at (x, y), looking toward a point: for repeatable screenshots.
    stand(x, y, target, lift = 0) {
      const pos = [x, y, (isFinite(topAt(x, y)) ? topAt(x, y) : 0) + NAV.eye + lift];
      flight = null;
      modeTo("fly");
      camera = look(pos, target.length === 3 ? target : [...target, pos[2]]);
      dirty = true;
    },
    walkFrom: (x, y) => ((camera.pos = [x, y, topAt(x, y) + 30]), switchMode("fly"), switchMode("walk")),
    moveBy,
    stats: () => ({ lod0: stream.loaded(0).length, lod1: stream.loaded(1).length, draws: gpu.stats.draws, tris: gpu.stats.tris, frame: frameMs, busy: stream.busy, ...stream.counters }),
    nudge: (v) => ((camera.pos = add(camera.pos, v)), (dirty = true)),
    // For the check that no place opens with the camera inside or right against something: the view a place
    // starts with, and how far along its line of sight the first solid thing is (up to the place itself).
    sightline(id) {
      const { view: v, distance } = frame(places.find((p) => p.id === id));
      const forward = basis(v).forward;
      let clear = 0;
      while (clear < distance && ground.solid(v.pos[0] + forward[0] * clear, v.pos[1] + forward[1] * clear, v.pos[2] + forward[2] * clear) === null) clear += 0.5;
      return { distance, clear: Math.min(clear, distance) };
    },
    // Flicker check: draw the view twice, the second time from a hair's breadth to one side (far too
    // little to move anything on screen), and report the largest change in any 16-pixel block, 0..255.
    // Surfaces fighting for the same depth swap pixels between two such frames; steady ones do not.
    // `box` (x0, y0, z0, x1, y1, z1 in metres) limits the check to where that part of the world appears.
    flicker(step = 2e-6, box = null) {
      const v = view(),
        scene = stream.scene(),
        grab = () => (gpu.draw(v, scene), gpu.read());
      const a = grab();
      const window = [1, 1, 0, 0]; // left, top, right, bottom as fractions of the picture
      if (box)
        for (let k = 0; k < 8; k++) {
          const p = sub([box[k & 1 ? 3 : 0], box[k & 2 ? 4 : 1], box[k & 4 ? 5 : 2]], v.pos);
          const d = Math.max(0.01, p[0] * v.forward[0] + p[1] * v.forward[1] + p[2] * v.forward[2]);
          const x = 0.5 + (p[0] * v.right[0] + p[1] * v.right[1] + p[2] * v.right[2]) / d / v.ax / 2,
            y = 0.5 + (p[0] * v.up[0] + p[1] * v.up[1] + p[2] * v.up[2]) / d / v.ay / 2;
          window[0] = Math.min(window[0], x), window[1] = Math.min(window[1], y), window[2] = Math.max(window[2], x), window[3] = Math.max(window[3], y);
        }
      const inside = (x, y) => !box || (x >= window[0] * a.width && x + 16 <= window[2] * a.width && y >= window[1] * a.height && y + 16 <= window[3] * a.height);
      v.pos = add(v.pos, mul(add(v.right, v.forward), step * Math.max(10, v.focus)));
      const b = grab();
      dirty = true;
      let worst = 0,
        where = [0, 0];
      for (let y = 0; y + 16 <= a.height; y += 16)
        for (let x = 0; x + 16 <= a.width; x += 16) {
          if (!inside(x, y)) continue;
          let sum = 0;
          for (let j = 0; j < 16; j++)
            for (let i = 0, at = ((y + j) * a.width + x) * 4; i < 64; i++, at++) sum += Math.abs(a.data[at] - b.data[at]);
          if (sum / 768 > worst) (worst = sum / 768), (where = [x / a.width, 1 - y / a.height]);
        }
      this.flickerAt = where; // as fractions of the window, from the top left
      return worst;
    },
    profile: () => gpu.profile(view(), stream.scene()),
    designs: {
      rooms,
      choose: (room, n) => choose(room, n, true),
      get chosen() {
        return { ...gpu.chosen };
      },
      get showing() {
        return $("versions").hidden ? null : picked?.room;
      },
    },
    pace,
    govern,
    bench(count = 30) {
      const scene = stream.scene(),
        v = view(),
        start = performance.now();
      for (let k = 0; k < count; k++) (gpu.draw(v, scene), gpu.finish());
      return (performance.now() - start) / count;
    },
  };
})().catch((e) => {
  console.error(e);
  recover(e);
});
