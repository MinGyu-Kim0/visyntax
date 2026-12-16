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

test("separates application and call order and opens the chosen stack without a rerun", async ({
  page,
}) => {
  const run = await showExample(page, decoratorExample);
  const view = page.getByRole("region", { name: "데코레이터" });
  const applied = view.getByRole("list", { name: "정의할 때" }).getByRole("button");
  await expect(applied).toHaveText([/B 적용/, /A 적용/]);
  await expect(view.getByRole("button", { name: "@A · 23행" })).toContainText("outer");
  await expect(view.getByRole("button", { name: "@B · 24행" })).toContainText("inner");
  const flow = view.getByRole("list", { name: "호출할 때" }).getByRole("button");
  await expect(flow).toHaveText([
    /A 진입.*outer/,
    /B 진입.*inner/,
    /원본 double 진입/,
    /원본 double 종료.*B 복귀/,
    /B 종료.*A 복귀/,
    /A 종료/,
  ]);
  const slider = page.getByRole("slider");
  const stage = page.getByRole("list", { name: "호출 스택" }).getByRole("listitem");
  const call = run.events.find((e) => e.kind === "call" && e.name === "B")!;
  await applied.first().click();
  await expect(slider).toBeFocused();
  await expect(slider).toHaveValue(String(call.seq));
  await expect(stage.first()).toContainText("B");
  await page.getByRole("tab", { name: "구조" }).click();
  await expect(applied.first()).toHaveAttribute("aria-current", "step");
  await flow.first().focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(flow.nth(2)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(slider).toBeFocused();
  await expect(stage).toHaveText([/double/, /inner/, /outer/, /파일 최상위/]);
  await page.getByRole("tab", { name: "구조" }).click();
  await flow.nth(3).click();
  await expect(stage.first()).toContainText("inner");
  const sent: { type: string }[] = await requests(page);
  expect(sent.filter((s) => s.type === "showStep")).toHaveLength(3);
  expect(sent.some((s) => s.type === "startRecording")).toBe(false);
  expect(await page.getByRole("region", { name: "표준 출력" }).locator("pre").textContent()).toBe(
    run.stdout,
  );
});

for (const [title, change, count, hasWrapper] of [
  ["no invocation", ["print(double(3))", ""], 0, false],
  ["skip", ["value = fn(n)", "value = 0"], 0, true],
  ["repeat", ["value = fn(n)", "value = fn(n) + fn(n)"], 2, true],
] as const) {
  test("reports original entries separately from wrapper calls for " + title, async ({ page }) => {
    const run = await showExample(page, decoratorExample.replace(change[0], change[1]));
    const view = page.getByRole("region", { name: "데코레이터" });
    const target = view.getByRole("button", { name: "원본 double · 25행" });
    await expect(target).toContainText(count + "회");
    await expect(target).toHaveAccessibleDescription(new RegExp("원본 진입 " + count + "회"));
    const flow = view.getByRole("list", { name: "호출할 때" });
    await expect(flow).toHaveCount(hasWrapper ? 1 : 0);
    const original = flow.getByRole("button", { name: /원본 double/ });
    await expect(original).toHaveCount(2 * count);
    const calls = run.events
      .filter((e) => e.kind === "call" && e.name === "double")
      .map((e) => e.callId);
    const observed = run.events.filter(
      (e) => calls.includes(e.callId) && (e.kind === "call" || e.kind === "return"),
    );
    for (const [i, step] of observed.entries()) {
      await original.nth(i).click();
      await expect(page.getByRole("slider")).toHaveValue(String(step.seq));
      await expect(page.locator(".step-summary")).toContainText("#" + step.callId + " double");
      await page.getByRole("tab", { name: "구조" }).click();
    }
  });
}

test("does not report zero for a partial, uncertain or stale recording", async ({ page }) => {
  const run = await showExample(page, decoratorExample);
  const view = page.getByRole("region", { name: "데코레이터" });
  const end = run.events.findIndex((e) => e.kind === "call" && e.name === "double");
  await send(page, {
    ...idle,
    requestId: 2,
    record: { ...run, runId: 2, events: run.events.slice(0, end), outcome: { status: "timeout" } },
  });
  await expect(view).toContainText("여기까지 관측");
  await expect(view).not.toContainText("0회");
  await expect(view.getByRole("list", { name: "호출할 때" }).getByRole("button")).toHaveText([
    /A 진입/,
    /B 진입/,
  ]);
  await send(page, { ...idle, requestId: 3, record: { ...run, runId: 3, stale: true } });
  await expect(view).toContainText("오래된 기록");
  await expect(view.getByRole("list")).toHaveCount(0);
  await expect(view).not.toContainText("1회");
  await page.reload();
  await showExample(
    page,
    "def factory():\n    def tag(f): return f\n    return tag\n@factory()\ndef f(): pass\n",
  );
  await expect(view).toContainText("확인 불가");
  await expect(view).not.toContainText("0회");
  await expect(view.getByRole("list")).toHaveCount(0);
});

test("seeks between repeated original calls and returns inside the recording", async ({ page }) => {
  const run = await showExample(
    page,
    decoratorExample.replace("value = fn(n)", "value = fn(n) + fn(n)"),
  );
  await page.getByRole("tab", { name: "실행 기록" }).click();
  const view = page.getByRole("region", { name: "데코레이터 흐름" });
  await expect(view).toContainText("double · 원본 진입 2회");
  const applied = view.getByRole("list", { name: "정의할 때" }).getByRole("button");
  await applied.last().click();
  await expect(applied.last()).toHaveAttribute("aria-current", "step");
  const calls = view
    .getByRole("list", { name: "호출할 때" })
    .getByRole("button", { name: /원본 double/ });
  const frames = page.getByRole("list", { name: "호출 스택" }).getByRole("listitem");
  await expect(calls).toHaveCount(4);
  for (const i of [2, 0]) {
    await calls.nth(i).click();
    await expect(calls.nth(i)).toHaveAttribute("aria-current", "step");
    await expect(frames.first().locator("code")).toHaveText("double");
    await page.keyboard.press("ArrowRight");
    await expect(calls.nth(i)).toHaveAttribute("aria-current", "true");
    await calls.nth(i + 1).click();
    await expect(calls.nth(i + 1)).toHaveAttribute("aria-current", "step");
    await expect(frames.first().locator("code")).toHaveText("inner");
  }
  await expect(view.locator("[aria-current]")).toHaveCount(1);
  await send(page, { ...idle, requestId: 2, record: { ...run, stale: true } });
  await expect(view).toHaveCount(0);
  expect((await requests(page)).some((m: { type: string }) => m.type === "startRecording")).toBe(
    false,
  );
});

test("links class definitions and constructor candidates to distinct source ranges", async ({
  page,
}) => {
  const { nodes } = await observe(classExample);
  await showSource(page, nodes);
  const view = page.getByRole("region", { name: "클래스 관계" });
  await expect(view).toContainText("이름으로 찾은 후보");
  await expect(view).toContainText("Greeter 상속");
  const parent = view.getByRole("button", { name: "Greeter 선언 · 1행", exact: true });
  const method = view.getByRole("button", { name: "LoudGreeter.hello · 6행" });
  const call = view.getByRole("button", { name: "super().hello() · 7행" });
  await expect(call).toContainText("상위 구현 호출 구문");
  const instances = view.getByRole("region", { name: "인스턴스 생성 위치" }).getByRole("button");
  await expect(instances).toHaveText([
    /first.*예상 타입 LoudGreeter.*9행/,
    /second.*예상 타입 LoudGreeter.*10행/,
  ]);
  await expect(view.getByRole("list", { name: "메서드 호출 순서" })).toHaveCount(0);
  for (const link of [parent, method, call, instances.first(), instances.last()]) {
    await link.focus();
    await page.keyboard.press("Enter");
  }
  const sent: { type: string; nodeId?: string }[] = await requests(page);
  expect(
    sent.slice(1).map((m) => [m.type, nodes.find((n) => n.nodeId === m.nodeId)?.line]),
  ).toEqual([
    ["selectDeclaration", 0],
    ["selectDeclaration", 5],
    ["selectNode", 6],
    ["selectNode", 8],
    ["selectNode", 9],
  ]);
  await send(page, {
    type: "highlight",
    schemaVersion: 1,
    requestId: 2,
    activeId: sent.at(-1)!.nodeId,
    definitionIds: [],
  });
  await expect(instances.last()).toHaveAttribute("aria-current", "location");
  await expect(instances.first()).not.toHaveAttribute("aria-current");
});

test("does not infer the parent or expected type from a repeated class name", async ({ page }) => {
  await showExample(
    page,
    "class Base: pass\nclass Base: pass\nclass Child(Base):\n    def go(self): pass\nx = Base(); Base()\n",
  );
  const view = page.getByRole("region", { name: "클래스 관계" });
  await expect(view).toContainText("상속 대상 확인 불가");
  await expect(view.getByRole("group", { name: /에서 .* 상속/ })).toHaveCount(0);
  const instances = view.getByRole("region", { name: "인스턴스 생성 위치" }).getByRole("button");
  await expect(instances).toHaveText([
    /x.*예상 타입 확인 불가.*5행 5열/,
    /예상 타입 확인 불가.*5행 13열/,
  ]);
  await expect(view.getByRole("button", { name: /재정의/ })).toHaveCount(0);
});

test("compares just one pair of overrides at a time without changing the editor", async ({
  page,
}) => {
  const { nodes } = await observe(
    classExample + "class Other(Greeter):\n    def hello(self): pass\n",
  );
  await showSource(page, nodes);
  const view = page.getByRole("region", { name: "클래스 관계" });
  const compare = view.getByRole("button", { name: /재정의 비교/ });
  await expect(compare).toHaveCount(2);
  await expect(compare.first()).toHaveAccessibleName(/LoudGreeter.hello.*2행/);
  await compare.first().focus();
  await page.keyboard.press("Space");
  await expect(compare.first()).toHaveAttribute("aria-pressed", "true");
  const parent = view.getByRole("button", { name: "Greeter.hello · 2행", exact: true });
  const child = view.getByRole("button", { name: "LoudGreeter.hello · 6행", exact: true });
  const sibling = view.getByRole("button", { name: "Other.hello · 13행", exact: true });
  await expect(parent).toHaveAccessibleDescription("부모 메서드");
  await expect(child).toHaveAccessibleDescription("자식 메서드");
  await expect(sibling).not.toContainText("자식");
  await expect(view.locator("[data-compare]")).toHaveCount(2);
  await compare.last().click();
  await expect(compare.first()).toHaveAttribute("aria-pressed", "false");
  await expect(parent).toContainText("부모");
  await expect(child).not.toContainText("자식");
  await expect(sibling).toContainText("자식");
  await compare.last().click();
  await expect(view.locator("[data-compare]")).toHaveCount(0);
  expect(await requests(page)).toHaveLength(1);
});

test("opens both observed child to parent paths and their real returns", async ({ page }) => {
  const run = await showExample(page, classExample);
  const view = page.getByRole("region", { name: "클래스 관계" });
  const steps = page.getByRole("list", { name: "메서드 호출 순서" }).getByRole("button");
  const path = [
    /LoudGreeter.hello 진입/,
    /\dGreeter.hello 진입/,
    /Greeter.hello 종료 · LoudGreeter.hello 복귀/,
    /LoudGreeter.hello 종료/,
  ];
  await expect(steps).toHaveText([...path, ...path]);
  const frames = page
    .getByRole("list", { name: "호출 스택" })
    .getByRole("listitem")
    .locator("code");
  const calls = run.events.filter((e) => e.kind === "call" && e.name === "hello");
  for (const i of [0, 1]) {
    await steps.nth(4 * i).click();
    await expect(page.getByRole("slider")).toHaveValue(String(calls[2 * i]!.seq));
    await expect(frames.first()).toHaveText("LoudGreeter.hello");
    await steps.nth(4 * i + 1).click();
    await expect(page.getByRole("slider")).toHaveValue(String(calls[2 * i + 1]!.seq));
    await expect(frames).toHaveText(["Greeter.hello", "LoudGreeter.hello", "파일 최상위"]);
    await page.getByRole("tab", { name: "구조" }).click();
    await expect(
      view.getByRole("button", { name: "Greeter.hello · 2행", exact: true }),
    ).toContainText("현재");
    await steps.nth(4 * i + 2).click();
    await expect(steps.nth(4 * i + 2)).toHaveAttribute("aria-current", "step");
    await expect(frames).toHaveText(["LoudGreeter.hello", "파일 최상위"]);
    await page.getByRole("tab", { name: "구조" }).click();
    await expect(
      view.getByRole("button", { name: "LoudGreeter.hello · 6행", exact: true }),
    ).toContainText("현재");
  }
  await send(page, { ...idle, requestId: 2, record: { ...run, stale: true } });
  await expect(steps).toHaveCount(0);
  await expect(view.getByRole("button", { name: /재정의 비교/ })).toHaveCount(1);
  await page.getByRole("tab", { name: "실행 기록" }).click();
  await expect(steps).toHaveCount(0);
  expect(
    (await requests(page)).filter((m: { type: string }) => m.type === "startRecording"),
  ).toHaveLength(0);
});

test("keeps the override with no parent execution when super is omitted", async ({ page }) => {
  const run = await showExample(page, classExample.replace('super().hello() + "!"', '"반가워!"'));
  const view = page.getByRole("region", { name: "클래스 관계" });
  await expect(view.getByRole("group", { name: "LoudGreeter에서 Greeter 상속" })).toBeVisible();
  await expect(view).toContainText("Greeter 상속");
  await expect(view.getByRole("button", { name: /재정의 비교/ })).toHaveCount(1);
  await expect(view.getByRole("button", { name: /super/ })).toHaveCount(0);
  const steps = view.getByRole("list", { name: "메서드 호출 순서" }).getByRole("button");
  await expect(steps).toHaveCount(4);
  await expect(steps).toHaveText(Array(4).fill(/LoudGreeter.hello/));
  await send(page, {
    ...idle,
    requestId: 2,
    record: {
      ...run,
      runId: 2,
      events: run.events.slice(
        0,
        run.events.findIndex((e) => e.kind === "call" && e.name === "hello") + 1,
      ),
      outcome: { status: "timeout" },
    },
  });
  await expect(view).toContainText("여기까지 관측");
  await expect(steps).toHaveText([/LoudGreeter.hello 진입/]);
});

test("keeps the selected relation in view when the editor echoes its location", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 490 });
  const { nodes } = await observe(decoratorExample);
  await showSource(page, nodes);
  const link = page.getByRole("button", { name: "@A · 23행", exact: true });
  await link.focus();
  await page.keyboard.press("Enter");
  await expect(link).toBeInViewport();
  await send(page, {
    type: "highlight",
    schemaVersion: 1,
    requestId: 2,
    activeId: nodes.find((n) => n.label === "@A")!.nodeId,
    definitionIds: [],
  });
  await expect(link).toHaveAttribute("aria-current", "location");
  await expect(link).toBeInViewport();
  await expect(link).toBeFocused();
  await send(page, {
    type: "highlight",
    schemaVersion: 1,
    requestId: 3,
    activeId: nodes.at(-1)!.nodeId,
    definitionIds: [],
  });
  const last = page.getByRole("region", { name: "코드 구조" }).getByRole("button").last();
  await expect(last).toHaveAttribute("aria-current", "location");
  await expect(last).toBeInViewport();
});

