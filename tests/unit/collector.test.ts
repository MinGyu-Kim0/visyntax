import { expect, it } from "vitest";
import { RecordCollector } from "../../src/host/collector";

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
const complete = { status: "complete" };
const packet = (fields: object) =>
  JSON.stringify({ schemaVersion: 1, requestId: 7, ...fields }) + "\n";
const start = packet({ event: root });
const finish = packet({ event: exit }) + packet({ end: complete });

it("requires a single Node module completion signal and waits for all later returns", () => {
  const returned = start + packet({ event: exit });
  const signal = packet({ moduleReturned: true });
  const late = packet({ event: { ...root, frame: "function", name: "cleanup", seq: 3, callId: 2 } });
  const done = packet({ event: { ...exit, seq: 4, callId: 2 } });
  function status(data: string, code = 0) {
    const collector = new RecordCollector(7, 1);
    collector.read("trace", Buffer.from(data));
    return collector.finish(code).outcome.status;
  }
  expect(status(returned + signal)).toBe("complete");
  expect(status(returned + signal + late)).toBe("interrupted");
  expect(status(returned + signal + late + done)).toBe("deferredCallbacks");
  expect(status(returned + signal + late + done, 1)).toBe("failed");
  expect(status(returned)).toBe("interrupted");
  expect(status(start + signal)).toBe("invalidTrace");
  expect(status(returned + signal + signal)).toBe("invalidTrace");
  expect(status(returned + late + done + signal)).toBe("invalidTrace");
  expect(status(returned + signal + packet({ end: complete }))).toBe("invalidTrace");
});

it("accepts split and coalesced trace lines and decodes independent UTF-8 output", () => {
  const collector = new RecordCollector(7, 1);
  const out = Buffer.from("한😀\n" + start);
  collector.read("stdout", out.subarray(0, 4));
  collector.read("trace", Buffer.from(start.slice(0, 19)));
  collector.read("stderr", Buffer.from("경고\n"));
  collector.read("trace", Buffer.from(start.slice(19) + finish));
  collector.read("stdout", out.subarray(4));
  expect(collector.finish(0)).toEqual({
    events: [root, exit],
    outcome: complete,
    stdout: out.toString(),
    stderr: "경고\n",
  });
});

it.each([
  "not-json\n",
  "\n",
  packet({ event: root }),
  finish + start,
  "x".repeat(4097),
  packet({ event: { ...exit, line: 35 } }),
  Buffer.concat([Buffer.from('{"'), Buffer.from([0xff]), Buffer.from('":0}\n')]),
])("rejects malformed or excessive packets and preserves the valid prefix %#", (invalid) => {
  const collector = new RecordCollector(7, 1);
  collector.read("trace", Buffer.from(start));
  collector.read("trace", Buffer.from(invalid));
  expect(collector.reason).toBe("invalidTrace");
  collector.read("trace", Buffer.from(finish));
  expect(collector.finish(0)).toMatchObject({
    outcome: { status: "invalidTrace" },
    events: invalid === finish + start ? [root, exit] : [root],
  });
});

it.each([
  [start, 0, "interrupted"],
  [start + finish.slice(0, -1), 0, "invalidTrace"],
  [start + finish, null, "failed"],
  [start + finish, 1, "failed"],
  ["", 1, "failed"],
  ["", 0, "interrupted"],
] as const)(
  "does not accept a missing terminal packet or an unsuccessful exit %#",
  (data, code, status) => {
    const collector = new RecordCollector(7, 1);
    collector.read("trace", Buffer.from(data));
    expect(collector.finish(code).outcome).toEqual({ status });
  },
);

it("keeps the exception received before process failure", () => {
  const collector = new RecordCollector(7, 1);
  const error = { status: "exception", name: "SyntaxError", line: 0 };
  collector.read("trace", Buffer.from(packet({ end: error })));
  expect(collector.finish(1).outcome).toEqual(error);
});

it("stops at exactly 10,000 events including the last observed position", () => {
  const collector = new RecordCollector(7, 3);
  collector.read("trace", Buffer.from(start));
  const line = (seq: number) => packet({ event: { seq, callId: 1, line: seq % 3, kind: "line" } });
  for (let seq = 2; seq < 10000; seq++) collector.read("trace", Buffer.from(line(seq)));
  expect(collector.reason).toBeUndefined();
  collector.read("trace", Buffer.from(line(10000) + line(10001)));
  expect(collector.reason).toBe("eventLimit");
  const result = collector.finish(null);
  expect(result.events).toHaveLength(10000);
  expect(result.events.at(-1)).toMatchObject({ line: 1, seq: 10000 });
  expect(result.outcome.status).toBe("eventLimit");
});

it("counts UTF-8 bytes across both outputs and stops at one MiB", () => {
  const collector = new RecordCollector(7, 1);
  const text = "😀".repeat(262143);
  collector.read("stdout", Buffer.from(text));
  collector.read("stderr", Buffer.from("한"));
  expect(collector.reason).toBeUndefined();
  collector.read("stderr", Buffer.from("!"));
  expect(collector.reason).toBe("outputLimit");
  collector.read("stdout", Buffer.from("extra"));
  expect(collector.finish(null)).toEqual({
    events: [],
    outcome: { status: "outputLimit" },
    stdout: text,
    stderr: "한!",
  });
});

it("keeps the complete characters of an oversized chunk before the byte limit", () => {
  const collector = new RecordCollector(7, 1);
  const text = "x".repeat(1024 * 1024 - 2);
  collector.read("trace", Buffer.from(start));
  collector.read("stderr", Buffer.from(text + "😀more"));
  const result = collector.finish(1);
  expect(result.outcome.status).toBe("outputLimit");
  expect(result.events).toEqual([root]);
  expect(result.stderr).toBe(text);
});
