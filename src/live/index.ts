// STUB written by the orchestrator so the project typechecks while modules are built in parallel.
// The live builder replaces this file and keeps this export name and signature.
import type { EngineFactory } from '../contracts';

/** Live engine: Gemini Live translation sessions, streamed captions and audio. */
export const createLiveEngine: EngineFactory = () => {
  throw new Error('src/live is not built yet');
};
