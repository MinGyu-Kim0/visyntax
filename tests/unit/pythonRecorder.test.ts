import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { pythonRecorder } from "../../src/host/pythonRecorder";

const executable = execFileSync(
  process.platform === "win32" ? "python" : "python3",
  ["-I", "-S", "-c", "import sys; print(sys.executable)"],
  { encoding: "utf8" },
).trim();
const script = resolve("src/python/record.py");
const record = pythonRecorder(script);
let cwd: string;
beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), "visyntax 기록 "));
});
afterEach(async () => {
  await rm(cwd, { recursive: true, force: true });
});

function request(source: string) {
  return {
    fileName: join(cwd, "예제 (1).py"),
    cwd,
    source,
    executable,
    requestId: 10,
    signal: new AbortController().signal,
  };
}

const example = [
  "def double(n):",
  "    return n * 2",
  "",
  "def total(n):",
  "    first = double(n)",
  "    second = double(n + 1)",
  "    return first + second",
  "",
  "print(total(3))",
].join("\n");

it("records the approved README source once with separate call identities", async () => {
  const run = request(example);
  await writeFile(run.fileName, "raise AssertionError('unexpected disk read')");
  const result = await record(run);
  expect(result.outcome.status).toBe("complete");
  expect(result.stdout).toBe("14\n");
  expect(result.stderr).toBe("");
  const calls = result.events.filter((e) => e.kind === "call");
  expect(calls.map((e) => [e.name, e.callId, e.parentCallId])).toEqual([
    ["<module>", 1, null],
    ["total", 2, 1],
    ["double", 3, 2],
    ["double", 4, 2],
  ]);
  for (const event of result.events.filter((e) => e.kind === "return" && e.callId > 2)) {
    expect(result.events[event.seq]).toMatchObject({ kind: "line", callId: 2 });
  }
});

it("keeps JSON on stdout and stderr out of the trace pipe", async () => {
  const json = '{"schemaVersion":1,"requestId":10,"end":{"status":"complete"}}';
  const result = await record(
    request("import sys\nprint('" + json + "')\nprint('경고😀', file=sys.stderr)"),
  );
  expect(result.stdout).toBe(json + "\n");
  expect(result.stderr).toBe("경고😀\n");
  expect(result.outcome.status).toBe("complete");
  expect(result.events.filter((event) => event.kind === "call")).toHaveLength(1);
});

it("keeps caught exceptions, recursive frames and an unhandled exception separate", async () => {
  const result = await record(
    request(
      "def rec(n):\n    if n: rec(n-1)\n    else: raise RuntimeError()\ntry: rec(2)\nexcept RuntimeError: print('ok')\n1 / 0",
    ),
  );
  expect(result.stdout).toBe("ok\n");
  expect(result.stderr).toContain("ZeroDivisionError");
  expect(result.outcome).toEqual({ status: "exception", name: "ZeroDivisionError", line: 5 });
  expect(result.events.filter((e) => e.kind === "call").map((e) => e.parentCallId)).toEqual([
    null,
    1,
    2,
    3,
  ]);
  expect(result.events.some((e) => e.kind === "exception" && e.name === "RuntimeError")).toBe(true);
});

it("does not promote a missing interpreter or an abrupt exit to success", async () => {
  const missing = await record({ ...request(example), executable: join(cwd, "missing") });
  expect(missing.outcome.status).toBe("noInterpreter");
  expect(missing.events).toEqual([]);
  const abrupt = await record(request("import os\nos._exit(0)"));
  expect(abrupt.outcome.status).toBe("interrupted");
  expect(abrupt.events.at(-1)).toMatchObject({ kind: "line", line: 1 });
  const bad = await record(request("import os\nos.write(3, b'invalid\\n')"));
  expect(bad.outcome.status).toBe("invalidTrace");
  expect(bad.events.at(-1)).toMatchObject({ kind: "line", line: 1 });
  expect((await record(request(example))).outcome.status).toBe("complete");
});
