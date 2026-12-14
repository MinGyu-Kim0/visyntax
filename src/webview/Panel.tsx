import { useState, type KeyboardEvent } from "react";
import type { LineLocation } from "../shared/messages";
import type { Structure } from "../shared/structure";
import { StructureView, type SelectNode } from "./StructureView";

interface PanelProps {
  location: LineLocation | null;
  structure: Structure | null;
  onSelect: SelectNode;
}

const tabs = ["구조", "실행 기록"];

export function Panel({ location, structure, onSelect }: PanelProps) {
  const [active, setActive] = useState(0);

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    let next: number;
    switch (event.key) {
      case "ArrowRight":
        next = (active + 1) % tabs.length;
        break;
      case "ArrowLeft":
        next = (active + tabs.length - 1) % tabs.length;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = tabs.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    setActive(next);
    event.currentTarget.querySelector<HTMLButtonElement>(`#tab-${next}`)?.focus();
  }

  if (!location) {
    return (
      <main>
        <h1>Python 파일을 열어 주세요</h1>
        <p>로컬 .py 파일을 열고 편집기의 언어 모드가 Python인지 확인하세요.</p>
      </main>
    );
  }

  const { nodeId, fileName, line, character, preview } = location;
  return (
    <main>
      <h1>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M14 2H5v20h14V7Zm0 0v5h5M10 11l-2.5 3 2.5 3m4-6 2.5 3-2.5 3" />
        </svg>
        <bdi>{fileName}</bdi>
      </h1>
      <div role="tablist" aria-label="보기" onKeyDown={navigate}>
        {tabs.map((title, index) => (
          <button
            key={title}
            id={`tab-${index}`}
            role="tab"
            aria-controls={`view-${index}`}
            aria-selected={active === index}
            tabIndex={active === index ? 0 : -1}
            onClick={() => setActive(index)}
          >
            {title}
          </button>
        ))}
      </div>
      <section role="tabpanel" id="view-0" aria-labelledby="tab-0" hidden={active !== 0}>
        <header>
          <h2>현재 위치</h2>
          <span role="status">
            {line + 1}행 · {character + 1}열
          </span>
        </header>
        <pre>{preview.trim() ? <code>{preview}</code> : <em>빈 줄</em>}</pre>
        <button className="select" onClick={() => onSelect(nodeId)}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M20 12H4m7-7-7 7 7 7" />
          </svg>
          편집기에서 {line + 1}행 선택
        </button>
        {structure && <StructureView structure={structure} onSelect={onSelect} />}
      </section>
      <section
        role="tabpanel"
        id="view-1"
        aria-labelledby="tab-1"
        hidden={active !== 1}
        tabIndex={0}
      >
        <h2>실행 기록 없음</h2>
        <p>
          현재 버전에서는 코드 구조와 위치를 확인할 수 있습니다. Python 프로그램은 실행되지
          않습니다.
        </p>
      </section>
    </main>
  );
}
