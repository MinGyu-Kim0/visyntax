import { languages } from "../shared/languages";
import {
  readRequest,
  schemaVersion,
  type LineLocation,
  type LocationMessage,
  type SelectionAction,
  type StepRequest,
} from "../shared/messages";

export interface LineTarget {
  location: Omit<LineLocation, "nodeId">;
  select(): void;
}

export function createSession(
  currentLine: () => LineTarget | undefined,
  send: (message: LocationMessage) => void,
  structure?: {
    refresh(resend: boolean): void;
    select(nodeId: string, action: SelectionAction): boolean;
  },
  recording?: {
    refresh(resend: boolean): void;
    start(runId: number, revision: number): void;
    stop(runId: number): void;
  },
  onStep?: (request: StepRequest) => void,
) {
  let lastRequestId = 0;
  let revision = 0;
  let target: { nodeId: string; select(): void } | undefined;

  function refresh(resend = false) {
    if (lastRequestId === 0) return;
    structure?.refresh(resend);
    recording?.refresh(resend);
    const line = currentLine();
    const nodeId = `line-${++revision}`;
    target = line && { nodeId, select: line.select };
    send({
      schemaVersion,
      requestId: revision,
      type: "location",
      location: line ? { ...line.location, nodeId } : null,
    });
  }

  function receive(input: unknown) {
    const request = readRequest(input);
    if (!request || request.requestId <= lastRequestId) return;

    if (request.type === "ready") {
      lastRequestId = request.requestId;
      refresh(true);
    } else if (request.type === "showStep" || request.type === "selectStep") {
      if (!onStep || !lastRequestId) return;
      lastRequestId = request.requestId;
      onStep(request);
    } else if (request.type === "startRecording" || request.type === "stopRecording") {
      if (!recording || !lastRequestId) return;
      lastRequestId = request.requestId;
      if (request.type === "stopRecording") recording.stop(request.runId);
      else {
        const language = currentLine()?.location.languageId;
        if (language && languages[language].recording)
          recording.start(request.requestId, request.revision);
      }
    } else if (request.type === "selectNode" && target && request.nodeId === target.nodeId) {
      lastRequestId = request.requestId;
      target.select();
    } else if (structure?.select(request.nodeId, request.type)) {
      lastRequestId = request.requestId;
    }
  }

  return { refresh, receive };
}
