import { parse } from "@babel/parser";
import traverse, { type NodePath } from "@babel/traverse";
import type { Class, ClassMethod, ClassPrivateMethod, Node } from "@babel/types";
import type { AnalysisResult, SyntaxNode } from "../host/analysis";

export type ScriptLanguage = "javascript" | "typescript";

function unwrapExpression(node: Node): Node {
  while (
    node.type === "TSAsExpression" ||
    node.type === "TSSatisfiesExpression" ||
    node.type === "TSNonNullExpression" ||
    node.type === "TSTypeAssertion"
  ) {
    node = node.expression;
  }
  return node;
}

function methodName(node: ClassMethod | ClassPrivateMethod, source: string) {
  const key = source.slice(node.key.start!, node.key.end!);
  const name = node.computed ? "[" + key + "]" : key;
  const access = node.kind === "get" || node.kind === "set" ? node.kind + " " : "";
  return (node.static ? "static " : "") + access + name;
}

function superMethod(callee: Node) {
  if (callee.type === "Super") return "constructor";
  if (
    callee.type === "MemberExpression" &&
    callee.object.type === "Super" &&
    !callee.computed &&
    callee.property.type === "Identifier"
  ) return callee.property.name;
  return undefined;
}

// Babel은 U+2028과 U+2029도 줄바꿈으로 센다. 편집기와 같은 기준으로 UTF-16 위치를 찾는다.
function editorPositions(source: string) {
  const starts = [0];
  for (const match of source.matchAll(/\r\n?|\n/g)) starts.push(match.index + match[0].length);
  return (offset: number) => {
    let line = 0;
    let end = starts.length;
    while (line + 1 < end) {
      const middle = (line + end) >>> 1;
      if (starts[middle]! <= offset) line = middle;
      else end = middle;
    }
    return { line, character: offset - starts[line]! };
  };
}

export function analyzeScript(source: string, language: ScriptLanguage): AnalysisResult {
  const tree = parse(source, {
    sourceType: "unambiguous",
    plugins: language === "typescript" ? ["typescript"] : [],
    attachComment: false,
  });
  const position = editorPositions(source);
  const nodes: SyntaxNode[] = [];
  const indices = new Map<Node, number>();
  function add(path: NodePath, kind: SyntaxNode["kind"], name?: string) {
    const { start, end } = path.node;
    if (start == null || end == null) throw new Error("Missing source range");
    const ancestor = path.findParent((parent) => indices.has(parent.node));
    const parent = ancestor ? indices.get(ancestor.node) : undefined;
    const label = name ?? source.slice(start, end).replace(/\s+/g, " ");
    indices.set(path.node, nodes.length);
    const range = { start: position(start), end: position(end) };
    const node: SyntaxNode = { kind, label, parent, range };
    nodes.push(node);
    return node;
  }

  function addClass(path: NodePath, cls: Class, name?: string) {
    const node = add(path, "class", name ?? cls.id?.name ?? "이름 없는 클래스");
    const base = cls.superClass;
    if (base) node.base = base.type === "Identifier" ? base.name : null;
  }

  traverse(tree, {
    enter(path) {
      if (path.isTSType() || path.isTSInterfaceDeclaration() || path.isTSDeclareFunction())
        path.skip();
    },
    FunctionDeclaration(path) {
      if (path.node.id) add(path, "function", path.node.id.name);
    },
    VariableDeclarator(path) {
      const { id, init } = path.node;
      if (id.type !== "Identifier" || !init) return;
      const value = unwrapExpression(init);
      if (value.type === "ArrowFunctionExpression" || value.type === "FunctionExpression")
        add(path, "function", id.name);
      if (value.type === "ClassExpression") {
        addClass(path, value, id.name);
        indices.set(value, indices.get(path.node)!);
      }
    },
    ClassDeclaration(path) {
      if (path.node.declare) path.skip();
      else addClass(path, path.node);
    },
    ClassExpression(path) {
      if (!indices.has(path.node)) addClass(path, path.node);
    },
    ClassMethod(path) {
      add(path, "method", methodName(path.node, source));
    },
    ClassPrivateMethod(path) {
      add(path, "method", methodName(path.node, source));
    },
    "CallExpression|OptionalCallExpression|NewExpression"(path) {
      const call = add(path, "call");
      if (path.isCallExpression() || path.isOptionalCallExpression())
        call.superMethod = superMethod(path.node.callee);
    },
  });
  return { status: "ready", nodes };
}
