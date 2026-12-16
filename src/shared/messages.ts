import * as v from "valibot";
import { isLanguageId, type LanguageId } from "./languages";

export const schemaVersion = 1;
export const positiveId = v.pipe(v.number(), v.safeInteger(), v.minValue(1));
export const offset = v.pipe(v.number(), v.safeInteger(), v.minValue(0));
export const languageId = v.custom<LanguageId>(isLanguageId);
export const envelope = {
  schemaVersion: v.literal(schemaVersion),
  requestId: positiveId,
};
export const nodeId = v.pipe(v.string(), v.minLength(1), v.maxLength(128));
const request = v.variant("type", [
  v.strictObject({ ...envelope, type: v.literal("ready") }),
  v.strictObject({ ...envelope, type: v.literal("selectNode"), nodeId }),
  v.strictObject({ ...envelope, type: v.literal("selectDefinition"), nodeId }),
  v.strictObject({ ...envelope, type: v.literal("selectDeclaration"), nodeId }),
  v.strictObject({ ...envelope, type: v.literal("startRecording"), revision: positiveId }),
  v.strictObject({ ...envelope, type: v.literal("stopRecording"), runId: positiveId }),
  v.strictObject({ ...envelope, type: v.literal("showStep"), runId: positiveId, seq: offset }),
  v.strictObject({ ...envelope, type: v.literal("selectStep"), runId: positiveId, seq: positiveId }),
]);

export type WebviewRequest = v.InferOutput<typeof request>;
export type StepRequest = Extract<WebviewRequest, { seq: number }>;
export type SelectionAction = Extract<WebviewRequest, { nodeId: string }>["type"];

export function readRequest(input: unknown): WebviewRequest | undefined {
  const result = v.safeParse(request, input);
  return result.success ? result.output : undefined;
}

export const previewLimit = 240;

export function previewText(text: string) {
  if (text.length <= previewLimit) return text;
  // UTF-16 상위 서로게이트까지만 남았다면 문자 전체를 생략한다.
  return text.slice(0, previewLimit - 1).replace(/[\uD800-\uDBFF]$/, "") + "…";
}

const preview = v.pipe(v.string(), v.maxLength(previewLimit));
const stepPreview = v.strictObject({
  ...envelope,
  type: v.literal("stepPreview"),
  runId: positiveId,
  seq: positiveId,
  line: offset,
  preview,
});
export type StepPreview = v.InferOutput<typeof stepPreview>;

export function readStepPreview(input: unknown): StepPreview | undefined {
  const result = v.safeParse(stepPreview, input);
  return result.success ? result.output : undefined;
}

const location = v.strictObject({
  nodeId,
  languageId,
  fileName: v.pipe(v.string(), v.minLength(1), v.maxLength(1024)),
  line: offset,
  character: offset,
  preview,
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
