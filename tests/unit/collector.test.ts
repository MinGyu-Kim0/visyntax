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
