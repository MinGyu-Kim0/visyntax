import type { ScriptLanguage } from "../shared/languages";
import { processRecorder, type Recorder } from "./recordProcess";

export function scriptRecorder(script: string, language: ScriptLanguage, timeoutMs?: number): Recorder {
  // Node.js의 타입 제거 API 자체가 내보내는 실험 단계 경고를 프로그램 출력과 구분한다.
  const options = language === "typescript" ? ["--disable-warning=ExperimentalWarning"] : [];
  return processRecorder([...options, script, language], timeoutMs);
}
