import { getEventListeners } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { buildAnalyzer } from "../../scripts/buildAnalyzer.mjs";
import { createNodeIndex } from "../../src/host/nodeIndex";
import { processRecorder } from "../../src/host/recordProcess";
import { scriptRecorder } from "../../src/host/scriptRecorder";
import { analyzeScript } from "../../src/javascript/analyze";
import { classRelations } from "../../src/shared/classes";
import { indexDefinitions } from "../../src/shared/definitions";
import { createTimeline, indexSequence } from "../../src/shared/playback";
import { maxEvents, maxOutputBytes } from "../../src/shared/recording";
import type { TraceEvent } from "../../src/shared/trace";
import { scriptExample } from "../examples";

let cwd: string;
let script: string;
let example: string;
beforeAll(async () => {
  cwd = await mkdtemp(join(tmpdir(), "visyntax 기록 # "));
  script = join(cwd, "javascript.cjs");
  example = join(cwd, "두 번 (1).js");
  await writeFile(example, "");
  await buildAnalyzer(cwd);
});
afterAll(() => rm(cwd, { recursive: true, force: true }));

function request(source: string) {
  return {
    source,
    cwd,
    executable: process.execPath,
    fileName: example,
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
  const result = await scriptRecorder(script, "javascript")(run);
  expect(result.outcome.status).toBe("complete");
  expect(await readFile(join(cwd, "count"), "utf8")).toBe("1");
  expect(result.stdout).toContain([await realpath(run.fileName), run.fileName, await realpath(cwd)].join(" "));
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

it.each(["javascript", "typescript"] as const)("preserves both return lines of the %s example", async (language) => {
  const result = await scriptRecorder(script, language)(request(scriptExample(language)));
  expect(result.stdout).toBe("14\n");
  expect(result.stderr).toBe("");
  expect(result.outcome.status).toBe("complete");
  const timeline = createTimeline(result.events);
  expect(timeline.calls.map((call) => [call.callId, call.name, call.line, call.parentLine])).toEqual([
    [1, "<module>", null, null], [2, "total", 4, 10], [3, "double", 0, 5], [4, "double", 0, 6],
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
  const result = await scriptRecorder(script, "javascript")(request(source));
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
  const result = await scriptRecorder(script, "javascript")(request(source));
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
  const result = await scriptRecorder(script, "javascript")(request([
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

it("skips type-only lines and preserves original typed call sites", async () => {
  const run = request([
    "interface Box {",
    "  value: number;",
    "}",
    "type Value = Box['value'];",
    "const read = <T extends Box>(box: T): Value => box.value;",
    "const num: number =",
    "  read<Box>({ value: 7 } as Box);",
    "console.log(num!);",
  ].join("\r\n"));
  run.fileName = join(cwd, "형식.ts");
  await writeFile(run.fileName, run.source);
  const result = await scriptRecorder(script, "typescript")(run);
  expect(result.stdout).toBe("7\n");
  expect(result.stderr).toBe("");
  expect(result.outcome.status).toBe("complete");
  expect(createTimeline(result.events).calls[1]).toMatchObject({ name: "read", line: 4, parentLine: 6 });
  expect(result.events.filter((e) => e.line !== null && e.line < 4)).toEqual([]);
});

function observedCalls(source: string, events: TraceEvent[]) {
  const analysis = analyzeScript(source, "javascript");
  if (analysis.status !== "ready") throw new Error(analysis.status);
  const index = createNodeIndex(1, analysis.nodes);
  return createTimeline(events, indexDefinitions(index.nodes).resolve).calls;
}

it("distinguishes inherited methods and super calls by their actual definitions", async () => {
  const source = [
    "class Parent {",
    "  constructor(n) { this.n = n; }",
    "  get value() { return this.n; }",
    "  twice() { return this.value * 2; }",
    "}",
    "class Child extends Parent {",
    "  constructor(n) { super(n); }",
    "  twice() { return super.twice() + 1; }",
    "  static run() { return new Child(2).twice(); }",
    "}",
    "console.log(Child.run());",
  ].join("\n");
  const result = await scriptRecorder(script, "javascript")(request(source));
  expect(result.stdout).toBe("5\n");
  const calls = observedCalls(source, result.events);
  expect(calls.slice(1).map((c) => [c.definition?.label, c.line, c.parentCallId, c.parentLine])).toEqual([
    ["Child.static run", 8, 1, 10],
    ["Child.constructor", 6, 2, 8],
    ["Parent.constructor", 1, 3, 6],
    ["Child.twice", 7, 2, 8],
    ["Parent.twice", 3, 5, 7],
    ["Parent.get value", 2, 6, 3],
  ]);
});

it("keeps real callback and object method names and does not guess ambiguous definitions", async () => {
  const source = [
    "const first = x => x + 1, last = x => x - 1;",
    "const box = { double(n) { return first(n) + last(n); } };",
    "console.log([1,2].map(box.double).map(n => n + 1).join(','));",
  ].join("\n");
  const result = await scriptRecorder(script, "javascript")(request(source));
  expect(result.stdout).toBe("3,5\n");
  const calls = observedCalls(source, result.events);
  expect(calls.slice(1).map((c) => c.name)).toEqual([
    "double", "first", "last", "double", "first", "last", "이름 없는 함수", "이름 없는 함수",
  ]);
  expect(calls.every((call) => !call.definition)).toBe(true);
});

it("links computed TypeScript methods by their original names and declaration lines", async () => {
  const source = [
    "class Example {",
    '  ["foo" as const]() { return 7; }',
    '  static ["두 번째" satisfies string](): number { return 2; }',
    "}",
    'console.log(new Example().foo(), Example["두 번째"]());',
  ].join("\r\n");
  const { stdout, events } = await scriptRecorder(script, "typescript")(request(source));
  expect(stdout).toBe("7 2\n");
  const analysis = analyzeScript(source, "typescript");
  if (analysis.status !== "ready") throw new Error(analysis.status);
  const index = indexDefinitions(createNodeIndex(1, analysis.nodes).nodes);
  const timeline = createTimeline(events, index.resolve);
  const first = '["foo" as const]';
  const second = 'static ["두 번째" satisfies string]';
  expect(timeline.calls.slice(1).map((call) => [call.name, call.line, call.parentLine]))
    .toEqual([[first, 1, 4], [second, 2, 4]]);
  const { steps } = classRelations(index, timeline);
  expect(steps.map((s) => [s.kind, s.call.definition?.label])).toEqual([
    ["call", "Example." + first], ["return", "Example." + first],
    ["call", "Example." + second], ["return", "Example." + second],
  ]);
});

it("runs the approved program as the CommonJS main file", async () => {
  const run = request("if (require.main === module) console.log('진입');");
  await writeFile(run.fileName, 'console.log("디스크");');
  const result = await scriptRecorder(script, "javascript")(run);
  expect(result.stdout).toBe("진입\n");
  expect(result.outcome.status).toBe("complete");
});

it.each(["javascript", "typescript"] as const)("runs %s imports and exports from the approved entry only", async (language) => {
  const run = request([
    'import { basename } from "node:path";',
    'import { fileURLToPath } from "node:url";',
    "export function name() { return basename(fileURLToPath(import.meta.url)); }",
    "console.log(name());",
  ].join("\n"));
  const file = language === "typescript" ? "한 번.mts" : "한 번.js";
  run.fileName = join(cwd, file);
  await writeFile(run.fileName, 'throw new Error("changed after approval");');
  const result = await scriptRecorder(script, language)(run);
  expect(result.stdout).toBe(file + "\n");
  expect(result.stderr).toBe("");
  expect(result.outcome.status).toBe("complete");
  const timeline = createTimeline(result.events);
  expect(timeline.calls).toHaveLength(2);
  expect(timeline.calls[1]).toMatchObject({ name: "name", line: 2, parentLine: 3 });
  expect(result.events.filter((e) => e.kind === "line").map((e) => e.line)).toEqual([3, 2]);
});

it.each([
  ["javascript", "mjs"],
  ["javascript", "cjs"],
  ["typescript", "mts"],
  ["typescript", "cts"],
] as const)("resolves a symlinked %s entry from its target (.%s)", async (language, extension) => {
  const linked = await mkdtemp(join(cwd, "링크-"));
  const actual = await mkdtemp(join(cwd, "원본-"));
  const fileName = join(linked, "진입." + extension);
  const target = join(actual, "원본." + extension);
  await writeFile(target, "throw new Error('디스크');");
  await symlink(target, fileName, "file");
  await writeFile(join(linked, "value.cjs"), "module.exports = '링크';");
  await writeFile(join(actual, "value.cjs"), "module.exports = '원본';");
  const esm = extension.startsWith("m");
  const run = request([
    esm ? "import value from './value.cjs';" : "const value = require('./value.cjs');",
    esm ? "console.log(import.meta.filename);" : "console.log(__filename);",
    "console.log(value, process.argv[1], process.cwd());",
  ].join("\n"));
  const result = await scriptRecorder(script, language)({ ...run, cwd: linked, fileName });
  const paths = ["원본", fileName, await realpath(linked)].join(" ");
  expect(result.stdout).toBe([await realpath(target), paths, ""].join("\n"));
  expect(result.stderr).toBe("");
  expect(result.outcome.status).toBe("complete");
  expect(result.events.filter((e) => e.kind === "call")).toHaveLength(1);
});

it("stops before executing the entry if its symlink target disappeared", async () => {
  const run = request("console.log('실행 금지');");
  run.fileName = join(cwd, "사라진 파일.js");
  await symlink(join(cwd, "없는 대상.js"), run.fileName, "file");
  const result = await scriptRecorder(script, "javascript")(run);
  expect(result.stdout).toBe("");
  expect(result.outcome).toMatchObject({ status: "exception", line: null });
  expect(result.events.some((e) => e.kind === "line")).toBe(false);
});

it("observes only executed single statements, including labelled loops and switch branches", async () => {
  const source = [
    "let total = 0;",
    "outer: for (let n = 1; n <= 3; n++)",
    "  if (n === 2)",
    "    continue outer;",
    "  else",
    "    total += n;",
    "switch (total) {",
    "  case 4:",
    "    total++;",
    "    break;",
    "  default:",
    "    total = -1;",
    "}",
    "if (total > 0)",
    "  console.log(total);",
    "else",
    "  console.log('다른 가지');",
  ].join("\n");
  const result = await scriptRecorder(script, "javascript")(request(source));
  expect(result.stdout).toBe("5\n");
  expect(result.outcome.status).toBe("complete");
  expect(result.events.filter((e) => e.kind === "line").map((e) => e.line))
    .toEqual([0, 1, 2, 5, 2, 3, 2, 5, 6, 8, 9, 13, 14]);
});

it.each([
  ["javascript", "async function later() {}", "unsupportedAsync"],
  ["javascript", "function* later() { yield 1; }", "unsupportedAsync"],
  ["javascript", "await Promise.resolve();", "unsupportedAsync"],
  ["typescript", "enum Color { Red, Blue }", "unsupportedTypeScript"],
  ["typescript", "class Box { constructor(public n: number) {} }", "unsupportedTypeScript"],
] as const)("does not run even the first statement before rejecting %s %s", async (language, syntax, status) => {
  const result = await scriptRecorder(script, language)(request("console.log(1);\n" + syntax));
  expect(result.outcome).toEqual({ status });
  expect(result.events).toEqual([]);
  expect(result.stdout).toBe("");
  expect(result.stderr).toBe("");
});

it("reports missing Node.js features before entering the file", async () => {
  const olderNode = join(cwd, "older.cjs");
  await writeFile(olderNode, 'require("node:module").registerHooks = undefined;');
  const record = processRecorder(["--require", olderNode, script, "javascript"]);
  const result = await record(request("console.log('실행하면 안 됨');"));
  expect(result).toEqual({
    outcome: { status: "unsupportedRuntime" }, events: [], stdout: "", stderr: "",
  });
});

it.each(["javascript", "typescript"] as const)("keeps the innermost original %s error line as frames unwind", async (language) => {
  const run = request([
    language === "typescript" ? "type Value = number;" : "",
    (language === "typescript" ? "export " : "") + "function inner() {",
    "  console.error('먼저');",
    "  throw new RangeError('범위 오류');",
    "}",
    "function outer() { return inner(); }",
    "console.log('시작');",
    "outer();",
    "console.log('끝');",
  ].join("\n"));
  const result = await scriptRecorder(script, language)(run);
  expect(result.outcome).toEqual({ status: "exception", name: "RangeError", line: 3 });
  expect(result.stdout).toBe("시작\n");
  expect(result.stderr).toBe("먼저\nRangeError: 범위 오류\n");
  expect(result.events.filter((e) => e.kind === "exception").map((e) => [e.callId, e.line]))
    .toEqual([[3, 3], [2, 5], [1, 7]]);
  expect(result.events.at(-1)).toMatchObject({ kind: "exception", name: "RangeError", callId: 1 });
});

it("distinguishes a caught exception from a later failure without inspecting thrown objects", async () => {
  const result = await scriptRecorder(script, "javascript")(request([
    "function fail() { null.value; }",
    "try { fail(); } catch (error) { console.log(error.name); }",
    "throw { get name() { console.log('읽음'); } };",
  ].join("\n")));
  expect(result.stdout).toBe("TypeError\n");
  expect(result.outcome).toEqual({ status: "exception", name: "throw", line: 2 });
  expect(result.events.filter((e) => e.kind === "exception").map((e) => [e.name, e.line]))
    .toEqual([["TypeError", 0], ["throw", 2]]);
});

it.each([
  ["javascript", "new ValidationError('입력 오류')", "TypeError", "입력 오류"],
  ["typescript", "new SpecificError()", "검증 오류", "다시 입력하세요"],
] as const)("reads inherited %s error names and messages from data properties", async (language, value, name, message) => {
  const result = await scriptRecorder(script, language)(request([
    "class ValidationError extends TypeError {}",
    "class DomainError extends ValidationError {}",
    "DomainError.prototype.name = '검증 오류';",
    "DomainError.prototype.message = '다시 입력하세요';",
    "class SpecificError extends DomainError {}",
    `function fail() { throw ${value}; }`,
    "fail();",
  ].join("\n")));
  expect(result.outcome).toEqual({ status: "exception", name, line: 5 });
  expect(result.stderr).toBe(name + ": " + message + "\n");
  expect(result.events.filter((e) => e.kind === "exception").map((e) => e.name)).toEqual([name, name]);
});

it("does not invoke getters or proxy traps while following an error prototype", async () => {
  const result = await scriptRecorder(script, "javascript")(request([
    "const trap = () => { console.log('부수 효과'); };",
    "const proxy = new Proxy(Error.prototype, { getPrototypeOf: trap, getOwnPropertyDescriptor: trap });",
    "const parent = Object.create(proxy, { name: { get: trap } });",
    "const error = Object.setPrototypeOf(new Error(), Object.create(parent));",
    "throw error;",
  ].join("\n")));
  expect(result.outcome).toEqual({ status: "exception", name: "Error", line: 4 });
  expect(result.stderr).toBe("Error\n");
  expect(result.stdout).toBe("");
  expect(createTimeline(result.events).calls).toHaveLength(1);
});

it("still completes when the caller catches a thrown value", async () => {
  const result = await scriptRecorder(script, "javascript")(request([
    "function stop() { throw 42; }",
    "try { stop(); } catch (n) { console.log(n); }",
  ].join("\n")));
  expect(result.outcome.status).toBe("complete");
  expect(result.stdout).toBe("42\n");
  expect(result.events.filter((e) => e.kind === "exception"))
    .toEqual([expect.objectContaining({ name: "throw", callId: 2, line: 0 })]);
});

it("never invents a return or a successful completion for process.exit", async () => {
  const run = request("console.log(1);\nprocess.exit(0);\nconsole.log(2);");
  const result = await scriptRecorder(script, "javascript")(run);
  expect(result.outcome.status).toBe("interrupted");
  expect(result.stdout).toBe("1\n");
  expect(result.events.at(-1)).toMatchObject({ kind: "line", callId: 1, line: 1 });
});

it("keeps late callbacks distinct from the synchronous module without guessing a parent", async () => {
  const run = request([
    "function later() { console.log(2); }",
    "process.on('exit', () => console.log(3));",
    "queueMicrotask(later);",
    "console.log(1);",
  ].join("\n"));
  const result = await scriptRecorder(script, "javascript")(run);
  expect(result.stdout).toBe("1\n2\n3\n");
  expect(result.outcome.status).toBe("deferredCallbacks");
  const { calls, exits } = createTimeline(result.events);
  expect(calls.map((c) => [c.name, c.parentCallId])).toEqual([
    ["<module>", null], ["later", null], ["이름 없는 함수", null],
  ]);
  expect([...exits.keys()]).toEqual([1, 2, 3]);
});

it.each([
  ["javascript", "setImmediate(function register() {"],
  ["typescript", "process.once('beforeExit', function register() {"],
] as const)("observes %s exit handlers registered after the module returns", async (language, schedule) => {
  const result = await scriptRecorder(script, language)(request([
    "function write() { console.log('종료'); }",
    "process.once('exit', function first() { console.log('먼저'); });",
    schedule,
    "  process.on('exit', function cleanup() { write(); });",
    "});",
  ].join("\n")));
  expect(result.stdout).toBe("먼저\n종료\n");
  expect(result.outcome.status).toBe("deferredCallbacks");
  const { calls, exits } = createTimeline(result.events);
  expect(calls.map((c) => [c.name, c.parentCallId])).toEqual([
    ["<module>", null], ["register", null], ["first", null], ["cleanup", null], ["write", 4],
  ]);
  expect([...exits.keys()]).toEqual([1, 2, 3, 5, 4]);
  expect(result.events.at(-1)).toMatchObject({ kind: "return", callId: 4, line: 3 });
});

it("avoids reporting success before a later callback fails", async () => {
  const run = request("setImmediate(() => {\n  throw new Error('나중');\n});");
  const result = await scriptRecorder(script, "javascript")(run);
  expect(result.outcome).toEqual({ status: "exception", name: "Error", line: 1 });
  expect(result.stderr).toBe("Error: 나중\n");
});

it("does not inherit extension variables or load modules through NODE_OPTIONS", async () => {
  await writeFile(join(cwd, "preload.cjs"), 'console.log("자동 로드");');
  vi.stubEnv("NODE_OPTIONS", "--require=./preload.cjs");
  vi.stubEnv("VISYNTAX_TEST_PARENT", "fixture");
  try {
    const run = request('console.log("VISYNTAX_TEST_PARENT" in process.env);');
    const result = await scriptRecorder(script, "javascript")(run);
    expect(result.outcome.status).toBe("complete");
    expect(result.stdout).toBe("false\n");
    expect(result.stderr).toBe("");
  } finally {
    vi.unstubAllEnvs();
  }
});

it("stops at the event limit before running a following statement", async () => {
  const run = request([
    "let n = 0;",
    "for (let i = 0; i < " + (maxEvents - 3) + "; i++) n++;",
    "require('node:fs').writeFileSync('after-limit', '1');",
  ].join("\n"));
  const result = await scriptRecorder(script, "javascript")(run);
  expect(result.outcome.status).toBe("eventLimit");
  expect(result.events).toHaveLength(maxEvents);
  expect(result.events.at(-1)).toMatchObject({ kind: "line", line: 1, seq: maxEvents });
  expect(existsSync(join(cwd, "after-limit"))).toBe(false);
  expect(getEventListeners(run.signal, "abort")).toHaveLength(0);
});

it("keeps partial observations when the combined output budget runs out", async () => {
  const result = await scriptRecorder(script, "javascript")(request([
    "console.error('notice');",
    "process.stdout.write('x'.repeat(" + maxOutputBytes + "));",
  ].join("\n")));
  expect(result.outcome.status).toBe("outputLimit");
  expect(Buffer.byteLength(result.stdout + result.stderr)).toBe(maxOutputBytes);
  expect(result.events[0]).toMatchObject({ frame: "module" });
});

it("interrupts a busy Node.js process and allows a fresh TypeScript run", async () => {
  const run = request([
    'require("node:fs").writeFileSync("started", "1");',
    "while (true) {}",
  ].join("\n"));
  const abort = new AbortController();
  const record = scriptRecorder(script, "typescript");
  const pending = record({ ...run, signal: abort.signal });
  try {
    await vi.waitFor(() => expect(existsSync(join(cwd, "started"))).toBe(true), { timeout: 3000 });
  } finally {
    abort.abort();
  }
  const result = await pending;
  expect(result.outcome.status).toBe("stopped");
  expect(result.events.length).toBeGreaterThan(1);
  expect(getEventListeners(abort.signal, "abort")).toHaveLength(0);
  const retry = await record(request(scriptExample("typescript")));
  expect(retry.outcome.status).toBe("complete");
  expect(retry.stdout).toBe("14\n");
});

it("keeps the valid prefix on timeout and starts no process for an aborted request", async () => {
  const record = scriptRecorder(script, "javascript", 1500);
  const run = request("console.log(23);\nwhile (true) {}");
  const result = await record(run);
  expect(result.outcome.status).toBe("timeout");
  expect(result.stdout).toBe("23\n");
  expect(result.events.at(-1)).toMatchObject({ kind: "line", line: 1 });
  expect(getEventListeners(run.signal, "abort")).toHaveLength(0);
  const aborted = await record({ ...run, signal: AbortSignal.abort() });
  expect(aborted).toEqual({ outcome: { status: "stopped" }, events: [], stdout: "", stderr: "" });
  const missing = await record({ ...run, executable: join(cwd, "missing") });
  expect(missing.outcome.status).toBe("noInterpreter");
  expect(missing.events).toEqual([]);
});

it("preserves function declarations sharing a var or parameter and capturing block bindings", async () => {
  const run = request([
    "function shared() {",
    "  'use strict';",
    "  var get;",
    "  const base = 3;",
    "  return get();",
    "  function get() { return base + 1; }",
    "}",
    "function shadow(param) {",
    "  const before = param;",
    "  function param() { return 123; }",
    "  return [param === arguments[0], param.name, before()];",
    "}",
    "console.log(shared(), ...shadow(22));",
  ].join("\n"));
  const result = await scriptRecorder(script, "javascript")(run);
  expect(result.outcome.status).toBe("complete");
  expect(result.stdout).toBe("4 true param 123\n");
  expect(result.stderr).toBe("");
  expect(createTimeline(result.events).calls.slice(1).map((c) => [c.name, c.line]))
    .toEqual([["shared", 0], ["get", 5], ["shadow", 7], ["param", 9]]);
});

it("keeps the original error across a finally that calls another function", async () => {
  const result = await scriptRecorder(script, "javascript")(request([
    "function fail() {",
    "  throw new Error('처음');",
    "}",
    "function clean() { console.log('정리'); }",
    "function outer() {",
    "  try { fail(); }",
    "  finally { clean(); }",
    "}",
    "outer();",
  ].join("\n")));
  expect(result.stdout).toBe("정리\n");
  expect(result.outcome).toEqual({ status: "exception", name: "Error", line: 1 });
  const calls = createTimeline(result.events).calls;
  expect(calls.map((c) => c.name)).toEqual(["<module>", "outer", "fail", "clean"]);
  expect(result.events.filter((e) => e.kind === "exception").map((e) => [e.callId, e.line]))
    .toEqual([[3, 1], [2, 5], [1, 8]]);
  const propagation = result.events.find((e) => e.kind === "exception" && e.callId === 2)!;
  expect(propagation.seq).toBeLessThan(calls[3]!.seq);
});

it("reports only the escaping error when finally throws a different error", async () => {
  const result = await scriptRecorder(script, "javascript")(request([
    "try {",
    "  throw new Error('이전');",
    "} finally {",
    "  throw new TypeError('마지막');",
    "}",
  ].join("\n")));
  expect(result.outcome).toEqual({ status: "exception", name: "TypeError", line: 3 });
  expect(result.events.filter((e) => e.kind === "exception").map((e) => e.line)).toEqual([1, 3]);
});

it.each([
  ["javascript", "new Error('다시')", "Error"],
  ["typescript", "42", "throw"],
] as const)("treats a caught %s value thrown again as a new failure", async (language, value, name) => {
  const result = await scriptRecorder(script, language)(request([
    `const error = ${value};`,
    "try {",
    "  try { throw error; } finally {}",
    "} catch {}",
    "throw error;",
  ].join("\n")));
  expect(result.outcome).toEqual({ status: "exception", name, line: 4 });
  expect(result.events.filter((e) => e.kind === "exception").map((e) => e.line)).toEqual([2, 4]);
});

it("restores only the pending exception when a finally handles another failure", async () => {
  const result = await scriptRecorder(script, "javascript")(request([
    "function original() { throw new RangeError('처음'); }",
    "try { original(); } finally {",
    "  try {",
    "    try { throw '안쪽'; } finally { console.log('정리'); }",
    "  } catch {}",
    "}",
  ].join("\n")));
  expect(result.stdout).toBe("정리\n");
  expect(result.outcome).toEqual({ status: "exception", name: "RangeError", line: 0 });
  expect(result.events.filter((e) => e.kind === "exception").map((e) => [e.callId, e.line]))
    .toEqual([[2, 0], [1, 1], [1, 3]]);
});

it("tracks statements in static initialization without inventing a constructor", async () => {
  const result = await scriptRecorder(script, "javascript")(request([
    "class Example {",
    "  static {",
    "    const value = 7;",
    "    this.result = value * 2;",
    "  }",
    "}",
    "console.log(Example.result);",
  ].join("\n")));
  expect(result.stdout).toBe("14\n");
  expect(result.events.filter((e) => e.kind === "line").map((e) => e.line))
    .toEqual([0, 2, 3, 6]);
  expect(createTimeline(result.events).calls).toHaveLength(1);
});

it("stops queued work on an uncaught error, preserving only the exit handler", async () => {
  const result = await scriptRecorder(script, "javascript")(request([
    "process.on('exit', () => console.log('종료'));",
    "queueMicrotask(() => console.log('예약'));",
    "setTimeout(() => console.log('나중'), 10);",
    "throw new Error('실패');",
  ].join("\n")));
  expect(result.outcome).toEqual({ status: "exception", name: "Error", line: 3 });
  expect(result.stdout).toBe("종료\n");
  expect(result.stderr).toBe("Error: 실패\n");
});

it("leaves the choice of how to exit to a user-defined exception handler", async () => {
  const result = await scriptRecorder(script, "javascript")(request([
    "process.on('uncaughtException', e => console.log(e.message));",
    "queueMicrotask(() => console.log('예약'));",
    "throw new Error('처리');",
  ].join("\n")));
  expect(result.stdout).toBe("처리\n예약\n");
  expect(result.stderr).toBe("");
  expect(result.outcome.status).toBe("interrupted");
});

it.each(["javascript", "typescript"] as const)(
  "preserves a prepended one-time exception handler in %s",
  async (language) => {
    const result = await scriptRecorder(script, language)(request([
      "process.prependOnceListener('uncaughtException', function recover(e) { console.log(e.message); });",
      "setImmediate(function scheduled() { console.log('예약'); });",
      "throw new Error('복구');",
    ].join("\n")));
    expect(result.stdout).toBe("복구\n예약\n");
    expect(result.stderr).toBe("");
    expect(result.outcome.status).toBe("interrupted");
    expect(result.events.filter((e) => e.kind === "call").map((e) => e.name))
      .toEqual(["<module>", "recover", "scheduled"]);
  },
);

it("reports the next uncaught error after a one-time exception handler runs", async () => {
  const result = await scriptRecorder(script, "javascript")(request([
    "process.prependOnceListener('uncaughtException', e => console.log(e.message));",
    "setImmediate(() => { throw new TypeError('두 번째'); });",
    "throw new Error('처음');",
  ].join("\n")));
  expect(result.stdout).toBe("처음\n");
  expect(result.stderr).toBe("TypeError: 두 번째\n");
  expect(result.outcome).toEqual({ status: "exception", name: "TypeError", line: 1 });
});

it.each([
  ["javascript", "function fail() { throw new Error('처음'); }\nfail();"],
  ["typescript", "throw new Error('처음');"],
] as const)("preserves the %s error location before a user exception monitor runs", async (language, failure) => {
  const result = await scriptRecorder(script, language)(request([
    "process.on('uncaughtExceptionMonitor', function observe() { console.log('관측'); });",
    failure,
  ].join("\n")));
  expect(result.stdout).toBe("관측\n");
  expect(result.stderr).toBe("Error: 처음\n");
  expect(result.outcome).toEqual({ status: "exception", name: "Error", line: 1 });
  const monitor = result.events.find((e) => e.kind === "call" && e.name === "observe")!;
  const escaped = result.events.filter((e) => e.kind === "exception" && e.callId === 1);
  expect(escaped).toHaveLength(1);
  expect(escaped[0]!.seq).toBeLessThan(monitor.seq);
});

it("does not present an implicit super call as an observed call on the class declaration", async () => {
  const result = await scriptRecorder(script, "javascript")(request([
    "class Parent {",
    "  constructor(n) { this.value = n; }",
    "}",
    "class Child extends Parent {}",
    "const Other = class extends Parent {};",
    "console.log(new Child(3).value, new Other(4).value);",
  ].join("\n")));
  expect(result.stdout).toBe("3 4\n");
  const timeline = createTimeline(result.events);
  expect(timeline.calls.slice(1).map(({ name, line, parentLine }) => [name, line, parentLine]))
    .toEqual([["constructor", 1, null], ["constructor", 1, null]]);
  for (const call of timeline.calls.slice(1)) {
    expect(timeline.steps[timeline.exits.get(call.callId)!.seq]!.line).toBeNull();
  }
});

it.each([
  "const require = 7;",
  "let module;",
  "const { exports } = {};",
  "class __filename {}",
  "const [__dirname] = [];",
])("detects an ES module from a top-level CommonJS name in %s", async (declaration) => {
  const run = request(declaration + "\nconsole.log(this === undefined);");
  const result = await scriptRecorder(script, "javascript")(run);
  expect(result.stdout).toBe("true\n");
  expect(result.outcome.status).toBe("complete");
});

it("keeps CommonJS for local, var and function bindings of wrapper names", async () => {
  const result = await scriptRecorder(script, "javascript")(request([
    "var module;",
    "function require() { return 7; }",
    "{ const exports = 2; }",
    "console.log(require(), this === module.exports);",
  ].join("\n")));
  expect(result.stdout).toBe("7 true\n");
  expect(result.outcome.status).toBe("complete");
});

it.each([".cjs", ".cts", ".js", ".ts"])(
  "does not execute ESM syntax in a file explicitly marked CommonJS (%s)",
  async (extension) => {
    const folder = await mkdtemp(join(cwd, "common-"));
    await writeFile(join(folder, "package.json"), '{"type":"commonjs"}');
    const fileName = join(folder, "example" + extension);
    const run = request("console.log('실행하면 안 됨');\nexport const value = 7;");
    await writeFile(fileName, run.source);
    const language = extension.endsWith("ts") ? "typescript" : "javascript";
    const result = await scriptRecorder(script, language)({ ...run, cwd: folder, fileName });
    expect(result.stdout).toBe("");
    expect(result.outcome).toMatchObject({ status: "exception", name: "SyntaxError" });
    expect(result.events.filter((e) => e.kind === "line")).toHaveLength(0);
  },
);

it.each(["javascript", "typescript"] as const)(
  "preserves package module semantics without explicit exports in %s",
  async (language) => {
    const folder = await mkdtemp(join(cwd, "module-"));
    await writeFile(join(folder, "package.json"), '{"type":"module"}');
    const fileName = join(folder, language === "javascript" ? "example.js" : "example.ts");
    const run = request("console.log(this === undefined, typeof require);");
    await writeFile(fileName, run.source);
    const result = await scriptRecorder(script, language)({ ...run, cwd: folder, fileName });
    expect(result.stdout).toBe("true undefined\n");
    expect(result.outcome.status).toBe("complete");
  },
);

it("checks the source name and column on the original Node.js 23.5 call site format", async () => {
  const legacy = join(cwd, "legacy.cjs");
  await writeFile(legacy, [
    "const util = require('node:util');",
    "const sites = util.getCallSites;",
    "util.getCallSites = (n, options) => sites(n + 1, options).slice(1).map(s => ({",
    "  scriptName: s.scriptName, functionName: s.functionName,",
    "  lineNumber: s.lineNumber, column: s.columnNumber ?? s.column,",
    "}));",
  ].join("\n"));
  await writeFile(join(cwd, "other.cjs"), "module.exports = fn =>\n  fn(5);");
  const record = processRecorder(["--require", legacy, script, "javascript"]);
  const result = await record(request([
    "const invoke = require('./other.cjs');",
    "function twice(n) { return n * 2; }",
    "console.log(twice(",
    "  twice(2)",
    "), invoke(twice));",
  ].join("\n")));
  expect(result.stdout).toBe("8 10\n");
  const calls = createTimeline(result.events).calls;
  expect(calls.slice(1).map((c) => c.parentLine)).toEqual([3, 2, null]);
});
