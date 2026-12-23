import { useCallback, useEffect, useMemo, useState, type ComponentType } from 'react';
import type { AppServices } from '../contracts';
import { createAppServices } from '../core/container';
import { NavigationProvider, type Navigation, type Tab } from '../core/navigation';
import { ServicesProvider, useOnline } from '../core/services';
import { TID } from '../core/testids';
import { ConversationScreen } from '../features/conversation';
import { HistoryScreen } from '../features/history';
import { SettingsScreen } from '../features/settings';
import { TextScreen } from '../features/text';
import { createDemoServices } from './demo';
import { initialTab, readLaunchOptions, rememberTab, sessionStore, type LaunchOptions } from './launch';
import { startServiceWorker, useUpdateReady } from './pwa';
import { ProblemCard, ScreenBoundary, reloadPage } from './ScreenBoundary';
import { TabBar } from './TabBar';
import './app.css';

const SCREENS: ReadonlyArray<{ tab: Tab; Screen: ComponentType }> = [
  { tab: 'conversation', Screen: ConversationScreen },
  { tab: 'text', Screen: TextScreen },
  { tab: 'history', Screen: HistoryScreen },
  { tab: 'settings', Screen: SettingsScreen },
];

type Boot = { ok: true; services: AppServices } | { ok: false };

let boot: Boot | null = null;

/** The services are created once per page load: the real container, or demo services for `?demo=1`. */
function bootOnce(launch: LaunchOptions): Boot {
  if (!boot) {
    try {
      boot = { ok: true, services: launch.demo ? createDemoServices() : createAppServices() };
    } catch (error) {
      console.error('The app could not start:', error instanceof Error ? error.message : String(error));
      boot = { ok: false };
    }
  }
  return boot;
}

export interface AppProps {
  /** Tests pass services; the real app builds its own from the URL. */
  services?: AppServices;
  /** Defaults to `window.location.search`. */
  search?: string;
  /** Defaults to `sessionStorage`. */
  storage?: Storage;
}

export function App({ services, search, storage }: AppProps = {}) {
  const [launch] = useState(() => readLaunchOptions(search ?? window.location.search));
  const started = services ? ({ ok: true, services } as const) : bootOnce(launch);

  useEffect(() => {
    startServiceWorker();
  }, []);

  if (!started.ok) {
    return (
      <ProblemCard
        title="The app could not start"
        detail="Something went wrong while loading. Reload to try again."
        onReload={reloadPage}
      />
    );
  }
  return <Shell services={started.services} launch={launch} storage={storage ?? sessionStore()} />;
}

function Shell({
  services,
  launch,
  storage,
}: {
  services: AppServices;
  launch: LaunchOptions;
  storage: Storage | undefined;
}) {
  const [tab, setTab] = useState<Tab>(() => initialTab(launch, storage));

  const go = useCallback(
    (next: Tab) => {
      setTab(next);
      rememberTab(storage, next);
    },
    [storage],
  );
  const navigation = useMemo<Navigation>(() => ({ tab, go }), [tab, go]);

  const online = useOnline();
  const updateReady = useUpdateReady();
  const hasTop = services.demo || !online || updateReady;

  return (
    <ServicesProvider services={services}>
      <NavigationProvider value={navigation}>
        <div className={hasTop ? 'app-shell app-shell-with-top' : 'app-shell'}>
          {hasTop && (
            <div className="app-top">
              {services.demo && (
                <div className="app-demo">
                  <span className="chip chip-accent" title="Demo mode: sample data, no network, no microphone">
                    Demo
                  </span>
                </div>
              )}
              {!online && (
                <div className="banner banner-warn" role="status" data-testid={TID.offlineBanner}>
                  You are offline. Translation needs a connection.
                </div>
              )}
              {updateReady && (
                <div className="banner banner-info app-update" role="status">
                  <span className="grow">A new version is ready.</span>
                  <button type="button" className="btn btn-primary" onClick={reloadPage}>
                    Reload
                  </button>
                </div>
              )}
            </div>
          )}
          <main className="app-screens">
            {SCREENS.map(({ tab: screenTab, Screen }) => (
              <div key={screenTab} className="app-screen" data-tab={screenTab} hidden={screenTab !== tab}>
                <ScreenBoundary>
                  <Screen />
                </ScreenBoundary>
              </div>
            ))}
          </main>
          <TabBar current={tab} onSelect={go} />
        </div>
      </NavigationProvider>
    </ServicesProvider>
  );
}
