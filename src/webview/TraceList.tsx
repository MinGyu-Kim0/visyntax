import { useMemo, useState } from "react";
import type { TraceEvent } from "../shared/trace";

const pageSize = 50;
type Call = Extract<TraceEvent, { kind: "call" }>;
type Entry = Call & { parentLine: number | null };

function entries(events: TraceEvent[]) {
  const calls: Entry[] = [];
  const lines = new Map<number, number | null>();
  for (const event of events) {
    if (event.kind === "line") lines.set(event.callId, event.line);
    if (event.kind === "return") lines.delete(event.callId);
    if (event.kind !== "call") continue;
    const parentLine = event.parentCallId === null ? null : (lines.get(event.parentCallId) ?? null);
    calls.push({ ...event, parentLine });
  }
  return calls;
}

function name(call: Call) {
  if (call.frame === "module") return "파일 최상위";
  if (call.frame === "class") return call.name + " 클래스 본문";
  return call.name;
}

function detail(event: TraceEvent, calls: Entry[]) {
  switch (event.kind) {
    case "call": {
      if (event.parentCallId === null)
        return event.frame === "module" ? "파일 시작" : "파일 본문 종료 후 호출";
      const { parentLine } = calls[event.callId - 1]!;
      const parent = name(calls[event.parentCallId - 1]!);
      const position = parentLine === null ? "" : " · 직전 " + (parentLine + 1) + "행";
      return "부모 #" + event.parentCallId + " " + parent + position;
    }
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
  const calls = useMemo(() => entries(events), [events]);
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
