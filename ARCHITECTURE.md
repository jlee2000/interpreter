# Architecture

How the app is put together: what talks to what, what happens to audio and text at each step, where the key lives, and what to be careful about. This file changes in the same commit as any change to structure, data flow, configuration or a convention.

Status: describes the code as tagged `v1.0.0`. What was verified, and what was not, is in `REPORT.md`.

## The shape of it

A static single-page app: Vite, React and TypeScript, no backend. The browser talks directly to the Gemini API at `generativelanguage.googleapis.com`. GitHub Pages serves the built files from `/interpreter/`.

```
                    ┌──────────────────────────── browser ────────────────────────────┐
 microphone ──► src/audio (capture, 16 kHz) ──► engine ──► src/gemini or src/live ──────┼──► Gemini API
                    │                              │                                    │
 speaker    ◄── src/audio (player, speech) ◄───────┘                                    │
                    │                                                                   │
                    │   screens (src/features/*) ◄── AppServices (src/core/container)   │
                    │   localStorage: key, settings      IndexedDB: history             │
                    └───────────────────────────────────────────────────────────────────┘
```

## Directory map and ownership

| Path | What it holds |
|---|---|
| `src/contracts.ts` | Every shared type and interface. Modules depend on this file, not on each other. |
| `src/config/` | `languages.ts`: the language pair as data (home language, partner languages, registers, reading system). `defaults.ts`: the settings a fresh install starts with, including the default engine. |
| `src/core/` | Glue shared by all screens: the service container, React context and hooks, navigation context, test IDs, user-facing error wording. |
| `src/styles/` | Design tokens and shared component classes. |
| `src/gemini/` | Model config, the SDK transport, and the `GeminiService` (read, reply, back-translate, reading, explain, utterance translation). |
| `src/audio/` | Microphone capture and resampling, WAV encoding, voice activity detection, 24 kHz PCM player, speech synthesis wrapper, half-duplex gate, wake lock. |
| `src/engines/standard/` | Standard conversation engine: utterance by utterance. |
| `src/live/` | Live conversation engine: Gemini Live translation sessions, two-session coordinator, reconnection. |
| `src/features/conversation/` | Conversation screen and its controller (engine choice, automatic fallback, history, readings). |
| `src/features/text/` | Read and Reply screens. |
| `src/features/settings/` | Settings screen, settings store, key store. |
| `src/features/history/` | History screen, IndexedDB store, Markdown export. |
| `src/app/` | Shell: tab navigation, offline and update banners, per-screen error boundaries, demo mode (`?demo=1`, `?tab=`), the service worker source (`src/app/sw/`) and its registration (`pwa.ts`). |
| `public/` | Manifest and icons. `sw.js` is not here: `vite.config.ts` generates it at build time. |
| `tests/` | `unit/` (Vitest, no network), `at6/` (half-duplex proofs), `at/` (acceptance runners that call the real API through a cache), `e2e/` (Playwright), `fixtures/`, `judges/` (rubrics), `lib/` (cache, judge, harness). |
| `scripts/` | `verify.ts` (runs the acceptance tests), fixture generators, preflight and research probes. |
| `docs/` | `gemini-notes.md` (verified API facts with URLs and dates), experiments, screenshots. |
| `verification/` | Results and evidence written by `npm run verify`. |

## Rules every module follows

1. **Depend on `src/contracts.ts`.** A module imports another module only through its `index.ts`, and only for the factory functions named there. Screens never import `src/gemini`, `src/audio`, `src/live` or `src/engines` directly: they call `useServices()`.
2. **One container.** `src/core/container.ts` is the only place that constructs real modules and wires them together.
3. **One place for model IDs.** `src/gemini/models.ts`. Values come from `docs/gemini-notes.md`.
4. **One seam to the non-streaming API.** Every `generateContent` call goes through a `GeminiTransport`. The browser uses the SDK transport; the acceptance tests wrap the same transport in a disk cache and a request counter.
5. **Audio formats are fixed.** Microphone audio is 16 kHz mono 16-bit PCM in 100 ms frames. Audio from the Live API is 24 kHz mono 16-bit PCM.
6. **Languages are data.** No code names Japanese. Prompts take a `LanguageConfig`.

## Where the key lives

