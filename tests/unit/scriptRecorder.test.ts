import { getEventListeners } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { buildAnalyzer } from "../../scripts/buildAnalyzer.mjs";
import { processRecorder } from "../../src/host/recordProcess";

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
