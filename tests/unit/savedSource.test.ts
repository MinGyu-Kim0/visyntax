import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { executableId, savedSourceId } from "../../src/host/savedSource";

let root: string;
let file: string;
const source = "print('😀한글')\r\n";
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "visyntax 저장본 "));
  file = join(root, "예제.py");
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

it("compares regular executable identities without running them", async () => {
  expect(await executableId(file)).toBeUndefined();
  expect(await executableId(root)).toBeUndefined();
  await writeFile(file, "fixture", { mode: 0o755 });
  const id = await executableId(file);
  expect(id).toBeDefined();
  expect(await executableId(file)).toBe(id);
  await writeFile(file + ".new", "fixture", { mode: 0o755 });
  await rename(file + ".new", file);
  expect(await executableId(file)).not.toBe(id);
});

it("compares exact UTF-8 bytes including line endings and accepts an optional BOM", async () => {
  await writeFile(file, source);
  const id = await savedSourceId(file, source);
  expect(id).toMatch(/^[0-9a-f]{64}$/);
  expect(await savedSourceId(file, source)).toBe(id);
  expect(await savedSourceId(file, source.replace("\r", ""))).toBeUndefined();
  await writeFile(file, "\ufeff" + source);
  expect(await savedSourceId(file, source)).toMatch(/^[0-9a-f]{64}$/);
  await writeFile(file, Buffer.from([0xff]));
  expect(await savedSourceId(file, "\ufffd")).toBeUndefined();
  await writeFile(file, "\ufffd");
  expect(await savedSourceId(file, "\ud800")).toBeUndefined();
});

it("distinguishes replacing a file even when the new program is identical", async () => {
  await writeFile(file, source);
  const id = await savedSourceId(file, source);
  await writeFile(file + ".new", source);
  await rename(file + ".new", file);
  expect(await savedSourceId(file, source)).not.toBe(id);
});

it("fails closed for missing files, directories, larger input and oversized snapshots", async () => {
  expect(await savedSourceId(file, "")).toBeUndefined();
  expect(await savedSourceId(root, "")).toBeUndefined();
  const limit = "a".repeat(1024 * 1024);
  await writeFile(file, limit);
  expect(await savedSourceId(file, limit)).toBeDefined();
  await writeFile(file, limit + "b");
  expect(await savedSourceId(file, limit)).toBeUndefined();
  expect(await savedSourceId(file, limit + "b")).toBeUndefined();
});
