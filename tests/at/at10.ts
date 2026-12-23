import { makeResult, type AtContext } from '../lib/at';
import { runPlaywrightProject } from '../lib/playwrightRun';
import type { AtFailure, AtResult } from '../lib/types';

/**
 * AT-10: the deployed site. HTTPS 200, manifest, service worker and icons reachable,
 * the deployed build is the commit that was just pushed, and a smoke subset of AT-7
 * (tests/e2e/at10/) passes against the live URL.
 */

const ID = 'AT-10';
const TITLE = 'Deployed site';
const DEPLOYED_URL = process.env.DEPLOYED_URL ?? 'https://jlee2000.github.io/interpreter/';

interface Probe {
  path: string;
  status: number;
  contentType: string;
  bytes: number;
  ok: boolean;
  note?: string;
}

async function probe(path: string, expectType: RegExp): Promise<Probe> {
  const url = new URL(path, DEPLOYED_URL).href;
  try {
    const response = await fetch(url, { cache: 'no-store', redirect: 'follow' });
    const body = new Uint8Array(await response.arrayBuffer());
    const contentType = response.headers.get('content-type') ?? '';
    const ok = response.status === 200 && response.url.startsWith('https://') && expectType.test(contentType) && body.length > 0;
    return { path, status: response.status, contentType, bytes: body.length, ok };
  } catch (error) {
    return { path, status: 0, contentType: '', bytes: 0, ok: false, note: String(error) };
  }
}

export async function run(ctx: AtContext): Promise<AtResult> {
  const startedAt = Date.now();
  const failures: AtFailure[] = [];

  const probes: Probe[] = [];
  probes.push(await probe('', /text\/html/));
  probes.push(await probe('manifest.webmanifest', /json|manifest/));
  probes.push(await probe('sw.js', /javascript/));

  // Icons: every icon the manifest names, plus the apple-touch-icon.
  let manifestIcons: string[] = [];
  try {
    const manifest = (await (await fetch(new URL('manifest.webmanifest', DEPLOYED_URL), { cache: 'no-store' })).json()) as {
      icons?: Array<{ src: string }>;
      display?: string;
    };
    manifestIcons = (manifest.icons ?? []).map((icon) => icon.src);
    if (manifest.display !== 'standalone') {
      failures.push({ input: 'manifest.webmanifest', expected: 'display: standalone', actual: String(manifest.display) });
    }
  } catch (error) {
    failures.push({ input: 'manifest.webmanifest', expected: 'valid JSON', actual: String(error) });
  }
  if (manifestIcons.length === 0) failures.push({ input: 'manifest.webmanifest', expected: 'at least one icon', actual: 'none' });
  for (const icon of manifestIcons) probes.push(await probe(icon, /image\//));
  probes.push(await probe('icons/apple-touch-icon.png', /image\/png/));

  for (const item of probes) {
    if (!item.ok) {
      failures.push({
        input: item.path || '(index)',
        expected: 'HTTPS 200 with the right content type',
        actual: `status ${item.status}, content-type ${item.contentType || 'none'}, ${item.bytes} bytes${item.note ? `, ${item.note}` : ''}`,
      });
    }
  }
  const probeEvidence = ctx.writeEvidence('probes.json', { url: DEPLOYED_URL, checkedAt: new Date().toISOString(), probes });

  const smoke = await runPlaywrightProject(ctx, {
    id: ID,
    title: TITLE,
    project: 'at10',
    minTests: 3,
    env: { PW_DEPLOYED_ONLY: '1', DEPLOYED_URL },
    timeoutMs: 20 * 60_000,
  });

  const allFailures = [...failures, ...smoke.failures];
  const reachable = probes.filter((item) => item.ok).length;
  return makeResult({
    id: ID,
    title: TITLE,
    startedAt,
    status: allFailures.length === 0 && smoke.status === 'PASS' ? 'PASS' : 'FAIL',
    summary: `${reachable} of ${probes.length} URLs answered HTTPS 200 (page, manifest, service worker, icons). Smoke: ${smoke.summary}`,
    metrics: { url: DEPLOYED_URL, urlsChecked: probes.length, urlsOk: reachable, ...smoke.metrics },
    failures: allFailures,
    evidence: [probeEvidence, ...smoke.evidence],
  });
}
