import { expect, it } from "vitest";
import { readRecording } from "../../src/shared/recording";

const idle = {
  schemaVersion: 1,
  requestId: 4,
  type: "recording",
  active: null,
  record: null,
  notice: null,
  blocked: null,
};
const root = {
  kind: "call",
  line: null,
  seq: 1,
  callId: 1,
  parentCallId: null,
  name: "<module>",
  frame: "module",
};
const exit = { kind: "return", line: 0, seq: 2, callId: 1 };
const run = { runId: 2, languageId: "python", fileName: "example.py", stale: false };
const record = {
  ...run,
  events: [root, exit],
  outcome: { status: "complete" },
  stdout: "14\n",
  stderr: "",
};

it("checks availability, pending confirmation and in-progress status", () => {
  for (const blocked of [null, "missing", "dirty", "untrusted", "noInterpreter", "notReady"]) {
    const update = { ...idle, blocked };
    expect(readRecording(update)).toEqual(update);
  }
  for (const phase of ["confirming", "recording", "stopping"]) {
    const update = { ...idle, active: { ...run, phase } };
    expect(readRecording(update)).toEqual(update);
  }
  expect(readRecording({ ...idle, record })).toEqual({ ...idle, record });
  const pending = { ...idle, record: { ...record, outcome: { status: "pendingFinalizers" } } };
  expect(readRecording(pending)).toEqual(pending);
});

it("allows partial calls and stale data without a path, source or approval token", () => {
  for (const status of [
    "failed",
    "timeout",
    "interrupted",
    "invalidTrace",
    "eventLimit",
    "outputLimit",
    "stopped",
    "noInterpreter",
  ]) {
    const update = {
      ...idle,
      record: { ...record, events: [root], outcome: { status }, stale: true },
    };
    expect(readRecording(update)).toEqual(update);
  }
  const exception = { status: "exception", name: "SyntaxError", line: 1 };
  const update = { ...idle, record: { ...record, outcome: exception, events: [] } };
  expect(readRecording(update)).toEqual(update);
});

it.each([
  { ...idle, requestId: 0 },
  { ...idle, schemaVersion: 2 },
  { ...idle, executable: "/bin/python" },
  { ...idle, blocked: "unknown" },
  { ...idle, notice: "sensitive detail" },
  { ...idle, active: { ...run, phase: "done" } },
  { ...idle, active: { ...run, phase: "recording", runId: 0 } },
  { ...idle, record: { ...record, path: "f.py" } },
  { ...idle, record: { ...record, languageId: "other" } },
  { ...idle, record: { ...record, languageId: undefined } },
  { ...idle, record: { ...record, source: "print(14)" } },
  { ...idle, record: { ...record, outcome: { status: "exception" } } },
  { ...idle, record: { ...record, events: [] } },
  { ...idle, record: { ...record, events: [root] } },
  { ...idle, record: { ...record, outcome: { status: "pendingFinalizers" }, events: [root] } },
  { ...idle, record: { ...record, events: [root, { ...exit, seq: 3 }] } },
  { ...idle, record: { ...record, events: [root, { ...exit, callId: 2 }] } },
  { ...idle, record: { ...record, stderr: "x".repeat(1024 * 1024) } },
])("rejects inconsistent recording data %#", (input) => {
  expect(readRecording(input)).toBeUndefined();
});
