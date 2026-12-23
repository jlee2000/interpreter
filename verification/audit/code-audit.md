# Code audit: everything outside `src/live/`

Auditor: verifier subagent, working from `WORK_ORDER.md` (sections 2, 4, 5, 6, 8), `src/contracts.ts` and the code only.
Date: 2026-12-22 (local evening run). No Gemini API calls were made.

Scope: `src/` except `src/live/`, `index.html`, `public/`, `vite.config.ts`, `.github/workflows/deploy.yml`, `playwright.config.ts`, `tests/`, `scripts/`, `dist/` and the git history. `src/live/` was only grepped where another question needed it (language hard-coding, the key in the socket URL), and is not audited here.

Two kinds of evidence are kept apart below:

- **Verified by running**: the command outputs in section 1 and the three reproductions in `verification/audit/repro/` (output in `verification/audit/logs/repro.log`).
- **Concluded by reading**: everything else. Each item gives the file and line it rests on.

---

## 1. Command outputs (verified by running)

All logs are in `verification/audit/logs/`, with paths scrubbed.

| Command | Result line(s) | Log |
|---|---|---|
| `npm run typecheck` | exit 0 | `logs/typecheck.log` |
| `npm run lint` | exit 0 | `logs/lint.log` |
| `npx vitest run` | `Test Files 44 passed (44)`, `Tests 975 passed (975)`, exit 0 | `logs/vitest.log` |
| `npm run build` | `✓ built in 69ms`, exit 0. The build also prints: `` `output.codeSplitting.groups[0].name` is a function. Set `output.codeSplitting.groups[0].debugName` so the bundler timing report can identify this group. `` | `logs/build.log` |
| `npm run verify -- --only AT-6` | `=== AT-6: PASS (1 s) 22 of 22 half-duplex proofs passed across 3 files.` The Live proof file **was present**: `tests/at6/gate.test.ts` (11 tests), `tests/at6/standard.test.ts` (7), `tests/at6/live.test.ts` (4, untracked at the time of the run). | `logs/verify-at6.log`, `verification/at6/vitest.json` |
| `npm run verify -- --only AT-8` | `=== AT-8: PASS (39 s) 29 of 29 browser tests passed. 24 screenshots in docs/screens/.` | `logs/verify-at8.log`, `verification/at8/playwright.log` |
| `npm run verify -- --only AT-9` (first run) | `=== AT-9: PASS (7 s) typecheck ok, lint ok, unit tests ok (975 passed), build ok with 0 warnings; 0 key or personal-information findings across 14 dist files, 317 tracked files and 17 commits.` | `logs/verify-at9.log` |
| `npm run verify -- --only AT-9` (rerun after commit `f589d7f` landed) | `=== AT-9: PASS (7 s) ... unit tests ok (978 passed) ... 0 key or personal-information findings across 14 dist files, 321 tracked files and 18 commits.` | `logs/verify-at9-rerun.log`, `verification/at9/scan.json` |
| Extra scan of untracked and ignored output (`verification/`, `test-results/`, `docs/`, `tests/.cache/`, `dist/`, 1,221 files) for the key value, key-shaped strings, non-allowlisted email domains, home-directory paths and the OS user name | Nothing found except a home path that vitest had printed into my own `logs/vitest.log`, which I then scrubbed. | (script in the scratchpad, not kept: it reads `.env`) |
| External hosts in `dist/` | At run time only `generativelanguage.googleapis.com` (SDK REST base URL, plus the raw Live socket URL in `index-*.js`). Every other URL is a string inside the SDK or React (error-message links, Vertex AI base URLs on a code path this app never takes, `http://dummy.com` used as a URL-parsing base). No CDN. | n/a |

Side effects of these runs, for the orchestrator:

- AT-8 rewrote five tracked screenshots: `docs/screens/history-detail-{light,dark}.png`, `history-list-{light,dark}.png` and `reply-result-light.png`. They show up as modified in `git status`. The history screens show dates relative to "now", so these files change on every run.
- `verification/results.json` and `results.md` were rewritten for AT-6, AT-8 and AT-9. AT-1 to AT-5 and AT-1H/AT-3H were carried over unchanged from earlier runs. I did not run those tests.

---

## 2. Section 5 (iPhone Safari constraints), bullet by bullet (concluded by reading)

How a tap reaches the audio code: `ConversationScreen` `onClick={onStartStop}` (`src/features/conversation/index.tsx:49-52, 223`) calls `controller.start()` (`controller.ts:538-578`). That function is synchronous up to `launch()` (`controller.ts:435-442`), which calls `engine.start()` synchronously. Inside the Standard engine's `start()` (`src/engines/standard/engine.ts:345-354`), before the first `await` at line 359, these run in order:

