import { processRecorder, type Recorder } from "./recordProcess";

export function pythonRecorder(script: string, timeoutMs?: number): Recorder {
  return processRecorder(["-I", "-S", "-B", "-u", "-X", "utf8", script], timeoutMs);
}
