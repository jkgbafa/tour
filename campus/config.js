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
    shadowSize: 0, // 0 = automatic (4096 on desktop, 1024 on touch devices)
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
// Storage can be disabled in embedded browsers. Navigation must still work there.
function storage(name) {
  return {
    get(key) {
      try { return window[name].getItem(key); } catch { return null; }
    },
    set(key, value) {
      try {
        if (value == null) window[name].removeItem(key);
        else window[name].setItem(key, value);
        return true;
      } catch { return false; }
    },
  };
}
const session = storage("sessionStorage"), preferences = storage("localStorage");
const RUNNING = "campus-running", LITE = "campus-lite", RESUME = "campus-resume";
const interrupted = !!session.get(RUNNING);
const mobile = matchMedia("(any-pointer:coarse)").matches || navigator.maxTouchPoints > 0;
{
  // An unclean shutdown or a graphics reset must override even an old ?lite=0 link.
  const requested = +new URLSearchParams(location.search).get("lite");
  const step = interrupted ? 2 : Math.min(2, Math.max(mobile ? 1 : 0, +session.get(LITE) || 0, Math.floor(requested) || 0));
  session.set(LITE, step);
  session.set(RUNNING, "1");
  addEventListener("pageshow", () => session.set(RUNNING, "1"));
  addEventListener("pagehide", () => session.set(RUNNING, null));
  CAMPUS.lite = step;
  if (step) {
    const safe = step === 2;
    const radius = CAMPUS.stream.touch * (safe ? 0.36 : 0.62);
    for (const key of ["lod0", "lod1"]) CAMPUS.stream[key] = CAMPUS.stream[key].map((r) => r * radius);
    CAMPUS.stream.farTrees *= safe ? 0.32 : 0.55;
    CAMPUS.stream.fetches = safe ? 1 : 2;
    CAMPUS.stream.uploadMs = 1;
    Object.assign(CAMPUS.look, {
      ao: 0, minPixelRatio: 1, pixelRatio: safe ? 1 : 1.5, maxPixels: safe ? 500000 : 900000,
      msaa: 1, shadowSize: safe ? 512 : 1024, shadowTaps: 4, textureSize: 512, relief: safe ? 0 : CAMPUS.look.relief,
    });
  }
}
