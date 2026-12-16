import { createRoot } from "react-dom/client";
import { languages } from "../shared/languages";
import {
  readLocation,
  schemaVersion,
  type LineLocation,
  type SelectionAction,
  type StepRequest,
  type WebviewRequest,
} from "../shared/messages";
import { readStructure, type Structure } from "../shared/structure";
import { readRecording, type RecordingMessage } from "../shared/recording";
import { Panel } from "./Panel";
import "./main.css";
import "./relations.css";
import "./diagrams.css";

declare function acquireVsCodeApi(): {
  getState(): number | undefined;
  setState(state: number): void;
  postMessage(message: WebviewRequest): void;
};

const vscode = acquireVsCodeApi();
const root = createRoot(document.getElementById("root")!);

function nextRequestId() {
  const id = (vscode.getState() ?? 0) + 1;
  vscode.setState(id);
  return id;
}

function selectNode(nodeId: string, type: SelectionAction = "selectNode") {
  vscode.postMessage({ type, schemaVersion, requestId: nextRequestId(), nodeId });
}

let location: LineLocation | null = null;
let structure: Structure | null = null;
let recording: RecordingMessage | null = null;

function canRecord() {
  return location !== null && languages[location.languageId].recording;
}

function requestStep(type: StepRequest["type"], runId: number, seq: number) {
  if (!canRecord()) return;
  if (recording?.active || recording?.record?.runId !== runId || recording.record.stale) return;
  const requestId = nextRequestId();
  vscode.postMessage({ type, schemaVersion, requestId, runId, seq });
  return requestId;
}

function control() {
  if (!recording) return;
  const { active, blocked, requestId: revision } = recording;
  if (active?.phase === "recording") {
    vscode.postMessage({
      type: "stopRecording",
      schemaVersion,
      requestId: nextRequestId(),
      runId: active.runId,
    });
  } else if (!active && !blocked && canRecord()) {
    vscode.postMessage({
      type: "startRecording",
      schemaVersion,
      requestId: nextRequestId(),
      revision,
    });
  }
}

let latestRevision = 0;
let structureRevision = 0;
let disconnectedRunId: number | undefined;
window.addEventListener("message", ({ data }) => {
  if (data?.type === "stepPreview") return;
  const message = readLocation(data);
  if (data?.type === "recording") {
    const update = readRecording(data);
    if (!update || update.requestId <= (recording?.requestId ?? 0)) return;
    recording = update;
  } else if (message) {
    if (message.requestId <= latestRevision) return;
    latestRevision = message.requestId;
    location = message.location;
    if (!location) structure = null;
  } else {
    const update = readStructure(data);
    if (!update || update.requestId <= structureRevision) return;
    if (update.type === "structure") {
      structure = update.structure;
    } else {
      if (structure?.status !== "ready") return;
      const { activeId, definitionIds } = update;
      const ids = new Set(structure.nodes.map((node) => node.nodeId));
      if ((activeId !== null && !ids.has(activeId)) || definitionIds.some((id) => !ids.has(id)))
        return;
      structure = { ...structure, activeId, definitionIds };
    }
    structureRevision = update.requestId;
  }
  // 위치와 기록 메시지가 따로 도착해도 다른 파일이나 언어에 이전 호출을 연결하지 않는다.
  if (recording?.record) {
    const run = recording.record;
    const mismatch = location &&
      (location.languageId !== run.languageId || location.fileName !== run.fileName);
    if (run.stale || mismatch) disconnectedRunId = run.runId;
    if (!run.stale && disconnectedRunId === run.runId)
      recording = { ...recording, record: { ...run, stale: true } };
  }
  // 다른 언어로 바뀌면 재생 위치와 선택한 탭을 초기화한다. 파일을 닫아도 기록은 볼 수 있다.
  root.render(
    <Panel
      key={location?.languageId ?? "python"}
      location={location}
      structure={structure}
      onSelect={selectNode}
      recording={recording}
      requestStep={requestStep}
      onControl={control}
    />,
  );
});
vscode.postMessage({ type: "ready", schemaVersion, requestId: nextRequestId() });
