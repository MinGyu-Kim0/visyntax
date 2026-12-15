import * as v from "valibot";
import { envelope, nodeId, offset, previewLimit } from "./messages";

export const nodeKind = v.picklist(["function", "class", "method", "call", "decorator"]);
export const label = v.pipe(v.string(), v.minLength(1), v.maxLength(previewLimit));
export const maxNodes = 2000;
export const syntaxReason = v.picklist([
  "brackets",
  "indentation",
  "string",
  "colon",
  "character",
  "syntax",
]);

export const syntaxFields = {
  suspendable: v.optional(v.literal(true)),
  canOverride: v.optional(v.literal(false)),
  // base가 없으면 부모를 적지 않은 클래스, null이면 단일 이름으로 좁힐 수 없는 부모다.
  base: v.optional(v.nullable(label)),
  callee: v.optional(label),
  // 어댑터가 같은 파일의 선언을 하나로 좁힌 경우에만 보내는 노드 배열의 위치다.
  definitionIndex: v.optional(offset),
  assignedTo: v.optional(label),
  superMethod: v.optional(label),
  decorator: v.optional(
    v.strictObject({
      targetLine: offset,
      expressionLine: offset,
      name: v.optional(label),
    }),
  ),
};

const entry = v.strictObject({
  ...syntaxFields,
  nodeId,
  kind: nodeKind,
  label,
  line: offset,
  character: v.optional(offset),
  depth: offset,
});
export type StructureNode = v.InferOutput<typeof entry>;

type SyntaxRow = Omit<StructureNode, "nodeId" | "character">;
export function validSyntax(rows: SyntaxRow[]) {
  let target: { line: number; depth: number } | undefined;
  for (const row of rows) {
    const { kind, line, depth, decorator, callee, assignedTo, superMethod, base } = row;
    if (kind !== "class" && base !== undefined) return false;
    if (row.canOverride !== undefined && kind !== "method") return false;
    if (row.definitionIndex !== undefined) {
      const target = rows[row.definitionIndex];
      if (!target || target === row) return false;
      if (kind === "class") {
        if (target.kind !== "class" || target.label !== base) return false;
      } else if (
        kind !== "call" ||
        (target.kind !== "class" && target.kind !== "function") ||
        target.label !== callee
      ) return false;
    }
    if (row.suspendable && kind !== "function" && kind !== "method") return false;
    if (kind !== "call" && (callee || superMethod)) return false;
    if ((assignedTo && !callee) || (callee && superMethod)) return false;
    // @ 안의 호출식을 지나면 같은 깊이의 다음 정의가 장식 대상이다.
    if ((kind === "decorator") !== Boolean(decorator)) return false;
    if (decorator) {
      if (decorator.expressionLine < line || decorator.expressionLine >= decorator.targetLine)
        return false;
      if (target && (target.line !== decorator.targetLine || target.depth !== depth)) return false;
      target = { line: decorator.targetLine, depth };
    } else if (target) {
      if (kind === "call" && depth > target.depth && line < target.line) continue;
      if (kind === "call" || kind === "decorator" || line !== target.line || depth !== target.depth)
        return false;
      target = undefined;
    }
  }
  return !target;
}
const selection = {
  activeId: v.nullable(nodeId),
  definitionIds: v.pipe(v.array(nodeId), v.maxLength(maxNodes)),
};
const ready = v.pipe(
  v.strictObject({
    status: v.literal("ready"),
    nodes: v.pipe(v.array(entry), v.maxLength(maxNodes)),
    ...selection,
  }),
  v.check(({ nodes, activeId, definitionIds }) => {
    const ids = new Set(nodes.map((node) => node.nodeId));
    return (
      ids.size === nodes.length &&
      validSyntax(nodes) &&
      (activeId === null || ids.has(activeId)) &&
      definitionIds.every((id) => ids.has(id))
    );
  }),
);
const structure = v.union([
  ready,
  v.strictObject({
    status: v.literal("syntaxError"),
    reason: syntaxReason,
    nodeId,
    line: offset,
    character: offset,
  }),
  v.strictObject({
    status: v.picklist(["loading", "untrusted", "noInterpreter", "timeout", "failed", "tooLarge"]),
  }),
]);
const update = v.variant("type", [
  v.strictObject({ ...envelope, type: v.literal("structure"), structure: v.nullable(structure) }),
  v.strictObject({ ...envelope, type: v.literal("highlight"), ...selection }),
]);

export type Structure = v.InferOutput<typeof structure>;
export type StructureMessage = v.InferOutput<typeof update>;

export function readStructure(input: unknown): StructureMessage | undefined {
  const parsed = v.safeParse(update, input);
  return parsed.success ? parsed.output : undefined;
}
