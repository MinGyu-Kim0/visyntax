import { memo, useEffect, useRef } from "react";
import { moveListFocus } from "./moveListFocus";
import type { SelectionAction } from "../shared/messages";
import type { ObservedCall } from "../shared/playback";
import type { Structure } from "../shared/structure";

export type SelectNode = (nodeId: string, action?: SelectionAction) => void;

interface Props {
  structure: Structure;
  onSelect: SelectNode;
  currentCall: ObservedCall | null;
}

const kinds = {
  function: "함수",
  class: "클래스",
  method: "메서드",
  call: "호출",
  decorator: "데코레이터",
};

const syntaxHints = {
  brackets: "여는 괄호와 닫는 괄호의 짝을 확인하세요.",
  indentation: "같은 블록의 들여쓰기를 맞추고 탭과 공백이 섞였는지 확인하세요.",
  string: "문자열을 시작한 따옴표와 같은 따옴표로 닫아 주세요.",
  colon: "이 줄 끝에 콜론(:)이 빠졌는지 확인하세요.",
  character: "해당 위치에 사용할 수 없는 문자가 있습니다. 문자를 지우고 다시 입력하세요.",
  syntax: "표시된 위치와 그 앞의 코드에서 빠지거나 잘못 쓴 부분을 확인하세요.",
};

const notices = {
  loading: "구조를 분석하고 있습니다.",
  untrusted:
    "제한 모드에서는 현재 줄만 볼 수 있습니다. 구조 분석은 신뢰한 작업 영역에서 사용할 수 있습니다.",
  noInterpreter:
    "Python 실행 파일을 찾지 못했습니다. 설정에서 visyntax.pythonPath에 Python 3 실행 파일의 절대 경로를 지정하세요.",
  timeout:
    "구조 분석이 3초를 넘겨 중단됐습니다. 파일을 줄이거나 Python 설정을 확인한 뒤 다시 열어 주세요.",
  tooLarge:
    "분석 한도를 넘었습니다. 문서를 1 MiB 이하로 줄이고 구조 항목이 2,000개를 넘지 않도록 파일을 나눠 주세요.",
  failed:
    "구조를 분석하지 못했습니다. Python 설정과 소스 문자를 확인한 뒤 패널을 다시 열어 주세요.",
};

export const StructureView = memo(function StructureView({
  structure,
  onSelect,
  currentCall,
}: Props) {
  if (structure.status === "syntaxError") {
    return (
      <section className="structure">
        <h2 role="status">
          문법 오류 · {structure.line + 1}행 {structure.character + 1}열
        </h2>
        <p>{syntaxHints[structure.reason]} 수정하면 구조를 다시 분석합니다.</p>
        <button className="select" onClick={() => onSelect(structure.nodeId)}>
          오류 위치로 이동
        </button>
      </section>
    );
  }
  if (structure.status !== "ready")
    return (
      <p className="structure" role="status">
        {notices[structure.status]}
      </p>
    );
  const call = currentCall?.frame === "module" ? null : currentCall;
  const currentId = call ? definitionAtEntry(structure, call) : undefined;
  return (
    <section className="structure" aria-label="코드 구조">
      <header>
        <h2>코드 구조</h2>
        <span>{structure.nodes.length}개</span>
      </header>
      {call && !currentId && (
        <p>
          #{call.callId} <bdi>{call.name}</bdi> · 정의 위치 확인 불가
          <br />
          이름과 진입 행만으로는 정의를 하나로 좁힐 수 없습니다.
        </p>
      )}
      {structure.nodes.length === 0 ? (
        <p>이 파일에 정의나 호출식이 없습니다.</p>
      ) : (
        <Nodes model={structure} onSelect={onSelect} currentId={currentId} callId={call?.callId} />
      )}
    </section>
  );
});

type Ready = Extract<Structure, { status: "ready" }>;
const maxIndent = 3;

function definitionAtEntry({ nodes }: Ready, call: ObservedCall) {
  const matches = nodes.filter((node) => {
    if (node.line !== call.line || node.label !== call.name) return false;
    return call.frame === "class"
      ? node.kind === "class"
      : node.kind === "function" || node.kind === "method";
  });
  return matches.length === 1 ? matches[0]!.nodeId : undefined;
}

interface NodeProps {
  model: Ready;
  onSelect: SelectNode;
  currentId: string | undefined;
  callId: number | undefined;
}

function Nodes({ model, onSelect, currentId, callId }: NodeProps) {
  const { nodes, activeId, definitionIds } = model;
  const definitions = new Set(definitionIds);
  const candidates = nodes.filter((node) => definitions.has(node.nodeId));
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    list.current?.querySelector('[aria-current="location"]')?.scrollIntoView({ block: "nearest" });
  }, [activeId]);

  return (
    <ul className="nodes" ref={list}>
      {nodes.map(({ kind, label, nodeId, line, character, depth }, index) => {
        const active = activeId === nodeId;
        const current = currentId === nodeId;
        const description = [current && "현재 호출 #" + callId, depth && "중첩 깊이 " + depth]
          .filter(Boolean)
          .join(" · ");
        const location =
          character === undefined ? `${line + 1}행` : `${line + 1}행 ${character + 1}열`;
        return (
          <li key={nodeId} data-depth={Math.min(depth, maxIndent)}>
            <button
              className="node"
              aria-label={`${kinds[kind]} ${label} · ${location}`}
              aria-description={description || undefined}
              data-executing={current || undefined}
              aria-current={active ? "location" : undefined}
              tabIndex={active || (activeId === null && index === 0) ? 0 : -1}
              onClick={() => onSelect(nodeId)}
              onKeyDown={(event) => moveListFocus(list.current, event, index)}
            >
              <span className="kind" data-kind={kind}>
                {kinds[kind]}
                {depth > maxIndent && <small>깊이 {depth}</small>}
              </span>
              <code>
                <bdi>{label}</bdi>
              </code>
              <span className="line">
                {current && <strong>현재</strong>}
                {active && <strong>선택</strong>}
                {location}
              </span>
            </button>
            {active && candidates.length > 0 && (
              <div className="definitions">
                <span>정의 후보 {candidates.length}개</span>
                {candidates.map((target) => (
                  <button
                    key={target.nodeId}
                    onClick={() => onSelect(target.nodeId, "selectDefinition")}
                  >
                    정의로 이동 · <bdi>{target.label}</bdi> · {target.line + 1}행
                  </button>
                ))}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
