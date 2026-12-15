// Immutable snapshots for useSyncExternalStore. Each async operation captures
// its own session, so a late response cannot update a replacement session.
export function createReviewStore<T extends object>(initial: T) {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    read: () => state,
    update(patch: Partial<T>) {
      state = { ...state, ...patch };
      for (const notify of listeners) notify();
    },
    subscribe: (notify: () => void) => {
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
  };
}
