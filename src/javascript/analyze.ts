import { parse } from "@babel/parser";
import traverse, { type NodePath } from "@babel/traverse";
import type { Class, ClassMethod, ClassPrivateMethod, File, Node, ObjectMethod } from "@babel/types";
import type { AnalysisResult, Point, SyntaxNode } from "../host/analysis";
import type { ScriptLanguage } from "../shared/languages";
import { previewLimit, previewText } from "../shared/messages";
import { maxNodes } from "../shared/structure";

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

export function methodName(node: ClassMethod | ClassPrivateMethod | ObjectMethod, source: string) {
  const key = source.slice(node.key.start!, node.key.end!);
  const name = node.computed ? "[" + key + "]" : key;
  const access = node.kind === "get" || node.kind === "set" ? node.kind + " " : "";
  return ("static" in node && node.static ? "static " : "") + access + name;
}

function superMethod(callee: Node) {
  if (callee.type === "Super") return "constructor";
  if (
    callee.type === "MemberExpression" &&
    callee.object.type === "Super" &&
    !callee.computed &&
    callee.property.type === "Identifier"
  ) {
    return previewText(callee.property.name);
  }
  return undefined;
}

// Babel은 U+2028과 U+2029도 줄바꿈으로 센다. 편집기와 같은 기준으로 UTF-16 위치를 찾는다.
export function editorPositions(source: string) {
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

function syntaxReason(code: unknown) {
  if (code === "UnterminatedString" || code === "UnterminatedTemplate") return "string";
  if (code === "InvalidOrUnexpectedToken") return "character";
  return "syntax";
}

function callLabel(source: string, start: number, end: number) {
  // 긴 중첩 호출마다 전체 본문을 복사하지 않는다.
  const stop = Math.min(end, start + previewLimit);
  const text = source.slice(start, stop).replace(/[\r\n]+[ \t]*/g, " ");
  return stop < end ? text.replace(/[\uD800-\uDBFF]$/, "") + "…" : text;
}

export function parseScript(source: string, language: ScriptLanguage) {
  return parse(source, {
    sourceType: "unambiguous",
    plugins: language === "typescript" ? ["typescript"] : [],
    attachComment: false,
  });
}

export function analyzeScript(source: string, language: ScriptLanguage): AnalysisResult {
  const position = editorPositions(source);
  try {
    const tree = parseScript(source, language);
    return { status: "ready", nodes: collectNodes(tree, source, position) };
  } catch (error) {
    if (error instanceof RangeError) return { status: "tooLarge" };
    if (error instanceof SyntaxError && "pos" in error && typeof error.pos === "number") {
      const reason = syntaxReason("reasonCode" in error && error.reasonCode);
      return { status: "syntaxError", reason, position: position(error.pos) };
    }
    return { status: "failed" };
  }
}

function collectNodes(tree: File, source: string, position: (offset: number) => Point) {
  const nodes: SyntaxNode[] = [];
  const indices = new Map<Node, number>();
  const links: (() => void)[] = [];

  function link(path: NodePath, site: SyntaxNode, target: Node) {
    const name = unwrapExpression(target);
    if (name.type !== "Identifier") return;
    const binding = path.scope.getBinding(name.name);
    if (!binding?.constant) return;
    const expected = site.kind === "class" || path.isNewExpression() ? "class" : "function";
    // 호출 뒤에 선언된 함수도 있으므로 전체 구문의 위치가 정해진 뒤 연결한다.
    links.push(() => {
      const index = indices.get(binding.path.node);
      if (index === undefined) return;
      const declaration = nodes[index]!;
      if (declaration === site || declaration.kind !== expected) return;
      site.definitionIndex = index;
      if (site.kind === "class") {
        site.base = declaration.label;
        return;
      }
      site.callee = declaration.label;
      const parent = path.parentPath;
      if (!path.isNewExpression() || !parent?.isVariableDeclarator()) return;
      if (parent.node.id.type === "Identifier") site.assignedTo = previewText(parent.node.id.name);
    });
  }

  function add(path: NodePath, kind: SyntaxNode["kind"], name?: string) {
    if (nodes.length >= maxNodes) throw new RangeError("Too many nodes");
    const { start, end } = path.node;
    if (start == null || end == null) throw new Error("Missing source range");
    const ancestor = path.findParent((parent) => indices.has(parent.node));
    const parent = ancestor ? indices.get(ancestor.node) : undefined;
    const label = previewText(name ?? callLabel(source, start, end));
    indices.set(path.node, nodes.length);
    const range = { start: position(start), end: position(end) };
    const node: SyntaxNode = { kind, label, parent, range };
    nodes.push(node);
    return node;
  }

  function addClass(path: NodePath, cls: Class, name?: string) {
    const node = add(path, "class", name ?? cls.id?.name ?? "이름 없는 클래스");
    const base = cls.superClass;
    if (base) {
      node.base = null;
      link(path, node, base);
    }
  }

  traverse(tree, {
    enter(path) {
      if (path.isTSType() || path.isTSInterfaceDeclaration() || path.isTSDeclareFunction())
        path.skip();
    },
    FunctionDeclaration(path) {
      add(path, "function", path.node.id?.name ?? "이름 없는 함수");
    },
    VariableDeclarator(path) {
      const { id, init } = path.node;
      if (id.type !== "Identifier" || !init) return;
      const value = unwrapExpression(init);
      if (value.type === "ArrowFunctionExpression" || value.type === "FunctionExpression")
        add(path, "function", id.name);
      else if (value.type === "ClassExpression") addClass(path, value, id.name);
      else return;
      // 표현식 안의 이름과 바깥 변수는 서로 다른 바인딩이지만 같은 정의를 가리킨다.
      indices.set(value, indices.get(path.node)!);
    },
    ClassDeclaration(path) {
      if (path.node.declare) path.skip();
      else addClass(path, path.node);
    },
    ClassExpression(path) {
      if (!indices.has(path.node)) addClass(path, path.node);
    },
    ClassMethod(path) {
      const method = add(path, "method", methodName(path.node, source));
      const { kind, accessibility, computed } = path.node;
      if (kind === "constructor" || accessibility === "private" || computed)
        method.canOverride = false;
    },
    ClassPrivateMethod(path) {
      add(path, "method", methodName(path.node, source)).canOverride = false;
    },
    "CallExpression|OptionalCallExpression|NewExpression"(path) {
      const call = add(path, "call");
      if (path.isNewExpression()) link(path, call, path.node.callee);
      else if (path.isCallExpression() || path.isOptionalCallExpression()) {
        call.superMethod = superMethod(path.node.callee);
        link(path, call, path.node.callee);
      }
    },
  });
  for (const resolve of links) resolve();
  return nodes;
}
