// STUB written by the orchestrator so the project typechecks while modules are built in parallel.
// The audio builder replaces this file and keeps this export name and signature.
import type { EngineFactory } from '../../contracts';

/** Standard engine: VAD utterances, one multimodal call each, browser speech output. */
export const createStandardEngine: EngineFactory = () => {
  throw new Error('src/engines/standard is not built yet');
};
