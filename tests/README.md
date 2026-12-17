# SubStudio checks

Run `node tests/provider-approvals.mjs`, `node tests/smoke.mjs`, `node tests/ranked-ass.mjs`, `node tests/romaji-layout.mjs` , `node tests/fullscreen-continuity.mjs`, `node tests/playback-font.mjs`, `node tests/source-fidelity.mjs` and `node tests/titlecase-sweep.mjs` with Node.js 22 or newer. They do not make live requests. `titlecase-sweep.mjs` measures the name guard's false-positive rate over 54 representative faithful dialogue lines (sentence openers, quotes, signs, titles, months, acronyms, honorifics) and its catch rate over contaminated variants. `source-fidelity.mjs` covers the reported name-replacement case (a foreign name must not override the explicit source), glossary-stale entries, honorific preservation, the bounded corrective retry, guidance migration that preserves user edits, and clear-vs-ambiguous gender evidence; all model replies are mocks, so they prove the app's guardrails and prompts, not a live model's choices.

For the browser checks, install `playwright-core@1.66.0` and use a locally installed Chromium or Chrome. Run `CHROME=/path/to/chrome node tests/browser.mjs` under a graphical desktop or `xvfb-run -a -s '-screen 0 1440x950x24' node tests/browser.mjs` on Linux. Screenshots land in `test-screenshots/` unless `PROOF` is set. The test starts its own local HTTP server and blocks or mocks every nonlocal request. API keys and translation responses in the test are dummy data. The short video is synthetic color bars.

The browser test checks caption selection in actual native fullscreen and the in-page fallback, transparent regions, touch, fullscreen cursor timeout/reset/reveal, caption clicks while the cursor is hidden, cursor visibility on editor controls and in windowed mode, editor controls, offline app startup, saved access-key status, masked multi-credential management, credential rotation only on an explicit credential rejection (never on shared 429/quota), malformed-reply splitting into smaller groups on the same model, exhaustion with no false 100% and resume, approved model fallback and resume through mocked routes, including carried terminology and role-specific grammatical gender evidence. The one-row editor scenario rejects a contaminated name reply before saving (cue text untouched, corrective retry on the same model), then saves a faithful reply, with screenshots `once-name-rejected.png` and `once-name-saved.png`. The local-font scenario stubs the Local Font Access API with the documented test-double fonts in `fixtures/` (see `fixtures/FONTS.txt`) and checks the installed-fonts button, real ASS rendering with the loaded family, regular-vs-bold rendering, persistence across reloads and the clear control. No media file or subtitle track from a user project is included.

`node tests/saved-qa.mjs` checks the saved-text QA locally. The browser `qa` scenario checks the optional export entry point, report, return to export, identical SRT output before and after QA, and opening the flagged cue at its playback position.

`node tests/qa-fixes.mjs` checks structured QA findings, same-lane timing beyond adjacent cues, exclusions for ASS/romaji and styled cues, reading thresholds, and changes restricted to plain typography, word-safe breaks and short collisions. `node tests/browser.mjs qafix` exercises filters, continuous report and preview lists, reviewed selection across the full list, before/after content and timing, cancel, SRT exports before applying and after undo, and the jump to an exact drawer timing field. It checks a 390px mobile preview as well.

`node tests/openrouter.mjs` checks model filtering, the free-tier credential precheck, zero-price routing, and blocking quota or paid routes. `node tests/browser.mjs openrouter` verifies the settings UI with a dummy key and mocked translation and billing responses. Neither test demonstrates live authenticated inference.

`node tests/browser.mjs qacue` clicks rendered captions, checks preview/cancel/apply/undo for punctuation, wrapping and overlap, checks manual timing input, and verifies filter and scroll anchoring with 141 matching rows, including returning from the editor when a corrected cue disappears and undoing after saving.

