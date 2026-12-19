import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {gunzipSync} from 'node:zlib';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const out = process.env.PROOF || path.join(process.cwd(), 'test-screenshots');
await fs.mkdir(out, { recursive: true });
const here = path.dirname(fileURLToPath(import.meta.url));
const root = process.env.SUBSTUDIO_TEST_ROOT ? path.resolve(process.env.SUBSTUDIO_TEST_ROOT) : path.resolve(here, '..'),
  fixtures = path.join(here, 'fixtures');
const routes = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.wasm': 'application/wasm',
  '.webm': 'video/webm',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
};
const server = http.createServer(async (req, res) => {
  const name = new URL(req.url, 'http://localhost').pathname;
  try {
    const core = process.env.FFMPEG_CORE_DIR;
    const coreFile = core && name.match(/^\/test-ffmpeg\/(ffmpeg-core\.(?:js|wasm))$/)?.[1];
    if (coreFile) return res.writeHead(200, { 'Content-Type': routes[path.extname(coreFile)] }).end(await fs.readFile(path.join(core, coreFile)));
    const p = path.resolve(root, '.' + (name === '/' ? '/index.html' : name));
    if (!p.startsWith(root + path.sep)) {
      res.writeHead(404).end();
      return;
    }
    let data = await fs.readFile(p);
    if (core && name === '/mkv-exporter.js') data = data.toString().replace('https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm', '/test-ffmpeg');
    res
      .writeHead(200, {
        'Content-Type': routes[path.extname(p)] || 'application/octet-stream',
      })
      .end(data);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({
  executablePath: process.env.CHROME || '/usr/bin/google-chrome',
  headless: false,
  args: [
    '--no-sandbox',
    '--window-size=1440,950',
    '--disable-background-networking',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    '--disable-sync',
    '--disable-features=Translate',
  ],
});
const errors = [];
const watch = (p) => {
  p.on('pageerror', (e) => errors.push(String(e)));
  p.on('console', (m) => {
    if (m.type() === 'error' && /JASSUB|WASM/i.test(m.text()))
      errors.push(m.text());
  });
};
const flags = {
  viewport: null,
  acceptDownloads: true,
  serviceWorkers: 'allow',
};
const press = async (p, k) => p.keyboard.press(k);
const check = async (p, fn) =>
  await p.waitForFunction(fn, undefined, { timeout: 15000 });
const click = async (p, id) => p.locator('#' + id).click({ timeout: 4000 });
const ff = (p) => p.locator('#fullscreenSubtitleDialog');
const shots = (p, n) =>
  p.screenshot({ path: path.join(out, n + '.png'), timeout: 4000 });
async function openContext(appMode = false, mobile = false, overrides = {}) {
  const c = await browser.newContext({
    ...flags,
    ...(mobile
      ? {
          hasTouch: true,
          isMobile: true,
          viewport: { width: 870, height: 450 },
        }
      : {}),
    ...overrides,
  });
  await c.route('**/*', (r) =>
    r.request().url().startsWith(origin) ? r.continue() : r.abort(),
  );
  if (appMode)
    await c.addInitScript(() => {
      Object.defineProperty(Element.prototype, 'requestFullscreen', {
        value: undefined,
      });
    });
  const p = await c.newPage();
  p.setDefaultTimeout(4500);
  watch(p);
  await p.goto(origin);
  await p.waitForFunction(
    () => document.querySelector('#btnFullscreen').onclick,
  );
  return [c, p];
}
async function prepare(p, kind) {
  await p
    .locator('#fileInputVideo')
    .setInputFiles(path.join(fixtures, 'test-wide.webm'));
  await check(p, () => document.querySelector('#videoPlayer').readyState >= 2);
  await p.locator('#expAssTypography').evaluate((n) => {
    n.value = 'source';
    n.dispatchEvent(new Event('change'));
  });
  await p
    .locator('#fileInputSubs')
    .setInputFiles(path.join(fixtures, `hits.${kind}`));
  await check(
    p,
    () => +document.querySelector('#cueCountBadge').textContent > 0,
  );
  await p.locator('#videoPlayer').evaluate((v) => {
    v.currentTime = 4;
    v.pause();
  });
}
async function full(p) {
  await click(p, 'btnFullscreen');
  await check(p, () =>
    document.querySelector('#playerShell').classList.contains('is-full-view'),
  );
}
async function isClosed(p) {
  assert.equal(await ff(p).evaluate((d) => d.open), false, 'no fullscreen editor');
  assert.equal(await p.locator('#playerShell').evaluate((node) => node.classList.contains('is-full-view')), true, 'the player stays fullscreen');
  assert.equal(await p.locator('#theaterBar').isVisible(), false, 'no app exit strip');
  assert.equal(await p.locator('#fullscreenControls').count(), 0);
  assert.equal(await p.locator('.player-controls').isVisible(), false, 'no transport over the viewing area');
}
async function clickTopEdge(p, touch = false) {
  // The former in-page exit strip covered this point. Require the stage to
  // reach it, then exercise a real input event rather than calling a handler.
  assert.equal(await p.evaluate(() => !!document.elementFromPoint(20, 8)?.closest('#videoStage')), true, 'top edge belongs to the video stage');
  if (touch) await p.touchscreen.tap(20, 8);
  else await p.mouse.click(20, 8);
  await isClosed(p);
}
async function hoverSweep(p, kind, mode) {
  const bounds = await p.locator('#videoStage').boundingBox();
  await p.mouse.move(5, 3);
  await p.mouse.move(bounds.width / 2, 9);
  await p.mouse.move(bounds.width / 2, bounds.height / 2);
  await p.mouse.move(bounds.width * 0.88, bounds.height - 3);
  await p.mouse.move(bounds.width / 2, 5);
  await p.waitForTimeout(190);
  await isClosed(p);
  for (const k of ['Tab', 'e', 'l']) await press(p, k);
  await isClosed(p);
  await p.mouse.move(bounds.width / 2, 7);
  await p.waitForTimeout(800);
  await shots(p, `${mode}-${kind}-clean`);
}
async function activeText(p) {
  return p.locator('#oveTextInput').inputValue();
}
async function ordinary(p, mode) {
  await prepare(p, 'srt');
  await full(p);
  assert.equal(
    await p.evaluate(() => document.fullscreenElement?.id || 'app'),
    mode === 'native' ? 'playerShell' : 'app',
  );
  await check(p, () => document.querySelectorAll('.sub-live-box').length === 2);
  await hoverSweep(p, 'srt', mode);
  await clickTopEdge(p);
  await shots(p, `${mode}-srt-after-top-click`);
  await p.locator('#videoPlayer').evaluate((v) => v.pause());
  await p.getByRole('button', { name: /Second ordinary cue/ }).click();
  assert.equal(await activeText(p), 'Second ordinary cue');
  await p.locator('#fullscreenCueList summary').click();
  await check(
    p,
    () => document.querySelectorAll('#drawerCueList .cue-card').length === 3,
  );
  assert.equal(await p.getByRole('textbox', { name: 'זמן התחלה, שורה 1' }).count(), 1);
  assert.equal(await p.getByRole('textbox', { name: 'זמן סיום, שורה 1' }).count(), 1);
  assert.equal(await p.getByRole('textbox', { name: 'טקסט כתובית, שורה 1' }).count(), 1);
  assert.equal(await p.locator('#drawerCueList .cue-card').count(), 3);
  await shots(p, `${mode}-srt-editor`);
  await click(p, 'btnDrawerFindReplace');
  await check(
    p,
    () => !document.querySelector('#utilityModal').classList.contains('hidden'),
  );
  await press(p, 'Escape');
  await check(p, () =>
    document.querySelector('#utilityModal').classList.contains('hidden'),
  );
  await p.locator('#drawerSearchInput').fill('Later');
  await check(
    p,
    () => document.querySelectorAll('#drawerCueList .cue-card').length === 1,
  );
  assert.equal(await p.locator('#drawerCueList .cue-card').count(), 1);
  await p.locator('[data-open-ove]').click();
  assert.equal(await activeText(p), 'Later ordinary cue');
  await p.locator('#oveTextInput').fill('Later updated from editor');
  await click(p, 'btnCloseFullscreenSubtitles');
  await isClosed(p);
  await p.getByRole('button', { name: /Later ordinary cue/ }).click();
  assert.equal(await activeText(p), 'Later updated from editor');
  await click(p, 'btnOveSaveResume');
  await isClosed(p);
  await p.waitForFunction(() => !document.querySelector('video').paused);
  await p.locator('#videoPlayer').evaluate((v) => v.pause());
  await p.getByRole('button', { name: /Later updated/ }).click();
  await p.locator('#fullscreenStyle > summary').click();
  assert.equal(await p.getByRole('slider', { name: 'גודל כתובית:' }).isVisible(), true);
  await p.locator('#fullscreenTracks summary').click();
  assert.equal(await p.locator('#audioTrackSelect').isVisible(), true);
  await p.locator('#editorPlayback summary').click();
  assert.equal(await p.locator('#videoScrubber').isVisible(), true);
  await click(p, 'btnExitFullscreenEditor');
  await check(
    p,
    () =>
      !document
        .querySelector('#playerShell')
        .classList.contains('is-full-view'),
  );
  assert.equal(
    await p.locator('.player-controls #videoScrubber').isVisible(),
    true,
  );
  assert.equal(await ff(p).evaluate((d) => d.open), false);
}
async function sampleAss(p, left, top, right, bottom, expect = true) {
  return p.locator('.JASSUB canvas').evaluate(
    (c, { left, top, right, bottom, expect }) => {
      const r = c.getBoundingClientRect(),
        x1 = Math.floor((left * c.width) / 960),
        y1 = Math.floor((top * c.height) / 408),
        x2 = Math.floor((right * c.width) / 960),
        y2 = Math.floor((bottom * c.height) / 408),
        ctx = c.getContext('2d'),
        data = ctx.getImageData(x1, y1, x2 - x1, y2 - y1).data,
        w = x2 - x1;
      let best = 0,
        ans;
      for (let y = 2; y < y2 - y1 - 2; y++)
        for (let x = 2; x < w - 2; x++) {
          const i = (y * w + x) * 4;
          const score = Math.min(
            data[i + 3],
            data[i - 4 + 3],
            data[i + 4 + 3],
            data[i - 4 * w + 3],
            data[i + 4 * w + 3],
          );
          if (score > best) {
            best = score;
            ans = {
              x: r.left + ((x + x1 + 0.5) * r.width) / c.width,
              y: r.top + ((y + y1 + 0.5) * r.height) / c.height,
            };
          }
        }
      return expect
        ? ans
        : {
            best,
            x: r.left + (((left + right) / 2) * r.width) / 960,
            y: r.top + (((top + bottom) / 2) * r.height) / 408,
          };
    },
    { left, top, right, bottom, expect },
  );
}
async function ass(p, mode) {
  await prepare(p, 'ass');
  await full(p);
  assert.equal(
    await p.evaluate(() => document.fullscreenElement?.id || 'app'),
    mode === 'native' ? 'playerShell' : 'app',
  );
  await check(
    p,
    () =>
      document.querySelector('.JASSUB:not(.ass-hidden) canvas') &&
      document.querySelector('#activeSubDisplay').classList.contains('hidden'),
  );
  let pt;
  for (let i = 0; i < 15 && !pt; i++) {
    await p.waitForTimeout(150);
    pt = await sampleAss(p, 673, 48, 915, 129);
  }
  assert(pt, 'ASS rendered right title pixels');
  await hoverSweep(p, 'ass', mode);
  let layout = await p.locator('.JASSUB canvas').boundingBox();
  assert(layout.y > 10, 'test verifies letterbox');
  for (const [name, region, idx] of [
    ['LEFT TITLE', [116, 91, 300, 140], 2],
    ['RIGHT TITLE', [673, 48, 915, 129], 3],
    ['MAIN CAPTION', [348, 334, 614, 377], 7],
    ['MOVING LABEL', [314, 301, 584, 350], 8],
    ['TRIMMED CAPTION', [500, 226, 650, 270], 5],
  ]) {
    const hit = await sampleAss(p, ...region);
    assert(hit, `${name} rendered`);
    await p.mouse.click(hit.x, hit.y);
    assert.equal(await activeText(p), name);
    assert.equal(await p.locator('#oveCueBadge').innerText(), '#' + idx);
    if (name === 'RIGHT TITLE') await shots(p, `${mode}-ass-editor`);
    await click(p, 'btnCloseFullscreenSubtitles');
    await p.waitForTimeout(150);
    await isClosed(p);
  }
  for (const region of [
    [30, 30, 60, 50],
    [362, 189, 387, 213],
    [363, 229, 430, 255],
    [435, 167, 516, 181],
  ]) {
    const hit = await sampleAss(p, ...region, false);
    await p.mouse.click(hit.x, hit.y);
    await isClosed(p);
    await p.locator('video').evaluate((v) => {
      v.pause();
      v.currentTime = 4;
    });
    await p.waitForTimeout(90);
  }
  await clickTopEdge(p);
  await p.locator('video').evaluate((v) => {
    v.pause();
    v.currentTime = 15;
  });
  await p.waitForTimeout(160);
  const gone = await sampleAss(p, 115, 92, 299, 140, false);
  assert.equal(gone.best, 0);
  await p.mouse.click(gone.x, gone.y);
  await isClosed(p);
  await press(p, 'f');
  await check(
    p,
    () =>
      !document
        .querySelector('#playerShell')
        .classList.contains('is-full-view'),
  );
}
const ms = ['Qwen/Qwen3.8-27B', 'Qwen/Qwen3.6-Plus', 'Qwen/Qwen3.6-35B-A3B'];
const ovh = 'DeepSeek-V4.1-Flash-1017',
  msHost = 'api-inference.modelscope.cn',
  ovhHost = 'oai.endpoints.kepler.ai.cloud.ovh.net';
const orHost = 'openrouter.ai', orModel = 'z-ai/glm-5.3:free', orAltModel = 'google/gemma-4-26b-a4b-it:free', orKey = 'sk-or-v1-synthetic-mask-test-9236';
const settingsKey = 'meir_substudio_settings_free_v1';
const dummy = ['fixture', 'saved', 'alpha'].join('-'),
  replacement = ['fixture', 'new', 'beta'].join('-'),
  typed = ['fixture', 'unsaved', 'gamma'].join('-');
async function aiPage(initial = {}, viewport = null) {
  const c = await browser.newContext({ ...flags, ...(viewport ? {viewport, hasTouch:viewport.width<500} : {}), serviceWorkers: 'block' });
  const p = await c.newPage();
  p.setDefaultTimeout(4500);
  watch(p);
  let gate = null,
    next = 200,
    hold = false,
    calls = [],
    sampleCount = 0,
    orUsed = 12,
    extraFreeModels = [],
    translationStep = null,
    replyFor = null;
  const respond = (r, json, status = 200) => r.fulfill({ json, status });
  await c.route('**/*', async (r) => {
    const req = r.request(),
      url = new URL(req.url());
    if (req.url().startsWith(origin)) return r.continue();
    if (url.hostname === orHost && url.pathname === '/api/v1/models') {
      assert.equal(req.headers().authorization, undefined);
      const entry = { architecture: { input_modalities: ['text'], output_modalities: ['text'] }, pricing: { prompt: '0', completion: '0' } };
      return respond(r, { data: [{...entry, id: orModel}, ...extraFreeModels.map(id=>({...entry,id})), {...entry, id: 'z-ai/glm-5.3'}, {...entry, id: 'example/paid:free', pricing: { prompt: '1', completion: '0' }}] });
    }
    if (url.hostname === orHost && url.pathname === '/api/v1/key') {
      assert.equal(req.headers().authorization, `Bearer ${orKey}`);
      return respond(r, { data: { is_free_tier: true, is_management_key: false, is_provisioning_key: false, byok_usage: 0, free_model_daily_requests: {used: orUsed,limit:50,remaining:50-orUsed} } });
    }
    if (url.hostname === msHost && url.pathname === '/v1/models')
      return respond(r, { data: ms.map((id) => ({ id, owned_by: 'system' })) });
    if (url.hostname === ovhHost && url.pathname === '/v1/models')
      return respond(r, { data: [{ id: ovh, max_completion_tokens: 2000 }] });
    if (url.hostname === 'catalog.endpoints.ai.ovh.net')
      return respond(r, [
        {
          id: ovh,
          available: true,
          category: 'Reasoning LLM',
          metadata: {
            usage_information: {
              rate_limit: {
                rate_limit_api_anonymous: [
                  { rate_limit_unit: 'req/m', rate_limit_value: 1 },
                ],
              },
            },
          },
        },
      ]);
    if (
      ([msHost, ovhHost].includes(url.hostname) && url.pathname === '/v1/chat/completions') ||
      (url.hostname === orHost && url.pathname === '/api/v1/chat/completions')
    ) {
      const body = req.postDataJSON(),
        payload = JSON.parse(body.messages[1].content),
        request = {
          host: url.hostname,
          key: req.headers().authorization,
          body,
          payload,
        };
      calls.push(request);
      const sample = payload.translate_these_lines.some((x) =>
        x.en?.startsWith('Piece of cake'),
      );
      if (sample) sampleCount++;
      const status = sample ? next : ((await translationStep?.(request)) ?? 200);
      if (sample && hold) {
        await new Promise((resolve) => (gate = resolve));
        gate = null;
      }
      if (status === 'network') return r.abort().catch(() => {});
      if (status === 'or-upstream') return r.fulfill({status:429, headers:{'Retry-After':'59', 'access-control-expose-headers':'Retry-After'}, json:{error:{message:orKey,metadata:{provider_code:'429',provider_name:orKey,raw:'mock raw text'}}}});
      if (status === 'or-throttle-2s') return r.fulfill({status:429, headers:{'Retry-After':'2', 'access-control-expose-headers':'Retry-After'}, json:{error:{message:'mock ambiguous throttle'}}});
      if (status === 'or-noheader') return r.fulfill({status:429, json:{error:{message:'mock ambiguous throttle'}}});
      if (status === 'or-platform-cap') return r.fulfill({status:429, headers:{'X-RateLimit-Limit':'50','X-RateLimit-Remaining':'0','X-RateLimit-Reset':String(Date.now()+3600e3), 'access-control-expose-headers':'X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset'}, json:{error:{message:'mock platform cap'}}});
      if (status === 'badjson')
        return respond(r, {
          choices: [{ message: { content: 'definitely not json' } }],
        }).catch(() => {});
      if (status === 'badkey')
        return respond(
          r,
          { error: { code: 'API_KEY_INVALID', message: 'the api key is not valid' } },
          401,
        ).catch(() => {});
      if (status !== 200)
        return respond(
          r,
          { error: { message: 'mock provider error ' + dummy } },
          status,
        ).catch(() => {});
      const rows = payload.translate_these_lines.map(({ i, en }) => ({
        i,
        he:
          replyFor?.(en) ??
          (/Captain Arlen/i.test(en)
            ? 'קפטן ארלן שמר על שער עלות השחר.'
            : 'שורת בדיקה בעברית.'),
      }));
      return respond(r, {
        choices: [{ message: { content: JSON.stringify(rows) } }],
      }).catch(() => {});
    }
    return r.abort();
  });
  if (Object.keys(initial).length)
    await c.addInitScript(
      ({ settingsKey, initial }) => {
        if (!localStorage.getItem(settingsKey))
          localStorage.setItem(settingsKey, JSON.stringify(initial));
      },
      { settingsKey, initial },
    );
  await p.goto(origin);
  await check(p, () => document.querySelector('#btnOpenAiModal').onclick);
  await click(p, 'btnOpenAiModal');
  return {
    c,
    p,
    calls,
    sampleCount: () => sampleCount,
    setNext: (x) => {
      next = x;
    },
    hold: (x) => {
      hold = x;
    },
    release: () => gate?.(),
    setOrUsed: (x) => { orUsed = x; },
    addFreeModel:(id)=>extraFreeModels.push(id),
    setTranslation: (x) => {
      translationStep = x;
    },
    setReply: (f) => {
      replyFor = f;
    },
  };
}
async function credentials() {
  const x = await aiPage({provider:"modelscope"}),
    { p, c, calls } = x;
  try {
    const k = p.locator('#setModelScopeKey'),
      b = p.locator('#btnQuickAiTest'),
      s = p.locator('#aiQuickResult');
    assert.equal(await b.isDisabled(), true);
    assert.match(await p.locator('#aiAccessBadge').innerText(), /לא שמור/);
    await k.fill(dummy);
    assert.equal(
      await k.evaluate((n) => getComputedStyle(n).webkitTextSecurity),
      'disc',
    );
    assert.equal(await b.isDisabled(), true);
    await click(p, 'btnSaveSettings');
    assert.equal(await k.inputValue(), '');
    assert.equal(await p.locator('#aiCredentialList').isVisible(), true);
    assert.equal(await p.locator('.ai-credential-row').count(), 1);
    assert.match(await s.innerText(), /טרם נבדק/);
    assert.equal(calls.length, 0);
    assert.equal(
      await p
        .locator('#aiTranslateModal')
        .innerText()
        .then((t) => t.includes(dummy)),
      false,
    );
    await shots(p, 'api-saved-untested');
    await k.fill(typed);
    x.hold(true);
    await b.click();
    await check(
      p,
      () =>
        document.querySelector('#aiQuickResult').dataset.state === 'testing',
    );
    assert.equal(await b.isDisabled(), true);
    await shots(p, 'api-testing');
    await p.waitForTimeout(160);
    x.release();
    x.hold(false);
    await check(
      p,
      () => document.querySelector('#aiQuickResult').dataset.state === 'passed',
    );
    assert.match(await s.innerText(), /בדיקה אחרונה עברה/);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].key, `Bearer ${dummy}`);
    assert.equal(
      calls[0].body.model,
      await p.locator('#aiModelQuick').inputValue(),
    );
    await k.fill('');
    await shots(p, 'api-passed');
    await p.locator('[data-close-modal="aiTranslateModal"]').click();
    await click(p, 'btnOpenAiModal');
    assert.match(await s.innerText(), /בדיקה אחרונה עברה/);
    await k.fill(replacement);
    await click(p, 'btnSaveSettings');
    assert.equal(await k.inputValue(), '');
    assert.match(await s.innerText(), /טרם נבדק/);
    for (const [result, re] of [
      [401, /נדחה או פג/],
      [403, /לא אישר גישה/],
      [429, /מגבלת בקשות/],
      ['network', /לא התקבלה תשובה/],
    ]) {
      x.setNext(result);
      await b.click();
      await check(
        p,
        () =>
          document.querySelector('#aiQuickResult').dataset.state === 'failed',
      );
      assert.match(await s.innerText(), re);
      assert.doesNotMatch(await s.innerText(), new RegExp(dummy));
      if (result === 429) {
        await s.scrollIntoViewIfNeeded();
        await shots(p, 'api-failed-quota');
      }
    }
    assert.equal(calls.length, 5);
    assert(calls.slice(1).every((x) => x.key === `Bearer ${replacement}`));
    x.setNext(200);
    await b.click();
    await check(
      p,
      () => document.querySelector('#aiQuickResult').dataset.state === 'passed',
    );
    const changed = await p
      .locator('#aiModelQuick option')
      .evaluateAll(
        (ns) => ns.find((n) => !n.selected && n.value.includes('/')).value,
      );
    await p.locator('#aiModelQuick').selectOption(changed);
    assert.match(await s.innerText(), /טרם נבדק/);
    x.hold(true);
    await b.click();
    await p.waitForTimeout(160);
    await p.locator('#aiProviderQuick').selectOption('pollinations');
    x.release();
    x.hold(false);
    await p.waitForTimeout(160);
    assert.equal(await b.isDisabled(), true);
    assert.equal(await p.locator('#aiCredentialList').isVisible(), false);
    await p.locator('#aiProviderQuick').selectOption('modelscope');
    assert.match(await s.innerText(), /טרם נבדק/);
    // Two credentials are saved at this point (the first save plus the added
    // replacement). Remove both through their row buttons.
    for (let i = 0; i < 2; i++) {
      p.once('dialog', (d) => d.accept());
      await p.locator('[data-cred-action="remove"]').first().click();
    }
    assert.equal(await p.locator('.ai-credential-row').count(), 0);
    assert.equal(await b.isDisabled(), true);
    assert.equal(await k.inputValue(), '');
    assert.match(await p.locator('#aiAccessBadge').innerText(), /לא שמור/);
    await p.locator('#aiProviderQuick').selectOption('ovh');
    assert.equal(await b.isDisabled(), false);
    assert.equal(
      await p.locator('#aiAccessTestSlot #btnQuickAiTest').isVisible(),
      true,
    );
    assert.equal(await b.innerText(), 'בדוק מודל יחיד');
    console.log(
      'PASS key status absent, saved, pending, success, failures 401/403/429/network, saved-key-only send, replacement/model/provider/removal invalidation, stale completion abort',
    );
  } finally {
    await c.close();
  }
}
async function manualLinks() {
  const links = {
    deeplQuickOpen: 'https://www.deepl.com/en/translator/l/en/he',
    instinctQuickOpen: 'https://t.me/instinct_telegram_bot',
    museQuickOpen: 'https://muse.ai/',
  };
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    const [c, p] = await openContext(false, false, {viewport:{width, height}, hasTouch:width < 500, serviceWorkers:'block'});
    try {
      const requests = [];
      await c.route(/^https:\/\/(www\.deepl\.com|t\.me|muse\.ai)\//, async (r) => {
        const req = r.request();
        requests.push({url:req.url(), method:req.method(), body:req.postData(), navigation:req.isNavigationRequest(), headers:await req.allHeaders()});
        await r.fulfill({contentType:'text/html',body:'<title>Manual translation destination fixture</title>'});
      });
      await p.locator('#fileInputSubs').setInputFiles(path.join(fixtures, 'provider-evaluation.srt'));
      await p.waitForFunction(() => +document.querySelector('#cueCountBadge').textContent === 5);
      await click(p, 'btnOpenAiModal');
      const panel = p.locator('section[aria-labelledby="aiManualTitle"]');
      assert.match(await panel.innerText(), /הדבק אותו בעצמך/);
      assert.deepEqual(await panel.locator('a').evaluateAll(links=>links.map(a=>a.id)), Object.keys(links));
      await panel.evaluate((el) => el.scrollIntoView({block:'center'}));
      await shots(p, `SubStudio-1.8.41-manual-translation-${width}`);
      const provider = await p.locator('#aiProviderQuick').inputValue();
      for (const [id, destination] of Object.entries(links)) {
        const link = panel.locator('#' + id);
        assert.equal(await link.getAttribute('href'), destination);
        assert.equal(await link.getAttribute('target'), '_blank');
        assert.equal(await link.getAttribute('rel'), 'noopener noreferrer');
        assert.equal(await link.getAttribute('referrerpolicy'), 'no-referrer');
        await p.bringToFront();
        const [popup] = await Promise.all([c.waitForEvent('page'), link.click()]).catch(e=>{ throw new Error(`${id} popup at ${width}`, {cause:e}); });
        await popup.waitForLoadState();
        assert.equal(await popup.title(), 'Manual translation destination fixture');
        assert.equal(await popup.evaluate(() => window.opener), null);
        const request = requests.at(-1);
        assert.equal(request.url, destination);
        assert.equal(request.method, 'GET');
        assert.equal(request.body, null);
        assert.equal(request.navigation, true);
        assert.equal(request.headers.referer, undefined);
        assert.equal(request.headers.authorization, undefined);
        await popup.close();
      }
      assert.equal(requests.length, 3);
      assert.equal(await p.locator('#aiProviderQuick').inputValue(), provider);
    } finally { await c.close(); }
  }
  console.log('PASS DeepL, Instinct and Muse links on desktop and mobile: standalone GET only, no referrer, project text or keys');
}
async function openRouter() {
  const {p, c, calls, setNext, setOrUsed} = await aiPage();
  try {
    const select = p.locator('#aiProviderQuick'), field = p.locator('#setOpenRouterKey');
    const button = p.locator('#btnQuickAiTest'), order = p.locator('#aiOrderList > li');
    const initialCount = await order.count();
    const deepl = p.locator('#deeplQuickOpen');
    assert.equal(await deepl.getAttribute('href'), 'https://www.deepl.com/en/translator/l/en/he');
    assert.equal(await deepl.getAttribute('target'), '_blank');
    assert.equal(await deepl.getAttribute('referrerpolicy'), 'no-referrer');
    let deepOpens = 0;
    await c.route('https://www.deepl.com/**', async r => {
      deepOpens++;
      const req = r.request();
      assert.equal(req.method(), 'GET');
      assert.equal(req.postData(), null);
      assert(!req.headers().authorization && !req.headers().referer);
      assert.equal(req.url(), 'https://www.deepl.com/en/translator/l/en/he');
      await r.fulfill({contentType:'text/html',body:'<title>Mock official DeepL destination</title>'});
    });
    const [popup] = await Promise.all([p.waitForEvent('popup'),deepl.click()]);
    await popup.waitForLoadState();
    assert.equal(await popup.title(), 'Mock official DeepL destination');
    assert.equal(deepOpens,1);
    assert.equal(calls.length,0);
    await popup.close();
    await select.selectOption('openrouter');
    assert.equal(await field.getAttribute('type'), 'password');
    assert.equal(await button.isDisabled(), true);
    await field.fill(orKey);
    await click(p, 'btnSaveSettings');
    assert.equal(await field.inputValue(), '');
    assert.equal(await p.locator('.ai-credential-mask').innerText(), '••••9236');
    assert.equal(calls.length, 0);
    await click(p, 'btnLoadModelsQuick');
    await check(p, () => document.querySelector('#aiCatalogStatus').textContent.includes('1'));
    const modelOptions = await p.locator('#aiModelQuick option').allTextContents();
    assert(modelOptions.some(t => t.includes(orModel)));
    assert(!modelOptions.some(t => /example\/paid|glm-5\.3(?!:free)/.test(t)));
    assert.equal(await order.count(), initialCount);
    await button.click();
    await check(p, () => document.querySelector('#aiQuickResult').dataset.state === 'passed');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].key, `Bearer ${orKey}`);
    assert.equal(calls[0].body.model, orModel);
    assert.deepEqual(calls[0].body.provider, {allow_fallbacks:false,max_price:{prompt:0,completion:0,request:0,image:0}});
    assert(calls[0].body.plugins.every(x => x.enabled === false));
    assert.equal(calls[0].payload.translate_these_lines.length, 1);
    await shots(p, 'openrouter-mock-test-passed');
    await click(p, 'btnOpenRouterQuota');
    await check(p, () => document.querySelector('#aiQuickResult').textContent.includes('נותרו 38'));
    assert.equal(calls.length, 1);
    assert.match(await p.locator('#aiQuickResult').innerText(), /לא נשלח טקסט ולא נבדקה זמינות המודל/);
    await shots(p, 'openrouter-mock-quota-only');
    setOrUsed(50);
    await button.click();
    await check(p, () => document.querySelector('#aiQuickResult').textContent.includes('המכסה החינמית היומית נגמרה'));
    assert.equal(calls.length, 1, 'exhausted daily quota does not send even the sample');
    await shots(p, 'openrouter-mock-daily-exhausted');
    setOrUsed(12);
    setNext('or-upstream');
    await button.click();
    await check(p, () => document.querySelector('#aiQuickResult').textContent.includes('HTTP 429'));
    assert.equal(calls.length, 2);
    const throttle = await p.locator('#aiQuickResult').innerText();
    assert.match(throttle, /ספק המודל דיווח.*59 שניות.*נותרו 38.*לא הופעל גיבוי/);
    assert(!throttle.includes(orKey) && !throttle.includes('mock raw text'));
    await shots(p, 'openrouter-mock-upstream-429');
    // The previous mock supplied Retry-After: 59. The app must not send again
    // during that window. Advance only this mock page's clock before the 402 case.
    await p.clock.setFixedTime(new Date(Date.now() + 65000));
    setNext(402);
    await button.click();
    await check(p, () => document.querySelector('#aiQuickResult').textContent.includes('HTTP 402'));
    assert.equal(calls.length, 3);
    assert.match(await p.locator('#aiQuickResult').innerText(), /HTTP 402.*לא הופעל גיבוי/);
    await shots(p, 'openrouter-mock-billing-stopped');
    await select.selectOption('ovh');
    assert.equal(await field.isVisible(), false);
    await select.selectOption('openrouter');
    assert.equal(await field.inputValue(), '');
    assert.equal(await p.locator('.ai-credential-mask').innerText(), '••••9236');
    console.log('PASS OpenRouter masked credential, filtered catalog, zero-price test payload, billing stop, settings and default ranked order');
  } finally { await c.close(); }
}
async function rankedStartFlow() {
  const baseline = !!process.env.SUBSTUDIO_TEST_ROOT;
  for (const width of baseline ? [1280] : [1280, 390]) {
    const classic = {provider:'classic',model:'openai-fast'};
    const x = await aiPage({provider:'openrouter',openrouterKey:orKey,openrouterModel:orModel,
      rankedMode:true,autoFallback:true,crossCloudV182:false,modelOrder:[classic,{provider:'ovh',model:ovh}]}, {width,height:width===390?844:900});
    const {p,c,calls,setOrUsed,setTranslation} = x;
    let dialogs=[];
    p.on('dialog', d=>{dialogs.push(d.message());return d.dismiss();});
    const waits = (expr, value) => p.waitForFunction(expr, value, {timeout:15000});
    const shot = async (tag) => shots(p, `SubStudio-${baseline?'1.8.40':'1.8.41'}-${tag}-${width}`);
    const saved = () => p.evaluate(async()=> (await (await import('/storage-db.js')).loadActiveSession()).cues);
    const pendingLines = () => calls.filter(c=>!c.payload.translate_these_lines[0]?.en.startsWith('Piece of cake')).flatMap(c=>c.payload.translate_these_lines.map(r=>r.en));
    const initialHebrew = 'תרגום קודם שלא משתנה.';
    const open=()=>click(p,'btnOpenAiModal');
    const close=()=>p.locator('[data-close-modal="aiTranslateModal"]').click();
    const populate = async (n) => {
      const sec=i=>String(i).padStart(2,'0');
      const buffer=Buffer.from(Array.from({length:n},(_,i)=>`${i+1}\n00:00:${sec(i*2+1)},000 --> 00:00:${sec(i*2+2)},800\n${i===0?initialHebrew:`This is fixture line number ${i}.`}\n`).join('\n'));
      await p.locator('#fileInputSubs').setInputFiles({name:`start-flow-${n}.srt`,mimeType:'application/x-subrip',buffer});
      await waits((n)=>+document.querySelector('#cueCountBadge').textContent===n,n);
    };
    try {
      await click(p,'btnAiStartRun');
      if (!baseline) {
        assert.match(await p.locator('#aiRunFeedback').textContent(),/טען קודם/);
        assert.equal(calls.length,0);
      }
      await close(); await populate(5); await open();
      await click(p,'btnQuickAiTest');
      await waits(()=>document.querySelector('#aiQuickResult').dataset.state==='passed');
      await p.locator('#aiEngineTitle').evaluate(e=>e.scrollIntoView({block:'start',behavior:'instant'}));
      const beforeBody = await p.locator('#aiWorkspaceBody').evaluate(e=>e.scrollTop);
      assert(beforeBody>30);
      assert.equal(calls.length,1);
      await click(p,'btnAiStartRun');
      if (baseline) {
        assert(dialogs.some(t=>t.includes('Pollinations Classic')&&t.includes('OpenRouter')));
        assert.match(await p.locator('#aiBatchNotice').textContent(), /לא התחילה/);
        assert.equal(await p.locator('#aiWorkspaceBody').evaluate(e=>{
          const note=e.querySelector('#aiBatchNotice').getBoundingClientRect(); return note.bottom<e.getBoundingClientRect().top;
        }),true,'clicked the sticky Start while the acknowledgment was above the visible region');
        assert.equal(calls.length,1);
        console.log('PASS reproduced original 1.8.40: OpenRouter sample succeeded; Start consulted ranked Classic; with prompt dismissed, no project request and notice offscreen');
        continue;
      }
      // 1.8.47: no route-choice dead end. Classic is shown unavailable,
      // ready providers wait for one explicit approval, and Start with no
      // approval sends nothing and points at the approval list.
      assert.equal(await p.locator('#aiApprovalSection').isVisible(),true);
      assert.equal(await p.locator('[data-approval-provider="classic"]').isDisabled(),true);
      assert.equal(await p.locator('[data-approval-provider="ovh"]').isChecked(),false);
      assert.equal(await p.locator('[data-approval-provider="openrouter"]').isChecked(),false);
      assert.match(await p.locator('#aiApprovalList').innerText(),/Pollinations Classic[\s\S]*לא זמין כרגע/);
      assert.match(await p.locator('#aiApprovalList').innerText(),/OpenRouter[\s\S]*נדרש אישור/);
      assert.match(await p.locator('#aiBatchNotice').textContent(),/Classic.*HTTP 400.*לא אישרת/);
      assert.match(await p.locator('#aiRunFeedback').textContent(),/לא התחיל/);
      assert.equal(await p.locator('#aiProgressPct').textContent(),'0%');
      assert.equal(await p.locator('[data-stop-action="resume"]').isDisabled(),true);
      assert.match(await p.locator('#btnAiPrimaryAction').innerText(),/המשך 4 שורות חסרות/);
      assert.equal(calls.length,1);
      assert.equal(dialogs.length,0);
      await shot('approval-needed');
      await p.locator('[data-approval-provider="openrouter"]').check();
      assert.match(await p.locator('#aiApprovalSummary').innerText(),/1 ספקים מאושרים/);
      await click(p,'btnAiPrimaryAction');
      await waits(()=>document.querySelector('#aiRunFeedback').textContent.includes('תורגמו 4'));
      assert.equal(calls.length,2);
      assert.equal(calls.at(-1).host,orHost);
      assert.equal(calls.at(-1).body.model,orModel);
      assert.equal((await saved())[0].text,initialHebrew);
      assert.equal(pendingLines().length,4);
      assert.equal(await p.locator('#aiUseRanked').isChecked(),true);
      assert.equal(await p.locator('#aiOrderList > li').first().getAttribute('data-order-key'),'classic:openai-fast');
      assert.equal(await p.locator('#aiBgStatus').isVisible(),false);
      const oldCalls = calls.length;
      await click(p,'btnAiResumeRun');
      assert.match(await p.locator('#aiRunFeedback').textContent(),/אין שורות מתאימות/);
      assert.equal(calls.length,oldCalls);
      if (width===390) continue;
      await close(); await populate(26); await open();
      await p.locator('#aiUseRanked').uncheck();
      await p.locator('#aiBatchSize').evaluate(el=>{el.value='20';el.dispatchEvent(new Event('change'));});
      let held=0, releaseSecond;
      const gate = new Promise(resolve=>releaseSecond=resolve);
      setTranslation(async()=>{if (++held===2) await gate; return 200;});
      await click(p,'btnAiStartRun');
      await waits(()=>document.querySelector('#aiRunFeedback').textContent.includes('80%'));
      await waits(()=>!document.querySelector('#btnAiCancelRun').classList.contains('hidden'));
      await click(p,'btnAiCancelRun');
      releaseSecond();
      await waits(()=>document.querySelector('#aiProgressLabel').textContent==='התרגום בוטל');
      assert.match(await p.locator('#aiRunFeedback').textContent(),/נשמרו 20/);
      const afterCancel = await saved();
      assert.equal(afterCancel[0].text,initialHebrew);
      assert.equal(afterCancel.filter(c=>c.text==='שורת בדיקה בעברית.').length,20);
      setTranslation(()=>200);
      const beforeResume=calls.length;
      await click(p,'btnAiResumeRun');
      await waits(()=>document.querySelector('#aiRunFeedback').textContent.includes('תורגמו 5'));
      const resumed = calls.slice(beforeResume).flatMap(c=>c.payload.translate_these_lines.map(r=>r.en));
      assert.deepEqual(resumed, Array.from({length:5},(_,i)=>`This is fixture line number ${i+21}.`));
      await p.reload(); await waits(()=>document.querySelector('#cueCountBadge').textContent==='26');
      assert.equal((await saved())[0].text,initialHebrew);
      assert.equal((await saved()).filter(c=>c.text==='שורת בדיקה בעברית.').length,25);
      await populate(4); await open();
      setOrUsed(50);
      const beforeQuota=calls.length;
      await click(p,'btnAiStartRun');
      await waits(()=>document.querySelector('#aiProgressLabel').textContent==='התרגום נעצר');
      assert.match(await p.locator('#aiProgressLog').textContent(),/המכסה החינמית היומית נגמרה/);
      assert.equal(calls.length,beforeQuota,'quota preflight sends no project text');
      await shot('openrouter-quota-visible');
    } finally { await c.close(); }
  }
  if (!baseline) console.log('PASS per-run approvals on desktop/mobile; sample, no-file blocker, Classic-first approval dead end removed, approved OpenRouter run, cancel checkpoint, missing-only resume, local reload and visible quota block');
}
async function automaticModelFallback() {
  const x=await aiPage({provider:'openrouter', openrouterKey:orKey, openrouterModel:orModel,
    rankedMode:true, autoFallback:true, crossCloudV182:false,
    modelOrder:[{provider:'openrouter',model:orModel},{provider:'openrouter',model:orAltModel},{provider:'ovh',model:ovh}]}, {width:1280,height:900});
  const {p,c,calls,addFreeModel,setTranslation}=x;
  addFreeModel(orAltModel);
  const waits=(f,v)=>p.waitForFunction(f,v,{timeout:15000});
  const source=(n)=>`This is another ordinary sentence number ${n}.`;
  const hebrew='משפט קודם שלא נשלח.';
  const load=async(label)=>{
    const two=n=>String(n).padStart(2,'0');
    const srt=Array.from({length:24},(_,i)=>`${i+1}\n00:00:${two(i*2+1)},000 --> 00:00:${two(i*2+2)},000\n${i?source(i):hebrew}\n`).join('\n');
    await p.locator('#fileInputSubs').setInputFiles({name:`fallback-${label}.srt`,mimeType:'application/x-subrip',buffer:Buffer.from(srt)});
    await waits(()=>document.querySelector('#cueCountBadge').textContent==='24');
    await click(p,'btnOpenAiModal');
    await p.locator('#aiBatchSize').evaluate(e=>{e.value='20';e.dispatchEvent(new Event('change'));});
  };
  try {
    await p.locator('[data-close-modal="aiTranslateModal"]').click();
    await load('resume-from-failure');
    let attempts=0;
    setTranslation(req=>++attempts>1 && req.body.model===orModel?404:200);
    await click(p,'btnAiStartRun');
    await waits(()=>document.querySelector('#aiRunFeedback').textContent.includes('תורגמו 23'));
    assert.deepEqual(calls.map(x=>x.body.model),[orModel,orModel,orAltModel]);
    assert.deepEqual(calls[0].payload.translate_these_lines.map(r=>r.en),Array.from({length:20},(_,i)=>source(i+1)));
    assert.deepEqual(calls[1].payload.translate_these_lines,calls[2].payload.translate_these_lines);
    assert.deepEqual(calls[2].payload.translate_these_lines.map(r=>r.en),[source(21),source(22),source(23)]);
    assert(calls.every(call=>call.host===orHost));
    const saved=await p.evaluate(async()=> (await (await import('/storage-db.js')).loadActiveSession()).cues);
    assert.equal(saved[0].text,hebrew); assert.equal(saved.filter(c=>c.text==='שורת בדיקה בעברית.').length,23);
    const details=p.locator('#aiFallbackDetails');
    await details.evaluate(el=>el.open=true);
    assert.match(await details.innerText(),/HTTP 404/);
    assert.match(await details.innerText(),/מעבר מ-OpenRouter/);
    await waits(()=>document.querySelector('#aiProgressFill').getBoundingClientRect().width >= 0.99 * document.querySelector('.progress-track').getBoundingClientRect().width);
    await shots(p,'SubStudio-1.8.41-auto-model-switch');
    await p.locator('[data-close-modal="aiTranslateModal"]').click();
    // Reopen the old model only after its 10-minute model-specific cooldown.
    await p.clock.setFixedTime(new Date(Date.now()+11*60000));
    await load('no-model-left');
    setTranslation(()=>503);
    const before=calls.length;
    await click(p,'btnAiResumeRun');
    await p.waitForFunction(()=>document.querySelector('#aiProgressLabel').textContent==='התרגום נעצר',undefined,{timeout:90000});
    assert.deepEqual(calls.slice(before).map(x=>x.body.model),[orModel,orModel,orModel,orAltModel,orAltModel,orAltModel,orModel,orAltModel],'bounded transient retries x2 per route plus one smaller-group second pass, then stop');
    assert.match(await p.locator('#aiProgressLog').textContent(),/לא נשאר מסלול מאושר.*נותרו 23/);
    assert(calls.every(call=>call.host===orHost));
    assert.match(await details.innerText(),/לא נוסה.*OVHcloud/);
    console.log('PASS automatic model failover: model-specific 404 -> same provider/free model; first 20 rows unchanged, 3 remaining targets on replacement; bounded exhaustion after 503s plus one smaller-group second pass; no unauthorized OVH call');
  } finally { await c.close(); }
}
async function openRouterRetry() {
  const x = await aiPage({
    provider: 'openrouter',
    openrouterKey: orKey,
    openrouterModel: orModel,
    rankedMode: false,
    autoFallback: true,
    crossCloudV182: false,
    modelOrder: [{ provider: 'openrouter', model: orModel }],
  });
  const { p, c, calls, setTranslation } = x;
  try {
    p.on('dialog', (d) => d.accept());
    const stamp = (v) => `00:00:${String(v).padStart(2,'0')},000`;
    const load = async (name) => {
      const buffer = Buffer.from([1, 2, 3].map((i) => `${i}\n${stamp(i * 4 - 3)} --> ${stamp(i * 4 - 1)}\nAn ordinary sentence number ${i} to translate.`).join('\n\n'));
      await p.locator('#fileInputSubs').setInputFiles({ name, mimeType: 'application/x-subrip', buffer });
      await check(p, () => document.querySelector('#cueCountBadge').textContent === '3');
    };
    await load('or-retry.srt');
    let throttleLeft = 1;
    setTranslation(() => (throttleLeft-- > 0 ? 'or-throttle-2s' : 200));
    const t0 = Date.now();
    await click(p, 'btnAiStartRun');
    await check(p, () => !document.querySelector('#btnAiStartRun').disabled);
    const retried = calls.filter((q) => q.host === orHost);
    assert.equal(retried.length, 2, 'one bounded retry on the same model and key');
    assert.deepEqual(retried[0].payload, retried[1].payload, 'retry re-requests only the uncommitted group');
    assert(Date.now() - t0 >= 2000, 'the server-directed wait was honored');
    await p.locator('[data-close-modal="aiTranslateModal"]').click();
    await click(p, 'btnToggleDrawer');
    await check(p, () => (document.querySelector('#drawerCueList')?.textContent.match(/שורת בדיקה בעברית/g) || []).length === 3);
    await shots(p, 'openrouter-run-retry-recovered');
    await click(p, 'btnToggleDrawer');

    await load('or-cap.srt');
    setTranslation(() => 'or-platform-cap');
    await click(p, 'btnOpenAiModal');
    const before = calls.length;
    await click(p, 'btnAiStartRun');
    await check(p, () => !document.querySelector('#btnAiStartRun').disabled);
    assert.equal(calls.length - before, 1, 'daily cap: no retry, provider stops at once');
    assert.match(await p.locator('#aiProgressLog').innerText(), /HTTP 429/);
    assert.equal(await p.locator('#aiProgressPct').textContent(), '0%');
    await p.locator('[data-close-modal="aiTranslateModal"]').click();

    // Separate synthetic scenario: move past the previous mock reset first.
    await p.clock.setFixedTime(new Date(Date.now() + 3700e3));
    await load('or-noheader.srt');
    setTranslation(() => 'or-noheader');
    await click(p, 'btnOpenAiModal');
    const before2 = calls.length;
    await click(p, 'btnAiStartRun');
    // The provider already failed hard in this tab: a new run must not
    // blindly resend. It stops before sending, with the exact reason and
    // the solution, and offers explicit re-approval instead.
    await check(p, () => document.querySelector('#aiProgressLabel').textContent === 'התרגום לא התחיל');
    assert.equal(calls.length - before2, 0, 'failed provider is not blindly retried');
    assert.match(await p.locator('#aiStopActions').innerText(), /OpenRouter/);
    await p.locator('#aiStopActions details.ai-stop-failures > summary').click();
    assert.match(await p.locator('#aiStopActions').innerText(), /הפתרון:/);
    assert.equal(await p.locator('#aiProgressPct').textContent(), '0%');
    console.log('PASS OpenRouter: short retry honors Retry-After, daily cap and ambiguous 429 visibly stop');
  } finally { await c.close(); }
}
async function continuity() {
  const x = await aiPage({
      provider: 'modelscope',
      modelscopeKey: dummy,
      rankedMode: true,
      crossCloudV182: true,
      autoFallback: true,
      modelOrder: [
        { provider: 'modelscope', model: ms[0] },
        { provider: 'ovh', model: ovh },
      ],
    }),
    { p, c, calls } = x;
  try {
    const time = (n) =>
      '0:' +
      String(Math.floor(n / 60)).padStart(2, '0') +
      ':' +
      String(n % 60).padStart(2, '0') +
      '.00';
    const header = (
      await fs.readFile(path.join(fixtures, 'hits.ass'), 'utf8')
    ).split('[Events]')[0];
    const line = (t, text, name = 'Narrator') =>
      `Dialogue: 0,${time(t)},${time(t + 3)},Default,${name},0,0,0,,${text}`;
    const lastLine =
      'I am ready, Captain Arlen. Are you ready to open the Dawn Gate? Did the queen finish?';
    const fixture =
      header +
      '[Events]\nFormat: Layer, Start, End, Style, Actor, MarginL, MarginR, MarginV, Effect, Text\n' +
      [
        line(0, 'I saw Captain Arlen. He guarded the Dawn Gate.', 'Mira'),
        line(1, 'I am the older sister in this family.', 'Mira'),
        line(4, '{\\an8\\pos(470,30)\\k35}Kimi no hikari', 'OP Karaoke'),
        ...Array.from({ length: 18 }, (_, i) =>
          line(
            6 + i * 4,
            `A separate ordinary sentence number ${i} is ending.`,
          ),
        ),
        line(110, lastLine, 'Mira'),
      ].join('\n');
    await p.locator('#fileInputSubs').setInputFiles({
      name: 'continuity.ass',
      mimeType: 'text/plain',
      buffer: Buffer.from(fixture),
    });
    await check(
      p,
      () => +document.querySelector('#cueCountBadge').textContent === 22,
    );
    const gloss =
      'Dawn Gate = שער עלות השחר\nCaptain Arlen = קפטן ארלן (זכר)\nMira = מירה (נקבה)';
    await p.locator('#aiInstructionsSection > summary').click();
    await p.locator('#aiGlossaryInput').fill(gloss);
    await p.locator('#aiBatchSize').selectOption('20');
    const prompts = [];
    let allow = true;
    p.on('dialog', (d) => {
      prompts.push(d.message());
      return allow ? d.accept() : d.dismiss();
    });
    x.setTranslation(({ host, payload }) =>
      host === msHost && payload.translate_these_lines[0].en === lastLine
        ? 401
        : 200,
    );
    await click(p, 'btnAiStartRun');
    await check(p, () => !document.querySelector('#btnAiStartRun').disabled);
    assert.equal(
      calls.length,
      3,
      JSON.stringify(
        calls.map((q) => [q.host, q.payload.translate_these_lines.length]),
      ),
    );
    const [first, failed, fallback] = calls;
    assert.equal(first.payload.translate_these_lines.length, 20);
    assert.equal(failed.host, msHost);
    assert.equal(fallback.host, ovhHost);
    assert.equal(fallback.key, undefined);
    assert.deepEqual(failed.payload, fallback.payload);
    assert.equal(fallback.payload.glossary, gloss);
    assert(
      fallback.payload.continuity_examples.some(
        (row) =>
          row.en.includes('He guarded the Dawn Gate') &&
          row.he.includes('קפטן ארלן') &&
          row.recurring.includes('captain arlen'),
      ),
    );
    assert(
      fallback.body.messages[0].content.includes('explicit glossary first'),
    );
    assert(
      calls.every((q) => !JSON.stringify(q.payload).includes('Kimi no hikari')),
    );
    assert.equal(prompts.length, 0, 'per-run approval checkboxes replace the old confirm dialog');
    assert.equal(await p.locator('[data-approval-provider="ovh"]').isChecked(), true);
    assert.equal(fallback.payload.translate_these_lines[0].speaker, 'Mira');
    assert(
      fallback.payload.character_context.some(
        (row) => row.speaker === 'Mira' && row.en.includes('He guarded'),
      ),
    );
    assert.match(
      fallback.body.messages[0].content,
      /independently for the speaker.*addressee.*referenced character/,
    );
    assert.match(
      fallback.body.messages[0].content,
      /a name alone is not evidence/,
    );
    assert.match(
      fallback.body.messages[0].content,
      /natural Hebrew that does not assert an unknown gender/,
    );
    await p.locator('[data-close-modal="aiTranslateModal"]').click();
    await click(p, 'btnToggleDrawer');
    const last = p.locator('#drawerCueList .cue-edit-area').last();
    await last.fill(lastLine);
    await last.press('Tab');
    await click(p, 'btnOpenAiModal');
    await p.locator('[data-approval-provider="ovh"]').uncheck();
    const oldCount = calls.length;
    await click(p, 'btnAiResumeRun');
    await check(p, () => !document.querySelector('#btnAiResumeRun').disabled);
    assert.equal(calls.length, oldCount + 1);
    const resumed = calls.at(-1);
    assert.equal(resumed.host, msHost);
    assert.equal(resumed.payload.translate_these_lines.length, 1);
    assert.deepEqual(
      resumed.payload.continuity_examples,
      fallback.payload.continuity_examples,
    );
    assert.deepEqual(
      resumed.payload.character_context,
      fallback.payload.character_context,
    );
    assert.match(await p.locator('#aiProgressLabel').innerText(), /התרגום נעצר/);
    assert.match(await p.locator('#aiProgressLog').innerText(), /HTTP 401/);
    await p.locator('#aiProgressLog').scrollIntoViewIfNeeded();
    await shots(p, 'ai-resume-triggered');
    console.log(
      'PASS browser failover and resume, distant saved alignment, glossary first, no retranslating saved rows, no karaoke, no disclosure after denial',
    );
  } finally {
    await c.close();
  }
}
async function cinemaTouch() {
  // Exercise the explicit cinema button in addition to fallback fullscreen.
  // Use both the DOM SRT renderer and painted libass pixels with real taps.
  for (const [orientation, viewport] of [['landscape', { width: 870, height: 450 }], ['portrait', { width: 390, height: 844 }]]) {
    for (const kind of ['srt', 'ass']) {
      const [c, p] = await openContext(false, true, { viewport });
      try {
        await prepare(p, kind);
        await p.locator('#btnTheater').tap();
        assert.equal(await p.evaluate(() => document.fullscreenElement), null);
        await clickTopEdge(p, true);
        await p.waitForTimeout(400);
        const sideY = Math.round(viewport.height / 2);
        await p.touchscreen.tap(28, sideY);
        await isClosed(p);
        let point;
        if (kind === 'srt') {
          point = await wordGap(p, /Second ordinary cue/);
        } else {
          await p.locator('.JASSUB:not(.ass-hidden) canvas').waitFor();
          for (let i = 0; i < 15 && !point; i++) {
            point = await sampleAss(p, 673, 48, 915, 129);
            if (!point) await p.waitForTimeout(150);
          }
        }
        assert(point, `visible ${kind} target on touch`);
        await shots(p, `touch-${orientation}-cinema-${kind}-clear`);
        await p.touchscreen.tap(point.x, point.y);
        assert.equal(await activeText(p), kind === 'srt' ? 'Second ordinary cue' : 'RIGHT TITLE');
        await shots(p, `touch-${orientation}-cinema-${kind}-editor`);
        await p.locator('#btnCloseFullscreenSubtitles').tap();
        await isClosed(p);
        await p.touchscreen.tap(24, sideY);
        await p.touchscreen.tap(25, sideY);
        await check(p, () => !document.querySelector('#playerShell').classList.contains('is-full-view'));
        assert.equal(await p.locator('.player-controls').isVisible(), true);
        console.log(`PASS explicit touch cinema ${orientation} ${kind}: top edge and background stay clean, rendered caption opens, double tap exits`);
      } finally { await c.close(); }
    }
  }
  const [c, p] = await openContext(true, true);
  try {
    // Removing the strip must not trap a touch user before media is loaded.
    await p.locator('#btnTheater').tap();
    await clickTopEdge(p, true);
    await p.touchscreen.tap(21, 9);
    await check(p, () => !document.querySelector('#playerShell').classList.contains('is-full-view'));
  } finally { await c.close(); }
}
async function extras() {
  const [c, p] = await openContext(true, true);
  try {
    await prepare(p, 'srt');
    await full(p);
    const bg = await p.locator('#videoStage').boundingBox();
    await p.touchscreen.tap(24, bg.height / 2);
    await isClosed(p);
    await p.getByRole('button', { name: /Second ordinary cue/ }).tap();
    assert.equal(await activeText(p), 'Second ordinary cue');
    await p.locator('#btnCloseFullscreenSubtitles').tap();
    await isClosed(p);
    await p.touchscreen.tap(22, bg.height / 2);
    await p.touchscreen.tap(23, bg.height / 2);
    await check(
      p,
      () =>
        !document
          .querySelector('#playerShell')
          .classList.contains('is-full-view'),
    );
    console.log('PASS touch click-only editor and double-tap fullscreen exit');
  } finally {
    await c.close();
  }
  const [cc, pp] = await openContext(true);
  try {
    await prepare(pp, 'srt');
    await pp.locator('#globalBgBoxCheck').uncheck();
    // Use the DOM fallback for this specific transparent padding test. Style edits now activate ASS.
    await pp.locator('#quickAssTypography').selectOption('source');
    await full(pp);
    const pt = await pp
      .getByRole('button', { name: /First ordinary cue/ })
      .evaluate((n) => {
        const r = n.getBoundingClientRect();
        return { x: r.left + 2, y: r.top + r.height / 2 };
      });
    await pp.mouse.click(pt.x, pt.y);
    await isClosed(pp);
    await pp.locator('video').evaluate((v) => v.pause());
    await pp.getByRole('button', { name: /First ordinary cue/ }).click();
    assert.equal(await activeText(pp), 'First ordinary cue');
    await press(pp, 'Escape');
    await isClosed(pp);
    await pp.waitForFunction(
      () => navigator.serviceWorker.controller !== null,
      undefined,
      { timeout: 10000 },
    );
    assert(
      (await pp.evaluate(() => caches.keys())).some((k) =>
        k.endsWith(':v1.8.49'),
      ),
    );
    await cc.unrouteAll();
    await cc.setOffline(true);
    await pp.reload();
    await check(
      pp,
      () =>
        typeof document.querySelector('#btnOpenAiModal').onclick === 'function',
    );
    await click(pp, 'btnOpenAiModal');
    assert.match(await pp.locator('.ai-free-pill').innerText(), /1\.8\.48/);
    console.log(
      'PASS ordinary transparent padding miss, Escape close, installed service worker and offline reload',
    );
  } finally {
    await cc.close();
  }
}
async function multkeys() {
  const keys = ['fixture-alpha-0001', 'fixture-beta-0002', 'fixture-gamma-0003'];
  const loadSrt = async (p, name, count) => {
    const srt = Array.from(
      { length: count },
      (_, n) =>
        `${n + 1}\n00:00:${String(n + 1).padStart(2, '0')},000 --> 00:00:${String(n + 2).padStart(2, '0')},500\nOrdinary test line ${n + 1}.\n`,
    ).join('\n');
    await p.locator('#fileInputSubs').setInputFiles({
      name,
      mimeType: 'text/plain',
      buffer: Buffer.from(srt),
    });
    await p.waitForFunction(
      (n) => +document.querySelector('#cueCountBadge').textContent === n,
      count,
      { timeout: 4000 },
    );
  };
  const savedKeys = (p) =>
    p.evaluate(
      (sk) => JSON.parse(localStorage.getItem(sk)).modelscopeKeys,
      settingsKey,
    );
  const activeKey = (p) =>
    p.evaluate(
      (sk) => JSON.parse(localStorage.getItem(sk)).modelscopeKey,
      settingsKey,
    );

  // Part 1: masked multi-key management, then a run whose active credential is
  // explicitly rejected (401) retries the same batch, same model, next saved key.
  const x = await aiPage({
      provider: 'modelscope',
      modelscopeKeys: keys,
      modelscopeKey: keys[0],
      rankedMode: true,
      crossCloudV182: true,
      autoFallback: true,
      modelOrder: [
        { provider: 'modelscope', model: ms[0] },
        { provider: 'ovh', model: ovh },
      ],
    }),
    { p, c, calls } = x;
  try {
    assert.equal(await p.locator('.ai-credential-row').count(), 3);
    assert.match(await p.locator('#aiAccessBadge').innerText(), /3 מפתחות/);
    const masks = await p.locator('.ai-credential-mask').allInnerTexts();
    assert.deepEqual(masks, keys.map((k) => '••••' + k.slice(-4)));
    const modalText = await p.locator('#aiTranslateModal').innerText();
    for (const k of keys) assert.equal(modalText.includes(k), false, k);
    assert.equal(await p.locator('.ai-credential-row .badge-ok').count(), 1);
    await shots(p, 'multi-key-list');
    // Add a fourth credential: it is stored and becomes active.
    const added = 'fixture-delta-0004';
    await p.locator('#setModelScopeKey').fill(added);
    await click(p, 'btnSaveSettings');
    assert.equal(await p.locator('.ai-credential-row').count(), 4);
    assert.equal(await activeKey(p), added);
    assert.deepEqual(await savedKeys(p), [added, ...keys]);
    // Activate the first key again, then remove the extra one.
    await p.locator('[data-cred-action="activate"]').first().click();
    assert.equal(await activeKey(p), keys[0]);
    p.once('dialog', (d) => d.accept());
    await p.locator('[data-cred-action="remove"]').nth(1).click();
    assert.deepEqual(await savedKeys(p), keys);
    assert.equal(await activeKey(p), keys[0]);
    assert.equal(
      modalText.includes(added) ||
        (await p.locator('#aiTranslateModal').innerText()).includes(added),
      false,
    );
    await shots(p, 'multi-key-managed');

    await loadSrt(p, 'multi.srt', 3);
    p.on('dialog', (d) => d.accept());
    let rejected = false;
    x.setTranslation((req) => {
      if (!rejected && req.key === `Bearer ${keys[0]}`) {
        rejected = true;
        return 'badkey';
      }
      return 200;
    });
    await click(p, 'btnAiStartRun');
    await check(p, () => !document.querySelector('#btnAiStartRun').disabled);
    assert.equal(calls.length, 2, JSON.stringify(calls.map((q) => [q.host, q.key])));
    assert.equal(calls[0].host, msHost);
    assert.equal(calls[0].key, `Bearer ${keys[0]}`);
    assert.equal(calls[1].host, msHost);
    assert.equal(calls[1].key, `Bearer ${keys[1]}`);
    assert.equal(calls[0].body.model, calls[1].body.model);
    assert.deepEqual(calls[0].payload, calls[1].payload);
    assert.match(await p.locator('#aiFallbackList').textContent(), /דחה את המפתח/);
    assert.match(await p.locator('#aiProgressLog').innerText(), /תורגמו 3 שורות/);
    await p.locator('#aiProgressLog').scrollIntoViewIfNeeded();
    await shots(p, 'multi-key-rotation');
    console.log(
      'PASS masked multi-key add/activate/remove, 401 rotates credential on same model, no key text in DOM',
    );
  } finally {
    await c.close();
  }

  // Part 2: a shared 429 is not credential-specific: no other saved key is
  // tried; the run respects the block and uses the approved fallback provider.
  const y = await aiPage({
      provider: 'modelscope',
      modelscopeKeys: keys,
      modelscopeKey: keys[0],
      rankedMode: true,
      crossCloudV182: true,
      autoFallback: true,
      modelOrder: [
        { provider: 'modelscope', model: ms[0] },
        { provider: 'ovh', model: ovh },
      ],
    }),
    { p: p2, c: c2, calls: calls2 } = y;
  try {
    await loadSrt(p2, 'multi.srt', 1);
    p2.on('dialog', (d) => d.accept());
    y.setTranslation((req) => (req.host === msHost ? 429 : 200));
    await click(p2, 'btnAiStartRun');
    await check(p2, () => !document.querySelector('#btnAiStartRun').disabled);
    assert.equal(calls2.length, 2, JSON.stringify(calls2.map((q) => [q.host, q.key])));
    assert.equal(calls2[0].host, msHost);
    assert.equal(calls2[0].key, `Bearer ${keys[0]}`);
    assert.equal(calls2[1].host, ovhHost);
    assert.equal(calls2[1].key, undefined);
    assert(
      calls2.every((q) => q.key !== `Bearer ${keys[1]}` && q.key !== `Bearer ${keys[2]}`),
      'a shared 429 must not rotate credentials',
    );
    assert.match(await p2.locator('#aiFallbackList').textContent(), /ModelScope.*OVHcloud/);
    await shots(p2, 'multi-key-no-rotation-on-429');

    // A generic 401 without explicit invalid-credential evidence is ambiguous:
    // no other saved key is tried either; the approved fallback provider runs.
    calls2.length = 0;
    await p2.reload();
    await check(p2, () => document.querySelector('#btnOpenAiModal').onclick);
    await click(p2, 'btnOpenAiModal');
    await loadSrt(p2, 'multi2.srt', 2);
    y.setTranslation((req) => (req.host === msHost ? 401 : 200));
    await click(p2, 'btnAiStartRun');
    await check(p2, () => !document.querySelector('#btnAiStartRun').disabled);
    assert.equal(calls2.length, 2, JSON.stringify(calls2.map((q) => [q.host, q.key])));
    assert.equal(calls2[0].host, msHost);
    assert.equal(calls2[0].key, `Bearer ${keys[0]}`);
    assert.equal(calls2[1].host, ovhHost);
    assert(
      calls2.every((q) => q.key !== `Bearer ${keys[1]}` && q.key !== `Bearer ${keys[2]}`),
      'a generic 401 must not rotate credentials',
    );
    assert.match(await p2.locator('#aiFallbackList').textContent(), /ModelScope.*OVHcloud/);
    await shots(p2, 'multi-key-no-rotation-generic-401');
    console.log('PASS no credential rotation on shared 429 or generic 401, approved provider fallback');
  } finally {
    await c2.close();
  }

  // Part 3: a malformed reply splits the batch into smaller groups on the same
  // model and credential until every cue completes; validated rows are never
  // re-requested.
  const z = await aiPage({
      provider: 'modelscope',
      modelscopeKeys: keys,
      modelscopeKey: keys[0],
      rankedMode: true,
      autoFallback: true,
      modelOrder: [{ provider: 'modelscope', model: ms[0] }],
    }),
    { p: p3, c: c3, calls: calls3 } = z;
  try {
    await loadSrt(p3, 'multi3.srt', 4);
    p3.on('dialog', (d) => d.accept());
    z.setTranslation((req) =>
      req.payload.translate_these_lines.length > 2 ? 'badjson' : 200,
    );
    await click(p3, 'btnAiStartRun');
    await check(p3, () => !document.querySelector('#btnAiStartRun').disabled);
    assert.equal(calls3.length, 3, JSON.stringify(calls3.map((q) => [q.host, q.payload.translate_these_lines.length])));
    assert(calls3.every((q) => q.key === `Bearer ${keys[0]}` && q.host === msHost));
    assert.equal(calls3[0].payload.translate_these_lines.length, 4);
    const requested = calls3
      .slice(1)
      .flatMap((q) => q.payload.translate_these_lines.map((l) => l.i))
      .sort((a, b) => a - b);
    assert.deepEqual(requested, [0, 1, 2, 3], 'each row validated exactly once');
    assert.match(await p3.locator('#aiProgressLog').innerText(), /תורגמו 4 שורות/);
    assert.equal(await p3.locator('#aiProgressPct').innerText(), '100%');
    await p3.locator('#aiProgressLog').scrollIntoViewIfNeeded();
    await shots(p3, 'multi-key-split-recovery');
    console.log('PASS malformed reply splits to smaller groups on same model, 100% only after full completion');
  } finally {
    await c3.close();
  }

  // Part 4: exhaustion - a lone cue that keeps returning malformed replies is
  // retried once on the same model and credential, then the run stops with an
  // actionable diagnosis, no false 100%, and resume completes it afterwards.
  const w = await aiPage({
      provider: 'modelscope',
      modelscopeKeys: keys,
      modelscopeKey: keys[0],
      rankedMode: true,
      autoFallback: true,
      modelOrder: [{ provider: 'modelscope', model: ms[0] }],
    }),
    { p: p4, c: c4, calls: calls4 } = w;
  try {
    await loadSrt(p4, 'multi4.srt', 1);
    p4.on('dialog', (d) => d.accept());
    w.setTranslation(() => 'badjson');
    await click(p4, 'btnAiStartRun');
    await check(p4, () => !document.querySelector('#btnAiStartRun').disabled);
    assert.equal(calls4.length, 3, JSON.stringify(calls4.map((q) => [q.host, q.key]))); // initial + lone retry + one smaller-group second pass
    assert(calls4.every((q) => q.key === `Bearer ${keys[0]}`));
    const log = await p4.locator('#aiProgressLog').innerText();
    assert.match(log, /לא נשמרו שורות חדשות/);
    assert.match(log, /נותרו 1 שורות חסרות בהרצה הזו/);
    assert.notEqual(await p4.locator('#aiProgressPct').innerText(), '100%');
    await shots(p4, 'multi-key-exhaustion');
    w.setTranslation(() => 200);
    await click(p4, 'btnAiResumeRun');
    await p4.waitForFunction(() => document.querySelector('#aiProgressLog').textContent.includes('תורגמו 1 שורות'), undefined, { timeout: 30000 });
    assert.equal(calls4.length, 4);
    assert.match(await p4.locator('#aiProgressLog').innerText(), /תורגמו 1 שורות/);
    await shots(p4, 'multi-key-resume-after-exhaustion');
    console.log('PASS exhaustion stops with diagnosis and no false 100%, resume completes the remaining cue');
  } finally {
    await c4.close();
  }
}
// A point between two painted runs on the same scanline of an ASS region.
async function gapInAss(p, left, top, right, bottom) {
  return p.locator('.JASSUB canvas').evaluate(
    (c, { left, top, right, bottom }) => {
      const r = c.getBoundingClientRect(),
        x1 = Math.floor((left * c.width) / 960),
        x2 = Math.floor((right * c.width) / 960),
        y1 = Math.floor((top * c.height) / 408),
        y2 = Math.floor((bottom * c.height) / 408),
        ctx = c.getContext('2d');
      const w = x2 - x1;
      const painted = ctx.getImageData(x1, y1, w, y2 - y1).data;
      const alpha = (x, y) => painted[((y - y1) * w + x - x1) * 4 + 3];
      // Browser click coordinates are integer CSS coordinates. Pick an actual
      // dispatchable point inside the gap, not a fractional coordinate that
      // can land on the preceding scanline at subpixel letterbox offsets.
      const toCanvasY = (y) => Math.floor((y - r.top) * c.height / r.height);
      const toCanvasX = (x) => Math.floor((x - r.left) * c.width / r.width);
      const middle = r.top + ((y1 + y2) / 2 * r.height) / c.height;
      const rows = [];
      for (let clientY = Math.ceil(r.top + (y1 + 2) * r.height / c.height);
        toCanvasY(clientY) < y2 - 2; clientY++) rows.push(clientY);
      rows.sort((a, b) => Math.abs(a - middle) - Math.abs(b - middle));
      for (const clientY of rows) {
        const y = toCanvasY(clientY), runs = [];
        let start = -1;
        for (let x = x1; x <= x2; x++) {
          if (x < x2 && alpha(x, y) > 16) { if (start < 0) start = x; }
          else if (start >= 0) { runs.push([start, x - 1]); start = -1; }
        }
        for (let i = 0; i + 1 < runs.length; i++) {
          const lo = runs[i][1] + 1, hi = runs[i + 1][0] - 1;
          if (hi - lo < 3) continue;
          const clientX = Math.round(r.left + ((lo + hi + 1) / 2 * r.width) / c.width);
          const x = toCanvasX(clientX);
          if (x >= lo && x <= hi) return { x: clientX, y: clientY };
        }
      }
      return null;
    },
    { left, top, right, bottom },
  );
}
// The point between two adjacent words of one rendered caption line.
async function wordGap(p, name, line = 0) {
  return p.getByRole('button', { name }).evaluate((n, line) => {
    const text = n.children[line]?.firstChild;
    if (!text) return null;
    const words = [...text.textContent.matchAll(/\S+/gu)];
    if (words.length < 2) return null;
    const range = document.createRange(),
      rectOf = (m) => {
        range.setStart(text, m.index);
        range.setEnd(text, m.index + m[0].length);
        return range.getClientRects()[0];
      };
    const r1 = rectOf(words[0]), r2 = rectOf(words[1]);
    const lo = r1.left <= r2.left ? r1 : r2, hi = r1.left <= r2.left ? r2 : r1;
    return { x: (lo.right + hi.left) / 2, y: lo.top + lo.height / 2 };
  }, line);
}
async function hitfill(p, mode, kind) {
  await prepare(p, kind);
  // Transparent captions: with no visible backdrop, only the line itself counts.
  await p.locator('#globalBgBoxCheck').uncheck();
  if (mode === 'app' && kind === 'srt') {
    // Windowed playback: clicking a word gap in the displayed subtitle opens
    // the same on-video editor; clicking plain video keeps toggling playback.
    const gap = await wordGap(p, /Second ordinary cue/);
    await p.mouse.click(gap.x, gap.y);
    await check(p, () => !document.querySelector('#onVideoEditor').classList.contains('hidden'));
    assert.equal(await p.locator('#fullscreenSubtitleDialog').evaluate((d) => d.open), false);
    assert.equal(await activeText(p), 'Second ordinary cue');
    assert.equal(await p.locator('#btnOveAiOnce').isVisible(), true);
    await click(p, 'btnOveCancel');
    await check(p, () => document.querySelector('#onVideoEditor').classList.contains('hidden'));
    const vb = await p.locator('#videoPlayer').boundingBox();
    await p.mouse.click(vb.x + vb.width / 2, vb.y + vb.height / 2);
    await p.waitForFunction(() => !document.querySelector('video').paused);
    await p.locator('video').evaluate((v) => { v.pause(); v.currentTime = 4; });
    await p.waitForTimeout(90);
    await shots(p, 'windowed-line-fill');
    console.log('PASS windowed line fill opens same editor, outside subtitles keeps playback toggle');
  }
  await full(p);
  if (kind === 'srt') {
    // LTR: the gap between two words of the visible line selects its cue.
    const gap = await wordGap(p, /Second ordinary cue/);
    assert(gap, 'word gap point exists');
    await p.mouse.click(gap.x, gap.y);
    assert.equal(await activeText(p), 'Second ordinary cue');
    await click(p, 'btnCloseFullscreenSubtitles');
    await isClosed(p);
    await p.locator('#videoPlayer').evaluate((v) => { v.pause(); v.currentTime = 4; });

    // RTL + multiline: gap between words on the second line selects the cue.
    await p.locator('#fileInputSubs').setInputFiles({
      name: 'rtl.srt',
      mimeType: 'text/plain',
      buffer: Buffer.from(
        '1\n00:00:00,000 --> 00:00:10,000\nשורה ראשונה בעברית כאן\nשורה שנייה עם מילים נוספות\n',
      ),
    });
    await check(p, () => +document.querySelector('#cueCountBadge').textContent === 1);
    await p.locator('#videoPlayer').evaluate((v) => { v.pause(); v.currentTime = 4; });
    await p.waitForTimeout(120);
    const rtlGap = await wordGap(p, /שורה ראשונה/, 1);
    assert(rtlGap, 'RTL second-line gap point exists');
    await shots(p, `${mode}-rtl-line`);
    await p.mouse.click(rtlGap.x, rtlGap.y);
    assert.match(await activeText(p), /שורה שנייה עם מילים נוספות/);
    await click(p, 'btnCloseFullscreenSubtitles');
    await isClosed(p);
    await p.locator('#videoPlayer').evaluate((v) => { v.pause(); v.currentTime = 4; });

    // Just under the last line's text (button padding) is not the line: no
    // editor opens; the click does what a plain video click does.
    const pad = await p.getByRole('button', { name: /שורה ראשונה/ }).evaluate((n) => {
      const rows = [...n.querySelectorAll('span')];
      const range = document.createRange();
      range.selectNodeContents(rows.at(-1).firstChild);
      const r = range.getClientRects()[0];
      return { x: r.left + r.width / 2, y: r.bottom + 1.5 };
    });
    await p.mouse.click(pad.x, pad.y);
    await p.waitForTimeout(150);
    assert.equal(await p.locator('#onVideoEditor').evaluate((n) => n.classList.contains('hidden')), true);
    assert.equal(await ff(p).evaluate((d) => d.open), false);
    await p.waitForFunction(() => !document.querySelector('video').paused);
    await p.locator('#videoPlayer').evaluate((v) => { v.pause(); v.currentTime = 4; });
    await p.waitForTimeout(90);

    // Outside click: closes the editor window, continues playback, keeps the
    // unsaved edit as a draft without committing it; no click-through/reopen.
    const openRtl = await wordGap(p, /שורה ראשונה/, 0);
    await p.mouse.click(openRtl.x, openRtl.y);
    assert.match(await activeText(p), /שורה ראשונה בעברית כאן/);
    assert.equal(await p.locator('#btnOveAiOnce').isVisible(), true);
    await p.locator('#oveTextInput').fill('טיוטה לא שמורה');
    const box = await ff(p).boundingBox();
    const bx = box.x > 14 ? box.x - 8 : box.x + box.width + 8;
    await shots(p, `${mode}-srt-editor-open`);
    await p.mouse.click(bx, box.y + 40);
    await check(p, () => !document.querySelector('#fullscreenSubtitleDialog').open);
    await isClosed(p);
    await p.waitForFunction(() => !document.querySelector('video').paused);
    assert.match(
      await p.getByRole('button', { name: /שורה ראשונה/ }).first().getAttribute('aria-label'),
      /שורה ראשונה בעברית כאן/,
    );
    assert.equal(
      await p.getByRole('button', { name: /טיוטה לא שמורה/ }).count(),
      0,
      'unsaved text must not be committed to the cue',
    );
    await p.locator('#videoPlayer').evaluate((v) => { v.pause(); v.currentTime = 4; });
    await p.waitForTimeout(90);
    const reopen = await wordGap(p, /שורה ראשונה/, 0);
    await p.mouse.click(reopen.x, reopen.y);
    assert.equal(await activeText(p), 'טיוטה לא שמורה', 'draft restored on reopen');
    await click(p, 'btnCloseFullscreenSubtitles');
    await isClosed(p);
    await shots(p, `${mode}-srt-draft-restored`);
  } else {
    await check(
      p,
      () =>
        document.querySelector('.JASSUB:not(.ass-hidden) canvas') &&
        document.querySelector('#activeSubDisplay').classList.contains('hidden'),
    );
    let gap = null;
    for (let i = 0; i < 15 && !gap; i++) {
      await p.waitForTimeout(150);
      gap = await gapInAss(p, 348, 334, 614, 377);
    }
    assert(gap, 'ASS internal line gap found');
    await shots(p, `${mode}-ass-line`);
    await p.mouse.click(gap.x, gap.y);
    assert.equal(await activeText(p), 'MAIN CAPTION');
    assert.equal(await p.locator('#oveCueBadge').innerText(), '#7');
    await click(p, 'btnCloseFullscreenSubtitles');
    await isClosed(p);
    await p.locator('video').evaluate((v) => { v.pause(); v.currentTime = 4; });
    await p.waitForTimeout(90);
  }
  console.log('PASS', mode, kind, 'line fill hit-testing');
}
async function onces() {
  const x = await aiPage({
      provider: 'modelscope',
      modelscopeKey: dummy,
      modelscopeModel: ms[0],
      rankedMode: true,
      autoFallback: true,
      modelOrder: [{ provider: 'modelscope', model: ms[0] }],
    }),
    { p, c, calls } = x;
  try {
    await p.locator('[data-close-modal="aiTranslateModal"]').click();
    await p.locator('#fileInputSubs').setInputFiles({
      name: 'once.srt',
      mimeType: 'text/plain',
      buffer: Buffer.from(
        '1\n00:00:01,000 --> 00:00:03,000\nFirst source line.\n\n2\n00:00:04,000 --> 00:00:06,000\nSecond source line.\n',
      ),
    });
    await check(p, () => +document.querySelector('#cueCountBadge').textContent === 2);
    p.on('dialog', (d) => d.accept());
    await click(p, 'btnToggleDrawer');
    await p.locator('[data-open-ove]').first().click();
    assert.equal(await activeText(p), 'First source line.');
    // Missing-history states on a fresh cue.
    assert.equal(await p.locator('#btnOveRestorePrev').isDisabled(), true);
    assert.equal(await p.locator('#btnOveRevertSource').isDisabled(), true);
    // One-time retranslation with a different provider+model, approved once.
    const before = await p.evaluate((sk) => localStorage.getItem(sk), settingsKey);
    await p.locator('#oveOnceModel').selectOption(`ovh|${ovh}`);
    await click(p, 'btnOveAiOnce');
    await check(p, () => document.querySelector('#oveTextInput').value === 'שורת בדיקה בעברית.');
    assert.equal(calls.length, 1, JSON.stringify(calls.map((q) => [q.host, q.key])));
    assert.equal(calls[0].host, ovhHost);
    assert.equal(calls[0].key, undefined);
    assert.equal(calls[0].payload.translate_these_lines.length, 1);
    // No global mutation: settings, ranked order and route are untouched.
    assert.equal(await p.evaluate((sk) => localStorage.getItem(sk), settingsKey), before);
    assert.equal(await p.locator('#btnOveRevertSource').isDisabled(), false);
    await shots(p, 'once-retranslation');
    // Successive edits: manual edit pushes the AI text to previous history.
    await p.locator('#oveTextInput').fill('עריכה ידנית זמנית');
    await p.locator('#oveTextInput').press('Tab');
    assert.equal(await p.locator('#btnOveRestorePrev').isDisabled(), false);
    await click(p, 'btnOveRestorePrev');
    assert.equal(await activeText(p), 'שורת בדיקה בעברית.');
    // Revert all the way to the English source, then restore again.
    await click(p, 'btnOveRevertSource');
    assert.equal(await activeText(p), 'First source line.');
    assert.equal(await p.locator('#btnOveRevertSource').isDisabled(), true);
    await click(p, 'btnOveRestorePrev');
    assert.equal(await activeText(p), 'שורת בדיקה בעברית.');
    // Failure never overwrites the current text.
    x.setTranslation(() => 500);
    const statusBefore = await p.locator('#oveAiRunStatus').innerText();
    await click(p, 'btnOveAiOnce');
    await p.waitForFunction((before) => { const t = document.querySelector('#oveAiRunStatus').textContent;
      return t.length > 0 && t !== before && !t.startsWith('מתרגם'); }, statusBefore, { timeout: 90000 });
    assert.equal(await activeText(p), 'שורת בדיקה בעברית.');
    assert.equal(calls.length, 2);
    console.log('PASS one-time model retranslation, no settings mutation, successive restore/revert, failure keeps text');

    // The reported failure mode on the actual editor: a contaminated name
    // (מאסאטו for an explicit Takeru-sama) is rejected before saving; the
    // corrective retry runs on the same model; a faithful reply then saves.
    await p.locator('#fileInputSubs').setInputFiles({
      name: 'takeru.srt',
      mimeType: 'text/plain',
      buffer: Buffer.from(
        '1\n00:00:01,000 --> 00:00:04,000\nTakeru-sama, you have to be patient until your Maken is found.\n',
      ),
    });
    await check(p, () => +document.querySelector('#cueCountBadge').textContent === 1);
    await p.locator('[data-open-ove]').first().click();
    assert.equal(
      await activeText(p),
      'Takeru-sama, you have to be patient until your Maken is found.',
    );
    x.setReply(() => 'מאסאטו-סאמה, צריך להתאזר בסבלנות עד שהמאקו שלך יימצא.');
    await p.locator('#oveOnceModel').selectOption(`ovh|${ovh}`);
    x.setTranslation(() => 200);
    let callsBefore = calls.length;
    await click(p, 'btnOveAiOnce');
    // OVH sends to one model are paced 31s apart, including corrective retries.
    await p.waitForFunction(() =>
      document.querySelector('#oveAiRunStatus').textContent.includes('Takeru'),
      undefined, { timeout: 120000 });
    assert.equal(
      await activeText(p),
      'Takeru-sama, you have to be patient until your Maken is found.',
      'a contaminated reply never replaces the cue text',
    );
    assert.equal(calls.length, callsBefore + 2, 'initial attempt plus one corrective retry');
    assert.match(await p.locator('#oveAiRunStatus').innerText(), /לא נשמרה/);
    await shots(p, 'once-name-rejected');
    x.setReply(() => 'טאקרו-סאמה, צריך להתאזר בסבלנות עד שהמאקו שלך יימצא.');
    callsBefore = calls.length;
    await click(p, 'btnOveAiOnce');
    await p.waitForFunction(() =>
        document.querySelector('#oveTextInput').value ===
        'טאקרו-סאמה, צריך להתאזר בסבלנות עד שהמאקו שלך יימצא.',
      undefined, { timeout: 120000 });
    assert.equal(calls.length, callsBefore + 1, 'a faithful reply needs no retry');
    assert.equal(
      await activeText(p),
      'טאקרו-סאמה, צריך להתאזר בסבלנות עד שהמאקו שלך יימצא.',
    );
    await shots(p, 'once-name-saved');
    console.log('PASS one-row name rejection before save, corrective retry, faithful save');
  } finally {
    await c.close();
  }
}
async function fonts() {
  const [c, p] = await openContext(true);
  try {
    await prepare(p, 'srt');
    // Template mode (may) without an available Narkisim: the app must say so.
    await p.locator('#expAssTypography').evaluate((n) => {
      n.value = 'may';
      n.dispatchEvent(new Event('change'));
    });
    await p.locator('#fileInputSubs').setInputFiles({
      name: 'hebrew.srt',
      mimeType: 'text/plain',
      buffer: Buffer.from(
        '1\n00:00:01,000 --> 00:00:09,000\nזוהי שורת בדיקה עברית לגופן\n',
      ),
    });
    await check(p, () => +document.querySelector('#cueCountBadge').textContent === 1);
    await p.locator('#videoPlayer').evaluate((v) => { v.pause(); v.currentTime = 4; });
    // Availability signal: visible warning while Narkisim is unavailable.
    await click(p, 'btnOpenExportModal');
    const avail = p.locator('#assFontAvailability');
    assert.equal(await avail.isVisible(), true);
    assert.match(await avail.innerText(), /לא נטען למנוע הכתוביות/);
    assert.match(await p.locator('#toastContainer').innerText(), /גופן חלופי/);
    await shots(p, 'font-fallback-signaled');
    // A user-loaded local font is name-sniffed and registered for playback.
    await p.locator('#fileAssPreviewFonts').setInputFiles('/usr/share/fonts/truetype/noto/NotoSerifHebrew-Regular.ttf');
    await check(p, () => document.fonts.check('700 16px "Noto Serif Hebrew"'));
    assert.match(await p.locator('#assPreviewFontStatus').innerText(), /נטענו 1/);
    // Still honest about Narkisim itself.
    assert.match(await p.locator('#assFontAvailability').innerText(), /לא נטען למנוע הכתוביות/);
    await p.locator('[data-close-modal="exportModal"]').first().click();
    // Opening the editor forces the DOM overlay renderer even when ASS is ready.
    await click(p, 'btnToggleDrawer');
    await p.locator('[data-open-ove]').first().click();
    await check(p, () => !document.querySelector('#onVideoEditor').classList.contains('hidden'));
    const style = await p.locator('.sub-live-box').first().evaluate((n) => {
      const cs = getComputedStyle(n);
      return { family: cs.fontFamily, weight: cs.fontWeight };
    });
    assert.match(style.family, /Narkisim/);
    assert.equal(style.weight, '800', 'template playback renders bold');
    // Actual pixels: switch the rendered cue to the loaded family and compare.
    const crop = p.locator('.sub-live-box').first();
    const before = await crop.screenshot();
    await p.locator('.sub-live-box').first().evaluate((n) => {
      n.style.fontFamily = '"Noto Serif Hebrew", serif';
    });
    await p.waitForTimeout(250);
    const after = await crop.screenshot();
    assert.notDeepEqual(Buffer.compare(before, after), 0, 'loaded font must change rendered pixels');
    await shots(p, 'font-loaded-pixels');
    // And the renderer receives the raw font for the ASS canvas too.
    await click(p, 'btnOveCancel');
    await check(p, () => document.querySelector('.JASSUB:not(.ass-hidden) canvas'));
    await shots(p, 'font-jassub-canvas');
    console.log('PASS typography: bold template playback, fallback signaled, local font registered for overlay and ASS renderer');
  } finally {
    await c.close();
  }
}
// Fractional display scaling (125%) made the worker report a fractional frame
// size while the canvas backing stays integer; subtitle hit-testing must still
// open the editor in windowed and fullscreen playback.
async function dpr() {
  const c = await browser.newContext({
    ...flags,
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1.25,
  });
  const p = await c.newPage();
  p.setDefaultTimeout(4500);
  watch(p);
  try {
    await p.goto(origin);
    await prepare(p, 'ass');
    await p.locator('#videoPlayer').evaluate((v) => { v.pause(); v.currentTime = 4; });
    await check(p, () => document.querySelectorAll('.toast').length === 0);
    await p.waitForTimeout(300);
    let pt;
    for (let i = 0; i < 15 && !pt; i++) {
      await p.waitForTimeout(150);
      pt = await sampleAss(p, 116, 91, 300, 140);
    }
    assert(pt, 'ASS rendered caption pixels at 1.25 DPR');
    await p.mouse.click(pt.x, pt.y);
    await check(p, () => !document.querySelector('#onVideoEditor').classList.contains('hidden'));
    assert.match(await activeText(p), /LEFT TITLE/);
    await click(p, 'btnOveCancel');
    await check(p, () => document.querySelector('#onVideoEditor').classList.contains('hidden'));
    await full(p);
    await p.waitForTimeout(600);
    let pt2;
    for (let i = 0; i < 15 && !pt2; i++) {
      await p.waitForTimeout(150);
      pt2 = await sampleAss(p, 673, 48, 915, 129);
    }
    assert(pt2, 'ASS rendered in fullscreen at 1.25 DPR');
    await p.mouse.click(pt2.x, pt2.y);
    assert.match(await activeText(p), /RIGHT TITLE/);
    await click(p, 'btnCloseFullscreenSubtitles');
    await isClosed(p);
    console.log('PASS fractional DPR windowed and fullscreen subtitle clicks');
  } finally {
    await c.close();
  }
}
// Total painted alpha pixels on the ASS canvas: which font actually rendered
// changes this count for the same cue text.
async function canvasInk(p) {
  return p.locator('.JASSUB canvas').evaluate((c) => {
    const data = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] > 16) n++;
    return n;
  });
}
async function waitAssInk(p, min = 50) {
  let ink = 0;
  for (let i = 0; i < 25 && ink < min; i++) {
    await p.waitForTimeout(200);
    ink = await canvasInk(p);
  }
  return ink;
}
// Local Narkisim: the installed-fonts button (Local Font Access), IndexedDB
// persistence across reloads, the clear control, weight-range registration,
// and the ASS renderer really using the loaded font. The font is the
// documented test double from fixtures/FONTS.txt, never real Narkisim.
async function fontsys() {
  const c = await browser.newContext({
    ...flags,
    viewport: { width: 1440, height: 900 },
  });
  await c.route('**/*', (r) =>
    r.request().url().startsWith(origin) ? r.continue() : r.abort(),
  );
  await c.addInitScript(() => {
    // Stand-in for the Local Font Access API, served by the test server.
    window.queryLocalFonts = async () => {
      const bytes = await (
        await fetch('/tests/fixtures/font-standin-regular.ttf')
      ).arrayBuffer();
      return [
        {
          family: 'Narkisim',
          fullName: 'Narkisim test double Regular',
          postscriptName: 'NarkisimTestDouble-Regular',
          style: 'Regular',
          blob: async () => new Blob([bytes]),
        },
      ];
    };
  });
  const p = await c.newPage();
  p.setDefaultTimeout(6000);
  watch(p);
  try {
    await p.goto(origin);
    await p.waitForFunction(
      () => document.querySelector('#btnFullscreen').onclick,
    );
    await prepare(p, 'srt');
    await p.locator('#expAssTypography').evaluate((n) => {
      n.value = 'may';
      n.dispatchEvent(new Event('change'));
    });
    await p.locator('#fileInputSubs').setInputFiles({
      name: 'hebrew.srt',
      mimeType: 'text/plain',
      buffer: Buffer.from(
        '1\n00:00:01,000 --> 00:00:09,000\nזוהי שורת בדיקה עברית לגופן\n',
      ),
    });
    await check(
      p,
      () => +document.querySelector('#cueCountBadge').textContent === 1,
    );
    await p
      .locator('#videoPlayer')
      .evaluate((v) => {
        v.pause();
        v.currentTime = 4;
      });
    await click(p, 'btnOpenExportModal');
    // Honest signal while nothing is loaded.
    assert.match(
      await p.locator('#assFontAvailability').innerText(),
      /לא נטען למנוע הכתוביות/,
    );
    // Installed-fonts button: finds and loads the (stubbed) system Narkisim.
    await click(p, 'btnUseInstalledFonts');
    await p.waitForFunction(
      () =>
        /נמצאו ונטענו 1 גופני Narkisim/.test(
          document.querySelector('#assPreviewFontStatus').textContent,
        ),
    );
    await p.waitForFunction(
      () =>
        [...document.fonts].some((f) => f.family === 'Narkisim'),
    );
    assert.match(
      await p.locator('#assFontAvailability').innerText(),
      /נטען לנגן/,
    );
    // Weight range: bold text selects the loaded family, not a fallback.
    assert.equal(
      await p.evaluate(
        () => [...document.fonts].find((f) => f.family === 'Narkisim')?.weight,
      ),
      '1 1000',
      'bold weight registered for the loaded font',
    );
    await p.locator('[data-close-modal="exportModal"]').first().click();
    // The ASS renderer paints the May-template caption with the loaded font.
    await check(
      p,
      () => document.querySelector('.JASSUB:not(.ass-hidden) canvas'),
    );
    const inkWithFont = await waitAssInk(p);
    assert(inkWithFont > 50, 'ASS caption painted with the loaded font');
    await shots(p, 'fontsys-ass-loaded');
    // Regular vs bold style with only a regular font loaded: libass either
    // synthesizes bold or honestly renders regular. Both are acceptable; the
    // check records which one happens and never falls back to another family.
    await p.locator('#expAssTypography').evaluate((n) => {
      n.value = 'source';
      n.dispatchEvent(new Event('change'));
    });
    const boldAss = [
      '[Script Info]',
      'ScriptType: v4.00+',
      'PlayResX: 960',
      'PlayResY: 408',
      '',
      '[V4+ Styles]',
      'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
      'Style: R,Narkisim,60,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,2,0,2,20,20,20,1',
      'Style: B,Narkisim,60,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,2,0,2,20,20,20,1',
      '',
      '[Events]',
      'Format: Layer, Start, End, Style, Actor, MarginL, MarginR, MarginV, Effect, Text',
      'Dialogue: 0,0:00:01.00,0:00:05.00,R,,0,0,0,,זוהי שורת בדיקה עברית לגופן',
      'Dialogue: 0,0:00:06.00,0:00:09.00,B,,0,0,0,,זוהי שורת בדיקה עברית לגופן',
    ].join('\n');
    await p.locator('#fileInputSubs').setInputFiles({
      name: 'bold.ass',
      mimeType: 'text/plain',
      buffer: Buffer.from(boldAss),
    });
    await check(
      p,
      () => +document.querySelector('#cueCountBadge').textContent === 2,
    );
    await p
      .locator('#videoPlayer')
      .evaluate((v) => {
        v.pause();
        v.currentTime = 2;
      });
    const inkRegular = await waitAssInk(p);
    assert(inkRegular > 50, 'regular-weight caption painted');
    await shots(p, 'fontsys-regular-style');
    await p
      .locator('#videoPlayer')
      .evaluate((v) => {
        v.pause();
        v.currentTime = 7;
      });
    let inkBold = 0;
    for (let i = 0; i < 25 && !inkBold; i++) {
      await p.waitForTimeout(200);
      const n = await canvasInk(p);
      if (Math.abs(n - inkRegular) > inkRegular * 0.02 || n > 50) inkBold = n;
    }
    assert(inkBold > 50, 'bold-style caption painted with the same family');
    console.log(
      `INFO regular-vs-bold ink ${inkRegular} vs ${inkBold}: ` +
        (inkBold > inkRegular * 1.02
          ? 'bold is synthesized/emboldened'
          : 'bold style renders regular weight with the same family'),
    );
    await shots(p, 'fontsys-bold-style');
    // Back to the template mode before the reload checks.
    await p.locator('#expAssTypography').evaluate((n) => {
      n.value = 'may';
      n.dispatchEvent(new Event('change'));
    });
    // Persistence: a reload in the same profile restores the stored fonts.
    await p.reload();
    await p.waitForFunction(
      () =>
        /שוחזרו 1 קובצי גופן/.test(
          document.querySelector('#assPreviewFontStatus')?.textContent || '',
        ),
    );
    await click(p, 'btnOpenExportModal');
    assert.match(
      await p.locator('#assFontAvailability').innerText(),
      /נטען לנגן/,
    );
    await shots(p, 'fontsys-restored');
    // The clear control removes them from the device for good.
    await click(p, 'btnClearPreviewFonts');
    await p.waitForFunction(
      () =>
        /הוסרו/.test(
          document.querySelector('#assPreviewFontStatus').textContent,
        ),
    );
    await p.reload();
    await p.waitForFunction(
      () => document.querySelector('#btnFullscreen').onclick,
    );
    await p.waitForTimeout(400);
    await click(p, 'btnOpenExportModal');
    assert(
      await p.evaluate(
        () => ![...document.fonts].some((f) => f.family === 'Narkisim'),
      ),
      'cleared fonts stay cleared after reload',
    );
    assert.match(
      await p.locator('#assFontAvailability').innerText(),
      /לא נטען למנוע הכתוביות/,
    );
    console.log(
      'PASS local Narkisim: installed-fonts button, real ASS rendering, persistence across reload, clear control, bold registration',
    );
  } finally {
    await c.close();
  }
}
async function fullscreenCursor(mode) {
  const [c, p] = await openContext(mode === 'app');
  const cursorAt = (x, y) => p.evaluate(([x, y]) =>
    getComputedStyle(document.elementFromPoint(x, y)).cursor, [x, y]);
  const idle = async (x, y) => p.waitForFunction(([x, y]) =>
    getComputedStyle(document.elementFromPoint(x, y)).cursor === 'none', [x, y]);
  try {
    await prepare(p, 'srt');
    await full(p);
    assert.equal(await p.evaluate(() => document.fullscreenElement?.id || 'app'),
      mode === 'native' ? 'playerShell' : 'app');
    const cue = p.getByRole('button', { name: /Second ordinary cue/ });
    await cue.waitFor({ state: 'visible' });
    const r = await cue.boundingBox();
    const x = Math.round(r.x + r.width / 2), y = Math.round(r.y + r.height / 2);
    await p.mouse.move(x, y - 1);
    const started = Date.now();
    await p.waitForTimeout(2000);
    await p.mouse.move(x, y);
    assert.equal(await cursorAt(x, y), 'pointer', 'visible over caption on movement');
    await p.waitForTimeout(1400);
    assert.equal(await cursorAt(x, y), 'pointer', 'idle timer restarts on movement');
    await idle(x, y);
    assert(Date.now() - started >= 4900, 'roughly three seconds after last movement');
    await p.mouse.move(x + 1, y);
    assert.equal(await cursorAt(x + 1, y), 'pointer', 'immediately restored on mouse move');
    await idle(x + 1, y);
    // Dispatch a click at the same point without mouse movement while hidden.
    await p.mouse.down();
    await p.mouse.up();
    assert.equal(await activeText(p), 'Second ordinary cue');
    await p.locator('#editorPlayback summary').click();
    await p.locator('#playerVolume').scrollIntoViewIfNeeded();
    const vol = await p.locator('#playerVolume').boundingBox();
    const vx = Math.round(vol.x + vol.width / 2), vy = Math.round(vol.y + vol.height / 2);
    await p.mouse.move(vx, vy);
    await p.waitForTimeout(3150);
    assert.equal(await cursorAt(vx, vy), 'pointer', 'stays visible on the editor playback controls');
    await click(p, 'btnCloseFullscreenSubtitles');
    await p.mouse.move(x, y);
    await idle(x, y);
    await press(p, 'f');
    await check(p, () => !document.querySelector('#playerShell').classList.contains('is-full-view'));
    const winCue = await cue.boundingBox();
    const wx = Math.round(winCue.x + winCue.width / 2), wy = Math.round(winCue.y + winCue.height / 2);
    await p.mouse.move(wx, wy);
    await p.waitForTimeout(3150);
    assert.equal(await cursorAt(wx, wy), 'pointer', 'windowed cursor never hides');
    console.log('PASS', mode, 'fullscreen cursor timeout, reset, instant reveal, hidden caption click, editor controls, windowed cursor');
  } finally { await c.close(); }
}
async function savedQa() {
  const [c,p] = await openContext();
  try {
    await p.locator('#fileInputVideo').setInputFiles(path.join(fixtures, 'test-wide.webm'));
    await check(p, () => document.querySelector('video').readyState >= 2);
    const buffer = Buffer.from('1\n00:00:02,000 --> 00:00:05,000\nTakeru-sama, wait here!\n\n2\n00:00:07,000 --> 00:00:10,000\nזה ממש awkward.\n\n3\n00:00:12,000 --> 00:00:15,000\nחבר USB עכשיו.\n\n4\n00:00:17,000 --> 00:00:20,000\nStay with me.\n');
    await p.locator('#fileInputSubs').setInputFiles({ name: 'qa-sample.srt', mimeType: 'text/plain', buffer });
    await check(p, () => document.querySelector('#cueCountBadge').textContent === '4');
    await click(p,'btnOpenQaModal');
    const originalRow = p.locator('#qaIssueList details').filter({hasText:'Takeru-sama'});
    await originalRow.locator('summary').click();
    await originalRow.locator('[data-qa-jump]').click();
    await p.locator('#oveTextInput').fill('מאסאטו, חכה כאן!');
    await click(p,'btnOveSaveResume');
    await p.locator('video').evaluate((v) => v.pause());
    await click(p,'btnOpenAiModal');
    // Fill the real project glossary (there are no model calls).
    await p.locator('#aiGlossaryInput').evaluate((input) => {
      input.value = 'Takeru = טאקרו';
      input.dispatchEvent(new Event('change', {bubbles:true}));
    });
    await p.locator('[data-close-modal="aiTranslateModal"]').click();
    await click(p,'btnOpenExportModal');
    await p.locator('#expBaseName').fill('qa-sample-out');
    const download = async () => {
      const pending = p.waitForEvent('download');
      await click(p,'btnExportSrt');
      const file = await pending;
      assert.equal(file.suggestedFilename(),'qa-sample-out.srt');
      return fs.readFile(await file.path(), 'utf8');
    };
    await shots(p,'qa-export-entry');
    const before = await download(); // Export never requires QA.
    await click(p,'btnQaFromExport');
    assert.equal(await p.locator('#exportModal').isVisible(),false);
    const rows = p.locator('#qaIssueList .qa-row');
    assert.equal(await rows.count(),3);
    assert.match(await rows.nth(0).textContent(), /לפי המילון כדאי לבדוק:.*takeru.*טאקרו/is);
    assert.match(await rows.nth(1).textContent(), /אותיות לטיניות לצד עברית:.*awkward/s);
    assert.match(await rows.nth(2).textContent(), /הטקסט עדיין זהה למקור האנגלי/);
    await shots(p,'qa-saved-results');
    await click(p,'btnQaBackToExport');
    assert.equal(await p.locator('#qaModal').isVisible(),false);
    assert.equal(await download(),before);
    assert.match(before,/מאסאטו, חכה כאן!/);
    assert.match(before,/זה ממש awkward\./);
    await click(p,'btnQaFromExport');
    await rows.nth(1).locator('summary').click();
    await rows.nth(1).locator('[data-qa-jump]').click();
    await check(p,() => Math.abs(document.querySelector('video').currentTime - 7.02) < 0.02);
    assert.equal(await p.locator('#onVideoEditor').isVisible(),true);
    assert.equal(await activeText(p),'זה ממש awkward.');
    await shots(p,'qa-cue-jump');
    console.log('PASS saved QA warnings, optional export navigation, byte-identical SRT before/after QA, real cue seek and editor');
  } finally { await c.close(); }
}
async function qaFixes() {
  const [c,p] = await openContext();
  const long = 'באקדמיית טנבי יש קבוצת תלמידים שמייצגת את כל הכיתה שלנו.';
  const lines = [
    ['02,000','05,090','אני כבר חוזר.'], ['05,000','05,670','אוי!'],
    ['07,000','14,800',long], ['16,000','16,200','הכתובית הזאת מופיעה מהר מדי!'],
    ...Array.from({length: 15},(_,i) => [`${String(20+i*2).padStart(2,'0')},000`,`${21+i*2},800`,`שלום , מה נשמע ? ${i % 2 ? 'היי!' : 'שוב!'}`]),
    ['50,000','55,600','בינתיים נבדוק שזה באמת עובד.'], ['53,000','55,000','פעם נוספת.'],
  ];
  const buffer = Buffer.from(lines.map(([a,b,text],i) => `${i+1}\n00:00:${a} --> 00:00:${b}\n${text}`).join('\n\n'));
  const load = async (page) => {
    await page.locator('#fileInputVideo').setInputFiles(path.join(fixtures, 'test-wide.webm'));
    await check(page, () => document.querySelector('video').readyState >= 2);
    await page.locator('#fileInputSubs').setInputFiles({ name: 'qa-check.srt', mimeType: 'text/plain', buffer });
    await check(page, () => document.querySelector('#cueCountBadge').textContent === '21');
  };
  try {
    await load(p);
    const exportSrt = async () => {
      const pending = p.waitForEvent('download');
      await click(p,'btnExportSrt');
      return fs.readFile(await (await pending).path(), 'utf8');
    };
      const reportRows = p.locator('#qaIssueList .qa-row');
    const preview = p.locator('#qaFixPreview');
    const compare = p.locator('#qaFixList .qa-compare');
    await click(p,'btnOpenExportModal');
    const baseline = await exportSrt();
    await click(p,'btnQaFromExport');
    await p.locator('.qa-guide summary').click();
    assert.equal(await p.locator('#qaMetricHelp dt').count(), 7);
    await p.locator('.qa-guide summary').click();
    assert.match(await p.locator('#qaResultsLimit').innerText(), /19/);
    assert.equal(await reportRows.count(),19);
    assert.equal(await p.locator('#qaIssuePager, #qaFixPager').count(),0);
    await reportRows.last().scrollIntoViewIfNeeded();
    await shots(p,'qa-continuous-report');
    await p.locator('#qaIssueFilter').selectOption('overlap');
    assert.equal(await reportRows.count(),2);
    const overlapRow = reportRows.first();
    await overlapRow.locator('summary').click();
    assert.match(await overlapRow.innerText(), /0\.09/);
    assert.match(await overlapRow.innerText(), /משך קצר מדי \(0\.67 שנ׳\)/);
    assert.equal(await overlapRow.locator('[data-qa-proposal="overlap"]').count(), 1);
    await p.locator('#qaModal .modal-body').evaluate((el) => el.scrollTop = 0);
    await p.waitForTimeout(100);
    await shots(p,'qa-report-details');
    await overlapRow.locator('[data-qa-proposal="overlap"]').click();
    assert.equal(await preview.isVisible(),true);
    assert.match(await compare.innerText(), /05,090/);
    assert.match(await compare.innerText(), /04,960/);
    await shots(p,'qa-preview-timing');
    await press(p,'Escape');
    assert.equal(await preview.isVisible(),false);
    await click(p,'btnQaBackToExport');
    assert.equal(await exportSrt(),baseline,'canceling preview cannot change exported text');
    await click(p,'btnQaFromExport');
    await click(p,'btnQaPeak');
    assert.equal(await p.locator('#qaIssueFilter').inputValue(),'speed');
    assert.match(await p.locator('#qaIssueList details[open]').innerText(), /הכתובית הזאת מופיעה מהר מדי/);
    await click(p,'btnQaFixPunct');
    assert.equal(await p.locator('#btnQaApplyFixes').isDisabled(),true);
    assert.equal(await compare.count(),15);
    await p.locator('#qaFixList input').first().check();
    await p.locator('#qaFixList input').nth(12).check();
    assert.equal(await p.locator('#qaFixList input').first().isChecked(),true);
    await p.locator('#qaFixList input').nth(12).scrollIntoViewIfNeeded();
    await shots(p,'qa-preview-text');
    await click(p,'btnQaApplyFixes');
    assert.equal(await p.locator('#btnQaUndoFix').isVisible(),true);
    assert.match(await p.locator('#qaNotice').innerText(), /הוחלו 2 תיקונים/);
    await shots(p,'qa-undo');
    await click(p,'btnQaBackToExport');
    const selected = await exportSrt();
    const replacements = (selected.match(/שלום, מה נשמע\?/g) || []).length;
    assert.equal(replacements,2,'only the selected rows change, including far-apart rows');
    await click(p,'btnQaFromExport');
    await click(p,'btnQaUndoFix');
    await click(p,'btnQaBackToExport');
    assert.equal(await exportSrt(), baseline, 'SHA-equivalent source after dedicated undo');
    await click(p,'btnQaFromExport');
    await click(p,'btnQaWrapLines');
    assert.equal(await compare.count(),1);
    const after = await compare.locator(':scope > div').nth(1).locator('.qa-text').innerText();
    assert.equal(after.replace('\n',' '),long);
    assert.equal(after.split('\n').length,2);
    await p.locator('#qaFixList input').check();
    await click(p,'btnQaApplyFixes');
    await click(p,'btnQaBackToExport');
    assert.notEqual(await exportSrt(), baseline);
    await click(p,'btnQaFromExport');
    await click(p,'btnQaUndoFix');
    await click(p,'btnQaFixOverlaps');
    assert.equal(await compare.count(),1,'the long collision is not proposed');
    await p.locator('#qaFixList input').check();
    await click(p,'btnQaApplyFixes');
    await click(p,'btnQaBackToExport');
    assert.match(await exportSrt(), /00:00:02,000 --> 00:00:04,960/);
    await click(p,'btnQaFromExport');
    await click(p,'btnQaUndoFix');
    await click(p,'btnQaBackToExport');
    assert.equal(await exportSrt(),baseline);
    await click(p,'btnQaFromExport');
    await p.locator('#qaIssueFilter').selectOption('overlap');
    if (!await reportRows.first().evaluate((el) => el.open)) await reportRows.first().locator('summary').click();
    await reportRows.first().getByRole('button',{name:'פתח זמנים של #1',exact:true}).click();
    assert.equal(await p.locator('#drawerCueList [data-time-end]').first().evaluate((el) => document.activeElement === el),true);
    assert.equal(await p.locator('#drawerCueList [data-time-end]').first().inputValue(),'00:00:05,090');
    await p.locator('#drawerCueList [data-time-end]').first().fill('00:00:04,900');
    await press(p,'Tab');
    await click(p,'btnOpenQaModal');
    assert.equal(await p.locator('#btnQaFixOverlaps').isDisabled(),true);
    console.log('PASS QA metrics and details, filter/continuous scrolling, timing and text before/after, cancel, selection across the scrolling list, exact SRT apply/undo, manual timing link');
  } finally { await c.close(); }
  const mobile = await browser.newContext({ ...flags, viewport: {width:390,height:844}, hasTouch: true, isMobile: true });
  try {
    const page = await mobile.newPage();
    watch(page);
    await page.goto(origin);
    await load(page);
    await click(page,'btnOpenQaModal');
    await click(page,'btnQaWrapLines');
    assert.equal(await page.locator('#qaModal .modal-body').evaluate((el) => el.scrollWidth <= el.clientWidth + 1),true);
    await page.locator('#qaFixList input').check();
    await shots(page,'qa-mobile-preview');
  } finally { await mobile.close(); }
}

