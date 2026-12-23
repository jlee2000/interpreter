// A tiny static server over dist/ for tests that need to simulate a deploy: it serves the built
// app under /interpreter/ and lets the test replace the sw.js it answers with. Playwright cannot
// route a service worker's own update fetch in WebKit, so a real server is the only way to make
// the browser see a new worker.

import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIST = fileURLToPath(new URL('../../../dist/', import.meta.url));
const BASE = '/interpreter/';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
};

export interface DeployServer {
  /** `http://localhost:<port>`: a secure context, as service workers require. */
  origin: string;
  /** The app URL, `http://localhost:<port>/interpreter/`. */
  appUrl: string;
  /** From now on, answer `sw.js` with this source (a "deploy" of a new worker). */
  deployWorker(source: string): void;
  close(): Promise<void>;
}

export async function startDeployServer(): Promise<DeployServer> {
  let worker: string | null = null;
  const server = createServer((request, response) => {
    void (async () => {
      const path = new URL(request.url ?? '/', 'http://localhost').pathname;
      if (!path.startsWith(BASE)) {
        response.writeHead(404).end();
        return;
      }
      const relative = normalize(path.slice(BASE.length) || 'index.html');
      if (relative.startsWith('..')) {
        response.writeHead(400).end();
        return;
      }
      // No validators, so every check fetches the current bytes.
      const headers = { 'cache-control': 'no-cache', 'content-type': TYPES[extname(relative)] ?? 'application/octet-stream' };
      if (relative === 'sw.js' && worker !== null) {
        response.writeHead(200, headers).end(worker);
        return;
      }
      try {
        const body = await readFile(join(DIST, relative));
        response.writeHead(200, headers).end(body);
      } catch {
        response.writeHead(404).end();
      }
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, 'localhost', resolve));
  const { port } = server.address() as AddressInfo;
  const origin = `http://localhost:${port}`;
  return {
    origin,
    appUrl: `${origin}${BASE}`,
    deployWorker(source) {
      worker = source;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
