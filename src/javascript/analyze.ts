import { parse } from "@babel/parser";
import traverse, { type NodePath } from "@babel/traverse";
import type { Node } from "@babel/types";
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
    if (start == null || end == null) return;
    const ancestor = path.findParent((parent) => indices.has(parent.node));
    const parent = ancestor ? indices.get(ancestor.node) : undefined;
    const label = name ?? source.slice(start, end).replace(/\s+/g, " ");
    indices.set(path.node, nodes.length);
    nodes.push({ kind, label, parent, range: { start: position(start), end: position(end) } });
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
    },
    "CallExpression|OptionalCallExpression"(path) {
      add(path, "call");
    },
  });
  return { status: "ready", nodes };
}
