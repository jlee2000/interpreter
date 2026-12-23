// STUB written by the orchestrator so the project typechecks while modules are built in parallel.
// The shell builder replaces this file and keeps these export names and signatures.
import type { KeyStore, SettingsStore } from '../../contracts';

/** Settings in localStorage, merged over DEFAULT_SETTINGS. */
export function createSettingsStore(): SettingsStore {
  throw new Error('src/features/settings is not built yet');
}

/** The API key in localStorage. */
export function createKeyStore(): KeyStore {
  throw new Error('src/features/settings is not built yet');
}
