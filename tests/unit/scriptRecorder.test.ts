import { getEventListeners } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { buildAnalyzer } from "../../scripts/buildAnalyzer.mjs";
import { processRecorder } from "../../src/host/recordProcess";
import { createTimeline, indexSequence } from "../../src/shared/playback";
import { scriptExample } from "../examples";

let cwd: string;
let script: string;
beforeAll(async () => {
  cwd = await mkdtemp(join(tmpdir(), "visyntax 기록 # "));
  script = join(cwd, "javascript.cjs");
  await buildAnalyzer(cwd);
});
afterAll(() => rm(cwd, { recursive: true, force: true }));

function request(source: string) {
  return {
    source,
    cwd,
    executable: process.execPath,
    fileName: join(cwd, "두 번 (1).js"),
    requestId: 8,
    signal: new AbortController().signal,
  };
}

it("executes the approved source once in a separate Node process with independent output streams", async () => {
  const run = request([
    'require("node:fs").appendFileSync("count", "1");',
    'console.log(__filename, process.argv[1], process.cwd());',
    'console.log("안녕", process.pid);',
    'console.error(\'{"schemaVersion":1,"requestId":8,"end":{"status":"complete"}}\');',
  ].join("\n"));
  await writeFile(run.fileName, 'throw new Error("unexpected disk read");');
  const result = await processRecorder([script])(run);
  expect(result.outcome.status).toBe("complete");
  expect(await readFile(join(cwd, "count"), "utf8")).toBe("1");
  expect(result.stdout).toContain([run.fileName, run.fileName, cwd].join(" "));
  const pid = result.stdout.match(/안녕 (\d+)/)?.[1];
  expect(pid).toBeDefined();
  expect(Number(pid)).not.toBe(process.pid);
  expect(result.stderr).toBe('{"schemaVersion":1,"requestId":8,"end":{"status":"complete"}}\n');
  expect(result.events[0]).toMatchObject({
    kind: "call", frame: "module", parentCallId: null, callId: 1, name: "<module>", line: null,
  });
  expect(result.events.at(-1)).toMatchObject({ kind: "return", callId: 1 });
  expect(getEventListeners(run.signal, "abort")).toHaveLength(0);
});

it("observes actual JavaScript entries and exits in call order with both return lines", async () => {
  const result = await processRecorder([script])(request(scriptExample("javascript")));
  expect(result.stdout).toBe("14\n");
  expect(result.stderr).toBe("");
  expect(result.outcome.status).toBe("complete");
  const timeline = createTimeline(result.events);
  expect(timeline.calls.map((call) => [call.callId, call.name, call.line])).toEqual([
    [1, "<module>", null], [2, "total", 4], [3, "double", 0], [4, "double", 0],
  ]);
  expect(indexSequence(timeline).arrows.map(({ seq, kind, call, parent }) =>
    [kind, parent.callId, call.callId, timeline.steps[seq]!.line],
  )).toEqual([
    ["call", 1, 2, 4], ["call", 2, 3, 0], ["return", 2, 3, 5],
    ["call", 2, 4, 0], ["return", 2, 4, 6], ["return", 1, 2, 10],
  ]);
  expect(result.events.filter((e) => e.kind === "line" && e.line === 1)).toHaveLength(2);
});

it("tracks recursive concise arrows and only the branch taken without changing strict semantics", async () => {
  const source = [
    '"use strict";',
    "function unused() { throw 0; }",
    "function strict() { return this === undefined; }",
    "const factorial = n => n === 1 ? 1 : n * factorial(n - 1);",
    "console.log(strict() && factorial(4));",
  ].join("\n");
  const result = await processRecorder([script])(request(source));
  expect(result.stdout).toBe("24\n");
  const { calls, exits } = createTimeline(result.events);
  expect(calls.map((call) => [call.name, call.parentCallId])).toEqual([
    ["<module>", null], ["strict", 1], ["factorial", 1], ["factorial", 3],
    ["factorial", 4], ["factorial", 5],
  ]);
  expect([...exits.keys()]).toEqual([2, 6, 5, 4, 3, 1]);
});

it("returns to each observed call site, even across lines or twice on a line", async () => {
  const source = [
    'const title = "위치";\u2028function twice(n) { return n * 2; }',
    "const answer =",
    "  twice(",
    "    twice(2)",
    "  );",
    "console.log(twice(answer), twice(3));",
  ].join("\r\n");
  const result = await processRecorder([script])(request(source));
  expect(result.stdout).toBe("16 6\n");
  const timeline = createTimeline(result.events);
  expect(timeline.calls.slice(1).map(({ callId, line, parentLine }) => [callId, line, parentLine]))
    .toEqual([[2, 0, 3], [3, 0, 2], [4, 0, 5], [5, 0, 5]]);
  for (const call of timeline.calls.slice(1)) {
    const exit = timeline.exits.get(call.callId)!;
    expect(timeline.steps[exit.seq]!.line).toBe(call.parentLine);
  }
});

it("keeps the caller location unknown when a dependency invokes a callback", async () => {
  await writeFile(join(cwd, "invoke.cjs"), "module.exports = fn => fn(5);");
  const result = await processRecorder([script])(request([
    'const invoke = require("./invoke.cjs");',
    "function double(n) { return n * 2; }",
    "console.log(invoke(double));",
  ].join("\n")));
  expect(result.stdout).toBe("10\n");
  const timeline = createTimeline(result.events);
  expect(timeline.calls).toHaveLength(2);
  expect(timeline.calls[1]).toMatchObject({ name: "double", line: 1, parentLine: null });
  expect(timeline.steps[timeline.exits.get(2)!.seq]!.line).toBeNull();
});
