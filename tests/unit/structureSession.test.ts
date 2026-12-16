import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resolve } from "node:path";
import { createSession } from "../../src/host/session";
import { createStructureSession, type SourceEditor } from "../../src/host/structureSession";
import type { AnalysisResult, Analyzer } from "../../src/host/analysis";
import type { StructureMessage } from "../../src/shared/structure";

const start = { line: 0, character: 0 };
const end = { line: 0, character: 3 };
const range = { start, end };
const ready: AnalysisResult = {
  status: "ready",
  nodes: [{ kind: "call", label: "f()", range, callee: "f" }],
};

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

function setup() {
  const select = vi.fn();
  const source = { version: 1, getText: vi.fn(() => "f()") };
  const editor: SourceEditor = {
    languageId: "python",
    document: source,
    selection: { start, end: start, active: start },
    select,
    selectLine: vi.fn(),
  };
  const env: { editor?: SourceEditor | undefined; trusted: boolean } = { editor, trusted: true };
  const analyze = vi.fn<Analyzer>().mockResolvedValue(ready);
  const scriptExecutable = vi.fn<() => Promise<string | undefined>>().mockResolvedValue(undefined);
  const executionChanged = vi.fn();
  const messages: StructureMessage[] = [];
  const session = createStructureSession({
    current: () => env.editor,
    isTrusted: () => env.trusted,
    analyze,
    scriptExecutable,
    executionChanged,
    send: (message) => messages.push(message),
  });
  return { editor, env, source, select, analyze, scriptExecutable, executionChanged, messages, session };
}

function connect(session: ReturnType<typeof createStructureSession>) {
  const panel = createSession(() => undefined, vi.fn(), session);
  panel.receive({ type: "ready", schemaVersion: 1, requestId: 1 });
  return panel;
}

it("invalidates a snapshot on language changes even with the same document and version", async () => {
  const { editor, analyze, session, messages, select } = setup();
  session.refresh();
  await vi.runAllTimersAsync();
  const initial = messages.at(-1);
  if (initial?.type !== "structure" || initial.structure?.status !== "ready")
    throw new Error("Missing Python analysis");
  const pythonNode = initial.structure.nodes[0]!.nodeId;
  expect(session.execution()).toBeDefined();
  editor.languageId = "javascript";
  expect(session.execution()).toBeUndefined();
  expect(session.select(pythonNode, "selectNode")).toBe(false);
  let complete!: (result: AnalysisResult) => void;
  analyze.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  session.refresh();
  await vi.runAllTimersAsync();
  expect(analyze).toHaveBeenLastCalledWith(expect.objectContaining({ languageId: "javascript" }));
  editor.languageId = "typescript";
  session.refresh();
  expect(analyze.mock.calls[1]![0].signal.aborted).toBe(true);
  await vi.runAllTimersAsync();
  expect(analyze).toHaveBeenLastCalledWith(expect.objectContaining({ languageId: "typescript" }));
  const last = messages.at(-1);
  complete({ status: "failed" });
  await vi.runAllTimersAsync();
  expect(messages.at(-1)).toBe(last);
  expect(last).toMatchObject({ structure: { status: "ready" } });
  expect(session.execution()).toEqual({ interpreter: undefined });
  expect(session.select(pythonNode, "selectNode")).toBe(false);
  expect(select).not.toHaveBeenCalled();
  editor.languageId = "python";
  session.refresh();
  await vi.runAllTimersAsync();
  expect(session.execution()).toBeDefined();
});

it.each(["javascript", "typescript"] as const)(
  "checks trust before reading %s and uses only the Host executable",
  async (languageId) => {
    const { editor, env, source, analyze, messages, session, scriptExecutable } = setup();
    editor.languageId = languageId;
    env.trusted = false;
    session.refresh();
    await vi.runAllTimersAsync();
    expect(source.getText).not.toHaveBeenCalled();
    expect(analyze).not.toHaveBeenCalled();
    expect(scriptExecutable).not.toHaveBeenCalled();
    expect(messages.at(-1)).toMatchObject({ structure: { status: "untrusted" } });
    env.trusted = true;
    scriptExecutable.mockResolvedValue(resolve("bin", "node"));
    analyze.mockResolvedValueOnce({ status: "ready", nodes: [], interpreter: resolve("python") });
    session.refresh();
    await vi.runAllTimersAsync();
    expect(messages.at(-1)).toMatchObject({ structure: { status: "ready" } });
    expect(session.execution()).toEqual({ interpreter: resolve("bin", "node") });
    expect(scriptExecutable).toHaveBeenCalledOnce();
    expect(JSON.stringify(messages)).not.toContain("interpreter");
  },
);

