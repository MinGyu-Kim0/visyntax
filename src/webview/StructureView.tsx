import { memo, useEffect, useRef, type KeyboardEvent } from "react";
import type { Structure } from "../shared/structure";

interface Props {
  structure: Structure;
  onSelect(nodeId: string): void;
}

const kinds = {
  function: "함수",
  class: "클래스",
  method: "메서드",
  call: "호출",
  decorator: "데코레이터",
};

export const StructureView = memo(function StructureView({ structure, onSelect }: Props) {
  if (structure.status !== "ready") return null;
  return (
    <section className="structure" aria-label="코드 구조">
      <header>
        <h2>코드 구조</h2>
        <span>{structure.nodes.length}개</span>
      </header>
      {structure.nodes.length === 0 ? (
        <p>이 파일에 정의나 호출식이 없습니다.</p>
      ) : (
        <Nodes model={structure} onSelect={onSelect} />
      )}
    </section>
  );
});

type Ready = Extract<Structure, { status: "ready" }>;

function Nodes({ model, onSelect }: { model: Ready; onSelect: Props["onSelect"] }) {
  const { nodes, activeId, definitionIds } = model;
  const definitions = new Set(definitionIds);
  const candidates = nodes.filter((node) => definitions.has(node.nodeId));
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    list.current?.querySelector('[aria-current="location"]')?.scrollIntoView({ block: "nearest" });
  }, [activeId]);

  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number;
    switch (event.key) {
      case "ArrowDown":
        next = Math.min(nodes.length - 1, index + 1);
        break;
      case "ArrowUp":
        next = Math.max(0, index - 1);
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = nodes.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    list.current?.children[next]?.querySelector("button")?.focus();
  }

  return (
    <ul className="nodes" ref={list}>
      {nodes.map(({ kind, label, nodeId, line, depth }, index) => {
        const active = activeId === nodeId;
        return (
          <li key={nodeId} data-depth={Math.min(depth, 3)}>
            <button
              className="node"
              aria-label={`${kinds[kind]} ${label} · ${line + 1}행`}
              aria-current={active ? "location" : undefined}
              tabIndex={active || (activeId === null && index === 0) ? 0 : -1}
              onClick={() => onSelect(nodeId)}
              onKeyDown={(event) => navigate(event, index)}
            >
              <span className="kind" data-kind={kind}>
                {kinds[kind]}
              </span>
              <code>
                <bdi>{label}</bdi>
              </code>
              <span className="line">
                {active && <strong>선택</strong>}
                {line + 1}행
              </span>
            </button>
            {active && candidates.length > 0 && (
              <div className="definitions">
                <span>정의 후보 {candidates.length}개</span>
                {candidates.map((target) => (
                  <button key={target.nodeId} onClick={() => onSelect(target.nodeId)}>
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
