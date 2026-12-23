import { useState } from 'react';
import type { Tab } from '../../../src/core/navigation';

/**
 * Stand-ins for the four feature screens, so the shell tests do not depend on them.
 * Each keeps typed text in local state (to prove screens stay mounted) and throws while its tab
 * is in `crashing` (to prove the error boundary contains it).
 */
export const crashing = new Set<Tab>();

export function probe(tab: Tab) {
  function ProbeScreen() {
    const [text, setText] = useState('');
    if (crashing.has(tab)) throw new Error(`probe ${tab} crashed`);
    return (
      <section className="screen" data-testid={`screen-${tab}`}>
        <label>
          {tab} probe
          <input aria-label={`${tab} input`} value={text} onChange={(event) => setText(event.target.value)} />
        </label>
      </section>
    );
  }
  return ProbeScreen;
}
