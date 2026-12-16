import { expect, it } from "vitest";
import { TraceReader } from "../../src/host/trace";

const header = { schemaVersion: 1, requestId: 9 };
const root = {
  kind: "call",
  line: null,
  seq: 1,
  callId: 1,
  parentCallId: null,
  name: "<module>",
  frame: "module",
};
const call = { ...root, line: 0, seq: 2, callId: 2, parentCallId: 1, name: "f", frame: "function" };
const raised = { kind: "exception", line: 1, name: "ValueError", callId: 2, seq: 3 };
const resume = { kind: "line", line: 2, callId: 2, seq: 4 };
const pop = { ...resume, kind: "return", seq: 5 };
const last = { ...pop, callId: 1, seq: 6 };
const end = { ...header, end: { status: "complete" } };
const packet = (event: object) => ({ ...header, event });

it("validates returned code locations only on exit and inside this file", () => {
  const reader = new TraceReader(9, 3);
  const returnedFunction = { name: "wrap", line: 2 };
  expect(reader.accept(packet(root))).toBe(true);
  expect(reader.accept(packet({ ...call, returnedFunction }))).toBe(false);
  expect(reader.accept(packet(call))).toBe(true);
  const exit = { ...pop, seq: 3, returnedFunction };
  for (const extra of [{ line: 3 }, { line: -1 }, { name: "" }, { value: "secret" }]) {
    expect(
      reader.accept(packet({ ...exit, returnedFunction: { ...returnedFunction, ...extra } })),
    ).toBe(false);
  }
  expect(reader.accept(packet(exit))).toBe(true);
  expect(reader.events.at(-1)).toEqual(exit);
});

it("tracks nested calls through a caught exception to a balanced end", () => {
  const reader = new TraceReader(9, 3);
  const events = [root, call, raised, resume, pop, last];
  for (const event of events) expect(reader.accept(packet(event))).toBe(true);
  expect(reader.end).toBeUndefined();
  expect(reader.accept(end)).toBe(true);
  expect(reader.end).toEqual(end.end);
  expect(reader.events).toEqual(events);
  expect(reader.accept(end)).toBe(false);
  expect(reader.accept(packet({ ...root, seq: 7 }))).toBe(false);
});

it.each([
  { ...packet(call), schemaVersion: 2 },
  { ...packet(call), requestId: 8 },
  { ...packet(call), source: "unexpected" },
  { ...packet(call), end: end.end },
  packet({ ...call, seq: 3 }),
  packet({ ...call, parentCallId: null }),
  packet({ ...call, callId: 1 }),
  packet({ ...call, callId: 4 }),
  packet({ ...call, frame: "module" }),
  packet({ ...call, line: 3 }),
  packet({ ...call, line: -1 }),
  packet({ ...call, line: 1.1 }),
  packet({ ...call, name: "x".repeat(241) }),
  packet({ ...call, locals: {} }),
  packet({ kind: "line", line: 0, seq: 2, callId: 77 }),
  packet({ kind: "return", line: 0, seq: 2, callId: 2 }),
  packet({ kind: "exception", line: 0, seq: 2, callId: 1 }),
  packet({ kind: "output", line: 0, seq: 2, callId: 1 }),
  { ...header, end: { status: "exception", name: "Error", line: 3 } },
  { ...header, end: { status: "timeout" } },
  end,
])("keeps only the valid prefix on a malformed packet %#", (invalid) => {
  const reader = new TraceReader(9, 3);
  expect(reader.accept(packet(root))).toBe(true);
  expect(reader.accept(invalid)).toBe(false);
  expect(reader.events).toEqual([root]);
  expect(reader.end).toBeUndefined();
});

it("rejects closing a parent before its child and a second module", () => {
  const reader = new TraceReader(9, 3);
  expect(reader.accept(packet(root))).toBe(true);
  expect(reader.accept(packet(call))).toBe(true);
  expect(reader.accept(packet({ ...last, seq: 3 }))).toBe(false);
  const closed = new TraceReader(9, 3);
  expect(closed.accept(packet(root))).toBe(true);
  expect(closed.accept(packet({ ...last, seq: 2 }))).toBe(true);
  expect(closed.accept(packet({ ...root, seq: 3, callId: 2 }))).toBe(false);
});

it("tracks calls after the module returns with no fabricated parent", () => {
  const reader = new TraceReader(9, 3);
  expect(reader.accept(packet(root))).toBe(true);
  expect(reader.accept(packet({ ...last, seq: 2 }))).toBe(true);
  expect(reader.accept(packet({ ...call, seq: 3 }))).toBe(false);
  expect(reader.accept(packet({ ...last, seq: 3 }))).toBe(false);
  const callback = { ...call, seq: 3, parentCallId: null };
  expect(reader.accept(packet(callback))).toBe(true);
  expect(reader.accept(end)).toBe(false);
  expect(reader.accept(packet({ ...pop, seq: 4 }))).toBe(true);
  expect(reader.accept(packet({ ...callback, seq: 5, callId: 3 }))).toBe(true);
  expect(reader.accept(packet({ ...pop, seq: 6, callId: 3 }))).toBe(true);
  expect(reader.accept(end)).toBe(true);
});

it.each(["pendingFinalizers", "deferredCallbacks"])("reports %s only after observed frames return", (status) => {
  const reader = new TraceReader(9, 3);
  const pending = { ...header, end: { status } };
  expect(reader.accept(pending)).toBe(false);
  expect(reader.accept(packet(root))).toBe(true);
  expect(reader.accept(pending)).toBe(false);
  expect(reader.accept(packet({ ...last, seq: 2 }))).toBe(true);
  if (status === "deferredCallbacks") {
    expect(reader.accept(pending)).toBe(false);
    expect(reader.accept(packet({ ...call, seq: 3, parentCallId: null }))).toBe(true);
    expect(reader.accept(pending)).toBe(false);
    expect(reader.accept(packet({ ...pop, seq: 4 }))).toBe(true);
  }
  expect(reader.accept(pending)).toBe(true);
  expect(reader.end).toEqual(pending.end);
});

it.each(["unsupportedRuntime", "unsupportedTypeScript", "unsupportedAsync"])(
  "rejects %s after observing any code",
  (status) => {
    const rejected = { ...header, end: { status } };
    expect(new TraceReader(9, 3).accept(rejected)).toBe(true);
    const reader = new TraceReader(9, 3);
    expect(reader.accept(packet(root))).toBe(true);
    expect(reader.accept(rejected)).toBe(false);
    expect(reader.accept(packet({ ...last, seq: 2 }))).toBe(true);
    expect(reader.accept(rejected)).toBe(false);
  },
);

it("distinguishes a compile failure from a false empty success", () => {
  expect(new TraceReader(9, 3).accept(end)).toBe(false);
  expect(
    new TraceReader(9, 3).accept(packet({ ...call, callId: 1, seq: 1, parentCallId: null })),
  ).toBe(false);
  const failed = { status: "exception", name: "SyntaxError", line: 1 };
  const reader = new TraceReader(9, 3);
  expect(reader.accept({ ...header, end: failed })).toBe(true);
  expect(reader.end).toEqual(failed);
  expect(reader.events).toEqual([]);
});
