import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { createTimeline } from "../shared/playback";
import type { RecordedRun } from "../shared/recording";
import { createPlayer } from "./player";

export function usePlayback(
  run: RecordedRun | null | undefined,
  visible: boolean,
  cursorId: string | undefined,
) {
  const total = run?.events.length ?? 0;
  const sliderRef = useRef<HTMLInputElement>(null);
  const player = useMemo(() => createPlayer(total), [run?.runId, total]);
  const timeline = useMemo(() => createTimeline(run?.events ?? []), [run?.events]);
  const state = useSyncExternalStore(player.subscribe, player.read);
  const stale = run?.stale ?? false;
  useLayoutEffect(() => {
    player.pause();
  }, [player, visible, cursorId, stale]);
  useEffect(() => {
    const pauseIfHidden = () => {
      if (document.hidden) player.pause();
    };
    document.addEventListener("visibilitychange", pauseIfHidden);
    return () => {
      document.removeEventListener("visibilitychange", pauseIfHidden);
      player.pause();
    };
  }, [player]);
  return useMemo(
    () => ({
      player,
      sliderRef,
      ...state,
      stale,
      calls: timeline.calls,
      step: timeline.steps[state.seq]!,
    }),
    [player, state, timeline, stale],
  );
}

export type Playback = ReturnType<typeof usePlayback>;
