export function createPlayer(total: number) {
  let state = { seq: 0, speed: 1, playing: false };
  const listeners = new Set<() => void>();

  function seek(position: number) {
    if (!Number.isSafeInteger(position)) return;
    const seq = Math.max(0, Math.min(total, position));
    if (seq === state.seq) return;
    state = { ...state, seq };
    for (const listener of listeners) listener();
  }

  return {
    total,
    read: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    seek,
  };
}
