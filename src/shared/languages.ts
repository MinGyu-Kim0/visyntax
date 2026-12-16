export const languages = {
  python: { name: "Python", recording: true },
  javascript: { name: "JavaScript", recording: false },
  typescript: { name: "TypeScript", recording: false },
} as const;

export type LanguageId = keyof typeof languages;
export type ScriptLanguage = Exclude<LanguageId, "python">;

export function isLanguageId(value: unknown): value is LanguageId {
  return typeof value === "string" && Object.hasOwn(languages, value);
}
