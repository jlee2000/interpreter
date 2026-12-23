import { describe, expect, it } from 'vitest';
import { FakeContext, hostFor } from './fakes';

describe('shared AudioContext host', () => {
  it('creates one context, and resumes it inside the tap when it is suspended', () => {
    const context = new FakeContext(48000, 'suspended');
    const host = hostFor(context);
    expect(host.ensure()).toBe(context);
    expect(host.ensure()).toBe(context);
    expect(host.created).toBe(1);
    expect(context.resumeCalls).toBeGreaterThanOrEqual(1);
    expect(context.state).toBe('running');
  });

  it('shares a pending resume between ordinary calls', () => {
    const context = new FakeContext(48000, 'suspended');
    context.resume = () => {
      context.resumeCalls++;
      return new Promise<void>(() => undefined);
    };
    const host = hostFor(context);
    host.ensure();
    void host.resume();
    void host.resume();
    expect(context.resumeCalls).toBe(1);
  });

  it('a resume that iOS left pending never blocks the next tap or a forced retry', () => {
    const context = new FakeContext(48000, 'interrupted');
    context.resume = () => {
      context.resumeCalls++;
      return new Promise<void>(() => undefined);
    };
    const host = hostFor(context);
    host.ensure();
    expect(context.resumeCalls).toBe(1);
    host.ensure(); // the next tap
    expect(context.resumeCalls).toBe(2);
    void host.resume({ force: true });
    expect(context.resumeCalls).toBe(3);
  });

  it('does nothing for a running context, and returns null without AudioContext', () => {
    const context = new FakeContext(48000, 'running');
    const host = hostFor(context);
    host.ensure();
    expect(context.resumeCalls).toBe(0);
    expect(hostFor(null).ensure()).toBeNull();
  });
});
