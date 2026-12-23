// STUB written by the orchestrator so the project typechecks while modules are built in parallel.
// The shell builder replaces this file and keeps these export names and signatures.
import type { HistorySession, HistoryStore } from '../../contracts';

/** Sessions in IndexedDB. */
export function createHistoryStore(): HistoryStore {
  throw new Error('src/features/history is not built yet');
}

/** One session as Markdown, for export. */
export function sessionToMarkdown(_session: HistorySession): string {
  throw new Error('src/features/history is not built yet');
}
