import * as v from "valibot";
import { envelope, nodeId, offset } from "./messages";

export const nodeKind = v.picklist(["function", "class", "method", "call", "decorator"]);
export const label = v.pipe(v.string(), v.minLength(1), v.maxLength(240));
export const maxNodes = 2000;
export const syntaxReason = v.picklist([
  "brackets",
  "indentation",
  "string",
  "colon",
  "character",
  "syntax",
]);

const entry = v.strictObject({
  nodeId,
  kind: nodeKind,
  label,
  line: offset,
  character: v.optional(offset),
  depth: offset,
});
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
