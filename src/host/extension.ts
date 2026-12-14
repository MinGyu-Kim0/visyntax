import { isAbsolute } from "node:path";
import * as vscode from "vscode";
import type { LocationMessage } from "../shared/messages";
import type { StructureMessage } from "../shared/structure";
import { isLocalPython, lineTarget } from "./editor";
import { pythonAnalyzer } from "./python";
import { createSession } from "./session";
import { createStructureSession, type SourceEditor } from "./structureSession";
import { webviewHtml } from "./html";

export function activate(context: vscode.ExtensionContext) {
  let panel: vscode.WebviewPanel | undefined;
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
  const script = vscode.Uri.joinPath(extensionUri, "dist", "analyze.py").fsPath;
  const listeners = connectEditor(webview, editor, script);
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
  if (!editor || !isLocalPython(editor.document)) return;
  return {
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

function pythonExecutable() {
  // 분석에 사용할 실행 파일을 작업 영역 설정으로 바꾸지 못하게 한다.
  const configured =
    vscode.workspace.getConfiguration("visyntax").inspect<string>("pythonPath")?.globalValue ?? "";
  if (configured === "") return process.platform === "win32" ? "python" : "python3";
  return typeof configured === "string" && isAbsolute(configured) ? configured : undefined;
}

function connectEditor(
  webview: vscode.Webview,
  editor: vscode.TextEditor | undefined,
  script: string,
) {
  function send(message: LocationMessage | StructureMessage) {
    void webview.postMessage(message);
  }
  const structure = createStructureSession({
    current: () => sourceEditor(editor),
    isTrusted: () => vscode.workspace.isTrusted,
    async analyze(request) {
      const executable = pythonExecutable();
      if (!executable) return { status: "noInterpreter" };
      return pythonAnalyzer({ executable, script })(request);
    },
    send,
  });
  const session = createSession(() => lineTarget(editor, selectRange), send, structure);
  return vscode.Disposable.from(
    structure,
    vscode.workspace.onDidGrantWorkspaceTrust(() => session.refresh()),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("visyntax.pythonPath")) {
        structure.invalidate();
        session.refresh();
      }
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
      if (event.document === editor?.document && event.contentChanges.length) session.refresh();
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
    void vscode.window.showWarningMessage(
      "코드를 선택할 수 없습니다. Python 파일을 다시 열어 주세요.",
    );
  }
}