async function qaCueEditor() {
  const [c,p] = await openContext();
  try {
    await p.locator('#fileInputVideo').setInputFiles(path.join(fixtures, 'test-wide.webm'));
    await check(p, () => document.querySelector('video').readyState >= 2);
    const long = 'באקדמיית טנבי יש קבוצת תלמידים שמייצגת את כל הכיתה שלנו.';
    await p.locator('#expAssTypography').evaluate((n) => { n.value = 'source'; n.dispatchEvent(new Event('change')); });
    const stamp = (s) => `${Math.floor(s/3600).toString().padStart(2,'0')}:${Math.floor(s/60%60).toString().padStart(2,'0')}:${Math.floor(s%60).toString().padStart(2,'0')},${Math.round((s%1)*1000).toString().padStart(3,'0')}`;
    const cases = [
      [1,3.09,'אני כבר חוזר.'], [3,3.67,'אוי!'], [5,11,long], [12,12.2,'הכתובית הזאת מופיעה מהר מדי!'],
      [14,15.8,'שלום , מה נשמע ?'],
      ...Array.from({length:140},(_,i) => [30+i*3,32+i*3,`שלום , מה נשמע ? ${'אבגדהוזחט'[i%9]}`]),
    ];
    const buffer = Buffer.from(cases.map(([start,end,text],i)=>`${i+1}\n${stamp(start)} --> ${stamp(end)}\n${text}`).join('\n\n'));
    await p.locator('#fileInputSubs').setInputFiles({name:'qa-continuous.srt',mimeType:'application/x-subrip',buffer});
    await check(p, () => document.querySelector('#cueCountBadge').textContent === '145');
    const seek = async (t) => {
      await p.locator('video').evaluate((v,t) => {v.pause();v.currentTime=t;},t);
      await check(p, () => document.querySelector('#activeSubDisplay [data-visible-cue]') && !document.querySelector('video').seeking);
    };
    const cueText = p.locator('#oveTextInput');
    const openActual = async (t,text) => {
      await seek(t);
      await p.locator('#activeSubDisplay [data-visible-cue]').filter({hasText:text}).click();
      assert.equal(await cueText.inputValue(),text);
      if (!(await p.locator('#oveQa').evaluate((n) => n.open))) await click(p,'oveQaSummary');
    };
    const choose = (kind) => p.locator(`[data-ove-qa-kind="${kind}"]`).click();
    const before = p.locator('#oveQaPreview .qa-compare > div').first();
    const after = p.locator('#oveQaPreview .qa-compare > div').last();
    await openActual(14.15,'שלום , מה נשמע ?');
    assert.match(await p.locator('#oveQaFindings').innerText(), /פיסוק/);
    await choose('punctuation');
    assert.match(await before.innerText(), /שלום , מה נשמע \?/);
    assert.match(await after.innerText(), /שלום, מה נשמע\?/);
    assert.equal(await cueText.inputValue(),'שלום , מה נשמע ?','preview does not change cue');
    await p.locator('#toastContainer .toast').first().waitFor({state:'hidden',timeout:5500});
    await shots(p,'qa-clicked-caption-preview');
    await click(p,'btnOveQaCancel');
    assert.equal(await cueText.inputValue(),'שלום , מה נשמע ?');
    await choose('punctuation');
    await click(p,'btnOveQaApply');
    assert.equal(await cueText.inputValue(),'שלום, מה נשמע?');
    await click(p,'btnOveQaUndo');
    assert.equal(await cueText.inputValue(),'שלום , מה נשמע ?');
    await click(p,'btnOveCancel');
    await openActual(5.2,long);
    assert.match(await p.locator('#oveQaWidth').innerText(), /אחרי.*\d+ \+ \d+/);
    await click(p,'btnOveQaApplyWidth');
    assert.equal((await cueText.inputValue()).split('\n').length,2);
    await click(p,'btnOveQaUndo');
    assert.equal(await cueText.inputValue(),long);
    await click(p,'btnOveCancel');
    await openActual(3.1,'אוי!');
    assert.match(await p.locator('#oveQaFindings').innerText(), /חפיפת זמן.*#1/);
    assert.equal(await p.locator('[data-ove-qa-kind="overlap"]').count(),0,'never overwrite a different cue from this draft');
    await p.locator('[data-ove-qa-related]').click();
    assert.equal(await cueText.inputValue(),'אני כבר חוזר.');
    await choose('overlap');
    assert.match(await before.innerText(), /03,090/);
    assert.match(await after.innerText(), /02,960/);
    await click(p,'btnOveQaApply');
    assert.match(await p.locator('#oveTimeRange').innerText(), /02,960/);
    await click(p,'btnOveQaUndo');
    assert.match(await p.locator('#oveTimeRange').innerText(), /03,090/);
    await click(p,'btnOveCancel');
    await openActual(12.1,'הכתובית הזאת מופיעה מהר מדי!');
    assert.match(await p.locator('#oveQaFindings').innerText(), /קריאה מהירה.*יעד/);
    await p.locator('#oveQaTimes summary').click();
    await p.locator('#oveQaEnd').fill('11');
    await click(p,'btnOveQaTimes');
    assert.match(await p.locator('#oveQaNotice').innerText(), /זמן הסיום צריך/);
    await p.locator('#oveQaEnd').fill('00:00:13,750');
    await click(p,'btnOveQaTimes');
    assert.match(await p.locator('#oveTimeRange').innerText(), /13,750/);
    await click(p,'btnOveQaUndo');
    assert.match(await p.locator('#oveTimeRange').innerText(), /12,200/);
    await click(p,'btnOveCancel');

    const rowAt = (t) => p.locator(`.qa-row[data-qa-start="${t}"]`);
    const reportAt = async (t) => {
      const row = rowAt(t);
      await row.locator('summary').click();
      await row.evaluate((el) => {const body = el.closest('.modal-body'); body.scrollTop += el.getBoundingClientRect().top - body.getBoundingClientRect().top - 12;});
      return row;
    };
    const staysNear = async (t) => {
      assert.equal(await p.locator('#qaIssueFilter').inputValue(),'punctuation');
      const visible = await rowAt(t).evaluate((el) => { const a=el.getBoundingClientRect(), b=el.closest('.modal-body').getBoundingClientRect(); return a.bottom>b.top && a.top<b.bottom; });
      assert.equal(visible,true, `still viewing cues near ${t}`);
      assert((await p.locator('#qaModal .modal-body').evaluate((el) => el.scrollTop)) > 2000);
    };
    await click(p,'btnOpenQaModal');
    await p.locator('#qaIssueFilter').selectOption('punctuation');
    assert.equal(await p.locator('#qaIssueList .qa-row').count(),141);
    const earlyRow = await reportAt(14);
    await earlyRow.locator('[data-qa-apply-kind="punctuation"]').click();
    assert.equal(await rowAt(14).evaluate((el) => el.classList.contains('qa-row-fixed')),true,'fixed row is marked green');
    await rowAt(14).evaluate((el) => { el.open = true; });
    assert.match(await rowAt(14).innerText(), /תוקן בדוח הזה: פיסוק ורווחים/);
    await shots(p,'qa-fixed-row');
    await rowAt(14).evaluate((el) => el.querySelector('[data-qa-fixed-jump]').click());
    await check(p, () => document.querySelector('#qaModal').classList.contains('hidden'));
    await check(p, () => !document.querySelector('video').seeking && Math.abs(document.querySelector('video').currentTime - 14.02) < 0.6);
    await check(p, () => /שלום, מה נשמע\?/.test(document.querySelector('#activeSubDisplay')?.innerText || ''));
    await shots(p,'qa-fixed-row-player');
    await click(p,'btnOpenQaModal');
    assert.equal(await rowAt(14).evaluate((el) => el.classList.contains('qa-row-fixed')),true,'fixed row survives reopening the report');
    await click(p,'btnQaUndoFix');
    assert.equal(await rowAt(14).evaluate((el) => el.classList.contains('qa-row-fixed')),false,'undo returns the row to a regular issue');
    const batchRow = await reportAt(270);
    await batchRow.locator('[data-qa-apply-kind="punctuation"]').click();
    assert.equal(await rowAt(270).count(),1,'fixed row stays in the report');
    assert.equal(await rowAt(270).evaluate((el) => el.classList.contains('qa-row-fixed')),true,'fixed row is marked green in place');
    await staysNear(273);
    await click(p,'btnQaUndoFix');
    assert.equal(await rowAt(270).count(),1);
    assert.equal(await rowAt(270).evaluate((el) => el.classList.contains('qa-row-fixed')),false,'undo returns the row to a regular issue');
    await staysNear(273);
    const editorRow = await reportAt(330);
    await editorRow.locator('[data-qa-jump]').click();
    await choose('punctuation');
    await click(p,'btnOveQaApply');
    await click(p,'btnOveQaUndo');
    assert.match(await cueText.inputValue(), /שלום ,/);
    await choose('punctuation');
    await click(p,'btnOveQaApply');
    await click(p,'btnOveQaReturn');
    assert.equal(await rowAt(330).count(),1);
    assert.match(await rowAt(330).getAttribute('class'), /qa-row-fixed/);
    await staysNear(333);
    await shots(p,'qa-position-after-editor');
    await click(p,'btnQaUndoFix');
    assert.equal(await rowAt(330).count(),1);
    await staysNear(333);
    await shots(p,'qa-position-after-undo');
    await p.locator('#qaModal .modal-header [data-close-modal]').click();
    await openActual(14.15,'שלום , מה נשמע ?');
    await choose('punctuation');
    await click(p,'btnOveQaApply');
    await click(p,'btnOveSaveResume');
    await p.locator('video').evaluate((v) => v.pause());
    await click(p,'btnOpenQaModal');
    assert.equal(await rowAt(14).count(),1);
    assert.match(await rowAt(14).getAttribute('class'), /qa-row-fixed/);
    await staysNear(333);
    await click(p,'btnQaUndoFix');
    assert.equal(await rowAt(14).count(),1);
    await staysNear(333);
    console.log('PASS actual caption click, editor preview/cancel/apply/undo for punctuation, wrap and overlap, exact manual times, long-list filter/scroll through report and editor apply/undo');
  } finally { await c.close(); }
}

async function qaImmediateFixes() {
  const [c,p] = await openContext(true);
  await p.setViewportSize({ width: 1280, height: 970 });
  const template = (await fs.readFile(path.join(fixtures,'hits.ass'),'utf8')).split('[Events]')[0];
  const lyric = 'אני יכולה להגיע אפילו לקצהו של עולם לא מוכר.';
  const lines = [
    'Dialogue: 0,0:00:01.00,0:00:03.40,Default,TopRomaji,0,0,0,,{\\an8\\k50}kimi no kokoro',
    'Dialogue: 0,0:00:01.00,0:00:03.40,Default,HebLyric,0,0,0,,{\\k50}I could even go',
    'Dialogue: 0,0:00:04.00,0:00:06.00,Default,,0,0,0,,',
    'Dialogue: 0,0:00:06.00,0:00:08.00,Default,,0,0,0,,{\\k50}',
    'Dialogue: 0,0:00:09.00,0:00:11.00,Default,,0,0,0,,Stay with me.',
    'Dialogue: 0,0:00:12.00,0:00:12.30,Default,,0,0,0,,כתובית מהירה מאוד לבדיקה',
    'Dialogue: 0,0:00:15.00,0:00:17.00,Default,,0,0,0,,שורה רגילה לבדיקה.'];
  const buffer = Buffer.from(`${template}\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n${lines.join('\n')}`);
  const exportFile = async (btn) => {
    const pending = p.waitForEvent('download');
    await click(p, btn);
    return fs.readFile(await (await pending).path(), 'utf8');
  };
  const seek = async (t) => {
    await p.locator('video').evaluate((v,t) => { v.pause(); v.currentTime = t; }, t);
    await check(p, () => !document.querySelector('video').seeking);
  };
  const paint = (query) => p.waitForFunction(({ rgb, side }) => {
    const canvas = document.querySelector('.JASSUB:not(.ass-hidden) canvas');
    if (!canvas || canvas.width < 200) return false;
    const data = canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
    let count = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i+3] < 170 || rgb.some((v, k) => Math.abs(v - data[i+k]) > 12)) continue;
      const y = Math.floor(i / (4 * canvas.width));
      if (side === 'bottom' && y < canvas.height / 2 || side === 'top' && y >= canvas.height / 2) continue;
      count++;
    }
    return side === 'top' ? count === 0 : count > 30;
  }, query, { timeout: 7500 });
  try {
    await p.locator('#fileInputVideo').setInputFiles(path.join(fixtures, 'test-wide.webm'));
    await check(p, () => document.querySelector('video').readyState >= 2);
    await p.locator('#fileInputSubs').setInputFiles({ name: 'qa-now.ass', mimeType: 'text/plain', buffer });
    await check(p, () => document.querySelector('#cueCountBadge').textContent === '7');
    // Translate the lower lyric line and clear the translated text of one dialogue line (via the drawer).
    await click(p,'btnToggleDrawer');
    const editCue = async (name, value) => {
      await p.locator('#drawerSearchInput').fill(name);
      await p.locator('#drawerCueList .cue-card').filter({hasText: name}).first().locator('[data-open-ove]').click();
      await p.locator('#oveTextInput').fill(value);
      await click(p,'btnOveSaveResume');
      await p.locator('video').evaluate((v) => v.pause());
      await p.locator('#drawerSearchInput').fill('');
    };
    await editCue('I could even go', lyric);
    await editCue('Stay with me', '');
    await click(p,'btnOpenExportModal');
    const baseline = await exportFile('btnExportSrt');
    await p.locator('#exportModal [data-close-modal="exportModal"]').first().click();
    await click(p,'btnOpenQaModal');
    // Empty rows: only the truly inert one is deletable; tagged and source rows are not.
    await p.locator('#qaIssueFilter').selectOption('empty');
    const emptyRows = p.locator('#qaIssueList .qa-row');
    assert.equal(await emptyRows.count(), 3);
    const inert = p.locator('.qa-row[data-qa-start="4"]').first();
    await inert.locator('summary').click();
    assert.equal(await inert.locator('[data-qa-apply-kind="empty"]').count(), 1, 'inert empty row has a delete fix');
    const tagged = p.locator('.qa-row[data-qa-start="6"]').first();
    await tagged.locator('summary').click();
    assert.equal(await tagged.locator('[data-qa-apply-kind="empty"]').count(), 0, 'tag-only event is never disposable');
    assert.match(await tagged.innerText(), /תגי עיצוב או אפקט/);
    const sourced = p.locator('.qa-row[data-qa-start="9"]').first();
    await sourced.locator('summary').click();
    assert.equal(await sourced.locator('[data-qa-apply-kind="empty"]').count(), 0, 'a row with source text is never deleted');
    assert.equal(await sourced.locator('[data-qa-ai]').count(), 1, 'one-click AI translation is offered');
    assert.match(await sourced.innerText(), /טקסט מקור/);
    await shots(p,'qanow-empty-rows');
    // Immediate fixes: wrap the translated lyric, extend the fast cue, delete the inert row.
    await p.locator('#qaIssueFilter').selectOption('all');
    const lyricRow = p.locator('#qaIssueList .qa-row', { hasText: 'אני יכולה' }).first();
    if (!await lyricRow.evaluate((el) => el.open)) await lyricRow.locator('summary').click();
    assert.match(await lyricRow.innerText(), /תיקון מומלץ: שבירת שורה/);
    await lyricRow.locator('[data-qa-apply-kind="width"]').click();
    assert.match(await lyricRow.locator('.badge-ok').innerText(), /תוקן/);
    const fastRow = p.locator('#qaIssueList .qa-row', { hasText: 'כתובית מהירה' }).first();
    if (!await fastRow.evaluate((el) => el.open)) await fastRow.locator('summary').click();
    assert.match(await fastRow.innerText(), /תיקון מומלץ: הארכת זמן תצוגה/);
    assert.match(await fastRow.innerText(), /12,300/);
    assert.match(await fastRow.innerText(), /13,420/);
    await shots(p,'qanow-speed-fix');
    await fastRow.locator('[data-qa-apply-kind="speed"]').click();
    await inert.locator('[data-qa-apply-kind="empty"]').click();
    await check(p, () => document.querySelector('#cueCountBadge').textContent === '6');
    await p.locator('#qaModal [data-close-modal="qaModal"]').first().click();
    await click(p,'btnOpenExportModal');
    const fixed = await exportFile('btnExportSrt');
    await p.locator('#exportModal [data-close-modal="exportModal"]').first().click();
    assert.match(fixed, /00:00:12,000 --> 00:00:13,420/);
    const wrapped = fixed.split(/\r?\n\r?\n/).find((block) => block.includes('אני יכולה'));
    assert.equal(wrapped.split(/\r?\n/).length - 2, 2, 'lyric wraps to two lines in the export');
    assert(!/00:00:04,000 --> 00:00:06,000/.test(fixed), 'inert empty row deleted');
    // Undo of every fix restores the baseline exactly: the report's undo button
    // covers the latest fix, and the global undo covers the earlier ones.
    await click(p,'btnOpenQaModal');
    await click(p,'btnQaUndoFix');
    await check(p, () => document.querySelector('#cueCountBadge').textContent === '7');
    await p.locator('#qaModal [data-close-modal="qaModal"]').first().click();
    await click(p,'btnUndo');
    await click(p,'btnUndo');
    await click(p,'btnOpenExportModal');
    assert.equal(await exportFile('btnExportSrt'), baseline, 'undo restores the exact baseline');
    // Both lyric lanes keep their ASS style; global palette still affects normal dialogue.
    await p.locator('#expAssTypography').evaluate((n) => { n.value = 'custom'; n.dispatchEvent(new Event('change')); });
    const ass = await exportFile('btnExportAss');
    await p.locator('#exportModal [data-close-modal="exportModal"]').first().click();
    assert(ass.includes('Dialogue: 0,0:00:01.00,0:00:03.40,Default,TopRomaji,0,0,0,,{\\an8\\k50}kimi no kokoro'), 'upper karaoke line is byte-preserved');
    assert.match(ass, /Default,HebLyric,0,0,0,,[^\r\n]*אני יכולה/, 'lower lyric retains the source palette');
    await p.locator('#globalTextColor').fill('#33ff66');
    await check(p, () => document.querySelector('#quickAssTypography').value === 'custom');
    await seek(2);
    await paint({ rgb: [0xff, 0xff, 0xff], side: 'bottom' });
    await paint({ rgb: [0x33, 0xff, 0x66], side: 'top' });
    await shots(p,'qanow-lower-source-palette');
    console.log('PASS immediate per-row QA fixes (wrap/extension/delete), manual reasons and AI route for non-deletable rows, exact undo, lower lyric source palette with byte-preserved upper karaoke');
  } finally { await c.close(); }
}
async function qaAll() {
  const [c,p] = await openContext();
  try {
    await p.locator('#fileInputVideo').setInputFiles(path.join(fixtures, 'test-wide.webm'));
    await check(p, () => document.querySelector('video').readyState >= 2);
    const long = 'באקדמיית טנבי יש קבוצת תלמידים שמייצגת את כל הכיתה שלנו.';
    const combined = 'באקדמיית טנבי יש קבוצת תלמידים , שמייצגת את כל הכיתה שלנו .';
    await p.locator('#expAssTypography').evaluate((n) => { n.value = 'source'; n.dispatchEvent(new Event('change')); });
    const stamp = (s) => `${Math.floor(s/3600).toString().padStart(2,'0')}:${Math.floor(s/60%60).toString().padStart(2,'0')}:${Math.floor(s%60).toString().padStart(2,'0')},${Math.round((s%1)*1000).toString().padStart(3,'0')}`;
    const cases = [[1,3.09,'אני כבר חוזר , ברור .'],[3,3.67,'אוי!'],[5,11,long],[12,13.5,'היי , מה קורה ?'],[14,15.8,'שלום , מה נשמע ?'],[17,21,combined],[22,23.5,'טוב , תודה .']];
    const buffer = Buffer.from(cases.map(([s,e,t],i)=>`${i+1}\n${stamp(s)} --> ${stamp(e)}\n${t}`).join('\n\n'));
    await p.locator('#fileInputSubs').setInputFiles({name:'qa-all.srt',mimeType:'application/x-subrip',buffer});
    await check(p, () => document.querySelector('#cueCountBadge').textContent === '7');
    const seek = async (t) => {
      await p.locator('video').evaluate((v,t) => {v.pause();v.currentTime=t;},t);
      await check(p, () => document.querySelector('#activeSubDisplay [data-visible-cue]') && !document.querySelector('video').seeking);
    };
    const cueText = p.locator('#oveTextInput');
    const openAt = async (t, text) => {
      await seek(t);
      await p.locator('#activeSubDisplay [data-visible-cue]').filter({hasText:text}).click();
      assert.equal(await cueText.inputValue(), text);
      if (!(await p.locator('#oveQa').evaluate((n) => n.open))) await click(p,'oveQaSummary');
    };
    await click(p,'btnOpenQaModal');
    assert.match(await p.locator('#btnQaFixAll').innerText(), /כל התיקונים הבטוחים · 7/);
    await click(p,'btnQaFixAll');
    assert.equal(await p.locator('#qaFixList [data-qa-choice]').count(), 7);
    assert.equal(await p.locator('#qaFixList [data-qa-choice]:checked').count(), 7, 'all selected by default');
    assert.match(await p.locator('#btnQaApplyFixes').innerText(), /החל את כל 7 התיקונים/);
    const rows = await p.locator('#qaFixList .qa-fix-row').allInnerTexts();
    assert(rows.some((t) => /פיסוק ורווחים · שבירת שורה/.test(t) && /שתי שורות/.test(t)), 'punctuation and wrap combined in one entry');
    assert(rows.some((t) => /קיצור הסיום/.test(t) && /03,090/.test(t) && /02,960/.test(t)), 'overlap trim shown with before/after times');
    assert(rows.some((t) => /הארכה למשך מינימלי/.test(t) && /03,670/.test(t) && /03,700/.test(t)), 'minimum-duration extension shown with before/after times');
    await shots(p,'qa-all-preview');
    await click(p,'btnQaToggleAll');
    assert.equal(await p.locator('#btnQaApplyFixes').isDisabled(), true);
    await click(p,'btnQaToggleAll');
    await p.locator('#qaFixList [data-qa-choice="5"]').uncheck();
    assert.match(await p.locator('#btnQaApplyFixes').innerText(), /החל 6 תיקונים נבחרים/);
    await p.locator('#qaFixList [data-qa-choice="5"]').check();
    await click(p,'btnQaApplyFixes');
    assert.match(await p.locator('#qaNotice').innerText(), /הוחלו תיקונים ב-7 כתוביות/);
    assert.match(await p.locator('#btnQaFixAll').innerText(), /· 0/, 'nothing left to fix');
    assert.equal(await p.locator('#qaIssueList .qa-row-fixed').count(), 7, 'every fixed cue keeps a green row; the still-flagged one stays an issue');
    assert.match(await p.locator('#qaIssueList .qa-row-fixed').first().innerText(), /תוקן/);
    await shots(p,'qa-all-applied');
    await shots(p,'qa-all-fixed-rows');
    await click(p,'btnQaUndoFix');
    assert.match(await p.locator('#btnQaFixAll').innerText(), /· 7/, 'one global undo returns every change');
    assert.equal(await p.locator('#qaIssueList .qa-row-fixed').count(), 0, 'undo returns every row to a regular issue');
    await click(p,'btnQaFixAll');
    await click(p,'btnQaApplyFixes');
    await p.locator('#qaModal .modal-header [data-close-modal]').click();
    await seek(12.5);
    assert.match(await p.locator('#activeSubDisplay').innerText(), /היי, מה קורה\?/);
    // per-cue restore: only the clicked cue changes
    await openAt(12.5, 'היי, מה קורה?');
    assert.equal(await p.locator('#btnOveQaRestore').isVisible(), true);
    await shots(p,'qa-restore-button');
    await click(p,'btnOveQaRestore');
    assert.equal(await cueText.inputValue(), 'היי , מה קורה ?');
    await click(p,'btnOveSaveResume');
    await p.locator('video').evaluate((v) => v.pause());
    await seek(14.5);
    assert.match(await p.locator('#activeSubDisplay').innerText(), /שלום, מה נשמע\?/, 'neighbouring cue stays fixed');
    await seek(12.5);
    assert.match(await p.locator('#activeSubDisplay').innerText(), /היי , מה קורה \?/);
    await p.locator('#activeSubDisplay [data-visible-cue]').click();
    assert.equal(await p.locator('#btnOveQaRestore').isVisible(), false, 'restored cue has no stale restore button');
    await click(p,'btnOveCancel');
    // combined punctuation + wrap restores to the original single line
    await seek(18);
    await p.locator('#activeSubDisplay [data-visible-cue]').first().click();
    assert.equal(await cueText.inputValue(), 'באקדמיית טנבי יש קבוצת תלמידים,\nשמייצגת את כל הכיתה שלנו.');
    if (!(await p.locator('#oveQa').evaluate((n) => n.open))) await click(p,'oveQaSummary');
    await click(p,'btnOveQaRestore');
    assert.equal(await cueText.inputValue(), combined);
    await click(p,'btnOveSaveResume');
    await p.locator('video').evaluate((v) => v.pause());
    // conflict: text edited after QA, time still restorable
    await seek(1.5);
    await p.locator('#activeSubDisplay [data-visible-cue]').click();
    if (!(await p.locator('#oveQa').evaluate((n) => n.open))) await click(p,'oveQaSummary');
    await cueText.fill('אני כבר חוזר, ברור. ועוד');
    await p.waitForTimeout(450);
    assert.match(await p.locator('#oveQaRestoreNote').innerText(), /הטקסט נערך אחרי תיקון ה-QA, ולכן לא יוחזר/);
    assert.match(await p.locator('#btnOveQaRestore').innerText(), /זמן הסיום/);
    assert.doesNotMatch(await p.locator('#btnOveQaRestore').innerText(), /הטקסט/);
    await shots(p,'qa-restore-conflict');
    await click(p,'btnOveQaRestore');
    assert.match(await p.locator('#oveTimeRange').innerText(), /03,090/);
    assert.equal(await cueText.inputValue(), 'אני כבר חוזר, ברור. ועוד', 'manual edit is never overwritten');
    await click(p,'btnOveSaveResume');
    console.log('PASS apply-all combined preview, selection, single apply/undo, per-cue restore of only the clicked cue, wrap+punctuation restore, conflict with later manual edit');
  } finally { await c.close(); }
}