1. `player.unlock()`: `host.ensure()` creates the AudioContext and calls `resume()`, then a 1-sample silent buffer is played (`player.ts:82-96`, `context.ts:66-78`).
2. `speech.unlock()`: speaks a silent utterance (`speech.ts:238-260`).
3. `mic.start()`: secure-context check, `host.ensure()`, then `getUserMedia(...)` called synchronously (`mic.ts:255-283`).
4. `wakeLock.acquire()`: `navigator.wakeLock.request()` is reached synchronously inside the async IIFE (`wakelock.ts:49-58, 78-90`).

Nothing on this path awaits before those four calls. Building the engine (`container.ts:65-75`) is synchronous.

| # | Bullet (quoted) | What the code does | Verdict |
|---|---|---|---|
| 1 | "The microphone works only on HTTPS pages and only after a tap. Ask for permission from a button press and explain a refusal in plain words." | `getUserMedia` is called only from Start, inside the tap (chain above). If the page is not secure: `MicError('insecure-context')` (`mic.ts:259-261`). A refusal (`NotAllowedError`) becomes `permission-denied` (`mic.ts:62-66`). The screen shows `MIC_ERROR_TEXT['permission-denied']` (`messages.ts:21-22`, `index.tsx:37-45, 118-142`). One weak spot: that text points at "the 'aA' menu in the address bar", which a home-screen app does not have. | **Handled** (the wording for standalone mode needs a device check) |
| 2 | "An `AudioContext` must be created or resumed inside a tap. The hardware sample rate is usually 44.1 or 48 kHz, so capture with an AudioWorklet and resample to 16 kHz yourself." | One shared context is created with no `sampleRate` option and resumed synchronously inside the tap (`context.ts:26-32, 66-78`). Capture runs through `capture.worklet.js`, served from the site's own origin (`mic.ts:96-101`, `?no-inline`). It is pulled through a zero-gain sink (`mic.ts:200-205`) and resampled from `context.sampleRate` to 16 kHz on the main thread (`mic.ts:208-215`). | **Handled** in code. Device check: iOS can change the hardware rate when capture starts, after the context was created. |
| 3 | "Do not depend on `MediaRecorder` output formats. Encode WAV in the page." | No use of `MediaRecorder` anywhere. `encodeWav` is in `src/audio/wav.ts` and used at `engine.ts:225`. | **Handled** |
| 4 | "The first sound and the first `speechSynthesis` utterance must start from a tap. Voices load asynchronously. Pick a voice for the right language, and handle the case where none exists." | Silent unlock of the player and the speech engine inside the tap (items 1 and 2 above). Voices: read at construction, on `voiceschanged`, and again on every call (`speech.ts:124-146`). `pickVoice` tries the exact locale, then the language (`speech.ts:62-86`). With no voice for the language, `speak()` resolves without speaking and **without telling anyone** (`speech.ts:271-276`). `hasVoice()` is never called outside `speech.ts`. The primer is a single-space utterance (`speech.ts:244`), and whether WebKit counts that as an unlock is unknown. See A-06. | **Partly handled** |
| 5 | "With the microphone open, Safari may route playback to the quiet earpiece speaker or lower the volume. Note it in the report as a thing to check." | Nothing in the code addresses this. `REPORT.md` does not exist yet, so the note is not there yet. | **Cannot be judged without a device.** Must go in the phone checklist. |
| 6 | "A locked or sleeping screen stops everything. Use the Wake Lock API where it exists and degrade without it." | The wake lock is requested inside the tap, requested again on `visibilitychange` to visible, released on teardown, and fails silently where it is missing (`wakelock.ts:41-105`, `engine.ts:147, 354`). What happens after a lock or a trip to the background is only partly handled. An `interrupted` context gets a 1 s grace period and then raises an error (`mic.ts:237-244`). A `suspended` context only gets a `resume()` call whose failure is swallowed (`mic.ts:236`, `context.ts:52-55`). Track `mute` is not handled, and the conversation code does not listen to `visibilitychange`. See A-04. | **Partly handled**. Device check. |
| 7 | "Home-screen apps can ask for microphone permission again on each launch. Handle it without breaking state." | `start()` simply waits for the prompt. A Stop during the prompt cancels the start, and a late grant then stops its tracks (`mic.ts:282-313, 328-333`). The controller shows "Starting", and a refusal ends the run with rows kept (`controller.ts:471-488, 512-517`). A Live-to-Standard fallback calls `getUserMedia` again outside the tap (Live's `stop()` released the microphone), which in standalone mode may show a second prompt. | **Handled** by reading. Device check (second prompt on fallback). |
| 8 | "Use dynamic viewport units and safe-area insets. No horizontal scrolling at 390 px wide. Tap targets at least 44 px." | `#root` uses `100dvh` and there is no `vh` (`base.css:38`). `env(safe-area-inset-*)` goes through `--safe-*` (`tokens.css:60-63`), and `viewport-fit=cover` is set (`index.html:5`). AT-8 passed 29/29 in WebKit at 390×844 (**verified by running**). The insets in that test are simulated by overriding the `--safe-*` variables, not by real `env()` values. | **Handled** (verified in WebKit; real insets need a device) |
| 9 | "No runtime dependency on a CDN. Bundle everything, including any VAD or WASM assets." | The VAD is plain TypeScript (`vad.ts`) and the worklet is a same-origin hashed asset. There is no WASM. The `dist/` host scan (section 1) and the AT-8 guard (`tests/e2e/at8/helpers.ts:59-90`, no request to any other host) are both clean. | **Handled** (verified by running) |

---

## 3. Half-duplex (section 4.1 "Feedback protection") in the Standard engine and the gate

**Verified by running:** AT-6 passes, and `verification/audit/repro/speech-poll.mts` (see A-03).

**Concluded by reading:**

- **Sound starting before the gate knows: not found.** `speech.speak()` sets `speaking = true` synchronously, before `synth.speak()` (`speech.ts:290-294`). In two-way mode the engine forwards every change to the gate inside the same call stack (`engine.ts:325-343`). The player raises `playing` in the same task as `source.start(when)`, and `when` is at least 60 ms ahead of the clock (`player.ts:109-131`). When an engine starts while sound is already playing, it reports that sound to the gate (`engine.ts:341-342`).
- **Gate released before sound really ends: possible in three ways.**
  1. The speech poll guard ends a job without cancelling the browser's speech. If the browser's `speaking` flag reads false while audio is still playing, the gate opens 500 ms later and the rest of the app's voice reaches the VAD and the model. Reproduced with a fake engine: see A-03.
  2. The 500 ms tail (`gate.ts:21`) is not tied to measured output latency. A Bluetooth route longer than about 400 ms (tail minus the 100 ms frame) leaks. Needs a device check.
  3. Frames are gated when they reach the main thread (`engine.ts:271-283`), not by their capture time. A main-thread stall of more than about 400 ms near the end of the tail would let tail-period audio through. This is theoretical (note A-11).
- **Speech that fails silently: no leak, but the microphone goes deaf.** If `speak()` never starts, `speaking` stays true until the 4 s start timeout (`speech.ts:221-225`). The gate then drops everyone for about 4.5 s with no sound and nothing on screen.
- **State left over after stop or error: clean.** `teardown` unsubscribes, stops the microphone, flushes the player, cancels speech, aborts the in-flight call, empties the queue, resets the gate and the VAD, and releases the wake lock. All of it is synchronous (`engine.ts:138-149`). The gate is new for each engine (`container.ts:69`).
- **Listen mode is not half-duplex.** The engine reports its speech to the gate only in two-way mode (`engine.ts:325`), so in Listen mode with speech output on the microphone keeps sending while the app speaks. See A-05.
- **Speech that overlaps the app's own speech is thrown away without notice.** In two-way mode, someone who starts talking while the translation plays loses that part entirely (`engine.ts:273-279`). Only the "Speaking" status hints at it. AT-4 never meets this case because its fake speech is silent (A-09).

---

## 4. Error and offline states, per screen (concluded by reading)

| Situation | Conversation (Standard) | Text (Read / Reply / Explain) | Settings (key test) | History |
|---|---|---|---|---|
| No key | No-key notice; Start sets `needsKey` and does nothing else (`controller.ts:560-568`) | No-key notice; submit disabled (`text/index.tsx:22, 69`) | "No key saved yet." | n/a |
| Bad key | First utterance ends the run with the bad-key text (`engine.ts:57, 197-202`) | Error banner | "Gemini rejected this API key..." (`KeySection.tsx:84-89`) | n/a |
| Quota | Run ends with the quota text | Error banner | Error state | n/a |
| Rate limit | One retry inside the transport (`transport.ts:148-152`), then a 6 s notice; the run continues | One retry, then an error banner | Error state | n/a |
| Offline at start | Start refused with the offline text, microphone never opened (`controller.ts:543-546`); top banner shown | Refused at once, no spinner | Offline error, never blames the key (`KeySection.tsx:76-79, 87-88`) | Works (local data) |
| Offline mid-request | Fetch `TypeError` becomes `offline` or `network`; offline ends the run, network gives a notice. **A request that stalls without failing never ends** (A-02) | Error banner; Cancel button while busy. Back-translation and reading spinners have no cancel and no deadline | **Spinner can spin for ever**; Test is disabled while testing (Remove still works) | n/a |
| Offline mid-conversation, no request in flight | Top banner; the next utterance ends the run | n/a | n/a | n/a |
| Microphone refused | Error with the longer explanation | n/a | n/a | n/a |
| Microphone taken away | Track `ended` or context `interrupted` for 1 s ends the run with "interrupted" (`mic.ts:217-244`). A muted track, or a `suspended` context that will not resume, leaves "Listening" with no audio and no error (A-04) | n/a | n/a | n/a |
| History write fails | `console.warn` only (`controller.ts:235-244`) | `console.warn` only (`text/history.ts:86-91`) | n/a | The session is simply missing later (A-07) |
| IndexedDB unavailable or hangs | Silent | Silent | n/a | Banner "history is kept only until the app closes" after at most 5 s (`store.ts:143-189`, `history/index.tsx:139-143`) |
| Response does not fit the schema | Notice "That phrase was not translated..." and the run continues (`engine.ts:55, 204-207`); a failed reading is ignored | Error banner (Read, Reply), error in the sheet (Explain), inline error with Retry (back-translation, reading) | A `bad-response` on the test call counts as success (`service.ts:95-103`) | n/a |

---

## 5. The key and personal information (sections 2.6 and 2.7)

**Concluded by reading**, all places the key appears:

- **Stored** in `localStorage['interpreter.apiKey']` only (`settings/stores.ts:15, 179-212`).
- **Read** by `container.ts:26-30` (each call) and `useApiKey` (`core/services.tsx:31-37`).
- **Displayed** masked as the first 4 and last 4 characters (`stores.ts:218-222`). The input is `type="password"` (`KeySection.tsx:164-183`).
- **Sent** through the SDK in the `x-goog-api-key` header to `https://generativelanguage.googleapis.com/` (confirmed in `dist/assets/gemini-sdk-*.js`). The Live engine puts it in the socket URL query string, `wss://generativelanguage.googleapis.com/...BidiGenerateContent?key=...` (`dist/assets/index-*.js`). Both go to the one allowed host.
- **In errors**, `classifyError` scrubs the exact key, key-shaped strings, `key=` values and api-key fields from messages and causes (`gemini/errors.ts:14-27, 146-202`). Screens show fixed texts from `messages.ts`, never `error.message`.
- **Logs**: no `console.log` outside `src/live/`, which lint enforces (`eslint.config.js`, `no-console`). The warn and error calls listed in `src/` carry error names, kinds or scrubbed details only.
- **Not present** in history records, Markdown export, URLs (apart from the Live socket URL), service-worker caches (the worker never touches cross-origin requests: `sw/strategy.ts:57`) or built files.

**Verified by running:**

- AT-9 found nothing across dist, 321 tracked files and 18 commits.
- My extra scan of untracked and ignored folders found nothing.
- Every commit's author and committer use a `users.noreply.github.com` address, and the author name is the GitHub login (checked with `git log --all --format`).
- `.env` is ignored; only `.env.example`, with an empty value, is tracked.
- No tracked file names a chat app or contains a phone-number-shaped string.

Is AT-9's scan sound? Partly. What it misses is in A-08.

---

## 6. "The language pair is configuration" (section 4.3)

**Concluded by reading.** Prompts (`gemini/prompts.ts`), schemas (`gemini/schemas.ts:108-121`), speech locales, readings, registers, direction labels and history labels all come from `LanguageConfig`. Korean is already in `PARTNER_LANGUAGES` (`config/languages.ts:42-57`) and can be chosen in Settings.

Choosing Korean would work end to end with no code change:

- Prompts and readings take the Korean config.
- The utterance schema enum becomes `en | ko | other | none`.
- Speech uses `ko-KR`.
- The Live session target is `partner.code` (`src/live/protocol.ts:26`).
- Transcript joining in `src/live/text.ts` works on scripts and keeps the spaces Hangul uses.

What is hard-coded outside `src/config/`:

- `lang="en"` for the home language in `ReadPanel.tsx:239` and `ReplyPanel.tsx:54, 193, 234`, instead of `services.home.code`.
- "English and Japanese" in `index.html:7` and `public/manifest.webmanifest:5`. The manifest text shows on install.
- Demo mode's canned data is Japanese only.

No acceptance test runs a Korean request. Only unit tests select `ko` (settings, stores, screens). See A-10.

---

## 7. PWA and deploy (section 6)

**Verified by running (AT-8):**

- The manifest is reachable under `/interpreter/`, with `display: standalone`.
- `start_url` and `scope` both resolve to `/interpreter/`.
- Icons 192, 512 and maskable 512 are the right size, and the apple-touch icon is 180.
- The iOS meta tags are present.
- `sw.js` carries the build id, registers with scope `/interpreter/` and controls the page after a reload.

**Concluded by reading:**

- **Caching rules.** The worker caches the app shell only: the precache list is `index.html` plus `assets/*.js|css`, the manifest and the icons (`vite.config.ts:36-43, 117-124`). Navigations go to the network first with `cache: 'no-store'`, and the cached `index.html` is used only when the network fails (`worker.ts:61-69`). Hashed assets are served cache-first, other static files network-first. Cross-origin requests, non-GET requests, `sw.js` and range requests pass through (`strategy.ts:50-67`). Registration uses `updateViaCache: 'none'` and checks for an update on load and on every return to visible (`pwa.ts:60-93`).
- **Stale builds.** I found no path that serves a stale build while online. After a deploy, an open page keeps its old JavaScript until it is reloaded; a banner offers the reload (`pwa.ts:56-59`, `App.tsx:104-111`). One problem remains with the lazily loaded worklet (A-12).
- **Base path.** The base path is `'/interpreter/'` (`vite.config.ts:10`). The worklet URL is derived from `import.meta.url`, and the manifest uses relative URLs.
- **CDN.** There is no CDN dependency (section 1).
- **Deploy workflow.** It runs on every push to `main` with `npm ci --ignore-scripts` and `npm run build`. It runs no tests, so a push with failing tests is still deployed (note A-14).

---

## 8. The tests themselves

**AT-6** (run, PASS 22/22).

- What a pass proves: with the real gate, the real VAD and the real Standard engine (`tests/at6/standard.test.ts`), no frame delivered while the fake speaker plays or during the tail reaches the VAD or the model, and nothing loops. There are control runs with an open gate, and they do leak and loop, so the proof is not vacuous.
- What a pass hides:
  - `FakeSpeech.speaking` follows the "sound" exactly (`tests/unit/standard/fakes.ts:153-214`). The real `SpeechOutput` guards are never in the loop, so A-03 cannot show up.
  - The echo window is defined with the same `tailMs` as the gate (`standard.test.ts:105-111`), so the test cannot tell whether 500 ms is long enough for real output and capture latency.
  - The Live proof uses `FakeGate` with a 400 ms tail, not `createHalfDuplexGate`. Echo arrives within 99 ms (`live.test.ts:116, 152`).
  - Listen mode is not covered.

**AT-8** (run, PASS 29/29).

- What a pass proves: no overflow, 44 px targets and inset checks on 12 states, light and dark, in WebKit at 390×844. A self-test proves the checks can fail.
- What a pass hides:
  - Most states run in demo mode.
  - Insets are simulated through CSS variables.
  - Error banners (microphone refused, bad key, quota, history fallback) and the Live fallback banner are never laid out or captured.
  - Only the first install of the service worker is tested, never an update.

**AT-9** (run, PASS). Its gaps are in A-08.

**AT-1** (read only). 20 messages, judge bar 90% using `pct` with one-decimal rounding, so 89.5 fails. Exact checks on originals (similarity ≥ 0.95) and on thread count, order and speaker. A service error counts as a failed item. Faithful to the bar.

**AT-2** (read only).

- Faithful: every message must be found in order on the correct side (exact), and translations are judged with a 90% bar.
- Loosened: "95% character-accurate" is applied to the character-weighted aggregate, not to each message (per-message misses are listed but do not fail). `characterAccuracy` also applies NFKC and removes whitespace (`tests/lib/at.ts:166-173`), which forgives full-width versus half-width differences that the prompt asks the model to keep.
- Bypassed: the fixture PNGs go straight to `readScreenshots`. The in-app pipeline (downscale to 2048 px, JPEG fallback in `features/text/images.ts:9-18`) is not exercised.

**AT-3** (read only). 15×3, both bars at 90%. Independence is checked on the captured request. Faithful. It calls the service directly rather than the Reply controller, but the controller uses the same calls.

**AT-4** (read only). Every fixture goes through the real engine, VAD and gate with the real service. The exact checks and bars match the work order. The accepted transcript variants are orthographic only (kanji, kana, numerals). However, `speech.audible = false` (`tests/at/at4.ts:131`), so the gate never closes. The 1 s dialogue gaps pass only because the app is silent (A-09).

**AT-7** (read only, not run).

- All nine flows are present, and a skipped test counts as a failure (`tests/lib/playwrightRun.ts:84-86`).
- Loosened against AT-4/AT-2, which is reasonable for an end-to-end run:
  - Row similarity bar is 0.6 (`conversation.spec.ts:41`).
  - Screenshot bubbles bar is 0.7 (`text.spec.ts:68`).
  - Up to 4 rows are accepted for 2 utterances (`conversation.spec.ts:130`).
  - Two-way Standard uses a 12 s gap to stay clear of the half-duplex window (`conversation.spec.ts:42-47`).
- AT-7.6's title says "in the chosen register", but it checks only that the reply is in Japanese script, and it does not check independence (AT-3 does).
- Nothing is skipped or sampled.

**README.md / REPORT.md**: neither exists yet, so their claims could not be checked.

---

## 9. Findings, most serious first

### A-01 (major): deleted history comes back

- **Where:** `src/features/text/history.ts:82-155` (the in-memory `sessions` map, `append`, `updateReply`, the 30-minute batch); `src/features/conversation/controller.ts:246-296, 330, 353-356, 401-408` (`recorder` and `changed()`).
- **What is wrong:** Text history and the conversation recorder keep each session in memory and save it with a whole-session `put`. Neither learns that History deleted it.
  - In Text: a later reply in the same 30-minute batch, a reply to a deleted thread, or a late back-translation saves the deleted session again with all its old entries.
  - In Conversation: the conversation keeps running while History is open, and the next row, or a reading that arrives after Stop, saves the deleted session again with every earlier row.
  - The work order asks for history "deletable one by one or all at once", and a deletion does not stick.
- **How I know (verified by running):** `verification/audit/repro/history-resurrect.mts` and `conv-resurrect.mts`, output in `logs/repro.log`:
  - `sessions after Delete all: 0` → `sessions after two new replies: 2`, the first holding `reply:first private reply, reply:second private reply, reply:third reply`.
  - `after Delete all: 0` → `after one more row: 1` with entries `private sentence 1 / private sentence 2 / private sentence 3`.
- **Smallest fix:** have `HistoryStore.delete/clear` notify with the ids removed. `createTextHistory` then drops those ids from `sessions` (and clears `batch`), and the controller sets `recorder = null` when its id is removed. Alternatively, before saving, check `store.get(id)` and start a fresh session holding only the new entry when it is gone.

### A-02 (major): no deadline on any Gemini request, so one stalled request freezes a conversation

- **Where:** `src/gemini/index.ts:18` (`new GoogleGenAI({ apiKey, httpOptions: { apiVersion } })`, with no `timeout`); `src/gemini/transport.ts:122-157`; `src/engines/standard/engine.ts:219-231, 255-267`.
- **What is wrong:** The SDK has no client-side timeout by default. `node_modules/@google/genai/dist/web/index.mjs:24723-24726` says: "there is no client-side timeout by default (the server bounds requests: 10 min unary...)". The SDK does not retry either, because no `retryOptions` is passed. On a weak mobile network a fetch can hang without failing.
  - The Standard engine handles utterances one at a time, so the screen stays on "Translating" and every later utterance queues behind the stalled one until the user taps Stop.
  - The same hang leaves the Settings "Testing the key…" spinner for ever (Test disabled), and the back-translation and reading spinners in Reply have no cancel.
  - Read and Reply themselves have Cancel.
- **How I know:** by reading the SDK and the code paths above.
- **Smallest fix:** pass a deadline per call in the transport: `AbortSignal.any([signal, AbortSignal.timeout(ms)])`, with a fallback where `AbortSignal.any` is missing, or `httpOptions.timeout`. Map the timeout to `network` (the transport already maps `TimeoutError`, `errors.ts:181-183`). About 20 s for an utterance and 45 s for Read.

### A-03 (minor): the speech poll guard ends a job without stopping the speech, so the gate opens while the app is still talking

- **Where:** `src/audio/speech.ts:226-234` (`finish(job, false)`).
- **What is wrong:** When the browser's `speechSynthesis.speaking`/`pending` read false for 3 polls (750 ms) after `onstart`, the job is finished without `cancel()`. `speaking` goes false and the gate starts its tail. If the flag was wrong and audio is still playing, the rest of the app's own voice is captured. In two-way mode that can be translated back, which is exactly the loop section 4.1 forbids. The other two guards (`speech.ts:220, 223`) do cancel.
- **How I know (verified by running, against a fake browser engine):** `verification/audit/repro/speech-poll.mts`, with a fake synth whose `speaking` reads false during a 5 s utterance, prints `at 1503 ms: sound still playing=true, speech.speaking=false, gate.blocked=false, cancel() calls=0`. Whether real Safari's flag lies like this needs a device.
- **Smallest fix:** `finish(job, true)` on the poll path, so the gate state and the sound always agree.

### A-04 (minor): after the screen locks or the app goes to the background, Conversation can sit on "Listening" with a dead microphone and no error

- **Where:** `src/audio/mic.ts:224-245` (a `suspended` context only gets `void host.resume()`, with no grace timer); `src/audio/context.ts:52-55` (a failed resume is swallowed); `src/audio/mic.ts:217-221` (only `ended` is watched, not `mute`); `src/audio/mic.ts:309` (`await host.resume()` with no deadline: if iOS leaves the promise pending during an interruption, Start stays on "Starting"). Nothing in `src/engines/standard/` or the controller reacts to `visibilitychange`.
- **What is wrong:** Section 5 says a locked screen stops everything. The code acquires the wake lock, but when a lock or app switch happens anyway, recovery depends on the context reporting `interrupted`. Any other path (`suspended` and not resumable outside a tap, a muted track, a pending `resume()`) leaves a screen that looks live and does nothing.
- **How I know:** by reading. Device check needed.
- **Smallest fix:**
  - Treat `suspended` like `interrupted`: grace timer, then `MicError('interrupted')`.
  - Listen for track `mute`, then an error after a grace period.
  - Race `host.resume()` in `start()` against a timeout.
  - On `visibilitychange` to visible during a run, check `mic.running` and the context state, and end the run with "Tap Start to continue" if capture is dead.

### A-05 (minor): Listen mode sends microphone audio while the app is speaking

- **Where:** `src/engines/standard/engine.ts:325-343` (the gate is fed only when `mode === 'two-way'`) and `:183` (in Listen, rows whose detected language is not the partner language are dropped without a notice).
- **What is wrong:** Section 4.1 says "send no microphone audio while translated audio is playing, plus a short tail". In Listen mode with speech output on through the speaker:
  - each spoken English caption is captured, segmented and sent to the model as an utterance (an extra paid call per caption);
  - an utterance mixing the app's English with the partner's speech can be detected as English and dropped without a trace.
  - Speech output starts off in Listen (`controller.ts:589-593`), so this happens only after the user turns it on.
- **How I know:** by reading. The code comment cites a decision for it.
- **Smallest fix:** feed the gate in Listen mode too when `speechOutput` is on. If that is rejected for headphone use, list the cost and the dropped captions in `REPORT.md`.

### A-06 (minor): no voice for the language means silence and no explanation

- **Where:** `src/audio/speech.ts:271-276`; `SpeechOutput.hasVoice` is never used by any caller.
- **What is wrong:** Section 5 says "handle the case where none exists". The code avoids reading Japanese with an English voice, which is right, but the user just hears nothing and never learns why.
- **How I know:** by reading (grep for `hasVoice`).
- **Smallest fix:** on the first row of a run whose target locale has no voice (`!deps.speech.hasVoice(locale)` once voices have loaded), emit one `notice`: "No {language} voice on this device: translations are shown but not spoken."

### A-07 (minor): failed history writes and the memory fallback are silent outside History

- **Where:** `src/features/conversation/controller.ts:235-244`; `src/features/text/history.ts:86-91`; `src/features/history/store.ts:143-151`.
- **What is wrong:** A rejected `put` (for example quota, or an IndexedDB connection dropped while the app was in the background) and the fallback to memory are only logged. The user believes the session was saved, and finds out only on the History screen, if at all.
- **How I know:** by reading.
- **Smallest fix:** show a notice on the Conversation and Text screens on the first failed save, or when `history.persistent` turns false.

### A-08 (minor): gaps in AT-9's scan

- **Where:** `tests/at/at9.ts`.
- **What is wrong:**
  1. It scans tracked files and history as they are when it runs. Evidence written later and committed after the last AT-9 run (`verification/**`, `docs/screens/**`, `REPORT.md`) is never scanned. The final sweep must run AT-9 after the last commit, or AT-9 must also scan `git ls-files --others --exclude-standard`.
  2. Binary files are skipped everywhere (`:26, :88`), and `git log -p` shows no binary diffs. A screenshot showing the key or a name would pass.
  3. The build-warning filter (`:180`) does not match the line every build prints: `` `output.codeSplitting.groups[0].name` is a function. Set `output.codeSplitting.groups[0].debugName`... ``. "Build is clean" is therefore not quite true, and the filter would let similar notices through.
  4. Personal-information detection depends on the git-ignored term list and the OS user name. Any name, place or contact not in that list is invisible to it.
  5. `NOT_AN_EMAIL = /@\d/` (`:25`) skips real addresses whose domain starts with a digit.
- **How I know:** by reading. Item 3 is verified in `logs/build.log` and `verification/at9/build.log`.
- **Smallest fix:**
  - For item 1, rerun AT-9 last and add untracked, non-ignored files to the scan.
  - For item 3, set `debugName` in `vite.config.ts:145-153`, or match lines like `is a function. Set`.
  - For items 2 and 4, record in `REPORT.md` that the term list is the only name check.

### A-09 (note): half-duplex discards speech without telling anyone, and AT-4 cannot see it

- **Where:** `tests/at/at4.ts:131` (`speech.audible = false`); `src/engines/standard/engine.ts:271-283`.
- **What is wrong:** In real two-way use with speech on, the work order's own dialogue fixtures (1 s gaps between turns) would lose the start of every second turn while the app is still speaking. AT-4 passes because its fake speaker is silent. AT-7.1 avoids it with a 12 s gap.
- **How I know:** by reading.
- **Smallest fix:** put it on the phone checklist ("wait for the app to finish speaking"), and consider a visible "Speaking, wait" state on the Start button.

### A-10 (note): home language and app description are hard-coded

- **Where:** `src/features/text/ReadPanel.tsx:239`, `ReplyPanel.tsx:54, 193, 234` (`lang="en"`); `index.html:7`; `public/manifest.webmanifest:5` ("English and Japanese").
- **What is wrong:** Cosmetic; it does not stop Korean from working. No acceptance test exercises a non-Japanese partner.
- **How I know:** by reading.
- **Smallest fix:** use `services.home.code` or `result.partner`'s pair; make the description language-neutral.

### A-11 (note): frames are gated by when they arrive, not when they were captured

- **Where:** `src/engines/standard/engine.ts:271-283`, `src/audio/mic.ts:210-215`.
- **What is wrong:** The gate decision is made when the main thread processes a worklet batch. A long main-thread stall near the end of the tail would let audio captured during the tail through.
- **How I know:** by reading. Theoretical with a 500 ms tail.
- **Smallest fix:** stamp frames with `context.currentTime` at the worklet and keep the gate's "sound ended" time on the same clock.

### A-12 (note): after a deploy, an open page can lose its capture worklet and show a misleading error

- **Where:** `src/app/sw/worker.ts:30-38` (activation deletes the old cache, then `clients.claim()`); `src/audio/mic.ts:298-308`; `src/core/messages.ts:25`.
- **What is wrong:** The worklet is loaded only at the first Start. If a deploy lands while a page is open and has never started, the new worker controls the page and the old cache is gone. GitHub Pages no longer serves the old hashed worklet file, so `addModule` fails, and the user is told "This browser cannot capture audio the way this app needs. Use a current version of Safari or Chrome." The "new version" banner is showing at the same time.
- **How I know:** by reading.
- **Smallest fix:** when the worklet fails to load and an update is ready, say "A new version is ready: reload". Or keep the previous build's cache until no client uses it.

### A-13 (note): the key is in the Live socket URL

- **Where:** `dist/assets/index-*.js` (from `src/live/`): `wss://generativelanguage.googleapis.com/ws/...BidiGenerateContent?key=${encodeURIComponent(key)}`.
- **What is wrong:** Section 7 of the work order documents this method, and the host is the allowed one. But browsers print the full socket URL in their own console errors (Chromium: "WebSocket connection to '…?key=…' failed"). The key can therefore appear in devtools output and in any console capture, outside the app's scrubbing. AT-10's console capture scrubs (`tests/e2e/at10/smoke.spec.ts:33-36`). Worth one line in `ARCHITECTURE.md` and in the Live audit.
- **How I know:** by reading the built file.

### A-14 (note): the deploy workflow does not run tests

- **Where:** `.github/workflows/deploy.yml`.
- **What is wrong:** Every push to `main` is built and deployed, without typecheck, lint or unit tests. The work order deploys "at the end of every milestone whose tests pass", which today rests only on the orchestrator's discipline.
- **How I know:** by reading.
- **Smallest fix:** add `npm run typecheck && npm run lint && npx vitest run` before `npm run build`.

---

## 10. Summary table

| Test ID | Status | Numbers | Evidence |
|---|---|---|---|
| typecheck | PASS | exit 0 | `verification/audit/logs/typecheck.log` |
| lint | PASS | exit 0 | `verification/audit/logs/lint.log` |
| unit tests (`npx vitest run`) | PASS | 44 files, 975 tests (978 on the AT-9 rerun after a new commit) | `verification/audit/logs/vitest.log`, `verification/at9/unit-tests.log` |
| build | PASS | exit 0; one bundler notice line (A-08) | `verification/audit/logs/build.log` |
| AT-6 | PASS | 22 of 22 (gate 11, Standard 7, Live 4; Live file present) | `verification/at6/vitest.log`, `verification/at6/vitest.json`, `verification/audit/logs/verify-at6.log` |
| AT-8 | PASS | 29 of 29 browser tests, 24 screenshots | `verification/at8/playwright.log`, `verification/at8/playwright.json`, `docs/screens/` |
| AT-9 | PASS | 0 findings; 14 dist files, 321 tracked files, 18 commits; 978 unit tests | `verification/at9/scan.json`, `verification/audit/logs/verify-at9-rerun.log` |
| AT-1 to AT-5, AT-7, AT-10 | NOT RUN | They call the API; outside this audit | n/a |

Findings, most serious first:

- A-01 major: deleted history comes back.
- A-02 major: no deadline on Gemini requests, so one stall freezes a Standard conversation and leaves spinners up.
- A-03 minor: the speech poll guard opens the gate without stopping speech.
- A-04 minor: after a lock or background, capture can die without an error.
- A-05 minor: Listen mode is not half-duplex.
- A-06 minor: no voice gives silence with no explanation.
- A-07 minor: failed history saves and the memory fallback are silent.
- A-08 minor: gaps in the AT-9 scan.
- A-09 note: half-duplex drops overlapping speech; AT-4 is blind to it.
- A-10 note: home-language and description hard-coding.
- A-11 note: frames are gated by arrival time, not capture time.
- A-12 note: a deploy can remove an open page's worklet, with a misleading error.
- A-13 note: the key is in the Live socket URL, and browser console errors can show it.
- A-14 note: the deploy workflow runs no tests.
