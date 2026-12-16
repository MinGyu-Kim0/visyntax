import * as v from "valibot";
import { offset, positiveId } from "./messages";

const name = v.pipe(v.string(), v.minLength(1), v.maxLength(240));
const line = v.nullable(offset);
const common = { seq: positiveId, callId: positiveId, line };

export const traceEvent = v.variant("kind", [
  v.strictObject({
    ...common,
    kind: v.literal("call"),
    frame: v.picklist(["module", "class", "function"]),
    name,
    parentCallId: v.nullable(positiveId),
  }),
  v.strictObject({ ...common, kind: v.literal("line") }),
  v.strictObject({
    ...common,
    kind: v.literal("return"),
    returnedFunction: v.optional(v.strictObject({ name, line: offset })),
  }),
  v.strictObject({ ...common, kind: v.literal("exception"), name }),
]);

export const traceEnd = v.variant("status", [
  v.strictObject({ status: v.literal("complete") }),
  v.strictObject({ status: v.literal("pendingFinalizers") }),
  v.strictObject({ status: v.literal("exception"), name, line }),
  v.strictObject({ status: v.literal("interrupted") }),
  v.strictObject({ status: v.literal("unsupportedAsync") }),
  v.strictObject({ status: v.literal("unsupportedTypeScript") }),
  v.strictObject({ status: v.literal("unsupportedRuntime") }),
  v.strictObject({ status: v.literal("deferredCallbacks") }),
]);

export type TraceEvent = v.InferOutput<typeof traceEvent>;
export type TraceEnd = v.InferOutput<typeof traceEnd>;

export function rejectedBeforeRun(status: string) {
  return (
    status === "unsupportedAsync" ||
    status === "unsupportedTypeScript" ||
    status === "unsupportedRuntime"
  );
}

export class TraceOrder {
  private readonly stack: number[] = [];
  private calls = 0;
  private seq = 0;
  private deferred = false;

  canEnd(status: string) {
    if (rejectedBeforeRun(status)) return this.seq === 0;
    if (status === "deferredCallbacks") return this.deferred && this.stack.length === 0;
    if (status === "complete" || status === "pendingFinalizers")
      return this.calls > 0 && this.stack.length === 0;
    return true;
  }

  append(event: TraceEvent) {
    if (event.seq !== this.seq + 1) return false;
    const parent = this.stack.at(-1) ?? null;
    if (event.kind === "call") {
      if (event.callId !== this.calls + 1 || event.parentCallId !== parent) return false;
      // 파일 본문이 반환된 뒤의 종료 콜백도 관측한 부모가 없다.
      if ((event.frame === "module") !== (this.calls === 0)) return false;
      if (event.frame === "module" && event.name !== "<module>") return false;
      if (parent === null && this.calls !== 0) this.deferred = true;
      this.stack.push(event.callId);
      this.calls++;
    } else {
      if (event.callId !== parent) return false;
      if (event.kind === "return") this.stack.pop();
    }
    this.seq++;
    return true;
  }
}
