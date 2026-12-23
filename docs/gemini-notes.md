# Gemini notes

Verified facts for the build. Every fact gives the page it came from and the date it was read, or the experiment that produced it. All pages were read on **2026-12-22**. `https://ai.google.dev/gemini-api/docs/...` now answers `301` to `https://aistudio.google.com/docs/...`; the `aistudio.google.com/docs` pages are the official pages, and each has a Markdown twin at the same path plus `.md` (index: `https://aistudio.google.com/llms.txt`).

Experiments: scripts in `scripts/research/`, raw logs in `docs/experiments/` (JSON lines; each audio payload replaced by `{mimeType, bytes, rms, peak}`). Condense a Live log with `node scripts/research/summarize-live.mjs docs/experiments/live-e2.jsonl --compact`.

## Quick reference

| What | Value | Source |
|---|---|---|
| Live translation model | `gemini-4-live-translate` (stable) | [L1], [M1] |
| Old Live translation model | `gemini-3.5-live-translate-preview` (preview, "previous generation"; still connects) | [M2], [M0], experiment |
| Live endpoint | `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=KEY` | [R1], [L1] |
| API version | `v1beta` everywhere. SDK 3.12 defaults to `v1` (`GOOGLE_AI_API_DEFAULT_VERSION = 'v1'` in `dist/web/index.mjs`), which makes `ai.live.connect` fail with HTTP 404 | [L1] examples, SDK source, preflight |
| Live audio in | raw 16-bit PCM, 16 kHz, mono, little-endian, MIME `audio/pcm;rate=16000`, 100 ms chunks (3,200 bytes) | [L1] |
| Live audio out | raw 16-bit PCM, 24 kHz, mono, little-endian; observed MIME `audio/pcm;rate=24000`, 12,000-byte parts (250 ms) | [L1], experiment |
| Live session limits | 60 min per session; 120 s client inactivity closes with `1008`; `GoAway` about 50 s before the 60-minute close | [L1], [M1] |
| Live input / output token limit | 16,384 / 32,768 | [M1] |
| Live price (paid tier) | input $3.50 / 1M tokens, output $21.00 / 1M; audio counted at 25 tokens/s; about $0.0368 per session-minute | [M1], [P] |
| Live rate limit (TPM) | Free 20,000; Tier 1 100,000; Tier 2 1,000,000; Tier 3 5,000,000; RPM and RPD "Not set" | [RL] |
| Language codes | Japanese `ja`, English `en`, Korean `ko` | [L1] |
| Text model (translation, replies, back-translation, readings) | `gemini-3.5-flash-lite` (stable), `thinkingLevel: MINIMAL` (its default) | [C], [M3], experiment |
| Vision model (chat screenshots) | `gemini-helium` (stable), `thinkingLevel: LOW` | [C], [M4], experiment |
| Audio model (Standard engine utterances) | `gemini-3.5-flash-lite`, `thinkingLevel: MINIMAL` | [C], [M3], experiment |
| Judge model (tests) | `gemini-helium`, `thinkingLevel: LOW` | [C], [M4] |
| Thinking parameter | `config.thinkingConfig.thinkingLevel`, SDK enum `ThinkingLevel.MINIMAL / LOW / MEDIUM / HIGH / XHIGH` (strings `"MINIMAL"` etc.) | [T], SDK `genai.d.ts` |
| JSON output | `config.responseMimeType: 'application/json'` + `config.responseJsonSchema: <JSON Schema>` | [S] |
| Inline image part | `{ inlineData: { mimeType: 'image/png', data: <base64> } }` (also `image/jpeg`) | [I] |
| Inline audio part | `{ inlineData: { mimeType: 'audio/wav', data: <base64 of whole WAV file> } }` | [A] |
| Inline request size | 20 MB total request (image and audio pages); the input-methods page says 100 MB per request. Code to 20 MB | [I], [A], [F] |
| Bad key (REST) | HTTP 400, `status: "INVALID_ARGUMENT"`, `details[0].reason: "API_KEY_INVALID"`; SDK throws `ApiError` with `.status === 400` | [E], experiment |
| Bad key (Live) | socket opens, then closes with code `1007`, reason `API key not valid. Please pass a valid API key.` | experiment |
| CORS | preflight from a foreign origin answers 200 with `access-control-allow-origin` echoing the origin and `allow-headers: content-type,x-goog-api-key,x-goog-api-client` | experiment |
| This key's tier | paid (it can call `gemini-4-neon`, which the docs say needs the paid tier); exact tier number not visible through the API | [C], experiment |

### Sources

