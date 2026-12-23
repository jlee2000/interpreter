import { createContext, useContext, useSyncExternalStore, type ReactNode } from 'react';
import type { AppServices, LanguageConfig, Settings } from '../contracts';

/**
 * Every screen gets its dependencies from here, never from module globals.
 * The shell builds the real container (src/app); tests and demo mode pass fakes.
 */

const ServicesContext = createContext<AppServices | null>(null);

export function ServicesProvider({ services, children }: { services: AppServices; children: ReactNode }) {
  return <ServicesContext.Provider value={services}>{children}</ServicesContext.Provider>;
}

export function useServices(): AppServices {
  const services = useContext(ServicesContext);
  if (!services) throw new Error('useServices must be used inside a ServicesProvider');
  return services;
}

/** Current settings, re-rendering on change. */
export function useSettings(): Settings {
  const { settings } = useServices();
  return useSyncExternalStore(
    (onChange) => settings.subscribe(onChange),
    () => settings.get(),
  );
}

/** The stored API key or null, re-rendering on change. */
export function useApiKey(): string | null {
  const { keyStore } = useServices();
  return useSyncExternalStore(
    (onChange) => keyStore.subscribe(onChange),
    () => keyStore.get(),
  );
}

/** The partner language chosen in settings. */
export function usePartner(): LanguageConfig {
  const services = useServices();
  useSettings();
  return services.partner();
}

/** True while the browser reports a network connection. */
export function useOnline(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      window.addEventListener('online', onChange);
      window.addEventListener('offline', onChange);
      return () => {
        window.removeEventListener('online', onChange);
        window.removeEventListener('offline', onChange);
      };
    },
    () => navigator.onLine,
    () => true,
  );
}