test("pages long call paths by occurrence and follows the active step across boundaries", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 720 });
  const source = decoratorExample.replace(
    "value = fn(n)",
    "value = " + Array(13).fill("fn(n)").join(" + "),
  );
  const run = await showExample(page, source);
  const flow = page.getByRole("list", { name: "호출할 때" });
  const rows = flow.getByRole("button");
  await expect(rows).toHaveCount(10);
  const range = page.getByRole("group", { name: "호출할 때 묶음" }).getByRole("status");
  await expect(range).toHaveText("1–10 / 30");
  const next = page.getByRole("button", { name: "다음 10개" });
  const previous = page.getByRole("button", { name: "이전 10개" });
  await next.press("Enter");
  await expect(next).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(flow).toHaveAttribute("start", "21");
  await expect(previous).toBeFocused();
  await expect(range).toHaveText("21–30 / 30");
  await page.keyboard.press("Enter");
  await expect(previous).toBeFocused();
  await expect(flow).toHaveAttribute("start", "11");
  await rows.first().focus();
  await page.keyboard.press("End");
  await expect(rows.last()).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("slider")).toBeFocused();
  await expect(flow).toHaveAttribute("start", "11");
  await expect(rows.last()).toHaveAttribute("aria-current", "step");
  const ids = run.events.filter((e) => e.kind === "call" && e.name === "double");
  await expect(rows.last()).toContainText("#" + ids[8]!.callId + " ");
  await page.getByRole("slider").fill(String(ids[9]!.seq));
  await expect(flow).toHaveAttribute("start", "21");
  await expect(rows.first()).toHaveAttribute("aria-current", "step");
  await expect(rows.first()).toContainText("#" + ids[9]!.callId + " ");
  await previous.click();
  await expect(flow).toHaveAttribute("start", "11");
  await expect(rows.first()).toHaveAttribute("tabindex", "0");
  await send(page, { ...idle, requestId: 2, record: { ...run, runId: 2 } });
  await expect(flow).toHaveAttribute("start", "1");
});

