import { dirname, isAbsolute, join } from "node:path";
import * as vscode from "vscode";
import { languages } from "../shared/languages";
import type { LocationMessage, StepPreview } from "../shared/messages";
import type { StructureMessage } from "../shared/structure";
import type { RecordingMessage, RunResult } from "../shared/recording";
import { confirmationText, type RunDetails } from "./approval";
import { createPlaybackEditor, lineTarget, localLanguage } from "./editor";
import { nodeExecutable } from "./nodeExecutable";
import { pythonAnalyzer } from "./python";
import { pythonRecorder } from "./pythonRecorder";
import { createRecordingSession } from "./recordingSession";
import { executableId, savedSourceId } from "./savedSource";
import { scriptAnalyzer } from "./scriptAnalyzer";
import { scriptRecorder } from "./scriptRecorder";
import { createSession } from "./session";
import { createStructureSession, type SourceEditor } from "./structureSession";
import { webviewHtml } from "./html";

let panel: vscode.WebviewPanel | undefined;
const running = new Set<Promise<RunResult>>();

export function activate(context: vscode.ExtensionContext) {
  context.subscriptions.push(
    vscode.commands.registerCommand("visyntax.openVisualization", () => {
      if (panel) {
        panel.reveal();
        return;
      }
      panel = openPanel(context.extensionUri);
      panel.onDidDispose(() => {
        panel = undefined;
      });
    }),
    { dispose: () => panel?.dispose() },
  );
}

export async function deactivate() {
  panel?.dispose();
  // 패널이 이미 닫혀도 종료 신호를 무시하는 프로세스의 강제 종료까지 기다린다.
  await Promise.allSettled(running);
}

function openPanel(extensionUri: vscode.Uri) {
  const editor = vscode.window.activeTextEditor;
  const assets = vscode.Uri.joinPath(extensionUri, "dist", "webview");
  const panel = vscode.window.createWebviewPanel(
    "visyntax.visualization",
    "Visyntax",
    vscode.ViewColumn.Beside,
    { enableScripts: true, enableForms: false, localResourceRoots: [assets] },
  );
  const { webview } = panel;
  const listeners = connectEditor(
    webview,
    editor,
    vscode.Uri.joinPath(extensionUri, "dist").fsPath,
  );
  panel.onDidDispose(() => listeners.dispose());
  const uri = (name: string) => webview.asWebviewUri(vscode.Uri.joinPath(assets, name)).toString();
  webview.html = webviewHtml({
    script: uri("webview.js"),
    style: uri("webview.css"),
    cspSource: webview.cspSource,
  });
  return panel;
}

function sourceEditor(editor: vscode.TextEditor | undefined): SourceEditor | undefined {
  if (!editor) return;
  const languageId = localLanguage(editor.document);
  if (!languageId) return;
  return {
    languageId,
    document: editor.document,
    selection: editor.selection,
    selectLine(line) {
      void selectRange(editor, editor.document.lineAt(line).range);
    },
    select({ start, end }) {
      void selectRange(
        editor,
        new vscode.Range(start.line, start.character, end.line, end.character),
      );
    },
  };
}

function userPath(key: "pythonPath" | "nodePath") {
  // 분석과 실행에 사용할 프로그램을 작업 영역 설정으로 바꾸지 못하게 한다.
  return vscode.workspace.getConfiguration("visyntax").inspect<string>(key)?.globalValue ?? "";
}

function pythonExecutable() {
  const configured = userPath("pythonPath");
  if (configured === "") return process.platform === "win32" ? "python" : "python3";
  return typeof configured === "string" && isAbsolute(configured) ? configured : undefined;
}

async function confirmRun(details: RunDetails) {
  const detail = confirmationText(details);
  const answer = await vscode.window.showWarningMessage(
    "이 " + languages[details.languageId].name + " 파일을 한 번 실행하고 기록할까요?",
    { modal: true, detail },
    "이번만 실행",
  );
  return answer === "이번만 실행";
}

function watchSaved(fileName: string, changed: () => void) {
  const folder = vscode.Uri.file(dirname(fileName));
  const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, "*"));
  const verify = (uri: vscode.Uri) => {
    if (uri.fsPath === fileName) changed();
  };
  watcher.onDidChange(verify);
  watcher.onDidCreate(verify);
  watcher.onDidDelete(verify);
  return () => watcher.dispose();
}

