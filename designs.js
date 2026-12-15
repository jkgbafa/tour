// Facade previews are kept on this device. Shared versions can be supplied
// with the model, using the same projection as locally added transparent PNGs.
async function facadeDesigns(renderer) {
  const versions = [{ name: "Original" }, ...(world.designs || [])];
  let db,
    current = 0,
    loading = 0,
    timer;
  const note = (message) => {
    clearTimeout(timer);
    $("artNote").textContent = message;
    timer = setTimeout(() => ($("artNote").textContent = ""), 5000);
  };
  const transaction = (action) =>
    new Promise((resolve, reject) => {
      const tx = db.transaction("art", "readwrite");
      const request = action(tx.objectStore("art"));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error);
    });
  const buttons = () => {
    $("choices").replaceChildren();
    $("smallChoice").replaceChildren();
    $("smallChoice").onchange = (event) => apply(Number(event.target.value));
    versions.forEach((version, i) => {
      const button = document.createElement("button");
      button.textContent = i ? String(i).padStart(2, "0") : "Original";
      button.setAttribute(
        "aria-label",
        i ? "Version " + i + " · " + version.name : "Original",
      );
      button.title = version.name;
      button.setAttribute("aria-pressed", String(i === current));
      button.onclick = () => apply(i);
      $("choices").append(button);
      $("smallChoice").append(
        new Option(
          i ? "Version " + i : "Original",
          String(i),
          false,
          i === current,
        ),
      );
    });
    const sheet = versions[current].faces;
    $("sheet").hidden = !sheet;
    $("sheet").href = versions[current].url || "";
    $("versions").dataset.photo = sheet
      ? "P" + String(current).padStart(2, "0") + "-A"
      : "E03-C";
    $("removeArt").hidden = !versions[current].file;
    $("choices").children[current].scrollIntoView({
      block: "nearest",
      inline: "nearest",
    });
  };
  async function apply(index) {
    const version = versions[index];
    const job = ++loading;
    try {
      const bitmap = index
        ? await createImageBitmap(
            version.file || (await (await fetch(version.url)).blob()),
          )
        : null;
      if (job !== loading) {
        bitmap?.close();
        return;
      }
      renderer.setArtwork(bitmap, version.faces);
      bitmap?.close();
      current = index;
      dirty = true;
      buttons();
      if (location.protocol.startsWith("http")) {
        const url = new URL(location.href);
        if (lastStop === 15 || url.searchParams.has("design")) {
          url.searchParams.set("visit", "15");
          if (version.file) url.searchParams.delete("design");
          else url.searchParams.set("design", String(index));
          history.replaceState(null, "", url);
        }
      }
      try {
        localStorage.setItem(
          "eye.presence",
          String(
            version.id || (version.faces ? "shared-" + index : "original"),
          ),
        );
      } catch {}
    } catch {
      if (job === loading) {
        $("smallChoice").value = String(current);
        note("Couldn’t open that image. Try a PNG or JPEG.");
      }
    }
  }
  try {
    db = await new Promise((resolve, reject) => {
      const req = indexedDB.open("eye-presence-designs", 1);
      req.onupgradeneeded = () =>
        req.result.createObjectStore("art", {
          keyPath: "id",
          autoIncrement: true,
        });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    versions.push(...(await transaction((s) => s.getAll())));
  } catch {
    db = null;
  }
  let preferred;
  try {
    preferred = localStorage.getItem("eye.presence");
  } catch {}
  const deepLink = new URLSearchParams(location.search).get("design");
  const saved =
    deepLink !== null && /^(?:[0-9]|10)$/.test(deepLink)
      ? Number(deepLink)
      : versions.findIndex(
          (v, i) =>
            String(v.id || (v.faces ? "shared-" + i : "original")) ===
            (preferred || "shared-1"),
        );
  if (versions[saved] && saved >= 0) await apply(saved);
  if (!current) buttons();
  $("addArt").onclick = () => $("artInput").click();
  $("artInput").onchange = async (e) => {
    const files = Array.from(e.target.files);
    e.target.value = "";
    const next = versions.length;
    for (const file of files) {
      try {
        const image = await createImageBitmap(file);
        const scale = Math.min(1, 4096 / Math.max(image.width, image.height));
        const c = document.createElement("canvas");
        c.width = Math.max(1, Math.round(image.width * scale));
        c.height = Math.max(1, Math.round(image.height * scale));
        c.getContext("2d").drawImage(image, 0, 0, c.width, c.height);
        image.close();
        const entry = {
          name: file.name,
          file: await new Promise((r) => c.toBlob(r, "image/png")),
        };
        if (db)
          try {
            entry.id = await transaction((s) => s.add(entry));
          } catch {
            db = null;
          }
        versions.push(entry);
      } catch {
        note("Use a PNG, JPEG or WebP image.");
      }
    }
    if (next < versions.length) {
      await apply(next);
      note(
        db
          ? "Saved in this browser only"
          : "Preview only · Storage unavailable",
      );
    }
  };
  $("removeArt").onclick = async () => {
    const version = versions[current];
    if (!version.file || !confirm("Remove this design from this browser?"))
      return;
    if (db && version.id) await transaction((s) => s.delete(version.id));
    versions.splice(current, 1);
    await apply(0);
  };
}
