import type { LanguageId } from "../shared/languages";
import { schemaVersion, type SelectionAction } from "../shared/messages";
import type { Structure, StructureMessage } from "../shared/structure";
import type { AnalysisRequest, AnalysisResult, SourceRange } from "./analysis";
import { createNodeIndex, type EditorSelection } from "./nodeIndex";

export interface SourceEditor {
  languageId: LanguageId;
  document: { readonly version: number; getText(): string };
  selection: EditorSelection;
  select(range: SourceRange): void;
  selectLine(line: number): void;
}

interface Options {
  current(): SourceEditor | undefined;
  isTrusted(): boolean;
  analyze(request: AnalysisRequest & { languageId: LanguageId }): Promise<AnalysisResult>;
  scriptExecutable(): Promise<string | undefined>;
  executionChanged(): void;
  send(message: StructureMessage): void;
  schedule?(run: () => void): () => void;
}

function afterEdits(run: () => void) {
  const timer = setTimeout(run, 120);
  return () => clearTimeout(timer);
}

interface Snapshot {
  document: SourceEditor["document"];
  languageId: LanguageId;
  version: number;
  requestId: number;
  abort: AbortController;
  execution?: { interpreter: string | undefined };
}

function matches(snapshot: Snapshot, editor: SourceEditor | undefined): editor is SourceEditor {
  return (
    snapshot.document === editor?.document &&
    snapshot.languageId === editor.languageId &&
    snapshot.version === editor.document.version
  );
}

export function createStructureSession({
  current,
  isTrusted,
  analyze,
  scriptExecutable,
  executionChanged,
  send,
  schedule = afterEdits,
}: Options) {
  let requestId = 0;
  let revision = 0;
  let active: Snapshot | undefined;
  let cancelDelay: (() => void) | undefined;
  let disposed = false;
  let view: Structure | null = null;
  let index: ReturnType<typeof createNodeIndex> | undefined;

  function publish(structure: Structure | null) {
    view = structure;
    send({ schemaVersion, requestId: ++revision, type: "structure", structure });
  }

  function invalidate() {
    cancelDelay?.();
    cancelDelay = undefined;
    active?.abort.abort();
    active = undefined;
    index = undefined;
  }

  async function findNode(snapshot: Snapshot) {
    // 분석 스레드가 보낸 경로는 사용하지 않는다. 환경이 없어도 구조는 유지한다.
    const interpreter = await scriptExecutable().catch(() => undefined);
    if (active !== snapshot || !isTrusted() || !matches(snapshot, current())) return;
    snapshot.execution = { interpreter };
    executionChanged();
  }

  async function run(snapshot: Snapshot) {
    if (active !== snapshot) return;
    cancelDelay = undefined;
    if (!isTrusted() || !matches(snapshot, current())) return refresh();
    let result: AnalysisResult;
    try {
      result = await analyze({
        languageId: snapshot.languageId,
        source: snapshot.document.getText(),
        requestId: snapshot.requestId,
        signal: snapshot.abort.signal,
      });
    } catch {
      result = { status: "failed" };
    }
    if (active !== snapshot) return;
    const editor = current();
    if (!isTrusted() || !matches(snapshot, editor)) return refresh();
    if (result.status === "ready") {
      if (snapshot.languageId === "python") snapshot.execution = { interpreter: result.interpreter };
      index = createNodeIndex(snapshot.requestId, result.nodes);
      publish({ status: "ready", nodes: index.nodes, ...index.focus(editor.selection) });
      if (snapshot.languageId !== "python") void findNode(snapshot);
    } else if (result.status === "syntaxError") {
      publish({
        status: "syntaxError",
        reason: result.reason,
        nodeId: `error-${snapshot.requestId}`,
        ...result.position,
      });
    } else {
      publish({ status: result.status === "cancelled" ? "failed" : result.status });
    }
  }

  function updateFocus(selection: EditorSelection, resend: boolean) {
    if (index && view?.status === "ready") {
      const focus = index.focus(selection);
      if (focus.activeId !== view.activeId) {
        view = { ...view, ...focus };
        if (!resend) send({ schemaVersion, requestId: ++revision, type: "highlight", ...focus });
      }
    }
    if (resend) publish(view);
  }

  function refresh(resend = false) {
    if (disposed) return;
    const editor = current();
    if (!editor || !isTrusted()) {
      invalidate();
      const next = editor ? { status: "untrusted" as const } : null;
      if (resend || next?.status !== view?.status) publish(next);
      return;
    }
    if (active && matches(active, editor)) {
      updateFocus(editor.selection, resend);
      return;
    }
    invalidate();
    const snapshot = {
      document: editor.document,
      languageId: editor.languageId,
      version: editor.document.version,
      requestId: ++requestId,
      abort: new AbortController(),
    };
    active = snapshot;
    publish({ status: "loading" });
    cancelDelay = schedule(() => {
      void run(snapshot);
    });
  }

  function select(nodeId: string, action: SelectionAction) {
    const editor = current();
    if (!active || !isTrusted() || !matches(active, editor)) return false;
    let range = index?.rangeFor(nodeId);
    if (view?.status === "syntaxError" && nodeId === view.nodeId) {
      const point = { line: view.line, character: view.character };
      range = { start: point, end: point };
    }
    if (!range) return false;
    if (action === "selectDeclaration" && !index?.isDeclaration(nodeId)) return false;
    if (
      action === "selectDefinition" &&
      !index?.focus(editor.selection).definitionIds.includes(nodeId)
    )
      return false;
    // JS·TS에서는 한 줄에 여러 함수를 선언할 수 있다.
    const singleLine = range.start.line === range.end.line;
    if (action === "selectNode" || (active.languageId !== "python" && singleLine))
      editor.select(range);
    else editor.selectLine(range.start.line);
    return true;
  }

  function dispose() {
    disposed = true;
    invalidate();
    view = null;
  }

  function execution() {
    if (!active || !index) return;
    if (!isTrusted() || !matches(active, current())) return;
    return active.execution;
  }

  return { refresh, select, invalidate, dispose, execution };
}
