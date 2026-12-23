# Live engine audit: `src/live/` and how the app drives it

Auditor: verifier (independent). Date: 2026-12-23. Judged against `WORK_ORDER.md` sections 2, 4.1, 5, 6, 7 and 8, `src/contracts.ts`, and `docs/gemini-notes.md` section 1. The earlier audit (`verification/audit/code-audit.md`, findings A-01 to A-14) is not repeated here. Where something here is the Live version of an A-finding, it says so.

Constraints of this audit:

- No Gemini call and no Live session was made. Everything run here is offline: Vitest, `tsc`, ESLint, AT-6, and repro scripts that drive the real engine, coordinator, row tracker and gate against fake sockets on a manual clock.
- AT-5, AT-7 and AT-10 were not run.
- `scripts/live/replay-eval.ts` was not run, because it calls the judge. `scripts/live/replay.ts` (no network) was run once.

Every repro script is in `verification/audit/repro/` and its output is in `verification/audit/logs/live-repro-*.log`.

---

## 1. Command outputs (verified by running)

| Command | Result line | Log |
|---|---|---|
| `npx vitest run tests/unit/live tests/at6` | `Test Files 8 passed (8)`, `Tests 99 passed (99)`, exit 0. Per file: coordinator 16, engine 18, protocol 16, rows 19, session 7, at6/gate 11, at6/standard 8, at6/live 4 | `logs/live-vitest.log`, `logs/live-vitest-verbose.log` |
| `npm run verify -- --only AT-6` | `=== AT-6: PASS (1 s) 23 of 23 half-duplex proofs passed across 3 files.`, exit 0. Side effect: this command rewrote `verification/results.json`, `results.md`, `usage.json` and `verification/at6/*` | `logs/live-verify-at6.log` |
| `npx tsc --noEmit -p tsconfig.json` | no output, exit 0 | `logs/live-tsc.log` |
| `npx eslint src/live tests/unit/live tests/at6 tests/at/at5.ts scripts/live` | no output, exit 0 | `logs/live-eslint.log` |
| `npx tsx verification/audit/repro/live-halfduplex.mts` | Real gate, 8 two-way scenarios: **0 leaked frames** in every one. Listen mode: 132 of 208 frames during playback were real audio (by design, D-008) | `logs/live-repro-halfduplex.log` |
| `npx tsx verification/audit/repro/live-network-loss.mts` | 1 s outage: recovered. 2 s, 3 s and 10 s outages: `gave up 1360 ms after the drop with {"kind":"live-unavailable",...}` | `logs/live-repro-network-loss.log` |
| `npx tsx verification/audit/repro/live-leaks.mts` | 60 start/stop cycles of 6 kinds: 0 microphone or player listeners left, 0 of 160 sockets left open, 0 events after stop or error. The 2 timers still pending after the last cycle were gone 31 s later | `logs/live-repro-leaks.log` |
| `npx tsx verification/audit/repro/live-speech-erased.mts` | `ja-long`: 62 of 215 speech frames replaced by silence (29%), from 16.9 s. `en-long`: 26%. Dialogue turns after the first: 0 to 100% erased (see L-03, L-10) | `logs/live-repro-speech-erased.log` |
| `npx tsx verification/audit/repro/live-jitter.mts` | Frames held up 180 ms: `RRRRRZRRRRRRR` (13 frames for 1.2 s). Held up 300 ms: `RRRRRZZRRRRRRR` (14 frames) | `logs/live-repro-jitter.log` |
| `npx tsx verification/audit/repro/at5-attribution.mts` | Baseline reproduces the evidence: right session 36/41, dialogues 3/3, silence 2/2. After injecting a wrong-session answer and two silence hallucinations: right session **still 36/41**, silence **still 2/2** | `logs/live-repro-at5-attribution.log` |
| `npx tsx scripts/live/replay.ts tests/.cache/live/instruction-with.jsonl` | rows `live-2` and `live-6` are `en->ja` rows with an empty original and an English "translation" (see L-01) | (console; quoted in L-01) |
| Key scan: Python reads the key from `.env` in memory and prints nothing. It searches 1,279 files under `verification/`, `tests/.cache/`, `docs/experiments/`, `dist/` and `test-results/` for the key, its URL-encoded form, `AIza[0-9A-Za-z_-]{35}` and every `key=` value | 0 files with the key or a key-shaped string. The only `key=` values are source text (`${encodeURIC…`) and docs placeholders (`…`) | (console) |
| Current AT-5 cache key, recomputed offline in Python with the same inputs as `cacheKey()` | `7e30db502f39cd3d0135d5cc`. The evidence in `verification/at5/` is from `5bda04c6953365a739490979` (see L-04) | (console) |

---