async function fullBackup() {
  const dl = path.join(out, 'downloads'); await fs.mkdir(dl, { recursive: true });
  const keys = { modelscope: ['ms-dummy-key-one', 'ms-dummy-key-two'], pollinations: ['sk_DummyPollinations_1', 'sk_DummyPollinations_2'], openrouter: ['sk-or-v1-DummyOpenRouterKeyA', 'sk-or-v1-DummyOpenRouterKeyB', 'sk-or-v1-DummyOpenRouterKeyC'] };
  const allKeys = Object.values(keys).flat();
  const [a, pa] = await openContext();
  const files = {};
  try {
    await pa.evaluate(([key, keys]) => {
      localStorage.setItem(key, JSON.stringify({ provider: 'openrouter', openrouterModel: 'z-ai/glm-5.3:free', rankedMode: false, autoFallback: false, crossCloudV182: true,
        modelscopeKey: keys.modelscope[1], modelscopeKeys: keys.modelscope, pollinationsKeys: keys.pollinations, openrouterKeys: keys.openrouter }));
      localStorage.setItem('meir_substudio_gemini_key_local_v1', JSON.stringify({key:'AQ.fixture_backup_exclusion.a87',confirmedFree:true}));
      localStorage.setItem('meir_substudio_ass_typography_v184', 'april');
      localStorage.setItem('meir_substudio_ass_legacy_visual_rtl_v184', 'true');
      localStorage.setItem('meir_substudio_player_audio_v1', JSON.stringify({ volume: 0.3, muted: true, restoreVolume: 0.6 }));
    }, [settingsKey, keys]);
    await pa.reload();
    await pa.waitForFunction(() => document.querySelector('#btnFullscreen').onclick);
    await pa.locator('#fileInputVideo').setInputFiles(path.join(fixtures, 'test-wide.webm'));
    await check(pa, () => document.querySelector('video').readyState >= 2);
    const srt = '1\n00:00:02,000 --> 00:00:05,000\nשלום, עולם\n\n2\n00:00:07,000 --> 00:00:10,000\nעריכה שלי: אבג\n';
    await pa.locator('#fileInputSubs').setInputFiles({ name: 'backup.srt', mimeType: 'application/x-subrip', buffer: Buffer.from(srt) });
    await check(pa, () => document.querySelector('#cueCountBadge').textContent === '2');
    await pa.locator('#fileAssPreviewFonts').setInputFiles(path.join(fixtures, 'font-standin-regular.ttf'));
    await pa.waitForTimeout(500);
    await pa.evaluate(async () => {
      const set = (id, v) => { const n = document.getElementById(id); n.value = v; n.dispatchEvent(new Event('input', { bubbles: true })); n.dispatchEvent(new Event('change', { bubbles: true })); };
      set('aiContextTitle', 'סדרת בדיקה'); set('aiGlossaryInput', 'Takeru = טאקרו'); set('globalFontSize', '41'); set('expAssTypography', 'april');
      const db = await import('/storage-db.js');
      await db.saveProjectArchive({ id: 'proj_test1', name: 'ארכיון בדיקה', cueCount: 1, snapshot: { subFileName: 'old.srt', globalStyle: {}, cues: [{ id: 'old1', start: 1, end: 2, original: 'Old', text: 'ישן', style: {} }] } });
    });
    await click(pa, 'btnOpenSettings');
    await pa.locator('#fullBackupKeys').check();
    await pa.locator('#fullBackupPass').fill('hunter2-correct');
    await pa.locator('#fullBackupPass2').fill('different-pass');
    await click(pa, 'btnExportFullBackup');
    assert.match(await pa.locator('#fullBackupStatus').innerText(), /אינן זהות/);
    await pa.locator('#fullBackupPass').fill('short');
    await pa.locator('#fullBackupPass2').fill('short');
    await click(pa, 'btnExportFullBackup');
    assert.match(await pa.locator('#fullBackupStatus').innerText(), /8 תווים/);
    await pa.locator('#fullBackupPass').fill('hunter2-correct');
    await pa.locator('#fullBackupPass2').fill('hunter2-correct');
    const grab = async (name) => {
      const [d] = await Promise.all([pa.waitForEvent('download'), click(pa, 'btnExportFullBackup')]);
      files[name] = path.join(dl, name); await d.saveAs(files[name]);
    };
    await grab('with-keys.json');
    assert.match(await pa.locator('#fullBackupStatus').innerText(), /מוצפנים בסיסמה/);
    await shots(pa, 'full-backup-settings');
    await pa.locator('#fullBackupKeys').uncheck();
    await grab('no-keys.json');
    for (const name of ['with-keys.json', 'no-keys.json']) {
      const text = await fs.readFile(files[name], 'utf8');
      for (const k of allKeys) assert(!text.includes(k), `${name} has no plaintext key`);
      assert(!/hunter2|fixture_backup_exclusion|gemini_key_local/.test(text), 'password and local key record names are not stored in plaintext');
      assert(!/"(?:modelscope|pollinations|openrouter)Keys?"/.test(text), 'no key fields at all');
    }
    const enc = JSON.parse(await fs.readFile(files['with-keys.json'], 'utf8'));
    assert.equal(enc.keys.kdf, 'PBKDF2-SHA256'); assert.equal(enc.keys.cipher, 'AES-256-GCM');
    const encryptedProviders = await pa.evaluate(async (keys)=>Object.keys(await (await import('/site-backup.js')).openKeys(keys,'hunter2-correct')).sort(),enc.keys);
    assert.deepEqual(encryptedProviders, ['gemini','modelscope','openrouter','pollinations'],'full backup seals every provider key incl. Gemini/Groq');
    assert.equal(JSON.parse(await fs.readFile(files['no-keys.json'], 'utf8')).keys, null);
  } finally { await a.close(); }

  const state = (p) => p.evaluate(async ([settingsKey]) => {
    const db = await import('/storage-db.js');
    const raw = JSON.parse(localStorage.getItem(settingsKey) || '{}');
    return { cues: document.querySelector('#cueCountBadge').textContent, raw, typography: localStorage.getItem('meir_substudio_ass_typography_v184'),
      legacy: localStorage.getItem('meir_substudio_ass_legacy_visual_rtl_v184'), player: localStorage.getItem('meir_substudio_player_audio_v1'),
      archives: (await db.listProjectArchives()).map((r) => r.id), fonts: (await db.loadPreviewFonts())?.length || 0,
      title: document.getElementById('aiContextTitle').value, glossary: document.getElementById('aiGlossaryInput').value, fontSize: document.getElementById('globalFontSize').value,
      ui: { provider: document.getElementById('aiProviderQuick').value, ranked: document.getElementById('aiUseRanked').checked } };
  }, [settingsKey]);
  const restore = async (file, pass, { expect }) => {
    const [c, p] = await openContext();
    try {
      await click(p, 'btnOpenSettings');
      await p.locator('#fullRestorePass').fill(pass);
      p.once('dialog', (d) => d.accept());
      await p.locator('#fileInputFullBackup').setInputFiles(file);
      if (expect === 'reload') {
        await p.waitForEvent('load', { timeout: 8000 });
        await p.waitForFunction(() => document.querySelector('#btnFullscreen').onclick);
        await p.waitForTimeout(600);
      } else await p.waitForTimeout(1500);
      return [c, p];
    } catch (e) { await c.close(); throw e; }
  };
  // wrong password: error, and nothing changed in a clean browser
  let [c1, p1] = await restore(files['with-keys.json'], 'wrong-password-1', { expect: 'error' });
  assert.match(await p1.locator('#fullBackupStatus').innerText(), /הסיסמה שגויה/);
  await shots(p1, 'full-backup-wrong-password');
  let s = await state(p1);
  assert.equal(s.cues, '0'); assert.equal(s.raw.modelscopeKeys?.length || 0, 0); assert.deepEqual(s.archives, []); assert.equal(s.fonts, 0);
  await c1.close();
  // correct password: everything restored after reload, every key per provider
  [c1, p1] = await restore(files['with-keys.json'], 'hunter2-correct', { expect: 'reload' });
  s = await state(p1);
  assert.equal(s.cues, '2'); assert.deepEqual(s.raw.modelscopeKeys, [keys.modelscope[1], keys.modelscope[0]], 'active key stays first'); assert.deepEqual(s.raw.pollinationsKeys, keys.pollinations); assert.deepEqual(s.raw.openrouterKeys, keys.openrouter);
  assert.equal(s.raw.provider, 'openrouter'); assert.equal(s.raw.openrouterModel, 'z-ai/glm-5.3:free'); assert.equal(s.raw.rankedMode, false); assert.equal(s.raw.autoFallback, false); assert.equal(s.raw.crossCloudV182, true);
  assert.equal(s.typography, 'april'); assert.equal(s.legacy, 'true'); assert.deepEqual(JSON.parse(s.player), { volume: 0.3, muted: true, restoreVolume: 0.6 });
  assert.deepEqual(s.archives, ['proj_test1']); assert.equal(s.fonts, 1);
  assert.equal(s.title, 'סדרת בדיקה'); assert.equal(s.glossary, 'Takeru = טאקרו'); assert.equal(s.fontSize, '41');
  assert.equal(s.ui.provider, 'openrouter'); assert.equal(s.ui.ranked, false);
  assert.match(await p1.locator('#cueCountBadge').innerText(), /2/);
  await shots(p1, 'full-backup-restored');
  await c1.close();
  // correct password but no keys typed: everything except keys
  [c1, p1] = await restore(files['with-keys.json'], '', { expect: 'reload' });
  s = await state(p1);
  assert.equal(s.cues, '2'); assert.equal(s.raw.modelscopeKeys?.length || 0, 0); assert.equal(s.raw.openrouterKeys?.length || 0, 0); assert.equal(s.raw.provider, 'openrouter');
  await c1.close();
  // key-free file
  [c1, p1] = await restore(files['no-keys.json'], '', { expect: 'reload' });
  s = await state(p1);
  assert.equal(s.cues, '2'); assert.equal(s.raw.pollinationsKeys?.length || 0, 0); assert.equal(s.typography, 'april'); assert.deepEqual(s.archives, ['proj_test1']);
  await c1.close();
  // corrupt/foreign files change nothing
  const bad = path.join(dl, 'bad.json'); await fs.writeFile(bad, JSON.stringify({ app: 'Meir SubStudio', kind: 'full-backup', backupVersion: 1, project: { app: 'Meir SubStudio', version: 4, cues: 'x' } }));
  [c1, p1] = await restore(bad, '', { expect: 'error' });
  assert.match(await p1.locator('#fullBackupStatus').innerText(), /גיבוי לא תקין/);
  assert.equal((await state(p1)).cues, '0');
  await c1.close();
  console.log('PASS full backup: encrypted and key-free downloads, no plaintext keys or password, wrong password changes nothing, clean-browser restore of project, archive, settings, fonts and every key per provider, no-password and key-free restore, corrupt file rejected');
}

