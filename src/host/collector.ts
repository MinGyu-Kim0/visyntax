import { isUtf8 } from "node:buffer";
import { StringDecoder } from "node:string_decoder";
import type { RunResult, StopReason } from "../shared/recording";
import { TraceReader } from "./trace";

type Stream = "stdout" | "stderr" | "trace";
const maxPacketBytes = 4096;

export class RecordCollector {
  private readonly trace: TraceReader;
  private readonly pending = Buffer.alloc(maxPacketBytes);
  private size = 0;
  private readonly decoders = { stdout: new StringDecoder(), stderr: new StringDecoder() };
  private readonly output = { stdout: "", stderr: "" };
  reason: StopReason | undefined;

  constructor(requestId: number, lineCount: number) {
    this.trace = new TraceReader(requestId, lineCount);
  }

  read(stream: Stream, chunk: Buffer) {
    if (this.reason) return;
    if (stream !== "trace") {
      this.output[stream] += this.decoders[stream].write(chunk);
      return;
    }
    for (let start = 0; start < chunk.length;) {
      const newline = chunk.indexOf(10, start);
      const end = newline < 0 ? chunk.length : newline;
      if (end - start > this.pending.length - this.size) {
        this.reason = "invalidTrace";
        return;
      }
      this.size += chunk.copy(this.pending, this.size, start, end);
      if (newline < 0) return;
      if (!this.acceptLine()) {
        this.reason = "invalidTrace";
        return;
      }
      this.size = 0;
      start = end + 1;
    }
  }

  private acceptLine() {
    const bytes = this.pending.subarray(0, this.size);
    try {
      return isUtf8(bytes) && this.trace.accept(JSON.parse(bytes.toString()));
    } catch {
      return false;
    }
  }

  private outcome(code: number | null): RunResult["outcome"] {
    if (this.reason) return { status: this.reason };
    if (this.size) return { status: "invalidTrace" };
    const { end } = this.trace;
    if (end?.status === "exception") return end;
    if (code !== 0) return { status: "failed" };
    return end ?? { status: "interrupted" };
  }

  finish(code: number | null): RunResult {
    return {
      outcome: this.outcome(code),
      events: this.trace.events,
      stdout: this.output.stdout + this.decoders.stdout.end(),
      stderr: this.output.stderr + this.decoders.stderr.end(),
    };
  }
}
