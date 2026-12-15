import { expect, it } from "vitest";
import { classExample } from "../examples";
import { observe } from "../observations";
import { indexDefinitions } from "../../src/shared/definitions";
import { classRelations } from "../../src/shared/classes";
import { createTimeline } from "../../src/shared/playback";

async function example(source: string) {
  const { nodes, run } = await observe(source);
  const index = indexDefinitions(nodes);
  const timeline = createTimeline(run.events, index.resolve);
  return { run, index, timeline, ...classRelations(index, timeline) };
}

it("only includes observed method frames, and resumes the matching child each time", async () => {
  const { run, steps, timeline } = await example(classExample);
  expect(run.stdout).toBe("안녕! 안녕!\n");
  expect(steps).toHaveLength(8);
  for (const offset of [0, 4]) {
    const group = steps.slice(offset, offset + 4);
    expect(group.map((s) => [s.kind, s.call.definition?.label])).toEqual([
      ["call", "LoudGreeter.hello"],
      ["call", "Greeter.hello"],
      ["return", "Greeter.hello"],
      ["return", "LoudGreeter.hello"],
    ]);
    expect(group[1]!.call.parentCallId).toBe(group[0]!.call.callId);
    expect(timeline.steps[group[2]!.seq]!.frame?.call).toBe(group[0]!.call);
    expect(timeline.steps[group[2]!.seq]!.line).toBe(6);
  }
  expect(steps[0]!.call.callId).not.toBe(steps[4]!.call.callId);
});

it("keeps the override but removes parent execution without super", async () => {
  const changed = classExample.replace('super().hello() + "!"', '"반가워!"');
  const { run, steps, classes, index } = await example(changed);
  expect(run.stdout).toBe("반가워! 반가워!\n");
  expect(classes[1]!.methods[0]!.overrides).toBe(classes[0]!.methods[0]!.node);
  expect(steps?.map((s) => s.call.definition?.label)).toEqual(Array(4).fill("LoudGreeter.hello"));
  expect(classRelations(index).steps).toEqual([]);
});

it("links a single base, override and super expression but keeps construction sites separate", async () => {
  const { classes, instances } = await example(classExample);
  const [base, child] = classes;
  expect(classes.map((c) => c.node.label)).toEqual(["Greeter", "LoudGreeter"]);
  expect(child!.base).toBe(base!.node);
  expect(child!.methods[0]!.overrides).toBe(base!.methods[0]!.node);
  expect(child!.methods[0]!.superCalls.map((c) => [c.label, c.line])).toEqual([
    ["super().hello()", 6],
  ]);
  expect(instances.map((i) => [i.node.assignedTo, i.node.line, i.target?.label])).toEqual([
    ["first", 8, "LoudGreeter"],
    ["second", 9, "LoudGreeter"],
  ]);
  expect(instances[0]!.node.nodeId).not.toBe(instances[1]!.node.nodeId);
});

it("finds the closest inherited definition and excludes nested functions from method ownership", async () => {
  const { classes, instances } = await example(`class Base:
    def go(self): pass
class Mid(Base): pass
class Leaf(Mid):
    def go(self):
        def nested(): return super().go()
        return print(super().go())
def separate():
    class Base: pass
leaf = Leaf(); Leaf()
`);
  const method = classes[2]!.methods[0]!;
  expect(method.overrides).toBe(classes[0]!.methods[0]!.node);
  expect(method.superCalls.map((c) => c.line)).toEqual([6]);
  expect(instances.map((i) => i.node.assignedTo)).toEqual(["leaf", undefined]);
  expect(instances.map((i) => i.node.character)).toEqual([7, 15]);
});

it("does not choose among duplicate definitions or claim a dynamic base", async () => {
  const { classes, instances } = await example(`class Parent: pass
class Parent: pass
class Child(Parent):
    def run(self): pass
class Outer: pass
class More(Parent, Outer): pass
class Dynamic((lambda: Parent)()): pass
duplicate = Parent()
`);
  expect(classes[2]!.base).toBeNull();
  expect(classes[2]!.methods[0]!.overrides).toBeNull();
  expect(classes[4]!.base).toBeNull();
  expect(classes[5]!.base).toBeNull();
  expect(instances).toHaveLength(1);
  expect(instances[0]!.target).toBeNull();
});
