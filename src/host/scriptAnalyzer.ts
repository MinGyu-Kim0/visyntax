import { Worker } from "node:worker_threads";
import type { ScriptLanguage } from "../javascript/analyze";
import { maxSourceBytes, readAnalysis, type AnalysisResult, type Analyzer } from "./analysis";

interface Options {
  script: string;
  language: ScriptLanguage;
  timeoutMs?: number;
}

export function scriptAnalyzer({ script, language, timeoutMs = 3000 }: Options): Analyzer {
  return async ({ source, requestId, signal }) => {
    if (signal.aborted) return { status: "cancelled" };
    if (Buffer.byteLength(source) > maxSourceBytes) return { status: "tooLarge" };
    let worker: Worker;
    try {
      worker = new Worker(script, {
        workerData: { requestId, language, source },
        env: {},
        execArgv: [],
      });
    } catch {
      return { status: "failed" };
    }
    return new Promise<AnalysisResult>((resolve) => {
      let done = false;
      const abort = () => finish({ status: "cancelled" });
      const timer = setTimeout(() => finish({ status: "timeout" }), timeoutMs);
      function finish(result: AnalysisResult) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        worker.terminate().then(
          () => resolve(result),
          () => resolve({ status: "failed" }),
        );
      }
      signal.addEventListener("abort", abort, { once: true });
      worker.once("message", (message: unknown) => {
        const result = readAnalysis(message, requestId, source);
        finish(result && !result.interpreter ? result : { status: "failed" });
      });
      worker.once("error", () => finish({ status: "failed" }));
      worker.once("exit", () => finish({ status: "failed" }));
    });
  };
}
