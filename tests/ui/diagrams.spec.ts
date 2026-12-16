import { expect, test } from "@playwright/test";
import { current, loadPanel, outline, requests, send } from "./webview";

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
