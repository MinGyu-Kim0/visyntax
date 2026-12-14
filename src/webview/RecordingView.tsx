import type { RecordingMessage } from "../shared/recording";

const blocks = {
  missing: "로컬 Python 파일을 열어 주세요.",
  dirty: "변경한 파일을 먼저 저장하세요.",
  untrusted: "제한 모드에서는 실행할 수 없습니다. 신뢰할 수 있는 작업 영역인지 확인하세요.",
  noInterpreter: "사용자 설정에서 CPython 실행 파일을 지정하세요.",
  notReady: "구조 탭에서 분석 상태를 확인하세요.",
};
const notices = {
  cancelled: "실행을 취소했습니다. 실행하려면 대상을 다시 확인하세요.",
  changed: "파일 또는 저장본이 바뀌었습니다. UTF-8로 저장한 뒤 다시 확인하세요.",
  failed: "실행을 시작할 수 없습니다. 파일과 Python 설정을 확인하고 다시 시도하세요.",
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

export function RecordingNotice({ state }: { state: RecordingMessage }) {
  const { active, blocked, notice } = state;
  const hint = notice ? notices[notice] : blocked ? blocks[blocked] : "";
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

export function RecordingView({ state }: { state: RecordingMessage | null }) {
  if (state?.active) return <p>실행이 끝나면 이곳에 관측한 단계와 출력이 표시됩니다.</p>;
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
