# Interpreter: work order for a one-shot overnight build

Written 2026-12-22 by the planning session. This file is the whole task. The owner starts you, watches Milestone 0, then leaves. Nobody answers questions until morning. The owner reads `REPORT.md` when he wakes up.

## 1. Outcome

A personal web app, installable on an iPhone home screen, that translates between English and one partner language (Japanese by default). One user: the owner. Two modes:

- **Conversation**: live speech, for two people in the same room, or for listening to speech coming out of another device's speaker.
- **Text**: read pasted text or chat screenshots in English, and write replies in the partner language with a check on what is being sent.

Done means all of the following:

1. The app is deployed at an HTTPS URL on GitHub Pages and loads on a phone.
2. `npm run verify` passes every acceptance test in section 8, or each failure and each test that could not run is listed in `REPORT.md` with its evidence.
3. `REPORT.md`, `ARCHITECTURE.md`, `DECISIONS.md` and `README.md` are complete and accurate.

No overnight run can test a real iPhone microphone. Code defensively against section 5, and give the owner a five-minute phone checklist in the report.

## 2. Rules of the run

1. **Do not stop to ask.** When something is ambiguous, choose, write the choice in `DECISIONS.md` (what, why, the alternative), and continue. The only place you may wait for the owner is Milestone 0, because he is watching it.
2. **Do not end your turn before Milestone 7 is finished.** No "shall I continue" between milestones.
3. **Stay inside this folder.** Never read, write or run anything in sibling folders or elsewhere on this machine, apart from installing this project's own dependencies and tools.
4. **Outside-world actions are limited to the ones the owner named when he launched you**: creating the public GitHub repository `interpreter` under his account, pushing to its `main` branch, deploying it to GitHub Pages through GitHub Actions, calling the Gemini API at `generativelanguage.googleapis.com` with the key in `.env`, and installing npm packages and Playwright browsers. Nothing broader. No other repositories, no other hosts, no force pushes.
5. **Permission blocks.** This session runs in auto mode. If the classifier blocks an action, do not repeat the same command more than once. Find another route, or record it under "Blocked" in `REPORT.md` and carry on. Three blocks in a row pause auto mode and leave the run waiting for someone who is asleep.
6. **The key.** `GEMINI_API_KEY` lives in `.env`. Load it with dotenv inside Node scripts. Never print it, log it, echo it, put it on a command line, commit it, or give it a `VITE_` prefix. It goes to `generativelanguage.googleapis.com` and nowhere else.
7. **The repository is public.** Nothing in it may contain the key, the owner's name, his email, his location, or details of who he talks to or which apps he uses. Test fixtures are invented text. Before the first commit, set the repo-local git author email to the owner's GitHub noreply address (`gh api user` gives the id and login; the address is `<id>+<login>@users.noreply.github.com`).
8. **Docs are the truth, memory is not.** Before code depends on a Gemini model ID, parameter, limit or price, a researcher subagent reads the current official page and records it in `docs/gemini-notes.md` with the URL and the retrieval date. All model IDs live in one config file.
9. **Living architecture file.** Any commit that changes structure, data flow, configuration or a convention updates `ARCHITECTURE.md` in the same commit. Write it so someone new can follow the plumbing: what talks to what, what happens to audio and text at each step, where the key lives, and what to be careful about.
10. **Progress file.** Keep `PROGRESS.md` as a checklist of milestones and steps, updated as you go. After any context compaction, re-read this file, `PROGRESS.md` and `DECISIONS.md` before doing anything else. A fresh session must be able to resume from those three files alone.
11. **Hours are budgets, not caps.** If a milestone is going well and needs longer, keep going. If one item has made no progress for about 45 minutes, record it, leave a clear message in the UI where the feature would be, move on, and come back at the end.
12. **Verification is exhaustive.** The final sweep runs every test, not a sample.
13. **Deviations.** Environment problems and small bugs are yours to solve. An outcome vastly different from what this order expects goes at the top of `REPORT.md`, and the run continues under a stated assumption.

## 3. Team: orchestrator and Opus subagents