`node tests/site-backup.mjs` checks the full-site backup: AES-GCM sealed keys for every provider, wrong password, tampered ciphertext, iteration binding, allowlisted settings, strict validation and the plaintext leak guard. `node tests/browser.mjs qaall` checks the combined safe-fix preview, selection, apply, global undo, per-cue restore, wrap plus punctuation restore and the conflict with a later manual edit. `node tests/browser.mjs fullbackup` exports encrypted and key-free backups with dummy keys, checks no plaintext key or password in the files, and restores in fresh browser contexts: wrong password, correct password, no password, key-free and corrupt files. Run `npm i playwright-core@1.66.0` outside the shipped folder; `node_modules` is not part of the release.

`node tests/subtitle-style.mjs` covers custom styling in generated and imported ASS, fallback/source preservation, protected karaoke/positioned cues, legacy SSA dimensions, explicit zero values and plain SRT/VTT. `node tests/browser.mjs style,drag` checks live white/yellow/blue ASS renderer pixels, size and outline changes, synced downloads and persisted controls, mouse/touch cursor separation, and both drag directions in the window and fullscreen without breaking normal clicks, on-video edit or transport. To include actual browser MKV output in `style`, point `FFMPEG_CORE_DIR` at an unpacked `@ffmpeg/core@0.12.10` `dist/esm` directory. Tests locally serve the pinned assets; they do not send or use project media.

`node tests/browser.mjs qawidth` uses synthetic ASS dialogue with a nonstandard named style, a whole-line italic tag, and a protected positioned event. It verifies the inline comparison and direct apply/undo in the report, draft apply/undo/save on video, the reason shown for the protected event, and the resulting ASS file's words, timing, line break and preserved style.


`node tests/browser.mjs livestyle,qaactions,cuelayout` covers the default Mai template switching to Custom on a real style edit, paused/playing canvas pixels, ASS style downloads, and the optional in-browser MKV payload; the repaired QA row stays visibly in place deep in a filtered report and remaining warnings have direct text/timing navigation; an individual caption with original ASS position and color moves in-window or in native fullscreen, overlap asks which cue to move, and protected motion stays unchanged. It also checks per-cue background live draft, cancel, save, persistence after reload, position undo/reset, and unaffected caption pixels. Set `FFMPEG_CORE_DIR` as above for actual MKV downloads.

`node tests/embedded-choice.mjs` checks full-dialogue ranking and unsupported text/image formats. With `FFMPEG_CORE_DIR` set, `node tests/browser.mjs embedded` checks actual media demuxing: a three-track VP9 MKV with a forced Signs & Songs track and a font attachment, a forced-only MKV, an H.264 MP4 with `mov_text`, and a VP9 WebM with WebVTT. It checks automatic import, explicit selection and undo, actual ASS caption pixels and editing, ASS/MKV download, reload, existing subtitles and sidecar import. All fixtures are synthetic; bundled media contains no user project.

`node tests/browser.mjs meirdefault` verifies the fresh subtitle style, original settings kept on reload, the reset button, actual renderer pixels, and the generated ASS style. Set `FFMPEG_CORE_DIR` to include the real MKV export.

`node tests/browser.mjs qanow` checks the inline lyric wrap, timing extension, inert blank deletion, exact SRT undo, protection of tag-only events and original dialogue, and lower-line styling with unchanged upper karaoke in ASS and on the player canvas. The AI button is checked for presence, not live inference.


`node tests/advanced-edit.mjs` covers affine drift math, invalid boundaries, literal replacement, style allowlist and protected ASS bytes. `node tests/browser.mjs group` checks selection, tail and range, preview and undo, selective replace, style copy, playhead timing with reload, named local restore with an automatic safety copy, and undo/redo. `node tests/browser.mjs groupass` checks the advanced timing edit in actual ASS canvas pixels and ASS/MKV export, including byte-preserved upper karaoke. No Google login is needed for editing.

`node tests/cloud-sync.mjs` covers cloud payload allowlisting, media resume metadata, ASS fidelity, simultaneous branches, safe pruning, account isolation and the gzipped Drive transport with a fake network. `node tests/browser.mjs cloud` runs the actual app, transport and OAuth UI with local Google test doubles and synthetic accounts. It covers same-account restore on a different browser profile, playback resume on a reselected local file, 15-second ongoing sync, offline and simultaneous edits, account switching and independent local recovery. It does not verify real Google credentials or permissions. See `GOOGLE-DRIVE-SETUP.md` for a live smoke test before enabling cloud features for real projects.

