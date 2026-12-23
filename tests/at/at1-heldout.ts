import type { AtContext } from '../lib/at';
import type { AtResult } from '../lib/types';
import { runSet } from './at1';

/**
 * AT-1H: the AT-1 checks on a held-out set. The messages in heldout-messages.json were written
 * by an author who never saw the prompts, after the prompts were finished, and no prompt was
 * changed in response to them. It measures how the translation generalises beyond the 20
 * messages the prompts were developed against. Same judge, same rubric, same 90% bar.
 */
export const run = (ctx: AtContext): Promise<AtResult> =>
  runSet(ctx, {
    id: 'AT-1H',
    title: 'Held-out: text, partner language to English',
    messages: 'tests/fixtures/text/heldout-messages.json',
    threads: null,
  });