- [L1] Live translation guide: https://aistudio.google.com/docs/live-api/live-translate (read 2026-12-22)
- [M0] All models: https://aistudio.google.com/docs/models (read 2026-12-22)
- [M1] Gemini 4 Live Translate: https://aistudio.google.com/docs/models/gemini-4-live-translate (read 2026-12-22)
- [M2] Gemini 3.5 Live Translate: https://aistudio.google.com/docs/models/gemini-3.5-live-translate-preview (read 2026-12-22)
- [M3] Gemini 3.5 Flash-Lite: https://aistudio.google.com/docs/models/gemini-3.5-flash-lite (read 2026-12-22)
- [M4] Gemini Helium: https://aistudio.google.com/docs/models/gemini-helium (read 2026-12-22)
- [C] Choosing a model: https://aistudio.google.com/docs/choosing-a-model (read 2026-12-22)
- [T] Thinking (generateContent): https://aistudio.google.com/docs/thinking?generate-content=true (read 2026-12-22)
- [S] Structured outputs (generateContent): https://aistudio.google.com/docs/structured-output?generate-content=true (read 2026-12-22)
- [I] Image understanding (generateContent): https://aistudio.google.com/docs/image-understanding?generate-content=true (read 2026-12-22)
- [A] Audio understanding (generateContent): https://aistudio.google.com/docs/audio?generate-content=true (read 2026-12-22)
- [F] File input methods (generateContent): https://aistudio.google.com/docs/file-input-methods?generate-content=true (read 2026-12-22)
- [E] API errors (generateContent): https://aistudio.google.com/docs/api-errors?generate-content=true (read 2026-12-22)
- [TS] API troubleshooting: https://aistudio.google.com/docs/troubleshooting (read 2026-12-22)
- [SS] Safety settings (generateContent): https://aistudio.google.com/docs/safety-settings?generate-content=true (read 2026-12-22)
- [RL] Rate limits: https://aistudio.google.com/docs/rate-limits (read 2026-12-22)
- [P] Pricing: https://aistudio.google.com/docs/pricing (read 2026-12-22)
- [R1] Live API reference: https://aistudio.google.com/api-reference/live (read 2026-12-22)
- [SM] Live session management: https://aistudio.google.com/docs/live-api/session-management (read 2026-12-22)
- [BP] Live best practices: https://aistudio.google.com/docs/live-api/best-practices (read 2026-12-22)
- [ET] Ephemeral tokens: https://aistudio.google.com/docs/live-api/ephemeral-tokens (read 2026-12-22)
- [K] API keys (generateContent): https://aistudio.google.com/docs/api-key?generate-content=true (read 2026-12-22)
- [IDX] Docs index: https://aistudio.google.com/llms.txt (read 2026-12-22)

## 1. Live translation (`gemini-4-live-translate`)

### 1.1 Model and status

- `gemini-4-live-translate` is the model the guide uses; the model page lists "Stable: `gemini-4-live-translate`", latest update December 2026. [L1], [M1]
- Migration note on [M1]: "Replace `gemini-3.5-live-translate-preview` with `gemini-4-live-translate`. No other code changes are required." [M2] now opens with a note recommending the upgrade; [M0] lists 3.5 Live Translate as "Preview — Previous-generation".
- Live API (WebSocket) only. `generateContent`, `streamGenerateContent` and the Interactions API return `400` for this model. [M1], [L1]. Confirmed: `generateContent` on it returns 400 `models/gemini-4-live-translate only supports real-time bidirectional streaming via WebSocket (bidiGenerateContent)...` (`docs/experiments/standard-errors.json`).
- Audio input only; text input is not supported. [L1] Thinking, tools, structured output: not supported. [M1]
- **System instructions are now supported** (only in the initial `setup`, only instructions that guide translation; changing them needs a new session). [L1] "Limitations" and "Setup message configuration".
- Optional `speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName` picks one preset voice for the whole session; default is "instant voice replication" of each speaker. [L1]
- [M1] also says "Improved speaker echo handling also helps the model ignore its own translated audio on speakers and wearables." Not tested here; keep the half-duplex gate.

### 1.2 Endpoint and authentication

- `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent` [R1]. The key goes in the `key` query parameter (WebSocket example on [L1]; working code in `scripts/preflight-live-raw.mjs` and `scripts/research/live-probe.mjs`).
- Ephemeral tokens exist (`POST /v1beta/auth_tokens`, `v1beta` only) and need a server to mint them. [L1], [ET]

### 1.3 Setup message

Raw WebSocket (exact shape used in every experiment; reached `setupComplete` each time):

```json
{
  "setup": {
    "model": "models/gemini-4-live-translate",
    "inputAudioTranscription": {},
    "outputAudioTranscription": {},
    "generationConfig": {
      "responseModalities": ["AUDIO"],
      "translationConfig": { "targetLanguageCode": "ja", "echoTargetLanguage": false }
    }
  }
}
```

Nesting differs between the two routes [L1]:

- Raw WebSocket: `translationConfig` (and `speechConfig`, `responseModalities`) go **inside `generationConfig`**; `inputAudioTranscription`, `outputAudioTranscription`, `systemInstruction` (as `{ parts: [{ text }] }`) sit directly under `setup`.
- SDK (`ai.live.connect({ model, config, callbacks })`): everything is flat in `config`: `{ responseModalities: [Modality.AUDIO], inputAudioTranscription: {}, outputAudioTranscription: {}, translationConfig: { targetLanguageCode, echoTargetLanguage }, speechConfig?, systemInstruction? (string) }`. The client must be `new GoogleGenAI({ apiKey, httpOptions: { apiVersion: 'v1beta' } })`. Working code: `scripts/preflight-gemini.mjs live`.

`translationConfig` fields [L1], [R1]: `targetLanguageCode` (BCP-47; required in the reference, "Defaults to `en`" in the guide), `echoTargetLanguage` (boolean, default `false`; `false` = "stay silent when the input speech is already in the target language").

An invalid `targetLanguageCode` closes the socket with `1007`, reason `target_language_code is not a valid BCP-47 language code. Use a supported code such as "es" or "en-US".` (experiment, `scripts/research/live-badkey.mjs`).

### 1.4 Sending audio

```json
{ "realtimeInput": { "audio": { "data": "<base64 PCM>", "mimeType": "audio/pcm;rate=16000" } } }
```

