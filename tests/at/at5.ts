/**
 * AT-5: the Live engine's coordinator against the real Gemini Live API, in Node.
 *
 * Run 1 (about 10 minutes): one continuous two-way conversation, direction `auto`. Every
 * fixture in the manifest is streamed in real time in 100 ms frames, with 5 s of silence after
 * each, then utterances keep cycling until 10 minutes have passed. From that one run:
 * the right session answers and the other stays silent, translations are judged, dialogues
 * give rows in order and direction, silence gives nothing, latency to first translated
 * output, and the run ends connected.
 *
 * Run 2 (about a minute): three times, once both sessions are translating, their sockets are
 * killed abruptly; the time until both are back (setup complete) is measured, and a following
 * utterance must be translated. Bar: recovery within 5 s on every attempt (the strict reading
 * of "a forced socket close recovers within 5 seconds"); the median and the worst are reported.
 *
 * Both run outcomes are cached under tests/.cache/live/, keyed by the fixture bytes, the model
 * ID, every file in src/live/ and the streaming harness, so reruns cost nothing;
 * VERIFY_FRESH=1 forces new runs. Judge calls are cached by the harness as usual.
 * The key comes from ctx.apiKey() and goes only into the session URL.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import type { EngineError } from '../../src/contracts';
import { HOME_LANGUAGE } from '../../src/config/languages';
import type { SocketConstructor } from '../../src/live/session';
import { evaluate, lastAnswerPerSession, latencyStats, type PlayResult } from '../../scripts/live/evaluate';
import { runLive, silenceItem, type LiveRun, type RunLog, type StreamItem } from '../../scripts/live/harness';
import { END_TAIL_MS, firstPass, GAP_MS, MAIN_RUN_MS, RECONNECT_CYCLES, repeats, SCHEDULE_VERSION } from '../../scripts/live/schedule';
import { loadAudioManifest, makeResult, percentile, readFixture, wavSamples, type AtContext } from '../lib/at';
import { CACHE_ROOT, DiskCache, hashBytes, hashOf } from '../lib/cache';
import { ROOT } from '../lib/env';
import type { AtFailure, AtResult, AudioFixture, AudioManifest } from '../lib/types';
import { recordUsage } from '../lib/usage';

const ID = 'AT-5';
const TITLE = 'Live engine through the two-session coordinator';
const TRANSLATION_BAR = 85;
const RECOVERY_BAR_MS = 5000;

interface Outcome {
  key: string;
  ranAt: string;
  main: RunLog | null;
  reconnect: RunLog | null;
  reconnectSocket: string;
  /** Why a run is missing, when it is. */
  errors: string[];
}

interface CachedRun {
  ranAt: string;
  log: RunLog;
  socket: string;
}

/**
 * The code an AT-5 run executes: this file and every module it reaches through relative
 * imports that lives in scripts/live/ or src/ (so src/live/ and what it imports from outside
 * its directory: the contracts, the shared wording, the language config). The test harness
 * libraries in tests/lib/ (cache, judge, environment) do not change what is streamed.
 */
