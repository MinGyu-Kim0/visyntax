import { expect, it } from "vitest";
import { decoratorExample } from "../examples";
import { observe } from "../observations";
import { indexDefinitions } from "../../src/shared/definitions";
import { createTimeline } from "../../src/shared/playback";
import { decoratorFlows } from "../../src/shared/decorators";

async function example(source: string) {
  const { nodes, run } = await observe(source);
  const index = indexDefinitions(nodes);
  const timeline = createTimeline(run.events, index.resolve);
  const flows = decoratorFlows(index, timeline);
  expect(run.outcome.status).toBe("complete");
  return { index, run, timeline, flows };
}

it("connects each decorator application to the function it actually returned", async () => {
  const { index, run, flows } = await example(decoratorExample);
  expect(run.stdout).toBe("B 적용\nA 적용\nA 진입\nB 진입\n원본\nB 복귀\nA 복귀\n6\n");
  expect(flows).toHaveLength(1);
  const flow = flows[0]!;
  expect(flow.target.label).toBe("double");
  expect(flow.layers.map((layer) => layer.label)).toEqual(["@A", "@B"]);
  expect(
    flow.applications.map(({ layer, call, returned }) => [
      layer.label,
      call.name,
      call.parentLine,
      returned?.label,
    ]),
  ).toEqual([
    ["@B", "B", 23, "inner"],
    ["@A", "A", 22, "outer"],
  ]);
  expect(decoratorFlows(index)[0]!.applications).toEqual([]);
});

it("does not count evaluation, helper calls or printed strings as application steps", async () => {
  const source = `def helper(fn): return fn
def tag(fn):
    helper(fn)
    def wrapped(): return fn()
    return wrapped
@tag
def f(): pass
tag(f)
print("B 적용", "A 적용")
`;
  const { flows } = await example(source);
  expect(flows[0]!.applications.map((a) => a.call.name)).toEqual(["tag"]);
  expect(flows[0]!.applications[0]!.returned?.label).toBe("wrapped");
});

it("leaves unsupported decorator factories unconfirmed instead of inferring a wrapper", async () => {
  const { flows } = await example(
    "def factory():\n    def wrap(f): return f\n    return wrap\n@factory()\ndef f(): pass\n",
  );
  expect(flows[0]!.applications).toEqual([]);
  expect(flows[0]!.uncertain).toBe(true);
});
