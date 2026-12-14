import * as v from "valibot";
import { envelope, positiveId } from "./messages";
import { traceEnd, traceEvent, TraceOrder } from "./trace";

export const maxEvents = 10000;
export const maxOutputBytes = 1024 * 1024;
const stopReason = v.picklist([
  "invalidTrace",
  "failed",
  "eventLimit",
  "outputLimit",
  "noInterpreter",
  "stopped",
  "timeout",
]);
const output = v.pipe(v.string(), v.maxLength(maxOutputBytes));
const result = v.strictObject({
  outcome: v.union([traceEnd, v.strictObject({ status: stopReason })]),
  events: v.pipe(v.array(traceEvent), v.maxLength(maxEvents)),
  stdout: output,
  stderr: output,
});
const run = {
  runId: positiveId,
  fileName: v.pipe(v.string(), v.minLength(1), v.maxLength(1024)),
  stale: v.boolean(),
};
const active = v.strictObject({
  ...run,
  phase: v.picklist(["confirming", "recording", "stopping"]),
});
const recorded = v.pipe(
  v.strictObject({ ...run, ...result.entries }),
  v.check(({ events, outcome, stdout, stderr }) => {
    if (stdout.length + stderr.length > maxOutputBytes) return false;
    const order = new TraceOrder();
    return (
      events.every((event) => order.append(event)) &&
      (outcome.status !== "complete" || order.complete)
    );
  }),
);
const message = v.strictObject({
  ...envelope,
  type: v.literal("recording"),
  active: v.nullable(active),
  record: v.nullable(recorded),
  blocked: v.nullable(v.picklist(["missing", "dirty", "untrusted", "noInterpreter", "notReady"])),
  notice: v.nullable(v.picklist(["changed", "cancelled", "failed"])),
});

export type StopReason = v.InferOutput<typeof stopReason>;
export type RunResult = v.InferOutput<typeof result>;
export type RecordingMessage = v.InferOutput<typeof message>;
export type RecordedRun = v.InferOutput<typeof recorded>;
export type ActiveRun = v.InferOutput<typeof active>;

export function readRecording(input: unknown): RecordingMessage | undefined {
  const parsed = v.safeParse(message, input);
  return parsed.success ? parsed.output : undefined;
}