## 2. Half-duplex in the Live engine (work order 4.1; D-006, D-007, D-008)

### Paths by which a microphone frame reaches a session

1. `mic.onFrame` → `engine.onFrame` (`engine.ts:112-123`). If `gate.blocked`, a zero frame is sent instead. Otherwise the frame goes to the meter and then to `send`.
2. `send` → `coordinator.pushFrame` (`coordinator.ts:218-231`). Each ready session gets the frame, or zeros when the forced direction excludes it.
3. Draining sessions (after a goAway or stall swap) always get zeros.
4. Sessions that are reconnecting get nothing.
5. The keepalive (`engine.ts:125-140`) only ever sends `zeroFrame`.

There is no other caller of `sendAudio`.

### Paths by which sound reaches the player

`coordinator` audio event → `engine.onCoordinatorEvent` (only with speech output on, while starting or running) → `PlaybackScheduler.add` (`playback.ts:71-89`).

- **Listen mode:** `enqueue` at once, and the gate is never told (D-008).
- **Two-way mode:** the chunk is appended only to the row that is already playing, otherwise it is held. `poll()` sets `playingRow` and so calls `syncGate` → `gate.setPlaying('pcm', true)` *before* the first `enqueue` (`playback.ts:105-108`, `engine.ts:101-104`).
- The gate opens (the tail starts) only when `playback.isPlaying` and `player.playing` are both false. The real player sets `playing` false only when its last scheduled source has ended (`player.ts:118-129`).

### Verified by running (`repro/live-halfduplex.mts`)

The repro uses the real `createHalfDuplexGateImpl` with a 500 ms tail, and a microphone that hears whatever the fake player plays. It found **no microphone audio sent during playback or its tail** in any of these cases:

- the AT-6 setup;
- one audio stream per session (as the real API sends it);
- a 1.5 s and a 3 s pause inside each translation. With the 3 s pause the gate reopened in the middle of a translation; real audio went out only while nothing was playing, and then the rest of the translation was held and played;
- both sockets dropped (1006) during playback;
- goAway on both sessions during playback;
- direction forced to `to-partner` during playback;
- Stop and then Start again (new engine, new gate) during playback.

### Concluded by reading

- **Sound queued before the gate is told:** not found. In two-way mode every `enqueue` happens while `playingRow` is set, and `playingRow` is set (gate closed) before the first chunk of a row.
- **Gate released while chunks are still queued or arriving:** only when the player has really run dry. That is allowed by the rule: nothing is playing, and the tail still applies.
- **The 1000 ms rule in `poll()`** (`playback.ts:99`) clears `playingRow` only when the player never reported `playing`, that is, when `enqueue` produced no sound.
- **Fallback to Standard while audio plays:** the Live `fail()` → `teardown()` flushes the player before the error event reaches the controller (`engine.ts:143-178`). Standard then starts with a new gate and a silent player.
- **Stop and restart:** the same teardown, with the gate reset. Repro: 0 leaks.
- **Microphone-stall timer:** zero frames only. It can, however, insert zero frames between late real frames (L-07).
- **Same as A-11:** frames are gated by arrival time (`engine.ts:117`). A delivery stall longer than about 400 ms near the end of the tail would let audio captured during the tail through.
- **Same as A-05:** Listen mode is not half-duplex, by decision D-008. The Live engine never reports its sound to the gate in Listen mode (`engine.ts:102`). That deviates from the contract text "An engine reports all sound it makes to the gate". There is no loop, because the only session targets English and stays silent for English. The repro confirms both: 4 rows for 4 utterances, and 132 frames of real audio during playback.

### Does `tests/at6/live.test.ts` prove the rule?

For two-way auto mode, yes.

- It checks frames against what the player actually played, not against the gate, so a path that played sound without telling the gate would fail it.
- The control run with an open gate does loop.
- `FakeGate` is faithful: it uses the same set-of-sources logic, and its tail is time-based. The real gate accepts injected timers and passes the same scenario (repro, first line).

What the test cannot see is in L-09:

- its fake server sends two audio streams, so the player never runs dry inside a translation;
- it has no Listen, reconnection, goAway, forced-direction or restart case (the repro now covers these);
- the echo arrives within 99 ms, so the length of the tail is never tested (already noted in the earlier audit).

Half-duplex as designed also erases speech, which AT-5 cannot see: L-03 and L-10.

---

## 3. Tap ordering and iPhone Safari (section 5) on the Live path

### Verified by running

The unit test `unlocks the player and speech and starts the microphone before its first await` passes. Its first three calls are `player.unlock`, `speech.unlock`, `mic.start`.

### Concluded by reading

