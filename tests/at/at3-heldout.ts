import type { AtContext } from '../lib/at';
import type { AtResult } from '../lib/types';
import { runSet } from './at3';

/**
 * AT-3H: the AT-3 checks on a held-out set. The inputs in heldout-replies.json were written
 * by an author who never saw the prompts, after the prompts were finished, and no prompt was
 * changed in response to them. Same judges, same rubrics, same 90% bars.
 */
export const run = (ctx: AtContext): Promise<AtResult> =>
  runSet(ctx, {
    id: 'AT-3H',
    title: 'Held-out: replies in three registers',
    inputs: 'tests/fixtures/text/heldout-replies.json',
  });
