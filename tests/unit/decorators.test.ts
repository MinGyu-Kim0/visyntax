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

it.each([
  ["as written", decoratorExample, 1, "6", ["outer", "inner", "double"]],
  ["no call", decoratorExample.replace("print(double(3))", ""), 0, "A 적용", []],
  ["skipped", decoratorExample.replace("value = fn(n)", "value = 0"), 0, "0", ["outer", "inner"]],
  [
    "same line",
    decoratorExample.replace("value = fn(n)", "value = fn(n) + fn(n)"),
    2,
    "12",
    ["outer", "inner", "double", "double"],
  ],
] as const)(
  "separates observed calls and returns for %s",
  async (_name, source, count, last, entered) => {
    const { timeline, run, flows } = await example(source);
    const flow = flows[0]!;
    expect(flow.originalCount).toBe(count);
    expect(flow.uncertain).toBe(false);
    expect(run.stdout.trimEnd().split("\n").at(-1)).toBe(last);
    const steps = flow.steps;
    expect(steps.filter((s) => s.kind === "call").map((s) => s.call.name)).toEqual(entered);
    const order = steps.map((s) => [s.call.name, s.kind]);
    expect(order).toEqual(
      !entered.length
        ? []
        : [
            ["outer", "call"],
            ["inner", "call"],
            ...Array.from({ length: count }, () => [
              ["double", "call"],
              ["double", "return"],
            ]).flat(),
            ["inner", "return"],
            ["outer", "return"],
          ],
    );
    expect(steps.map((s) => s.seq)).toEqual(steps.map((s) => s.seq).sort((a, b) => a - b));
    const originals = steps.filter((s) => s.call.name === "double" && s.kind === "call");
    expect(new Set(originals.map((s) => s.call.callId)).size).toBe(count);
    const wrappers = steps.filter((s) => s.kind === "call" && s.call.name !== "double");
    expect(wrappers.map((s) => flow.wrapperLayers.get(s.call.callId)?.label)).toEqual(
      entered.length ? ["@A", "@B"] : [],
    );
    for (const { seq, call } of originals) {
      expect(call.parentCallId).toBe(wrappers[1]!.call.callId);
      expect(call.parentLine).toBe(16);
      const top = timeline.steps[seq]!.frame!;
      expect([top.call.name, top.parent?.call.name, top.parent?.parent?.call.name]).toEqual([
        "double",
        "inner",
        "outer",
      ]);
      const exit = steps.find((s) => s.kind === "return" && s.call.callId === call.callId)!;
      expect(timeline.steps[exit.seq]!.frame?.call.name).toBe("inner");
    }
  },
);

it("does not invent a wrapper exit after an interrupted trace", async () => {
  const { timeline, run, index } = await example(decoratorExample);
  const inner = timeline.calls.find((c) => c.name === "inner")!;
  const prefix = createTimeline(run.events.slice(0, inner.seq), index.resolve);
  const flow = decoratorFlows(index, prefix)[0]!;
  expect(flow.steps?.map((s) => [s.call.name, s.kind])).toEqual([
    ["outer", "call"],
    ["inner", "call"],
  ]);
});

it("does not give one wrapper's calls to two different originals", async () => {
  const source = `def deco(fn):
    def wrap(): return fn()
    return wrap
@deco
def first(): pass
@deco
def second(): pass
first()
`;
  const { flows } = await example(source);
  expect(flows.map((f) => f.originalCount)).toEqual([1, 0]);
  expect(flows[1]!.steps).toEqual([]);
  expect(flows[1]!.uncertain).toBe(true);
});

it("does not attribute a separate, manually wrapped function to the decorated original", async () => {
  const { flows, timeline } = await example(`def deco(fn):
    def wrap(): return fn()
    return wrap
@deco
def first(): pass
def second(): pass
alias = deco(second)
alias()
`);
  expect(timeline.calls.map((c) => c.name)).toContain("wrap");
  expect(flows[0]!.steps).toHaveLength(0);
  expect(flows[0]!.uncertain).toBe(true);
});

it.each([
  ["def work(): yield 7", "print(next(work()))"],
  ["async def work(): return 7", "import asyncio\nprint(asyncio.run(work()))"],
  ["def " + "f".repeat(121) + "(): return 7", "print(" + "f".repeat(121) + "())"],
])(
  "does not certify a zero count for a target without a matching frame %s",
  async (declaration, invoke) => {
    const { flows, run } = await example(
      "def tag(fn):\n    def wrap(): return fn()\n    return wrap\n@tag\n" +
        declaration +
        "\n" +
        invoke +
        "\n",
    );
    expect(run.stdout).toBe("7\n");
    expect(flows[0]!.uncertain).toBe(true);
  },
);

it("keeps the inner wrapper when an outer decorator returns it unchanged", async () => {
  const { flows, run } = await example(`def same(fn): return fn
def traced(fn):
    def wrapped(): return fn()
    return wrapped
@same
@traced
def work(): return 4
print(work())
`);
  expect(run.stdout).toBe("4\n");
  const flow = flows[0]!;
  expect(flow.applications.map((a) => a.call.name)).toEqual(["traced", "same"]);
  expect(flow.uncertain).toBe(false);
  expect(Array.from(flow.wrapperLayers.values()).map((layer) => layer.label)).toEqual(["@traced"]);
});

it("does not move a call during decoration into a later invocation", async () => {
  const { flows, run } = await example(`def eager(fn):
    fn()
    return fn
@eager
def work(): print("실행")
work()
`);
  expect(run.stdout).toBe("실행\n실행\n");
  const flow = flows[0]!;
  expect(flow.originalCount).toBe(2);
  expect(flow.steps.map((s) => s.call.callId)).toEqual([4, 4]);
  expect(flow.definitionSteps.map((s) => [s.call.callId, s.kind])).toEqual([
    [2, "call"],
    [3, "call"],
    [3, "return"],
  ]);
});

it("does not merge distinct closures when the same decorator is stacked twice", async () => {
  const { flows, timeline, run } = await example(`def deco(fn):
    def wrapped(): return fn() + 1
    return wrapped
@deco
@deco
def work(): return 1
print(work())
`);
  expect(run.stdout).toBe("3\n");
  const flow = flows[0]!;
  expect(flow.applications.map((a) => a.layer.line)).toEqual([4, 3]);
  const wrappers = timeline.calls.filter((call) => call.name === "wrapped");
  expect(wrappers).toHaveLength(2);
  expect(wrappers[1]!.parentCallId).toBe(wrappers[0]!.callId);
  expect(wrappers[0]!.definition).toEqual(wrappers[1]!.definition);
  expect(flow.uncertain).toBe(true);
  expect(flow.wrapperLayers.size).toBe(0);
  expect(flow.originalCount).toBe(1);
  expect(flow.steps.map((step) => [step.call.name, step.kind])).toEqual([
    ["work", "call"],
    ["work", "return"],
  ]);
});