async function qaImportedWidths() {
  const [c,p] = await openContext(true);
  const short = 'אני נשיאת המועדון, וליאורה גם חברה קבועה בו.';
  const italic = 'נעמי היא נשיאת המועדון, והיא חברה קבועה אצלנו.';
  const protectedLine = 'הקרנת הבכורה של הסרט תתקיים מחר אחרי הצהריים.';
  const fixture = await fs.readFile(path.join(fixtures, 'hits.ass'), 'utf8');
  const template = fixture.split('[Events]')[0];
  const input = template + template.match(/^Style: Default,.*$/m)[0].replace('Default', 'English Dialog Legacy') + `

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:01.00,0:00:04.20,English Dialog Legacy,,0,0,0,,${short}
Dialogue: 0,0:00:05.00,0:00:08.90,English Dialog Legacy,,0,0,0,,{\\i1}${italic}{\\i0}
Dialogue: 0,0:00:09.00,0:00:13.00,English Dialog Legacy,,0,0,0,,{\\pos(480,190)}${protectedLine}
`;
  const row = (n) => p.locator(`.qa-row[data-qa-start="${n}"]`);
  const closeQa = () => p.locator('#qaModal [data-close-modal]').first().click();
  const compare = (host, val) => host.locator('.qa-compare .qa-text').nth(val).textContent();
  try {
    await p.locator('#fileInputVideo').setInputFiles(path.join(fixtures, 'test-wide.webm'));
    await check(p, () => document.querySelector('video').readyState >= 2);
    await p.locator('#fileInputSubs').setInputFiles({name:'qa-dialogue.ass', mimeType:'text/plain', buffer:Buffer.from(input)});
    await check(p, () => +document.querySelector('#cueCountBadge').textContent === 3);
    await p.locator('#quickAssTypography').selectOption('source');
    await click(p, 'btnOpenQaModal');
    await p.locator('#qaIssueFilter').selectOption('width');
    await row(1).locator('summary').click();
    await row(5).locator('summary').click();
    await row(9).locator('summary').click();
    const split = await compare(row(1), 1), splitItalic = await compare(row(5), 1);
    assert.equal(await compare(row(1), 0), short);
    assert.equal(split.replace('\n',' '), short);
    assert.equal(splitItalic.replace('\n',' '), italic);
    assert.equal(await row(9).locator('[data-qa-apply-kind="width"]').count(), 0);
    assert.match(await row(9).locator('.qa-manual-reason').innerText(), /מיקום/);
    await row(1).scrollIntoViewIfNeeded();
    await p.locator('#toastContainer .toast').first().waitFor({state:'hidden', timeout:5500});
    await shots(p, 'qa-imported-report-before-after');
    await row(1).locator('[data-qa-apply-kind="width"]').click();
    assert.ok(await row(1).evaluate((n) => n.classList.contains('qa-row-fixed')));
    await click(p,'btnQaUndoFix');
    assert.equal(await compare(row(1), 0), short);
    await row(5).locator('[data-qa-jump]').click();
    const editor = p.locator('#oveTextInput');
    const inline = p.locator('#oveQaWidth');
    assert.equal(await editor.inputValue(), italic);
    assert.equal(await compare(inline, 1), splitItalic);
    assert.equal(await p.locator('#oveQa').evaluate((n) => n.open), true);
    await inline.scrollIntoViewIfNeeded();
    await shots(p, 'qa-imported-editor-before-after');
    const beforeTime = await p.locator('#oveTimeRange').textContent();
    await click(p,'btnOveQaApplyWidth');
    assert.equal(await editor.inputValue(), splitItalic);
    assert.equal(await p.locator('#oveTimeRange').textContent(), beforeTime);
    await click(p,'btnOveQaUndo');
    assert.equal(await editor.inputValue(), italic);
    await click(p,'btnOveQaApplyWidth');
    await click(p, 'btnOveQaReturn');
    assert.match(await p.locator('#qaResultsLimit').innerText(), /3/);
    assert.match(await row(5).getAttribute('class'), /qa-row-fixed/);
    await closeQa();
    await click(p, 'btnOpenExportModal');
    await p.locator('#expFixRtlMarks').uncheck();
    const pending = p.waitForEvent('download');
    await click(p,'btnExportAss');
    const exported = await fs.readFile(await (await pending).path(), 'utf8');
    const event = exported.split(/\r?\n/).find((v) => v.includes('0:00:05.00,0:00:08.90'));
    assert.ok(event.includes('English Dialog Legacy,,0,0,0,,{\\i1}'), event);
    assert.ok(event.includes('\\N'), event);
    assert.ok(event.endsWith('{\\i0}'), event);
    assert.ok(exported.includes(`{\\pos(480,190)}${protectedLine}`));
    console.log('PASS inline report/editor QA for ordinary legacy ASS dialogue with a leading italic tag; protected positioned line explains no suggestion; one-click apply, undo and ASS export preserve wording, style and timestamps');
  } finally { await c.close(); }
}

