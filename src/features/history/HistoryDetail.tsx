import { useEffect, useId, useRef, useState } from 'react';
import type { HistorySession, HistoryStore } from '../../contracts';
import { describeError } from '../../core/messages';
import { TID } from '../../core/testids';
import { ConfirmSheet } from './ConfirmSheet';
import { EntryView } from './EntryView';
import { copyText } from './clipboard';
import { engineLabel, fileStamp, formatDateTime, kindLabel, languageLabel, modeLabel } from './format';
import { sessionToMarkdown } from './store';

type Loaded =
  | { status: 'loading' }
  | { status: 'ready'; session: HistorySession | undefined }
  | { status: 'error'; error: unknown };

/** Loads one session and reloads it whenever the store changes. */
function useSession(store: HistoryStore, id: string): Loaded {
  const [loaded, setLoaded] = useState<Loaded>({ status: 'loading' });
  useEffect(() => {
    let alive = true;
    let seq = 0;
    const load = () => {
      const mine = ++seq;
      store.get(id).then(
        (session) => {
          if (alive && mine === seq) setLoaded({ status: 'ready', session });
        },
        (error: unknown) => {
          if (alive && mine === seq) setLoaded({ status: 'error', error });
        },
      );
    };
    load();
    const unsubscribe = store.subscribe(load);
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [store, id]);
  return loaded;
}

interface Exported {
  markdown: string;
  filename: string;
  /** Blob URL for the download link, when the browser cannot share. */
  url: string | null;
}

function canShare(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.share === 'function';
}

interface HistoryDetailProps {
  store: HistoryStore;
  id: string;
  home: string;
  onBack(): void;
}

export function HistoryDetail({ store, id, home, onBack }: HistoryDetailProps) {
  const loaded = useSession(store, id);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const exportId = useId();
  const [exported, setExported] = useState<Exported | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const urlRef = useRef<string | null>(null);

  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  // Release the blob URL when it is replaced or the view closes.
  useEffect(
    () => () => {
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    },
    [],
  );

  const session = loaded.status === 'ready' ? loaded.session : undefined;

  const exportMarkdown = () => {
    if (!session) return;
    const markdown = sessionToMarkdown(session);
    const filename = `interpreter-${session.kind}-${fileStamp(session.startedAt)}.md`;
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    urlRef.current = null;
    if (!canShare() && typeof URL.createObjectURL === 'function') {
      urlRef.current = URL.createObjectURL(new Blob([markdown], { type: 'text/markdown;charset=utf-8' }));
    }
    setExported({ markdown, filename, url: urlRef.current });
    setNotice('');
  };

  const copy = async () => {
    if (!exported) return;
    const ok = await copyText(exported.markdown);
    setNotice(ok ? 'Copied.' : 'Could not copy. Select the text above and copy it.');
  };

  const share = async () => {
    if (!exported) return;
    try {
      await navigator.share({ title: exported.filename, text: exported.markdown });
      setNotice('');
    } catch (shareError) {
      if (shareError instanceof DOMException && shareError.name === 'AbortError') return;
      setNotice('Sharing did not work. Use Copy instead.');
    }
  };

  const remove = async () => {
    setDeleting(true);
    try {
      await store.delete(id);
      setConfirming(false);
      onBack();
    } catch (deleteError) {
      setDeleting(false);
      setConfirming(false);
      setError(`The session could not be deleted. ${describeError(deleteError).message}`);
    }
  };

  const title = session ? `${kindLabel(session.kind)}, ${formatDateTime(session.startedAt)}` : 'Session';

  return (
    <>
      <header className="screen-header">
        <button
          type="button"
          className="btn btn-ghost history-back"
          data-testid={TID.historyBack}
          aria-label="Back to history"
          onClick={onBack}
        >
          <span aria-hidden="true">‹</span> History
        </button>
      </header>
      <div className="screen-body" data-testid={TID.historyDetail}>
        <div className="stack">
          <h1 ref={headingRef} tabIndex={-1} className="history-title">
            {title}
          </h1>

          {error && (
            <div className="banner banner-error" role="alert">
              {error}
            </div>
          )}

          {loaded.status === 'loading' && <p className="muted">Loading…</p>}
          {loaded.status === 'error' && (
            <div className="banner banner-error" role="alert">
              This session could not be read. {describeError(loaded.error).message}
            </div>
          )}
          {loaded.status === 'ready' && !session && (
            <p className="muted">This session is no longer saved on this device.</p>
          )}

          {session && (
            <>
              <p className="muted small history-meta">
                {[
                  languageLabel(session.partnerLanguage),
                  session.mode ? modeLabel(session.mode) : null,
                  session.engine ? `${engineLabel(session.engine)} engine` : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>

              <div className="row-wrap">
                <button
                  type="button"
                  className="btn btn-primary"
                  data-testid={TID.historyExport}
                  data-exported={exported ? 'true' : undefined}
                  onClick={exportMarkdown}
                >
                  Export Markdown
                </button>
                <button
                  type="button"
                  className="btn btn-danger"
                  data-testid={TID.historyDelete}
                  onClick={() => setConfirming(true)}
                >
                  Delete
                </button>
              </div>

              {exported && (
                <div className="card stack-sm history-export">
                  <label className="label" htmlFor={exportId}>
                    Markdown
                  </label>
                  <textarea
                    id={exportId}
                    className="textarea history-export-text"
                    data-testid={TID.historyExportText}
                    readOnly
                    value={exported.markdown}
                    onFocus={(event) => event.currentTarget.select()}
                  />
                  <div className="row-wrap">
                    <button type="button" className="btn" onClick={() => void copy()}>
                      Copy
                    </button>
                    {canShare() ? (
                      <button type="button" className="btn" onClick={() => void share()}>
                        Share
                      </button>
                    ) : (
                      exported.url && (
                        <a className="btn" href={exported.url} download={exported.filename}>
                          Download .md
                        </a>
                      )
                    )}
                  </div>
                  <p className="small muted" aria-live="polite">
                    {notice}
                  </p>
                </div>
              )}

              {session.entries.length === 0 ? (
                <p className="muted">Nothing was saved in this session.</p>
              ) : (
                <div className="stack-sm history-entries">
                  {session.entries.map((entry, index) => (
                    <EntryView key={index} entry={entry} home={home} partner={session.partnerLanguage} />
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {confirming && (
        <ConfirmSheet
          title="Delete this session?"
          message="It will be removed from this device. This cannot be undone."
          confirmLabel="Delete"
          busy={deleting}
          onConfirm={() => void remove()}
          onCancel={() => setConfirming(false)}
        />
      )}
    </>
  );
}
