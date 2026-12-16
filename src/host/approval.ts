import { dirname, isAbsolute } from "node:path";
import type { LanguageId } from "../shared/languages";

export interface RunTarget {
  languageId: LanguageId;
  document: {
    readonly fileName: string;
    readonly version: number;
    readonly isDirty: boolean;
    getText(): string;
  };
  trusted: boolean;
  ready: boolean;
  executable: string | undefined;
}

export interface ProcessDetails {
  fileName: string;
  executable: string;
  cwd: string;
}

export interface RunDetails extends ProcessDetails {
  languageId: LanguageId;
}

export interface ApprovedRun extends RunDetails {
  document: RunTarget["document"];
  version: number;
  source: string;
  sourceId: string;
}

export interface ApprovalOptions {
  current(): RunTarget | undefined;
  saved(fileName: string, source: string): Promise<string | undefined>;
  runtimeId(executable: string): Promise<string | undefined>;
  confirm(details: RunDetails): PromiseLike<boolean>;
}

export function blockedBy(target: RunTarget | undefined) {
  if (!target) return "missing";
  if (!target.trusted) return "untrusted";
  if (target.document.isDirty) return "dirty";
  if (!target.ready) return "notReady";
  if (!target.executable || !isAbsolute(target.executable)) return "noInterpreter";
  return undefined;
}

export async function approveRun(
  { current, saved, runtimeId, confirm }: ApprovalOptions,
  signal: AbortSignal,
  start: (snapshot: ApprovedRun) => void,
) {
  if (signal.aborted) return "cancelled";
  const target = current();
  const reason = blockedBy(target);
  if (reason || !target?.executable) return reason ?? "noInterpreter";
  const { document, executable, languageId } = target;
  const { fileName, version } = document;
  const source = document.getText();
  const details = { fileName, executable, languageId, cwd: dirname(fileName) };

  function unchanged() {
    const next = current();
    return (
      next?.document === document &&
      next.languageId === languageId &&
      !blockedBy(next) &&
      next.executable === executable &&
      document.version === version &&
      document.fileName === fileName
    );
  }

  const identities = () => Promise.all([saved(fileName, source), runtimeId(executable)]);
  const [sourceId, runtime] = await identities();
  if (signal.aborted) return "cancelled";
  if (!sourceId || !runtime || !unchanged()) return "changed";
  if (!(await confirm(details)) || signal.aborted) return "cancelled";
  if (!unchanged()) return "changed";
  const [latest, nextRuntime] = await identities();
  if (signal.aborted) return "cancelled";
  if (latest !== sourceId || nextRuntime !== runtime || !unchanged()) return "changed";

  // 마지막 문서 검사와 프로세스 시작 사이에는 다른 비동기 작업을 두지 않는다.
  start({ ...details, document, version, source, sourceId });
  return "started";
}

export function confirmationText({ fileName, executable, cwd, languageId }: RunDetails) {
  return [
    "대상 파일  " + displayPath(fileName),
    (languageId === "python" ? "CPython  " : "Node.js  ") + displayPath(executable),
    "작업 폴더  " + displayPath(cwd),
    "",
    "프로그램과 가져온 모듈은 사용자 권한으로 파일을 읽거나 변경하고 네트워크에 접근할 수 있습니다. 신뢰하는 코드만 실행하세요.",
  ].join("\n");
}

// 파일명의 줄바꿈이나 방향 제어 문자가 확인창의 다른 항목을 바꾸지 않게 한다.
function displayPath(path: string) {
  return path.replace(
    /[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/gu,
    (char) => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"),
  );
}
