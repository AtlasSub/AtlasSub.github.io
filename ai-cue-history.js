// Only translations applied by this version are attributable to AI. Never guess from language or from "original".
export function hasAiTranslation(cue) {
  return typeof cue.aiTranslation?.before === "string" && cue.aiTranslation.applied === cue.text;
}

export function applyAiTranslation(cue, translated, provenance = {}) {
  const prev = hasAiTranslation(cue) ? cue.aiTranslation : null;
  if (prev && prev.applied !== translated) pushPreviousAi(cue, prev.applied);
  const before = prev ? prev.before : (cue.text ?? "");
  if (!cue.original) cue.original = cue.text || "";
  cue.text = translated;
  if (translated !== before) cue.aiTranslation = { before, applied: translated,
    // Provenance (1.8.55): who translated, who QA-fixed. A QA fix never
    // erases the original translator; a retranslation replaces it.
    translator: provenance.translator || prev?.translator || "",
    translatorTier: provenance.translatorTier ?? prev?.translatorTier,
    qaFixer: provenance.qaFixer || (provenance.translator ? "" : prev?.qaFixer || "") };
  else delete cue.aiTranslation;
}

export function setManualCueText(cue, next) {
  if (cue.text !== next && hasAiTranslation(cue)) pushPreviousAi(cue, cue.aiTranslation.applied);
  if (cue.text !== next) delete cue.aiTranslation;
  cue.text = next;
}

export function removeAiTranslation(cue) {
  if (!hasAiTranslation(cue)) return false;
  pushPreviousAi(cue, cue.aiTranslation.applied);
  cue.text = cue.aiTranslation.before;
  delete cue.aiTranslation;
  return true;
}

// Short per-cue stack of earlier AI translations, newest last. Lets the editor
// restore a previous translation after a retranslation, edit or revert.
const MAX_PREVIOUS_AI = 6;
function pushPreviousAi(cue, value) {
  if (typeof value !== "string" || !value) return;
  const list = Array.isArray(cue.aiPrevious) ? cue.aiPrevious : (cue.aiPrevious = []);
  if (list[list.length - 1] !== value) list.push(value);
  while (list.length > MAX_PREVIOUS_AI) list.shift();
}
export function previousAiTranslation(cue) {
  const list = Array.isArray(cue.aiPrevious) ? cue.aiPrevious : [];
  for (let i = list.length - 1; i >= 0; i--) if (typeof list[i] === "string" && list[i] && list[i] !== cue.text) return list[i];
  return "";
}
export function restorePreviousAiTranslation(cue) {
  const value = previousAiTranslation(cue);
  if (!value) return false;
  applyAiTranslation(cue, value);
  return true;
}
