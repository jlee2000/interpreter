# Decisions

Choices made during the unattended run, each with what, why and the alternative. Newest at the bottom; `REPORT.md` re-orders them by consequence.

## D-001: commit author name is the GitHub login

- **What:** the repo-local `user.name` is set to the GitHub login and `user.email` to the GitHub noreply address.
- **Why:** the repository is public and must not contain the owner's name. Commit metadata is part of the repository, and the machine's global git name may be a real name.
- **Alternative:** keep the global git name. Rejected because it could publish a real name in every commit.

## D-002: Live model is `gemini-4-live-translate`, not the preview ID in the work order

- **What:** the Live engine targets `gemini-4-live-translate`. The work order named `gemini-3.5-live-translate-preview`.
- **Why:** Google's Live translation page, read on 2026-12-22, names `gemini-4-live-translate` as the stable model and says it replaces the preview ID with no other code changes. Both IDs reached `setupComplete` with this key during preflight. A stable ID is less likely to be switched off. The work order says docs are the truth.
- **Alternative:** keep the preview ID. Rejected because a retired preview would break the app with no code change on our side. The ID lives in one config file, so switching back is a one-line edit.

## D-003: TypeScript 6.0, not 7

- **What:** TypeScript is pinned to `~6.0.3`.
- **Why:** `typescript-eslint` 8.77 declares `typescript <6.1.0` as its peer range, and lint is part of AT-9.
- **Alternative:** TypeScript 7 with lint running on an unsupported compiler. Rejected: an unsupported pairing is a likely source of false lint failures.

## D-004: the Gemini SDK client is always created with `apiVersion: 'v1beta'`

- **What:** every `GoogleGenAI` client sets `httpOptions: { apiVersion: 'v1beta' }`.
- **Why:** in preflight, `ai.live.connect` with default options failed the WebSocket handshake with HTTP 404, and the same call with `v1beta` set explicitly connected. The docs examples set it explicitly too.
- **Alternative:** a hand-written WebSocket client. Kept in reserve: `scripts/preflight-live-raw.mjs` proves the raw route works if the SDK stops working in the browser.

## D-005: models and settings come from the researcher's notes

- **What:** text and audio understanding use `gemini-3.5-flash-lite` (thinking `MINIMAL`); screenshots and the test judge use `gemini-helium` (thinking `LOW`); Live uses `gemini-4-live-translate`; every client sets API version `v1beta`; structured output uses `responseJsonSchema`.
- **Why:** `docs/gemini-notes.md`, read and tested on 2026-12-22. Flash-Lite is the docs' pick for translation and JSON extraction, answered in 1.0 to 1.6 s, and returned "no speech" for silence where Helium invented words. Helium read a test screenshot exactly and supplied tone notes that Flash-Lite did not. Using a different, stronger model as judge keeps grading independent of the model being graded.
- **Alternative:** Helium for everything (slower, hallucinated on silence), or the 3.6 to 3.8 Flash models (the docs now steer away from them).

## D-006: the half-duplex gate sends silence, not nothing

- **What:** while the app is making sound, and for a short tail after, the Live engine replaces each microphone frame with a zero-filled frame of the same length. The Standard engine simply drops the frames.
- **Why:** the work order says to send no microphone audio during playback. An experiment (`docs/gemini-notes.md`, E5) showed that a Live session that receives no frames at all stops translating the end of the sentence in progress until audio flows again. Zero-filled frames contain no microphone audio, so the feedback protection is the same, and the translation finishes.
- **Alternative:** send nothing. Rejected: the last phrase of each utterance arrived seconds late or never.

## D-007: two-way mode on the Live engine speaks after the speaker pauses

- **What:** captions stream while a person talks, but in two-way mode the translated audio is held and played once local voice detection hears a pause. During playback and its tail the microphone is gated.
- **Why:** the Live model interprets simultaneously: translated audio arrives while the person is still mid-sentence. Playing it at once would close the half-duplex gate and throw away the rest of what they are saying. Two people sharing one phone take turns anyway.
- **Alternative:** play at once and lose the rest of the sentence; or play at once with no gate and risk a feedback loop. Both rejected.

## D-008: Listen mode does not gate the microphone

- **What:** in Listen mode, speech output is off by default; when it is turned on, translated audio plays at once and the microphone keeps listening.
- **Why:** Listen is for continuous speech (an announcement, a call on another device) and the work order describes its speech output as going into headphones. Gating would drop the source speech every time a phrase was spoken. There is no loop risk: the only session targets English and stays silent for English speech (experiment E1).
- **Alternative:** gate as in two-way mode. Rejected: captions would have holes. If the phone's own speaker is used, the English audio can leak into the microphone and lower recognition quality; the screen says to use headphones.

## D-009: voice activity detection is a small energy detector, not a neural model