### Firebase and filename (1.8.30)

- On a development machine, start the Firebase Auth and Firestore emulators with the committed rules, **only using `demo-substudio`**: `firebase emulators:exec --project demo-substudio --config firebase.emulator.json --only auth,firestore 'node tests/firebase-emulator.mjs'`. This exercises own-UID access, cross-account and anonymous denial, allowed document shape, chunk integrity, atomic commit, stale write, token refresh, and backup size and secret checks. It uses loopback and generated test credentials.
- `firebase emulators:exec --project demo-substudio --config firebase.emulator.json --only auth,firestore 'xvfb-run -a node tests/browser.mjs firebase'` checks the real Chrome app. The browser routes the Firebase requests to the local emulators; AI replies are mocked. The first completed group reaches Firestore while the second is still waiting, then a fresh browser restores and resumes only the two missing lines. Also checks archive/settings recovery, no implicit upload on first sign-in, same-tab reload, and account binding.
- `xvfb-run -a node tests/browser.mjs filenamekaraoke,qanow,cloud,fullbackup` checks long mixed-direction filename layout at desktop and mobile widths, filename persistence, actual libass pixels of both authored lanes, and existing Drive and local backup paths. No production site is used.

### Firestore authorization regression and admin UI (1.8.33)

Install `firebase-admin` and `playwright-core@1.66.0` in the development environment and run with the Firebase CLI using **demo-substudio only**:

```sh
firebase emulators:exec --project demo-substudio --config firebase.emulator.json --only auth,firestore 'node tests/firebase-emulator.mjs && node tests/firebase-rules-regression.mjs && xvfb-run -a node tests/browser.mjs firebase,firebasegoogle,firebaseadmin'
```

The tests abort unless both emulators target the configured loopback addresses. They cover both allowlisted identities using emulator-issued Google sign-in claims, a non-allowlisted Google account and same-email password sign-in, legacy markers and custom claims granting nothing, revocation with an existing session, denial of cross-account backup access, the approval policy, and public opt-in templates. The desktop/mobile panel test uses test-only addresses and a synthetic Google credential bridge.

`firebasegoogle` opens the Chrome Google chooser with the official SDK against the Auth emulator and tests the rest of the flow with a synthetic Google-provider token issued by that emulator. It does not test the production Google consent return for Meir’s project. With `FFMPEG_CORE_DIR` set, `audioquality` tests the actual original video Blob, unmodified 960×408 decode, and 44.1 kHz six-channel 24-bit FLAC/48 kHz mono alternate playback. The generated quality fixture contains only color bars and synthetic audio.


### Player, header, and no-input sign-in (1.8.32)

Run `node tests/browser.mjs stableviewport` with Chrome as above. It measures both the stage and the aspect-ratio-preserving picture on desktop and mobile before loading captions, after loading SRT and ASS, during toggles while playing, and in gaps between cues. It requires real rendered caption pixels and saves with/without screenshots.

`node tests/browser.mjs completeheader` loads long mixed-direction video/subtitle names and verifies that all rendered text and seven toolbar buttons fit and remain clickable at 1440, 390 and 320 CSS pixels. `node tests/browser.mjs japaneseaudio` uses the same synthetic media as `audioquality`, remuxed without changes to video/audio with English container default and a Japanese (or French) variant. It verifies actual alternate audio playback, Japanese-only preference marking, manual override persistence and fallback to container audio. Set `FFMPEG_CORE_DIR` as for `audioquality`.

`node tests/browser.mjs cloudsetup,cloud` tests owner-configured Drive sign-in, the no-config presentation with no input field, and legacy client recognition without re-entry using fake Google responses. Run `firebasegoogle` as above for the independent Firebase sign-in. Neither uses a real user's backup.


## SubStudio 1.8.37 translation recovery

