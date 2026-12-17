import assert from 'node:assert/strict';
import { analyzeSubtitlesQa, planOverlapFixes, qaLineWrap, countSubtitleChars, parseAssDocument } from '../subtitle-engine.js';
const cue = (id, start, end, text, extra = {}) => Object.freeze({ id, start, end, text, ...extra });
const long = 'באקדמיית טנבי יש קבוצת תלמידים שמייצגת את כל הכיתה שלנו.';
const split = qaLineWrap(long);
assert.equal(split.replace('\n', ' '), long);
assert.equal(split.split('\n').length, 2);
assert(split.split('\n').every((line) => countSubtitleChars(line) <= 42));
assert.equal(qaLineWrap(`${long} ${long}`), `${long} ${long}`);
assert.equal(qaLineWrap('- ' + long), '- ' + long);
assert.equal(qaLineWrap(long + '\nשלום'), long + '\nשלום');
assert.equal(qaLineWrap('א'.repeat(43) + ' ב').includes('\n'), false);
const cues = [cue('punct', 30, 33, 'שלום , מה נשמע ?'), cue('second', 4, 4.67, 'אוי.'), cue('first', 1, 4.09, 'בסדר'),
  cue('long', 7, 14.8, long), cue('fast', 16, 16.2, 'הכתובית הזאת מופיעה מהר מדי!'), cue('mixed', 35, 38, 'כן , זה awkward.'),
  cue('number', 39, 42, 'מחיר 2.4 , בדיוק.'), cue('styled', 43, 46, '<i>שלום</i> , עולם!')];
