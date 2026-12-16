import { SourceMap } from "node:module";
import generate from "@babel/generator";
import traverse from "@babel/traverse";
import * as t from "@babel/types";
import { previewText } from "../shared/messages";
import { editorPositions, methodName, parseScript } from "./analyze";
import type { createEvents } from "./events";

export class UnsupportedAsync extends Error {}

const commonJSParameters = ["exports", "require", "module", "__filename", "__dirname"];

// Node.js 23.5는 columnNumber 대신 column만 제공한다.
interface GeneratedPosition {
  lineNumber: number;
  columnNumber?: number;
  column?: number;
}

function executable(node: t.Statement) {
  if (t.isImportDeclaration(node) || t.isEmptyStatement(node) || t.isExportAllDeclaration(node))
    return false;
  if (t.isExportNamedDeclaration(node) || t.isExportDefaultDeclaration(node))
    return !!node.declaration && !t.isFunctionDeclaration(node.declaration);
  return !t.isFunctionDeclaration(node);
}

// 함수 선언을 그대로 try 블록에 넣으면 블록 지역 선언으로 바뀐다.
// 변수는 원래 함수 범위에 두고, 본문이 시작되기 전에 같은 렉시컬 환경에서 초기화한다.
function functionBody(statements: t.Statement[]) {
  const declarations: t.Statement[] = [];
  const body: t.Statement[] = [];
  for (const statement of statements) {
    if (!t.isFunctionDeclaration(statement) || !statement.id) {
      body.push(statement);
      continue;
    }
    const fn = t.functionExpression(null, statement.params, statement.body);
    declarations.push(t.variableDeclaration("var", [t.variableDeclarator(statement.id, fn)]));
  }
  return t.blockStatement([...declarations, ...body]);
}

function isMethod(node: t.Node) {
  return t.isClassMethod(node) || t.isClassPrivateMethod(node) || t.isObjectMethod(node);
}

function originalMethods(source: string) {
  // 타입 단언과 수식어가 지워져도 메서드 본문의 여는 중괄호 위치는 같다.
  const methods = new Map<number, t.ClassMethod | t.ClassPrivateMethod | t.ObjectMethod>();
  t.traverseFast(parseScript(source, "typescript"), (node) => {
    if (isMethod(node)) methods.set(node.body.start!, node);
  });
  return methods;
}

