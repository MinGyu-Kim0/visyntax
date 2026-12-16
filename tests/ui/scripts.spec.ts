import { expect, test } from "@playwright/test";
import { scriptExample } from "../examples";
import { observe } from "../observations";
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

test("shows callbacks observed after the script body without a guessed arrow", async ({ page }) => {
  const { run, nodes } = await observe(
    "function later() { console.log(7); }\nqueueMicrotask(later);",
    "javascript",
  );
  expect(run.outcome.status).toBe("deferredCallbacks");
  await send(page, scriptLocation("JavaScript"));
  await send(page, {
    ...outline,
    structure: { status: "ready", nodes, activeId: null, definitionIds: [] },
  });
  await send(page, { ...idle, record: run });
  await page.getByRole("tab", { name: "실행 기록" }).click();
  await expect(page.getByRole("heading", { name: "부분 기록" })).toBeVisible();
  await expect(page.getByText(/본문 종료 후 호출된 함수/)).toBeVisible();
  await expect(page.getByRole("button", { name: /#2 later 파일 본문 종료 후 호출/ })).toBeVisible();
  await expect(page.getByText(/여기까지 관측.*6단계.*1행/)).toBeVisible();
  await expect(page.getByRole("region", { name: "호출과 복귀" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "실행 및 기록" })).toBeEnabled();
});

test("distinguishes rejection before execution from a partial trace", async ({ page }) => {
  const script = scriptLocation("TypeScript");
  const { languageId, fileName } = script.location;
  await send(page, script);
  await send(page, outline);
  await page.getByRole("tab", { name: "실행 기록" }).click();
  let requestId = 1;
  for (const [status, reason] of [
    ["unsupportedTypeScript", "타입을 지우는"],
    ["unsupportedAsync", "동기식"],
    ["unsupportedRuntime", "visyntax.nodePath"],
  ] as const) {
    await send(page, {
      ...idle,
      requestId: ++requestId,
      record: {
        ...done, languageId, fileName, runId: requestId, events: [], stdout: "", outcome: { status },
      },
    });
    await expect(page.getByRole("heading", { name: "실행 전 중단" })).toBeVisible();
    await expect(page.getByRole("tabpanel")).toContainText(reason);
    await expect(page.getByRole("slider")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "실행 및 기록" })).toBeEnabled();
  }
  expect(await requests(page)).toHaveLength(1);
});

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

for (const language of ["JavaScript", "TypeScript"] as const) {
  const languageId = language === "JavaScript" ? "javascript" : "typescript";
  test(language + " connects the recorded arrows, stack and line without a new run at 320px", async ({
    page,
  }, info) => {
    const { nodes, run } = await observe(scriptExample(languageId), languageId);
    expect(run.outcome.status).toBe("complete");
    await page.setViewportSize({ width: 320, height: 825 });
    await page.emulateMedia({ forcedColors: "active", reducedMotion: "reduce" });
    await send(page, scriptLocation(language));
    await send(page, {
      ...outline,
      structure: { status: "ready", nodes, activeId: null, definitionIds: [] },
    });
    await send(page, { ...idle, record: run });
    await page.getByRole("tab", { name: "구조" }).press("ArrowRight");
    await expect(page.getByRole("region", { name: "표준 출력" }).locator("pre")).toHaveText("14");
    const diagram = page.getByRole("region", { name: "호출과 복귀" });
    const arrows = diagram.getByRole("toolbar").getByRole("button");
    const slider = page.getByRole("slider");
    const top = page.getByRole("list", { name: "호출 스택" }).getByRole("listitem").first();
    await expect(arrows).toHaveCount(6);
    for (const [index, id, line] of [[1, 3, 6], [3, 4, 7]] as const) {
      const enter = arrows.nth(index);
      const exit = arrows.nth(index + 1);
      await expect(enter).toHaveAccessibleName(new RegExp(line + "행에서 double #" + id + " 진입"));
      await enter.press("Enter");
      await expect(enter).toHaveAttribute("aria-current", "step");
      await expect(top).toContainText("#" + id);
      await expect(slider).toBeFocused();
      await slider.press("ArrowRight");
      await expect(page.locator(".step-summary")).toContainText("현재 2행");
      await slider.press("ArrowRight");
      await expect(exit).toHaveAttribute("aria-current", "step");
      await expect(top).toContainText(/#2.*total/);
      await expect(page.locator(".step-summary")).toContainText("현재 " + line + "행");
      const seq = Number(await slider.inputValue());
      expect((await requests(page)).at(-1)).toMatchObject({ type: "showStep", seq, runId: 1 });
    }
    await expect(slider).toHaveAttribute("aria-valuetext", /7행.*total #2.*깊이 2/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    await page.screenshot({ path: info.outputPath("observed.png"), fullPage: true });
    await slider.press("Home");
    await expect(slider).toHaveValue("0");
    expect((await requests(page)).some((r: { type: string }) => r.type === "startRecording")).toBe(false);
  });
}

test("links TypeScript overrides to observed methods and drops the parent when super is removed", async ({ page }) => {
  const source = [
    "class Base {",
    "  hello(): string { return '안녕'; }",
    "}",
    "class Child extends Base {",
    "  hello(): string { return super.hello() + '!'; }",
    "}",
    "console.log(new Child().hello());",
  ].join("\n");
  await send(page, scriptLocation("TypeScript"));
  const diagram = page.getByRole("region", { name: "클래스 관계" });
  const steps = diagram.getByRole("list", { name: "메서드 호출 순서" }).getByRole("button");
  for (const withSuper of [true, false]) {
    const text = withSuper ? source : source.replace("super.hello()", "'안녕'");
    const { run, nodes } = await observe(text, "typescript");
    const requestId = withSuper ? 2 : 3;
    expect(run.stdout).toBe("안녕!\n");
    await send(page, {
      ...outline, requestId, structure: { status: "ready", nodes, activeId: null, definitionIds: [] },
    });
    await send(page, { ...idle, requestId, record: { ...run, runId: requestId } });
    await expect(diagram).toContainText("Base 상속");
    await expect(steps).toHaveText(withSuper
      ? [/Child.hello 진입/, /Base.hello 진입/, /Base.hello 종료/, /Child.hello 종료/]
      : [/Child.hello 진입/, /Child.hello 종료/]);
  }
});

test("labels a rejected TypeScript class consistently in both tabs", async ({ page }) => {
  const { run, nodes } = await observe(
    "class Point { constructor(public x: number) {} }\nnew Point(7);",
    "typescript",
  );
  expect(run.outcome.status).toBe("unsupportedTypeScript");
  await send(page, scriptLocation("TypeScript"));
  await send(page, {
    ...outline,
    structure: { status: "ready", nodes, activeId: null, definitionIds: [] },
  });
  await send(page, { ...idle, record: run });
  const diagram = page.getByRole("region", { name: "클래스 관계" });
  await expect(diagram).toContainText("실행 전 중단");
  await expect(diagram).not.toContainText("여기까지 관측");
  await expect(diagram.getByRole("list", { name: "메서드 호출 순서" })).toHaveCount(0);
  await page.getByRole("tab", { name: "실행 기록" }).press("Enter");
  await expect(page.getByRole("heading", { name: "실행 전 중단" })).toBeVisible();
  await expect(page.getByText(/생성자 매개변수 속성/)).toBeVisible();
});
