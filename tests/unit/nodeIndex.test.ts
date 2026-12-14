import { expect, it } from "vitest";
import type { SyntaxNode } from "../../src/host/analysis";
import { createNodeIndex } from "../../src/host/nodeIndex";

const at = (line: number, character = 0) => ({ line, character });
const cursor = (line: number, character = 0) => {
  const point = at(line, character);
  return { start: point, end: point, active: point };
};
const definition: SyntaxNode = {
  kind: "function",
  label: "double",
  range: { start: at(0), end: at(1, 16) },
};
const total: SyntaxNode = {
  kind: "function",
  label: "total",
  range: { start: at(3), end: at(6, 25) },
};
const call: SyntaxNode = {
  kind: "call",
  label: "double(n)",
  callee: "double",
  parent: 1,
  range: { start: at(4, 12), end: at(4, 21) },
};
const second: SyntaxNode = {
  ...call,
  label: "double(n + 1)",
  range: { start: at(5, 13), end: at(5, 26) },
};
const nodes = [definition, total, call, second];

it("finds the smallest expression and resolves only IDs in this snapshot", () => {
  const index = createNodeIndex(12, nodes);
  const other = createNodeIndex(13, nodes);
  const [def, fn, first, last] = index.nodes;
  expect(index.focus(cursor(4, 12))).toEqual({
    activeId: first!.nodeId,
    definitionIds: [def!.nodeId],
  });
  expect(index.focus(cursor(4, 21)).activeId).toBe(fn!.nodeId);
  expect(index.focus(cursor(5, 20)).activeId).toBe(last!.nodeId);
  expect(index.focus(cursor(2)).activeId).toBeNull();
  expect(first!.nodeId).not.toBe(last!.nodeId);
  expect(index.rangeFor(last!.nodeId)).toEqual(second.range);
  expect(index.rangeFor(def!.nodeId)).toEqual(definition.range);
  expect(other.rangeFor(last!.nodeId)).toBeUndefined();
  expect(index.rangeFor("arbitrary")).toBeUndefined();
  expect(last!.depth).toBe(1);
  expect(last).not.toHaveProperty("range");
});

it("distinguishes otherwise identical labels on one line by their UTF-16 columns", () => {
  const index = createNodeIndex(1, [
    { ...call, parent: undefined, range: { start: at(0, 13), end: at(0, 22) } },
    { ...call, parent: undefined, range: { start: at(0, 24), end: at(0, 33) } },
    { ...call, parent: undefined, range: { start: at(1), end: at(1, 9) } },
  ]);
  expect(index.nodes[0]).toMatchObject({ line: 0, character: 13 });
  expect(index.nodes[1]).toMatchObject({ line: 0, character: 24 });
  expect(index.nodes[2]).not.toHaveProperty("character");
  expect(index.focus(cursor(0, 25)).activeId).toBe(index.nodes[1]!.nodeId);
});

it("preserves the selected expression when VS Code puts the caret at its exclusive end", () => {
  const index = createNodeIndex(7, nodes);
  const selection = { ...second.range, active: second.range.end };
  expect(index.focus(selection).activeId).toBe(index.nodes[3]!.nodeId);
});

it("offers all same-scope definitions, excluding other functions' nested definitions", () => {
  const index = createNodeIndex(1, [
    ...nodes,
    { ...definition, range: { start: at(8), end: at(9, 9) } },
    { ...total, label: "unrelated", range: { start: at(11), end: at(15) } },
    { ...definition, parent: 5, range: { start: at(12), end: at(13, 9) } },
  ]);
  expect(index.focus(cursor(5, 13)).definitionIds).toEqual([
    index.nodes[0]!.nodeId,
    index.nodes[4]!.nodeId,
  ]);
  expect(index.focus(cursor(3)).definitionIds).toEqual([]);
});
