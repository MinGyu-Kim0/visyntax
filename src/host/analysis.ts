import { isAbsolute } from "node:path";
import * as v from "valibot";
import { envelope, offset } from "../shared/messages";
import {
  label,
  maxNodes,
  nodeKind,
  syntaxFields,
  syntaxReason,
  validSyntax,
} from "../shared/structure";

const position = v.strictObject({ line: offset, character: offset });
const range = v.strictObject({ start: position, end: position });
const node = v.strictObject({
  ...syntaxFields,
  kind: nodeKind,
  label,
  range,
  parent: v.optional(offset),
});
const analysis = v.variant("status", [
  v.strictObject({
    status: v.literal("ready"),
    nodes: v.pipe(v.array(node), v.maxLength(maxNodes)),
  }),
  v.strictObject({ status: v.literal("syntaxError"), reason: syntaxReason, position }),
  v.strictObject({ status: v.literal("tooLarge") }),
]);
const interpreter = v.pipe(
  v.string(),
  v.maxLength(32768),
  v.check(isAbsolute),
  v.check((path) => !path.includes("\0")),
);
const response = v.strictObject({
  ...envelope,
  result: analysis,
  interpreter: v.optional(interpreter),
});

export type Point = v.InferOutput<typeof position>;
export type SourceRange = v.InferOutput<typeof range>;
export type SyntaxNode = v.InferOutput<typeof node>;
export type Analysis = v.InferOutput<typeof analysis> & { interpreter?: string };

export const maxSourceBytes = 1024 * 1024;
export type AnalysisResult =
  Analysis | { status: "noInterpreter" | "timeout" | "failed" | "cancelled" };
export interface AnalysisRequest {
  source: string;
  requestId: number;
  signal: AbortSignal;
}
export type Analyzer = (request: AnalysisRequest) => Promise<AnalysisResult>;

export function compare(a: Point, b: Point) {
  return a.line - b.line || a.character - b.character;
}

export function readAnalysis(
  input: unknown,
  requestId: number,
  source: string,
): Analysis | undefined {
  const parsed = v.safeParse(response, input);
  if (!parsed.success || parsed.output.requestId !== requestId) return;
  const { result } = parsed.output;
  const lines = source.split(/\r\n?|\n/);
  const valid = ({ line, character }: Point) => {
    const text = lines[line];
    return (
      text !== undefined &&
      character <= text.length &&
      !/[\uDC00-\uDFFF]/.test(text.charAt(character))
    );
  };
  if (result.status === "syntaxError" && !valid(result.position)) return;
  if (result.status === "ready") {
    const ancestors: { index: number; range: SourceRange }[] = [];
    const rows = [];
    for (const [index, item] of result.nodes.entries()) {
      const { start, end } = item.range;
      if (!valid(start) || !valid(end) || compare(start, end) >= 0) return;
      if (item.decorator && item.decorator.expressionLine > end.line) return;
      const previous = result.nodes[index - 1];
      if (previous && compare(previous.range.start, start) > 0) return;
      // 가장 안쪽 구문을 찾는 인덱스가 기대하는 원문 순서와 직접 부모를 검증한다.
      let parent = ancestors.at(-1);
      while (parent && compare(parent.range.end, start) <= 0) {
        ancestors.pop();
        parent = ancestors.at(-1);
      }
      if (item.parent !== parent?.index) return;
      if (parent) {
        const byEnd = compare(end, parent.range.end);
        if (byEnd > 0 || (byEnd === 0 && compare(start, parent.range.start) === 0)) return;
      }
      rows.push({ ...item, line: start.line, depth: ancestors.length });
      ancestors.push({ index, range: item.range });
    }
    if (!validSyntax(rows)) return;
  }
  if (result.status === "ready" && parsed.output.interpreter) {
    return { ...result, interpreter: parsed.output.interpreter };
  }
  return result;
}