You are the orchestrator. Delegate heavily. Anything that can be specified as "these directories, this contract, these tests" goes to a subagent. Keep for yourself: the contracts, sequencing, integration, every git write, deploys, and the four top-level documents.

There are three roles, each with a brief in `briefs/`:

- `briefs/researcher.md`: reads current documentation and writes verified notes.
- `briefs/builder.md`: implements one module against a contract and makes its tests pass.
- `briefs/verifier.md`: runs acceptance tests and audits code it did not write. It reports and never fixes.

Spawn general-purpose subagents. Begin every delegation with "Read briefs/<role>.md and follow it", then give the task.

All subagents run on Opus. The owner's launch command sets `CLAUDE_CODE_SUBAGENT_MODEL=opus` and `CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1`. In Milestone 0, spawn one subagent, have it state the model it is running on, and record the answer in `PROGRESS.md`. If it is not an Opus model, say so in the preflight line and continue.

Working rules:

- **One writer per directory at a time.** Every builder brief names the directories it owns, the contract it implements, the tests it must pass, and what it must not touch.
- **Only the orchestrator runs git write commands.** Subagents return work; you review, integrate and commit.
- **Run builders in parallel** wherever their directories do not overlap. After Milestone 1, the builders for Milestones 2, 3, 4 and 5 can run at the same time.
- **Verifiers stay independent.** A verifier never receives the builder's reasoning, only the contract, the tests and the code. When it finds a failure, a builder fixes it and the verifier runs again.
- **Briefs are self-contained.** A subagent sees none of this conversation. Give it the relevant sections of this file by path, the contract file, and the exact command that proves it is done.

## 4. Product specification

### 4.1 Conversation mode

**Two-way.** The phone sits between two people. Each speaks their own language. The screen shows a running list of rows, each with the original words and the translation, and the app speaks the translation.

**Listen.** One direction only, partner language to English, continuous captions, with speech into headphones as an option. Used for announcements, or for a call playing on another device's speaker.

**Engines.**

- *Live engine* (default when available): the Gemini Live API in translation mode. Each session has exactly one target language and no source-language setting. With `echoTargetLanguage: false`, a session stays silent for speech already in its target language. Two-way mode therefore runs two sessions on the same microphone stream, one targeting the partner language and one targeting English. Listen mode runs one session targeting English. First find out by experiment what each session emits for speech already in its own target language (an input transcript only, or nothing), write the finding in `docs/gemini-notes.md`, and build the coordinator on the observed behaviour.
- *Standard engine* (fallback, and selectable in settings): split speech into utterances with voice activity detection, plus a manual "end turn" button. Send each utterance as 16 kHz mono WAV to a current Gemini multimodal model with structured JSON output: detected language, transcript, translation, reading. Show the row and speak the translation with the browser's speech synthesis.
- *Automatic fallback*: if the Live engine cannot start (model not available to this key, socket error, three failed reconnects), switch to the Standard engine and show a small banner saying so.

**Feedback protection.** When the app speaks through the phone speaker, the microphone hears it. In two-way mode that would be translated back in a loop. Run half-duplex: send no microphone audio while translated audio is playing, plus a short tail. Also request `echoCancellation` and `noiseSuppression` from `getUserMedia`.

**Controls.** One large start and stop control. Two-way or Listen. Speech output on or off. Manual direction buttons that force one direction for noisy rooms. A "show to the other person" view with the partner-language text large enough to read at arm's length.

**Readings (priority 2).** A toggle that shows romaji under Japanese lines, fetched by a separate text call that never delays the row itself.

### 4.2 Text mode

**Read.** Input is pasted text, or one or more screenshots of a chat (paste from clipboard, photo picker, drag and drop on desktop). Output: a one or two sentence gist, then every message in order with who said it (for screenshots, left-side bubbles are "them" and right-side bubbles are "me"), the original text, the English translation, and a short note only where tone, slang or ambiguity changes the meaning.

