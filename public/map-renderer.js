// Initialize the ESM-only renderer before the classic Leaflet bridge executes.
// Its adjacent module worker stays same-origin without blob: or unsafe-eval.

// MapLibre 6 removed supported(). Check WebGL2 before bridge construction:
// its synchronous GPU error precedes the bridge's error listener attachment.
function supported() {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('webgl2');
  context?.getExtension('WEBGL_lose_context')?.loseContext();
  return Boolean(context);
}

try {
  const css = document.createElement('link');
  css.rel = 'stylesheet';
  css.href = '/vendor/maplibre/maplibre-gl.css';
  const loaded = new Promise((resolve, reject) => {
    css.onload = resolve;
    css.onerror = reject;
  });
  document.head.appendChild(css);
  const [maplibregl] = await Promise.all([import('/vendor/maplibre/maplibre-gl.mjs'), loaded]);
  window.maplibregl = { ...maplibregl, supported };
  await import('/vendor/maplibre-leaflet/leaflet-maplibre-gl.js');
} catch {
  // Optional vector assets must not block the dashboard or OSM fallback.
  window.maplibregl = null;
}
