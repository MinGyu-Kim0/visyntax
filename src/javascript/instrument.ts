import generate from "@babel/generator";
import { parse } from "@babel/parser";
import traverse from "@babel/traverse";
import * as t from "@babel/types";
import { previewText } from "../shared/messages";
import { editorPositions } from "./analyze";

export function instrument(source: string, key: string) {
  const tree = parse(source, { sourceType: "unambiguous", attachComment: false });
  const position = editorPositions(source);
  const line = (node: t.Node) => t.numericLiteral(position(node.start!).line);
  function mark(action: "enter" | "step" | "leave", ...args: t.Expression[]) {
    const method = t.memberExpression(t.identifier(key), t.identifier(action));
    return t.expressionStatement(t.callExpression(method, args));
  }

  function statements(body: t.Statement[]) {
    return body.flatMap<t.Statement>((node) =>
      t.isFunctionDeclaration(node) || t.isEmptyStatement(node)
        ? [node]
        : [mark("step", line(node)), node],
    );
  }

  traverse(tree, {
    Program: {
      exit({ node }) { node.body = statements(node.body); },
    },
    BlockStatement: {
      exit({ node }) { node.body = statements(node.body); },
    },
    Function: {
      exit({ node, parent }) {
        if (node.async || node.generator) return;
        const variable = t.isVariableDeclarator(parent) && t.isIdentifier(parent.id) ? parent.id : null;
        const id = t.isFunctionDeclaration(node) || t.isFunctionExpression(node) ? node.id : null;
        const name = variable?.name ?? id?.name ?? "이름 없는 함수";
        const body = t.isBlockStatement(node.body)
          ? node.body
          : t.blockStatement([mark("step", line(node.body)), t.returnStatement(node.body)]);
        // 지시문은 원래 자리에 유지하고 return과 예외로 끝나는 경로를 모두 관측한다.
        body.body = [
          mark("enter", t.stringLiteral(previewText(name)), line(variable ?? node)),
          t.tryStatement(t.blockStatement(body.body), null, t.blockStatement([mark("leave")])),
        ];
        node.body = body;
      },
    },
  });
  return generate(tree, { comments: false }).code;
}
