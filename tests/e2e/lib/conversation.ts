import { expect, type Page } from '@playwright/test';
import type { EngineKind, LanguageCode } from '../../../src/contracts';
import { TID } from '../../../src/core/testids';
import { STATUS_TEXT } from '../../../src/features/conversation/rows';
import { bestSimilarity } from '../../lib/at';
import type { BuiltAudio, PlacedSegment } from './audio';
import { lastOpenedCapture, pageNow, probeState, type CaptureEntry } from './page-probes';
import { log } from './secrets';

/** What one conversation row shows, read through its test IDs. */
export interface RowView {
  source: string;
  target: string;
  final: boolean;
  original: string;
  translation: string;
}

export async function readRows(page: Page): Promise<RowView[]> {
  const rows = page.getByTestId(TID.convRow);
  const count = await rows.count();
  const out: RowView[] = [];
  for (let index = 0; index < count; index += 1) {
    const row = rows.nth(index);
    const options = { timeout: 5_000 };
    const [source, target, final, original, translation] = await Promise.all([
      row.getAttribute('data-source', options),
      row.getAttribute('data-target', options),
      row.getAttribute('data-final', options),
      row.getByTestId(TID.convRowOriginal).textContent(options),
      row.getByTestId(TID.convRowTranslation).textContent(options),
    ]);
    out.push({
      source: source ?? '',
      target: target ?? '',
      final: final === 'true',
      original: (original ?? '').trim(),
      translation: (translation ?? '').trim(),
    });
  }
  return out;
}

/** Every row in one direction, joined: an engine may split one utterance over several rows. */
export interface DirectionText {
  rows: number;
  final: boolean;
  original: string;
  translation: string;
}

export function inDirection(rows: RowView[], source: LanguageCode, target: LanguageCode): DirectionText {
  const matching = rows.filter((row) => row.source === source && row.target === target);
  return {
    rows: matching.length,
    final: matching.length > 0 && matching.every((row) => row.final),
    original: matching.map((row) => row.original).join(' ').trim(),
    translation: matching.map((row) => row.translation).join(' ').trim(),
  };
}

export function describeRows(rows: RowView[]): string {
  if (rows.length === 0) return 'no rows';
  return rows
    .map((row, index) => `#${index + 1} ${row.source}->${row.target} final=${row.final} "${row.original}" => "${row.translation}"`)
    .join('\n');
}

/** Status, error and notice as shown, for failure messages. Nothing here can hold the key. */
export async function describeConversation(page: Page): Promise<string> {
  const parts: string[] = [];
  parts.push(`status "${(await page.getByTestId(TID.convStatus).textContent()) ?? ''}"`);
  const badge = page.getByTestId(TID.convEngineBadge);
  parts.push(`engine badge ${(await badge.getAttribute('data-engine')) ?? '?'}`);
  for (const [name, id] of [
    ['error', TID.convError],
    ['notice', TID.convNotice],
    ['fallback banner', TID.convFallbackBanner],
  ] as const) {
    const element = page.getByTestId(id);
    if ((await element.count()) > 0) {
      const kind = await element.first().getAttribute('data-kind');
      parts.push(`${name}${kind ? ` (data-kind=${kind})` : ''}: "${((await element.first().textContent()) ?? '').trim()}"`);
    }
  }
  return parts.join('; ');
}

export interface WaitForDirection {
  source: LanguageCode;
  target: LanguageCode;
  /** The fixture segment the original should resemble. */
  segment: PlacedSegment;
  minSimilarity: number;
  /** Wait until every row in this direction has `data-final="true"`. */
  final: boolean;
  timeoutMs: number;
}

export interface DirectionResult extends DirectionText {
  similarity: number;
  /** Milliseconds from the start of the wait. */
  waitedMs: number;
}

/** Poll the rows until one direction holds a translation of the expected speech. */
export async function waitForDirection(page: Page, wanted: WaitForDirection): Promise<DirectionResult> {
  const started = Date.now();
  let last: RowView[] = [];
  const expected = wanted.segment.segment;
  while (Date.now() - started < wanted.timeoutMs) {
    last = await readRows(page);
    const text = inDirection(last, wanted.source, wanted.target);
    const similarity = text.rows > 0 ? bestSimilarity(text.original, expected.text, expected.acceptedTranscripts) : 0;
    if (text.rows > 0 && text.translation !== '' && similarity >= wanted.minSimilarity && (!wanted.final || text.final)) {
      return { ...text, similarity, waitedMs: Date.now() - started };
    }
    await page.waitForTimeout(500);
  }
  const best = inDirection(last, wanted.source, wanted.target);
  const similarity = best.rows > 0 ? bestSimilarity(best.original, expected.text, expected.acceptedTranscripts) : 0;
  throw new Error(
    [
      `No ${wanted.final ? 'final ' : ''}${wanted.source}->${wanted.target} row resembling "${expected.text}" ` +
        `(similarity >= ${wanted.minSimilarity}) within ${Math.round(wanted.timeoutMs / 1000)} s.`,
      `Best so far: ${best.rows} row(s), similarity ${similarity.toFixed(2)}.`,
      `Screen: ${await describeConversation(page)}`,
      `Rows:\n${describeRows(last)}`,
    ].join('\n'),
  );
}

