import { expect, it } from "vitest";
import { resolve } from "node:path";
import { readAnalysis } from "../../src/host/analysis";
import { createNodeIndex } from "../../src/host/nodeIndex";
import { readStructure } from "../../src/shared/structure";

const source = 'print("한😀", f())\r\n';
const start = { line: 0, character: 0 };
const end = { line: 0, character: 17 };
const outer = { kind: "call", label: "print(…)", range: { start, end } };
const inner = {
  kind: "call",
  label: "f()",
  callee: "f",
  parent: 0,
  range: { start: { line: 0, character: 13 }, end: { line: 0, character: 16 } },
};
const result = { status: "ready", nodes: [outer, inner] };
const reply = { schemaVersion: 1, requestId: 7, result };

it("keeps base, constructor and super syntax only on matching node kinds", () => {
  const read = (fields: object) =>
    readAnalysis({ ...reply, result: { ...result, nodes: [{ ...outer, ...fields }] } }, 7, source);
  for (const facts of [
    { kind: "class", base: "Base" },
    { kind: "class", base: null },
    { callee: "Child", assignedTo: "first" },
    { superMethod: "hello" },
  ]) {
    const analysis = read(facts);
    expect(analysis?.status).toBe("ready");
    if (analysis?.status !== "ready") return;
    const { nodes } = createNodeIndex(4, analysis.nodes);
    expect(nodes[0]).toMatchObject(facts);
    const structure = { status: "ready", nodes, activeId: null, definitionIds: [] };
    expect(
      readStructure({ schemaVersion: 1, requestId: 3, type: "structure", structure }),
    ).toBeDefined();
  }
  for (const fields of [
    { base: "X" },
    { assignedTo: "x" },
    { kind: "method", superMethod: "m" },
    { callee: "C", superMethod: "m" },
    { kind: "function", base: null },
  ])
    expect(read(fields)).toBeUndefined();
});

it("carries decorator links to the right declaration without exposing editor ranges", () => {
  const decorator = { targetLine: 1, expressionLine: 0, name: "A" };
  const nodes = [
    { kind: "decorator", label: "@A", range: { start, end: { line: 0, character: 2 } }, decorator },
    {
      kind: "function",
      label: "f",
      range: { start: { line: 1, character: 0 }, end: { line: 1, character: 13 } },
    },
  ];
  const read = (items: unknown[]) =>
    readAnalysis({ ...reply, result: { ...result, nodes: items } }, 7, "@A\ndef f(): pass");
  const parsed = read(nodes);
  expect(parsed?.status).toBe("ready");
  if (parsed?.status !== "ready") return;
  const index = createNodeIndex(7, parsed.nodes);
  expect(index.nodes[0]).toMatchObject({ decorator });
  expect(index.nodes[0]).not.toHaveProperty("range");
  const show = (items: unknown[]) =>
    readStructure({
      schemaVersion: 1,
      requestId: 1,
      type: "structure",
      structure: { status: "ready", nodes: items, activeId: null, definitionIds: [] },
    });
  expect(show(index.nodes)).toBeDefined();
  for (const invalid of [
    { targetLine: 0 },
    { targetLine: 2 },
    { expressionLine: 1 },
    { name: "" },
  ]) {
    const bad = { ...decorator, ...invalid };
    expect(read([{ ...nodes[0], decorator: bad }, nodes[1]])).toBeUndefined();
    expect(show([{ ...index.nodes[0], decorator: bad }, index.nodes[1]])).toBeUndefined();
  }
  expect(read([nodes[0], { ...nodes[1], kind: "call" }])).toBeUndefined();
  expect(show([index.nodes[0], { ...index.nodes[1], depth: 1 }])).toBeUndefined();
});

it("allows only an absolute interpreter from the trusted analyzer", () => {
  const interpreter = resolve("tools", "python");
  expect(readAnalysis({ ...reply, interpreter }, 7, source)).toEqual({ ...result, interpreter });
  for (const invalid of ["python3", "./python", interpreter + "\0"]) {
    expect(readAnalysis({ ...reply, interpreter: invalid }, 7, source)).toBeUndefined();
  }
});

it("accepts only the response for the submitted snapshot", () => {
  expect(readAnalysis(reply, 7, source)).toEqual(result);
  expect(readAnalysis(reply, 8, source)).toBeUndefined();
  expect(readAnalysis({ ...reply, schemaVersion: 2 }, 7, source)).toBeUndefined();
  expect(readAnalysis(reply, 7, "f()")).toBeUndefined();
});

it("keeps diagnostics and size limits distinct from an empty document", () => {
  for (const value of [
    { status: "syntaxError", reason: "brackets", position: { line: 1, character: 0 } },
    { status: "tooLarge" },
    { status: "ready", nodes: [] },
  ]) {
    expect(readAnalysis({ ...reply, result: value }, 7, source)).toEqual(value);
  }
});

it("checks nesting order even when chained calls have the same start", () => {
  const chain = "f()()";
  const call = (character: number) => ({ ...outer, range: { start, end: { line: 0, character } } });
  const valid = { status: "ready", nodes: [call(5), { ...call(3), parent: 0 }] };
  expect(readAnalysis({ ...reply, result: valid }, 7, chain)).toEqual(valid);
  const invalid = { status: "ready", nodes: [call(3), call(5)] };
  expect(readAnalysis({ ...reply, result: invalid }, 7, chain)).toBeUndefined();
});

it.each([
  { status: "syntaxError", reason: "brackets", position: { line: 1, character: 1 } },
  { status: "syntaxError", reason: "source fragment", position: start },
  { status: "ready", nodes: [{ ...outer, kind: "run" }] },
  { status: "ready", nodes: [{ ...outer, path: "other.py" }] },
  { status: "ready", nodes: [{ ...outer, range: { start: end, end: start } }] },
  { status: "ready", nodes: [{ ...outer, range: { start, end: start } }] },
  { status: "ready", nodes: [{ ...outer, range: { start, end: { line: 0, character: 9 } } }] },
  { status: "ready", nodes: [{ ...outer, parent: 0 }] },
  { status: "ready", nodes: [{ ...outer, kind: "function", callee: "f" }] },
  { status: "ready", nodes: [outer, { ...inner, parent: undefined }] },
  { status: "ready", nodes: [{ ...inner, parent: undefined }, outer] },
  { status: "ready", nodes: [outer, { ...outer, parent: 0 }] },
  {
    status: "ready",
    nodes: [outer, inner, { ...inner, range: { start: inner.range.start, end } }],
  },
  { status: "ready", nodes: [outer, { ...inner, parent: 1 }] },
  {
    status: "ready",
    nodes: [outer, { ...inner, range: { start, end: { line: 1, character: 0 } } }],
  },
  { status: "ready", nodes: [outer, { ...inner, parent: undefined, label: "a".repeat(241) }] },
  { status: "ready", nodes: Array(2001).fill(outer) },
  { status: "unknown" },
])("rejects invalid model %#", (result) => {
  expect(readAnalysis({ ...reply, result }, 7, source)).toBeUndefined();
});
