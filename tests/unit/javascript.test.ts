import { expect, it } from "vitest";
import { readAnalysis, type SourceRange } from "../../src/host/analysis";
import { createNodeIndex } from "../../src/host/nodeIndex";
import { analyzeScript } from "../../src/javascript/analyze";
import type { ScriptLanguage } from "../../src/shared/languages";
import { classRelations } from "../../src/shared/classes";
import { indexDefinitions } from "../../src/shared/definitions";
import { schemaVersion } from "../../src/shared/messages";

function outline(source: string, language: ScriptLanguage = "javascript") {
  const result = analyzeScript(source, language);
  expect(result.status).toBe("ready");
  if (result.status !== "ready") throw new Error("Missing structure");
  expect(readAnalysis({ schemaVersion, requestId: 1, result }, 1, source)).toEqual(result);
  return result.nodes;
}

function selected(source: string, { start, end }: SourceRange) {
  const rows = source.split(/\r\n?|\n/);
  const offset = ({ line, character }: SourceRange["start"]) =>
    rows.slice(0, line).reduce((sum, row) => sum + row.length + 1, character);
  return rows.join("\n").slice(offset(start), offset(end));
}

it.each(["javascript", "typescript"] as const)(
  "reads %s declarations and nested calls in source order without running the program",
  (language) => {
    const parameter = language === "typescript" ? "n: number" : "n";
    const source = [
      'import "module-that-does-not-exist";',
      "function double(" + parameter + ") { return n * 2; }",
      "function total(" + parameter + ") {",
      "  return double(n) + double(n + 1);",
      "}",
      "console.log(total(3));",
      'throw "never executed"; // double(4)',
    ].join("\n");
    const nodes = outline(source, language);
    expect(nodes.map(({ kind, label, parent }) => [kind, label, parent])).toEqual([
      ["function", "double", undefined],
      ["function", "total", undefined],
      ["call", "double(n)", 1],
      ["call", "double(n + 1)", 1],
      ["call", "console.log(total(3))", undefined],
      ["call", "total(3)", 4],
    ]);
    expect(selected(source, nodes[3]!.range)).toBe("double(n + 1)");
    expect(selected(source, nodes[1]!.range)).toBe(source.split("\n").slice(2, 5).join("\n"));
  },
);

it.each(["javascript", "typescript"] as const)(
  "keeps calls inside an anonymous %s default function and selects its full declaration",
  (language) => {
    const declaration = "function () {\n  helper();\n}";
    const source = "export default " + declaration + "\nfunction helper() {}";
    const nodes = outline(source, language);
    expect(nodes.map(({ kind, label, parent }) => [kind, label, parent])).toEqual([
      ["function", "이름 없는 함수", undefined],
      ["call", "helper()", 0],
      ["function", "helper", undefined],
    ]);
    const index = createNodeIndex(1, nodes);
    const id = index.nodes[0]!.nodeId;
    const range = index.rangeFor(id)!;
    expect(selected(source, range)).toBe(declaration);
    expect(index.focus({ ...range, active: range.end }).activeId).toBe(id);
    expect(selected(source, nodes[1]!.range)).toBe("helper()");
    expect(nodes[1]!.definitionIndex).toBe(2);
  },
);

it("keeps VS Code UTF-16 ranges for identical calls, CRLF and multiline expressions", () => {
  const line = 'const s = "한😀"; double(1); double(1);';
  const source = line + "\r\nwrap(\r\n  double(2)\r\n);";
  const nodes = outline(source);
  expect(nodes.map((node) => selected(source, node.range))).toEqual([
    "double(1)",
    "double(1)",
    "wrap(\n  double(2)\n)",
    "double(2)",
  ]);
  expect(nodes[1]!.range.start).toEqual({ line: 0, character: line.lastIndexOf("double") });
  expect(nodes[2]).toMatchObject({
    label: "wrap( double(2) )",
    range: { start: { line: 1, character: 0 }, end: { line: 3, character: 1 } },
  });
  expect(nodes[3]!.parent).toBe(2);
});

it("counts a Unicode line separator in a string as a character in the editor", () => {
  const source = 'const label = "왼쪽\u2028오른쪽"; show(label);';
  expect(outline(source)[0]?.range.start).toEqual({ line: 0, character: source.indexOf("show") });
});

it.each(["javascript", "typescript"] as const)(
  "names arrow functions and function expressions by their %s variable",
  (language) => {
    const type = language === "typescript" ? ": number" : "";
    const first = "double = (n" + type + ") => scale(n, 2)";
    const source = "const " + first + ", twice = function(n) { return double(n); };";
    const nodes = outline(source, language);
    expect(nodes.map(({ kind, label, parent }) => [kind, label, parent])).toEqual([
      ["function", "double", undefined],
      ["call", "scale(n, 2)", 0],
      ["function", "twice", undefined],
      ["call", "double(n)", 2],
    ]);
    expect(selected(source, nodes[0]!.range)).toBe(first);
    expect(selected(source, nodes[2]!.range)).toBe("twice = function(n) { return double(n); }");
  },
);

