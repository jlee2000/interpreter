import { expect, type Browser, type BrowserContext, type Page, type PlaywrightWorkerArgs, type TestInfo } from '@playwright/test';
import type { Settings } from '../../../src/contracts';
import { DEFAULT_SETTINGS } from '../../../src/config/languages';
import type { Tab } from '../../../src/core/navigation';
import { TID } from '../../../src/core/testids';
import { API_KEY_STORAGE_KEY, SETTINGS_STORAGE_KEY } from '../../../src/features/settings/stores';
import { silentMicAudio, type BuiltAudio } from './audio';
import { installMic, micArgs, micMode, type MicMode } from './mic';
import { DEFAULT_PROBE_OPTIONS, installPageProbes, type ProbeOptions } from './page-probes';
import { requireApiKey } from './secrets';

/**
 * One Chromium launch per test. Launch arguments can carry the fake microphone's file, and they
 * are fixed per launch, so every test launches its own browser instead of using the `page` fixture.
 *
 * Every launch:
 * - feeds the fake microphone from a WAV file (a silent one by default), in the mode chosen in
 *   mic.ts, and uses Chromium's fake capture devices, so the real microphone is never opened;
 * - grants the microphone without a prompt;
 * - mutes all audio output, and replaces speech synthesis with a silent fake (page-probes.ts),
 *   because `--mute-audio` does not silence the operating system's speech synthesiser.
 */

export interface AppOptions {
  /** What the fake microphone plays. Default: silence. */
  mic?: BuiltAudio;
  /** `real`: the key from .env is in localStorage before the app loads (default). `none`: no key. */
  key?: 'real' | 'none';
  /** Merged over the app's defaults and stored before the app loads. */
  settings?: Partial<Settings>;
  probes?: Partial<ProbeOptions>;
  /** More Chromium switches, appended to the fixed set. */
  extraArgs?: string[];
}

export interface App {
  browser: Browser;
  context: BrowserContext;
  page: Page;
  baseURL: string;
  mic: BuiltAudio;
  micMode: MicMode;
  /** Real Gemini traffic from this browser so far. */
  usage(): ApiUsage;
  close(): Promise<void>;
}

export interface ApiUsage {
  /** HTTP requests to the Gemini host, CORS preflights excluded. */
  requests: number;
  /** Live WebSockets opened (refused ones included). */
  sockets: number;
  /** Seconds the Live sockets were open, added up. */
  socketSeconds: number;
}

const GEMINI_HOST = 'generativelanguage.googleapis.com';

function isGemini(url: string): boolean {
  try {
    return new URL(url).host === GEMINI_HOST;
  } catch {
    return false;
  }
}

/** Count Gemini traffic without ever recording a URL (the Live socket's URL holds the key). */
function trackUsage(context: BrowserContext, page: Page): () => ApiUsage {
  let requests = 0;
  let sockets = 0;
  let closedMs = 0;
  const open = new Set<number>();
  context.on('request', (request) => {
    if (request.method() !== 'OPTIONS' && isGemini(request.url())) requests += 1;
  });
  page.on('websocket', (socket) => {
    if (!isGemini(socket.url())) return;
    sockets += 1;
    const openedAt = Date.now();
    open.add(openedAt);
    socket.on('close', () => {
      if (open.delete(openedAt)) closedMs += Date.now() - openedAt;
    });
  });
  return () => {
    const now = Date.now();
    const stillOpen = [...open].reduce((sum, openedAt) => sum + (now - openedAt), 0);
    return { requests, sockets, socketSeconds: Math.round((closedMs + stillOpen) / 1000) };
  };
}

export async function launchApp(
  playwright: PlaywrightWorkerArgs['playwright'],
  testInfo: TestInfo,
  options: AppOptions = {},
): Promise<App> {
  const use = testInfo.project.use;
  const baseURL = use.baseURL;
  if (!baseURL) throw new Error(`Project ${testInfo.project.name} has no baseURL`);
  const mic = options.mic ?? silentMicAudio();

  const localStorage = [{ name: SETTINGS_STORAGE_KEY, value: JSON.stringify({ ...DEFAULT_SETTINGS, ...options.settings }) }];
  if ((options.key ?? 'real') === 'real') localStorage.push({ name: API_KEY_STORAGE_KEY, value: requireApiKey() });

  const mode = micMode();
  const browser = await playwright.chromium.launch({
    headless: use.headless ?? true,
    args: [...micArgs(mode, mic), '--mute-audio', ...(options.extraArgs ?? [])],
  });
  try {
    const context = await browser.newContext({
      baseURL,
      viewport: use.viewport ?? null,
      userAgent: use.userAgent,
      deviceScaleFactor: use.deviceScaleFactor,
      isMobile: use.isMobile,
      hasTouch: use.hasTouch,
      permissions: use.permissions,
      locale: use.locale ?? 'en-US',
      serviceWorkers: 'allow',
      storageState: { cookies: [], origins: [{ origin: new URL(baseURL).origin, localStorage }] },
    });
    const micBinding = await installMic(context, mode, mic);
    await context.addInitScript(installPageProbes, { ...DEFAULT_PROBE_OPTIONS, ...options.probes, micBinding });
    const page = await context.newPage();
    const usage = trackUsage(context, page);
    return {
      browser,
      context,
      page,
      baseURL,
      mic,
      micMode: mode,
      usage,
      async close() {
        await context.close().catch(() => undefined);
        await browser.close().catch(() => undefined);
      },
    };
  } catch (error) {
    await browser.close().catch(() => undefined);
    throw error;
  }
}

const SCREEN: Record<Tab, string> = {
  conversation: TID.screenConversation,
  text: TID.screenText,
  history: TID.screenHistory,
  settings: TID.screenSettings,
};

const NAV: Record<Tab, string> = {
  conversation: TID.navConversation,
  text: TID.navText,
  history: TID.navHistory,
  settings: TID.navSettings,
};

/** Load the app (Conversation is the first tab in a fresh browser), then switch to `tab`. */
export async function openApp(page: Page, tab: Tab = 'conversation'): Promise<void> {
  await page.goto('./');
  await expect(page.getByTestId(TID.screenConversation)).toBeVisible();
  if (tab !== 'conversation') await goToTab(page, tab);
}

export async function goToTab(page: Page, tab: Tab): Promise<void> {
  await page.getByTestId(NAV[tab]).click();
  await expect(page.getByTestId(SCREEN[tab])).toBeVisible();
}

export function screen(page: Page, tab: Tab) {
  return page.getByTestId(SCREEN[tab]);
}
