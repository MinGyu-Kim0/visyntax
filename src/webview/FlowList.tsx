import { useLayoutEffect, useRef, useState } from "react";
import type { FlowStep } from "../shared/playback";
import { moveListFocus } from "./moveListFocus";
import { PageButtons } from "./PageButtons";
import type { Playback } from "./usePlayback";

export interface FlowControls {
  playback: Playback;
  seek(seq: number): void;
}

interface FlowProps extends FlowControls {
  title: string;
  steps: FlowStep[];
  describe(step: FlowStep): string;
}

const size = 10;

export function FlowList({ title, steps, playback, seek, describe }: FlowProps) {
  const list = useRef<HTMLOListElement>(null);
  const [start, setStart] = useState(0);
  const exact = steps.findIndex((step) => step.seq === playback.seq);
  const current =
    exact >= 0
      ? exact
      : steps.findIndex((step) => step.kind === "call" && step.call === playback.step.frame?.call);
  useLayoutEffect(() => {
    setStart(Math.floor(Math.max(0, current) / size) * size);
  }, [current, playback.seq, playback.player]);
  if (!steps.length) return null;
  const inPage = current - start;
  const focus = inPage >= 0 && inPage < size ? inPage : 0;
  return (
    <div className="flow" onFocus={playback.player.pause}>
      <h3>{title}</h3>
      <PageButtons
        title={title}
        playing={playback.playing}
        start={start}
        size={size}
        total={steps.length}
        onChange={setStart}
      />
      <ol aria-label={title} ref={list} start={start + 1}>
        {steps.slice(start, start + size).map((step, i) => (
          <li key={step.seq}>
            <button
              aria-current={step.seq === playback.seq ? "step" : inPage === i || undefined}
              tabIndex={i === focus ? 0 : -1}
              onClick={() => seek(step.seq)}
              onKeyDown={(event) => moveListFocus(list.current, event, i)}
            >
              <span aria-hidden="true">{start + i + 1}</span>
              <bdi>{describe(step)}</bdi>
              <small>
                {inPage === i && (
                  <strong>{step.seq === playback.seq ? "현재" : "현재 호출"}</strong>
                )}
                #{step.call.callId} · {step.seq}단계
              </small>
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}
