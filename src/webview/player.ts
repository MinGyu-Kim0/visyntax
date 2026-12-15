export const speeds = [0.5, 1, 2] as const;
type Speed = (typeof speeds)[number];
interface State {
  seq: number;
  speed: Speed;
  playing: boolean;
}

function after(run: () => void, delay: number) {
  const timer = setTimeout(run, delay);
  return () => clearTimeout(timer);
}

export function createPlayer(total: number, schedule = after) {
  let state: State = { seq: 0, speed: 1, playing: false };
  let cancel: (() => void) | undefined;
  const listeners = new Set<() => void>();

  function update({ seq, speed, playing }: State) {
    if (seq === total) playing = false;
    if (seq === state.seq && speed === state.speed && playing === state.playing) return;
    cancel?.();
    cancel = undefined;
    const next = { seq, speed, playing };
    state = next;
    if (playing) {
      cancel = schedule(() => {
        // 취소 전에 이미 큐에 들어간 이전 배속·위치의 콜백은 무시한다.
        if (state === next) update({ ...next, seq: seq + 1 });
      }, 1000 / speed);
    }
    for (const listener of listeners) listener();
  }

  return {
    total,
    read: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    seek(position: number) {
      if (!Number.isSafeInteger(position)) return;
      update({ ...state, seq: Math.max(0, Math.min(total, position)), playing: false });
    },
    play: () => update({ ...state, playing: true }),
    pause: () => update({ ...state, playing: false }),
    setSpeed: (speed: Speed) => update({ ...state, speed }),
  };
}

export type Player = ReturnType<typeof createPlayer>;
