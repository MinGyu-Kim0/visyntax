import { expect, test } from "@playwright/test";
import { current, done, idle, loadPanel, observed, outline, requests, send } from "./webview";

test.beforeEach(loadPanel);

function scriptLocation(language: "JavaScript" | "TypeScript", requestId = 1) {
  return {
    ...current,
    requestId,
    location: {
      ...current.location,
      languageId: language.toLowerCase(),
      fileName: language === "JavaScript" ? "예제.js" : "예제.ts",
      preview: "  const result = double(n + 1);",
    },
  };
}

for (const language of ["JavaScript", "TypeScript"] as const) {
  for (const theme of ["light", "dark", "high-contrast"]) {
    test(language + " at 320px supports recording and structure navigation in " + theme, async ({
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
        .evaluate((body, name) => body.setAttribute("class", "vscode-" + name), theme);
      await send(page, scriptLocation(language));
      await send(page, idle);
      await send(page, outline);
      await expect(page.getByText(language + " · Node.js")).toBeVisible();
      await expect(page.getByRole("tab", { name: "실행 기록" })).toBeVisible();
      const run = page.getByRole("button", { name: "실행 및 기록" });
      await expect(run).toBeEnabled();
      await expect(page.getByRole("region", { name: "코드 구조" })).toBeVisible();
      await page.keyboard.press("Tab");
      await expect(run).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(page.getByRole("tab", { name: "구조" })).toBeFocused();
      await page.keyboard.press("ArrowRight");
      await expect(page.getByRole("tab", { name: "실행 기록" })).toBeFocused();
      await expect(page.getByText("실행 기록 없음")).toBeVisible();
      await page.keyboard.press("ArrowLeft");
      await page.keyboard.press("Tab");
      await expect(page.getByRole("button", { name: "편집기에서 6행 선택" })).toBeFocused();
      await page.keyboard.press("Tab");
      const selected = page.getByRole("button", { name: "호출 double(n + 1) · 6행" });
      await expect(selected).toBeFocused();
      await expect(selected).toHaveAttribute("aria-current", "location");
      expect(await selected.evaluate((e) => getComputedStyle(e).outlineStyle)).toBe("solid");
      await page.keyboard.press("ArrowUp");
      await expect(page.getByRole("button", { name: "호출 double(n) · 5행" })).toBeFocused();
      await page.keyboard.press("Enter");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      await page.keyboard.press("Tab");
      await expect(page.getByRole("button", { name: /정의로 이동.*double.*1행/ })).toBeFocused();
      await page.keyboard.press("Enter");
      expect((await requests(page)).slice(1)).toEqual([
        { type: "selectNode", requestId: 2, schemaVersion: 1, nodeId: "first" },
        { type: "selectNode", requestId: 3, schemaVersion: 1, nodeId: "second" },
        { type: "selectDefinition", requestId: 4, schemaVersion: 1, nodeId: "d" },
      ]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
      await page.screenshot({ path: testInfo.outputPath(theme + ".png"), fullPage: true });
    });
  }
}

test("offers script repair hints and keeps restricted workspaces on the current line", async ({ page }) => {
  await send(page, scriptLocation("TypeScript"));
  await send(page, { ...idle, blocked: "missing" });
  let requestId = 2;
  for (const [status, text] of [
    ["untrusted", "제한 모드"],
    ["tooLarge", "분석 한도"],
    ["timeout", "3초"],
    ["failed", "분석하지 못했습니다"],
  ] as const) {
    await send(page, { ...outline, requestId: ++requestId, structure: { status } });
    await expect(page.getByText(text)).toBeVisible();
    await expect(page.locator("main")).not.toContainText("Python");
    await expect(page.getByRole("button", { name: "편집기에서 6행 선택" })).toBeEnabled();
  }
  await send(page, {
    ...outline,
    requestId: ++requestId,
    structure: { status: "syntaxError", line: 1, character: 8, nodeId: "error", reason: "syntax" },
  });
  await expect(page.getByText("문법 오류 · 2행 9열")).toBeVisible();
  await page.getByRole("button", { name: "오류 위치로 이동" }).click();
  expect((await requests(page)).at(-1)).toMatchObject({ type: "selectNode", nodeId: "error" });
});

test("disconnects the previous Python frame even when script declarations match its name and line", async ({
  page,
}) => {
  const recorded = { ...idle, record: { ...done, events: observed } };
  await send(page, current);
  await send(page, outline);
  await send(page, recorded);
  const tab = page.getByRole("tab", { name: "실행 기록" });
  await tab.click();
  const slider = page.getByRole("slider", { name: "재생 단계" });
  await slider.fill("5");
  await page.getByRole("tab", { name: "구조" }).click();
  const fn = page.getByRole("button", { name: "함수 double · 1행" });
  await expect(fn).toHaveAccessibleDescription(/현재 호출 #3/);
  const previous = await requests(page);
  await send(page, scriptLocation("JavaScript", 2));
  await send(page, { ...outline, requestId: 3 });
  await send(page, { ...recorded, requestId: 2 });
  await expect(page.getByText("JavaScript · Node.js")).toBeVisible();
  await expect(fn).toBeVisible();
  await expect(fn).not.toContainText("현재");
  await expect(fn).not.toHaveAccessibleDescription(/현재 호출/);
  await expect(page.getByText(/정의 위치 확인 불가/)).toHaveCount(0);
  await expect(slider).toHaveCount(0);
  await tab.click();
  await expect(page.getByText("오래된 기록", { exact: true })).toBeVisible();
  await slider.fill("8");
  await expect(page.getByRole("region", { name: "호출과 복귀" })).toHaveCount(0);
  expect(await requests(page)).toEqual(previous);
  await send(page, { ...current, requestId: 3 });
  await send(page, { ...outline, requestId: 4 });
  await expect(page.getByRole("tab", { name: "구조", selected: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "실행 및 기록" })).toBeEnabled();
  await tab.click();
  await expect(slider).toHaveValue("0");
  await slider.fill("8");
  await expect(page.getByRole("list", { name: "호출 스택" })).toContainText(/#4.*double/);
  expect(await requests(page)).toEqual(previous);
});

test("can stop Python after switching to TypeScript and returns to the structure tab", async ({
  page,
}) => {
  await send(page, current);
  await send(page, {
    ...idle,
    active: { runId: 7, phase: "recording", stale: false, fileName: "example.py", languageId: "python" },
  });
  await page.getByRole("tab", { name: "실행 기록" }).click();
  await send(page, scriptLocation("TypeScript", 2));
  await send(page, outline);
  await expect(page.getByText("TypeScript · Node.js")).toBeVisible();
  await expect(page.getByText("example.py · 기록 중")).toBeVisible();
  await page.getByRole("button", { name: "실행 중단" }).click();
  expect((await requests(page)).slice(1)).toEqual([
    { type: "stopRecording", requestId: 2, schemaVersion: 1, runId: 7 },
  ]);
  await send(page, { ...idle, requestId: 2, blocked: "missing" });
  await expect(page.getByRole("button", { name: "실행 및 기록" })).toBeDisabled();
  await send(page, { ...current, requestId: 3 });
  await send(page, { ...idle, requestId: 3 });
  await expect(page.getByRole("tab", { name: "구조", selected: true })).toBeVisible();
});

test("never reconnects an old run when a new name appears before the stale notification", async ({ page }) => {
  const recorded = { ...idle, record: { ...done, events: observed } };
  await send(page, current);
  await send(page, outline);
  await send(page, recorded);
  await page.getByRole("tab", { name: "실행 기록" }).click();
  const slider = page.getByRole("slider", { name: "재생 단계" });
  await slider.fill("5");
  await send(page, { ...current, requestId: 2, location: { ...current.location, fileName: "other.py" } });
  await expect(page.getByText("오래된 기록", { exact: true })).toBeVisible();
  await send(page, { ...current, requestId: 3 });
  await send(page, { ...recorded, requestId: 2 });
  const before = await requests(page);
  await slider.fill("8");
  expect(await requests(page)).toEqual(before);
  await expect(page.getByRole("region", { name: "호출과 복귀" })).toHaveCount(0);
});

for (const language of ["JavaScript", "TypeScript"] as const) {
  test(language + " keeps navigation available without Node.js, then requests one explicit run", async ({ page }) => {
    await send(page, scriptLocation(language));
    await send(page, outline);
    const run = page.getByRole("button", { name: "실행 및 기록" });
    await send(page, { ...idle, blocked: "noInterpreter" });
    await expect(run).toBeDisabled();
    await expect(page.locator("main")).toContainText("visyntax.nodePath");
    await expect(page.locator("main")).not.toContainText("CPython");
    await page.getByRole("button", { name: "호출 double(n) · 5행" }).click();
    expect((await requests(page)).at(-1)).toMatchObject({ type: "selectNode", nodeId: "first" });
    await send(page, { ...idle, requestId: 2 });
    await expect(run).toBeEnabled();
    await run.focus();
    await expect(run).toBeFocused();
    await run.press("Enter");
    await expect(page.getByRole("tab", { name: "실행 기록", selected: true })).toBeVisible();
    expect((await requests(page)).slice(2)).toEqual([
      { type: "startRecording", requestId: 3, schemaVersion: 1, revision: 2 },
    ]);
  });
}