for (const theme of ["light", "dark", "high-contrast"]) {
  test("keeps both diagrams readable by keyboard at 320px in " + theme, async ({ page }, info) => {
    await page.setViewportSize({ width: 320, height: 740 });
    await page.emulateMedia({
      colorScheme: theme === "light" ? "light" : "dark",
      forcedColors: theme === "high-contrast" ? "active" : "none",
      reducedMotion: "reduce",
    });
    const sample = decoratorExample + "\n" + classExample;
    await showExample(page, sample);
    const diagrams = page.getByRole("tabpanel", { name: "구조" });
    const decorator = diagrams.getByRole("region", { name: "데코레이터" });
    const classes = diagrams.getByRole("region", { name: "클래스 관계" });
    await expect(decorator).toBeVisible();
    const compare = classes.getByRole("button", { name: /재정의 비교/ });
    await compare.focus();
    await page.keyboard.press("Space");
    await expect(compare).toHaveAttribute("aria-pressed", "true");
    await expect(compare).toHaveCSS("outline-style", "solid");
    const steps = classes.getByRole("list", { name: "메서드 호출 순서" }).getByRole("button");
    await steps.first().focus();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("slider")).toBeFocused();
    const selected = page
      .getByRole("region", { name: "메서드 흐름" })
      .locator('[aria-current="step"]');
    await expect(selected).toContainText("현재");
    await expect(selected).toContainText("Greeter.hello 진입");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      320,
    );
    await page.getByRole("tab", { name: "구조" }).click();
    await expect(steps.nth(1)).toContainText("현재");
    await expect(classes.locator("[data-compare]")).toHaveCount(2);
    expect(await page.evaluate(() => matchMedia("(forced-colors: active)").matches)).toBe(
      theme === "high-contrast",
    );
    expect(await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches)).toBe(
      true,
    );
    await expect(decorator.getByRole("button", { name: /원본 double ·/ })).toHaveCount(1);
    await decorator.screenshot({ path: info.outputPath("decorators-" + theme + ".png") });
    await classes.screenshot({ path: info.outputPath("classes-" + theme + ".png") });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      320,
    );
    expect(await diagrams.evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0);
  });
}