const frozenSnapshot = JSON.stringify(cues);
const report = analyzeSubtitlesQa(Object.freeze(cues));
assert.equal(JSON.stringify(cues), frozenSnapshot);
assert.equal(report.maxCpsCue, 'fast');
assert.deepEqual(report.issues.find((i) => i.cueId === 'second').findings.map((f) => f.kind), ['short','overlap']);
assert.equal(report.issues.find((i) => i.cueId === 'second').findings.at(-1).withId, 'first');
assert.deepEqual(report.issues.find((i) => i.cueId === 'long').findings.map((f) => f.kind), ['long','width']);
assert.deepEqual(report.proposals.map(({ cueId, kind }) => [cueId, kind]), [['first','overlap'],['second','short'],['long','width'],['fast','speed'],['punct','punctuation']]);
assert.equal(report.proposals[0].newEnd, 3.96);
assert.equal(report.proposals[1].kind, 'short');
assert.equal(report.proposals[1].newEnd, 4.7, 'a short cue extends to the minimum duration when the gap allows it');
assert.equal(report.proposals[2].proposed, split);
assert.equal(report.proposals[3].kind, 'speed');
assert.equal(report.proposals[3].newEnd, 17.65, 'a fast cue extends to the reading target when the gap allows it');
assert.equal(report.proposals[4].proposed, 'שלום, מה נשמע?');
const first = cue('A', 1, 4.11, 'א');
const far = cue('B', 2, 3, 'ב');
const close = cue('C', 4, 5, 'ג');
assert.equal(planOverlapFixes([first, far, close]).fixes.length, 0, 'a short collision cannot mask a long one on the same cue');
const exact = cue('exact', 5, 5.7, 'א');
assert(!analyzeSubtitlesQa([exact]).issues.length, 'exactly 0.70 seconds is within the limit');
const crowded = cue('crowded', 6, 6.8, 'זמן קצר');
assert(!planOverlapFixes([crowded, cue('after', 6.71, 8, 'ב')]).fixes.length, 'closer than minimum duration after a cut');
const fast = cue('reads', 7, 8.08, 'כתובית ארוכה למדי');
assert(!planOverlapFixes([fast, cue('next', 8, 9, 'ב')]).fixes.length, 'proposed cut would make the cue too fast');
const multi = [cue('a', 0, 1.11, 'א'), cue('b', 0.99, 2, 'ב'), cue('c', 1.04, 2, 'ג')];
assert.deepEqual(planOverlapFixes(multi).fixes[0].peers, ['b','c']);
assert.equal(analyzeSubtitlesQa(multi).overlaps, 2, 'count impacted cues, not pairs');
const older = [cue('old', 0, 100, 'א'), ...Array.from({ length: 75 }, (_, i) => cue(`mid${i}`, i + 1, i + 1.72, 'ב'))];
assert.equal(analyzeSubtitlesQa(older).overlaps, 75, 'non-adjacent matches beyond 60 rows still count');
const tight = [cue('rush', 10, 10.3, 'הכתובית הזאת מופיעה מהר מדי!'), cue('next', 10.5, 12, 'ב')];
const tightReport = analyzeSubtitlesQa(tight);
assert.equal(tightReport.proposals.filter((p) => p.kind === 'speed').length, 0, 'no extension when the next cue leaves no room');
assert.match(tightReport.issues.find((i) => i.cueId === 'rush').findings.find((f) => f.kind === 'speed').manualReason, /אין מספיק זמן פנוי/);
const empties = [cue('helper', 1, 3, '', { original: '♪' }), cue('blank', 4, 6, ''), cue('real', 7, 10, '', { original: 'Stay with me.' })];
const emptyReport = analyzeSubtitlesQa(empties);
assert.deepEqual(emptyReport.proposals.map((p) => [p.cueId, p.kind]), [['blank', 'empty']], 'only a truly inert empty row gets a delete proposal');
assert(emptyReport.proposals.every((p) => p.delete === true));
const symbolsRow = emptyReport.issues.find((i) => i.cueId === 'helper');
assert.match(symbolsRow.findings[0].manualReason, /טקסט מקור/, 'a symbols-only row is never deleted');
const taggedEmpty = parseAssDocument(`[Script Info]\nPlayResY: 1080\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,{\\k50}
Dialogue: 0,0:00:04.00,0:00:06.00,Default,,0,0,0,karaoke,
Dialogue: 0,0:00:07.00,0:00:09.00,Default,,0,0,0,,{\\p1}m 0 0 l 5 0 5 5
`);
const taggedReport = analyzeSubtitlesQa(taggedEmpty.cues, { scriptHeight: 1080 });
assert.equal(taggedReport.proposals.filter((p) => p.kind === 'empty').length, 0, 'tag-only, effect and drawing events are never disposable');
assert.equal(taggedReport.issues.filter((i) => i.findings.some((f) => f.kind === 'empty' && /תגי עיצוב או אפקט/.test(f.manualReason || ''))).length, 3);
const realEmpty = emptyReport.issues.find((i) => i.cueId === 'real');
assert.equal(realEmpty.findings.length, 1);
assert.match(realEmpty.findings[0].manualReason, /טקסט מקור/, 'an empty row with source dialogue is never deleted');
const lyric = 'אני יכולה להגיע אפילו לקצהו של עולם לא מוכר.';
const songDoc = parseAssDocument(`[Script Info]\nPlayResY: 1080\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:49.00,0:00:53.40,OP Karaoke,,0,0,0,,{\\k50}${lyric}\n`);
const untouchedSong = analyzeSubtitlesQa(songDoc.cues, { scriptHeight: 1080 });
assert.equal(untouchedSong.proposals.length, 0, 'untouched timed karaoke stays manual');
assert.match(untouchedSong.issues[0].findings.find((f) => f.kind === 'width').manualReason, /שיר או קריוקי/);
const editedLyric = `${lyric} היום`;
const editedSong = [{ ...songDoc.cues[0], text: editedLyric, original: 'I could even go to the ends of an unknown world.' }];
const editedReport = analyzeSubtitlesQa(editedSong, { scriptHeight: 1080 });
const lyricWrap = editedReport.proposals.filter((p) => p.kind === 'width');
assert.equal(lyricWrap.length, 1, 'a translated lower song lyric gets an exact wrap proposal');
assert.equal(lyricWrap[0].proposed.replace('\n', ' '), editedLyric);
assert(lyricWrap[0].proposed.split('\n').every((part) => countSubtitleChars(part) <= 42));
const ass = parseAssDocument(`[Script Info]\nPlayResY: 1080\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:00.00,0:00:02.10,Default,,0,0,0,,שלום {\\i1}עולם , מה נשמע ?\nDialogue: 0,0:00:02.00,0:00:03.00,Default,,0,0,0,,היי!\nDialogue: 1,0:00:00.01,0:00:05.00,OP Romaji,,0,0,0,,{\\k20}kimi {\\k20}no kokoro\n`);
const assReport = analyzeSubtitlesQa(ass.cues, { scriptHeight: 1080 });
assert.equal(assReport.overlaps, 1);
assert.equal(assReport.proposals.length, 0, 'styled/cued ASS and karaoke are not altered');
console.log('PASS QA detail data, grouping, conservative before/after proposals, content/style/romaji preservation and reading constraints');

