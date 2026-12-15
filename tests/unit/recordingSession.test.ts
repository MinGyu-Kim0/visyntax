import { resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { readRecording, type RecordingMessage, type RunResult } from "../../src/shared/recording";
import { createRecordingSession } from "../../src/host/recordingSession";
import type { Recorder } from "../../src/host/pythonRecorder";
import type { RunTarget } from "../../src/host/approval";

const result: RunResult = {
  stdout: "14\n",
  stderr: "",
  outcome: { status: "complete" },
  events: [
    {
      seq: 1,
      kind: "call",
      line: null,
      callId: 1,
      parentCallId: null,
      frame: "module",
      name: "<module>",
    },
    { seq: 2, kind: "return", line: 0, callId: 1 },
  ],
};

function setup() {
  const fileName = resolve("private", "example.py");
  const document = { fileName, version: 1, getText: () => "print(14)", isDirty: false };
  const target = { document, trusted: true, ready: true, executable: resolve("bin", "python3") };
  const current = vi.fn<() => RunTarget | undefined>(() => target);
  const confirm = vi.fn(async () => true);
  const record = vi.fn<Recorder>().mockResolvedValue(result);
  const saved = vi.fn(async () => "secret-id");
  const messages: RecordingMessage[] = [];
  const send = (message: RecordingMessage) => {
    expect(readRecording(message)).toEqual(message);
    messages.push(message);
  };
  const unsubscribe = vi.fn();
  const watch = vi.fn((_fileName: string, _changed: () => void) => unsubscribe);
  const session = createRecordingSession({ current, confirm, record, saved, send, watch });
  const last = () => messages.at(-1)!;
  session.refresh(true);
  const start = (runId = 2) => session.start(runId, last().requestId);
  return {
    current,
    target,
    document,
    confirm,
    record,
    saved,
    session,
    messages,
    last,
    start,
    watch,
    unsubscribe,
  };
}

it("never auto-starts on open, load, selection, save, trust or view reload", async () => {
  const { session, target, document, messages, last, start, confirm, record } = setup();
  session.refresh();
  expect(messages).toHaveLength(1);
  target.trusted = false;
  session.refresh();
  expect(last().blocked).toBe("untrusted");
  await start();
  target.trusted = true;
  document.isDirty = true;
  session.refresh();
  expect(last().blocked).toBe("dirty");
  await start();
  document.isDirty = false;
  target.ready = false;
  session.refresh();
  expect(last().blocked).toBe("notReady");
  await start();
  target.ready = true;
  session.refresh(true);
  expect(last()).toMatchObject({ blocked: null, record: null, active: null });
  await session.start(5, 1);
  expect(confirm).not.toHaveBeenCalled();
  expect(record).not.toHaveBeenCalled();
});

it("blocks duplicates throughout confirmation and recording, then replays only the result on reload", async () => {
  const { session, messages, record, confirm, start, last } = setup();
  let settle!: (result: RunResult) => void;
  const pending = new Promise<RunResult>((resolve) => {
    settle = resolve;
  });
  record.mockReturnValueOnce(pending);
  const run = start();
  expect(last().active).toMatchObject({ runId: 2, phase: "confirming" });
  await start(3);
  await vi.waitFor(() => expect(record).toHaveBeenCalledOnce());
  expect(last().active).toMatchObject({ runId: 2, phase: "recording" });
  await start(4);
  expect(confirm).toHaveBeenCalledOnce();
  expect(record.mock.calls[0]![0]).toMatchObject({ requestId: 2, source: "print(14)" });
  settle(result);
  await run;
  expect(last()).toMatchObject({
    active: null,
    record: { ...result, runId: 2, stale: false, fileName: "example.py" },
  });
  session.refresh(true);
  expect(last().record?.stdout).toBe("14\n");
  expect(record).toHaveBeenCalledOnce();
  expect(JSON.stringify(messages)).not.toMatch(/private|secret-id|print\(14\)|python3/);
});

it("retains the last result on confirmation cancellation and requires a fresh approval", async () => {
  const { start, last, confirm, record } = setup();
  await start();
  confirm.mockResolvedValueOnce(false);
  await start(3);
  expect(last()).toMatchObject({ notice: "cancelled", record: { runId: 2 } });
  expect(record).toHaveBeenCalledOnce();
  await start(4);
  expect(confirm).toHaveBeenCalledTimes(3);
  expect(record).toHaveBeenCalledTimes(2);
  expect(last()).toMatchObject({ notice: null, record: { runId: 4 } });
});

it("stops only the matching run and does not unlock while the process is closing", async () => {
  const { session, start, last, record } = setup();
  let finish!: () => void;
  record.mockImplementationOnce(
    ({ signal }) =>
      new Promise((resolve) => {
        signal.addEventListener("abort", () => {
          finish = () => resolve({ ...result, outcome: { status: "stopped" } });
        });
      }),
  );
  const run = start();
  await vi.waitFor(() => expect(record).toHaveBeenCalledOnce());
  session.stop(1);
  expect(last().active?.phase).toBe("recording");
  session.stop(2);
  expect(last().active?.phase).toBe("stopping");
  await start(3);
  expect(record).toHaveBeenCalledOnce();
  finish();
  await run;
  expect(last().record?.outcome.status).toBe("stopped");
  await start(4);
  expect(last().record?.outcome.status).toBe("complete");
});

it("drops a late approval on dispose and aborts a running recorder without sending more data", async () => {
  const pending = setup();
  pending.confirm.mockImplementationOnce(async () => {
    pending.session.dispose();
    return true;
  });
  await pending.start();
  expect(pending.record).not.toHaveBeenCalled();
  const active = setup();
  active.record.mockImplementationOnce(async () => {
    active.session.dispose();
    return result;
  });
  const before = active.messages.length;
  await active.start();
  expect(active.record).toHaveBeenCalledOnce();
  expect(active.record.mock.calls[0]![0].signal.aborted).toBe(true);
  expect(active.messages.length).toBeLessThanOrEqual(before + 2);
  expect(active.last().record).toBeNull();
  active.session.refresh(true);
  await active.start(5);
  expect(active.confirm).toHaveBeenCalledOnce();
});

it("clears failed approvals and recording errors without exposing their text", async () => {
  const { start, last, messages, confirm, record } = setup();
  confirm.mockRejectedValueOnce(new Error("private"));
  await start();
  expect(last()).toMatchObject({ active: null, notice: "failed" });
  record.mockRejectedValueOnce(new Error("private"));
  await start(3);
  expect(last()).toMatchObject({ active: null, notice: "failed" });
  expect(JSON.stringify(messages)).not.toContain("private");
  await start(4);
  expect(last().record?.runId).toBe(4);
});

it("rejects a start on the prior editor revision even when the new file is equally ready", async () => {
  const { current, target, document, session, last, confirm, record } = setup();
  const previous = last().requestId;
  current.mockReturnValue({ ...target, document: { ...document } });
  await session.start(3, previous);
  expect(last().requestId).toBeGreaterThan(previous);
  expect(confirm).not.toHaveBeenCalled();
  expect(record).not.toHaveBeenCalled();
});

it("invalidates a confirmation even if the user switches back before answering", async () => {
  const { current, target, session, confirm, last, start, record } = setup();
  confirm.mockImplementationOnce(async () => {
    current.mockReturnValue(undefined);
    session.refresh();
    current.mockReturnValue(target);
    session.refresh();
    return true;
  });
  await start();
  expect(record).not.toHaveBeenCalled();
  expect(last().notice).toBe("changed");
  await start(3);
  expect(last().record?.runId).toBe(3);
});

it("retains a stale result when an edit is made during execution, including after saving", async () => {
  const { target, document, session, start, last, record, messages } = setup();
  record.mockImplementationOnce(async () => {
    document.version++;
    document.isDirty = true;
    session.refresh();
    return result;
  });
  await start();
  expect(messages.some((m) => m.active?.stale)).toBe(true);
  expect(last().record).toMatchObject({ stale: true, stdout: "14\n", runId: 2 });
  document.isDirty = false;
  target.ready = true;
  session.refresh();
  expect(last().record?.stale).toBe(true);
  expect(record).toHaveBeenCalledOnce();
  await start(4);
  expect(last().record).toMatchObject({ stale: false, runId: 4 });
});

it("marks a late result stale without relying on an edit notification", async () => {
  const { document, record, last, start } = setup();
  record.mockImplementationOnce(async () => {
    document.version++;
    return result;
  });
  await start();
  expect(last().record?.stale).toBe(true);
});

it("makes an old record read-only on editor close, replacement or edit", async () => {
  const { current, document, target, session, start, last, record } = setup();
  await start();
  current.mockReturnValue({ ...target, document: { ...document } });
  session.refresh();
  expect(last().record?.stale).toBe(true);
  current.mockReturnValue(target);
  session.refresh();
  expect(last().record?.stale).toBe(true);
  await start(4);
  document.version++;
  session.refresh();
  expect(last().record?.stale).toBe(true);
  await start(6);
  current.mockReturnValue(undefined);
  session.refresh();
  expect(last()).toMatchObject({
    blocked: "missing",
    record: { stale: true, fileName: "example.py" },
  });
  expect(record).toHaveBeenCalledTimes(3);
});

it("rechecks the original fingerprint at completion even when an external change was missed", async () => {
  const { start, saved, record, last } = setup();
  record.mockImplementationOnce(async () => {
    saved.mockResolvedValue("on-disk change");
    return result;
  });
  await start();
  expect(last().record).toMatchObject({ stale: true, stdout: "14\n" });
});

it("watches only the approved snapshot and ignores old notifications after retry or disposal", async () => {
  const { start, session, document, last, watch, saved, unsubscribe } = setup();
  expect(watch).not.toHaveBeenCalled();
  await start();
  expect(watch).toHaveBeenCalledExactlyOnceWith(document.fileName, expect.any(Function));
  const change = watch.mock.calls[0]![1];
  await change();
  expect(last().record?.stale).toBe(false);
  await start(4);
  expect(unsubscribe).toHaveBeenCalledOnce();
  saved.mockResolvedValue("replaced");
  await change();
  expect(last().record?.stale).toBe(false);
  await watch.mock.calls[1]![1]();
  expect(last().record?.stale).toBe(true);
  expect(unsubscribe).toHaveBeenCalledTimes(2);
  await start(6);
  session.dispose();
  expect(unsubscribe).toHaveBeenCalledTimes(3);
});
