import { _electron, expect, test, type Locator, type Page } from "@playwright/test";
import { download, runVSCodeCommand } from "@vscode/test-electron";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { extensionWithProbe } from "./probe";
import { classExample, decoratorExample, doubleExample, scriptExample } from "../examples";

async function runCommand(page: Page, name = "Visyntax: Open Visualization") {
  const command = page.locator(".quick-input-widget input");
  // 옵션 이름에 단축키가 붙으면 쉼표로 구분된다. Save All 등은 선택하지 않는다.
  const row = page.locator(".quick-input-list").getByRole("option", {
    name: new RegExp(`^${name}(?:,|$)`),
  });
  // 새 프로필에서 확장 명령이 늦게 등록되면 팔레트 검색만 다시 열고 선택은 한 번만 한다.
  await expect(async () => {
    if (await command.isVisible()) {
      await page.keyboard.press("Escape");
      await expect(command).toBeHidden({ timeout: 1000 });
    }
    await page.keyboard.press("F1");
    await expect(command).toHaveValue(">", { timeout: 2000 });
    await command.fill(">" + name);
    await expect(row).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 18000 });
  await row.click();
}

async function changeLanguage(page: Page, name: string) {
  await runCommand(page, "Change Language Mode");
  const input = page.locator(".quick-input-widget input");
  await expect(input).toHaveValue("");
  await input.fill(name);
  await page
    .locator(".quick-input-list .monaco-list-row")
    .filter({ hasText: name })
    .first()
    .click();
  await expect(page.locator('[id="status.editor.mode"]')).toContainText(name);
}

async function openPanel(page: Page, fileName = "example.py") {
  page.setDefaultTimeout(7000);
  const fileTab = page.locator(`.tab[aria-label*="${fileName}"]`);
  await expect(fileTab).toBeVisible({ timeout: 15000 });
  await expect(page.locator(".monaco-editor.focused")).toBeVisible();
  await runCommand(page);
  const view = page.frameLocator('iframe[src^="vscode-webview:"]').frameLocator("#active-frame");
  const panel = page.getByRole("tab", { name: /Visyntax/ });
  await expect(panel).toHaveCount(1);
  await expect(view.locator("#root")).toBeAttached();
  return { view, panel, fileTab };
}

async function checkInvalidMessages(page: Page) {
  const { view, fileTab } = await openPanel(page);
  const select = view.getByRole("button", { name: "정상 요청" });
  await expect(select).toBeVisible();
  await fileTab.click();
  const status = page.locator('[id="status.editor.selection"]');
  await expect(status).toHaveText("Ln 1, Col 1");
  await select.click();
  await expect(status).toContainText("9 selected");
}

async function reopenPanel(page: Page) {
  const { view, panel, fileTab } = await openPanel(page);
  await expect(view.getByText("first = 1")).toBeVisible();
  const panelFrame = await view.owner().elementHandle();
  const previousFrame = await panelFrame.contentFrame();
  await Promise.all([
    page.waitForEvent("framedetached", (frame) => frame === previousFrame),
    runCommand(page, "Developer: Reload Webviews"),
  ]);
  await expect(view.getByText("first = 1")).toBeVisible();
  expect((await panel.boundingBox())!.x).toBeGreaterThan((await fileTab.boundingBox())!.x);
  await runCommand(page);
  await expect(page.locator(".quick-input-widget")).toBeHidden();
  await expect(panel).toHaveCount(1);
  await page.keyboard.press("ControlOrMeta+w");
  await expect(panel).toHaveCount(0);
  const status = page.locator('[id="status.editor.selection"]');
  await expect(status).toContainText("Ln 1,");
  await expect(page.locator(".monaco-editor.focused")).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await expect(status).toContainText("Ln 2,");
  await runCommand(page);
  await expect(panel).toHaveCount(1);
  await expect(view.getByText("second = first + 1")).toBeVisible();
  return { view, fileTab, status };
}

async function saveEdit(page: Page, fileTab: Locator, file: string, expected: string) {
  await expect(fileTab).toHaveClass(/dirty/);
  await expect(page.locator(".monaco-editor.focused")).toBeVisible();
  await runCommand(page, "File: Save");
  await expect(fileTab).not.toHaveClass(/dirty/);
  await expect.poll(() => readFile(file, "utf8")).toBe(expected);
}

