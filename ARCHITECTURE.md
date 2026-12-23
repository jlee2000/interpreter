# Architecture

How the app is put together: what talks to what, what happens to audio and text at each step, where the key lives, and what to be careful about. This file changes in the same commit as any change to structure, data flow, configuration or a convention.

Status: written during Milestone 1. Sections marked *planned* describe the contract that modules are being built against; they are rewritten as each module lands.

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
| `src/config/languages.ts` | The language pair as data: home language, partner languages, registers, reading system, defaults. |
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
| `src/app/` | Shell: tab navigation, offline banner, demo mode, service worker registration. |
| `public/` | Manifest, icons, service worker. |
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
- **Never:** printed, logged, committed, or sent to any other host. `no-console` lint rules allow only `console.warn` and `console.error`, and error details are scrubbed before display.

## Data flow: conversation (*planned*)

```
tap Start
  └─ ConversationController picks an engine (settings.engine; `auto` = Live, falling back to Standard)
       └─ engine.start(): unlock audio output, ask for the microphone, acquire the wake lock

MicSource: getUserMedia (echoCancellation, noiseSuppression) → AudioWorklet → resample to 16 kHz → 100 ms Int16 frames
  └─ HalfDuplexGate.blocked?  yes → the frame is dropped: nothing leaves the device while the app is making sound
                              no  → engine consumes the frame

Standard engine: frames → VadSegmenter → one utterance → WAV → GeminiService.translateUtterance (one JSON call)
                 → row on screen → SpeechOutput speaks the translation (gate closed while it speaks, plus a tail)

Live engine:     frames → coordinator → one or two Live sessions (each has one target language)
                 → transcripts stream into a row → 24 kHz audio → PcmPlayer (gate closed while it plays, plus a tail)
```

Two-way mode on the Live engine runs two sessions on the same microphone stream, one targeting the partner language and one targeting English; a session stays silent for speech already in its target language. Listen mode runs one session targeting English.

If the Live engine reports `live-unavailable` (model not available to the key, socket error, three failed reconnects), the controller starts the Standard engine and shows a banner.

## Data flow: text (*planned*)

- **Read:** pasted text or screenshots → one structured-output call → gist plus an ordered list of messages (speaker, original, English, optional note).
- **Reply:** English in → reply in the partner language at the chosen register. Then two independent calls that never delay the reply: a reading (romaji), and a back-translation that is given only the partner-language text, so it checks what would actually be sent.

## Storage

| What | Where | Notes |
|---|---|---|
| API key | `localStorage` | This browser only. |
| Settings | `localStorage` | Merged over defaults from `src/config/languages.ts`. |
| History | IndexedDB | Sessions with their rows or results. Export as Markdown. Delete one or all. |
| App shell | Cache Storage (service worker) | Built files only. API calls are never cached. |

## Build, deploy and tests

- `npm run build` typechecks and builds to `dist/` with base path `/interpreter/` (`vite.config.ts`).
- `.github/workflows/deploy.yml` builds on every push to `main` and deploys `dist/` to GitHub Pages.
- `npm run verify` runs the acceptance tests in order and writes `verification/results.json` and `verification/results.md`.
- Real API responses are cached under `tests/.cache/` (git-ignored), keyed by a hash of the request, so reruns cost nothing.

## What to be careful about

- iPhone Safari needs a tap before the microphone, any `AudioContext`, and the first `speechSynthesis` utterance. `engine.start()` must run inside the tap handler.
- Never use `vh` for heights; the shell uses `dvh` and safe-area insets.
- Do not add a runtime dependency that loads from a CDN. Everything is bundled.
- A change to a model ID or API parameter starts in `docs/gemini-notes.md`.
