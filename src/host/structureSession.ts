import { schemaVersion } from "../shared/messages";
import type { Structure, StructureMessage } from "../shared/structure";
import type { SourceRange } from "./analysis";
import { createNodeIndex, type EditorSelection } from "./nodeIndex";
import type { AnalysisResult, Analyzer } from "./python";

export interface SourceEditor {
  document: { readonly version: number; getText(): string };
  selection: EditorSelection;
  select(range: SourceRange): void;
}

interface Options {
  current(): SourceEditor | undefined;
  isTrusted(): boolean;
  analyze: Analyzer;
  send(message: StructureMessage): void;
  schedule?(run: () => void): () => void;
}

function afterEdits(run: () => void) {
  const timer = setTimeout(run, 120);
  return () => clearTimeout(timer);
}

interface Snapshot {
  document: SourceEditor["document"];
  version: number;
  requestId: number;
  abort: AbortController;
}

function matches(snapshot: Snapshot, editor: SourceEditor | undefined): editor is SourceEditor {
  return snapshot.document === editor?.document && snapshot.version === editor.document.version;
}

export function createStructureSession({
  current,
  isTrusted,
  analyze,
  send,
  schedule = afterEdits,
}: Options) {
  let requestId = 0;
  let revision = 0;
  let active: Snapshot | undefined;
  let cancelDelay: (() => void) | undefined;
  let disposed = false;
  let view: Structure | null = null;

  function publish(structure: Structure | null) {
    view = structure;
    send({ schemaVersion, requestId: ++revision, type: "structure", structure });
  }

  function invalidate() {
    cancelDelay?.();
    cancelDelay = undefined;
    active?.abort.abort();
    active = undefined;
  }

  async function run(snapshot: Snapshot) {
    if (active !== snapshot) return;
    cancelDelay = undefined;
    if (!isTrusted() || !matches(snapshot, current())) return refresh();
    let result: AnalysisResult;
    try {
      result = await analyze({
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
      const index = createNodeIndex(snapshot.requestId, result.nodes);
      publish({ status: "ready", nodes: index.nodes, ...index.focus(editor.selection) });
    } else if (result.status === "syntaxError") {
      publish({ status: "syntaxError", nodeId: `error-${snapshot.requestId}`, ...result.position });
    } else {
      publish({ status: result.status === "cancelled" ? "failed" : result.status });
    }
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
      if (resend) publish(view);
      return;
    }
    invalidate();
    const snapshot = {
      document: editor.document,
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

  function dispose() {
    disposed = true;
    invalidate();
    view = null;
  }

  return { refresh, invalidate, dispose };
}
