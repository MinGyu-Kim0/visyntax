import { useMemo, useState } from "react";
import type { TraceEvent } from "../shared/trace";

const pageSize = 50;
type Call = Extract<TraceEvent, { kind: "call" }>;

function name(call: Call) {
  if (call.frame === "module") return "파일 최상위";
  if (call.frame === "class") return call.name + " 클래스 본문";
  return call.name;
}

function detail(event: TraceEvent, calls: Call[]) {
  switch (event.kind) {
    case "call":
      if (event.parentCallId === null) return "파일 시작";
      return "부모 #" + event.parentCallId + " " + name(calls[event.parentCallId - 1]!);
    case "exception":
      return "예외 · " + event.name;
    case "line":
      return "줄 실행 전";
    case "return":
      return "프레임 종료";
  }
}

export function TraceList({ events }: { events: TraceEvent[] }) {
  const [all, setAll] = useState(false);
  const [start, setStart] = useState(0);
  // 메시지 검증에서 호출 ID가 1부터 진입 순서대로 부여됐는지 확인했다.
  const calls = useMemo(() => events.filter((event) => event.kind === "call"), [events]);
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
              <code>{name(calls[event.callId - 1]!)}</code>
              <small>{detail(event, calls)}</small>
            </div>
            <div className="position">
              {event.line !== null && <span>{event.line + 1}행</span>}
              <small>{event.seq}단계</small>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
