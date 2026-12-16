import { spawn, type ChildProcess } from "node:child_process";
import { Readable } from "node:stream";
import { schemaVersion } from "../shared/messages";
import type { RunResult, StopReason } from "../shared/recording";
import type { ProcessDetails } from "./approval";
import { RecordCollector } from "./collector";

export interface RecordRequest extends ProcessDetails {
  source: string;
  requestId: number;
  signal: AbortSignal;
}

export type Recorder = (request: RecordRequest) => Promise<RunResult>;

const useGroup = process.platform !== "win32";
const graceMs = 250;

function launch(executable: string, args: string[], cwd: string, env?: NodeJS.ProcessEnv) {
  return spawn(executable, args, {
    cwd,
    env,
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

function groupRemains(child: ChildProcess) {
  if (!useGroup || !child.pid) return false;
  try {
    return process.kill(-child.pid, 0);
  } catch {
    return false;
  }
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
  let grace: Promise<void> | undefined;
  const abort = () => stop("stopped");
  signal.addEventListener("abort", abort, { once: true });
  function stop(reason: StopReason) {
    collector.reason ??= reason;
    clearTimeout(timeout);
    terminateGroup();
  }
  function terminateGroup() {
    if (force) return;
    grace = new Promise<void>((resolve) => {
      force = setTimeout(() => {
        terminate(child, "SIGKILL");
        for (const stream of child.stdio) stream?.destroy();
        resolve();
      }, graceMs);
    });
    terminate(child, "SIGTERM");
  }
  // 자식이 출력을 상속하면 파이프가 닫히기 전에 부모의 종료부터 관측된다.
  child.once("exit", () => {
    if (groupRemains(child)) terminateGroup();
  });
  child.once("close", async (code) => {
    clearTimeout(timeout);
    signal.removeEventListener("abort", abort);
    // 출력을 상속하지 않은 하위 프로세스가 기록기보다 늦게 끝날 수 있다.
    if (grace && groupRemains(child)) await grace;
    clearTimeout(force);
    finish(collector.finish(code));
  });
  child.on("error", (error: NodeJS.ErrnoException) => {
    stop(error.code === "ENOENT" || error.code === "EACCES" ? "noInterpreter" : "failed");
  });
  return stop;
}

export function processRecorder(
  args: string[],
  timeoutMs = 10_000,
  env?: NodeJS.ProcessEnv,
): Recorder {
  return async ({ executable, cwd, source, fileName, requestId, signal }) => {
    const collector = new RecordCollector(requestId, source.split(/\r\n?|\n/).length);
    if (signal.aborted) {
      collector.reason = "stopped";
      return collector.finish(null);
    }
    const input = JSON.stringify({ schemaVersion, requestId, fileName, source });
    return new Promise<RunResult>((resolve) => {
      const child = launch(executable, args, cwd, env);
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
