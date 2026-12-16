import { expect, test } from "@playwright/test";
import { current, done, idle, loadPanel, observed, outline, requests, send } from "./webview";

test.beforeEach(loadPanel);

const calls = outline.structure.nodes.map((node) =>
  node.kind === "call" ? { ...node, callee: "double" } : node,
);
const structure = {
  ...outline.structure,
  nodes: [
    ...calls,
    { nodeId: "start", kind: "call", label: "total(3)", callee: "total", line: 8, depth: 0 },
  ],
};

test("draws two clickable sites above one definition and follows the editor", async ({ page }, info) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.emulateMedia({ colorScheme: "dark" });
  await send(page, current);
  await send(page, { ...outline, structure });
  const diagram = page.getByRole("region", { name: "호출과 정의" });
  await expect(diagram).toBeVisible();
  await expect(diagram).toContainText("정적 분석");
  const buttons = diagram.getByRole("button");
  await expect(buttons).toHaveText([
    /total\(3\).*9행/,
    /total.*4행/,
    /double\(n\).*5행/,
    /double\(n \+ 1\).*6행/,
    /double.*1행/,
  ]);
  const [first, second, definition] = [buttons.nth(2), buttons.nth(3), buttons.nth(4)];
  await expect(second).toHaveAttribute("aria-current", "location");
  await expect(diagram.locator('path[stroke-dasharray]')).toHaveCount(3);
  const left = (await first.boundingBox())!;
  const right = (await second.boundingBox())!;
  const target = (await definition.boundingBox())!;
  expect(left.x + left.width).toBeLessThan(right.x);
  expect(target.y).toBeGreaterThan(right.y + right.height);
  await page.getByRole("button", { name: "편집기에서 6행 선택" }).focus();
  await page.keyboard.press("Tab");
  await expect(second).toBeFocused();
  await page.screenshot({ path: info.outputPath("structure.png") });
  await page.keyboard.press("ArrowLeft");
  await expect(first).toBeFocused();
  await page.keyboard.press("Enter");
  await send(page, {
    type: "highlight",
    schemaVersion: 1,
    requestId: 3,
    activeId: "first",
    definitionIds: ["d"],
  });
  await expect(first).toHaveAttribute("aria-current", "location");
  await expect(second).not.toHaveAttribute("aria-current");
  await second.click();
  await definition.click();
  expect((await requests(page)).slice(1)).toMatchObject([
    { type: "selectNode", nodeId: "first" },
    { type: "selectNode", nodeId: "second" },
    { type: "selectDeclaration", nodeId: "d" },
  ]);
  await send(page, { ...outline, requestId: 4, structure: { status: "loading" } });
  await expect(diagram).toHaveCount(0);
});

test("keeps one declaration and one tab stop when the selected function calls itself", async ({
  page,
}) => {
  await send(page, {
    ...current,
    location: { ...current.location, line: 0, character: 4, preview: "def count(n):" },
  });
  await send(page, {
    ...outline,
    structure: {
      ...structure,
      nodes: [
        { nodeId: "f", kind: "function", label: "count", line: 0, depth: 0 },
        { nodeId: "c", kind: "call", label: "count(n - 1)", callee: "count", line: 1, depth: 1 },
      ],
      activeId: "f",
      definitionIds: [],
    },
  });
  const diagram = page.getByRole("region", { name: "호출과 정의" });
  await expect(diagram.locator('[aria-current="location"]')).toHaveCount(1);
  await expect(diagram).toContainText("재귀 호출 후보");
  await page.getByRole("button", { name: "편집기에서 1행 선택" }).focus();
  await page.keyboard.press("Tab");
  await expect(diagram.getByRole("button", { name: /count 정의 후보/ })).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(diagram.getByRole("button", { name: /count\(n - 1\)/ })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "함수 count · 1행" })).toBeFocused();
});

test("explains missing and ambiguous definitions without drawing an edge", async ({ page }) => {
  await send(page, current);
  const diagram = page.getByRole("region", { name: "호출과 정의" });
  const another = { ...calls[0]!, line: 11, nodeId: "other" };
  await send(page, {
    ...outline,
    structure: { ...structure, nodes: [...calls, another], definitionIds: ["d", "other"] },
  });
  await expect(diagram).toContainText("후보가 2개");
  await expect(diagram.getByRole("button")).toHaveCount(1);
  await expect(diagram.locator("path")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /정의로 이동/ })).toHaveCount(2);
  await send(page, {
    ...outline,
    requestId: 3,
    structure: { ...structure, nodes: calls.slice(1), definitionIds: [] },
  });
  await expect(diagram).toContainText("정의 후보를 찾지 못했습니다");
  await expect(diagram.locator("path")).toHaveCount(0);
});

