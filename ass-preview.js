const asset = (name) => new URL(`./vendor/jassub/${name}`, import.meta.url).href;

export function createAssPreview(video, onState) {
  let instance, ready = false, loading = false, failed = false, requested = false;
  let content, applied, activeFonts, timer, frame, revision = 0;
  let cueIds = [], appliedIds = [];
  const result = () => ready && !failed;
  function paint() {
    if (!instance) return;
    const wrapper = video.nextElementSibling;
    if (wrapper?.classList.contains("JASSUB")) wrapper.classList.toggle("ass-hidden", !requested || !result());
  }
  function bumpTime() {
    if (instance && result() && requested && video.videoWidth && video.videoHeight) {
      instance.setCurrentTime(video.paused || video.seeking, video.currentTime || 0, video.playbackRate || 1);
    }
  }
  function sync() {
    if (!result() || !requested) return;
    if (applied !== content || appliedIds.length !== cueIds.length || appliedIds.some((id, i) => id !== cueIds[i])) {
      instance.setTrack(content, ++revision);
      applied = content;
      appliedIds = cueIds;
    }
    bumpTime();
  }
  function destroy() {
    clearTimeout(timer);
    instance?.destroy();
    instance = null;
    applied = undefined;
    appliedIds = [];
    frame = null;
    ready = false;
  }
  function fail() {
    if (failed) return;
    failed = true;
    destroy();
    onState(false, true);
  }
  async function start() {
    loading = true;
    try {
      const { default: Renderer } = await import("./vendor/jassub/jassub.es.js");
      if (!requested || failed) return;
      revision = 0;
      const renderer = instance = new Renderer({
        video, subContent: content, workerUrl: asset("jassub-worker.js"), wasmUrl: asset("jassub-worker.wasm"),
        availableFonts: { "liberation sans": asset("default.woff2"), arial: asset("default.woff2") },
        // Load these with the renderer, so switching paused playback does not
        // depend on a later font fetch or on the browser's CSS web-font cache.
        fonts: [...(activeFonts || []), ...["heebo/Heebo.ttf", "assistant/Assistant-400.ttf", "assistant/Assistant-700.ttf", "rubik/Rubik-400.ttf", "rubik/Rubik-700.ttf", "rubik/Rubik-Italic-400.ttf", "rubik/Rubik-Italic-700.ttf"].map((p) => new URL(`./vendor/fonts/${p}`, import.meta.url).href)], useLocalFonts: false, onDemandRender: false, offscreenRender: false, asyncRender: false,
        prescaleFactor: 1, maxRenderHeight: 0, libassMemoryLimit: 48, libassGlyphLimit: 24
      });
      // Save exactly the bitmap list that was painted, in draw order, with its cue mapping.
      renderer.onSubtitleFrame = ({ images, width, height, revision: renderedRevision }) => {
        if (renderedRevision !== revision) { frame = null; return; }
        frame = { images: images.map((image) => ({ ...image, rgba: new Uint8Array(image.image) })), width, height, ids: appliedIds };
      };
      paint();
      applied = content;
      appliedIds = cueIds;
      timer = setTimeout(() => { if (instance === renderer && !ready) fail(); }, 12000);
      renderer.addEventListener("error", () => { if (instance === renderer) fail(); });
      renderer.addEventListener("ready", () => {
        if (instance !== renderer) return;
        clearTimeout(timer);
        ready = true;
        if (video.videoWidth) renderer.resize();
        sync(); paint(); onState(result(), false);
      }, { once: true });
    } catch { fail(); }
    finally { loading = false; }
  }
  for (const e of ["loadedmetadata", "seeked", "pause", "playing", "ratechange"]) video.addEventListener(e, bumpTime);
  function hitFrame(clientX, clientY) {
    if (!requested || !result() || !frame?.width || !frame.height) return null;
    const canvas = video.nextElementSibling?.querySelector('canvas');
    const rect = canvas?.getBoundingClientRect();
    const w = Math.trunc(frame.width), h = Math.trunc(frame.height);
    if (!rect?.width || !rect.height || w !== canvas.width || h !== canvas.height) return null;
    const x = Math.floor((clientX - rect.left) * w / rect.width), y = Math.floor((clientY - rect.top) * h / rect.height);
    if (x < 0 || y < 0 || x >= w || y >= h) return null;
    return { canvas, rect, w, h, x, y, images: frame.images, ids: frame.ids };
  }
  function lineHits(hit) {
    const hits = new Map();
    for (const img of hit.images) {
      const row = hit.y - img.y, id = hit.ids[img.cue - 1];
      if (!id || row < 0 || row >= img.h) continue;
      for (let px = 0; px < img.w; px++) if (img.rgba[(row * img.w + px) * 4 + 3] > 16) {
        const x = img.x + px;
        const current = hits.get(id) || [x,x];
        current[0] = Math.min(current[0], x); current[1] = Math.max(current[1], x);
        hits.set(id,current);
      }
    }
    return [...hits].filter(([, [min,max]]) => hit.x >= min && hit.x <= max).map(([id]) => id);
  }
  return {
    dragCuesAt(clientX, clientY) {
      const hit = hitFrame(clientX, clientY);
      return hit ? lineHits(hit) : [];
    },
    captureCue(cueId, clientX, clientY) {
      const hit = hitFrame(clientX, clientY);
      if (!hit) return null;
      const selected = hit.images.filter((image) => hit.ids[image.cue - 1] === cueId);
      if (!selected.length) return null;
      const minX = Math.min(...selected.map((image) => image.x)), minY = Math.min(...selected.map((image) => image.y));
      const maxX = Math.max(...selected.map((image) => image.x + image.w)), maxY = Math.max(...selected.map((image) => image.y + image.h));
      const freeze = document.createElement('canvas'), moving = document.createElement('canvas');
      freeze.width = hit.w; freeze.height = hit.h; moving.width = maxX - minX; moving.height = maxY - minY;
      if (!moving.width || !moving.height) return null;
      const freezeCtx = freeze.getContext('2d'), movingCtx = moving.getContext('2d');
      const stamp = document.createElement('canvas');
      const ctx = stamp.getContext('2d');
      for (const img of hit.images) {
        const move = hit.ids[img.cue - 1] === cueId;
        if (!img.w || !img.h) continue;
        stamp.width = img.w; stamp.height = img.h;
        ctx.putImageData(new ImageData(new Uint8ClampedArray(img.rgba), img.w, img.h), 0, 0);
        (move ? movingCtx : freezeCtx).drawImage(stamp, img.x - (move ? minX : 0), img.y - (move ? minY : 0));
      }
      return { freeze, moving, canvas: hit.canvas, x: minX / hit.w, y: minY / hit.h, width: moving.width / hit.w, height: moving.height / hit.h };
    },
    cueAt(clientX, clientY) {
      if (!requested || !result() || !frame?.width || !frame.height) return null;
      const canvas = video.nextElementSibling?.querySelector("canvas");
      const r = canvas?.getBoundingClientRect();
      // The worker reports the exact fractional target size it was given (for
      // example 1767.5 at 125% display scaling), while the canvas backing
      // store and every painted bitmap use the truncated integer size. Compare
      // and map with the truncated size, or fractional scaling silently
      // disables every subtitle hit.
      const frameW = Math.trunc(frame.width), frameH = Math.trunc(frame.height);
      if (!r?.width || !r.height || frameW !== canvas.width || frameH !== canvas.height) return null;
      const x = Math.floor((clientX - r.left) * frameW / r.width);
      const y = Math.floor((clientY - r.top) * frameH / r.height);
      if (x < 0 || y < 0 || x >= frameW || y >= frameH) return null;
      // Match the topmost visibly painted item at this exact pixel, even for moving,
      // clipped, or collision-shifted ASS text. Don't assign vector-only art to a cue.
      for (let i = frame.images.length - 1; i >= 0; --i) {
        const image = frame.images[i], dx = x - image.x, dy = y - image.y;
        if (dx >= 0 && dy >= 0 && dx < image.w && dy < image.h && image.rgba[(dy * image.w + dx) * 4 + 3] > 16) {
          return frame.ids[image.cue - 1] || null;
        }
      }
      // Fill the visible line: a click between letters or words of a painted row
      // still selects its cue. Only the exact painted scanline counts, never a
      // vertical gap above or below the row. When rows of different cues share
      // this scanline, the cue whose painted pixel is nearest wins; ties break
      // to the topmost draw order.
      const runsByCueId = new Map();
      for (let i = 0; i < frame.images.length; i++) {
        const image = frame.images[i], dy = y - image.y;
        // Vector-only art and empty events map to no cue: they never fill a line.
        if (dy < 0 || dy >= image.h || !frame.ids[image.cue - 1]) continue;
        const row = dy * image.w;
        let runStart = -1;
        const flush = (end) => {
          if (runStart < 0) return;
          const cue = image.cue;
          if (!runsByCueId.has(cue)) runsByCueId.set(cue, { runs: [], order: i });
          const entry = runsByCueId.get(cue);
          entry.runs.push([image.x + runStart, image.x + end]);
          entry.order = Math.max(entry.order, i);
          runStart = -1;
        };
        for (let px = 0; px < image.w; px++) {
          if (image.rgba[(row + px) * 4 + 3] > 16) { if (runStart < 0) runStart = px; }
          else flush(px - 1);
        }
        flush(image.w - 1);
      }
      let best = null;
      for (const [cue, { runs, order }] of runsByCueId) {
        // The visible line spans from its first to its last painted pixel on
        // this scanline; gaps between letters and words count as the line.
        const lo = Math.min(...runs.map(([a]) => a)), hi = Math.max(...runs.map(([, b]) => b));
        if (x < lo || x > hi) continue;
        let dist = Infinity;
        for (const [a, b] of runs) dist = Math.min(dist, x < a ? a - x : x > b ? x - b : 0);
        if (!best || dist < best.dist || (dist === best.dist && order > best.order)) best = { cue, dist, order };
      }
      return best ? frame.ids[best.cue - 1] || null : null;
    },
    update(next, fonts, visible, newDocument = false, nextIds = []) {
      if (fonts !== activeFonts || newDocument) {
        destroy();
        activeFonts = fonts;
        failed = false;
      }
      requested = Boolean(next && visible);
      content = next;
      cueIds = nextIds;
      if (requested && !instance && !loading && !failed) void start();
      sync(); paint();
      return requested && result();
    }
  };
}
