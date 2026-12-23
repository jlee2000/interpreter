import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { NoKeyNotice } from '../../core/NoKeyNotice';
import { useApiKey, useServices, useSettings } from '../../core/services';
import { TID } from '../../core/testids';
import { getTextControllers, type TextTab } from './controllers';
import { ExplainSheet } from './ExplainSheet';
import { ReadPanel } from './ReadPanel';
import { ReplyPanel } from './ReplyPanel';
import './text.css';

/**
 * Text mode: Read (pasted text or chat screenshots) and Reply (home language in, partner language out).
 * Both panels stay mounted so nothing typed is lost when switching; the logic lives in the
 * controllers (plain TypeScript), and these components only render their state.
 */
export function TextScreen() {
  const services = useServices();
  const { read, reply, view } = getTextControllers(services);
  const { tab } = useSyncExternalStore(view.subscribe, view.get);
  const apiKey = useApiKey();
  const settings = useSettings();
  const canSubmit = services.demo || Boolean(apiKey);

  const bodyRef = useRef<HTMLDivElement>(null);
  const scrollByTab = useRef<Record<TextTab, number>>({ read: 0, reply: 0 });

  useEffect(() => {
    reply.syncDefaults(settings.register, settings.showReadings);
  }, [reply, settings.register, settings.showReadings]);

  // Each panel keeps its own scroll position.
  useLayoutEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = scrollByTab.current[tab];
  }, [tab]);

  const switchTab = (next: TextTab) => {
    if (next === view.get().tab) return;
    scrollByTab.current[view.get().tab] = bodyRef.current?.scrollTop ?? 0;
    view.set({ tab: next });
  };

  const replyToThis = () => {
    const thread = read.thread();
    if (thread) reply.setContext(thread);
    scrollByTab.current.reply = 0;
    switchTab('reply');
  };

  return (
    <section className="screen" data-testid={TID.screenText}>
      <header className="screen-header">
        <h1 className="sr-only">Text</h1>
        <div className="segmented grow" role="group" aria-label="Read or reply">
          <button type="button" aria-pressed={tab === 'read'} data-testid={TID.textTabRead} onClick={() => switchTab('read')}>
            Read
          </button>
          <button
            type="button"
            aria-pressed={tab === 'reply'}
            data-testid={TID.textTabReply}
            onClick={() => switchTab('reply')}
          >
            Reply
          </button>
        </div>
      </header>
      <div className="screen-body" ref={bodyRef}>
        <div className="stack">
          {!canSubmit && <NoKeyNotice />}
          <div hidden={tab !== 'read'}>
            <ReadPanel controller={read} active={tab === 'read'} canSubmit={canSubmit} onReplyToThis={replyToThis} />
          </div>
          <div hidden={tab !== 'reply'}>
            <ReplyPanel controller={reply} active={tab === 'reply'} canSubmit={canSubmit} />
          </div>
        </div>
      </div>
      <ExplainSheet controller={read} />
    </section>
  );
}