test("restores a keyboard link only on returning to the same selection", async ({ page }) => {
  await send(page, current);
  await send(page, { ...outline, structure });
  const map = page.getByRole("region", { name: "호출과 정의" });
  const link = map.getByRole("button", { name: /double\(n \+ 1\)/ });
  const returnToPanel = () => page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await link.press("Enter");
  await link.blur();
  await returnToPanel();
  await expect(link).toBeFocused();
  await link.press("Enter");
  await link.blur();
  await send(page, {
    type: "highlight",
    schemaVersion: 1,
    requestId: 3,
    activeId: "first",
    definitionIds: ["d"],
  });
  await expect(link).not.toHaveAttribute("aria-current");
  await returnToPanel();
  await expect(link).not.toBeFocused();
});

test("follows observed calls in both directions with the stack, slider and editor", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 360, height: 870 });
  await page.emulateMedia({ colorScheme: "dark" });
  await send(page, current);
  await send(page, { ...outline, structure });
  const record = { ...done, events: observed };
  await send(page, { ...idle, record });
  await page.getByRole("tab", { name: "실행 기록" }).click();
  const diagram = page.getByRole("region", { name: "호출과 복귀" });
  const arrows = diagram.getByRole("toolbar").getByRole("button");
  const slider = page.getByRole("slider");
  const stack = page.getByRole("list", { name: "호출 스택" });
  await expect(arrows).toHaveCount(6);
  await expect(diagram.locator("[aria-current]")).toHaveCount(0);
  await expect(arrows.nth(1)).toHaveAccessibleName("5단계 · total #2 5행에서 double #3 진입");
  await expect(arrows.nth(1)).toHaveAttribute("data-kind", "call");
  await expect(arrows.nth(2)).toHaveAccessibleName("6단계 · double #3 종료 · total #2 5행 복귀");
  await expect(arrows.nth(2)).toHaveAttribute("data-kind", "return");
  await expect(arrows.nth(3)).toHaveAccessibleName("8단계 · total #2 6행에서 double #4 진입");
  await expect(arrows.nth(4)).toHaveAccessibleName("9단계 · double #4 종료 · total #2 6행 복귀");
  await arrows.nth(3).click();
  await expect(slider).toHaveValue("8");
  await expect(slider).toBeFocused();
  await expect(arrows.nth(3)).toHaveAttribute("aria-current", "step");
  await expect(stack.getByRole("listitem").first()).toContainText(/#4.*double/);
  await page.screenshot({ path: info.outputPath("sequence.png") });
  await arrows.nth(3).press("ArrowDown");
  await expect(arrows.nth(4)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(slider).toHaveValue("9");
  await expect(stack.getByRole("listitem").first()).toContainText(/#2.*total/);
  await expect(page.locator(".step-summary")).toContainText("현재 6행");
  expect((await requests(page)).at(-1)).toMatchObject({ type: "showStep", seq: 9, runId: 2 });
  await slider.fill("6");
  await expect(arrows.nth(2)).toHaveAttribute("aria-current", "step");
  await expect(page.locator(".step-summary")).toContainText("현재 5행");
  await send(page, { ...idle, requestId: 2, record: { ...record, stale: true } });
  await expect(diagram).toHaveCount(0);
  expect((await requests(page)).filter((r: { type: string }) => r.type === "startRecording")).toEqual([]);
});

test("never adds a return arrow after the last recorded entry", async ({ page }) => {
  await send(page, current);
  await send(page, {
    ...idle,
    record: { ...done, events: observed.slice(0, 5), outcome: { status: "timeout" } },
  });
  await page.getByRole("tab", { name: "실행 기록" }).click();
  const diagram = page.getByRole("region", { name: "호출과 복귀" });
  await expect(diagram.getByRole("button")).toHaveCount(2);
  await expect(diagram.getByRole("button", { name: /복귀/ })).toHaveCount(0);
});

test("keeps all six transfers and the three active frames in view beside the editor", async ({
  page,
}) => {
  await page.setViewportSize({ width: 480, height: 760 });
  await page
    .locator("body")
    .evaluate((body) => body.style.setProperty("--vscode-editor-font-size", "16px"));
  await send(page, current);
  await send(page, { ...idle, record: { ...done, events: observed } });
  await page.getByRole("tab", { name: "실행 기록" }).click();
  await page.getByRole("slider").fill("8");
  const request = (await requests(page)).at(-1);
  await send(page, { ...request, type: "stepPreview", line: 0, preview: "def double(n):" });
  await expect(page.locator(".step-summary pre")).toHaveText("def double(n):");
  const frames = page.getByRole("list", { name: "호출 스택" }).getByRole("listitem");
  await expect(frames).toHaveCount(3);
  await expect(page.getByRole("button", { name: "실행 및 기록" })).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("region", { name: "호출과 복귀" })).toBeInViewport({ ratio: 1 });
  await expect(frames.last()).toBeInViewport({ ratio: 1 });
});

