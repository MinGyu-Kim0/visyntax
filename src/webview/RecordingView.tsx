import { memo, type ReactNode } from "react";
import { TraceList } from "./TraceList";
import { PlaybackView } from "./PlaybackView";
import type { Playback } from "./usePlayback";
import type { LanguageId } from "../shared/languages";
import type { RecordingMessage, RecordedRun } from "../shared/recording";
import { rejectedBeforeRun } from "../shared/trace";

const blocks = {
  missing: "로컬 코드 파일을 열어 주세요.",
  dirty: "변경한 파일을 먼저 저장하세요.",
  untrusted: "제한 모드에서는 실행할 수 없습니다. 신뢰할 수 있는 작업 영역인지 확인하세요.",
  noInterpreter: "사용자 설정에서 CPython 실행 파일을 지정하세요.",
  notReady: "구조 탭에서 분석 상태를 확인하세요.",
};
const notices = {
  cancelled: "실행을 취소했습니다. 실행하려면 대상을 다시 확인하세요.",
  changed: "실행 환경, 언어 또는 저장본이 바뀌었습니다. 실행 파일과 UTF-8 저장본을 다시 확인하세요.",
  failed: "실행을 시작할 수 없습니다. 파일과 실행 환경을 확인하고 다시 시도하세요.",
};
const phases = {
  confirming: { button: "확인 중", text: "실행 확인 대기 중" },
  recording: { button: "실행 중단", text: "기록 중" },
  stopping: { button: "중단 중", text: "실행을 정리하고 있습니다" },
};

export function RecordingButton({ state, onClick }: { state: RecordingMessage; onClick(): void }) {
  const phase = state.active?.phase;
  const disabled = phase ? phase !== "recording" : Boolean(state.blocked);
  const label = phase ? phases[phase].button : "실행 및 기록";
  return (
    <button
      className="select run"
      disabled={disabled}
      onClick={onClick}
      aria-describedby="run-info"
    >
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path d={phase ? "M3 3h10v10H3z" : "M4 2l9 6-9 6z"} />
      </svg>
      {label}
    </button>
  );
}

const nodeHint = "사용자 설정 visyntax.nodePath에 Node.js 실행 파일의 절대 경로를 지정하세요.";

export function RecordingNotice({ state, languageId }: {
  state: RecordingMessage;
  languageId: LanguageId | undefined;
}) {
  const { active, blocked, notice } = state;
  const missingNode = blocked === "noInterpreter" && languageId !== "python";
  const reason = blocked ? blocks[blocked] : "";
  const hint = notice ? notices[notice] : missingNode ? nodeHint : reason;
  return (
    <div className="run-info" role="status" id="run-info">
      {active ? (
        <>
          <bdi>{active.fileName}</bdi> · {phases[active.phase].text}
          {active.stale && " · 실행한 파일이 바뀌었습니다."}
        </>
      ) : (
        hint
      )}
    </div>
  );
}

interface RecordingProps {
  state: RecordingMessage | null;
  playback: Playback;
  children?: ReactNode;
}

export function RecordingView({ state, playback, children }: RecordingProps) {
  if (state?.active) return <p>실행이 끝나면 이곳에 관측한 단계와 출력이 표시됩니다.</p>;
  if (state?.record)
    return (
      <RecordingResult key={state.record.runId} run={state.record} playback={playback}>
        {children}
      </RecordingResult>
    );
  return (
    <>
      <h2>실행 기록 없음</h2>
      <p>
        실행 및 기록을 누르고 파일과 실행 환경을 확인하세요. 승인할 때마다 프로그램이 한 번
        실행됩니다.
      </p>
    </>
  );
}

