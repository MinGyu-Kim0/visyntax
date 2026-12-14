import * as v from "valibot";

export const schemaVersion = 1;
const envelope = {
  schemaVersion: v.literal(schemaVersion),
  requestId: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
};
const nodeId = v.pipe(v.string(), v.minLength(1), v.maxLength(128));
const request = v.variant("type", [
  v.strictObject({ ...envelope, type: v.literal("ready") }),
  v.strictObject({ ...envelope, type: v.literal("selectNode"), nodeId }),
]);

export type WebviewRequest = v.InferOutput<typeof request>;

export function readRequest(input: unknown): WebviewRequest | undefined {
  const result = v.safeParse(request, input);
  return result.success ? result.output : undefined;
}

export const previewLimit = 240;
const position = v.pipe(v.number(), v.safeInteger(), v.minValue(0));
const location = v.strictObject({
  nodeId,
  fileName: v.pipe(v.string(), v.minLength(1), v.maxLength(1024)),
  line: position,
  character: position,
  preview: v.pipe(v.string(), v.maxLength(previewLimit)),
});
const update = v.strictObject({
  ...envelope,
  type: v.literal("location"),
  location: v.nullable(location),
});

export type LineLocation = v.InferOutput<typeof location>;
export type LocationMessage = v.InferOutput<typeof update>;

export function readLocation(input: unknown): LocationMessage | undefined {
  const result = v.safeParse(update, input);
  return result.success ? result.output : undefined;
}
