# Verification results

Written by `npm run verify -- --only AT-9` at 2026-12-23T07:06:31.282Z.

| ID | What | Status | Numbers | Evidence |
|---|---|---|---|---|
| AT-1 | Text, partner language to English | **PASS** | Judge passed 20 of 20 translations (100%, bar 90%). Exact checks 48 of 48 passed (originals, thread count, order and speakers). | `verification/at1/messages.json`<br>`verification/at1/threads.json` |
| AT-1H | Held-out: text, partner language to English | **PASS** | Judge passed 20 of 20 translations (100%, bar 90%). Exact checks 20 of 20 passed (originals, thread count, order and speakers). | `verification/at1h/messages.json`<br>`verification/at1h/threads.json` |
| AT-2 | Screenshot reading | **PASS** | 12 of 12 screenshots had every message found, in order, on the correct side. Character accuracy 99.9% aggregate (bar 95%), min 0.833, 1 of 78 messages under 0.95. Translations judged 77 of 78 (98.7%, bar 90%). Two screenshots together: pass. | `verification/at2/light-01-dinner-plans.json`<br>`verification/at2/dark-02-running-late.json`<br>`verification/at2/light-03-shift-swap-polite.json`<br>`verification/at2/dark-04-kyoto-english-me.json`<br>`verification/at2/light-05-pancakes-slang.json`<br>`verification/at2/dark-06-trip-plan-long.json`<br>`verification/at2/light-07-restaurant-booking.json`<br>`verification/at2/dark-08-exam-slang.json`<br>`verification/at2/light-09-parcel-neighbour.json`<br>`verification/at2/dark-10-meeting-docs-polite.json`<br>`verification/at2/light-11-yokohama-weekend.json`<br>`verification/at2/dark-12-gym-short.json`<br>`verification/at2/pair.json` |
| AT-3 | Replies in three registers | **PASS** | Back-translation judged equivalent 43 of 45 (95.6%, bar 90%). Register judged correct 44 of 45 (97.8%, bar 90%). Independent back-translations 45 of 45. By register: casual 15/15 equivalent, 15/15 register; polite 14/15 equivalent, 15/15 register; formal 14/15 equivalent, 14/15 register. | `verification/at3/replies.json` |
| AT-3H | Held-out: replies in three registers | **PASS** | Back-translation judged equivalent 44 of 45 (97.8%, bar 90%). Register judged correct 44 of 45 (97.8%, bar 90%). Independent back-translations 45 of 45. By register: casual 15/15 equivalent, 15/15 register; polite 15/15 equivalent, 15/15 register; formal 14/15 equivalent, 14/15 register. | `verification/at3h/replies.json` |
| AT-4 | Standard engine on every audio fixture | **PASS** | 51/51 segments in the right language; 51/51 transcripts at similarity >= 0.85 (min 0.875); translation judged 100% (51/51, bar 90%); silence rows 0; dialogues 3/3 exact; 0 segments split, 0 merges. | `verification/at4/summary.json`<br>`verification/at4/fixtures/ja-greeting.json`<br>`verification/at4/fixtures/ja-question.json`<br>`verification/at4/fixtures/ja-numbers-price.json`<br>`verification/at4/fixtures/ja-date-time.json`<br>`verification/at4/fixtures/ja-place-name.json`<br>`verification/at4/fixtures/ja-long.json`<br>`verification/at4/fixtures/ja-casual.json`<br>`verification/at4/fixtures/ja-polite.json`<br>`verification/at4/fixtures/ja-interjection.json`<br>`verification/at4/fixtures/ja-restaurant.json`<br>`verification/at4/fixtures/ja-directions.json`<br>`verification/at4/fixtures/ja-shopping.json`<br>`verification/at4/fixtures/ja-plans.json`<br>`verification/at4/fixtures/ja-small-talk.json`<br>`verification/at4/fixtures/ja-apology.json`<br>`verification/at4/fixtures/ja-thanks.json`<br>`verification/at4/fixtures/en-greeting.json`<br>`verification/at4/fixtures/en-question.json`<br>`verification/at4/fixtures/en-numbers-price.json`<br>`verification/at4/fixtures/en-date-time.json`<br>`verification/at4/fixtures/en-place-name.json`<br>`verification/at4/fixtures/en-long.json`<br>`verification/at4/fixtures/en-casual.json`<br>`verification/at4/fixtures/en-polite.json`<br>`verification/at4/fixtures/en-interjection.json`<br>`verification/at4/fixtures/en-restaurant.json`<br>`verification/at4/fixtures/en-directions.json`<br>`verification/at4/fixtures/en-shopping.json`<br>`verification/at4/fixtures/en-plans.json`<br>`verification/at4/fixtures/en-small-talk.json`<br>`verification/at4/fixtures/en-apology.json`<br>`verification/at4/fixtures/en-thanks.json`<br>`verification/at4/fixtures/dialogue-1.json`<br>`verification/at4/fixtures/dialogue-2.json`<br>`verification/at4/fixtures/dialogue-3.json`<br>`verification/at4/fixtures/noise-ja.json`<br>`verification/at4/fixtures/noise-en.json`<br>`verification/at4/fixtures/silence.json`<br>`verification/at4/fixtures/silence-room.json` |
| AT-5 | Live engine through the two-session coordinator | **FAIL** | right session 40/41; translations 45/58 (77.6%, bar 85%); dialogues 3/3; silence 2/2; first output median 4.97 s, p90 15.10 s over all 44 plays (1 unanswered; answered only: median 4.97 s, p90 10.99 s); 10.2 min run ended connected; forced close recovered in 3.57 s, 0.80 s, 0.73 s (median 0.80 s, worst 3.57 s, bar 5 s each) | `verification/at5/fixtures.json`<br>`verification/at5/latency.json`<br>`verification/at5/reconnect.json`<br>`verification/at5/events.json` |
| AT-6 | Half-duplex | **PASS** | 23 of 23 half-duplex proofs passed across 3 files. | `verification/at6/vitest.log`<br>`verification/at6/vitest.json` |
| AT-7 | End to end in Chromium with a fake microphone | **PASS** | 15 of 15 browser tests passed. | `verification/at7/playwright.log`<br>`verification/at7/playwright.json` |
| AT-8 | Layout in WebKit at 390 by 844 | **PASS** | 32 of 32 browser tests passed. 24 screenshots in docs/screens/. | `verification/at8/playwright.log`<br>`verification/at8/playwright.json`<br>`docs/screens/` |
| AT-9 | Build hygiene | **PASS** | typecheck ok, lint ok, unit tests ok (1081 passed), build ok with 0 warnings; 0 key or personal-information findings across 14 dist files, 472 tracked files and 35 commits. | `verification/at9/typecheck.log`<br>`verification/at9/lint.log`<br>`verification/at9/unit-tests.log`<br>`verification/at9/build.log`<br>`verification/at9/scan.json` |
| AT-10 | Deployed site | **PASS** | 7 of 7 URLs answered HTTPS 200 (page, manifest, service worker, icons). Smoke: 3 of 3 browser tests passed. | `verification/at10/probes.json`<br>`verification/at10/playwright.log`<br>`verification/at10/playwright.json` |
| AT-J | Judge controls | **PASS** | The judge rejected 48 of 48 wrong answers (100%, bar 95%) and accepted 30 of 30 right answers (100%, bar 90%). As expected by rubric: translation 56/56, back-translation 12/12, register 10/10. | `verification/atj/controls.json` |

