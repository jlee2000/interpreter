import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import type { HistoryStore, HistorySummary } from '../../contracts';
import { describeError } from '../../core/messages';
import { useServices } from '../../core/services';
import { TID } from '../../core/testids';
import { ConfirmSheet } from './ConfirmSheet';
import { HistoryDetail } from './HistoryDetail';
import { dayHeading, dayKey, entryCountLabel, formatListTime, kindLabel } from './format';
import { isPersistentHistory } from './store';
import './history.css';

type ListState =
  | { status: 'loading' }
  | { status: 'ready'; items: HistorySummary[] }
  | { status: 'error'; error: unknown };

/** The session list, reloaded whenever the store notifies. Overlapping reloads are coalesced. */
function useSummaries(store: HistoryStore): ListState {
  const [state, setState] = useState<ListState>({ status: 'loading' });
  useEffect(() => {
    let alive = true;
    let running = false;
    let again = false;
    const load = async () => {
      if (running) {
        again = true;
        return;
      }
      running = true;
      do {
        again = false;
        try {
          const items = await store.list();
          if (alive) setState({ status: 'ready', items });
        } catch (error) {
          if (alive) setState({ status: 'error', error });
        }
      } while (again && alive);
      running = false;
    };
    void load();
    const unsubscribe = store.subscribe(() => void load());
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [store]);
  return state;
}

/** Whether the store keeps anything after the app closes. It can turn false once IndexedDB fails to open. */
function usePersistent(store: HistoryStore): boolean {
  return useSyncExternalStore(
    (onChange) => store.subscribe(onChange),
    () => isPersistentHistory(store),
    () => true,
  );
}

interface Group {
  key: number;
  heading: string;
  items: HistorySummary[];
}

/** Items arrive newest first, so each day is one run. */
function groupByDay(items: HistorySummary[], now: number): Group[] {
  const groups: Group[] = [];
  for (const item of items) {
    const key = dayKey(item.updatedAt);
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.items.push(item);
    else groups.push({ key, heading: dayHeading(item.updatedAt, now), items: [item] });
  }
  return groups;
}

export function HistoryScreen() {
  const services = useServices();
  const store = services.history;
  const [openId, setOpenId] = useState<string | null>(null);
  const persistent = usePersistent(store);
  const back = useCallback(() => setOpenId(null), []);

  return (
    <section className="screen history" data-testid={TID.screenHistory}>
      {openId === null ? (
        <HistoryList store={store} persistent={persistent} onOpen={setOpenId} />
      ) : (
        <HistoryDetail store={store} id={openId} home={services.home.code} onBack={back} />
      )}
    </section>
  );
}

interface HistoryListProps {
  store: HistoryStore;
  persistent: boolean;
  onOpen(id: string): void;
}

function HistoryList({ store, persistent, onOpen }: HistoryListProps) {
  const state = useSummaries(store);
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState('');
  const items = state.status === 'ready' ? state.items : [];

  const deleteAll = async () => {
    setDeleting(true);
    try {
      await store.clear();
      setError('');
    } catch (clearError) {
      setError(`History could not be deleted. ${describeError(clearError).message}`);
    } finally {
      setDeleting(false);
      setConfirming(false);
    }
  };

  return (
    <>
      <header className="screen-header">
        <h1 className="grow">History</h1>
        {items.length > 0 && (
          <button
            type="button"
            className="btn btn-danger"
            data-testid={TID.historyDeleteAll}
            onClick={() => setConfirming(true)}
          >
            Delete all
          </button>
        )}
      </header>
      <div className="screen-body">
        <div className="stack">
          {!persistent && (
            <div className="banner banner-warn" role="note">
              This browser is not letting the app save data, so history is kept only until the app closes.
            </div>
          )}
          {error && (
            <div className="banner banner-error" role="alert">
              {error}
            </div>
          )}
          {state.status === 'loading' && <p className="muted">Loading…</p>}
          {state.status === 'error' && (
            <div className="banner banner-error" role="alert">
              History could not be loaded. {describeError(state.error).message}
            </div>
          )}
          {state.status === 'ready' && items.length === 0 && (
            <div className="card stack-sm history-empty" data-testid={TID.historyEmpty}>
              <h2>No saved sessions</h2>
              <p className="muted small">
                Conversations and text translations saved on this device appear here, newest first.
              </p>
            </div>
          )}
          {items.length > 0 && (
            <div className="stack history-groups" data-testid={TID.historyList}>
              {groupByDay(items, Date.now()).map((group) => (
                <section key={group.key} className="stack-sm">
                  <h2 className="label history-day">{group.heading}</h2>
                  <ul className="history-items">
                    {group.items.map((item) => (
                      <li key={item.id}>
                        <button
                          type="button"
                          className="history-item"
                          data-testid={TID.historyItem}
                          onClick={() => onOpen(item.id)}
                        >
                          <span className="history-item-meta">
                            <span className="history-item-time">{formatListTime(item.updatedAt)}</span>
                            <span className="chip">{kindLabel(item.kind)}</span>
                            <span className="muted tiny">{entryCountLabel(item.entryCount)}</span>
                          </span>
                          <span className="history-item-title">{item.title.trim() || 'Untitled'}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          )}
        </div>
      </div>

      {confirming && (
        <ConfirmSheet
          title="Delete all history?"
          message={`${items.length === 1 ? 'The saved session' : `All ${items.length} saved sessions`} will be removed from this device. This cannot be undone.`}
          confirmLabel="Delete all"
          busy={deleting}
          onConfirm={() => void deleteAll()}
          onCancel={() => setConfirming(false)}
        />
      )}
    </>
  );
}
