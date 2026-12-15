import { expect, test } from "@playwright/test";
import { current, idle, loadPanel, outline, requests, send } from "./webview";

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
    test(language + " at 320px supports structure navigation only in " + theme, async ({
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
      await expect(page.getByText(language + " · 구조만 지원")).toBeVisible();
      await expect(page.getByRole("tab", { name: "실행 기록" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "실행 및 기록" })).toHaveCount(0);
      await expect(page.getByRole("region", { name: "코드 구조" })).toBeVisible();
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
