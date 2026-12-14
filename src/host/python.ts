import { execFile } from "node:child_process";
import { dirname } from "node:path";
import { schemaVersion } from "../shared/messages";
import { readAnalysis, type Analysis } from "./analysis";

export const maxSourceBytes = 1024 * 1024;

export type AnalysisResult =
  Analysis | { status: "noInterpreter" | "timeout" | "failed" | "cancelled" };
export type Analyzer = (request: {
  source: string;
  requestId: number;
  signal: AbortSignal;
}) => Promise<AnalysisResult>;

interface PythonOptions {
  executable: string;
  script: string;
  timeoutMs?: number;
}

export function pythonAnalyzer({ executable, script, timeoutMs = 3000 }: PythonOptions): Analyzer {
  return async ({ source, requestId, signal }) => {
    if (signal.aborted) return { status: "cancelled" };
    if (Buffer.byteLength(source) > maxSourceBytes) return { status: "tooLarge" };
    const input = JSON.stringify({ schemaVersion, requestId, source });
    return new Promise<AnalysisResult>((resolve) => {
      let inputFailed = false;
      const child = execFile(
        executable,
        ["-I", "-S", script],
        {
          cwd: dirname(script),
          signal,
          timeout: timeoutMs,
          killSignal: "SIGKILL",
          maxBuffer: 4 * 1024 * 1024,
          windowsHide: true,
          encoding: "utf8",
        },
        (error, stdout) => {
          if (signal.aborted) return resolve({ status: "cancelled" });
          if (error?.code === "ENOENT" || error?.code === "EACCES") {
            return resolve({ status: "noInterpreter" });
          }
          if (error?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")
            return resolve({ status: "tooLarge" });
          if (error?.killed) return resolve({ status: "timeout" });
          if (error || inputFailed) return resolve({ status: "failed" });
          try {
            resolve(readAnalysis(JSON.parse(stdout), requestId, source) ?? { status: "failed" });
          } catch {
            // 출력과 오류에는 소스 조각이 들어갈 수 있어 화면이나 로그에 전달하지 않는다.
            resolve({ status: "failed" });
          }
        },
      );
      // 프로세스가 먼저 종료되면 쓰기 중인 stdin에 EPIPE가 발생할 수 있다.
      child.stdin?.on("error", () => {
        inputFailed = true;
      });
      child.stdin?.end(input);
    });
  };
}
