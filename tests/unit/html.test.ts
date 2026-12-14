import { expect, it } from "vitest";
import { webviewHtml } from "../../src/host/html";

const assets = {
  cspSource: "https://assets.local",
  script: "https://assets.local/webview.js",
  style: "https://assets.local/webview.css",
};

it("allows just the bundled script with a fresh nonce and the Webview stylesheet", () => {
  const html = webviewHtml(assets);
  expect(html).toContain('http-equiv="Content-Security-Policy"');
  expect(html).toContain("default-src 'none'");
  expect(html).toContain("style-src https://assets.local");
  const nonce = html.match(/script-src 'nonce-([\w+/=-]+)'/)?.[1];
  expect(nonce?.length).toBeGreaterThanOrEqual(22);
  expect(html).toContain(`nonce="${nonce}"`);
  expect(webviewHtml(assets)).not.toContain(nonce!);
  expect(html.match(/<script\b/g)).toHaveLength(1);
  expect(html).toContain(`src="${assets.script}"`);
  expect(html).toContain(`href="${assets.style}"`);
  expect(html).not.toMatch(/unsafe-inline|unsafe-eval/);
});
