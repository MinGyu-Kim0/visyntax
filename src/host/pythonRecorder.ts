import { spawn } from "node:child_process";
import { Readable } from "node:stream";
import { schemaVersion } from "../shared/messages";
import type { RunResult, StopReason } from "../shared/recording";
import type { RunDetails } from "./approval";
import { RecordCollector } from "./collector";

export interface RecordRequest extends RunDetails {
  source: string;
  requestId: number;
  signal: AbortSignal;
}

export type Recorder = (request: RecordRequest) => Promise<RunResult>;

function launch(executable: string, script: string, cwd: string) {
  return spawn(executable, ["-I", "-S", "-B", "-u", "-X", "utf8", script], {
    cwd,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe", "pipe"],
  });
}

export function pythonRecorder(script: string): Recorder {
  return async ({ executable, cwd, source, fileName, requestId }) => {
    const collector = new RecordCollector(requestId, source.split(/\r\n?|\n/).length);
    const input = JSON.stringify({ schemaVersion, requestId, fileName, source });
    return new Promise<RunResult>((resolve) => {
      const child = launch(executable, script, cwd);
      function stop(reason: StopReason) {
        collector.reason ??= reason;
        if (child.pid && !child.killed) child.kill("SIGKILL");
      }
      child.once("close", (code) => resolve(collector.finish(code)));
      child.on("error", (error: NodeJS.ErrnoException) => {
        stop(error.code === "ENOENT" || error.code === "EACCES" ? "noInterpreter" : "failed");
      });
      function listen(stream: Readable, channel: "stdout" | "stderr" | "trace") {
        stream.on("error", () => stop("failed"));
        stream.on("data", (data: Buffer) => {
          collector.read(channel, data);
          if (collector.reason) stop(collector.reason);
        });
      }
      const trace = child.stdio[3];
      if (!(trace instanceof Readable)) return stop("failed");
      listen(trace, "trace");
      listen(child.stdout, "stdout");
      listen(child.stderr, "stderr");
      child.stdin.on("error", () => stop("failed"));
      child.stdin.end(input);
    });
  };
}
