import { expect, test, type Page } from "@playwright/test";
import { classExample, decoratorExample } from "../examples";
import { observe } from "../observations";
import { current, idle, loadPanel, requests, send } from "./webview";

test.beforeEach(loadPanel);

async function showSource(page: Page, nodes: Awaited<ReturnType<typeof observe>>["nodes"]) {
  await send(page, current);
  await send(page, {
    schemaVersion: 1,
    requestId: 1,
    type: "structure",
    structure: {
      status: "ready",
      nodes,
      activeId: null,
      definitionIds: [],
    },
  });
}

async function showExample(page: Page, source: string) {
  const { nodes, run } = await observe(source);
  expect(run.outcome.status).toBe("complete");
  await showSource(page, nodes);
  await send(page, { ...idle, record: run });
  return run;
}

test("nests decorators in source order and selects the exact tag or declaration", async ({
  page,
}) => {
  const { nodes } = await observe(decoratorExample);
  await showSource(page, nodes);
  const view = page.getByRole("region", { name: "데코레이터" });
  await expect(view).toContainText("기록 없음");
  await expect(view).not.toContainText("0회");
  const outer = view.getByRole("button", { name: "@A · 23행" });
  const inner = view.getByRole("button", { name: "@B · 24행" });
  const fn = view.getByRole("button", { name: "원본 double · 25행" });
  await expect(outer).toBeVisible();
  const rects = await Promise.all([outer, inner, fn].map((b) => b.boundingBox()));
  expect(rects[0]!.x).toBeLessThan(rects[1]!.x);
  expect(rects[1]!.x).toBeLessThan(rects[2]!.x);
  await outer.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await expect(inner).toBeFocused();
  await page.keyboard.press("Space");
  await page.keyboard.press("Tab");
  await expect(fn).toBeFocused();
  await page.keyboard.press("Enter");
  const id = (label: string) => nodes.find((n) => n.label === label)!.nodeId;
  const sent: { type: string; nodeId?: string }[] = await requests(page);
  expect(sent.slice(1).map((r) => [r.type, r.nodeId])).toEqual([
    ["selectNode", id("@A")],
    ["selectNode", id("@B")],
    ["selectDeclaration", id("double")],
  ]);
  await send(page, {
    type: "highlight",
    schemaVersion: 1,
    requestId: 2,
    activeId: id("@B"),
    definitionIds: [],
  });
  await expect(inner).toHaveAttribute("aria-current", "location");
  await expect(fn).toBeFocused();
});

test("matches a decorated function at its first decorator instead of guessing by name", async ({
  page,
}) => {
  const run = await showExample(page, decoratorExample);
  const call = run.events.find((e) => e.kind === "call" && e.name === "double")!;
  await page.getByRole("tab", { name: "실행 기록" }).click();
  await page.getByRole("slider").fill(String(call.seq));
  await page.getByRole("tab", { name: "구조" }).click();
  const fn = page.getByRole("button", { name: "함수 double · 25행" });
  await expect(fn).toContainText("현재");
  await expect(fn).toHaveAccessibleDescription(new RegExp("현재 호출 #" + call.callId));
});

test("shows which hello is running and unlinks those names on edit", async ({ page }) => {
  const run = await showExample(page, classExample);
  const parent = run.events.find((e) => e.kind === "call" && e.line === 1 && e.name === "hello")!;
  const exit = run.events.find((e) => e.kind === "return" && e.callId === parent.callId)!;
  await page.getByRole("tab", { name: "실행 기록" }).click();
  const slider = page.getByRole("slider");
  await slider.fill(String(parent.seq));
  const frames = page.getByRole("list", { name: "호출 스택" }).getByRole("listitem");
  await expect(frames.first().locator("code")).toHaveText("Greeter.hello");
  await expect(frames.nth(1)).toContainText("LoudGreeter.hello");
  await slider.fill(String(exit.seq));
  await expect(frames.first()).toContainText("LoudGreeter.hello");
  await expect(page.locator(".step-summary")).toContainText(
    "Greeter.hello 종료 · LoudGreeter.hello 복귀",
  );
  await send(page, { ...idle, requestId: 2, record: { ...run, stale: true } });
  await expect(frames.first()).not.toContainText("Greeter.hello");
  await expect(frames.first()).toContainText("hello");
});
