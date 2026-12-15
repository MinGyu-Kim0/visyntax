import { expect, test, type Page } from "@playwright/test";
import { webviewHtml } from "../../src/host/html";

const origin = "https://visyntax.test";
const current = {
  schemaVersion: 1,
  type: "location",
  requestId: 1,
  location: {
    nodeId: "line-1",
    fileName: "example.py",
    line: 5,
    character: 13,
    preview: "    second = double(n + 1)",
  },
};

const outline = {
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

function send(page: Page, message: unknown) {
  return page.evaluate((data) => window.postMessage(data, "*"), message);
}

function requests(page: Page) {
  return page.evaluate(() => Reflect.get(window, "requests"));
}

test.beforeEach(async ({ page }) => {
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
});

test("connects once, shows the current Python line and sends just its ID on Enter", async ({
  page,
}) => {
  expect(await requests(page)).toEqual([{ type: "ready", schemaVersion: 1, requestId: 1 }]);
  await send(page, current);
  await expect(page.getByText("example.py")).toBeVisible();
  await expect(page.getByText("6행 · 14열")).toBeVisible();
  await expect(page.getByText("second = double(n + 1)")).toBeVisible();
  const select = page.getByRole("button", { name: "편집기에서 6행 선택" });
  await select.focus();
  await page.keyboard.press("Enter");
  expect(await requests(page)).toEqual([
    { type: "ready", schemaVersion: 1, requestId: 1 },
    { type: "selectNode", schemaVersion: 1, requestId: 2, nodeId: "line-1" },
  ]);
});

test("selects a call and its definition separately from the keyboard", async ({ page }) => {
  await send(page, current);
  await send(page, outline);
  const second = page.getByRole("button", { name: "호출 double(n + 1) · 6행" });
  await expect(second).toHaveAttribute("aria-current", "location");
  await page.getByRole("button", { name: "편집기에서 6행 선택" }).focus();
  await page.keyboard.press("Tab");
  await expect(second).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(page.getByRole("button", { name: "호출 double(n) · 5행" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: /정의로 이동.*double.*1행/ })).toBeFocused();
  await page.keyboard.press("Enter");
  expect((await requests(page)).slice(1)).toEqual([
    { type: "selectNode", requestId: 2, schemaVersion: 1, nodeId: "second" },
    { type: "selectDefinition", requestId: 3, schemaVersion: 1, nodeId: "d" },
  ]);
});

test("updates the current node without stealing focus or replaying stale highlights", async ({
  page,
}) => {
  await send(page, current);
  await send(page, outline);
  const line = page.getByRole("button", { name: "편집기에서 6행 선택" });
  await line.focus();
  const first = page.getByRole("button", { name: "호출 double(n) · 5행" });
  const highlight = {
    schemaVersion: 1,
    type: "highlight",
    requestId: 4,
    activeId: "first",
    definitionIds: ["d"],
  };
  await send(page, highlight);
  await expect(first).toHaveAttribute("aria-current", "location");
  await send(page, { ...highlight, requestId: 3, activeId: "second" });
  await send(page, { ...highlight, requestId: 5, activeId: "other" });
  await send(page, { ...outline, requestId: 2 });
  await send(page, { ...current, requestId: 2, location: { ...current.location, line: 4 } });
  await expect(page.getByText("5행 · 14열")).toBeVisible();
  await expect(first).toHaveAttribute("aria-current", "location");
  await expect(page.getByRole("button", { name: "편집기에서 5행 선택" })).toBeFocused();
  expect(await requests(page)).toHaveLength(1);
});

test("identifies identical calls on one line by their columns", async ({ page }) => {
  await send(page, current);
  const call = { kind: "call", label: "double(3)", line: 0, depth: 1 };
  await send(page, {
    ...outline,
    structure: {
      status: "ready",
      nodes: [
        { ...call, nodeId: "a", character: 13 },
        { ...call, nodeId: "b", character: 24 },
      ],
      activeId: "b",
      definitionIds: [],
    },
  });
  await expect(page.getByRole("button", { name: "호출 double(3) · 1행 14열" })).toBeVisible();
  const second = page.getByRole("button", { name: "호출 double(3) · 1행 25열" });
  await expect(second).toHaveAttribute("aria-current", "location");
  await second.click();
  expect((await requests(page)).at(-1)).toMatchObject({ nodeId: "b" });
});

test("shows every definition candidate and treats source labels as text", async ({ page }) => {
  await send(page, current);
  await send(page, {
    ...outline,
    structure: {
      ...outline.structure,
      nodes: [
        ...outline.structure.nodes,
        { nodeId: "another", kind: "function", label: "double", line: 10, depth: 0 },
        { nodeId: "raw", kind: "call", label: "<img src=x>", line: 12, depth: 1 },
      ],
      definitionIds: ["d", "another"],
    },
  });
  await expect(page.getByText("정의 후보 2개")).toBeVisible();
  await expect(page.getByRole("button", { name: /정의로 이동/ })).toHaveCount(2);
  await expect(page.getByText("<img src=x>")).toBeVisible();
  await expect(page.locator("main img")).toHaveCount(0);
  await page.getByRole("button", { name: /정의로 이동.*11행/ }).click();
  expect((await requests(page)).at(-1).nodeId).toBe("another");
});

test("replaces stale nodes with a syntax error and recovers after an edit", async ({ page }) => {
  await send(page, current);
  await send(page, outline);
  const entry = page.getByRole("button", { name: /호출 double.*6행/ });
  await expect(entry).toBeVisible();
  const error = {
    ...outline,
    requestId: 3,
    structure: {
      status: "syntaxError",
      reason: "brackets",
      line: 1,
      character: 6,
      nodeId: "error-3",
    },
  };
  await send(page, error);
  await expect(page.getByText("문법 오류 · 2행 7열")).toBeVisible();
  await expect(page.getByText(/괄호의 짝/)).toBeVisible();
  await expect(entry).toHaveCount(0);
  await page.getByRole("button", { name: "오류 위치로 이동" }).click();
  expect((await requests(page)).at(-1)).toEqual({
    type: "selectNode",
    schemaVersion: 1,
    requestId: 2,
    nodeId: "error-3",
  });
  await send(page, { ...outline, requestId: 4 });
  await send(page, error);
  await expect(entry).toBeVisible();
  await expect(page.getByRole("button", { name: "오류 위치로 이동" })).toHaveCount(0);
});

test("explains why analysis is unavailable and keeps current-line navigation", async ({ page }) => {
  await send(page, current);
  await send(page, outline);
  let requestId = 2;
  for (const [status, reason] of [
    ["untrusted", "제한 모드"],
    ["loading", "구조를 분석하고 있습니다"],
    ["noInterpreter", "visyntax.pythonPath"],
    ["failed", "분석하지 못했습니다"],
    ["timeout", "3초"],
    ["tooLarge", "분석 한도"],
  ] as const) {
    await send(page, { ...outline, requestId: ++requestId, structure: { status } });
    await expect(page.getByText(reason, { exact: false })).toBeVisible();
    await expect(page.getByRole("button", { name: /정의로 이동/ })).toHaveCount(0);
  }
  await page.getByRole("button", { name: "편집기에서 6행 선택" }).click();
  expect((await requests(page)).at(-1).nodeId).toBe("line-1");
});

test("drops invalid or old locations and clears the line for unsupported editors", async ({
  page,
}) => {
  await send(page, { ...current, requestId: 2 });
  await expect(page.getByText("example.py")).toBeVisible();
  await send(page, { ...current, requestId: 3, location: null, schemaVersion: 2 });
  await send(page, { ...current, requestId: 1, location: null });
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
  await expect(page.getByText("example.py")).toBeVisible();
  await send(page, { ...current, requestId: 3, location: null });
  await expect(page.getByText("Python 파일을 열어 주세요")).toBeVisible();
  await expect(page.getByRole("button", { name: /선택/ })).toHaveCount(0);
});

test("keeps the selected tab during updates and supports arrow keys and Tab", async ({ page }) => {
  await send(page, current);
  const structure = page.getByRole("tab", { name: "구조", selected: true });
  await expect(structure).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(structure).toBeFocused();
  await page.keyboard.press("ArrowRight");
  const trace = page.getByRole("tab", { name: "실행 기록", selected: true });
  await expect(trace).toBeFocused();
  await expect(page.getByText("실행 기록 없음")).toBeVisible();
  await send(page, { ...current, requestId: 2, location: { ...current.location, line: 9 } });
  await expect(trace).toBeFocused();
  await page.keyboard.press("Home");
  await expect(structure).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "편집기에서 10행 선택" })).toBeFocused();
  expect(await requests(page)).toHaveLength(1);
});

