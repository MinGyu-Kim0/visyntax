import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createStructureSession, type SourceEditor } from "../../src/host/structureSession";
import type { AnalysisResult, Analyzer } from "../../src/host/python";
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
    document: source,
    selection: { start, end: start, active: start },
    select,
  };
  const env: { editor?: SourceEditor | undefined; trusted: boolean } = { editor, trusted: true };
  const analyze = vi.fn<Analyzer>().mockResolvedValue(ready);
  const messages: StructureMessage[] = [];
  const session = createStructureSession({
    current: () => env.editor,
    isTrusted: () => env.trusted,
    analyze,
    send: (message) => messages.push(message),
  });
  return { editor, env, source, select, analyze, messages, session };
}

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
  analyze.mockResolvedValueOnce({ status: "syntaxError", position: { line: 1, character: 1 } });
  session.refresh();
  await vi.runAllTimersAsync();
  expect(analyze).toHaveBeenCalledTimes(2);
  expect(analyze.mock.calls[1]![0].source).toBe("f()\ng(");
  expect(messages.at(-1)).toMatchObject({
    structure: { status: "syntaxError", line: 1, character: 1 },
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
