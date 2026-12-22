"use strict";
// Everything worth tuning lives here. Distances are metres from the camera to a tile's bounding box
// (in 3D, so a high aerial view asks for less detail than standing among the buildings).
// Any value can be overridden for a session from the address bar, e.g.  ?lod0=120,160&lod1=350,430&ao=0
const CAMPUS = {
  stream: {
    lod0: [220, 275], // full detail: load nearer than the first number, unload beyond the second
    lod1: [480, 580], // medium detail (no pikes, ribs, hardware; reduced trees), same pattern
    touch: 0.55, // each lighter step (phones start one step down) uses these radii times this
    farTrees: 2600, // beyond this even the far tree shapes are left out (they fade over the last quarter)
    fetches: 6, // tile downloads in flight at once
    uploadMs: 3, // main-thread time a frame may spend handing arrived tiles to the GPU (at least one tile goes)
  },
  look: {
    // Light, in linear RGB. The model is lit as a hazy West African dry-season day: a strong but soft
    // sun, a bright pale sky that fills the shade, and distance fading into a warm white haze.
    sun: [3.0, 2.72, 2.2], // sun colour times strength
    sky: [0.86, 0.94, 1.08], // light arriving from above
    ground: [0.5, 0.44, 0.34], // light bounced up from the ground
    haze: [2.15, 2.12, 1.98], // horizon and distance colour
    zenith: [0.62, 0.95, 1.65], // sky overhead
    clouds: 0.7, // how much of the panorama's cloud shapes show (0 = clear sky)
    hazeDistance: 4500, // metres at which haze hides about two thirds (1500 washed out the whole-campus view)
    hazePower: 1.15,
    exposure: 0.55,
    contrast: 1.18, // power applied after the AgX curve (1 = neutral, 1.35 = punchy)
    saturation: 1.2,
    shadowNear: 36, // half-width of the sharp shadow cascade when walking (grows with height)
    shadowFar: 220, // half-width of the wide cascade
    shadowSize: 0, // 0 = automatic (4096 on desktop, 2048 on touch devices)
    shadowTaps: 16, // 16 = smooth edge, 4 = cheaper
    ao: 0.8, // ambient shading strength, 0 switches the pass off
    aoRadius: 1.0, // metres at ten metres' distance
    relief: 1, // use the scans' normal maps (0 = flat, saves their download and memory)
    msaa: 4, // samples per pixel
    reversedDepth: 1, // floating-point depth, nearest = 1 (0 = plain 24-bit depth, for comparison)
    textureSize: 0, // 0 = automatic (1024, or 512 on touch devices)
    pixelRatio: 2, // most canvas pixels per screen point
    minPixelRatio: 1.5, // on ordinary-density screens render this much larger and scale down (extra smoothing)
    thinPixels: 1.2, // parts are gone by the time they are this many pixels wide (roof ribs, rails): thinner, they break into dashes
    skySunU: 0.6016, // where the sun sits in tex/sky.jpg, as a fraction of its width
    textures: "tex/",
  },
  nav: { eye: 1.7, step: 0.5, walk: 2.8, top: 700 },
  // The wall-design picker shows within `near` metres of a designed wall, when the view direction is at least
  // this much (a cosine) toward it.
  designs: { near: 30, facing: 0.5 },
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
  // Step 1 keeps the smooth edges, relief and reflections but drops the ambient pass and the extra
  // resolution; step 2 also halves the samples, shadow detail and textures and drops the relief maps.
  const mode = [null, { radius: touch, pixelRatio: 1.4, shadowSize: 2048, shadowTaps: 4 }, { radius: touch * 0.5, pixelRatio: 1, shadowSize: 1024, shadowTaps: 4, textureSize: 512, msaa: 2, relief: 0 }][step];
  if (mode) {
    for (const key of ["lod0", "lod1"]) CAMPUS.stream[key] = CAMPUS.stream[key].map((r) => r * mode.radius);
    CAMPUS.stream.farTrees *= step === 2 ? 0.5 : 0.75;
    Object.assign(CAMPUS.look, { ao: 0, minPixelRatio: 1, pixelRatio: Math.min(CAMPUS.look.pixelRatio, mode.pixelRatio), shadowTaps: mode.shadowTaps });
    CAMPUS.look.shadowSize ||= mode.shadowSize;
    if (mode.textureSize) CAMPUS.look.textureSize ||= mode.textureSize;
    if (mode.msaa) Object.assign(CAMPUS.look, { msaa: mode.msaa, relief: mode.relief });
  }
  CAMPUS.lite = step;
}
