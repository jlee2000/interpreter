import { test as base } from '@playwright/test';
import { launchApp, type App, type AppOptions } from './app';
import { log } from './secrets';

/**
 * `launch(options)` starts a Chromium of its own for this test (see app.ts) and closes it when
 * the test ends, pass or fail, after logging how much of the real API the test used.
 */
export const test = base.extend<{ launch: (options?: AppOptions) => Promise<App> }>({
  launch: async ({ playwright }, use, testInfo) => {
    const apps: App[] = [];
    await use(async (options) => {
      const app = await launchApp(playwright, testInfo, options);
      apps.push(app);
      return app;
    });
    const total = apps.map((app) => app.usage()).reduce(
      (sum, usage) => ({
        requests: sum.requests + usage.requests,
        sockets: sum.sockets + usage.sockets,
        socketSeconds: sum.socketSeconds + usage.socketSeconds,
      }),
      { requests: 0, sockets: 0, socketSeconds: 0 },
    );
    const id = testInfo.title.split(' ')[0] ?? testInfo.title;
    log(`${id} API use: ${total.requests} Gemini request(s), ${total.sockets} Live socket(s), ${total.socketSeconds} s of Live sockets open`);
    for (const app of apps) await app.close();
  },
});

export { expect } from '@playwright/test';
