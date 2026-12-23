/**
 * A tiny observable state holder. Controllers keep their state here and components read it with
 * `useSyncExternalStore(store.subscribe, store.get)`. `get` returns the same object until a change.
 */
export interface Store<T> {
  get(): T;
  /** Shallow-merge a patch and notify. */
  set(patch: Partial<T>): void;
  /** Replace the state with `fn(state)`. Returning the same object notifies nobody. */
  update(fn: (state: T) => T): void;
  subscribe(listener: () => void): () => void;
}

export function createStore<T extends object>(initial: T): Store<T> {
  let state = initial;
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of [...listeners]) listener();
  };
  return {
    get: () => state,
    set(patch) {
      state = { ...state, ...patch };
      emit();
    },
    update(fn) {
      const next = fn(state);
      if (next === state) return;
      state = next;
      emit();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
