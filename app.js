import {
  uid, parseTimeToSec, formatSrtTime, formatShortClock,
  readSubtitleFileSmart, parseSubtitleText, createEmptyCue,
  fixHebrewTypography, smartWrapHebrew,
  exportToSrt, exportToAss, exportToVtt, customSubtitleStyle, REQUESTED_SUBTITLE_FONT, DEFAULT_SUBTITLE_SIZE, defaultLyricAssSize, findLowerAssLyrics, usesCustomSubtitleStyle, canEditCueAppearance, manualCuePosition, originalCuePosition, assPositionResolution, manualCueBackground,
  analyzeSubtitlesQa, isAssSource, parseAssDocument, exportAssDocument, isHebrewDialogue, cueDisplayDirection, cueReadingMetrics, subtitleReadingLimit, countSubtitleChars,
  looksUntranslatedEnglish, isPreservedRomaji, findPreservedRomaji, findMissingAssDialogue, QA_LINE_LIMIT, QA_MIN_DURATION, QA_MAX_DURATION, QA_MAX_AUTO_OVERLAP, qaLineWrap
} from "./subtitle-engine.js";
import { loadAiSettings, saveAiSettings, resetRecommendedAiSettings, translateProjectCues as translateCueBatch, prepareTranslationScene, testAiConnection, checkOpenRouterQuota, describeOpenRouterQuota, validateAiConfig, AI_MODELS, AI_KEY_LINKS, AI_LABELS, checkFreeCloudConfig, legacyAiSettingsPresent, MODEL_NOTES, aiModelLabel, aiSelectionNotice, resolveAiConfig, buildTranslationPlan, buildRankedTranslationPlan, nextPlanStepIndex, fallbackFailureKind, sanitizeModelOrder, DEFAULT_MODEL_ORDER, MAX_MODEL_ORDER, fetchProviderModels, listAiCredentials, maskAiCredential, credentialRotationAllowed, isTabKeyProvider, setTabAiCredential, GEMINI_LOCAL_KEY, AI_CLOUD_PROVIDERS, DEFAULT_AI_CUSTOM_INSTRUCTIONS, migrateAiInstructions, CLASSIC_PROJECT_PAUSED, planStepBlockKind, deriveEstablishedNames, buildTranslationBible, bibleEstablishedNames, cleanTranslationBible, GROQ_LOCAL_KEY, sameModelRoutes, PROVIDER_QUOTA_INFO, PROVIDER_QUOTA_FACTS, getProviderStatus, getModelStatus, effectiveStatus, describeRouteStatus, describeQuotaLine, formatCountdown, refreshProviderQuotas, recordRouteFailure, providerCooldownUntil, modelTemporarilyUnavailable, providerCoolingDown, aiRouteLimit, qaCheckLine, qaAutoFixLine, inferAddresseeGender, reviewTranslationBatch, bibleVersion, QA_CATEGORIES, QA_MODEL_ORDER, qaModelRank, qaModelTier, isStrongQaDecisionModel, qaBatchTimeoutMs, translationBatchTimeoutMs, routeWaitingUntil } from "./translator-engine.js?v=1.9.14";
import {
  BROWSER_MUX_SAFE_LIMIT_BYTES, triggerBlobDownload,
  muxMkvInBrowser, exportUnlimitedMkvMuxBundle
} from "./mkv-exporter.js";
import {
  requestPersistentStorage, saveActiveSession, loadActiveSession,
  saveVideoSource, loadVideoSource, clearVideoHandle,
  saveProjectArchive, listProjectArchives, deleteProjectArchive,
  savePreviewFonts, loadPreviewFonts, clearPreviewFonts, saveFirebaseRestore,
  loadTranslationRun, saveTranslationRun, clearTranslationRun
} from "./storage-db.js";
import { bgWait } from "./bg-timer.js";

import { assTemplateMode, isSpokenAssStyle } from "./ass-template.js";
import { createAssPreview } from "./ass-preview.js";
import { readProjectBackup, encodeBackupFonts, MAX_PROJECT_SIZE } from "./project-backup.js";
import { buildFullBackup, parseFullBackup, isFullBackup, sealKeys, openKeys, assertNoPlainSecrets, BackupError, MIN_BACKUP_PASSWORD, SITE_BACKUP_LIMIT } from "./site-backup.js";
import { bindMediaControls, japaneseAudioIndex, isEditableSubCodec } from "./media-controls.js";
import { applyAiTranslation, hasAiTranslation, removeAiTranslation, setManualCueText, previousAiTranslation, restorePreviousAiTranslation } from "./ai-cue-history.js";

import { bindCloudUi } from './cloud-ui.js';
import { bindFirebaseUi } from './firebase-ui.js';
import { captureFirebase, firebaseSession } from './firebase-backup.js';
import { serializeCloud } from './cloud-backup.js';
import { protectedCue, timingTransform, timingPatch, textReplacement, copyStyle } from './group-edit.js';

const migrateInstructions = migrateAiInstructions;
const ASS_TEMPLATE_KEY = "meir_substudio_ass_typography_v184";
const EXPORT_PREFS_KEY = "meir_substudio_export_prefs_v1";
const ASS_LEGACY_RTL_KEY = "meir_substudio_ass_legacy_visual_rtl_v184";


const AUTOSAVE_KEY = "meir_substudio_autosave_v1";
const VIDEO_POSITION_KEY = "meir_substudio_position_v1";
const VIDEO_COPY_LIMIT = 512 * 1024 * 1024;
const sameVideo = (saved, file) => saved?.name === file?.name && saved?.size === file?.size && (saved?.lastModified == null || saved.lastModified === file.lastModified);
const $ = (id) => document.getElementById(id);

// Meir's preferred appearance, shared by fresh sessions and the explicit reset.
const DEFAULT_SUBTITLE_STYLE = Object.freeze({
  fontFamily: "Heebo", previewFontFamily: REQUESTED_SUBTITLE_FONT, fontSize: DEFAULT_SUBTITLE_SIZE,
  color: "#ffffff", outlineColor: "#000000", bgBox: false,
  bold: true, italic: false, underline: false, align: 2,
  outline: 4, shadow: 1.5, marginL: 60, marginR: 60, marginV: 55
});

const state = {
  projectId: uid("project"),
  videoFile: null,
  videoHandle: null,
  videoObjectUrl: null,
  videoTracks: [],
  assDoc: null,
  assFonts: [],
  lastVideoMeta: null,
  pendingSeekTime: 0,
  restoringSeek: false,
  rememberVideo: true,
  requireVideoMatch: false,
  mediaRevision: 0,
  subFileName: "",
  cues: [],
  extraSubTracks: [],
  activeCueId: null,
  editingCueId: null,
  editingCueSnapshot: null,
  editorDrafts: new Map(),
  wasPlayingBeforeEdit: false,
  isMuxing: false,
  drawerOpen: false, // חלון הצד סגור כברירת מחדל!
  autoFollow: true,
  subVisible: true,
  globalStyle: { ...DEFAULT_SUBTITLE_STYLE },
  undoStack: [],
  redoStack: [],
  aiAbortCtrl: null,
  singleAiController: null,
  translationBible: { entries: [] }
};

// =========================================================================
// 🔔 התראות, Undo/Redo ושמירה אוטומטית
// =========================================================================
function showToast(msg, type = "info") {
  const host = $("fullscreenSubtitleDialog").open ? $("fullscreenEditorToasts") : $("toastContainer");
  const el = document.createElement("div");
  el.className = `toast toast-${type}`;
  el.textContent = msg;
  host.appendChild(el);
  setTimeout(() => { el.style.opacity = "0"; setTimeout(() => el.remove(), 220); }, 3600);
}

function setBusy(on) {
  $("globalLoader")?.classList.toggle("hidden", !on);
}

const committedCues = () => state.editingCueId && state.editingCueSnapshot
  ? state.cues.map((cue) => cue.id === state.editingCueId ? state.editingCueSnapshot : cue)
  : state.cues;
const makeUndo = (cues = committedCues()) => ({ projectId: state.projectId, cues: JSON.stringify(cues), assDoc: state.assDoc, assFonts: state.assFonts, subFileName: state.subFileName });
function restoreUndo(entry) {
  state.cues = JSON.parse(entry.cues);
  if (entry.projectId && entry.projectId !== state.projectId) { state.projectId = entry.projectId; groupIds.clear(); }
  if (entry.projectFields) {
    setProjectFields(entry.projectFields);
  }
  state.assDoc = entry.assDoc;
  state.assFonts = entry.assFonts;
  if (state.subFileName !== entry.subFileName) {
    state.subFileName = entry.subFileName;
    $("projectStatusSub").textContent = [state.videoFile?.name, state.subFileName && `${state.subFileName} (${state.cues.length} שורות)`].filter(Boolean).join(" • ") || "טען וידאו או כתוביות כדי להתחיל";
  }
  syncPreviewFonts();
}
function setProjectFields(snap) {
  state.globalStyle = { ...DEFAULT_SUBTITLE_STYLE, ...snap.globalStyle };
  state.extraSubTracks = snap.extraSubTracks || [];
  $("expBaseName").value = snap.expBaseName || 'subtitles_he';
  const ai = snap.aiContext || {};
  state.translationBible = cleanTranslationBible(ai.bible);
  for (const [id, value] of Object.entries({aiContextTitle: ai.title || '', aiContextGenre: ai.genre || 'natural', aiGlossaryInput: ai.glossary || '', aiCustomInstructions: migrateInstructions(ai.customInstructions), aiBatchSize: ai.batchSize || '35'})) $(id).value = value;
  for (const [id, value] of Object.entries({aiCheckCriticPass: ai.criticPass !== false, aiCheckQaReview: ai.qaAutoReview !== false, aiCheckNikud: ai.nikud === true, aiCheckOnlyUntranslated: ai.onlyUntranslated !== false, aiCheckAutoRtl: ai.autoRtl !== false})) $(id).checked = value;
  applyGlobalStyleToInputs();
}
function pushProjectUndo() {
  pushUndo();
  const { globalStyle, extraSubTracks, aiContext, expBaseName } = buildSessionSnapshot();
  state.undoStack.at(-1).projectFields = structuredClone({ globalStyle, extraSubTracks, aiContext, expBaseName });
}
function matchingUndo(entry) {
  const next = makeUndo();
  if (entry.projectFields) {
    const { globalStyle, extraSubTracks, aiContext, expBaseName } = buildSessionSnapshot();
    next.projectFields = structuredClone({ globalStyle, extraSubTracks, aiContext, expBaseName });
  }
  return next;
}
function pushUndo() {
  state.undoStack.push(makeUndo());
  if (state.undoStack.length > 40) state.undoStack.shift();
  state.redoStack = [];
  updateUndoButtons();
}

function updateUndoButtons() {
  $("btnUndo").disabled = state.undoStack.length === 0;
  $("btnRedo").disabled = state.redoStack.length === 0;
}

function undo() {
  if (state.aiAbortCtrl || state.singleAiController) return showToast("המתן לסיום תרגום או עצור אותו לפני ביטול פעולה.");
  if (!state.undoStack.length) return;
  if (state.editingCueId) closeOnVideoEditor(false, true, true);
  const entry = state.undoStack.pop();
  state.redoStack.push(matchingUndo(entry));
  restoreUndo(entry);
  updateUndoButtons();
  persistAutosave();
  refreshAllViews();
  showToast("↩️ הפעולה בוטלה", "info");
}

function redo() {
  if (state.aiAbortCtrl || state.singleAiController) return showToast("המתן לסיום תרגום או עצור אותו לפני שחזור פעולה.");
  if (!state.redoStack.length) return;
  if (state.editingCueId) closeOnVideoEditor(false, true, true);
  const entry = state.redoStack.pop();
  state.undoStack.push(matchingUndo(entry));
  restoreUndo(entry);
  updateUndoButtons();
  persistAutosave();
  refreshAllViews();
  showToast("↪️ הפעולה שוחזרה", "info");
}

function buildSessionSnapshot() {
  const video = $("videoPlayer");
  const curTime = state.videoFile ? (state.restoringSeek ? state.pendingSeekTime : Number((video?.currentTime || 0).toFixed(2))) : Number(state.lastVideoMeta?.currentTime || 0);
  const videoMeta = state.videoFile && state.rememberVideo
    ? {
        name: state.videoFile.name,
        size: state.videoFile.size,
        lastModified: state.videoFile.lastModified,
        currentTime: curTime,
        preferences: mediaControls.preferences(),
        playbackRate: Number($("playbackRateSel")?.value || 1),
        tracks: state.videoTracks || []
      }
    : (state.rememberVideo && state.lastVideoMeta ? { ...state.lastVideoMeta, currentTime: curTime } : null);

  state.lastVideoMeta = videoMeta;

  return {
    projectId: state.projectId,
    subFileName: state.subFileName,
    expBaseName: $("expBaseName")?.value || "subtitles_he",
    globalStyle: state.globalStyle,
    cues: committedCues(),
    assDoc: state.assDoc,
    assFonts: state.assFonts,
    extraSubTracks: state.extraSubTracks,
    videoMeta,
    requireVideoMatch: state.requireVideoMatch,
    playbackRate: Number($("playbackRateSel")?.value || 1),
    ui: {
      drawerOpen: state.drawerOpen,
      autoFollow: state.autoFollow,
      subVisible: state.subVisible,
      approvals: (() => { try { return JSON.parse(localStorage.getItem("meir_substudio_approvals_v1") || "{}"); } catch { return {}; } })(),
      batchSizes: (() => { try { return JSON.parse(localStorage.getItem("meir_substudio_batch_sizes_v1") || "{}"); } catch { return {}; } })(),
      editingCueId: state.editingCueId || ""
    },
    aiContext: {
      bible: cleanTranslationBible(state.translationBible),
      title: $("aiContextTitle")?.value || "",
      genre: $("aiContextGenre")?.value || "natural",
      glossary: $("aiGlossaryInput")?.value || "",
      customInstructions: $("aiCustomInstructions")?.value || "",
      criticPass: $("aiCheckCriticPass")?.checked !== false,
      qaAutoReview: $("aiCheckQaReview")?.checked !== false,
      nikud: Boolean($("aiCheckNikud")?.checked),
      onlyUntranslated: $("aiCheckOnlyUntranslated")?.checked !== false,
      autoRtl: $("aiCheckAutoRtl")?.checked !== false,
      batchSize: $("aiBatchSize")?.value || "35"
    }
  };
}

let saveTimer = null, cloudSync = null, firebaseSync = null, initCloud, firebaseRestoring = false;
// שמירת הסשן בפועל. מחזירה Promise שמציין אם הכתיבה ל-IndexedDB אומתה,
// כדי שריצת תרגום תוכל להמתין לאישור לפני האצווה הבאה ולהזהיר על כשל.
function saveSnapshotNow() {
  const snap = buildSessionSnapshot();
  const written = saveActiveSession(snap).then(() => true, () => false);
  cloudSync?.dirty();
  // גיבוי משני קל ב-localStorage (רק אם נכנס בגבול)
  try {
    const tiny = JSON.stringify({ projectId: snap.projectId, subFileName: snap.subFileName, globalStyle: snap.globalStyle, cues: snap.cues, assDoc: snap.assDoc });
    if (tiny.length < 3500000) localStorage.setItem(AUTOSAVE_KEY, tiny);
  } catch {}
  return written;
}
function persistAutosave(immediate = false, {playbackTick = false} = {}) {
  if (firebaseRestoring) return;
  // Continuous playback is local; Firebase saves the position along with other changes, or on pause/seek.
  if (!playbackTick) firebaseSync?.dirty();
  clearTimeout(saveTimer);
  if (immediate) saveSnapshotNow();
  else saveTimer = setTimeout(() => { saveSnapshotNow(); }, 250);
}

async function loadAutosave() {
  let snap = null;
  try { snap = await loadActiveSession(); } catch {}

  // מיגרציה חלקה אם היו נתונים ישנים ב-localStorage
  if (!snap) {
    try {
      const legacy = JSON.parse(localStorage.getItem(AUTOSAVE_KEY) || "null");
      if (legacy && Array.isArray(legacy.cues)) snap = legacy;
    } catch {}
  }

  if (snap) {
    state.requireVideoMatch = snap.requireVideoMatch === true;
    if (typeof snap.projectId === "string") state.projectId = snap.projectId;
    if ([.5,.75,1,1.25,1.5,2].includes(snap.playbackRate)) $("playbackRateSel").value = String(snap.playbackRate);
    if (Array.isArray(snap.cues)) state.cues = snap.cues;
    restoreAssSource(snap);
    state.subFileName = snap.subFileName || "";
    if (snap.expBaseName && $("expBaseName")) $("expBaseName").value = snap.expBaseName;
    if (snap.globalStyle) state.globalStyle = { ...state.globalStyle, ...snap.globalStyle };
    if (Array.isArray(snap.extraSubTracks)) state.extraSubTracks = snap.extraSubTracks;
    if (snap.videoMeta) {
      state.lastVideoMeta = snap.videoMeta;
      state.videoTracks = Array.isArray(snap.videoMeta.tracks) ? snap.videoMeta.tracks : [];
      state.pendingSeekTime = Number(snap.videoMeta.currentTime || 0);
      if (snap.videoMeta.playbackRate && $("playbackRateSel")) {
        $("playbackRateSel").value = String(snap.videoMeta.playbackRate);
      }
    }
    if (snap.ui) {
      setDrawerOpen(snap.ui.drawerOpen === true);
      state.autoFollow = snap.ui.autoFollow !== false;
      state.subVisible = snap.ui.subVisible !== false;
      try {
        if (snap.ui.approvals && Object.keys(snap.ui.approvals).length)
          localStorage.setItem(APPROVALS_KEY, JSON.stringify(snap.ui.approvals));
        if (snap.ui.batchSizes && Object.keys(snap.ui.batchSizes).length)
          localStorage.setItem("meir_substudio_batch_sizes_v1", JSON.stringify(snap.ui.batchSizes));
      } catch {}
      if (snap.ui.editingCueId && state.cues.some((c) => c.id === snap.ui.editingCueId))
        state.editingCueId = snap.ui.editingCueId;
      $("btnDrawerAutoFollow")?.classList.toggle("active-soft", state.autoFollow);
      $("btnToggleSubVisible")?.classList.toggle("active-soft", state.subVisible);
    }
    if (snap.aiContext) {
      state.translationBible = cleanTranslationBible(snap.aiContext.bible);
      if ($("aiContextTitle")) $("aiContextTitle").value = snap.aiContext.title || "";
      if ($("aiContextGenre")) $("aiContextGenre").value = snap.aiContext.genre || "natural";
      if ($("aiGlossaryInput")) $("aiGlossaryInput").value = snap.aiContext.glossary || "";
      // גיבוי ישן בלי השדה מקבל את ברירת המחדל; ערך ריק שנשמר במפורש נשמר כפי שהוא.
      if ($("aiCustomInstructions")) $("aiCustomInstructions").value = migrateInstructions(snap.aiContext.customInstructions);
      if ($("aiCheckCriticPass")) $("aiCheckCriticPass").checked = snap.aiContext.criticPass !== false;
      if ($("aiCheckQaReview")) $("aiCheckQaReview").checked = snap.aiContext.qaAutoReview !== false && loadAiSettings().qaAutoReview !== false;
      if ($("aiCheckNikud")) $("aiCheckNikud").checked = Boolean(snap.aiContext.nikud);
      if ($("aiCheckOnlyUntranslated")) $("aiCheckOnlyUntranslated").checked = snap.aiContext.onlyUntranslated !== false;
      if ($("aiCheckAutoRtl")) $("aiCheckAutoRtl").checked = snap.aiContext.autoRtl !== false;
      // העדפת הגיבוי נטענת רק מההגדרות המקומיות, לעולם לא מגיבוי פרויקט.
      if ($("aiBatchSize")) $("aiBatchSize").value = String(snap.aiContext.batchSize || "35");
    }
  }

  try {
    const position = JSON.parse(localStorage.getItem(VIDEO_POSITION_KEY) || "null");
    if (position && ((!state.requireVideoMatch && !state.lastVideoMeta) || sameVideo(state.lastVideoMeta, position))) {
      state.lastVideoMeta = { ...state.lastVideoMeta, ...position };
      state.pendingSeekTime = Math.max(0, Number(position.currentTime) || 0);
      if (position.playbackRate) $("playbackRateSel").value = String(position.playbackRate);
    }
  } catch {}
  const restoreRevision = state.mediaRevision;
  if (restoreRevision !== 0) return;
  try {
    const source = await loadVideoSource();
    if (restoreRevision !== state.mediaRevision) return;
    if (state.requireVideoMatch && !state.lastVideoMeta) return;
    state.videoHandle = source?.handle || null;
    if (source?.file instanceof File && (!state.lastVideoMeta || sameVideo(state.lastVideoMeta, source.file))) {
      await loadVideoFile(source.file, state.videoHandle, true);
      if (state.videoFile === source.file && !$("videoPlayer").error) setVideoMemoryStatus("הסרטון שוחזר מאחסון מקומי בנקודה האחרונה. לחץ נגן להמשך.");
      return;
    }
    if (state.videoHandle && await state.videoHandle.queryPermission?.({ mode: "read" }) === "granted") {
      const f = await state.videoHandle.getFile();
      if (restoreRevision !== state.mediaRevision) return;
      if (state.lastVideoMeta && !sameVideo(state.lastVideoMeta, f)) throw new Error("file changed");
      await loadVideoFile(f, state.videoHandle, true);
      if (state.videoFile === f && !$("videoPlayer").error) setVideoMemoryStatus("הסרטון שוחזר מהקובץ בנקודה האחרונה. לחץ נגן להמשך.");
      return;
    }
  } catch {}
  if (restoreRevision !== state.mediaRevision) return;
  if (state.lastVideoMeta || state.videoHandle) showReconnectVideoBanner(state.lastVideoMeta?.name || state.videoHandle?.name || "וידאו שמור");
}

function setVideoMemoryStatus(text) { $("videoMemoryStatus").textContent = text; }

let videoWrites = Promise.resolve();
function queueVideoWrite(run) {
  const job = videoWrites.then(run);
  videoWrites = job.catch(() => {});
  return job;
}
async function rememberVideoSource(file, handle, revision) {
  if (state.mediaRevision !== revision || !state.rememberVideo) return;
  setVideoMemoryStatus("שומר את הסרטון במכשיר לרענון הבא. הוא לא יועלה לשרת.");
  try { await saveVideoSource(null, null); await clearVideoHandle(); } catch {}
  if (state.mediaRevision !== revision || !state.rememberVideo) return;
  if (file.size <= VIDEO_COPY_LIMIT) {
    try {
      await saveVideoSource(handle, file).catch(() => saveVideoSource(null, file));
      if (state.mediaRevision === revision && !$("videoPlayer").error) setVideoMemoryStatus("נשמר עותק מקומי לרענון. ניתן להסיר אותו בהגדרות.");
      return;
    } catch {}
  }
  if (state.mediaRevision !== revision || !state.rememberVideo) return;
  if (handle) {
    try {
      await saveVideoSource(handle, null);
      if (state.mediaRevision === revision && !$("videoPlayer").error) setVideoMemoryStatus("נשמר קישור לקובץ, ללא העתק. הדפדפן עשוי לבקש שוב הרשאה אחרי רענון.");
      return;
    } catch {}
  }
  if (state.mediaRevision === revision && !$("videoPlayer").error) setVideoMemoryStatus(file.size > VIDEO_COPY_LIMIT
    ? "הקובץ גדול מ-512 MB ולא נשמר עותק. לאחר רענון בחר שוב את אותו הקובץ; מיקום הצפייה והכתוביות יישמרו אם אחסון הדפדפן זמין."
    : "הדפדפן לא אפשר לשמור את הווידאו. אחרי רענון בחר מחדש את אותו הקובץ. בדוק שטח אחסון ומצב גלישה.");
}

async function forgetVideoSource() {
  state.mediaRevision++;
  state.rememberVideo = false;
  state.videoHandle = null;
  state.lastVideoMeta = null;
  state.pendingSeekTime = 0;
  state.restoringSeek = false;
  try { localStorage.removeItem(VIDEO_POSITION_KEY); } catch {}
  try {
    await queueVideoWrite(async () => { await saveVideoSource(null, null); await clearVideoHandle(); });
    await saveActiveSession(buildSessionSnapshot());
    firebaseSync?.dirty();
    $("reconnectVideoBanner").classList.add("hidden");
    setVideoMemoryStatus("הווידאו לא ישוחזר ברענון. הכתוביות נשמרו.");
    showToast("העותק המקומי וקישור הווידאו הוסרו. הכתוביות נשמרו.", "success");
  } catch {
    showToast("לא ניתן לאשר שהדפדפן הסיר את הווידאו. בדוק את אחסון האתר בהגדרות הדפדפן לפני שיתוף המכשיר.", "error");
  }
}

function savePlaybackPosition() {
  if (!state.videoFile || !state.rememberVideo || state.restoringSeek) return;
  const video = $("videoPlayer");
  if (!Number.isFinite(video.currentTime) || video.readyState < 1) return;
  const { name, size, lastModified } = state.videoFile;
  try { localStorage.setItem(VIDEO_POSITION_KEY, JSON.stringify({ name, size, lastModified, currentTime: video.currentTime, preferences: mediaControls.preferences(), playbackRate: video.playbackRate })); } catch {}
}

function showReconnectVideoBanner(fileName) {
  const banner = $("reconnectVideoBanner");
  if (!banner) return;
  const timeTxt = state.pendingSeekTime > 1 ? ` • עצרת ב-${formatShortClock(state.pendingSeekTime)}` : "";
  $("reconnectVideoName").textContent = `${fileName}${timeTxt}`;
  banner.classList.remove("hidden");
}

function escapeHtml(s = "") {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// =========================================================================
// 🎥 טעינת וידאו ענק מיידית (Zero-Copy) + זיהוי רצועות MKV
// =========================================================================
async function pickVideoFileWithHandle() {
  if (typeof window.showOpenFilePicker === "function") {
    try {
      const [handle] = await window.showOpenFilePicker({
        multiple: false,
        types: [{
          description: "קבצי וידאו",
          accept: { "video/*": [".mkv", ".mp4", ".webm", ".mov", ".avi", ".m4v"] }
        }]
      });
      if (!handle) return;
      const file = await handle.getFile();
      await loadVideoFile(file, handle, false);
      return;
    } catch (err) {
      if (err?.name === "AbortError") return;
    }
  }
  $("fileInputVideo").click();
}

function updatePlayingFilename() {
  const name = state.videoFile?.name || '';
  const label = $('playingFileName');
  if (label.textContent !== name) { label.textContent = name; label.title = name; }
  $('playingFile').hidden = !name;
}

async function loadVideoFile(file, handle = null, isAutoRestore = false, hasSidecar = false) {
  if (!file) return;
  const revision = ++state.mediaRevision;
  const prior = state.lastVideoMeta;
  const exactMatch = sameVideo(prior, file);
  const copiedFile = !exactMatch && !isAutoRestore && state.requireVideoMatch && prior?.name === file.name && prior?.size === file.size;
  const matches = exactMatch || (copiedFile && confirm('שם הסרטון והגודל תואמים, אבל תאריך הקובץ שונה. זה אותו סרטון ותרצה להמשיך מנקודת הצפייה השמורה?'));
  const linkedCloudMedia = state.requireVideoMatch && matches;
  state.requireVideoMatch = false;
  state.rememberVideo = true;
  state.pendingSeekTime = matches ? (isAutoRestore ? state.pendingSeekTime : Number(prior.currentTime || 0)) : 0;
  state.restoringSeek = state.pendingSeekTime > 0;
  mediaControls.reset(file, matches ? prior.preferences : undefined, !hasSidecar && !(linkedCloudMedia && state.cues.length));
  delete $("mkvDefaultAudioSel").dataset.changed;
  state.videoTracks = [];
  if (state.videoObjectUrl) URL.revokeObjectURL(state.videoObjectUrl);
  state.videoFile = file;
  updatePlayingFilename();
  state.videoHandle = handle || null;
  state.videoObjectUrl = URL.createObjectURL(file);

  const video = $("videoPlayer");
  video.src = state.videoObjectUrl;
  video.playbackRate = Number($("playbackRateSel")?.value || 1);
  video.classList.remove("hidden");
  $("emptyDropZone").classList.add("hidden");
  $("reconnectVideoBanner")?.classList.add("hidden");
  $("subtitleOverlayLayer").classList.remove("hidden");

  const gb = (file.size / (1024 ** 3)).toFixed(2);
  const sizeLabel = file.size >= 1024 ** 3 ? `${gb} GB` : `${(file.size / (1024 ** 2)).toFixed(1)} MB`;
  $("projectStatusSub").textContent = `${file.name} (${sizeLabel})${state.subFileName ? ` • ${state.subFileName}` : ""}`;
  if ((!isAutoRestore && !linkedCloudMedia) || !$("expBaseName").value) {
    $("expBaseName").value = file.name.replace(/\.[^.]+$/, "") + "_HE";
  }

  updateVideoTrackSummary([]);
  if (!isAutoRestore) void queueVideoWrite(() => rememberVideoSource(file, handle, revision));
  await mediaControls.inspect(file);
  if (state.videoFile !== file) return;
  persistAutosave(true);
  if (!isAutoRestore && !video.error) showToast(`🎥 הווידאו נבחר מהמכשיר (${sizeLabel})`, "success");
}

function updateVideoTrackSummary(tracks) {
  state.videoTracks = tracks;
  const a = tracks.filter((t) => t.type === 2), s = tracks.filter((t) => t.type === 17);
  const parts = [state.videoFile?.name || "אין קובץ וידאו טעון"];
  if (a.length) parts.push(`🔊 ${a.length} רצועות שמע (${a.map((t) => t.lang).join(", ")})`);
  if (s.length) {
    const locked = s.filter((t) => !isEditableSubCodec(t.codec)).length;
    parts.push(`💬 ${s.length} רצועות כתוביות בקובץ${locked ? ` (${locked} לא ניתנות לעריכה)` : ""}`);
  }
  $("videoTrackSummary").textContent = parts.join(" • ");
  if (!$("exportModal").classList.contains("hidden")) renderExportModalState();
  if (state.videoFile) persistAutosave(true);
}

function restoreAssSource(snapshot = {}) {
  state.assDoc = snapshot.assDoc?.header && Array.isArray(snapshot.assDoc.eventCols) ? snapshot.assDoc : null;
  state.assFonts = Array.isArray(snapshot.assFonts) ? snapshot.assFonts.filter((font) => font instanceof Uint8Array) : [];
  syncPreviewFonts();
}

let subLoadRevision = 0;
async function loadSubtitleFile(file, fonts = [], isCurrent) {
  if (!file) return false;
  if (!isCurrent) {
    mediaControls?.cancelSubtitleImport();
    isCurrent = () => true;
  }
  const revision = ++subLoadRevision;
  setBusy(true);
  try {
    const raw = await readSubtitleFileSmart(file);
    const ass = isAssSource(raw, file.name) ? parseAssDocument(raw) : null;
    const parsed = ass ? ass.cues : parseSubtitleText(raw, file.name);
    if (!isCurrent() || revision !== subLoadRevision) return false;
    if (!parsed.length) {
      showToast("❌ לא נמצאו שורות כתוביות תקינות בקובץ", "error");
      return false;
    }
    // מגבה אוטומטית את הפרויקט הקודם לארכיון המקומי כדי ששום עבודה לא תאבד לעולם
    if (state.cues.length > 0) {
      saveCurrentProjectToPrevBibles();
      await saveProjectArchive({
        id: uid("proj"),
        name: state.subFileName || state.videoFile?.name || "פרויקט קודם",
        cueCount: state.cues.length,
        snapshot: buildSessionSnapshot()
      }).catch(() => {});
    }
    if (!isCurrent() || revision !== subLoadRevision) return false;
    if (state.editingCueId) closeOnVideoEditor(false, false);
    pushUndo();
    state.projectId = uid("project");
    groupIds.clear();
    state.cues = parsed;
    state.editorDrafts.clear();
    state.assDoc = ass ? { header: ass.header, eventCols: ass.eventCols, playResY: ass.playResY } : null;
    state.assFonts = ass ? fonts : [];
    syncPreviewFonts();
    state.subFileName = file.name;
    if (!state.videoFile) {
      $("expBaseName").value = file.name.replace(/\.[^.]+$/, "") + "_HE";
    }
    $("projectStatusSub").textContent = `${state.videoFile ? state.videoFile.name + " • " : ""}${file.name} (${parsed.length} שורות)`;
    $("subtitleOverlayLayer").classList.remove("hidden");
    const prevMatch = findMatchingPrevBible(file.name);
    if (prevMatch && prevMatch.matchedSeries) {
      const added = mergeBibleFromPrev(prevMatch, { fillGlossary: true });
      if (added > 0) showToast(`🔗 נטענו ${added} שמות ומונחים מהפרק הקודם (${prevMatch.title}) לשמירה על עקביות.`, "info");
    } else {
      renderContinuityRow(0, "");
    }
    persistAutosave();
    refreshAllViews();
    showToast(`📝 נטענו ${parsed.length} שורות כתוביות (${file.name})`, "success");
    return true;
  } catch (err) {
    showToast(`❌ שגיאה בטעינת הכתוביות: ${err.message}`, "error");
    return false;
  } finally {
    if (revision === subLoadRevision) setBusy(false);
  }
}

// =========================================================================
// 💬 רינדור הכתובית החיה על הווידאו + עריכה ישירה על הווידאו בזמן צפייה
// =========================================================================
function findCueAtTime(t) {
  const active = state.cues.filter((c) => t >= c.start && t < c.end && (c.text || c.original));
  return active.find((c) => Number(c.style?.align || 2) <= 3) || active[0] || null;
}

let mediaControls, assPreview, previewSource, assContent = null, assCueIds = [];
let localAssFonts = [], previewFonts = [];
// Read the family name from a local font file (sfnt/ttf/otf/ttc/woff). WOFF2
// tables are compressed, so those files still reach the ASS renderer directly
// but are not registered for the DOM overlay and are not name-sniffed.
function sniffFontFamily(bytes) {
  try {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let off = 0;
    const tag = dv.getUint32(0);
    if (tag === 0x74746366) off = dv.getUint32(12); // ttcf: first font
    else if (tag === 0x774f4632) return ""; // wOF2
    const numTables = dv.getUint16(off + 4);
    for (let i = 0; i < numTables; i++) {
      const rec = off + 12 + i * 16;
      if (dv.getUint32(rec) !== 0x6e616d65) continue; // 'name'
      const table = dv.getUint32(rec + 8), count = dv.getUint16(table + 2), strings = table + dv.getUint16(table + 4);
      let family = "", preferred = "";
      for (let j = 0; j < count; j++) {
        const r = table + 6 + j * 12;
        const platform = dv.getUint16(r), nameId = dv.getUint16(r + 6), len = dv.getUint16(r + 8), at = strings + dv.getUint16(r + 10);
        if (at + len > dv.byteLength) continue;
        let text = "";
        if (platform === 0 || platform === 3) { for (let k = 0; k + 1 < len; k += 2) text += String.fromCharCode(dv.getUint16(at + k)); }
        else if (platform === 1) { for (let k = 0; k < len; k++) text += String.fromCharCode(dv.getUint8(at + k)); }
        if (nameId === 16 && !preferred) preferred = text;
        if (nameId === 1 && !family) family = text;
      }
      return (preferred || family).trim();
    }
  } catch {}
  return "";
}
let previewFontFaces = [];
async function registerPreviewFontFaces(fonts) {
  for (const face of previewFontFaces) { try { document.fonts.delete(face); } catch {} }
  previewFontFaces = [];
  if (!globalThis.FontFace || !document.fonts) return;
  for (const bytes of fonts) {
    const family = sniffFontFamily(bytes);
    if (!family) continue;
    try {
      // Cover the full weight range so template-bold text still selects this
      // face (the browser synthesizes bold when no bold file was loaded),
      // instead of falling back to another family for weight 700/800.
      const face = new FontFace(family, bytes, { weight: "1 1000" });
      await face.load();
      document.fonts.add(face);
      previewFontFaces.push(face);
    } catch {}
  }
}
// The May/April templates set Narkisim. True Narkisim in playback requires the
// OS font or a user-loaded local font file; never bundle or download it here.
// document.fonts.check answers true even for missing families in some engines,
// so measure real glyph rendering against generic fallbacks as well.
function fontActuallyAvailable(family) {
  try {
    if (document.fonts?.check?.(`700 16px "${family}"`) && document.fonts?.check?.(`700 16px "bogus-${family}-none"`) === false) {
      // Engine reports availability reliably: trust it when the control family fails.
      return true;
    }
  } catch {}
  try {
    const probe = fontActuallyAvailable.probe || (fontActuallyAvailable.probe = document.createElement("canvas").getContext("2d"));
    const text = "שלום עולם הכתובית Narkisim 123";
    const width = (stack) => { probe.font = `700 32px ${stack}`; return probe.measureText(text).width; };
    // Both stacks share the same generic fallback; only a truly installed
    // family can measure differently from the always-missing control family.
    return Math.abs(width(`"${family}", serif`) - width(`"substudio-no-such-font", serif`)) > 0.01;
  } catch { return false; }
}
function narkisimReady() {
  return previewFonts.some((bytes) => /narkisim/i.test(sniffFontFamily(bytes)));
}
function syncFontAvailability() {
  const el = $("assFontAvailability");
  if (!el) return;
  el.hidden = false;
  const ready = narkisimReady();
  el.dataset.state = ready ? "ok" : "warn";
  el.textContent = ready
    ? "קובץ Narkisim נטען לנגן. אם תו מסוים לא קיים בגופן, הדפדפן ישתמש בגופן חלופי לתו הזה."
    : "Narkisim לא נטען למנוע הכתוביות. כדי לראות אותו בנגן, לחץ ״השתמש ב-Narkisim שמותקן במחשב״ או טען קובץ גופן שברשותך. עד אז הנגן עשוי להשתמש בגופן חלופי. ייצוא ASS רושם את שם הגופן; הוא אינו מצרף את הקובץ.";
}
let fontFallbackWarned = false;
function maybeWarnFontFallback(templateActive) {
  if (!templateActive || fontFallbackWarned || narkisimReady()) return;
  fontFallbackWarned = true;
  showToast("Narkisim אינו זמין בדפדפן הזה — הכתוביות מוצגות בגופן חלופי. בחלון ייצוא / MKV אפשר להשתמש ב-Narkisim שמותקן במחשב או לטעון קובץ גופן מקומי.", "info");
}
function syncPreviewFonts() {
  previewFonts = [...state.assFonts, ...localAssFonts];
  void registerPreviewFontFaces(previewFonts).then(() => { syncFontAvailability(); syncPlaybackFontStatus(); renderActiveSubtitleOnVideo(); });
}
function setPreviewFontStatus(text) {
  const status = $("assPreviewFontStatus");
  if (status) status.textContent = text;
}
// The font-file magic check shared by the file picker and the installed-fonts
// reader: sfnt (ttf/otf), ttc, woff and woff2 only.
function isSupportedFontBytes(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 12) return false;
  const tag = String.fromCharCode(...bytes.subarray(0, 4));
  return ["OTTO", "ttcf", "wOFF", "wOF2"].includes(tag) || [0, 1, 0, 0].every((byte, i) => bytes[i] === byte);
}
function applyLocalPreviewFonts(fonts, note) {
  localAssFonts = fonts;
  syncPreviewFonts();
  if (note) setPreviewFontStatus(note);
  savePreviewFonts(fonts).catch(() => {});
  firebaseSync?.dirty();
  renderActiveSubtitleOnVideo();
}
const PLAYBACK_FONTS = new Set(["Heebo", "Narkisim", "David", "FrankRuehl", "Rubik", "Assistant", "Arial"]);
function selectedPlaybackFont() {
  const font = state.globalStyle.previewFontFamily;
  return PLAYBACK_FONTS.has(font) ? font : "";
}
function syncPlaybackFontStatus() {
  const name = selectedPlaybackFont();
  const el = $("playbackFontStatus");
  const ready = selectedAssTypography() !== "custom" || !["Narkisim", "David", "FrankRuehl"].includes(name) ||
    previewFonts.some((bytes) => sniffFontFamily(bytes)?.toLowerCase() === name.toLowerCase());
  el.hidden = ready;
  el.textContent = ready ? "" : `${name} לא נטען ל-ASS. מוצג גופן חלופי. אפשר לטעון את הגופן בחלון ייצוא / MKV.`;
}
let lastFallback = "", previewTimer = null, assReady = false;
let stylePreviewKey = "";
function selectedAssTypography() { return assTemplateMode($("expAssTypography")?.value); }

function updateAssPreview() {
  const video = $("videoPlayer");
  const newDocument = state.assDoc !== previewSource;
  previewSource = state.assDoc;
  const mode = selectedAssTypography();
  if (state.cues.length && state.videoFile && video.videoWidth && (state.assDoc || mode !== "source" || state.cues.some((c) => c.position || c.background))) {
    maybeWarnFontFallback(true);
    assCueIds = state.cues.map((cue) => cue.id);
    const previewIds = new Map(state.cues.map((cue, index) => [cue, index + 1]));
    assContent = state.assDoc
      ? exportAssDocument(state.assDoc, state.cues, state.globalStyle, { fixRtlMarks: true, typography: mode, cleanRomaji: $("expCleanRomaji").checked, previewIds, requestedTypography:true })
      : exportToAss(state.cues, state.globalStyle, { fixRtlMarks: true, typography: mode, previewIds, requestedTypography:true });
  } else { assContent = null; assCueIds = []; }
  assReady = assPreview.update(assContent, previewFonts, state.subVisible && !state.editingCueId, newDocument, assCueIds);
}

function renderActiveSubtitleOnVideo(tick = false) {
  const box = $("activeSubDisplay"), overlay = $("subtitleOverlayLayer"), video = $("videoPlayer");
  if (!box || !overlay) return;
  if (!tick) {
    clearTimeout(previewTimer);
    // Avoid recompiling a long ASS script for every key stroke.
    if (!state.editingCueId && state.subVisible && state.assDoc === previewSource && assReady) {
      previewTimer = setTimeout(() => { updateAssPreview(); paintCaptions(); }, 80);
    } else updateAssPreview();
  }
  paintCaptions();

  function paintCaptions() {
    const now = video.currentTime || 0;
    const active = !state.subVisible ? [] : state.editingCueId
      ? state.cues.filter((c) => c.id === state.editingCueId)
      : state.cues.filter((c) => c.start <= now && now < c.end && (c.text || c.original));
    const prevActive = state.activeCueId;
    state.activeCueId = (active.find((c) => Number(c.style?.align || 2) <= 3) || active[0])?.id || null;
    if (prevActive !== state.activeCueId && drawerVisible()) highlightActiveDrawerCue();
    const mode = selectedAssTypography();
    const keyForHint = `${mode}:${Boolean(state.videoFile)}:${state.subVisible}:${active.map((c) => `${c.id}:${c.text}`).join(",")}`;
    if (stylePreviewKey !== keyForHint) {
      stylePreviewKey = keyForHint;
      const message = mode !== "custom" || !state.videoFile ? "" : !state.subVisible
        ? "הכתוביות מוסתרות. הדלק אותן בנגן כדי לראות את העיצוב."
        : !active.length ? "אין כתובית ברגע הזה. עבור לקטע עם דיאלוג כדי לראות את העיצוב."
        : active.every((cue) => !usesCustomSubtitleStyle(cue, state.assDoc?.playResY, isPreservedRomaji(cue, { scriptHeight: state.assDoc?.playResY })))
          ? "שומרת על עיצוב המקור בשורות ממוקמות, בשירים ובאפקטים. בדיאלוג רגיל חלים הגופן והצבעים שבחרת. שירי פתיחה וסיום תחתונים משתמשים בגודל ברירת המחדל."
          : "";
      const hint = $("subtitleStylePreviewStatus");
      hint.textContent = message;
      hint.hidden = !message;
    }
    if (assReady && !state.editingCueId && state.subVisible) {
      box.classList.add("hidden");
      lastFallback = "";
      return;
    }
    const gs = state.globalStyle;
    const shouldHide = !active.length;
    box.classList.toggle("hidden", shouldHide);
    if (shouldHide) return;
    const key = JSON.stringify([active.map((c) => [c.id, c.text, c.original, c.style, c.position, c.background]), gs, selectedAssTypography(), overlay.clientHeight, overlay.clientWidth]);
    if (key === lastFallback) return;
    lastFallback = key;
    const groups = new Map();
    const width = overlay.clientWidth || video.clientWidth || 800;
    const height = overlay.clientHeight || video.clientHeight || 450;
    const custom = mode === "custom" ? customSubtitleStyle(gs, height, width) : null;
    const preserved = custom && state.assDoc ? findPreservedRomaji(state.cues, { scriptHeight: state.assDoc.playResY }) : null;
    const lowerLyrics = state.assDoc ? findLowerAssLyrics(state.cues,state.assDoc.playResY) : new Set();
    for (const cue of active) {
      const st = cue.style || {};
      // יישור 2 הוא ברירת המחדל: שורה שלא הוגדר לה מיקום מפורש עוקבת אחרי היישור הגלובלי
      const customCue = custom && !lowerLyrics.has(cue) && usesCustomSubtitleStyle(cue, state.assDoc?.playResY, preserved?.has(cue));
      const styleEdited = (key) => !cue.ass || st[key] !== cue.ass.style?.[key];
      const explicitAlign = Number(st.align) && Number(st.align) !== 2 && (!customCue || styleEdited("align")) ? Number(st.align) : 0;
      const manualPos = canEditCueAppearance(cue) && manualCuePosition(cue);
      const manualBg = canEditCueAppearance(cue) && manualCueBackground(cue);
      const align = manualPos?.align || Math.min(9, Math.max(1, explicitAlign || Number(customCue ? custom.align : gs.align) || 2));
      const groupKey = manualPos ? `xy:${cue.id}` : `${align}:${Boolean(customCue)}`;
      let group = groups.get(groupKey);
      if (!group) {
        group = document.createElement("div");
        group.className = "sub-live-group";
        group.dataset.align = String(align);
        if (customCue) {
          if (align % 3 === 1) group.style.left = `${custom.marginL}px`;
          if (align % 3 === 0) group.style.right = `${custom.marginR}px`;
          if (align <= 3) group.style.bottom = `${custom.marginV}px`;
          if (align >= 7) group.style.top = `${custom.marginV}px`;
          group.style.maxWidth = `calc(100% - ${custom.marginL + custom.marginR}px)`;
        }
        if (manualPos) {
          group.style.inset = 'auto';
          group.style.left = `${manualPos.x * 100}%`;
          group.style.top = `${manualPos.y * 100}%`;
          const x = align % 3 === 1 ? 0 : align % 3 === 2 ? -50 : -100;
          const y = align <= 3 ? -100 : align <= 6 ? -50 : 0;
          group.style.transform = `translate(${x}%, ${y}%)`;
          group.style.width = 'max-content';
        }
        groups.set(groupKey, group);
      }
      const node = document.createElement("button");
      node.type = "button";
      node.className = "sub-live-box";
      node.classList.toggle("has-bg", Boolean(customCue ? custom.boxed : gs.bgBox) && /\S/u.test(cue.text ?? cue.original ?? ""));
      node.dataset.visibleCue = cue.id;
      node.setAttribute("aria-label", `${cue.text || cue.original || ""} (לחץ לעריכת השורה)`);
      const paragraph = cue.text ?? cue.original ?? "";
      paragraph.split("\n").forEach((line) => {
        const row = document.createElement("span");
        row.dir = cueDisplayDirection(line, paragraph);
        row.textContent = line || "\u00a0";
        node.append(row);
      });
      const assStyle = cue.ass?.fields?.[cue.ass.columns.findIndex((k) => k.toLowerCase() === "style")];
      const template = (mode === "may" || mode === "april") && !(cue.ass && cue.text === cue.ass.plain &&
        /^\s*fx\s*$/i.test(cue.ass.fields[cue.ass.columns.findIndex((k) => k.toLowerCase() === "effect")] || ""));
      node.style.fontFamily = '"Narkisim", sans-serif';
      const designHeight = state.assDoc?.playResY || 1080;
      const displayedHeight = overlay.clientHeight || video.clientHeight || 450;
      node.style.fontSize = `${template ? Math.max(12, Math.round((isSpokenAssStyle(assStyle) ? 66 : mode === "april" ? st.fontSize || 75 : 75) * displayedHeight / designHeight)) : cue.ass && !template && st.fontSize ? Math.max(12, Math.round(st.fontSize * displayedHeight / designHeight)) : Number(gs.fontSize) || 28}px`;
      node.style.color = st.color || (cue.ass ? "#ffffff" : gs.color) || "#ffffff";
      if (lowerLyrics.has(cue)) node.style.fontSize = `${Math.max(1,defaultLyricAssSize(displayedHeight))}px`;
      node.style.fontWeight = (template || st.bold || gs.bold) ? "800" : "600";
      node.style.fontStyle = (st.italic || gs.italic) ? "italic" : "normal";
      node.style.textDecoration = (st.underline || gs.underline) ? "underline" : "none";
      node.style.transform = st.rotate ? `rotate(${-Number(st.rotate)}deg)` : "";
      const outline = st.outlineColor || (cue.ass ? "#000000" : gs.outlineColor) || "#000000";
      node.style.textShadow = `0 2px 6px ${outline}, -1.5px -1.5px 0 ${outline}, 1.5px -1.5px 0 ${outline}, -1.5px 1.5px 0 ${outline}, 1.5px 1.5px 0 ${outline}`;
      if (customCue) {
        node.style.fontSize = `${Math.max(1, custom.size * .92)}px`;
        node.style.color = cue.ass ? st.color || "#ffffff" : styleEdited("color") && st.color ? st.color : custom.color;
        node.style.fontWeight = (styleEdited("bold") && st.bold || custom.bold) ? "700" : "400";
        node.style.fontStyle = (styleEdited("italic") && st.italic || custom.italic) ? "italic" : "normal";
        node.style.textDecoration = (styleEdited("underline") && st.underline || custom.underline) ? "underline" : "none";
        node.style.textShadow = custom.shadow ? `${custom.shadow}px ${custom.shadow}px 0 #0008` : "none";
        if (custom.boxed) {
          node.style.background = `${cue.ass ? outline : custom.outlineColor}99`;
          node.style.borderRadius = "0";
          node.style.padding = `${custom.outline}px`;
        } else {
          node.style.webkitTextStroke = `${custom.outline * 2}px ${cue.ass ? outline : custom.outlineColor}`;
          node.style.paintOrder = "stroke fill";
        }
      }
      if (manualBg) {
        node.classList.toggle('has-bg', manualBg.mode === 'box');
        node.style.background = manualBg.mode === 'box' ? `${manualBg.color}99` : 'transparent';
        if (manualBg.mode === 'box') {
          node.style.webkitTextStroke = '0';
          node.style.textShadow = 'none';
          node.style.borderRadius = '0';
          node.style.padding = `${Math.max(2, height / 170)}px`;
        } else if (customCue && custom.boxed) {
          node.style.webkitTextStroke = `${custom.outline * 2}px ${cue.ass ? outline : custom.outlineColor}`;
          node.style.paintOrder = 'stroke fill';
          node.style.padding = '';
        }
      }
      group.append(node);
    }
    box.replaceChildren(...groups.values());
  }
}

function positionSubtitleOverlay() {
  const video = $("videoPlayer"), layer = $("subtitleOverlayLayer"), stage = $("videoStage");
  if (!video.videoWidth || !video.clientWidth || !video.clientHeight) return layer.style.removeProperty("inset");
  const ratio = Math.min(video.clientWidth / video.videoWidth, video.clientHeight / video.videoHeight);
  const padX = (video.clientWidth - video.videoWidth * ratio) / 2;
  const padY = (video.clientHeight - video.videoHeight * ratio) / 2;
  const v = video.getBoundingClientRect(), st = stage.getBoundingClientRect();
  const left = v.left - st.left - stage.clientLeft + padX, top = v.top - st.top - stage.clientTop + padY;
  layer.style.inset = `${top}px ${stage.clientWidth - left - video.videoWidth * ratio}px ${stage.clientHeight - top - video.videoHeight * ratio}px ${left}px`;
}

// One-time model picker + history actions for the selected cue. The picker
// is presentation only: it never writes settings, the ranked list or routes.
function onceModelOptions() {
  const settings = loadAiSettings();
  const opts = [];
  for (const provider of [...AI_CLOUD_PROVIDERS, "local"]) {
    const models = provider === "local" ? [""] : [...new Set([settings[`${provider}Model`], ...AI_MODELS[provider]].filter(Boolean))];
    for (const model of models) opts.push({ value: `${provider}|${model}`, label: provider === "local" ? AI_LABELS.local : `${AI_LABELS[provider]} / ${model}` });
  }
  const current = settings.provider === "local" ? "local|" : `${settings.provider}|${settings[`${settings.provider}Model`]}`;
  return { opts, current };
}
function fillOveOnceModels() {
  const sel = $("oveOnceModel");
  if (!sel) return;
  const { opts, current } = onceModelOptions();
  sel.replaceChildren(...opts.map((o) => new Option(o.label, o.value)));
  sel.value = current;
  if (sel.selectedIndex < 0) sel.selectedIndex = 0;
}
function syncOveHistoryButtons(cue = getEditingCue()) {
  const restore = $("btnOveRestorePrev"), revert = $("btnOveRevertSource");
  if (!restore || !revert) return;
  restore.disabled = !cue || !previousAiTranslation(cue);
  revert.disabled = !cue?.original || cue.original === cue.text;
}
fillOveOnceModels();

function refreshCueBackgroundDemo(cue) {
  const demo = $('oveBackgroundDemo');
  if (demo.hidden) return;
  const bg = manualCueBackground(cue), custom = selectedAssTypography() === 'custom';
  const sample = $('oveBackgroundSample');
  sample.textContent = (cue.text || cue.original || '').slice(0, 90);
  sample.style.color = cue.style?.color || state.globalStyle.color || '#ffffff';
  const color = bg?.mode === 'box' ? bg.color : !bg && custom && state.globalStyle.bgBox ? state.globalStyle.outlineColor : '';
  sample.style.background = color ? `${color}99` : 'transparent';
}
function syncCueAppearanceInputs(cue) {
  const supported = canEditCueAppearance(cue);
  const bg = manualCueBackground(cue);
  $('oveBackgroundMode').disabled = !supported;
  $('oveBackgroundColor').disabled = !supported;
  $('oveBackgroundMode').value = bg?.mode || 'inherit';
  $('oveBackgroundColor').value = bg?.color || state.globalStyle.outlineColor || '#000000';
  $('btnResetCuePosition').hidden = !manualCuePosition(cue);
  const note = $('oveAppearanceNotice');
  note.hidden = supported;
  note.textContent = supported ? '' : 'שינוי רקע וגרירה אינם זמינים לכתובית ריקה או לכיתוב עם תנועה, קריוקי או אפקטים מוגנים.';
}

function openOnVideoEditor(cueId = null) {
  const video = $("videoPlayer");
  let cue = cueId ? state.cues.find((c) => c.id === cueId) : findCueAtTime(video.currentTime || 0);
  if (!cue && state.cues.length) {
    // מוצא את הכתובית הקרובה ביותר לזמן הנוכחי
    const t = video.currentTime || 0;
    cue = state.cues.reduce((best, c) => (Math.abs(c.start - t) < Math.abs(best.start - t) ? c : best), state.cues[0]);
  }
  if (!cue) {
    cue = addCueAtCurrentTime(false);
  }

  state.wasPlayingBeforeEdit = !video.paused;
  if (!video.paused) video.pause();

  state.editingCueId = cue.id;
  state.editingCueSnapshot = JSON.parse(JSON.stringify(cue));
  const draft = state.editorDrafts.get(cue.id);
  if (draft) Object.assign(cue, JSON.parse(JSON.stringify(draft)));
  const idx = state.cues.findIndex((c) => c.id === cue.id);
  const st = cue.style || { bold: false, italic: false, underline: false, color: "", rotate: 0, align: 2 };
  cue.style = st;

  $("oveCueBadge").textContent = `#${idx + 1}`;
  $("oveTimeRange").textContent = `${formatSrtTime(cue.start)} → ${formatSrtTime(cue.end)}`;
  $("oveTextInput").value = cue.text || "";
  $("oveAiRunStatus").textContent = "";
  const singleProvider = $("aiProviderQuick").value;
  $("oveAiRoute").textContent = `תרגום כתובית אחת: ${aiModelLabel({provider: singleProvider, model: readModelPicker(QUICK_MODEL, singleProvider)})} · ללא גיבוי. לשינוי: בחלון תרגום AI.`;

  const origEl = $("oveOrigPreview");
  if (cue.original && cue.original !== cue.text) {
    origEl.textContent = `EN: ${cue.original}`;
    origEl.classList.remove("hidden");
  } else {
    origEl.classList.add("hidden");
  }

  document.querySelectorAll("[data-ove-toggle]").forEach((b) => {
    b.classList.toggle("active", Boolean(st[b.dataset.oveToggle]));
  });
  $("oveColorInput").value = st.color || state.globalStyle.color || "#ffffff";
  $("oveRotateRange").value = Number(st.rotate) || 0;
  $("oveRotateVal").textContent = `${Number(st.rotate) || 0}°`;
  $("oveAlignSelect").value = String(st.align || 2);

  $('oveBackgroundDemo').hidden = true;
  syncCueAppearanceInputs(cue);
  updateOveCps(cue);
  syncOveHistoryButtons(cue);
  oveQaUndo = [];
  clearOveQaPreview();
  oveQaNotice();
  $('oveQa').open = qaEditorReturn !== null;
  $('oveQaTimes').open = false;
  $('ovePlayheadTimes').hidden = !state.videoFile || protectedCue(cue, 'time', state.assDoc?.playResY);
  $('btnOveQaReturn').hidden = qaEditorReturn === null;
  renderOveQa({ resetTimes: true, openForWidth: true });
  fillOveOnceModels();
  $("onVideoEditor").classList.remove("hidden");
  $("onVideoEditor").scrollTop = 0;
  $("fullscreenCueHint").hidden = true;
  renderActiveSubtitleOnVideo();
  setTimeout(() => { if (state.editingCueId === cue.id) $("oveTextInput").focus(); }, 30);
}

function getQaOptions() {
  return { genre: $("aiContextGenre")?.value || "natural", scriptHeight: state.assDoc?.playResY, glossary: $("aiGlossaryInput")?.value || "" };
}
function readingForCue(cue) {
  const qa = getQaOptions();
  const metrics = cueReadingMetrics(cue.text, cue.end - cue.start, qa.genre);
  return { ...metrics, fast: !isPreservedRomaji(cue, qa) && metrics.cps > metrics.maxCps };
}
function updateOveCps(cue) {
  const { cps, fast } = readingForCue(cue);
  const badge = $("oveCpsBadge");
  badge.textContent = `${cps.toFixed(1)} CPS`;
  badge.className = `badge ${fast ? "badge-warn" : "badge-ok"}`;
  queueOveQa();
}

function closeOnVideoEditor(resumePlayback = false, revert = false, keepDraft = false, forcePlay = false) {
  let changed = false;
  if (state.editingCueId) {
    const current = state.cues.find((cue) => cue.id === state.editingCueId);
    if (keepDraft && current && state.editingCueSnapshot && JSON.stringify(current) !== JSON.stringify(state.editingCueSnapshot)) {
      state.editorDrafts.set(current.id, JSON.parse(JSON.stringify(current)));
    } else state.editorDrafts.delete(state.editingCueId);
  }
  if (revert && state.editingCueId && state.editingCueSnapshot) {
    const idx = state.cues.findIndex((c) => c.id === state.editingCueId);
    if (idx !== -1) state.cues[idx] = JSON.parse(JSON.stringify(state.editingCueSnapshot));
    persistAutosave(true);
  } else if (!revert && state.editingCueId && state.editingCueSnapshot) {
    const cur = state.cues.find((c) => c.id === state.editingCueId);
    if (cur && JSON.stringify(cur) !== JSON.stringify(state.editingCueSnapshot)) {
      const priorCue = state.editingCueSnapshot;
      const prevCues = state.cues.map((c) => (c.id === cur.id ? state.editingCueSnapshot : c));
      const entry = makeUndo(prevCues);
      state.undoStack.push(entry);
      // Expose a dedicated report undo only if no unrelated editor changes share this save.
      if (oveQaUndo.length && JSON.stringify(withoutOveQaChanges(cur)) === JSON.stringify(priorCue)) lastQaUndo = entry;
      if (oveQaUndo.length && qaState?.revision === subLoadRevision) {
        const textKinds = (cur.qaRestore?.text?.kinds || []).flatMap((k) => k.split('+'));
        if (textKinds.length && cur.text !== priorCue.text && qaRestoreStatus(cur).ok.includes('text')) {
          recordQaFixed([{ cueId: cur.id, kinds: textKinds, proposed: cur.text }]);
        }
        if (cur.end !== priorCue.end && qaRestoreStatus(cur).ok.includes('time') && cur.qaRestore?.time?.kinds.includes('overlap')) {
          const previous = analyzeSubtitlesQa(prevCues, getQaOptions());
          const peers = previous.issues.filter((row) => row.findings.some((f) => f.kind === 'overlap' && f.withId === cur.id)).map((row) => row.cueId);
          recordQaFixed([{ cueId: cur.id, kinds: ['overlap'], peers, newEnd: cur.end }]);
        }
      }
      if (state.undoStack.length > 40) state.undoStack.shift();
      state.redoStack = [];
      updateUndoButtons();
      state.cues.sort((a, b) => a.start - b.start);
      changed = true;
    }
  }
  $("onVideoEditor").classList.add("hidden");
  $("fullscreenCueHint").hidden = false;
  state.editingCueId = null;
  state.editingCueSnapshot = null;
  if (changed) persistAutosave(true);
  qaEditorReturn = null;
  clearTimeout(oveQaTimer);
  renderActiveSubtitleOnVideo();
  if (drawerVisible()) renderDrawerList();
  if (resumePlayback && (forcePlay || state.wasPlayingBeforeEdit) && state.videoFile) {
    $("videoPlayer").play().catch(() => showToast("לא ניתן להמשיך בניגון. לחץ שוב על נגן.", "error"));
  }
}

function addCueAtCurrentTime(openEditor = true) {
  const t = Number(($("videoPlayer").currentTime || 0).toFixed(2));
  pushUndo();
  const cue = createEmptyCue(t, t + 3, "", "");
  state.cues.push(cue);
  state.cues.sort((a, b) => a.start - b.start);
  persistAutosave();
  refreshAllViews();
  if (openEditor) openOnVideoEditor(cue.id);
  return cue;
}

// =========================================================================
// 📋 חלון הצד (רשימת כתוביות לפי זמן — סגור כברירת מחדל)
// =========================================================================
function drawerVisible() {
  return state.drawerOpen || $("fullscreenSubtitleDialog").open;
}

function setDrawerOpen(open) {
  state.drawerOpen = Boolean(open);
  $("subtitleDrawer").classList.toggle("closed", !drawerVisible());
  $("btnToggleDrawer").classList.toggle("is-open", state.drawerOpen);
  if (state.drawerOpen) {
    renderDrawerList();
    highlightActiveDrawerCue();
  }
}

const groupIds = new Set();
let groupMode = false;
function syncGroupBar() {
  $('groupBar').hidden = !groupMode;
  $('btnGroupSelect').setAttribute('aria-pressed', String(groupMode));
  if (groupIds.size) { const ids = new Set(state.cues.map(cue => cue.id)); for (const id of groupIds) if (!ids.has(id)) groupIds.delete(id); }
  $('groupCount').textContent = `${groupIds.size} שורות נבחרו (גם אם אינן מוצגות בסינון)`;
  $('btnGroupFrom').disabled = groupIds.size !== 1;
  $('btnGroupStyle').disabled = groupIds.size < 2;
}
function renderDrawerList() {
  renderCornerSubtitleStatus();
  $("cueCountBadge").textContent = String(state.cues.length);
  $("drawerSummaryBadge").textContent = `${state.cues.length} שורות`;
  if (!drawerVisible()) return;
  syncGroupBar();

  const listEl = $("drawerCueList");
  const q = ($("drawerSearchInput")?.value || "").trim().toLowerCase();
  // Filter by translating model (1.8.55), options rebuilt from provenance.
  const filterSel = $("drawerFilterSel");
  if (filterSel) {
    const current = filterSel.value || "all";
    const modelOptions = modelProvenanceCounts().map(([label, n]) =>
      `<option value="model:${escapeHtml(label)}">🤖 ${escapeHtml(label)} (${n})</option>`).join("");
    const wanted = `<option value="all">הכל</option><option value="untranslated">טרם תורגם</option><option value="qa">בעיות QA</option><option value="styled">מעוצב מיוחד</option>${modelOptions}`;
    if (filterSel.innerHTML !== wanted) { filterSel.innerHTML = wanted; filterSel.value = [...filterSel.options].some((o) => o.value === current) ? current : "all"; }
  }
  const filter = filterSel?.value || "all";
  const qa = getQaOptions();
  const translationOpts = filter === "untranslated" ? { ...qa, onlyUntranslated: true, preservedRomaji: findPreservedRomaji(state.cues, qa) } : null;
  const flagged = filter === "qa" ? new Set(analyzeSubtitlesQa(committedCues(), qa).issues.map((issue) => issue.cueId)) : null;

  const filtered = state.cues
    .map((c, idx) => ({ c, idx }))
    .filter(({ c, idx }) => {
      if (q && !(c.text + " " + c.original).toLowerCase().includes(q)) return false;
      if (filter === "untranslated") return isAiTranslationTarget(c, translationOpts);
      if (filter === "styled") return Boolean(c.style?.italic || c.style?.bold || c.style?.rotate || c.style?.color || (c.style?.align && c.style.align !== 2));
      if (filter === "qa") return flagged.has(c.id);
      if (filter.startsWith("model:")) return (cueProvenance(c).translator || "לא ידוע (לפני 1.8.55)") === filter.slice(6);
      return true;
    });

  if (!filtered.length) {
    listEl.innerHTML = `<div class="empty-drawer">אין שורות תואמות לחיפוש / לסינון הנוכחי.</div>`;
    return;
  }

  // Same one-shot translation choices as the on-video/fullscreen editor.
  const { opts: onceOpts, current: onceCurrent } = onceModelOptions();
  const onceOptionsHtml = onceOpts.map((o) => `<option value="${escapeHtml(o.value)}"${o.value === onceCurrent ? " selected" : ""}>${escapeHtml(o.label)}</option>`).join("");

  listEl.innerHTML = filtered.map(({ c, idx }) => {
    const { cps, fast } = readingForCue(c);
    const styleBadges = [
      c.style?.bold ? "B" : "",
      c.style?.italic ? "I" : "",
      c.style?.rotate ? `${c.style.rotate}°` : "",
      c.style?.color ? "🎨" : ""
    ].filter(Boolean).join(" ");

    const safeId = escapeHtml(c.id);
    return `
      <div class="cue-card ${c.id === state.activeCueId ? "is-active" : ""}" data-cue-id="${safeId}">
        <div class="cue-card-head">
          <div style="display:flex;align-items:center;gap:5px;">
            ${groupMode ? `<input type="checkbox" data-group-cue="${safeId}" aria-label="בחר שורה ${idx + 1}"${groupIds.has(c.id) ? " checked" : ""}>` : ""}
            <button type="button" class="btn btn-xs btn-glass" data-jump-cue="${safeId}" title="קפוץ לנקודת הזמן בסרטון">▶ #${idx + 1}</button>
            <span class="badge ${fast ? "badge-warn" : ""}">${cps.toFixed(1)} CPS</span>
            ${styleBadges ? `<span class="badge badge-accent">${escapeHtml(styleBadges)}</span>` : ""}
            ${cueProvenance(c).translator ? `<span class="badge" title="המודל שתרגם את השורה${cueProvenance(c).qaFixer ? ` · תוקן בבקרת איכות על ידי ${escapeHtml(cueProvenance(c).qaFixer)}` : ""}">🤖 ${escapeHtml(cueProvenance(c).translator)}${cueProvenance(c).qaFixer ? " · תוקן QA" : ""}</span>` : ""}
          </div>
          <div class="cue-time-inputs">
            <input type="text" class="cue-time-inp" aria-label="זמן התחלה, שורה ${idx + 1}" data-time-start="${safeId}" value="${formatSrtTime(c.start)}" />
            <span>→</span>
            <input type="text" class="cue-time-inp" aria-label="זמן סיום, שורה ${idx + 1}" data-time-end="${safeId}" value="${formatSrtTime(c.end)}" />
          </div>
        </div>
        ${c.original ? `<div class="cue-orig">${escapeHtml(c.original)}</div>` : ""}
        <textarea class="cue-edit-area" rows="2" dir="rtl" aria-label="טקסט כתובית, שורה ${idx + 1}" data-edit-text="${safeId}">${escapeHtml(c.text || "")}</textarea>
        <div class="cue-once-row">
          <select class="input-glass cue-once-model" dir="ltr" data-once-model="${safeId}" title="בחר מודל לתרגום חד-פעמי של השורה, בלי לשנות את ברירת המחדל">${onceOptionsHtml}</select>
          <button type="button" class="btn btn-xs btn-glass" data-ai-once="${safeId}" title="תרגם את השורה במודל שנבחר כאן בלבד, ללא גיבוי ובלי לשנות הגדרות">✨ תרגם במודל זה</button>
          <button type="button" class="btn btn-xs btn-glass" data-restore-prev="${safeId}" title="שחזר את התרגום הקודם של השורה, אם קיים"${previousAiTranslation(c) ? "" : " disabled"}>↩️ תרגום קודם</button>
          <button type="button" class="btn btn-xs btn-glass" data-revert-source="${safeId}" title="החזר לשורה את טקסט המקור האנגלי"${c.original && c.original !== c.text ? "" : " disabled"}>🇬🇧 חזרה למקור</button>
        </div>
        <div class="cue-card-foot">
          <div style="display:flex;gap:4px;">
            <button type="button" class="btn btn-xs btn-glass" data-open-ove="${safeId}" title="ערוך על הווידאו ועצב סגנון">🎨 ערוך/עצב</button>
            <button type="button" class="btn btn-xs btn-primary" data-ai-single="${safeId}" title="תרגם כתובית אחת עם המנוע שנבחר ידנית, ללא גיבוי">✨ AI</button>
            <button type="button" class="btn btn-xs btn-glass" data-split-cue="${safeId}" title="פצל לשתי שורות">✂️</button>
            <button type="button" class="btn btn-xs btn-glass" data-merge-cue="${safeId}" title="אחד עם השורה הבאה">🔗</button>
          </div>
          <button type="button" class="btn btn-xs btn-danger" data-del-cue="${safeId}" title="מחק שורה">🗑️</button>
        </div>
      </div>
    `;
  }).join("");
}

function bindDrawerDelegation() {
  const listEl = $("drawerCueList");
  if (!listEl || listEl.dataset.delegated) return;
  listEl.dataset.delegated = "1";
  listEl.addEventListener('change', (event) => {
    const row = event.target.closest('[data-group-cue]');
    if (!row || !groupMode) return;
    if (row.checked) groupIds.add(row.dataset.groupCue); else groupIds.delete(row.dataset.groupCue);
    syncGroupBar();
  });

  listEl.addEventListener("click", (e) => {
    const jump = e.target.closest("[data-jump-cue]");
    if (jump) {
      const c = state.cues.find((x) => x.id === jump.dataset.jumpCue);
      if (c) { $("videoPlayer").currentTime = c.start + 0.02; renderActiveSubtitleOnVideo(); }
      return;
    }
    const ove = e.target.closest("[data-open-ove]");
    if (ove) {
      const c = state.cues.find((x) => x.id === ove.dataset.openOve);
      if (c) {
        if ($("fullscreenSubtitleDialog").open && state.editingCueId) closeOnVideoEditor(false, true, true);
        $("videoPlayer").currentTime = c.start + 0.05;
        openOnVideoEditor(c.id);
      }
      return;
    }
    const aiBtn = e.target.closest("[data-ai-single]");
    if (aiBtn) { translateSingleCueById(aiBtn.dataset.aiSingle, aiBtn); return; }

    const onceBtn = e.target.closest("[data-ai-once]");
    if (onceBtn) {
      const id = onceBtn.dataset.aiOnce;
      const sel = listEl.querySelector(`[data-once-model="${CSS.escape(String(id))}"]`);
      const [provider, model = ""] = (sel?.value || "|").split("|");
      const settings = loadAiSettings();
      let config;
      try {
        config = resolveAiConfig({ ...settings, [`${provider}Model`]: model }, provider);
        validateAiConfig(config);
      } catch (err) { return showToast(err.message, "error"); }
      if (provider !== settings.provider
          && !confirm(`לשלוח את השורה הזו, עם הקשר קרוב, כותרת ומילון ל-${AI_LABELS[provider]} לתרגום חד-פעמי? הספק, המודל וסדר הגיבוי השמורים לא ישתנו.`)) return;
      translateSingleCueById(id, onceBtn, config);
      return;
    }

    const restoreBtn = e.target.closest("[data-restore-prev]");
    if (restoreBtn) {
      const cue = state.cues.find((x) => x.id === restoreBtn.dataset.restorePrev);
      if (!cue || !previousAiTranslation(cue)) return showToast("אין תרגום קודם שמור לשורה זו.", "info");
      pushUndo();
      restorePreviousAiTranslation(cue);
      persistAutosave(); refreshAllViews();
      showToast("התרגום הקודם שוחזר.", "info");
      return;
    }

    const revertBtn = e.target.closest("[data-revert-source]");
    if (revertBtn) {
      const cue = state.cues.find((x) => x.id === revertBtn.dataset.revertSource);
      if (!cue?.original || cue.original === cue.text) return showToast("אין טקסט מקור אנגלי נפרד לשורה זו.", "info");
      pushUndo();
      setManualCueText(cue, cue.original);
      persistAutosave(); refreshAllViews();
      showToast("השורה חזרה לטקסט המקור.", "info");
      return;
    }

    const splitBtn = e.target.closest("[data-split-cue]");
    if (splitBtn) {
      const idx = state.cues.findIndex((x) => x.id === splitBtn.dataset.splitCue);
      if (idx === -1) return;
      pushUndo();
      const c = state.cues[idx];
      const mid = Number(((c.start + c.end) / 2).toFixed(3));
      const lines = (c.text || "").split("\n");
      const firstTxt = lines.length > 1 ? lines[0] : c.text;
      const secondTxt = lines.length > 1 ? lines.slice(1).join("\n") : "";
      const copy = { ...JSON.parse(JSON.stringify(c)), id: uid("cue"), start: mid, text: secondTxt };
      delete copy.aiTranslation;
      delete c.aiTranslation;
      c.end = mid; c.text = firstTxt;
      state.cues.splice(idx + 1, 0, copy);
      persistAutosave(); refreshAllViews();
      showToast("✂️ השורה פוצלה לשתיים", "info");
      return;
    }

    const mergeBtn = e.target.closest("[data-merge-cue]");
    if (mergeBtn) {
      const idx = state.cues.findIndex((x) => x.id === mergeBtn.dataset.mergeCue);
      if (idx === -1 || idx >= state.cues.length - 1) return showToast("אין שורה נוספת לאיחוד", "info");
      pushUndo();
      const cur = state.cues[idx];
      const nxt = state.cues[idx + 1];
      cur.end = Math.max(cur.end, nxt.end);
      cur.text = [cur.text, nxt.text].filter(Boolean).join("\n");
      if (cur.original || nxt.original) cur.original = [cur.original, nxt.original].filter(Boolean).join("\n");
      state.cues.splice(idx + 1, 1);
      persistAutosave(); refreshAllViews();
      showToast("🔗 השורות אוחדו בהצלחה", "info");
      return;
    }

    const delBtn = e.target.closest("[data-del-cue]");
    if (delBtn) {
      pushUndo();
      state.cues = state.cues.filter((x) => x.id !== delBtn.dataset.delCue);
      persistAutosave(); refreshAllViews();
      showToast("🗑️ השורה נמחקה", "info");
    }
  });

  listEl.addEventListener("focusin", (e) => {
    const ta = e.target.closest("[data-edit-text]");
    if (!ta) return;
    ta.dataset.before = ta.value;
    const cue = state.cues.find((c) => c.id === ta.dataset.editText);
    ta.dataset.aiBefore = cue?.aiTranslation ? JSON.stringify(cue.aiTranslation) : "";
  });

  listEl.addEventListener("input", (e) => {
    const ta = e.target.closest("[data-edit-text]");
    if (!ta) return;
    const c = state.cues.find((x) => x.id === ta.dataset.editText);
    if (!c) return;
    setManualCueText(c, ta.value);
    const card = ta.closest(".cue-card");
    const cpsEl = card?.querySelector(".cue-card-head .badge");
    if (cpsEl) {
      const { cps, fast } = readingForCue(c);
      cpsEl.textContent = `${cps.toFixed(1)} CPS`;
      cpsEl.classList.toggle("badge-warn", fast);
    }
    persistAutosave();
    if (c.id === state.activeCueId) renderActiveSubtitleOnVideo();
  });

  listEl.addEventListener("focusout", (e) => {
    const ta = e.target.closest("[data-edit-text]");
    if (!ta || ta.dataset.before === undefined || ta.dataset.before === ta.value) return;
    const prevVal = ta.dataset.before;
    const id = ta.dataset.editText;
    const aiTranslation = ta.dataset.aiBefore ? JSON.parse(ta.dataset.aiBefore) : undefined;
    state.undoStack.push(makeUndo(committedCues().map((x) => (x.id === id ? { ...x, text: prevVal, aiTranslation } : x))));
    if (state.undoStack.length > 40) state.undoStack.shift();
    state.redoStack = [];
    updateUndoButtons();
  });

  listEl.addEventListener("change", (e) => {
    const inp = e.target.closest("[data-time-start], [data-time-end]");
    if (!inp) return;
    const isStart = Boolean(inp.dataset.timeStart);
    const id = inp.dataset.timeStart || inp.dataset.timeEnd;
    const c = state.cues.find((x) => x.id === id);
    if (!c) return;
    pushUndo();
    const sec = parseTimeToSec(inp.value);
    if (isStart) c.start = Math.max(0, Math.min(sec, c.end - 0.1));
    else c.end = Math.max(c.start + 0.1, sec);
    state.cues.sort((a, b) => a.start - b.start);
    persistAutosave(); refreshAllViews();
  });
}

function highlightActiveDrawerCue() {
  const listEl = $("drawerCueList");
  listEl.querySelectorAll(".cue-card.is-active").forEach((el) => el.classList.remove("is-active"));
  if (!state.activeCueId) return;
  const activeEl = listEl.querySelector(`.cue-card[data-cue-id="${CSS.escape(String(state.activeCueId))}"]`);
  if (activeEl) {
    activeEl.classList.add("is-active");
    if (state.autoFollow && document.activeElement?.closest(".cue-card") !== activeEl) {
      activeEl.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }
}

function refreshAllViews() {
  renderCornerSubtitleStatus();
  renderModelProvenance();
  $("cueCountBadge").textContent = String(state.cues.length);
  renderActiveSubtitleOnVideo();
  if (drawerVisible()) renderDrawerList();
  updateAiResetButton();
}

// =========================================================================
// ✨ תרגום AI (שורה בודדת + תרגום מלא באצוות עם חלון הקשר)
// =========================================================================
const QUICK_MODEL = { row: "aiQuickModelRow", select: "aiModelQuick", custom: "aiModelCustom", customLabel: "aiModelCustomLabel", notice: "aiQuickNotice", search: "aiModelSearch" };
const CUSTOM_MODEL = "__custom__";

// קטלוג מודלים חי מהספקים, ל-5 דקות. בחירה מקטלוג אינה מוסיפה מודל לגיבוי האוטומטי.
const modelCatalog = {};
const CATALOG_TTL = 5 * 60 * 1000;
const catalogFor = (provider) => {
  const entry = modelCatalog[provider];
  return entry && Date.now() - entry.fetchedAt < CATALOG_TTL ? entry : null;
};

function readModelPicker(picker, provider) {
  const value = $(picker.select).value;
  return provider === "local" ? "" : value === CUSTOM_MODEL ? $(picker.custom).value.trim() : value;
}

function modelOptionLabel(provider, entry) {
  const id = entry.id;
  return (AI_MODELS[provider] || []).includes(id) ? `${id}  ★` : id;
}

function redrawModelPicker(picker, provider, model, filter = "") {
  const select = $(picker.select), custom = $(picker.custom);
  const catalog = catalogFor(provider);
  const builtIn = (AI_MODELS[provider] || []).map((id) => catalog?.models.find((m) => m.id === id) || { id, free: null });
  const source = catalog?.models ?? builtIn;
  const query = String(filter || "").trim().toLowerCase();
  const shown = query ? source.filter((m) => m.id.toLowerCase().includes(query) || String(m.label || "").toLowerCase().includes(query)) : source.slice();
  // סינון החיפוש לעולם לא מעלים את הבחירה הנוכחית
  if (model && source.some((m) => m.id === model) && !shown.some((m) => m.id === model)) {
    shown.unshift(source.find((m) => m.id === model));
  }
  $(picker.row).classList.toggle("hidden", provider === "local");
  $("btnLoadModelsQuick").hidden = isTabKeyProvider(provider);
  const options = shown.map((m) => new Option(modelOptionLabel(provider, m), m.id));
  if (provider !== "classic" && !isTabKeyProvider(provider)) options.push(new Option("מזהה מותאם אישית (למתקדמים)…", CUSTOM_MODEL));
  select.replaceChildren(...options);
  const ids = source.map((m) => m.id);
  select.value = shown.some((m) => m.id === model) ? model : (model && !ids.includes(model) ? CUSTOM_MODEL : (shown[0]?.id ?? CUSTOM_MODEL));
  custom.value = model && !ids.includes(model) ? model : "";
  updateModelNotice(picker, provider);
}

function updateModelNotice(picker, provider) {
  const isCustom = $(picker.select).value === CUSTOM_MODEL && provider !== "local";
  $(picker.custom).classList.toggle("hidden", !isCustom);
  $(picker.customLabel).classList.toggle("hidden", !isCustom);
  const model = readModelPicker(picker, provider);
  const catalog = catalogFor(provider);
  const detail = provider !== "local" && model && catalog && !catalog.models.some((m) => m.id === model)
    ? "המודל אינו מופיע בקטלוג הנוכחי ולא יישלחו אליו כתוביות. " : "";
  $(picker.notice).textContent = aiSelectionNotice({ provider, model })
    || `${detail}${Object.hasOwn(MODEL_NOTES, model) ? MODEL_NOTES[model] : ""}`.trim()
    || (isCustom && !model ? "הזן מזהה מקטלוג הספק, ללא תוספות. המזהה יאומת לפני השליחה." : "");
}

// טעינת קטלוג המודלים הרשמי של הספק. כשל משאיר את הרשימה המובנית ומציג סיבה קצרה ומוגבלת.
async function loadModelCatalog(provider, { force = false } = {}) {
  const say = (msg) => { if ($("aiProviderQuick").value === provider) $("aiCatalogStatus").textContent = msg; };
  if (!force && catalogFor(provider)) {
    say("הקטלוג כבר נטען. הגישה תלויה במכסה ובהגדרות הספק.");
    return;
  }
  say("טוען את קטלוג הספק, בלי לשלוח מפתח או כתוביות…");
  try {
    const result = await fetchProviderModels(provider, undefined, { force });
    modelCatalog[provider] = result;
    if (provider === $("aiCompareProvider").value) $("aiCompareModelsList").replaceChildren(...result.models.map(({id}) => new Option(id, id)));
    say(result.curated ? "מוצגת רשימת המודלים המובנית. הזכאות והמכסה תלויות בחשבון שלך." : `נטענו ${result.models.length} מודלים מקטלוג המסלול החינמי. הגישה תלויה במכסה.`);
  } catch (err) {
    delete modelCatalog[provider];
    say(err?.status === 403 ? err.message : "לא ניתן לאמת את קטלוג הספק. הרשימה המובנית מוצגת, אבל כתוביות לא יישלחו בלי קטלוג תקין.");
  }
  const quickProvider = $("aiProviderQuick")?.value;
  if (quickProvider === provider) {
    redrawModelPicker(QUICK_MODEL, provider, readModelPicker(QUICK_MODEL, provider), $(QUICK_MODEL.search)?.value);
    syncProviderAccess(provider);
  }
  renderMoreModels();
}

// Per-run provider approvals. The checkbox list at the top of the AI window
// is the consent record for a run: only checked providers may receive
// subtitles, switching between them is automatic, and only missing lines
// continue. Choices live in memory for this tab session, so resuming after
// a stop does not ask again, and nothing is silently pre-approved beyond
// the primary route (or every ready route when the user previously turned
// on "pre-check additional providers").
const approvalChoices = new Map();
const approvalTouched = new Set();
// Approval choices persist locally so reopening the site keeps the user's
// last selection; the checkboxes stay visible and revocable every run.
const APPROVALS_KEY = "meir_substudio_approvals_v1";
try {
  const savedApprovals = JSON.parse(localStorage.getItem(APPROVALS_KEY) || "{}");
  for (const [provider, value] of Object.entries(savedApprovals || {}))
    if (typeof value === "boolean") { approvalTouched.add(provider); approvalChoices.set(provider, value); }
  // 1.8.54: a saved Classic approval migrates to Quest (same model).
  if (approvalChoices.get("classic") === true && !approvalTouched.has("pollinations")) {
    approvalTouched.add("pollinations"); approvalChoices.set("pollinations", true);
  }
} catch {}
function persistApprovals() {
  try { localStorage.setItem(APPROVALS_KEY, JSON.stringify(Object.fromEntries(approvalChoices))); } catch {}
}
function setApprovalChoice(provider, value) {
  approvalTouched.add(provider);
  approvalChoices.set(provider, value);
  persistApprovals();
}
const failedProviders = new Set();
const failedRoutes = new Set(); // provider:model, for failures that are specific to one model
// Session memory of why a provider failed, so a resume never blindly
// retries a provider whose quota/access already failed in this tab.
// Hard failures make the provider unavailable until the user explicitly
// re-enables it; soft failures (timeout/network/bad reply) stay retryable
// but are tried after providers that have not failed.
const providerFailures = new Map();
const HARD_FAILURES = new Set(["auth", "billing", "account_quota", "direct_quota", "free_key", "catalog", "provider_cooldown"]);
function recordProviderFailure(provider, failure, reason, extra = {}) {
  if (!provider || failure === "route_revoked") return;
  const hard = HARD_FAILURES.has(failure);
  const prev = providerFailures.get(provider);
  if (prev?.hard && !hard) return;
  providerFailures.set(provider, { failure, reason, hard, at: Date.now(),
    resetAtMs: extra.resetAtMs || 0, status: extra.status || 0, model: extra.model || "" });
  recordRouteFailure(provider, extra.model || "", { kind: failure, message: reason,
    status: extra.status || 0, resetAtMs: extra.resetAtMs || 0 });
  failedProviders.add(provider);
}
// Exact, actionable next step for every failure kind the runner records.
function failureSolution(failure, provider) {
  const label = AI_LABELS[provider] || provider;
  const solutions = {
    auth: `הפתרון: בדוק שהמפתח של ${label} נכון ופעיל, או החלף אותו במפתח חינמי חדש. עד אז אשר ספק אחר כדי להמשיך עכשיו.`,
    billing: `הפתרון: החשבון ב-${label} דורש חיוב, והאתר חינם בלבד. אשר ספק חינמי אחר, או הוסף מפתח חינמי ל-Cohere, Gemini, OpenRouter או GroqCloud.`,
    account_quota: `הפתרון: מכסת החשבון ב-${label} נוצלה. המתן לחידוש המכסה אצל הספק (ההמשך האוטומטי בחידוש כבר פעיל), או אשר ספק אחר כדי להמשיך עכשיו מהשורות החסרות.`,
    direct_quota: `הפתרון: המכסה החינמית ב-${label} נוצלה. המתן לחידוש, או אשר ספק אחר כדי להמשיך עכשיו מהשורות החסרות.`,
    free_key: `הפתרון: המפתח של ${label} אינו במסלול חינמי מאושר. החלף אותו במפתח חינמי, או אשר ספק אחר.`,
    catalog: `הפתרון: המודל אינו זמין עוד בקטלוג החינמי של ${label}. בחר מודל אחר של הספק או אשר ספק אחר; ההרצה כבר מנסה מודלים חינמיים נוספים של אותו ספק.`,
    provider_cooldown: `הפתרון: ${label} ביקש להמתין לפני בקשה נוספת. אשר ספק אחר כדי להמשיך עכשיו, או נסה שוב אחרי זמן ההמתנה שהספק ציין.`,
    ovh_long_quota: "הפתרון: מכסת המודל האנונימית ב-OVHcloud נוצלה. ההרצה מנסה מודל חינמי אחר של OVHcloud; אם גם הוא במכסה, אשר ספק אחר או הוסף מפתח חינמי ל-Gemini.",
    ratelimit: `הפתרון: ${label} הגביל את קצב הבקשות. ההרצה ממתינה לפי הוראת הספק ומנסה שוב פעם אחת; אם זה חוזר, אשר ספק אחר או הקטן את גודל האצווה.`,
    server: `הפתרון: תקלה זמנית אצל ${label}. נסה שוב מאוחר יותר או אשר ספק אחר כדי להמשיך עכשיו.`,
    network: `הפתרון: לא הושג חיבור ל-${label}. בדוק את החיבור לאינטרנט, או אשר ספק אחר.`,
    timeout: `הפתרון: ${label} לא ענה בזמן. ההרצה מפצלת לקבוצות קטנות יותר; אם זה חוזר, הקטן את גודל האצווה או אשר ספק אחר.`,
    bad_reply: `הפתרון: ${label} החזיר תשובה שלא עברה בדיקת תקינות, ולכן לא נשמרה. נסה שוב או אשר ספק אחר; שורות שכבר תורגמו לא נפגעו.`,
    model_backoff: `הפתרון: המודל דחה את המזהה לאחרונה ומדולג זמנית. בחר מודל אחר או אשר ספק אחר.`,
  };
  return solutions[failure] || `הפתרון: אשר ספק מוכן אחר כדי להמשיך עכשיו מהשורות החסרות, או נסה שוב מאוחר יותר.`;
}
function clearProviderFailure(provider) {
  providerFailures.delete(provider);
  failedProviders.delete(provider);
}
let primaryActionMode = "start";

function approvalCandidates(settings = loadAiSettings(), opts = getCurrentAiTranslateOpts()) {
  const order = sanitizeModelOrder(settings.modelOrder);
  const sequence = [...new Set(opts.rankedMode
    ? [...order.map((row) => row.provider), opts.provider, ...AI_CLOUD_PROVIDERS, "local"]
    : [opts.provider, ...order.map((row) => row.provider), ...AI_CLOUD_PROVIDERS, "local"])];
  return sequence.filter(Boolean).map((provider) => {
    const rows = order.filter((row) => row.provider === provider);
    let models;
    if (provider === "local") models = [""];
    else if (opts.rankedMode && rows.length) models = rows.map((row) => row.model);
    else if (provider === opts.provider) models = [readModelPicker(QUICK_MODEL, provider) || settings[`${provider}Model`]];
    else if (rows.length) models = rows.map((row) => row.model);
    else models = [settings[`${provider}Model`]];
    if (provider !== "local" && provider !== "classic")
      models = [...new Set([...models, ...(AI_MODELS[provider] || [])])];
    models = [...new Set(models.filter((model) => provider === "local" || model))];
    let status = "ready", reason = "";
    if (provider === "classic") {
      status = "unavailable";
      reason = "לא זמין לתרגום כתוביות כרגע: הספק דוחה את המודל (HTTP 400). אפשר רק בדיקת דוגמה, ולכן הוא לא יופעל בהרצה.";
    } else if (provider === "local") {
      if (!globalThis.Translator?.create) { status = "unavailable"; reason = "הדפדפן הזה לא מציע תרגום מקומי."; }
      else reason = "הכתוביות לא נשלחות לשום ספק. אם חבילת השפה לא מוכנה, הכן אותה קודם בבדיקת מודל יחיד.";
    } else if (providerCoolingDown(provider)) {
      status = "unavailable";
      reason = "הספק ביקש להמתין לפני בקשה נוספת. אפשר לבחור ספק אחר או לנסות שוב מאוחר יותר.";
    } else if (providerFailures.get(provider)?.hard) {
      status = "unavailable";
      reason = `${providerFailures.get(provider).reason} ${failureSolution(providerFailures.get(provider).failure, provider)} הספק לא ינוסה שוב בכרטיסייה זו עד שתלחץ ״נסה שוב בכל זאת״.`;
    } else {
      const checks = models.map((model) => {
        const config = resolveAiConfig({ ...settings, [`${provider}Model`]: model }, provider);
        try {
          validateAiConfig(config);
          const limit = aiRouteLimit(config);
          if (limit) return { model, kind: "unavailable", reason: limit };
          if (modelTemporarilyUnavailable(provider, model)) return { model, kind: "unavailable", reason: "המודל דחה את המזהה לאחרונה ומדולג זמנית בכרטיסייה זו." };
          return { model, kind: "ready", reason: "" };
        } catch (err) {
          return { model, kind: Object.hasOwn(AI_KEY_LINKS, provider) && !config.key ? "key" : "unavailable", reason: err.message };
        }
      });
      const ready = checks.find((check) => check.kind === "ready");
      if (!ready) {
        status = checks.some((check) => check.kind === "key") ? "key" : "unavailable";
        reason = checks[0]?.reason || "";
      } else if (providerFailures.has(provider)) reason = `נכשל בהרצה האחרונה: ${providerFailures.get(provider).reason} ${failureSolution(providerFailures.get(provider).failure, provider)} אפשר לנסות שוב; הוא ינוסה אחרי ספקים שלא נכשלו, ובקבוצות קטנות יותר.`;
      else if (provider === "openrouter") reason = "מפתח שמור. דוגמה מוצלחת לא מבטיחה מכסה לכל הקובץ.";
      else if (provider === "ovh") reason = "ללא מפתח, אבל מוגבל מאוד; עלול להיעצר במכסה באמצע הקובץ.";
      else if (Object.hasOwn(AI_KEY_LINKS, provider)) reason = "מפתח שמור לספק הזה.";
    }
    return { provider, models, status, reason, failure: providerFailures.get(provider) || null,
      inOrder: rows.length > 0, isPicker: provider === opts.provider,
      isFirst: opts.rankedMode && order[0]?.provider === provider };
  });
}

function defaultApproval(candidate, settings, opts, candidates = []) {
  if (candidate.status !== "ready") return false;
  if (candidate.provider === "local") return settings.localLast || (!opts.rankedMode && opts.provider === "local");
  if (settings.crossCloudV182) return candidate.provider !== "classic";
  const primary = opts.rankedMode ? sanitizeModelOrder(settings.modelOrder)[0]?.provider : opts.provider;
  if (candidate.provider === primary) return true;
  // Quality-first order can start with a provider that has no key yet.
  // Pre-check the first ready provider in the order instead of leaving
  // the run with nothing approved; the checkbox stays visible and the
  // user can uncheck it before starting.
  if (!opts.rankedMode) return false;
  const primaryCandidate = candidates.find((c) => c.provider === primary);
  if (primaryCandidate?.status !== "key") return false;
  const firstReady = candidates.find((c) => c.status === "ready" && c.provider !== "local" && (c.inOrder || c.isPicker));
  return candidate === firstReady;
}

function currentApprovals(settings = loadAiSettings(), opts = getCurrentAiTranslateOpts()) {
  const approved = new Set();
  const candidates = approvalCandidates(settings, opts);
  for (const candidate of candidates) {
    const checked = approvalTouched.has(candidate.provider)
      ? approvalChoices.get(candidate.provider) === true
      : defaultApproval(candidate, settings, opts, candidates);
    if (checked && candidate.status === "ready") approved.add(candidate.provider);
  }
  return approved;
}

// Live checkbox state, so unchecking a provider mid-run revokes it before
// the next batch is sent.
function liveApprovals(fallback) {
  const boxes = document.querySelectorAll("[data-approval-provider]");
  if (!boxes.length) return fallback;
  const approved = new Set();
  for (const box of boxes) if (box.checked && !box.disabled) approved.add(box.dataset.approvalProvider);
  return approved;
}

function aiPlan(settings = loadAiSettings(), opts = getCurrentAiTranslateOpts(), approvedProviders = currentApprovals(settings, opts)) {
  let steps = opts.rankedMode
    ? buildRankedTranslationPlan(settings, { approvedProviders })
    : buildTranslationPlan(settings, { provider: opts.provider, model: readModelPicker(QUICK_MODEL, opts.provider) || undefined,
        autoFallback: opts.autoFallback, approvedProviders });
  if (opts.rankedMode) {
    // An approved provider that is not in the saved order (for example the
    // one selected in the picker) still joins this run, after the saved
    // order, instead of leaving the run stuck behind a paused first row.
    const represented = new Set(steps.map((step) => step.provider));
    for (const candidate of approvalCandidates(settings, opts)) {
      if (represented.has(candidate.provider)) continue;
      if (!approvedProviders.has(candidate.provider) && !candidate.isPicker) continue;
      for (const model of candidate.models) {
        const config = resolveAiConfig({ ...settings, [`${candidate.provider}Model`]: model }, candidate.provider);
        const step = { provider: candidate.provider, model, label: aiModelLabel(config),
          note: approvedProviders.has(candidate.provider) ? "מאושר להרצה · מהבורר" : "בבורר, אבל לא אושר להרצה" };
        if (!approvedProviders.has(candidate.provider)) { step.skipped = "לא אישרת את הספק הזה להרצה הזו"; step.blockedKind = "approval"; }
        else {
          try { validateAiConfig(config); } catch (err) {
            step.skipped = err.message;
            step.blockedKind = Object.hasOwn(AI_KEY_LINKS, candidate.provider) && !config.key ? "key" : "unavailable";
          }
        }
        steps.push(step);
      }
    }
  }
  if (opts.autoFallback) {
    // Approving a provider approves ALL its free models in this run, and
    // failover prefers the SAME model on another approved provider before
    // dropping to a different model (quota on one provider must not lose
    // the model, and name/gender/style stay consistent).
    const expanded = [], seen = new Set();
    const pushStep = (provider, model, note) => {
      const id = `${provider}:${model}`;
      if (seen.has(id) || !approvedProviders.has(provider)) return;
      const config = resolveAiConfig({ ...settings, [`${provider}Model`]: model }, provider);
      try { validateAiConfig(config); } catch { return; }
      if (aiRouteLimit(config) || modelTemporarilyUnavailable(provider, model)) return;
      seen.add(id);
      expanded.push({ provider, model, label: aiModelLabel(config), note });
    };
    const explicit = new Set(steps.map((step) => `${step.provider}:${step.model}`));
    for (const step of steps) {
      if (!seen.has(`${step.provider}:${step.model}`)) { seen.add(`${step.provider}:${step.model}`); expanded.push(step); }
      if (step.skipped || !approvedProviders.has(step.provider) || step.provider === "local") continue;
      for (const route of sameModelRoutes(step.provider, step.model))
        if (!explicit.has(`${route.provider}:${route.model}`))
          pushStep(route.provider, route.model, "אותו מודל אצל ספק מאושר אחר · עדיפות לאותו מודל");
    }
    // Remaining free models of approved providers, quality-sorted, after
    // every explicit step so they never preempt the chosen order.
    for (const step of steps) {
      if (step.skipped || !approvedProviders.has(step.provider) || step.provider === "local") continue;
      const qualityRank = (model) => {
        const i = DEFAULT_MODEL_ORDER.findIndex((r) => r.provider === step.provider && r.model === model);
        return i === -1 ? 100 + (AI_MODELS[step.provider] || []).indexOf(model) : i;
      };
      for (const model of [...(AI_MODELS[step.provider] || [])].sort((a, b) => qualityRank(a) - qualityRank(b)))
        pushStep(step.provider, model, "מודל חינמי נוסף של אותו ספק שאישרת · גיבוי אוטומטי");
    }
    steps = expanded;
  }
  steps = steps.map((step) => {
    if (step.provider === "classic") return { ...step, skipped: CLASSIC_PROJECT_PAUSED, blockedKind: "unavailable" };
    if (step.skipped) return step;
    // Hard failures (quota/access/billing) are not retried blindly. Soft
    // failures (timeout/bad reply) stay runnable on an explicit resume,
    // ordered after providers that have not failed.
    if (providerFailures.get(step.provider)?.hard) return { ...step, skipped: `נכשל בהרצה האחרונה בכרטיסייה זו: ${providerFailures.get(step.provider).reason} ${failureSolution(providerFailures.get(step.provider).failure, step.provider)}`, blockedKind: "unavailable" };
    const skipped = aiRouteLimit(step);
    return skipped ? { ...step, skipped, blockedKind: "unavailable" } : step;
  });
  // Routes with a provider-stated quota/cooldown return time in the future
  // move to the end (stable): the run starts with a route that can answer
  // now instead of burning its first attempts on an exhausted quota. They
  // stay in the plan as last-resort failover, never silently dropped.
  steps = [...steps.filter((step) => step.skipped || !routeWaitingUntil(step.provider, step.model)),
           ...steps.filter((step) => !step.skipped && routeWaitingUntil(step.provider, step.model))];
  if (!opts.autoFallback) {
    // One route only, but it is the first approved route that can actually
    // start — a paused or keyless first row must not block the whole run.
    let kept = false;
    steps = steps.map((step) => {
      if (step.skipped) return step;
      if (!kept) { kept = true; return step; }
      return { ...step, skipped: "המעבר האוטומטי כבוי; רק המסלול המאושר הראשון יופעל", blockedKind: "fallback-off" };
    });
  }
  return steps;
}

function renderApprovalPanel(settings = loadAiSettings(), opts = getCurrentAiTranslateOpts()) {
  const list = $("aiApprovalList");
  if (!list) return;
  const candidates = approvalCandidates(settings, opts);
  const approved = currentApprovals(settings, opts);
  const main = candidates.filter((c) => c.provider !== "classic" && (c.status === "ready" || c.inOrder || c.isPicker));
  const disabledRoutes = candidates.filter((c) => c.provider === "classic");
  const missingKey = candidates.filter((c) => !main.includes(c) && !disabledRoutes.includes(c));
  const rowFor = (candidate) => {
    const row = document.createElement("div");
    row.className = `ai-approval-row is-${candidate.status}`;
    const label = document.createElement("label");
    label.className = "ai-approval-choice";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.dataset.approvalProvider = candidate.provider;
    // Approval survives failures/cooldowns: a provider the user approved
    // stays checked (and returns automatically when quota resets); only a
    // missing key disables the box.
    checkbox.checked = approved.has(candidate.provider)
      || (approvalTouched.has(candidate.provider) && approvalChoices.get(candidate.provider) === true);
    checkbox.disabled = candidate.status === "key" || candidate.provider === "classic";
    checkbox.setAttribute("aria-label", `אשר את ${AI_LABELS[candidate.provider]} להרצה הזו`);
    const text = document.createElement("span");
    const title = document.createElement("strong");
    title.textContent = candidate.provider === "pollinations" ? "Pollinations חדש (Quest) · openai/gpt-6-luna — המחליף של openai-fast" : AI_LABELS[candidate.provider];
    const model = document.createElement("small");
    model.className = "ai-approval-model";
    model.dir = "ltr";
    model.textContent = candidate.provider === "local" ? "en → he · on device"
      : candidate.models[0] + (candidate.models.length > 1 ? ` +${candidate.models.length - 1}` : "") + " · + גיבוי באותו ספק";
    text.append(title, model);
    label.append(checkbox, text);
    const badge = document.createElement("span");
    badge.className = "badge ai-approval-badge";
    const failed = typeof failedProviders !== "undefined" && failedProviders.has(candidate.provider);
    const waitingUntil = Math.max(getProviderStatus(candidate.provider)?.resetAtMs || 0, providerCooldownUntil(candidate.provider));
    badge.textContent = candidate.status === "key" ? "חסר מפתח"
      : candidate.status === "unavailable" ? (waitingUntil > Date.now() ? "ממתין לחידוש" : "לא זמין כרגע")
      : failed ? "נכשל בהרצה האחרונה · ינוסה שוב בקבוצות קטנות"
      : checkbox.checked ? "מאושר להרצה" : "נדרש אישור";
    badge.classList.toggle("badge-ok", candidate.status === "ready" && checkbox.checked && !failed);
    badge.classList.toggle("badge-warn", candidate.status !== "ready" || failed);
    row.append(label, badge);
    if (candidate.reason) {
      const reason = document.createElement("p");
      reason.className = "small-note muted ai-approval-reason";
      reason.textContent = candidate.reason;
      row.append(reason);
    }
    // Exact availability + quota status (1.8.54): why unavailable, exactly
    // when it returns (provider-stated only), measured quota, renewal.
    const now = Date.now();
    const stored = effectiveStatus(getProviderStatus(candidate.provider), now);
    const until = providerCooldownUntil(candidate.provider);
    const view = candidate.status === "key"
      ? { ...(stored || {}), state: "key", reason: candidate.reason, quotas: stored?.quotas || [] }
      : candidate.provider === "classic"
        ? { ...(stored || {}), state: "unavailable", reason: candidate.reason, resetAtMs: 0, quotas: [] }
        : candidate.status === "unavailable"
          ? { ...(stored || {}), state: stored?.resetAtMs > now || until > now ? "waiting" : "unavailable",
              reason: stored?.reason || candidate.reason,
              resetAtMs: Math.max(stored?.resetAtMs || 0, until || 0), quotas: stored?.quotas || [] }
          : !checkbox.checked && stored?.state !== "waiting" && stored?.state !== "unavailable"
            ? { ...(stored || {}), state: "approval", reason: "הספק מוכן, אבל לא יקבל כתוביות עד שתסמן אותו.", quotas: stored?.quotas || [] }
            : stored;
    const statusLine = document.createElement("p");
    statusLine.className = "small-note ai-approval-status";
    statusLine.dataset.providerStatus = candidate.provider;
    statusLine.textContent = `סטטוס: ${describeRouteStatus(view, now)}`;
    if (view?.resetAtMs > now) {
      const countdown = document.createElement("span");
      countdown.className = "ai-status-countdown";
      countdown.dataset.resetAt = String(view.resetAtMs);
      countdown.textContent = ` ⏳ ${formatCountdown(view.resetAtMs - now)}`;
      statusLine.append(countdown);
    }
    row.append(statusLine);
    const facts = PROVIDER_QUOTA_FACTS[candidate.provider];
    const measured = [...(view?.quotas || [])];
    for (const model of candidate.models.slice(0, 3))
      for (const q of getModelStatus(candidate.provider, model)?.quotas || [])
        if (!measured.some((m) => m.label === q.label && m.window === q.window)) measured.push(q);
    const quota = document.createElement("p");
    quota.className = "small-note muted ai-approval-quota";
    quota.textContent = measured.length
      ? `מכסה: ${measured.map((q) => describeQuotaLine(q, now)).join(" ")} חידוש: ${facts.renewal}`
      : `מכסה (מפורסם, נבדק ${facts.checked}): ${facts.published} חידוש: ${facts.renewal} עדיין אין מדידה מהחשבון שלך לספק הזה.`;
    row.append(quota);
    if (candidate.models.length && candidate.provider !== "local") {
      const details = document.createElement("details");
      details.className = "ai-approval-models";
      const summaryEl = document.createElement("summary");
      summaryEl.textContent = `סטטוס ומכסה לכל מודל (${candidate.models.length})`;
      details.append(summaryEl);
      for (const model of candidate.models) {
        const entry = effectiveStatus(getModelStatus(candidate.provider, model), now);
        const line = document.createElement("p");
        line.className = "small-note muted ai-model-status";
        line.dataset.modelStatus = `${candidate.provider}:${model}`;
        const quotas = (entry?.quotas || []).map((q) => describeQuotaLine(q, now)).join(" ");
        line.textContent = `${model}: ${entry ? describeRouteStatus(entry, now) : "עדיין לא נמדד; יתעדכן מהבקשה הראשונה למודל הזה."}${quotas ? ` מכסה: ${quotas}` : ""} חידוש: ${facts.renewal}`;
        if (entry?.resetAtMs > now) {
          const countdown = document.createElement("span");
          countdown.className = "ai-status-countdown";
          countdown.dataset.resetAt = String(entry.resetAtMs);
          countdown.textContent = ` ⏳ ${formatCountdown(entry.resetAtMs - now)}`;
          line.append(countdown);
        }
        details.append(line);
      }
      row.append(details);
    }
    if (candidate.failure?.hard) {
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "btn btn-xs btn-glass ai-approval-add-key";
      retry.dataset.approvalRetry = candidate.provider;
      retry.textContent = `נסה שוב בכל זאת את ${AI_LABELS[candidate.provider]}`;
      retry.onclick = () => {
        clearProviderFailure(candidate.provider);
        setApprovalChoice(candidate.provider, true);
        renderChainPreview();
        renderStopActions();
      };
      row.append(retry);
    }
    if (candidate.status === "key") {
      const add = document.createElement("button");
      add.type = "button";
      add.className = "btn btn-xs btn-glass ai-approval-add-key";
      add.dataset.approvalAddKey = candidate.provider;
      add.textContent = `הוסף מפתח ל־${AI_LABELS[candidate.provider]}`;
      row.append(add);
    }
    checkbox.addEventListener("change", () => {
      setApprovalChoice(candidate.provider, checkbox.checked);
      badge.textContent = checkbox.checked ? "מאושר להרצה" : "נדרש אישור";
      badge.classList.toggle("badge-ok", checkbox.checked);
      renderChainPreview({ keepApproval: true });
      renderStopActions();
    });
    return row;
  };
  list.replaceChildren(...main.map(rowFor));
  if (disabledRoutes.length) {
    // Provider-side dead legacy route (1.8.54): collapsed, not a broken
    // promise in the main list. Not quota, no renewal, key won't fix it.
    const details = document.createElement("details");
    details.className = "ai-approval-disabled";
    const summary = document.createElement("summary");
    summary.textContent = `מסלולים מושבתים (${disabledRoutes.length}) — Pollinations Classic: תקלה בצד הספק, לא מכסה`;
    const note = document.createElement("p");
    note.className = "small-note muted";
    note.textContent = "Classic הוא מסלול Legacy ש־Pollinations עצמו שבר ב־15.12.2026: כל בקשה נדחית HTTP 400. אין זמן חידוש כי זו לא מכסה, ומפתח לא יתקן אותו. המפתח שלך עובד ב־Pollinations Quest, המסלול העובד שנמצא ברשימה למעלה.";
    details.append(summary, note, ...disabledRoutes.map(rowFor));
    list.append(details);
  }
  if (missingKey.length) {
    const details = document.createElement("details");
    details.className = "ai-approval-missing";
    const summary = document.createElement("summary");
    summary.textContent = `ספקים בלי מפתח שמור (${missingKey.length}) — לא יופעלו עד שתוסיף מפתח`;
    details.append(summary, ...missingKey.map(rowFor));
    list.append(details);
  }
  list.querySelectorAll("[data-approval-add-key]").forEach((button) => {
    button.onclick = () => focusProviderAccess(button.dataset.approvalAddKey);
  });
  const summary = $("aiApprovalSummary");
  if (summary) {
    summary.textContent = approved.size
      ? `${approved.size} ספקים מאושרים`
      : "לא נבחר ספק מאושר";
    summary.classList.toggle("badge-ok", approved.size > 0);
    summary.classList.toggle("badge-warn", approved.size === 0);
  }
}

function renderPrimaryAction() {
  const button = $("btnAiPrimaryAction");
  if (!button) return;
  const title = $("aiPrimaryTitle"), text = $("aiPrimaryText");
  const running = Boolean(state.aiAbortCtrl);
  const missing = state.cues.length ? missingAiCues().length : 0;
  const translated = state.cues.filter((c) => isHebrewDialogue(c.text) || hasAiTranslation(c)).length;
  const approved = currentApprovals();
  const summary = $("aiApprovalSummary");
  if (summary) {
    summary.textContent = approved.size ? `${approved.size} ספקים מאושרים` : "לא נבחר ספק מאושר";
    summary.classList.toggle("badge-ok", approved.size > 0);
    summary.classList.toggle("badge-warn", approved.size === 0);
  }
  const approvalNote = approved.size ? "" : " בחר לפחות ספק אחד מאושר למעלה כדי להתחיל.";
  if (running) {
    primaryActionMode = "running";
    title.textContent = "התרגום רץ";
    text.textContent = "אפשר לעצור בכל רגע; שורות שהושלמו נשמרות ולא יתורגמו מחדש.";
    button.textContent = "מתרגם…";
    button.disabled = true;
  } else if (!state.cues.length) {
    primaryActionMode = "none";
    title.textContent = "טען קובץ כתוביות";
    text.textContent = "אחרי הטעינה יופיע כאן בדיוק מה נשאר לתרגם.";
    button.textContent = "התחל תרגום";
    button.disabled = true;
  } else if (missing && translated) {
    primaryActionMode = "resume";
    title.textContent = `נותרו ${missing} שורות חסרות`;
    text.textContent = `כבר תורגמו ${translated} שורות. ההמשך ישלח רק את החסרות, לא ידרוס תרגומים קיימים ולא ימחק דבר.${approvalNote}`;
    button.textContent = `המשך ${missing} שורות חסרות`;
    button.disabled = false;
  } else if (missing) {
    primaryActionMode = "start";
    title.textContent = "מוכן להתחיל";
    text.textContent = `${missing} שורות ממתינות לתרגום.${approvalNote}`;
    button.textContent = "התחל תרגום";
    button.disabled = false;
  } else {
    primaryActionMode = "none";
    title.textContent = "אין שורות חסרות";
    text.textContent = translated ? `כל ${translated} השורות המתורגמות שמורות בפרויקט.` : "אין שורות שממתינות לתרגום.";
    button.textContent = "הכול מתורגם";
    button.disabled = true;
  }
  const resume = $("btnAiResumeRun"), start = $("btnAiStartRun");
  if (resume && start && !running) {
    resume.textContent = missing ? `המשך ${missing} שורות חסרות` : "המשך שורות חסרות";
    resume.className = `btn btn-sm ${primaryActionMode === "resume" ? "btn-primary" : "btn-glass"}`;
    start.className = `btn btn-sm ${primaryActionMode === "start" ? "btn-primary" : "btn-glass"}`;
  }
}

function renderChainPreview({ keepApproval = false } = {}) {
  const settings = loadAiSettings();
  const opts = getCurrentAiTranslateOpts();
  if (!keepApproval) renderApprovalPanel(settings, opts);
  renderPrimaryAction();
  const box = $("aiChainPreview");
  const steps = aiPlan(settings, opts);
  const list = document.createElement("ol");
  list.className = "chain-list";
  for (const step of steps) {
    const li = document.createElement("li");
    const label = document.createElement("bdi"), note = document.createElement("span");
    li.className = step.skipped ? "chain-skip" : "";
    label.className = "chain-name";
    label.textContent = step.label;
    note.className = "chain-note";
    note.textContent = step.skipped ? `ידולג: ${step.skipped}` : step.note;
    li.append(label, note);
    list.append(li);
  }
  const heading = document.createElement("strong");
  heading.textContent = "מה יקרה בהרצה";
  box.replaceChildren(heading, list);
  if (!steps.length) box.append(" אין מודלים ברשימה. הוסף מודל כדי לתרגם.");
  const ready = steps.filter((step) => !step.skipped);
  const awaiting = steps.filter((step) => planStepBlockKind(step) === "approval");
  const keyless = steps.filter((step) => planStepBlockKind(step) === "key");
  const routeModeSuffix = opts.rankedMode ? " · לפי סדר הגיבוי" : " · לפי הבורר, בתוספת ספקים שאישרת";
  const routeDetails = $("aiRunRouteDetails");
  const routeFull = $("aiRunRouteFull");
  const routeToggle = $("aiRunRouteToggle");
  if (ready.length) {
    const first = ready[0].label;
    const more = ready.length > 1 ? ` (+${ready.length - 1} גיבויים)` : "";
    const fb = opts.autoFallback ? " · מעבר אוטומטי בין המאושרים" : " · בלי מעבר אוטומטי";
    $("aiRunRoute").textContent = `מסלול מאושר: ${first}${more}${fb}${routeModeSuffix}`;
    if (routeDetails && routeFull && routeToggle) {
      routeFull.textContent = ready.map((step) => step.label).join(" ← ");
      routeToggle.textContent = `הצג את כל ${ready.length} המודלים במסלול`;
      routeDetails.classList.toggle("hidden", ready.length <= 1);
    }
  } else {
    const routeText = awaiting.length ? "עדיין לא אושר ספק להרצה. סמן ספק מוכן ברשימת האישורים."
      : keyless.length ? `חסר מפתח: ${[...new Set(keyless.map((step) => AI_LABELS[step.provider]))].join(", ")}. הוסף מפתח או סמן ספק מוכן אחר.`
      : "אין כרגע מסלול זמין. בדוק את מצב הספקים ברשימת האישורים.";
    $("aiRunRoute").textContent = routeText + routeModeSuffix;
    if (routeDetails) {
      routeDetails.classList.add("hidden");
      routeDetails.open = false;
    }
  }
  $("aiManualModeHint").hidden = false;
}

const selectedOrderModels = new Set();
const orderModelKey = ({ provider, model }) => `${provider}:${model}`;

function updateOrderSelection(order) {
  const isSelected = (item) => selectedOrderModels.has(orderModelKey(item));
  const selected = order.filter(isSelected).length;
  const alreadyFirst = selected > 0 && order.slice(0, selected).every(isSelected);
  $("btnAiOrderToTop").disabled = !selected || alreadyFirst;
  $("btnAiOrderClearSelection").disabled = !selected;
  $("aiOrderSelectionCount").textContent = !selected ? "לא נבחרו מודלים"
    : alreadyFirst ? "הבחירה כבר בראש הרשימה" : selected === 1 ? "נבחר מודל אחד" : `נבחרו ${selected} מודלים`;
}

function moveOrderModelsToTop(order, keys) {
  const first = [], rest = [];
  for (const item of order) (keys.has(orderModelKey(item)) ? first : rest).push(item);
  const next = [...first, ...rest];
  if (!first.length || next.every((item, index) => item === order[index])) return;
  for (const item of first) selectedOrderModels.delete(orderModelKey(item));
  renderModelOrder(saveAiSettings({ modelOrder: next }), { index: 0, action: "select" });
  renderChainPreview();
  $("aiOrderTitle").scrollIntoView({ block: "start", behavior: "instant" });
  $("aiOrderStatus").textContent = first.length === 1 ? "המודל הועבר לראש הרשימה."
    : `${first.length} מודלים הועברו לראש הרשימה.`;
}

function renderModelOrder(settings = loadAiSettings(), focus = null) {
  $("aiUseRanked").checked = settings.rankedMode;
  const root = $("aiOrderList");
  const currentKeys = new Set(settings.modelOrder.map(orderModelKey));
  for (const key of selectedOrderModels) if (!currentKeys.has(key)) selectedOrderModels.delete(key);
  root.replaceChildren();
  settings.modelOrder.forEach(({ provider, model }, index, order) => {
    const li = document.createElement("li");
    li.dataset.orderKey = orderModelKey({ provider, model });
    const selection = document.createElement("label");
    selection.className = "order-model-select";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.dataset.orderSelect = String(index);
    checkbox.checked = selectedOrderModels.has(li.dataset.orderKey);
    const label = document.createElement("bdi");
    label.textContent = aiModelLabel({ provider, model });
    checkbox.setAttribute("aria-label", `סמן לבחירה: ${label.textContent}`);
    selection.append(checkbox, label);
    const controls = document.createElement("div");
    controls.className = "order-actions";
    for (const [action, caption, accessible, disabled] of [
      ["access", Object.hasOwn(AI_KEY_LINKS, provider) ? "מפתח" : "גישה", "הצג גישה לספק", false],
      ["top", "⇡ לראש", "העבר לראש הרשימה", index === 0],
      ["up", "↑", "העבר למעלה", index === 0], ["down", "↓", "העבר למטה", index === order.length - 1], ["remove", "הסר", "הסר", false]
    ]) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "btn btn-xs btn-glass";
      button.dataset.orderAction = action;
      button.dataset.orderIndex = String(index);
      button.textContent = caption;
      button.setAttribute("aria-label", `${accessible}: ${label.textContent}`);
      if (action === "top") button.title = accessible;
      button.disabled = disabled;
      controls.append(button);
    }
    li.append(selection, controls);
    root.append(li);
  });
  updateOrderSelection(settings.modelOrder);
  if (focus) {
    const button = focus.action === "select" ? root.querySelector(`input[data-order-select="${focus.index}"]`)
      : root.querySelector(`button[data-order-index="${focus.index}"][data-order-action="${focus.action}"]`);
    (button && !button.disabled ? button : root.querySelector(`button[data-order-index="${focus.index}"]:not(:disabled)`) || $("btnAiOrderAdd")).focus({ preventScroll: true });
  }
  renderMoreModels(settings);
}

// שאר המודלים הניתנים לבחירה, מתחת לרשימת הגיבוי. תצוגה בלבד: לא משנה את
// הסדר ולא מוסיפה מודלים בפני עצמה. הוספה היא ידנית בלבד דרך "הוסף לסדר".
function renderMoreModels(settings = loadAiSettings()) {
  const box = $("aiMoreModelsGroups");
  if (!box) return;
  const inOrder = new Set(settings.modelOrder.map((row) => `${row.provider}:${row.model}`));
  const groups = [];
  let total = 0;
  for (const provider of AI_CLOUD_PROVIDERS) {
    const catalog = catalogFor(provider);
    const source = (catalog ? catalog.models.map((m) => m.id) : AI_MODELS[provider]).filter((id) => !inOrder.has(`${provider}:${id}`));
    if (!source.length) continue;
    total += source.length;
    const section = document.createElement("section");
    section.className = "more-models-group";
    const heading = document.createElement("h5");
    heading.textContent = `${AI_LABELS[provider]} · ${PROVIDER_ACCESS[provider].type}`;
    const list = document.createElement("ul");
    list.className = "more-models-list";
    for (const id of source) {
      const li = document.createElement("li");
      const name = document.createElement("bdi");
      name.textContent = id;
      const add = document.createElement("button");
      add.type = "button";
      add.className = "btn btn-xs btn-glass";
      add.dataset.moreAddProvider = provider;
      add.dataset.moreAddModel = id;
      add.textContent = "הוסף לסדר";
      add.setAttribute("aria-label", `הוסף לסוף סדר הגיבוי: ${AI_LABELS[provider]} / ${id}`);
      li.append(name, add);
      list.append(li);
    }
    section.append(heading, list);
    groups.push(section);
  }
  box.replaceChildren(...groups);
  $("aiMoreModelsCount").textContent = total ? `${total} מודלים נוספים` : "";
  $("aiMoreModels").hidden = total === 0;
}

function configFromPicker(picker, provider, settings = loadAiSettings()) {
  const model = readModelPicker(picker, provider);
  if (provider !== "local" && !model) throw new Error("בחר מודל או הזן מזהה מודל מותאם אישית לפני הבדיקה או התרגום.");
  return resolveAiConfig({ ...settings, [`${provider}Model`]: model }, provider);
}

const PROVIDER_ACCESS = {
  modelscope: { type: "נדרש טוקן", hint: "אפשר לשמור כמה טוקנים; הטוקן הפעיל משמש את כל המודלים הקהילתיים של ModelScope. המכסה הקהילתית נקבעת לפי חשבון ModelScope ולא לפי טוקן, ולכן טוקנים נוספים אינם מגדילים מכסה. מעבר אוטומטי לטוקן שמור אחר מתרחש רק כשהספק מודיע במפורש שהטוקן לא תקין או פג (HTTP 401); בכל דחייה אחרת אפשר להחליף ידנית עם הגדר כפעיל." },
  pollinations: { type: "נדרש מפתח Quest", hint: "אפשר לשמור כמה מפתחות Quest; הם אינם נדרשים ל-Pollinations Classic. יתרת Quest היא לפי חשבון ולא לפי מפתח, ולכן מפתחות נוספים אינם מוסיפים יתרה. מפתח שלא עבר אימות לא רץ כלל: בחר מפתח אחר ידנית עם הגדר כפעיל או בדוק את הגדרות המפתח." },
  openrouter: { type: "נדרש מפתח · חינם בלבד", hint: "צור מפתח רגיל בחשבון אישי חינמי. אל תוסיף כרטיס, קרדיטים, מפתחות ספק חיצוניים (BYOK) או תוספים בתשלום. לפי OpenRouter, ללא רכישה יש עד 50 בקשות חינם ביום במצטבר ועד 20 בדקה. זמינות המודלים משתנה." },
  gemini: { type: "מפתח בדפדפן · מסלול חינמי", hint: "חיבור ישיר ל-Google AI Studio. השתמש בפרויקט שמופיע בו Free tier ושאין בו חיוב פעיל. Google מציינת שתוכן במסלול החינמי עשוי לשמש לשיפור מוצרים." },
  groq: { type: "מפתח שמור בדפדפן · מסלול חינמי", hint: "חיבור ישיר ל-GroqCloud (לא Grok). השתמש במפתח של ארגון במסלול Free בלבד, לא Developer. המכסה לפי ארגון." },
  ovh: { type: "אנונימי חינמי · או מפתח אישי", hint: "בלי מפתח: מסלול אנונימי חינמי ומוגבל מאוד (2 בקשות לדקה למודל ומכסה אנונימית ארוכה לכל מודל). עם מפתח OVHcloud אישי מפרויקט Public Cloud: עד 400 בקשות לדקה למודל, אבל OVH מחייבת לפי טוקנים (או קרדיט ניסיון אם יש). הוסף מפתח רק אם אתה מבין ומאשר את החיוב; בלי מפתח האתר נשאר על המסלול האנונימי החינמי ועובר אוטומטית לספקים אחרים כשנגמרת המכסה." },
  requesty: { type: "נדרש מפתח · מודלים חינמיים בלבד", hint: "Requesty: Gemma 4 31B ו-Nemotron 3 Ultra חינמיים (מחיר 0), בלי כרטיס ובלי יתרה, עד 200 בקשות ליום. האתר נועל רק את המודלים החינמיים כדי שלא יחויב כלום. שים לב: מסלולי NVIDIA עשויים לשמור טקסט או להשתמש בו לאימון." },
  zai: { type: "נדרש מפתח · GLM Flash חינמי קבוע", hint: "Z.AI (Zhipu): glm-4.7-flash ו־glm-4.5-flash חינמיים קבועים (מחיר 0), בלי כרטיס. צור מפתח Standard ב־z.ai (לא Coding Plan). האתר נועל רק את שני המודלים החינמיים כדי שלא יחויב כלום." },
  gonka: { type: "נדרש מפתח · ~1M טוקנים/חודש חינם", hint: "Gonka Broker (מ־awesome-free-llm-apis): רשת GPU מבוזרת עם ~1M טוקנים בחודש חינם קבוע (מתחדש ב־1 לחודש), ללא כרטיס אשראי (נדרש אימות טלפון)." },
  aion: { type: "נדרש מפתח · 20K טוקנים/יום חינם", hint: "Aion Labs (ספק ישראלי, מ־awesome-free-llm-apis): 15 בקשות לדקה ו־20K טוקנים ליום חינם קבוע לאחר אימות כרטיס ללא חיוב." },
  huggingface: { type: "נדרש טוקן · קרדיט PRO או תשלום", hint: "Hugging Face Inference Providers (router.huggingface.co/v1). חשוב: מאז סתיו 2026 חשבונות Free לא כוללים קרדיט חודשי חינמי. השתמש בטוקן רק אם יש לך מנוי PRO ($2/חודש) או קרדיטים מאושרים." },
  perplexity: { type: "לא זמין כ־API חינמי", hint: "Perplexity API פועל לפי קרדיטים בתשלום מראש בלבד (מסלול Sonar Chat Completions הסתיים ב־27.9.2026 ועבר ל־Agent API). החינם של Perplexity זמין רק בצ׳אט באתר perplexity.ai, ולכן אינו מחובר לתרגום האוטומטי כאן." },
  cohere: { type: "נדרש מפתח · חינם עד מגבלת קצב", hint: "Command A Translate, מודל ייעודי לתרגום עם תמיכה בעברית. חינמי עד מגבלת הקצב של המפתח לפי תיעוד Cohere; מפתח ניסיון חינמי מוגבל בדרך כלל בכ־20 בקשות לדקה ובכ־1,000 קריאות בחודש (המספר המדויק תלוי בחשבון). צור מפתח ניסיון חינמי בלי להפעיל חיוב." },
  classic: { type: "בדיקת דוגמה בלבד", hint: CLASSIC_PROJECT_PAUSED },
  local: { type: "מקומי · ללא מפתח", hint: "הכתוביות לא נשלחות לספק. בדיקת מודל יכולה להכין חבילת שפה בדפדפן תומך." },
};
const credentialFieldIds = Object.freeze({ modelscope: "setModelScopeKey", pollinations: "setPollinationsKey", openrouter: "setOpenRouterKey", gemini: "setGeminiKey", groq: "setGroqKey", cohere: "setCohereKey", requesty: "setRequestyKey", zai: "setZaiKey", gonka: "setGonkaKey", aion: "setAionKey", huggingface: "setHuggingfaceKey", ovh: "setOvhKey" });
const credentialInput = (provider) => Object.hasOwn(credentialFieldIds, provider) ? $(credentialFieldIds[provider]) : null;
function focusProviderAccess(provider) {
  if (!Object.hasOwn(PROVIDER_ACCESS, provider)) return;
  $("aiProviderQuick").value = provider;
  $("aiProviderQuick").onchange();
  const target = credentialInput(provider) || $("aiProviderQuick");
  const area = target.closest(".ai-provider-access") || $("aiEngineSection") || target;
  area.scrollIntoView({ block: "start" });
  // Avoid opening the phone's keyboard simply to find the form.
  (area.querySelector("a") || target).focus({ preventScroll: true });
}
let aiRouteCheck = null;
function selectedAiRoute(provider = $("aiProviderQuick").value) {
  return `${provider}:${readModelPicker(QUICK_MODEL, provider)}`;
}
function showAiRouteCheck(provider, saved) {
  const input = credentialInput(provider), button = $("btnQuickAiTest");
  const host = $(input ? "aiAccessTestSlot" : "aiNoKeyTestSlot");
  if ($("aiRouteTest").parentElement !== host) host.append($("aiRouteTest"));
  host.hidden = false;
  $(input ? "aiNoKeyTestSlot" : "aiAccessTestSlot").hidden = true;
  const check = aiRouteCheck?.route === selectedAiRoute(provider) ? aiRouteCheck : null;
  const quotaButton = $("btnOpenRouterQuota");
  quotaButton.hidden = provider !== "openrouter";
  quotaButton.disabled = !saved || check?.state === "testing";
  const optionalKey = provider === "ovh";
  button.textContent = input && !optionalKey ? "בדוק את המפתח הפעיל במודל הנבחר" : "בדוק מודל יחיד";
  button.disabled = Boolean((input && !optionalKey && !saved) || check?.state === "testing");
  $("aiTestHint").textContent = input
    ? "נשלח משפט דוגמה בלבד עם המפתח הפעיל, ללא גיבוי. מפתח חדש צריך להישמר לפני הבדיקה."
    : "בדיקה של הבחירה הנוכחית עם משפט דוגמה בלבד, ללא גיבוי.";
  const result = $("aiQuickResult");
  result.dataset.state = check?.state || "";
  result.textContent = check?.text || (input && saved ? "המפתח הפעיל טרם נבדק במודל הנבחר." : "");
}
function describeAiTestError(err) {
  if (err?.stage === "preflight" && ["network", "timeout", "auth", "server"].includes(err.kind)) {
    return `בדיקת הגישה לספק נכשלה לפני שליחת משפט הדוגמה${err.status ? ` (HTTP ${err.status})` : ""}. ${shortFailReason(err)}`;
  }
  if (err?.openRouterDiagnostic || ["ovh_long_quota", "classic_model", "classic_unavailable", "batch_size", "content_blocked", "request_format"].includes(err?.kind)) return err.message;
  if (err?.kind === "billing") return "בקשת התרגום נחסמה או נעצרה עקב מגבלת חיוב. לא ייעשה ניסיון במסלול בתשלום.";
  if (err?.status === 403) return "הספק לא אישר גישה. ייתכן שנדרש אימות חשבון, הרשאה או מכסה; אי אפשר לקבוע שהמפתח שגוי.";
  if (err?.geminiAuthDiagnostic || (err?.kind === "auth" && err?.status === 400)) return err.message;
  if (err?.kind === "auth") return "הספק דיווח שהמפתח נדחה או פג. בדוק שהמפתח שייך לספק הזה.";
  if (["quota", "account_quota", "ratelimit", "billing", "classic_wait"].includes(err?.kind)) return "הספק דיווח על מגבלת בקשות, מכסה או יתרה. הבדיקה לא קובעת שהמפתח שגוי.";
  if (["network", "timeout"].includes(err?.kind)) return "לא התקבלה תשובה מהספק. בדוק את החיבור או נסה שוב מאוחר יותר.";
  if (err?.kind === "model_gone") return "המודל לא זמין או שהספק לא אישר גישה אליו.";
  if (err?.kind === "server") return `הספק דיווח על תקלה זמנית${err.status ? ` (HTTP ${err.status})` : ""}. נסה שוב מאוחר יותר; הודעה זו אינה מעידה שהמפתח שגוי.`;
  if (err?.kind === "bad_response") return "הספק ענה, אבל לא החזיר דוגמת תרגום תקינה.";
  // These descriptions come from local config checks and omit any provider response body.
  if (["config", "local", "free_key", "catalog"].includes(err?.kind)) return err.message;
  return "לא התקבלה דוגמת תרגום תקינה במסלול שנבחר. בדוק את ההרשאות וההגדרות של הספק.";
}
function renderCredentialList(provider, settings = loadAiSettings()) {
  const box = $("aiCredentialList");
  if (!Object.hasOwn(AI_KEY_LINKS, provider)) { box.hidden = true; box.replaceChildren(); return; }
  const keys = listAiCredentials(provider, settings);
  const active = settings[`${provider}Key`];
  box.hidden = !keys.length;
  box.replaceChildren(...keys.map((key, index) => {
    const row = document.createElement("div");
    row.className = "ai-credential-row";
    const title = document.createElement("span");
    title.className = "muted";
    title.textContent = `מפתח ${index + 1}`;
    const mask = document.createElement("b");
    mask.className = "ai-credential-mask";
    mask.dir = "ltr";
    mask.setAttribute("aria-hidden", "true");
    mask.textContent = maskAiCredential(key);
    const actions = document.createElement("span");
    actions.className = "ai-credential-actions";
    if (key === active) {
      const badge = document.createElement("span");
      badge.className = "badge badge-ok";
      badge.textContent = "פעיל";
      actions.append(badge);
    } else {
      const use = document.createElement("button");
      use.type = "button";
      use.className = "btn btn-xs btn-glass";
      use.dataset.credAction = "activate";
      use.dataset.credIndex = String(index);
      use.textContent = "הגדר כפעיל";
      use.setAttribute("aria-label", `הגדר מפתח ${index + 1} כפעיל`);
      actions.append(use);
    }
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "btn btn-xs btn-glass";
    remove.dataset.credAction = "remove";
    remove.dataset.credIndex = String(index);
    remove.textContent = "הסר";
    remove.setAttribute("aria-label", `הסר מפתח ${index + 1} של ${AI_LABELS[provider]}`);
    actions.append(remove);
    row.append(title, mask, actions);
    return row;
  }));
}
function syncProviderAccess(provider, settings = loadAiSettings()) {
  const info = PROVIDER_ACCESS[provider];
  const input = credentialInput(provider);
  if (input && !CSS.supports("-webkit-text-security", "disc")) {
    input.type = "password"; // Prefer masking over password-manager hints on older browsers.
    input.autocomplete = "new-password";
  }
  const count = input ? listAiCredentials(provider, settings).length : 0;
  const saved = count > 0;
  for (const [p, id] of Object.entries(credentialFieldIds)) $(`${id}Group`).hidden = provider !== p;
  $("aiSaveCredentialActions").hidden = !input;
  const direct = isTabKeyProvider(provider);
  $("aiDirectFreeGroup").hidden = !direct && provider !== "ovh" && provider !== "huggingface";
  const confirmLabel = $("aiDirectFreeGroup").querySelector("span");
  if (confirmLabel) confirmLabel.textContent = provider === "ovh"
    ? "אני מבין שמפתח OVHcloud אישי מחויב לפי טוקנים (או קרדיט ניסיון), ומאשר להשתמש בו."
    : provider === "huggingface"
    ? "אני מבין שלחשבונות Hugging Face Free אין קרדיט חינמי, ואני מאשר להשתמש בקרדיט/מנוי PRO שלי."
    : "בדקתי שהמפתח שייך למסלול חינמי ללא חיוב פעיל.";
  $("btnSaveSettings").textContent = direct ? (saved ? "החלף מפתח שמור" : "שמור מפתח בדפדפן") : "הוסף מפתח";
  if (input) input.placeholder = saved ? (direct ? "הדבק מפתח חלופי" : "הדבק מפתח נוסף להוספה") : ({ modelscope: "הדבק Access Token", pollinations: "הדבק מפתח sk_…", openrouter: "הדבק מפתח sk-or-v1-…", gemini: "הדבק מפתח Google AI Studio", groq: "הדבק מפתח gsk_…", cohere: "הדבק מפתח Cohere", requesty: "הדבק מפתח Requesty", zai: "הדבק מפתח Z.AI", gonka: "הדבק מפתח gnk-prx-…", aion: "הדבק מפתח Aion Labs", huggingface: "הדבק טוקן hf_…", ovh: "הדבק מפתח OVHcloud" })[provider];
  renderCredentialList(provider, settings);
  $("aiAccessBadge").textContent = direct ? (saved ? "מפתח שמור בדפדפן" : info.type)
    : input ? (saved ? (count === 1 ? "מפתח אחד שמור" : `נשמרו ${count} מפתחות`) : "לא שמור מפתח") : info.type;
  $("aiAccessBadge").classList.toggle("badge-ok", !input || saved);
  $("aiAccessHint").textContent = info.hint;
  $("aiCredentialPrivacy").hidden = !input;
  $("aiCredentialPrivacy").textContent = direct
    ? `מפתח ${AI_LABELS[provider]} אחד נשמר בדפדפן הזה גם אחרי רענון, ונשלח רק לספק שלו. ${loadAiSettings().syncKeysToCloud ? "הוא גם מסונכרן לגיבוי הענן הפרטי שלך (Firebase/Drive) לפי המתג למטה." : "סנכרון המפתחות לענן כבוי במתג למטה."} במחשב משותף כדאי להסיר אותו בסיום. השתמש רק במפתח ממסלול חינמי ללא חיוב פעיל.`
    : `מפתחות נשמרים בדפדפן הזה ונשלחים רק לספק שלהם, ומוצגים כאן מכוסים בלבד. ${loadAiSettings().syncKeysToCloud ? "הם גם מסונכרנים לגיבוי הענן הפרטי שלך (Firebase/Drive) לפי המתג למטה." : "סנכרון המפתחות לענן כבוי במתג למטה."} אל תשתף אותם בצ׳אט, בקוד או ב-GitHub.`;
  showAiRouteCheck(provider, saved);
}

function syncQuickAi(settings = loadAiSettings()) {
  $("aiProviderQuick").value = settings.provider;
  redrawModelPicker(QUICK_MODEL, settings.provider, settings[`${settings.provider}Model`]);
  syncProviderAccess(settings.provider, settings);
  if ($("aiCheckAutoFallback")) $("aiCheckAutoFallback").checked = settings.autoFallback === true;
  $("aiCheckLocalLast").checked = settings.localLast;
  $("aiCheckCrossCloud").checked = settings.crossCloudV182;
  if ($("aiCheckSyncKeys")) $("aiCheckSyncKeys").checked = settings.syncKeysToCloud !== false;
  $("aiLegacyNotice").classList.toggle("hidden", !legacyAiSettingsPresent());
  $("aiCheckAutoFallback").disabled = $("aiCheckLocalLast").disabled = $("aiCheckCrossCloud").disabled = !settings.rankedMode && settings.provider === "local";
  renderModelOrder(settings);
  renderChainPreview();
  updateAiResetButton();
}

// Rebuild the project bible from the glossary + already-translated lines
// and attach it to the run opts. Called before every batch, so whichever
// model continues the run receives the identical names/genders.

// 1.8.85: Smart cross-episode continuity memory (names, places, terms, genders, glossary)
const PREV_BIBLE_STORE_KEY = "meir_substudio_prev_bibles_v1";
const MAX_PREV_BIBLES = 6;
let activeContinuitySource = "";

function normalizeSeriesKey(name) {
  return String(name || "")
    .replace(/\.(ass|ssa|srt|vtt|sub|mkv|mp4|avi|webm)$/i, "")
    .replace(/[_\s]+/g, " ")
    .replace(/\b(s\d{1,2}e\d{1,3}|ep\s*\d{1,3}|episode\s*\d{1,3}|part\s*\d{1,2}|\d{1,3})\b.*$/i, "")
    .replace(/\b(track\d*|eng|heb|he|dialog|final|v\d+|1080p|720p|480p|bluray|web[- ]?dl)\b.*$/i, "")
    .replace(/[\[\](){}-]+/g, " ")
    .trim()
    .toLowerCase();
}

function loadPrevBibleList() {
  try {
    const raw = JSON.parse(localStorage.getItem(PREV_BIBLE_STORE_KEY) || "[]");
    return Array.isArray(raw) ? raw.filter((x) => x && x.bible && Array.isArray(x.bible.entries) && x.bible.entries.length > 0) : [];
  } catch { return []; }
}

function saveCurrentProjectToPrevBibles({ exported = false, exportedName = "" } = {}) {
  try {
    const entries = cleanTranslationBible(state.translationBible)?.entries || [];
    const glossary = ($("aiGlossaryInput")?.value || "").trim();
    const title = (exportedName || $("aiContextTitle")?.value || state.subFileName || state.videoFile?.name || "").trim();
    if (!title || (!entries.length && !glossary)) return;
    const translatedCount = committedCues().filter((c) => c.original && isHebrewDialogue(c.text)).length;
    if (!translatedCount && !glossary) return;
    const seriesKey = normalizeSeriesKey(title);
    const existing = loadPrevBibleList();
    const prev = existing.find((item) => item.title === title);
    const list = existing.filter((item) => item.title !== title);
    const item = {
      title,
      seriesKey,
      savedAt: Date.now(),
      exportedAt: exported ? Date.now() : (prev?.exportedAt || 0),
      lastExported: Boolean(exported || prev?.lastExported),
      translatedCount,
      glossary,
      bible: { entries: entries.slice(0, 250) }
    };
    list.unshift(item);
    // Keep last exported/downloaded file clearly ranked alongside recent items
    localStorage.setItem(PREV_BIBLE_STORE_KEY, JSON.stringify(list.slice(0, MAX_PREV_BIBLES)));
  } catch {}
}

function findMatchingPrevBible(currentTitle) {
  const list = loadPrevBibleList();
  if (!list.length) return null;
  const others = list.filter((item) => item.title !== currentTitle);
  if (!others.length) return null;
  const byExportedFirst = [...others].sort((a, b) => (b.exportedAt || 0) - (a.exportedAt || 0) || (b.savedAt || 0) - (a.savedAt || 0));
  const curKey = normalizeSeriesKey(currentTitle);
  const sameSeries = curKey && byExportedFirst.find((item) => item.seriesKey && (item.seriesKey === curKey || item.seriesKey.includes(curKey) || curKey.includes(item.seriesKey)));
  if (sameSeries) return { ...sameSeries, matchedSeries: true };
  return { ...byExportedFirst[0], matchedSeries: false };
}

function renderContinuityRow(count = 0, sourceName = "") {
  const row = $("aiContinuityRow");
  const note = $("aiContinuityNote");
  if (!row || !note) return;
  if (count > 0 && sourceName) {
    note.textContent = `🔗 עקביות מקובץ קודם: נטענו ${count} שמות/מקומות/מונחים מ־"${sourceName}".`;
    row.classList.remove("hidden");
  } else if (loadPrevBibleList().length > 0) {
    note.textContent = `🔗 שמור פרויקט תרגום קודם זמין לייבוא שמות ומונחים.`;
    row.classList.remove("hidden");
  } else {
    row.classList.add("hidden");
  }
}

function mergeBibleFromPrev(prevItem, { fillGlossary = true } = {}) {
  if (!prevItem?.bible?.entries?.length) return 0;
  const curBible = cleanTranslationBible(state.translationBible);
  const seen = new Set(curBible.entries.map((e) => `${String(e.source || "").toLowerCase()}`));
  let added = 0;
  for (const e of prevItem.bible.entries) {
    const k = String(e.source || "").toLowerCase();
    if (!k || seen.has(k) || !e.hebrew) continue;
    curBible.entries.push({ ...e, origin: e.origin === "glossary" ? "glossary" : "prev-episode" });
    seen.add(k);
    added++;
  }
  if (added > 0) {
    state.translationBible = cleanTranslationBible(curBible);
    activeContinuitySource = prevItem.title;
  }
  if (fillGlossary && prevItem.glossary && !$("aiGlossaryInput")?.value.trim()) {
    $("aiGlossaryInput").value = prevItem.glossary;
  }
  renderContinuityRow(added || curBible.entries.filter((e) => e.origin === "prev-episode").length, activeContinuitySource || prevItem.title);
  return added;
}

$("btnAiPullPrevBible")?.addEventListener("click", () => {
  const match = findMatchingPrevBible($("aiContextTitle")?.value || state.subFileName || "");
  if (!match) return showToast("לא נמצא קובץ תרגום קודם שמור לייבוא.", "info");
  const added = mergeBibleFromPrev(match, { fillGlossary: true });
  persistAutosave();
  showToast(added ? `יובאו ${added} שמות ומונחים מ־"${match.title}".` : `כל השמות והמונחים מ־"${match.title}" כבר קיימים.`, "success");
});

$("btnAiClearPrevBible")?.addEventListener("click", () => {
  const curBible = cleanTranslationBible(state.translationBible);
  state.translationBible = { entries: curBible.entries.filter((e) => e.origin !== "prev-episode") };
  activeContinuitySource = "";
  renderContinuityRow(0, "");
  persistAutosave();
  showToast("השמות שיובאו מהקובץ הקודם נוקו מהפרויקט הנוכחי.", "info");
});

function refreshTranslationBible(opts) {
  const pairs = committedCues().filter((c) => c.original && isHebrewDialogue(c.text))
    .map((c) => ({ en: c.original, he: c.text }));
  state.translationBible = buildTranslationBible({ pairs,
    glossary: $("aiGlossaryInput")?.value || "", customInstructions: $("aiCustomInstructions")?.value || "",
    existing: state.translationBible, title: $("aiContextTitle")?.value || state.subFileName || "" });
  opts.translationBible = state.translationBible;
  const merged = new Map(opts.establishedNames || []);
  for (const [k, v] of bibleEstablishedNames(state.translationBible)) merged.set(k, v);
  opts.establishedNames = merged;
  opts.onQualityWarning = (problems) => {
    const note = `בדיקת איכות: ${problems[0].detail} (שורה ${problems[0].i + 1}). התרגום נשמר כמות שהוא; אפשר לתקן ידנית או להוסיף למילון.`;
    const log = $("aiProgressLog");
    if (log) log.textContent = note;
  };
  saveCurrentProjectToPrevBibles();
  renderContinuityRow(state.translationBible.entries.filter((e) => e.origin === "prev-episode").length, activeContinuitySource);
  return opts;
}
function getCurrentAiTranslateOpts() {
  return {
    provider: $("aiProviderQuick")?.value || loadAiSettings().provider,
    rankedMode: $("aiUseRanked")?.checked === true,
    title: $("aiContextTitle")?.value.trim() || "",
    genre: $("aiContextGenre")?.value || "natural",
    glossary: $("aiGlossaryInput")?.value.trim() || "",
    customInstructions: $("aiCustomInstructions")?.value.trim() || "",
    criticPass: $("aiCheckCriticPass")?.checked !== false,
    qaAutoReview: $("aiCheckQaReview")?.checked !== false && loadAiSettings().qaAutoReview !== false,
    nikud: Boolean($("aiCheckNikud")?.checked),
    onlyUntranslated: $("aiCheckOnlyUntranslated")?.checked !== false,
    autoRtl: $("aiCheckAutoRtl")?.checked !== false,
    autoFallback: $("aiCheckAutoFallback")?.checked === true,
    crossCloud: $("aiCheckCrossCloud")?.checked === true,
    localLast: $("aiCheckLocalLast")?.checked === true,
    scriptHeight: state.assDoc?.playResY,
    batchSize: Number($("aiBatchSize")?.value || 35)
  };
}


// =========================================================================
// Automatic QA (1.8.50): every translated/re-translated line is checked
// deterministically (gender hints, punctuation, bible names, numbers,
// English leftovers, length/CPS, bidi), auto-fixed where code safely can,
// then reviewed by the strongest approved model (different from the
// translator when possible). Corrections are re-checked before applying;
// the original stays in the cue history. Quota exhaustion queues the
// review as pending - it never blocks or loses the saved translation.
// =========================================================================
const QA_QUEUE_KEY = "meir_substudio_qa_queue_v1";
let qaReviewController = null;
const qaEnabled = () => loadAiSettings().qaAutoReview !== false
  && $("aiCheckQaReview")?.checked !== false;
function cueSpeaker(cue) {
  const at = cue.ass?.columns?.findIndex((col) => /^(?:actor|name)$/i.test(col));
  return at >= 0 ? String(cue.ass.fields[at] || "").trim() : "";
}
function qaContextLines(idx) {
  return [idx - 5, idx - 4, idx - 3, idx - 2, idx - 1, idx + 1, idx + 2].filter((j) => state.cues[j]).map((j) => ({
    en: state.cues[j].original || "", he: state.cues[j].text || "", speaker: cueSpeaker(state.cues[j]) }));
}
function qaAddresseeGender(cue, idx) {
  const gender = inferAddresseeGender({ en: cue.original || "", he: cue.text || "",
    speaker: cueSpeaker(cue), context: qaContextLines(idx), bible: state.translationBible });
  // Not stored on the cue: mutating cue fields here would break QA undo
  // snapshot identity. Gender is recomputed from bible + context each time.
  return gender;
}
function qaLineArgs(cue, idx, he = cue.text) {
  return { en: cue.original || "", he, dur: Math.max(0, (cue.end || 0) - (cue.start || 0)),
    bible: state.translationBible, speaker: cueSpeaker(cue),
    addresseeGender: qaAddresseeGender(cue, idx), context: qaContextLines(idx) };
}
function qaCuePair(cue, idx) {
  return { i: idx, en: cue.original || "", he: cue.text || "",
    dur: Math.max(0, (cue.end || 0) - (cue.start || 0)),
    speaker: cueSpeaker(cue), addresseeGender: qaAddresseeGender(cue, idx),
    context: qaContextLines(idx) };
}
function markQaPending(cue, config = null) {
  cue.qaReview = { status: "pending", bibleVersion: bibleVersion(state.translationBible),
    at: new Date().toISOString(), fixes: cue.qaReview?.fixes || [], uncertain: [],
    // Weak-tier translator (Cohere/Flash-Lite, 1.8.55): the line is not
    // done until a strong model semantically checks it.
    ...(config ? { translatorTier: qaModelTier(config.provider, config.model),
      translator: aiModelLabel(config) } : {}) };
}
// Deterministic pass at commit time: fix what code safely can, mark pending
// for the model review. Returns the (possibly fixed) Hebrew text.
function qaCommitLine(cue, he, opts, config = null) {
  if (!qaEnabled()) return he;
  const fixed = qaAutoFixLine({ ...qaLineArgs(cue, state.cues.indexOf(cue), he), en: cue.original || cue.text || "", bible: opts?.translationBible || state.translationBible });
  markQaPending(cue, config);
  if (fixed.changed) cue.qaReview.fixes = [...new Set([...(cue.qaReview.fixes || []), ...fixed.fixes])];
  return fixed.he;
}
// Provenance (1.8.55): which model translated each line, which QA model
// fixed it. Persisted on the cue (local autosave + cloud backup whitelist).
function cueProvenance(cue) {
  return { translator: cue.aiTranslation?.translator || cue.qaReview?.translator || "",
    qaFixer: cue.aiTranslation?.qaFixer || "" };
}
function modelProvenanceCounts() {
  const counts = new Map();
  for (const cue of state.cues) {
    if (!cue.original || !isHebrewDialogue(cue.text)) continue;
    const label = cueProvenance(cue).translator || "לא ידוע (לפני 1.8.55)";
    counts.set(label, (counts.get(label) || 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]);
}
function renderModelProvenance() {
  const el = $("modelProvenance");
  if (!el) return;
  const counts = modelProvenanceCounts();
  el.textContent = counts.length
    ? `🤖 מי תרגם מה: ${counts.map(([label, n]) => `${label}: ${n} שורות`).join(" · ")}`
    : "";
  el.classList.toggle("hidden", !counts.length);
}
function qaNeedsRecheck(cue, idx) {
  // A line a weak model checked (tier 3) is rechecked by a stronger model
  // when one is available; a line with a deterministic error, or a
  // second-person form whose addressee gender is unknown, is never
  // considered done just because a previous QA pass marked it checked.
  // 1.8.72: only a tier-1 decision closes a line. A provisional
  // (tier 2/3) pass always needs a strong recheck.
  if (cue.qaReview?.qaTier > 1 || cue.qaReview?.provisional) return true;
  // Weak-translated line not yet strong-checked: never done (1.8.55).
  if (cue.qaReview?.translatorTier >= 3 && cue.qaReview?.qaTier !== 1) return true;
  const issues = qaCheckLine(qaLineArgs(cue, idx));
  if (issues.some((x) => x.severity === "error")) return true;
  if (/\b(you|your)\b/i.test(cue.original || "")
      && qaAddresseeGender(cue, idx) === "unknown"
      && /(שתגיע|תגיע|שתלך|תלך|שתבוא|תבוא|שתעשה|תעשה|אתה|תלכי|תגיעי|שתגיעי|שתלכי)/.test(cue.text || ""))
    return true;
  return false;
}
function qaPendingCues() {
  const version = bibleVersion(state.translationBible);
  return state.cues.map((cue, idx) => ({ cue, idx })).filter(({ cue, idx }) =>
    cue.original && looksUntranslatedEnglish(cue.original) && isHebrewDialogue(cue.text)
    && cue.id !== state.editingCueId && !state.editorDrafts.has(cue.id)
    && (!((cue.qaReview?.status === "checked" || cue.qaReview?.status === "fixed")
      && cue.qaReview.bibleVersion === version) || qaNeedsRecheck(cue, idx)));
}
// ---- QA live status (1.8.54): never sit silent. Current provider/model,
// batch line range, batch size, elapsed on the current request, last
// successful batch, state, ETA from measured throughput, remaining.
const qaLive = { active: false, startedAt: 0, total: 0, checkedAtStart: 0,
  lastProgressAt: 0, lastBatchAt: 0, current: new Map(), events: [], timer: null,
  report: null, queueLeft: () => 0,
  // Single source of truth (1.8.54): modal, bottom widget and pill all
  // render this one state. Phases are distinct and overall % never goes
  // backwards within a run.
  phase: "idle", totalAll: 0, excluded: 0, codeTotal: 0, codeDone: 0,
  aiTotal: 0, aiDone: 0, adjTotal: 0, adjDone: 0, overallPct: 0,
  finishedAt: 0, finalText: "", skippedStrong: [], blockedReason: "", blockedUntil: 0, overallTotal: 0 };
function qaOverallPct() {
  // 1.8.72 single monotonic progress: the QA percent IS the checked
  // counts shown beside it (qaChecked/qaTotal), latched so it never
  // goes backwards within a run. The old weighted formula granted a
  // phantom 20% for adjudication before it started (headline 33%
  // while only 32/498 = 6% were checked) and dropped when the
  // adjudication phase began, so the bar jumped short/long.
  const c = bottomProgressCounts();
  if (!c.qaTotal) { qaLive.overallPct = 0; return 0; }
  if (qaLive.phase === "done" && c.qaRemaining === 0) { qaLive.overallPct = 100; return 100; }
  const pct = c.qaRemaining > 0 ? Math.min(99, c.qaPct) : c.qaPct;
  // Latch only within a live/waiting QA run; outside one the percent
  // is exactly the current counts (no stale 100% from a prior run).
  if (qaLive.active || qaLive.phase === "waiting") {
    if (qaLive.overallTotal !== c.qaTotal) { qaLive.overallTotal = c.qaTotal; qaLive.overallPct = pct; }
    else qaLive.overallPct = Math.max(qaLive.overallPct || 0, pct);
    return qaLive.overallPct;
  }
  qaLive.overallPct = pct;
  return pct;
}
// 1.8.72: ONE writer for every progress bar (floating widget, QA
// review bar, translation modal). Before, three renderers alternated
// writing translatedPct (100%) and the QA percent (~33%) into the
// same fill every second, so the bar jumped short/long constantly.
function stableStageProgress(c = bottomProgressCounts()) {
  if (!c.total) return { stage: "translate", pct: 0 };
  const qaStage = qaLive.active || qaLive.phase === "waiting"
    || (c.total > 0 && c.missing === 0 && c.qaRemaining > 0);
  return qaStage ? { stage: "qa", pct: qaOverallPct() }
    : { stage: "translate", pct: c.translatedPct };
}
function renderProgressBars() {
  const { pct } = stableStageProgress();
  const w = `${pct}%`;
  for (const id of ["aiBgStatusFill", "aiProgressFill"]) {
    const el = $(id);
    if (el && el.style.width !== w) el.style.width = w;
  }
  // The QA review bar always carries the same QA percent; during the
  // QA stage that equals the stage percent above, so all bars agree.
  const qf = $("qaReviewFill"); const qw = `${qaOverallPct()}%`;
  if (qf && qf.style.width !== qw) qf.style.width = qw;
  return pct;
}
const QA_PHASE_LABEL = { code: "בדיקת קוד", ai: "ביקורת AI", adjudicate: "הכרעת אי־ודאויות", done: "הסתיימה", idle: "" };
function qaFmtDur(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s} שנ׳` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")} דק׳`;
}
// 1.8.69 anti-flicker: only touch the DOM when text actually changed,
// so the per-second ticker never forces reflow/repaint of the whole screen.
function setTextIfChanged(el, text) { if (el && el.textContent !== text) el.textContent = text; }
function qaLiveText() {
  if (!qaLive.active) return qaLive.finalText || qaLive.events.at(-1) || "";
  const now = Date.now();
  const checked = qaLive.report?.checked || 0;
  qaLive.aiDone = checked;
  const remaining = Math.max(0, qaLive.total - checked);
  const elapsed = now - qaLive.startedAt;
  const rate = elapsed > 5000 && checked > 0 ? checked / (elapsed / 1000) : 0;
  const eta = rate > 0 && remaining > 0 ? ` · סיום משוער ~${qaFmtDur(remaining / rate * 1000)}` : "";
  const cur = [...qaLive.current.values()].slice(0, 1).map((c) =>
    `${c.label} · שורות ${c.from}–${c.to} · ${qaFmtDur(now - c.since)}`).join("");
  const last = "";
  const stuck = qaLive.lastProgressAt && now - qaLive.lastProgressAt > 45000
    ? ` · ⚠️ אין התקדמות ${qaFmtDur(now - qaLive.lastProgressAt)}, מקטין אצווה ועובר מודל` : "";
  const counts = bottomProgressCounts();
  const phases = `שלב: ${QA_PHASE_LABEL[qaLive.phase] || qaLive.phase} · נבדקו ${counts.qaChecked}/${counts.qaTotal} (${qaOverallPct()}%)` +
    (qaLive.adjTotal ? ` · הכרעה ${qaLive.adjDone}/${qaLive.adjTotal}` : "") +
    (qaLive.excluded ? ` · ${qaLive.excluded} כבר נבדקו קודם מתוך ${qaLive.totalAll}` : "");
  const skipped = ""; // full skipped list lives in the QA report, not the live line
  return `🔍 ${phases} · נותרו ${remaining}${cur ? ` · עכשיו: ${cur}` : ""}${eta}${stuck}`;
}
function renderQaLive() {
  const text = qaLiveText();
  if (!text) return;
  for (const id of ["qaLiveDetail", "qaLiveDetailModal"]) {
    const el = $(id);
    if (el) { setTextIfChanged(el, text); el.classList.remove("hidden"); }
  }
  if (qaLive.active || qaLive.phase === "done" || qaLive.phase === "waiting") {
    // 1.8.69: the floating widget shows ONLY the compact two-stage counts.
    // The full QA line used to be appended here every second, growing the
    // widget into a wall of text that covered half the screen and made the
    // whole page jump/flicker as elapsed/ETA text changed length.
    setTextIfChanged($("aiBgStatusDetail"), bottomProgressDetail());
    renderStatusNow();
    renderProgressBars();
    if (qaLive.active) { const cc = bottomProgressCounts();
      setStatusWithPct($("aiBgStatusText"), `🔍 בקרת איכות ${cc.qaPct}% · נבדקו ${cc.qaChecked}/${cc.qaTotal} · ${QA_PHASE_LABEL[qaLive.phase] || ""}`); }
    const log = $("aiProgressLog");
    if (log && !$("aiTranslateModal")?.classList.contains("hidden")) setTextIfChanged(log, text);
    const status = $("qaReviewStatus");
    if (status && !$("qaModal")?.classList.contains("hidden")) setTextIfChanged(status, text);
  }
}
function qaLiveEvent(text) {
  qaLive.events.push(text);
  if (qaLive.events.length > 12) qaLive.events.shift();
  renderQaLive();
}
function qaLiveStart(total, report) {
  qaLive.active = true; qaLive.startedAt = Date.now(); qaLive.total = total;
  qaLive.phase = "ai"; qaLive.aiTotal = total; qaLive.aiDone = 0;
  qaLive.adjTotal = 0; qaLive.adjDone = 0; qaLive.overallPct = bottomProgressCounts().qaPct;
  qaLive.finishedAt = 0; qaLive.finalText = "";
  qaLive.lastProgressAt = Date.now(); qaLive.lastBatchAt = 0;
  qaLive.current.clear(); qaLive.report = report;
  clearInterval(qaLive.timer);
  qaLive.timer = setInterval(renderQaLive, 1000);
  renderQaLive();
}
function qaLiveStop(finalText = "", pending = 0) {
  qaLive.active = false;
  // Waiting on quota is not "done 100%" (1.8.69): keep the real percent.
  qaLive.phase = pending ? "waiting" : "done";
  if (!pending) qaLive.overallPct = 100;
  qaLive.finishedAt = Date.now(); qaLive.finalText = finalText;
  qaLive.blockedReason = qaLive.report?.blockedReason || "";
  qaLive.blockedUntil = qaLive.report?.blockedUntil || 0;
  clearInterval(qaLive.timer); qaLive.timer = null;
  qaLive.current.clear();
  if (finalText) qaLiveEvent(finalText);
  renderQaLive();
}
function qaUncertainGroup(reason) {
  const r = String(reason || "");
  if (/מגדר|זכר|נקבה|הוא|היא|אתה|את /.test(r)) return "זכר/נקבה לא ודאי";
  if (/שם|Himagami|כתיב|תנ"ך/.test(r)) return "שמות וכתיב";
  if (/46 תווים|קצב קריאה|שורות בכתובית|ארוכ/.test(r)) return "אורך וקריאות";
  if (/בדיקה חוזרת/.test(r)) return "תיקון שנדחה בבדיקה חוזרת";
  if (/שלילה|מספר|נשמט|נוסף|קצר בהרבה|ארוך בהרבה/.test(r)) return "נאמנות למקור";
  if (/פיסוק|מרכאות|סוגריים|סימן/.test(r)) return "פיסוק וכיווניות";
  return "אחר";
}
function qaReportHeadline(report) {
  const cats = Object.entries(report.fixedByCategory || {})
    .filter(([, n]) => n > 0)
    .map(([cat, n]) => `${QA_CATEGORIES[cat] || cat}: ${n}`).join(" · ");
  return `🔍 בדיקת איכות הסתיימה: נבדקו ${report.checked} שורות` +
    (report.fixed ? ` · תוקנו ${report.fixed}${cats ? ` (${cats})` : ""}` : " · לא נמצאו תיקונים") +
    (report.resolved ? ` · ${report.resolved} אי־ודאויות נפתרו` : "") +
    (report.uncertain.length ? ` · נותרו ${report.uncertain.length} לא ודאיות (מקופלות למטה)` : " · אין שורות לא ודאיות") +
    (report.provisionalChecked ? ` · ${report.provisionalChecked} נבדקו זמנית בלבד במודל לא־חזק (בלי תיקונים)` : "") +
    (report.pending ? ` · ${report.pending} ממתינות למודל QA חזק` : "") + ".";
}
function qaReportText(report) {
  return qaReportHeadline(report) +
    " המקור של כל שורה שתוקנה נשמר בהיסטוריית השורה. זו בדיקה חזקה, לא הבטחה לשלמות מוחלטת.";
}
// Structured report, never a wall of text: headline + category counts,
// uncertain lines collapsed and grouped by reason with line numbers and
// what the site did / will do about each.
function renderQaReport(report) {
  const headline = qaReportHeadline(report);
  const box = $("aiQaReport");
  if (box) {
    box.replaceChildren();
    const head = document.createElement("strong");
    head.className = "ai-qa-headline";
    head.textContent = headline;
    box.append(head);
    if (report.uncertain.length) {
      const groups = new Map();
      for (const u of report.uncertain) {
        const key = qaUncertainGroup(u.reason);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(u);
      }
      for (const [group, items] of groups) {
        const details = document.createElement("details");
        details.className = "ai-qa-uncertain-group";
        const summary = document.createElement("summary");
        const nums = items.map((u) => u.idx + 1);
        summary.textContent = `${group} (${items.length}) — שורות ${nums.slice(0, 8).join(", ")}${nums.length > 8 ? ` ועוד ${nums.length - 8}` : ""}`;
        details.append(summary);
        for (const u of items) {
          const line = document.createElement("p");
          line.className = "small-note muted ai-qa-uncertain-item";
          line.textContent = `שורה ${u.idx + 1}: ${u.reason}. ${u.action || "האתר ניסה לפתור אוטומטית; השורה נשארה כפי שהיא ולא נדרסה. לחיצה נוספת על בקרת איכות תנסה שוב עם מודל אחר כשיהיה זמין."}`;
          details.append(line);
        }
        box.append(details);
      }
    }
    const detailLines = [
      report.codeFixed || report.aiFixed ? `תוקנו בקוד מיד ${report.codeFixed || 0} · תוקנו בביקורת AI ${report.aiFixed || 0}` : "",
      report.totalTranslated ? `מתוך ${report.totalTranslated} שורות מתורגמות: ${report.checked} נבדקו ב־AI בהרצה זו, ${report.excludedAlreadyChecked || 0} כבר נבדקו קודם` : "",
      report.codeChecked ? `כיסוי: קוד ${report.codeChecked} · AI ${report.aiChecked || 0} · מגדר נמען לא ידוע ${report.genderUnknown || 0}` : "",
      report.provisionalChecked ? `${report.provisionalChecked} שורות נבדקו זמנית במודל לא־חזק (סימון בלבד, ${report.provisionalProposals || 0} הצעות לא יושמו) וממתינות לבדיקה חוזרת והכרעה של מודל חזק` : "",
      report.weakWaiting ? `${report.weakWaiting} שורות מתרגום חלש ממתינות לבדיקת מודל חזק (לא סומנו כנבדקות)` : "",
      report.adjudicationQueued ? `הכרעת ${report.adjudicationQueued} אי־ודאויות ממתינה למודל חזק` : "",
      report.blockedReason || "",
      ...(report.skippedStrong?.length ? [`מודלים חזקים שדולגו:`, ...report.skippedStrong.map((x) => x.text)] : []),
      ...(report.byModel && Object.keys(report.byModel).length
        ? [`לפי מודל מתרגם:`, ...Object.entries(report.byModel).map(([label, v]) => `${label}: נבדקו ${v.checked}, תוקנו ${v.fixed}, שגיאות שנמצאו ${v.errors}`)] : []),
    ].filter(Boolean);
    if (detailLines.length) {
      const details = document.createElement("details");
      details.className = "ai-qa-uncertain-group";
      const summary = document.createElement("summary");
      summary.textContent = "פרטי ההרצה (כיסוי, מודלים, דילוגים)";
      details.append(summary);
      for (const text of detailLines) {
        const line = document.createElement("p");
        line.className = "small-note muted ai-qa-uncertain-item";
        line.textContent = text;
        details.append(line);
      }
      box.append(details);
    }
    const note = document.createElement("p");
    note.className = "small-note muted";
    note.textContent = "המקור של כל שורה שתוקנה נשמר בהיסטוריית השורה; אפשר להחזיר מהעורך. זו בדיקה חזקה, לא הבטחה לשלמות מוחלטת.";
    box.append(note);
    box.classList.remove("hidden");
  }
  const status = $("qaReviewStatus");
  if (status) status.textContent = headline;
  return headline;
}
// Manual QA model skip state (1.8.78): lets the user jump immediately to
// the next strongest QA model when the current top model hits quota or stalls.
const qaSkippedRoutes = new Set();
const qaActiveWorkers = new Map();
let qaSkipCallback = null;

function qaRouteKey(r) { return `${r.provider}:${r.model}`; }

function syncQaSkipButtons() {
  const runningQa = Boolean(qaReviewController || qaLive.active);
  const c = bottomProgressCounts();
  const hasQaNeed = runningQa || c.qaRemaining > 0;
  const approved = currentApprovals(loadAiSettings(), getCurrentAiTranslateOpts());
  const available = qaReviewRoutes(approved);
  const canSkip = hasQaNeed && available.length > 1;
  const bgNext = $("aiBgStatusNextQa");
  const modalNext = $("btnAiQaNextModel");
  const resetSkips = $("btnAiQaResetSkips");
  if (bgNext) bgNext.classList.toggle("hidden", !canSkip);
  if (modalNext) {
    modalNext.classList.toggle("hidden", !canSkip);
    if (canSkip) {
      const next = available[1];
      const nextLabel = aiModelLabel(resolveAiConfig(
        { ...loadAiSettings(), [`${next.provider}Model`]: next.model }, next.provider));
      modalNext.textContent = `⏭ עבור למודל הבא: ${nextLabel}`;
    }
  }
  if (resetSkips) {
    resetSkips.classList.toggle("hidden", qaSkippedRoutes.size === 0);
    if (qaSkippedRoutes.size > 0)
      resetSkips.textContent = `↺ החזר מודלים שדולגו (${qaSkippedRoutes.size})`;
  }
}

function skipToNextStrongQaModel() {
  if (qaSkipCallback) {
    qaSkipCallback();
    syncQaSkipButtons();
    return;
  }
  const opts = getCurrentAiTranslateOpts();
  const approved = currentApprovals(loadAiSettings(), opts);
  const routes = qaReviewRoutes(approved);
  if (routes.length <= 1) {
    return showToast("אין מודל בקרת איכות חזק נוסף מאושר כרגע. אשר ספק נוסף כדי לדלג.", "info");
  }
  const current = routes[0];
  const next = routes[1];
  const curLabel = aiModelLabel(resolveAiConfig(
    { ...loadAiSettings(), [`${current.provider}Model`]: current.model }, current.provider));
  const nextLabel = aiModelLabel(resolveAiConfig(
    { ...loadAiSettings(), [`${next.provider}Model`]: next.model }, next.provider));
  qaSkippedRoutes.add(qaRouteKey(current));
  syncQaSkipButtons();
  showToast(`דילגת על ${curLabel} — מתחיל בקרת איכות עם ${nextLabel}.`, "info");
  runQaButton();
}

// Review routes: approved providers only, strongest first, reviewer differs
// from the translator when another approved route exists.
function qaReviewRoutes(approvedProviders, translatorConfig = null) {
  const settings = loadAiSettings(), opts = getCurrentAiTranslateOpts();
  const plan = aiPlan(settings, { ...opts, autoFallback: true }, approvedProviders);
  const steps = plan.filter((step) => !step.skipped && step.provider !== "local" && step.provider !== "classic" && !qaSkippedRoutes.has(`${step.provider}:${step.model}`));
  // Adjudication/QA must not wait on one quota-blocked strong route (e.g.
  // OVH anonymous until 2027) while other strong approved routes exist:
  // add every QA-order route of an approved provider that is not
  // plan-skipped (quota/cooldown) and has a valid config, even when the
  // user's translation order does not list that exact model (1.8.55).
  const have = new Set(steps.map((s) => `${s.provider}:${s.model}`));
  for (const want of QA_MODEL_ORDER) {
    if (have.has(`${want.provider}:${want.model}`) || !approvedProviders.has(want.provider) || qaSkippedRoutes.has(`${want.provider}:${want.model}`)) continue;
    const planned = plan.find((x) => x.provider === want.provider && x.model === want.model);
    if (planned?.skipped) continue;
    try { validateAiConfig(resolveAiConfig({ ...settings, [`${want.provider}Model`]: want.model }, want.provider)); }
    catch { continue; }
    steps.push({ provider: want.provider, model: want.model });
    have.add(`${want.provider}:${want.model}`);
  }
  // Dedicated QA order (1.8.54): strongest Hebrew reviewers first.
  const rank = (step) => qaModelRank(step.provider, step.model);
  // OVH anonymous pacing (31s between sends) can stall QA; it stays high
  // in quality order but runs only alongside a faster route, never alone
  // in front of one. With a personal OVH key there is no pacing penalty.
  const ovhAnon = (step) => step.provider === "ovh"
    && !resolveAiConfig({ ...settings, ovhModel: step.model }, "ovh").key;
  let sorted = [...steps].sort((a, b) => (rank(a) - rank(b)) || (ovhAnon(a) - ovhAnon(b)));
  // OVH-anonymous 31s pacing must never stall QA when another route can
  // review (1.8.55): drop paced OVH routes if any non-paced route exists.
  if (sorted.some((s) => !ovhAnon(s))) sorted = sorted.filter((s) => !ovhAnon(s));
  // Strict QA policy (1.8.81): NEVER let a weak/low-tier model run QA.
  sorted = sorted.filter((s) => isStrongQaDecisionModel(s.provider, s.model));
  // A tier-1 route the provider already reported as waiting on quota (with
  // an exact future return time) must not be tried first while another
  // tier-1 route can answer now; it stays available when it is the only
  // strong route, and the skipped-strong report still names it + its return.
  if (sorted.some((s) => !routeWaitingUntil(s.provider, s.model)))
    sorted = sorted.filter((s) => !routeWaitingUntil(s.provider, s.model));
  if (!translatorConfig) return sorted;
  // Strongest QA model first (1.8.54): prefer a different reviewer only
  // when it is not weaker than the translator's tier; never drop from a
  // tier-1 translator to a weak reviewer just to be different.
  const translatorTier = qaModelTier(translatorConfig.provider, translatorConfig.model);
  const different = sorted.filter((s) => !(s.provider === translatorConfig.provider && s.model === translatorConfig.model));
  const strongDifferent = different.filter((s) => qaModelTier(s.provider, s.model) <= translatorTier);
  return strongDifferent.length
    ? [...strongDifferent, ...sorted.filter((s) => !strongDifferent.includes(s))]
    : sorted;
}
function qaSkippedStrongRoutes(approvedProviders, routes) {
  // Why is a tier-1 QA model not being used? Exact reason per model
  // (1.8.54), never a silent drop to Flash-Lite.
  const settings = loadAiSettings(), opts = getCurrentAiTranslateOpts();
  const plan = aiPlan(settings, { ...opts, autoFallback: true }, approvedProviders);
  const alive = new Set(routes.map((r) => `${r.provider}:${r.model}`));
  const out = [];
  for (const want of QA_MODEL_ORDER.filter((r) => qaModelTier(r.provider, r.model) === 1)) {
    if (alive.has(`${want.provider}:${want.model}`)) continue;
    const step = plan.find((x) => x.provider === want.provider && x.model === want.model);
    const config = resolveAiConfig({ ...settings, [`${want.provider}Model`]: want.model }, want.provider);
    const label = aiModelLabel(config);
    let reason;
    if (!approvedProviders.has(want.provider)) reason = "הספק לא אושר להרצה זו";
    else if (step?.skipped) reason = step.skipped;
    else {
      try { validateAiConfig(config); reason = "לא נכלל במסלולים הפעילים (מכסה/קירור)"; }
      catch (err) { reason = err.message; }
    }
    const reset = getProviderStatus(want.provider)?.resetAtMs || providerCooldownUntil(want.provider) || 0;
    out.push({ provider: want.provider, model: want.model, label, reason,
      resetAtMs: reset > Date.now() ? reset : 0,
      text: `${label}: ${reason}${reset > Date.now() ? ` · חוזר ${new Date(reset).toLocaleString("he-IL")}` : ""}` });
  }
  return out;
}
async function runQaReview(entries, { approvedProviders, translatorConfig = null, signal, onProgress, allowSlowReview = false } = {}) {
  const opts = getCurrentAiTranslateOpts();
  refreshTranslationBible(opts);
  const version = bibleVersion(state.translationBible);
  const report = { checked: 0, fixed: 0, pending: 0, uncertain: [], resolved: 0, codeChecked: 0, aiChecked: 0, genderUnknown: 0, codeFixed: 0, aiFixed: 0, qaRoutes: [], blockedUntil: 0, blockedReason: "", totalTranslated: 0, excludedAlreadyChecked: 0, weakChecked: 0, weakWaiting: 0, weakAdjudication: 0, provisionalChecked: 0, provisionalProposals: 0, byModel: {}, adjudicationQueued: 0, skippedStrong: [],
    fixedByCategory: Object.fromEntries(Object.keys(QA_CATEGORIES).map((c) => [c, 0])) };
  const todo = entries.map((e) => ({ cue: e.cue || e.c, idx: e.idx }))
    .filter(({ cue }) => cue?.original && isHebrewDialogue(cue.text)
    && state.cues.includes(cue));
  // 1) Deterministic pass over everything first (instant, no quota).
  // Fixes already applied at commit time count in this report too.
  for (const { cue } of todo) {
    if (cue.qaReview?.status === "pending" && cue.qaReview.fixes?.length && !cue.qaReview.counted) {
      report.fixed++;
      for (const cat of cue.qaReview.fixes) report.fixedByCategory[cat] = (report.fixedByCategory[cat] || 0) + 1;
      cue.qaReview.counted = true;
    }
  }
  // Upfront deterministic pass over EVERY translated line in the project
  // (1.8.54), not only the AI queue: a code-fixable gender/punctuation
  // error (e.g. שתגיע to a female addressee) is fixed immediately at QA
  // start, even if the AI reviewer has not reached that line or misses it.
  const allTranslated = state.cues.map((cue, idx) => ({ cue, idx })).filter(({ cue }) =>
    cue.original && looksUntranslatedEnglish(cue.original) && isHebrewDialogue(cue.text)
    && cue.id !== state.editingCueId && !state.editorDrafts.has(cue.id));
  for (const { cue, idx } of allTranslated) {
    const fixed = qaAutoFixLine(qaLineArgs(cue, idx));
    if (fixed.changed) {
      applyAiTranslation(cue, fixed.he, { qaFixer: "בדיקת קוד" });
      report.fixed++; report.codeFixed++;
      for (const cat of fixed.fixes) report.fixedByCategory[cat] = (report.fixedByCategory[cat] || 0) + 1;
      cue.qaReview = { ...(cue.qaReview || {}), status: "pending", bibleVersion: version,
        fixes: [...new Set([...(cue.qaReview?.fixes || []), ...fixed.fixes])], uncertain: [] };
      if (!todo.some((e) => e.idx === idx)) todo.push({ cue, idx });
    }
  }
  report.codeChecked = allTranslated.length;
  report.totalTranslated = allTranslated.length;
  report.excludedAlreadyChecked = Math.max(0, allTranslated.length - todo.length);
  qaLive.totalAll = allTranslated.length;
  qaLive.excluded = report.excludedAlreadyChecked;
  qaLive.codeTotal = allTranslated.length; qaLive.codeDone = allTranslated.length;
  qaLive.phase = "ai";
  report.genderUnknown = todo.filter(({ cue, idx }) => qaAddresseeGender(cue, idx) === "unknown"
    && /\b(you|your)\b/i.test(cue.original || "")).length;
  if (!todo.length) return report;
  // 2) Model review: largest safe batches, two workers on different
  // approved providers in parallel where possible, failover on quota.
  let routes = qaReviewRoutes(approvedProviders, translatorConfig);
  // Automatic post-run review must not stall completion on OVH anonymous
  // 31s pacing when it is the only route: queue as pending instead. The
  // dedicated QA button (explicit click) still runs it.
  if (!allowSlowReview && routes.length && routes.every((r) => r.provider === "ovh"
      && !resolveAiConfig(loadAiSettings(), "ovh").key)) routes = [];
  const deadRoutes = new Set();
  report.qaRoutes = routes.map((r) => aiModelLabel(resolveAiConfig(
    { ...loadAiSettings(), [`${r.provider}Model`]: r.model }, r.provider)));
  report.skippedStrong = qaSkippedStrongRoutes(approvedProviders, routes);
  qaLive.skippedStrong = report.skippedStrong.map((x) => x.text);
  qaLiveStart(todo.length, report);
  qaLive.totalAll = report.totalTranslated; qaLive.excluded = report.excludedAlreadyChecked;
  qaLive.codeTotal = report.codeChecked; qaLive.codeDone = report.codeChecked;
  qaLiveEvent(`🔍 בקרת איכות התחילה: ${todo.length} שורות לבדיקת AI · בדיקת קוד על ${report.codeChecked} שורות תיקנה ${report.codeFixed} מיד · נעול למודלי QA החזקים ביותר בלבד (ללא פשרות וללא מודלים חלשים) · סדר מודלי QA: ${report.qaRoutes.slice(0, 5).join(" ← ") || "אין מסלול מאושר"}`);
  const queue = [...todo];
  const inFlight = new Set();
  // Problems are NOT dumped on the user: rejected corrections, reviewer
  // uncertain lines and deterministic issues go to an adjudication phase
  // (second reviewer + bible learning + deterministic repair) below.
  const problems = new Map();
  const addProblem = (entry, reason, proposed = "", source = "reviewer") => {
    const cur = problems.get(entry.idx) || { entry, reasons: new Set(), proposed: "", sources: new Set() };
    if (reason) cur.reasons.add(reason);
    if (proposed) cur.proposed = proposed;
    cur.sources.add(source);
    problems.set(entry.idx, cur);
  };
  const firstReviewers = new Set();
  const provisionalIdx = new Set();
  const applyBatchResult = (batch, pairs, config, { corrections, uncertain, names, missing = [] }) => {
    firstReviewers.add(config.provider);
    const strongDecision = isStrongQaDecisionModel(config.provider, config.model);
    // 1.8.72: a non-strong model never decides. Its corrections and
    // name spellings are proposals only - not applied, not learned
    // into the bible - and every line it touched stays pending for a
    // tier-1 recheck. It may only flag what looks wrong.
    if (!strongDecision) {
      const byIdx = new Map(batch.map((entry) => [entry.idx, entry]));
      const proposals = new Map();
      for (const correction of corrections || []) {
        const entry = byIdx.get(correction.i);
        if (!entry || correction.he === entry.cue.text) continue;
        proposals.set(entry.idx, correction);
        report.provisionalProposals++;
        addProblem(entry,
          `הצעת תיקון זמנית מ־${aiModelLabel(config)} (לא מודל החלטה חזק) ממתינה לאישור מודל QA חזק; לא יושמה`,
          correction.he, "provisional");
      }
      for (const u of uncertain || [])
        if (byIdx.has(u.i)) addProblem(byIdx.get(u.i), u.reason, "", "provisional");
      for (const entry of batch) {
        report.provisionalChecked++;
        report.weakChecked++;
        provisionalIdx.add(entry.idx);
        for (const issue of qaCheckLine(qaLineArgs(entry.cue, entry.idx)).filter((x) => x.severity !== "fixable"))
          addProblem(entry, issue.detail, "", "deterministic");
        if (/\b(you|your)\b/i.test(entry.cue.original || "")
            && qaAddresseeGender(entry.cue, entry.idx) === "unknown"
            && /(שתגיע|תגיע|שתלך|תלך|שתבוא|תבוא|שתעשה|תעשה|אתה|תלכי|תגיעי|שתגיעי|שתלכי|צריך|צריכה)/.test(entry.cue.text || ""))
          addProblem(entry, "מגדר הנמען לא ידוע מההקשר והעברית קובעת מגדר בגוף שני; הכרע מהסצנה המלאה או נסח בלי קביעת מגדר", "", "gender-unknown");
        const proposal = proposals.get(entry.idx);
        entry.cue.qaReview = { status: "pending", bibleVersion: version,
          at: new Date().toISOString(), fixes: entry.cue.qaReview?.fixes || [],
          uncertain: [], translatorTier: entry.cue.qaReview?.translatorTier,
          translator: entry.cue.qaReview?.translator,
          reviewer: aiModelLabel(config), qaTier: qaModelTier(config.provider, config.model),
          provisional: { reviewer: aiModelLabel(config),
            qaTier: qaModelTier(config.provider, config.model),
            proposed: proposal?.he || "", reasons: proposal?.reasons || [],
            names: names?.length ? names : undefined } };
      }
      qaLiveEvent(`🔎 ${aiModelLabel(config)} בדק זמנית ${batch.length} שורות (סימון בלבד, בלי תיקונים ובלי החלטות); כולן ממתינות לבדיקה חוזרת והכרעה של מודל QA חזק.`);
      return;
    }
    if (names?.length) applyBibleNames(names);
    const byIdx = new Map(batch.map((entry) => [entry.idx, entry]));
    const correctedIds = new Set();
    for (const correction of corrections) {
      const entry = byIdx.get(correction.i);
      if (!entry || correction.he === entry.cue.text) continue;
      const dur = pairs.find((p) => p.i === correction.i)?.dur;
      const before = qaCheckLine({ ...qaLineArgs(entry.cue, entry.idx), dur })
        .filter((x) => x.severity === "error").length;
      const afterIssues = qaCheckLine({ ...qaLineArgs(entry.cue, entry.idx, correction.he), dur });
      const after = afterIssues.filter((x) => x.severity === "error").length;
      if (after > 0 && after >= before) {
        addProblem(entry,
          `הצעת תיקון של ${aiModelLabel(config)} לא עברה בדיקה חוזרת (${afterIssues.find((x) => x.severity === "error")?.detail || "שגיאה"})`,
          correction.he, "rejected");
        continue;
      }
      const original = entry.cue.text;
      applyAiTranslation(entry.cue, correction.he, { qaFixer: aiModelLabel(config) });
      correctedIds.add(correction.i);
      problems.delete(correction.i);
      report.fixed++; report.aiFixed++;
      for (const cat of correction.reasons) report.fixedByCategory[cat] = (report.fixedByCategory[cat] || 0) + 1;
      entry.cue.qaReview = { status: "fixed", bibleVersion: version, at: new Date().toISOString(),
        fixes: [...new Set([...(entry.cue.qaReview?.fixes || []), ...correction.reasons])],
        uncertain: [], original, reviewer: aiModelLabel(config),
        qaTier: qaModelTier(config.provider, config.model) };
    }
    for (const u of uncertain)
      if (byIdx.has(u.i) && !correctedIds.has(u.i)) addProblem(byIdx.get(u.i), u.reason);
    // No verdict = not checked. A second strong reviewer decides these;
    // they are never silently marked correct.
    for (const i of missing)
      if (byIdx.has(i) && !correctedIds.has(i))
        addProblem(byIdx.get(i),
          "המבקר הראשון לא החזיר הכרעה לשורה זו; בדוק אותה מול המקור מילה־מילה, כולל ניסוח ותווים נוספים, ותקן כל טעות", "", "no-verdict");
    for (const entry of batch) {
      report.checked++;
      report.aiChecked++;
      const tLabel = cueProvenance(entry.cue).translator || "לא ידוע";
      const bm = report.byModel[tLabel] || (report.byModel[tLabel] = { checked: 0, fixed: 0, errors: 0 });
      bm.checked++;
      if (correctedIds.has(entry.idx)) bm.fixed++;
      bm.errors += qaCheckLine(qaLineArgs(entry.cue, entry.idx)).filter((x) => x.severity === "error").length;
      if (qaModelTier(config.provider, config.model) >= 3) report.weakChecked++;
      if (correctedIds.has(entry.idx)) {
        // A correction can itself introduce an error: a second strong
        // reviewer verifies every corrected line against the source.
        addProblem(entry,
          "אמת את התיקון מול המקור מילה־מילה: משמעות, מגדר, שמות, מספרים, שלילה, פיסוק, ניסוח טבעי ותווים נוספים. אם התיקון שגוי או לא טבעי, החזר נוסח מתוקן", "", "verify-correction");
        entry.cue.qaReview = { ...(entry.cue.qaReview || {}), status: "pending" };
        continue;
      }
      const issues = qaCheckLine(qaLineArgs(entry.cue, entry.idx));
      for (const issue of issues.filter((x) => x.severity !== "fixable"))
        addProblem(entry, issue.detail, "", "deterministic");
      // Unknown addressee gender + gendered second-person form must never
      // silently pass, even if the AI reviewer returned no correction:
      // adjudicate with full scene context (decide, or neutral rewrite).
      if (/\b(you|your)\b/i.test(entry.cue.original || "")
          && qaAddresseeGender(entry.cue, entry.idx) === "unknown"
          && /(שתגיע|תגיע|שתלך|תלך|שתבוא|תבוא|שתעשה|תעשה|אתה|תלכי|תגיעי|שתגיעי|שתלכי|צריך|צריכה)/.test(entry.cue.text || ""))
        addProblem(entry, "מגדר הנמען לא ידוע מההקשר והעברית קובעת מגדר בגוף שני; הכרע מהסצנה המלאה או נסח בלי קביעת מגדר", "", "gender-unknown");
      const weakWaiting = entry.cue.qaReview?.translatorTier >= 3
        && qaModelTier(config.provider, config.model) >= 3;
      if (weakWaiting) report.weakWaiting++;
      // Risky lines that the first reviewer passed clean still get an
      // independent second strong review (different provider first):
      // numbers, negations, names, long/complex lines and any line with
      // a deterministic uncertainty are where a single pass misses most.
      if (!problems.has(entry.idx)) {
        const en = entry.cue.original || "", he = entry.cue.text || "";
        const risky = issues.some((x) => x.severity === "uncertain")
          || /\d/.test(en) || /\b(not|no|never|none|nothing|nobody|nowhere|neither|nor|without)\b/i.test(en)
          || /\b[A-Z][a-z]{2,}\b/.test(en.slice(1))
          || en.split(/\s+/).filter(Boolean).length >= 12
          || he.split("\n").some((l) => l.length > 42)
          || /[A-Za-z]/.test(he);
        if (risky) addProblem(entry,
          "בדיקה שנייה עצמאית מול המקור מילה־מילה: חפש טעות שהמבקר הראשון עלול היה לפספס - משמעות, מגדר ומספר, שמות, מספרים, שלילה, זמן, פיסוק, ניסוח לא טבעי ותווים או מילים שנוספו. תקן כל טעות; אם השורה תקינה לגמרי אל תחזיר תיקון", "", "verify-risky");
      }
      entry.cue.qaReview = { status: problems.has(entry.idx) || weakWaiting ? "pending" : "checked",
        bibleVersion: version, at: new Date().toISOString(),
        fixes: entry.cue.qaReview?.fixes || [], uncertain: [],
        translatorTier: entry.cue.qaReview?.translatorTier,
        translator: entry.cue.qaReview?.translator,
        reviewer: aiModelLabel(config), qaTier: qaModelTier(config.provider, config.model) };
    }
  };
  // Learn name spellings into the project bible and apply the chosen
  // spelling project-wide (variant tokens in cues mentioning the source).
  function applyBibleNames(names) {
    const bible = cleanTranslationBible(state.translationBible);
    let changed = 0;
    for (const name of names || []) {
      const source = String(name.source || "").trim(), hebrew = String(name.hebrew || "").trim();
      if (!source || !/[א-ת]/.test(hebrew)) continue;
      const existing = bible.entries.find((e) => e.source.toLowerCase() === source.toLowerCase());
      if (existing?.origin === "glossary") continue;
      if (!existing) bible.entries.push({ source, hebrew,
        gender: ["masculine", "feminine"].includes(name.gender) ? name.gender : "unknown",
        kind: ["person", "place", "term"].includes(name.kind) ? name.kind : "person", origin: "derived" });
      else if (existing.hebrew !== hebrew) existing.hebrew = hebrew;
      else continue;
      changed++;
      for (const cue of state.cues) {
        if (!cue.original?.toLowerCase().includes(source.toLowerCase()) || !isHebrewDialogue(cue.text)) continue;
        const fixed = cue.text.replace(/[א-ת][א-ת׳'"]*/g, (token) => {
          if (token === hebrew || token.length < 3) return token;
          const bare = /^[לבמשוה]/.test(token) && token.slice(1, 4) === hebrew.slice(0, 3) ? token.slice(1) : token;
          return Math.abs(bare.length - hebrew.length) <= 2 && bare.slice(0, 3) === hebrew.slice(0, 3)
            ? (bare === token ? hebrew : token[0] + hebrew) : token;
        });
        if (fixed !== cue.text) { applyAiTranslation(cue, fixed); report.fixed++; report.fixedByCategory.name++; }
      }
    }
    if (changed) state.translationBible = cleanTranslationBible(bible);
    return changed;
  }
  function extractNamesFromProblem(problem) {
    const names = [];
    const text = [...problem.reasons].join(" · ");
    for (const m of text.matchAll(/השם "([^"]+)" חייב להיכתב "([^"]+)"/g))
      names.push({ source: m[1], hebrew: m[2] });
    for (const m of text.matchAll(/(?:name|השם)\s+"?([A-Za-z][A-Za-z' -]{1,40})"?\s+(?:must be|חייב להיכתב|צריך להיכתב)\s+"?ל?([א-ת][א-ת׳'"]*)/gi))
      names.push({ source: m[1].trim(), hebrew: m[2] });
    // Unknown Hebrew name flagged (e.g. "מקרון" not in bible): pair it with
    // the capitalized source name in the English line that is not yet known.
    const unknownHe = text.match(/"([א-ת][א-ת׳'"]*)"\s*(?:לא נמצא|אינו|לא מופיע|not in)/)?.[1];
    if (unknownHe) {
      const known = new Set(cleanTranslationBible(state.translationBible).entries.map((e) => e.source.toLowerCase()));
      const sourceName = [...String(problem.entry.cue.original || "").matchAll(/\b[A-Z][a-z]{2,}(?:\s[A-Z][a-z]{2,})?\b/g)]
        .map((m) => m[0]).find((n) => !known.has(n.toLowerCase()));
      if (sourceName) names.push({ source: sourceName, hebrew: unknownHe });
    }
    return names;
  }
  // Batch ladder per QA route (1.8.54): shrink on watchdog timeout.
  const qaBatchLadder = [30, 20, 10, 5, 3, 1];
  const routeBatchSize = new Map();
  const routeFailures = [];
  qaActiveWorkers.clear();
  qaSkipCallback = () => {
    const alive = routes.filter((r) => !deadRoutes.has(qaRouteKey(r)) && !qaSkippedRoutes.has(qaRouteKey(r)));
    if (alive.length <= 1) {
      showToast("אין מודל בקרת איכות חזק נוסף מאושר כרגע.", "info");
      return;
    }
    const targetRoute = alive[0];
    const targetKey = qaRouteKey(targetRoute);
    const nextRoute = alive[1];
    const curLabel = aiModelLabel(resolveAiConfig(
      { ...loadAiSettings(), [`${targetRoute.provider}Model`]: targetRoute.model }, targetRoute.provider));
    const nextLabel = aiModelLabel(resolveAiConfig(
      { ...loadAiSettings(), [`${nextRoute.provider}Model`]: nextRoute.model }, nextRoute.provider));
    qaSkippedRoutes.add(targetKey);
    deadRoutes.add(targetKey);
    for (const w of qaActiveWorkers.values()) {
      if (w.routeId === targetKey) {
        w.skippedByUser = true;
        try { w.reqCtrl.abort(); } catch {}
      }
    }
    qaLiveEvent(`⏭ דילגת ידנית על ${curLabel} — עובר מיד למודל החזק הבא: ${nextLabel}.`);
    showToast(`עובר למודל QA הבא: ${nextLabel}`, "info");
    onProgress?.(qaLiveText(), report.checked, todo.length);
  };
  const worker = async (workerId) => {
    while (queue.length && !signal?.aborted) {
      const alive = routes.filter((r) => !deadRoutes.has(`${r.provider}:${r.model}`) && !qaSkippedRoutes.has(`${r.provider}:${r.model}`));
      if (!alive.length) return;
      // Strongest QA model first; a second worker only takes a route that
      // is not weaker than tier 2 while a stronger route is busy, so weak
      // models never dilute QA quality just for parallelism.
      const busyRoutes = new Set([...qaLive.current.values()].map((c) => c.routeId));
      const busyPerProvider = new Map();
      for (const c of qaLive.current.values())
        busyPerProvider.set(c.provider, (busyPerProvider.get(c.provider) || 0) + 1);
      // 1.8.72: while any tier-1 decision route is alive, ONLY it
      // reviews (second worker = another strong provider, never a
      // weaker model for parallelism). Weaker routes pre-screen
      // provisionally only after every strong route has failed.
      const strongAlive = alive.filter((r) => isStrongQaDecisionModel(r.provider, r.model));
      if (!strongAlive.length) return;
      const pool = strongAlive;
      // Parallel tier-1 routes: prefer a provider with nothing in flight,
      // then a second model of a busy provider (per-model quotas make this
      // a real speedup when only one strong provider is approved). Never
      // more than 2 in flight per provider, never a weaker tier.
      const step = pool.find((r) => !busyPerProvider.has(r.provider))
        || pool.find((r) => !busyRoutes.has(`${r.provider}:${r.model}`)
            && (busyPerProvider.get(r.provider) || 0) < 2)
        || null;
      if (!step) return;
      const settings = loadAiSettings();
      const config = resolveAiConfig({ ...settings, [`${step.provider}Model`]: step.model }, step.provider);
      const routeId = `${step.provider}:${step.model}`;
      const size = routeBatchSize.get(routeId) || (step.provider === "cohere" ? 8 : 30);
      // A weak reviewer never checks a weak-translated line (1.8.55):
      // those wait in queue for a strong model, not "אין הערות".
      let batch;
      if (!isStrongQaDecisionModel(step.provider, step.model)) {
        batch = queue.filter((e) => !(e.cue.qaReview?.translatorTier >= 3)).slice(0, size);
        if (!batch.length) return;
        for (const e of batch) queue.splice(queue.indexOf(e), 1);
      } else batch = queue.splice(0, size);
      const pairs = batch.map(({ cue, idx }) => qaCuePair(cue, idx));
      const label = aiModelLabel(config);
      const from = Math.min(...batch.map((e) => e.idx)) + 1;
      const to = Math.max(...batch.map((e) => e.idx)) + 1;
      qaLive.current.set(workerId, { provider: step.provider, routeId, label, from, to,
        size: batch.length, since: Date.now(),
        state: step.provider === "ovh" && !config.key ? "ממתין לקצב OVH אנונימי ואז שולח" : "שולח וממתין לתשובה" });
      renderQaLive();
      onProgress?.(qaLiveText(), report.checked, todo.length);
      // Watchdog: abort a silent request, shrink the ladder, fail over.
      const reqCtrl = new AbortController();
      const onAbort = () => reqCtrl.abort();
      signal?.addEventListener?.("abort", onAbort, { once: true });
      const timeoutMs = qaBatchTimeoutMs(batch.length);
      let watchdogFired = false;
      const workerState = { routeId, reqCtrl, skippedByUser: false };
      qaActiveWorkers.set(workerId, workerState);
      const watchdog = setTimeout(() => { watchdogFired = true; reqCtrl.abort(); }, timeoutMs);
      try {
        const result = await reviewTranslationBatch({
          pairs, opts: { ...opts, translationBible: state.translationBible, timeoutMs,
            beforeCloudSend: (provider) => {
              if (!liveApprovals(approvedProviders).has(provider))
                throw Object.assign(new Error("אישור הספק בוטל; הביקורת לא נשלחה אליו."), { kind: "route_revoked" });
            } },
          config, signal: reqCtrl.signal });
        applyBatchResult(batch, pairs, config, result);
        qaLive.lastProgressAt = Date.now();
        qaLive.lastBatchAt = Date.now();
        persistAutosave();
        firebaseSync?.dirty(true);
        refreshAllViews();
        onProgress?.(qaLiveText(), report.checked, todo.length);
      } catch (err) {
        if (signal?.aborted) { queue.unshift(...batch); return; }
        queue.unshift(...batch);
        if (workerState.skippedByUser) {
          onProgress?.(qaLiveText(), report.checked, todo.length);
          continue;
        }
        if (watchdogFired || fallbackFailureKind(err) === "timeout") {
          const smaller = qaBatchLadder.find((n) => n < batch.length);
          if (smaller) {
            routeBatchSize.set(routeId, smaller);
            const at = routes.findIndex((r) => qaRouteKey(r) === routeId);
            if (at >= 0 && routes.length > 1) routes.push(routes.splice(at, 1)[0]);
            qaLiveEvent(`⏱️ ${label} לא ענה תוך ${Math.round(timeoutMs / 1000)} שנ׳ על שורות ${from}–${to} (אצווה ${batch.length}). מקטין אצווה ל־${smaller} ומנסה שוב; אם ייתקע שוב, עובר למודל QA הבא.`);
            onProgress?.(qaLiveText(), report.checked, todo.length);
            continue;
          }
          deadRoutes.add(routeId);
          routeFailures.push({ label, reason: `לא ענה גם באצווה של שורה אחת (watchdog ${Math.round(timeoutMs / 1000)} שנ׳)`, provider: step.provider });
          qaLiveEvent(`⏱️ ${label} נתקע גם באצווה קטנה. עובר למודל QA הבא בסדר האיכות.`);
        } else {
          deadRoutes.add(routeId);
          // Account-wide quota (e.g. OpenRouter daily free requests) is
          // shared by every model of that provider: do not burn attempts
          // on its sibling tier-1 routes in this run.
          if (err?.kind === "account_quota")
            for (const r of routes) if (r.provider === step.provider) deadRoutes.add(qaRouteKey(r));
          routeFailures.push({ label, reason: shortFailReason(err), provider: step.provider,
            resetAtMs: err?.resetAtMs || getProviderStatus(step.provider)?.resetAtMs || providerCooldownUntil(step.provider) || 0 });
          qaLiveEvent(`🔍 ${label} לא זמין כרגע (${shortFailReason(err)}). עובר למודל QA הבא בסדר האיכות; מה שלא ייבדק יישאר בתור.`);
          const otherStrongLeft = routes.some((r) => !deadRoutes.has(qaRouteKey(r)) && !qaSkippedRoutes.has(qaRouteKey(r)) && isStrongQaDecisionModel(r.provider, r.model));
          if (!otherStrongLeft) {
            showAiSelfHeal(err, label);
            // 1.9.5: Silent on route failover / temporary quota wait. Error chime fires ONLY if the job actually halts with a fatal error.
          }
        }
        onProgress?.(qaLiveText(), report.checked, todo.length);
      } finally {
        clearTimeout(watchdog);
        signal?.removeEventListener?.("abort", onAbort);
        qaActiveWorkers.delete(workerId);
        qaLive.current.delete(workerId);
        renderQaLive();
        syncQaSkipButtons();
      }
    }
  };
  const fastRoutes = routes.filter((r) => r.provider !== "ovh"
    || resolveAiConfig(loadAiSettings(), "ovh").key);
  // Up to 4 parallel tier-1 workers (max 2 per provider, enforced in the
  // worker): QA speed comes from parallel strong routes, not weaker ones.
  const workerCount = Math.min(4, fastRoutes.length || 1);
  syncQaSkipButtons();
  await Promise.all(Array.from({ length: workerCount }, (_, i) => worker(i)));
  qaSkipCallback = null;
  qaActiveWorkers.clear();
  syncQaSkipButtons();
  // 3) Adjudication: resolve every problem automatically instead of
  // dumping uncertain lines on the user. Deterministic repair + bible
  // learning first, then a second reviewer (different provider when
  // possible) with the problem and any rejected proposal; a correction
  // rejected by recheck gets one repair attempt with the rejection reason.
  const issueCount = (entry, he = entry.cue.text) => qaCheckLine(qaLineArgs(entry.cue, entry.idx, he))
    .filter((x) => x.severity !== "fixable").length;
  const settleProblem = (problem, action) => {
    problems.delete(problem.entry.idx);
    report.resolved++;
    problem.entry.cue.qaReview = { status: "fixed", bibleVersion: bibleVersion(state.translationBible),
      at: new Date().toISOString(), fixes: problem.entry.cue.qaReview?.fixes || [],
      uncertain: [], resolution: action, qaTier: 1 };
  };
  for (const problem of [...problems.values()]) {
    applyBibleNames(extractNamesFromProblem(problem));
    const fixed = qaAutoFixLine(qaLineArgs(problem.entry.cue, problem.entry.idx));
    if (fixed.changed) {
      applyAiTranslation(problem.entry.cue, fixed.he, { qaFixer: "בדיקת קוד" });
      report.fixed++;
      for (const cat of fixed.fixes) report.fixedByCategory[cat] = (report.fixedByCategory[cat] || 0) + 1;
    }
    if (!issueCount(problem.entry) && [...problem.sources].every((src) => src === "deterministic"))
      settleProblem(problem, "נפתר אוטומטית בבדיקת קוד/ספר שמות");
  }
  const adjudicateRound = async (round) => {
    const pendingProblems = [...problems.values()];
    if (!pendingProblems.length || signal?.aborted) return;
    qaLive.phase = "adjudicate";
    if (round === 1) { qaLive.adjTotal = problems.size; qaLive.adjDone = 0; }
    const alive = routes.filter((r) => !deadRoutes.has(`${r.provider}:${r.model}`));
    // Strongest adjudicator first (1.8.54): a different provider only
    // breaks ties within the same tier; Flash-Lite never beats a strong
    // route just for being a different provider.
    // 1.8.72: adjudication is a decision - tier-1 models only, ever.
    // No weak adjudication after 48h, no Flash-Lite/Cohere verdict:
    // if no strong route is alive the problems queue for renewal.
    let ordered = alive.filter((r) => isStrongQaDecisionModel(r.provider, r.model))
      // Independent second reviewer first (different provider than the
      // first pass), strongest first within that group.
      .sort((a, b) => ((firstReviewers.has(a.provider) ? 1 : 0) - (firstReviewers.has(b.provider) ? 1 : 0))
        || (qaModelRank(a.provider, a.model) - qaModelRank(b.provider, b.model)));
    if (!ordered.length) {
      const strongerWaiting = report.skippedStrong.filter((x) => x.resetAtMs > Date.now());
      const strongerDead = routeFailures.filter((f) => f.resetAtMs > Date.now());
      const earliestStrong = Math.min(...[...strongerWaiting, ...strongerDead].map((x) => x.resetAtMs), Infinity);
      report.adjudicationQueued = problems.size;
      if (Number.isFinite(earliestStrong)) {
        report.blockedUntil = report.blockedUntil && report.blockedUntil < earliestStrong
          ? report.blockedUntil : earliestStrong;
        qaLiveEvent(`⏸️ הכרעת ${problems.size} אי־ודאויות ממתינה למודל QA חזק (חוזר ${new Date(earliestStrong).toLocaleString("he-IL")}); לא מכריעים במודל חלש.`);
      } else {
        qaLiveEvent(`⏸️ הכרעת ${problems.size} אי־ודאויות ממתינה למודל QA חזק; הספקים לא פרסמו זמן חידוש, והתור ימשיך אוטומטית בבדיקה החוזרת.`);
      }
      return;
    }
    // OVH anonymous pacing (31s/send) must never stall adjudication:
    // prefer any other route; if only OVH-anonymous remains, leave the
    // lines uncertain for the QA button instead of blocking the run.
    const nonPaced = ordered.filter((r) => r.provider !== "ovh"
      || resolveAiConfig(loadAiSettings(), "ovh").key);
    if (!nonPaced.length) return;
    ordered = nonPaced;
    for (let at = 0; at < pendingProblems.length; at += 15) {
      if (signal?.aborted) return;
      const batchProblems = pendingProblems.slice(at, at + 15)
        .filter((problem) => problems.has(problem.entry.idx));
      if (!batchProblems.length) continue;
      let done = false;
      for (const step of ordered) {
        if (deadRoutes.has(`${step.provider}:${step.model}`)) continue;
        const settings = loadAiSettings();
        const config = resolveAiConfig({ ...settings, [`${step.provider}Model`]: step.model }, step.provider);
        const pairs = batchProblems.map((problem) => {
          const idx = problem.entry.idx;
          const neighbor = (j) => state.cues[j] ? { en: state.cues[j].original || "", he: state.cues[j].text || "" } : null;
          return { ...qaCuePair(problem.entry.cue, idx),
            problem: [...problem.reasons].join(" · "),
            proposed: problem.proposed || "",
            context: [neighbor(idx - 1), neighbor(idx + 1)].filter(Boolean) };
        });
        qaLive.current.set("adjudicate", { provider: step.provider, label: aiModelLabel(config),
          from: Math.min(...batchProblems.map((p) => p.entry.idx)) + 1,
          to: Math.max(...batchProblems.map((p) => p.entry.idx)) + 1,
          size: batchProblems.length, since: Date.now(),
          state: `מכריע אי־ודאויות (${round === 1 ? "מבקר שני" : "ניסיון תיקון חוזר"}), נותרו ${problems.size}` });
        renderQaLive();
        onProgress?.(qaLiveText(), report.checked, todo.length);
        try {
          const result = await reviewTranslationBatch({ pairs,
            opts: { ...opts, translationBible: state.translationBible, adjudicate: true,
              beforeCloudSend: (provider) => {
                if (!liveApprovals(approvedProviders).has(provider))
                  throw Object.assign(new Error("אישור הספק בוטל; ההכרעה לא נשלחה אליו."), { kind: "route_revoked" });
              } },
            config, signal });
          if (result.names?.length) applyBibleNames(result.names);
          for (const problem of batchProblems) {
            const correction = result.corrections.find((c) => c.i === problem.entry.idx);
            if (!correction) {
              // No verdict from the second reviewer either: keep the
              // problem for the next round instead of settling it.
              if ((result.missing || []).includes(problem.entry.idx)) continue;
              if (!issueCount(problem.entry)) settleProblem(problem, "המבקר השני אישר שהשורה תקינה");
              continue;
            }
            const before = issueCount(problem.entry);
            const afterIssues = qaCheckLine(qaLineArgs(problem.entry.cue, problem.entry.idx, correction.he));
            const after = afterIssues.filter((x) => x.severity !== "fixable").length;
            if (correction.he === problem.entry.cue.text && after === 0) {
              settleProblem(problem, "המבקר השני אישר את הנוסח הנוכחי אחרי תיקון אוטומטי");
            } else if (correction.he !== problem.entry.cue.text && (after === 0 || after < before)) {
              applyAiTranslation(problem.entry.cue, correction.he, { qaFixer: aiModelLabel(config) });
              report.fixed++;
              for (const cat of correction.reasons) report.fixedByCategory[cat] = (report.fixedByCategory[cat] || 0) + 1;
              settleProblem(problem, `נפתר אוטומטית על ידי ${aiModelLabel(config)}`);
            } else if (round === 1) {
              problem.proposed = correction.he;
              problem.reasons.add(`הצעת ההכרעה נדחתה בבדיקה חוזרת (${afterIssues.find((x) => x.severity !== "fixable")?.detail || "לא שיפרה"}); תקן את סיבת הדחייה`);
            }
          }
          done = true;
          qaLive.adjDone = Math.max(qaLive.adjDone, qaLive.adjTotal - problems.size);
          qaLive.current.delete("adjudicate");
          qaLive.lastProgressAt = Date.now(); qaLive.lastBatchAt = Date.now();
          persistAutosave();
          firebaseSync?.dirty(true);
          refreshAllViews();
          break;
        } catch (err) {
          if (signal?.aborted) return;
          deadRoutes.add(`${step.provider}:${step.model}`);
        }
      }
      if (!done) return;
    }
  };
  await adjudicateRound(1);
  await adjudicateRound(2);
  for (const problem of problems.values()) {
    const reasons = [...problem.reasons];
    problem.entry.cue.qaReview = { status: "uncertain", bibleVersion: bibleVersion(state.translationBible),
      at: new Date().toISOString(), fixes: problem.entry.cue.qaReview?.fixes || [], uncertain: reasons };
    report.uncertain.push({ idx: problem.entry.idx, reason: reasons[0] || "לא ודאי",
      action: report.adjudicationQueued ? "ההכרעה ממתינה למודל QA חזק שיחזור מהמכסה; לא הוכרעה במודל חלש. לחץ בקרת איכות אחרי החידוש." : "האתר ניסה פתרון אוטומטי (קוד, ספר שמות ומבקר שני) ולא הצליח להכריע בלי סיכון; השורה נשארה כפי שהיא. לחיצה נוספת על בקרת איכות אחרי חידוש מכסה תנסה שוב." });
  }
  problems.clear();
  const unresolvedProvisional = [...provisionalIdx].filter((idx) =>
    ["pending", "uncertain"].includes(state.cues[idx]?.qaReview?.status)).length;
  report.pending = queue.length + unresolvedProvisional + (report.adjudicationQueued || 0);
  for (const { cue } of queue)
    cue.qaReview = { ...(cue.qaReview || {}), status: "pending", bibleVersion: version, uncertain: cue.qaReview?.uncertain || [] };
  try {
    if (report.pending) localStorage.setItem(QA_QUEUE_KEY, JSON.stringify(
      { projectId: state.projectId, pending: report.pending, at: new Date().toISOString() }));
    else localStorage.removeItem(QA_QUEUE_KEY);
  } catch {}
  report.genderUnknown = report.uncertain.filter((u) => /מגדר|זכר|נקבה/.test(u.reason)).length;
  if (report.pending) {
    const future = [...routeFailures.map((f) => f.resetAtMs),
      ...(report.skippedStrong || []).map((x) => x.resetAtMs)].filter((t) => t > Date.now());
    report.blockedUntil = future.length ? Math.min(...future) : (report.blockedUntil || 0);
    const reasons = routeFailures.map((f) => `${f.label}: ${f.reason}`).join(" · ");
    report.blockedReason = `בקרת האיכות ממתינה למודל QA חזק: ${report.pending} שורות בתור לבדיקה חוזרת/הכרעה${report.provisionalChecked ? ` (${report.provisionalChecked} נבדקו זמנית במודל לא־חזק, בלי תיקונים)` : ""}${reasons ? ` (${reasons})` : ""}` +
      (report.blockedUntil
        ? `. חידוש מוקדם ביותר ${new Date(report.blockedUntil).toLocaleString("he-IL")} (בעוד ${qaFmtDur(report.blockedUntil - Date.now())}); לחץ בקרת איכות אחרי החידוש והיא תמשיך מהתור.`
        : ". הספקים לא פרסמו זמן חידוש מדויק; התור נשמר וימשיך בלחיצה הבאה על בקרת איכות.");
    qaLiveEvent(`⏸️ ${report.blockedReason}`);
  }
  persistAutosave(true);
  firebaseSync?.dirty(true);
  refreshAllViews();
  qaLiveStop(report.pending ? `⏸️ בקרת איכות ממתינה למכסה · נבדקו ${report.checked}/${todo.length} · נותרו ${report.pending} בתור`
    : `✅ בקרת איכות הסתיימה · נבדקו ${report.checked} · תוקנו ${report.fixed} (קוד ${report.codeFixed}, AI ${report.aiFixed})`, report.pending);
  return report;
}
// Dedicated QA button (Meir, 2026-12-19): prominent in the AI window and in
// בקרת איכות, works anytime - after translation, on partial projects too.
// One click: instant deterministic scan, then fast AI review of every
// translated line not yet passed at the current bible version (or with a
// deterministic issue), live progress, cancel/resume, auto-apply fixes.
async function runQaButton() {
  if (qaReviewController) { qaReviewController.abort(); return; }
  if (state.aiAbortCtrl || state.singleAiController)
    return showToast("יש תרגום פעיל. בקרת האיכות תרוץ אוטומטית בסיומו, או עצור אותו ואז לחץ שוב.", "info");
  const opts = getCurrentAiTranslateOpts();
  refreshTranslationBible(opts);
  const translated = state.cues.map((cue, idx) => ({ cue, idx })).filter(({ cue }) =>
    cue.original && looksUntranslatedEnglish(cue.original) && isHebrewDialogue(cue.text)
    && cue.id !== state.editingCueId && !state.editorDrafts.has(cue.id));
  const status = $("qaReviewStatus");
  const setStatus = (msg, done, total) => {
    if (status) status.textContent = msg;
    const box = $("aiProgressBox");
    if (box && !$("aiTranslateModal").classList.contains("hidden")) {
      box.classList.remove("hidden");
      $("aiProgressLabel").textContent = "🔍 בקרת איכות AI · זכר/נקבה ופיסוק";
      $("aiProgressLog").textContent = msg;
      if (total) $("aiProgressPct").textContent = `${renderProgressBars()}%`;
    } else if (total) renderProgressBars();
    updateAiRunIndicators({ running: true, phase: "qa" });
  };
  if (!translated.length) {
    setStatus("אין עדיין שורות מתורגמות לבדיקה. תרגם קודם, ואז לחץ בקרת איכות AI.");
    return showToast("אין עדיין שורות מתורגמות לבדיקה.", "info");
  }
  // Instant deterministic scan of the whole project first.
  let deterministicIssues = 0;
  for (const { cue, idx } of translated)
    deterministicIssues += qaCheckLine(qaLineArgs(cue, idx))
      .filter((x) => x.severity === "error").length;
  const entries = qaPendingCues();
  if (!entries.length && !deterministicIssues) {
    const msg = `🔍 בקרת איכות AI: נבדקו ${translated.length} שורות מתורגמות. לא נמצאו תיקונים — זכר/נקבה, פיסוק, שמות ונאמנות תקינים בבדיקה האחרונה.`;
    setStatus(msg, translated.length, translated.length);
    renderQaReport({ checked: translated.length, fixed: 0, pending: 0, uncertain: [], resolved: 0,
      fixedByCategory: {} });
    if (status) status.textContent = msg;
    updateAiRunIndicators({ running: false, phase: "qa", finished: bottomProgressCounts().missing === 0,
      summary: `✅ בקרת איכות הסתיימה · לא נמצאו תיקונים · ${new Date().toLocaleTimeString("he-IL", { timeStyle: "short" })}` });
    return showToast("🔍 לא נמצאו תיקונים.", "success");
  }
  const approved = currentApprovals(loadAiSettings(), opts);
  if (!qaReviewRoutes(approved).length) {
    const resets = qaSkippedStrongRoutes(approved, []).map((x) => x.resetAtMs).filter((t) => t > Date.now());
    armContinuation(resets.length ? Math.min(...resets) : 0);
    setStatus("בקרת איכות AI נעולה למודלים החזקים והמדויקים בלבד (לא מתפשרת על מודל חלש). אשר ספק חזק זמין ברשימה למעלה (למשל Gemini / Qwen / GLM-5.3 / Nemotron 3 Ultra) או המתן לחידוש המכסה — כל השורות נשמרות בתור.");
    return showToast("אשר ספק אחד לפחות לבקרת איכות AI.", "info");
  }
  pushUndo();
  qaReviewController = new AbortController();
  const buttons = [$("btnAiQaReview"), $("btnQaReviewProject")].filter(Boolean);
  for (const btn of buttons) btn.textContent = "⏹ עצור בקרת איכות (אפשר להמשיך אחר כך)";
  try {
    const report = await runQaReview(entries.length ? entries : translated,
      { approvedProviders: approved, signal: qaReviewController.signal,
        onProgress: setStatus, allowSlowReview: true });
    const text = renderQaReport(report);
    if (status) status.textContent = text;
    const counts = bottomProgressCounts();
    const allDone = counts.missing === 0 && !report.pending && !report.uncertain.length;
    const resumeAt = report.pending ? armContinuation(report.blockedUntil) : 0;
    updateAiRunIndicators({ running: false, phase: "qa", finished: allDone,
      summary: allDone
        ? `✅ התרגום הושלם 100% · בקרת איכות הסתיימה · נבדקו ${report.checked} · תוקנו ${report.fixed}${report.uncertain.length ? ` · נותרו ${report.uncertain.length} לא ודאיות` : ""} · ${new Date().toLocaleTimeString("he-IL", { timeStyle: "short" })}`
        : `בקרת איכות: נבדקו ${report.checked} בהרצה זו · תוקנו ${report.fixed}${report.pending ? ` · ${report.pending} מההרצה ממתינות למכסה, המשך אוטומטי ב-${fmtResetAt(resumeAt)}` : ""}${report.uncertain.length ? ` · ${report.uncertain.length} לא ודאיות` : ""}` });
    showToast(qaReportHeadline(report), report.pending ? "info" : "success");
  } finally {
    qaReviewController = null;
    for (const btn of buttons) btn.textContent = "🔍 בקרת איכות AI · זכר/נקבה ופיסוק";
    // Re-derive buttons now that nothing is running: no frozen עצור (1.8.69).
    renderCornerSubtitleStatus();
  }
}
const runProjectQaReview = runQaButton;


function isAiTranslationTarget(cue, opts) {
  const source = (cue.original || cue.text || "").trim();
  return looksUntranslatedEnglish(source) && !(opts.preservedRomaji ? opts.preservedRomaji.has(cue) : isPreservedRomaji(cue, opts))
    && (!opts.onlyUntranslated || !isHebrewDialogue(cue.text) && !hasAiTranslation(cue));
}

let comparison = null;
let comparisonController = null;
function renderQualityComparison() {
  const panel = $("aiComparePanel");
  if (!panel) return;
  if (!comparison) { panel.classList.add("hidden"); return; }
  panel.classList.remove("hidden");
  $("aiCompareCaption").textContent = `${comparison.scene.items.length} כתוביות לדוגמה. ${comparison.scene.context.length} שורות סמוכות יצורפו להקשר בלבד, לצד שם ומילון אם מילאת אותם.`;
  $("aiCompareChosen").textContent = aiModelLabel(comparison.configA);
  $("aiCompareRows").innerHTML = comparison.scene.items.map((cue) => {
    const columns = comparison.results.map((result) => {
      const line = result?.find((entry) => entry.i === cue.i)?.he;
      if (!line) return '<div class="muted" aria-label="אין תוצאה">…</div>';
      const { cps, maxCps, maxLine, lines } = cueReadingMetrics(line, cue.dur, comparison.opts.genre);
      return `<div><p class="compare-dialogue" dir="${cueDisplayDirection(line)}">${escapeHtml(line)}</p><span class="badge ${cps > maxCps || maxLine > 42 || lines > 2 ? "badge-warn" : "badge-ok"}" dir="ltr">${cps.toFixed(1)} CPS</span></div>`;
    });
    return `<article class="compare-row"><p class="compare-source" dir="auto">${escapeHtml(cue.en)} <small dir="ltr">${cue.dur.toFixed(1)}s</small></p><div class="compare-columns">${columns.join("")}</div></article>`;
  }).join("");
}
function prepareQualityComparison() {
  if (comparisonController) return;
  comparison = null;
  renderQualityComparison();
  const opts = getCurrentAiTranslateOpts();
  try {
    const configA = configFromPicker(QUICK_MODEL, opts.provider);
    if (configA.provider === "local") throw new Error("בחר מודל ענן חינמי להשוואה. התרגום המקומי לא משתמש בהקשר הענן.");
    validateAiConfig(configA);
    const cues = committedCues();
    const now = $("videoPlayer").currentTime || 0;
    const preservedRomaji = findPreservedRomaji(cues, opts);
    const candidates = cues.map((c, idx) => ({ c, idx })).filter(({ c }) => isAiTranslationTarget(c, { ...opts, preservedRomaji, onlyUntranslated: false }));
    const first = candidates.findIndex(({ c }) => c.end > now);
    if (first < 0) throw new Error("אין כתוביות מקור באנגלית מנקודת הצפייה. בחר קטע מוקדם יותר או טען כתוביות מקור.");
    const selected = candidates.slice(first, first + 6).filter(({ c }) => c.start <= candidates[first].c.start + 20);
    const scene = prepareTranslationScene(cues, selected.map(({ idx }) => idx), { ...opts, useContinuity: false });
    refreshTranslationBible(opts);
    comparison = { scene, opts, configA: { provider: configA.provider, model: configA.model }, results: [null, null] };
    $("aiPanelNotice").textContent = "";
    $("aiCompareStatus").textContent = "";
    $("aiCompareProvider").value = configA.provider;
    $("aiCompareProvider").onchange();
    $("aiCompareSecond").textContent = "מודל ב׳";
    renderQualityComparison();
  } catch (err) { $("aiPanelNotice").textContent = err.message; }
}
async function runQualityComparison() {
  if (comparisonController || !comparison) return;
  if (state.aiAbortCtrl || state.singleAiController) { $("aiCompareStatus").textContent = "עצור את התרגום הפעיל או המתן שיסתיים."; return; }
  const job = comparison, providerB = $("aiCompareProvider").value;
  const modelB = $("aiCompareModel").value.trim();
  let configA, configB;
  try {
    configA = resolveAiConfig({ ...loadAiSettings(), [`${job.configA.provider}Model`]: job.configA.model }, job.configA.provider);
    validateAiConfig(configA);
    if (!modelB) throw new Error("בחר מזהה מודל ב׳.");
    configB = resolveAiConfig({ ...loadAiSettings(), [`${providerB}Model`]: modelB }, providerB);
    validateAiConfig(configB);
    if (aiModelLabel(configB) === aiModelLabel(job.configA)) throw new Error("בחר שני מודלים שונים.");
  } catch (err) { $("aiCompareStatus").textContent = err.message; return; }
  if (configA.provider !== configB.provider && !confirm(`לשלוח את קטע הכתוביות, השורות הסמוכות, שם היצירה והמילון ל-${AI_LABELS[configA.provider]} וגם ל-${AI_LABELS[configB.provider]} לצורך השוואה זו בלבד?`)) {
    $("aiCompareStatus").textContent = "ההשוואה בוטלה. לא נשלחו כתוביות.";
    return;
  }
  job.results = [null, null];
  $("aiCompareSecond").textContent = aiModelLabel(configB);
  const controller = comparisonController = new AbortController();
  $("aiCompareProvider").disabled = true;
  $("aiCompareModel").disabled = true;
  $("btnRunAiCompare").disabled = true;
  $("btnPrepareAiCompare").disabled = true;
  $("btnStopAiCompare").classList.remove("hidden");
  $("aiCompareStatus").textContent = "משווה את אותו הקטע בשני המודלים…";
  renderQualityComparison();
  try {
    const configs = [configA, configB];
    // Validate both routes before sending the scene to either provider.
    for (const config of configs) await checkFreeCloudConfig(config, controller.signal);
    const failed = [];
    for (const [i, config] of configs.entries()) {
      if (controller.signal.aborted) break;
      try {
        const rows = await translateCueBatch({ ...job.scene, opts: job.opts, config, signal: controller.signal });
        if (!controller.signal.aborted) { job.results[i] = rows; renderQualityComparison(); }
      } catch (err) {
        failed.push(`${i ? "ב׳" : "א׳"}: ${err.message}`);
        if (["auth", "billing", "account_quota", "catalog", "free_key"].includes(err.kind)) break;
      }
    }
    if (controller.signal.aborted) { $("aiCompareStatus").textContent = "ההשוואה נעצרה. לא שונו כתוביות."; return; }
    $("aiCompareStatus").textContent = failed.length ? `${failed.join(" | ")} לא הופעל מודל חלופי.` : "ההשוואה הושלמה. בדוק משמעות, מגדר וטבעיות מול המקור. לא שונו כתוביות.";
  } catch (err) {
    $("aiCompareStatus").textContent = controller.signal.aborted ? "ההשוואה נעצרה. לא שונו כתוביות." : `${err.message} ההשוואה לא הופעלה.`;
  } finally {
    comparisonController = null;
    $("aiCompareProvider").disabled = false;
    $("aiCompareModel").disabled = false;
    $("btnRunAiCompare").disabled = false;
    $("btnPrepareAiCompare").disabled = false;
    $("btnStopAiCompare").classList.add("hidden");
  }
}

function updateAiResetButton() {
  const btn = $("btnResetAiTranslation");
  if (!btn) return;
  btn.disabled = Boolean(state.aiAbortCtrl || state.singleAiController);
}

function resetAiTranslations() {
  if (state.aiAbortCtrl || state.singleAiController) return;
  const eligible = state.cues.filter((cue) => hasAiTranslation(cue)
    && cue.id !== state.editingCueId && !state.editorDrafts.has(cue.id));
  if (!eligible.length) {
    $("aiPanelNotice").textContent = "אין שורות AI שניתן לבטל בבטחה. עריכות ידניות, טיוטות ותרגומים מגרסאות קודמות לא שונו.";
    return;
  }
  if (!confirm(`לבטל תרגום AI ב-${eligible.length} שורות ולהחזיר את הטקסט שלפני התרגום? תזמונים, עיצוב ועריכות ידניות לא ישתנו. אפשר לשחזר את התרגום עם כפתור הביטול.`)) return;
  pushUndo();
  eligible.forEach(removeAiTranslation);
  persistAutosave(true);
  refreshAllViews();
  $("aiProgressBox").classList.add("hidden");
  renderFallbackEvents([]);
  updateAiRunIndicators({ running: false });
  $("aiPanelNotice").textContent = `התרגום בוטל ב-${eligible.length} שורות. אפשר לבחור מודל ולהתחיל שוב, או לבטל את הפעולה מהנגן.`;
  showToast($("aiPanelNotice").textContent, "success");
}

async function translateSingleCueById(cueId, btnEl = null, onceConfig = null) {
  const idx = state.cues.findIndex((c) => c.id === cueId);
  if (idx === -1) return;
  const cue = state.cues[idx];
  const srcText = cue.original || cue.text;
  const opts = getCurrentAiTranslateOpts();
  if (state.aiAbortCtrl || state.singleAiController || comparisonController) return showToast("יש כבר פעולת תרגום או השוואה פעילה.", "info");
  if (findPreservedRomaji(state.cues, opts).has(cue)) {
    const message = "שורת רומאג׳י זוהתה ולא נשלחה לתרגום.";
    if (state.editingCueId === cueId) $("oveAiRunStatus").textContent = message;
    return showToast(message, "info");
  }
  if (!looksUntranslatedEnglish(srcText)) return showToast("אין מקור אנגלי לתרגום בשורה זו.", "info");

  const origLabel = btnEl?.textContent;
  const editorSnapshot = state.editingCueId === cueId ? state.editingCueSnapshot : null;
  const inlineStatus = (message) => {
    if (editorSnapshot && state.editingCueId === cueId && state.editingCueSnapshot === editorSnapshot) {
      $("oveAiRunStatus").textContent = message;
      return true;
    }
    return false;
  };
  const srcRevision = cue.text;
  const provenanceRevision = cue.aiTranslation;
  const originalRevision = cue.original;
  const startRevision = cue.start, endRevision = cue.end;
  if (btnEl) { btnEl.disabled = true; btnEl.textContent = "⏳"; }
  const ctrl = state.singleAiController = new AbortController();
  updateAiResetButton();
  setBusy(true);

  try {
    // One-cue actions are explicitly manual. The ranked list applies to batch runs only.
    // A one-time picker override never touches saved settings, the ranked order
    // or any running episode route; it reuses the provider's saved credential.
    const config = onceConfig || configFromPicker(QUICK_MODEL, $("aiProviderQuick").value);
    refreshTranslationBible(opts);
    inlineStatus(`מתרגם עם ${aiModelLabel(config)}…`);
    const res = await translateCueBatch({
      ...prepareTranslationScene(state.cues, [idx], { ...opts, useContinuity: false, omitCue: (item) => item !== cue && item.id === state.editingCueId }),
      opts: { ...opts, strictNameFidelity: true, allowLocalDownload: config.provider === "local" }, signal: ctrl.signal, config
    });
    if (res?.[0]?.he) {
      if (!state.cues.includes(cue) || cue.text !== srcRevision || cue.aiTranslation !== provenanceRevision || cue.original !== originalRevision || cue.start !== startRevision || cue.end !== endRevision || (editorSnapshot && editorSnapshot !== state.editingCueSnapshot)) {
        return showToast("השורה השתנתה לפני קבלת התרגום, ולכן התרגום לא החליף את העריכה שלך.", "info");
      }
      if (!editorSnapshot) pushUndo();
      applyAiTranslation(cue, qaCommitLine(cue, res[0].he, opts, config), { translator: aiModelLabel(config), translatorTier: qaModelTier(config.provider, config.model) });
      if (qaEnabled() && config.provider !== "local") {
        // OVH anonymous pacing is 31s between sends to the same model:
        // a one-line review there would stall the editor. Deterministic
        // QA already ran; the line stays pending for the QA button.
        const routes = qaReviewRoutes(new Set([config.provider]), config);
        const pacedSameRoute = config.provider === "ovh" && !config.key
          && routes.length > 0 && routes.every((r) => r.provider === "ovh");
        if (!pacedSameRoute) {
          inlineStatus(`בודק איכות · זכר/נקבה ופיסוק…`);
          await runQaReview([{ cue, idx }], { approvedProviders: new Set([config.provider]),
            translatorConfig: config, signal: ctrl.signal }).catch(() => null);
        }
      }
      if (state.editingCueId === cue.id) {
        $("oveTextInput").value = cue.text;
        updateOveCps(cue);
        syncOveHistoryButtons(cue);
      }
      persistAutosave();
      refreshAllViews();
      inlineStatus(`הכתובית תורגמה עם ${aiModelLabel(config)}.`);
      showToast("✨ השורה תורגמה", "success");
    }
  } catch (err) {
    const details = err.status === 403 && err.kind === "auth" ? "הספק לא אישר גישה (HTTP 403). לפרטים: בדוק את המודל בהגדרות." : err.message;
    const message = `${details} הכתובית לא שונתה. לא הופעל גיבוי.`;
    if (!inlineStatus(message)) showToast(`שגיאת תרגום: ${message} לבחירת מנוע אחר, פתח את חלון תרגום AI.`, "error");
  } finally {
    state.singleAiController = null;
    updateAiResetButton();
    if (btnEl) { btnEl.disabled = false; btnEl.textContent = origLabel; }
    setBusy(false);
  }
}

// סיבה קצרה וברורה לכשל של מנוע, לתצוגה בדיווח המעברים
function shortFailReason(err) {
  const base = shortFailReasonBase(err);
  return err?.status && !/HTTP/.test(base) ? `${base} (HTTP ${err.status})` : base;
}
function shortFailReasonBase(err) {
  if (err?.openRouterDiagnostic) return err.message;
  switch (fallbackFailureKind(err)) {
    case "direct_quota": return "הספק דיווח על מגבלת קצב או מכסה (HTTP 429). ספק זה ידולג בהרצה הנוכחית";
    case "provider_cooldown": return "הספק ביקש להמתין (HTTP 429). ספק זה ידולג בהרצה הנוכחית";
    case "auth": return err.status === 403 ? "הספק לא אישר גישה (HTTP 403). ספק זה ידולג בהרצה הנוכחית" : "המפתח נדחה או שאין הרשאה";
    case "quota": return "מכסת המודל נגמרה";
    case "account_quota": return "המכסה החינמית של הספק לא זמינה";
    case "billing": return "הספק דחה את הבקשה בגלל מכסה, יתרה או חיוב. לא בוצע מעבר למסלול בתשלום";
    case "free_key": return err.message || "המפתח לא אומת למסלול החינמי";
    case "classic_wait": return "לא נפתח חלון Classic חינמי נוסף";
    case "ratelimit": return "חריגה מקצב הבקשות";
    case "model_gone": return /קטלוג/.test(err?.message || "") ? err.message : "המודל לא זמין או הוצא משימוש";
    case "catalog": return "לא ניתן לאמת את הקטלוג החינמי; הכתוביות לא נשלחו למודל";
    case "ovh_long_quota": case "classic_model": case "classic_unavailable":
    case "batch_size": case "content_blocked": case "request_format": return err.message;
    case "model_backoff": return "מזהה המודל נדחה לאחרונה והבקשה למודל דולגה";
    case "server": return err.status ? `הספק לא זמין כרגע (HTTP ${err.status})` : "הספק לא זמין כרגע";
    case "timeout": return "זמן ההמתנה לספק הסתיים";
    case "network": return "אין חיבור לספק";
    case "bad_response": {
      const detail = err?.message || "התקבלה תגובה לא תקינה מהמודל";
      const separator = detail.indexOf(": ");
      return (separator >= 0 ? detail.slice(separator + 2) : detail).replace(/[.\s]+$/, "");
    }
    default: return err?.message || "שגיאה לא ידועה";
  }
}

// One stop diagnosis. A catalog failure is not the same thing as a retired model.
function preciseFailure(err, failure, provider) {
  const resume = ' אחר כך לחץ «המשך שורות חסרות».';
  const model = isTabKeyProvider(provider) ? 'בחר מודל אחר מהרשימה המובנית; הזכאות תלויה בחשבון הספק.' : 'ברשימת הסדר הסר את המודל הזה או העבר אותו למטה. בבחירה ידנית, טען את קטלוג הספק ובחר מודל חינמי אחר.';
  if (err?.openRouterDiagnostic && !["provider_cooldown", "ratelimit"].includes(failure)) return err.message;
  switch (failure) {
    case "classic_model": case "classic_unavailable": return `${err.message} בחר ספק אחר או בדוק את התרגום המקומי.`;
    case "ovh_long_quota": return err.message;
    case "batch_size": return `${err.message} הקטן את האצווה או בחר מודל אחר.`;
    case "content_blocked": return `${err.message} אפשר לבדוק את השורות שלא נשמרו ידנית או להשתמש בתרגום מקומי בדפדפן תומך.`;
    case "request_format": return err.message;
    case "model_gone": return `${err.message.includes("לא נשלחו") ? "המודל לא מופיע בקטלוג החינמי; לא נשלחו אליו כתוביות" : "הספק דחה את מזהה המודל"}${err.status ? ` (HTTP ${err.status})` : ""}. ${model}${resume}`;
    case "model_backoff": return `מזהה המודל נדחה לאחרונה. ${model}${resume}`;
    case "catalog": return err.message;
    case "direct_quota": return "הספק דיווח על מגבלת קצב או מכסה (HTTP 429). בדוק את המכסה ב-AI Studio או ב-GroqCloud לפי המסלול שנבחר. לא תישלח בקשה למודל אחר באותו ספק כדי לעקוף את המגבלה.";
    case "provider_cooldown":
    case "ratelimit": return "הספק הגביל את קצב הבקשות (HTTP 429). פעל לפי זמן ההמתנה אם נמסר; אחרת נסה שוב מאוחר יותר או בחר ספק אחר. לא יוחלף מפתח כדי לעקוף את המגבלה.";
    case "classic_wait": return "חלון הבקשות החינמי של Classic עדיין סגור. חכה למועד שהספק מסר או עבור ל-OVHcloud ללא מפתח.";
    case "quota": return "מכסת המודל או הספק נוצלה. המתן לחידוש המכסה אם מועד דווח, או בחר ספק אחר.";
    case "account_quota": return "מכסת החשבון החינמית אינה זמינה. בדוק את המכסה בדף החשבון של הספק או בחר ספק אחר. לא יוחלף מפתח כדי לעקוף את המכסה.";
    case "billing": return "הספק דחה את הבקשה בגלל תנאי מכסה, יתרה או חיוב. לא הופעל מסלול בתשלום. בדוק את המכסה החינמית בדף החשבון, או בחר מסלול חינמי אחר.";
    case "auth":
      if (err.status === 403 || err.geminiAuthDiagnostic || (provider === "gemini" && err.status === 400) || !Object.hasOwn(AI_KEY_LINKS, provider)) return err.message;
      return `הספק דחה את האימות${err.status ? ` (HTTP ${err.status})` : ""}. פתח את דף המפתחות של הספק וודא שהמפתח פעיל ומורשה. אם פג או בוטל, צור מפתח אצל אותו ספק ועדכן אותו בהגדרות התרגום.${resume}`;
    case "free_key": return err.message;
    case "network": return `הדפדפן לא הצליח להתחבר לספק. בדוק אינטרנט, VPN וחוסמי תוכן. אם רק הספק הזה לא נפתח, נסה ספק אחר.${resume}`;
    case "timeout": return `הספק לא ענה בזמן. נסה שוב או בחר ספק אחר.${resume}`;
    case "server": return err?.stage === "preflight"
      ? `בדיקת הגישה לספק נכשלה לפני שליחת כתוביות${err.status ? ` (HTTP ${err.status})` : ""}. נסה שוב מאוחר יותר או בחר ספק אחר.`
      : `הספק דיווח על תקלה זמנית${err?.status ? ` (HTTP ${err.status})` : ""}. זה לא מעיד על מפתח שגוי. נסה שוב מאוחר יותר או בחר ספק אחר.${resume}`;
    case "bad_response": return err?.fidelity ? `${shortFailReason(err)}. בחר מודל אחר, או תקן את הכתיב הצפוי במילון אם הוא שגוי.` : `${shortFailReason(err)}. הקטן את האצווה או בחר מודל אחר.${resume}`;
    default: return err?.message || "התרגום לא הושלם. נסה מודל אחר.";
  }
}

function retryExplanation(err) {
  return err?.correctingFidelity ? " התשובה הראשונה לא עמדה בבדיקת שמות או מילון; היא לא נשמרה. הכשל הזה קרה במהלך ניסיון התיקון." : "";
}

function renderFallbackEvents(events) {
  const box = $("aiFallbackList");
  if (!box) return;
  $("aiFallbackDetails")?.classList.toggle("hidden", !events.length);
  const isSkipped = (event) => event.startsWith("לא נוסה · ");
  box.replaceChildren(...[...events.filter((ev) => !isSkipped(ev)), ...events.filter(isSkipped)].map((event) => {
    const item = document.createElement("li");
    // Keep mixed-script provider IDs isolated from the Hebrew phase and reason.
    const separator = event.indexOf(" · ");
    if (separator < 0) item.textContent = event;
    else {
      const label = document.createElement("bdi");
      label.textContent = event.slice(0, separator);
      item.append(label, event.slice(separator));
    }
    return item;
  }));
}

// מחווני תרגום ברקע: צ'יפ צף מחוץ לנגן + פסיק פינתי בתוך במת הווידאו (נראה גם במסך מלא, בלי לכסות את הצפייה)
let aiPillTimer = null; let aiChipTimer;
// Persistent bottom progress (Meir, 2026-12-19): like normal translation,
// always show % translated + lines remaining, % QA checked + QA remaining,
// current model, and a clear finished state that stays until dismissed.
function bottomProgressCounts() {
  const translatedCues = state.cues.filter((cue) => cue.original
    && looksUntranslatedEnglish(cue.original) && isHebrewDialogue(cue.text));
  let missing = 0;
  try { missing = missingAiCues().length; } catch {}
  const total = translatedCues.length + missing;
  const qaChecked = translatedCues.filter((cue) =>
    ["checked", "fixed", "uncertain"].includes(cue.qaReview?.status)).length;
  const qaUncertain = translatedCues.filter((cue) => cue.qaReview?.status === "uncertain").length;
  return { translated: translatedCues.length, missing, total,
    translatedPct: total ? Math.round(translatedCues.length / total * 100) : 100,
    qaChecked, qaTotal: translatedCues.length, qaUncertain,
    qaRemaining: Math.max(0, translatedCues.length - qaChecked),
    qaPct: translatedCues.length ? Math.round(qaChecked / translatedCues.length * 100) : 100 };
}

// 1.8.72 exact live status: not just "בקרת איכות" - exactly what is
// happening now, which model it waits for, which lines, how long, how
// far along, and when waiting on quota: for whom, until when, countdown,
// and what happens then. One fixed-height line, updated text-if-changed.
const runLive = { active: false, text: "", since: 0 };
function setRunLive(text) { runLive.active = true; runLive.text = text; runLive.since = Date.now(); renderStatusNow(); }
function clearRunLive() { runLive.active = false; runLive.text = ""; renderStatusNow(); }
function fmtCountdown(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`
    : `${m}:${String(sec).padStart(2, "0")}`;
}
function waitingForWhom() {
  // Nearest known renewal among failed providers, with its exact reason.
  const future = [...providerFailures.entries()]
    .filter(([, f]) => f.resetAtMs > Date.now())
    .sort((a, b) => a[1].resetAtMs - b[1].resetAtMs);
  if (future.length) {
    const [provider, f] = future[0];
    return { label: `${AI_LABELS[provider] || provider}${f.model ? " / " + f.model : ""}`,
      reason: f.reason || "", at: f.resetAtMs };
  }
  if (qaLive.blockedReason) return { label: "", reason: qaLive.blockedReason, at: qaLive.blockedUntil || 0 };
  if (scopedStop()?.reason) return { label: scopedStop().label || "", reason: scopedStop().reason, at: 0 };
  return { label: "", reason: "", at: 0 };
}
function statusNowText() {
  const c = bottomProgressCounts();
  const now = Date.now();
  // QA running: phase, model(s), exact lines, elapsed, progress, ETA.
  if (qaLive.active) {
    const phase = QA_PHASE_LABEL[qaLive.phase] || qaLive.phase;
    const cur = [...qaLive.current.values()].map((w) =>
      `⏱ ${qaFmtDur(now - w.since)} בבקשה · ${w.label} · שורות ${w.from}–${w.to} (${w.size})`).join(" | ");
    const checkedRun = qaLive.report?.checked || 0;
    const elapsed = now - qaLive.startedAt;
    const rate = elapsed > 5000 && checkedRun > 0 ? checkedRun / (elapsed / 1000) : 0;
    const eta = rate > 0 && c.qaRemaining > 0 ? ` · ~${qaFmtDur(c.qaRemaining / rate * 1000)} לסיום` : "";
    const stuck = qaLive.lastProgressAt && now - qaLive.lastProgressAt > 45000
      ? `⚠️ איטי (${qaFmtDur(now - qaLive.lastProgressAt)} ללא התקדמות) · מקטין אצווה/מחליף מודל · ` : "";
    const adj = qaLive.phase === "adjudicate" && qaLive.adjTotal
      ? `הכרעה ${qaLive.adjDone}/${qaLive.adjTotal} · ` : "";
    return stuck + (cur || `⏱ ${qaFmtDur(elapsed)} · ${adj}${phase}: מכין אצווה הבאה`) + eta;
  }
  // Translation running: exact request/wait state set by the run loop.
  if (runLive.active && runLive.text) return `▶ עכשיו: ${runLive.text}`;
  if (state.aiAbortCtrl || state.singleAiController)
    return `▶ עכשיו: מתרגם · ${c.translated}/${c.total} (${c.translatedPct}%), נותרו ${c.missing} שורות`;
  // Waiting: armed auto-continuation. Say for whom, until when, countdown.
  let armed = null;
  try { armed = loadAutoResume(); } catch {}
  const incomplete = c.missing > 0 || c.qaRemaining > 0;
  if (incomplete && armed?.projectId === state.projectId && armed.at > now) {
    const stage = c.missing > 0
      ? `שלב 1 תרגום: ${c.translated}/${c.total} (${c.translatedPct}%), נותרו ${c.missing} שורות חסרות`
      : `שלב 1 הושלם 100% · שלב 2 בקרת איכות: נבדקו ${c.qaChecked}/${c.qaTotal} (${c.qaPct}%), נותרו ${c.qaRemaining} לבדיקה`;
    const whom = waitingForWhom();
    const meta = armed.waitingFor || whom.label;
    const reason = armed.reason || whom.reason;
    const next = c.missing > 0 ? "התרגום ימשיך אוטומטית מהשורות החסרות בלבד"
      : "בקרת האיכות תמשיך אוטומטית מהתור";
    return armed.source === "reported"
      ? `⏸ ממתין לחידוש מכסה מדויק מהספק · מתחדש ב־${fmtResetAt(armed.at)} (בעוד ${fmtCountdown(armed.at - now)}) · ${meta || "ספקים מאושרים"} · לחץ «פרטים» ליומן מלא.`
      : `⏸ הספק לא פרסם זמן חידוש מדויק · יבדוק זמינות שוב אוטומטית בעוד ${fmtCountdown(armed.at - now)} · ${meta || "ספקים מאושרים"} · לחץ «פרטים» ליומן מלא.`;
  }
  if (incomplete && qaLive.phase === "waiting") {
    const whom = waitingForWhom();
    return `⏸ בקרת איכות ממתינה למכסה · נבדקו ${c.qaChecked}/${c.qaTotal} (${c.qaPct}%), נותרו ${c.qaRemaining} בתור` +
      (whom.label ? ` · מחכה ל־${whom.label}` : "") +
      (whom.reason ? ` · ${whom.reason}` : "") +
      (whom.at > now ? ` · חידוש ${fmtResetAt(whom.at)} (בעוד ${fmtCountdown(whom.at - now)})` : " · זמן החידוש לא פורסם") +
      ` · לחץ «המשך בקרת איכות» לנסות עכשיו.`;
  }
  if (!state.cues.length) return "▶ עכשיו: אין כתוביות טעונות. טען קובץ כתוביות כדי להתחיל.";
  if (c.missing > 0)
    return `⏸ לא רץ כרגע · שלב 1 תרגום ${c.translated}/${c.total} (${c.translatedPct}%), נותרו ${c.missing} · לחץ «המשך ${c.missing} שורות חסרות» כדי להמשיך רק מהן.`;
  if (c.qaRemaining > 0)
    return `⏸ לא רץ כרגע · תרגום 100% · שלב 2 בקרת איכות ${c.qaChecked}/${c.qaTotal} (${c.qaPct}%), נותרו ${c.qaRemaining} · לחץ «המשך בקרת איכות».`;
  if (c.qaUncertain > 0)
    return `✅ הסתיים · תרגום 100% ובקרת איכות 100% · נותרו ${c.qaUncertain} שורות לא ודאיות בדוח בקרת האיכות.`;
  if (c.total > 0) return `🎉 הסתיים לגמרי · תרגום ${c.translated}/${c.total} (100%) · בקרת איכות ${c.qaChecked}/${c.qaTotal} (100%) · אין מה להמשיך.`;
  return `✅ אין שורות לתרגום · ${state.cues.length} שורות בפרויקט.`;
}
function renderStatusNow() {
  try {
    const el = $("aiBgStatus");
    const txt = statusNowText();
    setTextIfChanged($("aiBgStatusNow"), txt);
    if (el) {
      const now = Date.now();
      const running = Boolean(qaLive.active || runLive.active || state.aiAbortCtrl || state.singleAiController);
      const slow = qaLive.active && qaLive.lastProgressAt && now - qaLive.lastProgressAt > 45000;
      let armedNow = null;
      try { armedNow = loadAutoResume(); } catch {}
      const cNow = bottomProgressCounts();
      const incompleteNow = cNow.missing > 0 || cNow.qaRemaining > 0;
      const waiting = !running && incompleteNow && (
        (armedNow?.projectId === state.projectId && armedNow.at > now)
        || qaLive.phase === "waiting"
        || txt.startsWith("⏸ ממתין")
        || txt.startsWith("⏸ הספק לא פרסם")
        || txt.startsWith("⏸ בקרת איכות ממתינה")
      );
      el.classList.toggle("is-active", running && !slow);
      el.classList.toggle("is-slow", Boolean(slow));
      el.classList.toggle("is-waiting", waiting);
      const phaseKey = waiting ? "waiting"
        : slow ? "slow"
        : qaLive.active ? (qaLive.phase === "code" ? "qa-code" : qaLive.phase === "adjudicate" ? "qa-adjudicate" : "qa-ai")
        : running ? "translate"
        : "done";
      el.dataset.phase = phaseKey;
      const progressBox = $("aiProgressBox");
      if (progressBox) progressBox.dataset.phase = phaseKey;
      const showTop = running || waiting;
      const topBar = $("topActivityBar");
      if (topBar) {
        topBar.classList.toggle("hidden", !showTop);
        topBar.classList.toggle("is-slow", Boolean(slow));
        topBar.classList.toggle("is-waiting", waiting);
        topBar.dataset.phase = phaseKey;
      }
      try { syncKeepAliveAndTitle({ running, waiting, phaseKey, c: cNow }); } catch {}
    }
  } catch {}
}
// 1s ticker for countdowns/elapsed; text-if-changed keeps it flicker-free.
setInterval(() => { if ($("aiBgStatusNow")) renderStatusNow(); }, 1000);
function bottomProgressDetail(modelLabel = "") {
  const c = bottomProgressCounts();
  // Two explicit stages (1.8.69): the screenshot mixed "finished", a QA
  // queue number and a total-remaining number with no labels, so it read
  // as stuck. Every number now says which stage it belongs to.
  let auto = "";
  try {
    const armed = loadAutoResume();
    if (armed?.projectId === state.projectId && armed.at > Date.now()
        && (c.missing > 0 || c.qaRemaining > 0))
      auto = armed.source === "reported"
        ? ` · ⏰ חידוש מדווח מהספק ${fmtResetAt(armed.at)}`
        : ` · 🔄 בדיקת זמינות חוזרת ${fmtResetAt(armed.at)}`;
  } catch {}
  return `תרגום ${c.translated}/${c.total} (${c.translatedPct}%) · נותרו ${c.missing} · בקרת איכות ${c.qaChecked}/${c.qaTotal} (${c.qaPct}%) · נותרו לבדיקה ${c.qaRemaining}${c.qaUncertain ? ` · ${c.qaUncertain} לא ודאיות` : ""}${auto}${modelLabel ? ` · ${modelLabel}` : ""}`;
}
// Corner subtitle status (Meir, 2026-12-21): ALWAYS visible in the corner,
// even after everything finished, saying exactly where the subtitles stand.
// It never auto-hides and has no dismiss; only the exact state changes.

// 1.9.0: Safe HTML-escaped percentage highlighter (emphasizes ONLY % numbers)
function setStatusWithPct(el, text) {
  if (!el) return;
  const s = String(text ?? "");
  if (el.dataset.rawStatus === s) return;
  el.dataset.rawStatus = s;
  const esc = s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  el.innerHTML = esc.replace(/(\b100%|\b\d{1,2}%)/g, (m) =>
    `<strong class="pct-pill${m === "100%" ? " is-full" : ""}">${m}</strong>`);
}

function cornerSubtitleStatusText(c = bottomProgressCounts()) {
  if (!state.cues.length) return "📄 אין כתוביות טעונות · 0 שורות בפרויקט";
  if (!c.total) return `✅ אין שורות לתרגום · ${state.cues.length} שורות בפרויקט`;
  if (c.missing > 0 && c.translated === 0)
    return `⏳ שלב 1: טרם תורגם (0/${c.total}) · שלב 2: בקרת איכות ממתינה`;
  if (c.missing > 0)
    return `⏸ שלב 1: תרגום ${c.translatedPct}% (${c.translated}/${c.total}) · נותרו ${c.missing} · שלב 2: בקרת איכות ${c.qaPct}% (${c.qaChecked}/${c.qaTotal})`;
  if (c.qaRemaining > 0)
    return `✅ שלב 1 הושלם (תרגום 100% · ${c.translated}/${c.total}) · ⏸ שלב 2: בקרת איכות ${c.qaPct}% (${c.qaChecked}/${c.qaTotal}) · נותרו ${c.qaRemaining}`;
  if (c.qaUncertain > 0)
    return `✅ שלב 1 הושלם (תרגום 100% · ${c.translated}/${c.total}) · ⚠️ שלב 2 הסתיים · ${c.qaUncertain} לבדיקה`;
  return `🎉 הכל הושלם בהצלחה! · ✅ שלב 1: תרגום 100% (${c.translated}/${c.total}) · ✅ שלב 2: בקרת איכות 100% (${c.qaChecked}/${c.qaTotal})`;
}
function renderCornerSubtitleStatus() {
  try {
    const chip = $("aiBgStatus"), pill = $("aiVideoStatus");
    if (!chip && !pill) return;
    const c = bottomProgressCounts();
    const running = Boolean(state.aiAbortCtrl || state.singleAiController || qaReviewController || qaLive.active);
    const text = cornerSubtitleStatusText(c);
    if (chip) {
      chip.classList.remove("hidden");
      chip.classList.toggle("is-finished", c.total > 0 && c.missing === 0 && c.qaRemaining === 0 && !c.qaUncertain);
      chip.classList.toggle("is-waiting", c.missing > 0 || c.qaRemaining > 0 || c.qaUncertain > 0);
      if (!running) setStatusWithPct($("aiBgStatusText"), text);
      setTextIfChanged($("aiBgStatusDetail"), bottomProgressDetail());
      renderStatusNow();
      renderProgressBars();
      $("aiBgStatusStop")?.classList.toggle("hidden", !running);
      const resumeBtn = $("aiBgStatusResume");
      if (resumeBtn) {
        resumeBtn.classList.toggle("hidden", running || (c.missing === 0 && c.qaRemaining === 0));
        resumeBtn.textContent = c.missing > 0 ? `▶ המשך ${c.missing} שורות חסרות` : `▶ המשך בקרת איכות (${c.qaRemaining})`;
      }
      syncQaSkipButtons();
    }
    if (pill) {
      setStatusWithPct(pill, text);
      pill.classList.remove("hidden");
      pill.classList.toggle("is-done", c.total > 0 && c.missing === 0 && c.qaRemaining === 0);
    }
  } catch {}
}
function updateAiRunIndicators({ running, pct = 0, modelLabel = "", summary = "", phase = "translate", finished = false }) {
  const chip = $("aiBgStatus"), pill = $("aiVideoStatus");
  const c = bottomProgressCounts();
  renderProgressBars();
  setTextIfChanged($("aiBgStatusDetail"), bottomProgressDetail(modelLabel));
  renderStatusNow();
  chip?.classList.toggle("is-finished", finished);
  if (running) {
    clearTimeout(aiPillTimer); clearTimeout(aiChipTimer); chip?.classList.remove("is-waiting");
    chip?.classList.remove("hidden");
    $("aiBgStatusResume")?.classList.add("hidden");
    $("aiBgStatusStop")?.classList.remove("hidden");
    setStatusWithPct($("aiBgStatusText"),
      phase === "qa"
        ? `${c.missing === 0 ? `✅ שלב 1 הושלם (100%) · ` : `⏸ שלב 1: תרגום ${c.translatedPct}% · `}🔍 שלב 2: בקרת איכות ${c.qaPct}% (${c.qaChecked}/${c.qaTotal}) · נותרו ${c.qaRemaining}`
        : `✨ שלב 1: תרגום ${c.translatedPct}% (${c.translated}/${c.total}) · נותרו ${c.missing} · שלב 2: בקרת איכות ${c.qaPct}%`);
    if (pill) {
      const trPart = c.total > 0 && c.missing === 0
        ? `✅ תרגום הושלם ${c.translated}/${c.total} (100%)`
        : `✨ תרגום ${c.translated}/${c.total} (${c.translatedPct}%)`;
      const qaPart = c.qaTotal > 0 && c.qaRemaining === 0
        ? `✅ בקרת איכות הושלמה ${c.qaChecked}/${c.qaTotal} (100%)`
        : `🔍 בקרת איכות ${c.qaPct}% (${c.qaChecked}/${c.qaTotal}) · נותרו ${c.qaRemaining}`;
      const fullDone = c.total > 0 && c.missing === 0 && c.qaRemaining === 0;
      setStatusWithPct(pill, fullDone ? `🎉 הכל הושלם בהצלחה! · ${trPart} · ${qaPart}` : `${trPart} · ${qaPart}`);
      pill.classList.remove("hidden");
      pill.classList.toggle("is-done", fullDone);
    }
    return;
  }
  // Always-on corner status (1.8.67): never auto-hide, even when finished.
  // A run summary is shown as the headline; the detail line underneath and
  // the video-corner pill always carry the exact current counts, and the
  // next refresh re-derives the exact state (finished included).
  clearTimeout(aiPillTimer); clearTimeout(aiChipTimer);
  renderCornerSubtitleStatus();
  if (chip && summary) {
    // 1.8.69: a run summary ("התרגום הסתיים — 169 שורות חדשות") must
    // never headline over 62 missing lines. While anything is missing or
    // unchecked the headline stays the exact stage state and the summary
    // moves to the detail line, labelled as this run only.
    const incomplete = c.missing > 0 || c.qaRemaining > 0;
    if (!incomplete && $("aiBgStatusText")) $("aiBgStatusText").textContent = summary;
    else if ($("aiBgStatusDetail"))
      $("aiBgStatusDetail").textContent = `בהרצה האחרונה: ${summary} · ${bottomProgressDetail()}`;
    chip.classList.toggle("is-waiting", incomplete);
  }
}

// המתנות הריצה עוברות בטיימר עמיד-רקע: setTimeout רגיל נעצר או מצטמצם
// בכרטיסייה מוסתרת, ואז ההמתנה לחלון החינמי או ל-cooldown "נתקעת".
function waitForAiRetry(ms, signal) {
  return bgWait(ms, signal);
}

// אחרי רענון/הקפאה/סגירה באמצע ריצה: מציעים השלמה מכפתור אחד בצ'יפ הצף.
// השורות שתורגמו כבר נמצאות בפרויקט המשוחזר; ההשלמה מדלגת עליהן ולא
// שולחת אותן מחדש. אין המשך אוטומטי — רק בלחיצה של המשתמש.
async function offerInterruptedTranslation() {
  let rec = null;
  try { rec = await loadTranslationRun(); } catch {}
  if (!rec || typeof rec !== "object" || rec.status === "done") return;
  if (rec.projectId !== state.projectId || !state.cues.length) return;
  const remaining = missingAiCues().length;
  if (!remaining) { clearTranslationRun().catch(() => {}); return; }
  updateAiRunIndicators({ running: false, summary: `⏸ ריצת תרגום הופסקה · ${rec.doneCount || 0} שורות נשמרו · נותרו ${remaining} להשלמה` });
  $("aiBgStatus")?.classList.remove("hidden");
  $("aiBgStatusResume")?.classList.remove("hidden");
  if ($("aiBatchNotice")) $("aiBatchNotice").textContent = `ריצת התרגום הקודמת הופסקה באמצע (${rec.doneCount || 0} שורות נשמרו). לחץ «המשך שורות חסרות» כדי להשלים בלי לתרגם מחדש שורות שכבר נשמרו.`;
}


// אחרי עצירה: שתי פעולות מפורשות בלבד. אין מעבר אוטומטי בין ספקים ואין לולאה:
// כל ניסיון נוסף דורש לחיצה ואישור. המסלול המוצע הוא הבא ברשימת הסדר ששמרת
// (שאינו אחד מהספקים שנכשלו ושהגדרותיו תקינות), לא דירוג איכות.

// זמן חידוש מהספק, בלי להמציא: איפוס מוצהר (חותמת איפוס מהספק), Retry-After
// (המועד המוקדם ביותר לניסיון נוסף, לא חידוש מכסה), או לא ידוע. ההמתנה הפנימית
// של דקה כשאין כותרת אינה מידע מהספק ולא מוצגת כזמן חידוש.
function quotaInfoFor(err, failure) {
  if (!["provider_cooldown", "ratelimit", "quota", "account_quota", "billing", "classic_wait", "ovh_long_quota"].includes(failure)) return null;
  const now = Date.now();
  if (err?.resetAtMs > now && err.resetAtMs <= now + 7 * 86400000) return { kind: "reset", at: err.resetAtMs };
  if (err?.retryAfterFromHeader && err.retryAfterMs > 0) return { kind: "retry", at: now + err.retryAfterMs };
  return { kind: "unknown" };
}
let quotaTimer = null;
function quotaLine(q) {
  const fmt = (ms) => new Date(ms).toLocaleString("he-IL", { weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const left = (ms) => { const t = Math.max(0, Math.ceil((ms - Date.now()) / 1000)); const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60; return `${h ? h + ":" : ""}${String(m).padStart(h ? 2 : 1, "0")}:${String(s).padStart(2, "0")}`; };
  if (q.kind === "unknown") return () => "הספק לא סיפק זמן אמין לחידוש המכסה או לניסיון נוסף. מועד החידוש לא ידוע, ולכן לא מוצג שעון.";
  if (q.kind === "reset") return () => Date.now() >= q.at ? "מועד האיפוס שהספק דיווח עליו חלף. אפשר לנסות שוב ידנית; לא מובטח שהמכסה חזרה במלואה." : `הספק דיווח על איפוס ב-${fmt(q.at)} (בעוד ${left(q.at)}). זה מועד שהספק דיווח עליו, לא הבטחה שהמכסה תחזור במלואה או שלא תהיה מגבלה אחרת.`;
  return () => Date.now() >= q.at ? "זמן ההמתנה שביקש הספק חלף. אפשר לנסות שוב ידנית; לא נשלחה בקשה אוטומטית." : `הספק ביקש להמתין עד ${fmt(q.at)} (בעוד ${left(q.at)}). זה המועד המוקדם ביותר לניסיון נוסף (Retry-After), לא מועד חידוש מכסה.`;
}
let lastStop = null;
function scopedStop() { return lastStop?.projectId === state.projectId ? lastStop : null; }
function aiTargetCandidates(opts, scope = null) {
  return state.cues.flatMap((c, idx) => (!scope || scope.has(c.id)) && c.id !== state.editingCueId && !state.editorDrafts.has(c.id)
    && isAiTranslationTarget(c, opts) ? [{ c, idx }] : []);
}
function missingAiCues(scope = null) {
  const opts = { ...getCurrentAiTranslateOpts(), onlyUntranslated: true };
  return aiTargetCandidates({ ...opts, preservedRomaji: findPreservedRomaji(state.cues, opts) }, scope);
}
function approvedReadyProviders() {
  const settings = loadAiSettings(), opts = getCurrentAiTranslateOpts();
  const approved = currentApprovals(settings, opts);
  return approvalCandidates(settings, opts).filter((c) => approved.has(c.provider));
}

function focusApprovalPanel() {
  $("aiApprovalSection")?.scrollIntoView({ block: "start", behavior: "instant" });
  const first = document.querySelector("[data-approval-provider]:not(:disabled)")
    || document.querySelector("[data-approval-add-key]") || $("aiApprovalTitle");
  first?.focus({ preventScroll: true });
}

// Auto-resume at quota reset: armed AUTOMATICALLY when a run stops with
// missing lines and no ready approved route (1.8.57). Persisted; timer
// while tab open, and on the next visit after renewal it resumes by
// itself from the missing lines only, then QA runs at 100%.
const AUTO_RESUME_KEY = "meir_substudio_auto_resume_v1";
let autoResumeTimer = null;
const fmtResetAt = (ms) => new Date(ms).toLocaleString("he-IL", { day: "numeric", month: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit" });
function loadAutoResume() { try { return JSON.parse(localStorage.getItem(AUTO_RESUME_KEY) || "null"); } catch { return null; } }
function armAutoResume(at, meta = null) {
  const prev = loadAutoResume();
  const keep = meta || (prev?.projectId === state.projectId
    ? { waitingFor: prev.waitingFor || "", reason: prev.reason || "" } : {});
  try { localStorage.setItem(AUTO_RESUME_KEY, JSON.stringify({ at, projectId: state.projectId, ...keep })); } catch {}
  clearTimeout(autoResumeTimer);
  const fire = () => {
    if (state.projectId !== loadAutoResume()?.projectId || state.aiAbortCtrl || qaReviewController) return;
    try { localStorage.removeItem(AUTO_RESUME_KEY); } catch {}
    for (const [provider, failure] of providerFailures) if (!failure.hard || (failure.resetAtMs && failure.resetAtMs <= Date.now())) clearProviderFailure(provider);
    renderChainPreview();
    // Stage 1 first; when translation is 100% the same timer continues
    // stage 2 QA from its queue (1.8.69) instead of waiting for a click.
    if (missingAiCues().length) runBatchAiTranslation({ resume: true });
    else if (qaPendingCues().length) runQaButton();
    else renderCornerSubtitleStatus();
  };
  const wait = Math.max(0, at - Date.now());
  autoResumeTimer = setTimeout(fire, Math.min(wait, 2147483647));
  if (wait > 2147483647) autoResumeTimer = setTimeout(() => armAutoResume(at, keep), 2147483647);
}
function disarmAutoResume() { clearTimeout(autoResumeTimer); autoResumeTimer = null; try { localStorage.removeItem(AUTO_RESUME_KEY); } catch {} }
function offerAutoResume() {
  const saved = loadAutoResume();
  if (!saved || saved.projectId !== state.projectId || !state.cues.length) return;
  const remaining = missingAiCues().length;
  const qaRemaining = remaining ? 0 : qaPendingCues().length;
  if (!remaining && !qaRemaining) { disarmAutoResume(); return; }
  const what = remaining ? `${remaining} שורות חסרות בתרגום` : `${qaRemaining} שורות ממתינות לבקרת איכות`;
  if (saved.at > Date.now()) {
    if ($("aiBatchNotice")) $("aiBatchNotice").textContent = `המשך אוטומטי מתוכנן לחידוש המכסה ב-${fmtResetAt(saved.at)} (${what}). השאר את הכרטיסייה פתוחה, או לחץ «המשך» בחלון המצב כדי לנסות עכשיו.`;
    armAutoResume(saved.at);
  } else {
    // Renewal already passed while away: resume automatically, no click.
    if ($("aiBatchNotice")) $("aiBatchNotice").textContent = `מועד חידוש המכסה (${fmtResetAt(saved.at)}) חלף · ממשיך אוטומטית (${what}).`;
    armAutoResume(Date.now() + 1500);
  }
  renderCornerSubtitleStatus();
}
// Arm the automatic continuation after a run that ended incomplete
// (missing lines and/or QA queue waiting on quota): earliest known
// renewal, else a 15-minute recheck (providers that publish no reset
// time). Returns the armed time so the UI can say exactly when.
function armContinuation(blockedUntil = 0) {
  const now = Date.now();
  const fromFailures = [...providerFailures.values()].map((f) => f.resetAtMs).filter((t) => t > now);
  const fromProviders = (Array.isArray(AI_CLOUD_PROVIDERS) ? AI_CLOUD_PROVIDERS : Object.keys(AI_CLOUD_PROVIDERS || {}))
    .map((p) => Number(getProviderStatus(p)?.resetAtMs || providerCooldownUntil(p) || 0))
    .filter((t) => t > now);
  const reportedCandidates = [
    ...(blockedUntil > now ? [blockedUntil] : []),
    ...fromFailures,
    ...fromProviders
  ];
  const hasExact = reportedCandidates.length > 0;
  const transientOnly = [...providerFailures.values()].length > 0
    && [...providerFailures.values()].every((f) => ["server", "timeout", "ratelimit", "provider_cooldown", "bad_reply", "network"].includes(f.failure));
  const recheckMs = transientOnly ? 5 * 60 * 1000 : 10 * 60 * 1000;
  const at = hasExact ? Math.min(...reportedCandidates) : now + recheckMs;
  const source = hasExact ? "reported" : "recheck";
  const whom = waitingForWhom();
  const meta = { source, waitingFor: whom.label || "", reason: whom.reason || qaLive.blockedReason || "" };
  const existing = loadAutoResume();
  if (!existing || existing.projectId !== state.projectId || existing.at > at || (hasExact && existing.source !== "reported"))
    armAutoResume(at, meta);
  else armAutoResume(existing.at, meta.waitingFor || meta.reason ? { ...meta, source: existing.source || source } : null);
  renderStatusNow();
  return loadAutoResume()?.at || at;
}

// After a stop there is one obvious next action, in the center: continue
// only the missing lines with the providers already approved for this run,
// switching automatically between them. Restarting from scratch lives in a
// separate, clearly-labelled copy option below it — never as an equal,
// easily-confused button, and never overwriting the existing translation.
function renderStopActions() {
  const box = $("aiStopActions");
  if (!box) return;
  box.replaceChildren();
  if (!scopedStop()) { if (quotaTimer) { clearInterval(quotaTimer); quotaTimer = null; } box.classList.add("hidden"); return; }
  box.classList.remove("hidden");
  if (quotaTimer) { clearInterval(quotaTimer); quotaTimer = null; }
  const headline = document.createElement("p");
  headline.className = "ai-stop-headline";
  const savedCount = state.cues.filter((c) => isHebrewDialogue(c.text)).length;
  headline.textContent = `התרגום נעצר · נשמרו ${savedCount} שורות מתורגמות · שורות שהושלמו לא יתורגמו מחדש.`;
  box.append(headline);
  if (lastStop.quota) {
    const qEl = document.createElement("p");
    qEl.id = "aiQuotaInfo"; qEl.className = "small-note"; qEl.setAttribute("role", "status");
    const text = quotaLine(lastStop.quota);
    qEl.textContent = text();
    if (lastStop.quota.kind !== "unknown") quotaTimer = setInterval(() => { if (!qEl.isConnected) { clearInterval(quotaTimer); quotaTimer = null; return; } qEl.textContent = text(); }, 1000);
    box.append(qEl);
  }
  const missing = missingAiCues(scopedStop()?.scope).length;
  const approved = approvedReadyProviders();
  const freshApproved = approved.filter((c) => !c.failure);
  const approvedNames = freshApproved.map((c) => AI_LABELS[c.provider]).join(", ");
  const settings = loadAiSettings(), opts = getCurrentAiTranslateOpts();
  const candidates = approvalCandidates(settings, opts);
  const failedNames = candidates.filter((c) => c.failure).map((c) => AI_LABELS[c.provider]);
  const readyUnchecked = candidates.filter((c) => c.status === "ready" && !approved.some((a) => a.provider === c.provider));
  const keyMissing = candidates.filter((c) => c.status === "key" && Object.hasOwn(AI_KEY_LINKS, c.provider))
    .sort((a, b) => (a.provider === "cohere" ? -1 : b.provider === "cohere" ? 1 : 0));
  const note = document.createElement("p");
  note.className = "small-note";
  note.textContent = !missing
    ? "אין שורות חסרות בהרצה שנעצרה."
    : freshApproved.length
      ? `נותרו ${missing} שורות חסרות. ההמשך ישלח רק אותן לספקים המאושרים המוכנים (${approvedNames}) ויעבור ביניהם אוטומטית.`
      : `נותרו ${missing} שורות חסרות. אין כרגע מסלול מאושר מוכן; בחר פעולה אחת למטה.`;
  box.append(note);
  const failedCandidates = candidates.filter((c) => c.failure);
  // Exact per-provider table: what happened, why, and the concrete fix
  // button for that row. No wall of duplicated text; full detail expandable.
  const rowsBox = document.createElement("div");
  rowsBox.className = "ai-stop-rows";
  const seenProviders = new Set();
  const addRow = (candidate, statusText, fixText, button) => {
    if (seenProviders.has(candidate.provider)) return;
    seenProviders.add(candidate.provider);
    const rowEl = document.createElement("div");
    rowEl.className = "ai-stop-row";
    rowEl.dataset.stopProvider = candidate.provider;
    const main = document.createElement("div");
    main.className = "ai-stop-row-main";
    const title = document.createElement("strong");
    title.textContent = candidate.provider === "pollinations" ? "Pollinations חדש (Quest) · openai/gpt-6-luna — המחליף של openai-fast" : AI_LABELS[candidate.provider];
    const status = document.createElement("span");
    status.className = "small-note ai-stop-row-status";
    status.textContent = statusText;
    const fix = document.createElement("span");
    fix.className = "small-note muted ai-stop-row-fix";
    fix.textContent = fixText;
    main.append(title, status, fix);
    rowEl.append(main);
    if (button) rowEl.append(button);
    rowsBox.append(rowEl);
  };
  const mkButton = (text, dataset, onclick, primary = false) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = primary ? "btn btn-sm btn-primary" : "btn btn-sm btn-glass";
    Object.assign(button.dataset, dataset);
    button.textContent = text;
    button.onclick = onclick;
    return button;
  };
  const resetCandidates = [];
  for (const candidate of failedCandidates) {
    const f = candidate.failure;
    const resetAt = f.resetAtMs > Date.now() ? f.resetAtMs : 0;
    if (resetAt) resetCandidates.push(resetAt);
    const statusText = `${f.model ? f.model + " · " : ""}${f.status ? "HTTP " + f.status + " · " : ""}${f.reason}${resetAt ? ` חידוש: ${fmtResetAt(resetAt)}.` : ""}`;
    const button = resetAt
      ? mkButton(`המשך אוטומטית בחידוש (${fmtResetAt(resetAt)})`, { stopAutoResume: candidate.provider }, () => { armAutoResume(resetAt); renderStopActions(); })
      : f.hard && Object.hasOwn(AI_KEY_LINKS, candidate.provider)
        ? mkButton(`בדוק/החלף מפתח ${AI_LABELS[candidate.provider]}`, { stopAddKey: candidate.provider }, () => focusProviderAccess(candidate.provider))
        : mkButton("נסה שוב בקבוצות קטנות", { stopRetryProvider: candidate.provider }, () => {
            clearProviderFailure(candidate.provider); setApprovalChoice(candidate.provider, true);
            renderChainPreview(); runBatchAiTranslation({ resume: true });
          });
    addRow(candidate, statusText, failureSolution(f.failure, candidate.provider), button);
  }
  for (const candidate of readyUnchecked) {
    addRow(candidate, "מוכן אבל לא מאושר להרצה הזו.", "אישור ישלח אליו רק את השורות החסרות.",
      mkButton(`אשר את ${AI_LABELS[candidate.provider]} והמשך ${missing} שורות`, { stopApprove: candidate.provider }, () => {
        setApprovalChoice(candidate.provider, true); renderChainPreview(); runBatchAiTranslation({ resume: true });
      }, true));
  }
  for (const candidate of keyMissing) {
    addRow(candidate, "חסר מפתח חינמי.", candidate.provider === "cohere"
      ? "הוסף מפתח ניסיון חינמי של Cohere (Command A Translate, עברית) - המסלול החינמי החדש."
      : `הוסף מפתח חינמי ל-${AI_LABELS[candidate.provider]} כדי לפתוח מסלול נוסף.`,
      mkButton(`הוסף מפתח חינמי ל־${AI_LABELS[candidate.provider]}`, { stopAddKey: candidate.provider }, () => focusProviderAccess(candidate.provider),
        candidate.provider === "cohere"));
  }
  if (rowsBox.children.length) box.append(rowsBox);
  // 1.8.57: never a dead end waiting for a click. If no ready approved
  // route remains, arm auto-resume at the earliest known renewal; when no
  // provider published a reset time (Gemini/Requesty daily), recheck in
  // 15 minutes and keep rechecking until a route answers.
  if (missing && !freshApproved.length) {
    const existing = loadAutoResume();
    const quotaish = failedCandidates.some((c) => ["account_quota","direct_quota","provider_cooldown","ratelimit","ovh_long_quota","server","timeout","bad_reply","network"].includes(c.failure.failure));
    const hasExact = resetCandidates.length > 0;
    const at = hasExact ? Math.min(...resetCandidates) : quotaish ? Date.now() + 15 * 60 * 1000 : 0;
    if (at && (!existing || existing.projectId !== state.projectId || existing.at > at || (hasExact && existing.source !== "reported")))
      armAutoResume(at, { source: hasExact ? "reported" : "recheck" });
  }
  const armed = loadAutoResume();
  if (missing && armed?.projectId === state.projectId && armed.at > Date.now()) {
    const line = document.createElement("p");
    line.className = "small-note ai-stop-autoresume";
    line.textContent = `✅ המשך אוטומטית בחידוש פעיל: התרגום ימשיך מהשורות החסרות ב-${fmtResetAt(armed.at)} אם הכרטיסייה תישאר פתוחה.`;
    const cancel = mkButton("בטל המשך אוטומטי", { stopAction: "cancel-auto-resume" }, () => { disarmAutoResume(); renderStopActions(); });
    line.append(" ", cancel);
    box.append(line);
  } else if (missing && !freshApproved.length && resetCandidates.length) {
    const at = Math.min(...resetCandidates);
    const line = document.createElement("p");
    line.className = "small-note ai-stop-autoresume";
    line.textContent = `אין מסלול שעובד עכשיו. המסלול הקרוב ביותר יתחדש ב-${fmtResetAt(at)}.`;
    box.append(line);
  }
  if (missing && !freshApproved.length && approved.length) {
    const options = document.createElement("div");
    options.className = "btn-row ai-stop-options";
    const retry = mkButton("נסה שוב את הספקים שנכשלו, בקבוצות קטנות", { stopAction: "retry-failed" }, () => {
      for (const candidate of approved) clearProviderFailure(candidate.provider);
      renderChainPreview(); runBatchAiTranslation({ resume: true });
    });
    options.append(retry);
    box.append(options);
  }

  const row = document.createElement("div");
  row.className = "btn-row ai-stop-main";
  const resume = document.createElement("button");
  resume.type = "button";
  resume.className = "btn btn-primary ai-stop-resume";
  resume.dataset.stopAction = "resume";
  resume.textContent = !missing ? "אין שורות חסרות"
    : freshApproved.length ? `המשך ${missing} שורות חסרות`
    : "אין מסלול מוכן להמשך";
  resume.disabled = !missing || !freshApproved.length || Boolean(state.aiAbortCtrl);
  resume.onclick = () => runBatchAiTranslation({ resume: true });
  const change = document.createElement("button");
  change.type = "button";
  change.className = "btn btn-sm btn-glass";
  change.dataset.stopAction = "approvals";
  change.textContent = freshApproved.length ? "שנה אישורי ספקים" : "בחר ספק מאושר";
  change.onclick = focusApprovalPanel;
  row.append(resume, change);
  box.append(row);

  const details = document.createElement("details");
  details.className = "ai-stop-more";
  const summary = document.createElement("summary");
  summary.textContent = "אפשרויות נוספות · תרגום מחדש בעותק נפרד";
  const explain = document.createElement("p");
  explain.className = "small-note muted";
  explain.textContent = "רק אם אתה רוצה להתחיל את התרגום מההתחלה: הפרויקט הנוכחי יישמר קודם כעותק נפרד בארכיון המקומי, והעבודה תעבור לעותק חדש. התרגום הקיים לא יידרס ולא יימחק, ואפשר לטעון אותו מהארכיון בכל רגע. אם שמירת העותק נכשלת, התרגום מחדש לא מתחיל.";
  const shareLabel = document.createElement("label");
  shareLabel.className = "small-note ai-stop-share";
  const share = document.createElement("input");
  share.type = "checkbox";
  share.dataset.stopShareTranslated = "true";
  const shareText = document.createElement("span");
  shareText.textContent = "שלח לספקים המאושרים גם תרגומים שכבר נשמרו, כהקשר ודוגמאות לשמות וסגנון";
  shareLabel.append(share, shareText);
  const restart = document.createElement("button");
  restart.type = "button";
  restart.className = "btn btn-sm btn-glass";
  restart.dataset.stopAction = "restart";
  restart.textContent = "תרגם מחדש מההתחלה בעותק נפרד";
  restart.disabled = !freshApproved.length || Boolean(state.aiAbortCtrl);
  restart.onclick = () => runRestartCopy(share.checked);
  details.append(summary, explain, shareLabel, restart);
  box.append(details);
}

async function runRestartCopy(shareTranslated) {
  const msg = (t) => batchNotice(t);
  if (state.aiAbortCtrl || state.singleAiController) return msg("יש כבר תרגום פעיל.");
  const approved = approvedReadyProviders();
  if (!approved.length) { focusApprovalPanel(); return msg("בחר קודם ספק מאושר ומוכן ברשימת האישורים. לא נשלחו כתוביות ושום דבר לא שונה."); }
  if (state.editingCueId || state.editorDrafts.size) return msg("סיים או בטל עריכות פתוחות לפני תרגום מחדש.");
  const translated = state.cues.filter((c) => isHebrewDialogue(c.text) || hasAiTranslation(c)).length;
  const names = approved.map((c) => AI_LABELS[c.provider]).join(", ");
  if (!confirm(`לתרגם מחדש את כל השורות בעותק נפרד, עם הספקים שאישרת (${names}) ומעבר אוטומטי ביניהם?\nהתרגום הקיים (${translated} שורות) לא יידרס: הוא יישמר כפרויקט נפרד בארכיון המקומי, והעבודה תעבור לעותק חדש. אם ההרצה תיפסק, המקור נשאר שלם בארכיון. אם שמירת העותק נכשלת, ההרצה לא מתחילה.\nלספקים המאושרים יישלחו טקסט המקור, שורות סמוכות, שם היצירה, המילון וההוראות${shareTranslated ? ", וגם תרגומים שכבר נשמרו כהקשר" : ""}.`)) {
    return msg("לא בוצע שינוי. לא נשלחו כתוביות.");
  }
  // Established name spellings from the existing translation are enforced
  // locally before saving, whether or not they are also sent as context.
  const pairs = state.cues.filter((c) => c.original && isHebrewDialogue(c.text)).map((c) => ({ en: c.original, he: c.text }));
  const derived = deriveEstablishedNames(pairs, $("aiGlossaryInput")?.value || "", $("aiCustomInstructions")?.value || "");
  const stamp = new Date().toLocaleString("he-IL", { dateStyle: "short", timeStyle: "short" });
  const baseName = state.subFileName || state.videoFile?.name || "פרויקט";
  try {
    const snap = structuredClone(buildSessionSnapshot());
    const id = uid("proj");
    await saveProjectArchive({ id, name: `${baseName} · מקור לפני תרגום מחדש · ${stamp}`, cueCount: snap.cues.length, snapshot: snap });
    const saved = (await listProjectArchives()).find((row) => row.id === id);
    if (!saved || JSON.stringify(saved.snapshot?.cues) !== JSON.stringify(snap.cues)) throw new Error("archive mismatch");
  } catch { return msg("לא ניתן לשמור את המקור בארכיון (בדוק מקום פנוי בדפדפן), ולכן התרגום מחדש לא התחיל. לא נשלחו כתוביות ושום דבר לא שונה."); }
  // העבודה עוברת לעותק; המקור נשאר בארכיון ולא נכתב עליו שוב.
  state.projectId = uid("project");
  state.subFileName = `${baseName} (תרגום מחדש)`;
  lastStop = null;
  persistAutosave(true);
  showToast("📂 המקור נשמר בארכיון. ממשיכים בעותק חדש לתרגום מחדש.", "info");
  await runBatchAiTranslation({ resume: false, alt: { shareTranslated, restart: true, establishedNames: derived.established } });
}

function batchFeedback(text, kind = "", reveal = null) {
  const el = $("aiRunFeedback");
  el.textContent = text;
  el.dataset.state = kind;
  if (reveal && !$("aiTranslateModal").classList.contains("hidden")) $(reveal).scrollIntoView({ block: "start", behavior: "instant" });
}
function batchNotice(text) {
  $("aiBatchNotice").textContent = text;
  batchFeedback(text, "notice", "aiBatchNotice");
}
async function runBatchAiTranslation({ resume = false, alt = null } = {}) {
  $("aiBatchNotice").textContent = "";
  if (!state.cues.length) return batchNotice("טען קודם קובץ כתוביות.");
  if (state.aiAbortCtrl || state.singleAiController) return batchNotice("יש כבר תרגום פעיל.");
  if (comparisonController) return batchNotice("המתן לסיום השוואת המודלים או עצור אותה.");
  const opts = getCurrentAiTranslateOpts();
  const scope = resume ? scopedStop()?.scope : null;
  if (resume) opts.onlyUntranslated = true;
  const settings = loadAiSettings();
  if (alt) {
    // Restart in a separate copy: same approved providers, translated
    // context only when the user explicitly opted in for the restart.
    opts.shareTranslated = alt.shareTranslated;
    opts.establishedNames = alt.establishedNames;
    opts.enforceGlossaryTerms = true;
    if (alt.restart) opts.onlyUntranslated = false;
  }
  const clearFailures = () => {
    for (const [provider, failure] of providerFailures) if (!failure.hard) clearProviderFailure(provider);
    failedRoutes.clear();
  };
  refreshTranslationBible(opts);
  opts.preservedRomaji = findPreservedRomaji(state.cues, opts);
  const romajiSkipped = opts.preservedRomaji.size;
  const cueRevision = (c) => [c.text, c.original, c.start, c.end, c.aiTranslation];
  const eligible = (c) => c.id !== state.editingCueId && !state.editorDrafts.has(c.id) && isAiTranslationTarget(c, opts);
  const dupKey = (c) => `${String(c?.ass?.style || "").trim()}||${String(c?.original || "").replace(/\s+/g, " ").trim()}`;
  const rawTargets = aiTargetCandidates(opts, scope).map(({c, idx}) => ({ c, idx, revision: cueRevision(c) }));
  const existingByDup = new Map();
  for (const cue of state.cues) {
    if (!cue?.original || !isHebrewDialogue(cue.text)) continue;
    const k = dupKey(cue);
    if (k.length > 2 && !existingByDup.has(k)) existingByDup.set(k, cue.text);
  }
  const dupFollowers = new Map();
  const seenTargetDup = new Set();
  const targets = [];
  let dupReusedCount = 0;
  for (const t of rawTargets) {
    const k = dupKey(t.c);
    if (k.length <= 2) { targets.push(t); continue; }
    if (existingByDup.has(k)) {
      applyAiTranslation(t.c, existingByDup.get(k), { translator: "זיכרון כפילויות (חיסכון במכסה)" });
      dupReusedCount++;
      continue;
    }
    if (seenTargetDup.has(k)) {
      if (!dupFollowers.has(k)) dupFollowers.set(k, []);
      dupFollowers.get(k).push(t);
      continue;
    }
    seenTargetDup.add(k);
    targets.push(t);
  }
  const propagateDup = (cue, he, meta) => {
    const k = dupKey(cue);
    const list = dupFollowers.get(k);
    if (!list?.length || !he) return 0;
    let applied = 0;
    for (const f of list) {
      if (unchanged(f)) {
        applyAiTranslation(f.c, he, { ...meta, translator: `${meta.translator} (שכפול כפילות)` });
        applied++;
      }
    }
    dupFollowers.delete(k);
    return applied;
  };
  if (dupReusedCount > 0) {
    persistAutosave();
    refreshAllViews();
    showToast(`♻️ נחסכו ${dupReusedCount} בקשות AI בזכות שימוש חוזר בשורות זהות שכבר תורגמו.`, "info");
  }
  const targetScope = new Set(targets.map(({c}) => c.id));
  const unchanged = ({ c, idx, revision }) => c === state.cues[idx] && eligible(c)
    && cueRevision(c).every((v, i) => v === revision[i]);
  if (!targets.length) { renderPrimaryAction(); return batchNotice(romajiSkipped ? `אין שורות שממתינות לתרגום. דולגו ${romajiSkipped} שורות רומאג'י.` : "אין שורות מתאימות שממתינות לתרגום. לא נשלחו כתוביות."); }
  const reportNotStarted = (note, steps = [], reveal = "aiApprovalSection") => {
    $("aiBatchNotice").textContent = `${note} לא נשלחו כתוביות בהרצה זו.`;
    $("aiProgressBox").classList.remove("hidden");
    $("aiProgressLabel").textContent = "התרגום לא התחיל";
    $("aiProgressPct").textContent = `${renderProgressBars()}%`;
    $("aiProgressLog").textContent = `${targets.length} שורות מתאימות לתרגום. לא נמצא מסלול שאפשר להתחיל בו.`;
    $("aiProgressLog").classList.add("ai-stop-diagnosis");
    renderFallbackEvents(steps.map((step) => `לא נוסה · ${step.label}: ${step.skipped}`));
    $("aiFallbackDetails").open = true;
    lastStop = { projectId: state.projectId, scope: targetScope, reason: note };
    $("aiTranslateModal").classList.remove("hidden");
    renderApprovalPanel(settings, opts);
    renderStopActions();
    renderPrimaryAction();
    batchFeedback("התרגום לא התחיל. בחר ספק מאושר למעלה ואז המשך מהשורות החסרות.", "notice", reveal);
    if (reveal === "aiApprovalSection") focusApprovalPanel();
  };
  // The approval checkboxes are the consent for this run. There is no
  // second confirmation dialog and no dead end behind a paused first row:
  // whatever ready providers are checked form the automatic failover chain.
  const approvedProviders = currentApprovals(settings, opts);
  const plan = aiPlan(settings, opts, approvedProviders);
  const runnableSteps = plan.filter((step) => !step.skipped);
  const runnable = [...runnableSteps.filter((step) => !providerFailures.has(step.provider)),
    ...runnableSteps.filter((step) => providerFailures.has(step.provider))];
  if (!runnable.length) {
    clearFailures();
    const awaiting = [...new Set(plan.filter((step) => planStepBlockKind(step) === "approval").map((step) => AI_LABELS[step.provider]))];
    const keyless = [...new Set(plan.filter((step) => planStepBlockKind(step) === "key").map((step) => AI_LABELS[step.provider]))];
    const classicFirst = plan[0]?.provider === "classic";
    const note = awaiting.length
      ? `${classicFirst ? "Pollinations Classic לא זמין לתרגום כתוביות כרגע (HTTP 400 אצל הספק), ולכן הוא לא יופעל. " : ""}עדיין לא אישרת ספק מוכן להרצה הזו. סמן לפחות אחד מהספקים שממתינים לאישור (${awaiting.join(", ")}) ברשימה למעלה, ואז לחץ ״המשך ${targets.length} שורות חסרות״.`
      : keyless.length
        ? `חסר מפתח ל־${keyless.join(", ")}. זה לא עניין של אישור: הוסף מפתח לספק אחד מהם, או סמן ספק מוכן אחר ברשימת האישורים.`
        : plan.length ? `${plan[0].label}: ${plan[0].skipped || "אין מסלול חינמי מאושר"}` : "הרשימה ריקה. הוסף מודל או עבור לבחירה ידנית.";
    const waiting = plan.map((step) => routeWaitingUntil(step.provider, step.model)).filter((t) => t > Date.now());
    if (waiting.length) armContinuation(Math.min(...waiting));
    reportNotStarted(note, plan);
    return;
  }

  lastStop = null; renderStopActions(); clearFailures();
  pushUndo();
  state.aiAbortCtrl = new AbortController();
  batchFeedback(`מכין ${targets.length} שורות · ${runnable[0].label}`, "running", "aiProgressBox");
  updateAiResetButton();
  const switchEvents = plan.filter((s) => s.skipped).map((s) => `לא נוסה · ${s.label}: ${s.skipped}`);
  $("aiBatchNotice").textContent = "";
  $("aiProgressBox").classList.remove("hidden");
  $("aiProgressLabel").textContent = `מכין תרגום · ${runnable[0].label}`;
  $("aiProgressBox").scrollIntoView({ block: "start", behavior: "instant" });
  $("aiProgressPct").textContent = `${renderProgressBars()}%`;
  renderFallbackEvents(switchEvents);
  const skippedNote = plan.filter((s) => s.skipped).map((s) => `${s.label} (${s.skipped})`);
  $("aiProgressLog").classList.remove("ai-stop-diagnosis");
  if ($("aiFallbackDetails")) $("aiFallbackDetails").open = false;
  $("aiProgressLog").textContent = `תכנית התרגום: ${runnable.map((s) => s.label).join(" ← ")}${skippedNote.length ? ` · דולגו: ${skippedNote.join(", ")}` : ""}`;
  $("btnAiStartRun").disabled = true;
  $("btnAiResumeRun").disabled = true;
  $("btnAiCancelRun").classList.remove("hidden");
  $("aiBgStatusStop")?.classList.remove("hidden");
  $("aiBgStatusResume")?.classList.add("hidden");
  setBusy(true);

  const batchSize = Math.min(50, Math.max(1, Math.trunc(Number(opts.batchSize)) || 35));
  let doneCount = 0, skippedCount = 0;
  const qaEntries = [];
  let stepIdx = 0;
  const rateRetries = new Set();
  const transientRetries = new Map();
  const poorYield = new Map();
  const smallerGroups = new Map();
  // Credential rotation is bounded per run: each saved credential of a provider
  // is tried at most once, only after a genuinely credential-specific
  // rejection. Quota, balance, throttle, 403 and ambiguous failures never
  // rotate; they keep the existing cooldown and approved-model fallback.
  const credentialRuns = new Map();
  const credentialRunFor = (provider) => {
    if (isTabKeyProvider(provider) || !Object.hasOwn(AI_KEY_LINKS, provider)) return null;
    if (!credentialRuns.has(provider)) {
      const current = loadAiSettings();
      credentialRuns.set(provider, { list: listAiCredentials(provider, current), rejected: new Set() });
    }
    return credentialRuns.get(provider);
  };
  const blockedProviders = new Set();
  const malformedRecoveryUsed = new Set();
  // Adaptive batch-size ladder (Meir, 2026-12-19): start up to 30 lines per
  // request on strong routes (fewer requests, protects daily quotas), and on
  // timeout / invalid JSON / partial yield step down per route
  // 30 -> 20 -> 15 -> 10 -> 7 -> 5 -> 3 -> 2 -> 1 until it works, so a run
  // never stalls on batch size. The working size is remembered per route,
  // persisted across runs, and steps back up cautiously after successes.
  const BATCH_LADDER = [35, 30, 20, 15, 10, 7, 5, 3, 2, 1];
  const BATCH_SIZES_KEY = "meir_substudio_batch_sizes_v1";
  const routeSizes = new Map();
  try {
    for (const [route, size] of Object.entries(JSON.parse(localStorage.getItem(BATCH_SIZES_KEY) || "{}")))
      if (BATCH_LADDER.includes(size)) routeSizes.set(route, size);
  } catch {}
  const routeSuccesses = new Map();
  let quotaWarned = false;
  const persistRouteSizes = () => { try { localStorage.setItem(BATCH_SIZES_KEY, JSON.stringify(Object.fromEntries(routeSizes))); } catch {} };
  const routeKeyOf = (cfg) => `${cfg.provider}:${cfg.model}`;
  const ladderSizeFor = (cfg) => {
    const cap = cfg.provider === "cohere" ? 10 : 35; // Cohere 8k input window
    const remembered = routeSizes.get(routeKeyOf(cfg));
    return Math.min(cap, remembered || cap, Math.max(1, batchSize));
  };
  const setRouteSize = (cfg, size) => { routeSizes.set(routeKeyOf(cfg), size); persistRouteSizes(); return size; };
  const stepDownRoute = (cfg, currentItems) => {
    const current = Math.min(ladderSizeFor(cfg), currentItems || ladderSizeFor(cfg));
    const next = BATCH_LADDER.find((size) => size < current) || 1;
    routeSuccesses.set(routeKeyOf(cfg), 0);
    return setRouteSize(cfg, next);
  };
  const noteBatchSize = (cfg, size, why) => {
    const msg = `📉 ${aiModelLabel(cfg)}: ${why} מקטין את השליחה ל-${size} שורות בבקשה וממשיך.`;
    switchEvents.push(msg); renderFallbackEvents(switchEvents);
    $("aiProgressLog").textContent = msg;
  };
  let runGroupCap = 30;
  let ovhQuotaFailures = 0;
  const softFailedSteps = new Set();
  // 1.8.67: one stubborn line must never stop the whole run. A lone line
  // failing bad_response/alignment on 4 routes is deferred (stays missing,
  // continue/QA handle it) and the rest of the file keeps translating.
  const lineRouteFailures = new Map(); const deferredLines = []; let waitCycles = 0;
  // רשומת ריצה מתמשכת: ספירות בלבד (בלי תוכן), לנקודת המשך אחרי רענון או הופעלה מחדש.
  const runRecord = { projectId: state.projectId, subFileName: state.subFileName || "", total: targets.length, doneCount: 0, skippedCount: 0, status: "running", startedAt: new Date().toISOString() };
  let storageWarned = false;
  const checkpointRun = async (status = "running") => {
    const ok = await saveSnapshotNow();
    if (ok === false && !storageWarned) {
      storageWarned = true;
      showToast("⚠️ הדפדפן לא אישר שמירה מקומית. התרגום ממשיך, אבל מומלץ לייצא גיבוי או לפנות שטח אחסון כדי לא לאבד שורות ברענון.", "error");
    }
    runRecord.doneCount = doneCount;
    runRecord.skippedCount = skippedCount;
    runRecord.status = status;
    try { await saveTranslationRun(runRecord); } catch {}
  };
  let config = resolveAiConfig({ ...settings, [`${runnable[0].provider}Model`]: runnable[0].model }, runnable[0].provider);
  updateAiRunIndicators({ running: true, modelLabel: aiModelLabel(config) });
  const updateProgress = () => {
    // One truth (1.8.57): modal % = overall project % like bottom bar,
    // not this-run targets (modal showed 0% while bottom showed 13%).
    $("aiProgressPct").textContent = `${renderProgressBars()}%`;
    $("aiProgressLog").textContent = `✅ הושלמו ${doneCount} מתוך ${targets.length} שורות`;
    updateAiRunIndicators({ running: true, pct, modelLabel: aiModelLabel(config) });
    batchFeedback(`מתרגם · ${pct}% · ${aiModelLabel(config)}`, "running");
  };

  const noteCredentialSwitch = (label, remaining) => {
    const stamp = new Date().toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit" });
    const msg = `${stamp} — ${label}: הספק דחה את המפתח עצמו. מנסה מפתח שמור נוסף באותו ספק ומודל${remaining ? ` (${remaining} נותרו לניסיון)` : ""}.`;
    switchEvents.push(msg);
    renderFallbackEvents(switchEvents);
    $("aiProgressLog").textContent = msg;
  };

  const noteSwitch = (fromLabel, toLabel) => {
    const stamp = new Date().toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit" });
    switchEvents.push(`${stamp} · מעבר מ-${fromLabel} אל ${toLabel}`);
    renderFallbackEvents(switchEvents);
    $("aiProgressLog").textContent = `ממשיך עם ${toLabel}.`;
    batchFeedback(`עובר למודל הבא · ${toLabel}`, "running");
    setRunLive(`שלב 1 תרגום · עובר מ־${fromLabel} אל ${toLabel} וממשיך מהשורות החסרות`);
    updateAiRunIndicators({ running: true, pct: Math.round(((doneCount + skippedCount) / targets.length) * 100), modelLabel: toLabel });
  };

  try {
    await checkpointRun();
    const fallbackStillApproved = (step) => {
      if (!step) return false;
      // The first route that can actually start needs no fallback switch;
      // every later route needs automatic switching on and a still-checked
      // approval. Unchecking a provider mid-run revokes it immediately.
      if (step !== runnable[0] && (!opts.autoFallback || !loadAiSettings().autoFallback)) return false;
      return liveApprovals(approvedProviders).has(step.provider);
    };
    for (let start = 0; start < targets.length; start += batchSize) {
      if (state.aiAbortCtrl.signal.aborted) break;
      const targetWindow = targets.slice(start, start + batchSize);
      // Read fresh context from the same project. Never replace text edited while waiting for an earlier batch.
      if (!targetWindow.every(({ c, idx }) => state.cues[idx] === c)) throw new Error("סדר הכתוביות השתנה. הפעל שוב כדי לשלוח את ההקשר הנכון.");
      const slice = targetWindow.filter(unchanged);
      skippedCount += targetWindow.length - slice.length;
      if (!slice.length) { updateProgress(); continue; }
      const scene = prepareTranslationScene(committedCues(), slice.map(({ idx }) => idx), opts);
      skippedCount += slice.length - scene.items.length;
      if (!scene.items.length) { updateProgress(); continue; }

      $("aiProgressLabel").textContent = `מתרגם ${start + 1}–${Math.min(targets.length, start + batchSize)} מתוך ${targets.length} · ${aiModelLabel(config)}`;

      // Malformed or partial replies are recovered on the same model and the
      // same credential with progressively smaller remaining groups before any
      // approved fallback: a failed group splits in two (bounded depth and
      // bounded extra requests per batch), a lone cue gets one direct retry.
      // Rows are applied only after full validation and are never re-requested.
      const groups = [];
      // OpenRouter free is 50 requests/day: larger groups, fewer requests.
      // Cohere input window is 8k tokens: smaller groups.
      const maxGroup = Math.max(1, Math.min(ladderSizeFor(config), smallerGroups.get(orderModelKey(config)) || scene.items.length));
      for (let i = 0; i < scene.items.length; i += maxGroup) groups.push({ items: scene.items.slice(i, i + maxGroup), depth: 0, loneTried: false });
      let extraGroupRequests = 0;
      while (groups.length) {
        if (state.aiAbortCtrl.signal.aborted) break;
        const group = groups.shift();
        let groupRows = null;
        while (!groupRows) {
        if (state.aiAbortCtrl.signal.aborted) break;
        try {
          const sendSize = ladderSizeFor(config);
          if (group.items.length > sendSize) {
            const chunks = [];
            for (let i = 0; i < group.items.length; i += sendSize)
              chunks.push({ items: group.items.slice(i, i + sendSize), depth: group.depth, loneTried: false });
            groups.unshift(...chunks);
            groupRows = [];
            break;
          }
          $("aiProgressLabel").textContent = `מתרגם · ${aiModelLabel(config)} · שליחה של ${group.items.length} שורות בבקשה`;
          if (config.key && Object.hasOwn(AI_KEY_LINKS, config.provider) && !listAiCredentials(config.provider, loadAiSettings()).includes(config.key)) {
            throw Object.assign(new Error("המפתח השתנה או הוסר. לא נשלחה בקשת תרגום עם המפתח הקודם."), { kind: "route_revoked", stage: "preflight" });
          }
          if (!fallbackStillApproved(runnable[stepIdx])) {
            throw Object.assign(new Error("הגיבוי לנתיב הזה אינו מאושר עוד."), { kind: "route_revoked" });
          }
          refreshTranslationBible(opts);
          const reqStartedAt = Date.now();
          const watchdogSec = Math.round(translationBatchTimeoutMs(group.items.length) / 1000);
          const runStartedAt = runRecord.startedAt ? Date.parse(runRecord.startedAt) : reqStartedAt;
          const tickLive = () => {
            const elapsedSec = Math.round((Date.now() - reqStartedAt) / 1000);
            const rate = doneCount > 0 ? doneCount / Math.max(1, (Date.now() - runStartedAt) / 1000) : 0;
            const remainingLines = Math.max(0, targets.length - doneCount - skippedCount);
            const eta = rate > 0 && remainingLines > 0 ? ` · סיום תרגום משוער בעוד כ-${Math.ceil(remainingLines / rate)} שנ׳ (הערכה)` : "";
            const warn = elapsedSec >= 45 ? " · ⚠️ אין תשובה עדיין — ה-watchdog יקטין אצווה ויעבור מודל" : "";
            const liveMsg = `שלב 1 תרגום · מחכה לתשובה מ־${aiModelLabel(config)} · שורות ${group.items[0]?.i + 1}–${group.items.at(-1)?.i + 1} (${group.items.length} בבקשה) · ${elapsedSec} שנ׳ בבקשה, watchdog ${watchdogSec} שנ׳ · בהרצה הושלמו ${doneCount}/${targets.length}${eta}${warn}`;
            $("aiProgressLog").textContent = `⏳ ${liveMsg}`;
            runLive.active = true; runLive.text = liveMsg; renderStatusNow();
          };
          tickLive();
          const liveTicker = setInterval(tickLive, 1000);
          try {
          groupRows = await translateCueBatch({ ...scene, items: group.items, opts: { ...opts,
            onProviderPacing: (ms) => { const m = `שלב 1 תרגום · ממתין לקצב OVHcloud לפני השליחה הבאה (${Math.ceil(ms / 1000)} שניות) · אז שולח ל־${aiModelLabel(config)}`; $("aiProgressLog").textContent = m; setRunLive(m); }, allowLocalDownload: runnable[0].provider === "local" && config.provider === "local" && start === 0,
            beforeCloudSend: (provider) => {
              if (config.key && Object.hasOwn(AI_KEY_LINKS, provider) && !listAiCredentials(provider, loadAiSettings()).includes(config.key)) {
                throw Object.assign(new Error("המפתח השתנה או הוסר. לא נשלחו יותר כתוביות לספק הזה."), { kind: "route_revoked" });
              }
              if (!fallbackStillApproved(runnable[stepIdx])) {
                throw Object.assign(new Error("אישור השיתוף עם ספק זה בוטל. לא נשלחו אליו כתוביות נוספות."), { kind: "route_revoked" });
              }
            },
            onPoorYield: () => {
              const routeKey = `${config.provider}:${config.model}`;
              poorYield.set(routeKey, (poorYield.get(routeKey) || 0) + 1);
              noteBatchSize(config, stepDownRoute(config, group.items.length), "החזיר רק חלק מהשורות.");
            },
            onLocalProgress: (pct) => { $("aiProgressLog").textContent = `מוריד חבילת תרגום מקומית: ${pct}%`; } }, config, signal: state.aiAbortCtrl.signal });
          } finally { clearInterval(liveTicker); }
        } catch (err) {
          if (state.aiAbortCtrl.signal.aborted) break;
          // Valid lines from a partially-invalid reply are saved at once;
          // only the missing ids continue to split/fallback. A batch is
          // never wholly discarded because of one bad line.
          if (Array.isArray(err?.partialRows) && err.partialRows.length) {
            for (const row of err.partialRows) {
              const entry = slice[row.i];
              if (entry && row.he && unchanged(entry)) { const finalHe = qaCommitLine(entry.c, row.he, opts, config); const meta = { translator: aiModelLabel(config), translatorTier: qaModelTier(config.provider, config.model) }; applyAiTranslation(entry.c, finalHe, meta); propagateDup(entry.c, finalHe, meta); doneCount++; qaEntries.push(entry); }
            }
            const missingIds = new Set(err.missingIds || []);
            const attempted = err.partialRows.length + missingIds.size;
            if (attempted >= 4 && err.partialRows.length / attempted <= 0.34) {
              const routeKey = `${config.provider}:${config.model}`;
              poorYield.set(routeKey, (poorYield.get(routeKey) || 0) + 1);
              if (poorYield.get(routeKey) >= 2) err.poorYieldAdvance = true;
            }
            group.items = group.items.filter((item) => missingIds.has(Number(item.i)));
            updateProgress();
            await checkpointRun();
            refreshAllViews();
            if (!group.items.length) { groupRows = []; break; }
          }
          if (group.items.length === 1 && err?.kind === "bad_response") {
            const key = String(group.items[0].en || group.items[0].i);
            const n = (lineRouteFailures.get(key) || 0) + 1; lineRouteFailures.set(key, n);
            if (n >= 4) {
              deferredLines.push(group.items[0]);
              const msg = `⏭ שורה אחת נכשלה ב-${n} מסלולים (${shortFailReason(err)}), נדחית לסוף ולא עוצרת את התרגום. שאר השורות ממשיכות; היא תישאר חסרה להמשך/בקרת איכות.`;
              switchEvents.push(msg); renderFallbackEvents(switchEvents); $("aiProgressLog").textContent = msg;
              groupRows = []; break;
            }
          }
          // Only an explicit invalid/expired-credential response on HTTP 401
          // may try another saved credential of the same provider and model.
          // A generic or ambiguous 401, Quest attestation failures, quota,
          // balance, throttle and 403 never rotate: fall back or stop.
          if (config.provider !== "openrouter" && !isTabKeyProvider(config.provider) && credentialRotationAllowed(err) && fallbackStillApproved(runnable[stepIdx])) {
            const credRun = credentialRunFor(config.provider);
            if (credRun) {
              credRun.rejected.add(config.key);
              const next = credRun.list.find((saved) => !credRun.rejected.has(saved));
              if (next) {
                config = { ...config, key: next };
                noteCredentialSwitch(aiModelLabel(config), credRun.list.length - credRun.rejected.size);
                continue;
              }
            }
          }
          // Transient failures (Gemini HTTP 503, short 429) wait and retry
          // inside the run, bounded to 2 retries per route, with a visible
          // countdown - never an immediate hard-fail, never an endless loop.
          const transient = err?.kind === "server" || (err?.kind === "ratelimit" && !err.directQuota);
          const transientCount = transientRetries.get(stepIdx) || 0;
          if (opts.autoFallback && fallbackStillApproved(runnable[stepIdx]) && transient
              && transientCount < 2 && !(err.retryAfterMs > 120000)) {
            transientRetries.set(stepIdx, transientCount + 1);
            const waitMs = Math.min(60000, Math.max(3000, err.retryAfterMs || (transientCount ? 20000 : 8000)));
            for (let left = Math.ceil(waitMs / 1000); left > 0; left--) {
              if (state.aiAbortCtrl.signal.aborted) break;
              const m = `שלב 1 תרגום · ${aiModelLabel(config)}: ${shortFailReason(err)} · תקלה זמנית, מחכה ${left} שניות ומנסה שוב באותו מודל (ניסיון ${transientCount + 1} מתוך 2) · נשמרו ${doneCount}/${targets.length} בהרצה`;
              $("aiProgressLog").textContent = `⏳ ${m}`; setRunLive(m);
              batchFeedback(`ממתין לתקלה זמנית · ניסיון נוסף בעוד ${left} שניות`, "running");
              await waitForAiRetry(1000, state.aiAbortCtrl.signal);
            }
            if (state.aiAbortCtrl.signal.aborted) break;
            continue;
          }
          const betterRouteAvailable = opts.autoFallback && loadAiSettings().autoFallback && runnable.slice(stepIdx + 1)
            .some((step) => !blockedProviders.has(step.provider) && fallbackStillApproved(step));
          if (err?.poorYieldAdvance && betterRouteAvailable) {
            // A model returning 1-of-7 twice must not burn the chain:
            // deprioritize it for this run and move to the next route.
            switchEvents.push(`${aiModelLabel(config)}: החזיר רק חלק קטן מהשורות בשתי אצוות, ולכן יורד בעדיפות בהרצה זו. ממשיך במודל הבא; השורות התקינות נשמרו.`);
            renderFallbackEvents(switchEvents);
            failedRoutes.add(`${config.provider}:${config.model}`);
            stepIdx = nextPlanStepIndex(runnable, stepIdx, "bad_response", (step) => opts.autoFallback && loadAiSettings().autoFallback && fallbackStillApproved(step), blockedProviders);
            if (stepIdx < runnable.length) {
              config = resolveAiConfig({ ...settings, [`${runnable[stepIdx].provider}Model`]: runnable[stepIdx].model }, runnable[stepIdx].provider);
              noteSwitch(runnable[stepIdx - 1]?.label || "", aiModelLabel(config));
              continue;
            }
          }
          const malformed = err?.kind === "bad_response";
          const slow = err?.kind === "timeout";
          if (slow && betterRouteAvailable && group.items.length > 1) {
            const nextIdx = nextPlanStepIndex(runnable, stepIdx, "timeout",
              (step) => opts.autoFallback && loadAiSettings().autoFallback && fallbackStillApproved(step), blockedProviders);
            if (nextIdx < runnable.length) {
              switchEvents.push(`${aiModelLabel(config)}: לא ענה בזמן על ${group.items.length} שורות, ולכן עוברים מיד למסלול המאושר הבא באותו גודל אצווה במקום להקטין ולחכות שוב.`);
              renderFallbackEvents(switchEvents);
              failedRoutes.add(`${config.provider}:${config.model}`);
              softFailedSteps.add(stepIdx);
              const fromLabel = aiModelLabel(config);
              stepIdx = nextIdx;
              config = resolveAiConfig({ ...settings, [`${runnable[stepIdx].provider}Model`]: runnable[stepIdx].model }, runnable[stepIdx].provider);
              noteSwitch(fromLabel, aiModelLabel(config));
              continue;
            }
          }
          if ((malformed || slow || err?.kind === "batch_size") && fallbackStillApproved(runnable[stepIdx])) {
            if (malformed && betterRouteAvailable) malformedRecoveryUsed.add(stepIdx);
            // Stay on the active model: split the failed group into smaller
            // remaining groups, so validated rows are never re-requested and
            // one bad cue cannot discard a whole batch.
            if (group.items.length > 1 && extraGroupRequests < 600) {
              // Daily-quota guard: on OpenRouter prefer switching route over
              // tiny batches that would burn the 50/day budget.
              const nextSize = BATCH_LADDER.find((size) => size < group.items.length) || 1;
              if (config.provider === "openrouter" && nextSize < 7 && betterRouteAvailable) {
                switchEvents.push(`OpenRouter: שליחה קטנה מ-7 שורות תשרוף את מכסת 50 הבקשות היומית, ולכן עוברים למסלול הבא במקום להקטין עוד.`);
                renderFallbackEvents(switchEvents);
              } else {
                extraGroupRequests++;
                const size = stepDownRoute(config, group.items.length);
                runGroupCap = Math.min(runGroupCap, size);
                const key = orderModelKey(config);
                smallerGroups.set(key, Math.min(smallerGroups.get(key) || size, size));
                const chunks = [];
                for (let i = 0; i < group.items.length; i += size)
                  chunks.push({ items: group.items.slice(i, i + size), depth: group.depth + 1, loneTried: false });
                groups.unshift(...chunks);
                noteBatchSize(config, size, shortFailReason(err) + ".");
                if (config.provider === "openrouter" && !quotaWarned) {
                  const remainingLines = Math.max(0, targets.length - doneCount - skippedCount);
                  if (Math.ceil(remainingLines / size) > 40) {
                    quotaWarned = true;
                    switchEvents.push(`⚠️ OpenRouter: בקצב של ${size} שורות לבקשה יידרשו כ-${Math.ceil(remainingLines / size)} בקשות לשורות שנותרו, קרוב למכסת 50 היומית. כדאי לאשר ספק נוסף.`);
                    renderFallbackEvents(switchEvents);
                  }
                }
                break;
              }
            }
            // A lone cue (or the split bound) gets one bounded same-model retry
            // with the same credential; only then does the approved fallback run.
            if (!group.loneTried && err.kind !== "batch_size") {
              group.loneTried = true;
              $("aiProgressLog").textContent = `⏳ ${shortFailReason(err)}. מנסה שוב את הקבוצה הקטנה באותו מודל ובאותו מפתח...`;
              await waitForAiRetry(1200, state.aiAbortCtrl.signal);
              continue;
            }
          }
          const failure = fallbackFailureKind(err, { exhausted: true });
          const failedLabel = aiModelLabel(config);
          const failedStepIdx = stepIdx;
          const failedStep = runnable[failedStepIdx];
          const phase = err?.stage === "preflight" ? "בדיקת גישה (לפני שליחת הכתוביות)" : (err?.kind === "ovh_long_quota" && !err.status) || err?.kind === "model_backoff" ? "בדיקת זמינות בכרטיסייה" : "תרגום";
          const why = preciseFailure(err, failure, failedStep.provider);
          switchEvents.push(`${failedLabel} · ${phase}: ${shortFailReason(err).replace(/[.\s]+$/, "")}.${retryExplanation(err)}`);
          renderFallbackEvents(switchEvents);
          if (["provider_cooldown", "direct_quota", "auth", "billing", "account_quota", "free_key", "route_revoked", "catalog", "classic_model", "classic_unavailable", "ovh_long_quota"].includes(failure)) failedProviders.add(failedStep.provider);
          else failedRoutes.add(`${failedStep.provider}:${failedStep.model}`);
          recordProviderFailure(failedStep.provider, failure, `${failedLabel}: ${why}`, { resetAtMs: err?.resetAtMs || (err?.retryAfterFromHeader && err.retryAfterMs > 3600000 ? Date.now() + err.retryAfterMs : 0), status: err?.status || 0, model: failedStep.model });
          if (["timeout", "bad_response", "network", "server", "ratelimit"].includes(failure)) softFailedSteps.add(failedStepIdx);
          if (failure === "ovh_long_quota" && ++ovhQuotaFailures >= 2) {
            // Two OVH models reporting the annual anonymous quota means the
            // anonymous OVH route is exhausted for this session; cycling the
            // remaining OVH models only wastes minutes.
            blockedProviders.add("ovh");
            switchEvents.push("OVHcloud: שני מודלים דיווחו שמכסת האנונימי השנתית נוצלה, ולכן מסלול OVH האנונימי סומן כמוצה להרצה זו ולא ינוסו עוד מודלי OVH. הפתרון: ספק מאושר אחר, או מפתח OVHcloud אישי אם יש.");
            renderFallbackEvents(switchEvents);
          }
          stepIdx = nextPlanStepIndex(runnable, stepIdx, failure, (step) => opts.autoFallback && loadAiSettings().autoFallback && fallbackStillApproved(step), blockedProviders);
          if (stepIdx >= runnable.length && softFailedSteps.size && runGroupCap > 1
              && [...softFailedSteps].some((i) => !blockedProviders.has(runnable[i].provider) && fallbackStillApproved(runnable[i]))) {
            // Second/third pass over soft-failed routes at 5 -> 3 -> 1
            // before giving up (1.8.57: previously skipped when the ladder
            // had already shrunk the cap, ending the run at 52% while
            // soft-failed approved routes were still untried at size 1).
            runGroupCap = runGroupCap > 5 ? 5 : runGroupCap > 3 ? 3 : 1;
            stepIdx = [...softFailedSteps].find((i) => !blockedProviders.has(runnable[i].provider) && fallbackStillApproved(runnable[i]));
            switchEvents.push(`סבב נוסף במסלולים שנכשלו זמנית, בקבוצות קטנות של עד ${runGroupCap} שורות · ${runnable[stepIdx].label}`);
            renderFallbackEvents(switchEvents);
            config = resolveAiConfig({ ...settings, [`${runnable[stepIdx].provider}Model`]: runnable[stepIdx].model }, runnable[stepIdx].provider);
            if (group.items.length > runGroupCap) {
              const rest = group.items.slice(runGroupCap);
              group.items = group.items.slice(0, runGroupCap);
              groups.unshift({ items: rest, depth: group.depth, loneTried: false });
            }
            continue;
          }
          if (stepIdx >= runnable.length && softFailedSteps.size && waitCycles < 2
              && [...softFailedSteps].some((i) => !blockedProviders.has(runnable[i].provider) && fallbackStillApproved(runnable[i]))) {
            // 1.8.67: transient 503/429/network/invalid-JSON on every route is
            // not a stop: wait visibly and retry soft routes at size 1, twice,
            // before auto-resume-at-renewal takes over.
            waitCycles++; runGroupCap = 1;
            for (let left = 30; left > 0; left--) {
              if (state.aiAbortCtrl.signal.aborted) break;
              const m = `שלב 1 תרגום · כל המסלולים נכשלו זמנית (503/429/רשת/JSON) · לא עוצר: מחכה ${left} שניות, אז סבב ${waitCycles} מתוך 2 בשורה אחת · נשמרו ${doneCount}/${targets.length} בהרצה`;
              $("aiProgressLog").textContent = `⏳ ${m}`; setRunLive(m);
              batchFeedback(`ממתין ומנסה שוב · ${left} שניות`, "running");
              await waitForAiRetry(1000, state.aiAbortCtrl.signal);
            }
            if (state.aiAbortCtrl.signal.aborted) break;
            transientRetries.clear();
            stepIdx = [...softFailedSteps].find((i) => !blockedProviders.has(runnable[i].provider) && fallbackStillApproved(runnable[i]));
            config = resolveAiConfig({ ...settings, [`${runnable[stepIdx].provider}Model`]: runnable[stepIdx].model }, runnable[stepIdx].provider);
            switchEvents.push(`סבב המתנה ${waitCycles} הסתיים, חוזר למסלולים הזמניים · ${runnable[stepIdx].label}`);
            renderFallbackEvents(switchEvents);
            if (group.items.length > 1) { const rest = group.items.slice(1); group.items = group.items.slice(0, 1); groups.unshift({ items: rest, depth: group.depth, loneTried: false }); }
            continue;
          }
          if (stepIdx >= runnable.length) {
            const remaining = Math.max(0, targets.length - doneCount - skippedCount);
            lastStop = { label: failedLabel, provider: failedStep.provider, failure, quota: quotaInfoFor(err, failure), projectId: state.projectId, scope: targetScope, reason: `${failedLabel}: ${why}` };
            const message = why.startsWith(failedLabel) ? why : `${failedLabel}: ${why}`;
            const untried = plan.filter((step) => step.skipped)
              .map((step) => `${step.label} — לא נוסה: ${step.skipped}`);
            const blockedNote = [...blockedProviders].map((provider) => `${AI_LABELS[provider]} — נחסם בהרצה זו אחרי כשל קשה (מכסה/גישה)`);
            const pin = ` לא נשאר מסלול מאושר שאפשר לנסות בהרצה הזו.${untried.length || blockedNote.length ? ` מסלולים שלא נוסו: ${[...untried, ...blockedNote].join("; ")}.` : ""} לא יישלחו בקשות נוספות עד שתבחר איך להמשיך.`;
            const missing = missingAiCues(targetScope).length;
            const scopeNote = remaining === missing ? `נותרו ${missing} שורות חסרות בהרצה הזו.`
              : `נותרו ${remaining} יעדים בהרצה הזו; ${missing} מהם ללא תרגום שמור.`;
            throw new Error(`${message}${retryExplanation(err)}${pin} ${scopeNote}`);
          }
          config = resolveAiConfig({ ...settings, [`${runnable[stepIdx].provider}Model`]: runnable[stepIdx].model }, runnable[stepIdx].provider);
          noteSwitch(failedLabel, aiModelLabel(config));
          $("aiProgressLabel").textContent = `מתרגם ${start + 1}–${Math.min(targets.length, start + batchSize)} מתוך ${targets.length} · ${aiModelLabel(config)}`;
        }
        }

        if (state.aiAbortCtrl.signal.aborted) break;
        // Commit this group's validated rows at once; committed rows leave the
        // queue and are never requested again in this run.
        if (Array.isArray(groupRows)) {
          groupRows.forEach((row) => {
            const entry = slice[row.i];
            if (entry && row.he && unchanged(entry)) {
              const finalHe = qaCommitLine(entry.c, row.he, opts, config);
              const meta = { translator: aiModelLabel(config), translatorTier: qaModelTier(config.provider, config.model) };
              applyAiTranslation(entry.c, finalHe, meta);
              propagateDup(entry.c, finalHe, meta);
              doneCount++; qaEntries.push(entry);
            } else skippedCount++;
          });
          updateProgress();
          await checkpointRun(); // שמירה מאומתת לפני האצווה הבאה — שורות שאומתו לא הולכות לאיבוד ברענון
          firebaseSync?.dirty(true); // Queue the committed rows during the run, not at the end.
          refreshAllViews();
          if (groupRows.length) {
            const rk = routeKeyOf(config);
            const wins = (routeSuccesses.get(rk) || 0) + 1;
            routeSuccesses.set(rk, wins);
            const current = ladderSizeFor(config);
            const cap = config.provider === "cohere" ? 10 : 35;
            if (wins >= (current <= 3 ? 4 : 2) && current < cap) {
              const up = [...BATCH_LADDER].reverse().find((size) => size > current && size <= cap);
              if (up) { setRouteSize(config, up); routeSuccesses.set(rk, 0);
                $("aiProgressLog").textContent = `📈 ${aiModelLabel(config)} עובד טוב; מגדיל בזהירות את השליחה ל-${up} שורות בבקשה.`; }
            }
          }
          const poorKey = `${config.provider}:${config.model}`;
          if ((poorYield.get(poorKey) || 0) >= 2 && opts.autoFallback && loadAiSettings().autoFallback) {
            const nextIdx = nextPlanStepIndex(runnable, stepIdx, "bad_response", (step) => fallbackStillApproved(step), blockedProviders);
            if (nextIdx < runnable.length) {
              switchEvents.push(`${aiModelLabel(config)}: החזיר רק חלק קטן מהשורות בשתי אצוות, ולכן יורד בעדיפות בהרצה זו. ממשיך במודל הבא; השורות התקינות נשמרו.`);
              renderFallbackEvents(switchEvents);
              failedRoutes.add(poorKey);
              const fromLabel = aiModelLabel(config);
              stepIdx = nextIdx;
              config = resolveAiConfig({ ...settings, [`${runnable[stepIdx].provider}Model`]: runnable[stepIdx].model }, runnable[stepIdx].provider);
              noteSwitch(fromLabel, aiModelLabel(config));
            }
          }
        }
      }

      if (state.aiAbortCtrl.signal.aborted) break;
      updateProgress();
      await checkpointRun();
      refreshAllViews();
    }

    if (!state.aiAbortCtrl.signal.aborted) {
      // Automatic QA pass (1.8.50): deterministic checks already ran at
      // commit; now the strongest approved model reviews this run's lines.
      // Stopping here only stops the review - translation stays saved and
      // unreviewed lines stay pending for the QA button.
      // QA immediately at 100% (1.8.57): when no missing lines remain,
      // review ALL translated lines (runQaReview skips already-checked),
      // not only this run's, so completion means translation+QA 100%.
      if (qaEnabled() && bottomProgressCounts().missing === 0) {
        const seen = new Set(qaEntries.map((en) => en.idx));
        state.cues.forEach((cue, idx) => {
          if (!seen.has(idx) && cue.original && looksUntranslatedEnglish(cue.original) && isHebrewDialogue(cue.text))
            qaEntries.push({ c: cue, cue, idx });
        });
      }
      let qaSummary = "", qaFinished = !qaEnabled() || !qaEntries.length, qaPending = 0, qaBlockedUntil = 0;
      if (qaEnabled() && qaEntries.length) {
        $("aiProgressLabel").textContent = "🔍 ביקורת איכות AI · זכר/נקבה, פיסוק, שמות ונאמנות";
        batchFeedback("בודק איכות תרגום · זכר/נקבה ופיסוק", "running");
        const qaReport = await runQaReview(qaEntries, { approvedProviders,
          translatorConfig: config, signal: state.aiAbortCtrl.signal,
          onProgress: (msg, done, total) => {
            updateAiRunIndicators({ running: true, phase: "qa" });
            $("aiProgressLog").textContent = msg;
            if (total) $("aiProgressPct").textContent = `${renderProgressBars()}%`;
          } });
        qaSummary = renderQaReport(qaReport);
        qaPending = qaReport.pending;
        qaBlockedUntil = qaReport.blockedUntil || 0;
        qaFinished = !qaReport.pending;
        await checkpointRun();
      }
      if (!state.aiAbortCtrl.signal.aborted) {
      const summary = `🎉 תורגמו ${doneCount} שורות${deferredLines.length ? `. ${deferredLines.length} שורות עקשניות נדחו ולא עצרו את הריצה; לחץ המשך שורות חסרות או בקרת איכות` : ""}${skippedCount ? `. ${skippedCount} שורות שהשתנו או שנערכו לא הוחלפו` : ""}${romajiSkipped ? `. דולגו ${romajiSkipped} שורות רומאג'י` : ""}.`;
      if (deferredLines.length) lastStop = { projectId: state.projectId, scope: targetScope, reason: `${deferredLines.length} שורות נדחו אחרי כשל במסלולים רבים` };
      showToast(summary, "success");
      $("aiProgressLog").textContent = qaSummary ? `${summary}\n${qaSummary}` : summary;
      $("aiProgressLabel").textContent = bottomProgressCounts().missing > 0
        ? `⏸ ההרצה נעצרה חלקית · נותרו ${bottomProgressCounts().missing} שורות · ${aiModelLabel(config)}`
        : `התרגום הסתיים · ${aiModelLabel(config)}`;
      $("aiProgressPct").textContent = `${renderProgressBars()}%`;
      batchFeedback(summary);
      const counts = bottomProgressCounts();
      const allDone = counts.missing === 0 && qaFinished && counts.qaRemaining === 0;
      // Incomplete end (1.8.69 screenshot: 436/498, QA 4/436): this is a
      // partial stop, not a finish. Keep the stop state, arm the automatic
      // continuation at renewal/recheck, and say exactly what remains.
      const resumeAt = allDone ? 0 : armContinuation(qaBlockedUntil);
      if (!allDone && counts.missing > 0)
        lastStop = { projectId: state.projectId, scope: targetScope,
          reason: `נותרו ${counts.missing} שורות חסרות אחרי ההרצה` };
      updateAiRunIndicators({ running: false, finished: allDone,
        summary: allDone
          ? `✅ התרגום הושלם 100% · בקרת איכות הסתיימה · ${counts.translated}/${counts.total} שורות · ${new Date().toLocaleTimeString("he-IL", { timeStyle: "short" })}`
          : `נשמרו ${doneCount} שורות חדשות בהרצה זו${qaPending ? ` · בקרת איכות: ${qaPending} מההרצה ממתינות למכסה` : ""} · המשך אוטומטי ב-${fmtResetAt(resumeAt)} או לחץ «המשך» עכשיו` });
      if (allDone) {
        clearTranslationRun().catch(() => {});
        providerFailures.clear(); failedProviders.clear(); failedRoutes.clear();
        disarmAutoResume();
      }
      }
    }
  } catch (err) {
    if (!state.aiAbortCtrl?.signal.aborted) {
      await checkpointRun("error");
      const savedLine = doneCount ? `נשמרו ${doneCount} שורות חדשות מאצוות שהושלמו.` : "לא נשמרו שורות חדשות בהרצה זו. תרגומים שהושלמו קודם נשארים בפרויקט כמו שהם.";
      const error = `${err.message}\n${savedLine}${opts.autoFallback || alt ? "" : " המעבר האוטומטי כבוי."}`;
      $("aiProgressLog").classList.add("ai-stop-diagnosis");
      $("aiProgressLog").textContent = error;
      $("aiProgressLabel").textContent = "התרגום נעצר";
      batchFeedback("התרגום נעצר. הסיבה ודרכי ההמשך מוצגות למעלה.", "notice", "aiProgressBox");
      if (switchEvents.length) $("aiFallbackDetails").open = true;
      lastStop ||= { projectId: state.projectId, scope: targetScope };
      if ($("aiTranslateModal").classList.contains("hidden")) showToast(`התרגום נעצר: ${error}`, "error");
      playErrorChime({ fatal: true });
      updateAiRunIndicators({ running: false, summary: doneCount ? `❌ התרגום נעצר — ${doneCount} שורות חדשות נשמרו` : "❌ התרגום נעצר — התרגומים הקיימים לא נפגעו" });

      renderStopActions();
    }
  } finally {
    if (state.aiAbortCtrl.signal.aborted) {
      await checkpointRun("stopped");
      const msg = doneCount ? `התרגום בוטל. נשמרו ${doneCount} שורות מאצוות שהושלמו.` : "התרגום בוטל לפני שנשמרו שורות חדשות. התרגומים הקיימים נשארו כמו שהם.";
      $("aiProgressLog").textContent = msg;
      $("aiProgressLabel").textContent = "התרגום בוטל";
      batchFeedback(msg, "notice", "aiProgressBox");
      lastStop = { projectId: state.projectId, scope: targetScope };
      renderStopActions();
      updateAiRunIndicators({ running: false, summary: doneCount ? `⏹ התרגום הופסק — ${doneCount} שורות נשמרו` : "⏹ התרגום הופסק — אין שורות חדשות; הקיימות נשמרו" });
    }
    state.aiAbortCtrl = null;
    clearRunLive();
    updateAiResetButton();
    $("btnAiStartRun").disabled = false;
    $("btnAiResumeRun").disabled = false;
    $("btnAiCancelRun").classList.add("hidden");
    setBusy(false);
    renderChainPreview();
    renderStopActions();
    // Nothing is running now: עצור hides, המשך N שורות חסרות appears (1.8.69).
    renderCornerSubtitleStatus();
  }
}
// =========================================================================
// 🔍 בקרת איכות QA + מודאל ייצוא ו-MKV
// =========================================================================
const qaKinds = {
  overlap: ['חפיפות זמנים', 'שתי כתוביות מופיעות יחד באותו אזור. אם זה לא מכוון, צפה במעבר ובחר איזו מהן תסתיים לפני שהאחרת מתחילה. אם שתיהן שייכות לדוברים שונים, ייתכן שצריך לשנות מיקום במקום לקצר.'],
  speed: ['קריאה מהירה', 'יש יותר מדי תווים ביחס לזמן התצוגה. קצר את הניסוח בלי לאבד משמעות, או הארך את זמן התצוגה אם יש מקום לפני הכתובית הבאה. ירידת שורה אינה מוסיפה זמן לקריאה.'],
  short: ['משך קצר', `הכתובית מוצגת פחות מ-${QA_MIN_DURATION} שניות. בדוק אם אפשר להאריך מעט בהתאם לדיבור ובלי ליצור חפיפה. שורה קצרה מאוד כמו קריאת ביניים יכולה להיות מכוונת.`],
  long: ['משך ארוך', `הכתובית מוצגת מעל ${QA_MAX_DURATION} שניות. צפה בסצנה ובדוק אם אפשר לקצר את הסיום או לחלק לפי הפסקה טבעית. השאר משך ארוך אם הוא מכוון.`],
  width: ['שורה רחבה', `אחת השורות חורגת מ-${QA_LINE_LIMIT} תווים. פצל במקום טבעי עד לשתי שורות, בלי לשבור מילה או שם. אם אין פיצול מתאים, קצר את הניסוח או חלק לשתי כתוביות בתזמון מתאים.`],
  lines: ['יותר מדי שורות', 'יש יותר משתי שורות באותה כתובית. ערוך את מעברי השורה או חלק את הטקסט לשתי כתוביות לפי הדיבור. אם אלה דוברים שונים, שמור על ההפרדה ביניהם.'],
  punctuation: ['פיסוק ורווחים', 'נמצא רווח מיותר או סימן פיסוק חשוד. בדוק את סדר הטקסט ואת התוצאה בנגן. ההצעה אינה מתרגמת או מחליפה מילים.'],
  untranslated: ['חשד שלא תורגמה', 'הטקסט נראה אנגלי, או נשאר כמו המקור האנגלי. השווה למקור ותרגם אם מדובר בדיאלוג. אם זו כתובית מקור שנשארה בכוונה, אין צורך לתקן.'],
  mixed: ['לטינית לצד עברית', 'נמצאו אותיות לטיניות בטקסט השמור בעברית. בדוק אם מדובר במילה שלא תורגמה, בשם שצריך לתעתק או בכתיב מכוון שאפשר להשאיר.'],
  glossary: ['בדיקת מילון', 'מונח מהמילון נמצא במקור, אבל לא נמצא האיות העברי הצפוי בתרגום. השווה למקור ולהקשר. תקן את השם בשורה או עדכן את ערך המילון אם הוא לא מתאים.'],
  faithfulness: ['נאמנות למקור', 'התרגום לא תואם את שורת המקור: שם חסר/זר/מפוצל, שורה קטועה, מספר או שלילה הפוכים, או תוכן מרכזי חסר. בקרת איכות AI במודל חזק תתרגם מחדש; אל תשאיר ככה.'],
  gender: ['זכר/נקבה', 'צורת גוף שני או הסכמת מגדר לא מתאימה למגדר הנמען/הדמות לפי ספר השמות וההקשר. התיקון האוטומטי משנה רק את צורת המגדר.'],
  empty: ['טקסט ריק', 'אין טקסט שמור לכתובית. שורה טכנית בלי טקסט מקור אפשר למחוק בתיקון המומלץ. אם נשמר טקסט מקור, תרגם את השורה עם AI או מלא ידנית. שורה עיצובית ריקה בכוונה לא חייבת מילוי.']
};
const qaSpecs = {
  faithfulness: ['בדיקת נאמנות', 'השורה לא תואמת את המקור. לחץ בקרת איכות AI כדי שמודל חזק יתרגם מחדש, או תקן ידנית מול המקור.'],
  overlap: ['חפיפות קצרות', `רק חפיפות של עד ${QA_MAX_AUTO_OVERLAP} שניות שבהן קיצור הכתובית המוקדמת משאיר זמן קריאה מספיק. תחילת הכתובית והטקסט נשארים כמו שהם.`],
  punctuation: ['פיסוק ורווחים', 'רק תיקוני סימנים ורווחים בטקסט עברי פשוט. הטקסט המלא מוצג להשוואה והזמנים נשארים כמו שהם.'],
  width: ['שבירת שורה', `רק כשאפשר להחליף רווח במעבר שורה ולקבל שתי שורות של עד ${QA_LINE_LIMIT} תווים. אין שינוי במילים, בסימנים או בזמנים.`],
  speed: ['הארכת זמן תצוגה', `רק כשיש מספיק זמן פנוי לפני הכתובית הבאה באותו אזור. הסיום נמשך ליעד הקריאה; ההתחלה והטקסט לא משתנים.`],
  short: ['הארכה למשך מינימלי', `רק כשיש מקום לפני הכתובית הבאה באותו אזור. הסיום נמשך ל-${QA_MIN_DURATION} שניות; ההתחלה והטקסט לא משתנים.`],
  empty: ['מחיקת כתובית ריקה', 'רק שורה טכנית בלי טקסט שמור ובלי טקסט מקור. השורה תימחק מהרצועה ואפשר לבטל מיד. שורה עם טקסט מקור לעולם לא תימחק.']
};
// Fix kinds that change only the cue's end time, and their apply button labels.
const qaTimingFixKinds = new Set(['overlap', 'speed', 'short']);
const qaApplyLabel = (p) => ({
  overlap: `החל קיצור חפיפה לכתובית #${p.index + 1}`,
  punctuation: `החל תיקון פיסוק בכתובית #${p.index + 1}`,
  width: `החל שבירת שורה בכתובית #${p.index + 1}`,
  speed: `הארך זמן תצוגה של כתובית #${p.index + 1}`,
  short: `הארך משך של כתובית #${p.index + 1}`,
  empty: `מחק את הכתובית הריקה #${p.index + 1}`
})[p.kind];
let qaState = null, lastQaUndo = null, qaEditorReturn = null;
const qaBody = () => $('qaModal').querySelector('.modal-body');
const qaAttrs = (value) => escapeHtml(String(value));
const qaTextBlock = (value) => `<span class="qa-text" dir="${cueDisplayDirection(value)}">${escapeHtml(value) || 'אין טקסט'}</span>`;

function rememberQaPosition(preferred = null) {
  if (!qaState || qaState.draft || $('qaModal').classList.contains('hidden')) return;
  const body = qaBody(), bounds = body.getBoundingClientRect();
  const row = preferred || [...$('qaIssueList').querySelectorAll('.qa-row')].find((el) => {
    const r = el.getBoundingClientRect();
    return r.bottom > bounds.top + 1 && r.top < bounds.bottom;
  });
  qaState.position = { scroll: body.scrollTop, cueId: row?.dataset.qaKey, start: Number(row?.dataset.qaStart), offset: row ? row.getBoundingClientRect().top - bounds.top : 0 };
}
function restoreQaPosition() {
  const body = qaBody(), pos = qaState?.position;
  if (!pos || pos.scroll === 0) { body.scrollTop = 0; return; }
  const rows = [...$('qaIssueList').querySelectorAll('.qa-row')];
  const anchor = rows.find((el) => el.dataset.qaKey === pos.cueId)
    || rows.find((el) => Number(el.dataset.qaStart) >= pos.start) || rows.at(-1);
  if (!pos.cueId || !anchor) { body.scrollTop = pos.scroll; return; }
  const offset = Math.max(pos.offset, anchor.dataset.qaKey === pos.cueId ? 8 - Math.min(anchor.offsetHeight, 52) : 0);
  body.scrollTop += anchor.getBoundingClientRect().top - body.getBoundingClientRect().top - offset;
}
const qaSuggestedActions = {
  overlap: ['times', 'בדוק זמנים ומעבר בין הכתוביות'], speed: ['times', 'פתח זמן תצוגה לעריכה'],
  short: ['times', 'בדוק וערוך את משך התצוגה'], long: ['times', 'בדוק וערוך את זמן הסיום'],
  width: ['text', 'ערוך את מעברי השורה'], lines: ['text', 'ערוך את חלוקת השורות'],
  punctuation: ['text', 'בדוק וערוך את הפיסוק'], untranslated: ['text', 'השווה למקור וערוך תרגום'],
  mixed: ['text', 'בדוק וערוך את המילים בלטינית'], glossary: ['text', 'השווה למקור ותקן את האיות'],
  empty: ['text', 'פתח את שדה הכתובית למילוי'],
  faithfulness: ['text', 'השווה למקור ותקן או הרץ בקרת איכות AI'], gender: ['text', 'תקן את צורת המגדר']
};
function qaManualAction(f, cueId = null) {
  const [target, label] = qaSuggestedActions[f.kind];
  const cue = cueId ? state.cues.find((c) => c.id === cueId) : null;
  const ai = cue && (f.kind === 'untranslated' || f.kind === 'empty') && looksUntranslatedEnglish(cue.original || cue.text)
    ? `<button type="button" class="btn btn-xs btn-primary" data-qa-ai="${qaAttrs(cueId)}">✨ תרגם את השורה עם AI</button>` : '';
  const note = ai ? 'אין תיקון אוטומטי מדויק. אפשר לתרגם את השורה בלחיצה דרך ספק ה־AI שהוגדר בהגדרות, או לערוך ידנית.' : 'מומלץ לבדוק ידנית. לא ייעשה שינוי אוטומטי.';
  return `<p class="small-note muted">${note}</p>${ai}<button type="button" class="btn btn-xs btn-glass" ${cueId ? `data-qa-edit="${qaAttrs(cueId)}" data-qa-field="${target}"` : `data-ove-qa-field="${target}"`}>${label}</button>`;
}
function focusQaEditorField(field) {
  if (!field) return;
  $('oveQa').open = true;
  const focus = field === 'times' ? $('oveQaEnd') : $('oveTextInput');
  if (field === 'times') $('oveQaTimes').open = true;
  focus.focus({ preventScroll: true });
  focus.scrollIntoView({ block: 'nearest' });
}

function qaReadingAdvice(f) {
  return f.kind === 'speed' ? ` לפי אורך הטקסט הנוכחי, יעד הקריאה דורש כ-${f.suggestedDuration} שניות. זה אומדן בלבד, לא הצעת תזמון אוטומטית.` : '';
}
function qaWidthComparison(p) {
  const count = (text) => text.split('\n').map(countSubtitleChars).join(' + ');
  return `<p class="small-note muted">מחליף רווח אחד במעבר שורה. כל המילים, סימני הפיסוק והזמנים נשארים ללא שינוי.</p>
    <div class="qa-compare">
      <div><strong>לפני · <bdi dir="ltr">${count(p.text)}</bdi> תווים</strong>${qaTextBlock(p.text)}</div>
      <div><strong>אחרי · <bdi dir="ltr">${count(p.proposed)}</bdi> תווים</strong>${qaTextBlock(p.proposed)}</div>
    </div>`;
}
function qaProposalComparison(p) {
  const timing = (end) => `<bdi class="qa-clock">${formatSrtTime(p.start)} → ${formatSrtTime(end)}</bdi>`;
  if (p.newEnd !== undefined) {
    const why = p.kind === 'overlap' ? `קיצור הסיום כדי לפנות מקום לכתובית #${p.withIndex + 1}`
      : p.kind === 'speed' ? 'הארכת הסיום עד ליעד הקריאה; ההתחלה והטקסט לא משתנים.' : 'הארכת הסיום עד למשך המינימלי; ההתחלה והטקסט לא משתנים.';
    return `<p class="small-note muted">${why}</p>${qaTextBlock(p.text)}
    <div class="qa-compare"><div><strong>לפני</strong>${timing(p.oldEnd)}</div>
    <div><strong>אחרי</strong>${timing(p.newEnd)}</div></div>`;
  }
  const change = (text) => qaTextBlock(text) + (p.kind === 'width' ? `<div class="qa-line-count small-note">${text.split('\n').length === 1 ? 'שורה אחת' : 'שתי שורות'}</div>` : '');
  return `<div class="qa-compare"><div><strong>לפני</strong>${change(p.text)}</div>
    <div><strong>אחרי</strong>${change(p.proposed)}</div></div>`;
}
function qaEmptyComparison(p) {
  return `<p class="small-note muted">שורה טכנית בלי טקסט שמור ובלי טקסט מקור, <bdi class="qa-clock">${formatSrtTime(p.start)} → ${formatSrtTime(p.oldEnd)}</bdi>. המחיקה אינה משנה אף כתובית אחרת, ואפשר לבטל אותה מיד מכפתור הביטול.</p>`;
}
// Local QA previews change only the current editor draft, never a neighbor in the background.
let oveQaDraft = null, oveQaUndo = [], oveQaTimer;
const qaTextFields = ['text', 'aiTranslation', 'aiPrevious', 'qaRestore'];
const qaTimeFields = ['start', 'end', 'qaRestore'];
const qaRestoreFields = ['text', 'aiTranslation', 'aiPrevious', 'end', 'qaRestore'];
// Per-cue record of what a QA fix changed: the values before and right after the fix.
// A group restores only while the cue still holds the values QA wrote, so later manual edits are never overwritten.
const qaRestoreGroups = { text: ['text', 'aiTranslation', 'aiPrevious'], time: ['end'] };
const qaGroupNames = { text: 'הטקסט', time: 'זמן הסיום' };
const qaNorm = (v) => JSON.stringify(v ?? null);
const qaGroupValues = (cue, group) => qaRestoreGroups[group].map((key) => structuredClone(cue[key] ?? null));
function recordQaRestore(cue, group, before, kind) {
  const after = qaGroupValues(cue, group);
  if (qaNorm(before) === qaNorm(after)) return;
  const marks = cue.qaRestore && typeof cue.qaRestore === 'object' ? cue.qaRestore : (cue.qaRestore = {});
  const old = marks[group];
  if (old && qaNorm(old.applied) === qaNorm(before)) { old.applied = after; old.kinds = [...new Set([...(old.kinds || []), kind])]; }
  else marks[group] = { before: structuredClone(before), applied: after, kinds: [kind] };
}
function qaRestoreStatus(cue) {
  const marks = cue.qaRestore || {}, ok = [], stale = [];
  for (const group of Object.keys(qaRestoreGroups)) {
    if (!marks[group]) continue;
    (qaNorm(qaGroupValues(cue, group)) === qaNorm(marks[group].applied) ? ok : stale).push(group);
  }
  return { ok, stale };
}
function restoreQaMarks(cue) {
  const { ok } = qaRestoreStatus(cue);
  for (const group of ok) qaRestoreGroups[group].forEach((key, i) => {
    const value = cue.qaRestore[group].before[i];
    if (value === null || value === undefined) delete cue[key]; else cue[key] = structuredClone(value);
  });
  delete cue.qaRestore;
  return ok;
}
// One combined entry per cue: punctuation, then line wrap of the fixed text, and a short overlap trim.
function qaCombinedEntries(proposals) {
  const map = new Map();
  const entry = (p) => map.get(p.cueId) || map.set(p.cueId, { cueId: p.cueId, index: p.index, start: p.start, text: p.text, oldEnd: p.oldEnd, sources: [], kinds: [], deferred: 0 }).get(p.cueId);
  for (const p of proposals) {
    if (p.kind === 'empty') continue; // Row-level deletion only; never part of a bulk preview.
    const e = entry(p);
    if (qaTimingFixKinds.has(p.kind)) {
      if (e.newEnd === undefined) { Object.assign(e, { newEnd: p.newEnd, ...(p.withIndex !== undefined ? { withIndex: p.withIndex } : {}) }); e.sources.push(p); e.kinds.push(p.kind); } else e.deferred++;
    } else if (p.kind === 'punctuation') { e.proposed = p.proposed; e.sources.push(p); e.kinds.push('punctuation'); }
  }
  for (const p of proposals) if (p.kind === 'width') {
    const e = entry(p), base = e.proposed ?? e.text, wrapped = qaLineWrap(base);
    if (wrapped !== base) { e.proposed = wrapped; e.sources.push(p); e.kinds.push('width'); } else e.deferred++;
  }
  const list = [...map.values()].filter((e) => e.sources.length).sort((a, b) => a.index - b.index);
  list.deferred = [...map.values()].reduce((n, e) => n + e.deferred, 0);
  return list;
}
function qaEntryComparison(e) {
  const timed = e.newEnd !== undefined, clock = (end) => `<bdi class="qa-clock">${formatSrtTime(e.start)} → ${formatSrtTime(end)}</bdi>`;
  const lines = e.proposed !== undefined && e.kinds.includes('width') ? `<div class="qa-line-count small-note">${e.proposed.split('\n').length === 1 ? 'שורה אחת' : 'שתי שורות'}</div>` : '';
  const timeWhy = e.kinds.includes('overlap') ? ` · קיצור הסיום כדי לפנות מקום לכתובית #${e.withIndex + 1}` : timed ? ' · הארכת זמן התצוגה' : '';
  return `<p class="small-note muted">${e.kinds.map((k) => qaSpecs[k][0]).join(' · ')}${timeWhy}</p>
    <div class="qa-compare"><div><strong>לפני</strong>${qaTextBlock(e.text)}${timed ? clock(e.oldEnd) : ''}</div>
    <div><strong>אחרי</strong>${qaTextBlock(e.proposed ?? e.text)}${lines}${timed ? clock(e.newEnd) : ''}</div></div>`;
}
const qaFieldSnapshot = (cue, fields) => structuredClone(fields.map((key) => cue[key]));
const qaSameFields = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function oveQaNotice(text = '', tone = 'success') {
  const note = $('oveQaNotice');
  note.textContent = text; note.hidden = !text; note.dataset.tone = tone;
}
function oveQaReport() {
  return analyzeSubtitlesQa(state.cues, getQaOptions());
}
function queueOveQa() {
  clearTimeout(oveQaTimer);
  oveQaTimer = setTimeout(() => renderOveQa(), 140);
}
function renderOveQa({ resetTimes = false, openForWidth = false } = {}) {
  clearTimeout(oveQaTimer);
  const cue = state.cues.find((c) => c.id === state.editingCueId);
  if (!cue) return;
  const { issues, proposals } = oveQaReport();
  const findings = (issues.find((issue) => issue.cueId === cue.id)?.findings || []).slice();
  // The report counts an overlap on the later cue only. In the editor, show it on both participants.
  for (const issue of issues) for (const f of issue.findings) {
    if (f.kind === 'overlap' && f.withId === cue.id) findings.push({ kind: 'overlap', withId: issue.cueId,
      withIndex: issue.index, label: `חפיפת זמן באותו אזור עם שורה #${issue.index + 1} (${f.seconds.toFixed(2)} שנ׳)` });
  }
  // Per-line QA must never say "אין הערות" on a wrong-gender second-person
  // form (Meir's שתגיע to a female addressee): run the same gender checks.
  const cueIdx = state.cues.indexOf(cue);
  for (const issue of qaCheckLine(qaLineArgs(cue, cueIdx)).filter((x) => x.severity === "error"))
    if (!findings.some((f) => f.label === issue.detail))
      findings.push({ kind: issue.category === "gender" ? 'gender' : 'faithfulness', label: issue.detail });
  if (cue.qaReview?.translatorTier >= 3 && cue.qaReview?.qaTier !== 1
      && cue.qaReview?.status !== "fixed")
    findings.push({ kind: 'faithfulness',
      label: `תורגם במודל חלש (${cue.qaReview.translator || "Cohere/Flash-Lite"}) וממתין לבדיקת משמעות במודל חזק; לא סומן כנבדק` });
  const owned = proposals.filter((p) => p.cueId === cue.id && p.kind !== 'empty');
  const width = owned.find((p) => p.kind === 'width');
  if (width && openForWidth) $('oveQa').open = true;
  const hasUndo = oveQaUndo.length && qaSameFields(qaFieldSnapshot(cue, oveQaUndo.at(-1).fields), oveQaUndo.at(-1).after);
  $('oveQaSummary').textContent = `בקרת איכות לכתובית · ${findings.length ? `${findings.length} ${findings.length === 1 ? 'הערה' : 'הערות'}` : 'אין הערות'}`;
  $('oveQaFindings').innerHTML = findings.map((f) => `<li><strong>${escapeHtml(f.label)}</strong><p>${qaKinds[f.kind][1]}${qaReadingAdvice(f)}</p>${f.manualReason ? `<p class="qa-manual-reason">למה אין הצעה: ${escapeHtml(f.manualReason)}</p>` : ''}${!owned.some((p) => p.kind === f.kind && (f.kind !== 'overlap' || p.peers?.includes(f.withId))) ? qaManualAction(f) : ''}${f.kind === 'overlap' ? `<button type="button" class="btn btn-xs btn-glass" data-ove-qa-related="${qaAttrs(f.withId)}">עבור לכתובית #${f.withIndex + 1} (העריכה כאן תישאר בטיוטה)</button>` : ''}</li>`).join('');
  $('oveQaManual').hidden = !findings.length || findings.every((f) => owned.some((p) => p.kind === f.kind));
  $('oveQaWidth').innerHTML = width ? `<div class="qa-fix-row qa-inline-fix"><strong>תיקון מוצע: שבירת שורה</strong>${qaWidthComparison(width)}
    <div class="btn-row"><button type="button" class="btn btn-xs btn-primary" id="btnOveQaApplyWidth">החל פיצול בטיוטה</button></div>
    <p class="small-note muted">השינוי יישמר רק כשתשמור את הכתובית. אפשר לבטל או להמשיך לערוך.</p></div>` : '';
  if (width) $('btnOveQaApplyWidth').onclick = () => applyOveQaProposal(width);
  const genderFix = qaAutoFixLine(qaLineArgs(cue, cueIdx));
  $('oveQaActions').innerHTML = owned.filter((p) => p.kind !== 'width').map((p) => `<button type="button" class="btn btn-xs btn-primary" data-ove-qa-kind="${p.kind}">תצוגה מקדימה: ${qaSpecs[p.kind][0]}</button>`).join('')
    + (genderFix.changed && genderFix.fixes.includes('gender')
      ? `<button type="button" class="btn btn-xs btn-primary" id="btnOveQaApplyGender">תקן מגדר: ${escapeHtml(genderFix.he)}</button>` : '');
  if ($('btnOveQaApplyGender')) $('btnOveQaApplyGender').onclick = () => {
    setManualCueText(cue, genderFix.he);
    renderOveQa();
    oveQaNotice('המגדר תוקן בטיוטה. השינוי יישמר כשתשמור את הכתובית.');
  };
  $('btnOveQaUndo').hidden = !hasUndo;
  const rs = qaRestoreStatus(cue);
  $('oveQaRestore').hidden = !rs.ok.length && !rs.stale.length;
  $('btnOveQaRestore').hidden = !rs.ok.length;
  $('btnOveQaRestore').textContent = `↩ החזר את ${rs.ok.map((g) => qaGroupNames[g]).join(' ו')} לפני תיקון ה-QA`;
  $('oveQaRestoreNote').textContent = (rs.ok.length ? 'בקרת האיכות שינתה את הכתובית הזו. ההחזרה משפיעה רק עליה ונשמרת כשתשמור. ' : '')
    + (rs.stale.length ? `${rs.stale.map((g) => qaGroupNames[g]).join(' ו')} נערך אחרי תיקון ה-QA, ולכן לא יוחזר ולא יידרס.` : '');
  if (resetTimes) {
    $('oveQaStart').value = formatSrtTime(cue.start);
    $('oveQaEnd').value = formatSrtTime(cue.end);
  }
  if (oveQaDraft && !owned.some((p) => qaFixSignature(p) === qaFixSignature(oveQaDraft))) {
    clearOveQaPreview();
    oveQaNotice('הכתובית השתנתה. אם עדיין יש הצעה מתאימה, פתח אותה מחדש.', 'info');
  }
}
function clearOveQaPreview() {
  oveQaDraft = null;
  $('oveQaPreview').hidden = true;
  $('oveQaPreview').replaceChildren();
}
function previewOveQa(kind) {
  const p = oveQaReport().proposals.find((item) => item.cueId === state.editingCueId && item.kind === kind);
  if (!p) { renderOveQa(); return; }
  oveQaNotice();
  oveQaDraft = p;
  const host = $('oveQaPreview');
  host.innerHTML = `<div class="qa-fix-row"><strong>${qaSpecs[kind][0]}</strong><p class="small-note muted">${qaSpecs[kind][1]} התיקון יישמר רק כשתשמור את הכתובית.</p>${qaProposalComparison(p)}
    <div class="btn-row"><button id="btnOveQaApply" type="button" class="btn btn-xs btn-primary">החל בטיוטה</button><button id="btnOveQaCancel" type="button" class="btn btn-xs btn-glass">סגור תצוגה בלי שינוי</button></div></div>`;
  host.hidden = false;
  $('btnOveQaApply').focus();
}
function applyOveQaProposal(proposal) {
  const cue = state.cues.find((c) => c.id === state.editingCueId);
  if (!cue || !oveQaReport().proposals.some((p) => qaFixSignature(p) === qaFixSignature(proposal))) {
    renderOveQa();
    return oveQaNotice('הכתובית השתנתה. בדוק שוב את ההצעה לפני ההחלה.', 'info');
  }
  if (proposal.newEnd !== undefined) changeOveQa(cue, qaTimeFields, () => { const b = qaGroupValues(cue, 'time'); cue.end = proposal.newEnd; recordQaRestore(cue, 'time', b, proposal.kind); });
  else changeOveQa(cue, qaTextFields, () => { const b = qaGroupValues(cue, 'text'); setManualCueText(cue, proposal.proposed); recordQaRestore(cue, 'text', b, proposal.kind); });
}
function changeOveQa(cue, fields, change) {
  if (state.aiAbortCtrl || state.singleAiController) return oveQaNotice('המתן לסיום התרגום או עצור אותו לפני החלת התיקון.', 'info');
  const before = qaFieldSnapshot(cue, fields);
  change();
  const after = qaFieldSnapshot(cue, fields);
  if (!qaSameFields(before, after)) oveQaUndo.push({ fields, before, after });
  clearOveQaPreview();
  syncOveQaCue(cue);
  oveQaNotice('השינוי הוחל בטיוטה. אפשר לבטל אותו או לשמור את הכתובית.');
  if (!$('btnOveQaUndo').hidden) $('btnOveQaUndo').focus({ preventScroll: true });
}
function syncOveQaCue(cue) {
  $('oveTextInput').value = cue.text || '';
  $('oveTimeRange').textContent = `${formatSrtTime(cue.start)} → ${formatSrtTime(cue.end)}`;
  updateOveCps(cue);
  syncOveHistoryButtons(cue);
  renderOveQa({ resetTimes: true });
  renderActiveSubtitleOnVideo();
}
function undoOveQa(cue) {
  if (state.aiAbortCtrl || state.singleAiController) return oveQaNotice('המתן לסיום התרגום או עצור אותו לפני הביטול.', 'info');
  const entry = oveQaUndo.at(-1);
  if (!entry || !qaSameFields(qaFieldSnapshot(cue, entry.fields), entry.after)) return;
  restoreQaFields(cue, entry);
  oveQaUndo.pop();
  clearOveQaPreview();
  syncOveQaCue(cue);
  oveQaNotice('התיקון האחרון בוטל בטיוטה.');
  $('oveQaSummary').focus({ preventScroll: true });
}
function readOveQaTime(input) {
  const raw = input.value.trim();
  if (!/^(?:\d+|\d+:[0-5]\d|\d+:[0-5]\d:[0-5]\d)(?:[.,]\d{1,3})?$/.test(raw)) return NaN;
  return parseTimeToSec(raw);
}

function restoreQaFields(cue, entry) {
  for (const [i, key] of entry.fields.entries()) {
    if (entry.before[i] === undefined) delete cue[key];
    else cue[key] = structuredClone(entry.before[i]);
  }
}
function withoutOveQaChanges(cue) {
  const copy = structuredClone(cue);
  for (const entry of [...oveQaUndo].reverse()) {
    if (!qaSameFields(qaFieldSnapshot(copy, entry.fields), entry.after)) break;
    restoreQaFields(copy, entry);
  }
  return copy;
}

function openQaModal() {
  const qa = getQaOptions();
  const report = analyzeSubtitlesQa(committedCues(), qa);
  setQaNotice();
  if (!qaState || qaState.revision !== subLoadRevision) qaState = { filter: 'all', expanded: new Set(), position: null, fixed: new Map() };
  Object.assign(qaState, { report, draft: null, revision: subLoadRevision });
  $('qaTarget').textContent = `בדיקה מקומית של קריאות, תזמון ותרגום שמור. יעדי הפרויקט: עד ${subtitleReadingLimit(qa.genre)} תווים לשנייה, ${QA_LINE_LIMIT} תווים לשורה ושתי שורות לכתובית. הערה אינה בהכרח טעות, ודוח נקי לא מאמת את התרגום.`;
  const stats = [
    [report.total, 'סה״כ כתוביות', 'כל הכתוביות ברצועה הראשית, כולל אלה שלא סומנו. כתובית אחת יכולה להכיל שתי שורות טקסט.'],
    [report.issueCount, 'כתוביות עם הערות', 'מספר הכתוביות עם הערה אחת או יותר. כל כתובית נספרת פעם אחת, גם אם סומנו בה כמה בעיות.'],
    [report.overlaps, 'כתוביות עם חפיפה', 'מספר הכתוביות שמתחילות לפני שכתובית קודמת באותו אזור הסתיימה. זו ספירת כתוביות, לא זוגות. שכבות ומיקומי ASS נפרדים שזוהו לא נספרים.'],
    [report.maxCps, 'שיא תווים לשנייה', 'המהירות הגבוהה ביותר שנמדדה, לא כמות הכתוביות החריגות. המהירות היא מספר התווים חלקי זמן התצוגה. רומאג׳י שזוהה ונשמר לא נכלל.'],
    [report.untranslated, 'חשד שלא תורגמו', 'מספר הכתוביות שנראות אנגליות בבדיקה המקומית. אפס אינו אומר שכל הטקסט תורגם נכון.'],
    [report.mixedLanguage, 'לטינית לצד עברית', 'מספר הכתוביות בעברית שבהן נמצאו אותיות לטיניות חשודות. קישורים וראשי תיבות נפוצים אינם בדרך כלל בעיה. הטקסט מתחת לכותרת ״מקור״ אינו התרגום ואינו נספר במדד זה.'],
    [report.glossaryMismatch, 'לבדיקה מול המילון', 'מספר הכתוביות שהאיות העברי הצפוי לא נמצא בהן. הבדיקה דורשת טקסט מקור וערך במילון הפרויקט. אפס יכול גם לומר שאחד מהם חסר.']
  ];
  $('qaStatsBar').innerHTML = stats.map(([value, title], i) => i === 3 && report.maxCpsCue && report.issues.some((iss) => iss.cueId === report.maxCpsCue && iss.findings.some((f) => f.kind === 'speed'))
    ? `<button type="button" id="btnQaPeak" class="qa-stat" title="הצג את הכתובית עם מהירות הקריאה הגבוהה ביותר"><strong>${value}</strong><span>${title} ↗</span></button>`
    : `<div class="qa-stat"><strong>${value}</strong><span>${title}</span></div>`).join('');
  $('btnQaPeak')?.addEventListener('click', () => {
    qaState.filter = 'speed';
    qaState.expanded.add(report.maxCpsCue);
    $('qaIssueFilter').value = 'speed'; renderQaResults();
    const target = $('qaIssueList').querySelector(`[data-qa-key="${CSS.escape(report.maxCpsCue)}"] summary`);
    target?.focus(); target?.scrollIntoView({ block: 'nearest' });
  });
  $('qaMetricHelp').innerHTML = stats.map(([, title, description]) => `<div><dt>${title}</dt><dd>${description}</dd></div>`).join('');
  const combined = qaCombinedEntries(report.proposals).length;
  $('btnQaFixAll').textContent = `תצוגה מקדימה של כל התיקונים הבטוחים · ${combined}`;
  $('btnQaFixAll').disabled = !combined;
  const buttons = [['overlap','btnQaFixOverlaps'], ['punctuation','btnQaFixPunct'], ['width','btnQaWrapLines']];
  for (const [kind, id] of buttons) {
    const count = report.proposals.filter((p) => p.kind === kind).length;
    $(id).textContent = `${qaSpecs[kind][0]} · ${count}`;
    $(id).disabled = !count;
  }
  $('qaOverlapNote').hidden = !report.manualOverlapPairs;
  $('qaOverlapNote').textContent = 'חפיפות שאינן מתאימות לקיצור בטוח נשארות לבדיקה ידנית, למשל חפיפה ארוכה או כתובית שתיעלם מהר מדי.';
  const correctedCounts = {};
  for (const row of qaFixedRows()) for (const kind of row.kinds) correctedCounts[kind] = (correctedCounts[kind] || 0) + 1;
  const issueCounts = {};
  for (const { findings } of report.issues) for (const kind of new Set(findings.map((f) => f.kind))) issueCounts[kind] = (issueCounts[kind] || 0) + 1;
  $('qaIssueFilter').replaceChildren(new Option(`כל ההערות (${report.issueCount})`, 'all'), ...Object.entries(qaKinds)
    .filter(([kind]) => issueCounts[kind] || correctedCounts[kind] || qaState.filter === kind)
    .map(([kind, [label]]) => new Option(`${label} (${issueCounts[kind] || 0}${correctedCounts[kind] ? ` · ${correctedCounts[kind]} תוקנו` : ''})`, kind)));
  $('qaIssueFilter').value = qaState.filter;
  renderQaResults();
  setQaPreviewMode(false);
  $('qaModal').classList.remove('hidden');
  restoreQaPosition();
}

function qaMatchingIssues() {
  return qaState.report.issues.filter((i) => qaState.filter === 'all' || i.findings.some((f) => f.kind === qaState.filter));
}
// Track a fix by row, finding kind and the exact applied value. Keep remaining
// warnings visible even when a narrower filter is showing the repaired finding.
function recordQaFixed(entries) {
  if (!qaState) return;
  const fixed = qaState.fixed || (qaState.fixed = new Map());
  for (const e of entries) {
    const targets = new Set([...(e.proposed !== undefined || e.newEnd !== undefined ? [e.cueId] : []), ...(e.peers || [])]);
    for (const id of targets) {
      const row = fixed.get(id) || new Map();
      for (const kind of e.kinds) {
        const timing = qaTimingFixKinds.has(kind);
        if (!(kind === 'overlap' ? e.peers?.includes(id) : id === e.cueId && (timing ? e.newEnd !== undefined : e.proposed !== undefined))) continue;
        if (!timing) for (const mark of row.values()) {
          if (mark.text !== undefined) mark.text = e.proposed;
        }
        row.set(kind, { cueId: e.cueId, ...(timing ? { end: e.newEnd } : { text: e.proposed }) });
      }
      fixed.set(id, row);
    }
  }
}
function qaFixedRows() {
  const fixed = qaState?.fixed;
  if (!fixed?.size) return [];
  const flagged = new Map(qaState.report.issues.map((issue) => [issue.cueId, new Set(issue.findings.map((f) => f.kind))]));
  const byId = new Map(state.cues.map((cue) => [cue.id, cue]));
  const rows = [];
  for (const [id, marks] of fixed) {
    const cue = byId.get(id);
    if (!cue) { fixed.delete(id); continue; }
    const resolved = [];
    for (const [kind, check] of marks) {
      const target = byId.get(check.cueId);
      if (!target || check.text !== undefined && target.text !== check.text || check.end !== undefined && Math.abs(target.end - check.end) >= 1e-9) {
        marks.delete(kind);
      } else if (!flagged.get(id)?.has(kind)) resolved.push([kind, check]);
    }
    if (!marks.size) fixed.delete(id);
    if (resolved.length) rows.push({ cue, cueId: id, kinds: resolved.map(([kind]) => kind), targetId: resolved.at(-1)[1].cueId });
  }
  return rows;
}
function qaFixedRowHtml(row, liveIndex, remaining) {
  const cue = row.cue, index = liveIndex.get(row.cueId) ?? 0;
  const kindNames = row.kinds.map((kind) => qaSpecs[kind][0]).join(' · ');
  return `<details class="qa-row qa-row-fixed" data-qa-key="${qaAttrs(row.cueId)}" data-qa-start="${cue.start}"${qaState.expanded.has(row.cueId) ? ' open' : ''}>
    <summary><span class="qa-copy"><strong>#${index + 1} <bdi>${formatSrtTime(cue.start)}</bdi></strong>
      ${qaTextBlock(cue.text.length <= 180 ? cue.text : `${cue.text.slice(0, 180)}…`)}</span>
      <span class="qa-chips"><span class="badge badge-ok">${remaining ? 'תוקן בסינון זה' : 'תוקן'}</span>${remaining ? '<span class="badge badge-warn">נשארו הערות</span>' : ''}</span>
    </summary>
    <div class="qa-detail">
      <p class="qa-time small-note">זמן תצוגה: <bdi dir="ltr">${formatSrtTime(cue.start)} → ${formatSrtTime(cue.end)}</bdi> · <bdi>${(cue.end - cue.start).toFixed(2)}</bdi> שניות</p>
      <div class="qa-full-text"><div><b>הכתובית אחרי התיקון</b>${qaTextBlock(cue.text)}</div>${cue.original ? `<div><b>מקור להשוואה</b><span class="qa-text" dir="auto">${escapeHtml(cue.original)}</span></div>` : ''}</div>
      ${remaining ? `<p class="small-note muted">הערות נוספות: ${[...new Set(remaining.findings.map((f) => qaKinds[f.kind][0]))].join(' · ')}. הצג את כל ההערות כדי לבדוק אותן.</p>` : ''}
      <p class="qa-fixed-note"><strong>תוקן בדוח הזה: ${kindNames}.</strong> השורה נשארת כאן לצפייה. היא נעלמת אם התיקון מבוטל, וחוזרת להופיע כהערה אם הבעיה חוזרת.</p>
      <div class="btn-row">
        <button type="button" class="btn btn-xs btn-primary" data-qa-fixed-jump="${qaAttrs(row.targetId)}">פתח את התיקון בנגן</button>
      </div>
    </div>
  </details>`;
}

function renderQaResults() {
  const hits = qaMatchingIssues();
  const corrected = new Map(qaFixedRows().map((row) => [row.cueId, row]));
  const remaining = new Map(qaState.report.issues.map((issue) => [issue.cueId, issue]));
  const proposals = new Map();
  for (const p of qaState.report.proposals) {
    for (const id of p.kind === 'overlap' ? [p.cueId, ...p.peers] : [p.cueId]) {
      const entries = proposals.get(id) || [];
      entries.push(p); proposals.set(id, entries);
    }
  }
  const issueRowHtml = (iss) => {
    const fixed = corrected.get(iss.cueId);
    const sid = qaAttrs(iss.cueId), relevant = proposals.get(iss.cueId) || [];
    const own = relevant.filter((p) => p.cueId === iss.cueId);
    const needsTiming = relevant.some((p) => p.kind === 'overlap') || iss.findings.some((f) => ['overlap','speed','short','long'].includes(f.kind));
    return `<details class="qa-row" data-qa-key="${sid}" data-qa-start="${iss.start}"${qaState.expanded.has(iss.cueId) ? ' open' : ''}>
      <summary><span class="qa-copy"><strong>#${iss.index + 1} <bdi>${formatSrtTime(iss.start)}</bdi></strong>
        ${qaTextBlock(iss.text.length <= 180 ? iss.text : `${iss.text.slice(0,180)}…`)}</span>
        <span class="qa-chips">${fixed ? `<span class="badge badge-ok">תוקן חלקית: ${fixed.kinds.map((k) => qaSpecs[k][0]).join(' · ')}</span>` : ''}${[...new Set(iss.findings.map((f) => f.kind))].map((kind) => `<span class="badge badge-warn">${qaKinds[kind][0]}</span>`).join('')}</span>
      </summary>
      <div class="qa-detail">
        <p class="qa-time small-note">זמן תצוגה: <bdi dir="ltr">${formatSrtTime(iss.start)} → ${formatSrtTime(iss.end)}</bdi> · <bdi>${iss.duration.toFixed(2)}</bdi> שניות</p>
        <div class="qa-full-text"><div><b>כתובית שמורה</b>${qaTextBlock(iss.text)}</div>${iss.original ? `<div><b>מקור להשוואה</b><span class="qa-text" dir="auto">${escapeHtml(iss.original)}</span></div>` : ''}</div>
        <ul class="qa-findings">${iss.findings.map((f) => {
          const extra = qaReadingAdvice(f);
          const related = f.kind === 'overlap' ? ` <button type="button" class="btn btn-xs btn-glass" data-qa-time="${qaAttrs(f.withId)}">פתח זמנים של #${f.withIndex + 1}</button>` : '';
          return `<li><strong>${escapeHtml(f.label)}</strong><p>${qaKinds[f.kind][1]}${extra}</p>${f.manualReason ? `<p class="qa-manual-reason">למה אין הצעה: ${escapeHtml(f.manualReason)}</p>` : ''}${!relevant.some((p) => p.kind === f.kind && (f.kind !== 'overlap' || p.cueId === f.withId)) ? qaManualAction(f, iss.cueId) : ''}${related}</li>`;
        }).join('')}</ul>
        ${own.map((p) => `<div class="qa-fix-row qa-inline-fix"><strong>תיקון מומלץ: ${qaSpecs[p.kind][0]}</strong>${p.kind === 'width' ? qaWidthComparison(p) : p.kind === 'empty' ? qaEmptyComparison(p) : qaProposalComparison(p)}
          <div class="btn-row"><button type="button" class="btn btn-xs btn-primary" data-qa-apply-kind="${p.kind}" data-qa-apply-cue="${sid}">${qaApplyLabel(p)}</button></div></div>`).join('')}
        <div class="btn-row">
          ${relevant.filter((p) => p.cueId !== iss.cueId).map((p) => `<button type="button" class="btn btn-xs btn-primary" data-qa-proposal="${p.kind}" data-qa-proposal-index="${p.index}">תצוגה מקדימה: ${qaSpecs[p.kind][0]}${p.kind === 'overlap' ? ` של #${p.index + 1}` : ''}</button>`).join('')}
          <button type="button" class="btn btn-xs btn-glass" data-qa-jump="${sid}">פתח בעורך על הווידאו</button>
          ${needsTiming ? `<button type="button" class="btn btn-xs btn-glass" data-qa-time="${sid}">פתח זמנים של #${iss.index + 1}</button>` : ''}
        </div>
      </div>
    </details>`;
  };
  const sortedLive = state.cues.slice().sort((a, b) => a.start - b.start);
  const liveIndex = new Map(sortedLive.map((cue, i) => [cue.id, i]));
  const shownIssues = new Set(hits.map((row) => row.cueId));
  const fixedRows = [...corrected.values()].filter((row) => !shownIssues.has(row.cueId) && (qaState.filter === 'all' || row.kinds.includes(qaState.filter)));
  $('qaResultsLimit').textContent = (hits.length || fixedRows.length)
    ? `מוצגות ${hits.length + fixedRows.length} כתוביות בסינון${fixedRows.length ? `, מהן ${fixedRows.length} שתוקנו` : ''} · גלול להמשך`
    : 'אין כתוביות בסינון הזה.';
  const mergedRows = [
    ...hits.map((iss) => ({ start: iss.start, index: iss.index, html: issueRowHtml(iss) })),
    ...fixedRows.map((row) => ({ start: row.cue.start, index: liveIndex.get(row.cueId) ?? 0, html: qaFixedRowHtml(row, liveIndex, remaining.get(row.cueId)) }))
  ].sort((a, b) => a.start - b.start || a.index - b.index);
  $('qaIssueList').innerHTML = mergedRows.length ? mergedRows.map((row) => row.html).join('') : `<div class="info-callout">${qaState.report.issueCount ? 'אין הערות בסוג שנבחר.' : 'לא נמצאו הערות בבדיקות המקומיות. עדיין כדאי לצפות ולבדוק משמעות, מגדר וסגנון מול המקור.'}</div>`;
  $('qaIssueList').querySelectorAll('details').forEach((el) => el.addEventListener('toggle', () => {
    if (!el.isConnected) return;
    if (el.open) qaState.expanded.add(el.dataset.qaKey); else qaState.expanded.delete(el.dataset.qaKey);
  }));
  $('qaIssueList').onclick = (event) => {
    const btn = event.target.closest('button');
    if (!btn) return;
    if (btn.dataset.qaApplyKind) {
      const proposal = qaState.report.proposals.find((p) => p.kind === btn.dataset.qaApplyKind && p.cueId === btn.dataset.qaApplyCue);
      if (!proposal) return;
      const row = btn.closest(".qa-row");
      qaState.expanded.add(row.dataset.qaKey);
      rememberQaPosition(row);
      applyQaChosen([proposal]);
    } else if (btn.dataset.qaAi) {
      const id = btn.dataset.qaAi;
      if (state.editingCueId === id || state.editorDrafts.has(id)) return setQaNotice('שמור או בטל את הטיוטה של הכתובית לפני תרגום.', 'info');
      translateSingleCueById(btn.dataset.qaAi, btn).then(() => {
        if (!$("qaModal").classList.contains("hidden") && !qaState?.draft) openQaModal();
      });
    } else if (btn.dataset.qaProposal) showQaPreview(btn.dataset.qaProposal, Number(btn.dataset.qaProposalIndex), btn);
    else if (btn.dataset.qaEdit) jumpFromQa(btn.dataset.qaEdit, false, btn.dataset.qaField);
    else if (btn.dataset.qaJump) jumpFromQa(btn.dataset.qaJump, false);
    else if (btn.dataset.qaTime) jumpFromQa(btn.dataset.qaTime, true);
    else if (btn.dataset.qaFixedJump) jumpFromQa(btn.dataset.qaFixedJump, true);
  };
}

function jumpFromQa(cueId, timing, field) {
  const cue = state.cues.find((c) => c.id === cueId);
  if (!cue) return;
  if (state.editingCueId) closeOnVideoEditor(false, true, true);
  rememberQaPosition();
  $('qaModal').classList.add('hidden');
  $('videoPlayer').currentTime = cue.start + Math.min(0.02, (cue.end - cue.start) / 2);
  if (!timing) {
    qaEditorReturn = cueId;
    openOnVideoEditor(cueId);
    focusQaEditorField(field);
    return;
  }
  $('videoPlayer').pause();
  $('drawerSearchInput').value = '';
  $('drawerFilterSel').value = 'all';
  setDrawerOpen(true);
  const time = $('drawerCueList').querySelector(`[data-time-end="${CSS.escape(cueId)}"]`);
  time?.closest('.cue-card')?.scrollIntoView({ block: 'center' });
  time?.focus({ preventScroll: true });
}

function syncQaUndo() {
  $('btnQaUndoFix').hidden = Boolean(qaState?.draft) || !lastQaUndo || state.undoStack.at(-1) !== lastQaUndo;
}
function setQaPreviewMode(on) {
  $('qaReport').hidden = on;
  for (const id of ['qaFixPreview','btnQaApplyFixes','btnQaCancelFixes']) $(id).hidden = !on;
  if (!on) $('btnQaToggleAll').hidden = true;
  $('btnQaBackToExport').hidden = on || $('qaModal').dataset.fromExport !== 'yes';
  syncQaUndo();
}
function setQaNotice(text = '', tone = 'success') {
  const host = $('qaNotice');
  host.dataset.tone = tone;
  host.textContent = text;
  host.hidden = !text;
}
function showQaPreview(kind, index, source) {
  setQaNotice();
  const all = kind === 'all';
  const proposals = all ? qaCombinedEntries(qaState.report.proposals) : qaState.report.proposals.filter((p) => p.kind === kind && (index === null || p.index === index));
  if (!proposals.length) return;
  rememberQaPosition();
  qaState.draft = { kind, index, proposals, choices: new Set(all ? proposals.map((_, i) => i) : index === null ? [] : [0]), source };
  $('qaFixTitle').textContent = all ? 'תצוגה מקדימה: כל התיקונים הבטוחים' : `תצוגה מקדימה: ${qaSpecs[kind][0]}`;
  $('qaFixPreservedNote').textContent = (all ? 'פיסוק, שבירת שורה ותיקוני זמנים בטוחים יחד, בלי שינוי במילים. מחיקת שורות ריקות מוצעת רק בדוח עצמו. כל כתובית מופיעה פעם אחת. הכול מסומן כברירת מחדל; אפשר להוריד סימון מכתוביות בודדות. אחרי ההחלה אפשר להחזיר כל כתובית לבד: לחץ עליה בנגן ופתח ״בקרת איכות לכתובית״.' : qaSpecs[kind][1]) + ' שום דבר לא ישתנה לפני הלחיצה על ״החל״.';
  setQaPreviewMode(true);
  renderQaPreview();
  $('qaFixTitle').focus(); qaBody().scrollTop = 0;
}
function renderQaPreview() {
  const { proposals, choices, kind } = qaState.draft;
  const all = kind === 'all';
  $('qaPreviewCount').textContent = all ? `${proposals.length} כתוביות ברשימה אחת.${proposals.deferred ? ` עוד ${proposals.deferred} הצעות יופיעו אחרי ההחלה אם עדיין יהיו נחוצות.` : ''}` : `${proposals.length} הצעות ברשימה אחת. סמן את ההצעות שבדקת.`;
  $('btnQaToggleAll').hidden = !all;
  $('btnQaToggleAll').textContent = choices.size === proposals.length ? 'נקה את כל הסימונים' : 'סמן הכול';
  $('qaFixList').innerHTML = proposals.map((p, pos) => {
    return `<div class="qa-fix-row">
      <label class="qa-choice"><input type="checkbox" data-qa-choice="${pos}"${choices.has(pos) ? ' checked' : ''}> <strong>החל תיקון לכתובית #${p.index + 1}</strong></label>
      ${all ? qaEntryComparison(p) : qaProposalComparison(p)}
    </div>`;
  }).join('');
  $('qaFixList').onchange = (event) => {
    const box = event.target.closest('[data-qa-choice]');
    if (!box) return;
    const index = Number(box.dataset.qaChoice);
    if (box.checked) choices.add(index); else choices.delete(index);
    syncQaApplyButton();
    $('btnQaToggleAll').textContent = choices.size === proposals.length ? 'נקה את כל הסימונים' : 'סמן הכול';
  };
  syncQaApplyButton();
}
function syncQaApplyButton() {
  const count = qaState.draft.choices.size;
  if (qaState.draft.kind === 'all') {
    $('btnQaApplyFixes').textContent = count === 0 ? 'החל את כל התיקונים' : count === qaState.draft.proposals.length ? `החל את כל ${count} התיקונים` : `החל ${count} תיקונים נבחרים`;
    $('btnQaApplyFixes').disabled = !count;
    return;
  }
  $('btnQaApplyFixes').textContent = count === 0 ? 'החל תיקונים נבחרים' : count === 1 ? 'החל תיקון אחד' : `החל ${count} תיקונים נבחרים`;
  $('btnQaApplyFixes').disabled = !count;
}
function cancelQaPreview() {
  const draft = qaState?.draft;
  if (!draft) return;
  qaState.draft = null;
  setQaPreviewMode(false);
  restoreQaPosition();
  draft.source?.focus({ preventScroll: true });
}

function qaFixSignature(p) {
  return JSON.stringify([p.kind, p.cueId, p.index, p.text, p.start, p.oldEnd, p.newEnd, p.proposed, p.peers]);
}
function applyQaPreview() {
  const draft = qaState?.draft;
  if (!draft?.choices.size) return;
  if (state.aiAbortCtrl || state.singleAiController) return setQaNotice('המתן לסיום התרגום או עצור אותו לפני החלת התיקון.', 'info');
  const chosen = [...draft.choices].map((i) => draft.proposals[i]);
  if (draft.kind === 'all') return applyQaAll(chosen, draft.proposals.deferred);
  applyQaChosen(chosen);
}
function applyQaChosen(chosen) {
  if (state.aiAbortCtrl || state.singleAiController) return setQaNotice('המתן לסיום התרגום או עצור אותו לפני החלת התיקון.', 'info');
  // Recompute against committed cues. If anything selected changed, require a fresh preview, not a partial apply.
  const now = new Set(analyzeSubtitlesQa(committedCues(), getQaOptions()).proposals.map(qaFixSignature));
  if (chosen.some((p) => !now.has(qaFixSignature(p)) || state.editingCueId === p.cueId || state.editorDrafts.has(p.cueId))) {
    openQaModal();
    $('qaModal').querySelector('[data-close-modal]').focus({ preventScroll: true });
    return setQaNotice('אחת הכתוביות השתנתה או שיש לה טיוטה פתוחה. שמור או בטל את הטיוטה ואז פתח תצוגה מקדימה מחדש.', 'info');
  }
  const byId = new Map(state.cues.map((cue) => [cue.id, cue]));
  pushUndo();
  lastQaUndo = state.undoStack.at(-1);
  for (const p of chosen) {
    const cue = byId.get(p.cueId);
    if (p.kind === 'empty') {
      const at = state.cues.indexOf(cue);
      if (at !== -1) state.cues.splice(at, 1);
    }
    else if (p.newEnd !== undefined) { const b = qaGroupValues(cue, 'time'); cue.end = p.newEnd; recordQaRestore(cue, 'time', b, p.kind); }
    else { const b = qaGroupValues(cue, 'text'); setManualCueText(cue, p.proposed); recordQaRestore(cue, 'text', b, p.kind); }
  }
  recordQaFixed(chosen.filter((p) => p.kind !== 'empty').map((p) => ({ cueId: p.cueId, kinds: [p.kind],
    proposed: p.newEnd !== undefined ? undefined : p.proposed,
    newEnd: p.newEnd, peers: p.peers })));
  persistAutosave(true); refreshAllViews(); openQaModal();
  $('btnQaUndoFix').focus({ preventScroll: true });
  setQaNotice(chosen.length === 1 ? 'התיקון הוחל. אפשר לבטל אותו מכפתור הביטול בדוח.' : `הוחלו ${chosen.length} תיקונים. אפשר לבטל אותם מכפתור הביטול בדוח.`);
  restoreQaPosition();
}

function applyQaAll(chosen, deferred = 0) {
  const now = new Set(analyzeSubtitlesQa(committedCues(), getQaOptions()).proposals.map(qaFixSignature));
  const ready = [], skipped = [];
  for (const e of chosen) (e.sources.every((p) => now.has(qaFixSignature(p))) && state.editingCueId !== e.cueId && !state.editorDrafts.has(e.cueId) ? ready : skipped).push(e);
  if (!ready.length) {
    openQaModal();
    $('qaModal').querySelector('[data-close-modal]').focus({ preventScroll: true });
    return setQaNotice('הכתוביות שנבחרו השתנו או שיש להן טיוטה פתוחה. שמור או בטל את הטיוטה ופתח תצוגה מקדימה מחדש.', 'info');
  }
  const byId = new Map(state.cues.map((cue) => [cue.id, cue]));
  pushUndo();
  lastQaUndo = state.undoStack.at(-1);
  for (const e of ready) {
    const cue = byId.get(e.cueId);
    if (e.proposed !== undefined) { const b = qaGroupValues(cue, 'text'); setManualCueText(cue, e.proposed); recordQaRestore(cue, 'text', b, e.kinds.filter((k) => !qaTimingFixKinds.has(k)).join('+')); }
    if (e.newEnd !== undefined) { const b = qaGroupValues(cue, 'time'); cue.end = e.newEnd; recordQaRestore(cue, 'time', b, e.kinds.filter((k) => qaTimingFixKinds.has(k)).join('+') || 'overlap'); }
  }
  recordQaFixed(ready.map((e) => ({ cueId: e.cueId, kinds: e.kinds, proposed: e.proposed, newEnd: e.newEnd,
    peers: e.sources.filter((p) => p.kind === 'overlap').flatMap((p) => p.peers || []) })));
  persistAutosave(true); refreshAllViews(); openQaModal();
  $('btnQaUndoFix').focus({ preventScroll: true });
  setQaNotice(`הוחלו תיקונים ב-${ready.length} כתוביות.${skipped.length ? ` ${skipped.length} כתוביות דולגו כי השתנו או שיש להן טיוטה פתוחה.` : ''} ביטול כללי: כפתור הביטול בדוח. להחזרת כתובית אחת: לחץ עליה בנגן ופתח ״בקרת איכות לכתובית״.`);
  restoreQaPosition();
}

function renderExportModalState() {
  // רצועות קיימות שזוהו ב-MKV
  const tracksBox = $("mkvTracksContainer");
  const audios = state.videoTracks.filter((t) => t.type === 2);
  const subs = state.videoTracks.filter((t) => t.type === 17);

  if (state.videoTracks.length) {
    tracksBox.innerHTML = state.videoTracks.map((t) => {
      const icon = t.type === 1 ? "🎞️" : t.type === 2 ? "🔊" : "💬";
      return `<span class="track-pill">${icon} #${Number(t.number) || 0} ${escapeHtml(t.lang.toUpperCase())} ${t.name ? `(${escapeHtml(t.name)})` : ""} ${t.isDefault ? "★" : ""}</span>`;
    }).join("");
  } else {
    tracksBox.innerHTML = `<span class="muted small-note">${state.videoFile ? "קובץ וידאו טעון — כל רצועות השמע והווידאו המקוריות יישמרו במלואן." : "טען קובץ וידאו כדי לייצא קובץ MKV עם כתוביות צמודות."}</span>`;
  }

  // תפריט בחירת שפת כתובית ברירת מחדל
  const subSel = $("mkvDefaultSubSel");
  const subOpts = [`<option value="new_he">🇮🇱 עברית (הכתובית הערוכה החדשה — ברירת מחדל)</option>`];
  if ($("mkvIncludeOrigEn").checked && state.cues.some((c) => c.original)) {
    subOpts.push(`<option value="orig_en">🇬🇧 English (רצועת המקור)</option>`);
  }
  state.extraSubTracks.forEach((tr) => {
    subOpts.push(`<option value="${escapeHtml(tr.id)}">🌍 ${escapeHtml(tr.lang.toUpperCase())} — ${escapeHtml(tr.title)}</option>`);
  });
  subs.forEach((s, i) => {
    subOpts.push(`<option value="existing_sub_${i}">📦 קיימת בווידאו: ${escapeHtml(s.lang.toUpperCase())} ${escapeHtml(s.name)}</option>`);
  });
  const previousSub = subSel.value;
  subSel.innerHTML = subOpts.join("");
  if ([...subSel.options].some((option) => option.value === previousSub)) subSel.value = previousSub;

  // תפריט בחירת שפת שמע ברירת מחדל
  const audioSel = $("mkvDefaultAudioSel");
  const audioOpts = [`<option value="keep">שמור שפת שמע ברירת מחדל מקורית</option>`];
  audios.forEach((a, i) => {
    audioOpts.push(`<option value="existing_audio_${i}">🔊 רצועה ${i + 1}: ${escapeHtml(a.lang.toUpperCase())} ${a.name ? `— ${escapeHtml(a.name)}` : ""}</option>`);
  });
  const previousAudio = audioSel.value;
  audioSel.innerHTML = audioOpts.join("");
  const japanese = japaneseAudioIndex(audios);
  audioSel.value = [...audioSel.options].some((option) => option.value === previousAudio) && audioSel.dataset.changed === "yes"
    ? previousAudio : japanese >= 0 ? `existing_audio_${japanese}` : "keep";

  // רשימת כתוביות נוספות שצורפו
  $("extraTracksList").innerHTML = state.extraSubTracks.map((tr) => `
    <div class="extra-track-row">
      <span>💬 <strong>${escapeHtml(tr.lang.toUpperCase())}</strong> — ${escapeHtml(tr.name)}</span>
      <button type="button" class="btn btn-xs btn-danger" data-rm-extra="${escapeHtml(tr.id)}">✕</button>
    </div>
  `).join("");
  $("extraTracksList").querySelectorAll("[data-rm-extra]").forEach((b) => {
    b.onclick = () => {
      state.extraSubTracks = state.extraSubTracks.filter((x) => x.id !== b.dataset.rmExtra);
      persistAutosave(true);
      renderExportModalState();
    };
  });

  // הודעת התאמה חכמה לגודל הווידאו
  const notice = $("mkvSizeNotice");
  const isLarge = Boolean(state.videoFile && state.videoFile.size > BROWSER_MUX_SAFE_LIMIT_BYTES);
  notice.className = `info-callout ${isLarge ? "is-large" : ""}`;
  if (!state.videoFile) {
    notice.textContent = "💡 ניתן להוריד כבר עכשיו את קבצי הכתוביות (.ASS / .SRT / .VTT), או לטעון וידאו לאיחוד MKV.";
  } else if (isLarge) {
    const gb = (state.videoFile.size / (1024 ** 3)).toFixed(2);
    notice.textContent = `🚀 זוהה וידאו גדול (${gb} GB)! בגלל מגבלת זיכרון של דפדפנים (~1.5GB), לחץ על "איחוד מקומי עם FFmpeg" — תקבל את קבצי הכתוביות + סקריפט מוכן ללחיצה כפולה שמאחד את הקובץ המלא בלי לקודד מחדש את התמונה או השמע. משך האיחוד תלוי במכשיר ובגודל הקובץ.`;
  } else {
    notice.textContent = `⚡ הווידאו מתאים לאיחוד ישיר בדפדפן (${(state.videoFile.size / (1024 ** 2)).toFixed(1)} MB) — או באמצעות איחוד אקספרס על המחשב.`;
  }
  $("btnMuxBrowserMkv").disabled = !state.videoFile || isLarge;
}

function getMainSubExportPayload(ext) {
  const rtl = $("expFixRtlMarks")?.checked !== false;
  if (ext === "ass") {
    const options = { fixRtlMarks: rtl, typography: selectedAssTypography(), cleanRomaji: $("expCleanRomaji").checked, legacyRtl: $("expAssLegacyRtl").checked, requestedTypography:true };
    return state.assDoc ? exportAssDocument(state.assDoc, state.cues, state.globalStyle, options) : exportToAss(state.cues, state.globalStyle, options);
  }
  if (ext === "vtt") return exportToVtt(state.cues, { fixRtlMarks: rtl });
  return exportToSrt(state.cues, { fixRtlMarks: rtl });
}

// =========================================================================
// 🔌 חיבור כל האירועים וקיצורי המקלדת
// =========================================================================
function bindEvents() {
  const video = $("videoPlayer");
  assPreview = createAssPreview(video, (ready, error) => {
    assReady = ready;
    if (error) showToast("תצוגת ASS המלאה לא נטענה. מוצגות כתוביות בסיסיות במקום.", "error");
    renderActiveSubtitleOnVideo(true);
  });
  mediaControls = bindMediaControls({ onTracks: updateVideoTrackSummary, onPreference: () => { savePlaybackPosition(); persistAutosave(true); }, onSubtitle: async (file, fonts, alive, auto) => {
    if (state.aiAbortCtrl || state.singleAiController || state.editingCueId || state.editorDrafts.size) {
      throw new Error("שמור או בטל טיוטות והמתן לסיום התרגום לפני החלפת רצועה.");
    }
    if (!alive() || (auto && state.cues.length)) return false;
    return loadSubtitleFile(file, fonts, () => alive() && (!auto || !state.cues.length) &&
      !state.aiAbortCtrl && !state.singleAiController && !state.editingCueId && !state.editorDrafts.size);
  }, shouldAutoImport: () => !state.cues.length });
  if (typeof ResizeObserver !== "undefined") new ResizeObserver(positionSubtitleOverlay).observe(video);
  window.addEventListener("resize", positionSubtitleOverlay);

 // טעינת קבצים (כפתורים עם FileSystemHandle קבוע + גרירה לכל מקום בדף)
  $("btnLoadVideo").onclick = pickVideoFileWithHandle;
  $("btnHeroVideo").onclick = pickVideoFileWithHandle;

  $("btnReconnectVideo").onclick = async () => {
    if (!state.videoHandle) return pickVideoFileWithHandle();
    try {
      const perm = await state.videoHandle.requestPermission({ mode: "read" });
      if (perm === "granted") {
        const f = await state.videoHandle.getFile();
        if (state.lastVideoMeta && !sameVideo(state.lastVideoMeta, f)) throw new Error("file changed");
        await loadVideoFile(f, state.videoHandle, true);
        setVideoMemoryStatus("הקובץ חובר מחדש. לחץ נגן להמשך.");
      } else {
        showToast("⚠️ יש לאשר גישת קריאה לקובץ כדי להמשיך", "error");
      }
    } catch {
      showToast("⚠️ הקובץ הוזז או נמחק מהדיסק — בחר אותו מחדש", "error");
      pickVideoFileWithHandle();
    }
  };
  $("btnForgetVideoHandle").onclick = forgetVideoSource;
  $("btnLoadSubs").onclick = () => $("fileInputSubs").click();
  $("btnHeroSubs").onclick = () => $("fileInputSubs").click();
  $("btnCreateBlankSub").onclick = () => {
    $("emptyDropZone").classList.add("hidden");
    $("subtitleOverlayLayer").classList.remove("hidden");
    addCueAtCurrentTime(true);
  };

  $("fileInputVideo").onchange = (e) => { if (e.target.files?.[0]) loadVideoFile(e.target.files[0]); e.target.value = ""; };
  $("fileInputSubs").onchange = (e) => { if (e.target.files?.[0]) loadSubtitleFile(e.target.files[0]); e.target.value = ""; };
  $("btnAddExtraSubTrack").onclick = () => $("fileInputExtraSub").click();
 $("fileInputExtraSub").onchange = async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    const content = await readSubtitleFileSmart(f);
    e.target.value = "";
    $("utilModalTitle").textContent = "🌍 שפת רצועת הכתוביות הנוספת";
    $("utilModalBody").innerHTML = `
      <div class="form-group">
        <label for="utilExtraLang">קוד שפה (3 אותיות ISO-639-2: eng / heb / jpn / rus / ara / spa)</label>
        <input type="text" id="utilExtraLang" class="input-glass" dir="ltr" value="eng" maxlength="5" />
      </div>
      <div class="form-group">
        <label for="utilExtraTitle">שם הרצועה בנגן</label>
        <input type="text" id="utilExtraTitle" class="input-glass" value="${escapeHtml(f.name.replace(/\.[^.]+$/, ""))}" />
      </div>
    `;
    $("btnUtilApply").onclick = () => {
      const lang = ($("utilExtraLang").value || "und").trim().toLowerCase();
      const title = ($("utilExtraTitle").value || f.name).trim();
      state.extraSubTracks.push({ id: uid("ext"), name: f.name, title, lang, ext: (f.name.split(".").pop() || "srt").toLowerCase(), content });
      persistAutosave(true);
      renderExportModalState();
      setUtilityVisible(false);
      showToast(`🌍 נוספה רצועת כתוביות (${lang.toUpperCase()})`, "success");
    };
    setUtilityVisible(true);
  };
  // Drag & Drop גלובלי
  let dragDepth = 0;
  document.addEventListener("dragenter", (e) => { e.preventDefault(); dragDepth++; $("dragOverlay").classList.remove("hidden"); });
  document.addEventListener("dragover", (e) => e.preventDefault());
  document.addEventListener("dragleave", () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) $("dragOverlay").classList.add("hidden"); });
  document.addEventListener("drop", async (e) => {
    e.preventDefault(); dragDepth = 0; $("dragOverlay").classList.add("hidden");
    const items = Array.from(e.dataTransfer?.items || []);
    const files = Array.from(e.dataTransfer?.files || []);

    const isSidecar = (f) => /\.(srt|ass|ssa|vtt|sbv|sub|txt)$/i.test(f.name);
    const hasSidecar = files.some(isSidecar);
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      if (isSidecar(file)) {
        await loadSubtitleFile(file);
      } else if (file.type.startsWith("video/") || /\.(mkv|mp4|webm|mov|avi|m4v)$/i.test(file.name)) {
        let handle = null;
        try {
          if (items[i]?.getAsFileSystemHandle) {
            const h = await items[i].getAsFileSystemHandle();
            if (h && h.kind === "file") handle = h;
          }
        } catch {}
        await loadVideoFile(file, handle, false, hasSidecar);
      }
    }
  });

  // אירועי וידאו + שמירת מיקום צפייה מדויק
  let lastSavedTimeTick = 0;
  video.addEventListener("timeupdate", () => {
    $("curTimeLbl").textContent = formatShortClock(video.currentTime);
    if (video.duration) $("videoScrubber").value = Math.round((video.currentTime / video.duration) * 1000);
    renderActiveSubtitleOnVideo(true);
    if (!$("videoStage").classList.contains("is-scrubbing") && Date.now() - lastSavedTimeTick > 2500) {
      lastSavedTimeTick = Date.now();
      savePlaybackPosition();
      persistAutosave(false, {playbackTick:true});
    }
  });
  video.addEventListener("loadedmetadata", () => {
    $("durTimeLbl").textContent = formatShortClock(video.duration);
    if (state.restoringSeek && Number.isFinite(video.duration)) video.currentTime = Math.min(state.pendingSeekTime, video.duration);
    state.restoringSeek = false;
    state.pendingSeekTime = 0;
    $("curTimeLbl").textContent = formatShortClock(video.currentTime);
    $("videoScrubber").value = video.duration > 0 ? Math.round(video.currentTime / video.duration * 1000) : 0;
    positionSubtitleOverlay();
    renderActiveSubtitleOnVideo();
  });
  video.addEventListener("seeked", () => {
    if (!$("videoStage").classList.contains("is-scrubbing")) { savePlaybackPosition(); persistAutosave(true); }
    renderActiveSubtitleOnVideo(true);
  });
  const renderPlayButton = () => {
    const button = $("btnPlayPause"), playing = !video.paused && !video.ended;
    button.textContent = playing ? "⏸️" : "▶️";
    button.setAttribute("aria-label", playing ? "השהה" : "נגן");
  };
  for (const event of ["play", "pause", "ended", "emptied"]) video.addEventListener(event, renderPlayButton);
  video.addEventListener("pause", () => { savePlaybackPosition(); persistAutosave(true); });
  video.addEventListener("error", () => {
    setVideoMemoryStatus("הדפדפן לא יכול לנגן את פורמט הסרטון. נסה לפתוח אותו ב-VLC או לטעון גרסה נתמכת.");
    showToast("⚠️ הדפדפן אינו מפענח חלק מקודקי הווידאו/שמע בקובץ זה — עדיין ניתן לערוך כתוביות ולאחד MKV בצורה מלאה!", "error");
  });

  $("videoScrubber").oninput = (e) => {
    if (Number.isFinite(video.duration) && video.duration > 0) video.currentTime = (Number(e.target.value) / 1000) * video.duration;
  };
  $("btnPlayPause").onclick = () => {
    if (!state.videoFile) return;
    if (video.paused || video.ended) void video.play().catch((err) => {
      if (err.name !== "AbortError") showToast("הווידאו לא ניגן. בדוק את הפורמט, או נסה ללחוץ שוב על נגן.", "info");
    });
    else video.pause();
  };
  function captionTextHit(caption, event) {
    if ((event.type === "click" && event.detail === 0) || caption.classList.contains("has-bg")) return true;
    // Count the whole visible line, including gaps between letters and words.
    // Button padding, empty lines, unused line width and the vertical gaps
    // between distinct rows still do not count.
    const range = document.createRange();
    const rects = [];
    for (const row of caption.children) {
      const text = row.firstChild;
      if (!text) continue;
      const match = /\S(?:[\s\S]*\S)?/u.exec(text.textContent);
      if (!match) continue;
      range.setStart(text, match.index);
      range.setEnd(text, match.index + match[0].length);
      rects.push(...range.getClientRects());
    }
    if (!rects.length) return false;
    // The gap between wrapped lines still targets the caption, but the
    // transparent padding around the text does not.
    const top = Math.min(...rects.map((r) => r.top)), bottom = Math.max(...rects.map((r) => r.bottom));
    return event.clientY >= top && event.clientY < bottom &&
      rects.some((r) => event.clientX >= r.left && event.clientX < r.right);
  }
  let lastTap = null;
  const isTouch = (e) => e.pointerType === "touch" || e.pointerType === "pen" || e.sourceCapabilities?.firesTouchEvents;
  const picture = $("videoStage"), dragTime = $("videoDragTime");
  const isPictureTarget = (el) => el === video || Boolean(el?.closest?.(".JASSUB canvas, [data-visible-cue]"));
  let drag = null, dragFrame = 0, suppressPictureClickUntil = 0;
  const dragLayer = $('cueDragLayer'), dragNotice = $('cueDragNotice'), dragChoices = $('cueDragChoices');
  let preferredDragId = null, noticeTimer;
  const clearDragNotice = () => {
    clearTimeout(noticeTimer);
    dragNotice.classList.add('hidden');
    dragChoices.replaceChildren();
    preferredDragId = null;
  };
  function setDragNotice(text, actions = [], timeout = 7000) {
    clearTimeout(noticeTimer);
    $('cueDragStatus').textContent = text;
    dragChoices.replaceChildren(...actions.map(([label, handle]) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'btn btn-xs btn-glass'; b.textContent = label;
      b.onclick = handle; return b;
    }));
    dragNotice.classList.remove('hidden');
    if (timeout) noticeTimer = setTimeout(clearDragNotice, timeout);
  }
  function pictureHits(event) {
    if (!state.subVisible) return [];
    if (event.target.closest('.JASSUB canvas') && assReady) return assPreview.dragCuesAt(event.clientX, event.clientY);
    return document.elementsFromPoint(event.clientX, event.clientY).flatMap((node) => {
      const caption = node.closest('[data-visible-cue]');
      return caption && captionTextHit(caption, event) ? [caption.dataset.visibleCue] : [];
    }).filter((id, i, ids) => ids.indexOf(id) === i);
  }
  function beginCueMove(drag) {
    const overlay = $('subtitleOverlayLayer'), box = overlay.getBoundingClientRect();
    if (!box.width || !box.height) return false;
    const picked = drag.cues.find((c) => c.id === preferredDragId) || (drag.cues.length === 1 ? drag.cues[0] : null);
    if (!picked) {
      preferredDragId = null;
      const buttons = drag.cues.map((cue) => [`#${state.cues.indexOf(cue) + 1} ${String(cue.text).replace(/\s+/g, ' ').slice(0, 55)}`, () => {
        preferredDragId = cue.id;
        setDragNotice('הכתובית נבחרה. גרור אותה שוב מהמקום שבו היא מופיעה, גם באזור החפיפה.', [['בטל בחירה', clearDragNotice]], 11000);
      }]);
      setDragNotice('כמה כתוביות חופפות כאן. בחר איזו להזיז, ואז גרור אותה שוב.', [...buttons, ['בטל', clearDragNotice]], 0);
      dragChoices.querySelector('button')?.focus({ preventScroll: true });
      return false;
    }
    if (!canEditCueAppearance(picked) || state.editorDrafts.has(picked.id) || state.aiAbortCtrl || state.singleAiController) {
      setDragNotice(state.editorDrafts.has(picked.id) ? 'לכתובית יש טיוטה. שמור או בטל אותה לפני הגרירה.' : state.aiAbortCtrl || state.singleAiController ? 'המתן לסיום התרגום לפני הזזת כתובית.' : 'לכתובית הזו יש קריוקי, תנועה או אפקט מוגן. המיקום המקורי נשאר.', [['סגור', clearDragNotice]]);
      return false;
    }
    let capture, moving, rect = box, bx, by, bw, bh;
    if (assReady) {
      capture = assPreview.captureCue(picked.id, drag.x, drag.y);
      if (!capture) return false;
      rect = capture.canvas.getBoundingClientRect();
      dragLayer.style.width = `${rect.width}px`; dragLayer.style.height = `${rect.height}px`;
      capture.freeze.style.inset = '0'; capture.freeze.style.width = '100%'; capture.freeze.style.height = '100%';
      moving = capture.moving;
      bx = capture.x; by = capture.y; bw = capture.width; bh = capture.height;
      moving.style.width = `${bw * 100}%`; moving.style.height = `${bh * 100}%`;
      dragLayer.replaceChildren(capture.freeze, moving);
    } else {
      const node = document.querySelector(`[data-visible-cue="${CSS.escape(picked.id)}"]`);
      if (!node) return false;
      const bounds = node.getBoundingClientRect();
      moving = node.cloneNode(true);
      moving.removeAttribute('data-visible-cue'); moving.setAttribute('aria-hidden','true'); moving.tabIndex = -1; moving.style.pointerEvents = 'none'; moving.style.position = 'absolute';
      bx = (bounds.left - rect.left) / rect.width; by = (bounds.top - rect.top) / rect.height; bw = bounds.width / rect.width; bh = bounds.height / rect.height;
      moving.style.width = `${bounds.width}px`; moving.style.height = `${bounds.height}px`;
      dragLayer.style.width = `${rect.width}px`; dragLayer.style.height = `${rect.height}px`;
      dragLayer.replaceChildren(moving); node.style.visibility = 'hidden'; drag.originalNode = node;
    }
    clearDragNotice();
    const stageRect = picture.getBoundingClientRect();
    dragLayer.style.left = `${rect.left - stageRect.left - picture.clientLeft}px`;
    dragLayer.style.top = `${rect.top - stageRect.top - picture.clientTop}px`;
    const pos = manualCuePosition(picked) || originalCuePosition(picked, assPositionResolution(state.assDoc));
    const custom = selectedAssTypography() === 'custom' && usesCustomSubtitleStyle(picked, state.assDoc?.playResY);
    const explicit = Number(picked.style?.align) || 2;
    const align = pos?.align || (custom && (explicit === 2 || picked.ass && explicit === picked.ass.style?.align) ? Number(state.globalStyle.align) || 2 : explicit);
    const baseX = pos?.x ?? (bx + (align % 3 === 1 ? 0 : align % 3 === 2 ? bw / 2 : bw));
    const baseY = pos?.y ?? (by + (align <= 3 ? bh : align <= 6 ? bh / 2 : 0));
    drag.cue = { picked, moving, rect, bx, by, bw, bh, baseX, baseY, align, prev: manualCuePosition(picked) };
    drag.resume = !video.paused;
    if (drag.resume) video.pause();
    picture.classList.add('is-moving-cue');
    dragLayer.classList.remove('hidden');
    return true;
  }
  function finishCueMove(drag, commit) {
    dragLayer.classList.add('hidden'); dragLayer.replaceChildren(); picture.classList.remove('is-moving-cue');
    if (drag.originalNode) drag.originalNode.style.removeProperty('visibility');
    if (commit && drag.cue.position && video.currentSrc === drag.src && state.cues.includes(drag.cue.picked)) {
      const { picked, prev, position } = drag.cue;
      pushUndo();
      const step = state.undoStack.at(-1);
      picked.position = position;
      persistAutosave(true); refreshAllViews();
      setDragNotice('מיקום הכתובית נשמר.', [['בטל הזזה', () => {
        if (state.undoStack.at(-1) === step) undo();
        else if (state.cues.includes(picked) && picked.position === position && !state.aiAbortCtrl && !state.singleAiController) {
          pushUndo(); if (prev) picked.position = prev; else delete picked.position;
          persistAutosave(true); refreshAllViews();
        }
        clearDragNotice();
      }], ['סגור', clearDragNotice]]);
    }
    if (drag.resume && video.currentSrc === drag.src) video.play().catch((err) => {
      if (err.name !== 'AbortError') showToast('הניגון נשאר מושהה. לחץ נגן להמשך.', 'info');
    });
  }
  function drawDrag() {
    dragFrame = 0;
    if (!drag?.started || video.currentSrc !== drag.src) return;
    if (drag.cues.length) {
      if (!drag.cue) return;
      const d = drag.cue;
      const x = Math.max(Math.min(0, 1 - d.bw), Math.min(Math.max(0, 1-d.bw), d.bx + drag.dx / d.rect.width));
      const y = Math.max(Math.min(0, 1 - d.bh), Math.min(Math.max(0, 1-d.bh), d.by + drag.dy / d.rect.height));
      d.moving.style.left = `${x * 100}%`; d.moving.style.top = `${y * 100}%`;
      d.position = { x: Math.max(0, Math.min(1, d.baseX + x - d.bx)), y: Math.max(0, Math.min(1, d.baseY + y - d.by)), align: d.align };
      return;
    }
    if (Math.abs(video.currentTime - drag.target) > .015) video.currentTime = drag.target;
    dragTime.textContent = formatShortClock(drag.target);
  }
  function moveDrag(event) {
    if (!drag || event.pointerId !== drag.id) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    if (!drag.started) {
      const threshold = event.pointerType === "mouse" ? 7 : 12;
      if (drag.cues.length ? Math.hypot(dx, dy) < threshold : Math.abs(dx) < threshold || Math.abs(dx) < Math.abs(dy) * 1.25) return;
      drag.started = true;
      lastTap = null;
      if (drag.cues.length) beginCueMove(drag);
      else { picture.classList.add('is-scrubbing'); dragTime.classList.remove('hidden'); }
      try { picture.setPointerCapture(event.pointerId); } catch {}
    }
    // A full-width drag seeks up to 60 seconds (or the full duration for short clips).
    // Use physical clientX, independent of the page's right-to-left direction.
    drag.dx = dx; drag.dy = dy;
    if (!drag.cues.length) drag.target = Math.max(0, Math.min(video.duration, drag.time + dx * drag.scale));
    if (!dragFrame) dragFrame = requestAnimationFrame(drawDrag);
  }
  function stopDrag(event) {
    if (!drag || event && drag.id !== event.pointerId) return;
    if (event?.type === "pointerup" && drag.started) moveDrag(event);
    cancelAnimationFrame(dragFrame);
    const started = drag.started;
    if (started) {
      if (event?.type === "pointerup" && Number.isFinite(video.duration)) drawDrag();
      if (drag.cue) finishCueMove(drag, event?.type === "pointerup");
      suppressPictureClickUntil = performance.now() + 550;
      picture.classList.remove("is-scrubbing");
      dragTime.classList.add("hidden");
      if (!drag.cues.length && !video.seeking && video.currentSrc === drag.src && video.readyState >= 1) { savePlaybackPosition(); persistAutosave(true); }
    }
    const touchTap = !started && event?.type === "pointerup" && isTouch(event) && isPictureTarget(event.target) &&
      Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 12;
    dragFrame = 0;
    drag = null;
    if (touchTap) {
      // Some touch browsers suppress the synthetic click right after a drag.
      // Treat the stationary release as the tap, and ignore any duplicate click.
      suppressPictureClickUntil = performance.now() + 550;
      activatePicture(event);
    }
  }
  picture.addEventListener("pointerdown", (event) => {
    if (!event.isPrimary || event.button !== 0) return;
    suppressPictureClickUntil = 0;
    if (!isPictureTarget(event.target) || fullDialog.open || !$("onVideoEditor").classList.contains("hidden") || video.readyState < 1 || !Number.isFinite(video.duration) || video.duration <= 0) return;
    const ids = event.pointerType === 'mouse' ? pictureHits(event) : [];
    const cues = ids.map((id) => state.cues.find((cue) => cue.id === id && video.currentTime >= cue.start && video.currentTime < cue.end)).filter(Boolean);
    drag = { cues, id: event.pointerId, x: event.clientX, y: event.clientY, time: video.currentTime, src: video.currentSrc,
      scale: Math.min(60, video.duration) / Math.max(1, picture.clientWidth), started: false, target: video.currentTime };
  });
  window.addEventListener("pointermove", moveDrag, { passive: true });
  window.addEventListener("pointerup", stopDrag);
  window.addEventListener("pointercancel", stopDrag);
  window.addEventListener("blur", () => stopDrag());
  picture.addEventListener("lostpointercapture", (event) => { if (event.target === picture) stopDrag(event); });
  video.addEventListener("emptied", () => { stopDrag(); clearDragNotice(); });
  document.addEventListener("fullscreenchange", () => { if (drag) stopDrag(); });
  for (const type of ["click", "dblclick"]) document.addEventListener(type, (event) => {
    if (event.detail > 0 && picture.contains(event.target) && performance.now() < suppressPictureClickUntil) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, true);
  function activatePicture(event) {
    if (!$("onVideoEditor").classList.contains("hidden") || fullDialog.open) return;
    const caption = event.target.closest("[data-visible-cue]");
    const canvas = event.target.closest(".JASSUB canvas");
    // With no media loaded, the empty stage is still an exit gesture target.
    const emptyStage = event.target === picture && fullscreenActive();
    if (!caption && !canvas && event.target !== video && !emptyStage) return;
    const cueId = state.subVisible && (caption ? (captionTextHit(caption, event) && caption.dataset.visibleCue) :
      assReady && canvas && assPreview.cueAt(event.clientX, event.clientY));
    if (cueId && state.cues.some((cue) => cue.id === cueId)) {
      clearDragNotice();
      lastTap = null;
      if (fullscreenActive()) openFullscreenEditor(cueId);
      else openOnVideoEditor(cueId);
      return;
    }
    if (fullscreenActive() && isTouch(event)) {
      const tap = { x: event.clientX, y: event.clientY, time: performance.now() };
      if (lastTap && tap.time - lastTap.time < 350 && Math.hypot(tap.x - lastTap.x, tap.y - lastTap.y) < 32) {
        lastTap = null;
        fullscreenButton.click();
        return;
      }
      lastTap = tap;
      return;
    }
    $("btnPlayPause").click();
  }
  picture.addEventListener("click", activatePicture);
  $("videoStage").addEventListener("pointermove", (event) => {
    const canvas = event.target.closest(".JASSUB canvas");
    if (!canvas || event.pointerType !== "mouse") return;
    const hit = assPreview.cueAt(event.clientX, event.clientY);
    canvas.style.cursor = hit ? "pointer" : "auto";
  });
  $("videoStage").addEventListener("dblclick", (event) => {
    if (isTouch(event) || fullDialog.open) return;
    if (!event.target.closest("video, .JASSUB canvas") && !(event.target === picture && fullscreenActive())) return;
    if (!$("onVideoEditor").classList.contains("hidden")) return;
    $("btnFullscreen").click();
  });
  const seekBy = (delta) => {
    if (video.readyState >= 1 && Number.isFinite(video.duration)) video.currentTime = Math.max(0, Math.min(video.duration, video.currentTime + delta));
  };
  $("btnSeekBack").onclick = () => seekBy(-3);
  $("btnSeekFwd").onclick = () => seekBy(3);
  $("playbackRateSel").onchange = (e) => {
    video.playbackRate = Number(e.target.value) || 1;
    if (state.lastVideoMeta) state.lastVideoMeta.playbackRate = video.playbackRate;
    savePlaybackPosition(); persistAutosave(true);
  };
  const playerShell = $("playerShell");
  const fullscreenButton = $("btnFullscreen"), theaterButton = $("btnTheater");
  let viewInitiator = fullscreenButton;
  const fullscreenActive = () => document.fullscreenElement === playerShell || playerShell.classList.contains("player-expanded");
  const fullDialog = $("fullscreenSubtitleDialog"), fullClose = $("btnCloseFullscreenSubtitles");
  const playbackDocks = [
    ...["btnPlayPause", "btnSeekBack", "btnSeekFwd"].map((id) => [$(id), "editorPlaybackTransport"]),
    ...["btnMuteVideo", "playerVolume", "playerVolumePct", "playerHardwareVolumeHint", "playbackRateSel"].map((id) => [$(id), "editorPlaybackAv"]),
    [playerShell.querySelector(".timeline-row"), "editorPlaybackTimeline"]
  ];
  const stage = $("videoStage"), cueEditor = $("onVideoEditor"), drawer = $("subtitleDrawer");
  const utility = $("utilityModal"), dialogContent = $("fullscreenEditorContent");
  const cursorIdleMs = 3000;
  const hasHoverMouse = window.matchMedia("(any-hover: hover) and (any-pointer: fine)");
  let cursorIdleTimer;
  function showFullscreenCursor() {
    clearTimeout(cursorIdleTimer);
    playerShell.classList.remove("fullscreen-cursor-idle");
  }
  function resetFullscreenCursorTimer() {
    showFullscreenCursor();
    if (!fullscreenActive() || fullDialog.open) return;
    cursorIdleTimer = setTimeout(() => {
      if (fullscreenActive() && !fullDialog.open) playerShell.classList.add("fullscreen-cursor-idle");
    }, cursorIdleMs);
  }
  // Hide only the pointer. The caption targets and existing click handlers stay live.
  for (const type of ["pointermove", "pointerdown", "pointerup"]) {
    stage.addEventListener(type, (event) => {
      if (!fullscreenActive() || fullDialog.open) return;
      if (event.pointerType === "mouse" && !event.buttons) resetFullscreenCursorTimer();
      else showFullscreenCursor();
    }, { passive: true });
  }
  // Reuse controls, handlers and values. Placeholders restore every node to its exact windowed position.
  const docks = new Map();
  function dock(node, destination) {
    if (docks.has(node)) return;
    const home = document.createComment("windowed control location");
    node.before(home);
    docks.set(node, home);
    $(destination).append(node);
  }
  function restoreDock(node) {
    const home = docks.get(node);
    if (!home) return;
    home.replaceWith(node);
    docks.delete(node);
  }
  let wasPlayingBeforeDialog = false;
  function restoreEditorFocus() {
    if (fullDialog.open) fullClose.focus({ preventScroll: true });
  }
  function focusStage() { stage.focus({ preventScroll: true }); }
  stage.tabIndex = -1;
  stage.setAttribute("aria-label", "נגן וידאו");

  function setUtilityVisible(visible) {
    utility.classList.toggle("hidden", !visible);
    if (!visible) $("btnUtilApply").disabled = false;
    if (fullDialog.open) {
      dialogContent.inert = visible;
      fullClose.inert = visible;
      if (visible) [...utility.querySelectorAll("input, select, button")].find(node => !node.disabled && node.getClientRects().length)?.focus();
      else fullClose.focus({ preventScroll: true });
    }
  }
  function closeFullscreenEditor({ resume = true, focus = true } = {}) {
    if (!fullDialog.open) return;
    // Preserve an unfinished cue as a tab-local draft, exactly like clicking away in the windowed editor.
    if (state.editingCueId) closeOnVideoEditor(false, true, true);
    setUtilityVisible(false);
    fullDialog.close();
    if (hasHoverMouse.matches) resetFullscreenCursorTimer();
    for (const node of [utility, drawer, cueEditor, $("subtitleStyleControls"), $("mediaTrackControls"),
      $("subtitleEditCommands"), $("btnPrevCue"), $("btnNextCue"), $("btnToggleSubVisible"), ...playbackDocks.map(([node]) => node)]) restoreDock(node);
    drawer.classList.toggle("closed", !state.drawerOpen);
    $("fullscreenEditorToasts").replaceChildren();
    if (resume && wasPlayingBeforeDialog && state.videoFile) video.play().catch(() => {});
    if (focus) focusStage();
  }
  function openFullscreenEditor(cueId) {
    if (!fullscreenActive() || !cueId) return;
    if (!fullDialog.open) {
      clearDragNotice();
      wasPlayingBeforeDialog = !video.paused;
      video.pause();
      $("fullscreenEditorContent").scrollTop = 0;
      for (const id of ["fullscreenCueList", "fullscreenStyle", "fullscreenTracks", "editorPlayback"]) $(id).open = false;
      dock($("subtitleEditCommands"), "fullscreenEditActions");
      dock($("btnPrevCue"), "fullscreenEditActions");
      dock($("btnNextCue"), "fullscreenEditActions");
      dock($("btnToggleSubVisible"), "fullscreenEditActions");
      dock(cueEditor, "fullscreenCueEditor");
      dock(drawer, "fullscreenCueList");
      dock($("subtitleStyleControls"), "fullscreenStyle");
      dock($("mediaTrackControls"), "fullscreenTracks");
      dock(utility, "fullscreenUtility");
      playbackDocks.forEach(([node, dest]) => dock(node, dest));
      drawer.classList.remove("closed");
      showFullscreenCursor();
      fullDialog.showModal();
    }
    if (!state.editingCueId) openOnVideoEditor(cueId);
  }
  $("fullscreenCueList").addEventListener("toggle", (e) => {
    if (e.target.open && fullDialog.open) { renderDrawerList(); highlightActiveDrawerCue(); }
  });
  fullClose.onclick = () => closeFullscreenEditor();
  fullDialog.addEventListener("click", (event) => {
    // A click on the backdrop outside the editor window closes it and continues
    // playback, like clicking away from the windowed editor. An unfinished cue
    // stays a tab-local draft: neither committed nor dropped.
    if (event.target !== fullDialog) return;
    const cueId = state.editingCueId;
    closeFullscreenEditor({ resume: false });
    if (state.videoFile) video.play().catch(() => {});
    if (cueId && state.editorDrafts.has(cueId)) showToast("השינוי נשאר בטיוטה בכרטיסייה זו. פתח שוב את השורה כדי לשמור.", "info");
  });
  fullDialog.addEventListener("cancel", (e) => {
    e.preventDefault();
    if (!utility.classList.contains("hidden")) setUtilityVisible(false);
    else closeFullscreenEditor();
  });
  $("btnExitFullscreenEditor").onclick = () => fullscreenButton.click();
  function updateFullscreen() {
    const active = fullscreenActive();
    const changed = playerShell.classList.contains("is-full-view") !== active;
    if (changed && !active) closeFullscreenEditor({ focus: false });
    playerShell.classList.toggle("is-full-view", active);
    const expanded = playerShell.classList.contains("player-expanded");
    fullscreenButton.setAttribute("aria-pressed", String(document.fullscreenElement === playerShell));
    theaterButton.setAttribute("aria-pressed", String(expanded));
    $("btnExitFullscreenEditor").textContent = expanded ? "צא ממצב קולנוע" : "צא ממסך מלא";
    if (changed) {
      lastTap = null;
      if (active) {
        if (state.editingCueId) closeOnVideoEditor(false, true, true);
        focusStage();
        if (hasHoverMouse.matches) resetFullscreenCursorTimer();
      } else {
        showFullscreenCursor();
        viewInitiator.focus({ preventScroll: true });
      }
    }
    positionSubtitleOverlay();
    renderActiveSubtitleOnVideo(true);
  }
  function expandInPage(expanded) {
    playerShell.classList.toggle("player-expanded", expanded);
    document.body.classList.toggle("player-expanded", expanded);
    updateFullscreen();
  }
  theaterButton.onclick = () => { viewInitiator = theaterButton; expandInPage(true); };
  document.addEventListener("fullscreenchange", updateFullscreen);
  fullscreenButton.onclick = async () => {
    if (playerShell.classList.contains("player-expanded")) return expandInPage(false);
    if (document.fullscreenElement === playerShell) {
      try { await document.exitFullscreen(); }
      catch { showToast("לא ניתן לצאת ממסך מלא מכאן. נסה Escape.", "info"); }
      return;
    }
    viewInitiator = fullscreenButton;
    try {
      if (!playerShell.requestFullscreen || document.fullscreenEnabled === false) throw new Error();
      await playerShell.requestFullscreen();
    } catch { expandInPage(true); }
  };
  $("btnToggleSubVisible").onclick = (e) => {
    state.subVisible = !state.subVisible;
    e.currentTarget.classList.toggle("active-soft", state.subVisible);
    persistAutosave(false);
    renderActiveSubtitleOnVideo();
  };

  // ניווט בין כתוביות
  $("btnPrevCue").onclick = () => {
    const t = video.currentTime || 0;
    const prev = state.cues.slice().reverse().find((c) => c.start < t - 0.35);
    if (prev) { video.currentTime = prev.start + 0.02; renderActiveSubtitleOnVideo(); }
  };
  $("btnNextCue").onclick = () => {
    const t = video.currentTime || 0;
    const next = state.cues.find((c) => c.start > t + 0.15);
    if (next) { video.currentTime = next.start + 0.02; renderActiveSubtitleOnVideo(); }
  };

  // עריכה ישירה על הווידאו!
  $("btnEditCurrentOnVideo").onclick = () => {
    if (fullDialog.open && state.editingCueId) return $("oveTextInput").focus();
    openOnVideoEditor();
  };
  $("btnAddCueHere").onclick = () => {
    if (fullDialog.open && state.editingCueId) closeOnVideoEditor(false, true, true);
    addCueAtCurrentTime(true);
  };

  const getEditingCue = () => state.cues.find((c) => c.id === state.editingCueId);

  $('oveQaActions').onclick = (event) => {
    const button = event.target.closest('[data-ove-qa-kind]');
    if (button) previewOveQa(button.dataset.oveQaKind);
  };
  $('oveQaPreview').onclick = (event) => {
    if (event.target.id === 'btnOveQaCancel') {
      const kind = oveQaDraft?.kind;
      clearOveQaPreview();
      $('oveQaActions').querySelector(`[data-ove-qa-kind="${kind}"]`)?.focus({ preventScroll: true });
    }
    if (event.target.id !== 'btnOveQaApply' || !oveQaDraft) return;
    applyOveQaProposal(oveQaDraft);
  };
  $('btnOveQaRestore').onclick = () => {
    const cue = getEditingCue();
    if (!cue || !qaRestoreStatus(cue).ok.length) return;
    changeOveQa(cue, qaRestoreFields, () => { restoreQaMarks(cue); });
    oveQaNotice('הכתובית הוחזרה למצב שלפני תיקון ה-QA. הכתוביות האחרות לא השתנו. שמור את הכתובית כדי לשמור את ההחזרה.');
  };
  $('btnOveQaUndo').onclick = () => { const cue = getEditingCue(); if (cue) undoOveQa(cue); };
  $('btnOveQaTimes').onclick = () => {
    const cue = getEditingCue(), start = readOveQaTime($('oveQaStart')), end = readOveQaTime($('oveQaEnd'));
    if (!cue) return;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) return oveQaNotice('בדוק את פורמט הזמנים. זמן הסיום צריך להיות אחרי זמן ההתחלה.', 'info');
    changeOveQa(cue, qaTimeFields, () => { cue.start = start; cue.end = end; });
  };
  for (const [id, side] of [['btnOveStartNow', 'start'], ['btnOveEndNow', 'end']]) {
    $(id).onclick = () => {
      const cue = getEditingCue();
      if (!cue || !state.videoFile || video.readyState < 1 || protectedCue(cue, 'time', state.assDoc?.playResY)) return oveQaNotice('השינוי אינו זמין לשורה זו או לפני טעינת הסרטון.');
      try {
        const at = video.currentTime;
        const next = timingPatch(cue, side === 'start' ? at : cue.start, side === 'end' ? at : cue.end);
        changeOveQa(cue, qaTimeFields, () => Object.assign(cue, next));
        oveQaNotice('נקודת הנגן הוגדרה בטיוטה. לחץ שמור כדי לסיים.');
      } catch (error) { oveQaNotice(error.message); }
    };
  }
  $('oveQaFindings').onclick = (event) => {
    const manual = event.target.closest('[data-ove-qa-field]');
    if (manual) return focusQaEditorField(manual.dataset.oveQaField);
    const target = event.target.closest('[data-ove-qa-related]')?.dataset.oveQaRelated;
    const cue = state.cues.find((c) => c.id === target);
    if (!cue || cue.id === state.editingCueId) return;
    const returnTo = qaEditorReturn, playing = state.wasPlayingBeforeEdit;
    closeOnVideoEditor(false, true, true);
    qaEditorReturn = returnTo;
    video.currentTime = cue.start + Math.min(0.02, (cue.end - cue.start) / 2);
    openOnVideoEditor(cue.id);
    $('oveQa').open = true;
    state.wasPlayingBeforeEdit = playing;
  };
  function returnEditorToQa(save) {
    closeOnVideoEditor(false, !save);
    openQaModal();
    $('qaModal').querySelector('[data-close-modal]').focus({ preventScroll: true });
  }
  $('btnOveQaReturn').onclick = () => returnEditorToQa(true);
  fillOveOnceModels();
  $("btnOveAiOnce").onclick = () => {
    if (!state.editingCueId) return;
    const [provider, model = ""] = $("oveOnceModel").value.split("|");
    const settings = loadAiSettings();
    let config;
    try {
      config = resolveAiConfig({ ...settings, [`${provider}Model`]: model }, provider);
      validateAiConfig(config);
    } catch (err) { $("oveAiRunStatus").textContent = err.message; return; }
    if (provider !== settings.provider
        && !confirm(`לשלוח את השורה הזו, עם הקשר קרוב, כותרת ומילון ל-${AI_LABELS[provider]} לתרגום חד-פעמי? הספק, המודל וסדר הגיבוי השמורים לא ישתנו.`)) return;
    translateSingleCueById(state.editingCueId, $("btnOveAiOnce"), config);
  };
  $("btnOveRestorePrev").onclick = () => {
    const cue = getEditingCue();
    if (!cue || !restorePreviousAiTranslation(cue)) return showToast("אין תרגום קודם שמור לשורה זו.", "info");
    $("oveTextInput").value = cue.text;
    updateOveCps(cue);
    syncOveHistoryButtons(cue);
    renderActiveSubtitleOnVideo();
    showToast("התרגום הקודם שוחזר. הוא נשמר רק בלחיצה על שמירה.", "info");
  };
  $("btnOveRevertSource").onclick = () => {
    const cue = getEditingCue();
    if (!cue?.original || cue.original === cue.text) return showToast("אין טקסט מקור אנגלי נפרד לשורה זו.", "info");
    setManualCueText(cue, cue.original);
    $("oveTextInput").value = cue.text;
    updateOveCps(cue);
    syncOveHistoryButtons(cue);
    renderActiveSubtitleOnVideo();
    showToast("השורה חזרה לטקסט המקור. נשמר רק בלחיצה על שמירה.", "info");
  };
  $("oveTextInput").oninput = () => {
    const cue = getEditingCue();
    if (!cue) return;
    setManualCueText(cue, $("oveTextInput").value);
    refreshCueBackgroundDemo(cue);
    updateOveCps(cue);
    syncOveHistoryButtons(cue);
    renderActiveSubtitleOnVideo();
  };

  const syncOveStyleControls = (st) => {
    document.querySelectorAll("[data-ove-toggle]").forEach((b) => {
      b.classList.toggle("active", Boolean(st[b.dataset.oveToggle]));
    });
    $("oveColorInput").value = st.color || state.globalStyle.color || "#ffffff";
    $("oveRotateRange").value = Number(st.rotate) || 0;
    $("oveRotateVal").textContent = `${Number(st.rotate) || 0}°`;
    $("oveAlignSelect").value = String(st.align || 2);
  };

  document.querySelectorAll("[data-ove-toggle]").forEach((btn) => {
    btn.onclick = () => {
      const cue = getEditingCue();
      if (!cue) return;
      const prop = btn.dataset.oveToggle;
      cue.style[prop] = !cue.style[prop];
      btn.classList.toggle("active", cue.style[prop]);
      renderActiveSubtitleOnVideo();
    };
  });

  $("btnOveQuotes").onclick = () => {
    const cue = getEditingCue();
    if (!cue) return;
    const t = ($("oveTextInput").value || "").trim().replace(/^["״']|["״']$/g, "");
    setManualCueText(cue, `״${t}״`);
    $("oveTextInput").value = cue.text;
    updateOveCps(cue);
    renderActiveSubtitleOnVideo();
  };

  $("btnOveRtlFix").onclick = () => {
    const cue = getEditingCue();
    if (!cue) return;
    setManualCueText(cue, fixHebrewTypography($("oveTextInput").value));
    $("oveTextInput").value = cue.text;
    updateOveCps(cue);
    renderActiveSubtitleOnVideo();
  };

  $("oveColorInput").oninput = (e) => {
    const cue = getEditingCue();
    if (!cue) return;
    cue.style.color = e.target.value;
    renderActiveSubtitleOnVideo();
  };

  $("oveRotateRange").oninput = (e) => {
    const cue = getEditingCue();
    if (!cue) return;
    cue.style.rotate = Number(e.target.value) || 0;
    $("oveRotateVal").textContent = `${cue.style.rotate}°`;
    queueOveQa();
    renderActiveSubtitleOnVideo();
  };

  const applyCueBackground = (mode) => {
    const cue = getEditingCue();
    if (!cue || !canEditCueAppearance(cue)) return;
    if (mode === 'inherit') delete cue.background;
    else cue.background = mode === 'box' ? { mode, color: $('oveBackgroundColor').value } : { mode: 'off' };
    $('oveBackgroundMode').value = mode;
    $('oveBackgroundDemo').hidden = false;
    refreshCueBackgroundDemo(cue);
    renderActiveSubtitleOnVideo();
  };
  $('oveBackgroundMode').onchange = (e) => applyCueBackground(e.target.value);
  $('oveBackgroundColor').oninput = $('oveBackgroundColor').onchange = () => applyCueBackground('box');
  $('btnResetCuePosition').onclick = () => {
    const cue = getEditingCue();
    if (!cue?.position) return;
    delete cue.position;
    syncCueAppearanceInputs(cue);
    renderActiveSubtitleOnVideo();
  };
  $("oveAlignSelect").onchange = (e) => {
    const cue = getEditingCue();
    if (!cue) return;
    cue.style.align = Number(e.target.value) || 2;
    delete cue.position;
    syncCueAppearanceInputs(cue);
    renderActiveSubtitleOnVideo();
  };

  $("btnOveResetStyle").onclick = () => {
    const cue = getEditingCue();
    if (!cue) return;
    cue.style = { bold: false, italic: false, underline: false, color: "", rotate: 0, align: 2 };
    syncOveStyleControls(cue.style);
    queueOveQa();
    renderActiveSubtitleOnVideo();
  };

  const stepOnVideoEditor = (delta) => {
    const curIdx = state.cues.findIndex((c) => c.id === state.editingCueId);
    if (curIdx === -1) return;
    const nextIdx = curIdx + delta;
    if (nextIdx < 0 || nextIdx >= state.cues.length) {
      return showToast(delta < 0 ? "זו השורה הראשונה" : "זו השורה האחרונה", "info");
    }
    const preservePlay = state.wasPlayingBeforeEdit;
    const targetId = state.cues[nextIdx].id;
    const returnTo = qaEditorReturn;
    closeOnVideoEditor(false, false);
    qaEditorReturn = returnTo;
    const targetCue = state.cues.find((c) => c.id === targetId);
    if (!targetCue) return;
    video.currentTime = targetCue.start + 0.03;
    openOnVideoEditor(targetCue.id);
    state.wasPlayingBeforeEdit = preservePlay;
  };
  $("btnOvePrevCue").onclick = () => stepOnVideoEditor(-1);
  $("btnOveNextCue").onclick = () => stepOnVideoEditor(1);
  document.querySelectorAll("[data-nudge-start], [data-nudge-end]").forEach((btn) => {
    btn.onclick = () => {
      const cue = getEditingCue();
      if (!cue) return;
      const ds = Number(btn.dataset.nudgeStart || 0) / 1000;
      const de = Number(btn.dataset.nudgeEnd || 0) / 1000;
      if (ds) cue.start = Math.max(0, Math.min(cue.end - 0.15, cue.start + ds));
      if (de) cue.end = Math.max(cue.start + 0.15, cue.end + de);
      $("oveTimeRange").textContent = `${formatSrtTime(cue.start)} → ${formatSrtTime(cue.end)}`;
      updateOveCps(cue);
      $("oveQaStart").value = formatSrtTime(cue.start);
      $("oveQaEnd").value = formatSrtTime(cue.end);
      persistAutosave();
    };
  });

  $("btnOveAiLine").onclick = () => { if (state.editingCueId) translateSingleCueById(state.editingCueId, $("btnOveAiLine")); };
  $("btnOveSwapOrig").onclick = () => {
    const cue = getEditingCue();
    if (!cue || !cue.original) return showToast("אין טקסט מקור נפרד לשורה זו", "info");
    const tmp = cue.text;
    setManualCueText(cue, cue.original);
    cue.original = tmp;
    $("oveTextInput").value = cue.text;
    updateOveCps(cue);
    renderActiveSubtitleOnVideo();
  };
  $("btnOveDeleteCue").onclick = () => {
    if (!state.editingCueId) return;
    pushUndo();
    state.cues = state.cues.filter((c) => c.id !== state.editingCueId);
    state.editingCueSnapshot = null;
    persistAutosave(true);
    closeOnVideoEditor(false, false);
    refreshAllViews();
    restoreEditorFocus();
    showToast("🗑️ הכתובית נמחקה", "info");
  };
  $("btnOveCancel").onclick = () => { if (qaEditorReturn) return returnEditorToQa(false); closeOnVideoEditor(false, true); restoreEditorFocus(); };
  $("btnOveSaveResume").onclick = () => {
    closeOnVideoEditor(true, false, false, true);
    closeFullscreenEditor({ resume: false });
  };
  document.addEventListener("click", (event) => {
    const editor = $("onVideoEditor");
    if (fullDialog.open || editor.classList.contains("hidden") || event.composedPath().includes(editor) || event.composedPath().includes(fullscreenButton)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const cueId = state.editingCueId;
    closeOnVideoEditor(true, true, true, true);
    if (state.editorDrafts.has(cueId)) showToast("השינוי נשאר בטיוטה בכרטיסייה זו. פתח שוב את השורה כדי לשמור.", "info");
  }, true);
  
  // סגנון גלובלי מהיר + עיצוב ASS מתקדם (מודגש/נטוי/קו תחתון, מתאר, צל, יישור ושוליים)
  const syncGlobalStyle = () => {
    const numOrNull = (id) => { const v = $(id)?.value; return v && Number.isFinite(Number(v)) ? Number(v) : null; };
    state.globalStyle = {
      fontFamily: state.globalStyle.fontFamily,
      previewFontFamily: $("globalFontSel").value,
      fontSize: Number($("globalFontSize").value) || 28,
      color: $("globalTextColor").value,
      outlineColor: $("globalOutlineColor").value,
      bgBox: $("globalBgBoxCheck").checked,
      bold: $("globalBoldCheck")?.checked === true,
      italic: $("globalItalicCheck")?.checked === true,
      underline: $("globalUnderlineCheck")?.checked === true,
      align: Math.min(9, Math.max(1, Number($("globalAlignSel")?.value) || 2)),
      outline: numOrNull("globalOutlineSize"),
      shadow: numOrNull("globalShadowSize"),
      marginL: numOrNull("globalMarginL"),
      marginR: numOrNull("globalMarginR"),
      marginV: numOrNull("globalMarginV")
    };
    // A change to any appearance control is an explicit request to apply it.
    const previous = selectedAssTypography();
    if (previous !== "custom") {
      $("expAssTypography").value = "custom";
      $("expAssTypography").onchange();
    } else {
      updateSubtitleStyleLabels();
      renderActiveSubtitleOnVideo();
    }
    if ($("globalOutlineSizeVal")) $("globalOutlineSizeVal").textContent = String(state.globalStyle.outline ?? "");
    if ($("globalShadowSizeVal")) $("globalShadowSizeVal").textContent = String(state.globalStyle.shadow ?? "");
    syncPlaybackFontStatus();
    persistAutosave();
  };
  ["globalFontSel", "globalFontSize", "globalTextColor", "globalOutlineColor", "globalBgBoxCheck",
    "globalBoldCheck", "globalItalicCheck", "globalUnderlineCheck", "globalAlignSel",
    "globalOutlineSize", "globalShadowSize", "globalMarginL", "globalMarginR", "globalMarginV"].forEach((id) => {
    if (id !== "globalBgBoxCheck") $(id)?.addEventListener("input", syncGlobalStyle);
    $(id)?.addEventListener("change", () => {
      if (id !== "globalBgBoxCheck") syncGlobalStyle();
    });
  });
  // תיבת רקע משנה את ברירות המתאר/הצל: מצביעי הסליידרים עוברים לערכי ברירת המחדל של המצב החדש
  $("globalBgBoxCheck")?.addEventListener("change", () => {
    const boxed = $("globalBgBoxCheck").checked;
    if ($("globalOutlineSize")) $("globalOutlineSize").value = boxed ? 8 : 2.8;
    if ($("globalShadowSize")) $("globalShadowSize").value = boxed ? 0 : 1.5;
    syncGlobalStyle();
  });

  // חלון צד מתקפל
  $("btnToggleDrawer").onclick = () => { setDrawerOpen(!state.drawerOpen); persistAutosave(false); };
  $("btnCloseDrawer").onclick = () => { setDrawerOpen(false); persistAutosave(false); };

  // שמירה אוטומטית של כל שדות ההקשר, מילון ה-AI ושם הקובץ לייצוא
  ["aiContextTitle", "aiContextGenre", "aiGlossaryInput", "aiCustomInstructions", "aiCheckCriticPass", "aiCheckQaReview", "aiCheckNikud", "aiCheckOnlyUntranslated", "aiCheckAutoRtl", "aiBatchSize", "expBaseName", "playbackRateSel"].forEach((id) => {
    $(id)?.addEventListener("input", () => persistAutosave(false));
    $(id)?.addEventListener("change", () => persistAutosave(false));
  });
  let drawerSearchTimer = null;
  $("drawerSearchInput").oninput = () => {
    clearTimeout(drawerSearchTimer);
    drawerSearchTimer = setTimeout(renderDrawerList, 120);
  };
  $("drawerFilterSel").onchange = renderDrawerList;
  $("btnDrawerAddCue").onclick = () => $("btnAddCueHere").click();
  $("btnDrawerAutoFollow").onclick = (e) => {
    state.autoFollow = !state.autoFollow;
    e.currentTarget.classList.toggle("active-soft", state.autoFollow);
    persistAutosave(false);
  };
  let aiTestController;
  function resetAiTest({ keepFinished = false } = {}) {
    aiTestController?.abort();
    aiTestController = null;
    if (!keepFinished || aiRouteCheck?.state === "testing") aiRouteCheck = null;
    syncProviderAccess($("aiProviderQuick").value);
  }
  async function runAiTest() {
    resetAiTest();
    const provider = $("aiProviderQuick").value, route = selectedAiRoute(provider);
    const settings = loadAiSettings();
    const input = credentialInput(provider);
    if (input && !settings[`${provider}Key`]) return;
    $("aiCredentialStatus").textContent = input?.value.trim() ? "המפתח החדש טרם נשמר. נבדק רק המפתח השמור." : "";
    const ctrl = aiTestController = new AbortController();
    const update = (state, text) => {
      if (ctrl.signal.aborted || route !== selectedAiRoute()) return;
      aiRouteCheck = { state, route, text };
      syncProviderAccess(provider);
    };
    let label = AI_LABELS[provider];
    try {
      const config = configFromPicker(QUICK_MODEL, provider, settings);
      label = aiModelLabel(config);
      update("testing", `בודק עכשיו: ${label}…`);
      await testAiConnection(config, ctrl.signal, (pct) => update("testing", `מוריד חבילת תרגום מקומית: ${pct}%`));
      const at = new Date().toLocaleString("he-IL", { dateStyle: "short", timeStyle: "short" });
      const limit = aiRouteLimit(config);
      update(limit ? "limited" : "passed", `בדיקה אחרונה עברה (${at}): ${label} החזיר תרגום לדוגמה. ${provider === "classic" ? "המסלול עדיין מיועד לבדיקת דוגמה בלבד בגרסה הזו." : limit || "דוגמה אחת לא מבטיחה שהמודל יוכל לתרגם קובץ שלם."}`);
      renderChainPreview();
    } catch (err) {
      const at = new Date().toLocaleString("he-IL", { dateStyle: "short", timeStyle: "short" });
      update("failed", `בדיקה אחרונה נכשלה (${at}): ${label}. ${describeAiTestError(err)} לא הופעל גיבוי.`);
    } finally { if (aiTestController === ctrl) aiTestController = null; }
  }
  const KEY_AUDIT_STORAGE = "meir_substudio_key_audit_v1";
  let allKeysTestCtrl = null;
  function classifyKeyAuditError(provider, err, isAnon) {
    const kind = String(err?.kind || "");
    const status = Number(err?.status || 0);
    const msg = String(err?.message || err || "");
    const codeTag = [status ? `HTTP ${status}` : "", kind].filter(Boolean).join(" · ");
    if (["ovh_long_quota", "quota", "account_quota", "ratelimit", "classic_wait"].includes(kind)
        || status === 429
        || /429|quota|rate|limit|cooldown|מכסה|מכסת|קירור|המתנה/i.test(msg)) {
      return {
        status: "quota",
        badge: isAnon ? "⏳ מכסה אנונימית מלאה" : "⏳ תקין · במכסה",
        codeTag: codeTag || "quota",
        fix: kind === "ovh_long_quota" || (provider === "ovh" && isAnon)
          ? "המכסה האנונימית של OVH מלאה (לפי הספק). אין מפתח לתקן — עבור למודל/ספק אחר או המתן למועד החידוש המדווח."
          : "המפתח עצמו תקין — רק המכסה הזמנית התמלאה. המתן לחידוש או בחר ספק חינמי אחר בינתיים."
      };
    }
    if (kind === "bad_response" || /לא החזיר דוגמת תרגום תקינה/.test(msg)) {
      return {
        status: "quota",
        badge: "⚠ חיבור תקין · פורמט שגוי",
        codeTag: codeTag || "bad_response",
        fix: "המפתח והחיבור עבדו, אבל המודל הזה לא החזיר פורמט תרגום תקין. נסה לבחור מודל אחר אצל אותו ספק."
      };
    }
    if (kind === "billing") {
      return {
        status: "fail",
        badge: "🚫 מגבלת חיוב",
        codeTag: codeTag || "billing",
        fix: "הספק חסם בגלל מגבלת חיוב/יתרה (AtlasSub לא יעבור למסלול בתשלום). בטל אישור לספק הזה או בדוק אם קיים מסלול חינמי."
      };
    }
    if (provider === "modelscope" && (status === 403 || kind === "auth" || /אישר גישה|permission|access/i.test(msg))) {
      return {
        status: "fail",
        badge: "❌ גישה נדחתה (ModelScope)",
        codeTag: codeTag || "HTTP 403",
        fix: "חשבון ModelScope דורש קישור ואימות מול חשבון Alibaba Cloud, והפקת Access Token חדש לאחר האימות."
      };
    }
    if (status === 403) {
      return {
        status: "fail",
        badge: "❌ אין הרשאה (403)",
        codeTag: codeTag || "HTTP 403",
        fix: "המפתח קיים אבל הספק חסם גישה (הרשאות מודל, אימות חשבון או הגבלת אזור/VPN). בדוק הרשאות בדף המפתחות או נסה מודל אחר."
      };
    }
    if (kind === "auth" || status === 401) {
      return {
        status: "fail",
        badge: "❌ מפתח שגוי/פג",
        codeTag: codeTag || "HTTP 401 · auth",
        fix: "הספק דחה את המפתח עצמו (שגוי, פג או לא הועתק במלואו). הפק מפתח חדש, הדבק ושמור."
      };
    }
    if (kind === "model_gone" || status === 404) {
      return {
        status: "fail",
        badge: "❌ מודל לא זמין",
        codeTag: codeTag || "HTTP 404 · model_gone",
        fix: "המפתח תקף ככל הנראה, אבל המודל הנבחר הוסר או אינו זמין יותר אצל הספק. החלף מודל בקטלוג הספק."
      };
    }
    if (kind === "server" || (status >= 500 && status < 600)) {
      return {
        status: "quota",
        badge: "⚠ תקלת שרת זמנית",
        codeTag: codeTag || "server",
        fix: "זו תקלה בצד השרת של הספק — לא בעיה במפתח שלך. נסה שוב בעוד כמה דקות."
      };
    }
    if (["network", "timeout"].includes(kind) || /timeout|network|failed to fetch|cors|חיבור|רשת/i.test(msg)) {
      return {
        status: "quota",
        badge: "⚠ בעיית רשת/זמן",
        codeTag: codeTag || "network",
        fix: "לא התקבלה תשובה בזמן מהספק (לרוב VPN, אינטרנט או חוסם תוספים). נסה שוב או כבה VPN לבדיקה."
      };
    }
    return {
      status: "fail",
      badge: "❌ בעיה",
      codeTag: codeTag || "unknown",
      fix: `פרטים טכניים: ${msg.slice(0, 140) || "לא התקבלה תשובה תקינה"}. בדוק הגדרות/מפתח אצל הספק.`
    };
  }
  function renderAllKeysAudit(report) {
    const box = $("allApiKeysResult");
    if (!box) return;
    if (!report || !Array.isArray(report.items) || !report.items.length) {
      box.classList.add("hidden");
      box.replaceChildren();
      return;
    }
    box.classList.remove("hidden");
    box.replaceChildren();
    const okCount = report.items.filter((x) => x.status === "ok").length;
    const quotaCount = report.items.filter((x) => x.status === "quota").length;
    const failCount = report.items.filter((x) => x.status === "fail").length;
    const head = document.createElement("div");
    head.className = "all-keys-summary";
    head.textContent = `נבדקו ${report.items.length} ספקים (${report.at || ""}): ✅ ${okCount} תקינים · ⏳ ${quotaCount} במכסה · ❌ ${failCount} עם בעיה`;
    box.appendChild(head);
    for (const item of report.items) {
      const row = document.createElement("div");
      row.className = `all-keys-row ${item.status === "ok" ? "is-ok" : item.status === "quota" ? "is-quota" : "is-fail"}`;
      const rHead = document.createElement("div");
      rHead.className = "all-keys-row-head";
      const title = document.createElement("span");
      title.textContent = `${item.label}${item.masked ? ` (${item.masked})` : ""}`;
      const badge = document.createElement("span");
      badge.className = "all-keys-badge";
      badge.textContent = item.badge || (item.status === "ok" ? `✅ תקין (${item.ms}ms)` : item.status === "quota" ? "⏳ תקין · במכסה" : "❌ בעיה");
      rHead.append(title, badge);
      const det = document.createElement("div");
      det.className = "all-keys-row-detail";
      det.textContent = `${item.codeTag ? `[${item.codeTag}] ` : ""}${item.detail || ""}`;
      row.append(rHead, det);
      if (item.fix) {
        const fixEl = document.createElement("div");
        fixEl.className = "all-keys-row-fix";
        fixEl.textContent = `🛠 איך לתקן: ${item.fix} `;
        const link = item.link || AI_KEY_LINKS?.[item.provider];
        if (link && item.status === "fail" && item.masked !== "אנונימי") {
          const a = document.createElement("a");
          a.href = link;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          a.referrerPolicy = "no-referrer";
          a.className = "all-keys-fix-link";
          a.textContent = "פתח דף מפתחות ↗";
          fixEl.appendChild(a);
        }
        row.appendChild(fixEl);
      }
      box.appendChild(row);
    }
  }
  async function runTestAllSavedApiKeys() {
    const btn = $("btnTestAllApiKeys");
    if (allKeysTestCtrl) {
      allKeysTestCtrl.abort();
      allKeysTestCtrl = null;
      if (btn) btn.textContent = "🔍 בדוק את כל המפתחות השמורים";
      return;
    }
    const settings = loadAiSettings();
    const targets = [];
    for (const provider of AI_CLOUD_PROVIDERS) {
      if (provider === "local" || provider === "classic") continue;
      const creds = listAiCredentials(provider, settings);
      if (!creds.length && provider !== "ovh") continue;
      const activeKey = (settings[`${provider}Key`] && creds.includes(settings[`${provider}Key`]))
        ? settings[`${provider}Key`]
        : (creds[0] || "");
      targets.push({ provider, key: activeKey, masked: activeKey ? maskAiCredential(activeKey) : "אנונימי" });
    }
    if (!targets.length) {
      renderAllKeysAudit({ at: new Date().toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit" }), items: [{ label: "לא נמצאו מפתחות שמורים", masked: "", status: "fail", detail: "הוסף מפתח API אחד לפחות ואז הפעל את הבדיקה." }] });
      return;
    }
    const ctrl = allKeysTestCtrl = new AbortController();
    const items = [];
    const at = new Date().toLocaleString("he-IL", { dateStyle: "short", timeStyle: "short" });
    if (btn) btn.textContent = `⏹ עצור בדיקה (0/${targets.length})`;
    try {
      for (let idx = 0; idx < targets.length; idx++) {
        if (ctrl.signal.aborted) break;
        const { provider, key, masked } = targets[idx];
        if (btn) btn.textContent = `⏹ עצור בדיקה (${idx + 1}/${targets.length}) · ${AI_LABELS[provider] || provider}`;
        const t0 = performance.now();
        let config = null;
        let modelName = "";
        try {
          config = resolveAiConfig(settings, provider);
          if (key) config = { ...config, key };
          modelName = aiModelLabel(config);
          await testAiConnection(config, ctrl.signal);
          items.push({ provider, label: AI_LABELS[provider] || provider, masked, status: "ok", ms: Math.round(performance.now() - t0), detail: `מחובר ופעיל דרך ${modelName}` });
        } catch (err) {
          if (ctrl.signal.aborted) break;
          const cls = classifyKeyAuditError(provider, err, !key);
          const resetMs = err?.resetAtMs || getProviderStatus(provider)?.resetAtMs || 0;
          const resetTxt = resetMs > Date.now() ? ` · חידוש מדווח: ${fmtResetAt(resetMs)}` : "";
          items.push({
            provider,
            label: AI_LABELS[provider] || provider,
            masked,
            status: cls.status,
            badge: cls.badge,
            codeTag: cls.codeTag,
            ms: Math.round(performance.now() - t0),
            detail: `${modelName || AI_LABELS[provider] || provider}: ${describeAiTestError(err)}${resetTxt}`,
            fix: cls.fix,
            link: AI_KEY_LINKS?.[provider] || ""
          });
        }
        renderAllKeysAudit({ at, items });
        if (idx + 1 < targets.length && !ctrl.signal.aborted) {
          await new Promise((r) => setTimeout(r, 350));
        }
      }
      try { localStorage.setItem(KEY_AUDIT_STORAGE, JSON.stringify({ at, items })); } catch {}
    } finally {
      if (allKeysTestCtrl === ctrl) allKeysTestCtrl = null;
      if (btn) btn.textContent = "🔍 בדוק את כל המפתחות השמורים";
    }
  }
  try {
    const savedAudit = JSON.parse(localStorage.getItem(KEY_AUDIT_STORAGE) || "null");
    if (savedAudit?.items?.length) renderAllKeysAudit(savedAudit);
  } catch {}
  $("btnTestAllApiKeys")?.addEventListener("click", () => { void runTestAllSavedApiKeys(); });

  async function runOpenRouterQuotaCheck() {
    if ($("aiProviderQuick").value !== "openrouter") return;
    resetAiTest();
    const key = loadAiSettings().openrouterKey;
    if (!key) return;
    const ctrl = aiTestController = new AbortController();
    const route = selectedAiRoute("openrouter");
    const update = (state, text) => {
      if (ctrl.signal.aborted || route !== selectedAiRoute()) return;
      aiRouteCheck = { state, route, text };
      syncProviderAccess("openrouter");
    };
    if (credentialInput("openrouter").value.trim()) $("aiCredentialStatus").textContent = "המפתח החדש טרם נשמר. נבדק רק המפתח השמור.";
    try {
      update("testing", "בודק מכסה בלבד מול OpenRouter…");
      const quota = await checkOpenRouterQuota(key, ctrl.signal);
      const at = new Date().toLocaleString("he-IL", { dateStyle: "short", timeStyle: "short" });
      update(quota?.remaining === 0 ? "failed" : quota ? "passed" : "", `בדיקת מכסה (${at}): ${describeOpenRouterQuota(quota)} לא נשלח טקסט ולא נבדקה זמינות המודל.`);
    } catch (err) {
      update("failed", `בדיקת המכסה נכשלה. ${describeAiTestError(err)}`);
    } finally { if (aiTestController === ctrl) aiTestController = null; }
  }
  $("btnOpenRouterQuota").onclick = runOpenRouterQuotaCheck;
  $("btnCompareProviderAccess").onclick = () => focusProviderAccess($("aiCompareProvider").value);
  $("aiProviderQuick").onchange = () => {
    resetAiTest();
    $("aiCatalogStatus").textContent = "";
    clearCredentialDrafts();
    $(QUICK_MODEL.search).value = "";
    const chosen = $("aiProviderQuick").value;
    if (chosen === "perplexity") {
      for (const id of Object.values(credentialFieldIds)) $(`${id}Group`).hidden = true;
      $("aiSaveCredentialActions").hidden = true;
      $("aiDirectFreeGroup").hidden = true;
      $("aiCredentialPrivacy").hidden = true;
      $("aiCredentialList").hidden = true;
      $("aiAccessTestSlot").hidden = true;
      $("aiNoKeyTestSlot").hidden = true;
      $("aiQuickModelRow").hidden = true;
      $("aiAccessBadge").textContent = PROVIDER_ACCESS.perplexity.type;
      $("aiAccessBadge").classList.remove("badge-ok");
      $("aiAccessHint").textContent = PROVIDER_ACCESS.perplexity.hint;
      $("aiQuickNotice").textContent = "הספק השמור הפעיל שלך לא השתנה. לשימוש חינמי ב-Perplexity אפשר לגלוש לאתר perplexity.ai.";
      return;
    }
    $("aiQuickModelRow").hidden = false;
    syncQuickAi(saveAiSettings({ provider: chosen, stickyRoute: null })); // manual change ends sticky route
  };
  const clearCredentialDrafts = () => {
    $("aiDirectFreeConfirm").checked = false;
    for (const provider of Object.keys(AI_KEY_LINKS)) credentialInput(provider).value = "";
    $("aiCredentialStatus").textContent = "";
  };
  for (const [provider, id] of Object.entries(credentialFieldIds)) $(id).oninput = (e) => {
    if (isTabKeyProvider(provider)) $("aiDirectFreeConfirm").checked = false;
    $("aiCredentialStatus").textContent = e.target.value.trim() ? "המפתח החדש טרם נשמר. הבדיקה והתרגום ישתמשו רק במפתח השמור." : "";
  };
  $("btnSaveSettings").onclick = () => {
    const provider = $("aiProviderQuick").value;
    const input = credentialInput(provider);
    const key = input?.value.trim();
    if (!key) { $("aiCredentialStatus").textContent = "הדבק מפתח לפני ההוספה."; return; }
    try {
      const settings = loadAiSettings();
      // Validate credential form independently from the selected model field.
      validateAiConfig(resolveAiConfig({ ...settings, [`${provider}Model`]: AI_MODELS[provider][0], [`${provider}Key`]: key }, provider));
      const existing = listAiCredentials(provider, settings);
      if ((isTabKeyProvider(provider) || provider === "ovh" || provider === "huggingface") && !$("aiDirectFreeConfirm").checked)
        throw new Error(provider === "ovh" ? "אשר שאתה מבין שמפתח OVHcloud מחויב לפי טוקנים לפני שמירתו." : provider === "huggingface" ? "אשר שאתה מבין שלחשבונות Hugging Face Free אין קרדיט חינמי לפני שמירת הטוקן." : "אשר שהמפתח שייך למסלול חינמי ללא חיוב לפני ההפעלה.");
      if (existing.includes(key)) {
        input.value = "";
        $("aiCredentialStatus").textContent = "המפתח הזה כבר שמור אצל הספק הזה.";
        return;
      }
      // The added key becomes active, as replacing the single saved key did before.
      const direct = isTabKeyProvider(provider);
      const saved = direct ? setTabAiCredential(provider, key, { confirmFree: true })
        : saveAiSettings({ [`${provider}Keys`]: [key, ...existing], [`${provider}Key`]: key });
      $("aiDirectFreeConfirm").checked = false;
      resetAiTest();
      input.value = "";
      syncProviderAccess(provider, saved);
      renderChainPreview();
      $("aiCredentialStatus").textContent = direct ? `המפתח נשמר בדפדפן הזה${loadAiSettings().syncKeysToCloud ? " ויסונכרן לגיבוי הענן הפרטי שלך" : ""}. הספק עדיין לא בדק אותו; לחץ ״בדוק את המפתח הפעיל במודל הנבחר״.`
        : `המפתח נוסף, נשמר לספק הזה בלבד והוגדר כפעיל (${saved[`${provider}Keys`].length} שמורים). אפשר לבדוק את המודל לפני תרגום.`;
    } catch (err) { $("aiCredentialStatus").textContent = err.message; }
  };
  $("aiCredentialList").onclick = (e) => {
    const el = e.target.closest("button[data-cred-action]");
    if (!el) return;
    const provider = $("aiProviderQuick").value;
    if (!Object.hasOwn(AI_KEY_LINKS, provider)) return;
    const settings = loadAiSettings();
    const keys = listAiCredentials(provider, settings);
    const index = Number(el.dataset.credIndex);
    const key = keys[index];
    if (!key) return;
    if (el.dataset.credAction === "remove") {
      if (!confirm(`להסיר מהמכשיר את המפתח ${maskAiCredential(key)} של ${AI_LABELS[provider]}?`)) return;
      const next = keys.filter((_, i) => i !== index);
      resetAiTest();
      let saved;
      try {
        saved = isTabKeyProvider(provider) ? setTabAiCredential(provider, "")
          : saveAiSettings({ [`${provider}Keys`]: next, [`${provider}Key`]: next[0] || "" });
      } catch (err) { $("aiCredentialStatus").textContent = err.message; return; }
      syncProviderAccess(provider, saved);
      renderChainPreview();
      $("aiCredentialStatus").textContent = key === settings[`${provider}Key`] && next.length
        ? "המפתח הוסר מהמכשיר. מפתח שמור אחר הוגדר כפעיל."
        : "המפתח הוסר מהמכשיר. מפתחות אחרים וספקים אחרים לא השתנו.";
      return;
    }
    resetAiTest();
    if (isTabKeyProvider(provider)) return; // No pool or "make active" action on direct routes.
    const saved = saveAiSettings({ [`${provider}Keys`]: keys, [`${provider}Key`]: key });
    syncProviderAccess(provider, saved);
    renderChainPreview();
    $("aiCredentialStatus").textContent = "המפתח הוגדר כפעיל. הבדיקה והתרגום ישתמשו בו.";
  };
  new MutationObserver(() => {
    if ($("aiTranslateModal").classList.contains("hidden")) {
      clearCredentialDrafts();
      resetAiTest({ keepFinished: true });
      selectedOrderModels.clear();
      $("aiOrderStatus").textContent = "";
    }
  }).observe($("aiTranslateModal"), { attributes: true, attributeFilter: ["class"] });
  window.addEventListener("storage", (event) => {
    if (event.storageArea === localStorage && (!event.key || event.key === "meir_substudio_settings_free_v1" || event.key === GEMINI_LOCAL_KEY || event.key === GROQ_LOCAL_KEY)) {
      resetAiTest();
      if (!$("aiTranslateModal").classList.contains("hidden")) syncQuickAi();
    }
  });
  const saveQuickModel = () => {
    resetAiTest();
    const provider = $("aiProviderQuick").value;
    updateModelNotice(QUICK_MODEL, provider);
    const model = readModelPicker(QUICK_MODEL, provider);
    if (provider !== "local" && model) {
      const settings = loadAiSettings();
      const candidate = resolveAiConfig({ ...settings, [`${provider}Model`]: model }, provider);
      try {
        if (isTabKeyProvider(provider)) {
          if (!AI_MODELS[provider].includes(candidate.model)) return;
        } else validateAiConfig({ ...candidate, key: provider === "pollinations" ? "sk_not_a_request" : provider === "modelscope" ? "not-a-request" : provider === "openrouter" ? "sk-or-v1-not-a-request" : "" });
        saveAiSettings({ provider, [`${provider}Model`]: model, stickyRoute: settings.stickyRoute?.provider === provider && settings.stickyRoute?.model === model ? settings.stickyRoute : null });
      } catch { /* Keep the last valid selection in stored settings. */ }
    }
    renderChainPreview();
  };
  $("aiModelQuick").onchange = saveQuickModel;
  $("aiModelCustom").oninput = saveQuickModel;
  $("aiModelSearch")?.addEventListener("input", () => redrawModelPicker(QUICK_MODEL, $("aiProviderQuick").value, readModelPicker(QUICK_MODEL, $("aiProviderQuick").value), $("aiModelSearch").value));
  $("btnLoadModelsQuick")?.addEventListener("click", () => loadModelCatalog($("aiProviderQuick").value, { force: true }));
  $("aiUseRanked").onchange = (e) => syncQuickAi(saveAiSettings({ rankedMode: e.target.checked }));
  $("btnAiOrderAdd").onclick = () => {
    const settings = loadAiSettings(), provider = $("aiProviderQuick").value;
    const model = provider === "local" ? "" : readModelPicker(QUICK_MODEL, provider);
    const next = sanitizeModelOrder([...settings.modelOrder, { provider, model }]);
    if (next.length === settings.modelOrder.length) {
      $("aiOrderStatus").textContent = settings.modelOrder.length >= MAX_MODEL_ORDER ? "הרשימה הגיעה למגבלת 40 מודלים." : "המודל כבר ברשימה או שהמזהה אינו מתאים למסלול החינמי.";
      return;
    }
    renderModelOrder(saveAiSettings({ modelOrder: next }));
    $("aiOrderStatus").textContent = "המודל נוסף לסוף הרשימה.";
    renderChainPreview();
  };
  $("aiMoreModelsGroups").onclick = (e) => {
    const el = e.target.closest("button[data-more-add-provider]");
    if (!el) return;
    const settings = loadAiSettings();
    const next = sanitizeModelOrder([...settings.modelOrder, { provider: el.dataset.moreAddProvider, model: el.dataset.moreAddModel }]);
    if (next.length === settings.modelOrder.length) {
      $("aiOrderStatus").textContent = settings.modelOrder.length >= MAX_MODEL_ORDER ? "הרשימה הגיעה למגבלת 40 מודלים." : "המודל כבר ברשימה או שהמזהה אינו מתאים למסלול החינמי.";
      return;
    }
    renderModelOrder(saveAiSettings({ modelOrder: next }));
    $("aiOrderStatus").textContent = "המודל נוסף לסוף הרשימה.";
    renderChainPreview();
  };
  $("btnAiOrderReset").onclick = () => {
    if (!confirm("לסדר את המודלים לפי איכות תרגום מאנגלית לעברית, מהטוב ביותר והלאה? ההרצה תתחיל במודל החזק ביותר שיש לו מפתח ומכסה, ותעבור אוטומטית לשאר לפי הסדר. המפתחות והוראות התרגום לא ישתנו.")) return;
    selectedOrderModels.clear();
    approvalTouched.clear(); approvalChoices.clear(); persistApprovals();
    renderModelOrder(saveAiSettings({ modelOrder: DEFAULT_MODEL_ORDER, rankedMode: true, autoFallback: true, crossCloudV182: true, localLast: true }));
    $("aiOrderStatus").textContent = "המודלים סודרו לפי איכות עברית, מהטוב ביותר והלאה. ספקים מוכנים מסומנים מראש ברשימת האישורים.";
    renderChainPreview();
  };
  $("btnAiQualityOrder").onclick = () => $("btnAiOrderReset").click();
  // Refresh measured quotas without consuming translation quota (1.8.54).
  let quotaRefreshBusy = false;
  const refreshQuotasUi = async (automatic = false) => {
    if (quotaRefreshBusy) return;
    quotaRefreshBusy = true;
    const button = $("btnAiRefreshQuotas"), note = $("aiQuotaRefreshNote");
    if (button) button.disabled = true;
    if (note && !automatic) note.textContent = "מרענן מכסות...";
    try {
      await refreshProviderQuotas(loadAiSettings());
      // A provider whose stated reset passed is no longer hard-failed here.
      for (const [provider, failure] of providerFailures)
        if (failure.resetAtMs && failure.resetAtMs <= Date.now()) clearProviderFailure(provider);
      renderApprovalPanel();
      renderStopActions();
      if (note) note.textContent = `מכסות עודכנו ב־${new Date().toLocaleTimeString("he-IL", { timeStyle: "short" })}. ספקים בלי נקודת בדיקת מכסה מתעדכנים מכותרות כל תשובה.`;
    } catch {
      if (note) note.textContent = "רענון המכסות נכשל; הסטטוס האחרון הידוע נשאר מוצג עם זמן המדידה.";
    } finally {
      quotaRefreshBusy = false;
      if (button) button.disabled = false;
    }
  };
  if ($("btnAiRefreshQuotas")) $("btnAiRefreshQuotas").onclick = () => refreshQuotasUi(false);
  // Live countdowns + automatic recheck at the provider-stated return time.
  setInterval(() => {
    const modal = $("aiTranslateModal");
    if (!modal || modal.classList.contains("hidden")) return;
    const now = Date.now();
    let due = false;
    document.querySelectorAll("[data-reset-at]").forEach((el) => {
      const at = Number(el.dataset.resetAt);
      if (at > now) el.textContent = ` ⏳ ${formatCountdown(at - now)}`;
      else due = true;
    });
    if (due) refreshQuotasUi(true);
  }, 30000);
  $("btnAiOrderToTop").onclick = () => moveOrderModelsToTop(loadAiSettings().modelOrder, selectedOrderModels);
  $("btnAiOrderClearSelection").onclick = () => {
    selectedOrderModels.clear();
    const order = loadAiSettings().modelOrder;
    $("aiOrderList").querySelectorAll("input[data-order-select]:checked").forEach((input) => { input.checked = false; });
    updateOrderSelection(order);
    $("aiOrderToolbar").focus({ preventScroll: true });
    $("aiOrderStatus").textContent = "הבחירה נוקתה. סדר המודלים לא השתנה.";
  };
  $("aiOrderList").onchange = (e) => {
    const checkbox = e.target.closest("input[data-order-select]");
    if (!checkbox) return;
    const { orderKey } = checkbox.closest("li").dataset;
    if (checkbox.checked) selectedOrderModels.add(orderKey);
    else selectedOrderModels.delete(orderKey);
    updateOrderSelection(loadAiSettings().modelOrder);
    $("aiOrderStatus").textContent = "";
  };
  $("aiOrderList").onclick = (e) => {
    const el = e.target.closest("button[data-order-action]");
    if (!el) return;
    const action = el.dataset.orderAction, key = el.closest("li").dataset.orderKey;
    const order = loadAiSettings().modelOrder, index = order.findIndex((item) => orderModelKey(item) === key);
    if (index < 0) return;
    if (action === "access") { focusProviderAccess(order[index].provider); return; }
    if (action === "top") { moveOrderModelsToTop(order, new Set([key])); return; }
    let dest = index;
    if (action === "remove") { order.splice(index, 1); dest = Math.min(index, order.length - 1); }
    else {
      dest += action === "up" ? -1 : 1;
      if (!order[dest]) return;
      [order[index], order[dest]] = [order[dest], order[index]];
    }
    renderModelOrder(saveAiSettings({ modelOrder: order }), { index: dest, action });
    $("aiOrderStatus").textContent = action === "remove" ? "המודל הוסר." : `המודל עבר למקום ${dest + 1}.`;
    renderChainPreview();
  };
  // הגדרות מעבר אוטומטי — נשמרות מיד בהגדרות ה-AI ומשתקפות בתצוגת הסדר
  $("aiCheckAutoFallback")?.addEventListener("change", (e) => { saveAiSettings({ autoFallback: e.target.checked }); persistAutosave(false); renderChainPreview(); });
  $("aiCheckSyncKeys")?.addEventListener("change", (e) => {
    saveAiSettings({ syncKeysToCloud: e.target.checked });
    syncProviderAccess($("aiProviderQuick").value);
    $("aiCredentialStatus").textContent = e.target.checked
      ? "מפתחות ה-API יסונכרנו לגיבוי הענן הפרטי שלך (Firebase/Drive) וישוחזרו ממנו."
      : "סנכרון המפתחות לענן כובה. המפתחות נשארים שמורים בדפדפן הזה בלבד ולא ייכללו בגיבויי ענן חדשים.";
  });
  $("aiCheckCrossCloud").addEventListener("change", (e) => {
    saveAiSettings({ crossCloudV182: e.target.checked });
    // Pre-checking is only a default for the approval list; clear explicit
    // choices so the new default is what the user sees and can still edit.
    approvalTouched.clear(); approvalChoices.clear(); persistApprovals();
    renderChainPreview();
  });
  $("aiCheckLocalLast").addEventListener("change", (e) => { saveAiSettings({ localLast: e.target.checked }); persistAutosave(false); renderChainPreview(); });
  // צ'יפ התרגום ברקע
  $("aiBgStatusNextQa")?.addEventListener("click", () => skipToNextStrongQaModel());
$("btnAiQaNextModel")?.addEventListener("click", () => skipToNextStrongQaModel());
$("btnAiQaResetSkips")?.addEventListener("click", () => {
  qaSkippedRoutes.clear();
  syncQaSkipButtons();
  showToast("כל מודלי בקרת האיכות שדולגו הוחזרו למסלול.", "success");
});
$("aiBgStatusOpen")?.addEventListener("click", () => {
    // During QA, פרטים opens the QA view with the live detail; otherwise
    // the AI workspace progress view.
    if (qaLive.active || qaReviewController) {
      openQaModal(); renderQaLive();
    } else openAiWorkspace({ progress: true });
  });
  $("aiBgStatusStop")?.addEventListener("click", () => {
    // Stop whatever is actually running: translation and/or QA review.
    state.aiAbortCtrl?.abort();
    state.singleAiController?.abort?.();
    if (qaReviewController) { qaReviewController.abort(); qaLiveEvent("⏹ בקרת האיכות הופסקה מהחלון הצף; מה שנבדק נשמר, והתור נשאר להמשך."); }
  });
  $("aiBgStatusDismiss")?.addEventListener("click", () => renderCornerSubtitleStatus());
  $("aiBgStatusResume")?.addEventListener("click", () => {
    $("aiBgStatusResume").classList.add("hidden");
    if (missingAiCues().length) void runBatchAiTranslation({ resume: true });
    else void runQaButton();
  });
  // Revert confirmed AI translations only; never overwrite someone's manual subtitle edits.
  $("btnRestoreRomaji")?.addEventListener("click", () => {
    if (state.aiAbortCtrl || state.singleAiController || comparisonController) return showToast("המתן לסיום פעולת התרגום לפני השחזור.");
    const preserved = findPreservedRomaji(state.cues, getQaOptions());
    const restorable = state.cues.filter((c) => c.id !== state.editingCueId && !state.editorDrafts.has(c.id) &&
      preserved.has(c) && hasAiTranslation(c) &&
      c.aiTranslation.before === (c.ass?.plain || c.original));
    if (!restorable.length) return showToast("לא נמצאו שורות רומאג'י עם תרגום AI שמור שאפשר לשחזר בלי לדרוס עריכה ידנית.", "info");
    pushUndo();
    restorable.forEach(removeAiTranslation);
    persistAutosave(true);
    refreshAllViews();
    showToast(`↩️ שוחזרו ${restorable.length} שורות רומאג'י למקור. אפשר לבטל את השחזור.`, "success");
  });
  $("aiContextGenre")?.addEventListener("change", renderDrawerList);
  $("aiGlossaryInput")?.addEventListener("change", renderDrawerList);
  $("btnQuickAiTest").onclick = runAiTest;

  // Repair a project from its original source without replacing existing translations or editing them in place.
  const recoveryBusy = () => state.aiAbortCtrl || state.singleAiController || comparisonController || state.isMuxing;
  $("btnRecoverAssLines").onclick = () => {
    if (recoveryBusy()) return showToast("עצור את הפעולה הנוכחית לפני שחזור שורות.");
    if (!state.assDoc || !state.cues.length) return showToast("שחזור זמין בפרויקט שמקורו בקובץ ASS/SSA.");
    $("fileInputRecoverAss").click();
  };
  let recoveryReadId = 0;
  $("fileInputRecoverAss").onchange = async (event) => {
    const input = event.currentTarget, file = input.files?.[0];
    input.value = "";
    if (!file || recoveryBusy() || !state.assDoc) return;
    const capturedDoc = state.assDoc, loadRevision = subLoadRevision, readId = ++recoveryReadId;
    const stillCurrent = () => state.assDoc === capturedDoc && readId === recoveryReadId && loadRevision === subLoadRevision && !recoveryBusy();
    try {
      const source = parseAssDocument(await readSubtitleFileSmart(file));
      if (!stillCurrent()) return showToast("הפרויקט השתנה. בחר שוב את קובץ המקור.");
      const { missing, matched, total } = findMissingAssDialogue(source, committedCues());
      const cols = (doc) => doc.eventCols.map((c) => c.trim().toLowerCase().replace(/^actor$/, "name")).join(",");
      if (!total || matched < Math.min(3, total) || matched / total < .80 || cols(source) !== cols(capturedDoc) || source.playResY !== capturedDoc.playResY) {
        return showToast("אין מספיק התאמות לפרויקט הזה. בחר את אותה רצועת ASS שממנה נוצר הפרויקט, עם התזמון המקורי.");
      }
      if (!missing.length) return showToast("לא נמצאו שורות דיבור באנגלית שחסרות ביחס למקור.", "info");
      $("utilModalTitle").textContent = "שחזור שורות חסרות מהמקור";
      $("utilModalBody").innerHTML = `
        <p class="small-note muted">${matched} מתוך ${total} שורות באנגלית תואמות למקור. סמן רק את השורות שהתכוונת להחזיר. שורות קיימות, תרגומים וטיוטות לא יידרסו.</p>
        <div class="ass-recovery-list">${missing.map((cue, i) => `
          <label class="ass-recovery-row"><input type="checkbox" data-recover-ass="${i}"><span>
            <small dir="ltr">${formatSrtTime(cue.start)} – ${formatSrtTime(cue.end)}</small>
            <b dir="auto">${escapeHtml(cue.original)}</b></span></label>`).join("")}</div>`;
      $("btnUtilApply").onclick = () => {
        if (!stillCurrent()) { setUtilityVisible(false); return showToast("הפרויקט השתנה; לא שוחזרו שורות."); }
        const presentNow = new Set(findMissingAssDialogue(source, committedCues()).missing);
        const chosen = Array.from($("utilModalBody").querySelectorAll("[data-recover-ass]:checked"))
          .map((el) => missing[Number(el.dataset.recoverAss)]).filter((cue) => presentNow.has(cue));
        if (!chosen.length) return showToast("סמן לפחות שורה אחת שעדיין חסרה.");
        pushUndo();
        state.cues = [...state.cues, ...chosen].sort((a, b) => a.start - b.start);
        persistAutosave(true);
        refreshAllViews();
        setUtilityVisible(false);
        showToast(`נוספו ${chosen.length} שורות מהמקור. אפשר לבחור «המשך שורות חסרות» לתרגום.`, "success");
      };
      setUtilityVisible(true);
    } catch { showToast("לא ניתן לקרוא את קובץ ה-ASS שנבחר.", "error"); }
  };

  // The existing timing/replace entries now lead to a review rather than an immediate write.
  const groupBusy = () => state.aiAbortCtrl || state.singleAiController || state.isMuxing;
  const writeGroup = (patches, apply) => {
    pushUndo();
    for (const [c, patch] of patches) apply(c, patch);
    persistAutosave(true);
    refreshAllViews();
    setUtilityVisible(false);
    showToast(`עודכנו ${patches.length} שורות. אפשר לבטל את הפעולה.`, 'success');
  };
  $('btnGroupSelect').onclick = () => { groupMode = !groupMode; if (!groupMode) groupIds.clear(); renderDrawerList(); };
  $('btnGroupClear').onclick = () => { groupIds.clear(); renderDrawerList(); };
  $('btnGroupFrom').onclick = () => {
    const from = state.cues.findIndex(c => groupIds.has(c.id));
    if (groupIds.size !== 1 || from < 0) return;
    for (const cue of state.cues.slice(from)) groupIds.add(cue.id);
    renderDrawerList();
  };
  const reviewGroup = ({title, form, plan, apply, afterOpen}) => {
    if (groupBusy()) return showToast('סיים את העריכה או הפעולה הפעילה לפני שינוי בקבוצה.');
    const body = $('utilModalBody'), main = $('btnUtilApply');
    const project = state.projectId;
    // Numeric row references and selections are fixed to this exact source state.
    const initial = JSON.stringify(state.cues);
    let proposed = null;
    const fresh = () => !groupBusy() && project === state.projectId && initial === JSON.stringify(state.cues);
    $('utilModalTitle').textContent = title;
    body.innerHTML = `<div class="group-form">${form}<div class="btn-row"><button type="button" id="groupReview" class="btn btn-xs btn-glass">הצג תצוגה מקדימה</button></div>
      <p id="groupNotice" class="small-note" role="status"></p><div id="groupPreview" class="group-preview" hidden></div></div>`;
    main.onclick = () => {
      if (!fresh()) return showToast('הפרויקט השתנה. פתח מחדש כדי לבדוק את השינויים.');
      if (!proposed) return showToast('בדוק קודם תצוגה מקדימה.');
      const choices = new Set([...body.querySelectorAll('[data-group-apply]:checked')].map(x => Number(x.dataset.groupApply)));
      const patches = proposed.map((r, i) => [state.cues[r.index], r.patch, i]).filter(r => choices.has(r[2]));
      if (!patches.length) return showToast('לא נבחרו שינויים להחלה.');
      writeGroup(patches, apply);
    };
    const note = $('groupNotice'), host = $('groupPreview');
    const invalidate = () => { proposed = null; main.disabled = true; host.hidden = true; host.replaceChildren(); note.textContent = ''; };
    invalidate();
    for (const control of body.querySelectorAll('input, select')) control.addEventListener('input', invalidate);
    $('groupReview').onclick = () => {
      invalidate();
      if (!fresh()) { note.textContent = 'הפרויקט השתנה. פתח את הכלי מחדש לפני עריכה.'; return; }
      try {
        const {rows, skipped = 0} = plan();
        proposed = rows;
        note.textContent = `${rows.length} שינויים לבדיקה${skipped ? ` • ${skipped} שורות מוגנות לא ישתנו` : ''}.`;
        for (const [i, r] of rows.entries()) {
          const label = document.createElement('label');
          const dir = r.time ? 'ltr' : 'auto';
          label.innerHTML = `<input type="checkbox" data-group-apply="${i}" checked aria-label="החל שינוי בשורה ${r.index + 1}"><b>#${r.index + 1}</b><span class="before-after"><span><small>לפני</small><span dir="${dir}">${escapeHtml(r.before)}</span></span><span><small>אחרי</small><span dir="${dir}">${escapeHtml(r.after)}</span></span></span>`;
          host.append(label);
        }
        host.hidden = !rows.length;
        main.disabled = !rows.length;
        if (rows.length) note.scrollIntoView({block:"start", behavior:"instant"});
      } catch (error) { note.textContent = error.message; }
    };
    setUtilityVisible(true);
    afterOpen?.({body, invalidate, fresh});
  };
  const scopeHtml = () => `<div class="form-grid-2">
    <label>אילו שורות <select id="groupScope" class="input-glass">
      ${groupIds.size ? '<option value="selected">השורות שסומנו</option>' : ''}<option value="all">כל השורות</option>
      <option value="range">טווח לפי מספרי שורות</option><option value="tail">משורה מסוימת עד הסוף</option></select></label>
    <div id="groupRange" class="form-grid-2" hidden>
      <label>משורה <input id="groupLow" type="number" class="input-glass" min="1" step="1" value="1"></label>
      <label id="groupHighLabel">עד שורה <input id="groupHigh" type="number" class="input-glass" min="1" step="1" value="${state.cues.length}"></label>
    </div></div>`;
  const readRow = (id) => {
    const idx = Number($(id).value) - 1;
    if (!Number.isInteger(idx) || idx < 0 || idx >= state.cues.length) throw new Error('בחר מספר שורה שקיים בפרויקט.');
    return idx;
  };
  const bindScope = () => {
    const mode = $('groupScope');
    const sync = () => { $('groupRange').hidden = !['range', 'tail'].includes(mode.value); $('groupHighLabel').hidden = mode.value !== 'range'; };
    mode.onchange = sync; sync();
  };
  const groupScope = () => {
    const mode = $('groupScope').value;
    let lo = 0, hi = state.cues.length - 1;
    if (mode === 'range' || mode === 'tail') lo = readRow('groupLow');
    if (mode === 'range') hi = readRow('groupHigh');
    if (hi < lo) throw new Error('השורה האחרונה בטווח קודמת לראשונה.');
    return state.cues.flatMap((cue, index) => index >= lo && index <= hi && (mode !== 'selected' || groupIds.has(cue.id)) ? [{cue, index}] : []);
  };
  const protect = (c, kind) => state.editingCueId === c.id || state.editorDrafts.has(c.id) || protectedCue(c, kind, state.assDoc?.playResY);
  let suspendedTiming = null;
  $('btnDrawerShiftTime').onclick = () => {
    if (!state.cues.length) return showToast('טען כתוביות כדי לסנכרן זמנים.');
    if (suspendedTiming?.fresh() && $('utilModalBody').contains(suspendedTiming.node)) {
      setUtilityVisible(true); suspendedTiming.invalidate(); suspendedTiming = null; return;
    }
    suspendedTiming = null;
    reviewGroup({title: 'סנכרון תזמון של כתוביות', form: `${scopeHtml()}
      <label>שיטת סנכרון <select id="timingMethod" class="input-glass"><option value="shift">הזזה קבועה</option><option value="drift">תיקון פער משתנה לפי שתי נקודות</option></select></label>
      <div id="groupShiftControls" class="group-form">
        <label>הזזה במילישניות (חיובי = איחור, שלילי = הקדמה)<input type="number" id="utilShiftMs" dir="ltr" class="input-glass" value="0" step="1"></label>
        <button type="button" id="btnUtilSyncFirstToNow" class="btn btn-xs btn-glass" ${state.videoFile ? '' : 'disabled'}>סנכרן את תחילת השורה הראשונה בטווח לנקודת הנגן</button>
      </div>
      <div id="groupDriftControls" class="group-form" hidden>
        <p class="small-note muted">לכל נקודה בחר מספר שורה וזמן התחלה רצוי בנגן. כדאי לבחור שתי שורות רחוקות זו מזו.</p>
        ${['A', 'B'].map((key, i) => `<div class="form-grid-2">
          <label>שורה לנקודה ${i + 1}<input id="drift${key}Row" class="input-glass" type="number" min="1" step="1" value="${i ? state.cues.length : 1}"></label>
          <label>זמן רצוי לנקודה ${i + 1} (שניות או 00:00:00,000)<input id="drift${key}Time" class="input-glass" dir="ltr" placeholder="00:00:00,000"></label>
          <button type="button" class="btn btn-xs btn-glass" data-drift-now="${key}" ${state.videoFile ? '' : 'disabled'}>קח את נקודת הנגן כעת (${i + 1})</button></div>`).join('')}
      </div>
      ${state.videoFile ? '<button type="button" id="groupBackToVideo" class="btn btn-xs btn-glass">חזור לנגן לבחירת רגע (הטווח יישמר)</button>' : ''}
      <p class="small-note muted">קריוקי, אפקטים, מיקום מוגן וטיוטות פתוחות אינם משתנים. בדוק את כל הזמנים לפני החלה.</p>`,
      plan: () => {
        const scope = groupScope(), method = $('timingMethod').value;
        let convert;
        if (method === 'shift') {
          const delta = Number($('utilShiftMs').value) / 1000;
          if (!$('utilShiftMs').value.trim() || !Number.isFinite(delta)) throw new Error('הקלד מספר מילישניות תקין.');
          convert = n => n + delta;
        } else {
          const point = key => {
            const row = state.cues[readRow(`drift${key}Row`)];
            if (protect(row, 'time')) throw new Error('בחר שורות ייחוס רגילות, ללא קריוקי או אפקט.');
            return {from: row.start, to: readOveQaTime($(`drift${key}Time`))};
          };
          convert = timingTransform(point('A'), point('B'));
        }
        const rows = []; let skipped = 0;
        for (const {cue, index} of scope) {
          if (protect(cue, 'time')) { skipped++; continue; }
          let patch;
          try { patch = timingPatch(cue, convert(cue.start), convert(cue.end)); }
          catch (e) { throw new Error(`שורה ${index + 1}: ${e.message}`); }
          if (patch.start !== cue.start || patch.end !== cue.end) rows.push({index, patch, time:true,
            before: `${formatSrtTime(cue.start)} → ${formatSrtTime(cue.end)}`, after: `${formatSrtTime(patch.start)} → ${formatSrtTime(patch.end)}`});
        }
        return {rows, skipped};
      }, apply: (cue, patch) => { Object.assign(cue, patch); },
      afterOpen: ({body, invalidate, fresh}) => {
        bindScope();
        $('timingMethod').onchange = () => {
          $('groupShiftControls').hidden = $('timingMethod').value !== 'shift';
          $('groupDriftControls').hidden = $('timingMethod').value !== 'drift';
        };
        $('btnUtilSyncFirstToNow').onclick = () => {
          try {
            const first = groupScope().find(({cue}) => !protect(cue, 'time'));
            if (!first || video.readyState < 1) return showToast('צריך סרטון טעון ושורה רגילה בטווח.');
            $('utilShiftMs').value = String(Math.round((video.currentTime - first.cue.start) * 1000)); invalidate();
          } catch (e) { showToast(e.message); }
        };
        for (const button of body.querySelectorAll('[data-drift-now]')) button.onclick = () => {
          if (video.readyState < 1) return showToast('המתן לטעינת הסרטון.');
          $(`drift${button.dataset.driftNow}Time`).value = formatSrtTime(video.currentTime); invalidate();
        };
        if ($('groupBackToVideo')) $('groupBackToVideo').onclick = () => {
          suspendedTiming = {node: $('groupReview'), fresh, invalidate}; setUtilityVisible(false);
        };
      }
    });
  };

  $('btnDrawerFindReplace').onclick = () => {
    reviewGroup({title: 'חיפוש והחלפה בכתוביות', form: `${scopeHtml()}
      <p class="small-note muted">ההחלפה משנה רק את הטקסט הנערך, לא את שדה המקור. שורות מעוצבות או עם אפקטים נשארות ללא שינוי.</p>
      <label>חפש טקסט <input id="utilFindTxt" maxlength="2000" class="input-glass" dir="auto"></label>
      <label>החלף ב- <input id="utilRepTxt" maxlength="2000" class="input-glass" dir="auto"></label>
      <label class="toggle-card"><input id="utilCaseInsensitive" type="checkbox" checked><span>התעלם מהבדל בין אותיות גדולות לקטנות</span></label>`,
      plan: () => {
        const replace = textReplacement($('utilFindTxt').value, $('utilRepTxt').value, $('utilCaseInsensitive').checked);
        const rows = []; let skipped = 0;
        for (const {cue, index} of groupScope()) {
          const next = replace(cue);
          if (next === cue.text) continue;
          if (protect(cue, 'text')) { skipped++; continue; }
          if (next.length > 20000) throw new Error('תוצאת ההחלפה ארוכה מדי.');
          rows.push({index, patch: next, before: cue.text, after: next});
        }
        return {rows, skipped};
      }, apply: setManualCueText, afterOpen: bindScope});
  };

  $('btnGroupStyle').onclick = () => {
    const selection = state.cues.flatMap((cue, index) => groupIds.has(cue.id) ? [{cue, index}] : []);
    const sources = selection.filter(({cue}) => !protect(cue, 'style'));
    if (!sources.length) return showToast('אין שורת מקור שאפשר להעתיק ממנה עיצוב בבחירה.');
    const label = s => [s.bold && 'מודגש', s.italic && 'נטוי', s.underline && 'קו תחתון', s.color, s.align !== 2 && `יישור ${s.align}`, s.rotate && `${s.rotate}°`].filter(Boolean).join(' • ') || 'ללא עיצוב נוסף';
    reviewGroup({title: 'העתקת עיצוב לשורות שנבחרו', form: `
      <label>שורת מקור <select id="groupStyleSource" class="input-glass">${sources.map(({cue, index}) => `<option value="${index}">#${index + 1} ${escapeHtml(cue.text.slice(0, 70))}</option>`).join('')}</select></label>
      <p class="small-note muted">מעתיק עיצוב שורה בלבד. לא מעתיק טקסט, מיקום שנגרר, רקע, אפקטים או זמנים.</p>`,
      plan: () => {
        const source = Number($('groupStyleSource').value), style = copyStyle(state.cues[source]);
        const rows = []; let skipped = 0;
        for (const {cue, index} of selection) {
          if (source === index) continue;
          if (protect(cue, 'style')) { skipped++; continue; }
          const current = copyStyle(cue);
          if (JSON.stringify(current) !== JSON.stringify(style)) rows.push({index, patch: style, before: label(current), after: label(style)});
        }
        return {rows, skipped};
      }, apply: (cue, style) => { cue.style = {...cue.style, ...style}; }});
  };

  // Undo / Redo
  $("btnUndo").onclick = undo;
  $("btnRedo").onclick = redo;

  // מודאלים: AI, QA, ייצוא והגדרות
  function openAiWorkspace({ progress = false } = {}) {
    syncQuickAi();
    $("aiTranslateModal").classList.remove("hidden");
    $("aiWorkspaceBody").scrollTop = 0;
    if (progress && !$("aiProgressBox").classList.contains("hidden")) $("aiProgressBox").scrollIntoView({ block: "start" });
    $("aiTranslateModal").querySelector("[data-close-modal]").focus({ preventScroll: true });
  }
  $("btnOpenAiModal").onclick = () => openAiWorkspace();
  $("aiTranslateModal").querySelectorAll("[data-ai-jump]").forEach((button) => {
    button.onclick = () => {
      const section = $(button.dataset.aiJump);
      if ("open" in section) section.open = true;
      section.scrollIntoView({ block: "start" });
      (section.querySelector("summary") || section.querySelector("select, button, input") || section).focus({ preventScroll: true });
    };
  });
  $("btnSettingsOpenAi").onclick = () => {
    $("settingsModal").classList.add("hidden");
    openAiWorkspace();
  };
  $("btnPrepareAiCompare").onclick = prepareQualityComparison;
  $("btnRunAiCompare").onclick = runQualityComparison;
  $("btnStopAiCompare").onclick = () => comparisonController?.abort();
  const fillComparisonModels = () => {
    const provider = $("aiCompareProvider").value;
    $("aiCompareModelsList").replaceChildren(...(AI_MODELS[provider] || []).map((id) => new Option(id, id)));
    $("aiCompareModel").value = "";
  };
  $("aiCompareProvider").onchange = fillComparisonModels;
  fillComparisonModels();
  $("btnResetAiTranslation").onclick = resetAiTranslations;
  $("btnAiStartRun").onclick = () => runBatchAiTranslation();
  $("btnAiResumeRun").onclick = () => runBatchAiTranslation({ resume: true });
  $("btnAiPrimaryAction").onclick = () => runBatchAiTranslation({ resume: primaryActionMode === "resume" });
  $("btnAiRestartCopy").onclick = () => runRestartCopy($("aiRestartShareTranslated").checked);
  $("btnAiCancelRun").onclick = () => { state.aiAbortCtrl?.abort(); showToast("⏹ התרגום נעצר", "info"); };

  const launchQa = (fromExport) => {
    $("qaModal").dataset.fromExport = fromExport ? "yes" : "no";
    if (fromExport) $("exportModal").classList.add("hidden");
    openQaModal();
    $("qaModal").querySelector("[data-close-modal]").focus({ preventScroll: true });
  };
  $("btnOpenQaModal").onclick = () => launchQa(false);
  if ($("btnQaReviewProject")) $("btnQaReviewProject").onclick = runQaButton;
  if ($("btnAiQaReview")) $("btnAiQaReview").onclick = runQaButton;
  if ($("aiCheckQaReview")) $("aiCheckQaReview").onchange = (e) => { saveAiSettings({ qaAutoReview: e.target.checked }); persistAutosave(false); };
  $("btnQaFromExport").onclick = () => launchQa(true);
  $("btnQaBackToExport").onclick = () => {
    rememberQaPosition();
    $("qaModal").classList.add("hidden");
    $("btnOpenExportModal").click();
    $("btnQaFromExport").focus();
  };
  $("qaIssueFilter").onchange = (event) => { qaState.filter = event.target.value; renderQaResults(); rememberQaPosition(); };
  for (const [kind,id] of [["overlap","btnQaFixOverlaps"],["punctuation","btnQaFixPunct"],["width","btnQaWrapLines"]]) {
    $(id).onclick = (event) => showQaPreview(kind, null, event.currentTarget);
  }
  $("btnQaFixAll").onclick = (event) => showQaPreview("all", null, event.currentTarget);
  $("btnQaToggleAll").onclick = () => {
    const draft = qaState?.draft;
    if (!draft) return;
    if (draft.choices.size === draft.proposals.length) draft.choices.clear(); else draft.proposals.forEach((_, i) => draft.choices.add(i));
    renderQaPreview();
  };
  $("btnQaApplyFixes").onclick = applyQaPreview;
  $("btnQaCancelFixes").onclick = cancelQaPreview;
  $("btnQaUndoFix").onclick = () => {
    if (state.undoStack.at(-1) !== lastQaUndo) return syncQaUndo();
    if (state.aiAbortCtrl || state.singleAiController) return setQaNotice('המתן לסיום התרגום או עצור אותו לפני ביטול הפעולה.', 'info');
    rememberQaPosition();
    undo(); persistAutosave(true); openQaModal();
    setQaNotice('תיקון בקרת האיכות בוטל.');
    restoreQaPosition();
    $("qaModal").querySelector("[data-close-modal]").focus({ preventScroll: true });
  };

  $("btnOpenExportModal").onclick = () => { renderExportModalState(); $("exportModal").classList.remove("hidden"); };
  $("mkvIncludeOrigEn").onchange = renderExportModalState;
  $("mkvSubFormatSel").onchange = updateSubtitleStyleLabels;
  $("btnEditExportStyle").onclick = () => {
    $("exportModal").classList.add("hidden");
    $("quickAssTypography").value = "custom";
    $("quickAssTypography").onchange();
    $("globalFontSize").focus();
    $("subtitleStyleControls").scrollIntoView({ block: "nearest" });
  };
  $("mkvDefaultAudioSel").onchange = (e) => { e.currentTarget.dataset.changed = "yes"; };

  const profile = $("expAssTypography"), legacyRtl = $("expAssLegacyRtl");
  const exportOptions = () => ({cleanRomaji: $('expCleanRomaji').checked, fixRtl: $('expFixRtlMarks').checked,
    muxFormat: $('mkvSubFormatSel').value, includeOrigEn: $('mkvIncludeOrigEn').checked});
  const applyExportOptions = (prefs = {}) => {
    $('expCleanRomaji').checked = prefs.cleanRomaji === true;
    $('expFixRtlMarks').checked = prefs.fixRtl !== false;
    $('mkvSubFormatSel').value = prefs.muxFormat === 'srt' ? 'srt' : 'ass';
    $('mkvIncludeOrigEn').checked = prefs.includeOrigEn !== false;
  };
  const saveExportOptions = () => {
    try { localStorage.setItem(EXPORT_PREFS_KEY, JSON.stringify(exportOptions())); } catch {}
    firebaseSync?.dirty();
  };
  try { applyExportOptions(JSON.parse(localStorage.getItem(EXPORT_PREFS_KEY) || '{}') || {}); } catch {}
  $('expCleanRomaji').onchange = () => { saveExportOptions(); renderActiveSubtitleOnVideo(); };
  for (const id of ['expFixRtlMarks','mkvSubFormatSel','mkvIncludeOrigEn']) $(id).addEventListener('change', saveExportOptions);
  let fontSelection = 0;
  $("fileAssPreviewFonts").onchange = async (event) => {
    const selection = ++fontSelection;
    const input = event.currentTarget;
    const files = [...input.files];
    input.value = "";
    if (!files.length) return;
    try {
      if (files.length > 16 || files.reduce((n, file) => n + file.size, 0) > 24 * 1024 * 1024) throw new Error();
      const fonts = await Promise.all(files.map(async (file) => new Uint8Array(await file.arrayBuffer())));
      if (!fonts.every(isSupportedFontBytes)) throw new Error();
      if (selection !== fontSelection) return;
      applyLocalPreviewFonts(fonts, `נטענו ${fonts.length} קובצי גופן. נשמרו לתצוגה. אם הפעלת גיבוי Firebase הם נכללים בו, אך לא בכתוביות המיוצאות.`);
    } catch {
      if (selection === fontSelection) setPreviewFontStatus("לא נטענו גופנים. בחר עד 16 קובצי גופן תקינים, עד 24 MB בסך הכול.");
    }
  };
  const installedFontsBtn = $("btnUseInstalledFonts");
  if (installedFontsBtn) {
    if (typeof window.queryLocalFonts !== "function") {
      installedFontsBtn.hidden = true;
    } else {
      installedFontsBtn.onclick = async () => {
        // Local Font Access: uses the Narkisim copy already installed on this
        // computer (a licensed Windows system font). Nothing is uploaded,
        // bundled or sent; the bytes stay in this browser on this device.
        try {
          const metas = await window.queryLocalFonts();
          const matches = metas.filter((meta) => /narkisim/i.test([meta.family, meta.fullName, meta.postscriptName].filter(Boolean).join(" ")));
          const unique = [...new Map(matches.map((meta) => [meta.postscriptName || meta.fullName || meta.family, meta])).values()];
          if (!unique.length) {
            setPreviewFontStatus("לא נמצא Narkisim בין הגופנים המותקנים במחשב זה. אפשר להתקין אותו במערכת או לטעון קובץ גופן מקורי.");
            return;
          }
          const fonts = [];
          for (const meta of unique.slice(0, 16)) fonts.push(new Uint8Array(await (await meta.blob()).arrayBuffer()));
          if (!fonts.length || !fonts.every(isSupportedFontBytes) || fonts.reduce((n, b) => n + b.length, 0) > 24 * 1024 * 1024) throw new Error("unsupported");
          applyLocalPreviewFonts(fonts, `נמצאו ונטענו ${fonts.length} גופני Narkisim מהמחשב. נשמרו לתצוגה. אם הפעלת גיבוי Firebase הם נכללים בו, אך לא בכתוביות המיוצאות.`);
        } catch (err) {
          setPreviewFontStatus(err?.name === "NotAllowedError"
            ? "הגישה לגופנים המותקנים לא אושרה. אשר בדפדפן, או טען קובץ גופן מקומי."
            : "הדפדפן לא איפשר לקרוא את הגופנים המותקנים. אפשר לטעון קובץ גופן מקומי.");
        }
      };
    }
  }
  const clearFontsBtn = $("btnClearPreviewFonts");
  if (clearFontsBtn) {
    clearFontsBtn.onclick = async () => {
      fontSelection++;
      localAssFonts = [];
      try { await clearPreviewFonts(); } catch {}
      firebaseSync?.dirty();
      syncPreviewFonts();
      setPreviewFontStatus("הגופנים שנטענו הוסרו מהמכשיר. גופנים שמגיעים מקובץ ASS או מגיבוי פרויקט לא הושפעו.");
      renderActiveSubtitleOnVideo();
    };
  }
  try {
    profile.value = assTemplateMode(localStorage.getItem(ASS_TEMPLATE_KEY) ?? "custom");
    legacyRtl.checked = localStorage.getItem(ASS_LEGACY_RTL_KEY) === "true";
  } catch {}
  profile.onchange = () => {
    $("quickAssTypography").value = selectedAssTypography();
    updateSubtitleStyleLabels();
    try { localStorage.setItem(ASS_TEMPLATE_KEY, selectedAssTypography()); } catch {}
    if (!firebaseRestoring) firebaseSync?.dirty();
    syncFontAvailability();
    syncPlaybackFontStatus();
    renderActiveSubtitleOnVideo();
  };
  $("quickAssTypography").value = selectedAssTypography();
  $("quickAssTypography").onchange = () => { profile.value = $("quickAssTypography").value; profile.onchange(); };
  $("btnRecommendedSubtitleStyle").onclick = () => {
    state.globalStyle = { ...DEFAULT_SUBTITLE_STYLE };
    $("quickAssTypography").value = "custom";
    applyGlobalStyleToInputs();
    $("quickAssTypography").onchange();
    persistAutosave(true);
  };
  updateSubtitleStyleLabels();
  syncFontAvailability();
  legacyRtl.onchange = () => {
    try { localStorage.setItem(ASS_LEGACY_RTL_KEY, String(legacyRtl.checked)); } catch {}
    firebaseSync?.dirty();
  };
  $("btnExportAss").onclick = () => {
    if (!state.cues.length) return showToast("אין כתוביות לייצוא", "error");
    const outName = `${$("expBaseName").value.trim() || "subtitles_he"}.ass`;
    triggerBlobDownload(getMainSubExportPayload("ass"), outName, "text/plain;charset=utf-8");
    saveCurrentProjectToPrevBibles({ exported: true, exportedName: state.subFileName || outName });
    showToast("🎨 קובץ ASS מעוצב הורד ונשמר כבסיס עקביות לפרק הבא!", "success");
  };
  $("btnExportSrt").onclick = () => {
    if (!state.cues.length) return showToast("אין כתוביות לייצוא", "error");
    const outName = `${$("expBaseName").value.trim() || "subtitles_he"}.srt`;
    triggerBlobDownload("\uFEFF" + getMainSubExportPayload("srt"), outName, "text/plain;charset=utf-8");
    saveCurrentProjectToPrevBibles({ exported: true, exportedName: state.subFileName || outName });
    showToast("📄 קובץ SRT עברי תקני הורד ונשמר כבסיס עקביות לפרק הבא!", "success");
  };
  $("btnExportVtt").onclick = () => {
    if (!state.cues.length) return showToast("אין כתוביות לייצוא", "error");
    const outName = `${$("expBaseName").value.trim() || "subtitles_he"}.vtt`;
    triggerBlobDownload(getMainSubExportPayload("vtt"), outName, "text/vtt;charset=utf-8");
    saveCurrentProjectToPrevBibles({ exported: true, exportedName: state.subFileName || outName });
    showToast("🌐 קובץ VTT הורד ונשמר כבסיס עקביות לפרק הבא!", "success");
  };

  const buildMkvOpts = () => {
    const ext = $("mkvSubFormatSel").value || "ass";
    const includeEn = $("mkvIncludeOrigEn").checked && state.cues.some((c) => c.original);
    return {
      videoFile: state.videoFile,
      videoFileName: state.videoFile?.name || "movie.mkv",
      mainSubContent: getMainSubExportPayload(ext),
      mainSubExt: ext,
      origEnSubContent: includeEn ? exportToSrt(state.cues, { useOriginal: true, fixRtlMarks: false }) : "",
      extraSubTracks: state.extraSubTracks,
      existingTracks: state.videoTracks,
      defaultSubChoice: $("mkvDefaultSubSel").value || "new_he",
      defaultAudioChoice: $("mkvDefaultAudioSel").value || "keep",
      outputBaseName: $("expBaseName").value.trim() || "video_HE"
    };
  };

  $("btnMuxBrowserMkv").onclick = async () => {
    if (!state.cues.length || !state.videoFile) return showToast("יש לטעון גם וידאו וגם כתוביות", "error");
    if (state.isMuxing) return;
    state.isMuxing = true;
    $("mkvMuxProgressBox").classList.remove("hidden");
    $("btnMuxBrowserMkv").disabled = true;
    setBusy(true);
    try {
      await muxMkvInBrowser({
        ...buildMkvOpts(),
        onProgress: (pct, msg) => {
          $("mkvMuxPctLbl").textContent = `${pct}%`;
          $("mkvMuxFill").style.width = `${pct}%`;
          $("mkvMuxStatusLbl").textContent = msg;
        }
      });
      showToast("🎉 רצועות הכתוביות נבדקו. ההורדה נשלחה לדפדפן.", "success");
    } catch (err) {
      $("mkvMuxPctLbl").textContent = "";
      $("mkvMuxFill").style.width = "0%";
      $("mkvMuxStatusLbl").textContent = "הייצוא לא הושלם";
      showToast(`⚠️ ${err.message || String(err)}`, "error");
    } finally {
      state.isMuxing = false;
      $("btnMuxBrowserMkv").disabled = false;
      setBusy(false);
    }
  };

  const localMux = (platform) => {
    if (!state.cues.length || !state.videoFile) return showToast("יש לטעון גם וידאו וגם כתוביות", "error");
    try {
      exportUnlimitedMkvMuxBundle({ ...buildMkvOpts(), platform });
      showToast("מוריד סקריפט FFmpeg וכתוביות. אפשר הורדת כמה קבצים ושמור אותם ליד הווידאו המקורי.", "success");
    } catch (err) { showToast(err.message, "error"); }
  };
  $("btnMuxScriptWin").onclick = () => localMux("win");
  $("btnMuxScriptUnix").onclick = () => localMux("unix");

  async function renderSavedProjectsList() {
    const host = $("savedProjectsList");
    if (!host) return;
    const list = (await listProjectArchives().catch(() => [])).filter(x => x.kind !== "named-version");
    if (!list.length) {
      host.innerHTML = `<div class="muted small-note">עדיין אין עותקים שמורים בארכיון — לחץ "💾 שמור עותק" או טען קובץ חדש והקודם יישמר כאן אוטומטית.</div>`;
      return;
    }
    host.innerHTML = list.map((p) => `
      <div class="saved-project-row">
        <div>
          <strong>${escapeHtml(p.name || "פרויקט")}</strong>
          <div class="muted small-note">${Number(p.cueCount) || 0} שורות • ${escapeHtml((p.updatedAt || "").slice(0, 16).replace("T", " "))}</div>
        </div>
        <div class="btn-row">
          <button type="button" class="btn btn-xs btn-primary" data-load-proj="${escapeHtml(p.id)}">📂 טען</button>
          <button type="button" class="btn btn-xs btn-danger" data-del-proj="${escapeHtml(p.id)}" title="מחק פרויקט זה בלבד">🗑️</button>
        </div>
      </div>
    `).join("");

    host.querySelectorAll("[data-load-proj]").forEach((b) => {
      b.onclick = async () => {
        const hit = list.find((x) => x.id === b.dataset.loadProj);
        if (!hit?.snapshot) return;
        pushProjectUndo();
        const sn = hit.snapshot;
        state.projectId = sn.projectId || hit.id;
        groupIds.clear();
        qaState = null;
        state.cues = Array.isArray(sn.cues) ? sn.cues : [];
        state.editorDrafts.clear();
        restoreAssSource(sn);
        state.subFileName = sn.subFileName || hit.name || "";
        if (sn.globalStyle) state.globalStyle = { ...state.globalStyle, ...sn.globalStyle };
        if (Array.isArray(sn.extraSubTracks)) state.extraSubTracks = sn.extraSubTracks;
        applyGlobalStyleToInputs();
        persistAutosave(true);
        refreshAllViews();
        $("settingsModal").classList.add("hidden");
        showToast(`📂 נטען הפרויקט "${hit.name}" (${state.cues.length} שורות)`, "success");
      };
    });

    host.querySelectorAll("[data-del-proj]").forEach((b) => {
      b.onclick = async () => {
        const hit = list.find((x) => x.id === b.dataset.delProj);
        if (!confirm(`למחוק מהארכיון המקומי רק את "${hit?.name || "הפרויקט"}"?`)) return;
        await deleteProjectArchive(b.dataset.delProj);
        renderSavedProjectsList();
        showToast("🗑️ הפרויקט הספציפי נמחק מהארכיון", "info");
      };
    });
  }

  const versionNote = (text) => { $('versionStatus').textContent = text; };
  async function renderNamedVersions() {
    const project = state.projectId;
    let entries;
    try { entries = (await listProjectArchives()).filter(row => row.kind === 'named-version' && row.snapshot?.projectId === project); }
    catch { versionNote('לא ניתן לקרוא את הגרסאות המקומיות.'); return; }
    if (project !== state.projectId) return;
    const list = $('namedVersionsList');
    list.replaceChildren();
    if (!entries.length) { list.textContent = 'אין גרסאות שמורות לפרויקט הזה.'; return; }
    for (const row of entries) {
      const item = document.createElement('div');
      item.className = 'saved-project-row';
      const heading = document.createElement('strong'); heading.textContent = row.name;
      const subtitle = document.createElement('p'); subtitle.className = 'small-note muted';
      subtitle.textContent = `${row.cueCount} שורות • ${new Date(row.updatedAt).toLocaleString('he-IL')}`;
      const restore = document.createElement('button'); restore.className = 'btn btn-xs btn-glass'; restore.textContent = 'שחזר גרסה';
      const remove = document.createElement('button'); remove.className = 'btn btn-xs btn-danger'; remove.textContent = 'מחק גרסה';
      const actions = document.createElement('div'); actions.className = 'btn-row'; actions.append(restore, remove);
      const desc = document.createElement('div'); desc.append(heading, subtitle); item.append(desc, actions); list.append(item);
      restore.onclick = async () => {
        if (state.projectId !== project || groupBusy() || state.editingCueId || state.editorDrafts.size) return versionNote('סיים או בטל עריכות פתוחות לפני שחזור.');
        if (!confirm(`לשחזר את ״${row.name}״? המצב הנוכחי יישמר כגרסה נפרדת לפני השחזור.`)) return;
        const before = structuredClone(buildSessionSnapshot());
        try { await saveProjectArchive({id: uid('ver'), kind: 'named-version', name: `לפני שחזור: ${row.name}`, cueCount: before.cues.length, snapshot: before}); }
        catch { return versionNote('לא ניתן לשמור עותק ביטחון. דבר לא שוחזר.'); }
        const afterWait = buildSessionSnapshot();
        const comparable = ({videoMeta, ...x}) => JSON.stringify(x);
        if (groupBusy() || state.editingCueId || state.editorDrafts.size || comparable(before) !== comparable(afterWait)) return versionNote('הפרויקט השתנה בזמן השמירה. דבר לא שוחזר.');
        pushProjectUndo();
        const snap = structuredClone(row.snapshot);
        state.cues = snap.cues; state.subFileName = snap.subFileName;
        restoreAssSource(snap); setProjectFields(snap); groupIds.clear(); qaState = null;
        state.activeCueId = null;
        $('subtitleOverlayLayer').classList.remove('hidden');
        $('projectStatusSub').textContent = [state.videoFile?.name, state.subFileName].filter(Boolean).join(' • ') || 'פרויקט כתוביות';
        persistAutosave(true); refreshAllViews();
        versionNote(`שוחזרה הגרסה ״${row.name}״. מצב העבודה הקודם נשמר.`);
        void renderNamedVersions();
      };
      remove.onclick = async () => {
        if (!confirm(`למחוק רק את הגרסה ״${row.name}״?`)) return;
        try { await deleteProjectArchive(row.id); versionNote('הגרסה נמחקה. הפרויקט הפתוח לא שונה.'); void renderNamedVersions(); }
        catch { versionNote('לא ניתן למחוק את הגרסה.'); }
      };
    }
  }
  $('versionsBox').addEventListener('toggle', () => { if ($('versionsBox').open) { void renderNamedVersions(); $('versionsBox').scrollIntoView({block:'start'}); } });
  $('versionForm').onsubmit = async (event) => {
    event.preventDefault();
    const name = $('versionName').value.trim();
    if (!name || !state.cues.length) return versionNote('טען כתוביות והזן שם לגרסה.');
    if (groupBusy() || state.editingCueId || state.editorDrafts.size) return versionNote('סיים או בטל עריכות פתוחות לפני שמירת גרסה.');
    const snap = structuredClone(buildSessionSnapshot());
    const button = event.currentTarget.querySelector('button');
    try {
      button.disabled = true;
      await saveProjectArchive({id: uid('ver'), kind: 'named-version', name, cueCount: snap.cues.length, snapshot: snap});
      $('versionName').value = ''; versionNote(`נשמרה הגרסה ״${name}״ במכשיר.`); void renderNamedVersions();
    } catch { versionNote('לא ניתן לשמור את הגרסה (בדוק מקום פנוי בדפדפן).'); }
    finally { button.disabled = false; }
  };

  // General settings no longer duplicate the AI controls.
  const openSettingsModal = async () => {
    await renderSavedProjectsList();
    $("settingsModal").classList.remove("hidden");
    if ($("versionsBox").open) void renderNamedVersions();
  };

  $("btnSaveArchiveNow").onclick = () => {
    if (!state.cues.length) return showToast("אין כרגע כתוביות לשמירה בארכיון", "error");
    const defName = state.subFileName || state.videoFile?.name || "פרויקט כתוביות";
    $("utilModalTitle").textContent = "💾 שמירת פרויקט בארכיון המקומי";
    $("utilModalBody").innerHTML = `
      <div class="form-group">
        <label for="utilArchiveName">שם הפרויקט בארכיון</label>
        <input type="text" id="utilArchiveName" class="input-glass" value="${escapeHtml(defName)}" />
      </div>
    `;
    $("btnUtilApply").onclick = async () => {
      const name = ($("utilArchiveName").value || defName).trim();
      await saveProjectArchive({ id: uid("proj"), name, cueCount: state.cues.length, snapshot: buildSessionSnapshot() });
      setUtilityVisible(false);
      await renderSavedProjectsList();
      showToast(`💾 הפרויקט "${name}" נשמר בארכיון המקומי!`, "success");
    };
    setUtilityVisible(true);
  };

  $("btnClearVideoLink").onclick = async () => {
    if (confirm("להסיר את העותק וקישור הווידאו השמורים? הכתוביות והקובץ המקורי לא יימחקו.")) await forgetVideoSource();
  };

  $("btnAiDefaultInstructions").onclick = () => {
    if (!confirm("להחזיר את הוראות ברירת המחדל? ההוראות שכתבת יוחלפו.")) return;
    if ($("aiCustomInstructions")) $("aiCustomInstructions").value = DEFAULT_AI_CUSTOM_INSTRUCTIONS;
    persistAutosave(true);
    showToast("↩️ הוראות התרגום שוחזרו לברירת המחדל", "info");
  };

  $("btnClearAiGlossary").onclick = () => {
    if (!confirm("למחוק רק את שם הסרט ומילון הדמויות של ה-AI? (הכתוביות נשארות שמורות)")) return;
    if ($("aiContextTitle")) $("aiContextTitle").value = "";
    if ($("aiGlossaryInput")) $("aiGlossaryInput").value = "";
    persistAutosave(true);
    showToast("🗑️ הקשר ומילון ה-AI נוקו", "info");
  };
  $("btnOpenSettings").onclick = openSettingsModal;
  window.addEventListener('substudio:ai-prefs', () => { if (!firebaseRestoring) firebaseSync?.dirty(); });
  window.addEventListener('substudio:archives', () => { if (!firebaseRestoring) firebaseSync?.dirty(); });
  $("btnResetRecommended").onclick = () => {
    if (state.aiAbortCtrl || state.singleAiController || comparisonController) {
      $("aiBatchNotice").textContent = "המתן לסיום התרגום או ההשוואה לפני איפוס ההגדרות.";
      return;
    }
    if (!confirm("להחזיר מודלים, אפשרויות תרגום וניגון להגדרות המומלצות ולכבות שיתוף אוטומטי עם ספקים אחרים? מפתחות, שם היצירה, מילון, וידאו, תזמונים, עיצוב וכתוביות יישארו כפי שהם.")) return;
    resetAiTest();
    // Preserve saved keys. No draft key is written by reset.
    $(QUICK_MODEL.search).value = "";
    syncQuickAi(resetRecommendedAiSettings());
    $("aiContextGenre").value = "natural";
    $("aiCheckCriticPass").checked = true;
    if ($("aiCheckQaReview")) $("aiCheckQaReview").checked = true;
    $("aiCheckNikud").checked = false;
    $("aiCheckOnlyUntranslated").checked = true;
    $("aiCheckAutoRtl").checked = true;
    $("aiBatchSize").value = "35";
    $("playbackRateSel").value = "1";
    video.playbackRate = 1;
    if (state.lastVideoMeta) state.lastVideoMeta.playbackRate = 1;
    try {
      const saved = JSON.parse(localStorage.getItem(VIDEO_POSITION_KEY) || "null");
      if (saved) localStorage.setItem(VIDEO_POSITION_KEY, JSON.stringify({ ...saved, playbackRate: 1 }));
    } catch {}
    mediaControls.resetSound();
    persistAutosave(true);
    savePlaybackPosition();
    refreshAllViews();
    $("aiBatchNotice").textContent = "ההגדרות המומלצות נשמרו. מפתחות, וידאו ונתוני הפרויקט נשמרו ללא שינוי.";
  };

  // Applies an already validated project backup to the open project.
  function applyProjectBackup(parsed, fileName) {
      if (state.editingCueId) closeOnVideoEditor(false, true);
      pushProjectUndo();
      state.projectId = parsed.projectId || uid("project");
      groupIds.clear();
      qaState = null;
      state.cues = parsed.cues;
      state.editorDrafts.clear();
      restoreAssSource(parsed);
      state.subFileName = parsed.subFileName || fileName;
      $("projectStatusSub").textContent = `${state.videoFile ? state.videoFile.name + " • " : ""}${state.subFileName} (${state.cues.length} שורות)`;
      $("expBaseName").value = parsed.expBaseName;
      state.globalStyle = parsed.globalStyle;
      state.extraSubTracks = parsed.extraSubTracks;
      state.translationBible = cleanTranslationBible(parsed.aiContext.bible);
      $("aiContextTitle").value = parsed.aiContext.title;
      $("aiContextGenre").value = parsed.aiContext.genre;
      $("aiGlossaryInput").value = parsed.aiContext.glossary;
      // גיבוי ישן בלי הוראות מקבל את ברירת המחדל החדשה.
      if ($("aiCustomInstructions")) $("aiCustomInstructions").value = migrateInstructions(parsed.aiContext.customInstructionsPresent ? parsed.aiContext.customInstructions : undefined);
      $("aiCheckCriticPass").checked = parsed.aiContext.criticPass;
      if ($("aiCheckQaReview")) $("aiCheckQaReview").checked = parsed.aiContext.qaAutoReview !== false;
      $("aiCheckNikud").checked = parsed.aiContext.nikud;
      $("aiCheckOnlyUntranslated").checked = parsed.aiContext.onlyUntranslated;
      $("aiCheckAutoRtl").checked = parsed.aiContext.autoRtl;
      $("aiBatchSize").value = parsed.aiContext.batchSize;
      applyGlobalStyleToInputs();
      persistAutosave(true);
      refreshAllViews();
  }

  // גיבוי נייד: ללא וידאו, מפתחות או הרשאות לקובץ.
  $("btnExportProjectJson").onclick = () => {
    const { assFonts, videoMeta: _localMedia, ...snapshot } = buildSessionSnapshot();
    if (snapshot.assDoc) {
      const { cues: _duplicate, ...doc } = snapshot.assDoc;
      snapshot.assDoc = doc;
    }
    const fonts = encodeBackupFonts(assFonts);
    const fullSnap = { app: "Meir SubStudio", version: 4, ...snapshot, assFontsBase64: fonts.data };
    let blob = new Blob([JSON.stringify(fullSnap)], { type: "application/json" });
    if (blob.size > MAX_PROJECT_SIZE && fonts.data.length) {
      fullSnap.assFontsBase64 = [];
      fonts.omitted = true;
      blob = new Blob([JSON.stringify(fullSnap)], { type: "application/json" });
    }
    if (blob.size > MAX_PROJECT_SIZE) return showToast("הפרויקט גדול ממגבלת הגיבוי (64 MB). ייצא את הכתוביות בנפרד.", "error");
    triggerBlobDownload(blob, `${$("expBaseName").value || "project"}_substudio.json`);
    showToast(fonts.omitted ? "הגיבוי הורד ללא הגופנים. שמור גם את ה-MKV המקורי לשחזורם." : "הגיבוי הורד. וידאו ומפתחות API לא נכללו.", fonts.omitted ? "info" : "success");
  };
  $("btnImportProjectJson").onclick = () => $("fileInputProjectJson").click();
  $("fileInputProjectJson").onchange = async (e) => {
    const f = e.target.files?.[0]; if (!f) return;
    try {
      if (f.size > MAX_PROJECT_SIZE) throw new Error("קובץ הגיבוי גדול מהמגבלה (64 MB). הפרויקט הפתוח לא שונה.");
      let json;
      try { json = JSON.parse(await f.text()); }
      catch { throw new Error("הקובץ אינו JSON תקין. הפרויקט הפתוח לא שונה."); }
      if (isFullBackup(json)) throw new Error("זה גיבוי מלא של האתר. השתמש ב״שחזר מגיבוי מלא״ באותו חלון.");
      const parsed = readProjectBackup(json);
      applyProjectBackup(parsed, f.name);
      $("settingsModal").classList.add("hidden");
      showToast(`נטען גיבוי${parsed.version === 2 ? " מהגרסה הישנה של האתר (v2)" : ""} (${state.cues.length} שורות${state.assFonts.length ? `, ${state.assFonts.length} גופנים` : ""}).`, "success");
    } catch (err) { showToast(`❌ ${err.message}`, "error"); }
    finally { e.target.value = ""; }
  };

  // ===== גיבוי מלא של האתר =====
  const PLAYER_PREFS_KEY = "meir_substudio_player_audio_v1";
  const KEY_PROVIDERS = Object.keys(AI_KEY_LINKS);
  const fullStatus = (text, tone = "info") => { const el = $("fullBackupStatus"); el.textContent = text; el.dataset.tone = tone; el.hidden = !text; if (text) el.scrollIntoView({ block: "nearest" }); };
  const projectBackupObject = (snapshot) => {
    const { assFonts, videoMeta: _local, ...rest } = snapshot;
    if (rest.assDoc) { const { cues: _duplicate, ...doc } = rest.assDoc; rest.assDoc = doc; }
    return { app: "Meir SubStudio", version: 4, ...rest, assFontsBase64: encodeBackupFonts(assFonts || []).data };
  };
  const currentKeys = () => {
    const settings = loadAiSettings();
    return Object.fromEntries(KEY_PROVIDERS.map((p) => [p, settings[`${p}Keys`] || []]).filter(([, list]) => list.length));
  };
  initCloud = async () => {
    const preferences = () => {
      const settings = loadAiSettings();
      let player = {};
      try { player = JSON.parse(localStorage.getItem(PLAYER_PREFS_KEY) || '{}') || {}; } catch {}
      let typography = 'custom', legacyRtl = false;
      try { typography = assTemplateMode(localStorage.getItem(ASS_TEMPLATE_KEY) || 'custom'); legacyRtl = localStorage.getItem(ASS_LEGACY_RTL_KEY) === 'true'; } catch {}
      return {ai:settings,ass:{typography,legacyRtl},player,playbackRate:Number($('playbackRateSel').value) || 1};
    };
    const knownSecrets = () => Object.keys(AI_KEY_LINKS).flatMap(p => listAiCredentials(p, loadAiSettings()));
    const capture = (opts = {}) => {
      if (opts.identityOnly) return {projectId:state.projectId};
      const snap = buildSessionSnapshot();
      const text = serializeCloud(snap, preferences(), AI_CLOUD_PROVIDERS, knownSecrets());
      return {text,projectId:snap.projectId,title:snap.subFileName || snap.videoMeta?.name || ''};
    };
    const canReplace = () => !firebaseRestoring && !groupBusy() && !comparisonController && !state.editingCueId && !state.editorDrafts.size && video.paused && !video.seeking && $('globalLoader').classList.contains('hidden');
    const apply = async ({project, settings, media, ui, keys}, isCurrent, firebaseCommit = false) => {
      if ((!firebaseCommit && !canReplace()) || !isCurrent()) throw new Error('הפרויקט אינו זמין לשחזור כעת. דבר לא שונה.');
      // Prevent a late embedded import from crossing the project replacement boundary.
      ++subLoadRevision;
      mediaControls.cancelSubtitleImport();
      pushProjectUndo();
      qaState = null; qaEditorReturn = null; state.activeCueId = null;
      state.projectId = project.projectId; groupIds.clear();
      state.cues = project.cues; state.subFileName = project.subFileName;
      restoreAssSource(project); setProjectFields(project);
      const keyPatch = {};
      for (const [provider, list] of Object.entries(keys || {})) {
        if (!list?.length) continue;
        if (isTabKeyProvider(provider)) { try { setTabAiCredential(provider, list[0], { confirmFree: true }); } catch {} }
        else { keyPatch[`${provider}Keys`] = list; keyPatch[`${provider}Key`] = list[0]; }
      }
      const ai = saveAiSettings({ ...settings.ai, ...keyPatch }), rate = settings.playbackRate;
      try {
        localStorage.setItem(ASS_TEMPLATE_KEY, settings.ass.typography || 'custom');
        localStorage.setItem(ASS_LEGACY_RTL_KEY, String(settings.ass.legacyRtl === true));
        localStorage.removeItem(VIDEO_POSITION_KEY);
      } catch {}
      syncQuickAi(ai); renderModelOrder(ai); renderChainPreview();
      profile.value = assTemplateMode(settings.ass.typography || "custom");
      legacyRtl.checked = settings.ass.legacyRtl === true;
      profile.onchange();
      applyGlobalStyleToInputs();
      mediaControls.restoreSound(settings.player);
      $('playbackRateSel').value = String(rate); video.playbackRate = rate;
      state.autoFollow = ui.autoFollow; state.subVisible = ui.subVisible;
      $('btnDrawerAutoFollow').classList.toggle('active-soft', ui.autoFollow);
      $('btnToggleSubVisible').classList.toggle('active-soft', ui.subVisible);
      state.requireVideoMatch = true;
      state.lastVideoMeta = media;
      state.pendingSeekTime = media?.currentTime || 0;
      state.rememberVideo = true;
      if (state.videoFile && sameVideo(media, state.videoFile)) {
        mediaControls.restoreTrackPreferences(media.preferences);
        if (video.readyState >= 1 && Number.isFinite(video.duration)) {
          video.currentTime = Math.min(media.currentTime, video.duration);
          state.restoringSeek = false;
          state.pendingSeekTime = 0;
        } else state.restoringSeek = state.pendingSeekTime > 0;
      } else {
        if (state.videoFile) {
          state.mediaRevision++;
          state.videoFile = null; state.videoHandle = null; state.videoTracks = [];
          updatePlayingFilename();
          if (state.videoObjectUrl) URL.revokeObjectURL(state.videoObjectUrl);
          state.videoObjectUrl = null; video.removeAttribute('src'); video.load();
          mediaControls.reset(null, {}, false);
          video.classList.add('hidden'); $('emptyDropZone').classList.toggle('hidden', Boolean(media || state.cues.length));
          $('curTimeLbl').textContent = formatShortClock(0); $('durTimeLbl').textContent = formatShortClock(0);
          $('videoScrubber').value = 0;
        }
        state.restoringSeek = false;
        if (media) showReconnectVideoBanner(media.name);
        else $('reconnectVideoBanner').classList.add('hidden');
      }
      $('projectStatusSub').textContent = [state.videoFile?.name, state.subFileName].filter(Boolean).join(' • ') || 'פרויקט כתוביות';
      $('subtitleOverlayLayer').classList.toggle('hidden', !state.cues.length && !state.videoFile);
      if (firebaseCommit) {
        // Keep deferred autosaves from overwriting the atomically persisted cloud session.
        refreshAllViews();
      } else {
        persistAutosave(true); refreshAllViews();
        await saveActiveSession(buildSessionSnapshot());
      }
    };
    // Keep the two backups as independent destinations. Explicitly stop one before connecting the other.
    firebaseSync = bindFirebaseUi({providers:AI_CLOUD_PROVIDERS, canConnect:() => !cloudSync?.active(), canReplace, localInfo:() => ({cues: state.cues.length}),
      applySharedDefaults(preset) {
        if (!canReplace()) return false;
        profile.value = preset.assPreset;
        profile.onchange();
        $('aiBatchSize').value = String(preset.batchSize);
        state.autoFollow = preset.autoFollow;
        $('btnDrawerAutoFollow').classList.toggle('active-soft',state.autoFollow);
        persistAutosave(false);
        return true;
      },
      capture:async () => captureFirebase(buildSessionSnapshot(),{...preferences(),player:mediaControls.soundPreferences(),export:exportOptions()}, AI_CLOUD_PROVIDERS,
        await listProjectArchives(), localAssFonts, knownSecrets()),
      apply:async (data, current) => {
        const prefs = preferences();
        const archives = (await listProjectArchives()).map(row => ({id:row.id, kind:row.kind, name:row.name, updatedAt:row.updatedAt, snapshot:projectBackupObject(row.snapshot)}));
        if (!canReplace() || !current()) throw new Error('העבודה השתנתה לפני השחזור. דבר לא שוחזר.');
        // Use a downloadable copy of the pre-restore work; it contains no keys and is never synced.
        const {ai,ass} = prefs;
        const safeAi = Object.fromEntries(['provider','autoFallback','rankedMode','modelOrder','localLast','stickyRoute',...AI_CLOUD_PROVIDERS.map(p => `${p}Model`)].map(k => [k,ai[k]]));
        const recovery = JSON.stringify(buildFullBackup({project:projectBackupObject(buildSessionSnapshot()),
          archives, settings:{ai:safeAi,ass,player:mediaControls.soundPreferences(),export:exportOptions(),playbackRate:prefs.playbackRate}, previewFontsBase64:encodeBackupFonts(localAssFonts).data, sealedKeys:null, appVersion: "1.9.14"}));
        assertNoPlainSecrets(recovery, knownSecrets());
        if (archives.length > 60 || new Blob([recovery]).size > SITE_BACKUP_LIMIT) throw new Error('עותק הבטיחות המקומי גדול מדי. לא בוצע שחזור.');
        clearTimeout(saveTimer);
        firebaseRestoring = true;
        const panels = [document.querySelector('.top-header'),document.querySelector('.workspace-shell'),$('settingsModal'),$('accountDialog')];
        for (const panel of panels) panel.inert = true;
        try {
          await saveFirebaseRestore({session:firebaseSession(data),archives:data.archives,previewFonts:data.previewFonts,recovery});
          localAssFonts = data.previewFonts;
          applyExportOptions(data.export);
          try {
            localStorage.setItem(EXPORT_PREFS_KEY, JSON.stringify(data.export));
            localStorage.removeItem(AUTOSAVE_KEY);
          } catch {}
          setDrawerOpen(data.drawerOpen);
          await apply(data.active, () => true, true);
          await renderSavedProjectsList().catch(() => {});
          if ($('versionsBox').open) void renderNamedVersions();
          setPreviewFontStatus(localAssFonts.length ? `שוחזרו ${localAssFonts.length} גופנים מגיבוי Firebase.` : 'אין גופנים אישיים בעותק Firebase.');
        } finally {
          firebaseRestoring = false;
          for (const panel of panels) panel.inert = false;
        }
      },
      downloadRecovery:text => triggerBlobDownload(new Blob([text],{type:'application/json'}),'meir-substudio-before-firebase-restore.json')
    });
    cloudSync = await bindCloudUi({capture, providers:AI_CLOUD_PROVIDERS, canReplace, apply, canConnect:() => !firebaseSync?.active(), isProjectBusy:() => Boolean(groupBusy() || state.editingCueId || !$('globalLoader').classList.contains('hidden'))});
  };

  $("fullBackupKeys").onchange = (event) => { $("fullBackupPassBox").hidden = !event.target.checked; };
  $("btnExportFullBackup").onclick = async () => {
    const button = $("btnExportFullBackup");
    if (state.editingCueId) closeOnVideoEditor(false, false);
    try {
      button.disabled = true;
      const withKeys = $("fullBackupKeys").checked;
      let sealedKeys = null;
      const keys = currentKeys();
      const allSecrets = Object.keys(AI_KEY_LINKS).flatMap(p => listAiCredentials(p));
      if (withKeys) {
        const pass = $("fullBackupPass").value;
        if (pass.length < MIN_BACKUP_PASSWORD) throw new BackupError(`בחר סיסמה של ${MIN_BACKUP_PASSWORD} תווים לפחות.`);
        if (pass !== $("fullBackupPass2").value) throw new BackupError("שתי הסיסמאות אינן זהות.");
        fullStatus("מצפין מפתחות במכשיר...");
        sealedKeys = Object.keys(keys).length ? await sealKeys(keys, pass) : null;
      }
      const settings = loadAiSettings();
      const ai = { provider: settings.provider, autoFallback: settings.autoFallback, rankedMode: settings.rankedMode, modelOrder: settings.modelOrder,
        crossCloudV182: settings.crossCloudV182, localLast: settings.localLast, ...Object.fromEntries(AI_CLOUD_PROVIDERS.map((p) => [`${p}Model`, settings[`${p}Model`]])) };
      let player = {};
      try { player = JSON.parse(localStorage.getItem(PLAYER_PREFS_KEY) || "{}") || {}; } catch {}
      let typography = "may", legacyRtl = false;
      try { typography = assTemplateMode(localStorage.getItem(ASS_TEMPLATE_KEY) ?? "custom"); legacyRtl = localStorage.getItem(ASS_LEGACY_RTL_KEY) === "true"; } catch {}
      const archives = (await listProjectArchives().catch(() => [])).filter((row) => row?.snapshot && typeof row.id === "string")
        .map((row) => ({ id: row.id, kind: row.kind, name: row.name || "", cueCount: row.cueCount || 0, updatedAt: row.updatedAt || "", snapshot: projectBackupObject(row.snapshot) }));
      if (archives.length > 60) throw new BackupError("יש יותר מ-60 פריטים בארכיון ובגרסאות בשם. אפשר לייצא את הפרויקט הפתוח בנפרד; דבר לא נמחק.");
      const backup = buildFullBackup({ project: projectBackupObject(buildSessionSnapshot()), settings: { ai, ass: { typography, legacyRtl }, player, export:exportOptions(), playbackRate:Number($("playbackRateSel").value) || 1 },
        archives, previewFontsBase64: encodeBackupFonts(localAssFonts).data, sealedKeys, appVersion: "1.9.14" });
      const textOut = JSON.stringify(backup);
      assertNoPlainSecrets(textOut, allSecrets);
      if (textOut.length > SITE_BACKUP_LIMIT) throw new BackupError("הגיבוי גדול מהמגבלה (192 MB). ייצא את הפרויקט והארכיון בנפרד.");
      triggerBlobDownload(new Blob([textOut], { type: "application/json" }), `meir-substudio-full-backup-${new Date().toISOString().slice(0, 10)}.json`);
      $("fullBackupPass").value = $("fullBackupPass2").value = "";
      fullStatus(withKeys && sealedKeys ? `הגיבוי המלא הורד. מפתחות ה-API בו מוצפנים בסיסמה; בלי הסיסמה אי אפשר לשחזר אותם. הסיסמה לא נשמרת בשום מקום.` : withKeys ? "הגיבוי המלא הורד. לא היו מפתחות שמורים להצפנה." : "הגיבוי המלא הורד. מפתחות API, וידאו ופרטים סודיים לא נכללו.", "success");
    } catch (err) { fullStatus(err instanceof BackupError ? err.message : "הגיבוי נכשל. דבר לא הורד.", "error"); }
    finally { button.disabled = false; }
  };
  $("btnImportFullBackup").onclick = () => $("fileInputFullBackup").click();
  $("fileInputFullBackup").onchange = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      if (file.size > SITE_BACKUP_LIMIT) throw new BackupError("קובץ הגיבוי גדול מהמגבלה (192 MB).");
      if (state.aiAbortCtrl || state.singleAiController) throw new BackupError("המתן לסיום התרגום או עצור אותו לפני שחזור.");
      let json;
      try { json = JSON.parse(await file.text()); } catch { throw new BackupError("הקובץ אינו JSON תקין. דבר לא שוחזר."); }
      const parsed = parseFullBackup(json, AI_CLOUD_PROVIDERS);
      const pass = $("fullRestorePass").value;
      let keys = null, keyNote = "";
      if (parsed.sealedKeys) {
        if (pass) keys = await openKeys(parsed.sealedKeys, pass);
        else keyNote = " הקובץ כולל מפתחות מוצפנים, אבל לא הוקלדה סיסמה, ולכן הם לא ישוחזרו.";
      } else keyNote = " הקובץ אינו כולל מפתחות API.";
      const summary = `${parsed.project.cues.length} כתוביות בפרויקט, ${parsed.archives.length} בארכיון, ${parsed.previewFonts.length} גופנים${keys ? `, מפתחות: ${Object.entries(keys).map(([p, l]) => `${AI_LABELS[p] || p} ×${l.length}`).join(", ") || "אין"}` : ""}`;
      if (!confirm(`לשחזר מהגיבוי? הפרויקט הפתוח וההגדרות יוחלפו (${summary}). מפתחות של ספקים שלא בגיבוי נשארים.${keyNote}`)) return fullStatus("השחזור בוטל. דבר לא שונה.", "info");
      fullStatus("משחזר...");
      if (state.editingCueId) closeOnVideoEditor(false, true);
      const patch = { ...parsed.settings.ai };
      for (const [p, list] of Object.entries(keys || {})) {
        if (!KEY_PROVIDERS.includes(p) || !list?.length) continue;
        if (isTabKeyProvider(p)) { try { setTabAiCredential(p, list[0], { confirmFree: true }); } catch {} }
        else { patch[`${p}Keys`] = list; patch[`${p}Key`] = list[0]; }
      }
      saveAiSettings(patch);
      try {
        if (parsed.settings.ass.typography !== undefined) localStorage.setItem(ASS_TEMPLATE_KEY, assTemplateMode(parsed.settings.ass.typography));
        if (parsed.settings.ass.legacyRtl !== undefined) localStorage.setItem(ASS_LEGACY_RTL_KEY, String(parsed.settings.ass.legacyRtl));
        if (Object.keys(parsed.settings.player).length) localStorage.setItem(PLAYER_PREFS_KEY, JSON.stringify(parsed.settings.player));
        if (parsed.settings.export) {
          applyExportOptions(parsed.settings.export);
          localStorage.setItem(EXPORT_PREFS_KEY, JSON.stringify(parsed.settings.export));
        }
      } catch {}
      if (parsed.settings.playbackRate) {
        $('playbackRateSel').value = String(parsed.settings.playbackRate);
        video.playbackRate = parsed.settings.playbackRate;
      }
      for (const row of parsed.archives) await saveProjectArchive({ id: row.id, kind: row.kind, name: row.name, cueCount: row.cueCount, snapshot: row.snapshot });
      if (parsed.previewFonts.length) await savePreviewFonts(parsed.previewFonts);
      applyProjectBackup(parsed.project, parsed.project.subFileName || file.name);
      await saveActiveSession(buildSessionSnapshot());
      $("fullRestorePass").value = "";
      fullStatus(`השחזור הושלם (${summary}).${keyNote} טוען את האתר מחדש...`, "success");
      setTimeout(() => location.reload(), 900);
    } catch (err) { fullStatus(err instanceof BackupError || err instanceof Error && /גיבוי/.test(err.message) ? err.message : "השחזור נכשל. דבר לא שוחזר.", "error"); }
  };
  $("btnClearTranslation").onclick = () => {
    const translated = state.cues.filter((cue) => cue.original && cue.text !== cue.original);
    if (!translated.length) return showToast("אין תרגום למחוק — הכתוביות כבר במקור.", "info");
    if (!confirm(`למחוק רק את התרגום של ${translated.length} שורות ולחזור לכתוביות המקור? (המקור, ההגדרות ומפתחות ה-AI לא יימחקו)`)) return;
    pushUndo();
    qaState = null;
    for (const cue of translated) {
      cue.text = cue.original;
      delete cue.aiTranslation;
      delete cue.aiPrevious;
      delete cue.qaReview;
      delete cue.qaRestore;
    }
    state.editorDrafts.clear();
    clearTranslationRun().catch(() => {});
    persistAutosave(true);
    refreshAllViews();
    $("settingsModal").classList.add("hidden");
    showToast(`🗑️ התרגום נמחק, ${translated.length} שורות חזרו למקור`, "info");
  };

  $("btnClearProject").onclick = () => {
    if (!confirm("למחוק רק את שורות הכתוביות בפרויקט הפתוח? (הארכיון ומפתחות ה-AI לא יימחקו)")) return;
    pushUndo();
    qaState = null;
    state.cues = [];
    state.editorDrafts.clear();
    restoreAssSource();
    state.subFileName = "";
    localStorage.removeItem(AUTOSAVE_KEY);
    persistAutosave(true);
    refreshAllViews();
    $("settingsModal").classList.add("hidden");
    showToast("🗑️ הכתוביות בפרויקט הפתוח נמחקו", "info");
  };

  // סגירת מודאלים
  document.querySelectorAll("[data-close-modal]").forEach((b) => {
    b.onclick = () => {
      if (b.dataset.closeModal === 'qaModal') rememberQaPosition();
      if (b.dataset.closeModal === 'utilityModal') setUtilityVisible(false);
      else $(b.dataset.closeModal)?.classList.add('hidden');
    };
  });
  document.querySelectorAll(".modal-overlay").forEach((ov) => {
    ov.addEventListener("click", (e) => {
      if (e.target !== ov) return;
      if (ov.id === "qaModal") rememberQaPosition();
      ov === utility ? setUtilityVisible(false) : ov.classList.add("hidden");
    });
  });

  // קיצורי מקלדת
  document.addEventListener("keydown", (e) => {
    if ($("accountDialog").open) return;
    if (!$("qaModal").classList.contains("hidden")) {
      if (e.key === "Escape") {
        e.preventDefault();
        if (qaState?.draft) cancelQaPreview();
        else {
          rememberQaPosition();
          $("qaModal").classList.add("hidden");
          $("btnOpenQaModal").focus();
        }
        return;
      }
      if (e.key === "Tab") {
        const focusable = [...$("qaModal").querySelectorAll("button:not(:disabled), select, summary, input:not(:disabled)")].filter((n) => n.getClientRects().length);
        const i = focusable.indexOf(document.activeElement);
        if (i < 0 || (e.shiftKey && i === 0) || (!e.shiftKey && i === focusable.length - 1)) {
          e.preventDefault(); focusable[e.shiftKey ? focusable.length - 1 : 0]?.focus();
        }
      }
      // No app-wide history or playback shortcuts underneath a pending preview.
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && !$("onVideoEditor").classList.contains("hidden")) {
      e.preventDefault();
      $("btnOveSaveResume").click();
      return;
    }
    if (e.key === "Escape") {
      if (drag?.started) { e.preventDefault(); stopDrag(); return; }
      if (!dragNotice.classList.contains("hidden") && !fullDialog.open) { e.preventDefault(); clearDragNotice(); return; }
      if (fullDialog.open) {
        e.preventDefault();
        if (!utility.classList.contains("hidden")) setUtilityVisible(false);
        else closeFullscreenEditor();
        return;
      }
      if (playerShell.classList.contains("player-expanded")) { expandInPage(false); return; }
      if (!$("onVideoEditor").classList.contains("hidden")) { if (qaEditorReturn) returnEditorToQa(false); else closeOnVideoEditor(false, true); return; }
      document.querySelectorAll(".modal-overlay:not(.hidden)").forEach((m) => m.classList.add("hidden"));
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !["INPUT", "TEXTAREA"].includes(document.activeElement?.tagName)) {
      e.preventDefault(); undo(); return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y" && !["INPUT", "TEXTAREA"].includes(document.activeElement?.tagName)) {
      e.preventDefault(); redo(); return;
    }
    if (fullDialog.open) return;
    if (fullscreenActive() && e.key === "Tab") {
      // Keep keyboard focus on the stage and on the visible DOM captions, not in the app behind it.
      const order = [stage, ...$("activeSubDisplay").querySelectorAll("button")].filter((node) => node.getClientRects().length);
      const active = order.indexOf(document.activeElement);
      const i = active === -1 ? 0 : (active + (e.shiftKey ? -1 : 1) + order.length) % order.length;
      e.preventDefault(); order[i]?.focus({ preventScroll: true }); return;
    }
    if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) return;
    if (document.querySelector(".modal-overlay:not(.hidden)")) return;

    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.code === "Space" && !document.activeElement?.closest("button, a, summary")) { e.preventDefault(); $("btnPlayPause").click(); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); $("btnSeekBack").click(); }
    else if (e.key === "ArrowRight") { e.preventDefault(); $("btnSeekFwd").click(); }
    else if (e.key === "[") $("btnPrevCue").click();
    else if (e.key === "]") $("btnNextCue").click();
    else if (e.code === "KeyE" && !fullscreenActive()) { e.preventDefault(); openOnVideoEditor(); }
    else if (e.code === "KeyL" && !e.repeat && !fullscreenActive()) {
      e.preventDefault(); setDrawerOpen(!state.drawerOpen);
    }
    else if (e.code === "KeyF") { e.preventDefault(); $("btnFullscreen").click(); }
    else if (e.code === "KeyM" && !e.repeat) { e.preventDefault(); $("btnMuteVideo").click(); }
    else if (e.key === "ArrowUp" && fullscreenActive()) { e.preventDefault(); mediaControls.adjustVolume(0.05); }
    else if (e.key === "ArrowDown" && fullscreenActive()) { e.preventDefault(); mediaControls.adjustVolume(-0.05); }
  });
}

function updateSubtitleStyleLabels() {
  const boxed = state.globalStyle.bgBox !== false;
  const custom = selectedAssTypography() === "custom";
  $("globalFontSizeVal").textContent = String(state.globalStyle.fontSize || 28);
  $("globalFontSel").title = "גופן לדיאלוג בתצוגה, ב-ASS וב-MKV עם מסלול ASS";
  $("globalOutlineLabel").textContent = boxed ? "ריווח רקע" : "עובי מתאר";
  $("globalOutlineColorLabel").textContent = boxed ? "צבע רקע" : "צבע מתאר";
  $("subtitleStyleHint").textContent = custom
    ? "העיצוב המותאם פעיל בנגן, ב-ASS וב-MKV עם ASS. קריוקי, כיתובים ממוקמים ואפקטים מורכבים שומרים על עיצוב המקור."
    : "שינוי באחד הפקדים מפעיל מיד עיצוב מותאם אישית. אפשר לחזור לתבנית או לעיצוב המקור בלי למחוק את ההגדרות.";
  $("mkvStyleNotice").textContent = $("mkvSubFormatSel").value === "ass"
    ? "העיצוב נשמר במסלול ASS, ללא צריבה בווידאו."
    : "מסלול SRT לא שומר גופן, גודל, צבע או עובי מתאר. לשמירת העיצוב בחר ASS.";
}

function applyGlobalStyleToInputs() {
  const gs = state.globalStyle;
  $("globalFontSel").value = selectedPlaybackFont();
  syncPlaybackFontStatus();
  $("globalFontSize").value = gs.fontSize || 28;
  updateSubtitleStyleLabels();
  $("globalTextColor").value = gs.color || "#ffffff";
  $("globalOutlineColor").value = gs.outlineColor || "#000000";
  $("globalBgBoxCheck").checked = gs.bgBox !== false;
  if ($("globalBoldCheck")) $("globalBoldCheck").checked = gs.bold === true;
  if ($("globalItalicCheck")) $("globalItalicCheck").checked = gs.italic === true;
  if ($("globalUnderlineCheck")) $("globalUnderlineCheck").checked = gs.underline === true;
  if ($("globalAlignSel")) $("globalAlignSel").value = String(gs.align || 2);
  const boxed = gs.bgBox !== false;
  if ($("globalOutlineSize")) $("globalOutlineSize").value = gs.outline ?? (boxed ? 8 : 2.8);
  if ($("globalShadowSize")) $("globalShadowSize").value = gs.shadow ?? (boxed ? 0 : 1.5);
  if ($("globalOutlineSizeVal")) $("globalOutlineSizeVal").textContent = String(gs.outline ?? (boxed ? 8 : 2.8));
  if ($("globalShadowSizeVal")) $("globalShadowSizeVal").textContent = String(gs.shadow ?? (boxed ? 0 : 1.5));
  if ($("globalMarginL")) $("globalMarginL").value = gs.marginL ?? 60;
  if ($("globalMarginR")) $("globalMarginR").value = gs.marginR ?? 60;
  if ($("globalMarginV")) $("globalMarginV").value = gs.marginV ?? 55;
}

(async function boot() {
  bindEvents();
  bindDrawerDelegation();
  syncQuickAi();

  // הגנת יציאה מדף בזמן תרגום AI או איחוד MKV פעיל
  window.addEventListener("beforeunload", (e) => {
    savePlaybackPosition();
    if (state.aiAbortCtrl || state.singleAiController || state.isMuxing) {
      e.preventDefault();
      e.returnValue = "";
    }
  });

  // סגירת חלונות/מגירה בלחיצת כפתור "חזור" במובייל
  let backArmed = false;
  const armBack = () => {
    if (backArmed) return;
    backArmed = true;
    try { history.pushState({ subStudioGuard: true }, "", location.href); } catch {}
  };
  window.addEventListener("pointerdown", armBack, { passive: true });
  window.addEventListener("popstate", () => {
    if ($("fullscreenSubtitleDialog").open) {
      const sheet = $("utilityModal");
      if (!sheet.classList.contains("hidden")) sheet.querySelector("[data-close-modal]").click();
      else $("btnCloseFullscreenSubtitles").click();
      backArmed = false; armBack(); return;
    }
    if ($("playerShell").classList.contains("is-full-view")) {
      $("btnFullscreen").click(); backArmed = false; armBack(); return;
    }
    if (!$("onVideoEditor").classList.contains("hidden")) { closeOnVideoEditor(false, true); backArmed = false; armBack(); return; }
    const openModal = Array.from(document.querySelectorAll(".modal-overlay:not(.hidden)")).pop();
    if (openModal) { openModal.classList.add("hidden"); backArmed = false; armBack(); return; }
    if (state.drawerOpen) { setDrawerOpen(false); backArmed = false; armBack(); }
  });

  const isPersisted = await requestPersistentStorage();
  const badge = $("storagePersistBadge");
  if (badge) {
    badge.textContent = isPersisted ? "🔒 זיכרון קבוע מאושר" : "💾 זיכרון מקומי פעיל";
  }

  if ($("aiCustomInstructions") && !$("aiCustomInstructions").value.trim()) $("aiCustomInstructions").value = DEFAULT_AI_CUSTOM_INSTRUCTIONS;
  try {
    const savedFonts = await loadPreviewFonts();
    if (savedFonts?.length) {
      localAssFonts = savedFonts;
      syncPreviewFonts();
      setPreviewFontStatus(`שוחזרו ${savedFonts.length} קובצי גופן שנשמרו במכשיר זה, לתצוגה בלבד.`);
    }
  } catch {}
  await loadAutosave();
  applyGlobalStyleToInputs();
  void initCloud?.().catch(() => { $("cloudStatus").textContent = "גיבוי Google לא זמין כרגע. העריכה המקומית ממשיכה כרגיל."; });

  if (state.cues.length) {
    $("subtitleOverlayLayer").classList.remove("hidden");
    if (!state.videoFile) {
      $("projectStatusSub").textContent = `שוחזר מהזיכרון המקומי: ${state.subFileName || "כתוביות"} (${state.cues.length} שורות)`;
    }
  }
  refreshAllViews();

  await offerInterruptedTranslation();
  offerAutoResume();

  // שמירה מיידית לפני סגירת דפדפן, מעבר לשונית או כיבוי מחשב
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") { savePlaybackPosition(); persistAutosave(true); }
  });
  window.addEventListener("pagehide", () => { savePlaybackPosition(); persistAutosave(true); });
  // Chrome מכריז "freeze" לפני הקפאת כרטיסייה ברקע: שומרים נקודת מצב אחרונה.
  document.addEventListener("freeze", () => { savePlaybackPosition(); persistAutosave(true); });

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" }).catch(() => {});
  }
})();

// 1.8.79: clear Hebrew self-diagnosis + automatic recovery guidance
function diagnoseUnexpectedError(err, context = "כללי") {
  const raw = String(err?.message || err || "שגיאה לא מוכרת");
  const lower = raw.toLowerCase();
  if (/401|unauthor|invalid.?key|api.?key/.test(lower)) {
    return {
      title: `בעיית אימות מפתח (${context})`,
      body: `הספק דחה את המפתח או שאין לו הרשאה מתאימה.`,
      action: `תיקון אוטומטי: הספק הזה מדולג בהרצה הנוכחית והאתר עובר לספק המאושר הבא. לבדיקה: פתח «ספק, מודל ומפתח» והדבק מפתח פעיל חדש.`
    };
  }
  if (/403|forbidden|not.?approved|permission/.test(lower)) {
    return {
      title: `אין הרשאת גישה לספק (${context})`,
      body: `החשבון או המפתח לא מאושרים למודל הזה.`,
      action: `תיקון אוטומטי: האתר מדלג על המודל וממשיך למודל החזק הבא. אם תרצה להשתמש בספק הזה, אשר אותו בקונסול שלו.`
    };
  }
  if (/429|rate.?limit|quota|resource.?exhaust/.test(lower)) {
    return {
      title: `נגמרה מכסה זמנית (${context})`,
      body: `הספק הגביל בקשות זמנית או שהמכסה היומית הסתיימה.`,
      action: `תיקון אוטומטי: השורות נשמרו בתור ולא אבדו. האתר מחליף ספק או ממתין לחידוש. אפשר גם ללחוץ «⏭ מודל QA הבא».`
    };
  }
  if (/503|502|504|overloaded|unavailable|timeout|abort/.test(lower)) {
    return {
      title: `הספק איטי או לא זמין זמנית (${context})`,
      body: `השרת לא ענה בזמן או עמוס כרגע.`,
      action: `תיקון אוטומטי: האתר מקטין את גודל האצווה ומנסה שוב, ואם הבעיה נמשכת — עובר אוטומטית למודל הבא.`
    };
  }
  if (/failed to fetch|networkerror|cors|typeerror.*fetch/.test(lower)) {
    return {
      title: `שגיאת רשת או חסימת דפדפן (${context})`,
      body: `הדפדפן לא הצליח להגיע לשרת הספק (חיבור אינטרנט, VPN, חוסם פרסומות או חסימת CORS).`,
      action: `תיקון מומלץ: בדוק חיבור אינטרנט/VPN, נסה ספק אחר או לחץ «↻ רענן מכסות וזמינות».`
    };
  }
  return {
    title: `שגיאה לא צפויה (${context})`,
    body: raw.slice(0, 260),
    action: `תיקון אוטומטי: השורות שכבר תורגמו או נבדקו נשמרו בפרויקט. אם זה חוזר, רענן עם Ctrl+Shift+R ונסה להמשיך מהנקודה שנעצרה.`
  };
}

function showAiSelfHeal(err, context = "AI") {
  const box = $("aiSelfHealBox");
  const title = $("aiSelfHealTitle");
  const body = $("aiSelfHealBody");
  const action = $("aiSelfHealAction");
  if (!box || !title || !body || !action) return;
  const diag = diagnoseUnexpectedError(err, context);
  title.textContent = diag.title;
  body.textContent = diag.body;
  action.textContent = diag.action;
  box.classList.remove("hidden");
}

$("btnAiSelfHealDismiss")?.addEventListener("click", () => {
  $("aiSelfHealBox")?.classList.add("hidden");
});

window.addEventListener("unhandledrejection", (ev) => {
  const msg = String(ev?.reason?.message || ev?.reason || "");
  if (/abort/i.test(msg)) return;
  if (!$("aiTranslateModal")?.classList.contains("hidden")) {
    showAiSelfHeal(ev.reason, "מערכת");
    // 1.9.5: No beep on unrelated background promise rejections.
  }
});

// 1.8.87: Background Keep-Alive (Wake Lock + Web Lock + Dynamic Tab Title + Desktop Notification + Chime)
const BASE_DOC_TITLE = document.title || "AtlasSub";
let aiWakeLock = null;
let aiRunLockRelease = null;
let aiWasRunning = false;
let aiNotifAsked = false;

async function acquireKeepAlive() {
  if (!aiWakeLock && "wakeLock" in navigator) {
    try {
      aiWakeLock = await navigator.wakeLock.request("screen");
      aiWakeLock.addEventListener("release", () => { aiWakeLock = null; }, { once: true });
    } catch {}
  }
  if (!aiRunLockRelease && navigator.locks?.request) {
    try {
      navigator.locks.request("atlassub-active-job", () => new Promise((resolve) => {
        aiRunLockRelease = resolve;
      })).catch(() => {});
    } catch {}
  }
  if (!aiNotifAsked && "Notification" in window && Notification.permission === "default") {
    aiNotifAsked = true;
    try { Notification.requestPermission().catch(() => {}); } catch {}
  }
}

function releaseKeepAlive() {
  try { aiWakeLock?.release?.(); } catch {}
  aiWakeLock = null;
  if (aiRunLockRelease) {
    try { aiRunLockRelease(); } catch {}
    aiRunLockRelease = null;
  }
}

function playCompletionChime() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const notes = [523.25, 659.25, 783.99]; // C5 -> E5 -> G5
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      const start = ctx.currentTime + i * 0.14;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.08, start + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.28);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.3);
    });
    setTimeout(() => { try { ctx.close(); } catch {} }, 1200);
  } catch {}
}

function playErrorChime({ fatal = false } = {}) {
  // 1.9.5: Strict silence policy — play ONLY on a real fatal error that stops translation or QA.
  if (!fatal) return;
  if (window.__lastErrChimeAt && Date.now() - window.__lastErrChimeAt < 60000) return;
  window.__lastErrChimeAt = Date.now();
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const notes = [330, 261.63]; // E4 -> C4 gentle low double-tone
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "triangle";
      osc.frequency.value = freq;
      const start = ctx.currentTime + i * 0.18;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.07, start + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.22);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.24);
    });
    setTimeout(() => { try { ctx.close(); } catch {} }, 1000);
  } catch {}
}

function notifyRunComplete(title, body) {
  playCompletionChime();
  try {
    if ("Notification" in window && Notification.permission === "granted") {
      new Notification(title, { body, icon: "./icon.svg", tag: "atlassub-done", silent: true });
    }
  } catch {}
}

function syncKeepAliveAndTitle({ running, waiting, phaseKey, c }) {
  if (running || waiting) {
    if (!aiWasRunning && running) void acquireKeepAlive();
    aiWasRunning = running;
    const label = phaseKey === "waiting" ? "⏸ ממתין למכסה"
      : phaseKey === "slow" ? "⚠ איטי"
      : phaseKey === "qa-code" ? `🔧 קוד QA`
      : phaseKey === "qa-ai" ? `🔍 בקרת איכות ${c.qaPct}%`
      : phaseKey === "qa-adjudicate" ? `⚖ הכרעה QA`
      : `✨ מתרגם ${c.translatedPct}%`;
    document.title = `${label} | ${BASE_DOC_TITLE}`;
    return;
  }
  if (aiWasRunning) {
    aiWasRunning = false;
    releaseKeepAlive();
    if (c.total > 0 && c.missing === 0 && c.qaRemaining === 0 && !c.qaUncertain) {
      document.title = `🎉 הכל הושלם בהצלחה! | ${BASE_DOC_TITLE}`;
      notifyRunComplete("AtlasSub — הכל הושלם בהצלחה!", `כל ${c.total} השורות תורגמו ונבדקו במלואן בהצלחה.`);
    } else if (c.total > 0 && c.missing === 0) {
      // Silent intermediate state: no sound until BOTH Step 1 and Step 2 finish completely.
      document.title = `⏸ שלב 2 ממתין (${c.qaPct}%) | ${BASE_DOC_TITLE}`;
    } else {
      document.title = BASE_DOC_TITLE;
    }
  }
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && aiWasRunning && !aiWakeLock) {
    void acquireKeepAlive();
  }
});

// 1.8.89: Minimize/expand toggle for #aiBgStatus
const BG_MIN_KEY = "meir_substudio_bg_minimized_v1";
function applyBgMinimized(minimized) {
  const chip = $("aiBgStatus");
  const btn = $("aiBgStatusMin");
  if (!chip || !btn) return;
  chip.classList.toggle("is-minimized", minimized);
  btn.textContent = minimized ? "⤢" : "—";
  btn.title = minimized ? "הגדל חלונית מצב" : "מזער חלונית מצב";
  btn.setAttribute("aria-label", btn.title);
  btn.setAttribute("aria-expanded", String(!minimized));
}
try { applyBgMinimized(localStorage.getItem(BG_MIN_KEY) === "1"); } catch {}
$("aiBgStatusMin")?.addEventListener("click", (ev) => {
  ev.stopPropagation();
  applyBgMinimized(true);
  try { localStorage.setItem(BG_MIN_KEY, "1"); } catch {}
});
$("aiBgStatus")?.addEventListener("click", () => {
  const chip = $("aiBgStatus");
  if (!chip?.classList.contains("is-minimized")) return;
  applyBgMinimized(false);
  try { localStorage.setItem(BG_MIN_KEY, "0"); } catch {}
});

// 1.8.90: One-click copy buttons inside settings browser tips
document.addEventListener("click", (ev) => {
  const btn = ev.target?.closest?.("[data-copy-text]");
  if (!btn) return;
  const txt = btn.getAttribute("data-copy-text") || "";
  if (!txt) return;
  navigator.clipboard?.writeText(txt).then(
    () => showToast(`הועתק: ${txt}`, "success"),
    () => showToast(`העתק ידנית: ${txt}`, "info")
  );
});
