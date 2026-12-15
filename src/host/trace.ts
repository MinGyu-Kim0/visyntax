import * as v from "valibot";
import { envelope } from "../shared/messages";
import { traceEvent, traceEnd, TraceOrder, type TraceEvent, type TraceEnd } from "../shared/trace";

const packet = v.union([
  v.strictObject({ ...envelope, event: traceEvent }),
  v.strictObject({ ...envelope, end: traceEnd }),
]);

export class TraceReader {
  readonly events: TraceEvent[] = [];
  end: TraceEnd | undefined;
  private readonly order = new TraceOrder();
  private readonly requestId: number;
  private readonly lineCount: number;

  constructor(requestId: number, lineCount: number) {
    this.requestId = requestId;
    this.lineCount = lineCount;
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
    } else {
      const { end } = message;
      if (!this.order.canEnd(end.status)) return false;
      if (end.status === "exception" && end.line !== null && end.line >= this.lineCount)
        return false;
      this.end = end;
    }
    return true;
  }
}
