import { useRef } from "react";
import type { FlowStep } from "../shared/playback";
import { moveListFocus } from "./moveListFocus";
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

export function FlowList({ title, steps, playback, seek, describe }: FlowProps) {
  const list = useRef<HTMLOListElement>(null);
  if (!steps.length) return null;
  const exact = steps.findIndex((step) => step.seq === playback.seq);
  const current =
    exact >= 0
      ? exact
      : steps.findIndex((step) => step.kind === "call" && step.call === playback.step.frame?.call);
  return (
    <div className="flow" onFocus={playback.player.pause}>
      <h3>{title}</h3>
      <ol aria-label={title} ref={list}>
        {steps.map((step, i) => (
          <li key={step.seq}>
            <button
              aria-current={exact === i ? "step" : current === i || undefined}
              tabIndex={i === Math.max(0, current) ? 0 : -1}
              onClick={() => seek(step.seq)}
              onKeyDown={(event) => moveListFocus(list.current, event, i)}
            >
              <span aria-hidden="true">{i + 1}</span>
              <bdi>{describe(step)}</bdi>
              <small>
                #{step.call.callId} · {step.seq}단계
              </small>
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}
