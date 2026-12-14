import type { TraceEnd, TraceEvent } from "./trace";

export type StopReason = "invalidTrace" | "failed";

export interface RunResult {
  outcome: TraceEnd | { status: StopReason };
  events: TraceEvent[];
  stdout: string;
  stderr: string;
}
