import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";

test("VSIX matches the Host, Webview, analyzers, recorder and notices byte for byte", async () => {
  const python = process.platform === "win32" ? "python" : "python3";
  for (const file of [
    "analyze.py",
    "record.py",
    "javascript.cjs",
    "javascript-licenses.txt",
    "extension.cjs",
    "webview/webview.js",
    "webview/webview.css",
  ]) {
    const entry = "dist/" + file;
    const built = await readFile(entry);
    expect(built.length, entry).toBeGreaterThan(0);
    if (file === "javascript-licenses.txt") {
      const notices = built.toString();
      for (const name of ["@babel/parser", "@babel/traverse", "@babel/types", "valibot"])
        expect(notices).toContain(name);
      expect(notices).toContain("Permission is hereby granted");
    }
    if (file.endsWith(".py")) {
      const source = await readFile("src/python/" + file);
      expect(built.equals(source), entry).toBe(true);
    }
    const packed = execFileSync(python, [
      "-I",
      "-S",
      "-c",
      "import sys, zipfile; sys.stdout.buffer.write(zipfile.ZipFile('visyntax.vsix').read(sys.argv[1]))",
      "extension/" + entry,
    ]);
    expect(packed.equals(built), entry).toBe(true);
  }
});