const longNamed = 'בבית הספר אני נשיאה, וגם ליאורה חברה קבועה במועדון.';
const synthetic = parseAssDocument(`[Script Info]\nPlayResY: 1080\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:00.00,0:00:04.00,English Dialogue Legacy,,0,0,0,,${longNamed}
Dialogue: 0,0:00:05.00,0:00:09.00,English Dialogue Legacy,,0,0,0,,{\\i1}${longNamed}{\\i0}
Dialogue: 0,0:00:10.00,0:00:14.00,English Dialogue Legacy,,0,0,0,,{\\pos(480,190)}${longNamed}
Dialogue: 0,0:00:15.00,0:00:19.00,English Dialogue Legacy,,0,0,0,,בבית הספר {\\i1}אני נשיאה, וגם ליאורה חברה קבועה במועדון.
Dialogue: 0,0:00:20.00,0:00:24.00,OP Song,,0,0,0,,${longNamed}
Dialogue: 0,0:00:25.00,0:00:29.00,English Dialogue Legacy,,0,0,0,,{\\k20}${longNamed}
Dialogue: 0,0:00:30.00,0:00:34.00,English Dialogue Legacy,,0,0,0,Scroll up,${longNamed}
Dialogue: 0,0:00:35.00,0:00:39.00,English Dialogue Legacy,,0,0,0,,${longNamed}\\Nשורה שנייה
Dialogue: 0,0:00:40.00,0:00:44.00,English Dialogue Legacy,,0,0,0,,${longNamed} ${longNamed}
`);
const inspected = analyzeSubtitlesQa(synthetic.cues, { scriptHeight: 1080 });
assert.deepEqual(inspected.proposals.map((p) => [p.index, p.kind]), [[0, 'width'], [1, 'width'], [8, 'speed']]);
assert.equal(inspected.proposals[0].proposed, 'בבית הספר אני נשיאה,\nוגם ליאורה חברה קבועה במועדון.');
for (const p of inspected.proposals.filter((p) => p.kind === 'width')) {
  assert.equal(p.proposed.replace('\n',' '), p.text);
  assert.ok(p.proposed.split('\n').every((part) => countSubtitleChars(part) <= 42));
}
const speedUp = inspected.proposals.find((p) => p.kind === 'speed');
assert.equal(speedUp.oldEnd, 44);
assert.equal(speedUp.newEnd, 46.06, 'a readable extension is proposed when the timeline has room');
assert.equal(inspected.issues.slice(2).filter((iss) => iss.findings.some((f) => f.kind === 'width' && f.manualReason)).length, 7);
console.log('PASS named ASS dialogue and whole-line italic wrapping; direct reasons for positioned, inline, lyric, karaoke, effect, already wrapped and too-long cues');
