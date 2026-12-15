import type { StackFrame } from "../shared/playback";
import { speeds } from "./player";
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
            <code>
              <bdi>{callName(call)}</bdi>
            </code>
            {call.parentLine !== null && <small>직전 {call.parentLine + 1}행</small>}
          </li>
        ))}
      </ol>
    </>
  );
}

function Controls({ playback }: { playback: Playback }) {
  const { player, seq, playing, speed } = playback;
  const { total, seek } = player;
  return (
    <>
      <div className="transport">
        <button disabled={seq === 0} onClick={() => seek(seq - 1)}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M2 2h2v12H2zM13 2v12L5 8z" />
          </svg>
          이전
        </button>
        <button
          className="select"
          disabled={playback.stale || seq === total}
          onClick={playing ? player.pause : player.play}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d={playing ? "M3 2h4v12H3zM9 2h4v12H9z" : "M3 2l10 6-10 6z"} />
          </svg>
          {playing ? "일시정지" : "재생"}
        </button>
        <button disabled={seq === 0 && !playing} onClick={() => seek(0)}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3 3h10v10H3z" />
          </svg>
          정지
        </button>
        <button disabled={seq === total} onClick={() => seek(seq + 1)}>
          다음
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M12 2h2v12h-2zM3 2v12l8-6z" />
          </svg>
        </button>
        <label>
          배속
          <select
            disabled={playback.stale}
            value={speed}
            onChange={(event) => {
              const next = speeds.find((value) => value === Number(event.currentTarget.value));
              if (next) player.setSpeed(next);
            }}
          >
            {speeds.map((value) => (
              <option value={value} key={value}>
                {value}×
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="timeline">
        <input
          ref={playback.sliderRef}
          type="range"
          aria-label="재생 단계"
          min={0}
          max={total}
          value={seq}
          onChange={(event) => seek(event.currentTarget.valueAsNumber)}
        />
        <span>
          {seq} / {total}단계
        </span>
      </label>
    </>
  );
}

export function PlaybackView({ playback }: { playback: Playback }) {
  const { step } = playback;
  return (
    <section className="playback" aria-label="기록 재생">
      <Controls playback={playback} />
      <div className="step-summary">
        {step.line !== null && <strong>현재 {step.line + 1}행</strong>}
        <span>{describeEvent(playback)}</span>
        {playback.code !== null && (
          <>
            <button onClick={playback.selectStep}>현재 단계로 이동</button>
            <pre>
              <code>{playback.code}</code>
            </pre>
          </>
        )}
      </div>
      <CallStack top={step.frame} />
    </section>
  );
}