export function runCode(entry = resolve(ROOT, 'tests', 'at', 'at5.ts')): string[] {
  const keep = (file: string) =>
    file === entry || file.startsWith(resolve(ROOT, 'scripts', 'live') + sep) || file.startsWith(resolve(ROOT, 'src') + sep);
  const seen = new Set<string>();
  const visit = (file: string) => {
    if (seen.has(file) || !keep(file)) return;
    seen.add(file);
    const text = readFileSync(file, 'utf8');
    for (const match of text.matchAll(/(?:from|import)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g)) {
      const base = resolve(dirname(file), match[1]!);
      const target = [base, `${base}.ts`, `${base}.tsx`, resolve(base, 'index.ts')].find((candidate) => {
        try {
          return statSync(candidate).isFile();
        } catch {
          return false;
        }
      });
      if (target) visit(target);
    }
  };
  visit(entry);
  return [...seen].sort();
}

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = resolve(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

/**
 * The cache key: what was streamed, to which model, through which code: every file in
 * src/live/ plus everything the run reaches (`runCode`), so a changed scenario, measurement or
 * imported module never reuses an old run (audit L-08).
 */
function cacheKey(manifest: AudioManifest, model: string, apiVersion: string): string {
  const code = [...new Set([...filesUnder(resolve(ROOT, 'src', 'live')), ...runCode()])].sort();
  return hashOf({
    version: SCHEDULE_VERSION,
    model,
    apiVersion,
    manifest: hashBytes(readFileSync(resolve(ROOT, 'tests', 'fixtures', 'audio', 'manifest.json'))),
    fixtures: manifest.fixtures.map((f) => [f.id, hashBytes(readFixture(`audio/${f.file}`))]),
    code: code.map((file) => [relative(ROOT, file), hashBytes(readFileSync(file))]),
  }).slice(0, 24);
}

const sampleCache = new Map<string, Int16Array>();
function item(fixture: AudioFixture): StreamItem {
  let samples = sampleCache.get(fixture.id);
  if (!samples) {
    samples = wavSamples(readFixture(`audio/${fixture.file}`));
    sampleCache.set(fixture.id, samples);
  }
  return { id: fixture.id, samples };
}

async function mainScenario(run: LiveRun, manifest: AudioManifest, log: (line: string) => void): Promise<void> {
  await run.play(silenceItem(1000));
  const pass = firstPass(manifest);
  const cycle = repeats(manifest);
  let n = 0;
  for (const fixture of pass) {
    void run.play(item(fixture));
    await run.play(silenceItem(GAP_MS));
    if (++n % 5 === 0) log(`${n}/${pass.length} fixtures played, ${(run.now() / 60000).toFixed(1)} min`);
    if (run.log.fatal) return;
  }
  log(`first pass done at ${(run.now() / 60000).toFixed(1)} min; cycling utterances until ${MAIN_RUN_MS / 60000} min`);
  for (let i = 0; run.now() < MAIN_RUN_MS; i++) {
    const fixture = cycle[i % cycle.length]!;
    void run.play(item(fixture));
    await run.play(silenceItem(GAP_MS));
    if (run.log.fatal) return;
  }
  await run.waitFor(() => false, END_TAIL_MS);
}

async function reconnectScenario(run: LiveRun, manifest: AudioManifest, log: (line: string) => void): Promise<void> {
  const fixture = (id: string) => {
    const found = manifest.fixtures.find((f) => f.id === id);
    if (!found) throw new Error(`AT-5 reconnect fixture ${id} is not in the manifest`);
    return found;
  };
  await run.play(silenceItem(1000));
  for (const [index, cycle] of RECONNECT_CYCLES.entries()) {
    const since = run.now();
    const [a, b] = cycle.busy.map(fixture) as [AudioFixture, AudioFixture];
    void run.play(item(a));
    void run.play(silenceItem(1000));
    const busyDone = run.play(item(b));
    const translating = (target: string) => run.rows().some((r) => r.targetLanguage === target && r.at >= since && r.translation !== '');
    const bothTranslating = await run.waitFor(() => run.coordinator.targets.every(translating), 30_000);
    const killT = run.now();
    run.mark('kill', { cycle: index });
    run.coordinator.killSocketsForTest();
    const readyAfterKill = (target: string) => run.log.traces.find((t) => t.what === 'ready' && t.target === target && t.t > killT);
    const recovered = await run.waitFor(
      () => run.coordinator.targets.every((target) => readyAfterKill(target)) && run.coordinator.state === 'listening',
      30_000,
    );
    const perSession = Object.fromEntries(run.coordinator.targets.map((target) => [target, (readyAfterKill(target)?.t ?? NaN) - killT]));
    const recoverMs = recovered ? Math.max(...Object.values(perSession)) : null;
    log(`cycle ${index + 1}: killed at ${(killT / 1000).toFixed(1)} s, both back after ${recoverMs ?? 'never'} ms`);
    await busyDone;
    await run.play(silenceItem(2000));
    const follow = fixture(cycle.followUp);
    const followPlay = run.play(item(follow));
    await run.waitFor(() => false, 50);
    const followStart = (run.log.plays.find((p) => p.id === follow.id && p.startT >= killT)?.startT ?? run.now()) + (follow.segments[0]?.startSec ?? 0) * 1000;
    const other = follow.language === HOME_LANGUAGE.code ? manifest.fixtures.find((f) => f.language !== follow.language && f.language !== 'mixed' && f.language !== 'none')?.language : HOME_LANGUAGE.code;
    const translatedRow = () =>
      run.rows().find((r) => r.sourceLanguage === follow.language && r.targetLanguage === other && r.at >= followStart && r.firstTranslationT !== null);
    await followPlay;
    const translated = await run.waitFor(() => Boolean(translatedRow()), 20_000);
    const row = translatedRow();
    run.log.measurements.push({
      cycle: index + 1,
      bothTranslatingBeforeKill: bothTranslating,
      killT,
      recoverMs,
      recoverMsByTarget: JSON.stringify(perSession),
      followUp: follow.id,
      followUpTranslated: translated,
      followUpFirstTranslationMs: row?.firstTranslationT != null ? Math.round(row.firstTranslationT - followStart) : null,
      followUpTranslation: row?.translation ?? '',
    });
    await run.play(silenceItem(3000));
  }
}

function notRun(startedAt: number, reason: string): AtResult {
  return makeResult({ id: ID, title: TITLE, startedAt, status: 'NOT RUN', summary: reason, notRunReason: reason });
}

const describeError = (error: EngineError | null) => (error ? `${error.kind}${error.geminiError ? `/${error.geminiError}` : ''}: ${error.detail ?? error.message}` : '');

export async function run(ctx: AtContext): Promise<AtResult> {
  const startedAt = Date.now();
  const manifest = loadAudioManifest();
  const models = ctx.models();
  const key = cacheKey(manifest, models.liveTranslate, models.apiVersion);
  // Each run is cached on its own, so a failure in one never wastes the other.
  const cache = new DiskCache<CachedRun>('live');
  const errors: string[] = [];
  const common = () => ({
    apiKey: ctx.apiKey(),
    model: models.liveTranslate,
    apiVersion: models.apiVersion,
    home: HOME_LANGUAGE.code,
    partner: manifest.fixtures.find((f) => f.language !== HOME_LANGUAGE.code && f.kind === 'utterance')?.language ?? '',
    log: (line: string) => ctx.log(line),
  });

  // ---------- run 2 first: it is short and finds an unavailable model quickly ----------
  let reconnect = cache.get(`${key}-reconnect`);
  if (reconnect) {
    ctx.log(`using the cached forced-close run from ${reconnect.ranAt}`);
  } else {
    // `ws` can drop a TCP connection abruptly; without it the session's standard-API kill()
    // reports the same 1006 locally.
    let socket = 'standard WebSocket (simulated drop)';
    let Impl = globalThis.WebSocket as unknown as SocketConstructor;
    try {
      const ws = (await import('ws')) as unknown as { default?: SocketConstructor; WebSocket?: SocketConstructor };
      const found = ws.default ?? ws.WebSocket;
      if (found) {
        Impl = found;
        socket = 'ws (terminate: TCP connection destroyed)';
      }
    } catch {
      // keep the standard socket
    }
    ctx.log(`streaming the forced-close run with ${socket} (model ${models.liveTranslate})`);
    try {
      const log = await runLive(
        { ...common(), WebSocketImpl: Impl, recordTo: resolve(CACHE_ROOT, 'live', `${key}-reconnect.jsonl`) },
        (r) => reconnectScenario(r, manifest, ctx.log),
      );
      recordUsage({ kind: 'live', at: new Date().toISOString(), model: models.liveTranslate, sessions: 2, seconds: Math.round(log.seconds), source: ID });
      if (log.plays.length === 0) {
        return notRun(startedAt, `The Live sessions could not be opened: ${describeError(log.fatal) || 'unknown error'}`);
      }
      reconnect = { ranAt: new Date().toISOString(), log, socket };
      cache.set(`${key}-reconnect`, reconnect);
    } catch (error) {
      errors.push(`forced-close run threw: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  // ---------- run 1: ten minutes ----------
  let main = cache.get(`${key}-main`);
  if (main) {
    ctx.log(`using the cached 10-minute run from ${main.ranAt}`);
  } else if (process.env.AT5_SKIP_MAIN === '1') {
    errors.push('the 10-minute run was skipped (AT5_SKIP_MAIN=1)');
  } else {
    ctx.log(`streaming the 10-minute run (model ${models.liveTranslate})`);
    try {
      const log = await runLive(
        { ...common(), WebSocketImpl: globalThis.WebSocket as unknown as SocketConstructor, recordTo: resolve(CACHE_ROOT, 'live', `${key}-main.jsonl`) },
        (r) => mainScenario(r, manifest, ctx.log),
      );
      recordUsage({ kind: 'live', at: new Date().toISOString(), model: models.liveTranslate, sessions: 2, seconds: Math.round(log.seconds), source: ID });
      if (log.plays.length === 0) {
        return notRun(startedAt, `The Live sessions could not be opened: ${describeError(log.fatal) || 'unknown error'}`);
      }
      main = { ranAt: new Date().toISOString(), log, socket: 'standard WebSocket (Node 22 built-in)' };
      cache.set(`${key}-main`, main);
    } catch (error) {
      errors.push(`10-minute run threw: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const outcome: Outcome = {
    key,
    ranAt: main?.ranAt ?? reconnect?.ranAt ?? new Date().toISOString(),
    main: main?.log ?? null,
    reconnect: reconnect?.log ?? null,
    reconnectSocket: reconnect?.socket ?? '',
    errors,
  };
  return judgeOutcome(ctx, startedAt, manifest, outcome);
}

const EMPTY_LOG: RunLog = {
  t0Epoch: 0,
  model: '',
  connectMs: null,
  plays: [],
  rows: [],
  audio: [],
  states: [],
  traces: [],
  notices: [],
  fatal: null,
  endState: 'not run',
  seconds: 0,
  measurements: [],
};

async function judgeOutcome(ctx: AtContext, startedAt: number, manifest: AudioManifest, outcome: Outcome): Promise<AtResult> {
  const main = outcome.main ?? EMPTY_LOG;
  const failures: AtFailure[] = outcome.errors.map((error) => ({ input: 'AT-5 run', expected: 'completes', actual: error }));
  const { plays, attributions } = evaluate(main, manifest);

  // ---------- translations ----------
  const verdicts: Array<{ play: number; fixture: string; segment: number; pass: boolean; reason: string; candidate: string }> = [];
  for (const play of plays) {
    for (const segment of play.segments) {
      const { instance } = segment;
      let pass = false;
      let reason = 'no translation';
      if (segment.answered) {
        const verdict = await ctx.judge('translation', {
          sourceLanguage: instance.language,
          targetLanguage: instance.other,
          source: instance.text,
          reference: instance.reference,
          candidate: segment.candidate,
          speech: true,
        });
        pass = verdict.pass;
        reason = verdict.reason;
      }
      verdicts.push({ play: play.play.index, fixture: instance.fixture.id, segment: instance.segmentIndex, pass, reason, candidate: segment.candidate });
      if (!pass) {
        failures.push({
          input: `${instance.fixture.id}#${instance.segmentIndex} (play ${play.play.index})`,
          expected: instance.reference,
          actual: segment.candidate || '(no translation)',
          reason: `translation: ${reason}`,
        });
      }
    }
  }
  const judged = verdicts.length;
  const passed = verdicts.filter((v) => v.pass).length;
  const translationPct = judged === 0 ? 0 : Math.round((passed / judged) * 1000) / 10;

  // ---------- right session, dialogues, silence ----------
  const single = plays.filter((p) => p.correctSession !== undefined);
  const wrongSession = single.filter((p) => !p.correctSession);
  for (const p of wrongSession) {
    const s = p.segments[0];
    failures.push({
      input: `${p.fixture.id} (play ${p.play.index})`,
      expected: `a ${p.fixture.language} row from the session targeting the other language, nothing from the other session`,
      actual: `answered ${s?.answered ? 'yes' : 'no'}; wrong-direction rows ${s?.wrongRows.length ?? 0}; wrong-session speech audio ${s?.wrongAudioMs ?? 0} ms`,
      reason: 'session',
    });
  }
  const dialogues = plays.filter((p) => p.dialogue);
  for (const p of dialogues.filter((d) => !d.dialogue?.ok)) {
    failures.push({
      input: `${p.fixture.id} (play ${p.play.index})`,
      expected: p.dialogue!.expected.join(', '),
      actual: `${p.dialogue!.actual.join(', ')}${p.dialogue!.orderOk ? '' : ' (rows out of order)'}`,
      reason: 'dialogue order and direction',
    });
  }
  const silences = plays.filter((p) => p.silence);
  for (const p of silences.filter((s) => !s.silence?.ok)) {
    failures.push({
      input: `${p.fixture.id} (play ${p.play.index})`,
      expected: 'no rows and no speech audio',
      actual: `${p.silence!.rows.length} rows, ${p.silence!.audioMs} ms of speech audio`,
      reason: 'silence',
    });
  }

  // ---------- latency: unanswered plays count as no output (audit L-06) ----------
  const latencies = plays
    .filter((p) => p.fixture.kind !== 'silence')
    .map((p) => ({ fixture: p.fixture.id, play: p.play.index, ms: p.firstOutputMs }));
  const latency = latencyStats(plays);

  // ---------- ten minutes, connected: every session answered its last fixture (audit L-05) ----------
  const streamedMs = Math.max(0, ...main.plays.map((p) => p.endT));
  const lastPerSession = lastAnswerPerSession(plays);
  const everySessionAnswered = lastPerSession.length > 0 && lastPerSession.every((l) => l.answered);
  const drops = main.traces.filter((t) => t.what === 'closed' && t.attempt === undefined);
  const tenMinutesOk = !main.fatal && streamedMs >= MAIN_RUN_MS && main.endState === 'listening' && everySessionAnswered;
  if (!tenMinutesOk) {
    failures.push({
      input: '10-minute run',
      expected: `at least ${MAIN_RUN_MS / 60000} min streamed, both sessions open at the end, and each session answered the last fixture played in its direction`,
      actual: `${(streamedMs / 60000).toFixed(2)} min, end state ${main.endState}; ${lastPerSession.map((l) => `${l.target}-target session ${l.answered ? 'answered' : 'did NOT answer'} ${l.fixture} (play ${l.play})`).join(', ') || 'no fixture'}${main.fatal ? `, fatal ${describeError(main.fatal)}` : ''}`,
      reason: 'connection',
    });
  }

  // ---------- forced close ----------
  const cycles = outcome.reconnect?.measurements ?? [];
  const recoveries = cycles.map((c) => (typeof c.recoverMs === 'number' ? c.recoverMs : null));
  const recoveryValues = recoveries.filter((ms): ms is number => ms !== null);
  const recoveryMedian = percentile(recoveryValues, 50);
  const recoveryWorst = recoveryValues.length ? Math.max(...recoveryValues) : NaN;
  const everyRecovered = cycles.length === RECONNECT_CYCLES.length && cycles.every((c) => typeof c.recoverMs === 'number' && c.recoverMs <= RECOVERY_BAR_MS && c.followUpTranslated === true);
  for (const c of cycles) {
    if (typeof c.recoverMs === 'number' && c.recoverMs <= RECOVERY_BAR_MS && c.followUpTranslated === true) continue;
    failures.push({
      input: `forced close, cycle ${c.cycle}`,
      expected: `both sessions back within ${RECOVERY_BAR_MS} ms and the next utterance translated`,
      actual: `recovered after ${c.recoverMs ?? 'never'} ms (${c.recoverMsByTarget}); follow-up translated ${c.followUpTranslated}`,
      reason: 'reconnect',
    });
  }
  if (cycles.length < RECONNECT_CYCLES.length) {
    failures.push({
      input: 'forced close',
      expected: `${RECONNECT_CYCLES.length} cycles`,
      actual: `${cycles.length} cycles${outcome.reconnect?.fatal ? `, fatal ${describeError(outcome.reconnect.fatal)}` : ''}`,
      reason: 'reconnect',
    });
  }

  // ---------- evidence ----------
  const rowView = (r: { id: string; at: number; sourceLanguage: string; targetLanguage: string; original: string; translation: string }) => ({
    id: r.id,
    atS: Math.round(r.at / 100) / 10,
    direction: `${r.sourceLanguage}->${r.targetLanguage}`,
    original: r.original,
    translation: r.translation,
  });
  const playView = (p: PlayResult) => ({
    play: p.play.index,
    fixture: p.fixture.id,
    kind: p.fixture.kind,
    startS: Math.round(p.play.startT / 100) / 10,
    firstOutputMs: p.firstOutputMs,
    ...(p.correctSession !== undefined ? { correctSession: p.correctSession } : {}),
    ...(p.dialogue ? { dialogue: p.dialogue } : {}),
    ...(p.silence ? { silence: { ok: p.silence.ok, rows: p.silence.rows.map(rowView), audioMs: p.silence.audioMs, earlierTailMs: p.silence.earlierTailMs } } : {}),
    segments: p.segments.map((s) => ({
      segment: s.instance.segmentIndex,
      language: s.instance.language,
      text: s.instance.text,
      rows: s.correctRows.map(rowView),
      wrongRows: s.wrongRows.map(rowView),
      wrongAudioMs: s.wrongAudioMs,
      firstOutputMs: s.firstOutputMs,
      verdict: verdicts.find((v) => v.play === p.play.index && v.segment === s.instance.segmentIndex) ?? null,
    })),
  });
  const unattributed = attributions.filter((a) => !a.instance).map((a) => rowView(a.row));
  const audioByRow = new Map<string, { target: string; ms: number; firstS: number }>();
  for (const a of main.audio) {
    const entry = audioByRow.get(a.rowId) ?? { target: a.target, ms: 0, firstS: Math.round(a.t / 100) / 10 };
    entry.ms += a.ms;
    audioByRow.set(a.rowId, entry);
  }
  const evidence = [
    ctx.writeEvidence('fixtures.json', plays.map(playView)),
    ctx.writeEvidence('latency.json', { ...latency, noOutputCountsAsInfinite: true, perFixture: latencies }),
    ctx.writeEvidence('reconnect.json', {
      socket: outcome.reconnectSocket,
      bar: `${RECOVERY_BAR_MS} ms, applied to every attempt`,
      cycles,
      medianMs: recoveryMedian,
      worstMs: recoveryWorst,
      traces: outcome.reconnect?.traces ?? [],
    }),
    ctx.writeEvidence('events.json', {
      cacheKey: outcome.key,
      ranAt: outcome.ranAt,
      model: main.model,
      connectMs: main.connectMs,
      streamedMinutes: Math.round(streamedMs / 600) / 100,
      endState: main.endState,
      fatal: main.fatal,
      states: main.states,
      traces: main.traces,
      notices: main.notices,
      rows: main.rows.map((r) => ({ ...rowView(r), final: r.final, audio: audioByRow.get(r.id) ?? null })),
      unattributedRows: unattributed,
      recordings: [`tests/.cache/live/${outcome.key}-main.jsonl`, `tests/.cache/live/${outcome.key}-reconnect.jsonl`],
    }),
  ];

  const sessionOk = wrongSession.length === 0;
  const dialoguesOk = dialogues.every((d) => d.dialogue?.ok);
  const silenceOk = silences.every((s) => s.silence?.ok);
  const translationOk = translationPct >= TRANSLATION_BAR;
  const ok = outcome.main !== null && sessionOk && dialoguesOk && silenceOk && translationOk && tenMinutesOk && everyRecovered;
  const fmt = (ms: number) => (Number.isFinite(ms) ? `${(ms / 1000).toFixed(2)} s` : 'n/a');
  const fmtOut = (ms: number | null) => (ms === null ? 'no output' : fmt(ms));
  const summary = [
    `right session ${single.length - wrongSession.length}/${single.length}`,
    `translations ${passed}/${judged} (${translationPct}%, bar ${TRANSLATION_BAR}%)`,
    `dialogues ${dialogues.filter((d) => d.dialogue?.ok).length}/${dialogues.length}`,
    `silence ${silences.filter((s) => s.silence?.ok).length}/${silences.length}`,
    `first output median ${fmtOut(latency.medianMs)}, p90 ${fmtOut(latency.p90Ms)} over all ${latency.plays} plays (${latency.unanswered} unanswered; answered only: median ${fmtOut(latency.answeredMedianMs)}, p90 ${fmtOut(latency.answeredP90Ms)})`,
    `${(streamedMs / 60000).toFixed(1)} min run ${tenMinutesOk ? 'ended connected' : 'did NOT end connected'}`,
    `forced close recovered in ${recoveries.map((ms) => (ms === null ? 'never' : fmt(ms))).join(', ')} (median ${fmt(recoveryMedian)}, worst ${fmt(recoveryWorst)}, bar 5 s each)`,
  ].join('; ');

  return makeResult({
    id: ID,
    title: TITLE,
    startedAt,
    status: ok ? 'PASS' : 'FAIL',
    summary,
    metrics: {
      rightSession: single.length - wrongSession.length,
      singleFixturePlays: single.length,
      translationsPassed: passed,
      translationsJudged: judged,
      translationPct,
      dialoguesOk: dialogues.filter((d) => d.dialogue?.ok).length,
      dialogues: dialogues.length,
      silenceOk: silences.filter((s) => s.silence?.ok).length,
      silences: silences.length,
      firstOutputMedianMs: latency.medianMs ?? 'no output',
      firstOutputP90Ms: latency.p90Ms ?? 'no output',
      unansweredPlays: latency.unanswered,
      spokenPlays: latency.plays,
      firstOutputMedianAnsweredMs: latency.answeredMedianMs ?? 'no output',
      firstOutputP90AnsweredMs: latency.answeredP90Ms ?? 'no output',
      streamedMinutes: Math.round(streamedMs / 600) / 100,
      endedConnected: tenMinutesOk,
      endStateListening: main.endState === 'listening',
      lastAnswerPerSession: lastPerSession.map((l) => `${l.target}:${l.fixture}#${l.play}:${l.answered ? 'answered' : 'unanswered'}`).join(', '),
      unexpectedDrops: drops.length,
      recoveryMedianMs: recoveryMedian,
      recoveryWorstMs: recoveryWorst,
      recoveries: recoveries.map((ms) => ms ?? -1).join(','),
      cached: outcome.ranAt < new Date(startedAt).toISOString(),
      reconnectSocket: outcome.reconnectSocket,
    },
    failures,
    evidence,
  });
}
