import { execFileSync } from "node:child_process";
import { getEventListeners } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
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
  vi.useRealTimers();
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

it("keeps exit callback calls and output in the same completed recording", async () => {
  const result = await record(
    request("import atexit\n@atexit.register\ndef goodbye():\n    print('bye')"),
  );
  expect(result.outcome.status).toBe("complete");
  expect(result.stdout).toBe("bye\n");
  const calls = result.events.filter((event) => event.kind === "call");
  expect(calls.map((event) => [event.name, event.parentCallId])).toEqual([
    ["<module>", null],
    ["goodbye", null],
  ]);
  expect(result.events.at(-1)).toMatchObject({ kind: "return", callId: 2 });
});

it("runs a custom exception hook once without losing the original error", async () => {
  const run = request(
    [
      "import sys",
      "def report(kind, error, trace):",
      "    print(kind.__name__)",
      "    with open('report', 'a') as log: log.write(str(trace.tb_lineno))",
      "sys.excepthook = report",
      "raise ValueError('example')",
    ].join("\n"),
  );
  const result = await record(run);
  expect(result.outcome).toEqual({ status: "exception", name: "ValueError", line: 5 });
  expect(result.stdout).toBe("ValueError\n");
  expect(result.stderr).toBe("");
  expect(await readFile(join(cwd, "report"), "utf8")).toBe("6");
  expect(result.events.filter((e) => e.kind === "call").map((e) => e.name)).toEqual([
    "<module>",
    "report",
  ]);
});

it("reports an unhandled exit callback error even when CPython exits with zero", async () => {
  const result = await record(
    request("import atexit\n@atexit.register\ndef goodbye():\n    1 / 0"),
  );
  expect(result.outcome).toEqual({ status: "exception", name: "ZeroDivisionError", line: 3 });
  expect(result.stderr).toContain("ZeroDivisionError");
  expect(result.events.at(-1)).toMatchObject({ kind: "return", callId: 2 });
  expect((await record(request(example))).outcome.status).toBe("complete");
});

it.runIf(process.platform !== "win32")(
  "keeps a forked process out of the parent trace and its final packet",
  async () => {
    const result = await record(
      request(
        [
          "import os, sys",
          "def child(): print('child')",
          "def parent(): print('parent')",
          "pid = os.fork()",
          "if not pid:",
          "    child()",
          "    sys.exit(0)",
          "os.waitpid(pid, 0)",
          "parent()",
        ].join("\n"),
      ),
    );
    expect(result.outcome.status).toBe("complete");
    expect(result.stdout).toBe("child\nparent\n");
    expect(result.stderr).toBe("");
    expect(result.events.filter((e) => e.kind === "call").map((e) => e.name)).toEqual([
      "<module>",
      "parent",
    ]);
  },
);

