# Interpreter

A personal translator between English and one partner language (Japanese by default), built as a web app with iPhone Safari in mind. It has two modes: live conversation, and text. It is a static site with no backend: your browser talks to Google's Gemini API directly.

**Try it:** https://jlee2000.github.io/interpreter/

**You need your own Gemini API key.** Paste it once in Settings. It is stored in that browser's local storage on that device and is sent only to `generativelanguage.googleapis.com`. Without a key, add `?demo=1` to the URL to look around with canned data.

## What it does

**Conversation**

- **Two-way:** the phone sits between two people. Each speaks their own language. The screen shows each utterance with its translation, and the app speaks the translation.
- **Listen:** one direction only, partner language to English, as running captions.
- Two engines. **Standard** (the default) waits for a pause, then transcribes and translates the utterance in one request. **Live** streams audio to Gemini's Live translation model and shows captions while a person is still speaking; it falls back to Standard if it cannot start.
- In two-way mode, while the app is speaking it does not pass microphone audio to the model, so it does not translate its own voice. Listen mode keeps listening; use headphones there if you turn speech on.
- A "show to the other person" view puts the latest translation in very large type.

**Text**

- **Read:** paste text, or add screenshots of a chat. You get a short gist, then every message in order with who said it, the original, the English, and a note where tone or slang changes the meaning. Tap a message for a word-by-word gloss.
- **Reply:** type English and get a reply in the partner language in a casual, polite or formal register, with a romanised reading, two alternative phrasings, and a back-translation made by a separate request that sees only the partner-language text, as an independent check on what you are about to send.

**Also:** history kept on the device (export as Markdown, delete one or all), a web app manifest and service worker so it can be added to a home screen, light and dark.

## What has been verified, and what has not

Everything below was measured on 2026-12-23 by `npm run verify` (the last row by `npm run verify:deployed`). Speech tests used 39 audio clips made with computer voices; screenshot tests used 12 synthetic chat screenshots; where meaning had to be graded, a second Gemini model judged it against a written rubric. The numbers, the evidence and the limits of each test are in [`REPORT.md`](REPORT.md) and [`verification/results.md`](verification/results.md).

| Test | Result |
|---|---|
| Japanese chat messages to English (20 messages with slang, emoji, particles, polite forms) | Pass: 20 of 20 judged correct |
| Reading chat screenshots (12 screenshots, 78 messages) | Pass: every message found, in order, on the correct side; 99.9% of characters; 77 of 78 translations judged correct |
| Replies (15 inputs in 3 registers) | Pass: 43 of 45 back-translations judged equivalent; 44 of 45 in the requested register |
| Standard engine on every audio clip | Pass: language, transcript and translation right on 51 of 51 segments; silence produced nothing |
| **Live engine on every audio clip, in real time** | **Fail: 45 of 58 translations judged correct (77.6%; the bar was 85%). Connection handling passed: a 10-minute conversation stayed connected and a killed connection recovered within 4 seconds** |
| Half-duplex in two-way mode (the app must not hear itself), with simulated speakers | Pass: 23 of 23 proofs |
| End to end in Chromium with real Gemini calls | Pass: 15 of 15 flows |
| Layout in WebKit at 390 by 844, light and dark | Pass: 32 of 32 checks |
| Build hygiene (typecheck, lint, 1,081 unit tests, no secrets or personal data) | Pass |
| The deployed site | Pass |

Because the Live engine missed its bar, the Standard engine is the default. Live can be chosen in Settings.

**Built and unit-tested, but not covered by any of the tests above:** the word-by-word gloss, the romanised reading, the alternative phrasings of a reply, Listen mode on the Standard engine, and exporting or deleting history.

**Not tested:** any real iPhone, any real microphone, and any human speech. The code is written for iPhone Safari's rules (a tap before audio, its own audio capture and resampling, safe areas, a wake lock), but how it behaves on a phone has not been observed: whether it installs to the home screen, how loud the spoken translation is, whether the app ever hears itself in an echoey room. Only Japanese has been tested; Korean is configured but untested.

## Run it yourself

Requires Node 22.12 or later.

```sh
npm ci
npm run dev        # http://localhost:5173/interpreter/
npm run build      # typecheck, then build to dist/
npm test           # unit tests, no network
```

The acceptance tests call the real Gemini API and cost money (a full first run is a few dollars; reruns come from a local cache):

```sh
cp .env.example .env      # then put your key after GEMINI_API_KEY=
npx playwright install chromium webkit
npm run verify            # AT-1 to AT-9, writes verification/results.md
npm run verify:deployed   # AT-10, against the live site
```

The test fixtures are committed. Regenerating them (`npm run fixtures:audio`, `npm run fixtures:screens`) needs macOS, because they are made with its voices and fonts.

## Privacy and the key

- There is no server. Text, images and audio go from your browser straight to Google's Gemini API, under your key and Google's terms for it.
- The key and your settings stay in the browser's local storage; history stays in IndexedDB on the device.
- Keeping a long-lived key in a browser is a trade-off: anyone with access to the unlocked device's browser storage could read it. Restrict the key to the Generative Language API in Google AI Studio and set a spending limit.
- The Live engine bills for every minute a session is open, whether or not anyone is speaking.

## How it is put together

React, TypeScript and Vite. [`ARCHITECTURE.md`](ARCHITECTURE.md) follows the plumbing: what talks to what, what happens to audio and text at each step, and what to be careful about. [`DECISIONS.md`](DECISIONS.md) records each choice with its reason and the alternative. [`docs/gemini-notes.md`](docs/gemini-notes.md) holds the API facts the code relies on, each with its source and date.

The app was built in one unattended overnight run from [`WORK_ORDER.md`](WORK_ORDER.md); [`REPORT.md`](REPORT.md) is the account of that run.
