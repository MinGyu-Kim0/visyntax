import { build } from "esbuild";
import { getEventListeners } from "node:events";
import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { scriptAnalyzer } from "../../src/host/scriptAnalyzer";

const request = { requestId: 5, signal: new AbortController().signal, source: "double(2)" };
let root: string;
let script: string;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "visyntax worker "));
  script = join(root, "javascript.cjs");
  await build({
    entryPoints: ["src/javascript/worker.ts"],
    bundle: true,
    platform: "node",
    target: "node20",
    outfile: script,
  });
});

afterAll(() => rm(root, { recursive: true, force: true }));

it.each(["javascript", "typescript"] as const)(
  "analyzes %s in an isolated worker without loading local dependencies or executing code",
  async (language) => {
    const sentinel = join(root, "executed");
    const effect = 'require("node:fs").writeFileSync(' + JSON.stringify(sentinel) + ', "ran");';
    await writeFile(join(root, "local.cjs"), effect);
    const param = language === "typescript" ? "n: number" : "n";
    const source = [
      'require("./local.cjs");',
      effect,
      "function double(" + param + ") { return 2 * n; }",
      request.source,
    ].join("\n");
    const run = scriptAnalyzer({ script, language });
    const result = await run({ ...request, source });
    await expect(access(sentinel)).rejects.toMatchObject({ code: "ENOENT" });
    expect(result.status).toBe("ready");
    if (result.status !== "ready") throw new Error("Missing structure");
    expect(result.nodes.at(-1)).toMatchObject({ label: "double(2)", callee: "double" });
    expect(result.interpreter).toBeUndefined();
    expect((await run({ ...request, source: "fn(" })).status).toBe("syntaxError");
  },
);

it("rejects large or cancelled requests before opening a worker", async () => {
  const run = scriptAnalyzer({ script: "no-path", language: "typescript" });
  expect(await run({ ...request, source: "😀".repeat(262145) })).toEqual({ status: "tooLarge" });
  expect(await run({ ...request, signal: AbortSignal.abort() })).toEqual({ status: "cancelled" });
  expect(await run(request)).toEqual({ status: "failed" });
});

it("terminates a busy worker on cancellation or timeout and removes abort listeners", async () => {
  const path = join(root, "slow.cjs");
  await writeFile(path, "setInterval(() => {}, 5000);");
  const run = scriptAnalyzer({ script: path, language: "javascript", timeoutMs: 100 });
  const cancel = new AbortController();
  const pending = run({ ...request, signal: cancel.signal });
  expect(getEventListeners(cancel.signal, "abort")).toHaveLength(1);
  cancel.abort();
  expect(await pending).toEqual({ status: "cancelled" });
  expect(getEventListeners(cancel.signal, "abort")).toHaveLength(0);
  expect(await run(request)).toEqual({ status: "timeout" });
  expect(getEventListeners(request.signal, "abort")).toHaveLength(0);
});

it("refuses missing, crashed, mismatched or malformed responses and interpreter paths", async () => {
  const path = join(root, "broken.cjs");
  const run = scriptAnalyzer({ script: path, language: "typescript" });
  const message = { requestId: 5, schemaVersion: 1, result: { status: "ready", nodes: [] } };
  const send = (value: unknown) =>
    'require("node:worker_threads").parentPort.postMessage(' + JSON.stringify(value) + ');';
  await writeFile(path, "if (!process.env.PATH && !process.execArgv.length) " + send(message));
  expect(await run(request)).toEqual(message.result);
  for (const program of [
    "",
    'throw new Error("private");',
    send({ ...message, requestId: 3 }),
    send({ ...message, result: { status: "ready", nodes: [{ label: "bogus" }] } }),
    send({ ...message, interpreter: script }),
  ]) {
    await writeFile(path, program);
    expect(await run(request)).toEqual({ status: "failed" });
  }
});