it("keeps runtime expressions in TypeScript wrappers and skips type-only syntax", () => {
  const source = [
    "type Mapper = (x: number) => number;",
    "interface API { [key()](): void; double(n: number): number; }",
    "declare function twice(n: number): number;",
    "const double: Mapper = ((x) => twice(x)) satisfies Mapper;",
    'const message = "twice(3)"; /* twice(4) */',
    "double?.(5 as number);",
  ].join("\n");
  expect(outline(source, "typescript").map((node) => node.label)).toEqual([
    "double",
    "twice(x)",
    "double?.(5 as number)",
  ]);
});

it.each(["javascript", "typescript"] as const)(
  "groups %s methods under their class and keeps constructor and super calls",
  (language) => {
    const source = [
      "class Base { run() { return 1; } }",
      "class Child extends Base {",
      "  constructor() { super(); }",
      "  run() { return wrap(super.run()); }",
      "  #secret() {}",
      "  static run() {}",
      "}",
      "const obj = new Child(); obj.run();",
    ].join("\n");
    const nodes = outline(source, language);
    expect(nodes.map(({ kind, label, parent }) => [kind, label, parent])).toEqual([
      ["class", "Base", undefined],
      ["method", "run", 0],
      ["class", "Child", undefined],
      ["method", "constructor", 2],
      ["call", "super()", 3],
      ["method", "run", 2],
      ["call", "wrap(super.run())", 5],
      ["call", "super.run()", 6],
      ["method", "#secret", 2],
      ["method", "static run", 2],
      ["call", "new Child()", undefined],
      ["call", "obj.run()", undefined],
    ]);
    expect(nodes[2]!.base).toBe("Base");
    expect(nodes[4]!.superMethod).toBe("constructor");
    expect(nodes[7]!.superMethod).toBe("run");
    expect(selected(source, nodes[5]!.range)).toBe("run() { return wrap(super.run()); }");
    expect(selected(source, nodes[10]!.range)).toBe("new Child()");
  },
);

it("shows class expressions, computed keys and dynamic bases without guessing a base", () => {
  const source = [
    "declare class API { work(): void; }",
    "const Child = class extends mixin(Base) { [getKey()]() { run(); } };",
    "new Child();",
  ].join("\n");
  const nodes = outline(source, "typescript");
  expect(nodes.map(({ label, parent }) => [label, parent])).toEqual([
    ["Child", undefined],
    ["mixin(Base)", 0],
    ["[getKey()]", 0],
    ["getKey()", 2],
    ["run()", 2],
    ["new Child()", undefined],
  ]);
  expect(nodes[0]!.base).toBeNull();
});

function callTargets(source: string, language: ScriptLanguage = "javascript") {
  const nodes = outline(source, language);
  const index = createNodeIndex(9, nodes);
  return nodes.filter(({ kind }) => kind === "call").map(({ range, label }) => {
    const focus = index.focus({ ...range, active: range.end });
    return [label, focus.definitionIds.map((id) => index.rangeFor(id)?.start.line)];
  });
}

it.each(["javascript", "typescript"] as const)(
  "binds both %s calls to one definition and respects nearer declarations",
  (language) => {
    const source = [
      "double(1); double(1);",
      "function double(n) { return n * 2; }",
      "{ const double = (n) => n + n; double?.(2); }",
      "function apply(double) { return double(3); }",
      "function total() { return double(4); }",
      "other.double(5);",
    ].join("\n");
    expect(callTargets(source, language)).toEqual([
      ["double(1)", [1]],
      ["double(1)", [1]],
      ["double?.(2)", [2]],
      ["double(3)", []],
      ["double(4)", [1]],
      ["other.double(5)", []],
    ]);
  },
);

it.each(["javascript", "typescript"] as const)(
  "links a named %s expression through its inner name and its variable without leaking scope",
  (language) => {
    const source = [
      "const factorial = function factorial(n) { return n > 1 ? n * factorial(n - 1) : 1; };",
      "factorial(5);",
      "function repeat() {}",
      "const run = function repeat(n) { return repeat(n - 1); };",
      "run(3); repeat();",
      "const apply = function again(again) { return again(1); };",
      "again(2);",
      "const Box = class Local { clone() { return new Local(); } };",
      "new Box(); new Local();",
    ].join("\n");
    expect(callTargets(source, language)).toEqual([
      ["factorial(n - 1)", [0]],
      ["factorial(5)", [0]],
      ["repeat(n - 1)", [3]],
      ["run(3)", [3]],
      ["repeat()", [2]],
      ["again(1)", []],
      ["again(2)", []],
      ["new Local()", [7]],
      ["new Box()", [7]],
      ["new Local()", []],
    ]);
  },
);

