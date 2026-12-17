import { inspectMkvTracks } from "./subtitle-engine.js";
import { prepareAudioPreview, probeMediaTracks, extractEmbeddedSubtitle } from "./mkv-exporter.js";

const $ = (id) => document.getElementById(id);
const isJapanese = (t) => /^(ja|jpn)(?:[-_]|$)/i.test(t?.lang || "") || /(?:japanese|日本語|יפנית)/i.test(t?.name || "");
export const japaneseAudioIndex = (tracks) => {
  const originalJapanese = tracks.findIndex(t => isJapanese(t) && t.isDefault);
  return originalJapanese >= 0 ? originalJapanese : tracks.findIndex(isJapanese);
};
const preferredAudioIndex = (tracks) => {
  const japanese = japaneseAudioIndex(tracks);
  return japanese >= 0 ? japanese : tracks.findIndex(t => t.isDefault);
};

// כתובית טקסט שאפשר לחלץ ולערוך. כתוביות תמונה (PGS/VobSub וכדומה) לא ניתנות לעריכה כאן.
export const isEditableSubCodec = (codec) => /^(?:S_TEXT\/(?:ASS|SSA|UTF8|WEBVTT)|D_WEBVTT\/(?:SUBTITLES|CAPTIONS|DESCRIPTIONS)|ass|ssa|subrip|mov_text|webvtt|text)$/i.test(codec || "");
const SIGNS_RE = /(?:\b(?:signs?|songs?|forced)\b|\bs\s*\/\s*s\b|שלטים|שירים|קריוקי)/i;
const FULL_RE = /(?:^|[^a-z])full(?:[^a-z]|$)|מלא/i;
export const isSignsTrack = (t) => Boolean(t?.isForced) || (SIGNS_RE.test(t?.name || "") && !FULL_RE.test(t?.name || ""));
const subFullScore = (t, i) => (FULL_RE.test(t?.name || "") ? 10 : 0) + (t?.isDefault ? 4 : 0) - i * 0.01;
// בחירת רצועת ברירת המחדל: הכתוביות המלאות, לא שלטים/שירים. -1 כשאין מועמדת מתאימה.
export function chooseFullSubtitleIndex(list) {
  let best = -1, bestScore = -Infinity;
  (list || []).forEach((t, i) => {
    if (!isEditableSubCodec(t?.codec) || isSignsTrack(t)) return;
    const score = subFullScore(t, i);
    if (score > bestScore) { bestScore = score; best = i; }
  });
  return best;
}
const langs = new Map(Object.entries({ ja: "יפנית", jpn: "יפנית", eng: "אנגלית", en: "אנגלית", heb: "עברית", he: "עברית", und: "שפה לא מסומנת" }));
const trackLabel = (t, i, mark = t.isDefault) => {
  const code = (t.lang || "und").toLowerCase();
  const language = langs.get(code) || langs.get(code.split(/[-_]/)[0]) || code.toUpperCase();
  return `${i + 1}. ${language}${t.name ? ` · ${t.name}` : ""}${mark ? " ★" : ""}`;
};

