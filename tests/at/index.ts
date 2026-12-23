/**
 * The acceptance tests of WORK_ORDER.md section 8, in the order `npm run verify` runs them.
 * Each module exports `run(ctx: AtContext): Promise<AtResult>`.
 */
export interface AtEntry {
  id: string;
  title: string;
  /** Module path relative to this file. */
  module: string;
  /** True when the test calls the real Gemini API. */
  usesApi: boolean;
}

export const ACCEPTANCE_TESTS: AtEntry[] = [
  { id: 'AT-1', title: 'Text, partner language to English', module: './at1.ts', usesApi: true },
  { id: 'AT-2', title: 'Screenshot reading', module: './at2.ts', usesApi: true },
  { id: 'AT-3', title: 'Replies in three registers', module: './at3.ts', usesApi: true },
  { id: 'AT-4', title: 'Standard engine on every audio fixture', module: './at4.ts', usesApi: true },
  { id: 'AT-5', title: 'Live engine through the two-session coordinator', module: './at5.ts', usesApi: true },
  { id: 'AT-6', title: 'Half-duplex', module: './at6.ts', usesApi: false },
  { id: 'AT-7', title: 'End to end in Chromium with a fake microphone', module: './at7.ts', usesApi: true },
  { id: 'AT-8', title: 'Layout in WebKit at 390 by 844', module: './at8.ts', usesApi: false },
  { id: 'AT-9', title: 'Build hygiene', module: './at9.ts', usesApi: false },
];

/** Runs after each deploy, with `npm run verify:deployed`. */
export const DEPLOYED_TEST: AtEntry = {
  id: 'AT-10',
  title: 'Deployed site',
  module: './at10.ts',
  usesApi: true,
};

/**
 * Not part of the work order's list. AT-1H and AT-3H repeat the AT-1 and AT-3 checks on fixtures
 * the prompts were never developed against. AT-J gives the judge answers whose correctness is
 * known, to show that it fails wrong ones. Run all three with `npm run verify -- --heldout`.
 */
export const HELDOUT_TESTS: AtEntry[] = [
  { id: 'AT-1H', title: 'Held-out: text, partner language to English', module: './at1-heldout.ts', usesApi: true },
  { id: 'AT-3H', title: 'Held-out: replies in three registers', module: './at3-heldout.ts', usesApi: true },
  { id: 'AT-J', title: 'Judge controls', module: './judge-controls.ts', usesApi: true },
];