function connectEditor(
  webview: vscode.Webview,
  editor: vscode.TextEditor | undefined,
  dist: string,
) {
  function send(message: LocationMessage | StructureMessage | RecordingMessage | StepPreview) {
    void webview.postMessage(message);
  }
  const script = join(dist, "javascript.cjs");
  const structure = createStructureSession({
    current: () => sourceEditor(editor),
    isTrusted: () => vscode.workspace.isTrusted,
    scriptExecutable: async () => nodeExecutable(userPath("nodePath")),
    executionChanged: () => recording.refresh(),
    async analyze(request) {
      if (request.languageId !== "python")
        return scriptAnalyzer({ script, language: request.languageId })(request);
      const executable = pythonExecutable();
      if (!executable) return { status: "noInterpreter" };
      return pythonAnalyzer({ executable, script: join(dist, "analyze.py") })(request);
    },
    send(message) {
      send(message);
      if (message.type === "structure") queueMicrotask(() => recording.refresh());
    },
  });
  const recorders = {
    python: pythonRecorder(join(dist, "record.py")),
    javascript: scriptRecorder(script, "javascript"),
    typescript: scriptRecorder(script, "typescript"),
  };
  const stepMark = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: new vscode.ThemeColor("editor.stackFrameHighlightBackground"),
    borderColor: new vscode.ThemeColor("focusBorder"),
    borderStyle: "solid",
    borderWidth: "0 0 0 3px",
  });
  const recording = createRecordingSession({
    playback: createPlaybackEditor({
      current: () => editor,
      send,
      select: selectRange,
      mark(target, range) {
        if (!vscode.window.visibleTextEditors.includes(target)) return;
        target.setDecorations(stepMark, range ? [range] : []);
        if (range) target.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
      },
    }),
    current() {
      if (!editor || !vscode.window.visibleTextEditors.includes(editor)) return;
      const languageId = localLanguage(editor.document);
      if (!languageId) return;
      const analyzed = structure.execution();
      return {
        document: editor.document,
        languageId,
        trusted: vscode.workspace.isTrusted,
        ready: Boolean(analyzed),
        executable: analyzed?.interpreter,
      };
    },
    confirm: confirmRun,
    saved: savedSourceId,
    runtimeId: executableId,
    watch: watchSaved,
    record(request) {
      const pending = recorders[request.languageId](request);
      running.add(pending);
      return pending.finally(() => running.delete(pending));
    },
    send,
  });
  const session = createSession(
    () => lineTarget(editor, selectRange),
    send,
    structure,
    recording,
    recording.step,
  );
  return vscode.Disposable.from(
    recording,
    stepMark,
    structure,
    vscode.workspace.onDidGrantWorkspaceTrust(() => session.refresh()),
    vscode.workspace.onDidChangeConfiguration((event) => {
      const language = editor && localLanguage(editor.document);
      if (!language) return;
      const setting = language === "python" ? "visyntax.pythonPath" : "visyntax.nodePath";
      if (!event.affectsConfiguration(setting)) return;
      structure.invalidate();
      session.refresh();
    }),
    webview.onDidReceiveMessage(session.receive),
    vscode.window.onDidChangeActiveTextEditor((active) => {
      // Webview로 초점을 옮길 때는 옆에 보이는 편집기를 유지한다.
      if (active && active !== editor) {
        editor = active;
        session.refresh();
      }
    }),
    vscode.window.onDidChangeVisibleTextEditors((visible) => {
      if (editor && !visible.includes(editor)) {
        editor = undefined;
        session.refresh();
      }
    }),
    vscode.window.onDidChangeTextEditorSelection((event) => {
      if (event.textEditor === editor) session.refresh();
    }),
    // 언어 모드 변경은 같은 편집기에서 문서를 다시 연 것으로 전달된다.
    vscode.workspace.onDidOpenTextDocument((document) => {
      if (document === editor?.document) session.refresh();
    }),
    vscode.workspace.onDidChangeTextDocument((event) => {
      if (event.document !== editor?.document) return;
      if (event.contentChanges.length) session.refresh();
      else recording.refresh();
    }),
    vscode.workspace.onDidSaveTextDocument((document) => {
      if (document === editor?.document) recording.refresh();
    }),
  );
}

async function selectRange(editor: vscode.TextEditor, range: vscode.Range) {
  if (editor.viewColumn === undefined || !vscode.window.visibleTextEditors.includes(editor)) return;
  try {
    await vscode.window.showTextDocument(editor.document, {
      viewColumn: editor.viewColumn,
      selection: range,
    });
  } catch {
    void vscode.window.showWarningMessage("코드를 선택할 수 없습니다. 해당 파일을 다시 열어 주세요.");
  }
}