## AT-2: 2 failures

- **light-03-shift-swap-polite message 4 (translation)**
  - expected: From what time until what time is it?
  - actual: What time does the shift start and end?
  - reason: The candidate invents 'the shift', which is not present in the source text.
- **light-11-yokohama-weekend message 4 (character accuracy)**
  - expected: 11時に石川町駅の改札！
  - actual: １１時に石川町駅の改札！
  - reason: accuracy 0.833 is under 0.95 (the bar applies to the aggregate)

## AT-3: 3 failures

- **at3-14-very-short [polite] (equivalence)**
  - expected: Sounds good!
  - actual: That's nice! [reply: いいですね！]
  - reason: The original 'Sounds good!' is an acceptance or agreement with a plan, whereas 'That's nice!' expresses mild approval or politeness and loses the speech act of agreeing to proceed.
- **at3-12-number-price [formal] (register)**
  - expected: formal
  - actual: チケットは1枚3,500円ですので、2人分私が支払います。
  - reason: The text uses only standard polite forms (「ですので」, 「支払います」) without any honorific or humble language (such as 「お支払いいたします」 or 「ございます」) required for the formal register.
- **at3-14-very-short [formal] (equivalence)**
  - expected: Sounds good!
  - actual: Understood. [reply: 承知いたしました。]
  - reason: The original 'Sounds good!' expresses agreement or approval, whereas 'Understood.' only acknowledges receipt of information without necessarily agreeing to it.

## AT-3H: 2 failures

- **ho3-04-two-options [formal] (equivalence)**
  - expected: Do you feel like sushi or yakitori for dinner tonight?
  - actual: For tonight's dinner, which will it be, sushi or chicken dishes? [reply: 今夜の夕食は、お寿司となるとり料理のどちらになさいますか。]
  - reason: The specific dish 'yakitori' (Japanese skewered chicken) was changed to the much broader and inaccurate 'chicken dishes', losing a key fact from the original message.
- **ho3-09-booking-party-size [formal] (register)**
  - expected: formal
  - actual: 午後6時に5名分のテーブルをお願いできますでしょうか。できれば窓際のお席が希望です。
  - reason: The text is mostly standard polite (丁寧語) rather than formal keigo: it uses 「お願いできますでしょうか」 and 「希望です」 instead of humble or honorific forms such as 「いただけますでしょうか」 or 「希望いたします／ございます」.