- **The tap path has no `await` before the engine starts.** Start button `onClick` → `onStartStop` (`conversation/index.tsx:49-52`) → `controller.start()` (`controller.ts:639-679`) → `createEngine` (sync, `container.ts:65-75`) → `launch` → `engine.start()` (`engine.ts:216-244`).
- **Inside `engine.start()`, before the first `await`, in this order:**
  1. `player.unlock()`, which creates or resumes the shared AudioContext and plays one silent sample (`player.ts:82-96`, `context.ts:71-84`);
  2. `speech.unlock()`;
  3. `mic.start()`, which calls `getUserMedia` synchronously (`mic.ts:411-433`);
  4. `wakeLock.acquire()`.
  The sockets are opened synchronously as well.
- **Automatic fallback runs outside the tap.** It relies on the shared instances: the context is already running, and speech was primed in the original tap.
  - Standard calls `mic.start()` again after Live's teardown released the microphone. That is a new `getUserMedia` (and a resume, if iOS changed the session) outside a gesture.
  - If Live fails while the first permission prompt is still showing, the microphone source has been stopped and Standard asks again.
  - The wake lock is requested again outside a gesture.
  - Each of these needs a phone check. None is a code defect that can be shown here.
- **Page hidden or screen locked:** nothing in `src/live/` listens for `visibilitychange`.
  - On return, the 5 s microphone watchdog (`engine.ts:127-134`) ends the run with "interrupted" on its first tick, unless the sockets' close events and three fast reconnect failures got there first. In that case the run falls back to Standard, started in the background (L-02).
- **Network change:**
  - A socket that dies goes through L-02.
  - A half-open socket gives no close event. It is replaced only after 30 s by the stall watchdog. Meanwhile frames pile up in the socket buffer, because `bufferedAmount` is never checked (L-12d).

---

## 4. Session lifecycle and failure handling (concluded by reading; repro where marked)

**Awaits and deadlines:**

- `engine.start` awaits the microphone, with a 30 s deadline (`engine.ts:289-304`).
- It then awaits `coordinator.start()`, which is bounded by attempts: 7 s per attempt, a race at 1 s, 3 rounds, so at most about 25 s.
- No other awaits in `src/live/` except a Blob `text()`.

**Reconnection:**

- The first retry is immediate (`coordinator.ts:525`).
- A second attempt races after 1 s. Backoff between rounds is `[0, 300, 1000]` ms, and the run gives up after 3 failed rounds (`:48-49`, `:376-395`).
- A session that dies within 10 s of setup counts as a failure (`:510-521`).
- goAway and stall both swap: the new session is opened while the old one drains on silence for 4 s.
- **Repro:** 3 fast failures take 1.36 s (L-02).

**Close codes** (`errors.ts:31-40`):

| Close | Verdict | What the user sees |
|---|---|---|
| 1007 with "API key … not valid" | `gemini`/`bad-key`, no retry | Bad-key message. No fallback, in both `auto` and `live` |
| 1007 other, or a "not found / not supported / permission denied" reason | `live-unavailable` | Fallback in `auto`, error in `live` |
| 1008 inactivity, 1011 (including 429), 1006, unknown | Retry with the short backoff above | — |

`PERMISSION_DENIED` written with an underscore does not match the pattern, so it is retried 3 times and then ends as `live-unavailable` anyway.

**No events after stop or error:**

- The engine drops events once `phase === 'stopped'`. The coordinator clears its listeners on stop and on fatal.
- The controller also ignores events from engines it has dropped (`controller.ts:519-521`).
- **Repro:** 0 events after stop or error in 60 cycles. Rows are finalized before the error event.

**Leaks:**

- **Repro:** none after 60 cycles.
- The only thing left behind is the microphone-start deadline timer, when the microphone start never settled. It lives up to 30 s and its callback does nothing (L-12a).

**What the user sees:**

| Case | What the user sees |
|---|---|
| A drop that recovers | "reconnecting", then the notice "The connection dropped for a moment and was restored." (6 s) |
| goAway or stall swap | Nothing. A stall costs about 30 s of missing translations |
| One slot gives up | The whole run ends with `live-unavailable` ("lost" or "not available" in the detail). In `auto` this shows the fallback banner `Live translation is unavailable right now. Using the Standard engine.` |
| Offline at start | The controller refuses before any engine is created |
| No microphone frames for 5 s | The microphone "interrupted" message |
| Microphone not started after 30 s (for example a permission prompt still open) | The microphone "unknown" message |

When both sessions fail at different times, each slot counts its own failures. The first slot to reach 3 ends the run. Until then the other session's rows keep coming while the status shows "reconnecting".

---

## 5. Row building against notes 1.5 and 1.8

### Verified by running

The row tests pass (19). Recorded transcript deltas in `tests/.cache/live/*.jsonl` (2,804 text deltas) were scanned:

