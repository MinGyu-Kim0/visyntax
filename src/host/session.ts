import {
  readRequest,
  schemaVersion,
  type LineLocation,
  type LocationMessage,
  type SelectionAction,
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
) {
  let lastRequestId = 0;
  let revision = 0;
  let target: { nodeId: string; select(): void } | undefined;

  function refresh(resend = false) {
    if (lastRequestId === 0) return;
    structure?.refresh(resend);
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
    } else if (request.type === "selectNode" && target && request.nodeId === target.nodeId) {
      lastRequestId = request.requestId;
      target.select();
    } else if (structure?.select(request.nodeId, request.type)) {
      lastRequestId = request.requestId;
    }
  }

  return { refresh, receive };
}
