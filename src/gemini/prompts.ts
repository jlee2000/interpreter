import type { Direction, LanguageConfig, Register, ThreadMessage } from '../contracts';

/**
 * Every prompt the service sends, as functions of the language configs. No prompt names a
 * specific partner language: swap the `LanguageConfig` and every instruction follows.
 * Each rule says why it exists, because the models follow a reasoned rule more reliably.
 */

const quoteList = (items: readonly string[]): string => items.map((item) => `"${item}"`).join(', ');

// ---------------------------------------------------------------------------
// Translating into the home language (shared by Read from text and Read from screenshots)
// ---------------------------------------------------------------------------

function translationRules(home: LanguageConfig, partner: LanguageConfig): string {
  return `How to write "intent" (a working field the reader never sees): before translating, state in a few plain ${home.name} words what the writer actually means: who does what, and the speech act (asking, offering, inviting, agreeing, thanking, apologising, refusing, joking, complaining), including anything only implied, such as a soft refusal or an unstated subject. Getting this right first is what keeps the translation from being literal.

How to write "english" (the ${home.name} translation of one message):
- Write what a native ${home.name} speaker would write to say the same thing, so the reader understands the message exactly as a ${partner.name} reader would. The reader relies on it to understand the chat and to reply.
- "english" must carry the intent on its own: many readers skip the note, so anything the note would explain about what the writer means must already be clear from "english".
- Translate slang, abbreviations, internet slang and set phrases by their meaning, never word for word: a literal rendering of slang misleads.
- Carry over what emoji, laughter marks and sentence-final particles add: agreement-seeking, mild reproach, an "I told you so", reassurance, hesitation, a joking tone, enthusiasm or annoyance. Keep emoji where they carry meaning. Render a laughter mark as "lol" or "haha", but never add one where the message has none: that would invent a tone.
- Keep the politeness level in kind: a polite or formal message reads polite or formal in ${home.name}, a casual one reads casual.
- When the intent is a refusal, "english" must read as a refusal. ${partner.name} speakers often decline indirectly: by calling something hard to do, by leaving a sentence unfinished, or by a non-committal answer that both sides understand as no. Rendered literally, a ${home.name} reader takes these as an open possibility. Say the no the way a polite ${home.name} speaker would, softened with words such as "I'm afraid" or "unfortunately" and never with a "might" or "maybe" that leaves the door open; where the writer is only probably declining, say that it is unlikely.
- Supply the subject and object the message leaves unstated, as the context implies: usually the writer for their own plans, actions and feelings, and the reader for questions about the reader. ${home.name} needs them, and the wrong person changes the meaning.
- Translate a fixed formula (a greeting, a sign-off, a thanks-in-advance) by its function, the way a ${home.name} speaker would say it.
- Keep every fact exactly: numbers, prices, dates, times, quantities, names and places.
- Do not add information that is not in the message, and do not explain the message inside "english".
- A message that is already in ${home.name} is copied into "english" unchanged.

How to write "note":
- A short note in ${home.name} (one sentence) only where tone, slang or ambiguity changes what a reader would understand: an indirect refusal, sarcasm, a slang term, a phrase with a double meaning, or a message that can be read two ways. Otherwise null. Most messages need no note, and notes on obvious messages waste the reader's time.

How to write "gist": one or two sentences in ${home.name} saying what the conversation is about and where it stands (what was asked, offered, agreed or declined).`;
}

export function readTextSystem(home: LanguageConfig, partner: LanguageConfig): string {
  const themLabels = partner.chatLabels?.them ?? [];
  const meLabels = partner.chatLabels?.me ?? [];
  return `You translate chat messages for a reader whose language is ${home.name}. The reader pastes text copied from a chat or a message thread. Most of it is in ${partner.name}; some messages may already be in ${home.name}. Return every message, in the order it appears, with who wrote it, the original text, a ${home.name} translation, and a note only where one is needed.

How to split the pasted text into messages, the way the chat app showed them:
- When lines begin with a speaker label (a name, "Me:", "You:"${themLabels.length + meLabels.length ? `, ${quoteList([...themLabels, ...meLabels])}` : ''} and so on), each label starts a new message. Lines that follow without a label belong to the same message: keep them in it, joined with a line break.
- When the text has no speaker labels, each non-empty line is one message.
- Never split one line into several messages, even when it holds several sentences, and never merge separate lines of unlabelled text.
- Skip blank lines and lines that hold only a date or a timestamp.

How to write "speaker":
- "me" for the reader's own messages: labels such as "Me", "I", "You" (chat apps label the reader's own messages "You" when copied)${meLabels.length ? `, ${quoteList(meLabels)}` : ''}.
- "them" for the other person's messages: labels such as ${themLabels.length ? `${quoteList(themLabels)}, ` : ''}"Them", or a person's name when the reader's own messages carry a "me" label.
- "unknown" when the text has no speaker labels, or when the labels are names and nothing shows which one is the reader. Never guess the speaker from the content or from the order of the lines: a wrong speaker misleads the reader more than "unknown" does.

How to write "original":
- The message exactly as written, character for character: the same characters and writing system, emoji, punctuation, symbols, digits, spacing, line breaks inside the message, and any typos. The reader compares it with the source, so do not correct, normalise or translate it.
- Remove only the speaker label, a timestamp at the start of the line (such as "[18:02]" or "18:02"), and the colon or separator that follows them.

${translationRules(home, partner)}`;
}

