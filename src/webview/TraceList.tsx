import { useLayoutEffect, useRef, useState } from "react";
import { moveListFocus } from "./moveListFocus";
import { PageButtons } from "./PageButtons";
import type { Playback } from "./usePlayback";
import type { TraceEvent } from "../shared/trace";
import { callName, detail } from "./traceLabels";

const pageSize = 50;

interface TraceListProps {
  events: TraceEvent[];
  playback: Playback;
}

export function TraceList({ events, playback }: TraceListProps) {
  const [all, setAll] = useState(false);
  const [start, setStart] = useState(0);
  const list = useRef<HTMLOListElement>(null);
  const { calls, seq, player, sliderRef } = playback;
  // 메시지 검증에서 호출 ID가 1부터 진입 순서대로 부여됐는지 확인했다.
  const items = all ? events : calls;
  const position = all ? seq : (playback.step.frame?.call.callId ?? 0);
  const currentIndex = position - 1;
  // 수동으로 넘긴 묶음은 다음 단계 이동이나 목록 전환까지 유지한다.
  useLayoutEffect(() => {
    setStart(Math.floor(Math.max(0, currentIndex) / pageSize) * pageSize);
  }, [currentIndex, seq, all]);
  const page = items.slice(start, start + pageSize);
  const title = all ? "관측한 단계" : "관측한 호출";
  const currentInPage = currentIndex - start;
  const focusIndex = currentInPage >= 0 && currentInPage < page.length ? currentInPage : 0;

  return (
    <section className="trace" onFocus={player.pause}>
      <header>
        <h3>{title}</h3>
        <label>
          <input
            type="checkbox"
            checked={all}
            onChange={(event) => setAll(event.currentTarget.checked)}
          />
          모든 단계
        </label>
      </header>
      <PageButtons
        title={title}
        playing={playback.playing}
        start={start}
        size={pageSize}
        total={items.length}
        onChange={setStart}
      />
      <ol ref={list} aria-label={title} start={start + 1}>
        {page.map((event, index) => (
          <li key={event.seq}>
            <button
              className="trace-step"
              aria-current={event.seq === seq ? "step" : index === currentInPage || undefined}
              tabIndex={index === focusIndex ? 0 : -1}
              onKeyDown={(e) => moveListFocus(list.current, e, index)}
              onClick={() => {
                player.seek(event.seq);
                sliderRef.current?.focus();
              }}
            >
              <span className="call-id">#{event.callId}</span>
              <span>
                <code>
                  <bdi>{callName(calls[event.callId - 1]!)}</bdi>
                </code>
                <small>{detail(event, calls)}</small>
              </span>
              <span className="position">
                {event.line !== null && (
                  <span>
                    {event.kind === "call" && "진입 "}
                    {event.line + 1}행
                  </span>
                )}
                <small>{event.seq}단계</small>
              </span>
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
}
