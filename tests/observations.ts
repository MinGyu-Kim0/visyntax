import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pythonAnalyzer } from "../src/host/python";
import { pythonRecorder } from "../src/host/pythonRecorder";
import { scriptAnalyzer } from "../src/host/scriptAnalyzer";
import { scriptRecorder } from "../src/host/scriptRecorder";
import { createNodeIndex } from "../src/host/nodeIndex";
import type { LanguageId } from "../src/shared/languages";
import type { RecordedRun } from "../src/shared/recording";

const analyzePython = pythonAnalyzer({
  executable: process.platform === "win32" ? "python" : "python3",
  script: resolve("src/python/analyze.py"),
});
const recordPython = pythonRecorder(resolve("src/python/record.py"));
const script = resolve("dist/javascript.cjs");

// 고정한 테스트 예제만 실제 분석기와 기록기에 전달한다.
export async function observe(source: string, languageId: LanguageId = "python") {
  const request = { source, requestId: 1, signal: new AbortController().signal };
  const python = languageId === "python";
  const analyze = python ? analyzePython : scriptAnalyzer({ script, language: languageId });
  const record = python ? recordPython : scriptRecorder(script, languageId);
  const fileName = { python: "example.py", javascript: "예제.js", typescript: "예제.ts" }[languageId];
  const result = await analyze(request);
  if (result.status !== "ready") throw new Error(result.status);
  const executable = python ? result.interpreter : process.execPath;
  if (!executable) throw new Error("Missing interpreter");
  const nodes = createNodeIndex(1, result.nodes).nodes;
  const cwd = await mkdtemp(join(tmpdir(), "visyntax-example-"));
  try {
    const entry = join(cwd, fileName);
    if (!python) await writeFile(entry, source);
    const run: RecordedRun = {
      runId: 1,
      languageId,
      fileName,
      stale: false,
      ...(await record({
        ...request,
        executable,
        cwd,
        fileName: entry,
      })),
    };
    return { nodes, run };
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
