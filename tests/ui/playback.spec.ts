import { expect, test, type Page } from "@playwright/test";
import { current, done, idle, loadPanel, observed, outline, requests, send } from "./webview";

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
  expect(sent.filter(({ type }) => type === "startRecording" || type === "stopRecording")).toEqual(
    [],
  );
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
  for (const [call, seq, line] of [
    [3, 5, 5],
    [4, 8, 6],
  ] as const) {
    await seek(page, seq);
    await expect(stack).toHaveCount(3);
    await expect(stack.nth(0)).toContainText(
      new RegExp("현재.*#" + call + ".*double.*" + line + "행"),
    );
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

test("playback keeps open frames at a partial end and hides controls without events", async ({
  page,
}) => {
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

async function freezeTime(page: Page) {
  await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
  await page.clock.pauseAt(new Date("2026-01-01T00:01:00Z"));
}

for (const [name, start, end] of [
  ["이전", 1, 0],
  ["정지", 8, 0],
  ["다음", 11, 12],
  ["재생", 11, 12],
] as const) {
  test("returns keyboard focus to the timeline at the boundary for " + name, async ({ page }) => {
    const player = await openRecording(page);
    const slider = player.getByRole("slider");
    await freezeTime(page);
    await seek(page, start);
    const button = player.getByRole("button", { name, exact: true });
    await button.press("Space");
    if (name === "재생") await page.clock.runFor(1000);
    await expect(slider).toHaveValue(String(end));
    await expect(button).toBeDisabled();
    await expect(slider).toBeFocused();
    await page.keyboard.press(end === 0 ? "ArrowRight" : "ArrowLeft");
    await expect(slider).toHaveValue(end === 0 ? "1" : "11");
    await expectNoExecution(page);
  });
}

test("finishing playback leaves focus on a different control", async ({ page }) => {
  const player = await openRecording(page);
  await freezeTime(page);
  await seek(page, 11);
  await player.getByRole("button", { name: "재생", exact: true }).press("Enter");
  const speed = player.getByRole("combobox", { name: "배속" });
  await speed.focus();
  await page.clock.runFor(1000);
  await expect(player.getByRole("slider")).toHaveValue("12");
  await expect(speed).toBeFocused();
});

test("playback changes cadence without skipping, pauses, stops and finishes once", async ({
  page,
}) => {
  const player = await openRecording(page);
  const play = player.getByRole("button", { name: "재생", exact: true });
  const pause = player.getByRole("button", { name: "일시정지" });
  const stop = player.getByRole("button", { name: "정지", exact: true });
  const speed = player.getByRole("combobox", { name: "배속" });
  const slider = player.getByRole("slider");
  await expect(play).toBeEnabled();
  await expect(speed).toHaveValue("1");
  await freezeTime(page);
  await play.click();
  await page.clock.runFor(999);
  await expect(slider).toHaveValue("0");
  await page.clock.runFor(1);
  await expect(slider).toHaveValue("1");
  await speed.selectOption({ label: "0.5×" });
  await page.clock.runFor(1999);
  await expect(slider).toHaveValue("1");
  await page.clock.runFor(1);
  await expect(slider).toHaveValue("2");
  await speed.selectOption({ label: "2×" });
  for (let seq = 3; seq <= 6; seq++) {
    await page.clock.runFor(500);
    await expect(slider).toHaveValue(String(seq));
  }
  await pause.click();
  await page.clock.runFor(4000);
  await expect(slider).toHaveValue("6");
  const restored = await player.innerText();
  await play.click();
  await player.getByRole("button", { name: "이전", exact: true }).click();
  await page.clock.runFor(2000);
  await expect(slider).toHaveValue("5");
  await seek(page, 6);
  expect(await player.innerText()).toBe(restored);
  await play.click();
  await seek(page, 9);
  await page.clock.runFor(2000);
  await expect(slider).toHaveValue("9");
  await play.click();
  await page.clock.runFor(1500);
  await expect(slider).toHaveValue("12");
  await expect(play).toBeDisabled();
  await expect(pause).toHaveCount(0);
  await stop.click();
  await expect(slider).toHaveValue("0");
  await expect(play).toBeEnabled();
  await play.click();
  await page.clock.runFor(500);
  await stop.click();
  await page.clock.runFor(2500);
  await expect(slider).toHaveValue("0");
  await expectNoExecution(page);
});

test("playback pauses on editor navigation and stays local when the source goes stale", async ({
  page,
}) => {
  const player = await openRecording(page);
  await freezeTime(page);
  const slider = player.getByRole("slider");
  const play = player.getByRole("button", { name: "재생", exact: true });
  await seek(page, 5);
  await play.click();
  await send(page, {
    ...current,
    requestId: 2,
    location: { ...current.location, nodeId: "line-2", line: 4 },
  });
  await expect(play).toBeEnabled();
  await page.clock.runFor(3000);
  await expect(slider).toHaveValue("5");
  await play.click();
  await page.getByRole("tab", { name: "구조" }).click();
  await page.clock.runFor(3000);
  await page.getByRole("tab", { name: "실행 기록" }).click();
  await expect(slider).toHaveValue("5");
  await play.click();
  await send(page, { ...idle, requestId: 2, record: { ...recorded, stale: true } });
  await expect(page.getByText("오래된 기록", { exact: true })).toBeVisible();
  await expect(play).toBeDisabled();
  await page.clock.runFor(3000);
  await expect(slider).toHaveValue("5");
  const before = await requests(page);
  await seek(page, 8);
  await expect(player.getByRole("listitem").first()).toContainText("#4");
  await expect(player.locator(".step-summary")).toContainText("기록 당시 1행");
  await expect(player.getByRole("status")).toContainText(/오래된 기록.*8단계.*1행.*double/);
  expect(await requests(page)).toEqual(before);
  await send(page, { ...idle, requestId: 3, record: { ...recorded, runId: 9 } });
  await expect(slider).toHaveValue("0");
  await expect(play).toBeEnabled();
  await expectNoExecution(page);
});

test("playback seeks from a specific observed call or return without executing again", async ({
  page,
}) => {
  const player = await openRecording(page);
  const calls = page.getByRole("list", { name: "관측한 호출" }).getByRole("button");
  await expect(calls).toHaveCount(4);
  await freezeTime(page);
  await player.getByRole("button", { name: "재생", exact: true }).click();
  await calls.nth(2).click();
  const slider = player.getByRole("slider");
  await expect(slider).toHaveValue("5");
  await expect(slider).toBeFocused();
  await expect(calls.nth(2)).toHaveAttribute("aria-current", "step");
  await page.clock.runFor(3000);
  await expect(slider).toHaveValue("5");
  await calls.nth(2).focus();
  await page.keyboard.press("ArrowDown");
  await expect(calls.nth(3)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(slider).toHaveValue("8");
  await expect(player.getByRole("listitem").first()).toContainText("#4");
  await page.getByRole("checkbox", { name: "모든 단계" }).check();
  const steps = page.getByRole("list", { name: "관측한 단계" }).getByRole("button");
  await expect(steps.nth(7)).toHaveAttribute("aria-current", "step");
  await steps.nth(8).click();
  await expect(slider).toHaveValue("9");
  await expect(player).toContainText("현재 6행");
  await expect(player.getByRole("listitem").first()).toContainText("#2");
  await page.getByRole("checkbox", { name: "모든 단계" }).uncheck();
  await expect(calls.nth(1)).toHaveAttribute("aria-current", "true");
  await expect(calls.nth(1)).toHaveAttribute("tabindex", "0");
  await expect(calls.nth(3)).not.toHaveAttribute("aria-current");
  await expectNoExecution(page);
});

test("playback previews only the latest marked row and separates explicit selection", async ({
  page,
}) => {
  const player = await openRecording(page);
  const jump = player.getByRole("button", { name: "현재 단계로 이동" });
  const slider = player.getByRole("slider");
  const show = { type: "showStep", schemaVersion: 1, runId: 2 };
  expect(await requests(page)).toHaveLength(1);
  await slider.focus();
  await slider.press("ArrowRight");
  await expect
    .poll(async () => (await requests(page)).at(-1))
    .toEqual({ ...show, seq: 1, requestId: 2 });
  await expect(jump).toHaveCount(0);
  await seek(page, 5);
  await seek(page, 6);
  await expect
    .poll(async () => (await requests(page)).at(-1))
    .toEqual({ ...show, seq: 6, requestId: 4 });
  const preview = { ...show, type: "stepPreview", seq: 6, requestId: 4, line: 4 };
  await send(page, { ...preview, requestId: 3, preview: "지연된 응답" });
  await send(page, { ...preview, runId: 7, preview: "다른 실행" });
  await send(page, { ...preview, seq: 5, preview: "다른 단계" });
  await send(page, { ...preview, line: 0, preview: "다른 행" });
  await expect(player.locator("pre")).toHaveCount(0);
  await send(page, { ...preview, preview: "    first = double(n) # <img src=x>" });
  await expect(player.locator("pre")).toContainText("first = double(n) # <img src=x>");
  await expect(player.locator("img")).toHaveCount(0);
  await expect(slider).toBeFocused();
  await jump.click();
  expect((await requests(page)).at(-1)).toEqual({
    ...show,
    type: "selectStep",
    requestId: 5,
    seq: 6,
  });
  await player.getByRole("button", { name: "정지", exact: true }).click();
  await expect
    .poll(async () => (await requests(page)).at(-1))
    .toEqual({ ...show, requestId: 6, seq: 0 });
  await expect(player.locator("pre")).toHaveCount(0);
  await seek(page, 6);
  await send(page, { ...preview, preview: "늦게 도착" });
  await expect(player.locator("pre")).toHaveCount(0);
  await send(page, { ...preview, requestId: 7, preview: "새로 표시" });
  await expect(player.locator("pre")).toHaveText("새로 표시");
  await send(page, { ...idle, requestId: 2, record: { ...recorded, stale: true } });
  await expect(player.locator("pre")).toHaveCount(0);
  await expect(jump).toHaveCount(0);
  await send(page, { ...preview, requestId: 7, preview: "오래된 응답" });
  await seek(page, 5);
  expect(await requests(page)).toHaveLength(7);
  await expectNoExecution(page);
});

test("playback marks only an unambiguous active definition beside the editor selection", async ({
  page,
}) => {
  await send(page, outline);
  await openRecording(page);
  const structure = page.getByRole("tab", { name: "구조" });
  const history = page.getByRole("tab", { name: "실행 기록" });
  const fn = page.getByRole("button", { name: "함수 double · 1행" });
  const total = page.getByRole("button", { name: "함수 total · 4행" });
  const selection = page.getByRole("button", { name: "호출 double(n + 1) · 6행" });
  await seek(page, 8);
  await structure.click();
  await expect(fn).toContainText("현재");
  await expect(fn).toHaveAccessibleDescription(/현재.*#4/);
  await expect(selection).toContainText("선택");
  await expect(selection).toHaveAttribute("aria-current", "location");
  await expect(selection).not.toContainText("현재");
  await history.click();
  await seek(page, 9);
  await structure.click();
  await expect(fn).not.toContainText("현재");
  await expect(total).toContainText("현재");
  await send(page, {
    ...outline,
    requestId: 3,
    structure: { ...outline.structure, activeId: "t", definitionIds: [] },
  });
  await expect(total).toContainText("선택");
  await expect(total).toContainText("현재");
  await send(page, {
    ...outline,
    requestId: 4,
    structure: {
      ...outline.structure,
      nodes: [...outline.structure.nodes, { ...outline.structure.nodes[1], nodeId: "other" }],
    },
  });
  await expect(page.getByText(/정의.*확인 불가/)).toBeVisible();
  await expect(
    page.getByRole("region", { name: "코드 구조" }).getByText("현재", { exact: true }),
  ).toHaveCount(0);
  await send(page, { ...outline, requestId: 5 });
  await expect(total).toContainText("현재");
  await send(page, { ...idle, requestId: 2, record: { ...recorded, stale: true } });
  await expect(total).not.toContainText("현재");
  await expect(selection).toContainText("선택");
});

for (const theme of ["light", "dark", "high-contrast"]) {
  test(
    "playback fits the keyboard controls and full timeline at 320px in " + theme,
    async ({ page }, testInfo) => {
      await page.setViewportSize({ width: 320, height: 800 });
      await page.emulateMedia({
        colorScheme: theme === "light" ? "light" : "dark",
        forcedColors: theme === "high-contrast" ? "active" : "none",
        reducedMotion: "reduce",
      });
      expect(await page.evaluate(() => matchMedia("(forced-colors: active)").matches)).toBe(
        theme === "high-contrast",
      );
      expect(
        await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches),
      ).toBe(true);
      const player = await openRecording(page);
      await seek(page, 8);
      const request = (await requests(page)).at(-1);
      await send(page, { ...request, type: "stepPreview", line: 0, preview: "def double(n):" });
      await expect(player.locator("pre")).toHaveText("def double(n):");
      const slider = player.getByRole("slider");
      const previous = player.getByRole("button", { name: "이전", exact: true });
      const next = player.getByRole("button", { name: "다음", exact: true });
      const play = player.getByRole("button", { name: "재생", exact: true });
      await previous.focus();
      await page.keyboard.press("Tab");
      await expect(play).toBeFocused();
      await page.screenshot({
        path: testInfo.outputPath("playback-" + theme + ".png"),
        fullPage: true,
      });
      expect((await previous.boundingBox())!.y).toBe((await next.boundingBox())!.y);
      expect((await slider.boundingBox())!.width).toBeGreaterThanOrEqual(280);
      await page.keyboard.press("Space");
      await expect(player.getByRole("button", { name: "일시정지" })).toBeFocused();
      expect((await previous.boundingBox())!.y).toBe((await next.boundingBox())!.y);
      await page.keyboard.press("Space");
      await expect(play).toBeFocused();
      await slider.press("ArrowRight");
      await expect(slider).toHaveValue("9");
      await expect(player.getByRole("listitem").first()).toContainText("#2");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        320,
      );
      await expectNoExecution(page);
    },
  );
}

test("the focused timeline identifies the current call even before a live update", async ({
  page,
}) => {
  const player = await openRecording(page);
  const slider = player.getByRole("slider", { name: "재생 단계" });
  const status = player.getByRole("status", { name: "재생 위치 안내" });
  await slider.focus();
  for (const [seq, context] of [
    [5, "1행 · double #3 · 호출 깊이 3"],
    [6, "5행 · total #2 · 호출 깊이 2"],
    [8, "1행 · double #4 · 호출 깊이 3"],
    [9, "6행 · total #2 · 호출 깊이 2"],
  ] as const) {
    await seek(page, seq);
    const expected = "12단계 중 " + seq + "단계 · " + context;
    await expect(slider).toHaveAttribute("aria-valuetext", expected);
    await expect(status).toHaveText(expected);
    await expect(status).toHaveAttribute("aria-live", "off");
  }
  await send(page, { ...idle, requestId: 2, record: { ...recorded, stale: true } });
  await slider.press("ArrowLeft");
  await expect(slider).toHaveAttribute(
    "aria-valuetext",
    "오래된 기록 · 12단계 중 8단계 · 1행 · double #4 · 호출 깊이 3",
  );
  await player.getByRole("button", { name: "이전", exact: true }).press("Enter");
  await expect(status).toHaveAttribute("aria-live", "polite");
  await expect(status).toHaveText("오래된 기록 · 12단계 중 7단계 · 6행 · total #2 · 호출 깊이 2");
  await expectNoExecution(page);
});

test("playback announces the current frame and depth on pause without reading each tick", async ({
  page,
}) => {
  const player = await openRecording(page);
  const status = player.getByRole("status", { name: "재생 위치 안내" });
  const slider = player.getByRole("slider");
  await expect(status).toHaveAttribute("aria-live", "polite");
  await expect(status).toHaveAttribute("aria-atomic", "true");
  await freezeTime(page);
  await seek(page, 5);
  await expect(status).toContainText(/5단계.*1행.*double.*깊이 3/);
  await expect(slider).toHaveAttribute("aria-valuetext", /12단계 중 5단계/);
  await player.getByRole("button", { name: "재생", exact: true }).click();
  await page.clock.runFor(2000);
  await expect(status).toBeEmpty();
  await expect(slider).toHaveAttribute("aria-valuetext", "자동 재생 중");
  await page.clock.runFor(2000);
  await expect(status).toBeEmpty();
  await player.getByRole("button", { name: "일시정지" }).click();
  await expect(status).toContainText(/9단계.*6행.*total.*깊이 2/);
  await expect(slider).toHaveAttribute(
    "aria-valuetext",
    "12단계 중 9단계 · 6행 · total #2 · 호출 깊이 2",
  );
  await slider.press("End");
  await expect(status).toContainText(/12단계.*깊이 0/);
  await slider.press("Home");
  await expect(status).toContainText(/0단계.*깊이 0/);
});

test("playback bounds the visible stack while keeping current and root frames at depth 10000", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 820 });
  const calls = Array.from({ length: 9999 }, (_, i) => ({
    kind: "call",
    frame: "function",
    name: i === 9998 ? "재귀".repeat(50) : "f",
    seq: i + 2,
    callId: i + 2,
    parentCallId: i + 1,
    line: 0,
  }));
  const events = [observed[0]!, ...calls];
  const player = await openRecording(page, {
    ...recorded,
    events,
    outcome: { status: "eventLimit" },
  });
  const stack = player.getByRole("list", { name: "호출 스택", exact: true });
  await player.getByRole("slider").press("End");
  await expect(player.getByRole("status", { name: "재생 위치 안내" })).toContainText("호출 깊이 10000");
  const diagram = player.getByRole("region", { name: "호출과 복귀" });
  const arrows = diagram.getByRole("toolbar").getByRole("button");
  await expect(arrows.last()).toHaveAttribute("aria-current", "step");
  await expect(arrows.last()).toContainText("#10000");
  await expect(diagram.getByRole("group", { name: "호출과 복귀 묶음" })).toContainText("9,999");
  expect(await arrows.count()).toBeLessThanOrEqual(6);
  expect(await stack.getByRole("listitem").count()).toBeLessThanOrEqual(6);
  await expect(stack.getByRole("listitem").first()).toContainText(/현재.*#10000.*재귀/);
  await expect(stack.getByRole("listitem").last()).toContainText(/시작.*#1.*파일 최상위/);
  const expand = stack.getByRole("button", { name: /대기 호출 9,995개/ });
  await expand.press("Enter");
  await expect(expand).toHaveAttribute("aria-expanded", "true");
  const middle = stack.getByRole("list", { name: "대기 호출" });
  await expect(stack.getByRole("group", { name: "대기 호출 묶음" })).toContainText("1–10 / 9,995");
  await expect(middle.getByRole("listitem")).toHaveCount(10);
  await expect(middle.getByRole("listitem").first()).toContainText("#9996");
  await stack.getByRole("button", { name: "다음 10개" }).click();
  await expect(middle.getByRole("listitem").first()).toContainText("#9986");
  await stack.getByRole("button", { name: "이전 10개" }).press("Enter");
  await expect(stack.getByRole("button", { name: "다음 10개" })).toBeFocused();
  await expect(middle.getByRole("listitem").first()).toContainText("#9996");
  await expand.click();
  await expect(middle).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await expectNoExecution(page);
});

test("playback follows the chosen step across pages without interrupting keyboard browsing", async ({
  page,
}) => {
  const events = [
    observed[0]!,
    ...Array.from({ length: 60 }, (_, index) => [
      { kind: "line", seq: index * 2 + 2, callId: index + 1, line: 0 },
      {
        kind: "call",
        frame: "function",
        seq: index * 2 + 3,
        name: "nested",
        callId: index + 2,
        parentCallId: index + 1,
        line: 1,
      },
    ]).flat(),
  ];
  const player = await openRecording(page, {
    ...recorded,
    events,
    outcome: { status: "eventLimit" },
  });
  const slider = player.getByRole("slider");
  const all = page.getByRole("checkbox", { name: "모든 단계" });
  const selected = page.locator(".trace-step[aria-current=step]");
  await freezeTime(page);
  await slider.press("End");
  await expect(selected).toContainText(/#61.*121단계/);
  await expect(page.getByRole("group", { name: "관측한 호출 묶음" })).toContainText("51–61 / 61");
  const previous = page.getByRole("button", { name: "이전 50개" });
  const next = page.getByRole("button", { name: "다음 50개" });
  await previous.press("Enter");
  await expect(next).toBeFocused();
  await page.keyboard.press("Space");
  await expect(previous).toBeFocused();
  await expect(selected).toContainText(/#61.*121단계/);
  await all.check();
  await expect(selected).toContainText("121단계");
  await previous.click();
  const rows = page.getByRole("list", { name: "관측한 단계" }).getByRole("button");
  await expect(rows.first()).toContainText("51단계");
  await expect(slider).toHaveValue("121");
  await rows.last().click();
  await expect(slider).toHaveValue("100");
  const range = page.getByRole("group", { name: "관측한 단계 묶음" }).getByRole("status");
  await expect(range).toHaveAttribute("aria-live", "polite");
  await player.getByRole("button", { name: "재생", exact: true }).click();
  await page.clock.runFor(1000);
  await expect(selected).toContainText("101단계");
  await expect(range).toHaveText("101–121 / 121");
  await expect(range).toHaveAttribute("aria-live", "off");
  await expect(rows.first()).toHaveAttribute("aria-current", "step");
  await rows.first().focus();
  await expect(range).toHaveAttribute("aria-live", "polite");
  await page.keyboard.press("ArrowDown");
  await page.clock.runFor(3000);
  await expect(rows.nth(1)).toBeFocused();
  await expect(slider).toHaveValue("101");
  await page.keyboard.press("Enter");
  await expect(slider).toHaveValue("102");
  await all.uncheck();
  await expect(
    page.getByRole("list", { name: "관측한 호출" }).getByRole("button").first(),
  ).toContainText("#51");
  await slider.press("Home");
  await expect(
    page.getByRole("list", { name: "관측한 호출" }).getByRole("button").first(),
  ).toContainText(/#1.*파일 최상위/);
  await expectNoExecution(page);
});