Run `node --experimental-default-type=module tests/translation-reliability.mjs` with Chrome and `playwright-core` installed. `CHROME` overrides the Chromium path and `PROOF` enables screenshots in a specified directory. All provider requests use synthetic responses; this suite does not contact provider APIs or send any user content.

## SubStudio 1.8.38 provider checks

- `node tests/direct-providers.mjs`: mocked Gemini and GroqCloud with the same five-cue fixture. Checks fixed destinations, distinct authentication, free-plan opt-in, masking/persistence boundary at the adapter, approval gating, glossary and name checks, RTL/timing round-trip, truncated response and quota handling. Also checks cancellation of a pending local translator download.
- `node tests/browser.mjs directproviders,openrouter,orretry,fullbackup`: simulated browser checks for the two new connection flows, ranked cross-provider permission, checkpoint, OpenRouter guards, and existing backups. Use `PROOF=/path` for screenshots. Both tests use synthetic credentials and do not contact real inference APIs.
- `SUBSTUDIO_LIVE=1 node tests/provider-live-synthetic.mjs` opt-in only: one live synthetic fixture attempt to the anonymous OVHcloud route. Set `SUBSTUDIO_LIVE_ROUTE=classic` for the separate anonymous Classic route. Does not use keys, run paid requests or retry. A nonzero result may be a live provider error. Do not keep retrying a throttle. Example outcomes are in `TRANSLATION-VERIFICATION.md`.

## SubStudio 1.8.39 manual links

`node tests/browser.mjs manuallinks` checks desktop and mobile layouts, the unchanged DeepL destination, and the isolated Telegram tab opening a fixed URL without a request body, referrer, or authorization header. The destination is mocked in this test; no real messages are sent.


## SubStudio 1.8.40 model order

Run `node tests/browser.mjs modeltop` with Chrome. The desktop keyboard and mobile touch scenarios check immediate promotion of a single model, bulk promotion from deep in the list, stable ordering, unchanged non-order settings, ranked-route preview, reload persistence, disabled no-op states, focus, existing arrow/removal controls and defaults reset. No providers are called.


## SubStudio 1.8.40 failure diagnosis

- `node tests/provider-diagnostics.mjs` uses fixtures for OVH quota headers after successful requests and on HTTP 429, no second generation when the quota is known to be exhausted, Classic 503, truncated output, request size, content filtering and literal-safe JSON parsing.
- `node tests/browser.mjs modeldiagnosis` reproduces two HTTP 503s from simulated Gemini models, checks separate messages for each attempted or skipped route and prevents data disclosure to an unapproved fallback. A 15-row ASS fixture demonstrates the count discrepancy (11 under the old continuation counter versus 7 eligible), and asserts the actual requests, stop text, resume button, confirmation and approved fallback all use the same 7 rows while preserving the other rows. The test also checks splitting a truncated response and reporting no request when a direct key is missing.
- `node tests/offline-cache.mjs` starts a loopback static site and an isolated Chrome session, stops the origin responding, checks the cached release assets and promotes a model without any external network calls.


## SubStudio 1.8.42 fullscreen viewing

`node tests/browser.mjs srt,ass,cinematouch,hitfill,extras,dpr` checks native fullscreen, the fallback path when the Fullscreen API is unavailable, and the dedicated in-page cinema button with portrait and landscape touch emulation. Mouse and touch events at the former exit-strip position must leave fullscreen active with no editor or transport visible. Visible SRT lines and real ASS bitmap captions open the editor for the expected cue. Background, hidden and clipped regions do not. The suite also checks draft preservation, deliberate line-gap selection, exit gestures, startup offline and fractional display scaling.

`node tests/provider-approvals.mjs` checks the 1.8.43 per-run approval plan: a paused Classic first row does not block approved providers, approval and missing-key blocks stay distinct, and approved providers form one automatic failover chain in ranked and manual modes. `node tests/translation-reliability.mjs` and `node tests/browser.mjs startflow,directproviders,modeldiagnosis,autofallback,continuity` exercise the approval panel, missing-only resume and separate-copy restart in a real browser with mocked providers.
