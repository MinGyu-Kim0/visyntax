import { readFile, readdir, writeFile } from "node:fs/promises";
import { isBuiltin } from "node:module";
import { join } from "node:path";
import { build } from "esbuild";

/** @param {string} outDir */
export async function buildAnalyzer(outDir) {
  const { metafile } = await build({
    entryPoints: ["src/javascript/worker.ts"],
    outfile: join(outDir, "javascript.cjs"),
    platform: "node",
    target: "node20",
    bundle: true,
    minify: true,
    metafile: true,
    plugins: [
      {
        // debug의 선택적 터미널 색상 모듈을 설치 위치에서 찾지 않는다.
        name: "no-terminal-colors",
        setup(builder) {
          builder.onResolve({ filter: /^supports-color$/ }, ({ path }) => ({
            path,
            namespace: "off",
          }));
          builder.onLoad({ filter: /.*/, namespace: "off" }, () => ({
            contents: "module.exports = false",
          }));
        },
      },
    ],
  });

  for (const output of Object.values(metafile.outputs)) {
    for (const { path } of output.imports)
      if (!isBuiltin(path)) throw new Error("Unexpected worker dependency: " + path);
  }

  const packages = new Set();
  for (const input of Object.keys(metafile.inputs)) {
    const root = input.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//)?.[1];
    if (root) packages.add(root);
  }
  const notices = await Promise.all([...packages].sort().map(licenseNotice));
  await writeFile(join(outDir, "javascript-licenses.txt"), notices.join("\n\n"));
}

/** @param {string} root */
async function licenseNotice(root) {
  const { name, version } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  const files = await readdir(root);
  const license = files.find((file) => /^license(?:-mit)?(?:\.md|\.txt)?$/i.test(file));
  if (!license) throw new Error("Missing license for " + name);
  return name + " " + version + "\n" + (await readFile(join(root, license), "utf8"));
}