test("does not label a generator that produced a value as uncalled", async ({ page }) => {
  const run = await showExample(
    page,
    "def tag(fn):\n    def wrap(): return fn()\n    return wrap\n@tag\ndef numbers(): yield 7\nprint(next(numbers()))\n",
  );
  expect(run.stdout).toBe("7\n");
  const view = page.getByRole("region", { name: "데코레이터", exact: true });
  await expect(view.getByRole("button", { name: "원본 numbers · 5행" })).toBeVisible();
  await expect(view).not.toContainText("0회");
  await expect(view).toContainText("원본 진입 횟수 확인 불가");
  await expect(view.getByRole("list", { name: "호출할 때" }).getByRole("button")).toHaveText([
    /tag 진입/,
    /tag 종료/,
  ]);
});

test("distinguishes decorated overrides by class and line in both tabs", async ({ page }) => {
  const source =
    "def tag(fn): return fn\nclass Parent:\n    @tag\n    def read(self): return 3\nclass Child(Parent):\n    @tag\n    def read(self): return super().read()\nprint(Child().read())\n";
  const run = await showExample(page, source);
  expect(run.stdout).toBe("3\n");
  const parent = page.getByRole("group", { name: "Parent.read · 4행" });
  const child = page.getByRole("group", { name: "Child.read · 7행" });
  await expect(child.getByRole("button", { name: "원본 Child.read · 7행" })).toContainText("1회");
  await expect(parent.getByRole("button", { name: "원본 Parent.read · 4행" })).toContainText("1회");
  const enter = child.getByRole("button", { name: /원본 Child.read 진입/ });
  await enter.focus();
  await page.keyboard.press("Enter");
  await expect(enter).toHaveAttribute("aria-current", "step");
  await expect(child).toContainText("Child.read");
  const childStep = page
    .getByRole("list", { name: "메서드 호출 순서" })
    .getByRole("button")
    .first();
  await expect(childStep).toHaveAttribute("aria-current", "step");
  await parent.getByRole("button", { name: /원본 Parent.read 진입/ }).click();
  const stack = page.getByRole("list", { name: "호출 스택" }).locator("code");
  await expect(stack).toHaveText(["Parent.read", "Child.read", "파일 최상위"]);
  await expect(parent.getByRole("list", { name: "정의할 때" }).getByRole("button")).toHaveCount(1);
});