test("renders code and filenames as text, including blank lines", async ({ page }) => {
  const html = '<img src="https://invalid.test/pixel" onerror="alert(1)">';
  await send(page, {
    ...current,
    location: { ...current.location, fileName: "<u>a</u>.py", preview: html },
  });
  await expect(page.getByText("<u>a</u>.py")).toBeVisible();
  await expect(page.getByText(html)).toBeVisible();
  await expect(page.locator("main img, main u")).toHaveCount(0);
  await send(page, { ...current, requestId: 2, location: { ...current.location, preview: "  " } });
  await expect(page.getByText("빈 줄")).toBeVisible();
});

for (const theme of ["light", "dark", "high-contrast"]) {
  test(`fits 320px with keyboard focus, ${theme} and reduced motion`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 320, height: 720 });
    await page.emulateMedia({
      colorScheme: theme === "light" ? "light" : "dark",
      forcedColors: theme === "high-contrast" ? "active" : "none",
      reducedMotion: "reduce",
    });
    await page
      .locator("body")
      .evaluate((body, theme) => body.setAttribute("class", "vscode-" + theme), theme);
    await send(page, {
      ...current,
      location: {
        ...current.location,
        fileName: "example".repeat(10) + ".py",
        preview: "x".repeat(240),
      },
    });
    const select = page.getByRole("button", { name: /편집기에서/ });
    await expect(select).toBeVisible();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expect(select).toBeFocused();
    await expect(select).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      320,
    );
    expect(
      await select.evaluate((el) => parseFloat(getComputedStyle(el).outlineWidth)),
    ).toBeGreaterThan(0);

    const name = "사용자_정의_함수".repeat(9);
    await send(page, { ...current, requestId: 2 });
    await send(page, {
      ...outline,
      structure: {
        ...outline.structure,
        nodes: [
          { nodeId: "d", kind: "function", label: name, line: 0, depth: 0 },
          ...[0, 1, 2, 3].map((depth) => ({
            nodeId: "parent-" + depth,
            kind: "call",
            label: "wrap(…)",
            line: depth + 1,
            depth,
          })),
          { nodeId: "second", kind: "call", label: name + '("한😀")', line: 5, depth: 4 },
        ],
      },
    });
    const nested = page.getByRole("button", { name: /호출 사용자/ });
    await expect(nested).toHaveAttribute("aria-current", "location");
    await page.keyboard.press("Tab");
    await expect(nested).toBeFocused();
    await page.keyboard.press("Home");
    await expect(page.getByRole("button", { name: /함수 사용자/ })).toBeFocused();
    await page.keyboard.press("End");
    await expect(nested).toBeFocused();
    await page.keyboard.press("Tab");
    const jump = page.getByRole("button", { name: /정의로 이동/ });
    await expect(jump).toBeFocused();
    await expect(jump).toBeInViewport();
    await page.screenshot({ path: testInfo.outputPath(theme + ".png"), fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      320,
    );
    await expect(nested).toHaveAccessibleDescription("중첩 깊이 4");
    await expect(nested.getByText("깊이 4")).toBeVisible();
    await page.keyboard.press("Enter");
    expect((await requests(page)).at(-1)).toMatchObject({ type: "selectDefinition", nodeId: "d" });
    expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
  });
}