for (const theme of ["light", "dark", "high-contrast"]) {
  test("distinguishes two columns and both directions at 320px in " + theme, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width: 320, height: 750 });
    await page.emulateMedia({
      colorScheme: theme === "light" ? "light" : "dark",
      forcedColors: theme === "high-contrast" ? "active" : "none",
      reducedMotion: "reduce",
    });
    await page.locator("body").evaluate((body, name) => {
      body.classList.add("vscode-" + name);
      body.style.setProperty("--vscode-editor-font-size", "16px");
    }, theme);
    const fit = async () => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
      expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
    };
    await send(page, current);
    const nodes = [
      calls[0]!,
      calls[1]!,
      { ...calls[2]!, character: 13 },
      { ...calls[2]!, nodeId: "second", character: 26 },
    ];
    await send(page, { ...outline, structure: { ...structure, nodes } });
    const map = page.getByRole("region", { name: "호출과 정의" });
    const first = map.getByRole("button", { name: /5행 14열/ });
    const second = map.getByRole("button", { name: /5행 27열/ });
    await expect(second).toHaveAttribute("aria-current", "location");
    await second.press("ArrowLeft");
    await expect(first).toBeFocused();
    await expect(first).toHaveCSS("outline-style", "solid");
    if (theme === "high-contrast") {
      await expect(second).toHaveCSS("border-top-style", "double");
      await expect(first).not.toHaveCSS("border-top-style", "double");
    }
    await page.keyboard.press("Enter");
    expect((await requests(page)).at(-1)).toMatchObject({ type: "selectNode", nodeId: "first" });
    await fit();
    await map.screenshot({ path: info.outputPath("sites-" + theme + ".png") });

    const name = "아주긴이름".repeat(18);
    const long = nodes.map((node) =>
      node.kind === "call"
        ? { ...node, label: name + "()", callee: name }
        : { ...node, label: node.nodeId === "d" ? name : node.label },
    );
    await send(page, { ...outline, requestId: 3, structure: { ...structure, nodes: long } });
    await expect(second).toContainText(name);
    await fit();

    await send(page, { ...idle, record: { ...done, events: observed } });
    await page.getByRole("tab", { name: "실행 기록" }).click();
    const sequence = page.getByRole("region", { name: "호출과 복귀" });
    const arrows = sequence.getByRole("toolbar").getByRole("button");
    await arrows.nth(3).press("Enter");
    await expect(arrows.nth(3)).toHaveAttribute("aria-current", "step");
    await expect(arrows.nth(3).locator(".arrow")).toHaveCSS("border-top-style", "solid");
    await expect(arrows.nth(4).locator(".arrow")).toHaveCSS("border-top-style", "dashed");
    await page.keyboard.press("ArrowRight");
    await expect(arrows.nth(4)).toHaveAttribute("aria-current", "step");
    await expect(arrows.nth(4)).toContainText("6행으로 복귀");
    if (theme === "high-contrast") {
      await expect(arrows.nth(4)).toHaveCSS("border-top-style", "double");
      await expect(arrows.nth(3)).not.toHaveCSS("border-top-style", "double");
    }
    await fit();
    await sequence.screenshot({ path: info.outputPath("arrows-" + theme + ".png") });
  });
}
