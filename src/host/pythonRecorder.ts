import { spawn, type ChildProcess } from "node:child_process";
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

const useGroup = process.platform !== "win32";
const graceMs = 250;

function launch(executable: string, script: string, cwd: string) {
  return spawn(executable, ["-I", "-S", "-B", "-u", "-X", "utf8", script], {
    cwd,
    detached: useGroup,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe", "pipe"],
  });
}

function terminate(child: ChildProcess, signal: "SIGTERM" | "SIGKILL") {
  if (!child.pid) return;
  if (useGroup) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      // 종료된 그룹이거나 그룹 신호가 허용되지 않으면 직접 시작한 프로세스만 확인한다.
    }
  }
  if (child.exitCode === null && child.signalCode === null) child.kill(signal);
}

function supervise(
  child: ChildProcess,
  collector: RecordCollector,
  signal: AbortSignal,
  timeoutMs: number,
  finish: (result: RunResult) => void,
) {
  const timeout = setTimeout(() => stop("timeout"), timeoutMs);
  let force: NodeJS.Timeout | undefined;
  const abort = () => stop("stopped");
  signal.addEventListener("abort", abort, { once: true });
  function stop(reason: StopReason) {
    if (force) return;
    collector.reason ??= reason;
    clearTimeout(timeout);
    force = setTimeout(() => {
      terminate(child, "SIGKILL");
      for (const stream of child.stdio) stream?.destroy();
    }, graceMs);
    terminate(child, "SIGTERM");
  }
  child.once("close", (code) => {
    clearTimeout(timeout);
    clearTimeout(force);
    signal.removeEventListener("abort", abort);
    finish(collector.finish(code));
  });
  child.on("error", (error: NodeJS.ErrnoException) => {
    stop(error.code === "ENOENT" || error.code === "EACCES" ? "noInterpreter" : "failed");
  });
  return stop;
}

export function pythonRecorder(script: string, timeoutMs = 10_000): Recorder {
  return async ({ executable, cwd, source, fileName, requestId, signal }) => {
    const collector = new RecordCollector(requestId, source.split(/\r\n?|\n/).length);
    if (signal.aborted) {
      collector.reason = "stopped";
      return collector.finish(null);
    }
    const input = JSON.stringify({ schemaVersion, requestId, fileName, source });
    return new Promise<RunResult>((resolve) => {
      const child = launch(executable, script, cwd);
      const stop = supervise(child, collector, signal, timeoutMs, resolve);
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