- 16-bit PCM 16 kHz mono little-endian, chunks of 100 ms (3,200 bytes). [L1]. ([BP] says 20 to 40 ms for conversational Live models; the translation guide says 100 ms. Every experiment used 100 ms and worked.)
- SDK: `session.sendRealtimeInput({ audio: { data: base64, mimeType: 'audio/pcm;rate=16000' } })`. [L1]
- End of stream: `{ "realtimeInput": { "audioStreamEnd": true } }`; SDK `sendRealtimeInput({ audioStreamEnd: true })`. "Sending `audioStreamEnd: true` flushes the current utterance" [L1]; "The client can reopen the stream by sending an audio message" [R1]. See experiment 5 for what it actually flushes.
- **WAV files from `afconvert` do not have a 44-byte header.** `afinfo` reports "audio data file offset: 4096" (an `FLLR` padding chunk precedes `data`). Walk the RIFF chunks to find `data` (`wavPcm()` in `scripts/research/live-probe.mjs`). Skipping 44 bytes would stream 4 KB of header junk.

### 1.5 Server messages

Documented [R1]: a server message carries one of `setupComplete`, `serverContent`, `toolCall`, `toolCallCancellation`, `goAway`, `sessionResumptionUpdate`, `usageMetadata`, `voiceActivity`. `serverContent` fields: `modelTurn`, `generationComplete`, `turnComplete`, `interrupted`, `inputTranscription`, `interimInputTranscription`, `outputTranscription`, `waitingForInput`, `interactionStatus`. A transcription is `{ text, languageCode, startOffset?, endOffset? }`.

**Observed from `gemini-4-live-translate`** (all runs, `docs/experiments/live-*.jsonl`):

| Message | What actually came |
|---|---|
| `{"setupComplete":{}}` | 100 to 550 ms after the setup was sent |
| `serverContent.inputTranscription` | `{text, languageCode}` deltas (each piece is new text, not cumulative; English pieces carry a leading space). Also many with `languageCode` and **no `text`** |
| `serverContent.outputTranscription` | `{text, languageCode}` deltas of the translation; also many with only `languageCode` and no `text` |
| `serverContent.modelTurn.parts[].inlineData` | `{mimeType: "audio/pcm;rate=24000", data}`, 12,000 bytes (250 ms) per part, **streamed continuously at about real-time rate for the whole session, including silence**; parts are all zeros (peak 0) or near-zero (peak at most 56) when there is nothing to say |
| `serverContent: {}` | empty, often |
| `usageMetadata` | `{promptTokenCount:25, responseTokenCount:25, totalTokenCount:50, promptTokensDetails:[{modality:"AUDIO",tokenCount:25}], responseTokensDetails:[...]}`, sent alongside `serverContent: {}`, about once per second of audio |
| `sessionResumptionUpdate` | `{newHandle: "<uuid>", resumable: true}` every second or so, although resumption was not configured |
| `turnComplete`, `generationComplete`, `interrupted`, `waitingForInput`, `interimInputTranscription`, `goAway`, `voiceActivity` | **never seen** in about 4 minutes of streaming |

Consequences for the builder:

- There is no end-of-turn signal. Delimit utterances yourself (section 1.8).
- Output audio arrives whether or not there is a translation. Decide "translated audio is playing" from energy (for example peak above about 500, or RMS above about 100, on 16-bit samples) or from the presence of `outputTranscription.text`, not from the arrival of audio parts. Otherwise the half-duplex gate will mute the microphone forever.
- Japanese **input** transcripts arrive with spaces between words (`"今日 は"`, `"天気 が いい です"`, `"350円 です 。"`, `"かかり ます か ?"`). Japanese **output** transcripts do not (`"このコーヒーは"`, `"3ドル50セント"`). Remove spaces between CJK characters before display or comparison.
- Translation is simultaneous: the first translated words arrive while the speaker is still talking.

### 1.6 Session lifecycle [L1], [M1], [SM], [BP], [E], [R1]

- **Maximum session**: 60 minutes of continuous streaming. "The server transparently manages internal connection refreshes during the session, so manual `sessionResumption` and `contextWindowCompression` are not required." [L1]
- **GoAway**: sent before the 60-minute limit or for maintenance, with `timeLeft` (typically about 50 seconds). Open a new session before it expires. An unheeded `GoAway` ends with `1008` (`409 ABORTED`). [L1], [E]
- **Inactivity**: no post-setup client message for 120 s closes the socket with `1008`, reason `"Session closed due to client inactivity."`, no `GoAway`. WebSocket ping/pong does not count. `audioStreamEnd` does not stop the timer. For long pauses, close (`1000`) and reopen when speech resumes, or keep sending silence chunks (billed). [L1]
- **Session resumption**: not required for this model [L1]. The server sends handles anyway (observed). Resuming with a handle was not tested.
- **Close codes** [E], [R1]: `1000` normal; `1006` transport drop (reconnect with backoff); `1007` bad request (bad key, bad language code, unsupported voice, text input): fix, do not retry; `1008` inactivity, unheeded GoAway, auth or permission, unsupported model or region; `1011` `429 RESOURCE_EXHAUSTED`, `500`, `503`, `504`: reconnect with backoff.
- Observed: a client `close(1000)` came back as close code `1000` with an empty reason (every run).

### 1.7 Limits, rate limits, pricing

- Input token limit 16,384; output 32,768. [M1]
- Rate limits for `gemini-4-live-translate` [RL]: TPM Free 20,000 / Tier 1 100,000 / Tier 2 1,000,000 / Tier 3 5,000,000; RPM and RPD "Not set". A session uses 25 input tokens per second (1,500 per minute), so two sessions use about 3,000 input TPM.
- **Concurrent session limit: not stated** for this model on [RL], [L1], [M1] or [SM] (searched all fetched pages for "concurrent"; [RL] states caps only for `gemini-live-1` and `gemini-live-duplex-1`). Experiment: two sessions at once on this key worked in 6 runs.
- Pricing [M1], [P]: free tier free of charge; paid tier input $3.50 per 1M tokens ($0.0053/min), output $21.00 per 1M ($0.0315/min), 25 tokens per second, about $0.0368 per minute. Because output audio streams continuously (observed), assume each open session costs about $0.037 per minute whether or not anyone speaks; two-way mode costs about $0.074 per minute.
- Free tier data is "Used to improve our products: Yes"; paid tier "No". [M1]