it("publishes structure before Node.js lookup and discards a late result for the previous mode", async () => {
  const { session, scriptExecutable, executionChanged, messages, editor } = setup();
  let finish!: (path: string) => void;
  scriptExecutable.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  editor.languageId = "javascript";
  session.refresh();
  await vi.runAllTimersAsync();
  expect(messages.at(-1)).toMatchObject({ structure: { status: "ready" } });
  expect(scriptExecutable).toHaveBeenCalledOnce();
  expect(session.execution()).toBeUndefined();
  editor.languageId = "typescript";
  session.refresh();
  await vi.runAllTimersAsync();
  expect(session.execution()).toEqual({ interpreter: undefined });
  expect(executionChanged).toHaveBeenCalledOnce();
  finish(resolve("previous", "node"));
  await vi.runAllTimersAsync();
  expect(executionChanged).toHaveBeenCalledOnce();
  expect(session.execution()).toEqual({ interpreter: undefined });
  expect(messages.at(-1)).toMatchObject({ structure: { status: "ready" } });
});

it("binds the analyzer interpreter only to the current trusted version, outside the panel", async () => {
  const { session, messages, env, analyze, source } = setup();
  const interpreter = resolve("tool", "python3");
  analyze.mockResolvedValueOnce({ status: "ready", nodes: [], interpreter });
  session.refresh();
  expect(session.execution()).toBeUndefined();
  await vi.runAllTimersAsync();
  expect(session.execution()).toEqual({ interpreter });
  expect(JSON.stringify(messages)).not.toContain("interpreter");
  env.trusted = false;
  expect(session.execution()).toBeUndefined();
  env.trusted = true;
  source.version++;
  expect(session.execution()).toBeUndefined();
  session.refresh();
  await vi.runAllTimersAsync();
  expect(session.execution()).toEqual({ interpreter: undefined });
  session.invalidate();
  expect(session.execution()).toBeUndefined();
});

it("maps valid requests once, refusing arbitrary IDs and targets after edits", async () => {
  const { session, select, source, env, messages } = setup();
  const panel = connect(session);
  await vi.runAllTimersAsync();
  const update = messages.at(-1);
  expect(update).toMatchObject({ type: "structure", structure: { status: "ready" } });
  if (update?.type !== "structure" || update.structure?.status !== "ready")
    throw new Error("Missing nodes");
  const nodeId = update.structure.nodes[0]!.nodeId;
  const request = { type: "selectNode", schemaVersion: 1, requestId: 2, nodeId };
  panel.receive({ ...request, nodeId: "unknown" });
  panel.receive({ ...request, range });
  panel.receive({ ...request, schemaVersion: 2 });
  expect(select).not.toHaveBeenCalled();
  panel.receive(request);
  panel.receive(request);
  expect(select).toHaveBeenCalledExactlyOnceWith(range);
  env.trusted = false;
  panel.receive({ ...request, requestId: 3 });
  env.trusted = true;
  source.version++;
  panel.receive({ ...request, requestId: 4 });
  panel.refresh();
  await vi.runAllTimersAsync();
  panel.receive({ ...request, requestId: 5 });
  expect(select).toHaveBeenCalledOnce();
});

