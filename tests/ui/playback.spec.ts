import { expect, test, type Page } from "@playwright/test";
import { current, done, idle, loadPanel, observed, requests, send } from "./webview";

test.beforeEach(loadPanel);

const recorded = { ...done, events: observed };

async function openRecording(page: Page, record = recorded) {
  await send(page, current);
  await send(page, { ...idle, record });
  await page.getByRole("tab", { name: "실행 기록" }).click();
  return page.getByRole("region", { name: "기록 재생" });
}

async function seek(page: Page, seq: number) {
  const slider = page.getByRole("slider", { name: "재생 단계" });
  await slider.fill(String(seq));
  await expect(slider).toHaveValue(String(seq));
}

async function expectNoExecution(page: Page) {
  const sent: { type: string }[] = await requests(page);
  expect(sent.filter(({ type }) => type === "startRecording" || type === "stopRecording")).toEqual([]);
  await expect(page.getByRole("region", { name: "표준 출력" }).locator("pre")).toHaveText("14\n");
}

test("playback restores the frame, caller line and depth in either direction", async ({ page }) => {
  const player = await openRecording(page);
  const timeline = player.getByRole("slider", { name: "재생 단계" });
  await expect(timeline).toHaveValue("0");
  await expect(timeline).toHaveAttribute("max", "12");
  const previous = player.getByRole("button", { name: "이전", exact: true });
  const next = player.getByRole("button", { name: "다음", exact: true });
  const stack = player.getByRole("list", { name: "호출 스택" }).getByRole("listitem");
  await expect(stack).toHaveCount(0);
  await expect(previous).toBeDisabled();
  for (const [call, seq, line] of [[3, 5, 5], [4, 8, 6]] as const) {
    await seek(page, seq);
    await expect(stack).toHaveCount(3);
    await expect(stack.nth(0)).toContainText(new RegExp("현재.*#" + call + ".*double.*" + line + "행"));
    await expect(stack.nth(1)).toContainText(/대기.*#2.*total/);
    await expect(stack.nth(2)).toContainText(/#1.*파일 최상위/);
    await expect(player).toContainText("깊이 3");
    await expect(player).toContainText("현재 1행");
    await next.click();
    await expect(timeline).toHaveValue(String(seq + 1));
    await expect(stack).toHaveCount(2);
    await expect(stack.first()).toContainText(/현재.*#2.*total/);
    await expect(player).toContainText(new RegExp("#" + call + ".*double.*종료"));
    await expect(player).toContainText("현재 " + line + "행");
    const restored = await player.innerText();
    await next.click();
    await previous.click();
    expect(await player.innerText()).toBe(restored);
    await seek(page, seq);
    await seek(page, seq + 1);
    expect(await player.innerText()).toBe(restored);
  }
  await timeline.press("End");
  await expect(timeline).toHaveValue("12");
  await expect(next).toBeDisabled();
  await expect(stack).toHaveCount(0);
  await timeline.press("Home");
  await expect(previous).toBeDisabled();
  await expect(stack).toHaveCount(0);
  await expectNoExecution(page);
});

test("playback keeps open frames at a partial end and hides controls without events", async ({ page }) => {
  const partial = { ...recorded, outcome: { status: "timeout" }, events: observed.slice(0, 5) };
  const player = await openRecording(page, partial);
  await seek(page, 5);
  await expect(player.getByRole("listitem").first()).toContainText(/현재.*#3.*double/);
  await expect(player.getByRole("button", { name: "다음", exact: true })).toBeDisabled();
  await expect(page.getByText(/여기까지 관측.*5단계/)).toBeVisible();
  await expect(page.getByText(/10초/)).toBeVisible();
  await send(page, { ...idle, requestId: 2, record: { ...partial, runId: 3, events: [] } });
  await expect(player).toHaveCount(0);
  await expectNoExecution(page);
});
