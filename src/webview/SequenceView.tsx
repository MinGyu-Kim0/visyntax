import { useLayoutEffect, useMemo, useState } from "react";
import { indexSequence, type ObservedCall, type SequenceArrow } from "../shared/playback";
import { focusNeighbor } from "./focusNeighbor";
import { PageButtons } from "./PageButtons";
import { callName } from "./traceLabels";
import type { Playback } from "./usePlayback";

const size = 6;

function describe({ kind, parent, call, seq }: SequenceArrow) {
  const caller = callName(parent) + " #" + parent.callId;
  const child = callName(call) + " #" + call.callId;
  const line = call.parentLine === null ? "" : " " + (call.parentLine + 1) + "행";
  const direction = kind === "call"
    ? caller + line + "에서 " + child + " 진입"
    : child + " 종료 · " + caller + line + " 복귀";
  return seq + "단계 · " + direction;
}

function Endpoint({ call }: { call: ObservedCall }) {
  return (
    <span className="endpoint">
      <code>
        <bdi>{callName(call)}</bdi>
      </code>
      <small>#{call.callId}</small>
    </span>
  );
}

export function SequenceView({ playback }: { playback: Playback }) {
  const { timeline, seq, player, playing, sliderRef } = playback;
  const sequence = useMemo(() => timeline && indexSequence(timeline), [timeline]);
  const [start, setStart] = useState(0);
  const { index, current } = sequence?.at(seq) ?? { index: -1 };
  useLayoutEffect(() => {
    setStart(Math.floor(Math.max(0, index) / size) * size);
  }, [index, seq, sequence]);
  if (!sequence?.arrows.length) return null;
  const focus = index >= start && index < start + size ? index : start;
  return (
    <section className="sequence" aria-label="호출과 복귀" onFocus={player.pause}>
      <header>
        <h3>호출과 복귀</h3>
        <span>실행 순서 ↓</span>
      </header>
      <PageButtons
        title="호출과 복귀"
        playing={playing}
        start={start}
        size={size}
        total={sequence.arrows.length}
        onChange={setStart}
      />
      <div
        role="toolbar"
        aria-orientation="vertical"
        aria-label="화살표로 재생 단계 이동"
        onKeyDown={focusNeighbor}
      >
        {sequence.arrows.slice(start, start + size).map((arrow, i) => {
          const { parent, call, kind } = arrow;
          const active = start + i === index && current;
          const entering = kind === "call";
          const line = call.parentLine === null ? "" : call.parentLine + 1 + (entering ? "행에서 " : "행으로 ");
          return (
            <button
              key={arrow.seq}
              data-kind={kind}
              aria-label={describe(arrow)}
              aria-current={active === "transfer" ? "step" : active ? true : undefined}
              tabIndex={start + i === focus ? 0 : -1}
              onClick={() => {
                player.seek(arrow.seq);
                sliderRef.current?.focus();
              }}
            >
              <Endpoint call={parent} />
              <span className="transfer">
                <span>
                  {line}
                  {entering ? "진입" : "복귀"}
                </span>
                <span className="arrow" aria-hidden="true" />
                <small>
                  {active && <strong>{active === "transfer" ? "현재 " : "실행 중 "}</strong>}
                  {arrow.seq}단계
                </small>
              </span>
              <Endpoint call={call} />
            </button>
          );
        })}
      </div>
    </section>
  );
}