it("limits definition jumps to the current call and keeps whole-node selections separate", async () => {
  const { editor, analyze, source, messages, select, session } = setup();
  const declaration = { start, end: { line: 1, character: 8 } };
  const call = { line: 2, character: 0 };
  source.getText.mockReturnValue("def f():\n    pass\nf()");
  editor.selection = { active: call, start: call, end: call };
  analyze.mockResolvedValueOnce({
    status: "ready",
    nodes: [
      { kind: "function", label: "f", range: declaration },
      {
        kind: "call",
        label: "f()",
        callee: "f",
        range: { start: call, end: { line: 2, character: 3 } },
      },
    ],
  });
  const panel = connect(session);
  await vi.runAllTimersAsync();
  const message = messages.at(-1);
  if (message?.type !== "structure" || message.structure?.status !== "ready")
    throw new Error("Missing nodes");
  const { activeId, definitionIds } = message.structure;
  const jump = {
    type: "selectDefinition",
    requestId: 2,
    schemaVersion: 1,
    nodeId: definitionIds[0],
  };
  panel.receive({ ...jump, nodeId: activeId });
  panel.receive({ ...jump, line: 7 });
  expect(editor.selectLine).not.toHaveBeenCalled();
  panel.receive(jump);
  panel.receive(jump);
  expect(editor.selectLine).toHaveBeenCalledExactlyOnceWith(0);
  editor.selection = { active: start, start, end: start };
  panel.receive({ ...jump, requestId: 3 });
  expect(editor.selectLine).toHaveBeenCalledOnce();
  expect(select).not.toHaveBeenCalled();
  panel.receive({ ...jump, type: "selectNode", requestId: 4 });
  expect(select).toHaveBeenCalledExactlyOnceWith(declaration);
});

it("selects the declaration line of a relationship only for a current trusted definition", async () => {
  const { editor, env, analyze, source, messages, session, select } = setup();
  source.getText.mockReturnValue("@A\ndef f():\n    pass");
  const at = (line: number, character = 0) => ({ line, character });
  const annotation = { start, end: at(0, 2) };
  analyze.mockResolvedValueOnce({
    status: "ready",
    nodes: [
      {
        kind: "decorator",
        label: "@A",
        range: annotation,
        decorator: { targetLine: 1, expressionLine: 0, name: "A" },
      },
      { kind: "function", label: "f", range: { start: at(1), end: at(2, 8) } },
    ],
  });
  const panel = connect(session);
  await vi.runAllTimersAsync();
  const message = messages.at(-1);
  if (message?.type !== "structure" || message.structure?.status !== "ready")
    throw new Error("Missing nodes");
  const [tag, fn] = message.structure.nodes;
  const jump = { type: "selectDeclaration", requestId: 2, schemaVersion: 1, nodeId: fn!.nodeId };
  panel.receive({ ...jump, nodeId: tag!.nodeId });
  panel.receive({ ...jump, line: 0 });
  panel.receive({ ...jump, nodeId: "unknown" });
  expect(editor.selectLine).not.toHaveBeenCalled();
  panel.receive(jump);
  panel.receive(jump);
  expect(editor.selectLine).toHaveBeenCalledExactlyOnceWith(1);
  panel.receive({ ...jump, type: "selectNode", requestId: 3, nodeId: tag!.nodeId });
  expect(select).toHaveBeenCalledExactlyOnceWith(annotation);
  env.trusted = false;
  panel.receive({ ...jump, requestId: 4 });
  env.trusted = true;
  source.version++;
  panel.receive({ ...jump, requestId: 5 });
  expect(editor.selectLine).toHaveBeenCalledOnce();
});

it("only posts highlight changes during cursor motion and restores all nodes on reload", async () => {
  const { editor, session, analyze, messages } = setup();
  const panel = connect(session);
  await vi.runAllTimersAsync();
  expect(messages.at(-1)).toMatchObject({
    structure: { status: "ready", activeId: expect.any(String) },
  });
  const count = messages.length;
  panel.refresh();
  expect(messages).toHaveLength(count);
  editor.selection = { start: end, end, active: end };
  panel.refresh();
  expect(messages.at(-1)).toMatchObject({ type: "highlight", activeId: null });
  panel.receive({ type: "ready", schemaVersion: 1, requestId: 3 });
  expect(messages.at(-1)).toMatchObject({
    type: "structure",
    structure: { status: "ready", activeId: null },
  });
  expect(analyze).toHaveBeenCalledOnce();
});

it("jumps to the syntax error and drops the target after closing the panel", async () => {
  const { session, select, analyze, messages } = setup();
  analyze.mockResolvedValueOnce({ status: "syntaxError", reason: "brackets", position: end });
  const panel = connect(session);
  await vi.runAllTimersAsync();
  const message = messages.at(-1);
  expect(message).toMatchObject({ structure: { status: "syntaxError", reason: "brackets" } });
  if (message?.type !== "structure" || message.structure?.status !== "syntaxError")
    throw new Error("Missing diagnostic");
  const request = {
    type: "selectNode",
    schemaVersion: 1,
    requestId: 2,
    nodeId: message.structure.nodeId,
  };
  panel.receive(request);
  expect(select).toHaveBeenCalledExactlyOnceWith({ start: end, end });
  session.dispose();
  panel.receive({ ...request, requestId: 3 });
  expect(select).toHaveBeenCalledOnce();
});