### 1.8 Experiment results (Live)

All runs: raw WebSocket, `gemini-4-live-translate`, `v1beta`, `echoTargetLanguage: false`, PCM from `say` voices Kyoko (ja_JP) and Samantha (en_US) via `afconvert -f WAVE -d LEI16@16000 -c 1`, 100 ms chunks in real time. About 6.5 session-minutes streamed in total. Files in `docs/experiments/audio/`: `ja1.wav` (5.9 s, greeting, weather, how long to the station), `ja2.wav` (5.1 s, coffee 350 yen, meet tomorrow 3 pm), `en1.wav` (3.9 s, greeting, nearest station), `en2.wav` (5.3 s, coffee $3.50, meet tomorrow 3 pm).

**E1. Speech already in the target language** (`live-e1.jsonl`, `live-e1-run2.jsonl`; session `en` fed `en1`, 4 s silence, `en2`; session `ja` fed `ja1`, 4 s silence, `ja2`; two runs = four utterances per case).
In all eight utterances the session produced **no translation**: no `outputTranscription.text` at all. Run 2 logged audio levels: every audio part was silent (peak 0, except the first 1.25 s of each session at peak 56). It **did** send `inputTranscription` deltas with text and the speech's own language code (`en` session: `"Hello,"`, `" nice to meet you."`, `" Where is the nearest"`, `" train station?"` with `languageCode: "en"`; `ja` session: `"こんにちは 。"`, `"今日 は"`, ... with `languageCode: "ja"`). It also sent `outputTranscription` objects with only `languageCode` (`"en"` / `"ja"`) and no `text`. So: **input transcript only, no output transcript text, silent audio.**

**E2. Cross-language speech** (`live-e2.jsonl`; `en` session fed `ja1`, 5 s silence, `ja2`; `ja` session fed `en1`, 5 s silence, `en2`).
Order per utterance: `inputTranscription` delta, then `outputTranscription` delta 0.1 to 0.4 s later, then audio parts with energy, interleaved phrase by phrase while the speaker is still talking. Language codes: input deltas carry the spoken language (`ja` in the `en` session), output deltas the target. Example (`en` session, `ja1`): `"こんにちは 。"(ja)` then `"Hello."(en)` then `"今日 は"` then `" Today,"` ... `" station?"`. No `turnComplete` or `generationComplete`. Timings measured from the stream marks:

| Run, session, utterance | Speech start to first output text | End of speech to last output text |
|---|---|---|
| E2 `en` `ja1` | 2.7 s | 2.6 s |
| E2 `ja` `en1` | 2.7 s | 2.0 s |
| E2 `ja` `en2` | 3.8 s | 5.0 s |
| E2 `en` `ja2` | 9.1 s | did not finish within 6 s (socket closed) |
| E3 `en` `ja1` | 2.1 s | 6.6 s (next utterance started 1 s after) |
| E5a `en` `ja1` | 1.5 s | stalled (no frames sent, see E5) |
| E5b `en` `ja1` | 1.4 s | stalled at the last phrase (see E5) |
| E6 `en` `ja1` | 1.6 s | 2.9 s |
| E6 `en` `ja2` | 1.5 s | 3.6 s |

Typical: first translated text 1.4 to 2.7 s after speech starts; translation finished 2 to 3.6 s after speech ends when silence frames keep flowing. Outliers: some sessions fall several seconds behind (9.1 s above; in E6's third connection the `ja1` translation had not started 10 s after it began, and that session's input transcripts were 10 s late). First audio with energy arrives within about 0.1 s of the first output text.

**E3. Two sessions on one key, same audio** (`live-e3.jsonl`; both fed `ja1`, 1 s, `en1`, 1 s, `ja2`, 1 s, `en2`, 6 s silence).
Each session translated only the other language. `en` session output text: "Hello. Today, the weather is nice, isn't it? How long does it take to get to the station? This coffee is 350 yen. Let's meet tomorrow at 3". `ja` session output text: "こんにちは、はじめまして。一番近い駅はどこですか? このコーヒーは3ドル50セントです。明日の午後3時に会いましょう。". Neither produced output text for its own language.
Both sessions send input transcripts for **all** speech, each delta tagged with its `languageCode`. To attribute: in the session targeting X, input deltas whose `languageCode` is not X are the source of that session's translation; drop input deltas whose `languageCode` equals X (the other session translates them). The `ja` session's own-language input transcripts came up to 7 s late, so never rely on them for timing.
Delimiting utterances: there is no end marker. What the stream offers: (a) sentence-final punctuation at the end of an output delta (`.`, `?`, `!`, `。`, `？`); (b) a change of `languageCode` on input deltas; (c) a gap in text-bearing output deltas together with silent audio parts. A workable rule: open a row on the first output delta with text; close it after about 1.5 s with no new output text and silent audio, or when the other session opens a row. Expect translations to arrive phrase by phrase and occasionally several seconds late.

**E4. Silence only** (`live-e4.jsonl`; both sessions, 10 s of zeros then 3 s more).
No transcripts of any kind with text, no `outputTranscription` objects at all; only silent audio parts (peak at most 56, starting about 2.7 s in), `usageMetadata`, and four `sessionResumptionUpdate`s. Silence gives nothing to display.