async function qaActionCoverage() {
  const [c,p] = await openContext(true);
  await p.setViewportSize({ width: 1280, height: 970 });
  const template = (await fs.readFile(path.join(fixtures,'hits.ass'),'utf8')).split('[Events]')[0];
  const long = 'המדריכה ביקשה שנלך יחד ונחזור לכאן בסוף ההופעה.';
  const mixed = 'הסצנה הארוכה עם soundtrack מחייבת בדיקה עכשיו.';
  const asTime = (s) => `0:${String(Math.floor(s / 60)).padStart(2,'0')}:${String(s % 60).padStart(2,'0')}.00`;
  const make = (s, e, text) => `Dialogue: 0,${asTime(s)},${asTime(e)},Default,,0,0,0,,${text}`;
  const lines = [make(1,2, '{\\pos(400,150)}' + long), make(8,9, mixed), make(13,16, 'This line is still in English.'), make(17,19, 'אחת\\Nשתיים\\Nשלוש'), ...Array.from({length:115},(_,i) => make(22+4*i,25+4*i,long))];
  const text = `${template}\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n${lines.join('\n')}`;
  const body = p.locator('#qaModal .modal-body');
  const row = (s) => p.locator(`.qa-row[data-qa-start="${s}"]`);
  try {
    await p.locator('#fileInputVideo').setInputFiles(path.join(fixtures,'test-wide.webm'));
    await check(p, () => document.querySelector('video').readyState >= 2);
    await p.locator('#fileInputSubs').setInputFiles({name:'qa-actions.ass', mimeType:'text/plain', buffer:Buffer.from(text)});
    await check(p, () => +document.querySelector('#cueCountBadge').textContent === 119);
    await click(p,'btnOpenQaModal');
    const filter = p.locator('#qaIssueFilter');
    await filter.selectOption('width');
    const anchor = row(374);
    await anchor.locator('summary').click();
    await anchor.locator('[data-qa-apply-kind="width"]').click();
    assert.match(await anchor.getAttribute('class'), /qa-row-fixed/);
    assert.equal(await anchor.locator('.badge-ok').innerText(),'תוקן');
    assert.ok(await body.evaluate((el) => el.scrollTop > 1500));
    assert.ok(await anchor.evaluate((el) => {const a = el.querySelector('summary').getBoundingClientRect(), b = el.closest('.modal-body').getBoundingClientRect(); return a.bottom > b.top && a.top < b.bottom;}));
    await shots(p,'qa-inline-scroll-fixed');
    await click(p,'btnQaUndoFix');
    assert.ok(await body.evaluate((el) => el.scrollTop > 1500));
    assert.equal(await anchor.locator('[data-qa-apply-kind="width"]').count(),1);
    await row(8).locator('summary').click();
    await row(8).locator('[data-qa-apply-kind="width"]').click();
    assert.match(await row(8).locator('.badge-ok').innerText(), /תוקן בסינון/);
    assert.match(await row(8).locator('.badge-warn').innerText(), /נשארו הערות/);
    await filter.selectOption('all');
    assert.match(await row(8).locator('.badge-ok').innerText(), /תוקן חלקית/);
    assert.match(await row(8).locator('.badge-warn').allTextContents().then((x) => x.join(' ')), /לטינית לצד עברית/);
    await row(8).locator('[data-qa-field="text"]').first().click();
    assert.equal((await p.locator('#oveTextInput').inputValue()).replace('\n',' '),mixed);
    assert.equal(await p.locator('#oveTextInput').evaluate((node) => node === document.activeElement),true);
    const editor = p.locator('#oveQaFindings');
    assert.ok(await editor.locator('[data-ove-qa-field="text"]').count());
    assert.equal(await editor.locator('[data-ove-qa-field="times"]').count(), 0, 'a fast cue with room gets an exact fix, not a manual link');
    await p.locator('#oveQaActions [data-ove-qa-kind="speed"]').click();
    assert.match(await p.locator('#oveQaPreview').innerText(), /08,000/);
    assert.match(await p.locator('#oveQaPreview').innerText(), /10,650/);
    await shots(p,'qa-speed-preview');
    await click(p,'btnOveQaApply');
    assert.equal(await p.locator('#oveQaEnd').inputValue(),'00:00:10,650');
    await click(p,'btnOveQaUndo');
    assert.equal(await p.locator('#oveQaEnd').inputValue(),'00:00:09,000');
    await click(p,'btnOveQaReturn');
    await row(1).locator('summary').click();
    assert.equal(await row(1).locator('[data-qa-apply-kind="width"]').count(),0);
    assert.match((await row(1).locator('.qa-manual-reason').allInnerTexts()).join(' '),/מיקום/);
    assert.ok(await row(1).locator('[data-qa-field="text"]').count());
    assert.ok(await row(1).locator('[data-qa-field="times"]').count());
    await shots(p,'qa-manual-actions');
    console.log('PASS long inline QA apply/undo with in-place row; residual warning kept; exact manual target in report and editor; protected title gets guidance');
  } finally { await c.close(); }
}

async function liveImportedStyle() {
  const [c,p] = await openContext(true);
  await p.setViewportSize({ width: 1280, height: 1040 });
  const fixture = await fs.readFile(path.join(fixtures, 'hits.ass'), 'utf8');
  const template = fixture.split('[Events]')[0];
  const caption = 'הבנתי, עכשיו אני רואה\nאת השינוי בכתובית.';
  const positioned = 'כיתוב עם מיקום מקורי';
  const source = template + template.match(/^Style: Default,.*$/m)[0].replace('Default', 'English Dialog Legacy') + `

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:01.00,0:00:13.00,English Dialog Legacy,Main,0,0,0,,{\\an2\\fnArial\\fs42\\c&HFFFFFF&}${caption.replace('\n','\\N')}
Dialogue: 0,0:00:14.00,0:00:20.00,English Dialog Legacy,Sign,0,0,0,,{\\an7\\pos(100,100)}${positioned}
`;
  const paint = (checkPixels) => p.waitForFunction(({ rgb, side, invert }) => {
    const canvas = document.querySelector('.JASSUB:not(.ass-hidden) canvas');
    if (!canvas || canvas.width < 200) return false;
    const pixels = canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
    let count = 0, bottom = -1, top = canvas.height;
    for (let i = 0; i < pixels.length; i+=4) {
      if (pixels[i+3] < 170 || rgb.some((v, k) => Math.abs(v - pixels[i+k]) > 12)) continue;
      count++;
      const y = Math.floor(i / (4 * canvas.width)); bottom = Math.max(bottom,y); top = Math.min(top,y);
    }
    if (invert) return count === 0;
    if (count < 30 || side === 'top' && bottom >= canvas.height / 2 || side === 'bottom' && top < canvas.height / 2) return false;
    return { count, top, bottom };
  }, checkPixels, { timeout: 20000, polling: 500 }).then((h) => h.jsonValue());
  const canvas = () => p.locator('.JASSUB canvas').evaluate((n) => n.toDataURL());
  const setColor = (value) => p.locator('#globalTextColor').fill(value);
  try {
    await p.locator('#fileInputVideo').setInputFiles(path.join(fixtures, 'test-wide.webm'));
    await check(p, () => document.querySelector('#videoPlayer').readyState >= 2);
    await p.locator('#fileInputSubs').setInputFiles({name:'live-control.ass', mimeType:'text/plain', buffer:Buffer.from(source)});
    await check(p, () => +document.querySelector('#cueCountBadge').textContent === 2);
    const v = p.locator('#videoPlayer');
    await v.evaluate((el) => { el.pause(); el.currentTime = 4; });
    const mode = p.locator('#quickAssTypography');
    await mode.selectOption('may');
    // Use the historical base size for this independent live-style regression.
    await p.locator('#globalFontSize').fill('28');
    await p.locator('#globalBoldCheck').evaluate((el) => { el.checked = false; el.dispatchEvent(new Event("change")); });
    await mode.selectOption('may');
    await paint({ rgb: [255,255,255], side: 'bottom' });
    await shots(p, 'live-style-before');
    await setColor('#ffd631');
    // Demand a pixel change, not just a changed dropdown or a stale DOM fallback.
    await paint({ rgb: [255,214,49], side: 'bottom' });
    assert.equal(await mode.inputValue(), 'custom');
    assert.equal(await v.evaluate((el) => el.paused && el.currentTime), 4);
    await p.locator('#globalFontSel').selectOption('Rubik');
    await p.locator('#globalFontSize').fill('50');
    await p.waitForTimeout(250);
    const large = await paint({ rgb: [255,214,49], side: 'bottom' });
    await p.locator('#globalFontSize').fill('24');
    await p.waitForFunction(({ n }) => {
      const canvas = document.querySelector('.JASSUB canvas');
      if (!canvas) return false;
      const a = canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
      let yellow = 0;
      for (let i = 0; i < a.length; i += 4) if (a[i+3] > 170 && a[i] >= 243 && a[i+1] >= 202 && a[i+1] <= 226 && a[i+2] >= 37 && a[i+2] <= 61) yellow++;
      return yellow > 30 && yellow < n * .8;
    }, { n: large.count });
    await p.locator('#globalFontSize').fill('50');
    await p.locator('#globalOutlineColor').fill('#145cff');
    await p.locator('#globalOutlineSize').fill('9');
    await paint({ rgb: [20,92,255], side: 'bottom' });
    await shots(p, 'live-style-paused');
    await p.locator('#subtitleStyleControls summary').click();
    await p.locator('#globalAlignSel').selectOption('8');
    await paint({ rgb: [255,214,49], side: 'top' });
    // Preset modes really restore their appearance, and changing any style control can leave a preset.
    await mode.selectOption('april');
    await paint({ rgb: [255,255,255], side: 'bottom' });
    await mode.selectOption('source');
    await paint({ rgb: [255,255,255], side: 'bottom' });
    await click(p, 'btnPlayPause');
    const playStart = await v.evaluate((el) => el.currentTime);
    await setColor('#ff69b4');
    await paint({ rgb: [255,105,180], side: 'top' });
    assert.equal(await mode.inputValue(), 'custom');
    assert.ok(await v.evaluate((el, t) => !el.paused && el.currentTime > t, playStart));
    await shots(p, 'live-style-playing');
    await v.evaluate((el) => { el.pause(); el.currentTime = 15; });
    await p.locator('#subtitleStylePreviewStatus').waitFor({ state: 'visible' }).catch(async (err) => { console.log(await p.evaluate(() => ({ t: document.querySelector('video').currentTime, time: document.querySelector('#curTimeLbl').textContent, mode: document.querySelector('#quickAssTypography').value, status: document.querySelector('#subtitleStylePreviewStatus').textContent }))); throw err; });
    assert.match(await p.locator('#subtitleStylePreviewStatus').innerText(), /שומרת על עיצוב המקור/);
    await paint({ rgb: [255,255,255], side: 'top' });
    const positionedPixels = await canvas();
    await setColor('#ffd631');
    await p.waitForTimeout(225);
    assert.equal(await canvas(), positionedPixels);
    await click(p, 'btnOpenExportModal');
    assert.equal(await p.locator('#expAssTypography').inputValue(), 'custom');
    const writeDownload = async (id, name, timeout = 5000) => {
      const wait = p.waitForEvent('download', {timeout});
      await click(p, id);
      const file = await wait;
      await file.saveAs(path.join(out, name));
    };
    await writeDownload('btnExportAss', 'live-ass-proof.ass');
    const result = (await fs.readFile(path.join(out,'live-ass-proof.ass'),'utf8')).replace(/[\u200E\u200F\u202A-\u202E]/g, '');
    assert.match(result, /^Style: SubStudio_Custom,Rubik,40\.61,&H0031D6FF,[^\r\n]+,8,30,30,21,1$/m);
    assert.match(result, /Dialogue: 0,0:00:01\.00,0:00:13\.00,SubStudio_Custom,Main,0,0,0,,הבנתי, עכשיו אני רואה\\Nאת השינוי בכתובית\./);
    assert.match(result, /English Dialog Legacy,Sign,0,0,0,,\{\\an7\\pos\(100,100\)\}/);
    if (process.env.FFMPEG_CORE_DIR) {
      await p.locator('#mkvIncludeOrigEn').uncheck();
      await writeDownload('btnMuxBrowserMkv', 'live-ass-proof.mkv', 85000);
    }
    console.log('PASS imported ASS live style: default preset, paused and playing pixel changes, sizes, position, preset restore/source, protected status, exact ASS export');
  } finally { await c.close(); }
}

