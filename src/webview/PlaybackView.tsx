import type { StackFrame } from "../shared/playback";
import { callName, describeEvent } from "./traceLabels";
import type { Playback } from "./usePlayback";

function CallStack({ top }: { top: StackFrame | null }) {
  const frames: StackFrame[] = [];
  for (let frame = top; frame; frame = frame.parent) frames.push(frame);
  return (
    <>
      <header>
        <h3>호출 스택</h3>
        <span>깊이 {frames.length}</span>
      </header>
      <ol className="stack" aria-label="호출 스택">
        {frames.map(({ call, parent }, index) => (
          <li key={call.callId}>
            <span>{index === 0 ? "현재" : parent ? "대기" : "시작"}</span>
            <span>#{call.callId}</span>
            <code><bdi>{callName(call)}</bdi></code>
            {call.parentLine !== null && <small>직전 {call.parentLine + 1}행</small>}
          </li>
        ))}
      </ol>
    </>
  );
}

export function PlaybackView({ playback }: { playback: Playback }) {
  const { player, seq, step } = playback;
  const { total, seek } = player;
  return (
    <section className="playback" aria-label="기록 재생">
      <div className="transport">
        <button disabled={seq === 0} onClick={() => seek(seq - 1)}>이전</button>
        <button disabled={seq === total} onClick={() => seek(seq + 1)}>다음</button>
      </div>
      <label className="timeline">
        <input
          type="range"
          aria-label="재생 단계"
          min={0}
          max={total}
          value={seq}
          onChange={(event) => seek(event.currentTarget.valueAsNumber)}
        />
        <span>{seq} / {total}단계</span>
      </label>
      <div className="step-summary">
        {step.line !== null && <strong>현재 {step.line + 1}행</strong>}
        <span>{describeEvent(playback)}</span>
      </div>
      <CallStack top={step.frame} />
    </section>
  );
}
