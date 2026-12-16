import { expect, it, vi } from "vitest";
import { createSession, type LineTarget } from "../../src/host/session";
import type { LocationMessage } from "../../src/shared/messages";

const ready = { type: "ready", requestId: 1, schemaVersion: 1 };
const location = {
  languageId: "python" as const,
  fileName: "example.py",
  line: 5,
  character: 13,
  preview: "    second = double(n + 1)",
};

function setup() {
  const select = vi.fn();
  const currentLine = vi.fn<() => LineTarget | undefined>(() => ({ location, select }));
  const send = vi.fn<(update: LocationMessage) => void>();
  const session = createSession(currentLine, send);
  return { session, send, select, currentLine };
}

it("publishes the current line once the view is ready", () => {
  const { session, send, currentLine } = setup();
  session.refresh();
  expect(currentLine).not.toHaveBeenCalled();
  session.receive(ready);
  expect(send).toHaveBeenCalledExactlyOnceWith({
    type: "location",
    schemaVersion: 1,
    requestId: 1,
    location: { ...location, nodeId: expect.any(String) },
  });
});

function openView() {
  const test = setup();
  test.session.receive(ready);
  const nodeId = test.send.mock.calls[0]![0].location!.nodeId;
  const request = { ...ready, type: "selectNode", requestId: 2, nodeId };
  return { ...test, request };
}

it("selects only the current Host target and never trusts coordinates from the view", () => {
  const { session, request, select } = openView();
  session.receive({ ...request, schemaVersion: 2 });
  session.receive({ ...request, nodeId: "unknown" });
  session.receive({ ...request, line: 0 });
  session.receive({ ...request, type: "selectDefinition" });
  expect(select).not.toHaveBeenCalled();
  session.receive(request);
  expect(select).toHaveBeenCalledOnce();
});

it("invalidates the old selection after edits and when the editor closes", () => {
  const { session, request, select, currentLine, send } = openView();
  const selectNew = vi.fn();
  currentLine.mockReturnValue({ location, select: selectNew });
  session.refresh();
  session.receive(request);
  expect(select).not.toHaveBeenCalled();
  expect(selectNew).not.toHaveBeenCalled();
  const nodeId = send.mock.calls[1]![0].location!.nodeId;
  expect(nodeId).not.toEqual(request.nodeId);
  currentLine.mockReturnValue(undefined);
  session.refresh();
  expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ location: null }));
  session.receive({ ...request, requestId: 3, nodeId });
  expect(selectNew).not.toHaveBeenCalled();
});

it("processes a ready request once", () => {
  const { session, send } = openView();
  session.receive(ready);
  expect(send).toHaveBeenCalledOnce();
});

it("handles a selection once and ignores delayed duplicates", () => {
  const { session, request, select } = openView();
  session.receive(request);
  session.receive(request);
  expect(select).toHaveBeenCalledOnce();
  session.receive({ ...request, requestId: 3 });
  session.receive(request);
  expect(select).toHaveBeenCalledTimes(2);
});

it("allows a reloaded view to request the latest location again", () => {
  const { session, request, select, send } = openView();
  session.receive({ ...ready, requestId: 3 });
  expect(send).toHaveBeenCalledTimes(2);
  session.receive({ ...request, requestId: 4 });
  expect(select).not.toHaveBeenCalled();
  const nodeId = send.mock.calls[1]![0].location!.nodeId;
  session.receive({ ...request, requestId: 5, nodeId });
  expect(select).toHaveBeenCalledOnce();
});

it("requires a connected panel and rejects delayed, duplicate and malformed run requests", () => {
  const recording = { refresh: vi.fn(), start: vi.fn(), stop: vi.fn() };
  const panel = createSession(() => ({ location, select: vi.fn() }), vi.fn(), undefined, recording);
  const start = { ...ready, type: "startRecording", requestId: 2, revision: 1 };
  const stop = { ...ready, type: "stopRecording", requestId: 4, runId: 2 };
  panel.receive(start);
  expect(recording.start).not.toHaveBeenCalled();
  panel.receive(ready);
  expect(recording.refresh).toHaveBeenCalledExactlyOnceWith(true);
  panel.refresh();
  expect(recording.refresh).toHaveBeenLastCalledWith(false);
  panel.receive({ ...start, path: "other.py" });
  panel.receive(start);
  panel.receive(start);
  panel.receive(stop);
  panel.receive({ ...start, requestId: 3 });
  panel.receive(stop);
  expect(recording.start).toHaveBeenCalledExactlyOnceWith(2, 1);
  expect(recording.stop).toHaveBeenCalledExactlyOnceWith(2);
});

it("forwards only explicit runs on supported local files and keeps stop available after a switch", () => {
  const recording = { refresh: vi.fn(), start: vi.fn(), stop: vi.fn() };
  const { currentLine } = setup();
  const panel = createSession(currentLine, vi.fn(), undefined, recording);
  panel.receive(ready);
  const start = { ...ready, type: "startRecording", revision: 1 };
  currentLine.mockReturnValue(undefined);
  panel.receive({ ...start, requestId: 2 });
  expect(recording.start).not.toHaveBeenCalled();
  const modes = ["javascript", "typescript"] as const;
  for (const [index, languageId] of modes.entries()) {
    currentLine.mockReturnValue({ location: { ...location, languageId }, select: vi.fn() });
    panel.refresh();
    panel.receive({ ...start, requestId: 3 + index, languageId: "python" });
    expect(recording.start).toHaveBeenCalledTimes(index);
    panel.receive({ ...start, requestId: 3 + index });
  }
  currentLine.mockReturnValue(undefined);
  panel.receive({ ...ready, type: "stopRecording", requestId: 5, runId: 1 });
  expect(recording.start.mock.calls).toEqual([[3, 1], [4, 1]]);
  expect(recording.stop).toHaveBeenCalledExactlyOnceWith(1);
  currentLine.mockReturnValue({ location, select: vi.fn() });
  panel.receive({ ...start, requestId: 6 });
  expect(recording.start.mock.calls).toEqual([[3, 1], [4, 1], [6, 1]]);
});

it("routes only fresh step requests after ready and never treats them as run requests", () => {
  const recording = { refresh: vi.fn(), start: vi.fn(), stop: vi.fn() };
  const step = vi.fn();
  const panel = createSession(() => undefined, vi.fn(), undefined, recording, step);
  const show = { ...ready, type: "showStep", requestId: 2, runId: 5, seq: 2 };
  const select = { ...show, type: "selectStep", requestId: 4 };
  panel.receive(show);
  expect(step).not.toHaveBeenCalled();
  panel.receive(ready);
  panel.receive({ ...show, line: 12 });
  panel.receive(show);
  panel.receive(show);
  panel.receive(select);
  panel.receive({ ...show, requestId: 3 });
  expect(step.mock.calls).toEqual([[show], [select]]);
  expect(recording.start).not.toHaveBeenCalled();
  expect(recording.stop).not.toHaveBeenCalled();
});
