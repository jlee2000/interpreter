import type { AppServices } from '../../contracts';
import { createTextHistory, type TextHistory } from './history';
import { createReadController, type ReadController } from './read-controller';
import { createReplyController, type ReplyController } from './reply-controller';
import { createStore, type Store } from './store';

export type TextTab = 'read' | 'reply';

export interface TextControllers {
  read: ReadController;
  reply: ReplyController;
  view: Store<{ tab: TextTab }>;
  history: TextHistory;
}

/**
 * One set of controllers per service container. Keeping them outside React means typed text,
 * results and in-flight requests survive the shell unmounting and remounting the Text screen.
 */
const byServices = new WeakMap<AppServices, TextControllers>();

function isOnline(): boolean {
  return typeof navigator === 'undefined' || navigator.onLine !== false;
}

export function getTextControllers(services: AppServices): TextControllers {
  const existing = byServices.get(services);
  if (existing) return existing;
  const history = createTextHistory({ store: services.history });
  const settings = services.settings.get();
  const common = {
    gemini: () => services.gemini(),
    partner: () => services.partner(),
    online: isOnline,
    history,
  };
  const controllers: TextControllers = {
    read: createReadController(common),
    reply: createReplyController({
      ...common,
      initialRegister: settings.register,
      initialShowReading: settings.showReadings,
    }),
    view: createStore<{ tab: TextTab }>({ tab: 'read' }),
    history,
  };
  byServices.set(services, controllers);
  return controllers;
}
