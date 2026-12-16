import type { Page } from "@playwright/test";
import { webviewHtml } from "../../src/host/html";

export const origin = "https://visyntax.test";
export const current = {
  schemaVersion: 1,
  type: "location",
  requestId: 1,
  location: {
    languageId: "python",
    nodeId: "line-1",
    fileName: "example.py",
    line: 5,
    character: 13,
    preview: "    second = double(n + 1)",
  },
};

export const outline = {
  type: "structure",
  schemaVersion: 1,
  requestId: 2,
  structure: {
    status: "ready",
    nodes: [
      { nodeId: "d", kind: "function", label: "double", line: 0, depth: 0 },
      { nodeId: "t", kind: "function", label: "total", line: 3, depth: 0 },
      { nodeId: "first", kind: "call", label: "double(n)", line: 4, depth: 1 },
      { nodeId: "second", kind: "call", label: "double(n + 1)", line: 5, depth: 1 },
    ],
    activeId: "second",
    definitionIds: ["d"],
  },
};

export function send(page: Page, message: unknown) {
  return page.evaluate((data) => window.postMessage(data, "*"), message);
}

export function requests(page: Page) {
  return page.evaluate(() => Reflect.get(window, "requests"));
}

export async function loadPanel({ page }: { page: Page }) {
  await page.addInitScript(() => {
    const requests: unknown[] = [];
    let state: unknown;
    Object.assign(window, {
      requests,
      acquireVsCodeApi: () => ({
        postMessage: (message: unknown) => requests.push(message),
        getState: () => state,
        setState: (next: unknown) => {
          state = next;
        },
      }),
    });
  });
  const html = webviewHtml({
    cspSource: origin,
    script: origin + "/webview.js",
    style: origin + "/webview.css",
  });
  await page.route("**/*", (route) => {
    const url = route.request().url();
    if (url === origin + "/") return route.fulfill({ contentType: "text/html", body: html });
    if (url === origin + "/webview.js") return route.fulfill({ path: "dist/webview/webview.js" });
    if (url === origin + "/webview.css") return route.fulfill({ path: "dist/webview/webview.css" });
    return route.abort();
  });
  await page.goto(origin);
}

export const idle = {
  schemaVersion: 1,
  type: "recording",
  requestId: 1,
  record: null,
  active: null,
  notice: null,
  blocked: null,
};
export const moduleEntry = {
  kind: "call",
  frame: "module",
  name: "<module>",
  seq: 1,
  line: null,
  callId: 1,
  parentCallId: null,
};
export const done = {
  runId: 2,
  languageId: "python",
  fileName: "example.py",
  stale: false,
  outcome: { status: "complete" },
  events: [
    moduleEntry,
    { kind: "line", seq: 2, line: 8, callId: 1 },
    { kind: "return", seq: 3, line: 8, callId: 1 },
  ],
  stdout: "14\n",
  stderr: "",
};

export const observed = [
  moduleEntry,
  { kind: "line", callId: 1, seq: 2, line: 8 },
  { ...moduleEntry, frame: "function", name: "total", callId: 2, seq: 3, parentCallId: 1, line: 3 },
  { kind: "line", callId: 2, seq: 4, line: 4 },
  {
    ...moduleEntry,
    frame: "function",
    name: "double",
    callId: 3,
    seq: 5,
    parentCallId: 2,
    line: 0,
  },
  { kind: "return", callId: 3, seq: 6, line: 1 },
  { kind: "line", callId: 2, seq: 7, line: 5 },
  {
    ...moduleEntry,
    frame: "function",
    name: "double",
    callId: 4,
    seq: 8,
    parentCallId: 2,
    line: 0,
  },
  { kind: "return", callId: 4, seq: 9, line: 1 },
  { kind: "line", callId: 2, seq: 10, line: 6 },
  { kind: "return", callId: 2, seq: 11, line: 6 },
  { kind: "return", callId: 1, seq: 12, line: 8 },
];