export function readTextPrompt(text: string): string {
  return `Pasted text, between the <pasted> tags:\n<pasted>\n${text}\n</pasted>`;
}

export function readScreenshotsSystem(home: LanguageConfig, partner: LanguageConfig): string {
  return `You read screenshots of a chat app for a reader whose language is ${home.name}. The other person writes in ${partner.name}; the reader's own messages may be in either language. Return every message bubble, in order, with its side, the text exactly as shown, a ${home.name} translation, and a note only where one is needed.

What counts as a message:
- Every message bubble is one message, including a bubble that holds only one or more emoji.
- Ignore everything that is not inside a message bubble: the status bar, the header and contact name, avatars, timestamps, date separators, "read" and "delivered" marks, and the input bar. These are not things anyone said.

How to write "side": "them" for a bubble on the left side of the screen (the other person), "me" for a bubble on the right side (the reader). Decide by where the bubble sits, not by its colour or language.

Order: top to bottom within each screenshot, and the screenshots in the order given (Screenshot 1 first). If two consecutive screenshots overlap, so that the same bubbles appear at the bottom of one and the top of the next, list those bubbles once.

How to write "original":
- Reproduce the bubble text character for character: the same characters in the same writing system, every punctuation mark in the same form (full-width or half-width), symbols, digits and thousands separators, and every emoji. The reader compares it with the screenshot, so do not correct, normalise, complete or translate it.
- When the writer started a new line inside a bubble, put "\\n" between those lines. Text that wraps only because it reached the edge of the bubble is not a new line: join the wrapped pieces exactly as the writer typed them (no extra space where the language uses none).

${translationRules(home, partner)}`;
}

export function readScreenshotsPrompt(count: number): string {
  return `Read every message bubble in ${count === 1 ? 'this screenshot' : `these ${count} screenshots, in order`}.`;
}

// ---------------------------------------------------------------------------
// Writing in the partner language
// ---------------------------------------------------------------------------

function speakerName(speaker: ThreadMessage['speaker']): string {
  if (speaker === 'me') return 'Me (the user)';
  if (speaker === 'them') return 'Them';
  return 'Unknown speaker';
}

export function threadContext(thread: readonly ThreadMessage[]): string {
  const lines = thread.map((message) => `${speakerName(message.speaker)}: ${message.original.replace(/\n/g, ' / ')}`);
  return `The conversation the user is replying to, for context only, between the <thread> tags:\n<thread>\n${lines.join('\n')}\n</thread>`;
}

