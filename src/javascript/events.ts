import type { TraceEvent } from "../shared/trace";

export function createEvents(emit: (event: TraceEvent) => void) {
  let seq = 0;
  let nextId = 0;
  const stack: { callId: number; line: number | null }[] = [];

  function enter(name: string, line: number | null) {
    const parentCallId = stack.at(-1)?.callId ?? null;
    const callId = ++nextId;
    stack.push({ callId, line: null });
    emit({
      kind: "call", seq: ++seq, callId, parentCallId, name, line,
      frame: callId === 1 ? "module" : "function",
    });
  }

  function step(line: number) {
    const frame = stack.at(-1)!;
    frame.line = line;
    emit({ kind: "line", seq: ++seq, line, callId: frame.callId });
  }

  function leave() {
    const { callId, line } = stack.pop()!;
    emit({ kind: "return", seq: ++seq, callId, line });
  }

  return { enter, step, leave };
}