**Reply.** The owner types English (the iOS keyboard already offers dictation). The app returns the reply in the partner language in the chosen register: casual, polite (default), or formal. It shows the reply, a romaji reading (toggle), and a back-translation produced by a separate call that sees only the partner-language text, so it is an independent check on what would be sent. A copy button. An "alternatives" button that gives two other phrasings. When a thread from Read is on screen, the reply uses it as context.

**Explain (priority 2).** Tapping a message gives a word-by-word gloss.

### 4.3 Settings and history

- API key: entered by the owner on his phone, stored in that browser's local storage only, shown masked, with a "test key" button and a clear error for a bad key.
- Partner language (default `ja`), default register, engine, speech output, readings.
- History: sessions saved on the device in IndexedDB, listed by date, exportable as Markdown, deletable one by one or all at once.

Build the language pair as configuration. Adding Korean later should be a settings change, not a code change.

### 4.4 Out of scope

Translating a call that is running on the same phone (iOS does not allow a second app to use the microphone during a call), a native app, accounts, and any server that holds the key.

## 5. iPhone Safari constraints

These cannot be tested tonight. Code for them and list them in the phone checklist.

- The microphone works only on HTTPS pages and only after a tap. Ask for permission from a button press and explain a refusal in plain words.
- An `AudioContext` must be created or resumed inside a tap. The hardware sample rate is usually 44.1 or 48 kHz, so capture with an AudioWorklet and resample to 16 kHz yourself.
- Do not depend on `MediaRecorder` output formats. Encode WAV in the page.
- The first sound and the first `speechSynthesis` utterance must start from a tap. Voices load asynchronously. Pick a voice for the right language, and handle the case where none exists.
- With the microphone open, Safari may route playback to the quiet earpiece speaker or lower the volume. Note it in the report as a thing to check.
- A locked or sleeping screen stops everything. Use the Wake Lock API where it exists and degrade without it.
- Home-screen apps can ask for microphone permission again on each launch. Handle it without breaking state.
- Use dynamic viewport units and safe-area insets. No horizontal scrolling at 390 px wide. Tap targets at least 44 px.
- No runtime dependency on a CDN. Bundle everything, including any VAD or WASM assets.

## 6. Architecture constraints

- Static site: Vite, React, TypeScript. No backend.
- The official `@google/genai` SDK in the browser where it works, and a raw WebSocket where it does not.
- Google recommends ephemeral tokens for client apps. This app has no server to mint them and exactly one user, so it calls Gemini with the key held on the device. Record that trade-off in `ARCHITECTURE.md`.
- Hosting: GitHub Pages, deployed by a GitHub Actions workflow from `main`. Set the Vite base path for a project site.
- PWA: manifest, icons, standalone display, iOS meta tags, and a service worker that caches the app shell only and never serves a stale build after a deploy.
- Suggested layout, one owner per directory:
  - `src/contracts.ts`: shared types and interfaces. Owned by the orchestrator, written in Milestone 1.
  - `src/audio/`: capture worklet, resampler, WAV encoder, voice activity detection, 24 kHz PCM player, half-duplex gate.
  - `src/gemini/`: client factory, model config, utterance translation, text translation, screenshot reading, reply writing, back-translation, readings.
  - `src/live/`: Live session wrapper, two-session coordinator, reconnection.
  - `src/features/conversation/`, `src/features/text/`, `src/features/settings/`, `src/features/history/`.
  - `src/app/`: shell, navigation, PWA.
  - `tests/`: unit, integration, end-to-end, fixtures, judges. `scripts/`: fixture generation, verify, deploy checks.

## 7. Gemini starting facts

The planning session read Google's Live translation page on 2026-12-22. Confirm each point against the live page before relying on it.

- Page: `https://ai.google.dev/gemini-api/docs/live-api/live-translate`
- Model: `gemini-3.5-live-translate-preview` (a preview model).
- Config: `responseModalities: [AUDIO]`, `inputAudioTranscription: {}`, `outputAudioTranscription: {}`, `translationConfig: { targetLanguageCode, echoTargetLanguage }`.
- Input: 16-bit PCM, 16 kHz, mono, little-endian, MIME `audio/pcm;rate=16000`, about 100 ms per chunk. Output: 16-bit PCM, 24 kHz, mono.
- Translation only: no system instructions, no tools, no text input.
- The WebSocket example authenticates with the key in the URL's `key` parameter.
- Stated limits: input-transcript language detection can be wrong, background noise is not fully filtered, voices can drift.
- Not stated on that page: session length limits, reconnection, pricing, rate limits. Find them and handle them.

