import { createContext, useContext, type ReactNode } from 'react';

export type Tab = 'conversation' | 'text' | 'history' | 'settings';

export interface Navigation {
  tab: Tab;
  go(tab: Tab): void;
}

const NavigationContext = createContext<Navigation | null>(null);

/** Provided by the shell. Screens call `useNavigation().go('settings')` to switch tabs. */
export function NavigationProvider({ value, children }: { value: Navigation; children: ReactNode }) {
  return <NavigationContext.Provider value={value}>{children}</NavigationContext.Provider>;
}

export function useNavigation(): Navigation {
  const navigation = useContext(NavigationContext);
  if (!navigation) throw new Error('useNavigation must be used inside a NavigationProvider');
  return navigation;
}
