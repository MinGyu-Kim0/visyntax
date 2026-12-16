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
  columns?: 2 | 3;
  describe(step: FlowStep): string;
}

const size = 10;

export function FlowList({ title, steps, playback, seek, describe, columns = 3 }: FlowProps) {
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
  const page = steps.slice(start, start + size);
  const width = Math.min(columns, page.length);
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
      <ol aria-label={title} ref={list} start={start + 1} data-columns={width}>
        {page.map((step, i) => {
          // 문서와 키보드 순서는 시간순 그대로 두고, 짝수 줄만 반대쪽에서 잇는다.
          const offset = i % width;
          const reverse = Math.floor(i / width) % 2 === 1;
          const column = reverse ? width - offset : offset + 1;
          const next = offset === width - 1 ? "down" : reverse ? "left" : "right";
          return (
            <li
              key={step.seq}
              data-column={column}
              data-next={i < page.length - 1 ? next : undefined}
              data-kind={step.kind}
            >
              <button
                aria-current={step.seq === playback.seq ? "step" : inPage === i || undefined}
                tabIndex={i === focus ? 0 : -1}
                onClick={() => seek(step.seq)}
                onKeyDown={(event) => moveListFocus(list.current, event, i)}
              >
                <span aria-hidden="true">
                  {inPage === i && (step.seq === playback.seq ? "현재 " : "현재 호출 ")}
                  {start + i + 1}
                </span>
                <bdi>{describe(step)}</bdi>
                <small>#{step.call.callId} · {step.seq}단계</small>
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