Everything else is for the researcher to establish from `https://ai.google.dev/gemini-api/docs`: which current models to use for text, images and audio understanding, structured output syntax, rate limits and pricing for this key's tier.

## 8. Acceptance tests

`npm run verify` runs AT-1 to AT-9 and writes `verification/results.json` and a readable table. AT-10 runs after each deploy.

**Fixtures.** Generate speech on this Mac with `say` (list voices with `say -v '?'`, choose a `ja_JP` voice and an `en_US` voice) and convert with `afconvert` to 16 kHz mono WAV. At least 12 utterances per language covering: a greeting, a question, numbers and a price, a date and time, a place name, one sentence over 20 seconds, casual speech, polite speech, and a one-word interjection. Also three two-speaker dialogues that alternate languages with one-second gaps, one utterance over low background noise, and one file of silence. Chat screenshots are rendered with Playwright from HTML templates.

**Judging.** Use exact checks wherever one exists (counts, order, speaker side, original text). Use a judge call to a Gemini text model, with a strict written rubric returning pass or fail and a reason, only for meaning. Keep judge prompts in `tests/judges/` and save judge outputs with the results.

| ID | What | Pass bar |
|---|---|---|
| AT-1 | Text, partner language to English: 20 invented chat messages with slang, emoji, sentence-final particles and polite forms | Judge passes at least 90%. Every failure listed. |
| AT-2 | Screenshot reading: at least 8 synthetic chat screenshots at iPhone size, light and dark, with emoji, a long message and a multi-line message | Every message found, in order, on the correct side. Original text at least 95% character-accurate. Translations judged at least 90%. |
| AT-3 | Replies: 15 English inputs in each of 3 registers | Independent back-translation judged equivalent at least 90%. Register judged correct at least 90%. |
| AT-4 | Standard engine: every audio fixture | Detected language correct on all. Transcript similarity at least 0.85. Translation judged at least 90%. Silence produces no row. |
| AT-5 | Live engine: every fixture streamed in real time through the two-session coordinator | The correct session answers and the other stays silent. Translation judged at least 85%. Dialogues give rows in the right order and direction. Silence gives nothing. A 10-minute loop ends connected. A forced socket close recovers within 5 seconds. Report median and 90th percentile time to first translated output. |
| AT-6 | Half-duplex | A test proves no microphone audio is sent during playback and its tail, and that feeding the app its own output does not start a loop. |
| AT-7 | End to end in Chromium with a fake microphone fed from WAV files and real Gemini calls | Two-way on each engine, Listen, Read from text, Read from a screenshot, Reply with copy, key entry and bad-key error, history surviving a reload, and a clear offline state all pass. |
| AT-8 | Layout in WebKit at 390 by 844 with capture and network mocked | No horizontal overflow, tap targets at least 44 px, safe areas respected. Screenshots of every screen, light and dark, saved to `docs/screens/`. |
| AT-9 | Build hygiene | Typecheck, lint and unit tests pass. Build is clean. Neither `dist/` nor git history contains the key value or anything matching `AIza[0-9A-Za-z_-]{35}`. No personal information. |
| AT-10 | Deployed site | HTTPS 200, manifest, service worker and icons reachable, and a smoke subset of AT-7 passes against the live URL. |

If the Live model is not available to this key, mark AT-5 as NOT RUN with the exact error, make the Standard engine the default, and continue.

**API usage guard.** Cache real API responses under a git-ignored directory, keyed by a hash of the request, so reruns cost nothing. Run API tests sequentially. Aim to stay under about 1,500 non-streaming requests and about 60 minutes of Live streaming for the whole night. On HTTP 429, back off and retry. If the key runs out of quota or hits a billing error, stop real calls, mark the remaining API tests NOT RUN, and keep building against recorded responses.

