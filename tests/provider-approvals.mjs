import assert from 'node:assert/strict';
import { AI_MODELS, buildRankedTranslationPlan, buildTranslationPlan, planStepBlockKind } from '../translator-engine.js';

// 1.8.43: one explicit per-run approval list. A paused Classic first row
// must not block the run, approval and missing-key blocks stay distinct,
// and approved providers form one automatic failover chain.
const settings = {
  provider: 'openrouter', autoFallback: true, rankedMode: true,
  crossCloudV182: false, localLast: false,
  modelOrder: [
    { provider: 'classic', model: 'openai-fast' },
    { provider: 'ovh', model: AI_MODELS.ovh[0] },
    { provider: 'gemini', model: AI_MODELS.gemini[0] },
    { provider: 'openrouter', model: AI_MODELS.openrouter[0] },
  ],
  classicModel: 'openai-fast', ovhModel: AI_MODELS.ovh[0],
  geminiModel: AI_MODELS.gemini[0], geminiKey: '',
  openrouterModel: AI_MODELS.openrouter[0], openrouterKey: 'sk-or-v1-fixture',
};
const kinds = (plan) => plan.map((step) => [step.provider, step.skipped ? planStepBlockKind(step) : 'run']);

// Nothing approved: ready providers wait for approval, Gemini reports its
// missing key instead, and nothing is runnable.
assert.deepEqual(kinds(buildRankedTranslationPlan(settings, { approvedProviders: new Set() })), [
  ['classic', 'approval'], ['ovh', 'approval'], ['gemini', 'key'], ['openrouter', 'approval'],
]);

// Approving OVH + OpenRouter makes both runnable in saved order, behind the
// unapproved Classic row, with no second confirmation needed.
assert.deepEqual(kinds(buildRankedTranslationPlan(settings, { approvedProviders: new Set(['ovh', 'openrouter']) })), [
  ['classic', 'approval'], ['ovh', 'run'], ['gemini', 'key'], ['openrouter', 'run'],
]);

// Manual picker mode: same-provider models first, then the other approved
// provider in saved order; unapproved providers never join.
assert.deepEqual(
  buildTranslationPlan(settings, { provider: 'openrouter', approvedProviders: new Set(['openrouter', 'ovh']) })
    .map((step) => [step.provider, step.skipped ? planStepBlockKind(step) : 'run']),
  [['openrouter', 'run'], ['openrouter', 'run'], ['openrouter', 'run'], ['ovh', 'run']],
);

// A keyless primary choice does not block an approved alternative.
assert.deepEqual(
  kinds(buildTranslationPlan({ ...settings, openrouterKey: '' },
    { provider: 'openrouter', approvedProviders: new Set(['openrouter', 'ovh']) })),
  [['openrouter', 'key'], ['ovh', 'run']],
);

// Legacy callers without an approval list keep the old consent rules.
assert.equal(buildRankedTranslationPlan(settings, { crossCloud: false })[1].skipped, 'נדרש אישור שיתוף בענן');

console.log('PASS provider approvals: paused first row does not block, approval vs missing key stay distinct, approved providers form one failover chain');
