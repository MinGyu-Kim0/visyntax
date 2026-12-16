import * as v from "valibot";
import { envelope } from "../shared/messages";
import { traceEvent, traceEnd, TraceOrder, type TraceEvent, type TraceEnd } from "../shared/trace";

const packet = v.union([
  v.strictObject({ ...envelope, event: traceEvent }),
  v.strictObject({ ...envelope, moduleReturned: v.literal(true) }),
  v.strictObject({ ...envelope, end: traceEnd }),
]);

export class TraceReader {
  readonly events: TraceEvent[] = [];
  end: TraceEnd | undefined;
  private moduleReturned = false;
  private readonly order = new TraceOrder();
  private readonly requestId: number;
  private readonly lineCount: number;

  constructor(requestId: number, lineCount: number) {
    this.requestId = requestId;
    this.lineCount = lineCount;
  }

  resultOnClose(): TraceEnd | undefined {
    if (this.end) return this.end;
    // Node.js의 본문 반환 뒤에도 발생한 예외나 끝나지 않은 호출을 먼저 확인한다.
    if (!this.moduleReturned || !this.order.canEnd("complete")) return;
    const deferred = this.order.canEnd("deferredCallbacks");
    return { status: deferred ? "deferredCallbacks" : "complete" };
  }

  accept(input: unknown) {
    if (this.end) return false;
    const parsed = v.safeParse(packet, input);
    if (!parsed.success || parsed.output.requestId !== this.requestId) return false;
    const message = parsed.output;
    if ("event" in message) {
      const event = message.event;
      if (event.line !== null && event.line >= this.lineCount) return false;
      if (
        event.kind === "return" &&
        event.returnedFunction &&
        event.returnedFunction.line >= this.lineCount
      )
        return false;
      if (!this.order.append(event)) return false;
      this.events.push(event);
    } else if ("moduleReturned" in message) {
      const last = this.events.at(-1);
      if (this.moduleReturned || last?.kind !== "return" || last.callId !== 1) return false;
      this.moduleReturned = true;
    } else {
      const { end } = message;
      if (this.moduleReturned && end.status !== "exception") return false;
      if (!this.order.canEnd(end.status)) return false;
      if (end.status === "exception" && end.line !== null && end.line >= this.lineCount)
        return false;
      this.end = end;
    }
    return true;
  }
}