async function checkPanel(page: Page, file: string, screenshot: string, restricted: boolean) {
  const { view, fileTab, status } = await reopenPanel(page);
  if (restricted) await expect(view.getByText(/제한 모드에서는 현재 줄만/)).toBeVisible();
  else await expect(view.getByText("이 파일에 정의나 호출식이 없습니다.")).toBeVisible();
  if (restricted) await expect(view.getByRole("button", { name: "실행 및 기록" })).toBeDisabled();
  const select = view.getByRole("button", { name: "편집기에서 2행 선택" });
  const body = view.locator("body");
  await body.evaluate((body) => {
    const requests: number[] = [];
    window.addEventListener("message", ({ data }) => {
      if (data.type === "location") requests.push(data.requestId);
    });
    Object.assign(body, { requests });
  });
  await page.screenshot({ path: screenshot });
  await select.click();
  await expect(status).toContainText("18 selected");
  await expect(view.getByText("2행 · 19열")).toBeVisible();
  expect(await body.evaluate((body) => Reflect.get(body, "requests"))).toHaveLength(1);

  await page.keyboard.press("ArrowUp");
  await expect(view.getByText("first = 1")).toBeVisible();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" + 2");
  await expect(view.getByText("first = 1 + 2")).toBeVisible();
  await saveEdit(page, fileTab, file, "first = 1 + 2\nsecond = first + 1\n");
  if (restricted) {
    for (const language of ["JavaScript", "TypeScript"]) {
      await changeLanguage(page, language);
      await expect(view.getByText(language + " · Node.js")).toBeVisible();
      await expect(view.getByText(/제한 모드에서는 현재 줄만/)).toBeVisible();
      await expect(view.getByText("first = 1 + 2")).toBeVisible();
      await expect(view.getByRole("region", { name: "코드 구조" })).toHaveCount(0);
      await expect(view.getByRole("button", { name: "실행 및 기록" })).toBeDisabled();
    }
  }
  await changeLanguage(page, "Plain Text");
  await expect(view.getByText("코드 파일을 열어 주세요")).toBeVisible();
  await changeLanguage(page, "Python");
  await expect(view.getByText("first = 1 + 2")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+n");
  await expect(view.getByText("코드 파일을 열어 주세요")).toBeVisible();
  await expect(view.getByRole("button", { name: /선택/ })).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+w");
  await expect(view.getByText("first = 1 + 2")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+w");
  await expect(view.getByText("코드 파일을 열어 주세요")).toBeVisible();
}

const example = doubleExample + 'open(__file__ + ".ran", "w").close()\n';

async function clickPanelLink(panel: Locator, editor: Locator, link: Locator) {
  await panel.click();
  await expect(editor).toHaveCount(0);
  // VS Code 1.100과 1.150은 250ms마다 Webview 초점 변화를 확인한다.
  // 전환 중 보낸 알림이 편집기의 선택 정보를 가리지 않도록 초점이 한 주기 유지된 뒤 한 번만 누른다.
  const focusLink = async () => {
    await link.focus();
    return link.evaluate(async (button) => {
      const start = performance.now();
      while (document.hasFocus() && document.activeElement === button) {
        if (performance.now() - start >= 250) return true;
        await new Promise<number>(requestAnimationFrame);
      }
      return false;
    });
  };
  await expect.poll(focusLink).toBe(true);
  await expect(link).toBeFocused();
  await link.click();
  await expect(editor).toBeVisible();
}

function scriptFixture(language: "javascript" | "typescript") {
  const marker = 'require("node:fs").writeFileSync(__filename + ".ran", "ran");\n';
  return (scriptExample(language) + marker).replaceAll("\n", "\r\n");
}

async function checkScript(
  page: Page,
  file: string,
  language: "javascript" | "typescript",
  screenshot: string,
) {
  const { view, panel, fileTab } = await openPanel(page, basename(file));
  const editor = page.locator(".monaco-editor.focused");
  const status = page.locator('[id="status.editor.selection"]');
  const languageName = language === "javascript" ? "JavaScript" : "TypeScript";
  const source = scriptFixture(language);
  const click = (button: Locator) => clickPanelLink(panel, editor, button);
  const button = (name: string | RegExp) => view.getByRole("button", { name, exact: true });
  await expect(view.getByText(languageName + " · Node.js")).toBeVisible();
  const definition = button("함수 double · 1행");
  const first = button("호출 double(n) · 6행");
  const second = button("호출 double(n + 1) · 7행");
  await expect(definition).toHaveCount(1);
  await expect(button("함수 total · 5행")).toBeVisible();
  await expect(button("실행 및 기록")).toBeEnabled();
  await expect(view.getByRole("tab", { name: "실행 기록" })).toBeVisible();
  const map = view.getByRole("region", { name: "호출과 정의" });
  const length = source.indexOf("\r\n");
  await checkLinks(page, panel, map, [
    ["그림 · double(n) 호출 위치 · 6행", "Ln 6, Col 26 (9 selected)"],
    ["그림 · double(n + 1) 호출 위치 · 7행", "Ln 7, Col 31 (13 selected)"],
    ["그림 · double 정의 후보 · 1행", `Ln 1, Col ${length + 1} (${length} selected)`],
  ]);
  await click(first);
  await expect(status).toContainText("Ln 6, Col 26 (9 selected)");
  await expect(first).toHaveAttribute("aria-current", "location");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowRight");
  await expect(second).toHaveAttribute("aria-current", "location");
  await expect(map.getByRole("button", { name: /7행/ })).toHaveAttribute("aria-current", "location");
  await click(second);
  await expect(status).toContainText("Ln 7, Col 31 (13 selected)");
  const jump = button(/정의로 이동.*double.*1행/);
  await expect(jump).toBeVisible();
  await page.screenshot({ path: screenshot });
  await click(jump);
  await expect(status).toContainText(`Ln 1, Col ${length + 1} (${length} selected)`);
  await expect(definition).toHaveAttribute("aria-current", "location");

  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.insertText("double(");
  await expect(view.getByText("문법 오류 · 13행 8열")).toBeVisible();
  await expect(first).toHaveCount(0);
  await click(button("오류 위치로 이동"));
  await expect(status).toHaveText("Ln 13, Col 8");
  await page.keyboard.insertText("4);");
  const added = button("호출 double(4) · 13행");
  await expect(added).toBeVisible();
  await expect(button("실행 및 기록")).toBeDisabled();
  expect(await readFile(file, "utf8")).toBe(source);
  await saveEdit(page, fileTab, file, source + "double(4);");
  await expect(added).toBeVisible();

  const line = 'const label = "한😀"; double(1); double(1);';
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.insertText("\r\n" + line + "\r\ntotal(\r\n  double(2)\r\n);");
  const repeated = button(/호출 double\(1\) · 14행/);
  await expect(repeated).toHaveCount(2);
  const column = line.lastIndexOf("double") + 1;
  const right = button("호출 double(1) · 14행 " + column + "열");
  await click(right);
  await expect(right).toHaveAttribute("aria-current", "location");
  await page.keyboard.insertText("20");
  const left = button("호출 double(1) · 14행");
  await click(left);
  await page.keyboard.insertText("10");
  const multiline = button("호출 total( double(2) ) · 15행");
  await click(multiline);
  await expect(multiline).toHaveAttribute("aria-current", "location");
  await page.keyboard.insertText("14");
  const replaced = source + 'double(4);\r\nconst label = "한😀"; 10; 20;\r\n14;';
  await saveEdit(page, fileTab, file, replaced);

  const target = "twice = (x) => x * 2";
  const pair = "const plus = (x) => x + 1, " + target + ";";
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.insertText("\r\n" + pair + "\r\ntwice(3);");
  await click(button("호출 twice(3) · 17행"));
  await click(button(/정의로 이동.*twice.*16행/));
  await expect(status).toContainText(`Ln 16, Col ${pair.length} (${target.length} selected)`);
  await expect(button("함수 twice · 16행")).toHaveAttribute("aria-current", "location");
  await saveEdit(page, fileTab, file, replaced + "\r\n" + pair + "\r\ntwice(3);");
  await expect(readFile(file + ".ran")).rejects.toHaveProperty("code", "ENOENT");
}

async function checkStructure(page: Page, file: string, screenshot: string) {
  const { view, panel, fileTab } = await openPanel(page);
  const status = page.locator('[id="status.editor.selection"]');
  const structureTab = view.getByRole("tab", { name: "구조" });
  const focusPanelGroup = async () => {
    // Webview 내부의 초점만 옮기면 VS Code는 아직 이전 편집기 그룹을 가리킬 수 있다.
    await page.keyboard.press("ControlOrMeta+2");
    await expect(status).toHaveCount(0);
    await expect.poll(() => structureTab.evaluate(() => document.hasFocus())).toBe(true);
  };
  const definition = view.getByRole("button", { name: "함수 double · 1행" });
  const total = view.getByRole("button", { name: "함수 total · 4행" });
  const first = view.getByRole("button", { name: "호출 double(n) · 5행" });
  const second = view.getByRole("button", { name: "호출 double(n + 1) · 6행" });
  await expect(definition).toBeVisible();
  await expect(total).toBeVisible();
  const map = view.getByRole("region", { name: "호출과 정의" });
  await checkLinks(page, panel, map, [
    ["그림 · double(n) 호출 위치 · 5행", "Ln 5, Col 22 (9 selected)"],
    ["그림 · double(n + 1) 호출 위치 · 6행", "Ln 6, Col 27 (13 selected)"],
    ["그림 · double 정의 후보 · 1행", "Ln 1, Col 15 (14 selected)"],
  ]);
  await clickPanelLink(panel, page.locator(".monaco-editor.focused"), first);
  await expect(status).toContainText("Ln 5, Col 22 (9 selected)");
  await expect(first).toHaveAttribute("aria-current", "location");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowRight");
  await expect(second).toHaveAttribute("aria-current", "location");
  await expect(map.getByRole("button", { name: /6행/ })).toHaveAttribute("aria-current", "location");
  await second.click();
  await expect(status).toContainText("Ln 6, Col 27 (13 selected)");
  const jump = view.getByRole("button", { name: /정의로 이동.*double.*1행/ });
  await expect(jump).toBeVisible();
  await page.screenshot({ path: screenshot });
  await jump.click();
  await expect(status).toContainText("Ln 1, Col 15 (14 selected)");
  await expect(definition).toHaveAttribute("aria-current", "location");

  await focusPanelGroup();
  await structureTab.focus();
  await page.keyboard.press("Tab");
  await expect(view.getByRole("button", { name: "편집기에서 1행 선택" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(map.getByRole("button", { name: /double 정의 후보/ })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(definition).toBeFocused();
  for (const node of [total, first, second]) {
    await page.keyboard.press("ArrowDown");
    await expect(node).toBeFocused();
  }
  await expect(status, "Enter를 누르기 전에 패널 그룹이 활성화돼야 합니다").toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(status).toContainText("Ln 6, Col 27 (13 selected)");
  await expect(second).toHaveAttribute("aria-current", "location");
  await expect(page.locator(".monaco-editor.focused")).toBeVisible();
  // 옆 편집기 그룹으로 돌아간 뒤 Tab을 누르면 선택한 호출의 정의 후보로 이어진다.
  await focusPanelGroup();
  await page.keyboard.press("Tab");
  await expect(jump).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(status).toContainText("Ln 1, Col 15 (14 selected)");
  await expect(definition).toHaveAttribute("aria-current", "location");

  await definition.click();
  await expect(status).toContainText("Ln 2, Col 17 (31 selected)");
  await page.keyboard.press("ArrowLeft");
  await expect(status).toHaveText("Ln 1, Col 1");

  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.insertText("double(");
  await expect(view.getByText(/문법 오류 · 11행/)).toBeVisible();
  await expect(view.getByRole("button", { name: "실행 및 기록" })).toBeDisabled();
  await expect(view.getByText(/괄호의 짝/)).toBeVisible();
  await expect(first).toHaveCount(0);
  await view.getByRole("button", { name: "오류 위치로 이동" }).click();
  await expect(status).toHaveText("Ln 11, Col 7");
  await page.keyboard.press("End");
  await page.keyboard.insertText("4)");
  const added = view.getByRole("button", { name: "호출 double(4) · 11행" });
  await expect(added).toBeVisible();
  expect(await readFile(file, "utf8")).toBe(example);
  await expect(view.getByRole("button", { name: "실행 및 기록" })).toBeDisabled();
  await saveEdit(page, fileTab, file, example + "double(4)");
  await expect(view.getByRole("button", { name: "실행 및 기록" })).toBeEnabled();
  await expect(added).toBeVisible();
  await expect(readFile(file + ".ran")).rejects.toHaveProperty("code", "ENOENT");

  await approveRun(page, view.getByRole("button", { name: "실행 및 기록" }));
  await expect(view.getByRole("heading", { name: "기록 완료" })).toBeVisible();
  const calls = view.getByRole("list", { name: "관측한 호출" });
  await expect(calls.getByRole("button", { name: /double/ })).toHaveCount(3);
  const output = view.getByRole("region", { name: "표준 출력" }).locator("pre");
  expect(await output.textContent()).toBe("14\n");
  expect(await readFile(file + ".ran", "utf8")).toBe("");
}

const unicodeExample =
  'print("한😀", double(3), double(3))\r\nprint("한😀", double(\r\n    "😀"\r\n))\r\n';

async function checkUnicodeRanges(page: Page, file: string) {
  const { view, fileTab } = await openPanel(page);
  const second = view.getByRole("button", { name: "호출 double(3) · 1행 25열" });
  const first = view.getByRole("button", { name: "호출 double(3) · 1행 14열" });
  await expect(first).toBeVisible();
  await second.click();
  await expect(second).toHaveAttribute("aria-current", "location");
  await page.keyboard.insertText("42");
  const remaining = view.getByRole("button", { name: "호출 double(3) · 1행", exact: true });
  await remaining.click();
  await expect(remaining).toHaveAttribute("aria-current", "location");
  await page.keyboard.insertText("10");
  await expect(
    view.getByRole("button", { name: '호출 print("한😀", 10, 42) · 1행' }),
  ).toBeVisible();
  const multiline = view.getByRole("button", { name: "호출 double(… · 2행" });
  await multiline.click();
  await expect(multiline).toHaveAttribute("aria-current", "location");
  await page.keyboard.insertText("21");
  await saveEdit(page, fileTab, file, 'print("한😀", 10, 42)\r\nprint("한😀", 21)\r\n');
}

const python = process.platform === "win32" ? "python" : "python3";

function interpreterPath() {
  return execFileSync(python, ["-I", "-S", "-c", "import sys; print(sys.executable)"], {
    encoding: "utf8",
  }).trim();
}

const runMarker = 'with open(__file__ + ".ran", "a") as log:\n    log.write("run\\n")\n';
const recordingExample = doubleExample + runMarker;

async function approveRun(page: Page, run: Locator) {
  await run.click();
  await page.locator(".monaco-dialog-box").getByText("이번만 실행", { exact: true }).click();
}

async function checkRecording(page: Page, file: string, screenshot: string) {
  const { view, fileTab } = await openPanel(page);
  const run = view.getByRole("button", { name: "실행 및 기록" });
  const dialog = page.locator(".monaco-dialog-box");
  const marker = file + ".ran";
  const executable = interpreterPath();
  await expect(run).toBeEnabled();
  await expect(readFile(marker)).rejects.toHaveProperty("code", "ENOENT");
  await run.click();
  await expect(dialog).toBeVisible();
  for (const text of [file, executable, "작업 폴더  " + dirname(file), "파일", "네트워크"]) {
    await expect(dialog).toContainText(text);
  }
  await page.keyboard.press("Escape");
  await expect(view.getByText(/실행을 취소/)).toBeVisible();
  await expect(readFile(marker)).rejects.toHaveProperty("code", "ENOENT");
  await approveRun(page, run);
  await expect(view.getByRole("heading", { name: "기록 완료" })).toBeVisible();
  expect(await readFile(marker, "utf8")).toBe("run\n");
  const output = view.getByRole("region", { name: "표준 출력" }).locator("pre");
  expect(await output.textContent()).toBe("14\n");
  const calls = view.getByRole("list", { name: "관측한 호출" }).getByRole("listitem");
  await expect(calls.nth(2)).toContainText(/#3.*double.*부모 #2 total · 직전 5행/);
  await expect(calls.nth(3)).toContainText(/#4.*double.*부모 #2 total · 직전 6행/);
  await page.screenshot({ path: screenshot });

  const waitLine = "time.sleep(8)";
  const delay = "import time\n" + waitLine;
  await fileTab.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.insertText(delay);
  const stale = view.getByText("오래된 기록", { exact: true });
  await expect(stale).toBeVisible();
  await expect(run).toBeDisabled();
  await saveEdit(page, fileTab, file, recordingExample + delay);
  await expect(run).toBeEnabled();
  expect(await output.textContent()).toBe("14\n");
  expect(await readFile(marker, "utf8")).toBe("run\n");

  await approveRun(page, run);
  await expect.poll(() => readFile(marker, "utf8")).toBe("run\nrun\n");
  await view.getByRole("button", { name: "실행 중단" }).click();
  await expect(view.getByRole("heading", { name: "부분 기록" })).toBeVisible();
  await expect(view.getByText(/사용자가 중단/)).toBeVisible();
  await expect(view.getByText(/여기까지 관측.*13행/)).toBeVisible();
  await expect(stale).toHaveCount(0);
  expect(await output.textContent()).toBe("14\n");

  await fileTab.click();
  await expect(page.locator(".monaco-editor.focused")).toBeVisible();
  const status = page.locator('[id="status.editor.selection"]');
  await page.keyboard.press("ControlOrMeta+End");
  await expect(status).toContainText("Ln 13, Col " + (waitLine.length + 1));
  await page.keyboard.press("Shift+Home");
  await expect(status).toContainText(waitLine.length + " selected");
  await page.keyboard.press("Shift+ArrowUp");
  await expect(status).toContainText(delay.length + " selected");
  await page.keyboard.press("Backspace");
  await saveEdit(page, fileTab, file, recordingExample);
  await approveRun(page, run);
  await expect(view.getByRole("heading", { name: "기록 완료" })).toBeVisible();
  await expect(stale).toHaveCount(0);
  expect(await readFile(marker, "utf8")).toBe("run\nrun\nrun\n");
}

const divideExample = 'print("before")\nprint(14 // 0)\n';

async function checkRecovery(page: Page, file: string) {
  const { view, fileTab } = await openPanel(page);
  const run = view.getByRole("button", { name: "실행 및 기록" });
  const partial = view.getByRole("heading", { name: "부분 기록" });
  const stale = view.getByText("오래된 기록", { exact: true });
  const output = view.getByRole("region", { name: "표준 출력" });
  const error = view.getByRole("region", { name: "표준 오류" });
  async function editAndRecord(source: string) {
    await fileTab.click();
    await expect(page.locator(".monaco-editor.focused")).toBeVisible();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.insertText(source);
    await expect(stale).toBeVisible();
    await expect(run).toBeDisabled();
    await saveEdit(page, fileTab, file, source);
    await expect(run).toBeEnabled();
    await expect(stale).toBeVisible();
    await approveRun(page, run);
    await expect(stale).toHaveCount(0);
  }
  async function expectRecovery(expected: string) {
    await expect(view.getByRole("heading", { name: "기록 완료" })).toBeVisible();
    await expect(partial).toHaveCount(0);
    expect(await output.locator("pre").textContent()).toBe(expected);
    await expect(error).toContainText("출력 없음");
  }

  await approveRun(page, run);
  await expect(partial).toBeVisible();
  await expect(view.getByText("ZeroDivisionError · 2행", { exact: true })).toBeVisible();
  await expect(view.getByText(/표준 오류를 확인하고 코드를 수정/)).toBeVisible();
  await expect(view.getByText(/여기까지 관측.*2행/)).toBeVisible();
  expect(await output.locator("pre").textContent()).toBe("before\n");
  await expect(error).toContainText("ZeroDivisionError");
  await editAndRecord(divideExample.replace("// 0", "// 1"));
  await expectRecovery("before\n14\n");

  await editAndRecord("while True:\n    pass\n");
  await expect(partial).toBeVisible();
  await expect(view.getByText(/이벤트 10,000개.*반복 횟수를 줄여/)).toBeVisible();
  await expect(view.getByText(/여기까지 관측.*10,000단계/)).toBeVisible();
  const slider = view.getByRole("slider", { name: "재생 단계" });
  await slider.press("End");
  await expect(slider).toHaveValue("10000");
  await editAndRecord("for n in range(2):\n    print(n)\n");
  await expectRecovery("0\n1\n");
}

async function checkReplacement(page: Page, file: string) {
  const { view } = await openPanel(page);
  const run = view.getByRole("button", { name: "실행 및 기록" });
  const confirm = page.locator(".monaco-dialog-box").getByText("이번만 실행", { exact: true });
  async function replace() {
    await writeFile(file + ".new", recordingExample);
    await rename(file + ".new", file);
  }
  await run.click();
  await expect(confirm).toBeVisible();
  await replace();
  await confirm.click();
  await expect(view.getByText(/저장본이 바뀌었습니다/)).toBeVisible();
  await expect(readFile(file + ".ran")).rejects.toHaveProperty("code", "ENOENT");
  await run.click();
  await confirm.click();
  await expect(view.getByRole("heading", { name: "기록 완료" })).toBeVisible();
  await replace();
  await expect(view.getByText("오래된 기록", { exact: true })).toBeVisible();
  expect(await readFile(file + ".ran", "utf8")).toBe("run\n");
}

async function markedLines(page: Page) {
  // 커서 줄과 구별해 편집기의 왼쪽 테두리가 실제로 그려진 줄 번호를 읽는다.
  return page.locator(".monaco-editor").evaluateAll((editors) =>
    editors.flatMap((editor) => {
      const numbers = Array.from(editor.querySelectorAll(".line-numbers"));
      return Array.from(editor.querySelectorAll(".view-overlays .cdr"))
        .filter((mark) => getComputedStyle(mark).borderLeftWidth === "3px")
        .map(
          (mark) =>
            numbers.find(
              (cell) => cell.getBoundingClientRect().top === mark.getBoundingClientRect().top,
            )?.textContent,
        );
    }),
  );
}

function scriptRecording(language: "javascript" | "typescript") {
  return scriptExample(language) + 'require("node:fs").appendFileSync(__filename + ".ran", "1");\n';
}

async function checkScriptPlayback(page: Page, file: string, screenshot: string) {
  const { view, fileTab } = await openPanel(page, basename(file));
  const run = view.getByRole("button", { name: "실행 및 기록" });
  const dialog = page.locator(".monaco-dialog-box");
  const marker = file + ".ran";
  const typescript = file.endsWith(".ts");
  const language = typescript ? "TypeScript" : "JavaScript";
  const lines = scriptExample(typescript ? "typescript" : "javascript").split("\n");
  await expect(run).toBeEnabled();
  await run.press("Enter");
  for (const text of [language, file, "Node.js  " + process.execPath, "작업 폴더  " + dirname(file)])
    await expect(dialog).toContainText(text);
  await page.keyboard.press("Escape");
  await expect(view.getByText(/실행을 취소/)).toBeVisible();
  await expect(readFile(marker)).rejects.toHaveProperty("code", "ENOENT");
  await approveRun(page, run);
  await expect(view.getByRole("heading", { name: "기록 완료" })).toBeVisible();
  expect(await readFile(marker, "utf8")).toBe("1");
  expect(await view.getByRole("region", { name: "표준 출력" }).locator("pre").textContent()).toBe("14\n");
  const player = view.getByRole("region", { name: "기록 재생" });
  const slider = player.getByRole("slider");
  const arrows = player.getByRole("region", { name: "호출과 복귀" });
  const current = player.getByRole("list", { name: "호출 스택" }).getByRole("listitem").first();
  const preview = player.locator("pre");
  const jump = player.getByRole("button", { name: "현재 단계로 이동" });
  await expect(slider).toHaveValue("0");
  for (const [id, line] of [[3, 6], [4, 7]] as const) {
    const entry = arrows.getByRole("button", {
      name: new RegExp(line + "행에서 double #" + id + " 진입"),
    });
    const exit = arrows.getByRole("button", {
      name: new RegExp("double #" + id + " 종료.*" + line + "행 복귀"),
    });
    await entry.press("Enter");
    await expect(entry).toHaveAttribute("aria-current", "step");
    await expect(current).toContainText(new RegExp("#" + id + ".*double"));
    await expect(preview).toHaveText(lines[0]!);
    await expect.poll(() => markedLines(page)).toEqual(["1"]);
    await slider.press("ArrowRight");
    await expect(preview).toHaveText("return n * 2;");
    await expect.poll(() => markedLines(page)).toEqual(["2"]);
    await slider.press("ArrowRight");
    await expect(exit).toHaveAttribute("aria-current", "step");
    await expect(current).toContainText(/#2.*total/);
    await expect(slider).toBeFocused();
    await expect(preview).toHaveText(lines[line - 1]!.trim());
    await expect.poll(() => markedLines(page)).toEqual([String(line)]);
  }
  await player.scrollIntoViewIfNeeded();
  await page.screenshot({ path: screenshot });
  await jump.click();
  const editor = page.locator(".monaco-editor.focused");
  await expect(editor).toBeVisible();
  const width = lines[6]!.length;
  await expect(page.locator('[id="status.editor.selection"]')).toContainText(
    `Ln 7, Col ${width + 1} (${width} selected)`,
  );
  await slider.press("Home");
  await expect.poll(() => markedLines(page)).toEqual([]);
  await player.getByRole("button", { name: "재생", exact: true }).click();
  await expect(preview).toBeVisible();
  await player.getByRole("button", { name: "일시정지" }).click();
  await fileTab.click();
  await expect(editor).toBeVisible();
  if (typescript) {
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.insertText("// 수정");
    await expect(run).toBeDisabled();
    await saveEdit(page, fileTab, file, scriptRecording("typescript") + "// 수정");
  } else {
    await changeLanguage(page, "TypeScript");
    await expect(view.getByText("TypeScript · Node.js")).toBeVisible();
    await view.getByRole("tab", { name: "실행 기록" }).click();
  }
  await expect(view.getByText("오래된 기록", { exact: true })).toBeVisible();
  await expect.poll(() => markedLines(page)).toEqual([]);
  await expect(arrows).toHaveCount(0);
  await expect(jump).toHaveCount(0);
  expect(await readFile(marker, "utf8")).toBe("1");
}

async function checkScriptRecovery(page: Page, file: string, profile: string) {
  const { view, fileTab } = await openPanel(page, basename(file));
  const run = view.getByRole("button", { name: "실행 및 기록" });
  const confirm = page.locator(".monaco-dialog-box").getByText("이번만 실행", { exact: true });
  const partial = view.getByRole("heading", { name: "부분 기록" });
  const marker = file + ".ran";
  const path = join(profile, "User", "settings.json");
  const settings = JSON.parse(await readFile(path, "utf8"));
  async function setNode(executable: string) {
    settings["visyntax.nodePath"] = executable;
    await writeFile(path, JSON.stringify(settings));
  }

  await expect(view.getByText(/visyntax\.nodePath/)).toBeVisible();
  await expect(run).toBeDisabled();
  await expect(view.getByRole("button", { name: "함수 double · 1행" })).toBeVisible();
  await setNode(process.execPath);
  await expect(run).toBeEnabled();
  await run.click();
  await expect(confirm).toBeVisible();
  await setNode(join(profile, "missing-node"));
  await expect(view.locator(".run-info")).toContainText("바뀌었습니다");
  await confirm.click();
  await expect(run).toBeDisabled();
  await expect(view.getByText(/저장본이 바뀌었습니다/)).toBeVisible();
  await expect(readFile(marker)).rejects.toHaveProperty("code", "ENOENT");
  await setNode(process.execPath);
  await expect(run).toBeEnabled();
  await approveRun(page, run);
  await expect(view.getByRole("heading", { name: "실행 전 중단" })).toBeVisible();
  await expect(view.getByText(/타입을 지우는/)).toBeVisible();
  await expect(view.getByText("관측한 단계가 없습니다.")).toBeVisible();
  await expect(readFile(marker)).rejects.toHaveProperty("code", "ENOENT");

  async function changeAndRun(next: string) {
    await fileTab.click();
    await expect(page.locator(".monaco-editor.focused")).toBeVisible();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.insertText(next);
    await expect(run).toBeDisabled();
    await saveEdit(page, fileTab, file, next);
    await expect(run).toBeEnabled();
    await approveRun(page, run);
  }

  await changeAndRun("function fail(): never {\n  throw new Error('실패');\n}\nfail();\n");
  await expect(partial).toBeVisible();
  await expect(view.getByText("Error · 2행", { exact: true })).toBeVisible();
  await expect(view.getByRole("region", { name: "표준 오류" }).locator("pre")).toHaveText("Error: 실패");
  const trace = view.getByRole("region", { name: "호출과 복귀" });
  await expect(trace.getByRole("button", { name: /fail #2 진입/ })).toBeVisible();

  await changeAndRun('require("node:fs").appendFileSync(__filename + ".ran", "0");\nwhile (true) {}\n');
  await expect.poll(() => readFile(marker, "utf8").catch(() => "")).toBe("0");
  await view.getByRole("button", { name: "실행 중단" }).click();
  await expect(partial).toBeVisible();
  await expect(view.getByText(/사용자가 중단/)).toBeVisible();
  await expect(view.getByRole("slider", { name: "재생 단계" })).toBeVisible();
  await changeAndRun(scriptRecording("typescript"));
  await expect(view.getByRole("heading", { name: "기록 완료" })).toBeVisible();
  await expect(view.getByRole("region", { name: "표준 출력" }).locator("pre")).toHaveText("14");
  expect(await readFile(marker, "utf8")).toBe("01");
}

async function checkLanguageChange(page: Page, file: string, screenshot: string) {
  const { view, fileTab } = await openPanel(page);
  const run = view.getByRole("button", { name: "실행 및 기록" });
  const definition = view.getByRole("button", { name: "함수 double · 1행" });
  const editor = page.locator(".monaco-editor.focused");
  const marker = file + ".ran";
  async function play() {
    await approveRun(page, run);
    await expect(view.getByRole("heading", { name: "기록 완료" })).toBeVisible();
    const calls = view.getByRole("list", { name: "관측한 호출" }).getByRole("button");
    await calls.nth(2).click();
    await expect(view.getByRole("list", { name: "호출 스택" })).toContainText(/#3.*double/);
    await expect.poll(() => markedLines(page)).toEqual(["1"]);
  }

  await play();
  await fileTab.click();
  await expect(editor).toBeVisible();
  await changeLanguage(page, "JavaScript");
  await expect(view.getByText("JavaScript · Node.js")).toBeVisible();
  await expect.poll(() => markedLines(page)).toEqual([]);
  await expect(run).toBeDisabled();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText(scriptExample("javascript"));
  await expect(definition).toBeVisible();
  await expect(definition).not.toContainText("현재");
  await expect(view.getByRole("tab", { name: "실행 기록" })).toBeVisible();
  await changeLanguage(page, "TypeScript");
  await expect(view.getByText("TypeScript · Node.js")).toBeVisible();
  await expect(definition).toBeVisible();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText([
    "class Greeter {",
    '  hello() { return "안녕"; }',
    "}",
    "class LoudGreeter extends Greeter {",
    '  hello(): string { return super.hello() + "!"; }',
    "}",
    "const first = new LoudGreeter();",
    "console.log(first.hello());",
  ].join("\n"));
  const diagram = view.getByRole("region", { name: "클래스 관계" });
  await expect(diagram).toContainText("Greeter 상속");
  await expect(diagram).toContainText("예상 타입 LoudGreeter");
  await expect(diagram).toContainText("super.hello()");
  await expect(diagram).not.toContainText("기록");
  const compare = diagram.getByRole("button", { name: /재정의 비교/ });
  await compare.click();
  await expect(compare).toHaveAttribute("aria-pressed", "true");
  await page.screenshot({ path: screenshot });
  await expect(run).toBeDisabled();
  await fileTab.click();
  await expect(editor).toBeVisible();
  await runCommand(page, "File: Revert File");
  await expect(fileTab).not.toHaveClass(/dirty/);
  await changeLanguage(page, "Python");
  await expect(view.getByRole("tab", { name: "구조", selected: true })).toBeVisible();
  await expect(run).toBeEnabled();
  await expect.poll(() => markedLines(page)).toEqual([]);
  expect(await readFile(marker, "utf8")).toBe("run\n");
  await play();
  expect(await readFile(marker, "utf8")).toBe("run\nrun\n");
}

async function checkPlayback(page: Page, file: string, screenshot: string) {
  const { view, fileTab } = await openPanel(page);
  const run = view.getByRole("button", { name: "실행 및 기록" });
  const stale = view.getByText("오래된 기록", { exact: true });
  const player = view.getByRole("region", { name: "기록 재생" });
  const slider = player.getByRole("slider");
  const editor = page.locator(".monaco-editor.focused");
  const status = page.locator('[id="status.editor.selection"]');
  const play = player.getByRole("button", { name: "재생", exact: true });
  const jump = player.getByRole("button", { name: "현재 단계로 이동" });
  const current = player.getByRole("list", { name: "호출 스택" }).getByRole("listitem").first();
  const calls = view.getByRole("list", { name: "관측한 호출" }).getByRole("button");
  const preview = player.locator("pre");
  const output = view.getByRole("region", { name: "표준 출력" }).locator("pre");
  const marker = file + ".ran";
  async function record() {
    await approveRun(page, run);
    await expect(view.getByRole("heading", { name: "기록 완료" })).toBeVisible();
    await expect(slider).toHaveValue("0");
  }

  await record();
  const end = Number(await slider.getAttribute("max"));
  for (const name of ["이전", "정지", "다음", "재생"]) {
    const fromStart = name === "이전" || name === "정지";
    await slider.press(fromStart ? "Home" : "End");
    await slider.press(fromStart ? "ArrowRight" : "ArrowLeft");
    const button = player.getByRole("button", { name, exact: true });
    await button.press("Space");
    await expect(slider).toHaveValue(fromStart ? "0" : String(end));
    await expect(button).toBeDisabled();
    await expect(slider).toBeFocused();
    // 대상에 다시 초점을 주지 않고 실제 키 입력이 이어지는지 확인한다.
    await page.keyboard.press(fromStart ? "ArrowRight" : "ArrowLeft");
    await expect(slider).toHaveValue(fromStart ? "1" : String(end - 1));
  }
  const arrows = player.getByRole("region", { name: "호출과 복귀" });
  for (const id of [3, 4]) {
    const line = id === 3 ? "5" : "6";
    const entry = arrows.getByRole("button", {
      name: new RegExp(line + "행에서 double #" + id + " 진입"),
    });
    const exit = arrows.getByRole("button", {
      name: new RegExp("double #" + id + " 종료.*" + line + "행 복귀"),
    });
    await calls.nth(id - 1).click();
    await expect(entry).toHaveAttribute("aria-current", "step");
    await expect(current).toContainText(new RegExp("현재.*#" + id + ".*double"));
    await expect(preview).toHaveText("def double(n):");
    await expect.poll(() => markedLines(page)).toEqual(["1"]);
    await expect(slider).toBeFocused();
    await slider.press("ArrowRight");
    await expect(preview).toHaveText("return n * 2");
    await expect(entry).toHaveAttribute("aria-current", "true");
    await slider.press("ArrowRight");
    await expect(current).toContainText(/현재.*#2.*total/);
    await expect(preview).toHaveText(id === 3 ? "first = double(n)" : "second = double(n + 1)");
    await expect.poll(() => markedLines(page)).toEqual([line]);
    await expect(slider).toBeFocused();
    await expect(exit).toHaveAttribute("aria-current", "step");
    await entry.click();
    await expect.poll(() => markedLines(page)).toEqual(["1"]);
    await expect(current).toContainText(new RegExp("#" + id + ".*double"));
    await expect(slider).toBeFocused();
    await exit.press("Enter");
    await expect.poll(() => markedLines(page)).toEqual([line]);
    await expect(current).toContainText(/현재.*#2.*total/);
    await expect(slider).toBeFocused();
  }
  await player.scrollIntoViewIfNeeded();
  await page.screenshot({ path: screenshot });
  await jump.click();
  await expect(editor).toBeVisible();
  await expect(status).toContainText("Ln 6, Col 27 (26 selected)");
  await page.keyboard.press("ControlOrMeta+Home");
  await expect(status).toHaveText("Ln 1, Col 1");
  await player.getByRole("button", { name: "정지", exact: true }).click();
  await expect(slider).toHaveValue("0");
  await expect.poll(() => markedLines(page)).toEqual([]);
  await player.getByRole("combobox").selectOption("2");
  await play.click();
  await expect(preview).toBeVisible();
  await expect(player.getByRole("button", { name: "일시정지" })).toBeFocused();
  await fileTab.click();
  await expect(editor).toBeVisible();
  await expect(status).toHaveText("Ln 1, Col 1");
  const prefix = "# 한 줄 추가\n";
  await page.keyboard.insertText(prefix);
  await expect(stale).toBeVisible();
  await expect(play).toBeDisabled();
  await expect.poll(() => markedLines(page)).toEqual([]);
  await expect(arrows).toHaveCount(0);
  await saveEdit(page, fileTab, file, prefix + recordingExample);
  await calls.nth(2).click();
  await expect(current).toContainText(/현재.*#3.*double/);
  await expect(jump).toHaveCount(0);
  await expect(preview).toHaveCount(0);
  await expect.poll(() => markedLines(page)).toEqual([]);
  expect(await output.textContent()).toBe("14\n");
  expect(await readFile(marker, "utf8")).toBe("run\n");

  await record();
  await expect(stale).toHaveCount(0);
  await calls.nth(2).click();
  await expect(preview).toHaveText("def double(n):");
  await expect.poll(() => markedLines(page)).toEqual(["2"]);
  await fileTab.click();
  await expect(editor).toBeVisible();
  await page.keyboard.press("ControlOrMeta+n");
  await expect(stale).toBeVisible();
  await page.keyboard.press("ControlOrMeta+w");
  await expect(fileTab).toBeVisible();
  await expect(run).toBeEnabled();
  await expect(stale).toBeVisible();
  await expect(play).toBeDisabled();
  await expect(jump).toHaveCount(0);
  await expect.poll(() => markedLines(page)).toEqual([]);
  expect(await output.textContent()).toBe("14\n");
  expect(await readFile(marker, "utf8")).toBe("run\nrun\n");
}

const repeatExample =
  decoratorExample.replace("value = fn(n)", "value = fn(n) + fn(n)") + runMarker;

async function checkLinks(
  page: Page,
  panel: Locator,
  diagram: Locator,
  selections: [string, string][],
) {
  const status = page.locator('[id="status.editor.selection"]');
  const editor = page.locator(".monaco-editor.focused");
  await expect(diagram).toBeVisible();
  for (const [title, selection] of selections) {
    const link = diagram.getByRole("button", { name: title, exact: true });
    await clickPanelLink(panel, editor, link);
    await expect(status).toContainText(selection);
    await expect(link).toHaveAttribute("aria-current", "location");
  }
  return status;
}

async function checkDecorators(page: Page, file: string, screenshot: string) {
  const { view, panel, fileTab } = await openPanel(page);
  const diagram = view.getByRole("region", { name: "데코레이터", exact: true });
  const status = await checkLinks(page, panel, diagram, [
    ["@A · 23행", "Ln 23, Col 3 (2 selected)"],
    ["@B · 24행", "Ln 24, Col 3 (2 selected)"],
    ["원본 double · 25행", "Ln 25, Col 15 (14 selected)"],
  ]);
  await expect(readFile(file + ".ran")).rejects.toHaveProperty("code", "ENOENT");
  await approveRun(page, view.getByRole("button", { name: "실행 및 기록" }));
  const flow = view.getByRole("region", { name: "데코레이터 흐름" });
  await expect(flow).toContainText("원본 진입 2회");
  const applied = flow.getByRole("list", { name: "정의할 때" }).getByRole("button");
  await expect(applied).toHaveText([/B 적용/, /A 적용/]);
  for (const [i, line] of ["12", "1"].entries()) {
    await applied.nth(i).click();
    await expect(flow.locator("[data-active-layer]")).toContainText(i ? "@A" : "@B");
    await expect.poll(() => markedLines(page)).toEqual([line]);
  }
  const player = view.getByRole("region", { name: "기록 재생" });
  const stage = player.getByRole("listitem").locator("code");
  const original = flow.getByRole("button", { name: /원본 double/ });
  await expect(original).toHaveCount(4);
  for (const i of [0, 1]) {
    await original.nth(i * 2).click();
    await expect(stage).toHaveText(["double", "inner", "outer", "파일 최상위"]);
    await expect(flow.locator("[data-active-layer]")).toContainText("원본 double");
    await expect(player.locator(".step-summary")).toContainText("#" + (6 + i) + " double 진입");
    await expect.poll(() => markedLines(page)).toEqual(["23"]);
    await player.getByRole("slider").press("ArrowRight");
    await expect.poll(() => markedLines(page)).toEqual(["26"]);
    await original.nth(i * 2 + 1).click();
    await expect(stage.first()).toHaveText("inner");
    await expect(flow.locator("[data-active-layer]")).toContainText("@B");
    await expect(player.locator("pre")).toHaveText("value = fn(n) + fn(n)");
    await expect.poll(() => markedLines(page)).toEqual(["17"]);
  }
  await player.scrollIntoViewIfNeeded();
  await page.screenshot({ path: screenshot });
  await player.getByRole("button", { name: "현재 단계로 이동" }).click();
  await expect(status).toContainText("Ln 17, Col 30 (29 selected)");
  await page.keyboard.press("ControlOrMeta+Home");
  await page.keyboard.insertText("# 수정\n");
  await expect(view.locator(".stale")).toBeVisible();
  await expect(flow).toHaveCount(0);
  await expect.poll(() => markedLines(page)).toEqual([]);
  await saveEdit(page, fileTab, file, "# 수정\n" + repeatExample);
  await view.getByRole("tab", { name: "구조" }).click();
  await expect(diagram.getByRole("button", { name: "원본 double · 26행" })).toBeVisible();
  await expect(diagram.getByRole("list")).toHaveCount(0);
  expect(await readFile(file + ".ran", "utf8")).toBe("run\n");
}

async function checkClasses(page: Page, file: string, screenshot: string) {
  const { view, panel, fileTab } = await openPanel(page);
  const diagram = view.getByRole("region", { name: "클래스 관계" });
  const status = await checkLinks(page, panel, diagram, [
    ["Greeter 선언 · 1행", "Ln 1, Col 15 (14 selected)"],
    ["LoudGreeter 선언 · 5행", "Ln 5, Col 28 (27 selected)"],
    ["Greeter.hello · 2행", "Ln 2, Col 21 (20 selected)"],
    ["LoudGreeter.hello · 6행", "Ln 6, Col 21 (20 selected)"],
    ["super().hello() · 7행", "Ln 7, Col 31 (15 selected)"],
    ["first = LoudGreeter() · 9행", "Ln 9, Col 22 (13 selected)"],
    ["second = LoudGreeter() · 10행", "Ln 10, Col 23 (13 selected)"],
  ]);
  const edge = diagram.getByRole("group", { name: "LoudGreeter에서 Greeter 상속" });
  await expect(edge.getByRole("button", { name: /super/ })).toBeVisible();
  const compare = diagram.getByRole("button", { name: /재정의 비교/ });
  await compare.click();
  await expect(diagram.locator("[data-compare]")).toHaveCount(2);
  await diagram.scrollIntoViewIfNeeded();
  await page.screenshot({ path: screenshot });
  const marker = file + ".ran";
  await expect(readFile(marker)).rejects.toHaveProperty("code", "ENOENT");
  const run = view.getByRole("button", { name: "실행 및 기록" });
  await approveRun(page, run);
  const methods = view.getByRole("region", { name: "메서드 흐름" }).getByRole("button");
  const player = view.getByRole("region", { name: "기록 재생" });
  const current = player.getByRole("listitem").first().locator("code");
  const output = view.getByRole("region", { name: "표준 출력" }).locator("pre");
  await expect(methods).toHaveCount(8);
  expect(await output.textContent()).toBe("안녕! 안녕!\n");
  for (const offset of [0, 4]) {
    for (const [i, line] of ["6", "2", "7"].entries()) {
      await methods.nth(offset + i).click();
      await expect(current).toHaveText(i === 1 ? "Greeter.hello" : "LoudGreeter.hello");
      await expect.poll(() => markedLines(page)).toEqual([line]);
    }
  }
  expect(await readFile(marker, "utf8")).toBe("run\n");
  await player.getByRole("button", { name: "현재 단계로 이동" }).click();
  await expect(status).toContainText("Ln 7, Col 37 (36 selected)");
  const replacement = '        return "반가워!"';
  await page.keyboard.insertText(replacement);
  await expect(view.locator(".stale")).toBeVisible();
  await expect(methods).toHaveCount(0);
  await expect.poll(() => markedLines(page)).toEqual([]);
  await saveEdit(
    page,
    fileTab,
    file,
    classExample.replace('        return super().hello() + "!"', replacement) + runMarker,
  );
  await view.getByRole("tab", { name: "구조" }).click();
  await expect(diagram).toContainText("Greeter 상속");
  await expect(compare).toBeVisible();
  await expect(edge).toBeVisible();
  await expect(diagram.getByRole("button", { name: /super/ })).toHaveCount(0);
  await approveRun(page, run);
  await expect(methods).toHaveCount(4);
  await expect(methods).toHaveText(Array(4).fill(/LoudGreeter.hello/));
  expect(await output.textContent()).toBe("반가워! 반가워!\n");
  expect(await readFile(marker, "utf8")).toBe("run\nrun\n");
}

const slowExample = recordingExample + "import time\ntime.sleep(8)\n";

async function checkEditDuringRun(page: Page, file: string) {
  const { view, fileTab } = await openPanel(page);
  await approveRun(page, view.getByRole("button", { name: "실행 및 기록" }));
  const marker = file + ".ran";
  // 프로그램이 실제로 진행 중일 때만 편집한다.
  await expect(async () => expect(await readFile(marker, "utf8")).toBe("run\n")).toPass({
    timeout: 5000,
  });
  await fileTab.click();
  await expect(page.locator(".monaco-editor.focused")).toBeVisible();
  const prefix = "# 실행 중 수정\n";
  await page.keyboard.insertText(prefix);
  await expect(view.getByText(/실행한 파일이 바뀌었습니다/)).toBeVisible();
  await saveEdit(page, fileTab, file, prefix + slowExample);
  await view.getByRole("button", { name: "실행 중단" }).click();
  await expect(view.getByRole("heading", { name: "부분 기록" })).toBeVisible();
  await expect(view.getByText("오래된 기록", { exact: true })).toBeVisible();
  const player = view.getByRole("region", { name: "기록 재생" });
  await expect(player.getByRole("button", { name: "재생", exact: true })).toBeDisabled();
  await player.getByRole("slider").press("End");
  await expect(player).toContainText("기록 당시 13행");
  await expect(player.getByRole("button", { name: "현재 단계로 이동" })).toHaveCount(0);
  await expect(player.locator("pre")).toHaveCount(0);
  await expect.poll(() => markedLines(page)).toEqual([]);
  expect(await readFile(marker, "utf8")).toBe("run\n");
}

const cleanupExample = [
  // 파이프가 닫혔을 때의 쓰기 오류가 프로세스 종료 누락을 가리지 않도록 한다.
  "import signal, sys, time",
  "sys.settrace(None)",
  "signal.signal(signal.SIGTERM, signal.SIG_IGN)",
  'with open(__file__ + ".ran", "a") as log: log.write("ready\\n")',
  "time.sleep(1.8)",
  'with open(__file__ + ".ran", "a") as log: log.write("late\\n")',
].join("\n");

async function checkShutdown(page: Page, file: string) {
  for (const times of [1, 2]) {
    const { view, panel } = await openPanel(page);
    await view.getByRole("button", { name: "실행 및 기록" }).click();
    await page.locator(".monaco-dialog-box").getByText("이번만 실행", { exact: true }).click();
    await expect
      .poll(() => readFile(file + ".ran", "utf8").catch(() => ""))
      .toBe("ready\n".repeat(times));
    if (times === 1) {
      await panel.click();
      await page.keyboard.press("ControlOrMeta+w");
      await expect(panel).toHaveCount(0);
    }
  }
}

async function checkInterpreter(page: Page, profile: string) {
  const { view } = await openPanel(page);
  const notice = view.getByText(/visyntax\.pythonPath/);
  await expect(notice).toBeVisible();
  await expect(view.getByText("first = 1")).toBeVisible();
  const path = join(profile, "User", "settings.json");
  const settings = JSON.parse(await readFile(path, "utf8"));
  settings["visyntax.pythonPath"] = interpreterPath();
  await writeFile(path, JSON.stringify(settings));
  const empty = view.getByText("이 파일에 정의나 호출식이 없습니다.");
  await expect(empty).toBeVisible();
  await expect(notice).toHaveCount(0);
  settings["visyntax.pythonPath"] = join(profile, "no such python");
  await writeFile(path, JSON.stringify(settings));
  await expect(notice).toBeVisible();
  await expect(empty).toHaveCount(0);
}

const version = process.env.VSCODE_TEST_VERSION ?? "1.150.0";
const lineExample = "first = 1\nsecond = first + 1\n";
const scriptSuffixes = new Map([
  ["javascript", "js"],
  ["jsPlayback", "js"],
  ["typescript", "ts"],
  ["tsPlayback", "ts"],
  ["tsRecovery", "ts"],
]);
const scenarios = {
  tsRecovery: {
    title: "recovers from Node.js changes, unsupported types, exceptions and a stopped loop",
    source: scriptRecording("typescript") + "enum Color { Red }\n",
  },
  jsPlayback: {
    title: "confirms JavaScript once and replays both returns until the language changes",
    source: scriptRecording("javascript"),
  },
  tsPlayback: {
    title: "confirms TypeScript once and replays both returns until an edit",
    source: scriptRecording("typescript"),
  },
  modes: {
    title: "separates Python playback across language changes and records again after approval",
    source: recordingExample,
  },
  javascript: {
    title: "links JavaScript calls and recovers after unsaved edits without execution",
    source: scriptFixture("javascript"),
  },
  typescript: {
    title: "links TypeScript calls and recovers after unsaved edits without execution",
    source: scriptFixture("typescript"),
  },
  recovery: {
    title: "recovers from an uncaught exception and an infinite loop after new approval",
    source: divideExample,
  },
  classes: {
    title: "compares methods and follows both calls before and after removing super",
    source: classExample + runMarker,
  },
  decorators: {
    title: "navigates decorators and both calls on one line until an edit",
    source: repeatExample,
  },
  editDuringRun: {
    title: "keeps a partial recording disconnected after an edit and save during execution",
    source: slowExample,
  },
  playback: {
    title: "replays both calls without moving focus and clears marks on edit and switch",
    source: recordingExample,
  },
  cleanup: {
    title: "terminates recording on panel and extension shutdown",
    source: cleanupExample,
  },
  replacement: {
    title: "discards approval on disk replacement even if the new file has identical text",
    source: recordingExample,
  },
  recording: {
    title: "executes once after confirming, cancels, stops and retries after an edit",
    source: recordingExample,
  },
  line: {
    title: "opens one panel, selects the line once after reopening and tracks edits",
    source: lineExample,
  },
  probe: { title: "Host ignores a mismatched version and an unknown node ID", source: lineExample },
  interpreter: {
    title: "rejects relative interpreter paths and applies user settings immediately",
    source: lineExample,
  },
  unicode: {
    title: "round-trips identical and multiline calls with emoji and CRLF",
    source: unicodeExample,
  },
  structure: {
    title: "selects both calls and their definition and recovers from unsaved syntax errors",
    source: example,
  },
};

for (const [mode, scenario] of [
  ["development", "line"],
  ["development", "probe"],
  ["development", "structure"],
  ["development", "javascript"],
  ["development", "typescript"],
  ["development", "jsPlayback"],
  ["development", "tsPlayback"],
  ["development", "tsRecovery"],
  ["development", "modes"],
  ["development", "interpreter"],
  ["development", "unicode"],
  ["development", "recording"],
  ["development", "recovery"],
  ["development", "playback"],
  ["development", "decorators"],
  ["development", "classes"],
  ["development", "editDuringRun"],
  ["development", "replacement"],
  ["development", "cleanup"],
  ["VSIX", "line"],
  ["VSIX", "structure"],
  ["VSIX", "javascript"],
  ["VSIX", "typescript"],
  ["VSIX", "jsPlayback"],
  ["VSIX", "tsPlayback"],
  ["VSIX", "tsRecovery"],
  ["VSIX", "modes"],
  ["VSIX", "recording"],
  ["VSIX", "recovery"],
  ["VSIX", "playback"],
  ["VSIX", "decorators"],
  ["VSIX", "classes"],
] as const) {
  const restricted = mode === "VSIX" && scenario === "line";
  const { title, source } = scenarios[scenario];
  test(`${mode} ${title}`, async ({}, testInfo) => {
    test.setTimeout(180_000);
    const executablePath = await download({ version });
    // Unix 도메인 소켓 이름에 들어가는 프로필 경로는 짧게 둔다.
    const profile = await mkdtemp(join(tmpdir(), "visyntax-"));
    const scriptPlayback = scenario === "jsPlayback" || scenario === "tsPlayback";
    const suffix = scriptSuffixes.get(scenario) ?? "py";
    const file = join(profile, "example." + suffix);
    const dirs = [`--user-data-dir=${profile}`, `--extensions-dir=${join(profile, "extensions")}`];
    try {
      await mkdir(join(profile, "User"));
      await writeFile(
        join(profile, "User", "settings.json"),
        JSON.stringify({
          "visyntax.pythonPath": scenario === "interpreter" ? python : "",
          "visyntax.nodePath": scenario === "tsRecovery" ? "node" : scriptPlayback ? process.execPath : "",
          "workbench.startupEditor": "none",
          "window.dialogStyle": "custom",
          "editor.autoClosingBrackets": "never",
          // 여러 줄을 통째로 교체할 때 예제에 들어 있는 들여쓰기를 그대로 쓴다.
          "editor.autoIndent":
            scenario === "recovery" || scenario === "modes" || suffix !== "py" ? "none" : undefined,
          "telemetry.telemetryLevel": "off",
          "update.mode": "none",
          "chat.disableAIFeatures": true,
          "extensions.autoCheckUpdates": false,
          "extensions.ignoreRecommendations": true,
          "security.workspace.trust.emptyWindow": false,
          "security.workspace.trust.startupPrompt": "never",
          "security.workspace.trust.untrustedFiles": "open",
        }),
      );
      await writeFile(file, source);
      const args = [
        ...dirs,
        "--skip-welcome",
        "--skip-release-notes",
        "--disable-gpu",
        "--locale=en",
        file,
      ];
      if (!restricted) args.push("--disable-workspace-trust");
      if (mode === "VSIX") {
        await runVSCodeCommand([...dirs, "--install-extension", resolve("visyntax.vsix")], {
          version,
        });
      } else {
        const root = scenario === "probe" ? await extensionWithProbe(profile) : process.cwd();
        args.push(`--extensionDevelopmentPath=${root}`);
      }
      const app = await _electron.launch({ executablePath, args, timeout: 20000 });
      try {
        const page = await app.firstWindow();
        if (restricted) {
          await expect(page.getByText("Restricted Mode", { exact: true })).toBeVisible({
            timeout: 15000,
          });
        }
        if (scenario === "probe") await checkInvalidMessages(page);
        else if (scenario === "interpreter") await checkInterpreter(page, profile);
        else if (scenario === "unicode") await checkUnicodeRanges(page, file);
        else if (scenario === "replacement") await checkReplacement(page, file);
        else if (scenario === "cleanup") await checkShutdown(page, file);
        else if (scenario === "editDuringRun") await checkEditDuringRun(page, file);
        else if (scenario === "decorators")
          await checkDecorators(page, file, testInfo.outputPath("decorators.png"));
        else if (scenario === "classes")
          await checkClasses(page, file, testInfo.outputPath("classes.png"));
        else if (scenario === "modes")
          await checkLanguageChange(page, file, testInfo.outputPath("modes.png"));
        else if (scenario === "playback")
          await checkPlayback(page, file, testInfo.outputPath("playback.png"));
        else if (scenario === "recovery") await checkRecovery(page, file);
        else if (scenario === "recording")
          await checkRecording(page, file, testInfo.outputPath("recording.png"));
        else if (scriptPlayback)
          await checkScriptPlayback(page, file, testInfo.outputPath(scenario + ".png"));
        else if (scenario === "tsRecovery") await checkScriptRecovery(page, file, profile);
        else if (scenario === "javascript" || scenario === "typescript")
          await checkScript(page, file, scenario, testInfo.outputPath(scenario + ".png"));
        else if (scenario === "structure")
          await checkStructure(page, file, testInfo.outputPath("structure.png"));
        else await checkPanel(page, file, testInfo.outputPath("panel.png"), restricted);
      } catch (error) {
        await app.windows()[0]?.screenshot({ path: testInfo.outputPath("failure.png") });
        throw error;
      } finally {
        await app.close();
      }
      if (scenario === "cleanup") {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        expect(await readFile(file + ".ran", "utf8")).toBe("ready\nready\n");
      }
      if (mode === "VSIX") {
        await runVSCodeCommand([...dirs, "--uninstall-extension", "MinGyu-Kim0.visyntax"], {
          version,
        });
        const { stdout } = await runVSCodeCommand([...dirs, "--list-extensions"], { version });
        expect(stdout.toLowerCase()).not.toContain("mingyu-kim0.visyntax");
      }
    } finally {
      await rm(profile, { recursive: true, force: true, maxRetries: 3 });
    }
  });
}
