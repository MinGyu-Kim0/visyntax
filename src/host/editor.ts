import { basename } from "node:path";
import type { Range, TextDocument, TextEditor } from "vscode";
import { previewLimit, type StepPreview, type StepRequest } from "../shared/messages";
import type { LineTarget } from "./session";

function preview(text: string) {
  if (text.length <= previewLimit) return text;
  // UTF-16 상위 서로게이트까지만 남았다면 문자 전체를 생략한다.
  return text.slice(0, previewLimit - 1).replace(/[\uD800-\uDBFF]$/, "") + "…";
}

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
      send({ ...request, type: "stepPreview", line, preview: preview(location.text) });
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
    location: { fileName: basename(fileName), line, character, preview: preview(text) },
    select() {
      if (isLocalPython(document) && document.version === version) select(editor, range);
    },
  };
}
