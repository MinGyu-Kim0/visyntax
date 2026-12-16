import type { ScriptLanguage } from "../shared/languages";
import { processRecorder, type Recorder } from "./recordProcess";

export function scriptRecorder(script: string, language: ScriptLanguage, timeoutMs?: number): Recorder {
  // Node.js의 타입 제거 API 자체가 내보내는 실험 단계 경고를 프로그램 출력과 구분한다.
  const options = language === "typescript" ? ["--disable-warning=ExperimentalWarning"] : [];
  // NODE_OPTIONS의 사전 로드와 확장 프로세스의 환경 변수를 물려주지 않는다.
  return processRecorder([...options, script, language], timeoutMs, {});
}
