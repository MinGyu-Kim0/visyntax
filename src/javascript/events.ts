import { getCallSites, type CallSiteObject } from "node:util";
import type { TraceEvent } from "../shared/trace";

export function createEvents(
  emit: (event: TraceEvent) => void,
  originalLine: (site: CallSiteObject) => number | null,
) {
  let seq = 0;
  let nextId = 0;
  const stack: { callId: number; line: number | null }[] = [];

  function enter(name: string, line: number | null) {
    const parent = stack.at(-1);
    if (parent) {
      // 현재 훅, 관측한 함수, 그 함수를 실제로 부른 위치 순이다.
      // 다른 파일의 콜백이면 이전 문장을 복귀 위치로 남기지 않는다.
      const [, callee, caller] = getCallSites(3, { sourceMap: false });
      const site = caller && caller.scriptId === callee?.scriptId ? originalLine(caller) : null;
      if (site !== parent.line) step(site);
    }
    const parentCallId = parent?.callId ?? null;
    const callId = ++nextId;
    stack.push({ callId, line: null });
    emit({
      kind: "call", seq: ++seq, callId, parentCallId, name, line,
      frame: callId === 1 ? "module" : "function",
    });
  }

  function step(line: number | null) {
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
