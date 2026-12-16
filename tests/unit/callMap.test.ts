import { expect, it } from "vitest";
import { createNodeIndex } from "../../src/host/nodeIndex";
import { analyzeScript } from "../../src/javascript/analyze";
import { indexCallMap } from "../../src/shared/callMap";
import { indexDefinitions } from "../../src/shared/definitions";
import { doubleExample, scriptExample } from "../examples";
import { observe } from "../observations";

function script(source: string, language: "javascript" | "typescript") {
  const result = analyzeScript(source, language);
  if (result.status !== "ready") throw new Error(result.status);
  return createNodeIndex(1, result.nodes).nodes;
}

it.each(["python", "javascript", "typescript"] as const)(
  "connects both calls to one declaration inside their enclosing function in %s",
  async (language) => {
    const nodes = language === "python"
      ? (await observe(doubleExample)).nodes
      : script(scriptExample(language), language);
    const diagram = indexCallMap(indexDefinitions(nodes));
    const [def, total, first, second] = nodes;
    for (const activeId of [null, first!.nodeId, second!.nodeId, def!.nodeId]) {
      expect(diagram(activeId)).toMatchObject({
        sites: [first, second],
        total: 2,
        target: def,
        owner: total,
        entry: { label: "total(3)" },
      });
    }
  },
);

it("keeps same-name bindings apart even inside a nested call and skips unbound names", () => {
  const nodes = script(
    "function f(){} function g(){function f(){} log(f())} f(); obj.f()",
    "javascript",
  );
  const diagram = indexCallMap(indexDefinitions(nodes));
  const [outer, g, inner, log, inside, outside, member] = nodes;
  expect(diagram(inside!.nodeId)).toMatchObject({ sites: [inside], owner: g, target: inner });
  expect(diagram(outside!.nodeId)).toMatchObject({ sites: [outside], target: outer });
  expect(diagram(log!.nodeId)?.target).toBeUndefined();
  expect(diagram(member!.nodeId)?.target).toBeUndefined();
});

it("never picks one of several candidates or draws a link to a missing definition", async () => {
  const { nodes } = await observe("def f(): pass\ndef f(): pass\nf()\nprint(0)");
  const diagram = indexCallMap(indexDefinitions(nodes));
  const [first, , call, log] = nodes;
  expect(diagram(first!.nodeId)).toBeUndefined();
  expect(diagram(call!.nodeId)).toMatchObject({ sites: [call], candidateCount: 2 });
  expect(diagram(call!.nodeId)?.target).toBeUndefined();
  expect(diagram(log!.nodeId)).toMatchObject({ sites: [log], candidateCount: 0 });
  expect(diagram(null)).toBeUndefined();
});

it.each([
  ["class body", "class Owner:\n    value = helper()\nOwner()"],
  [
    "decorated function",
    `def replace(fn):
    return print
@replace
def Owner():
    return helper()
Owner()`,
  ],
])("does not lead from an external call into the %s", async (_, source) => {
  const { nodes } = await observe("def helper():\n    return 1\n" + source);
  const diagram = indexCallMap(indexDefinitions(nodes));
  const call = nodes.find((node) => node.callee === "helper")!;
  const outer = nodes.find((node) => node.callee === "Owner")!;
  const selected = diagram(call.nodeId);
  expect(selected).toMatchObject({
    owner: { label: "Owner" },
    sites: [call],
    target: { label: "helper" },
  });
  expect(selected?.entry).toBeUndefined();
  expect(diagram(outer.nodeId)).toBeUndefined();
});

it("keeps the selected occurrence in a bounded view and does not invent a common caller", () => {
  const nodes = script(
    "function f(){} function a(){f();f()} function b(){f()} f();f()",
    "typescript",
  );
  const diagram = indexCallMap(indexDefinitions(nodes));
  const calls = nodes.filter((node) => node.kind === "call");
  const selected = diagram(calls[4]!.nodeId)!;
  expect(selected.sites).toHaveLength(2);
  expect(selected.sites).toContain(calls[4]);
  expect(selected.total).toBe(5);
  expect(selected.sites[0]!.character).not.toBe(selected.sites[1]!.character);
  expect(diagram(calls[2]!.nodeId)?.owner).toBeUndefined();
});
