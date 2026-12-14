import { dirname, isAbsolute } from "node:path";

export interface RunTarget {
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

export interface RunDetails {
  fileName: string;
  executable: string;
  cwd: string;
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
  { current, saved, confirm }: ApprovalOptions,
  signal: AbortSignal,
  start: (snapshot: ApprovedRun) => void,
) {
  if (signal.aborted) return "cancelled";
  const target = current();
  const reason = blockedBy(target);
  if (reason || !target?.executable) return reason ?? "noInterpreter";
  const { document, executable } = target;
  const { fileName, version } = document;
  const source = document.getText();
  const details = { fileName, executable, cwd: dirname(fileName) };

  function unchanged() {
    const next = current();
    return (
      next?.document === document &&
      !blockedBy(next) &&
      next.executable === executable &&
      document.version === version &&
      document.fileName === fileName
    );
  }

  const sourceId = await saved(fileName, source);
  if (signal.aborted) return "cancelled";
  if (!sourceId || !unchanged()) return "changed";
  if (!(await confirm(details)) || signal.aborted) return "cancelled";
  if (!unchanged()) return "changed";
  const latest = await saved(fileName, source);
  if (signal.aborted) return "cancelled";
  if (latest !== sourceId || !unchanged()) return "changed";

  // 마지막 문서 검사와 프로세스 시작 사이에는 다른 비동기 작업을 두지 않는다.
  start({ ...details, document, version, source, sourceId });
  return "started";
}
