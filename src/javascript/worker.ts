import { parentPort, workerData } from "node:worker_threads";
import type { AnalysisRequest } from "../host/analysis";
import { schemaVersion } from "../shared/messages";
import type { ScriptLanguage } from "../shared/languages";
import { analyzeScript } from "./analyze";
import { recordScript } from "./record";

type ScriptRequest = Pick<AnalysisRequest, "source" | "requestId"> & { language: ScriptLanguage };

if (parentPort) {
  const { requestId, language, source }: ScriptRequest = workerData;
  const result = analyzeScript(source, language);
  parentPort.postMessage({ schemaVersion, requestId, result });
} else {
  recordScript();
}