**E5. Pause in sending** (`live-e5a.jsonl` and `live-e5a-run2.jsonl`: `ja1`, then 8 s with no frames, `ja2`, 8 s with no frames, 3 s silence; `live-e5b.jsonl`: the same with `audioStreamEnd` after each utterance instead of trailing silence).
The session stayed open and translated `ja2` after the 8 s gap in all three runs. But **without trailing audio the end of an utterance is not translated until more audio arrives**:
- E5a run 1: the last phrase of `ja1` ("How long does it take to get to the station?") came only after `ja2` started streaming 8 s later; the last phrase of `ja2` ("Let's meet tomorrow at 3 PM") had no transcript before the socket closed.
- E5a run 2: during the first pause nothing at all arrived for 5.7 s, then most of `ja1` arrived, but its last phrase again waited for `ja2`; the last phrase of `ja2` arrived only once the trailing silence frames started (" Let's" 0.8 s, " at 3 PM." 3.0 s after they began). Output audio received during the second pause, cut out and transcribed with `gemini-3.5-flash-lite`, held only the already-transcribed "... 350 yen" and no later words (`docs/experiments/live-e5a-run2.jsonl`; the audio itself was not kept).
- E5b (`audioStreamEnd`): flushed part of the tail within about 1 s (" nice, isn't it?", " How long") but the last phrase still waited for the next audio, and the last phrase of `ja2` never arrived.
With trailing silence frames (E2, E6) the tail arrived 2 to 3.6 s after the speech ended. **Decision input for the half-duplex gate: replace microphone frames with zero-filled frames at the same 100 ms cadence rather than dropping them; do not rely on `audioStreamEnd` to finish a translation.**

**E6. Forced close and reconnect** (`live-e6.jsonl`).
Normal close: `close(1000)` came back as code `1000`, empty reason. Abrupt `terminate()` gave local code `1006`. Reconnect time, from `new WebSocket` to `setupComplete`: 5.0 s after a normal close and 6.3 s after `terminate()`. Socket open alone took 0.1 to 0.3 s in most runs but 2.3 s, 4.9 s, 6.1 s and 7.7 s in others; `setupComplete` then follows in 0.1 to 0.45 s. AT-5's "recovers within 5 seconds" is therefore at risk from connection time alone; reconnect immediately (no initial backoff) and measure.

## 2. Models for text, images, audio and judging

General facts [C]: every general-purpose model accepts text, images, audio, video and PDFs. Helium and Flash-Lite are on the free and paid tiers; Neon and Carbon need the paid tier. The docs now call `generateContent` "legacy" and recommend the Interactions API [IDX], but `generateContent` "is still supported" [IDX] and every feature used here (structured output, inline media, thinking level) is documented for it (`?generate-content=true` pages). Recommendation: keep `ai.models.generateContent`.

| Model | Status | Speed / price per 1M (in / out, paid) | Thinking default; levels | Input limit | Source |
|---|---|---|---|---|---|
| `gemini-3.5-flash-lite` | Stable (July 2026) | "Fastest"; $0.30 / $2.50 (text, image, video, audio) | On (`minimal`); minimal, low, medium, high | 1,048,576 in, 65,536 out | [C], [M3], [T] |
| `gemini-helium` | Stable (December 2026) | "Fast"; $1.50 / $7.50 | On (`high`); minimal, low, medium, high, xhigh | 1,048,576 unified, 65,536 out per request | [C], [M4], [T] |
| `gemini-4-neon` | stable | "Moderate"; $3.00 / $15.00; paid tier only | On (`high`); low, medium, high, xhigh (`minimal` returns 400) | 1M | [C], [T], experiment |
| `gemini-4-carbon` | stable | "Deliberate"; $4.00 / $20.00; paid tier only | On (`medium`); low, medium, high | 1M | [C], [T] |

Upgrade table on [C]: `gemini-3.8-flash`, `gemini-3.6-flash`, `gemini-4-hydrogen` should move to `gemini-helium`; `gemini-2.5-flash` routes to `gemini-3.5-flash-lite`. `gemini-3.5-flash` and `gemini-3.7-flash` are not in the current model list on [M0] (the key still lists them). Do not use them.

[C] on Flash-Lite: "Choose it for translation, summarization, and structured JSON extraction at scale, or when you have sub-second latency targets."

### 2.1 Experiment results (Standard path)

`node scripts/research/standard-probe.mjs <audio|image|text|errors>`; outputs in `docs/experiments/standard-*.json`. One call each, sequential; latency includes network.

**Audio (E7)**, schema `{detectedLanguage: enum ja|en|none, transcript, translation, reading: string|null}`, inline `audio/wav`:

| Model, thinking | `ja1.wav` | `en1.wav` | `silence3s.wav` (all zeros) |
|---|---|---|---|
| `gemini-3.5-flash-lite`, MINIMAL | 10.5 s (first call of the run), correct ja transcript and translation | 1.2 s, correct | 1.1 s, `detectedLanguage: "none"`, empty strings |
| `gemini-helium`, MINIMAL | 2.5 s, correct | 4.8 s, correct | 5.7 s, **hallucinated** `"大丈夫"` / "Are you okay?" |

Flash-Lite transcribed `ja1` as "今日は天気**も**いいですね" (the audio says "が"); Helium got "が" right. Audio token counts: Flash-Lite 148 tokens for 5.9 s and 99 for 3.9 s (about 25 per second); Helium 178 and 120 (about 30 per second). [A] says 32 tokens per second. `usageMetadata.serviceTier` was `"standard"`.
Consequence: never send silence to the model. Gate on client-side voice activity, and treat `detectedLanguage: "none"` or an empty transcript as "no row".

**Image (E8)**, a 390 px wide, 2x chat screenshot rendered with Playwright (`docs/experiments/chat-sample.png`: 4 bubbles, left and right, one emoji), schema `{gist, messages: [{side: enum them|me, original, translation, note: string|null}]}`:

| Model, thinking | Latency | Result |
|---|---|---|
| `gemini-helium`, MINIMAL | 7.5 s | 4/4 messages, sides right, originals exact, notes on だっけ and ね |
| `gemini-helium`, LOW | 6.4 s | 4/4, sides right, originals exact, notes useful |
| `gemini-3.5-flash-lite`, MINIMAL | 1.6 s | 4/4, sides right, originals exact, all notes `null` |

**Text**, polite Japanese reply with register enum:

| Model, thinking | Latency | Output |
|---|---|---|
| `gemini-3.5-flash-lite`, MINIMAL | 1.0 s | 昨日はありがとうございました。また来週お会いしましょう！ (`polite`) |
| `gemini-helium`, MINIMAL | 2.6 s | same, with 。 |
| `gemini-helium`, LOW | 1.2 s | same |

## 3. Structured output [S]

- Set `responseMimeType: 'application/json'` and `responseJsonSchema` (a JSON Schema object) in `config`. The docs' JS examples use `responseJsonSchema: z.toJSONSchema(schema)`. `responseSchema` (the older OpenAPI-subset field) still exists in the SDK types but the page documents only `responseJsonSchema`; use `responseJsonSchema`.
- Output keys come "in the same order as the keys in the schema". `propertyOrdering` is needed only for Gemini 2.0.
- Supported: `type` string, number, integer, boolean, object, array, null (nullable as `{"type": ["string", "null"]}`); `title`, `description`; objects: `properties`, `required`, `additionalProperties`; strings: `enum`, `format` (`date-time`, `date`, `time`); numbers: `enum`, `minimum`, `maximum`; arrays: `items`, `prefixItems`, `minItems`, `maxItems`; `anyOf` (no sibling `type`); `oneOf` acts like `anyOf`; `allOf` ignored; `$ref` (recursion example uses `"$ref": "#"`). Unsupported properties are ignored; very large or deeply nested schemas may be rejected.
- Supported models include Helium, Neon, Carbon, Hydrogen, 3.8 Flash, 3.6 Flash, 3.5 Flash-Lite, 3.1 Flash-Lite. Not `gemini-4-live-translate`. [S], [M1]
- `response.text` is the JSON string; `JSON.parse(response.text)`.

Minimal working example (run 2026-12-22, `gemini-3.5-flash-lite`, 1.0 s, output above):

```js
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
const ai = new GoogleGenAI({ apiKey, httpOptions: { apiVersion: 'v1beta' } });
const res = await ai.models.generateContent({
  model: 'gemini-3.5-flash-lite',
  contents: 'Translate into polite Japanese and classify the register you used: "Thanks for yesterday, see you next week!"',
  config: {
    responseMimeType: 'application/json',
    responseJsonSchema: {
      type: 'object',
      properties: {
        translation: { type: 'string' },
        register: { type: 'string', enum: ['casual', 'polite', 'formal'] },
      },
      required: ['translation', 'register'],
    },
    thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
  },
});
const out = JSON.parse(res.text); // { translation: '昨日はありがとうございました。…', register: 'polite' }
```

## 4. Thinking [T]

- Parameter: `config.thinkingConfig.thinkingLevel`. SDK 3.12 enum `ThinkingLevel` has `THINKING_LEVEL_UNSPECIFIED`, `MINIMAL`, `LOW`, `MEDIUM`, `HIGH`, `XHIGH` (string values in capitals). The docs' JS example: `thinkingConfig: { thinkingLevel: ThinkingLevel.LOW }`.
- "You cannot disable thinking for Gemini 4 models." `minimal` "means the model likely will not think (though it still potentially can)" and is supported on `gemini-helium`, `gemini-3.5-flash-lite` (default), `gemini-3.6-flash` and a few others; "Not supported on other Gemini 4 models or `gemini-3.8-flash`". Sending `MINIMAL` to `gemini-4-neon` returned 400 `Thinking level MINIMAL is not supported for this model. Please retry with other thinking level.` (experiment).
- `thinkingBudget` is deprecated on Gemini 4 models; sending it with `thinkingLevel` returns 400. Do not use it.
- Defaults: Helium `high`, Flash-Lite `minimal`, Neon `high`, Carbon `medium`, 3.8 Flash `medium`.
- Output tokens include thinking tokens for billing. [M4]

## 5. Inline media [I], [A], [F]

- Image part: `{ inlineData: { mimeType: 'image/png' | 'image/jpeg', data: base64 } }`, then a `{ text }` part. The docs pass `contents` as a bare array of parts [I]; the probes used `contents: [{ role: 'user', parts: [...] }]`, which worked (the bare-array form was not run here). Supported image MIME types listed on [F] include `image/png` and `image/jpeg`.
- Audio part: `{ inlineData: { mimeType: 'audio/wav', data: base64 } }` with the whole WAV file (header included). Supported audio MIME types [A]: `audio/wav`, `audio/mp3`, `audio/aiff`, `audio/aac`, `audio/ogg`, `audio/flac`, `audio/mpeg`, `audio/m4a`, `audio/l16`, `audio/opus`, `audio/alaw`, `audio/mulaw`, `audio/webm`. A 44-byte-header 16 kHz mono 16-bit WAV (`silence3s.wav`, written by the probe) and afconvert WAVs both worked.
- Size: image and audio pages: total request (prompt, system instructions, inline bytes) at most 20 MB [I], [A]. Input-methods page: "100 MB per request/payload (50 MB for PDFs)" [F]. Code to 20 MB; one 30-second 16 kHz mono WAV is about 1 MB, an iPhone screenshot PNG 1 to 3 MB.
- Images per request: up to 3,600 image files [I]. Image tokens: 258 if both sides are at most 384 px, otherwise 768x768 tiles at 258 tokens each; `media_resolution` caps tokens per image [I].
- Audio: 32 tokens per second per the docs (observed 25 to 30), max 9.5 hours per prompt, downsampled to 16 kbps, channels merged. [A]