test("wraps long names without hiding later decorators or losing the original", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 720 });
  const name = "함수".repeat(58);
  await showExample(
    page,
    "def identity(fn): return fn\n" +
      "@identity\n".repeat(6) +
      "def " +
      name +
      "(): return 1\n" +
      name +
      "()\n",
  );
  const group = page.getByRole("group", { name: name + " · 8행" });
  await expect(group.getByRole("button", { name: /^@identity/ })).toHaveCount(6);
  await expect(group.getByRole("button", { name: "원본 " + name + " · 8행" })).toContainText("1회");
  await group.getByRole("button", { name: "@identity · 7행" }).focus();
  await page.keyboard.press("Tab");
  await expect(group.getByRole("button", { name: "원본 " + name + " · 8행" })).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await group.getByRole("button", { name: /진입/ }).click();
  await expect(group.getByRole("button", { name: /진입/ })).toHaveAttribute("aria-current", "step");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test("only names the decorator that created a wrapper even when another returns it", async ({
  page,
}) => {
  await showExample(
    page,
    "def same(fn): return fn\ndef traced(fn):\n    def wrapped(): return fn()\n    return wrapped\n@same\n@traced\ndef work(): return 4\n",
  );
  const diagram = page.getByRole("group", { name: "work · 7행" });
  await expect(diagram.getByRole("button", { name: "@traced · 6행" })).toContainText("wrapped");
  await expect(diagram.getByRole("button", { name: "@same · 5행" })).not.toContainText("wrapped");
  await expect(diagram.getByRole("button", { name: "원본 work · 7행" })).toContainText("0회");
});

