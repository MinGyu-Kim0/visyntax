import type { TraceEvent } from "./trace";

type Entry = Extract<TraceEvent, { kind: "call" }>;
type Definition = { nodeId: string; label: string };
export type ObservedCall = Entry & { parentLine: number | null; definition?: Definition };

export interface StackFrame {
  readonly call: ObservedCall;
  readonly parent: StackFrame | null;
  readonly depth: number;
  readonly lastLine: number | null;
}

export interface PlaybackStep {
  event: TraceEvent | null;
  frame: StackFrame | null;
  line: number | null;
}

export function createTimeline(
  events: readonly TraceEvent[],
  resolve?: (entry: Entry) => Definition | undefined,
) {
  const calls: ObservedCall[] = [];
  // 진입 시점의 스택에 미래의 종료 정보를 쓰지 않고, 관측한 종료만 별도로 찾는다.
  const exits = new Map<number, Extract<TraceEvent, { kind: "return" }>>();
  const steps: PlaybackStep[] = [{ event: null, frame: null, line: null }];

  // TraceOrder가 검증한 순서다. 바뀐 최상단만 만들고 이전 단계의 부모를 공유한다.
  for (const event of events) {
    let frame = steps.at(-1)!.frame;
    if (event.kind === "call") {
      const call: ObservedCall = { ...event, parentLine: frame?.lastLine ?? null };
      const definition = resolve?.(event);
      if (definition) call.definition = definition;
      calls.push(call);
      frame = { call, parent: frame, depth: (frame?.depth ?? 0) + 1, lastLine: null };
    } else if (event.kind === "line") {
      frame = { ...frame!, lastLine: event.line };
    } else if (event.kind === "return") {
      exits.set(event.callId, event);
      frame = frame!.parent;
    }
    // 예외는 처리될 수 있다. 프레임 종료에서만 호출자의 직전 관측 행으로 복귀한다.
    const line = event.kind === "return" ? (frame?.lastLine ?? null) : event.line;
    steps.push({ event, frame, line });
  }
  return { calls, steps, exits };
}

export type Timeline = ReturnType<typeof createTimeline>;

export interface FlowStep {
  kind: "call" | "return";
  seq: number;
  call: ObservedCall;
}

export function* callSteps(timeline: Timeline): Generator<FlowStep> {
  for (const { event } of timeline.steps) {
    if (event?.kind !== "call" && event?.kind !== "return") continue;
    yield { kind: event.kind, seq: event.seq, call: timeline.calls[event.callId - 1]! };
  }
}

export type SequenceArrow = FlowStep & { parent: ObservedCall };

export function indexSequence(timeline: Timeline) {
  const arrows: SequenceArrow[] = [];
  for (const step of callSteps(timeline)) {
    const id = step.call.parentCallId;
    if (id !== null) arrows.push({ ...step, parent: timeline.calls[id - 1]! });
  }

  // 긴 기록도 한 번만 훑고, 임의의 단계로 이동할 때 직전 화살표를 바로 찾는다.
  let last = -1;
  const positions = timeline.steps.map((_, seq) => {
    if (arrows[last + 1]?.seq === seq) last++;
    return last;
  });

  function at(seq: number) {
    const index = positions[seq] ?? -1;
    const arrow = arrows[index];
    let current: "transfer" | "inside" | undefined;
    if (arrow?.seq === seq) current = "transfer";
    else if (arrow?.kind === "call" && arrow.call === timeline.steps[seq]?.frame?.call)
      current = "inside";
    return { index, current };
  }
  return { arrows, at };
}