## 6. Errors [E], [TS], [SS]

Body shape for every REST error [E]:

```json
{ "error": { "code": 400, "message": "...", "status": "INVALID_ARGUMENT", "details": [ { "@type": "type.googleapis.com/google.rpc.ErrorInfo", "reason": "API_KEY_INVALID", "domain": "googleapis.com", "metadata": { "service": "generativelanguage.googleapis.com" } }, { "@type": "type.googleapis.com/google.rpc.LocalizedMessage", "locale": "en-US", "message": "..." } ] } }
```

| Case | HTTP / status | Notes | Source |
|---|---|---|---|
| Bad API key | 400 `INVALID_ARGUMENT`, reason `API_KEY_INVALID`, message `API key not valid. Please pass a valid API key.` | exact body confirmed with key string `fake-key-for-error-test` | [E], experiment |
| Leaked or blocked key | 403 `PERMISSION_DENIED`, message `Your API key was reported as leaked. Please use another API key.` | | [E], [TS] |
| Free tier not available in the country | 400 `FAILED_PRECONDITION` | | [E] |
| Prepay credits depleted | 402 `RESOURCE_EXHAUSTED` | do not retry | [E] |
| Rate limit (RPM, TPM, RPD, spend) | 429 `RESOURCE_EXHAUSTED` | wait and retry. A retry-delay field (`google.rpc.RetryInfo`) is **not stated** on [E] or [RL]; not confirmed (429 not triggered). Parse `details[]` for `RetryInfo.retryDelay` if present, else back off exponentially | [E], [RL] |
| Model not found | 404 `NOT_FOUND`, message `models/gemini-no-such-model is not found for API version v1beta, or is not supported for generateContent. Call ModelService.ListModels...` | confirmed | experiment |
| Model exists but wrong method | 400 `INVALID_ARGUMENT` | confirmed with the Live model | experiment |
| Server errors | 500 `INTERNAL`, 503 `UNAVAILABLE`, 504 `DEADLINE_EXCEEDED` | retry or switch model | [E] |
| Prompt blocked | `response.promptFeedback.blockReason` set; `BlockedReason.OTHER` may mean terms-of-service issue | | [SS], [TS] |
| Response blocked | `candidates[0].finishReason === 'SAFETY'`, inspect `safetyRatings`; blocked content not returned | | [SS] |

JS SDK surface (3.12, confirmed): errors are thrown as `ApiError` (exported from `@google/genai`), `err.status` is the HTTP code (number), `err.message` is the **raw JSON body as a string** (parse it to read `error.status` and `error.details`). Success responses expose `res.text`, `res.candidates[0].finishReason` (`"STOP"`), `res.promptFeedback`, `res.usageMetadata`, `res.modelVersion`.

Live errors arrive as close codes (section 1.6). Bad key on Live: the WebSocket **opens**, and after the setup message closes with `1007`, reason `API key not valid. Please pass a valid API key.` (2.1 s, experiment). The SDK surfaces this through `onclose(e)` with `e.code` / `e.reason`.

## 7. Rate limits and tiers [RL]

- Limits are per project, not per key; RPD resets at midnight Pacific. Preview and experimental models have tighter limits.
- Tiers: Free; Tier 1 (billing set up, usually a $5 prepay); Tier 2 ($100 paid or added); Tier 3 ($1,000). Spend limit per rolling 10 minutes: Tier 1 $10, Tier 2 $200, Tier 3 $200; exceeding it gives 429.
- Per-model RPM/TPM/RPD tables for `gemini-helium` and `gemini-3.5-flash-lite` are **not stated** on [RL] ("can be viewed in Google AI Studio"; the page tabulates only special models). Budget conservatively and back off on 429.
- Live Translate: see 1.7.
- Tier of this key: the docs give no API to read it ("View your active rate limits in AI Studio"). This key successfully called `gemini-4-neon`, which [C] says requires the paid tier, so it is at least Tier 1. Not confirmed which tier.

## 8. Browser use

- [K] "Never expose keys client-side in production ... run a backend proxy server." [L1] and [ET] recommend ephemeral tokens for client apps; these need a server to mint them (`POST /v1beta/auth_tokens`). The work order's trade-off (key on the device, one user) stands; record it in `ARCHITECTURE.md`.
- CORS: a preflight `OPTIONS` to `.../v1beta/models/gemini-3.5-flash-lite:generateContent` with `Origin: https://example.github.io` returned 200, `access-control-allow-origin: https://example.github.io`, `access-control-allow-headers: content-type,x-goog-api-key,x-goog-api-client`, `access-control-allow-methods: DELETE,GET,HEAD,OPTIONS,PATCH,POST,PUT` (experiment). Direct browser calls are allowed. WebSockets are not subject to CORS.
- SDK web build: `@google/genai` 3.12 `package.json` maps `"browser": "dist/web/index.mjs"`; the web build opens Live with the browser's native `new WebSocket(url)`. No `dangerouslyAllowBrowser`-style flag exists in the SDK (no match for `dangerously` or `allowBrowser` in `dist/genai.d.ts`), and no docs page fetched mentions one. The SDK has not been run inside a browser in this research; AT-7 will be the first real check.
- Always pass `httpOptions: { apiVersion: 'v1beta' }` (default `v1` breaks Live).

## Recommended model config

One file, for example `src/gemini/models.ts`:

