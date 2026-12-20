"use strict";
// Fetches, inflates and decodes campus mesh files away from the main thread. Messages in: {id, url, ground}
// to load a file, {id, cancel: true} to drop it. Out: {id, parts} with the arrays transferred, or {id, error}.
importScripts("codec.js?v=e700884277");
const running = new Map();
onmessage = async ({ data: { id, url, ground, cancel } }) => {
  if (cancel) return void running.get(id)?.abort();
  const control = new AbortController();
  running.set(id, control);
  try {
    const parts = await fetchMesh(url, control.signal, ground);
    postMessage({ id, parts }, Object.values(parts).filter((p) => p.buffer).map((p) => p.buffer));
  } catch (e) {
    postMessage({ id, error: e.name === "AbortError" ? "AbortError" : e.message });
  }
  running.delete(id);
};
