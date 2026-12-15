import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createTimeline } from "../shared/playback";
import type { DefinitionIndex } from "../shared/definitions";
import { readStepPreview, type StepRequest } from "../shared/messages";
import type { RecordingMessage } from "../shared/recording";
import { createPlayer } from "./player";

export type RequestStep = (
  type: StepRequest["type"],
  runId: number,
  seq: number,
) => number | undefined;

function useStepPreview(
  runId: number | undefined,
  seq: number,
  line: number | null,
  request: RequestStep,
) {
  const [code, setCode] = useState<string | null>(null);
  const marked = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    setCode(null);
    if (!runId || (seq === 0 && marked.current !== runId)) return;
    marked.current = line === null ? undefined : runId;
    const requestId = request("showStep", runId, seq);
    if (!requestId || line === null) return;

    function receive({ data }: MessageEvent) {
      if (data?.type !== "stepPreview") return;
      const reply = readStepPreview(data);
      if (
        !reply ||
        reply.requestId !== requestId ||
        reply.runId !== runId ||
        reply.seq !== seq ||
        reply.line !== line
      )
        return;
      window.removeEventListener("message", receive);
      setCode(reply.preview);
    }
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [runId, seq, line, request]);
  return code;
}

export function usePlayback(
  recording: RecordingMessage | null,
  visible: boolean,
  cursorId: string | undefined,
  requestStep: RequestStep,
  definitions: DefinitionIndex | undefined,
) {
  const run = recording?.record;
  const total = run?.events.length ?? 0;
  const sliderRef = useRef<HTMLInputElement>(null);
  const player = useMemo(() => createPlayer(total), [run?.runId, total]);
  const state = useSyncExternalStore(player.subscribe, player.read);
  const stale = run?.stale ?? false;
  const complete = run?.outcome.status === "complete";
  const linkedRun = cursorId && !recording?.active && !stale ? run?.runId : undefined;
  const resolve = linkedRun ? definitions?.resolve : undefined;
  const timeline = useMemo(
    () => createTimeline(run?.events ?? [], resolve),
    [run?.events, resolve],
  );
  const step = timeline.steps[state.seq]!;
  useLayoutEffect(() => {
    player.pause();
  }, [player, visible, cursorId, linkedRun]);
  const code = useStepPreview(linkedRun, state.seq, step.line, requestStep);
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
      complete,
      calls: timeline.calls,
      timeline: linkedRun ? timeline : undefined,
      step,
      code,
      selectStep() {
        player.pause();
        if (linkedRun) requestStep("selectStep", linkedRun, state.seq);
      },
    }),
    [player, state, timeline, stale, complete, step, code, requestStep, linkedRun],
  );
}

export type Playback = ReturnType<typeof usePlayback>;