export function bindMediaControls({ onTracks, onSubtitle, onPreference, shouldAutoImport }) {
  const video = $("videoPlayer"), audio = $("previewAudio"), select = $("audioTrackSelect"), subSelect = $("embeddedSubSelect");
  const status = $("mediaTrackStatus"), subStatus = $("embeddedSubStatus"), discover = $("btnDiscoverTracks"), subButton = $("btnImportEmbedded");
  let file = null, tracks = [], fileCtrl, audioCtrl, subCtrl, refreshing = false, loadingSubtitle = false, autoTried = false;
  let audioUrl = null, selection = "original", pending = "", originalNative = [];
  const prefsKey = "meir_substudio_player_audio_v1";
  let volume = 1, muted = false, restoreVolume = 1;
  try {
    const saved = JSON.parse(localStorage.getItem(prefsKey) || "null");
    if (Number.isFinite(saved?.volume) && saved.volume >= 0 && saved.volume <= 1) volume = saved.volume;
    if (Number.isFinite(saved?.restoreVolume) && saved.restoreVolume > 0 && saved.restoreVolume <= 1) restoreVolume = saved.restoreVolume;
    muted = saved?.muted === true;
  } catch {}
  const muteButton = $("btnMuteVideo"), slider = $("playerVolume"), pct = $("playerVolumePct");
  // Some mobile browsers (notably iOS) reserve output level for the hardware buttons.
  video.volume = 0.5;
  const canSetVolume = video.volume === 0.5;
  video.volume = 1;
  slider.disabled = !canSetVolume;
  if (!canSetVolume) {
    slider.setAttribute("aria-describedby", "playerHardwareVolumeHint");
    $("playerHardwareVolumeHint").classList.remove("hidden");
  }
  function applySound(save = false) {
    // The video is always hardware-muted while external audio is active. The user's mute state is separate.
    if (canSetVolume) {
      video.volume = volume;
      audio.volume = volume;
    }
    video.muted = Boolean(audioUrl) || muted || volume === 0;
    audio.muted = muted || volume === 0;
    const silent = muted || volume === 0;
    muteButton.setAttribute("aria-label", silent ? "בטל השתקה" : "השתק שמע");
    muteButton.setAttribute("aria-pressed", String(silent));
    slider.value = String(Math.round(volume * 100));
    pct.textContent = canSetVolume ? `${slider.value}%` : "";
    if (save) {
      try { localStorage.setItem(prefsKey, JSON.stringify({ volume, muted, restoreVolume })); } catch {}
      onPreference?.();
    }
  }
  function setVolume(next) {
    volume = Math.round(Math.max(0, Math.min(1, next)) * 100) / 100;
    if (volume > 0) restoreVolume = volume;
    muted = false;
    applySound(true);
  }
  muteButton.onclick = () => {
    if (muted || volume === 0) {
      muted = false;
      if (!volume) volume = restoreVolume;
    } else muted = true;
    applySound(true);
  };
  slider.oninput = () => setVolume(Number(slider.value) / 100);
  applySound();
  let wantedAudio = null, wantedSubtitle = null, restoringAudio = false;
  const trackKey = (t) => t && { number: t.number, lang: t.lang || "und", name: t.name || "" };
  function findTrack(list, wanted) {
    if (!wanted || wanted === "original") return -1;
    const direct = list.findIndex((t) => t.number === wanted.number && t.lang === wanted.lang && (t.name || "") === wanted.name);
    if (direct >= 0) return direct;
    const matches = list.map((t, i) => ({ t, i })).filter(({ t }) => t.lang === wanted.lang && (t.name || "") === wanted.name);
    return matches.length === 1 ? matches[0].i : -1;
  }
  const audios = () => tracks.filter((t) => t.type === 2);
  const subs = () => tracks.filter((t) => t.type === 17);
  const native = () => Array.from(video.audioTracks || []);
  const origOption = "ברירת המחדל של הקובץ";
  const setStatus = (message = "") => { status.textContent = message; };

  const setSubStatus = (message = "") => { subStatus.textContent = message; };
  const eligibleSub = (t) => isEditableSubCodec(t?.codec);
  function paint() {
    const a = audios(), all = subs(), s = all.filter(eligibleSub);
    const preferred = preferredAudioIndex(a), japanese = japaneseAudioIndex(a);
    select.replaceChildren(new Option(origOption, "original"), ...a.map((t, i) => new Option(
      `${trackLabel(t, i, i === preferred)}${i === japanese ? " · מועדפת" : ""}`, String(i))));
    select.value = pending || selection;
    select.disabled = !a.length;
    subSelect.replaceChildren(...all.map((t) => {
      const idx = String(all.indexOf(t));
      const label = trackLabel(t, all.indexOf(t));
      if (!eligibleSub(t)) {
        const opt = new Option(`${label} · לא נתמכת לעריכה`, idx);
        opt.disabled = true;
        return opt;
      }
      return new Option(`${label}${isSignsTrack(t) ? " · שלטים/שירים" : ""}`, idx);
    }));
    const restoredSub = findTrack(all, wantedSubtitle);
    if (restoredSub >= 0 && eligibleSub(all[restoredSub])) subSelect.value = String(restoredSub);
    else if (s.length) subSelect.value = String(all.indexOf(s[chooseFullSubtitleIndex(s)] || s[0]));
    else if (all.length) subSelect.selectedIndex = 0;
    $("embeddedSubControls").classList.toggle("hidden", !all.length);
    subSelect.disabled = refreshing || loadingSubtitle || !s.length;
    subButton.disabled = subSelect.disabled;
    subButton.textContent = loadingSubtitle ? "מחלץ רצועה…" : "טען לעריכה";
    discover.disabled = refreshing || !file;
    $("mediaTrackControls").classList.toggle("hidden", !file);
  }

  function showVideoQuality() {
    const info = $('mediaQualityStatus');
    const w = video.videoWidth, h = video.videoHeight;
    info.hidden = !(w && h);
    info.textContent = (w && h) ? `וידאו מהקובץ המקורי: \u2066${w}×${h}\u2069 בפענוח הדפדפן. ללא המרה או הגבלת רזולוציה באתר.` : '';
  }
  for (const event of ['loadedmetadata','resize','emptied']) video.addEventListener(event,showVideoQuality);

  function stopPreview() {
    if (!audioUrl) return;
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
    URL.revokeObjectURL(audioUrl);
    audioUrl = null;
    applySound();
  }

  function sync(force = false) {
    if (!audioUrl || audio.readyState < 1) return;
    const t = video.currentTime;
    if (Number.isFinite(audio.duration) && t >= audio.duration - 0.01) { audio.pause(); return; }
    audio.playbackRate = video.playbackRate;
    if (force || Math.abs(audio.currentTime - t) > 0.22) audio.currentTime = t;
    if (video.paused || video.seeking || video.ended || video.readyState < 3) audio.pause();
    else if (audio.paused) audio.play().catch((err) => {
      if (err.name !== "AbortError" && audioUrl) setStatus("נבחרה רצועת שמע, אבל הדפדפן חסם השמעה. השהה ולחץ שוב על נגן.");
    });
  }
  for (const e of ["playing", "seeked", "ratechange"]) video.addEventListener(e, () => sync(true));
  video.addEventListener("timeupdate", () => sync());
  for (const e of ["pause", "waiting", "seeking", "ended", "emptied"]) video.addEventListener(e, () => audio.pause());
  audio.addEventListener("loadedmetadata", () => sync(true));
  audio.addEventListener("error", () => {
    if (!audioUrl) return;
    stopPreview();
    selection = "original";
    paint();
    setStatus("הדפדפן לא ניגן את שמע התצוגה. הוחזרה רצועת ברירת המחדל.");
  });

  function restoreNative() {
    const list = native();
    if (originalNative.length === list.length) list.forEach((t, i) => { t.enabled = originalNative[i]; });
  }
  function nativeIndexFor(i) {
    const list = native(), all = audios(), wanted = all[i];
    if (!wanted || !list.length) return -1;
    const direct = list.findIndex((t) => wanted.nativeId != null && wanted.nativeId === t.id && wanted.nativePos === list.indexOf(t));
    if (direct >= 0) return direct;
    // Don't guess when the browser hides tracks or reports a different order.
    if (list.length !== all.length || !list.every((t, n) => !t.language || t.language === all[n].lang || (isJapanese({ lang: t.language }) && isJapanese(all[n])))) return -1;
    return i;
  }

  async function choose(value) {
    audioCtrl?.abort();
    const owner = file;
    if (!owner) return;
    const ctrl = audioCtrl = new AbortController();
    const alive = () => owner === file && audioCtrl === ctrl && !ctrl.signal.aborted;
    if (value === "original") {
      pending = "";
      stopPreview(); restoreNative();
      selection = value;
      paint(); setStatus("מנגן את רצועת ברירת המחדל של הקובץ.");
      return;
    }
    const idx = Number(value), chosen = audios()[idx];
    if (!Number.isInteger(idx) || !chosen) return;
    const label = trackLabel(chosen, idx, false);
    if (audios().length === 1 && !video.error) {
      pending = "";
      stopPreview(); restoreNative();
      selection = value;
      paint(); setStatus(`שמע יחיד בקובץ: ${label}.`);
      return;
    }
    if (video.error) {
      pending = ""; paint(); setStatus("הדפדפן לא מצליח לפתוח את הווידאו הזה. אפשר לבחור את רצועת השמע ב-VLC או בייצוא MKV.");
      return;
    }
    const nativeIdx = nativeIndexFor(idx);
    if (nativeIdx >= 0 && !video.error) {
      stopPreview();
      const list = native();
      list.forEach((t, i) => { t.enabled = i === nativeIdx; });
      if (list[nativeIdx].enabled) {
        pending = "";
        selection = value;
        paint(); setStatus(`רצועה פעילה: ${label} (שמע מקורי של הדפדפן).`);
        return;
      }
      restoreNative();
    }
    pending = value;
    paint(); setStatus(`מכין שמע במכשיר: ${label}. אפשר להמשיך לצפות בינתיים.`);
    try {
      const preview = await prepareAudioPreview(owner, idx, (pct) => {
        if (alive()) setStatus(`מכין שמע במכשיר: ${label} (${pct}%).`);
      }, ctrl.signal, mime=>audio.canPlayType(mime) !== "");
      if (!alive()) return;
      stopPreview(); restoreNative();
      const probeUrl = URL.createObjectURL(preview.blob);
      audioUrl = probeUrl;
      applySound();
      audio.src = probeUrl;
      selection = value;
      sync(true);
      const mode = preview.mode === 'copy' ? 'זרם מקורי, הועתק ללא קידוד' : 'FLAC מקומי, ללא דחיסת AAC או מעבר לסטריאו';
      const spec = preview.channels && preview.sampleRate ? ` · ${preview.channels} ערוצים / ${preview.sampleRate} Hz` : '';
      setStatus(`רצועה פעילה: ${label} (${mode}${spec}).`);
    } catch (err) {
      if (alive()) setStatus(`${err.message} רצועת השמע הקודמת נשארה פעילה.`);
    } finally {
      if (alive()) { pending = ""; paint(); }
    }
  }

  function saveTrackList(next) {
    tracks = next;
    paint();
    onTracks(tracks);
  }
  function restoreOrPreferAudio() {
    if (!file || pending || restoringAudio || video.error || video.readyState < 1 || !audios().length) return;
    if (wantedAudio === "original") return;
    const idx = wantedAudio ? findTrack(audios(), wantedAudio) : japaneseAudioIndex(audios());
    if (idx < 0) {
      if (wantedAudio && !refreshing) setStatus("רצועת השמע שבחרת לא זוהתה. בינתיים מתנגנת הרצועה המקורית.");
      return;
    }
    if (selection === String(idx) || (!wantedAudio && selection !== "original")) return;
    if (audios().length === 1) {
      selection = String(idx);
      paint();
      setStatus(`שמע יחיד בקובץ: ${trackLabel(audios()[idx], idx, false)}.`);
      return;
    }
    restoringAudio = true;
    const ctrl = fileCtrl;
    void choose(String(idx)).finally(() => { if (ctrl === fileCtrl) restoringAudio = false; });
  }
  async function refresh() {
    if (!file || refreshing || pending || loadingSubtitle) return;
    const owner = file, ctrl = fileCtrl;
    let scanned = false;
    refreshing = true; paint(); setStatus("סורק רצועות במכשיר...");
    try {
      const result = await probeMediaTracks(owner, ctrl.signal);
      if (file !== owner || ctrl.signal.aborted) return;
      if (result.length) {
        const prior = audios()[Number(selection)];
        if (prior) {
          const index = findTrack(result.filter((t) => t.type === 2), trackKey(prior));
          if (index >= 0) selection = String(index);
        }
        saveTrackList(result);
        scanned = true;
      }
      if (!pending && !autoTried) setStatus(result.length ? "הסריקה הסתיימה. בחירת השמע נשמרה." : "לא נמצאו רצועות נוספות בסריקה.");
    } catch (err) {
      if (file === owner && !ctrl.signal.aborted) setStatus(err.message);
    } finally {
      if (file === owner && !ctrl.signal.aborted) { refreshing = false; paint(); restoreOrPreferAudio(); if (scanned) void maybeAutoImport(); }
    }
  }
  discover.onclick = refresh;
  select.onchange = () => {
    const value = select.value;
    wantedAudio = value === "original" ? value : trackKey(audios()[Number(value)]);
    onPreference?.();
    void choose(value);
  };
  subSelect.onchange = () => { wantedSubtitle = trackKey(subs()[Number(subSelect.value)]); onPreference?.(); };
  async function importTrackByIndex(idx, auto = false) {
    if (!file || loadingSubtitle || refreshing || !Number.isInteger(idx)) return;
    if (!eligibleSub(subs()[idx])) return;
    autoTried = true;
    const owner = file, ctrl = subCtrl = new AbortController();
    loadingSubtitle = true; paint();
    const alive = () => file === owner && subCtrl === ctrl && !ctrl.signal.aborted;
    try {
      if (auto) setSubStatus("מחלץ את כתובית ברירת המחדל מהווידאו במכשיר...");
      const result = await extractEmbeddedSubtitle(owner, idx, (pct) => { if (alive()) setSubStatus(`מחלץ כתוביות במכשיר (${pct}%).`); }, ctrl.signal);
      if (!alive()) return;
      const ok = await onSubtitle(result.file, result.fonts, alive, auto);
      if (alive() && ok) setSubStatus(`${auto ? "נטענה אוטומטית " : "נטענה "}רצועת כתוביות ${idx + 1}${result.fonts.length ? ` עם ${result.fonts.length} גופנים מהווידאו` : ""}. אפשר לבחור רצועה אחרת מהתפריט.`);
      else if (alive()) setSubStatus("הרצועה לא נטענה. הכתוביות הקודמות נשארו בפרויקט.");
    } catch (err) {
      if (alive()) setSubStatus(`${err.message} אפשר לנסות שוב עם כפתור ״טען לעריכה״.`);
    } finally {
      if (alive()) { loadingSubtitle = false; paint(); }
    }
  }
  // חילוץ אוטומטי של רצועת ברירת המחדל (הכתוביות המלאות) כשטוענים וידאו בלי כתוביות בפרויקט.
  async function maybeAutoImport() {
    if (autoTried || refreshing || loadingSubtitle || !file) return;
    const all = subs(), eligible = all.filter(eligibleSub);
    if (!all.length) { setSubStatus("לא נמצאו כתוביות מוטמעות. אפשר לטעון כתוביות מקובץ נפרד."); return; }
    if (!eligible.length) {
      autoTried = true;
      setSubStatus("לא נמצאה רצועת טקסט נתמכת. כתוביות תמונה (למשל PGS או VobSub) וכתוביות צרובות אינן ניתנות לעריכה. אפשר לטעון קובץ כתוביות בנפרד.");
      return;
    }
    const pick = chooseFullSubtitleIndex(eligible);
    if (pick < 0) {
      autoTried = true;
      setSubStatus("נמצאו רק רצועות שלטים/שירים בווידאו. בחר רצועה מהתפריט ולחץ ״טען לעריכה״.");
      return;
    }
    if (!shouldAutoImport?.()) {
      autoTried = true;
      setSubStatus("הכתוביות שכבר פתוחות נשארו בפרויקט. כדי להחליף אותן, בחר רצועה ולחץ ״טען לעריכה״.");
      return;
    }
    autoTried = true;
    const chosen = eligible[pick], idx = all.indexOf(chosen);
    wantedSubtitle = trackKey(chosen);
    onPreference?.();
    paint();
    await importTrackByIndex(idx, true);
  }
  subButton.onclick = () => {
    if (!file || loadingSubtitle || refreshing || subSelect.value === "") return;
    void importTrackByIndex(Number(subSelect.value), false);
  };
  function loaded() {
    if (!file) return;
    const list = native();
    originalNative = list.map((t) => t.enabled);
    if (!tracks.length && list.length) saveTrackList(list.map((t, i) => ({
      type: 2, number: i + 1, lang: t.language || "und", name: t.label || "", isDefault: t.enabled, nativeId: t.id, nativePos: i
    })));
    restoreOrPreferAudio();
  }
  video.addEventListener("loadedmetadata", loaded);

  return {
    cancelSubtitleImport() {
      if (!loadingSubtitle) return;
      subCtrl?.abort();
      loadingSubtitle = false;
      setSubStatus("החילוץ בוטל כדי לטעון את קובץ הכתוביות שבחרת.");
      paint();
    },
    soundPreferences: () => ({volume, muted, restoreVolume}),
    adjustVolume: (delta) => { if (canSetVolume) setVolume(volume + delta); },
    resetSound: () => { muted = false; restoreVolume = 1; setVolume(1); },
    restoreSound: (prefs) => {
      if (Number.isFinite(prefs.volume)) volume = prefs.volume;
      if (Number.isFinite(prefs.restoreVolume)) restoreVolume = prefs.restoreVolume;
      if (typeof prefs.muted === 'boolean') muted = prefs.muted;
      applySound(true);
    },
    restoreTrackPreferences: (prefs) => {
      wantedAudio = prefs?.audio || null;
      wantedSubtitle = prefs?.subtitle || null;
      if (wantedAudio === 'original' && selection !== 'original') { select.value = 'original'; select.onchange?.(); }
      else restoreOrPreferAudio();
      paint();
    },
    preferences: () => ({ audio: wantedAudio, subtitle: wantedSubtitle || (subSelect.value ? trackKey(subs()[Number(subSelect.value)]) : null) }),
    reset(nextFile, preferences = {}, autoImport = true) {
      fileCtrl?.abort(); audioCtrl?.abort(); subCtrl?.abort();
      stopPreview(); restoreNative();
      file = nextFile;
      fileCtrl = new AbortController();
      refreshing = false; loadingSubtitle = false; restoringAudio = false; autoTried = !autoImport;
      wantedAudio = preferences?.audio || null;
      wantedSubtitle = preferences?.subtitle || null;
      tracks = []; selection = "original"; pending = ""; originalNative = [];
      paint(); setStatus(); setSubStatus();
    },
    async inspect(nextFile) {
      const ctrl = fileCtrl;
      const found = await inspectMkvTracks(nextFile);
      if (ctrl !== fileCtrl || ctrl.signal.aborted) return;
      if (found.length) { saveTrackList(found); restoreOrPreferAudio(); void maybeAutoImport(); }
      else if (nextFile.size <= 2_000_000_000) await refresh();
      else if (!tracks.length) setStatus("לא נמצאה טבלת רצועות מהירה. לחץ על סריקת רצועות כדי לקרוא את הרצועות מהקובץ.");
    }
  };
}
