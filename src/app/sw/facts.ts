/**
 * Facts about one build, baked into `sw.js` by vite.config.ts (`renderServiceWorker`).
 * Imported first by worker.ts so they open the generated file.
 */
declare const __SW_BUILD_ID__: string;
declare const __SW_BASE__: string;
declare const __SW_PRECACHE__: string[];

/** The same id the app shows in Settings (`import.meta.env.VITE_BUILD_ID`). */
export const BUILD_ID: string = __SW_BUILD_ID__;
/** The app's base path, `/interpreter/`. */
export const BASE: string = __SW_BASE__;
/** Absolute URL paths of this build's shell files. */
export const PRECACHE: string[] = __SW_PRECACHE__;