const recovery = {
  invalidTrace: "잘못된 기록을 받았습니다. 추적 설정을 확인하고 다시 실행하세요.",
  interrupted: "추적이 끊겼습니다. 종료 코드와 추적 설정을 확인하세요.",
  unsupportedAsync:
    "비동기 코드와 제너레이터는 기록할 수 없습니다. 동기식 부분을 별도 파일로 분리해 실행하세요.",
  unsupportedTypeScript:
    "타입을 지우는 것만으로 실행할 수 없습니다. enum이나 생성자 매개변수 속성을 일반 코드로 바꿔 보세요.",
  unsupportedRuntime:
    "이 Node.js에는 실행 기록에 필요한 기능이 없습니다. 사용자 설정 visyntax.nodePath에 Node.js 24 실행 파일을 지정하세요.",
  deferredCallbacks:
    "본문 종료 후 호출된 함수가 있습니다. 예약한 코드와의 연결은 표시하지 않습니다. 동기식 부분을 따로 실행해 보세요.",
  pendingFinalizers:
    "기록이 끝난 뒤 __del__이 실행될 수 있습니다. 정리 코드를 함수나 with 문으로 옮기면 실행 순서를 확인할 수 있습니다.",
  failed: "기록 프로세스가 정상적으로 끝나지 않았습니다. 표준 오류와 실행 환경을 확인하세요.",
  noInterpreter: "CPython을 시작하지 못했습니다. 사용자 설정에서 실행 파일을 확인하세요.",
  stopped: "사용자가 중단했습니다. 새 기록을 만들려면 다시 실행하세요.",
  timeout: "실행 시간이 10초에 도달했습니다. 반복문과 대기 시간을 확인하세요.",
  eventLimit: "이벤트 10,000개에 도달했습니다. 반복 횟수를 줄여 보세요.",
  outputLimit: "표준 출력과 표준 오류가 합계 1 MiB에 도달했습니다. 출력량을 줄여 보세요.",
};

function failure({ outcome, languageId }: RecordedRun) {
  if (outcome.status === "complete") return null;
  if (outcome.status === "noInterpreter" && languageId !== "python") return <p>{nodeHint}</p>;
  if (outcome.status === "exception") {
    const location = outcome.line === null ? "" : " · " + (outcome.line + 1) + "행";
    return (
      <p>
        <strong>
          {outcome.name}
          {location}
        </strong>
        <br />
        처리되지 않은 예외로 종료됐습니다. 표준 오류를 확인하고 코드를 수정하세요.
      </p>
    );
  }
  return <p>{recovery[outcome.status]}</p>;
}

const Output = memo(function Output({ title, text }: { title: string; text: string }) {
  return (
    <section className="program-output" aria-label={title}>
      <h3>{title}</h3>
      {text ? (
        <pre tabIndex={0}>
          <code>{text}</code>
        </pre>
      ) : (
        <span>출력 없음</span>
      )}
    </section>
  );
});

interface ResultProps extends Omit<RecordingProps, "state"> {
  run: RecordedRun;
}

export function resultTitle(status: RecordedRun["outcome"]["status"], partial = "부분 기록") {
  if (status === "complete") return "기록 완료";
  return rejectedBeforeRun(status) ? "실행 전 중단" : partial;
}

const RecordingResult = memo(function RecordingResult({ run, playback, children }: ResultProps) {
  const last = run.events.at(-1);
  const complete = run.outcome.status === "complete";
  return (
    <div className="result">
      {run.stale && (
        <div className="stale">
          <strong>오래된 기록</strong> · <bdi>{run.fileName}</bdi>
          <div>현재 코드와 연결이 끊겼습니다. 새로 기록하려면 파일을 저장하고 다시 실행하세요.</div>
        </div>
      )}
      <div role="status" className="result-status" data-complete={complete}>
        <header>
          <h2>{resultTitle(run.outcome.status)}</h2>
          <span>실행 ID {run.runId}</span>
        </header>
        {last ? (
          <div>
            {complete ? "마지막 관측" : "여기까지 관측"} · {last.seq.toLocaleString("ko-KR")}단계
            {last.line !== null && " · " + (last.line + 1) + "행"}
          </div>
        ) : (
          <div>관측한 단계가 없습니다.</div>
        )}
        {failure(run)}
      </div>
      {last && <PlaybackView playback={playback} />}
      {last && playback.timeline && children}
      <Output title="표준 출력" text={run.stdout} />
      <Output title="표준 오류" text={run.stderr} />
      {last && <TraceList events={run.events} playback={playback} />}
    </div>
  );
});
