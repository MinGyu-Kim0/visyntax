import * as v from "valibot";
import { envelope, offset } from "../shared/messages";
import { label, maxNodes, nodeKind, syntaxReason } from "../shared/structure";

const position = v.strictObject({ line: offset, character: offset });
const range = v.strictObject({ start: position, end: position });
const node = v.strictObject({
  kind: nodeKind,
  label,
  range,
  parent: v.optional(offset),
  callee: v.optional(label),
});
const analysis = v.variant("status", [
  v.strictObject({
    status: v.literal("ready"),
    nodes: v.pipe(v.array(node), v.maxLength(maxNodes)),
  }),
  v.strictObject({ status: v.literal("syntaxError"), reason: syntaxReason, position }),
  v.strictObject({ status: v.literal("tooLarge") }),
]);
const response = v.strictObject({ ...envelope, result: analysis });

export type Point = v.InferOutput<typeof position>;
export type SourceRange = v.InferOutput<typeof range>;
export type SyntaxNode = v.InferOutput<typeof node>;
export type Analysis = v.InferOutput<typeof analysis>;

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
    for (const [index, item] of result.nodes.entries()) {
      const { start, end } = item.range;
      if (!valid(start) || !valid(end) || compare(start, end) >= 0) return;
      if (item.parent !== undefined) {
        const parent = result.nodes[item.parent]?.range;
        if (
          !parent ||
          item.parent >= index ||
          compare(parent.start, start) > 0 ||
          compare(end, parent.end) > 0
        )
          return;
      }
    }
  }
  return result;
}
