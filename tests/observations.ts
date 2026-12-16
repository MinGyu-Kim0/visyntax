import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pythonAnalyzer } from "../src/host/python";
import { pythonRecorder } from "../src/host/pythonRecorder";
import { createNodeIndex } from "../src/host/nodeIndex";
import type { RecordedRun } from "../src/shared/recording";

const analyze = pythonAnalyzer({
  executable: process.platform === "win32" ? "python" : "python3",
  script: resolve("src/python/analyze.py"),
});
const record = pythonRecorder(resolve("src/python/record.py"));

// 고정한 테스트 예제만 실제 분석기와 기록기에 전달한다.
export async function observe(source: string) {
  const request = { source, requestId: 1, signal: new AbortController().signal };
  const result = await analyze(request);
  if (result.status !== "ready" || !result.interpreter) throw new Error(result.status);
  const nodes = createNodeIndex(1, result.nodes).nodes;
  const cwd = await mkdtemp(join(tmpdir(), "visyntax-example-"));
  try {
    const run: RecordedRun = {
      runId: 1,
      languageId: "python",
      fileName: "example.py",
      stale: false,
      ...(await record({
        ...request,
        executable: result.interpreter,
        cwd,
        fileName: join(cwd, "example.py"),
      })),
    };
    return { nodes, run };
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
