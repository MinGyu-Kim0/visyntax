import * as v from "valibot";

export const schemaVersion = 1;
export const positiveId = v.pipe(v.number(), v.safeInteger(), v.minValue(1));
export const envelope = {
  schemaVersion: v.literal(schemaVersion),
  requestId: positiveId,
};
export const nodeId = v.pipe(v.string(), v.minLength(1), v.maxLength(128));
const request = v.variant("type", [
  v.strictObject({ ...envelope, type: v.literal("ready") }),
  v.strictObject({ ...envelope, type: v.literal("selectNode"), nodeId }),
  v.strictObject({ ...envelope, type: v.literal("selectDefinition"), nodeId }),
  v.strictObject({ ...envelope, type: v.literal("startRecording"), revision: positiveId }),
  v.strictObject({ ...envelope, type: v.literal("stopRecording"), runId: positiveId }),
]);

export type WebviewRequest = v.InferOutput<typeof request>;
export type SelectionAction = Extract<WebviewRequest, { nodeId: string }>["type"];

export function readRequest(input: unknown): WebviewRequest | undefined {
  const result = v.safeParse(request, input);
  return result.success ? result.output : undefined;
}

export const previewLimit = 240;
export const offset = v.pipe(v.number(), v.safeInteger(), v.minValue(0));
const location = v.strictObject({
  nodeId,
  fileName: v.pipe(v.string(), v.minLength(1), v.maxLength(1024)),
  line: offset,
  character: offset,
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