async function subtitleAppearance() {
  const [c, p] = await openContext(true);
  const download = async (id, file, timeout = 5000) => {
    const waiting = p.waitForEvent('download', { timeout });
    await click(p, id);
    const result = await waiting;
    await result.saveAs(path.join(out, file));
    if (!file.endsWith('.mkv')) return fs.readFile(path.join(out, file), 'utf8');
  };
  const set = (id, value) => p.locator('#' + id).evaluate((node, v) => {
    node.value = v; node.dispatchEvent(new Event('input', { bubbles: true }));
  }, String(value));
  const measure = () => p.locator('.JASSUB canvas').evaluate((canvas) => {
    const { width, height } = canvas;
    const pix = canvas.getContext('2d').getImageData(0, 0, width, height).data;
    let yellow = 0, blue = 0, white = 0, y0 = height, y1 = -1;
    for (let i = 0; i < pix.length; i += 4) {
      const [r, g, b, a] = [pix[i], pix[i+1], pix[i+2], pix[i+3]];
      if (a < 150) continue;
      if (r > 170 && g > 145 && b < 90) yellow++;
      if (r < 70 && g < 130 && b > 150) blue++;
      if (r > 220 && g > 220 && b > 220) white++;
      const y = Math.floor(i / 4 / width); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
    return { yellow, blue, white, y0, y1 };
  });
  try {
    await prepare(p, 'srt');
    await p.locator('#fileInputSubs').setInputFiles({ name: 'style-test.srt', mimeType: 'text/plain', buffer: Buffer.from('1\n00:00:01,000 --> 00:00:15,000\nכתוביות לדוגמה בעברית\n') });
    await check(p, () => +document.querySelector('#cueCountBadge').textContent === 1);
    await p.locator('#videoPlayer').evaluate((v) => { v.currentTime = 4; });
    await p.locator('#quickAssTypography').selectOption('custom');
    await p.locator('#subtitleStyleControls details summary').click();
    await click(p, 'btnRecommendedSubtitleStyle');
    await p.locator('#subtitleStyleControls details summary').click();
    // Keep this relative-pixel comparison on its original baseline; the new default is tested separately.
    await p.locator('#globalBoldCheck').evaluate((el) => { el.checked = false; el.dispatchEvent(new Event('change')); });
    await p.locator('#globalFontSel').selectOption('Heebo');
    await set('globalFontSize', 28);
    await set('globalOutlineSize', 2.8);
    await p.waitForFunction(() => document.querySelector('.JASSUB canvas')?.width > 200, { timeout: 8000 });
    await p.waitForTimeout(550);
    const normal = await measure();
    assert.ok(normal.white > 50, JSON.stringify(normal));
    await shots(p, 'style-recommended');
    await p.locator('#globalFontSel').selectOption('Rubik');
    await set('globalFontSize', 48);
    await set('globalTextColor', '#ffd631');
    await set('globalOutlineColor', '#145cff');
    await set('globalOutlineSize', 2);
    await p.waitForTimeout(550);
    const thin = await measure();
    assert.ok(thin.yellow > normal.white && thin.y1 - thin.y0 > normal.y1 - normal.y0, JSON.stringify({ normal, thin }));
    await set('globalOutlineSize', 8);
    await p.waitForTimeout(550);
    const thick = await measure();
    assert.ok(thick.blue > thin.blue + 100, JSON.stringify({ thin, thick }));
    await shots(p, 'style-custom-outline');
    await click(p, 'btnOpenExportModal');
    assert.equal(await p.locator('#expAssTypography').inputValue(), 'custom');
    const ass = await download('btnExportAss', 'style-proof.ass');
    assert.match(ass, /Style: Default,Rubik,103\.2,&H0031D6FF,[^,]+,&H00FF5C14,[^,]+,0,0,0,0,100,100,0,0,1,8,1\.5,2,60,60,55,177/);
    const srt = await download('btnExportSrt', 'style-proof.srt');
    const vtt = await download('btnExportVtt', 'style-proof.vtt');
    for (const text of [srt, vtt]) {
      assert.match(text, /כתוביות לדוגמה בעברית/);
      assert.doesNotMatch(text, /Rubik|31D6FF|::cue|font-size/);
    }
    if (process.env.FFMPEG_CORE_DIR) {
      await p.locator('#mkvIncludeOrigEn').uncheck();
      await download('btnMuxBrowserMkv', 'style-proof.mkv', 85000);
    }
    if (process.env.FFMPEG_CORE_DIR) {
      const local = [];
      const capture = async (d) => {
        local.push(d.suggestedFilename());
        await d.saveAs(path.join(out, d.suggestedFilename()));
      };
      p.on('download', capture);
      await click(p, 'btnMuxScriptUnix');
      for (let i = 0; local.length < 2 && i < 30; i++) await p.waitForTimeout(100);
      p.off('download', capture);
      const sub = local.find((name) => name.endsWith('_HE.ass'));
      const script = local.find((name) => name.endsWith('.sh'));
      assert.ok(sub && script, JSON.stringify(local));
      assert.equal(await fs.readFile(path.join(out, sub), 'utf8'), ass);
      assert.match(await fs.readFile(path.join(out, script), 'utf8'), /-c:s:0' 'ass'/);
    }
    await p.locator('#mkvSubFormatSel').selectOption('srt');
    assert.match(await p.locator('#mkvStyleNotice').innerText(), /לא שומר גופן/);
    if (process.env.FFMPEG_CORE_DIR) await download('btnMuxBrowserMkv', 'srt-proof.mkv', 85000);
    await click(p, 'btnEditExportStyle');
    assert.equal(await p.locator('#globalFontSize').evaluate((n) => n === document.activeElement), true);
    await p.locator('#globalBgBoxCheck').check();
    assert.match(await p.locator('#globalOutlineLabel').innerText(), /ריווח/);
    await set('globalOutlineColor', '#302050');
    await p.waitForTimeout(600);
    await shots(p, 'style-custom-background');
    await p.waitForTimeout(350);
    await p.reload();
    await check(p, () => document.querySelector('#quickAssTypography').value === 'custom' && document.querySelector('#globalFontSize').value === '48');
    assert.equal(await p.locator('#globalOutlineColor').inputValue(), '#302050');
    console.log('PASS subtitle appearance: rendered pixels changed size, fill and outline; background option, synchronized export, local persistence, ASS/SRT/VTT downloads and conditional browser MKV');
  } finally { await c.close(); }
}

async function cueLayout() {
  const [c,p] = await openContext(false);
  await p.setViewportSize({width: 1270, height: 900});
  const fixture = (await fs.readFile(path.join(fixtures,'hits.ass'),'utf8')).split('[Events]')[0];
  const input = `${fixture}\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:01.00,0:00:13.00,Default,Top,0,0,0,,{\\an7\\pos(80,70)\\c&H00FFFF&}LEFT STATIC
Dialogue: 1,0:00:01.00,0:00:13.00,Default,Low,0,0,0,,{\\an2\\pos(610,350)}LOWER LINE
Dialogue: 0,0:00:14.00,0:00:18.00,Default,OverlapA,0,0,0,,{\\an7\\pos(600,150)\\c&HFFFFFF&}OVERLAP A
Dialogue: 1,0:00:14.00,0:00:18.00,Default,OverlapB,0,0,0,,{\\an7\\pos(600,150)\\c&H00FFFF&}OVERLAP B
Dialogue: 0,0:00:19.00,0:00:23.00,Default,Motion,0,0,0,,{\\an7\\move(80,70,400,70)}MOVING
`;
  const v = p.locator('#videoPlayer');
  const cvs = p.locator('.JASSUB:not(.ass-hidden) canvas');
  const panel = p.locator('#cueDragNotice');
  const editors = p.locator('#onVideoEditor');
  const time = (s) => v.evaluate((v,s) => {v.pause(); v.currentTime=s;},s);
  const scan = (rgb, regions = {}) => p.waitForFunction(({ rgb, regions }) => {
    const canvas = document.querySelector('.JASSUB:not(.ass-hidden) canvas');
    if (!canvas || canvas.width < 200) return false;
    const rect = canvas.getBoundingClientRect(), {width:w,height:h} = canvas;
    const a = canvas.getContext('2d').getImageData(0,0,w,h).data;
    let minX=w,maxX=-1,minY=h,maxY=-1,n=0;
    const {x0=0,x1=1,y0=0,y1=1} = regions;
    const points=[];
    for(let y=Math.floor(h*y0);y<Math.ceil(h*y1);y++) for(let x=Math.floor(w*x0);x<Math.ceil(w*x1);x++) {
      const k = (y*w+x)*4;
      if(a[k+3]>140 && rgb.every((v,j)=>Math.abs(v-a[k+j])<18)) {
        if (points.length < 12 && n % 35 === 0) points.push([rect.left+x*rect.width/w,rect.top+y*rect.height/h]);
        n++; minX=Math.min(minX,x); maxX=Math.max(maxX,x); minY=Math.min(minY,y); maxY=Math.max(maxY,y);
      }
    }
    return n > 45 && {minX,maxX,minY,maxY,n, points, fx:minX/w,fy:minY/h};
  }, {rgb,regions},{timeout:4500}).then((h)=>h.jsonValue());
  const slide = async (xy, dx, dy, proof) => {
    const [x,y] = xy;
    await p.mouse.move(x,y); await p.mouse.down(); await p.mouse.move(x+dx,y+dy,{steps:6});
    if (proof) { await p.locator('#cueDragLayer').waitFor({state:'visible'}); await shots(p, proof); }
    await p.mouse.up();
  };
  const save = async (id, name) => {
    const wait = p.waitForEvent('download',{timeout:name.endsWith('.mkv')?85000:5000});
    await click(p,id); const d = await wait; await d.saveAs(path.join(out,name));
    return name.endsWith('.mkv') ? null : fs.readFile(path.join(out,name),'utf8');
  };
  try {
    await p.locator('#fileInputVideo').setInputFiles(path.join(fixtures,'test-wide.webm'));
    await check(p, () => document.querySelector('video').readyState >= 2);
    await p.locator('#fileInputSubs').setInputFiles({name:'layout-test.ass',mimeType:'text/plain',buffer:Buffer.from(input)});
    await check(p, () => +document.querySelector('#cueCountBadge').textContent === 5);
    await p.locator('#quickAssTypography').selectOption('source');
    await time(4);
    const yellow = [255,255,0], white = [255,255,255], bg = [31,163,88];
    const before = await scan(yellow, {x1:.5,y1:.4});
    const neighbor = await scan(white, {y0:.65});
    await shots(p,'cue-layout-before');
    const r = await cvs.boundingBox();
    await slide(before.points[5],r.width*.3,r.height*.22,'cue-layout-drag-window');
    await p.waitForTimeout(260);
    const moved = await scan(yellow,{x0:.34,y0:.3});
    assert.ok(Math.abs(moved.fx-before.fx-.3)<.035 && Math.abs(moved.fy-before.fy-.22)<.035,JSON.stringify({before,moved}));
    assert.equal(await v.evaluate((v)=>v.paused&&v.currentTime),4);
    assert.equal((await scan(white,{y0:.65})).minX,neighbor.minX);
    await panel.getByText('בטל הזזה',{exact:true}).click();
    await scan(yellow,{x1:.23,y1:.30});
    await full(p);
    assert.equal(await p.evaluate(()=>document.fullscreenElement?.id),'playerShell');
    await p.waitForTimeout(420);
    let pt = await scan(yellow,{x1:.30,y1:.32});
    const fr = await cvs.boundingBox();
    await slide(pt.points[5],fr.width*.28,fr.height*.23,'cue-layout-drag-fullscreen');
    await p.waitForTimeout(230);
    pt = await scan(yellow,{x0:.33,y0:.31});
    await p.mouse.click(...pt.points[4]);
    await ff(p).waitFor({state:'visible'});
    assert.equal(await p.locator('#oveTextInput').inputValue(),'LEFT STATIC');
    await p.locator('#oveBackgroundColor').fill('#1fa358');
    assert.equal(await p.locator('#oveBackgroundMode').inputValue(),'box');
    let staged = p.locator('#activeSubDisplay .sub-live-box');
    assert.match(await staged.evaluate(n=>n.style.background),/31, 163, 88/);
    assert.match(await p.locator('#oveBackgroundSample').evaluate(n=>getComputedStyle(n).backgroundColor), /31, 163, 88/);
    await shots(p,'cue-layout-editor-background');
    await click(p,'btnOveCancel');
    await click(p,'btnCloseFullscreenSubtitles');
    await check(p, () => !document.querySelector('#fullscreenSubtitleDialog').open);
    pt = await scan(yellow,{x0:.33,y0:.31});
    await p.mouse.click(...pt.points[4]);
    assert.equal(await p.locator('#oveBackgroundMode').inputValue(),'inherit');
    await p.locator('#oveBackgroundColor').fill('#1fa358');
    await click(p,'btnOveSaveResume');
    await scan(bg,{x0:.33,y0:.31});
    await check(p, () => !document.querySelector('video').paused);
    await shots(p,'cue-layout-background-playing');
    await p.evaluate(()=>document.exitFullscreen());
    await time(4);
    await check(p,()=>!document.fullscreenElement && !document.querySelector('video').seeking);
    await p.waitForTimeout(350); // Wait for the renderer to settle to the windowed canvas after native fullscreen.
    const backgroundPixels = await scan(bg,{x0:.33,y0:.31});
    const hit = await scan(yellow,{x0:.33,y0:.31});
    await p.mouse.click(...hit.points[4]);
    await p.locator('#oveBackgroundMode').selectOption('off');
    assert.equal(await p.locator('#oveBackgroundSample').evaluate(n=>getComputedStyle(n).backgroundColor),'rgba(0, 0, 0, 0)');
    await click(p,'btnOveCancel');
    assert.equal((await scan(bg,{x0:.33,y0:.31})).n, backgroundPixels.n);
    await click(p,'btnOpenExportModal');
    await p.locator('#expFixRtlMarks').uncheck();
    const ass = await save('btnExportAss','cue-layout-proof.ass');
    assert.match(ass,/^Style: SubStudio_Box_1,Narkisim,33,[^\r\n]+,&H6658A31F,[^\r\n]+,3,/m);
    assert.match(ass,/Dialogue: 0,0:00:01\.00,0:00:13\.00,SubStudio_Box_1,Top,0,0,0,,\{\\an7\\pos\(/);
    assert.match(ass,/Default,Low,0,0,0,,\{\\an2\\pos\(610,350\)\}LOWER LINE/);
    if (process.env.FFMPEG_CORE_DIR) { await p.locator('#mkvIncludeOrigEn').uncheck(); await save('btnMuxBrowserMkv','cue-layout-proof.mkv'); }
    const srt = await save('btnExportSrt','cue-layout-proof.srt');
    assert.doesNotMatch(srt,/SubStudio_Box|\\pos/);
    await p.locator('#exportModal [data-close-modal]').first().click();
    await time(16);
    const over = await scan(yellow, {x0:.60,y0:.33});
    await slide(over.points[3],-75,36);
    assert.match(await panel.innerText(),/כתוביות חופפות/);
    await panel.getByRole('button',{name:/OVERLAP A/}).click();
    await slide(over.points[3],-110,60);
    assert.match(await panel.innerText(),/מיקום הכתובית נשמר/);
    await time(20);
    const motion = await scan(white,{y1:.5});
    await slide(motion.points[3],80,80);
    assert.match(await panel.innerText(),/אפקט מוגן/);
    assert.equal(await v.evaluate((v)=>v.currentTime),20);
    await time(4);
    await scan(bg,{x0:.33,y0:.31});
    await p.reload();
    await check(p,()=>document.querySelector('#cueCountBadge').textContent === '5' && document.querySelector('video').readyState >= 2);
    await time(4);
    await scan(bg,{x0:.33,y0:.31});
    await click(p,'btnEditCurrentOnVideo');
    // Select by the painted pixel, since the lower cue may be the default keyboard target.
    if ((await p.locator('#oveTextInput').inputValue()) !== 'LEFT STATIC') {
      await click(p,'btnOveCancel');
      const pick = await scan(yellow,{x0:.33,y0:.31,y1:.61});
      await p.mouse.click(...pick.points[3]);
    }
    assert.equal(await p.locator('#oveBackgroundMode').inputValue(),'box');
    await click(p,'btnResetCuePosition');
    await click(p,'btnOveSaveResume');
    await time(4);
    await scan(bg,{x1:.23,y1:.32});
    console.log('PASS per-cue ASS drag window/native fullscreen with live ghost, undo, distinct overlap selection, protected motion, click-to-edit; background preview/cancel/save, protected other cue, autosave/position reset and actual downloads');
  } finally { await c.close(); }
}

async function pictureDrag() {
  const v = (p) => p.locator('#videoPlayer');
  const at = (p) => v(p).evaluate((el) => el.currentTime);
  const pausedSeek = (p, t) => v(p).evaluate((el, time) => { el.pause(); el.currentTime = time; }, t);
  for (const [name, app, mobile] of [['mouse', true, false], ['fullscreen', false, false], ['touch', true, true]]) {
    const [c, p] = await openContext(app, mobile);
    try {
      await prepare(p, name === 'fullscreen' ? 'ass' : 'srt');
      if (name === 'fullscreen') await full(p);
      await pausedSeek(p, 13);
      const r = await v(p).boundingBox();
      const x = Math.round(r.x + r.width / 2), y = Math.round(r.y + r.height * .42);
      const dx = Math.round(r.width * .20);
      const cdp = mobile && await c.newCDPSession(p);
      const drag = async (from, to, proof) => {
        if (cdp) {
          const touch = (type, x) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: x === null ? [] : [{ x, y }] });
          await touch('touchStart', from);
          for (let k = 1; k <= 8; k++) await touch('touchMove', Math.round(from + (to - from) * k / 8));
          if (proof) { await check(p, () => !document.querySelector('#videoDragTime').classList.contains('hidden')); await shots(p, proof); }
          await touch('touchEnd', null);
        } else {
          await p.mouse.move(from, y); await p.mouse.down();
          await p.mouse.move(to, y, { steps: 8 });
          if (proof) { await check(p, () => !document.querySelector('#videoDragTime').classList.contains('hidden')); await shots(p, proof); }
          await p.mouse.up();
        }
        await check(p, () => document.querySelector('#videoDragTime').classList.contains('hidden'));
      };
      await drag(x, x - dx);
      assert.ok(await at(p) < 10, `${name}: left didn't seek back`);
      await drag(x, x + dx, name === 'mouse' ? 'video-drag-mouse' : name === 'touch' ? 'video-drag-touch' : null);
      assert.ok(Math.abs((await at(p)) - 13) < 0.3, `${name}: right didn't restore time`);
      assert.equal(await v(p).evaluate((el) => el.paused), true);
      assert.equal(await ff(p).evaluate((d) => d.open), false);
      if (name === 'fullscreen') continue;
      const clickPicture = mobile ? () => p.touchscreen.tap(x, y) : () => p.mouse.click(x, y);
      await clickPicture();
      await check(p, () => !document.querySelector('video').paused);
      await drag(x, x + dx);
      assert.ok(await at(p) > 16);
      assert.equal(await v(p).evaluate((el) => el.paused), false);
      await clickPicture();
      await check(p, () => document.querySelector('video').paused);
      await pausedSeek(p, 4);
      await check(p, () => !document.querySelector('#videoPlayer').seeking);
      const caption = p.getByRole('button', { name: /Second ordinary cue/ });
      const point = await caption.evaluate((node) => {
        const span = node.querySelector('span');
        const range = document.createRange();
        range.selectNodeContents(span);
        const r = [...range.getClientRects()].find((r) => r.width > 0 && r.height > 0);
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      if (mobile) await p.touchscreen.tap(point.x, point.y);
      else await p.mouse.click(point.x, point.y);
      await p.locator('#onVideoEditor').waitFor({state:'visible'});
      assert.equal(await activeText(p), 'Second ordinary cue');
      await click(p, 'btnOveCancel');
      await pausedSeek(p, 4);
      await click(p, 'btnSeekFwd');
      assert.ok(Math.abs((await at(p)) - 7) < 0.2);
      await pausedSeek(p, 2);
      await drag(x, x - dx);
      assert.ok(await at(p) < .15);
    } finally { await c.close(); }
  }
  console.log('PASS direct picture drag: mouse, touch, native fullscreen, both directions, clamp, paused/playing retained, single tap/click, caption and transport still work');
}

async function embeddedSubtitleImport() {
  if (!process.env.FFMPEG_CORE_DIR) throw new Error('Set FFMPEG_CORE_DIR for real in-browser demuxing.');
  const [c,p] = await openContext();
  const input = p.locator('#fileInputVideo');
  const picker = p.locator('#embeddedSubSelect');
  const load = (name) => input.setInputFiles(path.join(fixtures, name));
  const count = (n) => p.waitForFunction((n) => +document.querySelector('#cueCountBadge').textContent === n, n, { timeout: 22000 });
  const status = (re) => p.waitForFunction(([pattern]) => new RegExp(pattern).test(document.querySelector('#embeddedSubStatus').textContent), [re.source], {timeout:22000});
  try {
    await p.setViewportSize({width:1280,height:1040});
    await load('embedded-multiple.mkv');
    await status(/נטענה אוטומטית רצועת כתוביות 2 עם 1 גופנים/);
    await count(4);
    assert.equal(await picker.inputValue(), '1');
    assert.match(await picker.locator('option').first().textContent(), /שלטים\/שירים/);
    assert.equal(await picker.locator('option').count(), 3);
    await p.locator('#videoPlayer').evaluate((v) => {v.pause();v.currentTime=1.25;});
    await p.waitForFunction(() => {
      const canvas = document.querySelector('.JASSUB:not(.ass-hidden) canvas');
      return canvas?.width > 100 && canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data.some((n,i) => i%4===3 && n>127);
    }, undefined, { timeout: 9000 });
    await shots(p, 'embedded-loaded');
    const [x,y] = await p.locator('.JASSUB:not(.ass-hidden) canvas').evaluate((canvas) => {
      const r = canvas.getBoundingClientRect(), w = canvas.width, h = canvas.height;
      const pixels = canvas.getContext('2d').getImageData(0,0,w,h).data;
      for(let i=0;i<w*h;i++) if(pixels[i*4+3]>240 && pixels[i*4]>230) return [r.left + (i%w+.5)*r.width/w, r.top+(Math.floor(i/w)+.5)*r.height/h];
      throw new Error('Caption pixels were not painted');
    });
    await p.mouse.click(x,y);
    await p.locator('#onVideoEditor').waitFor({state:'visible'});
    assert.equal(await activeText(p), 'מה קרה, טאקרו?');
    await p.locator('#oveTextInput').fill('שורת בדיקה ערוכה');
    await shots(p, 'embedded-editor');
    await click(p,'btnOveSaveResume');
    await click(p,'btnOpenExportModal');
    const [ass] = await Promise.all([p.waitForEvent('download'),click(p,'btnExportAss')]);
    const text = await fs.readFile(await ass.path(),'utf8');
    assert.match(text,/שורת בדיקה ערוכה/);
    assert.match(text,/\\k30/);
    assert.match(text,/0:00:00\.50,0:00:02\.00/);
    await ass.saveAs(path.join(out,'embedded-edited.ass'));
    await p.locator('#mkvIncludeOrigEn').uncheck();
    const [mkv] = await Promise.all([p.waitForEvent('download',{timeout:45000}),click(p,'btnMuxBrowserMkv')]);
    await mkv.saveAs(path.join(out,'embedded-edited.mkv'));
    await p.locator('[data-close-modal=exportModal]').first().click();
    await picker.selectOption('2');
    await click(p,'btnImportEmbedded');
    await status(/נטענה רצועת כתוביות 3/);
    await count(5);
    await picker.selectOption('0');
    await click(p,'btnImportEmbedded');
    await status(/נטענה רצועת כתוביות 1/);
    await count(2);
    await click(p,'btnUndo');
    await count(5);
    assert.match(await p.locator('#projectStatusSub').textContent(), /3 eng\.srt/);
    await load('embedded-single.mp4');
    await status(/הכתוביות שכבר פתוחות/);
    await count(5);
    await p.locator('#fileInputSubs').setInputFiles(path.join(fixtures,'hits.srt'));
    await p.waitForFunction(() => document.querySelector('#projectStatusSub').textContent.includes('hits.srt'));
  } finally { await c.close(); }
  const [c2,p2] = await openContext();
  try {
    await p2.locator('#fileInputVideo').setInputFiles(path.join(fixtures,'embedded-single.mp4'));
    await p2.waitForFunction(() => +document.querySelector('#cueCountBadge').textContent === 5 && document.querySelector('#videoPlayer').readyState >=2,undefined,{timeout:22000});
    assert.match(await p2.locator('#embeddedSubStatus').textContent(),/נטענה אוטומטית/);
    await p2.reload();
    await p2.waitForFunction(() => +document.querySelector('#cueCountBadge').textContent === 5,undefined,{timeout:12000});
  } finally { await c2.close(); }
  for (const [file, expected, manual] of [['embedded-webvtt.webm',2,false], ['embedded-forced.mkv',2,true]]) {
    const [cx, px] = await openContext();
    try {
      await px.locator('#fileInputVideo').setInputFiles(path.join(fixtures,file));
      if (manual) {
        await px.waitForFunction(() => /נמצאו רק רצועות/.test(document.querySelector('#embeddedSubStatus').textContent));
        assert.equal(+await px.locator('#cueCountBadge').textContent(),0);
        await click(px,'btnImportEmbedded');
      }
      await px.waitForFunction((n) => +document.querySelector('#cueCountBadge').textContent === n,expected,{timeout:22000});
      if (!manual) assert.match(await px.locator('#projectStatusSub').textContent(), /\.vtt/);
    } finally { await cx.close(); }
  }
  console.log('PASS embedded subtitle auto-import, full track preference, forced alternative, ASS font / timestamps / karaoke, real canvas, edit/export, manual switch/undo, MP4 mov_text, restore and independent upload');
}

async function meirStyleDefault() {
  const [c,p] = await openContext();
  const get = (id) => p.locator('#'+id);
  const values = async () => p.evaluate(() => Object.fromEntries([
    'quickAssTypography','globalFontSel','globalFontSize','globalTextColor','globalOutlineColor','globalBgBoxCheck','globalBoldCheck','globalItalicCheck','globalUnderlineCheck','globalAlignSel','globalOutlineSize','globalShadowSize','globalMarginL','globalMarginR','globalMarginV'
  ].map((id) => { const n=document.getElementById(id);return [id,n.type==='checkbox'?n.checked:n.value]; })));
  const expected = {quickAssTypography:'custom',globalFontSel:'Narkisim',globalFontSize:'37',globalTextColor:'#ffffff',globalOutlineColor:'#000000',globalBgBoxCheck:false,globalBoldCheck:true,globalItalicCheck:false,globalUnderlineCheck:false,globalAlignSel:'2',globalOutlineSize:'4',globalShadowSize:'1.5',globalMarginL:'60',globalMarginR:'60',globalMarginV:'55'};
  const dl = async (id,name) => {
    const wait = p.waitForEvent('download',{timeout:45000});
    await click(p,id);
    await (await wait).saveAs(path.join(out,name));
  };
  try {
    await p.setViewportSize({ width:1280,height:1070 });
    await get('fileInputVideo').setInputFiles(path.join(fixtures,'test-wide.webm'));
    await get('fileInputSubs').setInputFiles({name:'default-style-test.srt',mimeType:'text/plain',buffer:Buffer.from('1\n00:00:00,500 --> 00:00:09,000\nכתובית לבדיקת עיצוב ברירת המחדל\n')});
    await check(p, () => +document.querySelector('#cueCountBadge').textContent === 1);
    assert.deepEqual(await values(),expected);
    await get('videoPlayer').evaluate((v)=>{v.pause();v.currentTime=4;});
    await p.waitForFunction(() => {
      const el = document.querySelector('.JASSUB:not(.ass-hidden) canvas');
      if (!el?.width) return false;
      return el.getContext('2d').getImageData(0,0,el.width,el.height).data.some((n,i)=>i%4===3&&n>240);
    },undefined,{timeout:8000});
    await p.locator('#subtitleStyleControls details summary').click();
    await shots(p,'subtitle-style-default-1827');
    await click(p,'btnOpenExportModal');
    await dl('btnExportAss','subtitle-style-default-1827.ass');
    assert.match(await fs.readFile(path.join(out,'subtitle-style-default-1827.ass'),'utf8'), /^Style: Default,Narkisim,79\.55,&H00FFFFFF,[^,]+,&H00000000,[^,]+,-?1,0,0,0,100,100,0,0,1,4,1\.5,2,60,60,55,177/m);
    if (process.env.FFMPEG_CORE_DIR) {
      await get('mkvIncludeOrigEn').uncheck();
      await dl('btnMuxBrowserMkv','subtitle-style-default-1827.mkv');
    }
    await p.locator('[data-close-modal=exportModal]').first().click();
    await get('globalFontSel').selectOption('Rubik');
    await get('globalFontSize').fill('25');
    await get('quickAssTypography').selectOption('april');
    await p.waitForTimeout(400);
    await p.reload();
    await check(p, () => +document.querySelector('#cueCountBadge').textContent === 1);
    assert.deepEqual(await values(),{...expected,quickAssTypography:'april',globalFontSel:'Rubik',globalFontSize:'25'});
    await p.locator('#subtitleStyleControls details summary').click();
    await click(p,'btnRecommendedSubtitleStyle');
    assert.deepEqual(await values(),expected);
  } finally { await c.close(); }
  console.log('PASS Meir style default, actual caption pixels, exact ASS style, MKV export, saved-style/profile preservation and explicit reset');
}

async function groupEditing() {
  const [c,p] = await openContext(true);
  const cueCard = word => p.locator('.cue-card').filter({hasText:word});
  const timing = word => cueCard(word).locator('[data-time-start]').inputValue();
  const cueText = word => cueCard(word).locator('textarea').inputValue();
  const srt = `1\n00:00:02,000 --> 00:00:03,000\nAlpha dot.\n\n2\n00:00:05,000 --> 00:00:06,000\nBravo dot.\n\n3\n00:00:08,000 --> 00:00:09,000\nCharlie dot.\n`;
  const close = async modal => p.locator(`#${modal} [data-close-modal]`).first().click();
  try {
    await p.locator('#fileInputVideo').setInputFiles(path.join(fixtures,'test-wide.webm'));
    await check(p,()=>document.querySelector('video').readyState>=2);
    await p.locator('#fileInputSubs').setInputFiles({name:'group.srt',mimeType:'text/plain',buffer:Buffer.from(srt)});
    await check(p,()=>document.querySelector('#cueCountBadge').textContent==='3');
    await click(p,'btnToggleDrawer');
    assert.equal(await p.locator('[data-group-cue]').count(),0);
    await click(p,'btnGroupSelect');
    await cueCard('Bravo').locator('[data-group-cue]').check();
    await click(p,'btnGroupFrom');
    assert.equal(await p.locator('[data-group-cue]:checked').count(),2);
    await click(p,'btnDrawerShiftTime');
    await p.locator('#utilShiftMs').fill('1000');
    await click(p,'groupReview');
    assert.equal(await p.locator('[data-group-apply]').count(),2);
    assert.equal(await timing('Bravo'),'00:00:05,000');
    await shots(p,'advanced-range-preview');
    await click(p,'btnUtilApply');
    assert.equal(await timing('Alpha'),'00:00:02,000');
    assert.equal(await timing('Bravo'),'00:00:06,000');
    assert.equal(await timing('Charlie'),'00:00:09,000');
    await click(p,'btnUndo'); assert.equal(await timing('Charlie'),'00:00:08,000');
    await click(p,'btnDrawerShiftTime');
    await p.locator('#timingMethod').selectOption('drift');
    await p.locator('#groupScope').selectOption('range');
    await p.locator('#groupLow').fill('2'); await p.locator('#groupHigh').fill('3');
    await p.locator('#driftATime').fill('3'); await p.locator('#driftBTime').fill('10');
    await click(p,'groupReview'); await shots(p,'advanced-drift-preview');
    await click(p,'btnUtilApply'); assert.equal(await timing('Bravo'),'00:00:06,500'); assert.equal(await timing('Charlie'),'00:00:10,000');
    await click(p,'btnUndo');
    await click(p,'btnDrawerFindReplace');
    await p.locator('#utilFindTxt').fill('dot.'); await p.locator('#utilRepTxt').fill('בדיקה');
    await click(p,'groupReview');
    await p.locator('[data-group-apply]').last().uncheck();
    await shots(p,'advanced-replace-preview');
    await click(p,'btnUtilApply');
    assert.equal(await cueText('Bravo'),'Bravo בדיקה');
    assert.equal(await cueText('Charlie'),'Charlie dot.');
    await click(p,'btnUndo'); assert.equal(await cueText('Bravo'),'Bravo dot.');
    await p.locator('video').evaluate(v=>{v.currentTime=2.4;}); await check(p,()=>!document.querySelector('video').seeking);
    await click(p,'btnEditCurrentOnVideo');
    await p.locator('#oveQaSummary').click(); await p.locator('#oveQaTimes summary').click();
    await click(p,'btnOveStartNow');
    assert.match(await p.locator('#oveTimeRange').innerText(),/02,400/);
    await click(p,'btnOveSaveResume'); await p.locator('video').evaluate(v=>v.pause());
    assert.equal(await timing('Alpha'),'00:00:02,400');
    await p.reload(); await check(p,()=>+document.querySelector('#cueCountBadge').textContent===3);
    if (!(await p.locator('#drawerCueList .cue-card').first().isVisible())) await click(p,'btnToggleDrawer');
    assert.equal(await timing('Alpha'),'00:00:02,400','committed on-video timing persisted');
    await cueCard('Alpha').locator('[data-open-ove]').click();
    await p.locator('[data-ove-toggle="italic"]').click(); await click(p,'btnOveSaveResume'); await p.locator('video').evaluate(v=>v.pause());
    await click(p,'btnGroupSelect');
    await cueCard('Alpha').locator('[data-group-cue]').check();
    await cueCard('Bravo').locator('[data-group-cue]').check();
    await click(p,'btnGroupStyle'); await click(p,'groupReview');
    assert.match(await p.locator('#groupPreview').innerText(),/נטוי/);
    await click(p,'btnUtilApply');
    assert.equal(await cueCard('Bravo').locator('.badge-accent').innerText(),'I');
    assert.equal(await timing('Bravo'),'00:00:05,000');
    await click(p,'btnOpenSettings');
    await p.locator('#versionsBox summary').click();
    await p.locator('#versionName').fill('לפני בדיקה'); await p.locator('#versionForm button').click();
    await p.locator('#namedVersionsList').getByText('לפני בדיקה',{exact:true}).waitFor();
    await shots(p,'advanced-named-versions');
    await close('settingsModal');
    await cueCard('Bravo').locator('textarea').fill('EDITED'); await cueCard('Bravo').locator('textarea').blur();
    assert.equal(await cueText('Bravo'),'EDITED');
    await click(p,'btnOpenSettings');
    p.once('dialog',d=>d.accept());
    await p.locator('#namedVersionsList button').filter({hasText:'שחזר גרסה'}).first().click();
    await p.locator('#versionStatus').getByText(/שוחזרה הגרסה/).waitFor();
    assert.equal(await cueText('Bravo'),'Bravo dot.');
    await close('settingsModal');
    await click(p,'btnUndo'); assert.equal(await cueText('Bravo'),'EDITED');
    await click(p,'btnRedo'); assert.equal(await cueText('Bravo'),'Bravo dot.');
    await p.reload(); await check(p,()=>+document.querySelector('#cueCountBadge').textContent===3);
    await click(p,'btnOpenSettings');
    await p.locator('#versionsBox summary').click();
    await p.locator('#namedVersionsList').getByText('לפני בדיקה',{exact:true}).waitFor();
    await close('settingsModal');
    await p.setViewportSize({width:390,height:800});
    if (!(await p.locator('#drawerCueList .cue-card').first().isVisible())) await click(p,'btnToggleDrawer');
    await click(p,'btnDrawerShiftTime'); await p.locator('#utilShiftMs').fill('1000'); await click(p,'groupReview');
    assert.equal(await p.locator('#groupPreview').evaluate(el=>el.scrollWidth>el.clientWidth),false);
    await shots(p,'advanced-mobile-preview');
    console.log('PASS group UI, selection and tail, two-point drift, preview choices, style-only copy, playhead/edit persistence, named version restore/copy/undo/redo');
  } finally { await c.close(); }
}

async function groupAssExport() {
  const [c,p] = await openContext(true);
  const template = (await fs.readFile(path.join(fixtures,'hits.ass'),'utf8')).split('[Events]')[0];
  const plain = 'Dialogue: 0,0:00:02.00,0:00:04.00,Default,,0,0,0,,Ordinary proof line';
  const protectedLine = 'Dialogue: 0,0:00:06.00,0:00:09.00,Default,Karaoke,0,0,0,,{\\an8\\k50}kimi no kokoro';
  const data = `${template}\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n${plain}\n${protectedLine}\n`;
  const seek = async (t) => {await p.locator('video').evaluate((v,t)=>{v.pause();v.currentTime=t;},t);await check(p,()=>!document.querySelector('video').seeking);};
  async function download(btn, name) {
    const waiting = p.waitForEvent('download',{timeout:name.endsWith('.mkv') ? 85000 : 5000});
    await click(p,btn); const d = await waiting; const file = path.join(out,name); await d.saveAs(file); return file;
  }
  try {
    await p.locator('#fileInputVideo').setInputFiles(path.join(fixtures,'test-wide.webm'));
    await check(p,()=>document.querySelector('video').readyState>=2);
    await p.locator('#fileInputSubs').setInputFiles({name:'advanced.ass',mimeType:'text/plain',buffer:Buffer.from(data)});
    await check(p,()=>document.querySelector('#cueCountBadge').textContent==='2');
    await p.locator('#quickAssTypography').selectOption('source');
    await click(p,'btnToggleDrawer');
    await click(p,'btnDrawerShiftTime');
    await p.locator('#utilShiftMs').fill('1000');
    await click(p,'groupReview');
    assert.match(await p.locator('#groupNotice').textContent(), /1 שינויים.*1 שורות מוגנות/);
    await click(p,'btnUtilApply');
    await seek(4.5);
    await check(p,()=> {
      const cvs = document.querySelector('.JASSUB:not(.ass-hidden) canvas');
      if (!cvs || cvs.width<200) return false;
      const {width:w,height:h} = cvs;
      const data = cvs.getContext('2d').getImageData(0,Math.floor(h*.6),w,Math.floor(h*.4)).data;
      let white = 0;
      for(let i=0;i<data.length;i+=4) if(data[i+3]>170 && data[i]>200 && data[i+1]>200 && data[i+2]>200) white++;
      return white>25;
    });
    await shots(p,'advanced-ass-render');
    await click(p,'btnOpenExportModal');
    await p.locator('#expFixRtlMarks').uncheck();
    const outAss = await fs.readFile(await download('btnExportAss','advanced-proof.ass'),'utf8');
    assert(outAss.includes(plain.replace('02.00,0:00:04.00','03.00,0:00:05.00')));
    assert(outAss.includes(protectedLine));
    if (process.env.FFMPEG_CORE_DIR) {
      await p.locator('#mkvIncludeOrigEn').uncheck();
      await p.locator('#mkvSubFormatSel').selectOption('ass');
      const outMkv = await fs.readFile(await download('btnMuxBrowserMkv','advanced-proof.mkv'));
      assert.equal(outMkv.subarray(0,4).toString('hex'),'1a45dfa3');
    }
    console.log('PASS advanced range edit shows in the real ASS preview, ordinary timing changes in export, and upper karaoke bytes remain exact; browser MKV when enabled');
  } finally {await c.close();}
}
async function googleCloudSync() {
  const fakeDrive = new Map(); let nextId = 0, payloads = 0, syncBarrier = null;
  const all = (token) => [...fakeDrive.values()].filter(r => r.token === token);
  const onDrive = async route => {
    const req = route.request(), token = req.headers().authorization, url = new URL(req.url()), method = req.method();
    const headers = {'access-control-allow-origin':origin,'access-control-allow-headers':'authorization,content-type','access-control-allow-methods':'GET,POST,DELETE,OPTIONS'};
    if (method === 'OPTIONS') return route.fulfill({status:204,headers});
    if (url.hostname === 'openidconnect.googleapis.com') {
      assert.match(token,/^Bearer cloud-(A|B)$/);
      const suffix = token.slice(-1);
      return route.fulfill({headers,json:{sub:`subject-${suffix}`,email:`synthetic${suffix}@example.invalid`,email_verified:true}});
    }
    if (method === 'POST') {
      const boundary = req.headers()['content-type'].split('boundary=')[1];
      const parts = req.postDataBuffer().toString('latin1').split(`--${boundary}`);
      const metadata = JSON.parse(Buffer.from(parts[1].split('\r\n\r\n')[1].slice(0,-2),'latin1').toString('utf8'));
      assert.deepEqual(metadata.parents,['appDataFolder']);
      const gzip = Buffer.from(parts[2].slice(parts[2].indexOf('\r\n\r\n')+4,-2),'latin1');
      const text = gunzipSync(gzip).toString('utf8');
      assert(!/synthetic_private_api_key|CREDENTIAL-PLAIN|videoFile|access_token/.test(text));
      const row = {id:`file_${++nextId}`,createdTime:new Date(Date.now()+nextId).toISOString(),appProperties:metadata.appProperties};
      fakeDrive.set(row.id,{row,token,gzip,text}); payloads++;
      return route.fulfill({headers,json:row});
    }
    const id = url.pathname.split('/').at(-1);
    if (id === 'files') {
      assert.equal(url.searchParams.get('spaces'),'appDataFolder');
      const response = {headers,json:{files:all(token).map(r=>r.row)}};
      if (syncBarrier && token === 'Bearer cloud-A') {
        syncBarrier.push(() => route.fulfill(response));
        if (syncBarrier.length === 2) {
          const releases = syncBarrier; syncBarrier = null;
          await Promise.all(releases.map(release => release()));
        }
        return;
      }
      return route.fulfill(response);
    }
    const hit = fakeDrive.get(id);
    if (!hit || hit.token !== token) return route.fulfill({status:404,headers});
    if (method === 'DELETE') { fakeDrive.delete(id); return route.fulfill({status:204,headers}); }
    return route.fulfill({headers:{...headers,'content-type':'application/gzip'},body:hit.gzip});
  };
  const profile = async (p,s='A') => p.evaluate(s=>{window.__fakeGoogle=s;},s);
  const cloudContext = async () => {
    const [c,p] = await openContext(true);
    await c.route('https://accounts.google.com/gsi/client',route=>route.fulfill({contentType:'application/javascript',body:`window.google={accounts:{oauth2:{initTokenClient(config){if(config.client_id!=='synthetic-for-tests.apps.googleusercontent.com'||config.include_granted_scopes!==false||config.scope!=='https://www.googleapis.com/auth/drive.appdata openid email') throw Error('invalid scope');return {requestAccessToken(){queueMicrotask(()=>config.callback({access_token:'cloud-'+window.__fakeGoogle,expires_in:'3600',scope:'https://www.googleapis.com/auth/drive.appdata openid https://www.googleapis.com/auth/userinfo.email'}));}};}}}};`}));
    await c.route('https://openidconnect.googleapis.com/**',onDrive);
    await c.route('https://www.googleapis.com/**',onDrive);
    await c.route('**/cloud-config.js',route=>route.fulfill({contentType:'application/javascript',body:"export const GOOGLE_DRIVE_CLIENT_ID = 'synthetic-for-tests.apps.googleusercontent.com'"}));
    await p.reload();
    await profile(p);
    return [c,p];
  };
  const [a,pa] = await cloudContext(), [b,pb] = await cloudContext();
  const localMedia = path.join(fixtures,'test-wide.webm');
  const open = async p => {
    if (await p.locator('#settingsModal').evaluate(el=>el.classList.contains('hidden'))) await click(p,'btnOpenSettings');
    await p.locator('#settingsModal').waitFor({state:'visible'});
    if (!await p.locator('#cloudBox').evaluate(el=>el.open)) await p.locator('#cloudBox > summary').click();
  };
  const connect = async p => {
    await open(p);
    assert.equal(await p.locator('#cloudBox input[type=text]').count(),0);
    await click(p,'cloudConnect');
    await p.locator('#cloudUseLocal').waitFor({state:'visible'});
  };
  const chooseLocal = async p => {p.once('dialog',d=>d.accept()); await click(p,'cloudUseLocal'); await p.locator('#cloudStatus').getByText(/הגיבוי מעודכן/).waitFor();};
  const close = p => p.locator('#settingsModal [data-close-modal]').first().click();
  const editDrawer = async (p,text) => {
    if (!await p.locator('.cue-edit-area').first().isVisible()) await click(p,'btnToggleDrawer');
    const edit = p.locator('.cue-edit-area').first(); await edit.fill(text); await edit.blur();
  };
  const manual = async p => {await open(p); await click(p,'cloudSyncNow');};
  const settingsKey = 'meir_substudio_settings_free_v1';
  try {
    await pa.locator('#fileInputVideo').setInputFiles(localMedia);
    await check(pa,()=>document.querySelector('video').readyState>=2);
    await pa.locator('#fileInputSubs').setInputFiles({name:'cloud-demo.srt',mimeType:'text/plain',buffer:Buffer.from('1\n00:00:02,000 --> 00:00:03,000\nCloud starter.\n')});
    await check(pa,()=>document.querySelector('#cueCountBadge').textContent==='1');
    await pa.evaluate(key=>localStorage.setItem(key, JSON.stringify({modelscopeKeys:['synthetic_private_api_key'],modelscopeModel:'Qwen/Qwen2.5-7B-Instruct',crossCloudV182:true,localLast:true})),settingsKey);
    await pa.locator('#globalFontSize').fill('41');
    await pa.locator('#playbackRateSel').selectOption('1.25');
    await pa.locator('video').evaluate(v=>{v.currentTime=6.25;}); await check(pa,()=>!document.querySelector('video').seeking);
    await connect(pa); assert.equal(payloads,0,'no upload before explicit opt-in');
    await chooseLocal(pa);
    assert.equal(payloads,1);
    const uploaded = JSON.parse(all('Bearer cloud-A')[0].text);
    assert.equal(uploaded.project.globalStyle.fontSize,41);assert.equal(uploaded.media.currentTime,6.25);
    assert.equal(uploaded.settings.playbackRate,1.25);assert.equal(uploaded.settings.ai.localLast,true);
    await connect(pb);
    await shots(pb,'cloud-same-account-before-restore');
    await pb.locator('#cloudHeads button').first().click();
    pb.once('dialog',d=>d.accept());
    await click(pb,'cloudApplyRemote');
    await pb.locator('#cloudStatus').getByText(/הגיבוי מעודכן/).waitFor();
    assert.equal(await pb.locator('#globalFontSize').inputValue(),'41');
    assert.equal(await pb.locator('#playbackRateSel').inputValue(),'1.25');
    assert.equal(await pb.locator('#cueCountBadge').innerText(),'1');
    assert.equal(await pb.evaluate(key=>JSON.parse(localStorage.getItem(key)).crossCloudV182,settingsKey),false);
    await close(pb);
    assert.match(await pb.locator('#reconnectVideoName').innerText(),/test-wide\.webm.*00:06/);
    await pb.locator('#fileInputVideo').setInputFiles(localMedia);
    await check(pb,()=>document.querySelector('video').readyState>=2 && Math.abs(document.querySelector('video').currentTime-6.25)<.15);
    await close(pa); await editDrawer(pa,'online edit from A');
    await pa.waitForFunction(()=>document.querySelector('#cloudStatus').textContent.includes('הגיבוי מעודכן'),undefined,{timeout:20000});
    const onlineDeadline = Date.now()+19000;
    while (!all('Bearer cloud-A').some(r=>r.text.includes('online edit from A')) && Date.now()<onlineDeadline) await new Promise(r=>setTimeout(r,250));
    assert(all('Bearer cloud-A').some(r=>r.text.includes('online edit from A')),'online saved change syncs without pressing check');
    await b.setOffline(true);
    await editDrawer(pb,'offline edit from B');
    await b.setOffline(false);
    await manual(pb);
    await pb.locator('#cloudStatus').getByText(/שינויים נפרדים/).waitFor();
    assert.equal(await pb.locator('.cue-edit-area').first().inputValue(),'offline edit from B');
    assert(!all('Bearer cloud-A').some(r=>r.text.includes('offline edit from B')),'remote update does not trample or silently publish divergent local work');
    await shots(pb,'cloud-offline-conflict');
    await chooseLocal(pb);
    assert(all('Bearer cloud-A').some(r=>r.text.includes('offline edit from B')));
    await manual(pa);
    await pa.locator('#cloudChoices').waitFor({state:'visible'});
    assert.equal(await pa.locator('.cue-edit-area').first().inputValue(),'online edit from A');
    await pa.locator('#cloudHeads button').first().click();
    pa.once('dialog',d=>d.accept());
    await click(pa,'cloudApplyRemote');
    await pa.locator('#cloudStatus').getByText(/הגיבוי מעודכן/).waitFor();
    await close(pa); await close(pb);
    await editDrawer(pa,'simultaneous edit on A'); await editDrawer(pb,'simultaneous edit on B');
    // Hold both list responses at the same base, then let the Drive appends race.
    await open(pa); await open(pb);
    const beforeRace = payloads;
    syncBarrier = [];
    await Promise.all([click(pa,'cloudSyncNow'),click(pb,'cloudSyncNow')]);
    const raceDeadline = Date.now()+12000;
    while (payloads < beforeRace+2 && Date.now()<raceDeadline) await new Promise(r=>setTimeout(r,100));
    assert.equal(payloads,beforeRace+2);
    assert(all('Bearer cloud-A').some(r=>r.text.includes('simultaneous edit on A')));
    assert(all('Bearer cloud-A').some(r=>r.text.includes('simultaneous edit on B')));
    await manual(pb);
    await pb.locator('#cloudStatus').getByText(/שינויים נפרדים/).waitFor();
    assert.equal(await pb.locator('#cloudHeads button').count(),2);
    await shots(pb,'cloud-concurrent-conflict');
    const pendingHeads = all('Bearer cloud-A').filter(r=>r.text.includes('simultaneous edit on')).sort((a,b)=>Date.parse(b.row.createdTime)-Date.parse(a.row.createdTime));
    const positionA = pendingHeads.findIndex(r=>r.text.includes('simultaneous edit on A'));
    await pb.locator('#cloudHeads button').nth(positionA).click();
    await pb.locator('#cloudRemoteDiff').getByText(/simultaneous edit on A/).waitFor();
    assert.match(await pb.locator('#cloudRemoteDiff').innerText(), /simultaneous edit on B/);
    await shots(pb,'cloud-concurrent-review');
    pb.once('dialog',d=>d.accept());
    await click(pb,'cloudApplyRemote');
    await pb.locator('#cloudStatus').getByText(/הגיבוי מעודכן/).waitFor();
    assert.equal(await pb.locator('.cue-edit-area').first().inputValue(),'simultaneous edit on A');
    await pb.locator('#cloudRecovery summary').click();
    assert.equal(await pb.locator('#cloudRecoveryList article').count(),2,'existing and new local safety copies survive together');
    await profile(pb,'B'); pb.once('dialog',d=>d.accept()); await click(pb,'cloudSwitch');
    await pb.locator('#cloudStatus').getByText(/syntheticB@example.invalid/).waitFor();
    await pb.locator('#cloudUseLocal').waitFor({state:'visible'});
    assert.equal(await pb.locator('#cloudHeads button').count(),0);
    assert.equal(all('Bearer cloud-B').length,0,'switching accounts does not copy cached local data');
    assert(all('Bearer cloud-A').some(r=>r.text.includes('offline edit from B')));
    await shots(pb,'cloud-account-switch');
    await click(pb,'cloudDisconnect');
    assert.equal(await pb.locator('.cue-edit-area').first().inputValue(),'simultaneous edit on A');
    console.log('PASS mocked UI: minimal scopes, same-account project/settings/resume, ongoing upload, offline and simultaneous edit conflicts, local safety copies, account switch isolation, disconnect without losing local edits');
  } finally { await a.close();await b.close(); }
}
async function setupFirebaseBrowser(c,p,config) {
    p.on('dialog',d=>d.accept());
    await c.route('**/firebase-config.js',r=>r.fulfill({contentType:'text/javascript',body:`export const FIREBASE_CONFIG=${JSON.stringify(config)}` }));
    await c.route(/https:\/\/(?:firestore|securetoken|identitytoolkit)\.googleapis\.com\//,async r=>{
      const req=r.request(), url=new URL(req.url());
      const store = url.hostname === 'firestore.googleapis.com';
      const dest = store ? 'http://127.0.0.1:8087' : `http://127.0.0.1:9099/${url.hostname}`;
      const headers=Object.fromEntries(Object.entries(await req.allHeaders()).filter(([k])=>['content-type','authorization'].includes(k)));
      try {
        const response=await fetch(dest+url.pathname+url.search,{method:req.method(),headers,...(req.postData() ? {body:req.postData()} : {})});
        await r.fulfill({status:response.status,headers:{'access-control-allow-origin':'*'},contentType:'application/json',body:await response.text()});
      } catch { await r.abort().catch(()=>{}); }
    });
    await p.reload();
    await check(p,()=>document.querySelector('#fbSignIn').onsubmit);
}
async function openFirebaseSettings(p) {
    await click(p,'btnOpenSettings');
    if (!await p.locator('#fbBox').evaluate(n=>n.open)) await p.locator('#fbBox > summary').click();
}
async function loginFirebaseBrowser(p,who,pass) {
    if (!await p.locator('#fbPasswordOptions').evaluate(n=>n.open)) await p.locator('#fbPasswordOptions > summary').click();
    await p.locator('#fbEmail').fill(who.email);
    await p.locator('#fbPassword').fill(pass);
    await click(p,'fbSignInButton');
}

async function firebaseBrowser() {
  const {seed} = await import('./firebase-emulator.mjs');
  const {firebaseStore} = await import('../firebase-store.js');
  const {parseFirebase} = await import('../firebase-backup.js');
  const identity = await seed('active-test'), other = await seed('second-test');
  const config = {projectId:'demo-substudio',apiKey:'AIza000000000000000000000000000000000000'};
  const service = firebaseStore(config,identity.uid,identity.token,AbortSignal.timeout(110000),'http://127.0.0.1:8087');
  const pass = 'local-test-pass-only-2026';
  const setup = (c,p) => setupFirebaseBrowser(c,p,config);
  const openSettings = openFirebaseSettings;
  const closeSettings = p=>p.locator('#settingsModal [data-close-modal]').first().click();
  const login = (p,who) => loginFirebaseBrowser(p,who,pass);
  const sequence = n=>`${n+1}\n00:00:${String(n).padStart(2,'0')},000 --> 00:00:${String(n).padStart(2,'0')},900\nOrdinary English sample sentence ${n+1} for this test.`;
  const srt = Array.from({length:22},(_,i)=>sequence(i)).join('\n\n');
  const a = await aiPage({provider:'modelscope',modelscopeKeys:[dummy], rankedMode:true,crossCloudV182:false,autoFallback:false,modelOrder:[{provider:'modelscope',model:ms[0]}]});
  let release;
  try {
    await setup(a.c,a.p);
    await a.p.locator('#fileInputSubs').setInputFiles({name:'progress.srt',mimeType:'text/plain',buffer:Buffer.from(srt)});
    await check(a.p,()=>document.querySelector('#cueCountBadge').textContent==='22');
    await a.p.locator('#globalTextColor').fill('#a3e32b');
    await a.p.locator('#playerVolume').fill('29');
    await openSettings(a.p);
    await click(a.p,'btnSaveArchiveNow');
    await a.p.locator('#utilArchiveName').fill('Synthetic archive');
    await click(a.p,'btnUtilApply');
    await login(a.p,identity);
    await a.p.locator('#fbStatus').getByText(/אין עותק בחשבון/).waitFor({timeout:10000});
    assert.equal(await service.head(),null,'sign-in alone does not upload');
    await click(a.p,'fbSave');
    await a.p.locator('#fbStatus').getByText(/אישר את שמירת/).waitFor({timeout:12000});
    const first = await service.head();
    await closeSettings(a.p);
    // Hold the second real translation HTTP request open; no second group gets committed.
    let waiting = false;
    await a.c.route(`https://${msHost}/v1/chat/completions`, async r=>{
      const request=JSON.parse(r.request().postDataJSON().messages[1].content);
      if (request.translate_these_lines.some(row=>row.en.includes('sentence 21'))) {
        waiting = true;
        await new Promise(resolve=>{release=resolve;});
        return r.abort().catch(()=>{});
      }
      return r.fallback();
    });
    await click(a.p,'btnOpenAiModal');
    await a.p.locator('#aiInstructionsSection > summary').click();
    await a.p.locator('#aiBatchSize').selectOption('20');
    await click(a.p,'btnAiStartRun');
    const deadline=Date.now()+17000;
    let latest;
    while (Date.now()<deadline) {
      const head=await service.head();
      if (head.digest!==first.digest && waiting) {
        const text=await service.get(head);
        assert(!text.includes(dummy));
        const p=parseFirebase(text,['modelscope']);
        if (p.active.project.cues.filter(c=>c.aiTranslation).length===20) { latest=p; break; }
      }
      await new Promise(resolve=>setTimeout(resolve,125));
    }
    assert(latest && waiting,'first group saved during active translation while second provider request was pending');
    assert.equal(latest.active.project.cues[20].text,latest.active.project.cues[20].original);
    assert.equal(latest.active.settings.player.volume,.29);
    assert.equal(latest.active.project.globalStyle.color,'#a3e32b');
    assert.equal(latest.archives[0].name,'Synthetic archive');
    await shots(a.p,'firebase-confirmed-during-translation');
    release?.();
    // Closing the first page is the interruption. Reopen on a fresh profile and choose remote restore.
    await a.c.close();
    const b = await aiPage({provider:'modelscope',modelscopeKeys:[dummy],rankedMode:true,crossCloudV182:false,autoFallback:false,modelOrder:[{provider:'modelscope',model:ms[0]}]});
    try {
      await setup(b.c,b.p);
      await openSettings(b.p); await login(b.p,identity);
      await b.p.locator('#fbStatus').getByText(/יש עותק בענן/).waitFor({timeout:10000});
      assert.equal(await b.p.locator('#cueCountBadge').textContent(),'0');
      await click(b.p,'fbRestore');
      await b.p.locator('#fbStatus').getByText(/העותק שוחזר/).waitFor({timeout:12000});
      assert.equal(await b.p.locator('#cueCountBadge').textContent(),'22');
      assert.equal(await b.p.locator('#playerVolume').inputValue(),'29');
      assert.equal(await b.p.locator('#globalTextColor').inputValue(),'#a3e32b');
      assert.equal(await b.p.locator('#playingFile').isVisible(),false);
      const download=b.p.waitForEvent('download');
      await click(b.p,'fbRecovery');
      assert.match((await download).suggestedFilename(), /before-firebase-restore/);
      await shots(b.p,'firebase-restored-settings');
      // Only the untranslated group must be sent on resume.
      await closeSettings(b.p); await click(b.p,'btnOpenAiModal');
      await click(b.p,'btnAiResumeRun');
      await b.p.locator('#aiProgressLog').getByText(/תורגמו 2 שורות/).waitFor({timeout:12000});
      assert.equal(b.calls.length,1);
      assert.deepEqual(b.calls[0].payload.translate_these_lines.map(r=>r.en),['Ordinary English sample sentence 21 for this test.','Ordinary English sample sentence 22 for this test.']);
      await b.p.locator('#fbAiStatus').getByText(/אישר את שמירת/).waitFor({timeout:12000});
      await b.p.reload(); await check(b.p,()=>document.querySelector('#fbSignOut').onclick && !document.querySelector('#fbActions').hidden);
      await openSettings(b.p);
      await b.p.locator('#fbLast').getByText(/עותק אחרון שאומת/).waitFor();
      await click(b.p,'fbSignOut'); await login(b.p,other);
      await b.p.locator('#fbStatus').getByText(/משויך לחשבון Firebase אחר/).waitFor({timeout:10000});
      assert.equal(await b.p.locator('#cueCountBadge').textContent(),'22');
    } finally { await b.c.close(); }
  } finally { release?.(); await a.c.close(); }
  console.log('PASS actual browser Firebase app: explicit enable, settings and archive backup, committed first group during translation, new-device restore, resume only missing rows, refresh and same-browser account switch guard');
}

async function filenameAndKaraoke() {
  const [c,p]=await openContext(true);
  await p.setViewportSize({width:1100,height:930});
  try {
    const name='Demo Project - Episode 04 - A Complete Filename for Synthetic Video • דוגמת נגן.webm';
    const webm=await fs.readFile(path.join(fixtures,'test-wide.webm'));
    const style = (n,primary,align) => `Style: ${n},Liberation Sans,52,${primary},${primary},&H000D0718,&H80000000,-1,0,0,0,100,100,0,0,1,3,0,${align},18,18,28,1`;
    const fixture=`[Script Info]\nScriptType: v4.00+\nPlayResX: 960\nPlayResY: 408\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n${style('OP-Karaoke','&H00C254EF',8)}\n${style('OP English','&H004ED2FF',2)}\n${style('Default','&H00FFFFFF',2)}\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n` +
      [['Ho',405,30],['ra',475,37],['gyu',548,43]].map(([text,x,y],i)=>`Dialogue: ${i+1},0:00:00.10,0:00:03.50,OP-Karaoke,,0,0,0,,{\\pos(${x},${y})\\k20}${text}`).join('\n') +
      '\nDialogue: 0,0:00:00.10,0:00:03.50,OP English,HebLyric,0,0,0,,{\\k20}עיצוב השיר מהמקור\n';
    assert.equal(await p.locator('#playingFile').isVisible(),false);
    await p.locator('#fileInputSubs').setInputFiles({name:'Karaoke Source.ass',mimeType:'text/plain',buffer:Buffer.from(fixture)});
    await check(p,()=>document.querySelector('#cueCountBadge').textContent==='4');
    assert.equal(await p.locator('#playingFile').isVisible(),false);
    await p.locator('#fileInputVideo').setInputFiles({name,mimeType:'video/webm',buffer:webm});
    await check(p,()=>document.querySelector('video').readyState>=2);
    const seek = () => p.locator('video').evaluate(v=>{v.pause();v.currentTime=1.9;});
    await seek();
    await p.locator('#globalTextColor').fill('#3bffd8');
    const pixels = () => p.evaluate(()=>{
      const canvas=document.querySelector('.JASSUB:not(.ass-hidden) canvas');
      if (!canvas) return false;
      const {width:w,height:h}=canvas, data=canvas.getContext('2d').getImageData(0,0,w,h).data;
      let pinkUpper=0,pinkVertical=0,goldLower=0,turquoiseLower=0;
      for (let i=0;i<data.length;i+=4) {
        const x=(i/4)%w,y=Math.floor(i/(w*4));
        if (data[i+3]<190) continue;
        const near = (r,g,b) => Math.abs(r-data[i])<17 && Math.abs(g-data[i+1])<17 && Math.abs(b-data[i+2])<17;
        if (near(239,84,194)) { if (y<h*.32 && x>w*.32 && x<w*.68) pinkUpper++; if (y>h*.4) pinkVertical++; }
        if (y>h*.57 && near(255,210,78)) goldLower++;
        if (y>h*.57 && near(59,255,216)) turquoiseLower++;
      }
      const min = w < 450 ? 5 : 30;
      return {ok:pinkUpper>min && !pinkVertical && goldLower>min && !turquoiseLower,pinkUpper,pinkVertical,goldLower,turquoiseLower,w,h};
    });
    await p.waitForFunction(async()=>{
      const c=document.querySelector('.JASSUB:not(.ass-hidden) canvas');
      return c?.width>200 && c.getContext('2d').getImageData(0,0,c.width,c.height).data.some(v=>v>0);
    });
    let stable = false;
    for (let i=0;i<25 && !stable;i++) { stable = (await pixels()).ok; if (!stable) await p.waitForTimeout(110); }
    assert(stable,'source pink stays above, source gold stays below, custom turquoise does not replace the lyric');
    assert.equal(await p.locator('#playingFileName').textContent(),name);
    const a = await pixels();
    await p.locator('#globalFontSize').fill('53');
    await p.waitForTimeout(350);
    const b = await pixels();
    assert(b.ok && a.goldLower === b.goldLower, 'changing saved global font size does not change lower OP size');
    await p.locator('#toastContainer .toast').first().waitFor({state:'hidden',timeout:8000});
    await shots(p,'filename-and-authored-karaoke-desktop');
    await p.setViewportSize({width:390,height:830});
    await p.waitForTimeout(350);
    const mobile = await p.locator('#playingFileName').evaluate(el=>({fits:el.scrollWidth<=el.clientWidth+1,w:el.getBoundingClientRect().width,bounds:el.getBoundingClientRect().right<=window.innerWidth,full:el.title}));
    assert(mobile.fits && mobile.bounds && mobile.full===name);
    const mobilePixels = await pixels();
    await shots(p,'filename-and-authored-karaoke-mobile');
    assert(mobilePixels.ok,JSON.stringify(mobilePixels));
    await p.reload(); await check(p,()=>!document.querySelector('#playingFile').hidden);
    assert.equal(await p.locator('#playingFileName').textContent(),name);
    assert.equal(await p.locator('#globalTextColor').inputValue(),'#3bffd8');
    assert.equal(await p.locator('#globalFontSize').inputValue(),'53');
    assert.equal(await p.locator('#expCleanRomaji').isChecked(),false);
  } finally { await c.close(); }
  console.log('PASS filename/no-video/long mobile/reload with real JASSUB pixels; source upper karaoke layout and lower palette unaffected by global style');
}

async function firebaseGoogleBrowser() {
  assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST,'127.0.0.1:9099');
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST,'127.0.0.1:8087');
  const config = {projectId:'demo-substudio',apiKey:'AIza000000000000000000000000000000000000'};
  const accountEmail = `google-local-${Date.now()}@example.test`;
  const c = await browser.newContext({...flags,ignoreHTTPSErrors:true,serviceWorkers:'block'});
  await c.route('**/*',r=>r.request().url().startsWith(origin)?r.continue():r.abort());
  let p = await c.newPage(); await p.goto(origin);
  let mockCredential = false;
  const paths = [];
  c.on('request',r=>{ if (r.url().includes('127.0.0.1:9099')) paths.push(new URL(r.url()).pathname); });
  try {
    await c.route('http://127.0.0.1:9099/**',async r=>{
      const req = r.request(), url = new URL(req.url());
      const api = /^(?:\/identitytoolkit|\/securetoken)/.test(url.pathname);
      if (!api) return r.continue();
      const cors = {'access-control-allow-origin':'*','access-control-allow-methods':'POST,GET,OPTIONS','access-control-allow-headers':'content-type,x-client-version,x-firebase-gmpid,x-firebase-locale,x-firebase-client'};
      if (req.method() === 'OPTIONS') return r.fulfill({status:204,headers:cors});
      const response = await fetch(req.url(),{method:req.method(),headers:{'content-type':req.headers()['content-type']||'application/json'},...(req.postData()?{body:req.postData()}:{}),signal:AbortSignal.timeout(8000)});
      return r.fulfill({status:response.status,contentType:'application/json',headers:cors,body:await response.text()});
    });
    // The public SDK bridge loads its public GAPI scripts. Account selection
    // and Authorization data remain entirely inside the Auth emulator.
    await c.route('https://apis.google.com/**',r=>r.continue());
    await c.route('**/firebase-google.js',async r=>{
      const source = await fs.readFile(path.join(root,'firebase-google.js'),'utf8');
      let patched = "import {connectAuthEmulator} from './vendor/firebase/auth-popup.js';\n" + source.replace(
        'const auth = initializeAuth(app,{persistence:inMemoryPersistence});',
        "const auth = initializeAuth(app,{persistence:inMemoryPersistence});\n  connectAuthEmulator(auth,'http://127.0.0.1:9099',{disableWarnings:true});"
      );
      if (mockCredential) {
        const googleFixture = JSON.stringify({sub:'synthetic-'+accountEmail,email:accountEmail,email_verified:true});
        const raw = await fetch(`http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=${config.apiKey}`,{
          method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({requestUri:origin,postBody:new URLSearchParams({id_token:googleFixture,providerId:'google.com'}).toString(),returnSecureToken:true}),signal:AbortSignal.timeout(8000)
        });
        const result = await raw.json(); assert(raw.ok && result.idToken && result.localId);
        const token = {token:result.idToken,signInProvider:'google.com',claims:{email_verified:true},expirationTime:new Date(Date.now()+3600000).toISOString()};
        const user = {uid:result.localId,email:result.email,refreshToken:result.refreshToken};
        patched = patched.replace('await signInWithPopup(auth,provider,browserPopupRedirectResolver)',
          `({user:{...${JSON.stringify(user)},getIdTokenResult:async()=>(${JSON.stringify(token)})}})`);
      }
      await r.fulfill({status:200,contentType:'text/javascript',body:patched});
    });
    await c.route(url=>url.origin===origin && (url.pathname==='/' || url.pathname==='/index.html'),async r=> {
      const source = await fs.readFile(path.join(root,'index.html'),'utf8');
      return r.fulfill({contentType:'text/html',body:source.replace('frame-src ','frame-src http://127.0.0.1:9099/ ').replace('connect-src ','connect-src http://127.0.0.1:9099 ')});
    });
    await setupFirebaseBrowser(c,p,config);
    await openFirebaseSettings(p);
    await check(p,()=>!document.getElementById('fbGoogleSignIn').disabled);
    assert.equal(await p.locator('#cloudClientId').isVisible(),false);
    assert.equal(await p.locator('#fbEmail').isVisible(),false);
    await p.locator('#fbGoogleSignIn').evaluate(el=>el.scrollIntoView({block:'center'}));
    await shots(p,'firebase-google-signin-button');
    const nextPopup = c.waitForEvent('page',{timeout:18000});
    await click(p,'fbGoogleSignIn');
    const popup = await nextPopup;
    await popup.waitForURL(/127\.0\.0\.1:9099/, {timeout:18000});
    const popupQuery = new URL(popup.url()).searchParams;
    assert.equal(popupQuery.get('providerId'),'google.com');
    await popup.close();
    // The emulator chooser opened via the production SDK. The hosted relay
    // isn't a substitute for live Google consent; test identity handoff using
    // Firebase's alternate emulator credential mechanism in a fresh document.
    mockCredential = true;
    const old = p; p = await c.newPage(); p.on('dialog',d=>d.accept()); await p.goto(origin); await old.close();
    await check(p,()=>document.getElementById('fbSignIn').onsubmit);
    await openFirebaseSettings(p);
    await check(p,()=>!document.getElementById('fbGoogleSignIn').disabled);
    await click(p,'fbGoogleSignIn');
    await p.locator('#fbAccount').getByText(accountEmail).waitFor({timeout:25000});
    await p.locator('#fbStatus').getByText(/אין עותק בחשבון/).waitFor({timeout:15000});
    const uid = await p.locator('#fbUid').textContent();
    assert(uid && uid !== accountEmail);
    const session = await p.evaluate(()=>JSON.parse(sessionStorage.getItem('meir-substudio-firebase-session-v1')));
    assert.equal(JSON.parse(Buffer.from(session.account.token.split('.')[1],'base64url')).firebase.sign_in_provider,'google.com');
    await p.locator('#fileInputSubs').setInputFiles({name:'google-backup.srt',mimeType:'text/plain',buffer:Buffer.from('1\n00:00:01,000 --> 00:00:03,000\nSynthetic Google backup\n')});
    await click(p,'fbSave');
    await p.locator('#fbStatus').getByText(/אישר את שמירת/).waitFor({timeout:15000});
    await p.reload();
    await check(p,()=>document.getElementById('fbSignOut').onclick);
    await openFirebaseSettings(p);
    await p.locator('#fbLast').getByText(/עותק אחרון שאומת/).waitFor({timeout:15000});
    assert.equal(await p.locator('#fbUid').textContent(),uid);
    await p.locator('#fbUid').evaluate(el=>el.scrollIntoView({block:'center'}));
    await shots(p,'firebase-google-signed-in');
    await click(p,'fbSignOut');
    await p.locator('#fbGoogleSignIn').waitFor({state:'visible',timeout:5000});
    console.log('PASS actual SDK Google chooser opens in Chrome; emulator Google-identity credential bridge, explicit Firestore backup, same UID session and logout');
  } catch (error) {
    console.error('Google test status:',await p.locator('#fbStatus').textContent().catch(()=>''),paths);
    throw error;
  } finally { await c.close(); }
}

async function firebaseAdminBrowser() {
  assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST,'127.0.0.1:9099');
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST,'127.0.0.1:8087');
  const {seedLocalGoogle,publishLocalRules,originalRules,approvedEmails} = await import('./firebase-admin-fixture.mjs');
  const {initializeApp,deleteApp} = await import('firebase-admin/app');
  const {getFirestore} = await import('firebase-admin/firestore');
  const {firebaseStore} = await import('../firebase-store.js');
  const projectId = 'demo-substudio';
  const config = {projectId,apiKey:'AIza000000000000000000000000000000000000'};
  const a = initializeApp({projectId});
  const synthetic = ['fixture-admin-one@example.test','fixture-admin-two@example.test'];
  const uiRules = approvedEmails.reduce((rules,email,index)=>rules.replace(email,synthetic[index]),originalRules);
  await publishLocalRules(uiRules);
  const db = getFirestore(a);
  const [operator,alternate,user] = await Promise.all([...synthetic,'fixture-regular@example.test'].map(email=>seedLocalGoogle(email,origin)));
  const bridge = (ctx,account) => ctx.route('**/firebase-google.js',r=>r.fulfill({contentType:'text/javascript',
    body:`export const createFirebaseGoogleSignin = () => async () => (${JSON.stringify(account)});`
  }));
  const store = (acct,uid=acct.uid) => firebaseStore(config,uid,acct.token,AbortSignal.timeout(100000),'http://127.0.0.1:8087');
  const label = (p,id,pattern) => p.locator('#'+id).getByText(pattern).waitFor({timeout:10000});
  const visible = (p,id) => p.locator('#'+id).waitFor({state:'visible',timeout:10000});
  const openIsolated = () => openContext(false,false,{serviceWorkers:'block'});
  const [c,p] = await openIsolated();
  const [member,m] = await openIsolated();
  const [guest,g] = await openIsolated();
  const [other,q] = await openIsolated();
  try {
    await Promise.all([[c,operator],[member,user],[other,alternate]].map(([browser,who])=>bridge(browser,who)));
    await Promise.all([[c,p],[member,m],[guest,g],[other,q]].map(([browser,page])=>setupFirebaseBrowser(browser,page,config)));
    await Promise.all([p,m,g,q].map(openFirebaseSettings));
    const loginGoogle = async page => {
      await check(page,()=>!document.getElementById('fbGoogleSignIn').disabled);
      const result = page.waitForResponse(r=>r.url().endsWith('/documents:batchGet'));
      await click(page,'fbGoogleSignIn');
      return result;
    };
    const statuses = await Promise.all([p,q,m].map(loginGoogle));
    assert.deepEqual(statuses.map(r=>r.status()),[200,200,403]);
    await visible(q,'fbAdminBox');
    await label(m,'fbStatus',/אין עותק בחשבון/);
    assert.equal(await m.locator('#fbUid').textContent(),user.uid);
    assert.equal(await m.locator('#fbAdminBox').isVisible(),false);
    await m.locator('#fileInputSubs').setInputFiles({name:'private-example.srt',mimeType:'text/plain',buffer:Buffer.from('1\n00:00:01,000 --> 00:00:03,000\nSynthetic private subtitle\n')});
    await click(m,'fbSave');
    await label(m,'fbStatus',/אישר את שמירת/);
    const original = await store(user).head();
    await visible(p,'fbAdminBox');
    await p.locator('#fbAdminBox > summary').click();
    await label(p,'fbAdminStatus',/הרשאת הניהול נבדקה/);
    await visible(p,'fbAdminControls');
    await p.locator('#fbAdminUid').fill(user.uid);
    await click(p,'fbAdminLookup');
    await label(p,'fbAdminAccessStatus',/לא מוגדר חריג/);
    await click(p,'fbAdminApprove');
    await label(p,'fbAdminAccessStatus',/נמצא אישור מפורש/);
    await p.locator('#fbAdminRequire').check();
    await click(p,'fbAdminSavePolicy');
    await label(p,'fbAdminStatus',/אישר את המדיניות/);
    await p.locator('#fbAdminPreset').selectOption('april');
    await p.locator('#fbAdminBatch').selectOption('20');
    await p.locator('#fbAdminFollow').uncheck();
    await click(p,'fbAdminSaveDefaults');
    await label(p,'fbAdminStatus',/אישר את פרסום התבנית/);
    await p.locator('#fbAdminDefaultsTitle').scrollIntoViewIfNeeded();
    await shots(p,'firebase-admin-desktop');
    await p.setViewportSize({width:390,height:820});
    await p.locator('#fbAdminAccessTitle').scrollIntoViewIfNeeded();
    assert(await p.locator('#fbAdminUid').evaluate(n => n.getBoundingClientRect().right <= window.innerWidth));
    await shots(p,'firebase-admin-mobile');
    await assert.rejects(store(operator,user.uid).head(),e=>e.status===403);
    await click(p,'fbAdminSuspend');
    await label(p,'fbAdminAccessStatus',/מושעית/);
    await click(m,'fbCheck');
    await label(m,'fbStatus',/הגישה לגיבוי Firebase מושעית/);
    assert.equal(await m.locator('#cueCountBadge').textContent(),'1');
    assert.equal(await m.locator('#fbRestore').isDisabled(),true);
    await click(p,'fbAdminApprove');
    await label(p,'fbAdminAccessStatus',/נמצא אישור מפורש/);
    await click(m,'fbCheck');
    await label(m,'fbStatus',/יש עותק בענן/);
    assert.equal((await store(user).head()).digest,original.digest);
    assert.equal(await g.locator('#expAssTypography').inputValue(),'custom');
    await g.locator('#fbSharedBox > summary').click();
    await click(g,'fbSharedCheck');
    await label(g,'fbSharedStatus',/תבנית אפריל/);
    assert.equal(await g.locator('#expAssTypography').inputValue(),'custom','preview does not apply');
    await click(g,'fbSharedApply');
    await label(g,'fbSharedStatus',/התבנית הוחלה/);
    assert.equal(await g.locator('#expAssTypography').inputValue(),'april');
    assert.equal(await g.locator('#aiBatchSize').inputValue(),'20');
    assert.equal(await g.locator('#btnDrawerAutoFollow').evaluate(n=>n.classList.contains('active-soft')),false);
    await publishLocalRules(uiRules.replace(`'${synthetic[0]}'`,"'revoked-fixture@example.test'"));
    await click(p,'fbAdminRefresh');
    await p.locator('#fbAdminBox').waitFor({state:'hidden',timeout:10000});
    await visible(q,'fbAdminBox');
    console.log('PASS desktop/mobile: both synthetic Google admins, nonadmin hidden, backup access controls, opt-in defaults and rule revocation');
  } finally {
    await Promise.all([c.close(),member.close(),guest.close(),other.close()]);
    await publishLocalRules(originalRules);
    await db.doc('meirSubStudioConfigV1/backupPolicy').delete();
    await db.doc('meirSubStudioConfigV1/sharedDefaults').delete();
    await db.terminate(); await deleteApp(a);
  }
}