it("checks trust before reading or launching, including during the edit delay", async () => {
  const { env, source, analyze, messages, session } = setup();
  env.trusted = false;
  session.refresh();
  await vi.runAllTimersAsync();
  expect(messages.at(-1)).toMatchObject({ structure: { status: "untrusted" } });
  env.trusted = true;
  session.refresh();
  env.trusted = false;
  await vi.runAllTimersAsync();
  expect(source.getText).not.toHaveBeenCalled();
  expect(analyze).not.toHaveBeenCalled();
  env.trusted = true;
  session.refresh();
  await vi.runAllTimersAsync();
  expect(analyze).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ source: "f()" }));
  expect(messages.at(-1)).toMatchObject({ structure: { status: "ready" } });
});

it("coalesces edits and ignores a late result even if the aborted process resolves", async () => {
  const { source, analyze, messages, session } = setup();
  let complete!: (result: AnalysisResult) => void;
  analyze.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  session.refresh();
  await vi.runAllTimersAsync();
  expect(analyze).toHaveBeenCalledOnce();
  source.version++;
  session.refresh();
  expect(analyze.mock.calls[0]![0].signal.aborted).toBe(true);
  source.version++;
  source.getText.mockReturnValue("f()\ng(");
  analyze.mockResolvedValueOnce({
    status: "syntaxError",
    reason: "colon",
    position: { line: 1, character: 1 },
  });
  session.refresh();
  await vi.runAllTimersAsync();
  expect(analyze).toHaveBeenCalledTimes(2);
  expect(analyze.mock.calls[1]![0].source).toBe("f()\ng(");
  expect(messages.at(-1)).toMatchObject({
    structure: { status: "syntaxError", reason: "colon", line: 1, character: 1 },
  });
  const count = messages.length;
  complete(ready);
  await vi.runAllTimersAsync();
  expect(messages).toHaveLength(count);
  source.version++;
  session.refresh();
  await vi.runAllTimersAsync();
  expect(messages.at(-1)).toMatchObject({ structure: { status: "ready" } });
});

it("cancels work when files change and the panel closes", async () => {
  const { editor, env, analyze, messages, session } = setup();
  analyze.mockImplementation(() => new Promise(() => {}));
  session.refresh();
  await vi.runAllTimersAsync();
  expect(analyze).toHaveBeenCalledOnce();
  env.editor = { ...editor, document: { version: 1, getText: () => "other()" } };
  session.refresh();
  expect(analyze.mock.calls[0]![0].signal.aborted).toBe(true);
  await vi.runAllTimersAsync();
  env.editor = undefined;
  session.refresh();
  expect(analyze.mock.calls[1]![0].signal.aborted).toBe(true);
  expect(messages.at(-1)).toMatchObject({ structure: null });
  env.editor = editor;
  session.refresh();
  session.dispose();
  await vi.runAllTimersAsync();
  expect(analyze).toHaveBeenCalledTimes(2);
});

it("reports analysis failures and does not send private exception text", async () => {
  const { analyze, messages, session } = setup();
  analyze.mockRejectedValueOnce(new Error("private"));
  session.refresh();
  await vi.runAllTimersAsync();
  expect(messages.at(-1)).toMatchObject({ structure: { status: "failed" } });
  expect(JSON.stringify(messages)).not.toContain("private");
});

it("rechecks the live document before publishing even if no edit event was delivered", async () => {
  const { source, analyze, messages, session } = setup();
  analyze
    .mockImplementationOnce(async () => {
      source.version++;
      return ready;
    })
    .mockResolvedValueOnce({ status: "timeout" });
  session.refresh();
  await vi.runAllTimersAsync();
  expect(messages.at(-1)).toMatchObject({ structure: { status: "timeout" } });
  expect(messages.some((m) => m.type === "structure" && m.structure?.status === "ready")).toBe(
    false,
  );
});