test("loads only the stylesheet and script and enforces the nonce in Chromium", async ({
  page,
}) => {
  await send(page, current);
  await expect(page.getByText("example.py")).toBeVisible();
  const loaded = await page.evaluate(() =>
    performance.getEntriesByType("resource").map((r) => r.name),
  );
  expect(loaded.sort()).toEqual([origin + "/webview.css", origin + "/webview.js"]);
  const directive = await page.evaluate(
    () =>
      new Promise<string>((resolve) => {
        document.addEventListener(
          "securitypolicyviolation",
          (event) => resolve(event.effectiveDirective),
          { once: true },
        );
        const script = document.createElement("script");
        script.text = 'document.title = "unexpected"';
        document.head.appendChild(script);
      }),
  );
  expect(directive).toBe("script-src-elem");
  await expect(page).toHaveTitle("Visyntax");
  expect(await page.pageErrors()).toHaveLength(0);
});

const idle = {
  schemaVersion: 1,
  type: "recording",
  requestId: 1,
  record: null,
  active: null,
  notice: null,
  blocked: null,
};
const running = { runId: 2, phase: "recording", stale: false, fileName: "example.py" };

test("recording controls send only a revision on explicit start and a run ID on stop", async ({
  page,
}) => {
  await send(page, current);
  await send(page, outline);
  await send(page, idle);
  const run = page.getByRole("button", { name: "실행 및 기록" });
  await expect(run).toBeEnabled();
  await page.keyboard.press("Tab");
  await expect(run).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("tab", { name: "실행 기록", selected: true })).toBeVisible();
  await send(page, { ...idle, requestId: 2, active: { ...running, phase: "confirming" } });
  await expect(page.getByRole("button", { name: "확인 중" })).toBeDisabled();
  await send(page, { ...idle, requestId: 3, active: running });
  await send(page, { ...idle, requestId: 2 });
  await send(page, { ...idle, requestId: 4, schemaVersion: 7 });
  const stop = page.getByRole("button", { name: "실행 중단" });
  await expect(stop).toBeEnabled();
  await stop.focus();
  await page.keyboard.press("Space");
  await send(page, { ...idle, requestId: 4, active: { ...running, phase: "stopping" } });
  await expect(page.getByRole("button", { name: "중단 중" })).toBeDisabled();
  await send(page, { ...idle, requestId: 5 });
  await expect(run).toBeEnabled();
  expect(await requests(page)).toEqual([
    { type: "ready", requestId: 1, schemaVersion: 1 },
    { type: "startRecording", revision: 1, requestId: 2, schemaVersion: 1 },
    { type: "stopRecording", runId: 2, requestId: 3, schemaVersion: 1 },
  ]);
});