// ---------------------------------------------------------------- controls

export const startButton = (page: Page) => page.getByTestId(TID.convStart);
export const statusText = (page: Page) => page.getByTestId(TID.convStatus);

export async function expectEngineBadge(page: Page, engine: EngineKind): Promise<void> {
  const badge = page.getByTestId(TID.convEngineBadge);
  await expect(badge, 'engine badge data-engine').toHaveAttribute('data-engine', engine);
  await expect(badge, 'engine badge text').toContainText(engine === 'live' ? 'Live' : 'Standard');
}

/** Tap Start and return the page time of the tap. */
export async function tapStart(page: Page): Promise<number> {
  const button = startButton(page);
  await expect(button, 'Start is idle before the tap').toHaveAttribute('aria-pressed', 'false');
  const at = await pageNow(page);
  await button.click();
  await expect(button, 'Start shows running after the tap').toHaveAttribute('aria-pressed', 'true');
  return at;
}

/** Tap Stop and check the control is back to idle. */
export async function tapStopAndExpectIdle(page: Page): Promise<void> {
  const button = startButton(page);
  await expect(button, 'the control is running before Stop').toHaveAttribute('aria-pressed', 'true');
  await button.click();
  await expect(button, 'Stop returns the control to idle').toHaveAttribute('aria-pressed', 'false');
  await expect(statusText(page), 'status after Stop').toHaveText(STATUS_TEXT.idle);
}

export async function expectListening(page: Page, timeoutMs: number): Promise<void> {
  try {
    await expect(statusText(page)).toHaveText(STATUS_TEXT.listening, { timeout: timeoutMs });
  } catch (error) {
    throw new Error(
      `The engine did not reach "${STATUS_TEXT.listening}" within ${Math.round(timeoutMs / 1000)} s. ` +
        `Screen: ${await describeConversation(page)}`,
      { cause: error },
    );
  }
}

// ---------------------------------------------------------------- timelines

interface StatusMark {
  text: string;
  at: number;
}
interface RowMark {
  index: number;
  source: string;
  target: string;
  firstAt: number;
  finalAt: number | null;
}
interface Timeline {
  status: StatusMark[];
  rows: RowMark[];
}

/**
 * Record, with page timestamps, every status text change and when each row appeared and became
 * final. Observers are attached to the elements found through their test IDs.
 */
