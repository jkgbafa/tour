// Test the centre of the view against the south elevation, including when
// the visitor navigates manually and the last selected stop hasn't changed.
function lookingAtFacade({ pos: [x, y, z], forward: [dx, dy, dz] }) {
  if (y >= -33 || y < -50 || dy < 0.35 || z > 12 || x < 32 || x > 59)
    return false;
  const t = (-33 - y) / dy,
    hitX = x + t * dx,
    hitZ = z + t * dz;
  return t < 19 && hitX >= 36 && hitX <= 55 && hitZ >= 0.1 && hitZ <= 9.9;
}

function positionFacadeOptions(view) {
  const control = $("versions");
  const here = lastStop === 15 && !touring && !flight;
  const visible = here && lookingAtFacade(view);
  control.hidden = !visible;
  // Don't leave a location caption floating over a different building.
  $("name").hidden = $("eyebrow").hidden = here && !visible;
  if (!visible) {
    if (!$("choices").hidden) expandFacadeOptions(false);
    return;
  }
  const anchor = sub([45.5, -33.1, 10.3], view.pos);
  const dot = (axis) => axis.reduce((value, x, i) => value + x * anchor[i], 0);
  const distance = dot(view.forward);
  const scale = innerHeight / (2 * view.angle * Math.max(distance, 0.01));
  const wide = innerWidth > 940,
    compact = innerHeight < 520;
  const margin = control.offsetWidth / 2 + 10;
  const low = wide ? 108 : compact ? 95 : innerWidth < 660 ? 152 : 110;
  const x =
    distance > 0 ? innerWidth / 2 + scale * dot(view.right) : innerWidth / 2;
  const y = distance > 0 ? innerHeight / 2 - scale * dot(view.up) - 32 : low;
  control.style.left = clamp(x, margin, innerWidth - margin) + "px";
  control.style.top = clamp(y, low, Math.max(low, innerHeight * 0.36)) + "px";
}
function expandFacadeOptions(open) {
  $("choices").hidden = !open;
  $("showDesigns").setAttribute("aria-expanded", String(open));
  dirty = true;
}
async function facadeDesigns(renderer) {
  const lighting = $("lighting");
  const params = new URLSearchParams(location.search);
  let saved, transition;
  try {
    saved = localStorage.getItem("eye.lighting");
  } catch {}
  let intensity = 0;
  function light(night, save) {
    lighting.setAttribute("aria-pressed", String(night));
    lighting.title = night ? "Switch to day" : "Switch to night";
    lighting.querySelector("span").textContent = night ? "Day" : "Night";
    const value = night ? "night" : "day";
    try {
      localStorage.setItem("eye.lighting", value);
    } catch {}
    if (save && location.protocol.startsWith("http")) {
      const url = new URL(location.href);
      url.searchParams.set("time", value);
      if (!$("versions").hidden) {
        url.searchParams.set("visit", 15);
        url.searchParams.set(
          "design",
          Number($("selectedDesign").textContent) || 0,
        );
      }
      history.replaceState(null, "", url);
    }
    cancelAnimationFrame(transition);
    const start = performance.now(),
      initial = intensity;
    const animate =
      save && !matchMedia("(prefers-reduced-motion: reduce)").matches;
    function fade(now) {
      const t = animate ? clamp((now - start) / 620, 0, 1) : 1;
      intensity = initial + (Number(night) - initial) * ease(t);
      renderer.lighting(intensity);
      dirty = true;
      if (t < 1) transition = requestAnimationFrame(fade);
    }
    fade(start);
  }
  lighting.onclick = () =>
    light(lighting.getAttribute("aria-pressed") !== "true", true);
  light((params.get("time") || saved) === "night", false);
  const choices = $("choices"),
    toggle = $("showDesigns");
  const labels = ["Original", ...world.designs.map((s) => s.name)];
  toggle.onclick = () => expandFacadeOptions(choices.hidden);
  async function apply(index, write) {
    if (!(await renderer.selectRelief(index))) return;
    dirty = true;
    for (const [i, button] of [...choices.children].entries())
      button.setAttribute("aria-pressed", String(i === index));
    const number = String(index).padStart(2, "0");
    $("selectedDesign").textContent = index ? number : "Original";
    $("versions").dataset.photo = index ? "P" + number + "-A" : "E03-A";
    try {
      localStorage.setItem(
        "eye.presence",
        index ? "shared-" + index : "original",
      );
    } catch {}
    if (write && location.protocol.startsWith("http") && lastStop === 15) {
      const url = new URL(location.href);
      url.searchParams.set("visit", 15);
      url.searchParams.set("design", index);
      url.searchParams.set(
        "time",
        lighting.getAttribute("aria-pressed") === "true" ? "night" : "day",
      );
      history.replaceState(null, "", url);
    }
  }
  labels.forEach((label, i) => {
    const button = document.createElement("button");
    button.textContent = i ? String(i) : label;
    button.title = label;
    button.setAttribute(
      "aria-label",
      i ? "Version " + i + " · " + label : label,
    );
    button.onclick = () => apply(i, true);
    choices.append(button);
  });
  let preferred;
  try {
    preferred = localStorage.getItem("eye.presence");
  } catch {}
  const param = new URLSearchParams(location.search).get("design");
  const valid = (value) => value !== null && /^(?:[0-9]|10)$/.test(value);
  const old =
    preferred === "original" ? "0" : preferred?.replace(/^shared-/, "");
  await apply(
    valid(param) ? Number(param) : valid(old) ? Number(old) : 1,
    false,
  );
}