test("recording controls explain blocked execution, cancellation and retry without auto-run", async ({
  page,
}) => {
  await send(page, current);
  const run = page.getByRole("button", { name: "실행 및 기록" });
  let requestId = 0;
  for (const [blocked, reason] of [
    ["dirty", "먼저 저장"],
    ["notReady", "구조 탭"],
    ["untrusted", "제한 모드"],
    ["noInterpreter", "CPython"],
  ] as const) {
    await send(page, { ...idle, requestId: ++requestId, blocked });
    await expect(run).toBeDisabled();
    await expect(page.getByText(reason, { exact: false })).toBeVisible();
  }
  await send(page, { ...idle, requestId: ++requestId, notice: "cancelled" });
  await expect(page.getByText(/실행을 취소/)).toBeVisible();
  await send(page, { ...idle, requestId: ++requestId, notice: "changed" });
  await expect(page.getByText(/저장본/)).toBeVisible();
  await send(page, { ...idle, requestId: ++requestId, notice: "failed" });
  await expect(page.getByText(/다시 시도/)).toBeVisible();
  await expect(run).toBeEnabled();
  expect(await requests(page)).toHaveLength(1);
});

test("recording controls still stop the active process after the source editor closes", async ({
  page,
}) => {
  await send(page, current);
  await send(page, { ...idle, active: running });
  await send(page, { ...current, requestId: 2, location: null });
  await send(page, {
    ...idle,
    requestId: 2,
    blocked: "missing",
    active: { ...running, stale: true },
  });
  await expect(page.getByText("Python 파일을 열어 주세요")).toBeVisible();
  await page.getByRole("button", { name: "실행 중단" }).click();
  expect((await requests(page)).at(-1)).toMatchObject({ type: "stopRecording", runId: 2 });
});