async function audioQuality() {
  if (!process.env.FFMPEG_CORE_DIR) throw new Error('Set FFMPEG_CORE_DIR for the real FFmpeg WASM test.');
  const [c,p] = await openContext();
  try {
    await p.evaluate(()=>{
      const make=URL.createObjectURL;
      window.__testBlobs=new Map();
      URL.createObjectURL=function(blob){const url=make.call(URL,blob);window.__testBlobs.set(url,blob.size);return url;};
    });
    await p.locator('#fileInputVideo').setInputFiles(path.join(fixtures,'local-audio-quality.mkv'));
    await p.locator('#mediaQualityStatus').getByText(/960×408/).waitFor({timeout:12000});
    const video = await p.locator('#videoPlayer').evaluate(async v=>({src:v.currentSrc,w:v.videoWidth,h:v.videoHeight})).catch(()=>null);
    assert(video?.src.startsWith('blob:') && video.w===960 && video.h===408);
    assert.equal(await p.locator('#videoPlayer').evaluate(v=>window.__testBlobs.get(v.currentSrc)),(await fs.stat(path.join(fixtures,'local-audio-quality.mkv'))).size);
    const audio = await p.evaluate(async () => {
      const {prepareAudioPreview} = await import('/mkv-exporter.js');
      const buf = await (await fetch('/tests/fixtures/local-audio-quality.mkv')).arrayBuffer();
      const file = new File([buf],'local-audio-quality.mkv');
      const ctrl = AbortSignal.timeout(80000);
      const tags = async (result) => {
        const bytes = new Uint8Array(await result.blob.arrayBuffer());
        const href=URL.createObjectURL(result.blob);
        try {
          const media = new Audio(); media.preload='metadata';
          const done = new Promise((resolve,reject)=>{media.onloadedmetadata=()=>resolve(media.duration);media.onerror=()=>reject(new Error('Chromium did not open alternate audio'));});
          media.src=href;
          return {...result,blob:undefined,magic:String.fromCharCode(...bytes.slice(0,4)),duration:await done,
            // FLAC STREAMINFO: sample rate is 20 bits, then channels-1 (3 bits), then sample width-1 (5 bits).
            flac:result.mode==='flac'?{rate:(bytes[18]<<12)|(bytes[19]<<4)|(bytes[20]>>4),channels:((bytes[20]>>1)&7)+1,bits:(((bytes[20]&1)<<4)|(bytes[21]>>4))+1}:null};
        } finally {URL.revokeObjectURL(href);}
      };
      const copied = await tags(await prepareAudioPreview(file,0,null,ctrl,mime=>mime.startsWith('audio/ogg') || mime==='audio/flac'));
      const flac = await tags(await prepareAudioPreview(file,1,null,ctrl,mime=>mime==='audio/flac'));
      return {copied,flac};
    });
    assert.equal(audio.copied.magic,audio.copied.mode==='copy'?'OggS':'fLaC');
    assert.equal(audio.copied.channels,1); assert.equal(audio.copied.sampleRate,48000);
    assert.equal(audio.flac.mode,'flac'); assert.equal(audio.flac.magic,'fLaC');
    assert.deepEqual(audio.flac.flac,{rate:44100,channels:6,bits:24});
    assert(audio.copied.duration>2.8 && audio.flac.duration>2.8);
    await p.locator('#mediaQualityStatus').scrollIntoViewIfNeeded();
    await shots(p,'native-video-quality');
    console.log('PASS original video Blob and 960×408 decode, original mono 48 kHz audio and synchronized 44.1 kHz six-channel 24-bit FLAC playback in real Chrome');
  } finally { await c.close(); }
}