## 9. Milestones

Expected hours are budgets. Deploy at the end of every milestone whose tests pass, so the URL always serves the newest passing build.

### Milestone 0: preflight, with the owner watching (about 15 minutes)

Do every outside-world action once, now, so that any permission prompt appears while someone can answer it.

1. Print the versions of `claude`, `node`, `npm`, `git` and `gh`. Check `gh auth status`. Check that `.env` defines a non-empty `GEMINI_API_KEY` without printing it. Check that `say` has a Japanese voice and that `afconvert` exists.
2. `git init`, set the repo-local author email to the GitHub noreply address, make the first commit.
3. Create the public repository `interpreter` under the owner's account with `gh`, set it as `origin`, push `main`.
4. Add the Pages workflow, enable Pages for GitHub Actions, deploy a placeholder page, and confirm the URL answers over HTTPS.
5. Make one real Gemini text call with the key, and open one Live translation session to confirm this key can reach the preview model.
6. Install Playwright with Chromium and WebKit.
7. Spawn one subagent and record the model it reports.
8. Print exactly one of these lines, then continue without waiting unless the second applies:
   - `PREFLIGHT PASSED: safe to leave. URL: <url>`
   - `PREFLIGHT NEEDS YOU: <the exact step the owner must take>` and wait for him.

If the repository or Pages cannot be created at all, say so in the preflight line, continue the build locally, and put the two or three commands the owner needs in the report.

### Milestone 1: foundations (about 1 hour)

Researcher writes `docs/gemini-notes.md`. Orchestrator writes `src/contracts.ts`, scaffolds the app, the test harness, the response cache, the fixture generators and `npm run verify`. Builders generate every fixture.

### Milestone 2: Text mode (about 1.5 hours)

Read and Reply, end to end. AT-1, AT-2, AT-3.

### Milestone 3: Conversation on the Standard engine (about 1.5 hours)

Audio capture, voice activity detection, utterance translation, speech output, half-duplex gate. AT-4, AT-6.

### Milestone 4: Conversation on the Live engine (about 2 hours)

Session wrapper, two-session coordinator, Listen mode, reconnection, automatic fallback. AT-5.

### Milestone 5: shell (about 1 hour)

Settings, history, PWA, mobile layout, error and offline states. AT-8.

### Milestone 6: verification sweep (about 1.5 hours)

Verifier subagents run every acceptance test from a clean checkout and audit the code against section 5 and rule 7. Builders fix. Repeat until clean or until a failure is understood and written down. AT-7, AT-9, then deploy and AT-10.

### Milestone 7: documents

Finish `REPORT.md`, `ARCHITECTURE.md`, `DECISIONS.md` and `README.md`. Tag `v1.0.0`. Print `RUN COMPLETE` with the URL.

## 10. REPORT.md

Write it for a reader who remembers nothing about this order. Sections, in this order:

1. **At a glance.** The URL. What works. What does not. Anything vastly different from what this order expected.
2. **Phone checklist (five minutes).** Numbered steps from opening the URL in Safari, adding it to the home screen, pasting the key and testing it, through one try of each mode. For every step: what he should see, and what to note down if he does not. Then the section 5 risks to watch for.
3. **Verification table.** Every acceptance test with PASS, FAIL or NOT RUN, the numbers, and the path to the evidence.
4. **Decisions and assumptions.** From `DECISIONS.md`, most consequential first.
5. **Blocked.** Every action auto mode refused, and what was done instead.
6. **Gemini usage.** Requests by model, minutes streamed, and a cost estimate if pricing is documented.
7. **How it works.** Ten lines, then a pointer to `ARCHITECTURE.md`.
8. **Next steps.** Ranked.
9. **One-shot scorecard.** For each milestone: how many fix loops it needed, which subagents worked on it, and what had to be reworked. This build is also a test of how far a single work order gets, so be exact and unflattering.

`README.md` is public. It states only what verification proved, says the app needs the user's own Gemini key, and makes no claim about iPhone behaviour that was not tested.
