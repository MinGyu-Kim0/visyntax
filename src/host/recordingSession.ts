import { basename } from "node:path";
import { schemaVersion } from "../shared/messages";
import type { ActiveRun, RecordedRun, RecordingMessage, RunResult } from "../shared/recording";
import { approveRun, blockedBy, type ApprovalOptions } from "./approval";
import type { Recorder } from "./pythonRecorder";

interface Options extends ApprovalOptions {
  record: Recorder;
  send(message: RecordingMessage): void;
}

export function createRecordingSession(options: Options) {
  let revision = 0;
  let active: ActiveRun | null = null;
  let record: RecordedRun | null = null;
  let notice: RecordingMessage["notice"] = null;
  let previous: RecordingMessage | undefined;
  let controller: AbortController | undefined;
  let disposed = false;

  function refresh(resend = false) {
    if (disposed) return;
    const blocked = blockedBy(options.current()) ?? null;
    if (
      !resend &&
      previous &&
      previous.blocked === blocked &&
      previous.active === active &&
      previous.record === record &&
      previous.notice === notice
    )
      return;
    previous = {
      schemaVersion,
      requestId: ++revision,
      type: "recording",
      blocked,
      active,
      record,
      notice,
    };
    options.send(previous);
  }

  async function start(runId: number, expected: number) {
    if (disposed || active || !previous) return;
    refresh();
    const target = options.current();
    if (!target || previous.blocked || revision !== expected) return;
    const run = { runId, fileName: basename(target.document.fileName), stale: false };
    const abort = new AbortController();
    controller = abort;
    notice = null;
    active = { ...run, phase: "confirming" };
    refresh();

    let pending: Promise<RunResult> | undefined;
    try {
      const decision = await approveRun(options, abort.signal, (snapshot) => {
        const { fileName, executable, cwd, source } = snapshot;
        record = null;
        active = { ...run, phase: "recording" };
        pending = options.record({
          fileName,
          executable,
          cwd,
          source,
          requestId: runId,
          signal: abort.signal,
        });
        refresh();
      });
      if (decision === "cancelled" || decision === "changed") notice = decision;
      if (pending) {
        const result = await pending;
        if (!disposed) record = { ...run, ...result };
      }
    } catch {
      notice = "failed";
    } finally {
      controller = undefined;
      active = null;
      refresh();
    }
  }

  function stop(runId: number) {
    if (active?.runId !== runId || active.phase !== "recording") return;
    active = { ...active, phase: "stopping" };
    controller?.abort();
    refresh();
  }

  function dispose() {
    disposed = true;
    controller?.abort();
    active = null;
    record = null;
    previous = undefined;
  }

  return { refresh, start, stop, dispose };
}