- **What:** the Standard engine splits speech with an adaptive energy threshold written in TypeScript, plus the manual "end turn" button.
- **Why:** nothing to download, no WASM, no CDN, works offline in the bundle, and trivially testable. Section 5 forbids runtime CDN dependencies and a bundled neural VAD would add megabytes.
- **Alternative:** a bundled Silero-style model. Better in loud rooms; kept as a next step. The manual direction and end-turn buttons cover noisy places for now.

## D-010: a demo mode exists at `?demo=1`

- **What:** with `?demo=1` the app uses canned data, no network, no microphone and no storage, and shows a "Demo" chip.
- **Why:** AT-8 needs every screen filled with realistic content in WebKit with capture and network mocked. It also lets the owner look at the app before entering a key.
- **Alternative:** mock at the network layer in the test only. Rejected: the Live WebSocket and the microphone are much harder to fake faithfully from outside than from inside.

## D-011: the engine setting has three values

- **What:** `auto` (Live, falling back to Standard automatically), `live` (Live only: a failure is shown, no fallback), `standard`. When this was written `auto` was the default; D-022 later made `standard` the default.
- **Why:** the end-to-end test must be able to prove each engine on its own; with a silent fallback a broken Live engine could pass as "Live".
- **Alternative:** two values. Rejected for the reason above.

## D-012: the service worker is hand-written

- **What:** about a hundred lines, no Workbox or plugin: network-first for the page, cache-first for hashed assets, nothing for other origins, old caches deleted on activate.
- **Why:** "never serve a stale build after a deploy" is easiest to guarantee, and to read, in code we wrote.
- **Alternative:** `vite-plugin-pwa`. More features than needed and one more dependency to trust.

## D-013: generated fixtures are committed

- **What:** the synthetic WAV files and chat screenshots are in the repository.
- **Why:** they come from macOS voices and fonts, so they cannot be regenerated identically on another machine, and a clean checkout must be able to run the tests.
- **Alternative:** regenerate on demand. Rejected: not reproducible.

## D-014: extra personal terms for the hygiene scan live in a git-ignored file

- **What:** AT-9 scans the build, the tracked files and git history for the key, key-shaped strings, email addresses, home-directory paths, the operating-system user name, and any terms listed in `.pii-terms.local`, which is git-ignored.
- **Why:** a public repository cannot contain a list of the owner's personal details to search for.
- **Alternative:** scan for generic patterns only. Weaker.

## D-015: the capture worklet is a hashed same-origin file

- **What:** the AudioWorklet processor is a plain JavaScript file emitted by the build as its own asset and precached by the service worker.
- **Why:** Safari may refuse to load a worklet module from a `blob:` or `data:` URL, and a same-origin file also works offline once cached.
- **Alternative:** build the processor from a string at runtime. Fewer files, but it relies on behaviour that could not be tested on an iPhone tonight.

## D-016: numbers chosen for audio, all untested on a real iPhone

- **What:** utterances end after 700 ms of silence (the longest pause inside any test sentence is 440 ms); the half-duplex tail is 500 ms; speech synthesis is given 4 s to start and 4 s plus 180 ms per character to finish before the app stops waiting for it; an `AudioContext` that stays interrupted for more than 1 s ends the conversation with a "microphone was taken" message.
- **Why:** each is the smallest value that passed the audio fixtures and the half-duplex proofs with a margin. They are constants at the top of their modules.
- **Alternative:** expose them in Settings. Not worth the screen space until a real phone shows which ones need changing.

## D-017: a held-out set measures the text features beside AT-1 and AT-3

- **What:** two extra result rows, AT-1H and AT-3H, run the AT-1 and AT-3 checks (same judge, rubrics and bars) on 20 messages and 15 reply inputs written by an author who was not allowed to see the prompts, after the prompts were finished. No prompt is changed in response to them.
- **Why:** the prompts were developed against the AT-1 and AT-3 fixtures, and the builder reported that some prompt examples had been written after reading them (three were near-copies of AT-1 reference answers; the orchestrator removed those and AT-1 still passed 20 of 20). A score on the development set says little about new messages. The held-out rows are the honest estimate.
- **Also:** AT-J checks the judge itself. Meaning is graded by a model, and a judge that passes everything would make every score meaningless. AT-J gives it 48 answers that are wrong in one known way (literal slang, a swapped subject, a changed number, a refusal turned into an acceptance, the wrong register, the wrong language) and 30 that are right, and requires at least 95% of the wrong ones rejected and 90% of the right ones accepted.
- **Alternative:** report AT-1 and AT-3 alone. Rejected: the report would overstate what was proven.

## D-018: the end-to-end microphone is faked inside the page

