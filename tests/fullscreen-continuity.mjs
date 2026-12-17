import assert from 'node:assert/strict';
import {
  parseAssDocument,
  exportAssDocument,
  findMissingAssDialogue,
  looksUntranslatedEnglish,
} from '../subtitle-engine.js';
import {
  prepareTranslationScene,
  translateCueBatch,
} from '../translator-engine.js';
import { applyAiTranslation } from '../ai-cue-history.js';

const header = `[Script Info]
ScriptType: v4.00+
PlayResY: 720
[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,Arial,44,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,2,0,2,20,20,20,1
[Events]
Format: Layer,Start,End,Style,Actor,MarginL,MarginR,MarginV,Effect,Text
`;
const ass = String.raw`Dialogue: 0,0:07:38.11,0:07:40.57,Default,Leader,0,0,0,,Captain Aster opened the Lantern Gate.
Dialogue: 0,0:07:44.16,0:07:46.62,Default,Other,0,0,0,,{\i1}I feel everyone is watching me, do you?{\i0}
Dialogue: 0,0:07:47.62,0:07:50.20,Default,,0,0,0,,This seems like an ordinary day.
Dialogue: 1,0:07:49.62,0:07:49.62,Default,,0,0,0,fx,{\p1}m 0 0 l 5 5
Dialogue: 1,0:07:50.20,0:07:52.00,Default,,0,0,0,fx,{\an8\k40}Kimi no hikari
Dialogue: 0,0:10:10.00,0:10:12.00,Default,Leader,0,0,0,,Captain Aster left the Lantern Gate.`;
const doc = parseAssDocument(header + ass);
assert.equal(doc.cues.length, 5);
const [past, missing, middle, lyrics, next] = doc.cues;
assert.equal(missing.style.italic, true);
assert(looksUntranslatedEnglish(missing.text));
const normal = exportAssDocument(doc, doc.cues, {}, {});
const preview = exportAssDocument(
  doc,
  doc.cues,
  {},
  { previewIds: new Map(doc.cues.map((c, i) => [c, i + 1])) },
);
assert.match(normal, /0:07:44\.16,0:07:46\.62,Default,Other,/);
assert.match(preview, /0:07:44\.16,0:07:46\.62,Default,2,/);
assert.deepEqual(
  parseAssDocument(preview).cues.map((c) => c.text),
  doc.cues.map((c) => c.text),
);
applyAiTranslation(past, 'קפטן אסטר פתח את שער הפנסים.');
const current = [past, middle, next];
const found = findMissingAssDialogue(doc, current);
assert.deepEqual(found.missing, [missing]);
assert.equal(found.matched, 3);
assert.equal(current.length, 3);
assert.equal(past.text, 'קפטן אסטר פתח את שער הפנסים.');
const resumed = prepareTranslationScene(doc.cues, [4], {
  scriptHeight: doc.playResY,
});
assert.equal(resumed.context.length, 0);
assert.equal(resumed.items.length, 1);
assert.deepEqual(resumed.continuity, [
  {
    en: past.original,
    he: past.text,
    recurring: [
      'captain aster',
      'lantern gate',
      'aster',
      'lantern',
      'gate',
      'captain',
    ],
  },
]);
assert.equal(
  prepareTranslationScene(doc.cues, [3], { scriptHeight: doc.playResY }).items
    .length,
  0,
);
let payload;
globalThis.fetch = async (url, init) => {
  if (String(url).endsWith('/models'))
    return new Response(
      JSON.stringify({
        data: [{ owned_by: 'system', id: 'Qwen/Qwen3.8-27B' }],
      }),
      { status: 200 },
    );
  const messages = JSON.parse(init.body).messages;
  payload = JSON.parse(messages[1].content);
  assert(messages[0].content.includes('explicit glossary first'));
  return new Response(
    JSON.stringify({
      choices: [
        {
          message: { content: '[{"i":0,"he":"קפטן אסטר עזב את שער הפנסים."}]' },
        },
      ],
    }),
    { status: 200 },
  );
};
const glossary = 'Lantern Gate = שער הפנסים';
assert.equal(
  (
    await translateCueBatch({
      ...resumed,
      opts: { glossary },
      config: {
        provider: 'modelscope',
        model: 'Qwen/Qwen3.8-27B',
        key: 'fixture-credential',
      },
    })
  ).length,
  1,
);
assert.equal(payload.glossary, glossary);
assert.deepEqual(payload.continuity_examples, resumed.continuity);
assert.equal(payload.translate_these_lines.length, 1);
assert(!JSON.stringify(payload).includes(lyrics.original));
console.log(
  'PASS: ASS styled dialogue and preview IDs, missing-line recovery, saved-term context, glossary precedence and karaoke omission',
);

// Speaker tags are identity metadata, not gender labels. Carry the distant
// subject of explicit source pronouns and a saved first-person Hebrew form,
// not an inference about a different role or about a name with no evidence.
const genderScene = parseAssDocument(
  header +
    String.raw`Dialogue: 0,0:00:00.00,0:00:02.00,Default,Jun,0,0,0,,I am your sister, Ezra.
Dialogue: 0,0:00:03.00,0:00:05.00,Default,Jun,0,0,0,,I am ready.
Dialogue: 0,0:00:07.00,0:00:09.00,Default,Jun,0,0,0,,Rowan left early; she took the key.
Dialogue: 0,0:00:10.00,0:00:12.00,Default,Ezra,0,0,0,,Rowan left with him last year.
Dialogue: 0,0:00:13.00,0:00:15.00,Default,Jun,0,0,0,,Sasha arrived.
Dialogue: 1,0:00:15.00,0:00:16.00,Default,Jun,0,0,0,fx,{\an8\k40}Kimi no hikari
Dialogue: 0,0:02:00.00,0:02:03.00,Default,Jun,0,0,0,,Ezra, are you ready? I am nervous. Did Rowan see Sasha?
Dialogue: 0,0:02:20.00,0:02:23.00,Default,Narrator,0,0,0,,Do you have time?`,
);
applyAiTranslation(genderScene.cues[1], 'אני מוכנה.');
const gen = prepareTranslationScene(genderScene.cues, [6], {
  scriptHeight: 720,
});
assert.equal(gen.items[0].speaker, 'Jun');
assert(gen.characters.some((r) => r.en.includes('she took the key')));
assert(
  gen.characters.some((r) => r.speaker === 'Jun' && r.he === 'אני מוכנה.'),
);
assert(
  !gen.characters.some(
    (r) => r.en.includes('Sasha arrived') || r.en.includes('Kimi no hikari'),
  ),
);
assert(gen.characters.every((r) => !Object.hasOwn(r, 'gender')));
const ambiguous = prepareTranslationScene(genderScene.cues, [7], {
  scriptHeight: 720,
});
assert.deepEqual(ambiguous.characters, []);
assert(ambiguous.items[0].en.includes('Do you have time?'));
console.log(
  'PASS: distant pronoun and saved first-person evidence; name alone, generic speaker and karaoke do not create gender memory',
);
