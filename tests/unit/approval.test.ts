import { dirname, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { approveRun, confirmationText, type RunTarget } from "../../src/host/approval";
import type { LanguageId } from "../../src/shared/languages";

const fileName = resolve("examples", "두 번.py");
const executable = resolve("bin", "python3");
const source = "print(14)";

function setup(languageId: LanguageId = "python") {
  const document = { fileName, version: 3, isDirty: false, getText: vi.fn(() => source) };
  const target = { document, languageId, trusted: true, ready: true, executable };
  const current = vi.fn<() => RunTarget | undefined>(() => target);
  const saved = vi.fn(async () => "content-and-file-id" as string | undefined);
  const runtimeId = vi.fn(async (_executable: string) => "runtime-id" as string | undefined);
  const confirm = vi.fn(async () => true);
  const start = vi.fn();
  const abort = new AbortController();
  const run = () => approveRun({ current, saved, runtimeId, confirm }, abort.signal, start);
  return { target, document, current, saved, runtimeId, confirm, start, abort, run };
}

it("checks the saved program both sides of a single explicit approval", async () => {
  const { document, start, saved, confirm, run } = setup();
  expect(start).not.toHaveBeenCalled();
  expect(await run()).toBe("started");
  expect(confirm).toHaveBeenCalledExactlyOnceWith({
    fileName, executable, languageId: "python", cwd: dirname(fileName),
  });
  expect(saved).toHaveBeenCalledTimes(2);
  expect(saved).toHaveBeenCalledWith(fileName, source);
  expect(saved.mock.invocationCallOrder[0]).toBeLessThan(confirm.mock.invocationCallOrder[0]!);
  expect(saved.mock.invocationCallOrder[1]).toBeGreaterThan(confirm.mock.invocationCallOrder[0]!);
  expect(start).toHaveBeenCalledExactlyOnceWith({
    document,
    version: 3,
    source,
    fileName,
    languageId: "python",
    executable,
    cwd: dirname(fileName),
    sourceId: "content-and-file-id",
  });
});

it.each(["missing", "untrusted", "dirty", "notReady", "noInterpreter", "aborted"])(
  "rejects %s before reading source, disk or asking the user",
  async (condition) => {
    const { current, target, document, abort, saved, runtimeId, confirm, start, run } = setup();
    if (condition === "missing") current.mockReturnValue(undefined);
    if (condition === "untrusted") target.trusted = false;
    if (condition === "dirty") document.isDirty = true;
    if (condition === "notReady") target.ready = false;
    if (condition === "noInterpreter") target.executable = "";
    if (condition === "aborted") abort.abort();
    expect(await run()).toBe(condition === "aborted" ? "cancelled" : condition);
    for (const step of [document.getText, saved, runtimeId, confirm, start])
      expect(step).not.toHaveBeenCalled();
  },
);

it("never asks on a disk mismatch or starts on a dismissed warning", async () => {
  const { saved, confirm, start, run } = setup();
  saved.mockResolvedValueOnce(undefined);
  expect(await run()).toBe("changed");
  expect(confirm).not.toHaveBeenCalled();
  confirm.mockResolvedValueOnce(false);
  expect(await run()).toBe("cancelled");
  expect(start).not.toHaveBeenCalled();
});

it("does not reuse approval for a replacement executable at the same path", async () => {
  const { runtimeId, confirm, start, target, run } = setup("typescript");
  runtimeId.mockResolvedValueOnce(undefined);
  expect(await run()).toBe("changed");
  expect(confirm).not.toHaveBeenCalled();
  confirm.mockImplementationOnce(async () => {
    runtimeId.mockResolvedValue("replacement");
    return true;
  });
  expect(await run()).toBe("changed");
  expect(runtimeId).toHaveBeenCalledWith(target.executable);
  expect(start).not.toHaveBeenCalled();
  expect(await run()).toBe("started");
  expect(start).toHaveBeenCalledOnce();
});

it.each([
  "disk",
  "identity",
  "version",
  "path",
  "dirty",
  "trusted",
  "ready",
  "interpreter",
  "language",
  "closed",
  "lastRead",
])("discards confirmation when %s changes across an await", async (field) => {
  const { target, document, current, saved, confirm, start, abort, run } = setup();
  confirm.mockImplementationOnce(async () => {
    if (field === "disk") saved.mockResolvedValueOnce("different-id");
    if (field === "identity") current.mockReturnValue({ ...target, document: { ...document } });
    if (field === "version") document.version++;
    if (field === "path") document.fileName += ".new";
    if (field === "dirty") document.isDirty = true;
    if (field === "trusted") target.trusted = false;
    if (field === "ready") target.ready = false;
    if (field === "interpreter") target.executable += ".new";
    if (field === "language") target.languageId = "javascript";
    if (field === "closed") abort.abort();
    if (field === "lastRead")
      saved.mockImplementationOnce(async () => {
        document.version++;
        return "content-and-file-id";
      });
    return true;
  });
  expect(await run()).toBe(field === "closed" ? "cancelled" : "changed");
  expect(start).not.toHaveBeenCalled();
});

it("drops a stale target while collecting the first snapshot", async () => {
  const { current, confirm, saved, start, run } = setup();
  saved.mockImplementationOnce(async () => {
    current.mockReturnValue(undefined);
    return "first";
  });
  expect(await run()).toBe("changed");
  expect(confirm).not.toHaveBeenCalled();
  expect(start).not.toHaveBeenCalled();
});

it("keeps the confirmation fields distinct for multiline or directional path text", () => {
  const details = {
    languageId: "python" as const,
    fileName: fileName + "\nCPython  other\u202e.txt",
    executable: executable + "\u2029next",
    cwd: dirname(fileName) + "\tname\u2066",
  };
  const text = confirmationText(details);
  expect(text.split("\n")).toHaveLength(5);
  expect(text).toContain(fileName + "\\u000aCPython  other\\u202e.txt");
  expect(text).toContain(executable + "\\u2029next");
  expect(text).toContain(dirname(fileName) + "\\u0009name\\u2066");
  expect(text).toContain("네트워크");
});

it.each(["javascript", "typescript"] as const)("confirms a single %s run with its Node.js executable", async (languageId) => {
  const { document, target, start, confirm, run } = setup(languageId);
  target.executable = resolve("bin", "node");
  document.fileName = resolve("examples", "test.js");
  expect(await run()).toBe("started");
  const details = {
    languageId, executable: target.executable, fileName: document.fileName, cwd: dirname(document.fileName),
  };
  expect(confirm).toHaveBeenCalledExactlyOnceWith(details);
  expect(start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(details));
  expect(confirmationText(details)).toContain("Node.js  " + target.executable);
  expect(confirmationText(details)).not.toContain("CPython");
});