- no delta carries text without a `languageCode`;
- no letter or digit boundary between deltas lacks a space, so the space-inserting rule in `appendDelta` never misfires on these recordings;
- in each 10-minute run, one Japanese interjection (`ねえ`) was transcribed as Vietnamese (`vi`, " Nghe").

### Concluded by reading

- **Own-language transcripts:** ignored (`rows.ts:185-189`).
- **CJK spaces:** removed only next to Han, kana or full-width characters, so Hangul spacing is kept (`text.ts:10-27`).
- **Rows close:** after 1.5 s of quiet, 3.5 s while the translation looks unfinished, 10 s or 20 s of tail, or 45 s at most.
- **Silence:** never makes a row, because the trimmer drops parts at or below a peak of 500.

### What the tests built from recorded deltas do not cover

- Listen mode (one slot) and forced direction (`setAccepts` in the middle of a row).
- A reconnect or goAway in the middle of a row. During the 4 s drain, the old and new sessions feed one slot, and they share one `PhraseTrimmer` (`coordinator.ts:113, 464`).
- A third-language misdetection of *home-language* speech in the partner-target session. That blocks the partner-target session's output for 3 s (`rows.ts:190-194`).
- Rows opened by output or audio before any source text. These are dated by arrival, not by `firstHeard` (`rows.ts:212, 232`), so they can sort late.
- Audio-only rows. These are played but never shown (`rows.ts:232`, `tick` closes them unemitted).
- Korean (there is no recording).

### Seen in the evidence

6 of 58 segments were split over two rows (for example `en-shopping`, 12.7 s apart; `ja-directions` ending in a row holding only `か?`). AT-5 joins these without counting them (L-11).

---

## 6. The key

**Concluded by reading.** The key goes only into `liveUrl()` (`protocol.ts:12-15`) → `new WebSocket(url)` (`session.ts:146`).

- The session never stores or emits the URL.
- A constructor error message (which a browser may write with the URL in it) passes through `finish()`, and `finish()` scrubs it (`session.ts:88, 147-151`).
- Close reasons are scrubbed before they reach the coordinator. The engine scrubs every `detail` again in `fail()` (`engine.ts:175`) and in `micEngineError`.
- Recordings hold server messages only (`harness.ts:158`), with audio replaced by sizes.
- The usage log holds counts.
- `src/live/` has no `console` call.
- The browser's own console can still print the socket URL. That is A-13, not repeated here.

**Verified by running.**

- The unit test `never lets the key reach an event, a trace or an error` passes.
- The key scan above found nothing in `verification/at5/`, `verification/` as a whole, `tests/.cache/live/`, the usage logs or `dist/`.

---

## 7. The AT-5 runner, clause by clause

The runner drives the real `Coordinator` and real sessions in Node (`harness.ts`), not the engine. Nothing is sampled: every fixture is streamed once, then the utterances are repeated until 10 minutes have passed, and every segment of every play is judged.