- **In the app:** the user pastes the key in Settings. It is stored in `localStorage` in that browser only, shown masked, and sent only to `generativelanguage.googleapis.com` (as an SDK header for normal calls, and as the `key` query parameter of the Live WebSocket URL, which is how the API authenticates a browser socket).
- **In tests:** `GEMINI_API_KEY` is read from the git-ignored `.env` by Node scripts using dotenv. It has no `VITE_` prefix, so Vite never bundles it. The end-to-end test puts it into the test browser's `localStorage`; traces, videos and screenshots are disabled for that project so no artefact can hold it.
- **Trade-off, accepted on purpose:** Google recommends ephemeral tokens minted by a server for client apps. This app has no server and exactly one user, so the long-lived key sits on the device. Anyone with access to the unlocked phone's browser storage could read it. The mitigation is on the Google side: restrict the key to the Generative Language API and set a budget.
- **One unavoidable exposure:** the Live WebSocket URL carries the key as its `key` query parameter, because that is how the API authenticates a browser socket. If the browser itself logs a failed connection, that console line contains the URL. The app never logs it, and scrubs it from every error it surfaces.
- **Never:** printed, logged, committed, or sent to any other host. `no-console` lint rules allow only `console.warn` and `console.error`, and error details are scrubbed before display.

## The Gemini layer (`src/gemini/`)

| File | Role |
|---|---|
| `models.ts` | The only place model IDs live: `gemini-4-live-translate`, `gemini-3.5-flash-lite` for text and audio, `gemini-helium` for screenshots and the test judge, API version `v1beta`, thinking level per role. Each ID cites its section of `docs/gemini-notes.md`. |
| `transport.ts` | `createSdkTransport`: one `GoogleGenAI` client; maps a `GenerateRequest` to `generateContent` with `responseJsonSchema` for structured output. Runs unchanged in the browser and in Node. |
| `errors.ts` | `toGeminiError`: turns anything thrown into a `GeminiError` kind (table below) and scrubs the key from messages and causes. |
| `prompts.ts` | Every prompt, as a function of the two `LanguageConfig`s. No prompt names a language. Each rule states its reason. |
| `schemas.ts`, `validate.ts` | The JSON Schema for each call and the hand-written check of each response; a response that does not fit throws `bad-response`. |
| `service.ts` | `createGeminiService`: the ten methods of the `GeminiService` contract, one structured call each. |
| `encoding.ts` | base64 without `Buffer`, for the browser. |

Behaviour worth knowing:

