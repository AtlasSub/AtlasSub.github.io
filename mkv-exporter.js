// =========================================================================
// 🎞️ מנוע ייצוא MKV עם כתוביות צמודות (Soft-Subs, Lossless -c copy)
// מצב 1: איחוד ישירות בדפדפן (FFmpeg.wasm) לקבצים עד ~1.5GB
// מצב 2: סקריפט אקספרס 1-Click לקבצי ענק (4GB–100GB+) ללא הגבלת RAM
// =========================================================================

export const BROWSER_MUX_SAFE_LIMIT_BYTES = 1.5 * 1024 * 1024 * 1024; // 1.5 GB

export function triggerBlobDownload(content, filename, mime = "application/octet-stream") {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

// Single-thread core. The worker entry point is served on the same origin as the site.
const FFMPEG_CORE_BASE = "https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm";
export const PREVIEW_MAX_DURATION = 5 * 60 * 60;

async function withMediaFile(file, onProgress, run, signal) {
  signal?.throwIfAborted();
  const { FFmpeg } = await import("./vendor/ffmpeg/index.js");
  signal?.throwIfAborted();
  const ff = new FFmpeg();
  let timer;
  const stop = () => ff.terminate();
  signal?.addEventListener("abort", stop, { once: true });
  try {
    onProgress?.(5, "טוען את מנוע המדיה...");
    timer = setTimeout(stop, 90000);
    await ff.load({
      coreURL: `${FFMPEG_CORE_BASE}/ffmpeg-core.js`,
      wasmURL: `${FFMPEG_CORE_BASE}/ffmpeg-core.wasm`
    });
    clearTimeout(timer);
    signal?.throwIfAborted();
    await ff.createDir("/source");
    const ext = file.name.match(/\.([a-z0-9]{1,8})$/i)?.[1] || "mkv";
    const name = `video.${ext}`;
    await ff.mount("WORKERFS", { blobs: [{ name, data: file }] }, "/source");
    signal?.throwIfAborted();
    ff.on("progress", ({ progress }) => {
      if (Number.isFinite(progress)) onProgress?.(Math.min(95, Math.max(10, Math.round(progress * 90))), "מעבד את הקובץ במכשיר...");
    });
    return await run(ff, `/source/${name}`);
  } catch (err) {
    signal?.throwIfAborted();
    throw err instanceof Error ? err : new Error(String(err || "מנוע המדיה לא זמין."));
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
    stop();
  }
}

async function execChecked(ff, args, message, timeout = 180000) {
  if (await ff.exec(args, timeout) !== 0) throw new Error(message);
}

let probeSerial = 0;
async function readProbe(ff, input) {
  // This single-thread core can return -1 even after writing a complete JSON report.
  const path = `/probe-${++probeSerial}.json`;
  const code = await ff.ffprobe(["-v", "error", "-show_streams", "-show_format", "-of", "json", "-o", path, input], 20000);
  try {
    if (code !== 0 && code !== -1) throw new Error();
    const meta = JSON.parse(await ff.readFile(path, "utf8"));
    if (!Array.isArray(meta.streams) || !meta.streams.length || !meta.format) throw new Error();
    return meta;
  } catch { throw new Error("לא ניתן לקרוא את רצועות הקובץ."); }
}

async function countSubtitlePackets(ff, input) {
  const path = `/sub-count-${++probeSerial}.json`;
  try {
    const status = await ff.ffprobe(["-v", "error", "-select_streams", "s", "-count_packets", "-show_entries", "stream=index,nb_read_packets", "-of", "json", "-o", path, input], 180000);
    if (status !== 0 && status !== -1) throw new Error();
    const result = JSON.parse(await ff.readFile(path, "utf8"));
    if (!Array.isArray(result.streams)) throw new Error();
    return result.streams.map((s) => {
      if (!Number.isInteger(s.index)) throw new Error();
      const count = s.nb_read_packets === "N/A" || s.nb_read_packets == null ? 0 : Number(s.nb_read_packets);
      if (!Number.isSafeInteger(count) || count < 0) throw new Error();
      return count;
    });
  } catch {
    throw new Error("לא ניתן לאמת את רצועות הכתוביות ב-MKV. הקובץ לא הורד; אפשר לנסות איחוד מקומי עם FFmpeg.");
  } finally { await ff.deleteFile(path).catch(() => {}); }
}

export async function probeMediaTracks(file, signal) {
  return withMediaFile(file, null, async (ff, input) => {
    const meta = await readProbe(ff, input);
    const kind = { video: 1, audio: 2, subtitle: 17 };
    return (meta.streams || []).filter((s) => kind[s.codec_type]).map((s, i) => ({
      number: i + 1, type: kind[s.codec_type], codec: s.codec_name || "",
      lang: s.tags?.language || "und", name: s.tags?.title || "",
      isDefault: Boolean(s.disposition?.default), isForced: Boolean(s.disposition?.forced)
    }));
  }, signal);
}

const AUDIO_PREVIEW_MAX_BYTES = 384 * 1024 * 1024;
const AUDIO_FLAC_LAYOUTS = new Set(['mono','stereo','2.1','3.0','3.0(back)','quad','quad(side)','4.0','4.1','5.0','5.0(side)','5.1','5.1(side)','6.1','7.1']);
const AUDIO_CONTAINER = Object.freeze({
  aac:{ext:'m4a', mime:'audio/mp4; codecs="mp4a.40.2"',options:['-movflags','+faststart']},
  opus:{ext:'opus',mime:'audio/ogg; codecs="opus"',options:[]},
  vorbis:{ext:'ogg',mime:'audio/ogg; codecs="vorbis"',options:[]},
  mp3:{ext:'mp3',mime:'audio/mpeg',options:[]},
  flac:{ext:'flac',mime:'audio/flac',options:[]}
});
export async function prepareAudioPreview(file, audioIndex, onProgress, signal, supports = () => true) {
  if (!Number.isSafeInteger(audioIndex) || audioIndex < 0) throw new Error("רצועת שמע לא תקינה.");
  return withMediaFile(file, onProgress, async (ff, input) => {
    const meta = await readProbe(ff, input);
    const target = (meta.streams || []).filter((s) => s.codec_type === "audio")[audioIndex];
    if (!target) throw new Error("רצועת השמע לא נמצאה בקובץ.");
    const duration = Number(meta.format?.duration);
    if (!Number.isFinite(duration) || duration <= 0 || duration > PREVIEW_MAX_DURATION) {
      throw new Error("חילוץ רצועת שמע בדפדפן דורש אורך ידוע של עד 5 שעות. אפשר לבחור רצועה ב-VLC.");
    }
    const channels = Number(target.channels), sampleRate = Number(target.sample_rate);
    const formatStart = Number(meta.format.start_time), audioStart = Number(target.start_time);
    const common = ["-copyts","-start_at_zero","-i",input,"-map",`0:a:${audioIndex}`,"-vn","-sn","-dn","-t",String(duration + 1),"-fs",String(AUDIO_PREVIEW_MAX_BYTES)];
    const copied = AUDIO_CONTAINER[target.codec_name];
    const releaseBytes = async (dest,mime,mode) => {
      const bytes = await ff.readFile(dest);
      if (!bytes.byteLength || bytes.byteLength >= AUDIO_PREVIEW_MAX_BYTES - 1024 * 1024) throw new Error("רצועת השמע גדולה מדי לניגון חלופי מלא בדפדפן. אפשר לפתוח את הווידאו ב־VLC.");
      return {blob:new Blob([bytes],{type:mime}),mode,sampleRate,channels,codec:target.codec_name};
    };
    // If the browser can decode this format and its presentation start matches
    // the container, changing only the container preserves the compressed stream.
    if (copied && supports(copied.mime) && Number.isFinite(audioStart) && Number.isFinite(formatStart) && Math.abs(audioStart - formatStart) <= .002) {
      const out = `/preview-copy.${copied.ext}`;
      try {
        await execChecked(ff,[...common,"-c:a","copy",...copied.options,out],"לא ניתן להעתיק את רצועת השמע למכל נתמך.",180000);
        return await releaseBytes(out,copied.mime,'copy');
      } catch {
        signal?.throwIfAborted();
        await ff.deleteFile(out).catch(() => {});
      }
    }
    if (!supports('audio/flac') || !Number.isInteger(channels) || channels < 1 || channels > 8 ||
        !Number.isInteger(sampleRate) || sampleRate < 1 || sampleRate > 655350 ||
        (channels > 2 && !AUDIO_FLAC_LAYOUTS.has(target.channel_layout))) {
      throw new Error("הרצועה לא נתמכת בהשמעה המקורית או כ־FLAC בלי שינוי במספר הערוצים. אפשר לבחור אותה ב־VLC.");
    }
    const bits = Number(target.bits_per_raw_sample || target.bits_per_sample);
    // FLAC keeps sample rate and supported channel layout. It has a maximum
    // 24-bit exact PCM path in this engine; prefer 16-bit only for known 16-bit sources.
    // Resampling is used only to pad/trim timestamp gaps, never to force 48 kHz.
    const format = bits > 0 && bits <= 16 ? 's16' : 's32';
    const out = '/preview.flac';
    await execChecked(ff,[...common,"-af","aresample=async=1:first_pts=0","-c:a","flac","-sample_fmt",format,"-compression_level","3",out],
      "לא ניתן להכין רצועת שמע מקומית באיכות מתאימה. ייתכן שהקודק לא נתמך או שהעיבוד התארך.",300000);
    if (signal?.aborted) signal.throwIfAborted();
    return releaseBytes(out,'audio/flac','flac');
  }, signal);
}

export async function extractEmbeddedSubtitle(file, subIndex, onProgress, signal) {
  if (!Number.isSafeInteger(subIndex) || subIndex < 0) throw new Error("רצועת כתוביות לא תקינה.");
  return withMediaFile(file, onProgress, async (ff, input) => {
    const meta = await readProbe(ff, input);
    const stream = (meta.streams || []).filter((s) => s.codec_type === "subtitle")[subIndex];
    if (!stream) throw new Error("רצועת הכתוביות לא נמצאה.");
    const ass = /^(ass|ssa)$/.test(stream.codec_name);
    if (!ass && !/^(subrip|mov_text|webvtt|text)$/.test(stream.codec_name)) {
      throw new Error("הרצועה אינה כתובית טקסט נתמכת. כתוביות תמונה, כגון PGS, אינן ניתנות לעריכה כאן.");
    }
    const ext = ass ? "ass" : stream.codec_name === "webvtt" ? "vtt" : "srt";
    await execChecked(ff, ["-i", input, "-map", `0:s:${subIndex}`, "-c:s", ass || ext === "vtt" ? "copy" : "srt",
      "-fs", "16000000", `/subtitle.${ext}`], "לא ניתן לחלץ את הכתובית מקובץ הווידאו.");
    const data = await ff.readFile(`/subtitle.${ext}`);
    if (!data.byteLength || data.byteLength >= 15900000) throw new Error("הכתובית ריקה או גדולה מדי לחילוץ בטוח בדפדפן.");
    const fonts = [];
    if (ass) {
      let totalFontBytes = 0;
      for (const track of (meta.streams || []).filter((s) => s.codec_type === "attachment" && /\.(ttf|otf|woff2?)$/i.test(s.tags?.filename || "")).slice(0, 24)) {
        const size = Number(track.extradata_size);
        if (!Number.isSafeInteger(size) || size <= 0 || size > 6_000_000 || totalFontBytes + size > 16_000_000) continue;
        const dest = `/embedded-font-${fonts.length}`;
        const ret = await ff.exec([`-dump_attachment:${track.index}`, dest, "-i", input, "-map", "0:v:0", "-frames:v", "0", "-c", "copy", "-f", "null", "-"], 15000);
        // Attachment extraction is optional; never lose the subtitle if a font is malformed.
        if (ret === 0) {
          const font = await ff.readFile(dest).catch(() => null);
          if (font?.byteLength && font.byteLength === size) {
            totalFontBytes += font.byteLength;
            fonts.push(font);
          }
          await ff.deleteFile(dest).catch(() => {});
        }
      }
    }
    return { file: new File([data], `${file.name.replace(/\.[^.]+$/, "")} - ${subIndex + 1}${/^[a-z0-9-]{2,24}$/i.test(stream.tags?.language || "") ? ` ${stream.tags.language}` : ""}.${ext}`, { type: "text/plain" }), fonts };
  }, signal);
}

export async function muxMkvInBrowser({
  videoFile,
  mainSubContent,
  mainSubExt = "ass",
  origEnSubContent = "",
  extraSubTracks = [],
  existingTracks = [],
  defaultSubChoice = "new_he",
  defaultAudioChoice = "keep",
  outputBaseName = "video_he",
  onProgress
}) {
  if (!videoFile) throw new Error("יש לטעון קובץ וידאו תחילה");
  if (videoFile.size > BROWSER_MUX_SAFE_LIMIT_BYTES) {
    throw new Error(`הקובץ שוקל ${(videoFile.size / (1024 ** 3)).toFixed(2)}GB — מעל מגבלת הזיכרון של דפדפן (~1.5GB). השתמש בכפתור "🚀 איחוד מקומי עם FFmpeg" כדי לאחד קבצי 4GB+ תוך שניות!`);
  }

  return withMediaFile(videoFile, onProgress, async (ff, inVidName) => {
  const vExt = (videoFile.name.split(".").pop() || "mkv").toLowerCase();

  const meta = await readProbe(ff, inVidName);
  const originalSubs = meta.streams.filter((t) => t.codec_type === "subtitle");
  const originalAudio = meta.streams.filter((t) => t.codec_type === "audio");
  const convertOriginal = /^(mp4|m4v|mov)$/.test(vExt);
  const enc = new TextEncoder();
  const subFiles = [];
  const mainSubName = `sub_he.${mainSubExt}`;
  await ff.writeFile(mainSubName, enc.encode(mainSubContent));
  subFiles.push({ id: "new_he", file: mainSubName, lang: "heb", title: "עברית (Meir SubStudio)" });

  if (origEnSubContent) {
    await ff.writeFile("sub_orig_en.srt", enc.encode(origEnSubContent));
    subFiles.push({ id: "orig_en", file: "sub_orig_en.srt", lang: "eng", title: "English (Original)" });
  }

  for (let i = 0; i < extraSubTracks.length; i++) {
    const tr = extraSubTracks[i];
    const fName = `sub_extra_${i}.${tr.ext || "srt"}`;
    await ff.writeFile(fName, enc.encode(tr.content));
    subFiles.push({ id: tr.id, file: fName, lang: tr.lang || "und", title: tr.title || tr.name });
  }

  onProgress?.(10, "בודק את רצועות הכתוביות לפני האיחוד...");
  for (const sub of subFiles) {
    const counts = await countSubtitlePackets(ff, sub.file);
    if (counts.length !== 1 || !counts[0]) throw new Error(`אין שורות כתובית תקינות ברצועה: ${sub.title || sub.lang}`);
    sub.expected = counts[0];
  }
  const originalCounts = originalSubs.length && !convertOriginal ? await countSubtitlePackets(ff, inVidName) : [];
  const args = ["-i", inVidName];
  subFiles.forEach((sf) => args.push("-i", sf.file));

  // מיפוי מפורש ובטוח: וידאו + שמע + הכתוביות החדשות ראשונות (אינדקס 0,1...) + כתוביות קיימות
  args.push("-map", "0:v", "-map", "0:a?");
  subFiles.forEach((_, idx) => args.push("-map", `${idx + 1}:s:0`));
  args.push("-map", "0:s?", "-map", "0:t?");

  args.push("-c:v", "copy", "-c:a", "copy", "-c:t", "copy");
  args.push("-c:s", convertOriginal ? "srt" : "copy");
  subFiles.forEach((sf, idx) => args.push(`-c:s:${idx}`, /\.(ass|ssa)$/.test(sf.file) ? "ass" : "srt"));

  // Per-stream flags preserve forced/default semantics without guessing from UI state.
  const desired = subFiles.findIndex((sub) => sub.id === defaultSubChoice);
  const exIdx = Number(defaultSubChoice.match(/^existing_sub_(\d+)$/)?.[1]);
  const selected = desired >= 0 ? desired : exIdx < originalSubs.length ? subFiles.length + exIdx : 0;
  subFiles.forEach((sf, idx) => {
    args.push(`-metadata:s:s:${idx}`, `language=${sf.lang}`);
    args.push(`-metadata:s:s:${idx}`, `title=${sf.title || sf.lang}`);
  });
  for (let idx = 0; idx < subFiles.length + originalSubs.length; idx++) {
    args.push(`-disposition:s:${idx}`, idx === selected ? "+default" : "-default");
  }
  const audioIndex = Number(defaultAudioChoice.match(/^existing_audio_(\d+)$/)?.[1]);
  if (audioIndex < originalAudio.length) originalAudio.forEach((_, idx) => {
    args.push(`-disposition:a:${idx}`, idx === audioIndex ? "+default" : "-default");
  });

  const outName = "output.mkv";
  args.push("-y", outName);

  await execChecked(ff, args, "ייצוא MKV נכשל. בדוק שהפורמטים נתמכים או השתמש באיחוד במחשב.");
  onProgress?.(96, "בודק את רצועות הכתוביות בקובץ שנוצר...");
  const outputCounts = await countSubtitlePackets(ff, outName);
  if (outputCounts.length !== subFiles.length + originalSubs.length) {
    throw new Error(`בקובץ נוצרו ${outputCounts.length} רצועות כתוביות במקום ${subFiles.length + originalSubs.length}. הקובץ לא הורד.`);
  }
  const expectations = [...subFiles.map((s) => s.expected), ...originalCounts];
  const mismatch = expectations.findIndex((expected, idx) => outputCounts[idx] !== expected);
  if (mismatch >= 0) {
    const title = subFiles[mismatch]?.title || originalSubs[mismatch - subFiles.length]?.tags?.title || String(mismatch + 1);
    throw new Error(`ברצועה ${title} נמצאו ${outputCounts[mismatch]} שורות/מנות במקום ${expectations[mismatch]}. הקובץ לא הורד.`);
  }
  onProgress?.(99, "מכין הורדה...");
  const outData = await ff.readFile(outName);
  if (!outData.byteLength) throw new Error("קובץ ה-MKV שנוצר ריק.");
  triggerBlobDownload(new Blob([outData], { type: "video/x-matroska" }), `${outputBaseName}.mkv`, "video/x-matroska");
  onProgress?.(100, `אומתו ${outputCounts.length} רצועות כתוביות. ההורדה נשלחה לדפדפן.`);
  });
}

// Download a local FFmpeg script for files too large to mux safely in the browser.
const textFormats = new Set(["ass", "ssa", "srt", "vtt", "sbv"]);
const quoteSh = (value) => `'${String(value).replaceAll("'", `'"'"'`)}'`;
const quoteBat = (value) => `"${String(value).replaceAll("%", "%%")}"`;
export function exportUnlimitedMkvMuxBundle({
  platform = "win",
  videoFileName = "movie.mkv",
  mainSubContent,
  mainSubExt = "ass",
  origEnSubContent = "",
  extraSubTracks = [],
  existingTracks = [],
  defaultSubChoice = "new_he",
  defaultAudioChoice = "keep",
  outputBaseName = "movie_HE"
}) {
  if (!/^[^\\/\u0000-\u001f\u007f]+$/.test(videoFileName) || /^[.-]{1,2}$/.test(videoFileName) || (platform === "win" && /[:*?"<>|]/.test(videoFileName))) {
    throw new Error("שם קובץ הווידאו אינו מתאים לסקריפט. שנה אותו ובחר שוב את הקובץ.");
  }
  const safeBase = String(outputBaseName || "movie_HE").replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, "_").replace(/[. ]+$/, "").trim() || "movie_HE";
  const normalizedExt = (ext) => textFormats.has(String(ext).toLowerCase()) ? String(ext).toLowerCase() : "srt";
  const under = (value) => String(value || "").replace(/[^a-z0-9-]/gi, "");
  const mainExt = normalizedExt(mainSubExt);
  const outMkvFile = `${safeBase}_substudio.mkv`;
  if (outMkvFile.toLowerCase() === videoFileName.toLowerCase()) throw new Error("שם הייצוא זהה לשם המקור. בחר שם אחר.");
  const subs = [{ id: "new_he", file: `${safeBase}_HE.${mainExt}`, ext: mainExt, lang: "heb", content: mainSubContent }];
  if (origEnSubContent) subs.push({ id: "orig_en", file: `${safeBase}_EN_orig.srt`, ext: "srt", lang: "eng", content: origEnSubContent });
  extraSubTracks.forEach((tr, i) => {
    const lang = under(tr.lang) || "und", ext = normalizedExt(tr.ext);
    subs.push({ id: tr.id, file: `${safeBase}_${lang}_${i + 1}.${ext}`, ext, lang, content: tr.content });
  });
  const prefix = platform === "win" ? ".\\" : "./";
  const args = ["-nostdin", "-n", "-i", `${prefix}${videoFileName}`];
  for (const sub of subs) args.push("-i", `${prefix}${sub.file}`);
  args.push("-map", "0:v", "-map", "0:a?");
  subs.forEach((_, i) => args.push("-map", `${i + 1}:s:0`));
  args.push("-map", "0:s?", "-map", "0:t?", "-c", "copy");
  if (/\.(mp4|m4v|mov)$/i.test(videoFileName)) args.push("-c:s", "srt");
  subs.forEach((sub, i) => {
    args.push(`-c:s:${i}`, /^(ass|ssa)$/.test(sub.ext) ? "ass" : "srt");
    args.push(`-metadata:s:s:${i}`, `language=${sub.lang}`);
  });
  const existingSubs = existingTracks.filter((t) => t.type === 17);
  const desiredSub = subs.findIndex((sub) => sub.id === defaultSubChoice);
  const existingIndex = Number(defaultSubChoice.match(/^existing_sub_(\d+)$/)?.[1]);
  const defaultSub = desiredSub >= 0 ? desiredSub : existingIndex < existingSubs.length ? subs.length + existingIndex : -1;
  // Single option per stream, preserving any original forced/etc. flags.
  subs.concat(existingSubs).forEach((_, i) => args.push(`-disposition:s:${i}`, i === defaultSub ? "+default" : "-default"));
  const a = existingTracks.filter((t) => t.type === 2);
  const defaultAudio = Number(defaultAudioChoice.match(/^existing_audio_(\d+)$/)?.[1]);
  if (defaultAudio < a.length) a.forEach((_, i) => args.push(`-disposition:a:${i}`, i === defaultAudio ? "+default" : "-default"));
  args.push(`${prefix}${outMkvFile}`);

  const win = platform === "win";
  const command = `ffmpeg ${args.map(win ? quoteBat : quoteSh).join(" ")}`;
  if (win && command.length > 7900) throw new Error("פקודת האיחוד ארוכה מדי ל-Windows. קצר שמות או הפחת את מספר רצועות הכתוביות הנוספות.");
  const script = win ? [
    "@echo off", "setlocal DisableDelayedExpansion", "chcp 65001 >nul", 'pushd "%~dp0" || exit /b 1',
    "where ffmpeg >nul 2>nul || (echo Install FFmpeg and add it to PATH first. & pause & exit /b 1)",
    `if exist ${quoteBat(prefix + outMkvFile)} (echo Output already exists. & pause & exit /b 1)`,
    command, "if errorlevel 1 (echo FFmpeg failed. No existing file was overwritten. & pause & exit /b 1)",
    "echo Done. The MKV is in this folder.", "pause", "popd"
  ].join("\r\n") + "\r\n" : [
    "#!/usr/bin/env bash", "set -e", 'cd -- "$(dirname -- "$0")"',
    'command -v ffmpeg >/dev/null || { echo "Install FFmpeg first."; exit 1; }',
    `if [ -e ${quoteSh(prefix + outMkvFile)} ]; then echo "Output already exists." >&2; exit 1; fi`, command,
    'echo "Done. The MKV is in this folder."'
  ].join("\n") + "\n";
  subs.forEach((sub, i) => {
    const download = () => triggerBlobDownload(sub.content, sub.file, "text/plain;charset=utf-8");
    if (i === 0) download(); else setTimeout(download, 300 * i);
  });
  setTimeout(() => triggerBlobDownload(script, `Mux_${safeBase}.${win ? "bat" : "sh"}`, win ? "application/x-bat" : "text/x-shellscript"), 300 * subs.length);
}