it("keeps shutdown output without claiming that an unobserved destructor was traced", async () => {
  const source = "class C:\n    def __del__(self): print('cleanup')\nc = C()\n";
  const pending = await record(request(source));
  expect(pending.stdout).toBe("cleanup\n");
  expect(pending.outcome.status).toBe("pendingFinalizers");
  expect(pending.events.at(-1)).toMatchObject({ kind: "return", callId: 1 });
  const released = await record(request(source + "del c"));
  expect(released.stdout).toBe("cleanup\n");
  expect(released.outcome.status).toBe("complete");
  expect(released.events.filter((e) => e.kind === "call" && e.name === "__del__")).toHaveLength(1);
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

it("does not spawn a previously cancelled run", async () => {
  const result = await record({ ...request(example), signal: AbortSignal.abort() });
  expect(result.outcome.status).toBe("stopped");
  expect(result.stdout).toBe("");
  expect(result.events).toEqual([]);
});

it("keeps a 10 second deadline and clears the timer and abort listener on close", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const run = request("import time\ntime.sleep(0.5)");
  const result = record(run);
  vi.advanceTimersByTime(9999);
  expect(vi.getTimerCount()).toBe(1);
  vi.advanceTimersByTime(1);
  expect((await result).outcome.status).toBe("timeout");
  expect(vi.getTimerCount()).toBe(0);
  expect(getEventListeners(run.signal, "abort")).toHaveLength(0);
});

it("times out a sleeping CPython process and keeps partial events", async () => {
  const run = request("import time\nprint(23)\ntime.sleep(1.5)");
  const result = await pythonRecorder(script, 600)(run);
  expect(result.outcome.status).toBe("timeout");
  expect(result.events.at(-1)).toMatchObject({ kind: "line", line: 2 });
  expect(result.stdout).toBe("23\n");
  expect(getEventListeners(run.signal, "abort")).toHaveLength(0);
  expect((await record(request(example))).stdout).toBe("14\n");
});

it("stops a running program even when it ignores termination and allows a fresh run", async () => {
  const abort = new AbortController();
  const run = request(
    "import signal, time\nsignal.signal(signal.SIGTERM, signal.SIG_IGN)\nprint('ready')\nopen('ready', 'w').close()\ntime.sleep(2)\nprint('late')",
  );
  const pending = record({ ...run, signal: abort.signal });
  await vi.waitFor(() => expect(existsSync(join(cwd, "ready"))).toBe(true));
  abort.abort();
  const result = await pending;
  expect(result.outcome.status).toBe("stopped");
  expect(result.stdout).toBe("ready\n");
  expect(result.events.length).toBeGreaterThan(0);
  expect(getEventListeners(abort.signal, "abort")).toHaveLength(0);
  expect((await record(request(example))).stdout).toBe("14\n");
});

it("terminates infinite loops and excessive output at the collection limits", async () => {
  const loop = await record(request("n = 0\nwhile True:\n    n += 1"));
  expect(loop.outcome.status).toBe("eventLimit");
  expect(loop.events).toHaveLength(10000);
  expect(loop.events.at(-1)?.line).toBeOneOf([1, 2]);
  const flood = await record(request("print('x' * 2000000)"));
  expect(flood.outcome.status).toBe("outputLimit");
  expect(flood.stdout).toHaveLength(1024 * 1024);
  expect(flood.events.at(-1)).toMatchObject({ kind: "line", line: 0 });
  expect((await record(request(example))).stdout).toBe("14\n");
});

it.runIf(process.platform !== "win32").each([
  ["stopped", "time.sleep(2)", "dev"],
  ["complete", "print(14)", "dev"],
  ["exception", "1 / 0", "dev"],
  ["complete", "print(14)", "None"],
])(
  "stops a child when the parent ends with %s (%s, stdout=%s)",
  async (outcome, ending, stdout) => {
    const abort = new AbortController();
    const descendant = [
      "import signal, time",
      "signal.signal(signal.SIGTERM, signal.SIG_IGN)",
      "open('started', 'w').close()",
      "time.sleep(0.8)",
      "open('leaked', 'w').close()",
    ].join("\n");
    const run = request(
      [
        "import os, subprocess, sys, time",
        "dev = subprocess.DEVNULL",
        "subprocess.Popen([sys.executable, '-I', '-S', '-c', " +
          JSON.stringify(descendant) +
          "], stdin=dev, stdout=" +
          stdout +
          ", stderr=dev)",
        "while not os.path.exists('started'): time.sleep(0.01)",
        ending,
      ].join("\n"),
    );
    const pending = record({ ...run, signal: abort.signal });
    await vi.waitFor(() => expect(existsSync(join(cwd, "started"))).toBe(true));
    if (outcome === "stopped") abort.abort();
    const result = await pending;
    expect(result.outcome.status).toBe(outcome);
    if (outcome === "complete") expect(result.stdout).toBe("14\n");
    if (outcome === "exception") expect(result.stderr).toContain("ZeroDivisionError");
    expect(getEventListeners(abort.signal, "abort")).toHaveLength(0);
    await new Promise((resolve) => setTimeout(resolve, 850));
    expect(existsSync(join(cwd, "leaked"))).toBe(false);
  },
);
