import { isUtf8 } from "node:buffer";
import { StringDecoder } from "node:string_decoder";
import { maxEvents, maxOutputBytes, type RunResult, type StopReason } from "../shared/recording";
import { TraceReader } from "./trace";

type Stream = "stdout" | "stderr" | "trace";
const maxPacketBytes = 4096;

export class RecordCollector {
  private readonly trace: TraceReader;
  private readonly pending = Buffer.alloc(maxPacketBytes);
  private size = 0;
  private readonly decoders = { stdout: new StringDecoder(), stderr: new StringDecoder() };
  private readonly output = { stdout: "", stderr: "" };
  private remaining = maxOutputBytes;
  reason: StopReason | undefined;

  constructor(requestId: number, lineCount: number) {
    this.trace = new TraceReader(requestId, lineCount);
  }

  read(stream: Stream, chunk: Buffer) {
    if (this.reason) return;
    if (stream === "trace") return this.readTrace(chunk);
    const bytes = chunk.subarray(0, this.remaining);
    this.output[stream] += this.decoders[stream].write(bytes);
    this.remaining -= bytes.length;
    if (!this.remaining) this.reason = "outputLimit";
  }

  private readTrace(chunk: Buffer) {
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
      if (this.trace.events.length >= maxEvents) {
        this.reason = "eventLimit";
        return;
      }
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
    const end = this.trace.resultOnClose();
    if (end?.status === "exception") return end;
    if (code !== 0) return { status: "failed" };
    return end ?? { status: "interrupted" };
  }

  private text(stream: "stdout" | "stderr") {
    // 강제로 멈춘 경우에는 한도에서 잘린 마지막 문자를 표시하지 않는다.
    return this.output[stream] + (this.reason ? "" : this.decoders[stream].end());
  }

  finish(code: number | null): RunResult {
    return {
      outcome: this.outcome(code),
      events: this.trace.events,
      stdout: this.text("stdout"),
      stderr: this.text("stderr"),
    };
  }
}
