export const languages = {
  python: { name: "Python", runtime: "CPython" },
  javascript: { name: "JavaScript", runtime: "Node.js" },
  typescript: { name: "TypeScript", runtime: "Node.js" },
} as const;

export type LanguageId = keyof typeof languages;
export type ScriptLanguage = Exclude<LanguageId, "python">;

export function isLanguageId(value: unknown): value is LanguageId {
  return typeof value === "string" && Object.hasOwn(languages, value);
}
