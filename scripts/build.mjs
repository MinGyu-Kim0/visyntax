import { copyFile } from "node:fs/promises";
import { buildAnalyzer } from "./buildAnalyzer.mjs";
import { build as bundleHost } from "esbuild";
import { build as bundleWebview } from "vite";

await bundleHost({
  entryPoints: ["src/host/extension.ts"],
  outfile: "dist/extension.cjs",
  platform: "node",
  target: "node20",
  bundle: true,
  external: ["vscode"],
  logLevel: "info",
});

for (const tool of ["analyze.py", "record.py"]) {
  await copyFile("src/python/" + tool, "dist/" + tool);
}

await buildAnalyzer("dist");

await bundleWebview({
  publicDir: false,
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    outDir: "dist/webview",
    lib: {
      entry: "src/webview/main.tsx",
      name: "Visyntax",
      formats: ["iife"],
      fileName: () => "webview.js",
      cssFileName: "webview",
    },
  },
});
