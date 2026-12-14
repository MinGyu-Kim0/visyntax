import type { TraceEnd, TraceEvent } from "./trace";

export const maxEvents = 10000;
export const maxOutputBytes = 1024 * 1024;
export type StopReason =
  | "invalidTrace"
  | "failed"
  | "eventLimit"
  | "outputLimit"
  | "noInterpreter"
  | "stopped"
  | "timeout";

export interface RunResult {
  outcome: TraceEnd | { status: StopReason };
  events: TraceEvent[];
  stdout: string;
  stderr: string;
}
