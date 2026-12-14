import { createRoot } from "react-dom/client";
import {
  readLocation,
  schemaVersion,
  type LineLocation,
  type SelectionAction,
  type WebviewRequest,
} from "../shared/messages";
import { readStructure, type Structure } from "../shared/structure";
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

function selectNode(nodeId: string, type: SelectionAction = "selectNode") {
  vscode.postMessage({ type, schemaVersion, requestId: nextRequestId(), nodeId });
}

let location: LineLocation | null = null;
let structure: Structure | null = null;
let latestRevision = 0;
let structureRevision = 0;
window.addEventListener("message", ({ data }) => {
  const message = readLocation(data);
  if (message) {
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
  root.render(<Panel location={location} structure={structure} onSelect={selectNode} />);
});
vscode.postMessage({ type: "ready", schemaVersion, requestId: nextRequestId() });
