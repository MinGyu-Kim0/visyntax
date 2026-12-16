import { basename } from "node:path";
import { schemaVersion, type StepRequest } from "../shared/messages";
import { createTimeline } from "../shared/playback";
import type { ActiveRun, RecordedRun, RecordingMessage, RunResult } from "../shared/recording";
import {
  approveRun,
  blockedBy,
  type ApprovalOptions,
  type ApprovedRun,
  type RunDetails,
  type RunTarget,
} from "./approval";
import type { RecordRequest } from "./recordProcess";

type ShownTarget = Pick<RunTarget, "document" | "languageId" | "executable"> &
  Pick<ApprovedRun, "fileName" | "version">;

interface Options extends ApprovalOptions {
  playback: {
    show(request: StepRequest, line: number): void;
    select(line: number): void;
    clear(): void;
  };
  record(request: RecordRequest & RunDetails): Promise<RunResult>;
  watch(fileName: string, changed: () => void): () => void;
  send(message: RecordingMessage): void;
}

export function createRecordingSession(options: Options) {
  let revision = 0;
  let active: ActiveRun | null = null;
  let record: RecordedRun | null = null;
  let steps: ReturnType<typeof createTimeline>["steps"] | undefined;
  let highlighted: StepRequest | undefined;
  let notice: RecordingMessage["notice"] = null;
  let previous: RecordingMessage | undefined;
  let controller: AbortController | undefined;
  let disposed = false;
  let shown: ShownTarget | undefined;
  const monitor = watchSource(options, () => {
    invalidate();
    refresh();
  });

  function invalidate() {
    monitor.release();
    if (record && !record.stale) record = { ...record, stale: true };
    if (active && !active.stale) {
      active = { ...active, stale: true };
      if (active.phase === "confirming") controller?.abort();
    }
  }

  function clearMark() {
    if (highlighted) options.playback.clear();
    highlighted = undefined;
  }

  function disconnect() {
    clearMark();
    steps = undefined;
  }

  async function step(request: StepRequest) {
    if (disposed) return;
    refresh();
    if (active || !record || record.stale || request.runId !== record.runId) return;
    steps ??= createTimeline(record.events).steps;
    const position = steps[request.seq];
    if (!position) return;
    if (request.type === "selectStep") {
      if (highlighted?.seq !== request.seq || position.line === null) return;
      // 저장본을 확인하는 동안 다른 단계를 고르거나 편집하면 이 이동 요청은 만료된다.
      highlighted = request;
      await monitor.check();
      refresh();
      if (highlighted === request) options.playback.select(position.line);
      return;
    }
    if (position.line === null) return clearMark();
    highlighted = request;
    options.playback.show(request, position.line);
  }

  function refresh(resend = false) {
    if (disposed) return;
    const target = options.current();
    const document = target?.document;
    const changed =
      shown?.document !== document ||
      shown?.languageId !== target?.languageId ||
      shown?.executable !== target?.executable ||
      shown?.version !== document?.version ||
      shown?.fileName !== document?.fileName;
    const blocked = blockedBy(target) ?? null;
    if (changed) {
      shown = target && {
        document: target.document,
        version: target.document.version,
        fileName: target.document.fileName,
        languageId: target.languageId,
        executable: target.executable,
      };
      notice = null;
    }
    if (changed || document?.isDirty || !target?.trusted) invalidate();
    if (resend || active || !record || record.stale) disconnect();
    if (blocked && active?.phase === "confirming") controller?.abort();
    if (
      !resend &&
      !changed &&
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
    const run = {
      runId, languageId: target.languageId, fileName: basename(target.document.fileName), stale: false,
    };
    const abort = new AbortController();
    controller = abort;
    notice = null;
    active = { ...run, phase: "confirming" };
    refresh();

    let pending: Promise<RunResult> | undefined;
    try {
      const decision = await approveRun(options, abort.signal, (snapshot) => {
        const { fileName, executable, cwd, source, languageId } = snapshot;
        monitor.release();
        record = null;
        active = { ...run, phase: "recording" };
        pending = options.record({
          fileName,
          languageId,
          executable,
          cwd,
          source,
          requestId: runId,
          signal: abort.signal,
        });
        if (!disposed) monitor.observe(snapshot);
        refresh();
      });
      if (decision === "cancelled" || decision === "changed")
        notice = active?.stale ? "changed" : decision;
      if (pending) {
        const result = await pending;
        await monitor.check();
        if (!disposed) record = { ...run, ...result, stale: active?.stale ?? true };
      }
    } catch {
      if (active?.phase === "recording") monitor.release();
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
    disconnect();
    controller?.abort();
    monitor.release();
    active = null;
    record = null;
    previous = undefined;
    shown = undefined;
  }

  return { refresh, start, stop, step, dispose };
}

function watchSource(options: Options, changed: () => void) {
  let recheck: (() => Promise<void>) | undefined;
  let unwatch: (() => void) | undefined;

  function release() {
    recheck = undefined;
    unwatch?.();
    unwatch = undefined;
  }

  function observe({ fileName, source, sourceId }: ApprovedRun) {
    async function check() {
      if (recheck !== check) return;
      const id = await options.saved(fileName, source).catch(() => undefined);
      if (recheck === check && id !== sourceId) {
        changed();
      }
    }
    recheck = check;
    try {
      unwatch = options.watch(fileName, check);
    } catch {
      changed();
    }
  }

  return { observe, release, check: () => recheck?.() };
}
