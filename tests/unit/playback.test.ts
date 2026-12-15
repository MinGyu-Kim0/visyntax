import { expect, it } from "vitest";
import { createTimeline, type StackFrame } from "../../src/shared/playback";
import type { TraceEvent } from "../../src/shared/trace";

const root = {
  seq: 1,
  kind: "call",
  frame: "module",
  callId: 1,
  parentCallId: null,
  name: "<module>",
  line: null,
} as const;

function enter(seq: number, callId: number, parentCallId: number | null, name: string, line: number) {
  return { seq, kind: "call", frame: "function", callId, parentCallId, name, line } as const;
}

const events: TraceEvent[] = [
  root,
  { seq: 2, kind: "line", callId: 1, line: 8 },
  enter(3, 2, 1, "total", 3),
  { seq: 4, kind: "line", callId: 2, line: 4 },
  enter(5, 3, 2, "double", 0),
  { seq: 6, kind: "line", callId: 3, line: 1 },
  { seq: 7, kind: "return", callId: 3, line: 1 },
  { seq: 8, kind: "line", callId: 2, line: 5 },
  enter(9, 4, 2, "double", 0),
  { seq: 10, kind: "line", callId: 4, line: 1 },
  { seq: 11, kind: "return", callId: 4, line: 1 },
  { seq: 12, kind: "return", callId: 2, line: 6 },
  { seq: 13, kind: "return", callId: 1, line: 8 },
];

function ids(frame: StackFrame | null) {
  const result: number[] = [];
  for (let current = frame; current; current = current.parent) result.push(current.call.callId);
  return result;
}

it("restores the caller and its previous line at both returns in any seek order", () => {
  const { steps, calls } = createTimeline(events);
  expect(steps).toHaveLength(events.length + 1);
  expect(steps[0]).toEqual({ event: null, frame: null, line: null });
  expect(calls.map((call) => call.parentLine)).toEqual([null, 8, 4, 5]);
  for (const [seq, stack, line] of [
    [11, [2, 1], 5],
    [5, [3, 2, 1], 0],
    [6, [3, 2, 1], 1],
    [7, [2, 1], 4],
    [9, [4, 2, 1], 0],
    [11, [2, 1], 5],
    [12, [1], 8],
    [13, [], null],
  ] as const) {
    const step = steps[seq]!;
    expect(step.event).toEqual(events[seq - 1]);
    expect(ids(step.frame)).toEqual(stack);
    expect(step.frame?.depth ?? 0).toBe(stack.length);
    expect(step.line).toBe(line);
    expect(step).toEqual(createTimeline(events.slice(0, seq)).steps.at(-1));
  }
  expect(steps[7]!.frame?.call.name).toBe("total");
  expect(steps[11]!.frame?.call.name).toBe("total");
});

it("looks up each observed exit by call ID without modifying past frames", () => {
  const { exits } = createTimeline(events);
  expect(exits?.get(3)).toBe(events[6]);
  expect(exits.get(4)).toBe(events[10]);
  const partial = createTimeline(events.slice(0, 10));
  expect([...partial.exits.keys()]).toEqual([3]);
  expect(partial.steps[5]).toEqual(createTimeline(events.slice(0, 5)).steps[5]);
});

it("keeps recursive frames through an exception and a partial end", () => {
  const { steps } = createTimeline([
    root,
    enter(2, 2, 1, "f", 2),
    enter(3, 3, 2, "f", 2),
    { seq: 4, kind: "exception", callId: 3, line: 6, name: "ValueError" },
    { seq: 5, kind: "line", callId: 3, line: 7 },
  ]);
  expect(ids(steps[4]!.frame)).toEqual([3, 2, 1]);
  expect(steps[4]!.line).toBe(6);
  expect(ids(steps.at(-1)!.frame)).toEqual([3, 2, 1]);
  expect(steps.at(-1)!.line).toBe(7);
});

it("leaves unknown caller lines blank and starts an exit callback with no parent", () => {
  const { steps, calls } = createTimeline([
    root,
    enter(2, 2, 1, "outer", 2),
    enter(3, 3, 2, "inner", 4),
    { seq: 4, kind: "return", callId: 3, line: 5 },
    { seq: 5, kind: "return", callId: 2, line: null },
    { seq: 6, kind: "return", callId: 1, line: 9 },
    enter(7, 4, null, "goodbye", 1),
  ]);
  expect(calls[2]!.parentLine).toBeNull();
  expect(steps[4]!.line).toBeNull();
  expect(steps[6]!.frame).toBeNull();
  expect(ids(steps[7]!.frame)).toEqual([4]);
  expect(steps[7]!.line).toBe(1);
  expect(createTimeline([]).steps).toEqual([steps[0]]);
});

it("shares unchanged parents for every step up to the event limit", () => {
  const deep = Array.from({ length: 9999 }, (_, i) => enter(i + 2, i + 2, i + 1, "f", 0));
  const { steps } = createTimeline([root, ...deep]);
  expect(steps[10000]!.frame?.depth).toBe(10000);
  expect(steps[10000]!.frame?.parent).toBe(steps[9999]!.frame);
});