const moduleEntry = {
  kind: "call",
  frame: "module",
  name: "<module>",
  seq: 1,
  line: null,
  callId: 1,
  parentCallId: null,
};
const done = {
  runId: 2,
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

test("recording history distinguishes callbacks after the module returns from file start", async ({
  page,
}) => {
  const events = [
    ...done.events,
    { ...moduleEntry, frame: "function", name: "goodbye", callId: 2, seq: 4, line: 2 },
    { kind: "line", seq: 5, line: 3, callId: 2 },
    { kind: "return", seq: 6, line: 3, callId: 2 },
  ];
  await send(page, current);
  await send(page, { ...idle, record: { ...done, events } });
  await page.getByRole("tab", { name: "실행 기록" }).click();
  const calls = page.getByRole("list", { name: "관측한 호출" }).getByRole("listitem");
  await expect(calls.nth(0)).toContainText("파일 시작");
  await expect(calls.nth(1)).toContainText(/#2.*goodbye.*파일 본문 종료 후 호출/);
});

test("recording result shows separate outputs as text and ignores incomplete success", async ({
  page,
}) => {
  await send(page, current);
  const stderr = "<img src=x onerror=alert(1)>경고";
  await send(page, { ...idle, record: { ...done, stderr } });
  await page.getByRole("tab", { name: "실행 기록" }).click();
  await expect(page.getByRole("heading", { name: "기록 완료" })).toBeVisible();
  await expect(page.getByText(/마지막 관측.*3단계.*9행/)).toBeVisible();
  await expect(page.getByRole("region", { name: "표준 출력" }).locator("pre")).toHaveText("14\n");
  await expect(page.getByRole("region", { name: "표준 오류" }).locator("pre")).toHaveText(stderr);
  await expect(page.locator("main img")).toHaveCount(0);
  await send(page, {
    ...idle,
    requestId: 2,
    record: { ...done, stdout: "bogus", events: [moduleEntry] },
  });
  await expect(page.getByText("bogus")).toHaveCount(0);
  await send(page, { ...idle, requestId: 3, record: { ...done, stale: true } });
  await send(page, { ...current, requestId: 2, location: null });
  await expect(page.getByText("오래된 기록", { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "표준 출력" })).toContainText("14");
  await expect(page.getByRole("button", { name: /이동|선택/ })).toHaveCount(0);
  expect(await requests(page)).toHaveLength(1);
});

test("recording result distinguishes the last observed step and the origin of failure", async ({
  page,
}) => {
  await send(page, current);
  await page.getByRole("tab", { name: "실행 기록" }).click();
  let requestId = 0;
  for (const [status, reason] of [
    ["timeout", "10초"],
    ["eventLimit", "10,000개"],
    ["outputLimit", "1 MiB"],
    ["stopped", "사용자가 중단"],
    ["invalidTrace", "잘못된 기록"],
    ["failed", "프로세스"],
    ["interrupted", "추적이 끊"],
    ["pendingFinalizers", "__del__"],
    ["noInterpreter", "CPython"],
    ["exception", "ZeroDivisionError · 2행"],
  ] as const) {
    const outcome =
      status === "exception" ? { status, name: "ZeroDivisionError", line: 1 } : { status };
    await send(page, { ...idle, requestId: ++requestId, record: { ...done, outcome } });
    await expect(page.getByRole("heading", { name: "부분 기록" })).toBeVisible();
    await expect(page.getByText(/여기까지 관측.*3단계.*9행/)).toBeVisible();
    await expect(page.getByRole("tabpanel")).toContainText(reason);
    await expect(page.getByRole("button", { name: "실행 및 기록" })).toBeEnabled();
  }
  await send(page, {
    ...idle,
    requestId: ++requestId,
    record: {
      ...done,
      stdout: "",
      events: [],
      outcome: { status: "failed" },
    },
  });
  await expect(page.getByText(/관측한 단계가 없습니다/)).toBeVisible();
  await expect(page.getByText("9행", { exact: false })).toHaveCount(0);
  expect(await requests(page)).toHaveLength(1);
});

const observed = [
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

for (const theme of ["light", "dark", "high-contrast"]) {
  test(
    "recording history distinguishes repeated calls at 320px in " + theme,
    async ({ page }, testInfo) => {
      await page.setViewportSize({ width: 320, height: 800 });
      await page.emulateMedia({
        colorScheme: theme === "light" ? "light" : "dark",
        forcedColors: theme === "high-contrast" ? "active" : "none",
        reducedMotion: "reduce",
      });
      await send(page, current);
      await send(page, { ...idle, record: { ...done, events: observed } });
      await page.getByRole("tab", { name: "실행 기록" }).click();
      const calls = page.getByRole("list", { name: "관측한 호출" }).getByRole("listitem");
      await expect(calls).toHaveCount(4);
      await expect(calls.nth(2)).toContainText(/#3.*double.*부모 #2 total · 직전 5행.*진입 1행/);
      await expect(calls.nth(3)).toContainText(/#4.*double.*부모 #2 total · 직전 6행.*진입 1행/);
      await page.screenshot({
        path: testInfo.outputPath("recording-" + theme + ".png"),
        fullPage: true,
      });
      const all = page.getByRole("checkbox", { name: "모든 단계" });
      await all.focus();
      await page.keyboard.press("Space");
      const steps = page.getByRole("list", { name: "관측한 단계" }).getByRole("listitem");
      await expect(steps).toHaveCount(12);
      await expect(steps.nth(5)).toContainText(/#3.*double.*종료/);
      await expect(steps.nth(6)).toContainText(/#2.*total.*6행/);
      await expect(steps.nth(9)).toContainText(/#2.*total.*7행/);
      await send(page, {
        ...idle,
        requestId: 2,
        record: {
          ...done,
          events: observed,
          stderr: "경고".repeat(150),
          fileName: "예제".repeat(45) + ".py",
          stale: true,
        },
      });
      await expect(page.getByText("오래된 기록", { exact: true })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        320,
      );
      expect(await requests(page)).toHaveLength(1);
    },
  );
}

test("recording history bounds long lists and keeps navigation local to the result", async ({
  page,
}) => {
  await send(page, current);
  const events = [
    moduleEntry,
    ...Array.from({ length: 9999 }, (_, i) => ({
      seq: i + 2,
      callId: 1,
      line: i % 2,
      kind: "line",
    })),
  ];
  await send(page, { ...idle, record: { ...done, events, outcome: { status: "eventLimit" } } });
  await page.getByRole("tab", { name: "실행 기록" }).click();
  await page.getByRole("checkbox", { name: "모든 단계" }).check({ timeout: 5000 });
  const steps = page.getByRole("list", { name: "관측한 단계" }).getByRole("listitem");
  await expect(steps).toHaveCount(50);
  await page.getByRole("button", { name: "다음 50개" }).click();
  await expect(steps.first()).toContainText("51단계");
  await page.getByRole("button", { name: "이전 50개" }).click();
  await expect(steps.first()).toContainText("1단계");
  expect(await requests(page)).toHaveLength(1);
});
