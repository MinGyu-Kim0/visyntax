import { describe, expect, it } from "vitest";
import { readLocation, readRequest, readStepPreview } from "../../src/shared/messages";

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
    languageId: "python",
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

  it.each(["javascript", "typescript"])("accepts a %s location", (languageId) => {
    const update = { ...message, location: { ...location, languageId } };
    expect(readLocation(update)).toEqual(update);
  });

  it.each([
    selection,
    { ...message, schemaVersion: 0 },
    { ...message, requestId: -1 },
    { ...message, location: { ...location, languageId: undefined } },
    { ...message, location: { ...location, languageId: "typescriptreact" } },
    { ...message, location: { ...location, languageId: "constructor" } },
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

it("allows only a run and a step for marks and explicit selection", () => {
  const show = { ...ready, type: "showStep", runId: 2, seq: 0 };
  const select = { ...show, type: "selectStep", seq: 1 };
  expect(readRequest(show)).toEqual(show);
  expect(readRequest(select)).toEqual(select);
  expect(readRequest({ ...select, seq: 0 })).toBeUndefined();
  for (const fields of [
    { line: 1 },
    { path: "other.py" },
    { runId: 0 },
    { seq: -1 },
    { seq: 0.5 },
    { schemaVersion: 2 },
  ]) {
    expect(readRequest({ ...show, ...fields })).toBeUndefined();
    expect(readRequest({ ...select, ...fields })).toBeUndefined();
  }
});

it("binds a bounded preview to the request, run, step and observed line", () => {
  const preview = { ...ready, type: "stepPreview", runId: 3, seq: 5, line: 0, preview: "f()" };
  expect(readStepPreview(preview)).toEqual(preview);
  for (const fields of [
    { requestId: 0 },
    { seq: 0 },
    { runId: -1 },
    { line: -1 },
    { preview: "x".repeat(241) },
    { path: "other.py" },
  ]) {
    expect(readStepPreview({ ...preview, ...fields })).toBeUndefined();
  }
});
