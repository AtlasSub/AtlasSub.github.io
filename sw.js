const CACHE_PREFIX = `MeirSubStudio:${self.registration.scope}:`;
const CACHE_NAME = `${CACHE_PREFIX}v1.8.71`;
const ASSETS = [
  "./", "./index.html", "./styles.css?v=1.8.71", "./app.js?v=1.8.71", "./storage-db.js", "./subtitle-engine.js", "./glossary.js", "./ass-template.js", "./bg-timer.js",
  "./translator-engine.js?v=1.8.71", "./ai-cue-history.js", "./mkv-exporter.js", "./ass-preview.js", "./media-controls.js", "./project-backup.js", "./site-backup.js", "./group-edit.js", "./cloud-drive.js", "./cloud-backup.js", "./cloud-ui.js", "./cloud-config.js", "./GOOGLE-DRIVE-SETUP.md", "./firebase-config.js", "./firebase-store.js", "./firebase-ui.js", "./firebase-admin-ui.js", "./firebase-google.js", "./vendor/firebase/auth-popup.js", "./firebase-backup.js", "./FIREBASE-SETUP.md", "./manifest.json", "./icon.svg",
  ...["index", "classes", "const", "errors", "types", "utils", "worker"].map((name) => `./vendor/ffmpeg/${name}.js`),
  ...["heebo/Heebo.ttf", "assistant/Assistant-400.ttf", "assistant/Assistant-700.ttf", "rubik/Rubik-400.ttf", "rubik/Rubik-700.ttf", "rubik/Rubik-Italic-400.ttf", "rubik/Rubik-Italic-700.ttf"].map((name) => `./vendor/fonts/${name}`),
  ...["jassub.es.js", "jassub-worker.js", "jassub-worker.wasm", "default.woff2"].map((name) => `./vendor/jassub/${name}`)
];
const CORE_ASSETS = new Set(ASSETS.map((path) => new URL(path, self.registration.scope).href));

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((c) => c.addAll(ASSETS.map((path) => new Request(path, { cache: "reload" })))).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith(CACHE_PREFIX) && k !== CACHE_NAME).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || request.headers.has("range") || url.origin !== self.location.origin) return;
  const wanted = request.mode === "navigate" || CORE_ASSETS.has(url.href);
  if (!wanted || !url.href.startsWith(self.registration.scope)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    try {
      const response = await fetch(request, { cache: "no-cache" });
      if (response.ok && CORE_ASSETS.has(url.href)) {
        await cache.put(request, response.clone()).catch(() => {});
      }
      return response;
    } catch {
      return await cache.match(request) || (request.mode === "navigate" ? await cache.match("./index.html") : null) || Response.error();
    }
  })());
});