| Clause | How it is measured | Sound? |
|---|---|---|
| Correct session answers, other stays silent | Per utterance or noise play: a correct-direction row with translation text is attributed to it, and no wrong-direction row and no audio of such a row is attributed to it (`evaluate.ts:183-185`). Rows are attributed by bigram overlap of their *original* with the segment text (at least 0.5, looking back up to 90 s), otherwise **by time** to the latest segment in the row's source language (`evaluate.ts:117-140`) | **Blind to the main failure mode (L-01).** A session that answers speech in its own language makes a row with no original (own-language input never opens a row). That row is attributed by time to an earlier utterance of the *other* language, or to nothing. Repro: the right-session score is unchanged |
| Translation judged at least 85% | Judge per segment. The candidate is the joined translations of the rows attributed to it. Unanswered segments fail | Sound and strict. A time-attributed stray row can still add text to another candidate (seen: `dialogue-2#1` got dialogue-1's late `away.`) |
| Dialogues in the right order and direction | Rows attributed to the dialogue's segments, sorted by `at`, with consecutive same-direction rows collapsed. Must equal the expected directions, every turn needs a row, and segment order must not go backwards | Sound for direction and order. Splits are invisible (L-11) |
| Silence gives nothing | Rows with `at` in [start + 1 s, end + 1.5 s] that are **not attributed to anything**, plus audio of such rows | **Loosened (L-01).** Any row that can be attributed by time or by text, even to an utterance 80 s earlier, is excused as an "earlier tail". Repro: a translation-only hallucination and a sourced one in the middle of `silence-room` both pass |
| 10-minute loop ends connected | At least 10 min streamed, end state `listening`, no fatal error, and the *last* spoken fixture translated (`at5.ts:351-355`) | **Loosened (L-05).** It passed while the ja-target session had sent nothing but silent audio for its last 137 s |
| Forced close recovers within 5 s | `ws.terminate()` on both sockets, 3 cycles. Recovery is time to a `ready` trace for both targets plus `listening`. Any translation text of a follow-up utterance within 20 s counts | Sound for reconnect latency with the network up. The follow-up check accepts a fragment (cycle 2: `どのくらい` for a whole question). It says nothing about outages (L-02) |
| Median and 90th percentile time to first output | First translated text or audio of the first segment of each non-silence play, nearest-rank (`at5.ts:343-348`) | **Excludes unanswered plays (L-06)** |
| Cache | One key over `src/live/**`, `harness.ts`, `recording.ts`, `schedule.ts`, the fixtures, the manifest, the model and the API version (`at5.ts:66-76`). It covers both runs, and each is reused whole | Omits `tests/at/at5.ts` (the scenarios and the recovery measurement) and the modules the coordinator imports (L-08) |

**Do the reported numbers follow from `verification/at5/*.json`?** Yes. Recomputed from `fixtures.json`, `latency.json` and `reconnect.json`:

| Reported | Recomputed |
|---|---|
| Right session | 36/41 |
| Translations | 40/58 = 69.0% |
| Dialogues | 3/3 |
| Silence | 2/2, with 7.75 s and 3.0 s of speech audio excused as earlier tails |
| First-output median | 4,230 ms |
| First-output p90 | 17,807 ms, over 39 of 44 plays |
| Minutes streamed | 10.16 |
| Recoveries | 477, 1,628 and 231 ms |

The five right-session failures are all English utterances with no answer (`en-interjection`, `noise-en`, `en-greeting`, `en-question`, `en-numbers-price`). The last four came after 475 s, when the ja-target session stopped sending transcripts and bookkeeping messages but kept streaming silent audio until the end. That was counted from the recording.

Two caveats:

1. These numbers belong to an earlier build (L-04).
2. Counting the 5 unanswered plays as "no output" gives a median of 5.2 s and no finite p90.

---

## 8. Findings, most serious first

### L-01 (major): AT-5 cannot see a wrong session answering, or a hallucination during silence

- **Where:** `scripts/live/evaluate.ts:117-140` (time fallback), `:183-185` (right session), `:206-215` (silence); `src/live/rows.ts:185-189, 209-217`.
- **What is wrong:** speech in a session's own target language only produces own-language input deltas, and those never open a row. If that session nevertheless answers, its output opens a row with an empty original. `attribute()` then gives that row by time to the latest segment in the row's *assumed* source language. That is always an earlier utterance in the other language, or nothing. So:
  - it never becomes a `wrongRow` of the play that caused it;
  - rows and audio attributed to anything are excused in silence windows;
  - a sourced hallucination is excused too, as long as its text resembles any utterance in the last 90 s.
  Two of the work order's AT-5 clauses ("the other stays silent", "silence gives nothing") can therefore pass with the wrong result.
- **How I know (verified by running):** `repro/at5-attribution.mts` on the cached run behind the evidence:
  - A wrong-session row with 2 s of speech audio during `ja-greeting` was attributed `none`. During `ja-question` it was attributed `time -> en-greeting#0 (play 3)`. Both plays stayed `correctSession = true`, with `wrongAudioMs = 0`.
  - A translation-only row inside `silence-room` was attributed to `noise-ja` (12 s earlier). A sourced row there was attributed to `dialogue-1#2` (80 s earlier). `silence.ok` stayed `true`.
- **The model really produces this shape:** `npx tsx scripts/live/replay.ts tests/.cache/live/instruction-with.jsonl` (the system-instruction experiment) gives rows `live-2` and `live-6`. Both are `en->ja` from the ja-target session, with an empty original and translations `Good morning. Nice to meet you. …` and `This is my first time coming to Japan, isn't it? …`.
- **Smallest fix:**
  - In `evaluate`, count as wrong for a play every wrong-direction row whose `at` falls inside that play's speech window plus a lag allowance, whatever it is attributed to.
  - Never attribute by time across plays.
  - In silence windows, flag every row that begins inside the window unless it is text-attributed with a high score to the play just before.
  - In the app, `RowTracker.output` could drop output that arrives in a slot whose last input was own-language with no source since.

### L-02 (major): a network outage longer than about 1.4 s ends the Live run

- **Where:** `src/live/coordinator.ts:48-49` (`backoffMs: [0, 300, 1000]`, `maxFailures: 3`), `:376-395`, `:510-525`; `src/features/conversation/controller.ts:572-610`.
- **What is wrong:** when the network is down, a new WebSocket fails at once, so three failed rounds take 0 + 0.3 + 1 s plus connect time. The run then ends with `live-unavailable`:
  - In `auto` (the default), the controller falls back to Standard, once per Start, outside a tap. Standard needs the same network, and its microphone is restarted outside a gesture.
  - In `live`, the run ends with "The connection to live translation was lost and could not be restored."
  - A Wi-Fi to cellular handover, a lift or a tunnel is enough. Notes 1.6 say 1006 and 1011 mean "reconnect with backoff". The work order's "three failed reconnects" is met literally, but three failures inside 1.4 s say nothing about whether Live is available. Nothing listens for `online` or `offline`.
  - AT-5's forced-close test keeps the network up, so it cannot see this.
- **How I know (verified by running):** `repro/live-network-loss.mts`. Outages of 2 s, 3 s and 10 s: `gave up 1360 ms after the drop with {"kind":"live-unavailable","message":"The connection to live translation was lost and could not be restored."}`. A 1 s outage recovers.
- **Smallest fix:**
  - Spread the rounds over at least 10 to 15 s (for example 0, 1, 2, 4, 8 s).
  - While `navigator.onLine === false`, do not count failures: wait for `online`, then reconnect.
  - Fall back only on a classified "unavailable" or after a long real outage.

### L-03 (major): in two-way mode with speech on, the app talks over a long speaker and silences the rest of what they say

- **Where:** `src/live/playback.ts:48` (`maxHoldMs` 15000), `:104`; `src/live/engine.ts:117-120`.
- **What is wrong:** held translations play after 15 s even while the person is still talking. Playback closes the gate, so the rest of the speech becomes zeros. That part is never translated, and the row ends in the middle of the sentence. The work order's own fixture class "one sentence over 20 seconds" triggers it, because TTS speech has no pause of 600 ms or more. D-007 does not mention the bound. AT-5 cannot see this: its harness has no player and no gate.
- **How I know (verified by running):** `repro/live-speech-erased.mts`. The real WAV goes in as the microphone, with a fake model that translates simultaneously and only what it receives.
  - `ja-long`: 62 of 215 speech frames replaced by silence (29%), from 16.9 s.
  - `en-long`: 55 of 208 (26%), from 16.9 s.
- **Smallest fix:** do not release held audio during continuous local speech. Either drop the bound, or let the bound only shorten the required pause (for example to 250 ms) instead of playing over the speaker. Tell the user if speech is being skipped.

### L-04 (major): the AT-5 evidence and result are for code that no longer exists

- **Where:** `verification/at5/*.json`, the `AT-5` entry in `verification/results.json`; `tests/at/at5.ts:66-76`.
- **What is wrong:** the evidence carries `cacheKey 5bda04c6953365a739490979`, ran at 2026-12-23T04:46Z. These files have changed since then:
  - `src/live/coordinator.ts`, `engine.ts`, `errors.ts`, `protocol.ts`, `rows.ts` and `session.ts`;
  - `scripts/live/harness.ts` and `recording.ts`.

  The current inputs hash to `7e30db502f39cd3d0135d5cc`, which has no cache entry.
  - The stall watchdog, the 20 s unfinished-tail rule and the other row changes have never been streamed against the real API.
  - Every AT-5 number now on record (36/41, 69%, 4.23 s and 17.81 s, "ended connected", 0.48/1.63/0.23 s) describes the earlier build.
  - The next `npm run verify` will stream **both** AT-5 runs again, the forced-close run and the 10-minute run: about 11.5 minutes with two sessions. `AT5_SKIP_MAIN` skips only the 10-minute run.
- **How I know:** the file modification times (all after the run), and the key recomputed offline (section 1).
- **Smallest fix:** run the reserved AT-5 once on the final code. Until then, label the AT-5 row in `REPORT.md` "earlier build".

### L-05 (minor): "a 10-minute loop ends connected" passed with one session dead for its last 137 s

- **Where:** `tests/at/at5.ts:351-355`.
- **What is wrong:** the check looks only at the end state, at fatal errors, and at whether the *last* spoken fixture was translated. In the evidence:
  - the last fixture was Japanese and was answered by the healthy en-target session;
  - the ja-target session had sent only silent audio since about 475 s (plays 77, 81, 85 and 89 got no answer).
- **How I know:** I counted messages per session in 10 s bins in `tests/.cache/live/5bda…-main.jsonl`. From 480 s to the end, the ja session sent `{'audio': ~40}` per 10 s and nothing else.
- **Smallest fix:** require, in the last minutes of the run, a translated fixture *per target*, or progress messages from every session.

### L-06 (minor): AT-5's latency percentiles leave out the fixtures that got no answer

- **Where:** `tests/at/at5.ts:343-348`.
- **What is wrong:** `measured` drops `null`. In the evidence, 5 of 44 plays were never answered. The reported 4.23 s median and 17.81 s p90 come from the other 39. Counted as "no output", the median is 5.2 s and the p90 is unbounded. The summary does not say that anything was excluded.
- **How I know (verified by running):** recomputed from `verification/at5/latency.json`.
- **Smallest fix:** count unanswered plays as +∞, or report "n of m answered" beside the percentiles.

### L-07 (minor): the stall keepalive inserts silence between late real frames

- **Where:** `src/live/engine.ts:57` (`stallMs` 200), `:136-138`.
- **What is wrong:** when real frames arrive more than about 100 ms behind their cadence while timers keep running, the keepalive sends a 100 ms zero frame, and then the late real frames as well. The session gets a hole in the middle of a word, and the stream runs ahead of real time. It does not leak microphone audio.
- **How I know (verified by running):** `repro/live-jitter.mts`. Frames held up 180 ms: `RRRRRZRRRRRRR`, 13 frames for 1.2 s. Held up 300 ms: `RRRRRZZRRRRRRR`, 14 frames.
- **Smallest fix:** raise the stall threshold to about 500 ms. Or have the worklet stamp frames with the context time and fill only the gaps the stamps show.

### L-08 (minor): the AT-5 cache key misses code that changes the result

- **Where:** `tests/at/at5.ts:66-76`.
- **What is wrong:** the key leaves out:
  - `tests/at/at5.ts` itself, which holds `mainScenario`, `reconnectScenario`, the kill timing and the recovery measurement that is stored in the cached `measurements`;
  - `src/core/messages.ts`, `src/contracts.ts` and `src/config/languages.ts`, which the coordinator and runner import.

  A changed scenario or measurement reuses the old run without a word, and its recovery numbers stay frozen.
- **How I know:** by reading.
- **Smallest fix:** add those files to `code`.

### L-09 (note): what AT-6's Live proof does not exercise

- **Where:** `tests/at6/live.test.ts:59-71` and `:91-99`, `:116`.
- **What is wrong:**
  - **Two audio streams.** The fake server sends a silent part every 250 ms *and* a speech part every 250 ms. The trimmer releases the pending silent part with each speech part, so the player gets twice real time: 16.5 s played for about 9 s of translation in the repro. It never runs dry inside a translation, so the "gate reopens in the middle of a row" path is never tested.
  - **Missing cases.** No Listen, reconnect, goAway, forced-direction or restart case.
  - **Fake gate.** `FakeGate` is faithful, but there is no reason not to use the real gate with injected timers.
- **How I know (verified by running):** `repro/live-halfduplex.mts` runs all of these with the real gate. It found 0 leaks, so the code is right. The gap is in the test.
- **Smallest fix:** move the repro's scenarios into `tests/at6/live.test.ts`, with `createHalfDuplexGateImpl({ timers: clock })` and one stream per session.

### L-10 (note): half-duplex erases turns that start while the previous translation plays, and AT-5 cannot see it

This is the Live version of A-09.

- **Where:** `src/live/playback.ts:92-109`; `scripts/live/harness.ts` (no gate, no player).
- **What is wrong:** with the work order's dialogue fixtures (1 s gaps) in two-way mode with speech on, the app plays turn N's translation 600 ms after turn N ends. Turn N+1 is then replaced by silence for as long as that translation plays. AT-5's "dialogues 3/3" and AT-7's 12 s gaps hide this.
- **How I know (verified by running):** `repro/live-speech-erased.mts`. Later turns lost 45 to 100% of their speech frames: `dialogue-3` 89%, 45%, 62%, 53%, 72%; `dialogue-2` 68%, 100%, 0%, 100%, 79%.
- **Smallest fix:** phone checklist ("wait for the phone to finish"), a visible "speaking, wait" state, and a caveat on AT-5 in the report.

### L-11 (note): row splits and fragmentary follow-ups are not measured

- **Where:** `evaluate.ts:157-160, 191-195`; `at5.ts:142-145`.
- **What is wrong:**
  - 6 of 58 segments in the evidence appear on screen as two rows (for example `en-shopping` 287.8 s and 300.5 s; `ja-directions` ending in a row holding only `か?`). The candidate joins them and the dialogue check collapses them.
  - The forced-close follow-up counts as translated with any text: cycle 2 `どのくらい`, cycle 1 `Coming to Japan`.
- **How I know (verified by running):** read out of `verification/at5/fixtures.json` and `reconnect.json`.
- **Smallest fix:** report rows per segment, and judge the follow-up translation.

### L-12 (note): smaller code observations

All concluded by reading, except (a).

- **(a) Timer after stop.** The microphone-start deadline timer survives `stop()` for up to 30 s when `mic.start()` never settled (`engine.ts:289-304`). It is harmless, because `fail()` does nothing once stopped. Seen in `repro/live-leaks.mts`: 2 timers pending, gone 31 s later.
- **(b) Shared trimmer during a swap.** During a goAway or stall swap, the old and new sessions share the slot's `PhraseTrimmer` and row slot for `drainMs` (`coordinator.ts:113, 464`). Their silent parts interleave into each other's phrases.
- **(c) Audio with no row.** Translated speech that arrives with no row open and no row closed in the last 30 s opens an audio-only row. It is played but never shown (`rows.ts:229-233`).
- **(d) No uplink backpressure.** `sendAudio` never checks `bufferedAmount`. Two sessions send 4,341-byte JSON frames ten times a second, about 85 KiB/s upstream. On a congested or half-open uplink, delay grows without anything noticing until the 30 s stall watchdog.
- **(e) Third-language codes.** A third-language code in the partner-target session (seen once per 10-minute run: `vi` for `ねえ`) silences that session's output for 3 s (`rows.ts:190-194`). If the misdetected speech is the home language, its translation is lost.
- **(f) Stall threshold margin.** The stall watchdog fires at 30 s. Healthy sessions in the recordings went up to 24.8 s between progress messages. The margin is small enough that long quiet stretches may cause needless swaps. A swap costs one connection and 4 s of two open sessions.

---

## 9. Summary table

| Test ID | Status | Numbers | Evidence |
|---|---|---|---|
| Live unit tests + AT-6 (`npx vitest run tests/unit/live tests/at6`) | PASS | 8 files, 99 of 99 | `verification/audit/logs/live-vitest.log`, `live-vitest-verbose.log` |
| AT-6 (`npm run verify -- --only AT-6`) | PASS | 23 of 23 (gate 11, Standard 8, Live 4) | `verification/audit/logs/live-verify-at6.log`, `verification/at6/vitest.json` |
| Typecheck (`tsc -p tsconfig.json`) | PASS | exit 0 | `verification/audit/logs/live-tsc.log` |
| Lint (Live scope) | PASS | exit 0, no messages | `verification/audit/logs/live-eslint.log` |
| Half-duplex, real gate, extra scenarios (offline repro) | PASS | 0 leaked frames in 8 two-way scenarios. Listen 132 of 208 (by design) | `verification/audit/logs/live-repro-halfduplex.log` |
| Leaks, 60 start/stop cycles (offline repro) | PASS | 0 listeners, 0 of 160 sockets open, 0 late events | `verification/audit/logs/live-repro-leaks.log` |
| Network outage (offline repro) | FAIL against the 1.6 notes' intent | Gives up 1.36 s after the drop | `verification/audit/logs/live-repro-network-loss.log` |
| Key and key-shape scan of evidence, caches, recordings, `dist/` | PASS | 0 hits in 1,279 files | section 1 |
| AT-5 | NOT RUN (no API allowed). The last real run was **FAIL**, on an earlier build (cache key `5bda04c6…`; current key `7e30db50…`) | Right session 36/41; translations 40/58 (69%, bar 85%); dialogues 3/3; silence 2/2; first output median 4.23 s and p90 17.81 s (39 of 44); 10.16 min; recoveries 0.48 s, 1.63 s and 0.23 s | `verification/at5/*.json`, `verification/results.json` |
| AT-7, AT-10 | NOT RUN | excluded by the brief | — |

Findings, most serious first:

- **L-01 major:** AT-5's "other stays silent" and "silence gives nothing" checks cannot see translation-only rows. A wrong session answering, or a hallucination in silence, passes.
- **L-02 major:** a network outage longer than about 1.4 s ends the Live run. It falls back to Standard in `auto`, or errors in `live`.
- **L-03 major:** in two-way mode with speech on, held audio plays over a speaker after 15 s and silences the rest (26 to 29% of the >20 s fixtures).
- **L-04 major:** AT-5 evidence and results describe an earlier build. The current code has never been streamed live. The next verify will re-stream both AT-5 runs.
- **L-05 minor:** "ended connected" passed with one session dead for the last 137 s.
- **L-06 minor:** latency percentiles leave out unanswered fixtures (5 of 44).
- **L-07 minor:** the stall keepalive inserts silence between late real frames.
- **L-08 minor:** the AT-5 cache key omits `at5.ts` and imported modules.
- **L-09 note:** the AT-6 Live proof double-streams and covers no Listen, reconnect, goAway, forced-direction or restart case. The real gate passes all of them.
- **L-10 note:** half-duplex erases turns that start while the app is speaking (45 to 100% in the dialogues). AT-5 cannot see it. This is the Live version of A-09.
- **L-11 note:** row splits (6 of 58 segments) and fragmentary forced-close follow-ups are not measured.
- **L-12 note:** smaller observations: a timer left after stop, a shared trimmer during swaps, audio with no row, no uplink backpressure, third-language suppression, and a thin stall-threshold margin.
