import { useLayoutEffect, useRef } from "react";
import { CallStack } from "./CallStack";
import { speeds } from "./player";
import { callName, describeEvent } from "./traceLabels";
import type { Playback } from "./usePlayback";

function Controls({ playback }: { playback: Playback }) {
  const { player, seq, playing, speed, stale, sliderRef } = playback;
  const { total, seek } = player;
  const controls = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    // 버튼이 비활성화되기 직전의 초점을 이어 가되, 편집기에서 입력 중이면 그대로 둔다.
    if (!document.hasFocus()) return;
    const focused = document.activeElement;
    if (focused?.matches(":disabled") && controls.current?.contains(focused)) {
      sliderRef.current?.focus();
    }
  }, [seq, playing, stale, sliderRef]);
  return (
    <div className="playback-controls" ref={controls}>
      <div className="transport">
        <button disabled={seq === 0} onClick={() => seek(seq - 1)}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M2 2h2v12H2zM13 2v12L5 8z" />
          </svg>
          이전
        </button>
        <button
          className="select"
          disabled={stale || seq === total}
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
      </div>
      <label className="speed">
        배속
        <select
          disabled={stale}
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
      <input
        className="timeline"
        ref={sliderRef}
        type="range"
        aria-label="재생 단계"
        aria-valuetext={`${total}단계 중 ${seq}단계`}
        min={0}
        max={total}
        value={seq}
        onChange={(event) => seek(event.currentTarget.valueAsNumber)}
      />
      <span className="step-count">
        {seq} / {total}단계
      </span>
    </div>
  );
}

export function PlaybackView({ playback }: { playback: Playback }) {
  const { step, seq, playing, stale } = playback;
  const { frame, line } = step;
  const lineLabel = line === null ? null : line + 1 + "행";
  const announcement = [
    stale && "오래된 기록",
    playback.player.total + "단계 중 " + seq + "단계",
    lineLabel,
    frame && callName(frame.call) + " #" + frame.call.callId,
    "호출 깊이 " + (frame?.depth ?? 0),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <section className="playback" aria-label="기록 재생">
      <Controls playback={playback} />
      <div
        className="visually-hidden"
        role="status"
        aria-label="재생 위치 안내"
        aria-live="polite"
        aria-atomic="true"
      >
        {!playing && announcement}
      </div>
      <div className="step-summary">
        {lineLabel && (
          <strong>
            {stale ? "기록 당시" : "현재"} {lineLabel}
          </strong>
        )}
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
      <CallStack top={step.frame} pause={playback.player.pause} />
    </section>
  );
}
