import { describe, expect, it } from 'vitest';
import { createLatestOnly } from '../../../src/features/text/latest';

describe('createLatestOnly (request sequencing)', () => {
  it('only the newest ticket is current', () => {
    const latest = createLatestOnly();
    const first = latest.start();
    expect(first.isCurrent()).toBe(true);
    const second = latest.start();
    expect(first.isCurrent()).toBe(false);
    expect(second.isCurrent()).toBe(true);
  });

  it('starting a new request aborts the previous one', () => {
    const latest = createLatestOnly();
    const first = latest.start();
    latest.start();
    expect(first.signal.aborted).toBe(true);
  });

  it('cancel aborts and makes the ticket stale', () => {
    const latest = createLatestOnly();
    const ticket = latest.start();
    latest.cancel();
    expect(ticket.signal.aborted).toBe(true);
    expect(ticket.isCurrent()).toBe(false);
  });

  it('a late response for an older request is recognised as stale', async () => {
    const latest = createLatestOnly();
    const shown: string[] = [];
    const run = async (value: string, wait: Promise<void>) => {
      const ticket = latest.start();
      await wait;
      if (ticket.isCurrent()) shown.push(value);
    };
    let releaseOld!: () => void;
    const old = run('old', new Promise<void>((resolve) => (releaseOld = resolve)));
    const fresh = run('new', Promise.resolve());
    await fresh;
    releaseOld();
    await old;
    expect(shown).toEqual(['new']);
  });
});
