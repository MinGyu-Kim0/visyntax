import type { TextEditor } from "vscode";
import { expect, it, vi } from "vitest";
import { lineTarget } from "../../src/host/editor";
import { previewLimit } from "../../src/shared/messages";

function editorWith(text: string) {
  const range = { start: { line: 4, character: 0 }, end: { line: 4, character: text.length } };
  const document = {
    uri: { scheme: "file" },
    fileName: "/folder/example.py",
    languageId: "python",
    isClosed: false,
    version: 1,
    validatePosition: (position: unknown) => position,
    lineAt: () => ({ text, range }),
  };
  const selection = { active: { line: 4, character: 2 } };
  return { document, editor: { document, selection } as unknown as TextEditor };
}

it("omits paths and cuts long previews without splitting an emoji", () => {
  const prefix = "a".repeat(previewLimit - 2);
  const { editor } = editorWith(prefix + "😀more");
  const target = lineTarget(editor, vi.fn())!;
  expect(target.location).toEqual({
    fileName: "example.py",
    line: 4,
    character: 2,
    preview: prefix + "…",
  });
});

it.each(["changed", "closed", "changed language"])(
  "rejects a selection after the document has %s",
  (state) => {
    const { document, editor } = editorWith("  print(42)");
    const select = vi.fn();
    const target = lineTarget(editor, select)!;
    if (state === "changed") document.version++;
    else if (state === "closed") document.isClosed = true;
    else document.languageId = "plaintext";
    target.select();
    expect(select).not.toHaveBeenCalled();
  },
);

it("clears the target for unsupported or missing editors", () => {
  const { document, editor } = editorWith("hello");
  expect(lineTarget(undefined, vi.fn())).toBeUndefined();
  document.uri.scheme = "untitled";
  expect(lineTarget(editor, vi.fn())).toBeUndefined();
  document.uri.scheme = "file";
  document.languageId = "plaintext";
  expect(lineTarget(editor, vi.fn())).toBeUndefined();
});
