import { useEffect, useMemo, useSyncExternalStore } from "react";
import { createTimeline } from "../shared/playback";
import type { RecordedRun } from "../shared/recording";
import { createPlayer } from "./player";

export function usePlayback(run: RecordedRun | null | undefined) {
  const total = run?.events.length ?? 0;
  const player = useMemo(() => createPlayer(total), [run?.runId, total]);
  const timeline = useMemo(() => createTimeline(run?.events ?? []), [run?.events]);
  const state = useSyncExternalStore(player.subscribe, player.read);
  useEffect(() => () => player.pause(), [player]);
  return useMemo(
    () => ({ player, ...state, calls: timeline.calls, step: timeline.steps[state.seq]! }),
    [player, state, timeline],
  );
}

export type Playback = ReturnType<typeof usePlayback>;
