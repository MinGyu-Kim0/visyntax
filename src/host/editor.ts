import { basename } from "node:path";
import type { Range, TextDocument, TextEditor } from "vscode";
import { previewText, type StepPreview, type StepRequest } from "../shared/messages";
import type { LineTarget } from "./session";

export function isLocalPython(document: TextDocument) {
  return !document.isClosed && document.uri.scheme === "file" && document.languageId === "python";
}

interface PlaybackEditor {
  current(): TextEditor | undefined;
  mark(editor: TextEditor, range: Range | undefined): void;
  select(editor: TextEditor, range: Range): void;
  send(message: StepPreview): void;
}

export function createPlaybackEditor({ current, mark, select, send }: PlaybackEditor) {
  let marked: TextEditor | undefined;

  function clear() {
    if (marked) mark(marked, undefined);
    marked = undefined;
  }

  function target(line: number) {
    const editor = current();
    if (!editor || !isLocalPython(editor.document)) return;
    if (line < 0 || line >= editor.document.lineCount) return;
    const { text, range } = editor.document.lineAt(line);
    return { editor, text, range };
  }

  return {
    clear,
    show(request: StepRequest, line: number) {
      const location = target(line);
      if (location?.editor !== marked) clear();
      if (!location) return;
      marked = location.editor;
      mark(marked, location.range);
      send({ ...request, type: "stepPreview", line, preview: previewText(location.text) });
    },
    select(line: number) {
      const location = target(line);
      if (location) select(location.editor, location.range);
    },
  };
}

export function lineTarget(
  editor: TextEditor | undefined,
  select: (editor: TextEditor, range: Range) => void,
): LineTarget | undefined {
  if (!editor) return;
  const { document, selection } = editor;
  if (!isLocalPython(document)) return;
  const { version, fileName } = document;
  const { line, character } = document.validatePosition(selection.active);
  const { text, range } = document.lineAt(line);
  return {
    location: { fileName: basename(fileName), line, character, preview: previewText(text) },
    select() {
      if (isLocalPython(document) && document.version === version) select(editor, range);
    },
  };
}