it("does not guess the definition of imports, reassigned names or parameters", () => {
  const source = [
    "import { remote } from './lib'; remote(1);",
    "let fn = () => 1; fn = remote; fn();",
    "class Box {}",
    "function wrap(Box) { return new Box(); }",
    "Box();",
  ].join("\n");
  expect(callTargets(source)).toEqual([
    ["remote(1)", []],
    ["fn()", []],
    ["new Box()", []],
    ["Box()", []],
  ]);
});

it("binds TypeScript generic calls and new expressions to local declarations", () => {
  const source = [
    "class Box<T> { show() {} }",
    "function build() {",
    "  class Box<T> { show() {} }",
    "  class Child extends Box<number> { show() { super.show(); } }",
    "  const item = new Box<number>();",
    "  return new Child();",
    "}",
    "const id = <T>(n: T) => n; (id as typeof id)<number>(2);",
  ].join("\n");
  expect(callTargets(source, "typescript")).toEqual([
    ["super.show()", []],
    ["new Box<number>()", [2]],
    ["new Child()", [3]],
    ["(id as typeof id)<number>(2)", [7]],
  ]);
  const { nodes } = createNodeIndex(3, outline(source, "typescript"));
  const { classes, instances } = classRelations(indexDefinitions(nodes));
  expect(classes[2]?.base?.line).toBe(2);
  expect(classes[2]?.methods[0]?.overrides?.line).toBe(2);
  expect(instances.map(({ node, target }) => [node.assignedTo, target?.line])).toEqual([
    ["item", 2],
    [undefined, 3],
  ]);
});

it.each(["javascript", "typescript"] as const)(
  "reports an editor position for invalid %s without copying parser messages or source",
  (language) => {
    const line = 'const s = "한😀"; double(1;';
    const source = "const n = 1;\r\n" + line;
    const result = analyzeScript(source, language);
    expect(result).toEqual({
      status: "syntaxError",
      reason: "syntax",
      position: { line: 1, character: line.length - 1 },
    });
    expect(readAnalysis({ schemaVersion, requestId: 2, result }, 2, source)).toEqual(result);
    expect(outline(source.slice(0, -1) + ");", language)[0]?.label).toBe("double(1)");
    expect(analyzeScript('let s = "unfinished', language)).toEqual({
      status: "syntaxError",
      reason: "string",
      position: { line: 0, character: 8 },
    });
    expect(analyzeScript("const n = 😀;", language)).toEqual({
      status: "syntaxError",
      reason: "character",
      position: { line: 0, character: 10 },
    });
  },
);

it("rejects type annotations in JavaScript and JSX in both modes", () => {
  const typed = "function double(n: number) { return 2 * n; }";
  expect(analyzeScript(typed, "javascript")).toMatchObject({ status: "syntaxError" });
  expect(outline(typed, "typescript")[0]?.label).toBe("double");
  for (const mode of ["javascript", "typescript"] as const)
    expect(analyzeScript("const n = <Tag />;", mode)).toMatchObject({ status: "syntaxError" });
});

it("aborts oversized structures and deep syntax without partial results", () => {
  const calls = "f();".repeat(2000);
  expect(outline(calls)).toHaveLength(2000);
  expect(analyzeScript(calls + "f();", "javascript")).toEqual({ status: "tooLarge" });
  const deep = "f(".repeat(5000) + ")".repeat(5000);
  expect(analyzeScript(deep, "typescript")).toEqual({ status: "tooLarge" });
});

it("bounds labels without splitting emoji, changing literal spaces or truncating ranges", () => {
  const name = "f".repeat(260);
  const call = 'f("' + "a".repeat(235) + '😀")';
  const source = [
    "function " + name + "() {}",
    name + "();",
    call + ";",
    'f("1  2");',
    "class C { m() { super." + name + "(); } }",
    "const " + name + "x = new C();",
  ].join("\n");
  const nodes = outline(source);
  expect(nodes[0]?.label).toBe(name.slice(0, 239) + "…");
  expect(nodes[2]!.label).toBe(call.slice(0, 238) + "…");
  expect(selected(source, nodes[2]!.range)).toBe(call);
  expect(nodes[3]?.label).toBe('f("1  2")');
});

it.each(["javascript", "typescript"] as const)(
  "does not offer a %s override for private names, constructors or computed keys",
  (language) => {
    const extra = language === "typescript" ? "private helper() {}" : "";
    const methods = "#read() {} " + extra + " [key()]() {} run() {}";
    const source = [
      "class Base { constructor() {} " + methods + " }",
      "class Child extends Base { constructor() { super(); } " + methods + " }",
    ].join("\n");
    const { nodes } = createNodeIndex(1, outline(source, language));
    const { classes } = classRelations(indexDefinitions(nodes));
    const child = classes[1]!.methods;
    expect(child.map((entry) => entry.node.label)).toContain("#read");
    const overrides = child.filter((entry) => entry.overrides);
    expect(overrides.map((entry) => entry.node.label)).toEqual(["run"]);
    expect(child[0]!.superCalls[0]?.label).toBe("super()");
  },
);
