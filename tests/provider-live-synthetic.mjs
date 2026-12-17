import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {parseSubtitleText, exportToSrt} from '../subtitle-engine.js';
import {translateCueBatch} from '../translator-engine.js';

const sourceText = await fs.readFile(new URL('./fixtures/provider-evaluation.srt', import.meta.url), 'utf8');
export const fixture = parseSubtitleText(sourceText, 'fixture.srt');
export const items = fixture.map((cue, i) => ({i, en:cue.text, dur:cue.end - cue.start}));
export const opts = {genre:'natural', glossary:'Maya = מאיה\nNoam = נועם\nBlue Gate = השער הכחול\nGate = שער', enforceGlossaryTerms:true};
export function renderResult(rows) {
  assert.equal(rows.length, fixture.length);
  const translated = fixture.map((cue,i) => ({...cue, text:rows.find(row => row.i === i)?.he}));
  const result = exportToSrt(translated);
  assert.deepEqual(parseSubtitleText(result, 'result.srt').map(c => [c.start, c.end]), fixture.map(c => [c.start, c.end]));
  return result;
}
// Explicit opt-in; never uses or reads API keys. Single run, one fixture per route.
// Tests actual unauthenticated endpoints only. Stop on a quota or access error.
if (process.env.SUBSTUDIO_LIVE === '1') {
  const route = process.env.SUBSTUDIO_LIVE_ROUTE === 'classic'
    ? {provider:'classic', model:'openai-fast', key:''}
    : {provider:'ovh', model:'Mistral-Small-3.2-24B-Instruct-2506', key:''};
  try {
    // Pin the request; do not try aliases, alternate models, or corrective retries.
    const rows = await translateCueBatch({items, opts:{...opts, pinnedModel:true, beforeCorrectiveRetry(){throw new Error('Fidelity failed; no live retry');}},
      config:route, signal:AbortSignal.timeout(35000)});
    console.log(`${route.provider} / ${route.model}\n${renderResult(rows)}`);
  } catch (error) {
    console.log(`${route.provider} / ${route.model}: ${error.kind || error.name}, HTTP ${error.status || 'not reported'}, ${error.message}`);
    process.exitCode = 2;
  }
}
