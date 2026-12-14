import * as vscode from "vscode";
import { lineTarget } from "./editor";
import { createSession } from "./session";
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
  const listeners = connectEditor(webview, editor);
  panel.onDidDispose(() => listeners.dispose());
  const uri = (name: string) => webview.asWebviewUri(vscode.Uri.joinPath(assets, name)).toString();
  webview.html = webviewHtml({
    script: uri("webview.js"),
    style: uri("webview.css"),
    cspSource: webview.cspSource,
  });
  return panel;
}

function connectEditor(webview: vscode.Webview, editor: vscode.TextEditor | undefined) {
  const session = createSession(
    () => lineTarget(editor, selectLine),
    (message) => {
      void webview.postMessage(message);
    },
  );
  return vscode.Disposable.from(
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

async function selectLine(editor: vscode.TextEditor, range: vscode.Range) {
  if (editor.viewColumn === undefined || !vscode.window.visibleTextEditors.includes(editor)) return;
  try {
    await vscode.window.showTextDocument(editor.document, {
      viewColumn: editor.viewColumn,
      selection: range,
    });
  } catch {
    void vscode.window.showWarningMessage(
      "줄을 선택할 수 없습니다. Python 파일을 다시 열어 주세요.",
    );
  }
}