test("keeps calls made during decoration in the definition section", async ({ page }) => {
  await showExample(
    page,
    "def eager(fn):\n    fn()\n    return fn\n@eager\ndef work(): print(1)\n",
  );
  const group = page.getByRole("group", { name: "work · 5행" });
  await expect(group.getByRole("button", { name: "원본 work · 5행" })).toContainText("1회");
  await expect(group.getByRole("list", { name: "호출할 때" })).toHaveCount(0);
  const during = group.getByRole("list", { name: "정의할 때" }).getByRole("button");
  await expect(during).toHaveText([/eager 적용/, /원본 work 진입/, /원본 work 종료 · eager 복귀/]);
  await during.last().click();
  await expect(page.getByRole("list", { name: "호출 스택" }).locator("code")).toHaveText([
    "eager",
    "파일 최상위",
  ]);
  await expect(during.last()).toHaveAttribute("aria-current", "step");
});

test("retains both raw frames without assigning stacked copies to one layer", async ({ page }) => {
  await showExample(
    page,
    "def deco(fn):\n    def wrapped(): return fn()\n    return wrapped\n@deco\n@deco\ndef work(): pass\nwork()\n",
  );
  const group = page.getByRole("group", { name: "work · 6행" });
  await expect(group).toContainText("래퍼 연결 확인 불가");
  const layers = group.getByRole("button", { name: /^@deco/ });
  await expect(layers).toHaveCount(2);
  await expect(layers.first()).not.toContainText("wrapped");
  await expect(layers.last()).not.toContainText("wrapped");
  await expect(group.getByRole("button", { name: "원본 work · 6행" })).toContainText("1회");
  const steps = group.getByRole("list", { name: "호출할 때" }).getByRole("button");
  await expect(steps).toHaveText([/원본 work 진입/, /원본 work 종료/]);
  await steps.first().click();
  const frames = page.getByRole("list", { name: "호출 스택" }).locator("code");
  await expect(frames).toHaveText(["work", "wrapped", "wrapped", "파일 최상위"]);
});