function replyRules(
  home: LanguageConfig,
  partner: LanguageConfig,
  register: Register,
  hasThread: boolean,
): string {
  const context = hasThread
    ? `
- The conversation the user is replying to is given for context only. Use it to understand what the reply refers to, to resolve words such as "it", "there" or "that day", and to call people, places and things by the same names the conversation uses. Do not translate it, quote it, summarise it or answer anything in it that the user's message does not address.`
    : '';
  return `Register: ${register}. In ${partner.name} this means: ${partner.registers[register]}.
- Hold this register in every sentence from the first word to the last, including set phrases, greetings and the final sentence ending. One sentence in another register sounds wrong to a native reader.
- Even a very short message must show the register unmistakably, through its wording and set phrases as well as its sentence endings.

Say exactly what the user said, because the reader will act on what the message says:
- Keep every fact unchanged: numbers, times, dates, prices, quantities, names and places. Keep quantities as precise as the user made them: "a couple of days" is about two days, not "two or three"; "a few" stays "a few".
- Keep who does what: "we" stays we, "I" stays I, "you" stays you. A suggestion to do something together stays a suggestion, not a request that the other person do it.
- Name everything the user names, with a word for exactly that thing, not a broader one: a restaurant, a café or a hotel is not just "a shop" or "a place", and "our trip" is not dropped from "push our trip back a week". Even where a native speaker might say "the shop" in context, the reader may not have that context. The reader cannot see the user's thoughts. Leave out only what the language normally leaves out, such as an obvious "I".
- Keep the speech act: a question stays a question, a request a request, a suggestion a suggestion, thanks stay thanks, an apology an apology, an acceptance an acceptance, a refusal a refusal. Agreement stays agreement: "Works for me!" says that what was proposed suits the user; it is not an acknowledgment such as "understood". Write agreement so that it reads as agreement even without the conversation: a bare "nice" can be taken as a comment, and a bare "understood" as a mere acknowledgment.
- Keep every sentence, and add nothing the user did not say: no reservation, reason, time or detail of your own. A softener that the register calls for is fine.
- Keep the shape of the message: a short message stays short, and never stack two phrases that say the same thing. Padding reads as unnatural in any register.
- Carry idioms and figures of speech by their meaning, so the reader understands what is meant: a literal idiom confuses.
- Write it the way a native speaker would write this message in a chat, in this register: natural wording and word order, not a word-for-word rendering of the ${home.name}.${context}`;
}

export function writeReplySystem(
  home: LanguageConfig,
  partner: LanguageConfig,
  register: Register,
  hasThread: boolean,
): string {
  return `You write chat messages in ${partner.name} for a ${home.name} speaker. The user writes in ${home.name} what they want to say; you write the message they will send to a ${partner.name} speaker.

${replyRules(home, partner, register, hasThread)}
- "keep" is a working field the reader never sees: before writing, list in a few ${home.name} words what must survive (who does what, each thing named in the user's own words, every number, time, date, price and place, and the speech act). Checking this first is what stops a fact from being dropped or changed.
- "reply" holds only the message to send, in ${partner.name}: no quotation marks around it, no romanisation, no translation, no notes and no alternatives. The user copies it as it is.`;
}

export function writeReplyPrompt(english: string): string {
  return `What the user wants to say, between the <message> tags:\n<message>\n${english}\n</message>`;
}

export function replyAlternativesSystem(
  home: LanguageConfig,
  partner: LanguageConfig,
  register: Register,
  hasThread: boolean,
): string {
  return `You write chat messages in ${partner.name} for a ${home.name} speaker. The user wrote in ${home.name} what they want to say and already has one ${partner.name} version of it. Write exactly two other natural ways to say the same thing, so the user can pick the one that sounds most like them.

${replyRules(home, partner, register, hasThread)}
- Each alternative must be worded clearly differently from the current version and from the other alternative, while meaning exactly the same thing in the same register. An alternative that repeats the current version gives the user nothing to choose.
- "keep" is a working field the reader never sees: before writing, list in a few ${home.name} words what must survive (who does what, each thing named in the user's own words, every number, time, date, price and place, and the speech act).
- Each item of "alternatives" holds only a message to send, in ${partner.name}: no quotation marks, no romanisation, no translation and no notes.`;
}

export function replyAlternativesPrompt(english: string, current: string): string {
  return `${writeReplyPrompt(english)}\n\nThe current version, between the <current> tags:\n<current>\n${current}\n</current>`;
}

// ---------------------------------------------------------------------------
// Checking what would be sent
// ---------------------------------------------------------------------------

export function backTranslateSystem(home: LanguageConfig, partner: LanguageConfig): string {
  return `You are an independent checker. Translate a ${partner.name} chat message into ${home.name} so that the person about to send it can see exactly what it says.
- Translate what the text actually says, not what its writer probably meant. If it is odd, wrong, rude, unclear or ambiguous, the translation is odd, wrong, rude, unclear or ambiguous in the same way: the point is to catch mistakes before the message is sent.
- It is a chat message, usually a reply in a conversation: translate set phrases by what they do there (agreeing, accepting, declining, thanking, apologising), the way a ${home.name} speaker would say it in a reply. A short approving reaction reads as agreement ("Great!", "That works!"), not as a remark about something.
- Where the text leaves a person unstated, choose the reading the text most naturally implies, and do not add people it does not imply: with no sign of a group, the writer is "I" and "me".
- Keep every fact exactly: numbers, times, dates, prices, quantities, names and places, and the type of each sentence (question, request, statement, thanks, apology).
- Show the level of politeness through plain ${home.name} wording, as a ${home.name} speaker would show it (a very polite request reads like "Would it be possible to...", a blunt one reads blunt). Do not label the register or add notes.
- Translate idioms and set phrases by their meaning in ${home.name}.
- "english" holds only the translation.`;
}