export async function watchConversation(page: Page): Promise<void> {
  await page.getByTestId(TID.convStatus).evaluate((element) => {
    const w = window as unknown as { __e2eTimeline?: Timeline };
    const timeline: Timeline = w.__e2eTimeline ?? { status: [], rows: [] };
    w.__e2eTimeline = timeline;
    const note = () => {
      const text = (element.textContent ?? '').trim();
      if (timeline.status.at(-1)?.text !== text) timeline.status.push({ text, at: performance.now() });
    };
    note();
    new MutationObserver(note).observe(element, { childList: true, characterData: true, subtree: true });
  });
  await page.getByTestId(TID.convRows).evaluate((list, rowId) => {
    const w = window as unknown as { __e2eTimeline?: Timeline };
    const timeline = w.__e2eTimeline as Timeline;
    const note = () => {
      const rows = Array.from(list.getElementsByTagName('*')).filter((node) => node.getAttribute('data-testid') === rowId);
      rows.forEach((row, index) => {
        let mark = timeline.rows[index];
        if (!mark) {
          mark = {
            index,
            source: row.getAttribute('data-source') ?? '',
            target: row.getAttribute('data-target') ?? '',
            firstAt: performance.now(),
            finalAt: null,
          };
          timeline.rows[index] = mark;
        }
        if (mark.finalAt === null && row.getAttribute('data-final') === 'true') mark.finalAt = performance.now();
      });
    };
    note();
    new MutationObserver(note).observe(list, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-final'] });
  }, TID.convRow);
}

export interface TimelineReport {
  capture: CaptureEntry | null;
  /** Seconds from capture opening (the file starting) to the first "Listening". */
  listeningAfterCaptureSec: number | null;
  /** Seconds from the tap to the first "Listening". */
  listeningAfterTapSec: number | null;
  lines: string[];
}

const sec = (ms: number) => (ms / 1000).toFixed(1);

/** Turn the recorded marks into seconds relative to the start of the microphone file. */
export async function timelineReport(page: Page, tapAt: number, audio: BuiltAudio): Promise<TimelineReport> {
  const timeline = await page.evaluate(
    () => (window as unknown as { __e2eTimeline?: Timeline }).__e2eTimeline ?? { status: [], rows: [] },
  );
  const { captures } = await probeState(page);
  const capture = captures.find((entry) => entry.openedAt !== null && entry.openedAt >= tapAt - 50) ?? null;
  const zero = capture?.openedAt ?? tapAt;
  const listening = timeline.status.find((mark) => mark.text === STATUS_TEXT.listening && mark.at >= tapAt);
  const lines = [
    `audio ${audio.name}: ${audio.durationSec.toFixed(1)} s; ` +
      audio.segments.map((s) => `${s.fixtureId} ${s.startSec.toFixed(1)}-${s.endSec.toFixed(1)} s`).join(', '),
    capture
      ? `capture opened ${sec((capture.openedAt ?? 0) - tapAt)} s after the tap (${captures.length} getUserMedia call(s))`
      : 'no capture opened after the tap',
    `status: ${timeline.status
      .filter((mark) => mark.at >= tapAt)
      .map((mark) => `${mark.text}@${sec(mark.at - zero)}`)
      .join(' ')}`,
    `rows: ${
      timeline.rows
        .map((row) => `${row.source}->${row.target} seen@${sec(row.firstAt - zero)} final@${row.finalAt === null ? '-' : sec(row.finalAt - zero)}`)
        .join(', ') || 'none'
    }`,
  ];
  return {
    capture,
    listeningAfterCaptureSec: listening && capture?.openedAt != null ? (listening.at - capture.openedAt) / 1000 : null,
    listeningAfterTapSec: listening ? (listening.at - tapAt) / 1000 : null,
    lines,
  };
}

export async function logTimeline(page: Page, label: string, tapAt: number, audio: BuiltAudio): Promise<TimelineReport> {
  const report = await timelineReport(page, tapAt, audio);
  log(`${label}: times in seconds from the start of the microphone file`);
  for (const line of report.lines) log(`${label}:   ${line}`);
  return report;
}

/**
 * The engine must be listening before the first utterance in the file starts, or the test
 * proves nothing about the engine. Fails with the numbers needed to fix the lead silence.
 */
export function expectReadyBeforeSpeech(report: TimelineReport, audio: BuiltAudio, label: string): void {
  const first = audio.segments[0];
  if (!first || report.listeningAfterCaptureSec === null) return;
  expect(
    report.listeningAfterCaptureSec,
    `${label}: the engine started listening ${report.listeningAfterCaptureSec.toFixed(1)} s after capture opened, ` +
      `but the first speech in ${audio.name} starts at ${first.startSec.toFixed(1)} s: lengthen the lead silence`,
  ).toBeLessThan(first.startSec);
}

/** Milliseconds until the microphone file reaches `positionSec` (relative to the last capture), at least `floorMs`. */
export async function msUntilFilePosition(page: Page, positionSec: number, floorMs = 5_000): Promise<number> {
  const capture = await lastOpenedCapture(page);
  if (!capture?.openedAt) throw new Error('No microphone capture has opened: the engine never asked for the microphone');
  return Math.max(floorMs, capture.openedAt + positionSec * 1000 - (await pageNow(page)));
}

/** Wait until the microphone file has played up to `positionSec` (relative to the last capture). */
export async function waitForFilePosition(page: Page, positionSec: number): Promise<void> {
  const remaining = await msUntilFilePosition(page, positionSec, 0);
  if (remaining > 0) await page.waitForTimeout(remaining);
}

/**
 * What the silent speech fake was asked to say for this translation: the locales of every
 * request whose text is (part of) it. Empty when nothing matching was spoken.
 */
export async function spokenLocales(page: Page, translation: string): Promise<string[]> {
  const { speech } = await probeState(page);
  const wanted = translation.trim();
  return speech
    .filter((entry) => {
      const said = entry.text.trim();
      return said !== '' && (wanted.includes(said) || bestSimilarity(said, wanted) >= 0.8);
    })
    .map((entry) => entry.lang || entry.voiceLang || '');
}