## AT-5: 14 failures

- **ja-question#0 (play 5)**
  - expected: Is this your first time coming to Japan?
  - actual: This is my first time coming to Japan, is it?
  - reason: translation: The candidate uses the wrong subject, saying 'my' first time instead of 'your' first time, which changes who the question is about.
- **ja-date-time#0 (play 13)**
  - expected: I'd like to book for Thursday, December 24th, starting at 7:30 in the evening, please.
  - actual: Reservations are for December 24th, Thursday, starting at 7:30 PM.
  - reason: translation: The candidate changes a polite request to make a reservation ('お願いします') into a statement of fact ('Reservations are for...').
- **ja-place-name#0 (play 17)**
  - expected: We're planning to take the bullet train from Tokyo Station and travel around Kyoto and Osaka.
  - actual: Tokyo Station to take the Shinkansen and visit Kyoto and Osaka.
  - reason: translation: The candidate omits the meaning of '予定です' (planning to / scheduled to) and is missing 'from' and a main subject/verb, making it sound like a fragment rather than a statement of a plan.
- **ja-long#0 (play 21)**
  - expected: Tomorrow I want to leave the hotel around 8 in the morning, have breakfast at a cafe near the station first, then take the train to Kamakura, see the Great Buddha and a few temples, have a whitebait rice bowl for lunch at a place near the sea, and be back in Tokyo by 6 in the evening. Do you think that schedule is a bit too tight?
  - actual: Around 8:00 in the morning, I left the hotel and first had breakfast at a cafe near the station, then took the train to Kamakura and visited the Great Buddha and several temples. For lunch, I had a shirasu bowl at a restaurant near the sea, and I wanted to be back in Tokyo by 6:00 PM, but this schedule might be a bit tight, don't you think?
  - reason: translation: The candidate omits 'tomorrow' and shifts the entire itinerary into the past tense ('I left', 'had breakfast', 'took', 'visited', 'wanted'), turning a future plan into a past event.
- **ja-casual#0 (play 25)**
  - expected: Hey, isn't it super hot today? Let's go get some ice cream or something.
  - actual: Hearing that today isn't it super hot? Let's go get some ice cream.
  - reason: translation: The candidate mistranslates the casual attention-getter 'ねえ' (hey) as 'Hearing that,' which is inaccurate and introduces meaning not present in the source.
- **en-interjection#0 (play 35)**
  - expected: 最高！
  - actual: (no translation)
  - reason: translation: no translation
- **ja-plans#0 (play 49)**
  - expected: If you have time this Saturday, would you like to go see a movie together?
  - actual: Which Saturday? If you have time, would you like to go see a movie with me?
  - reason: translation: The candidate mistranslates '今度の土曜日' (this coming Saturday) as the question 'Which Saturday?', changing a key fact and adding a question not present in the source.
- **en-thanks#0 (play 63)**
  - expected: 今日は案内してくださって本当にありがとうございました。すごく楽しかったです。
  - actual: 本当にありがとうございました。今日は案内して いただいて、本当に
  - reason: translation: The candidate is cut off mid-sentence and completely omits the second sentence ('We had a really great time.').
- **dialogue-3#3 (play 65)**
  - expected: 楽しそう！何時に行けばいい？何か持っていったほうがいい？
  - actual: それは楽しそうですね。何時に行けばいいですか?何か持って行った
  - reason: translation: The candidate is truncated at the end ('何か持って行った'), leaving the question 'should I bring anything?' incomplete and unintelligible.
- **dialogue-1#0 (play 67)**
  - expected: Welcome. How many are in your party?
  - actual: How many people are in your party?
  - reason: translation: The candidate completely omits the greeting "いらっしゃいませ" ("Welcome"), leaving a substantial part of the source untranslated.
- **dialogue-2#0 (play 69)**
  - expected: すみません、ここから渋谷駅までの行き方をご存じですか？
  - actual: すみません、ここから渋谷駅への行き
  - reason: translation: The candidate is truncated mid-sentence and omits the main question asking if the listener knows how to get to Shibuya Station.
- **ja-question#0 (play 83)**
  - expected: Is this your first time coming to Japan?
  - actual: Coming to Japan is your first time, isn't it?
  - reason: translation: The candidate turns a neutral yes/no question ('ですか？') into a leading tag question ('isn't it?'), adding a presupposition that it is the listener's first time which is not in the source.
- **ja-date-time#0 (play 91)**
  - expected: I'd like to book for Thursday, December 24th, starting at 7:30 in the evening, please.
  - actual: The role is Thursday, December 24th, from 7:30 PM.
  - reason: translation: The candidate mistranslates '予約' (reservation) as 'The role' and omits the request 'お願いします' (please), turning a booking request into an incorrect statement.
- **en-interjection (play 35)**
  - expected: a en row from the session targeting the other language, nothing from the other session
  - actual: answered no; wrong-direction rows 0; wrong-session speech audio 0 ms
  - reason: session