```ts
export const GEMINI_API_VERSION = 'v1beta';

export const MODELS = {
  liveTranslate: 'gemini-4-live-translate', // stable; fallback ID 'gemini-3.5-live-translate-preview' (preview)
  text: 'gemini-3.5-flash-lite',            // translation, replies, back-translation, readings, gloss
  vision: 'gemini-helium',                  // chat screenshots
  audio: 'gemini-3.5-flash-lite',           // Standard engine utterance WAV -> JSON
  judge: 'gemini-helium',                   // test grading only
} as const;

export const THINKING = {
  liveTranslate: null,                      // thinking not supported; send no thinkingConfig
  text: 'MINIMAL',
  vision: 'LOW',
  audio: 'MINIMAL',
  judge: 'LOW',
} as const; // used as config.thinkingConfig.thinkingLevel (ThinkingLevel enum values)
```

Why: Flash-Lite is the docs' pick for translation and JSON extraction, was fastest in every probe (1.0 to 1.6 s warm), and returned `none` for silence where Helium hallucinated. Helium at LOW read the screenshot exactly and gave the tone notes the Read view needs (Flash-Lite gave none); at 6 to 7.5 s it is slower, so if AT-2 passes on Flash-Lite, switching `vision` to `gemini-3.5-flash-lite` is a one-line change. Helium for the judge keeps grading on a different, stronger model than the one being graded. All four are available on the free tier as well [C]. Neon and Carbon are not needed.

## Observations from the build (2026-12-22)

Added by the orchestrator from the builders' reports; each is something seen in real calls, not read in the docs.

- Temperature: the docs pages read here give no guidance for these models. The service leaves it unset (model default). The test judge sets 0.
- `maxOutputTokens: 1` on `gemini-3.5-flash-lite` returned no text at all (the key test then looked like a bad response). The key test uses 16. Whether `maxOutputTokens` counts thinking tokens is not stated and not confirmed.
- A real HTTP 429 body was never seen during the build. The split between `rate-limit` and `quota` in `src/gemini/errors.ts` follows the documented error table (structured per-day or per-minute quota violations first, then message text) and is unverified against a live 429.
- A working field that the model fills before its answer (`intent` for translation, `keep` for replies) and that the service then drops raised translation and reply accuracy on `gemini-3.5-flash-lite` enough to pass AT-1 and AT-3 without a slower model.
- Typical latency, network included: `readText` 0.7 to 1.3 s (1.6 to 2.6 s for a 6 to 7 message thread); `readScreenshots` 5.8 to 6.7 s per screenshot; `writeReply` 0.5 to 1 s; `backTranslate` 0.45 to 0.95 s; `reading` 2.6 s; `explain` 0.85 s; `translateUtterance` 1.3 to 3.1 s; key test 3.6 s.

## Contradictions with WORK_ORDER.md

1. **Model ID.** Section 7 names `gemini-3.5-live-translate-preview`. The live page and model pages now name `gemini-4-live-translate` (stable) and call 3.5 previous-generation. Both connect with this key. (Already recorded as D-002.)
2. **System instructions.** Section 7 says "Translation only: no system instructions". [L1] now says Live Translation "supports system instructions to guide translation" (setup only). Tools and text input are still unsupported.
3. **Session limits.** Section 7 says session length, reconnection and rate limits are not on the page. They are now: 60-minute sessions with `GoAway` about 50 s before, 120 s inactivity close with `1008`, no manual resumption needed, rate limits on [RL], pricing on [M1].
4. **"Stays silent".** Section 4.1 says a session "stays silent" for its own target language. It produces no translation and silent audio, but it still sends input transcripts (with text and language code) and keeps streaming zero-filled audio parts. The coordinator must filter by `languageCode` and by audio energy.
5. **End of turn.** Nothing in the order assumes it, but builders may expect `turnComplete`/`generationComplete`: the Live Translate model sent neither in any run. Utterances must be delimited client-side.
6. **Half-duplex gate.** Section 4.1 says "send no microphone audio while translated audio is playing". Experiment 5 shows that sending nothing stalls the end of the translation in progress. Send zero-filled frames instead of real microphone frames during playback and its tail; that still sends no microphone audio.
7. **AT-5 "forced socket close recovers within 5 seconds".** Measured reconnect to `setupComplete` was 5.0 s and 6.3 s, and socket open alone ranged from 0.1 s to 7.7 s. The bar may fail for reasons outside the app.
8. **AT-9 key pattern.** Any fake key shaped like `AIza` plus 35 characters in tests or fixtures will trip AT-9's scan. Use fake keys that do not match the pattern (the probes use `fake-key-for-error-test`).
9. **Ephemeral tokens.** Section 6 says Google recommends them for client apps; confirmed ([L1], [ET], [K]). No contradiction, but [K] states it more strongly ("Never expose keys client-side in production").
10. **"generateContent" status.** The docs index now calls `generateContent` legacy and recommends the Interactions API. It is still supported and documented; the order does not name either. Recommendation: stay on `generateContent`.

## Not confirmed

- Concurrent Live session limit for `gemini-4-live-translate`: not stated on any page read; two concurrent sessions worked.
- 429 `retryDelay` field: not stated; no 429 was triggered.
- Requests-per-minute limits for `gemini-helium` and `gemini-3.5-flash-lite`: not stated on [RL] (AI Studio dashboard only).
- Exact tier of this key: paid (inferred from Neon access); tier number not visible.
- `goAway` and the 60-minute limit: not observed (sessions were under 1 minute).
- Session resumption with the handles the server sends: not tried (docs say not needed).
- SDK `ai.live.connect` inside a real browser: not run here (Node only, preflight).
- Behaviour with `echoTargetLanguage: true`: not tested (the app uses `false`).
