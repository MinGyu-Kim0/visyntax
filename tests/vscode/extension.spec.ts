import { _electron, expect, test, type Page } from "@playwright/test";
import { download, runVSCodeCommand } from "@vscode/test-electron";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { extensionWithProbe } from "./probe";

async function runCommand(page: Page, name = "Visyntax: Open Visualization") {
  await page.keyboard.press("F1");
  const command = page.locator(".quick-input-widget input");
  await command.fill(">" + name);
  await page
    .locator(".quick-input-list .monaco-list-row")
    .filter({
      hasText: name,
    })
    .click({ timeout: 8000 });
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

async function openPanel(page: Page) {
  page.setDefaultTimeout(7000);
  const fileTab = page.locator('.tab[aria-label*="example.py"]');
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

async function checkPanel(page: Page, screenshot: string) {
  const { view, fileTab, status } = await reopenPanel(page);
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
  await page.keyboard.press("ControlOrMeta+s");
  await expect(fileTab).not.toHaveClass(/dirty/);
  await changeLanguage(page, "Plain Text");
  await expect(view.getByText("Python 파일을 열어 주세요")).toBeVisible();
  await changeLanguage(page, "Python");
  await expect(view.getByText("first = 1 + 2")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+n");
  await expect(view.getByText("Python 파일을 열어 주세요")).toBeVisible();
  await expect(view.getByRole("button", { name: /선택/ })).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+w");
  await expect(view.getByText("first = 1 + 2")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+w");
  await expect(view.getByText("Python 파일을 열어 주세요")).toBeVisible();
}

const version = process.env.VSCODE_TEST_VERSION ?? "1.150.0";

for (const mode of ["development", "VSIX", "probe"]) {
  const title =
    mode === "probe"
      ? "development Host ignores a mismatched version and an unknown node ID"
      : `${mode} opens one panel, selects the line once after reopening and tracks edits`;
  test(title, async ({}, testInfo) => {
    test.setTimeout(180_000);
    const executablePath = await download({ version });
    // Unix 도메인 소켓 이름에 들어가는 프로필 경로는 짧게 둔다.
    const profile = await mkdtemp(join(tmpdir(), "visyntax-"));
    const file = join(profile, "example.py");
    const dirs = [`--user-data-dir=${profile}`, `--extensions-dir=${join(profile, "extensions")}`];
    try {
      await mkdir(join(profile, "User"));
      await writeFile(
        join(profile, "User", "settings.json"),
        JSON.stringify({
          "workbench.startupEditor": "none",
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
      await writeFile(file, "first = 1\nsecond = first + 1\n");
      const args = [
        ...dirs,
        "--skip-welcome",
        "--skip-release-notes",
        "--disable-gpu",
        "--locale=en",
        file,
      ];
      if (mode === "VSIX") {
        await runVSCodeCommand([...dirs, "--install-extension", resolve("visyntax.vsix")], {
          version,
        });
      } else {
        const root = mode === "probe" ? await extensionWithProbe(profile) : process.cwd();
        args.push("--disable-workspace-trust", `--extensionDevelopmentPath=${root}`);
      }
      const app = await _electron.launch({ executablePath, args, timeout: 20000 });
      try {
        const page = await app.firstWindow();
        if (mode === "VSIX") {
          await expect(page.getByText("Restricted Mode", { exact: true })).toBeVisible({
            timeout: 15000,
          });
        }
        if (mode === "probe") await checkInvalidMessages(page);
        else await checkPanel(page, testInfo.outputPath("panel.png"));
      } catch (error) {
        await app.windows()[0]?.screenshot({ path: testInfo.outputPath("failure.png") });
        throw error;
      } finally {
        await app.close();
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