export function instrument(source: string, key: string, original = source) {
  const tree = parseScript(source, "javascript");
  const methods = original === source ? undefined : originalMethods(original);
  let isModule = tree.program.sourceType === "module";
  const derivedClasses = new Set<number>();
  const position = editorPositions(source);
  const line = (node: t.Node) => t.numericLiteral(position(node.start!).line);
  function hook(action: keyof ReturnType<typeof createEvents>, ...args: t.Expression[]) {
    const method = t.memberExpression(t.identifier(key), t.identifier(action));
    return t.callExpression(method, args);
  }

  function mark(...args: Parameters<typeof hook>) {
    return t.expressionStatement(hook(...args));
  }

  function rethrow() {
    const error = t.identifier(key + "_error");
    return t.catchClause(error, t.blockStatement([
      mark("exception", error),
      t.throwStatement(error),
    ]));
  }

  function statements(body: t.Statement[]) {
    return body.flatMap<t.Statement>((node) =>
      executable(node) ? [mark("step", line(node)), node] : [node],
    );
  }

  function markStatements({ node }: { node: t.Program | t.BlockStatement | t.StaticBlock }) {
    node.body = statements(node.body);
  }

  function branch(node: t.Statement) {
    // 레이블과 루프 사이에 블록을 끼우면 continue의 대상이 달라진다.
    // 제어문 안에서 실제로 선택된 단일 문장만 감싼다.
    return t.isBlockStatement(node) || !executable(node)
      ? node
      : t.blockStatement([mark("step", line(node)), node]);
  }

  traverse(tree, {
    Class({ node }) {
      if (node.superClass) derivedClasses.add(node.start!);
    },
    AwaitExpression() { throw new UnsupportedAsync(); },
    Import() { throw new UnsupportedAsync(); },
    ForOfStatement({ node }) {
      if (node.await) throw new UnsupportedAsync();
    },
    Program: {
      enter({ scope }) {
        // Node.js의 CommonJS 래퍼 매개변수와 충돌하는 최상위 선언은 모듈로 해석한다.
        isModule ||= commonJSParameters.some((name) => {
          const kind = scope.getOwnBinding(name)?.kind;
          return kind === "let" || kind === "const";
        });
      },
      exit: markStatements,
    },
    BlockStatement: { exit: markStatements },
    StaticBlock: { exit: markStatements },
    IfStatement: {
      exit({ node }) {
        node.consequent = branch(node.consequent);
        if (node.alternate) node.alternate = branch(node.alternate);
      },
    },
    Loop: {
      exit({ node }) { node.body = branch(node.body); },
    },
    SwitchCase: {
      exit({ node }) { node.consequent = statements(node.consequent); },
    },
    TryStatement: {
      exit({ node }) {
        if (!node.finalizer) return;
        // 원래 catch 바깥으로 전파된 예외를 finally의 첫 문장보다 먼저 관측한다.
        if (node.handler)
          node.block = t.blockStatement([t.tryStatement(node.block, node.handler)]);
        node.handler = rethrow();
        // finally가 정상적으로 끝났을 때만 직전 예외의 전파가 이어진다.
        const resume = t.identifier(key + "_resume");
        node.finalizer.body.unshift(t.variableDeclaration("const", [
          t.variableDeclarator(resume, hook("suspendException")),
        ]));
        node.finalizer.body.push(t.expressionStatement(t.callExpression(resume, [])));
      },
    },
    Function: {
      exit({ node, parent }) {
        if (node.async || node.generator) throw new UnsupportedAsync();
        const variable = t.isVariableDeclarator(parent) && t.isIdentifier(parent.id) ? parent.id : null;
        const id = t.isFunctionDeclaration(node) || t.isFunctionExpression(node) ? node.id : null;
        const method = methods?.get(node.body.start!);
        const declaration = method ?? node;
        const name = isMethod(declaration)
          ? methodName(declaration, method ? original : source)
          : variable?.name ?? id?.name ?? "이름 없는 함수";
        const body = t.isBlockStatement(node.body)
          ? node.body
          : t.blockStatement([mark("step", line(node.body)), t.returnStatement(node.body)]);
        // 지시문은 원래 자리에 유지하고 return과 예외로 끝나는 경로를 모두 관측한다.
        body.body = [
          mark("enter", t.stringLiteral(previewText(name)), line(variable ?? declaration)),
          t.tryStatement(functionBody(body.body), rethrow(), t.blockStatement([mark("leave")])),
        ];
        node.body = body;
      },
    },
  });
  const { code, map } = generate(tree, {
    comments: false, sourceMaps: true, sourceFileName: "entry.js",
  }, source);
  if (!map) throw new Error("Missing source map");
  // 생성된 코드의 스택 위치를 Babel 원문 행을 거쳐 편집기의 행으로 되돌린다.
  const mapping = new SourceMap({ ...map, sourceRoot: "", sourcesContent: [] });
  const lineStarts = [0];
  for (const match of source.matchAll(/\r\n?|[\n\u2028\u2029]/g)) {
    lineStarts.push(match.index + match[0].length);
  }
  function originalLine(site: GeneratedPosition) {
    const row = site.lineNumber - 1;
    const column = site.columnNumber ?? site.column;
    if (!column) return null;
    const entry = mapping.findEntry(row, column - 1);
    if (!("originalLine" in entry) || entry.generatedLine !== row) return null;
    const start = lineStarts[entry.originalLine];
    if (start === undefined) return null;
    const offset = start + entry.originalColumn;
    // 자동 생성된 super 호출은 V8이 가리키는 class 키워드에 실제 호출식이 없다.
    if (derivedClasses.has(offset)) return null;
    return position(offset).line;
  }
  return { code, originalLine, isModule };
}
