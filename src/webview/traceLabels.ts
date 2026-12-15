import type { ObservedCall } from "../shared/playback";
import type { TraceEvent } from "../shared/trace";
import type { Playback } from "./usePlayback";

export function callName(call: ObservedCall) {
  if (call.frame === "module") return "파일 최상위";
  if (call.frame === "class") return call.name + " 클래스 본문";
  return call.definition?.label ?? call.name;
}

export function detail(event: TraceEvent, calls: ObservedCall[]) {
  switch (event.kind) {
    case "call": {
      if (event.parentCallId === null)
        return event.frame === "module" ? "파일 시작" : "파일 본문 종료 후 호출";
      const { parentLine } = calls[event.callId - 1]!;
      const parent = callName(calls[event.parentCallId - 1]!);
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

export function describeReturn(name: string, parent?: ObservedCall) {
  return name + " 종료" + (parent ? " · " + callName(parent) + " 복귀" : "");
}

export function describeEvent({ step, calls }: Playback) {
  const { event, frame } = step;
  if (!event) return "첫 단계 전입니다.";
  const name = "#" + event.callId + " " + callName(calls[event.callId - 1]!);
  switch (event.kind) {
    case "call":
      return name + " 진입";
    case "line":
      return name + " · 줄 실행 전";
    case "exception":
      return name + " · 예외 " + event.name;
    case "return":
      return describeReturn(name, frame?.call);
  }
}
