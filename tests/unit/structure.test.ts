import { expect, it } from "vitest";
import { readStructure } from "../../src/shared/structure";

const envelope = { schemaVersion: 1, requestId: 3 };
const node = { nodeId: "node-3-0", kind: "function", label: "double", line: 0, depth: 0 };
const focus = { activeId: node.nodeId, definitionIds: [] };
const ready = { status: "ready", nodes: [node], ...focus };
const message = { ...envelope, type: "structure", structure: ready };

it("limits suspension metadata to function and method definitions", () => {
  const read = (kind: string) =>
    readStructure({
      ...message,
      structure: { ...ready, nodes: [{ ...node, kind, suspendable: true }] },
    });
  expect(read("function")).toBeDefined();
  expect(read("method")).toBeDefined();
  expect(read("class")).toBeUndefined();
  expect(read("call")).toBeUndefined();
});

it("accepts a compact structure and selection changes without resending all nodes", () => {
  expect(readStructure(message)).toEqual(message);
  const current = { ...envelope, type: "highlight", ...focus };
  expect(readStructure(current)).toEqual(current);
  const diagnostic = {
    ...message,
    structure: {
      status: "syntaxError",
      reason: "brackets",
      nodeId: "error-1",
      line: 1,
      character: 3,
    },
  };
  expect(readStructure(diagnostic)).toEqual(diagnostic);
  expect(readStructure({ ...message, structure: { status: "untrusted" } })).toBeDefined();
});

it.each([
  { ...message, schemaVersion: 2 },
  { ...message, structure: { ...ready, nodes: [node, node] } },
  { ...message, structure: { ...ready, activeId: "unknown" } },
  { ...message, structure: { ...ready, definitionIds: ["unknown"] } },
  { ...message, structure: { ...ready, nodes: [{ ...node, range: {} }] } },
  {
    ...message,
    structure: { status: "syntaxError", reason: "syntax", nodeId: "bad", line: -1, character: 1 },
  },
  {
    ...message,
    structure: {
      status: "syntaxError",
      reason: "raw message",
      nodeId: "bad",
      line: 0,
      character: 1,
    },
  },
  { ...message, structure: { status: "failed", error: "raw stderr" } },
  { ...envelope, type: "highlight", ...focus, uri: "file:///unknown" },
])("rejects invalid or overprivileged presentation data %#", (input) => {
  expect(readStructure(input)).toBeUndefined();
});

it("accepts only direct links to the corresponding definition in this structure", () => {
  const call = { ...node, kind: "call", nodeId: "c", callee: "double", definitionIndex: 0 };
  const read = (fields: object) =>
    readStructure({
      ...message,
      structure: { ...ready, nodes: [node, { ...call, ...fields }] },
    });
  expect(read({})).toBeDefined();
  for (const fields of [
    { definitionIndex: -1 },
    { definitionIndex: 1 },
    { definitionIndex: 2 },
    { callee: "other" },
    { kind: "class", callee: undefined, base: "double" },
  ]) expect(read(fields)).toBeUndefined();
});

it("limits the exclusion from override comparisons to methods", () => {
  const read = (kind: string) =>
    readStructure({
      ...message,
      structure: { ...ready, nodes: [{ ...node, kind, canOverride: false }] },
    });
  expect(read("method")).toBeDefined();
  expect(read("function")).toBeUndefined();
  expect(read("class")).toBeUndefined();
  expect(read("call")).toBeUndefined();
});
