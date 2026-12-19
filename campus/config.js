"use strict";
// Everything worth tuning lives here. Distances are metres from the camera to a tile's bounding box
// (in 3D, so a high aerial view asks for less detail than standing among the buildings).
// Any value can be overridden for a session from the address bar, e.g.  ?lod0=120,160&lod1=350,430&ao=0
const CAMPUS = {
  stream: {
    lod0: [220, 275], // full detail: load nearer than the first number, unload beyond the second
    lod1: [480, 580], // medium detail (no pikes, ribs, hardware; reduced trees), same pattern
    touch: 0.55, // each lighter step (phones start one step down) uses these radii times this
    fetches: 4, // tile downloads in flight at once
  },
  look: {
    exposure: 0.8,
    contrast: 1.2, // power applied after the AgX curve (1 = neutral, 1.35 = punchy)
    saturation: 1.3,
    haze: [0.66, 0.74, 0.84], // horizon colour, linear RGB
    hazeDistance: 2400, // metres at which haze hides about two thirds
    hazePower: 1.3,
    shadowNear: 36, // half-width of the sharp shadow cascade when walking (grows with height)
    shadowFar: 220, // half-width of the wide cascade
    shadowSize: 0, // 0 = automatic (4096 on desktop, 2048 on touch devices)
    ao: 0.85, // ambient shading strength, 0 switches the pass off
    aoRadius: 1.1, // metres at ten metres' distance
    textureSize: 0, // 0 = automatic (1024, or 512 on touch devices)
    pixelRatio: 1.65,
    thinPixels: 0.4, // parts narrower than this many pixels (roof ribs, rails) dissolve instead of shimmering
    skySunU: 0.6016, // where the sun sits in tex/sky.jpg, as a fraction of its width
    textures: "tex/",
  },
  nav: { eye: 1.7, step: 0.5, walk: 2.8, top: 700 },
};
for (const [key, value] of new URLSearchParams(location.search)) {
  const numbers = value.split(",").map(Number);
  if (!numbers.length || numbers.some(Number.isNaN)) continue;
  for (const group of Object.values(CAMPUS))
    if (key in group) group[key] = Array.isArray(group[key]) ? numbers : numbers[0];
}
// Lighter modes. Phones and tablets start one step down. If the last visit in this tab ended badly
// (the browser killed the page for memory, or the graphics context was lost), the reload steps down again.
// Force a step from the address bar with ?lite=0, 1 or 2.
{
  const RUNNING = "campus-running",
    LITE = "campus-lite";
  let lite = +(sessionStorage.getItem(LITE) || 0);
  if (sessionStorage.getItem(RUNNING)) lite = Math.min(2, lite + 1);
  const asked = new URLSearchParams(location.search).get("lite");
  if (asked !== null) lite = Math.max(0, Math.min(2, +asked || 0));
  sessionStorage.setItem(LITE, lite);
  sessionStorage.setItem(RUNNING, "1");
  const clean = () => sessionStorage.removeItem(RUNNING);
  addEventListener("pagehide", clean);
  document.addEventListener("visibilitychange", () => (document.hidden ? clean() : sessionStorage.setItem(RUNNING, "1")));
  addEventListener("DOMContentLoaded", () =>
    document.getElementById("scene")?.addEventListener("webglcontextlost", (e) => {
      e.preventDefault();
      if (Date.now() - +(sessionStorage.getItem("campus-lost") || 0) < 20000) return; // never loop
      sessionStorage.setItem("campus-lost", Date.now());
      sessionStorage.setItem(LITE, Math.min(2, lite + 1));
      location.reload();
    }),
  );
  const step = Math.min(2, lite + (matchMedia("(pointer:coarse)").matches ? 1 : 0));
  const touch = CAMPUS.stream.touch;
  const mode = [null, { radius: touch, pixelRatio: 1.4, shadowSize: 2048 }, { radius: touch * 0.5, pixelRatio: 1, shadowSize: 1024, textureSize: 512 }][step];
  if (mode) {
    for (const key of ["lod0", "lod1"]) CAMPUS.stream[key] = CAMPUS.stream[key].map((r) => r * mode.radius);
    Object.assign(CAMPUS.look, { ao: 0, pixelRatio: Math.min(CAMPUS.look.pixelRatio, mode.pixelRatio) });
    CAMPUS.look.shadowSize ||= mode.shadowSize;
    if (mode.textureSize) CAMPUS.look.textureSize ||= mode.textureSize;
  }
  CAMPUS.lite = step;
}
