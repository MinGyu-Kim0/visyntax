import { getCallSites, types, type CallSiteObject } from "node:util";
import { previewText } from "../shared/messages";
import type { TraceEvent } from "../shared/trace";

type Failure = { error: unknown; line: number | null; observedBy?: number };

// 사용자가 던진 객체의 getter나 toString을 기록 때문에 호출하지 않는다.
function describeError(error: unknown) {
  if (!types.isNativeError(error)) return { name: "throw", message: "" };
  const prototype = Object.getPrototypeOf(error);
  const type = prototype && !types.isProxy(prototype)
    ? Object.getOwnPropertyDescriptor(prototype, "name")?.value : undefined;
  const name = Object.getOwnPropertyDescriptor(error, "name")?.value ?? type;
  const message = Object.getOwnPropertyDescriptor(error, "message")?.value;
  return {
    name: typeof name === "string" && name ? previewText(name) : "Error",
    message: typeof message === "string" ? message : "",
  };
}

export function createEvents(
  emit: (event: TraceEvent) => void,
  originalLine: (site: CallSiteObject) => number | null,
) {
  let seq = 0;
  let nextId = 0;
  // 같은 예외가 연속해서 스택을 빠져나갈 때는 가장 안쪽의 행을 보존한다.
  let origin: Failure | undefined;
  const stack: { callId: number; line: number | null }[] = [];

  function enter(name: string, line: number | null) {
    origin = undefined;
    const parent = stack.at(-1);
    if (parent) {
      // 현재 훅, 관측한 함수, 그 함수를 실제로 부른 위치 순이다.
      // 다른 파일의 콜백이면 이전 문장을 복귀 위치로 남기지 않는다.
      const [, callee, caller] = getCallSites(3, { sourceMap: false });
      // scriptId를 제공하지 않는 버전에서도 다른 파일의 행은 제외한다.
      const sameSource = caller?.scriptName && caller.scriptName === callee?.scriptName &&
        caller.scriptId === callee.scriptId;
      const site = sameSource ? originalLine(caller) : null;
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
    origin = undefined;
    const frame = stack.at(-1)!;
    frame.line = line;
    emit({ kind: "line", seq: ++seq, line, callId: frame.callId });
  }

  function leave() {
    const { callId, line } = stack.pop()!;
    emit({ kind: "return", seq: ++seq, callId, line });
  }

  function exception(error: unknown) {
    const { name, message } = describeError(error);
    const frame = stack.at(-1);
    const line = frame?.line ?? null;
    if (!origin || !Object.is(origin.error, error)) origin = { error, line };
    if (frame && origin.observedBy !== frame.callId) {
      origin.observedBy = frame.callId;
      emit({ kind: "exception", seq: ++seq, callId: frame.callId, line, name });
    }
    return { name, message, line: origin.line };
  }

  function suspendException() {
    const pending = origin;
    origin = undefined;
    return () => {
      origin = pending;
    };
  }

  return { enter, step, leave, exception, suspendException };
}