test("moves the active layer from application to wrapper to original and back", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.emulateMedia({ colorScheme: "dark" });
  await showExample(page, decoratorExample);
  await page.getByRole("tab", { name: "실행 기록" }).click();
  const diagram = page.getByRole("region", { name: "데코레이터 흐름" });
  const active = diagram.locator("[data-active-layer]");
  await expect(active).toHaveCount(0);
  const applied = diagram.getByRole("list", { name: "정의할 때" }).getByRole("button");
  for (const [i, name] of ["@B", "@A"].entries()) {
    await applied.nth(i).click();
    await expect(active).toContainText(name);
    await expect(active).toContainText("적용 중");
  }
  const flow = diagram.getByRole("list", { name: "호출할 때" }).getByRole("button");
  for (const [i, name] of ["@A", "@B", "원본 double", "@B", "@A"].entries()) {
    await flow.nth(i).click();
    await expect(active).toHaveCount(1);
    await expect(active).toContainText(name);
    await expect(active).toContainText("실행 중");
  }
  await flow.last().click();
  await expect(active).toHaveCount(0);
  await flow.nth(1).click();
  await page.getByRole("tab", { name: "구조" }).click();
  const source = page.getByRole("region", { name: "데코레이터", exact: true });
  await expect(source.locator("[data-active-layer]")).toContainText(/@B.*inner/);
  await source.screenshot({ path: info.outputPath("layers.png") });
});

test("connects application, entry and exit steps in reading order even at 320px", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 320, height: 780 });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await showExample(page, decoratorExample);
  const view = page.getByRole("region", { name: "데코레이터", exact: true });
  const apply = view.getByRole("list", { name: "정의할 때" }).getByRole("button");
  await expect(apply).toHaveText([/B 적용/, /A 적용/]);
  const b = (await apply.first().boundingBox())!;
  const a = (await apply.last().boundingBox())!;
  expect(b.x + b.width).toBeLessThan(a.x);
  const flow = view.getByRole("list", { name: "호출할 때" });
  const buttons = flow.getByRole("button");
  await expect(buttons).toHaveCount(6);
  const points = await buttons.evaluateAll((buttons) => buttons.map((button) => {
    const { x, y } = button.getBoundingClientRect();
    return { x, y };
  }));
  const [outer, inner, original, exit, back, end] = points;
  expect(outer!.x).toBeLessThan(inner!.x);
  expect(inner!.x).toBeLessThan(original!.x);
  expect(original!.x).toBe(exit!.x);
  expect(outer!.x).toBe(end!.x);
  expect(inner!.x).toBe(back!.x);
  expect(exit!.y).toBeGreaterThan(original!.y);
  await expect(flow.locator("[data-next]")).toHaveCount(5);
  await expect(flow.locator('[data-next="down"]')).toContainText("원본 double 진입");
  await buttons.first().focus();
  for (let i = 1; i < 6; i++) {
    await page.keyboard.press("ArrowDown");
    await expect(buttons.nth(i)).toBeFocused();
  }
  await view.screenshot({ path: info.outputPath("path.png") });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.keyboard.press("Enter");
  await expect(page.locator(".step-summary")).toContainText("outer 종료");
});