- **Retries.** The transport retries once after 1 s for a network error or HTTP 5xx, and once for a 429 (the API's retry hint capped at 8 s, otherwise 2 s). It honours an abort signal, including while waiting. Nothing else is retried.
- **Deadline.** Every attempt has a deadline: 45 s, plus 15 s per image, capped at 120 s (the third parameter of `createSdkTransport` changes it; it is deliberately not a field of `GenerateRequest`, so cache keys in the tests do not move). On expiry the call is aborted and rejects as `network` with a "timed out" message, and is not retried. The caller's own abort still maps to `aborted`. The deadline is built by hand, without `AbortSignal.any` or `AbortSignal.timeout`, which older iPhone Safari lacks.
- **Offline.** If `navigator.onLine` is false the transport rejects with `offline` without calling.
- **Error kinds.** 400 with `API_KEY_INVALID`, 401, 403 → `bad-key`. 402, 400 `FAILED_PRECONDITION`, and a 429 about a daily, billing or spend limit → `quota`. Other 429 → `rate-limit`. 404 → `model-unavailable`. 5xx and failed fetches → `network`. Blocked prompt or a safety finish → `blocked`. Empty text or a response that fails validation → `bad-response`.
- **Working fields.** Translation calls ask the model to state the writer's intent first, and reply calls to list what must be kept; these fields are dropped before the result is returned. They are what keeps slang and indirect refusals from being translated literally, and facts from being lost.
- **No call when there is nothing to do.** Empty input returns an empty result; `reading` returns `''` when the partner language has no reading system.
- **Back-translation** receives the partner-language text and the language configs only.
- **Speech.** `translateUtterance` sends the WAV inline as `audio/wav`. No intelligible speech returns `isSpeech: false`; the engine then shows no row.
- **Output caps.** About 16k tokens for Read, 2k for replies, 4k for a gloss. Temperature is left at the model default.

## The audio layer (`src/audio/`)

Every algorithm is a pure module with unit tests; the browser glue around it is thin.

| File | Role |
|---|---|
| `context.ts` | One `AudioContext` for the whole page, shared by capture and playback. Created or resumed synchronously inside the first tap, resumed again whenever it is found `suspended` or (iOS) `interrupted`, never closed. Its sample rate is read, never assumed. |
| `mic.ts`, `capture.worklet.js` | `getUserMedia` (echo cancellation, noise suppression, auto gain, mono) → `AudioWorkletNode` → resampler → frames of exactly 1600 samples at 16 kHz. `getUserMedia` and the context resume run before the first `await`. `stop()` releases the tracks (the recording indicator goes away) and keeps the context, so a restart needs no new tap. Failures map to `MicError` kinds. |
| `resampler.ts` | Streaming polyphase windowed-sinc low-pass, exact for 44.1 and 48 kHz input, pass-through at 16 kHz. |
| `wav.ts` | 44-byte header, mono, 16-bit. No `MediaRecorder` anywhere. |
| `vad.ts` | Energy detector with an adaptive noise floor (D-009), driven by frames and never by the clock. Defaults: 700 ms of silence ends an utterance, 250 ms minimum speech, 30 s maximum (cut at the quietest recent point), 300 ms pre-roll. |
| `player.ts` | Schedules 24 kHz chunks back to back on the context clock. `playing` is exact, and a wall-clock watchdog ends it if the context clock stalls, so the gate cannot stay shut. |
| `speech.ts` | `speechSynthesis` wrapper: a silent primer in the tap, voices re-read as they load, a voice chosen by region then language, an immediate resolve when no voice exists, and watchdogs so `speaking` can never stick. `speaking` goes false only after a real `end` or `error` event, or after the wrapper has cancelled the synthesiser itself, so the gate never opens while sound may still be playing. |
| `gate.ts` | Half-duplex gate: blocked while any source plays and for a 500 ms tail (output latency up to about 250 ms, capture latency up to about 150 ms, room decay about 100 ms). |
| `wakelock.ts` | Screen Wake Lock, re-acquired when the page becomes visible, a no-op where unsupported. |

**Microphone health.** A microphone can die without any error: the screen locks, the app goes to the background, a call takes over. `mic.ts` watches for it and reports `interrupted` through `onError`, which ends the conversation with a message instead of leaving "Listening" on screen:

- `start()` cannot hang: resuming the context has a 5 s deadline and loading the worklet 10 s.
- While running, a context that turns `suspended` or `interrupted` gets one forced resume; if it is not running a second later, that is an error.
- A track muted for more than 3 s, or no frame from the worklet for 3 s while the page is visible, is an error.
- Nothing is decided while the page is hidden; when it becomes visible again the monitor tries one resume and allows a fresh grace period.
- A tap always issues a fresh `resume()`: a resume promise that iOS leaves pending is never reused.
- A worklet file that cannot be fetched (the page outlived its build) reports `app-updated`, which tells the user to reload.

The worklet is a plain JavaScript file referenced with `new URL('./capture.worklet.js?no-inline', import.meta.url)`: Vite emits it as a hashed, same-origin asset under `/interpreter/assets/`, and the service worker precaches it. It is not a Blob or `data:` URL, which Safari may refuse for `addModule`; `?no-inline` stops Vite from inlining the small file as one.

## Data flow: conversation

```
tap Start
  └─ ConversationController picks an engine (settings.engine: `standard` by default; `auto` = Live, falling back to Standard)
       └─ engine.start(): before its first await, unlock the player and speech and start the microphone;
          then acquire the wake lock

MicSource: getUserMedia → AudioWorklet → resample to 16 kHz → 100 ms Int16 frames
  └─ HalfDuplexGate.blocked?  the app is making sound (or did within the last 500 ms)
       Standard engine: the frame is dropped and any partial utterance discarded
       Live engine:     the frame is replaced by silence of the same length (D-006)

Standard engine: frames → VadSegmenter → one utterance → WAV → GeminiService.translateUtterance (one JSON call)
                 → row on screen → SpeechOutput speaks the translation (gate closed while it speaks, plus the tail)

Live engine:     frames → coordinator → one or two Live sessions (each has one target language)
                 → transcripts stream into a row → 24 kHz audio → PcmPlayer (gate closed while it plays, plus the tail)
```

### The Live engine (`src/live/`)

| File | Role |
|---|---|
| `session.ts`, `protocol.ts` | One Live translation session over a plain WebSocket (D-019): the setup message, audio frames out, typed events in (opened, input transcript, output transcript, audio, goAway, closed). The same code runs in the browser and in Node 22, which is how AT-5 exercises it. The key exists only in the socket URL and is scrubbed from every event and error. |
| `coordinator.ts`, `rows.ts` | Runs one session (Listen: target is the home language) or two (two-way: one per target language) on the same microphone stream, builds rows, forwards translated audio, and handles reconnection. A session produces no translation for speech already in its target language. No DOM. |
| `engine.ts`, `playback.ts` | `createLiveEngine`: the `ConversationEngine` over the coordinator and the injected audio parts. |
| `activity.ts`, `trim.ts`, `text.ts`, `pcm.ts`, `clock.ts`, `errors.ts` | A speech-activity meter, silence trimming, removal of the spaces the model puts between CJK words, base64 and PCM helpers, an injectable clock, close-code mapping. |

What the Live model does, and how the code answers it (measured, see `docs/gemini-notes.md`):

- **A session never stops sending audio.** It streams silence when it has nothing to say. Translated audio is recognised by its energy, never by its arrival.
- **A session never signals the end of a turn.** The coordinator opens a row at the first text and closes it after 1.5 s without new text (3.5 s if the translation looks unfinished), or when the other session opens a row. A closed row still accepts the tail of its translation for 10 s, or 20 s when the translation looks unfinished (tails were seen arriving 15.5 s late). Once the same session has opened its next row, new text goes to the new row: sending it back to the previous one was measured and made results worse.
- **Both sessions transcribe everything.** In the session targeting X, transcripts in any other language are the source of that session's row; transcripts in X are ignored, because the other session translates them.
- **If the client stops sending frames, the sentence in progress is never finished.** The engine therefore never stops sending: real frames, or zero-filled frames while the half-duplex gate is closed (D-006). If the microphone delivers nothing for 500 ms, keepalive silence starts and stops again at the next real frame; ordinary jitter below that inserts nothing, so words are not broken up.
- **Translation is simultaneous.** In two-way mode the captions stream at once, but the translated audio is held until the speaker has paused for 600 ms, then played with the gate closed (D-007). The hold is bounded at 60 s only so audio cannot pile up for ever. In Listen mode it plays at once and nothing is gated (D-008). Audio that belongs to no visible row is dropped.
- **Sessions can fail quietly.** A socket that closes unexpectedly is reconnected in up to three rounds: at once, after 2 s and after 5 s, each with a second socket raced after 1 s and 7 s allowed per attempt. Three failed rounds end the run with `live-unavailable`, which the controller turns into the fallback to Standard. While the device reports itself offline no round is spent: the engine shows `reconnecting`, retries when the `online` event fires, and gives up after 30 s offline. A phone that changes between Wi-Fi and cellular therefore does not end the conversation. A session that sends no transcripts and no bookkeeping messages for 30 s while its socket stays open is replaced the same way as one that announced `goAway`. A bad key (close 1007) ends the run as `bad-key` with no retry.
- **A dead microphone ends the run.** No frames for 5 s, or a microphone error, gives an `error` event of kind `mic`.

**How AT-5 judges a run** (`tests/at/at5.ts`, `scripts/live/evaluate.ts`): one continuous 10-minute two-way conversation plays every audio fixture with pauses between them, then keeps cycling; a second short run kills the sockets three times. A row with source text is matched to its fixture by that text. A row with no source text is charged by time to the fixture playing when it began and counts against "the other session stays silent"; a translation written in the wrong language counts the same way. Any row that begins during a silence fixture fails it unless it is clearly a late arrival of an earlier utterance. "Ended connected" requires each session to have answered the last fixture played in its direction. Latency counts a play that got no answer as no output. The whole outcome is cached under a hash of the fixtures, the model ID and every source file the run depends on.

`scripts/live/replay.ts` feeds a recorded run (server messages with timestamps, audio replaced by its length and level) back through the coordinator offline, so row-building can be changed without streaming again.

### The Standard engine (`src/engines/standard/engine.ts`)

- Every dependency is injected, so the same engine runs in Node: AT-4 pushes the audio fixtures through it with a fake microphone and the real Gemini service.
- Utterances are handled strictly in order. Status is `translating` while a call is in flight and `speaking` only while speech is really playing. The microphone stays open while a call is in flight.
- Each utterance has a 20 s deadline of its own. A call that stalls is aborted, a notice says it was skipped, and the next utterance goes ahead.
- When speech output is on and no voice exists for the language about to be spoken, the engine says so once per run ("No Japanese voice is installed on this device, so translations are shown but not spoken.").
- No speech (`isSpeech: false`) or a third language gives no row. A one-off failure (`network`, `rate-limit`, `bad-response`, `blocked`) gives a notice and the engine keeps listening. `bad-key`, `quota`, `model-unavailable` and `offline` end the run with an `error` event.
- In Listen mode only partner-to-home rows are produced and the microphone is not gated (D-008).
- `stop()` releases the microphone and flushes the player before it returns its promise, aborts the call in flight, and emits nothing afterwards.

### The conversation controller

`src/features/conversation/controller.ts` is plain TypeScript with no React; the screen reads it through `useSyncExternalStore`.

- `start()` runs inside the tap: it calls `services.createEngine(kind)` and `engine.start(options)` before any `await`, because iPhone Safari unlocks audio and the microphone only in the tap's own call stack.
- Engine choice comes from the setting: `standard` (the default, D-022), `auto` (Live first, falling back to Standard) or `live` (Live with no fallback).
- Automatic fallback: on an `error` event of kind `live-unavailable` under `auto`, whether during start or mid-conversation, the controller waits for the Live engine to stop (so it cannot release the shared microphone after Standard has opened it), then starts the Standard engine with the same options, keeps the rows on screen and shows the fallback banner. It happens at most once per start.
- Rows are kept in order of `row.at` (when the utterance began), with arrival order as the tie-breaker. On the Live engine a lagging session can deliver an earlier row after a later one; it is inserted in its place. The row list keeps the view steady when that happens: pinned to the end if the user is at the end, otherwise anchored to the row at the top of the view.
- Every engine listener is guarded by engine identity, so a late event from an engine that was dropped is ignored.
- An engine ends a run only with an `error` event; a `stopped` status alone does not.
- History: one session per start, created when the first row becomes final, saved at most about a second after a change and again on stop. A history failure never affects the conversation.
- Readings: fetched in the background with `GeminiService.reading` after a row is final, at most once per row text, never delaying the row.

## Data flow: text

The screen (`src/features/text/`) is thin React over plain TypeScript controllers (`read-controller.ts`, `reply-controller.ts`), cached per service container so typed text, results and requests in flight survive a tab switch. Every request holds a "latest only" ticket (`latest.ts`): a late answer to an older request is dropped, never shown.

- **Read:** pasted text or screenshots → one structured-output call → gist plus an ordered list of messages (speaker, original, English, optional note). When both text and images are present, the images win and the screen says the text was ignored.
- **Images** (`images.ts`): each file is decoded, drawn to a canvas, scaled so the longer side is at most 2048 px (never enlarged), and exported as PNG under about 3 MB or else JPEG at quality 0.9. Up to six per request. Before sending, the largest PNGs are re-encoded as JPEG until the whole request fits in 19 MB of base64 (the API limit is 20 MB).
- **Reply:** English in → reply in the partner language at the chosen register. The reply is shown at once. Then two independent calls that never delay it: a reading (romaji), and a back-translation.
- **Back-translation independence:** the call is `backTranslate(replyText, { partner })` and nothing else. It never sees the English input or the thread, so it reports what the partner-language text actually says. A unit test pins the exact arguments.
- **Alternatives:** two other phrasings, each with its own independent back-translation; tapping one swaps it with the main reply.
- **Explain:** tapping a message opens a word-by-word gloss, cached per message.
- **History** (`history.ts`): one text session per Read result, with replies made in that thread appended to it; replies without a thread share a session until 30 minutes pass. Writes are queued and never block the screen.

## Storage

| What | Where | Notes |
|---|---|---|
| API key | `localStorage['interpreter.apiKey']` | This browser only. Trimmed on save, never logged, shown masked (first 4 and last 4 characters). |
| Settings | `localStorage['interpreter.settings.v1']` | JSON, merged over the defaults in `src/config/defaults.ts` and validated field by field; an unknown value falls back to the default. |
| History | IndexedDB database `interpreter`, object store `sessions` keyed by `id`, index `updatedAt`, version 1 | One record per session with its rows or results. Export as Markdown. Delete one or all. |
| App shell | Cache Storage (service worker) | Built files only. API calls are never cached. |

**Deleting history is final.** The conversation recorder and the text history each keep their current session in memory and save it as a whole. Before re-saving a session that has already been saved once, each checks that it still exists in the store. If the user has deleted it, the session and everything already saved in it are forgotten, and only genuinely new rows or replies start a fresh session. A late reading or back-translation for a deleted entry saves nothing.

Both stores (`src/features/settings/stores.ts`, `src/features/history/store.ts`) keep working in memory when storage is missing, blocked or throws, and the history store also falls back when IndexedDB takes more than 5 seconds to open (it has hung on iOS Safari before). `HistoryStore.persistent` is false in that case and the History screen says so. Two tabs stay in step through the `storage` event. Demo mode builds the same stores with `{ storage: null }` and `{ memoryOnly: true }`, so it writes nothing.

## The shell and the PWA

- `src/app/App.tsx` creates the service container once (the real one, or the demo one for `?demo=1`) and keeps all four screens mounted, hiding the inactive ones, so a running conversation and typed text survive a tab switch. Each screen sits in its own error boundary.
- **Build id.** Every build gets an id, a UTC timestamp plus the short commit hash (for example `20261223T034202Z-fbe85c5`). `vite.config.ts` exposes it as `import.meta.env.VITE_BUILD_ID` (shown in Settings) and bakes the same id into `sw.js`.
- **Service worker** (`src/app/sw/worker.ts`, compiled to `dist/sw.js` by a small plugin in `vite.config.ts`; hand-written, D-012). `strategy.ts` is a pure classifier with unit tests:
  - page navigations: network first with `cache: 'no-store'`; the cached `index.html` is used only when the network fails, so a deploy is picked up on the next load;
  - hashed files under `assets/`: cache first (their names change when their content does);
  - manifest and icons: network first with cache fallback;
  - everything cross-origin, every non-GET request and every WebSocket: not handled at all. Gemini traffic never touches the worker.
  - `install` precaches the shell and calls `skipWaiting`; `activate` deletes older caches named `interpreter-shell-*` (other sites share the `github.io` origin, so nothing else is touched) and claims clients.
- **Registration** (`src/app/pwa.ts`): production builds only, `updateViaCache: 'none'`, `update()` on load and whenever the page becomes visible. When a new worker takes control, the page asks it for its build id (a `MessageChannel` request of type `interpreter:build-id-request`) and shows "A new version is ready" with a Reload button only if that id differs from the page's own `VITE_BUILD_ID`. Without that check, the first launch after a deploy, which already loaded the new build from the network, would show the banner for nothing. If the worker does not answer within 5 seconds, a page that already had a controller counts as stale. The page never reloads by itself, because a conversation may be running.
- **Chunks.** The build emits the app's own code plus two vendor chunks, `gemini-sdk` (about 435 kB, 81 kB gzipped) and `react`, split in `vite.config.ts`. Vendor chunk names change only when the library does, so an app deploy leaves them cached. All of them are precached by the service worker.
- **Icons** are generated once with `npm run icons` (`scripts/gen-icons.ts`, Playwright rendering an SVG) and committed. The build needs no browser.
- **Demo mode** (`src/app/demo/`): in-memory stores, a canned `GeminiService`, and a scripted engine that follows the same event protocol as the real ones. No network, no microphone, no storage. It is deterministic: answer delays come from a seeded sequence and the conversation script plays once and then stays on "Listening".
- **AT-8 is reproducible.** The layout suite pins the clock (2027-01-15 10:30 UTC), the locale and the time zone, waits for every final state by test ID, and masks the build id, so the 24 screenshots in `docs/screens/` are byte-identical from run to run and a verification run leaves the repository clean. It also simulates a deploy against a small local server (`tests/e2e/at8/deployServer.ts`) to check the update banner in real WebKit.

## Test fixtures

All fixture content is invented. Generators are deterministic and their outputs are committed, because they depend on macOS voices and fonts (D-013).

| Fixtures | Generator | What it makes |
|---|---|---|
| `tests/fixtures/audio/` | `npm run fixtures:audio` (`scripts/fixtures/gen-audio.ts`) | 39 WAV files, 16 kHz mono 16-bit with a 44-byte header, from `say` and `afconvert`: 16 utterances per language, three alternating dialogues with one-second gaps, two noisy utterances, two silence files. `manifest.json` gives each segment's text, accepted transcript spellings, reference translation and position. |
| `tests/fixtures/screens/` | `npm run fixtures:screens` (`scripts/fixtures/gen-screens.ts`) | 12 chat screenshots (6 light, 6 dark) at 390 by 844 CSS px, scale 3, rendered with Playwright from the templates in `scripts/fixtures/screens/`. `manifest.json` lists every bubble: side, exact text, reference English. |
| `tests/fixtures/text/` | written by hand | 20 chat messages for AT-1, 15 English inputs for AT-3, two pasted threads. |

The shapes of all manifests are in `tests/lib/types.ts`.

## Build, deploy and tests

- `npm run build` typechecks and builds to `dist/` with base path `/interpreter/` (`vite.config.ts`).
- `.github/workflows/deploy.yml` runs on every push to `main`: typecheck, lint, build, unit tests, then deploy `dist/` to GitHub Pages. A failing step stops the deploy, so the site keeps serving the last build that passed. Tests that need the Gemini API or a browser are not run there; they run locally through `npm run verify`.
- `npm run verify` (`scripts/verify.ts`) runs AT-1 to AT-9 one after another and writes `verification/results.json`, `verification/results.md` and `verification/usage.json`. `npm run verify -- --only AT-4,AT-6` reruns some and merges them in. `npm run verify:deployed` runs AT-10 against the live site. `npm run verify -- --heldout` runs three extra checks that are not in the work order: AT-1H and AT-3H, the AT-1 and AT-3 checks on fixtures the prompts were never developed against (D-017), and AT-J, which gives the judge 78 answers whose correctness is known in advance and requires it to fail the wrong ones.
- Each acceptance test is a module `tests/at/atN.ts` exporting `run(ctx)`. `tests/lib/at.ts` gives it the app's own `GeminiService` on a cached transport, a judge, and an evidence writer.
- Real API responses are cached under `tests/.cache/` (git-ignored), keyed by a hash of the request, so reruns cost nothing. `VERIFY_FRESH=1` ignores the cache. `tests/.cache/usage.jsonl` logs every real call for the usage report.
- Meaning is graded by a judge model with written rubrics in `tests/judges/`; everything that can be checked exactly (counts, order, sides, original text, language) is checked exactly.
- Evidence written under `verification/` is scrubbed of the key, the project path and the home directory before it is saved, because it is committed.
- **End-to-end tests** (`tests/e2e/at7/`, `tests/e2e/at10/`, helpers in `tests/e2e/lib/`): each test launches its own Chromium with `--mute-audio` and the fake-device switches, so the real microphone is never opened and the machine makes no sound. The microphone is an in-page fake (`tests/e2e/lib/page-probes.ts`): `getUserMedia` is replaced by a Web Audio stream of a WAV built from the fixtures (leading silence, speech, trailing silence), written to `test-results/e2e-audio/`. Everything after `getUserMedia` is the app's real pipeline: worklet, resampler, engines, Gemini. `E2E_MIC=chromium` selects Chromium's own file-fed capture instead (D-018 explains why it is not the default). `speechSynthesis` is replaced by a silent fake that records what was asked, so a test can assert that the translation was spoken in the right language. `PLAYWRIGHT_NO_COPY_PROMPT=1` keeps the masked key out of failure artefacts.
- Browser tests are Playwright projects in `playwright.config.ts`: `at7` (Chromium, fake microphone, real API), `at8` (WebKit at 390 by 844, demo mode), `at10` (the deployed site). Traces, videos and screenshots-on-failure are off because `at7` holds the real key in the page.

## What to be careful about

- iPhone Safari needs a tap before the microphone, any `AudioContext`, and the first `speechSynthesis` utterance. `engine.start()` must run inside the tap handler.
- Never use `vh` for heights; the shell uses `dvh` and safe-area insets.
- Do not add a runtime dependency that loads from a CDN. Everything is bundled.
- A change to a model ID or API parameter starts in `docs/gemini-notes.md`.
- Half-duplex means the app is deaf while it speaks and for half a second after. Anything a person says in that window is not heard. That is the price of never translating its own voice.
- The Live engine is billed for every minute a session is open, speech or no speech, and two-way mode opens two.
- The cached AT-5 result is keyed on every file under `src/live/` and `scripts/live/`, on `tests/at/at5.ts`, and on `src/contracts.ts`, `src/core/messages.ts` and `src/config/languages.ts`. Editing any of them means the next `npm run verify` streams for about 12 minutes.
- Do not write prompt examples from the test fixtures. The held-out set (`npm run verify -- --heldout`) exists to catch prompts that only fit the data they were tuned on, and it stays honest only if no prompt is changed in response to it.
