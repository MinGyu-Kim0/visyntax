import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { expect, it } from "vitest";
import { pythonAnalyzer } from "../../src/host/python";

const executable = process.platform === "win32" ? "python" : "python3";
const script = resolve("src/python/analyze.py");
const analyzer = pythonAnalyzer({ executable, script });
const request = {
  requestId: 1,
  signal: new AbortController().signal,
  source: 'import not_a_module\nprint("한😀", double(3))\nraise AssertionError',
};

it("analyzes an unsaved string using isolated CPython without running its statements", async () => {
  const result = await analyzer(request);
  expect(result.status).toBe("ready");
  if (result.status !== "ready") throw new Error("analysis failed");
  expect(isAbsolute(result.interpreter ?? "")).toBe(true);
  expect(result.nodes[1]).toMatchObject({
    label: "double(3)",
    range: { start: { line: 1, character: 13 }, end: { line: 1, character: 22 } },
  });
  expect(await analyzer({ ...request, source: "f(" })).toMatchObject({ status: "syntaxError" });
});

it("does not treat process failures or an oversized document as empty code", async () => {
  const missing = pythonAnalyzer({ executable: resolve("tests/no-such-python"), script });
  expect(await missing(request)).toEqual({ status: "noInterpreter" });
  expect(await missing({ ...request, source: "😀".repeat(262145) })).toEqual({
    status: "tooLarge",
  });
  expect(await missing({ ...request, signal: AbortSignal.abort() })).toEqual({
    status: "cancelled",
  });
});

it("isolates the tool, validates its response and terminates slow and cancelled processes", async () => {
  const root = await mkdtemp(join(tmpdir(), "visyntax test "));
  try {
    const file = join(root, "check.py");
    const run = pythonAnalyzer({ executable, script: file });
    await writeFile(
      file,
      'import json, sys\nr = json.load(sys.stdin)\nassert sys.flags.isolated and sys.flags.no_site\nprint(json.dumps({"schemaVersion":1, "requestId":r["requestId"], "result":{"status":"ready","nodes":[]}}))',
    );
    expect(await run(request)).toEqual({ status: "ready", nodes: [] });
    await writeFile(file, 'print("unexpected output")');
    expect(await run(request)).toEqual({ status: "failed" });
    await writeFile(file, "import time\ntime.sleep(30)");
    const pending = new AbortController();
    const result = run({ ...request, signal: pending.signal });
    pending.abort();
    expect(await result).toEqual({ status: "cancelled" });
    const slow = pythonAnalyzer({ executable, script: file, timeoutMs: 80 });
    expect(await slow(request)).toEqual({ status: "timeout" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