export function backTranslatePrompt(partnerText: string): string {
  return `The message, between the <message> tags:\n<message>\n${partnerText}\n</message>`;
}

export function readingSystem(partner: LanguageConfig, reading: NonNullable<LanguageConfig['reading']>): string {
  return `Write the ${reading.name} reading of a ${partner.name} text, for someone who cannot read the script yet.
- ${reading.instruction}
- Read every word the way a native speaker would read it in this sentence: where a word has several possible readings, choose the one the context calls for.
- Write numbers, dates, times and prices as they are read aloud.
- Keep the sentence punctuation (. , ? !) in Latin form, and leave emoji out.
- "reading" holds only the reading.`;
}

export function readingPrompt(partnerText: string): string {
  return `The text, between the <text> tags:\n<text>\n${partnerText}\n</text>`;
}

export function explainSystem(home: LanguageConfig, partner: LanguageConfig): string {
  const reading = partner.reading;
  return `You explain a ${partner.name} chat message to a ${home.name} speaker who is learning the language. List the words and set phrases of the message in the order they appear, so the user can see how the message is built.
- Each item is one word, or one set phrase or fixed expression whose meaning is not the sum of its parts (keep such a phrase whole as one item).
- Give every grammatical particle and auxiliary its own item, right after the word it follows, so the list is consistent from message to message.
- Skip punctuation, emoji and spaces.
- "surface": the word or phrase exactly as it appears in the message.
${reading ? `- "reading": its ${reading.name} reading. ${reading.instruction}\n` : ''}- "meaning": what it means in this message, in a few ${home.name} words.
- "note": a short grammar or usage note only where it helps (a politeness level, a conjugated form, a nuance, slang); otherwise null.`;
}

export function explainPrompt(partnerText: string): string {
  return `The message, between the <message> tags:\n<message>\n${partnerText}\n</message>`;
}

// ---------------------------------------------------------------------------
// Speech (Standard engine)
// ---------------------------------------------------------------------------

function directionLine(home: LanguageConfig, partner: LanguageConfig, direction: Direction): string {
  if (direction === 'to-partner') {
    return `The user has said that this speaker is speaking ${home.name}: transcribe the ${home.name} and translate it into ${partner.name}.`;
  }
  if (direction === 'to-home') {
    return `The user has said that this speaker is speaking ${partner.name}: transcribe the ${partner.name} and translate it into ${home.name}.`;
  }
  return `The speaker is speaking either ${home.name} or ${partner.name}: decide which from the audio.`;
}

export function utteranceSystem(
  home: LanguageConfig,
  partner: LanguageConfig,
  direction: Direction,
  withReading: boolean,
): string {
  const reading = withReading ? partner.reading : null;
  return `You are an interpreter between ${home.name} and ${partner.name} for two people talking face to face. The audio is one utterance recorded by a phone microphone. ${directionLine(home, partner, direction)}

1. First decide whether the audio holds intelligible speech. Silence, background noise, music, breathing and coughs are not speech: then set "detectedLanguage" to "none" and leave every other field empty, because the app must show nothing. A single word or an interjection ("yes", "wow", "sorry") is speech.
2. "transcript": exactly what is said, word for word, in the language it is spoken in and in that language's normal writing system. Do not translate, summarise, correct or complete it, and do not add words that were not spoken.
3. "detectedLanguage": "${home.code}" for ${home.name}, "${partner.code}" for ${partner.name}, "other" for any other language.
4. "translation": speech in ${home.name} goes into ${partner.name}; speech in ${partner.name} goes into ${home.name}; any other language goes into ${home.name}. Translate the meaning naturally, as spoken, at the same level of politeness.
5. Numbers, prices, dates, times and the names of places and people must survive exactly in both the transcript and the translation (write numbers as digits): a wrong number is worse than an awkward sentence.${
    reading
      ? `
6. "reading": the ${reading.name} reading of whichever text is in ${partner.name} (the transcript when the speech is ${partner.name}, the translation when it is ${home.name}). ${reading.instruction} Empty when neither side is ${partner.name}.`
      : ''
  }`;
}

export const UTTERANCE_PROMPT = 'Transcribe and translate this utterance.';

export const TEST_KEY_PROMPT = 'Reply with the word OK.';
