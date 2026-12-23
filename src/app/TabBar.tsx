import type { ReactNode } from 'react';
import type { Tab } from '../core/navigation';
import { TID, type TestId } from '../core/testids';

interface TabSpec {
  tab: Tab;
  label: string;
  testId: TestId;
  icon: ReactNode;
}

const stroke = {
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.8,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
} as const;

export const TAB_SPECS: readonly TabSpec[] = [
  {
    tab: 'conversation',
    label: 'Talk',
    testId: TID.navConversation,
    icon: (
      <g {...stroke}>
        <rect x="9" y="3" width="6" height="11" rx="3" />
        <path d="M5.5 11a6.5 6.5 0 0 0 13 0" />
        <path d="M12 17.5V21" />
      </g>
    ),
  },
  {
    tab: 'text',
    label: 'Text',
    testId: TID.navText,
    icon: (
      <g {...stroke}>
        <rect x="4" y="4" width="16" height="16" rx="3.5" />
        <path d="M8 9h8M8 12.5h8M8 16h5" />
      </g>
    ),
  },
  {
    tab: 'history',
    label: 'History',
    testId: TID.navHistory,
    icon: (
      <g {...stroke}>
        <circle cx="12" cy="12" r="8.5" />
        <path d="M12 7.5V12l3 2" />
      </g>
    ),
  },
  {
    tab: 'settings',
    label: 'Settings',
    testId: TID.navSettings,
    icon: (
      <g {...stroke}>
        <path d="M4 7h9M19 7h1M4 17h3M13 17h7" />
        <circle cx="16" cy="7" r="2.5" />
        <circle cx="10" cy="17" r="2.5" />
      </g>
    ),
  },
];

export function TabBar({ current, onSelect }: { current: Tab; onSelect: (tab: Tab) => void }) {
  return (
    <nav className="tabbar app-tabbar" aria-label="Sections">
      {TAB_SPECS.map((spec) => (
        <button
          key={spec.tab}
          type="button"
          data-testid={spec.testId}
          aria-current={spec.tab === current ? 'page' : undefined}
          onClick={() => onSelect(spec.tab)}
        >
          <svg className="app-tab-icon" viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" focusable="false">
            {spec.icon}
          </svg>
          <span>{spec.label}</span>
        </button>
      ))}
    </nav>
  );
}