async function stableVideoViewport() {
  for (const [name, viewport] of [['desktop', {width: 1440, height: 950}], ['mobile', {width: 390, height: 844}]]) {
    const mobile = name === 'mobile';
    const context = await browser.newContext({...flags, viewport, isMobile: mobile, hasTouch: mobile});
    try {
      await context.route('**/*', (r) => r.request().url().startsWith(origin) ? r.continue() : r.abort());
      const p = await context.newPage();
      watch(p);
      await p.goto(origin);
      await check(p, () => document.getElementById('btnFullscreen').onclick);
      const video = p.locator('#videoPlayer');
      const dimensions = () => p.evaluate(() => {
        const stage = document.getElementById('videoStage'), video = document.getElementById('videoPlayer');
        const read = (el) => { const { x, y, width, height } = el.getBoundingClientRect(); return [x + scrollX, y + scrollY, width, height]; };
        const bounds = read(video);
        const scale = Math.min(bounds[2] / video.videoWidth, bounds[3] / video.videoHeight);
        const w = video.videoWidth * scale, h = video.videoHeight * scale;
        const picture = [bounds[0] + (bounds[2]-w)/2, bounds[1] + (bounds[3]-h)/2, w, h];
        return {stage: read(stage), video: bounds, picture, fit: getComputedStyle(video).objectFit};
      });
      const load = (id, file) => p.locator('#' + id).setInputFiles(path.join(fixtures, file));
      await load('fileInputVideo', 'test-wide.webm');
      await check(p, () => document.getElementById('videoPlayer').readyState >= 2 && document.fonts.status === 'loaded');
      const noTrack = await dimensions();
      assert.equal(noTrack.fit, 'contain');
      assert(noTrack.picture[2] > 0 && noTrack.picture[3] > 0);
      for (const kind of ['srt', 'ass']) {
        await load('fileInputSubs', `hits.${kind}`);
        const painted = () => {
          const wrapper = document.querySelector('.JASSUB:not(.ass-hidden)');
          const canvas = wrapper?.querySelector('canvas');
          if (canvas?.width && canvas?.height && canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data.some((v,i) => i % 4 === 3 && v > 100)) return true;
          return false;
        };
        await video.evaluate((v) => { v.currentTime = 4; });
        await check(p, painted);
        const loaded = await dimensions();
        for (const field of ['stage', 'video', 'picture']) assert.deepEqual(loaded[field].slice(2), noTrack[field].slice(2), `${name} size after ${kind} loaded`);
        if (kind === 'srt') {
          await p.locator('#toastContainer .toast').first().waitFor({state:'hidden',timeout:6000});
          await shots(p, `viewport-${name}-with-captions`);
        }
        await click(p, 'btnPlayPause');
        const before = await video.evaluate(v => v.currentTime);
        await click(p, 'btnToggleSubVisible');
        await check(p, () => !document.getElementById('videoPlayer').paused && !document.querySelector('.JASSUB:not(.ass-hidden), #activeSubDisplay:not(.hidden)'));
        assert.deepEqual(await dimensions(), loaded, `${name} ${kind} toggle off during playback`);
        if (kind === 'srt') await shots(p, `viewport-${name}-without-captions`);
        await click(p, 'btnToggleSubVisible');
        await check(p, painted);
        await p.waitForFunction(time => { const v = document.getElementById('videoPlayer'); return !v.paused && v.currentTime > time + .2; }, before);
        assert.deepEqual(await dimensions(), loaded, `${name} ${kind} toggle on during playback`);
        await video.evaluate(v => { v.currentTime = 14; });
        await check(p, () => document.getElementById('subtitleStylePreviewStatus').textContent.startsWith('אין כתובית'));
        assert.deepEqual(await dimensions(), loaded, `${name} ${kind} gap during playback`);
        await click(p, 'btnPlayPause');
      }
      console.log('PASS fixed player/picture bounds on', name, noTrack);
    } finally { await context.close(); }
  }
}

async function japaneseAudioPlayback() {
  if (!process.env.FFMPEG_CORE_DIR) throw new Error('Set FFMPEG_CORE_DIR to test real audio playback.');
  const [c,p] = await openContext(true);
  try {
    const value = () => p.locator('#audioTrackSelect').inputValue();
    const stars = () => p.locator('#audioTrackSelect option').allTextContents().then(a => a.filter(x => x.includes('★')));
    const load = name => p.locator('#fileInputVideo').setInputFiles(path.join(fixtures,name));
    await load('audio-japanese-preferred.mkv');
    await p.locator('#mediaTrackStatus').getByText(/רצועה פעילה: 2. יפנית/).waitFor({timeout:22000});
    assert.equal(await value(),'1');
    assert.deepEqual(await stars(),['2. יפנית ★ · מועדפת']);
    await click(p,'btnPlayPause');
    await check(p, () => {
      const v=document.getElementById('videoPlayer'), a=document.getElementById('previewAudio');
      return v.muted && !v.paused && a.currentTime > .14 && !a.paused && Math.abs(v.currentTime-a.currentTime)<.28;
    });
    await shots(p,'audio-japanese-preferred');
    await click(p,'btnPlayPause');
    await p.locator('#audioTrackSelect').selectOption('0');
    await p.locator('#mediaTrackStatus').getByText(/רצועה פעילה: 1. אנגלית/).waitFor({timeout:22000});
    assert.equal(await value(),'0');
    assert.deepEqual(await stars(),['2. יפנית ★ · מועדפת']);
    await p.waitForFunction(()=>JSON.parse(localStorage.getItem('meir_substudio_position_v1'))?.preferences?.audio?.lang==='eng');
    await p.reload();
    await p.locator('#mediaTrackStatus').getByText(/רצועה פעילה: 1. אנגלית/).waitFor({timeout:22000});
    assert.equal(await value(),'0','manual choice remains after reopening same file');
    await load('audio-container-default.mkv');
    await p.locator('#audioTrackSelect option').getByText(/צרפתית|FRA/).waitFor({state:'attached'});
    await check(p,()=>document.querySelector('video').readyState>=2);
    assert.equal(await value(),'original');
    assert.deepEqual(await stars(),['1. אנגלית ★']);
    await click(p,'btnPlayPause');
    await check(p,()=>{const v=document.querySelector('video'),a=document.getElementById('previewAudio');return !v.paused && !v.muted && v.currentTime > .15 && !a.getAttribute('src');});
    console.log('PASS real Japanese track autoplay preference with English container default, Japanese star, manual English and reload, non-Japanese container fallback');
  } finally { await c.close(); }
}

async function completeHeader() {
  const [c,p] = await openContext();
  try {
    const videoName = 'Synthetic-long-video-name--' + 'FallSeason_Demo01_'.repeat(7) + '.webm';
    const subName = 'כתוביות בדיקה ארוכות במיוחד ' + 'מילה נוספת '.repeat(10) + '.srt';
    await p.locator('#fileInputVideo').setInputFiles({name:videoName,mimeType:'video/webm',buffer:await fs.readFile(path.join(fixtures,'test-wide.webm'))});
    await p.locator('#fileInputSubs').setInputFiles({name:subName,mimeType:'text/plain',buffer:await fs.readFile(path.join(fixtures,'hits.srt'))});
    await p.waitForFunction((name) => document.getElementById('projectStatusSub').textContent.includes(name),subName);
    await p.locator('#toastContainer .toast').first().waitFor({state:'hidden',timeout:6000});
    for (const [name,width,height] of [['desktop',1440,950],['mobile',390,844],['small-mobile',320,720]]) {
      await p.setViewportSize({width,height});
      await p.evaluate(()=>scrollTo(0,0));
      const state=await p.locator('.top-header').evaluate(header=>{
        const title=header.querySelector('.brand-title'), line=header.querySelector('.brand-sub');
        const buttons=[...header.querySelectorAll('button')];
        const fits=(r)=>r.left>=0 && r.right<=document.documentElement.clientWidth+1 && r.top>=-1 && r.bottom<=innerHeight+1;
        const range=document.createRange(); range.selectNodeContents(line);
        const textRects=[...range.getClientRects()];
        const own=line.getBoundingClientRect();
        return { complete:textRects.every(r=>fits(r)&&r.left>=own.left-1&&r.right<=own.right+1&&r.top>=own.top-1&&r.bottom<=own.bottom+1),
          title:fits(title.getBoundingClientRect()), status:line.textContent,
          actions:buttons.every(b=>{const r=b.getBoundingClientRect(); return fits(r) && b.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));}), count:buttons.length };
      });
      assert(state.complete && state.title && state.actions && state.count===8 && state.status.includes(videoName) && state.status.includes(subName), JSON.stringify(state));
      await p.locator('.top-header').screenshot({path:path.join(out,`header-${name}.png`)});
    }
    console.log('PASS complete mixed-direction long filenames and all 8 header controls at desktop, 390px and 320px');
  } finally { await c.close(); }
}

async function cloudSetupStates() {
  const [c,p] = await openContext();
  try {
    let oauth = '';
    await c.route('https://accounts.google.com/gsi/client',r=>r.fulfill({contentType:'application/javascript',body:`window.google={accounts:{oauth2:{initTokenClient(config){window.__legacyId=config.client_id;return {requestAccessToken(){config.callback({error:'access_denied'});}};}}}};`}));
    await openFirebaseSettings(p);
    await p.locator('#cloudBox > summary').click();
    assert.match(await p.locator('#fbStatus').innerText(),/לא הוגדר/);
    assert.match(await p.locator('#cloudStatus').innerText(),/לא הופעל/);
    assert.equal(await p.locator('#cloudBox input').count(),0);
    assert.equal(await p.locator('#cloudConnect').isVisible(),false);
    await p.evaluate(async()=>{const {saveCloudLocal}=await import('/storage-db.js'); await saveCloudLocal({clientId:'legacy-qa.apps.googleusercontent.com'});});
    await p.reload(); await openFirebaseSettings(p);
    await p.locator('#cloudBox > summary').click();
    await click(p,'cloudConnect');
    oauth = await p.evaluate(()=>window.__legacyId);
    assert.equal(oauth,'legacy-qa.apps.googleusercontent.com');
    assert.equal(await p.locator('#cloudBox input').count(),0);
    console.log('PASS truthful unconfigured UI, no visitor ID field, preserved legacy Drive client without re-entry');
  } finally { await c.close(); }
}

async function directProviders() {
  const [c,p] = await openContext(false, false, {viewport:{width:1440,height:1000},serviceWorkers:'block'});
  const calls=[], dialogs=[];
  const gem='generativelanguage.googleapis.com', groq='api.groq.com';
  const fake={gemini:'AQ.fixture_only_not_real.7926',groq:'gsk_synthetic_qa_only_9834'};
  let deny=true, failGemini=false, rejectGroq=false, authGemini=false;
  const demo=['אם מאיה תתקשר,','תגיד לה שאנחנו בדרך. היעד: השער הכחול.','קלי קלות, נכון?',
    'כן, בטח. אנחנו עדיין חייבים לנועם 20 דולר.','מאיה: רגע! זה היה שער 7 או שער 11?'];
  await c.route(/^https:\/\/(generativelanguage\.googleapis\.com|api\.groq\.com)\//,async r=>{
    const q=r.request(), host=new URL(q.url()).hostname;
    assert.equal(q.method(),'POST');
    const body=q.postDataJSON();
    const sample=JSON.parse(host===gem ? body.contents[0].parts[0].text : body.messages[1].content).translate_these_lines;
    const h=q.headers();
    if(host===gem){assert.equal(h['x-goog-api-key'],fake.gemini);assert.equal(h.authorization,undefined);}
    else {assert.equal(h.authorization,`Bearer ${fake.groq}`);assert.equal(h['x-goog-api-key'],undefined);}
    calls.push({host,sample});
    if(rejectGroq&&host===groq)return r.fulfill({status:401,json:{error:{message:'Invalid API key',code:'invalid_api_key'}}});
    if(authGemini&&host===gem)return r.fulfill({status:401,json:{error:{status:'UNAUTHENTICATED',message:'Never echo '+fake.gemini,details:[{reason:'ACCESS_TOKEN_TYPE_UNSUPPORTED'}]}}});
    if(failGemini&&host===gem)return r.fulfill({status:429,json:{error:{status:'RESOURCE_EXHAUSTED',message:'daily quota'}}});
    const content=JSON.stringify(sample.map(({i,en})=>({i,he:en.includes('Piece of cake')&&!en.includes('right')?'קלי קלות, יאללה!':demo[i]})));
    return r.fulfill({json:host===gem?{candidates:[{finishReason:'STOP',content:{parts:[{text:content}]}}]}
      :{choices:[{finish_reason:'stop',message:{content}}]}});
  });
  p.on('dialog',d=>{const text=d.message();dialogs.push(text);return deny&&text.includes('גם ל-')?d.dismiss():d.accept();});
  const add=async(provider,id)=>{
    await p.locator('#aiProviderQuick').selectOption(provider);
    await p.locator('#'+id).fill(fake[provider]);
    await click(p,'btnSaveSettings');
    assert.match(await p.locator('#aiCredentialStatus').innerText(),/אשר/);
    await p.locator('#aiDirectFreeConfirm').check(); await click(p,'btnSaveSettings');
    assert.equal(await p.locator('#'+id).inputValue(),'');
    assert.equal(await p.locator('.ai-credential-mask').textContent(),`••••${fake[provider].slice(-4)}`);
  };
  try {
    await p.locator('#fileInputSubs').setInputFiles(path.join(fixtures,'provider-evaluation.srt'));
    await check(p,()=>document.querySelector('#cueCountBadge').textContent==='5');
    await click(p,'btnOpenAiModal');
    await p.locator('#aiProviderQuick').selectOption('gemini');
    await p.locator('#aiProviderQuick').scrollIntoViewIfNeeded();
    await shots(p,'SubStudio-1.8.38-Gemini-setup');
    await p.locator('#setGeminiKey').fill('AQ.invalid has spaces.1234');
    await p.locator('#aiDirectFreeConfirm').check();
    await click(p,'btnSaveSettings');
    assert.match(await p.locator('#aiCredentialStatus').textContent(), /פורמט.*לא נשלחה בדיקה/);
    assert.equal(calls.length, 0);
    await add('gemini','setGeminiKey');
    assert.equal(calls.length, 0);
    assert.match(await p.locator('#aiCredentialStatus').textContent(), /נשמר בדפדפן.*עדיין לא בדק/);
    await click(p,'btnQuickAiTest');
    await check(p,()=>document.querySelector('#aiQuickResult').dataset.state==='passed');
    await add('groq','setGroqKey'); await click(p,'btnQuickAiTest');
    await check(p,()=>document.querySelector('#aiQuickResult').dataset.state==='passed');
    await shots(p,'SubStudio-1.8.38-GroqCloud-simulated');
    assert.deepEqual(calls.map(x=>x.host),[gem,groq]);
    fake.groq = 'gsk_synthetic_replacement_6927';
    await add('groq','setGroqKey');
    assert.equal(await p.locator('.ai-credential-mask').count(),1);
    assert.equal(await p.locator('[data-cred-action=activate]').count(),0);
    assert.match(await p.locator('#btnSaveSettings').innerText(),/החלף/);
    rejectGroq=true; await click(p,'btnQuickAiTest');
    await check(p,()=>document.querySelector('#aiQuickResult').dataset.state==='failed');
    assert.deepEqual(calls.map(x=>x.host),[gem,groq,groq]);
    rejectGroq=false; await click(p,'btnQuickAiTest');
    await check(p,()=>document.querySelector('#aiQuickResult').dataset.state==='passed');
    await shots(p,'SubStudio-1.8.38-GroqCloud-single-key-simulated');
    const beforeRun = calls.length;
    assert.equal(await p.evaluate(()=>/"(?:gemini|groq)Keys?"/.test(localStorage.getItem('meir_substudio_settings_free_v1'))),false);
    await p.evaluate(async()=>{const m=await import('/translator-engine.js?v=1.8.49');
      m.saveAiSettings({provider:'gemini',rankedMode:true,autoFallback:true,crossCloudV182:false,modelOrder:[
        {provider:'gemini',model:m.AI_MODELS.gemini[0]},{provider:'gemini',model:m.AI_MODELS.gemini[1]},{provider:'groq',model:m.AI_MODELS.groq[0]}]});
      document.querySelector('#aiGlossaryInput').value='Maya = מאיה\nNoam = נועם\nBlue Gate = השער הכחול\nGate = שער';
    });
    await p.locator('#aiProviderQuick').selectOption('gemini');
    // Gemini is the primary route and is pre-approved; GroqCloud waits for
    // an explicit per-run approval, so a Gemini quota stop sends it nothing.
    assert.equal(await p.locator('[data-approval-provider="gemini"]').isChecked(),true);
    assert.equal(await p.locator('[data-approval-provider="groq"]').isChecked(),false);
    failGemini=true; await click(p,'btnAiStartRun');
    await check(p,()=>!document.querySelector('#btnAiResumeRun').disabled&&document.querySelector('#aiProgressLog').textContent.includes('HTTP 429'));
    assert.deepEqual(calls.slice(beforeRun).map(x=>x.host),[gem]);
    assert.equal(dialogs.length,0);
    // Approving GroqCloud once lets the resume go straight there: Gemini's
    // quota failure is remembered, so it is not blindly retried.
    await p.locator('[data-approval-provider="groq"]').check();
    await click(p,'btnAiResumeRun');
    await check(p,()=>document.querySelector('#aiProgressLog').textContent.includes('תורגמו 5 שורות'));
    assert.deepEqual(calls.slice(beforeRun + 1).map(x=>x.host),[groq]);
    assert.equal(calls.at(-1).sample.length,5);
    await p.locator('#aiProgressBox').scrollIntoViewIfNeeded();
    await shots(p,'SubStudio-1.8.38-translation-simulated');
    await p.reload(); await check(p,()=>document.querySelector('#cueCountBadge').textContent==='5');
    await click(p,'btnOpenAiModal'); await p.locator('#aiProviderQuick').selectOption('gemini');
    assert.equal(await p.locator('#btnQuickAiTest').isDisabled(),false);
    assert.equal(await p.locator('.ai-credential-mask').textContent(), '••••7926');
    assert.equal(await p.locator('#setGeminiKey').inputValue(), '');
    assert.match(await p.locator('#aiAccessBadge').textContent(), /מפתח שמור בדפדפן/);
    await p.locator('#setGeminiKeyGroup').scrollIntoViewIfNeeded();
    await shots(p,'SubStudio-1.8.41-Gemini-local-key');
    authGemini=true;
    await click(p,'btnQuickAiTest');
    await check(p,()=>document.querySelector('#aiQuickResult').dataset.state==='failed');
    const diagnosis = await p.locator('#aiQuickResult').textContent();
    assert.match(diagnosis, /HTTP 401.*Google דחה את סוג האימות.*המפתח השמור לא נמחק/);
    assert.doesNotMatch(diagnosis, /Never echo|fixture_only_not_real/);
    assert.equal(await p.locator('.ai-credential-mask').count(),1);
    await p.locator('#aiProviderQuick').selectOption('groq');
    assert.equal(await p.locator('#btnQuickAiTest').isDisabled(),false,'groq key persists locally across reload');
    assert.equal(await p.locator('.ai-credential-mask').count(),1);
    await p.locator('#aiProviderQuick').selectOption('gemini');
    await p.locator('[data-cred-action=remove]').click();
    assert.equal(await p.locator('#btnQuickAiTest').isDisabled(),true);
    await p.reload(); await click(p,'btnOpenAiModal');
    assert.equal(await p.locator('.ai-credential-mask').count(),0);
    assert.equal(await p.locator('#btnQuickAiTest').isDisabled(),true);
    console.log('PASS browser Direct Gemini/GroqCloud: dotted Gemini key locally retained/reused/revoked, Groq locally retained, local versus Google errors distinguished, no fallback after denial, no same-provider model rotation on quota, per-run approval, complete mock translation, reload checkpoint');
  } finally {await c.close();}
}
async function modelPromotion() {
  const settingsKey = 'meir_substudio_settings_free_v1';
  for (const [width, height] of [[1365, 810], [390, 844]]) {
    const mobile = width < 500;
    const [c, p] = await openContext(false, mobile, { viewport: { width, height }, serviceWorkers: 'block' });
    try {
      const openOrder = async () => {
        await click(p, 'btnOpenAiModal');
        await p.locator('[data-ai-jump="aiFallbackSection"]').click();
        await p.locator('#aiOrderTitle').evaluate((el) => el.scrollIntoView({ block: 'start', behavior: 'instant' }));
      };
      const rows = p.locator('#aiOrderList > li');
      const keys = () => rows.evaluateAll((items) => items.map((item) => item.dataset.orderKey));
      const chooser = (i) => rows.nth(i).getByRole('checkbox');
      const action = (i, name) => rows.nth(i).locator(`[data-order-action="${name}"]`);
      const settings = () => p.evaluate((key) => JSON.parse(localStorage.getItem(key)), settingsKey);
      const bulk = p.locator('#btnAiOrderToTop');
      const clear = p.locator('#btnAiOrderClearSelection');
      const status = p.locator('#aiOrderStatus');
      const chainFirst = p.locator('#aiChainPreview .chain-name').first();
      const rowName = (i) => rows.nth(i).locator('bdi').textContent();
      await openOrder();
      assert.match(await p.locator('.ai-free-pill').textContent(), /1\.8\.48/);
      const initial = await keys();
      const originalSettings = await settings();
      assert.ok(initial.length >= 10);
      assert.ok(await bulk.isDisabled());
      assert.ok(await clear.isDisabled());
      assert.ok(await action(0, 'top').isDisabled());
      await chooser(0).check();
      assert.ok(await bulk.isDisabled());
      assert.equal(await p.locator('#aiOrderSelectionCount').textContent(), 'הבחירה כבר בראש הרשימה');
      await clear.click();
      assert.ok(!(await chooser(0).isChecked()));
      assert.deepEqual(await settings(), originalSettings);
      const beforeMove = await rowName(5);
      if (mobile) await action(5, 'top').tap();
      else {
        await action(5, 'top').focus();
        await p.keyboard.press('Enter');
      }
      const single = [initial[5], ...initial.filter((_, i) => i !== 5)];
      assert.deepEqual(await keys(), single);
      assert.equal(await chainFirst.textContent(), beforeMove);
      assert.equal(await status.textContent(), 'המודל הועבר לראש הרשימה.');
      assert.ok(await chooser(0).evaluate((el) => document.activeElement === el));
      const savedAfterSingle = await settings();
      assert.deepEqual(savedAfterSingle.modelOrder.map(({provider,model}) => `${provider}:${model}`), single);

      // Select in reverse order to prove promotion follows list order, not click order.
      const picks = [6, 7];
      await rows.nth(picks[1]).locator('.order-model-select').click();
      await chooser(picks[0]).check();
      assert.equal(await p.locator('#aiOrderSelectionCount').textContent(), 'נבחרו 2 מודלים');
      assert.deepEqual(await settings(), savedAfterSingle);
      // Scroll to the two selected rows, with the sticky action still clickable.
      await rows.nth(picks[1]).evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      assert.ok(await bulk.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2));
      }), 'The batch button must be reachable from deep in the list');
      if (!mobile) await shots(p, 'SubStudio-1.8.41-selection');
      const newFirst = await rowName(picks[0]);
      if (mobile) await bulk.tap(); else await bulk.click();
      const promoted = [...picks.map((i) => single[i]), ...single.filter((_, i) => !picks.includes(i))];
      assert.deepEqual(await keys(), promoted);
      assert.equal(await chainFirst.textContent(), newFirst);
      assert.equal(await status.textContent(), '2 מודלים הועברו לראש הרשימה.');
      assert.ok(await bulk.isDisabled());
      assert.ok(await chooser(0).evaluate((el) => document.activeElement === el));
      assert.equal(await rows.locator(':checked').count(), 0);
      const savedAfterBulk = await settings();
      const { modelOrder: newOrder, ...unrelated } = savedAfterBulk;
      const { modelOrder: oldOrder, ...oldUnrelated } = savedAfterSingle;
      assert.deepEqual(unrelated, oldUnrelated);
      assert.deepEqual(newOrder.map(({provider,model}) => `${provider}:${model}`), promoted);
      assert.ok(await p.locator('.order-panel').evaluate((el) => el.scrollWidth <= el.clientWidth));
      await shots(p, `SubStudio-1.8.41-promoted-${width}`);

      await chooser(2).check();
      await p.getByRole('button', {name:'סגור חלון תרגום AI'}).click();
      await openOrder();
      assert.equal(await rows.locator(':checked').count(), 0);
      await p.reload();
      await openOrder();
      assert.deepEqual(await keys(), promoted);
      assert.equal(await chainFirst.textContent(), newFirst);
      assert.ok(await bulk.isDisabled());

      // Existing one-step movement and removal still use the correct row.
      await chooser(1).check();
      await action(1, 'up').click();
      assert.deepEqual(await keys(), [promoted[1], promoted[0], ...promoted.slice(2)]);
      assert.ok(await chooser(0).isChecked());
      await action(0, 'down').click();
      assert.deepEqual(await keys(), promoted);
      assert.ok(await chooser(1).isChecked());
      await action(1, 'remove').click();
      assert.deepEqual(await keys(), promoted.filter((_, i) => i !== 1));
      assert.ok(await clear.isDisabled());
      if (!mobile) {
        p.once('dialog', (dialog) => dialog.accept());
        await chooser(2).check();
        await click(p, 'btnAiOrderReset');
        assert.deepEqual(await keys(), initial);
        assert.ok(await clear.isDisabled());
      }
      console.log(`PASS model order at ${width}px: immediate and bulk promotion, sticky button, stable order, focus, persistence and existing controls`);
    } finally {
      await c.close();
    }
  }
}

async function modelDiagnosis() {
  const [c, p] = await openContext(false, false, { viewport: { width: 1365, height: 905 }, serviceWorkers: 'block' });
  try {
    const calls = [], questions = [];
    const gemKey = 'fixture_gemini_key_no_live_access_32';
    const groqKey = 'gsk_fixture_groq_key_no_live_access_21';
    const expected = await p.evaluate(async () => {
      const response = await fetch('/tests/romaji-fixture.ass');
      const { parseAssDocument, findPreservedRomaji, looksUntranslatedEnglish, isHebrewDialogue, isPreservedRomaji } = await import('/subtitle-engine.js');
      const { cues, playResY } = parseAssDocument(await response.text());
      const preserved = findPreservedRomaji(cues, {scriptHeight: playResY});
      const targets = cues.filter((row) => looksUntranslatedEnglish(row.original || row.text) && !isHebrewDialogue(row.text) && !preserved.has(row));
      const previousCounter = cues.filter((row) => looksUntranslatedEnglish(row.original || row.text) && !isHebrewDialogue(row.text) && !isPreservedRomaji(row));
      return { total: cues.length, newCount: targets.length, oldCount: previousCounter.length, sources: targets.map((row) => row.original || row.text) };
    });
    assert.notEqual(expected.newCount, expected.oldCount, 'The fixture must reproduce the mismatch between the old counters');
    let browserFallbackAllowed = false;
    let failKind = 'unavailable';
    p.on('dialog', (dialog) => {
      const text = dialog.message();
      questions.push(text);
      if (text.includes('גם ל-') && !browserFallbackAllowed) return dialog.dismiss();
      return dialog.accept();
    });
    await c.route(/^https:\/\/(generativelanguage\.googleapis\.com|api\.groq\.com|text\.pollinations\.ai)\//, async (route) => {
      const req = route.request(), url = new URL(req.url());
      const gem = url.hostname === 'generativelanguage.googleapis.com';
      const groq = url.hostname === 'api.groq.com';
      assert.ok(gem || groq, 'Legacy Classic must not be called as automatic or suggested fallback');
      assert.equal(req.method(), 'POST');
      const headers = req.headers();
      assert.equal(headers['x-goog-api-key'], gem ? gemKey : undefined);
      assert.equal(headers.authorization, groq ? `Bearer ${groqKey}` : undefined);
      const payload = req.postDataJSON();
      const items = JSON.parse(gem ? payload.contents[0].parts[0].text : payload.messages[1].content).translate_these_lines;
      const model = gem ? url.pathname.split('/').at(-1).split(':')[0] : payload.model;
      calls.push({ gem, groq, model, items });
      if (gem && ['unavailable','length'].includes(failKind)) return route.fulfill({status: 503, json: {error:{status:'UNAVAILABLE',message:'echoed private request or fixture_gemini_key_no_live_access_32 must never appear'}}});
      if (groq && failKind === 'length' && items.length > 2) return route.fulfill({json: {choices:[{finish_reason:'length',message:{content:'[{"i":0,"he":"קטוע'}}]}});
      const content = JSON.stringify(items.map(({i}) => ({i,he:'נבדקה דרך חדשה.'})));
      return route.fulfill({json: groq ? {choices:[{finish_reason:'stop',message:{content}}]} : {candidates:[{finishReason:'STOP',content:{parts:[{text:content}]}}]}});
    });
    await p.evaluate(async ({gemKey, groqKey}) => {
      const m = await import('/translator-engine.js?v=1.8.49');
      m.saveAiSettings({provider:'gemini', rankedMode:true, autoFallback:true, crossCloudV182:true,
        modelOrder:[{provider:'gemini',model:'gemini-3.5-flash-lite'},{provider:'gemini',model:'gemini-3.8-flash'},
          {provider:'classic',model:'openai-fast'},{provider:'groq',model:'openai/gpt-oss-120b'}]});
      m.setTabAiCredential('gemini', gemKey, {confirmFree:true});
      m.setTabAiCredential('groq', groqKey, {confirmFree:true});
    }, {gemKey, groqKey});
    await p.locator('#fileInputSubs').setInputFiles(path.join(here, 'romaji-fixture.ass'));
    await p.waitForFunction((n) => +document.querySelector('#cueCountBadge').textContent === n, expected.total);
    await click(p, 'btnOpenAiModal');
    // Pre-checked approvals (crossCloudV182) are visible before the run:
    // Gemini and GroqCloud approved, Classic unavailable and never called.
    assert.equal(await p.locator('[data-approval-provider="gemini"]').isChecked(),true);
    assert.equal(await p.locator('[data-approval-provider="groq"]').isChecked(),true);
    assert.equal(await p.locator('[data-approval-provider="classic"]').isDisabled(),true);
    failKind = 'length';
    await click(p, 'btnAiResumeRun');
    const log = p.locator('#aiProgressLog'), details = p.locator('#aiFallbackDetails');
    await p.waitForFunction(n=>document.querySelector('#aiProgressLog').textContent.includes(`תורגמו ${n} שורות`) && !document.querySelector('#btnAiResumeRun').disabled,expected.newCount,{timeout:90000});
    // Two Gemini 503s, then automatic switch to the approved GroqCloud in
    // the same run; its truncated reply splits into smaller groups.
    assert.deepEqual(calls.slice(0,7).map(({model}) => model), ['gemini-3.5-flash-lite','gemini-3.5-flash-lite','gemini-3.5-flash-lite','gemini-3.8-flash','gemini-3.8-flash','gemini-3.8-flash','openai/gpt-oss-120b'],'503 transient retries bounded x2 per route, then switch');
    assert.deepEqual(calls[0].items.map(({en})=>en), expected.sources);
    assert.ok(calls.slice(6).length > 1 && calls.slice(6).every(call => call.groq));
    assert.deepEqual(calls[6].items.map(({en})=>en), expected.sources);
    assert.equal(questions.length,0);
    const routeLog = await details.textContent();
    for (const model of ['gemini-3.5-flash-lite','gemini-3.8-flash']) assert.match(routeLog, new RegExp(`${model}[^\\n]+HTTP 503`));
    assert.match(routeLog, /לא נוסה · Pollinations Classic/);
    assert.match(routeLog, /מעבר מ-Google Gemini[\s\S]*GroqCloud/);
    assert.doesNotMatch(routeLog, /fixture_gemini|echoed private/);
    await p.locator('#aiProgressBox').evaluate(el => el.scrollIntoView({block:'start',behavior:'instant'}));
    await shots(p,'SubStudio-1.8.49-diagnosis-simulated');
    const savedBefore = await p.evaluate(async () => (await (await import('/storage-db.js')).loadActiveSession()).cues);
    assert.equal(savedBefore.filter(c => c.text.startsWith('נבדקה דרך חדשה')).length, expected.newCount);

    await p.evaluate(async()=> { const m = await import('/translator-engine.js?v=1.8.49');
      m.setTabAiCredential('gemini',''); m.setTabAiCredential('groq',''); });
    // A fresh untranslated project after reload has no direct keys. Verify
    // planning describes zero API attempts and keeps both unapproved clouds out.
    await p.reload();
    await p.locator('#fileInputSubs').setInputFiles(path.join(fixtures, 'provider-evaluation.srt'));
    await p.waitForFunction(() => +document.querySelector('#cueCountBadge').textContent === 5);
    const attempted = calls.length;
    await click(p,'btnOpenAiModal');
    await click(p,'btnAiStartRun');
    assert.match(await p.locator('#aiBatchNotice').textContent(), /חסר מפתח.*לא נשלחו כתוביות/);
    assert.equal(calls.length,attempted);
    assert.match(await p.locator('#aiProgressLabel').textContent(), /לא התחיל/);
    assert.match(await details.textContent(), /לא נוסה · Google Gemini/);
    console.log(`PASS localized diagnostics: two Gemini 503s, denied cloud disclosure, matching ${expected.newCount} resume targets (old count ${expected.oldCount}), one approved model, recovery from truncated output, and no-request missing-key plan`);
  } finally { await c.close(); }
}

const tasksToRun = (process.argv[2] || 'srt,ass,keys,continuity,multkeys,hitfill,onces,fonts,extras,dpr,fontsys,cursor,qa,qafix,qanow,qacue,qaall,fullbackup,openrouter,orretry,style,drag,qawidth,livestyle,qaactions,cuelayout,modeltop,modeldiagnosis,cinematouch').split(
  ',',
);
try {
  for (const mode of ['app', 'native'])
    for (const kind of ['srt', 'ass']) {
      if (!tasksToRun.includes(kind)) continue;
      const [c, p] = await openContext(mode === 'app');
      try {
        await (kind === 'srt' ? ordinary(p, mode) : ass(p, mode));
        console.log('PASS', mode, kind);
      } finally {
        await c.close();
      }
    }
  if (tasksToRun.includes('japaneseaudio')) await japaneseAudioPlayback();
  if (tasksToRun.includes('completeheader')) await completeHeader();
  if (tasksToRun.includes('cloudsetup')) await cloudSetupStates();
  if (tasksToRun.includes('stableviewport')) await stableVideoViewport();
  if (tasksToRun.includes('audioquality')) await audioQuality();
  if (tasksToRun.includes('filenamekaraoke')) await filenameAndKaraoke();
  if (tasksToRun.includes('firebase')) await firebaseBrowser();
  if (tasksToRun.includes('firebasegoogle')) await firebaseGoogleBrowser();
  if (tasksToRun.includes('firebaseadmin')) await firebaseAdminBrowser();
  if (tasksToRun.includes('group')) await groupEditing();
  if (tasksToRun.includes('groupass')) await groupAssExport();
  if (tasksToRun.includes('cloud')) await googleCloudSync();
  if (tasksToRun.includes('meirdefault')) await meirStyleDefault();
  if (tasksToRun.includes('embedded')) await embeddedSubtitleImport();
  if (tasksToRun.includes('qa')) await savedQa();
  if (tasksToRun.includes('qafix')) await qaFixes();
  if (tasksToRun.includes('qanow')) await qaImmediateFixes();
  if (tasksToRun.includes('qacue')) await qaCueEditor();
  if (tasksToRun.includes('qawidth')) await qaImportedWidths();
  if (tasksToRun.includes('qaactions')) await qaActionCoverage();
  if (tasksToRun.includes('qaall')) await qaAll();
  if (tasksToRun.includes('style')) await subtitleAppearance();
  if (tasksToRun.includes('livestyle')) await liveImportedStyle();
  if (tasksToRun.includes('drag')) await pictureDrag();
  if (tasksToRun.includes('cuelayout')) await cueLayout();
  if (tasksToRun.includes('fullbackup')) await fullBackup();
  if (tasksToRun.includes('cursor'))
    for (const mode of ['app', 'native']) await fullscreenCursor(mode);
  if (tasksToRun.includes('extras')) await extras();
  if (tasksToRun.includes('cinematouch')) await cinemaTouch();
  if (tasksToRun.includes('hitfill'))
    for (const mode of ['app', 'native'])
      for (const kind of ['srt', 'ass']) {
        const [c, p] = await openContext(mode === 'app');
        try {
          await hitfill(p, mode, kind);
        } finally {
          await c.close();
        }
      }
  if (tasksToRun.includes('onces')) await onces();
  if (tasksToRun.includes('fonts')) await fonts();
  if (tasksToRun.includes('keys')) await credentials();
  if (tasksToRun.includes('directproviders')) await directProviders();
  if (tasksToRun.includes('manuallinks')) await manualLinks();
  if (tasksToRun.includes('modeltop')) await modelPromotion();
  if (tasksToRun.includes('modeldiagnosis')) await modelDiagnosis();
  if (tasksToRun.includes('startflow')) await rankedStartFlow();
  if (tasksToRun.includes('autofallback')) await automaticModelFallback();
  if (tasksToRun.includes('openrouter')) await openRouter();
  if (tasksToRun.includes('orretry')) await openRouterRetry();
  if (tasksToRun.includes('continuity')) await continuity();
  if (tasksToRun.includes('multkeys')) await multkeys();
  if (tasksToRun.includes('dpr')) await dpr();
  if (tasksToRun.includes('fontsys')) await fontsys();
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  server.close();
}
