import { expect, it } from "vitest";
import { classExample } from "../examples";
import { observe } from "../observations";
import { indexDefinitions } from "../../src/shared/definitions";
import { classRelations } from "../../src/shared/classes";

async function example(source: string) {
  const { nodes, run } = await observe(source);
  const index = indexDefinitions(nodes);
  return { run, index, ...classRelations(index) };
}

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
