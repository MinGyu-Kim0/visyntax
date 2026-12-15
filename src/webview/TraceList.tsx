import { useState } from "react";
import type { ObservedCall } from "../shared/playback";
import type { TraceEvent } from "../shared/trace";
import { callName, detail } from "./traceLabels";

const pageSize = 50;

interface TraceListProps {
  events: TraceEvent[];
  calls: ObservedCall[];
}

export function TraceList({ events, calls }: TraceListProps) {
  const [all, setAll] = useState(false);
  const [start, setStart] = useState(0);
  // 메시지 검증에서 호출 ID가 1부터 진입 순서대로 부여됐는지 확인했다.
  const items = all ? events : calls;
  const page = items.slice(start, start + pageSize);
  const title = all ? "관측한 단계" : "관측한 호출";
  return (
    <section className="trace">
      <header>
        <h3>{title}</h3>
        <label>
          <input
            type="checkbox"
            checked={all}
            onChange={(event) => {
              setStart(0);
              setAll(event.currentTarget.checked);
            }}
          />
          모든 단계
        </label>
      </header>
      {items.length > pageSize && (
        <div className="pages">
          <button disabled={!start} onClick={() => setStart(start - pageSize)}>
            이전 {pageSize}개
          </button>
          <span role="status">
            {start + 1}–{start + page.length} / {items.length.toLocaleString("ko-KR")}
          </span>
          <button
            disabled={start + pageSize >= items.length}
            onClick={() => setStart(start + pageSize)}
          >
            다음 {pageSize}개
          </button>
        </div>
      )}
      <ol aria-label={title} start={start + 1}>
        {page.map((event) => (
          <li key={event.seq}>
            <span className="call-id">#{event.callId}</span>
            <div>
              <code>{callName(calls[event.callId - 1]!)}</code>
              <small>{detail(event, calls)}</small>
            </div>
            <div className="position">
              {event.line !== null && (
                <span>
                  {event.kind === "call" && "진입 "}
                  {event.line + 1}행
                </span>
              )}
              <small>{event.seq}단계</small>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
