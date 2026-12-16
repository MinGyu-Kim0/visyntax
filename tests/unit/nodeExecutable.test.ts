import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { nodeExecutable } from "../../src/host/nodeExecutable";

let root: string;
let binary: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "visyntax 경로 "));
  binary = join(root, process.platform === "win32" ? "node.exe" : "node");
  await writeFile(binary, "#!/bin/sh\ntouch '" + join(root, "started") + "'\n", { mode: 0o755 });
});
afterEach(() => rm(root, { recursive: true, force: true }));

it("uses only absolute search directories and never starts Node.js while locating it", async () => {
  const bin = join(root, "node_modules", ".bin");
  await mkdir(bin, { recursive: true });
  await writeFile(join(bin, process.platform === "win32" ? "node.exe" : "node"), "", { mode: 0o755 });
  const path = ["", ".", "local", bin, join(root, "missing"), root].join(delimiter);
  expect(await nodeExecutable("", path)).toBe(binary);
  expect(await nodeExecutable("", ["", ".", "local", bin].join(delimiter))).toBeUndefined();
  expect(existsSync(join(root, "started"))).toBe(false);
});

it("respects an explicit absolute executable and never falls back for an invalid setting", async () => {
  expect(await nodeExecutable(binary, "")).toBe(binary);
  for (const configured of ["node", "./node", root, join(root, "missing"), 42])
    expect(await nodeExecutable(configured, root)).toBeUndefined();
  expect(existsSync(join(root, "started"))).toBe(false);
});