- **What:** AT-7 and AT-10 replace `getUserMedia` in the page with a Web Audio stream of the fixture WAV. The work order asked for Chromium's fake microphone fed from WAV files (`--use-file-for-fake-audio-capture`).
- **Why:** on this Mac, Chromium's audio capture never delivers a stream to the page: `getUserMedia({ audio })` stays pending with or without a WAV file, with every combination of audio-processing constraints, in headless shell and full Chromium, inside and outside the sandbox. Video capture and audio output work. A macOS microphone permission prompt for the test browser may be the cause and may still be on screen. The in-page fake delivers the same audio to the same code: everything after `getUserMedia` is the app's real pipeline.
- **What this does not test:** the browser's own `getUserMedia` constraints (echo cancellation, noise suppression) and its permission flow. Those are covered by unit tests with fake `mediaDevices` and remain on the phone checklist.
- **Alternative:** `E2E_MIC=chromium` runs the suite on Chromium's file-fed capture. It fails within 10 seconds on this machine with a clear message.

## D-019: the Live engine talks to the API over a plain WebSocket, not the SDK

- **What:** `src/live/session.ts` is a hand-written client on the standard WebSocket API. The SDK is used for every non-streaming call.
- **Why:** the Live protocol is small (one setup message, audio frames, a few message kinds); the same code runs in browsers and in Node 22, so AT-5 tests the code path the phone uses; close codes and reasons reach the coordinator directly, and the bad-key, unavailable and retry decisions depend on them. The SDK's Live path had not been run in a browser and failed with its default API version in preflight (D-004).
- **Alternative:** `ai.live.connect` with `v1beta`. It works in Node. Rejected for Live because it was unverified in Safari and puts a layer between the close codes and the coordinator. The work order allows a raw WebSocket where the SDK does not work.

## D-020: how the Live engine draws rows and survives bad sessions

- **What:** a row closes after 1.5 s without new text (3.5 s if its translation looks unfinished) or when the other session opens one, and still accepts a late translation tail for 10 s. A session that goes quiet for 30 s with its socket open is replaced. Reconnection starts at once, races a second attempt after 1 s, allows 7 s per attempt, and gives up after three rounds.
- **Why:** the model sends no end-of-turn signal, lets translated audio trail its text by up to 13 s, sometimes falls tens of seconds behind, and in one 10-minute run stopped translating for over two minutes without closing. Each number is the smallest that kept the recorded runs correct when replayed offline.
- **Alternative:** wait for the audio before closing a row. Rejected: it merged the next utterance into the row.

## D-021: two things tried for Live quality and not adopted

- **What:** (1) No system instruction is sent to the Live model. (2) When a translation is cut short, the next text from that session is not moved back into the earlier row.
- **Why:** both were measured. (1) An instruction asking for complete, faithful translation of everything said was accepted by the API, but in a same-schedule A/B it made each session also write text in the other language, broke two control sentences that had passed, and slowed first output. (2) Replayed over two recorded 10-minute runs, moving text back fixed no segment and made five worse, because when the model drops the end of a sentence the "tail" that arrives next is really the start of the following translation. Waiting longer (20 s) for a late tail did help: two segments fixed, none worse, and that is kept.
- **Alternative:** ship either change untested. Rejected.

## D-022: the default engine is Standard, not Live

- **What:** a fresh install uses the Standard engine for conversation. Live is one setting away (Settings, Conversation engine: "Live, with automatic fallback" or "Live only"). The work order made Live the default whenever it is available.
- **Why:** Live is available, but it did not meet the work order's own bar. On the same synthetic speech, the Standard engine got the language, the transcript and the translation right on 51 of 51 segments (AT-4). The Live engine's translations were judged correct on 69% to 78% of segments across four full 10-minute runs (AT-5 bar: 85%); it never translated the one-word English interjection "Awesome!" in any run (the Japanese one, なるほど, it did translate); in one run a session stopped translating for over two minutes without closing; and the first translated words arrived a median of about 5 seconds after speech began, with one play in ten taking 15 seconds or more, or getting no answer. The Standard engine answers 1.3 to 3.1 seconds after a person stops speaking. Live also bills about $0.037 per session-minute whether or not anyone speaks (two sessions in two-way mode); Standard costs a fraction of a cent per utterance. The work order's rule for an unavailable Live model is "make the Standard engine the default"; a Live model that fails its acceptance bar is the same situation in substance.
- **What is lost:** captions that appear while a person is still speaking. With Standard, a caption appears after each pause, and unbroken speech is cut every 30 seconds.
- **Caveat:** every measurement used computer-generated voices. Real speech on a real phone could favour either engine. The phone checklist asks for a try of both. The comparison is also uneven: the Standard figure comes from one real run of 51 requests, the Live figure from four runs; and neither test plays the app's voice aloud, so neither measures what half-duplex makes the app miss while it is speaking.
- **Alternative:** keep Live as the default because the order says so. Rejected: it would ship, as the first thing the owner hears, the engine that failed its test.
- **To reverse:** change `engine` in `src/config/defaults.ts`, or just pick Live in Settings.
