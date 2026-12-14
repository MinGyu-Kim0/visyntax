import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";

test("VSIX contains the same Python tools as the development build", async () => {
  const python = process.platform === "win32" ? "python" : "python3";
  for (const tool of ["analyze.py", "record.py"]) {
    const entry = "dist/" + tool;
    const source = await readFile("src/python/" + tool);
    const packed = execFileSync(python, [
      "-I",
      "-S",
      "-c",
      "import sys, zipfile; sys.stdout.buffer.write(zipfile.ZipFile('visyntax.vsix').read(sys.argv[1]))",
      "extension/" + entry,
    ]);
    expect(packed.equals(source), entry).toBe(true);
    expect((await readFile(entry)).equals(source), entry).toBe(true);
  }
});
