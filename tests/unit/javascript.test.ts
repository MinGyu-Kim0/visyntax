import { expect, it } from "vitest";
import { readAnalysis, type SourceRange } from "../../src/host/analysis";
import { analyzeScript, type ScriptLanguage } from "../../src/javascript/analyze";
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
