import { useState } from "react";
import type { StackFrame } from "../shared/playback";
import { PageButtons } from "./PageButtons";
import { callName } from "./traceLabels";

function Frame({ frame, current = false }: { frame: StackFrame; current?: boolean }) {
  const { call, parent } = frame;
  return (
    <li className="frame" data-current={current || undefined}>
      <span>{current ? "현재" : parent ? "대기" : "시작"}</span>
      <span>#{call.callId}</span>
      <code>
        <bdi>{callName(call)}</bdi>
      </code>
      {call.parentLine !== null && <small>직전 {call.parentLine + 1}행</small>}
    </li>
  );
}

const pageSize = 10;

function WaitingCalls({ frames, pause }: { frames: StackFrame[]; pause(): void }) {
  const [start, setStart] = useState<number | null>(null);
  return (
    <li className="waiting">
      <button
        aria-expanded={start !== null}
        onClick={() => {
          pause();
          setStart(start === null ? 0 : null);
        }}
      >
        대기 호출 {frames.length.toLocaleString("ko-KR")}개 {start === null ? "펼치기" : "접기"}
      </button>
      {start !== null && (
        <>
          <PageButtons
            title="대기 호출"
            start={start}
            size={pageSize}
            total={frames.length}
            onChange={setStart}
          />
          <ol aria-label="대기 호출">
            {frames.slice(start, start + pageSize).map((frame) => (
              <Frame key={frame.call.callId} frame={frame} />
            ))}
          </ol>
        </>
      )}
    </li>
  );
}

export function CallStack({ top, pause }: { top: StackFrame | null; pause(): void }) {
  const frames: StackFrame[] = [];
  for (let frame = top; frame; frame = frame.parent) frames.push(frame);
  const root = frames.at(-1);
  return (
    <>
      <header>
        <h3>호출 스택</h3>
        <span>깊이 {frames.length}</span>
      </header>
      <ol className="stack" aria-label="호출 스택">
        {frames.slice(0, 4).map((frame, index) => (
          <Frame key={frame.call.callId} frame={frame} current={index === 0} />
        ))}
        {top && frames.length > 5 && (
          <WaitingCalls key={top.call.callId} frames={frames.slice(4, -1)} pause={pause} />
        )}
        {root && frames.length > 4 && <Frame frame={root} />}
      </ol>
    </>
  );
}