test("connects the parent above the override and links the super expression independently", async ({
  page,
}) => {
  const { nodes } = await observe(classExample);
  await showSource(page, nodes);
  const view = page.getByRole("region", { name: "클래스 관계" });
  const edge = view.getByRole("group", { name: "LoudGreeter에서 Greeter 상속" });
  const call = edge.getByRole("button", { name: "super().hello() · 7행" });
  const parent = view.getByRole("button", { name: "Greeter.hello · 2행", exact: true });
  const child = view.getByRole("button", { name: "LoudGreeter.hello · 6행" });
  await expect(edge).toBeVisible();
  await expect(edge).toContainText("상속");
  await expect(call).toHaveAccessibleDescription("상위 구현 호출 구문");
  const [above, middle, below] = await Promise.all([parent, call, child].map((b) => b.boundingBox()));
  expect(above!.y).toBeLessThan(middle!.y);
  expect(middle!.y).toBeLessThan(below!.y);
  await call.press("Enter");
  expect((await requests(page)).at(-1)).toMatchObject({
    type: "selectNode",
    nodeId: nodes.find((n) => n.superMethod === "hello")!.nodeId,
  });
  await view.getByRole("button", { name: /재정의 비교/ }).click();
  await expect(edge).toContainText("2행과 6행 비교");
  await expect(parent).toHaveAccessibleDescription("부모 메서드");
  await expect(child).toHaveAccessibleDescription("자식 메서드");
});

test("uses the actual base across unrelated classes without pointing super at a different method", async ({
  page,
}) => {
  const { nodes } = await observe(
    "class Base:\n    def go(self): pass\nclass Other: pass\n" +
    "class Child(Base):\n    def go(self): return super().other()\n",
  );
  await showSource(page, nodes);
  const edge = page.getByRole("group", { name: "Child에서 Base 상속" });
  const base = edge.getByRole("button", { name: "상속 대상 Base · 1행" });
  await expect(base).toBeVisible();
  await expect(edge.getByRole("button", { name: /super/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "super().other() · 5행", exact: true })).toBeVisible();
  await base.press("Enter");
  expect((await requests(page)).at(-1)).toMatchObject({
    type: "selectDeclaration", nodeId: nodes[0]!.nodeId,
  });
});

test("branches construction sites from their own class and keeps each source link", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 320, height: 760 });
  await page.emulateMedia({ colorScheme: "dark" });
  const { nodes } = await observe(classExample + "base = Greeter()\n");
  await showSource(page, nodes);
  const view = page.getByRole("region", { name: "클래스 관계" });
  const parent = view.getByRole("region", { name: "인스턴스 생성 위치 · Greeter 1행" });
  const child = view.getByRole("region", { name: "인스턴스 생성 위치 · LoudGreeter 5행" });
  await expect(parent.getByRole("button")).toHaveAccessibleName("base = Greeter() · 12행");
  const both = child.getByRole("button");
  await expect(both).toHaveCount(2);
  await expect(both.first()).toHaveAccessibleName("first = LoudGreeter() · 9행");
  await expect(both.last()).toHaveAccessibleName("second = LoudGreeter() · 10행");
  const first = (await both.first().boundingBox())!;
  const second = (await both.last().boundingBox())!;
  expect(first.y).toBe(second.y);
  expect(first.x + first.width).toBeLessThan(second.x);
  expect((await parent.boundingBox())!.y).toBeLessThan((await child.boundingBox())!.y);
  await expect(view.getByRole("button", { name: "상속 대상 Greeter · 1행" })).toBeVisible();
  await both.last().press("Enter");
  expect((await requests(page)).at(-1)).toMatchObject({
    type: "selectNode", nodeId: nodes.find((node) => node.assignedTo === "second")!.nodeId,
  });
  await view.screenshot({ path: info.outputPath("instances.png") });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test("fits the current line and the complete two-layer path in a split editor", async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 760 });
  await page
    .locator("body")
    .evaluate((body) => body.style.setProperty("--vscode-editor-font-size", "16px"));
  await showExample(page, decoratorExample);
  const actions = page.getByRole("list", { name: "호출할 때" }).getByRole("button");
  await expect(actions).toHaveCount(6);
  await expect(page.getByRole("button", { name: "실행 및 기록" })).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("button", { name: "편집기에서 6행 선택" })).toBeInViewport({ ratio: 1 });
  await expect(actions.last()).toBeInViewport({ ratio: 1 });
});
