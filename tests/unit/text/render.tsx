// Render helper for the Text screen inside the providers the shell gives it.
import { act, render } from '@testing-library/react';
import { vi } from 'vitest';
import type { AppServices } from '../../../src/contracts';
import { NavigationProvider, type Navigation } from '../../../src/core/navigation';
import { ServicesProvider } from '../../../src/core/services';
import { TextScreen } from '../../../src/features/text';

export function renderText(services: AppServices) {
  const navigation: Navigation = { tab: 'text', go: vi.fn() };
  const view = render(
    <ServicesProvider services={services}>
      <NavigationProvider value={navigation}>
        <TextScreen />
      </NavigationProvider>
    </ServicesProvider>,
  );
  return { ...view, navigation };
}

/** Run a step that settles fake calls, and let React apply the resulting updates. */
export async function settle(step: () => void = () => {}): Promise<void> {
  await act(async () => {
    step();
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  });
}
