import { createRoot } from "react-dom/client";
import { readLocation, schemaVersion, type WebviewRequest } from "../shared/messages";
import { Panel } from "./Panel";
import "./main.css";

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

function selectNode(nodeId: string) {
  vscode.postMessage({ type: "selectNode", schemaVersion, requestId: nextRequestId(), nodeId });
}

let latestRevision = 0;
window.addEventListener("message", ({ data }) => {
  const message = readLocation(data);
  if (!message || message.requestId <= latestRevision) return;
  latestRevision = message.requestId;
  root.render(<Panel location={message.location} onSelect={selectNode} />);
});
vscode.postMessage({ type: "ready", schemaVersion, requestId: nextRequestId() });
