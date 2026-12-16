import type { TextEditor } from "vscode";
import { expect, it, vi } from "vitest";
import { createPlaybackEditor, lineTarget } from "../../src/host/editor";
import { previewLimit, readStepPreview } from "../../src/shared/messages";

function editorWith(text: string) {
  const range = { start: { line: 4, character: 0 }, end: { line: 4, character: text.length } };
  const document = {
    uri: { scheme: "file" },
    fileName: "/folder/example.py",
    languageId: "python",
    isClosed: false,
    lineCount: 5,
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
    languageId: "python",
    fileName: "example.py",
    line: 4,
    character: 2,
    preview: prefix + "…",
  });
});

it.each(["javascript", "typescript"])(
  "uses local %s mode for selection and replay even on a .py file",
  (languageId) => {
    const { editor, document } = editorWith("double(1)");
    document.languageId = languageId;
    const select = vi.fn();
    const target = lineTarget(editor, select);
    expect(target?.location).toMatchObject({ languageId, fileName: "example.py" });
    target?.select();
    expect(select).toHaveBeenCalledExactlyOnceWith(editor, document.lineAt().range);
    const mark = vi.fn();
    const send = vi.fn();
    const playback = createPlaybackEditor({ current: () => editor, send, mark, select });
    playback.show(show, 4);
    playback.select(4);
    expect(mark).toHaveBeenCalledExactlyOnceWith(editor, document.lineAt().range);
    expect(send).toHaveBeenCalledExactlyOnceWith({
      ...show, type: "stepPreview", line: 4, preview: "double(1)",
    });
    expect(select).toHaveBeenCalledTimes(2);
    document.languageId = "python";
    target?.select();
    expect(select).toHaveBeenCalledTimes(2);
    document.languageId = languageId;
    document.uri.scheme = "vscode-remote";
    expect(lineTarget(editor, select)).toBeUndefined();
    playback.show(show, 4);
    playback.select(4);
    expect(mark).toHaveBeenLastCalledWith(editor, undefined);
    expect(send).toHaveBeenCalledOnce();
    expect(select).toHaveBeenCalledTimes(2);
  },
);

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

const show = { type: "showStep", runId: 7, seq: 12, requestId: 45, schemaVersion: 1 } as const;

it("marks without selecting and only sends a bounded preview of the marked line", () => {
  const prefix = "a".repeat(previewLimit - 2);
  const { editor, document } = editorWith(prefix + "😀more");
  const mark = vi.fn();
  const select = vi.fn();
  const send = vi.fn();
  const view = createPlaybackEditor({ current: () => editor, send, mark, select });
  view.show(show, 4);
  expect(mark).toHaveBeenCalledExactlyOnceWith(editor, document.lineAt().range);
  expect(select).not.toHaveBeenCalled();
  const preview = { ...show, type: "stepPreview", line: 4, preview: prefix + "…" };
  expect(readStepPreview(send.mock.calls[0]![0])).toEqual(preview);
  view.select(4);
  expect(select).toHaveBeenCalledExactlyOnceWith(editor, document.lineAt().range);
  expect(send).toHaveBeenCalledOnce();
});

it("clears the previous editor even after a switch and rejects a missing or invalid line", () => {
  const { editor } = editorWith("print(14)");
  const current = vi.fn<() => TextEditor | undefined>(() => editor);
  const mark = vi.fn();
  const select = vi.fn();
  const send = vi.fn();
  const view = createPlaybackEditor({ current, mark, select, send });
  view.show(show, 4);
  current.mockReturnValue(undefined);
  view.clear();
  view.select(4);
  expect(mark).toHaveBeenLastCalledWith(editor, undefined);
  view.show(show, 4);
  current.mockReturnValue(editor);
  view.show(show, 5);
  view.select(5);
  expect(send).toHaveBeenCalledOnce();
  expect(select).not.toHaveBeenCalled();
});
