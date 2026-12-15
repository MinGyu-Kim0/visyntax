import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

// 실제 Host 번들을 임시 폴더에 복사하고 정상 UI가 만들지 않는 입력을 보낼 Webview만 교체한다.
export async function extensionWithProbe(profile: string) {
  const root = join(profile, "probe");
  const assets = join(root, "dist", "webview");
  await mkdir(assets, { recursive: true });
  for (const file of [
    "package.json",
    "dist/extension.cjs",
    "dist/analyze.py",
    "dist/record.py",
    "dist/webview/webview.css",
  ]) {
    await copyFile(file, join(root, file));
  }
  await writeFile(
    join(assets, "webview.js"),
    `
    const api = acquireVsCodeApi();
    const ready = { type: "ready", schemaVersion: 1, requestId: 1 };
    const button = document.createElement("button");
    window.addEventListener("message", ({ data }) => {
      if (data.type !== "location") return;
      const select = { ...ready, type: "selectNode", nodeId: data.location.nodeId };
      if (data.requestId === 1) {
        api.postMessage({ ...select, requestId: 2, schemaVersion: 2 });
        api.postMessage({ ...select, requestId: 3, nodeId: "unknown" });
        api.postMessage({ ...ready, requestId: 4 });
      } else {
        button.textContent = "정상 요청";
        button.onclick = () => api.postMessage({ ...select, requestId: 5 });
        document.body.append(button);
      }
    });
    api.postMessage(ready);
  `,
  );
  return root;
}
