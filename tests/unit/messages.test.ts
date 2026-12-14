import { describe, expect, it } from "vitest";
import { readLocation, readRequest } from "../../src/shared/messages";

const selection = { type: "selectNode", schemaVersion: 1, requestId: 2, nodeId: "line-1" };

describe("Webview → Host", () => {
  it("rejects a selection with a different schema version", () => {
    expect(readRequest({ ...selection, schemaVersion: 2 })).toBeUndefined();
  });

  it("accepts a matching selection", () => {
    expect(readRequest(selection)).toEqual(selection);
  });
});

const ready = { type: "ready", schemaVersion: 1, requestId: 1 };

it("accepts a ready message", () => {
  expect(readRequest(ready)).toEqual(ready);
});

it.each([
  null,
  undefined,
  [],
  "ready",
  {},
  { ...selection, requestId: 0 },
  { ...selection, requestId: 1.5 },
  { ...selection, requestId: Number.MAX_SAFE_INTEGER + 1 },
  { ...selection, requestId: "2" },
  { ...selection, type: "run" },
  { ...selection, nodeId: "" },
  { ...selection, nodeId: "a".repeat(129) },
  { ...selection, nodeId: 1 },
  { ...selection, path: "/tmp/other.py" },
  { ...selection, range: [1, 2] },
  { ...ready, nodeId: "line-1" },
])("rejects invalid Webview input %#", (input) => {
  expect(readRequest(input)).toBeUndefined();
});

describe("Host → Webview", () => {
  const location = {
    nodeId: "line-1",
    fileName: "한글.py",
    line: 0,
    character: 2,
    preview: "print(1)",
  };
  const message = { ...ready, type: "location", location };

  it("accepts a line or an empty state", () => {
    expect(readLocation(message)).toEqual(message);
    expect(readLocation({ ...message, location: null })?.location).toBeNull();
  });

  it.each([
    selection,
    { ...message, schemaVersion: 0 },
    { ...message, requestId: -1 },
    { ...message, location: { ...location, line: -1 } },
    { ...message, location: { ...location, character: 1.5 } },
    { ...message, location: { ...location, preview: "x".repeat(241) } },
    { ...message, location: { ...location, fileName: "" } },
    { ...message, location: { ...location, path: "/home/demo.py" } },
  ])("rejects invalid Host input %#", (input) => {
    expect(readLocation(input)).toBeUndefined();
  });
});

it("requires only the Host state revision to start, and the active run ID to stop", () => {
  const start = { ...ready, type: "startRecording", revision: 5 };
  const stop = { ...ready, type: "stopRecording", runId: 4 };
  expect(readRequest(start)).toEqual(start);
  expect(readRequest(stop)).toEqual(stop);
  for (const extra of [
    { source: "print(1)" },
    { path: "test.py" },
    { executable: "python" },
    { cwd: "." },
    { trusted: true },
  ]) {
    expect(readRequest({ ...start, ...extra })).toBeUndefined();
    expect(readRequest({ ...stop, ...extra })).toBeUndefined();
  }
  expect(readRequest({ ...start, revision: 0 })).toBeUndefined();
  expect(readRequest({ ...stop, runId: -1 })).toBeUndefined();
});
