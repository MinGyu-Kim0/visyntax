import { expect, it } from "vitest";
import { resolve } from "node:path";
import { readAnalysis } from "../../src/host/analysis";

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
